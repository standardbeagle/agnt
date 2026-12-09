package devoidc

// Persona handoff: run another person's step of a multi-user flow as that
// persona, through the dev proxy, while the developer stays signed in as
// themselves. A handoff is a JSON file in the project's .agnt/handoffs,
// written by the AI or by hand. See docs/design/2026-12-09-persona-handoff.md.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxHandoffFile     = 64 << 10
	maxHandoffFiles    = 50
	maxHandoffRequests = 10
	maxHandoffBody     = 1 << 20
	handoffSnippet     = 300
	handoffTimeout     = 10 * time.Second
)

// Handoff is one other-party action, as written in .agnt/handoffs/<name>.json.
type Handoff struct {
	Label    string           `json:"label"`
	Persona  string           `json:"persona"`
	Client   string           `json:"client,omitempty"`
	Page     string           `json:"page,omitempty"`
	Auth     string           `json:"auth,omitempty"`  // "session" (default) or "bearer"
	After    string           `json:"after,omitempty"` // "none" (default) or "reload"
	Requests []HandoffRequest `json:"requests"`
}

// HandoffRequest is one request a handoff sends to the app.
type HandoffRequest struct {
	Method  string            `json:"method"`
	Path    string            `json:"path"`
	Body    json.RawMessage   `json:"body,omitempty"`
	Form    map[string]string `json:"form,omitempty"`
	Expect  int               `json:"expect,omitempty"`
	Capture map[string]string `json:"capture,omitempty"`
}

// HandoffView is a handoff as the persona chip and the devauth tool list it.
type HandoffView struct {
	Name        string   `json:"name"`
	Label       string   `json:"label"`
	Persona     string   `json:"persona"`
	PersonaName string   `json:"persona_name,omitempty"`
	Requests    []string `json:"requests,omitempty"`
	Page        string   `json:"page,omitempty"`
	// Ready: the current page matches (or the handoff needs no page).
	Ready bool   `json:"ready"`
	Error string `json:"error,omitempty"`
}

// HandoffStep is one request's outcome.
type HandoffStep struct {
	Method  string `json:"method"`
	Path    string `json:"path"`
	Status  int    `json:"status,omitempty"`
	OK      bool   `json:"ok"`
	Snippet string `json:"snippet,omitempty"`
}

// HandoffResult is what a run returns to the chip and the tool.
type HandoffResult struct {
	RunID       string        `json:"run_id"`
	Name        string        `json:"name"`
	Persona     string        `json:"persona"`
	PersonaName string        `json:"persona_name,omitempty"`
	OK          bool          `json:"ok"`
	Steps       []HandoffStep `json:"steps,omitempty"`
	Error       string        `json:"error,omitempty"`
	Message     string        `json:"message"`
	After       string        `json:"after,omitempty"`
}

