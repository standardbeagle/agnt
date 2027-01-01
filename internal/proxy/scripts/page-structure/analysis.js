// Reading the page as a tree of boxes, with its problems.
window.__devtool_part('page-structure/analysis', [
  'page-structure/shared', 'page-structure/kinds', 'page-structure/box-facts', 'page-structure/text',
  'page-structure/drawing'
], function(
  shared, kinds, boxFacts, text, drawing
) {
  'use strict';

  var pageDom = window.__devtool_page;

    function collectProblems() {
    var layout = window.__devtool_layout;
    var list = [];
    var meta = { diagnose: null, overlaps: null };
    if (layout && typeof layout.diagnose === 'function') {
      try {
        var d = layout.diagnose();
        meta.diagnose = { scanned: d.scanned, capped: d.capped, ignored: d.ignored };
        list = list.concat(d.findings || []);
      } catch (e) { meta.diagnose = { error: String(e && e.message || e) }; }
    }
    if (layout && typeof layout.findOverlaps === 'function') {
      try {
        var o = layout.findOverlaps();
        meta.overlaps = { scanned: o.scanned, total: o.total, capped: o.capped, ignored: o.ignored, viewport_only: true };
        list = list.concat(o.findings || []);
      } catch (e) { meta.overlaps = { error: String(e && e.message || e) }; }
    }
    return { list: list, meta: meta };
  }

  var PROBLEM_LABEL = {
    'overlap': 'overlap',
    'containing-block-trap': 'containing-block trap',
    'ineffective-zindex': 'ineffective z-index',
    'click-interception': 'click interception',
    'clipped-descendant': 'clipped descendant',
    'content-spill': 'content spill'
  };

  function analyze(opts) {
    opts = opts || {};
    var t0 = Date.now();
    var body = pageDom.body();
    if (!body) return { error: 'the page has no <body> yet' };
    var layout = window.__devtool_layout;
    var budget = (layout && layout.limits && layout.limits.maxElements) || 4000;
    var maxNodes = Math.min(opts.maxNodes || kinds.MAX_NODES, kinds.MAX_NODES);

    var problems = collectProblems();
    // element -> [{index, role}] for every problem that names it.
    var problemEls = typeof Map === 'function' ? new Map() : null;
    var resolved = problems.list.map(function(f, i) {
      var subject = boxFacts.resolve(f.selector), cause = boxFacts.resolve(f.cause);
      if (problemEls) {
        if (subject) { if (!problemEls.has(subject)) problemEls.set(subject, []); problemEls.get(subject).push({ index: i, role: 'subject' }); }
        if (cause && cause !== subject) { if (!problemEls.has(cause)) problemEls.set(cause, []); problemEls.get(cause).push({ index: i, role: 'cause' }); }
      }
      return { subject: subject, cause: cause };
    });

    var els = [];
    var nodeByEl = typeof Map === 'function' ? new Map() : null;
    var cbCount = typeof Map === 'function' ? new Map() : null;
    var scanned = 0, total = 0, wrappersFolded = 0;
    var walkCapped = false, nodesCapped = false;
    var viewportFixed = 0, icbAbsolute = 0;

    function makeNode(el, c, tags, wrappers, stackRoot) {
      var id = 'n' + els.length;
      els.push(el);
      var node = {
        id: id,
        label: boxFacts.labelOf(el),
        selector: pageDom.selectorFor(el),
        tag: el.localName,
        rect: boxFacts.rectOf(el),
        display: c.display,
        position: c.position,
        tags: tags,
        problems: [],
        wrappers: wrappers,
        stackingRoot: stackRoot ? (nodeByEl && nodeByEl.get(stackRoot) ? nodeByEl.get(stackRoot).id : null) : null,
        stackingRootSelector: stackRoot ? pageDom.selectorFor(stackRoot) : ':root',
        children: []
      };
      if (pageDom.ambiguousSelector && pageDom.ambiguousSelector(el)) node.selectorAmbiguous = true;
      if (c.zIndex && c.zIndex !== 'auto') node.zIndex = c.zIndex;
      return node;
    }

    // visit: depth-first, parents before children. `parent` is the nearest
    // kept outline node, `wrappers` the elements skipped since it.
    function visit(el, parent, wrappers, stackRoot, depth) {
      if (walkCapped) return;
      if (scanned >= budget) { walkCapped = true; return; }
      if (depth > kinds.MAX_WALK_DEPTH) { walkCapped = true; return; }
      scanned++;
      if (kinds.NOT_BOXES.test(el.localName || '')) return;
      var c = pageDom.computed(el);
      if (c.display === 'none') return;
      var kids = pageDom.children(el);
      if (c.display === 'contents') {
        for (var i0 = 0; i0 < kids.length; i0++) visit(kids[i0], parent, wrappers, stackRoot, depth + 1);
        return;
      }
      var isRoot = el === body;
      var tags = boxFacts.tagsFor(el, c);
      var pos = c.position;
      if (pos === 'fixed' || pos === 'absolute') {
        var cb = boxFacts.containingBlockOf(el, c);
        if (cb.el && cbCount) {
          var entry = cbCount.get(cb.el) || { fixed: 0, absolute: 0, cause: cb.cause, property: cb.property, selectors: [] };
          entry[pos]++;
          if (entry.selectors.length < 5) entry.selectors.push(pageDom.selectorFor(el));
          cbCount.set(cb.el, entry);
        } else if (pos === 'fixed') viewportFixed++;
        else icbAbsolute++;
      }
      var r = el.getBoundingClientRect();
      var hasProblem = !!(problemEls && problemEls.has(el));
      var keep = isRoot || tags.length > 0 || hasProblem;
      if (!keep && boxFacts.hasArea(r)) {
        if (kinds.SECTIONING.test(el.localName || '')) keep = true;
        else if (kinds.BLOCKISH.test(c.display || '') && boxFacts.boxChildren(el).length >= 2) keep = true;
      }
      // A box nobody can see (no area, not positioned, no problem) is not kept.
      if (keep && !isRoot && !boxFacts.hasArea(r) && !hasProblem && pos === 'static') keep = false;
      var node = null;
      if (keep) {
        total++;
        if (els.length < maxNodes) {
          node = makeNode(el, c, tags, wrappers, stackRoot);
          if (nodeByEl) nodeByEl.set(el, node);
          if (parent) parent.children.push(node);
          wrappersFolded += wrappers;
        } else {
          nodesCapped = true;
        }
      }
      var childStack = tags.some(function(t) { return t.kind === 'stacking'; }) ? el : stackRoot;
      if (el.namespaceURI === 'http://www.w3.org/2000/svg') return; // svg is a leaf box
      var nextParent = node || parent;
      var nextWrappers = node ? 0 : (keep ? wrappers : wrappers + 1);
      for (var i = 0; i < kids.length; i++) visit(kids[i], nextParent, nextWrappers, childStack, depth + 1);
    }

    // The body is always the root entry.
    visit(body, null, 0, null, 0);
    var rootNode = (nodeByEl && nodeByEl.get(body)) || null;

    // Containing-block tags, now the descendants are known.
    var counts = { boxes: els.length, positioned: 0, containingBlocks: 0, stackingContexts: 0, scrollContainers: 0, clipContainers: 0, flex: 0, grid: 0, problems: problems.list.length };
    if (cbCount) {
      cbCount.forEach(function(entry, el) {
        var node = nodeByEl.get(el);
        if (!node) return;
        var parts = [];
        if (entry.fixed) parts.push(entry.fixed + ' fixed');
        if (entry.absolute) parts.push(entry.absolute + ' absolute');
        var n = entry.fixed + entry.absolute;
        node.tags.push({
          kind: 'containing-block',
          label: 'containing block for ' + parts.join(', ') + ' descendant' + (n === 1 ? '' : 's'),
          cause: entry.cause,
          count: n, fixed: entry.fixed, absolute: entry.absolute,
          descendants: entry.selectors
        });
      });
    }

    // Problems onto nodes.
    var problemOut = problems.list.map(function(f, i) {
      var rs = resolved[i];
      var sn = rs.subject && nodeByEl ? nodeByEl.get(rs.subject) : null;
      var cn = rs.cause && nodeByEl ? nodeByEl.get(rs.cause) : null;
      var p = {
        check: f.check,
        label: PROBLEM_LABEL[f.check] || f.check,
        severity: f.severity,
        selector: f.selector,
        cause: f.cause || '',
        cause_property: f.cause_property || '',
        detail: f.detail || '',
        fix: f.fix || '',
        avoid: f.avoid || '',
        node: sn ? sn.id : null,
        causeNode: cn ? cn.id : null
      };
      if (f.overlap) p.overlap = f.overlap;
      if (sn) sn.problems.push({ index: i, role: 'subject', check: f.check, label: p.label, severity: f.severity });
      if (cn && cn !== sn) cn.problems.push({ index: i, role: 'cause', check: f.check, label: p.label, severity: f.severity });
      return p;
    });

    els.forEach(function(el) {
      var node = nodeByEl.get(el);
      node.tags.sort(function(a, b) { return text.TAG_ORDER.indexOf(a.kind) - text.TAG_ORDER.indexOf(b.kind); });
      node.tags.forEach(function(t) {
        if (t.kind === 'positioned') counts.positioned++;
        else if (t.kind === 'containing-block') counts.containingBlocks++;
        else if (t.kind === 'stacking') counts.stackingContexts++;
        else if (t.kind === 'scroll') counts.scrollContainers++;
        else if (t.kind === 'clip') counts.clipContainers++;
        else if (t.kind === 'layout') counts[t.label]++;
      });
      node.kind = text.primaryKind(node);
    });

    var allEls = 0;
    try { allEls = pageDom.queryAll('*').length; } catch (e) { allEls = scanned; }

    var result = {
      url: String((pageDom.win().location || {}).href || ''),
      viewport: { width: pageDom.win().innerWidth, height: pageDom.win().innerHeight },
      root: rootNode,
      counts: counts,
      problems: problemOut,
      fixedToViewport: viewportFixed,
      absoluteToInitialBlock: icbAbsolute,
      scanned: scanned,
      elements: allEls,
      total: total,
      wrappersFolded: wrappersFolded,
      capped: walkCapped || nodesCapped,
      walkCapped: walkCapped,
      nodesCapped: nodesCapped,
      limits: { maxElements: budget, maxNodes: maxNodes },
      checks: problems.meta,
      ms: Date.now() - t0
    };
    result.summary = text.summaryLine(result);
    shared.last = { els: els, byId: {}, result: result };
    els.forEach(function(el, i) { shared.last.byId['n' + i] = el; });
    if (drawing.overlay.showing) drawing.drawAll();
    return result;
  }

  return {
    analyze: analyze
  };
});
