// The audit with axe-core.
window.__devtool_part('accessibility/axe-audit', ['accessibility/scoring'], function(scoring) {
  'use strict';

  var utils = window.__devtool_utils;

  // Load axe-core from CDN
  function loadAxeCore() {
    return new Promise(function(resolve, reject) {
      // Check if axe is already loaded
      if (window.axe) {
        resolve();
        return;
      }

      var script = document.createElement('script');
      script.src = '/__devtool_axe';
      script.onload = function() {
        resolve();
      };
      script.onerror = function() {
        reject(new Error('Failed to load axe-core from CDN'));
      };
      document.head.appendChild(script);
    });
  }

  // WCAG reference for common axe rule IDs
  var wcagReferences = {
    'image-alt': '1.1.1',
    'button-name': '4.1.2',
    'link-name': '2.4.4',
    'label': '1.3.1',
    'color-contrast': '1.4.3',
    'focus-order-semantics': '2.4.3',
    'heading-order': '1.3.1',
    'bypass': '2.4.1',
    'document-title': '2.4.2',
    'html-has-lang': '3.1.1',
    'landmark-one-main': '1.3.1',
    'region': '1.3.1',
    'aria-required-attr': '4.1.2',
    'aria-valid-attr': '4.1.2',
    'aria-hidden-focus': '4.1.2',
    'tabindex': '2.4.3',
    'input-button-name': '4.1.2',
    'form-field-multiple-labels': '1.3.1'
  };

  // Impact to score penalty mapping
  var impactPenalty = {
    'critical': 10,
    'serious': 8,
    'moderate': 5,
    'minor': 2
  };

  // axeScore scores axe violations PER RULE, not per node. Each failed rule
  // costs its impact weight × (1 + log2(nodes)), capped at 3× the weight, so
  // breadth (many different failures) is what drives a page to 0, while one
  // miss repeated on every label (38 low-contrast nodes) costs 24, not 304.
  // The old per-node sum floored any page with 13+ contrast misses at 0 and
  // made 13 and 300 failures indistinguishable. Returns the score and the
  // per-rule breakdown that explains it.
  function axeScore(violations) {
    var penalties = [];
    var total = 0;
    (violations || []).forEach(function(v) {
      var nodes = (v.nodes || []).length;
      if (!nodes) return;
      var w = impactPenalty[v.impact] || 5;
      var points = Math.round(Math.min(3 * w, w * (1 + Math.log(nodes) / Math.LN2)));
      total += points;
      penalties.push({ rule: v.id, impact: v.impact || 'unknown', nodes: nodes, points: points });
    });
    penalties.sort(function(a, b) { return b.points - a.points; });
    var score = Math.max(0, Math.min(100, 100 - total));
    var explain = penalties.length === 0
      ? 'No axe violations: 100.'
      : '100 − ' + penalties.map(function(p) { return p.points + ' (' + p.rule + ', ' + p.impact + ', ' + p.nodes + ' node' + (p.nodes === 1 ? '' : 's') + ')'; }).join(' − ') +
        ' = ' + score + '. Each failed rule costs its impact weight (critical 10, serious 8, moderate 5, minor 2) × (1 + log2 nodes), capped at 3× the weight.';
    return { score: score, penalties: penalties, explain: explain };
  }

  // Generate fix instructions for axe rule IDs
  function getFixInstruction(ruleId, node) {
    var fixes = {
      'image-alt': 'Add alt="[description]" attribute to this image',
      'button-name': 'Add text content, aria-label, or title to this button',
      'link-name': 'Add descriptive text or aria-label to this link',
      'label': 'Add a <label> element or aria-label to this input',
      'color-contrast': 'Increase text/background contrast ratio',
      'heading-order': 'Fix heading level order (no skipped levels)',
      'bypass': 'Add a skip link at the top of the page',
      'document-title': 'Add a descriptive <title> element',
      'html-has-lang': 'Add lang attribute to <html> element',
      'landmark-one-main': 'Add role="main" or <main> landmark',
      'region': 'Wrap content in appropriate landmark regions',
      'aria-required-attr': 'Add required ARIA attributes for this role',
      'aria-valid-attr': 'Fix invalid ARIA attribute values',
      'aria-hidden-focus': 'Remove focusable elements from aria-hidden containers',
      'tabindex': 'Use tabindex="0" or "-1" only, avoid positive values'
    };
    return fixes[ruleId] || 'Review and fix this accessibility issue';
  }

  // axeNodeHtml is a failing node's markup, read from the element: axe's own
  // node.html is raw outerHTML, a password field's value included.
  function axeNodeHtml(node, max) {
    return node.element ? utils.passwordSafeOuterHTML(node.element).substring(0, max) : '';
  }

  // Run axe-core audit with configurable options
  // Overhauled to match action-oriented output schema
  // Options:
  //   level: 'a' | 'aa' (default) | 'aaa'
  //   raw: boolean - if true, returns verbose detailed format (default: false, returns AI-optimized format)
  //   maxIssueTypes: number (default: 10) - max issue types to include in AI-optimized mode
  //   maxExamples: number (default: 3) - max examples per issue type in AI-optimized mode
  function runAxeAudit(options) {
    options = options || {};

    // Default to WCAG 2.1 Level AA
    var level = options.level || 'aa';
    var raw = options.raw === true; // Default: false (AI-optimized format)
    var maxIssueTypes = options.maxIssueTypes || 10;
    var maxExamples = options.maxExamples || 3;
    var runOnly = level === 'aaa' ? ['wcag2a', 'wcag2aa', 'wcag2aaa'] :
                  level === 'a' ? ['wcag2a'] : ['wcag2a', 'wcag2aa'];

    var axeOptions = {
      runOnly: {
        type: 'tag',
        values: runOnly
      },
      elementRef: true // for axeNodeHtml
    };

    // axe-core is third-party and walks the document itself, so it gets an
    // explicit context: the host page minus agnt's own injection (the same
    // nodes __devtool_page excludes). The exclude list lives in the CONTEXT
    // argument: inside the options object axe read it as the context and
    // dropped runOnly.
    var axeContext = {
      exclude: [
        ['#__devtool-root'],
        ['[id^="__devtool"]'],
        ['[class*="__devtool"]'],
        ['[data-devtool-ui]'],
        ['[data-agnt-scheme]']
      ]
    };

    // Allow custom element selection
    if (options.selector) {
      axeContext.include = [[options.selector]];
    }

    return window.axe.run(axeContext, axeOptions).then(function(results) {
      // === AI-OPTIMIZED RESPONSE (DEFAULT) ===
      // Groups issues by type with limited examples for token efficiency
      if (!raw) {
        var issuesByType = {};
        var totalIssues = 0;
        var criticalCount = 0;
        var seriousCount = 0;
        var moderateCount = 0;
        var minorCount = 0;

        // Group violations by rule ID
        results.violations.forEach(function(violation) {
          var count = violation.nodes.length;
          totalIssues += count;

          // Count by impact
          if (violation.impact === 'critical') criticalCount += count;
          else if (violation.impact === 'serious') seriousCount += count;
          else if (violation.impact === 'moderate') moderateCount += count;
          else minorCount += count;

          issuesByType[violation.id] = {
            ruleId: violation.id,
            impact: violation.impact,
            message: violation.help,
            wcag: wcagReferences[violation.id] || '',
            fix: getFixInstruction(violation.id, null),
            count: count,
            // Limit examples for token efficiency
            examples: violation.nodes.slice(0, maxExamples).map(function(node) {
              return {
                selector: node.target.join(', '),
                html: axeNodeHtml(node, 80)
              };
            })
          };
        });

        // Per-rule score with its own explanation (see axeScore).
        var scored = axeScore(results.violations);
        var score = scored.score;

        return {
          audit: 'accessibility',
          mode: 'axe-core',
          version: window.axe.version,
          level: level,
          checkedAt: new Date().toISOString(),
          score: score,
          grade: scoring.getGrade(score),
          scoring: { explain: scored.explain, penalties: scored.penalties },
          stats: {
            totalIssues: totalIssues,
            critical: criticalCount,
            serious: seriousCount,
            moderate: moderateCount,
            minor: minorCount,
            passed: results.passes.length,
            incomplete: results.incomplete.length,
            rulesChecked: results.passes.length + results.violations.length
          },
          // Grouped issues for AI processing - no duplication per node
          raw: {
            issuesByType: issuesByType,
            incompleteRules: results.incomplete.map(function(i) {
              return { id: i.id, count: i.nodes.length, message: i.help };
            }),
            passedRuleCount: results.passes.length
          }
        };
      }

      // === RAW RESPONSE (raw: true) ===
      // Returns verbose detailed format with all issues and context
      var fixable = [];
      var informational = [];
      var checksRun = [];

      // Track rule IDs for checksRun
      results.violations.forEach(function(v) { checksRun.push(v.id); });
      results.passes.forEach(function(p) { checksRun.push(p.id); });

      // Process violations into fixable issues
      results.violations.forEach(function(violation) {
        violation.nodes.forEach(function(node) {
          var severity = violation.impact === 'critical' || violation.impact === 'serious' ? 'error' : 'warning';
          var impactScore = impactPenalty[violation.impact] || 5;
          var axeSel = node.target.join(', ');
          var axeMsg = violation.help;
          var axeID = scoring.computeFindingID(violation.id, axeSel, axeMsg);
          scoring.registerFinding(axeID, axeSel);
          fixable.push({
            id: axeID,
            type: violation.id,
            severity: severity,
            impact: impactScore,
            selector: axeSel,
            element: axeNodeHtml(node, 100),
            message: axeMsg,
            fix: getFixInstruction(violation.id, node),
            wcag: wcagReferences[violation.id] || '',
            helpUrl: violation.helpUrl
          });
        });
      });

      // Add incomplete items as informational
      results.incomplete.forEach(function(incomplete) {
        var incompleteMsg = incomplete.help + ' (needs manual review)';
        informational.push({
          id: scoring.computeFindingID(incomplete.id + '-needs-review', 'document', incompleteMsg),
          type: incomplete.id + '-needs-review',
          severity: 'info',
          message: incompleteMsg,
          context: {
            nodeCount: incomplete.nodes.length,
            description: incomplete.description
          }
        });
      });

      // Add pass summary as informational
      if (results.passes.length > 0) {
        var passMsg = results.passes.length + ' accessibility checks passed';
        informational.push({
          id: scoring.computeFindingID('checks-passed', 'document', passMsg),
          type: 'checks-passed',
          severity: 'info',
          message: passMsg,
          context: { passedRules: results.passes.map(function(p) { return p.id; }) }
        });
      }

      // Same per-rule score as the default response (see axeScore).
      var scored = axeScore(results.violations);
      var score = scored.score;
      var grade = scoring.getGrade(score);

      // Generate summary and actions
      var summary = scoring.generateSummary(fixable, informational, checksRun.length);
      var actions = scoring.generateActions(fixable);

      // Build stats
      var errorCount = fixable.filter(function(i) { return i.severity === 'error'; }).length;
      var warningCount = fixable.filter(function(i) { return i.severity === 'warning'; }).length;

      var stats = {
        errors: errorCount,
        warnings: warningCount,
        info: informational.length,
        fixable: fixable.length,
        informational: informational.length,
        passed: results.passes.length,
        incomplete: results.incomplete.length
      };

      return {
        mode: 'axe-core',
        version: window.axe.version,
        level: level,
        summary: summary,
        score: score,
        grade: grade,
        scoring: { explain: scored.explain, penalties: scored.penalties },
        checkedAt: new Date().toISOString(),
        checksRun: checksRun.slice(0, 50), // Limit for token efficiency
        fixable: fixable,
        informational: informational,
        actions: actions,
        stats: stats
      };
    });
  }

  return {
    loadAxeCore: loadAxeCore,
    runAxeAudit: runAxeAudit
  };
});
