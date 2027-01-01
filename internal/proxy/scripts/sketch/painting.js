// Painting the canvas.
window.__devtool_part('sketch/painting', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/tool-set', 'sketch/text-font',
  'sketch/rough-lines', 'sketch/sketch-elements', 'sketch/dock', 'sketch/page-room'
], function(
  inkColors, drawingState, toolSet, textFont, roughLines, sketchElements, dock, pageRoom
) {
  'use strict';

  
  function render() {
    var ctx = drawingState.sketchState.ctx;
    var canvas = drawingState.sketchState.canvas;
    if (!ctx || !canvas) return;
    var dpr = drawingState.sketchState.dpr || 1;
    if (ctx.setTransform) ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var w = canvas.width / dpr, h = canvas.height / dpr;

    // Background: 'none' leaves the real page showing; 'capture' draws the
    // captured page (optionally inverted) under a wash; 'solid' is a wash.
    var op = drawingState.sketchState.backgroundOpacity;
    if (drawingState.sketchState.backgroundMode === 'capture' && drawingState.sketchState.backgroundImage) {
      if (drawingState.sketchState.invertBackground) {
        ctx.save();
        ctx.filter = 'invert(1) hue-rotate(180deg)';
        ctx.drawImage(drawingState.sketchState.backgroundImage, 0, 0, w, h);
        ctx.restore();
      } else {
        ctx.drawImage(drawingState.sketchState.backgroundImage, 0, 0, w, h);
      }
      if (op > 0) {
        ctx.fillStyle = drawingState.sketchState.invertBackground ? 'rgba(0, 0, 0, ' + op + ')' : 'rgba(255, 255, 255, ' + op + ')';
        ctx.fillRect(0, 0, w, h);
      }
    } else if (drawingState.sketchState.backgroundMode === 'solid') {
      ctx.fillStyle = drawingState.sketchState.invertBackground ? 'rgba(0, 0, 0, ' + op + ')' : 'rgba(255, 255, 255, ' + op + ')';
      ctx.fillRect(0, 0, w, h);
    }

    // Dot grid: opt-in only (More > Grid, or G).
    if (drawingState.sketchState.showGrid) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
      for (var x = 0; x < w; x += 20) {
        for (var y = 0; y < h; y += 20) {
          ctx.beginPath();
          ctx.arc(x, y, 1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    var halo = inkColors.pageBackgroundColor();
    drawingState.sketchState.elements.forEach(function(el) { drawElement(ctx, el, { haloColor: halo }); });

    if (drawingState.sketchState.roomDrag && drawingState.sketchState.roomDrag.shape) drawElement(ctx, drawingState.sketchState.roomDrag.shape, { haloColor: halo });

    // The shape being drawn: full ink (direct manipulation never fades),
    // plus the arrow's open tail so the start is visible.
    if (drawingState.sketchState.currentElement) {
      var cur = drawingState.sketchState.currentElement;
      drawElement(ctx, cur, { haloColor: halo });
      if (cur.type === 'arrow' || cur.type === 'line') {
        ctx.save();
        ctx.lineWidth = 2;
        ctx.strokeStyle = cur.strokeColor;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cur.x, cur.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    drawGuides(ctx);

    if (drawingState.sketchState.selectionBox) {
      var box = sketchElements.normalizeRect(drawingState.sketchState.selectionBox);
      var ch = inkColors.chrome();
      ctx.save();
      ctx.strokeStyle = ch.accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 5]);
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = ch.accent;
      ctx.fillRect(box.x, box.y, box.width, box.height);
      ctx.restore();
    }

    drawingState.sketchState.selectedElements.forEach(function(el) { drawSelectionHandles(ctx, el); });
    dock.refreshHistoryButtons();
  }

  // drawGuides: 1px alignment guides and gap pills (never exported).
  function drawGuides(ctx) {
    if (!drawingState.sketchState.guides.length && !drawingState.sketchState.pills.length) return;
    var ch = inkColors.chrome();
    ctx.save();
    ctx.strokeStyle = ch.accent;
    ctx.lineWidth = 1;
    drawingState.sketchState.guides.forEach(function(g) {
      ctx.beginPath();
      ctx.moveTo(Math.round(g.x1) + 0.5, Math.round(g.y1) + 0.5);
      ctx.lineTo(Math.round(g.x2) + 0.5, Math.round(g.y2) + 0.5);
      ctx.stroke();
    });
    ctx.font = '600 12px ' + textFont.SANS_FAMILY;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawingState.sketchState.pills.forEach(function(p) {
      if (p.line) {
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(p.line[0], p.line[1]);
        ctx.lineTo(p.line[2], p.line[3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      var tw = (ctx.measureText(p.text).width || 14) + 10;
      roughLines.roundRectPath(ctx, p.x - tw / 2, p.y - 9, tw, 18, 9);
      ctx.fillStyle = ch.accent;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(p.text, p.x, p.y + 0.5);
    });
    ctx.restore();
  }

  // Ink types get a halo pass in the page's own background colour under
  // them, so a stroke or a word stays legible where it crosses page text,
  // on light and dark pages alike, in the canvas and in the exported PNG.
  var HALO_TYPES = { rectangle: 1, ellipse: 1, line: 1, arrow: 1, freedraw: 1, text: 1, marker: 1 };

  function drawElement(ctx, el, opts) {
    opts = opts || {};
    if (el.type === 'text' && drawingState.sketchState.editingId === el.id) return; // the inline editor shows it
    if (HALO_TYPES[el.type] && opts.halo !== false && !(el.type === 'text' && el.plate)) {
      paintElement(ctx, el, opts, true);
    }
    paintElement(ctx, el, opts, false);
  }

  function paintElement(ctx, el, opts, halo) {
    ctx.save();
    var haloColor = opts.haloColor || inkColors.pageBackgroundColor();
    var ink = halo ? haloColor : el.strokeColor;
    var baseWidth = el.strokeWidth || 2;
    ctx.strokeStyle = ink;
    ctx.fillStyle = halo ? 'transparent' : el.fillColor;
    ctx.lineWidth = baseWidth + (halo ? 4 : 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (halo) ctx.globalAlpha *= 0.85;
    if (opts.ghost) ctx.setLineDash([6, 6]);
    var fill = halo ? 'transparent' : el.fillColor;

    var oldRoughness = drawingState.sketchState.roughness;
    drawingState.sketchState.roughness = el.roughness || 0;
    roughLines.seed(el.id);

    switch (el.type) {
      case 'rectangle':
        roughLines.roughness.rect(ctx, el.x, el.y, el.width, el.height, fill, 6);
        break;

      case 'ellipse':
        roughLines.roughness.ellipse(ctx, el.x + el.width / 2, el.y + el.height / 2,
          Math.abs(el.width / 2), Math.abs(el.height / 2), fill);
        break;

      case 'line':
        roughLines.roughness.line(ctx, el.x, el.y, el.x + el.width, el.y + el.height);
        break;

      case 'arrow':
        drawArrow(ctx, el, halo, ink);
        break;

      case 'marker':
        drawPin(ctx, el, halo, ink);
        break;

      case 'room':
        pageRoom.drawRoom(ctx, el);
        break;

      case 'freedraw':
        drawStroke(ctx, el);
        break;

      case 'text':
        drawText(ctx, el, halo, haloColor);
        break;

      case 'note':
        ctx.setLineDash([]);
        ctx.fillStyle = el.fillColor || '#fff9c4';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        ctx.strokeStyle = '#e0c000';
        ctx.lineWidth = 2;
        roughLines.roughness.rect(ctx, el.x, el.y, el.width, el.height);
        ctx.fillStyle = '#333';
        ctx.font = textFont.textFont(el.fontSize, textFont.HAND_FAMILY);
        wrapText(ctx, el.text, el.x + 10, el.y + 20, el.width - 20, el.fontSize + 4);
        break;

      case 'button':
        ctx.fillStyle = '#f0f0f0';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        roughLines.roughness.rect(ctx, el.x, el.y, el.width, el.height, null, 6);
        ctx.fillStyle = '#333';
        ctx.font = '600 ' + el.fontSize + 'px ' + textFont.SANS_FAMILY;
        ctx.textAlign = 'center';
        ctx.fillText(el.text, el.x + el.width / 2, el.y + el.height / 2 + el.fontSize / 3);
        ctx.textAlign = 'left';
        break;

      case 'input':
        ctx.fillStyle = '#fff';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        roughLines.roughness.rect(ctx, el.x, el.y, el.width, el.height, null, 6);
        ctx.fillStyle = '#999';
        ctx.font = el.fontSize + 'px ' + textFont.SANS_FAMILY;
        ctx.fillText(el.text, el.x + 10, el.y + el.height / 2 + el.fontSize / 3);
        break;

      case 'image':
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        roughLines.roughness.rect(ctx, el.x, el.y, el.width, el.height);
        ctx.strokeStyle = '#ccc';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(el.x, el.y);
        ctx.lineTo(el.x + el.width, el.y + el.height);
        ctx.moveTo(el.x + el.width, el.y);
        ctx.lineTo(el.x, el.y + el.height);
        ctx.stroke();
        ctx.fillStyle = '#999';
        ctx.font = el.fontSize + 'px ' + textFont.SANS_FAMILY;
        ctx.textAlign = 'center';
        ctx.fillText(el.text || 'Image', el.x + el.width / 2, el.y + el.height / 2);
        ctx.textAlign = 'left';
        break;
    }

    drawingState.sketchState.roughness = oldRoughness;
    ctx.restore();
  }

  function drawStroke(ctx, el) {
    if (el.points.length < 2) return;
    var hasPressure = el.points[0].pressure !== undefined && el.points[0].pressure !== 0.5;
    var base = ctx.lineWidth;
    if (hasPressure) {
      for (var i = 1; i < el.points.length; i++) {
        var p0 = el.points[i - 1];
        var p1 = el.points[i];
        // pressure 0 -> 0.3x, 0.5 -> 1x, 1 -> 2x the base width
        var pressureFactor = 0.3 + (p1.pressure || 0.5) * 1.7;
        ctx.lineWidth = (base - (el.strokeWidth || 2)) + (el.strokeWidth || 2) * pressureFactor;
        ctx.beginPath();
        ctx.moveTo(el.x + p0.x, el.y + p0.y);
        ctx.lineTo(el.x + p1.x, el.y + p1.y);
        ctx.stroke();
      }
      return;
    }
    // Uniform width: quadratic curves through segment midpoints smooth the
    // jagged pointer samples.
    var pts = el.points;
    ctx.beginPath();
    ctx.moveTo(el.x + pts[0].x, el.y + pts[0].y);
    for (var j = 1; j < pts.length - 1; j++) {
      var mx = (pts[j].x + pts[j + 1].x) / 2;
      var my = (pts[j].y + pts[j + 1].y) / 2;
      ctx.quadraticCurveTo(el.x + pts[j].x, el.y + pts[j].y, el.x + mx, el.y + my);
    }
    var lp = pts[pts.length - 1];
    ctx.lineTo(el.x + lp.x, el.y + lp.y);
    ctx.stroke();
  }

  // drawText: labels in the UI sans, notes in the hand face. A note over
  // page content sits on a plate (page background, a 14% wash of its ink,
  // a 1px ink keyline) instead of a halo.
  function drawText(ctx, el, halo, haloColor) {
    var size = el.fontSize || 24;
    var family = el.fontFamily || textFont.HAND_FAMILY;
    ctx.setLineDash([]);
    ctx.font = textFont.textFont(size, family);
    ctx.textBaseline = 'middle';
    var lh = textFont.lineHeight(size);
    var cy = el.y + lh / 2;
    if (halo) {
      ctx.lineWidth = 4;
      ctx.strokeText(el.text, el.x, cy);
      return;
    }
    if (el.plate) {
      var w = el.width || (ctx.measureText(el.text).width || 40);
      var ink = inkColors.hexToRgb(el.strokeColor) || { r: 99, g: 102, b: 241 };
      roughLines.roundRectPath(ctx, el.x - 8, el.y - 4, w + 16, lh + 8, 6);
      // Relative to the pass's alpha, so a ghost's plate fades with it.
      var a0 = ctx.globalAlpha;
      ctx.fillStyle = haloColor;
      ctx.globalAlpha = a0 * 0.92;
      ctx.fill();
      ctx.globalAlpha = a0;
      ctx.fillStyle = inkColors.rgba(ink, 0.08);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = inkColors.rgba(ink, 0.6);
      ctx.stroke();
    }
    ctx.fillStyle = el.strokeColor;
    ctx.fillText(el.text, el.x, cy);
  }

  function drawPin(ctx, el, halo, ink) {
    var pinX = el.x, pinY = el.y, pinR = 14, pinH = 8;
    var color = halo ? ink : el.strokeColor;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(pinX, pinY - pinR, pinR, 0, Math.PI * 2);
    ctx.moveTo(pinX - 6, pinY - 4);
    ctx.lineTo(pinX, pinY + pinH);
    ctx.lineTo(pinX + 6, pinY - 4);
    if (halo) { ctx.lineWidth = 4; ctx.stroke(); return; }
    ctx.fillStyle = color;
    ctx.fill();
    var rgb = inkColors.hexToRgb(color);
    ctx.fillStyle = rgb && inkColors.luminance(rgb) > 0.6 ? '#111827' : '#ffffff';
    ctx.font = '700 13px ' + textFont.SANS_FAMILY;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(el.text, pinX, pinY - pinR);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // drawArrow draws from the tail (x, y: where the drag began) to the head
  // (x + width, y + height: where it ended). The head scales with the
  // stroke (4.5x, at least 14px) so direction reads at a glance.
  function drawArrow(ctx, el, halo, ink) {
    var x1 = el.x, y1 = el.y, x2 = el.x + el.width, y2 = el.y + el.height;
    var angle = Math.atan2(y2 - y1, x2 - x1);
    var headLen = Math.max(14, (el.strokeWidth || 2) * 4.5);
    var headAngle = Math.PI / 7;
    // Stop the shaft inside the head so a thick line does not poke through.
    var shaftEnd = Math.max(0, Math.hypot(x2 - x1, y2 - y1) - headLen * 0.6);
    roughLines.roughness.line(ctx, x1, y1, x1 + Math.cos(angle) * shaftEnd, y1 + Math.sin(angle) * shaftEnd);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - headAngle), y2 - headLen * Math.sin(angle - headAngle));
    ctx.lineTo(x2 - headLen * Math.cos(angle + headAngle), y2 - headLen * Math.sin(angle + headAngle));
    ctx.closePath();
    if (halo) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = ink;
      ctx.stroke();
      return;
    }
    ctx.fillStyle = el.strokeColor;
    ctx.fill();
  }

  function wrapText(ctx, text, x, y, maxWidth, lh) {
    var words = String(text || '').split(' ');
    var line = '';
    for (var n = 0; n < words.length; n++) {
      var testLine = line + words[n] + ' ';
      if (ctx.measureText(testLine).width > maxWidth && n > 0) {
        ctx.fillText(line, x, y);
        line = words[n] + ' ';
        y += lh;
      } else {
        line = testLine;
      }
    }
    ctx.fillText(line, x, y);
  }

  // drawSelectionHandles: a 1px accent outline with 8px square handles; an
  // arrow shows its open tail and filled head, each draggable.
  function drawSelectionHandles(ctx, el) {
    var ch = inkColors.chrome();
    ctx.save();
    ctx.strokeStyle = ch.accent;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.fillStyle = ch.surface;

    if (el.type === 'line' || el.type === 'arrow') {
      [{ x: el.x, y: el.y, head: false }, { x: el.x + el.width, y: el.y + el.height, head: true }].forEach(function(h) {
        ctx.beginPath();
        ctx.arc(h.x, h.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = h.head ? ch.accent : ch.surface;
        ctx.fill();
        ctx.stroke();
      });
      ctx.restore();
      return;
    }

    var b = sketchElements.elementBounds(el);
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(b.x - 4) + 0.5, Math.round(b.y - 4) + 0.5, Math.round(b.width + 8), Math.round(b.height + 8));
    if (toolSet.BOXY[el.type]) {
      ctx.lineWidth = 1.5;
      [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].forEach(function(h) {
        ctx.fillRect(h[0] - 4, h[1] - 4, 8, 8);
        ctx.strokeRect(h[0] - 4, h[1] - 4, 8, 8);
      });
    }
    ctx.restore();
  }

  return {
    render: render,
    drawElement: drawElement
  };
});
