//go:build chromee2e

package proxy

// Screenshots of the on-demand editors (layers, layout move, filter,
// transform, motion, grid areas, scoped rule edits) and the text the AI
// receives for a set of edits, for design review. Skipped unless
// AGNT_INSPECT_SHOTS names a directory to write into.

import (
	"context"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func shotsMorePage() string {
	moduleMap := base64.StdEncoding.EncodeToString([]byte(`{"version":3,"names":[],"sources":["src/components/Card.module.css"],"sourcesContent":[".title { font-size: 20px; letter-spacing: 0 }"],"mappings":"AAAA"}`))
	return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Editors</title>
<style>.Card_title__x7Yq2{font-size:20px;letter-spacing:0}
/*# sourceMappingURL=data:application/json;base64,` + moduleMap + ` */</style>
<style>/*! tailwindcss v3.4.0 | MIT License | https://tailwindcss.com */
*,::before,::after{--tw-ring-offset-width:0px}
.p-4{padding:1rem}.p-6{padding:1.5rem}.rounded-lg{border-radius:.5rem}.bg-white{background-color:#fff}
@media (min-width:768px){.md\:p-4{padding:1rem}.md\:p-8{padding:2rem}}</style>
<style>
body { margin: 0; padding: 28px; font-family: Georgia, serif; background: #f8fafc; }
.hero { height: 120px; border-radius: 16px; background-image: linear-gradient(135deg, #6366f1, #ec4899 60%, #f59e0b);
  filter: saturate(120%) blur(0px); transform: rotate(0deg) scale(1); transition: transform 300ms ease-out, filter 200ms linear; }
.hero:hover { transform: rotate(-1deg) scale(1.02); }
.wrap { container: card / inline-size; }
.cards { display: flex; gap: 12px; margin-top: 20px; }
.card { color: #334155; font-size: 16px; width: 200px; box-shadow: 0 8px 24px rgba(15,23,42,.12); }
.card:hover { box-shadow: 0 12px 32px rgba(15,23,42,.18); }
@container card (min-width: 400px) { .card { width: 220px; } }
#c3 { color: #92400e; padding: 20px; }
#c3::before { content: "PRO"; display: inline-block; margin-right: 8px; padding: 4px 8px;
  font-size: 12px; font-weight: 700; color: #4338ca; background-color: #e0e7ff; border-radius: 6px; }
@media (max-width: 767px) { .card { font-size: 14px; } }
@media (min-width: 768px) and (max-width: 1023px) { .card { font-size: 17px; } }
@media (min-width: 1024px) { .card { font-size: 18px; } }
@keyframes pulse {
  from { opacity: 1 }
  50% { opacity: .5; animation-timing-function: cubic-bezier(0.22, 0.61, 0.36, 1) }
  to { opacity: 1 }
}
.badge { display: inline-block; padding: 4px 8px; background: #fde68a; animation: pulse 1.2s ease-in-out infinite alternate; }
.layout { display: grid; grid-template-columns: 160px 1fr; grid-template-rows: 48px 120px 40px; gap: 8px; margin-top: 20px;
  grid-template-areas: "head head" "side main" "foot foot"; }
.layout > div { background: #e0e7ff; }
ul.list { margin-top: 16px; padding-left: 20px; max-width: 560px; }
</style></head><body>
<h1 id="title" class="Card_title__x7Yq2">Design on the live page</h1>
<div class="hero" id="hero"></div>
<div class="wrap"><div class="cards" id="cards">
  <div class="card p-4 rounded-lg bg-white featured" id="c1">Card one <span class="badge" id="badge">new</span></div>
  <div class="card p-4 rounded-lg bg-white featured" id="c2">Card two</div>
  <div class="card p-4 rounded-lg bg-white" id="c3">Card three</div>
</div></div>
<div class="layout" id="layout"><div id="head" style="grid-area: head">head</div><div style="grid-area: side">side</div>
<div style="grid-area: main">main</div><div style="grid-area: foot">foot</div></div>
<ul class="list" id="list"><li id="l1">First step</li><li id="l2">Second step</li><li id="l3">Third step</li></ul>
</body></html>`
}

func requirePaletteClearOfSiblings(t *testing.T, ctx context.Context, id string) {
	t.Helper()
	var covered []string
	evalJSON(ctx, t, fmt.Sprintf(`var item = __i.page(%q), palette = __i.croot().querySelector('#__devtool-palette');
	  if (!palette || __i.cw().getComputedStyle(palette).visibility === 'hidden') return ['missing palette'];
	  var p = palette.getBoundingClientRect();
	  if (!p.width || !p.height) return ['empty palette'];
	  return Array.from(item.parentElement.children).filter(function(node) {
	    var r = node.getBoundingClientRect();
	    return node !== item && r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top;
	  }).map(function(node) { return node.id; });`, id), &covered)
	require.Empty(t, covered, "palette covers siblings despite free space")
}

func TestE2E_Inspect_PaletteClearOfSiblingCards(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 900, shotsMorePage(), "list")
	for _, id := range []string{"c1", "hero"} {
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function() {
		  var cw = __i.cw();
		  if (cw.__devtool_style_editor.isOpen()) cw.__devtool_style_editor.close();
		  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:1040, y:20, w:380}));
		  cw.__devtool_style_editor.open(__i.page(%q));
		})()`, id), nil), cdp.Poll(`!!__i.croot().querySelector('#__devtool-palette')`, nil)))
		var covered []string
		evalJSON(ctx, t, fmt.Sprintf(`var target = __i.page(%q), doc = target.ownerDocument;
		  var p = __i.croot().querySelector('#__devtool-palette').getBoundingClientRect();
		  if (__i.cw().__devtool_style_editor.getSelection()[0] !== target) return ['wrong selection'];
		  if (!p.width || !p.height) return ['empty palette'];
		  function overlaps(r) {
		    return r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top;
		  }
		  var hits = ['c2','c3'].filter(function(id) { return overlaps(__i.page(id).getBoundingClientRect()); });
		  var walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT), range = doc.createRange(), n;
		  while ((n = walker.nextNode())) {
		    if (!n.data.trim() || target.contains(n) || __i.cw().__devtool_page.isAgntNode(n.parentElement)) continue;
		    range.selectNodeContents(n);
		    if (Array.from(range.getClientRects()).some(overlaps)) hits.push(n.data);
		  }
		  return hits;`, id), &covered)
		require.Empty(t, covered, "palette for #%s covers cards or text", id)
	}
}

func TestE2E_Inspect_EditorShotsMore(t *testing.T) {
	dir := os.Getenv("AGNT_INSPECT_SHOTS")
	if dir == "" {
		t.Skip("set AGNT_INSPECT_SHOTS to a directory to write editor screenshots")
	}
	require.NoError(t, os.MkdirAll(dir, 0o755))
	ctx := startInspectFixture(t, 1440, 900, shotsMorePage(), "list")
	var ignored any
	saveShot := func(t *testing.T, name string) {
		var buf []byte
		require.NoError(t, cdp.Run(ctx, cdp.Sleep(500*time.Millisecond), cdp.FullScreenshot(&buf, 90)))
		require.NoError(t, os.WriteFile(filepath.Join(dir, name+".png"), buf, 0o644))
	}
	// viewShot captures the viewport without the full-page resize, which
	// would (correctly) cancel an on-page drag in progress.
	viewShot := func(t *testing.T, name string) {
		var buf []byte
		require.NoError(t, cdp.Run(ctx, cdp.Sleep(500*time.Millisecond), cdp.CaptureScreenshot(&buf)))
		require.NoError(t, os.WriteFile(filepath.Join(dir, name+".png"), buf, 0o644))
	}
	shot := func(name string) { saveShot(t, name) }
	run := func(js string) {
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){`+js+`})()`, &ignored), cdp.Sleep(400*time.Millisecond)))
	}
	reopen := func(id string) {
		run(fmt.Sprintf(`var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
		  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x: 1040, y: 20, w: 380}));
		  se.open(cw.document.getElementById(%q));`, id))
	}
	// openRow clicks a row's editor button (revealing the row) and waits for the popover.
	openRow := func(id, prop, btn, pop string) {
		reopen(id)
		run(fmt.Sprintf(`var p = __i.panel(), row = p.querySelector('[data-property-row="%s"]');
		  var b = row && row.querySelector('%s'); if (b) b.click();`, prop, btn))
		if err := cdp.Run(ctx, cdp.Poll(fmt.Sprintf(`!!__i.panel().querySelector('%s')`, pop), nil,
			cdp.WithPollingTimeout(10*time.Second))); err != nil {
			var why string
			evalJSON(ctx, t, fmt.Sprintf(`var row = __i.panel().querySelector('[data-property-row="%s"]');
			  return row ? row.outerHTML.slice(0, 1500) : 'no row';`, prop), &why)
			t.Errorf("%s on #%s did not open: %s", pop, id, why)
		}
	}

	openRow("title", "font-family", "[data-font-button]", "[data-font-picker]")
	var clipped []string
	evalJSON(ctx, t, `var inputs = __i.croot().querySelectorAll('#__devtool-palette input');
	  if (!inputs.length) return ['missing palette inputs'];
	  return Array.from(inputs).filter(function(i){ return i.scrollWidth > i.clientWidth; })
	    .map(function(i){ return i.title + ' ' + i.scrollWidth + ' > ' + i.clientWidth; });`, &clipped)
	require.Empty(t, clipped, "palette values fit")
	shot("02-font-picker")
	openRow("hero", "filter", "[data-filter-button]", "[data-filter-editor]")
	shot("07-filter-editor")
	openRow("hero", "transform", "[data-transform-button]", "[data-transform-editor]")
	shot("08-transform-editor")
	openRow("hero", "transition", "[data-motion-button]", "[data-motion-editor]")
	shot("09-transition-editor")
	openRow("badge", "animation", "[data-motion-button]", "[data-motion-editor]")
	shot("10-animation-editor")
	openRow("layout", "grid-template-areas", "[data-grid-areas-button]", "[data-grid-areas-editor]")
	shot("11-grid-areas-editor")

	// Layers: the tree around a list item.
	reopen("l2")
	run(`__i.panel().querySelector('[data-layers-button]').click();`)
	require.NoError(t, cdp.Run(ctx, cdp.Poll(`!!__i.panel().querySelector('[data-layers-tree] [role=treeitem]')`, nil,
		cdp.WithPollingTimeout(15*time.Second))))
	shot("12-layers")
	run(`__i.panel().querySelector('[data-layers-button]').click();`)

	// Layout move, mid-drag: the insertion line between list items.
	reopen("l1")
	grip := pointOf(ctx, t, `__i.croot().querySelector('[data-layout-move-grip]')`, "layout grip")
	var drop hitPoint
	evalJSON(ctx, t, `return __i.at(__i.page('l3'), 0.5, 0.8);`, &drop)
	require.NoError(t, cdp.Run(ctx,
		input.DispatchMouseEvent(input.MousePressed, grip.X, grip.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1),
		input.DispatchMouseEvent(input.MouseMoved, (grip.X+drop.X)/2, (grip.Y+drop.Y)/2).WithButton(input.Left).WithButtons(1),
		input.DispatchMouseEvent(input.MouseMoved, drop.X, drop.Y).WithButton(input.Left).WithButtons(1),
		cdp.Poll(`!!__i.croot().querySelector('[data-layout-insertion]') && !!__i.croot().querySelector('[data-drag-strip]')`, nil, cdp.WithPollingTimeout(15*time.Second))))
	shot("13-layout-move-drag")
	require.NoError(t, cdp.Run(ctx,
		input.DispatchMouseEvent(input.MouseReleased, drop.X, drop.Y).WithButton(input.Left).WithClickCount(1),
		cdp.Sleep(300*time.Millisecond)))
	shot("14-layout-move-dropped")

	// A hover-scope rule edit on the cards: the row names the rule and scope.
	reopen("c1")
	run(`var cw = __i.cw(), se = cw.__devtool_style_editor;
	  se.addToSelection(cw.document.getElementById('c2')); se.addToSelection(cw.document.getElementById('c3'));
	  __i.panel().querySelector('[data-scope-picker]').click();
	  __i.panel().querySelector('[data-scope-choice=":hover"]').click();`)
	run(`var row = __i.panel().querySelector('[data-property-row="box-shadow"]'); if (row) row.scrollIntoView({block: 'center'});`)
	shot("15-hover-rule-scope")

	// Collect the original attachment examples before changing the fixture.
	var texts struct {
		Utility, Module, Rule                            string
		NewRule, Keyframes, Grid, Clip, Rotation, Widths string
	}
	run(`var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
	  se.open(cw.document.getElementById('c2')); se._loadExtension('source').then(function(){ window.__srcReady = true; });`)
	require.NoError(t, cdp.Run(ctx, cdp.Poll(`window.__srcReady === true`, nil, cdp.WithPollingTimeout(15*time.Second))))
	evalJSON(ctx, t, `var cw = __i.cw(), se = cw.__devtool_style_editor, ind = window.__devtool_indicator;
	  se.editProperty('padding', '24px');
	  var a = se.attachChanges(); var utility = ind.formatStyleEdit(a);
	  se.close(); se.open(cw.document.getElementById('title'));
	  se.editProperty('letter-spacing', '0.02em');
	  var module = ind.formatStyleEdit(se.attachChanges());
	  se.close(); se.open(cw.document.getElementById('c1'));
	  se.addToSelection(cw.document.getElementById('c2')); se.addToSelection(cw.document.getElementById('c3'));
	  se.setScope(':hover');
	  var r = se.applyToRule('box-shadow', '0 16px 40px rgba(15, 23, 42, 0.22)', {confirmedUtility: true});
	  var rule = '';
	  if (r && r.ok) { var all = se.getRuleEdits(); var re = se.attachChanges();
	    rule = re && re.type === 'style-rule-edit' ? ind.formatStyleRuleEdit(re) : JSON.stringify(all.map(function(x){return {selector:x.selector, scope:x.scope};})); }
	  else rule = 'rule edit refused: ' + (r && r.reason);
	  return {Utility: utility, Module: module, Rule: rule};`, &texts)

	// Keep each editor in its own subtest so a missing control or a failed
	// gesture leaves diagnostics without losing the rest of the review.
	const helpers = `
	  const w = __i.cw(), se = w.__devtool_style_editor, ind = window.__devtool_indicator;
	  const q = s => __i.panel()?.querySelector(s), root = __i.croot(), el = __i.page;
	  function inSheet(node) {
	    if (!node) return false;
	    const r = node.getBoundingClientRect(), body = node.closest('[data-popover-scroll]').getBoundingClientRect();
	    const list = node.closest('[data-popover-scroll]');
	    return r.height > 0 && r.top >= body.top + (list.scrollTop > 1 ? 19 : 0) &&
	      r.bottom <= body.bottom - (list.scrollHeight - list.scrollTop > list.clientHeight + 1 ? 19 : 0);
	  }
	  function target(selector) {
	    q('[data-scope-picker]').click();
	    const field = q('[data-target-selector]');
	    field.value = selector;
	    field.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
	  }`
	do := func(t *testing.T, js string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate("(()=>{"+helpers+js+"})()", nil)), js)
	}
	wait := func(t *testing.T, condition string) {
		t.Helper()
		if err := cdp.Run(ctx, cdp.Poll("(()=>{"+helpers+"return !!("+condition+")})()", nil,
			cdp.WithPollingTimeout(10*time.Second))); err != nil {
			var why string
			evalJSON(ctx, t, `return __i.panel()?.innerText.slice(0, 1500) || 'no panel';`, &why)
			t.Fatalf("waiting for %s: %v\n%s", condition, err, why)
		}
	}
	review := func(name, id string, show func(*testing.T)) {
		t.Run(name, func(t *testing.T) {
			do(t, fmt.Sprintf(`if (se.isOpen()) se.close();
			  w.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:900,y:20,w:520}));
			  se.open(el(%q));`, id))
			wait(t, `q('[data-scope-picker]')`)
			show(t)
		})
	}
	// Read the actual posted blocks, including separate child and parent
	// ledgers for the 3D example. Source mapping may delay their arrival.
	attach := func(t *testing.T, match string, count int, dst *string) {
		t.Helper()
		do(t, `q('#__devtool-style-attach-btn').click();`)
		blocks := "ind.state.attachments.filter(a => " + match + ")"
		wait(t, fmt.Sprintf("%s.length === %d", blocks, count))
		evalJSON(ctx, t, helpers+"return "+blocks+`.map(a => a.type === 'style-edit' ?
	      ind.formatStyleEdit(a.data) : ind.formatStyleRuleEdit(a.data)).join('\n');`, dst)
	}

	review("16-edit-target", "c1", func(t *testing.T) {
		do(t, `target('.card'); se.editProperty('color', '#4338ca');`)
		wait(t, `root.querySelectorAll('[data-selection-outline]').length === 3 &&
	      root.querySelectorAll('[data-target-overridden]').length === 1 &&
	      root.querySelector('[data-target-overridden="#c3"]')`)
		do(t, `q('[data-scope-picker]').click();`)
		wait(t, `q('[data-target-popover]')?.textContent.includes('#c3 wins')`)
		do(t, `q('[data-target-popover] [data-popover-scroll]').lastElementChild.scrollIntoView({block:'nearest'});`)
		wait(t, `inSheet(q('[data-target-popover] [data-popover-scroll]').lastElementChild)`)
		do(t, `q('[data-target-popover] [data-popover-scroll]').scrollTop = 0;`)
		wait(t, `inSheet(q('[data-target-selector]')) && q('[data-target-popover] [aria-current=true]')`)
		saveShot(t, "16-edit-target")
	})

	// Leave room for the on-page handles beside the panel. The header uses
	// explicit lines here so it can be resized outside its named area.
	run(`__i.page('layout').style.maxWidth = __i.page('hero').style.maxWidth = '810px';
	  __i.page('head').style.cssText = 'grid-column: 1 / 3; grid-row: 1 / 2';`)
	review("17-grid-placement", "head", func(t *testing.T) {
		const handle = `__i.croot().querySelector('[data-grid-place-handle="left"]')`
		wait(t, `q('[data-grid-place-button="grid-column"]')`)
		do(t, `q('[data-grid-place-button="grid-column"]').click();`)
		wait(t, `q('[data-grid-place-editor]') && root.querySelector('[data-grid-place-line]')?.textContent.includes('1 / -3') && `+handle)
		start := pointOf(ctx, t, handle, "header left edge")
		var end hitPoint
		evalJSON(ctx, t, `const r = __i.page('layout').children[2].getBoundingClientRect(); return __i.toShell(r.left, r.top);`, &end)
		end.Y = start.Y
		require.NoError(t, cdp.Run(ctx,
			input.DispatchMouseEvent(input.MouseMoved, start.X, start.Y),
			input.DispatchMouseEvent(input.MousePressed, start.X, start.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1)))
		release := input.DispatchMouseEvent(input.MouseReleased, end.X, end.Y).WithButton(input.Left).WithClickCount(1)
		func() {
			defer func() { require.NoError(t, cdp.Run(ctx, release)) }()
			require.NoError(t, cdp.Run(ctx, input.DispatchMouseEvent(input.MouseMoved, end.X, end.Y).WithButton(input.Left).WithButtons(1)))
			wait(t, `root.querySelector('[data-drag-strip] [data-grid-place-badge]')?.textContent.includes('grid-column: 2 / 3')`)
			viewShot(t, "17-grid-placement")
		}()
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'grid-column')`, 1, &texts.Grid)
	})
	review("18-clip-path", "hero", func(t *testing.T) {
		wait(t, `q('[data-clip-button]')`)
		do(t, `se.editProperty('clip-path','polygon(4% 0%, 96% 0%, 100% 68%, 76% 100%, 0% 82%)');
	      q('[data-clip-button]').click();`)
		wait(t, `q('[data-clip-editor]') && root.querySelectorAll('[data-clip-handle]').length === 5`)
		saveShot(t, "18-clip-path")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'clip-path')`, 1, &texts.Clip)
	})
	// The panel caps its height at 70vh. Give the timeline and the easing
	// curve enough vertical space to appear together without scrolling.
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 1440)))
	review("19-keyframes", "badge", func(t *testing.T) {
		wait(t, `q('[data-keyframes-button]')`)
		do(t, `q('[data-keyframes-button]').click();`)
		wait(t, `q('[data-keyframes-editor="pulse"]')?.querySelectorAll('[data-stop]').length === 3`)
		do(t, `q('[data-stop="50"]').click();
	      const opacity = q('[data-keyframes-editor] [aria-label=opacity]');
	      opacity.value = '0.65';
	      opacity.dispatchEvent(new w.Event('change'));
	      const head = q('[data-keyframes-editor] input[type=range]');
	      head.value = 50;
	      head.dispatchEvent(new w.Event('input'));`)
		wait(t, `inSheet(q('[data-keyframes-editor] [data-motion-curve]')) && inSheet(q('[data-stop="50"]')) &&
	      q('[data-keyframes-editor] input[type=range]').value === '50' && q('[data-stop="50"]').textContent === '◆'`)
		saveShot(t, "19-keyframes")
		attach(t, `a.type === 'style-keyframes-edit' && a.data.name === 'pulse'`, 1, &texts.Keyframes)
	})
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 900)))
	review("20-3d-gizmo", "c2", func(t *testing.T) {
		wait(t, `q('[data-property-control="transform"] [data-transform-button]')`)
		do(t, `se.editProperty('transform','rotateY(28deg)');
	      q('[data-property-control="transform"] [data-transform-button]').click();`)
		wait(t, `q('[data-parent-perspective]')`)
		do(t, `q('[data-parent-perspective]').click();`)
		wait(t, `q('[data-transform-editor]') && root.querySelectorAll('[data-rotation-ring]').length === 3 &&
	      w.getComputedStyle(el('cards')).perspective === '800px' && w.getComputedStyle(el('c2')).transform.startsWith('matrix3d(')`)
		saveShot(t, "20-3d-gizmo")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => ['transform','perspective'].includes(c.property))`, 2, &texts.Rotation)
		require.Contains(t, texts.Rotation, "added perspective: 800px")
	})
	review("21-breakpoint-ladder", "c1", func(t *testing.T) {
		do(t, `se.addToSelection(el('c2'));
	      q('[data-property-row="font-size"]').dispatchEvent(new w.FocusEvent('focusin',{bubbles:true}));`)
		wait(t, `q('[data-width-ladder]').querySelectorAll('[data-width-scope]').length >= 3 &&
	      q('[data-width-scope][aria-current]')?.textContent.includes('1024px and up')`)
		do(t, `se.editProperty('font-size','17px');
	      q('[data-width-scope][aria-current]').click();
	      se.editProperty('font-size','21px');`)
		wait(t, `q('[data-changed-widths]')?.textContent.includes('1024px and up')`)
		do(t, `const strip = q('[data-changed-strip]');
	      if (strip.firstChild.getAttribute('aria-expanded') === 'false') strip.firstChild.click();
	      strip.scrollIntoView({block:'nearest'});`)
		wait(t, `q('[data-changed-strip] [data-property-row="font-size"]')?.getClientRects().length`)
		saveShot(t, "21-breakpoint-ladder")
		attach(t, `a.type === 'style-edit' && a.data.elements?.length === 2 && a.data.changes.some(c => c.widths)`, 1, &texts.Widths)
		require.Contains(t, texts.Widths, "widths:")
		require.Contains(t, texts.Widths, "hidden: base value overridden by unchanged rules")
	})
	review("22-cascade-rules", "c3", func(t *testing.T) {
		wait(t, `q('[data-cascade-button="padding"]')`)
		do(t, `q('[data-cascade-button="padding"]').click();`)
		wait(t, `Array.from(q('[data-cascade-popover="padding"]')?.querySelectorAll('[data-cascade-rule]') || [],
	      r => r.dataset.cascadeRule).join(',') === '#c3,.p-4'`)
		saveShot(t, "22-cascade-rules")
	})
	review("23-before-scope", "c3", func(t *testing.T) {
		do(t, `q('[data-scope-picker]').click();
          q('[data-scope-choice="::before"]').click();
          const typography = q('[data-section="Typography"]').firstElementChild;
          if (typography.getAttribute('aria-expanded') === 'false') typography.click();`)
		wait(t, `q('[data-scope-picker]').textContent.includes('::before') &&
          q('#__devtool-style-content').scrollTop === 0 && q('#__devtool-style-content').firstChild.placeholder === 'Find a property' &&
	      q('[data-property-control="font-weight"] input[type=number]')?.value === '700'`)
		saveShot(t, "23-before-scope")
	})
	review("featured-rule", "c1", func(t *testing.T) {
		do(t, `target('.card.featured'); se.editProperty('border-radius','18px');`)
		attach(t, `a.type === 'style-new-rule' && a.data.selector === '.card.featured' && a.data.matches === 2`, 1, &texts.NewRule)
	})

	require.NoError(t, os.WriteFile(filepath.Join(dir, "attachments.txt"), []byte(
		"# Tailwind utility (padding 1rem -> 24px on .card.p-4)\n"+texts.Utility+
			"\n# CSS module through the stylesheet's source map\n"+texts.Module+
			"\n# Hover rule edit on three cards\n"+texts.Rule+
			"\n# Typed selector for featured cards\n"+texts.NewRule+
			"\n# Pulse animation\n"+texts.Keyframes+
			"\n# Grid placement\n"+texts.Grid+
			"\n# Polygon clip path\n"+texts.Clip+
			"\n# Card rotation and parent perspective\n"+texts.Rotation+
			"\n# Responsive typography on two cards\n"+texts.Widths), 0o644))
}