var (
	handoffNamePattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
	handoffVarPattern     = regexp.MustCompile(`\{([a-z_][a-z0-9_]{0,31})\}`)
	handoffCapturePattern = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,31}$`)
	handoffMethods        = map[string]bool{"GET": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true}
)

// loadHandoff reads and validates one handoff file. The error names what is
// wrong in words the developer can act on.
func loadHandoff(cfg *Config, name string) (*Handoff, error) {
	if cfg.HandoffDir == "" {
		return nil, errors.New("this project has no .agnt/handoffs directory")
	}
	if !handoffNamePattern.MatchString(name) {
		return nil, fmt.Errorf("%q is not a handoff name (lowercase letters, digits, - and _)", name)
	}
	path := filepath.Join(cfg.HandoffDir, name+".json")
	fi, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("no handoff %q (%s)", name, path)
	}
	if fi.Size() > maxHandoffFile {
		return nil, fmt.Errorf("%s is larger than %d KB", path, maxHandoffFile>>10)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var h Handoff
	if err := dec.Decode(&h); err != nil {
		return nil, fmt.Errorf("%s: %v", filepath.Base(path), err)
	}
	if err := validateHandoff(cfg, &h); err != nil {
		return nil, fmt.Errorf("%s: %v", filepath.Base(path), err)
	}
	return &h, nil
}

func validateHandoff(cfg *Config, h *Handoff) error {
	if strings.TrimSpace(h.Label) == "" {
		return errors.New("label is required")
	}
	if _, ok := cfg.Personas[h.Persona]; !ok {
		return fmt.Errorf("persona %q is not declared in dev-oidc", h.Persona)
	}
	if h.Client == "" {
		if len(cfg.Clients) != 1 {
			return errors.New("client is required when dev-oidc declares more than one client")
		}
		for id := range cfg.Clients {
			h.Client = id
		}
	}
	if _, ok := cfg.Clients[h.Client]; !ok {
		return fmt.Errorf("client %q is not declared in dev-oidc", h.Client)
	}
	switch h.Auth {
	case "", "session", "bearer":
	default:
		return fmt.Errorf("auth must be \"session\" or \"bearer\", not %q", h.Auth)
	}
	switch h.After {
	case "", "none", "reload":
	default:
		return fmt.Errorf("after must be \"none\" or \"reload\", not %q", h.After)
	}
	if h.Page != "" {
		if err := checkAppPath(h.Page); err != nil {
			return fmt.Errorf("page: %v", err)
		}
	}
	if len(h.Requests) == 0 || len(h.Requests) > maxHandoffRequests {
		return fmt.Errorf("a handoff sends 1 to %d requests", maxHandoffRequests)
	}
	for i, rq := range h.Requests {
		if !handoffMethods[rq.Method] {
			return fmt.Errorf("request %d: method %q (use GET, POST, PUT, PATCH or DELETE)", i+1, rq.Method)
		}
		if err := checkAppPath(rq.Path); err != nil {
			return fmt.Errorf("request %d: %v", i+1, err)
		}
		if len(rq.Body) > 0 && rq.Form != nil {
			return fmt.Errorf("request %d: body and form are exclusive", i+1)
		}
		if rq.Expect != 0 && (rq.Expect < 100 || rq.Expect > 599) {
			return fmt.Errorf("request %d: expect %d is not an HTTP status", i+1, rq.Expect)
		}
		for k, ptr := range rq.Capture {
			if !handoffCapturePattern.MatchString(k) {
				return fmt.Errorf("request %d: capture name %q", i+1, k)
			}
			if ptr != "" && !strings.HasPrefix(ptr, "/") {
				return fmt.Errorf("request %d: capture %s must be a JSON pointer like /0/id", i+1, k)
			}
		}
	}
	return nil
}

// checkAppPath keeps every request on the proxied app: a path, never a URL,
// and never agnt's own routes.
func checkAppPath(p string) error {
	switch {
	case !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//"):
		return fmt.Errorf("path %q must start with a single /", p)
	case strings.ContainsAny(p, "\\\r\n\t ") || strings.Contains(p, "://"):
		return fmt.Errorf("path %q has a scheme, a backslash or whitespace", p)
	}
	pathOnly := p
	if i := strings.IndexAny(pathOnly, "?#"); i >= 0 {
		pathOnly = pathOnly[:i]
	}
	for _, seg := range strings.Split(pathOnly, "/") {
		if seg == ".." || seg == "." {
			return fmt.Errorf("path %q has a . or .. segment", p)
		}
	}
	lower := strings.ToLower(pathOnly)
	if strings.HasPrefix(lower, "/__agnt") || strings.HasPrefix(lower, "/__devtool") {
		return fmt.Errorf("path %q is one of agnt's own routes", p)
	}
	return nil
}

// matchPage matches a page pattern ("/requests/{id}") against the
// developer's current path and returns its variables, or nil when it does
// not match.
func matchPage(pattern, page string) map[string]string {
	if i := strings.IndexAny(page, "?#"); i >= 0 {
		page = page[:i]
	}
	ps := strings.Split(strings.Trim(pattern, "/"), "/")
	gs := strings.Split(strings.Trim(page, "/"), "/")
	if len(ps) != len(gs) {
		return nil
	}
	vars := map[string]string{}
	for i, seg := range ps {
		if m := handoffVarPattern.FindStringSubmatch(seg); m != nil && m[0] == seg {
			v, err := url.PathUnescape(gs[i])
			if err != nil || v == "" {
				return nil
			}
			vars[m[1]] = v
			continue
		}
		if seg != gs[i] {
			return nil
		}
	}
	return vars
}

// fill replaces {name} with vars[name]; escape applies to each value. The
// names it could not fill are returned.
func fill(s string, vars map[string]string, escape func(string) string) (string, []string) {
	var missing []string
	out := handoffVarPattern.ReplaceAllStringFunc(s, func(m string) string {
		name := m[1 : len(m)-1]
		v, ok := vars[name]
		if !ok {
			missing = append(missing, name)
			return m
		}
		if escape != nil {
			return escape(v)
		}
		return v
	})
	return out, missing
}

func fillJSON(v any, vars map[string]string, missing *[]string) any {
	switch x := v.(type) {
	case string:
		s, m := fill(x, vars, nil)
		*missing = append(*missing, m...)
		return s
	case []any:
		for i := range x {
			x[i] = fillJSON(x[i], vars, missing)
		}
	case map[string]any:
		for k := range x {
			x[k] = fillJSON(x[k], vars, missing)
		}
	}
	return v
}

// handoffViews lists every handoff in the project for page.
func handoffViews(cfg *Config, page string) []HandoffView {
	if cfg.HandoffDir == "" {
		return nil
	}
	entries, err := os.ReadDir(cfg.HandoffDir)
	if err != nil {
		return nil
	}
	var views []HandoffView
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		if len(views) == maxHandoffFiles {
			views = append(views, HandoffView{Name: "…", Error: fmt.Sprintf("more than %d handoffs; the rest are not listed", maxHandoffFiles)})
			break
		}
		name := strings.TrimSuffix(e.Name(), ".json")
		h, err := loadHandoff(cfg, name)
		if err != nil {
			views = append(views, HandoffView{Name: name, Label: name, Error: err.Error()})
			continue
		}
		v := HandoffView{Name: name, Persona: h.Persona, PersonaName: cfg.Personas[h.Persona].DisplayName, Page: h.Page}
		vars := map[string]string{}
		v.Ready = true
		if h.Page != "" {
			if m := matchPage(h.Page, page); m != nil {
				vars = m
			} else {
				v.Ready = false
			}
		}
		v.Label, _ = fill(h.Label, vars, nil)
		for _, rq := range h.Requests {
			p, _ := fill(rq.Path, vars, url.PathEscape)
			v.Requests = append(v.Requests, rq.Method+" "+p)
		}
		views = append(views, v)
	}
	sort.SliceStable(views, func(i, j int) bool { return views[i].Name < views[j].Name })
	return views
}

// handoffSession is a persona's signed-in session with the app.
type handoffSession struct {
	login  *http.Client // follows redirects, for the sign-in
	direct *http.Client // does not, for the handoff's own requests
	// base is the origin the sign-in landed on. The app's cookies belong to
	// that host, which may be another loopback name for this proxy
	// (localhost vs 127.0.0.1), so the handoff's requests go there.
	base string
}

// sameProxy reports whether u is this proxy: the origin's scheme and port on
// the origin's host or any loopback name.
func sameProxy(origin *url.URL, u *url.URL) bool {
	if u.Scheme != origin.Scheme || u.Port() != origin.Port() {
		return false
	}
	return u.Hostname() == origin.Hostname() || (isLoopbackName(u.Hostname()) && isLoopbackName(origin.Hostname()))
}

func isLoopbackName(h string) bool {
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// signIn signs persona into the app through its own login: the app sends
// the request to this issuer's authorize, which reads the persona cookie
// set in the jar and issues a code, and the app's callback sets its session.
func (is *Issuer) signIn(origin *url.URL, cfg *Config, client Client, persona string) (*handoffSession, error) {
	jar, _ := cookiejar.New(nil)
	for _, host := range []string{origin.Host, "localhost:" + origin.Port(), "127.0.0.1:" + origin.Port()} {
		u := &url.URL{Scheme: origin.Scheme, Host: host, Path: Prefix + "/"}
		jar.SetCookies(u, []*http.Cookie{{Name: PersonaCookie, Value: persona, Path: Prefix}})
	}
	var sawAuthorize bool
	var offProxy string
	login := &http.Client{Jar: jar, Timeout: handoffTimeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("the sign-in redirected more than 10 times")
		}
		if !sameProxy(origin, req.URL) {
			offProxy = req.URL.Scheme + "://" + req.URL.Host
			return http.ErrUseLastResponse
		}
		if req.URL.Path == Prefix+"/authorize" {
			sawAuthorize = true
		}
		return nil
	}}
	lp := client.LoginPath
	if lp == "" {
		lp = "/"
	}
	resp, err := login.Get(origin.String() + lp)
	if err != nil {
		return nil, fmt.Errorf("signing %s in: %v", persona, err)
	}
	io.Copy(io.Discard, io.LimitReader(resp.Body, maxHandoffBody))
	resp.Body.Close()
	switch {
	case offProxy != "":
		return nil, fmt.Errorf("signing %s in: the app's login went to %s, not this proxy; a handoff signs in only through this proxy's issuer (set the app's issuer to %s%s)", persona, offProxy, origin.String(), Prefix)
	case !sawAuthorize:
		return nil, fmt.Errorf("signing %s in: %s never reached agnt's issuer (status %d); is login-path %q the app's sign-in route?", persona, lp, resp.StatusCode, lp)
	case resp.StatusCode >= 400:
		return nil, fmt.Errorf("signing %s in: the app's callback answered %d", persona, resp.StatusCode)
	}
	direct := &http.Client{Jar: jar, Timeout: handoffTimeout, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	landed := resp.Request.URL
	return &handoffSession{login: login, direct: direct, base: landed.Scheme + "://" + landed.Host}, nil
}

func (is *Issuer) session(origin *url.URL, cfg *Config, clientID, persona string, fresh bool) (*handoffSession, error) {
	key := origin.String() + "|" + clientID + "|" + persona
	if !fresh {
		if v, ok := is.sessions.Load(key); ok {
			return v.(*handoffSession), nil
		}
	}
	s, err := is.signIn(origin, cfg, cfg.Clients[clientID], persona)
	if err != nil {
		is.sessions.Delete(key)
		return nil, err
	}
	is.sessions.Store(key, s)
	return s, nil
}

// signedOut reports a response that means the persona's session is gone.
func signedOut(resp *http.Response, loginPath string) bool {
	if resp.StatusCode == http.StatusUnauthorized {
		return true
	}
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		loc, err := url.Parse(resp.Header.Get("Location"))
		if err != nil {
			return false
		}
		return (loginPath != "" && loc.Path == loginPath) || loc.Path == Prefix+"/authorize"
	}
	return false
}

// RunHandoff runs handoff name as its persona against the app behind
// localOrigin, with page as the developer's current path.
func (is *Issuer) RunHandoff(localOrigin, name, page string) HandoffResult {
	cfg := is.Config()
	res := HandoffResult{RunID: "h" + strconv.FormatInt(is.runSeq.Add(1), 10), Name: name}
	fail := func(format string, a ...any) HandoffResult {
		res.OK = false
		res.Error = fmt.Sprintf(format, a...)
		res.Message = "handoff " + name + " failed: " + res.Error
		return res
	}
	h, err := loadHandoff(cfg, name)
	if err != nil {
		return fail("%v", err)
	}
	res.Persona, res.PersonaName, res.After = h.Persona, cfg.Personas[h.Persona].DisplayName, h.After
	who := res.PersonaName
	if who == "" {
		who = h.Persona
	}
	vars := map[string]string{}
	if h.Page != "" {
		m := matchPage(h.Page, page)
		if m == nil {
			return fail("this page (%s) does not match the handoff's page %s", page, h.Page)
		}
		vars = m
	}
	// Every {name} must have a value from the page or an earlier capture
	// before anything is sent, sign-in included.
	known := map[string]bool{}
	for k := range vars {
		known[k] = true
	}
	for i, rq := range h.Requests {
		var texts []string
		texts = append(texts, rq.Path, string(rq.Body))
		for _, v := range rq.Form {
			texts = append(texts, v)
		}
		var missing []string
		for _, t := range texts {
			for _, m := range handoffVarPattern.FindAllStringSubmatch(t, -1) {
				if !known[m[1]] {
					missing = append(missing, m[1])
				}
			}
		}
		if len(missing) > 0 {
			return fail("request %d (%s %s): no value for {%s}; nothing was sent", i+1, rq.Method, rq.Path, strings.Join(missing, "}, {"))
		}
		for k := range rq.Capture {
			known[k] = true
		}
	}
	origin, err := url.Parse(strings.TrimSuffix(localOrigin, "/"))
	if err != nil || origin.Host == "" {
		return fail("bad proxy origin %q", localOrigin)
	}
	client := cfg.Clients[h.Client]
	var sess *handoffSession
	var bearer string
	if h.Auth == "bearer" {
		bearer, err = is.MintAccessToken(is.IssuerURL(localOrigin), h.Client, h.Persona)
		if err != nil {
			return fail("minting a token for %s: %v", h.Persona, err)
		}
	} else if sess, err = is.session(origin, cfg, h.Client, h.Persona, false); err != nil {
		return fail("%v", err)
	}
	plain := &http.Client{Timeout: handoffTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

	for i, rq := range h.Requests {
		path, missing := fill(rq.Path, vars, url.PathEscape)
		var body []byte
		ctype := ""
		switch {
		case len(rq.Body) > 0:
			var v any
			if err := json.Unmarshal(rq.Body, &v); err != nil {
				return fail("request %d: body: %v", i+1, err)
			}
			v = fillJSON(v, vars, &missing)
			body, _ = json.Marshal(v)
			ctype = "application/json"
		case rq.Form != nil:
			form := url.Values{}
			for k, v := range rq.Form {
				fv, m := fill(v, vars, nil)
				missing = append(missing, m...)
				form.Set(k, fv)
			}
			body = []byte(form.Encode())
			ctype = "application/x-www-form-urlencoded"
		}
		step := HandoffStep{Method: rq.Method, Path: path}
		if len(missing) > 0 {
			res.Steps = append(res.Steps, step)
			return fail("request %d (%s %s): no value for {%s}; nothing was sent", i+1, rq.Method, rq.Path, strings.Join(missing, "}, {"))
		}
		send := func() (*http.Response, error) {
			base := origin.String()
			if sess != nil {
				base = sess.base
			}
			req, err := http.NewRequest(rq.Method, base+path, bytes.NewReader(body))
			if err != nil {
				return nil, err
			}
			if ctype != "" {
				req.Header.Set("Content-Type", ctype)
			}
			req.Header.Set("Origin", base)
			req.Header.Set("Accept", "application/json, text/html;q=0.9, */*;q=0.5")
			if bearer != "" {
				req.Header.Set("Authorization", "Bearer "+bearer)
				return plain.Do(req)
			}
			return sess.direct.Do(req)
		}
		resp, err := send()
		if err == nil && sess != nil && signedOut(resp, client.LoginPath) {
			// The app dropped the persona's session: sign in once more and
			// retry this request once. A 401 or a login redirect means the
			// request was not acted on.
			resp.Body.Close()
			if sess, err = is.session(origin, cfg, h.Client, h.Persona, true); err != nil {
				res.Steps = append(res.Steps, step)
				return fail("request %d: %v", i+1, err)
			}
			resp, err = send()
		}
		if err != nil {
			res.Steps = append(res.Steps, step)
			return fail("request %d (%s %s): %v%s", i+1, rq.Method, path, err, done(res.Steps))
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxHandoffBody))
		resp.Body.Close()
		step.Status = resp.StatusCode
		ok := resp.StatusCode >= 200 && resp.StatusCode < 400 && !signedOut(resp, client.LoginPath)
		if rq.Expect != 0 {
			ok = resp.StatusCode == rq.Expect
		}
		step.OK = ok
		if !ok {
			step.Snippet = snippet(raw)
			res.Steps = append(res.Steps, step)
			why := strconv.Itoa(resp.StatusCode)
			if signedOut(resp, client.LoginPath) {
				why += " (" + h.Persona + " is not signed in to the app)"
			}
			return fail("request %d (%s %s) answered %s%s", i+1, rq.Method, path, why, done(res.Steps[:len(res.Steps)-1]))
		}
		res.Steps = append(res.Steps, step)
		if len(rq.Capture) > 0 {
			var doc any
			if err := json.Unmarshal(raw, &doc); err != nil {
				return fail("request %d (%s %s): capture needs a JSON response: %v%s", i+1, rq.Method, path, err, done(res.Steps))
			}
			for k, ptr := range rq.Capture {
				v, ok := jsonPointer(doc, ptr)
				if !ok {
					return fail("request %d (%s %s): capture %s: %s matched nothing%s", i+1, rq.Method, path, k, ptr, done(res.Steps))
				}
				vars[k] = v
			}
		}
	}
	label, _ := fill(h.Label, vars, nil)
	res.OK = true
	res.Message = fmt.Sprintf("%s (test persona) did %q: %d request(s) answered %s", who, label, len(res.Steps), statuses(res.Steps))
	return res
}

func done(steps []HandoffStep) string {
	var ok []string
	for _, s := range steps {
		if s.OK {
			ok = append(ok, s.Method+" "+s.Path)
		}
	}
	if len(ok) == 0 {
		return ""
	}
	return "; already done: " + strings.Join(ok, ", ")
}

func statuses(steps []HandoffStep) string {
	var s []string
	for _, st := range steps {
		s = append(s, strconv.Itoa(st.Status))
	}
	return strings.Join(s, ", ")
}

func snippet(raw []byte) string {
	s := strings.TrimSpace(string(raw))
	if len(s) <= handoffSnippet {
		return s
	}
	s = s[:handoffSnippet]
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s + "…"
}

// jsonPointer resolves an RFC 6901 pointer and renders the value as text.
func jsonPointer(doc any, ptr string) (string, bool) {
	cur := doc
	if ptr != "" {
		for _, tok := range strings.Split(ptr[1:], "/") {
			tok = strings.ReplaceAll(strings.ReplaceAll(tok, "~1", "/"), "~0", "~")
			switch x := cur.(type) {
			case map[string]any:
				v, ok := x[tok]
				if !ok {
					return "", false
				}
				cur = v
			case []any:
				i, err := strconv.Atoi(tok)
				if err != nil || i < 0 || i >= len(x) {
					return "", false
				}
				cur = x[i]
			default:
				return "", false
			}
		}
	}
	switch x := cur.(type) {
	case string:
		return x, true
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64), true
	case bool:
		return strconv.FormatBool(x), true
	}
	return "", false
}

// listHandoffs serves the handoff list for the persona chip and the tool.
// Local callers only: a handoff acts as any declared persona.
func (h *handler) listHandoffs(w http.ResponseWriter, r *http.Request) {
	if !h.m.Caller(r).Local {
		http.Error(w, "handoffs are only available on the local listener", http.StatusForbidden)
		return
	}
	views := handoffViews(h.is.Config(), r.URL.Query().Get("page"))
	if views == nil {
		views = []HandoffView{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"handoffs": views})
}

// runHandoff is the one entry point that runs a handoff, for the chip and
// the devauth tool alike.
func (h *handler) runHandoff(w http.ResponseWriter, r *http.Request) {
	if !h.m.Caller(r).Local {
		http.Error(w, "handoffs are only available on the local listener", http.StatusForbidden)
		return
	}
	if !h.m.SameOrigin(r) {
		http.Error(w, "cross-origin request refused", http.StatusForbidden)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Error(w, "bad form", http.StatusBadRequest)
		return
	}
	name := r.PostForm.Get("name")
	res := h.is.RunHandoff(h.m.LocalOrigin, name, r.PostForm.Get("page"))
	if h.m.Report != nil {
		data := map[string]any{"run_id": res.RunID, "handoff": name, "persona": res.Persona, "ok": res.OK}
		var reqs []string
		for _, s := range res.Steps {
			reqs = append(reqs, fmt.Sprintf("%s %s %d", s.Method, s.Path, s.Status))
		}
		data["requests"] = reqs
		event := "persona_handoff"
		if !res.OK {
			event = "persona_handoff_failed"
		}
		h.m.Report(!res.OK, event, res.Message, data)
	}
	writeJSON(w, http.StatusOK, res)
}
