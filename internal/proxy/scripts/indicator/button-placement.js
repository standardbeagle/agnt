// Where the indicator button sits: off the page's content, or where it was dragged.
window.__devtool_part('indicator/button-placement', [
  'indicator/shared', 'indicator/output-preview', 'indicator/receipt-pill', 'indicator/panel',
  'indicator/prefs'
], function(
  shared, outputPreview, receiptPill, panel, prefs
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var IND_MOTION = I.IND_MOTION;
  var core = I.core;
  var state = I.state;
  var targetWindow = I.targetWindow;
  var panelLayout = I.panelLayout;

  // ---------------------------------------------------------------------
  // Edge-aware bug placement
  //
  // The bug floats over the app, so it must not sit on the app's content.
  // From its home position (where the developer last put it) it slides along
  // its edge — then along the bottom/top edge — to the nearest spot where it
  // covers no text, control or media in the page, nor the sketch compare bar.
  // It re-checks after load, a drag, a resize, a scroll settling, the compare
  // bar opening or closing, and a content-frame navigation, and
  // goes back home when home is clear again. Auto moves are never saved; the
  // home position is.
  // ---------------------------------------------------------------------
  var BUG_PX = 40;
  var PLACE_STEP = 16;
  var PLACE_MARGIN = 12;
  var CONTENT_SELECTOR = 'a,button,input,select,textarea,label,summary,img,svg,video,canvas,iframe,' +
    '[role="button"],[role="link"],[role="tab"],[role="menuitem"],[onclick],[contenteditable="true"]';
  var placeTimer = 0;
  var placeBound = null; // { win, doc, frame, onScroll } for the page being watched
  var placeFrame = 0; // interval watching for a new page window

  // True when page content is under the bug's rect r, in page viewport
  // coordinates.
  function bugCoversContent(doc, r) {
    // Sampled out to the bug's edges, so text that only its rim touches counts.
    var w = r.right - r.left, h = r.bottom - r.top;
    var at = [0.5, 0.2, 0.8, 0.02, 0.98]; // the middle first: the likeliest hit
    var pts = [];
    for (var ay = 0; ay < at.length; ay++) {
      for (var ax = 0; ax < at.length; ax++) pts.push([r.left + w * at[ax], r.top + h * at[ay]]);
    }
    var seen = [];
    for (var i = 0; i < pts.length; i++) {
      var el = null;
      try { el = doc.elementFromPoint(pts[i][0], pts[i][1]); } catch (e) { el = null; }
      if (!el || el === doc.documentElement || el === doc.body || seen.indexOf(el) >= 0) continue;
      seen.push(el);
      if (el.id && String(el.id).indexOf('__devtool') === 0) continue;
      if (el.closest && el.closest(CONTENT_SELECTOR)) return true;
      if (textUnder(doc, el, r)) return true;
    }
    return false;
  }

  // True when one of el's own text nodes paints inside rect r.
  function textUnder(doc, el, r) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 3 || !n.nodeValue || !n.nodeValue.trim()) continue;
      var rects = [];
      try {
        var range = doc.createRange();
        range.selectNodeContents(n);
        rects = range.getClientRects ? range.getClientRects() : [];
      } catch (e) { rects = []; }
      if (!rects || !rects.length) return true; // cannot measure: assume it is there
      for (var i = 0; i < rects.length; i++) {
        var t = rects[i];
        if (t.right > r.left && t.left < r.right && t.bottom > r.top && t.top < r.bottom) return true;
      }
    }
    return false;
  }

  // placeBug moves the bug to the clear spot nearest its home. Skipped while
  // the panel is open (it is the popover's anchor) or the bug is dragged.
  function placeBug() {
    placeTimer = 0;
    if (!state.bug || !state.isVisible || state.isExpanded || state.isDragging) return;
    var pageWin = targetWindow();
    var doc = pageWin && pageWin.document;
    if (!doc || typeof doc.elementFromPoint !== 'function') return;
    var v = panelLayout.viewport();
    var toPage = receiptPill.shellToPage(pageWin, v);
    var home = shared.hostHome || shared.bugHome || state.position;
    var maxX = Math.max(0, v.w - BUG_PX);
    var maxY = Math.max(0, v.h - BUG_PX);
    // What the host covers left of its minX is not page, so it samples as clear.
    var minX = Math.max(PLACE_MARGIN, (shared.hostHome && shared.hostHome.minX) || 0);
    var clear = function(x, y) {
      var spot = { left: x, top: v.h - y - BUG_PX, right: x + BUG_PX, bottom: v.h - y };
      if (receiptPill.rectMeetsChaosBar(spot, v)) return false;
      var r = toPage(spot);
      return !receiptPill.rectMeetsCompareBar(r) && !bugCoversContent(doc, r);
    };
    var best = null;
    var prevPE = state.container.style.pointerEvents;
    state.container.style.pointerEvents = 'none';
    try {
      if (clear(home.x, home.y)) {
        best = { x: home.x, y: home.y };
      } else {
        // Along the vertical edge first (keep x), nearest first.
        for (var d = PLACE_STEP; d <= v.h && !best; d += PLACE_STEP) {
          var up = home.y + d, down = home.y - d;
          if (up <= maxY - PLACE_MARGIN && clear(home.x, up)) best = { x: home.x, y: up };
          else if (down >= PLACE_MARGIN && clear(home.x, down)) best = { x: home.x, y: down };
        }
        // Then along the horizontal edge (keep y).
        for (var dx = PLACE_STEP; dx <= v.w && !best; dx += PLACE_STEP) {
          var right = home.x + dx, left = home.x - dx;
          if (right <= maxX - PLACE_MARGIN && clear(right, home.y)) best = { x: right, y: home.y };
          else if (left >= minX && clear(left, home.y)) best = { x: left, y: home.y };
        }
      }
    } finally {
      state.container.style.pointerEvents = prevPE;
    }
    if (!best) best = { x: home.x, y: home.y }; // nothing is clear: stay home
    if (best.x !== state.position.x || best.y !== state.position.y) moveBugTo(best.x, best.y);
    receiptPill.refreshReceiptPill();
  }

  function moveBugTo(x, y) {
    var bug = state.bug;
    state.position = { x: x, y: y };
    if (!IND_MOTION.reduce) {
      bug.style.transition = 'transform 0.2s ease, box-shadow 0.2s ease, left 0.35s cubic-bezier(0.16,1,0.3,1), bottom 0.35s cubic-bezier(0.16,1,0.3,1)';
      setTimeout(function() {
        if (state.bug === bug) bug.style.transition = IND_MOTION.transition('transform 0.2s ease, box-shadow 0.2s ease');
        outputPreview.positionSparkline();
      }, 400);
    }
    bug.style.left = x + 'px';
    bug.style.bottom = y + 'px';
    var h = shared.hostHome || shared.bugHome;
    bug.setAttribute('data-placed', (h && (x !== h.x || y !== h.y)) ? 'moved' : 'home');
    outputPreview.positionSparkline();
  }

  function scheduleBugPlacement(ms) {
    if (placeTimer) clearTimeout(placeTimer);
    placeTimer = setTimeout(placeBug, typeof ms === 'number' ? ms : 250);
  }

  // Watches the page window's scroll and its sketch compare bar (rebound when
  // the content frame navigates) and the viewport size.
  function bindPagePlacement() {
    var win = targetWindow();
    var doc;
    try { doc = win.document; } catch (e) { return; } // the frame is navigating
    // A frame's window object stays the same through a navigation while its
    // listeners go with the old page, so the document says which page this is.
    if (placeBound && placeBound.doc === doc) return;
    unbindPagePlacement();
    var onScroll = function() { scheduleBugPlacement(350); };
    try {
      win.addEventListener('scroll', onScroll, { passive: true, capture: true });
      win.addEventListener('devtool:sketch-compare', onOwnBar, true);
    } catch (e) { return; }
    var frame = null;
    try { frame = win !== window ? win.frameElement : null; } catch (e) { /* cross-origin parent */ }
    if (frame) frame.addEventListener('load', onPageFrameLoad);
    placeBound = { win: win, doc: doc, frame: frame, onScroll: onScroll };
  }

  // The content frame loaded a page: watch that one, and look again at what the
  // capsule and the bug sit on, as the bar may have opened before the load.
  function onPageFrameLoad() {
    bindPagePlacement();
    onOwnBar();
  }

  function unbindPagePlacement() {
    if (!placeBound) return;
    if (placeBound.frame) placeBound.frame.removeEventListener('load', onPageFrameLoad);
    try {
      placeBound.win.removeEventListener('scroll', placeBound.onScroll, { capture: true });
      placeBound.win.removeEventListener('devtool:sketch-compare', onOwnBar, true);
    } catch (e) { /* window gone */ }
    placeBound = null;
  }

  // The sketch compare bar opened or closed: the capsule makes way now, and the
  // bug moves off it (or back home) once the bar has settled.
  function onOwnBar() {
    receiptPill.refreshReceiptPill();
    scheduleBugPlacement(250);
  }

  function onPlacementResize() { scheduleBugPlacement(300); }

  function startBugPlacement() {
    shared.bugHome = { x: state.position.x, y: state.position.y };
    window.addEventListener('resize', onPlacementResize);
    document.addEventListener('devtool:chaos-hud', onOwnBar);
    // The frame's load event covers a navigation; this catches a different
    // frame becoming the active one.
    placeFrame = setInterval(function() {
      var before = placeBound && placeBound.doc;
      bindPagePlacement();
      if (placeBound && placeBound.doc !== before) scheduleBugPlacement(600);
    }, 2000);
    bindPagePlacement();
    scheduleBugPlacement(900);
  }

  function stopBugPlacement() {
    if (placeTimer) clearTimeout(placeTimer);
    placeTimer = 0;
    window.removeEventListener('resize', onPlacementResize);
    document.removeEventListener('devtool:chaos-hud', onOwnBar);
    if (placeFrame) clearInterval(placeFrame);
    placeFrame = null;
    unbindPagePlacement();
  }

  // Drag handling
  function handleDragStart(e) {
    if (e.button !== 0) return;

    var startX = e.clientX;
    var startY = e.clientY;
    var startPos = { x: state.position.x, y: state.position.y };
    var dragged = false;

    // rAF-batch drag updates. Each mousemove updates pendingDelta only; the
    // rAF callback applies the style write once per frame and then runs the
    // dependent layout read (positionSparkline).
    // Coalescing multiple mousemove events into one frame avoids synchronous
    // layout thrash from reading bounding rects after each style write.
    var rafId = 0;
    var pendingDelta = null;

    function applyPendingDrag() {
      rafId = 0;
      var d = pendingDelta;
      pendingDelta = null;
      if (!d) return;

      var x = startPos.x + d.dx;
      var y = startPos.y - d.dy;

      x = Math.max(0, Math.min(x, window.innerWidth - 52));
      y = Math.max(0, Math.min(y, window.innerHeight - 52));

      state.position = { x: x, y: y };
      state.bug.style.left = x + 'px';
      state.bug.style.bottom = y + 'px';
      outputPreview.positionSparkline();
      // The popover is anchored to the bug: it follows the drag.
      if (state.isExpanded) panelLayout.apply();
    }

    function onMove(e) {
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;

      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) dragged = true;

      if (dragged) {
        state.isDragging = true;
        pendingDelta = { dx: dx, dy: dy };
        if (rafId) return; // coalesce into pending frame
        rafId = requestAnimationFrame(applyPendingDrag);
      }
    }

    function onUp() {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      try { core.endDragShield(); } catch (e) { /* optional */ }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      // Flush any pending delta so the final drag position is applied
      // before we persist preferences.
      if (pendingDelta) {
        applyPendingDrag();
      }

      if (dragged) {
        // Where the developer drops the bug is its new home.
        shared.bugHome = { x: state.position.x, y: state.position.y };
        shared.hostHome = null; // the developer's drag wins over a host-set home
        state.bug.setAttribute('data-placed', 'home');
        prefs.savePrefs();
        setTimeout(function() { state.isDragging = false; scheduleBugPlacement(150); }, 0);
      } else {
        panel.togglePanel();
      }
    }

    try { core.beginDragShield(); } catch (e) { /* optional */ }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  return {
    BUG_PX: BUG_PX,
    CONTENT_SELECTOR: CONTENT_SELECTOR,
    textUnder: textUnder,
    moveBugTo: moveBugTo,
    scheduleBugPlacement: scheduleBugPlacement,
    startBugPlacement: startBugPlacement,
    stopBugPlacement: stopBugPlacement,
    handleDragStart: handleDragStart
  };
});
