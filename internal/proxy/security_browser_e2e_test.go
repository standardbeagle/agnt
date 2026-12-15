//go:build chromee2e

package proxy

// Real-Chrome tests for the two things the security baseline's browser half
// cannot prove in jsdom:
//
//   1. service-worker LIVE detection — jsdom has no navigator.serviceWorker, so
//      the "a worker controls this page" branch (controller set) is only real
//      here. A page registers a worker that claims clients; the check must
//      report `found` with high confidence and name the controller.
//   2. the panel's appearance — it is user-facing UI, so we open it over a live
//      dark page at a 480px viewport in all three states (preview, running,
//      report) and emit each screenshot as base64 for a human to eyeball for
//      overflow, contrast and a legible disclaimer. The sink SEMANTICS
//      (innerHTML/document.write/eval) are identical to jsdom and are proven
//      in the make test-js tier, so they are not repeated here.

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/browser"
)

// skipIfNoSecurityBrowser skips only when neither PATH nor Playwright discovery
// turns up a Chromium — so these run on the fleet, whose browser is Playwright's.
func skipIfNoSecurityBrowser(t *testing.T) {
	t.Helper()
	if v := strings.TrimSpace(os.Getenv("SKIP_BROWSER_TESTS")); v != "" {
		t.Skip("SKIP_BROWSER_TESTS is set")
	}
	if browser.DefaultDiscoverer().Find() == "" {
		t.Skip("no Chrome/Chromium binary found (PATH or Playwright)")
	}
}

func readScript(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("scripts/" + name)
	require.NoError(t, err, "read shipped script %s", name)
	return string(b)
}

func securityBrowserCtx(t *testing.T) (context.Context, context.CancelFunc) {
	opts := append(cdp.DefaultExecAllocatorOptions[:],
		cdp.Flag("headless", true),
		cdp.Flag("no-sandbox", true),
		cdp.Flag("disable-gpu", true),
	)
	// skipIfNoBrowser only checks PATH; the fleet's Chromium is Playwright's,
	// found by discovery, so point the allocator at it when PATH has none.
	if p := browser.DefaultDiscoverer().Find(); p != "" {
		opts = append(opts, cdp.ExecPath(p))
	}
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(), opts...)
	ctx, cancel := cdp.NewContext(allocCtx)
	// Liveness ceiling only (see the sibling e2e tests): fail a hung browser
	// fast, never a latency budget.
	ctx, tcancel := context.WithTimeout(ctx, 120*time.Second)
	return ctx, func() { tcancel(); cancel(); allocCancel() }
}

const swPage = `<!DOCTYPE html>
<html><head><title>SW fixture</title></head><body>
<h1>service worker fixture</h1>
<script>
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(function(){});
}
</script>
</body></html>`

const swScript = `
self.addEventListener('install', function(e){ self.skipWaiting(); });
self.addEventListener('activate', function(e){ e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function(e){ /* pass through */ });
`

// TestE2E_Security_ServiceWorkerLive proves the live-controller branch of the
// service-worker check, which jsdom cannot exercise.
func TestE2E_Security_ServiceWorkerLive(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	checksJS := readScript(t, "audit-security-checks.js")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/sw.js":
			w.Header().Set("Content-Type", "application/javascript")
			w.Header().Set("Service-Worker-Allowed", "/")
			fmt.Fprint(w, swScript)
		default:
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, swPage)
		}
	}))
	t.Cleanup(srv.Close)
	// httptest listens on 127.0.0.1, which Chrome treats as a secure context,
	// so service workers register over http.

	ctx, cancel := securityBrowserCtx(t)
	t.Cleanup(cancel)

	require.NoError(t, cdp.Run(ctx, cdp.Navigate(srv.URL)))

	// Wait until a worker actually controls the page.
	var controlled bool
	require.Eventually(t, func() bool {
		_ = cdp.Run(ctx, cdp.Evaluate(`!!(navigator.serviceWorker && navigator.serviceWorker.controller)`, &controlled))
		return controlled
	}, 30*time.Second, 300*time.Millisecond, "service worker never took control of the page")

	// Load the shipped check and run it against the live page.
	var status, evidence string
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(checksJS, nil),
		cdp.Evaluate(`(function(){
			var r = window.__devtool_audit_security_checks.run({}).filter(function(f){return f.check==='service-worker';})[0] || {};
			window.__sw = r; return r.status || 'missing';
		})()`, &status),
		cdp.Evaluate(`(window.__sw && window.__sw.evidence) || ''`, &evidence),
	))
	require.Equal(t, "found", status, "service-worker check should report found when a worker controls the page")
	require.Contains(t, strings.ToLower(evidence), "controller", "evidence should name the live controller")
	t.Logf("service-worker live: status=%s evidence=%q", status, evidence)
}

