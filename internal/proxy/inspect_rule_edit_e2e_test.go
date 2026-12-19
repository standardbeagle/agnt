//go:build chromee2e

package proxy

// Real-browser E2E for in-place rule edits:
// 6 cards, 3 selected; a padding change shows on those 3 with `shared:`;
// Apply to the rule then shows on all 6 except one whose #id rule wins
// (unchanged on the page); the attachment is one style-rule-edit.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const ruleEditInspectPage = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Rule edit fixture</title><style>
  body { margin: 0; padding: 24px; font-family: sans-serif; display: grid; grid-template-columns: repeat(3, 180px); gap: 16px; }
  .card { padding: 8px; background: #eef2ff; border: 1px solid #c7d2fe; box-sizing: border-box; }
  body { container: card / inline-size; }
  .card:hover { letter-spacing: 2px; }
  @container card (min-width: 400px) { .card { margin-top: 3px; } }
  #c6 { padding: 12px; background: #fef3c7; }
</style></head><body>
  <div class="card" id="c1">Card 1</div>
  <div class="card" id="c2">Card 2</div>
  <div class="card" id="c3">Card 3</div>
  <div class="card" id="c4">Card 4</div>
  <div class="card" id="c5">Card 5</div>
  <div class="card" id="c6">Card 6</div>
</body></html>`

func startRuleEditInspectPage(t *testing.T, w, h int64) context.Context {
	t.Helper()
	skipIfNoBrowser(t)
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(rw, ruleEditInspectPage)
	}))
	t.Cleanup(backend.Close)
	ps := startWrapProxy(t, backend)
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:],
			cdp.Flag("headless", true), cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true),
			cdp.WindowSize(int(w), int(h)))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 120*time.Second)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.EmulateViewport(w, h),
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){
		  var f=document.querySelector('iframe'), c=f&&f.contentWindow, host=document.getElementById('__devtool-root');
		  return !!(c && c.__devtool_style_editor && (!c.__devtool_style_editor.ensure || (c.__devtool_style_editor.ensure().catch(function(){}), c.__devtool_style_editor.isLoaded())) && c.__devtool_palette &&
		    c.document.getElementById('c6') && host && host.shadowRoot &&
		    window.__devtool_indicator && window.__devtool_indicator.state.panel);
		})()`, nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(inspectJS, &ignored)))
	return ctx
}

