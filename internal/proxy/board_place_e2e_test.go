//go:build chromee2e

package proxy

// The design board on the live page, in a real browser: at the real width of
// its place, through re-renders, route changes and reloads, with the app's own
// content back afterwards. The same small app is rendered by plain DOM code
// and, when AGNT_E2E_REACT_DIR holds react.development.js and
// react-dom.development.js (the React 18 UMD builds), by React, whose
// reconciler is what an element added to its tree could break.
// AGNT_E2E_SHOTS names a directory for screenshots.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const boardAppPage = `<!doctype html><html><head><title>App</title><style>
*{box-sizing:border-box} body{margin:0;font:15px/1.5 Georgia,serif;background:#fff;color:#1c2430}
body.dark{background:#0f172a;color:#e2e8f0}
header{height:56px;display:flex;align-items:center;padding:0 20px;border-bottom:1px solid #8884;font-weight:700}
.body{display:flex;min-height:calc(100vh - 56px)} nav{width:220px;padding:16px;border-right:1px solid #8884;flex:none}
nav a{display:block;padding:6px 0;color:inherit} main{flex:1;padding:24px;min-width:0}
.stats{display:flex;gap:16px} .stats>div{flex:1;border:1px solid #8886;border-radius:8px;padding:16px}
table{width:100%;margin-top:24px;border-collapse:collapse} td{border-top:1px solid #8884;padding:8px}
button{background:red !important;transform:rotate(3deg)} div{letter-spacing:.01em}
@media (max-width:600px){nav{display:none}}
</style></head><body><div id="root"></div>
<script>
window.errs=[];window.clicks=0;
addEventListener('error',function(e){errs.push(String(e.message))});
var ce=console.error;console.error=function(){errs.push([].join.call(arguments,' '));ce.apply(console,arguments)};
if(location.search.indexOf('dark')>=0)document.body.classList.add('dark');
</script>%APP%</body></html>`

const boardAppPlain = `<script>
var S={tick:0,key:0};
function main(){return location.pathname==='/reports'
 ? '<section class="stats"><div class="card">Revenue<br><b>'+S.tick+'</b></div><div class="card">Orders</div><div class="card">Refunds</div></section><table><tbody><tr><td>Row one</td><td>$1</td></tr><tr><td>Row two</td><td>$2</td></tr></tbody></table>'
 : '';}
var root=document.getElementById('root');
root.innerHTML='<header>Acme</header><div class="body"><nav><a>Dashboard</a><a>Reports</a></nav><main></main></div>';
root.addEventListener('click',function(){clicks++});
var at='';
function draw(){var m=document.querySelector('main');var b=m.querySelector('b');
 if(at!==location.pathname){var n=document.createElement('main');n.innerHTML=main();m.replaceWith(n);at=location.pathname;}
 else if(b)b.textContent=S.tick;}
window.app={render:function(){S.tick++;draw()},remount:function(){at='';draw()},go:function(p){history.pushState({},'',p);draw()}};
draw();window.ready=true;
</script>`

const boardAppReact = `<script src="/react.js"></script><script src="/react-dom.js"></script><script>
var h=React.createElement,set;
function Reports(p){return h(React.Fragment,null,h('section',{className:'stats'},
  h('div',{className:'card'},'Revenue',h('br'),h('b',null,p.tick)),
  h('div',{className:'card'},'Orders'),
  p.tick%2?h('div',{className:'card extra'},'Extra'):null,
  h('div',{className:'card'},'Refunds')),
  h('table',null,h('tbody',null,['one','two'].concat(p.tick%3?['three']:[]).map(function(r){return h('tr',{key:r},h('td',null,'Row '+r),h('td',null,'$1'))}))))}
function App(){var s=React.useState({tick:0,key:0,path:location.pathname});set=s[1];var v=s[0];
  return h(React.Fragment,null,h('header',null,'Acme'),h('div',{className:'body',onClick:function(){clicks++}},h('nav',null,h('a',null,'Dashboard'),h('a',null,'Reports')),
    h('main',{key:v.key+v.path},v.path==='/reports'?h(Reports,{tick:v.tick}):null)))}
function up(f){ReactDOM.flushSync(function(){set(function(v){return Object.assign({},v,f(v))})})}
window.app={render:function(){up(function(v){return{tick:v.tick+1}})},remount:function(){up(function(v){return{key:v.key+1}})},
  go:function(p){history.pushState({},'',p);up(function(){return{path:p}})}};
ReactDOM.createRoot(document.getElementById('root')).render(h(React.StrictMode,null,h(App)));
setTimeout(function(){window.ready=true},50);
</script>`

type boardWhere struct {
	OnPage     bool    `json:"onPage"`
	State      string  `json:"state"`
	Width      float64 `json:"width"`
	Breakpoint string  `json:"breakpoint"`
	Target     struct {
		Kind, Path, Selector, Relation string
		LayoutOnly                     bool
	} `json:"target"`
}

type boardPage struct {
	t    *testing.T
	ctx  context.Context
	base string
	name string
}

func (p boardPage) run(actions ...cdp.Action) {
	p.t.Helper()
	require.NoError(p.t, cdp.Run(p.ctx, actions...))
}

// js evaluates in the shell, with w the app's window, d its document, B the
// board and spot() its place.
func (p boardPage) js(body string, out any) {
	p.t.Helper()
	evalJSON(p.ctx, p.t, `var w=__m.content(),d=w.document,B=w.__devtool_board,spot=function(){return d.getElementById('__devtool-board-spot')},`+
		`ed=function(){return d.querySelector('[data-agnt-board]').shadowRoot};`+body, out)
}
func (p boardPage) do(body string) {
	p.t.Helper()
	var ok bool
	p.js(body+";return true;", &ok)
}
func (p boardPage) wait(cond string) {
	p.t.Helper()
	err := cdp.Run(p.ctx, cdp.Poll(`(function(){try{var w=__m.content(),d=w.document,B=w.__devtool_board;return !!(`+cond+`)}catch(e){return false}})()`,
		nil, cdp.WithPollingTimeout(12*time.Second), cdp.WithPollingInterval(50*time.Millisecond)))
	if err != nil {
		p.shot("failed")
		var state string
		_ = cdp.Run(p.ctx, cdp.Evaluate(`(function(){try{var w=__m.content();return JSON.stringify([w.location.href,w.__devtool_board.where(),w.errs])}catch(e){return String(e)}})()`, &state))
		require.NoError(p.t, err, "waiting for %s; state %s", cond, state)
	}
}
func (p boardPage) where() boardWhere {
	p.t.Helper()
	var w boardWhere
	p.js(`return B.where();`, &w)
	return w
}

// click presses the real mouse at the centre of an element of the app's window.
func (p boardPage) click(el string) {
	p.t.Helper()
	var at struct{ X, Y float64 }
	p.js(`var r=(`+el+`).getBoundingClientRect(),f=document.querySelector('iframe').getBoundingClientRect();return {x:f.left+r.left+r.width/2,y:f.top+r.top+r.height/2};`, &at)
	p.run(cdp.MouseClickXY(at.X, at.Y), cdp.Sleep(80*time.Millisecond))
}
func (p boardPage) shot(name string) {
	dir := os.Getenv("AGNT_E2E_SHOTS")
	if dir == "" {
		return
	}
	var buf []byte
	if err := cdp.Run(p.ctx, cdp.Sleep(250*time.Millisecond), cdp.CaptureScreenshot(&buf)); err == nil {
		_ = os.WriteFile(filepath.Join(dir, p.name+"-"+name+".png"), buf, 0o644)
	}
}

func (p boardPage) open(path string) {
	p.t.Helper()
	var ignored any
	p.run(cdp.Navigate(p.base + path))
	p.run(cdp.Poll(`(function(){var f=document.querySelector('iframe'),w=f&&f.contentWindow,h=document.getElementById('__devtool-root');
	  return !!(w&&w.__devtool_board&&w.ready&&h&&h.shadowRoot&&window.__devtool_indicator&&window.__devtool_indicator.state.panel)})()`,
		nil, cdp.WithPollingTimeout(30*time.Second)), cdp.Evaluate(menuHitJS, &ignored))
}

// fromTools opens Tools → Design on this page with real clicks and chooses an
// entry of the dialog that asks what to design.
func (p boardPage) fromTools(choice string) {
	p.t.Helper()
	var ignored any
	p.run(cdp.Evaluate(`window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose')`, &ignored), cdp.Sleep(400*time.Millisecond))
	var b struct{ X, Y float64 }
	evalJSON(p.ctx, p.t, `return __m.button('.__devtool-tools');`, &b)
	p.run(cdp.MouseClickXY(b.X, b.Y), cdp.Sleep(150*time.Millisecond))
	var entries []menuEntry
	evalJSON(p.ctx, p.t, `return __m.entries('.__devtool-tools');`, &entries)
	for _, e := range entries {
		if e.Label == "Design on this page" {
			require.True(p.t, e.Hit, "the entry can be clicked")
			p.run(cdp.MouseClickXY(e.X, e.Y))
			p.wait(`d.getElementById('__devtool-board-start')`)
			p.run(cdp.Sleep(400 * time.Millisecond)) // the panel slides away
			p.shot("chooser")
			p.click(`[].filter.call(d.getElementById('__devtool-board-start').shadowRoot.querySelectorAll('.grid button'),function(x){return x.textContent.indexOf('` + choice + `')===0})[0]`)
			return
		}
	}
	p.t.Fatalf("Design on this page is not in the Tools menu: %+v", entries)
}

func (p boardPage) noErrors() {
	p.t.Helper()
	var errs []string
	p.js(`return w.errs;`, &errs)
	assert.Empty(p.t, errs, "the app logged no errors")
}

func TestE2E_BoardOnThePage(t *testing.T) {
	skipIfNoBrowser(t)
	apps := []struct{ name, script, dir string }{{"plain", boardAppPlain, ""}, {"react", boardAppReact, os.Getenv("AGNT_E2E_REACT_DIR")}}
	for _, app := range apps {
		t.Run(app.name, func(t *testing.T) {
			if app.name == "react" && app.dir == "" {
				t.Skip("SKIPPED: set AGNT_E2E_REACT_DIR to a directory with the React 18 UMD development builds")
			}
			backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/react.js":
					http.ServeFile(w, r, filepath.Join(app.dir, "react.development.js"))
				case "/react-dom.js":
					http.ServeFile(w, r, filepath.Join(app.dir, "react-dom.development.js"))
				default:
					w.Header().Set("Content-Type", "text/html; charset=utf-8")
					fmt.Fprint(w, strings.Replace(boardAppPage, "%APP%", app.script, 1))
				}
			}))
			t.Cleanup(backend.Close)
			ps := startWrapProxy(t, backend)
			allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
				append(cdp.DefaultExecAllocatorOptions[:],
					cdp.Flag("headless", true), cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true),
					cdp.WindowSize(1280, 800))...)
			t.Cleanup(allocCancel)
			ctx, cancel := cdp.NewContext(allocCtx)
			t.Cleanup(cancel)
			ctx, tcancel := context.WithTimeout(ctx, 4*time.Minute)
			t.Cleanup(tcancel)
			p := boardPage{t: t, ctx: ctx, base: "http://" + ps.ListenAddr, name: app.name}

			t.Run("new page", func(t *testing.T) { p.t = t; testBoardNewPage(p) })
			t.Run("component", func(t *testing.T) { p.t = t; testBoardComponent(p) })
			t.Run("small and dark", func(t *testing.T) { p.t = t; testBoardSmallAndDark(p) })
		})
	}
}

