package mocks

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// PlaybookCapability is the license capability that running a playbook needs.
// This line is the whole free/Pro switch: the mock servers, the user-written
// mocks and the list of playbooks are free.
const PlaybookCapability = license.CapAdvancedTesting

// AppFile tells playbooks how to use the app, relative to the project.
var AppFile = filepath.Join(".agnt", "mocks", "app.json")

// appRequest is a request the playbook makes as the customer.
type appRequest struct {
	Method  string            `json:"method"`
	Path    string            `json:"path"` // a path, on the app URL of .agnt.kdl
	Headers map[string]string `json:"headers"`
	Body    any               `json:"body"`
}

// appState is how to read something's state from the app.
type appState struct {
	appRequest
	Field  string              `json:"field"`
	Values map[string][]string `json:"values"` // paid: ["paid","complete"], ...
	// Total is where the order or account reading has the total the app recorded, in
	// the currency's minor units. The pricing playbooks compare it with the
	// gateway's.
	Total  string `json:"total"`
	Plan   string `json:"plan"`
	Access string `json:"access"`
	// Currency is where the reading has the order's currency (an ISO code,
	// any case), and Fulfilled how many times it was fulfilled (shipped,
	// granted). Both are optional; checks that need them say so.
	Currency  string `json:"currency"`
	Fulfilled string `json:"fulfilled"`
}

type appSpec struct {
	Checkout *appRequest `json:"checkout"`
	// PricedCheckout starts a checkout at a price the playbook picks: its
	// path and body may use {currency}, {amount} (in major units, as a
	// customer reads a price: "500" for 500 JPY, "20.00" for 20 USD) and
	// {promo} (a promotion code, or "").
	PricedCheckout *appRequest `json:"priced_checkout"`
	OrderID        string      `json:"order_id"` // where the checkout answer has the order's id
	Complete       *appRequest `json:"complete"`
	Refund         *appRequest `json:"refund"`
	Order          *appState   `json:"order"`
	Pause          *appRequest `json:"pause"`
	Resume         *appRequest `json:"resume"`
	Cancel         *appRequest `json:"cancel"`
	Upgrade        *appRequest `json:"upgrade"`
	Subscribe      *appRequest `json:"subscribe"`
	// SubscribeTrial starts a free trial without a payment method; its answer
	// has the account's id where account_id says, like subscribe's.
	SubscribeTrial *appRequest `json:"subscribe_trial"`
	AccountID      string      `json:"account_id"`
	Account        *appState   `json:"account"`
	Notify         *struct {
		appRequest
		Recipients []string `json:"recipients"`
	} `json:"notify"`
	// Links are the app's flows that finish from a link in an email:
	// sign-up, password reset, sign-in links (playbook_links.go).
	Links       []*linkFlow `json:"links"`
	WaitSeconds int         `json:"wait_seconds"`
}

func loadApp(dir string) (*appSpec, error) {
	b, err := readConfined(dir, AppFile)
	if os.IsNotExist(err) {
		return nil, fmt.Errorf("there is no %s. A playbook needs to know how to start a checkout and read an order in this app", AppFile)
	}
	a := &appSpec{}
	if err == nil {
		err = strictJSON(b, a)
	}
	if err != nil {
		return nil, fmt.Errorf("%s: %w", AppFile, err)
	}
	if a.WaitSeconds == 0 {
		a.WaitSeconds = 10
	}
	if a.WaitSeconds < 1 || a.WaitSeconds > 60 {
		return nil, fmt.Errorf("%s: wait_seconds must be between 1 and 60", AppFile)
	}
	check := func(name string, r *appRequest) error {
		if !strings.HasPrefix(r.Path, "/") || strings.HasPrefix(r.Path, "//") {
			return fmt.Errorf("%s: %s.path must be a path that starts with one /", AppFile, name)
		}
		r.Method = strings.ToUpper(r.Method)
		if r.Method != "" && !slices.Contains(methods, r.Method) {
			return fmt.Errorf("%s: %s.method is not one of %s", AppFile, name, strings.Join(methods, ", "))
		}
		return nil
	}
	reqs := map[string]*appRequest{"checkout": a.Checkout, "priced_checkout": a.PricedCheckout, "complete": a.Complete, "refund": a.Refund, "subscribe": a.Subscribe, "upgrade": a.Upgrade, "cancel": a.Cancel, "pause": a.Pause, "resume": a.Resume, "subscribe_trial": a.SubscribeTrial}
	if a.Order != nil {
		reqs["order"] = &a.Order.appRequest
	}
	if a.Account != nil {
		reqs["account"] = &a.Account.appRequest
	}
	if a.Notify != nil {
		reqs["notify"] = &a.Notify.appRequest
	}
	for n, r := range reqs {
		if r != nil {
			if err := check(n, r); err != nil {
				return nil, err
			}
		}
	}
	if err := a.checkLinks(check); err != nil {
		return nil, err
	}
	for n, st := range map[string]*appState{"order": a.Order, "account": a.Account} {
		if st != nil && (st.Field == "" || len(st.Values) == 0) {
			return nil, fmt.Errorf("%s: %s needs a field and its values", AppFile, n)
		}
	}
	return a, nil
}

