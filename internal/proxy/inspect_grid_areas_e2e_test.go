//go:build chromee2e

package proxy

import (
	"fmt"
	"testing"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_GridAreas(t *testing.T) {
	const page = `<!doctype html><style>
	#grid {display:grid; grid-template:60px 60px / 100px 100px; gap:8px; width:208px}
	</style><div id="grid"><div id="one">One</div><div id="two">Two</div></div>`
	ctx := startInspectFixture(t, 1280, 800, page, "grid")
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('grid'))`, nil),
		cdp.Poll(`!!__i.panel()?.querySelector('[data-grid-areas-button]')`, nil),
		cdp.Evaluate(`__i.panel().querySelector('[data-grid-areas-button]').click()`, nil),
		cdp.Poll(`!!__i.panel().querySelector('[data-area-cell]')`, nil)))

	for col, name := range []string{"left", "right"} {
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
			var p = __i.panel().querySelector('[data-grid-areas-editor]');
			p.querySelector('input').value = %q;
			Array.from(p.querySelectorAll('button')).find(b => b.textContent === 'New area').click();
		})()`, name), nil)))
		cell := func(row int) hitPoint {
			return pointOf(ctx, t, fmt.Sprintf(`__i.panel().querySelector('[data-area-cell="%d:%d"]')`, row, col), "area cell")
		}
		a, b := cell(0), cell(1)
		require.NoError(t, cdp.Run(ctx,
			cdp.MouseEvent(input.MouseMoved, a.X, a.Y),
			cdp.MouseEvent(input.MousePressed, a.X, a.Y, cdp.ButtonLeft, cdp.ClickCount(1)),
			cdp.MouseEvent(input.MouseMoved, b.X, b.Y, cdp.ButtonLeft),
			inspectDragStrip("grid", "grid-template-areas"),
			cdp.MouseEvent(input.MouseReleased, b.X, b.Y, cdp.ButtonLeft, cdp.ClickCount(1))))
	}

	// Reverse DOM order. Both items must span the painted rows and the gap.
	var geometry []float64
	evalJSON(ctx, t, `
		var p = __i.panel();
		p.querySelector('[data-area-tab="Children"]').click();
		p.querySelector('[data-area-child="0"]').value = 'right';
		p.querySelector('[data-area-child="1"]').value = 'left';
		p.querySelector('[data-area-assign]').click();
		var g = __i.page('grid').getBoundingClientRect();
		return ['one','two'].flatMap(id => {
			var r = __i.page(id).getBoundingClientRect();
			return [r.left-g.left, r.top-g.top, r.width, r.height];
		});`, &geometry)
	require.Equal(t, []float64{108, 0, 100, 128, 0, 0, 100, 128}, geometry)
}
