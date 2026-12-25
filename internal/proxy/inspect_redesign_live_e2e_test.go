//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// redesignLivePage is a dark tile whose script draws into canvases.
const redesignLivePage = `<!doctype html><html><head><title>Live</title><style>
 body{background:#111;color:#eee} article{width:320px;background:#1b2030;padding:12px}
 canvas{width:80px;height:24px} p{margin:0}
</style></head><body><main><article id="card"><p>Load <b id="reading">41%</b></p>
<canvas id="spark" width="160" height="48"></canvas><p>After</p>
<canvas id="gl" width="80" height="24"></canvas><p id="last">Last</p></article></main></body></html>`

// A reading that changes all the time stops neither the capture nor the board.
func TestE2E_Inspect_RedesignLiveText(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignLivePage, "card")
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	var problem string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const w=__i.cw(), d=w.document, b=w.__devtool_board, se=w.__devtool_style_editor;
 const card=d.getElementById('card'), reading=d.getElementById('reading');
 let value=41;
 const step=()=>new Promise(done=>w.requestAnimationFrame(()=>{ reading.textContent=(++value)+'%'; done(); }));
 let live=true; const running=(async()=>{ while (live) await step(); })();
 try {
   const doc=await (await se._loadExtension('board-snapshot')).capture(card,await se._loadExtension('source'));
   b.open({doc});
   for (let i=0;i<60;i++) {
     await step();
     if (b.where().state!=='placed') return 'state '+b.where().state+' at '+reading.textContent;
     if (w.getComputedStyle(card).display!=='none') return 'the original is back';
   }
   if (reading.textContent==='41%') return 'the reading never changed';
   const changes=b.redesignDiff(b.current()).changes;
   return changes.length ? 'reported '+JSON.stringify(changes) : '';
 } catch (e) { return e.message; }
 finally { live=false; await running; }
})()`, &problem, await)))
	assert.Empty(t, problem)
}
