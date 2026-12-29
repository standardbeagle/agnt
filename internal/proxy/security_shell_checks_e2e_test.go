//go:build chromee2e

package proxy

// Real-shell coverage for every browser-side security check. Under the
// always-wrap model a top-level navigation to the proxy serves agnt's chrome
// shell (indicator, panel, control WebSocket) and the app runs in the content
// iframe. A check that reads `window`/`document` in the shell inspects agnt's
// own chrome, finds nothing, and reports a pass: an earlier version of the
// in-page wiring did exactly that, and every test that injected the check
// scripts into a bare page could not see it.
//
// Here the app plants one hole per check, all of them only in the app frame:
//   - service-worker:            an inline navigator.serviceWorker.register
//   - prototype-pollution:       a hand-rolled recursive merge with no key guard
//   - dom-xss-sink (passive):    location.hash → innerHTML in one statement
//   - sensitive-response-fields: bootstrap JSON carrying an accessToken
//   - dom-xss-sink (active):     the same hashchange handler, driven by the
//                                panel's in-page probe with an inert marker
// and each is found through the real shell: the indicator's Security action
// (the Tools menu entry) for the passive four, the real security panel with
// "Active in-page checks" ticked for the probe. signin-fail-open has its own
// real-shell file (security_signin_e2e_test.go).
//
// A negative control runs the same passive registry against the SHELL's own
// window and requires it to find none of the four, so the test fails if the
// action ever targets the shell again. The active probe's control is the app's
// own counter: the marker must reach the app frame's handler.
//
// The panel screenshots (preview, report) are taken through the same real
// shell and emitted between ===SMOKE_PNG:shell-…=== markers for a human read.

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

// plantedHolesHTML is a synthetic app. Each inline script is its own scan
// unit, so the merge script carries no guard word and the XSS statement keeps
// its source and sink together.
const plantedHolesHTML = `<!DOCTYPE html><html><head><title>planted holes</title>
<script type="application/json" id="__boot">{"user":"dana","session":{"accessToken":"synthetic-fixture-token-0001"}}</script>
</head><body>
<div id="view">Welcome back, Dana</div>
<div id="out"></div>
<script>
window.__swReady = false;
navigator.serviceWorker.register('/sw-scope/sw.js', { scope: '/sw-scope/' }).then(function(){ window.__swReady = true; });
</script>
<script>
function merge(target, source) {
  for (var key in source) {
    if (source[key] && typeof source[key] === 'object') { target[key] = target[key] || {}; merge(target[key], source[key]); }
    else { target[key] = source[key]; }
  }
  return target;
}
window.__settings = merge({}, { theme: { dark: true } });
</script>
<script>
window.__sinkHits = 0;
window.addEventListener('hashchange', function(){
  if (String(location.hash).indexOf('AGNTxss') >= 0) window.__sinkHits++
  document.getElementById('out').innerHTML = location.hash.slice(1)
});
</script>
</body></html>`

func startPlantedHolesApp(t *testing.T) *ProxyServer {
	t.Helper()
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/sw-scope/sw.js":
			w.Header().Set("Content-Type", "application/javascript")
			fmt.Fprint(w, `self.addEventListener('install', function(){ self.skipWaiting(); });`)
		case "/favicon.ico":
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, plantedHolesHTML)
		}
	}))
	t.Cleanup(backend.Close)

	ps, err := NewProxyServer(ProxyConfig{ID: "sec-shell-holes", TargetURL: backend.URL, ListenPort: 0, MaxLogSize: 1000})
	require.NoError(t, err)
	// Start's context is the proxy's lifetime: with a deadline here, a slow
	// Chrome start left every later request canceled (499).
	require.NoError(t, ps.Start(context.Background()))
	t.Cleanup(func() { ps.Stop(context.Background()) })
	select {
	case <-ps.Ready():
	case <-time.After(10 * time.Second):
		t.Fatal("proxy not ready")
	}
	return ps
}

func emitShellPNG(t *testing.T, ctx context.Context, name string) {
	t.Helper()
	var png []byte
	require.NoError(t, cdp.Run(ctx, cdp.CaptureScreenshot(&png)))
	require.NotEmpty(t, png, "screenshot %s was empty", name)
	fmt.Printf("===SMOKE_PNG:%s:START===\n%s\n===SMOKE_PNG:%s:END===\n", name, base64.StdEncoding.EncodeToString(png), name)
	t.Logf("shell smoke %s: %d bytes", name, len(png))
}

