//go:build chromee2e

package replaytest

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// delayedPage starts three fetches after a click, 400 ms apart, the way a
// crawl loads pages one after another; nothing on the page waits for them.
const delayedPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Crawl</title></head><body>
<button id="crawl">Crawl</button><ul id="out"></ul>
<script>
document.getElementById('crawl').addEventListener('click', function(){
  ['a','b','c'].forEach(function(p, i){
    setTimeout(function(){
      fetch('/api/crawl/' + p).then(function(r){ return r.text(); }).then(function(t){
        var li = document.createElement('li'); li.textContent = t; document.getElementById('out').appendChild(li);
      });
    }, 400 * (i + 1));
  });
});
</script></body></html>`

func delayedScenario() *Scenario {
	data := func(p string) Recording {
		return Recording{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/crawl/" + p}, Status: 200,
			Headers: map[string]string{"Content-Type": "text/plain"}, BodyRef: "r" + p, Hits: 1}
	}
	return &Scenario{
		Name: "crawl", Version: ScenarioVersion, BaseURL: "http://127.0.0.1:9", // nothing listens there
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#crawl", Type: AssertPresent}},
				Expects: []ExpectedRequest{{Method: "GET", Path: "/", Count: 1}}},
			// The last step: the flow ended right after the click.
			{Index: 1, Kind: StepClick, Selector: "#crawl", Expects: []ExpectedRequest{
				{Method: "GET", Path: "/api/crawl/a", Count: 1, AfterMs: 400},
				{Method: "GET", Path: "/api/crawl/b", Count: 1, AfterMs: 800},
				{Method: "GET", Path: "/api/crawl/c", Count: 1, AfterMs: 1200},
			}},
		},
		Recordings: []Recording{
			{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: "/"}, Status: 200,
				Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "doc", Hits: 1},
			data("a"), data("b"), data("c"),
		},
		Blobs: map[string]string{"doc": delayedPage, "ra": "page a", "rb": "page b", "rc": "page c"},
	}
}

// A click whose work arrives later (three delayed fetches) is waited for:
// replay serves all three before the run ends, and no recording is unused.
func TestE2E_ReplayWaitsForRequestsAStepStarted(t *testing.T) {
	skipWithoutChrome(t)
	d := NewDriver("")
	d.StepErrorsFail = true
	d.FailOnUnused = true
	d.NoSandbox = NoSandboxFromEnv()
	start := time.Now()
	rep, err := d.RunSeed(context.Background(), delayedScenario(), "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	seed := rep.Seeds[0]
	t.Logf("passed %v in %s; failures %v; notes %v; unused %v", seed.Passed, time.Since(start), seed.Failures, seed.Notes, seed.Unused)
	assert.True(t, seed.Passed, "%v", seed.Failures)
	assert.Empty(t, seed.Unused, "every delayed request was made and served")
}

// A step whose expected requests never come is named: a failure under
// fail_on_unused, else a note.
func TestE2E_ReplayNamesTheStepWhoseRequestsNeverCame(t *testing.T) {
	skipWithoutChrome(t)
	for _, failOnUnused := range []bool{true, false} {
		sc := delayedScenario()
		sc.Steps[1].Expects = append(sc.Steps[1].Expects, ExpectedRequest{Method: "GET", Path: "/api/crawl/d", Count: 1, AfterMs: 200})
		sc.Recordings = append(sc.Recordings, Recording{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/crawl/d"}, Status: 200, BodyRef: "ra", Hits: 1})
		d := NewDriver("")
		d.StepErrorsFail = true
		d.FailOnUnused = failOnUnused
		d.NoSandbox = NoSandboxFromEnv()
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