// PlaybookInfo describes a playbook. Listing them is free.
type PlaybookInfo struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Story    string   `json:"story"`
	Needs    []string `json:"needs"`
	Services string   `json:"services"` // which mocks it can run against
}

type playbook struct {
	PlaybookInfo
	run func(*Run) error
}

// gateways is the payment mocks a playbook runs on, from its Services line,
// or nil when the line names none ("a payment and an email mock").
func (pb playbook) gateways() []string {
	var out []string
	for _, n := range strings.Split(pb.Services, ",") {
		n = strings.TrimSpace(n)
		if b := builders[n]; b != nil && n != "" {
			out = append(out, n)
		}
	}
	return out
}

// Check is one thing the app should have done.
type Check struct {
	Name          string `json:"name"`
	Result        string `json:"result"` // passed, failed, not_checked
	Saw           string `json:"saw,omitempty"`
	Why           string `json:"why,omitempty"`
	NotApplicable bool   `json:"not_applicable,omitempty"`
}

// Report is what a playbook found.
type Report struct {
	Playbook string   `json:"playbook"`
	Title    string   `json:"title"`
	Service  string   `json:"service,omitempty"`
	Seed     uint64   `json:"seed"`
	Started  string   `json:"started"`
	Millis   int64    `json:"ms"`
	Result   string   `json:"result"` // running, passed, incomplete, failed, could_not_run, stopped
	Reason   string   `json:"reason,omitempty"`
	Checks   []Check  `json:"checks"`
	Steps    []string `json:"steps"`
	Note     string   `json:"note"`
}

const reportNote = "This is a check against mocks. Test against the provider's own sandbox before launch."

type runState struct {
	name   string
	cancel context.CancelFunc
	done   chan struct{}
	run    *Run // the running or the last one
}

// Run is a playbook in progress.
type Run struct {
	owner  string // crawl lease, empty for a standalone playbook
	set    *Set
	app    *appSpec
	ctx    context.Context
	rng    *rand.Rand
	pay    *gateway
	mail   *Server
	client *http.Client
	nonce  string
	began  time.Time
	mu     sync.Mutex
	report *Report
}

// Playbooks lists them.
func Playbooks() []PlaybookInfo {
	out := make([]PlaybookInfo, 0, len(playbooks))
	for _, p := range playbooks {
		out = append(out, p.PlaybookInfo)
	}
	return out
}

// Start runs a playbook in the background. service picks the payment or email
// mock when the project has several. seed 0 picks one.
func (s *Set) Start(id, service string, seed uint64) (*Report, error) {
	return s.startPlaybook("", id, service, seed)
}

// LeasedStart requires a current crawl lease, even when the set is idle.
func (s *Set) LeasedStart(owner, id, service string, seed uint64) (*Report, error) {
	if owner == "" {
		return nil, errMissingOwner
	}
	return s.startPlaybook(owner, id, service, seed)
}

