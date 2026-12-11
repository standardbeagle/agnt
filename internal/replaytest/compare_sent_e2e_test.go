//go:build chromee2e

package replaytest

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// sentPage starts a call whose answer is slow (nothing on the page reads
// it) and one it cancels 100 ms later (as a router aborts the previous
// page's queries when it moves on), and on leaving for the next page sends
// a beacon from pagehide.
const sentPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sent</title></head><body>
<button id="load">Load</button><a id="leave" href="/next">Leave</a>
<script>
document.getElementById('load').addEventListener('click', function(){
  fetch('/api/slow');
  var ac = new AbortController();
  fetch('/api/dropped', {signal: ac.signal}).catch(function(){});
  setTimeout(function(){ ac.abort(); }, 100);
});
window.addEventListener('pagehide', function(){ navigator.sendBeacon('/api/beacon', 'bye'); });
</script></body></html>`

const sentNextPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Next</title></head><body><p id="done">done</p></body></html>`

// sentBackend serves sentPage live. It holds /api/slow, /api/dropped and
// /api/beacon for
// hold before answering, far past the step's wait, so a live lane that
// counted a request only once its answer had arrived would never count
// them; it counts the beacons that arrived.
func sentBackend(t *testing.T, hold time.Duration) (*httptest.Server, *atomic.Int64) {
	var beacons atomic.Int64
	stop := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wait := func() {
			select {
			case <-time.After(hold):
			case <-r.Context().Done():
			case <-stop:
			}
		}
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, sentPage)
		case "/next":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, sentNextPage)
		case "/api/slow", "/api/dropped":
			wait()
			_, _ = io.WriteString(w, "slow")
		case "/api/beacon":
			beacons.Add(1)
			wait()
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	// Cleanups run last-registered first: release held answers, then close.
	t.Cleanup(srv.Close)
	t.Cleanup(func() { close(stop) })
	return srv, &beacons
}

func sentScenario(baseURL string) *Scenario {
	doc := func(p, ref string) Recording {
		return Recording{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: p}, Status: 200,
			Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: ref, Hits: 1}
	}
	return &Scenario{
		Name: "sent", Version: ScenarioVersion, BaseURL: baseURL,
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#load", Type: AssertPresent}},
				Expects: []ExpectedRequest{{Method: "GET", Path: "/", Count: 1}}},
			{Index: 1, Kind: StepClick, Selector: "#load", Assertions: []Assertion{{Selector: "#leave", Type: AssertPresent}},
				Expects: []ExpectedRequest{
					{Method: "GET", Path: "/api/slow", Count: 1, AfterMs: 50},
					{Method: "GET", Path: "/api/dropped", Count: 1, AfterMs: 50},
				}},
			{Index: 2, Kind: StepClick, Selector: "#leave", Assertions: []Assertion{{Selector: "#done", Type: AssertPresent}},
				Expects: []ExpectedRequest{
					{Method: "POST", Path: "/api/beacon", Count: 1, AfterMs: 50},
					{Method: "GET", Path: "/next", Count: 1, AfterMs: 60},
				}},
		},
		Recordings: []Recording{
			doc("/", "doc"), doc("/next", "next"),
			{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/slow"}, Status: 200, BodyRef: "slow", Hits: 1},
			{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/dropped"}, Status: 200, BodyRef: "slow", Hits: 1},
			{Kind: KindData, Match: MatchKey{Method: "POST", Path: "/api/beacon"}, Status: 204, BodyRef: "empty", Hits: 1},
		},
		Blobs: map[string]string{"doc": sentPage, "next": sentNextPage, "slow": "slow", "empty": ""},
	}
}

// Both lanes count a request when the page makes it: a beacon sent from
// pagehide, a call whose answer has not come and a call the page canceled
// are counted live as replay counts them, so a live run that does the work
// neither waits out its limit nor names them "not made". Before, the live
// lane counted only answered, uncanceled requests: every live run failed
// naming all three, after waiting its limit.
func TestE2E_CompareLiveLaneCountsRequestsWhenSent(t *testing.T) {
	skipWithoutChrome(t)
	const hold = 8 * time.Second
	srv, beacons := sentBackend(t, hold)
	sc := sentScenario(srv.URL)

	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.FailOnUnused, live.NoSandbox = true, true, true, NoSandboxFromEnv()
	replay := NewDriver("")
	replay.StepErrorsFail, replay.FailOnUnused, replay.NoSandbox = true, true, NoSandboxFromEnv()

	c, err := Compare(context.Background(), sc, 3, live, replay, nil)
	require.NoError(t, err)
	for _, r := range c.Runs {
		t.Logf("%s %d: %d ms passed=%v failures=%v notes=%v", r.Lane, r.Index, r.DurationMs, r.Passed, r.Failures, r.Notes)
		assert.True(t, r.Passed, "%s run %d: %v", r.Lane, r.Index, r.Failures)
		assert.NotContains(t, strings.Join(append(r.Failures, r.Notes...), "\n"), "not made", "%s run %d", r.Lane, r.Index)
		if r.Lane == "live" {
			// The held answers came after the run, if at all: it did not
			// wait for them.
			assert.Less(t, r.DurationMs, hold.Milliseconds(), "live run %d waited for an answer", r.Index)
		}
	}
	require.Empty(t, c.NoValidComparison)
	assert.Equal(t, int64(3), beacons.Load(), "each live run's page sent its beacon")
}

// A request the page never makes is still named in both lanes, under
// fail_on_unused as a failure.
func TestE2E_BothLanesNameARequestNeverSent(t *testing.T) {
	skipWithoutChrome(t)
	srv, _ := sentBackend(t, 8*time.Second)
	for _, isLive := range []bool{true, false} {
		sc := sentScenario(srv.URL)
		sc.Steps[1].Expects = append(sc.Steps[1].Expects, ExpectedRequest{Method: "GET", Path: "/api/missing", Count: 1, AfterMs: 50})
		sc.Recordings = append(sc.Recordings, Recording{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/missing"}, Status: 200, BodyRef: "slow", Hits: 1})
		d := NewDriver("")
		d.Live, d.StepErrorsFail, d.FailOnUnused, d.NoSandbox = isLive, true, true, NoSandboxFromEnv()
		rep, err := d.RunSeed(context.Background(), sc, "")
		require.NoError(t, err)
		seed := rep.Seeds[0]
		failures := strings.Join(seed.Failures, "\n")
		assert.False(t, seed.Passed, "live %v", isLive)
		assert.Contains(t, failures, "step 1: 1 request(s) the recording saw after this step were not made", "live %v", isLive)
		assert.Contains(t, failures, "GET /api/missing", "live %v", isLive)
		assert.NotContains(t, failures, "/api/slow", "live %v: the slow call was made", isLive)
		assert.NotContains(t, failures, "/api/beacon", "live %v: the beacon was sent", isLive)
		assert.NotContains(t, failures, "/api/dropped", "live %v: the canceled call was made", isLive)
	}
}
