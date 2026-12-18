//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_KeyframesScrub(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
	  @keyframes fade { from, to { opacity: 1 } 40% { opacity: .4 } }
	  .card { animation: fade 2s linear both paused }
	</style><div class="card" id="card">Card</div><div class="card" id="other">Other</div>`, "card")
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
		  __i.cw().__devtool_style_editor.open(__i.page('card'));
		  __i.panel().querySelector('[data-keyframes-button]').click();
		})()`, &ignored),
		cdp.Poll(`!!__i.panel().querySelector('[data-keyframes-editor]')`, nil, cdp.WithPollingTimeout(10*time.Second))))
	var values []string
	evalJSON(ctx, t, `
	  const w = __i.cw(), card = __i.page('card');
	  const q = s => __i.panel().querySelector('[data-keyframes-editor] ' + s);
	  q('[data-stop="40"]').click();
	  const opacity = q('[aria-label=opacity]');
	  opacity.value = '0.7';
	  opacity.dispatchEvent(new w.Event('change'));
	  const head = q('input[type=range]');
	  for (const pct of [0, 40]) {
	    head.value = pct;
	    head.dispatchEvent(new w.Event('input'));
	  }
	  const result = [w.getComputedStyle(card).opacity, w.getComputedStyle(__i.page('other')).animationName];
	  q('[data-popover-close]').click();
	  const a = card.getAnimations()[0];
	  return result.concat(w.getComputedStyle(card).opacity, a.animationName, a.playState, String(a.currentTime));
	`, &values)
	require.Equal(t, []string{"0.7", "fade", "1", "fade", "paused", "0"}, values)
}
