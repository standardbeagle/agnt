// One planted hole and one near-miss twin for EVERY issue type the passive
// page audit (audit-security.js) emits. These 17 types are registered in
// secaudit.Checks with Engine "browser"; the Go guards in
// audit_security_registry_test.go require the registry to match the types the
// shipped file emits and require each to have a case here, because the Go
// hole/twin harness cannot exercise a page check.
//
// Each case gets a fresh JSDOM at its own URL (several checks depend on the
// page's protocol or query string), evaluates the shipped modules into it
// unchanged, and asserts on the issue type alone. A twin is the closest
// non-vulnerable page: it must stay silent for that type (other types may
// fire; they have their own cases).

import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHIPPED = ['utils.js', 'page-dom.js', 'audit-utils.js', 'audit-security.js'];
const SOURCES = SHIPPED.map((f) => readFileSync(join(SCRIPTS_DIR, f), 'utf8'));

function audit({ html, url = 'https://app.example/', setup }) {
  const dom = new JSDOM(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`, {
    url,
    runScripts: 'outside-only',
  });
  const w = dom.window;
  if (setup) setup(w);
  for (const src of SOURCES) w.eval(src);
  const result = w.__devtool_audit_security.auditSecurity({ raw: true, detailLevel: 'full' });
  dom.window.close();
  return result;
}

function types(result) {
  return new Set((result.allIssues || []).map((i) => i.type));
}

// Synthetic values only (agnt is public): nothing here is a real credential.
const CASES = {
  'exposed-secret': {
    hole: { html: `<script>var cfg = { api_key: "abcdefghijklmnop1234" };</script>` },
    twin: { html: `<script>var cfg = { api_key: "short" };</script>` },
  },
  'xss-vector': {
    hole: { html: `<script>el.innerHTML = userInput;</script>` },
    twin: { html: `<script>el.textContent = userInput;</script>` },
  },
  'eval-usage': {
    hole: { html: `<script>eval(data);</script>` },
    twin: { html: `<script>evaluate(data);</script>` },
  },
  'insecure-storage': {
    hole: { html: `<p>app</p>`, setup: (w) => w.localStorage.setItem('authToken', 'x') },
    twin: { html: `<p>app</p>`, setup: (w) => w.localStorage.setItem('theme', 'dark') },
  },
  'mixed-content': {
    hole: { html: `<img src="http://cdn.example/a.png">` },
    twin: { html: `<img src="https://cdn.example/a.png">` },
  },
  'insecure-form': {
    hole: { html: `<form action="http://forms.example/s"><input name="q"></form>` },
    twin: { html: `<form action="https://forms.example/s"><input name="q"></form>` },
  },
  'password-autocomplete': {
    hole: { html: `<input type="password">` },
    twin: { html: `<input type="password" autocomplete="current-password">` },
  },
  'http-login': {
    hole: { url: 'http://app.example/', html: `<form><input type="password" autocomplete="current-password"></form>` },
    twin: { url: 'https://app.example/', html: `<form><input type="password" autocomplete="current-password"></form>` },
  },
  'missing-csrf': {
    hole: { html: `<form method="post"><input name="email"></form>` },
    twin: { html: `<form method="post"><input type="hidden" name="csrf_token" value="x"><input name="email"></form>` },
  },
  'sensitive-params': {
    hole: { url: 'https://app.example/?token=abc', html: `<p>app</p>` },
    twin: { url: 'https://app.example/?tokens_page=2', html: `<p>app</p>` },
  },
  'clickjacking': {
    hole: { html: `<p>app</p>` },
    twin: { html: `<meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'"><p>app</p>` },
  },
  'redirect-pattern': {
    hole: { html: `<script>window.location = next;</script>` },
    twin: { html: `<script>var here = window.location.href;</script>` },
  },
  'postmessage-no-origin': {
    hole: { html: `<script>window.addEventListener("message", function(e){ handle(e.data); });</script>` },
    twin: { html: `<script>window.addEventListener("message", function(e){ if (e.origin !== "https://app.example") return; handle(e.data); });</script>` },
  },
  'third-party-scripts': {
    hole: { html: `<script src="https://cdn.other.example/lib.js"></script>` },
    twin: { html: `<script src="/lib.js"></script>` },
  },
  'inline-no-nonce': {
    hole: { html: `<script>var a = 1;</script>` },
    twin: { html: `<script nonce="r4nd0m">var a = 1;</script>` },
  },
  'missing-sri': {
    hole: { html: `<script src="https://cdn.other.example/lib.js"></script>` },
    twin: { html: `<script src="https://cdn.other.example/lib.js" integrity="sha384-AAAA" crossorigin="anonymous"></script>` },
  },
  'missing-noopener': {
    hole: { html: `<a href="https://other.example/" target="_blank">out</a>` },
    twin: { html: `<a href="https://other.example/" target="_blank" rel="noopener noreferrer">out</a>` },
  },
};

// The issue types the shipped file emits: every literal issue type sits right
// after its `id: generateId(...)` line. Same reading as the Go guard.
function shippedIssueTypes() {
  const src = readFileSync(join(SCRIPTS_DIR, 'audit-security.js'), 'utf8');
  const re = /generateId\([^)]*\),\s*type:\s*'([a-z-]+)'/g;
  return [...new Set([...src.matchAll(re)].map((m) => m[1]))].sort();
}

describe('every audit-security.js issue type has a case', () => {
  it('the case table covers exactly the shipped issue types', () => {
    expect(Object.keys(CASES).sort()).toEqual(shippedIssueTypes());
  });
});

describe.each(Object.entries(CASES))('%s', (type, c) => {
  it('is found on the planted hole', () => {
    expect([...types(audit(c.hole))]).toContain(type);
  });
  it('stays silent on the near-miss twin', () => {
    expect([...types(audit(c.twin))]).not.toContain(type);
  });
});
