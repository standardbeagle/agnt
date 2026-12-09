package devoidc

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// handoffApp is a cookie-session relying party served on the same origin as
// the issuer, as the dev proxy serves both: /auth/login sends the browser to
// authorize, /cb exchanges the code and sets desk_session, and the API acts
// as whoever the session belongs to.
type handoffApp struct {
	t        *testing.T
	is       *Issuer
	srv      *httptest.Server
	local    atomic.Bool
	cross    atomic.Bool
	loginOff atomic.Bool // /auth/login sends the browser to another host
	loginAlt atomic.Bool // /auth/login uses the other loopback name (localhost)
	signIns  atomic.Int64

	mu        sync.Mutex
	sessions  map[string]string // sid -> email
	approvals []string          // "<id> by <email>"
	reports   []string          // "warn|event|message"
	sent      []string          // "<method> <path>" the app received under /api
	status409 atomic.Bool
}

func newHandoffApp(t *testing.T, files map[string]string) *handoffApp {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name+".json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	cfg := Config{
		Clients: map[string]Client{
			"desk": {ID: "desk", RedirectURIs: []string{"http://127.0.0.1:*/cb", "http://localhost:*/cb"}, Secret: "dev-only",
				LoginPath: "/auth/login", SessionCookies: []string{"desk_session"}},
		},
		Personas: map[string]Persona{
			"riley":  {Email: "riley@example.test", DisplayName: "Riley"},
			"morgan": {Email: "morgan@example.test", DisplayName: "Morgan", Roles: []string{"manager"}},
		},
		DefaultPersona: "riley",
		Allow:          map[string][]string{"dev@example.test": {"riley", "morgan"}},
		HandoffDir:     dir,
	}
	a := &handoffApp{t: t, is: newWithKey(cfg, sharedKey(t)), sessions: map[string]string{}}
	a.local.Store(true)
	var issuerH http.Handler
	mux := http.NewServeMux()
	mux.HandleFunc("GET /auth/login", func(w http.ResponseWriter, r *http.Request) {
		self := a.srv.URL
		if a.loginAlt.Load() {
			self = strings.Replace(self, "127.0.0.1", "localhost", 1)
		}
		base := self
		if a.loginOff.Load() {
			base = "http://idp.example.test"
		}
		q := url.Values{"client_id": {"desk"}, "redirect_uri": {self + "/cb"}, "response_type": {"code"}, "state": {"s"}}
		http.Redirect(w, r, base+Prefix+"/authorize?"+q.Encode(), http.StatusFound)
	})
	mux.HandleFunc("GET /cb", func(w http.ResponseWriter, r *http.Request) {
		form := url.Values{"grant_type": {"authorization_code"}, "code": {r.URL.Query().Get("code")},
			"redirect_uri": {"http://" + r.Host + "/cb"}, "client_id": {"desk"}, "client_secret": {"dev-only"}}
		resp, err := http.PostForm(a.srv.URL+Prefix+"/token", form)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer resp.Body.Close()
		var tok struct {
			AccessToken string `json:"access_token"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&tok)
		email := a.userinfo(tok.AccessToken)
		if email == "" {
			http.Error(w, "token exchange failed", 500)
			return
		}
		a.signIns.Add(1)
		sid := fmt.Sprintf("sid-%d", a.signIns.Load())
		a.mu.Lock()
		a.sessions[sid] = email
		a.mu.Unlock()
		http.SetCookie(w, &http.Cookie{Name: "desk_session", Value: sid, Path: "/"})
		http.Redirect(w, r, "/", http.StatusFound)
	})
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, "home") })
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.sent = append(a.sent, r.Method+" "+r.URL.Path)
		a.mu.Unlock()
		email := a.who(r)
		if email == "" {
			http.Error(w, "sign in", http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/requests":
			writeJSON(w, 200, []map[string]any{{"id": 7, "title": "Laptop"}, {"id": 9, "title": "Desk"}})
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/approve"):
			if a.status409.Load() {
				http.Error(w, `{"error":"already approved"}`, http.StatusConflict)
				return
			}
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/requests/"), "/approve")
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			a.mu.Lock()
			a.approvals = append(a.approvals, fmt.Sprintf("%s by %s note=%v", id, email, body["note"]))
			a.mu.Unlock()
			writeJSON(w, 200, map[string]any{"ok": true})
		default:
			http.NotFound(w, r)
		}
	})
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, Prefix+"/") {
			issuerH.ServeHTTP(w, r)
			return
		}
		mux.ServeHTTP(w, r)
	}))
	t.Cleanup(a.srv.Close)
	issuerH = a.is.Handler(Mount{
		LocalOrigin: a.srv.URL,
		Caller: func(*http.Request) Caller {
			if a.local.Load() {
				return Caller{Local: true}
			}
			// A tailnet peer allowed every persona: the issuer serves it, so
			// the handoff gate is what refuses.
			return Caller{TailnetLogin: "dev@example.test"}
		},
		SameOrigin: func(*http.Request) bool { return !a.cross.Load() },
		Report: func(warn bool, event, message string, _ map[string]any) {
			a.mu.Lock()
			a.reports = append(a.reports, fmt.Sprintf("%v|%s|%s", warn, event, message))
			a.mu.Unlock()
		},
	})
	return a
}

func (a *handoffApp) userinfo(tok string) string {
	req, _ := http.NewRequest("GET", a.srv.URL+Prefix+"/userinfo", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var c map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&c)
	s, _ := c["email"].(string)
	return s
}

// who is the session's owner, or the bearer token's.
func (a *handoffApp) who(r *http.Request) string {
	if tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		return a.userinfo(tok)
	}
	c, err := r.Cookie("desk_session")
	if err != nil {
		return ""
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.sessions[c.Value]
}

func (a *handoffApp) run(name, page string) (int, HandoffResult) {
	a.t.Helper()
	req, _ := http.NewRequest("POST", a.srv.URL+Prefix+"/handoff", strings.NewReader(url.Values{"name": {name}, "page": {page}}.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		a.t.Fatal(err)
	}
	defer resp.Body.Close()
	var res HandoffResult
	raw, _ := io.ReadAll(resp.Body)
	_ = json.Unmarshal(raw, &res)
	if resp.StatusCode != 200 {
		res.Error = string(raw)
	}
	return resp.StatusCode, res
}

func (a *handoffApp) snapshot() (approvals, reports, sent []string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.approvals...), append([]string(nil), a.reports...), append([]string(nil), a.sent...)
}

const approveHandoff = `{"label": "Approve #{id} as Morgan", "persona": "morgan", "page": "/requests/{id}",
 "requests": [{"method": "POST", "path": "/api/requests/{id}/approve", "body": {"note": "ok for {id}"}}]}`

// The handoff acts as its persona, signed in through the app's own login,
// with the page's variables filled in, and is reported.
func TestHandoff_RunsAsPersonaThroughTheAppsLogin(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve": approveHandoff})
	code, res := a.run("approve", "/requests/42")
	if code != 200 || !res.OK {
		t.Fatalf("run: %d %+v", code, res)
	}
	approvals, reports, _ := a.snapshot()
	if len(approvals) != 1 || approvals[0] != "42 by morgan@example.test note=ok for 42" {
		t.Fatalf("approvals = %q, want one by morgan for 42", approvals)
	}
	if len(reports) != 1 || !strings.HasPrefix(reports[0], "false|persona_handoff|Morgan (test persona) did \"Approve #42 as Morgan\"") {
		t.Fatalf("reports = %q", reports)
	}
	if res.Persona != "morgan" || len(res.Steps) != 1 || res.Steps[0].Status != 200 || res.Steps[0].Path != "/api/requests/42/approve" {
		t.Fatalf("result = %+v", res)
	}
	// A second run reuses the session: no second sign-in.
	if _, res := a.run("approve", "/requests/43"); !res.OK || a.signIns.Load() != 1 {
		t.Fatalf("second run ok=%v signIns=%d, want reuse", res.OK, a.signIns.Load())
	}
}

// When the app forgets the persona's session, the handoff signs in again
// once and retries the request once.
func TestHandoff_SignsInAgainWhenTheSessionIsGone(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve": approveHandoff})
	if _, res := a.run("approve", "/requests/1"); !res.OK {
		t.Fatalf("first run: %+v", res)
	}
	a.mu.Lock()
	a.sessions = map[string]string{} // the app restarted
	a.mu.Unlock()
	_, res := a.run("approve", "/requests/2")
	approvals, _, _ := a.snapshot()
	if !res.OK || a.signIns.Load() != 2 || len(approvals) != 2 || approvals[1] != "2 by morgan@example.test note=ok for 2" {
		t.Fatalf("ok=%v signIns=%d approvals=%q", res.OK, a.signIns.Load(), approvals)
	}
}

func TestHandoff_CaptureChainsARealValue(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve-first": `{"label": "Approve the first pending request", "persona": "morgan",
 "requests": [{"method": "GET", "path": "/api/requests", "capture": {"id": "/0/id"}},
              {"method": "POST", "path": "/api/requests/{id}/approve", "body": {"note": "n"}}]}`})
	_, res := a.run("approve-first", "")
	approvals, _, _ := a.snapshot()
	if !res.OK || len(approvals) != 1 || approvals[0] != "7 by morgan@example.test note=n" {
		t.Fatalf("ok=%v approvals=%q res=%+v", res.OK, approvals, res)
	}
}

func TestHandoff_BearerAuthSendsAMintedToken(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve": `{"label": "Approve", "persona": "morgan", "auth": "bearer",
 "requests": [{"method": "POST", "path": "/api/requests/5/approve", "body": {}}]}`})
	_, res := a.run("approve", "")
	approvals, _, _ := a.snapshot()
	if !res.OK || a.signIns.Load() != 0 || len(approvals) != 1 || !strings.HasPrefix(approvals[0], "5 by morgan@example.test") {
		t.Fatalf("ok=%v signIns=%d approvals=%q", res.OK, a.signIns.Load(), approvals)
	}
}

// A failed request stops the run, says what the app answered and what was
// already done, and is reported as a warning.
func TestHandoff_FailureIsLoudAndStops(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"two": `{"label": "Two", "persona": "morgan",
 "requests": [{"method": "GET", "path": "/api/requests"},
              {"method": "POST", "path": "/api/requests/9/approve", "body": {}},
              {"method": "GET", "path": "/api/requests"}]}`})
	a.status409.Store(true)
	_, res := a.run("two", "")
	_, reports, sent := a.snapshot()
	if res.OK || !strings.Contains(res.Error, "request 2 (POST /api/requests/9/approve) answered 409") ||
		!strings.Contains(res.Error, "already done: GET /api/requests") {
		t.Fatalf("error = %q", res.Error)
	}
	if len(res.Steps) != 2 || res.Steps[1].Snippet != `{"error":"already approved"}` {
		t.Fatalf("steps = %+v", res.Steps)
	}
	if len(sent) != 2 {
		t.Fatalf("app received %q; the third request must not be sent", sent)
	}
	if len(reports) != 1 || !strings.HasPrefix(reports[0], "true|persona_handoff_failed|") {
		t.Fatalf("reports = %q", reports)
	}
}

// Nothing is sent when the page does not match or a variable has no value.
func TestHandoff_NothingSentWithoutItsVariables(t *testing.T) {
	a := newHandoffApp(t, map[string]string{
		"approve": approveHandoff,
		"orphan":  `{"label": "x", "persona": "morgan", "requests": [{"method": "POST", "path": "/api/requests/{id}/approve"}]}`,
	})
	_, res := a.run("approve", "/inbox")
	if res.OK || !strings.Contains(res.Error, "does not match the handoff's page /requests/{id}") {
		t.Fatalf("page mismatch: %+v", res)
	}
	_, res = a.run("orphan", "")
	if res.OK || !strings.Contains(res.Error, "no value for {id}; nothing was sent") {
		t.Fatalf("missing var: %+v", res)
	}
	if _, _, sent := a.snapshot(); len(sent) != 0 || a.signIns.Load() != 0 {
		t.Fatalf("app received %q (signIns %d), want nothing", sent, a.signIns.Load())
	}
}

// Only the local developer may list or run handoffs, and a run must come
// from the proxy's own origin.
func TestHandoff_RefusesNonLocalAndCrossOriginCallers(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve": approveHandoff})
	a.local.Store(false)
	if code, res := a.run("approve", "/requests/1"); code != http.StatusForbidden {
		t.Fatalf("non-local run: %d %+v", code, res)
	}
	resp, err := http.Get(a.srv.URL + Prefix + "/handoffs")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("non-local list: %d", resp.StatusCode)
	}
	a.local.Store(true)
	a.cross.Store(true)
	if code, _ := a.run("approve", "/requests/1"); code != http.StatusForbidden {
		t.Fatalf("cross-origin run: %d", code)
	}
	if approvals, _, sent := a.snapshot(); len(approvals)+len(sent) != 0 {
		t.Fatalf("app acted: %q %q", approvals, sent)
	}
}

// The app's login may move the browser to the proxy's other loopback name;
// its session cookie then belongs to that host, and the handoff's requests
// follow it there.
func TestHandoff_FollowsTheSessionToTheLoopbackNameItLandedOn(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve": approveHandoff})
	a.loginAlt.Store(true)
	_, res := a.run("approve", "/requests/8")
	approvals, _, _ := a.snapshot()
	if !res.OK || len(approvals) != 1 || approvals[0] != "8 by morgan@example.test note=ok for 8" {
		t.Fatalf("ok=%v approvals=%q res=%+v", res.OK, approvals, res)
	}
}

// The sign-in refuses to leave the proxy, and says where the app tried to go.
func TestHandoff_SignInNeverLeavesTheProxy(t *testing.T) {
	a := newHandoffApp(t, map[string]string{"approve": approveHandoff})
	a.loginOff.Store(true)
	_, res := a.run("approve", "/requests/1")
	if res.OK || !strings.Contains(res.Error, "the app's login went to http://idp.example.test, not this proxy") {
		t.Fatalf("res = %+v", res)
	}
}

func TestHandoff_InvalidFilesAreListedWithTheReason(t *testing.T) {
	cases := map[string]string{
		"unknown-field": `{"label": "x", "persona": "morgan", "requests": [{"method": "GET", "path": "/a"}], "url": "http://x"}`,
		"absolute":      `{"label": "x", "persona": "morgan", "requests": [{"method": "GET", "path": "http://evil.test/a"}]}`,
		"protocol-rel":  `{"label": "x", "persona": "morgan", "requests": [{"method": "GET", "path": "//evil.test/a"}]}`,
		"own-route":     `{"label": "x", "persona": "morgan", "requests": [{"method": "POST", "path": "/__agnt/oidc/mint"}]}`,
		"dotdot":        `{"label": "x", "persona": "morgan", "requests": [{"method": "GET", "path": "/a/../__agnt/x"}]}`,
		"no-persona":    `{"label": "x", "persona": "root", "requests": [{"method": "GET", "path": "/a"}]}`,
		"method":        `{"label": "x", "persona": "morgan", "requests": [{"method": "TRACE", "path": "/a"}]}`,
	}
	want := map[string]string{
		"unknown-field": `unknown field "url"`, "absolute": "must start with a single /",
		"protocol-rel": "must start with a single /", "own-route": "one of agnt's own routes",
		"dotdot": ". or .. segment", "no-persona": `persona "root" is not declared`, "method": `method "TRACE"`,
	}
	cases["approve"] = approveHandoff
	a := newHandoffApp(t, cases)
	views := handoffViews(a.is.Config(), "/requests/42")
	got := map[string]HandoffView{}
	for _, v := range views {
		got[v.Name] = v
	}
	for name, sub := range want {
		if !strings.Contains(got[name].Error, sub) {
			t.Errorf("%s: error %q, want it to contain %q", name, got[name].Error, sub)
		}
		if _, res := a.run(name, ""); res.OK || !strings.Contains(res.Error, sub) {
			t.Errorf("%s: run %+v, want refused with %q", name, res, sub)
		}
	}
	ok := got["approve"]
	if ok.Error != "" || !ok.Ready || ok.Label != "Approve #42 as Morgan" || ok.PersonaName != "Morgan" ||
		len(ok.Requests) != 1 || ok.Requests[0] != "POST /api/requests/42/approve" {
		t.Fatalf("approve view = %+v", ok)
	}
	if v := handoffViews(a.is.Config(), "/inbox"); v[0].Name != "absolute" {
		t.Fatalf("sorted order: %q", v[0].Name)
	}
	for _, v := range handoffViews(a.is.Config(), "/inbox") {
		if v.Name == "approve" && v.Ready {
			t.Fatal("approve is ready on /inbox, want not ready")
		}
	}
	if _, _, sent := a.snapshot(); len(sent) != 0 {
		t.Fatalf("an invalid handoff reached the app: %q", sent)
	}
}
