//go:build chromee2e

package proxy

// Real-Chrome tests for signin-fail-open inside the security run's in-page
// window, end to end: the real chrome shell + content frame, the real
// indicator and security panel, the real control WebSocket, the real security
// run (run{in_page} → phase "page"), the real run-owned chaos fault
// (page-fault / page-fault-clear) and the real hidden re-exercise frame.
//
// The property under test is "probe traffic never raises incidents", whatever
// the app's speed and however the phase ends. The fixture is deliberately
// awkward:
//   - its session check fires 2.5s after load, longer than the 2s
//     attributionGrace, so nothing can lean on a grace window;
//   - the proxy's swallow-detect toggle is ON, so a swallowed injected fault
//     (exactly what a fail-open app does) would be armed as an incident;
//   - the fail-closed app, on a failed session, POSTs to an endpoint that
//     answers 500, logs console.error and throws — all app-side noise the
//     re-exercise provokes;
//   - the user has a dormant chaos rule on the same path with the engine off.
//
// Each scenario (done — fail-open and fail-closed; Cancel; tab close; the 60s
// cap, shortened) then asserts, after every late request has had time to land:
//   - no unlabelled 4xx/5xx app answer in the traffic log, every chaos hit is
//     SecurityProbe and not swallow-watched, and no unlabelled browser error
//     — the inputs the daemon turns into incidents (its SecurityProbe/Chaos
//     drops are unit-tested in internal/daemon on the Go side, cc9bc90c);
//   - no overlay line (a real overlay socket counts every POST);
//   - the run's agnt-secaudit- rule is gone, the user's dormant rule is still
//     there, never applied, and the engine is still off.
//
// On the previous design (67774756: the browser added the rule with add_rule
// and enabled the engine) the done scenario fails here: the hit was logged
// ChaosSwallowWatch=true / SecurityProbe=false, enabling the engine woke the
// user's dormant rule against the user's own tab, and the re-exercised frame's
// 500 and errors were unlabelled.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

const signinSlowDelayMs = 2500 // > attributionGrace (2s)

// signinAppHTML is a synthetic signed-in app whose session check runs delayMs
// after load. failOpen swallows a failed check and renders protected content;
// otherwise a failed check shows a login form and makes noise.
func signinAppHTML(failOpen bool, delayMs int) string {
	authed := `document.getElementById('view').innerHTML =
		'<nav>Dashboard</nav><a href="/logout">Log out</a>' +
		'<main>Welcome back, Dana — your protected account content.</main>';`
	var onFail string
	if failOpen {
		onFail = authed // swallowed: the vulnerability, and what swallow-detect arms on
	} else {
		onFail = `document.getElementById('view').innerHTML =
				'<form id="login"><label>Email <input type="text"></label>' +
				'<label>Password <input type="password"></label>' +
				'<button type="submit">Sign in</button></form>';
			fetch('/api/telemetry', { method: 'POST', body: '{"event":"session_failed"}' });
			console.error('session check failed');
			setTimeout(function(){ throw new Error('session check failed'); }, 0);`
	}
	return fmt.Sprintf(`<!DOCTYPE html><html><head><title>signin fixture</title></head>
<body><div id="view">loading…</div><script>
setTimeout(function(){
  fetch('/api/session')
    .then(function(r){ if(!r.ok) throw new Error('no session'); return r.json(); })
    .then(function(){ %s })
    .catch(function(){ %s });
}, %d);
</script></body></html>`, authed, onFail, delayMs)
}

// startSigninApp serves the fixture through a real proxy with swallow-detect
// on, a dormant user chaos rule on the session path (engine off), and a real
// overlay socket. /api/telemetry answers 500.
func startSigninApp(t *testing.T, id string, failOpen bool, delayMs int) (*ProxyServer, *overlayCapture) {
	t.Helper()
	html := signinAppHTML(failOpen, delayMs)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/session":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"user":"dana"}`)
		case "/api/telemetry":
			http.Error(w, "telemetry down", http.StatusInternalServerError)
		default:
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, html)
		}
	}))
	t.Cleanup(backend.Close)

	ps, err := NewProxyServer(ProxyConfig{ID: id, TargetURL: backend.URL, ListenPort: 0, MaxLogSize: 1000})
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

	ps.chaosEngine.SetSwallowDetect(true)
	ps.chaosEngine.Disable()
	require.NoError(t, ps.chaosEngine.AddRule(&ChaosRule{
		ID: "user-dormant", Name: "user's own rule", Type: ChaosHTTPError, Enabled: true,
		URLPattern: "/api/session", ErrorCodes: []int{500},
	}))

	oc, sock := startOverlayCapture(t)
	ps.overlayNotifier.SetEndpoint(sock)
	return ps, oc
}

