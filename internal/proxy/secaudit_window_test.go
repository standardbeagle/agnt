package proxy

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

// pageRun is a security run started with in_page from one trusted
// connection, held in its open page window.
type pageRun struct {
	ps       *ProxyServer
	c        *wsConnState
	stub     *stubWSConn
	finished chan struct{}
	connDone chan struct{}
	nonce    string
}

func startPageRun(t *testing.T, ps *ProxyServer) *pageRun {
	t.Helper()
	c, stub := newGateConn(t, ps, true)
	pr := &pageRun{ps: ps, c: c, stub: stub, finished: make(chan struct{}), connDone: make(chan struct{})}
	c.done = pr.connDone
	go func() {
		dispatch(c, &wsMessage{Type: "security_request", Data: map[string]interface{}{
			"request_id": "run", "action": "run", "in_page": true,
		}})
		close(pr.finished)
	}()
	require.Eventually(t, func() bool { return ps.secPage.Load() != nil }, 60*time.Second, 20*time.Millisecond,
		"the run never entered its in-page phase")
	pr.nonce = ps.secPage.Load().nonce
	require.True(t, secaudit.IsProbeLabel(ps.ID, pr.nonce), "the run must still be live in its page phase")
	t.Cleanup(func() {
		secaudit.CancelRun(ps.ID, 2*time.Second)
		select {
		case <-pr.finished:
		case <-time.After(5 * time.Second):
		}
	})
	return pr
}

// act sends a security_request action on conn and returns its response frame.
func act(t *testing.T, c *wsConnState, stub *stubWSConn, id string, data map[string]interface{}) map[string]interface{} {
	t.Helper()
	data["request_id"] = id
	dispatch(c, &wsMessage{Type: "security_request", Data: data})
	for _, f := range stub.frames(t) {
		if f["request_id"] == id && f["type"] == "security_response" {
			return f
		}
	}
	t.Fatalf("no security_response for %s", id)
	return nil
}

func (pr *pageRun) waitEnded(t *testing.T, within time.Duration) {
	t.Helper()
	select {
	case <-pr.finished:
	case <-time.After(within):
		t.Fatal("the security run did not end")
	}
	require.Eventually(t, func() bool { return secaudit.RunStatusOf(pr.ps.ID).State != secaudit.RunRunning }, 5*time.Second, 10*time.Millisecond)
}

// assertClosed checks every exit path's postcondition: the run's fault is
// gone from the chaos engine, the window is closed, and the nonce is dead.
func (pr *pageRun) assertClosed(t *testing.T) {
	t.Helper()
	require.Nil(t, pr.ps.secPage.Load(), "the page window is still open")
	require.Equal(t, int32(0), pr.ps.chaosEngine.probeRules.Load(), "the run's fault outlived the window")
	for _, r := range pr.ps.chaosEngine.Snapshot().Rules {
		require.False(t, strings.HasPrefix(r.ID, "agnt-secaudit-"), "run-owned rule %s left behind", r.ID)
	}
	// The window's label dies with the window: no fault, no frame suppression.
	require.False(t, pr.ps.pageWindowLabel(pr.nonce), "the nonce still opens the page window")
	// A request label keeps the run's short grace (a fetch already in flight
	// when the run ended is still the probe's), then dies too.
	require.Eventually(t, func() bool { return !secaudit.IsProbeLabel(pr.ps.ID, pr.nonce) }, 5*time.Second, 50*time.Millisecond,
		"the nonce is still a live request label well after the run ended")
}

func pageBackend(t *testing.T) *httptest.Server {
	t.Helper()
	b := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	t.Cleanup(b.Close)
	return b
}

func sendThrough(ps *ProxyServer, path, label string) int {
	req := httptest.NewRequest("GET", path, nil)
	if label != "" {
		req.Header.Set(secaudit.ProbeLabelHeader, label)
	}
	rec := httptest.NewRecorder()
	ps.handleProxy(rec, req)
	return rec.Code
}

