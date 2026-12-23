//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

// A frame keeps its window object through a navigation while the page's
// listeners go. The bug must still make way for the sketch compare bar of the
// page that was loaded last.
func TestE2E_BugLeavesCompareBarAfterReload(t *testing.T) {
	ctx := startInspectPageWith(t, 1280, 800, "1.0", true, shotsPage, "c1", 2*time.Minute)
	var ignored any
	poll := func(expr string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Poll(expr, nil, cdp.WithPollingTimeout(15*time.Second))), expr)
	}
	openBar := func() {
		t.Helper()
		poll(`!!document.getElementById('__devtool_content_frame').contentWindow.__devtoolGetMountRoot`)
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			var w = document.getElementById('__devtool_content_frame').contentWindow;
			var bar = window.__bar = w.document.createElement('div');
			bar.id = '__devtool-sketch-compare';
			bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;height:80px;background:#222';
			w.__devtoolGetMountRoot().appendChild(bar);
			w.document.dispatchEvent(new w.CustomEvent('devtool:sketch-compare', { detail: { shown: true } }));
		})()`, &ignored)))
		poll(`(function(){
			var b = window.__devtool_indicator.state.bug.getBoundingClientRect(), r = __bar.getBoundingClientRect();
			return b.bottom <= r.top;
		})()`)
	}
	closeBar := func() {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			var w = __bar.ownerDocument.defaultView;
			__bar.remove();
			w.document.dispatchEvent(new w.CustomEvent('devtool:sketch-compare', { detail: { shown: false } }));
		})()`, &ignored)))
		poll(`window.__devtool_indicator.state.bug.getAttribute('data-placed') === 'home'`)
	}
	// On the first page too: this also outlasts the placement agnt runs at
	// startup, which could otherwise move the bug after the reload.
	openBar()
	closeBar()

	var sameWindow bool
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
			var f = document.getElementById('__devtool_content_frame');
			window.__before = { win: f.contentWindow, doc: f.contentDocument };
			return new Promise(function(done) {
				f.addEventListener('load', function() {
					done(f.contentWindow === __before.win && f.contentDocument !== __before.doc);
				}, { once: true });
				f.contentWindow.location.reload();
			});
		})()`, &sameWindow, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.True(t, sameWindow, "premise: same window object, new document")

	openBar()
	closeBar()
}
