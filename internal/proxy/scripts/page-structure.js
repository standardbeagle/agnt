// page-structure.js: window.__devtool_page_structure, the page broken into its
// container box hierarchy. (This leading comment keeps wrapModule from merging
// the IIFE into the shared bundle scope.)
//
// analyze() walks the host page (through window.__devtool_page, so agnt's own
// UI is never part of it) and returns an outline of the meaningful containers:
// positioned elements, containing blocks, stacking contexts, scroll and clip
// containers, flex/grid containers, sectioning elements and block containers
// that hold two or more boxes. Runs of trivial wrappers between two kept boxes
// fold into the child's `wrappers` count. Each kept box carries tags naming
// what it starts and the removable cause. The stacking-context causes come
// from utils.stackingContextTriggers and the containing-block causes from
// utils.containingBlockTrap: the same lists layout.findStackingContexts and
// inspection.getStacking use, so the three never disagree.
//
// Problems are layout.diagnose()'s findings plus layout.findOverlaps(), each
// attached to the boxes it names. The walk is bounded by layout's shared
// budget (limits.maxElements) and the outline by MAX_NODES; both report
// `capped` so truncation is never silent.
//
// Return values hold selectors and plain numbers, never DOM nodes. The last
// analysis keeps its elements privately so highlight(id) / show() can draw
// them; those draw into agnt's own mount (pageDom.agntRoot()).
//
// elementContext(el) is the same reading for one element: its ancestor chain
// up to <body> (trivial wrappers folded, the containing block and nearest
// stacking context marked) and a summary of its direct children. The element
// picker attaches it, so the AI gets where an element sits, not just its name.
//
// format(), formatElementContext() and breadcrumb() are pure: they turn a
// result into the compact text the AI receives, and work in any frame.

