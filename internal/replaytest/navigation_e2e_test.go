//go:build chromee2e

package replaytest

// Two real-Chrome cases on synthetic server-rendered apps:
//
//   - A submit that leaves the page late (its handler shows "Saving…" before
//     the form posts; the POST takes 300ms, then 302s back to the form)
//     followed by a click on a nav link the old page also has. Without a wait
//     for the new document, the click lands on the old page and the late
//     post takes the browser back to the form. The recording knows the
//     submit loaded a new page; replay waits for it, 5 runs in a row with
//     the backend stopped.
//   - A JSON API that hands the page absolute URLs on the upstream's origin,
//     plain and with escaped slashes, gzip-compressed. Through the proxy they
//     name the proxy, so the calls they lead to are recorded, and a replay
//     with the backend stopped passes.

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

const navFormPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Edit</title></head><body>
<nav><a id="to-reports" href="/reports">Reports</a></nav>
<main><h1>Edit entry</h1>%s
<form id="edit" method="post" action="/save"><label for="title">Title</label><input id="title" name="title" value="">
<button id="save" type="submit">Save</button></form><p id="state"></p></main>
<script>
document.getElementById('edit').addEventListener('submit', function(e) {
  e.preventDefault();
  var f = e.target;
  document.getElementById('state').textContent = 'Saving…';
  setTimeout(function() { f.submit(); }, 600);
});
</script></body></html>`

const navReportsPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Reports</title></head><body>
<nav><a id="to-reports" href="/reports">Reports</a></nav>
<main><h1>Reports</h1><table id="report-table"><tr><td>%s</td></tr></table></main></body></html>`

type navApp struct {
	srv   *httptest.Server
	mu    sync.Mutex
	title string
}

func startNavApp(t *testing.T) *navApp {
	t.Helper()
	app := &navApp{}
	mux := http.NewServeMux()
	page := func(w http.ResponseWriter, body string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(body))
	}
	mux.HandleFunc("/form", func(w http.ResponseWriter, r *http.Request) {
		msg := ""
		if r.URL.Query().Get("saved") == "1" {
			msg = `<p id="saved">Saved.</p>`
		}
		page(w, fmt.Sprintf(navFormPage, msg))
	})
	mux.HandleFunc("/save", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method", http.StatusMethodNotAllowed)
			return
		}
		time.Sleep(300 * time.Millisecond)
		_ = r.ParseForm()
		app.mu.Lock()
		app.title = r.PostForm.Get("title")
		app.mu.Unlock()
		http.Redirect(w, r, "/form?saved=1", http.StatusFound)
	})
	mux.HandleFunc("/reports", func(w http.ResponseWriter, r *http.Request) {
		app.mu.Lock()
		title := app.title
		app.mu.Unlock()
		page(w, fmt.Sprintf(navReportsPage, title))
	})
	mux.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	app.srv = httptest.NewServer(mux)
	t.Cleanup(app.srv.Close)
	return app
}

// recordInFrame opens path through the proxy in headless Chrome, runs drive
// inside the content frame (frame re-reads it after a navigation), and
// returns the log window and the proxy's capture once want interactions
// have reached the proxy.
func recordInFrame(t *testing.T, ps *proxy.ProxyServer, name, path string, wantEvents int, drive func(ctx context.Context, frame func(ready string) *cdp.Node)) ([]proxy.LogEntry, *proxy.ReplayRecording) {
	t.Helper()
	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("no-sandbox", true), chromedp.Flag("disable-gpu", true))...)
	t.Cleanup(cancelAlloc)
	ctx, cancel := chromedp.NewContext(alloc)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 90*time.Second)
	t.Cleanup(tcancel)

	require.NoError(t, ps.StartReplayRecording(name))
	windowStart := time.Now()
	frame := func(ready string) *cdp.Node {
		t.Helper()
		var node *cdp.Node
		require.Eventually(t, func() bool {
			var nodes []*cdp.Node
			if err := chromedp.Run(ctx, chromedp.Nodes(`#__devtool_content_frame`, &nodes, chromedp.ByQuery)); err != nil || len(nodes) == 0 {
				return false
			}
			tctx, c := context.WithTimeout(ctx, 2*time.Second)
			defer c()
			if err := chromedp.Run(tctx, chromedp.WaitVisible(ready, chromedp.ByQuery, chromedp.FromNode(nodes[0]))); err != nil {
				return false
			}
			node = nodes[0]
			return true
		}, 30*time.Second, 100*time.Millisecond, "content frame shows %s", ready)
		return node
	}
	require.NoError(t, chromedp.Run(ctx, chromedp.Navigate("http://"+ps.ListenAddr+path)))
	drive(ctx, frame)

	require.Eventually(t, func() bool {
		n := 0
		for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
			if e.Type == proxy.LogTypeInteraction && e.Interaction != nil && !e.Timestamp().Before(windowStart) {
				switch e.Interaction.EventType {
				case "click", "submit":
					n++
				}
			}
		}
		return n >= wantEvents
	}, 20*time.Second, 100*time.Millisecond, "the clicks and submits reach the proxy")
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

