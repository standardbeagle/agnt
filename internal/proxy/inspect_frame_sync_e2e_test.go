//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_ShowAtThisWidth(t *testing.T) {
	const page = `<!doctype html><style>
	  #card { padding: 8px; }
	  @media (max-width: 391px) { #card { padding: 12px; } }
	</style><div id="card">Card</div>`
	ctx := startInspectFixture(t, 1280, 800, page, "card")
	// The editor chooses one pixel inside a max-width breakpoint.
	var opened bool
	evalJSON(ctx, t, `
	  var cw = __i.cw(), se = cw.__devtool_style_editor;
	  se.open(cw.document.getElementById('card'));
	  se.setScope('mq:(max-width: 391px)');
	  return se.showAtThisWidth();`, &opened)
	require.True(t, opened)

	const frame = `__i.cw().__devtool_responsive.getFrameWindow()`
	const editor = frame + `.__devtool_style_editor`
	const changes = `__i.cw().__devtool_style_editor.getChanges()`
	wait := func(predicate string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Poll(predicate, nil, cdp.WithPollingTimeout(20*time.Second))), predicate)
	}
	wait(`(function() {
	  var f = ` + frame + `, se = f && f.__devtool_style_editor;
	  var client = se && se._frameSync && se._frameSync.getFrameClient();
	  return !!(client && client.active && client.element && client.element.id === 'card' && f.innerWidth === 390);
	})()`)

	const queued = changes + `.length === 1 && ` + changes + `.some(function(c) {
	  return c.property === 'padding' && c.current === '24px' && c.seenAt === 390;
	})`
	edit := func() {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(editor+`.editProperty('padding', '24px')`, nil)))
		wait(queued)
	}
	edit()
	var undone bool
	evalJSON(ctx, t, "return "+editor+".undo();", &undone)
	require.True(t, undone)
	wait(changes + `.length === 0 && !` + editor + `._frameSync.getFrameClient().pendingBarrier`)

	edit()
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.panel().querySelector('#__devtool-style-attach-btn').click(); __i.panel().querySelector('[data-review-send]').click()`, nil)))
	wait(`window.__devtool_indicator.state.attachments.some(function(a) {
	  return a.type === 'style-edit' && a.data.changes.some(function(c) {
	    return c.property === 'padding' && c.current === '24px' && c.seenAt === 390 &&
	      c.scope === '@media (max-width: 391px)';
	  });
	})`)
}