func (s *Set) startPlaybook(owner, id, service string, seed uint64) (*Report, error) {
	if err := s.beginMutation(owner); err != nil {
		return nil, err
	}
	defer s.leaseMu.RUnlock()
	i := slices.IndexFunc(playbooks, func(p playbook) bool { return p.ID == id })
	if i < 0 {
		ids := make([]string, 0, len(playbooks))
		for _, p := range playbooks {
			ids = append(ids, p.ID)
		}
		return nil, fmt.Errorf("there is no playbook %q. There are: %s", id, strings.Join(ids, ", "))
	}
	pb := playbooks[i]
	if !s.advanced() {
		// Checked here as well as in the mocks tool: the daemon's MOCKS RUN
		// reaches this directly, and a playbook's faults are Pro.
		return nil, fmt.Errorf("playbooks are part of agnt Pro (%s); `agnt license status` shows what is installed", PlaybookCapability)
	}
	if s.opts.App == "" {
		return nil, errors.New("the mocks block in .agnt.kdl has no `app` URL, so there is no app to run this against")
	}
	app, err := loadApp(s.opts.ProjectDir)
	if err != nil {
		return nil, err
	}
	if seed == 0 {
		seed = uint64(rand.Uint32()) + 1
	}
	r := &Run{owner: owner, set: s, app: app, rng: rand.New(rand.NewPCG(seed, 7)), began: time.Now(),
		client: &http.Client{Transport: s.hooks.client.Transport, CheckRedirect: s.hooks.client.CheckRedirect, Timeout: 40 * time.Second}}
	r.nonce = fmt.Sprintf("%08x", r.rng.Uint32())
	r.report = &Report{Playbook: id, Title: pb.Title, Seed: seed, Started: time.Now().UTC().Format(time.RFC3339), Result: "running", Note: reportNote, Checks: []Check{}, Steps: []string{}}
	if err := r.choose(pb, service); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	r.ctx = ctx
	done := make(chan struct{})
	s.faultMu.Lock()
	defer s.faultMu.Unlock()
	s.mu.Lock()
	if s.runs.name != "" {
		name := s.runs.name
		s.mu.Unlock()
		cancel()
		return nil, fmt.Errorf("the playbook %s is still running", name)
	}
	s.runs = runState{name: id, cancel: cancel, done: done, run: r}
	s.mu.Unlock()
	first := r.snapshot()
	go func() {
		defer close(done)
		defer cancel()
		r.execute(pb)
	}()
	return first, nil
}

