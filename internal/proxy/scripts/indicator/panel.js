// The panel itself: building it, and opening and closing it.
window.__devtool_part('indicator/panel', [
  'indicator/panel-styles', 'indicator/output-preview', 'indicator/receipt-pill',
  'indicator/button-placement', 'indicator/header-menus', 'indicator/tabs', 'indicator/inspect-mode',
  'indicator'
], function(
  panelStyles, outputPreview, receiptPill, buttonPlacement, headerMenus, tabs, inspectMode, root
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var STYLES = I.STYLES;
  var state = I.state;
  var panelLayout = I.panelLayout;

  function createPanel() {
    panelStyles.injectPanelStyles();

    var panel = document.createElement('div');
    panel.id = '__devtool-panel';
    panel.style.cssText = STYLES.panel;
    panel.style.display = 'none';
    panel.style.opacity = '0';
    panel.style.transform = panelLayout.closedTransform();

    // One header row: title, tabs, layout menu, close.
    var header = headerMenus.createPanelHeader();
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
      if (savedTab && tabs.TAB_IDS.indexOf(savedTab) >= 0) {
        state.activeTab = savedTab;
      }
    } catch (e) {
      // Ignore localStorage errors
    }

    tabs.switchTab(state.activeTab);
  }

  // Panel toggle
  function togglePanel(show) {
    // Guard against a hotkey arriving before createUI() built the panel
    // (the handler is registered at script-eval time, ahead of DOM ready).
    if (!state.panel) return;
    var shouldShow = show !== undefined ? show : !state.isExpanded;
    state.isExpanded = shouldShow;

    if (shouldShow) {
      inspectMode.showInspectHintOnce();
      // A preview already visible before the panel opened must not linger
      // above it during the panel's enter transition.
      outputPreview.hideOutputPreview();
      receiptPill.hideReceiptPill();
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
      root.applyTheme();
      panelLayout.apply();
      state.panel.style.display = 'flex';
      state.panel.style.pointerEvents = '';
      // Promote the panel to a compositor layer just for the duration of the
      // 0.2s opacity+transform transition. Cleared below after the transition
      // completes so we don't pin GPU memory for an idle panel.
      state.panel.style.willChange = 'transform, opacity';
      // Re-render active tab now that panel is visible
      tabs.switchTab(state.activeTab);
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
      headerMenus.closeHeaderMenus(null);
      if (state.activeTab === 'structure' && I.leaveStructureTab) I.leaveStructureTab();
      // The bug was held still as the popover's anchor; re-check it now.
      buttonPlacement.scheduleBugPlacement(400);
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

  return {
    createPanel: createPanel,
    togglePanel: togglePanel
  };
});
