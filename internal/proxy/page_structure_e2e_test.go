//go:build chromee2e

package proxy

// Real-browser tests for Tools → Page structure and the element context the
// picker attaches. jsdom has no layout, so the outline's boxes, the overlap
// hit test and the click on an entry at CSS zoom 1.5 (the demo zoom) are only
// proven here. The fixture holds one of each thing the view must name: a
// transform that traps a fixed toast, an opacity stacking context, a sticky
// header, a scroll container and two overlapping boxes.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const structurePage = `<!DOCTYPE html>
<html><head><title>Structure fixture</title><style>
  body { margin: 0; font: 16px/1.4 system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
  header.top { position: sticky; top: 0; z-index: 10; background: #1e293b; color: #fff; padding: 12px 20px; }
  main.layout { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; padding: 20px; }
  section.trap { transform: translateX(0); background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; height: 180px; }
  .toast { position: fixed; bottom: 16px; right: 16px; background: #0f172a; color: #fff; padding: 8px 12px; border-radius: 6px; }
  .fade { opacity: 0.85; background: #e0e7ff; border-radius: 8px; padding: 16px; }
  .list { overflow-y: auto; height: 140px; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; }
  .list p { margin: 0; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; }
  .boxes { display: flex; padding: 8px 0 40px; }
  #box-a, #box-b { width: 220px; height: 120px; border-radius: 8px; padding: 12px; box-sizing: border-box; }
  #box-a { background: #fde68a; }
  #box-b { background: #a7f3d0; position: relative; left: -60px; top: 30px; }
</style></head><body>
<header class="top"><b>Acme</b> dashboard</header>
<main class="layout">
  <section class="trap"><h2>Promo</h2><div class="inner"><div class="toast" id="toast">Saved</div></div></section>
  <div class="fade"><h3>Stats</h3><p>Opacity makes this a stacking context.</p></div>
  <div class="list"><p>One</p><p>Two</p><p>Three</p><p>Four</p><p>Five</p><p>Six</p></div>
  <div class="boxes"><div id="box-a">Box A</div><div id="box-b">Box B</div></div>
</main>
<div style="height: 900px"></div>
</body></html>`

// structureJS reads the Structure view in the shell's shadow root and reports
// where a click would land, in window pixels.
const structureJS = `
window.__s = {
  root: function () { return document.getElementById('__devtool-root').shadowRoot; },
  content: function () { return document.querySelector('iframe').contentWindow; },
  center: function (el) {
    var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    var hit = __s.root().elementFromPoint(x, y);
    return {x: x, y: y, hit: !!(hit && el.contains(hit)),
      inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth};
  },
  tool: function (label) {
    var b = [].filter.call(__s.root().querySelectorAll('.__devtool-tools-menu .__devtool-tool-btn'), function (b) {
      return b.textContent.trim() === label;
    })[0];
    return b ? __s.center(b) : null;
  },
  rows: function () {
    return [].map.call(__s.root().querySelectorAll('#__devtool-structure .__devtool-ps-row'), function (r) {
      return {label: r.querySelector('.__devtool-ps-label').textContent, text: r.textContent,
        id: r.getAttribute('data-id'), selected: r.getAttribute('aria-selected') === 'true',
        problem: r.getAttribute('data-problem') === 'true'};
    });
  },
  row: function (label) {
    var r = [].filter.call(__s.root().querySelectorAll('#__devtool-structure .__devtool-ps-row'), function (r) {
      return r.querySelector('.__devtool-ps-label').textContent === label;
    })[0];
    if (!r) return null;
    r.scrollIntoView({block: 'center'});
    return __s.center(r.querySelector('.__devtool-ps-line'));
  }
};`

type hitPoint struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Hit    bool    `json:"hit"`
	Inside bool    `json:"inside"`
}

type structureRow struct {
	Label    string `json:"label"`
	Text     string `json:"text"`
	ID       string `json:"id"`
	Selected bool   `json:"selected"`
	Problem  bool   `json:"problem"`
}

func startStructurePage(t *testing.T, w, h int64) context.Context {
	return startPageUnderProxy(t, structurePage, "box-b", w, h)
}

// startPageUnderProxy serves page behind the wrapping proxy and waits until
// the element with id readyID and the panel are up.
func startPageUnderProxy(t *testing.T, page, readyID string, w, h int64) context.Context {
	t.Helper()
	skipIfNoBrowser(t)
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(rw, page)
	}))
	t.Cleanup(backend.Close)
	ps := startWrapProxy(t, backend)
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:],
			cdp.Flag("headless", true), cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true),
			cdp.WindowSize(int(w), int(h)))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 120*time.Second)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.EmulateViewport(w, h),
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){
		  var f=document.querySelector('iframe'), c=f&&f.contentWindow, host=document.getElementById('__devtool-root');
		  return !!(c && c.__devtool_page_structure && c.document.getElementById('`+readyID+`') && host && host.shadowRoot &&
		    window.__devtool_indicator && window.__devtool_indicator.state.panel);
		})()`, nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(structureJS, &ignored)))
	return ctx
}

// openStructure opens the panel on the composer and clicks Tools → Page
// structure with the real mouse.
func openStructure(ctx context.Context, t *testing.T) {
	t.Helper()
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`window.__devtool_indicator.togglePanel(false)`, &ignored), cdp.Sleep(350*time.Millisecond),
		cdp.Evaluate(`window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose')`, &ignored),
		cdp.Sleep(400*time.Millisecond)))
	var tools hitPoint
	evalJSON(ctx, t, `return __s.center(__s.root().querySelector('.__devtool-tools > button'));`, &tools)
	require.True(t, tools.Hit, "the Tools button takes a click: %+v", tools)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(tools.X, tools.Y), cdp.Sleep(150*time.Millisecond)))
	var entry *hitPoint
	evalJSON(ctx, t, `return __s.tool('Page structure');`, &entry)
	require.NotNil(t, entry, "Page structure is in the Tools menu")
	require.True(t, entry.Hit && entry.Inside, "Page structure takes a click: %+v", entry)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(entry.X, entry.Y),
		cdp.Poll(`!!__s.root().querySelector('#__devtool-structure .__devtool-ps-row')`, nil, cdp.WithPollingTimeout(5*time.Second))))
}

