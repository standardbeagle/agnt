// What on the page a shape is about: its targets, containers and labels.
window.__devtool_part('sketch/page-targets', [
  'sketch/drawing-state', 'sketch/tool-set', 'sketch/sketch-elements', 'sketch/snapping',
  'sketch/text-editing'
], function(
  drawingState, toolSet, sketchElements, snapping, textEditing
) {
  'use strict';

  
  // isOwnNode: part of agnt's own UI (the sketch overlay, the shadow mount, or
  // any __devtool-* element), never a page target.
  function isOwnNode(n) {
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : null;
    var host = mount && mount.host;
    for (var cur = n; cur; cur = cur.parentNode || cur.host) {
      if (cur === drawingState.sketchState.container || (host && cur === host)) return true;
      if (cur.id && typeof cur.id === 'string' && cur.id.indexOf('__devtool') === 0) return true;
    }
    return false;
  }

  function pageElementsAt(x, y) {
    if (typeof document.elementsFromPoint !== 'function') return [];
    var list = [];
    try { list = document.elementsFromPoint(x, y) || []; } catch (e) { return []; }
    return list.filter(function(n) { return n && n.nodeType === 1 && !isOwnNode(n); });
  }

  // cleanText collapses whitespace and trims; it never changes case.
  function cleanText(t, max) {
    t = String(t || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }

  function viewportArea() { return Math.max(1, (window.innerWidth || 1) * (window.innerHeight || 1)); }

  // isHuge: a layout container (a quarter of the screen or more) whose text
  // would be whatever heading happens to come first.
  // isLayoutShell: the page's own frame (main, a landmark, or anything over
  // 60% of the screen), whose first heading says nothing about one spot.
  function isLayoutShell(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'main' || tag === 'body' || tag === 'html' || el.getAttribute('role') === 'main') return true;
    var r = el.getBoundingClientRect();
    return r.width * r.height >= viewportArea() * 0.6;
  }

  function isHuge(el) {
    var r = el.getBoundingClientRect();
    return r.width * r.height >= viewportArea() * 0.25;
  }

  // visibleText: the words as the user sees them (innerText honours CSS
  // text-transform); textContent where layout is unavailable.
  function visibleText(el) {
    var t = typeof el.innerText === 'string' && el.innerText ? el.innerText : el.textContent;
    return t || '';
  }

  // firstShown: the first match of sel inside el that is not hidden (no
  // [hidden] or display:none between it and el). A closed menu's heading
  // must not name the header that holds it.
  function firstShown(el, sel) {
    var list = el.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) {
      var shown = true;
      for (var n = list[i]; n && n !== el; n = n.parentElement) {
        if (n.hidden) { shown = false; break; }
        try { if (getComputedStyle(n).display === 'none') { shown = false; break; } } catch (e) { /* no styles */ }
      }
      if (shown) return list[i];
    }
    return null;
  }

  // targetName: a short, readable name such as div.card "Revenue". A layout
  // container is named by its tag and class only.
  function targetName(el) {
    if (!el || !el.tagName) return 'the page';
    var tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body') return 'the page';
    var s = tag;
    if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
      s += '#' + el.id;
    } else if (typeof el.className === 'string' && el.className.trim()) {
      s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    }
    var text = '';
    try {
      if (!isHuge(el)) {
        var h = firstShown(el, 'h1,h2,h3,h4,h5,h6,label,legend,caption,th,[class*="label"],[class*="title"]');
        text = cleanText(visibleText(h || el), 28);
      } else if (!isLayoutShell(el)) {
        // A big panel is still named by its own heading (a direct child, or
        // one level down), never by a heading deep inside its content.
        var own = firstShown(el, ':scope > h1, :scope > h2, :scope > h3, :scope > * > h1, :scope > * > h2, :scope > * > h3');
        if (own) text = cleanText(visibleText(own), 28);
      }
    } catch (e) { text = ''; }
    return text ? s + ' "' + text + '"' : s;
  }

  // shortName: the human half of targetName for tags in the UI:
  // div.card “Revenue”.
  function shortName(el) {
    return targetName(el).replace(/"([^"]*)"$/, '“$1”');
  }

  function selectorFor(el) {
    var u = window.__devtool_utils;
    try {
      if (u && typeof u.generateSelector === 'function') return u.generateSelector(el) || '';
    } catch (e) { /* fall through to the short name */ }
    return el && el.tagName ? el.tagName.toLowerCase() : '';
  }

  function targetRef(el, relation) {
    if (!el) return null;
    return { relation: relation, selector: selectorFor(el), name: targetName(el) };
  }

  // A named element is one a person would point at: it has an id, a class or
  // a semantic tag. Anonymous wrappers are skipped on the way up.
  var SEMANTIC_TAGS = /^(a|button|input|select|textarea|img|svg|video|canvas|table|thead|tbody|tr|td|th|ul|ol|li|nav|header|footer|main|aside|section|article|form|label|h[1-6]|p|figure)$/;
  function isNamed(el) {
    if (!el || !el.tagName) return false;
    if (el.id) return true;
    if (typeof el.className === 'string' && el.className.trim()) return true;
    return SEMANTIC_TAGS.test(el.tagName.toLowerCase());
  }

  // pointTarget: the named page element under a point, or null over nothing.
  function pointTarget(x, y) {
    var hits = pageElementsAt(x, y);
    for (var i = 0; i < hits.length; i++) {
      var tag = hits[i].tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      if (isNamed(hits[i])) return hits[i];
    }
    return null;
  }

  function iou(a, b) {
    var x1 = Math.max(a.x, b.left), y1 = Math.max(a.y, b.top);
    var x2 = Math.min(a.x + a.width, b.right), y2 = Math.min(a.y + a.height, b.bottom);
    var inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    var union = a.width * a.height + b.width * b.height - inter;
    return union > 0 ? inter / union : 0;
  }

  // bestOverlap: the page element (under the box's centre, or an ancestor)
  // whose box overlaps b best, with its IoU score and rect.
  function bestOverlap(b) {
    var cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    var seen = [];
    var best = null, bestScore = 0, bestRect = null;
    pageElementsAt(cx, cy).forEach(function(n) {
      for (var cur = n; cur && cur.nodeType === 1; cur = cur.parentElement) {
        if (seen.indexOf(cur) !== -1) break;
        seen.push(cur);
        var tag = cur.tagName.toLowerCase();
        if (tag === 'html' || tag === 'body') continue;
        var r = cur.getBoundingClientRect();
        var score = iou(b, r);
        if (score > bestScore) { best = cur; bestScore = score; bestRect = r; }
      }
    });
    return best ? { el: best, score: bestScore, rect: bestRect, seen: seen } : { el: null, score: 0, rect: null, seen: seen };
  }

  // boxTarget finds what a box-like shape means on the page: the element it
  // was drawn around (best overlap), else the named element it sits inside
  // and the element just above it.
  function boxTarget(b) {
    var o = bestOverlap(b);
    if (o.el && o.score >= 0.5) return { around: o.el };
    var inside = null;
    for (var i = 0; i < o.seen.length; i++) {
      var r = o.seen[i].getBoundingClientRect();
      var t = o.seen[i].tagName.toLowerCase();
      if (t === 'html' || t === 'body') continue;
      if (r.left <= b.x + 2 && r.top <= b.y + 2 && r.right >= b.x + b.width - 2 && r.bottom >= b.y + b.height - 2 && isNamed(o.seen[i])) {
        inside = o.seen[i];
        break;
      }
    }
    var above = pointTarget(b.x + b.width / 2, b.y - 10);
    if (above && inside && above === inside) above = null;
    return { inside: inside, above: above };
  }

  // neighbourOf: the nearest named page element above, below, left or right
  // of an empty-space box — what a person would say it is "below".
  function neighbourOf(b) {
    var rects = drawingState.sketchState.snapCache || snapping.collectPageRects();
    var best = null;
    rects.forEach(function(r) {
      if (!isNamed(r.el) || r.width * r.height < 900) return;
      if (r.left <= b.x && r.right >= b.x + b.width && r.top <= b.y && r.bottom >= b.y + b.height) return; // a container
      var hOverlap = Math.min(r.right, b.x + b.width) - Math.max(r.left, b.x);
      var vOverlap = Math.min(r.bottom, b.y + b.height) - Math.max(r.top, b.y);
      var cand = null;
      if (hOverlap > Math.min(r.width, b.width) * 0.3) {
        if (r.bottom <= b.y + 4) cand = { relation: 'below', d: b.y - r.bottom };
        else if (r.top >= b.y + b.height - 4) cand = { relation: 'above', d: r.top - (b.y + b.height) };
      } else if (vOverlap > Math.min(r.height, b.height) * 0.3) {
        if (r.right <= b.x + 4) cand = { relation: 'right of', d: b.x - r.right };
        else if (r.left >= b.x + b.width - 4) cand = { relation: 'left of', d: r.left - (b.x + b.width) };
      }
      if (!cand || cand.d > 240) return;
      // Prefer the outermost element at the same distance (the panel, not
      // its last row), so the name is the thing a person sees.
      var score = cand.d - Math.min(40, Math.sqrt(r.width * r.height) / 20);
      if (!best || score < best.score) best = { el: r.el, relation: cand.relation, score: score };
    });
    return best;
  }

  var KIND_NAMES = {
    rectangle: 'box', ellipse: 'circle', freedraw: 'freehand mark', image: 'image placeholder',
    button: 'button placeholder', input: 'input placeholder', note: 'note', marker: 'pin'
  };

  // pageLayer: the page-access layer (page-dom.js). Hit tests and rects for
  // "what holds these shapes" go through it so agnt's own nodes never answer.
  function pageLayer() {
    var p = window.__devtool_page;
    return p && typeof p.elementsFromPoint === 'function' && typeof p.rect === 'function' ? p : null;
  }

  // CONTAIN_TOL: a hand-drawn shape may overshoot its panel's edge this much
  // and still count as inside it.
  var CONTAIN_TOL = 6;

  // containerOf: the smallest named page element whose box holds every one
  // of the bounds `bs` (each {x, y, width, height}), or null. The page's own
  // frame (main, body, a landmark, anything over 60% of the screen) never
  // counts: shapes "inside main" are placed relative to a neighbour instead.
  function containerOf(bs) {
    var page = pageLayer();
    if (!page || !bs.length) return null;
    var seen = [], best = null, bestArea = Infinity;
    bs.forEach(function(b) {
      var hits = [];
      try { hits = page.elementsFromPoint(b.x + b.width / 2, b.y + b.height / 2) || []; } catch (e) { hits = []; }
      hits.forEach(function(n) {
        for (var cur = n; cur && cur.nodeType === 1; cur = cur.parentElement) {
          if (seen.indexOf(cur) !== -1) break;
          seen.push(cur);
          if (isOwnNode(cur) || isLayoutShell(cur) || !isNamed(cur)) continue;
          var r;
          try { r = page.rect(cur); } catch (e) { continue; }
          if (!r) continue;
          var holdsAll = bs.every(function(s) {
            return r.left <= s.x + CONTAIN_TOL && r.top <= s.y + CONTAIN_TOL &&
              r.right >= s.x + s.width - CONTAIN_TOL && r.bottom >= s.y + s.height - CONTAIN_TOL;
          });
          var area = r.width * r.height;
          if (holdsAll && area < bestArea) { best = cur; bestArea = area; }
        }
      });
    });
    return best;
  }

  // headingFor: the heading a person would call el by: its aria-labelledby
  // text, its own heading, or a heading just before it in an enclosing panel
  // (section > .panel-head > h2 "Goals" + div#goals-empty → "Goals"). Never a
  // heading from a sibling card or from the page shell.
  var HEADING_SEL = 'h1,h2,h3,h4,h5,h6';
  var OWN_HEADING_SEL = ':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, ' +
    ':scope > * > h1, :scope > * > h2, :scope > * > h3, :scope > * > h4, :scope > * > h5, :scope > * > h6';
  function labelledByText(el) {
    var ids = el.getAttribute && el.getAttribute('aria-labelledby');
    if (!ids) return '';
    var page = pageLayer();
    var out = ids.split(/\s+/).map(function(id) {
      var n = page && typeof page.getById === 'function' ? page.getById(id) : null;
      return n ? visibleText(n) : '';
    }).join(' ');
    return cleanText(out, 28);
  }
  function headingFor(el) {
    try {
      var t = labelledByText(el);
      if (t) return t;
      var own = firstShown(el, OWN_HEADING_SEL);
      if (own) return cleanText(visibleText(own), 28);
      var cur = el;
      for (var depth = 0; depth < 3; depth++) {
        var parent = cur.parentElement;
        if (!parent || isLayoutShell(parent)) break;
        for (var sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) {
          var h = sib.matches(HEADING_SEL) ? sib : sib.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6');
          if (h) return cleanText(visibleText(h), 28);
        }
        t = labelledByText(parent);
        if (t) return t;
        cur = parent;
      }
    } catch (e) { /* no heading */ }
    return '';
  }

  // containerLabel: "Goals (div#goals-empty)" when the container has a
  // heading, else its selector ("div.todo").
  function containerLabel(el) {
    var sel = targetName(el).replace(/ ".*"$/, '');
    var h = headingFor(el);
    return h ? h + ' (' + sel + ')' : sel;
  }

  function containerRef(el) {
    return { relation: 'inside', selector: selectorFor(el), name: containerLabel(el) };
  }

  // isRound: an ellipse whose sides are within 15% of each other reads as a
  // circle.
  function isRound(el) {
    var b = sketchElements.elementBounds(el);
    var lo = Math.min(b.width, b.height), hi = Math.max(b.width, b.height);
    return hi > 0 && lo / hi >= 0.85;
  }

  // shapeKind: the noun for one shape, by its real kind ("box", "circle",
  // "ellipse", "image placeholder", ...).
  function shapeKind(el) {
    if (el.type === 'ellipse') return isRound(el) ? 'circle' : 'ellipse';
    return KIND_NAMES[el.type] || el.type;
  }

  function plural(noun, n) {
    if (n === 1) return noun;
    return /(x|s|ch|sh)$/.test(noun) ? noun + 'es' : noun + 's';
  }

  // groupNoun: the plural noun for a group of shapes: "boxes", "circles",
  // "ellipses" (any oval among round ones), or "shapes" for a mix, with
  // `mix` saying what the mix is ("2 boxes, 1 circle").
  function groupNoun(els) {
    var kinds = els.map(shapeKind);
    if (kinds.every(function(k) { return k === 'circle' || k === 'ellipse'; }) && kinds.indexOf('ellipse') !== -1 && kinds.indexOf('circle') !== -1) {
      return { noun: 'ellipses', mix: '' };
    }
    var counts = {}, order = [];
    kinds.forEach(function(k) { if (!counts[k]) { counts[k] = 0; order.push(k); } counts[k]++; });
    if (order.length === 1) return { noun: plural(order[0], 2), mix: '' };
    return { noun: 'shapes', mix: order.map(function(k) { return counts[k] + ' ' + plural(k, counts[k]); }).join(', ') };
  }

  function quote(t, max) { return '"' + cleanText(t, max || 40) + '"'; }

  // bindLabels: text inside a box is that box's label; a free note within
  // 80px of a shape (or an arrow end) is a note on it. Recomputed from
  // scratch, so moving a word re-binds it.
  function bindLabels() {
    var els = drawingState.sketchState.elements;
    els.forEach(function(el) { delete el.label; delete el.note; delete el.labelOf; delete el.noteOf; });
    els.forEach(function(t) {
      if (t.type !== 'text' || !t.text) return;
      var b = sketchElements.elementBounds(t);
      var cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      var box = textEditing.containingBox(cx, cy, t.id) || textEditing.containingBox(b.x + 2, cy, t.id);
      if (box) {
        t.labelOf = box.id;
        box.label = box.label ? box.label + ' ' + t.text : t.text;
        return;
      }
      var near = null, nd = 80;
      els.forEach(function(s) {
        if (s === t || s.type === 'text' || s.type === 'room') return;
        var d;
        if (s.type === 'arrow' || s.type === 'line') {
          d = Math.min(rectDistance(b, { x: s.x, y: s.y, width: 0, height: 0 }),
            rectDistance(b, { x: s.x + s.width, y: s.y + s.height, width: 0, height: 0 }));
        } else {
          d = rectDistance(b, sketchElements.elementBounds(s));
        }
        if (d < nd) { nd = d; near = s; }
      });
      if (near) {
        t.noteOf = near.id;
        near.note = near.note ? near.note + ' ' + t.text : t.text;
      }
    });
  }

  function rectDistance(a, b) {
    var dx = Math.max(0, Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width)));
    var dy = Math.max(0, Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height)));
    return Math.hypot(dx, dy);
  }

  // endpointTarget: what an arrow end is on — a free note or an empty-space
  // sketch box first (pointing at your own label), else the page element.
  function endpointTarget(x, y, arrow) {
    var hit = null;
    for (var i = drawingState.sketchState.elements.length - 1; i >= 0; i--) {
      var s = drawingState.sketchState.elements[i];
      if (s === arrow || s.type === 'arrow' || s.type === 'line' || s.labelOf) continue;
      var b = sketchElements.elementBounds(s);
      var pad = s.type === 'text' ? 16 : 6;
      if (x >= b.x - pad && x <= b.x + b.width + pad && y >= b.y - pad && y <= b.y + b.height + pad) {
        if (s.type === 'text') { hit = { name: 'note ' + quote(s.text, 40), sketch: s }; break; }
        if (toolSet.BOXY[s.type] && !(s.target && s.target.relation === 'around') && !sketchAround(s)) {
          hit = { name: shapeKind(s) + (s.label ? ' ' + quote(s.label, 30) : ''), sketch: s };
          break;
        }
      }
    }
    if (hit) return hit;
    var el = pointTarget(x, y);
    if (!el || isHuge(el)) {
      // An arrow head that stops just short of a card points at the card,
      // not at the section around it: look 16px around for something smaller.
      var best = null, bestD = Infinity;
      for (var a = 0; a < 8; a++) {
        for (var r = 6; r <= 16; r += 5) {
          var px = x + Math.cos(a * Math.PI / 4) * r, py = y + Math.sin(a * Math.PI / 4) * r;
          var near = pointTarget(px, py);
          if (near && !isHuge(near) && r < bestD) { best = near; bestD = r; }
        }
      }
      if (best) el = best;
    }
    return el ? { name: targetName(el), el: el } : null;
  }

  function sketchAround(s) {
    try { return !!boxTarget(sketchElements.elementBounds(s)).around; } catch (e) { return false; }
  }

  return {
    isOwnNode: isOwnNode,
    pageElementsAt: pageElementsAt,
    cleanText: cleanText,
    isHuge: isHuge,
    targetName: targetName,
    shortName: shortName,
    selectorFor: selectorFor,
    targetRef: targetRef,
    isNamed: isNamed,
    pointTarget: pointTarget,
    bestOverlap: bestOverlap,
    boxTarget: boxTarget,
    neighbourOf: neighbourOf,
    CONTAIN_TOL: CONTAIN_TOL,
    containerOf: containerOf,
    containerLabel: containerLabel,
    containerRef: containerRef,
    shapeKind: shapeKind,
    groupNoun: groupNoun,
    quote: quote,
    bindLabels: bindLabels,
    endpointTarget: endpointTarget
  };
});
