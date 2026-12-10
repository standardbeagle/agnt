package replaytest

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

func TestSummarizeOddEvenAndFlake(t *testing.T) {
	odd := Summarize([]RunTiming{{DurationMs: 30, Passed: true}, {DurationMs: 10, Passed: false}, {DurationMs: 20, Passed: true}})
	assert.Equal(t, LaneSummary{Runs: 3, Passes: 2, Failures: 1, MedianMs: 20, MeanMs: 20, TotalMs: 60, MinMs: 10, MaxMs: 30, FlakeRate: 1.0 / 3, FlakeMeasured: true}, odd)

	even := Summarize([]RunTiming{{DurationMs: 40, Passed: true}, {DurationMs: 10, Passed: true}, {DurationMs: 20, Passed: true}, {DurationMs: 30, Passed: true}})
	assert.Equal(t, int64(25), even.MedianMs)
	assert.Equal(t, 0.0, even.FlakeRate)

	one := Summarize([]RunTiming{{DurationMs: 5, Passed: false}})
	assert.False(t, one.FlakeMeasured, "one run gives no flake rate")
	assert.Equal(t, LaneSummary{}, Summarize(nil))
}

func TestEstimateGridArithmetic(t *testing.T) {
	// Three 60s runs and one that hit a 180s timeout: 6 min over 4 runs is
	// 1.5 min a run. The median (60s) would have priced the lane at 1 min.
	live := LaneSummary{Runs: 4, Failures: 1, MedianMs: 60_000, TotalMs: 360_000, FlakeRate: 0.25}
	replay := LaneSummary{Runs: 4, MedianMs: 15_000, TotalMs: 60_000}
	in := GridInputs{PricePerParallelMonth: 99, PriceSource: "src", RunsPerMonth: 400, MinutesPerParallelMonth: 250}
	g := EstimateGrid(live, replay, in)
	assert.InDelta(t, 1.5, g.LiveMinutesPerRun, 1e-9, "per-run minutes come from the total, failures included")
	assert.Equal(t, int64(360_000), g.LiveTotalMs)
	assert.Equal(t, 4, g.LiveRuns)
	// 1.5 min × 400 × 1.25 = 750 grid minutes → ceil(750/250) = 3 parallels.
	assert.True(t, g.Estimate)
	assert.InDelta(t, 750, g.GridMinutesPerMonth, 1e-9)
	assert.Equal(t, 3, g.ParallelsNeeded)
	assert.InDelta(t, 297, g.EstimatedMonthlyCostUSD, 1e-9)
	// (1.5 × 1.25 − 0.25 × 1) × 400 = 650 CI minutes saved.
	assert.InDelta(t, 650, g.CIMinutesSavedPerMonth, 1e-9)
	assert.Equal(t, in, g.Inputs, "inputs are echoed")
	assert.Equal(t, GridCaveat, g.Caveat)

	// One minute over a parallel's capacity needs a second parallel.
	in.MinutesPerParallelMonth = 749
	assert.Equal(t, 2, EstimateGrid(live, replay, in).ParallelsNeeded)

	assert.Equal(t, 0, EstimateGrid(LaneSummary{}, replay, in).ParallelsNeeded, "no measured minutes, no parallels")
}

func TestGridInputsValidate(t *testing.T) {
	ok := GridInputs{PricePerParallelMonth: 1, PriceSource: "s", RunsPerMonth: 1, MinutesPerParallelMonth: 1}
	require.NoError(t, ok.Validate())
	for name, mut := range map[string]func(*GridInputs){
		"price":   func(g *GridInputs) { g.PricePerParallelMonth = 0 },
		"source":  func(g *GridInputs) { g.PriceSource = "" },
		"runs":    func(g *GridInputs) { g.RunsPerMonth = 0 },
		"minutes": func(g *GridInputs) { g.MinutesPerParallelMonth = -1 },
	} {
		g := ok
		mut(&g)
		assert.Error(t, g.Validate(), name)
	}
}

