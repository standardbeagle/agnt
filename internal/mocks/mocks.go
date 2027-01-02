// Package mocks runs loopback stand-ins for the external services a dev app
// depends on: payment gateways, email and SMS providers, and whatever a
// project describes for itself. See docs/design/2026-12-15-mock-services.md.
//
// A service is a Provider: a table of operations plus the provider's way of
// saying no. The router, the coverage table and the docs all come from that
// table, so what agnt says it supports is what it runs.
package mocks

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/netutil"

	"github.com/standardbeagle/agnt/internal/outbox"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// maxBody is the largest request a mock reads.
const maxBody = 2 << 20

// Info describes a service to the panel, the tool and the docs.
type Info struct {
	Name  string `json:"name"`
	Title string `json:"title"`
	Kind  string `json:"kind"` // payments, email, sms, custom
	// Override is how an app is pointed at the mock, one line per client
	// library. A library with no setting says so.
	Override []string `json:"override,omitempty"`
	// Webhooks says how deliveries are signed ("" = the service sends none).
	Webhooks string `json:"webhooks,omitempty"`
	// Limits are the differences from the real service worth knowing.
	Limits []string `json:"limits,omitempty"`
	// Pro marks a whole provider that needs the advanced_testing capability:
	// every prebuilt gateway except the basic happy-path Stripe mock. On the
	// free tier the provider still starts but refuses every call loudly.
	Pro bool `json:"pro,omitempty"`
}

// Op is one supported operation.
type Op struct {
	Method, Path string // Path uses {name} for a segment
	Note         string // what is left out, for the coverage table
	// Own marks a page or helper agnt adds; it is not the provider's API.
	Own bool
	// Pro marks an operation that needs the advanced_testing capability. On
	// the free tier the router refuses it; the basic happy-path operations
	// stay free. A whole provider can be Pro instead (Info.Pro).
	Pro bool
	Do  func(q *Req) Reply
}

// Failure is why a request is refused before or instead of an operation.
type Failure int

const (
	FailUnsupported Failure = iota // the mock does not do this
	FailBadBody                    // the body could not be read
	FailRefused                    // agnt will not accept it (live key, foreign origin)
	FailFault                      // an injected fault
	FailInFlight                   // the same idempotency key is being processed
	FailKeyReuse                   // the key was used with different parameters
	FailPro                        // the call needs the advanced_testing capability
)

// Idempotency is a provider's documented retry rule.
type Idempotency struct {
	Header  string // request header that carries the key
	Replay  string // response header set on a replay ("" = none)
	Methods string // methods it applies to, e.g. "POST"
	// Save reports whether an answer is kept for a retry.
	Save func(status int) bool
	// Compare false replays the first answer whatever the new body says.
	Compare bool
	// PerOperation keeps a key apart for each kind of call: the same key on
	// a create and on a capture names two requests.
	PerOperation bool
}

// scoped is the name a key is remembered by.
func (p *Idempotency) scoped(op *Op, key string) string {
	if p.PerOperation {
		return op.Method + " " + op.Path + "\x00" + key
	}
	return key
}

// Provider is one mocked service. Its methods run under the service's lock.
type Provider interface {
	Info() Info
	Ops() []Op
	// Before authenticates; a non-nil reply ends the request.
	Before(q *Req) *Reply
	// Fail words a refusal the way the provider does.
	Fail(q *Req, why Failure, status int, message string) Reply
	Idempotency() *Idempotency
	// Reset empties the state.
	Reset()
	// Env is what scripts are given besides the base URL.
	Env() [][2]string
}

// Req is a request being answered.
type Req struct {
	*http.Request
	Raw    []byte
	Path   map[string]string
	Form   map[string]any // decoded form or JSON object body
	Query  url.Values
	List   []any // a JSON array body
	notes  []string
	replay bool
	// unsupported marks a call the operation refused as unsupported (a
	// filter it does not apply), so the log lists it with the unsupported.
	unsupported bool
}

