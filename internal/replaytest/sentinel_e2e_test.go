//go:build chromee2e

package replaytest

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// sentinelPage hydrates from inline data the way a Next.js page does from its
// flight data: the server-rendered markup and the inline data both carry
// "$undefined" for an absent nonce, and the client checks they agree before it
// takes over. A mangled sentinel throws, as React's #418 does. The session
// call returns a real nonce, which redaction must still remove.
const sentinelPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Hydrate</title></head><body>
<div id="root" data-nonce="$undefined" data-cross="$undefined">server markup</div>
<p id="state">waiting</p>
<script>
var flight = [{"nonce":"$undefined","crossOrigin":"$undefined"},{"nonce":"$undefined","async":"$undefined"}];
var root = document.getElementById('root');
flight.forEach(function(c){
  if (c.nonce !== root.getAttribute('data-nonce')) { throw new Error('hydration mismatch: nonce ' + c.nonce); }
});
if (root.getAttribute('data-cross') !== '$undefined') { throw new Error('hydration mismatch: crossOrigin'); }
fetch('/api/session').then(function(r){ return r.json(); }).then(function(s){
  document.getElementById('state').textContent = 'hydrated ' + (s.nonce ? 'with nonce' : 'without nonce');
});
</script></body></html>`

// A page whose inline data carries "$undefined" sentinels replays after
// redaction: the sentinels are untouched, so hydration matches, and the real
// nonce of the same scenario is gone.
func TestE2E_ReplayKeepsFrameworkSentinels(t *testing.T) {
	skipWithoutChrome(t)
	const realNonce = "k3Vq9TzX0pLm"
	sc := &Scenario{
		Name: "sentinel", Version: ScenarioVersion, BaseURL: "http://127.0.0.1:9", // nothing listens there
		Steps: []Step{{Index: 0, Kind: StepNavigate, Selector: "/",
			Assertions: []Assertion{{Selector: "#state", Type: AssertText, Expect: "hydrated with nonce"}}}},
		Recordings: []Recording{
			{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: "/"}, Status: 200,
				Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "doc", Hits: 1},
			{Kind: KindData, Match: MatchKey{Method: "GET", Path: "/api/session"}, Status: 200,
				Headers: map[string]string{"Content-Type": "application/json"}, BodyRef: "session", Hits: 1},
		},
		Blobs: map[string]string{"doc": sentinelPage, "session": `{"nonce":"` + realNonce + `"}`},
	}
	Redact(sc, RedactRules{})
	require.Equal(t, strings.Count(sentinelPage, "$undefined"), strings.Count(sc.Blobs["doc"], "$undefined"))
	require.NotContains(t, sc.Blobs["session"], realNonce)

	d := NewDriver("")
	d.StepErrorsFail = true
	d.NoSandbox = NoSandboxFromEnv()
	rep, err := d.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	assert.True(t, rep.Seeds[0].Passed, "replay hydrates: %v", rep.Seeds[0].Failures)
}