(function() {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  var MAX_NODES = 500;          // outline entries; more are counted, not listed
  var MAX_WALK_DEPTH = 1024;    // a DOM deeper than this is pathological
  var MAX_ANCESTORS = 12;       // elementContext: listed ancestors (nearest first)
  var MAX_CHILDREN = 8;         // elementContext: listed children
  var TEXT_MAX_TREE_LINES = 120;
  var VALUE_MAX = 40;

  var SECTIONING = /^(header|nav|main|aside|footer|section|article|form|dialog|table|ul|ol|menu|fieldset|figure|details)$/;
  var NOT_BOXES = /^(head|script|style|link|meta|template|noscript|br|wbr|title|base|source|track)$/;
  var BLOCKISH = /^(block|flow-root|list-item|flex|grid|table|inline-block|inline-flex|inline-grid|table-cell|table-row|table-row-group|table-header-group|table-footer-group|table-caption)$/;

  // Kind colours: one table for the page overlay and the panel legend.
  function tok(name, fallback) {
    var t = window.__devtoolTokens && window.__devtoolTokens.color;
    return (t && t[name]) || fallback;
  }
  var KINDS = [
    { kind: 'problem', label: 'Problem', color: tok('error', '#ef4444') },
    { kind: 'containing-block', label: 'Containing block', color: tok('warning', '#f59e0b') },
    { kind: 'stacking', label: 'Stacking context', color: tok('chaos', '#c026d3') },
    { kind: 'positioned', label: 'Positioned', color: tok('info', '#3b82f6') },
    { kind: 'scroll', label: 'Scroll / clip', color: tok('agent', '#0891b2') },
    { kind: 'layout', label: 'Flex / grid', color: tok('success', '#22c55e') }
  ];
  var KIND_COLOR = {};
  KINDS.forEach(function(k) { KIND_COLOR[k.kind] = k.color; });
  KIND_COLOR.clip = KIND_COLOR.scroll;

  function short(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length > VALUE_MAX ? s.slice(0, VALUE_MAX - 1) + '…' : s;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  function isAgnt(el) {
    return pageDom.isAgntNode(el) || !!(utils.isDevtoolElement && utils.isDevtoolElement(el));
  }

  // label: tag#id.class1.class2, short and readable (the selector is exact).
  function labelOf(el) {
    var s = el.localName || String(el.nodeName || '').toLowerCase();
    if (el.id && typeof el.id === 'string') s += '#' + el.id;
    var cls = typeof el.className === 'string' ? el.className : (el.getAttribute && el.getAttribute('class')) || '';
    var list = String(cls).trim().split(/\s+/).filter(function(c) { return c && c.indexOf('__devtool') !== 0; });
    if (list.length) s += '.' + list.slice(0, 2).join('.');
    return s;
  }

  function rectOf(el) {
    var r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  }

  function hasArea(r) { return r.width > 0 && r.height > 0; }

  function isFlexOrGridItem(el) {
    var p = el.parentElement;
    if (!p) return false;
    var d = pageDom.computed(p).display || '';
    return d.indexOf('flex') !== -1 || d.indexOf('grid') !== -1;
  }

  // layoutBrief: "flex row", "flex column wrap", "grid 3 cols (1fr 1fr 200px)".
  function layoutBrief(c) {
    var d = c.display || '';
    if (/flex/.test(d)) {
      var dir = c.flexDirection || 'row';
      return 'flex ' + dir + (c.flexWrap && c.flexWrap !== 'nowrap' ? ' ' + c.flexWrap : '');
    }
    if (/grid/.test(d)) {
      var cols = String(c.gridTemplateColumns || 'none');
      var n = cols === 'none' ? 0 : cols.split(/\s+(?![^(]*\))/).filter(Boolean).length;
      return 'grid' + (n ? ' ' + plural(n, 'col') + ' (' + short(cols) + ')' : '');
    }
    return d;
  }

  function overflowOf(c) {
    var x = c.overflowX || c.overflow, y = c.overflowY || c.overflow;
    return { x: x, y: y };
  }

  // tagsFor: what this box starts, each {kind, label, cause}. The
  // containing-block tag needs the descendants and is added by analyze().
  function tagsFor(el, c) {
    var tags = [];
    var pos = c.position;
    if (pos && pos !== 'static') {
      tags.push({ kind: 'positioned', label: 'positioned: ' + pos, cause: 'position: ' + pos });
    }
    var triggers = utils.stackingContextTriggers(c, isFlexOrGridItem(el));
    if (triggers.length) {
      tags.push({
        kind: 'stacking',
        label: 'stacking context',
        cause: triggers.map(function(t) { return t.property + ': ' + short(t.value); }).join(', '),
        triggers: triggers.map(function(t) { return { property: t.property, value: String(t.value) }; })
      });
    }
    var o = overflowOf(c);
    var scrollAxes = [], clipAxes = [];
    if (o.x === 'auto' || o.x === 'scroll') scrollAxes.push('overflow-x: ' + o.x);
    if (o.y === 'auto' || o.y === 'scroll') scrollAxes.push('overflow-y: ' + o.y);
    if (o.x === 'hidden' || o.x === 'clip') clipAxes.push('overflow-x: ' + o.x);
    if (o.y === 'hidden' || o.y === 'clip') clipAxes.push('overflow-y: ' + o.y);
    // Chrome computes overflow-x: auto beside an authored overflow-y: auto
    // (a visible axis next to a scrolling one becomes auto), so equal axes
    // read as the shorthand.
    if (scrollAxes.length === 2 && o.x === o.y) scrollAxes = ['overflow: ' + o.x];
    if (clipAxes.length === 2 && o.x === o.y) clipAxes = ['overflow: ' + o.x];
    if (scrollAxes.length) {
      tags.push({ kind: 'scroll', label: 'scroll container', cause: scrollAxes.join(', '),
        scrolls: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1 });
    } else if (clipAxes.length) {
      tags.push({ kind: 'clip', label: 'clips overflow', cause: clipAxes.join(', ') });
    }
    if (/flex|grid/.test(c.display || '')) {
      var g = /grid/.test(c.display);
      tags.push({ kind: 'layout', label: g ? 'grid' : 'flex', cause: 'display: ' + c.display, brief: layoutBrief(c) });
    }
    return tags;
  }

  // containingBlockOf: the element that is el's containing block and why.
  // fixed: the nearest ancestor with a containingBlockTrap property, else the
  // viewport; absolute: the nearest positioned or trapping ancestor, else the
  // initial containing block; in flow: the nearest block container.
  function containingBlockOf(el, c) {
    var pos = c.position;
    var depth = 0;
    for (var a = el.parentElement; a && depth < MAX_WALK_DEPTH; a = a.parentElement, depth++) {
      if (a === pageDom.html()) break;
      var ac = pageDom.computed(a);
      if (pos === 'fixed' || pos === 'absolute') {
        var trap = utils.containingBlockTrap(ac);
        if (trap) return { el: a, cause: trap.property + ': ' + short(trap.value), trap: pos === 'fixed' || ac.position === 'static', property: trap.property };
        if (pos === 'absolute' && ac.position !== 'static') return { el: a, cause: 'position: ' + ac.position, trap: false, property: 'position' };
      } else if (BLOCKISH.test(ac.display || '')) {
        return { el: a, cause: 'nearest block container (display: ' + ac.display + ')', trap: false, property: 'display' };
      }
    }
    if (pos === 'fixed') return { el: null, viewport: true, cause: 'the viewport', trap: false };
    return { el: null, viewport: true, cause: 'the initial containing block', trap: false };
  }

  // stackingRootOf: the nearest ancestor that creates a stacking context.
  function stackingRootOf(el) {
    var depth = 0;
    for (var a = el.parentElement; a && depth < MAX_WALK_DEPTH; a = a.parentElement, depth++) {
      if (a === pageDom.html()) break;
      var t = utils.stackingContextTriggers(pageDom.computed(a), isFlexOrGridItem(a));
      if (t.length) return { el: a, cause: t.map(function(x) { return x.property + ': ' + short(x.value); }).join(', ') };
    }
    return { el: null, cause: 'the root stacking context' };
  }

  // boxChildren: element children that lay out as boxes (not display:none,
  // not inline text runs, with an area). Agnt's nodes excluded.
  function boxChildren(el) {
    var out = [];
    var kids = pageDom.children(el);
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (NOT_BOXES.test(k.localName || '')) continue;
      var kc = pageDom.computed(k);
      if (kc.display === 'none' || kc.display === 'inline' || kc.display === 'contents') continue;
      if (!hasArea(k.getBoundingClientRect())) continue;
      out.push(k);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Problems: diagnose() + findOverlaps(), keyed by the elements they name.
  // ---------------------------------------------------------------------------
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

  function resolve(sel) {
    if (!sel) return null;
    try { return pageDom.query(sel); } catch (e) { return null; }
  }

  var PROBLEM_LABEL = {
    'overlap': 'overlap',
    'containing-block-trap': 'containing-block trap',
    'ineffective-zindex': 'ineffective z-index',
    'click-interception': 'click interception',
    'clipped-descendant': 'clipped descendant',
    'content-spill': 'content spill'
  };

  // ---------------------------------------------------------------------------
  // analyze
  // ---------------------------------------------------------------------------
  var last = { els: [], byId: {}, result: null };

  function analyze(opts) {
    opts = opts || {};
    var t0 = Date.now();
    var body = pageDom.body();
    if (!body) return { error: 'the page has no <body> yet' };
    var layout = window.__devtool_layout;
    var budget = (layout && layout.limits && layout.limits.maxElements) || 4000;
    var maxNodes = Math.min(opts.maxNodes || MAX_NODES, MAX_NODES);

    var problems = collectProblems();
    // element -> [{index, role}] for every problem that names it.
    var problemEls = typeof Map === 'function' ? new Map() : null;
    var resolved = problems.list.map(function(f, i) {
      var subject = resolve(f.selector), cause = resolve(f.cause);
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
        label: labelOf(el),
        selector: pageDom.selectorFor(el),
        tag: el.localName,
        rect: rectOf(el),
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
      if (depth > MAX_WALK_DEPTH) { walkCapped = true; return; }
      scanned++;
      if (NOT_BOXES.test(el.localName || '')) return;
      var c = pageDom.computed(el);
      if (c.display === 'none') return;
      var kids = pageDom.children(el);
      if (c.display === 'contents') {
        for (var i0 = 0; i0 < kids.length; i0++) visit(kids[i0], parent, wrappers, stackRoot, depth + 1);
        return;
      }
      var isRoot = el === body;
      var tags = tagsFor(el, c);
      var pos = c.position;
      if (pos === 'fixed' || pos === 'absolute') {
        var cb = containingBlockOf(el, c);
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
      if (!keep && hasArea(r)) {
        if (SECTIONING.test(el.localName || '')) keep = true;
        else if (BLOCKISH.test(c.display || '') && boxChildren(el).length >= 2) keep = true;
      }
      // A box nobody can see (no area, not positioned, no problem) is not kept.
      if (keep && !isRoot && !hasArea(r) && !hasProblem && pos === 'static') keep = false;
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
      node.tags.sort(function(a, b) { return TAG_ORDER.indexOf(a.kind) - TAG_ORDER.indexOf(b.kind); });
      node.tags.forEach(function(t) {
        if (t.kind === 'positioned') counts.positioned++;
        else if (t.kind === 'containing-block') counts.containingBlocks++;
        else if (t.kind === 'stacking') counts.stackingContexts++;
        else if (t.kind === 'scroll') counts.scrollContainers++;
        else if (t.kind === 'clip') counts.clipContainers++;
        else if (t.kind === 'layout') counts[t.label]++;
      });
      node.kind = primaryKind(node);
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
    result.summary = summaryLine(result);
    last = { els: els, byId: {}, result: result };
    els.forEach(function(el, i) { last.byId['n' + i] = el; });
    if (overlay.showing) drawAll();
    return result;
  }

  var TAG_ORDER = ['positioned', 'containing-block', 'stacking', 'scroll', 'clip', 'layout'];
  var KIND_ORDER = ['problem', 'containing-block', 'stacking', 'positioned', 'scroll', 'clip', 'layout'];
  function primaryKind(node) {
    if (node.problems.some(function(p) { return p.role === 'subject'; })) return 'problem';
    for (var i = 1; i < KIND_ORDER.length; i++) {
      for (var j = 0; j < node.tags.length; j++) if (node.tags[j].kind === KIND_ORDER[i]) return KIND_ORDER[i] === 'clip' ? 'scroll' : KIND_ORDER[i];
    }
    return 'box';
  }

  function summaryLine(r) {
    var c = r.counts;
    var bits = [plural(c.boxes, 'box', 'boxes')];
    if (c.positioned) bits.push(c.positioned + ' positioned');
    if (c.containingBlocks) bits.push(plural(c.containingBlocks, 'containing block'));
    if (c.stackingContexts) bits.push(plural(c.stackingContexts, 'stacking context'));
    if (c.scrollContainers) bits.push(plural(c.scrollContainers, 'scroll container'));
    bits.push(c.problems ? plural(c.problems, 'problem') : 'no problems');
    return bits.join(' · ');
  }

  // ---------------------------------------------------------------------------
  // Text for the AI
  // ---------------------------------------------------------------------------
  function tagText(t) {
    if (t.kind === 'layout') return t.brief || t.label;
    if (t.kind === 'positioned') return t.label.replace('positioned: ', '');
    return t.label + ' (' + t.cause + ')';
  }

  function nodeLine(n) {
    var bits = [n.label];
    if (n.rect) bits.push(n.rect.width + '×' + n.rect.height);
    var tags = n.tags.map(tagText);
    var line = bits.join(' ');
    if (tags.length) line += ' [' + tags.join('; ') + ']';
    var subj = n.problems.filter(function(p) { return p.role === 'subject'; }).map(function(p) { return p.label; });
    if (subj.length) line += ' !' + subj.join(', !');
    if (n.wrappers) line += ' (via ' + plural(n.wrappers, 'wrapper') + ')';
    return line;
  }

  function findNode(root, id) {
    if (!root) return null;
    var stack = [root];
    while (stack.length) {
      var n = stack.pop();
      if (n.id === id) return n;
      for (var i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
    }
    return null;
  }

  function nodeDetail(r, n) {
    var lines = ['Selected: `' + n.selector + '` (' + n.label + ', ' + n.rect.width + '×' + n.rect.height + ' at ' + n.rect.x + ',' + n.rect.y + ')'];
    n.tags.forEach(function(t) { lines.push('  - ' + t.label + (t.kind === 'layout' ? ' (' + (t.brief || t.cause) + ')' : ' (because ' + t.cause + ')')); });
    lines.push('  - stacking root: `' + n.stackingRootSelector + '`');
    n.problems.forEach(function(p) {
      var f = r.problems[p.index];
      if (!f) return;
      lines.push('  - ' + (p.role === 'cause' ? 'causes ' : '') + f.label + ': ' + f.detail);
      if (p.role === 'subject' && f.fix) lines.push('    Fix: ' + f.fix);
    });
    return lines.join('\n');
  }

  // format: the structure as compact text. selectedId adds that entry's
  // full detail at the end.
  function format(r, selectedId) {
    r = r || last.result;
    if (!r) return 'Page structure: not analysed yet.';
    if (r.error) return 'Page structure: ' + r.error;
    var lines = [];
    lines.push('Page structure of ' + (r.url || 'the page') + ' (viewport ' + r.viewport.width + '×' + r.viewport.height + ')');
    lines.push(r.summary + '; ' + r.scanned + ' of ' + r.elements + ' elements scanned' +
      (r.wrappersFolded ? ', ' + plural(r.wrappersFolded, 'trivial wrapper') + ' folded' : '') +
      (r.capped ? '; CAPPED (' + (r.walkCapped ? 'scan budget ' + r.limits.maxElements + ' elements' : '') +
        (r.walkCapped && r.nodesCapped ? ', ' : '') + (r.nodesCapped ? 'outline limit ' + r.limits.maxNodes + ' boxes' : '') + ')' : ''));
    if (r.problems.length) {
      lines.push('Problems:');
      r.problems.forEach(function(p, i) {
        var who = p.check === 'overlap' ? '' : ' on `' + p.selector + '`' +
          (p.cause ? ' (cause `' + p.cause + '`' + (p.cause_property ? ', ' + p.cause_property : '') + ')' : '');
        lines.push((i + 1) + '. [' + p.severity + '] ' + p.label + who + ': ' + p.detail);
      });
    }
    lines.push('Outline (indent = nesting; [what each box starts (cause)]; !problem):');
    var count = 0, omitted = 0;
    (function walk(n, depth) {
      if (!n) return;
      if (count >= TEXT_MAX_TREE_LINES) { omitted++; }
      else { lines.push(new Array(depth + 1).join('  ') + nodeLine(n)); count++; }
      n.children.forEach(function(ch) { walk(ch, depth + 1); });
    })(r.root, 0);
    if (omitted) lines.push('… ' + plural(omitted, 'more box', 'more boxes') + ' (call __devtool.pageStructure() for all)');
    if (selectedId) {
      var n = findNode(r.root, selectedId);
      if (n) lines.push(nodeDetail(r, n));
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // elementContext: where one element sits
  // ---------------------------------------------------------------------------
  function resolveEl(target) {
    if (!target) return null;
    if (typeof target === 'string') return resolve(target);
    return target.nodeType === 1 ? target : null;
  }

  function sizeOf(r) { return Math.round(r.width) + '×' + Math.round(r.height); }

  function elementContext(target) {
    var el = resolveEl(target);
    if (!el) return { error: 'element not found' + (typeof target === 'string' ? ': ' + target : '') };
    var c = pageDom.computed(el);
    var body = pageDom.body();
    var cb = containingBlockOf(el, c);
    var sr = stackingRootOf(el);
    var ancestors = [];
    var skipped = 0, more = 0;
    var depth = 0;
    for (var a = el.parentElement; a && a !== pageDom.html() && depth < MAX_WALK_DEPTH; a = a.parentElement, depth++) {
      var ac = pageDom.computed(a);
      var tags = tagsFor(a, ac);
      var isCb = cb.el === a, isSr = sr.el === a;
      var keep = a === body || tags.length > 0 || isCb || isSr || SECTIONING.test(a.localName || '') ||
        (BLOCKISH.test(ac.display || '') && boxChildren(a).length >= 2);
      if (!keep) { skipped++; continue; }
      if (ancestors.length >= MAX_ANCESTORS && a !== body) { more++; skipped = 0; continue; }
      var ar = a.getBoundingClientRect();
      var entry = {
        label: labelOf(a),
        selector: pageDom.selectorFor(a),
        tag: a.localName,
        id: a.id || null,
        classes: Array.prototype.slice.call(a.classList || []).filter(function(x) { return x.indexOf('__devtool') !== 0; }).slice(0, 6),
        display: layoutBrief(ac),
        position: ac.position,
        size: { width: Math.round(ar.width), height: Math.round(ar.height) },
        tags: tags,
        wrappers: skipped
      };
      if (isCb) entry.containingBlock = { cause: cb.cause, trap: !!cb.trap };
      if (isSr) entry.stackingContext = { cause: sr.cause };
      ancestors.push(entry);
      skipped = 0;
      if (a === body) break;
    }

    var kids = pageDom.children(el);
    var er = el.getBoundingClientRect();
    var items = [];
    var boxes = [];
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      if (NOT_BOXES.test(k.localName || '')) continue;
      var kc = pageDom.computed(k);
      if (kc.display === 'none') continue;
      boxes.push({ el: k, c: kc, r: k.getBoundingClientRect() });
    }
    var oX = c.overflowX || c.overflow, oY = c.overflowY || c.overflow;
    boxes.forEach(function(b, idx) {
      var r = b.r;
      var over = [];
      if (hasArea(r) && hasArea(er)) {
        if (r.right > er.right + 1) over.push('right');
        if (r.left < er.left - 1) over.push('left');
        if (r.bottom > er.bottom + 1) over.push('bottom');
        if (r.top < er.top - 1) over.push('top');
      }
      var overlaps = null;
      if (hasArea(r) && b.c.position !== 'absolute' && b.c.position !== 'fixed') {
        for (var j = 0; j < boxes.length && !overlaps; j++) {
          if (j === idx) continue;
          var s = boxes[j].r;
          if (!hasArea(s) || boxes[j].c.position === 'absolute' || boxes[j].c.position === 'fixed') continue;
          var w = Math.min(r.right, s.right) - Math.max(r.left, s.left);
          var h = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
          if (w > 2 && h > 2) overlaps = pageDom.selectorFor(boxes[j].el);
        }
      }
      if (items.length >= MAX_CHILDREN && !over.length && !overlaps) return;
      if (items.length >= MAX_CHILDREN * 2) return;
      var item = {
        label: labelOf(b.el),
        selector: pageDom.selectorFor(b.el),
        tag: b.el.localName,
        text: short((b.el.textContent || '').trim()).slice(0, 30),
        size: { width: Math.round(r.width), height: Math.round(r.height) },
        display: b.c.display,
        position: b.c.position
      };
      if (over.length) {
        item.overflows = over;
        item.clipped = (over.indexOf('left') !== -1 || over.indexOf('right') !== -1) ? (oX === 'hidden' || oX === 'clip') : (oY === 'hidden' || oY === 'clip');
      }
      if (overlaps) item.overlaps = overlaps;
      items.push(item);
    });

    return {
      selector: pageDom.selectorFor(el),
      label: labelOf(el),
      tag: el.localName,
      display: layoutBrief(c),
      position: c.position,
      size: { width: Math.round(er.width), height: Math.round(er.height) },
      tags: tagsFor(el, c),
      containingBlock: { selector: cb.el ? pageDom.selectorFor(cb.el) : (cb.viewport ? 'viewport' : null), label: cb.el ? labelOf(cb.el) : cb.cause, cause: cb.cause, trap: !!cb.trap },
      stackingContext: { selector: sr.el ? pageDom.selectorFor(sr.el) : ':root', label: sr.el ? labelOf(sr.el) : ':root', cause: sr.cause },
      ancestors: ancestors,
      ancestorsOmitted: more,
      children: { count: boxes.length, items: items, more: Math.max(0, boxes.length - items.length) }
    };
  }

  // shortCause: the property that makes a containing block, for the
  // breadcrumb: "transform: matrix(…)" → "transform", and "nearest block
  // container (display: block)" → "nearest block container". Cut at the first
  // " (" or ":", whichever comes first, so no parenthesis is left open.
  function shortCause(cause) {
    var s = String(cause || '');
    var cut = s.length;
    var p = s.indexOf(' ('), c = s.indexOf(':');
    if (p >= 0) cut = Math.min(cut, p);
    if (c >= 0) cut = Math.min(cut, c);
    return s.slice(0, cut).trim() || s;
  }

  // breadcrumb: body › main.layout(grid) › section.trap(transform → containing block) › div.card
  function breadcrumb(ctx) {
    if (!ctx || ctx.error || !ctx.ancestors) return '';
    var parts = ctx.ancestors.slice().reverse().map(function(a) {
      var notes = [];
      if (a.containingBlock) notes.push(shortCause(a.containingBlock.cause) + ' → containing block');
      if (a.stackingContext && !a.containingBlock) notes.push('stacking context');
      if (!notes.length) {
        var lay = a.tags.filter(function(t) { return t.kind === 'layout'; })[0];
        if (lay) notes.push(lay.label);
        else if (a.position && a.position !== 'static') notes.push(a.position);
      }
      return a.label + (notes.length ? '(' + notes.join(', ') + ')' : '');
    });
    if (ctx.ancestorsOmitted) parts.splice(1, 0, '…');
    parts.push(ctx.label);
    return parts.join(' › ');
  }

  // formatElementContext: the indented lines under an element in the message.
  // Bounded: at most MAX_ANCESTORS ancestors and MAX_CHILDREN(+flagged)
  // children, each one short line.
  function formatElementContext(ctx, indent) {
    if (!ctx || ctx.error) return '';
    var pad = indent == null ? '  ' : indent;
    var lines = [];
    var self = ctx.display + (ctx.position !== 'static' ? ', position: ' + ctx.position : '') + ', ' + ctx.size.width + '×' + ctx.size.height;
    lines.push(pad + 'is: ' + self);
    var cb = ctx.containingBlock;
    if (cb) {
      lines.push(pad + 'containing block: ' + (cb.selector && cb.selector !== 'viewport' ? cb.label + ' `' + cb.selector + '` (' + cb.cause + ')' : cb.cause) +
        (cb.trap ? ' — a trap: ' + (ctx.position === 'fixed' ? 'not the viewport' : 'not its positioned ancestor') : ''));
    }
    var sc = ctx.stackingContext;
    if (sc) lines.push(pad + 'stacking context: ' + (sc.selector === ':root' ? 'the root' : sc.label + ' `' + sc.selector + '` (' + sc.cause + ')'));
    lines.push(pad + 'ancestors (nearest first):');
    ctx.ancestors.forEach(function(a) {
      var bits = [a.label, a.size.width + '×' + a.size.height, a.display];
      if (a.position !== 'static') bits.push(a.position);
      var notes = [];
      if (a.containingBlock) notes.push('CONTAINING BLOCK of this element (' + a.containingBlock.cause + ')');
      if (a.stackingContext) notes.push('NEAREST STACKING CONTEXT (' + a.stackingContext.cause + ')');
      a.tags.forEach(function(t) {
        if (t.kind === 'layout' || t.kind === 'positioned') return;
        if (t.kind === 'stacking' && a.stackingContext) return;
        notes.push(t.label + ' (' + t.cause + ')');
      });
      lines.push(pad + '  ' + bits.join(' ') + (notes.length ? ' — ' + notes.join('; ') : '') + (a.wrappers ? ' (+' + a.wrappers + ' wrapper' + (a.wrappers === 1 ? '' : 's') + ' below)' : ''));
    });
    if (ctx.ancestorsOmitted) lines.push(pad + '  … ' + ctx.ancestorsOmitted + ' more above');
    var ch = ctx.children;
    if (ch) {
      lines.push(pad + 'children: ' + ch.count + (ch.count ? ':' : ''));
      ch.items.forEach(function(it) {
        var bits = [it.label, it.size.width + '×' + it.size.height, it.display];
        if (it.position !== 'static') bits.push(it.position);
        var line = pad + '  ' + bits.join(' ') + (it.text ? ' "' + it.text + '"' : '');
        if (it.overflows) line += ' ⚠ overflows ' + it.overflows.join('/') + (it.clipped ? ' (clipped)' : '');
        if (it.overlaps) line += ' ⚠ overlaps `' + it.overlaps + '`';
        lines.push(line);
      });
      if (ch.more) lines.push(pad + '  +' + ch.more + ' more');
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------------------
  // Drawing on the page (agnt's own mount, never the page's DOM)
  // ---------------------------------------------------------------------------
  var overlay = { root: null, showing: false, hoverId: null, selectedId: null, raf: 0, listening: false, placed: [] };

  function mount() {
    if (overlay.root && overlay.root.isConnected) return overlay.root;
    var host = pageDom.agntRoot();
    var doc = (host && host.ownerDocument) || document;
    var root = doc.createElement('div');
    root.id = '__devtool-structure-overlay';
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;contain:layout style;z-index:' +
      ((window.__devtoolTokens && window.__devtoolTokens.z && window.__devtoolTokens.z.highlight) || 2147483640);
    (host || doc.body).appendChild(root);
    overlay.root = root;
    return root;
  }

  function zoomOf(el) {
    var z = el && el.currentCSSZoom;
    return typeof z === 'number' && z > 0 ? z : 1;
  }

  // Labels sit above their box. With no room above (the box touches the top
  // of the viewport) or another label already there, a label moves inside
  // the top of its box, then below it, then inside the bottom, and slides
  // right past a label it would cover. placeLabel works in the overlay's own
  // pixels; placed holds the labels drawn so far in this pass.
  var LABEL_H = 20;
  function hits(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  function placeLabel(box, w, h, placed, vw, vh) {
    var roomInside = box.height >= h + 4;
    var ys = [box.top - h];
    if (roomInside) ys.push(box.top);
    ys.push(box.bottom);
    if (roomInside) ys.push(box.bottom - h);
    var x0 = Math.max(0, Math.min(box.left - 2, vw - w));
    var fallback = null;
    for (var i = 0; i < ys.length; i++) {
      var y = ys[i];
      if (y < 0 || y + h > vh) continue;
      if (!fallback) fallback = { x: x0, y: y };
      var cand = { x: x0, y: y, w: w, h: h };
      for (var tries = 0; tries < 8; tries++) {
        var block = null;
        for (var j = 0; j < placed.length; j++) if (hits(cand, placed[j])) { block = placed[j]; break; }
        if (!block) return { x: cand.x, y: y };
        cand.x = block.x + block.w + 4;
        if (cand.x + w > vw || cand.x > box.left + box.width - 24) break;
      }
    }
    // Nowhere free (or the box is off screen): the first spot in view, else
    // just above the box.
    return fallback || { x: x0, y: box.top - h >= 0 ? box.top - h : box.top };
  }

  function drawBox(root, el, color, opts) {
    var r = el.getBoundingClientRect();
    if (!hasArea(r)) return null;
    var z = zoomOf(root);
    var d = root.ownerDocument.createElement('div');
    d.className = '__devtool-structure-box';
    var st = d.style;
    st.position = 'absolute';
    st.boxSizing = 'border-box';
    st.left = r.left / z + 'px';
    st.top = r.top / z + 'px';
    st.width = r.width / z + 'px';
    st.height = r.height / z + 'px';
    st.border = (opts.width || 2) + 'px ' + (opts.dashed ? 'dashed ' : 'solid ') + color;
    st.borderRadius = '2px';
    if (opts.fill) st.background = 'color-mix(in srgb, ' + color + ' ' + opts.fill + '%, transparent)';
    root.appendChild(d);
    if (opts.label) {
      var tag = root.ownerDocument.createElement('span');
      tag.className = '__devtool-structure-label';
      tag.textContent = opts.label;
      var ts = tag.style;
      ts.position = 'absolute';
      ts.boxSizing = 'border-box';
      ts.left = '0px';
      ts.top = '0px';
      ts.height = LABEL_H + 'px';
      ts.whiteSpace = 'nowrap';
      ts.font = '600 12px/18px ui-sans-serif, system-ui, sans-serif';
      ts.padding = '1px 6px';
      ts.borderRadius = '4px';
      ts.background = color;
      ts.color = '#fff';
      ts.maxWidth = '420px';
      ts.overflow = 'hidden';
      ts.textOverflow = 'ellipsis';
      ts.boxShadow = '0 1px 3px rgba(0,0,0,0.3)';
      d.appendChild(tag);
      var w = tag.getBoundingClientRect().width / z;
      if (!(w > 0)) w = Math.min(420, opts.label.length * 7 + 12);
      var win = pageDom.win();
      var box = { left: r.left / z, top: r.top / z, width: r.width / z, height: r.height / z, bottom: r.bottom / z };
      var vw = root.clientWidth || win.innerWidth / z;
      var vh = root.clientHeight || win.innerHeight / z;
      var placed = overlay.placed || (overlay.placed = []);
      var at = placeLabel(box, w, LABEL_H, placed, vw, vh);
      placed.push({ x: at.x, y: at.y, w: w, h: LABEL_H });
      // The label is positioned inside the box's border, so offset by it.
      var bw = opts.width || 2;
      ts.left = (at.x - box.left - bw) + 'px';
      ts.top = (at.y - box.top - bw) + 'px';
    }
    return d;
  }

  function nodeFor(id) { return last.result ? findNode(last.result.root, id) : null; }

  function shortTag(n) {
    var k = n.kind;
    var t = null;
    for (var i = 0; i < n.tags.length; i++) if (n.tags[i].kind === k || (k === 'scroll' && n.tags[i].kind === 'clip')) { t = n.tags[i]; break; }
    if (k === 'problem') {
      var p = n.problems.filter(function(x) { return x.role === 'subject'; })[0];
      return n.label + ' · ' + (p ? p.label : 'problem');
    }
    if (!t) return n.label;
    if (k === 'containing-block') return n.label + ' · containing block (' + t.cause + ')';
    if (k === 'stacking') return n.label + ' · stacking (' + t.cause + ')';
    if (k === 'positioned') return n.label + ' · ' + t.cause;
    return n.label + ' · ' + (t.brief || t.label);
  }

  function drawAll() {
    var root = mount();
    root.textContent = '';
    overlay.placed = [];
    var focusId = overlay.hoverId || overlay.selectedId;
    var focus = focusId ? focusBoxes(focusId) : [];
    if (overlay.showing && last.result) {
      last.els.forEach(function(el, i) {
        var n = nodeFor('n' + i);
        if (!n || n.kind === 'box' || n.kind === 'layout' && n.tags.length === 1 || el === pageDom.body()) return;
        if (!el.isConnected) return;
        // The focus draws this box with its own label: one box, one label.
        for (var f = 0; f < focus.length; f++) if (focus[f].el === el) return;
        drawBox(root, el, KIND_COLOR[n.kind] || KIND_COLOR.layout, { width: 2, fill: n.kind === 'problem' ? 10 : 4, label: shortTag(n) });
      });
    }
    focus.forEach(function(b) { drawBox(root, b.el, b.color, b.opts); });
  }

  // focusBoxes: what one entry's outline draws: its stacking root, and (for an
  // absolute/fixed box) its containing block, whatever its problems name, and
  // the entry itself last, on top.
  function focusBoxes(id) {
    var el = last.byId[id], n = nodeFor(id);
    if (!el || !n || !el.isConnected) return [];
    var out = [];
    var add = function(e, color, opts) {
      if (!e || e === el) return;
      for (var i = 0; i < out.length; i++) if (out[i].el === e) return;
      out.push({ el: e, color: color, opts: opts });
    };
    var c = pageDom.computed(el);
    if (n.stackingRoot && last.byId[n.stackingRoot] && n.stackingRoot !== id) {
      add(last.byId[n.stackingRoot], KIND_COLOR.stacking, { dashed: true, width: 2, label: 'stacking root · ' + nodeFor(n.stackingRoot).label });
    }
    if (c.position === 'absolute' || c.position === 'fixed') {
      var cb = containingBlockOf(el, c);
      if (cb.el) add(cb.el, KIND_COLOR['containing-block'], { dashed: true, width: 2, label: 'containing block · ' + labelOf(cb.el) + ' (' + cb.cause + ')' });
    }
    n.problems.forEach(function(p) {
      var f = last.result.problems[p.index];
      if (!f) return;
      var otherId = p.role === 'subject' ? f.causeNode : f.node;
      var other = otherId ? last.byId[otherId] : resolve(p.role === 'subject' ? f.cause : f.selector);
      if (other) add(other, KIND_COLOR.problem, { dashed: true, width: 2, fill: 6, label: (p.role === 'subject' ? 'cause · ' : f.label + ' · ') + labelOf(other) });
    });
    out.push({ el: el, color: KIND_COLOR[n.kind] || KIND_COLOR.positioned, opts: { width: 3, fill: 12, label: shortTag(n) } });
    return out;
  }

  function schedule() {
    if (overlay.raf) return;
    var w = pageDom.win();
    var raf = w.requestAnimationFrame || function(fn) { return setTimeout(fn, 16); };
    overlay.raf = raf.call(w, function() { overlay.raf = 0; drawAll(); });
  }

  function listen(on) {
    var w = pageDom.win();
    if (on === overlay.listening) return;
    overlay.listening = on;
    var fn = on ? 'addEventListener' : 'removeEventListener';
    w[fn]('scroll', schedule, true);
    w[fn]('resize', schedule);
  }

  function refreshListening() {
    var active = overlay.showing || !!overlay.hoverId || !!overlay.selectedId;
    listen(active);
    if (!active && overlay.root) overlay.root.textContent = '';
  }

  // highlight(id): outline that entry (and its context roots). null clears.
  function highlight(id) {
    overlay.hoverId = id || null;
    refreshListening();
    drawAll();
    return !!(id && last.byId[id]);
  }

  // select(id): pin an entry, scroll it into view when it is off screen.
  function select(id, opts) {
    overlay.selectedId = id || null;
    var el = id ? last.byId[id] : null;
    if (el && !(opts && opts.noScroll)) {
      var r = el.getBoundingClientRect(), w = pageDom.win();
      if (r.bottom < 0 || r.top > w.innerHeight) {
        try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* best effort */ }
      }
    }
    refreshListening();
    drawAll();
    return !!el;
  }

  // show(on): draw every context box, colour-coded by kind (see KINDS).
  function show(on) {
    overlay.showing = !!on;
    refreshListening();
    drawAll();
    return overlay.showing;
  }

  function clear() {
    overlay.showing = false;
    overlay.hoverId = null;
    overlay.selectedId = null;
    listen(false);
    if (overlay.root && overlay.root.parentNode) overlay.root.parentNode.removeChild(overlay.root);
    overlay.root = null;
  }

  window.__devtool_page_structure = {
    analyze: analyze,
    format: format,
    elementContext: elementContext,
    formatElementContext: formatElementContext,
    breadcrumb: breadcrumb,
    highlight: highlight,
    select: select,
    show: show,
    isShowing: function() { return overlay.showing; },
    clear: clear,
    last: function() { return last.result; },
    kinds: KINDS.map(function(k) { return { kind: k.kind, label: k.label, color: k.color }; })
  };
})();
