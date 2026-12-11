//go:build chromee2e

package replaytest

// A step whose checks fail ends the run: the next action is never left to
// wait out the browser's 30s action timeout, and a fuzz preset that breaks
// the page is a failed seed, not a replay error.
//
// Mutation-verified (2026-12-09): restoring the pre-fix driver.go fails
// failed_check_ends_live_run and fuzz_preset_is_a_failed_seed; dropping only
// the end-of-run on failed checks fails both on the "not run" note; dropping
// only the bounded element wait fails action_waits_at_most_assert_wait on
// its time ceiling.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const failFastPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Items</title></head>
<body><ul id="items"></ul><p id="detail"></p>
<script>
fetch('/api/items').then(function(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
  .then(function(items){ items.forEach(function(it){
    var b=document.createElement('button'); b.id='item-'+it.id; b.textContent=it.name;
    b.addEventListener('click', function(){
      fetch('/api/items/'+it.id).then(function(r){ return r.json(); })
        .then(function(d){ document.getElementById('detail').textContent=d.name; });
    });
    document.getElementById('items').appendChild(b);
  }); })
  .catch(function(e){ document.getElementById('detail').textContent='Failed: '+e.message; });
</script></body></html>`

func startFailFastApp(t *testing.T, down *atomic.Bool) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, failFastPage)
		case down.Load():
			w.WriteHeader(http.StatusServiceUnavailable)
		case r.URL.Path == "/api/items":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `[{"id":1,"name":"lamp"}]`)
		case strings.HasPrefix(r.URL.Path, "/api/items/"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"name":"lamp"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func failFastScenario(baseURL string) *Scenario {
	return &Scenario{
		Name: "items", Version: 1, BaseURL: baseURL,
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#item-1", Type: AssertPresent}}},
			{Index: 1, Kind: StepClick, Selector: "#item-1"},
		},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/api/items"}, Status: 200, Headers: map[string]string{"Content-Type": "application/json"}, BodyRef: "b0", Hits: 1},
			{Match: MatchKey{Method: "GET", Path: "/api/items/:id"}, Status: 200, Headers: map[string]string{"Content-Type": "application/json"}, BodyRef: "b1", Hits: 1},
		},
		Blobs: map[string]string{"b0": `[{"id":1,"name":"lamp"}]`, "b1": `{"name":"lamp"}`},
	}
}

// failFastCeiling is a generous liveness bound: the fixed driver needs about
// AssertWait (2s here) plus a browser start; the old one waited 30s more.
const failFastCeiling = 15 * time.Second

func TestE2E_Driver_FailedCheckEndsRunFast(t *testing.T) {
	skipWithoutChrome(t)
	var down atomic.Bool
	base := startFailFastApp(t, &down)

	t.Run("baseline_replay_passes", func(t *testing.T) {
		d := NewDriver("")
		d.NoSandbox = NoSandboxFromEnv()
		d.AssertWait = 2 * time.Second
		rep, err := d.RunSeed(context.Background(), failFastScenario(base), "")
		require.NoError(t, err)
		require.Len(t, rep.Seeds, 1)
		assert.True(t, rep.Seeds[0].Passed, "%+v %+v", rep.Seeds, rep.Crashes)
	})

	t.Run("fuzz_preset_is_a_failed_seed", func(t *testing.T) {
		d := NewDriver("")
		d.NoSandbox = NoSandboxFromEnv()
		d.AssertWait = 2 * time.Second
		start := time.Now()
		rep, err := d.RunSeed(context.Background(), failFastScenario(base), "empty_array")
		took := time.Since(start)
		require.NoError(t, err, "a preset that empties the list is a finding, not a replay error")
		require.Len(t, rep.Seeds, 1)
		assert.False(t, rep.Seeds[0].Passed)
		assert.Contains(t, strings.Join(rep.Seeds[0].Failures, "\n"), "assert present #item-1: element missing")
		assert.Contains(t, strings.Join(rep.Seeds[0].Failures, "\n"), "1 remaining step(s) not run")
		assert.Less(t, took, failFastCeiling, "failures: %v", rep.Seeds[0].Failures)
	})

	t.Run("failed_check_ends_live_run", func(t *testing.T) {
		down.Store(true)
		defer down.Store(false)
		d := NewDriver("")
		d.NoSandbox = NoSandboxFromEnv()
		d.Live, d.StepErrorsFail = true, true
		d.AssertWait = 2 * time.Second
		start := time.Now()
		rep, err := d.RunSeed(context.Background(), failFastScenario(base), "")
		took := time.Since(start)
		require.NoError(t, err)
		require.Len(t, rep.Seeds, 1)
		assert.False(t, rep.Seeds[0].Passed)
		got := strings.Join(rep.Seeds[0].Failures, "\n")
		assert.Contains(t, got, "1 remaining step(s) not run")
		assert.NotContains(t, got, "click #item-1", "the click after a failed check is never attempted")
		assert.Less(t, took, failFastCeiling, "failures: %v", rep.Seeds[0].Failures)
	})

	t.Run("action_waits_at_most_assert_wait", func(t *testing.T) {
		// A hand-written step with no checks before it: the click's element
		// never appears.
		sc := failFastScenario(base)
		sc.Steps[0].Assertions = nil
		sc.Steps[1].Selector = "#missing"
		d := NewDriver("")
		d.NoSandbox = NoSandboxFromEnv()
		d.StepErrorsFail = true
		d.AssertWait = 2 * time.Second
		start := time.Now()
		rep, err := d.RunSeed(context.Background(), sc, "")
		took := time.Since(start)
		require.NoError(t, err)
		require.Len(t, rep.Seeds, 1)
		assert.False(t, rep.Seeds[0].Passed)
		assert.Contains(t, strings.Join(rep.Seeds[0].Failures, "\n"), "click #missing")
		assert.Less(t, took, failFastCeiling, "failures: %v", rep.Seeds[0].Failures)
	})
}
