// The structure as text for the agent, and one element's place in it.
window.__devtool_part('page-structure/text', [
  'page-structure/shared', 'page-structure/kinds', 'page-structure/box-facts'
], function(
  shared, kinds, boxFacts
) {
  'use strict';

  var pageDom = window.__devtool_page;

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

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
    r = r || shared.last.result;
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
      if (count >= kinds.TEXT_MAX_TREE_LINES) { omitted++; }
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
    if (typeof target === 'string') return boxFacts.resolve(target);
    return target.nodeType === 1 ? target : null;
  }

  function elementContext(target) {
    var el = resolveEl(target);
    if (!el) return { error: 'element not found' + (typeof target === 'string' ? ': ' + target : '') };
    var c = pageDom.computed(el);
    var body = pageDom.body();
    var cb = boxFacts.containingBlockOf(el, c);
    var sr = boxFacts.stackingRootOf(el);
    var ancestors = [];
    var skipped = 0, more = 0;
    var depth = 0;
    for (var a = el.parentElement; a && a !== pageDom.html() && depth < kinds.MAX_WALK_DEPTH; a = a.parentElement, depth++) {
      var ac = pageDom.computed(a);
      var tags = boxFacts.tagsFor(a, ac);
      var isCb = cb.el === a, isSr = sr.el === a;
      var keep = a === body || tags.length > 0 || isCb || isSr || kinds.SECTIONING.test(a.localName || '') ||
        (kinds.BLOCKISH.test(ac.display || '') && boxFacts.boxChildren(a).length >= 2);
      if (!keep) { skipped++; continue; }
      if (ancestors.length >= kinds.MAX_ANCESTORS && a !== body) { more++; skipped = 0; continue; }
      var ar = a.getBoundingClientRect();
      var entry = {
        label: boxFacts.labelOf(a),
        selector: pageDom.selectorFor(a),
        tag: a.localName,
        id: a.id || null,
        classes: Array.prototype.slice.call(a.classList || []).filter(function(x) { return x.indexOf('__devtool') !== 0; }).slice(0, 6),
        display: boxFacts.layoutBrief(ac),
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
      if (kinds.NOT_BOXES.test(k.localName || '')) continue;
      var kc = pageDom.computed(k);
      if (kc.display === 'none') continue;
      boxes.push({ el: k, c: kc, r: k.getBoundingClientRect() });
    }
    var oX = c.overflowX || c.overflow, oY = c.overflowY || c.overflow;
    boxes.forEach(function(b, idx) {
      var r = b.r;
      var over = [];
      if (boxFacts.hasArea(r) && boxFacts.hasArea(er)) {
        if (r.right > er.right + 1) over.push('right');
        if (r.left < er.left - 1) over.push('left');
        if (r.bottom > er.bottom + 1) over.push('bottom');
        if (r.top < er.top - 1) over.push('top');
      }
      var overlaps = null;
      if (boxFacts.hasArea(r) && b.c.position !== 'absolute' && b.c.position !== 'fixed') {
        for (var j = 0; j < boxes.length && !overlaps; j++) {
          if (j === idx) continue;
          var s = boxes[j].r;
          if (!boxFacts.hasArea(s) || boxes[j].c.position === 'absolute' || boxes[j].c.position === 'fixed') continue;
          var w = Math.min(r.right, s.right) - Math.max(r.left, s.left);
          var h = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
          if (w > 2 && h > 2) overlaps = pageDom.selectorFor(boxes[j].el);
        }
      }
      if (items.length >= kinds.MAX_CHILDREN && !over.length && !overlaps) return;
      if (items.length >= kinds.MAX_CHILDREN * 2) return;
      var item = {
        label: boxFacts.labelOf(b.el),
        selector: pageDom.selectorFor(b.el),
        tag: b.el.localName,
        text: boxFacts.short((b.el.textContent || '').trim()).slice(0, 30),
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
      label: boxFacts.labelOf(el),
      tag: el.localName,
      display: boxFacts.layoutBrief(c),
      position: c.position,
      size: { width: Math.round(er.width), height: Math.round(er.height) },
      tags: boxFacts.tagsFor(el, c),
      containingBlock: { selector: cb.el ? pageDom.selectorFor(cb.el) : (cb.viewport ? 'viewport' : null), label: cb.el ? boxFacts.labelOf(cb.el) : cb.cause, cause: cb.cause, trap: !!cb.trap },
      stackingContext: { selector: sr.el ? pageDom.selectorFor(sr.el) : ':root', label: sr.el ? boxFacts.labelOf(sr.el) : ':root', cause: sr.cause },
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

  return {
    plural: plural,
    TAG_ORDER: TAG_ORDER,
    primaryKind: primaryKind,
    summaryLine: summaryLine,
    findNode: findNode,
    format: format,
    elementContext: elementContext,
    breadcrumb: breadcrumb,
    formatElementContext: formatElementContext
  };
});
