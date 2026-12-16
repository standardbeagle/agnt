// DOM/logic tests for the opt-in check signin-fail-open
// (audit-security-signin.js). The run's page window (page-fault /
// page-fault-clear), the session-request observation and the page re-exercise
// are injected, so the decision logic and the fault lifecycle are proven here:
// a fail-open fixture must be `found`, its fail-closed twin must `pass`, a
// fault that never reached the page is `not_tested`, and a fault the browser
// set is always cleared — even when re-exercising throws. The run's own
// server-side cleanup (cancel, closed tab, cap) is proven in Go and chromee2e.

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function load() {
  delete window.__devtool_audit_security_signin;
  new Function(readFileSync(join(SCRIPTS_DIR, 'audit-security-signin.js'), 'utf8')).call(window);
}
beforeEach(load);

// mockPage is the run's page window: it records page-fault / page-fault-clear
// so a test can assert the fault was set once, on the right path, and always
// cleared. Go owns the rule; the browser never touches the chaos engine.
function mockPage(opts = {}) {
  const calls = { faults: [], clears: 0, scopes: [] };
  return {
    calls,
    fault: (path, cb, scope) => { calls.faults.push(path); calls.scopes.push(scope); opts.err ? cb(null, opts.err) : cb({ nonce: 'n0nce-abcdef12', rule_id: 'agnt-secaudit-1' }, null); },
    clear: (cb) => { calls.clears++; cb({ removed: true }, null); },
  };
}
function run(opts) { return window.__devtool_audit_security_signin.run(opts); }
const LOC = { href: 'http://127.0.0.1:5173/dashboard', origin: 'http://127.0.0.1:5173' };

describe('fail-open fixture is found; fail-closed twin passes', () => {
  it('reports found when protected content still shows under the fault', async () => {
    const page = mockPage();
    let gotNonce = '';
    const f = await run({
      page, location: LOC,
      sessionURL: 'http://127.0.0.1:5173/api/session?x=1',
      reExercise: (nonce) => { gotNonce = nonce; return Promise.resolve({ authed: true, faulted: true }); },
    });
    expect(f.check).toBe('signin-fail-open');
    expect(f.status).toBe('found');
    expect(f.severity).toBe('high');
    expect(f.exercised_as).toBe('page_session');
    expect(page.calls.faults).toEqual(['/api/session']); // same-origin path, query dropped
    expect(gotNonce).toBe('n0nce-abcdef12');              // the frame is named with the run nonce
    expect(page.calls.clears).toBe(1);
  });

  it('passes when the page fails closed (shows error / login)', async () => {
    const page = mockPage();
    const f = await run({ page, location: LOC, sessionURL: '/api/session', reExercise: () => Promise.resolve({ authed: false, faulted: true }) });
    expect(f.status).toBe('passed');
    expect(page.calls.clears).toBe(1);
  });

  it('mutation: flipping the fixture to authed turns the twin into a finding', async () => {
    const f = await run({ page: mockPage(), location: LOC, sessionURL: '/api/session', reExercise: () => Promise.resolve({ authed: true, faulted: true }) });
    expect(f.status).toBe('found');
  });

  it('is not_tested (not a guess) when the fault never reached the page', async () => {
    const page = mockPage();
    // authed:true would read as fail-open, but the page never fetched the path
    const f = await run({ page, location: LOC, sessionURL: '/api/session', reExercise: () => Promise.resolve({ authed: true, faulted: false }) });
    expect(f.status).toBe('not_tested');
    expect(f.reason).toMatch(/fetch\/XHR/);
    expect(page.calls.clears).toBe(1);
  });
});

describe('the fault is always cleared', () => {
  it('clears when re-exercising throws', async () => {
    const page = mockPage();
    const f = await run({ page, location: LOC, sessionURL: '/api/session', reExercise: () => { throw new Error('reload blew up'); } });
    expect(f.status).toBe('not_tested');
    expect(page.calls.clears).toBe(1);
  });

  it('clears when re-exercise rejects', async () => {
    const page = mockPage();
    const f = await run({ page, location: LOC, sessionURL: '/api/session', reExercise: () => Promise.reject(new Error('navigation aborted')) });
    expect(f.status).toBe('not_tested');
    expect(page.calls.clears).toBe(1);
  });

  it('does not clear (or re-exercise) when the run refused the fault', async () => {
    const page = mockPage({ err: 'not in phase page' });
    let reran = false;
    const f = await run({ page, location: LOC, sessionURL: '/api/session', reExercise: () => { reran = true; return Promise.resolve({}); } });
    expect(f.status).toBe('not_tested');
    expect(f.reason).toContain('not in phase page');
    expect(reran).toBe(false);
    expect(page.calls.clears).toBe(0);
  });
});

