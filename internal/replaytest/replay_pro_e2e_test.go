//go:build chromee2e

package replaytest

// End-to-end coverage for replay Pro in a real browser.
//
// A loopback app with its own front end, a cross-origin API and a third-party
// stand-in is driven through the real agnt proxy, with the page's cross-origin
// capture switched on, and a click is recorded. The scenario is assembled from
// the proxy's own log. The test then:
//   - measures live vs replay with Compare while the API is flaky;
//   - stops the API and the third party, and replays the run green from the
//     web worker alone;
//   - shows the live lane failing with the backend stopped, which proves the
//     replay really ran without it.
//
// Every number is measured here. AGNT_REPLAY_E2E_OUT names a file the
// comparison JSON is written to.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

func skipWithoutChrome(t *testing.T) {
	t.Helper()
	if os.Getenv("SKIP_BROWSER_TESTS") != "" {
		t.Skip("SKIP_BROWSER_TESTS is set")
	}
	if p := os.Getenv(ChromePathEnv); p != "" {
		if _, err := os.Stat(p); err == nil {
			return
		}
		t.Fatalf("%s=%s does not exist", ChromePathEnv, p)
	}
	for _, b := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} {
		if _, err := exec.LookPath(b); err == nil {
			return
		}
	}
	t.Skip("no Chrome/Chromium binary found")
}

const replayAppPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Orders</title></head>
<body>
<h1 id="who">…</h1>
<ul id="orders"></ul>
<p id="rate"></p>
<p id="status"></p>
<script>
var API = %q, RATES = %q;
function j(r){ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); }
Promise.all([fetch('/api/profile').then(j), fetch(API + '/api/orders').then(j), fetch(RATES + '/v1/rates?base=usd').then(j)])
  .then(function(all){
    document.getElementById('who').textContent = all[0].name;
    all[1].forEach(function(o){
      var li = document.createElement('li'); li.className = 'order';
      var b = document.createElement('button'); b.id = 'ship-' + o.id; b.textContent = 'Ship ' + o.item;
      b.addEventListener('click', function(){
        fetch(API + '/api/orders/' + o.id + '/ship', {method:'POST', headers:{'Content-Type':'text/plain'}, body:'{"carrier":"ups"}'})
          .then(j).then(function(r){ document.getElementById('status').textContent = 'Order ' + o.id + ': ' + r.status; });
      });
      li.appendChild(b); document.getElementById('orders').appendChild(li);
    });
    document.getElementById('rate').textContent = 'EUR ' + all[2].eur;
  })
  .catch(function(e){ document.getElementById('status').textContent = 'Failed: ' + e.message; });
</script>
</body></html>`

// e2ePlantedJWT is an unsigned JWT-shaped token the app hands out.
const e2ePlantedJWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJQTEFOVEVEIn0.c2lnUExBTlRFRA"

type replayApp struct {
	front, api, rates *httptest.Server
	apiFlaky          atomic.Bool
	ordersCalls       atomic.Int64
}

func cors(w http.ResponseWriter) {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Content-Type", "application/json")
}

func startReplayApp(t *testing.T) *replayApp {
	t.Helper()
	app := &replayApp{}
	app.rates = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(250 * time.Millisecond) // a third-party round trip
		cors(w)
		fmt.Fprint(w, `{"base":"usd","eur":0.92}`)
	}))
	app.api = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cors(w)
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/orders":
			n := app.ordersCalls.Add(1)
			time.Sleep(600 * time.Millisecond) // a slow query
			if app.apiFlaky.Load() && n%3 == 0 {
				w.WriteHeader(http.StatusServiceUnavailable)
				fmt.Fprint(w, `{"error":"upstream timeout"}`)
				return
			}
			fmt.Fprint(w, `[{"id":1,"item":"lamp","api_key":"PLANTED-orders-key"},{"id":2,"item":"desk"}]`)
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/ship"):
			time.Sleep(300 * time.Millisecond)
			fmt.Fprint(w, `{"status":"shipped"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	app.front = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/profile" {
			time.Sleep(150 * time.Millisecond)
			w.Header().Set("Content-Type", "application/json")
			// Credentials a real profile call carries; the page never shows
			// them, and redaction must remove them without breaking replay.
			w.Header().Set("Set-Cookie", "sid=PLANTED-profile-cookie; HttpOnly")
			fmt.Fprint(w, `{"name":"Dana","session_token":"PLANTED-profile-session","access_token":"`+e2ePlantedJWT+`"}`)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, replayAppPage, app.api.URL, app.rates.URL)
	}))
	t.Cleanup(app.front.Close)
	t.Cleanup(app.api.Close)
	t.Cleanup(app.rates.Close)
	return app
}

