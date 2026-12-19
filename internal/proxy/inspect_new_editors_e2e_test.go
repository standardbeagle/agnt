//go:build chromee2e

package proxy

import (
	"context"
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
	"github.com/stretchr/testify/require"
)

func newEditorFixture(t *testing.T) (context.Context, func(string), func(string)) {
	t.Helper()
	ctx := startInspectFixture(t, 1440, 900, `<!doctype html><body style="padding:80px">
 <div id="grid" style="display:grid;width:400px;grid-template-columns:repeat(auto-fill, minmax(100px, 1fr))"><div>1</div></div>
 <p id="copy" style="margin:80px;width:200px;font:700 20px sans-serif;background-color:white;color:oklch(0 0 0)">Before</p>
 <p id="dest">Destination</p></body>`, "copy")
	run := func(js string) {
		t.Helper()
		var ok bool
		evalJSON(ctx, t, `var w=__i.cw(), se=w.__devtool_style_editor, el=__i.page('copy'), grid=__i.page('grid'),
    dest=__i.page('dest'), find=function(s){return __i.croot().querySelector(s)};`+js, &ok)
		require.True(t, ok, js)
	}
	wait := func(js string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Poll(js, nil, cdp.WithPollingTimeout(10*time.Second))))
	}
	return ctx, run, wait
}

func TestE2E_Inspect_AutoRepeat(t *testing.T) {
	_, run, wait := newEditorFixture(t)
	run(`se.open(grid); find('[data-property-control=grid-template-columns] [data-grid-button]').click(); return true;`)
	wait(`!!__i.croot().querySelector('[data-auto-repeat]')`)
	run(`return find('[data-grid-overlay-notice]').textContent.includes('auto-fill · 4 tracks at this width')`)
	run(`var input=find('[data-grid-track-min-value]'); input.value='125'; input.dispatchEvent(new w.Event('input'));
    if (se.getChanges().length || !grid.style.gridTemplateColumns.includes('125px')) return false;
    input.dispatchEvent(new w.Event('change'));
    return se.getChanges()[0].current==='repeat(auto-fill, minmax(125px, 1fr))' &&
      find('[data-grid-overlay-notice]').textContent.includes('3 tracks');`)
	run(`se.undo(); return grid.style.gridTemplateColumns==='repeat(auto-fill, minmax(100px, 1fr))';`)
}

func TestE2E_Inspect_ColourModels(t *testing.T) {
	_, run, wait := newEditorFixture(t)
	run(`se.open(el); find('[data-property-control=color] [data-colour-models]').click(); return true;`)
	wait(`!!__i.croot().querySelector('[data-contrast]')`)
	run(`if (!find('[data-contrast]').textContent.includes('21.00:1')) return false;
   var input=find('input[type=range][aria-label="OKLCH L"]'); input.value='0.5'; input.dispatchEvent(new w.Event('input'));
   return se.getChanges()[0].current.indexOf('oklch(')===0;`)
	run(`el.style.backgroundImage='linear-gradient(red,blue)';
    var input=find('input[type=range][aria-label="OKLCH C"]'); input.value='0.45'; input.dispatchEvent(new w.Event('input'));
    return find('[data-contrast]').textContent==='unknown background' && find('[data-colour-editor]').textContent.includes('Outside sRGB');`)
}

func TestE2E_Inspect_StyleClipboard(t *testing.T) {
	ctx, run, wait := newEditorFixture(t)
	run(`se.open(el); se.editProperty('opacity','0.6'); se.editProperty('padding','10px');
   w.dispatchEvent(new w.KeyboardEvent('keydown',{ctrlKey:true,altKey:true,code:'KeyC'})); return true;`)
	wait(`!!__i.cw().document.querySelector('[data-devtool-style-editor-ext=clipboard]')`)
	// The keyboard action waits for registration. Join that same promise.
	var ready bool
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.cw().__devtool_style_editor._loadExtension("clipboard").then(function(){return true})`, &ready, cdp.EvalAsValue, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) })))
	require.True(t, ready)
	run(`se.setSelection([dest]); find('[data-style-overflow]').click(); find('[data-style-clipboard=Paste]').click(); return true;`)
	wait(`__i.page('dest').style.opacity==='0.6'`)
	run(`if (dest.style.padding!=='10px') return false; se.undo(); if(dest.style.padding || dest.style.opacity) return false;
    se.redo(); return dest.style.padding==='10px' && dest.style.opacity==='0.6';`)
}

func TestE2E_Inspect_EditText(t *testing.T) {
	ctx, run, wait := newEditorFixture(t)
	run(`se.open(el); return true;`)
	var pt hitPoint
	evalJSON(ctx, t, `return __i.at(__i.page('copy'));`, &pt)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(pt.X, pt.Y), cdp.MouseClickXY(pt.X, pt.Y, cdp.ClickCount(2))))
	wait(`!!__i.croot().querySelector('[data-text-editor]')`)
	require.NoError(t, cdp.Run(ctx, cdp.KeyEvent("After"), cdp.KeyEvent(kb.Enter)))
	run(`if (el.textContent!=='After'||se.getChanges()[0].kind!=='text') return false;
   se.undo(); if (el.textContent!=='Before') return false;
   se.redo(); return el.textContent==='After' && se.attachChanges().changes[0].original==='Before';`)
}
