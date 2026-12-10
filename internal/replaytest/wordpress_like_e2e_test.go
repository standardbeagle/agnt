//go:build chromee2e

package replaytest

// A logged-in WordPress-style admin flow, recorded through the real proxy in
// a real browser, without pauses, then replayed with the backend stopped and
// compared live against replay.
//
// The app is synthetic (wpLikeApp): wp-login.php posts and redirects into an
// admin page whose inline script carries the REST root and nonce the way
// wp_localize_script writes them ({"root":"http:\/\/127.0.0.1:PORT\/wp-json\/",
// "nonce":"…"}), calls the REST API with X-WP-Nonce, and calls admin-ajax.php
// twice with different actions; the settings form posts with a _wpnonce and
// redirects to settings-updated. It covers, end to end:
//   - every step is recorded, including the ones that leave the page
//     (interactions beaconed before unload);
//   - the REST call goes through the proxy and is recorded (the inline
//     script's escaped origin is rewritten);
//   - the two admin-ajax calls get their own answers at replay, though the
//     page makes them in the other order there (query values matched);
//   - nothing recorded is left unused;
//   - the live lane logs in through its own steps, with the password from
//     field_env, and both lanes pass every compare run.

import (
	"context"
	"crypto/rand"
	"encoding/hex"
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

const (
	wpUser     = "editor"
	wpPassword = "correct-horse-battery"
)

type wpLikeApp struct {
	srv *httptest.Server

	mu       sync.Mutex
	sessions map[string]string // login cookie -> nonce
	title    string
	ajax     []string // actions in the order they arrived
}

func randHex(t *testing.T, n int) string {
	b := make([]byte, n)
	_, err := rand.Read(b)
	require.NoError(t, err)
	return hex.EncodeToString(b)
}

const wpLoginPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Log In</title></head>
<body class="login">
<h1>Log In</h1>
%s
<form name="loginform" id="loginform" action="%s/wp-login.php" method="post">
<p><input type="text" name="log" id="user_login" autocomplete="username"></p>
<p><input type="password" name="pwd" id="user_pass" autocomplete="current-password"></p>
<p><input type="submit" name="wp-submit" id="wp-submit" value="Log In"></p>
</form>
</body></html>`

const wpSettingsPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Demo Settings</title>
<script>var wpApiSettings = {"root":"%s\/wp-json\/","nonce":"%s","versionString":"wp\/v2\/"};
var ajaxurl = "\/wp-admin\/admin-ajax.php";</script>
</head>
<body class="wp-admin">
<h1>Demo Settings</h1>
%s
<p id="status">…</p>
<p id="a">…</p>
<p id="b">…</p>
<form method="post" action="%s/wp-admin/options.php" id="demo-form">
<input type="hidden" name="_wpnonce" value="%s">
<input type="hidden" name="_wp_http_referer" value="/wp-admin/admin.php?page=demo-settings">
<p><input type="text" name="demo_title" id="demo_title" value="%s"></p>
<p><input type="submit" name="submit" id="submit" value="Save Changes"></p>
</form>
<script>
document.addEventListener('DOMContentLoaded', function () {
  fetch(wpApiSettings.root + 'demo/v1/status', {credentials: 'same-origin', headers: {'X-WP-Nonce': wpApiSettings.nonce}})
    .then(function (r) { return r.json(); })
    .then(function (j) { var s = document.getElementById('status'); s.textContent = 'REST ' + j.status; if (j.status === 'ok') s.dataset.ok = '1'; });
  // Each answer goes to the slot of the action asked for: an answer
  // meant for the other action shows up in the wrong slot.
  function ajax(action) {
    return fetch(ajaxurl + '?action=' + action + '&_ajax_nonce=' + wpApiSettings.nonce, {credentials: 'same-origin'})
      .then(function (r) { return r.json(); })
      .then(function (j) { j.slot = action === 'demo_a' ? 'a' : 'b'; return j; });
  }
  // Two calls to one endpoint, in an order that differs between the
  // recording (through the proxy) and replay: a race, made deterministic.
  var order = window.__devtool_frame_id ? ['demo_a', 'demo_b'] : ['demo_b', 'demo_a'];
  ajax(order[0]).then(function (j1) {
    return ajax(order[1]).then(function (j2) {
      [j1, j2].forEach(function (j) {
        var el = document.getElementById(j.slot);
        el.textContent = j.data.from;
        el.dataset.from = j.data.from;
      });
    });
  });
});
</script>
</body></html>`

func startWPLikeApp(t *testing.T) *wpLikeApp {
	t.Helper()
	app := &wpLikeApp{sessions: map[string]string{}, title: ""} // empty, so the recording types into an empty field
	mux := http.NewServeMux()
	origin := func() string { return app.srv.URL }
	session := func(r *http.Request) (string, bool) {
		c, err := r.Cookie("wordpress_logged_in_demo")
		if err != nil {
			return "", false
		}
		app.mu.Lock()
		defer app.mu.Unlock()
		n, ok := app.sessions[c.Value]
		return n, ok
	}
	html := func(w http.ResponseWriter, body string) {
		w.Header().Set("Content-Type", "text/html; charset=UTF-8")
		_, _ = w.Write([]byte(body))
	}
	mux.HandleFunc("/wp-login.php", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			_ = r.ParseForm()
			if r.PostForm.Get("log") == wpUser && r.PostForm.Get("pwd") == wpPassword {
				tok, nonce := randHex(t, 16), randHex(t, 5)
				app.mu.Lock()
				app.sessions[tok] = nonce
				app.mu.Unlock()
				http.SetCookie(w, &http.Cookie{Name: "wordpress_logged_in_demo", Value: tok, Path: "/", HttpOnly: true})
				http.Redirect(w, r, origin()+"/wp-admin/admin.php?page=demo-settings", http.StatusFound)
				return
			}
			html(w, fmt.Sprintf(wpLoginPage, `<div id="login_error">The password you entered is incorrect.</div>`, origin()))
			return
		}
		html(w, fmt.Sprintf(wpLoginPage, "", origin()))
	})
	mux.HandleFunc("/wp-admin/admin.php", func(w http.ResponseWriter, r *http.Request) {
		nonce, ok := session(r)
		if !ok {
			http.Redirect(w, r, origin()+"/wp-login.php", http.StatusFound)
			return
		}
		msg := ""
		if r.URL.Query().Get("settings-updated") == "true" {
			msg = `<div id="message" class="updated"><p>Settings saved.</p></div>`
		}
		app.mu.Lock()
		title := app.title
		app.mu.Unlock()
		escOrigin := strings.ReplaceAll(origin(), "/", `\/`)
		html(w, fmt.Sprintf(wpSettingsPage, escOrigin, nonce, msg, origin(), nonce, title))
	})
	mux.HandleFunc("/wp-admin/options.php", func(w http.ResponseWriter, r *http.Request) {
		nonce, ok := session(r)
		_ = r.ParseForm()
		if !ok || r.Method != http.MethodPost || r.PostForm.Get("_wpnonce") != nonce {
			http.Error(w, "The link you followed has expired.", http.StatusForbidden)
			return
		}
		app.mu.Lock()
		app.title = r.PostForm.Get("demo_title")
		app.mu.Unlock()
		http.Redirect(w, r, origin()+"/wp-admin/admin.php?page=demo-settings&settings-updated=true", http.StatusFound)
	})
	mux.HandleFunc("/wp-admin/admin-ajax.php", func(w http.ResponseWriter, r *http.Request) {
		nonce, ok := session(r)
		q := r.URL.Query()
		if !ok || q.Get("_ajax_nonce") != nonce {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("-1"))
			return
		}
		action := q.Get("action")
		app.mu.Lock()
		app.ajax = append(app.ajax, action)
		app.mu.Unlock()
		slot := map[string]string{"demo_a": "a", "demo_b": "b"}[action]
		if slot == "" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte("0"))
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=UTF-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "data": map[string]string{"from": action}})
	})
	mux.HandleFunc("/wp-json/demo/v1/status", func(w http.ResponseWriter, r *http.Request) {
		nonce, ok := session(r)
		w.Header().Set("Content-Type", "application/json; charset=UTF-8")
		if !ok || r.Header.Get("X-WP-Nonce") != nonce {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"code":"rest_cookie_invalid_nonce","message":"Cookie check failed","data":{"status":403}}`))
			return
		}
		w.Header().Set("X-WP-Nonce", nonce)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	app.srv = httptest.NewServer(mux)
	t.Cleanup(app.srv.Close)
	return app
}

// recordWPLike drives the flow inside the proxy's content frame as fast as
// the browser goes: no pause between steps, only waits for what the next
// step needs.
func recordWPLike(t *testing.T, ps *proxy.ProxyServer) ([]proxy.LogEntry, *proxy.ReplayRecording) {
	t.Helper()
	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("no-sandbox", true), chromedp.Flag("disable-gpu", true))...)
	t.Cleanup(cancelAlloc)
	ctx, cancel := chromedp.NewContext(alloc)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 90*time.Second)
	t.Cleanup(tcancel)

	require.NoError(t, ps.StartReplayRecording("wp-like"))
	windowStart := time.Now()
	// frame re-reads the content iframe: each navigation inside it replaces
	// its document.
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
	in := func(n *cdp.Node) chromedp.QueryOption { return chromedp.FromNode(n) }

	require.NoError(t, chromedp.Run(ctx, chromedp.Navigate("http://"+ps.ListenAddr+"/wp-login.php")))
	f := frame(`#user_login`)
	require.NoError(t, chromedp.Run(ctx,
		chromedp.SendKeys(`#user_login`, wpUser, chromedp.ByQuery, in(f)),
		chromedp.SendKeys(`#user_pass`, wpPassword, chromedp.ByQuery, in(f)),
		chromedp.Click(`#wp-submit`, chromedp.ByQuery, in(f)),
	))
	f = frame(`#b[data-from]`)
	var status string
	require.NoError(t, chromedp.Run(ctx,
		chromedp.WaitVisible(`#status[data-ok]`, chromedp.ByQuery, in(f)),
		chromedp.Text(`#status`, &status, chromedp.ByQuery, in(f)),
	))
	require.Equal(t, "REST ok", status, "the REST call through the proxy carried the cookie and nonce")
	require.NoError(t, chromedp.Run(ctx,
		chromedp.SendKeys(`#demo_title`, "Fresh title", chromedp.ByQuery, in(f)),
		chromedp.Click(`#submit`, chromedp.ByQuery, in(f)),
	))
	f = frame(`#message`)
	require.NoError(t, chromedp.Run(ctx, chromedp.WaitVisible(`#b[data-from]`, chromedp.ByQuery, in(f))))

	// Delivery, not pacing: wait until both submits reached the proxy.
	require.Eventually(t, func() bool {
		n := 0
		for _, e := range ps.Logger().Query(proxy.LogFilter{}) {
			if e.Type == proxy.LogTypeInteraction && e.Interaction != nil && e.Interaction.EventType == "submit" && !e.Timestamp().Before(windowStart) {
				n++
			}
		}
		return n >= 2
	}, 20*time.Second, 100*time.Millisecond, "both form submits reach the proxy")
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

func stepWith(sc *Scenario, kind StepKind, selPart string) *Step {
	for i := range sc.Steps {
		if sc.Steps[i].Kind == kind && strings.Contains(sc.Steps[i].Selector, selPart) {
			return &sc.Steps[i]
		}
	}
	return nil
}

func TestE2E_ReplayWordPressLikeLoggedInFlow(t *testing.T) {
	skipWithoutChrome(t)
	app := startWPLikeApp(t)
	ps := startRecordingProxy(t, app.srv.URL)
	entries, capture := recordWPLike(t, ps)
	app.mu.Lock()
	recordedOrder := append([]string(nil), app.ajax...)
	app.ajax = nil
	app.mu.Unlock()
	require.Equal(t, []string{"demo_a", "demo_b", "demo_a", "demo_b"}, recordedOrder, "through the proxy the page asks a, then b")

	sc := Assemble("wp-like", app.srv.URL, entries, capture)
	Redact(sc, RedactRules{})
	keys := RecordingKeys(sc)
	var steps []string
	for _, s := range sc.Steps {
		steps = append(steps, fmt.Sprintf("%s %s %q", s.Kind, s.Selector, s.Value))
	}
	t.Logf("steps:\n  %s\nkeys:\n  %s", strings.Join(steps, "\n  "), strings.Join(keys, "\n  "))

	// Every step, including the two that left the page.
	user := stepWith(sc, StepInput, `name="log"`)
	pass := stepWith(sc, StepInput, `name="pwd"`)
	title := stepWith(sc, StepInput, "demo_title")
	require.NotNil(t, user, "the username was typed")
	require.NotNil(t, pass, "the password field was typed into")
	require.NotNil(t, title, "the settings field typed after the login navigation")
	assert.Equal(t, wpUser, user.Value)
	assert.Empty(t, pass.Value, "a password is never recorded")
	assert.Equal(t, "Fresh title", title.Value)
	var login, save *Step
	for i := range sc.Steps {
		s := &sc.Steps[i]
		if s.Kind != StepClick && s.Kind != StepSubmit {
			continue
		}
		switch {
		case strings.Contains(s.Selector, "loginform") || strings.Contains(s.Selector, "wp-submit"):
			login = s
		case strings.Contains(s.Selector, "demo-form") || s.Selector == "#submit":
			save = s
		}
	}
	require.NotNil(t, login, "the login submit is a step")
	require.NotNil(t, save, "the settings submit is a step")
	require.Less(t, login.Index, title.Index)
	require.Less(t, title.Index, save.Index)

	// The REST call went through the proxy and was recorded; both ajax
	// actions were.
	restKey, aKey, bKey := false, false, false
	for _, r := range sc.Recordings {
		switch {
		case r.Match.Path == "/wp-json/demo/v1/status":
			restKey = true
		case r.Match.Path == "/wp-admin/admin-ajax.php" && len(r.Match.Query["action"]) == 1:
			aKey = aKey || r.Match.Query["action"][0] == "demo_a"
			bKey = bKey || r.Match.Query["action"][0] == "demo_b"
		}
	}
	assert.True(t, restKey, "the REST call from the inline wpApiSettings root was recorded")
	assert.True(t, aKey && bKey, "each admin-ajax action has its recording")

	// No nonce or password survives redaction.
	saved, err := json.Marshal(sc)
	require.NoError(t, err)
	assert.NotContains(t, string(saved), wpPassword)
	app.mu.Lock()
	for _, n := range app.sessions {
		assert.NotContains(t, string(saved), n, "a session nonce")
	}
	app.mu.Unlock()

	// What each page must show: the REST answer, and each slot its own
	// action's answer.
	settingsChecks := []Assertion{
		{Selector: `#status[data-ok="1"]`, Type: AssertPresent},
		{Selector: `#a[data-from="demo_a"]`, Type: AssertPresent},
		{Selector: `#b[data-from="demo_b"]`, Type: AssertPresent},
	}
	login.Assertions = append(login.Assertions, settingsChecks...)
	save.Assertions = append(save.Assertions, append([]Assertion{{Selector: "#message", Type: AssertPresent}}, settingsChecks...)...)

	auth, err := ResolveAuth(AuthInput{FieldEnv: map[string]string{pass.Selector: "WPLIKE_PASSWORD"}}, sc.BaseURL, "",
		envOf(map[string]string{"WPLIKE_PASSWORD": wpPassword}))
	require.NoError(t, err)
	live := NewDriver("")
	live.Live, live.StepErrorsFail, live.NoSandbox, live.Auth = true, true, NoSandboxFromEnv(), auth
	replay := NewDriver("")
	replay.StepErrorsFail, replay.NoSandbox, replay.Auth = true, NoSandboxFromEnv(), auth

	// compare, backend up: the live lane logs in through its own steps.
	cmp, err := Compare(context.Background(), sc, 3, live, replay, nil)
	require.NoError(t, err)
	out, _ := json.MarshalIndent(cmp, "", "  ")
	t.Logf("comparison:\n%s", out)
	assert.Empty(t, cmp.NoValidComparison)
	assert.Equal(t, 3, cmp.Live.Passes, "every live run logs in and passes: %+v", cmp.Runs)
	assert.Equal(t, 3, cmp.Replay.Passes, "every replay run passes: %+v", cmp.Runs)
	assert.Empty(t, cmp.UnusedRecordings)
	app.mu.Lock()
	liveOrder := append([]string(nil), app.ajax...)
	app.mu.Unlock()
	assert.Contains(t, strings.Join(liveOrder, ","), "demo_b,demo_a", "outside the proxy the page asks b first")

	// Backend stopped: replay alone, every recording used.
	app.srv.Close()
	rep, err := replay.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	t.Logf("offline replay: %+v crashes %+v", rep.Seeds[0], rep.Crashes)
	assert.True(t, rep.Seeds[0].Passed && len(rep.Crashes) == 0, "replay with the backend stopped: %+v", rep.Seeds[0])
	assert.Empty(t, rep.UnusedRecordings)
	assert.Empty(t, rep.Seeds[0].Unused)

	// The live lane fails with the backend stopped: replay reached no server.
	lrep, err := live.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	assert.False(t, lrep.Seeds[0].Passed && len(lrep.Crashes) == 0)
}
