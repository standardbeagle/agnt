// DOM tests for the security baseline panel (audit-security-panel.js).
//
// The panel is driven entirely through an injected transport (dryRun/run/cancel)
// and renders into a real jsdom node, so these tests pin the three states the
// brief requires: a dry-run PREVIEW (target, skip list, opt-ins unticked,
// disclaimer), a RUN with live progress and a working Cancel, and a combined
// REPORT. Honest billing must be visible in both the preview and the report.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function load() {
  delete window.__devtool_security_panel;
  new Function(readFileSync(join(SCRIPTS_DIR, 'audit-security-panel.js'), 'utf8')).call(window);
}
beforeEach(() => {
  load();
  document.body.innerHTML = '<div id="root"></div>';
});
function root() { return document.getElementById('root'); }
function text() { return root().textContent; }

// The dry-run plan, in the Go fork's confirmed shape (commit 5604d690).
const DRY = {
  target: 'http://127.0.0.1:5173',
  probe: [{ method: 'GET', path: '/api/orders', changes_data: false }],
  skipped: [
    { method: 'POST', path: '/logout', reason: 'logout' },
    { method: 'POST', path: '/pay', reason: 'payment' },
    { method: 'POST', path: '/email/send', reason: 'email/SMS' },
  ],
  consent: { state_changing: true, delete: true }, // server may echo true; panel must still render unticked
};

describe('dry-run preview', () => {
  it('shows the target, probe count, skip list and disclaimer, with opt-ins unticked', () => {
    window.__devtool_security_panel.open({ root: root(), api: { dryRun: (cb) => cb(DRY, null) } });
    expect(text()).toContain('127.0.0.1:5173');
    expect(text()).toContain('1 endpoint will be probed');
    expect(text()).toContain('POST /logout — logout');
    expect(text()).toContain('not a penetration test'); // the disclaimer
    const boxes = root().querySelectorAll('input[type=checkbox]');
    expect(boxes.length).toBe(2);
    expect([...boxes].every((b) => b.checked === false)).toBe(true);
  });
});

describe('run with progress and cancel', () => {
  it('runs with the consent the user ticked, renders progress, and cancels', () => {
    const run = vi.fn();
    const cancel = vi.fn();
    const ctl = window.__devtool_security_panel.open({
      root: root(),
      api: { dryRun: (cb) => cb(DRY, null), run, cancel },
    });
    // tick DELETE only
    const del = root().querySelector('input[data-consent="delete"]');
    del.checked = true;
    del.dispatchEvent(new window.Event('change'));
    // click Run baseline
    [...root().querySelectorAll('button')].find((b) => /Run baseline/.test(b.textContent)).click();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toEqual({ state_changing: false, delete: true, in_page: false });
    expect(ctl._state()).toBe('running');

    // push a progress frame
    ctl._onProgress({ phase: 'endpoints', endpoints_total: 10, endpoints_done: 4, requests: 12, findings: 1, elapsed: 3 });
    expect(text()).toContain('4/10 endpoints');
    expect(text()).toContain('1 findings');
    const filled = [...root().querySelectorAll('div')].some((d) => d.style.width === '40%');
    expect(filled).toBe(true);

    // cancel
    [...root().querySelectorAll('button')].find((b) => /Cancel/.test(b.textContent)).click();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(text()).toContain('cancelling');
  });
});

