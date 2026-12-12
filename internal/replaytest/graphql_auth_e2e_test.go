//go:build chromee2e

package replaytest

// End-to-end coverage for the defects dogfooding replaytest on a GraphQL app
// exposed, on a small synthetic one ("widgets"):
//
//   - the backend wants a Bearer token on the page and on /graphql; the
//     live lane gets it from header_env (Auth), and without it the live run
//     fails saying 401;
//   - the page aborts its first ListWidgets query and resends it with other
//     variables: recording drops the aborted call, and replay holds the
//     unmatched request until the page cancels it, a note, not a failure;
//   - two operations (and a mutation) share one /graphql endpoint, so a miss
//     names the operation and show labels recordings by it;
//   - the name field has a <label for> pointing at a React-style generated
//     id, so it is recorded by its role and label, not by position;
//   - rows carry test ids that embed UUIDs, and the live list grows by a
//     row per run: the skeleton is the same;
//   - a replay that fails never saves the DOM baseline.
//
// It records through a real agnt proxy, compares the lanes with the backend
// up (both pass every run), then replays with the backend down.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

const widgetsPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Widgets</title></head>
<body><main>
<h1>Widgets</h1>
<p id="count"></p>
<ul id="list"></ul>
<form id="add"><div><div><label for=":r1:">Widget name</label><span><input id=":r1:"></span></div></div>
<button type="submit">Add widget</button></form>
<p id="added"></p>
</main>
<script src="/app.js"></script>
</body></html>`

// widgetsJS starts a ListWidgets query, then, once WidgetCount answers,
// aborts it and asks again with other variables, as a page does when its
// filter settles after the first render.
const widgetsJS = `(function(){
var LIST = 'query ListWidgets($color: String!) { widgets(color: $color) { id name } }';
function gql(body, signal){
  return fetch('/graphql', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: signal})
    .then(function(r){ if (!r.ok) throw new Error('graphql HTTP ' + r.status); return r.json(); });
}
function render(ws){
  var ul = document.getElementById('list'); ul.innerHTML = '';
  ws.forEach(function(w){
    var li = document.createElement('li'); li.className = 'w';
    li.setAttribute('data-testid', 'widget-row-' + w.id); li.textContent = w.name; ul.appendChild(li);
  });
  ul.setAttribute('data-loaded', '1');
}
function load(){ return gql({query: LIST, variables: {color: 'blue'}}).then(function(j){ render(j.data.widgets); }); }
var first = new AbortController();
gql({query: LIST, variables: {color: 'all'}}, first.signal)
  .then(function(j){ render(j.data.widgets); document.body.setAttribute('data-stale', '1'); })
  .catch(function(e){ if (e.name !== 'AbortError') throw e; });
gql({operationName: 'WidgetCount', query: 'query WidgetCount { widgetCount }'}).then(function(j){
  document.getElementById('count').textContent = j.data.widgetCount + ' widgets';
  first.abort();
  return load();
}).catch(function(e){ document.getElementById('count').textContent = 'Failed: ' + e.message; });
document.getElementById('add').addEventListener('submit', function(e){
  e.preventDefault();
  var name = document.getElementById(':r1:').value;
  gql({query: 'mutation AddWidget($name: String!) { addWidget(name: $name) { id name } }', variables: {name: name}})
    .then(function(j){ document.getElementById('added').textContent = 'Added ' + j.data.addWidget.name; return load(); })
    .catch(function(err){ document.getElementById('added').textContent = 'Failed: ' + err.message; });
});
})();`

type widgetsApp struct {
	srv     *httptest.Server
	token   string
	adds    atomic.Int64
	aborted atomic.Int64
	mu      sync.Mutex
	names   []string
	ids     []string
}

func uuid4(t *testing.T) string {
	b := make([]byte, 16)
	_, err := rand.Read(b)
	require.NoError(t, err)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

func startWidgetsApp(t *testing.T) *widgetsApp {
	t.Helper()
	tok := make([]byte, 12)
	_, _ = rand.Read(tok)
	app := &widgetsApp{token: hex.EncodeToString(tok)}
	for _, n := range []string{"Sprocket", "Cog", "Flange"} {
		app.names = append(app.names, n)
		app.ids = append(app.ids, uuid4(t))
	}
	authed := func(r *http.Request) bool { return r.Header.Get("Authorization") == "Bearer "+app.token }
	app.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/app.js":
			w.Header().Set("Content-Type", "application/javascript")
			_, _ = io.WriteString(w, widgetsJS)
		case r.URL.Path == "/":
			if !authed(r) {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = io.WriteString(w, "<!DOCTYPE html><title>Sign in</title><p>Sign in required")
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = io.WriteString(w, widgetsPage)
		case r.URL.Path == "/graphql" && r.Method == http.MethodPost:
			if !authed(r) {
				http.Error(w, `{"errors":[{"message":"unauthorized"}]}`, http.StatusUnauthorized)
				return
			}
			var req struct {
				Query     string         `json:"query"`
				Variables map[string]any `json:"variables"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			w.Header().Set("Content-Type", "application/json")
			app.mu.Lock()
			names, ids := append([]string(nil), app.names...), append([]string(nil), app.ids...)
			app.mu.Unlock()
			switch {
			case strings.Contains(req.Query, "ListWidgets"):
				if req.Variables["color"] == "all" {
					// Slow: the page aborts it before it answers.
					select {
					case <-time.After(2 * time.Second):
					case <-r.Context().Done():
						app.aborted.Add(1)
						return
					}
				}
				var items []string
				for i := range names {
					items = append(items, fmt.Sprintf(`{"id":%q,"name":%q}`, ids[i], names[i]))
				}
				_, _ = io.WriteString(w, `{"data":{"widgets":[`+strings.Join(items, ",")+`]}}`)
			case strings.Contains(req.Query, "WidgetCount"):
				_, _ = fmt.Fprintf(w, `{"data":{"widgetCount":%d}}`, len(names))
			case strings.Contains(req.Query, "AddWidget"):
				name, _ := req.Variables["name"].(string)
				id := uuid4(t)
				app.mu.Lock()
				app.names, app.ids = append(app.names, name), append(app.ids, id)
				app.mu.Unlock()
				app.adds.Add(1)
				_, _ = fmt.Fprintf(w, `{"data":{"addWidget":{"id":%q,"name":%q}}}`, id, name)
			default:
				http.Error(w, `{"errors":[{"message":"unknown operation"}]}`, http.StatusBadRequest)
			}
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(app.srv.Close)
	return app
}