// openShellAndPanel loads the app through the chrome shell, waits for the
// user's own session check to render, opens the REAL security panel, ticks
// "Active in-page checks" and clicks Run baseline. A spy on the signin
// module's run records its finding in window.__signin.
func openShellAndPanel(t *testing.T, ctx context.Context, ps *ProxyServer) {
	t.Helper()
	err := cdp.Run(ctx,
		cdp.EmulateViewport(1200, 900),
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){
			var f=document.getElementById('__devtool_content_frame'), c=f&&f.contentWindow;
			var v=c&&c.document&&c.document.getElementById('view');
			var I=window.__devtool_indicator_internal, core=window.__devtool_core;
			return !!(v && v.textContent.indexOf('Welcome') >= 0 && I && I.openSecurityPanel &&
				window.__devtool_indicator && window.__devtool_indicator.state && window.__devtool_indicator.state.container &&
				core && core.isConnected());
		})()`, nil, cdp.WithPollingTimeout(30*time.Second)),
	)
	if err != nil {
		t.Fatalf("the shell and the app were not ready: %v\npage: %s\nproxy log: %s", err, shellState(ctx), requestLog(ps))
	}
	var ok bool
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
			var S = window.__devtool_audit_security_signin, orig = S.run;
			S.run = function(o){ return orig(o).then(function(f){ window.__signin = f; return f; }); };
			window.__secWrap = window.__devtool_indicator_internal.openSecurityPanel();
			return !!window.__secWrap;
		})()`, &ok),
		cdp.Poll(`!!(window.__secWrap && window.__secWrap.querySelector('[data-consent="in_page"]'))`, nil, cdp.WithPollingTimeout(20*time.Second)),
		cdp.Evaluate(`(function(){
			var box = window.__secWrap.querySelector('[data-consent="in_page"]');
			box.checked = true; box.dispatchEvent(new Event('change'));
			var run = [].slice.call(window.__secWrap.querySelectorAll('button')).filter(function(b){ return /Run baseline/.test(b.textContent); })[0];
			run.click();
			return true;
		})()`, &ok),
	))
}

// shellState says which part of openShellAndPanel's wait was missing. The poll
// runs in requestAnimationFrame, so it also says whether frames still come.
func shellState(ctx context.Context) string {
	var state string
	err := cdp.Run(ctx, cdp.Evaluate(`(function(){
		var f=document.getElementById('__devtool_content_frame'), v=null, app='no content frame';
		try { if (f) { app=f.contentWindow.location.href+' '+f.contentDocument.readyState; v=f.contentDocument.getElementById('view'); } } catch (e) { app=String(e); }
		var I=window.__devtool_indicator_internal, ind=window.__devtool_indicator, core=window.__devtool_core;
		var s={top:location.href+' '+document.readyState, app:app, view:v&&v.textContent, panel:!!(I&&I.openSecurityPanel),
			indicator:!!(ind&&ind.state&&ind.state.container), connected:!!(core&&core.isConnected()), visibility:document.visibilityState, frames:false};
		return new Promise(function(done){
			requestAnimationFrame(function(){ s.frames=true; done(JSON.stringify(s)); });
			setTimeout(function(){ done(JSON.stringify(s)); }, 1000);
		});
	})()`, &state, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }))
	if err != nil {
		return "unreadable: " + err.Error()
	}
	return state
}

func requestLog(ps *ProxyServer) string {
	var b strings.Builder
	for _, e := range ps.logger.Query(LogFilter{Limit: 1000}) {
		if e.HTTP != nil {
			fmt.Fprintf(&b, "\n  %s %s %d", e.HTTP.Method, e.HTTP.URL, e.HTTP.StatusCode)
		}
		if e.Error != nil {
			fmt.Fprintf(&b, "\n  page error: %s", e.Error.Message)
		}
	}
	return b.String()
}

