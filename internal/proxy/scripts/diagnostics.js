// Diagnostic CSS System for DevTool
// Visual debugging through CSS injection and overlay panels
window.__devtool_part('diagnostics', [
  'diagnostics/marks', 'diagnostics/structure-views', 'diagnostics/text-views', 'diagnostics/use-views',
  'diagnostics/system-views', 'diagnostics/diagnose', 'diagnostics/dom-diff'
], function(
  marks, structureViews, textViews, useViews, systemViews, diagnose, domDiff
) {
  'use strict';

  // ============================================================================
  // EXPORT
  // ============================================================================

  window.__devtool_diagnostics = {
    // Structure & Layout
    outlineAll: structureViews.outlineAll,
    showSemanticElements: structureViews.showSemanticElements,
    showContainers: structureViews.showContainers,
    showGrid: structureViews.showGrid,
    showFlexbox: structureViews.showFlexbox,
    showGaps: structureViews.showGaps,

    // Typography
    showTypographyPanel: textViews.showTypographyPanel,
    highlightInconsistentText: textViews.highlightInconsistentText,
    showTextBounds: textViews.showTextBounds,

    // Stacking & Layering
    showStacking: structureViews.showStacking,
    opacity: structureViews.opacity,
    showPositioned: structureViews.showPositioned,

    // Interactive
    showInteractive: useViews.showInteractive,
    showFocusOrder: useViews.showFocusOrder,
    showClickTargets: useViews.showClickTargets,

    // Responsive
    showViewportInfo: useViews.showViewportInfo,

    // Color & Spacing
    showColorPalette: systemViews.showColorPalette,
    showSpacingScale: systemViews.showSpacingScale,

    // DOM Snapshot & Diff
    captureDOMSnapshot: domDiff.captureDOMSnapshot,
    compareDOMSnapshots: domDiff.compareDOMSnapshots,
    showDOMDiff: domDiff.showDOMDiff,
    highlightDOMChanges: domDiff.highlightDOMChanges,

    // Dead-click diagnosis
    diagnoseClick: diagnose.diagnoseClick,

    // Layout composite diagnosis
    diagnoseLayoutComposite: diagnose.diagnoseLayoutComposite,

    // Control
    clear: marks.clear,
    clearAll: marks.clearAll,
    list: marks.list,

    // State (for debugging)
    state: marks.state
  };

  console.log('[DevTool] Diagnostics module loaded');
});

window.__devtool_part.start();