// recordWidgets drives the flow through the proxy, signed in with the
// Bearer header: load the list, type a name, add it.
func recordWidgets(t *testing.T, ps *proxy.ProxyServer, token string) ([]proxy.LogEntry, *proxy.ReplayRecording) {
	t.Helper()
	contentURL := "http://" + ps.ListenAddr + "/?__devtool_frame=f1"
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
	require.NoError(t, chromedp.Run(ctx, network.Enable(), network.SetExtraHTTPHeaders(network.Headers{"Authorization": "Bearer " + token})))
	require.NoError(t, ps.StartReplayRecording("widgets"))
	windowStart := time.Now()
	var added string
	require.NoError(t, chromedp.Run(ctx,
		chromedp.Navigate(contentURL),
		chromedp.WaitVisible(`#list[data-loaded] li`, chromedp.ByQuery),
		chromedp.Sleep(500*time.Millisecond), // the interaction socket connects
		chromedp.SendKeys(`input`, "Gear", chromedp.ByQuery),
		chromedp.Click(`#add button`, chromedp.ByQuery),
		chromedp.WaitVisible(`#added`, chromedp.ByQuery),
		chromedp.Poll(`document.getElementById('added').textContent.startsWith('Added')`, nil, chromedp.WithPollingTimeout(10*time.Second)),
		chromedp.Text(`#added`, &added, chromedp.ByQuery),
	))
	require.Equal(t, "Added Gear", added)
	require.Eventually(t, func() bool {
		for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
			if e.Type == proxy.LogTypeInteraction && e.Interaction != nil && e.Interaction.EventType == "submit" {
				return true
			}
		}
		return false
	}, 20*time.Second, 200*time.Millisecond, "the add submit reaches the proxy")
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

