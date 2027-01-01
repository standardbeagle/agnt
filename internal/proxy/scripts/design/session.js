// The state others read, and ending the selection.
window.__devtool_part('design/session', [
  'design/design-state', 'design/selection', 'design/alternatives-view', 'design/swap',
  'design/requests'
], function(
  designState, selection, alternativesView, swap, requests
) {
  'use strict';

  function getCore() { return window.__devtool_core; }

  // Start design mode - enable element selection
  function start() {
    if (designState.state.isActive) return;
    designState.state.isActive = true;
    // No toast: the selection overlay's own instruction bar is the visible
    // signal, and it sits where the user is looking.
    selection.showSelectionOverlay();
  }

  // Stop design mode
  function stop() {
    if (!designState.state.isActive) return;
    designState.state.isActive = false;
    selection.hideSelectionOverlay();
    swap.hideControls();
    clearSelection();
  }

  // Send design state to agent -> client_id, or null when not sent.
  function sendDesignState(instant) {
    var core = getCore();
    if (!core || !core.send) {
      console.error('[Design] Core not available');
      return null;
    }
    return requests.sendTracked('design_state', {
      timestamp: Date.now(),
      selector: designState.state.selector,
      xpath: designState.state.xpath,
      originalHTML: designState.state.originalHTML,
      contextHTML: designState.state.contextHTML,
      metadata: designState.state.metadata,
      // The accent role (semantic --acc/--brand/--primary var, else the colour
      // interactive elements use) rides inside the scheme so the agent gets the
      // same accent the instant options were built with.
      scheme: designState.state.scheme
        ? (designState.state.roles && designState.state.roles.accent ? Object.assign({}, designState.state.scheme, { accent: designState.state.roles.accent }) : designState.state.scheme)
        : undefined,
      slot: designState.state.slot || undefined,
      exemplars: designState.state.exemplars || undefined,
      instantVariants: (instant || []).map(function (v) { return v.note; }),
      url: window.location.href
    }, 'Redesign ' + (designState.state.name || designState.state.selector));
  }

  // Get current state
  function getState() {
    var i = designState.state.currentIndex;
    return {
      isActive: designState.state.isActive,
      hasSelection: !!designState.state.selectedElement,
      selector: designState.state.selector,
      currentIndex: i,
      alternativesCount: designState.state.alternatives.length, // every option, original included
      instantCount: alternativesView.altCounts().instant,            // agnt's built-in instant variants
      agentCount: alternativesView.altCounts().agent,                // options an agent generated
      metadata: designState.state.metadata,
      chatHistory: designState.state.chatHistory,
      // Added for the panel UI (read-only views):
      currentName: designState.state.selectedElement ? alternativesView.altName(i) : null,
      target: designState.state.name || null,
      previewMode: designState.state.previewMode || null,
      status: designState.state.status ? designState.state.status.text : null,
      refused: (designState.state.refusals || []).length,
      accent: (designState.state.roles && designState.state.roles.accent) || null,
      fitIssues: (designState.state.fit && designState.state.fit[i]) || [],
      contentChanges: (designState.state.meaning && designState.state.meaning[i]) || [],
      shipStage: designState.state.receipt && designState.state.receipt.stepper ? designState.state.receipt.stepper.stage() : null,
      pinned: !!designState.state.pinned
    };
  }

  // Clear selection
  function clearSelection() {
    designState.state.selectedElement = null;
    designState.state.selector = null;
    designState.state.xpath = null;
    designState.state.originalHTML = '';
    designState.state.currentIndex = 0;
    designState.state.alternatives = [];
    designState.state.contextHTML = '';
    designState.state.metadata = null;
    designState.state.chatHistory = [];
    designState.state.altMeta = [];
    designState.state.scheme = null;
    designState.state.oid = null;
    designState.state.slot = null;
    designState.state.exemplars = null;
    designState.state.pageColors = null;
    designState.state.roles = null;
    designState.state.refusals = [];
    designState.state.pendingRequest = null;
    designState.state.status = null;
    designState.state.shipped = null;
    designState.state.origGeom = null;
    designState.state.facts = null;
    designState.state.name = '';
    designState.state.fit = {};
    designState.state.meaning = {};
    designState.state.shipRequested = {};
    designState.state.cmpPos = null;
    designState.state.dockKey = null;
  }

  return {
    start: start,
    stop: stop,
    sendDesignState: sendDesignState,
    getState: getState
  };
});
