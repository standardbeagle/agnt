//go:build chromee2e

package replaytest

// End-to-end coverage for the defects dogfooding replaytest on a Next.js app
// exposed, in a real browser:
//
//   - transport: the app's CSP (default-src 'self'; worker-src 'self') forbids
//     the blob worker the in-page bundle used; replay now answers over CDP
//     Fetch and serves documents too, so it runs with the app server stopped;
//   - submit: a React-style form (one submit listener on the root that calls
//     preventDefault, then fetch) submitted by clicking its button is one step,
//     replayed through the page's handler, once;
//   - order: a field typed and submitted within the 300ms input debounce is
//     typed before the submit on replay;
//   - bodies: every response is gzip; the scenario holds decoded bodies;
//   - form bodies: a URLSearchParams sign-in posting a CSRF token from a JSON
//     endpoint replays after the token is redacted.
//
// The app is recorded through a real agnt proxy, with the proxy's replay
// recording and the page's interaction capture, then the app is stopped and
// the scenario replays with only a static server for /app.js.

import (
	"bytes"
	"compress/gzip"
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
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

const strictCSP = "default-src 'self'; worker-src 'self'"

const csrfAppPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Worlds</title></head>
<body><div id="root">
<p id="who">Signed out</p>
<form id="signin-form" action="/api/auth/callback/dev" method="post">
  <input id="email" name="email" type="email">
  <button id="signin" type="submit" data-testid="signin">Sign in</button>
</form>
<form id="create-form" action="/api/worlds" method="post" hidden>
  <input id="title" name="title">
  <button id="create" type="submit" data-testid="create">Create world</button>
</form>
<ul id="worlds"></ul>
</div>
<script src="/app.js"></script>
</body></html>`

// csrfAppJS behaves like a React app: one submit listener on the root, which
// prevents the native post and fetches instead.
const csrfAppJS = `(function(){
var csrf = '';
fetch('/api/auth/csrf').then(function(r){ return r.json(); }).then(function(j){
  csrf = j.csrfToken; document.getElementById('signin').setAttribute('data-ready', '1');
});
document.getElementById('root').addEventListener('submit', function(e){
  e.preventDefault();
  if (e.target.id === 'signin-form') {
    var body = new URLSearchParams({email: document.getElementById('email').value, csrfToken: csrf, callbackUrl: location.href, json: 'true'});
    fetch('/api/auth/callback/dev', {method: 'POST', body: body})
      .then(function(r){ if (!r.ok) throw new Error('sign-in HTTP ' + r.status); return fetch('/api/session'); })
      .then(function(r){ return r.json(); })
      .then(function(s){
        document.getElementById('who').textContent = 'Signed in as ' + s.user.email;
        document.getElementById('who').setAttribute('data-signed-in', '1');
        document.getElementById('create-form').hidden = false;
      })
      .catch(function(err){ document.getElementById('who').textContent = 'Failed: ' + err.message; });
  } else if (e.target.id === 'create-form') {
    fetch('/api/worlds', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({title: document.getElementById('title').value})})
      .then(function(r){ if (!r.ok) throw new Error('create HTTP ' + r.status); return r.json(); })
      .then(function(w){
        var li = document.createElement('li'); li.id = 'world-created'; li.textContent = w.title;
        document.getElementById('worlds').appendChild(li);
      })
      .catch(function(err){ document.getElementById('who').textContent = 'Failed: ' + err.message; });
  }
});
})();`

type csrfApp struct {
	srv      *httptest.Server
	creates  atomic.Int64
	sessions atomic.Int64
}

func writeGzip(w http.ResponseWriter, r *http.Request, ct, body string) {
	w.Header().Set("Content-Type", ct)
	if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		_, _ = io.WriteString(w, body)
		return
	}
	var b bytes.Buffer
	gz := gzip.NewWriter(&b)
	_, _ = io.WriteString(gz, body)
	_ = gz.Close()
	w.Header().Set("Content-Encoding", "gzip")
	_, _ = w.Write(b.Bytes())
}

func startCSRFApp(t *testing.T) *csrfApp {
	t.Helper()
	app := &csrfApp{}
	token := make([]byte, 16)
	_, _ = rand.Read(token)
	csrf := hex.EncodeToString(token)
	app.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/":
			w.Header().Set("Content-Security-Policy", strictCSP)
			writeGzip(w, r, "text/html; charset=utf-8", csrfAppPage)
		case r.URL.Path == "/app.js":
			writeGzip(w, r, "application/javascript", csrfAppJS)
		case r.URL.Path == "/api/auth/csrf":
			writeGzip(w, r, "application/json", `{"csrfToken":"`+csrf+`"}`)
		case r.URL.Path == "/api/auth/callback/dev" && r.Method == http.MethodPost:
			_ = r.ParseForm()
			if r.PostForm.Get("csrfToken") != csrf || r.PostForm.Get("email") == "" {
				http.Error(w, `{"error":"bad csrf"}`, http.StatusForbidden)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "session", Value: "PLANTED-session-" + csrf, Path: "/", HttpOnly: true})
			writeGzip(w, r, "application/json", `{"url":"`+r.PostForm.Get("callbackUrl")+`"}`)
		case r.URL.Path == "/api/session":
			app.sessions.Add(1)
			writeGzip(w, r, "application/json", `{"user":{"email":"test@example.com"}}`)
		case r.URL.Path == "/api/worlds" && r.Method == http.MethodPost:
			app.creates.Add(1)
			var in struct{ Title string }
			_ = json.NewDecoder(r.Body).Decode(&in)
			writeGzip(w, r, "application/json", fmt.Sprintf(`{"id":"wld_8f3k2m9q","title":%q}`, in.Title))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(app.srv.Close)
	return app
}

// recordCSRFApp signs in and creates a world through the proxy, and returns
// the interaction log of that window and the proxy's replay recording.
func recordCSRFApp(t *testing.T, ps *proxy.ProxyServer) ([]proxy.LogEntry, *proxy.ReplayRecording) {
	t.Helper()
	contentURL := "http://" + ps.ListenAddr + "/?__devtool_frame=f1"
	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("no-sandbox", true), chromedp.Flag("disable-gpu", true))...)
	t.Cleanup(cancelAlloc)
	ctx, cancel := chromedp.NewContext(alloc)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 60*time.Second)
	t.Cleanup(tcancel)

	// agnt's runtime config is an inline script, which this CSP blocks; the
	// Next.js app this stands in for allows inline scripts. The recording
	// browser bypasses the CSP; the replay browser below does not.
	require.NoError(t, chromedp.Run(ctx, page.SetBypassCSP(true)))
	require.NoError(t, ps.StartReplayRecording("worlds"))
	windowStart := time.Now()
	var who, created string
	require.NoError(t, chromedp.Run(ctx,
		chromedp.Navigate(contentURL),
		chromedp.WaitVisible(`#signin[data-ready]`, chromedp.ByQuery),
		chromedp.Sleep(500*time.Millisecond), // the interaction socket connects
		chromedp.SendKeys(`#email`, "test@example.com", chromedp.ByQuery),
		chromedp.Click(`#signin`, chromedp.ByQuery),
		chromedp.WaitVisible(`#who[data-signed-in]`, chromedp.ByQuery),
		chromedp.Text(`#who`, &who, chromedp.ByQuery),
		// Type and submit within the input debounce: the page records the
		// input after the click unless it stamps and flushes.
		chromedp.SendKeys(`#title`, "RT world", chromedp.ByQuery),
		chromedp.Click(`#create`, chromedp.ByQuery),
		chromedp.WaitVisible(`#world-created`, chromedp.ByQuery),
		chromedp.Text(`#world-created`, &created, chromedp.ByQuery),
	))
	require.Equal(t, "Signed in as test@example.com", who)
	require.Equal(t, "RT world", created)
	// The page sends interactions 10 to a batch, a batch a second, and every
	// keystroke is one: wait until the last action has reached the proxy.
	require.Eventually(t, func() bool {
		for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
			if e.Type == proxy.LogTypeInteraction && e.Interaction != nil && e.Interaction.EventType == "submit" &&
				strings.Contains(e.Interaction.Target.Selector, "create") {
				return true
			}
		}
		return false
	}, 20*time.Second, 200*time.Millisecond, "the create submit reaches the proxy")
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