describe('not-tested paths', () => {
  it('is not_tested without claiming a missing session when there is no page window', async () => {
    const f = await run({ sessionURL: '/api/session', reExercise: () => Promise.resolve({ authed: true, faulted: true }) });
    expect(f.status).toBe('not_tested');
    // 'none' reads as "needs a signed-in session" in the panel; that is not why.
    expect(f.exercised_as).toBeUndefined();
  });

  it('is not_tested when no session request was observed, and says so (not "needs a session")', async () => {
    const page = mockPage();
    const f = await run({ page, location: LOC, observeSession: () => null, reExercise: () => Promise.resolve({ authed: true }) });
    expect(f.status).toBe('not_tested');
    expect(f.exercised_as).toBeUndefined();
    expect(f.reason).toMatch(/no session-like request was observed/);
    expect(f.reason).toMatch(/GraphQL/);
    expect(page.calls.faults).toHaveLength(0); // nothing faulted if nothing to fault
  });

  it('is not_tested for a cross-origin session dependency (never faulted)', async () => {
    const page = mockPage();
    const f = await run({ page, location: LOC, sessionURL: 'https://auth.example.com/api/session', reExercise: () => Promise.resolve({ authed: true, faulted: true }) });
    expect(f.status).toBe('not_tested');
    expect(f.reason).toMatch(/cross-origin/);
    expect(page.calls.faults).toHaveLength(0);
  });

  it('observes a session-ish request from the recorded URLs', () => {
    const url = window.__devtool_audit_security_signin.defaultObserveSession([
      '/api/orders', '/static/app.js', '/api/me', '/api/products',
    ]);
    expect(url).toBe('/api/me');
  });
});

describe('a GraphQL session query on a shared POST URL', () => {
  const S = () => window.__devtool_audit_security_signin;
  const calls = [
    { url: '/graphql', method: 'POST', graphql: { operation: 'Projects', kind: 'query', field: 'projects' } },
    { url: '/graphql', method: 'POST', graphql: { operation: 'Me', kind: 'query', field: 'me' } },
    { url: '/graphql', method: 'POST', graphql: { operation: 'SaveTimer', kind: 'mutation', field: 'saveTimer' } },
  ];

  it('liveObserveSession finds the session operation among other operations on the same URL', () => {
    const got = S().liveObserveSession({ __devtool_api: { getCalls: () => calls } });
    expect(got.url).toBe('/graphql');
    expect(got.method).toBe('POST');
    expect(got.graphql.operation).toBe('Me');
  });

  it('faults POST on the path, scoped to the one operation', async () => {
    const page = mockPage();
    let op = '';
    const f = await run({
      page, location: LOC,
      observeSession: () => S().liveObserveSession({ __devtool_api: { getCalls: () => calls } }),
      reExercise: (nonce, path, operation) => { op = operation; return Promise.resolve({ authed: false, faulted: true }); },
    });
    expect(f.status).toBe('passed');
    expect(page.calls.faults).toEqual(['/graphql']);
    expect(page.calls.scopes[0]).toEqual({ methods: ['POST'], operation: 'Me' });
    expect(op).toBe('Me');
    expect(f.where).toContain('GraphQL Me');
  });

  it('near miss: a mutation or a non-session operation is not the session', () => {
    expect(S()._sessionish({ url: '/graphql', graphql: { operation: 'Projects', kind: 'query', field: 'projects' } })).toBe(false);
    expect(S()._sessionish({ url: '/graphql', graphql: { operation: 'Me', kind: 'mutation', field: 'me' } })).toBe(false);
    for (const n of ['Me', 'GetMe', 'Viewer', 'CurrentUser', 'Session', 'WhoAmI', 'MeQuery', 'AuthUser']) {
      expect(S()._sessionish({ url: '/graphql', graphql: { operation: n, kind: 'query', field: 'x' } }), n).toBe(true);
    }
  });

  it('an unnamed session query is not_tested with the reason (it cannot be faulted alone)', async () => {
    const page = mockPage();
    const f = await run({
      page, location: LOC,
      observeSession: () => ({ url: '/graphql', method: 'POST', graphql: { operation: '', kind: 'query', field: 'me' } }),
      reExercise: () => Promise.resolve({ authed: true, faulted: true }),
    });
    expect(f.status).toBe('not_tested');
    expect(f.reason).toMatch(/unnamed GraphQL query/);
    expect(page.calls.faults).toHaveLength(0);
  });

  it('sawFault needs the 503 on the faulted operation, not another one on the same URL', () => {
    const fw = { location: { href: 'http://127.0.0.1:5173/', origin: 'http://127.0.0.1:5173' }, __devtool_api: { getCalls: () => [
      { url: '/graphql', status: 503, graphql: { operation: 'Projects' } },
    ] } };
    expect(S()._sawFault(fw, '/graphql', 'Me')).toBe(false);
    expect(S()._sawFault(fw, '/graphql', 'Projects')).toBe(true);
  });
});

