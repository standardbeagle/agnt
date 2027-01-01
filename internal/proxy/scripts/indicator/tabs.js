// The panel's tabs: the bar, its badges, and the tab that is showing.
window.__devtool_part('indicator/tabs', [
  'indicator/micro-toast', 'indicator/incidents', 'indicator/header-menus', 'indicator/compose'
], function(
  microToast, incidents, headerMenus, compose
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var STYLES = I.STYLES;
  var ICONS = I.ICONS;
  var van = I.van;
  var mountRoot = I.mountRoot;
  var isShadowMount = I.isShadowMount;
  var getInMount = I.getInMount;
  var state = I.state;
  var store = I.store;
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
  var OverviewTabComponent = I.OverviewTabComponent;
  var ErrorsTabComponent = I.ErrorsTabComponent;
  var NetworkTabComponent = I.NetworkTabComponent;
  var PerformanceTabComponent = I.PerformanceTabComponent;
  var InteractionsTabComponent = I.InteractionsTabComponent;
  var HistoryTabComponent = I.HistoryTabComponent;
  var ChaosTabComponent = I.ChaosTabComponent;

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
    if (e && e.detail && e.detail.arrived && !state.isExpanded) microToast.showMicroToast('\u2709 Outbox: new message', TOKENS.colors.info);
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
    moreBtn.onclick = function(e) { e.stopPropagation(); headerMenus.setHeaderMenu(moreMenu, moreBtn, moreMenu.hidden); };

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
        headerMenus.setHeaderMenu(moreMenu, moreBtn, false);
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
        content.appendChild(incidents.incidentsSection());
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
        compose.renderComposeTab(content);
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

  return {
    TAB_IDS: TAB_IDS,
    createTabBar: createTabBar,
    fitTabs: fitTabs,
    switchTab: switchTab
  };
});
