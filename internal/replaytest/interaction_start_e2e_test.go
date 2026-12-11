//go:build chromee2e

package replaytest

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// earlyRequestPage starts requests when an interaction begins, before the
// event a step is made from: a menu loads its panel on mousedown, and a
// search box queries on every keystroke (no debounce).
const earlyRequestPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Early</title></head><body>
<main>
<button id="menu" type="button">Menu</button><div id="panel">closed</div>
<input id="q" aria-label="Search"><ul id="hits"></ul>
</main>
<script>
document.getElementById('menu').addEventListener('mousedown', function(){
  fetch('/api/panel').then(function(r){ return r.text(); }).then(function(t){ document.getElementById('panel').textContent = t; });
});
document.getElementById('q').addEventListener('input', function(e){
  fetch('/api/search?q=' + encodeURIComponent(e.target.value)).then(function(r){ return r.json(); }).then(function(h){
    var ul = document.getElementById('hits'); ul.textContent = '';
    h.forEach(function(x){ var li = document.createElement('li'); li.textContent = x; ul.appendChild(li); });
  });
});
</script></body></html>`

func startEarlyRequestApp(t *testing.T) *httptest.Server {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(earlyRequestPage))
		case "/api/panel":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("panel open"))
		case "/api/search":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`["hit ` + r.URL.Query().Get("q") + `"]`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

// recordEarlyRequests drives the page through the proxy the way a person
// does: the menu button is held 300 ms before it is released, and the search
// is typed a key at a time, 250 ms apart (one debounced value, stamped by the
// last keystroke).
func recordEarlyRequests(t *testing.T, ps *proxy.ProxyServer) ([]proxy.LogEntry, *proxy.ReplayRecording) {
	t.Helper()
	opts := append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("no-sandbox", true), chromedp.Flag("disable-gpu", true))
	if p := os.Getenv(ChromePathEnv); p != "" {
		opts = append(opts, chromedp.ExecPath(p))
	}
	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), opts...)
	t.Cleanup(cancelAlloc)
	ctx, cancel := chromedp.NewContext(alloc)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 60*time.Second)
	t.Cleanup(tcancel)

	require.NoError(t, chromedp.Run(ctx, chromedp.Navigate("http://"+ps.ListenAddr+"/")))
	var frame *cdp.Node
	require.Eventually(t, func() bool {
		var nodes []*cdp.Node
		if err := chromedp.Run(ctx, chromedp.Nodes(`#__devtool_content_frame`, &nodes, chromedp.ByQuery)); err != nil || len(nodes) == 0 {
			return false
		}
		tctx, c := context.WithTimeout(ctx, 2*time.Second)
		defer c()
		if err := chromedp.Run(tctx, chromedp.WaitVisible(`#menu`, chromedp.ByQuery, chromedp.FromNode(nodes[0]))); err != nil {
			return false
		}
		frame = nodes[0]
		return true
	}, 30*time.Second, 100*time.Millisecond, "content frame shows the page")
	in := chromedp.FromNode(frame)
	// Let the page's own loading finish well before the recording's first
	// step, so nothing of it is in doubt.
	require.NoError(t, chromedp.Run(ctx, chromedp.Sleep(time.Second)))
	require.NoError(t, ps.StartReplayRecording("early"))
	windowStart := time.Now()
	// The opening document is in the window: reload the content frame.
	require.NoError(t, chromedp.Run(ctx, chromedp.Evaluate(`document.getElementById('__devtool_content_frame').contentWindow.location.reload()`, nil)))
	require.Eventually(t, func() bool {
		var nodes []*cdp.Node
		if err := chromedp.Run(ctx, chromedp.Nodes(`#__devtool_content_frame`, &nodes, chromedp.ByQuery)); err != nil || len(nodes) == 0 {
			return false
		}
		tctx, c := context.WithTimeout(ctx, 2*time.Second)
		defer c()
		if err := chromedp.Run(tctx, chromedp.WaitVisible(`#menu`, chromedp.ByQuery, chromedp.FromNode(nodes[0]))); err != nil {
			return false
		}
		frame = nodes[0]
		return true
	}, 30*time.Second, 100*time.Millisecond, "content frame reloaded")
	in = chromedp.FromNode(frame)
	require.NoError(t, chromedp.Run(ctx, chromedp.Sleep(time.Second)))

	// Press, hold, release on the menu button. Its box is read from the
	// current content document; a node from the document the reload
	// replaced has none, so it is looked up again until it has one.
	var x, y float64
	require.Eventually(t, func() bool {
		var frames, menu []*cdp.Node
		if err := chromedp.Run(ctx, chromedp.Nodes(`#__devtool_content_frame`, &frames, chromedp.ByQuery)); err != nil || len(frames) == 0 {
			return false
		}
		tctx, c := context.WithTimeout(ctx, 2*time.Second)
		defer c()
		if err := chromedp.Run(tctx, chromedp.Nodes(`#menu`, &menu, chromedp.ByQuery, chromedp.FromNode(frames[0]))); err != nil || len(menu) == 0 {
			return false
		}
		return chromedp.Run(tctx, chromedp.ActionFunc(func(ctx context.Context) error {
			quads, err := dom.GetContentQuads().WithBackendNodeID(menu[0].BackendNodeID).Do(ctx)
			if err != nil || len(quads) == 0 {
				return errors.New("no box yet")
			}
			x, y = (quads[0][0]+quads[0][4])/2, (quads[0][1]+quads[0][5])/2
			frame = frames[0]
			return nil
		})) == nil
	}, 20*time.Second, 100*time.Millisecond, "the menu button has a box")
	in = chromedp.FromNode(frame)
	require.NoError(t, chromedp.Run(ctx, chromedp.ActionFunc(func(ctx context.Context) error {
		if err := input.DispatchMouseEvent(input.MousePressed, x, y).WithButton(input.Left).WithClickCount(1).Do(ctx); err != nil {
			return err
		}
		time.Sleep(300 * time.Millisecond)
		return input.DispatchMouseEvent(input.MouseReleased, x, y).WithButton(input.Left).WithClickCount(1).Do(ctx)
	})))
	require.NoError(t, chromedp.Run(ctx, chromedp.WaitVisible(`#panel`, chromedp.ByQuery, in)))
	require.NoError(t, chromedp.Run(ctx, chromedp.Sleep(500*time.Millisecond)))
	// Type a key at a time.
	for _, k := range []string{"a", "b", "c"} {
		require.NoError(t, chromedp.Run(ctx, chromedp.SendKeys(`#q`, k, chromedp.ByQuery, in), chromedp.Sleep(250*time.Millisecond)))
	}
	var hits string
	require.Eventually(t, func() bool {
		_ = chromedp.Run(ctx, chromedp.Text(`#hits`, &hits, chromedp.ByQuery, in))
		return strings.Contains(hits, "hit abc")
	}, 10*time.Second, 100*time.Millisecond)
	// Delivery: the typed value reaches the proxy once its debounce fires.
	require.Eventually(t, func() bool {
		for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
			if e.Type == proxy.LogTypeInteraction && e.Interaction != nil && e.Interaction.EventType == "input" && !e.Timestamp().Before(windowStart) {
				return true
			}
		}
		return false
	}, 20*time.Second, 100*time.Millisecond, "the typed value reaches the proxy")
	capture, err := ps.StopReplayRecording()
	require.NoError(t, err)
	var window []proxy.LogEntry
	for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
		if !e.Timestamp().Before(windowStart) {
			window = append(window, e)
		}
	}
	return window, capture
}

