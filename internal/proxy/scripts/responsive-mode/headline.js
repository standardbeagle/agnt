// The headline, the meter and the receipt.
window.__devtool_part('responsive-mode/headline', [
  'responsive-mode/stage', 'responsive-mode/widgets', 'responsive-mode/content-frame',
  'responsive-mode/findings', 'responsive-mode/requests', 'responsive-mode/bars',
  'responsive-mode/compare', 'responsive-mode/overlays'
], function(
  stage, widgets, contentFrame, findings, requests, bars, compare, overlays
) {
  'use strict';

  function T() { return window.__devtoolTokens; }
  function kit() { return window.__devtoolKit; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function mix(color, pct) { return 'color-mix(in srgb, ' + color + ' ' + pct + '%, transparent)'; }
  function motion() {
    var t = T();
    return t && t.motion ? t.motion() : { reduce: true, t: function() { return 'none'; }, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 } };
  }

  // celebrate: the verified moment. The spill has already retracted (it
  // animates when the page changes at a fixed width); the frame's ring
  // flashes success once.
  function celebrate() {
    var ring = stage.state.ringEl;
    if (!ring) { return; }
    var m = motion();
    ring.style.boxShadow = '0 0 0 2px ' + V('success') + ', 0 0 0 7px ' + V('successBg');
    if (m.reduce) { ring.style.opacity = '1'; setTimeout(function() { ring.style.opacity = '0'; }, 900); return; }
    ring.style.transition = 'none';
    ring.style.opacity = '1';
    setTimeout(function() {
      ring.style.transition = m.t('opacity', 1200, 'exit');
      ring.style.opacity = '0';
    }, 700);
  }

  // ---------------------------------------------------------------------------
  // Headline
  // ---------------------------------------------------------------------------

  function chipFor(text, tone, spinner) {
    var k = kit();
    var c = k ? k.chip({ label: text, tone: tone }) : widgets.el('span', '', text);
    c.setAttribute('data-agnt-resp', 'status');
    c.style.fontWeight = '700';
    c.style.height = '24px';
    if (spinner) {
      var sp = widgets.el('span', 'display: inline-block; width: 10px; height: 10px; margin-left: 2px; border-radius: 50%;' +
        ' border: 1.5px solid currentColor; border-right-color: transparent; box-sizing: border-box;');
      sp.setAttribute('data-agnt-resp', 'spinner');
      sp.setAttribute('aria-hidden', 'true');
      if (!motion().reduce && sp.animate) {
        try { sp.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: 800, iterations: Infinity }); } catch (e) { /* static */ }
      }
      c.appendChild(sp);
    }
    return c;
  }

  function linkBtn(text, onClick, tone) {
    var b = widgets.el('button', 'all: unset; cursor: pointer; ' + type('control') + ' font-weight: 600; color: ' + V(tone || 'accentFg') + ';' +
      ' text-decoration: underline; text-underline-offset: 3px; text-decoration-color: ' + mix(V(tone || 'accentFg'), 40) + ';', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    b.addEventListener('focus', function() { b.style.outline = '2px solid ' + V('focus'); b.style.outlineOffset = '2px'; });
    b.addEventListener('blur', function() { b.style.outline = 'none'; });
    return b;
  }

  // renderHeadline leads with the overflow amount, then the equation behind
  // it (page − viewport), then the meter whose overflow part is the stacked
  // causes, and the receipt. Only the cause column waits for the settle.
  function renderHeadline() {
    var bar = stage.state.headline;
    if (!bar) { return; }
    bar.textContent = '';
    var a = stage.state.analysis;
    var cur = findings.current();
    var isSettled = findings.settled();
    var s = stage.state.lastSent;

    if (stage.state.analysisError) {
      bar.appendChild(chipFor('Error', 'danger'));
      bar.appendChild(widgets.el('span', 'color: ' + V('dangerFg') + '; font-weight: 600;', 'Couldn\'t measure this page: ' + stage.state.analysisError));
      bar.appendChild(linkBtn('Retry', function() { findings.captureShifts(); }));
      renderReceipt(bar);
      bars.renderPrimary();
      return;
    }
    if (!cur) {
      bar.appendChild(chipFor('Waiting', 'info', true));
      bar.appendChild(widgets.el('span', 'color: ' + V('textSecondary') + ';', 'Waiting for the page at ' + stage.state.width + 'px…'));
      renderReceipt(bar);
      bars.renderPrimary();
      return;
    }

    var breaks = cur.overflow > 0;
    var verifiedHere = s && s.outcome === 'fixed' && s.width === stage.state.width && isSettled && !breaks;
    var previewOn = contentFrame.triedList().length > 0;
    var lvPrev = stage.state.live && stage.state.live.width === stage.state.width ? stage.state.live.previewOverflow : undefined;

    if (verifiedHere) {
      bar.appendChild(chipFor('Fixed', 'success'));
      var v = widgets.el('span', 'display: inline-flex; align-items: center; gap: 6px; ' + type('display') + ' color: ' + V('successFg') + ';');
      v.setAttribute('data-agnt-resp', 'verdict');
      if (kit()) { v.appendChild(kit().icon('checkCircle', 18)); }
      v.appendChild(document.createTextNode(s.width + 'px viewport · sideways scroll ' + s.overflow + ' → 0px'));
      bar.appendChild(v);
    } else if (breaks) {
      bar.appendChild(chipFor('Breaks', 'danger', !isSettled));
      var big = widgets.el('span', 'display: inline-flex; align-items: baseline; gap: 6px;');
      big.setAttribute('data-agnt-resp', 'verdict');
      big.appendChild(widgets.el('span', type('display') + ' font-size: 18px; font-weight: 700; color: ' + V('dangerFg') + ';', cur.overflow + 'px'));
      big.appendChild(widgets.el('span', 'color: ' + V('text') + '; font-weight: 600;', 'sideways scroll'));
      if (previewOn && lvPrev !== undefined) {
        big.appendChild(widgets.el('span', 'color: ' + V(lvPrev === 0 ? 'successFg' : 'warningFg') + '; font-weight: 700; font-variant-numeric: tabular-nums;',
          lvPrev === 0 ? '→ fits with ' + widgets.plural(contentFrame.triedList().length, 'fix', 'fixes') + ' tried' : '→ ' + lvPrev + 'px with ' + widgets.plural(contentFrame.triedList().length, 'fix', 'fixes') + ' tried'));
      }
      bar.appendChild(big);
      bar.appendChild(widgets.el('span', 'color: ' + V('textMuted') + '; font-variant-numeric: tabular-nums;',
        cur.pageWidth + ' page − ' + cur.viewportWidth + ' viewport'));
      if (previewOn) { bar.appendChild(linkBtn('Reset', function() { contentFrame.clearPreview(); findings.captureShifts(); })); }
    } else {
      bar.appendChild(chipFor('Fits', 'success', !isSettled));
      var fit = widgets.el('span', type('bodyStrong') + ' color: ' + V('text') + ';', 'Fits horizontally at ' + cur.viewportWidth + 'px');
      fit.setAttribute('data-agnt-resp', 'verdict');
      bar.appendChild(fit);
      if (isSettled) {
        var other = stage.state.shifts.length;
        if (other) {
          var more = widgets.el('span', 'display: inline-flex; gap: 6px; color: ' + V('textMuted') + ';');
          more.appendChild(document.createTextNode(widgets.plural(other, 'other finding') + ' ·'));
          more.appendChild(linkBtn(stage.state.overlayMode === 'all' ? 'Showing' : 'Show', function() { overlays.setOverlayMode('all'); }));
          bar.appendChild(more);
        }
      }
    }

    if (breaks && !verifiedHere) { bar.appendChild(buildMeter(cur, isSettled ? a : null)); }
    renderReceipt(bar);
    bars.renderPrimary();
  }

  // buildMeter: 8px proportional bar with a notch at the viewport edge; the
  // overflow part is one slice per cause (fix order, width = savesPx) plus
  // the unexplained remainder. Under it, the equation in tabular figures.
  function buildMeter(cur, a) {
    var col = widgets.el('div', 'display: flex; flex-direction: column; justify-content: center; gap: 3px; flex: 1 1 200px; min-width: 160px; max-width: 460px;');
    var meter = widgets.el('div', 'position: relative; display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: ' + V('chipBg') + ';');
    meter.setAttribute('data-agnt-resp', 'meter');
    var total = Math.max(cur.pageWidth, cur.viewportWidth, 1);
    var vwPct = Math.max(3, Math.min(100, cur.viewportWidth / total * 100));
    meter.appendChild(widgets.el('div', 'width: ' + vwPct + '%; background: ' + V('selectedBorder') + ';'));
    var overPct = 100 - vwPct;
    var hatch = function(c, alpha) { return 'repeating-linear-gradient(135deg, ' + mix(V(c), alpha) + ' 0 4px, ' + mix(V(c), Math.round(alpha * 0.45)) + ' 4px 8px)'; };
    if (a && a.reconciled && a.overflow === cur.overflow) {
      a.causes.forEach(function(c) {
        if (!c.savesPx) { return; }
        var seg = widgets.el('div', 'width: ' + (overPct * c.savesPx / a.overflow) + '%; background: ' + hatch('danger', 90) + '; border-left: 1px solid ' + V('surface') + ';' +
          (stage.state.focusCause && stage.state.focusCause !== c.n ? ' opacity: .35;' : ''));
        seg.setAttribute('data-cause-seg', String(c.n));
        seg.title = '#' + c.n + ' ' + c.name + ' · saves ' + c.savesPx + 'px';
        overlays.hoverLink(seg, c.n);
        meter.appendChild(seg);
      });
      if (a.residualPx > 0) {
        var r = widgets.el('div', 'flex: 1 1 auto; background: ' + hatch('textMuted', 60) + '; border-left: 1px solid ' + V('surface') + ';');
        r.setAttribute('data-cause-seg', 'unexplained');
        r.title = '+' + a.residualPx + 'px no detected rule explains';
        meter.appendChild(r);
      }
    } else {
      meter.appendChild(widgets.el('div', 'flex: 1 1 auto; background: ' + hatch('danger', 90) + ';'));
    }
    meter.appendChild(widgets.el('div', 'position: absolute; top: -1px; bottom: -1px; width: 2px; left: calc(' + vwPct + '% - 1px); background: ' + V('textStrong') + ';'));
    col.appendChild(meter);

    var cap = widgets.el('div', 'display: flex; align-items: center; gap: 4px; ' + type('caption') + ' font-variant-numeric: tabular-nums; color: ' + V('textMuted') + '; overflow: hidden;');
    cap.setAttribute('data-agnt-resp', 'equation');
    if (!a) {
      cap.appendChild(widgets.el('span', 'color: ' + V('textMuted') + ';', 'Measuring causes…'));
    } else if (a.reconciled && a.overflow === cur.overflow) {
      var first = true;
      a.causes.forEach(function(c) {
        if (!c.savesPx) { return; }
        if (!first) { cap.appendChild(document.createTextNode('+')); }
        first = false;
        var part = widgets.el('span', 'display: inline-flex; align-items: center; gap: 3px; cursor: default;');
        part.appendChild(bars.numBadge(c.n, 'danger', 14));
        part.appendChild(document.createTextNode(String(c.savesPx)));
        overlays.hoverLink(part, c.n);
        cap.appendChild(part);
      });
      if (a.residualPx > 0) {
        if (!first) { cap.appendChild(document.createTextNode('+')); }
        cap.appendChild(widgets.el('span', '', a.residualPx + ' unexplained'));
      }
      cap.appendChild(widgets.el('span', 'color: ' + V('text') + '; font-weight: 600;', '= ' + a.overflow + 'px'));
    } else {
      var n = a.causes.length;
      cap.appendChild(widgets.el('span', '', (n ? widgets.plural(n, 'likely cause') : 'No rule found') + ' · ' + widgets.plural(a.flagged, 'element') + ' past the edge'));
    }
    col.appendChild(cap);
    return col;
  }

  // renderReceipt: the shared stepper for the last send, plus what only the
  // workbench can say — the comparison against the baseline it stored.
  function renderReceipt(bar) {
    var box = widgets.el('div', 'margin-left: auto; display: flex; align-items: center; gap: 10px; white-space: nowrap; min-width: 0;');
    box.setAttribute('data-agnt-resp', 'receipt');
    if (stage.state.sendError) {
      box.appendChild(widgets.el('span', 'color: ' + V('dangerFg') + '; font-weight: 600;', stage.state.sendError));
      box.appendChild(linkBtn('Retry', function() { requests.sendRequest(); }, 'dangerFg'));
      bar.appendChild(box);
      return;
    }
    var s = stage.state.lastSent;
    if (!s) { bar.appendChild(box); return; }
    if (stage.state.stepper) { box.appendChild(stage.state.stepper.el); }
    var a = stage.state.analysis;
    var here = a && findings.settled() && stage.state.width === s.width;
    var note = '';
    var tone = 'textMuted';
    if (s.compare === 'route' && here) {
      note = 'Open the original page to compare';
      tone = 'warningFg';
    } else if (here && s.outcome !== 'fixed' && a.overflow < s.overflow) {
      note = s.overflow + ' → ' + a.overflow + 'px sideways scroll';
      tone = 'warningFg';
    } else if (here && s.outcome !== 'fixed' && a.overflow > s.overflow) {
      note = 'Worse: ' + s.overflow + ' → ' + a.overflow + 'px';
      tone = 'dangerFg';
    } else if (!here && s.outcome !== 'fixed') {
      note = 'Sent at ' + s.width + 'px';
    } else if (s.quiet && stage.state.stepper && stage.state.stepper.stage() === 'sent') {
      note = 'Not picked up yet · is your AI running?';
    }
    if (note) {
      var n = widgets.el('span', 'color: ' + V(tone) + '; font-weight: 600; font-variant-numeric: tabular-nums;', note);
      n.setAttribute('data-agnt-resp', 'compare-note');
      box.appendChild(n);
    }
    if (here && s.snapshot && s.compare !== 'route' && a.overflow < s.overflow && kit()) {
      var cmp = kit().button({ label: 'When sent', icon: 'eye', variant: 'ghost', size: 'sm', pressed: stage.state.comparing,
        title: 'Show the page as it was when you sent it, at the same width and scroll', onClick: function() { compare.toggleCompare(); } });
      cmp.setAttribute('data-agnt-resp', 'compare');
      box.appendChild(cmp);
    }
    bar.appendChild(box);
  }

  function announce() {
    var lr = stage.state.liveRegion;
    var a = stage.state.analysis;
    if (!lr || !a) { return; }
    var s = stage.state.lastSent;
    var text = a.overflow > 0
      ? a.overflow + ' pixels of sideways scroll at ' + a.viewportWidth + ' pixels, ' + widgets.plural(a.causes.length, 'cause')
      : 'Fits horizontally at ' + a.viewportWidth + ' pixels';
    if (s && s.outcome === 'fixed' && s.width === a.width && a.overflow === 0) { text = 'Fixed at ' + s.width + ' pixels, was ' + s.overflow + ' pixels of sideways scroll'; }
    if (lr.textContent !== text) { lr.textContent = text; }
  }

  return {
    celebrate: celebrate,
    linkBtn: linkBtn,
    renderHeadline: renderHeadline,
    announce: announce
  };
});