func TestE2E_ReplayGraphQL_AbortsAuthLabelsAndBaselines(t *testing.T) {
	skipWithoutChrome(t)
	app := startWidgetsApp(t)
	ps := startRecordingProxy(t, app.srv.URL)
	entries, capture := recordWidgets(t, ps, app.token)
	assert.Positive(t, app.aborted.Load(), "the page aborted its first query while recording")
	assert.Positive(t, capture.Canceled, "the proxy counted the canceled call")

	sc := Assemble("widgets", app.srv.URL, entries, capture)
	Redact(sc, RedactRules{})

	// The canceled call is not recorded; each GraphQL recording is labelled
	// by its operation.
	var ops []string
	for _, k := range RecordingKeys(sc) {
		if i := strings.Index(k, " op="); i >= 0 {
			ops = append(ops, strings.Fields(k[i+1:])[0])
		}
	}
	t.Logf("keys: %v", RecordingKeys(sc))
	assert.Contains(t, ops, "op=ListWidgets")
	assert.Contains(t, ops, "op=WidgetCount")
	assert.Contains(t, ops, "op=AddWidget")
	for _, r := range sc.Recordings {
		assert.NotContains(t, r.RequestBody, `"all"`, "the aborted query is not recorded")
		assert.NotContains(t, r.RequestBody, app.token)
	}

	// The labelled field with a generated id is typed by its label.
	var typed *Step
	for i := range sc.Steps {
		if sc.Steps[i].Kind == StepInput {
			typed = &sc.Steps[i]
		}
	}
	require.NotNil(t, typed, "%+v", sc.Steps)
	assert.Equal(t, `main >> role=textbox[name="Widget name"]`, typed.Selector)
	assert.Equal(t, "Gear", typed.Value)

	sc.Steps[0].Assertions = append(sc.Steps[0].Assertions, Assertion{Selector: "#list[data-loaded] li", Type: AssertPresent})
	last := &sc.Steps[len(sc.Steps)-1]
	last.Assertions = append(last.Assertions, Assertion{Selector: "#added", Type: AssertText, Expect: "Added Gear"})

	store := NewStore(t.TempDir())
	require.NoError(t, store.SaveScenario(sc))
	load := func() *Scenario {
		s, err := store.LoadScenario("widgets")
		require.NoError(t, err)
		return s
	}
	auth, err := ResolveAuth(AuthInput{HeaderEnv: map[string]string{"Authorization": "WIDGETS_TOKEN"}}, sc.BaseURL, "",
		envOf(map[string]string{"WIDGETS_TOKEN": "Bearer " + app.token}))
	require.NoError(t, err)

	// A replay that fails at its last step (the mutation's recording
	// dropped) saves no DOM baseline, not even for the steps that passed
	// and captured one, and the miss names the operation.
	broken := load()
	var keptRecs []Recording
	for _, r := range broken.Recordings {
		if op, _ := GraphQLOperation(r.RequestBody); op != "AddWidget" {
			keptRecs = append(keptRecs, r)
		}
	}
	broken.Recordings = keptRecs
	rp := NewDriver("")
	rp.StepErrorsFail, rp.NoSandbox = true, NoSandboxFromEnv()
	rep, err := rp.RunSeed(context.Background(), broken, "")
	require.NoError(t, err)
	t.Logf("broken replay: %+v", rep.Seeds[0])
	assert.False(t, rep.Seeds[0].Passed)
	assert.Contains(t, strings.Join(rep.Seeds[0].Failures, "\n"), "(GraphQL AddWidget)")
	assert.Zero(t, rep.BaselineCaptured, "a failed run captures no baseline")
	assert.Positive(t, rep.BaselineWithheld, "the steps before the failure captured skeletons, withheld")
	for _, st := range broken.Steps {
		assert.Empty(t, st.DOMSkeleton, "step %d: a failed run leaves no baseline", st.Index)
	}

	// The live lane without credentials fails saying 401.
	noAuth := NewDriver("")
	noAuth.Live, noAuth.StepErrorsFail, noAuth.NoSandbox = true, true, NoSandboxFromEnv()
	rep, err = noAuth.RunSeed(context.Background(), load(), "")
	require.NoError(t, err)
	assert.False(t, rep.Seeds[0].Passed)
	assert.Contains(t, strings.Join(rep.Seeds[0].Failures, "\n"), "answered 401 Unauthorized")

	// compare, backend up: the live lane signs in with the header; both
	// lanes pass every run, and the abort is a note in the replay lane.
	saved := load()
	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.NoSandbox, live.Auth = true, true, NoSandboxFromEnv(), auth
	rp = NewDriver("")
	rp.StepErrorsFail, rp.NoSandbox, rp.Auth = true, NoSandboxFromEnv(), auth
	c, err := Compare(context.Background(), saved, 3, live, rp, nil)
	require.NoError(t, err)
	for _, r := range c.Runs {
		t.Logf("%s %d: passed=%v %dms failures=%v notes=%v", r.Lane, r.Index, r.Passed, r.DurationMs, r.Failures, r.Notes)
		for _, s := range append(append([]string(nil), r.Failures...), r.Notes...) {
			assert.NotContains(t, s, app.token, "no credential in a result")
		}
	}
	assert.Empty(t, c.NoValidComparison)
	assert.Equal(t, 3, c.Live.Passes, "live passes every run")
	assert.Equal(t, 3, c.Replay.Passes, "replay passes every run")
	assert.Positive(t, c.BaselineCaptured)
	assert.GreaterOrEqual(t, app.adds.Load(), int64(4), "the live lane added widgets: the list grew")
	for _, r := range c.Runs {
		if r.Lane == "replay" {
			assert.Contains(t, strings.Join(r.Notes, "\n"), "was canceled by the page")
		}
	}

	// The backend goes down; a static server keeps the front end.
	static := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/app.js" {
			w.Header().Set("Content-Type", "application/javascript")
			_, _ = io.WriteString(w, widgetsJS)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(static.Close)
	app.srv.Close()
	adds := app.adds.Load()
	rp.StaticBaseURL = static.URL
	rep, err = rp.RunSeed(context.Background(), saved, "")
	require.NoError(t, err)
	seed := rep.Seeds[0]
	t.Logf("replay, backend down: passed=%v failures=%v notes=%v crashes=%v", seed.Passed, seed.Failures, seed.Notes, rep.Crashes)
	assert.True(t, seed.Passed && len(rep.Crashes) == 0, "replay with the backend down")
	assert.Contains(t, strings.Join(seed.Notes, "\n"), "(GraphQL ListWidgets)")
	assert.Equal(t, adds, app.adds.Load())
}