// choose picks the services a playbook runs against.
func (r *Run) choose(pb playbook, service string) error {
	var pay, mail []string
	for _, n := range r.set.order {
		switch r.set.servers[n].prov.Info().Kind {
		case "payments":
			pay = append(pay, n)
		case "email":
			mail = append(mail, n)
		}
	}
	named := func(kind string, have []string) (string, error) {
		if slices.Contains(have, service) {
			return service, nil
		}
		if len(have) == 0 {
			return "", fmt.Errorf("%s needs %s mock in the mocks block of .agnt.kdl", pb.ID, kind)
		}
		return have[0], nil
	}
	if service != "" && !slices.Contains(pay, service) && !slices.Contains(mail, service) {
		return fmt.Errorf("%q is not a payment or email mock of this project", service)
	}
	// A playbook drives only the gateways it names: run against another, it
	// would read the wrong mock's records.
	if runs := pb.gateways(); runs != nil {
		if service != "" && slices.Contains(pay, service) && !slices.Contains(runs, service) {
			return fmt.Errorf("%s runs on %s, not %s", pb.ID, pb.Services, service)
		}
		pay = slices.DeleteFunc(pay, func(n string) bool { return !slices.Contains(runs, n) })
		if len(pay) == 0 && (slices.Contains(pb.Needs, "payments") || slices.Contains(pb.Needs, "stripe")) {
			return fmt.Errorf("%s needs one of these mocks in the mocks block of .agnt.kdl: %s", pb.ID, pb.Services)
		}
	}
	for _, need := range pb.Needs {
		missing := ""
		switch need {
		case "payments", "stripe":
			if need == "stripe" {
				if !slices.Contains(pay, "stripe") {
					return fmt.Errorf("%s needs the stripe mock in the mocks block of .agnt.kdl", pb.ID)
				}
				service = "stripe"
			}
			n, err := named("a payment", pay)
			if err != nil {
				return err
			}
			r.pay, r.report.Service = &gateway{r: r, srv: r.set.servers[n]}, n
		case "email":
			n, err := named("an email", mail)
			if err != nil {
				return err
			}
			r.mail = r.set.servers[n]
			if r.report.Service == "" {
				r.report.Service = n
			}
		case "webhook":
			if r.pay.srv.cfg.Webhook == "" {
				return fmt.Errorf("%s needs to know where the app takes webhooks: set services { %s { webhook \"http://localhost:…\" } } in .agnt.kdl", pb.ID, r.pay.srv.cfg.Name)
			}
		case "checkout":
			if r.app.Checkout == nil {
				missing = "checkout"
			}
		case "complete":
			if r.app.Complete == nil {
				missing = "complete (the request the customer's return or success page makes)"
			}
		case "priced":
			if r.app.PricedCheckout == nil || r.app.Order == nil || r.app.Order.Total == "" {
				missing = "priced_checkout and order.total"
			} else if b, _ := json.Marshal(r.app.PricedCheckout); !strings.Contains(string(b), "{currency}") || !strings.Contains(string(b), "{amount}") {
				missing = "{currency} and {amount} in priced_checkout's path or body"
			}
		case "promo":
			if b, _ := json.Marshal(r.app.PricedCheckout); !strings.Contains(string(b), "{promo}") {
				missing = "{promo} in priced_checkout's path or body"
			}
		case "refund":
			if r.app.Refund == nil {
				missing = "refund"
			}
		case "order":
			if r.app.Order == nil || r.app.OrderID == "" {
				missing = "order and order_id"
			}
		case "pause":
			if r.app.Pause == nil {
				missing = "pause"
			}
		case "resume":
			if r.app.Resume == nil {
				missing = "resume"
			}
		case "cancel":
			if r.app.Cancel == nil {
				missing = "cancel"
			}
		case "subscribe":
			if r.app.Subscribe == nil || r.app.Account == nil {
				missing = "subscribe and account"
			}
		case "trial":
			if r.app.SubscribeTrial == nil || r.app.Account == nil {
				missing = "subscribe_trial (a request that starts a free trial with no card) and account"
			}
		case "notify":
			if r.app.Notify == nil || len(r.app.Notify.Recipients) < 3 {
				missing = "notify with at least 3 recipients"
			}
		case "links":
			if len(r.app.Links) == 0 {
				missing = "links (the flows that finish from an emailed link)"
			}
		case "mailhook":
			if r.mail == nil || r.mail.cfg.Webhook == "" {
				return fmt.Errorf("%s needs to know where the app takes the email provider's webhooks (bounces): set services { <email mock> { webhook \"http://localhost:…\" } } in .agnt.kdl", pb.ID)
			}
		}
		if missing != "" {
			return fmt.Errorf("%s needs %s in %s", pb.ID, missing, AppFile)
		}
	}
	if r.pay != nil && r.pay.srv.cfg.Name == "paypal" && slices.Contains(pb.Needs, "checkout") && r.app.Complete == nil {
		return fmt.Errorf("%s with PayPal needs complete in %s: the request the app makes the capture on", pb.ID, AppFile)
	}
	return nil
}

func (r *Run) execute(pb playbook) {
	s := r.set
	// The seed decides what happens, not the ids: an app that remembers the
	// events it handled must see new ones on every run.
	err := s.reset(r.owner, 0)
	if err == nil {
		s.hooks.hold(true)
		err = r.guarded(pb)
	}
	if r.pay != nil && r.pay.paddle() != nil {
		r.paddleAnswerTime()
	}
	for _, srv := range s.servers {
		srv.faults.Clear()
	}
	s.hooks.hold(false)
	if left := s.hooks.take(); len(left) > 0 {
		r.step("%d webhooks were left unsent when the playbook ended", len(left))
	}
	s.mu.Lock()
	s.offset = 0
	r.mu.Lock()
	rep := r.report
	rep.Millis = time.Since(r.began).Milliseconds()
	// passed means every applicable check was made and passed. A check that could not be
	// made (a reading app.json does not give, an answer that could not be
	// read) leaves the run incomplete, never passed: the edge case it stands
	// for is not covered.
	rep.Result = "passed"
	made, skipped := 0, 0
	for _, c := range rep.Checks {
		if c.Result == "failed" {
			rep.Result = "failed"
		}
		if c.NotApplicable {
			continue
		}
		if c.Result != "not_checked" {
			made++
		} else {
			skipped++
		}
	}
	if rep.Result == "passed" && skipped > 0 {
		rep.Result, rep.Reason = "incomplete", fmt.Sprintf("%d check(s) could not be made; see their why", skipped)
	}
	switch {
	case r.ctx.Err() == context.Canceled:
		rep.Result, rep.Reason = "stopped", "the run was stopped"
	case err != nil:
		rep.Result, rep.Reason = "could_not_run", err.Error()
	case made == 0:
		rep.Result, rep.Reason = "could_not_run", "nothing could be checked"
	}
	r.mu.Unlock()
	s.runs.name = ""
	s.mu.Unlock()
	s.changed()
}

