//go:build chromee2e

package proxy

// Screenshots of the Inspect editors for design review. Skipped unless
// AGNT_INSPECT_SHOTS names a directory to write PNGs into.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

const shotsPage = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Editors</title><style>
body { margin: 0; padding: 32px; font-family: Georgia, serif; background: #f8fafc; }
.card { width: 220px; padding: 16px; margin: 12px; display: inline-block; background: #fff; border-radius: 12px;
  box-shadow: 0 8px 24px rgba(15,23,42,.12), 0 1px 2px rgba(15,23,42,.08); }
.hero { height: 140px; background-image: linear-gradient(135deg, #6366f1, #ec4899 60%, #f59e0b); border-radius: 16px; }
.grid { display: grid; grid-template-columns: 200px minmax(0, 1fr) minmax(0, 2fr); gap: 16px; margin-top: 24px; }
.grid > div { background: #e0e7ff; height: 60px; }
h1 { font-family: Georgia, serif; text-shadow: 0 2px 4px rgba(0,0,0,.2); }
</style></head><body><h1 id="title">Design on the live page</h1><div class="hero" id="hero"></div>
<div class="card" id="c1">Card one</div><div class="card" id="c2">Card two</div><div class="card" id="c3">Card three</div>
<div class="grid" id="grid"><div></div><div></div><div></div></div></body></html>`

func TestE2E_Inspect_EditorShots(t *testing.T) {
	dir := os.Getenv("AGNT_INSPECT_SHOTS")
	if dir == "" {
		t.Skip("set AGNT_INSPECT_SHOTS to a directory to write editor screenshots")
	}
	skipIfNoBrowser(t)
	require.NoError(t, os.MkdirAll(dir, 0o755))
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(rw, shotsPage)
	}))
	t.Cleanup(backend.Close)
	ps := startWrapProxy(t, backend)
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("headless", true), cdp.Flag("no-sandbox", true),
			cdp.Flag("disable-gpu", true), cdp.WindowSize(1440, 900))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 180*time.Second)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 900), cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){ var f=document.querySelector('iframe'), c=f&&f.contentWindow; return !!(c && c.__devtool_style_editor && (!c.__devtool_style_editor.ensure || (c.__devtool_style_editor.ensure().catch(function(){}), c.__devtool_style_editor.isLoaded())) && c.document.getElementById('grid')); })()`,
			nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(inspectJS, &ignored)))
	shot := func(name string) {
		var buf []byte
		require.NoError(t, cdp.Run(ctx, cdp.Sleep(500*time.Millisecond), cdp.FullScreenshot(&buf, 90)))
		require.NoError(t, os.WriteFile(filepath.Join(dir, name+".png"), buf, 0o644))
	}
	open := func(id, prop, btn string) {
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
		  var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
		  se.open(cw.document.getElementById(%q));
		  setTimeout(function(){ var p = __i.panel(), row = p.querySelector('[data-property-row="%s"]');
		    if (row) { row.scrollIntoView({block: 'center'}); var b = row.querySelector('%s'); if (b) b.click(); } }, 300);
		})()`, id, prop, btn), &ignored), cdp.Sleep(900*time.Millisecond)))
	}
	open("c1", "padding", "[data-unit-button]")
	shot("01-panel-unit-menu")
	open("title", "font-family", "[data-font-button]")
	shot("02-font-picker")
	open("c1", "box-shadow", "[data-shadow-button]")
	shot("03-shadow-editor")
	open("hero", "background-image", "[data-gradient-button]")
	shot("04-gradient-editor")
	openRedesignRow(t, ctx, "grid", "grid-template-columns", "[data-grid-editor]")
	shot("05-grid-editor")
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate("__i.cw().__devtool_board.close({discard:true})", nil)))
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){ var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
	  se.open(cw.document.getElementById('c1'));
	  setTimeout(function(){ ['c2','c3'].forEach(function(id){ if (se.addToSelection) se.addToSelection(cw.document.getElementById(id)); }); }, 300); })()`, &ignored),
		cdp.Poll(`__i.panel()?.querySelector('[data-scope-picker]')?.textContent.includes('3 matches')`, nil)))
	shot("06-multi-select")
}

