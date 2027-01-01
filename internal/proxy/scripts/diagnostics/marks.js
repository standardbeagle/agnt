// Drawing on the page: the styles, outlines and panels the views share, and clearing them.
window.__devtool_part('diagnostics/marks', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;

  // Diagnostic state
  var state = {
    activeModes: {},
    styleElement: null,
    panels: {},
    nextPanelId: 1
  };

  // Return-value caps: the on-page panels already truncate what they render;
  // the JSON returned through proxy exec must be equally bounded or a big
  // page burns thousands of tokens. Full totals are always reported alongside.
  var RETURN_LIST_CAP = 30;

  function capList(arr, cap) {
    return arr.length > cap ? arr.slice(0, cap) : arr;
  }

  // Color palette for visual distinction
  var COLORS = {
    red: '#ff0000',
    green: '#00ff00',
    blue: '#0000ff',
    yellow: '#ffff00',
    cyan: '#00ffff',
    magenta: '#ff00ff',
    orange: '#ff8800',
    purple: '#8800ff',
    lime: '#88ff00',
    pink: '#ff0088'
  };

  // ============================================================================
  // UTILITIES
  // ============================================================================

  function ensureStyleElement() {
    if (state.styleElement) return state.styleElement;

    var style = document.createElement('style');
    style.id = '__devtool-diagnostic-css';
    style.setAttribute('data-devtool', 'true');
    document.head.appendChild(style);
    state.styleElement = style;
    return style;
  }

  function injectCSS(css, mode) {
    var style = ensureStyleElement();
    var existing = style.textContent || '';

    // Add mode marker
    var marker = '/* MODE: ' + mode + ' */\n';
    style.textContent = existing + marker + css + '\n\n';

    state.activeModes[mode] = true;
  }

  function removeCSS(mode) {
    if (!state.styleElement) return;

    var content = state.styleElement.textContent || '';
    var lines = content.split('\n');
    var newLines = [];
    var skip = false;

    for (var i = 0; i < lines.length; i++) {
      if (lines[i].indexOf('/* MODE: ' + mode + ' */') !== -1) {
        skip = true;
        continue;
      }
      if (skip && lines[i].trim() === '') {
        skip = false;
        continue;
      }
      if (!skip) {
        newLines.push(lines[i]);
      }
    }

    state.styleElement.textContent = newLines.join('\n');
    delete state.activeModes[mode];
  }

  // escapeHtml makes a page-derived string safe to interpolate into the panel
  // markup below, in text AND in a double- or single-quoted attribute. Every
  // value the panels show comes from the inspected page (computed styles,
  // element ids, attribute names, DOM-diff text). An element id can carry
  // markup outright, and so can a quoted font-family name, which reaches the
  // typography panel with its quotes stripped and its angle brackets intact.
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeHtmlList(values) {
    var out = [];
    for (var i = 0; i < (values ? values.length : 0); i++) { out.push(escapeHtml(values[i])); }
    return out;
  }

  function createPanel(title, content, options) {
    options = options || {};
    var id = '__devtool-panel-' + state.nextPanelId++;

    var panel = document.createElement('div');
    panel.id = id;
    panel.setAttribute('data-devtool', 'true');
    panel.style.cssText = [
      'position: fixed',
      'top: ' + (options.top || '20px'),
      'right: ' + (options.right || '20px'),
      'max-width: ' + (options.maxWidth || '400px'),
      'max-height: ' + (options.maxHeight || '80vh'),
      'background: white',
      'border: 2px solid #333',
      'border-radius: 8px',
      'box-shadow: 0 4px 16px rgba(0,0,0,0.3)',
      'z-index: ' + (window.__devtoolTokens ? window.__devtoolTokens.z.panel : 2147483644),
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      'font-size: 14px',
      'overflow: auto'
    ].join(';');

    var header = document.createElement('div');
    header.style.cssText = [
      'padding: 12px 16px',
      'background: #333',
      'color: white',
      'font-weight: 600',
      'display: flex',
      'justify-content: space-between',
      'align-items: center',
      'position: sticky',
      'top: 0'
    ].join(';');
    header.textContent = title;

    var closeBtn = document.createElement('button');
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Close ' + title);
    closeBtn.title = 'Close ' + title;
    closeBtn.style.cssText = [
      'background: none',
      'border: none',
      'color: white',
      'font-size: 24px',
      'cursor: pointer',
      'padding: 0',
      'width: 24px',
      'height: 24px',
      'line-height: 1'
    ].join(';');
    closeBtn.onclick = function() {
      removePanel(id);
    };
    header.appendChild(closeBtn);

    var body = document.createElement('div');
    body.style.cssText = 'padding: 16px';

    if (typeof content === 'string') {
      body.innerHTML = content;
    } else {
      body.appendChild(content);
    }

    panel.appendChild(header);
    panel.appendChild(body);
    pageDom.body().appendChild(panel);

    state.panels[id] = panel;
    return id;
  }

  function removePanel(panelId) {
    var panel = state.panels[panelId];
    if (panel && panel.parentNode) {
      panel.parentNode.removeChild(panel);
      delete state.panels[panelId];
    }
  }

  // ============================================================================
  // CONTROL FUNCTIONS
  // ============================================================================

  function clear(mode) {
    if (!mode) return clearAll();

    if (state.activeModes[mode]) {
      // If it's a panel, remove it
      if (typeof state.activeModes[mode] === 'string') {
        removePanel(state.activeModes[mode]);
      }

      // Remove CSS class
      var className = '__devtool-' + mode;
      pageDom.body().classList.remove(className);

      // Remove CSS rules
      removeCSS(mode);

      delete state.activeModes[mode];
    }

    return { success: true, cleared: mode };
  }

  function clearAll() {
    // Remove all CSS classes
    for (var mode in state.activeModes) {
      var className = '__devtool-' + mode;
      pageDom.body().classList.remove(className);
    }

    // Remove style element
    if (state.styleElement && state.styleElement.parentNode) {
      state.styleElement.parentNode.removeChild(state.styleElement);
      state.styleElement = null;
    }

    // Remove all panels
    for (var panelId in state.panels) {
      removePanel(panelId);
    }

    state.activeModes = {};

    return { success: true };
  }

  function list() {
    var modes = [];
    for (var mode in state.activeModes) {
      modes.push(mode);
    }
    return { activeModes: modes, count: modes.length };
  }

  return {
    state: state,
    RETURN_LIST_CAP: RETURN_LIST_CAP,
    capList: capList,
    COLORS: COLORS,
    injectCSS: injectCSS,
    escapeHtml: escapeHtml,
    escapeHtmlList: escapeHtmlList,
    createPanel: createPanel,
    clear: clear,
    clearAll: clearAll,
    list: list
  };
});
