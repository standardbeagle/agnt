//go:build chromee2e && replaybench

package replaytest

// Microservice-shaped benchmark: live vs replay against a SIMULATED topology.
//
// The page fans out to MB_SERVICES stub services, each on its own origin, in
// chained waves per step. Every call draws a latency (lognormal fitted to
// p50/p95, plus an occasional tail) and may fail (an immediate 503, or a
// gateway timeout: a 504 after MB_TIMEOUT_MS). A clean run is recorded
// through the real agnt proxy with cross-origin capture on, then Compare runs
// the scenario live and from the recording, interleaved.
//
// It is a benchmark, not a gate: it asserts only that replay passes every
// run. It is never part of `make test-chrome-e2e` (it needs the replaybench
// tag too). Run it on an unloaded machine:
//
//	go test -tags 'chromee2e replaybench' -run TestBench_Microservices -count=1 -v ./internal/replaytest/
//
// Parameters (environment, defaults in parentheses):
//
//	MB_LANE ("")              a label for the result
//	MB_SERVICES (23)          distinct service origins
//	MB_WAVES ("1,8,7;1,7,7;1,4,5,4,2")  per step (;) the sizes of its sequential waves (,);
//	                          calls in a wave run in parallel, each wave waits for the last.
//	                          Call k goes to service k mod MB_SERVICES.
//	MB_P50_MS (10)            per-call latency median (lognormal)
//	MB_P99_MS (225)           per-call p99; the lognormal is fitted to p50 and p99.
//	                          Set it to 0 to fit p50 and MB_P95_MS instead.
//	MB_TAIL_P (0.001), MB_TAIL_MS (1000)  chance of a tail call, and its latency
//	MB_FAIL_P (0.01)          per-call failure chance (5xx or gateway timeout)
//	MB_DEGRADED_SVC (-1), MB_DEGRADED_P (0.2)  one service that fails this share of its calls
//	MB_TIMEOUT_FRAC (0.5)     share of failures that are gateway timeouts
//	MB_TIMEOUT_MS (3000)      how long a gateway timeout takes to answer 504
//	MB_ASSERT_WAIT_MS (5000)  the driver's per-step check bound
//	MB_RUNS (10)              runs per lane (at least 3; above 20 it runs in
//	                          interleaved batches of at most 20)
//	MB_SEED (1)               random seed
//	MB_OUT                    file to write the result JSON to

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	cdp "github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/proxy"
)

type benchParams struct {
	Lane         string    `json:"lane"`
	Services     int       `json:"services"`
	Waves        [][]int   `json:"waves"`
	Calls        int       `json:"calls_per_run"`
	P50Ms        float64   `json:"p50_ms"`
	P95Ms        float64   `json:"p95_ms"`
	P99Ms        float64   `json:"p99_ms"`
	DegradedSvc  int       `json:"degraded_service"`
	DegradedP    float64   `json:"degraded_fail_p"`
	TailP        float64   `json:"tail_p"`
	TailMs       float64   `json:"tail_ms"`
	FailP        float64   `json:"fail_p"`
	TimeoutFrac  float64   `json:"timeout_frac"`
	TimeoutMs    float64   `json:"timeout_ms"`
	AssertWaitMs float64   `json:"assert_wait_ms"`
	Runs         int       `json:"runs_per_lane"`
	Seed         int64     `json:"seed"`
	PAnyFailure  float64   `json:"p_any_backend_failure_per_run"`
	PAnyTail     float64   `json:"p_any_tail_call_per_run"`
	CallsPerStep []int     `json:"calls_per_step"`
	DepthPerStep []int     `json:"waves_per_step"`
	Notes        []string  `json:"notes"`
	_            [0]func() // not comparable
}

func envF(name string, def float64) float64 {
	if v := os.Getenv(name); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err == nil {
			return f
		}
	}
	return def
}