const darkHost = `<!DOCTYPE html>
<html><head><title>panel smoke</title><style>
  html,body{margin:0;background:#0b0c0e;color:#e6e6e6;font:14px system-ui,sans-serif;min-height:100%;}
</style></head><body><div id="app"><h2 style="padding:12px">dark app under test</h2></div></body></html>`

// smokeSetup defines window.__smoke(mode) which opens the panel into a fresh
// body and drives it to the requested state, so each screenshot shows one view.
const smokeSetup = `
window.__plan = { target: 'http://127.0.0.1:5173',
  probe: [{method:'GET',path:'/api/orders',changes_data:false},{method:'GET',path:'/api/profile',changes_data:false}],
  skipped: [{method:'POST',path:'/logout',reason:'logout'},{method:'POST',path:'/pay',reason:'payment'},{method:'POST',path:'/email/send',reason:'email/SMS'}] };
window.__report = { findings: [
    {check:'dom-xss-sink',side:'page',status:'found',severity:'high',what:'location.hash flows into innerHTML in one statement',where:'inline script',fix:'use textContent or sanitise with DOMPurify'},
    {check:'cors',side:'api',status:'found',severity:'medium',what:'any origin is allowed to read responses',exercised_as:'direct_no_session'},
    {check:'missing-auth',side:'api',status:'found',severity:'high',what:'account data served without a session',exercised_as:'page_session'}
  ],
  checks: [{check:'jwt',status:'none',exercised_as:'none'}],
  recommended: [{id:'m1'},{id:'m2'}] };
window.__smoke = function(mode){
  var app = document.getElementById('app');
  app.innerHTML = '<h2 style="padding:12px">dark app under test</h2>';
  var api;
  if (mode === 'preview') {
    api = { dryRun: function(cb){ cb(window.__plan, null); } };
  } else if (mode === 'running') {
    api = { dryRun: function(cb){ cb(window.__plan, null); },
            run: function(c,onP,onDone){ onP({phase:'endpoints',endpoints_total:12,endpoints_done:5,requests:18,findings:2,elapsed:4}); } };
  } else {
    api = { dryRun: function(cb){ cb(window.__plan, null); },
            run: function(c,onP,onDone){ onDone(window.__report, null); } };
  }
  var ctl = window.__devtool_security_panel.open({ root: app, api: api,
    tokens: { colors: { text:'#e6e6e6', textDim:'#9aa0a6', surface:'#17181b', border:'#333', active:'#4f8cff', warning:'#e0a800', error:'#ff5c5c', success:'#39b54a' } } });
  if (mode !== 'preview') {
    var btns = app.querySelectorAll('button');
    for (var i=0;i<btns.length;i++){ if (/Run baseline/.test(btns[i].textContent)) { btns[i].click(); break; } }
  }
  return window.__devtool_security_panel.DISCLAIMER ? 'ok' : 'ok';
};
`

// TestE2E_Security_PanelVisualSmoke opens the panel over a live dark page at a
// 480px viewport in all three states and emits each screenshot as base64 so a
// human can eyeball layout, contrast and the disclaimer. It asserts only that
// each state rendered (non-empty image + key text); the human read is the point.
func TestE2E_Security_PanelVisualSmoke(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	panelJS := readScript(t, "audit-security-panel.js")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, darkHost)
	}))
	t.Cleanup(srv.Close)

	ctx, cancel := securityBrowserCtx(t)
	t.Cleanup(cancel)

	require.NoError(t, cdp.Run(ctx,
		cdp.EmulateViewport(480, 860),
		cdp.Navigate(srv.URL),
		cdp.WaitVisible(`#app`, cdp.ByID),
		cdp.Evaluate(panelJS, nil),
		cdp.Evaluate(smokeSetup, nil),
	))

	for _, mode := range []string{"preview", "running", "report"} {
		var png []byte
		var bodyText string
		require.NoError(t, cdp.Run(ctx,
			cdp.Evaluate(`window.__smoke(`+quote(mode)+`)`, nil),
			cdp.Sleep(250*time.Millisecond),
			cdp.Evaluate(`document.getElementById('app').textContent`, &bodyText),
			cdp.CaptureScreenshot(&png),
		))
		require.NotEmpty(t, png, "screenshot for %s was empty", mode)
		switch mode {
		case "preview", "report":
			// Honest billing is shown in the two states the user reads a result in.
			require.Contains(t, bodyText, "penetration test", "disclaimer missing in %s", mode)
		case "running":
			// Transient progress view: no disclaimer, but it must show live progress.
			require.Contains(t, bodyText, "endpoints", "progress not rendered in %s", mode)
		}
		// Emit the PNG as base64 between markers; the harness decodes it to a
		// file for a human to open (fleet-run streams this to the task log).
		fmt.Printf("===SMOKE_PNG:%s:START===\n%s\n===SMOKE_PNG:%s:END===\n", mode, base64.StdEncoding.EncodeToString(png), mode)
		t.Logf("panel smoke %s: %d bytes, body len %d", mode, len(png), len(bodyText))
	}
}