// The run-owned fault hits only the audit frame's labelled requests: the
// user's own tab requesting the same path is untouched, a guessed label is
// ordinary traffic, and a disabled engine's user rules stay dormant. The hit
// is a probe and is never watched by the swallow detector.
func TestSecurityPage_FaultOnlyLabelledRequests(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	ps.chaosEngine.SetSwallowDetect(true)
	// A user rule that would 500 everything, on a disabled engine.
	require.NoError(t, ps.chaosEngine.AddRule(&ChaosRule{ID: "user-500", Type: ChaosHTTPError, Enabled: true, ErrorCodes: []int{500}}))
	ps.chaosEngine.Disable()

	pr := startPageRun(t, ps)
	resp := act(t, pr.c, pr.stub, "f1", map[string]interface{}{"action": "page-fault", "path": "/api/me?x=1"})
	res := resp["result"].(map[string]interface{})
	require.Equal(t, "page-fault", res["mode"])
	require.Equal(t, pr.nonce, res["nonce"])
	require.True(t, strings.HasPrefix(res["rule_id"].(string), "agnt-secaudit-"))

	require.Equal(t, http.StatusServiceUnavailable, sendThrough(ps, "/api/me", pr.nonce), "labelled request not faulted")
	require.Equal(t, http.StatusServiceUnavailable, sendThrough(ps, "/api/me?y=2", pr.nonce), "query must not escape the exact-path fault")
	require.Equal(t, http.StatusOK, sendThrough(ps, "/api/me", ""), "the user's own request was faulted")
	require.Equal(t, http.StatusOK, sendThrough(ps, "/api/me", "guessed"), "a guessed label was faulted")
	require.Equal(t, http.StatusOK, sendThrough(ps, "/api/me/other", pr.nonce), "the fault leaked past its exact path")

	var fault *HTTPLogEntry
	for _, e := range ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
		if e.HTTP != nil && e.HTTP.Chaos && e.HTTP.StatusCode == 503 {
			fault = e.HTTP
		}
	}
	require.NotNil(t, fault, "the injected fault was not logged")
	require.True(t, fault.SecurityProbe, "the fault was not marked a probe")
	require.False(t, fault.ChaosSwallowWatch, "the swallow detector would watch the audit's own fault")

	// One fault at a time.
	again := act(t, pr.c, pr.stub, "f2", map[string]interface{}{"action": "page-fault", "path": "/api/other"})
	require.Contains(t, again["error"], "already active")

	cleared := act(t, pr.c, pr.stub, "f3", map[string]interface{}{"action": "page-fault-clear"})
	require.Equal(t, true, cleared["result"].(map[string]interface{})["removed"])
	require.Equal(t, http.StatusOK, sendThrough(ps, "/api/me", pr.nonce), "the fault survived page-fault-clear")
	require.False(t, ps.chaosEngine.IsEnabled(), "the audit turned the user's engine on")

	act(t, pr.c, pr.stub, "d1", map[string]interface{}{"action": "page-done"})
	pr.waitEnded(t, 5*time.Second)
	pr.assertClosed(t)

	frames := pr.stub.frames(t)
	var report map[string]interface{}
	sawPagePhase := false
	for _, f := range frames {
		if f["type"] == "security_progress" {
			if p, _ := f["result"].(map[string]interface{}); p != nil && p["phase"] == "page" {
				sawPagePhase = true
			}
		}
		if f["request_id"] == "run" && f["type"] == "security_response" {
			report = f["result"].(map[string]interface{})["report"].(map[string]interface{})
		}
	}
	require.True(t, sawPagePhase, "no progress frame reported phase \"page\"")
	require.NotNil(t, report, "the run's report never came")
	limits := report["limits"].([]interface{})
	require.Contains(t, limits, securityPageResidual, "the in-page residual is not stated on the report")
}

