//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_InspectPasteTransition(t *testing.T) {
	const page = `<!doctype html><style>#item {opacity:.2;transition:opacity 10s}</style><main id="item">Card</main>`
	ctx := startInspectFixture(t, 1280, 800, page, "item")
	var ok bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
	  var w=__i.cw(), se=w.__devtool_style_editor, a=__i.page('item');
	  se.open(a);
	  var clipboard=await se._loadExtension('clipboard');
	  if (w.getComputedStyle(a).opacity!=='0.2') return false;
	  clipboard.paste([{property:'opacity',value:'0.6',computed:'0.6'}]);
	  return a.style.opacity==='0.6' && w.getComputedStyle(a).transitionDuration==='10s' && se.getChanges().length===1;
	})()`, &ok, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.True(t, ok)
}
