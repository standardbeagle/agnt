//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_Transform3DRing(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, effectsPage, "card")
	var ignored any
	const grip = "__i.croot().querySelector('[data-rotation-grip=Y]')"
	const computed = "__i.cw().getComputedStyle(__i.page('card')).transform"
	var before, after string
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
		  __i.cw().__devtool_style_editor.open(__i.page('card'));
		  __i.panel().querySelector('[data-property-control="transform"] [data-transform-button]').click();
		})()`, &ignored),
		cdp.Poll("!!"+grip, nil, cdp.WithPollingTimeout(10*time.Second)),
		cdp.Poll(`(() => {
          const r = __i.page('card').getBoundingClientRect();
          const ring = __i.croot().querySelector('[data-rotation-ring=Z]').getBoundingClientRect();
          return Math.abs(ring.width/2-Math.max(44,Math.min(76,Math.min(r.width,r.height)*.45))) < 0.5;
        })()`, nil),
		cdp.Evaluate(computed, &before)))
	h := pointOf(ctx, t, grip, "Y ring")
	require.NoError(t, cdp.Run(ctx,
		cdp.MouseEvent(input.MouseMoved, h.X, h.Y),
		cdp.MouseEvent(input.MousePressed, h.X, h.Y, cdp.ButtonLeft, cdp.ClickCount(1)),
		cdp.MouseEvent(input.MouseMoved, h.X-4, h.Y+24, cdp.ButtonLeft),
		cdp.Poll(`__i.croot().querySelector('[data-rotation-angle]')?.textContent.startsWith('rotateY: ')`, nil),
		inspectDragStrip("card", "rotateY"),
		cdp.MouseEvent(input.MouseReleased, h.X-4, h.Y+24, cdp.ButtonLeft, cdp.ClickCount(1)),
		cdp.Evaluate(computed, &after)))
	require.NotEqual(t, before, after)
	require.Contains(t, after, "matrix3d(")
	var changes []struct{ Property, Current string }
	evalJSON(ctx, t, `return __i.cw().__devtool_style_editor.attachChanges().changes;`, &changes)
	require.Len(t, changes, 1)
	require.Equal(t, "transform", changes[0].Property)
	require.Contains(t, changes[0].Current, "rotateY(")
}
