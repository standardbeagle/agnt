package proxy

import (
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// An agent_loop frame carries incident text (request paths, upstream error
// bodies): the operator's page gets it, a visitor on a public tunnel does not.
func TestAgentLoop_TrustedOnlyAndShaped(t *testing.T) {
	ps := newGateProxy(t)
	_, pageStub := registerConn(t, ps, "conn-page", true)
	_, visitorStub := registerConn(t, ps, "conn-visitor", false)

	n := ps.BroadcastAgentLoop(AgentLoopEvent{Kind: "incident", Delivery: "sent", Via: "mcp", Items: []AgentLoopItem{{
		Fingerprint: "fp1", Source: "http_5xx", Severity: "error", Count: 1,
		Title: "POST /api/customers → 500", Detail: "TypeError at api.mjs:4", Method: "POST", Path: "/api/customers", Status: 500,
	}}})
	assert.Equal(t, 1, n, "only the trusted connection is sent the frame")

	require.Eventually(t, func() bool { return len(framesOfType(t, pageStub, "agent_loop")) == 1 },
		3*time.Second, 5*time.Millisecond)
	f := framesOfType(t, pageStub, "agent_loop")[0]
	p := f["payload"].(map[string]interface{})
	assert.Equal(t, "incident", p["kind"])
	assert.Equal(t, "sent", p["delivery"])
	item := p["items"].([]interface{})[0].(map[string]interface{})
	assert.Equal(t, "POST /api/customers → 500", item["title"])
	assert.Equal(t, "/api/customers", item["path"])
	assert.Zero(t, visitorStub.count(), "an untrusted connection must not receive agent_loop")
}

// Injected faults push a throttled chaos_state refresh, so the page's live
// intercept counter moves with traffic — and the last state of a burst is
// always pushed, never a stale mid-burst snapshot.
func TestChaos_InjectionPushesThrottledStats(t *testing.T) {
	ce := NewChaosEngine(nil)
	defer ce.Stop()
	var mu sync.Mutex
	var pushes []int64
	done := make(chan struct{}, 64)
	ce.SetOnChange(func() {
		mu.Lock()
		pushes = append(pushes, ce.GetStats().AffectedCount)
		mu.Unlock()
		done <- struct{}{}
	})
	snapshot := func() []int64 { mu.Lock(); defer mu.Unlock(); return append([]int64(nil), pushes...) }
	require.NoError(t, ce.AddRule(&ChaosRule{ID: "r", Type: ChaosHTTPError, Enabled: true, URLPattern: "/api", ErrorCodes: []int{500}}))
	<-done // the AddRule push
	ce.Enable()
	<-done

	for i := 0; i < 20; i++ {
		ce.MatchingRules(httptest.NewRequest("GET", "/api/x", nil))
	}
	require.Eventually(t, func() bool { p := snapshot(); return len(p) >= 3 && p[len(p)-1] == 20 },
		3*time.Second, 10*time.Millisecond, "a burst of injections must end on a push of the final count")
	time.Sleep(2 * statsPushInterval) // let any trailing push land before counting
	assert.LessOrEqual(t, len(snapshot()), 4, "20 injections in a burst must not push once per request")
}
