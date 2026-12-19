//go:build chromee2e

package proxy

// On unloaded build3, compare with:
// AGNT_CHROME_NO_SANDBOX=1 go test -tags chromee2e -run TestE2E_InspectScreenshots ./internal/proxy/
// Prefix with AGNT_UPDATE_SCREENSHOTS=1 to create or replace baselines.
// Review the PNG diffs before including them in a commit. Set AGNT_SCREENSHOT_OUT
// to retain actual and diff images beyond the failing test's temporary directory.

import (
	"bytes"
	"context"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/page"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

type inspectShot struct {
	name, element, trigger, surface string
}

func inspectScreenshotPage() string {
	// Selecting the viewport-sized box leaves no free rectangle for the bank.
	fixture := strings.ReplaceAll(shotsPage, "Georgia, serif", "system-ui, sans-serif")
	return strings.Replace(fixture, "</body>", `<div id="cover" style="position:fixed;inset:0;display:none"></div></body>`, 1)
}

func TestE2E_InspectScreenshots(t *testing.T) {
	states := []inspectShot{
		{"panel", "c1", "", "#__devtool-style-panel"},
		{"unit-menu", "c1", `[data-property-row="padding"] [data-unit-button]`, "[data-unit-menu]"},
		{"shadow", "c1", `[data-property-row="box-shadow"] [data-shadow-button]`, "[data-shadow-editor][data-menu-mode=sheet]"},
		{"gradient", "hero", `[data-property-row="background-image"] [data-gradient-button]`, "[data-gradient-editor][data-menu-mode=sheet]"},
		{"grid-tracks", "grid", `[data-redesign-property="grid-template-columns"]`, "[data-grid-editor]"},
		{"font-picker", "title", `[data-property-row="font-family"] [data-font-button]`, "[data-font-picker]"},
		{"edit-target", "c1", "[data-edit-target]", "[data-target-popover]"},
		{"palette-floating", "grid", "[data-palette-float]", "#__devtool-palette:not([data-palette-home] #__devtool-palette)"},
		{"palette-docked", "cover", "[data-palette-float]", "[data-palette-home] #__devtool-palette"},
	}
	fixture := inspectScreenshotPage()
	dir := filepath.Join("testdata", "screenshots")
	update := os.Getenv("AGNT_UPDATE_SCREENSHOTS") == "1"
	if update {
		require.NoError(t, os.MkdirAll(dir, 0o755))
	}
	for _, zoom := range []string{"1.0", "1.5"} {
		for _, width := range []int{320, 360, 560} {
			suffix := fmt.Sprintf("w%d-z%s", width, zoom)
			t.Run(suffix, func(t *testing.T) {
				// Check before the browser availability skip, even on a fresh checkout.
				if !update {
					for _, state := range states {
						path := filepath.Join(dir, state.name+"-"+suffix+".png")
						_, err := os.Stat(path)
						require.NoError(t, err, "baseline %s unavailable. Create it on build3 with AGNT_UPDATE_SCREENSHOTS=1 AGNT_CHROME_NO_SANDBOX=1 go test -tags chromee2e -run TestE2E_InspectScreenshots ./internal/proxy/", path)
					}
				}
				ctx := startInspectPageWith(t, 1920, 1080, zoom, true, fixture, "cover", 180*time.Second)
				require.NoError(t, cdp.Run(ctx, cdp.Evaluate(freezeInspectJS, nil)))
				for _, state := range states {
					t.Run(state.name, func(t *testing.T) {
						data := captureInspectShot(t, ctx, width, state)
						checkInspectShot(t, filepath.Join(dir, state.name+"-"+suffix+".png"), data, update)
					})
				}
			})
		}
	}
}

const freezeInspectJS = `
[document, __i.root(), __i.cw().document, __i.croot()].forEach(function(root) {
  var style = document.createElement('style');
  style.textContent = '*,*::before,*::after { animation:none!important; transition:none!important; caret-color:transparent!important; scroll-behavior:auto!important }';
  (root.head || root).appendChild(style);
});`

func captureInspectShot(t *testing.T, ctx context.Context, width int, state inspectShot) []byte {
	t.Helper()
	open := fmt.Sprintf(`(function(){
  var cw = __i.cw(), se = cw.__devtool_style_editor, id = %q;
  cw.__devtool_board.close({discard:true});
  se.close();
  if (Array.from(cw.document.fonts).some(face => face.family === 'agnt-hand'))
    throw new Error('Board font leaked into Inspect');
  if (__i.croot().querySelector('#__devtool-toast-container')?.textContent.includes('Board closed with unsaved changes'))
    throw new Error('Board draft notice leaked into Inspect');
  cw.localStorage.removeItem('__devtool_palette_more');
  __i.page('cover').style.display = id === 'cover' ? 'block' : 'none';
  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:cw.innerWidth-%d-20, y:10, w:%d}));
  se.open(__i.page(id));
  if (id === 'c1' && !__i.panel().querySelector('[data-palette-home] #__devtool-palette'))
    throw new Error('Quick palette missing from panel header');
  var button = %q;
  if (button) {
    var trigger = __i.panel().querySelector(button);
    if (!trigger) throw new Error('Missing Inspect control ' + button);
    if (button === '[data-palette-float]' && !trigger.offsetHeight)
      __i.panel().querySelector('[data-quick-toggle]').click();
    if (button !== '[data-palette-float]' || trigger.getAttribute('aria-pressed') !== 'true') trigger.click();
  }
  return Promise.all([document.fonts.ready, cw.document.fonts.ready]).then(function(){return true;});
})()`, state.element, width, width, state.trigger)
	require.NoError(t, cdp.Run(ctx, cdp.Poll(open, nil)))

	// Wait for layout and palette placement to settle, including sheet growth.
	// CDP clips in shell pixels, while the editor lives in the zoomed iframe.
	var clip page.Viewport
	require.NoError(t, cdp.Run(ctx, cdp.PollFunction(`function(selector, width) {
  var el = __i.croot().querySelector(selector), cw = __i.cw();
  if (selector === '[data-grid-editor]') {
    var board = cw.document.querySelector('[data-agnt-board]');
    var grid = board && board.shadowRoot.querySelector(selector);
    if (!grid) return false;
    el = grid.closest('.fp');
    if (!el || !el.offsetWidth) return false;
  } else if (!el || !__i.panel() || cw.getComputedStyle(el).visibility !== 'visible' ||
      __i.panel().getBoundingClientRect().width !== width) return false;
  var r = el.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  var a = __i.toShell(r.left,r.top), b = __i.toShell(r.right,r.bottom);
  if (a.x < 0 || a.y < 0 || b.x > innerWidth || b.y > innerHeight) return false;
  var rect = {x:Math.floor(a.x), y:Math.floor(a.y), width:Math.ceil(b.x)-Math.floor(a.x),
              height:Math.ceil(b.y)-Math.floor(a.y), scale:1};
  var key = JSON.stringify(rect);
  if (el.__shotKey !== key) { el.__shotKey = key; el.__shotSince = performance.now(); }
  return performance.now() - el.__shotSince >= 200 && rect;
}`, &clip, cdp.WithPollingArgs(state.surface, width), cdp.WithPollingTimeout(25*time.Second))),
		"expected visible, stable %s at panel width %d", state.surface, width)
	var data []byte
	require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) error {
		var err error
		data, err = page.CaptureScreenshot().WithClip(&clip).Do(ctx)
		return err
	})))
	return data
}

