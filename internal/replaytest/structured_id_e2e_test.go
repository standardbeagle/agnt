//go:build chromee2e

package replaytest

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// idRoutePage routes on the client the way an app router does: a link
// carries the item's id in its query, and the page's inline route data names
// the route that id leads to. A click pushes that route and loads the item.
// Beside it, a pairing link carries a long random token under an innocuous
// name.
func idRoutePage(id, tok string) string {
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Items</title></head><body>
<a id="open" href="/items?item=` + id + `">open</a>
<a id="pair" href="/pair?device=` + tok + `">pair</a>
<h1 id="title">list</h1>
<script>
var route = {"href":"/items/` + id + `","item":"` + id + `"};
document.getElementById('open').addEventListener('click', function(e){
  e.preventDefault();
  history.pushState(null, '', route.href);
  fetch('/api/items/' + route.item).then(function(r){ return r.json(); }).then(function(it){
    document.getElementById('title').textContent = 'item ' + it.name;
  });
});
</script></body></html>`
}

// A UUID in a link and in the page's route data survives redaction, so the
// replayed click routes to the item's path and loads it; the token beside it
// is gone.
func TestE2E_ReplayRoutesByAnIDInALink(t *testing.T) {
	skipWithoutChrome(t)
	const id = "8f14e45f-ceea-467a-9575-1b2c3d4e5f60"
	tok := strings.Repeat("Xk9Qz2Lm7Rv4Tb8N_w-3", 8)[:150]
	sc := &Scenario{
		Name: "idroute", Version: ScenarioVersion, BaseURL: "http://127.0.0.1:9", // nothing listens there
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#open", Type: AssertPresent}}},
			{Index: 1, Kind: StepClick, Selector: "#open",
				Navigation: &StepNavigation{Kind: NavSameDocument, Path: "/items/" + id},
				Assertions: []Assertion{{Selector: "#title", Type: AssertText, Expect: "item first"}}},
		},
		Recordings: []Recording{
			{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: "/"}, Status: 200,
				Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "doc", Hits: 1},
			{Kind: KindData, Match: MatchKey{Method: "GET", Path: TemplatePath("/api/items/" + id)}, Status: 200,
				Headers: map[string]string{"Content-Type": "application/json"}, BodyRef: "item", Hits: 1},
		},
		Blobs: map[string]string{"doc": idRoutePage(id, tok), "item": `{"id":"` + id + `","name":"first"}`},
	}
	stats := Redact(sc, RedactRules{})
	// Checked, not required: the replay below is the point, and runs either way.
	assert.Equal(t, 3, strings.Count(sc.Blobs["doc"], id), "the id is in clear: %v", stats)
	assert.NotContains(t, sc.Blobs["doc"], tok[:40], "the token is redacted")
	assert.Equal(t, 1, stats[RedactURLToken], "%v", stats)

	d := NewDriver("")
	d.StepErrorsFail = true
	d.FailOnUnused = true
	d.NoSandbox = NoSandboxFromEnv()
	rep, err := d.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	assert.True(t, rep.Seeds[0].Passed, "the click routes to the item: %v", rep.Seeds[0].Failures)
}
