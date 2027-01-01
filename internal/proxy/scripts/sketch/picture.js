// The sketch as JSON and as an image, over a capture of the page.
window.__devtool_part('sketch/picture', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/sketch-elements', 'sketch/dock',
  'sketch/text-editing', 'sketch/page-room', 'sketch/painting', 'sketch/page-targets'
], function(
  inkColors, drawingState, sketchElements, dock, textEditing, pageRoom, painting, pageTargets
) {
  'use strict';

  // Capture current page into sketchState.backgroundImage (More > Snapshot).
  function capturePageBackground(onDone) {
    if (typeof html2canvas === 'undefined') {
      if (typeof window.__devtool_ensureHtml2canvas === 'function') {
        window.__devtool_ensureHtml2canvas().then(function() {
          capturePageBackground(onDone);
        }, function() {
          console.warn('[DevTool] html2canvas not available');
          if (onDone) onDone(false);
        });
      } else {
        console.warn('[DevTool] html2canvas not available');
        if (onDone) onDone(false);
      }
      return;
    }
    var container = drawingState.sketchState.container;
    var prevDisplay = container ? container.style.display : '';
    if (container) container.style.display = 'none';
    html2canvas(document.body, {
      scale: 1, useCORS: true, allowTaint: true, logging: false,
      width: window.innerWidth, height: window.innerHeight, x: window.scrollX, y: window.scrollY
    }).then(function(bgCanvas) {
      drawingState.sketchState.backgroundImage = bgCanvas;
      if (container) container.style.display = prevDisplay;
      painting.render();
      if (onDone) onDone(true);
    }).catch(function(err) {
      console.warn('[DevTool] Background capture failed:', err);
      if (container) container.style.display = prevDisplay;
      if (onDone) onDone(false);
    });
  }

  // ==========================================================================
  // EXPORT / IMPORT
  // ==========================================================================

  // elementsWithPending: the drawing plus the text still being typed. Text
  // commits on Enter, Escape, blur or the next click; a reader that runs in
  // between (an agent's toJSON(), a capture script that typed and read back)
  // must still see the words, marked pending: true, not lose them. Reading
  // never commits or closes the editor.
  function elementsWithPending() {
    var ed = drawingState.sketchState.activeEditor;
    var p = null;
    try { p = ed && ed.preview ? ed.preview() : null; } catch (e) { p = null; }
    if (!p) return drawingState.sketchState.elements;
    if (p.add) return drawingState.sketchState.elements.concat([p.add]);
    return drawingState.sketchState.elements.map(function(el) { return el === p.replace ? p.with : el; });
  }

  function toJSON() {
    return {
      version: 1,
      timestamp: Date.now(),
      elements: elementsWithPending(),
      viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: window.scrollX || 0, scrollY: window.scrollY || 0 },
      page: drawingState.sketchState.blankPage ? { mode: 'new-page', layout: drawingState.sketchState.blankPage.path, content: drawingState.sketchState.blankPage.selector } : null,
      settings: {
        strokeColor: drawingState.sketchState.strokeColor,
        fillColor: drawingState.sketchState.fillColor,
        strokeWidth: drawingState.sketchState.strokeWidth,
        roughness: drawingState.sketchState.roughness,
        fontSize: drawingState.sketchState.fontSize
      }
    };
  }

  function fromJSON(data) {
    if (data.version !== 1) {
      console.warn('[DevTool Sketch] Unknown version:', data.version);
    }
    drawingState.sketchState.elements = data.elements || [];
    // A loaded drawing starts a fresh history: undo must not restore the
    // drawing it replaced, and a selection of replaced elements is stale.
    drawingState.sketchState.history = [];
    drawingState.sketchState.historyIndex = -1;
    drawingState.sketchState.selectedElements = [];
    if (data.settings) {
      drawingState.sketchState.strokeColor = data.settings.strokeColor || drawingState.sketchState.strokeColor;
      drawingState.sketchState.fillColor = data.settings.fillColor || drawingState.sketchState.fillColor;
      drawingState.sketchState.strokeWidth = data.settings.strokeWidth || drawingState.sketchState.strokeWidth;
      drawingState.sketchState.roughness = data.settings.roughness !== undefined ? data.settings.roughness : drawingState.sketchState.roughness;
      drawingState.sketchState.fontSize = data.settings.fontSize || drawingState.sketchState.fontSize;
    }
    if (drawingState.sketchState.isActive) pageRoom.applyRooms();
    textEditing.remeasureText();
    dock.refreshStyleBar();
    painting.render();
  }

  function toDataURL() {
    return drawingState.sketchState.canvas.toDataURL('image/png');
  }

  // sketchBounds: the box around every element (plus stroke), or null.
  function sketchBounds(elements) {
    var b = null;
    elements.forEach(function(el) {
      var e = sketchElements.elementBounds(el);
      var pad = (el.strokeWidth || 2) + (el.type === 'marker' ? 30 : 4);
      var x1 = e.x - pad, y1 = e.y - pad - (el.type === 'marker' ? 10 : 0), x2 = e.x + e.width + pad, y2 = e.y + e.height + pad;
      if (!b) b = { x1: x1, y1: y1, x2: x2, y2: y2 };
      else { b.x1 = Math.min(b.x1, x1); b.y1 = Math.min(b.y1, y1); b.x2 = Math.max(b.x2, x2); b.y2 = Math.max(b.y2, y2); }
    });
    return b ? { x: b.x1, y: b.y1, width: b.x2 - b.x1, height: b.y2 - b.y1 } : null;
  }

  // renderSketchImage draws the elements (no grid, no selection, no editor
  // chrome) over `under` (a canvas/image of the page) or over the page's
  // background colour, and returns {image, thumbnail, crop} PNG data URLs.
  // crop is the marked region only (with air), sized for a chip: it reads
  // at 56×36 where a whole-viewport thumbnail is a dark smear.
  function renderSketchImage(elements, width, height, under) {
    var off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    var ctx = off.getContext('2d');
    var bg = inkColors.pageBackgroundColor();
    if (under) {
      ctx.drawImage(under, 0, 0, width, height);
    } else {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
    }
    var prevEditing = drawingState.sketchState.editingId;
    drawingState.sketchState.editingId = null;
    elements.forEach(function(el) { painting.drawElement(ctx, el, { haloColor: bg }); });
    drawingState.sketchState.editingId = prevEditing;
    var thumb = null, crop = null;
    try {
      var tw = Math.min(320, width);
      var th = Math.max(1, Math.round(height * tw / width));
      var tc = document.createElement('canvas');
      tc.width = tw;
      tc.height = th;
      tc.getContext('2d').drawImage(off, 0, 0, tw, th);
      thumb = tc.toDataURL('image/png');
    } catch (e) { thumb = null; }
    try {
      var sb = sketchBounds(elements);
      if (sb) {
        // 14:9 like the chip, with 24px of air, clamped to the canvas.
        var air = 24;
        var cx = sb.x + sb.width / 2, cy = sb.y + sb.height / 2;
        var cw = sb.width + air * 2, chh = sb.height + air * 2;
        if (cw / chh > 14 / 9) chh = cw * 9 / 14; else cw = chh * 14 / 9;
        cw = Math.min(cw, width); chh = Math.min(chh, height);
        var sx = Math.max(0, Math.min(width - cw, cx - cw / 2));
        var sy = Math.max(0, Math.min(height - chh, cy - chh / 2));
        var cc = document.createElement('canvas');
        cc.width = 224;
        cc.height = 144;
        cc.getContext('2d').drawImage(off, sx, sy, cw, chh, 0, 0, 224, 144);
        crop = cc.toDataURL('image/png');
      }
    } catch (e) { crop = null; }
    return { image: off.toDataURL('image/png'), thumbnail: crop || thumb, preview: thumb, crop: crop };
  }

  // capturePageForComposite snapshots the visible page with html2canvas,
  // leaving out agnt's own UI. done(canvas | null, reason).
  function capturePageForComposite(done) {
    var settled = false;
    var finish = function(c, reason) { if (!settled) { settled = true; done(c, reason); } };
    var timer = setTimeout(function() { finish(null, 'page capture timed out'); }, 8000);
    var run = function() {
      if (typeof html2canvas === 'undefined') { clearTimeout(timer); finish(null, 'html2canvas unavailable'); return; }
      try {
        html2canvas(document.body, {
          scale: 1, useCORS: true, allowTaint: true, logging: false,
          width: window.innerWidth, height: window.innerHeight, x: window.scrollX, y: window.scrollY,
          ignoreElements: function(n) { return pageTargets.isOwnNode(n); }
        }).then(function(c) { clearTimeout(timer); finish(c, ''); },
          function(err) { clearTimeout(timer); finish(null, 'page capture failed: ' + (err && err.message || err)); });
      } catch (err) {
        clearTimeout(timer);
        finish(null, 'page capture failed: ' + (err && err.message || err));
      }
    };
    if (typeof html2canvas === 'undefined' && typeof window.__devtool_ensureHtml2canvas === 'function') {
      window.__devtool_ensureHtml2canvas().then(run, function() { clearTimeout(timer); finish(null, 'html2canvas unavailable'); });
    } else {
      run();
    }
  }

  return {
    capturePageBackground: capturePageBackground,
    toJSON: toJSON,
    fromJSON: fromJSON,
    toDataURL: toDataURL,
    renderSketchImage: renderSketchImage,
    capturePageForComposite: capturePageForComposite
  };
});
