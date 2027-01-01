// Snapping to the page and to other shapes, and its guides.
window.__devtool_part('sketch/snapping', [
  'sketch/drawing-state', 'sketch/tool-set', 'sketch/sketch-elements'
], function(
  drawingState, toolSet, sketchElements
) {
  'use strict';

  
  function snapOn(e) { return drawingState.sketchState.snap && !(e && e.altKey); }

  function beginSnap() {
    drawingState.sketchState.snapCache = collectPageRects();
  }

  function endSnap() {
    drawingState.sketchState.snapCache = null;
    drawingState.sketchState.guides = [];
    drawingState.sketchState.pills = [];
    hideReadout();
    hideLock();
  }

  // collectPageRects: the visible page boxes worth aligning to (skipping
  // agnt's own nodes, slivers, and anything as big as the viewport).
  function collectPageRects() {
    var out = [];
    var body = document.body;
    if (!body) return out;
    var vw = window.innerWidth, vh = window.innerHeight;
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : null;
    var host = mount && mount.host;
    var all = body.getElementsByTagName('*');
    var n = Math.min(all.length, 3000);
    for (var i = 0; i < n; i++) {
      var el = all[i];
      if (host && (el === host || host.contains(el))) continue;
      if (el.id && typeof el.id === 'string' && el.id.indexOf('__devtool') === 0) continue;
      var tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BR' || tag === 'OPTION') continue;
      var r;
      try { r = el.getBoundingClientRect(); } catch (e) { continue; }
      if (!r || r.width < 12 || r.height < 12) continue;
      if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
      if (r.width >= vw * 0.97 && r.height >= vh * 0.9) continue;
      out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, el: el });
    }
    return out;
  }

  // snapRects: page rects plus the sketch's own boxes (except `excludeId`).
  function snapRects(excludeId) {
    var rects = (drawingState.sketchState.snapCache || []).slice();
    drawingState.sketchState.elements.forEach(function(el) {
      if (el.id === excludeId || !toolSet.BOXY[el.type]) return;
      if (excludeId === '__multi' && drawingState.sketchState.selectedElements.indexOf(el) !== -1) return;
      var b = sketchElements.elementBounds(el);
      rects.push({ left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height, sketch: el });
    });
    return rects;
  }

  // snapPoint snaps p's x to the nearest vertical edge and its y to the
  // nearest horizontal edge within SNAP_TOL. With opts.gaps, the next box
  // in a row of sketch boxes also snaps to that row's gap.
  function snapPoint(p, rects, opts) {
    var out = { x: p.x, y: p.y, rx: null, ry: null };
    var bx = toolSet.SNAP_TOL + 0.001, by = toolSet.SNAP_TOL + 0.001;
    rects.forEach(function(r) {
      [r.left, r.right].forEach(function(x) {
        var d = Math.abs(p.x - x);
        if (d < bx || (d === bx && r.sketch)) { bx = d; out.x = x; out.rx = r; }
      });
      [r.top, r.bottom].forEach(function(y) {
        var d = Math.abs(p.y - y);
        if (d < by || (d === by && r.sketch)) { by = d; out.y = y; out.ry = r; }
      });
    });
    if (opts && opts.gaps) {
      rowGapCandidates().forEach(function(c) {
        var d = Math.abs(p.x - c.x);
        if (d < bx) { bx = d; out.x = c.x; out.rx = c.ref; out.gap = c.gap; }
      });
    }
    return out;
  }

  // snapEdges: the smallest shift that puts one of `edges` on a rect edge.
  function snapEdges(edges, rects, axis) {
    var best = null;
    rects.forEach(function(r) {
      var lines = axis === 'x' ? [r.left, r.right] : [r.top, r.bottom];
      edges.forEach(function(e) {
        lines.forEach(function(l) {
          var d = l - e;
          if (Math.abs(d) <= toolSet.SNAP_TOL && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, value: l, ref: r };
        });
      });
    });
    return best;
  }

  // rowGapCandidates: where the next box of an existing row would start if
  // it kept the row's gap ("three boxes, 16px apart").
  function rowGapCandidates() {
    var boxes = drawingState.sketchState.elements.filter(function(el) { return el.type === 'rectangle' || el.type === 'ellipse'; })
      .map(sketchElements.elementBounds).sort(function(a, b) { return a.x - b.x; });
    var out = [];
    for (var i = 1; i < boxes.length; i++) {
      var a = boxes[i - 1], b = boxes[i];
      if (Math.abs(a.y - b.y) > 10) continue;
      var gap = b.x - (a.x + a.width);
      if (gap <= 0 || gap > 200) continue;
      var x = b.x + b.width + gap;
      out.push({ x: x, gap: gap, ref: { left: x, right: x, top: b.y, bottom: b.y + b.height, width: 0, height: b.height, sketch: b } });
    }
    return out;
  }

  // matchSize: a width/height of another sketch box within SNAP_TOL of v.
  function matchSize(v1, dim) {
    var best = null, bd = toolSet.SNAP_TOL + 0.001;
    drawingState.sketchState.elements.forEach(function(el) {
      if (!toolSet.BOXY[el.type]) return;
      var b = sketchElements.elementBounds(el);
      var d = Math.abs(b[dim] - v1);
      if (d < bd) { bd = d; best = b[dim]; }
    });
    return best;
  }

  function addGuideX(x, ref, a, b) {
    var y1 = Math.min(ref.top, a.y, b.y) - 8;
    var y2 = Math.max(ref.bottom, a.y, b.y) + 8;
    drawingState.sketchState.guides.push({ x1: x, y1: y1, x2: x, y2: y2 });
  }

  function addGuideY(y, ref, a, b) {
    var x1 = Math.min(ref.left, a.x, b.x) - 8;
    var x2 = Math.max(ref.right, a.x, b.x) + 8;
    drawingState.sketchState.guides.push({ x1: x1, y1: y, x2: x2, y2: y });
  }

  // addGapPills labels the distance from box b to its nearest neighbour on
  // the left, right and above ("16").
  function addGapPills(b, excludeId) {
    var rects = snapRects(excludeId);
    var left = null, right = null, above = null;
    rects.forEach(function(r) {
      if (r.sketch && r.left === b.x && r.top === b.y) return;
      var vOverlap = Math.min(r.bottom, b.y + b.height) - Math.max(r.top, b.y);
      var hOverlap = Math.min(r.right, b.x + b.width) - Math.max(r.left, b.x);
      if (vOverlap > Math.min(r.height, b.height) * 0.5) {
        var gl = b.x - r.right;
        if (gl >= 1 && gl <= 160 && (!left || gl < left.gap)) left = { gap: gl, r: r };
        var gr = r.left - (b.x + b.width);
        if (gr >= 1 && gr <= 160 && (!right || gr < right.gap)) right = { gap: gr, r: r };
      }
      if (hOverlap > b.width * 0.5 && r.width >= 40) {
        var ga = b.y - r.bottom;
        if (ga >= 1 && ga <= 160 && (!above || ga < above.gap)) above = { gap: ga, r: r };
      }
    });
    if (left) drawingState.sketchState.pills.push({ x: b.x - left.gap / 2, y: b.y + b.height / 2, text: String(Math.round(left.gap)), line: [b.x - left.gap, b.y + b.height / 2, b.x, b.y + b.height / 2] });
    if (right) drawingState.sketchState.pills.push({ x: b.x + b.width + right.gap / 2, y: b.y + b.height / 2, text: String(Math.round(right.gap)), line: [b.x + b.width, b.y + b.height / 2, b.x + b.width + right.gap, b.y + b.height / 2] });
    if (above) drawingState.sketchState.pills.push({ x: b.x + b.width / 2, y: b.y - above.gap / 2, text: String(Math.round(above.gap)), line: [b.x + b.width / 2, b.y - above.gap, b.x + b.width / 2, b.y] });
  }

  // ---- live tags ------------------------------------------------------------

  function showReadout(p, text) {
    var t = drawingState.sketchState.ui && drawingState.sketchState.ui.readout;
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    var x = Math.min(window.innerWidth - 160, p.x + 14);
    var y = Math.min(window.innerHeight - 28, p.y + 14);
    t.style.left = Math.round(x) + 'px';
    t.style.top = Math.round(y) + 'px';
  }

  function hideReadout() {
    var t = drawingState.sketchState.ui && drawingState.sketchState.ui.readout;
    if (t) t.hidden = true;
  }

  function hideLock() {
    var ui = drawingState.sketchState.ui;
    if (!ui) return;
    if (ui.lock) ui.lock.hidden = true;
    if (ui.lockOutline) ui.lockOutline.hidden = true;
    clearTimeout(drawingState.sketchState.lockTimer);
    drawingState.sketchState.lockTimer = null;
  }

  function hideTags() {
    hideReadout();
    hideLock();
    clearTimeout(drawingState.sketchState.interpTimer);
  }

  return {
    snapOn: snapOn,
    beginSnap: beginSnap,
    endSnap: endSnap,
    collectPageRects: collectPageRects,
    snapRects: snapRects,
    snapPoint: snapPoint,
    snapEdges: snapEdges,
    matchSize: matchSize,
    addGuideX: addGuideX,
    addGuideY: addGuideY,
    addGapPills: addGapPills,
    showReadout: showReadout,
    hideReadout: hideReadout,
    hideLock: hideLock,
    hideTags: hideTags
  };
});