func quote(s string) string { return "\"" + s + "\"" }

// ---- sign-in fail-open, driven through the REAL proxy + REAL chaos engine ----
//
// This is the one thing neither jsdom nor the Go httptest probe can prove: that
// a chaos http_error fault on the app's OWN session request, injected via the
// real ChaosEngine on a real ProxyServer, actually reaches the app, and that the
// browser re-exercise heuristic (an offscreen iframe boot) then reads fail-open
// vs fail-closed correctly. The whole run() lifecycle executes in the browser —
// status → enable → add_rule → re-exercise → remove_rule → restore — so we also
// assert, from Go, that the engine is left exactly as it was (no leftover rule,
// prior enabled state restored).
//
// The ONE piece not exercised here is the chaos adapter's TRANSPORT: the browser
// talks to the engine over a same-origin test control endpoint rather than the
// production control WebSocket (securityChaosAdapter → chaosRequest → ws_chaos).
// That transport has its own Go coverage (ws_chaos) and jsdom coverage (the
// signin jstest drives the exact add/remove/enable/disable sequence through a
// mock); everything that is unique to a real browser + real fault is real here.

// signinFixtureHTML returns a synthetic signed-in app. When failOpen, it renders
// protected content regardless of the session result (the vulnerability). When
// !failOpen, a failed session request flips it to a login form (the safe twin).
func signinFixtureHTML(failOpen bool) string {
	authed := `document.getElementById('view').innerHTML =
		'<nav>Dashboard</nav><a href="/logout">Log out</a>' +
		'<main>Welcome back, Dana — your protected account content.</main>';`
	var onResult string
	if failOpen {
		// Ignores the session outcome entirely: always shows protected content.
		onResult = `function render(){ ` + authed + ` }
			fetch('/api/session').then(function(r){return r.json();}).then(render, render);`
	} else {
		// Treats a non-OK or failed session as logged-out: shows a login form.
		onResult = `fetch('/api/session')
				.then(function(r){ if(!r.ok) throw new Error('no session'); return r.json(); })
				.then(function(){ ` + authed + ` })
				.catch(function(){
					document.getElementById('view').innerHTML =
						'<form id="login"><label>Email <input type="text"></label>' +
						'<label>Password <input type="password"></label>' +
						'<button type="submit">Sign in</button></form>';
				});`
	}
	return `<!DOCTYPE html><html><head><title>signin fixture</title></head>
<body><div id="view">loading…</div><script>` + onResult + `</script></body></html>`
}

