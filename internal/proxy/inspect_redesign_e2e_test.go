//go:build chromee2e

package proxy

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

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
