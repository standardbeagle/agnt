//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_GridPlace(t *testing.T) {
	const page = `<!doctype html><style>
	#grid {display:grid; grid-template-columns:repeat(3, 100px); grid-template-rows:100px; width:300px; margin:120px}
	#tile {grid-column:1 / 2; grid-row:1 / 2}
	</style><div id="grid"><div id="tile">One</div></div>`
	ctx := startInspectFixture(t, 1280, 800, page, "tile")
	const handle = `__i.croot().querySelector('[data-grid-place-handle="right"]')`
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('tile'))`, nil),
		cdp.Poll(`!!__i.panel()?.querySelector('[data-grid-place-button="grid-column"]')`, nil),
		cdp.Evaluate(`__i.panel().querySelector('[data-grid-place-button="grid-column"]').click()`, nil),
		cdp.Poll("!!"+handle, nil)))
	a := pointOf(ctx, t, handle, "column end")
	var b hitPoint
	evalJSON(ctx, t, `var r = __i.page('grid').getBoundingClientRect(); return __i.toShell(r.right, r.top + r.height/2);`, &b)
	require.NoError(t, cdp.Run(ctx,
		cdp.MouseEvent(input.MouseMoved, a.X, a.Y),
		cdp.MouseEvent(input.MousePressed, a.X, a.Y, cdp.ButtonLeft, cdp.ClickCount(1)),
		cdp.MouseEvent(input.MouseMoved, b.X, b.Y, cdp.ButtonLeft),
		inspectDragStrip("tile", "grid-column: 1 / 4"),
		cdp.MouseEvent(input.MouseReleased, b.X, b.Y, cdp.ButtonLeft, cdp.ClickCount(1))))
	var result []string
	evalJSON(ctx, t, `var change = __i.cw().__devtool_style_editor.attachChanges().changes[0];
		return [__i.cw().getComputedStyle(__i.page('tile')).gridColumnEnd, change.property + ': ' + change.current];`, &result)
	require.Equal(t, []string{"4", "grid-column: 1 / 4"}, result)
}

func TestE2E_InspectAutoRepeatPlacement(t *testing.T) {
	const page = `<!doctype html><style>
	  #grid {display:grid;grid-template-columns:repeat(auto-fill, minmax(100px, 1fr));width:360px;margin:120px}
	  #tile {height:60px}
	  </style><div id="grid"><div id="tile">One</div></div>`
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, page, "grid")}
	s.check(`se.open(el('grid'));
	  __i.panel().querySelector('[data-property-row="grid-template-columns"] [data-grid-button]').click();
	  return true;`)
	s.wait(`const badge = root.querySelector('[data-grid-overlay-notice]');
	  if (!badge || !badge.title.includes('auto-repeat')) return false;
	  const b = badge.getBoundingClientRect();
	  return root.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === badge &&
	    !root.querySelector('[data-grid-overlay] [data-grid-place-button]');`)
	s.check(`se.close(); se.open(el('tile'));
	  return !!root.querySelector('[data-property-row="grid-column"] [title*="auto-repeat"]') &&
	    !root.querySelector('[data-grid-place-button]');`)
}

func TestE2E_InspectGridLabelsClearHandles(t *testing.T) {
	const page = `<!doctype html><style>
	#grid {display:grid;grid-template-columns:80px 80px;grid-template-rows:40px 40px;width:160px;margin:120px}
	#tile {grid-column:1 / 2;grid-row:1 / 2}
	</style><div id="grid"><div id="tile">One</div></div>`
	for _, id := range []string{"grid", "tile"} {
		t.Run(id, func(t *testing.T) {
			ctx := startInspectFixture(t, 1280, 800, page, id)
			button := `[data-property-row="grid-template-columns"] [data-grid-button]`
			if id == "tile" {
				button = `[data-grid-place-button="grid-column"]`
			}
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('`+id+`'))`, nil),
				cdp.Poll(`!!__i.panel().querySelector('`+button+`')`, nil),
				cdp.Evaluate(`__i.panel().querySelector('`+button+`').click()`, nil),
				cdp.Poll(`(() => {
				  const root=__i.croot(), tracks='`+id+`'==='grid';
				  const rects=sel=>Array.from(root.querySelectorAll(sel),n=>n.getBoundingClientRect()).filter(b=>b.width && b.height);
				  const labels=rects(tracks?'[data-track-size]':'[data-grid-place-line]');
				  if (tracks && !rects('[data-transform-handle="move"]').length) return false;
				  const handles=rects('[data-transform-handle],[data-grid-place-handle]:not([data-grid-place-handle="body"])');
				  return labels.length >= (tracks?2:6) && handles.length >= (tracks?1:4) &&
				    labels.every(a=>handles.every(b=>a.left>=b.right || a.right<=b.left || a.top>=b.bottom || a.bottom<=b.top));
				})()`, nil)))
		})
	}
}