func rowByLabel(rows []structureRow, label string) *structureRow {
	for i := range rows {
		if rows[i].Label == label {
			return &rows[i]
		}
	}
	return nil
}

func TestE2E_PageStructure_NamesEveryContextAndTheOverlap(t *testing.T) {
	for _, vp := range []struct {
		w, h int64
		zoom string
	}{{1280, 800, ""}, {1920, 1080, "1.5"}} {
		t.Run(fmt.Sprintf("%dx%d zoom %q", vp.w, vp.h, vp.zoom), func(t *testing.T) {
			ctx := startStructurePage(t, vp.w, vp.h)
			var ignored any
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`document.documentElement.style.zoom = '`+vp.zoom+`'`, &ignored)))
			openStructure(ctx, t)

			var rows []structureRow
			evalJSON(ctx, t, `return __s.rows();`, &rows)
			for _, want := range []struct{ label, has string }{
				{"header.top", "positioned: sticky"},
				{"header.top", "stacking context · position: sticky"},
				{"section.trap", "containing block for 1 fixed descendant · transform: matrix(1, 0, 0, 1, 0, 0)"},
				{"section.trap", "stacking context · transform: matrix(1, 0, 0, 1, 0, 0)"},
				{"div#toast.toast", "positioned: fixed"},
				{"div.fade", "stacking context · opacity: 0.85"},
				{"div.list", "scroll container · overflow: auto"},
				{"main.layout", "grid 2 cols"},
				{"div#box-b", "positioned: relative"},
			} {
				r := rowByLabel(rows, want.label)
				if assert.NotNil(t, r, "the outline lists %s", want.label) {
					assert.Contains(t, r.Text, want.has, "%s names its cause", want.label)
				}
			}
			boxA := rowByLabel(rows, "div#box-a")
			require.NotNil(t, boxA, "the covered box is in the outline")
			assert.True(t, boxA.Problem, "the covered box is flagged")
			assert.Contains(t, boxA.Text, "overlap")
			toast := rowByLabel(rows, "div#toast.toast")
			require.NotNil(t, toast)
			assert.Contains(t, toast.Text, "containing-block trap")

			var problems []string
			evalJSON(ctx, t, `return [].map.call(__s.root().querySelectorAll('.__devtool-ps-problem'), function (b) {
			  return b.getAttribute('data-check') + ': ' + b.textContent; });`, &problems)
			assert.Contains(t, problems, "overlap: overlap#box-b over #box-a")
			assert.Contains(t, strings.Join(problems, "\n"), "containing-block-trap: ")

			// A real click on an entry selects it and draws it on the page.
			var at hitPoint
			evalJSON(ctx, t, `return __s.row('section.trap');`, &at)
			require.True(t, at.Hit && at.Inside, "the section.trap entry takes a click: %+v", at)
			require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(at.X, at.Y), cdp.Sleep(150*time.Millisecond)))
			evalJSON(ctx, t, `return __s.rows();`, &rows)
			sel := rowByLabel(rows, "section.trap")
			require.NotNil(t, sel)
			assert.True(t, sel.Selected, "the clicked entry is selected")
			var drawn int
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
			  var c = __s.content(), host = c.document.getElementById('__devtool-root');
			  var o = host && host.shadowRoot && host.shadowRoot.getElementById('__devtool-structure-overlay');
			  return o ? o.querySelectorAll('.__devtool-structure-box').length : 0; })()`, &drawn)))
			assert.GreaterOrEqual(t, drawn, 1, "the selected box is outlined on the page")

			// Show on page: every context box, colour-coded, with the legend.
			var show hitPoint
			evalJSON(ctx, t, `return __s.center(__s.root().querySelector('.__devtool-ps-show'));`, &show)
			require.True(t, show.Hit, "Show on page takes a click: %+v", show)
			require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(show.X, show.Y), cdp.Sleep(200*time.Millisecond)))
			var shown struct {
				Boxes  int  `json:"boxes"`
				Legend bool `json:"legend"`
			}
			evalJSON(ctx, t, `var c = __s.content(), o = c.document.getElementById('__devtool-root').shadowRoot.getElementById('__devtool-structure-overlay');
			  var lg = __s.root().querySelector('.__devtool-ps-legend');
			  return {boxes: o.querySelectorAll('.__devtool-structure-box').length, legend: !lg.hidden && lg.getBoundingClientRect().height > 0};`, &shown)
			assert.GreaterOrEqual(t, shown.Boxes, 6, "every context box is drawn")
			assert.True(t, shown.Legend, "the legend shows")

			// No label covers another, and none leaves the viewport: the
			// sticky header touches the top edge, so its label goes inside it
			// rather than below, where section.trap's label sits.
			var labels []struct {
				Text string  `json:"text"`
				X    float64 `json:"x"`
				Y    float64 `json:"y"`
				W    float64 `json:"w"`
				H    float64 `json:"h"`
				VW   float64 `json:"vw"`
			}
			evalJSON(ctx, t, `var c = __s.content(), o = c.document.getElementById('__devtool-root').shadowRoot.getElementById('__devtool-structure-overlay');
			  return [].map.call(o.querySelectorAll('.__devtool-structure-label'), function (l) {
			    var r = l.getBoundingClientRect();
			    return {text: l.textContent, x: r.left, y: r.top, w: r.width, h: r.height, vw: c.innerWidth}; });`, &labels)
			require.GreaterOrEqual(t, len(labels), 6, "every drawn box has a label")
			sawHeader := false
			for i, a := range labels {
				assert.GreaterOrEqual(t, a.Y, 0.0, "label %q stays on screen", a.Text)
				assert.LessOrEqual(t, a.X+a.W, a.VW+0.5, "label %q stays on screen", a.Text)
				if strings.HasPrefix(a.Text, "header.top") {
					sawHeader = true
				}
				for _, b := range labels[i+1:] {
					ov := a.X < b.X+b.W-0.5 && b.X < a.X+a.W-0.5 && a.Y < b.Y+b.H-0.5 && b.Y < a.Y+a.H-0.5
					assert.False(t, ov, "label %q (%v,%v %vx%v) covers %q (%v,%v %vx%v)", a.Text, a.X, a.Y, a.W, a.H, b.Text, b.X, b.Y, b.W, b.H)
				}
			}
			assert.True(t, sawHeader, "the sticky header is labelled: %+v", labels)
			// section.trap is selected: the selection's outline replaces its
			// Show on page box, so each element is labelled once.
			trapLabels, toastLabels := 0, 0
			for _, l := range labels {
				if strings.Contains(l.Text, "section.trap") {
					trapLabels++
				}
				if strings.Contains(l.Text, "div#toast.toast") {
					toastLabels++
				}
			}
			assert.Equal(t, 1, trapLabels, "the selected section.trap is labelled once: %+v", labels)
			assert.Equal(t, 1, toastLabels, "the trapped toast is labelled once: %+v", labels)

			if dir := os.Getenv("AGNT_E2E_SHOT_DIR"); dir != "" {
				var png []byte
				require.NoError(t, cdp.Run(ctx, cdp.CaptureScreenshot(&png)))
				name := "page-structure-zoom1.png"
				if vp.zoom != "" {
					name = "page-structure-zoom" + vp.zoom + ".png"
				}
				require.NoError(t, os.WriteFile(filepath.Join(dir, name), png, 0o644))
			}
		})
	}
}

// Picking an element inside the transform trap attaches its ancestor chain,
// and the message the AI receives names the trap as its containing block.
//
// At CSS zoom 1.5 on the shell (the demo recorder's uiZoom) the pointer is in
// zoomed pixels and the content frame hit-tests in its own: the picker must
// scale, or it picks whatever sits at the unscaled point (html, past the page).
func TestE2E_ElementPick_SendsTheContainingBlock(t *testing.T) {
	for _, zoom := range []string{"", "1.5"} {
		t.Run(fmt.Sprintf("zoom %q", zoom), func(t *testing.T) { elementPickSendsTheContainingBlock(t, zoom) })
	}
}

func elementPickSendsTheContainingBlock(t *testing.T, zoom string) {
	ctx := startStructurePage(t, 1280, 800)
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`document.documentElement.style.zoom = '`+zoom+`'`, &ignored), cdp.Sleep(200*time.Millisecond)))
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
	  window.__sent = [];
	  var orig = WebSocket.prototype.send;
	  WebSocket.prototype.send = function (d) { try { window.__sent.push(JSON.parse(d)); } catch (e) {} return orig.call(this, d); };
	  window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose');
	})()`, &ignored), cdp.Sleep(400*time.Millisecond)))

	var pick hitPoint
	evalJSON(ctx, t, `var b = [].filter.call(__s.root().querySelectorAll('.__devtool-compose-bar .__devtool-tool-btn'), function (b) {
	  return b.textContent.trim() === 'Element'; })[0]; return __s.center(b);`, &pick)
	require.True(t, pick.Hit, "the Element button takes a click: %+v", pick)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(pick.X, pick.Y), cdp.Sleep(300*time.Millisecond)))

	// The content frame is fullscreen; under shell zoom its pixels are scaled
	// by the frame's width over the content viewport's.
	var toast struct{ X, Y float64 }
	evalJSON(ctx, t, `var f = document.querySelector('iframe').getBoundingClientRect(), w = __s.content();
	  var k = f.width / w.innerWidth;
	  var r = w.document.getElementById('toast').getBoundingClientRect();
	  return {X: f.left + (r.left + r.width / 2) * k, Y: f.top + (r.top + r.height / 2) * k};`, &toast)
	require.NoError(t, cdp.Run(ctx,
		cdp.MouseEvent("mouseMoved", toast.X, toast.Y), cdp.Sleep(100*time.Millisecond),
		cdp.MouseEvent("mouseMoved", toast.X+1, toast.Y), cdp.Sleep(150*time.Millisecond),
		cdp.MouseClickXY(toast.X+1, toast.Y), cdp.Sleep(300*time.Millisecond)))

	var att struct {
		Selector   string `json:"selector"`
		CB         string `json:"cb"`
		Cause      string `json:"cause"`
		Breadcrumb string `json:"breadcrumb"`
	}
	evalJSON(ctx, t, `var a = window.__devtool_indicator.state.attachments.filter(function (a) { return a.type === 'element'; })[0];
	  if (!a) return {};
	  var c = a.data.context || {containingBlock: {}};
	  return {selector: a.data.selector, cb: c.containingBlock.label, cause: c.containingBlock.cause, breadcrumb: a.data.breadcrumb || ''};`, &att)
	require.Contains(t, att.Selector, "toast", "the picker attached the toast")
	assert.Equal(t, "section.trap", att.CB)
	assert.Equal(t, "transform: matrix(1, 0, 0, 1, 0, 0)", att.Cause)
	assert.Contains(t, att.Breadcrumb, "section.trap(transform → containing block) › div#toast.toast")

	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
	  var ta = __s.root().querySelector('#__devtool-message');
	  ta.value = 'why does the toast not stick to the window?';
	  ta.dispatchEvent(new Event('input', {bubbles: true}));
	  [].filter.call(__s.root().querySelectorAll('button'), function (b) { return b.title === 'Send message (Ctrl+Enter)'; })[0].click();
	})()`, &ignored), cdp.Sleep(300*time.Millisecond)))
	var message string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
	  var m = window.__sent.filter(function (m) { return m.type === 'panel_message'; })[0];
	  return m ? m.data.payload.message : ''; })()`, &message)))
	assert.Contains(t, message, "containing block: section.trap `")
	assert.Contains(t, message, "(transform: matrix(1, 0, 0, 1, 0, 0)) — a trap: not the viewport")
	assert.Contains(t, message, "section.trap ")
	assert.Contains(t, message, "CONTAINING BLOCK of this element (transform: matrix(1, 0, 0, 1, 0, 0))")
}