// TestE2E_Inspect_EditorPopoversStayInPanel opens the font, shadow
// and gradient editors at panel widths 320 and 360, and requires each popover
// inside the panel's content box (below the title bar and Scope row) and the
// viewport (§5).
func TestE2E_Inspect_EditorPopoversStayInPanel(t *testing.T) {
	skipIfNoBrowser(t)
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(rw, shotsPage)
	}))
	t.Cleanup(backend.Close)
	ps := startWrapProxy(t, backend)
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("headless", true), cdp.Flag("no-sandbox", true),
			cdp.Flag("disable-gpu", true), cdp.WindowSize(1440, 900))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 180*time.Second)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 900), cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){ var f=document.querySelector('iframe'), c=f&&f.contentWindow; return !!(c && c.__devtool_style_editor && (!c.__devtool_style_editor.ensure || (c.__devtool_style_editor.ensure().catch(function(){}), c.__devtool_style_editor.isLoaded())) && c.document.getElementById('grid')); })()`,
			nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(inspectJS, &ignored)))
	for _, pw := range []int{320, 360} {
		for _, c := range []struct{ id, prop, btn, pop string }{
			{"title", "font-family", "[data-font-button]", "[data-font-picker]"},
			{"c1", "box-shadow", "[data-shadow-button]", "[data-shadow-editor]"},
			{"hero", "background-image", "[data-gradient-button]", "[data-gradient-editor]"},
		} {
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
			  var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
			  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x: 20, y: 10, w: %d}));
			  se.open(cw.document.getElementById(%q));
			})()`, pw, c.id), &ignored), cdp.Sleep(400*time.Millisecond)))
			var got struct {
				Found  bool   `json:"found"`
				Opened bool   `json:"opened"`
				Where  string `json:"where"`
			}
			evalJSON(ctx, t, fmt.Sprintf(`var p = __i.panel(), row = p.querySelector('[data-property-row="%s"]');
			  if (!row) return {found: false};
			  row.scrollIntoView({block: 'center'}); var b = row.querySelector('%s'); if (!b) return {found: false};
			  b.click(); var pop = __i.croot().querySelector('%s') || p.querySelector('%s');
			  if (!pop) return {found: true, opened: false};
			  var r = pop.getBoundingClientRect(), q = p.getBoundingClientRect(), cw = __i.cw();
			  var c = p.querySelector('#__devtool-style-content').getBoundingClientRect();
			  var ok = r.left >= q.left - 0.5 && r.right <= q.right + 0.5 && r.left >= 0 && r.right <= cw.innerWidth &&
			    r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 && r.bottom <= cw.innerHeight + 0.5;
			  return {found: true, opened: true, where: ok ? '' : JSON.stringify({l: r.left, r: r.right, t: r.top, b: r.bottom, pl: q.left, pr: q.right, ct: c.top, cb: c.bottom})};`,
				c.prop, c.btn, c.pop, c.pop), &got)
			require.True(t, got.Found, "%s row and editor button at panel %d", c.prop, pw)
			require.True(t, got.Opened, "%s editor opened at panel %d", c.prop, pw)
			// Placement settles within a frame or two after the panel re-places
			// itself around the selection; judge the settled geometry.
			for i := 0; i < 20 && got.Where != ""; i++ {
				require.NoError(t, cdp.Run(ctx, cdp.Sleep(100*time.Millisecond)))
				evalJSON(ctx, t, fmt.Sprintf(`var p = __i.panel(), pop = __i.croot().querySelector('%s') || p.querySelector('%s');
				  var r = pop.getBoundingClientRect(), q = p.getBoundingClientRect(), cw = __i.cw();
				  var c = p.querySelector('#__devtool-style-content').getBoundingClientRect();
				  var ok = r.left >= q.left - 0.5 && r.right <= q.right + 0.5 && r.left >= 0 && r.right <= cw.innerWidth &&
				    r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 && r.bottom <= cw.innerHeight + 0.5;
				  return {found: true, opened: true, where: ok ? '' : JSON.stringify({l: r.left, r: r.right, t: r.top, b: r.bottom, pl: q.left, pr: q.right, ct: c.top, cb: c.bottom})};`, c.pop, c.pop), &got)
			}
			require.Empty(t, got.Where, "%s editor stays inside the panel's content box and the viewport at panel %d", c.prop, pw)
		}
	}
}

