//go:build chromee2e

package proxy

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// barJS finds a mode's bar, widens its text and lists the buttons that are
// outside the window or that a click would miss, and any hint that is cut. The design panel is a shadow
// root inside agnt's own.
const barJS = `
window.__bar = {
  find: function(win, mode) {
    var root = win.__devtoolGetMountRoot(), sel = '.agnt-shell[data-mode="' + mode + '"]';
    var panel = root.querySelector('#__devtool-design-panel');
    return root.querySelector(sel) || (panel && panel.shadowRoot.querySelector(sel));
  },
  widen: function(win, mode, spacing) {
    var bar = this.find(win, mode), root = bar.getRootNode(), style = root.querySelector('[data-wide]');
    if (!style) { style = win.document.createElement('style'); style.dataset.wide = ''; root.appendChild(style); }
    style.textContent = spacing ? '*{letter-spacing:' + spacing + ' !important}' : '';
    // Resizing text in the browser also sends a resize event.
    win.dispatchEvent(new win.Event('resize'));
  },
  missed: function(win, mode) {
    var bar = this.find(win, mode), root = bar.getRootNode(), out = [];
    bar.querySelectorAll('button,input').forEach(function(b) {
      if (!b.getClientRects().length) return;
      var r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = root.elementFromPoint(x, y);
      // agnt's floating button is in the shell, over the page's frame.
      if (win !== window && document.elementFromPoint(x, y) !== document.querySelector('iframe')) hit = null;
      if (r.left < 0 || r.top < 0 || r.right > win.innerWidth || r.bottom > win.innerHeight || !(hit && b.contains(hit)) ||
          b.scrollWidth > b.clientWidth + 1 && b.tagName === 'BUTTON')
        out.push((b.getAttribute('aria-label') || b.textContent) + ' ' + JSON.stringify([r.left, r.top, r.right, r.bottom]));
    });
    root.querySelectorAll('.agnt-hint').forEach(function(hint) {
      if (hint.scrollWidth > hint.clientWidth + 1) out.push('hint: ' + hint.textContent);
    });
    return out;
  }
};`

// Text is wider in other fonts and with the browser's larger text sizes. Every
// button of the Sketch, Design and Responsive bars stays in reach.
func TestE2E_ModeBarsFitWideText(t *testing.T) {
	ctx := startInspectPageWith(t, 1280, 800, "1.0", true, shotsPage, "c1", 2*time.Minute)
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(barJS, &ignored)))
	for _, bar := range []struct{ mode, win, open, close string }{
		{"sketch", "__i.cw()", "w.__devtool_sketch.toggle()", "w.__devtool_sketch.close()"},
		{"design", "__i.cw()", "w.__devtool_design.start();w.__devtool_design.selectElement(__i.page('c1'))", "w.__devtool_design.stop()"},
		// With a problem at this width, Send joins the other buttons.
		{"responsive", "window", "w.__devtool_responsive.open();__bar.find(w,'responsive').querySelector('[data-agnt-resp=send-again]').style.display=''", "w.__devtool_responsive.close()"},
	} {
		t.Run(bar.mode, func(t *testing.T) {
			for _, width := range []int64{1280, 480} {
				require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(width, 800),
					cdp.Evaluate(`(function(){var w=`+bar.win+`;`+bar.open+`})()`, &ignored),
					cdp.Poll(`!!__bar.find(`+bar.win+`,'`+bar.mode+`')`, nil, cdp.WithPollingTimeout(10*time.Second))))
				for _, text := range []struct{ name, spacing string }{{"plain", ""}, {"wide", "0.1em"}, {"widest", "0.35em"}} {
					var missed []string
					evalJSON(ctx, t, fmt.Sprintf(`__bar.widen(%s,%q,%q);return __bar.missed(%s,%q);`, bar.win, bar.mode, text.spacing, bar.win, bar.mode), &missed)
					assert.Empty(t, missed, "buttons out of reach at %dpx with %s text", width, text.name)
					if dir := os.Getenv("AGNT_INSPECT_SHOTS"); dir != "" {
						var png []byte
						require.NoError(t, cdp.Run(ctx, cdp.CaptureScreenshot(&png)))
						require.NoError(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("bar-%s-%d-%s.png", bar.mode, width, text.name)), png, 0o644))
					}
				}
				require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){var w=`+bar.win+`;`+bar.close+`})()`, &ignored)))
			}
		})
	}
}
