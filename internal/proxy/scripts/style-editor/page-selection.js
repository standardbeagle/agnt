// Picking elements on the page, the set that is selected and its outlines.
window.__devtool_style_editor_part('page-selection', [
  'theme', 'state', 'kit', 'panel-place', 'change-ledger', 'edit-scope', 'rule-target', 'design-state',
  'attachments', 'frame-owner', 'inspect-panel'
], function(
  theme, state, kit, panelPlace, changeLedger, editScope, ruleTarget, designState, attachments,
  frameOwner, inspectPanel
) {
  'use strict';

  var SE_Z = theme.SE_Z;

  var SELECTION_CAP = 200;

  function isInSelection(element) {
    if (!element) return false;
    for (var i = 0; i < state.selection.length; i++) {
      if (state.selection[i] === element) return true;
    }
    return false;
  }

  function clearSelectionOutlines() {
    if (state.outlineRaf) {
      cancelAnimationFrame(state.outlineRaf);
      state.outlineRaf = 0;
    }
    if (state.outlineContainer && state.outlineContainer.parentNode) {
      state.outlineContainer.parentNode.removeChild(state.outlineContainer);
    }
    state.outlineContainer = null;
  }

  function updateSelectionOutlines() {
    var sel = ruleTarget.targetMembers(), losses = ruleTarget.targetLosses();
    ruleTarget.updateTargetLabel(sel, losses);
    sel = sel.slice(0, SELECTION_CAP);
    if (!state.isOpen || sel.length === 0) {
      clearSelectionOutlines();
      return;
    }
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    if (!mount) return;
    if (!state.outlineContainer || !state.outlineContainer.isConnected) {
      var cont = document.createElement('div');
      cont.id = '__devtool-selection-outlines';
      cont.style.cssText = [
        'position: fixed',
        'top: 0',
        'left: 0',
        'width: 0',
        'height: 0',
        'pointer-events: none',
        'z-index: ' + SE_Z.overlay
      ].join(';');
      mount.appendChild(cont);
      state.outlineContainer = cont;
    }
    var container = state.outlineContainer;
    container.innerHTML = '';
    var bounds = sel.map(function(el) {
      return el && el.isConnected && el.getBoundingClientRect && el.getBoundingClientRect();
    });
    for (var i = 0; i < sel.length; i++) {
      var el = sel[i], rect = bounds[i];
      if (!rect) continue;
      var box = document.createElement('div');
      box.setAttribute('data-selection-outline', '1');
      if (i === 0) box.setAttribute('data-primary', '1');
      box.style.cssText = [
        'position: fixed',
        'left: ' + rect.left + 'px',
        'top: ' + rect.top + 'px',
        'width: ' + rect.width + 'px',
        'height: ' + rect.height + 'px',
        'box-sizing: border-box',
        'border: ' + (i === 0 ? '2px solid #2563eb' : '2px dashed #6366f1'),
        'background: rgba(99, 102, 241, 0.06)',
        'pointer-events: none',
        'border-radius: 2px'
      ].join(';');
      if (i && bounds.some(function(edge) {
        return edge && edge !== rect && edge.right >= rect.left - 12 && edge.left <= rect.right + 12 &&
          edge.bottom >= rect.top - 12 && edge.top <= rect.bottom + 12;
      })) {
        box.style.left = rect.left + 1 + 'px';
        box.style.top = rect.top + 1 + 'px';
        box.style.width = Math.max(0, rect.width - 2) + 'px';
        box.style.height = Math.max(0, rect.height - 2) + 'px';
      }
      if (losses.has(el)) {
        box.dataset.targetOverridden = losses.get(el).selector;
        box.style.border = '2px dashed #d97706';
      }
      container.appendChild(box);
    }
  }

  function scheduleOutlineUpdate() {
    if (state.outlineRaf) return;
    state.outlineRaf = requestAnimationFrame(function() {
      state.outlineRaf = 0;
      updateSelectionOutlines();
    });
  }

  function updatePanelHeader() {
    if (!state.panel) return;
    renderPanelTitle(state.panel, state.selector);
  }

  function renderPanelTitle(panel, selector) {
    var disp = panel.querySelector('[data-selector-display]');
    var count = panel.querySelector('[data-selection-count]');
    if (!disp || !count) return;
    count.hidden = state.selection.length < 2;
    count.textContent = count.hidden ? '' : state.selection.length + ' selected';
    var primary = state.selectedElement;
    if (!primary) {
      disp.textContent = 'No selection';
      disp.title = '';
      return;
    }
    disp.textContent = kit.displayName(primary, selector);
    disp.title = selector || disp.textContent;
  }

  function reselectElement(el, sel, xpath, screenshotId) {
    if (el !== state.selectedElement || state.selection.length > 1) {
      attachments.attachPending();
      state.ledgers = [];
    }
    state.editTarget = null;
    state.selection = [el];
    var ledger = changeLedger.getLedger(el, true);
    ledger.selector = sel;
    ledger.xpath = xpath;
    ledger.beforeScreenshotId = screenshotId;
    changeLedger.syncPrimaryLedger();
    state.shadowModels = [];
    inspectPanel.updateAttachButton();
    // A new element starts at its base style, not the last one's state.
    editScope.setScope('base');
    if (state.panel && state.panelPosition) {
      var moved = panelPlace.avoidElement(state.panelPosition, el);
      if (moved !== state.panelPosition) {
        state.panel.style.left = moved.x + 'px';
        state.panel.style.top = moved.y + 'px';
        panelPlace.fitPanelHeight(state.panel, moved.y);
        state.panelPosition = moved;
        panelPlace.rememberPanelAnchor(state.panel, moved);
        panelPlace.updatePanelGripSide(state.panel, moved.x);
      }
    }
    updatePanelHeader();
    inspectPanel.populatePanelContent(state.panel, el);
    updateSelectionOutlines();
    // Every selection path moves the palette and the resize handles to
    // the element (they follow palette-show). state.selectedElement is
    // already el, so the palette's "select" echo does not rebuild us.
    designState.dispatchPaletteShow(el);
  }

  function refreshSelectionUI(opts) {
    inspectPanel.clearPanelNotice();
    state.editTarget = null;
    changeLedger.syncPrimaryLedger();
    if (!editScope.scopeAvailable(state.scope, changeLedger.activeSelection())) editScope.setScope('base');
    updatePanelHeader();
    inspectPanel.updateAttachButton();
    editScope.applyForcedState();
    updateSelectionOutlines();
    if (state.panel && state.selectedElement) {
      inspectPanel.populatePanelContent(state.panel, state.selectedElement);
    }
    frameOwner.updateFrameLockUI();
    if (state.selectedElement && !(opts && opts.skipPalette)) {
      designState.dispatchPaletteShow(state.selectedElement);
    }
    try {
      document.dispatchEvent(new CustomEvent('devtool:selection-change', {
        detail: { selection: state.selection.slice(), primary: state.selectedElement }
      }));
    } catch (e) { /* ignore */ }
  }

  // setSelection replaces the selection list (enforcing SELECTION_CAP).
  // Returns true on success, false if refused.
  function setSelection(elements, opts) {
    var list = [];
    var arr = elements || [];
    for (var i = 0; i < arr.length; i++) {
      var el = arr[i];
      if (!el || el.nodeType !== 1 || !el.isConnected) continue;
      if (kit.isAgntDOMNode(el)) continue;
      if (list.indexOf(el) === -1) list.push(el);
    }
    if (list.length > SELECTION_CAP) {
      kit.showNotice(
        'warning',
        'Selection limit reached',
        'Cannot select ' + list.length + ' elements: selection is capped at ' + SELECTION_CAP + '.'
      );
      return false;
    }
    state.selection = list;
    for (var j = 0; j < list.length; j++) {
      changeLedger.getLedger(list[j], true);
    }
    refreshSelectionUI(opts);
    return true;
  }

  function addToSelection(element) {
    if (!element || element.nodeType !== 1 || !element.isConnected) return false;
    if (kit.isAgntDOMNode(element)) return false;
    if (isInSelection(element)) return true;
    if (state.selection.length >= SELECTION_CAP) {
      kit.showNotice(
        'warning',
        'Selection limit reached',
        'Selection is capped at ' + SELECTION_CAP + ' elements (' + state.selection.length + ' selected; cannot add more).'
      );
      return false;
    }
    state.selection.push(element);
    changeLedger.getLedger(element, true);
    refreshSelectionUI();
    return true;
  }

  function removeFromSelection(element) {
    var idx = state.selection.indexOf(element);
    if (idx === -1) return false;
    state.selection.splice(idx, 1);
    refreshSelectionUI();
    return true;
  }

  function narrowSelectionToPrimary(noticeMsg) {
    if (state.selection.length <= 1) return false;
    var prevCount = state.selection.length;
    var primary = state.selection[0];
    state.selection = [primary];
    refreshSelectionUI();
    if (noticeMsg) {
      kit.showNotice('info', 'Selection narrowed', noticeMsg);
    } else {
      kit.showNotice(
        'info',
        'Selection narrowed',
        'Narrowed selection from ' + prevCount + ' elements to primary (' + kit.displayName(primary, state.selector) + ').'
      );
    }
    return true;
  }

  window.addEventListener('scroll', scheduleOutlineUpdate, true);
  window.addEventListener('resize', scheduleOutlineUpdate);

  // Notify the indicator (shell frame under always-wrap, else this window)
  // that inspect-mode open/close state changed, so its inspect button can
  // re-render without polling isOpen() every second.
  function notifyInspectState() {
    try {
      var fn = window.__devtool_indicator_syncInspect;
		if (!fn) { fn = window.__devtool_context.shellExport('__devtool_indicator_syncInspect'); }
      if (typeof fn === 'function') fn();
    } catch (e) { /* cross-origin parent — nothing to notify */ }
  }

  // Capture a screenshot of the given element's bounding rect via the binary
  // WebSocket pipeline. Returns the context ID synchronously; the actual PNG
  // bytes are sent asynchronously. Falls back to full-page capture when no
  // element is provided. Returns null when capture prerequisites are missing.
  function captureElementScreenshot(element) {
    if (typeof html2canvas === 'undefined') {
      return null;
    }

    var core = kit.getCore();
    if (!core || !core.ws) return null;

    var ws = core.ws();
    if (!ws || ws.readyState !== WebSocket.OPEN) return null;

    var id = 'ctx_' + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);

    // Calculate capture region from element bounding rect (absolute coords)
    var opts = {
      allowTaint: true,
      useCORS: true,
      logging: false,
      scrollX: 0,
      scrollY: 0,
      windowWidth: document.documentElement.scrollWidth,
      windowHeight: document.documentElement.scrollHeight
    };

    if (element) {
      var rect = element.getBoundingClientRect();
      opts.x = rect.left + window.scrollX;
      opts.y = rect.top + window.scrollY;
      opts.width = rect.width;
      opts.height = rect.height;
    }

    html2canvas(document.body, opts).then(function(canvas) {
      canvas.toBlob(function(blob) {
        if (!blob) return;
        blob.arrayBuffer().then(function(buf) {
          var wsNow = core.ws();
          if (!wsNow || wsNow.readyState !== WebSocket.OPEN) return;
          var idBytes = new TextEncoder().encode(id);
          var frame = new Uint8Array(1 + idBytes.length + buf.byteLength);
          frame[0] = idBytes.length;
          frame.set(idBytes, 1);
          frame.set(new Uint8Array(buf), 1 + idBytes.length);
          wsNow.send(frame.buffer);
        });
      }, 'image/png');
    });

    return id;
  }

  // Start element selection mode.
  // Creates a hover-to-select overlay with crosshair cursor, highlight box,
  // and tooltip showing the CSS selector. On click, captures element reference,
  // selector, xpath, and triggers a "before" screenshot, then calls onSelect.
  // While picking, agnt's own floating surfaces (the panel, the palette)
  // step aside: they fade and stop taking the pointer, so an element they
  // cover can be hovered and picked. Restored when the pick ends.
  function setSurfacesPassThrough(on, opacity) {
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    var els = [kit.isDragStripOpen() ? null : state.panel, root.querySelector ? root.querySelector('#__devtool-palette') : null];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el) continue;
      if (on) {
        if (el.dataset.agntPassThrough === '1') continue;
        el.dataset.agntPassThrough = '1';
        el.dataset.agntPrevOpacity = el.style.opacity || '';
        el.dataset.agntPrevPointer = el.style.pointerEvents || '';
        el.style.opacity = opacity || '0.2';
        el.style.pointerEvents = 'none';
      } else if (el.dataset.agntPassThrough === '1') {
        el.style.opacity = el.dataset.agntPrevOpacity;
        el.style.pointerEvents = el.dataset.agntPrevPointer;
        delete el.dataset.agntPassThrough;
        delete el.dataset.agntPrevOpacity;
        delete el.dataset.agntPrevPointer;
      }
    }
  }

  function startSelection(onSelect) {
    if (state.selecting) return;
    state.selecting = true;
    setSurfacesPassThrough(true);

    var overlay = document.createElement('div');
    overlay.id = '__devtool-style-overlay';
    overlay.style.cssText = [
      'position: fixed',
      'top: 0',
      'left: 0',
      'right: 0',
      'bottom: 0',
      'z-index: ' + SE_Z.critical,
      'cursor: crosshair',
      'background: rgba(99, 102, 241, 0.05)'
    ].join(';');

    var highlight = document.createElement('div');
    highlight.id = '__devtool-style-highlight';
    highlight.style.cssText = [
      'position: absolute',
      'border: 2px solid #6366f1',
      'background: rgba(99, 102, 241, 0.1)',
      'pointer-events: none',
      'border-radius: 4px',
      'display: none'
    ].join(';');
    overlay.appendChild(highlight);

    var tooltip = document.createElement('div');
    tooltip.id = '__devtool-style-tooltip';
    tooltip.style.cssText = [
      'position: absolute',
      'background: #1e293b',
      'color: white',
      'padding: 4px 8px',
      'border-radius: 6px',
      'font-size: 11px',
      'font-family: ui-monospace, monospace',
      'white-space: nowrap',
      'pointer-events: none',
      'display: none'
    ].join(';');
    overlay.appendChild(tooltip);

    var instructions = document.createElement('div');
    instructions.style.cssText = [
      'position: fixed',
      'bottom: 20px',
      'left: 50%',
      'transform: translateX(-50%)',
      'background: #1e293b',
      'color: white',
      'padding: 10px 20px',
      'border-radius: 9999px',
      'font-size: 13px',
      'font-weight: 500',
      'box-shadow: 0 10px 40px rgba(0,0,0,0.15)',
      // critical, not 2147483648: that literal overflows int32 and browsers
      // clamp it anyway; the bar renders above overlay siblings by DOM order.
      'z-index: ' + SE_Z.critical
    ].join(';');
    instructions.textContent = 'Click an element to inspect \u2022 Shift+click to add/remove \u2022 ESC to finish';
    overlay.appendChild(instructions);

    var hoveredElement = null;
    // rAF-batch layout reads triggered by mousemove. The mousemove handler
    // only records the latest cursor coords; the real work (elementFromPoint
    // + getBoundingClientRect) runs once per animation frame. rafId is
    // cancelled by the teardown hook attached to the overlay.
    var rafId = 0;
    var pendingMove = null;

    function hitTest(x, y) {
      overlay.style.pointerEvents = 'none';
      var el = document.elementFromPoint(x, y);
      overlay.style.pointerEvents = 'auto';
      if (!el || (el.id && el.id.indexOf('__devtool') === 0) || kit.isAgntDOMNode(el)) return null;
      return el;
    }

    function processPendingMove() {
      rafId = 0;
      var move = pendingMove;
      pendingMove = null;
      if (!move) return;

      var el = hitTest(move.x, move.y);
      if (!el) {
        highlight.style.display = 'none';
        tooltip.style.display = 'none';
        hoveredElement = null;
        return;
      }

      hoveredElement = el;
      var rect = el.getBoundingClientRect();

      highlight.style.display = 'block';
      highlight.style.left = rect.left + 'px';
      highlight.style.top = rect.top + 'px';
      highlight.style.width = rect.width + 'px';
      highlight.style.height = rect.height + 'px';

      var selector = kit.getUtils().generateSelector(el);
      tooltip.textContent = selector;
      tooltip.style.display = 'block';
      tooltip.style.left = Math.min(rect.left, window.innerWidth - 200) + 'px';
      tooltip.style.top = Math.max(rect.top - 28, 5) + 'px';
    }

    overlay.addEventListener('mousemove', function(e) {
      pendingMove = { x: e.clientX, y: e.clientY };
      if (rafId) return; // coalesce multiple mousemove events into one frame
      rafId = requestAnimationFrame(processPendingMove);
    });

    overlay.__devtoolCancelRaf = function() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pendingMove = null;
    };

    function updatePickingInstructions() {
      var n = state.selection.length;
      if (n > 0) {
        instructions.textContent = n + ' selected \u2022 Shift+click to add/remove \u2022 ESC to finish';
      } else {
        instructions.textContent = 'Click an element to inspect \u2022 Shift+click to add/remove \u2022 ESC to finish';
      }
    }

    overlay.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();

      var element = hoveredElement;
      if (!element && (typeof e.clientX === 'number' || typeof e.clientY === 'number')) {
        element = hitTest(e.clientX || 0, e.clientY || 0);
      }
      if (!element) return;

      if (e.shiftKey) {
        if (isInSelection(element)) {
          removeFromSelection(element);
        } else {
          addToSelection(element);
        }
        updatePickingInstructions();
        return;
      }

      var selector = kit.getUtils().generateSelector(element);
      var xpath = kit.getUtils().generateXPath(element);

      // Remove overlay before screenshot so it does not appear in the capture
      removeOverlay();

      var screenshotId = captureElementScreenshot(element);

      if (typeof onSelect === 'function') {
        onSelect(element, selector, xpath, screenshotId);
      }
    });

    function finishOnEscape() {
      removeOverlay();
      if (state.isOpen && !state.panel) {
        if (state.selection.length > 0 && state.selectedElement) {
          inspectPanel.showPanel(state.selectedElement, state.selector);
          designState.dispatchPaletteShow(state.selectedElement);
        } else {
          state.isOpen = false;
        }
      }
    }

    function handleEscape(e) {
      if (e.key === 'Escape') {
        finishOnEscape();
      }
    }

    function removeOverlay() {
      state.selecting = false;
      setSurfacesPassThrough(false);
      if (typeof overlay.__devtoolCancelRaf === 'function') {
        overlay.__devtoolCancelRaf();
      }
      if (overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-select');
      }
      document.removeEventListener('keydown', handleEscape);
      state.overlay = null;
      state.escapeHandler = null;
    }

    // Escape via the shared overlay stack (top-most surface only); the
    // document listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('style-editor-select', function() {
        finishOnEscape();
      });
    } else {
      document.addEventListener('keydown', handleEscape);
      state.escapeHandler = handleEscape;
    }
    state.overlay = overlay;
    // Mount into the devtool shadow root when available; elementFromPoint
    // hit-testing still resolves page elements (pointer-events toggling).
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(overlay);
  }

  // Chrome can carry :focus-visible through a scripted focus after a
  // prevented pointer press (including a layout drag).
  var keyboardFocus = false;
  function trackFocusInput(e) {
    keyboardFocus = e.type === 'keydown';
    if (state.panel) state.panel.toggleAttribute('data-keyboard-focus', keyboardFocus);
  }
  function isKeyboardFocus() {
    return keyboardFocus;
  }
  window.addEventListener('keydown', trackFocusInput, true);
  window.addEventListener('pointerdown', trackFocusInput, true);

  return {
    SELECTION_CAP: SELECTION_CAP,
    isInSelection: isInSelection,
    clearSelectionOutlines: clearSelectionOutlines,
    updateSelectionOutlines: updateSelectionOutlines,
    scheduleOutlineUpdate: scheduleOutlineUpdate,
    renderPanelTitle: renderPanelTitle,
    reselectElement: reselectElement,
    setSelection: setSelection,
    addToSelection: addToSelection,
    removeFromSelection: removeFromSelection,
    narrowSelectionToPrimary: narrowSelectionToPrimary,
    notifyInspectState: notifyInspectState,
    captureElementScreenshot: captureElementScreenshot,
    startSelection: startSelection,
    isKeyboardFocus: isKeyboardFocus
  };
});