func testBoardNewPage(p boardPage) {
	t := p.t
	p.run(cdp.EmulateViewport(1280, 800))
	p.open("/dashboard")
	var before string
	p.js(`return d.getElementById('root').outerHTML;`, &before)

	p.fromTools("This page")
	p.wait(`B.where().state==='placed'`)
	w := p.where()
	var room float64
	p.js(`var m=d.querySelector('main'),c=w.getComputedStyle(m);return m.clientWidth-parseFloat(c.paddingLeft)-parseFloat(c.paddingRight);`, &room)
	assert.InDelta(t, room, w.Width, 1, "the canvas has the content area's width")
	assert.Equal(t, "tablet", w.Breakpoint, "and shows the layout of that width, not the window's")
	assert.Equal(t, "/dashboard", w.Target.Path)
	assert.False(t, w.Target.LayoutOnly)

	// Build with the real tools: open Blocks, click a tile, drag another in.
	p.click(`d.querySelector('[data-agnt-board]') && w.__devtoolGetMountRoot().querySelector('#__devtool-board-dock .agnt-shell-tools button')`)
	p.shot("new-page-blocks")
	p.click(`[].filter.call(ed().querySelectorAll('.pal button'),function(b){return b.textContent==='Heading'})[0]`)
	p.click(`[].filter.call(ed().querySelectorAll('.pal button'),function(b){return b.textContent==='Text input'})[0]`)
	var kids []string
	p.js(`return B.current().root.children.map(function(n){return n.stencil||n.kind});`, &kids)
	assert.Contains(t, kids, "heading")
	assert.Contains(t, kids, "input")

	// Reorder with the mouse: the input above the heading.
	var drag struct{ X1, Y1, X2, Y2 float64 }
	p.js(`var c=B.current().root.children,by=function(s){return c.filter(function(n){return n.stencil===s})[0].id},
	  q=function(id){return spot().shadowRoot.querySelector('[data-b="'+id+'"]').getBoundingClientRect()},a=q(by('input')),b=q(by('heading'));
	  return {x1:a.left+30,y1:a.top+6,x2:b.left+40,y2:b.top+3};`, &drag)
	p.run(cdp.MouseEvent(input.MousePressed, drag.X1, drag.Y1, cdp.ButtonLeft, cdp.ClickCount(1)))
	for i := 1; i <= 10; i++ {
		f := float64(i) / 10
		p.run(cdp.MouseEvent(input.MouseMoved, drag.X1+(drag.X2-drag.X1)*f, drag.Y1+(drag.Y2-drag.Y1)*f, cdp.ButtonLeft))
	}
	p.run(cdp.MouseEvent(input.MouseReleased, drag.X2, drag.Y2, cdp.ButtonLeft, cdp.ClickCount(1)), cdp.Sleep(100*time.Millisecond))
	p.js(`return B.current().root.children.map(function(n){return n.stencil||n.kind});`, &kids)
	if len(kids) >= 2 {
		idx := map[string]int{}
		for i, k := range kids {
			idx[k] = i
		}
		assert.Less(t, idx["input"], idx["heading"], "dragging reorders: %v", kids)
	}
	var clicks int
	p.js(`return w.clicks;`, &clicks)
	assert.Zero(t, clicks, "the app's click handler heard none of it")

	p.shot("new-page-blocks-open")
	p.click(`ed().querySelector('[aria-label="Close Blocks"]')`)

	// The app's CSS stays out of the board, and the app still shows around it.
	var look struct {
		Transform, Spacing string
		Header, Nav        bool
	}
	p.do(`B.insert(B.stencil('button',{text:'Pay'}))`)
	p.js(`var b=spot().shadowRoot.querySelector('.s-button')||spot().shadowRoot.querySelector('.agb-root button, .agb-stage button, .frame button');
	  var vis=function(s){var e=d.querySelector(s),r=e.getBoundingClientRect();return e.contains(d.elementFromPoint(r.left+r.width/2,r.top+20))};
	  var c=w.getComputedStyle(spot().shadowRoot.querySelector('.frame'));
	  return {transform:b?w.getComputedStyle(b).transform:'none',spacing:c.letterSpacing,header:vis('header'),nav:vis('nav')};`, &look)
	assert.Equal(t, "none", look.Transform, "the app's button rule does not reach the board")
	assert.Equal(t, "normal", look.Spacing)
	assert.True(t, look.Header && look.Nav, "header and nav are visible: %+v", look)
	p.shot("new-page-built")

	// Re-render, and a remount of the content area.
	p.do(`for(var i=0;i<25;i++)w.app.render()`)
	p.do(`w.app.remount()`)
	p.wait(`B.where().state==='placed' && d.querySelector('main').contains(d.getElementById('__devtool-board-spot'))`)
	p.do(`for(var i=0;i<5;i++)w.app.remount()`)
	p.wait(`B.where().state==='placed' && d.querySelector('main').contains(d.getElementById('__devtool-board-spot'))`)

	// Another route: the app's page is whole, the work waits.
	p.do(`w.app.go('/reports')`)
	p.wait(`B.where().state==='route'`)
	var shown bool
	p.js(`return d.querySelector('.stats').getBoundingClientRect().height>20 && !spot();`, &shown)
	assert.True(t, shown, "the other route is shown untouched")
	p.shot("new-page-other-route")
	p.do(`w.app.go('/dashboard')`)
	p.wait(`B.where().state==='placed'`)

	// Full screen and back keeps the work.
	var nodes, after int
	p.js(`return B.current().root.children.length;`, &nodes)
	p.do(`B.fullScreen()`)
	p.shot("full-screen")
	p.do(`B.onPage()`)
	p.wait(`B.where().onPage && B.where().state==='placed'`)

	// A dev-server reload.
	p.do(`w.location.reload()`)
	p.run(cdp.Sleep(300 * time.Millisecond))
	p.wait(`w.ready && B && B.isOpen() && B.where().state==='placed'`)
	p.js(`return B.current().root.children.length;`, &after)
	assert.Equal(t, nodes, after, "the board came back with its work")
	p.shot("new-page-after-reload")

	// Close: everything is back.
	p.do(`B.close()`)
	var now string
	p.js(`return d.getElementById('root').outerHTML;`, &now)
	assert.Equal(t, before, now)
	p.do(`w.app.render();w.app.go('/reports');w.app.render();w.sessionStorage.clear()`)
	p.noErrors()
}