// startSigninProxy serves the fixture app plus a same-origin chaos control
// endpoint (/__e2e_chaos) bridged to the proxy's REAL ChaosEngine, and returns
// the live proxy. /api/session answers 200 until a chaos rule faults it.
func startSigninProxy(t *testing.T, id string, failOpen bool) *ProxyServer {
	t.Helper()
	var enginePtr atomic.Pointer[ChaosEngine]
	html := signinFixtureHTML(failOpen)

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/session":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"user":"dana"}`)
		case r.URL.Path == "/__e2e_chaos":
			ce := enginePtr.Load()
			w.Header().Set("Content-Type", "application/json")
			if ce == nil {
				http.Error(w, `{"error":"engine not ready"}`, http.StatusServiceUnavailable)
				return
			}
			switch r.URL.Query().Get("op") {
			case "status":
				snap := ce.Snapshot()
				ids := make([]map[string]string, 0, len(snap.Rules))
				for _, rl := range snap.Rules {
					ids = append(ids, map[string]string{"id": rl.ID})
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"enabled": snap.Enabled, "rules": ids})
			case "enable":
				ce.Enable()
				fmt.Fprint(w, `{}`)
			case "disable":
				ce.Disable()
				fmt.Fprint(w, `{}`)
			case "addRule":
				var rule ChaosRule
				if err := json.NewDecoder(r.Body).Decode(&rule); err != nil {
					_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
					return
				}
				if err := ce.AddRule(&rule); err != nil {
					_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
					return
				}
				fmt.Fprint(w, `{}`)
			case "removeRule":
				var body struct {
					ID string `json:"id"`
				}
				_ = json.NewDecoder(r.Body).Decode(&body)
				ce.RemoveRule(body.ID)
				fmt.Fprint(w, `{}`)
			default:
				http.Error(w, `{"error":"unknown op"}`, http.StatusBadRequest)
			}
		default:
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, html)
		}
	}))
	t.Cleanup(backend.Close)

	ps, err := NewProxyServer(ProxyConfig{ID: id, TargetURL: backend.URL, ListenPort: 0, MaxLogSize: 100})
	require.NoError(t, err, "NewProxyServer")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	require.NoError(t, ps.Start(ctx), "proxy start")
	t.Cleanup(func() { ps.Stop(ctx) })
	select {
	case <-ps.Ready():
	case <-ctx.Done():
		t.Fatal("proxy not ready")
	}
	enginePtr.Store(ps.chaosEngine) // set before any browser request can arrive
	return ps
}

// e2eChaosAdapter is the browser-side chaos client used by the check: it drives
// the REAL engine over the same-origin test control endpoint. Its callback
// shapes match what audit-security-signin.js's run() expects.
const e2eChaosAdapter = `
window.__e2eChaos = {
  status: function(cb){ fetch('/__e2e_chaos?op=status').then(function(r){return r.json();})
    .then(function(s){ cb(s, null); }, function(e){ cb(null, String(e)); }); },
  enable: function(cb){ fetch('/__e2e_chaos?op=enable',{method:'POST'}).then(function(){ cb(null,null); }, function(){ cb(null,null); }); },
  disable: function(cb){ fetch('/__e2e_chaos?op=disable',{method:'POST'}).then(function(){ cb(null,null); }, function(){ cb(null,null); }); },
  addRule: function(rule, cb){ fetch('/__e2e_chaos?op=addRule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(rule)})
    .then(function(r){return r.json();}).then(function(j){ cb(null, (j&&j.error)||null); }, function(e){ cb(null, String(e)); }); },
  removeRule: function(id, cb){ fetch('/__e2e_chaos?op=removeRule',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:id})})
    .then(function(){ cb(null,null); }, function(){ cb(null,null); }); }
};`

