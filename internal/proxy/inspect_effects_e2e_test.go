//go:build chromee2e

package proxy

import (
	"fmt"
	"strings"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
	"github.com/stretchr/testify/require"
)

const effectsPage = `<!doctype html><style>
  body { margin: 48px }
  #card { width: 240px; height: 100px; filter: blur(0px); transform: rotate(0deg); transition: opacity 300ms ease-out }
</style><div id="card">Card</div><ul><li id="first">First</li><li id="second">Second</li></ul>`

func TestE2E_Inspect_EffectsFields(t *testing.T) {
	for _, tc := range []struct {
		prop, kind, field, typed, computed, before, after string
	}{
		{"filter", "filter", "[data-filter-field=blur]", "4", "filter", "blur(0px)", "blur(4px)"},
		{"transform", "transform", "[data-transform-field=angle]", "10", "transform", "matrix(1, 0, 0, 1, 0, 0)", "rotate(10deg)"},
		{"transition", "motion", "[data-effect-field=duration]", "500ms", "transitionDuration", "0.3s", "0.5s"},
	} {
		t.Run(tc.prop, func(t *testing.T) {
			ctx := startInspectFixture(t, 1280, 800, effectsPage, "card")
			var ignored any
			field := fmt.Sprintf(`__i.panel().querySelector('[data-%s-editor] %s')`, tc.kind, tc.field)
			computed := `__i.cw().getComputedStyle(__i.page('card')).` + tc.computed
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(fmt.Sprintf(`(function(){
				  __i.cw().__devtool_style_editor.open(__i.page('card'));
				  __i.panel().querySelector('[data-property-control="%s"] [data-%s-button]').click();
				})()`, tc.prop, tc.kind), &ignored),
				cdp.Poll("!!"+field, nil, cdp.WithPollingTimeout(10*time.Second))))
			var value string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(computed, &value)))
			require.Equal(t, tc.before, value)
			// Chrome fires input while typing and change when Enter blurs the field.
			realClick(ctx, t, pointOf(ctx, t, field, tc.prop))
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(field+".select()", &ignored),
				cdp.KeyEvent(tc.typed), cdp.KeyEvent(kb.Enter), cdp.Evaluate(computed, &value)))
			if tc.prop == "transform" {
				require.NotEqual(t, tc.before, value)
				require.True(t, strings.HasPrefix(value, "matrix("), "computed transform %q", value)
			} else {
				require.Equal(t, tc.after, value)
			}
			if tc.prop == "transition" {
				return
			}
			var changes []struct{ Property, Current string }
			evalJSON(ctx, t, `return __i.cw().__devtool_style_editor.attachChanges().changes;`, &changes)
			require.Len(t, changes, 1)
			require.Equal(t, tc.prop, changes[0].Property)
			require.Contains(t, changes[0].Current, tc.after)
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor.undo()`, &ignored), cdp.Evaluate(computed, &value)))
			require.Equal(t, tc.before, value)
		})
	}
}

func TestE2E_Inspect_LayersKeyboardSelection(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, effectsPage, "first")
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){ __i.cw().__devtool_style_editor.open(__i.page('first')); })()`, &ignored)))
	realClick(ctx, t, pointOf(ctx, t, `__i.panel().querySelector('[data-layers-button]')`, "Layers"))
	const selected = `__i.panel().querySelector('[data-layers-tree] [role=treeitem][aria-selected=true]')`
	require.NoError(t, cdp.Run(ctx,
		cdp.Poll("!!"+selected, nil, cdp.WithPollingTimeout(10*time.Second)),
		cdp.Evaluate(selected+".focus()", &ignored),
		cdp.KeyEvent(kb.ArrowDown),
		cdp.Poll(`__i.croot().activeElement.layerElement === __i.page('second')`, nil),
		cdp.KeyEvent(kb.Enter),
		cdp.Poll(`__i.cw().__devtool_style_editor.getSelection()[0] === __i.page('second')`, nil)))
}
