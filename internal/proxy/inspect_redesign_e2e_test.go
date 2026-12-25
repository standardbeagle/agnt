//go:build chromee2e

package proxy

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_RedesignSendCheck(t *testing.T) {
	for _, zoom := range []string{"1", "1.5"} {
		t.Run(zoom, func(t *testing.T) {
			ctx, ps := startInspectPageWithProxy(t, 1280, 800, zoom, true, `<!doctype html><style>
			  article {width:300px} h2 {color:blue}
			  </style><main><article id="card"><h2>Orders</h2><p>Pending</p></article></main>`,
				"card", 120*time.Second, t.TempDir())
			await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
			var problem string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
			  const w=__i.cw(), b=w.__devtool_board, se=w.__devtool_style_editor;
			  const snapshot=await se._loadExtension('board-snapshot');
			  const doc=await snapshot.capture(__i.page('card'),await se._loadExtension('source'));
			  b.open({doc,full:true});
			  const root=w.document.querySelector('[data-agnt-board]').shadowRoot;
			  function appears(selector) {
			    return new Promise(resolve=>{
			      const observer=new w.MutationObserver(()=>{
			        const node=root.querySelector(selector);
			        if (node) { observer.disconnect(); resolve(node); }
			      });
			      observer.observe(root,{childList:true,subtree:true,attributes:true});
			    });
			  }
			  const field=appears('[data-board-inspect] input[aria-label=color]');
			  b.select(doc.root.children[0].id);
			  const color=await field;
			  color.value='#123456';
			  color.dispatchEvent(new w.Event('change',{bubbles:true}));
			  const editing=appears('.frame h2[contenteditable]');
			  root.querySelector('.frame h2 span').dispatchEvent(new w.MouseEvent('dblclick',{bubbles:true}));
			  const heading=await editing;
			  heading.textContent='Shipments';
			  heading.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,composed:true}));
			  b.select(doc.root.children[0].id);
			  [...root.querySelectorAll('.insp button')].find(x=>x.textContent==='↓ Down').click();
			  root.querySelector('.bar .primary').click();
			  const review=b.sendCheck();
			  window.reviewResult=review.done;
			  await review.ready;
			  const frames=[...root.querySelectorAll('.review .drawing')];
			  if (frames.length!==2) return 'Missing drawings';
			  if (root.querySelector('.review .notes')) return root.querySelector('.review .notes').textContent;
			  const drawn=frames[0].shadowRoot.querySelector('article').offsetHeight;
			  if (Math.abs(drawn-__i.page('card').offsetHeight)>1) return 'Before is '+drawn+'px tall';
			  const scales=[];
			  for (const [i,frame] of frames.entries()) {
			    const h=frame.shadowRoot.querySelector('h2'), r=h.getBoundingClientRect();
			    const box=frame.getBoundingClientRect(), pane=frame.parentNode.getBoundingClientRect();
			    if (!r.width || !r.height || r.left<pane.left || r.right>pane.right ||
			        r.top<pane.top || r.bottom>pane.bottom) return 'Heading outside picture '+i;
			    if (h.textContent!==(i?'Shipments':'Orders') ||
			        w.getComputedStyle(h).color!==(i?'rgb(18, 52, 86)':'rgb(0, 0, 255)') ||
			        h.parentNode.children[i]!==h) return 'Wrong drawing '+i;
			    scales.push(box.width/frame.offsetWidth);
			  }
			  if (Math.abs(scales[0]-scales[1])>0.001 || scales[0]>2.001) return 'Scale '+scales;
			  const buttons=[...root.querySelectorAll('.review footer button')];
			  if (buttons.length!==2 || root.activeElement!==buttons[1]) return 'Send lacks focus';
			  for (const button of buttons) {
			    const r=button.getBoundingClientRect();
			    if (!r.height || r.top<0 || r.left<0 || r.bottom>w.innerHeight || r.right>w.innerWidth ||
			        !button.contains(root.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) return 'Button clipped '+button.textContent;
			  }
			  return '';
			})()`, &problem, await)))
			require.Empty(t, problem)
			if dir := os.Getenv("AGNT_INSPECT_SHOTS"); dir != "" {
				require.NoError(t, os.MkdirAll(dir, 0o755))
				var buf []byte
				require.NoError(t, cdp.Run(ctx, cdp.CaptureScreenshot(&buf)))
				require.NoError(t, os.WriteFile(filepath.Join(dir, "redesign-send-"+zoom+".png"), buf, 0o644))
			}
			received := make(chan struct{}, 1)
			ps.Logger().SetOnLogEntry(func(entry LogEntry) {
				if entry.PanelMessage != nil {
					select {
					case received <- struct{}{}:
					default:
					}
				}
			})
			var done bool
			require.NoError(t, cdp.Run(ctx, cdp.KeyEvent("\r"), cdp.Evaluate("window.reviewResult.then(Boolean)", &done, await)))
			require.True(t, done)
			select {
			case <-received:
			case <-ctx.Done():
				t.Fatal("proxy did not receive the review")
			}
			entries := ps.Logger().Query(LogFilter{Types: []LogEntryType{LogTypePanelMessage}})
			require.Len(t, entries, 1)
			message := entries[0].PanelMessage.Message
			for _, part := range []string{"Redesign", "redesign.diff", "Shipments", "#123456", "moved s1[0] → s1[1]"} {
				require.Contains(t, message, part)
			}
			// A second, stale review must not replace the files the request names.
			var protected bool
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
			  const b=__i.cw().__devtool_board, saved=await window.reviewResult;
			  const stale=b.current();
			  stale.root=stale.redesign.baseline;
			  const result=await b.save(stale,{slug:saved.slug,expectedModified:0});
			  const latest=await b.load(saved.slug);
			  return result.conflict===true && result.modified===saved.modified && latest.root.children[1].tag==='h2';
			})()`, &protected, await)))
			require.True(t, protected)
		})
	}
}