// Exercise the same lazy path as the review shots even without AGNT_INSPECT_SHOTS.
func openRedesignRow(t *testing.T, ctx context.Context, id, prop, editor string) {
	t.Helper()
	var placed any
	err := cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(() => {
	  const w = __i.cw(), se = w.__devtool_style_editor;
	  w.__devtool_board.close({discard:true});
	  if (se.isOpen()) se.close();
	  se.open(__i.page(%q));
	  const action = __i.panel().querySelector('[data-redesign-property="%s"]');
	  if (!action || action.textContent !== 'Open in Redesign') throw Error('Missing redesign action');
	  action.click();
	})()`, id, prop), nil), cdp.Poll(fmt.Sprintf(`(() => {
	  const w = __i.cw(), doc = w.__devtool_board.current();
	  const panel = w.document.querySelector('[data-agnt-board]')?.shadowRoot;
	  const where = w.__devtool_board.where();
	  if (where?.state === 'evicted' && panel?.querySelector('.away')?.textContent.includes('cannot occupy the original box')) {
	    // The board cannot take the box of a transformed component, or of one
	    // on a line of text. Any other refusal is a fault.
	    const css = w.getComputedStyle(__i.page(%q));
	    if (css.transform === 'none' && !css.display.startsWith('inline')) return 'refused';
	    panel.querySelector('.away button.primary').click();
	    return false;
	  }
	  const canvas = where?.onPage ? __i.page('__devtool-board-spot')?.shadowRoot : panel;
	  const item = canvas?.querySelector('[data-b].sel');
	  const active = panel?.querySelector('[data-board-tool][aria-pressed=true]');
	  const control = panel?.querySelector('[data-board-tools][open] %s');
	  return !!item && !!active && !!panel.querySelector("[data-board-editor]")?.offsetWidth && !w.__devtool_style_editor.isOpen() &&
	    doc.redesign.provenance[item.dataset.b].selector === %q &&
	    !!(control?.offsetWidth || control?.closest('[data-board-css]')?.offsetWidth);
	})()`, id, editor, "#"+id), &placed, cdp.WithPollingTimeout(25*time.Second)))
	if err != nil || placed != true {
		var why string
		evalJSON(ctx, t, `const w=__i.cw(), p=w.document.querySelector('[data-agnt-board]')?.shadowRoot,
		  item=(__i.page('__devtool-board-spot')?.shadowRoot || p)?.querySelector('[data-b].sel');
		  return JSON.stringify({away:p?.querySelector(".away")?.innerText,selected:item?.dataset.b,selector:w.__devtool_board.current()?.redesign?.provenance[item?.dataset.b]?.selector,
		  tools:p?.querySelector('[data-board-tools]')?.innerText, toast:p?.querySelector('.toast')?.innerText,
		  panel:__i.panel()?.innerText.slice(0,300)});`, &why)
		t.Fatalf("%s %s: %v %v %s", id, prop, placed, err, why)
	}
}

func TestE2E_Inspect_OpenInRedesign(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 900, shotsPage, "grid")
	openRedesignRow(t, ctx, "grid", "grid-template-columns", "[data-grid-add]")
	checkBoardToolLayout(t, ctx)
	openRedesignRow(t, ctx, "hero", "clip-path", "[data-clip-preset=Triangle]")
	checkBoardToolLayout(t, ctx)
	openRedesignRow(t, ctx, "c1", "transform", "[data-transform-add]")
	checkBoardToolLayout(t, ctx)
}

func TestE2E_Inspect_DesignToolsOnBoard(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 900, shotsMorePage(), "layout")
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.page('c2').style.maskImage = 'linear-gradient(black, transparent)'`, nil)))
	for _, tc := range []struct{ id, prop, ready string }{
		{"hero", "transform", "[data-transform-editor]"},
		{"layout", "grid-template-rows", "[data-grid-add]"},
		{"hero", "backdrop-filter", "[data-filter-editor]"},
		{"hero", "transform-origin", "[data-transform-editor]"},
		{"badge", "animation", "[data-motion-editor]"},
		{"layout", "grid-template-areas", "[data-grid-areas-editor]"},
		{"head", "grid-row", "[data-grid-place-editor]"},
		{"badge", "animation-name", `[aria-label="Animation name"]`},
		{"hero", "transition", "[data-motion-editor]"},
		{"hero", "filter", "[data-filter-editor]"},
		{"c1", "mix-blend-mode", "[data-blend-editor]"},
		{"c1", "perspective-origin", `[aria-label="perspective-origin CSS"]`},
		{"c1", "rotate", `[aria-label="rotate CSS"]`},
		{"c2", "mask-image", `[aria-label="Mask size"]`},
	} {
		t.Run(tc.prop, func(t *testing.T) {
			openRedesignRow(t, ctx, tc.id, tc.prop, tc.ready)
			checkBoardToolLayout(t, ctx)
			switch tc.id {
			case "hero":
				var transform string
				evalJSON(ctx, t, `return __i.cw().__devtool_board.current().root.style.transform;`, &transform)
				require.Contains(t, transform, "rotate(")
				require.Contains(t, transform, "scale(")
			case "badge":
				var atRest bool
				evalJSON(ctx, t, `const doc = __i.cw().__devtool_board.current();
				  return !doc.root.style.opacity && !!doc.root.keyframes && doc.redesign.summary.includes('at rest');`, &atRest)
				require.True(t, atRest)
			}
		})
	}
}

