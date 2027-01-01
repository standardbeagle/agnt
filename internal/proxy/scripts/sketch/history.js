// Undo, redo, copy, paste and clear.
window.__devtool_part('sketch/history', [
  'sketch/drawing-state', 'sketch/sketch-elements', 'sketch/dock', 'sketch/hints', 'sketch/snapping',
  'sketch/page-room', 'sketch/painting'
], function(
  drawingState, sketchElements, dock, hints, snapping, pageRoom, painting
) {
  'use strict';

  function selectAll() {
    drawingState.sketchState.selectedElements = drawingState.sketchState.elements.slice();
    painting.render();
  }

  function deleteSelected() {
    if (!drawingState.sketchState.selectedElements.length) return;
    saveHistory();
    var gone = drawingState.sketchState.selectedElements.map(function(el) { return el.id; });
    drawingState.sketchState.elements = drawingState.sketchState.elements.filter(function(el) { return gone.indexOf(el.id) === -1; });
    drawingState.sketchState.selectedElements = [];
    snapping.hideTags();
    pageRoom.applyRooms();
    painting.render();
  }

  // ==========================================================================
  // HISTORY
  // ==========================================================================
  //
  // Every mutation calls saveHistory() BEFORE it changes the drawing, so the
  // live state is never in the array. history[0..historyIndex] are the states
  // undo returns to (newest last); history[historyIndex+1..] are the states
  // redo returns to (nearest first). Undo and redo each swap the live state
  // with the neighbouring snapshot, so every step moves exactly one state and
  // the state left behind is kept for the opposite direction.
  function saveHistory() {
    drawingState.sketchState.history = drawingState.sketchState.history.slice(0, drawingState.sketchState.historyIndex + 1);
    drawingState.sketchState.history.push(JSON.stringify(drawingState.sketchState.elements));
    drawingState.sketchState.historyIndex = drawingState.sketchState.history.length - 1;
    if (drawingState.sketchState.history.length > 50) {
      drawingState.sketchState.history.shift();
      drawingState.sketchState.historyIndex--;
    }
  }

  function swapLiveWith(index) {
    var live = JSON.stringify(drawingState.sketchState.elements);
    drawingState.sketchState.elements = JSON.parse(drawingState.sketchState.history[index]);
    drawingState.sketchState.history[index] = live;
    drawingState.sketchState.selectedElements = [];
    snapping.hideTags();
    pageRoom.applyRooms();
    painting.render();
  }

  function undo() {
    if (drawingState.sketchState.historyIndex >= 0) {
      swapLiveWith(drawingState.sketchState.historyIndex);
      drawingState.sketchState.historyIndex--;
      dock.refreshHistoryButtons();
    }
  }

  function redo() {
    if (drawingState.sketchState.historyIndex < drawingState.sketchState.history.length - 1) {
      drawingState.sketchState.historyIndex++;
      swapLiveWith(drawingState.sketchState.historyIndex);
      dock.refreshHistoryButtons();
    }
  }

  function copySelection() {
    if (drawingState.sketchState.selectedElements.length > 0) {
      drawingState.sketchState.clipboard = JSON.stringify(drawingState.sketchState.selectedElements);
    }
  }

  function pasteClipboard() {
    if (!drawingState.sketchState.clipboard) return;
    saveHistory();
    var elements = JSON.parse(drawingState.sketchState.clipboard);
    elements.forEach(function(el) {
      el.id = sketchElements.newId();
      el.x += 20;
      el.y += 20;
      drawingState.sketchState.elements.push(el);
    });
    drawingState.sketchState.selectedElements = elements;
    painting.render();
  }

  // clearAll is one undoable step, and says so with an Undo action.
  function clearAll() {
    if (drawingState.sketchState.elements.length === 0) return;
    var n = drawingState.sketchState.elements.length;
    saveHistory();
    drawingState.sketchState.elements = [];
    drawingState.sketchState.selectedElements = [];
    snapping.hideTags();
    pageRoom.applyRooms();
    painting.render();
    var toast = window.__devtool_toast;
    if (toast && toast.show) {
      toast.show({
        type: 'info', key: 'sketch:clear', duration: 5000,
        message: 'Sketch cleared · ' + n + (n === 1 ? ' shape' : ' shapes'),
        actions: [{ label: 'Undo', onClick: function() { if (drawingState.sketchState.isActive) undo(); } }]
      });
    } else {
      hints.flashHint([[null, 'Sketch cleared'], ['Mod+Z', 'undo']], 3000);
    }
  }

  return {
    selectAll: selectAll,
    deleteSelected: deleteSelected,
    saveHistory: saveHistory,
    undo: undo,
    redo: redo,
    copySelection: copySelection,
    pasteClipboard: pasteClipboard,
    clearAll: clearAll
  };
});
