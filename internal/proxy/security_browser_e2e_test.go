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
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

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