func expectsOf(st *Step) map[string]int {
	m := map[string]int{}
	for _, e := range st.Expects {
		m[e.Method+" "+e.Path] = e.Count
	}
	return m
}

// Requests made as an interaction begins (on mousedown, per keystroke) are
// credited to that interaction's step, not to the step before: recorded
// through the proxy in a real browser, then replayed with no note that a
// request was not made, and compared, replay no slower than live by more
// than a small margin.
func TestE2E_RequestsAreCreditedToTheInteractionThatStartedThem(t *testing.T) {
	skipWithoutChrome(t)
	app := startEarlyRequestApp(t)
	ps := startRecordingProxy(t, app.URL)
	entries, capture := recordEarlyRequests(t, ps)
	sc := Assemble("early", app.URL, entries, capture)
	for _, s := range sc.Steps {
		t.Logf("step %d %s %s %q expects %v", s.Index, s.Kind, s.Selector, s.Value, s.Expects)
	}
	require.Len(t, sc.Steps, 3, "navigate, click the menu, type the search")
	assert.Equal(t, map[string]int{"GET /": 1}, expectsOf(&sc.Steps[0]), "the opening page did not make the menu's request")
	assert.Equal(t, map[string]int{"GET /api/panel": 1}, expectsOf(&sc.Steps[1]), "the click made its mousedown's request, and no search")
	assert.Equal(t, map[string]int{"GET /api/search": 3}, expectsOf(&sc.Steps[2]), "every keystroke's search is the typing's")

	replay := NewDriver("")
	replay.StepErrorsFail, replay.FailOnUnused, replay.NoSandbox = true, true, NoSandboxFromEnv()
	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.FailOnUnused, live.NoSandbox = true, true, true, NoSandboxFromEnv()
	c, err := Compare(context.Background(), sc, 3, live, replay, nil)
	require.NoError(t, err)
	for _, r := range c.Runs {
		t.Logf("%s %d: %d ms passed=%v failures=%v notes=%v", r.Lane, r.Index, r.DurationMs, r.Passed, r.Failures, r.Notes)
		assert.True(t, r.Passed, "%s run %d: %v", r.Lane, r.Index, r.Failures)
		for _, n := range r.Notes {
			assert.NotContains(t, n, "were not made", "%s run %d", r.Lane, r.Index)
		}
	}
	require.Empty(t, c.NoValidComparison)
	assert.LessOrEqual(t, c.Replay.MedianMs, c.Live.MedianMs+500, "replay %d ms against live %d ms", c.Replay.MedianMs, c.Live.MedianMs)
}