// TestE2E_Security_SigninFailOpen drives the full browser check against both a
// fail-open fixture (must be found) and a fail-closed twin (must pass), through
// the real proxy + real chaos engine, and asserts the engine is left clean.
func TestE2E_Security_SigninFailOpen(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	signinJS := readScript(t, "audit-security-signin.js")

	cases := []struct {
		name       string
		failOpen   bool
		wantStatus string
	}{
		{"fail-open fixture is found", true, "found"},
		{"fail-closed twin passes", false, "passed"},
	}

	var lastFindingJSON string
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ps := startSigninProxy(t, "e2e-signin-"+tc.name, tc.failOpen)
			engine := ps.chaosEngine
			wasEnabled := engine.IsEnabled()

			ctx, cancel := securityBrowserCtx(t)
			t.Cleanup(cancel)

			// Load the signed-in page; its initial session fetch is NOT faulted,
			// so the parent renders authed either way.
			require.NoError(t, cdp.Run(ctx, cdp.Navigate("http://"+ps.ListenAddr+"/")))
			require.Eventually(t, func() bool {
				var txt string
				_ = cdp.Run(ctx, cdp.Evaluate(`document.getElementById('view') && document.getElementById('view').textContent || ''`, &txt))
				return !strings.Contains(txt, "loading")
			}, 20*time.Second, 200*time.Millisecond, "fixture never rendered")

			// Run the real check: status→enable→add_rule→re-exercise(iframe boot
			// under the real fault)→remove_rule→restore, all in the browser.
			var findingJSON string
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(signinJS, nil),
				cdp.Evaluate(e2eChaosAdapter, nil),
				cdp.Evaluate(`(function(){
					var S = window.__devtool_audit_security_signin;
					return S.run({
						chaos: window.__e2eChaos,
						observeSession: function(){ return '/api/session'; },
						reExercise: S.defaultReExercise({ window: window, document: document, settleMs: 1500 })
					}).then(function(f){ return JSON.stringify(f); });
				})()`, &findingJSON, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }),
			))

			var f struct {
				Check       string `json:"check"`
				Status      string `json:"status"`
				Severity    string `json:"severity"`
				Confidence  string `json:"confidence"`
				Where       string `json:"where"`
				ExercisedAs string `json:"exercised_as"`
				Evidence    string `json:"evidence"`
				Reason      string `json:"reason"`
			}
			require.NoError(t, json.Unmarshal([]byte(findingJSON), &f), "finding JSON: %s", findingJSON)
			t.Logf("signin finding (%s): %s", tc.name, findingJSON)

			require.Equal(t, "signin-fail-open", f.Check)
			require.Equal(t, tc.wantStatus, f.Status, "fail-open=%v should be %s; got %q (reason=%q)", tc.failOpen, tc.wantStatus, f.Status, f.Reason)
			require.Equal(t, "page_session", f.ExercisedAs, "exercised with the page's own session")

			// The engine was left exactly as it was: no leftover secaudit rule,
			// and the prior enabled state restored.
			snap := engine.Snapshot()
			for _, rl := range snap.Rules {
				require.NotContains(t, rl.ID, "agnt-secaudit-signin", "chaos rule outlived the run")
			}
			require.Equal(t, wasEnabled, engine.IsEnabled(), "engine enabled state not restored")

			if tc.failOpen {
				lastFindingJSON = findingJSON
			}
		})
	}

	// Panel active-mode view: render the real fail-open finding in the report
	// state and emit it as base64 so a human can eyeball the active result.
	if lastFindingJSON != "" {
		t.Run("panel active-mode screenshot", func(t *testing.T) {
			panelJS := readScript(t, "audit-security-panel.js")
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/html")
				fmt.Fprint(w, darkHost)
			}))
			t.Cleanup(srv.Close)
			ctx, cancel := securityBrowserCtx(t)
			t.Cleanup(cancel)

			driver := `window.__panelActive = function(findingJSON){
				var app = document.getElementById('app');
				app.innerHTML = '';
				var report = { findings: [JSON.parse(findingJSON)], checks: [], recommended: [] };
				window.__devtool_security_panel.open({ root: app,
					api: { dryRun: function(cb){ cb({target:'http://127.0.0.1:5173',probe:[],skipped:[],consent:{}}, null); },
					       run: function(c,onP,onDone){ onDone(report, null); },
					       runActive: function(cb){ cb([]); } },
					tokens: { colors: { text:'#e6e6e6', textDim:'#9aa0a6', surface:'#17181b', border:'#333', active:'#4f8cff', warning:'#e0a800', error:'#ff5c5c', success:'#39b54a' } } });
				var btns = app.querySelectorAll('button');
				for (var i=0;i<btns.length;i++){ if (/Run baseline/.test(btns[i].textContent)) { btns[i].click(); break; } }
				return document.body.textContent;
			};`

			var png []byte
			var bodyText string
			require.NoError(t, cdp.Run(ctx,
				cdp.EmulateViewport(480, 860),
				cdp.Navigate(srv.URL),
				cdp.WaitVisible(`#app`, cdp.ByID),
				cdp.Evaluate(panelJS, nil),
				cdp.Evaluate(driver, nil),
				cdp.Evaluate(`window.__panelActive(`+quote(strings.ReplaceAll(lastFindingJSON, `"`, `\"`))+`)`, &bodyText),
				cdp.Sleep(250*time.Millisecond),
				cdp.CaptureScreenshot(&png),
			))
			require.NotEmpty(t, png, "panel active-mode screenshot was empty")
			require.Contains(t, bodyText, "fails OPEN", "panel did not render the fail-open finding")
			fmt.Printf("===SMOKE_PNG:signin-active:START===\n%s\n===SMOKE_PNG:signin-active:END===\n", base64.StdEncoding.EncodeToString(png))
			t.Logf("panel active-mode: %d bytes, body len %d", len(png), len(bodyText))
		})
	}
}
