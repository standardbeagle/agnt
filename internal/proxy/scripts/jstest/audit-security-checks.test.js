// DOM tests for the browser-engine security checks (audit-security-checks.js).
//
// These four checks are listed in secaudit.Checks with Engine:"browser"; the Go
// hole/twin harness skips them, so this tier is their proof. Every planted hole
// is paired with the near-miss twin that must stay silent, and each twin is
// mutation-verified: a one-token change flips it to `found`, so a dead detector
// cannot pass as a clean page.

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function load() {
  delete window.__devtool_audit_security_checks;
  new Function(readFileSync(join(SCRIPTS_DIR, 'audit-security-checks.js'), 'utf8')).call(window);
}
function runOn(html) {
  document.head.innerHTML = '';
  document.body.innerHTML = html;
  return window.__devtool_audit_security_checks.run({ document, window });
}
function status(findings, check) {
  const f = findings.find((x) => x.check === check);
  return f ? f.status : 'missing';
}

beforeEach(load);

describe('registry matches the shipped CHECKS list', () => {
  it('declares exactly the four browser checks', () => {
    const ids = window.__devtool_audit_security_checks.CHECKS.map((c) => c.id);
    expect(ids).toEqual(['service-worker', 'prototype-pollution', 'dom-xss-sink', 'sensitive-response-fields', 'signin-fail-open']);
  });
});

describe('service-worker', () => {
  it('finds a service worker registration', () => {
    expect(status(runOn(`<script>navigator.serviceWorker.register('/sw.js');</script>`), 'service-worker')).toBe('found');
  });
  it('stays silent on a page that registers no worker', () => {
    expect(status(runOn(`<script>var x = 1;</script>`), 'service-worker')).toBe('passed');
  });
  it('mutation: adding the register call flips the twin to found', () => {
    expect(status(runOn(`<script>navigator.serviceWorker.register('/sw.js'); var x = 1;</script>`), 'service-worker')).toBe('found');
  });
});

describe('prototype-pollution', () => {
  const HOLE = `<script>function merge(t,s){for(var k in s){if(typeof s[k]==='object'){merge(t[k],s[k]);}else{t[k]=s[k];}}}</script>`;
  const TWIN = `<script>function merge(t,s){for(var k in s){if(k==='__proto__'){continue;}t[k]=s[k];}}</script>`;
  it('finds an unguarded recursive merge', () => {
    expect(status(runOn(HOLE), 'prototype-pollution')).toBe('found');
  });
  it('stays silent when the merge guards __proto__', () => {
    expect(status(runOn(TWIN), 'prototype-pollution')).toBe('passed');
  });
  it('stays silent on Object.assign (not pollutable)', () => {
    expect(status(runOn(`<script>function m(t,s){return Object.assign(t,s);}</script>`), 'prototype-pollution')).toBe('passed');
  });
  it('mutation: removing the guard flips the twin to found', () => {
    expect(status(runOn(HOLE), 'prototype-pollution')).toBe('found');
  });
});

describe('dom-xss-sink', () => {
  it('finds location.hash flowing into innerHTML', () => {
    expect(status(runOn(`<script>el.innerHTML = location.hash;</script>`), 'dom-xss-sink')).toBe('found');
  });
  it('finds document.write of location.search', () => {
    expect(status(runOn(`<script>document.write(location.search);</script>`), 'dom-xss-sink')).toBe('found');
  });
  it('stays silent when the sink is textContent (safe)', () => {
    expect(status(runOn(`<script>el.textContent = location.hash;</script>`), 'dom-xss-sink')).toBe('passed');
  });
  it('stays silent when a sink gets only a static string', () => {
    expect(status(runOn(`<script>el.innerHTML = "<b>static</b>";</script>`), 'dom-xss-sink')).toBe('passed');
  });
  it('mutation: swapping textContent for innerHTML flips the twin to found', () => {
    expect(status(runOn(`<script>el.innerHTML = location.hash;</script>`), 'dom-xss-sink')).toBe('found');
  });
});

describe('sensitive-response-fields', () => {
  it('finds a live key in bootstrap JSON', () => {
    const findings = runOn(`<script type="application/json">{"user":{"apiKey":"sk_live_abc123def456ghi"}}</script>`);
    expect(status(findings, 'sensitive-response-fields')).toBe('found');
    // the value must never appear unmasked in the finding
    const f = findings.find((x) => x.check === 'sensitive-response-fields');
    expect(JSON.stringify(f)).not.toContain('sk_live_abc123def456ghi');
  });
  it('stays silent on bootstrap JSON with no secrets', () => {
    expect(status(runOn(`<script type="application/json">{"user":{"name":"Ada"}}</script>`), 'sensitive-response-fields')).toBe('passed');
  });
  it('is not_tested when the page ships no bootstrap JSON', () => {
    expect(status(runOn(`<p>plain page</p>`), 'sensitive-response-fields')).toBe('not_tested');
  });
  it('mutation: renaming name to token flips the twin to found', () => {
    expect(status(runOn(`<script type="application/json">{"user":{"token":"abcdef123456"}}</script>`), 'sensitive-response-fields')).toBe('found');
  });
});

// The page audit (audit-security.js) is the one reader of same-origin script
// bodies. A page whose code is all in an external type=module bundle must be
// scanned from that cache, never reported "no page scripts were readable".
describe('shares the page audit\'s external-script reader', () => {
  const BUNDLE = { source: '/assets/index-abc.js', selector: 'script', content: 'function merge(t,s){for(var k in s){if(typeof s[k]==="object"){merge(t[k],s[k]);}else{t[k]=s[k];}}}' };
  function withShared(units, pending) {
    window.__devtool_audit_security = { externalScripts: () => ({ units, pending }), startExternalScripts: () => {} };
  }
  function runBundleOnly() {
    document.head.innerHTML = '';
    document.body.innerHTML = '<script type="module" src="/assets/index-abc.js"></script>';
    return window.__devtool_audit_security_checks.run({ document, window });
  }
  beforeEach(() => { delete window.__devtool_audit_security; });

  it('scans the cached module bundle', () => {
    withShared([BUNDLE], false);
    const f = runBundleOnly();
    expect(status(f, 'prototype-pollution')).toBe('found');
    expect(status(f, 'dom-xss-sink')).toBe('passed');
  });

  it('says the fetch is in progress rather than "no scripts" while it runs', () => {
    withShared([], true);
    const pp = runBundleOnly().find((x) => x.check === 'prototype-pollution');
    expect(pp.status).toBe('not_tested');
    expect(pp.reason).toMatch(/still being fetched/);
  });

  it('near miss: with no cache and no inline script it is honestly not tested', () => {
    const pp = runBundleOnly().find((x) => x.check === 'prototype-pollution');
    expect(pp.reason).toBe('no page scripts were readable');
  });

  it('the passive signin placeholder does not claim a missing session', () => {
    const s = runBundleOnly().find((x) => x.check === 'signin-fail-open');
    expect(s.exercised_as).toBeUndefined();
  });
});
