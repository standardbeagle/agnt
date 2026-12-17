package mocks

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"math/big"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// customFile is a user-written mock: .agnt/mocks/<name>.json. It is data.
// Nothing in it runs.
type customFile struct {
	Title string `json:"title"`
	// Source says where a generated file came from (from_recording). The
	// mock does not read it.
	Source      *customSource                `json:"source,omitempty"`
	Routes      []customRoute                `json:"routes"`
	Collections map[string]*customCollection `json:"collections"`
	// Auth, when set, is a header every request must carry.
	Auth *struct {
		Header string `json:"header"`
		Prefix string `json:"prefix"`
		Status int    `json:"status"`
		Body   any    `json:"body"`
	} `json:"auth"`
}

type customRoute struct {
	Method string      `json:"method"`
	Path   string      `json:"path"`
	When   *customWhen `json:"when,omitempty"`
	// Scenario makes the route stateful: it answers only while the named
	// scenario is in state (every scenario starts in "start"), and moves it
	// to next when it does.
	Scenario *customScenario `json:"scenario,omitempty"`
	// Fault is a fault on every request to this route's method and path,
	// acted out by the same engine as the mocks tool's fault action (Pro).
	Fault *FaultSpec `json:"fault,omitempty"`
	customAnswer
	// Responses are given in turn; the last one repeats.
	Responses []customAnswer `json:"responses,omitempty"`
}

// customWhen narrows a route. Every condition must hold. A reference names
// where a value is: query.<name>, header.<Name> or body.<dot.path>.
type customWhen struct {
	// Path matches the route's own :parameters by name.
	Path   map[string]string `json:"path,omitempty"`
	Query  map[string]string `json:"query,omitempty"`
	Header map[string]string `json:"header,omitempty"`
	Body   map[string]any    `json:"body,omitempty"`
	// Regex maps a reference to a regular expression its value must match.
	Regex map[string]string `json:"regex,omitempty"`
	// Present and Absent list references that must be there, or not.
	Present []string `json:"present,omitempty"`
	Absent  []string `json:"absent,omitempty"`

	res map[string]*regexp.Regexp
}

type customScenario struct {
	Name  string `json:"name"`
	State string `json:"state"`
	Next  string `json:"next,omitempty"`
}

