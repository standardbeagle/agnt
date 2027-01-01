// The audit's result, compact or as JSON.
window.__devtool_part('responsive/report', [], function() {
  'use strict';

  /**
   * Compute the remediation `next` action for a finding: one concrete
   * __devtool helper call whose arguments come from the finding itself.
   * The Go side renders this as the finding's `next:` line; the mapping is
   * keyed off the finding's message, set by the detectors above.
   */
  function responsiveNextAction(issue) {
    var sel = issue.selector || '';
    var msg = issue.message || '';
    if (msg.indexOf('horizontal scroll') !== -1) {
      return "proxy exec __devtool.getContainer('" + sel + "')";
    }
    if (msg.indexOf('fixed element covers') !== -1) {
      return "__devtool.getStacking('" + sel + "')";
    }
    if (msg.indexOf('clipped') !== -1 || msg.indexOf('truncated') !== -1) {
      return "__devtool.getBox('" + sel + "')";
    }
    // Image overflow and everything else (layout, a11y).
    return "__devtool.inspect('" + sel + "')";
  }

  /**
   * Calculate cross-viewport patterns
   */
  function calculatePatterns(results) {
    var viewportNames = Object.keys(results.viewports);
    if (viewportNames.length < 2) return;

    // Count issues per selector across viewports
    var selectorOccurrences = {};

    viewportNames.forEach(function(name) {
      var viewport = results.viewports[name];
      if (viewport.issues) {
        viewport.issues.forEach(function(issue) {
          var selector = issue.selector;
          if (!selectorOccurrences[selector]) {
            selectorOccurrences[selector] = {};
          }
          if (!selectorOccurrences[selector][issue.message]) {
            selectorOccurrences[selector][issue.message] = [];
          }
          selectorOccurrences[selector][issue.message].push(name);
        });
      }
    });

    // Classify patterns
    Object.keys(selectorOccurrences).forEach(function(selector) {
      Object.keys(selectorOccurrences[selector]).forEach(function(message) {
        var viewports = selectorOccurrences[selector][message];
        if (viewports.length === viewportNames.length) {
          results.patterns.crossViewport++;
        } else if (viewports.indexOf('mobile') !== -1 && viewports.length === 1) {
          results.patterns.mobileOnly++;
        } else if (viewports.indexOf('tablet') !== -1 && viewports.length === 1) {
          results.patterns.tabletOnly++;
        } else if (viewports.indexOf('desktop') !== -1 && viewports.length === 1) {
          results.patterns.desktopOnly++;
        }
      });
    });
  }

  /**
   * Format results in compact text format
   * Output format optimized for AI consumption
   */
  function formatCompactResults(results) {
    var lines = [];
    var viewportNames = Object.keys(results.viewports);

    lines.push('=== Responsive Audit: ' + viewportNames.length + ' viewports ===');
    lines.push('');

    viewportNames.forEach(function(name) {
      var viewport = results.viewports[name];
      var issueCount = viewport.issueCount || 0;

      lines.push(name.toUpperCase() + ' (' + viewport.width + 'px) - ' + issueCount + ' issues');

      if (viewport.error) {
        lines.push('  ERROR: ' + viewport.error);
      } else if (viewport.checkErrors && viewport.checkErrors.length > 0) {
        viewport.checkErrors.forEach(function(ce) {
          lines.push('  CHECK FAILED [' + ce.check + ']: ' + ce.error + ' (results incomplete)');
        });
      }
      if (!viewport.error && viewport.issues && viewport.issues.length > 0) {
        viewport.issues.slice(0, 10).forEach(function(issue) {
          // Icons: ! = warning/critical, o = info
          // Design spec uses ⚠ and ○, but ASCII ensures terminal compatibility
          var icon = issue.severity === 'critical' || issue.severity === 'warning' ? '!' : 'o';
          // Single line format: icon [type] selector - message #id
          var idSuffix = issue.id ? ' #' + issue.id : '';
          lines.push('  ' + icon + ' [' + issue.type + '] ' + issue.selector + ' - ' + issue.message + idSuffix);
        });

        if (viewport.issues.length > 10) {
          lines.push('  ... and ' + (viewport.issues.length - 10) + ' more issues');
        }
      }

      lines.push('');
    });

    // Summary: total issues (critical, minor) where minor = warning + info
    var minorCount = results.summary.warning + results.summary.info;
    lines.push('SUMMARY: ' + results.summary.total + ' issues (' + results.summary.critical + ' critical, ' + minorCount + ' minor)');

    // Failed checks mean the issue counts above are a lower bound, not a
    // clean bill of health — say so explicitly.
    var failedChecks = 0;
    viewportNames.forEach(function(name) {
      var v = results.viewports[name];
      if (v.checkErrors) failedChecks += v.checkErrors.length;
    });
    if (failedChecks > 0) {
      lines.push('WARNING: ' + failedChecks + ' check(s) failed — results are incomplete');
    }

    // Patterns line
    lines.push('PATTERNS: ' +
               results.patterns.mobileOnly + ' mobile-only, ' +
               results.patterns.tabletOnly + ' tablet-only, ' +
               results.patterns.crossViewport + ' cross-viewport');

    return lines.join('\n');
  }

  /**
   * Format results as JSON matching design spec
   * Transforms internal structure to spec format
   */
  function formatJSON(results) {
    var viewportNames = Object.keys(results.viewports);

    // Build viewports object with only width and issues
    var viewportsObj = {};
    var anyCheckErrors = false;
    viewportNames.forEach(function(name) {
      var viewport = results.viewports[name];
      viewportsObj[name] = {
        width: viewport.width,
        issues: viewport.issues || []
      };
      if (viewport.error) {
        viewportsObj[name].error = viewport.error;
      }
      if (viewport.checkErrors && viewport.checkErrors.length > 0) {
        viewportsObj[name].checkErrors = viewport.checkErrors;
        anyCheckErrors = true;
      }
    });

    return {
      viewports: viewportsObj,
      summary: {
        total: results.summary.total,
        critical: results.summary.critical,
        minor: results.summary.warning + results.summary.info,
        complete: !anyCheckErrors
      },
      patterns: {
        mobileOnly: results.patterns.mobileOnly,
        tabletOnly: results.patterns.tabletOnly,
        crossViewport: results.patterns.crossViewport
      }
    };
  }

  return {
    responsiveNextAction: responsiveNextAction,
    calculatePatterns: calculatePatterns,
    formatCompactResults: formatCompactResults,
    formatJSON: formatJSON
  };
});
