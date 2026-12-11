//go:build chromee2e

package replaytest

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// specPage is a page with speculation rules the way WordPress 6.8+ writes
// them (a document rule, conservative eagerness: prefetch on pointer down)
// plus an immediate prefetch and an immediate prerender, so every kind of
// speculative load starts while replay runs.
func specPage(title, next string) string {
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>` + title + `</title>
<script type="speculationrules">
{"prefetch":[{"source":"document","where":{"and":[{"href_matches":"/*"}]},"eagerness":"conservative"},
             {"source":"list","urls":["/p1","/p2"],"eagerness":"immediate"}],
 "prerender":[{"source":"list","urls":["/p2"],"eagerness":"immediate"}]}
</script></head><body><h1 id="title">` + title + `</h1>` +
		func() string {
			if next == "" {
				return ""
			}
			return `<a id="next" href="` + next + `">next</a>`
		}() + `</body></html>`
}

type specApp struct {
	srv  *httptest.Server
	mu   sync.Mutex
	hits map[string]int
}

func (a *specApp) count() map[string]int {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := map[string]int{}
	for k, v := range a.hits {
		out[k] = v
	}
	return out
}

func startSpecApp(t *testing.T) *specApp {
	t.Helper()
	a := &specApp{hits: map[string]int{}}
	a.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.hits[r.URL.Path]++
		a.mu.Unlock()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		switch r.URL.Path {
		case "/":
			_, _ = w.Write([]byte(specPage("Home live", "/p1")))
		case "/p1":
			_, _ = w.Write([]byte(specPage("One live", "/p2")))
		case "/p2":
			_, _ = w.Write([]byte(specPage("Two live", "")))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(a.srv.Close)
	return a
}

func specScenario(base string) *Scenario {
	doc := func(path, ref string) Recording {
		return Recording{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: path}, Status: 200,
			Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: ref, Hits: 1}
	}
	return &Scenario{
		Name: "spec", Version: ScenarioVersion, BaseURL: base,
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#title", Type: AssertText, Expect: "Home rec"}}},
			{Index: 1, Kind: StepClick, Selector: "#next", Navigation: &StepNavigation{Kind: NavDocument, Path: "/p1"},
				Assertions: []Assertion{{Selector: "#title", Type: AssertText, Expect: "One rec"}}},
			{Index: 2, Kind: StepClick, Selector: "#next", Navigation: &StepNavigation{Kind: NavDocument, Path: "/p2"},
				Assertions: []Assertion{{Selector: "#title", Type: AssertText, Expect: "Two rec"}}},
		},
		Recordings: []Recording{doc("/", "d0"), doc("/p1", "d1"), doc("/p2", "d2")},
		Blobs: map[string]string{
			"d0": specPage("Home rec", "/p1"), "d1": specPage("One rec", "/p2"), "d2": specPage("Two rec", ""),
		},
	}
}

func runSpecReplay(t *testing.T) (*specApp, SeedResult) {
	t.Helper()
	app := startSpecApp(t)
	d := NewDriver("")
	d.StepErrorsFail = true
	d.NoSandbox = NoSandboxFromEnv()
	rep, err := d.RunSeed(context.Background(), specScenario(app.srv.URL), "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	seed := rep.Seeds[0]
	t.Logf("passed %v; failures %v; notes %v; unused %v; server hits %v", seed.Passed, seed.Failures, seed.Notes, seed.Unused, app.count())
	return app, seed
}

// With the backend up, a page carrying speculation rules replays from its
// recordings: the live server gets no request at all, and no recording is
// left unused.
func TestE2E_ReplaySpeculationRulesNeverReachTheServer(t *testing.T) {
	skipWithoutChrome(t)
	app, seed := runSpecReplay(t)
	hits := app.count()
	// Chrome asks for /favicon.ico itself; a static asset is fetched live by
	// design (replay serves only documents and data from the recording).
	delete(hits, "/favicon.ico")
	assert.Empty(t, hits, "the live server is never asked for a recorded page")
	assert.Empty(t, seed.Unused, "every recording is used")
	assert.True(t, seed.Passed, "%v", seed.Failures)
}

// Were preloading on, the speculative loads would reach the live server
// outside replay's interception: the run fails and names them, rather than
// passing on pages it never served.
func TestE2E_ReplayFailsASpeculativeLoadThatEscaped(t *testing.T) {
	skipWithoutChrome(t)
	old := replayPreferences
	replayPreferences = `{}`
	t.Cleanup(func() { replayPreferences = old })
	app, seed := runSpecReplay(t)
	hits := app.count()
	require.Positive(t, hits["/p1"]+hits["/p2"], "with preloading on the server is reached (the case this guards)")
	assert.False(t, seed.Passed)
	assert.Contains(t, strings.Join(seed.Failures, "\n"), "reached the network outside replay")
}
