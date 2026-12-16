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

// ---------------------------------------------------------------------------
// The page's own code usually lives in a same-origin bundle. These cases load
// the audit with a stubbed fetch serving that bundle.
// ---------------------------------------------------------------------------
function loadWithBundle(bundle, extraScripts = []) {
  delete window.__devtool;
  delete window.__devtool_audit_security;
  delete window.__devtool_audit_security_checks;
  document.head.innerHTML = '';
  document.body.innerHTML = '<div id="app"></div><script type="module" src="/assets/index-abc.js"></script>';
  window.fetch = () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(bundle) });
  for (const file of SHIPPED.concat(extraScripts)) {
    new Function(readFileSync(join(SCRIPTS_DIR, file), 'utf8')).call(window);
  }
  return window.__devtool_audit_security;
}
const FULL = { raw: true, detailLevel: 'full' };

// A minified React DOM excerpt: its own innerHTML writes apply markup the app
// passed through dangerouslySetInnerHTML, or are constant.
const REACT_DOM = 'case"dangerouslySetInnerHTML":if(null!=a){if("object"!=typeof a||!("__html"in a))throw Error(o(61));if(null!=(a=a.__html)){if(null!=r.children)throw Error(o(60));e.innerHTML=a}}break;' +
  'case"script":(e=t.createElement("div")).innerHTML="<script><\\/script>",e=e.removeChild(e.firstChild);break;';

describe('the first audit of a page scans its bundle', () => {
  it('auditSecurityWhenReady waits for the bundle and is not provisional', async () => {
    const A = loadWithBundle('function render(){document.getElementById("app").innerHTML=location.hash}');
    const r = await A.auditSecurityWhenReady(FULL, 2000);
    expect(r.provisional).toBeUndefined();
    expect(issuesOfType(r, 'xss-vector').length).toBe(1);
  });

  it('a call made while the fetch runs says provisional, not just a re-run hint', () => {
    const A = loadWithBundle('var x=1');
    const r = A.auditSecurity(FULL);
    expect(r.provisional).toBe(true);
    expect(r.note).toMatch(/^provisional/);
  });
});

describe('xss-vector is not raised for framework internals', () => {
  it('does not count React DOM\'s own innerHTML writes, and says so', async () => {
    const r = await loadWithBundle(REACT_DOM).auditSecurityWhenReady(FULL, 2000);
    expect(issuesOfType(r, 'xss-vector')).toEqual([]);
    expect(r.note).toMatch(/innerHTML assignments not counted: .*framework internals/);
  });

  it('near miss: the app\'s own innerHTML in the same bundle is still found, with a location', async () => {
    // In a real bundle the app's modules sit far from React DOM's internals.
    const app = '\n' + 'var filler=1;'.repeat(200) + '\nfunction show(el){el.innerHTML=location.hash}';
    const r = await loadWithBundle(REACT_DOM + app).auditSecurityWhenReady(FULL, 2000);
    const xs = issuesOfType(r, 'xss-vector');
    expect(xs.length).toBe(1);
    expect(xs[0].count).toBe(1);
    expect(xs[0].sources[0].source).toContain('/assets/index-abc.js');
    expect(xs[0].sources[0].locations[0]).toMatch(/^3:\d+$/);
  });

  it('flags the app\'s own dangerouslySetInnerHTML, where the React risk really is', async () => {
    const r = await loadWithBundle(REACT_DOM + 'jsx("div",{dangerouslySetInnerHTML:{__html:props.bio}})').auditSecurityWhenReady(FULL, 2000);
    const xs = issuesOfType(r, 'xss-vector');
    expect(xs.map((i) => i.vector)).toEqual(['dangerouslySetInnerHTML']);
  });

  it('does not read a comparison as an assignment', async () => {
    const r = await loadWithBundle('if(el.innerHTML===""){x()}').auditSecurityWhenReady(FULL, 2000);
    expect(issuesOfType(r, 'xss-vector')).toEqual([]);
  });

  it('scans a bundle past the old 500KB cut', async () => {
    const big = 'var pad="' + 'a'.repeat(600 * 1024) + '";function f(el){el.innerHTML=location.search}';
    const r = await loadWithBundle(big).auditSecurityWhenReady(FULL, 2000);
    expect(issuesOfType(r, 'xss-vector').length).toBe(1);
    expect(r.note || '').not.toMatch(/truncated/);
  });
});

describe('one reader of the page\'s scripts', () => {
  it('the registry checks see the bundle the page audit fetched', async () => {
    const merge = 'function merge(t,s){for(var k in s){if(typeof s[k]==="object"){merge(t[k],s[k]);}else{t[k]=s[k];}}}';
    const r = await loadWithBundle(merge, ['audit-security-checks.js']).auditSecurityWhenReady(FULL, 2000);
    const byCheck = Object.fromEntries(r.registryChecks.map((c) => [c.check, c]));
    expect(byCheck['prototype-pollution'].status).toBe('found');
    expect(byCheck['dom-xss-sink'].status).toBe('passed');
    expect(byCheck['dom-xss-sink'].reason).toBe('');
  });
});
