//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2EInspectEditTarget(t *testing.T) {
	ctx := startRuleEditInspectPage(t, 1280, 800)
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
   var cw = __i.cw(), doc = cw.document;
   doc.getElementById('c1').classList.add('featured');
   doc.getElementById('c2').classList.add('featured');
   cw.__devtool_style_editor.open(doc.getElementById('c1'));
   window.editPadding = function(selector, value) {
     __i.panel().querySelector('[data-scope-picker]').click();
     var input = __i.panel().querySelector('[data-target-selector]');
     input.value = selector;
     input.dispatchEvent(new cw.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
     cw.__devtool_style_editor.editProperty('padding', value);
     return Array.from(doc.querySelectorAll('.card'), function(el){return cw.getComputedStyle(el).paddingTop});
   };
 })()`, &ignored),
		cdp.Poll(`!!__i.panel().querySelector('[data-scope-picker]')`, nil, cdp.WithPollingTimeout(5*time.Second))))
	var values []string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`editPadding('.card','20px')`, &values)))
	require.Equal(t, []string{"20px", "20px", "20px", "20px", "20px", "12px"}, values)
	require.NoError(t, cdp.Run(ctx, cdp.Poll(`!__i.panel().querySelector('[data-style-actions]').offsetHeight &&
	  !__i.panel().querySelector('[data-palette-float]').offsetHeight`, nil)))
	require.NoError(t, cdp.Run(ctx,
		cdp.Poll(`!!__i.croot().querySelector('[data-target-overridden="#c6"]')`, nil),
		cdp.Evaluate(`__i.panel().querySelector('#__devtool-style-attach-btn').click(); __i.panel().querySelector('[data-review-send]').click()`, &ignored),
		cdp.Poll(`window.__devtool_indicator.state.attachments.some(function(a){
   return a.type==='style-rule-edit' && a.data.selector==='.card' && a.data.changes[0].overriddenBy[0].selector==='#c6';
 })`, nil),
		cdp.Evaluate(`editPadding('.card.featured','30px')`, &values)))
	require.Equal(t, []string{"30px", "30px", "20px", "20px", "20px", "12px"}, values)
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.panel().querySelector('#__devtool-style-attach-btn').click(); __i.panel().querySelector('[data-review-send]').click()`, &ignored),
		cdp.Poll(`window.__devtool_indicator.state.attachments.some(function(a){
   return a.type==='style-new-rule' && a.data.selector==='.card.featured' && a.data.matches===2;
 })`, nil)))
}
