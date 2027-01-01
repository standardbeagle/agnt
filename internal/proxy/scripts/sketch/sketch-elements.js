// A sketch's elements: making, measuring, finding, resizing and deleting them.
window.__devtool_part('sketch/sketch-elements', [
  'sketch/drawing-state', 'sketch/tool-set', 'sketch/text-font', 'sketch/snapping',
  'sketch/reading-tags', 'sketch/history', 'sketch/gestures', 'sketch/page-room', 'sketch/painting',
  'sketch/page-targets'
], function(
  drawingState, toolSet, textFont, snapping, readingTags, history, gestures, pageRoom, painting,
  pageTargets
) {
  'use strict';

  var T = window.__devtoolTokens || null;

  // Element class
  function newId() {
    return 'el_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  }

  function createElement(type, props) {
    return {
      id: newId(),
      type: type,
      x: props.x || 0,
      y: props.y || 0,
      width: props.width || 0,
      height: props.height || 0,
      strokeColor: props.strokeColor || drawingState.sketchState.strokeColor,
      fillColor: props.fillColor || drawingState.sketchState.fillColor,
      strokeWidth: props.strokeWidth || drawingState.sketchState.strokeWidth,
      roughness: props.roughness !== undefined ? props.roughness : drawingState.sketchState.roughness,
      text: props.text || '',
      fontSize: props.fontSize || drawingState.sketchState.fontSize,
      fontFamily: props.fontFamily || drawingState.sketchState.fontFamily || textFont.HAND_FAMILY,
      points: props.points || [], // For freedraw
      rotation: props.rotation || 0,
      locked: false,
      opacity: props.opacity || 1
    };
  }

  // ==========================================================================
  // GEOMETRY
  // ==========================================================================

  // A room is moved by dragging its section again (Make room), so only the
  // Eraser picks one up; every other tool draws through it.
  function hitTest(pos) {
    for (var i = drawingState.sketchState.elements.length - 1; i >= 0; i--) {
      var el = drawingState.sketchState.elements[i];
      if (el.type === 'room' && drawingState.sketchState.tool !== 'eraser') continue;
      if (isPointInElement(pos, el)) return el;
    }
    return null;
  }

  function isPointInElement(pos, el) {
    var margin = 5;
    if (el.type === 'freedraw') {
      for (var i = 0; i < el.points.length; i++) {
        var p = el.points[i];
        if (Math.hypot(pos.x - (el.x + p.x), pos.y - (el.y + p.y)) < 10) return true;
      }
      return false;
    }
    if (el.type === 'line' || el.type === 'arrow') {
      return distToSegment(pos, { x: el.x, y: el.y }, { x: el.x + el.width, y: el.y + el.height }) < 10;
    }
    if (el.type === 'ellipse') {
      var cx = el.x + el.width / 2;
      var cy = el.y + el.height / 2;
      var rx = Math.abs(el.width / 2) + margin;
      var ry = Math.abs(el.height / 2) + margin;
      return Math.pow(pos.x - cx, 2) / Math.pow(rx, 2) + Math.pow(pos.y - cy, 2) / Math.pow(ry, 2) <= 1;
    }
    if (el.type === 'text' && el.plate) {
      margin = 10;
    }
    return pos.x >= el.x - margin && pos.x <= el.x + el.width + margin &&
           pos.y >= el.y - margin && pos.y <= el.y + el.height + margin;
  }

  function distToSegment(p, v1, w) {
    var l2 = Math.pow(w.x - v1.x, 2) + Math.pow(w.y - v1.y, 2);
    if (l2 === 0) return Math.hypot(p.x - v1.x, p.y - v1.y);
    var t = Math.max(0, Math.min(1, ((p.x - v1.x) * (w.x - v1.x) + (p.y - v1.y) * (w.y - v1.y)) / l2));
    return Math.hypot(p.x - (v1.x + t * (w.x - v1.x)), p.y - (v1.y + t * (w.y - v1.y)));
  }

  function isElementInRect(el, rect) {
    var b = elementBounds(el);
    return b.x >= rect.x && b.x + b.width <= rect.x + rect.width &&
           b.y >= rect.y && b.y + b.height <= rect.y + rect.height;
  }

  // elementBounds is an element's positive-size box. Lines and arrows keep
  // their drawn direction in x/y/width/height (width/height may be negative),
  // so their box is derived here rather than stored.
  function elementBounds(el) {
    if (el.type === 'freedraw' && el.points && el.points.length) {
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      el.points.forEach(function(p) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      });
      return { x: el.x + minX, y: el.y + minY, width: maxX - minX, height: maxY - minY };
    }
    return normalizeRect({ x: el.x, y: el.y, width: el.width || 0, height: el.height || 0 });
  }

  // closedLoopEllipse returns an ellipse for a freehand stroke that ends near
  // where it began (a hand-drawn circle), or null. A loop drawn round a page
  // element becomes a clean ring round that element.
  function closedLoopEllipse(el) {
    var pts = el.points;
    if (!pts || pts.length < 8) return null;
    var b = elementBounds(el);
    var size = Math.max(b.width, b.height);
    if (b.width < 24 || b.height < 24) return null;
    var first = pts[0], last = pts[pts.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) > size * 0.25) return null;
    var len = 0;
    for (var i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    // A loop's path is roughly its perimeter; a scribble back and forth is not.
    if (len < (b.width + b.height) * 1.2) return null;
    var style = { strokeColor: el.strokeColor, strokeWidth: el.strokeWidth, fillColor: el.fillColor, roughness: el.roughness };
    var best = pageTargets.bestOverlap(b);
    if (best && best.score >= 0.45) {
      var ring = ringAround(best.rect, style);
      ring.ringOf = pageTargets.shortName(best.el);
      ring.rawPoints = pts; // the conversion is reversible: the stroke is kept
      return ring;
    }
    var e2 = createElement('ellipse', { x: b.x, y: b.y, width: b.width, height: b.height,
      strokeColor: style.strokeColor, strokeWidth: style.strokeWidth, fillColor: style.fillColor, roughness: style.roughness });
    e2.rawPoints = pts;
    return e2;
  }

  // ringAround: an ellipse that circles a rect with a little air, the way a
  // person circles a card.
  function ringAround(r, style) {
    var w = r.width || (r.right - r.left), h = r.height || (r.bottom - r.top);
    var left = r.left !== undefined ? r.left : r.x;
    var top = r.top !== undefined ? r.top : r.y;
    var rx = w / 2 * 1.12 + 8, ry = h / 2 * 1.22 + 8;
    var cx = left + w / 2, cy = top + h / 2;
    return createElement('ellipse', { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2,
      strokeColor: style.strokeColor, strokeWidth: style.strokeWidth, fillColor: style.fillColor, roughness: style.roughness });
  }

  function normalizeRect(rect) {
    return {
      x: rect.width < 0 ? rect.x + rect.width : rect.x,
      y: rect.height < 0 ? rect.y + rect.height : rect.y,
      width: Math.abs(rect.width),
      height: Math.abs(rect.height)
    };
  }

  function normalizeElement(el) {
    // A line or arrow's direction IS its meaning: x/y is where the drag began
    // (the tail) and x+width/y+height where it ended (the head). Flipping a
    // leftward or upward drag would reverse the instruction.
    if (el.type === 'line' || el.type === 'arrow') return;
    if (el.width < 0) { el.x += el.width; el.width = Math.abs(el.width); }
    if (el.height < 0) { el.y += el.height; el.height = Math.abs(el.height); }
  }

  // ---- select-tool editing --------------------------------------------------

  // endpointAt: 'tail' | 'head' when pos is on a line/arrow end (24px target).
  function endpointAt(el, pos) {
    if (el.type !== 'arrow' && el.type !== 'line') return null;
    if (Math.hypot(pos.x - (el.x + el.width), pos.y - (el.y + el.height)) <= 12) return 'head';
    if (Math.hypot(pos.x - el.x, pos.y - el.y) <= 12) return 'tail';
    return null;
  }

  function cornerAt(el, pos) {
    if (!toolSet.BOXY[el.type] && el.type !== 'freedraw') return null;
    if (el.type === 'freedraw') return null;
    var b = elementBounds(el);
    var corners = { nw: [b.x, b.y], ne: [b.x + b.width, b.y], sw: [b.x, b.y + b.height], se: [b.x + b.width, b.y + b.height] };
    for (var k in corners) {
      if (Math.hypot(pos.x - corners[k][0], pos.y - corners[k][1]) <= 10) return k;
    }
    return null;
  }

  function moveEndpoint(pos, e) {
    var d = drawingState.sketchState.endpointDrag;
    var el = d.el;
    var anchor = d.which === 'head' ? { x: el.x, y: el.y } : { x: el.x + el.width, y: el.y + el.height };
    var p = { x: pos.x, y: pos.y };
    if (e && e.shiftKey) p = gestures.constrain(anchor, p, true);
    drawingState.sketchState.guides = [];
    if (snapping.snapOn(e)) {
      var s = snapping.snapPoint(p, snapping.snapRects(el.id), { gaps: false });
      if (s.rx) { p.x = s.x; snapping.addGuideX(s.x, s.rx, anchor, p); }
      if (s.ry) { p.y = s.y; snapping.addGuideY(s.y, s.ry, anchor, p); }
    }
    if (d.which === 'head') {
      el.width = p.x - el.x;
      el.height = p.y - el.y;
    } else {
      el.x = p.x; el.y = p.y;
      el.width = anchor.x - p.x;
      el.height = anchor.y - p.y;
    }
    readingTags.bindArrow(el);
    readingTags.showArrowTag(el, p);
  }

  function resizeTo(pos, e) {
    var r = drawingState.sketchState.resize;
    var o = r.orig;
    var fixed = {
      nw: { x: o.x + o.width, y: o.y + o.height }, ne: { x: o.x, y: o.y + o.height },
      sw: { x: o.x + o.width, y: o.y }, se: { x: o.x, y: o.y }
    }[r.corner];
    var p = { x: pos.x, y: pos.y };
    if (e && e.shiftKey) p = gestures.constrain(fixed, p, false);
    drawingState.sketchState.guides = [];
    drawingState.sketchState.pills = [];
    if (snapping.snapOn(e)) {
      var s = snapping.snapPoint(p, snapping.snapRects(r.el.id), { gaps: false });
      if (s.rx) { p.x = s.x; snapping.addGuideX(s.x, s.rx, fixed, p); }
      if (s.ry) { p.y = s.y; snapping.addGuideY(s.y, s.ry, fixed, p); }
    }
    r.el.x = Math.min(fixed.x, p.x);
    r.el.y = Math.min(fixed.y, p.y);
    r.el.width = Math.abs(p.x - fixed.x);
    r.el.height = Math.abs(p.y - fixed.y);
    snapping.showReadout(p, Math.round(r.el.width) + ' × ' + Math.round(r.el.height));
  }

  function dragSelection(pos, e) {
    var dx = pos.x - drawingState.sketchState.dragStartPos.x;
    var dy = pos.y - drawingState.sketchState.dragStartPos.y;
    drawingState.sketchState.guides = [];
    drawingState.sketchState.pills = [];
    var origin = drawingState.sketchState.dragOrigin || [];
    if (origin.length === 1 && snapping.snapOn(e)) {
      // Snap the moving box's edges (left/right, top/bottom) to the page.
      var el = origin[0].el;
      var b0 = elementBounds(el);
      var offX = b0.x - el.x, offY = b0.y - el.y;
      var b = { x: origin[0].x + offX + dx, y: origin[0].y + offY + dy, width: b0.width, height: b0.height };
      var rects = snapping.snapRects(el.id);
      var sx = snapping.snapEdges([b.x, b.x + b.width], rects, 'x');
      var sy = snapping.snapEdges([b.y, b.y + b.height], rects, 'y');
      if (sx) { dx += sx.delta; snapping.addGuideX(sx.value, sx.ref, { x: sx.value, y: b.y }, { x: sx.value, y: b.y + b.height }); }
      if (sy) { dy += sy.delta; snapping.addGuideY(sy.value, sy.ref, { x: b.x, y: sy.value }, { x: b.x + b.width, y: sy.value }); }
      var nb = { x: origin[0].x + offX + dx, y: origin[0].y + offY + dy, width: b0.width, height: b0.height };
      snapping.addGapPills(nb, el.id);
    }
    origin.forEach(function(o) { o.el.x = o.x + dx; o.el.y = o.y + dy; });
  }

  function addElement(el) {
    history.saveHistory();
    drawingState.sketchState.elements.push(el);
    if (drawingState.sketchState.elements.length === 1) frameAcknowledge();
  }

  // The first committed shape pulses the mode frame once: the drawing is
  // part of the session now.
  function frameAcknowledge() {
    var f = drawingState.sketchState.shell && drawingState.sketchState.shell.frame;
    if (!f || !f.animate) return;
    try {
      var reduce = T && T.motion && T.motion().reduce;
      if (!reduce) f.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: (T && T.dur && T.dur.slow) || 240, easing: 'ease-out' });
    } catch (e) { /* Web Animations unavailable */ }
  }

  function deleteElement(id) {
    history.saveHistory();
    drawingState.sketchState.elements = drawingState.sketchState.elements.filter(function(el) { return el.id !== id; });
    drawingState.sketchState.selectedElements = drawingState.sketchState.selectedElements.filter(function(el) { return el.id !== id; });
    pageRoom.applyRooms();
  }

  function updateSelectedElements(props) {
    if (drawingState.sketchState.selectedElements.length === 0) return;
    history.saveHistory();
    drawingState.sketchState.selectedElements.forEach(function(el) {
      Object.keys(props).forEach(function(key) { el[key] = props[key]; });
    });
    painting.render();
  }

  return {
    newId: newId,
    createElement: createElement,
    hitTest: hitTest,
    isElementInRect: isElementInRect,
    elementBounds: elementBounds,
    closedLoopEllipse: closedLoopEllipse,
    ringAround: ringAround,
    normalizeRect: normalizeRect,
    normalizeElement: normalizeElement,
    endpointAt: endpointAt,
    cornerAt: cornerAt,
    moveEndpoint: moveEndpoint,
    resizeTo: resizeTo,
    dragSelection: dragSelection,
    addElement: addElement,
    deleteElement: deleteElement,
    updateSelectedElements: updateSelectedElements
  };
});
