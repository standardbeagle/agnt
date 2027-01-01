// Small facts about an element: its visibility, its text, its layers.
window.__devtool_part('design-lib/element-facts', ['design-lib/limits'], function(limits) {
  'use strict';

  // bump counts one element using a value. An element counts once per
  // value however many of its properties use it (four sides of 16px padding
  // is one use), so counts are elements, not declarations.
  function bump(map, key, el, prop) {
    if (!key) return;
    var t = map[key];
    if (!t) { t = map[key] = { n: 0, ex: [], last: null, props: {} }; }
    if (prop) t.props[prop] = true; // which CSS property used the value
    if (el && t.last === el) return;
    t.last = el;
    t.n++;
    if (t.ex.length < limits.MAX_EXAMPLES && el) t.ex.push(el);
  }

  // --- visibility -----------------------------------------------------------

  function inClosedDetails(el) {
    var cur = el;
    while (cur && cur.parentElement) {
      var parent = cur.parentElement;
      if (parent.localName === 'details' && !parent.open) {
        var firstSummary = null;
        for (var c = parent.firstElementChild; c; c = c.nextElementSibling) {
          if (c.localName === 'summary') { firstSummary = c; break; }
        }
        if (cur !== firstSummary) return true;
      }
      cur = parent;
    }
    return false;
  }

  function visible(el, cs, opts) {
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    if (inClosedDetails(el)) return false;
    if (opts.ignoreLayout) return true;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function hasDirectText(el) {
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3 && /\S/.test(c.nodeValue)) return true;
    }
    return false;
  }

  // --- components -----------------------------------------------------------

  function fnv(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  return {
    bump: bump,
    visible: visible,
    hasDirectText: hasDirectText,
    fnv: fnv
  };
});