func TestE2E_Inspect_GridPanelClearance(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 900, shotsMorePage(), "list")
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function() {
	  var cw = __i.cw();
	  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:20, y:262, w:380}));
	  cw.__devtool_style_editor.open(__i.page('layout'));
	  __i.panel().querySelector('[data-property-row="grid-template-areas"] [data-grid-areas-button]').click();
	})()`, nil), cdp.Poll(`!!__i.panel().querySelector('[data-grid-areas-editor] [data-grid-move-panel]:not([hidden])')`, nil)))
	checkFooter := func() {
		t.Helper()
		var clear bool
		evalJSON(ctx, t, `var panel = __i.panel();
		  var footer = panel.querySelector('#__devtool-style-attach-btn').parentElement.getBoundingClientRect();
		  var a = __i.toShell(footer.left, footer.top), b = __i.toShell(footer.right, footer.bottom);
		  var bug = __i.root().querySelector('#__devtool-activity-ring').parentElement.getBoundingClientRect();
		  return !!bug.width && !!footer.height &&
		    (b.x <= bug.left || a.x >= bug.right || b.y <= bug.top - 8 || a.y >= bug.bottom + 8);`, &clear)
		require.True(t, clear, "launcher must stay clear of the footer")
	}
	// The best of four corners at the minimum usable sheet height bounds
	// the area the panel can obscure on the wide grid.
	var optimal bool
	evalJSON(ctx, t, `const p = __i.panel(), b = p.getBoundingClientRect(), g = __i.page('layout').getBoundingClientRect();
      const h = b.height - p.querySelector('#__devtool-style-content').getBoundingClientRect().height + 240;
      const area = (x,y,height) => Math.max(0,Math.min(g.right,x+b.width)-Math.max(g.left,x)) *
        Math.max(0,Math.min(g.bottom,y+height)-Math.max(g.top,y));
      const w = __i.cw();
      return area(b.left,b.top,b.height) <= Math.min(area(0,0,h),area(w.innerWidth-b.width,0,h),
        area(w.innerWidth-b.width,w.innerHeight-8-h,h)) + b.width &&
        !__i.croot().querySelector('#__devtool-palette').getClientRects().length &&
        ![...__i.croot().querySelectorAll('[data-transform-handle],[data-layout-move-grip]')].some(n => n.getClientRects().length);`, &optimal)
	require.True(t, optimal)
	for step, left := range []bool{false, true, false} {
		var issues []string
		evalJSON(ctx, t, fmt.Sprintf(`var panel = __i.panel(), p = panel.getBoundingClientRect(), errors = [];
		  var side = __i.page('layout').children[1].getBoundingClientRect();
		  if (!panel.querySelector('[data-grid-move-panel]').textContent.includes(p.left < 720 ? 'right' : 'left')) errors.push('wrong direction');
          if ((p.left < 720) !== %t) errors.push('wrong side');
		  if (!%t && side.left >= p.left && side.right <= p.right && side.top >= p.top && side.bottom <= p.bottom)
		    errors.push('side is hidden');
		  var labels = __i.croot().querySelectorAll('[data-grid-area-label]');
		  if (labels.length !== 4) errors.push('missing labels');
		  labels.forEach(function(label) {
		    var b = label.getBoundingClientRect();
		    if (b.left < p.right && b.right > p.left && b.top < p.bottom && b.bottom > p.top) errors.push(label.textContent);
		  });
		  return errors;`, left, left), &issues)
		require.Empty(t, issues)
		checkFooter()
		if step < 2 {
			realClick(ctx, t, pointOf(ctx, t, `__i.panel().querySelector('[data-grid-move-panel]')`, "Move panel"))
		}
	}

	// A low, saved left placement clears the heading, so avoiding the
	// selection alone cannot protect the launcher here.
	var lowLeft bool
	evalJSON(ctx, t, `var cw = __i.cw(), se = cw.__devtool_style_editor;
	  se.close();
	  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:20, y:500, w:380}));
	  se.open(__i.page('title'));
	  var p = __i.panel().getBoundingClientRect();
	  return p.left === 20 && p.top >= 400;`, &lowLeft)
	require.True(t, lowLeft, "premise: low left placement")
	checkFooter()
}

func TestE2E_Inspect_SmallHandlesAndPanelFades(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 900, shotsMorePage(), "list")
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(() => {
          __i.cw().__devtool_style_editor.open(__i.page('badge'));
          __i.panel().querySelector('#__devtool-style-content').style.maxHeight = '280px';
        })()`, nil),
		cdp.Poll(`(() => {
          const root = __i.croot(), b = __i.page('badge').getBoundingClientRect();
          const handles = [...root.querySelectorAll('[data-transform-handle]')].filter(h => h.getClientRects().length);
          const list = __i.panel().querySelector('#__devtool-style-content');
          const fade = __i.cw().getComputedStyle(list,'::after');
          return handles.length === 5 && handles.filter(h => h.dataset.transformHandle !== 'move').every(h => {
            const r = h.getBoundingClientRect();
            return r.width === 6 && r.height === 6 && (r.right <= b.left-3.9 || r.left >= b.right+3.9);
          }) && list.scrollHeight > list.clientHeight && fade.height === '20px' && fade.pointerEvents === 'none';
        })()`, nil),
		cdp.Evaluate(`(() => {
          __i.panel().querySelector('#__devtool-style-content').style.maxHeight = '';
          __i.panel().querySelector('[data-keyframes-button]').click();
        })()`, nil),
		cdp.Poll(`!!__i.panel().querySelector('[data-stop]') &&
          ![...__i.croot().querySelectorAll('[data-transform-handle],[data-layout-move-grip]')].some(h => h.getClientRects().length)`, nil),
		cdp.Evaluate(`(() => {const se = __i.cw().__devtool_style_editor;se.close();se.open(__i.page('l2'));})()`, nil),
		cdp.Poll(`(() => {
           const li = __i.page('l2').getBoundingClientRect();
           const grip = __i.croot().querySelector('[data-layout-move-grip]')?.getBoundingClientRect();
           return grip && grip.width === 14 && grip.right <= li.left-26;
        })()`, nil)))
}
