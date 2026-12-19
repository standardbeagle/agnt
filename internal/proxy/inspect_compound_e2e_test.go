//go:build chromee2e

package proxy

import (
	"testing"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_CompoundPreview(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 900, `<!doctype html><style>
#card:hover { padding:13px }
#card:focus-visible { margin:17px }
@media (min-width:1px) {
  #card:focus-visible:hover::before {content:"ok";color:red}
  #card:hover::before {color:blue}
}
</style><div tabindex="0" id="card">Card</div>`, "card")
	var values []string
	evalJSON(ctx, t, `var w=__i.cw(), se=w.__devtool_style_editor, el=__i.page('card');
	  se.open(el);
	  var label='@media (min-width: 1px) · :hover:focus-visible::before';
	  se.setScope(label);
	  var result=[w.getComputedStyle(el).paddingLeft,w.getComputedStyle(el).marginLeft,
	    w.getComputedStyle(el,'::before').color, se.authoredSource(el,'color','',label).selector];
	  se.editProperty('color','green');
	  result.push(w.getComputedStyle(el,'::before').color);
	  se.setScope(':hover::before::after');
	  result.push(se.editScopeLabel());
	  se.setScope('base');
	  result.push(w.getComputedStyle(el,'::before').content);
	  return result;`, &values)
	require.Equal(t, []string{"13px", "17px", "rgb(255, 0, 0)", "#card:focus-visible:hover::before", "rgb(0, 128, 0)", "@media (min-width: 1px) · :hover:focus-visible::before", "none"}, values)
}

func TestE2E_Inspect_ResizeUnits(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 900, `<!doctype html><style>
html {font-size:20px} main {width:400px;margin:60px} div {height:70px}
</style><main><div id="a" style="width:10rem">A</div><div id="b" style="font-size:10px;width:20em">B</div>
<div id="c" style="width:50%">C</div><div id="d" style="width:calc(100% - 10px)">D</div></main>`, "a")
	var values []string
	evalJSON(ctx, t, `var w=__i.cw(), se=w.__devtool_style_editor, els=['a','b','c','d'].map(__i.page);
	  se.open(els[0]); se.setSelection(els);
	  var handle=__i.handle('e');
	  function pointer(node,type,x) {
	    node.dispatchEvent(new w.PointerEvent(type,{bubbles:true,composed:true,clientX:x,clientY:90}));
	  }
	  pointer(handle,'pointerdown',260);
	  pointer(w.document,'pointermove',300);
	  pointer(w.document,'pointerup',300);
	  return els.map(function(el){var ch=se.getChanges(el);return ch.length?ch[0].current:'excluded';});`, &values)
	require.Equal(t, []string{"12rem", "24em", "60%", "excluded"}, values)
}

func TestE2E_Inspect_MappingFrames(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 900, `<!doctype html><style>
:root {--tw-x:0} @layer utilities {.p-4{padding:16px}.p-6{padding:24px}}
</style><div class="p-4" id="a" style="transition-property:padding">Card</div>`, "a")
	var result string
	require.NoError(t, cdp.Run(ctx, cdp.Poll(`(function(){
	  var w=__i.cw(), se=w.__devtool_style_editor, el=__i.page('a');
	  if (w.mappingTest) return w.mappingTest.result;
	  var test=w.mappingTest={frames:0};
	  el.innerHTML='<span></span>'.repeat(220);
	  se.open(el);
	  se._loadExtension('source').then(function(){
	    se.editProperty('padding','24px');
	    var saved=el.getAttribute('style');
	    function check(){
	      if(test.result) return;
	      test.frames++;
	      if(el.className!=='p-4'||el.getAttribute('style')!==saved) test.result='preview leaked';
	      else w.requestAnimationFrame(check);
	    }
	    w.requestAnimationFrame(check);
	    var done=se.attachStyleEdits();
	    if(!/Mapping 0 of 1/.test(__i.panel().querySelector('#__devtool-style-attach-btn').textContent)) test.result='progress missing';
	    Promise.resolve(done).then(function(){
	      var ch=window.__devtool_indicator.state.attachments.slice(-1)[0].data.changes[0];
	      test.result=test.result||(test.frames>1 ? ch.sourceMap.to||ch.sourceMap.reason : 'no yield');
	    });
	  });
	  return false;
	})()`, &result)))
	require.Equal(t, "p-6", result)
}
