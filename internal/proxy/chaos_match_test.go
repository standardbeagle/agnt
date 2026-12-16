package proxy

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// postThroughProxy runs one POST through handleProxy.
func postThroughProxy(t *testing.T, ps *ProxyServer, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	ps.handleProxy(rr, req)
	return rr
}

// Every GraphQL call shares POST /graphql, so a rule that matched only URL and
// method could not single out one operation.
func TestChaosRule_MatchesOneGraphQLOperation(t *testing.T) {
	ps := newChaosTestProxy(t, `{"data":{}}`, &ChaosRule{
		ID: "op", Type: ChaosHTTPError, Enabled: true, ErrorCodes: []int{503},
		Methods: []string{"POST"}, URLPattern: "/graphql", GraphQLOperation: "CreateEntry",
	})

	other := postThroughProxy(t, ps, "/graphql", `{"operationName":"WeekEntries","query":"query WeekEntries { a }"}`)
	assert.Equal(t, http.StatusOK, other.Code, "another operation on the same endpoint was faulted")

	named := postThroughProxy(t, ps, "/graphql", `{"operationName":"CreateEntry","query":"mutation CreateEntry { a }","variables":{}}`)
	assert.Equal(t, http.StatusServiceUnavailable, named.Code)

	// No operationName field: the name is read from the document itself.
	anon := postThroughProxy(t, ps, "/graphql", `{"query":"  mutation CreateEntry($x: Int) { a(x: $x) }"}`)
	assert.Equal(t, http.StatusServiceUnavailable, anon.Code)

	// A batched request matches when any operation in it does.
	batch := postThroughProxy(t, ps, "/graphql", `[{"operationName":"WeekEntries"},{"operationName":"CreateEntry"}]`)
	assert.Equal(t, http.StatusServiceUnavailable, batch.Code)
}

func TestChaosRule_MatchesRequestBodyPattern(t *testing.T) {
	ps := newChaosTestProxy(t, `{"data":{}}`, &ChaosRule{
		ID: "body", Type: ChaosHTTPError, Enabled: true, ErrorCodes: []int{500},
		BodyPattern: `"kind":\s*"invoice"`,
	})
	assert.Equal(t, http.StatusOK, postThroughProxy(t, ps, "/api/send", `{"kind":"receipt"}`).Code)
	assert.Equal(t, http.StatusInternalServerError, postThroughProxy(t, ps, "/api/send", `{"kind": "invoice"}`).Code)
	// A body rule never matches a request with no body.
	rr := serveThroughProxy(t, ps, "/api/send")
	assert.Equal(t, http.StatusOK, rr.Code)
}

// The body a body rule reads is still forwarded whole.
func TestChaosRule_BodyMatchForwardsTheBody(t *testing.T) {
	var got atomic.Value
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got.Store(string(b))
	}))
	t.Cleanup(backend.Close)
	ps, err := NewProxyServer(ProxyConfig{ID: "fwd", TargetURL: backend.URL, ListenPort: 0})
	require.NoError(t, err)
	t.Cleanup(func() { ps.StopChaos(); ps.pageTracker.Stop() })
	require.NoError(t, ps.chaosEngine.SetConfig(&ChaosConfig{Enabled: true, Rules: []*ChaosRule{
		{ID: "lat", Type: ChaosLatency, Enabled: true, MinLatencyMs: 1, MaxLatencyMs: 2, BodyPattern: "needle"},
	}}))
	// Larger than the traffic log's capture, so the body is read only for the rule.
	big := `{"pad":"` + strings.Repeat("x", 40*1024) + `","q":"needle"}`
	rr := postThroughProxy(t, ps, "/x", big)
	require.Equal(t, http.StatusOK, rr.Code)
	assert.Equal(t, big, got.Load())
	assert.Equal(t, int64(1), ps.chaosEngine.GetStats().RuleStats["lat"], "the rule must see a body larger than the log capture")
}

// stats kept counting across a `set`: affected_count carried the old rule
// set's hits while rule_stats started from zero, so the two disagreed unless
// `clear` ran first.
func TestSetConfig_StartsAFreshRun(t *testing.T) {
	e := NewChaosEngine(nil)
	defer e.Stop()
	require.NoError(t, e.SetConfig(&ChaosConfig{Enabled: true, Rules: []*ChaosRule{{ID: "a", Type: ChaosLatency, Enabled: true}}}))
	e.MatchingRules(httptest.NewRequest(http.MethodGet, "/x", nil))
	require.Equal(t, int64(1), e.GetStats().AffectedCount)

	require.NoError(t, e.SetConfig(&ChaosConfig{Enabled: true, Rules: []*ChaosRule{{ID: "b", Type: ChaosLatency, Enabled: true}}}))
	e.MatchingRules(httptest.NewRequest(http.MethodGet, "/x", nil))
	st := e.GetStats()
	assert.Equal(t, int64(1), st.AffectedCount, "affected_count carried the previous rule set's hits")
	assert.Equal(t, int64(1), st.TotalRequests)
	assert.Equal(t, int64(1), st.RuleStats["b"])
	assert.Len(t, e.RecentHits(), 1)
}
