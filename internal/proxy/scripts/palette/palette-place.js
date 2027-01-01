// Where the palette sits beside the element.
window.__devtool_part('palette/palette-place', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;
  var PALETTE_WIDTH = 288;
  var PALETTE_HEIGHT_GUESS = 80;

  // ---------------------------------------------------------------------------
  // Positioning
  //
  function computePosition(rect, viewportW, viewportH, paletteH, obstacles, targets, width) {
    return computeMultiPosition([rect], viewportW, viewportH, paletteH, obstacles, targets, width);
  }

  function intersects(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function obstacleMap(targets, vw, vh) {
    var doc = pageDom.doc(), body = pageDom.body();
    var map = { content: [], soft: [], full: false };
    var view = { left: 0, top: 0, right: vw, bottom: vh };
    function visible(r) { return r.right > r.left && r.bottom > r.top && intersects(r, view); }
    function add(r) {
      if (map.content.length >= 250) map.full = true; // Unknown space is unsafe.
      else map.content.push(r);
    }
    if (!body) return map;
    var walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    var range = doc.createRange(), node, el, cs, i;
    while (range.getClientRects && !map.full && (node = walker.nextNode())) {
      if (!/\S/.test(node.data) || pageDom.isAgntNode(node.parentElement)) continue;
      range.selectNodeContents(node);
      var lines = range.getClientRects();
      for (i = 0; i < lines.length && !map.full; i++) {
        if (!visible(lines[i])) continue;
        cs = pageDom.win().getComputedStyle(node.parentElement);
        if (cs.visibility === 'visible' && cs.opacity !== '0') add(lines[i]);
      }
    }
    var nodes = body.getElementsByTagName('*');
    for (i = 0; i < nodes.length && !map.full; i++) {
      el = nodes[i];
      var r = el.getBoundingClientRect();
      if (!visible(r) || pageDom.isAgntNode(el) || targets.some(function(t) { return el.contains(t); })) continue;
      cs = pageDom.win().getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
      var sibling = targets.some(function(t) { return t.parentElement === el.parentElement; });
      var painted = (cs.backgroundColor && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor)) ||
        (cs.backgroundImage && cs.backgroundImage !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none') ||
        parseFloat(cs.borderTopWidth) || parseFloat(cs.borderBottomWidth) || parseFloat(cs.borderLeftWidth) || parseFloat(cs.borderRightWidth);
      if (sibling || el.matches('a,button,input,select,textarea,img,svg,video,canvas,iframe,[role=button]') ||
          (painted && r.width * r.height <= vw * vh * 0.6)) add(r);
      else if (!painted && map.soft.length < 250) map.soft.push(r);
    }
    return map;
  }

  function computeMultiPosition(rects, vw, vh, h, obstacles, targets, w, map) {
    if (!rects || !rects.length) return null;
    w = w || PALETTE_WIDTH;
    h = h || PALETTE_HEIGHT_GUESS;
    vw = vw || window.innerWidth;
    vh = vh || window.innerHeight;
    map = map || obstacleMap(targets || [], vw, vh);
    if (map.full) return null;
    var s = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    rects.forEach(function(r) {
      s.left = Math.min(s.left, r.left);
      s.right = Math.max(s.right, r.right);
      s.top = Math.min(s.top, r.top);
      s.bottom = Math.max(s.bottom, r.bottom);
    });
    var guards = (obstacles || []).map(function(r) {
      return { left: r.left - 8, right: r.right + 8, top: r.top - 8, bottom: r.bottom + 8 };
    });
    var g = { left: s.left - 12, right: s.right + 12, top: s.top - 28, bottom: s.bottom + 12 };
    guards.push(g);
    var best = null, lowest = Infinity;
    function consider(x, y, horizontal, bias, nudged) {
      var c = { left: x, top: y, right: x + w, bottom: y + h };
      if (x < 12 || y < 12 || c.right > vw - 12 || c.bottom > vh - 12 ||
          guards.some(function(r) { return intersects(c, r); })) return;
      var dx = Math.max(0, s.left - c.right, x - s.right);
      var dy = Math.max(0, s.top - c.bottom, y - s.bottom);
      var distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > 160) return;
      for (var i = 0; i < map.content.length; i++) {
        var r = map.content[i];
        if (!intersects(c, r)) continue;
        if (!nudged && Math.min(Math.min(c.right, r.right) - Math.max(x, r.left),
            Math.min(c.bottom, r.bottom) - Math.max(y, r.top)) <= 48) {
          if (horizontal) x = c.right - r.left < r.right - x ? r.left - w - 8 : r.right + 8;
          else y = c.bottom - r.top < r.bottom - y ? r.top - h - 8 : r.bottom + 8;
          consider(Math.max(12, Math.min(x, vw - w - 12)), Math.max(12, Math.min(y, vh - h - 12)), horizontal, bias, true);
        }
        return;
      }
      var score = bias + distance * 1.5;
      map.soft.forEach(function(r) {
        if (intersects(c, r)) score += 0.02 * (Math.min(c.right, r.right) - Math.max(x, r.left)) *
          (Math.min(c.bottom, r.bottom) - Math.max(y, r.top));
      });
      if (score < lowest) { lowest = score; best = { x: x, y: y }; }
    }
    function tryEdges(edge) {
      for (var i = 0; i < 3; i++) {
        var x = s.left + i * (s.right - s.left - w) / 2;
        var y = s.top + i * (s.bottom - s.top - h) / 2;
        consider(x, edge.bottom, true, i * 6);
        consider(x, edge.top - h, true, 12 + i * 6);
        consider(edge.right, y, false, 24 + i * 6);
        consider(edge.left - w, y, false, 24 + i * 6);
      }
    }
    tryEdges(g);
    // A wide selection can span both page content and the Inspect panel.
    // Try just beyond the UI edges if all adjacent slots are blocked.
    if (!best) guards.forEach(function(edge) {
      if (edge !== g) tryEdges(edge);
    });
    return best;
  }

  return {
    computePosition: computePosition,
    obstacleMap: obstacleMap,
    computeMultiPosition: computeMultiPosition
  };
});
