//go:build chromee2e

package proxy

// Real-browser bounds of every style-editor popover: the font picker, the
// unit menu, and the shadow, gradient and grid editors open inside the
// panel's content box, never over the panel's title bar or Edit menu and
// never outside the panel or the viewport. Each is opened with a real mouse
// click (mousedown focus, scrollIntoView and any re-render run as they do
// for a user) with the panel pinned high, in the middle and low, and the
// trigger row scrolled to the top, middle and bottom of the content box, and
// once from a folded section by a script click (the API and shortcut path,
// where the trigger has no box until it is revealed).
// jsdom has no layout, so this is only proven here.

import (
	"context"
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/input"
	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

const popoverBoundsPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Popover fixture</title><style>
  body { margin: 0; padding: 40px; font-family: sans-serif; }
  #grid { display: grid; grid-template-columns: 1fr 2fr; grid-template-areas: "left right" "bottom bottom"; gap: 8px; width: 420px; padding: 12px;
    background: linear-gradient(90deg, #fde68a, #a7f3d0); box-shadow: 0 2px 6px rgba(0,0,0,.3);
    font-size: 18px; font-weight: 600; filter: blur(0.5px) saturate(120%) hue-rotate(15deg); transform: rotate(1deg);
    transition: opacity 200ms ease; }
</style></head><body>
<div id="grid"><div>One</div><div>Two</div><div>Three</div><div>Four</div></div>
</body></html>`

type popoverRect struct {
	Kind    string             `json:"kind"`
	Case    string             `json:"case"`
	Opened  bool               `json:"opened"`
	Mode    string             `json:"mode"`
	Menu    map[string]float64 `json:"menu"`
	Content map[string]float64 `json:"content"`
	Panel   map[string]float64 `json:"panel"`
	Header  float64            `json:"header"`
	Problem string             `json:"problem"`
}

// One case: pin the panel, scroll the trigger to a spot, click it for real,
// then measure. "folded" opens it from a folded section with a
// script click, as the API, shortcuts and the screenshot test do.
const popoverPrepJS = `
var cw = __i.cw(), se = cw.__devtool_style_editor, p = __i.panel();
var btn = p.querySelector(%q);
if (!btn) return {missing: true};
var content = p.querySelector('#__devtool-style-content');
var row = btn.closest('[data-property-row]') || btn;
var want = %q;
// A title-bar trigger has no section or scroll position: one case is enough.
if (!content.contains(btn) && want !== 'top') return {x: -2, y: -2, hit: true, inside: true};
var chain = []; for (var n = row; n && n !== content; n = n.parentElement) chain.push(n);
if (want === 'folded') {
  // The trigger's section is folded (and its row may sit in the hidden
  // defaults): the popover is opened the way the API and shortcuts do,
  // with a click on a button that has no box yet.
  var sect = chain[chain.length - 1];
  var header = sect && sect.firstElementChild, body = sect && sect.lastElementChild;
  if (header && body && body.style.display !== 'none') header.click();
  var boxless = btn.getBoundingClientRect().height === 0;
  btn.click();
  return {x: -1, y: -1, hit: boxless, inside: false};
}
// Open what holds the trigger, the way a user would (section header, Show all).
for (var i = chain.length - 1; i >= 0; i--) { if (chain[i].style && chain[i].style.display === 'none' && chain[i].__devtoolReveal) chain[i].__devtoolReveal(); }
var cr = content.getBoundingClientRect(), rr = row.getBoundingClientRect();
var target = want === 'top' ? cr.top + 4 : want === 'bottom' ? cr.bottom - rr.height - 4 : cr.top + (cr.height - rr.height) / 2;
content.scrollTop += rr.top - target;
var b = btn.getBoundingClientRect();
var pt = __i.toShell(b.left + b.width / 2, b.top + b.height / 2);
return {x: pt.x, y: pt.y, hit: true, inside: true};`

// Where the trigger is now (shell pixels) and whether a press there reaches it.
const popoverWhereJS = `
var p = __i.panel(), btn = p.querySelector(%q);
var b = btn.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
var hit = __i.croot().elementFromPoint(x, y);
var pt = __i.toShell(x, y);
return {x: pt.x, y: pt.y, hit: !!(hit && (hit === btn || btn.contains(hit))), inside: true};`

const popoverMeasureJS = `
var p = __i.panel(), cw = __i.cw();
var m = p.querySelector(%q) || __i.croot().querySelector(%q);
var content = p.querySelector('#__devtool-style-content');
function rect(el) { var r = el.getBoundingClientRect(); return {l: r.left, t: r.top, r: r.right, b: r.bottom}; }
var out = {kind: %q, case: %q, opened: !!m};
if (!m) return out;
out.mode = m.getAttribute('data-menu-mode') || '';
out.menu = rect(m); out.content = rect(content); out.panel = rect(p);
out.header = content.getBoundingClientRect().top;
var mr = out.menu, cr = out.content, pr = out.panel, e = 0.5;
var problems = [];
// A sheet intentionally covers its trigger, but the row must remain in
// the scrollport as Quick and the box model change size underneath it.
var trigger = p.querySelector(%q);
if (content.contains(trigger)) {
  var row = rect(trigger.closest('[data-property-row]') || trigger);
  if (row.b <= row.t || row.t < cr.t - e || row.b > cr.b + e)
    problems.push('anchor row outside content ' + JSON.stringify(row));
}
Array.prototype.forEach.call(m.querySelectorAll('button'), function(button) {
  if (!button.getClientRects().length || button.hasAttribute('data-cascade-rule')) return;
  if (button.querySelector('[data-font-sample]')) {
    if (Math.abs(button.getBoundingClientRect().height - 32) > e) problems.push('family row must be 32px');
  }
  if (button.hasAttribute('data-font-weight')) {
    var size = button.getBoundingClientRect();
    if (size.width < 24 || size.height < 24 || parseFloat(cw.getComputedStyle(button).fontSize) < 12)
      problems.push('undersized weight ' + button.textContent);
  }
  // A label may contain several spans. Their text rectangles must share
  // a line even when the button grew tall enough to fit a second line.
  var doc = button.ownerDocument, walker = doc.createTreeWalker(button, 4);
  var range = doc.createRange(), node, top = -Infinity, bottom = Infinity;
  while ((node = walker.nextNode())) {
    if (!node.data.trim()) continue;
    range.selectNodeContents(node);
    var boxes = range.getClientRects();
    for (var i = 0; i < boxes.length; i++) {
      if (!boxes[i].width || !boxes[i].height) continue;
      // Ignore the outer quarters: adjacent lines can overlap by a pixel.
      top = Math.max(top, boxes[i].top + boxes[i].height / 4);
      bottom = Math.min(bottom, boxes[i].bottom - boxes[i].height / 4);
    }
  }
  if (button.scrollHeight > button.clientHeight + 1 || top >= bottom)
    problems.push('wrapped or overflowing button ' + (button.textContent || button.title) +
      ' (scrollHeight ' + button.scrollHeight + ', clientHeight ' + button.clientHeight + ')');
});
if (m.hasAttribute('data-gradient-editor')) {
  var summary = p.querySelector('[data-compound-summary="background-image"]');
  var label = summary && summary.lastElementChild;
  var layer = m.querySelector('[data-gradient-tab]');
  [label, layer].forEach(function(el, i) {
    if (!el || !el.clientWidth || el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
      problems.push('clipped gradient ' + (i ? 'tab' : 'summary') + (el ?
        ' ' + el.scrollWidth + 'x' + el.scrollHeight + ' in ' + el.clientWidth + 'x' + el.clientHeight : ' missing'));
  });
}
function checkFade(body, edge, expected) {
  var fade = body.parentNode.querySelector('[data-fade-edge="' + edge + '"]');
  if (!fade) { problems.push('missing ' + edge + ' fade'); return; }
  var f = rect(fade), bounds = rect(body), style = cw.getComputedStyle(fade);
  var visible = f.b > f.t && f.r > f.l && style.visibility === 'visible' &&
    style.opacity !== '0' && style.backgroundImage !== 'none' && style.pointerEvents === 'none' &&
    Math.abs(f.b - f.t - 20) < e && cw.getComputedStyle(body).scrollbarWidth === 'thin' &&
    f.t >= bounds.t - e && f.b <= bounds.b + e &&
    Math.abs(edge === 'top' ? f.t - bounds.t : f.b - bounds.b) <= e;
  if (visible !== expected) problems.push(edge + ' fade visible=' + visible + ', expected=' + expected);
}
if (!m.matches('[data-unit-menu],[data-select-matching-chooser]')) {
  if (out.mode !== 'sheet' || ['t','l','r','b'].some(function(k) { return !(k === 'b' && m.hasAttribute('data-cascade-popover')) && Math.abs(mr[k]-cr[k]) > e; }))
    problems.push('editor does not fill the content box');
  var close = m.querySelector('[data-popover-close]');
  if (!close || !close.getClientRects().length || m.querySelector('[data-menu-back]'))
    problems.push('expected header Close only');
  var body = m.querySelector('[data-popover-scroll]');
  if (!body || !body.clientHeight) problems.push('missing scroll body');
  else {
    checkFade(body, 'bottom', body.scrollHeight - body.scrollTop > body.clientHeight + 1);
    checkFade(body, 'top', body.scrollTop > 1);
    body.scrollTop = body.scrollHeight;
    body.dispatchEvent(new cw.Event('scroll'));
    checkFade(body, 'top', body.scrollHeight > body.clientHeight + 1);
    checkFade(body, 'bottom', false);
  }
}
if (m.hasAttribute('data-cascade-popover')) {
  var rules = p.querySelector('[data-cascade-button="font-size"]');
  var r = rect(rules), value = rect(rules.previousElementSibling);
  if (rules.textContent !== 'Rules' || r.b-r.t !== 24 || r.t >= value.b || r.b <= value.t)
    problems.push('Rules must share the value line at 24px');
}
if (m.hasAttribute('data-grid-areas-editor')) {
  var footer = m.querySelector('[data-area-footer]');
  var css = footer.querySelector('[data-editor-css]');
  if (!css || !css.firstChild || !css.querySelector('input') || footer.querySelector('[data-area-assign]'))
    problems.push('expected CSS only on Areas');
  else {
    var range = css.ownerDocument.createRange();
    range.selectNodeContents(css.firstChild);
    if (range.getClientRects().length !== 1 || rect(css.querySelector('input')).r > rect(footer).r + e)
      problems.push('CSS caption wraps or field overflows');
  }
  m.querySelector('[data-area-tab="Children"]').click();
  var children = m.querySelectorAll('[data-area-child-row]');
  if (children.length !== 4) problems.push('expected four children');
  var visible = rect(body);
  if (visible.b > rect(footer).t + e) problems.push('scroll body extends under the footer');
  Array.prototype.forEach.call(children, function(row, i) {
    body.scrollTop += rect(row).t - visible.t - 12;
    if (i === children.length - 1) body.scrollTop = body.scrollHeight;
    var child = rect(row);
    if (child.b <= child.t || child.t < visible.t - e || child.b > visible.b + e ||
        child.l < visible.l - e || child.r > visible.r + e)
      problems.push('child ' + i + ' clipped: ' + JSON.stringify({row: child, body: visible}));
  });
  var assign = footer.querySelector('[data-area-assign]');
  if (!assign || footer.querySelector('[data-editor-css]')) problems.push('expected Assign only on Children');
  else {
    var b = rect(assign);
    if (b.b <= b.t || b.r <= b.l || b.t < cr.t - e || b.b > cr.b + e || b.l < cr.l - e || b.r > cr.r + e)
      problems.push('Assign children outside the content box: ' + JSON.stringify(b));
  }
}
if (mr.t < cr.t - e) problems.push('top ' + mr.t.toFixed(1) + ' above the content box ' + cr.t.toFixed(1) + ' (over the title bar / Edit menu)');
if (mr.b > cr.b + e) problems.push('bottom ' + mr.b.toFixed(1) + ' below the content box ' + cr.b.toFixed(1));
if (m.hasAttribute('data-unit-menu')) {
  if (mr.l < cr.l - e || mr.r > cr.r + e || mr.r - mr.l < 72 - e || mr.r - mr.l > 96 + e)
    problems.push('unit menu must fit inside the content box at 72–96px');
} else if (Math.abs(mr.l - cr.l) > 1 || Math.abs(mr.r - cr.r) > 1) problems.push('edges differ from the content box by more than 1px');
if (mr.l < pr.l - e || mr.r > pr.r + e) problems.push('outside the panel horizontally');
if (mr.t < -e || mr.l < -e || mr.b > cw.innerHeight + e || mr.r > cw.innerWidth + e) problems.push('outside the viewport');
if (mr.b - mr.t < 20) problems.push('collapsed height ' + (mr.b - mr.t));
out.problem = problems.join('; ');
return out;`

func TestE2E_Inspect_PopoversStayInThePanel(t *testing.T) {
	kinds := []struct{ kind, button, popover string }{
		{"font picker", `[data-property-control="font-family"] [data-font-button]`, `[data-font-picker]`},
		{"unit menu", `[data-property-row="font-size"] [data-unit-button]`, `[data-unit-menu]`},
		{"cascade", `[data-cascade-button="font-size"]`, `[data-cascade-popover]`},
		{"shadow editor", `[data-shadow-button]`, `[data-shadow-editor]`},
		{"gradient editor", `[data-gradient-button]`, `[data-gradient-editor]`},
		{"grid editor", `[data-grid-button]`, `[data-grid-editor]`},
		{"grid areas", `[data-grid-areas-button]`, `[data-grid-areas-editor]`},
		{"select matching", `[data-select-matching]`, `[data-select-matching-chooser]`},
		{"filter editor", `[data-property-control="filter"] [data-filter-button]`, `[data-filter-editor]`},
		{"transform editor", `[data-property-control="transform"] [data-transform-button]`, `[data-transform-editor]`},
		{"motion editor", `[data-property-control="transition"] [data-motion-button]`, `[data-motion-editor]`},
	}
	for _, vp := range []struct {
		name string
		w, h int64
	}{{"1280x800", 1280, 800}, {"1280x600", 1280, 600}} {
		t.Run(vp.name, func(t *testing.T) {
			ctx := startInspectFixture(t, vp.w, vp.h, popoverBoundsPage, "grid")
			var failures []string
			measured := 0
			for _, pin := range []struct {
				name string
				y    int64
			}{{"high", 8}, {"middle", vp.h / 4}, {"low", vp.h / 2}} {
				for _, k := range kinds {
					for _, spot := range []string{"top", "middle", "bottom", "folded"} {
						var ignored any
						require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
						  var cw = __i.cw(), se = cw.__devtool_style_editor;
						  if (se.isOpen()) se.close();
						  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x: 760, y: %d, w: 360}));
						  se.open(cw.document.getElementById('grid'));
						})()`, pin.y), &ignored), cdp.Sleep(300*time.Millisecond)))
						var pt *hitPoint
						evalJSON(ctx, t, fmt.Sprintf(popoverPrepJS, k.button, spot), &pt)
						require.NotNil(t, pt)
						if pt.X == 0 && pt.Y == 0 {
							failures = append(failures, k.kind+": no trigger "+k.button)
							continue
						}
						if pt.X == -2 {
							continue
						}
						if spot == "folded" {
							// Opened by the script itself; the premise is a trigger with no box.
							if !pt.Hit {
								failures = append(failures, k.kind+" "+pin.name+": premise: the folded trigger still had a box")
							}
						} else {
							// Hover first, as a user does; a trigger that moves under the
							// pointer on hover is a defect of its own.
							require.NoError(t, cdp.Run(ctx, cdp.MouseEvent(input.MouseMoved, pt.X, pt.Y), cdp.Sleep(200*time.Millisecond)))
							var now *hitPoint
							evalJSON(ctx, t, fmt.Sprintf(popoverWhereJS, k.button), &now)
							if math.Abs(now.X-pt.X) > 1 || math.Abs(now.Y-pt.Y) > 1 {
								failures = append(failures, fmt.Sprintf("%s %s/%s: the trigger moved under the pointer on hover from (%.0f,%.0f) to (%.0f,%.0f)", k.kind, pin.name, spot, pt.X, pt.Y, now.X, now.Y))
							}
							if !now.Hit {
								failures = append(failures, fmt.Sprintf("%s %s/%s: a click at the trigger's centre does not reach it", k.kind, pin.name, spot))
							}
							realClick(ctx, t, *now)
						}
						require.NoError(t, cdp.Run(ctx, cdp.Sleep(250*time.Millisecond)))
						name := pin.name + "/" + spot
						var got popoverRect
						evalJSON(ctx, t, fmt.Sprintf(popoverMeasureJS, k.popover, k.popover, k.kind, name, k.button), &got)
						if !got.Opened {
							failures = append(failures, fmt.Sprintf("%s %s: did not open", k.kind, name))
							continue
						}
						measured++
						t.Logf("%s %s: mode %s menu %v content %v", k.kind, name, got.Mode, got.Menu, got.Content)
						if got.Problem != "" {
							failures = append(failures, fmt.Sprintf("%s %s (mode %s): %s menu=%v content=%v", k.kind, name, got.Mode, got.Problem, got.Menu, got.Content))
						}
					}
				}
			}
			require.Greater(t, measured, 30, "popovers measured")
			require.Empty(t, failures, "popovers outside the panel's content box")
		})
	}
}

