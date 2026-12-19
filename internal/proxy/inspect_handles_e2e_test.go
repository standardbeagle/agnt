//go:build chromee2e

package proxy

// Real-browser walk through Inspect: open it from Tools, pick an element,
// edit font-weight in the style editor, Re-select another element, drag a
// resize handle, close. jsdom has no layout or real pointer stream, so the
// claims "a click in the editor keeps it open", "the handles follow the
// selection", "the readout shows mid-drag" and "the handles go away" are only
// proven here. Run at zoom 1 and at CSS zoom 1.5 (the demo zoom) on the shell.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const inspectPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Inspect fixture</title><style>
  body { margin: 0; padding: 40px; font-family: sans-serif; }
  #box-a { width: 200px; height: 90px; background: #fde68a; font-weight: 700; }
  #box-b { width: 160px; height: 70px; background: #a7f3d0; margin-top: 220px; }
  .card.tall { position: absolute; right: 60px; top: 260px; width: 150px; height: 80px; background: #c7d2fe; font-weight: 500; }
  .nest { & .nest-w { width: 310px; } }
</style></head><body>
<div id="box-a">Box A</div>
<div id="box-b">Box B</div>
<div id="box-c" class="card tall">Box C</div>
<div class="nest"><div id="box-n" class="nest-w" style="position: absolute; left: 640px; top: 40px; height: 24px; background: #eee">N</div></div>
</body></html>`

// inspectJS is evaluated in the shell. Page coordinates in the content frame
// are mapped to shell (window) pixels through the iframe's box, which carries
// the shell's CSS zoom.
const inspectJS = `
window.__i = {
  root: function () { return document.getElementById('__devtool-root').shadowRoot; },
  cw: function () { return document.querySelector('iframe').contentWindow; },
  croot: function () { return __i.cw().document.getElementById('__devtool-root').shadowRoot; },
  toShell: function (x, y) {
    var f = document.querySelector('iframe'), r = f.getBoundingClientRect();
    var s = r.width / f.clientWidth;
    return {x: r.left + (f.clientLeft + x) * s, y: r.top + (f.clientTop + y) * s};
  },
  // at: shell point for a content-frame element's centre (or a fractional
  // anchor), and whether a press there reaches it.
  at: function (el, fx, fy) {
    var r = el.getBoundingClientRect();
    var x = r.left + r.width * (fx === undefined ? 0.5 : fx), y = r.top + r.height * (fy === undefined ? 0.5 : fy);
    // A page element under agnt's picking overlay counts as reached: the
    // picker hit-tests through the overlay (elementFromPoint with it off).
    var root = el.getRootNode(), list = root.elementsFromPoint ? root.elementsFromPoint(x, y) : [];
    var hit = [].filter.call(list, function (n) {
      return root.nodeType === 11 || n.id !== '__devtool-root'; })[0] || null;
    var p = __i.toShell(x, y);
    return {x: p.x, y: p.y, hit: !!(hit && (hit === el || el.contains(hit))),
      inside: x >= 0 && y >= 0 && x <= __i.cw().innerWidth && y <= __i.cw().innerHeight};
  },
  page: function (id) { return __i.cw().document.getElementById(id); },
  panel: function () { return __i.croot().querySelector('#__devtool-style-panel'); },
  // Containers open Layout and Spacing. Expand Typography before hit-testing.
  weightField: function () {
    var section = __i.panel().querySelector('[data-section="Typography"]');
    var header = section.firstElementChild;
    if (header.getAttribute('aria-expanded') === 'false') header.click();
    var field = section.querySelector('[data-property-control="font-weight"] input[type=number]');
    if (field) field.scrollIntoView({block: 'center'});
    return field;
  },
  handle: function (k) { return __i.croot().querySelector('[data-transform-handle="' + k + '"]'); },
  tool: function (label) {
    var b = [].filter.call(__i.root().querySelectorAll('.__devtool-tools-menu .__devtool-tool-btn'), function (b) {
      return b.textContent.trim() === label; })[0];
    if (!b) return null;
    var r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = __i.root().elementFromPoint(x, y);
    return {x: x, y: y, hit: !!(hit && b.contains(hit)), inside: true};
  },
  state: function () {
    var se = __i.cw().__devtool_style_editor, h = __i.handle('se');
    return {open: se.isOpen(), selecting: se.getState().selecting, selector: se.getState().selector || '',
      palette: __i.cw().__devtool_palette.getState().active,
      handles: !!(h && h.style.display !== 'none' && __i.cw().__devtool_transform.isVisible())};
  }
};`

type inspectState struct {
	Open      bool   `json:"open"`
	Selecting bool   `json:"selecting"`
	Selector  string `json:"selector"`
	Palette   bool   `json:"palette"`
	Handles   bool   `json:"handles"`
}

func startInspectPage(t *testing.T, w, h int64, zoom string) context.Context {
	t.Helper()
	return startInspectPageOpts(t, w, h, zoom, true)
}

// startInspectPageOpts opens the Inspect test page. With preload, it also
// loads the on-demand style editor before returning, so a test can drive its
// API synchronously; without, the editor is still the loader's stand-in.
func startInspectPageOpts(t *testing.T, w, h int64, zoom string, preload bool) context.Context {
	t.Helper()
	return startInspectPageWith(t, w, h, zoom, preload, inspectPage, "box-c", 300*time.Second)
}

// startInspectFixture opens Inspect on a test's own page, with the editor
// preloaded, at zoom 1. readyID names an element the page has once loaded.
func startInspectFixture(t *testing.T, w, h int64, page, readyID string) context.Context {
	t.Helper()
	return startInspectPageWith(t, w, h, "1", true, page, readyID, 300*time.Second)
}

func startInspectPageWith(t *testing.T, w, h int64, zoom string, preload bool, page, readyID string, timeout time.Duration) context.Context {
	t.Helper()
	return startInspectPageIn(t, w, h, zoom, preload, page, readyID, timeout, "")
}

func startInspectPageIn(t *testing.T, w, h int64, zoom string, preload bool, page, readyID string, timeout time.Duration, project string) context.Context {
	t.Helper()
	ctx, _ := startInspectPageWithProxy(t, w, h, zoom, preload, page, readyID, timeout, project)
	return ctx
}

func startInspectPageWithProxy(t *testing.T, w, h int64, zoom string, preload bool, page, readyID string, timeout time.Duration, project string) (context.Context, *ProxyServer) {
	t.Helper()
	editorReady := "c.__devtool_style_editor"
	if preload {
		editorReady = "c.__devtool_style_editor && (!c.__devtool_style_editor.ensure || (c.__devtool_style_editor.ensure().catch(function(){}), c.__devtool_style_editor.isLoaded()))"
	}
	skipIfNoBrowser(t)
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(rw, page)
	}))
	t.Cleanup(backend.Close)
	ps := startWrapProxyIn(t, backend, project)
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:],
			cdp.Flag("headless", true), cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true),
			cdp.WindowSize(int(w), int(h)))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, timeout)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.EmulateViewport(w, h),
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){
		  var f=document.querySelector('iframe'), c=f&&f.contentWindow, host=document.getElementById('__devtool-root');
		  return !!(c && `+editorReady+` && c.__devtool_transform && c.__devtool_palette &&
		    c.document.getElementById('`+readyID+`') && host && host.shadowRoot &&
		    window.__devtool_indicator && window.__devtool_indicator.state.panel);
		})()`, nil, cdp.WithPollingTimeout(min(timeout, 30*time.Second))),
		cdp.Evaluate(inspectJS, &ignored),
		cdp.Evaluate(`document.documentElement.style.zoom = '`+zoom+`'`, &ignored)))
	return ctx, ps
}