// Every way out of the window removes the run's fault and kills the nonce:
// cancel, the opening connection closing, and the cap.
func TestSecurityPage_EveryExitRemovesTheFault(t *testing.T) {
	exits := map[string]func(t *testing.T, pr *pageRun){
		"cancel": func(t *testing.T, pr *pageRun) {
			op, opStub := newGateConn(t, pr.ps, true)
			act(t, op, opStub, "c1", map[string]interface{}{"action": "cancel"})
		},
		"connection closed": func(t *testing.T, pr *pageRun) { close(pr.connDone) },
		"cap":               func(t *testing.T, pr *pageRun) {}, // nothing: the cap ends it
	}
	for name, exit := range exits {
		t.Run(name, func(t *testing.T) {
			if name == "cap" {
				old := securityPageWindowCap
				securityPageWindowCap = 300 * time.Millisecond
				t.Cleanup(func() { securityPageWindowCap = old })
			} else {
				t.Parallel() // these start after the cap is back
			}
			ps := secProxyToBackend(t, pageBackend(t))
			pr := startPageRun(t, ps)
			act(t, pr.c, pr.stub, "f", map[string]interface{}{"action": "page-fault", "path": "/api/me"})
			require.Equal(t, int32(1), ps.chaosEngine.probeRules.Load())
			exit(t, pr)
			pr.waitEnded(t, 5*time.Second)
			pr.assertClosed(t)
			require.Equal(t, http.StatusOK, sendThrough(ps, "/api/me", pr.nonce), "a fault outlived the window")
		})
	}
}

// Each run gets a fresh nonce, and a previous run's nonce opens nothing.
func TestSecurityPage_NonceRotatesPerRun(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	first := startPageRun(t, ps)
	act(t, first.c, first.stub, "d", map[string]interface{}{"action": "page-done"})
	first.waitEnded(t, 5*time.Second)
	first.assertClosed(t)

	second := startPageRun(t, ps)
	require.NotEqual(t, first.nonce, second.nonce, "the nonce was reused across runs")
	require.False(t, ps.pageWindowLabel(first.nonce), "the previous run's nonce opens the new window")
	require.True(t, ps.pageWindowLabel(second.nonce))
}

// The phase is driven only by the connection that started it, and only while
// it is open.
func TestSecurityPage_ActionsRefusedOutsideTheWindowOrFromAnotherConnection(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	c, stub := newGateConn(t, ps, true)
	resp := act(t, c, stub, "early", map[string]interface{}{"action": "page-fault", "path": "/api/me"})
	require.Contains(t, resp["error"], "no in-page security phase is open")

	pr := startPageRun(t, ps)
	other, otherStub := newGateConn(t, ps, true)
	other.connID = "conn-other"
	for _, a := range []string{"page-fault", "page-fault-clear", "page-done"} {
		r := act(t, other, otherStub, "o-"+a, map[string]interface{}{"action": a, "path": "/api/me"})
		require.Contains(t, r["error"], "only by the connection that started the run", a)
	}
	require.NotNil(t, ps.secPage.Load(), "another connection closed the window")

	bad := act(t, pr.c, pr.stub, "bad", map[string]interface{}{"action": "page-fault", "path": "//evil.example/x"})
	require.Contains(t, bad["error"], "same-origin path")
}

// A browser error or log frame labelled with the open window's nonce is the
// audit's own: kept in the traffic log, marked, and not tracked as a page
// error. Only a trusted connection's frame is honoured, and only while the
// window is open; an untrusted visitor carrying the right value, a wrong
// value, or the value after the window closed all stay ordinary errors.
func TestSecurityPage_ProbeFrameHonouredOnlyTrustedInWindow(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	trusted, _ := newGateConn(t, ps, true)
	visitor, _ := newGateConn(t, ps, false)

	lastErr := func() *FrontendError {
		es := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeError}})
		require.NotEmpty(t, es)
		return es[len(es)-1].Error
	}
	lastLog := func() *CustomLog {
		es := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeCustom}})
		require.NotEmpty(t, es)
		return es[len(es)-1].Custom
	}
	sendErr := func(c *wsConnState, probe, msg string) *FrontendError {
		dispatch(c, &wsMessage{Type: "error", Data: map[string]interface{}{"message": msg, "probe": probe}})
		return lastErr()
	}
	sendLog := func(c *wsConnState, probe string) *CustomLog {
		dispatch(c, &wsMessage{Type: "custom_log", Data: map[string]interface{}{"level": "error", "message": "m", "probe": probe}})
		return lastLog()
	}

	// Before any window: nothing is honoured.
	require.False(t, sendErr(trusted, "anything", "before").SecurityProbe)

	pr := startPageRun(t, ps)
	require.True(t, sendErr(trusted, pr.nonce, "in-frame").SecurityProbe, "trusted in-window frame not honoured")
	require.True(t, sendLog(trusted, pr.nonce).SecurityProbe, "trusted in-window log not honoured")
	require.False(t, sendErr(visitor, pr.nonce, "visitor").SecurityProbe, "an untrusted visitor's frame suppressed an error")
	require.False(t, sendLog(visitor, pr.nonce).SecurityProbe, "an untrusted visitor's log was honoured")
	require.False(t, sendErr(trusted, "wrong-value", "wrong").SecurityProbe)

	// The honoured frame is not a tracked page error; an ordinary one is.
	for _, sess := range ps.pageTracker.GetActiveSessions() {
		for _, e := range sess.Errors {
			require.NotEqual(t, "in-frame", e.Message, "an audit frame error reached the page tracker")
		}
	}

	act(t, pr.c, pr.stub, "d", map[string]interface{}{"action": "page-done"})
	pr.waitEnded(t, 5*time.Second)
	require.False(t, sendErr(trusted, pr.nonce, "after").SecurityProbe, "the nonce suppressed an error after the window closed")
}

