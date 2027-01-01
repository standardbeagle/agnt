// The few causes behind many overflowing elements, and how much each would save.
window.__devtool_part('responsive/cause-clusters', [
  'responsive/iframe-page', 'responsive/constraints'
], function(
  iframePage, constraints
) {
  'use strict';

  var pageDom = window.__devtool_page;

  // ---------------------------------------------------------------------------
  // Root-cause clustering
  //
  // detectOverflowIssues flags EVERY element whose box ends past the viewport,
  // so one 640px table yields a finding per row, cell and badge. That is a true
  // symptom list but a useless diagnosis. clusterCauses walks the flagged
  // elements and their ancestors, reads the specified CSS that pins a width
  // (min-width, a px width, fixed grid tracks, grid columns that cannot stack,
  // a flex row that does not wrap, nowrap text), and returns the few elements
  // whose constraints force the sideways scroll, each with the flagged
  // elements it explains.
  //
  // Where the browser supports constructed stylesheets, each cause is then
  // MEASURED rather than guessed: every candidate constraint is relaxed through
  // a temporary adopted stylesheet (no DOM mutation, so page MutationObservers
  // and agnt's own mutation log see nothing; removed in the same task, so
  // nothing paints), and forcesPx is how much page width that one constraint
  // still forces when all the others are relaxed. A candidate that forces 0px
  // at this width is dropped. Without that support the heuristic list stands
  // and measured is false.
  // ---------------------------------------------------------------------------

  var MAX_CAUSES = 6;

  // measurePage reads the framed page's real width against its viewport.
  function measurePage(win) {
    var doc = win.document;
    var de = doc.documentElement;
    var page = Math.max(de ? de.scrollWidth : 0, doc.body ? doc.body.scrollWidth : 0);
    var view = win.innerWidth || (de ? de.clientWidth : 0) || 0;
    return { pageWidth: page, viewportWidth: view, overflow: Math.max(0, page - view) };
  }

  // withRelaxSheet runs fn(relaxOnly) with a temporary adopted stylesheet on
  // the framed document. relaxOnly(list) rewrites that sheet to relax exactly
  // the given causes and returns the page width that results. No DOM
  // mutation (page MutationObservers and agnt's own mutation log see
  // nothing), and the sheet is removed in the same task, so nothing paints.
  // Returns null when constructed stylesheets are unavailable or fn threw.
  function withRelaxSheet(win, fn) {
    var doc = win.document;
    if (typeof win.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) return null;
    var sheet;
    try {
      sheet = new win.CSSStyleSheet();
      if (typeof sheet.replaceSync !== 'function') return null;
    } catch (e) { return null; }
    // adoptedStyleSheets is a live ObservableArray in Chrome: keep a COPY, or
    // the restore below would reassign the array that already holds the
    // relax sheet and leave the page permanently "fixed".
    var prev = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
    var relaxOnly = function(list) {
      var css = [];
      for (var i = 0; i < list.length; i++) css.push(list[i].selector + ' { ' + list[i].relax + ' }');
      try { sheet.replaceSync(css.join('\n')); } catch (e) { sheet.replaceSync(''); }
      return measurePage(win).pageWidth;
    };
    try {
      doc.adoptedStyleSheets = prev.concat([sheet]);
      return fn(relaxOnly);
    } catch (e) {
      return null;
    } finally {
      try { sheet.replaceSync(''); } catch (e3) { /* emptied below by removal */ }
      try { doc.adoptedStyleSheets = prev; } catch (e2) { /* restore best-effort */ }
    }
  }

  // measureContributions records each candidate's forcesPx: how much page
  // width it still forces when every other candidate is relaxed. Returns
  // false when constructed stylesheets are unavailable (the heuristic list
  // then stands).
  function measureContributions(win, causes) {
    if (!causes.length) return false;
    var out = withRelaxSheet(win, function(relaxOnly) {
      var allRelaxed = relaxOnly(causes);
      for (var i = 0; i < causes.length; i++) {
        var others = causes.filter(function(c) { return c !== causes[i]; });
        causes[i].forcesPx = Math.max(0, Math.round(relaxOnly(others) - allRelaxed));
      }
      return { allRelaxed: allRelaxed };
    });
    return out || false;
  }

  // reconcileSavings splits the overflow into slices that ADD UP to it.
  // forcesPx answers "what does this constraint force on its own", and those
  // numbers overlap (a sidebar and a table inside the column next to it both
  // push the same page edge), so they never sum to the headline. Here the
  // measured causes are relaxed one at a time, cumulatively, always taking
  // the one that saves the most next (ties: the larger forcesPx). savesPx is
  // what fixing that cause saves once the causes before it are fixed;
  // residualPx is what remains with every detected rule relaxed. So
  // sum(savesPx) + residualPx === overflow, exactly, in whole px.
  // Returns the causes in that order, or null when nothing was measurable.
  function reconcileSavings(win, causes, metrics) {
    var measured = causes.filter(function(c) { return c.relax && c.forcesPx !== undefined; });
    if (!measured.length) return null;
    var order = withRelaxSheet(win, function(relaxOnly) {
      var done = [];
      var left = measured.slice();
      var prevW = Math.round(metrics.pageWidth);
      while (left.length) {
        var best = null;
        var bestW = 0;
        for (var i = 0; i < left.length; i++) {
          var w = Math.round(relaxOnly(done.concat([left[i]])));
          if (!best || w < bestW || (w === bestW && (left[i].forcesPx || 0) > (best.forcesPx || 0))) {
            best = left[i];
            bestW = w;
          }
        }
        best.savesPx = Math.max(0, prevW - Math.max(bestW, metrics.viewportWidth));
        prevW = Math.max(bestW, metrics.viewportWidth);
        done.push(best);
        left.splice(left.indexOf(best), 1);
      }
      return done;
    });
    if (!order) return null;
    var sum = 0;
    order.forEach(function(c) { sum += c.savesPx; });
    return { order: order, residualPx: Math.max(0, metrics.overflow - sum) };
  }

  /**
   * Collapse per-element overflow findings into the few constraints causing
   * them. Returns {pageWidth, viewportWidth, overflow, causes[], unattributed,
   * flagged, measured, reconciled, residualPx?, headline}. Each cause: {n,
   * selector, name, kind, property, value, label, title, fix, affected,
   * forcesPx?, savesPx?, relax?, overflowPx}. When reconciled, the causes
   * are in fix order and sum(savesPx) + residualPx === overflow.
   * @param {Window} win - framed page window
   * @param {array} findings - detector findings at this width
   */
  function clusterCauses(win, findings) {
    var doc = win.document;
    var metrics = measurePage(win);
    var vw = metrics.viewportWidth;
    var result = {
      pageWidth: metrics.pageWidth,
      viewportWidth: vw,
      overflow: metrics.overflow,
      causes: [],
      unattributed: 0,
      flagged: 0,
      measured: false,
      headline: ''
    };

    // Flagged = elements forcing horizontal scroll.
    var flaggedEls = [];
    var flaggedSet = new Map();
    (findings || []).forEach(function(f) {
      if (!f || f.type !== 'overflow' || !f.details || f.details.overflow === undefined || !f.selector) return;
      var el = null;
      el = pageDom.forWindow(win).query(f.selector);
      if (!el || flaggedSet.has(el)) return;
      flaggedSet.set(el, f);
      flaggedEls.push(el);
    });
    result.flagged = flaggedEls.length;

    var rules = constraints.collectStyleRules(win);
    var root = doc.documentElement;
    var body = doc.body;

    // Candidates: flagged elements and their ancestors (below body), in
    // document order.
    var candSet = new Map();
    var cands = [];
    flaggedEls.forEach(function(el) {
      var cur = el;
      var guard = 0;
      while (cur && cur !== body && cur !== root && cur.nodeType === 1 && guard++ < 64) {
        if (!candSet.has(cur)) { candSet.set(cur, true); cands.push(cur); }
        cur = cur.parentElement;
      }
    });
    cands.sort(function(a, b) {
      if (a === b) return 0;
      var pos = a.compareDocumentPosition(b);
      return (pos & 4) ? -1 : 1; // DOCUMENT_POSITION_FOLLOWING
    });

    var causes = [];
    var causeOf = new Map();
    cands.forEach(function(el) {
      var c = constraints.constraintFor(el, win, vw, rules, flaggedSet.has(el));
      if (!c) return;
      c.el = el;
      c.name = constraints.shortName(el);
      c.selector = flaggedSet.has(el) ? flaggedSet.get(el).selector : iframePage.generateSelectorInContext(el, win);
      c.affected = 0;
      var r = el.getBoundingClientRect();
      c.overflowPx = Math.max(0, Math.round(Math.max(r.right, r.left + el.scrollWidth) - vw));
      causes.push(c);
      causeOf.set(el, c);
    });

    if (causes.length) {
      var m = measureContributions(win, causes);
      if (m) {
        result.measured = true;
        result.residualPx = Math.max(0, Math.round(m.allRelaxed - vw));
        causes = causes.filter(function(c) { return c.forcesPx > 0; });
        causeOf = new Map();
        causes.forEach(function(c) { causeOf.set(c.el, c); });
      }
    }

    // Attribute every flagged element to its nearest cause (self or ancestor).
    var orphans = [];
    flaggedEls.forEach(function(el) {
      var cur = el;
      var guard = 0;
      while (cur && cur !== body && guard++ < 64) {
        var c = causeOf.get(cur);
        if (c) { c.affected++; return; }
        cur = cur.parentElement;
      }
      orphans.push(el);
    });

    // Overflow no constraint explains: name the outermost flagged elements so
    // the residue is visible rather than silently dropped.
    if (orphans.length && (!result.measured || result.residualPx > 0 || !causes.length)) {
      var outer = orphans.filter(function(el) {
        var p = el.parentElement;
        while (p && p !== body) {
          if (flaggedSet.has(p) && orphans.indexOf(p) !== -1) return false;
          p = p.parentElement;
        }
        return true;
      });
      outer.slice(0, 2).forEach(function(el) {
        var f = flaggedSet.get(el);
        var px = f.details.overflow || 0;
        var under = 0;
        orphans.forEach(function(o) { if (o === el || el.contains(o)) under++; });
        causes.push({
          el: el, name: constraints.shortName(el), selector: f.selector, kind: 'overflow',
          property: '', value: '', weight: px, overflowPx: px, affected: under,
          label: 'ends ' + px + 'px past the edge',
          title: 'Unexplained · ends ' + px + 'px past the edge',
          fix: 'inspect its width: __devtool.getContainer(\'' + f.selector + '\')'
        });
        orphans = orphans.filter(function(o) { return !(o === el || el.contains(o)); });
      });
    }
    result.unattributed = orphans.length;

    causes.sort(function(a, b) {
      var fa = a.forcesPx !== undefined ? a.forcesPx : -1;
      var fb = b.forcesPx !== undefined ? b.forcesPx : -1;
      if (fa !== fb) return fb - fa;
      return (b.weight || 0) - (a.weight || 0);
    });
    causes = causes.slice(0, MAX_CAUSES);
    result.reconciled = false;
    if (result.measured && metrics.overflow > 0) {
      var rec = reconcileSavings(win, causes, metrics);
      if (rec) {
        var rest = causes.filter(function(c) { return rec.order.indexOf(c) === -1; });
        causes = rec.order.concat(rest);
        result.residualPx = rec.residualPx;
        result.reconciled = true;
      }
    }
    result.causes = causes.map(function(c, i) {
      var out = {
        n: i + 1,
        selector: c.selector,
        name: c.name,
        kind: c.kind,
        property: c.property,
        value: c.value,
        label: c.label,
        title: c.title || c.label,
        fix: c.fix,
        affected: c.affected,
        overflowPx: c.overflowPx
      };
      if (c.highlightEl) {
        try { out.highlightSelector = iframePage.generateSelectorInContext(c.highlightEl, win); } catch (e) { /* outline the grid */ }
      }
      if (c.forcesPx !== undefined) out.forcesPx = c.forcesPx;
      if (c.savesPx !== undefined) out.savesPx = c.savesPx;
      if (c.relax) out.relax = c.relax;
      return out;
    });
    result.headline = headlineFor(result);
    return result;
  }

  function headlineFor(r) {
    if (r.overflow <= 0) {
      return 'fits at ' + r.viewportWidth + 'px · no sideways scroll';
    }
    var n = r.causes.length;
    return 'page ' + r.pageWidth + 'px in a ' + r.viewportWidth + 'px viewport · +' +
      r.overflow + 'px sideways scroll · ' + n + ' cause' + (n === 1 ? '' : 's');
  }

  return {
    measurePage: measurePage,
    withRelaxSheet: withRelaxSheet,
    clusterCauses: clusterCauses
  };
});
