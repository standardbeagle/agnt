package replaytest

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// Each step expects the requests the recording saw between it and the next
// step, aggregated by recording key, with the gap to the last of them.
func TestRecorderStepExpectations(t *testing.T) {
	t0 := time.UnixMilli(1_700_000_000_000)
	ms := func(d int) time.Time { return t0.Add(time.Duration(d) * time.Millisecond) }
	pt := func(d int) float64 { return float64(ms(d).UnixMicro()) / 1000 }
	entries := []proxy.LogEntry{ia("click", "#crawl", pt(1000), 1), ia("click", "#done", pt(9000), 2)}
	capture := &proxy.ReplayRecording{Calls: []proxy.ReplayCall{
		{Time: ms(0), Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/", Status: 200},
		{Time: ms(100), Kind: "api", Method: "GET", URL: "/api/list", Status: 200, Body: "[]"},
		{Time: ms(1500), Kind: "api", Method: "GET", URL: "/api/page/1", Status: 200, Body: "1"},
		{Time: ms(3000), Kind: "api", Method: "GET", URL: "/api/page/2", Status: 200, Body: "2"},
		{Time: ms(7000), Kind: "api", Method: "POST", URL: "/api/done", Status: 200, Body: "{}"},
		{Time: ms(9100), Kind: "api", Method: "GET", URL: "/api/summary", Status: 200, Body: "{}"},
	}}
	sc := Assemble("crawl", "http://h", entries, capture)
	require.Len(t, sc.Steps, 3)
	assert.Equal(t, []ExpectedRequest{
		{Method: "GET", Path: "/", Count: 1, AfterMs: 0},
		{Method: "GET", Path: "/api/list", Count: 1, AfterMs: 100},
	}, sc.Steps[0].Expects)
	assert.Equal(t, []ExpectedRequest{
		{Method: "GET", Path: "/api/page/:id", Count: 2, AfterMs: 2000},
		{Method: "POST", Path: "/api/done", Count: 1, AfterMs: 6000},
	}, sc.Steps[1].Expects, "the crawl's requests follow its click")
	assert.Equal(t, []ExpectedRequest{{Method: "GET", Path: "/api/summary", Count: 1, AfterMs: 100}}, sc.Steps[2].Expects)
}

// A step from an older page script has no time: it expects nothing, and its
// requests count for the step before.
func TestRecorderStepExpectationsWithoutPageTime(t *testing.T) {
	t0 := time.UnixMilli(1_700_000_000_000)
	entries := []proxy.LogEntry{ia("click", "#a", 0, 1)}
	capture := &proxy.ReplayRecording{Calls: []proxy.ReplayCall{
		{Time: t0, Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/", Status: 200},
		{Time: t0.Add(time.Second), Kind: "api", Method: "GET", URL: "/api/x", Status: 200},
	}}
	sc := Assemble("old", "http://h", entries, capture)
	require.Len(t, sc.Steps, 2)
	assert.Len(t, sc.Steps[0].Expects, 2)
	assert.Empty(t, sc.Steps[1].Expects)
}

func TestExpectWaitBounds(t *testing.T) {
	assert.Equal(t, time.Second, expectWait([]ExpectedRequest{{AfterMs: 0}}))
	assert.Equal(t, 7*time.Second, expectWait([]ExpectedRequest{{AfterMs: 1000}, {AfterMs: 3000}}))
	assert.Equal(t, maxExpectWait, expectWait([]ExpectedRequest{{AfterMs: 600_000}}))
}

// The ledger waits until what a step expects has been served, counting from
// the start of the run, and reports what never came; a request whose
// recording is gone is not waited for.
func TestExpectLedgerAwait(t *testing.T) {
	sc := &Scenario{Name: "l", BaseURL: "http://h", Blobs: map[string]string{"b": "{}"},
		Recordings: []Recording{
			{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/a"}, Status: 200, BodyRef: "b", Hits: 2},
			{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/b"}, Status: 200, BodyRef: "b", Hits: 1},
		}}
	rs := newReplayServer(sc, "", nil)
	l := newExpectLedger()
	ctx := context.Background()

	// Served before the step's wait begins (early): still counts.
	_, err := rs.take(reqData, "GET", "http://h/api/a", "")
	require.NoError(t, err)
	go func() {
		time.Sleep(150 * time.Millisecond)
		_, _ = rs.take(reqData, "GET", "http://h/api/a", "")
	}()
	step := &Step{Index: 1, Expects: []ExpectedRequest{
		{Method: "GET", Path: "/api/a", Count: 2, AfterMs: 100},
		{Method: "GET", Path: "/api/dropped", Count: 1, AfterMs: 100},
	}}
	start := time.Now()
	missing, _ := l.await(ctx, rs, step)
	assert.Empty(t, missing)
	assert.GreaterOrEqual(t, time.Since(start), 100*time.Millisecond, "it waited for the second request")

	never := &Step{Index: 2, Expects: []ExpectedRequest{{Method: "GET", Path: "/api/b", Count: 1, AfterMs: 0}}}
	missing, waited := l.await(ctx, rs, never)
	require.Len(t, missing, 1)
	assert.Equal(t, time.Second, waited)
	msg := expectedMissingMessage(never, missing, waited, rs)
	assert.Contains(t, msg, "step 2: 1 request(s) the recording saw after this step were not made")
	assert.Contains(t, msg, "GET /api/b")
	// Made, but no recording matched it: said so, not "not made".
	_, err = rs.take(reqData, "GET", "http://h/api/b?other=1", "")
	require.Error(t, err)
	msg = expectedMissingMessage(never, missing, waited, rs)
	assert.Contains(t, msg, "step 2: 1 request(s) the recording saw after this step were made but matched no recording")
	assert.NotContains(t, msg, "not made")

	// Forgiven once reported: a later step does not wait for it again.
	later := &Step{Index: 3, Expects: []ExpectedRequest{{Method: "GET", Path: "/api/a", Count: 0}}}
	missing, _ = l.await(ctx, rs, later)
	assert.Empty(t, missing)
	assert.Zero(t, l.want["GET /api/b"]-rs.servedCount("GET /api/b"))
}

// The live lane names a request as its recording is named: the app's own
// origin is empty, another origin is kept, the path is templated and the
// query dropped; a non-HTTP URL is not counted.
func TestLiveRequestKey(t *testing.T) {
	lr := &liveRequests{baseOrigin: "http://app.test", version: ScenarioVersion}
	k, ok := lr.key("get", "http://app.test/api/page/42?x=1")
	require.True(t, ok)
	assert.Equal(t, ExpectedRequest{Method: "GET", Path: "/api/page/:id"}.key(), k)
	k, ok = lr.key("POST", "https://other.test/v1/send")
	require.True(t, ok)
	assert.Equal(t, ExpectedRequest{Method: "POST", Origin: "https://other.test", Path: "/v1/send"}.key(), k)
	_, ok = lr.key("GET", "data:text/plain,hi")
	assert.False(t, ok)
}