// A run-owned rule matches only requests its gate admits, works with the
// engine off without waking the user's rules, ignores global odds, and
// survives the user replacing or clearing their config (the run removes it).
func TestChaosEngine_ProbeRule(t *testing.T) {
	ce := NewChaosEngine(nil)
	require.NoError(t, ce.AddRule(&ChaosRule{ID: "user", Type: ChaosHTTPError, Enabled: true, ErrorCodes: []int{500}}))
	labelled := func(r *http.Request) bool { return r.Header.Get("X-L") == "yes" }
	require.NoError(t, ce.AddProbeRule(&ChaosRule{ID: "agnt-secaudit-t", Type: ChaosHTTPError, URLPattern: `^/p(\?.*)?$`, ErrorCodes: []int{503}}, labelled))
	require.Equal(t, int32(1), ce.probeRules.Load())

	req := func(path string, label bool) *http.Request {
		r := httptest.NewRequest("GET", path, nil)
		if label {
			r.Header.Set("X-L", "yes")
		}
		return r
	}
	ids := func(rs []*ChaosRule) []string {
		var out []string
		for _, r := range rs {
			out = append(out, r.ID)
		}
		return out
	}

	// Engine off: only the probe rule, only for labelled requests on its path.
	require.Equal(t, []string{"agnt-secaudit-t"}, ids(ce.MatchingRules(req("/p", true))))
	require.Empty(t, ce.MatchingRules(req("/p", false)), "an unlabelled request matched with the engine off")
	require.Empty(t, ce.MatchingRules(req("/q", true)))
	require.True(t, AnyRunOwned(ce.MatchingRules(req("/p", true))))

	// Engine on with global odds 0+: the user's rule follows the odds, the
	// probe rule never does.
	require.NoError(t, ce.SetConfig(&ChaosConfig{Enabled: true, GlobalOdds: 0.0001, Rules: []*ChaosRule{{ID: "user2", Type: ChaosHTTPError, Enabled: true, ErrorCodes: []int{500}}}}))
	require.Equal(t, int32(1), ce.probeRules.Load(), "SetConfig dropped the run's rule")
	for i := 0; i < 50; i++ {
		require.Contains(t, ids(ce.MatchingRules(req("/p", true))), "agnt-secaudit-t", "global odds dropped the probe rule")
	}

	ce.Clear()
	require.Equal(t, int32(1), ce.probeRules.Load(), "Clear dropped the run's rule")
	require.Equal(t, []string{"agnt-secaudit-t"}, ids(ce.MatchingRules(req("/p", true))))

	require.True(t, ce.RemoveRule("agnt-secaudit-t"))
	require.Equal(t, int32(0), ce.probeRules.Load())
	require.Empty(t, ce.MatchingRules(req("/p", true)))

	require.Error(t, ce.AddProbeRule(&ChaosRule{ID: "x"}, nil), "a probe rule without a gate must be refused")
}

func sendGraphQLThrough(ps *ProxyServer, path, label, op string) int {
	req := httptest.NewRequest("POST", path, strings.NewReader(`{"query":"query X { x }"}`))
	req.Header.Set("Content-Type", "application/json")
	if label != "" {
		req.Header.Set(secaudit.ProbeLabelHeader, label)
	}
	if op != "" {
		req.Header.Set(securityProbeOpHeader, op)
	}
	rec := httptest.NewRecorder()
	ps.handleProxy(rec, req)
	return rec.Code
}