type customAnswer struct {
	Status  int               `json:"status,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
	Body    any               `json:"body,omitempty"`
	DelayMS int               `json:"delay_ms,omitempty"`
	Webhook *struct {
		Type string `json:"type"`
		Body any    `json:"body"`
	} `json:"webhook,omitempty"`
}

// customCollection is a list the mock keeps: GET, POST, PUT, PATCH, DELETE.
type customCollection struct {
	Path     string           `json:"path"`
	ID       string           `json:"id"`
	Prefix   string           `json:"id_prefix"`
	Required []string         `json:"required"`
	Seed     []map[string]any `json:"seed"`
}

const maxDelayMS = 120_000

var methods = []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"}

type custom struct {
	srv    *Server
	dir    string
	rel    string
	secret string

	file *customFile
	// broken is why the file cannot be used, when it never could: the mock
	// answers 503 with it and reads the file again on every request.
	broken string
	mtime  time.Time
	size   int64
	ops    []Op
	hits   map[int]int
	rows   map[string][]map[string]any
	seq    int
	// states is each scenario's state; a scenario not in it is in "start".
	states map[string]string
	// gone is set once the file could not be read, so that is said once.
	gone bool
}

// readConfined reads a file that must be inside dir once links are followed.
func readConfined(dir, rel string) ([]byte, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	f, err := root.Open(filepath.Clean(rel))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	b, err := io.ReadAll(io.LimitReader(f, maxBody+1))
	if err == nil && len(b) > maxBody {
		err = errors.New("over 2 MB")
	}
	return b, err
}

// strictJSON refuses keys it does not know: a misspelled key would otherwise
// do nothing, silently.
func strictJSON(b []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	// Numbers stay as written: a 64-bit id is not rounded through float64.
	d.UseNumber()
	if err := d.Decode(v); err != nil {
		return err
	}
	if _, err := d.Token(); err != io.EOF {
		return errors.New("there is more after the JSON document")
	}
	return nil
}

func newCustom(srv *Server, dir, rel string) (*custom, error) {
	if !filepath.IsLocal(rel) {
		return nil, fmt.Errorf("file %s must be a path inside the project", rel)
	}
	c := &custom{srv: srv, dir: dir, rel: rel, secret: stableSecret(srv, "mock_")}
	if err := c.load(); err != nil {
		// It still runs, so that fixing the file is enough to turn it on.
		c.broken = err.Error()
		if st, err := os.Stat(filepath.Join(dir, rel)); err == nil {
			c.mtime, c.size = st.ModTime(), st.Size()
		}
		return c, fmt.Errorf("%s: %w", rel, err)
	}
	return c, nil
}

func (c *custom) load() error {
	b, err := readConfined(c.dir, c.rel)
	if err != nil {
		return err
	}
	f := &customFile{}
	if err := strictJSON(b, f); err != nil {
		return err
	}
	if err := f.check(); err != nil {
		return err
	}
	c.file = f
	if st, err := os.Stat(filepath.Join(c.dir, c.rel)); err == nil {
		c.mtime, c.size = st.ModTime(), st.Size()
	}
	c.build()
	c.Reset()
	return nil
}

func (f *customFile) check() error {
	if len(f.Routes) == 0 && len(f.Collections) == 0 {
		return errors.New("it has no routes and no collections")
	}
	answer := func(at string, a *customAnswer) error {
		if a.Status == 0 {
			a.Status = 200
		}
		if a.Status < 200 || a.Status > 599 {
			return fmt.Errorf("%s: status %d is not between 200 and 599", at, a.Status)
		}
		if a.DelayMS < 0 || a.DelayMS > maxDelayMS {
			return fmt.Errorf("%s: delay_ms %d is not between 0 and %d", at, a.DelayMS, maxDelayMS)
		}
		if a.Webhook != nil && a.Webhook.Type == "" {
			return fmt.Errorf("%s: webhook needs a type", at)
		}
		if a.Webhook != nil {
			if err := templates(at+" webhook", a.Webhook.Body); err != nil {
				return err
			}
		}
		if err := headerTemplates(at, a.Headers); err != nil {
			return err
		}
		if len(a.Headers) > 0 {
			canon := make(map[string]string, len(a.Headers))
			for k, v := range a.Headers {
				ck := http.CanonicalHeaderKey(k)
				if _, dup := canon[ck]; dup {
					return fmt.Errorf("%s: header %s is given twice", at, ck)
				}
				canon[ck] = v
			}
			a.Headers = canon
		}
		return templates(at, a.Body)
	}
	faultCount := 0
	for i := range f.Routes {
		r := &f.Routes[i]
		r.Method = strings.ToUpper(orDefault(r.Method, "GET"))
		at := fmt.Sprintf("routes[%d] (%s %s)", i, r.Method, r.Path)
		if !slices.Contains(methods, r.Method) {
			return fmt.Errorf("%s: method is not one of %s", at, strings.Join(methods, ", "))
		}
		if !strings.HasPrefix(r.Path, "/") {
			return fmt.Errorf("%s: path must start with /", at)
		}
		if len(r.Responses) > 0 && (r.Body != nil || r.Status != 0 || len(r.Headers) > 0 || r.DelayMS != 0 || r.Webhook != nil) {
			return fmt.Errorf("%s: give either responses or the route's own status, headers, body, delay_ms and webhook, not both; put them in each response", at)
		}
		if err := r.When.check(at); err != nil {
			return err
		}
		if r.When != nil {
			for key := range r.When.Path {
				if !hasRouteParam(r.Path, key) {
					return fmt.Errorf("%s: when.path %q is not a parameter of this route", at, key)
				}
			}
		}
		if sc := r.Scenario; sc != nil {
			if !scenarioName.MatchString(sc.Name) || !scenarioName.MatchString(sc.State) || (sc.Next != "" && !scenarioName.MatchString(sc.Next)) {
				return fmt.Errorf("%s: scenario name, state and next are letters, digits, - and _ (up to 64)", at)
			}
		}
		if r.Fault != nil {
			if r.Fault.Path != "" || len(r.Fault.Methods) > 0 {
				return fmt.Errorf("%s: a route's fault takes the route's own method and path; leave its path and methods out", at)
			}
			if r.When != nil || r.Scenario != nil {
				return fmt.Errorf("%s: a fault acts on every request to its method and path, so it cannot sit on a route with when or scenario; give it a route of its own", at)
			}
			faultCount++
			if faultCount > maxFaults {
				return fmt.Errorf("%s: a mock file can declare at most %d route faults", at, maxFaults)
			}
			_, err := faultRule(r.Fault.forRoute(r.Method, r.Path))
			if err != nil {
				return fmt.Errorf("%s: fault: %v", at, err)
			}
			for j, o := range f.Routes {
				if j != i && strings.EqualFold(orDefault(o.Method, "GET"), r.Method) && routesOverlap(r.Path, o.Path) {
					return fmt.Errorf("%s: its fault would also hit routes[%d] (%s); a fault needs its method and path to itself", at, j, o.Path)
				}
			}
			for name, col := range f.Collections {
				if col == nil {
					continue
				}
				base := strings.TrimSuffix(col.Path, "/")
				list := r.Method == "GET" || r.Method == "POST"
				item := r.Method == "GET" || r.Method == "PUT" || r.Method == "PATCH" || r.Method == "DELETE"
				if list && routesOverlap(r.Path, base) || item && routesOverlap(r.Path, base+"/{id}") {
					return fmt.Errorf("%s: its fault would also hit collections.%s (%s)", at, name, col.Path)
				}
			}
		}
		if err := answer(at, &r.customAnswer); err != nil {
			return err
		}
		for j := range r.Responses {
			if err := answer(fmt.Sprintf("%s responses[%d]", at, j), &r.Responses[j]); err != nil {
				return err
			}
		}
	}
	for n, c := range f.Collections {
		if c == nil || !strings.HasPrefix(c.Path, "/") {
			return fmt.Errorf("collections.%s: path must start with /", n)
		}
		c.Path, c.ID = strings.TrimSuffix(c.Path, "/"), orDefault(c.ID, "id")
		seen := map[string]bool{}
		for i, row := range c.Seed {
			id := str(row[c.ID])
			if id == "" || seen[id] {
				return fmt.Errorf("collections.%s: seed[%d] needs its own %s", n, i, c.ID)
			}
			seen[id] = true
		}
	}
	return nil
}

var tmplRe = regexp.MustCompile(`\{\{\s*([^{}]*?)\s*\}\}`)
var tmplOK = regexp.MustCompile(`^(uuid|now|now\.unix|now\.unix_ms|seq|literal\.open|literal\.close|path\.[\w-]+|query\.[\w-]+|header\.[\w-]+|body(\.[\w-]+)+)$`)

var scenarioName = regexp.MustCompile(`^[\w-]{1,64}$`)

// refRe is a reference in when: query.<name>, header.<Name>, body.<dot.path>.
var refRe = regexp.MustCompile(`^(path\.[\w-]+|query\.[^.\s]+|header\.[\w-]+|body(\.[^.\s]+)+)$`)

// maxWhenRegex bounds a when regex. Go's regexp runs in linear time, so the
// bound is on the pattern, which is compiled once, at load.
const maxWhenRegex = 256

func (w *customWhen) check(at string) error {
	if w == nil {
		return nil
	}
	refs := append(append([]string{}, w.Present...), w.Absent...)
	for k := range w.Regex {
		refs = append(refs, k)
	}
	for _, r := range refs {
		if len(r) > 256 || !refRe.MatchString(r) {
			return fmt.Errorf("%s: when: %q is not a reference. Use path.<name>, query.<name>, header.<Name> or body.<dot.path>", at, clip(r, 80))
		}
	}
	w.res = map[string]*regexp.Regexp{}
	for k, p := range w.Regex {
		if len(p) > maxWhenRegex {
			return fmt.Errorf("%s: when.regex %s is over %d characters", at, k, maxWhenRegex)
		}
		re, err := regexp.Compile(p)
		if err != nil {
			return fmt.Errorf("%s: when.regex %s is not a regular expression: %v", at, k, err)
		}
		w.res[k] = re
	}
	return nil
}

// headerTemplates refuses what a header must not carry: a placeholder in
// Content-Type (a request could choose how its echo is rendered) or a
// header name that is not a token.
func headerTemplates(at string, h map[string]string) error {
	for k, v := range h {
		if !customHeaderOK(k) {
			return fmt.Errorf("%s: a project's own mock may not set header %s", at, k)
		}
		if !tmplName.MatchString(k) {
			return fmt.Errorf("%s: %q is not a header name", at, clip(k, 60))
		}
		if strings.EqualFold(k, "Content-Type") && tmplRe.MatchString(v) {
			return fmt.Errorf("%s: Content-Type cannot hold a placeholder; the request must not choose how the answer is read", at)
		}
		if err := templates(at+" header "+k, v); err != nil {
			return err
		}
	}
	return nil
}

// headerValue makes a filled-in header value safe to send: no control
// characters (a CR or LF would end the header), at most 4096 bytes.
func headerValue(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\t' || r == 0x7f {
			return -1
		}
		return r
	}, s)
	if len(s) > 4096 {
		s = s[:4096]
	}
	return s
}

// templates refuses a placeholder the mock does not know.
func templates(at string, v any) error {
	switch t := v.(type) {
	case string:
		for _, m := range tmplRe.FindAllStringSubmatch(t, -1) {
			if !tmplOK.MatchString(m[1]) {
				return fmt.Errorf("%s: {{%s}} is not a placeholder. Use uuid, now, now.unix, now.unix_ms, seq, path.x, query.x, header.X, body.x, literal.open or literal.close", at, m[1])
			}
		}
	case map[string]any:
		for _, c := range t {
			if err := templates(at, c); err != nil {
				return err
			}
		}
	case []any:
		for _, c := range t {
			if err := templates(at, c); err != nil {
				return err
			}
		}
	}
	return nil
}

func (c *custom) Info() Info {
	title := c.srv.cfg.Name
	if c.file != nil && c.file.Title != "" {
		title = c.file.Title
	}
	limits := []string{"Written by this project in " + c.rel}
	if c.broken != "" {
		limits = append(limits, "Not usable yet: "+c.broken)
	}
	return Info{Name: c.srv.cfg.Name, Title: title, Kind: "custom", Override: []string{"Use " + envName(c.srv.cfg.Name) + "_URL in place of the service's address"},
		Webhooks: "X-Mock-Signature: t=<unix time>,v1=<HMAC-SHA256 of \"t.body\">, secret in " + envName(c.srv.cfg.Name) + "_WEBHOOK_SECRET", Limits: limits}
}
func (c *custom) Ops() []Op { return c.ops }
func (c *custom) Env() [][2]string {
	return [][2]string{{envName(c.srv.cfg.Name) + "_WEBHOOK_SECRET", c.secret}}
}
func (c *custom) Idempotency() *Idempotency { return nil }

func (c *custom) Reset() {
	c.hits, c.rows, c.seq, c.states = map[int]int{}, map[string][]map[string]any{}, 0, map[string]string{}
	if c.file == nil {
		return
	}
	for n, col := range c.file.Collections {
		for _, r := range col.Seed {
			c.rows[n] = append(c.rows[n], clone(map[string]any(r)).(map[string]any))
		}
	}
}

func (c *custom) Fail(q *Req, why Failure, status int, msg string) Reply {
	return Reply{Status: status, Body: object{"error": msg}}
}

// refresh loads the file again when it has changed. A broken edit keeps the
// working version and says so; a file that never worked is tried again.
func (c *custom) refresh() {
	st, err := os.Stat(filepath.Join(c.dir, c.rel))
	if err != nil {
		if !c.gone {
			c.gone = true
			c.srv.set.opts.Warn(c.srv.cfg.Name, c.rel+" cannot be read ("+err.Error()+"), so the version read last still answers")
		}
		return
	}
	c.gone = false
	if st.ModTime().Equal(c.mtime) && st.Size() == c.size {
		return
	}
	c.mtime, c.size = st.ModTime(), st.Size()
	if err := c.load(); err != nil {
		if c.broken != "" {
			c.broken = err.Error()
			c.srv.set.opts.Warn(c.srv.cfg.Name, c.rel+" is still not usable, so the mock answers 503: "+err.Error())
			return
		}
		c.srv.set.opts.Warn(c.srv.cfg.Name, c.rel+" was changed and is not usable, so the previous version still answers: "+err.Error())
		return
	}
	c.broken = ""
	c.srv.setRoutes(c.ops)
	c.srv.routeFaults()
}

// routeFaultPrefix names the faults a project's own mock file declares on its
// routes. The mocks tool's fault action numbers its own (fault-N).
const routeFaultPrefix = "route-"

// routeFaults installs the faults a project's own mock file declares on its
// routes, replacing the ones it installed before: at start, when the file
// changes, and after a reset. They are acted out by the same engine as the
// tool's faults, so the per-request Pro check applies to them too. The caller
// holds srv.mu, or srv is not serving yet.
func (srv *Server) routeFaults() {
	c, ok := srv.prov.(*custom)
	if !ok || srv.faults == nil {
		return
	}
	for _, r := range srv.faults.Snapshot().Rules {
		if strings.HasPrefix(r.ID, routeFaultPrefix) {
			srv.faults.RemoveRule(r.ID)
		}
	}
	if c.file == nil {
		return
	}
	added := false
	for i, r := range c.file.Routes {
		if r.Fault == nil {
			continue
		}
		rule, err := faultRule(r.Fault.forRoute(r.Method, r.Path))
		if err != nil {
			continue // checked when the file was loaded
		}
		rule.ID = fmt.Sprintf("%s%d", routeFaultPrefix, i)
		if err := srv.faults.AddRule(rule); err != nil {
			srv.set.opts.Warn(srv.cfg.Name, fmt.Sprintf("the fault on routes[%d] in %s could not be installed: %v", i, c.rel, err))
			continue
		}
		added = true
	}
	if added {
		srv.faults.Enable()
	}
}

func (c *custom) Before(q *Req) *Reply {
	// The shared decoder uses float64. Read JSON objects again with
	// UseNumber so when.body and echoes see the exact recorded number.
	if raw := bytes.TrimSpace(q.Raw); len(raw) > 0 && raw[0] == '{' {
		ct, _, _ := mime.ParseMediaType(q.Header.Get("Content-Type"))
		if ct == "" || strings.HasSuffix(ct, "json") {
			var fields map[string]any
			if err := strictJSON(raw, &fields); err != nil {
				return &Reply{Status: 400, Body: object{"error": "the JSON body is malformed"}}
			}
			q.Form = fields
		}
	}
	if a := c.file.Auth; a != nil {
		v := q.Header.Get(a.Header)
		if v == "" || !strings.HasPrefix(v, a.Prefix) {
			body := a.Body
			if body == nil {
				body = object{"error": "missing " + a.Header}
			}
			st := a.Status
			if st < 400 || st > 499 {
				st = 401
			}
			return &Reply{Status: st, Body: body}
		}
	}
	return nil
}

var colonRe = regexp.MustCompile(`:(\w+)`)

func isHTML(ctype string) bool {
	ct := strings.ToLower(strings.TrimSpace(ctype))
	return strings.HasPrefix(ct, "text/html") || strings.Contains(ct, "xml") || strings.HasPrefix(ct, "image/svg")
}

// build turns routes and collections into operations. Routes that share a
// method and path are tried in order.
func (c *custom) build() {
	c.ops = nil
	group := map[string][]int{}
	var keys []string
	for i, r := range c.file.Routes {
		k := r.Method + " " + colonRe.ReplaceAllString(r.Path, "{$1}")
		if group[k] == nil {
			keys = append(keys, k)
		}
		group[k] = append(group[k], i)
	}
	// An operation keeps the routes it was built from: the file can be
	// loaded again, with fewer routes, between matching and answering.
	routes := c.file.Routes
	for _, k := range keys {
		m, p, _ := strings.Cut(k, " ")
		idx := group[k]
		c.ops = append(c.ops, Op{Method: m, Path: p, Do: func(q *Req) Reply { return c.route(q, routes, idx) }})
	}
	for n, col := range c.file.Collections {
		item := col.Path + "/{id}"
		add := func(m, p string, do func(*Req, string, *customCollection) Reply) {
			if group[m+" "+p] == nil {
				c.ops = append(c.ops, Op{Method: m, Path: p, Do: func(q *Req) Reply { return do(q, n, col) }})
			}
		}
		add("GET", col.Path, func(_ *Req, n string, _ *customCollection) Reply {
			out := []any{}
			for _, r := range c.rows[n] {
				out = append(out, r)
			}
			return Reply{Status: 200, Body: clone(out)}
		})
		add("POST", col.Path, c.insert)
		add("GET", item, c.item)
		add("PUT", item, c.item)
		add("PATCH", item, c.item)
		add("DELETE", item, c.item)
	}
}

func (c *custom) insert(q *Req, n string, col *customCollection) Reply {
	for _, f := range col.Required {
		if q.Form[f] == nil {
			return Reply{Status: 400, Body: object{"error": f + " is required"}}
		}
	}
	row, _ := clone(q.Form).(map[string]any)
	if str(row[col.ID]) == "" {
		row[col.ID] = col.Prefix + c.srv.set.ids.str(alnum, 16)
	} else if c.find(n, col, str(row[col.ID])) >= 0 {
		return Reply{Status: 409, Body: object{"error": col.ID + " already exists"}}
	}
	if len(c.rows[n]) >= 10_000 {
		return Reply{Status: 507, Body: object{"error": "agnt mock: this collection is full (10000 rows)"}}
	}
	c.rows[n] = append(c.rows[n], row)
	return Reply{Status: 201, Body: clone(row)}
}

func (c *custom) find(n string, col *customCollection, id string) int {
	return slices.IndexFunc(c.rows[n], func(r map[string]any) bool { return str(r[col.ID]) == id })
}

func (c *custom) item(q *Req, n string, col *customCollection) Reply {
	i := c.find(n, col, q.Path["id"])
	if i < 0 {
		return Reply{Status: 404, Body: object{"error": "not found"}}
	}
	row := c.rows[n][i]
	switch q.Method {
	case "DELETE":
		c.rows[n] = slices.Delete(c.rows[n], i, i+1)
		return Reply{Status: 204}
	case "PUT", "PATCH":
		next := map[string]any{}
		if q.Method == "PATCH" {
			next = row
		}
		for k, v := range q.Form {
			next[k] = v
		}
		next[col.ID] = q.Path["id"]
		c.rows[n][i] = next
		row = next
	}
	return Reply{Status: 200, Body: clone(row)}
}

func (c *custom) route(q *Req, routes []customRoute, idx []int) Reply {
	for _, i := range idx {
		r := &routes[i]
		if !c.applies(q, r) {
			continue
		}
		if sc := r.Scenario; sc != nil {
			if orDefault(c.states[sc.Name], "start") != sc.State {
				continue
			}
			if sc.Next != "" {
				c.states[sc.Name] = sc.Next
			}
		}
		a := r.customAnswer
		if len(r.Responses) > 0 {
			a = r.Responses[min(c.hits[i], len(r.Responses)-1)]
		}
		c.hits[i]++
		c.seq++
		h := map[string]string{}
		for k, v := range a.Headers {
			h[k] = headerValue(textOf(c.fill(q, v)))
		}
		rep := Reply{Status: a.Status, Header: h, Delay: time.Duration(a.DelayMS) * time.Millisecond}
		if a.Body != nil {
			if s, ok := a.Body.(string); ok {
				rep.Type = orDefault(h["Content-Type"], "text/plain; charset=utf-8")
				if isHTML(rep.Type) {
					// What the request says goes into a page as text, never markup.
					rep.Raw = []byte(tmplRe.ReplaceAllStringFunc(s, func(m string) string {
						return html.EscapeString(textOf(c.fill(q, m)))
					}))
				} else {
					rep.Raw = []byte(textOf(c.fill(q, s)))
				}
			} else {
				rep.Body = c.fill(q, a.Body)
			}
		}
		if a.Webhook != nil {
			id := "evt_" + c.srv.set.ids.str(alnum, 16)
			c.srv.set.hooks.Emit(&Event{ID: id, Service: c.srv.cfg.Name, Type: a.Webhook.Type, URL: c.srv.cfg.Webhook, Body: jsonBytes(c.fill(q, a.Webhook.Body)), CType: "application/json", Sign: c.sign})
		}
		return rep
	}
	q.Note("the path is in %s, but none of its routes applies: their `when` conditions do not match, or their scenario is in another state", c.rel)
	return Reply{Status: 501, Body: object{"error": "agnt mock: no route's conditions match this request"}}
}

// textOf writes a filled-in value as text: a missing one is empty, a number
// is written as JSON writes it (never 1e+06), anything else as JSON.
func textOf(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case string:
		return t
	}
	return string(jsonBytes(v))
}

func (c *custom) sign(body []byte, at time.Time) map[string]string {
	t := strconv.FormatInt(at.Unix(), 10)
	m := hmac.New(sha256.New, []byte(c.secret))
	m.Write([]byte(t + "."))
	m.Write(body)
	return map[string]string{"X-Mock-Signature": "t=" + t + ",v1=" + hex.EncodeToString(m.Sum(nil))}
}

func (c *custom) applies(q *Req, r *customRoute) bool {
	if r.When == nil {
		return true
	}
	for k, v := range r.When.Path {
		if q.Path[k] != v {
			return false
		}
	}
	for k, v := range r.When.Query {
		got, ok := q.Query[k]
		if !ok || len(got) == 0 || got[0] != v {
			return false
		}
	}
	for k, v := range r.When.Header {
		got := q.Header.Values(k)
		if len(got) == 0 || got[0] != v {
			return false
		}
	}
	for k, v := range r.When.Body {
		got, ok := digOK(q.Form, strings.Split(k, ".")...)
		if !ok || !sameJSONValue(got, v) {
			return false
		}
	}
	for _, ref := range r.When.Present {
		if _, ok := refValue(q, ref); !ok {
			return false
		}
	}
	for _, ref := range r.When.Absent {
		if _, ok := refValue(q, ref); ok {
			return false
		}
	}
	for ref, re := range r.When.res {
		v, ok := refValue(q, ref)
		if !ok || !re.MatchString(v) {
			return false
		}
	}
	return true
}

// refValue reads a when reference from the request: its value as text, and
// whether it is there at all.
func refValue(q *Req, ref string) (string, bool) {
	src, rest, _ := strings.Cut(ref, ".")
	switch src {
	case "path":
		v, ok := q.Path[rest]
		return v, ok && v != ""
	case "query":
		v, ok := q.Query[rest]
		if !ok || len(v) == 0 {
			return "", false
		}
		return v[0], true
	case "header":
		v := q.Header.Values(rest)
		if len(v) == 0 {
			return "", false
		}
		return v[0], true
	}
	v, ok := digOK(q.Form, strings.Split(rest, ".")...)
	if !ok {
		return "", false
	}
	if s, ok := v.(string); ok {
		return s, true
	}
	return string(jsonBytes(v)), true
}

// sameJSONValue compares two decoded JSON values, numbers by value: a file's
// 1.0 matches a request's 1, and a 64-bit id compares exactly.
func sameJSONValue(a, b any) bool {
	na, aok := jsonNumberText(a)
	nb, bok := jsonNumberText(b)
	if aok && bok {
		x, ok1 := new(big.Rat).SetString(na)
		y, ok2 := new(big.Rat).SetString(nb)
		if ok1 && ok2 {
			return x.Cmp(y) == 0
		}
	}
	return string(jsonBytes(a)) == string(jsonBytes(b))
}

func jsonNumberText(v any) (string, bool) {
	switch t := v.(type) {
	case json.Number:
		return t.String(), true
	case float64:
		return strconv.FormatFloat(t, 'g', -1, 64), true
	}
	return "", false
}

// digOK is dig that tells a missing field from one that is null.
func digOK(v any, keys ...string) (any, bool) {
	for _, k := range keys {
		m, ok := v.(map[string]any)
		if !ok {
			return nil, false
		}
		if v, ok = m[k]; !ok {
			return nil, false
		}
	}
	return v, true
}

func hasRouteParam(path, name string) bool {
	for _, seg := range strings.Split(colonRe.ReplaceAllString(path, "{$1}"), "/") {
		if name != "" && strings.HasPrefix(seg, "{"+name+"}") {
			return true
		}
	}
	return false
}

func routeParam(seg string) bool {
	return strings.HasPrefix(seg, ":") || strings.HasPrefix(seg, "{") && strings.HasSuffix(seg, "}")
}

// Two patterns overlap unless a pair of literal segments disagrees.
func routesOverlap(a, b string) bool {
	left, right := strings.Split(strings.Trim(a, "/"), "/"), strings.Split(strings.Trim(b, "/"), "/")
	if len(left) != len(right) {
		return false
	}
	for i, s := range left {
		if s != right[i] && !routeParam(s) && !routeParam(right[i]) {
			return false
		}
	}
	return true
}

// fill replaces placeholders. A string that is one placeholder keeps the
// value's type, so "{{body.qty}}" stays a number.
func (c *custom) fill(q *Req, v any) any {
	switch t := v.(type) {
	case string:
		if m := tmplRe.FindStringSubmatch(t); m != nil && m[0] == t {
			return c.value(q, m[1])
		}
		return tmplRe.ReplaceAllStringFunc(t, func(s string) string {
			x := c.value(q, tmplRe.FindStringSubmatch(s)[1])
			return textOf(x)
		})
	case map[string]any:
		m := make(map[string]any, len(t))
		for k, x := range t {
			m[k] = c.fill(q, x)
		}
		return m
	case []any:
		l := make([]any, len(t))
		for i, x := range t {
			l[i] = c.fill(q, x)
		}
		return l
	}
	return v
}

func (c *custom) value(q *Req, name string) any {
	switch name {
	case "uuid":
		return c.srv.set.ids.uuid()
	case "now":
		return c.srv.set.Now().UTC().Format(time.RFC3339)
	case "now.unix":
		return c.srv.set.Now().Unix()
	case "now.unix_ms":
		return c.srv.set.Now().UnixMilli()
	case "seq":
		return c.seq
	case "literal.open":
		return "{{"
	case "literal.close":
		return "}}"
	}
	src, rest, _ := strings.Cut(name, ".")
	var v any
	var ok bool
	switch src {
	case "path":
		v, ok = q.Path[rest]
	case "query":
		_, ok = q.Query[rest]
		v = q.Query.Get(rest)
	case "header":
		_, ok = q.Header[http.CanonicalHeaderKey(rest)]
		v = q.Header.Get(rest)
	default:
		v, ok = digOK(q.Form, strings.Split(rest, ".")...)
	}
	if !ok {
		// Left empty, but said: a misspelt placeholder must not pass unseen.
		q.Note("{{%s}} has no value in this request, so it was left empty", clip(name, 60))
	}
	return v
}
