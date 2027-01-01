// The tools, their keys and their presets.
window.__devtool_part('sketch/tool-set', [], function() {
  'use strict';

  // Tool definitions: name, kit icon, shortcut. The six drawing tools live
  // in the dock; Pin and Eraser in More.
  var TOOLS = {
    select: { name: 'Select', icon: 'pointer', key: 'V' },
    rectangle: { name: 'Box', icon: 'square', key: 'R' },
    ellipse: { name: 'Ellipse', icon: 'circle', key: 'O' },
    arrow: { name: 'Arrow', icon: 'arrow', key: 'A' },
    freedraw: { name: 'Pen', icon: 'pen', key: 'P' },
    text: { name: 'Text', icon: 'type', key: 'T' },
    marker: { name: 'Pin', icon: null, key: 'M' },
    eraser: { name: 'Eraser', icon: 'eraser', key: 'E' },
    room: { name: 'Make room', icon: null, key: 'K' }
  };
  var DOCK_TOOLS = ['select', 'rectangle', 'ellipse', 'arrow', 'freedraw', 'text'];
  // Single-key tool shortcuts (kept as a map for voice and docs).
  var TOOL_KEYS = {};
  Object.keys(TOOLS).forEach(function(id) { TOOL_KEYS[id] = TOOLS[id].key; });

  // A map pin in the kit's outline style (24 grid, 1.75 stroke).
  var PIN_SVG = '<svg class="agnt-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 21s-6.5-5.8-6.5-11a6.5 6.5 0 0 1 13 0c0 5.2-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.25"/></svg>';

  var STROKE_PRESETS = [{ id: 'S', width: 2, name: 'Thin' }, { id: 'M', width: 4, name: 'Medium' }, { id: 'L', width: 6, name: 'Bold' }];
  var FONT_PRESETS = [{ id: 'S', size: 18 }, { id: 'M', size: 24 }, { id: 'L', size: 32 }];

  // Shapes that enclose an area (they take labels, snap, and resize).
  var BOXY = { rectangle: 1, ellipse: 1, note: 1, button: 1, input: 1, image: 1 };

  var SNAP_TOL = 6;

  return {
    TOOLS: TOOLS,
    DOCK_TOOLS: DOCK_TOOLS,
    TOOL_KEYS: TOOL_KEYS,
    PIN_SVG: PIN_SVG,
    STROKE_PRESETS: STROKE_PRESETS,
    FONT_PRESETS: FONT_PRESETS,
    BOXY: BOXY,
    SNAP_TOL: SNAP_TOL
  };
});
