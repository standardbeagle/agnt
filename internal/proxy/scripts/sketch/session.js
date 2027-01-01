// Opening and closing sketch mode, and attaching or sending the sketch.
window.__devtool_part('sketch/session', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/tool-set', 'sketch/text-font', 'sketch/dock',
  'sketch/hints', 'sketch/snapping', 'sketch/gestures', 'sketch/keyboard', 'sketch/page-room',
  'sketch/painting', 'sketch/page-targets', 'sketch/description', 'sketch/picture', 'sketch/compare'
], function(
  inkColors, drawingState, toolSet, textFont, dock, hints, snapping, gestures, keyboard, pageRoom,
  painting, pageTargets, description, picture, compare
) {
  'use strict';

  var core = window.__devtool_core;
  function kit() { return window.__devtoolKit || null; }

  
  function init() {
    if (drawingState.sketchState.container) return;
    var k = kit();
    if (!k || !k.modeShell) {
      // The kit loads before sketch in every bundle; without it there is no
      // dock to draw with. Say so where the user is looking.
      console.error('[DevTool] sketch: the UI kit (window.__devtoolKit) is missing; sketch mode cannot open');
      if (window.__devtool_toast && window.__devtool_toast.error) {
        window.__devtool_toast.error('Sketch mode could not open: agnt\'s UI kit did not load on this page.');
      }
      return;
    }
    // Theme-aware default ink — only while the factory default is untouched,
    // so a user's saved/chosen color is never overridden.
    if (drawingState.sketchState.strokeColor === inkColors.STROKE_ON_LIGHT_BG) {
      drawingState.sketchState.strokeColor = inkColors.defaultStrokeForPage();
    }
    if (drawingState.sketchState.attached) {
      drawingState.sketchState.attached = false;
      drawingState.sketchState.sketchId = null;
      drawingState.sketchState.elements = [];
      drawingState.sketchState.selectedElements = [];
      drawingState.sketchState.history = [];
      drawingState.sketchState.historyIndex = -1;
      drawingState.sketchState.blankPage = null;
    }
    if (!drawingState.sketchState.sketchId) drawingState.sketchState.sketchId = 'sk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    textFont.loadHandFont(drawingState.sketchState);
    compare.hideGhost(true);
    initSketchUI();
    // Warm html2canvas now: attaching composites the page under the sketch,
    // and the first load should not land on that click.
    if (typeof html2canvas === 'undefined' && typeof window.__devtool_ensureHtml2canvas === 'function') {
      try {
        window.__devtool_ensureHtml2canvas().then(null, function() {
          console.warn('[DevTool] html2canvas unavailable: sketches will attach without the page underneath');
        });
      } catch (e) { /* loader threw synchronously — attach falls back the same way */ }
    }
  }

  function initSketchUI() {
    var container = document.createElement('div');
    container.id = '__devtool-sketch';
    drawingState.sketchState.container = container;
    drawingState.sketchState.ui = {};

    var style = document.createElement('style');
    style.id = '__devtool-sketch-styles';
    style.textContent = dock.sheet();
    container.appendChild(style);

    var canvas = document.createElement('canvas');
    canvas.id = '__devtool-sketch-canvas';
    drawingState.sketchState.canvas = canvas;
    drawingState.sketchState.ctx = canvas.getContext('2d');
    dock.sizeCanvas();
    container.appendChild(canvas);

    // Live tags over the canvas.
    var ui = drawingState.sketchState.ui;
    ui.readout = dock.tagEl('readout', '__devtool-sketch-readout');
    ui.lock = dock.tagEl('lock', '__devtool-sketch-lock');
    ui.lockOutline = document.createElement('div');
    ui.lockOutline.className = 'sk-lock';
    ui.lockOutline.id = '__devtool-sketch-lock-outline';
    ui.lockOutline.hidden = true;
    container.appendChild(ui.lockOutline);
    container.appendChild(ui.readout);
    container.appendChild(ui.lock);

    // Mount into the devtool shadow root when available (style isolation);
    // fullscreen canvas + pointer events work identically in an open shadow
    // root because events are composed and coordinates are viewport-based.
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    mount.appendChild(container);

    dock.createToolbar(container);
    hints.createHint(container);
    gestures.setupEventListeners();

    drawingState.sketchState.isActive = true;
    pageRoom.applyPreview();
    gestures.setTool(drawingState.sketchState.tool || 'rectangle');
    dock.refreshStyleBar();
    dock.placeDock();
    painting.render();
    console.log('[DevTool] Sketch mode activated');
  }

  function setBackgroundMode(mode) {
    drawingState.sketchState.backgroundMode = mode;
    if (mode === 'capture' && !drawingState.sketchState.backgroundImage) {
      picture.capturePageBackground();
    } else {
      painting.render();
    }
  }

  function handleResize() {
    if (!drawingState.sketchState.canvas) return;
    dock.sizeCanvas();
    dock.hidePopovers();
    dock.placeDock(drawingState.sketchState.dockForced || null);
    painting.render();
  }

  // edit() reopens sketch mode with the last attached shapes, so a sketch
  // can be adjusted and attached again (it replaces its chip when the panel
  // still holds it).
  function edit() {
    var rec = compare.readGhostRecord() || compare.ghostState.record;
    compare.dismissCompare();
    if (drawingState.sketchState.isActive) return true;
    init();
    if (!drawingState.sketchState.isActive) return false;
    if (rec) {
      var dx = rec.sx - (window.scrollX || 0), dy = rec.sy - (window.scrollY || 0);
      var els = JSON.parse(JSON.stringify(rec.elements || []));
      els.forEach(function(el) { el.x += dx; el.y += dy; });
      drawingState.sketchState.sketchId = rec.id || drawingState.sketchState.sketchId;
      picture.fromJSON({ version: 1, elements: els });
    }
    return true;
  }

  // ==========================================================================
  // ATTACH / CLOSE
  // ==========================================================================

  // defaultAttach is used when no panel wired a callback (an edit started
  // from the compare pill after a reload): it hands the sketch to the panel
  // through the indicator bridge, or says why it cannot.
  function defaultAttach(data) {
    var ind = window.__devtool_indicator;
    if (ind && typeof ind.addAttachment === 'function') {
      ind.addAttachment('sketch', {
        label: 'Sketch · ' + data.elementCount + (data.elementCount === 1 ? ' shape' : ' shapes'),
        summary: data.summary,
        elements: data.sketch.elements,
        elementCount: data.elementCount,
        shapes: data.shapes,
        labels: data.labels,
        caption: data.caption,
        sketch: data.sketch,
        sketchId: data.sketchId,
        image: data.image,
        imageKind: data.imageKind,
        thumbnail: data.thumbnail
      });
      if (typeof ind.togglePanel === 'function') ind.togglePanel(true);
      return;
    }
    console.warn('[DevTool] sketch: no agnt panel on this page to attach the sketch to');
    if (window.__devtool_toast && window.__devtool_toast.warning) {
      window.__devtool_toast.warning('Sketch not attached: the agnt panel is not available on this page.');
    }
  }

  // Called by Attach (Mod+Enter). The onSave callback (set by the indicator)
  // receives, synchronously:
  //   sketch       toJSON(), elements annotated with target/from/to/label/note
  //   image        PNG of the sketch alone on the page's background colour
  //   imageKind    'sketch'
  //   thumbnail    chip-sized PNG of the marked region (preview: whole view)
  //   summary      readable digest of the shapes and what each means
  //   shapes       the digest's clauses, in order
  //   labels       the words written on the sketch, in drawing order
  //   caption      "Paid, Pending, Invoiced · 3 boxes" for a chip's 2nd line
  //   elementCount
  //   sketchId     stable across edit(): a re-attach replaces the old chip
  //   captureState 'capturing' until compose() reports
  //   compose(cb)  starts the composite: cb({image, thumbnail, imageKind:
  //                'page' | 'sketch', captureState: 'page' | 'shapes-only',
  //                error}) with the sketch drawn over a capture of the page.
  //                On failure imageKind stays 'sketch' and error says why.
  // The overlay closes first so the page capture never contains it.
  function saveAndClose() {
    if (drawingState.sketchState.activeEditor) drawingState.sketchState.activeEditor.commit();
    if (drawingState.sketchState.elements.length === 0) {
      close('empty');
      return;
    }

    var digest = description.describeSketch();
    var sketchData = picture.toJSON();
    var elements = JSON.parse(JSON.stringify(drawingState.sketchState.elements));
    var width = window.innerWidth;
    var height = window.innerHeight;
    var snapshot = drawingState.sketchState.backgroundMode === 'capture' ? drawingState.sketchState.backgroundImage : null;
    var plain = picture.renderSketchImage(elements, width, height, null);
    var sketchId = drawingState.sketchState.sketchId;
    var record = compare.buildGhostRecord(elements);
    compare.writeGhostRecord(record);
    compare.ghostState.record = record;
    var boxy = drawingState.sketchState.elements.filter(function(el) { return toolSet.BOXY[el.type]; });
    var boxes = boxy.length;
    var caption = (digest.labels.length ? digest.labels.slice(0, 4).join(', ') + (digest.labels.length > 4 ? '…' : '') + ' · ' : '') +
      (boxes ? boxes + ' ' + (boxes === 1 ? pageTargets.shapeKind(boxy[0]) : pageTargets.groupNoun(boxy).noun) : elements.length + (elements.length === 1 ? ' mark' : ' marks'));
    var cb = window.__devtool_sketch.onSave || window.__devtool_sketch.attachHandler || defaultAttach;
    window.__devtool_sketch.onSave = null; // one-shot

    // A moved section or a blank page stays as drawn until the picture of
    // the page is taken, so the image matches the summary; then (or after
    // 15s if nobody asks for the picture) the page goes back.
    var held = pageRoom.hasPreview();
    drawingState.sketchState.holdPreview = held;
    close('attach');
    drawingState.sketchState.holdPreview = false;
    var released = false;
    var release = function() {
      if (released) return;
      released = true;
      clearTimeout(holdTimer);
      if (!drawingState.sketchState.isActive) pageRoom.revertPreview();
    };
    var holdTimer = held ? setTimeout(release, 15000) : null;

    cb({
      sketch: sketchData,
      image: plain.image,
      imageKind: 'sketch',
      thumbnail: plain.thumbnail,
      preview: plain.preview,
      summary: digest.summary,
      shapes: digest.items,
      labels: digest.labels,
      caption: caption,
      elementCount: elements.length,
      sketchId: sketchId,
      captureState: 'capturing',
      compose: function(deliver) {
        var hand = function(under, reason) {
          var out;
          try {
            out = under ? picture.renderSketchImage(elements, width, height, under) : null;
          } catch (err) {
            // A tainted capture cannot be exported; say so instead of sending nothing.
            out = null;
            reason = 'composite export failed: ' + (err && err.message || err);
          }
          if (held) release();
          if (out) {
            deliver({ image: out.image, thumbnail: out.thumbnail, preview: out.preview, imageKind: 'page', captureState: 'page', error: '' });
          } else {
            console.warn('[DevTool] Sketch attached without the page underneath: ' + reason);
            deliver({ image: plain.image, thumbnail: plain.thumbnail, preview: plain.preview, imageKind: 'sketch', captureState: 'shapes-only', error: reason });
          }
        };
        if (snapshot) hand(snapshot, '');
        else picture.capturePageForComposite(hand);
      }
    });
    // toJSON() keeps answering with the attached drawing (agents read it
    // after the panel message lands); the next open starts a fresh one, and
    // edit() brings this one back.
    drawingState.sketchState.attached = true;
  }

  // Legacy: send directly to server (kept for backwards compatibility)
  function saveAndSend() {
    var sketchData = picture.toJSON();
    var imageData = picture.toDataURL();
    core.send('sketch', {
      timestamp: Date.now(),
      sketch: sketchData,
      image: imageData,
      element_count: drawingState.sketchState.elements.length
    });
    close();
  }

  function close(reason) {
    if (drawingState.sketchState.activeEditor && reason !== 'escape') {
      try { drawingState.sketchState.activeEditor.commit(); } catch (e) { /* editor gone */ }
    }
    drawingState.sketchState.activeEditor = null;
    snapping.hideTags();
    dock.hidePopovers();
    clearTimeout(drawingState.sketchState.hintTimer);
    clearTimeout(drawingState.sketchState.flashTimer);
    clearTimeout(drawingState.sketchState.armTimer);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('sketch:guard');
    var shell = drawingState.sketchState.shell;
    drawingState.sketchState.shell = null;
    if (shell && shell.isOpen()) shell.close(reason === 'escape' ? 'escape' : 'api');

    if (drawingState.sketchState.container && drawingState.sketchState.container.parentNode) {
      drawingState.sketchState.container.parentNode.removeChild(drawingState.sketchState.container);
    }
    document.removeEventListener('keydown', keyboard.handleKeyDown);
    window.removeEventListener('resize', handleResize);
    drawingState.sketchState.roomDrag = null;
    // The page goes back as it was, except while an attach is still
    // capturing it (saveAndClose reverts once the picture is taken).
    if (!drawingState.sketchState.holdPreview) pageRoom.revertPreview();

    drawingState.sketchState.container = null;
    drawingState.sketchState.canvas = null;
    drawingState.sketchState.ctx = null;
    drawingState.sketchState.backgroundImage = null;
    drawingState.sketchState.toolbar = null;
    drawingState.sketchState.ui = null;
    drawingState.sketchState.editingId = null;
    drawingState.sketchState.escArmedUntil = 0;
    drawingState.sketchState.isDrawing = false;
    drawingState.sketchState.currentElement = null;
    drawingState.sketchState.snapCache = null;
    drawingState.sketchState.isActive = false;
    textFont.releaseHandFont(drawingState.sketchState);
    if (reason === 'escape' || reason === 'button') {
      // Discarded on purpose: the next open starts clean.
      drawingState.sketchState.elements = [];
      drawingState.sketchState.selectedElements = [];
      drawingState.sketchState.history = [];
      drawingState.sketchState.historyIndex = -1;
      drawingState.sketchState.sketchId = null;
      drawingState.sketchState.blankPage = null;
    }
    console.log('[DevTool] Sketch mode deactivated');
  }

  function toggle() {
    if (drawingState.sketchState.isActive) close();
    else init();
  }

  return {
    init: init,
    setBackgroundMode: setBackgroundMode,
    handleResize: handleResize,
    edit: edit,
    saveAndClose: saveAndClose,
    saveAndSend: saveAndSend,
    close: close,
    toggle: toggle
  };
});
