// The quick audit of what is on screen.
window.__devtool_part('accessibility/fast-audit', ['accessibility/scoring'], function(scoring) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  // Fast improvements mode - quick wins beyond axe
  // Overhauled to match action-oriented output schema
  function runFastAudit(options) {
    options = options || {};

    var fixable = [];
    var informational = [];
    var checksRun = ['focus-indicators', 'focus-visibility', 'color-scheme'];

    // Get all stylesheets
    var cssRules = [];
    try {
      for (var i = 0; i < pageDom.styleSheets().length; i++) {
        var sheet = pageDom.styleSheets()[i];
        try {
          if (sheet.cssRules) {
            for (var j = 0; j < sheet.cssRules.length; j++) {
              cssRules.push(sheet.cssRules[j]);
            }
          }
        } catch (e) {
          // Cross-origin stylesheet - skip
        }
      }
    } catch (e) {
      console.warn('Could not access stylesheets:', e);
    }

    // Check for focus indicators
    var focusable = pageDom.queryAll(
      'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );

    var hiddenOnFocusCount = 0;
    var noFocusIndicatorCount = 0;

    for (var i = 0; i < focusable.length && fixable.length < 20; i++) {
      var el = focusable[i];
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(el)) continue;
      if (el.disabled || el.offsetParent === null) continue;

      // Check if element has focus styles defined
      var hasFocusStyle = false;
      var hiddenOnFocus = false;

      for (var j = 0; j < cssRules.length; j++) {
        var rule = cssRules[j];
        if (rule.selectorText && (
          rule.selectorText.indexOf(':focus') !== -1 ||
          rule.selectorText.indexOf(':focus-visible') !== -1
        )) {
          hasFocusStyle = true;

          // Check if focus style hides element
          if (rule.style.display === 'none' ||
              rule.style.visibility === 'hidden' ||
              rule.style.opacity === '0') {
            hiddenOnFocus = true;
          }
        }
      }

      if (hiddenOnFocus) {
        hiddenOnFocusCount++;
        var fhSel = utils.generateSelector(el);
        var fhMsg = 'Element is hidden when focused';
        var fhID = scoring.computeFindingID('hidden-on-focus', fhSel, fhMsg);
        scoring.registerFinding(fhID, fhSel);
        fixable.push({
          id: fhID,
          type: 'hidden-on-focus',
          severity: 'error',
          impact: 9,
          selector: fhSel,
          element: scoring.truncateHtml(el),
          message: fhMsg,
          fix: 'Remove display:none, visibility:hidden, or opacity:0 from :focus styles',
          wcag: '2.4.7'
        });
      }

      // Check for visible focus indicator by comparing styles
      var baseOutline = pageDom.computed(el).outline;
      if (!hasFocusStyle && (baseOutline === 'none' || baseOutline === '0px none rgb(0, 0, 0)')) {
        noFocusIndicatorCount++;
        var fiSel = utils.generateSelector(el);
        var fiMsg = 'Element may lack visible focus indicator';
        var fiID = scoring.computeFindingID('no-focus-indicator', fiSel, fiMsg);
        scoring.registerFinding(fiID, fiSel);
        fixable.push({
          id: fiID,
          type: 'no-focus-indicator',
          severity: 'warning',
          impact: 6,
          selector: fiSel,
          element: scoring.truncateHtml(el),
          message: fiMsg,
          fix: 'Add :focus or :focus-visible styles with visible outline or border',
          wcag: '2.4.7'
        });
      }
    }

    // Check for color scheme support
    var hasLightMode = false;
    var hasDarkMode = false;

    for (var k = 0; k < cssRules.length; k++) {
      var rule = cssRules[k];
      if (rule instanceof CSSMediaRule) {
        var mediaText = rule.media.mediaText;
        if (mediaText.indexOf('prefers-color-scheme') !== -1) {
          if (mediaText.indexOf('light') !== -1) hasLightMode = true;
          if (mediaText.indexOf('dark') !== -1) hasDarkMode = true;
        }
      }
    }

    if (!hasLightMode && !hasDarkMode) {
      var noSchemeMsg = 'No color scheme media queries detected (prefers-color-scheme)';
      informational.push({
        id: scoring.computeFindingID('no-color-scheme', 'stylesheets', noSchemeMsg),
        type: 'no-color-scheme',
        severity: 'info',
        message: noSchemeMsg,
        context: { recommendation: 'Consider adding dark mode support for user preference' }
      });
    } else {
      var schemeMsg = 'Color scheme support: ' + (hasLightMode ? 'light ' : '') + (hasDarkMode ? 'dark' : '');
      informational.push({
        id: scoring.computeFindingID('color-scheme-support', 'stylesheets', schemeMsg),
        type: 'color-scheme-support',
        severity: 'info',
        message: schemeMsg,
        context: { light: hasLightMode, dark: hasDarkMode }
      });
    }

    // Calculate score and grade
    var score = scoring.calculateScore(fixable);
    var grade = scoring.getGrade(score);

    // Generate summary and actions
    var summary = scoring.generateSummary(fixable, informational, checksRun.length);
    var actions = scoring.generateActions(fixable);

    // Build stats
    var stats = {
      errors: fixable.filter(function(i) { return i.severity === 'error'; }).length,
      warnings: fixable.filter(function(i) { return i.severity === 'warning'; }).length,
      info: informational.length,
      fixable: fixable.length,
      informational: informational.length
    };

    return {
      mode: 'fast',
      summary: summary,
      score: score,
      grade: grade,
      checkedAt: new Date().toISOString(),
      checksRun: checksRun,
      fixable: fixable,
      informational: informational,
      actions: actions,
      stats: stats
    };
  }

  return {
    runFastAudit: runFastAudit
  };
});
