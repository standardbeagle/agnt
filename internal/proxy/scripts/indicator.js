// Floating Indicator for DevTool
// Redesigned with visual hierarchy and Gestalt principles
// Attachments are logged first, then referenced in messages
// Uses VanJS for reactive state management
//
// This module is the chrome shell (bug, panel, tab bar, sparkline, hotkeys,
// capture modes, connection status). The reactive store/data refresh lives in
// indicator-data.js, the VanJS tab components in indicator-tabs.js, and the
// design tokens/styles/icons in indicator-styles.js. The four indicator-*
// modules share symbols via the window.__devtool_indicator_internal namespace.

(function() {
  'use strict';

	var frameContext = window.__devtool_context;

  var I = window.__devtool_indicator_internal;

  // Shared symbols from indicator-styles.js (loads earlier).
  var TOKENS = I.TOKENS;
  var IND_Z = I.IND_Z;
  var IND_MOTION = I.IND_MOTION;
  var STYLES = I.STYLES;
  var ICONS = I.ICONS;
  var INSPECT_SHORTCUT_LABEL = (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '\u2325\u21e7I' : 'Alt+Shift+I');

  // Shared symbols from indicator-data.js (loads earlier).
  var van = I.van;
  var tags = I.tags;
  var core = I.core;
  var utils = I.utils;
  var mountRoot = I.mountRoot;
  var isShadowMount = I.isShadowMount;
  var getInMount = I.getInMount;
  var styleTarget = I.styleTarget;
  var state = I.state;
  var store = I.store;
  var chaosPending = I.chaosPending;
  var securityPending = I.securityPending;
  var securityProgress = I.securityProgress;
  var securityRequest = I.securityRequest;
  var applyChaosSnapshot = I.applyChaosSnapshot;
  var refreshChaosData = I.refreshChaosData;
  var dvErrors = I.dvErrors;
  var dvApi = I.dvApi;
  var dvMutations = I.dvMutations;
  var mutationRateStats = I.mutationRateStats;
  var refreshOverviewData = I.refreshOverviewData;
  var refreshErrorsData = I.refreshErrorsData;
  var refreshNetworkData = I.refreshNetworkData;
  var refreshPerformanceData = I.refreshPerformanceData;
  var refreshInteractionsData = I.refreshInteractionsData;
  var actions = I.actions;
  var targetWindow = I.targetWindow;

  // Tab components from indicator-tabs.js (loads earlier).
  var AttachmentAreaComponent = I.AttachmentAreaComponent;
  var OverviewTabComponent = I.OverviewTabComponent;
  var ErrorsTabComponent = I.ErrorsTabComponent;
  var NetworkTabComponent = I.NetworkTabComponent;
  var PerformanceTabComponent = I.PerformanceTabComponent;
  var InteractionsTabComponent = I.InteractionsTabComponent;
  var HistoryTabComponent = I.HistoryTabComponent;
  var ChaosTabComponent = I.ChaosTabComponent;
  var panelLayout = I.panelLayout;
  var thread = I.thread;

  // Initialize
  function init() {
    if (state.container) return;
    loadPrefs();
    panelLayout.load();
    // Nested (iframe) instance — e.g. the live frame inside responsive mode,
    // which loads this same proxied page and therefore re-injects this script.
    // The page's own global key hooks live inside the frame and cannot reach
    // the parent, so the parent owns the chrome. Run bridge-only: render no UI
    // and skip status polling. The hotkey handler (registered at script-eval
    // time, see bottom) forwards our global hotkeys up to the parent's
    // indicator. The headless modules (__devtool_responsive/core/audit) stay
    // loaded for responsive-mode to read.
    if (isNestedFrame()) {
      return;
    }
    createUI();
    // agent-loop loads after the indicator: bind once the bundle has run.
    setTimeout(function() { bindAgentLoop(); refreshIncidents(); }, 0);
    setupStatusPolling();
    startBugPlacement();
  }

  // True when this script runs inside a frame rather than the top window.
  // The frame-context adapter owns the same-origin/cross-origin distinction.
  function isNestedFrame() {
	return !frameContext.isTopLevel();
  }

  // Call a method on the top frame's indicator. Same-origin direct call;
  // swallow if the parent is gone or (defensively) cross-origin.
  function callParentIndicator(method) {
    try {
		var parentIndicator = frameContext.shellExport('__devtool_indicator');
      if (parentIndicator && typeof parentIndicator[method] === 'function') {
        parentIndicator[method]();
      }
    } catch (e) { /* parent unreachable — nothing to forward to */ }
  }

  // isInspectShortcut: Alt+Shift+I, matched by key position so it works
  // on every layout (and on a Mac, where Option changes the character).
  function isInspectShortcut(e) {
    return !!e && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyI';
  }

  // Single global-hotkey handler for both top and nested instances.
  // Nested → forward to the parent's indicator; top → act locally.
  function handleGlobalHotkey(e) {
    // Ctrl+Y (or Cmd+Y on Mac) - toggle indicator panel
    if (e.key === 'y' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (isNestedFrame()) {
        callParentIndicator('togglePanel');
      } else {
        togglePanel();
      }
    }
  }

  function createUI() {
    state.container = document.createElement('div');
    state.container.id = '__devtool-indicator';
    if (!state.isVisible) state.container.style.display = 'none';
    applyTheme();
    if (!window.__agntRenderShell) document.addEventListener('devtool:theme-change', applyTheme);

    createBug();
    createPanel();
    createOutputPreview();
    createMicroToast();
    createReceiptPill();

    // Isolate clicks on the interactive surfaces (panel + bug) from page
    // handlers (e.g., dropdown "click outside" detectors). Scoped to those
    // elements — NOT the whole container — so passive elements (micro toast,
    // sparkline, output preview) never swallow page events. Bubbling phase so
    // events still reach children first; click/mousedown/pointerdown only —
    // NOT mouseup/pointerup, which must reach document for drag release
    // detection in handleDragStart.
    // A click anywhere in the panel outside a dropdown closes the dropdowns.
    // So does pressing there, before a drag can move the panel from under one.
    if (state.panel) {
      ['click', 'pointerdown'].forEach(function(type) {
        state.panel.addEventListener(type, function(e) {
          var t = e.target;
          if (!(t && t.closest && t.closest('.__devtool-hmenu'))) closeHeaderMenus(null);
        });
      });
      state.panel.addEventListener('scroll', replaceOpenHeaderMenus, { capture: true, passive: true });
      window.addEventListener('resize', replaceOpenHeaderMenus);
    }
    [state.panel, state.bug].forEach(function(el) {
      if (!el) return;
      el.addEventListener('click', function(e) { e.stopPropagation(); });
      el.addEventListener('mousedown', function(e) { e.stopPropagation(); });
      el.addEventListener('pointerdown', function(e) { e.stopPropagation(); });
    });

    // Minimal ARIA surface: the panel is a non-modal dialog, the bug is its
    // toggle button, decorative strips are hidden from assistive tech.
    if (state.panel) {
      state.panel.setAttribute('role', 'dialog');
      state.panel.setAttribute('aria-modal', 'false');
      state.panel.setAttribute('aria-label', 'agnt developer panel');
      state.panel.tabIndex = -1;
    }
    if (state.bug) {
      state.bug.setAttribute('role', 'button');
      state.bug.setAttribute('aria-label', 'Toggle agnt developer panel');
      state.bug.setAttribute('aria-haspopup', 'dialog');
      state.bug.tabIndex = 0;
      state.bug.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          togglePanel();
        }
      });
    }
    if (state.microToast) state.microToast.setAttribute('aria-hidden', 'true');
    if (state.outputPreview) state.outputPreview.setAttribute('aria-hidden', 'true');

    // Mount the indicator container into the devtool shadow root (or
    // document.body in the fallback path). See mountRoot() helper at top.
    mountRoot().appendChild(state.container);
    createSparkline();
  }

  // applyTheme (re)defines the colour variables every indicator style string
  // refers to, from ui-tokens' current palette. Runs at build, on every
  // devtool:theme-change, and each time the panel opens (the host page may
  // have switched scheme without telling anyone).
  function applyTheme() {
    var palette = I.currentPalette();
    TOKENS.hex = palette;
    var el = getInMount('__devtool-theme-vars');
    if (!el) {
      el = document.createElement('style');
      el.id = '__devtool-theme-vars';
      styleTarget().appendChild(el);
    }
    var css = I.themeCss(palette);
    if (el.textContent !== css) el.textContent = css;
    var dark = false;
    try { dark = !!(window.__devtoolTokens && window.__devtoolTokens.isDark()); } catch (e) { dark = false; }
    if (state.container) state.container.setAttribute('data-scheme', dark ? 'dark' : 'light');
  }

  // ---------------------------------------------------------------------
  // Activity capsule: while the panel is closed, the newest sent message's
  // receipt grows out of the bug as one glass capsule ("Agent received it ·
  // read from the proxy log", "Agent working · measuring #total",
  // "Verified · diff 450 → 0"), drawn by the kit's compact stepper. The
  // bug is the capsule's cap, so the corner holds one object. Clicking it
  // opens the panel on that message. Fed by indicator-thread.js
  // (I.onReceipt) — only observed steps ever appear.
  // ---------------------------------------------------------------------
  var receiptPillTimer = 0;
  var receiptStepper = null;   // { id, ctl }

  function createReceiptPill() {
    var pill = document.createElement('div');
    pill.id = '__devtool-receipt-pill';
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-live', 'polite');
    pill.setAttribute('title', 'Open the conversation');
    pill.style.cssText = STYLES.receiptPill;
    var text = document.createElement('span');
    text.className = '__devtool-receipt-pill-text';
    pill.appendChild(text);
    pill.addEventListener('click', function(e) {
      e.stopPropagation();
      hideReceiptPill();
      if (state.activeTab !== 'compose') switchTab('compose');
      togglePanel(true);
    });
    pill.addEventListener('mouseenter', function() { clearTimeout(receiptPillTimer); });
    pill.addEventListener('mouseleave', function() { armReceiptPillHide(4000); });
    state.receiptPill = pill;
    state.container.appendChild(pill);
  }

  function armReceiptPillHide(ms) {
    clearTimeout(receiptPillTimer);
    receiptPillTimer = setTimeout(hideReceiptPill, ms);
  }

  var receiptShown = null; // the step the capsule shows

  // Every spot covers the page: fold, and keep the step on the bug.
  function foldReceiptPill() {
    var pill = state.receiptPill, bug = state.bug, info = receiptShown;
    pill.setAttribute('data-spot', 'folded');
    hideReceiptPill();
    bug.setAttribute('title', (pill.textContent || info.step.text) + ' · click to open');
    bug.setAttribute('data-activity', info.step.state);
    receiptPillTimer = setTimeout(function() {
      bug.removeAttribute('data-activity');
      bug.removeAttribute('title');
    }, info.stage === 'verified' ? 9000 : 15000);
  }

  // The bug moved, or the window or page under it changed, while the capsule
  // was showing: it goes with the bug and keeps off what is there now.
  function refreshReceiptPill() {
    var pill = state.receiptPill;
    if (!pill || !state.bug || !receiptShown || pill.style.opacity !== '1') return;
    if (!placeReceiptPill()) foldReceiptPill();
  }

  function showReceiptPill(info) {
    var pill = state.receiptPill;
    if (!pill || !state.bug || !info || !info.step) return;
    if (state.isExpanded) return; // the thread in the open panel shows it
    var kit = window.__devtoolKit;
    var slot = pill.querySelector('.__devtool-receipt-pill-text');
    if (kit && info.entry && thread.syncStepper) {
      if (!receiptStepper || receiptStepper.id !== info.id) {
        if (receiptStepper) receiptStepper.ctl.destroy();
        receiptStepper = { id: info.id, ctl: kit.stepper({ flow: 'check', compact: true }) };
        slot.textContent = '';
        slot.appendChild(receiptStepper.ctl.el);
      }
      thread.syncStepper(receiptStepper.ctl, info.entry);
    } else {
      slot.textContent = info.step.text;
    }
    pill.setAttribute('data-state', info.step.state);
    pill.setAttribute('data-stage', info.stage);
    pill.style.transform = 'none';
    receiptShown = info;
    if (!placeReceiptPill()) {
      foldReceiptPill();
      return;
    }
    if (state.bug.hasAttribute('data-activity')) {
      state.bug.removeAttribute('data-activity');
      state.bug.removeAttribute('title');
    }
    pill.style.opacity = '1';
    pill.style.pointerEvents = 'auto';
    pill.style.transform = 'none';
    var live = info.step.state === 'live' || info.stage === 'read' || info.stage === 'logged';
    armReceiptPillHide(info.stage === 'verified' ? 9000 : (live ? 15000 : 7000));
  }

  // The capsule starts under the bug's centre and runs away from the nearer
  // viewport edge, at the bug's height. That spot can cover the page's own
  // controls (a top nav when the bug sits at the top), and a capsule over a
  // menu toggle takes the click meant for it. So the capsule tries, in order:
  // away from the nearer edge, toward it, then stacked above or below the bug,
  // and takes the first spot that covers no text, control or media in the
  // page. When none is clear it stays folded and the bug's title carries the
  // step instead, so the status is still one hover away and the page keeps
  // its clicks.
  function receiptPillSpots(v, pos) {
    var onLeft = pos.x + BUG_PX / 2 <= v.w / 2;
    var side = function(left) {
      return left ? { kind: 'side', left: (pos.x + BUG_PX / 2) + 'px', right: 'auto', bottom: pos.y,
        padding: '0 14px 0 ' + (BUG_PX / 2 + 10) + 'px', origin: 'left center' }
        : { kind: 'side', left: 'auto', right: (v.w - pos.x - BUG_PX / 2) + 'px', bottom: pos.y,
          padding: '0 ' + (BUG_PX / 2 + 10) + 'px 0 14px', origin: 'right center' };
    };
    var stack = function(bottom) {
      return onLeft ? { kind: 'stack', left: pos.x + 'px', right: 'auto', bottom: bottom, padding: '0 14px', origin: 'left center' }
        : { kind: 'stack', left: 'auto', right: (v.w - pos.x - BUG_PX) + 'px', bottom: bottom, padding: '0 14px', origin: 'right center' };
    };
    var spots = [side(onLeft), side(!onLeft)];
    var h = 40;
    if (pos.y + BUG_PX + 8 + h <= v.h - 4) spots.push(stack(pos.y + BUG_PX + 8));
    if (pos.y - 8 - h >= 4) spots.push(stack(pos.y - 8 - h));
    return spots;
  }

  function applyReceiptSpot(pill, spot) {
    pill.style.left = spot.left;
    pill.style.right = spot.right;
    pill.style.bottom = spot.bottom + 'px';
    pill.style.padding = spot.padding;
    pill.style.transformOrigin = spot.origin;
  }

  // The capsule's rect for spot, in viewport coordinates. Layout-free
  // environments report no width, so the text length stands in.
  function receiptSpotRect(pill, spot, v) {
    var w = pill.offsetWidth || 0;
    if (!w) {
      var pad = spot.kind === 'side' ? 14 + BUG_PX / 2 + 10 : 28;
      w = Math.min(460, (pill.textContent || '').length * 7 + pad);
    }
    var h = pill.offsetHeight || 40;
    var left = spot.left !== 'auto' ? parseFloat(spot.left) : v.w - parseFloat(spot.right) - w;
    var top = v.h - spot.bottom - h;
    return { left: left, top: top, right: left + w, bottom: top + h };
  }

  // shellToPage returns a function turning a rect in the shell's CSS pixels into
  // the page window's own. The content frame can sit beside something and be
  // scaled (a host's side panel), so its box on screen gives offset and scale.
  // Without a measurable frame the page fills the viewport, bottoms aligned.
  function shellToPage(pageWin, v) {
    var box = null;
    try { box = pageWin !== window && pageWin.frameElement ? pageWin.frameElement.getBoundingClientRect() : null; } catch (e) { box = null; }
    if (box && box.width > 0 && box.height > 0 && pageWin.innerWidth > 0 && pageWin.innerHeight > 0) {
      var z = v.zoom || 1;
      var kx = pageWin.innerWidth / box.width;
      var ky = pageWin.innerHeight / box.height;
      return function(r) {
        return {
          left: (r.left * z - box.left) * kx, right: (r.right * z - box.left) * kx,
          top: (r.top * z - box.top) * ky, bottom: (r.bottom * z - box.top) * ky
        };
      };
    }
    var dy = (pageWin.innerHeight || v.h) - v.h;
    return function(r) { return { left: r.left, right: r.right, top: r.top + dy, bottom: r.bottom + dy }; };
  }

  // True when page content is under rect r, sampled along its rows.
  function rectCoversContent(doc, r) {
    var inset = 6, seen = [];
    var ys = [r.top + inset, (r.top + r.bottom) / 2, r.bottom - inset];
    for (var x = r.left + inset; x <= r.right - inset + 0.5; x += 16) {
      for (var j = 0; j < ys.length; j++) {
        var el = null;
        try { el = doc.elementFromPoint(Math.min(x, r.right - inset), ys[j]); } catch (e) { el = null; }
        if (!el || el === doc.documentElement || el === doc.body || seen.indexOf(el) >= 0) continue;
        seen.push(el);
        if (el.id && String(el.id).indexOf('__devtool') === 0) continue;
        if (el.closest && el.closest('[id^="__devtool"]')) continue;
        if (el.closest && el.closest(CONTENT_SELECTOR)) return true;
        if (textUnder(doc, el, r)) return true;
      }
    }
    return false;
  }

  // True when rect r meets agnt's own "Compare with sketch" bar, which sits in
  // the bug's row at the bottom of the window. The page scan above skips
  // everything of agnt's, so the bar is asked for by name.
  function rectMeetsCompareBar(r) {
    var bar = sketchCompareBar();
    if (!bar || typeof bar.getBoundingClientRect !== 'function') return false;
    var b = bar.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
  }

  // True when rect r, in the shell's CSS pixels, meets agnt's failure injection
  // bar. That bar shares the shell with the bug and the capsule.
  function rectMeetsChaosBar(r, v) {
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    var bar = root && root.querySelector ? root.querySelector('#__devtool-chaos-hud') : null;
    if (!bar) return false;
    var b = bar.getBoundingClientRect(), z = v.zoom || 1;
    return b.width > 0 && b.height > 0 && r.left * z < b.right && r.right * z > b.left && r.top * z < b.bottom && r.bottom * z > b.top;
  }

  function sketchCompareBar() {
    // The sketch tool runs in the page's own frame, so its bar is there.
    var w = targetWindow();
    try {
      var root = w.__devtoolGetMountRoot ? w.__devtoolGetMountRoot() : w.document;
      return root && root.querySelector ? root.querySelector('#__devtool-sketch-compare') : null;
    } catch (e) { return null; } // the frame is navigating
  }

  // placeReceiptPill places the capsule on the first clear spot and returns
  // true, or returns false when every spot covers page content or one of agnt's
  // own bars.
  function placeReceiptPill() {
    var pill = state.receiptPill;
    if (!pill) return false;
    var v = panelLayout.viewport();
    var spots = receiptPillSpots(v, state.position);
    var pageWin = targetWindow();
    var doc = pageWin && pageWin.document;
    if (!doc || typeof doc.elementFromPoint !== 'function') { applyReceiptSpot(pill, spots[0]); return true; }
    var toPage = shellToPage(pageWin, v);
    var prevPE = state.container.style.pointerEvents;
    state.container.style.pointerEvents = 'none';
    try {
      for (var i = 0; i < spots.length; i++) {
        applyReceiptSpot(pill, spots[i]);
        var r = receiptSpotRect(pill, spots[i], v);
        if (r.left < 0 || r.right > v.w || r.top < 0) continue; // runs off screen
        var inPage = toPage(r);
        if (!rectMeetsChaosBar(r, v) && !rectMeetsCompareBar(inPage) && !rectCoversContent(doc, inPage)) {
          pill.setAttribute('data-spot', spots[i].kind + (i === 0 ? '' : '-' + i));
          return true;
        }
      }
    } finally {
      state.container.style.pointerEvents = prevPE;
    }
    applyReceiptSpot(pill, spots[0]);
    return false;
  }

  function hideReceiptPill() {
    clearTimeout(receiptPillTimer);
    receiptPillTimer = 0;
    if (!state.receiptPill) return;
    state.receiptPill.style.opacity = '0';
    state.receiptPill.style.pointerEvents = 'none';
    state.receiptPill.style.transform = 'scaleX(0.6)';
  }

  // footprint(): the viewport rect agnt's corner object (bug plus activity
  // capsule) occupies, for other surfaces to pass to kit.layout.placeNear as
  // `avoid` so nothing lands on top of it.
  function footprint() {
    var rects = [];
    [state.bug, state.receiptPill].forEach(function(el) {
      if (!el || !el.isConnected) return;
      if (el === state.receiptPill && el.style.opacity === '0') return;
      var r = el.getBoundingClientRect();
      if (r.width && r.height) rects.push(r);
    });
    if (!rects.length) return null;
    var out = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    rects.forEach(function(r) {
      out.left = Math.min(out.left, r.left); out.top = Math.min(out.top, r.top);
      out.right = Math.max(out.right, r.right); out.bottom = Math.max(out.bottom, r.bottom);
    });
    out.width = out.right - out.left;
    out.height = out.bottom - out.top;
    return out;
  }

  I.onReceipt = showReceiptPill;

  // ---------------------------------------------------------------------------
  // Incidents (panel side of agent-loop.js)
  // ---------------------------------------------------------------------------
  // Read only through window.__devtool_agentloop's public API: incidents()
  // (newest first), onChange(fn) and the devtool:incidents /
  // devtool:incident-open events. Nothing here invents a count or a stage:
  // the badge is a filter of incidents(), the stepper shows the card's own
  // stage. "Open" means the page has not verified it fixed, has not seen it
  // reported to the user, and it is not an expected (chaos-injected,
  // page-reported) failure.
  var incidentView = { list: [], selected: '', bound: false, steppers: [] };
  var OPEN_KINDS = { error: 1, critical: 1, warning: 1, swallowed: 1 };

  function agentLoop() {
    var al = window.__devtool_agentloop;
    return al && typeof al.incidents === 'function' ? al : null;
  }

  function readIncidents() {
    var al = agentLoop();
    if (!al) return [];
    try {
      var list = al.incidents();
      return Array.isArray(list) ? list : [];
    } catch (e) {
      console.error('[DevTool] incidents() failed', e);
      return [];
    }
  }

  function isOpenIncident(i) {
    return !!i && !i.fixed && !i.reported && OPEN_KINDS[i.kind] === 1;
  }

  // Badge tone: agent when the agent has read every open one, chaos when
  // every unread one is an injected failure the page swallowed, else danger.
  function incidentTone(open) {
    if (!open.length) return '';
    var unread = open.filter(function(i) { return !i.pulled; });
    if (!unread.length) return 'agent';
    if (unread.every(function(i) { return i.kind === 'swallowed'; })) return 'chaos';
    return 'danger';
  }

  // Human state for one incident: what the page itself established.
  function incidentState(i) {
    if (i.fixed) return { key: 'verified', label: 'Verified fixed' + (i.fixedStatus ? ' · ' + i.fixedStatus : ''), tone: 'success' };
    if (i.reported) return { key: 'reported', label: 'Reported to the user', tone: 'success' };
    if (i.kind === 'expected') return { key: 'expected', label: 'Expected · injected', tone: 'chaos' };
    if (i.kind === 'swallowed') return { key: 'open', label: 'Swallowed', tone: 'chaos' };
    return { key: 'open', label: i.pulled ? 'Your AI has it' : 'Open', tone: i.pulled ? 'agent' : (i.kind === 'warning' ? 'warning' : 'danger') };
  }

  function incidentClock(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    try { return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(d); }
    catch (e) { return d.toLocaleTimeString(); }
  }

  function paintIncidentBadge(open) {
    var badge = state.incidentBadge;
    if (!badge) return;
    var n = open.length;
    if (!n) {
      badge.hidden = true;
      badge.textContent = '';
      badge.removeAttribute('data-tone');
      badge.removeAttribute('data-count');
      if (state.bug) state.bug.removeAttribute('data-incidents');
      return;
    }
    badge.hidden = false;
    badge.textContent = n > 9 ? '9+' : String(n);
    badge.setAttribute('data-count', String(n));
    badge.setAttribute('data-tone', incidentTone(open));
    var label = n + (n === 1 ? ' open incident' : ' open incidents');
    badge.title = label + ' · open the Errors tab';
    badge.setAttribute('aria-label', label);
    if (state.bug) state.bug.setAttribute('data-incidents', String(n));
  }

  function refreshIncidents() {
    incidentView.list = readIncidents();
    var open = incidentView.list.filter(isOpenIncident);
    paintIncidentBadge(open);
    var errorsTab = getInMount('__devtool-tab-errors');
    if (errorsTab) errorsTab.setAttribute('data-incidents', String(open.length));
    var section = getInMount('__devtool-incidents');
    if (section) renderIncidents(section);
  }

  function bindAgentLoop() {
    if (incidentView.bound) return;
    var al = agentLoop();
    if (!al || typeof al.onChange !== 'function') return;
    incidentView.bound = true;
    al.onChange(function() { refreshIncidents(); });
  }

  // Ring what the incident is about: its element when it names one, else a
  // form or link on this page that targets its path. Says so when neither.
  function ringIncident(i, row) {
    var kit = window.__devtoolKit;
    var note = row && row.querySelector('.__devtool-incident-ring');
    var tone = i.fixed || i.reported ? 'success' : (i.kind === 'warning' ? 'warning' : 'danger');
    var selector = typeof i.selector === 'string' ? i.selector : '';
    if (!selector && i.path) {
      var doc = null;
      try { doc = I.targetWindow ? I.targetWindow().document : document; } catch (e) { doc = null; }
      var esc = (window.CSS && CSS.escape) ? CSS.escape(i.path) : i.path.replace(/["\\]/g, '\\$&');
      var cands = ['form[action$="' + esc + '"]', 'a[href$="' + esc + '"]'];
      for (var c = 0; c < cands.length && doc; c++) {
        try { if (doc.querySelector(cands[c])) { selector = cands[c]; break; } } catch (e2) { /* bad selector */ }
      }
    }
    var shown = false;
    if (selector && kit && kit.spotlight) {
      try { shown = kit.spotlight.show({ selector: selector, label: i.title || i.path || '', tone: tone, ttl: 6000 }) !== false; }
      catch (e3) { shown = false; }
    }
    if (note) {
      note.hidden = shown;
      note.textContent = shown ? '' : (i.path ? 'Nothing on this page targets ' + i.path : 'No element to show on this page');
    }
    return shown;
  }

  function renderIncidents(section) {
    incidentView.steppers.forEach(function(s) { try { s.destroy(); } catch (e) { /* gone */ } });
    incidentView.steppers = [];
    section.textContent = '';
    var list = incidentView.list;
    var kit = window.__devtoolKit;
    var open = list.filter(isOpenIncident).length;
    section.hidden = !list.length && !agentLoop();
    if (section.hidden) return;

    var head = document.createElement('div');
    head.className = '__devtool-incidents-head';
    var h = document.createElement('span');
    h.className = '__devtool-incidents-title';
    h.textContent = 'Incidents';
    var n = document.createElement('span');
    n.className = '__devtool-incidents-count';
    n.textContent = list.length ? open + ' open · ' + list.length + ' on this page' : 'none on this page';
    head.appendChild(h);
    head.appendChild(n);
    section.appendChild(head);
    if (!list.length) return;

    var ol = document.createElement('ol');
    ol.className = '__devtool-incident-list';
    list.forEach(function(i) {
      var st = incidentState(i);
      var li = document.createElement('li');
      li.className = '__devtool-incident';
      li.setAttribute('data-fp', i.fp);
      li.setAttribute('data-kind', i.kind || '');
      li.setAttribute('data-state', st.key);
      li.setAttribute('data-tone', st.tone);
      li.setAttribute('role', 'button');
      li.tabIndex = 0;
      if (incidentView.selected === i.fp) li.setAttribute('data-selected', 'true');

      var top = document.createElement('div');
      top.className = '__devtool-incident-top';
      var badge = kit && kit.chip ? kit.chip({ label: st.label, tone: st.tone }) : document.createElement('span');
      if (!(kit && kit.chip)) badge.textContent = st.label;
      badge.classList.add('__devtool-incident-state');
      var time = document.createElement('time');
      time.className = '__devtool-incident-time';
      var ts = i.lastSeen || i.firstSeen;
      if (ts) time.dateTime = new Date(ts).toISOString();
      time.textContent = incidentClock(ts);
      top.appendChild(badge);
      top.appendChild(time);

      var title = document.createElement('div');
      title.className = '__devtool-incident-title';
      title.textContent = (i.count > 1 ? '\u00d7' + i.count + ' ' : '') + (i.title || i.summary || i.fp);

      li.appendChild(top);
      li.appendChild(title);
      if (i.detail) {
        var det = document.createElement('div');
        det.className = '__devtool-incident-detail';
        det.textContent = i.detail;
        li.appendChild(det);
      }
      if (kit && kit.stepper && i.stage) {
        var ctl = kit.stepper({ flow: 'incident', compact: true });
        ctl.set(i.stage);
        ctl.el.classList.add('__devtool-incident-stepper');
        incidentView.steppers.push(ctl);
        li.appendChild(ctl.el);
      }
      var ring = document.createElement('div');
      ring.className = '__devtool-incident-ring';
      ring.hidden = true;
      li.appendChild(ring);

      var pick = function() {
        incidentView.selected = i.fp;
        ol.querySelectorAll('.__devtool-incident[data-selected]').forEach(function(x) { x.removeAttribute('data-selected'); });
        li.setAttribute('data-selected', 'true');
        ringIncident(i, li);
      };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
      });
      ol.appendChild(li);
    });
    section.appendChild(ol);
  }

  function incidentsSection() {
    var section = document.createElement('section');
    section.id = '__devtool-incidents';
    section.className = '__devtool-incidents';
    section.setAttribute('aria-label', 'Incidents');
    incidentView.list = readIncidents();
    renderIncidents(section);
    return section;
  }

  // Card's "Open in Errors": open the panel on Errors and select that item.
  function onIncidentOpen(e) {
    var fp = e && e.detail && e.detail.fp;
    if (!fp || !state.panel) return;
    incidentView.selected = fp;
    if (!state.isExpanded) togglePanel(true);
    if (state.activeTab !== 'errors') switchTab('errors');
    refreshIncidents();
    var row = null;
    var section = getInMount('__devtool-incidents');
    if (section) {
      var rows = section.querySelectorAll('.__devtool-incident');
      for (var r = 0; r < rows.length; r++) if (rows[r].getAttribute('data-fp') === fp) row = rows[r];
    }
    if (row) {
      try { row.scrollIntoView({ block: 'nearest' }); } catch (e2) { /* jsdom */ }
      try { row.focus({ preventScroll: true }); } catch (e3) { row.focus(); }
    }
  }

  document.addEventListener('devtool:incidents', function() { bindAgentLoop(); refreshIncidents(); });
  document.addEventListener('devtool:incident-open', onIncidentOpen);

  // Closes every header / composer dropdown except `keep`.
  function closeHeaderMenus(keep) {
    if (!state.panel) return;
    Array.prototype.forEach.call(state.panel.querySelectorAll('.__devtool-hmenu-pop'), function(m) {
      if (m !== keep) hideHeaderMenu(m);
    });
    Array.prototype.forEach.call(state.panel.querySelectorAll('.__devtool-hmenu > button'), function(b) {
      if (!keep || b.parentNode !== keep.parentNode) b.setAttribute('aria-expanded', 'false');
    });
  }

  // Create floating output preview element
  function createOutputPreview() {
    var preview = document.createElement('div');
    preview.id = '__devtool-output-preview';
    preview.style.cssText = STYLES.outputPreview;

    var linesEl = document.createElement('div');
    linesEl.id = '__devtool-output-preview-lines';
    preview.appendChild(linesEl);

    var throbberEl = document.createElement('div');
    throbberEl.id = '__devtool-output-throbber';
    throbberEl.style.cssText = STYLES.outputPreviewThrobber;
    preview.appendChild(throbberEl);

    state.outputPreviewLines = linesEl;
    state.outputPreviewThrobber = throbberEl;
    state.outputPreview = preview;
    state.container.appendChild(preview);
  }

  // Classify a preview line by its leading glyph / content so tool calls,
  // results, errors, and successes each get an icon and color.
  function classifyPreviewLine(line) {
    // Tool call markers (Claude Code prints "⏺ Bash(...)")
    var m = line.match(/^[⏺●]\s*/);
    if (m) return { icon: '⚙', color: TOKENS.colors.primary, text: line.substring(m[0].length) };
    // Tool result continuation ("⎿  result", box corners)
    m = line.match(/^[⎿└╰↳]\s*/);
    if (m) return { icon: '↳', color: TOKENS.colors.textMuted, text: line.substring(m[0].length) };
    // Errors: explicit glyph or keyword
    m = line.match(/^[✗✘✖❌]\s*/);
    if (m || /\b(error|failed|failure|exception|fatal|panic)\b/i.test(line)) {
      return { icon: '✘', color: TOKENS.colors.error, text: m ? line.substring(m[0].length) : line };
    }
    // Warnings
    m = line.match(/^⚠️?\s*/);
    if (m || /\bwarn(ing)?\b/i.test(line)) {
      return { icon: '⚠', color: TOKENS.colors.active, text: m ? line.substring(m[0].length) : line };
    }
    // Success: explicit glyph or keyword
    m = line.match(/^[✓✔✅]\s*/);
    if (m || /\b(passed|succeeded|success|completed?|done)\b/i.test(line)) {
      return { icon: '✓', color: TOKENS.colors.success, text: m ? line.substring(m[0].length) : line };
    }
    return { icon: '', color: TOKENS.colors.textInverse, text: line };
  }

  function truncatePreviewLine(line) {
    return line.length > 96 ? line.substring(0, 93) + '...' : line;
  }

  // Show output preview with lines floating next to the bug. throbber is the
  // in-flight animated line (spinner text), rendered as a single pinned line
  // that updates in place instead of scrolling.
  function showOutputPreview(lines, throbber) {
    lines = lines || [];
    throbber = throbber || '';
    if (!state.outputPreview || !state.bug) return;
    // The interactive developer panel owns the foreground while it is open.
    // Output previews are passive agent-update text, so showing one above the
    // panel would obscure controls and make the panel harder to use.
    if (state.isExpanded) return;
    if (lines.length === 0 && !throbber) return;

    var html = lines.map(function(line) {
      var cls = classifyPreviewLine(truncatePreviewLine(line));
      return '<div style="' + STYLES.outputPreviewLine + '">' +
        '<span style="' + STYLES.outputPreviewIcon + ';color:' + cls.color + '">' + cls.icon + '</span>' +
        '<span style="' + STYLES.outputPreviewText + ';color:' + (cls.icon ? cls.color : '#e2e8f0') + '">' + escapeHtml(cls.text) + '</span>' +
        '</div>';
    }).join('');

    // Only touch the DOM when the committed lines actually changed, so
    // throbber-only updates never rebuild (or flicker) the line list.
    if (html !== state.outputPreviewHTML) {
      state.outputPreviewHTML = html;
      state.outputPreviewLines.innerHTML = html;
    }

    // Throbber: update text in place; pulse while present.
    if (throbber) {
      state.outputPreviewThrobber.textContent = truncatePreviewLine(throbber);
      state.outputPreviewThrobber.style.display = 'block';
      state.outputPreviewThrobber.style.color = TOKENS.colors.active;
      state.outputPreviewThrobber.classList.add('__devtool-throbber-live');
    } else {
      state.outputPreviewThrobber.textContent = '';
      state.outputPreviewThrobber.style.display = 'none';
      state.outputPreviewThrobber.classList.remove('__devtool-throbber-live');
    }

    // Position next to the bug (to the right)
    var bugRect = state.bug.getBoundingClientRect();
    var previewWidth = Math.min(400, window.innerWidth - bugRect.right - 30);

    state.outputPreview.style.left = (bugRect.right + 12) + 'px';
    state.outputPreview.style.bottom = state.position.y + 'px';
    state.outputPreview.style.maxWidth = previewWidth + 'px';

    // If not enough space on right, position on left
    if (bugRect.right + 220 > window.innerWidth) {
      state.outputPreview.style.left = 'auto';
      state.outputPreview.style.right = (window.innerWidth - bugRect.left + 12) + 'px';
    }

    // Show with animation
    state.outputPreview.style.cssText = STYLES.outputPreview + ';' + STYLES.outputPreviewVisible;
    state.outputPreview.style.left = (bugRect.right + 12) + 'px';
    state.outputPreview.style.bottom = state.position.y + 'px';

    // Auto-hide after 4 seconds of no updates (throbber updates reset this,
    // so the block stays up while the agent is mid-operation)
    clearTimeout(state.outputPreviewTimeout);
    state.outputPreviewTimeout = setTimeout(function() {
      hideOutputPreview();
    }, 4000);
  }

  // Hide output preview
  function hideOutputPreview() {
    if (!state.outputPreview) return;
    state.outputPreview.style.cssText = STYLES.outputPreview;
    state.outputPreviewHTML = null;
    clearTimeout(state.outputPreviewTimeout);
  }

  // Create micro toast element
  function createMicroToast() {
    var toast = document.createElement('div');
    toast.id = '__devtool-micro-toast';
    toast.style.cssText = STYLES.microToast;
    state.microToast = toast;
    state.container.appendChild(toast);
  }

  // Show a compact micro toast near the bug
  function showMicroToast(text, color) {
    if (!state.microToast || !state.bug) return;

    // Set content
    state.microToast.textContent = text;

    // Subtle left accent line
    var accentColor = color || TOKENS.colors.primary;
    state.microToast.style.cssText = STYLES.microToast;
    state.microToast.style.borderLeft = '2px solid ' + accentColor;

    // Position above the bug, centered
    var bugRect = state.bug.getBoundingClientRect();
    var toastW = state.microToast.offsetWidth || 120;
    var left = bugRect.left + (bugRect.width / 2) - (toastW / 2);
    // Keep on screen
    left = Math.max(8, Math.min(left, window.innerWidth - toastW - 8));

    state.microToast.style.left = left + 'px';
    state.microToast.style.bottom = (window.innerHeight - bugRect.top + 8) + 'px';

    // Animate in
    requestAnimationFrame(function() {
      state.microToast.style.cssText = STYLES.microToast + ';' + STYLES.microToastVisible;
      state.microToast.style.borderLeft = '2px solid ' + accentColor;
      state.microToast.style.left = left + 'px';
      state.microToast.style.bottom = (window.innerHeight - bugRect.top + 8) + 'px';
    });

    // Auto-hide after 2.5 seconds
    clearTimeout(state.microToastTimeout);
    state.microToastTimeout = setTimeout(function() {
      hideMicroToast();
    }, 2500);
  }

  // Hide the micro toast
  function hideMicroToast() {
    if (!state.microToast) return;
    state.microToast.style.cssText = STYLES.microToast;
    clearTimeout(state.microToastTimeout);
  }

  // Create the API activity sparkline element
  function createSparkline() {
    var el = document.createElement('div');
    el.id = '__devtool-sparkline';
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = STYLES.sparkline;
    el.innerHTML = '<svg width="52" height="12" viewBox="0 0 52 12" xmlns="http://www.w3.org/2000/svg"></svg>';
    state.sparkline = el;
    state.container.appendChild(el);
    positionSparkline();
    updateSparkline();
    // Refresh every 2 seconds
    state.sparklineInterval = setInterval(updateSparkline, 2000);
  }

  // Position sparkline below the bug
  function positionSparkline() {
    if (!state.sparkline || !state.bug) return;
    var bugRect = state.bug.getBoundingClientRect();
    state.sparkline.style.left = bugRect.left + 'px';
    state.sparkline.style.bottom = (window.innerHeight - bugRect.bottom - 18) + 'px';
  }

  // Update sparkline SVG from API tracker data
  function updateSparkline() {
    if (!state.sparkline) return;
    if (!state.isVisible) return; // container hidden — skip the SVG rebuild
    if (!dvApi() || !dvApi().getSparklineData) return;

    var data = dvApi().getSparklineData(60);
    var buckets = data.buckets;
    var maxBucket = data.maxBucket || 1;
    var svg = state.sparkline.querySelector('svg');
    if (!svg) return;

    // Downsample 60 buckets to 26 bars (fit in 52px with 2px per bar)
    var barCount = 26;
    var barWidth = 2;
    var maxH = 10; // leave 1px padding top+bottom
    var step = Math.max(1, Math.floor(buckets.length / barCount));
    var points = '';
    for (var i = 0; i < barCount; i++) {
      var sum = 0;
      var count = 0;
      for (var j = 0; j < step && (i * step + j) < buckets.length; j++) {
        sum += buckets[i * step + j];
        count++;
      }
      var avg = count > 0 ? sum / count : 0;
      var h = Math.round((avg / maxBucket) * maxH);
      if (h < 1 && avg > 0) h = 1; // minimum visible bar for activity
      var x = i * barWidth;
      var y = 12 - h;
      points += '<rect x="' + x + '" y="' + y + '" width="' + (barWidth - 0.5) + '" height="' + h + '" fill="rgba(99,102,241,0.7)" rx="0.5"/>';
    }

    svg.innerHTML = points;
    positionSparkline();

    // Fade out if no recent activity
    var recentTotal = 0;
    for (var k = buckets.length - 5; k < buckets.length; k++) {
      if (k >= 0) recentTotal += buckets[k];
    }
    state.sparkline.style.opacity = recentTotal > 0 ? '1' : '0.3';

    // Emit a one-shot ripple on the bug when fresh API traffic shows up
    // (only while the sustained activity animation isn't already running).
    var freshTotal = 0;
    for (var m = buckets.length - 2; m < buckets.length; m++) {
      if (m >= 0) freshTotal += buckets[m];
    }
    if (freshTotal > 0) fireTrafficPing();
  }

  // Log an event to the history store
  var MAX_HISTORY = 200;

  function makeHistoryEntry(type, text, detail) {
    return {
      id: Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      type: type,       // 'tool', 'message', 'error', 'network', 'screenshot', 'system'
      text: text,
      detail: detail || '',
      timestamp: Date.now()
    };
  }

  function logHistoryEvent(type, text, detail) {
    var current = store.history.val.slice();
    current.unshift(makeHistoryEntry(type, text, detail));
    if (current.length > MAX_HISTORY) current = current.slice(0, MAX_HISTORY);
    store.history.val = current;
  }

  // Append several history entries in ONE reactive state write, so a burst of
  // events costs a single array copy + a single history-panel re-render instead
  // of one per event. entries are in arrival order (oldest first); the store is
  // newest-first, so reverse the batch onto the front to match
  // logHistoryEvent's semantics (last-arrived ends up at index 0).
  function logHistoryBatch(entries) {
    if (!entries || entries.length === 0) return;
    var current = entries.slice().reverse().concat(store.history.val);
    if (current.length > MAX_HISTORY) current = current.slice(0, MAX_HISTORY);
    store.history.val = current;
  }

  // Coalescing queue for tool_event frames. Pre/post-tool-use hooks fire on
  // EVERY tool call, so a parallel read fan-out or a tight tool loop can deliver
  // dozens of frames in a few milliseconds. Rendering each one directly would
  // thrash the DOM: showMicroToast reads layout (getBoundingClientRect,
  // offsetWidth) and rewrites cssText, and each logHistoryEvent triggers a
  // reactive history re-render. The queue collapses a burst into at most one
  // micro-toast + one batched history write per flush window.
  var toolEventQueue = {
    pending: [],        // history entries awaiting a batched flush
    toast: null,        // most recent frame to surface as a micro-toast
    scheduled: false,
    lastFlush: 0
  };
  var TOOL_EVENT_FLUSH_MS = 250;

  function enqueueToolEvent(name, action, detail) {
    var type = action === 'error' ? 'error' : 'tool';
    var text = action === 'error' ? ('Tool error: ' + name)
      : action === 'done' ? (name + ' done')
        : name;
    toolEventQueue.pending.push(makeHistoryEntry(type, text, detail));
    // An error in the window always wins the toast slot (rare + important);
    // otherwise the newest frame represents current activity.
    if (action === 'error' || !toolEventQueue.toast || toolEventQueue.toast.action !== 'error') {
      toolEventQueue.toast = { name: name, action: action };
    }
    scheduleToolEventFlush();
  }

  function scheduleToolEventFlush() {
    if (toolEventQueue.scheduled) return;
    toolEventQueue.scheduled = true;
    var since = Date.now() - toolEventQueue.lastFlush;
    var delay = since >= TOOL_EVENT_FLUSH_MS ? 0 : (TOOL_EVENT_FLUSH_MS - since);
    setTimeout(function() {
      // rAF-align the DOM writes so a flush that lands mid-frame does not force
      // an extra synchronous layout.
      requestAnimationFrame(flushToolEvents);
    }, delay);
  }

  function flushToolEvents() {
    toolEventQueue.scheduled = false;
    toolEventQueue.lastFlush = Date.now();

    var entries = toolEventQueue.pending;
    toolEventQueue.pending = [];
    var toast = toolEventQueue.toast;
    toolEventQueue.toast = null;

    logHistoryBatch(entries);

    if (!toast) return;
    if (toast.action === 'error') {
      showMicroToast('✘ ' + toast.name, TOKENS.colors.error);
    } else if (toast.action === 'done') {
      showMicroToast('✓ ' + toast.name, TOKENS.colors.success);
    } else {
      showMicroToast('⚙ ' + toast.name, TOKENS.colors.primary);
    }
  }

  // Escape HTML to prevent XSS
  function escapeHtml(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function createBug() {
    var bug = document.createElement('div');
    bug.style.cssText = STYLES.bug;
    bug.style.left = state.position.x + 'px';
    bug.style.bottom = state.position.y + 'px';
    bug.innerHTML = ICONS.logo;

    // Activity ring (pulses when AI is working)
    var ring = document.createElement('div');
    ring.id = '__devtool-activity-ring';
    ring.style.cssText = STYLES.activityRing;
    bug.appendChild(ring);

    // Activity ripples — two staggered expanding rings, animated only while
    // the AI is active (classes toggled in setActivityState)
    for (var ri = 1; ri <= 2; ri++) {
      var ripple = document.createElement('div');
      ripple.id = '__devtool-ripple-' + ri;
      ripple.className = '__devtool-ripple';
      ripple.style.cssText = STYLES.activityRipple;
      bug.appendChild(ripple);
    }

    // Chaos storm ring + badge (visible only while chaos mode is enabled)
    var chaosRing = document.createElement('div');
    chaosRing.id = '__devtool-chaos-ring';
    chaosRing.style.cssText = STYLES.chaosRing;
    bug.appendChild(chaosRing);

    var chaosBadge = document.createElement('div');
    chaosBadge.id = '__devtool-chaos-badge';
    chaosBadge.style.cssText = STYLES.chaosBadge;
    chaosBadge.textContent = '⛈';
    chaosBadge.title = 'Chaos mode active — failures are being injected';
    bug.appendChild(chaosBadge);

    // Open-incident count from agent-loop's incidents(); hidden at zero.
    var incidentBadge = document.createElement('span');
    incidentBadge.id = '__devtool-incident-badge';
    incidentBadge.className = '__devtool-incident-badge';
    incidentBadge.hidden = true;
    bug.appendChild(incidentBadge);
    state.incidentBadge = incidentBadge;

    // Inject CSS animation for pulse effect
    injectActivityAnimation();

    // Status indicator. Painted through the same applyDotState path the live
    // updates use, so the initial render can never disagree with a later one.
    var dot = document.createElement('div');
    dot.id = '__devtool-status';
    dot.style.cssText = STYLES.statusDot;
    dot.setAttribute('role', 'img');
    applyDotState(dot, currentConnectionState());
    bug.appendChild(dot);

    // Entrance animation, then idle breathing
    bug.classList.add('__devtool-entrance');
    bug.addEventListener('animationend', function handler() {
      bug.classList.remove('__devtool-entrance');
      if (!state.isActive) {
        bug.classList.add('__devtool-breathe');
      }
      bug.removeEventListener('animationend', handler);
    });

    // Drag and click handling
    bug.addEventListener('mousedown', handleDragStart);
    bug.addEventListener('mouseenter', function() {
      if (!state.isDragging) {
        bug.style.transform = 'scale(1.08)';
      }
    });
    bug.addEventListener('mouseleave', function() {
      if (!state.isDragging) {
        bug.style.transform = 'scale(1)';
      }
    });

    state.bug = bug;
    state.container.appendChild(bug);
  }

  // Inject CSS keyframes for activity animation
  function injectActivityAnimation() {
    // Dedupe against the appropriate target: shadow root or document.head.
    // getInMount resolves to the correct scope automatically.
    if (getInMount('__devtool-activity-style')) return;

    var AV = (window.__devtoolTokens && window.__devtoolTokens.vars) ||
      { shieldOuter: 'rgba(0,0,0,0.4)', agentBg: 'rgba(34,211,238,0.2)', elev3: '0 10px 30px rgba(0,0,0,0.3)' };
    var style = document.createElement('style');
    style.id = '__devtool-activity-style';
    style.textContent = [
      // Entrance animation - spring bounce with rotation
      '@keyframes __devtool-entrance {',
      '  0% { transform: scale(0) rotate(-180deg); opacity: 0; }',
      '  50% { transform: scale(1.12) rotate(8deg); opacity: 1; }',
      '  70% { transform: scale(0.96) rotate(-3deg); }',
      '  100% { transform: scale(1) rotate(0deg); }',
      '}',
      '.__devtool-entrance {',
      // will-change scoped to the class so it is only present during the
      // 0.6s entrance animation; the class is removed on animationend above.
      '  will-change: transform, opacity;',
      '  animation: __devtool-entrance 0.6s cubic-bezier(0.34, 1.56, 0.64, 1) both;',
      '}',
      // Idle is still: the class stays for callers, but the bug no longer
      // glows when nothing is happening (motion is reserved for state).
      '.__devtool-breathe { animation: none; }',
      // Orbital ring - rotating glow
      // Spinning arc + throb. The arc (transparent border sides) makes the
      // rotation visible; the scale throb pulses the radius so the ring both
      // spins and breathes, clearly signalling "agent working".
      '@keyframes __devtool-orbit {',
      '  0% { transform: rotate(0deg) scale(1); }',
      '  50% { transform: rotate(180deg) scale(1.14); }',
      '  100% { transform: rotate(360deg) scale(1); }',
      '}',
      '.__devtool-active {',
      // Toggled via setActivityState(true/false) in indicator.js; will-change
      // is scoped to the class and removed when the class is removed, so GPU
      // memory is reclaimed when the activity ring is idle.
      '  will-change: transform;',
      '  animation: __devtool-orbit 1s linear infinite;',
      '}',
      // Bug active pulse - scale + shadow throb
      // Agent session busy: an agent-hue halo breathes outside the shield.
      '@keyframes __devtool-active-pulse {',
      '  0%, 100% { box-shadow: 0 0 0 1px ' + AV.shieldOuter + ', 0 0 0 3px ' + AV.agentBg + ', ' + AV.elev3 + '; }',
      '  50% { box-shadow: 0 0 0 1px ' + AV.shieldOuter + ', 0 0 0 7px ' + AV.agentBg + ', ' + AV.elev3 + '; }',
      '}',
      '.__devtool-bug-active {',
      // Toggled via setActivityState(true/false); removed when idle so the
      // bug bug does not keep a compositor layer around when not pulsing.
      '  will-change: transform;',
      '  animation: __devtool-active-pulse 2s ease-in-out infinite !important;',
      '}',
      // Activity ripples - sonar-style expanding rings emitted while active
      '@keyframes __devtool-ripple-out {',
      '  0% { transform: scale(1); opacity: 0.55; }',
      '  100% { transform: scale(2.1); opacity: 0; }',
      '}',
      '.__devtool-ripple-active-1 {',
      '  will-change: transform, opacity;',
      '  animation: __devtool-ripple-out 1.8s cubic-bezier(0.25, 0.6, 0.4, 1) infinite;',
      '}',
      '.__devtool-ripple-active-2 {',
      '  will-change: transform, opacity;',
      '  animation: __devtool-ripple-out 1.8s cubic-bezier(0.25, 0.6, 0.4, 1) 0.9s infinite;',
      '}',
      // One-shot traffic ping - a quick ripple when proxied requests flow
      '@keyframes __devtool-traffic-ping {',
      '  0% { transform: scale(1); opacity: 0.5; border-color: ' + TOKENS.colors.primary + '; }',
      '  100% { transform: scale(1.9); opacity: 0; border-color: ' + TOKENS.colors.primary + '; }',
      '}',
      '.__devtool-traffic-ping {',
      '  animation: __devtool-traffic-ping 0.7s ease-out 1;',
      '}',
      // Chaos storm ring - counter-rotating dashed ring with electric flicker
      '@keyframes __devtool-chaos-spin {',
      '  0% { transform: rotate(0deg); }',
      '  100% { transform: rotate(-360deg); }',
      '}',
      '@keyframes __devtool-chaos-flicker {',
      '  0%, 100% { box-shadow: 0 0 12px rgba(168,85,247,0.45); border-color: ' + TOKENS.colors.chaos + '; }',
      '  30% { box-shadow: 0 0 22px rgba(124,58,237,0.7); border-color: ' + TOKENS.colors.chaosDeep + '; }',
      '  55% { box-shadow: 0 0 14px rgba(236,72,153,0.5); border-color: #ec4899; }',
      '  80% { box-shadow: 0 0 26px rgba(168,85,247,0.65); border-color: ' + TOKENS.colors.chaos + '; }',
      '}',
      '.__devtool-chaos-active {',
      '  will-change: transform;',
      '  animation: __devtool-chaos-spin 6s linear infinite, __devtool-chaos-flicker 2.2s ease-in-out infinite;',
      '}',
      // Chaos badge wobble - the storm marker sways like weather
      '@keyframes __devtool-chaos-wobble {',
      '  0%, 100% { transform: rotate(-8deg) scale(1); }',
      '  50% { transform: rotate(8deg) scale(1.12); }',
      '}',
      // Open-incident count: top-right of the bug, kit tone colours, a
      // shield ring so it reads on any page.
      '.__devtool-incident-badge { position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box;' +
        ' display: inline-flex; align-items: center; justify-content: center; border-radius: 9px; pointer-events: none;' +
        ' font: 700 11px/18px ' + ((window.__devtoolTokens && window.__devtoolTokens.font.sans) || 'system-ui, sans-serif') + '; font-variant-numeric: tabular-nums;' +
        ' color: ' + (AV.onTone || '#fff') + '; background: ' + (AV.dangerFg || '#dc2626') + '; box-shadow: 0 0 0 2px ' + (AV.surfaceInset || '#fff') + ', 0 0 0 3px ' + AV.shieldOuter + '; }',
      '.__devtool-incident-badge[hidden] { display: none; }',
      '.__devtool-incident-badge[data-tone="chaos"] { background: ' + (AV.chaosFg || '#c026d3') + '; }',
      '.__devtool-incident-badge[data-tone="agent"] { background: ' + (AV.agentFg || '#0891b2') + '; }',
      '.__devtool-chaos-badge-on {',
      '  animation: __devtool-chaos-wobble 1.6s ease-in-out infinite;',
      '}',
      // Disconnected - bug desaturates and dims, dot blinks urgently
      '.__devtool-disconnected {',
      '  filter: grayscale(0.75) brightness(0.85);',
      '  transition: filter 0.4s ease;',
      '}',
      // Disconnected: urgent blink, and it stays inside the dim intensity band
      // this state owns (base opacity 0.6) so motion and intensity agree.
      '@keyframes __devtool-dot-blink {',
      '  0%, 100% { opacity: 0.6; transform: scale(1); }',
      '  50% { opacity: 0.18; transform: scale(0.82); }',
      '}',
      '.__devtool-dot-lost {',
      '  animation: __devtool-dot-blink 0.9s ease-in-out infinite;',
      '}',
      // Reconnecting: slower, gentler pulse in the mid intensity band, so
      // "still trying" is never mistaken for "gave up".
      '@keyframes __devtool-dot-retry-pulse {',
      '  0%, 100% { opacity: 0.82; transform: scale(1); }',
      '  50% { opacity: 0.5; transform: scale(0.94); }',
      '}',
      '.__devtool-dot-retry {',
      '  animation: __devtool-dot-retry-pulse 1.8s ease-in-out infinite;',
      '}',
      // Under prefers-reduced-motion the states must still be distinguishable,
      // so drop the animation and pin each band's static intensity instead.
      '@media (prefers-reduced-motion: reduce) {',
      '  .__devtool-dot-lost { animation: none; opacity: 0.6; }',
      '  .__devtool-dot-retry { animation: none; opacity: 0.82; }',
      '}',
      // Reconnected - one-shot green shockwave + dot pop
      '@keyframes __devtool-reconnect-flash {',
      '  0% { box-shadow: 0 10px 40px rgba(0,0,0,0.15), 0 0 0 0 rgba(34,197,94,0.65); }',
      '  100% { box-shadow: 0 10px 40px rgba(0,0,0,0.15), 0 0 0 22px rgba(34,197,94,0); }',
      '}',
      '.__devtool-reconnect-flash {',
      '  animation: __devtool-reconnect-flash 0.8s ease-out 1;',
      '}',
      '@keyframes __devtool-dot-pop {',
      '  0% { transform: scale(1); }',
      '  45% { transform: scale(1.65); }',
      '  100% { transform: scale(1); }',
      '}',
      '.__devtool-dot-pop {',
      '  animation: __devtool-dot-pop 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) 1;',
      '}',
      // Output preview throbber - live spinner line, pulses while updating
      '@keyframes __devtool-throbber-pulse {',
      '  0%, 100% { opacity: 1; }',
      '  50% { opacity: 0.55; }',
      '}',
      '.__devtool-throbber-live {',
      '  animation: __devtool-throbber-pulse 1.2s ease-in-out infinite;',
      '}'
    ].join('\n');
    // Append to the shadow root (if active) so the keyframes/classes apply
    // to the indicator UI inside the shadow boundary. Falls back to
    // document.head when the UI mounts on document.body.
    styleTarget().appendChild(style);
  }

  // Set activity state (called when AI tool becomes active/idle)
  function setActivityState(isActive) {
    state.isActive = isActive;
    var ring = getInMount('__devtool-activity-ring');
    var bug = state.bug;
    var ripple1 = getInMount('__devtool-ripple-1');
    var ripple2 = getInMount('__devtool-ripple-2');

    if (isActive) {
      if (bug) {
        bug.classList.remove('__devtool-breathe');
        bug.classList.add('__devtool-bug-active');
      }
      if (ring) {
        ring.classList.add('__devtool-active');
        ring.style.opacity = '1';
      }
      if (ripple1) ripple1.classList.add('__devtool-ripple-active-1');
      if (ripple2) ripple2.classList.add('__devtool-ripple-active-2');
    } else {
      if (bug) {
        bug.classList.remove('__devtool-bug-active');
        bug.classList.add('__devtool-breathe');
      }
      if (ring) {
        ring.classList.remove('__devtool-active');
        ring.style.opacity = '0';
      }
      if (ripple1) ripple1.classList.remove('__devtool-ripple-active-1');
      if (ripple2) ripple2.classList.remove('__devtool-ripple-active-2');
      hideOutputPreview();
    }
  }

  // Toggle the chaos-mode visuals on the bug: counter-rotating dashed storm
  // ring with electric flicker plus a wobbling storm badge. Driven by
  // chaos_state pushes, so MCP/hub changes light it up too.
  function setChaosIndicator(enabled) {
    var ring = getInMount('__devtool-chaos-ring');
    var badge = getInMount('__devtool-chaos-badge');

    if (ring) {
      if (enabled) {
        ring.classList.add('__devtool-chaos-active');
        ring.style.opacity = '1';
      } else {
        ring.classList.remove('__devtool-chaos-active');
        ring.style.opacity = '0';
      }
    }
    if (badge) {
      badge.style.display = enabled ? 'flex' : 'none';
      if (enabled) badge.classList.add('__devtool-chaos-badge-on');
      else badge.classList.remove('__devtool-chaos-badge-on');
    }
  }

  // One-shot traffic ping: quick indigo ripple when proxied requests flow.
  // Reuses ripple-1 only when the sustained activity animation isn't running.
  var trafficPingArmed = true;
  function fireTrafficPing() {
    if (state.isActive || !trafficPingArmed) return;
    var ripple = getInMount('__devtool-ripple-1');
    if (!ripple) return;
    trafficPingArmed = false;
    ripple.classList.add('__devtool-traffic-ping');
    setTimeout(function() {
      ripple.classList.remove('__devtool-traffic-ping');
      trafficPingArmed = true;
    }, 750);
  }

  // Panel stylesheet: header, tab strip, composer, menus, dock/float/popover
  // chrome, and the resize handle. Lives in the mount root beside the panel.
  // Rules here (not inline cssText) so :hover, :focus-visible and [data-dock]
  // variants work. Colours are var() references (see indicator-styles.js), so
  // a scheme change re-themes these rules without rebuilding them.
  function injectPanelStyles() {
    if (getInMount('__devtool-panel-style')) return;

    var c = TOKENS.colors;
    var KV = (window.__devtoolTokens && window.__devtoolTokens.vars) || { shieldInner: c.border, shieldOuter: 'transparent' };
    var KF = (window.__devtoolTokens && window.__devtoolTokens.font) || { sans: 'system-ui, sans-serif', mono: 'monospace' };
    var tint = 'color-mix(in srgb, ' + c.primary + ' 14%, transparent)';
    var hover = 'color-mix(in srgb, ' + c.text + ' 8%, transparent)';
    var style = document.createElement('style');
    style.id = '__devtool-panel-style';
    style.textContent = [
      '#__devtool-panel { container-type: inline-size; container-name: devtool-panel; }',
      '#__devtool-panel:focus { outline: none; }',
      '#__devtool-panel[data-dock="left"] { border-right: 1px solid ' + c.border + '; }',
      '#__devtool-panel[data-dock="right"] { border-left: 1px solid ' + c.border + '; }',
      '#__devtool-panel[data-dock="left"], #__devtool-panel[data-dock="right"] { border-radius: 0; box-shadow: ' + TOKENS.shadow.md + '; }',
      '#__devtool-panel[data-dock="float"], #__devtool-panel[data-dock="pop"] { border: 1px solid ' + KV.shieldInner + '; border-radius: ' + TOKENS.radius.lg + ';',
      '  box-shadow: 0 0 0 1px ' + KV.shieldOuter + ', 0 24px 56px -12px rgba(0,0,0,0.45), 0 8px 20px -8px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.06); }',
      '#__devtool-panel[data-dock="pop"][data-pop-side="above"] { transform-origin: bottom left; }',
      '#__devtool-panel[data-dock="pop"][data-pop-side="below"] { transform-origin: top left; }',
      '#__devtool-panel[data-dock="pop"] .__devtool-panel-resize { display: none; }',
      // Header: one row — title, tab strip, layout menu, close. The bar
      // (minus its buttons) is the drag handle.
      '.__devtool-panel-header {',
      '  display: flex; align-items: center; gap: 6px; flex: 0 0 auto; position: relative;',
      '  padding: 6px 6px 6px 12px; min-height: 44px; box-sizing: border-box;',
      '  border-bottom: 1px solid ' + c.border + ';',
      '  cursor: grab; user-select: none; touch-action: none;',
      '}',
      '#__devtool-panel[data-dock="float"] .__devtool-panel-header, #__devtool-panel[data-dock="pop"] .__devtool-panel-header { border-radius: ' + TOKENS.radius.lg + ' ' + TOKENS.radius.lg + ' 0 0; }',
      '.__devtool-panel-title { flex: 0 0 auto; display: flex; align-items: center; gap: 7px;',
      '  font-size: 14px; font-weight: 650; letter-spacing: -0.01em; color: ' + c.text + '; white-space: nowrap; margin-right: 4px;',
      '  padding-right: 10px; border-right: 1px solid ' + (KV.hairline || c.border) + '; }',
      '.__devtool-panel-mark { display: inline-flex; color: ' + (KV.accentFg || c.primary) + '; }',
      '.__devtool-panel-mark svg { width: 16px; height: 16px; }',
      '.__devtool-panel-spacer { flex: 1 1 auto; min-width: 0; }',
      '.__devtool-icon-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 30px; height: 30px; padding: 0;',
      '  border: none; border-radius: 7px; background: transparent; color: ' + c.textMuted + '; cursor: pointer; flex: 0 0 auto; font: inherit; font-size: 13px; }',
      '.__devtool-icon-btn:hover { background: ' + hover + '; color: ' + c.text + '; }',
      '.__devtool-icon-btn[aria-pressed="true"], .__devtool-icon-btn[aria-expanded="true"] { background: ' + tint + '; color: ' + c.primary + '; }',
      '.__devtool-icon-btn:focus-visible, .__devtool-tab:focus-visible, .__devtool-tool-btn:focus-visible, .__devtool-send:focus-visible { outline: 2px solid ' + c.primary + '; outline-offset: 1px; }',
      // Header dropdowns (More views, Panel position, Tools).
      '.__devtool-hmenu { position: relative; display: inline-flex; flex: 0 0 auto; }',
      '.__devtool-hmenu-pop { position: absolute; top: calc(100% + 6px); right: 0; z-index: 3; min-width: 168px; padding: 4px;',
      '  display: flex; flex-direction: column; gap: 2px; box-sizing: border-box;',
      '  background: ' + c.surface + '; border: 1px solid ' + c.border + '; border-radius: ' + TOKENS.radius.md + ';',
      '  box-shadow: 0 12px 32px -8px rgba(0,0,0,0.4); cursor: default; }',
      '.__devtool-hmenu-pop[hidden] { display: none; }',
      '.__devtool-tab-more .__devtool-hmenu-pop { left: 0; right: auto; }',
      '.__devtool-hmenu-pop .__devtool-tab, .__devtool-hmenu-pop .__devtool-icon-btn, .__devtool-hmenu-pop .__devtool-tool-btn {',
      '  justify-content: flex-start; width: 100%; height: auto; padding: 7px 10px; border: none; text-align: left; }',
      '.__devtool-layout-menu .__devtool-mode-switch { display: flex; flex-direction: column; gap: 2px; }',
      // Tabs: one compact strip in the header.
      '.__devtool-tab-bar { display: flex; align-items: center; gap: 2px; min-width: 0; flex: 0 1 auto; }',
      '.__devtool-tab { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-width: 0;',
      '  padding: 6px 9px; border: none; border-radius: 7px; background: transparent;',
      '  font-family: inherit; font-size: 13px; font-weight: 550; line-height: 1.2; color: ' + c.textMuted + '; cursor: pointer; white-space: nowrap;',
      '  transition: ' + IND_MOTION.transition('color 0.15s ease, background 0.15s ease') + '; }',
      '.__devtool-tab[hidden] { display: none; }',
      '.__devtool-tab:hover { color: ' + c.text + '; background: ' + hover + '; }',
      '.__devtool-tab[aria-selected="true"] { color: ' + c.text + '; background: ' + tint + '; }',
      '.__devtool-tab svg { flex: 0 0 auto; opacity: 0.7; }',
      // In a short panel the conversation gives up its height first and
      // scrolls on its own. A card that still does not fit scrolls under its
      // bar, so Inspect and Send stay in view.
      '#__devtool-tab-content[data-tab="compose"] { display: flex; flex-direction: column; }',
      '.__devtool-compose { display: flex; flex-direction: column; flex: 0 1 auto; min-height: 0; }',
      '.__devtool-compose > .__devtool-thread { flex: 0 1 auto; min-height: 0; }',
      '.__devtool-compose > #__devtool-card { flex: 0 0 auto; }',
      '.__devtool-compose-bar { position: sticky; bottom: 0; z-index: 1; background: ' + (KV.surfaceInset || c.surface) + '; }',
      // Composer: the message card is the hero; capture actions and Send
      // sit in its bottom bar, the rest behind Tools.
      // Wraps rather than clipping: Send must never be pushed out of view.
      '.__devtool-compose-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 4px 8px 8px; }',
      '.__devtool-compose-bar .__devtool-tool-btn { width: auto; padding: 5px 7px; gap: 5px; }',
      '.__devtool-compose-bar .__devtool-tool-btn:hover { background: ' + hover + '; color: ' + c.text + '; border-color: transparent; }',
      '.__devtool-compose-bar .__devtool-hmenu-pop { top: auto; bottom: calc(100% + 6px); left: 0; right: auto; min-width: 190px; }',
      '.__devtool-compose-bar .__devtool-hmenu-pop .__devtool-dropdown { width: 100%; }',
      '.__devtool-compose-spacer { flex: 1 1 auto; }',
      '.__devtool-send-hint { font-size: 12px; color: ' + c.textMuted + '; margin-right: 4px; white-space: nowrap; }',
      '@container devtool-panel (max-width: 470px) { .__devtool-send-hint { display: none; } }',
      // A narrow panel (the 440px pop, or a persona chip in the header) cannot
      // fit the title word and three padded tabs: the tabs shrank below their
      // labels and the words ran into each other. Keep the mark, tighten the
      // strip, never shrink a tab below its label, and let the persona chip
      // give way instead (its label ellipsizes; its tooltip keeps the email).
      '@container devtool-panel (max-width: 520px) { .__devtool-panel-title > span:last-child { display: none; }',
      '  .__devtool-panel-title { margin-right: 0; padding-right: 8px; } .__devtool-panel-header { gap: 4px; }',
      '  .__devtool-tab { padding: 6px 5px; font-size: 12px; } }',
      '.__devtool-tab-bar > .__devtool-tab, .__devtool-tab-more > .__devtool-tab { flex-shrink: 0; }',
      '.__devtool-panel-header > .__devtool-persona { min-width: 0; flex: 0 1 auto; }',
      '.__devtool-persona-button { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }',
      // Tools is icon-only in the bar (its name is its tooltip and label) so
      // the three capture pills and Send share one row.
      '.__devtool-tools-btn span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }',
      '.__devtool-send { margin-left: auto; }',
      '.__devtool-send[aria-disabled="true"] { opacity: 0.45; cursor: default; filter: none; }',
      // Errors tab: Incidents section (agent-loop's incidents()).
      '.__devtool-incidents { margin: 0 0 16px; }',
      '.__devtool-incidents[hidden] { display: none; }',
      '.__devtool-incidents-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }',
      '.__devtool-incidents-title { font: 600 14px/20px ' + KF.sans + '; color: ' + c.text + '; }',
      '.__devtool-incidents-count { font: 450 13px/18px ' + KF.sans + '; color: ' + c.textMuted + '; font-variant-numeric: tabular-nums; }',
      '.__devtool-incident-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }',
      '.__devtool-incident { position: relative; padding: 10px 12px 10px 14px; border-radius: 10px; cursor: pointer; background: ' + (KV.surfaceInset || c.surfaceAlt) + '; border: 1px solid ' + (KV.hairline || c.border) + '; outline: none; }',
      '.__devtool-incident::before { content: ""; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 3px 3px 0; background: ' + (KV.dangerFg || '#dc2626') + '; }',
      '.__devtool-incident[data-tone="warning"]::before { background: ' + (KV.warningFg || '#d97706') + '; }',
      '.__devtool-incident[data-tone="chaos"]::before { background: ' + (KV.chaosFg || '#c026d3') + '; }',
      '.__devtool-incident[data-tone="agent"]::before { background: ' + (KV.agentFg || '#0891b2') + '; }',
      '.__devtool-incident[data-tone="success"]::before { background: ' + (KV.successFg || '#16a34a') + '; }',
      '.__devtool-incident:hover { border-color: ' + (KV.border || c.border) + '; }',
      '.__devtool-incident:focus-visible, .__devtool-incident[data-selected="true"] { border-color: ' + (KV.accentBorder || c.active) + '; box-shadow: 0 0 0 3px ' + (KV.accentBg || 'transparent') + '; }',
      '.__devtool-incident-top { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }',
      '.__devtool-incident-time { margin-left: auto; font: 450 12px/16px ' + KF.sans + '; color: ' + c.textMuted + '; font-variant-numeric: tabular-nums; }',
      '.__devtool-incident-title { font: 600 14px/20px ' + KF.sans + '; color: ' + c.text + '; overflow-wrap: anywhere; }',
      '.__devtool-incident-detail { margin-top: 2px; font: 450 12px/18px ' + KF.mono + '; color: ' + c.textMuted + '; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }',
      '.__devtool-incident-stepper { margin-top: 8px; }',
      '.__devtool-incident-ring { margin-top: 6px; font: 450 12px/16px ' + KF.sans + '; color: ' + c.textMuted + '; }',
      '.__devtool-incident-ring[hidden] { display: none; }',
      '.__devtool-scope { display: flex; align-items: center; gap: 6px; padding: 9px 14px 0; font-size: 12px; line-height: 16px; font-weight: 600; letter-spacing: 0.02em; color: ' + c.textMuted + '; }',
      '.__devtool-scope[hidden] { display: none; }',
      '.__devtool-scope-path { font: 450 12px/16px ' + ((window.__devtoolTokens && window.__devtoolTokens.font.mono) || 'monospace') + '; letter-spacing: 0; color: ' + c.text + '; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }',
      '.__devtool-send:hover { filter: brightness(1.08); }',
      '.__devtool-send:active { transform: translateY(1px); }',
      // Resize handle: inner edge of a docked drawer, corner of a float window.
      '.__devtool-panel-resize { position: absolute; z-index: 1; touch-action: none; }',
      '#__devtool-panel[data-dock="left"] .__devtool-panel-resize { top: 0; bottom: 0; right: -4px; width: 8px; cursor: ew-resize; }',
      '#__devtool-panel[data-dock="right"] .__devtool-panel-resize { top: 0; bottom: 0; left: -4px; width: 8px; cursor: ew-resize; }',
      '#__devtool-panel[data-dock="left"] .__devtool-panel-resize:hover, #__devtool-panel[data-dock="right"] .__devtool-panel-resize:hover {',
      '  background: linear-gradient(to right, transparent 3px, ' + c.primary + ' 3px, ' + c.primary + ' 5px, transparent 5px); }',
      '#__devtool-panel[data-dock="float"] .__devtool-panel-resize { right: 2px; bottom: 2px; width: 14px; height: 14px; cursor: nwse-resize;',
      '  background: linear-gradient(135deg, transparent 50%, ' + c.border + ' 50%, ' + c.border + ' 60%, transparent 60%, transparent 75%, ' + c.border + ' 75%, ' + c.border + ' 85%, transparent 85%); }',
      // Receipt pill beside the bug: same dot language as the thread.
      // Activity capsule: the compact kit stepper in one line; the verified
      // stage gets a success ring.
      '#__devtool-receipt-pill .__devtool-receipt-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '#__devtool-receipt-pill .agnt-stepper { margin: 0; padding: 0; background: none; border: 0; }',
      '#__devtool-receipt-pill .agnt-stepper .agnt-step { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '#__devtool-receipt-pill[data-stage="verified"] { border-color: ' + (KV.successBorder || c.success) + ' !important; box-shadow: 0 0 0 1px ' + (KV.success || c.success) + ', 0 0 0 4px ' + (KV.successBg || 'transparent') + ', ' + (KV.elev3 || TOKENS.shadow.lg) + ' !important; }',
      '#__devtool-receipt-pill[data-state="bad"] { border-color: ' + (KV.dangerBorder || c.error) + ' !important; }',
      '#__devtool-receipt-pill:hover { filter: brightness(1.06); }',
      // Drop target shown while a dragged window is over a side edge.
      '.__devtool-snap-hint { position: fixed; top: 0; bottom: 0; display: none; pointer-events: none; z-index: ' + IND_Z.panel + ';',
      '  background: ' + tint + '; border: 2px dashed ' + c.primary + '; box-sizing: border-box; }'
    ].concat(thread.cssRules()).join('\n');
    styleTarget().appendChild(style);
  }

  // Inject CSS rules for the audit mega menu popover's fade/translate
  // transition. The native Popover API ties visibility to the :popover-open
  // pseudo-class and the `display`/`overlay` properties — both of which are
  // discrete (not animatable) by default, so the menu would pop in/out
  // instantly without the transition rules below. `allow-discrete` opts into
  // animating the discrete transitions, and `@starting-style` provides the
  // "from" state for the initial open so the fade-in actually happens
  // instead of starting at the "to" state.
  //
  // The `[popover]#__devtool-audit-menu` selector works even when the menu
  // is inside a shadow root because both the `popover` attribute and the id
  // are on the same element; the selector does not cross the shadow
  // boundary, it only matches inside the styleTarget() tree.
  function injectAuditMenuStyles() {
    if (getInMount('__devtool-audit-menu-style')) return;
    // Feature gate: no-op for browsers without popover support so the
    // rules don't leak onto legacy-path elements that toggle visibility
    // via inline cssText.
    if (!(typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype)) return;

    // Progressive enhancement: CSS Anchor Positioning API.
    // When supported (Chrome 125+, Edge 125+), the browser places the
    // popover directly relative to the audit button without any JS
    // layout reads — no rAF dance, no resize listener, no upper-left
    // corner flash on first open. The `position-try-fallbacks` value
    // makes the browser flip block/inline direction automatically if
    // there's not enough room in the preferred slot.
    //
    // Feature detection uses CSS.supports() which returns true only on
    // engines that have shipped the property, so legacy browsers receive
    // no anchor rules at all and keep the JS fallback path.
    var supportsAnchor =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('anchor-name: --x') &&
      CSS.supports('position-anchor: --x');

    var rules = [
      '[popover]#__devtool-audit-menu {',
      '  opacity: 0;',
      '  transform: translateY(4px);',
      '  pointer-events: none;',
      '  transition: opacity 0.15s ease, transform 0.15s ease, overlay 0.15s allow-discrete, display 0.15s allow-discrete;',
      '}',
      '[popover]#__devtool-audit-menu:popover-open {',
      '  opacity: 1;',
      '  transform: translateY(0);',
      '  pointer-events: auto;',
      '}',
      '@starting-style {',
      '  [popover]#__devtool-audit-menu:popover-open {',
      '    opacity: 0;',
      '    transform: translateY(4px);',
      '  }',
      '}'
    ];

    if (supportsAnchor) {
      // Modern path: declare the anchor on the button, anchor the menu
      // to the button's bottom-left, and let the browser flip sides if
      // the preferred slot overflows the viewport. No JS positioning.
      //
      // The explicit `top`/`left` here override the empty-string auto
      // values that would otherwise leave the popover at the containing
      // block origin (viewport 0,0) — that was the upper-left-corner
      // bug on the pre-anchor rAF path.
      rules.push('#__devtool-audit-btn {');
      rules.push('  anchor-name: --devtool-audit-anchor;');
      rules.push('}');
      // position-area makes the menu's containing block the free space on
      // that side of the button, so max-height: 100% caps the menu to the
      // room actually there; most-block-size picks whichever side (below
      // or above, either inline direction) has the most room. Without the
      // cap a tall menu under a low button (a wrapped composer bar at
      // 150% zoom) overflowed both the preferred and the flipped slot.
      var supportsArea = CSS.supports('position-area: block-end span-inline-end');
      if (!supportsArea) {
        // Anchor positioning without position-area (Chrome 125-128): the
        // older anchor() placement with the inline/block flips.
        rules.push('[popover]#__devtool-audit-menu {');
        rules.push('  position-anchor: --devtool-audit-anchor;');
        rules.push('  top: anchor(bottom);');
        rules.push('  left: anchor(left);');
        rules.push('  position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;');
        rules.push('  max-height: calc(100vh - 16px);');
        rules.push('  box-sizing: border-box;');
        rules.push('  overflow-y: auto;');
        rules.push('}');
      } else {
      rules.push('[popover]#__devtool-audit-menu {');
      rules.push('  position-anchor: --devtool-audit-anchor;');
      rules.push('  position-area: block-end span-inline-end;');
      rules.push('  position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;');
      rules.push('  position-try-order: most-block-size;');
      rules.push('  max-height: 100%;');
      // The cap includes the border and padding, or they spill past it.
      rules.push('  box-sizing: border-box;');
      rules.push('  overflow-y: auto;');
      rules.push('  margin: 0;');
      rules.push('}');
      }
    }

    var style = document.createElement('style');
    style.id = '__devtool-audit-menu-style';
    style.textContent = rules.join('\n');
    styleTarget().appendChild(style);
  }

  function createPanel() {
    injectPanelStyles();

    var panel = document.createElement('div');
    panel.id = '__devtool-panel';
    panel.style.cssText = STYLES.panel;
    panel.style.display = 'none';
    panel.style.opacity = '0';
    panel.style.transform = panelLayout.closedTransform();

    // One header row: title, tabs, layout menu, close.
    var header = createPanelHeader();
    panel.appendChild(header);

    var tabContent = document.createElement('div');
    tabContent.id = '__devtool-tab-content';
    tabContent.style.cssText = STYLES.tabContent;
    panel.appendChild(tabContent);

    state.panel = panel;
    state.container.appendChild(panel);
    panelLayout.attach(panel, header);

    try {
      var savedTab = localStorage.getItem('__devtool_active_tab');
      if (savedTab && TAB_IDS.indexOf(savedTab) >= 0) {
        state.activeTab = savedTab;
      }
    } catch (e) {
      // Ignore localStorage errors
    }

    switchTab(state.activeTab);
  }

  // Panel header — a single row: title (also the drag handle for detach /
  // move / re-dock), the tab strip, persona chip, the layout menu, close.
  function createPanelHeader() {
    var header = document.createElement('div');
    header.className = '__devtool-panel-header';
    header.title = 'Drag to move or detach';

    var title = document.createElement('div');
    title.className = '__devtool-panel-title';
    title.innerHTML = '<span class="__devtool-panel-mark" aria-hidden="true">' + ICONS.logo + '</span><span>agnt</span>';
    header.appendChild(title);

    header.appendChild(createTabBar());

    var spacer = document.createElement('div');
    spacer.className = '__devtool-panel-spacer';
    header.appendChild(spacer);

    // Dev OIDC persona chip (persona-chip.js). It renders nothing when the
    // project declares no dev-oidc block.
    if (window.__devtool_personaChip) {
      header.appendChild(window.__devtool_personaChip.create());
    }

    header.appendChild(createLayoutMenu());

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = '__devtool-icon-btn';
    closeBtn.innerHTML = ICONS.close;
    closeBtn.setAttribute('aria-label', 'Close panel');
    closeBtn.title = 'Close panel (Ctrl+Y)';
    closeBtn.onclick = function(e) { e.stopPropagation(); togglePanel(false); };
    header.appendChild(closeBtn);

    if (typeof ResizeObserver === 'function') new ResizeObserver(fitTabs).observe(header);
    return header;
  }

  // A small menu button in the header; the panel-position buttons
  // (popover / dock left / dock right / float) live in its dropdown.
  function createLayoutMenu() {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-hmenu';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-icon-btn __devtool-layout-btn';
    btn.innerHTML = ICONS.layout;
    btn.setAttribute('aria-label', 'Panel position');
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.title = 'Panel position';
    var menu = document.createElement('div');
    menu.className = '__devtool-hmenu-pop __devtool-layout-menu';
    menu.hidden = true;
    var sw = panelLayout.createModeSwitch();
    // Each position button carries its name beside the icon in the menu.
    Array.prototype.forEach.call(sw.querySelectorAll('button'), function(b) {
      var label = document.createElement('span');
      label.textContent = b.getAttribute('aria-label');
      b.appendChild(label);
      b.addEventListener('click', function() { setHeaderMenu(menu, btn, false); });
    });
    menu.appendChild(sw);
    btn.onclick = function(e) { e.stopPropagation(); setHeaderMenu(menu, btn, menu.hidden); };
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  // Opens or closes one header dropdown; opening one closes the others.
  function setHeaderMenu(menu, btn, open) {
    if (open) closeHeaderMenus(menu);
    if (open) showHeaderMenu(menu, btn); else hideHeaderMenu(menu);
    btn.setAttribute('aria-expanded', String(!!open));
  }

  // A dropdown opens in the browser's top layer (a manual popover), placed
  // beside its button. The message card and the tab content both clip their
  // overflow, so an absolutely positioned menu lost every entry that did not
  // fit inside the card. Without popover support it stays absolute.
  function showHeaderMenu(menu, btn) {
    menu.hidden = false;
    if (typeof menu.showPopover !== 'function') return;
    menu.setAttribute('popover', 'manual');
    try { menu.showPopover(); } catch (e) { menu.removeAttribute('popover'); return; }
    placeHeaderMenu(menu, btn);
  }

  function hideHeaderMenu(menu) {
    menu.hidden = true;
    if (!menu.hasAttribute('popover')) return;
    try { menu.hidePopover(); } catch (e) { /* already closed, or detached */ }
  }

  // placeHeaderMenu opens the composer's menu upward and the header's menus
  // downward, takes the other side when that one is too small, and keeps the
  // whole menu inside the viewport.
  function placeHeaderMenu(menu, btn) {
    var edge = 8, gap = 6;
    var z = cssZoom(menu);
    var st = menu.style;
    st.position = 'fixed';
    st.margin = '0';
    st.right = 'auto';
    st.bottom = 'auto';
    st.maxHeight = (window.innerHeight - 2 * edge) / z + 'px';
    st.overflowY = 'auto';
    // Measured in window pixels; written back in the menu's own, which CSS
    // zoom on the page (or an ancestor) scales again.
    var b = btn.getBoundingClientRect();
    var mr = menu.getBoundingClientRect();
    var w = mr.width, h = mr.height;
    var above = b.top - gap - h;
    var below = b.bottom + gap;
    var up = !!btn.closest('.__devtool-compose-bar');
    if (up && above < edge) up = false;
    else if (!up && below + h > window.innerHeight - edge && above >= edge) up = true;
    var top = Math.min(up ? above : below, window.innerHeight - edge - h);
    var left = menu.classList.contains('__devtool-layout-menu') ? b.right - w : b.left;
    left = Math.min(left, window.innerWidth - edge - w);
    st.top = Math.max(edge, top) / z + 'px';
    st.left = Math.max(edge, left) / z + 'px';
  }

  // cssZoom is the CSS zoom el is drawn at (1 where the browser cannot say).
  function cssZoom(el) {
    var z = el && el.currentCSSZoom;
    return typeof z === 'number' && z > 0 ? z : 1;
  }

  // An open dropdown follows its button when the window or the panel moves it.
  function replaceOpenHeaderMenus() {
    if (!state.panel) return;
    Array.prototype.forEach.call(state.panel.querySelectorAll('.__devtool-hmenu-pop[popover]'), function(m) {
      var btn = m.parentNode && m.parentNode.querySelector('button');
      if (!m.hidden && btn) placeHeaderMenu(m, btn);
    });
  }

  // Message first: the composer is the panel's job. Errors and Network carry
  // live badges; the rest sit behind "More".
  var TABS = [
    { id: 'compose', label: 'Message', title: 'Send message to your AI', primary: true },
    { id: 'errors', label: 'Errors', title: 'JavaScript errors', primary: true },
    { id: 'network', label: 'Network', title: 'Network requests', primary: true },
    // Shown only while the project's outbox is on (outbox.js).
    { id: 'outbox', label: 'Outbox', title: 'Email and notifications your app sent', primary: true, when: outboxActive },
    // Shown only while the project has a mocks block (mocks.js).
    { id: 'mocks', label: 'Mocks', title: 'Calls your app made to mock services', primary: true, when: mocksActive },
    { id: 'overview', label: 'Overview', title: 'Page overview' },
    { id: 'performance', label: 'Perf', title: 'Performance metrics' },
    { id: 'interactions', label: 'Interact', title: 'User interactions' },
    { id: 'history', label: 'History', title: 'Event history' },
    { id: 'chaos', label: 'Chaos', title: 'Chaos engineering — failure injection' },
    { id: 'structure', label: 'Structure', title: 'Page structure — container boxes, positioning and stacking contexts, overlaps' }
  ];
  function outboxActive() {
    return !!(window.__devtool_outbox && window.__devtool_outbox.state().active);
  }

  // The tab comes and goes with the project's outbox block.
  function syncOutboxTab(e) {
    var tab = getInMount('__devtool-tab-outbox');
    if (tab) tab.hidden = !outboxActive();
    if (state.activeTab === 'outbox' && !outboxActive()) switchTab('compose');
    if (!state.panel) return;
    updateTabBadges();
    if (e && e.detail && e.detail.arrived && !state.isExpanded) showMicroToast('\u2709 Outbox: new message', TOKENS.colors.info);
  }
  document.addEventListener('devtool:outbox', syncOutboxTab);

  function mocksActive() {
    return !!(window.__devtool_mocks && window.__devtool_mocks.state().active);
  }
  document.addEventListener('devtool:mocks', function() {
    var tab = getInMount('__devtool-tab-mocks');
    if (tab) tab.hidden = !mocksActive();
    if (state.activeTab === 'mocks' && !mocksActive()) switchTab('compose');
    if (state.panel) updateTabBadges();
  });

  var TAB_IDS = TABS.map(function(t) { return t.id; });

  function createTabBar() {
    var tabBar = document.createElement('div');
    tabBar.className = '__devtool-tab-bar';
    tabBar.setAttribute('role', 'tablist');

    var moreWrap = document.createElement('div');
    moreWrap.className = '__devtool-hmenu __devtool-tab-more';
    var moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.id = '__devtool-tab-more';
    moreBtn.className = '__devtool-tab';
    moreBtn.setAttribute('aria-haspopup', 'true');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.title = 'More views';
    moreBtn.innerHTML = '<span class="__devtool-tab-more-label">More</span>' + ICONS.chevronDown;
    var moreMenu = document.createElement('div');
    moreMenu.className = '__devtool-hmenu-pop __devtool-tab-more-menu';
    moreMenu.hidden = true;
    moreBtn.onclick = function(e) { e.stopPropagation(); setHeaderMenu(moreMenu, moreBtn, moreMenu.hidden); };

    TABS.forEach(function(tabInfo) {
      var tab = document.createElement('button');
      tab.type = 'button';
      tab.id = '__devtool-tab-' + tabInfo.id;
      tab.className = '__devtool-tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(state.activeTab === tabInfo.id));
      tab.textContent = tabInfo.label;
      tab.title = tabInfo.title;
      if (tabInfo.when) tab.hidden = !tabInfo.when();
      tab.onclick = function() {
        setHeaderMenu(moreMenu, moreBtn, false);
        switchTab(tabInfo.id);
      };
      (tabInfo.primary ? tabBar : moreMenu).appendChild(tab);
    });

    moreWrap.appendChild(moreBtn);
    moreWrap.appendChild(moreMenu);
    tabBar.appendChild(moreWrap);
    return tabBar;
  }

  // Tabs that do not fit the panel's width go behind More, last one first, so
  // no label is drawn over the buttons beside the strip. Runs when a tab or its
  // badge changes and when the panel is resized.
  function fitTabs() {
    var more = getInMount('__devtool-tab-more');
    if (!more) return;
    var wrap = more.parentNode, bar = wrap.parentNode, menu = wrap.querySelector('.__devtool-tab-more-menu');
    if (!menu.hidden) return; // the person is choosing from it
    var focused = bar.getRootNode().activeElement;
    var tabs = TABS.filter(function(t) { return t.primary; }).map(function(t) { return getInMount('__devtool-tab-' + t.id); });
    tabs.forEach(function(tab) { if (tab.parentNode !== bar) bar.insertBefore(tab, wrap); });
    syncMoreTab(state.activeTab);
    var shown = tabs.filter(function(tab) { return !tab.hidden; });
    while (shown.length > 1 && bar.scrollWidth > bar.clientWidth) {
      menu.insertBefore(shown.pop(), menu.firstChild);
      syncMoreTab(state.activeTab);
    }
    if (focused && focused !== bar.getRootNode().activeElement && bar.contains(focused)) (menu.contains(focused) ? more : focused).focus({ preventScroll: true });
  }

  // The More button names the overflow view that is showing, so the header
  // always says where you are.
  function syncMoreTab(tabId) {
    var moreBtn = getInMount('__devtool-tab-more');
    if (!moreBtn) return;
    var info = null;
    for (var i = 0; i < TABS.length; i++) if (TABS[i].id === tabId) info = TABS[i];
    var tab = info && getInMount('__devtool-tab-' + tabId);
    var inMore = !!(tab && tab.parentNode !== moreBtn.parentNode.parentNode);
    var label = moreBtn.querySelector('.__devtool-tab-more-label');
    if (label) label.textContent = inMore ? info.label : 'More';
    moreBtn.setAttribute('aria-selected', String(inMore));
  }

  function switchTab(tabId) {
    // A remembered Outbox tab is not there until the project's outbox is.
    if (tabId === 'outbox' && !outboxActive()) tabId = 'compose';
    if (tabId === 'mocks' && !mocksActive()) tabId = 'compose';
    if (state.activeTab === 'structure' && tabId !== 'structure' && I.leaveStructureTab) I.leaveStructureTab();
    state.activeTab = tabId;

    // Save to localStorage
    try {
      localStorage.setItem('__devtool_active_tab', tabId);
    } catch (e) {
      // Ignore localStorage errors
    }

    TAB_IDS.forEach(function(id) {
      var tab = getInMount('__devtool-tab-' + id);
      if (tab) tab.setAttribute('aria-selected', String(id === tabId));
    });
    syncMoreTab(tabId);

    // Render tab content
    var content = getInMount('__devtool-tab-content');
    if (!content) return;

    content.innerHTML = '';
    if (window.__devtool_outbox) window.__devtool_outbox.unmountTab();
    if (window.__devtool_mocks) window.__devtool_mocks.unmountTab();
    content.style.padding = TOKENS.spacing.lg; // the compose tab tightens it
    content.setAttribute('data-tab', tabId);

    // Refresh data for the tab before rendering
    switch (tabId) {
      case 'overview':
        refreshOverviewData();
        van.add(content, OverviewTabComponent());
        break;
      case 'errors':
        refreshErrorsData();
        content.appendChild(incidentsSection());
        van.add(content, ErrorsTabComponent());
        break;
      case 'network':
        refreshNetworkData();
        van.add(content, NetworkTabComponent());
        break;
      case 'performance':
        refreshPerformanceData();
        van.add(content, PerformanceTabComponent());
        break;
      case 'interactions':
        refreshInteractionsData();
        van.add(content, InteractionsTabComponent());
        break;
      case 'history':
        van.add(content, HistoryTabComponent());
        break;
      case 'chaos':
        refreshChaosData();
        van.add(content, ChaosTabComponent());
        break;
      case 'outbox':
        window.__devtool_outbox.mountTab(content);
        break;
      case 'mocks':
        window.__devtool_mocks.mountTab(content);
        break;
      case 'compose':
        renderComposeTab(content);
        break;
      case 'structure':
        if (I.renderStructureTab) I.renderStructureTab(content);
        break;
    }

    // Start update interval for active tab
    updateTabBadges();
    startTabUpdates();
  }

  // Returns true when a non-empty text selection has at least one endpoint
  // inside the tab content area. The 1s tab refresh writes to reactive stores
  // that VanJS uses to swap whole DOM subtrees inside __devtool-tab-content;
  // a swap mid-selection wipes the user's selection before mouseup fires,
  // making copy/paste from the panel impossible. Skip the data refresh
  // (which is what triggers the swap) while a selection is active. Badge
  // updates outside the content area still run. Selection lookup goes
  // through document first; when the panel lives inside a shadow root and
  // the browser implements ShadowRoot.getSelection (Chromium), we also
  // consult that path so selections fully inside the shadow tree are seen.
  function selectionWithinTabContent() {
    var content = getInMount('__devtool-tab-content');
    if (!content) return false;
    var selections = [];
    try {
      var docSel = document.getSelection && document.getSelection();
      if (docSel) selections.push(docSel);
    } catch (_) { /* getSelection unavailable */ }
    if (isShadowMount()) {
      try {
        var root = mountRoot();
        if (root && typeof root.getSelection === 'function') {
          var shadowSel = root.getSelection();
          if (shadowSel) selections.push(shadowSel);
        }
      } catch (_) { /* ShadowRoot.getSelection unavailable in this engine */ }
    }
    for (var i = 0; i < selections.length; i++) {
      var sel = selections[i];
      if (!sel || sel.isCollapsed) continue;
      var anchor = sel.anchorNode;
      var focus = sel.focusNode;
      if (anchor && content.contains(anchor)) return true;
      if (focus && content.contains(focus)) return true;
    }
    return false;
  }

  function startTabUpdates() {
    // Clear existing interval
    if (state.tabUpdateInterval) {
      clearInterval(state.tabUpdateInterval);
    }

    // Only update if panel is expanded
    if (!state.isExpanded) return;

    // Update every second
    state.tabUpdateInterval = setInterval(function() {
      if (!state.isExpanded) {
        clearInterval(state.tabUpdateInterval);
        state.tabUpdateInterval = null;
        return;
      }

      updateTabBadges();
      // Skip the reactive-store refresh while the user is selecting text in
      // the tab content. Without this gate VanJS swaps DOM nodes under the
      // selection and the browser collapses the range before mouseup, so
      // copy fails. Badges above are out-of-content and safe to update.
      if (selectionWithinTabContent()) return;
      updateActiveTabContent();
    }, 1000);
  }

  function updateTabBadges() {
    // Update error tab badge
    var errorTab = getInMount('__devtool-tab-errors');
    if (errorTab && dvErrors()) {
      var stats = dvErrors().getStats();
      var totalErrors = stats.totalCount;
      updateTabBadge(errorTab, totalErrors, totalErrors > 0 ? 'red' : null);
    }

    // Outbox: how many messages have not been opened
    // Mocks: calls no mock could answer
    var mocksTab = getInMount('__devtool-tab-mocks');
    if (mocksTab) updateTabBadge(mocksTab, mocksActive() ? window.__devtool_mocks.state().unsupported || null : null, null);
    var outboxTab = getInMount('__devtool-tab-outbox');
    if (outboxTab) updateTabBadge(outboxTab, outboxActive() ? window.__devtool_outbox.state().unread : null, null);

    // Update network tab badge
    var networkTab = getInMount('__devtool-tab-network');
    if (networkTab && dvApi()) {
      var failedCalls = dvApi().getFailedCalls().length;
      updateTabBadge(networkTab, failedCalls, failedCalls > 0 ? 'red' : null);
    }

    // Update history tab badge (show count of recent events)
    var historyTab = getInMount('__devtool-tab-history');
    if (historyTab) {
      var recentEvents = store.history.val.filter(function(e) {
        return (Date.now() - e.timestamp) < 30000; // Last 30 seconds
      }).length;
      updateTabBadge(historyTab, recentEvents > 0 ? recentEvents : null, recentEvents > 0 ? null : null);
    }

    // Update chaos tab badge (purple dot while chaos is enabled)
    var chaosTab = getInMount('__devtool-tab-chaos');
    if (chaosTab) {
      var chaosOn = store.chaos.val.enabled;
      updateTabBadge(chaosTab, chaosOn ? '●' : null, chaosOn ? 'purple' : null);
    }
    // Chaos lives behind More: the More button carries its marker too, so
    // "failures are being injected" is visible without opening the menu.
    var moreTab = getInMount('__devtool-tab-more');
    if (moreTab) {
      var chaosLive = store.chaos.val.enabled;
      updateTabBadge(moreTab, chaosLive ? '●' : null, chaosLive ? 'purple' : null);
    }

    // Update performance tab badge
    var perfTab = getInMount('__devtool-tab-performance');
    if (perfTab && dvMutations()) {
      var rateStats = mutationRateStats([5000]);
      if (rateStats[5000]) {
        var rate = rateStats[5000].rate;
        var color = rate > 50 ? 'red' : (rate > 20 ? 'yellow' : 'green');
        updateTabBadge(perfTab, '●', color);
      }
    }
    fitTabs();
  }

  function updateTabBadge(tabElement, content, color) {
    // Remove existing badge
    var existing = tabElement.querySelector('[data-badge]');
    if (existing) {
      existing.remove();
    }

    if (!content) return;

    var badge = document.createElement('span');
    badge.setAttribute('data-badge', 'true');
    badge.style.cssText = STYLES.tabBadge;

    if (color === 'red') {
      badge.style.cssText += ';' + STYLES.tabBadgeRed;
    } else if (color === 'yellow') {
      badge.style.cssText += ';' + STYLES.tabBadgeYellow;
    } else if (color === 'green') {
      badge.style.cssText += ';' + STYLES.tabBadgeGreen;
    } else if (color === 'purple') {
      badge.style.cssText += ';' + STYLES.tabBadgePurple;
    }

    badge.textContent = content;
    tabElement.appendChild(badge);
  }

  function updateActiveTabContent() {
    // Only update non-compose tabs (compose is static)
    if (state.activeTab === 'compose') return;

    // Just refresh the store data - VanJS will automatically update the DOM
    switch (state.activeTab) {
      case 'overview':
        refreshOverviewData();
        break;
      case 'errors':
        refreshErrorsData();
        break;
      case 'network':
        refreshNetworkData();
        break;
      case 'performance':
        refreshPerformanceData();
        break;
      case 'interactions':
        refreshInteractionsData();
        break;
      case 'history':
        // Force re-render to update relative timestamps
        store.history.val = store.history.val.slice();
        break;
      case 'chaos':
        // Pull fresh stats while the tab is open; pushed chaos_state covers
        // config changes but stats counters only move with traffic.
        refreshChaosData();
        break;
      // other tabs have no data to refresh
    }
  }

  function draftTemplateSetting(text) {
    var textarea = getInMount('__devtool-message');
    textarea.value = textarea.value ? textarea.value + '\n\n' + text : text;
    textarea.oninput();
    textarea.focus();
  }

  function renderComposeTab(container) {
    // Compose area (exact copy of original)
    var compose = document.createElement('div');
    compose.className = '__devtool-compose';
    container.style.padding = '12px';

    // Message card (groups message + attachments - Gestalt: Common Region)
    var card = document.createElement('div');
    card.id = '__devtool-card';
    card.style.cssText = STYLES.messageCard;

    // Scope: the page the message will be about (frozen on the sent bubble).
    var scope = document.createElement('div');
    scope.className = '__devtool-scope';
    scope.title = 'Your AI gets this page with your message';
    var scopePath = '';
    scopePath = thread.pagePath();
    scope.appendChild(document.createTextNode('This page'));
    var scopeCode = document.createElement('span');
    scopeCode.className = '__devtool-scope-path';
    scopeCode.textContent = scopePath;
    scope.appendChild(scopeCode);
    scope.hidden = !scopePath;
    card.appendChild(scope);

    var textarea = document.createElement('textarea');
    textarea.id = '__devtool-message';
    textarea.style.cssText = STYLES.textarea;
    textarea.placeholder = 'Tell your AI what\u2019s wrong on this page\u2026';
    textarea.value = store.message.val;
    textarea.onfocus = function() {
      card.style.cssText = STYLES.messageCard + ';' + STYLES.messageCardFocused;
    };
    textarea.onblur = function() {
      card.style.cssText = STYLES.messageCard;
    };
    // Off-screen measurement element mirrors the textarea so we can read
    // content height without triggering synchronous layout on the live
    // textarea. We defer both the measurement read AND the subsequent
    // style.height write into a single rAF callback, so no read follows a
    // write on the same element within the same frame.
    var measureEl = null;
    var textareaRafId = 0;
    var textareaLastHeight = 0;

    function getMeasureEl() {
      if (measureEl) return measureEl;
      // One per mount: the element from a previous compose render (mounted
      // in the mount root, so clearing the tab content left it) is retired.
      var staleMeasure = getInMount('__devtool-message-measure');
      if (staleMeasure && staleMeasure.parentNode) staleMeasure.parentNode.removeChild(staleMeasure);
      measureEl = document.createElement('div');
      measureEl.id = '__devtool-message-measure';
      // Position off-screen but still laid out so offsetHeight is accurate.
      // visibility:hidden keeps it invisible without opting out of layout.
      measureEl.style.cssText = [
        'position: absolute',
        'left: -9999px',
        'top: 0',
        'visibility: hidden',
        'white-space: pre-wrap',
        'word-wrap: break-word',
        'box-sizing: border-box',
        'pointer-events: none'
      ].join(';');
      // Mirror font + sizing properties once on creation. textarea styles
      // are static (from STYLES.textarea) so we do not need to re-read.
      var cs = window.getComputedStyle(textarea);
      measureEl.style.width = cs.width;
      measureEl.style.fontFamily = cs.fontFamily;
      measureEl.style.fontSize = cs.fontSize;
      measureEl.style.fontWeight = cs.fontWeight;
      measureEl.style.lineHeight = cs.lineHeight;
      measureEl.style.padding = cs.padding;
      measureEl.style.border = cs.border;
      measureEl.style.letterSpacing = cs.letterSpacing;
      // Mount measurement element inside the shadow root when possible so
      // it inherits the same font resolution as the textarea it measures.
      // getComputedStyle values (fontFamily/fontSize) are absolute strings
      // so shadow vs body placement is measurement-equivalent, but keeping
      // all devtool DOM nodes inside the same root keeps cleanup simple.
      mountRoot().appendChild(measureEl);
      return measureEl;
    }

    function scheduleTextareaResize() {
      if (textareaRafId) return;
      textareaRafId = requestAnimationFrame(function() {
        textareaRafId = 0;
        var m = getMeasureEl();
        // Use a trailing space so a pure-newline last line still contributes
        // a measurable row (textContent collapses trailing whitespace runs).
        m.textContent = textarea.value + ' ';
        // Read measurement element's height (safe — no pending write on it)
        var measured = m.offsetHeight;
        var newHeight = Math.min(Math.max(measured, 48), 160);
        if (newHeight === textareaLastHeight) return;

        textarea.style.height = newHeight + 'px';
        textareaLastHeight = newHeight;
      });
    }

    // Auto-expand textarea based on content (rAF-batched, no layout thrash)
    textarea.oninput = function() {
      store.message.val = textarea.value;
      scheduleTextareaResize();
    };
    // Ctrl+Enter to send
    textarea.onkeydown = function(e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        handleSend();
      }
    };
    if (window.__devtool_provenance) {
      van.add(card, function() {
        var hints = document.createElement('div');
        for (var att of store.attachments.val) {
          var row = window.__devtool_provenance.hintRow(att.data && att.data.markup, draftTemplateSetting, I);
          if (row) { hints.appendChild(row); break; }
        }
        return hints;
      });
    }
    card.appendChild(textarea);

    // Attachment chips container - REACTIVE with VanJS
    // This automatically updates when store.attachments changes
    van.add(card, AttachmentAreaComponent());

    // Composer bar, inside the card: capture actions on the left (what you
    // attach), Send on the right (what you do with it). Everything else is
    // one click away under Tools.
    var bar = document.createElement('div');
    bar.className = '__devtool-compose-bar';

    var elementBtn = createToolBtn('Element', ICONS.element, startElementMode);
    elementBtn.title = 'Pick an element on the page to attach';
    var screenshotBtn = createToolBtn('Screenshot', ICONS.screenshot, startScreenshotMode);
    screenshotBtn.title = 'Capture an area of the page';
    var sketchBtn = createToolBtn('Sketch', ICONS.sketch, openSketch);
    sketchBtn.title = 'Draw on the page';
    [elementBtn, screenshotBtn, sketchBtn].forEach(function(b) {
      b.style.width = 'auto'; // inline pills in the bar, not menu rows
      b.style.padding = '5px 7px';
      bar.appendChild(b);
    });
    // Inspect sits in the bar, not only under Tools: it is the way into
    // editing the page. Its own class keeps scripted "click the Inspect
    // tool" callers (which look under Tools) unambiguous.
    var quickInspect = createToolBtn('Inspect', ICONS.inspect, startInspectMode);
    quickInspect.className = '__devtool-inspect-btn';
    quickInspect.style.width = 'auto';
    quickInspect.style.padding = '5px 7px';
    quickInspect.title = 'Inspect: pick an element and edit its styles, size and position on the page (' + INSPECT_SHORTCUT_LABEL + ')';
    quickInspect.setAttribute('aria-keyshortcuts', 'Alt+Shift+I');
    quickInspect.onmouseleave = function() { updateInspectBtnState(); };
    state.inspectQuickBtn = quickInspect;
    bar.appendChild(quickInspect);
    bar.appendChild(createToolsMenu());

    var spacer = document.createElement('span');
    spacer.className = '__devtool-compose-spacer';
    bar.appendChild(spacer);

    var sendHint = document.createElement('span');
    sendHint.className = '__devtool-send-hint';
    if (window.__devtoolKit) sendHint.appendChild(window.__devtoolKit.kbd('Mod+Enter'));
    else sendHint.textContent = (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl') + '↵';
    sendHint.setAttribute('aria-hidden', 'true');
    bar.appendChild(sendHint);

    var sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = '__devtool-send';
    sendBtn.style.cssText = STYLES.sendBtn;
    sendBtn.innerHTML = ICONS.send + ' Send';
    sendBtn.title = 'Send message (Ctrl+Enter)';
    sendBtn.onclick = handleSend;
    sendBtn.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
    bar.appendChild(sendBtn);
    card.appendChild(bar);
    // Send reads as unavailable while there is nothing to send. aria-disabled,
    // not disabled: a click still reaches handleSend, which ignores it.
    van.derive(function() {
      var empty = !String(store.message.val || '').trim() && !(store.attachments.val || []).length;
      sendBtn.setAttribute('aria-disabled', empty ? 'true' : 'false');
    });
    sendBtn.setAttribute('aria-disabled', String(!String(store.message.val || '').trim() && !(store.attachments.val || []).length));

    thread.mount(compose);
    compose.appendChild(card);
    container.appendChild(compose);
    // Focus the composer when the panel opens on it, so typing just works.
    if (state.isExpanded) {
      requestAnimationFrame(function() {
        if (state.isExpanded && state.activeTab === 'compose' && textarea.isConnected) {
          try { textarea.focus({ preventScroll: true }); } catch (e) { /* best effort */ }
        }
      });
    }
  }

  // Opens the Tools menu in the top layer, above its button. The menu is taller
  // than the composer, and the tab content it sits in clips whatever rises above
  // its top edge, where no scrolling can reach. Without the Popover API the menu
  // keeps its place in the composer.
  function liftToolsMenu(menu, btn) {
    if (!menu.showPopover) return;
    menu.popover = 'manual'; // agnt's own handlers close it, through `hidden`
    try { menu.hidePopover(); menu.showPopover(); } catch (e) { menu.removeAttribute('popover'); return; }
    menu.style.cssText = 'position: fixed; margin: 0; inset: auto; overflow: auto; max-height: calc(100vh - 16px);';
    // Rects are screen pixels; left and top are pixels inside any CSS zoom.
    var zoom = menu.currentCSSZoom || 1;
    var r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - m.width - 8)) / zoom + 'px';
    menu.style.top = Math.max(8, r.top - m.height - 6) / zoom + 'px';
    window.addEventListener('resize', function() { setHeaderMenu(menu, btn, false); }, { once: true });
  }

  // Tools menu in the composer bar: the modes and actions that are not
  // attachments. Every entry is still a .__devtool-tool-btn with its plain
  // label, so scripted callers that click a tool by name keep working.
  function createToolsMenu() {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-hmenu __devtool-tools';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-icon-btn __devtool-tools-btn';
    btn.innerHTML = ICONS.actions + '<span>Tools</span>' + ICONS.chevronDown;
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.title = 'Tools: design, design board, design on this page, inspect, page structure, responsive, audit, reload';
    btn.style.padding = '0 6px';
    btn.style.gap = '2px';
    var menu = document.createElement('div');
    menu.className = '__devtool-hmenu-pop __devtool-tools-menu';
    menu.hidden = true;
    btn.onclick = function(e) {
      e.stopPropagation();
      setHeaderMenu(menu, btn, menu.hidden);
      if (!menu.hidden) liftToolsMenu(menu, btn);
    };

    var designBtn = createToolBtn('Design', ICONS.design, startDesignMode);
    designBtn.title = 'Design mode — ask your AI for variants of an element';
    var boardBtn = createToolBtn('Design board', ICONS.board, startDesignBoard);
    boardBtn.title = 'Design board — lay out a page yourself, as a wireframe or in hi-fi';
    var onPageBtn = createToolBtn('Design on this page', ICONS.board, startDesignOnPage);
    onPageBtn.title = 'Design on this page — draw a new page or a component in its place, at its real width';
    state.inspectBtn = createToolBtn('Inspect', ICONS.inspect, startInspectMode);
    state.inspectBtn.title = 'Live style editor — inspect and edit CSS (' + INSPECT_SHORTCUT_LABEL + ')';
    state.inspectBtn.setAttribute('aria-keyshortcuts', 'Alt+Shift+I');

    var structureBtn = createToolBtn('Page structure', ICONS.structure, openPageStructure);
    structureBtn.title = 'Page structure — the page as nested boxes: positioning, containing blocks, stacking contexts, overlaps';
    var responsiveBtn = createToolBtn('Responsive', ICONS.responsive, startResponsiveMode);
    responsiveBtn.title = 'Responsive mode — live iframe at controllable width';
    var refreshBtn = createToolBtn('Refresh', ICONS.refresh, refreshContent);
    refreshBtn.title = 'Reload the app (content frame) without dropping the agnt connection';
    // Inline active-state colors (updateInspectBtnState) must survive hover-out.
    state.inspectBtn.onmouseleave = function() {
      var sw = targetWindow();
      var active = sw.__devtool_style_editor && sw.__devtool_style_editor.isOpen();
      if (!active) {
        state.inspectBtn.style.background = 'transparent';
        state.inspectBtn.style.borderColor = 'transparent';
        state.inspectBtn.style.color = TOKENS.colors.textMuted;
      }
    };
    var libraryBtn = createToolBtn('Design library', ICONS.inspect, function() {
      if (window.__devtool_design_library_panel) window.__devtool_design_library_panel.open();
    });
    libraryBtn.title = 'Design library — the fonts, colors, spacing and components your app really uses';
    [designBtn, boardBtn, onPageBtn, state.inspectBtn, structureBtn, responsiveBtn, libraryBtn, refreshBtn].forEach(function(b) {
      b.style.borderColor = 'transparent';
      b.addEventListener('click', function() { setHeaderMenu(menu, btn, false); });
      menu.appendChild(b);
    });
    // Audit opens its own popover anchored to its button, so the Tools menu
    // stays open behind it.
    var audit = createActionsDropdown();
    audit.className = '__devtool-dropdown';
    menu.insertBefore(audit, refreshBtn);
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  function createToolBtn(label, icon, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-tool-btn';
    btn.style.cssText = STYLES.toolBtn;
    btn.style.borderColor = 'transparent';
    btn.innerHTML = icon + ' ' + label;
    btn.onclick = onClick;
    btn.onmouseenter = function() {
      btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
      btn.style.color = TOKENS.colors.text;
    };
    btn.onmouseleave = function() {
      btn.style.background = 'transparent';
      btn.style.borderColor = 'transparent';
      btn.style.color = TOKENS.colors.textMuted;
    };
    return btn;
  }

  // refreshContent reloads the app the developer is looking at (the content
  // frame) without tearing down the chrome shell that hosts the indicator,
  // panel, and control WebSocket — so the agnt connection survives the reload.
  // In the shell this delegates to __devtool_reload_content (frames.js); in an
  // unwrapped/standalone page there is no separate shell, so we reload self.
  function refreshContent() {
    try {
		if (frameContext.isChrome()) {
			frameContext.reloadContent();
        return;
      }
      var w = targetWindow();
      if (w && w.location) { w.location.reload(); }
    } catch (e) { /* best-effort — a failed refresh must not break the toolbar */ }
  }

  // Audit actions configuration
  var AUDIT_ACTIONS = [
    // Quality Audits
    {
      id: 'fullAudit',
      label: 'Full Page Audit',
      description: 'Comprehensive quality audit with grade (A-F)',
      async: true,
      fn: function() {
        // auditPageQuality is the SEO/meta audit alone (same function the
        // 'seo' action below calls) — it has no A-F grade. The comprehensive,
        // all-eight-audits grade this label promises is auditAll
        // (docs/mcp-tools.md "Scored audits"): DOM, CSS, performance,
        // security, SEO, accessibility, API efficiency, loading.
        var w = targetWindow();
        if (w.__devtool && w.__devtool.auditAll) {
          return w.__devtool.auditAll();
        }
        return Promise.resolve({ error: 'Full page audit not available' });
      }
    },
    {
      id: 'accessibility',
      label: 'Accessibility',
      description: 'Check for a11y issues (WCAG)',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_accessibility) {
          return w.__devtool_accessibility.auditAccessibility();
        }
        return { error: 'Accessibility module not loaded' };
      }
    },
    {
      id: 'security',
      label: 'Security',
      description: 'Mixed content, XSS risks, noopener',
      fn: function() {
        var w = targetWindow();
        // Wait (bounded) for the page's same-origin scripts, so the first
        // audit of a page scans its bundle instead of reporting it pending.
        if (w.__devtool_audit_security && typeof w.__devtool_audit_security.auditSecurityWhenReady === 'function') {
          return w.__devtool_audit_security.auditSecurityWhenReady(undefined, 10000);
        }
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditSecurity();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    {
      id: 'securityApi',
      label: 'Security: attack the dev API',
      description: 'Actively probe the endpoints agnt saw this app call',
      fn: function() {
        if (!securityRequest) return { error: 'Security probe client not loaded' };
        if (!window.__devtool_security_panel) return { error: 'Security panel not loaded' };
        openSecurityPanel();
        return { interactive: true };
      }
    },
    {
      id: 'seo',
      label: 'SEO / Meta',
      description: 'Meta tags, headings, structure',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditPageQuality();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    // Layout & Visual
    {
      id: 'layoutIssues',
      label: 'Layout Issues',
      description: 'Overflows, z-index, offscreen elements',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool && w.__devtool.diagnoseLayout) {
          return w.__devtool.diagnoseLayout();
        }
        return { error: 'Layout diagnostics not available' };
      }
    },
    {
      id: 'textFragility',
      label: 'Text Fragility',
      description: 'Truncation, overflow, font issues',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool && w.__devtool.checkTextFragility) {
          return w.__devtool.checkTextFragility();
        }
        return { error: 'Text fragility check not available' };
      }
    },
    {
      id: 'responsiveRisk',
      label: 'Responsive Risk',
      description: 'Elements that may break at different sizes',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool && w.__devtool.checkResponsiveRisk) {
          return w.__devtool.checkResponsiveRisk();
        }
        return { error: 'Responsive risk check not available' };
      }
    },
    // Debug Context
    {
      id: 'lastClick',
      label: 'Last Click Context',
      description: 'What the user just clicked + mouse trail',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_interactions) {
          return w.__devtool_interactions.getLastClickContext();
        }
        return { error: 'Interaction tracking not available' };
      }
    },
    {
      id: 'recentMutations',
      label: 'Recent DOM Changes',
      description: 'What changed in the DOM recently',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_mutations) {
          return {
            added: w.__devtool_mutations.getAdded(Date.now() - 30000),
            removed: w.__devtool_mutations.getRemoved(Date.now() - 30000),
            modified: w.__devtool_mutations.getModified(Date.now() - 30000)
          };
        }
        return { error: 'Mutation tracking not available' };
      }
    },
    // State Capture
    {
      id: 'captureState',
      label: 'Browser State',
      description: 'localStorage, sessionStorage, cookies',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_capture) {
          return w.__devtool_capture.captureState(['localStorage', 'sessionStorage', 'cookies']);
        }
        return { error: 'State capture not available' };
      }
    },
    {
      id: 'networkSummary',
      label: 'Network/Resources',
      description: 'Resource timing and loading data',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_capture) {
          return w.__devtool_capture.captureNetwork();
        }
        return { error: 'Network capture not available' };
      }
    },
    // Technical
    {
      id: 'domComplexity',
      label: 'DOM Complexity',
      description: 'Node count, depth, performance impact',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditDOMComplexity();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    {
      id: 'css',
      label: 'CSS Quality',
      description: 'Inline styles, !important usage',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditCSS();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    {
      id: 'performance',
      label: 'Performance',
      description: 'Resource timing, render-blocking, layout thrash',
      async: true,
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditPerformance();
        }
        return { error: 'Audit module not loaded' };
      }
    }
  ];

  // Create the Actions dropdown
  function createActionsDropdown() {
    // Baseline (April 2026): Chrome 114+, Edge 114+, Firefox 125+, Safari 17+.
    // Older browsers fall through to the legacy absolute-positioning code
    // path further down. Keep the legacy block byte-for-byte identical to
    // its pre-migration implementation so we don't regress.
    var supportsPopover = typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype;

    // Progressive enhancement: CSS Anchor Positioning API. When both
    // `anchor-name` and `position-anchor` are supported, the browser
    // places the popover relative to the button via the stylesheet
    // rules emitted by injectAuditMenuStyles(). The JS `repositionMenu`
    // dance (getBoundingClientRect + rAF + resize listener) is skipped
    // entirely on this path, which also fixes the upper-left-corner
    // race that bit pre-anchor implementations.
    var supportsAnchorPositioning =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('anchor-name: --x') &&
      CSS.supports('position-anchor: --x');

    // Inject the popover transition + anchor positioning rules
    // (no-op for legacy browsers; anchor rules only emitted when the
    // feature is detected above inside injectAuditMenuStyles).
    injectAuditMenuStyles();

    var container = document.createElement('div');
    container.style.cssText = STYLES.dropdownContainer;

    var btn = document.createElement('button');
    // The id is required so the #__devtool-audit-btn { anchor-name: ... }
    // rule injected by injectAuditMenuStyles() can target this element.
    // It also makes the button easy to inspect in devtools when triaging
    // positioning regressions.
    btn.id = '__devtool-audit-btn';
    btn.style.cssText = STYLES.dropdownBtn;
    btn.style.borderColor = 'transparent';
    btn.innerHTML = ICONS.audit + ' Audit ' + ICONS.chevronDown;
    container.appendChild(btn);

    var menu = document.createElement('div');
    menu.style.cssText = STYLES.megaMenu;
    menu.id = '__devtool-audit-menu';

    // Modern path: visibility (opacity / transform / pointer-events) is owned
    // by the stylesheet rules from injectAuditMenuStyles() via :popover-open.
    // STYLES.megaMenu still includes the "hidden" defaults so the legacy path
    // can toggle them inline, but inline styles beat stylesheet rules — so
    // when the popover opens, the inline opacity:0 wins and the menu renders
    // invisible. Clear the visibility properties from inline on the modern
    // path so the stylesheet can take over.
    if (supportsPopover) {
      menu.style.opacity = '';
      menu.style.transform = '';
      menu.style.pointerEvents = '';
    }

    // Anchor-positioning path: the `inset: unset` inline expansion from
    // STYLES.megaMenu sets top/right/bottom/left to auto at inline
    // specificity, which would beat the stylesheet's
    // `top: anchor(bottom); left: anchor(left);` rules and leave the
    // menu at the top-layer containing-block origin (viewport 0,0).
    // Clear those four longhands so the stylesheet cascade can apply
    // the anchor() values unopposed.
    //
    // Note: we clear the individual longhands (not the `inset`
    // shorthand) because browsers expand shorthand assignments into
    // longhand inline declarations, and setting `inset = ''` only
    // removes a pending shorthand value — the already-expanded
    // longhands would persist. Clearing the longhands directly is the
    // only reliable way to drop them from the inline style map.
    if (supportsAnchorPositioning) {
      menu.style.top = '';
      menu.style.right = '';
      menu.style.bottom = '';
      menu.style.left = '';
    }

    // Group actions by category
    var sections = [
      { label: 'Quality Audits', ids: ['fullAudit', 'accessibility', 'security', 'securityApi', 'seo'] },
      { label: 'Layout & Visual', ids: ['layoutIssues', 'textFragility', 'responsiveRisk'] },
      { label: 'Debug Context', ids: ['lastClick', 'recentMutations'] },
      { label: 'State & Network', ids: ['captureState', 'networkSummary'] },
      { label: 'Technical', ids: ['domComplexity', 'css', 'performance'] }
    ];

    // Helper: build a menu item with label + description blurb
    function buildMenuItem(action) {
      var item = document.createElement('button');
      item.style.cssText = STYLES.megaMenuItem;
      var labelSpan = document.createElement('span');
      labelSpan.style.cssText = STYLES.megaMenuItemLabel;
      labelSpan.textContent = action.label;
      var descSpan = document.createElement('span');
      descSpan.style.cssText = STYLES.megaMenuItemDesc;
      descSpan.textContent = action.description;
      item.appendChild(labelSpan);
      item.appendChild(descSpan);

      item.onmouseenter = function() {
        item.style.cssText = STYLES.megaMenuItem + ';' + STYLES.megaMenuItemHover;
      };
      item.onmouseleave = function() {
        item.style.cssText = STYLES.megaMenuItem;
      };

      item.onclick = function(e) {
        e.stopPropagation();
        dismissMenu();
        runAuditAction(action);
      };

      return item;
    }

    // Legacy close handle. Assigned inside the legacy branch below; the
    // `dismissMenu` helper reads this so the shared scope can invoke the
    // block-scoped closeDropdown defined inside the legacy path.
    var legacyClose = null;

    // Unified dismissal: hide the popover on the modern path, fall through
    // to the legacy close routine otherwise. Safe to call before
    // legacyClose is assigned because this wrapper is only invoked in
    // response to a click on an already-open menu item, by which time
    // one of the two paths has wired itself up.
    function dismissMenu() {
      if (supportsPopover) {
        try {
          if (menu.matches && menu.matches(':popover-open')) {
            menu.hidePopover();
          }
        } catch (_e) {
          // hidePopover() can throw InvalidStateError if the menu was
          // already dismissed by a light-dismiss race. Swallow it — the
          // menu is closed either way.
        }
      } else if (legacyClose) {
        legacyClose();
      }
    }

    // Top row: first 4 sections as columns
    var topSections = sections.slice(0, 4);
    var topRow = document.createElement('div');
    topRow.style.cssText = STYLES.megaMenuTopRow;

    topSections.forEach(function(section, colIndex) {
      var col = document.createElement('div');
      col.style.cssText = STYLES.megaMenuColumn;
      if (colIndex === topSections.length - 1) {
        col.style.cssText = STYLES.megaMenuColumn + ';' + STYLES.megaMenuColumnLast;
      }

      var header = document.createElement('div');
      header.style.cssText = STYLES.megaMenuColumnHeader;
      header.textContent = section.label;
      col.appendChild(header);

      section.ids.forEach(function(actionId) {
        var action = AUDIT_ACTIONS.find(function(a) { return a.id === actionId; });
        if (!action) return;
        col.appendChild(buildMenuItem(action));
      });

      topRow.appendChild(col);
    });

    menu.appendChild(topRow);

    // Bottom row: Technical section spanning full width
    var techSection = sections[4];
    var bottomRow = document.createElement('div');
    bottomRow.style.cssText = STYLES.megaMenuBottomRow;

    var techHeader = document.createElement('div');
    techHeader.style.cssText = STYLES.megaMenuTechnicalHeader;
    techHeader.textContent = techSection.label;
    bottomRow.appendChild(techHeader);

    var techGrid = document.createElement('div');
    techGrid.style.cssText = STYLES.megaMenuTechnicalGrid;

    techSection.ids.forEach(function(actionId) {
      var action = AUDIT_ACTIONS.find(function(a) { return a.id === actionId; });
      if (!action) return;
      techGrid.appendChild(buildMenuItem(action));
    });

    bottomRow.appendChild(techGrid);
    menu.appendChild(bottomRow);

    // -----------------------------------------------------------------
    // Path split: modern (native Popover API) vs legacy (JS-positioned
    // position:fixed). Both paths are shown the same DOM, differ only in
    // how the menu is mounted and how it's toggled + positioned.
    //
    // The hover handlers and the scheduleReposition/repositionMenu helpers
    // are shared between both paths because they only read/write local
    // closure state (`isOpen`, `rafPositionId`) which each path manages.
    // -----------------------------------------------------------------

    // Toggle state — read by shared helpers (repositionMenu guard,
    // btn.onmouseenter/leave) and written by both paths' open/close flows.
    var isOpen = false;
    // rAF handle for resize-coalesced reposition. Cancelled in closeDropdown
    // (legacy) and in the 'closed' branch of beforetoggle (modern) to avoid
    // a ghost reposition after the menu is closed.
    var rafPositionId = 0;

    // Reposition the menu relative to the audit button. Uses position: fixed
    // coordinates so ancestor overflow boxes (.tabContent) cannot clip us.
    // Opens upward by default; falls back to opening below when the upward
    // slot would clip the top of the viewport. Used by both paths.
    function repositionMenu() {
      var btnRect = btn.getBoundingClientRect();
      var z = cssZoom(menu);
      var menuRect = menu.getBoundingClientRect();
      var menuW = menuRect.width;
      var menuH = menuRect.height;
      var vw = window.innerWidth;
      var vh = window.innerHeight;

      // Prefer opening above the button (matches previous bottom: 100% behavior).
      var top = btnRect.top - menuH - 4;
      if (top < 8) {
        // Not enough room above; open below the button instead.
        top = btnRect.bottom + 4;
        // Clamp bottom edge to viewport.
        if (top + menuH > vh - 8) {
          top = Math.max(8, vh - menuH - 8);
        }
      }

      var left = btnRect.left;
      if (left + menuW > vw - 8) {
        left = vw - menuW - 8;
      }
      if (left < 8) {
        left = 8;
      }

      menu.style.top = top / z + 'px';
      menu.style.left = left / z + 'px';
    }

    // Stable handler reference so removeEventListener matches addEventListener.
    // Declared once in the closure (NOT recreated per open) so open/close
    // flows always reference the same function identity. Shared by both paths.
    function scheduleReposition() {
      if (rafPositionId) {
        cancelAnimationFrame(rafPositionId);
      }
      rafPositionId = requestAnimationFrame(function() {
        rafPositionId = 0;
        if (isOpen) {
          repositionMenu();
        }
      });
    }

    // Hover affordance on the audit button. Shared by both paths.
    btn.onmouseenter = function() {
      if (!isOpen) {
        btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.primary;
      }
    };
    btn.onmouseleave = function() {
      if (!isOpen) {
        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.textMuted;
      }
    };

    if (!supportsPopover) {
      // ==================== LEGACY PATH ====================
      // Byte-for-byte the pre-migration behavior: menu appended to the
      // dropdownContainer, manual outside-click/scroll close, manual open
      // and close helpers. Kept intact for pre-baseline browsers.

      container.appendChild(menu);

      function handleScrollClose() {
        closeDropdown();
      }

      // Iter 13 migration: prefer composedPath() over Node.contains() so
      // outside-click detection is O(1) relative to the event path length
      // instead of walking the entire subtree.
      function handleOutsideClick(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(container) === -1) closeDropdown();
          return;
        }
        if (!container.contains(e.target)) {
          closeDropdown();
        }
      }

      function openDropdown() {
        isOpen = true;
        // Apply visible styles FIRST so offsetWidth/offsetHeight are accurate
        // when repositionMenu() measures the menu.
        menu.style.cssText = STYLES.megaMenu + ';' + STYLES.megaMenuVisible;

        // Responsive: reduce columns on narrow viewports. Must happen BEFORE
        // repositionMenu() so width/height are measured at final column count.
        var vw = window.innerWidth;
        if (vw < 360) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr';
        } else if (vw < 480) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
        } else {
          topRow.style.gridTemplateColumns = '1fr 1fr 1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr 1fr';
        }

        // Initial positioning: sync (not rAF) so the menu never flashes at 0,0.
        repositionMenu();

        btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.primary;

        // Lifecycle listeners. scroll uses capture:true so it catches scrolls
        // on any ancestor (including .tabContent) since scroll events do not
        // bubble.
        window.addEventListener('resize', scheduleReposition);
        document.addEventListener('scroll', handleScrollClose, { capture: true, passive: true });
        document.addEventListener('click', handleOutsideClick);
      }

      function closeDropdown() {
        isOpen = false;
        menu.style.cssText = STYLES.megaMenu;
        // Clear the dynamic positions so a stale top/left from this open does
        // not flicker into view on the next open before repositionMenu() runs.
        menu.style.top = '';
        menu.style.left = '';

        // Cancel any pending rAF reposition to avoid a ghost update after close.
        if (rafPositionId) {
          cancelAnimationFrame(rafPositionId);
          rafPositionId = 0;
        }

        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.textMuted;

        // Remove with the same function references and option flags used in open.
        window.removeEventListener('resize', scheduleReposition);
        document.removeEventListener('scroll', handleScrollClose, { capture: true, passive: true });
        document.removeEventListener('click', handleOutsideClick);
      }

      btn.onclick = function(e) {
        e.stopPropagation();
        isOpen ? closeDropdown() : openDropdown();
      };

      // Expose to shared-scope dismissMenu so item clicks can close us.
      legacyClose = closeDropdown;

      return container;
    }

    // ==================== MODERN PATH (Popover API) ====================
    // The native HTML Popover API renders the menu in the top layer so no
    // ancestor overflow/contain/transform stacking context can clip it. The
    // browser also handles light-dismiss (outside click) and Escape for us,
    // replacing the handleOutsideClick and keydown wiring from the legacy
    // path.
    //
    // Mount location: same mount root as the rest of the indicator (shadow
    // root if iter 15's shadow-root.js is active, else document.body). The
    // popover top layer is per-document, so visually the menu still floats
    // above every page element regardless of which tree it's attached to.
    // Mounting inside the same tree as btn is required so the native
    // `popovertarget` attribute can resolve menu.id via the containing
    // tree's getElementById — popovertarget does NOT cross shadow
    // boundaries, so if btn is inside the shadow root, menu must be too.
    menu.popover = 'auto';
    btn.setAttribute('popovertarget', menu.id);
    // Important: menu is NOT appended to `container` on the modern path.
    // It's a sibling of the rest of the indicator UI inside the mount root.
    // The audit button stays inside `container`; the popover is wired back
    // to it only by the popovertarget attribute.
    //
    // Because it lives outside the tab content, re-rendering the compose tab
    // (every panel open) does not remove the previous menu. Retire it here:
    // otherwise menus pile up and popovertarget resolves to the oldest one,
    // wired to a detached button. Hiding first runs its close handler, which
    // drops its window/document listeners.
    var staleMenu = getInMount(menu.id);
    if (staleMenu) {
      try { if (staleMenu.hidePopover) staleMenu.hidePopover(); } catch (_e) { /* not open */ }
      if (staleMenu.parentNode) staleMenu.parentNode.removeChild(staleMenu);
    }
    mountRoot().appendChild(menu);

    var resizeListener = null;
    var scrollListener = null;

    menu.addEventListener('beforetoggle', function(e) {
      if (e.newState === 'open') {
        isOpen = true;

        // Responsive column layout must happen BEFORE measuring so the
        // menu has its final dimensions when repositionMenu reads them.
        var vw = window.innerWidth;
        if (vw < 360) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr';
        } else if (vw < 480) {
          topRow.style.gridTemplateColumns = '1fr 1fr';
        } else {
          topRow.style.gridTemplateColumns = '1fr 1fr 1fr 1fr';
          techGrid.style.gridTemplateColumns = '1fr 1fr 1fr';
        }

        if (!supportsAnchorPositioning) {
          // Legacy rAF path for engines with the Popover API but without
          // CSS Anchor Positioning (Firefox stable as of writing, older
          // Safari). Compute position AFTER the browser has laid out the
          // popover in the top layer.
          //
          // DOUBLE rAF is required: a single rAF callback runs after
          // style/layout for the current frame but BEFORE the popover's
          // top-layer promotion + display change has been committed in
          // some engines (the HTML spec dispatches beforetoggle before
          // the element is added to the top layer). In that race,
          // offsetWidth/offsetHeight still return 0 and repositionMenu
          // would place the menu at nonsensical coordinates, leaving
          // it at the viewport upper-left.
          //
          // The second rAF nested inside the first guarantees we run
          // AFTER the first post-beforetoggle paint, at which point
          // the popover is laid out in the top layer and the measure
          // call returns real pixel dimensions.
          requestAnimationFrame(function() {
            requestAnimationFrame(function() {
              if (isOpen) repositionMenu();
            });
          });

          // Reposition on window resize. Save the function reference in
          // a closure-scoped var so the matching removeEventListener call
          // in the 'closed' branch can find it.
          resizeListener = scheduleReposition;
          window.addEventListener('resize', resizeListener);
        }
        // Modern anchor-positioning path: the browser handles placement
        // and resize automatically via the stylesheet rules in
        // injectAuditMenuStyles(). No rAF, no resize listener.

        // Active button styling.
        btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.primary;

        // Close on any ancestor scroll (matches legacy path behavior,
        // and satisfies the "scroll closes the menu" acceptance
        // criterion on both the anchor-positioning and rAF paths).
        scrollListener = function() {
          try {
            if (menu.matches && menu.matches(':popover-open')) {
              menu.hidePopover();
            }
          } catch (_e) {
            // Swallow InvalidStateError from a race with light-dismiss.
          }
        };
        document.addEventListener('scroll', scrollListener, { capture: true, passive: true });
      } else if (e.newState === 'closed') {
        isOpen = false;

        // Reset button styling.
        btn.style.background = 'transparent';
        btn.style.borderColor = 'transparent';
        btn.style.color = TOKENS.colors.textMuted;

        // Clear computed coordinates so stale top/left from this open does
        // not flicker into view on the next open before repositionMenu runs.
        menu.style.top = '';
        menu.style.left = '';

        // Cancel any pending rAF reposition to avoid a ghost update after close.
        if (rafPositionId) {
          cancelAnimationFrame(rafPositionId);
          rafPositionId = 0;
        }

        // Unregister lifecycle listeners. Must use the same references
        // and option flags we passed to addEventListener above.
        if (resizeListener) {
          window.removeEventListener('resize', resizeListener);
          resizeListener = null;
        }
        if (scrollListener) {
          document.removeEventListener('scroll', scrollListener, { capture: true, passive: true });
          scrollListener = null;
        }
      }
    });

    return container;
  }

  // Run an audit action and add result as attachment
  // openSecurityPanel floats the three-state security baseline panel over the
  // overlay. The transport is the trusted control WebSocket (securityRequest):
  // dry-run for the preview, run for progress + report, cancel for the Cancel
  // button. Only one panel at a time.
  var securityPanelCtl = null;
  function openSecurityPanel() {
    if (securityPanelCtl) { try { securityPanelCtl.destroy(); } catch (e) {} securityPanelCtl = null; }
    var wrap = document.createElement('div');
    wrap.setAttribute('style', 'position:fixed;top:48px;right:16px;z-index:2147483646;max-width:560px;');
    state.container.appendChild(wrap);
    function removeWrap() { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); securityPanelCtl = null; }
    var api = {
      dryRun: function(cb) {
        securityRequest('dry-run', {}, function(result, error) {
          // Dry-run returns result.plan {consent, probe, skipped}.
          cb(result && (result.plan || result), error);
        });
      },
      run: function(consent, onProgress, onDone) {
        securityRequest('run',
          { allow_state_change: !!consent.state_changing, allow_delete: !!consent.delete, in_page: !!consent.in_page },
          function(result, error) { onDone(result && (result.report || result), error); },
          onProgress);
      },
      cancel: function(cb) { securityRequest('cancel', {}, cb || function() {}); },
      // pageDone ends the run's page window and hands Go the in-page checks'
      // results, so the run's report (status, the MCP tool) carries them.
      pageDone: function(cb, findings) { securityRequest('page-done', { findings: findings || [] }, cb || function() {}); },
      // pageChecks runs the passive browser-engine checks (service worker,
      // prototype pollution, DOM source->sink, bootstrap secrets) on the app's
      // window, so the report gives their passed or not-tested status too.
      pageChecks: function() {
        var app = targetWindow();
        var C = app.__devtool_audit_security_checks || window.__devtool_audit_security_checks;
        if (!C || typeof C.run !== 'function') return [];
        try { return C.run({ document: app.document, window: app }) || []; } catch (e) { return []; }
      },
      // runActive drives the live page inside the run's page window (phase
      // "page"): the DOM-XSS sink probe, then sign-in fail-open, whose fault
      // the run adds (page-fault) and removes (page-fault-clear). The run
      // removes it too on page-done, cancel, a closed tab or the 60s cap.
      // Resolves the collected findings; never rejects.
      runActive: function(cb) {
        var found = [];
        // The app's window: the shell's active content frame under always-wrap
        // (the indicator lives in the shell), else this window.
        var app = targetWindow();
        function collect(res) { if (res && res.findings) found = found.concat(res.findings); }
        var A = app.__devtool_audit_security_active || window.__devtool_audit_security_active;
        var sink = (A && A.runActive) ? A.runActive({ window: app, settleMs: 400 }) : Promise.resolve(null);
        Promise.resolve(sink).then(collect, function() {}).then(function() {
          var S = window.__devtool_audit_security_signin;
          if (!S || typeof S.run !== 'function') return null;
          return S.run({
            page: {
              // scope: {methods, operation} — the method the page used for its
              // session request, and for a GraphQL session query the one
              // operation to fault on the URL every operation shares.
              fault: function(path, done, scope) {
                scope = scope || {};
                securityRequest('page-fault', { path: path, methods: scope.methods || ['GET'], operation: scope.operation || '' }, function(result, error) { done(result, error); });
              },
              clear: function(done) { securityRequest('page-fault-clear', {}, function(result, error) { done(result, error); }); }
            },
            location: app.location,
            observeSession: function() { return S.liveObserveSession(app); },
            // Boot the app's own URL inside the app's document. defaultReExercise
            // drops the content-frame marker, so the hidden frame resolves to the
            // passive role: no telemetry, no shell registration — only its
            // labelled fetch/XHR, which carry the fault.
            reExercise: S.defaultReExercise({ window: app, document: app.document })
          }).then(function(f) { if (f) found.push(f); });
        }).then(function() { cb(found); }, function() { cb(found); });
      }
    };
    securityPanelCtl = window.__devtool_security_panel.open({
      root: wrap,
      api: api,
      tokens: { colors: (typeof TOKENS !== 'undefined' && TOKENS.colors) || {} },
      onClose: removeWrap
    });
    return wrap;
  }
  // Same-frame readers (and the chromee2e) open the real panel through this.
  I.openSecurityPanel = openSecurityPanel;
  // Exposed for the real-shell chromee2e, which drives the Security action the
  // way the Tools menu does and reads the attachment it adds to the panel.
  I.runAuditAction = runAuditAction;
  I.auditActions = AUDIT_ACTIONS;

  function runAuditAction(action) {
    function handleResult(result) {
      // An interactive action (e.g. the security baseline panel) owns its own
      // UI and lifecycle; it must not become a one-shot attachment.
      if (result && result.interactive) { togglePanel(true); return; }
      // Format summary based on result
      var summary = formatAuditSummary(action.id, result);

      // Add as attachment
      addAttachment('audit', {
        label: action.label,
        summary: summary,
        auditType: action.id,
        result: result
      });

      togglePanel(true);
    }

    try {
      var result = action.fn();

      // Handle async functions (like fullAudit)
      if (result && typeof result.then === 'function') {
        result.then(handleResult).catch(function(e) {
          handleResult({ error: e.message || 'Async audit failed' });
        });
      } else {
        handleResult(result);
      }
    } catch (e) {
      console.error('Audit failed:', e);
      handleResult({ error: e.message || 'Audit failed' });
    }
  }

  // Format a human-readable summary for audit results
  // Updated to use new action-oriented audit schema with summary, score, grade
  function formatAuditSummary(auditId, result) {
    if (!result) {
      return 'No data captured';
    }
    if (result.error) {
      return 'Error: ' + result.error;
    }

    // New schema: if result has summary field, use it directly
    if (result.summary && typeof result.summary === 'string') {
      var prefix = '';
      if (result.grade) {
        prefix = '[' + result.grade + '] ';
      } else if (result.score !== undefined) {
        prefix = '[' + result.score + '/100] ';
      }
      return prefix + result.summary;
    }

    // Legacy support for older audit formats
    switch (auditId) {
      // Quality Audits
      case 'fullAudit':
        return 'Grade: ' + (result.grade || '?') + ' (' + (result.overallScore || 0) + '/100) - ' +
               (result.criticalIssues ? result.criticalIssues.length : 0) + ' critical issues';

      case 'accessibility':
        if (result.stats) {
          // AI-optimized format uses critical/serious/moderate/minor
          if (result.stats.totalIssues !== undefined) {
            var criticalCount = (result.stats.critical || 0) + (result.stats.serious || 0);
            var otherCount = (result.stats.moderate || 0) + (result.stats.minor || 0);
            if (result.stats.totalIssues === 0) {
              return '[' + (result.grade || 'A') + '] No accessibility issues found across ' + (result.stats.rulesChecked || result.stats.passed || 0) + ' checks.';
            }
            return '[' + (result.grade || '?') + '] ' + criticalCount + ' critical accessibility error' + (criticalCount !== 1 ? 's' : '') + ' found' + (otherCount > 0 ? ': ' + otherCount + ' ' + Object.keys((result.raw && result.raw.issuesByType) || {}).slice(0, 3).join(', ') : '') + '.';
          }
          // Legacy format
          return '[' + (result.grade || '?') + '] ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings';
        }
        return result.count + ' issue(s): ' + result.errors + ' errors, ' + result.warnings + ' warnings';

      case 'securityApi':
        if (result.error) { return 'API probe: ' + result.error; }
        if (result.mode === 'plan') {
          return 'Would probe ' + (result.endpoints_observed || 0) + ' observed endpoint(s) on ' + (result.target || 'the dev server') + '. Nothing was sent.';
        }
        if (result.mode === 'empty') { return result.note || 'No API calls observed yet.'; }
        if (result.mode === 'report' && result.report) {
          var rep = result.report;
          var found = (rep.findings || []).filter(function(f) { return f.status === 'found'; });
          var head = 'Probed ' + (rep.endpoints_probed || 0) + '/' + (rep.endpoints_seen || 0) + ' endpoint(s): ' + found.length + ' finding(s).';
          var lines = found.slice(0, 6).map(function(f) {
            return '\n  \u2022 [' + (f.severity || '?') + '] ' + (f.check || '') + ' ' + (f.where || '') + ' \u2014 ' + (f.what || '');
          }).join('');
          var withheld = (rep.skipped || []).length;
          var tail = withheld ? '\n  (' + withheld + ' state-changing route(s) withheld; enable with allow_state_change via the security_audit tool)' : '';
          return head + lines + tail + '\n  ' + (rep.limits && rep.limits.length ? 'See the report for what this did not cover.' : '');
        }
        return 'API security probe complete.';

      case 'security':
        if (result.stats) {
          // AI-optimized format
          if (result.stats.totalIssues !== undefined) {
            var criticalCount = (result.stats.critical || 0);
            var errorCount = (result.stats.errors || 0);
            if (result.stats.totalIssues === 0) {
              return '[' + (result.grade || 'A') + '] No security issues found.';
            }
            return '[' + (result.grade || '?') + '] ' + criticalCount + ' critical, ' + errorCount + ' errors';
          }
          // Legacy format
          return '[' + (result.grade || '?') + '] ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings';
        }
        return result.count + ' issue(s): ' + result.errors + ' errors, ' + result.warnings + ' warnings';

      case 'seo':
        if (result.meta && result.meta.title) {
          return '[' + (result.grade || '?') + '] Title: "' + result.meta.title.value.substring(0, 30) + '"';
        }
        return result.count + ' issue(s) - Title: "' + (result.title || 'missing').substring(0, 30) + '"';

      // Layout & Visual
      case 'layoutIssues':
        var overflowCount = result.overflows ? result.overflows.length : 0;
        var stackingCount = result.stackingContexts ? result.stackingContexts.length : 0;
        var offscreenCount = result.offscreen ? result.offscreen.length : 0;
        return overflowCount + ' overflows, ' + stackingCount + ' z-index contexts, ' + offscreenCount + ' offscreen';

      case 'textFragility':
        if (result.summary) {
          return result.summary.total + ' issue(s): ' + result.summary.errors + ' errors, ' + result.summary.warnings + ' warnings';
        }
        return (result.issues ? result.issues.length : 0) + ' text issues found';

      case 'responsiveRisk':
        if (result.summary) {
          return result.summary.total + ' risk(s): ' + result.summary.errors + ' errors, ' + result.summary.warnings + ' warnings';
        }
        return (result.issues ? result.issues.length : 0) + ' responsive risks found';

      // Debug Context
      case 'lastClick':
        if (!result || !result.click) {
          return 'No recent click recorded';
        }
        var click = result.click;
        var target = click.target ? (click.target.selector || click.target.tag) : 'unknown';
        return 'Clicked: ' + target.substring(0, 40);

      case 'recentMutations':
        var addedCount = result.added ? result.added.length : 0;
        var removedCount = result.removed ? result.removed.length : 0;
        var modifiedCount = result.modified ? result.modified.length : 0;
        return addedCount + ' added, ' + removedCount + ' removed, ' + modifiedCount + ' modified (last 30s)';

      // State Capture
      case 'captureState':
        var localCount = result.localStorage ? Object.keys(result.localStorage).length : 0;
        var sessionCount = result.sessionStorage ? Object.keys(result.sessionStorage).length : 0;
        var cookieCount = result.cookies ? Object.keys(result.cookies).length : 0;
        return localCount + ' localStorage, ' + sessionCount + ' sessionStorage, ' + cookieCount + ' cookies';

      case 'networkSummary':
        var entries = result.entries || [];
        var totalSize = entries.reduce(function(sum, e) { return sum + (e.size || 0); }, 0);
        var totalSizeKB = Math.round(totalSize / 1024);
        return entries.length + ' resources, ' + totalSizeKB + 'KB total';

      // Technical
      case 'domComplexity':
        if (result.metrics) {
          return '[' + (result.grade || '?') + '] ' + result.metrics.totalElements + ' elements, depth ' + result.metrics.maxDepth;
        }
        var rating = result.rating || 'unknown';
        return result.totalElements + ' nodes, depth ' + result.maxDepth + ' (' + rating + ')';

      case 'css':
        if (result.metrics) {
          return '[' + (result.grade || '?') + '] ' + result.metrics.inlineStyleCount + ' inline styles, ' + result.stats.fixable + ' issues';
        }
        return result.issues.length + ' issue(s), ' + result.inlineStyleCount + ' inline styles';

      default:
        // Try to create a generic summary
        if (typeof result === 'object') {
          var keys = Object.keys(result).slice(0, 3);
          return keys.map(function(k) { return k + ': ' + JSON.stringify(result[k]).substring(0, 20); }).join(', ');
        }
        return String(result).substring(0, 100);
    }
  }

  // Format audit result as actionable markdown for AI agent
  // Prioritizes issues by severity and provides fix instructions
  function formatAuditForAgent(auditType, label, result) {
    if (!result) {
      return '**' + label + '**: No data';
    }
    if (result.error) {
      return '**' + label + '**: Error - ' + result.error;
    }

    // Page structure (indicator-structure.js) arrives already as the compact
    // text page-structure.js formats: the outline, its tags and problems.
    if (auditType === 'pageStructure' && typeof result.text === 'string') {
      return '**' + label + '**\n' + result.text;
    }

    var lines = [];
    var grade = result.grade || '?';
    var score = result.score !== undefined ? result.score + '/100' : '';

    lines.push('**' + label + '** [' + grade + (score ? ', ' + score : '') + ']');

    // Handle accessibility audit (AI-optimized format)
    if (auditType === 'accessibility' && result.raw && result.raw.issuesByType) {
      var issues = result.raw.issuesByType;
      var issueKeys = Object.keys(issues);

      if (issueKeys.length === 0) {
        lines.push('No issues found.');
        return lines.join('\n');
      }

      // Sort by impact: critical > serious > moderate > minor
      var impactOrder = { critical: 0, serious: 1, moderate: 2, minor: 3 };
      issueKeys.sort(function(a, b) {
        return (impactOrder[issues[a].impact] || 4) - (impactOrder[issues[b].impact] || 4);
      });

      lines.push('');
      lines.push('**Fix these issues:**');

      // Limit to top 5 most important
      issueKeys.slice(0, 5).forEach(function(key, idx) {
        var issue = issues[key];
        var severity = issue.impact === 'critical' || issue.impact === 'serious' ? 'ERROR' : 'WARN';
        lines.push((idx + 1) + '. **' + issue.ruleId + '** [' + severity + '] - ' + issue.count + ' instance(s)');
        lines.push('   ' + issue.message);
        if (issue.fix) {
          lines.push('   Fix: ' + issue.fix);
        }
        if (issue.examples && issue.examples.length > 0) {
          lines.push('   Target: `' + issue.examples[0].selector + '`');
        }
      });

      if (issueKeys.length > 5) {
        lines.push('');
        lines.push('_+ ' + (issueKeys.length - 5) + ' more issues_');
      }

      return lines.join('\n');
    }

    // Handle security audit
    if (auditType === 'security' && result.raw && result.raw.issuesByType) {
      var issues = result.raw.issuesByType;
      var issueKeys = Object.keys(issues);

      if (issueKeys.length === 0) {
        lines.push('No security issues found.');
        return lines.join('\n');
      }

      lines.push('');
      lines.push('**Security issues:**');

      issueKeys.slice(0, 5).forEach(function(key, idx) {
        var issueList = issues[key];
        var count = issueList.length;
        var first = issueList[0] || {};
        lines.push((idx + 1) + '. **' + key + '** - ' + count + ' instance(s)');
        if (first.message) lines.push('   ' + first.message);
        if (first.selector) lines.push('   Target: `' + first.selector + '`');
      });

      return lines.join('\n');
    }

    // Handle layout issues audit
    if (auditType === 'layoutIssues') {
      var overflows = result.overflows || [];
      var stacking = result.stackingContexts || [];
      var offscreen = result.offscreen || [];
      var totalIssues = overflows.length + stacking.length + offscreen.length;

      if (totalIssues === 0) {
        lines.push('No layout issues found.');
        return lines.join('\n');
      }

      lines.push('');

      if (overflows.length > 0) {
        lines.push('**Overflow Issues** (' + overflows.length + '):');
        overflows.slice(0, 3).forEach(function(item, idx) {
          lines.push((idx + 1) + '. `' + item.selector + '` - ' + item.type + ' overflow');
          lines.push('   Content: ' + item.scrollWidth + 'x' + item.scrollHeight + ', Container: ' + item.clientWidth + 'x' + item.clientHeight);
          lines.push('   Fix: Add overflow handling or resize container');
        });
        if (overflows.length > 3) {
          lines.push('   _+ ' + (overflows.length - 3) + ' more_');
        }
        lines.push('');
      }

      if (stacking.length > 0) {
        lines.push('**Stacking Contexts** (' + stacking.length + '):');
        stacking.slice(0, 3).forEach(function(item, idx) {
          var reasons = item.reason ? item.reason.join(', ') : 'unknown';
          lines.push((idx + 1) + '. `' + item.selector + '` - z-index: ' + item.zIndex);
          lines.push('   Reason: ' + reasons);
        });
        if (stacking.length > 3) {
          lines.push('   _+ ' + (stacking.length - 3) + ' more_');
        }
        lines.push('');
      }

      if (offscreen.length > 0) {
        lines.push('**Offscreen Elements** (' + offscreen.length + '):');
        offscreen.slice(0, 3).forEach(function(item, idx) {
          var dir = item.direction ? item.direction.join(', ') : 'unknown';
          lines.push((idx + 1) + '. `' + item.selector + '` - positioned ' + dir);
          lines.push('   Fix: Check positioning or remove hidden element');
        });
        if (offscreen.length > 3) {
          lines.push('   _+ ' + (offscreen.length - 3) + ' more_');
        }
      }

      return lines.join('\n');
    }

    // Handle other audits with fixable array
    if (result.fixable && result.fixable.length > 0) {
      lines.push('');
      lines.push('**Issues to fix:**');

      result.fixable.slice(0, 5).forEach(function(issue, idx) {
        lines.push((idx + 1) + '. **' + issue.type + '** [' + (issue.severity || 'info').toUpperCase() + ']');
        if (issue.message) lines.push('   ' + issue.message);
        if (issue.fix) lines.push('   Fix: ' + issue.fix);
        if (issue.selector) lines.push('   Target: `' + issue.selector + '`');
      });

      if (result.fixable.length > 5) {
        lines.push('');
        lines.push('_+ ' + (result.fixable.length - 5) + ' more issues_');
      }

      return lines.join('\n');
    }

    // Fallback: use summary if available
    if (result.summary) {
      lines.push(result.summary);
    } else {
      lines.push('Audit complete. Score: ' + (score || 'N/A'));
    }

    return lines.join('\n');
  }

  // Attachment preview state
  var previewState = {
    popup: null,
    highlight: null
  };

  // Show attachment preview on hover
  function showAttachmentPreview(attachment, chipRect) {
    hideAttachmentPreview();

    var popup = document.createElement('div');
    popup.id = '__devtool-attachment-preview';
    popup.style.cssText = STYLES.attachmentPreview;

    if (attachment.type === 'screenshot') {
      // Shrunk-down thumbnail captured at screenshot time, if available.
      var thumb = attachment.data && attachment.data.thumbnail;
      if (thumb) {
        var img = document.createElement('img');
        img.src = thumb;
        img.style.cssText = STYLES.attachmentPreviewImage;
        popup.appendChild(img);
      }
      var info = document.createElement('div');
      info.style.cssText = STYLES.attachmentPreviewElement;
      var area = attachment.data && attachment.data.area;
      var dims = area ? (area.width + '\u00d7' + area.height) : '';
      if (attachment.filePath) {
        info.textContent = (dims ? dims + '\n' : '') + attachment.filePath;
      } else {
        info.textContent = (dims || 'Screenshot') + (thumb ? '' : '\nSaving\u2026');
      }
      popup.appendChild(info);
    } else if (attachment.type === 'element' && attachment.data) {
      // Element preview - show selector and highlight the element
      var info = document.createElement('div');
      info.style.cssText = STYLES.attachmentPreviewElement;
      // tag / selector / text all come from the inspected page (text is the
      // element's raw textContent), so each is escaped before it is markup.
      info.innerHTML = '<strong>' + escapeHtml(attachment.data.tag || 'element') + '</strong>\n' +
        escapeHtml(attachment.data.selector || '') + '\n' +
        (attachment.data.breadcrumb ? '\n<span class="__devtool-preview-crumbs">' + escapeHtml(attachment.data.breadcrumb) + '</span>\n' : '') +
        (attachment.data.text ? '\n"' + escapeHtml(String(attachment.data.text).substring(0, 100)) + '"' : '');
      popup.appendChild(info);

      // Highlight the element on the page. The page is the content frame's
      // document (targetWindow()), not the chrome shell this runs in; the
      // content frame is fullscreen, so its viewport rect maps 1:1 onto the
      // shell's for the position:fixed highlight.
      if (attachment.data.selector) {
        try {
          var pageWin = targetWindow();
          var pageDoc = (pageWin && pageWin.document) ? pageWin.document : document;
          var el = pageDoc.querySelector(attachment.data.selector);
          if (el) {
            var rect = el.getBoundingClientRect();
            var highlight = document.createElement('div');
            highlight.id = '__devtool-preview-highlight';
            highlight.style.cssText = STYLES.elementPreviewHighlight;
            highlight.style.left = rect.left + 'px';
            highlight.style.top = rect.top + 'px';
            highlight.style.width = rect.width + 'px';
            highlight.style.height = rect.height + 'px';
            // position:fixed; mounted into shadow root for style isolation.
            mountRoot().appendChild(highlight);
            previewState.highlight = highlight;
          }
        } catch (e) {
          // Invalid selector, ignore
        }
      }
    } else if (attachment.type === 'sketch' && attachment.data) {
      // Sketch preview - show thumbnail or info
      if (attachment.data.thumbnail) {
        var sketchImg = document.createElement('img');
        sketchImg.src = attachment.data.thumbnail;
        sketchImg.style.cssText = STYLES.attachmentPreviewImage;
        popup.appendChild(sketchImg);
      }
      var sketchInfo = document.createElement('div');
      sketchInfo.style.cssText = STYLES.attachmentPreviewElement;
      var elements = attachment.data.elements || [];
      sketchInfo.innerHTML = '<strong>Sketch</strong>\n' +
        elements.length + ' element' + (elements.length !== 1 ? 's' : '') + '\n' +
        escapeHtml(attachment.summary || '');
      popup.appendChild(sketchInfo);
    } else if ((attachment.type === 'style-edit' || attachment.type === 'style-rule-edit' || attachment.type === 'style-new-rule') && attachment.data) {
      // Style-edit / style-rule-edit preview - show diff of original -> current values
      var styleInfo = document.createElement('div');
      styleInfo.style.cssText = STYLES.attachmentPreviewElement;
      var changes = attachment.data.changes || attachment.data.declarations || [];
      var lines = ['<strong>' + escapeHtml(attachment.data.selector || attachment.type) + '</strong>'];
      for (var ci = 0; ci < changes.length; ci++) {
        var c = changes[ci];
        lines.push(escapeHtml(c.property) + ': ' + (c.original ? escapeHtml(c.original) + ' \u2192 ' : '') + escapeHtml(c.current));
      }
      styleInfo.innerHTML = lines.join('\n');
      popup.appendChild(styleInfo);
    } else if (attachment.type === 'audit' && attachment.data) {
      // Audit preview - show summary
      var auditInfo = document.createElement('div');
      auditInfo.style.cssText = STYLES.attachmentPreviewElement;
      auditInfo.innerHTML = '<strong>' + escapeHtml(attachment.data.auditType || 'Audit') + '</strong>\n' +
        escapeHtml(attachment.summary || '');
      popup.appendChild(auditInfo);
    } else {
      // Default: show summary
      var defaultInfo = document.createElement('div');
      defaultInfo.style.cssText = STYLES.attachmentPreviewElement;
      defaultInfo.textContent = attachment.summary || attachment.label;
      popup.appendChild(defaultInfo);
    }

    // Position the popup above the chip
    mountRoot().appendChild(popup);
    previewState.popup = popup;

    // Calculate position - show above chip, centered
    var popupRect = popup.getBoundingClientRect();
    var left = chipRect.left + (chipRect.width / 2) - (popupRect.width / 2);
    var top = chipRect.top - popupRect.height - 8;

    // Keep within viewport
    left = Math.max(8, Math.min(left, window.innerWidth - popupRect.width - 8));
    if (top < 8) {
      top = chipRect.bottom + 8; // Show below if not enough space above
    }

    popup.style.left = left + 'px';
    popup.style.top = top + 'px';

    // Fade in
    requestAnimationFrame(function() {
      popup.style.opacity = '1';
    });
  }

  // Hide attachment preview
  function hideAttachmentPreview() {
    if (previewState.popup) {
      previewState.popup.parentNode.removeChild(previewState.popup);
      previewState.popup = null;
    }
    if (previewState.highlight) {
      previewState.highlight.parentNode.removeChild(previewState.highlight);
      previewState.highlight = null;
    }
  }

  // Attachment chip creation
  function createChip(attachment) {
    var chip = document.createElement('div');
    chip.style.cssText = STYLES.chip;
    chip.dataset.id = attachment.id;
    chip.style.cursor = 'pointer';

    var icon = document.createElement('span');
    icon.style.cssText = STYLES.chipIcon;
    var iconSvg = ICONS.element;
    if (attachment.type === 'screenshot') iconSvg = ICONS.screenshot;
    else if (attachment.type === 'sketch') iconSvg = ICONS.sketch;
    else if (attachment.type === 'audit') iconSvg = ICONS.audit;
    else if (attachment.type === 'style-edit' || attachment.type === 'style-rule-edit' || attachment.type === 'style-new-rule') iconSvg = ICONS.styleEdit;
    icon.innerHTML = iconSvg;
    chip.appendChild(icon);

    var label = document.createElement('span');
    label.style.cssText = STYLES.chipLabel;
    label.textContent = attachment.label;
    chip.appendChild(label);

    var removeBtn = document.createElement('button');
    removeBtn.style.cssText = STYLES.chipRemove;
    removeBtn.innerHTML = ICONS.x;
    removeBtn.setAttribute('aria-label', 'Remove ' + attachment.label);
    removeBtn.title = 'Remove ' + attachment.label;
    removeBtn.onclick = function(e) {
      e.stopPropagation();
      removeAttachment(attachment.id);
      hideAttachmentPreview();
    };
    removeBtn.onmouseenter = function() { removeBtn.style.color = TOKENS.colors.error; };
    removeBtn.onmouseleave = function() { removeBtn.style.color = TOKENS.colors.textMuted; };
    chip.appendChild(removeBtn);

    // Hover preview handlers
    chip.onmouseenter = function() {
      var rect = chip.getBoundingClientRect();
      showAttachmentPreview(attachment, rect);
    };
    chip.onmouseleave = function() {
      hideAttachmentPreview();
    };

    return chip;
  }

  // addAttachment - now uses reactive store (VanJS)
  // DOM updates automatically via AttachmentAreaComponent
  function addAttachment(type, data) {
    var id = actions.addAttachment(type, data);
    // An attached element must stay visible beside the open popover.
    if (type === 'element' && state.isExpanded) panelLayout.apply();
    return id;
  }

  // removeAttachment - now uses reactive store (VanJS)
  // DOM updates automatically via AttachmentAreaComponent
  function removeAttachment(id) {
    hideAttachmentPreview();
    actions.removeAttachment(id);
  }

  // clearAttachments - now uses reactive store (VanJS)
  function clearAttachments() {
    hideAttachmentPreview();
    actions.clearAttachments();
  }

  // flySent: the sentence lifts out of the composer into its bubble (a ghost
  // copy travels from the textarea to the new bubble, 240ms emphasized), and
  // the Send arrow nudges. Opacity only under reduced motion; skipped where
  // the Web Animations API is missing.
  function flySent(textarea, text) {
    try {
      var T = window.__devtoolTokens;
      var reduce = T ? T.motion().reduce : false;
      var send = state.panel && state.panel.querySelector('.__devtool-send svg');
      if (send && typeof send.animate === 'function' && !reduce) {
        send.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }],
          { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      }
      if (!textarea || !text || typeof textarea.animate !== 'function') return;
      var from = textarea.getBoundingClientRect();
      requestAnimationFrame(function() {
        var bubbles = state.panel ? state.panel.querySelectorAll('.__devtool-thread-msg[data-role="user"] .__devtool-bubble') : [];
        var bubble = bubbles[bubbles.length - 1];
        if (!bubble || typeof bubble.animate !== 'function') return;
        var to = bubble.getBoundingClientRect();
        if (!to.width) return;
        if (reduce) {
          bubble.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 });
          return;
        }
        var dx = from.left + 14 - to.left;
        var dy = from.top + 10 - to.top;
        bubble.animate([
          { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(1.02)', opacity: 0.4 },
          { transform: 'none', opacity: 1 }
        ], { duration: 240, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
      });
    } catch (e) { /* decoration only */ }
  }

  var MAX_MESSAGE_BYTES = 64 * 1024;

  function utf8ByteLength(str) {
    var s = String(str || '');
    var bytes = 0;
    for (var i = 0; i < s.length; i++) {
      var cp = s.charCodeAt(i);
      if (cp < 0x80) bytes += 1;
      else if (cp < 0x800) bytes += 2;
      else if (cp >= 0xd800 && cp <= 0xdbff && s.charCodeAt(i + 1) >= 0xdc00 && s.charCodeAt(i + 1) <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    }
    return bytes;
  }

  function quoteStyleText(text) {
    return '"' + String(text).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function truncateStyleElementText(text, maxRunes) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    var chars = Array.from ? Array.from(s) : s.split('');
    if (chars.length <= maxRunes) return s;
    return chars.slice(0, maxRunes).join('') + '\u2026';
  }

  function describeStyleElementTag(el) {
    var tag = '<' + (el.tag || '');
    if (el.id) tag += ' id="' + el.id + '"';
    if (el.classes && el.classes.length) tag += ' class="' + el.classes.join(' ') + '"';
    tag += '>';
    if (el.text) tag += ' ' + quoteStyleText(el.text);
    return tag;
  }

  function describeGroupedStyleElementJS(el) {
    var copy = {
      selector: el.selector || '',
      tag: el.tag || '',
      id: el.id || '',
      classes: el.classes || [],
      text: el.text ? truncateStyleElementText(el.text, 40) : ''
    };
    var tag = describeStyleElementTag(copy);
    if (copy.selector) return copy.selector + ' ' + tag;
    return tag;
  }

  function narrowOnlyNoteJS(changes) {
    var list = changes || [];
    var seenAt = 0;
    for (var i = 0; i < list.length; i++) {
      var sc = list[i] || {};
      var scope = String(sc.scope || '');
      var m = /max-width\s*:\s*(\d+(?:\.\d+)?)\s*px/i.exec(scope);
      if (m) return 'only on the page below ' + (Math.floor(parseFloat(m[1])) + 1) + 'px';
      m = /\(\s*width\s*<=\s*(\d+(?:\.\d+)?)\s*px\s*\)/i.exec(scope);
      if (m) return 'only on the page below ' + (Math.floor(parseFloat(m[1])) + 1) + 'px';
      m = /\(\s*width\s*<\s*(\d+(?:\.\d+)?)\s*px\s*\)/i.exec(scope);
      if (m) return 'only on the page below ' + Math.round(parseFloat(m[1])) + 'px';
      if (!seenAt && typeof sc.seenAt === 'number' && sc.seenAt > 0) seenAt = Math.round(sc.seenAt);
    }
    if (seenAt > 0) return 'only on the page at ' + seenAt + 'px';
    return 'only on the page at narrow width';
  }

  var styleRuleLocation = window.__devtool_style_descriptions.location;

  function classSelector(name) {
    if (window.CSS && CSS.escape) return '.' + CSS.escape(name);
    return '.' + name.replace(/[\0-\x1f\x7f]|^-?[0-9]|^-$|[^\w\u0080-\uffff-]/g, function(c) {
      if (c === '\0') return '\ufffd';
      if (/[\x01-\x1f\x7f0-9]/.test(c)) return c.slice(0, -1) + '\\' + c.charCodeAt(c.length - 1).toString(16) + ' ';
      return '\\' + c;
    });
  }

  function sourceLine(ch, count) {
    var m = ch.sourceMap;
    var prefix = '    source: ';
    if (m.kind === 'unmapped') return prefix + 'unmapped: ' + m.reason;
    if (m.kind === 'class-swap' || m.kind === 'class-add') {
      var swap = m.kind === 'class-swap';
      var target = swap ? m.to : m.add;
      var on = count > 1 ? 'these ' + count + ' elements' : 'this element';
      var action = swap ? 'swap class ' + m.from + ' → ' + target : 'add class ' + target;
      if (swap && (m.classes || []).indexOf(target) >= 0) action = 'remove class ' + m.from + ' and keep ' + target;
      return prefix + action +
        ' on ' + on + ' (' + (m.framework === 'tailwind' ? 'Tailwind ' : '') + 'utility; ' + classSelector(target) +
        ' sets ' + ch.property + ': ' + m.value + '). Edit the class in the markup, not the stylesheet';
    }
    if (m.nestedLine) return prefix + m.file + ':' + m.line +
      ' — nested rule written as `' + m.nestedLine.trim() + '` inside its parent';
    return prefix + (m.selector || 'selector not in the map') + ' in ' + m.file + ':' + m.line + ':' + m.column +
      (m.kind === 'module' ? ' (CSS module; generated class ' + m.generated + ')' : '') +
      ", from the stylesheet's source map";
  }

  function winningDeclaration(loss) {
    return loss.selector === 'inline style' ? loss.selector : 'the rule with selector ' + loss.selector + ' in ' + loss.sheet;
  }

  function appendChangeNotes(lines, sc) {
    var losses = sc.overriddenBy || [];
    losses.forEach(function(loss) {
      if (loss.selector === 'unknown rule') {
        lines.push('    unverified on: ' + loss.element + ' (could not confirm which declaration wins)');
        return;
      }
      lines.push('    not applied on: ' + loss.element + ' (' + winningDeclaration(loss) + ' wins)');
    });
    if (sc.overriddenCount > losses.length) lines.push('    not applied on: ' + (sc.overriddenCount - losses.length) + ' more');
    appendToken(lines, sc.token);
    appendGridAreas(lines, sc);
    if (sc.property === 'mask-image' && sc.current !== 'none') lines.push('    mask: pointer hits are unchanged');
    if (sc.threeDNote) lines.push('    3d: ' + sc.threeDNote.replace('; added perspective:', '. Also add perspective:'));
    if (sc.tracksNote) {
      lines.push((/^grid-(column|row|area)$/.test(sc.property) ? '    parent grid: ' : '    tracks: ') + sc.tracksNote);
    }
    if (sc.layersOff && sc.layersOff.length) {
      for (var loi = 0; loi < sc.layersOff.length; loi++) {
        if (sc.layersOff[loi] && sc.layersOff[loi].css) {
          lines.push('    layers: off: ' + sc.layersOff[loi].css + ' (the user turned it off; remove it from the rule)');
        }
      }
    }
    if (sc.fontNote) {
      lines.push('    font: ' + sc.fontNote);
    }
  }

  function appendToken(lines, token) {
    if (!token) return;
    var prefix = '    token: the new value equals ';
    if (typeof token === 'string') {
      lines.push(prefix + 'var(' + token + '). Prefer the token if that link is intended.');
    } else if (token.names && token.names.length > 1) {
      var vars = token.names.map(function(name, i) {
        var site = token.definitions && token.definitions[i];
        return 'var(' + name + ')' + (site ? ' (' + site.value + ', ' + site.selector +
          (site.sheet ? ' in ' + site.sheet : '') + (site.evidence ? ', ' + site.evidence : '') + ')' : '');
      });
      var total = token.count > vars.length ? ' (' + token.count + ' tokens with this value)' : '';
      var last = vars.pop();
      lines.push(prefix + vars.join(', ') + ' and ' + last + total + '. No unique token is supported by the evidence. Keep the edited value.');
    }
  }

  function appendGridAreas(lines, change) {
    if (change.property !== 'grid-template-areas') return;
    var css = change.current || '';
    var rows = css.match(/"[^"]*"|'[^']*'/g);
    if (!rows || css.replace(/"[^"]*"|'[^']*'/g, '').trim()) return;
    var cells = rows[0].slice(1, -1).match(/\.+|[^.\s]+/g);
    if (cells) lines.push('    areas: ' + rows.join(' / ') + ' (' + rows.length + ' rows × ' + cells.length + ' columns)');
  }

  function widthLines(lines) {
    var seen = Object.create(null);
    return function(ch) {
      var condition = (ch.scope || '').split(' · ')[0];
      if (ch.widths && !seen[condition]) {
        seen[condition] = true;
        lines.push('    widths: ' + ch.widths);
      }
      if (ch.overriddenAt) {
        var prefix = ch.hiddenBase ? '    hidden: base value overridden ' : '    overridden at: ';
        lines.push(prefix + ch.overriddenAt);
      }
      if (ch.seenAt > 0) lines.push('    seen at: ' + Math.round(ch.seenAt) + 'px in responsive mode');
    };
  }

  function appendProvenance(lines, data, includeTokens) {
    var api = window.__devtool_provenance;
    if (!api) return;
    var markup = api.formatMarkupLine(data.markup);
    if (markup) lines.push('  ' + markup);
    else if (data.markup && data.markup.file && data.markup.file.reason === 'proxy has no project directory') {
      lines.push('  markup: ' + data.markup.file.reason);
    }
    if (includeTokens) {
      if (data.tokenLookupError) lines.push('  tokens: not checked — ' + data.tokenLookupError);
      api.formatTokenLines(data.tokens).forEach(function(line) { lines.push('  ' + line); });
    }
  }

  // formatStyleEditBlock formats a style-edit attachment identically to
  // internal/agentmsg/format.go's formatStyleEditAttachment (invariant I4).
  function formatStyleEditBlock(data) {
    var d = data || {};
    var lines = [];
    lines.push('style-edit: ' + (d.selector || ''));
    if (d.elementGone && d.elements && d.elements.length > 1) {
      lines.push('  note: at least one element left the page after these edits. Use the selectors and elements below.');
    } else if (d.elementGone) {
      lines.push('  note: the element left the page after these edits (a navigation or re-render); find it by the selector and element below');
    }
    if (d.narrowOnly) {
      lines.push('  note: ' + narrowOnlyNoteJS(d.changes));
    }
    if (d.elements && d.elements.length > 0) {
      var selCount = d.selection && typeof d.selection.selected === 'number' ? d.selection.selected : 0;
      if (selCount > d.elements.length) {
        lines.push('  elements (' + d.elements.length + ' of ' + selCount + ' selected):');
      } else {
        lines.push('  elements (' + d.elements.length + '):');
      }
      for (var ei = 0; ei < d.elements.length; ei++) {
        lines.push('    ' + describeGroupedStyleElementJS(d.elements[ei]));
      }
    } else if (d.element && d.element.tag) {
      lines.push('  element: ' + describeStyleElementTag(d.element));
    }
    appendProvenance(lines, d);
    var widths = widthLines(lines);
    var n = d.elements && d.elements.length || 1;
    var subject = n > 1 ? 'these ' + n + ' elements' : 'this element';
    var seChanges = d.changes || [];
    var baseChanges = Object.create(null);
    seChanges.forEach(function(ch, i) {
      if (ch.kind !== 'revert' && (!ch.scope || ch.scope === 'inline')) baseChanges[ch.property] = i;
    });
    for (var sci = 0; sci < seChanges.length; sci++) {
      var sc = seChanges[sci];
      var scope = sc.scope || 'inline';
      var how = sc.resize === 'move' ? ', moved with the drag handle' : (sc.resize ? ', resized with the handles' : '');
      var suffix = ' (' + (scope === 'inline' ? 'base style' : scope) + ')';
      if (sc.kind === 'revert') suffix += ' — revert the earlier change';
      var src = sc.source;
      var parts = scope.split(' · ');
      var authored = sc.kind !== 'revert' && src && !src.base && !src.via &&
        (!src.media || src.media === parts[0]) && (!src.container || src.container === parts[0]) && src.value;
      var old = authored || sc.original;
      var label = !authored && sc.kind !== 'revert' && old && !sc.matchesSource ? ' (computed)' : '';
      var revert = sc.kind === 'revert' ? window.__devtool_style_descriptions.revert(sc, subject) : null;
      var current = revert ? revert.current : sc.current;
      lines.push('  ' + sc.property + ': ' + old + label + ' \u2192 ' + current + suffix + how);
      var rendered = sc.rendered || sc.original;
      if (!sc.matchesSource && rendered && rendered !== old) lines.push('    now: ' + rendered + ' (computed)' + (sc.renderedAt ? ' at ' + sc.renderedAt : ''));
      if (sc.resize === 'resize' && sc.box) lines.push('    box: ' + sc.box);
      if (sc.fixedNote) {
        lines.push('    ' + sc.fixedNote);
      }
      if (sc.resize === 'move' && sc.property === 'transform' && n > 1) {
        lines.push('    move: the offset is how far the user dragged each element. Place them in the layout (margin, inset, grid or flex placement) unless this design positions with transforms');
      } else if (sc.resize === 'move' && sc.property === 'transform') {
        lines.push('    move: the offset is how far the user dragged the element from where it started. Place it in the layout (margin, inset, grid or flex placement) unless this design positions with transforms');
      }
      var mapping = sc.sourceMap;
      var classEdit = mapping && (mapping.kind === 'class-swap' || mapping.kind === 'class-add');
      if (sc.kind === 'revert') {
        var guidance = revert.guidance;
        if (guidance) {
          lines.push('    rule: ' + guidance);
          continue;
        }
      } else if (classEdit && scope !== 'inline') {
        var target = mapping.kind === 'class-add' ? mapping.add : mapping.to;
        var variant = target.slice(0, target.lastIndexOf(':') + 1);
        lines.push('    applies: only ' + scope + ' — the ' + (variant ? variant + ' ' : '') + 'variant class covers it');
      } else if (parts[1] && parts[0].charAt(0) === '@' && parts[1].charAt(0) === ':') {
        lines.push('    applies: write it in a ' + parts[1] + ' rule inside ' + parts[0] + ' for ' + subject);
      } else if (/::(?:before|after)$/.test(scope)) {
        lines.push('    applies: only the ' + scope + ' pseudo-element; write it in a ' + scope + ' rule for ' + subject);
      } else if (scope.indexOf('@container ') === 0) {
        lines.push('    applies: only inside ' + scope + '; write it in a @container rule for ' + subject);
      } else if (scope !== 'inline' && String(sc.property || '').indexOf('--') !== 0) {
        var baseIndex = baseChanges[sc.property];
        var instruction = baseIndex == null ? 'leaving the base rule alone' :
          'in addition to the base change ' + (baseIndex < sci ? 'above' : 'below');
        lines.push('    applies: only ' + scope + '; write it in a ' + scope + ' rule for ' + subject + ', ' + instruction);
      }
      appendChangeNotes(lines, sc);
      widths(sc);
      if (sc.overridesRuleSelector) {
        lines.push('    note: ' + subject + (n > 1 ? ' also override' : ' also overrides') + ' the rule edit for ' + sc.overridesRuleSelector + ' below');
      }
      var sourceAction = classEdit || (typeof sc.token === 'string' && sc.token);
      if (src && src.selector) {
        if (src.base && !sourceAction) lines.push('    rule: no declaration identified for this exact scope; add one for ' + subject);
        lines.push((src.base ? '    base: ' : '    rule: ') + styleRuleLocation(src) +
          ' sets ' + (src.via || sc.property) + ': ' + src.value +
          (src.important ? ' !important' : '') +
          (src.via ? ' (' + sc.property + ' is set through the ' + src.via + ' shorthand)' : ''));
      } else if (src && src.unreadable > 0) {
        var hrefs = src.unreadableHrefs || [];
        hrefs.forEach(function(href) { lines.push('    rule: ' + href + ' — unverified (sheet not readable)'); });
        if (!hrefs.length) lines.push('    rule: unverified (unreadable stylesheets: ' + src.unreadable + ')');
        if (revert) lines.push('    Restore the previous value where you made the change, or remove the declaration if you added it.');
      } else if (!sourceAction) {
        lines.push('    rule: no declaration identified for this exact scope; add one for ' + subject);
      }
      if (mapping && !(src && src.none && !src.selector && !src.unreadable &&
          mapping.kind === 'unmapped' && mapping.reason === 'no generated utility sets ' + sc.property + ': ' + sc.current)) {
        lines.push(sourceLine(sc, n));
      }
      if (!classEdit && sc.source && sc.source.selector) {
        var others = sc.source.shared + 1 - n;
        if (others > 0) {
          lines.push('    shared: that rule also matches ' + others + (others === 1 ? ' other element' : ' other elements') +
            (sc.hiddenBase ? '. Keep the base change limited to ' + subject + '. It will stay hidden while the breakpoint rules win.' :
              '. Give only ' + subject + ' a separate class or rule.'));
        }
      }
    }
    if (d.reactProps && d.reactProps.component) {
      lines.push('  component: ' + d.reactProps.component + (d.reactProps.source ? ' (' + d.reactProps.source + ')' : ''));
    }
    if (d.screenshots) {
      if (d.screenshots.before && !/^ctx_/.test(d.screenshots.before)) lines.push('  before: ' + d.screenshots.before);
      if (d.screenshots.after && !/^ctx_/.test(d.screenshots.after)) lines.push('  after: ' + d.screenshots.after);
    }
    return lines.join('\n');
  }

  // formatStyleRuleEditBlock formats a style-rule-edit attachment identically
  // to internal/agentmsg/format.go's formatStyleRuleEditAttachment (invariant I4).
  function formatStyleRuleEditBlock(data) {
    var d = data || {};
    var lines = [];
    var selector = d.selector || '';
    var matches = typeof d.matches === 'number' ? Math.round(d.matches) : 0;
    var elemWord = matches === 1 ? 'element' : 'elements';
    var widths = widthLines(lines);
    if (d.type === 'style-new-rule') {
      lines.push('style-new-rule: ' + selector + ' (matches ' + matches + ' ' + elemWord + '; the user chose this selector)');
    } else {
      var reach = (d.changes || []).some(function(ch) { return typeof ch.verifiedCount === 'number'; }) ?
        '' : 'matches ' + matches + ' ' + elemWord + '; ';
      lines.push('style-rule-edit: ' + selector + ' (' + reach + 'the user chose to change the rule)');
    }
    appendProvenance(lines, d);
    if (d.unreadable > 0) {
      lines.push('  note: ' + d.unreadable + ' cross-origin stylesheet' + (d.unreadable === 1 ? '' : 's') +
        ' could not be read. Their declarations are unverified.');
    }
    if (d.type === 'style-new-rule') {
      if (d.scope) lines.push('  scope: ' + d.scope);
      (d.declarations || []).forEach(function(ch) { lines.push('  add: ' + ch.property + ': ' + ch.current); appendChangeNotes(lines, ch); widths(ch); });
      lines.push('  place: ' + d.placement);
    } else {
      if (d.scope) {
        var kind = d.scope.indexOf(' · :') >= 0 ? 'combination' : d.scope.indexOf('::') === 0 ? 'pseudo-element' : d.scope.charAt(0) === ':' ? 'state' : 'condition';
        lines.push('  scope: ' + d.scope + '; this edits the rule for that ' + kind + ' only, not the base rule');
      }
      if (d.source && d.source.selector) {
        var topWhere = styleRuleLocation(d.source);
        lines.push('  rule: ' + topWhere);
      }
    }
    if (d.members && d.members.length > 0) {
      lines.push('  ' + (d.type === 'style-new-rule' ? 'matches' : 'selected') + ' (' + d.members.length + '):');
      for (var mi = 0; mi < d.members.length; mi++) {
        lines.push('    ' + describeGroupedStyleElementJS(d.members[mi]));
      }
    }
    var changes = d.changes || [];
    for (var ci = 0; ci < changes.length; ci++) {
      var sc = changes[ci];
      lines.push('  ' + sc.property + ': ' + sc.original + ' \u2192 ' + sc.current);
      if (typeof sc.verifiedCount === 'number') {
        var losses = sc.overriddenBy || [], checked = sc.verifiedCount + (sc.overriddenCount || 0);
        lines.push('    reach: ' + matches + ' ' + elemWord, '    checked: ' + checked, '    confirmed: ' + sc.verifiedCount);
        losses.forEach(function(loss) {
          lines.push(loss.selector === 'unknown rule' ?
            '    unverified on: ' + loss.element + ' (could not confirm which declaration wins)' :
            '    overridden on: ' + loss.element + ' (' + winningDeclaration(loss) + ' wins)');
        });
        if (sc.overriddenCount > losses.length) lines.push('    more unconfirmed: ' + (sc.overriddenCount - losses.length));
        if (matches > checked) lines.push('    unchecked: ' + (matches - checked));
        sc = Object.assign({}, sc, { overriddenBy: [], overriddenCount: 0 });
      }
      widths(sc);
      appendChangeNotes(lines, sc);
      if (sc.source && sc.source.selector) {
        var where = styleRuleLocation(sc.source);
        if (sc.source.value) {
          lines.push('    rule: ' + where +
            ' sets ' + (sc.source.via || sc.property) + ': ' + sc.source.value +
            (sc.source.important ? ' !important' : '') +
            (sc.source.via ? ' (' + sc.property + ' is set through the ' + sc.source.via + ' shorthand)' : ''));
        } else {
          lines.push('    rule: ' + where + ' (added ' + sc.property + ')');
        }
      }
      if (sc.sourceMap) lines.push(sourceLine(sc));
    }
    return lines.join('\n');
  }

  // Pack rendered blocks before sending anything. Repack if numbering
  // increases the number of parts (including a new digit in the total).
  function panelParts(prompt, blocks) {
    var context = '\n---\n**Context from page:** ' + window.location.href + '\n\n';
    var footer = '\n\n*Use `proxy exec` to inspect or interact with the page.*';
    var overhead = utf8ByteLength(context + footer);
    var sizes = blocks.map(utf8ByteLength);
    var total = 1, result;
    do {
      result = [];
      var end = 0;
      do {
        var start = end;
        var label = total === 1 ? '' : 'part ' + (result.length + 1) + ' of ' + total + '\n';
        var text = result.length ? '' : prompt;
        var used = utf8ByteLength(label + text);
        if (used > MAX_MESSAGE_BYTES) return null;
        while (end < blocks.length) {
          var extra = sizes[end] + (end === start ? overhead + (text ? 1 : 0) : 1);
          if (used + extra > MAX_MESSAGE_BYTES) break;
          used += extra;
          end++;
        }
        if (start === end && !text) return null;
        var body = end === start ? '' : (text ? '\n' : '') + context + blocks.slice(start, end).join('\n') + footer;
        result.push({ start: start, end: end, prompt: label + text, message: label + text + body });
      } while (end < blocks.length);
      if (result.length === total) return result;
      total = result.length;
    } while (true);
  }

  // Track only unfinished picks. Never serialize a Promise or a DOM element.
  var pendingPicks = new Map();
  function resolvePick(id, element, api) {
    if (!api) return;
    // Register the claim deadline first so settled evidence survives the outer timeout.
    async function lookup(method) { return api[method](element); }
    var markupLookup = lookup('forElement');
    var timer;
    var deadline = new Promise(function(_, reject) {
      timer = setTimeout(function() { reject(new Error('provenance did not finish within 5s')); }, 5000);
    });
    var done = Promise.allSettled([
      Promise.race([markupLookup, deadline]), Promise.race([lookup('tokensFor'), deadline])
    ]).then(function(results) {
      var markup = results[0].status === 'fulfilled' ? results[0].value : {
        file: {status: 'not_found', method: 'provenance', reason: results[0].reason?.message || 'lookup failed'}
      };
      var tokens = results[1].status === 'fulfilled' ? results[1].value : [];
      clearTimeout(timer);
      pendingPicks.delete(id);
      store.attachments.val = store.attachments.val.map(function(a) {
        if (a.id !== id) return a;
        var data = Object.assign({}, a.data, {markup: markup, tokens: tokens});
        if (results[1].status === 'rejected') data.tokenLookupError = results[1].reason?.message || 'token lookup failed';
        return Object.assign({}, a, {data: data});
      });
      state.attachments = store.attachments.val;
    });
    pendingPicks.set(id, done);
  }

  var waitingForAttachments = false;
  function handleSend() {
    return sendMessage();
  }

  // Only a send from the composer owns its draft. A board can be dismissed
  // while evidence is loading, so check again just before delivery.
  function sendMessage(text, canSend) {
    if (waitingForAttachments) return { sent: false, reason: 'The panel is still preparing attachments.' };
    var page = targetWindow();
    var editor = page && page.__devtool_style_editor;
    var mapping = editor && editor.pendingAttachments && editor.pendingAttachments();
    var waits = state.attachments.map(function(a) { return pendingPicks.get(a.id); }).filter(Boolean);
    if (mapping) waits.push(mapping);
    if (waits.length) {
      waitingForAttachments = true;
      return Promise.all(waits).finally(function() {
        waitingForAttachments = false;
      }).then(function() {
        if (!canSend) return sendMessage(text);
        return Promise.resolve(canSend(true)).then(function(ok) {
          return ok ? sendMessage(text, canSend) : { sent: false, cancelled: true };
        });
      }, function(error) {
        state.lastSendError = 'Could not prepare attachments: ' + (error && error.message || 'lookup failed');
        showMicroToast(state.lastSendError, TOKENS.colors.error);
        return { sent: false, reason: state.lastSendError };
      });
    }
    if (canSend && !canSend()) return { sent: false, cancelled: true };
    var composer = text === undefined;
    var textarea = composer && getInMount('__devtool-message');
    var userMessage = composer ? (textarea ? textarea.value.trim() : '') : text;

    if (!userMessage && state.attachments.length === 0) return { sent: false, reason: 'Nothing to send.' };

    var hintShown = false;
    var blocks = state.attachments.map(function(att) {
      // Keep the records intact for the overlay, but print the page hint once.
      if (att.data && att.data.markup && att.data.markup.hint) {
        if (hintShown) {
          var markup = Object.assign({}, att.data.markup);
          delete markup.hint;
          att = Object.assign({}, att, {data: Object.assign({}, att.data, {markup: markup})});
        }
        hintShown = true;
      }
      var parts = [];
      if (att.type === 'screenshot') {
        var desc = '- Screenshot';
        if (att.filePath) {
          desc += ' (`' + att.filePath + '`)';
        }
        desc += ': ' + att.summary;
        parts.push(desc);
      } else if (att.type === 'element') {
        parts.push('- Element: `' + att.data.selector + '` (' + att.data.tag + ')');
        appendProvenance(parts, att.data, true);
        var ps = window.__devtool_page_structure;
        if (att.data.context && ps && ps.formatElementContext) {
          var ctxText = ps.formatElementContext(att.data.context, '  ');
          if (ctxText) parts.push(ctxText);
        }
      } else if (att.type === 'sketch') {
        parts.push('- Sketch: ' + att.summary);
      } else if (att.type === 'style-edit') {
        parts.push(formatStyleEditBlock(att.data));
      } else if (att.type === 'style-rule-edit' || att.type === 'style-new-rule') {
        parts.push(formatStyleRuleEditBlock(att.data));
      } else if (att.type === 'audit') {
        // Format audit result as actionable markdown summary
        parts.push('');
        parts.push(formatAuditForAgent(att.data.auditType, att.data.label, att.data.result));
      }
      return parts.join('\n');
    });

    var messages = panelParts(userMessage, blocks);
    if (!messages) {
      var sizeReason = 'One message or attachment block exceeds the 64 KB limit. Shorten it before sending.';
      state.lastSendError = sizeReason;
      var toast = window.__devtool_toast;
      if (toast && typeof toast.show === 'function') {
        toast.show({ type: 'error', title: 'Message too large', message: sizeReason });
      }
      if (typeof showMicroToast === 'function') {
        showMicroToast(sizeReason);
      }
      return { sent: false, reason: sizeReason };
    }
    state.lastSendError = null;

    // Send via panel_message. core.send returns false when the socket is not
    // open (e.g. reconnecting); the message did not go out, so keep the text,
    // the attachments and the panel for a retry instead of clearing them.
    for (var i = 0; i < messages.length; i++) {
      var part = messages[i];
      var attachments = state.attachments.slice(part.start, part.end);
      var clientId = thread.addUserMessage(part.prompt || '(attachments only)', attachments.length,
        attachments.map(function(a) { return I.describeAttachment(a).label; }));
      var sent = core.send('panel_message', {
        timestamp: Date.now(),
        payload: {
          client_id: clientId,
          message: part.message,
          prompt: part.prompt,
          attachments: attachments.map(function(a) {
            // For screenshots, omit binary area data — already sent via screenshot_capture event.
            // For other types (audit, element, sketch), include data payload used by the overlay.
            var area = a.data && a.data.area;
            var att = {
              id: a.id,
              type: a.type,
              selector: a.data && a.data.selector,
              tag: a.data && a.data.tag,
              text: a.data && a.data.text,
              summary: a.summary,
              filePath: a.filePath || null
            };
            if (a.type === 'screenshot') {
              att.area = area ? { x: area.x, y: area.y, width: area.width, height: area.height } : null;
            } else {
              att.area = area || null;
              att.data = a.data;
            }
            return att;
          }),
          url: window.location.href,
          request_notification: state.requestNotification
        }
      });

      if (!sent) {
        thread.handleAck({ client_id: clientId, status: 'failed', error: 'not connected to the proxy, try again' });
        if (i) {
          state.lastSendError = 'Sent ' + i + ' of ' + messages.length + ' parts. The remaining attachments are still in the panel.';
          showMicroToast(state.lastSendError);
          if (textarea) textarea.value = '';
          if (composer) store.message.val = '';
          state.attachments.slice(0, part.start).forEach(function(a) { removeAttachment(a.id); });
        } else state.lastSendError = 'Not connected to the proxy. Try again.';
        return { sent: false, reason: state.lastSendError };
      }
    }

    if (composer) {
      flySent(textarea, userMessage);
      if (textarea) textarea.value = '';
      store.message.val = '';
    }
    clearAttachments();
    return { sent: true };
  }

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
        addAttachment('screenshot', {
          label: 'Full screen (' + w + '\u00d7' + h + ')',
          summary: 'Full screen screenshot ' + w + 'x' + h,
          area: { x: 0, y: 0, width: w, height: h },
          imageBuffer: imageBuffer
        });
        togglePanel(true);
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
          addAttachment('screenshot', {
            label: w + '\u00d7' + h + ' area',
            summary: 'Screenshot area at (' + x + ',' + y + ') size ' + w + 'x' + h,
            area: { x: x, y: y, width: w, height: h },
            imageBuffer: imageBuffer,
            thumbnail: thumbnail
          });
          togglePanel(true);
        });
      } else {
        togglePanel(true);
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
        togglePanel(true);
      }
    }
    // Escape via the shared overlay stack (top-most surface only); document
    // listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('indicator-screenshot', function() {
        cleanup();
        togglePanel(true);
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
    togglePanel(false);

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

        var id = addAttachment('element', meta);
        resolvePick(id, hovered, pageWin.__devtool_provenance);
      }

      togglePanel(true);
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
        togglePanel(true);
      }
    }
    // Escape via the shared overlay stack (top-most surface only); document
    // listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('indicator-element', function() {
        cleanup();
        togglePanel(true);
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

  // Sketch mode - opens sketch, on save adds as attachment
  function openSketch(opts) {
    togglePanel(false);
    // Run sketch in the content frame so its overlay draws over the real page,
    // not over the shell (where it would float above an opaque iframe). The
    // attach closure stays a shell function — it captures addAttachment/
    // togglePanel here and runs them in the shell when the content frame fires
    // it (same-origin cross-frame call).
    var w = targetWindow();
    if (!w.__devtool_sketch) return;
    // sketchId -> attachment id, so an edited sketch replaces its own chip.
    state.sketchChips = state.sketchChips || {};

    var attach = function(sketchData) {
      var count = sketchData.elementCount;
      // sketch.js hands over {sketch: toJSON(), image, thumbnail (a chip-sized
      // crop of the marked region), summary, shapes, labels, caption,
      // elementCount, sketchId, captureState, compose}; the shapes live under
      // sketch.elements, each annotated with what it means on the page.
      var data = {
        label: 'Sketch \u00b7 ' + count + (count === 1 ? ' shape' : ' shapes'),
        // The readable digest ("4 shapes: 1) row of 3 equal boxes ...") is
        // what the agent reads beside the image file.
        summary: sketchData.summary || ('Sketch with ' + count + ' elements'),
        elements: (sketchData.sketch && sketchData.sketch.elements) || sketchData.elements || [],
        elementCount: count,
        shapes: sketchData.shapes || [],
        labels: sketchData.labels || [],
        // Second line for the chip: "Paid, Pending, Invoiced · 3 boxes".
        caption: sketchData.caption || '',
        sketchId: sketchData.sketchId || null,
        // 'capturing' -> 'page' (picture of the page + ink) | 'shapes-only'.
        captureState: sketchData.captureState || 'capturing',
        // The chip can reopen the drawing: targetWindow().__devtool_sketch.edit().
        editable: true,
        sketch: sketchData.sketch,
        image: sketchData.image,
        imageKind: sketchData.imageKind || 'sketch',
        thumbnail: sketchData.thumbnail || null
      };
      // Re-attaching an edited sketch replaces the chip it came from.
      var prev = data.sketchId && state.sketchChips[data.sketchId];
      if (prev && state.attachments.some(function(a) { return a.id === prev; })) removeAttachment(prev);
      // addAttachment sends sketch_capture (the proxy saves `image` as a PNG
      // and resolves its path into the panel message). The stored copy then
      // drops the base64 so it is not resent inside panel_message.
      var id = addAttachment('sketch', data);
      if (data.sketchId) state.sketchChips[data.sketchId] = id;
      delete data.image;
      delete data.sketch;

      togglePanel(true);

      // Upgrade the image to the sketch drawn over the page once the capture
      // lands. The proxy keeps the newest image for this id; if the message
      // was already sent, the sketch-only image it carried stands.
      if (typeof sketchData.compose === 'function') {
        sketchData.compose(function(result) {
          data.imageKind = result.imageKind;
          data.captureState = result.captureState || (result.imageKind === 'page' ? 'page' : 'shapes-only');
          data.thumbnail = result.thumbnail || data.thumbnail;
          var pending = null;
          state.attachments.forEach(function(a) { if (a.id === id) pending = a; });
          if (result.error) {
            data.imageError = result.error;
            // No silent downgrade: the agent is told its image lacks the page.
            if (pending) pending.summary += ' (image shows the sketch alone: ' + result.error + ')';
          }
          if (result.imageKind !== 'page' || !pending) return;
          core.send('sketch_capture', {
            id: id,
            timestamp: Date.now(),
            data: { elementCount: count, image: result.image, sketch: sketchData.sketch, imageKind: 'page' }
          });
        });
      }
    };

    w.__devtool_sketch.onSave = attach;
    // Kept for edit(): "Edit sketch" (chip or compare pill) reattaches here.
    w.__devtool_sketch.attachHandler = attach;
    if (opts && opts.edit && typeof w.__devtool_sketch.edit === 'function') {
      w.__devtool_sketch.edit();
    } else {
      w.__devtool_sketch.toggle();
    }
  }

  // Design mode - start design iteration for an element
  function startDesignMode() {
    togglePanel(false);
    var w = targetWindow();
    if (w.__devtool_design) {
      w.__devtool_design.start();
    } else {
      console.error('[Indicator] Design module not loaded');
      togglePanel(true);
    }
  }

  // Design board - the wireframe / hi-fi page editor, in the content frame like
  // sketch mode. It opens only from this button, sketch's More menu, or the
  // board tool when the user asked their AI for a board. A board that is
  // already open keeps its unsaved work: board.open() would replace it.
  function startDesignBoard() {
    togglePanel(false);
    var board = targetWindow().__devtool_board;
    if (!board) {
      console.error('[Indicator] Board module not loaded');
      togglePanel(true);
      return;
    }
    if (!board.isOpen()) board.open();
  }

  // The same editor, drawn on the app's page. The board asks what to design
  // (this route's content area, or a place beside an element); a board already
  // open can be moved there.
  function startDesignOnPage() {
    togglePanel(false);
    var board = targetWindow().__devtool_board;
    if (!board || !board.startOnPage) {
      console.error('[Indicator] Board module not loaded');
      togglePanel(true);
      return;
    }
    board.startOnPage();
  }

  // Inspect mode - open style editor for hover-to-select. Runs in the content
  // frame so elementFromPoint resolves real page elements instead of the
  // content iframe (the always-wrap shell symptom).
  function startInspectMode() {
    var w = targetWindow();
    if (w.__devtool_style_editor) {
      w.__devtool_style_editor.open();
    } else {
      console.error('[Indicator] Style editor module not loaded');
    }
  }

  // Page structure - the panel's Structure view (indicator-structure.js).
  function openPageStructure() {
    togglePanel(true);
    switchTab('structure');
  }

  // Responsive mode - open the live-iframe responsive workbench
  function startResponsiveMode() {
    togglePanel(false);
    if (window.__devtool_responsive && window.__devtool_responsive.toggle) {
      window.__devtool_responsive.toggle();
    } else {
      console.error('[Indicator] Responsive mode module not loaded');
      togglePanel(true);
    }
  }

  // Panel toggle
  function togglePanel(show) {
    // Guard against a hotkey arriving before createUI() built the panel
    // (the handler is registered at script-eval time, ahead of DOM ready).
    if (!state.panel) return;
    var shouldShow = show !== undefined ? show : !state.isExpanded;
    state.isExpanded = shouldShow;

    if (shouldShow) {
      showInspectHintOnce();
      // A preview already visible before the panel opened must not linger
      // above it during the panel's enter transition.
      hideOutputPreview();
      hideReceiptPill();
      // Register on the shared Escape stack so Esc closes the panel when it
      // is the top-most devtool surface.
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('indicator-panel', function() {
          togglePanel(false);
        });
      }
      // Focus management: remember where the user was, move focus into the
      // panel; restored on close below.
      state.prevFocus = document.activeElement;
      // A close still inside its fade must not hide the panel we reopen now.
      clearTimeout(state.panelHideTimeout);
      state.panelHideTimeout = null;
      applyTheme();
      panelLayout.apply();
      state.panel.style.display = 'flex';
      state.panel.style.pointerEvents = '';
      // Promote the panel to a compositor layer just for the duration of the
      // 0.2s opacity+transform transition. Cleared below after the transition
      // completes so we don't pin GPU memory for an idle panel.
      state.panel.style.willChange = 'transform, opacity';
      // Re-render active tab now that panel is visible
      switchTab(state.activeTab);
      requestAnimationFrame(function() {
        // destroy() or a close may land before this frame.
        if (!state.panel || !state.isExpanded) return;
        state.panel.style.opacity = '1';
        state.panel.style.transform = 'none';
      });
      // Release will-change after the enter transition settles (0.2s +
      // small safety margin). Stored on state so rapid toggles replace it.
      clearTimeout(state.panelWillChangeTimeout);
      state.panelWillChangeTimeout = setTimeout(function() {
        if (state.panel && state.isExpanded) {
          state.panel.style.willChange = 'auto';
        }
      }, 300);
      try { state.panel.focus({ preventScroll: true }); } catch (e) { try { state.panel.focus(); } catch (e2) {} }
    } else {
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('indicator-panel');
      }
      // Restore focus to wherever the user was before the panel opened.
      if (state.prevFocus && typeof state.prevFocus.focus === 'function' && state.prevFocus.isConnected) {
        try { state.prevFocus.focus({ preventScroll: true }); } catch (e) { /* focus restore is best-effort */ }
      }
      state.prevFocus = null;
      closeHeaderMenus(null);
      if (state.activeTab === 'structure' && I.leaveStructureTab) I.leaveStructureTab();
      // The bug was held still as the popover's anchor; re-check it now.
      scheduleBugPlacement(400);
      state.panel.style.willChange = 'transform, opacity';
      // A closing panel stops taking clicks now, not when its fade ends: a
      // tool button closes it and the user's next click is meant for the page.
      state.panel.style.pointerEvents = 'none';
      state.panel.style.opacity = '0';
      state.panel.style.transform = panelLayout.closedTransform();
      // Release the app's inset now so it reflows while the drawer fades.
      panelLayout.apply();
      clearTimeout(state.panelWillChangeTimeout);
      // Stored so a reopen (or destroy) inside the fade can cancel it; the
      // guard covers a callback already queued when that happens.
      clearTimeout(state.panelHideTimeout);
      state.panelHideTimeout = setTimeout(function() {
        state.panelHideTimeout = null;
        if (!state.panel || state.isExpanded) return;
        state.panel.style.display = 'none';
        state.panel.style.willChange = 'auto';
      }, 200);
      // Stop tab updates
      if (state.tabUpdateInterval) {
        clearInterval(state.tabUpdateInterval);
        state.tabUpdateInterval = null;
      }
    }
  }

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
  var bugHome = null;
  // A home set by the host page (setHome), used over bugHome and never saved.
  var hostHome = null;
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
    var toPage = shellToPage(pageWin, v);
    var home = hostHome || bugHome || state.position;
    var maxX = Math.max(0, v.w - BUG_PX);
    var maxY = Math.max(0, v.h - BUG_PX);
    // What the host covers left of its minX is not page, so it samples as clear.
    var minX = Math.max(PLACE_MARGIN, (hostHome && hostHome.minX) || 0);
    var clear = function(x, y) {
      var spot = { left: x, top: v.h - y - BUG_PX, right: x + BUG_PX, bottom: v.h - y };
      if (rectMeetsChaosBar(spot, v)) return false;
      var r = toPage(spot);
      return !rectMeetsCompareBar(r) && !bugCoversContent(doc, r);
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
    refreshReceiptPill();
  }

  function moveBugTo(x, y) {
    var bug = state.bug;
    state.position = { x: x, y: y };
    if (!IND_MOTION.reduce) {
      bug.style.transition = 'transform 0.2s ease, box-shadow 0.2s ease, left 0.35s cubic-bezier(0.16,1,0.3,1), bottom 0.35s cubic-bezier(0.16,1,0.3,1)';
      setTimeout(function() {
        if (state.bug === bug) bug.style.transition = IND_MOTION.transition('transform 0.2s ease, box-shadow 0.2s ease');
        positionSparkline();
      }, 400);
    }
    bug.style.left = x + 'px';
    bug.style.bottom = y + 'px';
    var h = hostHome || bugHome;
    bug.setAttribute('data-placed', (h && (x !== h.x || y !== h.y)) ? 'moved' : 'home');
    positionSparkline();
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
    refreshReceiptPill();
    scheduleBugPlacement(250);
  }

  function onPlacementResize() { scheduleBugPlacement(300); }

  function startBugPlacement() {
    bugHome = { x: state.position.x, y: state.position.y };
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
      positionSparkline();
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
        bugHome = { x: state.position.x, y: state.position.y };
        hostHome = null; // the developer's drag wins over a host-set home
        state.bug.setAttribute('data-placed', 'home');
        savePrefs();
        setTimeout(function() { state.isDragging = false; scheduleBugPlacement(150); }, 0);
      } else {
        togglePanel();
      }
    }

    try { core.beginDragShield(); } catch (e) { /* optional */ }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  // Connection-state presentation.
  //
  // Hue alone is not an accessible signal (red/green is the most common
  // colour-vision deficiency), so each state also carries a distinct
  // *intensity* — fill opacity and glow strength step down monotonically —
  // and a distinct *shape*: connected is a solid disc, connecting is a ring
  // with a hollow core, disconnected is a hollow ring. Any one of the three
  // channels is sufficient to tell the states apart.
  var CONN_STATES = {
    connected: {
      color: function() { return TOKENS.colors.success; },
      opacity: '1',
      // Solid disc + strong halo.
      shadow: function() { return '0 0 0 3px ' + rgbaOf(TOKENS.colors.success, 0.35); },
      label: 'agnt connected'
    },
    connecting: {
      color: function() { return TOKENS.colors.warning; },
      opacity: '0.82',
      // Hollow core (inset) => reads as a ring, plus a weaker halo.
      shadow: function() {
        return 'inset 0 0 0 3px ' + rgbaOf(TOKENS.colors.warning, 0.95) +
          ', inset 0 0 0 6px ' + rgbaOf(TOKENS.colors.surface, 0.9) +
          ', 0 0 0 2px ' + rgbaOf(TOKENS.colors.warning, 0.22);
      },
      label: 'agnt reconnecting'
    },
    disconnected: {
      color: function() { return TOKENS.colors.error; },
      opacity: '0.6',
      // Fully hollow, no halo — the dimmest, emptiest of the three.
      shadow: function() {
        return 'inset 0 0 0 3px ' + rgbaOf(TOKENS.colors.error, 0.9) +
          ', inset 0 0 0 7px ' + rgbaOf(TOKENS.colors.surface, 0.95);
      },
      label: 'agnt disconnected'
    }
  };

  // #rgb / #rrggbb -> rgba(). Falls back to the input untouched for any other
  // notation so a token change cannot break the dot.
  function rgbaOf(hex, alpha) {
    // Colour tokens are var() references: mix those with transparent.
    if (typeof hex === 'string' && hex.indexOf('var(') === 0) {
      return 'color-mix(in srgb, ' + hex + ' ' + Math.round(alpha * 100) + '%, transparent)';
    }
    if (typeof hex !== 'string' || hex.charAt(0) !== '#') return hex;
    var h = hex.slice(1);
    if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
    if (h.length !== 6) return hex;
    var n = parseInt(h, 16);
    if (isNaN(n)) return hex;
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }

  function currentConnectionState() {
    try {
      if (core && typeof core.connectionState === 'function') return core.connectionState();
      return (core && core.isConnected()) ? 'connected' : 'disconnected';
    } catch (e) {
      return 'disconnected';
    }
  }

  function applyDotState(dot, stateName) {
    if (!dot) return;
    var spec = CONN_STATES[stateName] || CONN_STATES.disconnected;
    dot.style.backgroundColor = spec.color();
    dot.style.opacity = spec.opacity;
    dot.style.boxShadow = spec.shadow();
    dot.title = spec.label;
    dot.setAttribute('aria-label', spec.label);
  }

  // Status polling and message handling
  function setupStatusPolling() {
    var updateDot = function(_connected, stateName) {
      var dot = getInMount('__devtool-status');
      var bug = state.bug;
      // Never trust a cached flag: re-read the transport so a missed edge
      // self-heals on the next notification instead of latching a stale colour.
      var conn = stateName || currentConnectionState();
      var connected = (conn === 'connected');

      applyDotState(dot, conn);
      if (dot) {
        // Retry pulse is distinct from the disconnected blink (slower, gentler)
        // so "still trying" and "gave up" are not the same animation.
        dot.classList.toggle('__devtool-dot-retry', conn === 'connecting');
        // Urgent blink is reserved for "gave up", not for "retrying".
        dot.classList.toggle('__devtool-dot-lost', conn === 'disconnected');
      }
      // Bug desaturates for any non-connected state.
      if (bug) bug.classList.toggle('__devtool-disconnected', !connected);

      // One-shot transition feedback: green shockwave + dot pop on the way
      // back up, toast on either edge. Keyed off the connected boolean so
      // connecting→disconnected churn does not spam the user.
      if (connected !== lastConnected) {
        if (connected) {
          if (bug) {
            bug.classList.add('__devtool-reconnect-flash');
            setTimeout(function() { bug.classList.remove('__devtool-reconnect-flash'); }, 850);
          }
          if (dot) {
            dot.classList.add('__devtool-dot-pop');
            setTimeout(function() { dot.classList.remove('__devtool-dot-pop'); }, 550);
          }
          // Only toast on a true reconnect, not the initial connect
          if (lastConnected === false) {
            showMicroToast('● Reconnected', TOKENS.colors.success);
            logHistoryEvent('system', 'Proxy reconnected', '');
          }
        } else if (lastConnected === true) {
          showMicroToast('● Connection lost', TOKENS.colors.error);
          logHistoryEvent('error', 'Proxy connection lost', '');
        }
        lastConnected = connected;
      }
    };
    var lastConnected = null; // null = unknown until first update
    // Connection dot is purely event-driven via core.onConnected — the old
    // 200ms setInterval(updateDot) poll was redundant and leaked. That is only
    // safe because onConnected fires on every edge (open/close/error) *and*
    // replays the current state synchronously at registration; without the
    // replay the indicator misses the open edge core.js fired during its own
    // init and renders a stale (grey) dot on a live connection.
    core.onConnected(updateDot);
    core.onConnected(function(connected) {
      // Sync chaos state on (re)connect so the bug indicator is correct
      // even if the panel was never opened. onConnected now also fires on
      // down edges and replays the current state at registration, so this
      // must only act when the transport is actually usable.
      if (connected) refreshChaosData();
    });
    // Inspect button active state is event-driven: style-editor.js calls
    // __devtool_indicator_syncInspect (directly, or via the frame adapter from
    // the content frame) on every open()/close() — replaces the old 1s
    // cross-frame isOpen() poll.
    window.__devtool_indicator_syncInspect = updateInspectBtnState;
    updateInspectBtnState();
    // Alt+Shift+I toggles Inspect. The page's own frame handles the key
    // when it has focus (style-editor.js); this covers focus in agnt's
    // shell around it. Same window: the style editor already listens.
    if (targetWindow() !== window) {
      window.addEventListener('keydown', function(e) {
        if (!isInspectShortcut(e)) return;
        e.preventDefault();
        e.stopPropagation();
        toggleInspect();
      }, true);
    }

    // Register message handler for activity state
    if (core && core.onMessage) {
      core.onMessage(handleMessage);
    }
  }

  // Re-render the inspect toolbar button from the style editor's current
  // open state. Exposed as window.__devtool_indicator_syncInspect.
  function updateInspectBtnState() {
    var sw = targetWindow();
    var active = false;
    try {
      active = !!(sw.__devtool_style_editor && sw.__devtool_style_editor.isOpen());
    } catch (e) { /* cross-origin content frame — treat as closed */ }
    [state.inspectBtn, state.inspectQuickBtn].forEach(function(b) {
      if (!b) return;
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active) {
        b.style.background = TOKENS.colors.surface;
        b.style.borderColor = TOKENS.colors.primary;
        b.style.color = TOKENS.colors.primary;
      } else {
        b.style.background = 'transparent';
        b.style.borderColor = 'transparent';
        b.style.color = TOKENS.colors.textMuted;
      }
    });
  }

  // showInspectHintOnce: the first time the panel opens in this browser,
  // a hint names Inspect and its shortcut, so editing the page directly is
  // found without opening Tools.
  var INSPECT_HINT_KEY = 'agnt.inspectHintShown';
  function showInspectHintOnce() {
    var seen = false;
    try { seen = localStorage.getItem(INSPECT_HINT_KEY) === '1'; } catch (e) { seen = true; /* storage blocked: never nag */ }
    if (seen) return;
    try { localStorage.setItem(INSPECT_HINT_KEY, '1'); } catch (e) { /* shown once this load */ }
    setTimeout(function() {
      showMicroToast('Edit the page directly: Inspect (' + INSPECT_SHORTCUT_LABEL + ')', TOKENS.colors.primary);
    }, 600);
  }

  // toggleInspect opens Inspect (pick an element) or closes it: the
  // Alt+Shift+I shortcut.
  function toggleInspect() {
    var w = targetWindow();
    var se = w && w.__devtool_style_editor;
    if (!se) { console.error('[Indicator] Style editor module not loaded'); return; }
    if (se.isOpen()) se.close(); else se.open();
  }

  // Handle incoming WebSocket messages
  function handleMessage(message) {
    if (message.type === 'activity') {
      var payload = message.payload || message;
      var active = payload.active === true;
      setActivityState(active);
      thread.setAgentActive(active);
      if (active) {
        showMicroToast('\u26a1 Working...', TOKENS.colors.active);
        logHistoryEvent('system', 'AI active', '');
      } else {
        showMicroToast('\u2713 Idle', TOKENS.colors.success);
        logHistoryEvent('system', 'AI idle', '');
      }
    } else if (message.type === 'panel_ack') {
      thread.handleAck(message);
    } else if (message.type === 'toast') {
      // Agent replies (channel_reply, proxy toast) are toasts; toast.js shows
      // the notification, the thread keeps it.
      thread.addAgentMessage(message.payload || message);
      logHistoryEvent('message', 'AI replied', ((message.payload || message).message || '').substring(0, 80));
    } else if (message.type === 'output_preview') {
      var payload = message.payload || message;
      var previewLines = Array.isArray(payload.lines) ? payload.lines : [];
      showOutputPreview(previewLines, typeof payload.throbber === 'string' ? payload.throbber : '');
    } else if (message.type === 'tool_event') {
      // Tool call state from the AI agent (hook dispatcher fan-out):
      // call = tool starting, done = finished OK, error = finished with error.
      // Routed through the coalescing queue so a burst of tool calls cannot
      // storm the DOM (see enqueueToolEvent).
      var payload = message.payload || message;
      enqueueToolEvent(payload.name || 'unknown', payload.action || 'call', payload.detail || '');
      // An agent tool call is an observed agent action: it advances the
      // newest sent message's receipt to "Agent working".
      if ((payload.action || 'call') === 'call') thread.noteTool(payload.name || 'tool', payload.detail || '');
    } else if (message.type === 'execute') {
      // Named in words (thread.describeAction / the kit's verb table), never
      // shown as code.
      var act = thread.describeAction(message.code);
      thread.noteExec(message);
      logHistoryEvent('tool', act ? act.phrase : 'AI ran a script on the page', '');
    } else if (message.type === 'exec_done') {
      thread.handleExecDone(message);
    } else if (message.type === 'panel_read') {
      thread.handleRead(message);
    } else if (message.type === 'proxy_diagnostic') {
      var payload = message.payload || message;
      if (payload.event === 'client_canceled') return;
      var level = payload.level || 'info';
      var diagMsg = payload.message || 'diagnostic';
      var color = level === 'error' ? TOKENS.colors.error : TOKENS.colors.active;
      showMicroToast((level === 'error' ? '\u2718 ' : '\u26a0 ') + diagMsg.substring(0, 30), color);
      logHistoryEvent(level === 'error' ? 'error' : 'system', diagMsg, '');
    } else if (message.type === 'chaos_response') {
      var cb = chaosPending[message.request_id];
      if (cb) {
        delete chaosPending[message.request_id];
        cb(message.result || null, message.error || null);
      }
    } else if (message.type === 'security_progress') {
      // Pushed during a run (not a terminal response): drive the panel's
      // progress bar and live findings count. Keep the pending callback intact.
      var pcb = securityProgress[message.request_id];
      if (pcb) pcb((message.result || message.progress) || null);
    } else if (message.type === 'security_response') {
      var scb = securityPending[message.request_id];
      delete securityProgress[message.request_id];
      if (scb) {
        delete securityPending[message.request_id];
        scb(message.result || null, message.error || null);
      }
    } else if (message.type === 'chaos_state') {
      // Pushed by the proxy on any chaos mutation (panel, MCP, or hub)
      applyChaosSnapshot(message.payload || message);
    } else if (message.type === 'capture_ack' && message.id && message.file_path) {
      // Server confirmed screenshot saved
      store.attachments.val = store.attachments.val.map(function(a) {
        if (a.id !== message.id) return a;
        return Object.assign({}, a, { filePath: message.file_path });
      });
      state.attachments = store.attachments.val;
      showMicroToast('\ud83d\udcf7 Screenshot saved', TOKENS.colors.success);
      logHistoryEvent('screenshot', 'Screenshot captured', message.file_path);
    }
  }

  // Preferences
  function savePrefs() {
    try {
      localStorage.setItem('__devtool_prefs', JSON.stringify({
        // An automatic nudge off page content is not the developer's choice.
        position: bugHome || state.position,
        isVisible: state.isVisible
      }));
    } catch (e) {}
  }

  function loadPrefs() {
    try {
      var saved = localStorage.getItem('__devtool_prefs');
      if (saved) {
        var prefs = JSON.parse(saved);
        if (prefs.position) state.position = prefs.position;
        if (typeof prefs.isVisible === 'boolean') state.isVisible = prefs.isVisible;
      }
    } catch (e) {}
  }

  // Public API
  function show() {
    if (state.container) {
      state.container.style.display = 'block';
      state.isVisible = true;
      panelLayout.apply();
      savePrefs();
    }
  }

  function hide() {
    if (state.container) {
      state.container.style.display = 'none';
      state.isVisible = false;
      panelLayout.apply();
      savePrefs();
    }
  }

  function toggle() {
    state.isVisible ? hide() : show();
  }

  function destroy() {
    if (state.sparklineInterval) {
      clearInterval(state.sparklineInterval);
      state.sparklineInterval = null;
    }
    if (state.tabUpdateInterval) {
      clearInterval(state.tabUpdateInterval);
      state.tabUpdateInterval = null;
    }
    clearTimeout(state.panelHideTimeout);
    clearTimeout(state.panelWillChangeTimeout);
    state.panelHideTimeout = null;
    document.removeEventListener('devtool:theme-change', applyTheme);
    window.removeEventListener('resize', replaceOpenHeaderMenus);
    clearTimeout(receiptPillTimer);
    if (receiptStepper) { receiptStepper.ctl.destroy(); receiptStepper = null; }
    state.receiptPill = null;
    stopBugPlacement();
    panelLayout.detach();
    if (state.container && state.container.parentNode) {
      state.container.parentNode.removeChild(state.container);
    }
    state.container = null;
    state.bug = null;
    state.panel = null;
    state.sparkline = null;
  }

  // reportedTarget: the newest element attached to the draft, resolved on
  // the page, with its rect in this (chrome shell) viewport. indicator-layout
  // keeps the popover off it. null when there is none or it is gone.
  I.reportedTarget = function() {
    var atts = state.attachments || [];
    for (var i = atts.length - 1; i >= 0; i--) {
      var a = atts[i];
      if (a.type !== 'element' || !a.data || !a.data.selector) continue;
      try {
        var w = targetWindow();
        var el = w.document.querySelector(a.data.selector);
        if (!el) return null;
        var r = el.getBoundingClientRect();
        var ox = 0;
        var oy = 0;
        if (w !== window && w.frameElement) {
          var fr = w.frameElement.getBoundingClientRect();
          ox = fr.left;
          oy = fr.top;
        }
        if (!(r.width > 0 && r.height > 0)) return null;
        return { el: el, rect: { left: r.left + ox, top: r.top + oy, right: r.right + ox, bottom: r.bottom + oy } };
      } catch (e) {
        return null;
      }
    }
    return null;
  };

  // Chrome-shell functions invoked from indicator-data.js / indicator-tabs.js
  // at runtime (after all indicator-* modules have evaluated).
  I.setChaosIndicator = setChaosIndicator;
  I.showMicroToast = showMicroToast;
  I.logHistoryEvent = logHistoryEvent;
  I.sendCaptureBinary = sendCaptureBinary;
  I.switchTab = switchTab;
  I.togglePanel = togglePanel;
  I.hideAttachmentPreview = hideAttachmentPreview;
  I.showAttachmentPreview = showAttachmentPreview;

  // Register the global hotkey handler immediately at script-eval time, on
  // window + capture. Injection lands before </head>, so this runs and
  // registers BEFORE any page inline script in <body>. A hostile page hook
  // (window-capture + stopImmediatePropagation, the original failure mode)
  // registers later, so ours fires first and cannot be suppressed. Deferring
  // this to init()/DOMContentLoaded would lose the registration-order race.
  //
  // When indicator-bridge.js (shared role set) is present it already
  // registered the equivalent handler at its own eval — that handler
  // dispatches to window.__devtool_indicator.togglePanel(), i.e. to this
  // module once the export below runs — so registering again here would
  // double-toggle on every Ctrl/Cmd+Y.
  if (!window.__devtool_indicator_bridge) {
    window.addEventListener('keydown', handleGlobalHotkey, true);
  }

  // Init on ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // Export
  var fullIndicator = {
    init: init,
    show: show,
    hide: hide,
    toggle: toggle,
    destroy: destroy,
    togglePanel: togglePanel,
    toggleInspect: toggleInspect,
    switchTab: switchTab,
    // Panel position: 'left' | 'right' (docked drawer) | 'float' (detached).
    setPanelLayout: panelLayout.setMode,
    panelLayout: panelLayout.current,
    // Message-tab conversation with the agent, oldest first.
    conversation: thread.entries,
    setMessage: actions.setMessage,
    composeIfEmpty: function(text) {
      if (!state.panel || !state.panel.isConnected) return false;
      var textarea = getInMount('__devtool-message');
      if (store.message.val || (textarea && textarea.value) || store.attachments.val.length) return 'busy';
      if (!state.isVisible) show();
      actions.setMessage(text);
      switchTab('compose');
      togglePanel(true);
      return true;
    },
    sendMessage: sendMessage,
    // What a send would take along, named as the sent message names it.
    attachmentList: function() {
      return state.attachments.map(function(a) {
        var info = I.describeAttachment(a);
        return { id: a.id, label: info.kind + (info.label ? ': ' + info.label : '') };
      });
    },
    setActivityState: setActivityState,
    // The corner object's viewport rect (bug + activity capsule), for other
    // surfaces to avoid.
    footprint: footprint,
    addAttachment: addAttachment,
    removeAttachment: removeAttachment,
    formatStyleEdit: formatStyleEditBlock,
    formatStyleRuleEdit: formatStyleRuleEditBlock,
    formatStyleNewRule: formatStyleRuleEditBlock,
    showMicroToast: showMicroToast,
    logHistoryEvent: logHistoryEvent,
    // Move the bug's home (the spot placement returns to) and the bug with it,
    // for a host that covers part of the viewport (the demo engine's lane).
    // minX (optional) is the right edge of what the host covers: placement never
    // slides the bug left of it.
    // Not saved to prefs: the user's own drag still decides the stored home.
    setHome: function(x, y, minX) {
      if (!state.bug || !Number.isFinite(x) || !Number.isFinite(y)) return false;
      // Clamp like a drag does: a home off-screen would pin the bug there.
      x = Math.min(Math.max(0, x), Math.max(0, window.innerWidth - BUG_PX));
      y = Math.min(Math.max(0, y), Math.max(0, window.innerHeight - BUG_PX));
      hostHome = { x: x, y: y, minX: Number.isFinite(minX) ? minX : 0 };
      moveBugTo(x, y);
      refreshReceiptPill();
      if (state.isExpanded) panelLayout.apply();
      return true;
    },
    state: state
  };

  // In a nested frame (the chrome shell's content iframe, or responsive mode's
  // live frame) init() ran bridge-only: it built no panel, so this module's
  // setMessage/togglePanel would act on a frame that has no visible chrome.
  // indicator-bridge.js (shared, loads first in every frame) already installed
  // a forwarding surface that reaches the TOP-FRAME panel; keep it, so any
  // nested caller — board.js "Send to AI"/"Share", style-editor attachments —
  // reaches the VISIBLE panel instead of this dead one. This also covers the
  // case where the FULL bundle (which includes this module) is served into a
  // content frame because an in-frame navigation dropped the URL marker: the
  // frame is still nested and still the shell's content iframe, so frames.js
  // resolves role 'content' and the bridge still forwards to the parent. The
  // full implementation stays reachable on the internal namespace for any
  // same-frame reader (e.g. responsive mode).
  I.fullIndicator = fullIndicator;
  if (isNestedFrame() && window.__devtool_indicator && window.__devtool_indicator.bridge) {
    // Keep the forwarding bridge on window.
  } else {
    window.__devtool_indicator = fullIndicator;
  }
})();
