// The open sketch: its elements, its tool, its view and its dock.
window.__devtool_part('sketch/drawing-state', [], function() {
  'use strict';

  
  var sketchState = {
    isActive: false,
    container: null,
    canvas: null,
    ctx: null,
    shell: null,
    toolbar: null,
    backgroundImage: null, // Captured page screenshot (only when backgroundMode === 'capture')
    backgroundMode: 'none', // 'none' | 'capture' | 'solid' — default transparent so live page shows through
    backgroundOpacity: 0.4, // Overlay/solid alpha (0..1)
    invertBackground: false, // Invert captured page colors (dark-mode-like)
    showGrid: false, // Dot grid is opt-in (More > Grid, or G): the live page stays crisp

    // Drawing state
    tool: 'rectangle',
    isDrawing: false,
    startPoint: null,
    currentElement: null,

    // Elements
    elements: [],
    selectedElements: [],
    hoveredElement: null,

    // History for undo/redo
    history: [],
    historyIndex: -1,

    // View transform
    offsetX: 0,
    offsetY: 0,
    scale: 1,

    // Tool settings
    strokeColor: '#1e1e1e',
    fillColor: 'transparent',
    strokeWidth: 4, // M preset: reads at 1080p
    fontSize: 24, // M preset: legible at 1080p
    fontFamily: null, // resolved per text: hand face for notes, UI sans for labels
    roughness: 0, // 0 = clean (default), 1 = sketchy (More > Sketchy)

    // Page awareness
    snap: true, // snap to page edges, other boxes and equal gaps (Alt bypasses)
    guides: [], // live 1px guides [{x1, y1, x2, y2}]
    pills: [], // live gap pills [{x, y, text}]
    snapCache: null, // page rects for the current gesture
    dockEdge: 'top',

    // Clipboard
    clipboard: null,

    // Selection
    selectionBox: null,
    isDragging: false,
    isResizing: false,
    resizeHandle: null,
    dragStartPos: null,

    // Voice annotation
    voiceBtn: null,
    isVoiceListening: false,
    voiceAnnotationPos: null,

    // Annotation counter for numbered markers
    annotationCounter: 1,

    sketchId: null
  };

  return {
    sketchState: sketchState
  };
});