// guarded runs the playbook. A bug in it ends the run as could_not_run with
// the reason, instead of taking the daemon down.
func (r *Run) guarded(pb playbook) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("agnt bug: the playbook crashed: %v", p)
			r.set.opts.Warn(r.report.Service, err.Error())
		}
	}()
	return pb.run(r)
}

func (r *Run) snapshot() *Report {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.report.copy()
}

func (p *Report) copy() *Report {
	c := *p
	c.Checks, c.Steps = slices.Clone(p.Checks), slices.Clone(p.Steps)
	return &c
}

// LastReport is the running or most recent report, or nil. wait holds on for
// up to that long while one is running.
func (s *Set) LastReport(wait time.Duration) *Report {
	s.mu.Lock()
	running, done, run := s.runs.name != "", s.runs.done, s.runs.run
	s.mu.Unlock()
	if run == nil {
		return nil
	}
	if running && wait > 0 {
		select {
		case <-done:
		case <-time.After(wait):
		}
	}
	return run.snapshot()
}

func (s *Set) stopRun() {
	s.mu.Lock()
	cancel, done := s.runs.cancel, s.runs.done
	s.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
}

// --- what a playbook can do -------------------------------------------

func (r *Run) step(format string, args ...any) {
	r.mu.Lock()
	r.report.Steps = append(r.report.Steps, redact(fmt.Sprintf(format, args...)))
	r.mu.Unlock()
	r.set.changed()
}

func (r *Run) check(name string, ok bool, saw, why string) bool {
	res := "failed"
	if ok {
		res, why = "passed", ""
	}
	r.add(Check{Name: name, Result: res, Saw: redact(saw), Why: why})
	return ok
}

// An inapplicable check leaves no gap in coverage. Missing readings still do.
func (r *Run) notApplicable(name, why string) {
	r.add(Check{Name: name, Result: "not_checked", Why: why, NotApplicable: true})
}

func (r *Run) skip(name, why string) { r.add(Check{Name: name, Result: "not_checked", Why: why}) }

func (r *Run) add(c Check) {
	r.mu.Lock()
	r.report.Checks = append(r.report.Checks, c)
	r.mu.Unlock()
}

// fault installs chaos rules on a service, with the run's seed.
func (r *Run) fault(srv *Server, rules ...*proxy.ChaosRule) error {
	for i, c := range rules {
		c.Enabled = true
		if c.ID == "" {
			c.ID = fmt.Sprintf("%s-%d", c.Type, i+1)
		}
	}
	return srv.faults.SetConfig(&proxy.ChaosConfig{Enabled: len(rules) > 0, Rules: rules, Seed: int64(r.report.Seed>>1) + 1})
}

// answered is the app's reply to a request.
type answered struct {
	status int
	body   any
	raw    string
	took   time.Duration
	err    error
}

func (a answered) ok() bool { return a.err == nil && a.status >= 200 && a.status < 400 }
func (a answered) String() string {
	if a.err != nil {
		return "no answer: " + a.err.Error()
	}
	return fmt.Sprintf("HTTP %d %s", a.status, clip(strings.TrimSpace(a.raw), 200))
}

// ask makes a request to the app, filling {order}, {account} and {run}.
func (r *Run) ask(req *appRequest, vars map[string]string) answered {
	return r.askOn(r.client, "", req, vars)
}

