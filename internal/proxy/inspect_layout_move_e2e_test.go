//go:build chromee2e

package proxy

import (
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_InspectLayoutMove(t *testing.T) {
	for _, name := range []string{"flex", "block", "react", "ordered", "zebra", "siblings"} {
		t.Run(name, func(t *testing.T) {
			display, script, extra := name, "", ""
			var css, refusal string
			switch name {
			case "ordered":
				display, css, refusal = "flex", "#beta{order:1}", "already use the CSS order property"
			case "siblings":
				display, css = "block", "main > :not([hidden]) ~ :not([hidden]){margin-top:8px}"
			case "zebra":
				display, css, refusal = "block", "main div:nth-child(even){background:gray}", "main div:nth-child("
			}
			if display == "block" {
				extra = `<div id="gamma">C</div>`
			}
			if name == "react" {
				display = "block"
				script = `<script>document.querySelectorAll('main,main div').forEach(function(n){n.__reactFiber$x={};});</script>`
			}
			page := `<!doctype html><html><head><style>
body{margin:100px} main{display:` + display + `;width:320px}
main div{height:90px;width:140px;background:#eee}
` + css + `</style></head><body><main id="list"><div id="alpha">A</div><div id="beta">B</div>` + extra + `</main>` + script + `</body></html>`
			ctx := startInspectFixture(t, 1280, 900, page, "beta")
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('alpha')); __i.panel().querySelector('[data-palette-float]').click()`, nil)))
			grip := pointOf(ctx, t, `__i.croot().querySelector('[data-layout-move-grip]')`, "layout grip")
			var drop hitPoint
			evalJSON(ctx, t, `return __i.at(__i.page('beta'),0.8,0.8);`, &drop)
			require.True(t, drop.Hit)
			require.NoError(t, cdp.Run(ctx,
				input.DispatchMouseEvent(input.MousePressed, grip.X, grip.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1),
				input.DispatchMouseEvent(input.MouseMoved, drop.X, drop.Y).WithButton(input.Left).WithButtons(1),
				cdp.Poll(`(function(){var n=__i.croot().querySelector('[data-layout-insertion]');if(!n)return false;
      var r=n.getBoundingClientRect();return (r.height===2 && r.width>2)||(r.width===2 && r.height>2);})()`, nil),
				input.DispatchMouseEvent(input.MouseReleased, drop.X, drop.Y).WithButton(input.Left).WithClickCount(1)))
			var state struct {
				First, Preview                             string
				Moved, Hidden, CopyAfter, OriginalsInPlace bool
			}
			check := `var list=__i.page('list'), orig=__i.page('alpha'), beta=__i.page('beta');
     var copy=list.querySelector('[data-devtool-move-copy]');
     var a=(copy || orig).getBoundingClientRect(), b=beta.getBoundingClientRect();
     var change=__i.cw().__devtool_style_editor.getChanges()[0];
     return {First:list.firstElementChild.id,Preview:change?change.preview:'',
       Moved:a.width>0 && a.height>0 && (a.left>b.left || a.top>b.top),
       Hidden:__i.cw().getComputedStyle(orig).display==='none',
       CopyAfter:!!copy && beta.nextElementSibling===copy && copy.textContent==='A',
       OriginalsInPlace:list.firstElementChild===orig && orig.nextElementSibling===beta};`
			evalJSON(ctx, t, check, &state)
			if refusal != "" || name == "siblings" {
				if name == "siblings" {
					require.Equal(t, "none", state.Preview)
					refusal = "not previewed (the list's sibling rules would style the preview wrongly)"
					var row string
					evalJSON(ctx, t, "return __i.croot().querySelector('[data-undo-move]').parentElement.textContent;", &row)
					require.Contains(t, row, refusal)
				} else {
					require.Empty(t, state.Preview)
				}
				require.True(t, state.OriginalsInPlace)
				require.False(t, state.Moved || state.Hidden || state.CopyAfter)
				var notice string
				evalJSON(ctx, t, `return __i.croot().querySelector('[data-layout-notice]').textContent;`, &notice)
				require.Contains(t, notice, refusal)
				return
			}
			require.True(t, state.Moved)
			switch name {
			case "block", "react":
				require.Equal(t, "copy", state.Preview)
				require.True(t, state.Hidden)
				require.True(t, state.CopyAfter)
				require.True(t, state.OriginalsInPlace)
				if name == "block" {
					// The grip and palette clear the content by design. Check
					// intersection with the copy including their placement gaps.
					require.NoError(t, cdp.Run(ctx, cdp.Poll(`(function(){
      var root=__i.croot(), copy=__i.page('list').querySelector('[data-devtool-move-copy]');
      var r=copy.getBoundingClientRect();
      function intersects(selector,gap) {
        var node=root.querySelector(selector);
        if (!node) return false;
        var b=node.getBoundingClientRect();
        return b.width>0 && b.height>0 && b.left>0 && b.top>0 &&
          b.right>=r.left-gap && b.left<=r.right+gap && b.bottom>=r.top-gap && b.top<=r.bottom+gap;
      }
      return intersects('[data-selection-outline]',0) && intersects('[data-layout-move-grip]',8) &&
        intersects('#__devtool-palette',12) && intersects('[data-transform-handle="se"]',0);
    })()`, nil),
						cdp.Evaluate(`__i.cw().__devtool_style_editor.editProperty('padding','17px')`, nil),
						cdp.Poll(`__i.cw().getComputedStyle(__i.page('list').querySelector('[data-devtool-move-copy]')).paddingLeft==='17px'`, nil),
						cdp.Evaluate(`__i.cw().__devtool_style_editor.undo()`, nil)))
					// Moving beta after gamma would contradict the first drop.
					var refused bool
					require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
      var se=__i.cw().__devtool_style_editor, layout=await se._loadExtension('layout');
      var count=se._historyLength();
      return !layout.move(__i.page('beta'),__i.page('list'),null) &&
        se._historyLength()===count && se.getChanges().length===1 && se.getChanges(__i.page('beta')).length===0 &&
        __i.panel().querySelector('[data-layout-notice]').textContent.indexOf('Undo the previous move')===0;
    })()`, &refused, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
					require.True(t, refused)
				}
			case "flex":
				require.Equal(t, "alpha", state.First)
				require.Equal(t, "order", state.Preview)
			}
			evalJSON(ctx, t, `__i.cw().__devtool_style_editor.undo();`+check, &state)
			require.False(t, state.Moved)
			require.False(t, state.Hidden)
			require.True(t, state.OriginalsInPlace)
			require.NoError(t, cdp.Run(ctx, cdp.Poll(`!__i.page('list').querySelector('[data-devtool-move-copy]')`, nil)))
			require.Empty(t, state.Preview)
			require.Equal(t, "alpha", state.First)
			realClick(ctx, t, pointOf(ctx, t, `__i.panel().querySelector('[data-layers-button]')`, "Layers"))
			realClick(ctx, t, pointOf(ctx, t, `[].filter.call(__i.panel().querySelectorAll('[data-layers-tree] [role=treeitem]'), function(r){return r.textContent.indexOf('#beta')>=0;})[0]`, "beta layer"))
			require.Equal(t, "#beta", readInspect(ctx, t).Selector)
		})
	}
}