func TestE2E_Inspect_RedesignReflow(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
	  main {width:528px}
	  article {background:white; padding:16px; border:1px solid #ccc}
	  .row {display:flex}
	  .half {width:50%; box-sizing:border-box; padding:4px}
	  h2 {font-size:15px; line-height:1.1}
	</style><main><article id="card">
	  <h2>Orders</h2><p>Ready to ship</p>
	  <div class="row"><div class="half">First</div><div>Second</div></div>
	  <ul><li>Boxes<ul><li>Small</li><li>Large</li></ul></li><li>Labels</li></ul>
	</article></main>`, "card")
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	var problem string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
	  const w=__i.cw(), b=w.__devtool_board, se=w.__devtool_style_editor, card=__i.page('card');
	  const snapshot=await se._loadExtension('board-snapshot');
	  const doc=await snapshot.capture(card,await se._loadExtension('source'));
	  b.open({doc,full:true});
	  b.setZoom(1);
	  const panel=w.document.querySelector('[data-agnt-board]').shadowRoot;
	  const drawn=()=>panel.querySelector('.frame article');
	  const page=[card,...card.querySelectorAll('*')], board=[drawn(),...drawn().querySelectorAll('[data-static]')];
	  if (page.length!==board.length) return 'Element count '+page.length+' vs '+board.length;
	  const original=card.getBoundingClientRect(), before=drawn().getBoundingClientRect();
	  for (const [i,node] of page.entries()) {
	    if (node.localName!==board[i].localName) return 'Unexpected element at '+i;
	    const a=node.getBoundingClientRect(), b=board[i].getBoundingClientRect();
	    for (const key of ['width','height','left','top']) {
	      const offset=key==='left'||key==='top';
	      const expected=a[key]-(offset?original[key]:0), actual=b[key]-(offset?before[key]:0);
	      if (Math.abs(expected-actual)>1) return node.localName+' #'+i+' '+key+' '+expected+' vs '+actual;
	    }
	  }
	  const properties=()=>new Promise(resolve=>panel.addEventListener('board-properties-ready',resolve,{once:true}));
	  const selected=properties();
	  b.select(doc.root.children[0].id);
	  await selected;
	  const input=panel.querySelector('[data-board-inspect] input[aria-label="font-size"]');
	  const edited=properties();
	  input.value='48px';
	  input.dispatchEvent(new w.Event('change',{bubbles:true}));
	  await edited;
	  const after=drawn().getBoundingClientRect(), last=drawn().lastElementChild.getBoundingClientRect();
	  if (w.getComputedStyle(drawn().querySelector('h2')).fontSize!=='48px') return 'Heading edit did not apply';
	  const line=drawn().querySelector('h2').getBoundingClientRect().height;
	  if (Math.abs(line-48*1.1)>1) return 'Heading line is '+line+'px, the page would make it '+48*1.1;
	  if (after.height<=before.height) return 'Card stayed at '+before.height+'px';
	  if (last.bottom>after.bottom) return 'List hangs out by '+(last.bottom-after.bottom)+'px';
	  return '';
	})()`, &problem, await)))
	require.Empty(t, problem)
}