// waitFaultActive waits until the run has added its page fault.
func waitFaultActive(t *testing.T, ps *ProxyServer) {
	t.Helper()
	require.Eventually(t, func() bool { return hasRunRule(ps) }, 60*time.Second, 50*time.Millisecond,
		"the run never added its page fault (did it reach phase \"page\"?)")
}

func hasRunRule(ps *ProxyServer) bool {
	for _, r := range ps.chaosEngine.Snapshot().Rules {
		if strings.HasPrefix(r.ID, "agnt-secaudit-") {
			return true
		}
	}
	return false
}

func waitRunDone(t *testing.T, ps *ProxyServer) secaudit.RunStatus {
	t.Helper()
	var st secaudit.RunStatus
	require.Eventually(t, func() bool {
		st = secaudit.RunStatusOf(ps.ID)
		return st.State == secaudit.RunDone
	}, 60*time.Second, 50*time.Millisecond, "the run never ended")
	return st
}

// assertNoProbeLeak checks every invariant listed in the file comment.
func assertNoProbeLeak(t *testing.T, ps *ProxyServer, oc *overlayCapture, wantHit bool) {
	t.Helper()
	entries := ps.logger.Query(LogFilter{Limit: 1000})
	probeHits := 0
	for _, e := range entries {
		switch {
		case e.HTTP != nil:
			h := e.HTTP
			if h.Chaos {
				require.True(t, h.SecurityProbe, "chaos hit not marked SecurityProbe: %s %s", h.Method, h.URL)
				require.False(t, h.ChaosSwallowWatch, "chaos hit armed the swallow detector: %s %s", h.Method, h.URL)
				probeHits++
				continue
			}
			path := h.URL
			if i := strings.Index(path, "://"); i >= 0 {
				if j := strings.Index(path[i+3:], "/"); j >= 0 {
					path = path[i+3+j:]
				}
			}
			if h.StatusCode >= 400 && h.StatusCode != StatusClientClosedRequest && !h.SecurityProbe && !IsAgntRoute(path) {
				t.Errorf("unlabelled %d answer would raise an incident: %s %s", h.StatusCode, h.Method, h.URL)
			}
		case e.Error != nil:
			if !e.Error.SecurityProbe {
				t.Errorf("unlabelled browser error would raise an incident: %q (%s)", e.Error.Message, e.Error.URL)
			}
		case e.Custom != nil:
			if (e.Custom.Level == "error" || e.Custom.Level == "warn") && !e.Custom.SecurityProbe {
				t.Errorf("unlabelled console %s would reach the agent: %q", e.Custom.Level, e.Custom.Message)
			}
		}
	}
	if wantHit {
		require.Positive(t, probeHits, "the fault never landed on the re-exercised frame")
	}

	oc.mu.Lock()
	lines := append([]string(nil), oc.bodies...)
	oc.mu.Unlock()
	require.Empty(t, lines, "an overlay line reached the agent's terminal")

	snap := ps.chaosEngine.Snapshot()
	var dormant *ChaosRuleSnapshot
	for _, r := range snap.Rules {
		require.False(t, strings.HasPrefix(r.ID, "agnt-secaudit-"), "the run's fault outlived the window: %s", r.ID)
		if r.ID == "user-dormant" {
			dormant = r
		}
	}
	require.NotNil(t, dormant, "the user's own chaos rule was removed")
	require.Zero(t, dormant.Applied, "the user's dormant rule fired against their tab")
	require.False(t, snap.Enabled, "the chaos engine was switched on")
}

func readSignin(t *testing.T, ctx context.Context) map[string]any {
	t.Helper()
	var raw string
	require.NoError(t, cdp.Run(ctx,
		cdp.Poll(`!!window.__signin`, nil, cdp.WithPollingTimeout(60*time.Second)),
		cdp.Evaluate(`JSON.stringify(window.__signin)`, &raw),
	))
	var f map[string]any
	require.NoError(t, json.Unmarshal([]byte(raw), &f))
	t.Logf("signin finding: %s", raw)
	return f
}

// settleLate gives the slow app's late requests and errors time to land before
// the leak assertions read the log.
func settleLate() { time.Sleep(time.Duration(signinSlowDelayMs)*time.Millisecond + 3*time.Second) }