// TestE2E_Inspect_FontPickerOpenedFromAHiddenRow is the case the 2026-12-17
// review screenshots showed: the heading's font-family row sat among the
// hidden defaults ("Show all"), the picker was opened by a script click, and
// it was placed against the hidden button's 0x0 box at the top of the
// window, over the page and above the panel. It must open inside the panel's
// content box, with the row revealed.
func TestE2E_Inspect_FontPickerOpenedFromAHiddenRow(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 900, shotsPage, "grid")
	var got struct {
		Hidden  bool               `json:"hidden"`
		Opened  bool               `json:"opened"`
		Menu    map[string]float64 `json:"menu"`
		Content map[string]float64 `json:"content"`
		Visible bool               `json:"visible"`
	}
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
	  var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
	  se.open(cw.document.getElementById('title'));
	})()`, &ignored), cdp.Sleep(400*time.Millisecond)))
	evalJSON(ctx, t, `
	  var p = __i.panel(), row = p.querySelector('[data-property-row="font-family"]');
	  var b = row && row.querySelector('[data-font-button]');
	  if (!b) return {};
	  // Typography starts open on headings. Fold it to exercise a boxless anchor.
	  var header = row.closest('[data-section]').firstElementChild;
	  if (header.getAttribute('aria-expanded') === 'true') header.click();
	  var hidden = b.getBoundingClientRect().height === 0;
	  row.scrollIntoView({block: 'center'}); b.click();
	  var m = p.querySelector('[data-font-picker]'), c = p.querySelector('#__devtool-style-content');
	  function rect(el) { var r = el.getBoundingClientRect(); return {l: r.left, t: r.top, r: r.right, b: r.bottom}; }
	  return {hidden: hidden, opened: !!m, menu: m ? rect(m) : null, content: rect(c), visible: b.getBoundingClientRect().height > 0};`, &got)
	require.True(t, got.Hidden, "premise: the folded font-family button has no box")
	require.True(t, got.Opened, "the picker opened")
	require.True(t, got.Visible, "opening the picker revealed its row")
	require.GreaterOrEqual(t, got.Menu["t"], got.Content["t"]-0.5, "picker top %v inside the content box %v", got.Menu, got.Content)
	require.LessOrEqual(t, got.Menu["b"], got.Content["b"]+0.5, "picker bottom %v inside the content box %v", got.Menu, got.Content)
	require.GreaterOrEqual(t, got.Menu["l"], got.Content["l"]-0.5)
	require.LessOrEqual(t, got.Menu["r"], got.Content["r"]+0.5)
}

// TestE2E_Inspect_EditorsOpenOnTransitionedProperties: a property with a
// CSS transition (box-shadow, transform and filter on a card that animates
// its hover state, as most design systems do) still opens its visual
// editor. The editors' probe wrote a sentinel and read the computed value
// back; with a transition the computed value was still the start value, so
// the probe refused with "this property cannot be previewed on this
// element". The probe pauses transitions and leaves the element's inline
// style exactly as it was.
func TestE2E_Inspect_EditorsOpenOnTransitionedProperties(t *testing.T) {
	page := `<!doctype html><html><head><style>
	  #card { width: 240px; height: 80px; margin: 40px; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.3);
	    transform: rotate(0deg) scale(1); filter: saturate(100%);
	    transition: box-shadow 300ms ease, transform 300ms ease-out, filter 200ms linear; }
	</style></head><body><div id="card" style="color: red">Card</div></body></html>`
	ctx := startInspectFixture(t, 1280, 800, page, "card")
	for _, c := range []struct{ prop, button, popover string }{
		{"box-shadow", "[data-shadow-button]", "[data-shadow-editor]"},
		{"transform", "[data-transform-button]", "[data-transform-editor]"},
		{"filter", "[data-filter-button]", "[data-filter-editor]"},
	} {
		var ignored any
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
		  var cw = __i.cw(), se = cw.__devtool_style_editor; if (se.isOpen()) se.close();
		  se.open(cw.document.getElementById('card'));
		  var row = __i.panel().querySelector('[data-property-row="%s"]'); var b = row && row.querySelector('%s');
		  if (b) b.click();
		})()`, c.prop, c.button), &ignored)))
		err := cdp.Run(ctx, cdp.Poll(fmt.Sprintf(`!!__i.panel().querySelector('%s')`, c.popover), nil, cdp.WithPollingTimeout(10*time.Second)))
		var notice, style string
		evalJSON(ctx, t, fmt.Sprintf(`var row = __i.panel().querySelector('[data-property-row="%s"]');
		  var n = row && row.querySelector('small'); return n ? n.textContent : '';`, c.prop), &notice)
		evalJSON(ctx, t, `return __i.page('card').getAttribute('style');`, &style)
		require.NoError(t, err, "%s editor opened on a transitioned property (row notice %q)", c.prop, notice)
		require.Equal(t, "color: red", style, "%s: the probe left the inline style attribute byte for byte", c.prop)
	}
}