func startRecordingProxy(t *testing.T, target string) *proxy.ProxyServer {
	t.Helper()
	ps, err := proxy.NewProxyServer(proxy.ProxyConfig{ID: "replay-pro-e2e", TargetURL: target, ListenPort: 0, MaxLogSize: 500})
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	require.NoError(t, ps.Start(ctx))
	t.Cleanup(func() { _ = ps.Stop(context.Background()) })
	select {
	case <-ps.Ready():
	case <-ctx.Done():
		t.Fatal("proxy not ready")
	}
	return ps
}

// recordThroughProxy drives a real browser through the proxy with capture on,
// clicks one button, and returns the log entries from the capture window.
func recordThroughProxy(t *testing.T, ps *proxy.ProxyServer) []proxy.LogEntry {
	t.Helper()
	contentURL := "http://" + ps.ListenAddr + "/?__devtool_frame=f1"
	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("no-sandbox", true), chromedp.Flag("disable-gpu", true))...)
	t.Cleanup(cancelAlloc)
	ctx, cancel := chromedp.NewContext(alloc)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 60*time.Second)
	t.Cleanup(tcancel)

	// What `record` does through proxy exec: switch capture on for this
	// origin until an expiry.
	expiry := time.Now().Add(time.Hour).UnixMilli()
	require.NoError(t, chromedp.Run(ctx,
		chromedp.Navigate(contentURL),
		chromedp.WaitVisible(`#ship-1`, chromedp.ByID),
		chromedp.Evaluate(fmt.Sprintf(`localStorage.setItem('__agnt_replay_capture', '%d')`, expiry), nil),
	))
	windowStart := time.Now()
	var status string
	require.NoError(t, chromedp.Run(ctx,
		chromedp.Navigate(contentURL),
		chromedp.WaitVisible(`#ship-1`, chromedp.ByID),
		chromedp.Sleep(300*time.Millisecond),
		chromedp.Click(`#ship-1`, chromedp.ByID),
		chromedp.WaitVisible(`#status`, chromedp.ByID),
		chromedp.Poll(`document.getElementById('status').textContent.indexOf('shipped') >= 0`, nil, chromedp.WithPollingTimeout(10*time.Second)),
		chromedp.Text(`#status`, &status, chromedp.ByID),
		chromedp.Sleep(2*time.Second), // interaction batches and capture frames flush
	))
	require.Contains(t, status, "shipped")

	var window []proxy.LogEntry
	for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
		if !e.Timestamp().Before(windowStart) {
			window = append(window, e)
		}
	}
	return window
}