func TestE2E_Inspect_RedesignInPageFlow(t *testing.T) {
	for _, tag := range []string{"h2", "article"} {
		t.Run(tag, func(t *testing.T) {
			ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
			  #card {width:320px; margin:12px 18px; font:38px Arial,sans-serif}
			  article {padding:14px; border:1px solid}
			  #next {height:120px}
			</style><main><`+tag+` id="card">Orders</`+tag+`><div id="next">Pictures</div></main>`, "card")
			var problem string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async () => {
			  const w=__i.cw(), b=w.__devtool_board, se=w.__devtool_style_editor;
			  const card=__i.page('card'), next=__i.page('next');
			  const original=card.getBoundingClientRect(), below=next.getBoundingClientRect().top;
			  const snapshot=await se._loadExtension('board-snapshot');
			  const doc=await snapshot.capture(card,await se._loadExtension('source'));
			  b.open({doc});
			  const spot=card.previousElementSibling, panel=w.document.querySelector('[data-agnt-board]').shadowRoot;
			  if (!spot || !spot.shadowRoot) return 'Component was not replaced';
			  const boxes=()=>[spot,spot.shadowRoot.querySelector('.frame'),spot.shadowRoot.querySelector('[data-static]')]
			    .map(n=>n.getBoundingClientRect());
			  if (boxes().some(r=>['width','height','x','y'].some(k=>Math.abs(r[k]-original[k])>1))) return 'Initial box differs';
			  const ready=()=>new Promise(resolve=>panel.addEventListener('board-properties-ready',resolve,{once:true}));
			  const selected=ready();
			  b.select(doc.root.id);
			  await selected;
			  for (const size of [64,20]) {
			    const field=panel.querySelector('[data-board-inspect] input[aria-label="font-size"]');
			    const changed=ready();
			    field.value=String(size);
			    field.dispatchEvent(new w.Event('change',{bubbles:true}));
			    await changed;
			    const [host,frame,component]=boxes(), top=next.getBoundingClientRect().top;
			    if (size>38 ? top<=below : top>=below) return 'Following content did not reflow at '+size;
			    if (Math.abs(top-below-(component.height-original.height))>1 ||
			        [host,frame,component].some(r=>r.bottom>top || Math.abs(r.height-component.height)>1)) return 'Overlap or gap at '+size;
			  }
			  return '';
			})()`, &problem, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
			require.Empty(t, problem)
		})
	}
}