// A DOM Range on an input itself measures no text. Ask Chrome for the
// native editor's shadow root so both measurements use rendered glyphs.
func TestE2E_Inspect_FilterUnitBaselines(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, popoverBoundsPage, "grid")
	const fields = `__i.panel().querySelectorAll('[data-filter-editor] [data-filter-field]')`
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
	  var cw = __i.cw(), se = cw.__devtool_style_editor;
	  if (se.isOpen()) se.close();
	  se.open(cw.document.getElementById('grid'));
	  __i.panel().querySelector('[data-property-control="filter"] [data-filter-button]').click();
	  })()`, nil), cdp.Poll(fields+".length === 3", nil, cdp.WithPollingTimeout(10*time.Second))))
	for i, unit := range []string{"px", "%", "deg"} {
		// Inactive layer cards collapse to a summary: open this one first.
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
		  var f = %s[%d], c = f && f.closest('[data-ui-kit=card]');
		  var t = c && c.querySelector('[aria-expanded="false"]'); if (t) t.click(); })()`, fields, i), nil),
			cdp.Poll(fmt.Sprintf(`!!(%s[%d] && %s[%d].offsetParent)`, fields, i, fields, i), nil, cdp.WithPollingTimeout(5*time.Second))))
		var field *runtime.RemoteObject
		var bottoms []float64
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf("%s[%d]", fields, i), &field), cdp.ActionFunc(func(ctx context.Context) error {
			node, err := dom.DescribeNode().WithObjectID(field.ObjectID).WithDepth(1).WithPierce(true).Do(ctx)
			if err != nil {
				return err
			}
			if len(node.ShadowRoots) == 0 {
				return fmt.Errorf("missing native input text for %s", unit)
			}
			root, err := dom.ResolveNode().WithBackendNodeID(node.ShadowRoots[0].BackendNodeID).Do(ctx)
			if err != nil {
				return err
			}
			return cdp.CallFunctionOn(`function(unit) {
			    var doc = this.ownerDocument, input = this.host;
			    var suffix = input.closest('[data-ui-kit=field]').querySelector('[data-ui-kit=suffix]');
			    if (!suffix || suffix.textContent !== unit) throw Error('Missing suffix ' + unit);
			    function bottom(root) {
			      var walker = doc.createTreeWalker(root, 4), text;
			      while ((text = walker.nextNode())) {
			        var range = doc.createRange();
			        range.selectNodeContents(text);
			        var r = range.getBoundingClientRect();
			        if (r.height && r.width) return r.bottom;
			      }
			      throw Error('Missing rendered text for ' + unit);
			    }
			    return [bottom(this), bottom(suffix)];
			  }`, &bottoms, func(p *runtime.CallFunctionOnParams) *runtime.CallFunctionOnParams {
				return p.WithObjectID(root.ObjectID)
			}, unit).Do(ctx)
		})))
		require.Len(t, bottoms, 2)
		require.InDelta(t, bottoms[0], bottoms[1], 1, "filter %s input and suffix text bottoms", unit)
	}
}

