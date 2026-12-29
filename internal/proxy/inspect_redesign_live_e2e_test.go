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

// The board shows the pixels a canvas had, transparent where it was, in the
// same box. A canvas that cannot be read is a see-through box that says so.
func TestE2E_Inspect_RedesignCanvas(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignLivePage, "card")
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	var got struct {
		State, Webgl, Problem, Summary string
		Line, Clear                    []int
	}
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const w=__i.cw(), d=w.document, b=w.__devtool_board, se=w.__devtool_style_editor, card=d.getElementById('card');
 const spark=d.getElementById('spark'), c=spark.getContext('2d');
 c.fillStyle='rgb(0, 200, 80)'; c.fillRect(0,20,160,8);
 // A drawing buffer that is not preserved reads back empty once it is shown.
 const gl=d.getElementById('gl').getContext('webgl');
 if (gl) { gl.clearColor(1,0,0,1); gl.clear(gl.COLOR_BUFFER_BIT); gl.finish(); }
 await new Promise(done=>w.requestAnimationFrame(()=>w.requestAnimationFrame(done)));
 const boxes=root=>[...root.querySelectorAll('p,canvas,[data-k=image]')].map(n=>n.getBoundingClientRect());
 const before=boxes(card);
 const doc=await (await se._loadExtension('board-snapshot')).capture(card,await se._loadExtension('source'));
 b.open({doc});
 const spot=d.getElementById('__devtool-board-spot'), root=spot && spot.shadowRoot.querySelector('.frame article');
 const out={state:b.where().state, webgl:gl?'drawn':'unavailable', problem:'', summary:doc.redesign.summary};
 if (!root) return out;
 const [img,blank]=root.querySelectorAll('[data-k=image]');
 if (img.localName!=='img') { out.problem='The canvas is a '+img.className+' box'; return out; }
 await img.decode();
 if (img.naturalWidth!==160 || img.naturalHeight!==48) out.problem+=' picture is '+img.naturalWidth+'x'+img.naturalHeight;
 const read=d.createElement('canvas'); read.width=160; read.height=48;
 const r=read.getContext('2d'); r.drawImage(img,0,0);
 out.line=[...r.getImageData(80,24,1,1).data]; out.clear=[...r.getImageData(80,4,1,1).data];
 for (const n of [img,blank]) {
   const s=w.getComputedStyle(n);
   if (s.backgroundColor!=='rgba(0, 0, 0, 0)' || s.backgroundImage!=='none') out.problem+=' '+n.localName+' background '+s.backgroundColor;
 }
 if (blank.localName!=='div' || blank.textContent!=='Canvas') out.problem+=' second canvas is '+blank.outerHTML;
 boxes(root).forEach((x,i)=>{ for (const k of ['left','top','width','height'])
   if (Math.abs(x[k]-before[i][k])>0.5) out.problem+=' '+i+' '+k+' '+before[i][k]+' → '+x[k]; });
 return out;
})()`, &got, await)))
	assert.Equal(t, "placed", got.State)
	assert.Empty(t, got.Problem)
	assert.Equal(t, []int{0, 200, 80, 255}, got.Line)
	assert.Equal(t, []int{0, 0, 0, 0}, got.Clear)
	assert.Contains(t, got.Summary, "1 live canvas shown as a still picture")
	assert.Contains(t, got.Summary, "1 canvas shown as a placeholder because")
	t.Logf("WebGL canvas: %s", got.Webgl)
}

// A canvas holding another site's pixels cannot be read. The copy still opens.
func TestE2E_Inspect_RedesignTaintedCanvas(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignLivePage, "card")
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	var summary string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const w=__i.cw(), d=w.document, se=w.__devtool_style_editor;
 // An SVG image with a foreignObject from a blob URL taints without a network.
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><foreignObject width="9" height="9"><p xmlns="http://www.w3.org/1999/xhtml">x</p></foreignObject></svg>';
 const img=new w.Image(); img.src=w.URL.createObjectURL(new w.Blob([svg],{type:'image/svg+xml'}));
 await img.decode();
 const spark=d.getElementById('spark'); spark.getContext('2d').drawImage(img,0,0);
 let tainted=false; try { spark.toDataURL(); } catch(e) { tainted=e.name==='SecurityError'; }
 if (!tainted) return 'the fixture did not taint the canvas';
 return (await (await se._loadExtension('board-snapshot')).capture(d.getElementById('card'),null)).redesign.summary;
})()`, &summary, await)))
	assert.Contains(t, summary, "1 canvas shown as a placeholder because the browser blocks reading pixels that came from another site.")
}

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
