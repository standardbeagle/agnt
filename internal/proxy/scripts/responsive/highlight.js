// Showing a finding on the page.
window.__devtool_part('responsive/highlight', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;

  // Map from finding id to selector for highlight lookups.
  // Lazily references the shared registry on window.__devtool.audit so findings
  // from other audit modules (a11y, quality, css, dom) are also highlightable.
  function getSharedRegistry() {
    if (!window.__devtool) { window.__devtool = {}; }
    if (!window.__devtool.audit) { window.__devtool.audit = {}; }
    if (!window.__devtool.audit.findingSelectors) { window.__devtool.audit.findingSelectors = {}; }
    return window.__devtool.audit.findingSelectors;
  }

  // Legacy alias kept for backward-compat within this module's closures.
  var findingSelectors = {};

  /**
   * Generate a stable 8-char hex finding ID from type, selector, and message.
   * Delegates to the shared FNV-1a implementation in audit-utils.js so ids are
   * identical across every audit module.
   * @param {string} type - Issue type (layout/overflow/a11y)
   * @param {string} selector - CSS selector for the element
   * @param {string} message - Issue message
   * @returns {string} 8-char lowercase hex string
   */
  function computeFindingID(type, selector, message) {
    return window.__devtool_audit_utils.computeFindingID(type, selector, message);
  }

  /**
   * Highlight the element matching a finding by its ID.
   * Injects a CSS outline on the element for 3 seconds, then removes it.
   * Checks both this module's local registry and the shared window.__devtool.audit.findingSelectors
   * so findings from other audit modules (a11y, quality, css, dom) are also highlightable.
   * @param {string} id - 8-char hex finding ID from an audit issue
   * @returns {boolean} true if the element was found and highlighted, false otherwise
   */
  function highlight(id) {
    var selector = findingSelectors[id] || getSharedRegistry()[id];
    if (!selector) {
      return false;
    }

    var el = pageDom.query(selector);
    if (!el) {
      return false;
    }

    var styleTag = document.getElementById('__devtool_highlight_style');
    if (!styleTag) {
      styleTag = document.createElement('style');
      styleTag.id = '__devtool_highlight_style';
      document.head.appendChild(styleTag);
    }

    var className = '__devtool_highlight_' + id;
    styleTag.textContent += '\n.' + className + ' { outline: 3px solid #f50 !important; outline-offset: 2px !important; }';
    el.classList.add(className);

    setTimeout(function() {
      el.classList.remove(className);
    }, 3000);

    return true;
  }

  return {
    findingSelectors: findingSelectors,
    computeFindingID: computeFindingID,
    highlight: highlight
  };
});