type laneRunner struct {
	name  string
	order *[]string
	dur   int64
	pass  bool
	err   error
}

func (r *laneRunner) RunSeed(_ context.Context, sc *Scenario, _ string) (*Report, error) {
	*r.order = append(*r.order, r.name)
	if r.err != nil {
		return nil, r.err
	}
	rep := NewReport(sc.Name)
	rep.AddSeedResult(r.name, r.pass, nil)
	rep.Seeds[0].DurationMs = r.dur
	return rep, nil
}

func TestCompareInterleavesReplayFirstAndCountsFailuresAsData(t *testing.T) {
	var order []string
	live := &scriptedLane{order: &order, name: "live", durs: []int64{8000, 8000, 8000}, pass: []bool{false, true, false}}
	replay := &laneRunner{name: "replay", order: &order, dur: 2000, pass: true}
	c, err := Compare(context.Background(), &Scenario{Name: "s"}, 3, live, replay, nil)
	require.NoError(t, err)
	assert.Equal(t, []string{"replay", "live", "replay", "live", "replay", "live"}, order)
	assert.Equal(t, 2, c.Live.Failures, "a failed live run is a measurement")
	assert.Empty(t, c.NoValidComparison)
	assert.InDelta(t, 4.0, c.Speedup, 1e-9)
	assert.InDelta(t, 4.0, c.MeanSpeedup, 1e-9)
	assert.Equal(t, int64(6000), c.SavedMsPerRun)
	assert.Equal(t, int64(18000), c.SavedMsTotal)
	assert.Equal(t, int64(24000), c.Live.TotalMs)
	assert.Equal(t, CompareMethod, c.Method, "the comparison says what it timed")
	assert.Nil(t, c.Grid)
}

// A lane that failed every run measured nothing comparable: a replay that
// fails at its first step is fast for the wrong reason. No speedup, saving or
// grid estimate is reported; the failure counts are.
func TestCompareReportsNoValidComparisonWhenALaneAlwaysFails(t *testing.T) {
	grid := &GridInputs{PricePerParallelMonth: 99, PriceSource: "x", RunsPerMonth: 100, MinutesPerParallelMonth: 4800}
	for name, lanes := range map[string][2]bool{"replay always fails": {true, false}, "live always fails": {false, true}, "both": {false, false}} {
		var order []string
		live := &laneRunner{name: "live", order: &order, dur: 8000, pass: lanes[0]}
		replay := &laneRunner{name: "replay", order: &order, dur: 200, pass: lanes[1]}
		c, err := Compare(context.Background(), &Scenario{Name: "s"}, 3, live, replay, grid)
		require.NoError(t, err, name)
		assert.Contains(t, c.NoValidComparison, "no valid comparison", name)
		assert.Contains(t, c.NoValidComparison, fmt.Sprintf("live %d/3 failed, replay %d/3 failed", c.Live.Failures, c.Replay.Failures), name)
		assert.Zero(t, c.Speedup, name)
		assert.Zero(t, c.MeanSpeedup, name)
		assert.Zero(t, c.SavedMsPerRun, name)
		assert.Zero(t, c.SavedMsTotal, name)
		assert.Nil(t, c.Grid, name)
	}
}

func TestCompareAbortsWhenARunnerErrors(t *testing.T) {
	var order []string
	live := &laneRunner{name: "live", order: &order, err: errors.New("chrome would not start")}
	replay := &laneRunner{name: "replay", order: &order, dur: 1, pass: true}
	_, err := Compare(context.Background(), &Scenario{Name: "s"}, 3, live, replay, nil)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "live run 1: chrome would not start")
}

func TestCompareBoundsRuns(t *testing.T) {
	for _, runs := range []int{-1, 1, 2, MaxCompareRuns + 1} {
		_, err := Compare(context.Background(), &Scenario{Name: "s"}, runs, nil, nil, nil)
		require.Error(t, err, "runs=%d", runs)
		assert.Contains(t, err.Error(), "runs must be between 3 and 20 per lane")
	}
}

