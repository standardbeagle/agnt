//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const redesignPinnedPage = `<!doctype html><html><head><title>Pinned</title><style>
 article{position:relative;width:400px;padding:12px;border:2px solid} p{margin:0;height:80px}
 .pin{position:absolute;bottom:0;right:8px;width:30px;height:20px;margin:0;padding:0;border:0}
 .pin+.pin{right:48px} .pin+.pin+.pin{right:88px} .pin+.pin+.pin+.pin{right:128px} .pin+.pin+.pin+.pin+.pin{right:168px}
 .mark::after{content:"x"} .middle{position:absolute;left:25%;top:50%;width:20px;height:10px}
</style></head><body><main><article id="card"><p>Body</p>
<img class="pin" alt="Dot" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
<svg class="pin" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>
<button class="pin">Go</button><div class="pin mark">A</div><div class="pin">B</div><i class="middle"></i></article></main></body></html>`

// Elements the page pins to an edge follow that edge when the copy grows.
func TestE2E_Inspect_RedesignPinnedElementsFollowTheContainer(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignPinnedPage, "card")
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	var got struct{ Page, Copy, Grown, PageGrown []float64 }
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const w=__i.cw(), d=w.document, b=w.__devtool_board, se=w.__devtool_style_editor, card=__i.page('card');
 // Offsets of every child from the card's top left corner, then the card's size.
 const read=el=>{ const r=el.getBoundingClientRect(), out=[];
  [...el.children].forEach(n=>{ const c=n.getBoundingClientRect(); out.push(Math.round(c.left-r.left),Math.round(c.top-r.top)); });
  return out.concat(Math.round(r.width),Math.round(r.height)); };
 const page=read(card), snap=await se._loadExtension('board-snapshot');
 const show=async grow=>{ const doc=await snap.capture(card,null);
  if (grow) Object.assign(doc.root.style,{paddingBottom:'112px',width:'500px'});
  b.open({doc}); const out=read(d.getElementById('__devtool-board-spot').shadowRoot.querySelector('.frame article')); b.close(); return out; };
 const copy=await show(false), grown=await show(true);
 card.style.paddingBottom='112px'; card.style.width='500px';
 return {page, copy, grown, pageGrown:read(card)};
})()`, &got, await)))
	assert.Equal(t, got.Page, got.Copy, "the copy starts out like the page")
	assert.Equal(t, got.PageGrown, got.Grown, "a grown copy lays out like the page grown the same way")
	assert.NotEqual(t, got.Page, got.PageGrown)
}
