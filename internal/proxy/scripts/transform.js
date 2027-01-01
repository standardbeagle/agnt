// Transform Handles Module
//
// Direct-manipulation geometry handles for the element currently selected in
// design mode. Renders 8 resize handles (4 corner, 4 edge) plus a move grip
// around the live DOM node, translates pointer drags into geometry deltas,
// snaps them to design tokens / a spacing grid / sibling edges, previews the
// result non-destructively through the override store, and on release emits a
// `design_edit` code-change request to the agent (selector + computed delta).
//
// Building blocks reused by later passes (spacing handles, sibling reorder,
// inline editing): this handle renderer, the override store, and the
// design_edit channel.
window.__devtool_part('transform', [
  'transform/handle-state', 'transform/snap', 'transform/handles', 'transform/revert'
], function(
  handleState, snap, handles, revert
) {
  'use strict';

  // ── Global listeners + API ──────────────────────────────────────────────────

  document.addEventListener('devtool:palette-show', handles.onPaletteShow);
  document.addEventListener('devtool:selection-change', function(e) {
    var primary = e && e.detail && e.detail.primary;
    if (!primary) handles.hide();
    else if (primary !== handleState.state.element) handles.select(primary);
    else handles.scheduleReposition();
  });
  // Deselect from either surface (palette Escape / press on the page /
  // delete, or the style editor closing) takes the handles away with it.
  document.addEventListener('devtool:design-state', function(e) {
    if (e && e.detail && e.detail.kind === 'deselect') handles.hide();
    // An edit from the panel or palette can move or resize the box.
    else if (e && e.detail && e.detail.kind === 'edit') handles.scheduleReposition();
  });
  window.addEventListener('scroll', handles.scheduleReposition, true);
  window.addEventListener('resize', handles.scheduleReposition);

  window.__devtool_transform = {
    select: handles.select,
    hide: handles.hide,
    revert: revert.revert,
    restorePreview: revert.restorePreview,
    // isVisible: handles are on screen for an element.
    isVisible: function() { return !!handleState.state.element; },
    // Pure snap helpers exposed for standalone unit testing.
    snapValue: snap.snapValue,
    gridCandidates: snap.gridCandidates
  };
});

window.__devtool_part.start();
