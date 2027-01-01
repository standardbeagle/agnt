// Picking an area or an element of the page, and taking its screenshot.
window.__devtool_part('indicator/capture', [
  'indicator/attached-items', 'indicator/send', 'indicator/panel'
], function(
  attachedItems, send, panel
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var STYLES = I.STYLES;
  var core = I.core;
  var utils = I.utils;
  var mountRoot = I.mountRoot;
  var state = I.state;
  var targetWindow = I.targetWindow;
  var panelLayout = I.panelLayout;

  // Capture screenshot area using html2canvas.
  // Calls back with an ArrayBuffer of raw PNG bytes (no base64 encoding).
  //
  // (x, y) are SHELL viewport coords. Under the always-wrap model the indicator
  // runs in the chrome shell, but the real page lives in the content iframe —
  // html2canvas(document.body) on the shell renders the (blank) chrome, not the
  // page. So we render the CONTENT frame's document instead. The content frame
  // is fullscreen (inset:0), so shell viewport coords map 1:1 onto it; we add
  // the content frame's scroll offset to convert viewport coords to the
  // document-space x/y html2canvas expects. Cross-origin / unwrapped pages fall
  // back to self via targetWindow().
  function captureArea(x, y, w, h, callback) {
    var pageWin = targetWindow();
    var pageDoc = (pageWin && pageWin.document) ? pageWin.document : document;
    var h2c = (pageWin && pageWin.html2canvas) || (typeof html2canvas !== 'undefined' ? html2canvas : undefined);
    if (typeof h2c === 'undefined') {
      // html2canvas is loaded on demand. The capture must run in the CONTENT
      // frame (where the real page lives), so ensure it there via that frame's
      // own loader, then re-enter. Fall back to this frame's loader if the
      // content frame has none reachable.
      var ensure = null;
      try {
        if (pageWin && typeof pageWin.__devtool_ensureHtml2canvas === 'function') {
          ensure = pageWin.__devtool_ensureHtml2canvas;
        }
      } catch (e) { /* cross-origin content frame — fall through */ }
      if (!ensure && typeof window.__devtool_ensureHtml2canvas === 'function') {
        ensure = window.__devtool_ensureHtml2canvas;
      }
      if (ensure) {
        ensure().then(function() {
          captureArea(x, y, w, h, callback);
        }, function() {
          console.error('[DevTool] html2canvas not loaded for screenshot capture');
          callback(null);
        });
      } else {
        console.error('[DevTool] html2canvas not loaded for screenshot capture');
        callback(null);
      }
      return;
    }

    var sx = (pageWin && pageWin.scrollX) || 0;
    var sy = (pageWin && pageWin.scrollY) || 0;

    h2c(pageDoc.body, {
      allowTaint: true,
      useCORS: true,
      logging: false,
      x: x + sx,
      y: y + sy,
      width: w,
      height: h,
      scrollX: 0,
      scrollY: 0,
      windowWidth: pageDoc.documentElement.scrollWidth,
      windowHeight: pageDoc.documentElement.scrollHeight
    }).then(function(canvas) {
      // Downscaled dataURL kept in-memory for the chip hover-preview thumbnail
      // (the raw PNG buffer is streamed out and dropped, so it can't be reused).
      var thumb = null;
      try { thumb = makeThumbnail(canvas, 300); } catch (e) { thumb = null; }
      canvas.toBlob(function(blob) {
        if (!blob) { callback(null, thumb); return; }
        blob.arrayBuffer().then(function(buf) {
          callback(buf, thumb);
        }).catch(function() { callback(null, thumb); });
      }, 'image/png');
    }).catch(function(err) {
      console.error('[DevTool] Screenshot capture failed:', err);
      callback(null);
    });
  }

  // Downscale a canvas to a max width and return a PNG dataURL for the hover
  // thumbnail. Height scales proportionally; small captures are not upscaled.
  function makeThumbnail(canvas, maxW) {
    var scale = (canvas.width > maxW) ? (maxW / canvas.width) : 1;
    var tw = Math.max(1, Math.round(canvas.width * scale));
    var th = Math.max(1, Math.round(canvas.height * scale));
    var tc = document.createElement('canvas');
    tc.width = tw;
    tc.height = th;
    tc.getContext('2d').drawImage(canvas, 0, 0, tw, th);
    return tc.toDataURL('image/png');
  }

  // Send raw PNG bytes as a binary WebSocket frame.
  // Frame format: [1 byte: idLen][idLen bytes: id][PNG bytes]
  function sendCaptureBinary(id, arrayBuffer) {
    var ws = core.ws && core.ws();
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    var idBytes = new TextEncoder().encode(id);
    var frame = new Uint8Array(1 + idBytes.length + arrayBuffer.byteLength);
    frame[0] = idBytes.length;
    frame.set(idBytes, 1);
    frame.set(new Uint8Array(arrayBuffer), 1 + idBytes.length);
    ws.send(frame.buffer);
  }

  // Screenshot mode
  function startScreenshotMode() {
    // Hide panel immediately without animation so overlay is the topmost interactive layer
    state.panel.style.display = 'none';
    state.isExpanded = false;
    panelLayout.apply();
    if (state.tabUpdateInterval) {
      clearInterval(state.tabUpdateInterval);
      state.tabUpdateInterval = null;
    }

    // Detect responsive mode or touch device
    var isResponsive = window.innerWidth < 768; // Common tablet breakpoint
    var isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    var isDragSelectUnavailable = isResponsive || isTouchDevice;

    // Hide indicator during capture to avoid including it in screenshots
    function hideIndicatorForCapture() {
      if (state.container) state.container.style.display = 'none';
    }
    function restoreIndicator() {
      if (state.container && state.isVisible) state.container.style.display = 'block';
    }

    // If drag select is not available, capture full screen immediately
    if (isDragSelectUnavailable) {
      var w = window.innerWidth;
      var h = window.innerHeight;
      hideIndicatorForCapture();
      captureArea(0, 0, w, h, function(imageBuffer) {
        restoreIndicator();
        attachedItems.addAttachment('screenshot', {
          label: 'Full screen (' + w + '\u00d7' + h + ')',
          summary: 'Full screen screenshot ' + w + 'x' + h,
          area: { x: 0, y: 0, width: w, height: h },
          imageBuffer: imageBuffer
        });
        panel.togglePanel(true);
      });
      return;
    }

    // Desktop mode: show drag selection overlay
    var overlay = document.createElement('div');
    overlay.style.cssText = STYLES.overlay;

    var box = document.createElement('div');
    box.style.cssText = STYLES.selectionBox;
    box.style.display = 'none';
    overlay.appendChild(box);

    var instructions = document.createElement('div');
    instructions.style.cssText = STYLES.instructionBar;
    instructions.textContent = 'Click and drag to select area \u2022 ESC to cancel';
    overlay.appendChild(instructions);

    var start = null;

    // Block all events from reaching the page underneath (capture phase)
    // Uses stopPropagation (not stopImmediatePropagation) so sibling
    // handlers for mousedown/mousemove/mouseup on this overlay still fire.
    //
    // preventDefault is intentionally NOT called for pointer* events: per the
    // Pointer Events spec, preventDefault() on pointerdown suppresses the
    // compatibility mousedown/mousemove/mouseup events that the drag handlers
    // below depend on. We still preventDefault on mouse events / click /
    // contextmenu to suppress text selection and the right-click menu.
    function block(e) {
      e.stopPropagation();
      if (!e.type.startsWith('pointer')) {
        e.preventDefault();
      }
    }

    var blockTypes = ['mousedown', 'mouseup', 'mousemove', 'click', 'pointerdown', 'pointerup', 'pointermove', 'contextmenu'];
    blockTypes.forEach(function(type) {
      overlay.addEventListener(type, block, true);
    });

    overlay.addEventListener('mousedown', function(e) {
      start = { x: e.clientX, y: e.clientY };
      box.style.display = 'block';
      box.style.left = start.x + 'px';
      box.style.top = start.y + 'px';
      box.style.width = '0';
      box.style.height = '0';
    }, true);

    overlay.addEventListener('mousemove', function(e) {
      if (!start) return;
      var x = Math.min(start.x, e.clientX);
      var y = Math.min(start.y, e.clientY);
      var w = Math.abs(e.clientX - start.x);
      var h = Math.abs(e.clientY - start.y);
      box.style.left = x + 'px';
      box.style.top = y + 'px';
      box.style.width = w + 'px';
      box.style.height = h + 'px';
    }, true);

    overlay.addEventListener('mouseup', function(e) {
      if (!start) return;
      var x = Math.min(start.x, e.clientX);
      var y = Math.min(start.y, e.clientY);
      var w = Math.abs(e.clientX - start.x);
      var h = Math.abs(e.clientY - start.y);

      cleanup();

      if (w > 20 && h > 20) {
        // Hide indicator before capture to avoid including it in screenshot
        hideIndicatorForCapture();
        captureArea(x, y, w, h, function(imageBuffer, thumbnail) {
          restoreIndicator();
          attachedItems.addAttachment('screenshot', {
            label: w + '\u00d7' + h + ' area',
            summary: 'Screenshot area at (' + x + ',' + y + ') size ' + w + 'x' + h,
            area: { x: x, y: y, width: w, height: h },
            imageBuffer: imageBuffer,
            thumbnail: thumbnail
          });
          panel.togglePanel(true);
        });
      } else {
        panel.togglePanel(true);
      }
    }, true);

    // Prevent clicks on the instruction bar from starting a selection
    instructions.addEventListener('mousedown', function(e) { e.stopPropagation(); }, true);

    function cleanup() {
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('indicator-screenshot');
      document.removeEventListener('keydown', onKey);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        cleanup();
        panel.togglePanel(true);
      }
    }
    // Escape via the shared overlay stack (top-most surface only); document
    // listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('indicator-screenshot', function() {
        cleanup();
        panel.togglePanel(true);
      });
    } else {
      document.addEventListener('keydown', onKey);
    }

    // Mount into shadow root (or body in fallback). position:fixed + full
    // viewport overlay works identically inside open shadow roots.
    mountRoot().appendChild(overlay);
  }

  // Element selection mode
  function startElementMode() {
    panel.togglePanel(false);

    // The picker overlay lives in the shell (it must float above everything,
    // including the content iframe). But hit-testing must resolve REAL page
    // elements, not the iframe box. Under the always-wrap model the content
    // frame is fullscreen (inset:0), so shell viewport coords map 1:1 onto the
    // content frame — we read elementFromPoint / getComputedStyle from the
    // content window while drawing the highlight in the shell at the same
    // coords. pageWin falls back to self for the unwrapped/legacy page.
    var pageWin = targetWindow();
    var pageDoc = pageWin.document;
    // Realm-correct utils: generateSelector does `el instanceof HTMLElement`,
    // and a content-frame element is NOT an instance of the SHELL realm's
    // HTMLElement — so the shell copy would return ''. Use the content frame's
    // own utils (falls back to the shell copy for the unwrapped page).
    var pageUtils = pageWin.__devtool_utils || utils;

    var overlay = document.createElement('div');
    overlay.style.cssText = STYLES.overlay;

    var highlight = document.createElement('div');
    highlight.style.cssText = STYLES.elementHighlight;
    highlight.style.display = 'none';
    overlay.appendChild(highlight);

    var tooltip = document.createElement('div');
    tooltip.style.cssText = STYLES.tooltip;
    tooltip.style.display = 'none';
    overlay.appendChild(tooltip);

    var instructions = document.createElement('div');
    instructions.style.cssText = STYLES.instructionBar;
    instructions.textContent = 'Click an element to select \u2022 ESC to cancel';
    overlay.appendChild(instructions);

    var hovered = null;
    // rAF-batch layout reads triggered by element-select mousemove. Each
    // mousemove only caches the latest pointer coordinates; the actual
    // elementFromPoint + getBoundingClientRect work runs once per animation
    // frame via processPendingMove. rafId is cancelled in cleanup().
    var rafId = 0;
    var pendingMove = null;

    function processPendingMove() {
      rafId = 0;
      var move = pendingMove;
      pendingMove = null;
      if (!move) return;

      // Under CSS zoom on the shell (the demo recorder's uiZoom), the pointer
      // is in the shell's zoomed pixels and the content frame hit-tests in its
      // own: scale by the frame's zoom. The highlight is drawn in the zoomed
      // shell, so the frame's rect places it unscaled.
      var fe = null;
      try { fe = pageWin.frameElement; } catch (err) { fe = null; }
      var fz = (fe && typeof fe.currentCSSZoom === 'number' && fe.currentCSSZoom > 0) ? fe.currentCSSZoom : 1;
      overlay.style.pointerEvents = 'none';
      var el = pageDoc.elementFromPoint(move.x / fz, move.y / fz);
      overlay.style.pointerEvents = 'auto';

      if (!el || el === state.container || state.container.contains(el)) {
        highlight.style.display = 'none';
        tooltip.style.display = 'none';
        hovered = null;
        return;
      }

      hovered = el;
      var rect = el.getBoundingClientRect();

      highlight.style.display = 'block';
      highlight.style.left = rect.left + 'px';
      highlight.style.top = rect.top + 'px';
      highlight.style.width = rect.width + 'px';
      highlight.style.height = rect.height + 'px';

      var selector = pageUtils.generateSelector(el);
      tooltip.textContent = selector;
      tooltip.style.display = 'block';
      tooltip.style.left = Math.min(rect.left, window.innerWidth / fz - 200) + 'px';
      tooltip.style.top = Math.max(rect.top - 28, 5) + 'px';
    }

    overlay.onmousemove = function(e) {
      pendingMove = { x: e.clientX, y: e.clientY };
      if (rafId) return; // coalesce events within one frame
      rafId = requestAnimationFrame(processPendingMove);
    };

    overlay.onclick = function(e) {
      e.preventDefault();
      e.stopPropagation();
      cleanup();

      if (hovered) {
        var selector = pageUtils.generateSelector(hovered);
        var tag = hovered.tagName.toLowerCase();
        var text = (hovered.textContent || '').trim().substring(0, 100);
        var computed = pageWin.getComputedStyle(hovered);

        var meta = {
          label: selector.length > 30 ? tag + (hovered.id ? '#' + hovered.id : '') : selector,
          summary: selector + ' - "' + text.substring(0, 50) + '"',
          selector: selector,
          tag: tag,
          id: hovered.id || null,
          classes: Array.from(hovered.classList),
          text: text,
          rect: hovered.getBoundingClientRect()
        };

        // Semantic attributes
        var attrs = ['role', 'aria-label', 'name', 'type', 'href', 'data-testid', 'data-test-id', 'placeholder', 'title', 'alt'];
        attrs.forEach(function(a) { var v = hovered.getAttribute(a); if (v) meta[a.replace(/-/g, '_')] = v; });

        // Framework detection
        var reactKey = Object.keys(hovered).find(function(k) { return k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'); });
        if (reactKey) {
          var fiber = hovered[reactKey];
          if (fiber && fiber.type) {
            meta.framework = 'react';
            meta.component = typeof fiber.type === 'function' ? (fiber.type.displayName || fiber.type.name || 'Anonymous') : String(fiber.type);
          }
        }
        if (hovered.__vue__) { meta.framework = 'vue'; meta.component = hovered.__vue__.$options.name || 'Anonymous'; }
        if (hovered.__svelte_meta) { meta.framework = 'svelte'; }

        // Layout-relevant computed styles
        if (computed.display !== 'block' && computed.display !== 'inline') meta.display = computed.display;
        if (computed.position !== 'static') meta.position = computed.position;
        if (computed.overflow !== 'visible') meta.overflow = computed.overflow;

        // Where it sits: the ancestor chain (containing block and stacking
        // context marked) and its children, from the page's own
        // page-structure module (page-structure.js).
        try {
          var ps = pageWin.__devtool_page_structure;
          if (ps && ps.elementContext) {
            var ctx = ps.elementContext(hovered);
            if (ctx && !ctx.error) {
              meta.context = ctx;
              meta.breadcrumb = ps.breadcrumb(ctx);
            }
          }
        } catch (e) { /* the element context is extra; the pick still attaches */ }

        // Event listeners (Chrome DevTools API only)
        if (typeof getEventListeners === 'function') {
          try { var ls = getEventListeners(hovered); var lt = Object.keys(ls); if (lt.length) meta.listeners = lt; } catch (e) {}
        }

        var id = attachedItems.addAttachment('element', meta);
        send.resolvePick(id, hovered, pageWin.__devtool_provenance);
      }

      panel.togglePanel(true);
    };

    function cleanup() {
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('indicator-element');
      document.removeEventListener('keydown', onKey);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pendingMove = null;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        cleanup();
        panel.togglePanel(true);
      }
    }
    // Escape via the shared overlay stack (top-most surface only); document
    // listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('indicator-element', function() {
        cleanup();
        panel.togglePanel(true);
      });
    } else {
      document.addEventListener('keydown', onKey);
    }

    // Mount overlay into shadow root. Hit-testing via document.elementFromPoint
    // still sees elements in the host page because open shadow roots are
    // hit-testable from document level, and the overlay toggles its own
    // pointer-events: none while reading elementFromPoint (see above).
    mountRoot().appendChild(overlay);
  }

  return {
    sendCaptureBinary: sendCaptureBinary,
    startScreenshotMode: startScreenshotMode,
    startElementMode: startElementMode
  };
});
