// The pointer on the canvas: draw, move, resize, cancel.
window.__devtool_part('sketch/gestures', [
  'sketch/drawing-state', 'sketch/tool-set', 'sketch/sketch-elements', 'sketch/dock', 'sketch/hints',
  'sketch/snapping', 'sketch/reading-tags', 'sketch/text-editing', 'sketch/history', 'sketch/keyboard',
  'sketch/page-room', 'sketch/painting', 'sketch/session'
], function(
  drawingState, toolSet, sketchElements, dock, hints, snapping, readingTags, textEditing, history,
  keyboard, pageRoom, painting, session
) {
  'use strict';

  function cancelGesture() {
    if (drawingState.sketchState.roomDrag) { drawingState.sketchState.roomDrag = null; pageRoom.applyRooms(); }
    drawingState.sketchState.isDrawing = false;
    drawingState.sketchState.currentElement = null;
    drawingState.sketchState.selectionBox = null;
    drawingState.sketchState.isDragging = false;
    drawingState.sketchState.endpointDrag = null;
    drawingState.sketchState.resize = null;
    snapping.endSnap();
    painting.render();
  }

  // ==========================================================================
  // EVENTS
  // ==========================================================================

  function setupEventListeners() {
    var canvas = drawingState.sketchState.canvas;
    // Pointer events for stylus/pen support (pressure, tilt, unified input).
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointercancel', handlePointerCancel);
    canvas.addEventListener('dblclick', textEditing.handleDoubleClick);
    document.addEventListener('keydown', keyboard.handleKeyDown);
    window.addEventListener('resize', session.handleResize);
  }

  function handlePointerDown(e) {
    if (e.target.setPointerCapture && e.pointerId !== undefined) {
      try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
    }
    if (drawingState.sketchState.activeEditor) drawingState.sketchState.activeEditor.commit();
    dock.hidePopovers();
    snapping.hideTags();

    var pos = getCanvasPos(e);
    drawingState.sketchState.isDrawing = true;
    drawingState.sketchState.startPoint = pos;
    var tool = drawingState.sketchState.tool;

    if (tool === 'room') {
      pageRoom.beginRoomDrag(pos);
    } else if (tool === 'select') {
      var only = drawingState.sketchState.selectedElements.length === 1 ? drawingState.sketchState.selectedElements[0] : null;
      var end = only && sketchElements.endpointAt(only, pos);
      var corner = !end && only && sketchElements.cornerAt(only, pos);
      if (end) {
        history.saveHistory();
        drawingState.sketchState.endpointDrag = { el: only, which: end };
        snapping.beginSnap(only.id);
      } else if (corner) {
        history.saveHistory();
        drawingState.sketchState.resize = { el: only, corner: corner, orig: sketchElements.elementBounds(only) };
        snapping.beginSnap(only.id);
      } else {
        var hit = sketchElements.hitTest(pos);
        if (hit) {
          if (drawingState.sketchState.selectedElements.indexOf(hit) === -1) drawingState.sketchState.selectedElements = [hit];
          history.saveHistory();
          drawingState.sketchState.isDragging = true;
          drawingState.sketchState.dragStartPos = pos;
          drawingState.sketchState.dragOrigin = drawingState.sketchState.selectedElements.map(function(el) {
            return { el: el, x: el.x, y: el.y };
          });
          snapping.beginSnap(drawingState.sketchState.selectedElements.length === 1 ? hit.id : '__multi');
        } else {
          drawingState.sketchState.selectedElements = [];
          drawingState.sketchState.selectionBox = { x: pos.x, y: pos.y, width: 0, height: 0 };
        }
      }
    } else if (tool === 'eraser') {
      var target = sketchElements.hitTest(pos);
      if (target) sketchElements.deleteElement(target.id);
    } else if (tool === 'marker') {
      sketchElements.addElement(sketchElements.createElement('marker', {
        x: pos.x, y: pos.y, width: 32, height: 40,
        text: String(drawingState.sketchState.annotationCounter++)
      }));
      drawingState.sketchState.isDrawing = false;
    } else if (tool === 'freedraw') {
      drawingState.sketchState.currentElement = sketchElements.createElement('freedraw', {
        x: pos.x,
        y: pos.y,
        points: [{ x: 0, y: 0, pressure: pos.pressure, tiltX: pos.tiltX, tiltY: pos.tiltY }]
      });
    } else if (tool === 'text') {
      // Text opens its editor on release (a click), see handlePointerUp.
    } else {
      snapping.beginSnap(null);
      var start = pos;
      if (snapping.snapOn(e) && (tool === 'rectangle' || tool === 'ellipse' || tool === 'arrow')) {
        var s = snapping.snapPoint(pos, snapping.snapRects(null), { gaps: tool !== 'arrow' });
        start = { x: s.x, y: s.y };
      }
      drawingState.sketchState.startPoint = start;
      drawingState.sketchState.currentElement = sketchElements.createElement(tool, { x: start.x, y: start.y });
    }
    painting.render();
  }

  function handlePointerMove(e) {
    var pos = getCanvasPos(e);

    if (!drawingState.sketchState.isDrawing) {
      drawingState.sketchState.hoveredElement = sketchElements.hitTest(pos);
      updateCursor(pos);
      return;
    }
    var tool = drawingState.sketchState.tool;

    if (tool === 'room') {
      if (drawingState.sketchState.roomDrag) pageRoom.dragRoom(pos);
    } else if (tool === 'select') {
      if (drawingState.sketchState.endpointDrag) {
        sketchElements.moveEndpoint(pos, e);
      } else if (drawingState.sketchState.resize) {
        sketchElements.resizeTo(pos, e);
      } else if (drawingState.sketchState.isDragging && drawingState.sketchState.selectedElements.length > 0) {
        sketchElements.dragSelection(pos, e);
      } else if (drawingState.sketchState.selectionBox) {
        drawingState.sketchState.selectionBox.width = pos.x - drawingState.sketchState.selectionBox.x;
        drawingState.sketchState.selectionBox.height = pos.y - drawingState.sketchState.selectionBox.y;
      }
    } else if (tool === 'freedraw' && drawingState.sketchState.currentElement) {
      drawingState.sketchState.currentElement.points.push({
        x: pos.x - drawingState.sketchState.currentElement.x,
        y: pos.y - drawingState.sketchState.currentElement.y,
        pressure: pos.pressure,
        tiltX: pos.tiltX,
        tiltY: pos.tiltY
      });
    } else if (drawingState.sketchState.currentElement) {
      drawTo(pos, e);
    }
    painting.render();
  }

  // drawTo sizes the shape being drawn: Shift squares (45° for arrows),
  // then, unless Alt is held, the moving corner snaps to page edges, other
  // boxes and equal sizes, with guides, gap pills, a size readout and a
  // target-lock tag.
  function drawTo(pos, e) {
    var el = drawingState.sketchState.currentElement;
    var start = drawingState.sketchState.startPoint;
    var p = { x: pos.x, y: pos.y };
    var isLine = el.type === 'arrow' || el.type === 'line';
    if (e && e.shiftKey) p = constrain(start, p, isLine);
    drawingState.sketchState.guides = [];
    drawingState.sketchState.pills = [];
    var eq = { w: false, h: false };
    if (snapping.snapOn(e)) {
      var rects = snapping.snapRects(null);
      var s = snapping.snapPoint(p, rects, { gaps: false });
      if (s.rx) { p.x = s.x; snapping.addGuideX(s.x, s.rx, start, p); }
      if (s.ry) { p.y = s.y; snapping.addGuideY(s.y, s.ry, start, p); }
      if (!isLine) {
        var w = Math.abs(p.x - start.x), h = Math.abs(p.y - start.y);
        if (!s.rx) {
          var mw = snapping.matchSize(w, 'width');
          if (mw) { p.x = start.x + (p.x >= start.x ? mw : -mw); eq.w = true; }
        }
        if (!s.ry) {
          var mh = snapping.matchSize(h, 'height');
          if (mh) { p.y = start.y + (p.y >= start.y ? mh : -mh); eq.h = true; }
        }
      }
    }
    el.width = p.x - start.x;
    el.height = p.y - start.y;
    if (isLine) {
      readingTags.showArrowTag(el, p);
      snapping.hideReadout();
    } else {
      var b = sketchElements.normalizeRect({ x: el.x, y: el.y, width: el.width, height: el.height });
      if (snapping.snapOn(e)) snapping.addGapPills(b, null);
      snapping.showReadout(p, Math.round(b.width) + ' × ' + Math.round(b.height) +
        (eq.w ? ' · = width' : '') + (eq.h ? ' · = height' : ''));
      readingTags.scheduleLock(b);
    }
  }

  function constrain(start, p, isLine) {
    var dx = p.x - start.x, dy = p.y - start.y;
    if (isLine) {
      var ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      var len = Math.hypot(dx, dy);
      return { x: start.x + Math.round(Math.cos(ang) * len), y: start.y + Math.round(Math.sin(ang) * len) };
    }
    var side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: start.x + (dx < 0 ? -side : side), y: start.y + (dy < 0 ? -side : side) };
  }

  function handlePointerUp(e) {
    if (e.target.releasePointerCapture && e.pointerId !== undefined) {
      try { e.target.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
    }
    var pos = getCanvasPos(e);
    var tool = drawingState.sketchState.tool;
    var made = null;

    if (tool === 'room') {
      made = pageRoom.endRoomDrag();
    } else if (tool === 'select') {
      if (drawingState.sketchState.selectionBox) {
        var box = sketchElements.normalizeRect(drawingState.sketchState.selectionBox);
        drawingState.sketchState.selectedElements = drawingState.sketchState.elements.filter(function(el) {
          return sketchElements.isElementInRect(el, box);
        });
        drawingState.sketchState.selectionBox = null;
      }
      if (drawingState.sketchState.resize) sketchElements.normalizeElement(drawingState.sketchState.resize.el);
      drawingState.sketchState.isDragging = false;
      drawingState.sketchState.endpointDrag = null;
      drawingState.sketchState.resize = null;
    } else if (tool === 'text') {
      if (drawingState.sketchState.isDrawing) textEditing.showTextInput(pos);
    } else if (drawingState.sketchState.currentElement) {
      var cur = drawingState.sketchState.currentElement;
      if (tool === 'freedraw') {
        if (cur.points.length > 2) {
          // "Circle it": a closed loop becomes a clean ellipse, snapped round
          // the element it encloses. Alt keeps the raw stroke.
          var loop = e && e.altKey ? null : sketchElements.closedLoopEllipse(cur);
          made = loop || cur;
          sketchElements.addElement(made);
          if (loop) {
            hints.flashHint([[null, loop.ringOf ? 'Circled ' + loop.ringOf : 'Snapped to an ellipse'], ['Alt', 'keeps freehand']], 1800);
          }
        }
      } else {
        sketchElements.normalizeElement(cur);
        if (Math.abs(cur.width) > 5 || Math.abs(cur.height) > 5) {
          if (tool === 'button') cur.text = 'Button';
          else if (tool === 'input') cur.text = 'Input field';
          else if (tool === 'note') { cur.text = 'Note...'; cur.fillColor = '#fff9c4'; }
          else if (tool === 'image') cur.text = 'Image';
          if (cur.type === 'arrow' || cur.type === 'line') readingTags.bindArrow(cur);
          made = cur;
          sketchElements.addElement(cur);
        }
      }
      drawingState.sketchState.currentElement = null;
    }

    drawingState.sketchState.isDrawing = false;
    snapping.endSnap();
    painting.render();
    if (made) readingTags.showInterpretation(made);
    else if (tool === 'select' && drawingState.sketchState.selectedElements.length === 1) readingTags.showInterpretation(drawingState.sketchState.selectedElements[0]);
  }

  function handlePointerCancel(e) {
    // The OS took the pointer (palm rejection, a gesture): drop the stroke.
    if (e.target.releasePointerCapture && e.pointerId !== undefined) {
      try { e.target.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
    }
    cancelGesture();
  }

  function getCanvasPos(e) {
    var rect = drawingState.sketchState.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / drawingState.sketchState.scale - drawingState.sketchState.offsetX,
      y: (e.clientY - rect.top) / drawingState.sketchState.scale - drawingState.sketchState.offsetY,
      // pressure: 0-1 (0.5 default for mouse); tilt: -90..90 (0 for mouse)
      pressure: typeof e.pressure === 'number' ? e.pressure : 0.5,
      tiltX: typeof e.tiltX === 'number' ? e.tiltX : 0,
      tiltY: typeof e.tiltY === 'number' ? e.tiltY : 0,
      pointerType: e.pointerType || 'mouse'
    };
  }

  function setTool(toolId) {
    if (!toolSet.TOOLS[toolId] && !/^(button|input|note|image|line)$/.test(toolId)) return;
    drawingState.sketchState.tool = toolId;
    var c = drawingState.sketchState.container;
    if (c) {
      var btns = c.querySelectorAll('[data-tool]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-tool') === toolId ? 'true' : 'false');
      }
      // The More button reads as pressed while one of its tools is active.
      if (drawingState.sketchState.ui && drawingState.sketchState.ui.moreBtn && !drawingState.sketchState.ui.openPop) {
        drawingState.sketchState.ui.moreBtn.setAttribute('aria-pressed', (toolId === 'marker' || toolId === 'eraser') ? 'true' : 'false');
      }
    }
    if (toolId !== 'select') drawingState.sketchState.selectedElements = [];
    if (drawingState.sketchState.ui && drawingState.sketchState.ui.moreBtn && toolId === 'room' && !drawingState.sketchState.ui.openPop) drawingState.sketchState.ui.moreBtn.setAttribute('aria-pressed', 'true');
    dock.refreshStyleBar();
    updateCursor();
    hints.updateHint();
    if (drawingState.sketchState.ctx) painting.render();
  }

  function updateCursor() {
    var cursor = 'crosshair';
    if (drawingState.sketchState.tool === 'select') cursor = drawingState.sketchState.hoveredElement ? 'move' : 'default';
    else if (drawingState.sketchState.tool === 'text') cursor = 'text';
    else if (drawingState.sketchState.tool === 'eraser') cursor = 'pointer';
    else if (drawingState.sketchState.tool === 'room') cursor = 'ns-resize';
    if (drawingState.sketchState.canvas) drawingState.sketchState.canvas.style.cursor = cursor;
  }

  return {
    cancelGesture: cancelGesture,
    setupEventListeners: setupEventListeners,
    constrain: constrain,
    getCanvasPos: getCanvasPos,
    setTool: setTool
  };
});
