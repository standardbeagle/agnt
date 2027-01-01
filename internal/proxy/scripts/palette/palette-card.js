// The palette itself: showing, following the element and hiding.
window.__devtool_part('palette/palette-card', [
  'palette/shared', 'palette/palette-state', 'palette/element-kind', 'palette/palette-place',
  'palette/edits', 'palette/palette-controls', 'palette/selection-events'
], function(
  shared, paletteState, elementKind, palettePlace, edits, paletteControls, selectionEvents
) {
  'use strict';

  var pageDom = window.__devtool_page;
  var PALETTE_WIDTH = 288;
  var PALETTE_HEIGHT_GUESS = 80;
  var paletteTheme = window.__devtoolTokens ? window.__devtoolTokens.theme() : {
    primary: '#6366f1',
    surface: '#ffffff',
    border: '#e2e8f0',
    text: '#1e293b',
    textMuted: '#64748b',
    textInverse: '#ffffff',
    error: '#ef4444'
  };
  var activeFill = paletteTheme.primarySolid || paletteTheme.primary;
  var activeText = paletteTheme.onPrimary || paletteTheme.textInverse;

    function show(element, selection) {
    if (!element || element.nodeType !== 1) return;

    // If already showing for a different element, tear down first so we
    // get a fresh control bank for the new element type. The teardown is
    // silent: this is a re-selection, not a deselect, so the style editor
    // must not hear "deselect" (it would close) — it hears the "select"
    // dispatched below instead.
    teardown(false);

    paletteState.state.selectedElement = element;
    paletteState.state.selectedElements = Array.isArray(selection) ? selection.slice() : [];
    paletteState.state.elementType = elementKind.classifyElement(element);
    paletteState.state.userMoved = false;
    paletteState.state.userPos = null;

    var palette = document.createElement('div');
    palette.id = '__devtool-palette';
    palette.dataset.devtoolPalette = 'true';
    palette.dataset.elementType = paletteState.state.elementType;
    palette.setAttribute('role', 'toolbar');
    palette.setAttribute('aria-label', 'Quick style palette');
    palette.style.cssText = 'position:fixed;z-index:' + (window.__devtoolTokens ? window.__devtoolTokens.z.panel : 2147483644);
    var bank = document.createElement('div');
    bank.dataset.paletteBank = '';
    palette.appendChild(bank);
    bank.style.cssText = [
      'position: relative', 'box-sizing: border-box',

      'width: ' + PALETTE_WIDTH + 'px',
      'max-width: ' + PALETTE_WIDTH + 'px',
      'background: ' + paletteTheme.surface,
      'border: 1px solid #79889c',
      'border-radius: 10px',
      'padding: 8px 8px 8px 20px',
      'box-shadow: 0 4px 16px rgba(0,0,0,0.12)',
      'z-index: ' + (window.__devtoolTokens ? window.__devtoolTokens.z.panel : 2147483644),
      'display: flex',
      'flex-direction: column',
      'gap: 6px',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    ].join(';');

    var fieldStyle = document.createElement('style');
    var homeSelector = '[data-palette-home] #__devtool-palette ';
    fieldStyle.textContent = homeSelector + '{position:relative!important;z-index:auto!important}' +
      homeSelector + '[data-palette-bank]{display:flex;flex-direction:row!important;flex-wrap:wrap;' +
      'max-width:100%!important;width:100%!important;padding:4px 8px!important;box-shadow:none!important;border:0!important;border-radius:0!important;z-index:auto!important}' +
      homeSelector + '[data-palette-group]{flex:1 1 144px!important;padding-top:0!important;border-top:none!important}' +
      homeSelector + '[data-palette-group=Type],' + homeSelector + '[data-palette-group=Box]{flex-basis:100%!important;padding-right:112px}' +
      '[data-palette-home]:not([data-show-more]) [data-palette-group]:is([data-palette-group=Layout],[data-palette-group=Opacity]){display:none!important}' +
      '@container quick (max-width:390px){[data-palette-home]:not([data-show-more]) :is([data-palette-ctl=line-height],[data-palette-ctl=font-style-italic],[data-palette-group=Box] [data-palette-ctl=color]){display:none!important}}' +
      homeSelector + '[data-palette-group=Layout]:has([data-palette-ctl=align-pad]){flex-basis:168px!important}' +
      homeSelector + '[data-palette-group=Opacity]{flex-basis:124px!important;gap:4px!important}' +
      homeSelector + '[data-palette-ctl=delete]{padding-left:4px!important}' +
      homeSelector + '.__devtool-palette-handle,' + homeSelector + '[data-palette-scope]{display:none!important}' +
      '#__devtool-palette input[type=number]::-webkit-inner-spin-button,' +
      '#__devtool-palette input[type=number]::-webkit-outer-spin-button { appearance:none; margin:0; }';
    palette.appendChild(fieldStyle);

    // Drag handle — small grip on the left, doubles as element-type badge.
    var handle = document.createElement('div');
    handle.className = '__devtool-palette-handle';
    handle.textContent = '⋮⋮';
    handle.title = 'Drag to move • ' + paletteState.state.elementType;
    handle.setAttribute('aria-hidden', 'true');
    handle.style.cssText = [
      'cursor: grab',
      'color: ' + paletteTheme.textMuted,
      'font-size:12px;position:absolute;inset:0 auto 0 0;width:16px;display:grid;place-items:center',
      'text-align: center',
      'user-select: none',
      'flex-shrink: 0'
    ].join(';');
    // Keep each related set on one line. Flexible fields share the space
    // left by the grip, swatches and icon buttons.
    var controls = paletteControls.controlsFor(element);
    var groups = {
      Type: ['font-size', 'font-weight-bold', 'font-style-italic', 'color', 'line-height'],
      Box: ['padding', 'border-radius', 'background-color', 'object-fit'],
      Layout: ['display', 'text-align', 'flex-direction', 'align-pad', 'gap'],
      Opacity: ['opacity', 'delete']
    };
    // Buttons have two swatches and no other type controls.
    if (paletteState.state.elementType === 'button') {
      delete groups.Type;
      groups.Box.push('color');
    }
    Object.keys(groups).forEach(function(name) {
      var group = document.createElement('div');
      group.dataset.paletteGroup = name;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', name);
      group.style.cssText = 'display:flex;align-items:flex-end;gap:6px;flex:none;min-width:0';
      if (name === 'Type' || name === 'Opacity') group.style.gap = '10px';
      groups[name].forEach(function(id) {
        var descriptor = controls.filter(function(d) { return d.id === id; })[0];
        if (!descriptor) return;
        var ctl = group.appendChild(paletteControls.buildControl(descriptor, element));
        var field = ctl.querySelector('input,select');
        if (descriptor.kind === 'alignpad') {
          // The open pad needs a full line of its own.
          group.style.flexWrap = 'wrap';
          var pad = ctl.lastChild;
          ctl.style.cssText += ';flex-direction:column;align-items:flex-start;gap:2px';
          var column = document.createElement('div');
          column.style.cssText = 'display:flex;flex-direction:column;gap:2px';
          column.appendChild(ctl.firstChild);
          column.appendChild(ctl.firstChild);
          ctl.style.display = 'contents';
          ctl.insertBefore(column, pad);
          pad.style.order = '1';
          pad.style.flexBasis = '100%';
          pad.style.justifyContent = 'center';
        } else if (id === 'opacity') {
          ctl.style.cssText += ';flex:1;min-width:0;display:grid;grid-template-columns:auto 1fr;gap:2px 6px';
          ctl.firstChild.style.gridColumn = '1 / -1';
          var slider = document.createElement('input');
          slider.type = 'range';
          slider.min = field.min;
          slider.max = field.max;
          slider.step = field.step;
          slider.value = field.value;
          slider.hidden = field.placeholder === 'Mixed';
          slider.setAttribute('aria-label', 'Opacity slider');
          slider.style.cssText = 'min-width:0;width:100%;height:28px;margin:0;accent-color:' + paletteTheme.primary;
          slider.oninput = function() {
            field.value = slider.value;
            field.dispatchEvent(new Event('input', { bubbles: true }));
          };
          field.addEventListener('input', function() { slider.value = field.value; });
          ctl.appendChild(slider);
        } else if (id === 'delete') {
          ctl.style.paddingLeft = '10px';
          ctl.style.borderLeft = '1px solid #cbd5e1';
        } else if (field) {
          ctl.style.cssText += ';flex-direction:column;align-items:flex-start;gap:2px';
          if (descriptor.kind !== 'swatch') {
            ctl.style.cssText += ';flex:1 1 0;min-width:0';
            field.style.cssText += ';align-self:stretch;flex:none;min-inline-size:0;max-width:100%;box-sizing:border-box';
            if (name !== 'Type') field.style.width = '100%';
          }
        }
      });
      if (!group.childElementCount) return;
      if (!bank.childElementCount) bank.appendChild(handle);
      else group.style.cssText += ';padding-top:6px;border-top:1px solid ' + paletteTheme.border;
      bank.appendChild(group);
    });
    paletteState.state.paletteEl = palette;

    // Mount into the devtool shadow root (style isolation from host page);
    // falls back to document.body when shadow-root.js is unavailable.
    var mount = pageDom.agntRoot(); // agnt's own UI root, not the page
    observePanel(palette, bank);
    paletteControls.showScopeBadge();
    var home = mount.querySelector('[data-palette-home]');
    var toggle = mount.querySelector('[data-palette-float]');
    function place(away) {
      if (home && home.placeActions) home.placeActions(away);
      if (toggle) {
        toggle.textContent = away ? '↙' : '↗';
        toggle.setAttribute('aria-pressed', String(away));
        toggle.setAttribute('aria-label', away ? 'Dock quick palette' : 'Float quick palette');
        toggle.style.background = away ? activeFill : paletteTheme.surface;
        toggle.style.color = away ? activeText : paletteTheme.text;
        toggle.title = away ? 'Return the quick palette to the panel' : 'Float the quick palette beside the selection';
      }
      palette.style.visibility = '';
      palette.style.left = palette.style.top = '';
      paletteState.state.userMoved = false;
      (home && !away ? home : mount).appendChild(palette);
    }
    palette.returnToPanel = function() {
      if (!home) {
        palette.style.visibility = 'hidden';
        return;
      }
      place(false);
      // A failed float must stay visible even if the first ResizeObserver
      // callback marks the header short after we've already docked.
      var quick = mount.querySelector('[data-quick-toggle][aria-expanded=false]');
      if (quick) quick.click();
      if (toggle) toggle.title = 'No clear space beside the selection. Try floating again after moving the panel.';
    };
    palette.toggleFloat = function() {
      shared.floating = palette.parentNode === home;
      try { window.localStorage.setItem(shared.floatKey, shared.floating ? '1' : '0'); } catch (e) { /* session only */ }
      place(shared.floating);
      repositionToElement();
    };
    place(shared.floating);

    // Measure the full bank after mounting, including wrapped controls.
    repositionToElement();

    // Wire dismiss handlers (Escape, click-outside) and live-reposition
    // (scroll, resize).
    selectionEvents.attachHandlers(handle);

    // Notify the panel that selection has changed so it can re-target if
    // already open. Suppressed when applyingRemote is set (i.e. show() was
    // invoked from within an inbound design-state listener — currently no
    // such path exists, but the guard makes future composition safe).
    if (!shared.applyingRemote) {
      edits.dispatchDesignState({
        source: 'palette',
        kind: 'select',
        selector: edits.currentSelector(),
        element: element
      });
    }

    return palette;
  }

  // hide dismisses the palette (Escape, a press outside agnt's UI, delete)
  // and tells the other surfaces it was deselected.
  function hide() {
    teardown(true);
  }

  function teardown(notify) {
    var hadSelection = !!paletteState.state.selectedElement;
    if (paletteState.state.paletteEl && paletteState.state.paletteEl.parentNode) {
      if (paletteState.state.paletteEl.panelObserver) paletteState.state.paletteEl.panelObserver.disconnect();
      if (paletteState.state.paletteEl.observer) paletteState.state.paletteEl.observer.disconnect();
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('palette-align');
      paletteState.state.paletteEl.parentNode.removeChild(paletteState.state.paletteEl);
    }
    paletteState.state.paletteEl = null;
    paletteState.state.selectedElement = null;
    paletteState.state.selectedElements = [];
    paletteState.state.elementType = null;
    // Drop the undo stack: undoing into an unselected element would mutate
    // page state with no visible surface, which breaks the spec invariant
    // that undo is observable across both surfaces.
    shared.undoStack = [];
    selectionEvents.detachHandlers();
    // Notify the panel only if we actually had a selection — hide() is
    // also called at the top of show() to tear down before re-mount, and
    // a no-op deselect would race with the subsequent edit event.
    if (notify && hadSelection && !shared.applyingRemote) {
      edits.dispatchDesignState({ source: 'palette', kind: 'deselect' });
    }
  }

  var repositionPending = false;
  function scheduleReposition() {
    if (repositionPending) return;
    repositionPending = true;
    requestAnimationFrame(function() {
      repositionPending = false;
      repositionToElement();
    });
  }

  function observePanel(palette, bank) {
    var panel = pageDom.agntRoot().querySelector('#__devtool-style-panel');
    if (panel && window.MutationObserver) {
      palette.syncSheet = function() {
        var sheet = pageDom.agntRoot().querySelector('[data-menu-mode=sheet]');
        var pseudo = /::(?:before|after)$/.test(paletteState.state.scopeLabel);
        var hide = pseudo || !!sheet;
        palette.style.display = hide ? 'none' : '';
        return hide;
      };
      palette.panelObserver = new MutationObserver(function(records) {
        function hasSheet(node) {
          return node.nodeType === 1 && (node.dataset.menuMode === 'sheet' || node.querySelector('[data-menu-mode=sheet]'));
        }
        if (records.some(function(record) {
          return record.target === panel || record.attributeName === 'data-menu-mode' ||
            Array.prototype.some.call(record.addedNodes, hasSheet) || Array.prototype.some.call(record.removedNodes, hasSheet);
        }) && !palette.syncSheet()) scheduleReposition();
      });
      palette.panelObserver.observe(panel, { attributes:true, attributeFilter:['style'], childList:true });
      palette.panelObserver.observe(pageDom.agntRoot(), {attributes:true, attributeFilter:['data-menu-mode'], childList:true, subtree:true});
    }
    if (window.ResizeObserver) {
      palette.observer = new ResizeObserver(scheduleReposition);
      palette.observer.observe(bank);
      if (panel) palette.observer.observe(panel);
    }
  }

  function repositionToElement() {
    var palette = paletteState.state.paletteEl;
    if (!palette || !palette.isConnected || !pageDom.doc() || !paletteState.state.selectedElement || paletteState.state.userMoved || paletteState.state.dragging) return;
    if (palette.syncSheet && palette.syncSheet()) return;
    if (palette.parentElement && palette.parentElement.hasAttribute('data-palette-home')) return;
    var bank = palette.querySelector('[data-palette-bank]');
    var targets = edits.getSelectedElements().filter(function(el) { return el && el.isConnected; });
    var rects = targets.map(function(el) { return el.getBoundingClientRect(); });
    var root = pageDom.agntRoot();
    var panel = root.querySelector('#__devtool-style-panel');
    var p = panel && panel.getBoundingClientRect();
    if (p && !p.width) p = null;
    var obstacles = [];
    var ring = root.querySelector('#__devtool-activity-ring');
    if (ring) obstacles.push(ring.parentNode.getBoundingClientRect());
    var ui = root.querySelectorAll('[data-menu-mode],[data-unit-menu]');
    for (var i = 0; i < ui.length; i++) {
      var r = ui[i].getBoundingClientRect();
      if (r.width && r.height) obstacles.push(r);
    }
    var map = palettePlace.obstacleMap(targets, window.innerWidth, window.innerHeight);
    var pos = palettePlace.computeMultiPosition(rects, window.innerWidth, window.innerHeight, bank.scrollHeight ? bank.scrollHeight + 2 : PALETTE_HEIGHT_GUESS,
      p ? obstacles.concat(p) : obstacles, targets, bank.offsetWidth, map);
    if (!pos) return palette.returnToPanel();
    palette.style.visibility = '';
    palette.style.left = pos.x + 'px';
    palette.style.top = pos.y + 'px';
  }

  return {
    show: show,
    hide: hide,
    scheduleReposition: scheduleReposition,
    repositionToElement: repositionToElement
  };
});
