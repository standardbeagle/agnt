// The audit over every state and breakpoint the page's styles describe.
window.__devtool_part('accessibility/comprehensive-audit', [
  'accessibility/scoring', 'accessibility/names'
], function(
  scoring, names
) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  // Build reverse index of CSS rules and media queries
  function buildMediaQueryIndex() {
    var index = {
      crossOriginSheets: [],
      mediaQueries: {},  // query string -> {rules: [], breakpoints: [], colorSchemes: []}
      classesToQueries: {},  // class name -> [query strings]
      selectorsToQueries: {},  // full selector -> [query strings]
      discoveredBreakpoints: [],
      discoveredColorSchemes: [],
      errors: []
    };

    try {
      for (var i = 0; i < pageDom.styleSheets().length; i++) {
        var sheet = pageDom.styleSheets()[i];
        try {
          if (!sheet.cssRules) {
            index.crossOriginSheets.push({
              href: sheet.href || '(inline)',
              error: 'Cannot access cross-origin stylesheet'
            });
            continue;
          }
          parseRulesRecursive(sheet.cssRules, null, index);
        } catch (e) {
          index.errors.push({
            sheet: sheet.href || '(inline)',
            error: e.message
          });
        }
      }
    } catch (e) {
      index.errors.push({
        error: 'Failed to access stylesheets: ' + e.message
      });
    }

    // Deduplicate and sort breakpoints
    var bpSet = {};
    for (var i = 0; i < index.discoveredBreakpoints.length; i++) {
      bpSet[index.discoveredBreakpoints[i]] = true;
    }
    index.discoveredBreakpoints = Object.keys(bpSet).map(function(bp) { return parseInt(bp); }).sort(function(a, b) { return a - b; });

    // Deduplicate color schemes
    var csSet = {};
    for (var i = 0; i < index.discoveredColorSchemes.length; i++) {
      csSet[index.discoveredColorSchemes[i]] = true;
    }
    index.discoveredColorSchemes = Object.keys(csSet);

    return index;
  }

  function parseRulesRecursive(rules, parentMedia, index) {
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];

      if (rule instanceof CSSMediaRule) {
        var mediaText = rule.media.mediaText;

        // Extract breakpoints (min-width, max-width)
        var minWidthMatch = mediaText.match(/min-width:\s*(\d+)px/);
        var maxWidthMatch = mediaText.match(/max-width:\s*(\d+)px/);
        if (minWidthMatch) index.discoveredBreakpoints.push(parseInt(minWidthMatch[1]));
        if (maxWidthMatch) index.discoveredBreakpoints.push(parseInt(maxWidthMatch[1]));

        // Extract color schemes
        if (mediaText.indexOf('prefers-color-scheme') !== -1) {
          if (mediaText.indexOf('dark') !== -1) index.discoveredColorSchemes.push('dark');
          if (mediaText.indexOf('light') !== -1) index.discoveredColorSchemes.push('light');
        }

        // Store media query info
        if (!index.mediaQueries[mediaText]) {
          index.mediaQueries[mediaText] = {
            rules: [],
            active: window.matchMedia(mediaText).matches
          };
        }

        // Recurse into media query rules
        parseRulesRecursive(rule.cssRules, mediaText, index);

      } else if (rule instanceof CSSStyleRule) {
        var selectorText = rule.selectorText;

        // Track selector to media query mapping
        if (parentMedia) {
          if (!index.selectorsToQueries[selectorText]) {
            index.selectorsToQueries[selectorText] = [];
          }
          if (index.selectorsToQueries[selectorText].indexOf(parentMedia) === -1) {
            index.selectorsToQueries[selectorText].push(parentMedia);
          }
        }

        // Extract classes from selector and map to media queries
        var classMatches = selectorText.match(/\.\w+/g);
        if (classMatches) {
          for (var j = 0; j < classMatches.length; j++) {
            var className = classMatches[j].substring(1); // Remove leading dot
            if (!index.classesToQueries[className]) {
              index.classesToQueries[className] = [];
            }
            if (parentMedia && index.classesToQueries[className].indexOf(parentMedia) === -1) {
              index.classesToQueries[className].push(parentMedia);
            }
          }
        }

        // Store rule in media query
        if (parentMedia) {
          index.mediaQueries[parentMedia].rules.push(selectorText);
        }
      }
    }
  }

  // Categorize element by media queries that affect it
  function categorizeElement(element, index) {
    var affectingQueries = {};
    var current = element;

    // Walk up the tree collecting media queries
    while (current && current.nodeType === 1) {
      // Check classes
      if (current.classList) {
        for (var i = 0; i < current.classList.length; i++) {
          var className = current.classList[i];
          var queries = index.classesToQueries[className];
          if (queries) {
            for (var j = 0; j < queries.length; j++) {
              affectingQueries[queries[j]] = true;
            }
          }
        }
      }

      // Check if any selectors match this element
      for (var selector in index.selectorsToQueries) {
        try {
          if (current.matches(selector)) {
            var queries = index.selectorsToQueries[selector];
            for (var j = 0; j < queries.length; j++) {
              affectingQueries[queries[j]] = true;
            }
          }
        } catch (e) {
          // Invalid selector, skip
        }
      }

      current = current.parentElement;
    }

    return Object.keys(affectingQueries);
  }

  // Comprehensive mode - CSS rule analysis and test enumeration
  // BETA: This is a premium feature that will require a license after beta
  // Options:
  //   detailLevel: 'summary' | 'compact' (default) | 'full'
  //   maxIssues: number (default: 20)
  //   level: 'a' | 'aa' (default) | 'aaa'
  //   raw: boolean - if true, returns verbose detailed format (default: false, returns AI-optimized format)
  //   maxExamples: number (default: 5) - max examples per issue type in AI-optimized mode
  // Comprehensive mode - CSS rule analysis and state-specific testing
  // Overhauled to match action-oriented output schema
  function runComprehensiveAudit(options) {
    options = options || {};
    var level = options.level || 'aa';
    var raw = options.raw === true; // Default: false (AI-optimized format)
    var maxExamples = options.maxExamples || 5;

    var fixable = [];
    var informational = [];
    var checksRun = ['contrast-states', 'focus-outline-contrast', 'css-access', 'media-query-coverage'];

    // Build media query index
    var index = buildMediaQueryIndex();

    // Flag cross-origin stylesheets as informational
    for (var i = 0; i < index.crossOriginSheets.length; i++) {
      var sheet = index.crossOriginSheets[i];
      var cssAccessMsg = 'Cannot analyze cross-origin stylesheet: ' + sheet.href;
      informational.push({
        id: scoring.computeFindingID('cross-origin-stylesheet', sheet.href || 'external', cssAccessMsg),
        type: 'cross-origin-stylesheet',
        severity: 'info',
        message: cssAccessMsg,
        context: { href: sheet.href }
      });
    }

    // Get current viewport and color scheme
    var currentWidth = window.innerWidth;
    var currentScheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

    // Contrast thresholds based on WCAG level
    var normalThreshold = level === 'aaa' ? 7 : 4.5;
    var largeThreshold = level === 'aaa' ? 4.5 : 3;

    // Test interactive elements in current state
    var interactive = pageDom.queryAll(
      'a, button, input, select, textarea, [role="button"], [role="link"], [tabindex]:not([tabindex="-1"])'
    );

    var elementsTested = 0;
    var maxElements = 30; // Limit for performance

    for (var j = 0; j < interactive.length && elementsTested < maxElements; j++) {
      var el = interactive[j];
      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(el)) continue;
      if (el.offsetParent === null) continue;
      elementsTested++;

      var selector = utils.generateSelector(el);
      var affectingQueries = categorizeElement(el, index);

      // Get base styles
      var baseStyle = pageDom.computed(el);
      var baseColor = baseStyle.color;
      var baseBg = baseStyle.backgroundColor;

      // Skip transparent backgrounds
      if (baseBg === 'rgba(0, 0, 0, 0)' || baseBg === 'transparent') continue;

      // Check base state contrast
      var baseContrast = names.getContrast(baseColor, baseBg);
      var isLargeText = parseInt(baseStyle.fontSize) >= 18 ||
        (parseInt(baseStyle.fontSize) >= 14 && parseInt(baseStyle.fontWeight) >= 700);

      var requiredRatio = isLargeText ? largeThreshold : normalThreshold;

      if (baseContrast.ratio < requiredRatio) {
        var baseMsg = 'Insufficient contrast in default state: ' + baseContrast.ratio.toFixed(2) + ':1';
        var baseID = scoring.computeFindingID('color-contrast', selector, baseMsg);
        scoring.registerFinding(baseID, selector);
        fixable.push({
          id: baseID,
          type: 'color-contrast',
          severity: 'error',
          impact: 8,
          selector: selector,
          element: scoring.truncateHtml(el),
          message: baseMsg,
          fix: 'Increase contrast between ' + baseColor + ' and ' + baseBg + ' to at least ' + requiredRatio + ':1',
          wcag: '1.4.3',
          contrast: baseContrast.ratio,
          required: requiredRatio
        });
      }

      // Test focus state
      try {
        el.focus();
        var focusStyle = pageDom.computed(el);
        var focusColor = focusStyle.color;
        var focusBg = focusStyle.backgroundColor;
        var focusOutline = focusStyle.outlineColor;

        if ((focusColor !== baseColor || focusBg !== baseBg) &&
            focusBg !== 'rgba(0, 0, 0, 0)' && focusBg !== 'transparent') {
          var focusContrast = names.getContrast(focusColor, focusBg);
          if (focusContrast.ratio < requiredRatio) {
            var focusMsg = 'Insufficient contrast in focus state: ' + focusContrast.ratio.toFixed(2) + ':1';
            var focusID = scoring.computeFindingID('color-contrast-focus', selector, focusMsg);
            scoring.registerFinding(focusID, selector);
            fixable.push({
              id: focusID,
              type: 'color-contrast-focus',
              severity: 'error',
              impact: 7,
              selector: selector,
              element: scoring.truncateHtml(el),
              message: focusMsg,
              fix: 'Increase focus state contrast to at least ' + requiredRatio + ':1',
              wcag: '1.4.3'
            });
          }
        }

        if (focusOutline && focusBg && focusBg !== 'rgba(0, 0, 0, 0)') {
          var outlineContrast = names.getContrast(focusOutline, focusBg);
          if (outlineContrast.ratio < 3) {
            var outlineMsg = 'Focus outline contrast too low: ' + outlineContrast.ratio.toFixed(2) + ':1 (min 3:1)';
            var outlineID = scoring.computeFindingID('focus-outline-contrast', selector, outlineMsg);
            scoring.registerFinding(outlineID, selector);
            fixable.push({
              id: outlineID,
              type: 'focus-outline-contrast',
              severity: 'error',
              impact: 7,
              selector: selector,
              message: outlineMsg,
              fix: 'Use a focus outline color with at least 3:1 contrast against background',
              wcag: '2.4.7'
            });
          }
        }

        el.blur();
      } catch (e) {
        // Some elements can't be focused, skip
      }

      // Track untested media queries as informational
      if (affectingQueries.length > 0) {
        var inactiveQueries = affectingQueries.filter(function(q) {
          return !index.mediaQueries[q].active;
        });

        if (inactiveQueries.length > 0 && fixable.length < 5) { // Only add a few
          var untestedMsg = 'Element has ' + inactiveQueries.length + ' untested responsive style(s)';
          informational.push({
            id: scoring.computeFindingID('untested-media-query', selector, untestedMsg),
            type: 'untested-media-query',
            severity: 'info',
            message: untestedMsg,
            context: {
              selector: selector,
              queries: inactiveQueries.slice(0, 3) // Limit for token efficiency
            }
          });
        }
      }
    }

    // Generate test recommendations as informational
    if (index.discoveredBreakpoints.length > 0) {
      var untested = index.discoveredBreakpoints.filter(function(bp) {
        return Math.abs(bp - currentWidth) > 50;
      });

      if (untested.length > 0) {
        var vpMsg = 'Re-run audit at these viewport widths for full coverage: ' + untested.slice(0, 5).join(', ') + 'px';
        informational.push({
          id: scoring.computeFindingID('viewport-testing-needed', 'document', vpMsg),
          type: 'viewport-testing-needed',
          severity: 'info',
          message: vpMsg,
          context: { breakpoints: untested }
        });
      }
    }

    if (index.discoveredColorSchemes.length > 0) {
      var untestedSchemes = index.discoveredColorSchemes.filter(function(s) { return s !== currentScheme; });
      if (untestedSchemes.length > 0) {
        var schemeTestMsg = 'Re-run audit in ' + untestedSchemes.join(', ') + ' mode for full coverage';
        informational.push({
          id: scoring.computeFindingID('color-scheme-testing-needed', 'document', schemeTestMsg),
          type: 'color-scheme-testing-needed',
          severity: 'info',
          message: schemeTestMsg,
          context: { currentScheme: currentScheme, untestedSchemes: untestedSchemes }
        });
      }
    }

    // Calculate score and grade
    var score = scoring.calculateScore(fixable);
    var grade = scoring.getGrade(score);

    // === AI-OPTIMIZED RESPONSE (DEFAULT) ===
    // Groups issues by type with limited examples for token efficiency
    if (!raw) {
      var issuesByType = {};
      var errorCount = 0;
      var warningCount = 0;

      // Group issues by type
      fixable.forEach(function(issue) {
        if (!issuesByType[issue.type]) {
          issuesByType[issue.type] = {
            type: issue.type,
            severity: issue.severity,
            wcag: issue.wcag || '',
            fix: issue.fix || '',
            count: 0,
            examples: []
          };
        }
        issuesByType[issue.type].count++;
        if (issue.severity === 'error') errorCount++;
        else if (issue.severity === 'warning') warningCount++;

        // Limit examples per type
        if (issuesByType[issue.type].examples.length < maxExamples) {
          issuesByType[issue.type].examples.push({
            selector: issue.selector,
            message: issue.message
          });
        }
      });

      return {
        audit: 'accessibility',
        mode: 'comprehensive',
        level: level,
        checkedAt: new Date().toISOString(),
        score: score,
        grade: grade,
        stats: {
          totalIssues: fixable.length,
          errors: errorCount,
          warnings: warningCount,
          info: informational.length,
          elementsTested: elementsTested,
          totalInteractive: interactive.length
        },
        raw: {
          issuesByType: issuesByType,
          cssAnalysis: {
            currentViewport: currentWidth,
            currentColorScheme: currentScheme,
            breakpointsToTest: index.discoveredBreakpoints.filter(function(bp) {
              return Math.abs(bp - currentWidth) > 50;
            }).slice(0, 5),
            colorSchemesToTest: index.discoveredColorSchemes.filter(function(s) {
              return s !== currentScheme;
            })
          }
        }
      };
    }

    // === RAW RESPONSE (raw: true) ===
    // Returns verbose detailed format with all issues and context
    var summary = scoring.generateSummary(fixable, informational, checksRun.length);
    var actions = scoring.generateActions(fixable);

    // Build stats
    var stats = {
      errors: fixable.filter(function(i) { return i.severity === 'error'; }).length,
      warnings: fixable.filter(function(i) { return i.severity === 'warning'; }).length,
      info: informational.length,
      fixable: fixable.length,
      informational: informational.length,
      elementsTested: elementsTested,
      totalInteractive: interactive.length
    };

    return {
      mode: 'comprehensive',
      level: level,
      summary: summary,
      score: score,
      grade: grade,
      checkedAt: new Date().toISOString(),
      checksRun: checksRun,
      fixable: fixable,
      informational: informational,
      actions: actions,
      stats: stats,
      cssAnalysis: {
        currentViewport: currentWidth,
        currentColorScheme: currentScheme,
        discoveredBreakpoints: index.discoveredBreakpoints,
        discoveredColorSchemes: index.discoveredColorSchemes,
        totalMediaQueries: Object.keys(index.mediaQueries).length
      }
    };
  }

  return {
    runComprehensiveAudit: runComprehensiveAudit
  };
});
