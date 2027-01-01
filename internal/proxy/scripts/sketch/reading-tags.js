// The tags that show how a shape is read while it is drawn.
window.__devtool_part('sketch/reading-tags', [
  'sketch/drawing-state', 'sketch/tool-set', 'sketch/sketch-elements', 'sketch/snapping',
  'sketch/page-targets', 'sketch/description'
], function(
  drawingState, toolSet, sketchElements, snapping, pageTargets, description
) {
  'use strict';

  // scheduleLock resolves what the box being drawn will mean, once per
  // animation frame (elementsFromPoint is not free).
  function scheduleLock(b) {
    drawingState.sketchState.lockBox = b;
    if (drawingState.sketchState.lockTimer) return;
    var wait = 40 - (Date.now() - (drawingState.sketchState.lockAt || 0));
    var run = function() {
      drawingState.sketchState.lockTimer = null;
      drawingState.sketchState.lockAt = Date.now();
      if (drawingState.sketchState.lockBox && drawingState.sketchState.isDrawing) showLockFor(drawingState.sketchState.lockBox);
    };
    if (wait <= 0) run();
    else drawingState.sketchState.lockTimer = setTimeout(run, wait);
  }

  // showLockFor tags the box with its meaning and outlines the element it
  // is locked to: "Around div.card “Revenue”" or "New · below …".
  function showLockFor(b, el) {
    var ui = drawingState.sketchState.ui;
    if (!ui || !ui.lock) return;
    var meaning = boxMeaning(b, el);
    placeTag(ui.lock, b.x, b.y, meaning.text);
    if (meaning.around) {
      var r = meaning.around.getBoundingClientRect();
      var o = ui.lockOutline;
      o.style.left = Math.round(r.left - 2) + 'px';
      o.style.top = Math.round(r.top - 2) + 'px';
      o.style.width = Math.round(r.width + 4) + 'px';
      o.style.height = Math.round(r.height + 4) + 'px';
      o.hidden = false;
    } else {
      ui.lockOutline.hidden = true;
    }
  }

  function placeTag(tag, x, y, text) {
    tag.textContent = text;
    tag.hidden = false;
    var top = y - 30;
    if (top < 8) top = y + 8;
    tag.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - 220, x))) + 'px';
    tag.style.top = Math.round(top) + 'px';
  }

  // boxMeaning: the plain-language relation of a box to the page.
  function boxMeaning(b, el) {
    var label = el && el.label ? ' “' + pageTargets.cleanText(el.label, 24) + '”' : '';
    var t = pageTargets.boxTarget(b);
    if (t.around) return { text: 'Around ' + pageTargets.shortName(t.around), around: t.around };
    var holder = pageTargets.containerOf([b]);
    if (holder) return { text: (el && el.type === 'ellipse' ? 'New area' : 'New') + label + ' · inside ' + pageTargets.containerLabel(holder) };
    var n = pageTargets.neighbourOf(b);
    var kind = el && el.type === 'ellipse' ? 'New area' : 'New';
    if (n) return { text: kind + label + ' · ' + n.relation + ' ' + pageTargets.shortName(n.el) };
    return { text: kind + label + ' · on empty page' };
  }

  // showInterpretation: after a shape is drawn (or selected), say once what
  // it means; it steps back on its own.
  function showInterpretation(el) {
    var ui = drawingState.sketchState.ui;
    if (!ui || !ui.lock) return;
    if (el.type === 'arrow' || el.type === 'line') {
      showArrowTag(el, { x: el.x + el.width / 2, y: el.y + el.height / 2 });
    } else if (toolSet.BOXY[el.type]) {
      pageTargets.bindLabels();
      showLockFor(sketchElements.elementBounds(el), el);
    } else {
      return;
    }
    clearTimeout(drawingState.sketchState.interpTimer);
    drawingState.sketchState.interpTimer = setTimeout(function() {
      if (!drawingState.sketchState.isDrawing) snapping.hideLock();
    }, 2400);
  }

  // showArrowTag: "Revenue → Active users" near the arrow.
  function showArrowTag(el, p) {
    var ui = drawingState.sketchState.ui;
    if (!ui || !ui.lock) return;
    var from = description.endpointName(el.x, el.y, el);
    var to = description.endpointName(el.x + el.width, el.y + el.height, el);
    placeTag(ui.lock, Math.min(el.x, el.x + el.width), Math.min(el.y, el.y + el.height), from + ' → ' + to);
    ui.lockOutline.hidden = true;
  }

  // bindArrow records what each end of an arrow is on, at draw time (the
  // describe pass re-checks them).
  function bindArrow(el) {
    var t = pageTargets.endpointTarget(el.x, el.y, el);
    var h = pageTargets.endpointTarget(el.x + el.width, el.y + el.height, el);
    el.bind = { tail: t ? t.name : null, head: h ? h.name : null };
  }

  return {
    scheduleLock: scheduleLock,
    showInterpretation: showInterpretation,
    showArrowTag: showArrowTag,
    bindArrow: bindArrow
  };
});
