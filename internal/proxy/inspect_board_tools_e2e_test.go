//go:build chromee2e

package proxy

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func checkBoardToolLayout(t *testing.T, ctx context.Context) {
	t.Helper()
	var problem string
	evalJSON(ctx, t, `
	  const w = __i.cw(), root = w.document.querySelector('[data-agnt-board]').shadowRoot;
	  const tools = root.querySelector('[data-board-tools]'), editor = tools.querySelector('[data-board-editor]');
	  const visible = el => el && el.offsetWidth && el.offsetHeight && w.getComputedStyle(el).visibility === 'visible';
	  const titles = [...tools.querySelectorAll(':scope > summary,[data-board-title],[data-ui-kit=header] > span')].filter(visible);
	  const active = tools.querySelector('[data-board-tool][aria-pressed=true]');
	  if (titles.length !== 1 || titles[0].textContent !== active.textContent ||
	      !visible(editor.querySelector('[data-board-back]')) || visible(editor.querySelector('[data-popover-close]')))
	    return 'Expected Back and one title for '+active.textContent+', saw '+titles.map(t=>t.textContent);
	  const css = editor.querySelector('[data-board-css]');
	  if (active.dataset.boardTool !== 'keyframes' && (!css || css.nextElementSibling)) return 'Expected CSS after visual controls';
	  const buttons = [...editor.querySelectorAll('button')].filter(visible);
	  for (const [i,button] of buttons.entries()) {
	    const a = button.getBoundingClientRect();
	    for (const other of buttons.slice(i+1)) {
	      if (other.parentElement !== button.parentElement) continue;
	      const b = other.getBoundingClientRect();
	      const gap = Math.max(a.left-b.right,b.left-a.right,a.top-b.bottom,b.top-a.bottom);
	      if (gap < 3.99) return 'Button gap '+gap+'px between '+(button.title || button.textContent)+' and '+(other.title || other.textContent);
	    }
	  }
	  // The native input is transparent over its painted rail. Check its layout box.
	  const ranges = [...editor.querySelectorAll('input[type=range]')].filter(visible);
	  if (editor.querySelector('[data-gradient-stop-bar]') && !ranges.length) return 'Missing stop slider';
	  for (const range of ranges) {
	    const wrap = range.closest('[data-ui-kit=slider-field]');
	    const name = range.getAttribute('aria-label');
	    if (range.offsetWidth < 80) return 'Collapsed slider: ' + name;
	    const label = wrap?.querySelector('[data-ui-kit=caption]') ||
	      (wrap?.previousElementSibling?.matches('[data-ui-kit=caption]') && wrap.previousElementSibling);
	    if (!name || !visible(label) || !label.textContent.trim() || !name.toLowerCase().includes(label.textContent.trim().toLowerCase()))
	      return 'Range has no visible label for '+name;
	  }
	  return '';
	`, &problem)
	require.Empty(t, problem)
}

