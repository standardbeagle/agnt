// Responsive mode for DevTool — interactive responsive workbench.
//
// A 4th indicator mode (beside sketch/design). Opens a full-viewport workbench
// that shows the live page at a controllable width on a centred stage. Every
// width control (preset chips, numeric field, both edge handles, ruler ticks,
// keyboard) and the agent's setWidth() funnel through ONE applyWidth(), so
// human- and agent-driven changes share a single source of truth.
//
// Two measurement tiers keep every readout honest:
//   live    — measurePage() (page scrollWidth vs its innerWidth) runs on the
//             same animation frame as every width change, so the toolbar
//             field, the ruler's edge chip, the headline, the meter and the
//             hatched SPILL growing out of the device's right edge always show
//             the same width while you drag.
//   settled — 250ms after the width stops changing, the detectors run and the
//             findings collapse into root causes (clusterCauses). Causes,
//             outlines, callouts and the send payload are committed together,
//             stamped with the width they were measured at.
//
// The chrome is the shared kit: kit.modeShell for the header (close/Escape,
// focus, Mod+Enter), kit.button/chip/icon, kit.stepper for the receipt, the
// token type ramp, material and motion. The workbench follows the host's
// light or dark scheme (tokens.vars); only the stage canvas behind the device
// is a fixed step darker or lighter than the chrome.
//
// Geometry is computed in CSS px of the shell document. getBoundingClientRect
// returns visual px, which differ from CSS px when an ancestor carries CSS
// `zoom`, so every rect read is divided by the measured zoom factor
// (zoomFactor()). When the requested width is wider than the stage the frame
// keeps its real CSS width — the page still sees that viewport — and is scaled
// down for display; the readout states the scale.
//
// It AUGMENTS the existing window.__devtool_responsive object created by
// responsive.js (the headless audit module) rather than replacing it, so the
// audit API (.audit, .detect*, .clusterCauses, DEFAULT_VIEWPORTS) stays
// intact. Load order in embed.go places this module after responsive.js.

