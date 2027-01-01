// Applying a style or an action to the selected elements, and reading what they have.
window.__devtool_part('palette/edits', [
  'palette/shared', 'palette/palette-state', 'palette/palette-controls', 'palette/palette-card'
], function(
  shared, paletteState, paletteControls, paletteCard
) {
  'use strict';

  function getSelectedElements() {
    var se = window.__devtool_style_editor;
    if (se && typeof se.isOpen === 'function' && se.isOpen() && typeof se.getSelection === 'function') {
      var sel = se.getSelection();
      if (sel && sel.length > 0 && (!paletteState.state.selectedElement || sel.indexOf(paletteState.state.selectedElement) !== -1)) {
        return sel;
      }
    }
    if (paletteState.state.selectedElements && paletteState.state.selectedElements.length > 1) {
      return paletteState.state.selectedElements;
    }
    return paletteState.state.selectedElement ? [paletteState.state.selectedElement] : [];
  }

  // ---------------------------------------------------------------------------
  // Shared design-state sync
  //
  // The palette and the full inspect panel (style-editor.js) share a single
  // logical selection + style-edit stream. Both surfaces dispatch the
  // 'devtool:design-state' CustomEvent on document on every mutation, and
  // both subscribe so changes in one surface mirror to the other within the
  // same render tick. Loop guard: each side tags detail.source ('palette'
  // or 'panel') and ignores events it emitted itself.
  //
  // Event detail shape:
  //   { source: 'palette'|'panel',
  //     kind:   'edit'|'deselect',
  //     selector?: string,                // best-effort element identifier
  //     change?: { property, value } }    // edit payload
  //
  // The palette also owns the cross-surface undo stack: Ctrl+Z (Cmd+Z on
  // macOS) pops the most recent edit and dispatches a revert as a normal
  // edit event so the panel reflects the rollback too.
  // ---------------------------------------------------------------------------
  // Wire-protocol literals (event name 'devtool:design-state' and source
  // tag 'palette') are kept inline at dispatch/subscribe sites for
  // grep-discoverability. Changing either requires a coordinated edit to
  // style-editor.js, which uses 'panel' as its source tag.

  function dispatchDesignState(detail) {
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', { detail: detail }));
    } catch (e) {
      // CustomEvent constructor unsupported in some legacy IE — degrade silently.
    }
  }

  // CSS property name conversion. The palette uses camelCase identifiers
  // (descriptor.prop = 'fontSize') because element.style[prop] accepts both
  // forms. The full inspect panel iterates getComputedStyle() which yields
  // kebab-case ('font-size'). The shared design-state event speaks
  // kebab-case (CSS standard) so both surfaces can match by string equality.
  function camelToKebab(name) {
    return name.replace(/[A-Z]/g, function(ch) { return '-' + ch.toLowerCase(); });
  }
  function kebabToCamel(name) {
    return name.replace(/-([a-z])/g, function(_, ch) { return ch.toUpperCase(); });
  }

  // currentSelector returns a best-effort identifier for the selected
  // element. We use generateSelector when utils is loaded; otherwise we
  // fall back to tag name. The selector is informational — both surfaces
  // already hold a direct element reference for matching.
  function currentSelector() {
    if (!paletteState.state.selectedElement) return null;
    var utils = window.__devtool_utils;
    if (utils && typeof utils.generateSelector === 'function') {
      try {
        return utils.generateSelector(paletteState.state.selectedElement);
      } catch (e) { /* fall through */ }
    }
    return paletteState.state.selectedElement.tagName ? paletteState.state.selectedElement.tagName.toLowerCase() : null;
  }

  // ---------------------------------------------------------------------------
  // Mutation primitives
  //
  // applyStyle writes one CSS property on the selected element. Centralising
  // the write keeps the wiring testable (single seam for verification) and
  // is the load-bearing seam for the cross-surface sync (every user-driven
  // change goes through here, so the dispatch is guaranteed to fire).
  // ---------------------------------------------------------------------------
  function applyStyle(prop, value) {
    if (!paletteState.state.selectedElement) return;
    var prevValue = paletteState.state.selectedElement.style[prop] || '';
    var before = computedValue(paletteState.state.selectedElement, prop);
    try {
      paletteState.state.selectedElement.style[prop] = value;
    } catch (e) {
      // Some properties throw on invalid values — swallow so the palette
      // never breaks the page. console.error is enough; this is dev tooling.
      console.error('[Palette] applyStyle failed', prop, value, e);
      return;
    }
    // The element may have grown or moved: keep the palette clear of it.
    paletteCard.scheduleReposition();
    if (!shared.applyingRemote) {
      // Capture undo state before broadcast so a Ctrl+Z handler running
      // synchronously after dispatch sees the new top-of-stack entry.
      // Undo entries store the camelCase prop because the restore path
      // writes via element.style[prop] (same path as applyStyle).
      shared.undoStack.push({ property: prop, prevValue: prevValue, element: paletteState.state.selectedElement });
      dispatchDesignState({
        source: 'palette',
        kind: 'edit',
        selector: currentSelector(),
        change: { property: camelToKebab(prop), value: value, before: before, inlineBefore: prevValue }
      });
      if (getSelectedElements().length > 1) {
        paletteControls.syncControlValue(prop, value, true);
        paletteControls.refreshAlignPad();
      }
    }
  }

  function applyAction(action) {
    if (!paletteState.state.selectedElement) return;
    if (action === 'delete') {
      var editor = window.__devtool_style_editor;
      var target = paletteState.state.selectedElement;
      var refused = function() {
        if (window.__devtool_toast) window.__devtool_toast.show({ type: 'warning', title: 'Delete was not queued', message: 'Open Inspect and select the element to delete it. Nothing changed.' });
      };
      if (editor && typeof editor.queueRemove === 'function') {
        if (editor.queueRemove(target)) paletteCard.hide(); else refused();
      } else if (editor && typeof editor.ensure === 'function') {
        // The editor loads on demand: load it, then queue the removal.
        editor.ensure().then(function(api) {
          if (api && typeof api.queueRemove === 'function' && api.queueRemove(target)) paletteCard.hide(); else refused();
        }, refused);
      } else {
        refused();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Control rendering
  //
  // buildControl returns a DOM node for a single control descriptor. Each
  // control is responsible for reading the current style value, presenting
  // an editor, and calling applyStyle on change.
  // ---------------------------------------------------------------------------
  // computedValue reads one property's computed value ('' when unreadable).
  function computedValue(element, prop) {
    try {
      var cs = element && element.ownerDocument && element.ownerDocument.defaultView
        ? element.ownerDocument.defaultView.getComputedStyle(element) : null;
      return cs ? (cs[prop] || '') : '';
    } catch (e) {
      return '';
    }
  }

  return {
    getSelectedElements: getSelectedElements,
    dispatchDesignState: dispatchDesignState,
    camelToKebab: camelToKebab,
    kebabToCamel: kebabToCamel,
    currentSelector: currentSelector,
    applyStyle: applyStyle,
    applyAction: applyAction,
    computedValue: computedValue
  };
});
