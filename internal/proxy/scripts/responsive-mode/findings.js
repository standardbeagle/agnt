// Measuring the page at a width, and comparing it with what was sent.
window.__devtool_part('responsive-mode/findings', [
  'responsive-mode/stage', 'responsive-mode/widgets', 'responsive-mode/content-frame',
  'responsive-mode/headline', 'responsive-mode/overlays', 'responsive-mode/session'
], function(
  stage, widgets, contentFrame, headline, overlays, session
) {
  'use strict';

  
  // liveMeasure is the cheap tier: the page width against its viewport, read
  // on the same frame as the width change (and, with a fix preview on, also
  // with the preview applied). Every width readout draws from it.
  function liveMeasure() {
    var ns = window.__devtool_responsive;
    var win = contentFrame.frameWin();
    if (!ns || typeof ns.measurePage !== 'function' || !win) { stage.state.live = null; return null; }
    var m;
    try {
      if (!win.document || !win.document.documentElement) { stage.state.live = null; return null; }
      var had = contentFrame.detachPreview();
      m = ns.measurePage(win);
      if (had) {
        contentFrame.attachPreview();
        m.previewOverflow = ns.measurePage(win).overflow;
      }
    } catch (e) {
      stage.state.live = null;
      return null; // cross-origin or mid-navigation
    }
    m.width = stage.state.width;
    stage.state.live = m;
    if (m.viewportWidth && Math.abs(m.viewportWidth - stage.state.width) <= 1) {
      stage.state.health[stage.state.width] = m.overflow > 0 ? 1 : 0;
    }
    return m;
  }

  function settled() {
    var a = stage.state.analysis;
    return !!(a && a.width === stage.state.width && !stage.state.measuring);
  }

  // current returns what the headline should state for THIS width: the live
  // measurement while causes settle, the settled analysis after.
  function current() {
    var lv = stage.state.live && stage.state.live.width === stage.state.width ? stage.state.live : null;
    var a = stage.state.analysis && stage.state.analysis.width === stage.state.width ? stage.state.analysis : null;
    if (lv) { return { pageWidth: lv.pageWidth, viewportWidth: lv.viewportWidth, overflow: lv.overflow }; }
    if (a) { return { pageWidth: a.pageWidth, viewportWidth: a.viewportWidth, overflow: a.overflow }; }
    return null;
  }

  // captureShifts runs the layout/overflow detectors (responsive.js) against
  // the frame's contentWindow at the current width with the fix preview
  // detached, measures the page and clusters the overflow findings into root
  // causes, then re-applies the preview and measures what it would give.
  function captureShifts() {
    if (stage.state.shiftTimer) { clearTimeout(stage.state.shiftTimer); }
    stage.state.shiftTimer = null;
    var ns = window.__devtool_responsive;
    if (!stage.state.iframe || !ns || typeof ns.detectLayoutIssues !== 'function') {
      return stage.state.shifts;
    }
    var win;
    try {
      win = stage.state.iframe.contentWindow;
      if (!win || !win.document) { return stage.state.shifts; }
    } catch (e) {
      stage.state.analysisError = 'the framed page is not readable (cross-origin)';
      session.renderAll();
      return stage.state.shifts;
    }

    var had = contentFrame.detachPreview();
    var findings = [];
    try {
      findings = findings.concat(ns.detectLayoutIssues(win, stage.state.width) || []);
      if (typeof ns.detectOverflowIssues === 'function') {
        findings = findings.concat(ns.detectOverflowIssues(win, stage.state.width) || []);
      }
    } catch (e) {
      if (had) { contentFrame.attachPreview(); }
      return stage.state.shifts; // detector threw (e.g. mid-navigation); keep last good
    }

    var nextIds = {};
    for (var i = 0; i < findings.length; i++) {
      var f = findings[i];
      f.isNew = !stage.state.prevShiftIds[f.id];
      f.width = stage.state.width;
      nextIds[f.id] = true;
    }
    findings.sort(function(a, b) {
      var sevRank = { critical: 0, warning: 1, info: 2 };
      var sa = sevRank[a.severity] != null ? sevRank[a.severity] : 3;
      var sb = sevRank[b.severity] != null ? sevRank[b.severity] : 3;
      if (sa !== sb) { return sa - sb; }
      if (a.isNew !== b.isNew) { return a.isNew ? -1 : 1; }
      return (a.selector || '').localeCompare(b.selector || '');
    });

    stage.state.prevShiftIds = nextIds;
    stage.state.shifts = findings;
    stage.state.analysisError = '';
    try {
      stage.state.measuredWidth = win.innerWidth || 0;
      stage.state.analysis = typeof ns.clusterCauses === 'function' ? ns.clusterCauses(win, findings) : null;
      if (stage.state.analysis) { stage.state.analysis.width = stage.state.width; }
      stage.state.breakpoints = typeof ns.parseBreakpoints === 'function' ? ns.parseBreakpoints(win) : [];
    } catch (e) {
      stage.state.analysis = null;
      stage.state.analysisError = (e && e.message) || String(e);
      console.error('[Responsive] cause analysis failed', e);
    }
    if (had) { contentFrame.attachPreview(); }
    stage.state.preview = null;
    if (had && stage.state.analysis) {
      try { stage.state.preview = ns.measurePage(win); } catch (e) { stage.state.preview = null; }
    }
    stage.state.measuring = false;
    var before = stage.state.live && stage.state.live.width === stage.state.width ? stage.state.live.overflow : null;
    liveMeasure();
    if (before !== null && stage.state.live && stage.state.live.overflow !== before) { stage.state.spillAnimUntil = Date.now() + 500; }
    evaluateAgainstSent();

    stage.state.enter = true;
    session.renderAll();
    stage.state.enter = false;
    overlays.bindScrollTracking();
    headline.announce();
    if (!stage.state.sweep) { session.emitState(); }
    return findings;
  }

  // evaluateAgainstSent compares a fresh settled measurement with the
  // baseline stored at send time. Only the same width on the same route is
  // comparable; the receipt advances only on that comparison.
  function evaluateAgainstSent() {
    var s = stage.state.lastSent;
    var a = stage.state.analysis;
    if (!s || !a || a.width !== s.width) { return; }
    if (s.route && contentFrame.frameRoute() && contentFrame.frameRoute() !== s.route) { s.compare = 'route'; return; }
    s.compare = 'here';
    if (s.outcome === 'fixed') { return; }
    var k = window.__devtool_activity;
    if (s.overflow > 0 && a.overflow === 0) {
      s.outcome = 'fixed';
      s.fixedAt = Date.now();
      var measure = s.overflow + ' → 0px';
      var detail = 'No sideways scroll at ' + s.width + 'px';
      if (stage.state.stepper) {
        stage.state.stepper.verify({ measure: measure, detail: detail });
        var m = stage.state.stepper.el.querySelector('.agnt-measure');
        if (m && m.parentNode) { m.parentNode.removeChild(m); } // the headline states it
      }
      if (k) { k.publish('check.verified', { ref: s.ref, measure: measure, detail: detail, surface: 'responsive' }); }
      headline.celebrate();
    } else if (a.overflow !== s.overflow && s.lastChecked !== a.overflow) {
      s.lastChecked = a.overflow;
      var n = a.causes.length;
      if (k) {
        k.publish('check.failed', {
          ref: s.ref, measure: s.overflow + ' → ' + a.overflow + 'px', surface: 'responsive',
          detail: n === 1 ? '1 cause remains' : widgets.plural(n, 'cause') + ' remain'
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Hand-off
  // ---------------------------------------------------------------------------

  // captureSnapshot freezes the framed page as sent: its DOM with every
  // same-origin stylesheet inlined (so a later CSS edit cannot repaint it) and
  // scripts removed, plus the scroll position. Shown as "When sent" after a
  // recheck. Returns null when the page cannot be serialised.
  function captureSnapshot(win, width, pageWidth) {
    try {
      var doc = win.document;
      var css = [];
      var sheets = doc.styleSheets || [];
      for (var i = 0; i < sheets.length; i++) {
        try {
          var rules = sheets[i].cssRules;
          for (var j = 0; j < rules.length; j++) { css.push(rules[j].cssText); }
        } catch (e) {
          if (sheets[i].href) { css.push('@import url("' + String(sheets[i].href).replace(/"/g, '%22') + '");'); }
        }
      }
      Array.prototype.slice.call(doc.adoptedStyleSheets || []).forEach(function(s) {
        if (s === stage.state.previewSheet) { return; }
        try { Array.prototype.forEach.call(s.cssRules, function(r) { css.push(r.cssText); }); } catch (e) { /* skip */ }
      });
      var clone = doc.documentElement.cloneNode(true);
      Array.prototype.slice.call(clone.querySelectorAll('script, link[rel~="stylesheet"], style, noscript, [id^="__devtool"]'))
        .forEach(function(n) { if (n.parentNode) { n.parentNode.removeChild(n); } });
      var head = clone.querySelector('head');
      if (!head) { head = doc.createElement('head'); clone.insertBefore(head, clone.firstChild); }
      var base = doc.createElement('base');
      base.setAttribute('href', win.location.href);
      head.insertBefore(base, head.firstChild);
      var style = doc.createElement('style');
      style.textContent = css.join('\n');
      head.appendChild(style);
      var html = '<!doctype html>' + clone.outerHTML;
      if (html.length > 3000000) { return null; }
      return { html: html, scrollX: win.scrollX || 0, scrollY: win.scrollY || 0, width: width, pageWidth: pageWidth, at: Date.now() };
    } catch (e) {
      console.warn('[Responsive] could not capture the page as sent; Compare will show the measurements only', e);
      return null;
    }
  }

  return {
    liveMeasure: liveMeasure,
    settled: settled,
    current: current,
    captureShifts: captureShifts,
    captureSnapshot: captureSnapshot
  };
});
