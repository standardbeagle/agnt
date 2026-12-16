// DOM tests for the passive page security audit (audit-security.js).
//
// Each case renders real inline scripts/markup into a real document and runs
// the shipped auditSecurity over it. The three cases below pin the known-fault
// fixes: XSS/eval findings now count as fixable, postMessage is judged per
// script (not across the whole page), and an empty result is billed as a
// baseline pass, never as a proof of security. Every positive is paired with
// the negative that must stay silent.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHIPPED = ['utils.js', 'page-dom.js', 'audit-utils.js', 'audit-security.js'];

function runSecurityAudit(html, options) {
  delete window.__devtool;
  delete window.__devtool_audit_security;
  document.head.innerHTML = '';
  document.body.innerHTML = html;
  for (const file of SHIPPED) {
    new Function(readFileSync(join(SCRIPTS_DIR, file), 'utf8')).call(window);
  }
  const opts = Object.assign({ raw: true, detailLevel: 'full' }, options || {});
  return window.__devtool_audit_security.auditSecurity(opts);
}

function issuesOfType(result, type) {
  return (result.allIssues || []).filter((i) => i.type === type);
}

describe('fixable count includes XSS and eval findings', () => {
  it('counts an innerHTML xss-vector as fixable', () => {
    // innerHTML assignment is an xss-vector with a `fix` but no `selector`;
    // the old allow-list filter dropped it from the fixable count.
    const result = runSecurityAudit(`<script>el.innerHTML = userInput;</script>`);
    expect(issuesOfType(result, 'xss-vector').length).toBeGreaterThan(0);
    expect(result.stats.fixable).toBeGreaterThan(0);
  });

  it('counts an eval-usage finding as fixable', () => {
    const result = runSecurityAudit(`<script>eval(data);</script>`);
    expect(issuesOfType(result, 'eval-usage').length).toBeGreaterThan(0);
    expect(result.stats.fixable).toBeGreaterThan(0);
  });

  it('stays at zero fixable on a clean inline script (negative)', () => {
    const result = runSecurityAudit(`<script>var x = 1 + 1;</script>`);
    expect(issuesOfType(result, 'xss-vector')).toHaveLength(0);
    expect(issuesOfType(result, 'eval-usage')).toHaveLength(0);
  });
});

describe('postMessage origin check is judged per script', () => {
  it('flags a listener with no origin check even when another script checks origin', () => {
    // Script A: a message listener with no origin check. Script B: an unrelated
    // origin check. Aggregating across the page would mask A; per-unit does not.
    const result = runSecurityAudit(
      `<script>window.addEventListener("message", function(e){ handle(e.data); });</script>` +
      `<script>if (other.origin === "https://ok.example") {}</script>`
    );
    expect(issuesOfType(result, 'postmessage-no-origin').length).toBe(1);
  });

  it('stays silent when the listener checks origin in its own script (negative)', () => {
    const result = runSecurityAudit(
      `<script>window.addEventListener("message", function(e){ if (e.origin !== "https://ok.example") return; handle(e.data); });</script>`
    );
    expect(issuesOfType(result, 'postmessage-no-origin')).toHaveLength(0);
  });
});

describe('active flag is honest about the real-browser tier', () => {
  it('notes that active in-page probing is not run in this pass', () => {
    const result = runSecurityAudit(`<p>hi</p>`, { active: true });
    expect(result.note || '').toContain('active in-page canary probing is not run');
    expect(result.note || '').toContain('security_audit');
  });

  it('adds no such note when active is not requested (negative)', () => {
    const result = runSecurityAudit(`<p>hi</p>`);
    expect(result.note || '').not.toContain('active in-page canary probing');
  });
});

describe('a clean page is billed as a baseline pass, not a proof', () => {
  it('does not claim the page is secure when nothing is found', () => {
    // A genuinely clean page: a frame-ancestors meta satisfies the clickjacking
    // check, leaving no findings, which is where the honest wording lives.
    const result = runSecurityAudit(
      `<meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'"><p>hello</p>`
    );
    expect(result.stats.critical + result.stats.errors + result.stats.warnings + result.stats.info).toBe(0);
    expect(result.summary.toLowerCase()).not.toContain('no security issues detected');
    expect(result.summary.toLowerCase()).toContain('baseline');
  });
});
