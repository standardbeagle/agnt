// Running the audit over the viewports.
window.__devtool_part('responsive/audit-run', [
  'responsive/frames', 'responsive/layout-findings', 'responsive/report'
], function(
  frames, layoutFindings, report
) {
  'use strict';

  // Default viewports for responsive testing
  var DEFAULT_VIEWPORTS = [
    { name: 'mobile', width: 375, height: 667 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'desktop', width: 1440, height: 900 }
  ];

  // Audit state for concurrent request handling
  var auditState = {
    pending: null,       // Current pending audit Promise
    lastResult: null,    // Cached result from last audit
    lastTime: 0          // Timestamp of last audit
  };

  // Debounce window in ms - return cached result if within this window
  var DEBOUNCE_WINDOW = 500;

  /**
   * Run a single viewport audit
   */
  function auditViewport(viewport, options) {
    return new Promise(function(resolve, reject) {
      var container = frames.createContainer();
      var iframe = frames.createIframe(viewport);

      frames.iframePool.active = iframe;
      container.appendChild(iframe);

      frames.waitForIframeLoad(iframe, options.timeout || 10000)
        .then(function() {
          // Run audits in iframe context
          var issues = [];
          var iframeWindow = iframe.contentWindow;
          var iframeDoc = iframe.contentDocument;

          if (!iframeWindow || !iframeDoc) {
            throw new Error('Cannot access iframe content');
          }

          // Run enabled checks. A check that throws is recorded in
          // checkErrors so a broken checker cannot pass as a clean page.
          var checks = options.checks || ['layout', 'overflow', 'a11y'];
          var checkErrors = [];

          if (checks.indexOf('layout') !== -1) {
            try {
              var layoutIssues = layoutFindings.detectLayoutIssues(iframeWindow, viewport.width);
              issues = issues.concat(layoutIssues);
            } catch (e) {
              console.warn('[DevTool] Layout check failed:', e.message);
              checkErrors.push({ check: 'layout', error: e.message });
            }
          }

          if (checks.indexOf('overflow') !== -1) {
            try {
              var overflowIssues = layoutFindings.detectOverflowIssues(iframeWindow, viewport.width);
              issues = issues.concat(overflowIssues);
            } catch (e) {
              console.warn('[DevTool] Overflow check failed:', e.message);
              checkErrors.push({ check: 'overflow', error: e.message });
            }
          }

          // Handle a11y check (async)
          var a11yPromise;
          if (checks.indexOf('a11y') !== -1) {
            a11yPromise = layoutFindings.runResponsiveA11yCheck(iframeWindow, viewport.width, options)
              .catch(function(e) {
                console.warn('[DevTool] A11y check failed:', e.message);
                checkErrors.push({ check: 'a11y', error: e.message });
                return [];
              });
          } else {
            a11yPromise = Promise.resolve([]);
          }

          a11yPromise.then(function(a11yIssues) {
            issues = issues.concat(a11yIssues);

            // Cleanup
            frames.cleanupIframe(iframe);

            resolve({
              name: viewport.name,
              width: viewport.width,
              height: viewport.height,
              issues: issues,
              issueCount: issues.length,
              checkErrors: checkErrors,
              checksComplete: checkErrors.length === 0,
              timestamp: Date.now()
            });
          });
        })
        .catch(function(err) {
          frames.cleanupIframe(iframe);
          reject(err);
        });
    });
  }

  /**
   * Run the full responsive audit across all viewports
   * @param {object} options - Audit options
   * @param {array} options.viewports - Custom viewports to test
   * @param {array} options.checks - Checks to run: ['layout', 'overflow', 'a11y']
   * @param {number} options.timeout - Load timeout per viewport (ms)
   * @param {boolean} options.raw - Return raw JSON instead of compact text
   * @returns {Promise<object>} Audit results
   */
  function audit(options) {
    options = options || {};

    var viewports = options.viewports || DEFAULT_VIEWPORTS;
    var checks = options.checks || ['layout', 'overflow', 'a11y'];
    var timeout = options.timeout || 10000;

    // Debounce: if an audit is already in progress, return the existing promise
    if (auditState.pending) {
      return auditState.pending.then(function(result) {
        // After pending resolves, check if we should return cached result
        var now = Date.now();
        if (auditState.lastResult && (now - auditState.lastTime) < DEBOUNCE_WINDOW) {
          // Options might differ for raw mode, so format accordingly
          if (options.raw) {
            return report.formatJSON(auditState.lastResult);
          }
          return report.formatCompactResults(auditState.lastResult);
        }
        // If cache is stale, run a new audit
        return runAuditInternal(viewports, checks, timeout, options);
      });
    }

    // Check if we have a recent cached result
    var now = Date.now();
    if (auditState.lastResult && (now - auditState.lastTime) < DEBOUNCE_WINDOW) {
      var cachedPromise = new Promise(function(resolve) {
        if (options.raw) {
          resolve(report.formatJSON(auditState.lastResult));
        } else {
          resolve(report.formatCompactResults(auditState.lastResult));
        }
      });
      return cachedPromise;
    }

    return runAuditInternal(viewports, checks, timeout, options);
  }

  /**
   * Internal audit execution (bypasses debouncing)
   */
  function runAuditInternal(viewports, checks, timeout, options) {
    var auditPromise = new Promise(function(resolve, reject) {
      var results = {
        viewports: {},
        summary: {
          total: 0,
          critical: 0,
          warning: 0,
          info: 0
        },
        patterns: {
          mobileOnly: 0,
          tabletOnly: 0,
          desktopOnly: 0,
          crossViewport: 0
        },
        timestamp: Date.now(),
        duration: 0
      };

      var startTime = Date.now();
      var viewportIndex = 0;

      // Sequential processing to avoid memory pressure
      function processNextViewport() {
        if (viewportIndex >= viewports.length) {
          // All done - calculate patterns
          report.calculatePatterns(results);
          results.duration = Date.now() - startTime;

          if (options.raw) {
            // Transform to match spec format for raw JSON output
            resolve(report.formatJSON(results));
          } else {
            resolve(report.formatCompactResults(results));
          }
          return;
        }

        var viewport = viewports[viewportIndex];
        viewportIndex++;

        auditViewport(viewport, { checks: checks, timeout: timeout })
          .then(function(viewportResult) {
            // Store viewport results
            results.viewports[viewport.name] = {
              width: viewport.width,
              height: viewport.height,
              issues: viewportResult.issues,
              issueCount: viewportResult.issueCount,
              checkErrors: viewportResult.checkErrors || [],
              checksComplete: viewportResult.checksComplete !== false
            };

            // Update summary counts and attach remediation actions
            for (var i = 0; i < viewportResult.issues.length; i++) {
              var issue = viewportResult.issues[i];
              if (!issue.next) {
                issue.next = report.responsiveNextAction(issue);
              }
              results.summary.total++;
              if (issue.severity === 'critical') {
                results.summary.critical++;
              } else if (issue.severity === 'warning') {
                results.summary.warning++;
              } else {
                results.summary.info++;
              }
            }

            // Process next viewport
            processNextViewport();
          })
          .catch(function(err) {
            // Store error for this viewport but continue
            results.viewports[viewport.name] = {
              width: viewport.width,
              height: viewport.height,
              error: err.message,
              issues: [],
              issueCount: 0,
              checkErrors: [{ check: 'viewport', error: err.message }],
              checksComplete: false
            };

            processNextViewport();
          });
      }

      // Start processing
      processNextViewport();
    });

    // Store pending promise and handle completion
    auditState.pending = auditPromise;

    return auditPromise.then(function(result) {
      // Cache result and clear pending state
      auditState.lastResult = result;
      auditState.lastTime = Date.now();
      auditState.pending = null;
      return result;
    }).catch(function(err) {
      // Clear pending on error
      auditState.pending = null;
      throw err;
    });
  }

  return {
    DEFAULT_VIEWPORTS: DEFAULT_VIEWPORTS,
    audit: audit
  };
});