describe('combined report', () => {
  it('lists found issues from page and API with the disclaimer', () => {
    const report = {
      findings: [
        { check: 'dom-xss-sink', side: 'page', status: 'found', severity: 'high', what: 'hash into innerHTML', fix: 'use textContent' },
        { check: 'cors', side: 'api', status: 'found', severity: 'medium', what: 'any origin allowed', exercised_as: 'direct_no_session' },
        { check: 'missing-auth', side: 'api', status: 'found', severity: 'high', what: 'account data without a session', exercised_as: 'page_session' },
      ],
      checks: [
        { check: 'jwt', status: 'none', exercised_as: 'none' },
        { check: 'rate-limiting', status: 'passed' },
      ],
      recommended: [{ id: 'm1' }],
    };
    window.__devtool_security_panel.open({
      root: root(),
      api: { dryRun: (cb) => cb(DRY, null), run: (c, onP, onDone) => onDone(report, null) },
    });
    [...root().querySelectorAll('button')].find((b) => /Run baseline/.test(b.textContent)).click();
    expect(text()).toContain('3 issues found');
    expect(text()).toContain('hash into innerHTML');
    expect(text()).toContain('any origin allowed');
    expect(text()).toContain('unauthenticated'); // cors provenance tag
    expect(text()).toContain('signed-in'); // missing-auth provenance tag
    expect(text()).toContain('could not run without a signed-in session'); // jwt (exercised_as none)
    expect(text()).toContain('jwt');
    expect(text()).toContain('Recommended mutation tests');
    expect(text()).toContain('not a penetration test'); // disclaimer in the report too
  });

  it('shows a cancelled report honestly', () => {
    const report = { stopped: 'cancelled', findings: [] };
    window.__devtool_security_panel.open({
      root: root(),
      api: { dryRun: (cb) => cb(DRY, null), run: (c, onP, onDone) => onDone(report, null) },
    });
    [...root().querySelectorAll('button')].find((b) => /Run baseline/.test(b.textContent)).click();
    expect(text()).toContain('cancelled');
    expect(text()).toContain('a baseline pass');
  });
});

describe('already-running error', () => {
  it('explains a refused second start instead of spinning', () => {
    window.__devtool_security_panel.open({
      root: root(),
      api: { dryRun: (cb) => cb(null, 'already running') },
    });
    expect(text()).toContain('already in progress');
  });
});

describe('active in-page checks opt-in', () => {
  it('shows the in-page opt-in only when runActive is wired, and merges its findings', async () => {
    const apiReport = { findings: [{ check: 'service-worker', status: 'found', severity: 'low', what: 'sw' }], checks: [], recommended: [] };
    const activeFindings = [
      { check: 'signin-fail-open', status: 'found', severity: 'high', confidence: 'medium', where: '/api/session', what: 'fails open' },
      { check: 'dom-xss-sink', status: 'passed', confidence: 'medium', what: 'no sink reached' },
    ];
    let ranActive = false;
    window.__devtool_security_panel.open({
      root: root(),
      api: {
        dryRun: (cb) => cb(DRY, null),
        run: (c, onP, onDone) => onDone(apiReport, null),
        runActive: (cb) => { ranActive = true; cb(activeFindings); },
      },
    });
    // the third opt-in appears now that runActive is wired
    const boxes = root().querySelectorAll('input[type=checkbox]');
    expect(boxes.length).toBe(3);
    const inPage = [...boxes].find((b) => b.getAttribute('data-consent') === 'in_page');
    expect(inPage).toBeTruthy();
    inPage.checked = true;
    inPage.dispatchEvent(new window.Event('change'));
    [...root().querySelectorAll('button')].find((b) => /Run baseline/.test(b.textContent)).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(ranActive).toBe(true);
    // the found in-page finding is merged into the report; the passed one is not a finding
    expect(text()).toContain('fails open');
    expect(text()).toContain('/api/session');
  });

  it('does not run active checks when the in-page opt-in is left off', async () => {
    const apiReport = { findings: [], checks: [], recommended: [] };
    let ranActive = false;
    window.__devtool_security_panel.open({
      root: root(),
      api: {
        dryRun: (cb) => cb(DRY, null),
        run: (c, onP, onDone) => onDone(apiReport, null),
        runActive: (cb) => { ranActive = true; cb([]); },
      },
    });
    [...root().querySelectorAll('button')].find((b) => /Run baseline/.test(b.textContent)).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(ranActive).toBe(false);
  });
});