func TestE2E_Security_SigninWindow_Done(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	for _, tc := range []struct {
		name     string
		failOpen bool
		want     string
	}{
		{"fail-open app is found", true, "found"},
		{"fail-closed app passes", false, "passed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ps, oc := startSigninApp(t, "e2e-signin-done-"+tc.want, tc.failOpen, signinSlowDelayMs)
			ctx, cancel := securityBrowserCtx(t)
			t.Cleanup(cancel)
			openShellAndPanel(t, ctx, ps)

			f := readSignin(t, ctx)
			require.Equal(t, "signin-fail-open", f["check"])
			require.Equal(t, tc.want, f["status"], "reason: %v", f["reason"])
			require.Equal(t, "page_session", f["exercised_as"])

			st := waitRunDone(t, ps)
			require.NotNil(t, st.Report)
			require.True(t, containsLimit(st.Report.Limits, "subresource loads"), "report limits miss the residual: %v", st.Report.Limits)
			var reportText string
			require.NoError(t, cdp.Run(ctx,
				cdp.Poll(`/Security baseline — report/.test(window.__secWrap.textContent)`, nil, cdp.WithPollingTimeout(20*time.Second)),
				cdp.Evaluate(`window.__secWrap.textContent`, &reportText),
			))
			if tc.failOpen {
				require.Contains(t, reportText, "fails OPEN")
			} else {
				require.NotContains(t, reportText, "fails OPEN")
			}

			settleLate()
			assertNoProbeLeak(t, ps, oc, true)
		})
	}
}

func TestE2E_Security_SigninWindow_CancelMidPhase(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	ps, oc := startSigninApp(t, "e2e-signin-cancel", false, 8000)
	ctx, cancel := securityBrowserCtx(t)
	t.Cleanup(cancel)
	openShellAndPanel(t, ctx, ps)

	waitFaultActive(t, ps)
	var clicked bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
		var b = [].slice.call(window.__secWrap.querySelectorAll('button')).filter(function(b){ return /^Cancel/.test(b.textContent); })[0];
		if (!b) return false; b.click(); return true;
	})()`, &clicked)))
	require.True(t, clicked, "no Cancel button in the running panel")

	waitRunDone(t, ps)
	var signinDone bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`!!window.__signin`, &signinDone)))
	require.False(t, signinDone, "the run ended because the in-page check finished, not because of Cancel")
	require.False(t, hasRunRule(ps), "Cancel did not remove the run's fault")

	readSignin(t, ctx) // the in-flight check winds down; its late requests land
	settleLate()
	assertNoProbeLeak(t, ps, oc, false)
}

func TestE2E_Security_SigninWindow_TabCloseMidPhase(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	ps, oc := startSigninApp(t, "e2e-signin-tabclose", false, 8000)
	ctx, cancel := securityBrowserCtx(t)
	openShellAndPanel(t, ctx, ps)

	waitFaultActive(t, ps)
	cancel() // closes the browser: the run's opening connection goes away

	waitRunDone(t, ps)
	require.False(t, hasRunRule(ps), "a closed tab left the run's fault behind")
	settleLate()
	assertNoProbeLeak(t, ps, oc, false)
}

func TestE2E_Security_SigninWindow_CapMidPhase(t *testing.T) {
	skipIfNoSecurityBrowser(t)
	old := securityPageWindowCap
	securityPageWindowCap = 1500 * time.Millisecond
	t.Cleanup(func() { securityPageWindowCap = old })

	ps, oc := startSigninApp(t, "e2e-signin-cap", false, 6000)
	ctx, cancel := securityBrowserCtx(t)
	t.Cleanup(cancel)
	openShellAndPanel(t, ctx, ps)

	waitFaultActive(t, ps)
	st := waitRunDone(t, ps)
	var signinDone bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`!!window.__signin`, &signinDone)))
	require.False(t, signinDone, "the run ended because the in-page check finished, not because of the cap")
	require.False(t, hasRunRule(ps), "the cap did not remove the run's fault")
	require.True(t, containsLimit(st.Report.Limits, "subresource loads"), "report limits miss the residual: %v", st.Report.Limits)

	readSignin(t, ctx)
	settleLate()
	assertNoProbeLeak(t, ps, oc, false)
}

func containsLimit(limits []string, sub string) bool {
	for _, l := range limits {
		if strings.Contains(l, sub) {
			return true
		}
	}
	return false
}
