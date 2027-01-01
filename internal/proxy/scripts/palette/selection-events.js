// Following the selection.
window.__devtool_part('palette/selection-events', [
  'palette/palette-state', 'palette/edits', 'palette/palette-card', 'palette/undo'
], function(
  paletteState, edits, paletteCard, undo
) {
  'use strict';

  var pageDom = window.__devtool_page;
  var PALETTE_WIDTH = 288;
  var PALETTE_HEIGHT_GUESS = 80;

  // isAgntUIEvent: the event's real target (composedPath()[0] sees through
  // the shadow-root mount) is agnt's own UI, never a page element.
  function isAgntUIEvent(e) {
    var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
    var target = path && path.length ? path[0] : e.target;
    return !!(pageDom && typeof pageDom.isAgntNode === 'function' && pageDom.isAgntNode(target));
  }

  // attachHandlers wires Escape, outside-click, scroll/resize, and drag.
  // Handlers are stored on state so detachHandlers() can remove them
  // symmetrically without leaking listeners across show/hide cycles.
  function attachHandlers(handle) {
    // Escape dismissal goes through the shared overlay stack (ui-tokens.js)
    // so only the top-most devtool surface closes per keypress. The local
    // keydown listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('palette', paletteCard.hide);
    } else {
      paletteState.state.escapeHandler = function(e) {
        if (e.key === 'Escape') paletteCard.hide();
      };
      document.addEventListener('keydown', paletteState.state.escapeHandler);
    }

    // Ctrl+Z / Cmd+Z undo interception is scoped to the palette being shown;
    // detachHandlers removes it so the page gets its own undo back.
    undo.attachUndoListener();

    paletteState.state.outsideClickHandler = function(e) {
      if (!paletteState.state.paletteEl) return;
      // Click on palette itself: keep open. composedPath() sees through the
      // shadow-root mount (e.target retargets to the shadow host at
      // document level, so contains() alone is insufficient).
      var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path && path.indexOf(paletteState.state.paletteEl) !== -1) return;
      if (!path && paletteState.state.paletteEl.contains(e.target)) return;
      // A press anywhere in agnt's own UI (the style editor, its Re-select
      // overlay, the resize handles, the panel, a toast) is not "outside":
      // hiding here broadcast a deselect that closed the style editor on
      // the first click into one of its own fields.
      if (isAgntUIEvent(e)) return;
      // Click on any selected element: also keep open. Re-selection of
      // a different element is handled by style-editor.js dispatching another
      // palette-show event, which calls show() and tears the palette down.
      var selEls = edits.getSelectedElements();
      for (var si = 0; si < selEls.length; si++) {
        if (selEls[si] && selEls[si].contains(e.target)) return;
      }
      paletteCard.hide();
    };
    document.addEventListener('mousedown', paletteState.state.outsideClickHandler);

    // Scroll/resize: rAF-coalesce so we don't thrash layout.
    paletteState.state.scrollResizeHandler = paletteCard.scheduleReposition;
    window.addEventListener('scroll', paletteState.state.scrollResizeHandler, true);
    window.addEventListener('resize', paletteState.state.scrollResizeHandler);

    handle.ondblclick = function() {
      paletteState.state.userMoved = false;
      paletteState.state.userPos = null;
      paletteCard.repositionToElement();
    };
    // Drag from the handle.
    handle.addEventListener('mousedown', function(e) {
      e.preventDefault();
      paletteState.state.dragging = true;
      var rect = handle.parentNode.getBoundingClientRect();
      paletteState.state.dragOffsetX = e.clientX - rect.left;
      paletteState.state.dragOffsetY = e.clientY - rect.top;
      handle.style.cursor = 'grabbing';

      // Cache size once at drag start; reading offsetWidth/offsetHeight on every
      // mousemove forces a synchronous layout after each style write (thrash).
      var w = paletteState.state.paletteEl.offsetWidth || PALETTE_WIDTH;
      var h = paletteState.state.paletteEl.offsetHeight || PALETTE_HEIGHT_GUESS;
      // Coalesce moves into one style write per frame to avoid jitter.
      var rafId = 0;
      var pendingPos = null;

      function applyPendingPos() {
        rafId = 0;
        if (!pendingPos) return;
        paletteState.state.paletteEl.style.left = pendingPos.x + 'px';
        paletteState.state.paletteEl.style.top = pendingPos.y + 'px';
        paletteState.state.userMoved = true;
        paletteState.state.userPos = pendingPos;
      }

      function onMove(ev) {
        if (!paletteState.state.dragging) return;
        var x = ev.clientX - paletteState.state.dragOffsetX;
        var y = ev.clientY - paletteState.state.dragOffsetY;
        x = Math.max(0, Math.min(x, window.innerWidth - w));
        y = Math.max(0, Math.min(y, window.innerHeight - h));
        pendingPos = { x: x, y: y };
        if (rafId) return;
        rafId = requestAnimationFrame(applyPendingPos);
      }

      function onUp() {
        paletteState.state.dragging = false;
        handle.style.cursor = 'grab';
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (pendingPos) applyPendingPos();
        try { window.__devtool_core.endDragShield(); } catch (e) { /* optional */ }
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      }

      try { window.__devtool_core.beginDragShield(); } catch (e) { /* optional */ }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  function detachHandlers() {
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.pop('palette');
    }
    if (paletteState.state.escapeHandler) {
      document.removeEventListener('keydown', paletteState.state.escapeHandler);
      paletteState.state.escapeHandler = null;
    }
    undo.detachUndoListener();
    if (paletteState.state.outsideClickHandler) {
      document.removeEventListener('mousedown', paletteState.state.outsideClickHandler);
      paletteState.state.outsideClickHandler = null;
    }
    if (paletteState.state.scrollResizeHandler) {
      window.removeEventListener('scroll', paletteState.state.scrollResizeHandler, true);
      window.removeEventListener('resize', paletteState.state.scrollResizeHandler);
      paletteState.state.scrollResizeHandler = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Selection feed
  //
  // The palette listens for a 'devtool:palette-show' CustomEvent on the
  // document. design.js dispatches that event from selectElement() with
  // detail = { element }. This keeps the palette decoupled from design's
  // internal state — anything that wants to drive the palette can dispatch
  // the same event.
  // ---------------------------------------------------------------------------
  function attachSelectionListener() {
    if (paletteState.state.selectionListener) return;
    paletteState.state.selectionListener = function(e) {
      if (!e || !e.detail || !e.detail.element) return;
      paletteCard.show(e.detail.element, e.detail.selection);
    };
    document.addEventListener('devtool:palette-show', paletteState.state.selectionListener);
    document.addEventListener('devtool:selection-change', function(e) {
      if (!paletteState.state.paletteEl || !e || !e.detail) return;
      paletteState.state.selectedElements = Array.isArray(e.detail.selection) ? e.detail.selection.slice() : [];
      if (!paletteState.state.userMoved) paletteCard.repositionToElement();
    });
    // A handle drag grows the element under the palette: step aside until
    // it ends, then find a clear place again.
    document.addEventListener('devtool:transform-drag', function(e) {
      if (!paletteState.state.paletteEl || !e || !e.detail) return;
      paletteState.state.paletteEl.style.opacity = e.detail.on ? '0' : '';
      paletteState.state.paletteEl.style.pointerEvents = e.detail.on ? 'none' : '';
      if (!e.detail.on) paletteCard.scheduleReposition();
    });
    // A resize-handle release (transform.js) changes the element's box: the
    // palette moves off it instead of ending up on top of the new size.
    document.addEventListener('devtool:transform-resized', function(e) {
      if (!e || !e.detail || e.detail.element !== paletteState.state.selectedElement) return;
      paletteCard.repositionToElement();
    });
  }

  return {
    attachHandlers: attachHandlers,
    detachHandlers: detachHandlers,
    attachSelectionListener: attachSelectionListener
  };
});