// askOn is ask from a given client (a device with its own cookies) and
// User-Agent ("" leaves Go's).
func (r *Run) askOn(client *http.Client, ua string, req *appRequest, vars map[string]string) answered {
	sub := func(s string) string {
		s = strings.ReplaceAll(s, "{run}", r.nonce)
		for k, v := range vars {
			s = strings.ReplaceAll(s, "{"+k+"}", v)
		}
		return s
	}
	method := req.Method
	var body io.Reader
	if req.Body != nil {
		b, _ := json.Marshal(req.Body)
		body = strings.NewReader(sub(string(b)))
		if method == "" {
			method = "POST"
		}
	}
	if method == "" {
		method = "GET"
	}
	begin := time.Now()
	hr, err := http.NewRequestWithContext(r.ctx, method, strings.TrimSuffix(r.set.opts.App, "/")+sub(req.Path), body)
	if err != nil {
		return answered{err: err}
	}
	if body != nil {
		hr.Header.Set("Content-Type", "application/json")
	}
	if ua != "" {
		hr.Header.Set("User-Agent", ua)
	}
	for k, v := range req.Headers {
		hr.Header.Set(k, sub(v))
	}
	resp, err := client.Do(hr)
	if err != nil {
		return answered{err: err, took: time.Since(begin)}
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	a := answered{status: resp.StatusCode, raw: string(b), took: time.Since(begin), err: err}
	json.NewDecoder(bytes.NewReader(b)).Decode(&a.body)
	return a
}

// state reads something's state as one of the names in values, or the raw
// value in quotes.
func (r *Run) state(st *appState, vars map[string]string) (name string, whole answered) {
	a := r.ask(&st.appRequest, vars)
	if !a.ok() {
		return a.String(), a
	}
	v := str(dig(a.body, strings.Split(st.Field, ".")...))
	for n, vals := range st.Values {
		if slices.Contains(vals, v) {
			return n, a
		}
	}
	return fmt.Sprintf("%s = %q", st.Field, v), a
}

// known says whether a state is one the app's answer was read as, rather
// than an error or a value order.values does not name.
func known(st *appState, name string) bool { _, ok := st.Values[name]; return ok }

// unreadable is why a state cannot be judged.
func unreadable(st *appState, got string, a answered) string {
	if !a.ok() {
		return "The app's answer could not be read (" + clip(got, 200) + "), so this is not known."
	}
	return "The app said " + clip(got, 200) + ", which is in none of the lists under values in " + AppFile + ". Add it to the one it means, and this is checked."
}

// isNot checks that something is not in a state. An answer that cannot be
// read proves nothing either way, so it is not_checked, never passed.
func (r *Run) isNot(name string, st *appState, vars map[string]string, bad, why string) {
	got, a := r.state(st, vars)
	if !known(st, got) {
		r.skip(name, unreadable(st, got, a))
		return
	}
	r.check(name, got != bad, got, why)
}

// until waits for a state. It returns the last one seen.
func (r *Run) until(st *appState, vars map[string]string, want string) string {
	end := time.Now().Add(time.Duration(r.app.WaitSeconds) * time.Second)
	for {
		got, _ := r.state(st, vars)
		if got == want || time.Now().After(end) || r.ctx.Err() != nil {
			return got
		}
		r.sleep(150 * time.Millisecond)
	}
}

func (r *Run) sleep(d time.Duration) {
	select {
	case <-time.After(d):
	case <-r.ctx.Done():
	}
}

// batch is what a delivery of events came to.
type batch struct {
	types   []string // what was sent
	refused []string // what the app did not take, and why
}

func (b *batch) add(o batch) {
	b.types, b.refused = append(b.types, o.types...), append(b.refused, o.refused...)
}

// deliver sends events now, one after another, and reports the answers.
func (r *Run) deliver(events []*Event) (b batch) {
	for _, e := range events {
		if r.ctx.Err() != nil {
			return b
		}
		d := r.set.hooks.sendCtx(r.ctx, e, 1)
		b.types = append(b.types, e.Type)
		r.step("webhook %s: %s", e.Type, orDefault(d.Error, fmt.Sprintf("the app answered %d", d.Status)))
		if d.State != "delivered" {
			b.refused = append(b.refused, fmt.Sprintf("%s: %s", e.Type, orDefault(d.Error, fmt.Sprint(d.Status))))
		}
	}
	return b
}

// flush delivers everything held, and what that causes, in order.
func (r *Run) flush() (b batch) {
	for range 20 {
		ev := r.set.hooks.take()
		if len(ev) == 0 {
			return b
		}
		b.add(r.deliver(ev))
	}
	return b
}

// accepts checks that the app took a batch of webhooks. With nothing sent
// there is nothing to judge.
func (r *Run) accepts(name string, b batch, why string) {
	if len(b.types) == 0 {
		// Nothing was sent, so nothing is judged; this is not an edge case
		// left uncovered, and it is not recorded as one.
		return
	}
	r.check(name, len(b.refused) == 0, strings.Join(b.refused, "; "), why)
}

// gateway is the payment mock a playbook plays the customer against.
type gateway struct {
	r    *Run
	srv  *Server
	seen map[string]bool
}

// purchase is one thing the customer is buying.
type purchase struct {
	order string // the app's id
	id    string // the session, intent or PayPal order
	vars  map[string]string
	reply answered
}

// buy asks the app to start a checkout and finds what it made at the mock.
func (r *Run) buy() (*purchase, error) {
	p, err := r.start()
	if err != nil {
		return nil, err
	}
	if !p.reply.ok() {
		return nil, fmt.Errorf("the app's checkout request failed before any fault: %s", p.reply)
	}
	if p.id == "" {
		return nil, fmt.Errorf("the app answered the checkout, but made no payment at the %s mock. Is it pointed at %s?", r.pay.srv.prov.Info().Title, r.pay.srv.URL())
	}
	return p, nil
}

// start is buy without insisting that it works.
func (r *Run) start() (*purchase, error) { return r.startWith(r.app.Checkout, nil) }

// startWith starts a checkout with the request and values given.
func (r *Run) startWith(req *appRequest, vars map[string]string) (*purchase, error) {
	if r.pay.seen == nil {
		r.pay.seen = map[string]bool{}
	}
	a := r.ask(req, vars)
	if r.ctx.Err() != nil {
		return nil, r.ctx.Err()
	}
	p := &purchase{reply: a, order: str(dig(a.body, strings.Split(r.app.OrderID, ".")...))}
	p.vars = map[string]string{"order": p.order}
	if a.ok() && p.order == "" {
		return nil, fmt.Errorf("the checkout answer has no %q, so the order cannot be followed: %s", r.app.OrderID, a)
	}
	p.id = r.pay.newest()
	if p.id != "" {
		r.pay.seen[p.id] = true
	}
	r.step("customer starts a checkout: %s", a)
	return p, nil
}

func (g *gateway) with(f func()) { g.srv.mu.Lock(); defer g.srv.mu.Unlock(); f() }

func (g *gateway) stripe() *stripe { s, _ := g.srv.prov.(*stripe); return s }
func (g *gateway) paypal() *paypal { p, _ := g.srv.prov.(*paypal); return p }
func (g *gateway) paddle() *paddle { p, _ := g.srv.prov.(*paddle); return p }
func (g *gateway) mollie() *mollie { p, _ := g.srv.prov.(*mollie); return p }

// newest is the last session, intent or order the app made that no earlier
// purchase used.
func (g *gateway) newest() (id string) {
	g.with(func() {
		if s := g.stripe(); s != nil {
			for i := len(s.order) - 1; i >= 0 && id == ""; i-- {
				o := s.objs[s.order[i]]
				if k := o["object"]; (k == "checkout.session" || k == "payment_intent" && o["_invoice"] == nil && o["_session"] == nil) && !g.seen[s.order[i]] {
					id = s.order[i]
				}
			}
			return
		}
		if m := g.mollie(); m != nil {
			for i := len(m.order) - 1; i >= 0 && id == ""; i-- {
				if !g.seen[m.order[i]] {
					id = m.order[i]
				}
			}
			return
		}
		if pd := g.paddle(); pd != nil {
			for i := len(pd.order) - 1; i >= 0 && id == ""; i-- {
				k := pd.order[i]
				if t := pd.ents[k]; strings.HasPrefix(k, "txn_") && t["subscription_id"] == nil && !g.seen[k] {
					id = k
				}
			}
			return
		}
		at := ""
		for k, o := range g.paypal().orders {
			if !g.seen[k] && (id == "" || str(o["create_time"]) > at) {
				id, at = k, str(o["create_time"])
			}
		}
	})
	return id
}

// customerPays pays for a purchase with a test card. For PayPal the customer
// approves, then the app captures.
func (r *Run) customerPays(p *purchase, card string) error {
	g := r.pay
	var fail string
	g.with(func() {
		if s := g.stripe(); s != nil {
			c := testCards[card]
			o := s.objs[p.id]
			if o == nil {
				fail = "the payment is gone"
				return
			}
			if o["object"] == "checkout.session" {
				fail = s.paySession(o, c, "customer@example.com", false)
				return
			}
			if o["status"] == "succeeded" {
				return // the app confirmed it itself
			}
			pm := s.keep(s.newPM(c))
			o["payment_method"] = pm["id"]
			if bad := s.charge(o, chargeOpts{returnURL: r.set.opts.App}); bad != nil {
				fail = str(dig(bad.Body, "error", "message"))
			} else if o["status"] == "requires_action" {
				fail = "auth"
			}
			return
		}
		if m := g.mollie(); m != nil {
			switch pay := m.payments[p.id]; {
			case pay == nil:
				fail = "the payment is gone"
			case pay["status"] != "open":
				fail = "the payment is " + str(pay["status"]) + ", not open"
			default:
				m.settle(pay, "paid")
			}
			return
		}
		if pd := g.paddle(); pd != nil {
			t, c := pd.ents[p.id], paddleCards[1]
			if pc, ok := paddleCardFor(card); ok {
				c = pc
			}
			switch {
			case t == nil:
				fail = "the transaction is gone"
			case t["status"] != "draft" && t["status"] != "ready":
				fail = "the transaction is " + str(t["status"]) + ", not payable"
			default:
				switch pd.pay(t, c, "customer@example.com") {
				case payDeclined:
					fail = "the card was declined"
				case payScheduleFailed:
					fail = "could not schedule subscription work"
				}
			}
			return
		}
		if o := g.paypal().orders[p.id]; o == nil || !g.paypal().approve(o) {
			fail = "the order could not be approved"
		}
	})
	if fail != "" && fail != "auth" {
		return errors.New(fail)
	}
	if fail == "auth" {
		r.step("customer pays with the card ending %s; the bank asks for 3-D Secure", card[len(card)-4:])
		return nil
	}
	r.step("customer pays")
	if r.app.Complete != nil {
		a := r.ask(r.app.Complete, p.vars)
		r.step("the app finishes the order: %s", a)
	}
	return nil
}

// paid counts successful payments at the mock.
func (g *gateway) paid() (n int) {
	g.with(func() {
		if s := g.stripe(); s != nil {
			for _, o := range s.objs {
				if o["object"] == "charge" && o["status"] == "succeeded" {
					n++
				}
			}
			return
		}
		if m := g.mollie(); m != nil {
			for _, pay := range m.payments {
				if pay["status"] == "paid" {
					n++
				}
			}
			return
		}
		if pd := g.paddle(); pd != nil {
			for _, k := range pd.order {
				for _, pay := range asList(pd.ents[k]["payments"]) {
					if strings.HasPrefix(k, "txn_") && asMap(pay)["status"] == "captured" {
						n++
					}
				}
			}
			return
		}
		for _, c := range g.paypal().captures {
			if c["status"] != "PENDING" && c["status"] != "DECLINED" {
				n++
			}
		}
	})
	return n
}

// mails lists what the email mocks accepted.
func (r *Run) mails() (out []Sent) {
	for _, n := range r.set.order {
		srv := r.set.servers[n]
		if b := senderOf(srv.prov); b != nil {
			srv.mu.Lock()
			for _, m := range b.sent {
				out = append(out, *m)
			}
			srv.mu.Unlock()
		}
	}
	return out
}

func senderOf(p Provider) *sender {
	switch t := p.(type) {
	case *sendgrid:
		return &t.sender
	case *resend:
		return &t.sender
	case *postmark:
		return &t.sender
	case *mailgun:
		return &t.sender
	case *ses:
		return &t.sender
	case *twilio:
		return &t.sender
	}
	return nil
}

// hasMail says whether the project has a mock that takes email or texts.
func (r *Run) hasMail() bool {
	return slices.ContainsFunc(r.set.order, func(n string) bool { return senderOf(r.set.servers[n].prov) != nil })
}
