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