func TestE2E_Security_ShellChecks_PlantedHoles(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	ps := startPlantedHolesApp(t)
	ctx, cancel := securityBrowserCtx(t)
	t.Cleanup(cancel)

	// The real shell, with the app in the content frame and its worker
	// registered there.
	require.NoError(t, cdp.Run(ctx,
		cdp.EmulateViewport(1200, 900),
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){
			var f=document.getElementById('__devtool_content_frame'), c=f&&f.contentWindow;
			var v=c&&c.document&&c.document.getElementById('view');
			var I=window.__devtool_indicator_internal, core=window.__devtool_core;
			return !!(v && v.textContent.indexOf('Welcome') >= 0 && c.__swReady &&
				I && I.runAuditAction && I.openSecurityPanel &&
				window.__devtool_context && window.__devtool_context.role === 'chrome' &&
				core && core.isConnected());
		})()`, nil, cdp.WithPollingTimeout(30*time.Second)),
	))

	passiveChecks := []string{"service-worker", "prototype-pollution", "dom-xss-sink", "sensitive-response-fields"}

	t.Run("negative control: the same registry run in the shell finds none", func(t *testing.T) {
		var found []string
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			var R = window.__devtool_audit_security_checks;
			if (!R) return ['registry missing in the shell'];
			return R.run({ document: document, window: window })
				.filter(function(f){ return f.status === 'found'; })
				.map(function(f){ return f.check; });
		})()`, &found)))
		require.Empty(t, found, "the shell itself must hold none of the planted holes, or this test cannot tell shell from app")
	})

	t.Run("passive checks: the Security action finds every hole in the app frame", func(t *testing.T) {
		var types []string
		require.NoError(t, cdp.Run(ctx,
			cdp.Evaluate(`(function(){
				var I = window.__devtool_indicator_internal;
				var a = I.auditActions.filter(function(x){ return x.id === 'security'; })[0];
				I.runAuditAction(a);
				return true;
			})()`, nil),
			cdp.Poll(`(function(){
				var I = window.__devtool_indicator_internal;
				var at = (I.state.attachments || []).filter(function(a){ return a.type === 'audit' && a.data && a.data.auditType === 'security'; });
				return at.length ? Object.keys((at[0].data.result.raw || {}).issuesByType || {}) : null;
			})()`, &types, cdp.WithPollingTimeout(15*time.Second)),
		))
		sort.Strings(types)
		for _, id := range passiveChecks {
			require.Contains(t, types, id, "the Security action missed the planted %s hole (issue types: %v)", id, types)
		}
		// The attachment the user sees in the panel names the action.
		var label string
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			var at = window.__devtool_indicator_internal.state.attachments.filter(function(a){ return a.type === 'audit'; });
			return at.length ? at[0].label + ' | ' + at[0].summary : '';
		})()`, &label)))
		require.Contains(t, label, "Security")
		t.Logf("security attachment: %s", label)
	})

	t.Run("active sink probe: the panel run drives the app frame and reports the sink", func(t *testing.T) {
		var ok bool
		require.NoError(t, cdp.Run(ctx,
			cdp.Evaluate(`(function(){
				var I = window.__devtool_indicator_internal;
				if (I.state.attachments && I.clearAttachments) I.clearAttachments();
				window.__secWrap = I.openSecurityPanel();
				return !!window.__secWrap;
			})()`, &ok),
			cdp.Poll(`!!(window.__secWrap && window.__secWrap.querySelector('[data-consent="in_page"]'))`, nil, cdp.WithPollingTimeout(20*time.Second)),
			cdp.Sleep(300*time.Millisecond),
		))
		emitShellPNG(t, ctx, "shell-preview")

		// Trace what the in-page phase did, for the failure message.
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			window.__trace = [];
			var app = document.getElementById('__devtool_content_frame').contentWindow;
			var A = app.__devtool_audit_security_active || window.__devtool_audit_security_active;
			var origA = A.runActive;
			A.runActive = function(o){ window.__trace.push('probe start (app window: ' + (o.window === app) + ')');
				return origA(o).then(function(r){ window.__trace.push('probe hits: ' + JSON.stringify(r && r.hits)); return r; }); };
			var S = window.__devtool_audit_security_signin, origS = S.run;
			S.run = function(o){ window.__trace.push('signin start');
				return origS(o).then(function(f){ window.__trace.push('signin: ' + JSON.stringify(f)); return f; }); };
			return true;
		})()`, nil)))
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			var box = window.__secWrap.querySelector('[data-consent="in_page"]');
			box.checked = true; box.dispatchEvent(new Event('change'));
			var run = [].slice.call(window.__secWrap.querySelectorAll('button')).filter(function(b){ return /Run baseline/.test(b.textContent); })[0];
			run.click();
			return true;
		})()`, &ok)))

		var text string
		require.NoError(t, cdp.Run(ctx,
			cdp.Poll(`(function(){
				var t = window.__secWrap && window.__secWrap.textContent || '';
				return t.indexOf('Security baseline — report') >= 0 ? t : '';
			})()`, &text, cdp.WithPollingTimeout(60*time.Second)),
			cdp.Sleep(300*time.Millisecond),
		))
		emitShellPNG(t, ctx, "shell-report")

		var trace []string
		_ = cdp.Run(ctx, cdp.Evaluate(`window.__trace || []`, &trace))
		st0 := secaudit.RunStatusOf(ps.ID)
		if st0.Report != nil {
			t.Logf("run stopped=%q limits=%q", st0.Report.Stopped, st0.Report.Limits)
		}
		t.Logf("in-page trace: %q", trace)
		require.Contains(t, text, "An inert marker driven through the page", "the report has no live sink finding: %s", text)
		var hits int
		var hash string
		require.NoError(t, cdp.Run(ctx,
			cdp.Evaluate(`document.getElementById('__devtool_content_frame').contentWindow.__sinkHits`, &hits),
			cdp.Evaluate(`document.getElementById('__devtool_content_frame').contentWindow.location.hash`, &hash),
		))
		require.Positive(t, hits, "the marker never reached the app frame's own handler: the probe drove some other window")
		require.False(t, strings.Contains(hash, "AGNTxss"), "the probe left its marker in the app's hash: %q", hash)

		st := secaudit.RunStatusOf(ps.ID)
		require.Equal(t, secaudit.RunDone, st.State, "the run is still open after the report")
		require.False(t, hasRunRule(ps), "a run-owned rule outlived the run")
	})
}
