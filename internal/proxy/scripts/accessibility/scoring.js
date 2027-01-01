// Findings: their ids, their score and grade, and the audit's summary.
window.__devtool_part('accessibility/scoring', [], function() {
  'use strict';

  var utils = window.__devtool_utils;

  // Shared audit helpers (audit-utils.js): stable FNV-1a finding ids + the
  // shared window.__devtool.audit.findingSelectors highlight registry.
  // NOTE: accessibility.js loads BEFORE audit-utils.js in the module order, so
  // these must resolve window.__devtool_audit_utils lazily at call time.
  function computeFindingID(type, selector, message) {
    return window.__devtool_audit_utils.computeFindingID(type, selector, message);
  }

  function registerFinding(id, selector) {
    window.__devtool_audit_utils.registerFinding(id, selector);
  }

  // Calculate score from issues (start at 100, subtract based on severity)
  function calculateScore(issues) {
    var score = 100;
    for (var i = 0; i < issues.length; i++) {
      var issue = issues[i];
      if (issue.severity === 'error' || issue.severity === 'critical') {
        score -= 10;
      } else if (issue.severity === 'warning') {
        score -= 5;
      } else if (issue.severity === 'info') {
        score -= 1;
      }
    }
    return Math.max(0, score);
  }

  // Get letter grade from score — canonical shared A-F scale (audit-utils.js),
  // resolved lazily because accessibility.js loads before audit-utils.js.
  function getGrade(score) {
    return window.__devtool_audit_utils.calculateGrade(score);
  }

  // Truncate HTML to max length
  function truncateHtml(el, maxLength) {
    if (!el) return '';
    var html = utils.passwordSafeOuterHTML(el);
    maxLength = maxLength || 100;
    if (html.length <= maxLength) return html;
    return html.substring(0, maxLength) + '...';
  }

  // Group issues by type and count
  function groupIssuesByType(issues) {
    var groups = {};
    for (var i = 0; i < issues.length; i++) {
      var issue = issues[i];
      if (!groups[issue.type]) {
        groups[issue.type] = [];
      }
      groups[issue.type].push(issue);
    }
    return groups;
  }

  // Generate actionable summary from issues
  function generateSummary(fixable, informational, checkCount) {
    var errors = fixable.filter(function(i) { return i.severity === 'error'; }).length;
    var warnings = fixable.filter(function(i) { return i.severity === 'warning'; }).length;

    if (errors === 0 && warnings === 0) {
      return 'No accessibility issues found across ' + checkCount + ' checks.';
    }

    var groups = groupIssuesByType(fixable);
    var topTypes = Object.keys(groups).slice(0, 3);
    var typeDescriptions = topTypes.map(function(type) {
      return groups[type].length + ' ' + type.replace(/-/g, ' ');
    }).join(', ');

    var prefix = errors > 0 ?
      errors + ' critical accessibility error' + (errors > 1 ? 's' : '') :
      warnings + ' accessibility warning' + (warnings > 1 ? 's' : '');

    return prefix + ' found: ' + typeDescriptions + '.';
  }

  // Generate prioritized actions from fixable issues
  function generateActions(fixable) {
    var groups = groupIssuesByType(fixable);
    var actions = [];

    // Sort by count * average impact
    var sorted = Object.keys(groups).map(function(type) {
      var issues = groups[type];
      var avgImpact = issues.reduce(function(sum, i) { return sum + (i.impact || 5); }, 0) / issues.length;
      return { type: type, issues: issues, avgImpact: avgImpact, priority: issues.length * avgImpact };
    }).sort(function(a, b) { return b.priority - a.priority; });

    for (var i = 0; i < Math.min(sorted.length, 5); i++) {
      var group = sorted[i];
      var count = group.issues.length;
      var firstFix = group.issues[0].fix || 'Fix this issue';

      if (count === 1) {
        actions.push(firstFix + ' (' + group.issues[0].selector + ')');
      } else {
        var selectors = group.issues.slice(0, 3).map(function(i) { return i.selector; });
        actions.push(firstFix.replace(/this element|the element/gi, count + ' elements') +
          ' (e.g., ' + selectors.join(', ') + ')');
      }
    }

    return actions;
  }

  return {
    computeFindingID: computeFindingID,
    registerFinding: registerFinding,
    calculateScore: calculateScore,
    getGrade: getGrade,
    truncateHtml: truncateHtml,
    generateSummary: generateSummary,
    generateActions: generateActions
  };
});
