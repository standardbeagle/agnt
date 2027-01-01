// The open palette: its element, its edits and its undo stack.
window.__devtool_part('palette/palette-state', [], function() {
  'use strict';

  // State
  var state = {
    paletteEl: null,
    selectedElement: null,
    selectedElements: [],
    elementType: null,
    dragging: false,
    dragOffsetX: 0,
    dragOffsetY: 0,
    userMoved: false,        // true once the user has dragged; suppresses auto-reposition
    userPos: null,           // {x,y} after drag
    escapeHandler: null,
    outsideClickHandler: null,
    scrollResizeHandler: null,
    selectionListener: null
  };

  return {
    state: state
  };
});
