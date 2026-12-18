//go:build chromee2e

package proxy

import (
	"testing"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_InspectLayoutMove(t *testing.T) {
	for _, name := range []string{"flex", "block", "react"} {
		t.Run(name, func(t *testing.T) {
			display, script := name, ""
			if name == "react" {
				display = "block"
				script = `<script>document.querySelectorAll('main,main div').forEach(function(n){n.__reactFiber$x={};});</script>`
			}
			page := `<!doctype html><html><head><style>
body{margin:100px} main{display:` + display + `;width:320px}
main div{height:90px;width:140px;background:#eee}
</style></head><body><main id="list"><div id="alpha">A</div><div id="beta">B</div></main>` + script + `</body></html>`
			ctx := startInspectFixture(t, 1280, 900, page, "beta")
			require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.page('alpha'))`, nil)))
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
			require.True(t, state.Moved)
			switch name {
			case "react":
				require.Equal(t, "copy", state.Preview)
				require.True(t, state.Hidden)
				require.True(t, state.CopyAfter)
				require.True(t, state.OriginalsInPlace)
			case "flex":
				require.Equal(t, "alpha", state.First)
				require.Equal(t, "order", state.Preview)
			default:
				require.Equal(t, "beta", state.First)
				require.Equal(t, "dom", state.Preview)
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
