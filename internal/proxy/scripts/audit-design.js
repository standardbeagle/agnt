// Design anti-pattern audit — wraps the vendored Impeccable browser detector
// (Apache-2.0, https://impeccable.style): 59 deterministic rules for the
// design tells AI-generated frontends share (overused fonts, purple-to-blue
// gradients, cards nested in cards, gray text on colored backgrounds,
// side-tab borders, gradient text, low contrast...).
//
// DELAY LOAD: the detector bundle is ~366KB and is NOT part of the injected
// instrumentation. It is served from /__devtool_impeccable and injected only
// on the first auditDesign() call — the same pattern html2canvas-loader uses
// for capture and accessibility.js uses for axe-core. Auto-scan is disabled
// via window.__IMPECCABLE_CONFIG__ before injection so loading the bundle
// never mutates the page or runs work the caller didn't ask for.
//
// ENGINE CHOICE: Impeccable also ships static-HTML, regex, and source-tree
// engines; this audit deliberately binds only the live-DOM browser engine
// (window.impeccableDetect) — an audit answers for the rendered page, not
// for source code.

(function() {
  'use strict';

  // The host page, read only through window.__devtool_page (page-dom.js):
  // the host app's document via __devtool_context, light DOM, agnt's own
  // injection excluded. See TestAuditorsReadThePageThroughPageDom.
  var pageDom = window.__devtool_page;

  function computeFindingID(type, selector, message) {
    return window.__devtool_audit_utils.computeFindingID(type, selector, message);
  }
  function registerFinding(id, selector) {
    window.__devtool_audit_utils.registerFinding(id, selector);
  }
  function calculateGrade(score) {
    return window.__devtool_audit_utils.calculateGrade(score);
  }

  var inflight = null;

  function ensureDetector() {
    if (typeof window.impeccableDetect === 'function') {
      return Promise.resolve();
    }
    if (inflight) {
      return inflight;
    }
    inflight = new Promise(function(resolve, reject) {
      if (typeof window.impeccableDetect === 'function') {
        resolve();
        return;
      }
      // The bundle auto-scans on load unless told not to; an audit must be
      // pull-only, so disable before the script evaluates.
      window.__IMPECCABLE_CONFIG__ = window.__IMPECCABLE_CONFIG__ || {};
      window.__IMPECCABLE_CONFIG__.autoScan = false;

      // The detector is agnt's own script, so look it up on the raw host
      // document (pageDom.query would, rightly, never return an agnt node).
      var existing = pageDom.doc().querySelector('script[data-devtool-impeccable]');
      if (existing) {
        existing.addEventListener('load', function() { resolve(); });
        existing.addEventListener('error', function() { reject(new Error('impeccable detector failed to load')); });
        return;
      }
      var script = document.createElement('script');
      script.src = '/__devtool_impeccable';
      script.setAttribute('data-devtool-impeccable', '1');
      script.onload = function() {
        if (typeof window.impeccableDetect === 'function') {
          resolve();
        } else {
          reject(new Error('impeccable detector loaded but window.impeccableDetect is undefined'));
        }
      };
      script.onerror = function() {
        inflight = null; // allow a retry on the next audit call
        reject(new Error('impeccable detector failed to load from /__devtool_impeccable'));
      };
      (pageDom.doc().head || pageDom.html()).appendChild(script);
    });
    return inflight;
  }

  // impeccableDetect() returns per-element results:
  //   {selector, tagName, rect, isPageLevel, isHidden,
  //    findings: [{type, category, severity, advisory, detail, name, description}]}
  // Flatten into the shared audit shape. Advisory findings are surfaced as
  // info and never scored — the detector's own contract is that advisories
  // are not failures.
  // designScore: a weighted deduction per anti-pattern TYPE, not per element.
  // Each type costs its weight (error 12, warning 6) × (1 + log2 count),
  // capped at 3× the weight, so the fifth low-contrast label costs less than
  // the first and one rule cannot sink the page alone. The penalty total P
  // maps to 100·e^(−P/100): one warning is 94 (as before), and a page with
  // many problems approaches but never reaches 0, so a meh page and a broken
  // one still score differently (the old 100 − 6/warning − 12/error hit 0 at
  // 17 warnings and stopped telling pages apart).
  var DESIGN_WEIGHT = { error: 12, critical: 12, warning: 6 };
  function designScore(counts) {
    var penalties = [];
    var total = 0;
    Object.keys(counts).forEach(function(key) {
      var c = counts[key];
      var w = DESIGN_WEIGHT[c.severity] || 6;
      var points = Math.min(3 * w, w * (1 + Math.log(c.count) / Math.LN2));
      total += points;
      penalties.push({ type: c.type, severity: c.severity, count: c.count, points: Math.round(points * 10) / 10 });
    });
    penalties.sort(function(a, b) { return b.points - a.points; });
    var score = Math.round(100 * Math.exp(-total / 100));
    var explain = penalties.length === 0
      ? 'No design anti-patterns: 100.'
      : 'penalty ' + (Math.round(total * 10) / 10) + ' = ' + penalties.map(function(p) { return p.points + ' (' + p.type + ' ×' + p.count + ', ' + p.severity + ')'; }).join(' + ') +
        '; score = 100·e^(−penalty/100) = ' + score + '. Each anti-pattern type costs its weight (error 12, warning 6) × (1 + log2 count), capped at 3× the weight.';
    return { score: score, penalties: penalties, explain: explain };
  }

  function buildReport(elements, raw) {
    var findings = [];
    var findingSelectors = {};
    var counts = {};
    var errorCount = 0, warningCount = 0, infoCount = 0;

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (el.isHidden) continue; // hidden elements do not cost the viewer anything
      var fs = el.findings || [];
      for (var j = 0; j < fs.length; j++) {
        var f = fs[j];
        var severity = f.advisory ? 'info' : (f.severity || 'warning');
        var message = (f.name || f.type) + (f.detail ? ' — ' + f.detail : '');
        var id = computeFindingID('design-' + f.type, el.selector, message);
        findingSelectors[id] = el.selector || '';
        registerFinding(id, el.selector || '');
        findings.push({
          id: id,
          type: f.type,
          category: f.category || 'quality',
          severity: severity,
          advisory: f.advisory === true,
          selector: el.selector,
          message: message,
          description: f.description || ''
        });
        if (severity === 'error' || severity === 'critical' || severity === 'warning') {
          if (severity === 'warning') warningCount++; else errorCount++;
          var key = f.type + '|' + severity;
          if (!counts[key]) counts[key] = { type: f.type, severity: severity, count: 0 };
          counts[key].count++;
        } else { infoCount++; }
      }
    }
    var scoring = designScore(counts);
    var score = scoring.score;
    var grade = calculateGrade(score);

    var actionable = errorCount + warningCount;
    var summaryParts = [];
    if (actionable === 0) {
      summaryParts.push('No design anti-patterns detected');
    } else {
      summaryParts.push(actionable + ' design anti-pattern' + (actionable === 1 ? '' : 's') +
        ' (' + errorCount + ' error, ' + warningCount + ' warning)');
    }
    if (infoCount > 0) summaryParts.push(infoCount + ' advisory');
    summaryParts.push('Impeccable browser engine, live DOM');
    var summary = summaryParts.join('. ');

    if (raw) {
      return {
        audit: 'design',
        score: score,
        grade: grade,
        scoring: { explain: scoring.explain, penalties: scoring.penalties },
        summary: summary,
        checkedAt: new Date().toISOString(),
        findings: findings,
        findingSelectors: findingSelectors
      };
    }

    var byType = {};
    for (var gi = 0; gi < findings.length; gi++) {
      var gf = findings[gi];
      if (!byType[gf.type]) byType[gf.type] = [];
      if (byType[gf.type].length < 5) {
        byType[gf.type].push({
          id: gf.id,
          severity: gf.severity,
          selector: gf.selector,
          message: gf.message
        });
      }
    }
    return {
      audit: 'design',
      score: score,
      grade: grade,
      scoring: { explain: scoring.explain, penalties: scoring.penalties },
      summary: summary,
      checkedAt: new Date().toISOString(),
      stats: {
        elementsFlagged: elements.length,
        errors: errorCount,
        warnings: warningCount,
        info: infoCount,
        totalIssues: findings.length
      },
      findingsByType: byType
    };
  }

  function auditDesign(options) {
    options = options || {};
    var raw = options.raw === true;
    return ensureDetector().then(function() {
      var elements = window.impeccableDetect() || [];
      return buildReport(elements, raw);
    });
  }

  window.__devtool_audit_design = {
    auditDesign: auditDesign
  };

  if (!window.__devtool) { window.__devtool = {}; }
  if (!window.__devtool.audit) { window.__devtool.audit = {}; }
  window.__devtool.audit.auditDesign = auditDesign;
})();
