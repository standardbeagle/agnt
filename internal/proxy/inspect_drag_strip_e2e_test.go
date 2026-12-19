//go:build chromee2e

package proxy

import (
	"fmt"
	"testing"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

// Check the actual hit area and visible output in the page frame.
func inspectDragStrip(id, value string) cdp.Action {
	return cdp.Poll(fmt.Sprintf(`(() => {
	  const root = __i.croot(), w = __i.cw(), strip = root.querySelector('[data-drag-strip]');
	  if (!strip || __i.panel().style.visibility !== 'hidden') return false;
	  const b = strip.getBoundingClientRect(), g = __i.page(%q).getBoundingClientRect();
	  const undo = strip.querySelector('button'), output = strip.querySelector('output');
	  const u = undo.getBoundingClientRect();
	  if (undo.scrollWidth > undo.clientWidth || undo.scrollHeight > undo.clientHeight || w.getComputedStyle(undo).whiteSpace !== "nowrap") return false;
	  return b.width > 0 && b.width <= 56 && b.top >= 0 && b.bottom <= w.innerHeight &&
	    (b.left === 0 || b.right === w.innerWidth) &&
	    (b.right <= g.left || b.left >= g.right || b.top >= g.bottom || b.bottom <= g.top) &&
	    output.clientHeight > 0 && output.innerText.includes(%q) && undo.innerText === 'Undo' &&
	    u.height === parseFloat(w.getComputedStyle(undo).lineHeight) + 2 && root.elementFromPoint(u.left + u.width / 2, u.top + u.height / 2) === undo;
	})()`, id, value), nil)
}

func TestE2E_Inspect_DragStrip(t *testing.T) {
	const page = `<!doctype html><style>
      #grid {margin:100px;width:360px;display:grid;column-gap:12px;grid-template-columns:174px 174px;grid-template-rows:140px}
      </style><div id="grid"><div>First</div><div>Second</div></div>`
	for _, tc := range []struct{ name, handle, property string }{
		{"resize", "[data-transform-handle=e]", "width"},
		{"offset", "[data-transform-handle=move]", "transform"},
		{"gap", "[data-grid-gap-handle]", "column-gap"},
		{"tracks", "[data-grid-boundary-locked='0']", "grid-template-columns"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := startInspectFixture(t, 1200, 600, page, "grid")
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
                const w = __i.cw(), se = w.__devtool_style_editor;
                if (se.isOpen()) se.close();
                w.localStorage.setItem('__devtool_style_editor_pos',JSON.stringify({x:850,y:40,w:320}));
                se.open(__i.page('grid'));
            })()`, nil), cdp.Poll(`__i.panel()?.getBoundingClientRect().width === 320`, nil)))
			if tc.name == "tracks" || tc.name == "gap" {
				require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.panel().querySelector('[data-property-row="grid-template-columns"] [data-grid-button]').click()`, nil)))
			}
			require.NoError(t, cdp.Run(ctx, cdp.Poll(fmt.Sprintf(`!!__i.croot().querySelector(%q)?.getClientRects().length`, tc.handle), nil)))
			// The gap control sits across the middle of the track boundary.
			var a hitPoint
			evalJSON(ctx, t, fmt.Sprintf(`return __i.at(__i.croot().querySelector(%q), 0.5, 0.25);`, tc.handle), &a)
			require.True(t, a.Hit && a.Inside, "%s takes a press: %+v", tc.name, a)
			const snapshot = `const panel=__i.panel(), r=panel.getBoundingClientRect(), sheet=panel.querySelector('[data-grid-editor]');
              const content=panel.querySelector('#__devtool-style-content'), scroll=sheet?.querySelector('[data-popover-scroll]');
              const read=()=>[r.left,r.top,r.width,r.height,content.scrollTop,scroll?.scrollTop,sheet?.dataset.gridProperty];`
			var before, after []any
			evalJSON(ctx, t, snapshot+`content.scrollTop=32; if(scroll) scroll.scrollTop=18; return read();`, &before)
			require.NoError(t, cdp.Run(ctx,
				input.DispatchMouseEvent(input.MousePressed, a.X, a.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1),
				input.DispatchMouseEvent(input.MouseMoved, a.X+28, a.Y).WithButton(input.Left).WithButtons(1),
				inspectDragStrip("grid", tc.property),
				cdp.Poll(`/\d+px/.test(__i.croot().querySelector('[data-drag-strip] output').innerText)`, nil),
				input.DispatchMouseEvent(input.MouseReleased, a.X+28, a.Y).WithButton(input.Left).WithClickCount(1),
				cdp.Poll(`!__i.croot().querySelector('[data-drag-strip]') && __i.panel().style.visibility !== 'hidden'`, nil)))
			evalJSON(ctx, t, snapshot+`return read();`, &after)
			require.Equal(t, before, after)
		})
	}
}
