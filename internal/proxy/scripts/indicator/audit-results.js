// An audit's result as a summary for a person and as text for the agent.
window.__devtool_part('indicator/audit-results', [], function() {
  'use strict';

  // Format a human-readable summary for audit results
  // Updated to use new action-oriented audit schema with summary, score, grade
  function formatAuditSummary(auditId, result) {
    if (!result) {
      return 'No data captured';
    }
    if (result.error) {
      return 'Error: ' + result.error;
    }

    // New schema: if result has summary field, use it directly
    if (result.summary && typeof result.summary === 'string') {
      var prefix = '';
      if (result.grade) {
        prefix = '[' + result.grade + '] ';
      } else if (result.score !== undefined) {
        prefix = '[' + result.score + '/100] ';
      }
      return prefix + result.summary;
    }

    // Legacy support for older audit formats
    switch (auditId) {
      // Quality Audits
      case 'fullAudit':
        return 'Grade: ' + (result.grade || '?') + ' (' + (result.overallScore || 0) + '/100) - ' +
               (result.criticalIssues ? result.criticalIssues.length : 0) + ' critical issues';

      case 'accessibility':
        if (result.stats) {
          // AI-optimized format uses critical/serious/moderate/minor
          if (result.stats.totalIssues !== undefined) {
            var criticalCount = (result.stats.critical || 0) + (result.stats.serious || 0);
            var otherCount = (result.stats.moderate || 0) + (result.stats.minor || 0);
            if (result.stats.totalIssues === 0) {
              return '[' + (result.grade || 'A') + '] No accessibility issues found across ' + (result.stats.rulesChecked || result.stats.passed || 0) + ' checks.';
            }
            return '[' + (result.grade || '?') + '] ' + criticalCount + ' critical accessibility error' + (criticalCount !== 1 ? 's' : '') + ' found' + (otherCount > 0 ? ': ' + otherCount + ' ' + Object.keys((result.raw && result.raw.issuesByType) || {}).slice(0, 3).join(', ') : '') + '.';
          }
          // Legacy format
          return '[' + (result.grade || '?') + '] ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings';
        }
        return result.count + ' issue(s): ' + result.errors + ' errors, ' + result.warnings + ' warnings';

      case 'securityApi':
        if (result.error) { return 'API probe: ' + result.error; }
        if (result.mode === 'plan') {
          return 'Would probe ' + (result.endpoints_observed || 0) + ' observed endpoint(s) on ' + (result.target || 'the dev server') + '. Nothing was sent.';
        }
        if (result.mode === 'empty') { return result.note || 'No API calls observed yet.'; }
        if (result.mode === 'report' && result.report) {
          var rep = result.report;
          var found = (rep.findings || []).filter(function(f) { return f.status === 'found'; });
          var head = 'Probed ' + (rep.endpoints_probed || 0) + '/' + (rep.endpoints_seen || 0) + ' endpoint(s): ' + found.length + ' finding(s).';
          var lines = found.slice(0, 6).map(function(f) {
            return '\n  \u2022 [' + (f.severity || '?') + '] ' + (f.check || '') + ' ' + (f.where || '') + ' \u2014 ' + (f.what || '');
          }).join('');
          var withheld = (rep.skipped || []).length;
          var tail = withheld ? '\n  (' + withheld + ' state-changing route(s) withheld; enable with allow_state_change via the security_audit tool)' : '';
          return head + lines + tail + '\n  ' + (rep.limits && rep.limits.length ? 'See the report for what this did not cover.' : '');
        }
        return 'API security probe complete.';

      case 'security':
        if (result.stats) {
          // AI-optimized format
          if (result.stats.totalIssues !== undefined) {
            var criticalCount = (result.stats.critical || 0);
            var errorCount = (result.stats.errors || 0);
            if (result.stats.totalIssues === 0) {
              return '[' + (result.grade || 'A') + '] No security issues found.';
            }
            return '[' + (result.grade || '?') + '] ' + criticalCount + ' critical, ' + errorCount + ' errors';
          }
          // Legacy format
          return '[' + (result.grade || '?') + '] ' + result.stats.errors + ' errors, ' + result.stats.warnings + ' warnings';
        }
        return result.count + ' issue(s): ' + result.errors + ' errors, ' + result.warnings + ' warnings';

      case 'seo':
        if (result.meta && result.meta.title) {
          return '[' + (result.grade || '?') + '] Title: "' + result.meta.title.value.substring(0, 30) + '"';
        }
        return result.count + ' issue(s) - Title: "' + (result.title || 'missing').substring(0, 30) + '"';

      // Layout & Visual
      case 'layoutIssues':
        var overflowCount = result.overflows ? result.overflows.length : 0;
        var stackingCount = result.stackingContexts ? result.stackingContexts.length : 0;
        var offscreenCount = result.offscreen ? result.offscreen.length : 0;
        return overflowCount + ' overflows, ' + stackingCount + ' z-index contexts, ' + offscreenCount + ' offscreen';

      case 'textFragility':
        if (result.summary) {
          return result.summary.total + ' issue(s): ' + result.summary.errors + ' errors, ' + result.summary.warnings + ' warnings';
        }
        return (result.issues ? result.issues.length : 0) + ' text issues found';

      case 'responsiveRisk':
        if (result.summary) {
          return result.summary.total + ' risk(s): ' + result.summary.errors + ' errors, ' + result.summary.warnings + ' warnings';
        }
        return (result.issues ? result.issues.length : 0) + ' responsive risks found';

      // Debug Context
      case 'lastClick':
        if (!result || !result.click) {
          return 'No recent click recorded';
        }
        var click = result.click;
        var target = click.target ? (click.target.selector || click.target.tag) : 'unknown';
        return 'Clicked: ' + target.substring(0, 40);

      case 'recentMutations':
        var addedCount = result.added ? result.added.length : 0;
        var removedCount = result.removed ? result.removed.length : 0;
        var modifiedCount = result.modified ? result.modified.length : 0;
        return addedCount + ' added, ' + removedCount + ' removed, ' + modifiedCount + ' modified (last 30s)';

      // State Capture
      case 'captureState':
        var localCount = result.localStorage ? Object.keys(result.localStorage).length : 0;
        var sessionCount = result.sessionStorage ? Object.keys(result.sessionStorage).length : 0;
        var cookieCount = result.cookies ? Object.keys(result.cookies).length : 0;
        return localCount + ' localStorage, ' + sessionCount + ' sessionStorage, ' + cookieCount + ' cookies';

      case 'networkSummary':
        var entries = result.entries || [];
        var totalSize = entries.reduce(function(sum, e) { return sum + (e.size || 0); }, 0);
        var totalSizeKB = Math.round(totalSize / 1024);
        return entries.length + ' resources, ' + totalSizeKB + 'KB total';

      // Technical
      case 'domComplexity':
        if (result.metrics) {
          return '[' + (result.grade || '?') + '] ' + result.metrics.totalElements + ' elements, depth ' + result.metrics.maxDepth;
        }
        var rating = result.rating || 'unknown';
        return result.totalElements + ' nodes, depth ' + result.maxDepth + ' (' + rating + ')';

      case 'css':
        if (result.metrics) {
          return '[' + (result.grade || '?') + '] ' + result.metrics.inlineStyleCount + ' inline styles, ' + result.stats.fixable + ' issues';
        }
        return result.issues.length + ' issue(s), ' + result.inlineStyleCount + ' inline styles';

      default:
        // Try to create a generic summary
        if (typeof result === 'object') {
          var keys = Object.keys(result).slice(0, 3);
          return keys.map(function(k) { return k + ': ' + JSON.stringify(result[k]).substring(0, 20); }).join(', ');
        }
        return String(result).substring(0, 100);
    }
  }

  // Format audit result as actionable markdown for AI agent
  // Prioritizes issues by severity and provides fix instructions
  function formatAuditForAgent(auditType, label, result) {
    if (!result) {
      return '**' + label + '**: No data';
    }
    if (result.error) {
      return '**' + label + '**: Error - ' + result.error;
    }

    // Page structure (indicator-structure.js) arrives already as the compact
    // text page-structure.js formats: the outline, its tags and problems.
    if (auditType === 'pageStructure' && typeof result.text === 'string') {
      return '**' + label + '**\n' + result.text;
    }

    var lines = [];
    var grade = result.grade || '?';
    var score = result.score !== undefined ? result.score + '/100' : '';

    lines.push('**' + label + '** [' + grade + (score ? ', ' + score : '') + ']');

    // Handle accessibility audit (AI-optimized format)
    if (auditType === 'accessibility' && result.raw && result.raw.issuesByType) {
      var issues = result.raw.issuesByType;
      var issueKeys = Object.keys(issues);

      if (issueKeys.length === 0) {
        lines.push('No issues found.');
        return lines.join('\n');
      }

      // Sort by impact: critical > serious > moderate > minor
      var impactOrder = { critical: 0, serious: 1, moderate: 2, minor: 3 };
      issueKeys.sort(function(a, b) {
        return (impactOrder[issues[a].impact] || 4) - (impactOrder[issues[b].impact] || 4);
      });

      lines.push('');
      lines.push('**Fix these issues:**');

      // Limit to top 5 most important
      issueKeys.slice(0, 5).forEach(function(key, idx) {
        var issue = issues[key];
        var severity = issue.impact === 'critical' || issue.impact === 'serious' ? 'ERROR' : 'WARN';
        lines.push((idx + 1) + '. **' + issue.ruleId + '** [' + severity + '] - ' + issue.count + ' instance(s)');
        lines.push('   ' + issue.message);
        if (issue.fix) {
          lines.push('   Fix: ' + issue.fix);
        }
        if (issue.examples && issue.examples.length > 0) {
          lines.push('   Target: `' + issue.examples[0].selector + '`');
        }
      });

      if (issueKeys.length > 5) {
        lines.push('');
        lines.push('_+ ' + (issueKeys.length - 5) + ' more issues_');
      }

      return lines.join('\n');
    }

    // Handle security audit
    if (auditType === 'security' && result.raw && result.raw.issuesByType) {
      var issues = result.raw.issuesByType;
      var issueKeys = Object.keys(issues);

      if (issueKeys.length === 0) {
        lines.push('No security issues found.');
        return lines.join('\n');
      }

      lines.push('');
      lines.push('**Security issues:**');

      issueKeys.slice(0, 5).forEach(function(key, idx) {
        var issueList = issues[key];
        var count = issueList.length;
        var first = issueList[0] || {};
        lines.push((idx + 1) + '. **' + key + '** - ' + count + ' instance(s)');
        if (first.message) lines.push('   ' + first.message);
        if (first.selector) lines.push('   Target: `' + first.selector + '`');
      });

      return lines.join('\n');
    }

    // Handle layout issues audit
    if (auditType === 'layoutIssues') {
      var overflows = result.overflows || [];
      var stacking = result.stackingContexts || [];
      var offscreen = result.offscreen || [];
      var totalIssues = overflows.length + stacking.length + offscreen.length;

      if (totalIssues === 0) {
        lines.push('No layout issues found.');
        return lines.join('\n');
      }

      lines.push('');

      if (overflows.length > 0) {
        lines.push('**Overflow Issues** (' + overflows.length + '):');
        overflows.slice(0, 3).forEach(function(item, idx) {
          lines.push((idx + 1) + '. `' + item.selector + '` - ' + item.type + ' overflow');
          lines.push('   Content: ' + item.scrollWidth + 'x' + item.scrollHeight + ', Container: ' + item.clientWidth + 'x' + item.clientHeight);
          lines.push('   Fix: Add overflow handling or resize container');
        });
        if (overflows.length > 3) {
          lines.push('   _+ ' + (overflows.length - 3) + ' more_');
        }
        lines.push('');
      }

      if (stacking.length > 0) {
        lines.push('**Stacking Contexts** (' + stacking.length + '):');
        stacking.slice(0, 3).forEach(function(item, idx) {
          var reasons = item.reason ? item.reason.join(', ') : 'unknown';
          lines.push((idx + 1) + '. `' + item.selector + '` - z-index: ' + item.zIndex);
          lines.push('   Reason: ' + reasons);
        });
        if (stacking.length > 3) {
          lines.push('   _+ ' + (stacking.length - 3) + ' more_');
        }
        lines.push('');
      }

      if (offscreen.length > 0) {
        lines.push('**Offscreen Elements** (' + offscreen.length + '):');
        offscreen.slice(0, 3).forEach(function(item, idx) {
          var dir = item.direction ? item.direction.join(', ') : 'unknown';
          lines.push((idx + 1) + '. `' + item.selector + '` - positioned ' + dir);
          lines.push('   Fix: Check positioning or remove hidden element');
        });
        if (offscreen.length > 3) {
          lines.push('   _+ ' + (offscreen.length - 3) + ' more_');
        }
      }

      return lines.join('\n');
    }

    // Handle other audits with fixable array
    if (result.fixable && result.fixable.length > 0) {
      lines.push('');
      lines.push('**Issues to fix:**');

      result.fixable.slice(0, 5).forEach(function(issue, idx) {
        lines.push((idx + 1) + '. **' + issue.type + '** [' + (issue.severity || 'info').toUpperCase() + ']');
        if (issue.message) lines.push('   ' + issue.message);
        if (issue.fix) lines.push('   Fix: ' + issue.fix);
        if (issue.selector) lines.push('   Target: `' + issue.selector + '`');
      });

      if (result.fixable.length > 5) {
        lines.push('');
        lines.push('_+ ' + (result.fixable.length - 5) + ' more issues_');
      }

      return lines.join('\n');
    }

    // Fallback: use summary if available
    if (result.summary) {
      lines.push(result.summary);
    } else {
      lines.push('Audit complete. Score: ' + (score || 'N/A'));
    }

    return lines.join('\n');
  }

  return {
    formatAuditSummary: formatAuditSummary,
    formatAuditForAgent: formatAuditForAgent
  };
});
