//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_ClipAndMask(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
 #card { margin:100px; width:200px; height:100px; background:teal;
 clip-path:polygon(20% 20%,80% 20%,50% 90%);
 mask-image:linear-gradient(90deg,white,transparent) }
 </style><div id="card">Card</div>`, "card")
	const point = `__i.croot().querySelector('[data-clip-handle="Point 1"]')`
	const computed = `__i.cw().getComputedStyle(__i.page('card'))`
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
 __i.cw().__devtool_style_editor.open(__i.page('card'));
 __i.panel().querySelector('[data-clip-button]').click();
 })()`, &ignored),
		cdp.Poll("!!"+point, nil, cdp.WithPollingTimeout(10*time.Second))))
	p := pointOf(ctx, t, point, "first vertex")
	var clip, before, after string
	require.NoError(t, cdp.Run(ctx,
		input.DispatchMouseEvent(input.MousePressed, p.X, p.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1),
		input.DispatchMouseEvent(input.MouseMoved, p.X+20, p.Y+10).WithButton(input.Left).WithButtons(1),
		inspectDragStrip("card", "clip-path"),
		input.DispatchMouseEvent(input.MouseReleased, p.X+20, p.Y+10).WithButton(input.Left).WithClickCount(1),
		cdp.Evaluate(computed+".clipPath", &clip),
		cdp.Evaluate(computed+".maskImage", &before)))
	require.Equal(t, "polygon(30% 30%, 80% 20%, 50% 90%)", clip)
	const angle = `__i.panel().querySelector('[data-gradient-angle-input]')`
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
 __i.panel().querySelector('[data-clip-editor] [data-popover-close]').click();
 __i.panel().querySelector('[data-compound-summary="mask-image"]').click();
 })()`, &ignored),
		cdp.Poll("!!"+angle, nil, cdp.WithPollingTimeout(10*time.Second)),
		cdp.Evaluate(`(function(){var a=`+angle+`; a.value='45'; a.dispatchEvent(new (__i.cw().Event)('change'));})()`, &ignored),
		cdp.Evaluate(computed+".maskImage", &after)))
	require.NotEqual(t, before, after)
	require.Contains(t, after, "linear-gradient(45deg")
}

func TestE2E_Inspect_PathControl(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
 #card { margin:100px; width:220px; height:160px; background:teal;
 clip-path:path("M10 10 C40 100 120 110 200 10 Z") }
 </style><div id="card">Card</div>`, "card")
	const handle = `__i.croot().querySelector('[data-clip-handle="Control 2.1"]')`
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('card'));
 __i.panel().querySelector('[data-clip-button]').click()`, nil),
		cdp.Poll("!!"+handle, nil, cdp.WithPollingTimeout(10*time.Second))))
	p := pointOf(ctx, t, handle, "first cubic control")
	var clip string
	require.NoError(t, cdp.Run(ctx,
		input.DispatchMouseEvent(input.MousePressed, p.X, p.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1),
		input.DispatchMouseEvent(input.MouseMoved, p.X+20, p.Y+10).WithButton(input.Left).WithButtons(1),
		input.DispatchMouseEvent(input.MouseReleased, p.X+20, p.Y+10).WithButton(input.Left).WithClickCount(1),
		cdp.Evaluate(`__i.cw().getComputedStyle(__i.page('card')).clipPath`, &clip)))
	require.Regexp(t, `C\s*60[ ,]+110[ ,]+120[ ,]+110`, clip)
}

func TestE2E_Inspect_BlendPicker(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><div id="card" style="background:teal">Card</div>`, "card")
	const tile = `__i.panel().querySelector('[data-blend-mode="multiply"]')`
	var mode string
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('card'));
 __i.panel().querySelector('[data-compound-summary="mix-blend-mode"]').click()`, nil),
		cdp.Poll("!!"+tile, nil, cdp.WithPollingTimeout(10*time.Second)),
		cdp.Evaluate(tile+".click()", nil),
		cdp.Evaluate(`__i.cw().getComputedStyle(__i.page('card')).mixBlendMode`, &mode)))
	require.Equal(t, "multiply", mode)
}
