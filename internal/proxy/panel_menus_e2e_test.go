//go:build chromee2e

package proxy

// Real-browser hit tests for the panel's dropdowns and the design board's
// styles. jsdom has no layout: a test that calls button.click() passes while
// the button is clipped out of reach, which is how the Tools menu shipped with
// Design, Design board and Inspect cut off by the message card.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// menuHitJS finds a panel dropdown's button and entries and reports what a
// user's click at each entry's centre would land on.
const menuHitJS = `
window.__m = {
  root: function () { return document.getElementById('__devtool-root').shadowRoot; },
  content: function () { return document.querySelector('iframe').contentWindow; },
  button: function (wrap) {
    var r = __m.root().querySelector(wrap + ' > button').getBoundingClientRect();
    return {x: r.left + r.width / 2, y: r.top + r.height / 2};
  },
  entries: function (wrap) {
    var menu = __m.root().querySelector(wrap + ' > .__devtool-hmenu-pop');
    return [].filter.call(menu.querySelectorAll('button'), function (b) {
      return b.getClientRects().length && !b.closest('#__devtool-audit-menu');
    }).map(function (b) {
      var r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      var hit = __m.root().elementFromPoint(x, y);
      return {label: b.textContent.replace('\u25cf', '').trim(), // a tab may carry an activity dot
         x: x, y: y, hit: !!(hit && b.contains(hit)),
        inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth};
    });
  }
};`

type menuEntry struct {
	Label  string  `json:"label"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Hit    bool    `json:"hit"`
	Inside bool    `json:"inside"`
}

const menuPageReady = `(function(){
		  var f=document.querySelector('iframe'), w=f&&f.contentWindow, host=document.getElementById('__devtool-root');
		  return !!(w && w.__devtool_board && w.document.getElementById('target') && host && host.shadowRoot &&
		    window.__devtool_indicator && window.__devtool_indicator.state.panel);
		})()`

func startMenuPage(t *testing.T) context.Context {
	t.Helper()
	skipIfNoBrowser(t)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, toolbarPage)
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
	ctx, tcancel := context.WithTimeout(ctx, 90*time.Second)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(menuPageReady, nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(menuHitJS, &ignored)))
	return ctx
}

func TestE2E_PanelMenus_EveryEntryCanBeClicked(t *testing.T) {
	ctx := startMenuPage(t)
	var ignored any
	openMenu := func(t *testing.T, wrap string) []menuEntry {
		t.Helper()
		// Closed first, so the menu opens from the panel's fresh state.
		require.NoError(t, cdp.Run(ctx,
			cdp.Evaluate(`window.__devtool_indicator.togglePanel(false)`, &ignored), cdp.Sleep(350*time.Millisecond),
			cdp.Evaluate(`window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose')`, &ignored),
			cdp.Sleep(400*time.Millisecond)))
		var b struct{ X, Y float64 }
		evalJSON(ctx, t, `return __m.button('`+wrap+`');`, &b)
		require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(b.X, b.Y), cdp.Sleep(100*time.Millisecond)))
		var entries []menuEntry
		evalJSON(ctx, t, `return __m.entries('`+wrap+`');`, &entries)
		return entries
	}

	for _, vp := range []struct {
		w, h int64
		zoom string // CSS zoom on the shell's <html>; a page (or a recorder) may set one
	}{{1280, 800, ""}, {1280, 653, ""}, {853, 480, ""}, {1920, 980, "1.5"}} {
		require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(vp.w, vp.h),
			cdp.Evaluate(`document.documentElement.style.zoom = '`+vp.zoom+`'`, &ignored)))
		for _, menu := range []struct {
			name, wrap string
			want       []string
		}{
			{"Tools", ".__devtool-tools", []string{"Design", "Design board", "Design on this page", "Inspect", "Responsive", "Design library", "Audit", "Refresh"}},
			{"More", ".__devtool-tab-more", []string{"Overview", "Perf", "Interact", "History", "Chaos"}},
			{"Panel position", ".__devtool-hmenu:has(> .__devtool-layout-btn)", nil},
		} {
			t.Run(fmt.Sprintf("%s at %dx%d zoom %q", menu.name, vp.w, vp.h, vp.zoom), func(t *testing.T) {
				entries := openMenu(t, menu.wrap)
				require.NotEmpty(t, entries, "the menu opened")
				var labels []string
				for _, e := range entries {
					labels = append(labels, e.Label)
					assert.True(t, e.Inside, "%q is inside the window: %+v", e.Label, e)
					assert.True(t, e.Hit, "a click on %q reaches it: %+v", e.Label, e)
				}
				for _, w := range menu.want {
					assert.Contains(t, labels, w)
				}
			})
		}
	}

	t.Run("a real click on Design board opens the editor", func(t *testing.T) {
		require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1280, 653)))
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`document.documentElement.style.zoom = ''`, &ignored)))
		var at *menuEntry
		for _, e := range openMenu(t, ".__devtool-tools") {
			if e.Label == "Design board" {
				at = &e
				break
			}
		}
		require.NotNil(t, at, "Design board is in the menu")
		var open bool
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__m.content().__devtool_board.isOpen()`, &open)))
		require.False(t, open, "premise: the board is closed before the click")
		require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(at.X, at.Y),
			cdp.Poll(`__m.content().__devtool_board.isOpen()`, nil, cdp.WithPollingTimeout(5*time.Second))))
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__m.content().__devtool_board.close()`, &ignored)))
	})
}