func readInspect(ctx context.Context, t *testing.T) inspectState {
	t.Helper()
	var st inspectState
	evalJSON(ctx, t, `return __i.state();`, &st)
	return st
}

// realClick moves to the point (so hover-driven pickers see it), then clicks.
func realClick(ctx context.Context, t *testing.T, p hitPoint) {
	t.Helper()
	require.NoError(t, cdp.Run(ctx,
		cdp.MouseEvent(input.MouseMoved, p.X-1, p.Y), cdp.Sleep(60*time.Millisecond),
		cdp.MouseEvent(input.MouseMoved, p.X, p.Y), cdp.Sleep(120*time.Millisecond),
		cdp.MouseClickXY(p.X, p.Y), cdp.Sleep(250*time.Millisecond)))
}

func pointOf(ctx context.Context, t *testing.T, expr, what string) hitPoint {
	t.Helper()
	var p *hitPoint
	evalJSON(ctx, t, `var el = `+expr+`; return el ? __i.at(el) : null;`, &p)
	require.NotNil(t, p, "%s exists", what)
	require.True(t, p.Hit && p.Inside, "%s takes a click: %+v", what, *p)
	return *p
}

func TestE2E_Inspect_EditorHandlesAndReselect(t *testing.T) {
	for _, vp := range []struct {
		w, h int64
		zoom string
	}{{1280, 800, ""}, {1920, 1080, "1.5"}} {
		t.Run(fmt.Sprintf("%dx%d zoom %q", vp.w, vp.h, vp.zoom), func(t *testing.T) {
			ctx := startInspectPage(t, vp.w, vp.h, vp.zoom)
			var ignored any

			// Tools → Inspect, with the real mouse.
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(`window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose')`, &ignored),
				cdp.Sleep(400*time.Millisecond)))
			var tools hitPoint
			evalJSON(ctx, t, `var b = __i.root().querySelector('.__devtool-tools > button'), r = b.getBoundingClientRect();
			  return {x: r.left + r.width / 2, y: r.top + r.height / 2, hit: true, inside: true};`, &tools)
			require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(tools.X, tools.Y), cdp.Sleep(200*time.Millisecond)))
			var entry *hitPoint
			evalJSON(ctx, t, `return __i.tool('Inspect');`, &entry)
			require.NotNil(t, entry, "Inspect is in the Tools menu")
			require.True(t, entry.Hit, "Inspect takes a click: %+v", *entry)
			require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(entry.X, entry.Y),
				cdp.Poll(`__i.state().selecting`, nil, cdp.WithPollingTimeout(5*time.Second))))

			// Pick box A.
			realClick(ctx, t, pointOf(ctx, t, `__i.page('box-a')`, "box A"))
			require.NoError(t, cdp.Run(ctx, cdp.Poll(`!!__i.panel()`, nil, cdp.WithPollingTimeout(5*time.Second))))
			require.NoError(t, cdp.Run(ctx, cdp.Sleep(200*time.Millisecond)))
			st := readInspect(ctx, t)
			require.True(t, st.Open && st.Palette && st.Handles, "Inspect is up on box A: %+v", st)
			assert.Contains(t, st.Selector, "box-a")

			// Click into the font-weight number field and change it: the
			// editor stays open (bug: the first press closed it).
			fw := pointOf(ctx, t, `__i.weightField()`, "the font-weight field")
			realClick(ctx, t, fw)
			st = readInspect(ctx, t)
			require.True(t, st.Open, "a click in the font-weight field keeps the editor open: %+v", st)
			assert.True(t, st.Palette && st.Handles, "and the palette and handles: %+v", st)
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(`(function(){ var i = __i.panel().querySelector('[data-property-control="font-weight"] input[type=number]'); i.select(); })()`, &ignored),
				cdp.KeyEvent("300"), cdp.KeyEvent("\r"), cdp.Sleep(250*time.Millisecond)))
			var weight string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().getComputedStyle(__i.page('box-a')).fontWeight`, &weight)))
			assert.Equal(t, "300", weight, "the edit reached the element")
			st = readInspect(ctx, t)
			require.True(t, st.Open, "the editor is still open after the edit: %+v", st)

			// Re-select box B: the editor stays, palette and handles move.
			reselect := pointOf(ctx, t, `[].filter.call(__i.panel().querySelectorAll('button'), function (b) { return b.title === 'Re-select element'; })[0]`, "Re-select")
			realClick(ctx, t, reselect)
			st = readInspect(ctx, t)
			require.True(t, st.Open && st.Selecting, "Re-select keeps the editor and starts picking: %+v", st)
			realClick(ctx, t, pointOf(ctx, t, `__i.page('box-b')`, "box B"))
			st = readInspect(ctx, t)
			require.True(t, st.Open && st.Palette && st.Handles, "Inspect is up on box B: %+v", st)
			// Moving to box B attached box A's font-weight change to the
			// message panel, which is still open from choosing Inspect and now
			// taller. Fold it, as a user does to reach the page under it.
			var attachedN int
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(`window.__devtool_indicator.togglePanel(false); window.__devtool_indicator.state.attachments ? window.__devtool_indicator.state.attachments.length : -1`, &attachedN),
				cdp.Sleep(300*time.Millisecond)))
			assert.GreaterOrEqual(t, attachedN, 1, "box A's unattached change was attached when the editor moved to box B")
			assert.Contains(t, st.Selector, "box-b")
			var corner struct {
				DX float64 `json:"dx"`
				DY float64 `json:"dy"`
			}
			evalJSON(ctx, t, `var b = __i.page('box-b').getBoundingClientRect(), h = __i.handle('se').getBoundingClientRect();
			  return {dx: (h.left + h.width / 2) - b.right, dy: (h.top + h.height / 2) - b.bottom};`, &corner)
			assert.InDelta(t, 0, corner.DX, 1.5, "the se handle sits on box B's corner")
			assert.InDelta(t, 0, corner.DY, 1.5, "the se handle sits on box B's corner")

			// Drag the se corner: the readout shows mid-drag, then the box
			// model shows the new size.
			var h hitPoint
			evalJSON(ctx, t, `var el = __i.handle('se'); return __i.at(el);`, &h)
			require.True(t, h.Hit, "the se handle takes a press: %+v", h)
			scale := 1.0
			if vp.zoom == "1.5" {
				scale = 1.5
			}
			require.NoError(t, cdp.Run(ctx,
				cdp.MouseEvent(input.MouseMoved, h.X, h.Y),
				cdp.MouseEvent(input.MousePressed, h.X, h.Y, cdp.ButtonLeft, cdp.ClickCount(1)),
				cdp.MouseEvent(input.MouseMoved, h.X+20*scale, h.Y+10*scale, cdp.ButtonLeft),
				cdp.MouseEvent(input.MouseMoved, h.X+41*scale, h.Y+29*scale, cdp.ButtonLeft),
				cdp.Sleep(100*time.Millisecond)))
			var readout string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){ var r = __i.croot().querySelector('[data-transform-readout]');
			  return r && r.getBoundingClientRect().width > 0 ? r.textContent : ''; })()`, &readout)))
			assert.Regexp(t, regexp.MustCompile(`^\d+ × \d+$`), readout, "the live size readout shows mid-drag")
			assert.Equal(t, "200 × 100", readout, "160+41 and 70+29 snap to the 4/8px grid")
			require.NoError(t, cdp.Run(ctx,
				cdp.MouseEvent(input.MouseReleased, h.X+41*scale, h.Y+29*scale, cdp.ButtonLeft, cdp.ClickCount(1)),
				cdp.Sleep(300*time.Millisecond)))
			var after struct {
				Readout bool   `json:"readout"`
				Box     string `json:"box"`
				Width   string `json:"width"`
				Toast   string `json:"toast"`
			}
			evalJSON(ctx, t, `var p = __i.panel(), tc = __i.croot().querySelector('#__devtool-toast-container');
			  return {readout: !!__i.croot().querySelector('[data-transform-readout]'),
			    box: p ? p.querySelector('#__devtool-style-content').firstChild.textContent : '',
			    width: __i.cw().getComputedStyle(__i.page('box-b')).width, toast: tc ? tc.textContent : ''};`, &after)
			assert.False(t, after.Readout, "the readout is removed on release")
			assert.Equal(t, "200px", after.Width, "the drag resized box B")
			assert.Contains(t, after.Box, "200", "the box model shows the new width")
			assert.Contains(t, after.Box, "100", "the box model shows the new height")
			// The resize waits in the Attach queue with the style edits:
			// nothing went to the AI on release.
			var queued []string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor.getChanges().map(function (c) { return c.property + '=' + c.current + (c.resize ? ' ' + c.resize : ''); })`, &queued)))
			assert.Equal(t, []string{"width=200px resize", "height=100px resize"}, queued, "the resize is queued for Attach")
			assert.NotContains(t, after.Toast, "Sent to your AI", "nothing was sent on release")
			st = readInspect(ctx, t)
			require.True(t, st.Open && st.Handles, "the drag closed nothing: %+v", st)

			// Close: the handles go too.
			realClick(ctx, t, pointOf(ctx, t, `[].filter.call(__i.panel().querySelectorAll('button'), function (b) { return b.title === 'Close'; })[0]`, "Close"))
			st = readInspect(ctx, t)
			assert.False(t, st.Open, "the editor closed: %+v", st)
			assert.False(t, st.Handles, "the handles are gone after close: %+v", st)
			assert.False(t, st.Palette, "the palette is gone after close: %+v", st)
		})
	}
}

// Inspect is one click (the composer bar) or one key (Alt+Shift+I) away,
// not only under Tools, and the rule lookup understands CSS nesting as the
// browser parses it.
func TestE2E_Inspect_ShortcutBarAndNesting(t *testing.T) {
	ctx := startInspectPage(t, 1280, 800, "")
	var ignored any

	// Alt+Shift+I with the page focused: Inspect starts picking; again: it stops.
	realClick(ctx, t, pointOf(ctx, t, `__i.page('box-b')`, "box B"))
	altShiftI := func() {
		require.NoError(t, cdp.Run(ctx,
			input.DispatchKeyEvent(input.KeyRawDown).WithKey("I").WithCode("KeyI").WithWindowsVirtualKeyCode(73).WithModifiers(input.ModifierAlt|input.ModifierShift),
			input.DispatchKeyEvent(input.KeyUp).WithKey("I").WithCode("KeyI").WithWindowsVirtualKeyCode(73).WithModifiers(input.ModifierAlt|input.ModifierShift),
			cdp.Sleep(250*time.Millisecond)))
	}
	altShiftI()
	st := readInspect(ctx, t)
	require.True(t, st.Selecting || st.Open, "Alt+Shift+I starts Inspect: %+v", st)
	altShiftI()
	st = readInspect(ctx, t)
	require.False(t, st.Selecting || st.Open, "Alt+Shift+I again closes it: %+v", st)

	// The Inspect pill in the composer bar, with the real mouse.
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose')`, &ignored),
		cdp.Sleep(400*time.Millisecond)))
	var pill hitPoint
	evalJSON(ctx, t, `var b = __i.root().querySelector('.__devtool-compose-bar .__devtool-inspect-btn');
	  if (!b) return null; var r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, hit = __i.root().elementFromPoint(x, y);
	  return {x: x, y: y, hit: !!(hit && b.contains(hit)), inside: true};`, &pill)
	require.True(t, pill.Hit, "the Inspect pill in the composer bar takes a click: %+v", pill)
	var keys string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.root().querySelector('.__devtool-inspect-btn').getAttribute('aria-keyshortcuts')`, &keys)))
	assert.Equal(t, "Alt+Shift+I", keys, "the pill names its shortcut")
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(pill.X, pill.Y),
		cdp.Poll(`__i.state().selecting`, nil, cdp.WithPollingTimeout(5*time.Second))))

	// The nested rule `.nest { & .nest-w { width: 310px } }`, as Chrome parses it.
	var src struct {
		Selector string `json:"selector"`
		NestedIn string `json:"nestedIn"`
		Value    string `json:"value"`
	}
	evalJSON(ctx, t, `return __i.cw().__devtool_style_editor.authoredSource(__i.page('box-n'), 'width', '');`, &src)
	assert.Equal(t, "& .nest-w", src.Selector, "the nested rule is named as written")
	assert.Equal(t, ".nest", src.NestedIn, "and where it nests")
	assert.Equal(t, "310px", src.Value)
}

// The style editor covers box C (it opens at the right edge). Re-select must
// still pick it: the panel lets the pointer through while picking. The edit
// on box A must not follow to box C, and box C's change must name the rule
// that set the value it replaces.
func TestE2E_Inspect_PickUnderPanelLedgerAndSource(t *testing.T) {
	for _, vp := range []struct {
		w, h int64
		zoom string
	}{{1280, 800, ""}, {1920, 1080, "1.5"}} {
		t.Run(fmt.Sprintf("%dx%d zoom %q", vp.w, vp.h, vp.zoom), func(t *testing.T) {
			ctx := startInspectPage(t, vp.w, vp.h, vp.zoom)
			var ignored any
			fwField := `__i.weightField()`
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('box-a'))`, &ignored),
				cdp.Poll(`!!__i.panel()`, nil, cdp.WithPollingTimeout(5*time.Second)),
				cdp.Sleep(200*time.Millisecond)))

			// An edit on box A, not attached.
			realClick(ctx, t, pointOf(ctx, t, fwField, "box A's font-weight field"))
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fwField+`.select()`, &ignored),
				cdp.KeyEvent("300"), cdp.KeyEvent("\r"), cdp.Sleep(300*time.Millisecond)))
			var n int
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor.getChanges().length`, &n)))
			require.Equal(t, 1, n, "box A has one change in the ledger")

			// The premise: the panel covers box C's centre.
			var covered bool
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){ var c = __i.page('box-c').getBoundingClientRect(), p = __i.panel().getBoundingClientRect();
			  var x = c.left + c.width / 2, y = c.top + c.height / 2; return x > p.left && x < p.right && y > p.top && y < p.bottom; })()`, &covered)))
			require.True(t, covered, "premise broken: the style editor does not cover box C")

			// Re-select, then a real click where box C is, under the panel.
			realClick(ctx, t, pointOf(ctx, t, `[].filter.call(__i.panel().querySelectorAll('button'), function (b) { return b.title === 'Re-select element'; })[0]`, "Re-select"))
			var c hitPoint
			evalJSON(ctx, t, `var r = __i.page('box-c').getBoundingClientRect(), p = __i.toShell(r.left + r.width / 2, r.top + r.height / 2); return {x: p.x, y: p.y, hit: true, inside: true};`, &c)
			realClick(ctx, t, c)
			st := readInspect(ctx, t)
			require.True(t, st.Open && st.Palette, "Inspect is up after the pick: %+v", st)
			require.Contains(t, st.Selector, "box-c", "the click under the panel picked box C")
			var panelBack string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.panel().style.pointerEvents`, &panelBack)))
			assert.Equal(t, "", panelBack, "the panel takes the pointer again after the pick")
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor.getChanges().length`, &n)))
			assert.Equal(t, 0, n, "box A's change did not follow to box C")
			var stillCovered bool
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){ var c = __i.page('box-c').getBoundingClientRect(), p = __i.panel().getBoundingClientRect();
			  var x = c.left + c.width / 2, y = c.top + c.height / 2; return x > p.left && x < p.right && y > p.top && y < p.bottom; })()`, &stillCovered)))
			assert.False(t, stillCovered, "the panel moved off box C once it was picked")

			// Edit box C's font-weight: the change names .card.tall in the page's <style>.
			realClick(ctx, t, pointOf(ctx, t, fwField, "box C's font-weight field"))
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fwField+`.select()`, &ignored),
				cdp.KeyEvent("700"), cdp.KeyEvent("\r"), cdp.Sleep(300*time.Millisecond)))
			var ch struct {
				Property string `json:"property"`
				Original string `json:"original"`
				Current  string `json:"current"`
				Source   struct {
					Selector string `json:"selector"`
					Sheet    string `json:"sheet"`
					Value    string `json:"value"`
				} `json:"source"`
			}
			evalJSON(ctx, t, `return __i.cw().__devtool_style_editor.getChanges()[0];`, &ch)
			assert.Equal(t, "font-weight", ch.Property)
			assert.Equal(t, "500", ch.Original)
			assert.Equal(t, "700", ch.Current)
			assert.Equal(t, ".card.tall", ch.Source.Selector, "the rule that set box C's weight")
			assert.Equal(t, "a <style> block in the page", ch.Source.Sheet)
			assert.Equal(t, "500", ch.Source.Value)
		})
	}
}

// inspectScenario drives the preloaded editor in the content frame and reads
// the posted attachments from the shell, after asynchronous source mapping.
type inspectScenario struct {
	t   *testing.T
	ctx context.Context
}

const inspectBindings = `
  var cw = __i.cw(), se = cw.__devtool_style_editor, el = __i.page;
  var ind = window.__devtool_indicator, root = __i.croot();
  function padding(id) { return cw.getComputedStyle(el(id)).paddingTop; }
  function visible(selector, text) {
    var n = root.querySelector(selector);
    return !!(n && n.getClientRects().length && n.textContent.includes(text));
  }