// TestE2E_Inspect_LayoutGripClearOfThePanel: a full-width element whose left
// side is under the panel (the panel cannot avoid it) still gets a grip a
// click reaches: the grip takes a position the panel and the palette
// leave clear. It sat under the panel before, out of reach.
func TestE2E_Inspect_LayoutGripClearOfThePanel(t *testing.T) {
	page := `<!doctype html><html><head><style>body{margin:0;padding:40px 0} li{padding:4px 8px} #l2,#l3{width:65%}</style></head>
<body><form id="steps"><ul id="list" style="margin:0;padding:0;list-style:none"><li id="l1">First step<input name="step" value="one"></li><li id="l2">Second step</li><li id="l3">Third step</li></ul></form></body></html>`
	ctx := startInspectFixture(t, 1280, 600, page, "l3")
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){ var cw = __i.cw(), se = cw.__devtool_style_editor;
	  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x: 0, y: 0, w: 320}));
	  se.open(cw.document.getElementById('l1'));
	  __i.panel().querySelector('[data-palette-float]').click();
	  // The panel now avoids wide selections on its own; pin it over the
	  // element's top-left corner, the case this test is about.
	  var p = __i.panel(); p.style.left = '0px'; p.style.top = '0px';
	  cw.dispatchEvent(new cw.Event('scroll')); })()`, &ignored), cdp.Sleep(600*time.Millisecond)))
	var covered bool
	evalJSON(ctx, t, `var p = __i.panel().getBoundingClientRect(), l = __i.page('l1').getBoundingClientRect();
	  return p.left <= l.left + 26 && p.right >= l.left + 26 && p.top <= l.top + 6 && p.bottom >= l.top + 26;`, &covered)
	require.True(t, covered, "premise: the panel covers the element's top-left corner")
	requirePaletteClearOfSiblings(t, ctx, "l1")
	var paletteOverPanel string
	evalJSON(ctx, t, `var p = __i.panel().getBoundingClientRect(), q = __i.croot().querySelector('#__devtool-palette');
	  if (!q) return 'no palette';
	  var r = q.getBoundingClientRect();
	  if (q.dataset.docked === 'inside' && r.height === 28 && r.width === 62 && r.left >= p.left && r.right <= p.right &&
	      r.top >= p.top && r.bottom <= __i.panel().querySelector('#__devtool-style-content').getBoundingClientRect().top) return '';
	  return (r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top) ?
	    JSON.stringify({palette: [r.left, r.top, r.right, r.bottom], panel: [p.left, p.top, p.right, p.bottom]}) : '';`, &paletteOverPanel)
	require.Empty(t, paletteOverPanel, "only the compact trigger may dock in the header")
	grip := pointOf(ctx, t, `__i.croot().querySelector('[data-layout-move-grip]')`, "layout grip clear of the panel")
	var overlaps bool
	evalJSON(ctx, t, `var g = __i.croot().querySelector('[data-layout-move-grip]').getBoundingClientRect(),
      l = __i.page('l1').getBoundingClientRect();
      return g.left < l.right && g.right > l.left && g.top < l.bottom && g.bottom > l.top;`, &overlaps)
	require.False(t, overlaps, "the grip has room outside the selected item")
	var prior string
	evalJSON(ctx, t, `return __i.panel().style.visibility;`, &prior)
	var drop hitPoint
	evalJSON(ctx, t, `return __i.at(__i.page('l3'), 0.5, 0.8);`, &drop)
	require.NoError(t, cdp.Run(ctx,
		input.DispatchMouseEvent(input.MousePressed, grip.X, grip.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1),
		input.DispatchMouseEvent(input.MouseMoved, drop.X, drop.Y).WithButton(input.Left).WithButtons(1),
		cdp.Poll(`__i.croot().querySelector('[data-layout-drop-label]')?.textContent === 'after li#l3 (last)' &&
        !!__i.croot().querySelector('[data-layout-insertion]')`, nil, cdp.WithPollingTimeout(10*time.Second)),
		inspectDragStrip("l1", "after li#l3"),
		input.DispatchMouseEvent(input.MouseReleased, drop.X, drop.Y).WithButton(input.Left).WithClickCount(1),
		cdp.Sleep(300*time.Millisecond)))
	var result struct {
		Visibility, Preview     string
		OriginalFirst, CopyLast bool
		Values                  []string
	}
	evalJSON(ctx, t, `var cw = __i.cw(), list = __i.page('list'), copy = list.querySelector('[data-devtool-move-copy]');
      return {Visibility: __i.panel().style.visibility, Preview: cw.__devtool_style_editor.getChanges()[0].preview,
        OriginalFirst: list.firstElementChild === __i.page('l1'),
        CopyLast: !!copy && copy.previousElementSibling === __i.page('l3') && !!copy.querySelector('input'),
        Values: new cw.FormData(__i.page('steps')).getAll('step')};`, &result)
	require.Equal(t, prior, result.Visibility)
	require.Equal(t, "copy", result.Preview)
	require.True(t, result.OriginalFirst)
	require.True(t, result.CopyLast)
	require.Equal(t, []string{"one"}, result.Values)
}

func TestE2E_InspectCopyDropSlot(t *testing.T) {
	page := `<!doctype html><style>.archive .item{display:none}div{height:40px}</style>
