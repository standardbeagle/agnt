// What Inspect is doing now: the selection, the panel, pending changes and history.
// The parts that take it read and change this one object.
window.__devtool_style_editor_part('state', ['theme'], function(theme) {
  'use strict';

  var PANEL_DEFAULT_WIDTH = theme.PANEL_DEFAULT_WIDTH;

  return {
    isOpen: false,
    selecting: false,
    pinned: false,
    selectedElement: null,
    // Ordered list of selected DOM elements. selection[0] is the primary.
    selection: [],
    // Per-element change ledgers: [{element, selector, xpath, beforeScreenshotId, changes, originalValues}].
    ledgers: [],
    selector: null,
    xpath: null,
    beforeScreenshotId: null,
    panel: null,
    overlay: null,
    outlineContainer: null,
    outlineRaf: 0,
    escapeHandler: null,
    outsideClickHandler: null,
    panelEscapeHandler: null,
    changes: [],
    originalValues: {},
    sections: [],
    panelPosition: null,
    panelWidth: PANEL_DEFAULT_WIDTH,
    activeMenuCloser: null,
    // The property whose widths the width ladder shows.
    widthProperty: 'padding',
    boxModelContainer: null,
    prevFocus: null,
    // The property whose field is making the current edit.
    fieldEdit: null,
    // One undo history for every style edit made while Inspect is open,
    // from the panel or the palette, across re-selections.
    history: [],
    historySeq: 1,
    undoing: false,
    // Steps Ctrl+Z took back, newest last, for Ctrl+Shift+Z. A new edit
    // clears it. Entries: {kind, element, ...what to apply again}.
    redo: [],
    redoing: false,
    // Base edits use inline style. States, pseudo-elements and queries
    // use scoped preview rules.
    scope: 'base',
    scopeWidth: 0,
    // Per-(element, property, scope) shadow layer models (including ids and
    // turned-off layers) preserved across popover close/reopen and undo/redo.
    shadowModels: [],
    activeShadowRefresh: null,
    activeGradientRefresh: null,
    // §4 Narrow-only elements keyed by xpath+fingerprint:
    // { [key]: { key, xpath, fingerprint, selector, text, changes: [], originalValues: {} } }
    narrowOnly: {},
    // §4 Main-window owner session when "Show at this width" is active.
    frameSession: null,
    // §4 Frame-side client session when running inside the responsive iframe.
    frameClient: null,
    // Internal flags while applying frame ops / previews.
    applyingFrameOp: false,
    applyingFramePreview: false,
    // §1 In-place rule edits with their scope labels and source context.
    editTarget: null,
    ruleEdits: [],
    ruleEditSeq: 1,
    ruleEditObserver: null,
    ruleEditPollTimer: null,
    ruleEditVisibilityHandler: null
  };
});
