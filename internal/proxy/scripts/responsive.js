// Responsive audit module for DevTool
// Runs layout, overflow, and accessibility audits across multiple viewport sizes
window.__devtool_part('responsive', [
  'responsive/layout-findings', 'responsive/audit-run', 'responsive/highlight',
  'responsive/constraints', 'responsive/cause-clusters', 'responsive/breakpoints'
], function(
  layoutFindings, auditRun, highlight, constraints, causeClusters, breakpoints
) {
  'use strict';

  // Export module
  window.__devtool_responsive = {
    audit: auditRun.audit,
    detectLayoutIssues: layoutFindings.detectLayoutIssues,
    detectOverflowIssues: layoutFindings.detectOverflowIssues,
    detectViewportA11yIssues: layoutFindings.detectViewportA11yIssues,
    filterViewportRelevant: layoutFindings.filterViewportRelevant,
    runResponsiveA11yCheck: layoutFindings.runResponsiveA11yCheck,
    clusterCauses: causeClusters.clusterCauses,
    measurePage: causeClusters.measurePage,
    relaxedPageWidth: function(win, causes) {
      return causeClusters.withRelaxSheet(win, function(relaxOnly) { return relaxOnly(causes || []); });
    },
    parseBreakpoints: breakpoints.parseBreakpoints,
    parseTracks: constraints.parseTracks,
    DEFAULT_VIEWPORTS: auditRun.DEFAULT_VIEWPORTS
  };

  // Register highlight under window.__devtool.audit namespace
  if (!window.__devtool) {
    window.__devtool = {};
  }
  if (!window.__devtool.audit) {
    window.__devtool.audit = {};
  }
  window.__devtool.audit.highlight = highlight.highlight;
});

window.__devtool_part.start();
