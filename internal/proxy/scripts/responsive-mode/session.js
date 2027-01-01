// Opening, closing and resizing responsive mode, and the state others read.
window.__devtool_part('responsive-mode/session', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/geometry', 'responsive-mode/content-frame', 'responsive-mode/findings',
  'responsive-mode/requests', 'responsive-mode/bars', 'responsive-mode/resize', 'responsive-mode/ruler',
  'responsive-mode/spill-view', 'responsive-mode/headline', 'responsive-mode/compare',
  'responsive-mode/overlays', 'responsive-mode/cause-cards'
], function(
  stage, settings, widgets, geometry, contentFrame, findings, requests, bars, resize, ruler, spillView,
  headline, compare, overlays, causeCards
) {
  'use strict';

  var Z_FRAME = 2147483601;
  function T() { return window.__devtoolTokens; }
  function kit() { return window.__devtoolKit; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function zAnnot() { var t = T(); return (t && t.z && t.z.highlight) || 2147483640; }
  function getCore() { return window.__devtool_core; }

  function freshState() {
    return {
      open: false,
      width: settings.DEFAULT_WIDTH,
      panel: null,
      shell: null,
      iframe: null,
      widthLabel: null,
      numInput: null,
      presetBtns: [],
      presetGroup: null,
      overlayLayer: null,
      gutterLayer: null,
      spillLayer: null,
      bubbleEl: null,
      ringEl: null,
      compareEl: null,
      liveRegion: null,
      ruler: null,
      headline: null,
      tray: null,
      resultsPane: null,
      sweepBtn: null,
      sendAgainBtn: null,
      shifts: [],
      prevShiftIds: {},
      shiftTimer: null,
      analysis: null,        // clusterCauses() result, stamped with .width
      analysisError: '',
      measuring: false,      // width changed, causes not yet settled
      measuredWidth: 0,      // the framed page's own innerWidth after the last capture
      live: null,            // {width, pageWidth, viewportWidth, overflow, previewOverflow?}
      breakpoints: [],
      health: {},            // width -> 1 (breaks) | 0 (fits), from every measurement
      lastSent: null,
      stepper: null,
      pickupTimer: null,
      sendError: '',
      tried: {},             // cause key -> {n, selector, property, relax}
      previewSheet: null,
      previewDoc: null,
      preview: null,         // {pageWidth, overflow} with the tried fixes applied
      comparing: false,
      focusCause: 0,
      layout: null,
      adopted: false,
      ownFrame: false,
      contentFrame: null,
      savedFrameCss: null,
      loadHandler: null,
      host: null,
      handleEl: null,
      handleLeftEl: null,
      probe: null,
      dragging: false,
      drag: null,
      dragRaf: 0,
      dragPendingX: null,
      dragAlt: false,
      hoverHandle: null,
      overlayMode: 'causes',
      lastVisibleMode: 'causes',
      modeBtns: {},
      scrollWin: null,
      scrollHandler: null,
      scrollRaf: 0,
      sweep: null,
      keyHandler: null,
      themeOff: null,
      spillW: 0,
      spillAnimUntil: 0,     // the spill retracts (animates) only until then
      enter: false,          // settled annotations fade/slide in on this render
      inspectHook: null      // { onLoad, onClose, pendingPort } for Inspect "Show at this width"
    };
  }

  // emitState publishes the lightweight panel state. Sent when the panel opens
  // and after each capture settles, mirroring design_state.
  function emitState() {
    var core = getCore();
    if (!core || !core.send) { return; }
    var a = stage.state.analysis;
    core.send('responsive_state', {
      width: stage.state.width,
      shiftCount: stage.state.shifts.length,
      pageWidth: a ? a.pageWidth : 0,
      overflow: a ? a.overflow : 0,
      causeCount: a ? a.causes.length : 0
    });
  }

  // mountStageLayers creates the root-mounted fixed layers above the frame:
  // outlines (clipped and scaled with the frame), the spill band, callouts
  // with their leaders, the two edge handles and the width bubble.
  function mountStageLayers() {
    var root = widgets.getMountRoot();
    var overlay = widgets.el('div', 'position: fixed; pointer-events: none; overflow: hidden; transform-origin: 0 0; border-radius: 10px; z-index: ' + zAnnot());
    overlay.setAttribute('data-agnt-resp', 'overlay');
    root.appendChild(overlay);
    stage.state.overlayLayer = overlay;

    var spill = widgets.el('div', 'position: fixed; pointer-events: none; z-index: ' + zAnnot());
    spill.setAttribute('data-agnt-resp', 'spill-layer');
    root.appendChild(spill);
    stage.state.spillLayer = spill;

    var gutter = widgets.el('div', 'position: fixed; pointer-events: none; overflow: hidden; z-index: ' + zAnnot());
    gutter.setAttribute('data-agnt-resp', 'callouts');
    root.appendChild(gutter);
    stage.state.gutterLayer = gutter;

    var ring = widgets.el('div', 'position: fixed; pointer-events: none; border-radius: 10px; opacity: 0; z-index: ' + zAnnot());
    ring.setAttribute('data-agnt-resp', 'verify-ring');
    root.appendChild(ring);
    stage.state.ringEl = ring;

    stage.state.handleEl = resize.makeHandle(settings.DRAG_TITLE, 1);
    stage.state.handleLeftEl = resize.makeHandle(settings.DRAG_TITLE_LEFT, -1);
    root.appendChild(stage.state.handleLeftEl);
    root.appendChild(stage.state.handleEl);

    var bubble = widgets.el('div', 'position: fixed; display: none; pointer-events: none; transform: translate(-50%, -100%);' +
      ' padding: 4px 8px; border-radius: 8px; text-align: center; z-index: ' + (zAnnot() + 1) + '; ' + (T() ? T().material('raised') : ''));
    bubble.setAttribute('data-agnt-resp', 'width-bubble');
    root.appendChild(bubble);
    stage.state.bubbleEl = bubble;
  }

  // ---------------------------------------------------------------------------
  // Layout
  // ---------------------------------------------------------------------------

  function trayRows() {
    var a = stage.state.analysis;
    if (!findings.settled() || stage.state.overlayMode === 'off' || !a || a.overflow <= 0 || !a.causes.length) { return 0; }
    return Math.min(3, a.causes.length);
  }

  function useTray(L) {
    return (L.left - L.hostLeft) < settings.CARD_MIN + 40;
  }

  // layoutStage positions the frame and every stage layer for the current
  // width. Called on open, on width change, when the sweep drawer opens and
  // on window resize.
  function layoutStage() {
    if (!stage.state.open || !stage.state.contentFrame || !stage.state.host) { return; }
    var hr = stage.state.host.getBoundingClientRect();
    var z = geometry.zoomFactor();
    var L = geometry.computeStageLayout(hr, z, stage.state.width);
    var rows = trayRows();
    L.tray = useTray(L) && rows > 0;
    if (L.tray) {
      L = geometry.computeStageLayout(hr, z, stage.state.width, { padBottom: 12 + rows * (settings.TRAY_ROW_H + 4) + 12 });
      L.tray = true;
    }
    stage.state.layout = L;

    var cf = stage.state.contentFrame.style;
    cf.position = 'fixed';
    cf.inset = 'auto';
    cf.left = L.left + 'px';
    cf.top = L.top + 'px';
    cf.right = 'auto';
    cf.bottom = 'auto';
    cf.width = L.width + 'px';
    cf.height = L.height + 'px';
    cf.maxWidth = 'none';
    cf.border = '0';
    cf.borderRadius = '10px';
    cf.boxShadow = '0 0 0 1px ' + V('shieldInner') + ', 0 0 0 2px ' + V('shieldOuter') + ', ' + V('elev3');
    cf.background = '#ffffff';
    cf.transformOrigin = '0 0';
    cf.transform = L.scale < 1 ? 'scale(' + L.scale + ')' : 'none';
    cf.zIndex = String(Z_FRAME);
    cf.visibility = 'visible';
    cf.display = 'block';

    if (stage.state.overlayLayer) {
      var ol = stage.state.overlayLayer.style;
      ol.left = L.left + 'px';
      ol.top = L.top + 'px';
      ol.width = L.width + 'px';
      ol.height = L.height + 'px';
      ol.transform = L.scale < 1 ? 'scale(' + L.scale + ')' : 'none';
    }
    [stage.state.gutterLayer, stage.state.spillLayer].forEach(function(layer) {
      if (!layer) { return; }
      layer.style.left = L.hostLeft + 'px';
      layer.style.top = L.hostTop + 'px';
      layer.style.width = L.hostW + 'px';
      layer.style.height = L.hostH + 'px';
    });
    if (stage.state.ringEl) {
      stage.state.ringEl.style.left = L.left + 'px';
      stage.state.ringEl.style.top = L.top + 'px';
      stage.state.ringEl.style.width = L.shownW + 'px';
      stage.state.ringEl.style.height = L.shownH + 'px';
    }
    if (stage.state.compareEl) { compare.placeCompare(); }
    // Handles sit OUTSIDE the frame edge, so they never cover page content.
    placeHandle(stage.state.handleEl, L.left + L.shownW + 1, L);
    placeHandle(stage.state.handleLeftEl, L.left - 25, L);
    if (stage.state.presetGroup) { stage.state.presetGroup.style.display = L.hostW < 980 ? 'none' : ''; }
    ruler.renderRuler();
    spillView.renderSpill();
    causeCards.renderCallouts();
    resize.renderBubble();
  }

  function placeHandle(h, left, L) {
    if (!h) { return; }
    h.style.left = left + 'px';
    h.style.top = L.top + 'px';
    h.style.height = L.shownH + 'px';
    h.setAttribute('aria-valuenow', String(stage.state.width));
    h.setAttribute('aria-valuetext', 'Viewport width, ' + stage.state.width + ' CSS pixels');
  }

  function renderAll() {
    layoutStage();
    overlays.renderOverlays();
    headline.renderHeadline();
  }

  // ---------------------------------------------------------------------------
  // Width
  // ---------------------------------------------------------------------------

  function scheduleCapture() {
    if (!stage.state.open) { return; }
    if (stage.state.shiftTimer) { clearTimeout(stage.state.shiftTimer); }
    stage.state.shiftTimer = setTimeout(findings.captureShifts, settings.SHIFT_DEBOUNCE);
  }

  function syncControls() {
    var w = String(stage.state.width);
    if (stage.state.widthLabel) { stage.state.widthLabel.textContent = w + 'px'; }
    if (stage.state.numInput && stage.state.numInput.value !== w && document.activeElement !== stage.state.numInput && !isFocused(stage.state.numInput)) {
      stage.state.numInput.value = w;
    }
    for (var i = 0; i < stage.state.presetBtns.length; i++) {
      var b = stage.state.presetBtns[i];
      b.setAttribute('aria-pressed', b.getAttribute('data-width') === w ? 'true' : 'false');
    }
  }

  function isFocused(node) {
    try {
      var r = node.getRootNode && node.getRootNode();
      return !!(r && r.activeElement === node);
    } catch (e) { return false; }
  }

  // applyWidth is the single source of truth: every control and the agent's
  // setWidth() funnel through here. The frame takes exactly this CSS width;
  // the live tier re-measures on the same frame, so every readout agrees.
  function applyWidth(w) {
    var next = geometry.clampWidth(w);
    var changed = next !== stage.state.width;
    stage.state.width = next;
    if (changed) {
      stage.state.measuring = true;
      stage.state.spillAnimUntil = 0;
      if (stage.state.comparing) { compare.toggleCompare(false); }
    }
    if (stage.state.open) {
      layoutStage();
      findings.liveMeasure();
      spillView.renderSpill();
      ruler.renderRuler();
      if (changed) { overlays.renderOverlays(); }
      headline.renderHeadline();
    }
    syncControls();
    scheduleCapture();
    return stage.state.width;
  }

  // recheck returns to the width last sent to the agent and measures again,
  // now — the headline then compares against the stored baseline.
  function recheck() {
    if (!stage.state.lastSent) { return { error: 'Nothing has been sent to the agent yet' }; }
    // A fix that landed without a reload (a hot-reloaded stylesheet) is a
    // change of the page at the same width: the spill retracts, not snaps.
    if (stage.state.width === stage.state.lastSent.width) { stage.state.spillAnimUntil = Date.now() + 500; }
    applyWidth(stage.state.lastSent.width);
    findings.captureShifts();
    return getState();
  }

  function onKey(e) {
    if (!stage.state.open) { return; }
    if (e.key === 'Escape' && stage.state.dragging) {
      resize.cancelDrag();
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) { return; }
    var t = e.composedPath ? e.composedPath()[0] : e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) { return; }
    var inToolbar = stage.state.shell && t && stage.state.shell.el.contains && stage.state.shell.el.contains(t);
    var onHandle = t === stage.state.handleEl || t === stage.state.handleLeftEl;
    var step = e.shiftKey ? 10 : 1;
    if (!inToolbar && !onHandle && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      applyWidth(stage.state.width + (e.key === 'ArrowRight' ? step : -step));
      e.preventDefault();
    } else if (e.key === '[' || e.key === ']') {
      resize.stepDetent(e.key === ']' ? 1 : -1);
      e.preventDefault();
    } else if ((e.key === 'r' || e.key === 'R') && stage.state.lastSent) {
      recheck();
      e.preventDefault();
    } else if (e.key === 'o' || e.key === 'O') {
      overlays.setOverlayMode({ causes: 'all', all: 'off', off: 'causes' }[stage.state.overlayMode]);
      e.preventDefault();
    }
  }

  function open() {
    if (stage.state.open) { return getState(); }
    if (!kit() || !T()) {
      console.error('[Responsive] the agnt UI kit is not loaded; responsive mode cannot open');
      return { open: false, error: 'agnt UI kit not loaded' };
    }
    var keep = { width: stage.state.width, lastSent: stage.state.lastSent, stepper: stage.state.stepper, overlayMode: stage.state.overlayMode, lastVisibleMode: stage.state.lastVisibleMode, health: stage.state.health };
    stage.state = freshState();
    stage.state.width = keep.width;
    stage.state.lastSent = keep.lastSent;
    stage.state.stepper = keep.stepper;
    stage.state.overlayMode = keep.overlayMode;
    stage.state.lastVisibleMode = keep.lastVisibleMode;
    stage.state.health = keep.health;
    var cf = contentFrame.getContentFrame();
    // Inspect runs inside the shell's content frame. Its queue must stay
    // in this window while a separate document receives the preview port.
    if (cf && cf.contentWindow === window) cf = null;
    stage.state.adopted = !!cf;
    stage.state.open = true;
    stage.state.panel = bars.buildPanel();
    var root = widgets.getMountRoot();
    root.appendChild(stage.state.panel);
    if (!cf) {
      // Fallback (opened outside a chrome shell): self-host a preview iframe,
      // laid out by the same stage code. Carry the content-frame marker so the
      // proxy serves the page UNWRAPPED (no shell-in-shell).
      var iframe = document.createElement('iframe');
      iframe.id = settings.FRAME_ID;
      iframe.src = contentFrame.responsiveContentSrc();
      root.appendChild(iframe);
      cf = iframe;
      stage.state.ownFrame = true;
    }
    stage.state.contentFrame = cf;
    // The frame is never reparented, so no reload occurs; its inline style is
    // restored on close.
    stage.state.savedFrameCss = cf.getAttribute('style') || '';
    stage.state.iframe = cf;
    mountStageLayers();
    overlays.syncOverlayToggleBtn();
    layoutStage();
    findings.liveMeasure();
    syncControls();
    renderAll();
    stage.state.loadHandler = function() {
      // A new document: the fix preview lived on the old one.
      stage.state.tried = {};
      stage.state.preview = null;
      stage.state.previewSheet = null;
      stage.state.previewDoc = null;
      stage.state.spillAnimUntil = Date.now() + 500;
      findings.liveMeasure();
      spillView.renderSpill();
      headline.renderHeadline();
      scheduleCapture();
      if (stage.state.inspectHook) {
        if (stage.state.inspectHook.pendingPort) {
          var pp = stage.state.inspectHook.pendingPort;
          stage.state.inspectHook.pendingPort = null;
          postPortToFrame(stage.state.iframe, pp.port, pp.message, pp.origin);
        } else if (typeof stage.state.inspectHook.onLoad === 'function') {
          try { stage.state.inspectHook.onLoad(contentFrame.frameWin(), stage.state.iframe); } catch (e) { /* ignore */ }
        }
      }
    };
    cf.addEventListener('load', stage.state.loadHandler);
    window.addEventListener('resize', layoutStage, true);
    stage.state.keyHandler = onKey;
    window.addEventListener('keydown', onKey, true);
    try { stage.state.themeOff = T().onThemeChange(bars.repaintScheme); } catch (e) { stage.state.themeOff = null; }
    // Focus rests on the stage (no ring), so the workbench keys work at once
    // and no toolbar button looks selected; Tab enters the toolbar.
    if (stage.state.host) {
      stage.state.host.tabIndex = -1;
      stage.state.host.style.outline = 'none';
      try { stage.state.host.focus({ preventScroll: true }); } catch (e) { /* not focusable here */ }
    }
    scheduleCapture();
    emitState();
    return getState();
  }

  // close() is the API; the shell's Escape and Close button arrive in
  // teardown() through onClose, so every path tears down once.
  function close() {
    if (stage.state.shell && stage.state.shell.isOpen()) {
      stage.state.shell.close('api');
    } else {
      teardown();
    }
    return getState();
  }

  function teardown() {
    if (!stage.state.open && !stage.state.panel) { return; }
    var inspectCloseCb = stage.state.inspectHook && typeof stage.state.inspectHook.onClose === 'function' ? stage.state.inspectHook.onClose : null;
    stage.state.inspectHook = null;
    resize.onDragEnd();
    overlays.unbindScrollTracking();
    contentFrame.clearPreview();
    compare.toggleCompare(false);
    if (stage.state.sweep) { stage.state.sweep.cancelled = true; }
    if (stage.state.shiftTimer) { clearTimeout(stage.state.shiftTimer); stage.state.shiftTimer = null; }
    if (stage.state.contentFrame) {
      if (stage.state.loadHandler) {
        try { stage.state.contentFrame.removeEventListener('load', stage.state.loadHandler); } catch (e) { /* gone */ }
      }
      if (stage.state.ownFrame) {
        widgets.removeNode(stage.state.contentFrame);
      } else {
        stage.state.contentFrame.setAttribute('style', stage.state.savedFrameCss || '');
      }
    }
    window.removeEventListener('resize', layoutStage, true);
    if (stage.state.keyHandler) { window.removeEventListener('keydown', stage.state.keyHandler, true); }
    if (stage.state.themeOff) { try { stage.state.themeOff(); } catch (e) { /* gone */ } }
    [stage.state.overlayLayer, stage.state.gutterLayer, stage.state.spillLayer, stage.state.ringEl, stage.state.handleEl, stage.state.handleLeftEl, stage.state.bubbleEl, stage.state.probe]
      .forEach(widgets.removeNode);
    if (stage.state.panel && stage.state.panel.parentNode) { stage.state.panel.parentNode.removeChild(stage.state.panel); }
    stage.state.open = false;
    var keep = { width: stage.state.width, lastSent: stage.state.lastSent, stepper: stage.state.stepper, overlayMode: stage.state.overlayMode, lastVisibleMode: stage.state.lastVisibleMode, health: stage.state.health };
    if (stage.state.pickupTimer) { clearTimeout(stage.state.pickupTimer); }
    stage.state = freshState();
    stage.state.width = keep.width;
    stage.state.lastSent = keep.lastSent;
    stage.state.stepper = keep.stepper;
    stage.state.overlayMode = keep.overlayMode;
    stage.state.lastVisibleMode = keep.lastVisibleMode;
    stage.state.health = keep.health;
    if (inspectCloseCb) {
      try { inspectCloseCb(); } catch (e) { /* ignore */ }
    }
  }

  function postPortToFrame(iframe, port, message, origin) {
    if (!iframe || !port) { return false; }
    var targetOrigin = origin || window.location.origin;
    if (!targetOrigin || targetOrigin === 'null') { return false; }
    try {
      var win = iframe.contentWindow;
      if (!win || typeof win.postMessage !== 'function') { return false; }
      win.postMessage(message, targetOrigin, [port]);
      return true;
    } catch (e) {
      return false;
    }
  }

  function isFrameDocumentReady(iframe) {
    try {
      var win = iframe && iframe.contentWindow;
      var doc = iframe && iframe.contentDocument;
      return !!(win && doc && doc.readyState === 'complete' && win.location && win.location.href !== 'about:blank');
    } catch (e) {
      return false;
    }
  }

  function handPort(port, message, origin) {
    if (!stage.state.open || !stage.state.iframe || !port) { return false; }
    var targetOrigin = origin || window.location.origin;
    if (isFrameDocumentReady(stage.state.iframe)) {
      return postPortToFrame(stage.state.iframe, port, message, targetOrigin);
    }
    if (!stage.state.inspectHook) { stage.state.inspectHook = { onLoad: null, onClose: null, pendingPort: null }; }
    stage.state.inspectHook.pendingPort = { port: port, message: message, origin: targetOrigin };
    return true;
  }

  // openAtWidth opens responsive mode at a chosen width and hands the frame a
  // MessagePort restricted to the proxy origin (Inspect "Show at this width").
  function openAtWidth(width, opts) {
    opts = opts || {};
    var targetW = geometry.clampWidth(width);
    if (!stage.state.open) {
      stage.state.width = targetW;
      var opened = open();
      if (!stage.state.open) { return opened; }
    } else {
      applyWidth(targetW);
    }
    stage.state.inspectHook = {
      onLoad: typeof opts.onLoad === 'function' ? opts.onLoad : null,
      onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
      pendingPort: null
    };
    if (opts.port) {
      handPort(opts.port, opts.message, opts.origin || window.location.origin);
    }
    return { open: stage.state.open, width: stage.state.width, iframe: stage.state.iframe };
  }

  function toggle() {
    return stage.state.open ? close() : open();
  }

  // setWidth is the bidirectional-control entry point: both the human controls
  // and the agent drive width through here so the panel stays in sync.
  function setWidth(w) {
    applyWidth(w);
    return getState();
  }

  // getState is the agent's read surface: the width, the live and settled
  // measurements, the root causes (in fix order, with savesPx when
  // reconciled), every finding, the fix preview and the frame geometry.
  function getState() {
    var selectors = [];
    for (var i = 0; i < stage.state.shifts.length; i++) {
      selectors.push({ id: stage.state.shifts[i].id, selector: stage.state.shifts[i].selector });
    }
    var a = stage.state.analysis;
    var L = stage.state.layout;
    return {
      open: stage.state.open,
      width: stage.state.width,
      measuredWidth: stage.state.measuredWidth,
      measuring: stage.state.measuring,
      live: stage.state.live ? { width: stage.state.live.width, pageWidth: stage.state.live.pageWidth, viewportWidth: stage.state.live.viewportWidth, overflow: stage.state.live.overflow } : null,
      overlaysVisible: stage.state.overlayMode !== 'off',
      overlayMode: stage.state.overlayMode,
      headline: a ? a.headline : '',
      analysisWidth: a ? a.width : 0,
      pageWidth: a ? a.pageWidth : 0,
      viewportWidth: a ? a.viewportWidth : 0,
      overflow: a ? a.overflow : 0,
      causes: a ? a.causes : [],
      causesMeasured: a ? !!a.measured : false,
      reconciled: a ? !!a.reconciled : false,
      residualPx: a && a.reconciled ? a.residualPx : undefined,
      tried: contentFrame.triedList().map(function(t) { return t.n; }),
      preview: stage.state.preview ? { pageWidth: stage.state.preview.pageWidth, overflow: stage.state.preview.overflow } : null,
      breakpoints: stage.state.breakpoints.slice(),
      lastSent: requests.publicLastSent(),
      receipt: stage.state.stepper ? stage.state.stepper.stage() : '',
      comparing: stage.state.comparing,
      frame: L ? { scale: L.scale, zoom: L.zoom, left: L.left, top: L.top, height: L.height, tray: !!L.tray } : null,
      error: stage.state.analysisError || undefined,
      shifts: stage.state.shifts,
      selectors: selectors
    };
  }

  return {
    freshState: freshState,
    emitState: emitState,
    layoutStage: layoutStage,
    renderAll: renderAll,
    applyWidth: applyWidth,
    recheck: recheck,
    open: open,
    close: close,
    teardown: teardown,
    handPort: handPort,
    openAtWidth: openAtWidth,
    toggle: toggle,
    setWidth: setWidth,
    getState: getState
  };
});