func TestE2E_Inspect_RedesignGridGeometry(t *testing.T) {
	for _, tc := range []struct{ id, prop, editor string }{
		{"editions", "grid-template-columns", "[data-grid-track-min-value]"},
		{"layout", "grid-template-areas", "[data-grid-areas-editor]"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			ctx := startInspectFixture(t, 1440, 900, shotsMorePage(), "layout")
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(() => {
			  const w = __i.cw(), d = w.document;
			  d.body.appendChild(__i.page('collection').content.cloneNode(true));
			  const live = __i.page(%q);
			  live.scrollIntoView({block:'center'});
			  w.gridTracks = el => {
			    const css = w.getComputedStyle(el);
			    return [css.gridTemplateColumns,css.gridTemplateRows].map(v => v.match(/[0-9.]+px/g)?.length);
			  };
			  w.liveTracks = w.gridTracks(live);
			  w.afterGrid = live.nextElementSibling;
			})()`, tc.id), nil)))
			openRedesignRow(t, ctx, tc.id, tc.prop, tc.editor)
			var result string
			evalJSON(ctx, t, `const w = __i.cw(), spot = __i.page('__devtool-board-spot');
			  const grid = spot.shadowRoot.querySelector('.agb');
			  const tracks = w.gridTracks(grid);
			  const bounds = grid.getBoundingClientRect();
			  const props = w.document.querySelector('[data-agnt-board]').shadowRoot.querySelector('.design-props').getBoundingClientRect();
			  if (props.left < bounds.right && props.right > bounds.left && props.top < bounds.bottom && props.bottom > bounds.top)
			    return 'Properties covers the grid';
			  const marks = spot.shadowRoot.querySelectorAll('[data-grid-area-label],[data-grid-track-box],[data-grid-boundary],[data-grid-gap-handle]');
			  if (!marks.length) return 'missing on-page grid overlays';
			  for (const mark of marks) {
			    const m = mark.getBoundingClientRect();
			    if (m.left<bounds.left-1 || m.right>bounds.right+1 || m.top<bounds.top-1 || m.bottom>bounds.bottom+1)
			      return 'on-page overlay outside grid '+JSON.stringify({m,bounds});
			  }
			  if (w.__devtool_board.where().breakpoint !== 'base') return 'implicit override';
			  if (tracks.some((n,i)=> !n || n !== w.liveTracks[i])) return JSON.stringify({tracks,live:w.liveTracks});
			  const limit = Math.min(spot.getBoundingClientRect().bottom,w.afterGrid.getBoundingClientRect().top);
			  if ([grid,...grid.children].some(el=>el.getBoundingClientRect().bottom > limit+1)) return 'grid overflow';
			  return '';`, &result)
			require.Empty(t, result)
		})
	}
}

// Check the unassisted handoff before any screenshot helper can scroll the
// editor, dismiss a notice or resize Properties.
func TestE2E_Inspect_RedesignEditorGeometry(t *testing.T) {
	for _, tt := range []struct{ name, zoom, spacing string }{
		{"zoom1", "1", ""},
		{"zoom1.5", "1.5", ""},
		// Text is wider in other fonts.
		{"zoom1 wide text", "1", "0.35em"},
		{"zoom1.5 wide text", "1.5", "0.35em"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := startInspectPageWith(t, 1280, 800, tt.zoom, true, shotsMorePage(), "layout", 120*time.Second)
			for _, tc := range []struct{ prop, ready string }{
				{"grid-template-areas", "[data-grid-areas-editor]"},
				{"grid-template-columns", "[data-grid-add]"},
			} {
				openRedesignRow(t, ctx, "layout", tc.prop, tc.ready)
				for _, full := range []bool{false, true} {
					if full {
						require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_board.fullScreen()`, nil)))
					}
					if full && tt.spacing != "" {
						require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(() => {
						  const d = __i.cw().document, root = d.querySelector('[data-agnt-board]').shadowRoot;
						  root.appendChild(d.createElement('style')).textContent = '.bar, .bar * { letter-spacing:%s !important }';
						})()`, tt.spacing), nil)))
					}
					require.NoError(t, cdp.Run(ctx, cdp.Poll(fmt.Sprintf(`(() => {
					  const w = __i.cw(), board = w.__devtool_board;
					  const root = w.document.querySelector('[data-agnt-board]').shadowRoot;
					  function measure() {
					      const insp = root.querySelector('.insp'), editor = root.querySelector('[data-board-editor]');
					      const body = editor?.querySelector('[data-ui-kit=body]');
					      if (!body || !editor.querySelector(%q)) return 'missing editor body';
					      const box = insp.getBoundingClientRect(), r = body.getBoundingClientRect();
					      const visible = Math.min(box.bottom,r.bottom,w.innerHeight)-Math.max(box.top,r.top,0);
					      if (!r.height || visible+1 < Math.min(r.height,240)) return 'editor visible '+visible+' of '+r.height;
					      const canvas = board.where().onPage ? __i.page('__devtool-board-spot').shadowRoot : root;
					      const selected = canvas.querySelector('[data-b].sel'), item = selected.getBoundingClientRect();
					      const outline = w.getComputedStyle(selected);
					      if (outline.outlineStyle !== 'solid' || outline.outlineWidth !== '2px') return 'selection has no outline';
					      const props = (insp.closest('.design-props') || insp).getBoundingClientRect();
					      // A wide component scrolls inside the full-screen stage. Its
					      // layout rect extends past the stage's visible clipping edge.
					      const stage = root.querySelector('.redesign .stage');
					      const visibleCanvas = stage ? stage.getBoundingClientRect() : item;
					      if (props.left < visibleCanvas.right && props.right > visibleCanvas.left &&
					          props.top < visibleCanvas.bottom && props.bottom > visibleCanvas.top)
					        return 'Properties covers the component';
					      const frame = canvas.querySelector('.frame').getBoundingClientRect();
					      const inside = (a,b) => a.left>=b.left-1 && a.right<=b.right+1 && a.top>=b.top-1 && a.bottom<=b.bottom+1;
					      // At zoom 1.5 the shared edge of two buttons that only touch
					      // differs by up to 0.00004px of arithmetic error.
					      const overlaps = (a,b) => a.left+.01<b.right && b.left+.01<a.right && a.top+.01<b.bottom && b.top+.01<a.bottom;
					      const marks = canvas.querySelectorAll('[data-grid-overlay], [data-grid-areas-overlay] > div, [data-grid-area-label], [data-grid-track-box], [data-grid-boundary], [data-grid-gap-handle], [data-track-size]');
					      if (editor.querySelector('[data-grid-areas-editor]')) {
					        if (canvas.querySelectorAll('[data-grid-area-label]').length !== 4) return 'missing area labels';
					      } else if (canvas.querySelectorAll('[data-grid-track-box]').length !== 2) return 'missing tracks';
					      for (const mark of marks) {
					        const m = mark.getBoundingClientRect();
					        if (!inside(m,frame) || !overlaps(m,item) || overlaps(m,props) || (stage && !inside(m,visibleCanvas)))
					          return mark.outerHTML.slice(0,80)+JSON.stringify({m,frame,item,props,visibleCanvas});
					      }
					      if (root.querySelectorAll('.insp [data-capture-notes]').length !== 1) return 'missing or duplicate capture notes';
					      for (const toast of root.querySelectorAll('.toast,.notice,.away')) {
					        const t = toast.getBoundingClientRect();
					        if (t.width && t.height && [box,item].some(b=>t.left<b.right && t.right>b.left && t.top<b.bottom && t.bottom>b.top))
					          return 'notice overlaps component or Properties';
					      }
					      if (%t) {
					        const bar = root.querySelector('.redesign .bar');
					        if (!bar) return 'missing toolbar';
					        const close = bar.querySelector('[aria-label="Close board"]').getBoundingClientRect();
					        if (close.right > w.innerWidth || close.right < w.innerWidth-20 || bar.scrollWidth > bar.clientWidth+1) return 'Close clipped';
					        const send = bar.querySelector('.primary');
					        if (!send?.offsetWidth || send.textContent !== 'Send to AI') return 'missing Send to AI';
					        const buttons = [];
					        for (const button of bar.querySelectorAll('button,summary')) {
					          const b = button.getBoundingClientRect();
					          if (!b.width || button.closest('.board-actions > div')) continue;
					          if (button.scrollWidth > button.clientWidth || !inside(b,bar.getBoundingClientRect()) || buttons.some(other=>overlaps(b,other)))
					            return 'toolbar button clipped or overlapping '+button.textContent+JSON.stringify(b);
					          buttons.push(b);
					        }
					        for (const control of bar.children) {
					          const b = control.getBoundingClientRect();
					          if (!%t && b.height && Math.abs(b.top+b.height/2-close.top-close.height/2)>1) return 'toolbar wrapped';
					        }
					      }
					      return '';
					    }
					  const problem = measure();
					  if (problem === 'missing editor body') return false;
					  if (problem) throw Error(problem);
					  return true;
					})()`, tc.ready, full, tt.spacing != ""), nil)), "%s full=%t", tc.prop, full)
				}
			}
		})
	}
}