// A median hides a lane whose failures are long; the mean and total do not.
func TestCompareMeanCarriesLongFailures(t *testing.T) {
	var order []string
	live := &scriptedLane{order: &order, name: "live", durs: []int64{2000, 36000, 2100}, pass: []bool{true, false, true}}
	replay := &scriptedLane{order: &order, name: "replay", durs: []int64{1900, 2000, 2000}, pass: []bool{true, true, true}}
	c, err := Compare(context.Background(), &Scenario{Name: "s"}, 3, live, replay, nil)
	require.NoError(t, err)
	assert.Equal(t, int64(2100), c.Live.MedianMs)
	assert.Equal(t, int64(40100), c.Live.TotalMs)
	assert.Equal(t, int64(13366), c.Live.MeanMs)
	assert.InDelta(t, 1.05, c.Speedup, 0.01, "by median the lanes look alike")
	assert.InDelta(t, 6.79, c.MeanSpeedup, 0.01, "by mean the failure shows")
}

type scriptedLane struct {
	order *[]string
	name  string
	durs  []int64
	pass  []bool
	n     int
}

func (r *scriptedLane) RunSeed(_ context.Context, sc *Scenario, _ string) (*Report, error) {
	*r.order = append(*r.order, r.name)
	i := r.n
	r.n++
	rep := NewReport(sc.Name)
	rep.AddSeedResult(r.name, r.pass[i], nil)
	rep.Seeds[0].DurationMs = r.durs[i]
	return rep, nil
}

func TestAssembleScenarioRecordsCrossOriginCaptures(t *testing.T) {
	entries := []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/items", StatusCode: 200, ResponseBody: `[1]`}},
		{Type: proxy.LogTypeReplayCapture, ReplayCapture: &proxy.ReplayCaptureEntry{Method: "get", URL: "https://API.Rates.test/v1/items?base=usd", Status: 200, ContentType: "application/json", Body: `{"eur":0.9}`, RequestBodySig: ""}},
		// The app's own backend reached by absolute URL: same-origin at replay.
		{Type: proxy.LogTypeReplayCapture, ReplayCapture: &proxy.ReplayCaptureEntry{Method: "GET", URL: "http://localhost:3000/api/me", Status: 200, Body: `{}`}},
		// A tunnel visitor's frame never becomes a fixture.
		{Type: proxy.LogTypeReplayCapture, Untrusted: true, ReplayCapture: &proxy.ReplayCaptureEntry{Method: "GET", URL: "https://evil.test/x", Status: 200, Body: `planted`}},
		{Type: proxy.LogTypeReplayCapture, ReplayCapture: &proxy.ReplayCaptureEntry{Method: "POST", URL: "https://pay.test/charge", Status: 201, Body: `{"id":1}`, Truncated: true, RequestBodySig: "abcd"}},
	}
	sc := AssembleScenario("x", "http://localhost:3000", entries)
	require.Len(t, sc.Recordings, 4)
	byKey := map[string]Recording{}
	for _, r := range sc.Recordings {
		byKey[recKey(r)] = r
	}
	ext, ok := byKey["GET https://api.rates.test/v1/items ?base"]
	require.True(t, ok, "keys: %v", keysOf(byKey))
	assert.Equal(t, `{"eur":0.9}`, sc.Blobs[ext.BodyRef])
	assert.Equal(t, map[string]string{"Content-Type": "application/json"}, ext.Headers)
	_, ok = byKey["GET /api/me"]
	assert.True(t, ok, "the app's own origin is keyed by path: %v", keysOf(byKey))
	pay := byKey["POST https://pay.test/charge #abcd"]
	assert.True(t, pay.Truncated)
	for k := range byKey {
		assert.NotContains(t, k, "evil.test")
	}
	st := sc.Stats()
	assert.Equal(t, 2, st.SameOrigin)
	assert.Equal(t, 2, st.External)
	assert.Equal(t, []string{"POST https://pay.test/charge #abcd"}, st.Truncated)
}