(function() {
  'use strict';

  var MIN_WIDTH = 320;
  var MAX_WIDTH = 1920;
  var DEFAULT_WIDTH = 768;
  var SHIFT_DEBOUNCE = 250;  // ms to settle after a width change before re-detecting
  var DETENT_PX = 4;         // magnetic detent radius (CSS px of width) while dragging
  var PANEL_ID = '__devtool_responsive_panel';
  var FRAME_ID = '__devtool_responsive_frame';
  var STAGE_PAD_X = 24;      // CSS px kept clear either side of the frame
  var STAGE_PAD_BOTTOM = 18;
  var RULER_H = 24;          // ruler band above the frame
  var BAR1_H = 40;           // header row (kit mode shell)
  var BAR2_H = 36;           // measurement row
  var CARD_MIN = 240;        // a left gutter narrower than this + 40 docks causes in a tray
  var TRAY_ROW_H = 44;
  var COMPACT_ROW_H = 32;     // a lower-ranked cause, one line, when the gutter is full
  var NOT_PICKED_UP_MS = 20000;
  var DRAG_TITLE = 'Drag to resize width';            // demo engine selector — keep verbatim
  var DRAG_TITLE_LEFT = 'Drag to resize width from the left edge';
  var SEND_LABEL = 'Send to AI';                   // demo engine selector — keep verbatim

  // responsiveContentSrc builds the URL for the device-preview iframe: the
  // current page with the content-frame marker appended, so the proxy serves it
  // UNWRAPPED (not as another chrome shell) and frames.js registers it as a
  // distinct content frame. A unique id per open keeps it addressable.
  function responsiveContentSrc() {
    var rid = 'resp-' + Date.now();
    var context = window.__devtool_context;
    var u = context.contentURL(context.cleanURL(window.location.href), rid);
    return u ? u.toString() : window.location.href;
  }

  var PRESETS = [
    { name: 'Small phone', width: 320 },
    { name: 'Phone', width: 375 },
    { name: 'Large phone', width: 414 },
    { name: 'Tablet', width: 768 },
    { name: 'Laptop', width: 1024 },
    { name: 'Desktop', width: 1440 }
  ];

  var state = freshState();

  function freshState() {
    return {
      open: false,
      width: DEFAULT_WIDTH,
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

  // The frame and the workbench shell stay deliberately BELOW the token
  // z-ladder: the workbench must sit under the indicator, toasts and palettes.
  // Annotation layers use tokens.z.highlight.
  var Z_PANEL = 2147483600;
  var Z_FRAME = 2147483601;

  function T() { return window.__devtoolTokens; }
  function kit() { return window.__devtoolKit; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function zAnnot() { var t = T(); return (t && t.z && t.z.highlight) || 2147483640; }
  function mix(color, pct) { return 'color-mix(in srgb, ' + color + ' ' + pct + '%, transparent)'; }
  function motion() {
    var t = T();
    return t && t.motion ? t.motion() : { reduce: true, t: function() { return 'none'; }, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 } };
  }
  function fontMono() { var t = T(); return t ? t.font.mono : 'monospace'; }

  // The stage is the canvas the device sits on: one step darker than a dark
  // host, one step lighter-grey than a light one, with a faint dot grid.
  function stageColors() {
    var dark = true;
    try { dark = T().isDark(); } catch (e) { dark = true; }
    return dark
      ? { bg: '#0b0e17', dot: 'rgba(255,255,255,0.05)', dark: true }
      : { bg: '#e7eaf0', dot: 'rgba(15,23,42,0.08)', dark: false };
  }

  function getContentFrame() {
    return window.__devtool_context.contentFrame();
  }

  function getCore() { return window.__devtool_core; }

  function getMountRoot() {
    if (typeof window.__devtoolGetMountRoot === 'function') {
      try {
        var root = window.__devtoolGetMountRoot();
        if (root) { return root; }
      } catch (e) { /* fall through */ }
    }
    return document.body;
  }

  function clampWidth(w) {
    w = Math.round(Number(w));
    if (isNaN(w)) { w = DEFAULT_WIDTH; }
    if (w < MIN_WIDTH) { w = MIN_WIDTH; }
    if (w > MAX_WIDTH) { w = MAX_WIDTH; }
    return w;
  }

  function el(tag, cssText, text) {
    var e = document.createElement(tag);
    if (cssText) { e.style.cssText = cssText; }
    if (text !== undefined && text !== null) { e.textContent = text; }
    return e;
  }

  function attr(node, name, value) { node.setAttribute(name, value); return node; }

  function plural(n, word, many) { return n + ' ' + (n === 1 ? word : (many || word + 's')); }

  // ---------------------------------------------------------------------------
  // Geometry (pure — unit tested)
  // ---------------------------------------------------------------------------

  // computeStageLayout maps the stage host's VISUAL rect (as returned by
  // getBoundingClientRect) and the CSS zoom factor to the frame box in CSS px:
  // centred horizontally, below the ruler, scaled down only when the requested
  // width is wider than the stage.
  function computeStageLayout(hostRect, zoom, width, opts) {
    opts = opts || {};
    var z = zoom > 0 ? zoom : 1;
    var padX = opts.padX !== undefined ? opts.padX : STAGE_PAD_X;
    var rulerH = opts.rulerH !== undefined ? opts.rulerH : RULER_H;
    var padB = opts.padBottom !== undefined ? opts.padBottom : STAGE_PAD_BOTTOM;
    var hl = hostRect.left / z;
    var ht = hostRect.top / z;
    var hw = hostRect.width / z;
    var hh = hostRect.height / z;
    var availW = Math.max(160, hw - 2 * padX);
    var availH = Math.max(120, hh - rulerH - padB);
    var scale = width > availW ? availW / width : 1;
    var shownW = width * scale;
    var cx = hl + hw / 2;
    return {
      zoom: z,
      scale: scale,
      width: width,
      left: Math.round((cx - shownW / 2) * 100) / 100,
      top: Math.round((ht + rulerH) * 100) / 100,
      height: Math.round(availH / scale),
      shownW: shownW,
      shownH: availH,
      cx: cx,
      hostLeft: hl,
      hostTop: ht,
      hostW: hw,
      hostH: hh
    };
  }

  // dragWidthFor maps a pointer position to a width, linearly from where the
  // drag started: both edges move symmetrically about the centre, so one visual
  // px of pointer travel is 2 / (zoom * scale) CSS px of width. The handle stays
  // under the pointer at any zoom.
  function dragWidthFor(start, clientX) {
    var k = (start.zoom || 1) * (start.scale || 1);
    return start.width + (start.side || 1) * 2 * (clientX - start.x) / k;
  }

  // snapWidth pulls a raw drag width onto the nearest detent within radius:
  // the presets and the page's own @media breakpoints. Returns the width to
  // apply and the detent it landed on (or null).
  function snapWidth(raw, detents, radius) {
    var w = clampWidth(raw);
    var best = null;
    for (var i = 0; i < detents.length; i++) {
      var d = detents[i];
      var dist = Math.abs(d.width - raw);
      if (dist <= radius && (!best || dist < Math.abs(best.width - raw))) { best = d; }
    }
    return best ? { width: best.width, detent: best } : { width: w, detent: null };
  }

  // spillGeometry sizes the hatched overflow band beside the frame: to scale
  // when it fits the right gutter, compressed (and labelled so) when not.
  function spillGeometry(overflow, scale, room) {
    var full = Math.max(0, overflow) * scale;
    var avail = Math.max(0, room);
    var drawn = Math.min(full, avail);
    return { full: full, drawn: drawn, compressed: full > 0 && drawn < full - 0.5, ratio: full > 0 ? drawn / full : 1 };
  }

  // zoomFactor measures visual px per CSS px in the mount root's coordinate
  // space with a hidden 100px probe. 1 when nothing is zoomed.
  function zoomFactor() {
    var probe = state.probe;
    if (!probe || !probe.parentNode) {
      probe = el('div', 'position: fixed; left: 0; top: 0; width: 100px; height: 1px; visibility: hidden; pointer-events: none');
      probe.setAttribute('aria-hidden', 'true');
      getMountRoot().appendChild(probe);
      state.probe = probe;
    }
    var w = 0;
    try { w = probe.getBoundingClientRect().width; } catch (e) { w = 0; }
    return w > 0 ? w / 100 : 1;
  }

  function detents() {
    var out = PRESETS.map(function(p) { return { width: p.width, label: p.name, kind: 'preset' }; });
    (state.breakpoints || []).forEach(function(bp) {
      if (bp < MIN_WIDTH || bp > MAX_WIDTH) { return; }
      var dup = out.filter(function(d) { return d.width === bp; })[0];
      if (dup) { dup.label += ' · @' + bp; dup.kind = 'both'; } else { out.push({ width: bp, label: '@' + bp, kind: 'breakpoint' }); }
    });
    out.sort(function(a, b) { return a.width - b.width; });
    return out;
  }

  function detentAt(w) {
    var ds = detents();
    for (var i = 0; i < ds.length; i++) { if (ds[i].width === w) { return ds[i]; } }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Frame access
  // ---------------------------------------------------------------------------

  function frameWin() {
    try { return state.iframe && state.iframe.contentWindow; } catch (e) { return null; }
  }

  function frameDoc() {
    try { return state.iframe && state.iframe.contentDocument; } catch (e) { return null; }
  }

  function frameRoute() {
    try {
      var loc = frameWin().location;
      return loc.pathname + loc.search;
    } catch (e) { return ''; }
  }

  // ---------------------------------------------------------------------------
  // Preview fix: a persistent adopted sheet on the framed document that holds
  // the relaxation rule of every cause the user is trying. No DOM mutation;
  // detached around every real measurement; removed on close.
  // ---------------------------------------------------------------------------

  function causeKey(c) { return (c.selector || '') + '|' + (c.property || ''); }

  function triedList() {
    var out = [];
    for (var k in state.tried) { if (state.tried.hasOwnProperty(k)) { out.push(state.tried[k]); } }
    out.sort(function(a, b) { return a.n - b.n; });
    return out;
  }

  function previewAttached() {
    var doc = frameDoc();
    if (!doc || !state.previewSheet || state.previewDoc !== doc) { return false; }
    var list = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
    return list.indexOf(state.previewSheet) !== -1;
  }

  function detachPreview() {
    var doc = frameDoc();
    if (!previewAttached()) { return false; }
    try {
      var list = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
      doc.adoptedStyleSheets = list.filter(function(s) { return s !== state.previewSheet; });
      return true;
    } catch (e) { return false; }
  }

  function attachPreview() {
    var doc = frameDoc();
    if (!doc || !state.previewSheet || state.previewDoc !== doc || previewAttached()) { return; }
    try {
      var list = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
      doc.adoptedStyleSheets = list.concat([state.previewSheet]);
    } catch (e) { console.error('[Responsive] could not apply the fix preview', e); }
  }

  // applyPreviewSheet makes the sheet hold exactly the tried causes. Returns
  // false (and says why in the console) when the page cannot take one.
  function applyPreviewSheet() {
    var doc = frameDoc();
    var win = frameWin();
    var list = triedList();
    if (!doc || !win) { return false; }
    if (!list.length) { detachPreview(); state.preview = null; return true; }
    if (typeof win.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) {
      console.error('[Responsive] this browser cannot preview a fix (no constructed stylesheets)');
      return false;
    }
    if (!state.previewSheet || state.previewDoc !== doc) {
      try { state.previewSheet = new win.CSSStyleSheet(); } catch (e) { return false; }
      state.previewDoc = doc;
    }
    try {
      state.previewSheet.replaceSync(list.map(function(t) { return t.selector + ' { ' + t.relax + ' }'; }).join('\n'));
    } catch (e) {
      console.error('[Responsive] fix preview rule rejected', e);
      return false;
    }
    attachPreview();
    return true;
  }

  function clearPreview() {
    detachPreview();
    state.tried = {};
    state.preview = null;
    state.previewSheet = null;
    state.previewDoc = null;
  }

  function togglePreview(c) {
    if (!c || !c.relax) { return false; }
    var k = causeKey(c);
    if (state.tried[k]) { delete state.tried[k]; } else {
      state.tried[k] = { n: c.n, selector: c.selector, property: c.property, relax: c.relax, savesPx: c.savesPx };
    }
    if (!applyPreviewSheet()) { delete state.tried[k]; }
    captureShifts();
    return !!state.tried[k];
  }

  // ---------------------------------------------------------------------------
  // Measurement
  // ---------------------------------------------------------------------------

  // liveMeasure is the cheap tier: the page width against its viewport, read
  // on the same frame as the width change (and, with a fix preview on, also
  // with the preview applied). Every width readout draws from it.
  function liveMeasure() {
    var ns = window.__devtool_responsive;
    var win = frameWin();
    if (!ns || typeof ns.measurePage !== 'function' || !win) { state.live = null; return null; }
    var m;
    try {
      if (!win.document || !win.document.documentElement) { state.live = null; return null; }
      var had = detachPreview();
      m = ns.measurePage(win);
      if (had) {
        attachPreview();
        m.previewOverflow = ns.measurePage(win).overflow;
      }
    } catch (e) {
      state.live = null;
      return null; // cross-origin or mid-navigation
    }
    m.width = state.width;
    state.live = m;
    if (m.viewportWidth && Math.abs(m.viewportWidth - state.width) <= 1) {
      state.health[state.width] = m.overflow > 0 ? 1 : 0;
    }
    return m;
  }

  function settled() {
    var a = state.analysis;
    return !!(a && a.width === state.width && !state.measuring);
  }

  // current returns what the headline should state for THIS width: the live
  // measurement while causes settle, the settled analysis after.
  function current() {
    var lv = state.live && state.live.width === state.width ? state.live : null;
    var a = state.analysis && state.analysis.width === state.width ? state.analysis : null;
    if (lv) { return { pageWidth: lv.pageWidth, viewportWidth: lv.viewportWidth, overflow: lv.overflow }; }
    if (a) { return { pageWidth: a.pageWidth, viewportWidth: a.viewportWidth, overflow: a.overflow }; }
    return null;
  }

  // captureShifts runs the layout/overflow detectors (responsive.js) against
  // the frame's contentWindow at the current width with the fix preview
  // detached, measures the page and clusters the overflow findings into root
  // causes, then re-applies the preview and measures what it would give.
  function captureShifts() {
    if (state.shiftTimer) { clearTimeout(state.shiftTimer); }
    state.shiftTimer = null;
    var ns = window.__devtool_responsive;
    if (!state.iframe || !ns || typeof ns.detectLayoutIssues !== 'function') {
      return state.shifts;
    }
    var win;
    try {
      win = state.iframe.contentWindow;
      if (!win || !win.document) { return state.shifts; }
    } catch (e) {
      state.analysisError = 'the framed page is not readable (cross-origin)';
      renderAll();
      return state.shifts;
    }

    var had = detachPreview();
    var findings = [];
    try {
      findings = findings.concat(ns.detectLayoutIssues(win, state.width) || []);
      if (typeof ns.detectOverflowIssues === 'function') {
        findings = findings.concat(ns.detectOverflowIssues(win, state.width) || []);
      }
    } catch (e) {
      if (had) { attachPreview(); }
      return state.shifts; // detector threw (e.g. mid-navigation); keep last good
    }

    var nextIds = {};
    for (var i = 0; i < findings.length; i++) {
      var f = findings[i];
      f.isNew = !state.prevShiftIds[f.id];
      f.width = state.width;
      nextIds[f.id] = true;
    }
    findings.sort(function(a, b) {
      var sevRank = { critical: 0, warning: 1, info: 2 };
      var sa = sevRank[a.severity] != null ? sevRank[a.severity] : 3;
      var sb = sevRank[b.severity] != null ? sevRank[b.severity] : 3;
      if (sa !== sb) { return sa - sb; }
      if (a.isNew !== b.isNew) { return a.isNew ? -1 : 1; }
      return (a.selector || '').localeCompare(b.selector || '');
    });

    state.prevShiftIds = nextIds;
    state.shifts = findings;
    state.analysisError = '';
    try {
      state.measuredWidth = win.innerWidth || 0;
      state.analysis = typeof ns.clusterCauses === 'function' ? ns.clusterCauses(win, findings) : null;
      if (state.analysis) { state.analysis.width = state.width; }
      state.breakpoints = typeof ns.parseBreakpoints === 'function' ? ns.parseBreakpoints(win) : [];
    } catch (e) {
      state.analysis = null;
      state.analysisError = (e && e.message) || String(e);
      console.error('[Responsive] cause analysis failed', e);
    }
    if (had) { attachPreview(); }
    state.preview = null;
    if (had && state.analysis) {
      try { state.preview = ns.measurePage(win); } catch (e) { state.preview = null; }
    }
    state.measuring = false;
    var before = state.live && state.live.width === state.width ? state.live.overflow : null;
    liveMeasure();
    if (before !== null && state.live && state.live.overflow !== before) { state.spillAnimUntil = Date.now() + 500; }
    evaluateAgainstSent();

    state.enter = true;
    renderAll();
    state.enter = false;
    bindScrollTracking();
    announce();
    if (!state.sweep) { emitState(); }
    return findings;
  }

  // evaluateAgainstSent compares a fresh settled measurement with the
  // baseline stored at send time. Only the same width on the same route is
  // comparable; the receipt advances only on that comparison.
  function evaluateAgainstSent() {
    var s = state.lastSent;
    var a = state.analysis;
    if (!s || !a || a.width !== s.width) { return; }
    if (s.route && frameRoute() && frameRoute() !== s.route) { s.compare = 'route'; return; }
    s.compare = 'here';
    if (s.outcome === 'fixed') { return; }
    var k = window.__devtool_activity;
    if (s.overflow > 0 && a.overflow === 0) {
      s.outcome = 'fixed';
      s.fixedAt = Date.now();
      var measure = s.overflow + ' → 0px';
      var detail = 'No sideways scroll at ' + s.width + 'px';
      if (state.stepper) {
        state.stepper.verify({ measure: measure, detail: detail });
        var m = state.stepper.el.querySelector('.agnt-measure');
        if (m && m.parentNode) { m.parentNode.removeChild(m); } // the headline states it
      }
      if (k) { k.publish('check.verified', { ref: s.ref, measure: measure, detail: detail, surface: 'responsive' }); }
      celebrate();
    } else if (a.overflow !== s.overflow && s.lastChecked !== a.overflow) {
      s.lastChecked = a.overflow;
      var n = a.causes.length;
      if (k) {
        k.publish('check.failed', {
          ref: s.ref, measure: s.overflow + ' → ' + a.overflow + 'px', surface: 'responsive',
          detail: n === 1 ? '1 cause remains' : plural(n, 'cause') + ' remain'
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Hand-off
  // ---------------------------------------------------------------------------

  // captureSnapshot freezes the framed page as sent: its DOM with every
  // same-origin stylesheet inlined (so a later CSS edit cannot repaint it) and
  // scripts removed, plus the scroll position. Shown as "When sent" after a
  // recheck. Returns null when the page cannot be serialised.
  function captureSnapshot(win, width, pageWidth) {
    try {
      var doc = win.document;
      var css = [];
      var sheets = doc.styleSheets || [];
      for (var i = 0; i < sheets.length; i++) {
        try {
          var rules = sheets[i].cssRules;
          for (var j = 0; j < rules.length; j++) { css.push(rules[j].cssText); }
        } catch (e) {
          if (sheets[i].href) { css.push('@import url("' + String(sheets[i].href).replace(/"/g, '%22') + '");'); }
        }
      }
      Array.prototype.slice.call(doc.adoptedStyleSheets || []).forEach(function(s) {
        if (s === state.previewSheet) { return; }
        try { Array.prototype.forEach.call(s.cssRules, function(r) { css.push(r.cssText); }); } catch (e) { /* skip */ }
      });
      var clone = doc.documentElement.cloneNode(true);
      Array.prototype.slice.call(clone.querySelectorAll('script, link[rel~="stylesheet"], style, noscript, [id^="__devtool"]'))
        .forEach(function(n) { if (n.parentNode) { n.parentNode.removeChild(n); } });
      var head = clone.querySelector('head');
      if (!head) { head = doc.createElement('head'); clone.insertBefore(head, clone.firstChild); }
      var base = doc.createElement('base');
      base.setAttribute('href', win.location.href);
      head.insertBefore(base, head.firstChild);
      var style = doc.createElement('style');
      style.textContent = css.join('\n');
      head.appendChild(style);
      var html = '<!doctype html>' + clone.outerHTML;
      if (html.length > 3000000) { return null; }
      return { html: html, scrollX: win.scrollX || 0, scrollY: win.scrollY || 0, width: width, pageWidth: pageWidth, at: Date.now() };
    } catch (e) {
      console.warn('[Responsive] could not capture the page as sent; Compare will show the measurements only', e);
      return null;
    }
  }

  // sendRequest hands off the measured break to the agent via the proxy WS
  // pipeline. Verdict, causes and payload are committed together: if causes
  // are still settling, they are measured now, at this width, first. A send
  // that never left the page says so — never a silent no-op.
  function sendRequest(onlyCause) {
    if (!settled()) { captureShifts(); }
    var core = getCore();
    var st = getState();
    var ref = 'resp-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
    var causes = onlyCause ? st.causes.filter(function(c) { return c.n === onlyCause.n; }) : st.causes;
    var tried = triedList();
    var ok = false;
    if (core && core.send) {
      ok = core.send('responsive_request', {
        ref: ref,
        width: st.width,
        headline: st.headline,
        pageWidth: st.pageWidth,
        viewportWidth: st.viewportWidth,
        overflow: st.overflow,
        causes: causes,
        reconciled: st.reconciled,
        residualPx: st.residualPx,
        tried: tried.map(function(t) { return { n: t.n, selector: t.selector, property: t.property, relax: t.relax }; }),
        previewOverflow: state.preview ? state.preview.overflow : undefined,
        shifts: st.shifts,
        selectors: st.selectors
      }) !== false;
    }
    if (ok) {
      var win = frameWin();
      state.lastSent = {
        ref: ref,
        width: st.width,
        pageWidth: st.pageWidth,
        overflow: st.overflow,
        causeCount: causes.length,
        route: frameRoute(),
        at: Date.now(),
        outcome: '',
        compare: 'here',
        snapshot: win ? captureSnapshot(win, st.width, st.pageWidth) : null
      };
      state.sendError = '';
      startReceipt(ref, causes.length, st.width);
      var bus = window.__devtool_activity;
      if (bus) { bus.publish('message.sent', { ref: ref, surface: 'responsive', label: plural(causes.length, 'cause') + ' at ' + st.width + 'px' }); }
    } else {
      state.sendError = core && core.send ? 'Not sent — agnt connection is down' : 'Not sent — agnt core not loaded';
      console.error('[Responsive] ' + state.sendError);
    }
    renderAll();
    return { sent: ok, error: state.sendError || undefined, lastSent: publicLastSent() };
  }

  function startReceipt(ref, n, width) {
    var k = kit();
    if (state.stepper) { state.stepper.destroy(); state.stepper = null; }
    if (state.pickupTimer) { clearTimeout(state.pickupTimer); state.pickupTimer = null; }
    if (!k) { return; }
    state.stepper = k.stepper({ flow: 'check', compact: true, stage: 'sent', detail: plural(n, 'cause') + ' at ' + width + 'px' });
    state.stepper.el.setAttribute('data-agnt-resp', 'stepper');
    state.stepper.follow(ref);
    // A hint, not a stage: the receipt itself never advances on a timer.
    state.pickupTimer = setTimeout(function() {
      state.pickupTimer = null;
      if (state.lastSent && state.lastSent.ref === ref && state.stepper && state.stepper.stage() === 'sent') {
        state.lastSent.quiet = true;
        renderHeadline();
      }
    }, NOT_PICKED_UP_MS);
  }

  function publicLastSent() {
    var s = state.lastSent;
    if (!s) { return null; }
    return {
      ref: s.ref, width: s.width, pageWidth: s.pageWidth, overflow: s.overflow, causeCount: s.causeCount,
      route: s.route, at: s.at, outcome: s.outcome || '', hasSnapshot: !!s.snapshot
    };
  }

  // emitState publishes the lightweight panel state. Sent when the panel opens
  // and after each capture settles, mirroring design_state.
  function emitState() {
    var core = getCore();
    if (!core || !core.send) { return; }
    var a = state.analysis;
    core.send('responsive_state', {
      width: state.width,
      shiftCount: state.shifts.length,
      pageWidth: a ? a.pageWidth : 0,
      overflow: a ? a.overflow : 0,
      causeCount: a ? a.causes.length : 0
    });
  }

  // ---------------------------------------------------------------------------
  // Chrome
  // ---------------------------------------------------------------------------

  function numBadge(n, tone, size) {
    size = size || 18;
    var b = el('span', 'display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;' +
      ' box-sizing: border-box; width: ' + size + 'px; height: ' + size + 'px; border-radius: 50%;' +
      ' background: ' + V(tone === 'muted' ? 'textMuted' : tone + 'Fg') + '; color: ' + V('onTone') + ';' +
      ' box-shadow: 0 0 0 1.5px ' + V('shieldOuter') + ';' +
      ' font-family: ' + (T() ? T().font.sans : 'sans-serif') + '; font-size: 12px; line-height: 1; font-weight: 700;' +
      ' font-variant-numeric: tabular-nums;', String(n));
    b.setAttribute('aria-hidden', 'true');
    return b;
  }

  // A small switch (role="switch") — the kit has no toggle primitive yet.
  function previewSwitch(on, onToggle, bare) {
    var b = el('button', 'all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; cursor: pointer;' +
      ' height: 24px; padding: 0 6px 0 4px; border-radius: 6px; ' + type('control') + ' color: ' + V(on ? 'successFg' : 'textSecondary') + ';');
    b.type = 'button';
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', on ? 'true' : 'false');
    b.setAttribute('data-agnt-resp', 'preview-fix');
    b.title = on ? 'Stop previewing this fix' : 'Apply this fix to the page in the frame (nothing is saved; close or Reset removes it)';
    var track = el('span', 'position: relative; display: inline-block; width: 28px; height: 16px; border-radius: 999px; flex: 0 0 auto;' +
      ' background: ' + (on ? V('success') : V('activeBg')) + '; box-shadow: inset 0 0 0 1px ' + V(on ? 'successBorder' : 'border') + ';' +
      ' transition: ' + motion().t('background-color', 'fast'));
    var knob = el('span', 'position: absolute; top: 2px; left: ' + (on ? 14 : 2) + 'px; width: 12px; height: 12px; border-radius: 50%;' +
      ' background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.3); transition: ' + motion().t('left', 'fast'));
    track.appendChild(knob);
    b.appendChild(track);
    if (bare) { b.setAttribute('aria-label', 'Preview fix'); } else { b.appendChild(document.createTextNode('Preview fix')); }
    b.addEventListener('focus', function() { b.style.outline = '2px solid ' + V('focus'); b.style.outlineOffset = '2px'; });
    b.addEventListener('blur', function() { b.style.outline = 'none'; });
    b.addEventListener('click', function(e) { e.stopPropagation(); onToggle(); });
    return b;
  }

  function segGroup(label) {
    var g = el('div', 'display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 8px;' +
      ' background: ' + V('chipBg') + '; flex: 0 0 auto;');
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    return g;
  }

  function buildShell(panel) {
    var k = kit();
    var shell = k.modeShell({
      mode: 'responsive',
      label: 'Responsive',
      icon: 'devices',
      mount: panel,
      frame: false,
      primary: { label: SEND_LABEL, icon: 'send', onClick: onPrimary },
      onClose: function() { teardown(); }
    });
    // The workbench owns the whole viewport: the shell becomes its top row
    // instead of a floating dock.
    var s = shell.el.style;
    s.position = 'relative';
    s.left = 'auto';
    s.top = 'auto';
    s.transform = 'none';
    s.translate = 'none';
    s.width = '100%';
    s.maxWidth = 'none';
    s.height = BAR1_H + 'px';
    s.minHeight = BAR1_H + 'px';
    s.padding = '0 8px 0 12px';
    s.gap = '12px';
    s.borderRadius = '0';
    s.border = '0';
    s.borderBottom = '1px solid ' + V('hairline');
    s.boxShadow = 'none';
    s.background = V('surface');
    s.backdropFilter = 'none';
    s.animation = 'none';
    s.flex = '0 0 auto';
    s.zIndex = '1';
    var grip = shell.el.querySelector('.agnt-shell-grip');
    if (grip) { grip.style.display = 'none'; }
    shell.el.setAttribute('data-agnt-resp', 'toolbar');
    shell.tools.style.gap = '12px';

    // Viewport group: presets + the width field.
    var presets = segGroup('Width presets');
    state.presetBtns = [];
    PRESETS.forEach(function(pr) {
      var b = k.button({ label: String(pr.width), variant: 'ghost', size: 'sm', pressed: false,
        title: pr.name + ' · ' + pr.width + 'px', onClick: function() { applyWidth(pr.width); } });
      b.setAttribute('data-width', String(pr.width));
      b.style.fontWeight = '600';
      b.style.fontVariantNumeric = 'tabular-nums';
      state.presetBtns.push(b);
      presets.appendChild(b);
    });
    state.presetGroup = presets;

    var field = el('label', 'display: inline-flex; align-items: center; height: 28px; box-sizing: border-box; padding: 0 8px 0 2px;' +
      ' border-radius: 6px; background: ' + V('surfaceInset') + '; border: 1px solid ' + V('border') + '; ' + type('control') +
      ' color: ' + V('textMuted') + '; flex: 0 0 auto;');
    var numInput = document.createElement('input');
    numInput.type = 'text';
    numInput.inputMode = 'numeric';
    numInput.value = String(state.width);
    numInput.setAttribute('aria-label', 'Viewport width in CSS pixels, 320 to 1920');
    numInput.style.cssText = 'all: unset; box-sizing: border-box; width: 52px; padding: 0 4px; text-align: right; ' + type('control') +
      ' font-weight: 700; color: ' + V('textStrong') + '; font-variant-numeric: tabular-nums;';
    numInput.addEventListener('keydown', function(e) {
      var step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowUp') { e.preventDefault(); applyWidth(state.width + step); numInput.select(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); applyWidth(state.width - step); numInput.select(); }
      if (e.key === 'Enter') { e.preventDefault(); commitField(); }
      if (e.key === 'Escape' && numInput.value !== String(state.width)) {
        e.preventDefault(); e.stopPropagation(); numInput.value = String(state.width);
      }
    });
    numInput.addEventListener('blur', commitField);
    numInput.addEventListener('change', commitField);
    var px = el('span', 'cursor: ew-resize; user-select: none; padding-left: 2px;', 'px');
    px.title = 'Drag sideways to scrub the width (Shift: 10px steps)';
    attachScrub(px);
    field.appendChild(numInput);
    field.appendChild(px);
    state.numInput = numInput;

    var sep = el('span', 'width: 1px; align-self: stretch; margin: 8px 0; background: ' + V('hairline') + '; flex: 0 0 auto;');

    var modes = segGroup('Annotations');
    state.modeBtns = {};
    [['causes', 'Causes', 'Show only the root causes of the sideways scroll'],
     ['all', 'All', 'Show every finding at this width'],
     ['off', 'Off', 'Hide the annotations']].forEach(function(m) {
      var b = k.button({ label: m[1], variant: 'ghost', size: 'sm', title: m[2], onClick: function() { setOverlayMode(m[0]); } });
      state.modeBtns[m[0]] = b;
      modes.appendChild(b);
    });

    var spacer = el('span', 'flex: 1 1 auto; min-width: 0;');

    var sweepBtn = k.button({ label: 'Check all widths', variant: 'ghost', icon: 'ruler',
      title: 'Measure the page at every preset and breakpoint and paint the ruler red or green', onClick: function() { runAutoSweep(); } });
    sweepBtn.setAttribute('data-agnt-resp', 'sweep');
    state.sweepBtn = sweepBtn;

    // Shown only while the primary slot is Recheck or Sweep and there is
    // still a break at the current width to send.
    var again = k.button({ label: 'Send', variant: 'secondary', icon: 'send', title: 'Send this width and its causes to your AI',
      onClick: function() { sendRequest(); } });
    again.setAttribute('data-agnt-resp', 'send-again');
    again.style.display = 'none';
    state.sendAgainBtn = again;

    [presets, field, sep, modes, spacer, sweepBtn, again].forEach(function(n) { shell.tools.appendChild(n); });

    // widthLabel is kept for callers that read it; the ruler chip is the
    // on-stage readout.
    var widthLabel = el('span', 'display: none', state.width + 'px');
    state.widthLabel = widthLabel;
    shell.tools.appendChild(widthLabel);
    return shell;
  }

  function commitField() {
    var n = state.numInput;
    if (!n) { return; }
    var raw = String(n.value).replace(/px$/i, '').trim();
    var v = Number(raw);
    if (!raw || isNaN(v) || v < MIN_WIDTH || v > MAX_WIDTH) {
      n.style.color = V('dangerFg');
      n.title = 'Enter 320–1920px';
      if (raw && !isNaN(v)) { applyWidth(v); }
      setTimeout(function() { if (state.numInput) { state.numInput.style.color = V('textStrong'); state.numInput.title = ''; state.numInput.value = String(state.width); } }, 1200);
      return;
    }
    applyWidth(v);
  }

  function attachScrub(node) {
    node.addEventListener('pointerdown', function(e) {
      if (e.button !== 0) { return; }
      e.preventDefault();
      var x0 = e.clientX;
      var w0 = state.width;
      function move(ev) { applyWidth(w0 + Math.round((ev.clientX - x0) * (ev.shiftKey ? 10 : 1))); }
      function up() {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
      }
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
    });
  }

  // primaryMode: what the one primary action is right now.
  //   send    — the current width breaks and has not been sent
  //   recheck — a report is out and not yet verified fixed
  //   sweep   — nothing to send (fits, or verified fixed)
  function primaryMode() {
    var s = state.lastSent;
    var cur = current();
    var breaks = !!(cur && cur.overflow > 0);
    // While a report is out, Recheck holds the primary slot; a break at
    // another width is offered as the secondary "Send <w>px".
    if (s && s.outcome !== 'fixed') { return 'recheck'; }
    return breaks ? 'send' : 'sweep';
  }

  function renderPrimary() {
    var shell = state.shell;
    if (!shell || !shell.primaryButton) { return; }
    var b = shell.primaryButton;
    var mode = primaryMode();
    var s = state.lastSent;
    var label = mode === 'send' ? SEND_LABEL : mode === 'recheck' ? 'Recheck ' + s.width + 'px' : 'Check all widths';
    var lab = b.querySelector('.agnt-btn-label');
    if (lab && lab.textContent !== label) { lab.textContent = label; }
    b.setAttribute('data-agnt-resp', 'primary');
    b.setAttribute('data-mode', mode);
    b.title = mode === 'send' ? 'Hand off this width, the measured page width and its root causes to your AI'
      : mode === 'recheck' ? 'Return to ' + s.width + 'px and measure again against what you sent'
      : 'Measure the page at every preset and breakpoint';
    var ic = b.querySelector('.agnt-icon');
    var want = mode === 'send' ? 'send' : mode === 'recheck' ? 'refresh' : 'ruler';
    if (ic && ic.getAttribute('data-icon') !== want && kit()) { b.replaceChild(kit().icon(want, 16), ic); }
    var old = b.querySelector('[data-agnt-resp="send-count"]');
    if (old) { old.parentNode.removeChild(old); }
    var a = state.analysis;
    if (mode === 'send' && settled() && a && a.causes.length) {
      var badge = el('span', 'display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px;' +
        ' padding: 0 5px; box-sizing: border-box; border-radius: 999px; background: rgba(255,255,255,.22); color: ' + V('onPrimary') + ';' +
        ' font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums;', String(a.causes.length));
      badge.setAttribute('data-agnt-resp', 'send-count');
      badge.title = plural(a.causes.length, 'root cause') + ' will be sent';
      b.appendChild(badge);
    }
    if (state.sendAgainBtn) {
      var cur = current();
      // Only for a break at another width: at the sent width, Recheck is the move.
      var sentW = state.lastSent && state.lastSent.width;
      state.sendAgainBtn.style.display = (mode !== 'send' && cur && cur.overflow > 0 && state.width !== sentW) ? '' : 'none';
      var al = state.sendAgainBtn.querySelector('.agnt-btn-label');
      if (al) { al.textContent = 'Send ' + state.width + 'px'; }
    }
    if (state.sweepBtn) { state.sweepBtn.style.display = mode === 'sweep' ? 'none' : ''; }
  }

  function onPrimary() {
    var mode = primaryMode();
    if (mode === 'send') { sendRequest(); }
    else if (mode === 'recheck') { recheck(); }
    else { runAutoSweep(); }
  }

  function buildPanel() {
    var sc = stageColors();
    var panel = el('div', 'position: fixed; top: 0; right: 0; bottom: 0; left: 0; width: 100%; z-index: ' + Z_PANEL + ';' +
      ' display: flex; flex-direction: column; background: ' + sc.bg + '; font-family: ' + (T() ? T().font.sans : 'sans-serif') + ';' +
      ' color: ' + V('text') + ';');
    panel.id = PANEL_ID;
    panel.setAttribute('data-agnt-scheme', sc.dark ? 'dark' : 'light');

    state.shell = buildShell(panel);

    var headline = el('div', 'display: flex; align-items: center; gap: 16px; padding: 0 12px 0 16px; height: ' + BAR2_H + 'px;' +
      ' box-sizing: border-box; flex: 0 0 auto; background: ' + V('surface') + '; border-bottom: 1px solid ' + V('hairline') + ';' +
      ' ' + type('control') + ' color: ' + V('text') + '; white-space: nowrap; overflow: hidden;');
    headline.setAttribute('data-agnt-resp', 'headline');
    panel.appendChild(headline);
    state.headline = headline;

    // Settled verdicts only are announced, never every drag frame.
    var live = el('div', 'position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap;');
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    panel.appendChild(live);
    state.liveRegion = live;

    var host = el('div', 'flex: 1 1 auto; position: relative; overflow: hidden; min-height: 0;' +
      ' background-color: ' + sc.bg + '; background-image: radial-gradient(' + sc.dot + ' 1px, transparent 1.4px);' +
      ' background-size: 20px 20px; background-position: 10px 10px;');
    host.setAttribute('data-agnt-resp', 'stage');
    var ruler = el('div', 'position: absolute; left: 0; right: 0; top: 0; height: ' + RULER_H + 'px; user-select: none; ' + type('caption') +
      ' font-variant-numeric: tabular-nums; color: ' + V('textMuted') + ';');
    ruler.setAttribute('data-agnt-resp', 'ruler');
    host.appendChild(ruler);
    var tray = el('div', 'position: absolute; left: 16px; right: 16px; bottom: 12px; display: none; flex-direction: column; gap: 4px;');
    tray.setAttribute('data-agnt-resp', 'tray');
    host.appendChild(tray);
    state.tray = tray;
    state.ruler = ruler;
    state.host = host;
    panel.appendChild(host);

    var resultsPane = el('div', 'display: none; flex: 0 0 auto; max-height: 34%; overflow: auto; background: ' + V('surface') + ';' +
      ' border-top: 1px solid ' + V('hairline') + '; padding: 8px 16px 12px; ' + type('control') + ' color: ' + V('text') + ';');
    resultsPane.setAttribute('data-agnt-resp', 'sweep-results');
    panel.appendChild(resultsPane);
    state.resultsPane = resultsPane;
    return panel;
  }

  function repaintScheme() {
    if (!state.panel || !state.host) { return; }
    var sc = stageColors();
    state.panel.style.background = sc.bg;
    state.panel.setAttribute('data-agnt-scheme', sc.dark ? 'dark' : 'light');
    state.host.style.backgroundColor = sc.bg;
    state.host.style.backgroundImage = 'radial-gradient(' + sc.dot + ' 1px, transparent 1.4px)';
    layoutStage();
  }

  // mountStageLayers creates the root-mounted fixed layers above the frame:
  // outlines (clipped and scaled with the frame), the spill band, callouts
  // with their leaders, the two edge handles and the width bubble.
  function mountStageLayers() {
    var root = getMountRoot();
    var overlay = el('div', 'position: fixed; pointer-events: none; overflow: hidden; transform-origin: 0 0; border-radius: 10px; z-index: ' + zAnnot());
    overlay.setAttribute('data-agnt-resp', 'overlay');
    root.appendChild(overlay);
    state.overlayLayer = overlay;

    var spill = el('div', 'position: fixed; pointer-events: none; z-index: ' + zAnnot());
    spill.setAttribute('data-agnt-resp', 'spill-layer');
    root.appendChild(spill);
    state.spillLayer = spill;

    var gutter = el('div', 'position: fixed; pointer-events: none; overflow: hidden; z-index: ' + zAnnot());
    gutter.setAttribute('data-agnt-resp', 'callouts');
    root.appendChild(gutter);
    state.gutterLayer = gutter;

    var ring = el('div', 'position: fixed; pointer-events: none; border-radius: 10px; opacity: 0; z-index: ' + zAnnot());
    ring.setAttribute('data-agnt-resp', 'verify-ring');
    root.appendChild(ring);
    state.ringEl = ring;

    state.handleEl = makeHandle(DRAG_TITLE, 1);
    state.handleLeftEl = makeHandle(DRAG_TITLE_LEFT, -1);
    root.appendChild(state.handleLeftEl);
    root.appendChild(state.handleEl);

    var bubble = el('div', 'position: fixed; display: none; pointer-events: none; transform: translate(-50%, -100%);' +
      ' padding: 4px 8px; border-radius: 8px; text-align: center; z-index: ' + (zAnnot() + 1) + '; ' + (T() ? T().material('raised') : ''));
    bubble.setAttribute('data-agnt-resp', 'width-bubble');
    root.appendChild(bubble);
    state.bubbleEl = bubble;
  }

  function makeHandle(title, side) {
    var h = el('div', 'position: fixed; width: 24px; cursor: ew-resize; z-index: ' + (zAnnot() + 1) + ';' +
      ' display: flex; align-items: center; justify-content: center; outline: none; touch-action: none;');
    h.title = title;
    h.tabIndex = 0;
    h.setAttribute('role', 'slider');
    h.setAttribute('aria-label', title);
    h.setAttribute('aria-valuemin', String(MIN_WIDTH));
    h.setAttribute('aria-valuemax', String(MAX_WIDTH));
    h.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight');
    h.setAttribute('data-agnt-resp', side > 0 ? 'handle' : 'handle-left');
    var grip = el('div', 'box-sizing: border-box; width: 4px; height: 40px; border-radius: 999px; background: ' + V('textMuted') + ';' +
      ' box-shadow: 0 0 0 1px ' + V('shieldOuter') + ';' +
      ' transition: ' + motion().t('width, height, background-color', 'fast'));
    h.appendChild(grip);
    h._grip = grip;
    function hot(on) {
      grip.style.width = on ? '6px' : '4px';
      grip.style.height = on ? '64px' : '40px';
      grip.style.background = on ? V('accent') : V('textMuted');
      grip.style.boxShadow = on ? '0 0 0 1px ' + V('shieldOuter') + ', 0 0 0 4px ' + V('accentBg') : '0 0 0 1px ' + V('shieldOuter');
    }
    h._hot = hot;
    h.addEventListener('mouseenter', function() { state.hoverHandle = h; hot(true); renderBubble(); });
    h.addEventListener('mouseleave', function() { if (state.hoverHandle === h) { state.hoverHandle = null; } if (!state.dragging) { hot(false); } renderBubble(); });
    h.addEventListener('focus', function() { state.hoverHandle = h; hot(true); renderBubble(); });
    h.addEventListener('blur', function() { if (state.hoverHandle === h) { state.hoverHandle = null; } hot(false); renderBubble(); });
    h.addEventListener('keydown', function(e) {
      var step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { applyWidth(state.width + step * side); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { applyWidth(state.width - step * side); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'Home') { applyWidth(MIN_WIDTH); e.preventDefault(); }
      if (e.key === 'End') { applyWidth(MAX_WIDTH); e.preventDefault(); }
    });
    h.addEventListener('dblclick', function(e) { stepDetent(e.shiftKey ? 1 : -1); });
    attachResizeDrag(h, side);
    return h;
  }

  // stepDetent moves to the next preset/breakpoint below (-1) or above (+1).
  function stepDetent(dir) {
    var ds = detents();
    var w = state.width;
    var next = null;
    for (var i = 0; i < ds.length; i++) {
      if (dir < 0 && ds[i].width < w) { next = ds[i]; }
      if (dir > 0 && ds[i].width > w && !next) { next = ds[i]; }
    }
    if (next) { applyWidth(next.width); }
    return state.width;
  }

  // attachResizeDrag wires the centre-anchored edge-resize gesture onto a
  // handle with pointer capture (mouse, touch and pen). The start point, zoom
  // and scale are captured once, so the width is a linear function of pointer
  // travel (dragWidthFor). Detents pull within DETENT_PX; Alt disables them;
  // Escape restores the width the drag started from.
  function attachResizeDrag(handle, side) {
    function start(e) {
      if (state.dragging) { return; }
      if (e.button !== undefined && e.button !== 0) { return; }
      e.preventDefault();
      var L = state.layout || { zoom: 1, scale: 1 };
      state.dragging = true;
      state.drag = { x: e.clientX, width: state.width, startWidth: state.width, zoom: L.zoom, scale: L.scale, side: side, handle: handle, detent: null };
      if (e.pointerId !== undefined && handle.setPointerCapture) {
        try { handle.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
      }
      handle._hot(true);
      try { window.__devtool_core.beginDragShield(); } catch (err) { /* optional */ }
      document.addEventListener('pointermove', onDragMove, true);
      document.addEventListener('mousemove', onDragMove, true);
      document.addEventListener('pointerup', onDragEnd, true);
      document.addEventListener('mouseup', onDragEnd, true);
      document.addEventListener('pointercancel', onDragEnd, true);
      renderBubble();
    }
    handle.addEventListener('pointerdown', start);
    handle.addEventListener('mousedown', start);
  }

  function onDragMove(e) {
    if (!state.dragging || !state.drag) { return; }
    state.dragAlt = !!e.altKey;
    if (state.dragPendingX === e.clientX) { return; }
    state.dragPendingX = e.clientX;
    if (state.dragRaf) { return; }
    state.dragRaf = requestAnimationFrame(function() {
      state.dragRaf = 0;
      if (!state.dragging || !state.drag) { return; }
      var raw = dragWidthFor(state.drag, state.dragPendingX);
      var snap = state.dragAlt ? { width: clampWidth(raw), detent: null } : snapWidth(raw, detents(), DETENT_PX);
      state.drag.detent = snap.detent;
      applyWidth(snap.width);
    });
  }

  function onDragEnd() {
    var d = state.drag;
    state.dragging = false;
    state.drag = null;
    state.dragPendingX = null;
    if (state.dragRaf) { cancelAnimationFrame(state.dragRaf); state.dragRaf = 0; }
    document.removeEventListener('pointermove', onDragMove, true);
    document.removeEventListener('mousemove', onDragMove, true);
    document.removeEventListener('pointerup', onDragEnd, true);
    document.removeEventListener('mouseup', onDragEnd, true);
    document.removeEventListener('pointercancel', onDragEnd, true);
    if (d && d.handle && state.hoverHandle !== d.handle) { d.handle._hot(false); }
    try { window.__devtool_core.endDragShield(); } catch (e) { /* optional */ }
    renderBubble();
  }

  function cancelDrag() {
    if (!state.dragging || !state.drag) { return false; }
    var w = state.drag.startWidth;
    onDragEnd();
    applyWidth(w);
    return true;
  }

  // renderBubble shows the width glued to the active handle while it is
  // hovered, focused or dragged: the number, plus the detent it sits on, the
  // range limit, or the display scale.
  function renderBubble() {
    var b = state.bubbleEl;
    var L = state.layout;
    var h = (state.drag && state.drag.handle) || state.hoverHandle;
    if (!b || !L || !h || !state.open) { if (b) { b.style.display = 'none'; } return; }
    var right = h === state.handleEl;
    var x = right ? L.left + L.shownW + 13 : L.left - 13;
    b.style.left = x + 'px';
    b.style.top = (L.top + L.shownH / 2 - 44) + 'px';
    b.style.display = 'block';
    b.textContent = '';
    b.appendChild(el('div', 'font-size: 14px; line-height: 18px; font-weight: 700; font-variant-numeric: tabular-nums; color: ' + V('textStrong'), String(state.width)));
    var sub = '';
    var d = detentAt(state.width);
    if (state.width === MIN_WIDTH) { sub = 'Minimum'; }
    else if (state.width === MAX_WIDTH) { sub = 'Maximum'; }
    else if (d) { sub = d.label; }
    if (L.scale < 1) { sub = (sub ? sub + ' · ' : '') + 'shown at ' + Math.round(L.scale * 100) + '%'; }
    if (sub) { b.appendChild(el('div', type('caption') + ' color: ' + V('textSecondary') + '; white-space: nowrap;', sub)); }
  }

  // ---------------------------------------------------------------------------
  // Layout
  // ---------------------------------------------------------------------------

  function trayRows() {
    var a = state.analysis;
    if (!settled() || state.overlayMode === 'off' || !a || a.overflow <= 0 || !a.causes.length) { return 0; }
    return Math.min(3, a.causes.length);
  }

  function useTray(L) {
    return (L.left - L.hostLeft) < CARD_MIN + 40;
  }

  // layoutStage positions the frame and every stage layer for the current
  // width. Called on open, on width change, when the sweep drawer opens and
  // on window resize.
  function layoutStage() {
    if (!state.open || !state.contentFrame || !state.host) { return; }
    var hr = state.host.getBoundingClientRect();
    var z = zoomFactor();
    var L = computeStageLayout(hr, z, state.width);
    var rows = trayRows();
    L.tray = useTray(L) && rows > 0;
    if (L.tray) {
      L = computeStageLayout(hr, z, state.width, { padBottom: 12 + rows * (TRAY_ROW_H + 4) + 12 });
      L.tray = true;
    }
    state.layout = L;

    var cf = state.contentFrame.style;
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

    if (state.overlayLayer) {
      var ol = state.overlayLayer.style;
      ol.left = L.left + 'px';
      ol.top = L.top + 'px';
      ol.width = L.width + 'px';
      ol.height = L.height + 'px';
      ol.transform = L.scale < 1 ? 'scale(' + L.scale + ')' : 'none';
    }
    [state.gutterLayer, state.spillLayer].forEach(function(layer) {
      if (!layer) { return; }
      layer.style.left = L.hostLeft + 'px';
      layer.style.top = L.hostTop + 'px';
      layer.style.width = L.hostW + 'px';
      layer.style.height = L.hostH + 'px';
    });
    if (state.ringEl) {
      state.ringEl.style.left = L.left + 'px';
      state.ringEl.style.top = L.top + 'px';
      state.ringEl.style.width = L.shownW + 'px';
      state.ringEl.style.height = L.shownH + 'px';
    }
    if (state.compareEl) { placeCompare(); }
    // Handles sit OUTSIDE the frame edge, so they never cover page content.
    placeHandle(state.handleEl, L.left + L.shownW + 1, L);
    placeHandle(state.handleLeftEl, L.left - 25, L);
    if (state.presetGroup) { state.presetGroup.style.display = L.hostW < 980 ? 'none' : ''; }
    renderRuler();
    renderSpill();
    renderCallouts();
    renderBubble();
  }

  function placeHandle(h, left, L) {
    if (!h) { return; }
    h.style.left = left + 'px';
    h.style.top = L.top + 'px';
    h.style.height = L.shownH + 'px';
    h.setAttribute('aria-valuenow', String(state.width));
    h.setAttribute('aria-valuetext', 'Viewport width, ' + state.width + ' CSS pixels');
  }

  // renderRuler: the frame's extent, the viewport-edge chip that moves with
  // the right edge, preset ticks (neutral) and the page's own breakpoints
  // (amber diamonds), labelled on both sides of centre without collisions,
  // and the health ribbon — red where a measured width breaks, green where
  // it fits. Clicking a tick snaps the width to it.
  function renderRuler() {
    var r = state.ruler;
    var L = state.layout;
    if (!r || !L) { return; }
    r.textContent = '';
    var cxLocal = L.cx - L.hostLeft;
    var left = L.left - L.hostLeft;
    var rightEdge = left + L.shownW;
    var k = L.scale;

    r.appendChild(el('div', 'position: absolute; left: 0; right: 0; bottom: 3px; height: 1px; background: ' + V('hairline')));
    r.appendChild(el('div', 'position: absolute; bottom: 3px; height: 2px; left: ' + left + 'px; width: ' + L.shownW + 'px;' +
      ' background: ' + mix(V('accent'), 70) + '; border-radius: 1px;'));

    // Health ribbon: one svg, two paths.
    var widths = Object.keys(state.health);
    if (widths.length) {
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('width', String(L.hostW));
      svg.setAttribute('height', '3');
      svg.setAttribute('data-agnt-resp', 'health');
      svg.style.cssText = 'position: absolute; left: 0; bottom: 0; overflow: visible;';
      var d = { 1: '', 0: '' };
      var seg = Math.max(1.5, k);
      widths.forEach(function(w) {
        var off = Number(w) * k / 2;
        [cxLocal - off, cxLocal + off].forEach(function(x) {
          d[state.health[w]] += 'M' + (x - seg / 2).toFixed(1) + ' 0h' + seg.toFixed(1) + 'v3h-' + seg.toFixed(1) + 'z';
        });
      });
      [[1, 'danger'], [0, 'success']].forEach(function(p) {
        if (!d[p[0]]) { return; }
        var path = document.createElementNS(ns, 'path');
        path.setAttribute('d', d[p[0]]);
        path.style.fill = V(p[1]);
        svg.appendChild(path);
      });
      r.appendChild(svg);
    }

    // Viewport-edge chip at the frame's right edge.
    var chip = el('div', 'position: absolute; top: 3px; left: ' + rightEdge + 'px; transform: translateX(-50%); z-index: 2;' +
      ' display: inline-flex; align-items: center; gap: 6px; height: 18px; padding: 0 7px; border-radius: 999px; white-space: nowrap;' +
      ' background: ' + V('accentBg') + '; box-shadow: inset 0 0 0 1px ' + V('accentBorder') + '; color: ' + V('accentFg') + ';' +
      ' font-size: 12px; line-height: 16px; font-weight: 700; font-variant-numeric: tabular-nums;');
    chip.setAttribute('data-agnt-resp', 'readout');
    chip.title = 'Viewport edge · ' + state.width + ' CSS px wide';
    var txt = String(state.width);
    if (L.scale < 1) { txt += ' · shown at ' + Math.round(L.scale * 100) + '%'; }
    if (!state.measuring && state.measuredWidth && Math.abs(state.measuredWidth - state.width) > 1) {
      txt += ' · page sees ' + state.measuredWidth + 'px';
      chip.style.color = V('warningFg');
      chip.style.background = V('warningBg');
      chip.style.boxShadow = 'inset 0 0 0 1px ' + V('warningBorder');
      chip.title = 'The framed page reports a ' + state.measuredWidth + 'px viewport, not ' + state.width + 'px';
    }
    chip.textContent = txt;
    r.appendChild(chip);
    var chipHalf = 10 + txt.length * 3.6;

    var ds = detents();
    var last = { l: 1e9, r: -1e9 };
    // The "no breakpoints" chip owns the ruler's left end; labels keep clear.
    var noBp = !!(state.analysis && !state.breakpoints.length);
    var reservedLeft = noBp ? 300 : 0;
    ds.forEach(function(t) {
      var off = t.width * k / 2;
      var bp = t.kind !== 'preset';
      [cxLocal - off, cxLocal + off].forEach(function(x, i) {
        if (x < 4 || x > L.hostW - 4) { return; }
        var color = bp ? V('warningFg') : V('textMuted');
        var tick = el('div', 'position: absolute; bottom: 3px; width: 11px; height: 10px; margin-left: -5px; left: ' + x + 'px; cursor: pointer;');
        if (bp) {
          tick.appendChild(el('div', 'position: absolute; left: 3px; top: 2px; width: 5px; height: 5px; transform: rotate(45deg); background: ' + V('warning')));
        } else {
          tick.appendChild(el('div', 'margin: 0 auto; width: 1px; height: 100%; background: ' + color));
        }
        tick.title = (bp ? 'CSS breakpoint · ' : 'Snap to ') + t.width + 'px' + (t.label && !bp ? ' (' + t.label + ')' : '');
        tick.onclick = function() { applyWidth(t.width); };
        r.appendChild(tick);
        // Labels never under the edge chip, never within 34px of the last
        // label on the same side.
        var nearEdge = Math.abs(x - rightEdge) < chipHalf + 14 || Math.abs(x - left) < 16 || x < reservedLeft;
        var side = i === 0 ? 'l' : 'r';
        var clear = side === 'r' ? x - last.r >= 34 : last.l - x >= 34;
        if (nearEdge || !clear) { return; }
        var lab = el('div', 'position: absolute; top: 3px; transform: translateX(-50%); left: ' + x + 'px; color: ' + color + ';' +
          ' cursor: pointer; white-space: nowrap; font-weight: ' + (bp ? '600' : '500') + ';', (bp ? '@' : '') + t.width);
        lab.onclick = tick.onclick;
        lab.title = tick.title;
        r.appendChild(lab);
        last[side] = x;
      });
    });

    if (noBp) {
      var none = el('div', 'position: absolute; left: 12px; top: 3px; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 6px;' +
        ' background: ' + V('chipBg') + '; color: ' + V('textSecondary') + '; font-size: 12px;', 'No width breakpoints in this page\'s CSS');
      none.setAttribute('data-agnt-resp', 'no-breakpoints');
      r.appendChild(none);
    }
  }

  // ---------------------------------------------------------------------------
  // The spill: the page's real extent, drawn as a hatched band growing out of
  // the device's right edge. Live while dragging; split into the causes'
  // slices once they settle; retracting (not snapping) when the page changes
  // at a fixed width — the recheck that proves a fix.
  // ---------------------------------------------------------------------------

  function renderSpill() {
    var layer = state.spillLayer;
    var L = state.layout;
    if (!layer || !L) { return; }
    var lv = state.live && state.live.width === state.width ? state.live : null;
    var s = state.lastSent;
    var comparing = state.comparing && s && s.width === state.width;
    var overflow = comparing ? s.overflow : (lv ? lv.overflow : 0);
    var previewOver = !comparing && lv && lv.previewOverflow !== undefined ? lv.previewOverflow : null;
    var frameRight = L.left + L.shownW - L.hostLeft;
    var room = L.hostW - frameRight - 20;
    var g = spillGeometry(overflow, L.scale, room);

    var band = layer.querySelector('[data-agnt-resp="spill"]');
    if (!band) {
      band = el('div', 'position: absolute; box-sizing: border-box; overflow: hidden; border-radius: 0 10px 10px 0;');
      band.setAttribute('data-agnt-resp', 'spill');
      band.setAttribute('aria-hidden', 'true');
      layer.appendChild(band);
    }
    // Width changes from a drag or preset never animate; a change of the
    // page at the same width (a reload, a fix landing) retracts over the
    // deliberate duration. Re-renders inside that window keep the same
    // transition, so they do not cut the motion short.
    var animate = Date.now() < state.spillAnimUntil && !state.dragging;
    band.style.transition = animate ? motion().t('width', 'deliberate', 'emphasized') : 'none';
    band.style.left = frameRight + 'px';
    band.style.top = (L.top - L.hostTop) + 'px';
    band.style.height = L.shownH + 'px';
    band.style.width = g.drawn + 'px';
    band.style.background = 'repeating-linear-gradient(135deg, ' + mix(V('danger'), 18) + ' 0 6px, transparent 6px 12px), ' + mix(V('danger'), 6);
    band.style.borderRight = g.drawn > 0 ? '1px ' + (g.compressed ? 'dotted' : 'dashed') + ' ' + mix(V('danger'), 70) : '0';
    band.style.borderTop = band.style.borderBottom = g.drawn > 0 ? '1px solid ' + mix(V('danger'), 22) : '0';
    band.setAttribute('data-overflow', String(overflow));
    band.textContent = '';
    state.spillW = g.drawn;

    var labels = layer.querySelector('[data-agnt-resp="spill-labels"]');
    if (!labels) {
      labels = el('div', 'position: absolute; pointer-events: none;');
      labels.setAttribute('data-agnt-resp', 'spill-labels');
      layer.appendChild(labels);
    }
    labels.textContent = '';
    if (overflow <= 0 || g.drawn < 1) { return; }
    var top = L.top - L.hostTop;
    labels.style.left = frameRight + 'px';
    labels.style.top = top + 'px';
    labels.style.width = Math.max(g.drawn, 1) + 'px';
    labels.style.height = L.shownH + 'px';

    // Inside the band: the tried part (green ghost) and the cause slices.
    var a = settled() && !comparing ? state.analysis : null;
    if (previewOver !== null && previewOver < overflow) {
      var keep = previewOver * L.scale * g.ratio;
      band.appendChild(el('div', 'position: absolute; top: 0; bottom: 0; left: ' + keep + 'px; right: 0;' +
        ' background: ' + V('surface') + '; opacity: .78; border-left: 1.5px dashed ' + V('success') + ';'));
    }
    if (a && a.reconciled && !state.dragging && a.overflow === overflow) {
      var x = 0;
      a.causes.forEach(function(c) {
        if (!c.savesPx) { return; }
        var w = c.savesPx * L.scale * g.ratio;
        var slice = el('div', 'position: absolute; top: 0; bottom: 0; left: ' + x + 'px; width: ' + w + 'px; box-sizing: border-box;' +
          ' border-right: 1px solid ' + mix(V('danger'), 45) + ';' + (state.focusCause && state.focusCause !== c.n ? ' opacity: .45;' : ''));
        slice.setAttribute('data-cause-slice', String(c.n));
        band.appendChild(slice);
        if (w >= 22) {
          var nb = numBadge(c.n, 'danger', 18);
          nb.style.cssText += '; position: absolute; top: 26px; left: ' + (x + w / 2 - 9) + 'px;';
          labels.appendChild(nb);
        }
        x += w;
      });
      if (a.residualPx > 0) {
        var rw = a.residualPx * L.scale * g.ratio;
        var res = el('div', 'position: absolute; top: 0; bottom: 0; left: ' + x + 'px; width: ' + rw + 'px;' +
          ' background: repeating-linear-gradient(135deg, ' + mix(V('textMuted'), 22) + ' 0 6px, transparent 6px 12px);');
        res.setAttribute('data-cause-slice', 'unexplained');
        res.title = '+' + a.residualPx + 'px no detected rule explains';
        band.appendChild(res);
      }
      drawSpillGhosts(band, L, g);
    }

    // Bracket along the top: |<—— +582px ——>|
    var tone = comparing ? 'textMuted' : 'dangerFg';
    var bracket = el('div', 'position: absolute; left: 0; right: 0; top: 8px; height: 9px; border-left: 1px solid ' + V(tone) + ';' +
      ' border-right: 1px solid ' + V(tone) + '; box-sizing: border-box;');
    bracket.appendChild(el('div', 'position: absolute; left: 0; right: 0; top: 4px; height: 1px; background: ' + V(tone)));
    labels.appendChild(bracket);
    var amount = el('div', 'position: absolute; top: 2px; left: 50%; transform: translateX(-50%); padding: 0 6px; border-radius: 6px;' +
      ' background: ' + V('surface') + '; box-shadow: 0 0 0 1px ' + V('dangerBorder') + '; white-space: nowrap; ' + type('control') +
      ' font-weight: 700; font-variant-numeric: tabular-nums; color: ' + V(tone) + ';',
      (comparing ? 'was +' : '+') + overflow + 'px' + (g.compressed ? ' · drawn at ' + Math.round(g.ratio * L.scale * 100) + '%' : ''));
    amount.setAttribute('data-agnt-resp', 'spill-amount');
    if (g.drawn < 70) { amount.style.left = '0'; amount.style.transform = 'none'; }
    labels.appendChild(amount);
    var pageW = comparing ? s.pageWidth : (lv ? lv.pageWidth : 0);
    var edge = el('div', 'position: absolute; bottom: 6px; right: 6px; white-space: nowrap; font-family: ' + fontMono() + ';' +
      ' font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; color: ' + V('dangerFg') + ';', 'page edge · ' + pageW + 'px');
    if (g.drawn < 130) { edge.style.right = 'auto'; edge.style.left = (g.drawn + 6) + 'px'; }
    labels.appendChild(edge);
  }

  // drawSpillGhosts draws each cause element's true box beyond the viewport
  // edge, inside the spill, at the spill's scale.
  function drawSpillGhosts(band, L, g) {
    var a = state.analysis;
    var doc = frameDoc();
    if (!a || !doc) { return; }
    var vw = a.viewportWidth;
    a.causes.forEach(function(c) {
      var r = causeRect(doc, c);
      if (!r || r.right <= vw + 1) { return; }
      var x0 = (Math.max(r.left, vw) - vw) * L.scale * g.ratio;
      var x1 = (r.right - vw) * L.scale * g.ratio;
      var y0 = Math.max(0, r.top) * L.scale;
      var y1 = Math.min(L.height, r.bottom) * L.scale;
      if (y1 - y0 < 2) { return; }
      var tried = !!state.tried[causeKey(c)];
      var ghost = el('div', 'position: absolute; box-sizing: border-box; left: ' + x0 + 'px; top: ' + y0 + 'px; width: ' + Math.max(1, x1 - x0) + 'px;' +
        ' height: ' + (y1 - y0) + 'px; border: 1.5px dashed ' + V(tried ? 'success' : 'dangerFg') + '; border-left: 0; border-radius: 0 4px 4px 0;' +
        (state.focusCause && state.focusCause !== c.n ? ' opacity: .35;' : ''));
      ghost.setAttribute('data-cause-ghost', String(c.n));
      band.appendChild(ghost);
    });
  }

  // celebrate: the verified moment. The spill has already retracted (it
  // animates when the page changes at a fixed width); the frame's ring
  // flashes success once.
  function celebrate() {
    var ring = state.ringEl;
    if (!ring) { return; }
    var m = motion();
    ring.style.boxShadow = '0 0 0 2px ' + V('success') + ', 0 0 0 7px ' + V('successBg');
    if (m.reduce) { ring.style.opacity = '1'; setTimeout(function() { ring.style.opacity = '0'; }, 900); return; }
    ring.style.transition = 'none';
    ring.style.opacity = '1';
    setTimeout(function() {
      ring.style.transition = m.t('opacity', 1200, 'exit');
      ring.style.opacity = '0';
    }, 700);
  }

  // ---------------------------------------------------------------------------
  // Headline
  // ---------------------------------------------------------------------------

  function chipFor(text, tone, spinner) {
    var k = kit();
    var c = k ? k.chip({ label: text, tone: tone }) : el('span', '', text);
    c.setAttribute('data-agnt-resp', 'status');
    c.style.fontWeight = '700';
    c.style.height = '24px';
    if (spinner) {
      var sp = el('span', 'display: inline-block; width: 10px; height: 10px; margin-left: 2px; border-radius: 50%;' +
        ' border: 1.5px solid currentColor; border-right-color: transparent; box-sizing: border-box;');
      sp.setAttribute('data-agnt-resp', 'spinner');
      sp.setAttribute('aria-hidden', 'true');
      if (!motion().reduce && sp.animate) {
        try { sp.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: 800, iterations: Infinity }); } catch (e) { /* static */ }
      }
      c.appendChild(sp);
    }
    return c;
  }

  function linkBtn(text, onClick, tone) {
    var b = el('button', 'all: unset; cursor: pointer; ' + type('control') + ' font-weight: 600; color: ' + V(tone || 'accentFg') + ';' +
      ' text-decoration: underline; text-underline-offset: 3px; text-decoration-color: ' + mix(V(tone || 'accentFg'), 40) + ';', text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    b.addEventListener('focus', function() { b.style.outline = '2px solid ' + V('focus'); b.style.outlineOffset = '2px'; });
    b.addEventListener('blur', function() { b.style.outline = 'none'; });
    return b;
  }

  // renderHeadline leads with the overflow amount, then the equation behind
  // it (page − viewport), then the meter whose overflow part is the stacked
  // causes, and the receipt. Only the cause column waits for the settle.
  function renderHeadline() {
    var bar = state.headline;
    if (!bar) { return; }
    bar.textContent = '';
    var a = state.analysis;
    var cur = current();
    var isSettled = settled();
    var s = state.lastSent;

    if (state.analysisError) {
      bar.appendChild(chipFor('Error', 'danger'));
      bar.appendChild(el('span', 'color: ' + V('dangerFg') + '; font-weight: 600;', 'Couldn\'t measure this page: ' + state.analysisError));
      bar.appendChild(linkBtn('Retry', function() { captureShifts(); }));
      renderReceipt(bar);
      renderPrimary();
      return;
    }
    if (!cur) {
      bar.appendChild(chipFor('Waiting', 'info', true));
      bar.appendChild(el('span', 'color: ' + V('textSecondary') + ';', 'Waiting for the page at ' + state.width + 'px…'));
      renderReceipt(bar);
      renderPrimary();
      return;
    }

    var breaks = cur.overflow > 0;
    var verifiedHere = s && s.outcome === 'fixed' && s.width === state.width && isSettled && !breaks;
    var previewOn = triedList().length > 0;
    var lvPrev = state.live && state.live.width === state.width ? state.live.previewOverflow : undefined;

    if (verifiedHere) {
      bar.appendChild(chipFor('Fixed', 'success'));
      var v = el('span', 'display: inline-flex; align-items: center; gap: 6px; ' + type('display') + ' color: ' + V('successFg') + ';');
      v.setAttribute('data-agnt-resp', 'verdict');
      if (kit()) { v.appendChild(kit().icon('checkCircle', 18)); }
      v.appendChild(document.createTextNode(s.width + 'px viewport · sideways scroll ' + s.overflow + ' → 0px'));
      bar.appendChild(v);
    } else if (breaks) {
      bar.appendChild(chipFor('Breaks', 'danger', !isSettled));
      var big = el('span', 'display: inline-flex; align-items: baseline; gap: 6px;');
      big.setAttribute('data-agnt-resp', 'verdict');
      big.appendChild(el('span', type('display') + ' font-size: 18px; font-weight: 700; color: ' + V('dangerFg') + ';', cur.overflow + 'px'));
      big.appendChild(el('span', 'color: ' + V('text') + '; font-weight: 600;', 'sideways scroll'));
      if (previewOn && lvPrev !== undefined) {
        big.appendChild(el('span', 'color: ' + V(lvPrev === 0 ? 'successFg' : 'warningFg') + '; font-weight: 700; font-variant-numeric: tabular-nums;',
          lvPrev === 0 ? '→ fits with ' + plural(triedList().length, 'fix', 'fixes') + ' tried' : '→ ' + lvPrev + 'px with ' + plural(triedList().length, 'fix', 'fixes') + ' tried'));
      }
      bar.appendChild(big);
      bar.appendChild(el('span', 'color: ' + V('textMuted') + '; font-variant-numeric: tabular-nums;',
        cur.pageWidth + ' page − ' + cur.viewportWidth + ' viewport'));
      if (previewOn) { bar.appendChild(linkBtn('Reset', function() { clearPreview(); captureShifts(); })); }
    } else {
      bar.appendChild(chipFor('Fits', 'success', !isSettled));
      var fit = el('span', type('bodyStrong') + ' color: ' + V('text') + ';', 'Fits horizontally at ' + cur.viewportWidth + 'px');
      fit.setAttribute('data-agnt-resp', 'verdict');
      bar.appendChild(fit);
      if (isSettled) {
        var other = state.shifts.length;
        if (other) {
          var more = el('span', 'display: inline-flex; gap: 6px; color: ' + V('textMuted') + ';');
          more.appendChild(document.createTextNode(plural(other, 'other finding') + ' ·'));
          more.appendChild(linkBtn(state.overlayMode === 'all' ? 'Showing' : 'Show', function() { setOverlayMode('all'); }));
          bar.appendChild(more);
        }
      }
    }

    if (breaks && !verifiedHere) { bar.appendChild(buildMeter(cur, isSettled ? a : null)); }
    renderReceipt(bar);
    renderPrimary();
  }

  // buildMeter: 8px proportional bar with a notch at the viewport edge; the
  // overflow part is one slice per cause (fix order, width = savesPx) plus
  // the unexplained remainder. Under it, the equation in tabular figures.
  function buildMeter(cur, a) {
    var col = el('div', 'display: flex; flex-direction: column; justify-content: center; gap: 3px; flex: 1 1 200px; min-width: 160px; max-width: 460px;');
    var meter = el('div', 'position: relative; display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: ' + V('chipBg') + ';');
    meter.setAttribute('data-agnt-resp', 'meter');
    var total = Math.max(cur.pageWidth, cur.viewportWidth, 1);
    var vwPct = Math.max(3, Math.min(100, cur.viewportWidth / total * 100));
    meter.appendChild(el('div', 'width: ' + vwPct + '%; background: ' + V('selectedBorder') + ';'));
    var overPct = 100 - vwPct;
    var hatch = function(c, alpha) { return 'repeating-linear-gradient(135deg, ' + mix(V(c), alpha) + ' 0 4px, ' + mix(V(c), Math.round(alpha * 0.45)) + ' 4px 8px)'; };
    if (a && a.reconciled && a.overflow === cur.overflow) {
      a.causes.forEach(function(c) {
        if (!c.savesPx) { return; }
        var seg = el('div', 'width: ' + (overPct * c.savesPx / a.overflow) + '%; background: ' + hatch('danger', 90) + '; border-left: 1px solid ' + V('surface') + ';' +
          (state.focusCause && state.focusCause !== c.n ? ' opacity: .35;' : ''));
        seg.setAttribute('data-cause-seg', String(c.n));
        seg.title = '#' + c.n + ' ' + c.name + ' · saves ' + c.savesPx + 'px';
        hoverLink(seg, c.n);
        meter.appendChild(seg);
      });
      if (a.residualPx > 0) {
        var r = el('div', 'flex: 1 1 auto; background: ' + hatch('textMuted', 60) + '; border-left: 1px solid ' + V('surface') + ';');
        r.setAttribute('data-cause-seg', 'unexplained');
        r.title = '+' + a.residualPx + 'px no detected rule explains';
        meter.appendChild(r);
      }
    } else {
      meter.appendChild(el('div', 'flex: 1 1 auto; background: ' + hatch('danger', 90) + ';'));
    }
    meter.appendChild(el('div', 'position: absolute; top: -1px; bottom: -1px; width: 2px; left: calc(' + vwPct + '% - 1px); background: ' + V('textStrong') + ';'));
    col.appendChild(meter);

    var cap = el('div', 'display: flex; align-items: center; gap: 4px; ' + type('caption') + ' font-variant-numeric: tabular-nums; color: ' + V('textMuted') + '; overflow: hidden;');
    cap.setAttribute('data-agnt-resp', 'equation');
    if (!a) {
      cap.appendChild(el('span', 'color: ' + V('textMuted') + ';', 'Measuring causes…'));
    } else if (a.reconciled && a.overflow === cur.overflow) {
      var first = true;
      a.causes.forEach(function(c) {
        if (!c.savesPx) { return; }
        if (!first) { cap.appendChild(document.createTextNode('+')); }
        first = false;
        var part = el('span', 'display: inline-flex; align-items: center; gap: 3px; cursor: default;');
        part.appendChild(numBadge(c.n, 'danger', 14));
        part.appendChild(document.createTextNode(String(c.savesPx)));
        hoverLink(part, c.n);
        cap.appendChild(part);
      });
      if (a.residualPx > 0) {
        if (!first) { cap.appendChild(document.createTextNode('+')); }
        cap.appendChild(el('span', '', a.residualPx + ' unexplained'));
      }
      cap.appendChild(el('span', 'color: ' + V('text') + '; font-weight: 600;', '= ' + a.overflow + 'px'));
    } else {
      var n = a.causes.length;
      cap.appendChild(el('span', '', (n ? plural(n, 'likely cause') : 'No rule found') + ' · ' + plural(a.flagged, 'element') + ' past the edge'));
    }
    col.appendChild(cap);
    return col;
  }

  // renderReceipt: the shared stepper for the last send, plus what only the
  // workbench can say — the comparison against the baseline it stored.
  function renderReceipt(bar) {
    var box = el('div', 'margin-left: auto; display: flex; align-items: center; gap: 10px; white-space: nowrap; min-width: 0;');
    box.setAttribute('data-agnt-resp', 'receipt');
    if (state.sendError) {
      box.appendChild(el('span', 'color: ' + V('dangerFg') + '; font-weight: 600;', state.sendError));
      box.appendChild(linkBtn('Retry', function() { sendRequest(); }, 'dangerFg'));
      bar.appendChild(box);
      return;
    }
    var s = state.lastSent;
    if (!s) { bar.appendChild(box); return; }
    if (state.stepper) { box.appendChild(state.stepper.el); }
    var a = state.analysis;
    var here = a && settled() && state.width === s.width;
    var note = '';
    var tone = 'textMuted';
    if (s.compare === 'route' && here) {
      note = 'Open the original page to compare';
      tone = 'warningFg';
    } else if (here && s.outcome !== 'fixed' && a.overflow < s.overflow) {
      note = s.overflow + ' → ' + a.overflow + 'px sideways scroll';
      tone = 'warningFg';
    } else if (here && s.outcome !== 'fixed' && a.overflow > s.overflow) {
      note = 'Worse: ' + s.overflow + ' → ' + a.overflow + 'px';
      tone = 'dangerFg';
    } else if (!here && s.outcome !== 'fixed') {
      note = 'Sent at ' + s.width + 'px';
    } else if (s.quiet && state.stepper && state.stepper.stage() === 'sent') {
      note = 'Not picked up yet · is your AI running?';
    }
    if (note) {
      var n = el('span', 'color: ' + V(tone) + '; font-weight: 600; font-variant-numeric: tabular-nums;', note);
      n.setAttribute('data-agnt-resp', 'compare-note');
      box.appendChild(n);
    }
    if (here && s.snapshot && s.compare !== 'route' && a.overflow < s.overflow && kit()) {
      var cmp = kit().button({ label: 'When sent', icon: 'eye', variant: 'ghost', size: 'sm', pressed: state.comparing,
        title: 'Show the page as it was when you sent it, at the same width and scroll', onClick: function() { toggleCompare(); } });
      cmp.setAttribute('data-agnt-resp', 'compare');
      box.appendChild(cmp);
    }
    bar.appendChild(box);
  }

  function announce() {
    var lr = state.liveRegion;
    var a = state.analysis;
    if (!lr || !a) { return; }
    var s = state.lastSent;
    var text = a.overflow > 0
      ? a.overflow + ' pixels of sideways scroll at ' + a.viewportWidth + ' pixels, ' + plural(a.causes.length, 'cause')
      : 'Fits horizontally at ' + a.viewportWidth + ' pixels';
    if (s && s.outcome === 'fixed' && s.width === a.width && a.overflow === 0) { text = 'Fixed at ' + s.width + ' pixels, was ' + s.overflow + ' pixels of sideways scroll'; }
    if (lr.textContent !== text) { lr.textContent = text; }
  }

  // ---------------------------------------------------------------------------
  // Compare: the page as sent, frozen, over the live frame at the same width
  // and scroll. A sandboxed srcdoc frame: no scripts run in it.
  // ---------------------------------------------------------------------------

  function toggleCompare(on) {
    var s = state.lastSent;
    var next = on === undefined ? !state.comparing : !!on;
    if (next && (!s || !s.snapshot)) { return false; }
    state.comparing = next;
    if (next) {
      var f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-same-origin');
      f.setAttribute('title', 'The page when sent');
      f.setAttribute('data-agnt-resp', 'compare-frame');
      f.srcdoc = s.snapshot.html;
      f.addEventListener('load', function() {
        try { f.contentWindow.scrollTo(s.snapshot.scrollX, s.snapshot.scrollY); } catch (e) { /* sandboxed */ }
      });
      getMountRoot().appendChild(f);
      state.compareEl = f;
      var tag = el('div', 'position: fixed; z-index: ' + (zAnnot() + 1) + '; padding: 2px 8px; border-radius: 6px; ' + type('control') +
        ' font-weight: 700; background: ' + V('warningFg') + '; color: ' + V('onTone') + '; pointer-events: none; font-variant-numeric: tabular-nums;',
        'When sent · ' + s.pageWidth + 'px page');
      tag.setAttribute('data-agnt-resp', 'compare-tag');
      getMountRoot().appendChild(tag);
      f._tag = tag;
      placeCompare();
    } else if (state.compareEl) {
      removeNode(state.compareEl._tag);
      removeNode(state.compareEl);
      state.compareEl = null;
    }
    renderOverlays();
    renderSpill();
    renderHeadline();
    return state.comparing;
  }

  function placeCompare() {
    var f = state.compareEl;
    var L = state.layout;
    if (!f || !L) { return; }
    f.style.cssText = 'position: fixed; left: ' + L.left + 'px; top: ' + L.top + 'px; width: ' + L.width + 'px; height: ' + L.height + 'px;' +
      ' border: 0; border-radius: 10px; background: #fff; transform-origin: 0 0; transform: ' + (L.scale < 1 ? 'scale(' + L.scale + ')' : 'none') + ';' +
      ' z-index: ' + Z_FRAME + '; pointer-events: none;';
    if (f._tag) { f._tag.style.left = (L.left + 8) + 'px'; f._tag.style.top = (L.top + 8) + 'px'; }
  }

  // ---------------------------------------------------------------------------
  // Overlays and callouts
  // ---------------------------------------------------------------------------

  var SEVERITY_KEY = { critical: 'danger', warning: 'warning', info: 'info' };

  function causeRect(doc, c) {
    var target = null;
    try { target = doc.querySelector(c.highlightSelector || c.selector); } catch (e) { target = null; }
    if (!target && c.highlightSelector) {
      try { target = doc.querySelector(c.selector); } catch (e) { target = null; }
    }
    if (!target) { return null; }
    var r = target.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) { return null; }
    return r;
  }

  function causeTone(c) { return c.kind === 'overflow' ? 'muted' : 'danger'; }

  // renderOverlays draws, in frame coordinates (the overlay layer shares the
  // frame's box and scale): causes — a numbered 1.5px outline per root cause
  // with a contrasting keyline and no fill; all — also a thin outline per
  // finding; off — nothing. Annotations wait for the settle, so a drag never
  // shows causes measured at another width.
  function renderOverlays() {
    if (!state.overlayLayer) { return; }
    state.overlayLayer.textContent = '';
    if (state.overlayMode !== 'off' && settled() && !state.comparing) {
      var doc = frameDoc();
      if (doc) {
        if (state.overlayMode === 'all') { drawAllFindings(doc); }
        drawCauses(doc);
      }
    }
    renderCallouts();
  }

  function drawAllFindings(doc) {
    for (var i = 0; i < state.shifts.length; i++) {
      var f = state.shifts[i];
      if (!f.selector) { continue; }
      var target;
      try { target = doc.querySelector(f.selector); } catch (e) { continue; }
      if (!target) { continue; }
      var r = target.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) { continue; }
      var box = el('div', 'position: absolute; box-sizing: border-box; left: ' + Math.max(0, r.left) + 'px; top: ' + Math.max(0, r.top) + 'px;' +
        ' width: ' + Math.max(0, r.width) + 'px; height: ' + Math.max(0, r.height) + 'px; border: 1px solid ' + V(SEVERITY_KEY[f.severity] || 'info') + '; opacity: .5;');
      box.setAttribute('data-finding', f.type + (f.isNew ? ' *' : ''));
      state.overlayLayer.appendChild(box);
    }
  }

  function drawCauses(doc) {
    var a = state.analysis;
    if (!a || a.overflow <= 0) { return; }
    var m = motion();
    a.causes.forEach(function(c) {
      var r = causeRect(doc, c);
      if (!r) { return; }
      var tried = !!state.tried[causeKey(c)];
      var color = tried ? V('success') : c.kind === 'overflow' ? V('textMuted') : V('dangerFg');
      var dim = state.focusCause && state.focusCause !== c.n;
      var box = el('div', 'position: absolute; box-sizing: border-box; left: ' + Math.max(0, r.left) + 'px; top: ' + Math.max(0, r.top) + 'px;' +
        ' width: ' + Math.max(0, r.width) + 'px; height: ' + Math.max(0, r.height) + 'px; border-radius: 4px;' +
        ' border: ' + (state.focusCause === c.n ? '2.5px' : '1.5px') + ' ' + (tried ? 'dashed' : 'solid') + ' ' + color + ';' +
        ' box-shadow: 0 0 0 1px ' + V('shieldOuter') + ', inset 0 0 0 1px ' + V('shieldOuter') + ';' +
        ' opacity: ' + (dim ? '.3' : '1') + ';');
      box.setAttribute('data-cause', String(c.n));
      if (state.enter && !m.reduce && box.animate) {
        try { box.animate([{ opacity: 0 }, { opacity: dim ? 0.3 : 1 }], { duration: m.dur.fast, easing: 'ease-out' }); } catch (e) { /* static */ }
      }
      state.overlayLayer.appendChild(box);
    });
  }

  // setFocusCause links a cause's card, outline, badge, leader, spill slice,
  // ghost and meter segment: the focused one strengthens, the others dim.
  // Styles change in place, so hovering never rebuilds the card under the
  // pointer.
  var FOCUS_ATTRS = ['data-cause', 'data-cause-badge', 'data-cause-ghost', 'data-cause-slice', 'data-cause-seg', 'data-cause-leader', 'data-cause-callout'];
  function setFocusCause(n) {
    n = n || 0;
    if (state.focusCause === n) { return; }
    state.focusCause = n;
    applyFocus();
  }

  function applyFocus() {
    var n = state.focusCause;
    [state.overlayLayer, state.gutterLayer, state.spillLayer, state.headline, state.tray].forEach(function(root) {
      if (!root) { return; }
      FOCUS_ATTRS.forEach(function(at) {
        var nodes = root.querySelectorAll('[' + at + ']');
        for (var i = 0; i < nodes.length; i++) {
          var node = nodes[i];
          var id = node.getAttribute(at);
          var on = !n || id === String(n);
          if (at === 'data-cause-callout') {
            node.style.boxShadow = n && id === String(n) ? '0 0 0 2px ' + V('dangerBorder') + ', ' + V('elev2') : '';
            continue;
          }
          node.style.opacity = on ? '' : '.3';
          if (at === 'data-cause') { node.style.borderWidth = n && id === String(n) ? '2.5px' : '1.5px'; }
        }
      });
    });
  }

  function hoverLink(node, n) {
    node.addEventListener('mouseenter', function() { setFocusCause(n); });
    node.addEventListener('mouseleave', function() { if (state.focusCause === n) { setFocusCause(0); } });
  }

  // revealCause scrolls the framed page so the cause is in view, then pulses
  // its outline twice.
  function revealCause(c) {
    var doc = frameDoc();
    if (!doc) { return; }
    var target = null;
    try { target = doc.querySelector(c.highlightSelector || c.selector); } catch (e) { target = null; }
    if (target && target.scrollIntoView) {
      try { target.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { target.scrollIntoView(); }
    }
    setTimeout(function() {
      renderOverlays();
      var box = state.overlayLayer && state.overlayLayer.querySelector('[data-cause="' + c.n + '"]');
      var m = motion();
      if (box && box.animate && !m.reduce) {
        try { box.animate([{ boxShadow: '0 0 0 1px ' + V('shieldOuter') }, { boxShadow: '0 0 0 6px ' + V('dangerBg') }, { boxShadow: '0 0 0 1px ' + V('shieldOuter') }], { duration: 240, iterations: 2 }); } catch (e) { /* static */ }
      }
    }, 60);
  }

  function copyFix(c, btn) {
    var css = '@media (max-width: ' + state.width + 'px) {\n  ' + c.selector + ' { ' + String(c.relax || '').replace(/\s*!important/g, '') + ' }\n}';
    var done = function(ok) {
      btn.title = ok ? 'Copied' : 'Copy failed — select the fix text instead';
      btn.style.color = V(ok ? 'successFg' : 'dangerFg');
      setTimeout(function() { btn.title = 'Copy CSS for this fix'; btn.style.color = ''; }, 1400);
    };
    try {
      var p = navigator.clipboard && navigator.clipboard.writeText(css);
      if (p && p.then) { p.then(function() { done(true); }, function() { done(false); }); } else { done(false); }
    } catch (e) { done(false); }
    return css;
  }

  // causeCard builds one cause: plain-language title and the px it saves on
  // line 1, the element and rule on line 2, the suggested fix inline on line
  // 3, and its actions (Preview fix, Copy CSS, Send only this) on line 4.
  function causeCard(c, opts) {
    var k = kit();
    var a = state.analysis;
    var tried = !!state.tried[causeKey(c)];
    // compact: one line (number, title, px) for a lower-ranked cause when the
    // full cards would not fit the gutter; it still reveals on click.
    if (opts.compact) { opts = { row: true, compact: true }; }
    var card = el('div', 'box-sizing: border-box; pointer-events: auto; padding: 10px 12px; border-radius: 10px; cursor: pointer;' +
      ' ' + (T() ? T().material('raised') : '') + ' ' + type('control') + ' color: ' + V('text') + ';' +
      (state.focusCause === c.n ? ' box-shadow: 0 0 0 2px ' + V('dangerBorder') + ', ' + V('elev2') + ';' : '') +
      (opts.compact ? ' display: flex; align-items: center; gap: 8px; padding: 4px 10px; height: ' + COMPACT_ROW_H + 'px;'
        : opts.row ? ' display: flex; align-items: center; gap: 12px; padding: 6px 10px; height: ' + TRAY_ROW_H + 'px;' : ''));
    if (opts.compact) { card.setAttribute('data-cause-compact', String(c.n)); }
    card.setAttribute('data-cause-callout', String(c.n));
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', 'Cause ' + c.n + ': ' + (c.title || c.label) + ' (' + c.selector + '). Press Enter to reveal it.');

    var l1 = el('div', 'display: flex; align-items: flex-start; gap: 8px;' + (opts.row ? ' flex: 0 1 auto; min-width: 0; align-items: center;' : ''));
    l1.appendChild(numBadge(c.n, causeTone(c), 18));
    var title = el('div', type('control') + ' font-weight: ' + (c.n === 1 ? '700' : '600') + '; color: ' + V('textStrong') + '; flex: 1 1 auto; min-width: 0;' +
      (opts.row ? ' white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' : ' white-space: normal;'), c.title || c.label);
    l1.appendChild(title);
    var px = '';
    if (a && a.reconciled && c.savesPx !== undefined) { px = '−' + c.savesPx + 'px'; }
    else if (c.kind !== 'overflow') { px = 'Likely cause'; }
    if (px) {
      var pxEl = el('span', 'flex: 0 0 auto; font-variant-numeric: tabular-nums; font-weight: 700; color: ' + V(c.savesPx ? 'dangerFg' : 'textMuted') + ';', px);
      pxEl.title = a && a.reconciled
        ? 'Page width saved by fixing this after the causes ranked above it. The slices add up to the ' + a.overflow + 'px headline.'
        : 'Constructed stylesheets were unavailable, so this cause was not isolated.';
      l1.appendChild(pxEl);
    }
    if (opts.compact) { l1.style.flex = '1 1 auto'; }
    card.appendChild(l1);
    // A compact row keeps its preview switch (unlabelled), so every cause can
    // still be tried on the page.
    if (opts.compact && c.relax) { card.appendChild(previewSwitch(tried, function() { togglePreview(c); }, true)); }

    if (!opts.compact) {
    var rule = c.name + (c.property ? ' · ' + c.property + ': ' + c.value : '');
    var l2 = el('div', 'font-family: ' + fontMono() + '; font-size: 12px; line-height: 16px; color: ' + V('textSecondary') + ';' +
      (opts.row ? ' flex: 0 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' : ' margin: 4px 0 0 26px; overflow-wrap: anywhere;'), rule);
    card.appendChild(l2);
    if (c.fix && !opts.row) {
      var l3 = el('div', 'font-family: ' + fontMono() + '; font-size: 12px; line-height: 16px; color: ' + V('successFg') + '; margin: 4px 0 0 26px; overflow-wrap: anywhere;', '→ ' + c.fix);
      l3.setAttribute('data-agnt-resp', 'fix');
      card.appendChild(l3);
    }
    var l4 = el('div', 'display: flex; align-items: center; gap: 2px;' + (opts.row ? ' margin-left: auto; flex: 0 0 auto;' : ' margin: 6px 0 0 20px;'));
    if (c.relax) { l4.appendChild(previewSwitch(tried, function() { togglePreview(c); })); }
    l4.appendChild(el('span', 'flex: 1 1 auto;'));
    if (k && c.relax) {
      var copy = k.button({ icon: 'copy', iconOnly: true, label: 'Copy CSS for this fix', variant: 'ghost', size: 'sm' });
      copy.addEventListener('click', function(e) { e.stopPropagation(); copyFix(c, copy); });
      l4.appendChild(copy);
    }
    if (k) {
      var only = k.button({ icon: 'send', iconOnly: true, label: 'Send only this cause to your AI', variant: 'ghost', size: 'sm' });
      only.addEventListener('click', function(e) { e.stopPropagation(); sendRequest(c); });
      l4.appendChild(only);
    }
    card.appendChild(l4);
    }
    card.addEventListener('click', function() { revealCause(c); });
    card.addEventListener('keydown', function(e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); revealCause(c); } });
    hoverLink(card, c.n);
    card.addEventListener('focus', function() { setFocusCause(c.n); });
    card.addEventListener('blur', function() { if (state.focusCause === c.n) { setFocusCause(0); } });
    return card;
  }

  // renderCallouts routes cause cards to the LEFT gutter (the right gutter
  // belongs to the spill — the page's real extent), stacked without overlap
  // at the height of their outline, joined by orthogonal 1px leaders that
  // stay in the gutter and end at the frame edge with a tick. Badges sit on
  // the outline's top-left corner. With no room for 240px cards, the causes
  // dock in a tray along the bottom of the stage instead.
  function renderCallouts() {
    var g = state.gutterLayer;
    if (!g) { return; }
    g.textContent = '';
    var tray = state.tray;
    if (tray) { tray.textContent = ''; tray.style.display = 'none'; }
    var a = state.analysis;
    var L = state.layout;
    if (state.overlayMode === 'off' || !settled() || state.comparing || !a || a.overflow <= 0 || !a.causes.length || !L) { return; }
    var doc = frameDoc();
    if (!doc) { return; }
    var frameX = L.left - L.hostLeft;
    var frameTop = L.top - L.hostTop;

    var rects = {};
    a.causes.forEach(function(c) { rects[c.n] = causeRect(doc, c); });

    // Corner badges, nudged down when two would collide.
    var placed = [];
    a.causes.forEach(function(c) {
      var r = rects[c.n];
      if (!r || r.bottom < 0 || r.top > L.height) { return; }
      var bx = frameX + Math.max(0, Math.min(L.width, r.left)) * L.scale;
      var by = frameTop + Math.max(0, r.top) * L.scale;
      for (var i = 0; i < placed.length; i++) {
        if (Math.abs(placed[i].x - bx) < 20 && Math.abs(placed[i].y - by) < 20) { by = placed[i].y + 22; }
      }
      placed.push({ x: bx, y: by });
      var b = numBadge(c.n, state.tried[causeKey(c)] ? 'success' : causeTone(c), 20);
      b.style.cssText += '; position: absolute; left: ' + (bx - 10) + 'px; top: ' + (by - 10) + 'px;' + (state.focusCause && state.focusCause !== c.n ? ' opacity: .35;' : '');
      b.setAttribute('data-cause-badge', String(c.n));
      g.appendChild(b);
    });

    if (L.tray) {
      tray.style.display = 'flex';
      a.causes.slice(0, 3).forEach(function(c) { tray.appendChild(causeCard(c, { row: true })); });
      if (a.causes.length > 3) {
        tray.appendChild(el('div', type('caption') + ' color: ' + V('textMuted') + '; padding-left: 4px;', '+' + (a.causes.length - 3) + ' more in the report sent to your AI'));
      }
      return;
    }

    var room = frameX;
    var cardW = Math.min(300, room - 48);
    var items = [];
    a.causes.forEach(function(c) {
      var r = rects[c.n];
      var ty;
      var tx = frameX;
      var off = '';
      if (r) {
        var top = Math.max(0, r.top);
        if (r.top > L.height - 10) { off = 'below'; top = L.height - 10; }
        if (r.bottom < 10) { off = 'above'; top = 4; }
        ty = frameTop + (top + Math.min(14, Math.max(4, r.height / 2))) * L.scale;
        tx = frameX + Math.max(0, Math.min(L.width, r.left)) * L.scale;
      } else {
        off = 'missing';
        ty = frameTop + 20;
      }
      items.push({ c: c, r: r, ty: ty, tx: tx, off: off });
    });
    items.sort(function(x, y) { return x.ty - y.ty; });

    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(L.hostW));
    svg.setAttribute('height', String(L.hostH));
    svg.style.cssText = 'position: absolute; left: 0; top: 0; overflow: visible;';
    g.insertBefore(svg, g.firstChild);

    var cardLeft = frameX - 28 - cardW;
    var nextTop = frameTop;
    var m = motion();
    var makeCard = function(it, compact) {
      var card = causeCard(it.c, compact ? { compact: true } : { row: false });
      card.style.position = 'absolute';
      card.style.width = cardW + 'px';
      card.style.left = cardLeft + 'px';
      if (!compact && (it.off === 'below' || it.off === 'above')) {
        card.appendChild(el('div', type('caption') + ' color: ' + V('textMuted') + '; margin: 4px 0 0 26px;', it.off === 'below' ? 'Below the fold · click to reveal' : 'Above · click to reveal'));
      }
      g.appendChild(card);
      return { it: it, card: card, h: card.offsetHeight || (compact ? COMPACT_ROW_H : 112), compact: compact };
    };
    var built = items.map(function(it) { return makeCard(it, false); });
    // Never stack cards over each other: while the full stack is taller than
    // the stage, the lowest-ranked full card becomes a one-line row.
    var stackH = function() { return built.reduce(function(n, b) { return n + b.h + 10; }, -10); };
    var avail = L.hostH - 8 - frameTop;
    while (stackH() > avail) {
      var worst = -1;
      built.forEach(function(b, i) { if (!b.compact && (worst < 0 || b.it.c.n > built[worst].it.c.n)) { worst = i; } });
      if (worst < 0 || built.filter(function(b) { return !b.compact; }).length <= 1) { break; }
      g.removeChild(built[worst].card);
      built[worst] = makeCard(built[worst].it, true);
    }
    built.forEach(function(b) {
      b.top = Math.max(nextTop, b.it.ty - (b.compact ? b.h / 2 : 20));
      nextTop = b.top + b.h + 10;
    });
    // Keep the stack on the stage: shift it up if it runs off the bottom.
    var overflowBy = built.length ? built[built.length - 1].top + built[built.length - 1].h - (L.hostH - 8) : 0;
    built.forEach(function(b, i) {
      var top = overflowBy > 0 ? Math.max(frameTop, b.top - overflowBy) : b.top;
      b.card.style.top = top + 'px';
      if (state.enter && !m.reduce && b.card.animate) {
        try { b.card.animate([{ opacity: 0, transform: 'translateX(8px)' }, { opacity: 1, transform: 'none' }], { duration: 160, delay: i * 40, easing: T() ? T().ease.emphasized : 'ease-out', fill: 'backwards' }); } catch (e) { /* static */ }
      }
      var it = b.it;
      var color = mix(V(it.c.kind === 'overflow' ? 'textMuted' : 'dangerFg'), 70);
      var dim = state.focusCause && state.focusCause !== it.c.n;
      var y1 = top + (b.compact ? b.h / 2 : 19);
      var x1 = cardLeft + cardW;
      var xe = frameX - 12;
      var d = 'M' + x1 + ' ' + y1 + ' H' + xe + ' V' + it.ty + ' H' + frameX + ' M' + frameX + ' ' + (it.ty - 3) + ' V' + (it.ty + 3);
      addPath(svg, d, color, 1, dim).setAttribute('data-cause-leader', String(it.c.n));
      // Inside the frame: a faint extension to the outline, never across
      // another cause's box.
      if (it.r && it.tx > frameX + 2 && !crossesOther(it, items, frameX)) {
        addPath(svg, 'M' + frameX + ' ' + it.ty + ' H' + it.tx, mix(V('dangerFg'), 45), 1, dim).setAttribute('data-cause-leader', String(it.c.n));
      }
    });
  }

  function addPath(svg, d, color, w, dim) {
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.style.stroke = color;
    p.style.strokeWidth = String(w);
    if (dim) { p.style.opacity = '.3'; }
    svg.appendChild(p);
    return p;
  }

  function crossesOther(it, items, frameX) {
    var L = state.layout;
    for (var i = 0; i < items.length; i++) {
      var o = items[i];
      if (o === it || !o.r) { continue; }
      var left = frameX + Math.max(0, o.r.left) * L.scale;
      var right = frameX + Math.min(L.width, o.r.right) * L.scale;
      var top = (L.top - L.hostTop) + o.r.top * L.scale;
      var bottom = (L.top - L.hostTop) + o.r.bottom * L.scale;
      if (it.ty > top && it.ty < bottom && left < it.tx - 2 && right > frameX + 2) { return true; }
    }
    return false;
  }

  function onContentScroll() {
    if (state.scrollRaf) { return; }
    state.scrollRaf = requestAnimationFrame(function() {
      state.scrollRaf = 0;
      renderOverlays();
      renderSpill();
    });
  }

  function bindScrollTracking() {
    var w;
    try { w = state.iframe && state.iframe.contentWindow; } catch (e) { return; }
    if (!w || w === state.scrollWin) { return; }
    unbindScrollTracking();
    try {
      w.addEventListener('scroll', onContentScroll, true);
      state.scrollWin = w;
      state.scrollHandler = onContentScroll;
    } catch (e) { /* cross-origin / window gone */ }
  }

  function unbindScrollTracking() {
    if (state.scrollWin && state.scrollHandler) {
      try { state.scrollWin.removeEventListener('scroll', state.scrollHandler, true); } catch (e) { /* gone */ }
    }
    state.scrollWin = null;
    state.scrollHandler = null;
    if (state.scrollRaf) { cancelAnimationFrame(state.scrollRaf); state.scrollRaf = 0; }
  }

  function syncOverlayToggleBtn() {
    var b = state.modeBtns || {};
    for (var k in b) { if (b[k]) { b[k].setAttribute('aria-pressed', k === state.overlayMode ? 'true' : 'false'); } }
  }

  function setOverlayMode(mode) {
    if (mode !== 'causes' && mode !== 'all' && mode !== 'off') { mode = 'causes'; }
    state.overlayMode = mode;
    if (mode !== 'off') { state.lastVisibleMode = mode; }
    syncOverlayToggleBtn();
    layoutStage(); // the tray may come or go
    renderOverlays();
    renderHeadline();
    return state.overlayMode;
  }

  function toggleOverlays(show) {
    var visible = state.overlayMode !== 'off';
    var next = (show === undefined) ? !visible : !!show;
    setOverlayMode(next ? (state.lastVisibleMode || 'causes') : 'off');
    return next;
  }

  function renderAll() {
    layoutStage();
    renderOverlays();
    renderHeadline();
  }

  // ---------------------------------------------------------------------------
  // Sweep: measure the live page at every preset and breakpoint (both sides
  // of each breakpoint), paint the ruler's health ribbon, and list one row
  // per width. Cancellable; completed rows are kept.
  // ---------------------------------------------------------------------------

  function sweepWidths() {
    var set = {};
    PRESETS.forEach(function(p) { set[p.width] = true; });
    (state.breakpoints || []).forEach(function(bp) {
      [bp, bp + 1].forEach(function(w) { if (w >= MIN_WIDTH && w <= MAX_WIDTH) { set[w] = true; } });
    });
    return Object.keys(set).map(Number).sort(function(a, b) { return a - b; });
  }

  function runAutoSweep() {
    if (state.sweep) { return state.sweep.promise; }
    if (!frameWin()) { renderSweepError('The framed page is not readable'); return Promise.resolve(null); }
    // Read the page's breakpoints now: a stylesheet can change without a
    // reload (hot reload), and the sweep must test both sides of the new ones.
    var rns = window.__devtool_responsive;
    if (rns && typeof rns.parseBreakpoints === 'function') {
      try { state.breakpoints = rns.parseBreakpoints(frameWin()); } catch (e) { /* keep the last parsed set */ }
    }
    var widths = sweepWidths();
    var back = state.width;
    var sw = { rows: [], cancelled: false, total: widths.length };
    state.sweep = sw;
    if (state.sweepBtn) { state.sweepBtn.disabled = true; }
    renderSweepResults();
    sw.promise = new Promise(function(resolve) {
      var i = 0;
      function step() {
        if (sw.cancelled || i >= widths.length || !state.open) { finish(); return; }
        applyWidth(widths[i]);
        setTimeout(function() {
          if (!state.open) { finish(); return; }
          captureShifts();
          var a = state.analysis;
          sw.rows.push({ width: widths[i], overflow: a ? a.overflow : null, causes: a ? a.causes.length : 0, top: a && a.causes[0] ? a.causes[0].title : '' });
          i++;
          renderSweepResults();
          step();
        }, 60);
      }
      function finish() {
        state.sweep = null;
        if (state.sweepBtn) { state.sweepBtn.disabled = false; }
        if (state.open) { applyWidth(back); renderSweepResults(sw); emitState(); }
        resolve(sw.rows);
      }
      step();
    });
    return sw.promise;
  }

  function renderSweepError(msg) {
    if (!state.resultsPane) { return; }
    state.resultsPane.textContent = msg;
    state.resultsPane.style.color = V('dangerFg');
    state.resultsPane.style.display = 'block';
    layoutStage();
  }

  function renderSweepResults(done) {
    var pane = state.resultsPane;
    var sw = state.sweep || done;
    if (!pane || !sw) { return; }
    var wasHidden = pane.style.display === 'none';
    pane.textContent = '';
    pane.style.color = V('text');
    pane.style.display = 'block';
    var head = el('div', 'display: flex; align-items: center; gap: 10px; margin-bottom: 4px;');
    var breaking = sw.rows.filter(function(r) { return r.overflow > 0; }).length;
    head.appendChild(el('span', type('bodyStrong'), state.sweep
      ? 'Checking ' + (sw.rows.length + 1 > sw.total ? sw.total : sw.rows.length + 1) + ' of ' + sw.total + '…'
      : (breaking ? plural(breaking, 'width') + ' of ' + sw.rows.length + ' break' : 'All ' + sw.rows.length + ' widths fit') + (sw.cancelled ? ' · cancelled' : '')));
    if (state.sweep) { head.appendChild(linkBtn('Cancel', function() { sw.cancelled = true; })); }
    else { head.appendChild(linkBtn('Close', function() { pane.style.display = 'none'; layoutStage(); })); }
    pane.appendChild(head);
    var list = el('div', 'display: flex; flex-wrap: wrap; gap: 6px;');
    sw.rows.forEach(function(r) {
      var bad = r.overflow > 0;
      var row = el('button', 'all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 8px;' +
        ' background: ' + V(bad ? 'dangerBg' : 'successBg') + '; box-shadow: inset 0 0 0 1px ' + V(bad ? 'dangerBorder' : 'successBorder') + ';' +
        ' ' + type('control') + ' font-variant-numeric: tabular-nums; color: ' + V('text') + ';');
      row.type = 'button';
      row.setAttribute('data-agnt-resp', 'sweep-row');
      row.appendChild(el('span', 'font-weight: 700;', r.width + 'px'));
      row.appendChild(el('span', 'color: ' + V(bad ? 'dangerFg' : 'successFg') + ';', bad ? '+' + r.overflow + 'px · ' + plural(r.causes, 'cause') : 'fits'));
      row.title = bad && r.top ? 'Top cause: ' + r.top : '';
      row.addEventListener('click', function() { applyWidth(r.width); });
      list.appendChild(row);
    });
    pane.appendChild(list);
    if (wasHidden) { layoutStage(); }
  }

  // ---------------------------------------------------------------------------
  // Width
  // ---------------------------------------------------------------------------

  function scheduleCapture() {
    if (!state.open) { return; }
    if (state.shiftTimer) { clearTimeout(state.shiftTimer); }
    state.shiftTimer = setTimeout(captureShifts, SHIFT_DEBOUNCE);
  }

  function syncControls() {
    var w = String(state.width);
    if (state.widthLabel) { state.widthLabel.textContent = w + 'px'; }
    if (state.numInput && state.numInput.value !== w && document.activeElement !== state.numInput && !isFocused(state.numInput)) {
      state.numInput.value = w;
    }
    for (var i = 0; i < state.presetBtns.length; i++) {
      var b = state.presetBtns[i];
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
    var next = clampWidth(w);
    var changed = next !== state.width;
    state.width = next;
    if (changed) {
      state.measuring = true;
      state.spillAnimUntil = 0;
      if (state.comparing) { toggleCompare(false); }
    }
    if (state.open) {
      layoutStage();
      liveMeasure();
      renderSpill();
      renderRuler();
      if (changed) { renderOverlays(); }
      renderHeadline();
    }
    syncControls();
    scheduleCapture();
    return state.width;
  }

  // recheck returns to the width last sent to the agent and measures again,
  // now — the headline then compares against the stored baseline.
  function recheck() {
    if (!state.lastSent) { return { error: 'Nothing has been sent to the agent yet' }; }
    // A fix that landed without a reload (a hot-reloaded stylesheet) is a
    // change of the page at the same width: the spill retracts, not snaps.
    if (state.width === state.lastSent.width) { state.spillAnimUntil = Date.now() + 500; }
    applyWidth(state.lastSent.width);
    captureShifts();
    return getState();
  }

  function onKey(e) {
    if (!state.open) { return; }
    if (e.key === 'Escape' && state.dragging) {
      cancelDrag();
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) { return; }
    var t = e.composedPath ? e.composedPath()[0] : e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) { return; }
    var inToolbar = state.shell && t && state.shell.el.contains && state.shell.el.contains(t);
    var onHandle = t === state.handleEl || t === state.handleLeftEl;
    var step = e.shiftKey ? 10 : 1;
    if (!inToolbar && !onHandle && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      applyWidth(state.width + (e.key === 'ArrowRight' ? step : -step));
      e.preventDefault();
    } else if (e.key === '[' || e.key === ']') {
      stepDetent(e.key === ']' ? 1 : -1);
      e.preventDefault();
    } else if ((e.key === 'r' || e.key === 'R') && state.lastSent) {
      recheck();
      e.preventDefault();
    } else if (e.key === 'o' || e.key === 'O') {
      setOverlayMode({ causes: 'all', all: 'off', off: 'causes' }[state.overlayMode]);
      e.preventDefault();
    }
  }

  function open() {
    if (state.open) { return getState(); }
    if (!kit() || !T()) {
      console.error('[Responsive] the agnt UI kit is not loaded; responsive mode cannot open');
      return { open: false, error: 'agnt UI kit not loaded' };
    }
    var keep = { width: state.width, lastSent: state.lastSent, stepper: state.stepper, overlayMode: state.overlayMode, lastVisibleMode: state.lastVisibleMode, health: state.health };
    state = freshState();
    state.width = keep.width;
    state.lastSent = keep.lastSent;
    state.stepper = keep.stepper;
    state.overlayMode = keep.overlayMode;
    state.lastVisibleMode = keep.lastVisibleMode;
    state.health = keep.health;
    var cf = getContentFrame();
    // Inspect runs inside the shell's content frame. Its queue must stay
    // in this window while a separate document receives the preview port.
    if (cf && cf.contentWindow === window) cf = null;
    state.adopted = !!cf;
    state.open = true;
    state.panel = buildPanel();
    var root = getMountRoot();
    root.appendChild(state.panel);
    if (!cf) {
      // Fallback (opened outside a chrome shell): self-host a preview iframe,
      // laid out by the same stage code. Carry the content-frame marker so the
      // proxy serves the page UNWRAPPED (no shell-in-shell).
      var iframe = document.createElement('iframe');
      iframe.id = FRAME_ID;
      iframe.src = responsiveContentSrc();
      root.appendChild(iframe);
      cf = iframe;
      state.ownFrame = true;
    }
    state.contentFrame = cf;
    // The frame is never reparented, so no reload occurs; its inline style is
    // restored on close.
    state.savedFrameCss = cf.getAttribute('style') || '';
    state.iframe = cf;
    mountStageLayers();
    syncOverlayToggleBtn();
    layoutStage();
    liveMeasure();
    syncControls();
    renderAll();
    state.loadHandler = function() {
      // A new document: the fix preview lived on the old one.
      state.tried = {};
      state.preview = null;
      state.previewSheet = null;
      state.previewDoc = null;
      state.spillAnimUntil = Date.now() + 500;
      liveMeasure();
      renderSpill();
      renderHeadline();
      scheduleCapture();
      if (state.inspectHook) {
        if (state.inspectHook.pendingPort) {
          var pp = state.inspectHook.pendingPort;
          state.inspectHook.pendingPort = null;
          postPortToFrame(state.iframe, pp.port, pp.message, pp.origin);
        } else if (typeof state.inspectHook.onLoad === 'function') {
          try { state.inspectHook.onLoad(frameWin(), state.iframe); } catch (e) { /* ignore */ }
        }
      }
    };
    cf.addEventListener('load', state.loadHandler);
    window.addEventListener('resize', layoutStage, true);
    state.keyHandler = onKey;
    window.addEventListener('keydown', onKey, true);
    try { state.themeOff = T().onThemeChange(repaintScheme); } catch (e) { state.themeOff = null; }
    // Focus rests on the stage (no ring), so the workbench keys work at once
    // and no toolbar button looks selected; Tab enters the toolbar.
    if (state.host) {
      state.host.tabIndex = -1;
      state.host.style.outline = 'none';
      try { state.host.focus({ preventScroll: true }); } catch (e) { /* not focusable here */ }
    }
    scheduleCapture();
    emitState();
    return getState();
  }

  function removeNode(n) { if (n && n.parentNode) { n.parentNode.removeChild(n); } }

  // close() is the API; the shell's Escape and Close button arrive in
  // teardown() through onClose, so every path tears down once.
  function close() {
    if (state.shell && state.shell.isOpen()) {
      state.shell.close('api');
    } else {
      teardown();
    }
    return getState();
  }

  function teardown() {
    if (!state.open && !state.panel) { return; }
    var inspectCloseCb = state.inspectHook && typeof state.inspectHook.onClose === 'function' ? state.inspectHook.onClose : null;
    state.inspectHook = null;
    onDragEnd();
    unbindScrollTracking();
    clearPreview();
    toggleCompare(false);
    if (state.sweep) { state.sweep.cancelled = true; }
    if (state.shiftTimer) { clearTimeout(state.shiftTimer); state.shiftTimer = null; }
    if (state.contentFrame) {
      if (state.loadHandler) {
        try { state.contentFrame.removeEventListener('load', state.loadHandler); } catch (e) { /* gone */ }
      }
      if (state.ownFrame) {
        removeNode(state.contentFrame);
      } else {
        state.contentFrame.setAttribute('style', state.savedFrameCss || '');
      }
    }
    window.removeEventListener('resize', layoutStage, true);
    if (state.keyHandler) { window.removeEventListener('keydown', state.keyHandler, true); }
    if (state.themeOff) { try { state.themeOff(); } catch (e) { /* gone */ } }
    [state.overlayLayer, state.gutterLayer, state.spillLayer, state.ringEl, state.handleEl, state.handleLeftEl, state.bubbleEl, state.probe]
      .forEach(removeNode);
    if (state.panel && state.panel.parentNode) { state.panel.parentNode.removeChild(state.panel); }
    state.open = false;
    var keep = { width: state.width, lastSent: state.lastSent, stepper: state.stepper, overlayMode: state.overlayMode, lastVisibleMode: state.lastVisibleMode, health: state.health };
    if (state.pickupTimer) { clearTimeout(state.pickupTimer); }
    state = freshState();
    state.width = keep.width;
    state.lastSent = keep.lastSent;
    state.stepper = keep.stepper;
    state.overlayMode = keep.overlayMode;
    state.lastVisibleMode = keep.lastVisibleMode;
    state.health = keep.health;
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
    if (!state.open || !state.iframe || !port) { return false; }
    var targetOrigin = origin || window.location.origin;
    if (isFrameDocumentReady(state.iframe)) {
      return postPortToFrame(state.iframe, port, message, targetOrigin);
    }
    if (!state.inspectHook) { state.inspectHook = { onLoad: null, onClose: null, pendingPort: null }; }
    state.inspectHook.pendingPort = { port: port, message: message, origin: targetOrigin };
    return true;
  }

  // openAtWidth opens responsive mode at a chosen width and hands the frame a
  // MessagePort restricted to the proxy origin (Inspect "Show at this width").
  function openAtWidth(width, opts) {
    opts = opts || {};
    var targetW = clampWidth(width);
    if (!state.open) {
      state.width = targetW;
      var opened = open();
      if (!state.open) { return opened; }
    } else {
      applyWidth(targetW);
    }
    state.inspectHook = {
      onLoad: typeof opts.onLoad === 'function' ? opts.onLoad : null,
      onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
      pendingPort: null
    };
    if (opts.port) {
      handPort(opts.port, opts.message, opts.origin || window.location.origin);
    }
    return { open: state.open, width: state.width, iframe: state.iframe };
  }

  function toggle() {
    return state.open ? close() : open();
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
    for (var i = 0; i < state.shifts.length; i++) {
      selectors.push({ id: state.shifts[i].id, selector: state.shifts[i].selector });
    }
    var a = state.analysis;
    var L = state.layout;
    return {
      open: state.open,
      width: state.width,
      measuredWidth: state.measuredWidth,
      measuring: state.measuring,
      live: state.live ? { width: state.live.width, pageWidth: state.live.pageWidth, viewportWidth: state.live.viewportWidth, overflow: state.live.overflow } : null,
      overlaysVisible: state.overlayMode !== 'off',
      overlayMode: state.overlayMode,
      headline: a ? a.headline : '',
      analysisWidth: a ? a.width : 0,
      pageWidth: a ? a.pageWidth : 0,
      viewportWidth: a ? a.viewportWidth : 0,
      overflow: a ? a.overflow : 0,
      causes: a ? a.causes : [],
      causesMeasured: a ? !!a.measured : false,
      reconciled: a ? !!a.reconciled : false,
      residualPx: a && a.reconciled ? a.residualPx : undefined,
      tried: triedList().map(function(t) { return t.n; }),
      preview: state.preview ? { pageWidth: state.preview.pageWidth, overflow: state.preview.overflow } : null,
      breakpoints: state.breakpoints.slice(),
      lastSent: publicLastSent(),
      receipt: state.stepper ? state.stepper.stage() : '',
      comparing: state.comparing,
      frame: L ? { scale: L.scale, zoom: L.zoom, left: L.left, top: L.top, height: L.height, tray: !!L.tray } : null,
      error: state.analysisError || undefined,
      shifts: state.shifts,
      selectors: selectors
    };
  }

  // Augment the existing responsive global without clobbering the audit API.
  var ns = window.__devtool_responsive = window.__devtool_responsive || {};
  ns.open = open;
  ns.close = close;
  ns.toggle = toggle;
  ns.setWidth = setWidth;
  ns.getState = getState;
  ns.captureShifts = captureShifts;
  ns.toggleOverlays = toggleOverlays;
  ns.setOverlayMode = setOverlayMode;
  ns.recheck = recheck;
  ns.send = sendRequest;
  ns.previewFix = function(n, on) {
    var a = state.analysis;
    var c = a && a.causes.filter(function(x) { return x.n === n; })[0];
    if (!c) { return { error: 'No cause #' + n + ' at this width' }; }
    if (on === undefined || !!state.tried[causeKey(c)] !== !!on) { togglePreview(c); }
    return getState();
  };
  ns.resetPreview = function() { clearPreview(); captureShifts(); return getState(); };
  ns.compare = function(on) { return toggleCompare(on); };
  ns.sweep = runAutoSweep;
  ns.openAtWidth = openAtWidth;
  ns.handPort = handPort;
  ns.getFrameWindow = frameWin;
  ns._geometry = { computeStageLayout: computeStageLayout, dragWidthFor: dragWidthFor, snapWidth: snapWidth, spillGeometry: spillGeometry };
})();
