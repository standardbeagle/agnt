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
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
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
<template id="collection">
<style>
#studio { margin: 48px 32px; width: 720px; font: 16px/1.4 system-ui; color: #1e293b; }
#headline { width: 520px; font-size: 30px; letter-spacing: -.5px; }
#artwork { display: flex; gap: 24px; }
#artwork > div { background: linear-gradient(115deg, #c7d2fe, #fde68a); }
.print { width: 348px; height: 160px; background: radial-gradient(circle at 68% 36%, #fff7ad 0 12%, transparent 13%),
  linear-gradient(145deg, #4338ca, #fb7185 62%, #f59e0b); }
#editions { display: grid; gap: 12px; margin: 28px 0; }
.edition { padding: 16px; background-color: white; border-radius: 8px; }
@media (min-width: 1024px) { .edition:hover { background-color: #e0e7ff; } }
.space-y-3 { width: 480px; margin-top: 40px; }
.space-y-3 > :not([hidden]) ~ :not([hidden]) { margin-top: 12px; }
.space-y-3 > div { padding: 12px 16px; border-left: 4px solid #818cf8; background: white; }
</style>
<main id="studio">
<h1 id="headline">Summer print collection</h1>
<div id="artwork"><div><div class="print" id="wave"></div></div><div><div class="print" id="sun"></div></div></div>
<div id="editions" style="grid-template-columns:repeat(auto-fill, minmax(150px, 1fr))">
  <div class="edition" id="dawn" style="color:oklch(0.36 0.12 275)">First light</div>
  <div class="edition" id="noon">High noon</div>
  <div class="edition" id="dusk">Afterglow</div>
  <div class="edition" id="night">Blue hour</div>
</div>
<div class="space-y-3"><div id="paper">Choose a paper finish</div><div id="size">Select a print size</div><div id="frame">Add a frame</div></div>
</main>
</template>
</body></html>`
}

func requirePaletteClearOfSiblings(t *testing.T, ctx context.Context, id string) {
	t.Helper()
	var covered []string
	evalJSON(ctx, t, fmt.Sprintf(`var item = __i.page(%q), palette = __i.croot().querySelector('#__devtool-palette');
	  if (!palette || __i.cw().getComputedStyle(palette).visibility === 'hidden') return ['missing palette'];
	  var p = palette.getBoundingClientRect();
	  if (!p.width || !p.height || !Array.from(palette.querySelectorAll('[data-palette-ctl]')).some(function(ctl) {
	    return ctl.offsetWidth && ctl.offsetHeight;
	  })) return ['empty palette'];
	  // The pinned panel itself covers siblings. A docked palette must
	  // stay inside it, while a floating palette must clear each sibling.
	  if (palette.closest('[data-palette-home]')) {
	    var panel = __i.panel().getBoundingClientRect();
	    return p.left >= panel.left && p.right <= panel.right && p.top >= panel.top && p.bottom <= panel.bottom ?
	      [] : ['palette outside panel'];
	  }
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
          if (__i.panel().querySelector('[data-palette-home] #__devtool-palette'))
            __i.panel().querySelector('[data-palette-float]').click();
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
	// The redesign saves its board and uploaded image under the project.
	ctx := startInspectPageIn(t, 1440, 900, "1", true, shotsMorePage(), "list", 300*time.Second, t.TempDir())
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
		t.Helper()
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

	reopen("layout")
	shot("quick-home")
	run("__i.panel().querySelector('[data-palette-float]').click()")
	shot("quick-floating")
	run("__i.panel().querySelector('[data-palette-float]').click()")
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
		Utility, Module, Rule                                                string
		NewRule, Keyframes, Grid, Clip, Rotation, Widths                     string
		Combined, Path, Blend, Colour, Paste, Text, Repeat, Move, Unreadable string
		Revert, Compound, Redesign, Split                                    string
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
			do(t, fmt.Sprintf(`window.__devtool_toast?.dismissAll?.();
			  w.__devtool_toast?.dismissAll?.();
			  if (se.isOpen()) se.close();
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
		do(t, `q('#__devtool-style-attach-btn').click(); q('[data-review-send]').click();`)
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
		wait(t, `!q('[data-style-actions]').offsetHeight && !q('[data-palette-float]').offsetHeight`)
		saveShot(t, "23-before-scope")
	})
	review("featured-rule", "c1", func(t *testing.T) {
		do(t, `target('.card.featured'); se.editProperty('border-radius','18px');`)
		attach(t, `a.type === 'style-new-rule' && a.data.selector === '.card.featured' && a.data.matches === 2`, 1, &texts.NewRule)
	})

	// Keep the extra artwork, breakpoints and sibling rules out of the
	// earlier reviews. Give the scope hints and layer controls room together.
	do(t, `se.close();
	  w.document.querySelectorAll('#title, #hero, .wrap, #layout, #list').forEach(n => n.style.display = 'none');
	  w.document.body.append(el('collection').content);
	  w.scrollTo(0,0);`)
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 1440)))
	review("24-combined-scope", "noon", func(t *testing.T) {
		do(t, `se.setScope('mq:(min-width: 1024px) · :hover');
		  const result = se.applyToRule('background-color','#c7d2fe',{confirmedUtility:true});
		  if (!result.ok) throw Error(result.reason || result.pending);
		  q('[data-scope-picker]').click();`)
		wait(t, `q('[data-scope-picker]').innerText.includes('@media (min-width: 1024px) · :hover') &&
		  q('[data-scope-choice="mq:(min-width: 1024px)"][aria-pressed=true]')`)
		do(t, `q('[data-scope-choice=":hover"]').scrollIntoView({block:'start'});
		  q('[data-target-popover] [data-popover-scroll]').scrollTop -= 32;`)
		wait(t, `inSheet(q('[data-scope-choice=":hover"][aria-pressed=true]')) &&
		  inSheet(q('[data-scope-choice="mq:(min-width: 1024px)"]')) &&
		  q('[data-scope-choice=":hover"]').title.includes('While the pointer is over the element') &&
		  q('[data-target-popover]').innerText.includes('Only at 1024px and up')`)
		saveShot(t, "24-combined-scope")
		do(t, `q('[data-target-popover] [data-popover-close]').click();`)
		attach(t, `a.type === 'style-rule-edit' && a.data.scope === '@media (min-width: 1024px) · :hover'`, 1, &texts.Combined)
	})
	review("25-path-clip", "wave", func(t *testing.T) {
		do(t, `se.editProperty('clip-path','path("M 12 54 C 90 4 210 95 336 20 L 336 144 L 12 144 Z")');
		  q('[data-clip-button]').click();`)
		wait(t, `q('[data-clip-editor]') && root.querySelector('[data-clip-handle="Anchor 1"]')?.offsetWidth &&
		  root.querySelector('[data-clip-handle="Control 2.1"]')?.offsetWidth &&
		  root.querySelector('[data-clip-handle="Control 2.2"]')?.offsetWidth`)
		saveShot(t, "25-path-clip")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'clip-path' && c.current.startsWith('path('))`, 1, &texts.Path)
	})
	review("26-blend-picker", "sun", func(t *testing.T) {
		do(t, `q('[data-compound-summary="mix-blend-mode"]').click();`)
		wait(t, `q('[data-blend-editor]')?.querySelectorAll('[data-blend-mode]').length === 16 &&
		  Array.from(q('[data-blend-editor]').querySelectorAll('[data-blend-mode]')).every(inSheet)`)
		tile := pointOf(ctx, t, `__i.panel().querySelector('[data-blend-mode="multiply"]')`, "multiply swatch")
		require.NoError(t, cdp.Run(ctx, input.DispatchMouseEvent(input.MouseMoved, tile.X, tile.Y)))
		wait(t, `q('[data-blend-mode="multiply"]:hover') && w.getComputedStyle(el('sun')).mixBlendMode === 'multiply' && !se.getChanges().length`)
		saveShot(t, "26-blend-picker")
		require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(tile.X, tile.Y)))
		wait(t, `se.getChanges().some(c => c.property === 'mix-blend-mode' && c.current === 'multiply')`)
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'mix-blend-mode')`, 1, &texts.Blend)
	})
	review("27-mask-url", "sun", func(t *testing.T) {
		do(t, `const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><ellipse cx="100" cy="50" rx="100" ry="50" fill="white"/></svg>';
		  se.editProperty('mask-image','url("data:image/svg+xml;base64,'+btoa(svg)+'")');
		  se.editProperty('mask-size','90% 90%');
		  se.editProperty('mask-position','50% 50%');
		  se.editProperty('mask-repeat','no-repeat');
		  q('[data-compound-summary="mask-image"]').click();`)
		wait(t, `q('[data-gradient-editor] img')?.naturalWidth && inSheet(q('[data-gradient-editor] img')) &&
		  q('[aria-label="Replace image"]')?.value.startsWith('data:image/') && inSheet(q('[aria-label="Mask size"]'))`)
		saveShot(t, "27-mask-url")
	})
	review("28-oklch-colour", "dawn", func(t *testing.T) {
		do(t, `q('[data-property-control=color] [data-colour-models]').click();`)
		wait(t, `q('input[type=range][aria-label="OKLCH L"]')`)
		do(t, `const lightness = q('input[type=range][aria-label="OKLCH L"]');
		  lightness.value = '0.5';
		  lightness.dispatchEvent(new w.Event('input'));`)
		wait(t, `q('[data-contrast]')?.textContent.includes('AA ✓ · AAA') && q('[data-contrast]').offsetHeight && inSheet(q('input[type=range][aria-label="OKLCH H"]')) &&
		  se.getChanges().some(c => c.property === 'color' && c.current.startsWith('oklch('))`)
		saveShot(t, "28-oklch-colour")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'color' && c.current.startsWith('oklch('))`, 1, &texts.Colour)
	})
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 900)))
	review("29-copy-paste", "dusk", func(t *testing.T) {
		do(t, `se.editProperty('background-color','#ede9fe');
		  se.editProperty('border-radius','18px');
		  se.editProperty('font-weight','600');
		  q('[data-style-overflow]').click();
		  q('[data-style-clipboard=Copy]').click();`)
		wait(t, `q('[data-copy-sheet]')?.querySelectorAll('input:checked').length === 3 &&
		  inSheet(q('[data-copy-sheet] input[value="font-weight"]'))`)
		saveShot(t, "29-copy-paste")
		do(t, `q('[data-copy-sheet] [data-ui-kit=toolbar] button').click();
		  se.setSelection([el('night')]);
		  q('[data-style-overflow]').click();
		  q('[data-style-clipboard=Paste]').click();`)
		wait(t, `el('night').style.borderRadius === '18px' && se.getChanges().length === 3`)
		attach(t, `a.type === 'style-edit' && JSON.stringify(a.data).includes('night') && a.data.changes.some(c => c.property === 'font-weight')`, 1, &texts.Paste)
	})
	review("30-text-edit", "headline", func(t *testing.T) {
		// Enter queues the edit and closes the textbox. Reopen the queued
		// wording so both the selection and Attach Changes count are visible.
		edit := func() {
			t.Helper()
			p := pointOf(ctx, t, `__i.page('headline')`, "collection heading")
			require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(p.X, p.Y), cdp.MouseClickXY(p.X, p.Y, cdp.ClickCount(2))))
			wait(t, `root.querySelector('[data-text-editor]')?.offsetWidth`)
		}
		edit()
		require.NoError(t, cdp.Run(ctx, cdp.KeyEvent("Summer prints in colour"), cdp.KeyEvent(kb.Enter)))
		wait(t, `se.getChanges().some(c => c.kind === 'text' && c.current === 'Summer prints in colour')`)
		edit()
		wait(t, `root.querySelector('[data-text-editor]')?.textContent === 'Summer prints in colour' &&
		  q('#__devtool-style-attach-btn').innerText === 'Attach Changes (1)'`)
		saveShot(t, "30-text-edit")
		require.NoError(t, cdp.Run(ctx, cdp.KeyEvent(kb.Enter)))
		wait(t, `!root.querySelector('[data-text-editor]')`)
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.kind === 'text')`, 1, &texts.Text)
	})
	review("31-auto-repeat", "editions", func(t *testing.T) {
		do(t, `q('[data-property-control=grid-template-columns] [data-grid-button]').click();`)
		wait(t, `q('[data-auto-repeat] [data-grid-track-min-value]')`)
		do(t, `const min = q('[data-auto-repeat] [data-grid-track-min-value]');
		  min.value = '210';
		  min.dispatchEvent(new w.Event('input'));
		  min.dispatchEvent(new w.Event('change'));`)
		do(t, `q('[data-auto-repeat]').scrollIntoView({block:'center'});`)
		wait(t, `inSheet(q('[data-auto-repeat] [data-grid-track-min-value]')) &&
		  inSheet(q('[data-auto-repeat] [data-grid-track-max-value]')) &&
		  root.querySelector('[data-grid-overlay-notice]')?.innerText.includes('auto-fill · 3 tracks at this width') &&
		  root.querySelector('[data-grid-overlay-notice]').title.includes('auto-repeat') &&
		  !root.querySelector('[data-grid-overlay] [data-grid-place-button]') &&
		  se.getChanges().some(c => c.current === 'repeat(auto-fill, minmax(210px, 1fr))')`)
		saveShot(t, "31-auto-repeat")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'grid-template-columns' && c.current.includes('auto-fill'))`, 1, &texts.Repeat)
	})

	// Release even if a poll or capture fails so the next review can run.
	drag := func(t *testing.T, from, to hitPoint, during func()) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx,
			input.DispatchMouseEvent(input.MousePressed, from.X, from.Y).WithButton(input.Left).WithButtons(1).WithClickCount(1)))
		defer func() {
			require.NoError(t, cdp.Run(ctx,
				input.DispatchMouseEvent(input.MouseReleased, to.X, to.Y).WithButton(input.Left).WithClickCount(1)))
		}()
		require.NoError(t, cdp.Run(ctx, input.DispatchMouseEvent(input.MouseMoved, to.X, to.Y).WithButton(input.Left).WithButtons(1)))
		during()
	}
	review("32-drag-strip", "headline", func(t *testing.T) {
		wait(t, `__i.handle('e')?.offsetWidth`)
		start := pointOf(ctx, t, `__i.handle('e')`, "heading right edge")
		end := start
		end.X += 80
		drag(t, start, end, func() {
			require.NoError(t, cdp.Run(ctx, inspectDragStrip("headline", "width")))
			wait(t, `/\d+px/.test(root.querySelector('[data-drag-strip] output')?.innerText)`)
			viewShot(t, "32-drag-strip")
		})
		wait(t, `!root.querySelector('[data-drag-strip]')`)
	})
	movePaper := func(t *testing.T) {
		t.Helper()
		wait(t, `root.querySelector('[data-layout-move-grip]')?.offsetWidth`)
		start := pointOf(ctx, t, `__i.croot().querySelector('[data-layout-move-grip]')`, "paper grip")
		var end hitPoint
		evalJSON(ctx, t, `return __i.at(__i.page('size'), 0.8, 0.8);`, &end)
		require.True(t, end.Hit && end.Inside, "drop after print size: %+v", end)
		drag(t, start, end, func() { wait(t, `root.querySelector('[data-layout-insertion]')`) })
		wait(t, `q('[data-undo-move]')?.parentElement.innerText.includes('not previewed') &&
		  se.getChanges().some(c => c.kind === 'move' && c.preview === 'none')`)
	}
	review("33-unpreviewed-move", "paper", func(t *testing.T) {
		movePaper(t)
		do(t, `q('[data-undo-move]').scrollIntoView({block:'nearest'});`)
		wait(t, `(() => {
		  const undo = q('[data-undo-move]'), style = w.getComputedStyle(undo);
		  return undo.scrollWidth <= undo.clientWidth && undo.scrollHeight <= undo.clientHeight &&
		    undo.offsetHeight === parseFloat(style.lineHeight) + 2 && style.whiteSpace === 'nowrap';
		})()`)
		saveShot(t, "33-unpreviewed-move")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.kind === 'move' && c.preview === 'none')`, 1, &texts.Move)
		require.Contains(t, texts.Move, "not previewed")
	})
	review("34-sourcemap-hint", "headline", func(t *testing.T) {
		do(t, `se.editProperty('letter-spacing','0.03em');`)
		const hint = `q('[data-property-row="letter-spacing"] [data-source-hint]')`
		wait(t, hint+`?.textContent.includes('Turn on CSS source maps')`)
		do(t, hint+`.scrollIntoView({block:'center'});`)
		wait(t, hint+`?.offsetHeight > 0`)
		saveShot(t, "34-sourcemap-hint")
	})

	review("35-review-sheet", "paper", func(t *testing.T) {
		movePaper(t)
		do(t, `se.setSelection([el('headline')]);
		  se.editProperty('letter-spacing','0.05em');
		  se.setSelection([el('noon')]);
		  se.setScope(':hover');
		  se.editProperty('background-color','#fef3c7');`)
		wait(t, `se.getChanges(el('headline')).some(c => c.sourceMap?.kind === 'unmapped' &&
		  c.sourceMap.reason !== 'the source map was still loading')`)
		do(t, `q('#__devtool-style-attach-btn').click();`)
		wait(t, `['#headline · base','#noon · :hover','unmapped','not previewed'].every(
		  text => q('[aria-label="Review changes"]')?.innerText.includes(text))`)
		wait(t, `!q('[data-layout-notice]') && q('[data-review-send]').innerText === 'Attach'`)
		saveShot(t, "35-review-sheet")
		do(t, `q('[data-review-cancel]').click();`)
	})
	review("36-revert-row", "dusk", func(t *testing.T) {
		do(t, `se.editProperty('letter-spacing','0.08em');`)
		var beforeUndo string
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.property === 'letter-spacing' && c.current === '0.08em')`, 1, &beforeUndo)
		do(t, `se.undo();`)
		wait(t, `q('[data-undo-revert]')?.parentElement.innerText.includes('revert: put back letter-spacing')`)
		do(t, `q('[data-undo-revert]').scrollIntoView({block:'nearest'});`)
		saveShot(t, "36-revert-row")
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.kind === 'revert' && c.property === 'letter-spacing')`, 1, &texts.Revert)
		require.Contains(t, texts.Revert, "revert the earlier change")
	})
	review("37-drop-again", "paper", func(t *testing.T) {
		movePaper(t)
		// A list re-render invalidates the original drop anchor.
		do(t, `el('size').replaceWith(el('size').cloneNode(true));
		  q('#__devtool-style-attach-btn').click();
		  q('[data-review-send]').click();`)
		wait(t, `q('[data-drop-again]')?.parentElement.innerText.includes('stale, excluded')`)
		do(t, `q('[data-drop-again]').scrollIntoView({block:'nearest'});`)
		saveShot(t, "37-drop-again")
	})
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 1440)))
	do(t, `el('noon').tabIndex = 0;`)
	review("38-compound-state", "noon", func(t *testing.T) {
		do(t, `se.setScope('mq:(min-width: 1024px) · :hover:focus-visible');
		  se.editProperty('color','#4338ca');
		  q('[data-scope-picker]').click();
		  q('[data-scope-choice=":hover"]').scrollIntoView({block:'start'});
		  q('[data-target-popover] [data-popover-scroll]').scrollTop -= 32;`)
		wait(t, `q('[data-scope-picker]').innerText.includes('@media (min-width: 1024px) · :hover:focus-visible') &&
		  [':hover', ':focus-visible', 'mq:(min-width: 1024px)'].every(value =>
		    inSheet(q('[data-scope-choice="' + value + '"][aria-pressed=true]')))`)
		saveShot(t, "38-compound-state")
		do(t, `q('[data-target-popover] [data-popover-close]').click();`)
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.scope === '@media (min-width: 1024px) · :hover:focus-visible')`, 1, &texts.Compound)
		require.Contains(t, texts.Compound, ":hover:focus-visible")
	})
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1440, 900)))
	review("39-palette-home", "headline", func(t *testing.T) {
		wait(t, `q('[data-palette-more]')?.getAttribute('aria-expanded') === 'false' &&
		  q('[data-palette-home] #__devtool-palette')?.offsetHeight &&
		  q('[data-palette-home]').getBoundingClientRect().top >= q('[data-scope-picker]').getBoundingClientRect().bottom`)
		saveShot(t, "39-palette-home")
	})

	// Two small landscape prints, one for the live card and one for the
	// file drop. Keep both local so image loading needs no extra server.
	do(t, `se.close();
	  const studio = el('studio');
	  studio.hidden = true;
	  const gallery = w.document.createElement('main');
	  gallery.id = 'gallery';
	  gallery.style.cssText = 'margin:64px 96px;font:16px/1.4 system-ui;color:#1e293b';
	  studio.before(gallery);
	  gallery.innerHTML = '<h1>Summer editions</h1><article id="coast"><img alt="Sun over the headland">' +
	    '<h2>Morning tide</h2><p>Archival pigment print on cotton paper</p><strong>30 × 40 cm · $68</strong></article>';
	  const card = el('coast');
	  card.style.cssText = 'width:480px;padding:24px;background:white;border-radius:18px;box-shadow:0 8px 32px #1e293b20';
	  card.querySelector('h2').style.cssText = 'font-size:30px;font-weight:400;margin:16px 0 0';
	  card.querySelector('img').style.cssText = 'width:480px;height:240px;display:block;border-radius:10px';
	  function print(sky, sea, land) {
	    const canvas = w.document.createElement('canvas');
	    canvas.width = 480; canvas.height = 240;
	    const g = canvas.getContext('2d');
	    g.fillStyle = sky;
	    g.fillRect(0,0,480,240);
	    g.fillStyle = '#fff4bf';
	    g.beginPath();
	    g.arc(336,98,53,0,2*Math.PI);
	    g.fill();
	    g.fillStyle = sea;
	    g.fillRect(0,132,480,108);
	    g.fillStyle = land;
	    g.beginPath();
	    g.moveTo(0,65);
	    g.bezierCurveTo(175,110,110,170,410,240);
	    g.lineTo(0,240);
	    g.fill();
	    return canvas.toDataURL('image/png');
	  }
	  card.querySelector('img').src = print('#bae6fd','#22b8ac','#155e75');
	  const data = print('#fb967c','#8871cd','#312e81');
	  const bytes = w.Uint8Array.from(w.atob(data.split(',')[1]), c => c.charCodeAt(0));
	  w.sunset = new w.File([bytes],'sunset.png',{type:'image/png'});
	  w.scrollTo(0,0);`)
	review("40-redesign-open", "coast", func(t *testing.T) {
		t.Cleanup(func() {
			do(t, `ind.togglePanel(false); w.__devtool_board.close();`)
		})
		const spot = `__i.page('__devtool-board-spot')?.shadowRoot`
		const props = `w.document.querySelector('[data-agnt-board]')?.shadowRoot`
		const heading = spot + `?.querySelector('article h2')`
		wait(t, `el('coast').querySelector('img').naturalWidth && !se.pendingAttachments()`)
		do(t, `window.__devtool_indicator_internal.actions.clearAttachments();
		  q('#__devtool-style-design-menu-btn').click();
		  q('#__devtool-style-redesign-btn').click();`)
		wait(t, spot+`?.querySelector('article img')?.naturalWidth &&
		  w.getComputedStyle(el('coast')).display === 'none' &&
		  root.querySelector('#__devtool-board-dock [data-agnt-primary]')?.offsetWidth`)
		viewShot(t, "40-redesign-open")

		p := pointOf(ctx, t, heading, "board heading")
		require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(p.X, p.Y), cdp.MouseClickXY(p.X, p.Y, cdp.ClickCount(2))))
		wait(t, heading+`?.isContentEditable && `+props+`?.querySelector('[aria-label="Edit text"]')?.offsetWidth`)
		// Select within the board shadow tree, independent of the native
		// double-click selection and platform word boundaries.
		do(t, `const range = w.document.createRange(), selection = `+spot+`.getSelection();
		  range.selectNodeContents(`+heading+`);
		  selection.removeAllRanges();
		  selection.addRange(range);`)
		require.NoError(t, cdp.Run(ctx, cdp.KeyEvent("Evening tide")))
		do(t, `const text = `+spot+`.getSelection().focusNode;
		  `+spot+`.getSelection().setBaseAndExtent(text,0,text,'Evening'.length);`)
		ctrl := cdp.KeyModifiers(input.ModifierCtrl)
		require.NoError(t, cdp.Run(ctx, cdp.KeyEvent("b", ctrl)))
		wait(t, heading+`.querySelector('strong')?.textContent.trim() === 'Evening' &&
		  `+props+`.querySelector('[aria-label="Bold"]')?.offsetWidth`)
		viewShot(t, "41-redesign-text")
		require.NoError(t, cdp.Run(ctx, cdp.KeyEvent(kb.Enter, ctrl)))
		wait(t, spot+`?.querySelector('h2:not([contenteditable]) strong')`)
		do(t, `const transfer = new w.DataTransfer();
		  transfer.items.add(w.sunset);
		  `+spot+`.querySelector('article img').dispatchEvent(new w.DragEvent('drop',
		    {dataTransfer:transfer,bubbles:true,cancelable:true}));`)
		wait(t, `w.__devtool_board.current().root.children[0].src?.endsWith('.png') &&
		  `+spot+`?.querySelector('article img')?.naturalWidth === 480`)
		viewShot(t, "42-redesign-image")

		do(t, `const board = w.__devtool_board;
		  board.select(board.current().root.children.find(n => n.tag === 'h2').id);`)
		const colour = props + `?.querySelector('[data-board-inspect] input[aria-label=color]')`
		wait(t, colour+`?.offsetWidth && `+colour+`.placeholder === w.getComputedStyle(`+heading+`).color`)
		do(t, `const field = `+colour+`;
		  field.value = '#6d28d9';
		  field.dispatchEvent(new w.Event('change',{bubbles:true}));`)
		wait(t, props+`?.querySelector('[data-board-inspect]')?.innerText.includes('Editing the redesign board') &&
		  `+colour+`?.value === '#6d28d9' && w.getComputedStyle(`+heading+`).color === 'rgb(109, 40, 217)'`)
		do(t, colour+`.focus();`)
		viewShot(t, "43-redesign-inspect")

		do(t, `root.querySelector('#__devtool-board-dock [data-agnt-primary]').click();`)
		const message = `__i.root().querySelector('#__devtool-message')`
		wait(t, message+`?.offsetHeight && `+message+`.value.includes('redesign the existing component')`)
		evalJSON(ctx, t, "return "+message+".value;", &texts.Redesign)
		do(t, `const composer = `+message+`;
		  composer.dispatchEvent(new Event('input'));
		  composer.scrollTop = 0;`)
		viewShot(t, "44-redesign-message")
		require.Contains(t, texts.Redesign, "#6d28d9")
		require.Contains(t, texts.Redesign, `content "Morning tide" → "<strong>Evening</strong> tide"`)
		require.Contains(t, texts.Redesign, "base color (inherited: ")
	})

	// Load the non-CORS sheet last. Its presence prevents verification of
	// winning rules even for unrelated edits in the earlier reviews.
	do(t, `el('gallery').remove(); el('studio').hidden = false;`)
	review("unreadable-sheet", "frame", func(t *testing.T) {
		css := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/css")
			fmt.Fprint(w, "#frame { font-size: 17px }")
		}))
		defer css.Close()
		do(t, fmt.Sprintf(`const link = w.document.createElement('link');
		  link.rel = 'stylesheet';
		  link.href = %q;
		  w.document.head.append(link);`, css.URL+"/finishing.css"))
		wait(t, `w.getComputedStyle(el('frame')).fontSize === '17px'`)
		do(t, `se.editProperty('font-size','19px');`)
		attach(t, `a.type === 'style-edit' && a.data.changes.some(c => c.source?.unreadableHrefs?.length)`, 1, &texts.Unreadable)
		require.Contains(t, texts.Unreadable, css.URL+"/finishing.css — unverified (sheet not readable)")
	})

	t.Run("split-message", func(t *testing.T) {
		do(t, `se.close();`)
		wait(t, `!se.pendingAttachments()`)
		do(t, `window.__devtool_indicator_internal.actions.clearAttachments();
		  for (const edition of ['dawn','noon','dusk','night']) {
		    const elements = Array.from({length:200}, (_, i) => ({
		      selector:'main > section.collection > article#' + edition + '-' + i + '.print',
		      tag:'article', id:edition + '-' + i, classes:['print','limited-edition'],
		      text:edition + ' series · signed print ' + (i+1) + ' of 200'
		    }));
		    ind.addAttachment('style-edit', {selector:elements[0].selector, elements,
		      selection:{selected:elements.length},
		      changes:[{property:'padding',scope:'inline',original:'12px',current:'24px'}]});
		  }
		  ind.setMessage('Increase the spacing on all four print series.');
		  ind.togglePanel(true);`)
		// Capture the real composer output at the transport boundary.
		var headers []string
		evalJSON(ctx, t, helpers+`
		  const core = window.__devtool_core, send = core.send, headers = [];
		  try {
		    core.send = function(type, data) {
		      if (type !== 'panel_message') return send.apply(this, arguments);
		      headers.push(data.payload.message.split('\n')[0]);
		      return true;
		    };
		    __i.root().querySelector('.__devtool-send').click();
		  } finally { core.send = send; }
		  return headers;`, &headers)
		require.Greater(t, len(headers), 1)
		require.Equal(t, fmt.Sprintf("part 1 of %d", len(headers)), headers[0])
		texts.Split = headers[0]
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
			"\n# Responsive typography on two cards\n"+texts.Widths+
			"\n# Desktop hover rule\n"+texts.Combined+
			"\n# Curved path clip\n"+texts.Path+
			"\n# Blend mode\n"+texts.Blend+
			"\n# OKLCH colour\n"+texts.Colour+
			"\n# Pasted styles\n"+texts.Paste+
			"\n# Heading text\n"+texts.Text+
			"\n# Auto-fill tracks\n"+texts.Repeat+
			"\n# Move without preview\n"+texts.Move+
			"\n# Cross-origin stylesheet\n"+texts.Unreadable+
			"\n# Automatic revert after Attach\n"+texts.Revert+
			"\n# Desktop hover and keyboard focus\n"+texts.Compound+
			"\n# Redesign handoff\n"+texts.Redesign+
			"\n# Split message header\n"+texts.Split+"\n"), 0o644))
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
        area(w.innerWidth-b.width,w.innerHeight-8-h,h)) + b.width;`, &optimal)
	require.True(t, optimal, "grid panel should minimize overlap")
	var visible []string
	evalJSON(ctx, t, `return Array.from(__i.croot().querySelectorAll(
      '[data-quick-toggle],[data-palette-home],#__devtool-palette,[data-transform-handle],[data-layout-move-grip]'))
      .filter(n => n.getClientRects().length).map(n => n.id || n.outerHTML.slice(0, 80));`, &visible)
	require.Empty(t, visible, "the sheet should hide the quick row and handles")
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

	realClick(ctx, t, pointOf(ctx, t, `__i.panel().querySelector('[data-grid-areas-editor] [data-popover-close]')`, "Close"))
	// Restoring a low saved placement can leave only the Quick disclosure.
	var collapsed bool
	evalJSON(ctx, t, `return !!__i.panel().querySelector('[data-quick-toggle][aria-expanded=false]')?.offsetHeight;`, &collapsed)
	if collapsed {
		realClick(ctx, t, pointOf(ctx, t, `__i.panel().querySelector('[data-quick-toggle]')`, "Quick"))
	}
	require.NoError(t, cdp.Run(ctx, cdp.Poll(`__i.panel().querySelector('[data-palette-home] #__devtool-palette').getClientRects().length > 0`, nil)))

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
