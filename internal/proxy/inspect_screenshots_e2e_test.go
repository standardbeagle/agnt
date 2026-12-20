//go:build chromee2e

package proxy

// The baselines match one Chrome version and one set of fonts (see
// screenshotReference). Elsewhere the test skips and names what it expected.
// On unloaded build3, with that Chrome first on PATH, compare with:
// AGNT_CHROME_NO_SANDBOX=1 go test -tags chromee2e -run TestE2E_InspectScreenshots ./internal/proxy/
// Prefix with AGNT_UPDATE_SCREENSHOTS=1 to create or replace baselines.
// Review the PNG diffs before including them in a commit. Set AGNT_SCREENSHOT_OUT
// to retain actual and diff images beyond the failing test's temporary directory.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/browser"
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
	return strings.Replace(fixture, "</body>", `<div id="placement" style="display:grid;width:500px;grid-template-columns:160px 1fr;grid-template-rows:48px 48px">
  <div id="placed" style="grid-column:1 / 3;grid-row:1 / 2">Heading</div>
  <div>Body</div>
</div>
<div id="path" style='width:348px;height:160px;clip-path:path("M 12 54 C 90 4 210 95 336 20 L 336 144 L 12 144 Z")'></div>
<div id="mask" style="width:348px;height:160px;mask-image:linear-gradient(black, transparent)"></div>
<div id="cover" style="position:fixed;inset:0;display:none"></div></body>`, 1)
}

// screenshotReference is what drew the baselines. Text has other pixels in
// another Chrome or font. Change it together with new baselines.
var screenshotReference = struct {
	chrome string
	fonts  []referenceFont
}{"148.0.7778.96", []referenceFont{
	{"system-ui", "Noto Sans", "89c3c497f618fdaa0b2d1e98fef93582f28c71debd2c4a8cdf41f190ced2909d"},
	{"Arial", "Liberation Sans", "075e71be4c58beda172ecb574a799308f04c3d054c6a5b7434954d3b0f1b28d8"},
	{"monospace", "DejaVu Sans Mono", "a54dca07c76d6289e717e75e0a58c0128f6d7269ef3faf76417c9d7d3bba37ab"},
}}

type referenceFont struct{ request, name, sha256 string }

// requireScreenshotReference skips where the baselines cannot match. The
// fonts identify the reference machine, so there a missing browser fails.
func requireScreenshotReference(t *testing.T) {
	t.Helper()
	ref := screenshotReference
	names := make([]string, len(ref.fonts))
	for i, font := range ref.fonts {
		names[i] = font.request + " = " + font.name
	}
	want := fmt.Sprintf("the screenshot baselines need Chrome %s and the fonts %s", ref.chrome, strings.Join(names, ", "))
	for _, font := range ref.fonts {
		file, err := exec.Command("fc-match", "-f", "%{file}", font.request).Output()
		if err != nil {
			t.Skipf("%s; fc-match could not find %s: %v", want, font.request, err)
		}
		data, err := os.ReadFile(string(file))
		if err != nil {
			t.Skipf("%s; cannot read %s: %v", want, font.request, err)
		}
		if sum := sha256.Sum256(data); hex.EncodeToString(sum[:]) != font.sha256 {
			t.Skipf("%s; here %s is another font or version: %s", want, font.request, file)
		}
	}
	if os.Getenv("SKIP_BROWSER_TESTS") != "" {
		t.Skip("SKIP_BROWSER_TESTS is set")
	}
	alloc, cancelAlloc := cdp.NewExecAllocator(context.Background(), append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("no-sandbox", true))...)
	defer cancelAlloc()
	ctx, cancel := cdp.NewContext(alloc)
	defer cancel()
	ctx, cancelTimeout := context.WithTimeout(ctx, 60*time.Second)
	defer cancelTimeout()
	var product string
	require.NoError(t, cdp.Run(ctx, cdp.ActionFunc(func(ctx context.Context) (err error) {
		_, product, _, _, _, err = browser.GetVersion().Do(ctx)
		return err
	})), "this machine has the reference fonts, so it must also have a browser: %s", want)
	if _, version, _ := strings.Cut(product, "/"); version != ref.chrome {
		t.Skipf("%s; the first browser on PATH is %s", want, product)
	}
}

