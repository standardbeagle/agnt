// The handles around the element, and keeping them on it.
window.__devtool_part('transform/handles', [
  'transform/handle-state', 'transform/drag'
], function(
  handleState, drag
) {
  'use strict';

  function getUtils() { return window.__devtool_utils; }

  // ── Selection wiring ───────────────────────────────────────────────────────

  function onPaletteShow(e) {
    var el = e && e.detail && e.detail.element;
    if (!el) return;
    select(el);
  }

  function select(element) {
    // Detached-element guard — abort, no phantom handles.
    if (!element || !element.isConnected) {
      console.warn('[DevTool] transform: selected element is detached; handles not rendered');
      hide();
      return;
    }
    handleState.state.element = element;
    handleState.state.selector = safeSelector(element);
    handleState.state.xpath = getUtils().generateXPath(element);
    ensureContainer();
    showHandles();
    scheduleReposition();
  }

  // observeSize keeps the handles on the box when a style edit (padding,
  // font size, a hover preview) changes its size.
  function observeSize(element) {
    if (handleState.state.observed === element) return;
    handleState.state.observed = element;
    if (handleState.state.sizeObserver) { handleState.state.sizeObserver.disconnect(); handleState.state.sizeObserver = null; }
    if (!element || typeof window.ResizeObserver !== 'function') return;
    handleState.state.sizeObserver = new window.ResizeObserver(function() { scheduleReposition(); });
    handleState.state.sizeObserver.observe(element);
  }

  function safeSelector(element) {
    try {
      var utils = getUtils();
      if (utils && utils.generateSelector) return utils.generateSelector(element);
    } catch (e) { /* fall through */ }
    return element.tagName ? element.tagName.toLowerCase() : '';
  }

  // ── Overlay rendering ──────────────────────────────────────────────────────

  function getMountRoot() {
    return typeof window.__devtoolGetMountRoot === 'function'
      ? window.__devtoolGetMountRoot()
      : document.documentElement;
  }

  function ensureContainer() {
    if (handleState.state.container && handleState.state.container.isConnected) return;
    var container = document.createElement('div');
    container.className = '__devtool-transform-handles';
    container.style.cssText = [
      'position: fixed',
      'top: 0',
      'left: 0',
      'width: 0',
      'height: 0',
      'pointer-events: none',
      'z-index: ' + handleState.Z_INDEX
    ].join(';');

    // A thin frame around the selection, like a design tool's, under the
    // handles and never in the pointer's way.
    var frame = document.createElement('div');
    frame.dataset.transformFrame = 'true';
    frame.style.cssText = 'position: fixed; box-sizing: border-box; border: 1px solid #2563eb; pointer-events: none; display: none';
    container.appendChild(frame);
    handleState.state.frame = frame;

    handleState.HANDLES.forEach(function(def) {
      var h = makeHandle(def);
      handleState.state.handles[def.key] = h;
      container.appendChild(h);
    });

    handleState.state.moveGrip = makeMoveGrip();
    container.appendChild(handleState.state.moveGrip);

    var root = getMountRoot();
    root.appendChild(container);
    // Keep offset and resize handles clear of the drag strip.
    if (window.MutationObserver) {
      new MutationObserver(function(records) {
        if (!handleState.state.element) return;
        function strip(n) { return n.nodeType === 1 && n.matches('[data-drag-strip]'); }
        if (records.some(function(r) {
          return Array.prototype.some.call(r.addedNodes, strip) || Array.prototype.some.call(r.removedNodes, strip);
        })) scheduleReposition();
      }).observe(root, {childList:true, subtree:true});
    }
    handleState.state.container = container;
  }

  function makeHandle(def) {
    var h = document.createElement('div');
    h.dataset.transformHandle = def.key;
    h.style.cssText = [
      'position: fixed',
      'width: ' + handleState.HANDLE_SIZE + 'px',
      'height: ' + handleState.HANDLE_SIZE + 'px',
      'box-sizing: border-box',
      'background: #ffffff',
      'border: 1.5px solid #2563eb',
      'border-radius: 2px',
      'pointer-events: auto',
      'cursor: ' + def.cursor,
      'display: none'
    ].join(';');
    h.addEventListener('pointerdown', function(ev) { drag.startDrag(ev, def, h); });
    return h;
  }

  function makeMoveGrip() {
    var g = document.createElement('div');
    g.dataset.transformHandle = 'move';
    g.title = 'Drag to move';
    g.style.cssText = [
      'position: fixed',
      'width: 18px',
      'height: 18px',
      'box-sizing: border-box',
      'background: #2563eb',
      'border: 2px solid #ffffff',
      'border-radius: 50%',
      'pointer-events: auto',
      'cursor: move',
      'display: none'
    ].join(';');
    g.addEventListener('pointerdown', function(ev) {
      drag.startDrag(ev, { key: 'move', move: true }, g);
    });
    return g;
  }

  function showHandles() {
    if (handleState.state.frame) handleState.state.frame.style.display = 'block';
    reposition();
    watchMoves();
  }

  // watchMoves keeps the handles on the box when the page moves it without
  // a size change (a sibling grows, content loads above): a light check of
  // the box each 200ms while something is selected.
  function watchMoves() {
    if (handleState.state.moveTimer) return;
    var last = '';
    handleState.state.moveTimer = setInterval(function() {
      if (!handleState.state.element) { clearInterval(handleState.state.moveTimer); handleState.state.moveTimer = null; return; }
      if (handleState.state.dragging) return;
      var r = handleState.state.element.getBoundingClientRect();
      var key = r.left + ',' + r.top + ',' + r.width + ',' + r.height;
      if (key !== last) { last = key; scheduleReposition(); }
    }, 200);
  }

  function hide() {
    if (handleState.state.dragging) drag.cancelDrag();
    drag.removeReadout();
    handleState.state.element = null;
    handleState.state.selector = null;
    handleState.state.xpath = null;
    observeSize(null);
    eachHandle(function(h) { h.style.display = 'none'; });
    if (handleState.state.moveGrip) handleState.state.moveGrip.style.display = 'none';
    if (handleState.state.frame) handleState.state.frame.style.display = 'none';
    if (handleState.state.moveTimer) { clearInterval(handleState.state.moveTimer); handleState.state.moveTimer = null; }
  }

  function eachHandle(fn) {
    for (var k in handleState.state.handles) {
      if (Object.prototype.hasOwnProperty.call(handleState.state.handles, k)) fn(handleState.state.handles[k]);
    }
  }

  // reposition places every handle on the element's current viewport rect.
  function reposition() {
    if (!handleState.state.element) return;
    if (!handleState.state.element.isConnected) {
      console.warn('[DevTool] transform: element detached; hiding handles');
      hide();
      return;
    }
    var target = handleState.state.element;
    observeSize(target);
    var rect = target.getBoundingClientRect();
    if (handleState.state.frame) {
      handleState.state.frame.style.left = rect.left + 'px';
      handleState.state.frame.style.top = rect.top + 'px';
      handleState.state.frame.style.width = rect.width + 'px';
      handleState.state.frame.style.height = rect.height + 'px';
    }
    var small = rect.width < 48 || rect.height < 32 || getComputedStyle(target).display === 'list-item';
    var obstacles = Array.prototype.map.call(getMountRoot().querySelectorAll('[data-drag-strip]'), function(label) {
      return label.getBoundingClientRect();
    });
    function overlapsStrip(x, y, size) {
      return obstacles.some(function(b) {
        return b.left < x + size && b.right > x && b.top < y + size && b.bottom > y;
      });
    }
    var size = small ? 6 : handleState.HANDLE_SIZE;
    handleState.HANDLES.forEach(function(def) {
      var h = handleState.state.handles[def.key];
      if (!h) return;
      var gap = small ? 4 + size / 2 : 0;
      var x = rect.left + rect.width * def.ax + (2 * def.ax - 1) * gap - size / 2;
      var y = rect.top + rect.height * def.ay + (2 * def.ay - 1) * gap - size / 2;
      h.style.display = overlapsStrip(x, y, size) ||
        (small && (def.ax === 0.5 || def.ay === 0.5)) ? 'none' : 'block';
      h.style.width = h.style.height = size + 'px';
      h.style.left = x + 'px';
      h.style.top = y + 'px';
    });
    if (handleState.state.moveGrip) {
      var gy = rect.top - 28, mid = rect.left + rect.width / 2;
      var tight = rect.top < 24;
      for (var n = target; !tight && n && n.parentElement; n = n.parentElement) {
        var prev = n.previousElementSibling;
        if (!prev) continue;
        var b = prev.getBoundingClientRect();
        tight = b.bottom <= rect.top && rect.top - b.bottom < 24 && b.left < mid + 9 && b.right > mid - 9;
      }
      if (tight && rect.bottom + 28 <= window.innerHeight) gy = rect.bottom + 10;
      if (obstacles.length) {
        var positions = [gy, rect.top - 50, rect.bottom + 10, rect.bottom + 32, rect.top + 10];
        var clear = positions.some(function(y) {
          if (y < 0 || y + 18 > window.innerHeight || overlapsStrip(mid - 9, y, 18)) return false;
          gy = y;
          return true;
        });
        if (!clear) { handleState.state.moveGrip.style.display = 'none'; return; }
      }
      handleState.state.moveGrip.style.display = 'block';
      handleState.state.moveGrip.style.left = (mid - 9) + 'px';
      handleState.state.moveGrip.style.top = gy + 'px';
    }
  }

  function scheduleReposition() {
    if (handleState.state.rafPending) return;
    handleState.state.rafPending = true;
    requestAnimationFrame(function() {
      handleState.state.rafPending = false;
      reposition();
    });
  }

  return {
    onPaletteShow: onPaletteShow,
    select: select,
    safeSelector: safeSelector,
    hide: hide,
    scheduleReposition: scheduleReposition
  };
});
