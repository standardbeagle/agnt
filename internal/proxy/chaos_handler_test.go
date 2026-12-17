package proxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// newChaosTestProxy builds an unstarted proxy in front of a backend that
// answers every request with body, and enables chaos with rules.
func newChaosTestProxy(t *testing.T, body string, rules ...*ChaosRule) *ProxyServer {
	t.Helper()
	ps, _ := newCountingChaosProxy(t, body, rules...)
	return ps
}

// newCountingChaosProxy is newChaosTestProxy that also counts the requests
// the upstream received.
func newCountingChaosProxy(t *testing.T, body string, rules ...*ChaosRule) (*ProxyServer, *atomic.Int64) {
	t.Helper()
	hits := &atomic.Int64{}
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(backend.Close)

	ps, err := NewProxyServer(ProxyConfig{ID: "chaos-handler", TargetURL: backend.URL, ListenPort: 0})
	if err != nil {
		t.Fatalf("NewProxyServer: %v", err)
	}
	t.Cleanup(func() {
		ps.StopChaos()
		ps.pageTracker.Stop()
	})
	if err := ps.chaosEngine.SetConfig(&ChaosConfig{Enabled: true, Rules: rules}); err != nil {
		t.Fatalf("SetConfig: %v", err)
	}
	return ps, hits
}

// serveThroughProxy runs one request through handleProxy on a goroutine, so
// a handler that never returns fails the test instead of hanging it.
func serveThroughProxy(t *testing.T, ps *ProxyServer, path string) *httptest.ResponseRecorder {
	t.Helper()
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ps.handleProxy(rr, req)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("handleProxy did not return")
	}
	return rr
}

// The body-shaping chaos writers (truncate, slow_drip, disconnect) wrap the
// response recorder. handleProxy then pointed the recorder at the writer
// that wraps it, so every Header/Write call recursed between the two until
// the goroutine stack overflowed — a fatal error that takes the daemon down,
// on the first request a truncate rule matched.
func TestHandleProxy_TruncateRuleShapesTheBody(t *testing.T) {
	body := strings.Repeat("x", 20*1024)
	ps := newChaosTestProxy(t, body, &ChaosRule{ID: "t", Type: ChaosTruncate, Enabled: true, TruncatePercent: 0.25})

	rr := serveThroughProxy(t, ps, "/data.json")

	got := rr.Body.Len()
	if got == 0 || got >= len(body) {
		t.Fatalf("truncate rule wrote %d of %d bytes; want a non-empty prefix", got, len(body))
	}
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rr.Code)
	}
}

func TestHandleProxy_SlowDripRuleDeliversTheWholeBody(t *testing.T) {
	body := strings.Repeat("y", 4096)
	ps := newChaosTestProxy(t, body, &ChaosRule{ID: "s", Type: ChaosSlowDrip, Enabled: true, BytesPerMs: 4096, ChunkSize: 512})

	rr := serveThroughProxy(t, ps, "/data.json")

	if rr.Body.String() != body {
		t.Fatalf("slow_drip delivered %d of %d bytes", rr.Body.Len(), len(body))
	}
}