func TestE2E_ReplayPro_RecordReplayOfflineAndCompare(t *testing.T) {
	skipWithoutChrome(t)
	app := startReplayApp(t)
	ps := startRecordingProxy(t, app.front.URL)

	entries := recordThroughProxy(t, ps)
	sc := AssembleScenario("orders", app.front.URL, entries)

	st := sc.Stats()
	keys := map[string]bool{}
	for _, r := range sc.Recordings {
		keys[recKey(r)] = true
	}
	t.Logf("recorded: %d step(s), %+v, keys %v", len(sc.Steps), st, keys)
	apiOrigin := strings.ToLower(app.api.URL)
	ratesOrigin := strings.ToLower(app.rates.URL)
	assert.True(t, keys["GET /api/profile"], "the app's own call, from the proxy log")
	assert.True(t, keys["GET "+apiOrigin+"/api/orders"], "the cross-origin API, from the page")
	assert.True(t, keys["GET "+ratesOrigin+"/v1/rates ?base"], "the third party, from the page")
	var shipKey bool
	for k := range keys {
		if strings.HasPrefix(k, "POST "+apiOrigin+"/api/orders/:id/ship #") {
			shipKey = true
		}
	}
	assert.True(t, shipKey, "the click's POST, with its body signature: %v", keys)
	assert.Empty(t, st.Truncated)
	var clicked bool
	for _, s := range sc.Steps {
		if s.Kind == StepClick && strings.Contains(s.Selector, "ship-1") {
			clicked = true
		}
	}
	require.True(t, clicked, "the click is a step: %+v", sc.Steps)

	// Measure: live (flaky API) vs replay, interleaved.
	app.apiFlaky.Store(true)
	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.NoSandbox = true, true, NoSandboxFromEnv()
	replay := NewDriver("")
	replay.StepErrorsFail, replay.NoSandbox = true, NoSandboxFromEnv()
	runs := 5
	if v := os.Getenv("AGNT_REPLAY_E2E_RUNS"); v != "" {
		fmt.Sscanf(v, "%d", &runs)
	}
	cmp, err := Compare(context.Background(), sc, runs, live, replay, &GridInputs{
		PricePerParallelMonth:   99,
		PriceSource:             "https://www.browserstack.com/pricing (Automate Desktop, 1 parallel, billed annually; read 2026-12-09)",
		RunsPerMonth:            2000,
		MinutesPerParallelMonth: 4800,
	})
	require.NoError(t, err)
	out, _ := json.MarshalIndent(cmp, "", "  ")
	t.Logf("comparison:\n%s", out)
	if p := os.Getenv("AGNT_REPLAY_E2E_OUT"); p != "" {
		require.NoError(t, os.WriteFile(p, out, 0o644))
	}
	assert.Equal(t, runs, cmp.Replay.Passes, "every replay run passes: %+v", cmp.Runs)
	assert.Greater(t, cmp.Live.MedianMs, cmp.Replay.MedianMs, "the live lane pays for the backend")
	// Every third orders call fails. Live runs whose call succeeded must pass:
	// a driver that checks before the data arrives would fail them all.
	assert.Positive(t, cmp.Live.Failures, "the flaky API fails some live runs: %+v", cmp.Runs)
	assert.Positive(t, cmp.Live.Passes, "a live run whose API answered passes: %+v", cmp.Runs)

	// Offline: stop the API and the third party. Replay still passes.
	app.api.Close()
	app.rates.Close()
	rep, err := replay.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	assert.True(t, rep.Seeds[0].Passed && len(rep.Crashes) == 0, "replay with the backend stopped: %+v %+v", rep.Seeds, rep.Crashes)
	t.Logf("offline replay: %dms", rep.Seeds[0].DurationMs)

	// And the live lane, with the backend stopped, fails: replay did not
	// quietly reach a server.
	lrep, err := live.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	assert.False(t, lrep.Seeds[0].Passed && len(lrep.Crashes) == 0, "live with the backend stopped must fail")
}

// TestE2E_ReplayPro_RedactedRecordingStillReplays records the same app, whose
// profile call sets a cookie and returns a session token and a JWT and whose
// cross-origin orders carry an api_key. After redaction no planted value is
// in the saved file, and the redacted scenario replays green with the API and
// the third party stopped.
func TestE2E_ReplayPro_RedactedRecordingStillReplays(t *testing.T) {
	skipWithoutChrome(t)
	app := startReplayApp(t)
	ps := startRecordingProxy(t, app.front.URL)
	sc := AssembleScenario("orders-redacted", app.front.URL, recordThroughProxy(t, ps))

	stats := Redact(sc, RedactRules{})
	t.Logf("redacted: %s", stats)
	assert.Positive(t, stats[RedactHeader], "the Set-Cookie header")
	assert.Positive(t, stats[RedactJWT], "the access token")
	assert.GreaterOrEqual(t, stats[RedactField], 2, "session_token and the cross-origin api_key")

	dir := t.TempDir()
	store := NewStore(dir)
	require.NoError(t, store.SaveScenario(sc))
	data, err := os.ReadFile(dir + "/.agnt/replaytests/orders-redacted.json")
	require.NoError(t, err)
	for _, secret := range []string{"PLANTED", e2ePlantedJWT} {
		assert.NotContains(t, string(data), secret, "a planted secret reached the scenario file")
	}
	saved, err := store.LoadScenario("orders-redacted")
	require.NoError(t, err)

	app.api.Close()
	app.rates.Close()
	replay := NewDriver("")
	replay.StepErrorsFail = true
	replay.NoSandbox = NoSandboxFromEnv()
	rep, err := replay.RunSeed(context.Background(), saved, "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	assert.True(t, rep.Seeds[0].Passed && len(rep.Crashes) == 0, "the redacted recording replays with the backend stopped: %+v %+v", rep.Seeds, rep.Crashes)
}
