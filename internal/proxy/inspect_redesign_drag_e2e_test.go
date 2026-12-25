//go:build chromee2e

package proxy

import (
	"context"
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const redesignDragPage = `<!doctype html><html><head><title>Drag</title><style>
 article{width:320px;padding:12px} p,h2{margin:0;height:40px} button{display:block;height:40px}
</style></head><body><main><article id="card"><h2>Plan</h2><p>Ten <b>seats</b> included</p><button>Upgrade</button></article></main></body></html>`

// A drag that starts on the words moves the element that holds them.
func TestE2E_Inspect_RedesignDragByWords(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignDragPage, "card")
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const w=__i.cw(), b=w.__devtool_board, se=w.__devtool_style_editor;
 b.open({doc:await (await se._loadExtension('board-snapshot')).capture(__i.page('card'),null)});
 window.card=()=>w.document.getElementById('__devtool-board-spot').shadowRoot.querySelector('.frame article');
})()`, nil, await)))
	for _, step := range []struct {
		from string
		want []string
	}{
		{"h2 span", []string{"p:Ten seats included", "button:Upgrade", "h2:Plan"}},
		{"button span", []string{"p:Ten seats included", "h2:Plan", "button:Upgrade"}},
		{"p span", []string{"h2:Plan", "button:Upgrade", "p:Ten seats included"}},
	} {
		var at struct{ X, Y, DropX, DropY float64 }
		evalJSON(ctx, t, `var a=card().querySelector('`+step.from+`').getBoundingClientRect(), r=card().getBoundingClientRect(),
 from=__i.toShell(a.left+a.width/2,a.top+a.height/2), to=__i.toShell(r.right-4,r.bottom-2);
 return {x:from.x,y:from.y,dropX:to.x,dropY:to.y};`, &at)
		// Click first: that selects the words, as somebody choosing what to drag does.
		// The board keeps its events to itself, so the drop is awaited on its frame.
		require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(at.X, at.Y),
			cdp.Evaluate(`window.dropped=new Promise(done=>card().closest('.frame').addEventListener('drop',()=>done(true),{once:true})); 0`, nil),
			cdp.MouseEvent(input.MousePressed, at.X, at.Y, cdp.ButtonLeft, cdp.ClickCount(1))))
		for i := 1; i <= 10; i++ {
			f := float64(i) / 10
			require.NoError(t, cdp.Run(ctx, cdp.MouseEvent(input.MouseMoved, at.X+(at.DropX-at.X)*f, at.Y+(at.DropY-at.Y)*f, cdp.ButtonLeft)))
		}
		bounded, cancel := context.WithTimeout(ctx, 20*time.Second)
		err := cdp.Run(bounded, cdp.MouseEvent(input.MouseReleased, at.DropX, at.DropY, cdp.ButtonLeft, cdp.ClickCount(1)),
			cdp.Evaluate(`dropped`, nil, await))
		cancel()
		require.NoError(t, err, "dropping %s", step.from)
		var got []string
		evalJSON(ctx, t, `return [].map.call(card().children,function(n){return n.localName+':'+n.textContent});`, &got)
		assert.Equal(t, step.want, got, "after dragging %s", step.from)
	}
}