func parseWaves(t *testing.T, s string) [][]int {
	var out [][]int
	for _, step := range strings.Split(s, ";") {
		var ws []int
		for _, w := range strings.Split(step, ",") {
			n, err := strconv.Atoi(strings.TrimSpace(w))
			require.NoError(t, err, "MB_WAVES %q", s)
			require.Positive(t, n, "MB_WAVES %q", s)
			ws = append(ws, n)
		}
		out = append(out, ws)
	}
	require.NotEmpty(t, out)
	return out
}

func loadBenchParams(t *testing.T) benchParams {
	waves := os.Getenv("MB_WAVES")
	if waves == "" {
		waves = "1,8,7;1,7,7;1,4,5,4,2"
	}
	p := benchParams{
		Lane:         os.Getenv("MB_LANE"),
		Services:     int(envF("MB_SERVICES", 23)),
		Waves:        parseWaves(t, waves),
		P50Ms:        envF("MB_P50_MS", 10),
		P95Ms:        envF("MB_P95_MS", 0),
		P99Ms:        envF("MB_P99_MS", 225),
		TailP:        envF("MB_TAIL_P", 0.001),
		TailMs:       envF("MB_TAIL_MS", 1000),
		FailP:        envF("MB_FAIL_P", 0.01),
		DegradedSvc:  int(envF("MB_DEGRADED_SVC", -1)),
		DegradedP:    envF("MB_DEGRADED_P", 0.2),
		TimeoutFrac:  envF("MB_TIMEOUT_FRAC", 0.5),
		TimeoutMs:    envF("MB_TIMEOUT_MS", 3000),
		AssertWaitMs: envF("MB_ASSERT_WAIT_MS", float64(DefaultAssertWait/time.Millisecond)),
		Runs:         int(envF("MB_RUNS", 10)),
		Seed:         int64(envF("MB_SEED", 1)),
	}
	require.Positive(t, p.Services)
	for _, step := range p.Waves {
		n := 0
		for _, w := range step {
			n += w
		}
		p.CallsPerStep = append(p.CallsPerStep, n)
		p.DepthPerStep = append(p.DepthPerStep, len(step))
		p.Calls += n
	}
	pass := 1.0
	for c := 0; c < p.Calls; c++ {
		pass *= 1 - p.callFailP(c%p.Services)
	}
	p.PAnyFailure = 1 - pass
	p.PAnyTail = 1 - math.Pow(1-p.TailP, float64(p.Calls))
	p.Notes = []string{
		"Simulated topology: stub services on loopback, one origin each; no real service, database or network hop.",
		"A failed call fails its run: the page stops and shows the error, as a front end with no retry would.",
		"p_any_backend_failure_per_run = 1 - product over the run's calls of (1 - that call's fail_p), assuming independent calls; a tail call fails a run only when it pushes a step past assert_wait_ms.",
		"Backend start-up time is not measured: the stubs are already running.",
	}
	return p
}

// callFailP is the failure chance of one call to service svc.
func (p benchParams) callFailP(svc int) float64 {
	if svc == p.DegradedSvc {
		return p.DegradedP
	}
	return p.FailP
}

// latencySampler draws per-call latencies: lognormal through p50 and p95,
// replaced by the tail latency with probability TailP.
type latencySampler struct {
	mu    sync.Mutex
	rng   *rand.Rand
	p     benchParams
	sigma float64
}

func newLatencySampler(p benchParams) *latencySampler {
	sigma := 0.0
	switch {
	case p.P99Ms > p.P50Ms && p.P50Ms > 0:
		sigma = math.Log(p.P99Ms/p.P50Ms) / 2.3263479
	case p.P95Ms > p.P50Ms && p.P50Ms > 0:
		sigma = math.Log(p.P95Ms/p.P50Ms) / 1.6448536
	}
	return &latencySampler{rng: rand.New(rand.NewSource(p.Seed)), p: p, sigma: sigma}
}

