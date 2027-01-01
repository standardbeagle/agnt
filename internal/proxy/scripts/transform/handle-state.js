// The selected element, its handles and the limits of a drag.
window.__devtool_part('transform/handle-state', [], function() {
  'use strict';

  var SNAP_THRESHOLD = 4;   // px; nearest candidate within this wins
  var MIN_SIZE = 8;         // px; floor for resized width/height
  var HANDLE_SIZE = 10;     // px; visual handle square
  // One below tokens.z.panel so geometry handles never cover the palette or
  // style-editor panels (which sit at z.panel).
  var Z_INDEX = window.__devtoolTokens ? window.__devtoolTokens.z.panel - 1 : 2147483643;

  // Handle anchor table. ax/ay are fractional anchor points on the element
  // rect (0 = left/top, 0.5 = center, 1 = right/bottom). ex/ey name which edge
  // a drag moves ('e'/'w' horizontally, 'n'/'s' vertically); absent = fixed.
  var HANDLES = [
    { key: 'nw', ax: 0,   ay: 0,   ex: 'w', ey: 'n', cursor: 'nwse-resize' },
    { key: 'n',  ax: 0.5, ay: 0,            ey: 'n', cursor: 'ns-resize' },
    { key: 'ne', ax: 1,   ay: 0,   ex: 'e', ey: 'n', cursor: 'nesw-resize' },
    { key: 'e',  ax: 1,   ay: 0.5, ex: 'e',          cursor: 'ew-resize' },
    { key: 'se', ax: 1,   ay: 1,   ex: 'e', ey: 's', cursor: 'nwse-resize' },
    { key: 's',  ax: 0.5, ay: 1,            ey: 's', cursor: 'ns-resize' },
    { key: 'sw', ax: 0,   ay: 1,   ex: 'w', ey: 's', cursor: 'nesw-resize' },
    { key: 'w',  ax: 0,   ay: 0.5, ex: 'w',          cursor: 'ew-resize' }
  ];

  var state = {
    element: null,
    selector: null,
    xpath: null,
    container: null,   // overlay mount holding the handles (shadow DOM)
    handles: {},       // key -> handle DOM element
    moveGrip: null,
    readout: null,     // live "W × H" label shown beside the element mid-drag
    rafPending: false,
    dragging: null     // active drag descriptor or null
  };

  return {
    SNAP_THRESHOLD: SNAP_THRESHOLD,
    MIN_SIZE: MIN_SIZE,
    HANDLE_SIZE: HANDLE_SIZE,
    Z_INDEX: Z_INDEX,
    HANDLES: HANDLES,
    state: state
  };
});