func TestE2E_RedesignBoardPickers(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html>
<style id="page-styles">:root{--ink:#0f172a;--purple:#6d28d9;--brand:var(--purple)}
article{width:320px;margin:120px auto;padding:24px;background:white;color:var(--ink);font-family:serif}
strong{--brand:#b45309}</style>
<main><article id="card">Board <strong>sample</strong></article></main>`, "card")
	s := inspectScenario{t, ctx}
	s.check(`window.board=cw.__devtool_board;
	  window.props=()=>cw.document.querySelector('[data-agnt-board]')?.shadowRoot;
	  window.field=selector=>props()?.querySelector(selector);
	  window.live=()=>[el('card').getAttribute('style'), cw.getComputedStyle(el('card')).color,
	    cw.getComputedStyle(el('card')).fontFamily,cw.getComputedStyle(el('card')).boxShadow,
	    Array.from(el('page-styles').sheet.cssRules,r=>r.cssText).join('')].join('|');
	  window.original=live();
	  se.open(el('card'));
	  __i.panel().querySelector('#__devtool-style-redesign-btn').click();
	  return true;`)
	s.wait(`return board.where()?.onPage && board.current().root.id;`)
	s.check(`board.fullScreen();board.select(board.current().root.id);return true;`)
	s.wait(`return !!field('[data-token-for=color] option[value="var(--brand)"]');`)
	s.check(`const select=field('[data-token-for=color]');
	  select.value='var(--brand)';
	  select.dispatchEvent(new cw.Event('change'));
	  return true;`)
	s.wait(`return field('[aria-label=color]')?.value==='var(--brand)' &&
	  cw.getComputedStyle(field('article[data-b]')).color==='rgb(109, 40, 217)';`)
	shot := func(name string) {
		t.Helper()
		s.wait(`const body=field('[data-board-editor-body] [data-ui-kit=body]');
		  if (!body || !body.offsetHeight || !body.offsetWidth) return false;
		  const r=body.getBoundingClientRect(), p=field('.insp').getBoundingClientRect();
		  return r.left>=p.left && r.right<=p.right && r.top>=p.top && r.bottom<=Math.min(p.bottom,cw.innerHeight);`)
		s.check(`return live()===original && !se.getChanges().length && !se.getRuleEdits().length;`)
		if dir := os.Getenv("AGNT_INSPECT_SHOTS"); dir != "" {
			require.NoError(t, os.MkdirAll(dir, 0o755))
			var buf []byte
			require.NoError(t, cdp.Run(ctx, cdp.CaptureScreenshot(&buf)))
			require.NoError(t, os.WriteFile(filepath.Join(dir, "redesign-"+name+".png"), buf, 0o644))
		}
	}
	s.check(`field('[data-board-tool=color]').click();return true;`)
	s.wait(`return !!field('[data-contrast]')?.textContent.includes(':1');`)
	shot("mix")
	s.check(`field('[data-board-back]').click();
	  const button=field('[data-font-button]');
	  button.closest('details').open=true;button.click();return true;`)
	s.wait(`return !!field('[data-font-option=monospace]');`)
	s.check(`field('[data-font-option=monospace]').click();return true;`)
	s.wait(`return !!field('[data-font-picker]') &&
	  cw.getComputedStyle(field('article[data-b]')).fontFamily.startsWith('monospace');`)
	shot("font")
	s.check(`field('[data-board-back]').click();
	  const button=field('[data-board-tool=box-shadow]');
	  button.closest('details').open=true;button.click();return true;`)
	s.wait(`return !!field('[data-shadow-add]');`)
	s.check(`field('[data-shadow-add]').click();return true;`)
	s.wait(`const css=cw.getComputedStyle(field('article[data-b]'));
	  return !!field('[data-shadow-field=blur]') && css.color==='rgb(109, 40, 217)' &&
	    css.fontFamily.startsWith('monospace') && css.boxShadow.includes('0px 2px 4px');`)
	shot("shadow")
	s.check(`board.select(field('article strong').dataset.b);return true;`)
	s.wait(`return !!field('[data-token-for=color] option[value="var(--brand)"]');`)
	s.check(`const select=field('[data-token-for=color]');
	  select.value='var(--brand)';
	  select.dispatchEvent(new cw.Event('change'));
	  return true;`)
	s.wait(`return cw.getComputedStyle(field('article strong')).color==='rgb(180, 83, 9)' &&
	  cw.getComputedStyle(field('article')).color==='rgb(109, 40, 217)';`)
	s.check(`return live()===original && !se.getChanges().length;`)
}

func TestE2E_RedesignBoardTools(t *testing.T) {
	for _, tc := range []struct {
		tool string
		zoom bool
	}{
		{"grid-column", false}, {"clip-path", false}, {"transform", false}, {"keyframes", false},
		{"grid-column", true}, {"clip-path", true}, {"transform", true},
	} {
		tool, name := tc.tool, tc.tool
		if tc.zoom {
			name += "/zoom"
		}
		t.Run(name, func(t *testing.T) {
			ctx := startInspectFixture(t, 1440, 900, `<!doctype html>
<style>article{display:grid;width:300px;grid-template-columns:100px 200px;grid-template-rows:100px 100px;margin:180px auto}
article div{grid-column:1 / 2;grid-row:1 / 2;clip-path:circle(40% at 50% 50%);background:orange}</style>
<main><article id="card"><div>First</div></article></main>`, "card")
			s := inspectScenario{t, ctx}
			s.check(`se.open(el('card'));
			  __i.panel().querySelector('#__devtool-style-redesign-btn').click();
			  window.board=cw.__devtool_board;
			  window.canvas=()=>!board.where()?.onPage ? props() : cw.document.getElementById('__devtool-board-spot')?.shadowRoot;
			  window.props=()=>cw.document.querySelector('[data-agnt-board]')?.shadowRoot;
			  return true;`)
			s.wait(`return !!canvas()?.querySelector('article div');`)
			s.check(`board.select(board.current().root.children[0].id);
			  const layers=props().querySelector('[aria-label=Layers]');
			  return layers.previousElementSibling.textContent==='Layers' && layers.children[1].textContent==='div · First';`)
			s.wait(`return !!props().querySelector('[data-board-tools]');`)
			s.check(`props().querySelector('[data-board-tools]').open=true;return true;`)
			s.wait(`return !!props().querySelector('[data-board-tool="` + tool + `"]');`)
			s.check(`var button=props().querySelector('[data-board-tool="` + tool + `"]');
			  var more=props().querySelector('[data-board-tools] details');
			  if (more.contains(button)) more.open=true;
			  if (!button.offsetWidth) return false;
			  button.click();return true;`)
			if tool == "keyframes" {
				s.wait(`return !!props().querySelector('[aria-label="Animation name"]');`)
				checkBoardToolLayout(t, ctx)
				s.check(`var p=props();p.querySelector('[aria-label="Animation name"]').value='appear';
				  p.querySelector('[aria-label="Value"]').value='0.25';
				  Array.from(p.querySelectorAll('button')).find(b=>b.textContent==='Apply keyframes').click();
				  return true;`)
				s.wait(`var item=canvas().querySelector('article div');
				  return cw.getComputedStyle(item).animationName==='agb-s2-appear' &&
				    item.getAnimations().some(a=>a.effect.getKeyframes()[0].opacity==='0.25');`)
			} else {
				handle, dx := "[data-grid-place-handle=right]", 195.0
				if tool == "clip-path" {
					handle, dx = "[data-clip-handle=Centre]", 10
				}
				if tool == "transform" {
					handle = "[data-rotation-gizmo]"
				}
				s.check(`return board.where().onPage;`)
				if tc.zoom {
					s.check(`board.fullScreen();
					  return props().querySelector('.frame-label').textContent.startsWith('Preview · Base · 300px') &&
					    props().querySelector('.frame').style.width==='300px';`)
					s.wait(`return !!canvas().querySelector('` + handle + `');`)
					s.check(`board.setZoom(1);
					  props().querySelector('[aria-label="Zoom in"]').click(); return board.zoom()===1.25;`)
					s.wait(`return !!canvas().querySelector('` + handle + `');`)
					s.check(`const stage=props().querySelector('.stage');
					  stage.style.maxHeight='120px';
					  stage.scrollTop=20;
					  return stage.scrollTop>0;`)
					dx *= 1.25 // One zoom step above 100%.
				}
				s.wait(`return !!canvas().querySelector('` + handle + `');`)
				checkBoardToolLayout(t, ctx)
				s.check(`window.checkHandles=selector=>{
				  const frame=canvas().querySelector('.frame').getBoundingClientRect();
				  const item=canvas().querySelector('article div').getBoundingClientRect();
				  const panel=props().querySelector('.insp').getBoundingClientRect();
				  const marks=canvas().querySelectorAll(selector);
				  return marks.length && Array.from(marks).every(mark=>{
				    const m=mark.getBoundingClientRect();
				    const hits=r=>m.left<r.right && m.right>r.left && m.top<r.bottom && m.bottom>r.top;
				    return hits(item) && !hits(panel) && m.left>=frame.left-1 && m.top>=frame.top-1 &&
				      m.right<=frame.right+1 && m.bottom<=frame.bottom+1;
				  });
				};
				return checkHandles('[data-grid-place-overlay],[data-grid-place-handle],[data-clip-handle],[data-rotation-gizmo]');`)
				if tool == "grid-column" {
					s.check(`const grid=canvas().querySelector('article').getBoundingClientRect();
					  const frame=canvas().querySelector('.frame').getBoundingClientRect();
					  const tags=[...canvas().querySelectorAll('[data-grid-place-line]')].filter(n=>n.offsetWidth);
					  const ends=tags.filter(n=>n.textContent==='3');
					  if (ends.length!==1 || ends[0].dataset.gridPlaceLine!=='grid-column') return false;
					  const boxes=tags.map(n=>n.getBoundingClientRect());
					  const grips=[...canvas().querySelectorAll('[data-grid-place-handle]:not([data-grid-place-handle=body])')].map(n=>n.getBoundingClientRect());
					  return new Set(tags.map(n=>n.dataset.gridPlaceLine)).size===2 && tags.every((n,i)=>{
					    const b=boxes[i];
					    const pattern=n.dataset.gridPlaceLine==='grid-row' ? /^R[1-9]\d*$/ : /^[1-9]\d*$/;
					    return pattern.test(n.textContent) && n.title.includes(' / -') &&
					      b.top>=frame.top-1 && b.left>=frame.left-1 && b.bottom<=frame.bottom+1 && b.right<=frame.right+1 &&
					      (n.dataset.gridPlaceLine==='grid-row' ? Math.abs(b.right-grid.right)<2 : Math.abs(b.bottom-grid.bottom)<4) &&
					      boxes.concat(grips).every((o,j)=>i===j || o.left>=b.right || o.right<=b.left || o.top>=b.bottom || o.bottom<=b.top);
					  });`)
				}
				if tool == "transform" {
					return
				}
				var point struct{ X, Y float64 }
				s.eval(`var r=canvas().querySelector('`+handle+`').getBoundingClientRect();
				  return __i.toShell(r.left+r.width/2,r.top+r.height/2);`, &point)
				require.NoError(t, cdp.Run(ctx,
					cdp.MouseEvent(input.MouseMoved, point.X, point.Y),
					cdp.MouseEvent(input.MousePressed, point.X, point.Y, cdp.ButtonLeft, cdp.ClickCount(1)),
					cdp.MouseEvent(input.MouseMoved, point.X+dx, point.Y, cdp.ButtonLeft)))
				s.check(`return checkHandles('[data-board-drag-strip]');`)
				require.NoError(t, cdp.Run(ctx,
					cdp.MouseEvent(input.MouseReleased, point.X+dx, point.Y, cdp.ButtonLeft, cdp.ClickCount(1))))
				if tool == "grid-column" {
					s.wait(`return cw.getComputedStyle(canvas().querySelector('article div')).gridColumnEnd==='3';`)
				} else {
					s.wait(`return board.current().root.children[0].style.clipPath.includes('60%');`)
				}
			}
			s.check(`var doc=board.current();
			  if (!board.redesignDiff(doc).changes.length || se.getChanges().length) return false;
			  board.undo();
			  return !board.redesignDiff(board.current()).changes.length && !canvas().querySelector('[data-grid-place-overlay],[data-clip-overlay]');`)
		})
	}
}
