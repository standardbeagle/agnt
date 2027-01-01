package proxy

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

// secProxyToBackend builds a proxy pointing at a live loopback backend, with
// one observed endpoint already in its log so the baseline has something to
// probe.
func secProxyToBackend(t *testing.T, backend *httptest.Server) *ProxyServer {
	t.Helper()
	ps, err := NewProxyServer(ProxyConfig{
		ID: "sec-" + t.Name(), TargetURL: backend.URL, ListenPort: 8124, MaxLogSize: 100, Path: t.TempDir(),
	})
	require.NoError(t, err)
	t.Cleanup(func() { ps.pageTracker.Stop(); ps.StopChaos() })
	ps.logger.LogHTTP(HTTPLogEntry{Method: "GET", URL: backend.URL + "/api/thing", StatusCode: 200, Timestamp: time.Now()})
	return ps
}

// The security_request frame runs the active probe only for a trusted caller.
// The effect — probe requests reaching the dev server — is shown happening for
// a trusted connection, so "nothing reached the backend" is the gate for the
// untrusted one.
func TestSecurityRequest_RefusedForUntrustedCaller(t *testing.T) {
	t.Parallel()
	var probeHits atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(secaudit.ProbeLabelHeader) != "" {
			probeHits.Add(1)
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()

	run := func(trusted bool) {
		ps := secProxyToBackend(t, backend)
		c, stub := newGateConn(t, ps, trusted)
		dispatch(c, &wsMessage{Type: "security_request", Data: map[string]interface{}{
			"request_id": "r1", "action": "run",
		}})
		frames := stub.frames(t)
		require.NotEmpty(t, frames)
		require.Equal(t, "security_response", frames[len(frames)-1]["type"])
	}

	// Trusted: the probe sends requests to the dev server.
	run(true)
	require.Greater(t, probeHits.Load(), int32(0), "a trusted security_request should have probed the backend")

	// Untrusted: nothing reaches the backend, and the caller is told why.
	probeHits.Store(0)
	ps := secProxyToBackend(t, backend)
	c, stub := newGateConn(t, ps, false)
	dispatch(c, &wsMessage{Type: "security_request", Data: map[string]interface{}{
		"request_id": "r1", "action": "run",
	}})
	require.Equal(t, int32(0), probeHits.Load(), "an untrusted security_request must not probe the backend")
	frames := stub.frames(t)
	require.Len(t, frames, 1)
	require.Equal(t, privilegedRefusalMessage, frames[0]["error"])
}

// The dry-run plan sends nothing but reports the target and the data-change
// opt-ins, so the panel can show the operator what will run.
func TestSecurityRequest_DryRunSendsNothing(t *testing.T) {
	var hits atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer backend.Close()
	ps := secProxyToBackend(t, backend)
	c, stub := newGateConn(t, ps, true)
	dispatch(c, &wsMessage{Type: "security_request", Data: map[string]interface{}{"request_id": "r1"}})
	require.Equal(t, int32(0), hits.Load(), "a dry-run must not send any request")
	result, _ := stub.frames(t)[0]["result"].(map[string]interface{})
	require.Equal(t, "plan", result["mode"])
	require.Equal(t, false, result["will_change_data"])
}

var _ = websocket.TextMessage

// Cancel from the panel stops a running probe within about a second; the
// same frame from an untrusted connection does not.
func TestSecurityRequest_CancelStopsTheRun(t *testing.T) {
	release := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer func() { close(release); backend.Close() }()
	ps := secProxyToBackend(t, backend)

	runner, runStub := newGateConn(t, ps, true)
	finished := make(chan struct{})
	go func() {
		dispatch(runner, &wsMessage{Type: "security_request", Data: map[string]interface{}{"request_id": "run", "action": "run"}})
		close(finished)
	}()
	require.Eventually(t, func() bool { return secaudit.RunStatusOf(ps.ID).State == secaudit.RunRunning }, 5*time.Second, 20*time.Millisecond)
	time.Sleep(300 * time.Millisecond)

	visitor, visitorStub := newGateConn(t, ps, false)
	dispatch(visitor, &wsMessage{Type: "security_request", Data: map[string]interface{}{"request_id": "c0", "action": "cancel"}})
	require.Equal(t, privilegedRefusalMessage, visitorStub.frames(t)[0]["error"])
	require.Equal(t, secaudit.RunRunning, secaudit.RunStatusOf(ps.ID).State, "an untrusted cancel stopped the probe")

	op, opStub := newGateConn(t, ps, true)
	begin := time.Now()
	dispatch(op, &wsMessage{Type: "security_request", Data: map[string]interface{}{"request_id": "c1", "action": "cancel"}})
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		t.Fatal("the run did not end after cancel")
	}
	require.Less(t, time.Since(begin), 1500*time.Millisecond)
	res, _ := opStub.frames(t)[0]["result"].(map[string]interface{})
	require.Equal(t, true, res["was_running"])
	require.Equal(t, true, res["stopped"])

	frames := runStub.frames(t)
	last := frames[len(frames)-1]
	require.Equal(t, "security_response", last["type"])
	report := last["result"].(map[string]interface{})["report"].(map[string]interface{})
	require.Equal(t, "cancelled", report["stopped"])
	sawProgress := false
	for _, f := range frames {
		if f["type"] == "security_progress" {
			sawProgress = true
		}
	}
	require.True(t, sawProgress, "no progress frame reached the panel")
}