// A style set on a node is drawn, in both looks, on every kind of element the
// theme also styles.
func TestE2E_BoardStyles_OnANodeBeatTheTheme(t *testing.T) {
	ctx := startMenuPage(t)
	for _, look := range []string{"wireframe", "hifi"} {
		t.Run(look, func(t *testing.T) {
			var got map[string]struct {
				Background string `json:"background"`
				Radius     string `json:"radius"`
				Padding    string `json:"padding"`
			}
			evalJSON(ctx, t, `var w = __m.content(), B = w.__devtool_board, d = w.document, out = {};
			  var style = {backgroundColor: '#010203', borderRadius: '23px', padding: '7px'};
			  var doc = B.create({fidelity: '`+look+`'});
			  var nodes = {box: B.container('box', {style: style}), primary: B.stencil('button', {variant: 'primary', style: style}),
			    card: B.stencil('card', {style: style}), badge: B.stencil('badge', {style: style})};
			  Object.keys(nodes).forEach(function (k) { doc.root.children.push(nodes[k]); });
			  var r = B.render(doc, 'media');
			  d.head.appendChild(r.style); d.body.appendChild(r.root);
			  Object.keys(nodes).forEach(function (k) {
			    var cs = w.getComputedStyle(r.root.querySelector('[data-b="' + nodes[k].id + '"]'));
			    out[k] = {background: cs.backgroundColor, radius: cs.borderTopLeftRadius, padding: cs.paddingTop};
			  });
			  r.root.remove(); r.style.remove();
			  return out;`, &got)
			require.Len(t, got, 4)
			for name, cs := range got {
				assert.Equal(t, "rgb(1, 2, 3)", cs.Background, "%s background", name)
				assert.Equal(t, "23px", cs.Radius, "%s radius", name)
				assert.Equal(t, "7px", cs.Padding, "%s padding", name)
			}
		})
	}
}

