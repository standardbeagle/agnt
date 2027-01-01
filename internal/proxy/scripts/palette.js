// Mini Floating Context Palette
// Compact, context-aware floating palette that appears adjacent to the
// selected element. Shows controls relevant to the element type (text /
// image / button / block) and mutates live styles via window.__devtool
// primitives. Additive to the inspect panel — never replaces it.
//
// Selection feed: listens for a 'devtool:palette-show' CustomEvent on
// document. style-editor.js (Inspect) dispatches it on every selection path
// (open, pick, Re-select) so the palette is decoupled from the editor. The palette
// can also be invoked directly via window.__devtool_palette.show(el).
//
// Sizing: 288px wide with one row per control group. Prefers nearby
// space clear of page content. Auto-repositions on scroll/resize. Draggable.
// Dismiss with Escape or click outside; re-shows on next selection.
window.__devtool_part('palette', [
  'palette/shared', 'palette/palette-state', 'palette/element-kind', 'palette/palette-place',
  'palette/palette-card', 'palette/undo', 'palette/selection-events'
], function(
  shared, paletteState, elementKind, palettePlace, paletteCard, undo, selectionEvents
) {
  'use strict';

  try { shared.floating = window.localStorage.getItem(shared.floatKey) === '1'; } catch (e) { /* session only */ }

  // ---------------------------------------------------------------------------
  // Initialise
  // ---------------------------------------------------------------------------
  selectionEvents.attachSelectionListener();
  undo.attachDesignStateListener();

  // Public API
  window.__devtool_palette = {
    show: paletteCard.show,
    hide: paletteCard.hide,
    classifyElement: elementKind.classifyElement,
    controlsForType: elementKind.controlsForType,
    computePosition: palettePlace.computePosition,
    computeMultiPosition: palettePlace.computeMultiPosition,
    getState: function() {
      return {
        active: !!paletteState.state.paletteEl,
        elementType: paletteState.state.elementType,
        userMoved: paletteState.state.userMoved,
        userPos: paletteState.state.userPos,
        undoDepth: shared.undoStack.length
      };
    }
  };
});

window.__devtool_part.start();
