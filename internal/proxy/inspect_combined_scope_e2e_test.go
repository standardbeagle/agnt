//go:build chromee2e

package proxy

import (
	"testing"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_CombinedScope(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style id="rules">
	  .card { padding: 4px; margin: 80px; }
	  .card:hover { padding: 6px; }
	  @media (min-width: 1024px) { .card:hover { padding: 12px; } }
	</style><div class="card" id="card">Card</div>`, "card")
	var label string
	evalJSON(ctx, t, `
	  var cw = __i.cw(), se = cw.__devtool_style_editor;
	  se.open(__i.page('card'));

	  ['mq:(min-width: 1024px)', ':hover'].forEach(function(value) {
	    __i.panel().querySelector('[data-scope-picker]').click();
	    __i.panel().querySelector('[data-scope-choice="' + value + '"]').click();
	  });
	  return se.editScopeLabel();`, &label)
	require.Equal(t, "@media (min-width: 1024px) · :hover", label)
	check := func(width int64, padding string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(width, 800),
			cdp.Poll(`__i.cw().getComputedStyle(__i.page('card')).paddingLeft === "`+padding+`"`, nil)))
	}
	check(1280, "12px")
	var edited bool
	evalJSON(ctx, t, `
	  var se = __i.cw().__devtool_style_editor;
	  se.editProperty('padding', '24px');
	  return se.getChanges()[0].current === '24px';`, &edited)
	require.True(t, edited)
	check(1280, "24px")
	check(800, "4px")
	check(1280, "24px")
	evalJSON(ctx, t, `
	  var cw = __i.cw(), se = cw.__devtool_style_editor;
	  var result = se.applyToRule('padding', '24px', {confirmedUtility:true, overlapMode:'drop'});
	  var rules = cw.document.getElementById('rules').sheet.cssRules;
	  return result.ok && rules[1].style.padding === '6px' &&
	    rules[2].cssRules[0].style.padding === '24px' && !se.getChanges().length;`, &edited)
	require.True(t, edited)
	check(800, "4px")
	check(1280, "24px")
}