<main><div id="item" class="item">Move</div></main>
<section class="archive" id="target"><div id="first">First</div><div id="last">Last</div></section>`
	ctx := startInspectFixture(t, 1280, 800, page, "item")
	var ok bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function() {
	  var se=__i.cw().__devtool_style_editor, item=__i.page('item'), target=__i.page('target'), last=__i.page('last');
	  se.open(item);
	  var layout=await se._loadExtension('layout');
	  if (layout.move(item,target,last) || se.getChanges().length || target.children.length!==2 ||
	      !__i.panel().querySelector('[data-layout-notice]').textContent.includes('display:none')) return false;
	  target.className='';
	  if (!layout.move(item,target,last)) return false;
	  var copy=target.querySelector('[data-devtool-move-copy]'), rect=copy.getBoundingClientRect();
	  return rect.width>0 && rect.height>0 && copy.nextElementSibling===last &&
	    rect.top>=__i.page('first').getBoundingClientRect().bottom && rect.bottom<=last.getBoundingClientRect().top;
	})()`, &ok, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.True(t, ok)
}

func TestE2E_InspectCopySourceVisibility(t *testing.T) {
	const page = `<!doctype html><style>
	main div {display:block!important;height:60px}
	main div.visible[data-devtool-move-source] {display:block!important}
	</style><main id="list"><div id="alpha">A</div><div id="beta">B</div></main>`
	ctx := startInspectFixture(t, 1280, 800, page, "alpha")
	var ok bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
	  var w=__i.cw(), se=w.__devtool_style_editor, a=__i.page('alpha'), list=__i.page('list');
	  se.open(a);
	  var layout=await se._loadExtension('layout');
	  if (!layout.move(a,list,null)) return false;
	  a.classList.add('visible');
	  await new Promise(resolve=>w.requestAnimationFrame(resolve));
	  var copy=list.querySelector('[data-devtool-move-copy]');
	  return !!copy && copy.getBoundingClientRect().height>0 && w.getComputedStyle(a).display==='none';
	})()`, &ok, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.True(t, ok)
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.page('alpha').style.setProperty('display','block','important')`, nil),
		cdp.Poll(`!__i.page('list').querySelector('[data-devtool-move-copy]') &&
		  __i.panel().querySelector('[data-layout-notice]')?.textContent.includes('original') &&
		  __i.cw().__devtool_style_editor.getChanges().length===1`, nil)))
}

func TestE2E_InspectFractionalCopyAndDestinationVisibility(t *testing.T) {
	const page = `<!doctype html><style>
	canvas { display:block;width:100.25px;height:48.5px }
	#target div div { max-width:99.75px }
	.hidden { visibility:hidden }
	</style><main><div id="item"><canvas></canvas></div></main><section id="target"></section>`
	ctx := startInspectFixture(t, 1280, 800, page, "item")
	var ok bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async function(){
	  var se=__i.cw().__devtool_style_editor, a=__i.page('item'), dest=__i.page('target');
	  se.open(a);
	  var layout=await se._loadExtension('layout');
	  if (!layout.move(a,dest,null)) return false;
	  var copy=dest.querySelector('[data-devtool-move-copy]');
	  if (!copy || copy.firstChild.getBoundingClientRect().width!==99.75) return false;
	  dest.className='hidden';
	  await Promise.resolve();
	  return !copy.isConnected && se.getChanges().length===1 &&
	    __i.panel().querySelector('[data-layout-notice]').textContent.includes('visibility:hidden');
	})()`, &ok, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.True(t, ok)
}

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
