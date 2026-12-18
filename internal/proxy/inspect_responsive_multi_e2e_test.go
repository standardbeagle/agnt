//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_ResponsiveMulti(t *testing.T) {
	const page = `<!doctype html><style>
	  .card { padding: 8px; }
	  @media (max-width: 501px) { .card { padding: 4px; } }
	  @media (min-width: 768px) { .card { padding: 16px; } }
	</style><div class="card" id="a">First</div><div class="card" id="b">Second</div>`
	ctx := startInspectFixture(t, 1280, 800, page, "a")
	var opened bool
	evalJSON(ctx, t, `
	  var cw = __i.cw(), se = cw.__devtool_style_editor;
	  var cards = Array.from(cw.document.querySelectorAll('.card'));
	  se.open(cards[0]);
	  se.setSelection(cards);
	  se.setScope('mq:(max-width: 501px)');
	  return se.showAtThisWidth();`, &opened)
	require.True(t, opened)
	wait := func(predicate string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Poll(predicate, nil, cdp.WithPollingTimeout(20*time.Second))), predicate)
	}
	const frame = `__i.cw().__devtool_responsive.getFrameWindow()`
	wait(`(function() {
	  var f = ` + frame + `, se = f && f.__devtool_style_editor;
	  return !!(se && se._frameSync && se.getSelection().length === 2 && f.innerWidth === 500);
	})()`)
	wait(`(function() {
	  var bar = __i.panel().querySelector('[data-width-ladder]');
	  var sources = bar ? Array.prototype.map.call(bar.querySelectorAll('[data-width-source]'), function(n) { return n.dataset.widthSource; }).join(' | ') : '';
	  return sources.includes('max-width: 501px') && sources.includes('min-width: 768px');
	})()`)
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(frame+`.__devtool_style_editor.editProperty('padding', '24px')`, nil)))
	wait(`['a','b'].every(function(id) {
	  var cw = __i.cw(), f = ` + frame + `;
	  return f.getComputedStyle(f.document.getElementById(id)).padding === '24px' &&
	    cw.__devtool_style_editor.getChanges(cw.document.getElementById(id)).some(function(c) {
	      return c.property === 'padding' && c.current === '24px' && c.seenAt === 500 &&
	        c.scope === '@media (max-width: 501px)';
	    });
	})`)
}
