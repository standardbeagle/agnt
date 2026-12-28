// Keeps the panel and the palette showing the same values.
window.__devtool_style_editor_part('design-state', [
  'state', 'change-ledger', 'page-selection', 'edit-scope', 'style-edits', 'style-rows', 'attachments',
  'inspect-panel'
], function(
  state, changeLedger, pageSelection, editScope, styleEdits, styleRows, attachments, inspectPanel
) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Shared design-state sync (panel side)
  //
  // Mirror of the palette's outbound dispatch path. When the user edits an
  // inline style here, we emit a 'devtool:design-state' CustomEvent so the
  // mini palette (palette.js) can update its scrubber/swatch in place. We
  // also subscribe so palette-originated edits flow back into our row
  // controls without re-rendering the whole panel.
  //
  // Loop guard: detail.source === 'panel' for our dispatches; the listener
  // ignores 'panel' events. applyingRemoteDesignState additionally
  // suppresses the outbound dispatch from applyInlineStyleEdit when the
  // edit itself originates from an inbound event — both guards are
  // needed because applyInlineStyleEdit also runs from internal panel
  // controls that we cannot easily tell apart from remote application.
  // ---------------------------------------------------------------------------
  // Wire-protocol literals ('devtool:design-state', 'panel') are inline at
  // dispatch/subscribe sites so grep across modules turns up both ends of
  // the contract. The mini palette uses 'palette' as its source tag.
  var applyingRemoteDesignState = false;
  var designStateListener = null;

  function dispatchDesignStateEdit(property, value, target) {
    if (applyingRemoteDesignState) return;
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: {
          source: 'panel',
          kind: 'edit',
          selector: target ? changeLedger.safeGenerateSelector(target) : state.selector || null,
          change: { property: property, value: value }
        }
      }));
    } catch (e) {
      // Legacy IE without CustomEvent constructor — degrade silently.
    }
  }

  function dispatchDesignStateDeselect() {
    if (applyingRemoteDesignState) return;
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'deselect' }
      }));
    } catch (e) { /* ignore */ }
  }

  function attachDesignStateListener() {
    if (designStateListener) return;
    designStateListener = function(e) {
      if (!e || !e.detail) return;
      // Loop guard: ignore our own emits. Literal 'panel' source duplicated
      // here so grep across modules surfaces both producer and consumer.
      if (e.detail.source === 'panel') return;
      if (!state.isOpen) return;

      if (e.detail.kind === 'resize') {
        // A resize went to the AI: one more step for Ctrl+Z.
        if (!state.undoing && e.detail.element) {
          state.history.push({ element: e.detail.element, resize: true, oid: e.detail.oid,
            prevRule: e.detail.prevRule, before: e.detail.before, props: e.detail.props, at: Date.now() });
        }
        return;
      }

      if (e.detail.kind === 'deselect') {
        // The palette hid (Escape, a press on the page, delete). A palette
        // hide never closes the editor: the editor has its own outside-click
        // (which honours the pin) and its own Escape. The one exception is
        // a detached element — the element is gone, so there is nothing
        // left to edit. applyingRemoteDesignState suppresses our deselect
        // re-broadcast so the round-trip terminates.
        if (state.selectedElement && !state.selectedElement.isConnected) {
          applyingRemoteDesignState = true;
          try { inspectPanel.close(); } finally { applyingRemoteDesignState = false; }
        }
        return;
      }

      if (e.detail.kind === 'select' && e.detail.element === state.selectedElement) {
        // The palette's echo of our own selection (open, Re-select): the
        // panel already shows this element.
        return;
      }

      if (e.detail.kind === 'select' && e.detail.element) {
        // Palette mounted on a new element — re-target the panel without
        // closing/reopening so the user's panel position is preserved.
        // applyingRemoteDesignState suppresses our own re-broadcast.
        applyingRemoteDesignState = true;
        try {
          attachments.attachPending();
          state.selection = [e.detail.element];
          state.ledgers = [];
          var nl = changeLedger.getLedger(e.detail.element, true);
          nl.selector = e.detail.selector || changeLedger.safeGenerateSelector(e.detail.element);
          changeLedger.syncPrimaryLedger();
          editScope.setScope('base');
          // Re-render panel content for the new element. hidePanel +
          // showPanel rebuilds sections from scratch, which is the
          // simplest correct behaviour and matches what open() does.
          if (state.panel) {
            inspectPanel.hidePanel();
            inspectPanel.showPanel(e.detail.element, state.selector);
          }
        } finally {
          applyingRemoteDesignState = false;
        }
        return;
      }

      if (e.detail.kind === 'edit' && e.detail.change && state.selectedElement) {
        // Mirror the palette's edit into the panel: write the inline
        // style + re-render the matching row's control. We bypass
        // applyInlineStyleEdit's outbound dispatch via the guard so the
        // event doesn't ricochet back to the palette.
        applyingRemoteDesignState = true;
        try {
          styleEdits.applyInlineStyleEdit(e.detail.change.property, e.detail.change.value, e.detail.change.before, e.detail.change.inlineBefore);
          styleRows.refreshRowForProperty(e.detail.change.property);
          // Padding, a font size or a border changes the box: the size rows
          // follow, as the box model does.
          styleRows.refreshRowForProperty('width');
          styleRows.refreshRowForProperty('height');
        } finally {
          applyingRemoteDesignState = false;
        }
      }
    };
    document.addEventListener('devtool:design-state', designStateListener);
  }

  // Inspect mode pairs the full panel with the inline quick-style palette
  // (palette.js — the p/bg/op/disp bar). They sync via 'devtool:design-state'
  // (see the design-state listener above). Design mode does NOT drive the
  // palette; only Inspect does, via this dispatch.
  function dispatchPaletteShow(element) {
    if (!element) return;
    try {
      document.dispatchEvent(new CustomEvent('devtool:palette-show', {
        detail: { element: element, selection: changeLedger.activeSelection(), source: 'style-editor' }
      }));
    } catch (e) {
      // CustomEvent constructor unsupported in some legacy IE — degrade silently.
    }
    pageSelection.scheduleOutlineUpdate();
  }

  return {
    dispatchDesignStateEdit: dispatchDesignStateEdit,
    dispatchDesignStateDeselect: dispatchDesignStateDeselect,
    attachDesignStateListener: attachDesignStateListener,
    dispatchPaletteShow: dispatchPaletteShow
  };
});
