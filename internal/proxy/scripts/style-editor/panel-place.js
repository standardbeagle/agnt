// Where the Inspect panel and its menus stand: size, position, dragging and avoiding
// the selected element.
window.__devtool_style_editor_part('panel-place', [
  'theme', 'state', 'grid-values', 'kit', 'page-selection', 'edit-scope', 'gradient-control',
  'value-controls', 'source-rows'
], function(
  theme, state, gridValues, kit, pageSelection, editScope, gradientControl, valueControls, sourceRows
) {
  'use strict';

  var PANEL_DEFAULT_WIDTH = theme.PANEL_DEFAULT_WIDTH;
  var PANEL_MIN_WIDTH = theme.PANEL_MIN_WIDTH;
  var PANEL_MAX_WIDTH = theme.PANEL_MAX_WIDTH;
  var PANEL_NARROW_THRESHOLD = theme.PANEL_NARROW_THRESHOLD;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var GRID_OVERLAY_MAX_TRACKS = gridValues.GRID_OVERLAY_MAX_TRACKS;

  // localStorage key for panel position and width persistence
  var STORAGE_KEY = '__devtool_style_editor_pos';

  // Clamp panel width to [PANEL_MIN_WIDTH, PANEL_MAX_WIDTH]
  function clampPanelWidth(w) {
    if (typeof w !== 'number' || isNaN(w)) return PANEL_DEFAULT_WIDTH;
    return Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, Math.round(w)));
  }

  // Apply panel width and narrow-layout attribute (< 400px)
  function applyPanelWidth(panel, width) {
    var w = clampPanelWidth(width);
    var changedLayout = (state.panelWidth < PANEL_NARROW_THRESHOLD) !== (w < PANEL_NARROW_THRESHOLD);
    state.panelWidth = w;
    if (panel) {
      panel.style.width = w + 'px';
      if (w < PANEL_NARROW_THRESHOLD) {
        panel.setAttribute('data-narrow', '1');
      } else {
        panel.removeAttribute('data-narrow');
      }
      if (changedLayout) {
        var labels = panel.querySelectorAll('[data-gradient-summary]');
        for (var i = 0; i < labels.length; i++) gradientControl.updateGradientLabel(labels[i]);
      }
    }
    return w;
  }

  // Determine which edge faces the page: left when panel centre is in the
  // right half of the viewport, otherwise right.
  function panelGripSide(posX) {
    var center = posX + state.panelWidth / 2;
    return center > window.innerWidth / 2 ? 'left' : 'right';
  }

  // Position the panel's resize grip on the edge facing the page
  function updatePanelGripSide(panel, posX) {
    if (!panel) return;
    var grip = panel.querySelector('[data-panel-grip]');
    if (!grip) return;
    var x = typeof posX === 'number' ? posX : (state.panelPosition ? state.panelPosition.x : (parseFloat(panel.style.left) || 0));
    var side = panelGripSide(x);
    grip.setAttribute('data-panel-grip', side);
    if (side === 'left') {
      grip.style.left = '0';
      grip.style.right = 'auto';
    } else {
      grip.style.left = 'auto';
      grip.style.right = '0';
    }
  }

  // Load persisted panel position and width from localStorage
  function loadPosition() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        var pos = JSON.parse(saved);
        if (pos && typeof pos === 'object') {
          if (typeof pos.w === 'number' && !isNaN(pos.w)) {
            state.panelWidth = clampPanelWidth(pos.w);
          }
          if (typeof pos.x === 'number' && typeof pos.y === 'number') {
            return pos;
          }
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  // Save panel position and width to localStorage
  function savePosition(x, y, w) {
    try {
      var width = typeof w === 'number' && !isNaN(w) ? clampPanelWidth(w) : state.panelWidth;
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ x: x, y: y, w: width }));
    } catch (e) { /* ignore */ }
  }

  // Clamp position within viewport bounds
  // The panel is at least PANEL_MIN_H tall where it is placed; below that
  // its top moves up. fitPanelHeight caps its height at what is left of the
  // viewport under its top, so the footer (Attach) never leaves the window.
  var PANEL_MIN_H = 240;
  // Shortest panel placed clear of a wide selection. Below this the header
  // clips the Quick button and editors lose their first controls.
  var PANEL_CLEAR_H = 480;
  // The launcher belongs to the shell in framed mode. Map its live rect
  // into content pixels, including the shell's zoom and frame inset.
  function launcher() {
    var context = window.__devtool_context;
    var shell = context && context.shell && context.shell();
    var owner = shell || window;
    var root = owner.__devtoolGetMountRoot ? owner.__devtoolGetMountRoot() : owner.document;
    var ring = root.querySelector('#__devtool-activity-ring');
    return ring && ring.parentNode;
  }

  function panelBounds(x, width) {
    var bounds = { top: 0, bottom: window.innerHeight - 8 };
    var bug = launcher();
    if (!bug) return bounds;
    var r = bug.getBoundingClientRect();
    if (!r.width || !r.height) return bounds;
    var scale = 1, left = 0, top = 0;
    if (bug.ownerDocument !== document) {
      var frame = window.__devtool_context.contentFrame();
      if (!frame || !frame.offsetWidth) return bounds;
      var box = frame.getBoundingClientRect();
      if (!box.width) return bounds;
      scale = box.width / frame.offsetWidth;
      left = box.left + frame.clientLeft * scale;
      top = box.top + frame.clientTop * scale;
    }
    if (x >= (r.right - left) / scale + 8 || x + (width || state.panelWidth) <= (r.left - left) / scale - 8) return bounds;
    var above = (r.top - top) / scale - 8, below = (r.bottom - top) / scale + 8;
    // A dragged launcher near the top leaves more room below it.
    if (above < PANEL_MIN_H && bounds.bottom - below > above) bounds.top = Math.max(0, below);
    else bounds.bottom = Math.min(bounds.bottom, above);
    return bounds;
  }

  function clampPosition(x, y) {
    var panelW = state.panelWidth;
    x = Math.max(0, Math.min(x, window.innerWidth - panelW));
    var bounds = panelBounds(x);
    y = Math.max(bounds.top, Math.min(y, bounds.bottom - PANEL_MIN_H));
    return { x: x, y: y };
  }

  function fitPanelHeight(panel, y, sheetHeight) {
    if (!panel) return;
    var room = Math.max(0, panelBounds(parseFloat(panel.style.left) || 0).bottom - y);
    var cap = Math.max(Math.round(window.innerHeight * 0.7), sheetHeight || 0);
    if (!sheetHeight && state.selectedElement) {
      var r = state.selectedElement.getBoundingClientRect();
      if (r.width > window.innerWidth * 0.7 && r.top - y >= PANEL_CLEAR_H + 8) room = Math.min(room, r.top - y - 8);
    }
    panel.style.maxHeight = Math.min(cap, room) + 'px';
  }

  // Keep the preferred inset and top independent of temporary viewport
  // clamps (including the narrow viewport during a full-page screenshot).
  function rememberPanelAnchor(panel, pos) {
    var right = panelGripSide(pos.x) === 'left';
    panel._anchor = { right: right, inset: right ? window.innerWidth - state.panelWidth - pos.x : pos.x, y: pos.y };
  }

  function resizePanel() {
    var panel = state.panel;
    if (!panel) return;
    sourceRows.refreshWidths();
    if (editScope.editScopeLabel().indexOf('@media ') === 0) editScope.updateScopeNote();
    var anchor = panel._anchor;
    if (!anchor) { refitPanel(); return; }
    var x = anchor.right ? window.innerWidth - state.panelWidth - anchor.inset : anchor.inset;
    var pos = clampPosition(x, anchor.y);
    var target = state.selectedElement;
    if (target) {
      var r = target.getBoundingClientRect();
      var bottom = Math.min(panelBounds(pos.x).bottom, pos.y + Math.round(window.innerHeight * 0.7));
      if (pos.x < r.right && pos.x + state.panelWidth > r.left && pos.y < r.bottom && bottom > r.top) {
        pos = avoidElement(pos, state.selectedElement);
      }
    }
    state.panelPosition = pos;
    refitPanel();
    panel._syncMenus();
  }

  function refitPanel() {
    var panel = state.panel;
    if (!panel) return;
    var pos = clampPosition(state.panelPosition.x, state.panelPosition.y);
    state.panelPosition = pos;
    panel.style.left = pos.x + 'px';
    panel.style.top = pos.y + 'px';
    fitPanelHeight(panel, pos.y);
    updatePanelGripSide(panel, pos.x);
  }

  // Default position: right side of viewport, vertically centered
  function defaultPosition() {
    var x = window.innerWidth - state.panelWidth - 20;
    var y = Math.round((window.innerHeight - 400) / 2);
    return clampPosition(x, y);
  }

  // Keep the saved position when clear. Compare full-height placements so
  // moving down never wins just by shrinking the editor to its minimum.
  function avoidElement(pos, element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return pos;
    var target = element;
    var r = target.getBoundingClientRect();
    var cs = getComputedStyle(target);
    var columns = /grid$/.test(cs.display) && gridValues.parseResolvedTrackSizes(cs.gridTemplateColumns);
    var lines = [], areas = [];
    if (columns && columns.length) {
      var line = r.left + target.clientLeft + (parseFloat(cs.paddingLeft) || 0);
      columns.slice(0, GRID_OVERLAY_MAX_TRACKS).forEach(function(size) {
        line += size;
        if (line < r.right) lines.push(line);
        line += parseFloat(cs.columnGap) || 0;
      });
      if (cs.gridTemplateAreas && cs.gridTemplateAreas !== 'none') {
        areas = Array.prototype.slice.call(target.children, 0, GRID_OVERLAY_MAX_TRACKS).map(function(child) {
          return child.getBoundingClientRect();
        });
      }
    }
    var width = state.panelWidth, height = Math.round(window.innerHeight * 0.7);
    var right = window.innerWidth - width - 20;
    var bottom = window.innerHeight - height - 8;
    function score(p) {
      var end = p.x + width, base = p.y + height;
      var w = Math.max(0, Math.min(r.right, end) - Math.max(r.left, p.x));
      var h = Math.max(0, Math.min(r.bottom, base) - Math.max(r.top, p.y));
      function spans(x) { return p.x < x + 8 && end > x - 8; }
      var top = p.y < r.top + 8 && base > r.top - 8 &&
        (spans(r.left) || spans((r.left + r.right) / 2) || spans(r.right));
      var edge = spans(r.right) && p.y < r.bottom + 8 && base > r.top - 8;
      // Charge extra for the reading edge, resize targets and lost areas.
      var first = Math.max(0, Math.min(r.left + r.width / 3, end) - Math.max(r.left, p.x));
      var cost = (w + first * 2) * h;
      lines.forEach(function(x, i) { if (spans(x)) cost += h * (i ? 16 : 48); });
      areas.forEach(function(a) {
        if (a.left >= p.x && a.right <= end && a.top >= p.y && a.bottom <= base) cost += a.width * a.height;
      });
      return { top: top, area: cost, edge: edge };
    }
    var best = score(pos);
    if (!best.area && !best.top && !best.edge) return pos;
    [clampPosition(right, 8), clampPosition(right, bottom),
      clampPosition(20, pos.y), clampPosition(20, 8), clampPosition(20, bottom)].forEach(function(candidate) {
      var next = score(candidate);
      if (next.area !== best.area ? next.area < best.area :
          next.top !== best.top ? !next.top : best.edge && !next.edge) {
        pos = candidate;
        best = next;
      }
    });
    if (best.area && r.width > window.innerWidth * 0.7) {
      var bounds = panelBounds(pos.x);
      var below = Math.max(bounds.top, r.bottom + 8);
      if (bounds.bottom - below >= PANEL_CLEAR_H) return clampPosition(pos.x, below);
      if (r.top - 8 - bounds.top >= PANEL_CLEAR_H) return clampPosition(pos.x, bounds.top);
    }
    return pos;
  }

  // Set up title bar drag behavior (matching indicator.js drag pattern)
  function setupDrag(titleBar, panel) {
    titleBar.addEventListener('mousedown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();

      var startX = e.clientX;
      var startY = e.clientY;
      var startLeft = panel.offsetLeft;
      var startTop = panel.offsetTop;
      var dragged = false;

      titleBar.style.cursor = 'grabbing';

      function onMove(e) {
        var dx = e.clientX - startX;
        var dy = e.clientY - startY;

        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragged = true;

        if (dragged) {
          var pos = clampPosition(startLeft + dx, startTop + dy);
          panel.style.left = pos.x + 'px';
          panel.style.top = pos.y + 'px';
          fitPanelHeight(panel, pos.y);
          state.panelPosition = pos;
          rememberPanelAnchor(panel, pos);
          updatePanelGripSide(panel, pos.x);
        }
      }

      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        pageSelection.scheduleOutlineUpdate();
        try { window.__devtool_core.endDragShield(); } catch (e) { /* optional */ }
        titleBar.style.cursor = 'grab';

        if (dragged && state.panelPosition) {
          savePosition(state.panelPosition.x, state.panelPosition.y, state.panelWidth);
        }
      }

      try { window.__devtool_core.beginDragShield(); } catch (e) { /* optional */ }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // Set up horizontal resize drag on the panel edge grip
  function setupResizeGrip(grip, panel) {
    grip.addEventListener('pointerdown', function(e) {
      if (typeof e.button === 'number' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      var startX = e.clientX;
      var startWidth = state.panelWidth;
      var startLeft = state.panelPosition ? state.panelPosition.x : (parseFloat(panel.style.left) || 0);
      var startTop = state.panelPosition ? state.panelPosition.y : (parseFloat(panel.style.top) || 0);
      var startRight = startLeft + startWidth;
      var side = grip.getAttribute('data-panel-grip') || panelGripSide(startLeft);
      var pointerId = e.pointerId;

      if (typeof grip.setPointerCapture === 'function' && typeof pointerId === 'number') {
        try { grip.setPointerCapture(pointerId); } catch (err) { /* ignore */ }
      }
      try { window.__devtool_core.beginDragShield(); } catch (err) { /* optional */ }

      function onMove(ev) {
        var dx = ev.clientX - startX;
        var nextW;
        if (side === 'left') {
          nextW = clampPanelWidth(startWidth - dx);
          var nextLeft = Math.max(0, startRight - nextW);
          applyPanelWidth(panel, nextW);
          panel.style.left = nextLeft + 'px';
          state.panelPosition = { x: nextLeft, y: startTop };
        } else {
          nextW = clampPanelWidth(startWidth + dx);
          applyPanelWidth(panel, nextW);
          state.panelPosition = { x: startLeft, y: startTop };
        }
        refitPanel();
        rememberPanelAnchor(panel, state.panelPosition);
      }

      function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        if (typeof grip.releasePointerCapture === 'function' && typeof pointerId === 'number') {
          try { grip.releasePointerCapture(pointerId); } catch (err) { /* ignore */ }
        }
        try { window.__devtool_core.endDragShield(); } catch (err) { /* optional */ }
        var x = state.panelPosition ? state.panelPosition.x : startLeft;
        var y = state.panelPosition ? state.panelPosition.y : startTop;
        updatePanelGripSide(panel, x);
        savePosition(x, y, state.panelWidth);
      }

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  }

  // Borrow room only for the lifetime of the editor. Editors have several
  // close paths (including removal by another editor), all of which detach it.
  function growForSheet(panel, menu, content, panelRect, rect) {
    if (!content || !rect.width || rect.height >= 320 || panel._sheetGrowth) return rect;
    var height = Math.ceil(panelRect.height - rect.height + 320);
    var bounds = panelBounds(panelRect.left);
    var y = Math.min(panelRect.top, Math.max(8, bounds.top, bounds.bottom - height));
    var style = panel.style;
    var top = style.top, maxHeight = style.maxHeight, left = style.left;
    style.top = y + 'px';
    fitPanelHeight(panel, y, height);
    var fittedTop = style.top, fittedMax = style.maxHeight;
    function restore() {
      if (panel.contains(menu)) return;
      observer.disconnect();
      panel._sheetGrowth = null;
      if (style.top !== fittedTop || style.left !== left || style.maxHeight !== fittedMax) return;
      style.top = top;
      style.maxHeight = maxHeight;
    }
    var observer = new MutationObserver(restore);
    observer.observe(panel, { childList: true });
    panel._sheetGrowth = restore;
    return content.getBoundingClientRect();
  }

  // revealInPanel makes an element inside the panel visible before a menu
  // is placed against it: it opens a folded section or the "Show all"
  // defaults that hold it, then scrolls it into view in the content box. A
  // popover opened from a hidden row (through the API, a shortcut or a
  // test) was placed against a 0x0 rect at the viewport's top-left, above
  // the panel.
  function revealInPanel(el, panelEl) {
    if (!el || !panelEl || !panelEl.contains(el)) return;
    var chain = [];
    for (var n = el; n && n !== panelEl; n = n.parentNode) chain.push(n);
    for (var i = chain.length - 1; i >= 0; i--) {
      var node = chain[i];
      if (!node.style || node.style.display !== 'none') continue;
      if (typeof node.__devtoolReveal === 'function') node.__devtoolReveal();
    }
    var row = el.closest ? el.closest('[data-property-row]') : null;
    var target = row || el;
    if (target.scrollIntoView) target.scrollIntoView({ block: 'nearest' });
    // When both fit, reveal the complete diagram with its labelled corners.
    var content = panelEl.querySelector('#__devtool-style-content');
    var box = state.boxModelContainer;
    if (content && box && content.contains(box) && content.contains(target) &&
        content.scrollTop > 0 && content.scrollTop < box.offsetHeight) {
      var fits = target.getBoundingClientRect().bottom + content.scrollTop <= content.getBoundingClientRect().bottom;
      content.scrollTop = fits ? 0 : box.offsetHeight;
    }
  }

  function placeMenu(anchorEl, menuEl, panelEl) {
    menuEl._anchorEl = anchorEl;
    var pEl = panelEl || state.panel || null;
    // A replacement can open before the removal observer runs.
    if (pEl && pEl._sheetGrowth) pEl._sheetGrowth();
    if (pEl && pEl.contains && pEl.contains(anchorEl)) revealInPanel(anchorEl, pEl);
    var boundsEl = (pEl && pEl.querySelector) ? pEl.querySelector('#__devtool-style-content') : null;
    var cRect = boundsEl ? boundsEl.getBoundingClientRect() : null;
    var pRect = pEl ? pEl.getBoundingClientRect() : null;
    if (!cRect || (cRect.width === 0 && cRect.height === 0 && pRect && (pRect.width > 0 || pRect.height > 0))) {
      cRect = pRect;
    }
    if (!cRect) {
      cRect = {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
        width: window.innerWidth,
        height: window.innerHeight
      };
    }

    if (anchorEl.cssInput) valueControls.mountEditorCSS(anchorEl, menuEl);

    // Measure at the final width, without a previous sheet's height or Back.
    var existingBack = menuEl.querySelector('[data-menu-back]');
    if (existingBack) existingBack.parentNode.removeChild(existingBack);
    var close = menuEl.querySelector('[data-popover-close]');
    if (close) close.hidden = false;
    var style = menuEl.style;
    if (menuEl.getAttribute('data-menu-mode') === 'sheet') {
      style.height = menuEl._naturalHeight;
      style.maxHeight = menuEl._naturalMaxHeight;
    }
    style.boxSizing = 'border-box';
    style.position = 'fixed';
    style.minWidth = '0';
    // All kit editors own the content box. Only anchored menus need the
    // fit calculation and the fallback Back action below.
    if (menuEl.getAttribute('data-ui-kit') === 'popover') {
      style.overflow = 'hidden';
      cRect = growForSheet(pEl, menuEl, boundsEl, pRect, cRect);
      kit.fitSheet(menuEl, cRect);
      menuEl.setAttribute('data-menu-mode', 'sheet');
      Array.prototype.forEach.call(menuEl.querySelectorAll('[data-popover-scroll]'), kit.watchMenuScroll);
      return { mode: 'sheet', left: cRect.left, top: cRect.top };
    }
    style.left = cRect.left + 'px';
    style.maxWidth = style.width = cRect.width + 'px';
    style.overflowY = 'auto';

    var aRect = anchorEl.getBoundingClientRect();
    var compact = menuEl.hasAttribute('data-unit-menu');
    if (compact) {
      var width = Math.min(cRect.width, Math.max(72, Math.min(96, aRect.width)));
      style.minWidth = Math.min(72, width) + 'px';
      style.maxWidth = '96px';
      style.width = width + 'px';
      style.left = Math.max(cRect.left, Math.min(cRect.right, aRect.right) - width) + 'px';
    }
    var menuH = menuEl.getBoundingClientRect().height;
    var hasBox = aRect.width > 0 || aRect.height > 0;
    var aTop = Math.min(Math.max(aRect.top, cRect.top), cRect.bottom);
    var aBottom = Math.min(Math.max(aRect.bottom, cRect.top), cRect.bottom);
    var spaceBelow = hasBox ? cRect.bottom - aBottom : -1;
    var spaceAbove = hasBox ? aTop - cRect.top : -1;
    var mode;
    var top;
    if (spaceBelow >= menuH) {
      mode = 'below';
      top = aBottom + Math.min(2, spaceBelow - menuH);
    } else if (spaceAbove >= menuH) {
      mode = 'above';
      top = aTop - menuH - Math.min(2, spaceAbove - menuH);
    } else {
      mode = 'sheet';
      top = cRect.top;
      menuEl._naturalHeight = style.height;
      menuEl._naturalMaxHeight = style.maxHeight;
      style.maxHeight = style.height = cRect.height + 'px';
      if (close) close.hidden = true;

      var kitHeader = menuEl.querySelector('[data-ui-kit="header"]');
      var backBtn = kitHeader ? ui.iconButton('Back', 'back', null, true) : document.createElement('button');
      backBtn.type = 'button';
      backBtn.setAttribute('data-menu-back', '1');
      backBtn.setAttribute('aria-label', 'Back');
      if (!kitHeader) backBtn.textContent = '\u2190 Back';
      if (!kitHeader) backBtn.style.cssText = [
        'min-height:28px;min-width:28px',
        'display: flex',
        'align-items: center',
        'gap: 4px',
        'background: none',
        'border: none',
        'border-bottom: 1px solid ' + TOKENS.colors.border,
        'color: ' + TOKENS.colors.text,
        'font-size: 12px',
        'padding: 6px 8px',
        'cursor: pointer',
        'text-align: left',
        'width: 100%',
        'flex-shrink: 0'
      ].join(';');
      backBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (typeof menuEl._closeMenu === 'function') {
          menuEl._closeMenu();
        } else if (menuEl.parentNode) {
          menuEl.parentNode.removeChild(menuEl);
        }
      });
      var backParent = kitHeader || menuEl;
      backParent.insertBefore(backBtn, backParent.firstChild);
    }

    style.top = top + 'px';
    menuEl.setAttribute('data-menu-mode', mode);
    var body = menuEl.querySelector('[data-popover-scroll]');
    kit.watchMenuScroll(menuEl);
    if (body) kit.watchMenuScroll(body);
    return { mode: mode, left: parseFloat(style.left), top: top };
  }

  // Scroll to and focus the first input for the given box model region.
  // region is one of 'margin', 'border', 'padding'.
  function scrollToBoxModelInput(region) {
    // Panel-scoped lookup — getElementById cannot see into the shadow-root mount.
    var content = state.panel ? state.panel.querySelector('#__devtool-style-content') : null;
    if (!content) return;

    // Map region to the first CSS property name to find the matching input
    var target;
    if (region === 'margin') target = 'margin-top';
    else if (region === 'padding') target = 'padding-top';
    else if (region === 'border') target = 'border-top-width';
    else return;

    var row = content.querySelector('[data-property-row="' + target + '"]');
    if (!row) return;
    revealInPanel(row, state.panel);
    var field = row.querySelector('input, select');
    if (field) field.focus();
  }

  return {
    applyPanelWidth: applyPanelWidth,
    panelGripSide: panelGripSide,
    updatePanelGripSide: updatePanelGripSide,
    loadPosition: loadPosition,
    launcher: launcher,
    panelBounds: panelBounds,
    clampPosition: clampPosition,
    fitPanelHeight: fitPanelHeight,
    rememberPanelAnchor: rememberPanelAnchor,
    resizePanel: resizePanel,
    refitPanel: refitPanel,
    defaultPosition: defaultPosition,
    avoidElement: avoidElement,
    setupDrag: setupDrag,
    setupResizeGrip: setupResizeGrip,
    revealInPanel: revealInPanel,
    placeMenu: placeMenu,
    scrollToBoxModelInput: scrollToBoxModelInput
  };
});