func TestE2E_Inspect_RedesignIcon(t *testing.T) {
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, `<!doctype html><style>
	  #card {display:flex;gap:8px;width:260px}
	  svg {width:16px;height:16px;flex-shrink:0}
	</style><article id="card"><svg aria-label="Orders"><path d="M0 0L16 16"/></svg><span>Orders</span></article>`, "card")}
	s.check(`se.open(el('card'));
	  root.querySelector('#__devtool-style-redesign-btn').click();
	  return true;`)
	s.wait(`var spot=el('card').previousElementSibling;
	  var card=spot && spot.shadowRoot && spot.shadowRoot.querySelector('article');
	  if (!card) return false;
	  var icon=card.firstElementChild, box=icon.getBoundingClientRect();
	  return !icon.textContent && box.width===16 && box.height===16 &&
	    Math.abs(icon.nextElementSibling.getBoundingClientRect().left-box.left-24)<1;`)
}

func TestE2E_Inspect_RedesignCard(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
 .card {width:320px;padding:14px;border:1px solid #666;margin:16px}
 </style><main><article class="card" id="card"><h2>Orders</h2><p>Three <strong>new</strong></p></article></main>`, "card")
	const placed = `(function(){
 var w=__i.cw(), card=__i.page('card'), spot=card.previousElementSibling;
 if (!spot || spot.id!=='__devtool-board-spot' || !spot.shadowRoot.querySelector('article strong')) return false;
 var r=spot.getBoundingClientRect(), b=w.beforeRect;
 return w.getComputedStyle(card).display==='none' && ['width','height','x','y'].every(function(k){return Math.abs(r[k]-b[k])<1});
 })()`
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
 var w=__i.cw(), card=__i.page('card');
 w.original=card.cloneNode(true); w.beforeRect=card.getBoundingClientRect();
 w.__devtool_style_editor.open(card);
 __i.panel().querySelector('#__devtool-style-redesign-btn').click();
 })()`, nil),
		cdp.Poll(placed, nil),
		cdp.Evaluate(`__i.page('card').parentNode.replaceChildren(__i.cw().original.cloneNode(true))`, nil),
		cdp.Poll(placed, nil),
		cdp.Evaluate(`__i.cw().__devtool_board.close()`, nil),
		cdp.Poll(`(function(){
 var w=__i.cw(), card=__i.page('card');
 return card.parentNode.innerHTML===w.original.outerHTML && w.getComputedStyle(card).display!=='none' &&
 !w.document.getElementById('__devtool-board-page-style');
 })()`, nil)))
}

func TestE2E_Inspect_RedesignHandoff(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
 article {width:320px}
 .title {color:blue}
 .desc {font-weight:bold}
 </style><main><article id="card"><h2 class="title">Orders</h2><p class="desc">Pending</p></article></main>`, "card")
	var changes []string
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
 var w=__i.cw();
 w.__devtool_style_editor.open(__i.page('card'));
 __i.panel().querySelector('#__devtool-style-redesign-btn').click();
 window.props=function(){return w.document.querySelector('[data-agnt-board]').shadowRoot};
 })()`, nil),
		cdp.Poll(`!!__i.cw().document.getElementById('__devtool-board-spot')`, nil),
		cdp.Evaluate(`(function(){
 var b=__i.cw().__devtool_board;
 b.select(b.current().root.children[0].id);
 })()`, nil),
		cdp.Poll(`!!props().querySelector('[data-board-inspect] input[aria-label=color]')`, nil),
		cdp.Evaluate(`(function(){
 var w=__i.cw(), b=w.__devtool_board;
 var field=props().querySelector('[data-board-inspect] input[aria-label=color]');
 field.value='#123456';
 field.dispatchEvent(new w.Event('change',{bubbles:true}));
 Array.from(props().querySelectorAll('.insp button')).find(function(btn){return btn.textContent==='↓ Down'}).click();
 var doc=b.current();
 if (doc.root.children[1].tag!=='h2' || w.getComputedStyle(__i.page('card').firstChild).color!=='rgb(0, 0, 255)') return [];
 return b.buildRequest(doc,['card.html','card.json']).split('\n').filter(function(line){return line.startsWith('- ')});
 })()`, &changes)))
	require.Len(t, changes, 2)
	require.Regexp(t, `^- s2 \| ".+" classes \["title"\] \| moved s1\[0\] → s1\[1\], base color "rgb\(0, 0, 255\)" → "#123456" \(captured from rule "\.title" unmapped: no source map for this stylesheet\)$`, changes[0])
	require.Regexp(t, `^- s4 \| ".+" classes \["desc"\] \| moved s1\[1\] → s1\[0\]$`, changes[1])
}