// The Audit menu opens from the Tools menu; both must stay on screen and take
// a real click when the page is zoomed.
func TestE2E_PanelMenus_AuditMenuUnderZoom(t *testing.T) {
	ctx := startMenuPage(t)
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1920, 980),
		cdp.Evaluate(`document.documentElement.style.zoom = '1.5'; window.__devtool_indicator.togglePanel(true); window.__devtool_indicator.switchTab('compose')`, &ignored),
		cdp.Sleep(400*time.Millisecond)))
	var b struct{ X, Y float64 }
	evalJSON(ctx, t, `return __m.button('.__devtool-tools');`, &b)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(b.X, b.Y), cdp.Sleep(150*time.Millisecond)))
	var audit struct {
		X, Y   float64
		Hit    bool `json:"hit"`
		Inside bool `json:"inside"`
	}
	evalJSON(ctx, t, `var a = __m.root().getElementById('__devtool-audit-btn'), r = a.getBoundingClientRect();
	  var x = r.left + r.width / 2, y = r.top + r.height / 2, hit = __m.root().elementFromPoint(x, y);
	  return {X: x, Y: y, hit: !!(hit && a.contains(hit)), inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth};`, &audit)
	require.True(t, audit.Inside && audit.Hit, "Audit in the Tools menu: %+v", audit)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(audit.X, audit.Y), cdp.Sleep(200*time.Millisecond)))
	var menu struct {
		Open   bool `json:"open"`
		Inside bool `json:"inside"`
		Hit    bool `json:"hit"`
	}
	evalJSON(ctx, t, `var m = __m.root().getElementById('__devtool-audit-menu'), r = m.getBoundingClientRect();
	  var item = m.querySelector('button, [role=menuitem]'), ir = item.getBoundingClientRect();
	  var hit = __m.root().elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2);
	  return {open: r.width > 0 && r.height > 0, hit: !!(hit && item.contains(hit)),
	    inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1};`, &menu)
	require.True(t, menu.Open && menu.Inside && menu.Hit, "the Audit menu: %+v", menu)
}

// A long conversation gives way to the message box and its bar. Inspect and
// Send stay in the window however short it is, in every panel position.
func TestE2E_Panel_InspectStaysReachableUnderLongHistory(t *testing.T) {
	ctx := startMenuPage(t)
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`sessionStorage.setItem('__devtool_thread', JSON.stringify(Array.from({length: 30}, function (_, i) {
		  return {id: 'm' + i, role: i % 2 ? 'agent' : 'user', status: 'logged', text: 'Message ' + i + ' about the invoice totals', ts: Date.now()};
		})))`, nil),
		cdp.Reload(), cdp.Poll(menuPageReady, nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(menuHitJS, nil)))
	await := func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }
	for _, h := range []int64{800, 480, 360, 300} {
		require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1280, h)))
		for _, mode := range []string{"pop", "left", "float"} {
			for _, draft := range []string{"", "A long draft. "} {
				t.Run(fmt.Sprintf("%s at %d, draft %q", mode, h, draft), func(t *testing.T) {
					var got struct {
						Rows           int
						Inspect, Send  menuEntry
						Thread, Window float64
					}
					require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(async()=>{
 const ind=window.__devtool_indicator, root=__m.root();
 ind.togglePanel(true); ind.switchTab('compose');
 ind.setPanelLayout('`+mode+`');
 const box=root.querySelector('#__devtool-message');
 box.value='`+draft+`'.repeat(60); box.dispatchEvent(new Event('input'));
 await Promise.all(root.getAnimations().map(a=>a.finished.catch(()=>{})));
 await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
 const at=s=>{ const b=root.querySelector(s), r=b.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
  const hit=root.elementFromPoint(x,y);
  return {label:b.textContent.trim(), x, y, hit:!!(hit && b.contains(hit)), inside:r.top>=0 && r.bottom<=innerHeight}; };
 return {rows:root.querySelectorAll('.__devtool-thread-msg').length, inspect:at('.__devtool-inspect-btn'), send:at('.__devtool-send'),
  thread:root.querySelector('.__devtool-thread').getBoundingClientRect().height, window:innerHeight};
})()`, &got, await)))
					assert.Equal(t, 30, got.Rows)
					for _, b := range []menuEntry{got.Inspect, got.Send} {
						assert.True(t, b.Inside && b.Hit, "%s takes a click: %+v", b.Label, b)
					}
					if h >= 480 && draft == "" {
						assert.Greater(t, got.Thread, 100.0, "the conversation still shows")
					}
				})
			}
		}
	}
}