func TestE2E_ReplayWaitsForTheNavigationAStepStarts(t *testing.T) {
	skipWithoutChrome(t)
	app := startNavApp(t)
	ps := startRecordingProxy(t, app.srv.URL)
	entries, capture := recordInFrame(t, ps, "nav", "/form", 3, func(ctx context.Context, frame func(string) *cdp.Node) {
		f := frame(`#title`)
		require.NoError(t, chromedp.Run(ctx,
			chromedp.SendKeys(`#title`, "Lilac", chromedp.ByQuery, chromedp.FromNode(f)),
			chromedp.Click(`#save`, chromedp.ByQuery, chromedp.FromNode(f)),
		))
		f = frame(`#saved`)
		require.NoError(t, chromedp.Run(ctx, chromedp.Click(`#to-reports`, chromedp.ByQuery, chromedp.FromNode(f))))
		frame(`#report-table`)
	})

	sc := Assemble("nav", app.srv.URL, entries, capture)
	Redact(sc, RedactRules{})
	var lines []string
	for _, s := range sc.Steps {
		lines = append(lines, fmt.Sprintf("%d %s %s submitter=%s nav=%+v asserts=%+v", s.Index, s.Kind, s.Selector, s.Submitter, s.Navigation, s.Assertions))
	}
	t.Logf("steps:\n  %s\nkeys:\n  %s", strings.Join(lines, "\n  "), strings.Join(RecordingKeys(sc), "\n  "))

	save := stepWith(sc, StepSubmit, "edit")
	require.NotNil(t, save, "the save is a submit step")
	require.NotNil(t, save.Navigation, "the recording saw the save load a new page")
	assert.Equal(t, NavDocument, save.Navigation.Kind)
	assert.Equal(t, "/form?saved=1", save.Navigation.Path)
	reports := stepWith(sc, StepClick, "to-reports")
	require.NotNil(t, reports, "the nav click is a step")
	require.Greater(t, reports.Index, save.Index)
	require.NotNil(t, reports.Navigation, "the last step's page load comes from the proxy's capture")
	assert.Equal(t, "/reports", reports.Navigation.Path)
	// The page the last step must reach. The save step keeps only its
	// recorded check (the nav link, on both pages): nothing else holds the
	// next step back.
	reports.Assertions = append(reports.Assertions, Assertion{Selector: "#report-table", Type: AssertPresent})

	app.srv.Close()
	replay := NewDriver("")
	replay.StepErrorsFail, replay.NoSandbox = true, NoSandboxFromEnv()
	for run := 1; run <= 5; run++ {
		rep, err := replay.RunSeed(context.Background(), sc, "")
		require.NoError(t, err)
		t.Logf("run %d: %+v crashes %+v", run, rep.Seeds[0], rep.Crashes)
		assert.True(t, rep.Seeds[0].Passed && len(rep.Crashes) == 0, "run %d with the backend stopped: %+v", run, rep.Seeds[0])
		assert.Empty(t, rep.UnusedRecordings, "run %d used every recording", run)
	}
}

// An API answer that names the upstream by its absolute URL is rewritten
// through the proxy, so the calls it leads to are recorded and replay.
func TestE2E_ProxyRewritesUpstreamURLsInJSON(t *testing.T) {
	skipWithoutChrome(t)
	mux := http.NewServeMux()
	var srv *httptest.Server
	mux.HandleFunc("/dash", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Dash</title></head><body><main>
<p id="items"></p><p id="detail"></p></main><script>
fetch('/api/index').then(function(r){ return r.json(); }).then(function(ix) {
  fetch(ix.items_url).then(function(r){ return r.json(); }).then(function(d){ var p = document.getElementById('items'); p.textContent = d.count; p.dataset.ok = '1'; });
  fetch(ix.links.detail).then(function(r){ return r.json(); }).then(function(d){ var p = document.getElementById('detail'); p.textContent = d.name; p.dataset.ok = '1'; });
});
</script></body></html>`))
	})
	mux.HandleFunc("/api/index", func(w http.ResponseWriter, r *http.Request) {
		// An escaped-slash URL the way PHP's json_encode writes one, and the
		// body gzip-compressed.
		esc := strings.ReplaceAll(srv.URL, "/", `\/`)
		body := `{"items_url":"` + srv.URL + `/api/items?page=1","links":{"detail":"` + esc + `\/api\/detail"},"elsewhere":"http://other.invalid/x"}`
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Encoding", "gzip")
		zw := gzip.NewWriter(w)
		_, _ = zw.Write([]byte(body))
		_ = zw.Close()
	})
	jsonAnswer := func(v any) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(v)
		}
	}
	mux.HandleFunc("/api/items", jsonAnswer(map[string]int{"count": 7}))
	mux.HandleFunc("/api/detail", jsonAnswer(map[string]string{"name": "widget"}))
	mux.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	srv = httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	ps := startRecordingProxy(t, srv.URL)
	entries, capture := recordInFrame(t, ps, "json", "/dash", 0, func(ctx context.Context, frame func(string) *cdp.Node) {
		frame(`#items[data-ok]`)
		frame(`#detail[data-ok]`)
	})
	sc := Assemble("json", srv.URL, entries, capture)
	keys := RecordingKeys(sc)
	t.Logf("keys:\n  %s", strings.Join(keys, "\n  "))
	joined := strings.Join(keys, "\n")
	assert.Contains(t, joined, "GET /api/items", "the plain upstream URL went through the proxy and was recorded")
	assert.Contains(t, joined, "GET /api/detail", "the escaped upstream URL went through the proxy and was recorded")

	sc.Steps[0].Assertions = []Assertion{{Selector: `#items[data-ok]`, Type: AssertPresent}, {Selector: `#detail[data-ok]`, Type: AssertPresent}}
	srv.Close()
	replay := NewDriver("")
	replay.StepErrorsFail, replay.NoSandbox = true, NoSandboxFromEnv()
	rep, err := replay.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	t.Logf("offline replay: %+v crashes %+v", rep.Seeds[0], rep.Crashes)
	assert.True(t, rep.Seeds[0].Passed && len(rep.Crashes) == 0, "replay with the backend stopped: %+v", rep.Seeds[0])
	assert.Empty(t, rep.UnusedRecordings)
}
