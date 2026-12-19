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

func TestE2E_Inspect_ReviewMixedAndScope(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 1000, `<!doctype html><style>
	  main { container: cards / inline-size; }
	  @media (min-width: 1024px) { .card:hover { color: teal; } }
	  .card { margin: 50px; padding: 16px; }
	  .card::before { content: "•"; }
	  @container cards (min-width: 300px) { .card { color: navy; } }
	</style><main><div class="card" id="a">One</div><div class="card" id="b" style="padding:16px 8px">Two</div></main>`, "a")
	var problem string
	evalJSON(ctx, t, `
	  var w = __i.cw(), se = w.__devtool_style_editor;
	  se.open(__i.page('a'));
	  function q(s) { return __i.panel().querySelector(s); }
	  var footer = q('#__devtool-style-attach-btn');
	  if (!footer.disabled || w.getComputedStyle(footer).backgroundColor !== 'rgba(0, 0, 0, 0)') return 'empty footer';
	  se.setSelection([__i.page('a'), __i.page('b')]);
	  var pad = q('[data-palette-ctl=padding] input');
	  if (!pad.offsetWidth || pad.value || pad.placeholder !== 'Mixed' ||
	      !q('[data-property-row=padding][data-mixed]')) return 'mixed padding';
	  se.editProperty('padding', '20px');
	  if (footer.disabled || pad.value !== '20') return 'shared edit';
	  footer.click();
	  var sheet = q('[aria-label="Review changes"]');
	  if (w.getComputedStyle(footer).visibility !== 'hidden' || !q('[data-review-send]').offsetWidth ||
	      sheet.querySelectorAll('strong').length !== 2 || sheet.querySelectorAll('[data-review-row]').length !== 2)
	    return 'review actions or groups';
	  q('[data-review-cancel]').click();
	  if (w.getComputedStyle(footer).visibility !== 'visible' || footer.disabled) return 'cancel';
	  se.setScope('mq:(min-width: 1024px) · :hover');
	  q('[data-scope-picker]').click();
	  var groups = Array.from(__i.panel().querySelectorAll('[data-scope-group]'), function(n){return n.dataset.scopeGroup;});
	  if (groups.join('/') !== 'Base/States/Pseudo-elements/Widths/Containers/Actions') return groups.join('/') || 'no groups';
	  var states = q('[data-scope-group=States]').children;
	  var a = states[0].getBoundingClientRect(), b = states[1].getBoundingClientRect();
	  if (!a.width || a.top !== b.top || a.right > b.left) return 'state columns';
	  if (w.getComputedStyle(q('[data-target-selector]')).borderLeftWidth !== '3px') return 'selector field';
	  return '';`, &problem)
	require.Empty(t, problem)
}
