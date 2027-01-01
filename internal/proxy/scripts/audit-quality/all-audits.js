// Running every audit and joining their results.
window.__devtool_part('audit-quality/all-audits', ['audit-quality/page-quality'], function(pageQuality) {
  'use strict';

    // Runs all audits and provides a unified report with prioritized actions
  // Options:
  //   detailLevel: 'summary' | 'compact' (default) | 'full'
  //   includeAccessibility: boolean (default: true) - requires async
  //   raw: boolean - if true, returns verbose detailed format from all audits (default: false, returns AI-optimized format)
  function auditAll(options) {
    options = options || {};
    var detailLevel = options.detailLevel || 'compact';
    var includeAccessibility = options.includeAccessibility !== false;
    var raw = options.raw === true; // Default: false (AI-optimized format)

    // Run all synchronous audits (with raw option if requested)
    var auditOpts = raw
      ? { raw: true }
      : { detailLevel: detailLevel };

    var domResult = window.__devtool_audit_dom.auditDOMComplexity(auditOpts);
    var cssResult = window.__devtool_audit_css.auditCSS(auditOpts);
    var securityResult = window.__devtool_audit_security.auditSecurity(auditOpts);
    var seoResult = pageQuality.auditPageQuality(auditOpts);
    var performanceResult = window.__devtool_audit_performance.auditPerformance(auditOpts);
    // API efficiency audit (7th). Synchronous — reads the api-tracker buffer.
    // Guarded: degrades to null if the module isn't loaded.
    var apiResult = (window.__devtool_audit_api && window.__devtool_audit_api.auditAPIEfficiency)
      ? window.__devtool_audit_api.auditAPIEfficiency(auditOpts)
      : null;
    // Loading (spinner) audit (8th). Synchronous — reads the spinner timeline.
    // Guarded: degrades to null if the module isn't loaded.
    var loadingResult = (window.__devtool_audit_loading && window.__devtool_audit_loading.auditLoading)
      ? window.__devtool_audit_loading.auditLoading(auditOpts)
      : null;

    // === AI-OPTIMIZED AGGREGATION (DEFAULT) ===
    // Returns combined grouped data from all audits for AI to generate contextual summaries
    if (!raw) {
      // Run accessibility audit if available (for automation we want all data)
      var accessibilityPromise;
      if (includeAccessibility && window.__devtool_accessibility && window.__devtool_accessibility.auditAccessibility) {
        accessibilityPromise = window.__devtool_accessibility.auditAccessibility({ mode: 'standard' })
          .catch(function() { return null; });
      } else {
        accessibilityPromise = Promise.resolve(null);
      }

      return accessibilityPromise.then(function(accessibilityResult) {
        // Calculate overall scores for prioritization
        var scores = {
          dom: domResult.score,
          css: cssResult.score,
          security: securityResult.score,
          seo: seoResult.score,
          performance: performanceResult.score
        };

        if (apiResult && !apiResult.notApplicable) {
          scores.api = apiResult.score;
        }

        if (loadingResult && !loadingResult.notApplicable) {
          scores.loading = loadingResult.score;
        }

        if (accessibilityResult) {
          scores.accessibility = accessibilityResult.score;
        }

        // Find lowest scoring audits (areas needing most attention)
        var priorityOrder = Object.keys(scores).sort(function(a, b) {
          return scores[a] - scores[b];
        });

        // Calculate overall weighted score
        var weights = { security: 1.5, accessibility: 1.3, performance: 1.2, api: 1.1, loading: 1.1, seo: 1.0, dom: 0.8, css: 0.7 };
        var totalWeight = 0;
        var weightedSum = 0;
        for (var auditName in scores) {
          var weight = weights[auditName] || 1.0;
          weightedSum += scores[auditName] * weight;
          totalWeight += weight;
        }
        var overallScore = Math.round(weightedSum / totalWeight);

        // Grade
        var grade = 'F';
        if (overallScore >= 90) grade = 'A';
        else if (overallScore >= 80) grade = 'B';
        else if (overallScore >= 70) grade = 'C';
        else if (overallScore >= 60) grade = 'D';

        // Build summary for AI
        var lowestAudit = priorityOrder[0];
        var summary = 'Overall ' + overallScore + '/100 (' + grade + '). Priority: ' +
          lowestAudit + ' (' + scores[lowestAudit] + ')';

        // Collect all automation hints
        var allLookFor = [];
        var allSuggestionsNeeded = [];
        [domResult, cssResult, securityResult, seoResult, performanceResult, apiResult, loadingResult, accessibilityResult]
          .filter(function(r) { return r && r.automationHints; })
          .forEach(function(r) {
            if (r.automationHints.lookFor) {
              allLookFor = allLookFor.concat(r.automationHints.lookFor);
            }
            if (r.automationHints.suggestionsNeeded) {
              allSuggestionsNeeded = allSuggestionsNeeded.concat(r.automationHints.suggestionsNeeded);
            }
          });

        return {
          audit: 'all',
          summary: summary,
          overallScore: overallScore,
          grade: grade,
          priorityOrder: priorityOrder,
          scores: scores,
          audits: {
            dom: domResult,
            css: cssResult,
            security: securityResult,
            seo: seoResult,
            performance: performanceResult,
            api: apiResult,
            loading: loadingResult,
            accessibility: accessibilityResult
          },
          automationHints: {
            priorityAreas: priorityOrder.slice(0, 3),
            lookFor: allLookFor,
            suggestionsNeeded: allSuggestionsNeeded,
            context: {
              pageUrl: window.location.href,
              pageTitle: document.title,
              doctype: document.doctype ? document.doctype.name : 'unknown'
            }
          }
        };
      });
    }

    // === RAW RESPONSE (raw: true) ===
    // Returns verbose detailed format from all audits
    function combineResults(accessibilityResult) {
      var audits = {
        dom: {
          score: domResult.score,
          grade: domResult.grade,
          errors: domResult.stats.errors,
          warnings: domResult.stats.warnings,
          hotspots: domResult.hotspots ? domResult.hotspots.length : 0
        },
        css: {
          score: cssResult.score,
          grade: cssResult.grade,
          errors: cssResult.stats.errors,
          warnings: cssResult.stats.warnings,
          inlineStyles: cssResult.metrics ? cssResult.metrics.inlineStyleCount : 0
        },
        security: {
          score: securityResult.score,
          grade: securityResult.grade,
          critical: securityResult.stats.critical || 0,
          errors: securityResult.stats.errors,
          warnings: securityResult.stats.warnings
        },
        seo: {
          score: seoResult.score,
          grade: seoResult.grade,
          errors: seoResult.stats.errors,
          warnings: seoResult.stats.warnings
        },
        performance: {
          score: performanceResult.score,
          grade: performanceResult.grade,
          coreWebVitals: performanceResult.coreWebVitals
        }
      };

      if (apiResult && !apiResult.notApplicable) {
        audits.api = {
          score: apiResult.score,
          grade: apiResult.grade,
          findings: apiResult.findings ? apiResult.findings.length : 0
        };
      }

      if (loadingResult && !loadingResult.notApplicable) {
        audits.loading = {
          score: loadingResult.score,
          grade: loadingResult.grade,
          findings: loadingResult.findings ? loadingResult.findings.length : 0
        };
      }

      if (accessibilityResult) {
        audits.accessibility = {
          score: accessibilityResult.score,
          grade: accessibilityResult.grade,
          errors: accessibilityResult.stats ? accessibilityResult.stats.errors : 0,
          warnings: accessibilityResult.stats ? accessibilityResult.stats.warnings : 0
        };
      }

      // Calculate overall score (weighted average)
      var weights = {
        security: 1.5,    // Security is critical
        accessibility: 1.3,
        performance: 1.2,
        api: 1.1,
        loading: 1.1,
        seo: 1.0,
        dom: 0.8,
        css: 0.7
      };

      var totalWeight = 0;
      var weightedSum = 0;

      for (var auditName in audits) {
        var weight = weights[auditName] || 1.0;
        weightedSum += audits[auditName].score * weight;
        totalWeight += weight;
      }

      var overallScore = Math.round(weightedSum / totalWeight);

      // Overall grade
      var grade = 'F';
      if (overallScore >= 90) grade = 'A';
      else if (overallScore >= 80) grade = 'B';
      else if (overallScore >= 70) grade = 'C';
      else if (overallScore >= 60) grade = 'D';

      // Collect all fixable issues with audit source
      var allFixable = [];

      function addIssues(issues, auditName) {
        if (!issues) return;
        for (var i = 0; i < issues.length; i++) {
          var issue = issues[i];
          allFixable.push({
            audit: auditName,
            id: issue.id,
            type: issue.type,
            severity: issue.severity,
            impact: issue.impact || 5,
            selector: issue.selector,
            message: issue.message,
            fix: issue.fix
          });
        }
      }

      addIssues(domResult.fixable, 'dom');
      addIssues(cssResult.fixable, 'css');
      addIssues(securityResult.fixable, 'security');
      addIssues(seoResult.fixable, 'seo');
      addIssues(performanceResult.fixable, 'performance');
      if (apiResult) {
        addIssues(apiResult.fixable || apiResult.findings, 'api');
      }
      if (loadingResult) {
        addIssues(loadingResult.fixable || loadingResult.findings, 'loading');
      }
      if (accessibilityResult && accessibilityResult.fixable) {
        addIssues(accessibilityResult.fixable, 'accessibility');
      }

      // Sort by impact (highest first), then by severity
      var severityOrder = { critical: 0, error: 1, warning: 2, info: 3 };
      allFixable.sort(function(a, b) {
        if (b.impact !== a.impact) return b.impact - a.impact;
        return (severityOrder[a.severity] || 4) - (severityOrder[b.severity] || 4);
      });

      // Generate prioritized actions (top 10)
      var prioritizedActions = [];
      for (var j = 0; j < Math.min(10, allFixable.length); j++) {
        var item = allFixable[j];
        // Generate action text from fix, message, or type-based fallback
        var actionText = item.fix || item.message;
        if (!actionText) {
          // Generate clear direction from type
          var typeToAction = {
            'duplicate-id': 'Fix duplicate ID conflicts',
            'excessive-children': 'Reduce child elements or componentize',
            'excessive-depth': 'Flatten DOM nesting structure',
            'excessive-attributes': 'Simplify element attributes',
            'large-list': 'Implement virtualization or pagination',
            'large-table': 'Add pagination or virtual scrolling',
            'large-form': 'Split into multi-step form',
            'excessive-handlers': 'Refactor inline event handlers',
            'inline-style-pattern': 'Extract to CSS utility class',
            'hardcoded-color': 'Replace with CSS variable',
            'z-index-inflation': 'Implement layered z-index system',
            'fixed-dimensions': 'Use responsive units',
            'missing-title': 'Add descriptive page title',
            'missing-description': 'Add meta description',
            'missing-canonical': 'Add canonical link tag',
            'missing-viewport': 'Add viewport meta tag',
            'missing-og-tags': 'Add Open Graph meta tags',
            'missing-twitter-tags': 'Add Twitter Card meta tags',
            'missing-h1': 'Add H1 heading',
            'heading-hierarchy': 'Fix heading hierarchy order',
            'missing-structured-data': 'Add JSON-LD structured data',
            'invalid-structured-data': 'Fix malformed structured data',
            'exposed-secret': 'Remove secret from client-side code',
            'xss-vector': 'Sanitize DOM manipulation',
            'eval-usage': 'Replace eval with safe alternatives',
            'insecure-storage': 'Use secure session storage',
            'insecure-form': 'Change form action to HTTPS',
            'http-login': 'Enable HTTPS for login forms',
            'missing-csrf': 'Add CSRF token to forms',
            'sensitive-params': 'Remove sensitive data from URL',
            'clickjacking': 'Add X-Frame-Options header',
            'postmessage-no-origin': 'Validate postMessage origin',
            'missing-sri': 'Add Subresource Integrity',
            'missing-noopener': 'Add rel="noopener" to links',
            'render-blocking': 'Defer or async load resources',
            'large-resource': 'Optimize or compress resource'
          };
          actionText = typeToAction[item.type] || ('Address ' + item.type.replace(/-/g, ' ') + ' issue');
        }
        prioritizedActions.push({
          priority: j + 1,
          audit: item.audit,
          action: actionText,
          impact: item.impact,
          severity: item.severity
        });
      }

      // Critical issues (impact >= 8 or severity critical/error)
      var criticalIssues = allFixable.filter(function(item) {
        return item.impact >= 8 || item.severity === 'critical' || item.severity === 'error';
      }).slice(0, 5);

      // Quick wins (impact >= 5 and simple fixes)
      var quickWins = allFixable.filter(function(item) {
        return item.impact >= 5 && item.fix && item.fix.length < 100;
      }).slice(0, 5);

      // Generate summary
      var criticalCount = criticalIssues.length;
      var highPriorityCount = allFixable.filter(function(i) { return i.impact >= 7; }).length;
      var summaryParts = ['Overall score ' + overallScore + '/100'];
      if (criticalCount > 0) {
        summaryParts.push(criticalCount + ' critical issue' + (criticalCount > 1 ? 's' : ''));
      }
      if (highPriorityCount > 0) {
        summaryParts.push(highPriorityCount + ' high priority fix' + (highPriorityCount > 1 ? 'es' : ''));
      }
      var summary = summaryParts.join('. ');

      // Build response
      var response = {
        summary: summary,
        overallScore: overallScore,
        grade: grade,
        checkedAt: new Date().toISOString(),
        audits: audits,
        prioritizedActions: prioritizedActions,
        criticalIssues: criticalIssues,
        quickWins: quickWins,
        stats: {
          totalIssues: allFixable.length,
          critical: criticalIssues.length,
          highPriority: highPriorityCount
        }
      };

      // Include full audit results in full mode
      if (detailLevel === 'full') {
        response.fullResults = {
          dom: domResult,
          css: cssResult,
          security: securityResult,
          seo: seoResult,
          performance: performanceResult
        };
        if (apiResult) {
          response.fullResults.api = apiResult;
        }
        if (loadingResult) {
          response.fullResults.loading = loadingResult;
        }
        if (accessibilityResult) {
          response.fullResults.accessibility = accessibilityResult;
        }
      }

      return response;
    }

    // If accessibility is included, we need to return a Promise
    // For raw mode, we need to request raw format from accessibility audit too
    if (includeAccessibility && window.__devtool_accessibility && window.__devtool_accessibility.auditAccessibility) {
      return window.__devtool_accessibility.auditAccessibility({ mode: 'standard', raw: true })
        .then(function(accessibilityResult) {
          return combineResults(accessibilityResult);
        })
        .catch(function(err) {
          console.warn('Accessibility audit failed:', err);
          return combineResults(null);
        });
    }

    // Synchronous path (no accessibility)
    return Promise.resolve(combineResults(null));
  }

  return {
    auditAll: auditAll
  };
});
