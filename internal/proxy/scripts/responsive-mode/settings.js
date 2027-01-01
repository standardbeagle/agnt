// The widths, sizes and limits of responsive mode, and its device presets.
window.__devtool_part('responsive-mode/settings', [], function() {
  'use strict';

  var MIN_WIDTH = 320;
  var MAX_WIDTH = 1920;
  var DEFAULT_WIDTH = 768;
  var SHIFT_DEBOUNCE = 250;  // ms to settle after a width change before re-detecting
  var DETENT_PX = 4;         // magnetic detent radius (CSS px of width) while dragging
  var PANEL_ID = '__devtool_responsive_panel';
  var FRAME_ID = '__devtool_responsive_frame';
  var STAGE_PAD_X = 24;      // CSS px kept clear either side of the frame
  var STAGE_PAD_BOTTOM = 18;
  var RULER_H = 24;          // ruler band above the frame
  var BAR1_H = 40;           // header row (kit mode shell)
  var BAR2_H = 36;           // measurement row
  var CARD_MIN = 240;        // a left gutter narrower than this + 40 docks causes in a tray
  var TRAY_ROW_H = 44;
  var COMPACT_ROW_H = 32;     // a lower-ranked cause, one line, when the gutter is full
  var NOT_PICKED_UP_MS = 20000;
  var DRAG_TITLE = 'Drag to resize width';            // demo engine selector — keep verbatim
  var DRAG_TITLE_LEFT = 'Drag to resize width from the left edge';
  var SEND_LABEL = 'Send to AI';                   // demo engine selector — keep verbatim

  var PRESETS = [
    { name: 'Small phone', width: 320 },
    { name: 'Phone', width: 375 },
    { name: 'Large phone', width: 414 },
    { name: 'Tablet', width: 768 },
    { name: 'Laptop', width: 1024 },
    { name: 'Desktop', width: 1440 }
  ];

  return {
    MIN_WIDTH: MIN_WIDTH,
    MAX_WIDTH: MAX_WIDTH,
    DEFAULT_WIDTH: DEFAULT_WIDTH,
    SHIFT_DEBOUNCE: SHIFT_DEBOUNCE,
    DETENT_PX: DETENT_PX,
    PANEL_ID: PANEL_ID,
    FRAME_ID: FRAME_ID,
    STAGE_PAD_X: STAGE_PAD_X,
    STAGE_PAD_BOTTOM: STAGE_PAD_BOTTOM,
    RULER_H: RULER_H,
    BAR1_H: BAR1_H,
    BAR2_H: BAR2_H,
    CARD_MIN: CARD_MIN,
    TRAY_ROW_H: TRAY_ROW_H,
    COMPACT_ROW_H: COMPACT_ROW_H,
    NOT_PICKED_UP_MS: NOT_PICKED_UP_MS,
    DRAG_TITLE: DRAG_TITLE,
    DRAG_TITLE_LEFT: DRAG_TITLE_LEFT,
    SEND_LABEL: SEND_LABEL,
    PRESETS: PRESETS
  };
});