// Under a real server ReverseProxy aborts a response whose body copy fails by
// panicking with http.ErrAbortHandler, so the logging after ServeHTTP never
// ran: a dropped connection (chaos disconnect here; a client leaving mid-body
// in practice) left no traffic-log entry for the request at all.
func TestHandleProxy_AbortedResponseIsStillLogged(t *testing.T) {
	body := strings.Repeat("z", 20*1024)
	ps := newChaosTestProxy(t, body, &ChaosRule{ID: "d", Type: ChaosDisconnect, Enabled: true, DropAfterBytes: 1000})
	front := httptest.NewServer(http.HandlerFunc(ps.handleProxy))
	t.Cleanup(front.Close)

	resp, err := http.Get(front.URL + "/aborted.json")
	if err == nil {
		_, _ = io.ReadAll(resp.Body)
		resp.Body.Close()
	}

	deadline := time.Now().Add(10 * time.Second)
	for {
		var found *HTTPLogEntry
		for _, e := range ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
			if e.HTTP != nil && strings.Contains(e.HTTP.URL, "/aborted.json") {
				found = e.HTTP
			}
		}
		if found != nil {
			if found.Error == "" {
				t.Fatalf("aborted response logged without an error: %+v", found)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the aborted request has no traffic-log entry")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestHandleProxy_AbortFinishesReplayCapture(t *testing.T) {
	ps := newChaosTestProxy(t, strings.Repeat("z", 2048), &ChaosRule{ID: "d", Type: ChaosDisconnect, Enabled: true, DropAfterBytes: 1000})
	require.NoError(t, ps.StartReplayRecording("s"))
	// ReverseProxy panics on a failed body copy only under an HTTP server.
	ctx := context.WithValue(t.Context(), http.ServerContextKey, &http.Server{})
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/data", nil)
	require.PanicsWithValue(t, http.ErrAbortHandler, func() { ps.handleProxy(httptest.NewRecorder(), req) })
	rec, err := ps.StopReplayRecording()
	require.NoError(t, err)
	require.Zero(t, rec.InFlight)
}

func TestHandleProxy_DisconnectRuleStopsTheBody(t *testing.T) {
	body := strings.Repeat("z", 20*1024)
	ps := newChaosTestProxy(t, body, &ChaosRule{ID: "d", Type: ChaosDisconnect, Enabled: true, DropAfterBytes: 1000})

	rr := serveThroughProxy(t, ps, "/data.json")

	if got := rr.Body.Len(); got != 1000 {
		t.Fatalf("disconnect rule let %d bytes through, want exactly 1000", got)
	}
}

// handleProxy and ChaosTransport each called MatchingRules, so every request
// was counted twice and drew each rule's probability twice; the transport
// matched against the absolute upstream URL, so an anchored pattern like
// ^/api never injected its latency. The handler's match is now carried to
// the transport.
func TestHandleProxy_ChaosRulesMatchedOncePerRequest(t *testing.T) {
	ps := newChaosTestProxy(t, `{}`, &ChaosRule{
		ID: "lat", Type: ChaosLatency, Enabled: true, URLPattern: "^/api",
		MinLatencyMs: 20, MaxLatencyMs: 21,
	})

	rr := serveThroughProxy(t, ps, "/api/items")
	if rr.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rr.Code)
	}

	st := ps.chaosEngine.GetStats()
	if st.TotalRequests != 1 || st.AffectedCount != 1 || st.RuleStats["lat"] != 1 {
		t.Fatalf("one request counted as total=%d affected=%d applied=%d, want 1/1/1",
			st.TotalRequests, st.AffectedCount, st.RuleStats["lat"])
	}
	if st.LatencyInjected < 20 {
		t.Fatalf("latency_injected_ms = %d, want >= 20: the ^/api rule matched but its latency was never applied", st.LatencyInjected)
	}
}

// A lost_response rule reached the app as a 502: the client learned the
// request had arrived, which is the one thing a lost response must hide. The
// upstream handles the request, the client's connection is dropped with no
// response, and the one traffic-log entry says so without a 5xx.
func TestHandleProxy_LostResponseDropsTheConnection(t *testing.T) {
	ps, hits := newCountingChaosProxy(t, `{"ok":true}`, &ChaosRule{ID: "lost", Type: ChaosLostResponse, Enabled: true})
	front := httptest.NewServer(http.HandlerFunc(ps.handleProxy))
	t.Cleanup(front.Close)

	resp, err := http.Post(front.URL+"/email", "application/json", strings.NewReader(`{}`))
	if err == nil {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		t.Fatalf("lost_response: client got a response (status %d, body %q); want a dropped connection", resp.StatusCode, b)
	}

	var found *HTTPLogEntry
	require.Eventually(t, func() bool {
		for _, e := range ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
			if e.HTTP != nil && strings.Contains(e.HTTP.URL, "/email") {
				found = e.HTTP
			}
		}
		return found != nil
	}, 10*time.Second, 20*time.Millisecond, "the lost request has no traffic-log entry")
	require.Contains(t, found.Error, "response lost")
	require.EqualValues(t, 1, hits.Load(), "lost_response: the upstream does the work")
	require.Zero(t, found.StatusCode, "no response was sent, so none is logged")
	n := 0
	for _, e := range ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
		if e.HTTP != nil && strings.Contains(e.HTTP.URL, "/email") {
			n++
		}
	}
	require.Equal(t, 1, n, "one entry per request")
}

// packet_loss through the dev proxy drops the caller's connection, as on the
// mocks: a 502 would tell the caller its request arrived. The upstream never
// sees the request.
func TestHandleProxy_PacketLossDropsTheConnection(t *testing.T) {
	ps, hits := newCountingChaosProxy(t, `{"ok":true}`, &ChaosRule{ID: "drop", Type: ChaosPacketLoss, Enabled: true})
	front := httptest.NewServer(http.HandlerFunc(ps.handleProxy))
	t.Cleanup(front.Close)

	resp, err := http.Post(front.URL+"/email", "application/json", strings.NewReader(`{}`))
	if err == nil {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		t.Fatalf("packet_loss: client got a response (status %d, body %q); want a dropped connection", resp.StatusCode, b)
	}
	var found *HTTPLogEntry
	require.Eventually(t, func() bool {
		for _, e := range ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}}) {
			if e.HTTP != nil && strings.Contains(e.HTTP.URL, "/email") {
				found = e.HTTP
			}
		}
		return found != nil
	}, 10*time.Second, 20*time.Millisecond, "the dropped request has no traffic-log entry")
	require.Contains(t, found.Error, "packet loss")
	require.Zero(t, hits.Load(), "packet_loss: the upstream never sees the request")
	require.Zero(t, found.StatusCode)
}