func TestE2E_InspectScreenshots(t *testing.T) {
	requireScreenshotReference(t)
	states := []inspectShot{
		{"panel", "c1", "", "#__devtool-style-panel"},
		{"unit-menu", "c1", `[data-property-row="padding"] [data-unit-button]`, "[data-unit-menu]"},
		{"shadow", "c1", `[data-property-row="box-shadow"] [data-shadow-button]`, "[data-shadow-editor][data-menu-mode=sheet]"},
		{"gradient", "hero", `[data-property-row="background-image"] [data-gradient-button]`, "[data-gradient-editor][data-menu-mode=sheet]"},
		{"grid-tracks", "grid", `[data-redesign-property="grid-template-columns"]`, "[data-grid-editor]"},
		{"grid-placement", "placed", `[data-redesign-property="grid-column"]`, "[data-grid-place-editor]"},
		{"path-clip", "path", `[data-redesign-property="clip-path"]`, "[data-clip-editor]"},
		{"mask", "mask", `[data-redesign-property="mask-image"]`, "[aria-label='Mask Y']"},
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
				// Name a missing baseline before starting the browser.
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
	require.NoError(t, cdp.Run(ctx, cdp.PollFunction(`function(selector, width, redesign) {
  var el = __i.croot().querySelector(selector), cw = __i.cw();
  if (redesign) {
    var board = cw.document.querySelector('[data-agnt-board]');
    var tool = board && board.shadowRoot.querySelector(selector);
    if (!tool) return false;
    el = tool.closest('.fp');
    if (!el || !el.offsetWidth) return false;
    if (!el.__prepared) {
      el.style.width = width+'px';
      var style = cw.document.createElement('style');
      style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';
      board.shadowRoot.appendChild(style);
      tool.closest('[data-board-editor]').scrollIntoView({block:'start'});
      el.__prepared = true;
      return false;
    }
    var editor = tool.closest('[data-board-editor]');
    if (Math.abs(el.getBoundingClientRect().width-width) > 1) return false;
    if (editor.querySelectorAll('[data-board-css]').length !== 1 || editor.querySelector('[data-board-css]').open)
      throw Error('Expected one collapsed CSS disclosure');
    var required = selector === '[data-grid-place-editor]' ? ['Start','End'] :
      selector === '[data-clip-editor]' ? ['Anchor X 1','Anchor Y 1','Anchor X 2','Anchor Y 2'] :
      selector === "[aria-label='Mask Y']" ? ['Mask X','Mask Y'] : [];
    const measure = cw.document.createElement('canvas').getContext('2d');
    for (const name of required) {
      const input = editor.querySelector('input[aria-label="'+name+'"]');
      if (!input || !input.offsetWidth) return false;
      const box = input.getBoundingClientRect(), field = input.parentElement.getBoundingClientRect();
      const css = cw.getComputedStyle(input);
      measure.font = css.fontSize+' '+css.fontFamily;
      const text = measure.measureText(input.value).width + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight);
      if (text > input.clientWidth + 1 || input.scrollWidth > input.clientWidth + 1 || box.left < field.left-1 || box.right > field.right+1 ||
          box.left < el.getBoundingClientRect().left || box.right > el.getBoundingClientRect().right)
        throw Error('Clipped input '+name+' at '+width);
    }
    for (const label of editor.querySelectorAll('[data-ui-kit=caption]')) {
      if (!/^(Start|End|X|Y)$/.test(label.textContent)) continue;
      if (label.getBoundingClientRect().height > parseFloat(cw.getComputedStyle(label).lineHeight)+1 ||
          label.scrollWidth > label.clientWidth+1) throw Error('Wrapped label '+label.textContent);
    }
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
}`, &clip, cdp.WithPollingArgs(state.surface, width, strings.HasPrefix(state.trigger, "[data-redesign-property")), cdp.WithPollingTimeout(25*time.Second))),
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
