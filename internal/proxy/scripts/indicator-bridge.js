// Floating Indicator bridge — the content-side half of the indicator.
//
// Loads in EVERY frame (shared role set). It owns the global Ctrl/Cmd+Y hotkey
// registration for all frames: in a nested frame it forwards to the parent's
// indicator (the chrome shell owns the panel UI); in a top-level frame it
// invokes the local full indicator. The full indicator (indicator.js, present
// in the chrome and passive bundles only) detects this bridge via
// window.__devtool_indicator_bridge and skips its own hotkey registration, so
// exactly one keydown handler exists per frame. It also overwrites
// window.__devtool_indicator with the real implementation at its own eval.
//
// In the content bundle the full indicator module is absent, and the minimal
// forwarding surface installed below is what content-side callers reach:
// style-editor's addAttachment and exec'd __devtool.indicator.* calls forward
// to the parent (shell) indicator; in a frame with no reachable parent
// indicator they are safe no-ops.
(function() {
  'use strict';

  var frameContext = window.__devtool_context;

  window.__devtool_indicator_bridge = true;

  function isNestedFrame() {
    return !frameContext.isTopLevel();
  }

  function parentIndicator() {
    try {
      return frameContext.shellExport('__devtool_indicator');
    } catch (e) { /* cross-origin parent — nothing to forward to */ }
    return null;
  }

  // forward returns whether the parent indicator took the call: true when its
  // method ran, false when no parent indicator is reachable. Callers that need
  // to know a message reached the VISIBLE panel (board.js "Send to AI") rely on
  // this; the panel methods it forwards (setMessage/togglePanel/…) have no
  // return value of their own, so nothing depends on the forwarded result.
  function forward(method) {
    return function() {
      var p = parentIndicator();
      if (p && typeof p[method] === 'function') {
        try { p[method].apply(p, arguments); return true; } catch (e) { /* parent went away */ }
      }
      return false;
    };
  }

  // A reachable panel can still refuse a message. Preserve its result,
  // including a promise while attachments are being prepared.
  function resultOf(method) {
    return function() {
      var p = parentIndicator();
      if (p && typeof p[method] === 'function') return p[method].apply(p, arguments);
      return null;
    };
  }

  // Global hotkey — registered at script-eval time on window + capture so it
  // wins the registration-order race against page inline scripts (see the
  // matching comment at the bottom of indicator.js). Ctrl+Y (or Cmd+Y).
  window.addEventListener('keydown', function(e) {
    if (e.key === 'y' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      var board = window.__devtool_board;
      if (board && board.sendCheck && board.sendCheck()) return;
      e.preventDefault();
      if (isNestedFrame()) {
        forward('togglePanel')();
      } else {
        var ind = window.__devtool_indicator;
        if (ind && ind !== bridgeSurface && typeof ind.togglePanel === 'function') {
          ind.togglePanel();
        }
      }
    }
  }, true);

  // Minimal indicator surface for content frames. Overwritten by the full
  // indicator (indicator.js) wherever that module is present.
  var bridgeSurface = {
    bridge: true,
    show: forward('show'),
    hide: forward('hide'),
    toggle: forward('toggle'),
    togglePanel: forward('togglePanel'),
    // Inspect needs the id to roll back a partial Redesign handoff.
    addAttachment: resultOf('addAttachment'),
    removeAttachment: forward('removeAttachment'),
    showMicroToast: forward('showMicroToast'),
    logHistoryEvent: forward('logHistoryEvent'),
    setMessage: forward('setMessage'),
    sendMessage: resultOf('sendMessage'),
    attachmentList: resultOf('attachmentList'),
    switchTab: forward('switchTab'),
    destroy: function() { /* content frames have no local indicator UI to destroy */ }
  };
  window.__devtool_indicator = bridgeSurface;
})();