func testBoardComponent(p boardPage) {
	t := p.t
	p.run(cdp.EmulateViewport(1280, 800))
	p.open("/reports")

	// Point at the second card's left edge: before it, in the row.
	p.fromTools("A component")
	p.wait(`d.getElementById('__devtool-board-picker')`)
	var at struct{ X, Y, W float64 }
	p.js(`var r=d.querySelectorAll('.card')[1].getBoundingClientRect();return {x:r.left+12,y:r.top+r.height/2,w:r.width};`, &at)
	p.run(cdp.MouseEvent(input.MouseMoved, at.X, at.Y), cdp.Sleep(100*time.Millisecond))
	p.shot("component-picking")
	p.run(cdp.MouseClickXY(at.X, at.Y))
	p.wait(`B.isOpen() && B.where().state==='placed'`)
	w := p.where()
	assert.Equal(t, "component", w.Target.Kind)
	assert.Equal(t, "before", w.Target.Relation)
	var beside bool
	var rowTop, cardTop float64
	p.js(`return spot().parentNode.className==='stats' && spot().nextElementSibling===d.querySelectorAll('.card')[1];`, &beside)
	assert.True(t, beside, "it stands before the card that was pointed at")
	p.js(`return spot().getBoundingClientRect().top;`, &rowTop)
	p.js(`return d.querySelector('.card').getBoundingClientRect().top;`, &cardTop)
	assert.InDelta(t, cardTop, rowTop, 1, "in the same row")
	var sizes []float64
	p.js(`return [spot().getBoundingClientRect().width,d.querySelectorAll('.card')[1].getBoundingClientRect().width];`, &sizes)
	assert.InDelta(t, sizes[1], sizes[0], 1, "it shares the row as the cards do")
	p.do(`B.insert(B.stencil('heading',{text:'Churn'}));B.insert(B.stencil('button',{text:'Open'}))`)
	p.shot("component-in-row")

	// React adds and removes siblings around it.
	p.do(`for(var i=0;i<24;i++)w.app.render()`)
	p.wait(`B.where().state==='placed'`)
	p.do(`w.app.remount()`)
	p.wait(`B.where().state==='placed' && d.querySelector('.stats').contains(d.getElementById('__devtool-board-spot'))`)

	// After the whole section, at its width.
	p.do(`B.onPage(w.__devtool_board_place.componentTarget(d.querySelector('.stats'),'after'))`)
	p.wait(`B.where().state==='placed'`)
	var sect float64
	p.js(`return d.querySelector('.stats').getBoundingClientRect().width;`, &sect)
	assert.InDelta(t, sect, p.where().Width, 1)
	p.shot("component-after-section")

	var req string
	p.js(`return B.buildRequest(B.current(),['.agnt/designs/x.json']);`, &req)
	assert.Contains(t, req, `a new component on the page at "/reports", directly after the element matching`)
	p.do(`B.close();w.app.render();w.app.render();w.sessionStorage.clear()`)
	var left int
	p.js(`return d.querySelectorAll('#__devtool-board-spot,#__devtool-board-page-style,[data-agnt-board-region]').length;`, &left)
	assert.Zero(t, left)
	p.noErrors()
}