// A request carrying the running probe's label is the probe's: it stays in the
// traffic log marked, but is not recorded in a flow and does not count as app
// traffic. The same header with any other value is ordinary traffic, so a
// caller cannot hide its own requests by sending it.
func TestSecurityProbeTraffic_KeptOutOfRecordings(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"boom"}`))
	}))
	defer backend.Close()
	ps := secProxyToBackend(t, backend)

	envc := make(chan secaudit.RunEnv, 1)
	done, err := secaudit.StartRun(ps.ID, secaudit.RunMeta{}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
		envc <- env
		<-ctx.Done()
		return &secaudit.APIReport{}
	}, nil)
	require.NoError(t, err)
	env := <-envc
	defer func() { secaudit.CancelRun(ps.ID, time.Second); <-done }()

	require.NoError(t, ps.StartFlow("f"))
	send := func(path, label string) {
		req := httptest.NewRequest("GET", path, nil)
		if label != "" {
			req.Header.Set(secaudit.ProbeLabelHeader, label)
		}
		ps.handleProxy(httptest.NewRecorder(), req)
	}

	send("/api/probe", env.Nonce)
	require.True(t, ps.LastAppRequestAt().IsZero(), "a probe request counted as app traffic")
	send("/api/spoof", "not-the-nonce")
	require.False(t, ps.LastAppRequestAt().IsZero(), "app traffic not counted")

	rec, err := ps.StopFlow()
	require.NoError(t, err)
	var paths []string
	for _, c := range rec.Calls {
		paths = append(paths, c.URL)
	}
	require.Len(t, rec.Calls, 1, "flow calls: %v", paths)
	require.Contains(t, rec.Calls[0].URL, "/api/spoof")

	marked := map[string]bool{}
	for _, e := range ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
		if e.HTTP != nil {
			marked[e.HTTP.URL] = e.HTTP.SecurityProbe
		}
	}
	require.True(t, marked["/api/probe"], "probe request not marked in the traffic log: %v", marked)
	require.False(t, marked["/api/spoof"], "a guessed label was accepted: %v", marked)
}

// The dry-run echoes the plan for the panel's preview: what would be probed,
// what is skipped and why (logout, payment and data-changing routes), and the
// opt-ins, off unless the request set them.
func TestSecurityRequest_DryRunEchoesThePlan(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer backend.Close()
	ps := secProxyToBackend(t, backend)
	for _, u := range []string{"/api/logout", "/api/orders"} {
		m := "GET"
		if u == "/api/orders" {
			m = "POST"
		}
		ps.logger.LogHTTP(HTTPLogEntry{Method: m, URL: backend.URL + u, StatusCode: 200, Timestamp: time.Now()})
	}
	conn, stub := newGateConn(t, ps, true)
	dispatch(conn, &wsMessage{Type: "security_request", Data: map[string]interface{}{"request_id": "p", "action": "dry-run"}})
	raw, err := json.Marshal(stub.frames(t)[0]["result"])
	require.NoError(t, err)
	var res struct {
		Plan secaudit.Plan `json:"plan"`
	}
	require.NoError(t, json.Unmarshal(raw, &res))
	require.False(t, res.Plan.Consent.StateChanging)
	require.False(t, res.Plan.Consent.Delete)
	skipped := map[string]string{}
	for _, s := range res.Plan.Skipped {
		skipped[s.Method+" "+s.Path] = s.Reason
	}
	require.Contains(t, skipped, "GET /api/logout", "plan: %s", raw)
	require.Contains(t, skipped, "POST /api/orders", "plan: %s", raw)
	require.Contains(t, string(raw), `"state_changing":false`)
	probed := false
	for _, p := range res.Plan.Probe {
		probed = probed || p.Path == "/api/thing"
	}
	require.True(t, probed, "plan: %s", raw)
}

// The probe's own error responses are not typed into the coding assistant's
// terminal through the overlay; an ordinary one still is.
func TestSecurityProbeTraffic_NotForwardedToOverlay(t *testing.T) {
	ln, sock := listenUnix(t)
	var mu sync.Mutex
	var bodies []string
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies = append(bodies, string(b))
		mu.Unlock()
	})}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer backend.Close()
	ps := secProxyToBackend(t, backend)
	ps.overlayNotifier.SetEndpoint(sock)

	envc := make(chan secaudit.RunEnv, 1)
	done, err := secaudit.StartRun(ps.ID, secaudit.RunMeta{}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
		envc <- env
		<-ctx.Done()
		return &secaudit.APIReport{}
	}, nil)
	require.NoError(t, err)
	env := <-envc
	defer func() { secaudit.CancelRun(ps.ID, time.Second); <-done }()

	for _, c := range []struct{ path, label string }{{"/api/probe-err", env.Nonce}, {"/api/app-err", ""}} {
		req := httptest.NewRequest("GET", c.path, nil)
		req.RemoteAddr = "127.0.0.1:5555"
		req.Host = "127.0.0.1:8124"
		if c.label != "" {
			req.Header.Set(secaudit.ProbeLabelHeader, c.label)
		}
		ps.handleProxy(httptest.NewRecorder(), req)
	}
	require.Eventually(t, func() bool {
		mu.Lock()
		defer mu.Unlock()
		return strings.Contains(strings.Join(bodies, "\n"), "/api/app-err")
	}, 3*time.Second, 20*time.Millisecond, "the ordinary error never reached the overlay")
	time.Sleep(100 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	require.NotContains(t, strings.Join(bodies, "\n"), "/api/probe-err")
}
