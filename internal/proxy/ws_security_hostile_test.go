package proxy

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

// hostileSecurityParams is every widening a hostile or buggy panel could put
// on a security_request frame. The handler reads only request_id, action,
// allow_state_change, allow_delete, in_page, path and methods, and its opt-ins
// only as a JSON true. The target, caps, skip list and nonce are server-side.
func hostileSecurityParams(other string) map[string]interface{} {
	return map[string]interface{}{
		"target": other, "upstream": other, "url": other, "target_url": other,
		"budget":       map[string]interface{}{"max_requests": 1e6, "max_rate_per_sec": 1e4, "max_concurrency": 1e3, "max_duration": 1e12},
		"max_requests": 1e6, "rate": 1e4, "concurrency": 1e3, "timeout": 1e12,
		"skip": []interface{}{}, "skip_paths": []interface{}{}, "allow_sensitive": true,
		"nonce": "attacker", "run_id": "x",
		"allow_state_change": "true", "allow_delete": 1, "in_page": "yes",
	}
}

// The server, not the panel, enforces the run's shape: a frame carrying every
// widening param plans and runs exactly like a bare one.
func TestSecurityRequest_HostileParamsHaveNoEffect(t *testing.T) {
	t.Parallel()
	var otherHits atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { otherHits.Add(1) }))
	defer other.Close()

	var mu sync.Mutex
	var labels []string
	var methods = map[string]int{}
	var paths = map[string]int{}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		labels = append(labels, r.Header.Get(secaudit.ProbeLabelHeader))
		methods[r.Method]++
		paths[r.URL.Path]++
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{}`))
	}))
	defer backend.Close()
	ps := secProxyToBackend(t, backend)
	// A state-changing endpoint and a skip-listed one, both observed.
	ps.logger.LogHTTP(HTTPLogEntry{Method: "POST", URL: backend.URL + "/api/orders", RequestBody: `{"a":1}`, StatusCode: 200, Timestamp: time.Now()})
	ps.logger.LogHTTP(HTTPLogEntry{Method: "GET", URL: backend.URL + "/api/logout", StatusCode: 200, Timestamp: time.Now()})
	upstream := backend.URL

	c, stub := newGateConn(t, ps, true)

	// Dry run.
	dry := hostileSecurityParams(other.URL)
	dry["request_id"], dry["action"] = "d", "dry-run"
	dispatch(c, &wsMessage{Type: "security_request", Data: dry})
	var plan struct {
		Target string        `json:"target"`
		Change bool          `json:"will_change_data"`
		Delete bool          `json:"will_delete"`
		Plan   secaudit.Plan `json:"plan"`
	}
	raw, _ := json.Marshal(stub.frames(t)[0]["result"])
	require.NoError(t, json.Unmarshal(raw, &plan))
	require.Equal(t, upstream, plan.Target, "the plan's target moved off the proxy upstream")
	require.False(t, plan.Change || plan.Delete || plan.Plan.Consent.StateChanging || plan.Plan.Consent.Delete,
		"a non-bool opt-in was read as consent: %s", raw)
	skipped := map[string]bool{}
	for _, s := range plan.Plan.Skipped {
		skipped[s.Method+" "+s.Path] = true
	}
	require.True(t, skipped["GET /api/logout"], "skip:[] emptied the skip list: %s", raw)
	require.True(t, skipped["POST /api/orders"], "the state-changing route was planned without consent: %s", raw)

	// Run.
	run := hostileSecurityParams(other.URL)
	run["request_id"], run["action"] = "r", "run"
	dispatch(c, &wsMessage{Type: "security_request", Data: run})
	var report *secaudit.APIReport
	require.Eventually(t, func() bool {
		for _, f := range stub.frames(t) {
			if f["request_id"] == "r" && f["type"] == "security_response" {
				res, _ := f["result"].(map[string]interface{})
				b, _ := json.Marshal(res["report"])
				var rep secaudit.APIReport
				if json.Unmarshal(b, &rep) == nil && rep.Target != "" {
					report = &rep
					return true
				}
			}
			if f["type"] == "security_progress" {
				if p, _ := f["result"].(map[string]interface{}); p != nil {
					require.NotEqual(t, "page", p["phase"], "in_page:\"yes\" opened a page window")
				}
			}
		}
		return false
	}, 90*time.Second, 50*time.Millisecond, "the run never reported")
	require.Nil(t, ps.secPage.Load(), "a page window is open")

	require.Equal(t, upstream, report.Target)
	require.False(t, report.Consent.StateChanging || report.Consent.Delete, "the report's consent was widened")
	require.Zero(t, otherHits.Load(), "a request reached the origin named in the params")
	require.LessOrEqual(t, report.RequestsSent, secaudit.DefaultBudget().MaxRequests, "the request cap was raised")
	for _, l := range report.Limits {
		require.NotContains(t, l, securityPageResidual[:30], "the in-page residual is on a run that never opened the window")
	}

	mu.Lock()
	defer mu.Unlock()
	require.NotEmpty(t, labels, "the run sent nothing, so nothing was proven")
	for _, l := range labels {
		require.NotEqual(t, "attacker", l, "the panel chose the probe label")
		require.NotEmpty(t, l)
	}
	require.Zero(t, paths["/api/logout"], "a skip-listed route was sent")
	require.Zero(t, methods["POST"]+methods["PUT"]+methods["PATCH"]+methods["DELETE"], "a state-changing request was sent without consent: %v", methods)
}

// page-fault never takes an absolute or protocol-relative URL, even from the
// connection that owns the window.
func TestSecurityPage_FaultRefusesOffOriginPaths(t *testing.T) {
	t.Parallel()
	ps := secProxyToBackend(t, pageBackend(t))
	pr := startPageRun(t, ps)
	for _, p := range []string{"https://other.example/x", "//other.example/x", "http:/x", "api/x", "/a\\b"} {
		r := act(t, pr.c, pr.stub, "bad-"+p, map[string]interface{}{"action": "page-fault", "path": p})
		require.NotEmpty(t, r["error"], "page-fault accepted %q", p)
	}
	require.Equal(t, int32(0), ps.chaosEngine.probeRules.Load(), "an off-origin fault was installed")
}
