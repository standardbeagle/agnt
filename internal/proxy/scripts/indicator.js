// The indicator: agnt's round button on the page, and the panel it opens.
// Uses VanJS for reactive state management.
//
// indicator/ holds the parts; this file starts them, builds the button and the
// panel, owns the global hotkeys and publishes window.__devtool_indicator. The
// reactive store and data refresh live in indicator-data.js, the VanJS tab
// components in indicator-tabs.js, and the design tokens, styles and icons in
// indicator-styles.js. Those modules share symbols with this one through the
// window.__devtool_indicator_internal namespace.
window.__devtool_part('indicator', [
  'indicator/shared', 'indicator/history', 'indicator/micro-toast', 'indicator/output-preview',
  'indicator/receipt-pill', 'indicator/indicator-button', 'indicator/button-placement',
  'indicator/connection', 'indicator/incidents', 'indicator/header-menus', 'indicator/tabs',
  'indicator/style-edit-text', 'indicator/attached-items', 'indicator/capture', 'indicator/send',
  'indicator/panel', 'indicator/inspect-mode', 'indicator/prefs'
], function(
  shared, history, microToast, outputPreview, receiptPill, indicatorButton, buttonPlacement, connection,
  incidents, headerMenus, tabs, styleEditText, attachedItems, capture, send, panel, inspectMode, prefs
) {
  'use strict';

	var frameContext = window.__devtool_context;
  var I = window.__devtool_indicator_internal;
  // Shared symbols from indicator-styles.js (loads earlier).
  var TOKENS = I.TOKENS;
  var mountRoot = I.mountRoot;
  var getInMount = I.getInMount;
  var styleTarget = I.styleTarget;
  var state = I.state;
  var store = I.store;
  var actions = I.actions;
  var targetWindow = I.targetWindow;
  var panelLayout = I.panelLayout;
  var thread = I.thread;

  // Initialize
  function init() {
    if (state.container) return;
    prefs.loadPrefs();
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
    setTimeout(function() { incidents.bindAgentLoop(); incidents.refreshIncidents(); }, 0);
    connection.setupStatusPolling();
    buttonPlacement.startBugPlacement();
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
        panel.togglePanel();
      }
    }
  }

  function createUI() {
    state.container = document.createElement('div');
    state.container.id = '__devtool-indicator';
    if (!state.isVisible) state.container.style.display = 'none';
    applyTheme();
    if (!window.__agntRenderShell) document.addEventListener('devtool:theme-change', applyTheme);

    indicatorButton.createBug();
    panel.createPanel();
    outputPreview.createOutputPreview();
    microToast.createMicroToast();
    receiptPill.createReceiptPill();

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
          if (!(t && t.closest && t.closest('.__devtool-hmenu'))) headerMenus.closeHeaderMenus(null);
        });
      });
      state.panel.addEventListener('scroll', headerMenus.replaceOpenHeaderMenus, { capture: true, passive: true });
      window.addEventListener('resize', headerMenus.replaceOpenHeaderMenus);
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
          panel.togglePanel();
        }
      });
    }
    if (state.microToast) state.microToast.setAttribute('aria-hidden', 'true');
    if (state.outputPreview) state.outputPreview.setAttribute('aria-hidden', 'true');

    // Mount the indicator container into the devtool shadow root (or
    // document.body in the fallback path). See mountRoot() helper at top.
    mountRoot().appendChild(state.container);
    outputPreview.createSparkline();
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

  // Public API
  function show() {
    if (state.container) {
      state.container.style.display = 'block';
      state.isVisible = true;
      panelLayout.apply();
      prefs.savePrefs();
    }
  }

  function hide() {
    if (state.container) {
      state.container.style.display = 'none';
      state.isVisible = false;
      panelLayout.apply();
      prefs.savePrefs();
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
    window.removeEventListener('resize', headerMenus.replaceOpenHeaderMenus);
    clearTimeout(shared.receiptPillTimer);
    if (shared.receiptStepper) { shared.receiptStepper.ctl.destroy(); shared.receiptStepper = null; }
    state.receiptPill = null;
    buttonPlacement.stopBugPlacement();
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
  I.setChaosIndicator = indicatorButton.setChaosIndicator;
  I.showMicroToast = microToast.showMicroToast;
  I.logHistoryEvent = history.logHistoryEvent;
  I.sendCaptureBinary = capture.sendCaptureBinary;
  I.switchTab = tabs.switchTab;
  I.togglePanel = panel.togglePanel;
  I.hideAttachmentPreview = attachedItems.hideAttachmentPreview;
  I.showAttachmentPreview = attachedItems.showAttachmentPreview;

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
    togglePanel: panel.togglePanel,
    toggleInspect: inspectMode.toggleInspect,
    switchTab: tabs.switchTab,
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
      tabs.switchTab('compose');
      panel.togglePanel(true);
      return true;
    },
    sendMessage: send.sendMessage,
    // What a send would take along, named as the sent message names it.
    attachmentList: function() {
      return state.attachments.map(function(a) {
        var info = I.describeAttachment(a);
        return { id: a.id, label: info.kind + (info.label ? ': ' + info.label : '') };
      });
    },
    setActivityState: indicatorButton.setActivityState,
    // The corner object's viewport rect (bug + activity capsule), for other
    // surfaces to avoid.
    footprint: receiptPill.footprint,
    addAttachment: attachedItems.addAttachment,
    removeAttachment: attachedItems.removeAttachment,
    formatStyleEdit: styleEditText.formatStyleEditBlock,
    formatStyleRuleEdit: styleEditText.formatStyleRuleEditBlock,
    formatStyleNewRule: styleEditText.formatStyleRuleEditBlock,
    showMicroToast: microToast.showMicroToast,
    logHistoryEvent: history.logHistoryEvent,
    // Move the bug's home (the spot placement returns to) and the bug with it,
    // for a host that covers part of the viewport (the demo engine's lane).
    // minX (optional) is the right edge of what the host covers: placement never
    // slides the bug left of it.
    // Not saved to prefs: the user's own drag still decides the stored home.
    setHome: function(x, y, minX) {
      if (!state.bug || !Number.isFinite(x) || !Number.isFinite(y)) return false;
      // Clamp like a drag does: a home off-screen would pin the bug there.
      x = Math.min(Math.max(0, x), Math.max(0, window.innerWidth - buttonPlacement.BUG_PX));
      y = Math.min(Math.max(0, y), Math.max(0, window.innerHeight - buttonPlacement.BUG_PX));
      shared.hostHome = { x: x, y: y, minX: Number.isFinite(minX) ? minX : 0 };
      buttonPlacement.moveBugTo(x, y);
      receiptPill.refreshReceiptPill();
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

  return {
    isInspectShortcut: isInspectShortcut,
    applyTheme: applyTheme
  };
});

window.__devtool_part.start();
