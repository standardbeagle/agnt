// Page quality audit and unified audit runner
window.__devtool_part('audit-quality', [
  'audit-quality/page-quality', 'audit-quality/all-audits'
], function(
  pageQuality, allAudits
) {
  'use strict';

  window.__devtool_audit_quality = {
    auditPageQuality: pageQuality.auditPageQuality,
    auditAll: allAudits.auditAll
  };

  // Re-export all audit functions under the original namespace for api.js compatibility
  window.__devtool_audit = {
    auditDOMComplexity: window.__devtool_audit_dom.auditDOMComplexity,
    auditCSS: window.__devtool_audit_css.auditCSS,
    auditSecurity: window.__devtool_audit_security.auditSecurity,
    auditPageQuality: pageQuality.auditPageQuality,
    auditPerformance: window.__devtool_audit_performance.auditPerformance,
    auditAll: allAudits.auditAll
  };
});

window.__devtool_part.start();
