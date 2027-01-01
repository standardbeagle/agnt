// Sketch Mode for DevTool
//
// Draw on the live page: boxes, ellipses, arrows, freehand and notes, then
// attach the drawing (plus a picture of the page under it and a readable
// digest of what each shape means) to the next message to the agent.
//
// The drawing is aware of the page it sits on. While a box or arrow is being
// drawn its edges snap (6px) to page element edges, to the other boxes and to
// equal gaps, with 1px guides, gap pills and a live size readout; a target-
// lock tag says what the shape will mean ("Around div.card “Revenue”", "New
// · below div.panel “Recent invoices”"). Alt draws free; Shift squares.
//
// The chrome is the kit's mode shell (ui-kit.js): one compact dock placed
// where it covers the least of the host page, a quiet hint pill, the shared
// Escape / Mod+Enter / focus contract. Escape is staged: it finishes text,
// cancels a stroke, clears the selection, then asks once before discarding.
//
// The sketch does not vanish on attach. Its geometry is kept (per tab, per
// path) and, on the first reload after it was attached, ghosts back over the
// page with a measured verdict per box ("✓ Built here · Δ6px"); the panel or
// the user can re-show it any time with window.__devtool_sketch.compare().
// Every verdict is a fresh measurement of the live DOM against what was under
// the box when it was drawn; nothing is inferred from agent state.
window.__devtool_part('sketch', [
  'sketch/drawing-state', 'sketch/text-font', 'sketch/history', 'sketch/gestures', 'sketch/page-room',
  'sketch/page-targets', 'sketch/description', 'sketch/picture', 'sketch/compare', 'sketch/session'
], function(
  drawingState, textFont, history, gestures, pageRoom, pageTargets, description, picture, compare,
  session
) {
  'use strict';

  // Export sketch functions
  window.__devtool_sketch = {
    init: session.init,
    close: session.close,
    toggle: session.toggle,
    toJSON: picture.toJSON,
    fromJSON: picture.fromJSON,
    releaseHandFont: textFont.releaseHandFont,
    loadHandFont: textFont.loadHandFont, // the 'agnt-hand' face, shared with boards
    toDataURL: picture.toDataURL,
    saveAndSend: session.saveAndSend,
    saveAndClose: session.saveAndClose,
    state: drawingState.sketchState,
    setTool: gestures.setTool,
    undo: history.undo,
    redo: history.redo,
    clearAll: history.clearAll,
    describe: description.describeSketch,
    // New page in this layout (true) or this page as it is (false).
    blankPage: function(on) { return pageRoom.setBlankPage(on !== false); },
    // Compare with sketch (the panel's toggle calls these).
    ghost: compare.ghost,
    compare: compare.compare,
    hasCompare: compare.hasCompare,
    compareInfo: compare.compareInfo,
    hideCompare: compare.dismissCompare,
    edit: session.edit,
    lastSketch: function() { return compare.readGhostRecord() || compare.ghostState.record; },
    // How sketch reads the page, shared with boards drawn on it (board-place.js).
    page: { contentRegion: pageRoom.contentRegion, isFrame: pageRoom.isFrame, isOwnNode: pageTargets.isOwnNode, elementsAt: pageTargets.pageElementsAt,
      selectorFor: pageTargets.selectorFor, targetName: pageTargets.targetName },
    onSave: null, // one-shot callback set by the indicator when opening sketch
    attachHandler: null // persistent callback the indicator keeps for edit()
  };

  if (document.readyState === 'complete') compare.revealOnLoad();
  else window.addEventListener('load', compare.revealOnLoad);
});

window.__devtool_part.start();