func TestE2E_ReplayFetch_StrictCSPGzipFormsAndCSRF(t *testing.T) {
	skipWithoutChrome(t)
	app := startCSRFApp(t)
	ps := startRecordingProxy(t, app.srv.URL)
	entries, capture := recordCSRFApp(t, ps)

	sc := Assemble("worlds", app.srv.URL, entries, capture)
	stats := Redact(sc, RedactRules{})
	t.Logf("redacted: %s", stats)
	dump, _ := json.MarshalIndent(sc, "", "  ")
	t.Logf("scenario:\n%s", dump)

	// Bodies: decoded, whole, never a placeholder; documents recorded; the
	// static script not recorded.
	keys := map[string]bool{}
	for _, r := range sc.Recordings {
		keys[r.Kind+" "+r.Match.Method+" "+r.Match.Path] = true
		body := sc.Blobs[r.BodyRef]
		assert.Empty(t, r.Unreplayable, "%s %s", r.Match.Method, r.Match.Path)
		assert.NotContains(t, body, "not captured")
		assert.NotContains(t, r.Headers, "Content-Encoding")
	}
	assert.True(t, keys["document GET /"], "the document is recorded: %v", keys)
	assert.False(t, keys[" GET /app.js"] || keys["data GET /app.js"], "a static script is not recorded: %v", keys)
	assert.Positive(t, capture.StaticSkipped)
	assert.True(t, keys["data POST /api/auth/callback/dev"] && keys["data POST /api/worlds"], "%v", keys)

	// Submit and order: one submit step per form, naming its button, with
	// the typed title before the create submit.
	var kinds []string
	titleAt, createAt := -1, -1
	for i, s := range sc.Steps {
		kinds = append(kinds, string(s.Kind)+" "+s.Selector)
		if s.Kind == StepInput && strings.Contains(s.Selector, "title") {
			titleAt = i
			assert.Equal(t, "RT world", s.Value)
		}
		if s.Kind == StepSubmit && strings.Contains(s.Selector, "create-form") {
			createAt = i
			assert.Contains(t, s.Submitter, "create")
		}
		assert.False(t, s.Kind == StepClick && strings.Contains(s.Selector, "create"), "the create click is part of its submit step: %v", kinds)
	}
	assert.True(t, titleAt >= 0 && createAt > titleAt, "the title is typed before the submit: %v", kinds)

	// Save and load, as replay does.
	store := NewStore(t.TempDir())
	require.NoError(t, store.SaveScenario(sc))
	saved, err := store.LoadScenario("worlds")
	require.NoError(t, err)

	// A static server for the front end; the app server stops.
	static := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/app.js" {
			writeGzip(w, r, "application/javascript", csrfAppJS)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(static.Close)
	app.srv.Close()
	creates, sessions := app.creates.Load(), app.sessions.Load()

	// The last step checks the world appears, from the replayed response.
	last := &saved.Steps[len(saved.Steps)-1]
	last.Assertions = append(last.Assertions, Assertion{Selector: "#world-created", Type: AssertText, Expect: "RT world"})

	replay := NewDriver("")
	replay.StepErrorsFail = true
	replay.NoSandbox = NoSandboxFromEnv()
	replay.StaticBaseURL = static.URL
	rep, err := replay.RunSeed(context.Background(), saved, "")
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	assert.True(t, rep.Seeds[0].Passed && len(rep.Crashes) == 0, "replay with the app stopped and a strict CSP: %+v crashes %+v", rep.Seeds, rep.Crashes)
	assert.Equal(t, creates, app.creates.Load())
	assert.Equal(t, sessions, app.sessions.Load())
	t.Logf("replay: %dms", rep.Seeds[0].DurationMs)

	if p := os.Getenv("AGNT_REPLAY_FETCH_E2E_OUT"); p != "" {
		_ = os.WriteFile(p, dump, 0o644)
	}
}

const missPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Miss</title></head><body>
<p id="data">waiting</p>
<form id="f" action="/submit" method="post"><input name="q" value="x"><button id="go">Go</button></form>
<script>
fetch('/api/missing').then(function(r){ document.getElementById('data').textContent = 'status ' + r.status; })
  .catch(function(e){ document.getElementById('data').textContent = 'failed ' + e.message; });
</script></body></html>`

// A request replay has no recording for, a data call or a native form post
// (a document), is answered at once and fails the run by name; the run never
// waits on it.
func TestE2E_ReplayFetch_UnmatchedRequestsFailFast(t *testing.T) {
	skipWithoutChrome(t)
	sc := &Scenario{
		Name: "miss", Version: ScenarioVersion, BaseURL: "http://127.0.0.1:9", // nothing listens there
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#data", Type: AssertText, Expect: "status 599"}}},
			{Index: 1, Kind: StepSubmit, Selector: "#f"},
		},
		Recordings: []Recording{{Kind: KindDocument, Match: MatchKey{Method: "GET", Path: "/"}, Status: 200,
			Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "doc", Hits: 1}},
		Blobs: map[string]string{"doc": missPage},
	}
	d := NewDriver("")
	d.NoSandbox = NoSandboxFromEnv()
	start := time.Now()
	rep, err := d.RunSeed(context.Background(), sc, "")
	elapsed := time.Since(start)
	require.NoError(t, err)
	require.Len(t, rep.Seeds, 1)
	seed := rep.Seeds[0]
	t.Logf("failures: %v (%s)", seed.Failures, elapsed)
	assert.False(t, seed.Passed)
	joined := strings.Join(seed.Failures, "\n")
	assert.Contains(t, joined, "unmatched data request GET http://127.0.0.1:9/api/missing")
	assert.Contains(t, joined, "unmatched document request POST http://127.0.0.1:9/submit")
	assert.Less(t, elapsed, 20*time.Second, "an unmatched request never makes the run wait out a timeout")
}
