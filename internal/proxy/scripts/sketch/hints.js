// The hint beside the dock.
window.__devtool_part('sketch/hints', [
  'sketch/drawing-state', 'sketch/keyboard'
], function(
  drawingState, keyboard
) {
  'use strict';

  function kit() { return window.__devtoolKit || null; }

  
  function createHint(container) {
    var hint = document.createElement('div');
    hint.id = '__devtool-sketch-hint';
    hint.className = 'agnt-hint';
    hint.setAttribute('role', 'status');
    hint.setAttribute('aria-live', 'polite');
    container.appendChild(hint);
    drawingState.sketchState.ui.hint = hint;
    updateHint();
  }

  // positionHint keeps the pill on the bottom edge, above the dock when the
  // dock is down there too.
  function positionHint() {
    var ui = drawingState.sketchState.ui;
    var k = kit();
    if (!ui || !ui.hint || !k) return;
    var ins = k.layout.safeInsets({ gap: 16 });
    var bottom = ins.bottom;
    if (drawingState.sketchState.dockEdge === 'bottom' && drawingState.sketchState.shell) {
      var r = drawingState.sketchState.shell.el.getBoundingClientRect();
      var top = r.height ? r.top : (window.innerHeight - ins.bottom - 44);
      bottom = Math.max(bottom, window.innerHeight - top + 8);
    }
    ui.hint.style.bottom = Math.round(bottom) + 'px';
  }

  var TOOL_HINTS = {
    select: [[null, 'Select · drag to move, corners to resize'], ['Shift', 'nudge 10px with arrows']],
    rectangle: [[null, 'Box · drag to frame an element · double-click one to box it exactly']],
    ellipse: [[null, 'Ellipse · drag to circle an area']],
    arrow: [[null, 'Arrow · drag from where to where']],
    freedraw: [[null, 'Pen · close a loop to circle something'], ['Alt', 'keeps freehand']],
    text: [[null, 'Text · click to write · inside a box it becomes the label']],
    marker: [[null, 'Pin · click to drop a numbered pin']],
    eraser: [[null, 'Eraser · click a mark to remove it']],
    room: [[null, 'Make room · drag a page section down to open space above it, then draw what goes there']]
  };

  function setHintItems(items, tone) {
    var ui = drawingState.sketchState.ui;
    var k = kit();
    if (!ui || !ui.hint) return;
    var hint = ui.hint;
    hint.textContent = '';
    items.forEach(function(it) {
      var item = document.createElement('span');
      item.className = 'agnt-hint-item';
      if (it[0] && k) item.appendChild(k.kbd(it[0]));
      if (it[1]) item.appendChild(document.createTextNode(it[1]));
      hint.appendChild(item);
    });
    if (tone) hint.setAttribute('data-tone', tone); else hint.removeAttribute('data-tone');
    hint.removeAttribute('data-quiet');
    clearTimeout(drawingState.sketchState.hintTimer);
    // Once there is a drawing, the pill steps back after a few seconds; it
    // comes back on the next tool change, attach state or warning.
    if (drawingState.sketchState.elements.length && !tone) {
      drawingState.sketchState.hintTimer = setTimeout(function() {
        if (drawingState.sketchState.ui && drawingState.sketchState.ui.hint) drawingState.sketchState.ui.hint.setAttribute('data-quiet', '');
      }, 4000);
    }
  }

  function updateHint() {
    if (keyboard.escArmed()) return; // the discard question stays until it lapses
    if (drawingState.sketchState.flash && Date.now() < drawingState.sketchState.flash.until) {
      setHintItems(drawingState.sketchState.flash.items, drawingState.sketchState.flash.tone);
      return;
    }
    var n = drawingState.sketchState.elements.length;
    if (!n) {
      setHintItems(TOOL_HINTS[drawingState.sketchState.tool] || TOOL_HINTS.rectangle);
      return;
    }
    var items = [[null, n + (n === 1 ? ' shape' : ' shapes')], ['Mod+Enter', 'attach'], ['Escape', 'exit']];
    if (drawingState.sketchState.snap && /^(rectangle|ellipse|arrow|select)$/.test(drawingState.sketchState.tool)) items.push(['Alt', 'free']);
    setHintItems(items);
  }

  function flashHint(items, ms, tone) {
    drawingState.sketchState.flash = { items: items, until: Date.now() + (ms || 1800), tone: tone || null };
    setHintItems(items, tone);
    clearTimeout(drawingState.sketchState.flashTimer);
    drawingState.sketchState.flashTimer = setTimeout(function() { drawingState.sketchState.flash = null; if (drawingState.sketchState.isActive) updateHint(); }, ms || 1800);
  }

  return {
    createHint: createHint,
    positionHint: positionHint,
    setHintItems: setHintItems,
    updateHint: updateHint,
    flashHint: flashHint
  };
});