// dockInReach checks that every control of the dock is inside the window and
// takes a click, with agnt's own floating button (in the shell, over the app)
// out of the way.
func (p boardPage) dockInReach(label string) {
	p.t.Helper()
	var out []string
	p.js(`var root=w.__devtoolGetMountRoot(),bad=[];[].forEach.call(root.querySelectorAll('#__devtool-board-dock button'),function(b){
	  if(!b.getClientRects().length)return;var r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=root.elementFromPoint(x,y);
	  if(r.left<0||r.right>w.innerWidth||r.bottom>w.innerHeight||!(h&&b.contains(h))||document.elementFromPoint(x,y)!==document.querySelector('iframe'))bad.push((b.getAttribute('aria-label')||b.textContent)+' '+JSON.stringify([r.left,r.right,r.bottom]))});return bad;`, &out)
	assert.Empty(p.t, out, "dock controls out of reach, %s", label)
}

func testBoardSmallAndDark(p boardPage) {
	t := p.t
	p.run(cdp.EmulateViewport(480, 760))
	p.open("/dashboard?dark")
	p.do(`B.newPageHere();B.insert(B.stencil('heading',{text:'Hello'}));B.insert(B.stencil('input',{text:'Email'}))`)
	p.wait(`B.where().state==='placed'`)
	assert.Equal(t, "base", p.where().Breakpoint)
	var canvas struct{ Canvas, Text string }
	p.js(`var t=B.current().tokens;return {canvas:t['color.canvas'],text:t['color.text']};`, &canvas)
	assert.Equal(t, "#0f172a", canvas.Canvas, "the board starts in the page's colours")
	assert.Equal(t, "#e2e8f0", canvas.Text)
	p.shot("small-dark-wireframe")
	p.do(`B.setFidelity('hifi')`)
	p.shot("small-dark-hifi")

	p.dockInReach("plain text")
	// Text is wider in other fonts. Resizing text in the browser also sends a
	// resize event.
	for _, text := range []struct{ name, spacing string }{{"wide", "0.1em"}, {"widest", "0.35em"}} {
		p.do(`var r=w.__devtoolGetMountRoot(),s=r.querySelector('[data-wide]')||r.appendChild(d.createElement('style'));s.dataset.wide='';
		  s.textContent='*{letter-spacing:` + text.spacing + ` !important}';w.dispatchEvent(new w.Event('resize'))`)
		p.dockInReach(text.name + " text")
		p.shot("small-dark-dock-" + text.name)
	}
	p.do(`w.__devtoolGetMountRoot().querySelector('[data-wide]').remove();w.dispatchEvent(new w.Event('resize'))`)
	p.click(`w.__devtoolGetMountRoot().querySelector('#__devtool-board-dock .agnt-shell-tools button')`)
	p.shot("small-dark-blocks")
	p.do(`B.close();w.sessionStorage.clear()`)

	p.run(cdp.EmulateViewport(1280, 800))
	p.open("/reports?dark")
	p.do(`B.newPageHere();B.setFidelity('hifi');B.insert(B.stencil('heading',{text:'Hello'}));B.insert(B.stencil('table',{}))`)
	p.wait(`B.where().state==='placed'`)
	assert.True(t, p.where().Target.LayoutOnly, "/reports has content, so the new page only borrows its layout")
	p.shot("dark-hifi-in-layout")
	p.do(`B.close();w.sessionStorage.clear()`)
	p.noErrors()
}
