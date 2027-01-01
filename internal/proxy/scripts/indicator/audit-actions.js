// The audits the panel offers, and running one by its id.
window.__devtool_part('indicator/audit-actions', [
  'indicator/attached-items', 'indicator/security-panel', 'indicator/audit-results', 'indicator/panel'
], function(
  attachedItems, securityPanel, auditResults, panel
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var securityRequest = I.securityRequest;
  var targetWindow = I.targetWindow;

  // Audit actions configuration
  var AUDIT_ACTIONS = [
    // Quality Audits
    {
      id: 'fullAudit',
      label: 'Full Page Audit',
      description: 'Comprehensive quality audit with grade (A-F)',
      async: true,
      fn: function() {
        // auditPageQuality is the SEO/meta audit alone (same function the
        // 'seo' action below calls) — it has no A-F grade. The comprehensive,
        // all-eight-audits grade this label promises is auditAll
        // (docs/mcp-tools.md "Scored audits"): DOM, CSS, performance,
        // security, SEO, accessibility, API efficiency, loading.
        var w = targetWindow();
        if (w.__devtool && w.__devtool.auditAll) {
          return w.__devtool.auditAll();
        }
        return Promise.resolve({ error: 'Full page audit not available' });
      }
    },
    {
      id: 'accessibility',
      label: 'Accessibility',
      description: 'Check for a11y issues (WCAG)',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_accessibility) {
          return w.__devtool_accessibility.auditAccessibility();
        }
        return { error: 'Accessibility module not loaded' };
      }
    },
    {
      id: 'security',
      label: 'Security',
      description: 'Mixed content, XSS risks, noopener',
      fn: function() {
        var w = targetWindow();
        // Wait (bounded) for the page's same-origin scripts, so the first
        // audit of a page scans its bundle instead of reporting it pending.
        if (w.__devtool_audit_security && typeof w.__devtool_audit_security.auditSecurityWhenReady === 'function') {
          return w.__devtool_audit_security.auditSecurityWhenReady(undefined, 10000);
        }
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditSecurity();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    {
      id: 'securityApi',
      label: 'Security: attack the dev API',
      description: 'Actively probe the endpoints agnt saw this app call',
      fn: function() {
        if (!securityRequest) return { error: 'Security probe client not loaded' };
        if (!window.__devtool_security_panel) return { error: 'Security panel not loaded' };
        securityPanel.openSecurityPanel();
        return { interactive: true };
      }
    },
    {
      id: 'seo',
      label: 'SEO / Meta',
      description: 'Meta tags, headings, structure',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditPageQuality();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    // Layout & Visual
    {
      id: 'layoutIssues',
      label: 'Layout Issues',
      description: 'Overflows, z-index, offscreen elements',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool && w.__devtool.diagnoseLayout) {
          return w.__devtool.diagnoseLayout();
        }
        return { error: 'Layout diagnostics not available' };
      }
    },
    {
      id: 'textFragility',
      label: 'Text Fragility',
      description: 'Truncation, overflow, font issues',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool && w.__devtool.checkTextFragility) {
          return w.__devtool.checkTextFragility();
        }
        return { error: 'Text fragility check not available' };
      }
    },
    {
      id: 'responsiveRisk',
      label: 'Responsive Risk',
      description: 'Elements that may break at different sizes',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool && w.__devtool.checkResponsiveRisk) {
          return w.__devtool.checkResponsiveRisk();
        }
        return { error: 'Responsive risk check not available' };
      }
    },
    // Debug Context
    {
      id: 'lastClick',
      label: 'Last Click Context',
      description: 'What the user just clicked + mouse trail',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_interactions) {
          return w.__devtool_interactions.getLastClickContext();
        }
        return { error: 'Interaction tracking not available' };
      }
    },
    {
      id: 'recentMutations',
      label: 'Recent DOM Changes',
      description: 'What changed in the DOM recently',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_mutations) {
          return {
            added: w.__devtool_mutations.getAdded(Date.now() - 30000),
            removed: w.__devtool_mutations.getRemoved(Date.now() - 30000),
            modified: w.__devtool_mutations.getModified(Date.now() - 30000)
          };
        }
        return { error: 'Mutation tracking not available' };
      }
    },
    // State Capture
    {
      id: 'captureState',
      label: 'Browser State',
      description: 'localStorage, sessionStorage, cookies',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_capture) {
          return w.__devtool_capture.captureState(['localStorage', 'sessionStorage', 'cookies']);
        }
        return { error: 'State capture not available' };
      }
    },
    {
      id: 'networkSummary',
      label: 'Network/Resources',
      description: 'Resource timing and loading data',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_capture) {
          return w.__devtool_capture.captureNetwork();
        }
        return { error: 'Network capture not available' };
      }
    },
    // Technical
    {
      id: 'domComplexity',
      label: 'DOM Complexity',
      description: 'Node count, depth, performance impact',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditDOMComplexity();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    {
      id: 'css',
      label: 'CSS Quality',
      description: 'Inline styles, !important usage',
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditCSS();
        }
        return { error: 'Audit module not loaded' };
      }
    },
    {
      id: 'performance',
      label: 'Performance',
      description: 'Resource timing, render-blocking, layout thrash',
      async: true,
      fn: function() {
        var w = targetWindow();
        if (w.__devtool_audit) {
          return w.__devtool_audit.auditPerformance();
        }
        return { error: 'Audit module not loaded' };
      }
    }
  ];
  // Exposed for the real-shell chromee2e, which drives the Security action the
  // way the Tools menu does and reads the attachment it adds to the panel.
  I.runAuditAction = runAuditAction;
  I.auditActions = AUDIT_ACTIONS;

  function runAuditAction(action) {
    function handleResult(result) {
      // An interactive action (e.g. the security baseline panel) owns its own
      // UI and lifecycle; it must not become a one-shot attachment.
      if (result && result.interactive) { panel.togglePanel(true); return; }
      // Format summary based on result
      var summary = auditResults.formatAuditSummary(action.id, result);

      // Add as attachment
      attachedItems.addAttachment('audit', {
        label: action.label,
        summary: summary,
        auditType: action.id,
        result: result
      });

      panel.togglePanel(true);
    }

    try {
      var result = action.fn();

      // Handle async functions (like fullAudit)
      if (result && typeof result.then === 'function') {
        result.then(handleResult).catch(function(e) {
          handleResult({ error: e.message || 'Async audit failed' });
        });
      } else {
        handleResult(result);
      }
    } catch (e) {
      console.error('Audit failed:', e);
      handleResult({ error: e.message || 'Audit failed' });
    }
  }

  return {
    AUDIT_ACTIONS: AUDIT_ACTIONS,
    runAuditAction: runAuditAction
  };
});