func checkInspectShot(t *testing.T, path string, data []byte, update bool) {
	t.Helper()
	actual, err := png.Decode(bytes.NewReader(data))
	require.NoError(t, err)
	if update {
		require.NoError(t, os.WriteFile(path, data, 0o644))
		return
	}
	baseline, err := os.ReadFile(path)
	require.NoError(t, err)
	want, err := png.Decode(bytes.NewReader(baseline))
	require.NoError(t, err, "decode %s", path)
	diff := compareScreenshots(want, actual)
	if diff.match {
		return
	}
	dir := os.Getenv("AGNT_SCREENSHOT_OUT")
	if dir == "" {
		dir = t.TempDir()
	}
	require.NoError(t, os.MkdirAll(dir, 0o755))
	prefix := filepath.Join(dir, strings.TrimSuffix(filepath.Base(path), ".png"))
	var buf bytes.Buffer
	require.NoError(t, png.Encode(&buf, diff.image))
	require.NoError(t, os.WriteFile(prefix+"-actual.png", data, 0o644))
	require.NoError(t, os.WriteFile(prefix+"-diff.png", buf.Bytes(), 0o644))
	t.Errorf("%s differs by %.6f%% (limit 0.1%%), expected %v, got %v. Actual %s-actual.png, diff %s-diff.png",
		path, diff.ratio*100, want.Bounds().Size(), actual.Bounds().Size(), prefix, prefix)
}
