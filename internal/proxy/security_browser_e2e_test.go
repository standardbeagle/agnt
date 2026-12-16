//go:build chromee2e

package proxy

// Real-Chrome helpers for the security baseline's browser half, plus one
// bare-page test:
//
//   - service-worker LIVE detection. jsdom has no navigator.serviceWorker, so
//     the "a worker controls this page" branch (controller set) is only real
//     here. This test injects the check module into a bare page, NOT through
//     agnt's chrome shell, so it proves the check's controller branch only.
//     That the Security action runs the check in the app's content frame is
//     proven by security_shell_checks_e2e_test.go.
//
// The panel's visual smoke is taken through the real shell in
// security_shell_checks_e2e_test.go (an earlier bare-page version here injected
// the panel with a fake API and could not see shell-vs-frame wiring).

import (
	"context"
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
