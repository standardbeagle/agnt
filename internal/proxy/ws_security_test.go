package proxy

import (
	"net/http"
	"net/http/httptest"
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
		ID: "sec", TargetURL: backend.URL, ListenPort: 8124, MaxLogSize: 100, Path: t.TempDir(),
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
		require.Len(t, frames, 1)
		require.Equal(t, "security_response", frames[0]["type"])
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