func TestE2E_Inspect_BoxLabelsAndPalette(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, popoverBoundsPage, "grid")
	var ignored any
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
	  var cw = __i.cw();
	  cw.__devtool_style_editor.open(cw.document.getElementById('grid'));
	})()`, &ignored), cdp.Sleep(300*time.Millisecond)))
	var problems []string
	evalJSON(ctx, t, `
	  var p = __i.panel(), problems = [];
	  var toggle = p.querySelector('[data-box-toggle]');
	  if (toggle.offsetHeight) toggle.click();
	  [320, 360, 400, 480, 560].forEach(function(w) {
	    p.style.width = w + 'px';
	    ['margin', 'border', 'padding'].forEach(function(name) {
	      var label = p.querySelector('[data-box-label="' + name + '"]');
	      var value = p.querySelector('[data-box-top="' + name + '"]');
	      var l = label.getBoundingClientRect(), v = value.getBoundingClientRect();
	      var region = label.parentNode.getBoundingClientRect();
	      if (!l.width || !v.width || (l.right > v.left && v.right > l.left && l.bottom > v.top && v.bottom > l.top))
	        problems.push(w + ' ' + name + ' missing or overlapping value');
	      if (Math.abs(v.left + v.right - region.left - region.right) > 1)
	        problems.push(w + ' ' + name + ' off centre');
	    });
	  });
	  var cw = __i.cw(), content = p.querySelector('#__devtool-style-content');
	  p.style.width = '360px';
	  var unit = content.querySelector('[data-property-row="padding"] [data-unit-button]');
	  Array.from(content.querySelectorAll('[data-section]')).forEach(function(section) {
	    section.setExpanded(section.contains(unit));
	  });
	  content.scrollTop = 60;
	  unit.click();
	  var bounds = content.getBoundingClientRect();
	  if (!p.querySelector('[data-unit-menu]')) problems.push('padding unit menu missing');
	  Array.from(content.querySelectorAll('[data-box-label]')).forEach(function(label) {
	    var box = label.getBoundingClientRect();
	    if (box.top < bounds.top || box.bottom > bounds.bottom) problems.push('clipped ' + label.textContent + ' ' + [box.top, bounds.top, bounds.bottom, content.scrollTop, unit.getBoundingClientRect().bottom]);
	  });
	  p.dispatchEvent(new cw.PointerEvent('pointerdown', {bubbles:true, composed:true}));
	  p.focus({preventScroll:true});
	  if (cw.getComputedStyle(p).outlineStyle !== 'none') problems.push('pointer focus outline');
	  var bank = __i.croot().querySelector('[data-palette-bank]');
	  if (!bank || !bank.closest('[data-palette-home]') || bank.clientWidth > p.clientWidth ||
          bank.scrollWidth > bank.clientWidth) problems.push('quick row missing or outside the panel');
	  else {
	    p.querySelector('[data-palette-more]').click();
	    var trash = bank.querySelector('[data-palette-ctl="delete"] button').getBoundingClientRect();
	    var opacity = bank.querySelector('[data-palette-ctl="opacity"] input').getBoundingClientRect();
	    if (trash.width !== 24 || trash.height !== 24 || trash.top >= opacity.bottom || trash.bottom <= opacity.top)
	      problems.push('trash size or alignment');
	  }
	  return problems;`, &problems)
	require.Empty(t, problems)
}

func TestE2E_Inspect_PaletteRows(t *testing.T) {
	const page = `<!doctype html><style>#box{display:flex;gap:10px}#box::before{content:"test"}</style>
	  <div id="box"><div>Item</div></div>`
	s := inspectScenario{t, startInspectFixture(t, 1280, 900, page, "box")}
	s.check(`se.open(el('box')); return true;`)
	s.wait(`return visible('[data-palette-more]','More');`)
	s.check(`const panel = __i.panel(), bank = panel.querySelector('[data-palette-bank]');
	  if (visible('[data-palette-ctl=gap]', '') || visible('[data-style-clipboard]', '')) return false;
	  return [320,360,560].every(width => {
	    panel.style.width = width+'px';
	    const tools = panel.querySelector('[data-quick-tools]').getBoundingClientRect();
	    const fields = Array.from(bank.querySelectorAll('input,select,button')).filter(n => n.offsetWidth);
	    return bank.scrollWidth <= bank.clientWidth && fields.length > 0 && bank.offsetHeight < 60 &&
	      fields.every(node => node.getBoundingClientRect().right <= tools.left);
	  });`)
	s.check(`root.querySelector('[data-style-overflow]').click();
	  return visible('[data-style-clipboard=Copy]', 'Copy styles') && visible('[data-style-clipboard=Paste]', 'Paste styles');`)
	s.check(`root.querySelector('[data-style-overflow]').click();
	  __i.panel().style.width = '320px';
	  root.querySelector('[data-palette-more]').click();
	  const bank = root.querySelector('[data-palette-bank]');
	  return bank.scrollWidth <= bank.clientWidth && visible('[data-palette-ctl=gap]', 'gap') && visible('[data-align-trigger]', '');`)
	s.wait(`const p = __i.panel(), content = root.querySelector('#__devtool-style-content');
	  return content.getBoundingClientRect().top - p.getBoundingClientRect().top <= p.offsetHeight * 0.4 + 1;`)
	s.check(`se.setScope('::before');
	  return !visible('[data-style-actions]', '') && !visible('[data-palette-float]', '');`)
	s.check(`se.setScope('base'); return true;`)
	s.wait(`return visible('[data-style-actions]', '') && visible('[data-palette-float]', '');`)
}

func TestE2E_Inspect_QuickAtZoom(t *testing.T) {
	ctx := startInspectPageWith(t, 1920, 1080, "1.5", true, inspectScreenshotPage(), "cover", 60*time.Second)
	s := inspectScenario{t, ctx}
	s.check(`cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:cw.innerWidth-340,y:10,w:320}));
	  se.open(el('c1')); return true;`)
	s.wait(`return __i.panel().hasAttribute('data-compact-box');`)
	s.wait(`const p = __i.panel(), box = p.querySelector('[data-box-toggle]');
	  const content = p.querySelector('#__devtool-style-content').getBoundingClientRect();
	  const rowVisible = Array.from(p.querySelectorAll('[data-property-row]')).some(row => {
	    const r = row.getBoundingClientRect();
	    return r.height && r.top >= content.top && r.bottom <= content.bottom;
	  });
	  if (!rowVisible) return false;
	  return p.offsetWidth === 320 && visible('[data-quick-toggle]','Quick ▸') && !visible('[data-palette-more]', '') &&
	    box.offsetHeight && box.getBoundingClientRect().bottom - p.getBoundingClientRect().top <= p.offsetHeight * .4 + 1;`)
	s.check(`root.querySelector('[data-quick-toggle]').click();
	  return visible('[data-palette-more]', 'More') && visible('[data-style-overflow]', '');`)
	shot := inspectShot{"unit-menu", "c1", `[data-property-row="padding"] [data-unit-button]`, "[data-unit-menu]"}
	require.NotEmpty(t, captureInspectShot(t, ctx, 320, shot))
	s.wait(`const content = root.querySelector('#__devtool-style-content').getBoundingClientRect();
	  const unit = root.querySelector('[data-property-row="padding"] [data-unit-button]').getBoundingClientRect();
	  return unit.height && unit.top >= content.top && unit.bottom <= content.bottom && visible('[data-unit-menu]', 'px');`)
}

func TestE2E_Inspect_UnitMenuAfterResize(t *testing.T) {
	ctx := startInspectFixture(t, 1440, 1000, shotsPage, "c1")
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.cw().__devtool_style_editor.open(__i.cw().document.getElementById('c1'))`, nil),
		cdp.Poll(`!!__i.panel()?.querySelector('[data-property-row="padding"] [data-unit-button]')`, nil),
		cdp.Evaluate(`__i.panel().querySelector('[data-property-row="padding"] [data-unit-button]').click()`, nil),
		cdp.Poll(`!!__i.panel().querySelector('[data-unit-menu]')`, nil)))
	for _, width := range []int64{1024, 1440} {
		require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(width, 1000),
			cdp.Poll(fmt.Sprintf(`(function(){
			  var w = __i.cw(), p = __i.panel(), box = p.getBoundingClientRect();
			  var card = w.document.getElementById('c1').getBoundingClientRect();
			  if (w.innerWidth !== %d || box.left < card.right || box.right > w.innerWidth ||
			      w.innerWidth - box.right > 24) return false;
			  var m = p.querySelector('[data-unit-menu]');
			  var b = p.querySelector('[data-property-row="padding"] [data-unit-button]');
			  if (!m) return b.getAttribute('aria-expanded') === 'false';
			  var menu = m.getBoundingClientRect(), button = b.getBoundingClientRect();
			  return menu.width > 0 && menu.height > 0 && menu.left >= box.left && menu.right <= box.right &&
			    menu.top >= box.top && menu.bottom <= box.bottom && Math.abs(menu.right - button.right) < 1 &&
			    Math.min(Math.abs(menu.top - button.bottom), Math.abs(menu.bottom - button.top)) <= 3;
			})()`, width), nil)))
	}
}

