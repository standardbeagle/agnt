// The findings drawn over the page.
window.__devtool_part('responsive-mode/overlays', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/content-frame', 'responsive-mode/findings', 'responsive-mode/requests',
  'responsive-mode/bars', 'responsive-mode/spill-view', 'responsive-mode/headline',
  'responsive-mode/cause-cards', 'responsive-mode/session'
], function(
  stage, settings, widgets, contentFrame, findings, requests, bars, spillView, headline, causeCards,
  session
) {
  'use strict';

  function T() { return window.__devtoolTokens; }
  function kit() { return window.__devtoolKit; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function motion() {
    var t = T();
    return t && t.motion ? t.motion() : { reduce: true, t: function() { return 'none'; }, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 } };
  }
  function fontMono() { var t = T(); return t ? t.font.mono : 'monospace'; }

  
  var SEVERITY_KEY = { critical: 'danger', warning: 'warning', info: 'info' };

  function causeRect(doc, c) {
    var target = null;
    try { target = doc.querySelector(c.highlightSelector || c.selector); } catch (e) { target = null; }
    if (!target && c.highlightSelector) {
      try { target = doc.querySelector(c.selector); } catch (e) { target = null; }
    }
    if (!target) { return null; }
    var r = target.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) { return null; }
    return r;
  }

  function causeTone(c) { return c.kind === 'overflow' ? 'muted' : 'danger'; }

  // renderOverlays draws, in frame coordinates (the overlay layer shares the
  // frame's box and scale): causes — a numbered 1.5px outline per root cause
  // with a contrasting keyline and no fill; all — also a thin outline per
  // finding; off — nothing. Annotations wait for the settle, so a drag never
  // shows causes measured at another width.
  function renderOverlays() {
    if (!stage.state.overlayLayer) { return; }
    stage.state.overlayLayer.textContent = '';
    if (stage.state.overlayMode !== 'off' && findings.settled() && !stage.state.comparing) {
      var doc = contentFrame.frameDoc();
      if (doc) {
        if (stage.state.overlayMode === 'all') { drawAllFindings(doc); }
        drawCauses(doc);
      }
    }
    causeCards.renderCallouts();
  }

  function drawAllFindings(doc) {
    for (var i = 0; i < stage.state.shifts.length; i++) {
      var f = stage.state.shifts[i];
      if (!f.selector) { continue; }
      var target;
      try { target = doc.querySelector(f.selector); } catch (e) { continue; }
      if (!target) { continue; }
      var r = target.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) { continue; }
      var box = widgets.el('div', 'position: absolute; box-sizing: border-box; left: ' + Math.max(0, r.left) + 'px; top: ' + Math.max(0, r.top) + 'px;' +
        ' width: ' + Math.max(0, r.width) + 'px; height: ' + Math.max(0, r.height) + 'px; border: 1px solid ' + V(SEVERITY_KEY[f.severity] || 'info') + '; opacity: .5;');
      box.setAttribute('data-finding', f.type + (f.isNew ? ' *' : ''));
      stage.state.overlayLayer.appendChild(box);
    }
  }

  function drawCauses(doc) {
    var a = stage.state.analysis;
    if (!a || a.overflow <= 0) { return; }
    var m = motion();
    a.causes.forEach(function(c) {
      var r = causeRect(doc, c);
      if (!r) { return; }
      var tried = !!stage.state.tried[contentFrame.causeKey(c)];
      var color = tried ? V('success') : c.kind === 'overflow' ? V('textMuted') : V('dangerFg');
      var dim = stage.state.focusCause && stage.state.focusCause !== c.n;
      var box = widgets.el('div', 'position: absolute; box-sizing: border-box; left: ' + Math.max(0, r.left) + 'px; top: ' + Math.max(0, r.top) + 'px;' +
        ' width: ' + Math.max(0, r.width) + 'px; height: ' + Math.max(0, r.height) + 'px; border-radius: 4px;' +
        ' border: ' + (stage.state.focusCause === c.n ? '2.5px' : '1.5px') + ' ' + (tried ? 'dashed' : 'solid') + ' ' + color + ';' +
        ' box-shadow: 0 0 0 1px ' + V('shieldOuter') + ', inset 0 0 0 1px ' + V('shieldOuter') + ';' +
        ' opacity: ' + (dim ? '.3' : '1') + ';');
      box.setAttribute('data-cause', String(c.n));
      if (stage.state.enter && !m.reduce && box.animate) {
        try { box.animate([{ opacity: 0 }, { opacity: dim ? 0.3 : 1 }], { duration: m.dur.fast, easing: 'ease-out' }); } catch (e) { /* static */ }
      }
      stage.state.overlayLayer.appendChild(box);
    });
  }

  // setFocusCause links a cause's card, outline, badge, leader, spill slice,
  // ghost and meter segment: the focused one strengthens, the others dim.
  // Styles change in place, so hovering never rebuilds the card under the
  // pointer.
  var FOCUS_ATTRS = ['data-cause', 'data-cause-badge', 'data-cause-ghost', 'data-cause-slice', 'data-cause-seg', 'data-cause-leader', 'data-cause-callout'];
  function setFocusCause(n) {
    n = n || 0;
    if (stage.state.focusCause === n) { return; }
    stage.state.focusCause = n;
    applyFocus();
  }

  function applyFocus() {
    var n = stage.state.focusCause;
    [stage.state.overlayLayer, stage.state.gutterLayer, stage.state.spillLayer, stage.state.headline, stage.state.tray].forEach(function(root) {
      if (!root) { return; }
      FOCUS_ATTRS.forEach(function(at) {
        var nodes = root.querySelectorAll('[' + at + ']');
        for (var i = 0; i < nodes.length; i++) {
          var node = nodes[i];
          var id = node.getAttribute(at);
          var on = !n || id === String(n);
          if (at === 'data-cause-callout') {
            node.style.boxShadow = n && id === String(n) ? '0 0 0 2px ' + V('dangerBorder') + ', ' + V('elev2') : '';
            continue;
          }
          node.style.opacity = on ? '' : '.3';
          if (at === 'data-cause') { node.style.borderWidth = n && id === String(n) ? '2.5px' : '1.5px'; }
        }
      });
    });
  }

  function hoverLink(node, n) {
    node.addEventListener('mouseenter', function() { setFocusCause(n); });
    node.addEventListener('mouseleave', function() { if (stage.state.focusCause === n) { setFocusCause(0); } });
  }

  // revealCause scrolls the framed page so the cause is in view, then pulses
  // its outline twice.
  function revealCause(c) {
    var doc = contentFrame.frameDoc();
    if (!doc) { return; }
    var target = null;
    try { target = doc.querySelector(c.highlightSelector || c.selector); } catch (e) { target = null; }
    if (target && target.scrollIntoView) {
      try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { target.scrollIntoView(); }
    }
    setTimeout(function() {
      renderOverlays();
      var box = stage.state.overlayLayer && stage.state.overlayLayer.querySelector('[data-cause="' + c.n + '"]');
      var m = motion();
      if (box && box.animate && !m.reduce) {
        try { box.animate([{ boxShadow: '0 0 0 1px ' + V('shieldOuter') }, { boxShadow: '0 0 0 6px ' + V('dangerBg') }, { boxShadow: '0 0 0 1px ' + V('shieldOuter') }], { duration: 240, iterations: 2 }); } catch (e) { /* static */ }
      }
    }, 60);
  }

  function copyFix(c, btn) {
    var css = '@media (max-width: ' + stage.state.width + 'px) {\n  ' + c.selector + ' { ' + String(c.relax || '').replace(/\s*!important/g, '') + ' }\n}';
    var done = function(ok) {
      btn.title = ok ? 'Copied' : 'Copy failed — select the fix text instead';
      btn.style.color = V(ok ? 'successFg' : 'dangerFg');
      setTimeout(function() { btn.title = 'Copy CSS for this fix'; btn.style.color = ''; }, 1400);
    };
    try {
      var p = navigator.clipboard && navigator.clipboard.writeText(css);
      if (p && p.then) { p.then(function() { done(true); }, function() { done(false); }); } else { done(false); }
    } catch (e) { done(false); }
    return css;
  }

  // causeCard builds one cause: plain-language title and the px it saves on
  // line 1, the element and rule on line 2, the suggested fix inline on line
  // 3, and its actions (Preview fix, Copy CSS, Send only this) on line 4.
  function causeCard(c, opts) {
    var k = kit();
    var a = stage.state.analysis;
    var tried = !!stage.state.tried[contentFrame.causeKey(c)];
    // compact: one line (number, title, px) for a lower-ranked cause when the
    // full cards would not fit the gutter; it still reveals on click.
    if (opts.compact) { opts = { row: true, compact: true }; }
    var card = widgets.el('div', 'box-sizing: border-box; pointer-events: auto; padding: 10px 12px; border-radius: 10px; cursor: pointer;' +
      ' ' + (T() ? T().material('raised') : '') + ' ' + type('control') + ' color: ' + V('text') + ';' +
      (stage.state.focusCause === c.n ? ' box-shadow: 0 0 0 2px ' + V('dangerBorder') + ', ' + V('elev2') + ';' : '') +
      (opts.compact ? ' display: flex; align-items: center; gap: 8px; padding: 4px 10px; height: ' + settings.COMPACT_ROW_H + 'px;'
        : opts.row ? ' display: flex; align-items: center; gap: 12px; padding: 6px 10px; height: ' + settings.TRAY_ROW_H + 'px;' : ''));
    if (opts.compact) { card.setAttribute('data-cause-compact', String(c.n)); }
    card.setAttribute('data-cause-callout', String(c.n));
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', 'Cause ' + c.n + ': ' + (c.title || c.label) + ' (' + c.selector + '). Press Enter to reveal it.');

    var l1 = widgets.el('div', 'display: flex; align-items: flex-start; gap: 8px;' + (opts.row ? ' flex: 0 1 auto; min-width: 0; align-items: center;' : ''));
    l1.appendChild(bars.numBadge(c.n, causeTone(c), 18));
    var title = widgets.el('div', type('control') + ' font-weight: ' + (c.n === 1 ? '700' : '600') + '; color: ' + V('textStrong') + '; flex: 1 1 auto; min-width: 0;' +
      (opts.row ? ' white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' : ' white-space: normal;'), c.title || c.label);
    l1.appendChild(title);
    var px = '';
    if (a && a.reconciled && c.savesPx !== undefined) { px = '−' + c.savesPx + 'px'; }
    else if (c.kind !== 'overflow') { px = 'Likely cause'; }
    if (px) {
      var pxEl = widgets.el('span', 'flex: 0 0 auto; font-variant-numeric: tabular-nums; font-weight: 700; color: ' + V(c.savesPx ? 'dangerFg' : 'textMuted') + ';', px);
      pxEl.title = a && a.reconciled
        ? 'Page width saved by fixing this after the causes ranked above it. The slices add up to the ' + a.overflow + 'px headline.'
        : 'Constructed stylesheets were unavailable, so this cause was not isolated.';
      l1.appendChild(pxEl);
    }
    if (opts.compact) { l1.style.flex = '1 1 auto'; }
    card.appendChild(l1);
    // A compact row keeps its preview switch (unlabelled), so every cause can
    // still be tried on the page.
    if (opts.compact && c.relax) { card.appendChild(bars.previewSwitch(tried, function() { contentFrame.togglePreview(c); }, true)); }

    if (!opts.compact) {
    var rule = c.name + (c.property ? ' · ' + c.property + ': ' + c.value : '');
    var l2 = widgets.el('div', 'font-family: ' + fontMono() + '; font-size: 12px; line-height: 16px; color: ' + V('textSecondary') + ';' +
      (opts.row ? ' flex: 0 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' : ' margin: 4px 0 0 26px; overflow-wrap: anywhere;'), rule);
    card.appendChild(l2);
    if (c.fix && !opts.row) {
      var l3 = widgets.el('div', 'font-family: ' + fontMono() + '; font-size: 12px; line-height: 16px; color: ' + V('successFg') + '; margin: 4px 0 0 26px; overflow-wrap: anywhere;', '→ ' + c.fix);
      l3.setAttribute('data-agnt-resp', 'fix');
      card.appendChild(l3);
    }
    var l4 = widgets.el('div', 'display: flex; align-items: center; gap: 2px;' + (opts.row ? ' margin-left: auto; flex: 0 0 auto;' : ' margin: 6px 0 0 20px;'));
    if (c.relax) { l4.appendChild(bars.previewSwitch(tried, function() { contentFrame.togglePreview(c); })); }
    l4.appendChild(widgets.el('span', 'flex: 1 1 auto;'));
    if (k && c.relax) {
      var copy = k.button({ icon: 'copy', iconOnly: true, label: 'Copy CSS for this fix', variant: 'ghost', size: 'sm' });
      copy.addEventListener('click', function(e) { e.stopPropagation(); copyFix(c, copy); });
      l4.appendChild(copy);
    }
    if (k) {
      var only = k.button({ icon: 'send', iconOnly: true, label: 'Send only this cause to your AI', variant: 'ghost', size: 'sm' });
      only.addEventListener('click', function(e) { e.stopPropagation(); requests.sendRequest(c); });
      l4.appendChild(only);
    }
    card.appendChild(l4);
    }
    card.addEventListener('click', function() { revealCause(c); });
    card.addEventListener('keydown', function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); revealCause(c); } });
    hoverLink(card, c.n);
    card.addEventListener('focus', function() { setFocusCause(c.n); });
    card.addEventListener('blur', function() { if (stage.state.focusCause === c.n) { setFocusCause(0); } });
    return card;
  }

  function onContentScroll() {
    if (stage.state.scrollRaf) { return; }
    stage.state.scrollRaf = requestAnimationFrame(function() {
      stage.state.scrollRaf = 0;
      renderOverlays();
      spillView.renderSpill();
    });
  }

  function bindScrollTracking() {
    var w;
    try { w = stage.state.iframe && stage.state.iframe.contentWindow; } catch (e) { return; }
    if (!w || w === stage.state.scrollWin) { return; }
    unbindScrollTracking();
    try {
      w.addEventListener('scroll', onContentScroll, true);
      stage.state.scrollWin = w;
      stage.state.scrollHandler = onContentScroll;
    } catch (e) { /* cross-origin / window gone */ }
  }

  function unbindScrollTracking() {
    if (stage.state.scrollWin && stage.state.scrollHandler) {
      try { stage.state.scrollWin.removeEventListener('scroll', stage.state.scrollHandler, true); } catch (e) { /* gone */ }
    }
    stage.state.scrollWin = null;
    stage.state.scrollHandler = null;
    if (stage.state.scrollRaf) { cancelAnimationFrame(stage.state.scrollRaf); stage.state.scrollRaf = 0; }
  }

  function syncOverlayToggleBtn() {
    var b = stage.state.modeBtns || {};
    for (var k in b) { if (b[k]) { b[k].setAttribute('aria-pressed', k === stage.state.overlayMode ? 'true' : 'false'); } }
  }

  function setOverlayMode(mode) {
    if (mode !== 'causes' && mode !== 'all' && mode !== 'off') { mode = 'causes'; }
    stage.state.overlayMode = mode;
    if (mode !== 'off') { stage.state.lastVisibleMode = mode; }
    syncOverlayToggleBtn();
    session.layoutStage(); // the tray may come or go
    renderOverlays();
    headline.renderHeadline();
    return stage.state.overlayMode;
  }

  function toggleOverlays(show) {
    var visible = stage.state.overlayMode !== 'off';
    var next = (show === undefined) ? !visible : !!show;
    setOverlayMode(next ? (stage.state.lastVisibleMode || 'causes') : 'off');
    return next;
  }

  return {
    causeRect: causeRect,
    causeTone: causeTone,
    renderOverlays: renderOverlays,
    hoverLink: hoverLink,
    causeCard: causeCard,
    bindScrollTracking: bindScrollTracking,
    unbindScrollTracking: unbindScrollTracking,
    syncOverlayToggleBtn: syncOverlayToggleBtn,
    setOverlayMode: setOverlayMode,
    toggleOverlays: toggleOverlays
  };
});