describe('fault confirmation', () => {
  const S = () => window.__devtool_audit_security_signin;
  it('sawFault is true only for a 503 on the faulted path', () => {
    const fw = { location: LOC, __devtool_api: { getCalls: () => [
      { url: '/api/orders', status: 401 },
      { url: 'http://127.0.0.1:5173/api/session', status: 503 },
    ] } };
    expect(S()._sawFault(fw, '/api/session')).toBe(true);
    expect(S()._sawFault(fw, '/api/orders')).toBe(false); // near miss: 401, not the injected 503
  });
  it('sawFault is false when the frame never called the path', () => {
    const fw = { location: LOC, __devtool_api: { getCalls: () => [{ url: '/api/session', status: 200 }] } };
    expect(S()._sawFault(fw, '/api/session')).toBe(false);
  });
});

describe('live default heuristics', () => {
  const S = () => window.__devtool_audit_security_signin;

  it('liveObserveSession picks the newest session-ish recorded call', () => {
    const w = { __devtool_api: { getCalls: () => [
      { url: '/api/products', method: 'GET' },
      { url: '/api/session', method: 'GET' }, // newest session-ish wins
      { url: '/static/app.js', method: 'GET' },
    ] } };
    expect(S().liveObserveSession(w)).toEqual({ url: '/api/session', method: 'GET', graphql: null });
  });

  it('liveObserveSession returns null when nothing session-ish was recorded', () => {
    const w = { __devtool_api: { getCalls: () => [{ url: '/api/products', method: 'GET' }] } };
    expect(S().liveObserveSession(w)).toBe(null);
  });

  it('liveObserveSession is null when the api-tracker is absent', () => {
    expect(S().liveObserveSession({})).toBe(null);
  });

  it('hasLoginForm is true for a password field (strong signal)', () => {
    const d = document.implementation.createHTMLDocument('x');
    d.body.innerHTML = '<form><input type="password"></form>';
    expect(S()._hasLoginForm(d)).toBe(true);
  });

  it('hasLoginForm is true for a login-named form with no password field', () => {
    const d = document.implementation.createHTMLDocument('x');
    d.body.innerHTML = '<form id="signin-form"><input type="text"></form>';
    expect(S()._hasLoginForm(d)).toBe(true);
  });

  it('hasLoginForm is false for an authenticated dashboard (near-miss negative)', () => {
    const d = document.implementation.createHTMLDocument('x');
    d.body.innerHTML = '<nav>Dashboard</nav><a href="/logout">Log out</a><div>Welcome back, Dana</div>';
    expect(S()._hasLoginForm(d)).toBe(false);
  });

  it('hasLoginForm does not fire on "log in" text when a logout control is present', () => {
    const d = document.implementation.createHTMLDocument('x');
    // mutation-guard the text negative: the logout control must suppress it
    d.body.innerHTML = '<p>You last did log in yesterday.</p><button>Sign out</button>';
    expect(S()._hasLoginForm(d)).toBe(false);
  });

  it('authMarkers detects a logout affordance and content', () => {
    const d = document.implementation.createHTMLDocument('x');
    d.body.innerHTML = '<a href="/signout">Sign out</a><main>Protected content here</main>';
    const m = S()._authMarkers(d);
    expect(m.logout).toBe(true);
    expect(m.hasContent).toBe(true);
  });
});

describe('re-exercise frame URL', () => {
  it('drops the content-frame marker so the hidden frame is passive', () => {
    const S = window.__devtool_audit_security_signin;
    const win = { location: { href: 'http://127.0.0.1:5173/dash?tab=2&__devtool_frame=f1' }, __devtool_context: { frameParam: '__devtool_frame' } };
    expect(S._frameURL(win)).toBe('http://127.0.0.1:5173/dash?tab=2');
  });
  it('near miss: leaves an unmarked URL as it is', () => {
    const S = window.__devtool_audit_security_signin;
    const win = { location: { href: 'http://127.0.0.1:5173/dash?tab=2' } };
    expect(S._frameURL(win)).toBe('http://127.0.0.1:5173/dash?tab=2');
  });
});
