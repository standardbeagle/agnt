//go:build chromee2e

package proxy

import (
	"encoding/json"
	"testing"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// redesignMarginsPage has a head and a doctype, so margins collapse as the
// standard says. Each variant fills #case with one component and neighbours.
const redesignMarginsPage = `<!doctype html><html><head><title>Margins</title><style>
 main{width:600px} article{width:320px;background:#ffd} h2,p{font:20px/24px Arial}
 .flex{display:flex} .column{display:flex;flex-direction:column} .centre{display:grid;align-content:center;height:500px}
</style><style id="rules"></style></head><body><main id="card0">Loading</main></body></html>`

// Opening a component in place leaves the page where it was: the spot and the
// copy's elements have the original's boxes, and nothing after it moves.
func TestE2E_Inspect_RedesignCollapsedMargins(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignMarginsPage, "card0")
	const card = `<article id="card"><h2 class="title">Orders</h2><p class="desc">Pending</p></article>`
	const next = `<p id="next">Next</p>`
	for _, c := range []struct{ name, rules, main string }{
		{"default margins", ``, card},
		{"default margins, something after", ``, card + next},
		{"body padding", `body{padding:20px}`, card + next},
		{"main padding", `main{padding:20px}`, card + next},
		{"top margin only", `p{margin:0}`, card + next},
		{"bottom margin only", `h2,#next{margin:0}`, card + next},
		{"no child margins", `h2,p{margin:0}`, card + next},
		{"padding", `article{padding:16px}`, card + next},
		{"border", `article{border:1px solid #ccc}`, card + next},
		{"flex item", `main{display:flex}`, card + next},
		{"own margin smaller than the child's", `article{margin:10px 0}h2{margin:40px 0}p{margin:0 0 36px}`, `<p>Before</p>` + card + next},
		{"own margin larger than the child's", `article{margin:50px 0}`, `<p>Before</p>` + card + next},
		{"previous margin larger", `#before{margin-bottom:60px}#next{margin-top:70px}`, `<p id="before">Before</p>` + card + next},
		{"previous margin smaller", `#before{margin-bottom:8px}h2{margin:44px 0}p{margin-bottom:52px}#next{margin-top:8px}`, `<p id="before">Before</p>` + card + next},
		{"nested first and last", `h2{margin:30px 0 0}p{margin:0 0 34px}`,
			`<p>Before</p><article id="card"><section><div><h2>Orders</h2></div></section><section><div><p>Pending</p></div></section></article>` + next},
		{"negative first and last", `h2{margin:-12px 0 0}p{margin:0 0 -9px}`, `<p>Before</p>` + card + next},
		{"negative with a larger neighbour", `#before{margin-bottom:40px}h2{margin:-12px 0 0}p{margin:0 0 -9px}#next{margin-top:40px}`, `<p id="before">Before</p>` + card + next},
		{"positive own, negative child", `article{margin:30px 0}h2{margin:-12px 0 0}p{margin:0 0 -9px}`, `<p>Before</p>` + card + next},
		{"ends its parent", ``, `<section>` + card + `</section>` + next},
		{"text after", ``, card + `Next text`},
		{"column", `main{display:flex;flex-direction:column}`, `<p>Before</p>` + card + next},
		{"centred wrapper", ``, `<div class="centre"><div><p>Before</p>` + card + next + `</div></div>`},
		{"clipped component", `article{overflow:hidden}`, `<p>Before</p>` + card + next},
		{"inline block", `article{display:inline-block}`, card + next},
		{"own formatting context", `article{contain:layout}`, `<p>Before</p>` + card + next},
		{"generated content stops the collapse", `article::before,article::after{content:"";display:table}`, `<p>Before</p>` + card + next},
		{"clearfix", `article::after{content:"";display:table;clear:both}`, `<p>Before</p>` + card + next},
		{"zero-height first child", ``, `<p>Before</p><article id="card"><div></div><h2>Orders</h2><p>Pending</p></article>` + next},
	} {
		t.Run(c.name, func(t *testing.T) {
			rules, err := json.Marshal([]string{c.rules, c.main})
			require.NoError(t, err)
			var got struct {
				State, Why string
				Moved      []string
			}
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const [rules,main]=`+string(rules)+`, w=__i.cw(), d=w.document, b=w.__devtool_board, se=w.__devtool_style_editor;
 b.close({discard:true}); w.sessionStorage.clear();
 d.getElementById('rules').textContent=rules;
 d.querySelector('main').innerHTML=main;
 if (d.compatMode!=='CSS1Compat') return {state:'quirks mode'};
 const card=d.getElementById('card'), box=n=>n.getBoundingClientRect(), page=()=>[d.body,d.querySelector('main'),
   ...d.querySelectorAll('main *')].filter(n=>!card.contains(n) && n.id!=='__devtool-board-spot');
 const inside=n=>[n,...n.querySelectorAll('*')].filter(x=>x.localName!=='span').map(x=>[x.localName,box(x)]);
 const others=page().map(n=>[n,box(n)]), original=inside(card), height=d.documentElement.getBoundingClientRect().height;
 const doc=await (await se._loadExtension('board-snapshot')).capture(card,await se._loadExtension('source'));
 b.open({doc});
 const spot=d.getElementById('__devtool-board-spot');
 if (!spot) return {state:b.where().state, why:d.querySelector('[data-agnt-board]').shadowRoot.querySelector('.away')?.textContent||''};
 const moved=[], same=(name,x,y)=>{for (const k of ['left','top','width','height'])
   if (Math.abs(x[k]-y[k])>0.5) moved.push(name+' '+k+' '+x[k]+' → '+y[k])};
 same('spot',original[0][1],box(spot));
 const copy=inside(spot.shadowRoot.querySelector('.frame article'));
 original.forEach((o,i)=>copy[i]&&copy[i][0]===o[0] ? same('copy '+o[0],o[1],copy[i][1]) : moved.push('copy lacks '+o[0]));
 others.forEach(([n,r])=>same(n.localName+(n.id?'#'+n.id:''),r,box(n)));
 if (Math.abs(height-d.documentElement.getBoundingClientRect().height)>0.5) moved.push('page height');
 return {state:b.where().state, moved};
})()`, &got, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
			assert.Equal(t, "placed", got.State, got.Why)
			assert.Empty(t, got.Moved)
		})
	}
}

// A new component beside one whose margins come from its children keeps the
// page's rhythm, and the component it stands beside does not move away.
func TestE2E_BoardBesideCollapsedMargins(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignMarginsPage, "card0")
	for _, c := range []struct{ relation, rules string }{
		{"after", `#next,#before{margin:0}h2{margin:30px 0}p.desc{margin:0 0 36px}`},
		{"before", `#next,#before{margin:0}h2{margin:30px 0}p.desc{margin:0 0 36px}`},
		{"after", `h2{margin:-6px 0 0}p.desc{margin:0 0 -9px}`},
		{"before", `h2{margin:-6px 0 0}p.desc{margin:0 0 -9px}`},
		{"inside", ``},
	} {
		t.Run(c.relation+" "+c.rules, func(t *testing.T) {
			args, err := json.Marshal([]string{c.relation, c.rules})
			require.NoError(t, err)
			var problem string
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(()=>{
 const [relation,rules]=`+string(args)+`, w=__i.cw(), d=w.document, b=w.__devtool_board, P=w.__devtool_board_place;
 b.close({discard:true}); w.sessionStorage.clear();
 d.getElementById('rules').textContent=rules;
 d.querySelector('main').innerHTML='<p id="before">Before</p><article id="card"><h2>Orders</h2><p class="desc">Pending</p></article><p id="next">Next</p>';
 const box=n=>n.getBoundingClientRect(), card=d.getElementById('card'), before=d.getElementById('before'), next=d.getElementById('next');
 const above=box(card).top-box(before).bottom, below=box(next).top-box(card).bottom, top=box(card).top;
 const target=relation==='inside' ? P.pageTarget().target : P.componentTarget(card,relation);
 b.open({target});
 const spot=d.getElementById('__devtool-board-spot');
 if (!spot || b.where().state!=='placed') return 'Not placed: '+b.where().state;
 const s=box(spot), near=(name,x,y)=>Math.abs(x-y)>0.5 ? name+' '+x+' instead of '+y : '';
 if (relation==='after') return near('card top',box(card).top,top)||near('gap below',box(next).top-s.bottom,below);
 if (relation==='before') return near('gap above',s.top-box(before).bottom,above)||near('next',box(next).top-box(card).bottom,below);
 return s.height<80 ? 'Empty spot' : '';
})()`, &problem)))
			assert.Empty(t, problem)
		})
	}
}

// An edit to a margin that collapses through the component moves the page as
// it will for real, also when a saved board opens with the edit in it. A
// layout the spot cannot copy is still refused.
func TestE2E_Inspect_RedesignMarginEditAndRefusal(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, redesignMarginsPage, "card0")
	var problem string
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const w=__i.cw(), d=w.document, b=w.__devtool_board, se=w.__devtool_style_editor;
 d.getElementById('rules').textContent='h2,p{margin:20px 0}#floated{float:right}';
 d.querySelector('main').innerHTML='<p>Before</p><article id="card"><h2>Orders</h2><p>Pending</p></article><p id="next">Next</p>'+
   '<article id="floated"><h2>Floated</h2></article>';
 const snapshot=await se._loadExtension('board-snapshot'), source=await se._loadExtension('source');
 const card=d.getElementById('card'), next=d.getElementById('next'), top=n=>n.getBoundingClientRect().top;
 const was=[top(card),top(next)], doc=await snapshot.capture(card,source);
 doc.root.children[0].style.marginTop='50px';
 doc.root.children[1].style.marginBottom='45px';
 b.open({doc});
 const copy=d.getElementById('__devtool-board-spot')?.shadowRoot.querySelector('.frame article');
 if (!copy) return 'Not placed: '+b.where().state;
 const moved=[top(copy)-was[0], top(next)-was[1]];
 if (Math.abs(moved[0]-30)>0.5 || Math.abs(moved[1]-55)>0.5) return 'Moved '+moved;
 b.close({discard:true}); w.sessionStorage.clear();
 if (Math.abs(top(next)-was[1])>0.01) return 'Closing left the page moved';
 const floated=d.getElementById('floated');
 b.open({doc:await snapshot.capture(floated,source)});
 if (b.where().state!=='evicted') return 'Floated component: '+b.where().state;
 return floated.hasAttribute('data-agnt-board-replace') || w.getComputedStyle(floated).display==='none' ? 'Original left hidden' : '';
})()`, &problem, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.Empty(t, problem)
}