// draw returns the call's latency, whether it was a tail call, and whether
// it fails (and how), for a call whose failure chance is failP.
func (s *latencySampler) draw(failP float64) (lat time.Duration, tail, fail, timeout bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ms := s.p.P50Ms * math.Exp(s.sigma*s.rng.NormFloat64())
	if s.rng.Float64() < s.p.TailP {
		ms, tail = s.p.TailMs, true
	}
	if s.rng.Float64() < failP {
		fail = true
		timeout = s.rng.Float64() < s.p.TimeoutFrac
		if timeout {
			ms = s.p.TimeoutMs
		}
	}
	return time.Duration(ms * float64(time.Millisecond)), tail, fail, timeout
}

const benchPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Fan-out</title></head>
<body><h1>Orders console</h1><div id="out"></div><p id="status"></p>
<script>
var CFG = %s;
function call(url, i, method){
  var init = method === 'POST' ? {method:'POST', headers:{'Content-Type':'text/plain'}, body:'{"op":"write","i":'+i+'}'} : undefined;
  return fetch(url + '/v1/call?i=' + i, init).then(function(r){ if(!r.ok) throw new Error(url.split(':').pop()+' HTTP '+r.status); return r.json(); });
}
function runStep(s){
  var waves = CFG.steps[s], k = CFG.offsets[s], chain = Promise.resolve([]);
  waves.forEach(function(n, w){
    chain = chain.then(function(acc){
      var ps = [];
      for (var j = 0; j < n; j++) {
        var c = k++;
        ps.push(call(CFG.urls[c %% CFG.urls.length], c, (s > 0 && w === 0) ? 'POST' : 'GET'));
      }
      return Promise.all(ps).then(function(rs){ return acc.concat(rs); });
    });
  });
  return chain.then(function(rs){
    var p = document.createElement('p'); p.className = 'step';
    p.textContent = 'step ' + s + ': ' + rs.map(function(r){ return r.svc; }).join(',');
    document.getElementById('out').appendChild(p);
    if (s + 1 < CFG.steps.length) {
      var b = document.createElement('button'); b.id = 'step-' + (s + 1); b.textContent = 'Next ' + (s + 1);
      b.addEventListener('click', function(){ b.disabled = true; runStep(s + 1); });
      document.getElementById('out').appendChild(b);
    } else {
      var d = document.createElement('p'); d.id = 'done'; d.textContent = 'All steps done';
      document.getElementById('out').appendChild(d);
    }
  }).catch(function(e){ document.getElementById('status').textContent = 'Failed: ' + e.message; });
}
runStep(0);
</script></body></html>`

type benchApp struct {
	front    *httptest.Server
	services []*httptest.Server
	failing  atomic.Bool
	calls    atomic.Int64
	failed   atomic.Int64
	tails    atomic.Int64
}

func startBenchApp(t *testing.T, p benchParams) *benchApp {
	a := &benchApp{}
	sampler := newLatencySampler(p)
	for i := 0; i < p.Services; i++ {
		name := fmt.Sprintf("svc%02d", i)
		failP := p.callFailP(i)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Content-Type", "application/json")
			lat, tail, fail, timeout := sampler.draw(failP)
			if !a.failing.Load() {
				// The recorded run is a clean one.
				lat, tail, fail, timeout = time.Duration(p.P50Ms*float64(time.Millisecond)), false, false, false
			}
			a.calls.Add(1)
			if tail {
				a.tails.Add(1)
			}
			select {
			case <-time.After(lat):
			case <-r.Context().Done():
				return
			}
			if fail {
				a.failed.Add(1)
				if timeout {
					w.WriteHeader(http.StatusGatewayTimeout)
				} else {
					w.WriteHeader(http.StatusServiceUnavailable)
				}
				fmt.Fprintf(w, `{"error":"%s unavailable"}`, name)
				return
			}
			fmt.Fprintf(w, `{"svc":%q,"ok":true}`, name)
		}))
		t.Cleanup(srv.Close)
		a.services = append(a.services, srv)
	}
	var urls []string
	for _, s := range a.services {
		urls = append(urls, s.URL)
	}
	offsets := []int{}
	k := 0
	for _, n := range p.CallsPerStep {
		offsets = append(offsets, k)
		k += n
	}
	cfg, err := json.Marshal(map[string]any{"urls": urls, "steps": p.Waves, "offsets": offsets})
	require.NoError(t, err)
	page := fmt.Sprintf(benchPage, cfg)
	a.front = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, page)
	}))
	t.Cleanup(a.front.Close)
	return a
}

// recordBenchRun drives one clean run through the proxy with cross-origin
// capture on and returns the log window.
func recordBenchRun(t *testing.T, ps *proxy.ProxyServer, steps int) []proxy.LogEntry {
	contentURL := "http://" + ps.ListenAddr + "/?__devtool_frame=f1"
	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("disable-gpu", true), chromedp.Flag("no-sandbox", NoSandboxFromEnv()))...)
	defer cancelAlloc()
	ctx, cancel := chromedp.NewContext(alloc)
	defer cancel()
	ctx, tcancel := context.WithTimeout(ctx, 120*time.Second)
	defer tcancel()
	first := "#step-1"
	if steps == 1 {
		first = "#done"
	}
	expiry := time.Now().Add(time.Hour).UnixMilli()
	require.NoError(t, chromedp.Run(ctx,
		chromedp.Navigate(contentURL),
		chromedp.WaitVisible(first, chromedp.ByQuery),
		chromedp.Evaluate(fmt.Sprintf(`localStorage.setItem('__agnt_replay_capture', '%d')`, expiry), nil),
	))
	windowStart := time.Now()
	acts := []chromedp.Action{chromedp.Navigate(contentURL), chromedp.WaitVisible(first, chromedp.ByQuery), chromedp.Sleep(300 * time.Millisecond)}
	for s := 1; s < steps; s++ {
		next := fmt.Sprintf("#step-%d", s+1)
		if s+1 == steps {
			next = "#done"
		}
		acts = append(acts, chromedp.Click(fmt.Sprintf("#step-%d", s), chromedp.ByQuery), chromedp.WaitVisible(next, chromedp.ByQuery), chromedp.Sleep(300*time.Millisecond))
	}
	acts = append(acts, chromedp.Sleep(2*time.Second)) // interaction batches and capture frames flush
	require.NoError(t, chromedp.Run(ctx, acts...))
	var window []proxy.LogEntry
	for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
		if !e.Timestamp().Before(windowStart) {
			window = append(window, e)
		}
	}
	return window
}

func TestBench_Microservices(t *testing.T) {
	skipWithoutChrome(t)
	p := loadBenchParams(t)
	require.GreaterOrEqual(t, p.Runs, MinCompareRuns)

	// The floor every run pays: start a browser, open a blank page, close it.
	noSandbox := NoSandboxFromEnv()
	var floor []int64
	for i := 0; i < 5; i++ {
		start := time.Now()
		sess := cdp.NewSession(cdp.SessionConfig{ID: fmt.Sprintf("floor-%d", i), Headless: true, Timeout: 30 * time.Second, NoSandbox: noSandbox})
		require.NoError(t, sess.Start(context.Background()))
		require.NoError(t, sess.Run(chromedp.Navigate("about:blank")))
		sctx, c := context.WithTimeout(context.Background(), 5*time.Second)
		_ = sess.Stop(sctx)
		c()
		floor = append(floor, time.Since(start).Milliseconds())
	}
	sort.Slice(floor, func(i, j int) bool { return floor[i] < floor[j] })

	app := startBenchApp(t, p)
	ps := startRecordingProxy(t, app.front.URL)
	entries := recordBenchRun(t, ps, len(p.Waves))
	sc := AssembleScenario("fanout", app.front.URL, entries)
	st := sc.Stats()
	t.Logf("recorded %d step(s), %d recording(s): %+v", len(sc.Steps), len(sc.Recordings), st)
	require.Equal(t, len(p.Waves), len(sc.Steps), "one step per page step: %+v", sc.Steps)
	require.GreaterOrEqual(t, st.External, p.Calls, "every service call recorded")

	wait := time.Duration(p.AssertWaitMs) * time.Millisecond
	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.AssertWait, live.NoSandbox = true, true, wait, noSandbox
	replay := NewDriver("")
	replay.StepErrorsFail, replay.AssertWait, replay.NoSandbox = true, wait, noSandbox

	tracked := &trackedRunner{inner: live, app: app}
	app.failing.Store(true)
	app.calls.Store(0)
	began := time.Now()
	// Compare caps a call at MaxCompareRuns per lane; a longer lane runs in
	// equal interleaved batches and is summarised over all of its runs.
	batches := (p.Runs + MaxCompareRuns - 1) / MaxCompareRuns
	var liveRuns, replayRuns, allRuns []RunTiming
	for b := 0; b < batches; b++ {
		n := p.Runs / batches
		if b < p.Runs%batches {
			n++
		}
		c, err := Compare(context.Background(), sc, n, tracked, replay, nil)
		require.NoError(t, err)
		for _, r := range c.Runs {
			r.Index += len(liveRuns)
			if r.Lane == "live" {
				liveRuns = append(liveRuns, r)
			} else {
				replayRuns = append(replayRuns, r)
			}
		}
		for _, r := range c.Runs {
			allRuns = append(allRuns, r)
		}
	}
	wall := time.Since(began)
	cmp := &Comparison{Scenario: sc.Name, RunsPerLane: p.Runs, Method: CompareMethod, Runs: allRuns,
		Live: Summarize(liveRuns), Replay: Summarize(replayRuns)}
	cmp.Speedup = float64(cmp.Live.MedianMs) / float64(cmp.Replay.MedianMs)
	cmp.MeanSpeedup = float64(cmp.Live.MeanMs) / float64(cmp.Replay.MeanMs)
	cmp.SavedMsPerRun = cmp.Live.MedianMs - cmp.Replay.MedianMs
	cmp.SavedMsTotal = cmp.Live.TotalMs - cmp.Replay.TotalMs
	// Classify each live run by what the backend served it.
	reasons := map[string]int{}
	for i, r := range liveRuns {
		o := tracked.outcomes[i]
		switch {
		case r.Passed && o.failures == 0:
			reasons["passed"]++
		case r.Passed:
			reasons["passed despite a served failure"]++
		case o.failures > 0:
			reasons["failed: backend served a 5xx/timeout"]++
		case o.tails > 0:
			reasons["failed: no backend error, tail latency in the run"]++
		default:
			reasons["failed: no backend error or tail"]++
		}
	}

	out := map[string]any{
		"params":                  p,
		"browser_floor_ms":        floor,
		"browser_floor_median_ms": floor[len(floor)/2],
		"backend_calls_live_lane": app.calls.Load(),
		"backend_failures_served": app.failed.Load(),
		"backend_tail_calls":      app.tails.Load(),
		"compare_wall_ms":         wall.Milliseconds(),
		"live_failure_reasons":    reasons,
		"comparison":              cmp,
	}
	data, _ := json.MarshalIndent(out, "", "  ")
	t.Logf("BENCH RESULT\n%s", data)
	if f := os.Getenv("MB_OUT"); f != "" {
		require.NoError(t, os.WriteFile(f, data, 0o644))
	}
	require.Equal(t, p.Runs, cmp.Replay.Passes, "replay passes every run: %+v", cmp.Runs)
}

// trackedRunner records what the backend served during each live run.
type trackedRunner struct {
	inner    SeedRunner
	app      *benchApp
	outcomes []struct{ failures, tails int64 }
}

func (r *trackedRunner) RunSeed(ctx context.Context, sc *Scenario, preset string) (*Report, error) {
	f0, t0 := r.app.failed.Load(), r.app.tails.Load()
	rep, err := r.inner.RunSeed(ctx, sc, preset)
	r.outcomes = append(r.outcomes, struct{ failures, tails int64 }{r.app.failed.Load() - f0, r.app.tails.Load() - t0})
	return rep, err
}
