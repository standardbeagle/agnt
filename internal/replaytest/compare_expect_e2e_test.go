//go:build chromee2e

package replaytest

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// slowCrawlPage starts three fetches after a click, 700 ms apart; nothing
// on the page waits for them, so only the wait for the step's expected
// requests keeps a run going until they are done.
const slowCrawlPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Crawl</title></head><body>
<button id="crawl">Crawl</button><ul id="out"></ul>
<script>
document.getElementById('crawl').addEventListener('click', function(){
  ['a','b','c'].forEach(function(p, i){
    setTimeout(function(){
      fetch('/api/crawl/' + p).then(function(r){ return r.text(); }).then(function(t){
        var li = document.createElement('li'); li.textContent = t; document.getElementById('out').appendChild(li);
      });
    }, 700 * (i + 1));
  });
});
</script></body></html>`

// crawlBackend serves slowCrawlPage live, each crawl call after 100 ms, and
// counts the crawl calls it has been asked.
func crawlBackend(t *testing.T) (*httptest.Server, *atomic.Int64) {
	var done atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(slowCrawlPage))
		case strings.HasPrefix(r.URL.Path, "/api/crawl/"):
			done.Add(1)
			time.Sleep(100 * time.Millisecond)
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("page " + strings.TrimPrefix(r.URL.Path, "/api/crawl/")))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &done
}

func slowCrawlScenario(baseURL string) *Scenario {
	data := func(p string) Recording {
		return Recording{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/crawl/" + p}, Status: 200,
			Headers: map[string]string{"Content-Type": "text/plain"}, BodyRef: "r" + p, Hits: 1}
	}
	return &Scenario{
		Name: "slowcrawl", Version: ScenarioVersion, BaseURL: baseURL,
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#crawl", Type: AssertPresent}},
				Expects: []ExpectedRequest{{Method: "GET", Path: "/", Count: 1}}},
			// The last step: the flow ended right after the click.
			{Index: 1, Kind: StepClick, Selector: "#crawl", Expects: []ExpectedRequest{
				{Method: "GET", Path: "/api/crawl/a", Count: 1, AfterMs: 800},
				{Method: "GET", Path: "/api/crawl/b", Count: 1, AfterMs: 1500},
				{Method: "GET", Path: "/api/crawl/c", Count: 1, AfterMs: 2200},
			}},
		},
		Recordings: []Recording{
			{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: "/"}, Status: 200,
				Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "doc", Hits: 1},
			data("a"), data("b"), data("c"),
		},
		Blobs: map[string]string{"doc": slowCrawlPage, "ra": "page a", "rb": "page b", "rc": "page c"},
	}
}

// checkedLive runs the live lane and records, per run, how many crawl calls
// the backend had been asked when the run returned.
type checkedLive struct {
	d      *Driver
	done   *atomic.Int64
	counts []int64
}

func (c *checkedLive) RunSeed(ctx context.Context, sc *Scenario, preset string) (*Report, error) {
	before := c.done.Load()
	rep, err := c.d.RunSeed(ctx, sc, preset)
	c.counts = append(c.counts, c.done.Load()-before)
	return rep, err
}

// compare's live lane waits for a step's expected requests as replay does:
// every live run ends only after the page has made all three delayed calls
// (counted when sent, as replay counts them when it answers), and the lanes
// take comparable time. A live lane that settled 300 ms
// and moved on would end before the first call was made (counts of 0) and
// run some 2 s shorter than replay.
func TestE2E_CompareLiveLaneWaitsForExpectedRequests(t *testing.T) {
	skipWithoutChrome(t)
	srv, done := crawlBackend(t)
	sc := slowCrawlScenario(srv.URL)

	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.FailOnUnused, live.NoSandbox = true, true, true, NoSandboxFromEnv()
	replay := NewDriver("")
	replay.StepErrorsFail, replay.FailOnUnused, replay.NoSandbox = true, true, NoSandboxFromEnv()
	cl := &checkedLive{d: live, done: done}

	c, err := Compare(context.Background(), sc, 3, cl, replay, nil)
	require.NoError(t, err)
	for _, r := range c.Runs {
		t.Logf("%s %d: %d ms passed=%v failures=%v notes=%v", r.Lane, r.Index, r.DurationMs, r.Passed, r.Failures, r.Notes)
		assert.True(t, r.Passed, "%s run %d: %v", r.Lane, r.Index, r.Failures)
	}
	require.Empty(t, c.NoValidComparison)
	assert.Equal(t, []int64{3, 3, 3}, cl.counts, "each live run waited for all three calls")
	// Both lanes wait out the page's 2.1 s of timers; live adds 100 ms per
	// call. Without the live wait, replay ran ~2 s longer than live.
	ratio := float64(c.Replay.MedianMs) / float64(c.Live.MedianMs)
	assert.InDelta(t, 1.0, ratio, 0.35, "replay %d ms against live %d ms", c.Replay.MedianMs, c.Live.MedianMs)
}

// A step whose expected request never comes live is named the same way as
// in replay: a failure under fail_on_unused, else a note.
func TestE2E_LiveLaneNamesTheStepWhoseRequestsNeverCame(t *testing.T) {
	skipWithoutChrome(t)
	srv, _ := crawlBackend(t)
	for _, failOnUnused := range []bool{true, false} {
		sc := slowCrawlScenario(srv.URL)
		sc.Steps[1].Expects = append(sc.Steps[1].Expects, ExpectedRequest{Method: "GET", Path: "/api/crawl/d", Count: 1, AfterMs: 200})
		sc.Recordings = append(sc.Recordings, Recording{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/crawl/d"}, Status: 200, BodyRef: "ra", Hits: 1})
		d := NewDriver("")
		d.Live, d.StepErrorsFail, d.FailOnUnused, d.NoSandbox = true, true, failOnUnused, NoSandboxFromEnv()
		rep, err := d.RunSeed(context.Background(), sc, "")
		require.NoError(t, err)
		seed := rep.Seeds[0]
		where := strings.Join(seed.Notes, "\n")
		if failOnUnused {
			where = strings.Join(seed.Failures, "\n")
			assert.False(t, seed.Passed)
		} else {
			assert.True(t, seed.Passed, "%v", seed.Failures)
		}
		assert.Contains(t, where, "step 1: 1 request(s) the recording saw after this step were not made", "fail_on_unused %v", failOnUnused)
		assert.Contains(t, where, "GET /api/crawl/d")
	}
}
