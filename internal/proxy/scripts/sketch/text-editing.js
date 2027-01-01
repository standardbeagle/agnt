// Writing and editing text on the canvas.
window.__devtool_part('sketch/text-editing', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/tool-set', 'sketch/text-font',
  'sketch/sketch-elements', 'sketch/reading-tags', 'sketch/history', 'sketch/gestures',
  'sketch/painting', 'sketch/page-targets'
], function(
  inkColors, drawingState, toolSet, textFont, sketchElements, readingTags, history, gestures, painting,
  pageTargets
) {
  'use strict';

  // Double-click: edit a text, or with the Box/Ellipse tool box the page
  // element under the pointer exactly.
  function handleDoubleClick(e) {
    var pos = gestures.getCanvasPos(e);
    var hit = sketchElements.hitTest(pos);
    if (hit && (hit.type === 'text' || hit.type === 'note' || hit.type === 'button' || hit.type === 'input')) {
      editElementText(hit, pos);
      return;
    }
    if (drawingState.sketchState.tool === 'rectangle' || drawingState.sketchState.tool === 'ellipse') {
      var target = pageTargets.pointTarget(pos.x, pos.y);
      if (!target) return;
      var r = target.getBoundingClientRect();
      var pad = drawingState.sketchState.tool === 'ellipse' ? 0 : 6;
      var el = drawingState.sketchState.tool === 'ellipse'
        ? sketchElements.ringAround(r, {})
        : sketchElements.createElement('rectangle', { x: r.left - pad, y: r.top - pad, width: r.width + pad * 2, height: r.height + pad * 2 });
      sketchElements.addElement(el);
      painting.render();
      readingTags.showInterpretation(el);
    }
  }

  // ==========================================================================
  // TEXT
  // ==========================================================================

  // containingBox: the smallest sketch box that holds point (x, y).
  function containingBox(x, y, excludeId) {
    var best = null, area = Infinity;
    drawingState.sketchState.elements.forEach(function(el) {
      if (!toolSet.BOXY[el.type] || el.id === excludeId) return;
      var b = sketchElements.elementBounds(el);
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height && b.width * b.height < area) {
        best = el; area = b.width * b.height;
      }
    });
    return best;
  }

  // inlineTextEditor: a chromeless input in the text's final colour, face,
  // weight and size at the spot it will be drawn: a dashed baseline and the
  // caret, nothing else, so typing looks like writing on the page.
  function inlineTextEditor(x, y, value, size, family, color) {
    var input = document.createElement('input');
    input.type = 'text';
    input.className = '__devtool-sketch-text-input';
    input.value = value || '';
    input.setAttribute('aria-label', 'Sketch text');
    var bg = inkColors.pageBackgroundColor();
    var lh = textFont.lineHeight(size);
    input.style.cssText = [
      'left: ' + x + 'px',
      'top: ' + y + 'px',
      'height: ' + lh + 'px',
      'line-height: ' + lh + 'px',
      'font: ' + textFont.textFont(size, family),
      'color: ' + color,
      'caret-color: ' + color,
      'text-shadow: 0 0 2px ' + bg + ', 0 0 3px ' + bg + ', 0 0 4px ' + bg
    ].join(';');
    input.placeholder = 'Type…';
    var fit = function() {
      var ctx = drawingState.sketchState.ctx;
      var w = 120;
      if (ctx && ctx.measureText) {
        ctx.font = textFont.textFont(size, family);
        w = ctx.measureText(input.value || input.placeholder).width + size * 0.6;
      }
      input.style.width = Math.max(size * 2, Math.ceil(w)) + 'px';
    };
    input.addEventListener('input', fit);
    fit();
    return input;
  }

  function measureTextEl(textEl) {
    var ctx = drawingState.sketchState.ctx;
    if (!ctx) return;
    ctx.font = textFont.textFont(textEl.fontSize, textEl.fontFamily);
    var metrics = ctx.measureText(textEl.text);
    textEl.width = metrics.width;
    textEl.height = textFont.lineHeight(textEl.fontSize);
  }

  function remeasureText() {
    if (!drawingState.sketchState.ctx) return;
    drawingState.sketchState.elements.forEach(function(el) { if (el.type === 'text') measureTextEl(el); });
  }

  // showTextInput: inside a box the text is that box's label (UI sans, the
  // box's ink); elsewhere it is a note (hand face), on a plate when it sits
  // over page content.
  function showTextInput(pos) {
    var box = containingBox(pos.x, pos.y);
    var family = box ? textFont.SANS_FAMILY : textFont.HAND_FAMILY;
    var color = box ? box.strokeColor : drawingState.sketchState.strokeColor;
    var size = drawingState.sketchState.fontSize;
    var top = pos.y - textFont.lineHeight(size) / 2;
    if (box) {
      // A label sits inside its box, clear of the stroke, never on it.
      var bb = sketchElements.elementBounds(box);
      var pad = 8 + (box.strokeWidth || 2) / 2;
      top = Math.max(top, bb.y + pad);
      pos = { x: Math.max(pos.x, bb.x + pad + 4), y: pos.y };
    }
    var input = inlineTextEditor(pos.x, top, '', size, family, color);
    var done = false;
    var pendingId = sketchElements.newId();

    var build = function(text) {
      var textEl = sketchElements.createElement('text', { x: pos.x, y: top, text: text, fontFamily: family, strokeColor: color, fontSize: size });
      textEl.id = pendingId;
      textEl.role = box ? 'label' : 'note';
      if (!box) {
        var under = pageTargets.pointTarget(pos.x, pos.y);
        textEl.plate = !!(under && !pageTargets.isHuge(under));
      }
      measureTextEl(textEl);
      return textEl;
    };

    var commit = function() {
      if (done) return;
      done = true;
      drawingState.sketchState.activeEditor = null;
      var text = input.value.trim();
      if (text) {
        var textEl = build(text);
        sketchElements.addElement(textEl);
        painting.render();
        readingTags.showInterpretation(box || textEl);
      }
      if (input.parentNode) input.parentNode.removeChild(input);
    };
    // preview: the text as it would commit now, for readers (toJSON) that run
    // while the user is still typing; null while the editor is empty.
    var preview = function() {
      var text = input.value.trim();
      if (!text) return null;
      var el = build(text);
      el.pending = true;
      return { add: el };
    };
    input.onblur = commit;
    input.onkeydown = function(e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
    };
    drawingState.sketchState.activeEditor = { commit: commit, input: input, preview: preview };
    drawingState.sketchState.container.appendChild(input);
    input.focus();
  }

  function editElementText(el) {
    var isText = el.type === 'text';
    var input = isText
      ? inlineTextEditor(el.x, el.y, el.text, el.fontSize, el.fontFamily, el.strokeColor)
      : inlineTextEditor(el.x + 10, el.y + 6, el.text, el.fontSize, textFont.SANS_FAMILY, '#1e293b');
    var original = el.text;
    var done = false;
    // The canvas copy of the words hides while the editor shows them in place.
    drawingState.sketchState.editingId = el.id;
    painting.render();

    var commit = function() {
      if (done) return;
      done = true;
      drawingState.sketchState.activeEditor = null;
      drawingState.sketchState.editingId = null;
      if (input.value !== original) {
        history.saveHistory();
        el.text = input.value;
        if (isText) measureTextEl(el);
      }
      if (input.parentNode) input.parentNode.removeChild(input);
      painting.render();
    };
    var preview = function() {
      if (input.value === original) return null;
      var copy = {};
      Object.keys(el).forEach(function(k) { copy[k] = el[k]; });
      copy.text = input.value;
      copy.pending = true;
      return { replace: el, with: copy };
    };
    input.onblur = commit;
    input.onkeydown = function(e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
    };
    drawingState.sketchState.activeEditor = { commit: commit, input: input, preview: preview };
    drawingState.sketchState.container.appendChild(input);
    input.select();
  }

  return {
    handleDoubleClick: handleDoubleClick,
    containingBox: containingBox,
    measureTextEl: measureTextEl,
    remeasureText: remeasureText,
    showTextInput: showTextInput
  };
});
