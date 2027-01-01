// The keys of sketch mode, and what Escape does.
window.__devtool_part('sketch/keyboard', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/tool-set', 'sketch/dock', 'sketch/hints',
  'sketch/snapping', 'sketch/history', 'sketch/gestures', 'sketch/painting', 'sketch/session'
], function(
  inkColors, drawingState, toolSet, dock, hints, snapping, history, gestures, painting, session
) {
  'use strict';

  
  function pushEscapeGuard() {
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('sketch:guard', onEscape);
  }

  function escArmed() { return Date.now() < (drawingState.sketchState.escArmedUntil || 0); }

  function armDiscard() {
    var n = drawingState.sketchState.elements.length;
    drawingState.sketchState.escArmedUntil = Date.now() + 2600;
    hints.setHintItems([[null, 'Discard ' + n + (n === 1 ? ' shape?' : ' shapes?')], ['Escape', 'again to discard'], ['Mod+Enter', 'attach']], 'warning');
    clearTimeout(drawingState.sketchState.armTimer);
    drawingState.sketchState.armTimer = setTimeout(function() { if (drawingState.sketchState.isActive) hints.updateHint(); }, 2700);
  }

  // onEscape runs for every Escape while sketch mode is the top surface:
  // finish text, cancel a stroke, clear the selection, then ask once before
  // discarding a drawing. Only the last step leaves the mode.
  function onEscape() {
    if (!drawingState.sketchState.isActive) return;
    var stay = true;
    if (drawingState.sketchState.activeEditor) {
      drawingState.sketchState.activeEditor.commit();
    } else if (drawingState.sketchState.ui && drawingState.sketchState.ui.openPop) {
      dock.hidePopovers();
    } else if (drawingState.sketchState.isDrawing || drawingState.sketchState.currentElement) {
      gestures.cancelGesture();
    } else if (drawingState.sketchState.selectedElements.length) {
      drawingState.sketchState.selectedElements = [];
      snapping.hideTags();
      painting.render();
    } else if (drawingState.sketchState.elements.length && !escArmed()) {
      armDiscard();
    } else {
      stay = false;
    }
    if (stay) pushEscapeGuard();
    else session.close('escape');
  }

  // keyEventOrigin returns the element the key event really came from, looking
  // through any open shadow root (e.target is retargeted to the host).
  function keyEventOrigin(e) {
    try {
      var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path && path.length) return path[0];
    } catch (err) { /* fall through */ }
    return e.target;
  }

  function isTextEntryTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  }

  // Escape and Mod+Enter belong to the mode shell (staged Escape via the
  // overlay stack, Mod+Enter clicks Attach); everything else is here.
  function handleKeyDown(e) {
    if (!drawingState.sketchState.isActive) return;
    // Don't capture keys when editing text. Sketch's own text inputs live in
    // the shadow-root mount, where document.activeElement is the shadow host,
    // so read the real origin of the event from its composed path.
    if (isTextEntryTarget(keyEventOrigin(e))) return;
    var mod = e.ctrlKey || e.metaKey;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (drawingState.sketchState.selectedElements.length > 0) {
        history.deleteSelected();
        e.preventDefault();
      }
    } else if (/^Arrow(Up|Down|Left|Right)$/.test(e.key) && drawingState.sketchState.selectedElements.length) {
      var step = e.shiftKey ? 10 : 1;
      var dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      var dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      history.saveHistory();
      drawingState.sketchState.selectedElements.forEach(function(el) { el.x += dx; el.y += dy; });
      painting.render();
      e.preventDefault();
    } else if (e.key === 'z' && mod) {
      if (e.shiftKey) history.redo(); else history.undo();
      e.preventDefault();
    } else if (e.key === 'y' && mod) {
      history.redo();
      e.preventDefault();
    } else if (e.key === 'c' && mod) {
      history.copySelection();
    } else if (e.key === 'v' && mod) {
      history.pasteClipboard();
    } else if (e.key === 'd' && mod) {
      history.copySelection();
      history.pasteClipboard();
      e.preventDefault();
    } else if (e.key === 'a' && mod) {
      drawingState.sketchState.selectedElements = drawingState.sketchState.elements.slice();
      painting.render();
      e.preventDefault();
    } else if (!mod && !e.altKey) {
      handleShortcutKey(e);
    }
  }

  // handleShortcutKey: single-key tools (V R O A P T M E), ink swatches 1-5,
  // F fill, G grid.
  function handleShortcutKey(e) {
    var key = String(e.key || '').toLowerCase();
    var toolIds = Object.keys(toolSet.TOOL_KEYS);
    for (var i = 0; i < toolIds.length; i++) {
      if (toolSet.TOOL_KEYS[toolIds[i]].toLowerCase() === key) {
        gestures.setTool(toolIds[i]);
        e.preventDefault();
        return;
      }
    }
    if (/^[1-5]$/.test(key)) {
      var sw = inkColors.swatchColors()[parseInt(key, 10) - 1];
      if (sw) dock.setStrokeColor(sw.color);
      e.preventDefault();
    } else if (key === 'f') {
      dock.toggleFill();
      e.preventDefault();
    } else if (key === 'g') {
      drawingState.sketchState.showGrid = !drawingState.sketchState.showGrid;
      dock.refreshStyleBar();
      painting.render();
      e.preventDefault();
    }
  }

  return {
    pushEscapeGuard: pushEscapeGuard,
    escArmed: escArmed,
    armDiscard: armDiscard,
    handleKeyDown: handleKeyDown
  };
});
