// DOM tests for the opt-in active sink harness (audit-security-active.js).
//
// The one guarantee that matters here is RESTORATION: the harness wraps global
// sinks (innerHTML setter, document.write, eval, Function, setTimeout(string)),
// and every hook it installs must be put back to the exact original — after a
// normal run and after the driver throws — so a security run never leaves the
// app's own page instrumented. These tests pin that by reference identity and
// by behaviour, and they confirm an inert marker reaching a sink is recorded.

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function load() {
  delete window.__devtool_audit_security_active;
  new Function(readFileSync(join(SCRIPTS_DIR, 'audit-security-active.js'), 'utf8')).call(window);
}
beforeEach(load);

describe('instrumentSinks records a marker reaching a sink', () => {
  it('records an innerHTML write that contains the token', () => {
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    try {
      const el = document.createElement('div');
      el.innerHTML = '<b>AGNTxss_marker</b>';
      expect(h.hits.map((x) => x.sink)).toContain('innerHTML');
    } finally { h.restore(); }
  });
  it('records document.write of the token', () => {
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    try {
      document.write('AGNTxss_marker');
      expect(h.hits.map((x) => x.sink)).toContain('document.write');
    } finally { h.restore(); }
  });
  it('does not record a write that lacks the token', () => {
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    try {
      const el = document.createElement('div');
      el.innerHTML = '<b>unrelated</b>';
      expect(h.hits.length).toBe(0);
    } finally { h.restore(); }
  });
});

describe('restoration is exact and idempotent', () => {
  it('restores document.write, eval and Function to the exact original references', () => {
    const origWrite = document.write;
    const origEval = window.eval;
    const origFunction = window.Function;
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    expect(document.write).not.toBe(origWrite); // wrapped while active
    expect(window.Function).not.toBe(origFunction);
    h.restore();
    expect(document.write).toBe(origWrite);
    expect(window.eval).toBe(origEval);
    expect(window.Function).toBe(origFunction);
  });
  it('restores the innerHTML setter so the wrapper no longer records', () => {
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    h.restore();
    const el = document.createElement('div');
    el.innerHTML = '<b>AGNTxss_marker</b>'; // after restore
    expect(h.hits.length).toBe(0);
  });
  it('is idempotent: calling restore twice does not throw', () => {
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    h.restore();
    expect(() => h.restore()).not.toThrow();
  });
  it('restore in a finally puts sinks back even when the caller throws', () => {
    const origWrite = document.write;
    const origFunction = window.Function;
    const h = window.__devtool_audit_security_active.instrumentSinks('AGNTxss_marker', window);
    expect(() => {
      try { throw new Error('caller blew up mid-run'); } finally { h.restore(); }
    }).toThrow('caller blew up mid-run');
    expect(document.write).toBe(origWrite);
    expect(window.Function).toBe(origFunction);
  });
});

describe('runActive drives sources, records a real flow, and always restores', () => {
  it('records an innerHTML hit when an input handler copies its value to innerHTML, then restores', async () => {
    document.body.innerHTML = '<input id="q" type="text"><div id="out"></div>';
    const out = document.getElementById('out');
    document.getElementById('q').addEventListener('input', (e) => { out.innerHTML = e.target.value; });
    const origWrite = document.write;
    const res = await window.__devtool_audit_security_active.runActive({ window, settleMs: 5 });
    expect(res.hits.map((x) => x.sink)).toContain('innerHTML');
    expect(res.findings[0].status).toBe('found');
    expect(document.write).toBe(origWrite); // restored after the run
  });
  it('stays quiet and restores when no input reaches a sink', async () => {
    document.body.innerHTML = '<input id="q" type="text"><div id="out"></div>';
    const out = document.getElementById('out');
    // Safe handler: textContent is not a sink, so the marker never "reaches".
    document.getElementById('q').addEventListener('input', (e) => { out.textContent = e.target.value; });
    const origWrite = document.write;
    const origFunction = window.Function;
    const res = await window.__devtool_audit_security_active.runActive({ window, settleMs: 5 });
    expect(res.hits.length).toBe(0);
    expect(res.findings[0].status).toBe('passed');
    expect(document.write).toBe(origWrite);
    expect(window.Function).toBe(origFunction);
  });
});