func TestE2E_Inspect_ExclusiveHandles(t *testing.T) {
	const page = `<!doctype html><style>
	#layout { margin:60px; width:360px; display:grid; grid-template-columns:180px 180px; grid-template-rows:140px }
	#item { grid-column:1 / 3; grid-row:1 / 2; background:teal }
	</style><div id="layout"><div id="item">Item</div></div>`
	ctx := startInspectFixture(t, 1280, 800, page, "item")
	const generic = `(function() {
	  const root = __i.croot(), visible = n => n && n.getClientRects().length;
	  if (!visible(root.querySelector('[data-selection-outline]'))) return -1;
	  return [...root.querySelectorAll('[data-transform-handle],[data-layout-move-grip]')].filter(visible).length;
	})()`
	for _, tc := range []struct{ name, style, trigger, special string }{
		{"placement", "", "[data-grid-place-button=grid-column]", "[data-grid-place-handle]"},
		{"clip", "clip-path:polygon(0% 0%,50% 0%,100% 20%,100% 80%,80% 100%,20% 100%,0% 80%,0% 20%)", "[data-clip-button]", "[data-clip-handle]"},
		{"rotation", "transform:rotateY(28deg)", "[data-property-control=transform] [data-transform-button]", "[data-rotation-ring]"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(fmt.Sprintf(`(function(){
				  const w = __i.cw(), se = w.__devtool_style_editor, el = w.document.getElementById('item');
				  if (se.isOpen()) se.close();
				  el.style.cssText = %q;
				  se.open(el);
				})()`, tc.style), nil),
				cdp.Poll(generic+" === 10", nil),
				cdp.Evaluate(fmt.Sprintf(`__i.panel().querySelector(%q).click()`, tc.trigger), nil),
				cdp.Poll(fmt.Sprintf(`!!__i.croot().querySelector(%q) && %s === 0`, tc.special, generic), nil)))
			if tc.name == "placement" {
				require.NoError(t, cdp.Run(ctx, cdp.Poll(`(function(){
				  const grid = __i.cw().document.getElementById('layout').getBoundingClientRect();
				  const labels = [...__i.croot().querySelectorAll('[data-grid-place-line]')];
				  const item = __i.page('item').getBoundingClientRect();
                  const h = __i.croot().querySelector('[data-grid-place-handle=left]').getBoundingClientRect();
                  const start = __i.panel().querySelector('[aria-label=Start]').getBoundingClientRect();
                  const end = __i.panel().querySelector('[aria-label=End]').getBoundingClientRect();
                  return h.width === 6 && h.height === 20 && h.right === item.left - 4 &&
                    start.top === end.top && start.right < end.left && labels.length >= 5 && labels.every(label => {
				    const r = label.getBoundingClientRect();
				    return r.right <= grid.left || r.bottom <= grid.top || r.left >= grid.right || r.top >= grid.bottom;
				  });
				})()`, nil)))
			}
			if tc.name == "clip" {
				require.NoError(t, cdp.Run(ctx, cdp.Poll(`(function(){
				  const sheet = __i.panel().querySelector('[data-clip-editor]');
				  const body = sheet.querySelector('[data-popover-scroll]');
				  const fade = sheet.querySelector('[data-fade-edge=bottom]');
				  return body.scrollHeight > body.clientHeight && fade.getBoundingClientRect().height === 20 &&
				    __i.cw().getComputedStyle(fade).backgroundImage.includes('linear-gradient');
				})()`, nil)))
			}
			require.NoError(t, cdp.Run(ctx,
				cdp.Evaluate(`__i.panel().querySelector('[data-popover-close]').click()`, nil),
				cdp.Poll(fmt.Sprintf(`!__i.croot().querySelector(%q) && %s === 10`, tc.special, generic), nil)))
		})
	}
}

func TestE2E_InspectGridPlaceClearOfText(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, popoverBoundsPage, "grid")
	var result string
	evalJSON(ctx, t, `
var w = __i.cw(), grid = __i.page('grid'), root = w.__devtoolGetMountRoot();
w.__devtool_style_editor.open(grid);
__i.panel().querySelector('[data-property-control="grid-template-columns"] [data-grid-button]').click();
var chips = root.querySelectorAll('[data-grid-overlay] [data-grid-place-button]');
if (chips.length !== grid.children.length) return 'missing placement controls: ' + chips.length;
var range = w.document.createRange();
for (var chip of chips) {
  var b = chip.getBoundingClientRect();
  if (!b.width || !b.height || b.width > 20 || b.height > 20) return 'bad chip bounds';
  for (var child of grid.children) {
    range.selectNodeContents(child);
    for (var r of range.getClientRects()) {
      if (b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top)
        return chip.title + ' covers ' + child.textContent;
    }
  }
}
return '';`, &result)
	require.Empty(t, result)
}
