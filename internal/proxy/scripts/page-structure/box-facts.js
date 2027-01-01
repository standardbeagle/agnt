// What one element is as a box: its tags, its containing block, its children.
window.__devtool_part('page-structure/box-facts', [
  'page-structure/kinds', 'page-structure/text'
], function(
  kinds, text
) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  function short(v) {
    var s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    return s.length > kinds.VALUE_MAX ? s.slice(0, kinds.VALUE_MAX - 1) + '…' : s;
  }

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
      return 'grid' + (n ? ' ' + text.plural(n, 'col') + ' (' + short(cols) + ')' : '');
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
    for (var a = el.parentElement; a && depth < kinds.MAX_WALK_DEPTH; a = a.parentElement, depth++) {
      if (a === pageDom.html()) break;
      var ac = pageDom.computed(a);
      if (pos === 'fixed' || pos === 'absolute') {
        var trap = utils.containingBlockTrap(ac);
        if (trap) return { el: a, cause: trap.property + ': ' + short(trap.value), trap: pos === 'fixed' || ac.position === 'static', property: trap.property };
        if (pos === 'absolute' && ac.position !== 'static') return { el: a, cause: 'position: ' + ac.position, trap: false, property: 'position' };
      } else if (kinds.BLOCKISH.test(ac.display || '')) {
        return { el: a, cause: 'nearest block container (display: ' + ac.display + ')', trap: false, property: 'display' };
      }
    }
    if (pos === 'fixed') return { el: null, viewport: true, cause: 'the viewport', trap: false };
    return { el: null, viewport: true, cause: 'the initial containing block', trap: false };
  }

  // stackingRootOf: the nearest ancestor that creates a stacking context.
  function stackingRootOf(el) {
    var depth = 0;
    for (var a = el.parentElement; a && depth < kinds.MAX_WALK_DEPTH; a = a.parentElement, depth++) {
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
      if (kinds.NOT_BOXES.test(k.localName || '')) continue;
      var kc = pageDom.computed(k);
      if (kc.display === 'none' || kc.display === 'inline' || kc.display === 'contents') continue;
      if (!hasArea(k.getBoundingClientRect())) continue;
      out.push(k);
    }
    return out;
  }

  function resolve(sel) {
    if (!sel) return null;
    try { return pageDom.query(sel); } catch (e) { return null; }
  }

  return {
    short: short,
    labelOf: labelOf,
    rectOf: rectOf,
    hasArea: hasArea,
    layoutBrief: layoutBrief,
    tagsFor: tagsFor,
    containingBlockOf: containingBlockOf,
    stackingRootOf: stackingRootOf,
    boxChildren: boxChildren,
    resolve: resolve
  };
});
