// Undo, and following edits made elsewhere (Inspect, the resize handles).
window.__devtool_part('palette/undo', [
  'palette/shared', 'palette/palette-state', 'palette/edits', 'palette/palette-controls',
  'palette/palette-card'
], function(
  shared, paletteState, edits, paletteControls, paletteCard
) {
  'use strict';

  var designStateListener = null;
  // undoOwnedElsewhere: another surface (the style editor) handles Ctrl+Z.
  var undoOwnedElsewhere = false;

  function attachDesignStateListener() {
    if (designStateListener) return;
    designStateListener = function(e) {
      if (!e || !e.detail) return;
      // Loop guard: ignore events we emitted ourselves. Literal source name
      // is duplicated here (vs. the SOURCE constant) so grep across modules
      // turns up both ends of the contract.
      if (e.detail.source === 'palette') return;

      if (e.detail.kind === 'undo-owner') {
        undoOwnedElsewhere = !!e.detail.on;
        return;
      }

      if (e.detail.kind === 'scope') {
        paletteState.state.scopeLabel = e.detail.label || '';
        paletteControls.showScopeBadge();
        if (edits.getSelectedElements().length > 1) {
          paletteControls.syncControlValue();
          paletteControls.refreshAlignPad();
        }
        paletteCard.scheduleReposition();
        return;
      }

      if (e.detail.kind === 'deselect') {
        // The panel closed — tear down the palette in sync. applyingRemote
        // suppresses our own deselect dispatch so the round-trip stops.
        if (paletteState.state.selectedElement) {
          shared.applyingRemote = true;
          try { paletteCard.hide(); } finally { shared.applyingRemote = false; }
        }
        return;
      }

      if (e.detail.kind === 'edit' && !e.detail.change) paletteCard.scheduleReposition();
      if (e.detail.kind === 'edit' && e.detail.change) {
        // Mirror the panel's edit into the palette without re-dispatching.
        // applyStyle's applyingRemote guard skips the outbound dispatch
        // and skips the undo-stack push (the panel owns its own change
        // tracking — undo is palette-side and intercepts before dispatch).
        // The wire format is kebab-case; convert to camelCase for the
        // descriptor.prop comparison and the element.style assignment
        // (both forms work, but camelCase matches descriptor.prop literally).
        var prop = edits.kebabToCamel(e.detail.change.property);
        shared.applyingRemote = true;
        try {
          if (paletteState.state.selectedElement) {
            try {
              paletteState.state.selectedElement.style[prop] = e.detail.change.value;
            } catch (err) {
              console.error('[Palette] remote applyStyle failed', e.detail.change, err);
            }
          }
          paletteControls.syncControlValue(prop, e.detail.change.value);
          paletteControls.refreshAlignPad();
          paletteCard.scheduleReposition();
        } finally {
          shared.applyingRemote = false;
        }
      }
    };
    document.addEventListener('devtool:design-state', designStateListener);
  }

  // ---------------------------------------------------------------------------
  // Cross-surface undo (Ctrl+Z / Cmd+Z)
  //
  // The palette owns the undo stack because applyStyle is the canonical
  // mutation seam — every user edit (palette or panel) ultimately emits a
  // design-state event the palette captures. On Ctrl+Z we pop the most
  // recent {property, prevValue, element} entry, restore it on the element,
  // and dispatch a normal edit event so the panel reflects the rollback.
  //
  // Scope: the listener attaches on document only while the palette is
  // shown (attachHandlers) and is removed on hide (detachHandlers), so the
  // page keeps native Ctrl+Z behavior whenever no palette is on screen.
  // ---------------------------------------------------------------------------
  var undoListener = null;
  function attachUndoListener() {
    if (undoListener) return;
    undoListener = function(e) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      // Accept both 'z' and 'Z' (Caps Lock); Shift+Z is excluded by the
      // shiftKey guard above so the common redo binding (Ctrl+Shift+Z)
      // doesn't fire a single undo.
      if (!(e.key === 'z' || e.key === 'Z')) return;
      // While another surface owns undo (the style editor keeps one history
      // for panel and palette edits alike; it says so with a design-state
      // 'undo-owner' event), this stack stays out of the way.
      if (undoOwnedElsewhere) return;
      if (!paletteState.state.selectedElement) return;
      if (shared.undoStack.length === 0) return;

      var entry = shared.undoStack.pop();
      // Don't restore against a stale element that's no longer the
      // selection (e.g. selection changed without hide()). Bail silently
      // rather than mutate something the user can't see.
      if (entry.element !== paletteState.state.selectedElement) return;

      e.preventDefault();
      // Restore via direct write + outbound dispatch. We bypass applyStyle
      // because applyStyle would push *another* entry onto the undo stack,
      // making subsequent undos no-ops.
      try {
        paletteState.state.selectedElement.style[entry.property] = entry.prevValue;
      } catch (err) {
        console.error('[Palette] undo restore failed', entry, err);
      }
      // Mirror the rollback into our own controls + tell the panel. The
      // panel speaks kebab-case on the wire; entry.property is camelCase
      // (we stored it from applyStyle's prop param, which is descriptor.prop).
      paletteControls.syncControlValue(entry.property, entry.prevValue);
      edits.dispatchDesignState({
        source: 'palette',
        kind: 'edit',
        selector: edits.currentSelector(),
        change: { property: edits.camelToKebab(entry.property), value: entry.prevValue }
      });
    };
    document.addEventListener('keydown', undoListener);
  }

  function detachUndoListener() {
    if (!undoListener) return;
    document.removeEventListener('keydown', undoListener);
    undoListener = null;
  }

  return {
    attachDesignStateListener: attachDesignStateListener,
    attachUndoListener: attachUndoListener,
    detachUndoListener: detachUndoListener
  };
});