`

// Bound the CDP round trip as well as the in-page timer. A blocked
// renderer cannot run the timer or return a synchronous evaluation.
func (s inspectScenario) eval(body string, out any) {
	s.t.Helper()
	ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
	defer cancel()
	evalJSON(ctx, s.t, inspectBindings+body, out)
}

func (s inspectScenario) check(body string) {
	s.t.Helper()
	var ok bool
	s.eval(body, &ok)
	require.True(s.t, ok, body)
}

func (s inspectScenario) wait(body string) {
	s.t.Helper()
	ctx, cancel := context.WithTimeout(s.ctx, 6*time.Second)
	defer cancel()
	require.NoError(s.t, cdp.Run(ctx, cdp.Poll("(function(){"+inspectBindings+body+"})()", nil,
		cdp.WithPollingTimeout(5*time.Second))), body)
}

func (s inspectScenario) attach() {
	s.t.Helper()
	s.check(`var btn = __i.panel().querySelector('#__devtool-style-attach-btn');
	  if (!btn || btn.disabled) return false;
      btn.click();
      var send = root.querySelector('[data-review-send]');
      if (!send) return false;
      send.click(); return true;`)
}

func (s inspectScenario) attachments(count int) []string {
	s.t.Helper()
	s.wait(fmt.Sprintf("return ind.state.attachments.length >= %d;", count))
	var blocks []string
	s.eval(`
	  return ind.state.attachments.map(function(a) {
	    return a.type === 'style-edit' ? ind.formatStyleEdit(a.data) : ind.formatStyleRuleEdit(a.data);
	  });`, &blocks)
	require.Len(s.t, blocks, count)
	return blocks
}
