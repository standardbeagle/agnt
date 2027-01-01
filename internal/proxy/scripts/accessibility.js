// Accessibility primitives for DevTool
// A11y information, contrast checking, tab order
// Overhauled for action-oriented output with CSS selectors
window.__devtool_part('accessibility', [
  'accessibility/names', 'accessibility/basic-audit', 'accessibility/axe-audit',
  'accessibility/fast-audit', 'accessibility/comprehensive-audit'
], function(
  names, basicAudit, axeAudit, fastAudit, comprehensiveAudit
) {
  'use strict';

  // Main audit function with mode support
  function auditAccessibility(options) {
    options = options || {};
    var mode = options.mode || 'standard';

    // If useBasic is explicitly set, skip axe-core
    if (options.useBasic === true) {
      return Promise.resolve(basicAudit.runBasicAudit(options));
    }

    // Fast mode - run fast improvements only
    if (mode === 'fast') {
      return Promise.resolve(fastAudit.runFastAudit(options));
    }

    // Comprehensive mode - run comprehensive checks
    if (mode === 'comprehensive') {
      return Promise.resolve(comprehensiveAudit.runComprehensiveAudit(options));
    }

    // Standard mode (default) - run axe-core
    return axeAudit.loadAxeCore()
      .then(function() {
        return axeAudit.runAxeAudit(options);
      })
      .catch(function(error) {
        console.warn('axe-core unavailable, falling back to basic audit:', error.message);
        var result = basicAudit.runBasicAudit(options);
        result.fallback = true;
        result.fallbackReason = error.message;
        return result;
      });
  }

  // Export accessibility functions
  window.__devtool_accessibility = {
    getA11yInfo: names.getA11yInfo,
    getContrast: names.getContrast,
    getTabOrder: names.getTabOrder,
    getScreenReaderText: names.getScreenReaderText,
    auditAccessibility: auditAccessibility
  };
});

window.__devtool_part.start();