func TestAssembleScenarioStripsTruncationMarker(t *testing.T) {
	sc := AssembleScenario("x", "http://localhost:3000", []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/big", StatusCode: 200, ResponseBody: `[1,2` + proxy.TruncatedBodySuffix, ResponseBodyIncomplete: true}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/small", StatusCode: 200, ResponseBody: `ok... [truncated]`}},
	})
	require.Len(t, sc.Recordings, 2)
	assert.Equal(t, `[1,2`, sc.Blobs[sc.Recordings[0].BodyRef])
	assert.True(t, sc.Recordings[0].Truncated)
	assert.Equal(t, `ok... [truncated]`, sc.Blobs[sc.Recordings[1].BodyRef], "a complete body that happens to end in the marker is kept whole")
	assert.False(t, sc.Recordings[1].Truncated)
}

func TestRecKeyIncludesOrigin(t *testing.T) {
	own := Recording{Match: MatchKey{Method: "get", Path: "/items"}}
	ext := Recording{Match: MatchKey{Method: "get", Path: "/items", Origin: "https://api.test"}}
	assert.Equal(t, "GET /items", recKey(own))
	assert.Equal(t, "GET https://api.test/items", recKey(ext))
}

// TestWorkerKeysCrossOriginByOriginSourceGuard is the always-on guard for the
// origin-aware worker; behaviour is proven under node by
// TestWorkerMatchesCrossOriginOnlyToItsOrigin.
func TestWorkerKeysCrossOriginByOriginSourceGuard(t *testing.T) {
	assert.Contains(t, workerJS, "var key=method.toUpperCase()+' '+origin+path;")
	assert.Contains(t, workerJS, "(r.match.origin||'')+templatePath(r.match.path)")
	assert.Contains(t, bundleTemplate, "pageOrigin:(typeof location !== 'undefined' ? location.origin : '')")
}

func TestWorkerMatchesCrossOriginOnlyToItsOrigin(t *testing.T) {
	if os.Getenv("AGNT_JS_RUNTIME_TESTS") != "1" {
		t.Skip("SKIPPED: set AGNT_JS_RUNTIME_TESTS=1 to run the worker under node (source guard TestWorkerKeysCrossOriginByOriginSourceGuard still ran)")
	}
	const driver = `
var replies = [];
var self = { postMessage: function(m){ replies.push(m); } };
` + "%s" + `
self.onmessage({data:{type:'init', payload:{activePreset:'', blobs:{own:'own', ext:'ext'},
  recordings:[
    {match:{method:'GET', path:'/items', query_keys:[]}, status:200, body_ref:'own', hits:9},
    {match:{method:'GET', path:'/items', query_keys:[], origin:'https://api.rates.test'}, status:200, body_ref:'ext', hits:9}
  ]}}});
var page = 'http://localhost:3000';
[['/items', page], ['http://localhost:3000/items', page], ['https://api.rates.test/items', page],
 ['https://API.rates.test/items', page], ['//api.rates.test/items', 'https://localhost:3000'],
 ['https://other.test/items', page], ['https://api.rates.test/items', '']].forEach(function(c, i){
  self.onmessage({data:{type:'match', id:i, method:'GET', url:c[0], pageOrigin:c[1]}});
});
process.stdout.write(replies.map(function(r){ return r.miss ? 'miss' : r.body; }).join(','));
`
	script := filepath.Join(t.TempDir(), "worker.js")
	require.NoError(t, os.WriteFile(script, []byte(strings.Replace(driver, "%s", workerJS, 1)), 0o644))
	cmd := exec.Command("node", script)
	cmd.Dir = t.TempDir()
	out, err := cmd.CombinedOutput()
	require.NoError(t, err, string(out))
	// own path, own absolute, third party, third party (host case), protocol-
	// relative third party, an unrecorded origin, and an older shim (no
	// pageOrigin: path-keyed).
	assert.Equal(t, "own,own,ext,ext,ext,miss,own", string(out))
}

func keysOf(m map[string]Recording) []string {
	var ks []string
	for k := range m {
		ks = append(ks, k)
	}
	return ks
}