const popupPage = `<!DOCTYPE html>
<html><head><title>Popup fixture</title><style>
  body { margin: 0; font: 16px/1.4 system-ui, sans-serif; background: #f8fafc; }
  .grid { display: grid; gap: 16px; padding: 20px; width: 520px; }
  .card { background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; }
  .head { display: flex; justify-content: space-between; }
  .filter { position: relative; }
  .menu { position: absolute; right: 0; top: 100%; z-index: 100; width: 180px; background: #fff;
    border: 1px solid #94a3b8; display: flex; flex-direction: column; }
  .menu button { padding: 10px; border: 0; background: none; text-align: left; }
  .chart { height: 60px; background: #99f6e4; margin-top: 8px; }
  .stale { opacity: 0.94; }
  #next { position: relative; height: 160px; }
</style></head><body>
<div class="grid">
  <article class="card stale"><div class="head"><b>Throughput</b>
    <div class="filter"><button id="btn" aria-expanded="true" aria-controls="menu">Region</button>
      <div class="menu" id="menu" MENUATTRS><button>North</button><button>South</button><button>East</button><button>West</button></div></div></div>
    <div class="chart" id="chart"></div></article>
  <article class="card" id="next">Next card</article>
</div>
</body></html>`

// An open dropdown covering its own card is not an overlap; the card painted
// over the open menu (the menu's card has opacity, so its z-index stays inside
// it) is. A plain absolute box with no popup signal is still reported.
func TestE2E_FindOverlaps_OpenPopup(t *testing.T) {
	type finding struct {
		Selector string `json:"selector"`
		Cause    string `json:"cause"`
	}
	run := func(t *testing.T, page string) []finding {
		ctx := startPageUnderProxy(t, page, "next", 1280, 800)
		var out []finding
		evalJSON(ctx, t, `return document.querySelector('iframe').contentWindow.__devtool_layout.findOverlaps().findings.map(function (f) {
		  return {selector: f.selector, cause: f.cause}; });`, &out)
		return out
	}
	covers := func(fs []finding, selector, cause string) bool {
		for _, f := range fs {
			if strings.Contains(f.Selector, selector) && strings.Contains(f.Cause, cause) {
				return true
			}
		}
		return false
	}

	t.Run("open popup", func(t *testing.T) {
		fs := run(t, strings.Replace(popupPage, "MENUATTRS", `role="menu"`, 1))
		assert.True(t, covers(fs, "menu", "next"), "the card painted over the open menu is reported: %+v", fs)
		for _, f := range fs {
			assert.NotContains(t, f.Cause, "menu", "the open menu over its own card is not an overlap: %+v", fs)
		}
	})
	t.Run("trigger controls it", func(t *testing.T) {
		fs := run(t, strings.Replace(popupPage, "MENUATTRS", "", 1))
		assert.True(t, covers(fs, "menu", "next"), "the card painted over the open menu is reported: %+v", fs)
		for _, f := range fs {
			assert.NotContains(t, f.Cause, "menu", "aria-expanded + aria-controls marks the popup: %+v", fs)
		}
	})
	t.Run("plain absolute box", func(t *testing.T) {
		page := strings.Replace(popupPage, "MENUATTRS", "", 1)
		page = strings.Replace(page, `aria-expanded="true" aria-controls="menu"`, "", 1)
		fs := run(t, page)
		assert.True(t, covers(fs, "chart", "menu"), "a stray absolute box over the chart is still an overlap: %+v", fs)
	})
}