// A GraphQL app sends every operation to one POST URL. The page fault for its
// session query is scoped to that operation and method, so the frame's other
// operations still answer and the check reads the app's reaction to its
// session failing, not to everything failing.
func TestSecurityPage_FaultScopedToOneGraphQLOperation(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	pr := startPageRun(t, ps)

	bad := act(t, pr.c, pr.stub, "bad-op", map[string]interface{}{"action": "page-fault", "path": "/graphql", "methods": []interface{}{"POST"}, "operation": "Me { evil }"})
	require.NotEmpty(t, bad["error"], "a non-name operation was accepted")

	resp := act(t, pr.c, pr.stub, "f1", map[string]interface{}{"action": "page-fault", "path": "/graphql", "methods": []interface{}{"POST"}, "operation": "Me"})
	require.Empty(t, resp["error"])
	require.Equal(t, http.StatusServiceUnavailable, sendGraphQLThrough(ps, "/graphql", pr.nonce, "Me"), "the session operation was not faulted")
	require.Equal(t, http.StatusOK, sendGraphQLThrough(ps, "/graphql", pr.nonce, "Projects"), "another operation on the same URL was faulted")
	require.Equal(t, http.StatusOK, sendGraphQLThrough(ps, "/graphql", pr.nonce, ""), "an unnamed request was faulted")
	require.Equal(t, http.StatusOK, sendGraphQLThrough(ps, "/graphql", "", "Me"), "the user's own request was faulted")

	act(t, pr.c, pr.stub, "d1", map[string]interface{}{"action": "page-done"})
	pr.waitEnded(t, 5*time.Second)
	pr.assertClosed(t)
}

// The in-page checks' results ride on page-done into the run's report, so
// status (and the MCP tool) show them, not only the panel. Unknown checks,
// API checks and bad statuses are dropped.
func TestSecurityPage_PageDoneResultsReachTheReport(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	pr := startPageRun(t, ps)
	act(t, pr.c, pr.stub, "d1", map[string]interface{}{"action": "page-done", "findings": []interface{}{
		map[string]interface{}{"check": "signin-fail-open", "status": "not_tested", "reason": "no session-like request was observed"},
		map[string]interface{}{"check": "dom-xss-sink", "status": "found", "severity": "high", "confidence": "medium", "where": "/assets/app.js", "what": "location.hash flows into innerHTML"},
		map[string]interface{}{"check": "service-worker", "status": "passed", "what": "no worker"},
		map[string]interface{}{"check": "sql-injection", "status": "passed"},      // an API check: not the page's to report
		map[string]interface{}{"check": "made-up", "status": "found"},             // not in the registry
		map[string]interface{}{"check": "prototype-pollution", "status": "great"}, // not a status
	}})
	pr.waitEnded(t, 5*time.Second)

	rep := secaudit.RunStatusOf(ps.ID).Report
	require.NotNil(t, rep)
	byCheck := map[string]secaudit.CheckOutcome{}
	for _, c := range rep.Checks {
		byCheck[c.Check] = c
	}
	require.Equal(t, secaudit.StatusNotTested, byCheck["signin-fail-open"].Status)
	require.Contains(t, byCheck["signin-fail-open"].Reason, "no session-like request")
	require.Equal(t, secaudit.StatusFound, byCheck["dom-xss-sink"].Status)
	require.Equal(t, 1, byCheck["dom-xss-sink"].Found)
	require.Equal(t, secaudit.StatusPassed, byCheck["service-worker"].Status)
	_, hasMadeUp := byCheck["made-up"]
	require.False(t, hasMadeUp)
	_, hasPP := byCheck["prototype-pollution"]
	require.False(t, hasPP, "a result with a bad status was kept")
	n := 0
	for _, c := range rep.Checks {
		if c.Check == "sql-injection" {
			n++
		}
	}
	require.Equal(t, 1, n, "the page's result for an API check was merged")
	found := false
	for _, f := range rep.Findings {
		if f.Check == "dom-xss-sink" && f.Status == secaudit.StatusFound && f.Side == "page" {
			found = true
		}
	}
	require.True(t, found, "the in-page finding is not in the report's findings")
}