// Note adds a line to the request's log entry.
func (q *Req) Note(format string, args ...any) {
	n := fmt.Sprintf(format, args...)
	for _, have := range q.notes {
		if have == n {
			return
		}
	}
	q.notes = append(q.notes, n)
}

// Reply is an answer. Body is sent as JSON unless Raw is set.
type Reply struct {
	Status int
	Body   any
	Raw    []byte
	Type   string
	Header map[string]string
	// Delay holds the answer back (user-written mocks).
	Delay time.Duration
}

// Call is one line of the request log.
type Call struct {
	CrawlNonce     string `json:"-"`
	ID             string `json:"id"`
	At             string `json:"at"`
	Service        string `json:"service"`
	Method         string `json:"method"`
	Path           string `json:"path"`
	Operation      string `json:"operation,omitempty"`
	Status         int    `json:"status"`
	Supported      bool   `json:"supported"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
	// keyHash identifies the key itself: the log shows it redacted, and two
	// different keys can look the same that way.
	keyHash  string
	Replayed bool     `json:"replayed,omitempty"`
	Fault    string   `json:"fault,omitempty"`
	Notes    []string `json:"notes,omitempty"`
	Request  string   `json:"request,omitempty"`
	Response string   `json:"response,omitempty"`
	Millis   int64    `json:"ms"`
}

const maxCalls = 500

// Limits on what one service holds. Variables so tests can lower them.
var (
	// maxObjects is how much state a service keeps: past it, calls that
	// would add more are refused until the mocks are reset.
	maxObjects = 50_000
	// maxKeys is how many idempotency keys a service remembers; the oldest
	// is forgotten first.
	maxKeys = 10_000
	// maxConns is how many connections one service's listener holds open.
	maxConns = 256
)

// sizer is a provider whose state can be counted.
type sizer interface{ size() int }

// ServiceConfig is one enabled service.
type ServiceConfig struct {
	Name    string
	Port    int    // 0 = any
	Webhook string // where events go; loopback only, may carry basic auth
	File    string // a user-written mock: its JSON file
	// Events limits the webhook to these event types, compared without
	// case; empty sends every event.
	Events []string
	// Token is the credential the app must send, for a provider that checks
	// one (tokenChecker); empty accepts any token of the right shape.
	Token string
	// Senders are the confirmed From addresses ("@domain" for a domain), for
	// a provider that refuses an unconfirmed sender; empty accepts any.
	Senders []string
	// Streams are message streams the app uses besides the provider's own.
	Streams []string
}

// bodyLimiter is a provider with its own documented request size limit.
type bodyLimiter interface{ bodyLimit(path string) int }

// tokenChecker is a provider that refuses every token but ServiceConfig.Token
// when one is given.
type tokenChecker interface{ checksToken() }

// Options configures a Set.
type Options struct {
	// ProjectDir confines user-written mock files.
	ProjectDir string
	// App is the dev app's origin, for the browser stand-ins and playbooks.
	App      string
	Services []ServiceConfig
	Seed     uint64 // 0 = random
	// OnChange is called after the log changes.
	OnChange func()
	// Sent is given every email and text message the app sends.
	Sent func(outbox.Message)
	// Warn reports a problem with one service; the others still run.
	Warn func(service, message string)
	// NoListen serves only through ServeHTTP (tests).
	NoListen bool
	// Advanced reports whether the advanced_testing capability is granted
	// right now. It is checked live (per request), so installing or removing
	// a Pro license takes effect without restarting the mocks. Nil means the
	// free tier: the Pro gateways, Pro operations and failure/chaos modes are
	// refused, and only the basic happy-path Stripe mock, the user's own mocks
	// and the mail/SMS catcher work.
	Advanced func() bool

	// listen and dial are the network the services listen on and the webhooks
	// and playbooks go out on. Nil is this machine's. They are the only two
	// ways to it, so a test can put an in-memory one here and run a whole
	// project in a testing/synctest bubble, where waiting takes no time.
	listen func(network, addr string) (net.Listener, error)
	dial   func(ctx context.Context, network, addr string) (net.Conn, error)
}

// Set is one project's mocks.
type Set struct {
	leaseMu   sync.RWMutex
	lease     *crawlLease
	onLiveKey atomic.Pointer[func(string, string)]
	moveMu    sync.Mutex // serializes shared clock moves, including job pins
	// faultSeq names the faults AddFault installs, across every service.
	faultSeq atomic.Int64
	// faultMu makes "no playbook runs" and the fault change one step, for
	// AddFault and ClearFaults, against Start marking a playbook running.
	faultMu sync.Mutex
	// logGen counts resets; a call that began before one is not recorded.
	logGen atomic.Int64
	// faultWarnings keeps AddFault's warning by fault id, for status.
	faultWarnings sync.Map
	opts          Options
	order         []string
	servers       map[string]*Server
	hooks         *Hooks
	injected      *Injected
	ids           *idSource

	mu      sync.Mutex
	calls   []*Call
	callSeq int
	offset  time.Duration
	// pin is the clock's time while a scheduled job runs (clock.go).
	pin  time.Time
	runs runState
}

// Server is one running service.
type Server struct {
	set    *Set
	cfg    ServiceConfig
	prov   Provider
	routes []route
	faults *proxy.ChaosEngine

	ln  net.Listener
	srv *http.Server

	mu       sync.Mutex // serialises operations: state and idempotency
	idem     map[string]*idemEntry
	keys     []string // idem's keys, oldest first
	inflight map[string]bool
	gen      int // bumped by reset: delayed work of an older state is dropped
	shut     bool
	// jobs is work scheduled for a later time on the mock clock (clock.go).
	jobs             []*job
	request          *Req     // current operation under srv.mu
	scheduleWarnings []string // protected by set.mu with the call log
	jobSeq           int
}

// after runs f under the service's lock once d has passed: a bank that
// answers later. A playbook makes such things happen itself, so nothing
// moves on its own while one runs.
// advanced reports whether the advanced_testing capability is granted now.
func (s *Set) advanced() bool { return s.opts.Advanced != nil && s.opts.Advanced() }

func (srv *Server) advanced() bool { return srv.set.advanced() }

// proGate is the message shown when a Pro mock, Pro operation or failure/chaos
// mode is reached on the free tier. It names the capability and says plainly
// what the free tier includes, so nothing fails silently.
const proGate = "needs agnt Pro (the advanced_testing capability). The free tier is the basic happy-path Stripe mock, the mocks you write yourself, and the mail/SMS catcher; the other gateways, the Stripe depth beyond a plain successful payment, and every failure or chaos mode are Pro. If you only need a successful payment, use the basic Stripe mock; for a case the prebuilts do not cover, write your own mock. `agnt license status` shows what is installed"

// proRefused refuses a call that needs advanced_testing, in the provider's own
// error shape so the client library still parses it. The message starts with
// "agnt mock" like every other refusal, names what was refused, and points at
// the free alternatives, so a failure test never passes silently.
func (srv *Server) proRefused(q *Req, what string) Reply {
	r := srv.prov.Fail(q, FailPro, 402, "agnt mock: "+what+" "+proGate)
	q.Note("%s needs the advanced_testing capability; refused on the free tier", what)
	return r
}

func (srv *Server) after(d time.Duration, f func()) {
	gen := srv.gen
	time.AfterFunc(d, func() {
		if srv.set.State().Running != "" {
			return
		}
		srv.mu.Lock()
		defer srv.mu.Unlock()
		if !srv.shut && srv.gen == gen {
			f()
		}
	})
}

type idemEntry struct {
	print string
	reply Reply
}

type route struct {
	op   Op
	segs []string
}

// builders makes the provider for each service agnt ships.
var builders = map[string]func(*Server) Provider{}

// Names lists the services agnt ships, in a fixed order.
func Names() []string {
	names := make([]string, 0, len(builders))
	for n := range builders {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// Known reports whether agnt ships a mock of that name.
func Known(name string) bool { return builders[name] != nil }

// Open starts the mocks. A service that cannot start is reported to Warn and
// left out; the rest run.
func Open(o Options) (*Set, error) {
	if o.Warn == nil {
		o.Warn = func(string, string) {}
	}
	if o.App != "" {
		if err := loopbackURL(o.App); err != nil {
			return nil, fmt.Errorf("app: %w", err)
		}
	}
	if o.listen == nil {
		o.listen = net.Listen
	}
	if o.dial == nil {
		o.dial = (&net.Dialer{Timeout: 5 * time.Second}).DialContext
	}
	s := &Set{opts: o, servers: map[string]*Server{}, ids: newIDs(o.Seed)}
	s.hooks = newHooks(s)
	s.injected = newInjected(s)
	for _, c := range o.Services {
		if err := s.start(c); err != nil {
			o.Warn(c.Name, err.Error())
		}
	}
	return s, nil
}

func (s *Set) start(c ServiceConfig) error {
	if s.servers[c.Name] != nil {
		return errors.New("declared twice")
	}
	if c.Webhook != "" {
		if err := loopbackWebhook(c.Webhook); err != nil {
			return fmt.Errorf("webhook: %w", err)
		}
	}
	srv := &Server{set: s, cfg: c, idem: map[string]*idemEntry{}, inflight: map[string]bool{}}
	switch {
	case c.File != "":
		p, err := newCustom(srv, s.opts.ProjectDir, c.File)
		if p == nil {
			return err
		}
		if err != nil {
			s.opts.Warn(c.Name, fmt.Sprintf("%v. The mock answers 503 until the file is fixed, and uses it as soon as it is", err))
		}
		srv.prov = p
	case builders[c.Name] != nil:
		srv.prov = builders[c.Name](srv)
	default:
		return fmt.Errorf("agnt has no mock called %q. It ships: %s. For your own, give it a file", c.Name, strings.Join(Names(), ", "))
	}
	if _, ok := srv.prov.(tokenChecker); c.Token != "" && !ok {
		s.opts.Warn(c.Name, "token is set, but this mock does not check a token, so it is ignored")
	}
	ops := srv.prov.Ops()
	if c.File == "" {
		ops = append(ops, unsupported(c.Name, ops)...)
	}
	srv.setRoutes(ops)
	srv.faults = proxy.NewChaosEngine(nil)
	srv.routeFaults()
	if !s.opts.NoListen {
		ln, err := s.opts.listen("tcp", fmt.Sprintf("127.0.0.1:%d", c.Port))
		if err != nil && c.Port != 0 {
			taken := err
			if ln, err = s.opts.listen("tcp", "127.0.0.1:0"); err == nil {
				s.opts.Warn(c.Name, fmt.Sprintf("port %d is not available (%v); using %s. An app that names port %d in a file does not reach the mock", c.Port, taken, ln.Addr(), c.Port))
			}
		}
		if err != nil {
			srv.faults.Stop()
			return err
		}
		srv.ln = netutil.LimitListener(ln, maxConns)
		// The write deadline leaves room for the longest delay a project's
		// own mock may ask for.
		srv.srv = &http.Server{Handler: srv, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: maxDelayMS*time.Millisecond + 30*time.Second,
			IdleTimeout: 60 * time.Second, MaxHeaderBytes: 64 << 10}
		go srv.srv.Serve(srv.ln)
	}
	s.servers[c.Name] = srv
	s.order = append(s.order, c.Name)
	return nil
}

// Close stops every listener and pending delivery.
func (s *Set) Close() {
	s.injected.close() // first: a change that waits for an app holds the lease, and a playbook can wait for that
	s.stopRun()
	for _, srv := range s.servers {
		srv.mu.Lock()
		srv.shut = true
		srv.mu.Unlock()
	}
	s.hooks.close()
	for _, srv := range s.servers {
		if srv.srv != nil {
			srv.srv.Close()
			// The server knows the listener only once its Serve goroutine has
			// run. A set closed before that would leave the port open.
			srv.ln.Close()
		}
		srv.faults.Stop()
	}
}

// Server returns a running service.
func (s *Set) Server(name string) *Server { return s.servers[name] }

// Services lists the running services in declared order.
func (s *Set) Services() []string { return append([]string(nil), s.order...) }

// Origins are the running services' base URLs, for the outbox's link check
// (a tracking redirect a mock wrote is followed to its target).
func (s *Set) Origins() []string {
	var out []string
	for _, name := range s.order {
		if srv := s.servers[name]; srv != nil && srv.ln != nil {
			out = append(out, srv.URL())
		}
	}
	return out
}

// URL is the service's base URL, with no trailing slash.
func (srv *Server) URL() string {
	if srv.ln == nil {
		return "http://127.0.0.1:0"
	}
	return "http://" + srv.ln.Addr().String()
}

// Now is the mocks' clock: real time plus whatever a playbook moved it by.
func (s *Set) Now() time.Time {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.pin.IsZero() {
		return s.pin
	}
	return time.Now().Add(s.offset)
}

func (s *Set) advance(d time.Duration) {
	s.mu.Lock()
	s.offset += d
	s.mu.Unlock()
}

// Reset empties every service's state, the log and the faults. seed 0 keeps
// ids random.
func (s *Set) Reset(seed uint64) error { return s.reset("", seed) }

func (s *Set) reset(owner string, seed uint64) error {
	if err := s.beginMutation(owner); err != nil {
		return err
	}
	defer s.leaseMu.RUnlock()
	s.hooks.reset()
	s.ids.reseed(seed)
	for _, srv := range s.servers {
		srv.mu.Lock()
		srv.prov.Reset()
		srv.gen++
		srv.idem, srv.keys, srv.inflight = map[string]*idemEntry{}, nil, map[string]bool{}
		srv.jobs = nil
		srv.faults.Clear()
		srv.routeFaults()
		srv.mu.Unlock()
	}
	s.faultWarnings.Clear()
	s.mu.Lock()
	for _, srv := range s.servers {
		srv.scheduleWarnings = nil
	}
	s.calls, s.offset, s.pin = nil, 0, time.Time{}
	s.logGen.Add(1)
	s.mu.Unlock()
	s.changed()
	return nil
}

func (s *Set) changed() {
	if s.opts.OnChange != nil {
		s.opts.OnChange()
	}
}

// Calls returns the newest calls first. service "" means all; unsupported
// keeps only calls the mock could not answer.
func (s *Set) Calls(service string, unsupported bool, limit int) []Call {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > maxCalls {
		limit = 50
	}
	var out []Call
	for i := len(s.calls) - 1; i >= 0 && len(out) < limit; i-- {
		c := s.calls[i]
		if (service == "" || c.Service == service) && (!unsupported || !c.Supported) {
			row := *c
			row.Request, row.Response = "", ""
			out = append(out, row)
		}
	}
	return out
}

// CallByID returns one call with its bodies.
func (s *Set) CallByID(id string) (Call, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range s.calls {
		if c.ID == id {
			return *c, true
		}
	}
	return Call{}, false
}

func (s *Set) record(c *Call) {
	s.mu.Lock()
	s.callSeq++
	c.ID = fmt.Sprintf("call-%d", s.callSeq)
	s.calls = append(s.calls, c)
	if len(s.calls) > maxCalls {
		s.calls = append([]*Call(nil), s.calls[len(s.calls)-maxCalls:]...)
	}
	s.mu.Unlock()
	s.changed()
}

// State is the short form the panel's tab shows.
type State struct {
	Active      bool     `json:"active"`
	Services    []string `json:"services"`
	Calls       int      `json:"calls"`
	Unsupported int      `json:"unsupported"`
	Running     string   `json:"running,omitempty"`
}

// State summarises the set.
func (s *Set) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := State{Active: true, Services: s.order, Calls: len(s.calls), Running: s.runs.name}
	for _, c := range s.calls {
		if !c.Supported {
			st.Unsupported++
		}
	}
	return st
}

// ServiceStatus is one service's address and how to use it.
type ServiceStatus struct {
	ScheduleWarnings []string `json:"schedule_warnings,omitempty"`
	Info
	URL     string            `json:"url"`
	Webhook string            `json:"webhook,omitempty"` // its password, if any, shown as xxxxx
	Events  []string          `json:"events,omitempty"`  // the event types the webhook subscribes to; none = all
	Env     map[string]string `json:"env"`
}

// Status describes every running service.
func (s *Set) Status() []ServiceStatus {
	var out []ServiceStatus
	for _, n := range s.order {
		srv := s.servers[n]
		st := ServiceStatus{Info: srv.prov.Info(), URL: srv.URL(), Webhook: redactedURL(srv.cfg.Webhook), Events: srv.cfg.Events, Env: map[string]string{}}
		s.mu.Lock()
		st.ScheduleWarnings = append([]string(nil), srv.scheduleWarnings...)
		s.mu.Unlock()
		for _, kv := range srv.env() {
			st.Env[kv[0]] = kv[1]
		}
		out = append(out, st)
	}
	return out
}

func (srv *Server) env() [][2]string {
	return append([][2]string{{envName(srv.cfg.Name) + "_URL", srv.URL()}}, srv.prov.Env()...)
}

// Env is the variables that point scripts at the mocks, one group per service.
func (s *Set) Env() [][2]string {
	var out [][2]string
	for _, n := range s.order {
		out = append(out, s.servers[n].env()...)
	}
	return out
}

func envName(service string) string {
	return "AGNT_MOCK_" + strings.ToUpper(strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' {
			return r
		}
		return '_'
	}, service))
}

func (srv *Server) setRoutes(ops []Op) {
	srv.routes = nil
	for _, op := range ops {
		srv.routes = append(srv.routes, route{op, strings.Split(strings.Trim(op.Path, "/"), "/")})
	}
}

// match finds the operation for a request. A literal segment beats a
// parameter, so /orders/latest is not read as an order called "latest".
func (srv *Server) match(method, path string) (*Op, map[string]string) {
	segs := strings.Split(strings.Trim(path, "/"), "/")
	var best *Op
	var bestParams map[string]string
	bestScore := -1
	for i := range srv.routes {
		r := &srv.routes[i]
		if r.op.Method != method || len(r.segs) != len(segs) {
			continue
		}
		params, score, ok := map[string]string{}, 0, true
		for j, s := range r.segs {
			v, err := url.PathUnescape(segs[j])
			if err != nil {
				ok = false
				break
			}
			if strings.HasPrefix(s, "{") {
				open, shut := 1, strings.IndexByte(s, '}')
				tail := s[shut+1:]
				if v == "" || !strings.HasSuffix(v, tail) || len(v) == len(tail) {
					ok = false
					break
				}
				params[s[open:shut]] = strings.TrimSuffix(v, tail)
			} else if s == v {
				score += 1 << (10 - min(j, 10))
			} else {
				ok = false
				break
			}
		}
		if ok && score > bestScore {
			best, bestParams, bestScore = &r.op, params, score
		}
	}
	if best != nil && best.Do == nil {
		return nil, nil
	}
	return best, bestParams
}

// unsupported lists the provider's published operations the mock lacks, so
// that GET /v1/charges/search is not read as the charge called "search".
func unsupported(name string, have []Op) (out []Op) {
	spec := loadSpec(name)
	if spec == nil {
		return nil
	}
	mine := map[string]bool{}
	for _, op := range have {
		mine[opKey(op.Method+" "+op.Path)] = true
	}
	for _, o := range spec.Operations {
		if !mine[opKey(o)] {
			m, p, _ := strings.Cut(o, " ")
			out = append(out, Op{Method: m, Path: p})
		}
	}
	return out
}

func jsonBytes(v any) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return []byte(`{"error":"agnt mock: the answer could not be encoded"}`)
	}
	return bytes.TrimRight(b.Bytes(), "\n")
}