func TestE2E_Inspect_RuleEditInPlace(t *testing.T) {
	ctx := startRuleEditInspectPage(t, 1280, 800)
	var ignored any

	// Open Inspect on c1 and select 3 of the 6 cards (c1, c2, c3).
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
		  var cw = __i.cw();
		  cw.__devtool_style_editor.open(cw.document.getElementById('c1'));
		  cw.__devtool_style_editor.setSelection([
		    cw.document.getElementById('c1'),
		    cw.document.getElementById('c2'),
		    cw.document.getElementById('c3')
		  ]);
		})()`, &ignored),
		cdp.Poll(`!!__i.panel()`, nil, cdp.WithPollingTimeout(5*time.Second)),
		cdp.Sleep(200*time.Millisecond)))

	// Per-element default edit: change padding to 24px via the palette.
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
		  var input = __i.croot().querySelector('#__devtool-palette [data-palette-ctl="padding"] input');
		  input.value = '24';
		  input.dispatchEvent(new (__i.cw().Event)('input', { bubbles: true }));
		})()`, &ignored),
		cdp.Sleep(200*time.Millisecond)))

	var perEl struct {
		Paddings  map[string]string `json:"paddings"`
		Formatted string            `json:"formatted"`
	}
	evalJSON(ctx, t, `
		var cw = __i.cw();
		var pads = {};
		['c1','c2','c3','c4','c5','c6'].forEach(function(id) {
			pads[id] = cw.getComputedStyle(cw.document.getElementById(id)).paddingTop;
		});
		var att = cw.__devtool_style_editor.attachChanges();
		var fmt = att ? window.__devtool_indicator.formatStyleEdit(att) : '';
		return { paddings: pads, formatted: fmt };
	`, &perEl)

	assert.Equal(t, "24px", perEl.Paddings["c1"], "selected c1 shows per-element padding")
	assert.Equal(t, "24px", perEl.Paddings["c2"], "selected c2 shows per-element padding")
	assert.Equal(t, "24px", perEl.Paddings["c3"], "selected c3 shows per-element padding")
	assert.Equal(t, "8px", perEl.Paddings["c4"], "unselected c4 stays at rule padding")
	assert.Equal(t, "8px", perEl.Paddings["c5"], "unselected c5 stays at rule padding")
	assert.Equal(t, "12px", perEl.Paddings["c6"], "#c6 stays at its #id rule padding")
	assert.Contains(t, perEl.Formatted, "shared:", "per-element AI message carries shared: line")

	// Click "Apply to the rule" on the padding row, then choose "Drop them so the rule shows".
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
		  var btn = __i.panel().querySelector('[data-property-row="padding"] [data-apply-to-rule]');
		  if (!btn) throw new Error('missing Apply to the rule button');
		  btn.click();
		})()`, &ignored),
		cdp.Poll(`!!__i.panel().querySelector('[data-rule-overlap-drop]')`, nil, cdp.WithPollingTimeout(5*time.Second)),
		cdp.Evaluate(`__i.panel().querySelector('[data-rule-overlap-drop]').click()`, &ignored),
		cdp.Sleep(200*time.Millisecond)))

	// All 6 cards except #c6 now reflect 24px from the in-place .card CSSRule edit; #c6 stays 12px.
	var afterRule struct {
		Paddings map[string]string `json:"paddings"`
		Inlines  map[string]string `json:"inlines"`
	}
	evalJSON(ctx, t, `
		var cw = __i.cw();
		var pads = {}, inl = {};
		['c1','c2','c3','c4','c5','c6'].forEach(function(id) {
			var el = cw.document.getElementById(id);
			pads[id] = cw.getComputedStyle(el).paddingTop;
			inl[id] = el.style.getPropertyValue('padding');
		});
		return { paddings: pads, inlines: inl };
	`, &afterRule)

	for _, id := range []string{"c1", "c2", "c3", "c4", "c5"} {
		assert.Equal(t, "24px", afterRule.Paddings[id], "%s should show the edited .card rule", id)
		assert.Empty(t, afterRule.Inlines[id], "%s should have no inline padding after Drop", id)
	}
	assert.Equal(t, "12px", afterRule.Paddings["c6"], "#c6 rule still wins over .card on the page")

	// Attach and verify there is one style-rule-edit attachment.
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`__i.panel().querySelector('#__devtool-style-attach-btn').click(); __i.panel().querySelector('[data-review-send]').click()`, &ignored),
		cdp.Poll(`window.__devtool_indicator.state.attachments && window.__devtool_indicator.state.attachments.length > 0`, nil, cdp.WithPollingTimeout(5*time.Second))))

	var attachRes struct {
		Count     int    `json:"count"`
		Type      string `json:"type"`
		Selector  string `json:"selector"`
		Matches   int    `json:"matches"`
		Formatted string `json:"formatted"`
	}
	evalJSON(ctx, t, `
		var atts = window.__devtool_indicator.state.attachments || [];
		var first = atts[0] || {};
		var data = first.data || {};
		return {
			count: atts.length,
			type: first.type || '',
			selector: data.selector || '',
			matches: data.matches || 0,
			formatted: first.type === 'style-rule-edit' ? window.__devtool_indicator.formatStyleRuleEdit(data) : ''
		};
	`, &attachRes)

	assert.Equal(t, 1, attachRes.Count, "exactly one attachment is created")
	assert.Equal(t, "style-rule-edit", attachRes.Type)
	assert.Equal(t, ".card", attachRes.Selector)
	assert.Equal(t, 6, attachRes.Matches)
	assert.Contains(t, attachRes.Formatted, "style-rule-edit: .card (the user chose to change the rule)")
	assert.Contains(t, attachRes.Formatted, "Of the 6 elements this rule styles, Inspect checked 3 and confirmed this change on 3, 3 unchecked.")
}

func TestE2E_Inspect_ScopedRuleEdits(t *testing.T) {
	ctx := startRuleEditInspectPage(t, 1280, 800)
	var result map[string]string
	evalJSON(ctx, t, `
  var cw = __i.cw(), se = cw.__devtool_style_editor;
  var card = cw.document.getElementById('c1');
  se.open(card);
  se.setScope(':hover');
  var before = cw.getComputedStyle(card).letterSpacing;
  var hover = se.applyToRule('letter-spacing', '6px', {confirmedUtility: true});
  if (!hover.ok) throw new Error(hover.reason);
  var after = cw.getComputedStyle(card).letterSpacing;
  se.setScope('cq:card|(min-width: 400px)');
  var initial = cw.getComputedStyle(card).marginTop;
  var query = se.applyToRule('margin-top', '17px', {confirmedUtility: true});
  if (!query.ok) throw new Error(query.reason);
  return {before: before, after: after, selector: hover.ruleEdit.rule.selectorText,
    declaration: hover.ruleEdit.rule.style.letterSpacing, initial: initial,
    scope: query.ruleEdit.scope, margin: cw.getComputedStyle(card).marginTop,
    sibling: cw.getComputedStyle(cw.document.getElementById('c2')).marginTop};
 `, &result)
	assert.Equal(t, "2px", result["before"])
	assert.Equal(t, "6px", result["after"])
	assert.Equal(t, ".card:hover", result["selector"])
	assert.Equal(t, "6px", result["declaration"])
	assert.Equal(t, "3px", result["initial"])
	assert.Equal(t, "@container card (min-width: 400px)", result["scope"])
	assert.Equal(t, "17px", result["margin"])
	assert.Equal(t, "17px", result["sibling"])
}

func TestE2E_Inspect_EqualRuleFallback(t *testing.T) {
	const page = `<!doctype html><style id="sheet">
	  div { padding: 10px } .card { padding: 4px } #loser { padding: 10px }
	  </style><div class="card" id="alpha">A</div><div class="card" id="loser">B</div>`
	s := inspectScenario{t, startInspectFixture(t, 1280, 800, page, "alpha")}
	s.check(`se.open(el('alpha'));
	  se.setSelection([el('alpha'), el('loser')]);
	  var rule = el('sheet').sheet.cssRules[1];
	  var result = se.addToRule(rule, 'padding', '10px', {confirmedUtility:true});
	  return result.ok && result.effectiveMembers.length === 1 &&
	    result.effectiveMembers[0] === el('alpha') && result.losingMembers.length === 1 &&
	    result.losingMembers[0] === el('loser') && rule.style.padding === '10px' &&
	    !rule.style.getPropertyPriority('padding') && !el('alpha').hasAttribute('style');`)
	s.attach()
	block := s.attachments(1)[0]
	require.Contains(t, block, "padding: 4px → 10px")
	require.Contains(t, block, "#alpha")
	require.Contains(t, block, "overridden on #loser (#loser wins,")
	require.NotContains(t, block, "overridden on #alpha")
}