func TestE2E_Inspect_RedesignContent(t *testing.T) {
	project := t.TempDir()
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	ctx := startInspectPageIn(t, 1280, 800, "1", true, `<!doctype html><main>
 <article id="card"><h2>Orders</h2><img alt="Box" src="data:image/png;base64,`+png+`"></article>
 </main>`, "card", 300*time.Second, project)
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
 var w=__i.cw();
 w.__devtool_style_editor.open(__i.page('card'));
 __i.panel().querySelector('#__devtool-style-redesign-btn').click();
 window.boardSpot=function(){var s=w.document.getElementById('__devtool-board-spot');return s && s.shadowRoot};
 })()`, nil),
		cdp.Poll(`boardSpot() && !!boardSpot().querySelector('h2 span')`, nil),
		cdp.Evaluate(`boardSpot().querySelector('h2 span').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`, nil),
		cdp.Poll(`!!boardSpot().querySelector('h2[contenteditable]')`, nil),
		cdp.Evaluate(`(function(){
 var w=__i.cw(), d=w.document, h=boardSpot().querySelector('h2'), r=d.createRange(), sel=boardSpot().getSelection();
 h.textContent='Shipments';
 r.selectNodeContents(h); sel.removeAllRanges(); sel.addRange(r);
 h.dispatchEvent(new w.KeyboardEvent('keydown',{key:'b',ctrlKey:true,bubbles:true,composed:true}));
 h.insertAdjacentHTML('beforeend','<span onclick="bad()" style="color:red"><a href="javascript:bad()">!</a></span>');
 h.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,composed:true}));
 var dt=new w.DataTransfer(), bytes=w.Uint8Array.from(w.atob('`+png+`'),function(c){return c.charCodeAt(0)});
 dt.items.add(new w.File([bytes],'box.png',{type:'image/png'}));
 boardSpot().querySelector('article img').dispatchEvent(new w.DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
 })()`, nil),
		cdp.Poll(`!!__i.cw().__devtool_board.current().root.children[1].src`, nil),
		cdp.Evaluate(`(function(){
 var b=__i.cw().__devtool_board;
 b.save(b.current(),{slug:'shipping'}).then(function(){window.savedBoard=true},function(err){window.savedBoard=err.message});
 })()`, nil),
		cdp.Poll(`window.savedBoard===true && __i.page('card').querySelector('h2').textContent==='Orders'`, nil)))
	for _, ext := range []string{"json", "html"} {
		data, err := os.ReadFile(filepath.Join(project, ".agnt", BoardDirName, "shipping."+ext))
		require.NoError(t, err)
		body := string(data)
		require.Contains(t, body, "Shipments")
		require.Contains(t, body, "Box")
		require.Regexp(t, `assets/[a-f0-9]{32}\.png`, body)
		require.NotRegexp(t, `(?i)onclick|javascript:|bad\(\)|color:red|contenteditable|<script`, body)
		if ext == "html" {
			require.Contains(t, body, "<strong")
			require.NotContains(t, body, "Orders")
		} else {
			require.Contains(t, body, "Orders") // immutable baseline
			require.Regexp(t, `"tag":\s*"strong"`, body)
		}
	}
}
