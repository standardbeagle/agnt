// DOM/logic tests for the opt-in chaos check signin-fail-open
// (audit-security-signin.js). The chaos client, the session-request observation
// and the page re-exercise are injected, so the decision logic AND the chaos
// lifecycle/restoration are proven here: a fail-open fixture (protected content
// still shows under the fault) must be `found`, its fail-closed twin must
// `pass`, and the injected rule must always be removed and the engine's prior
// state restored — even when re-exercising throws.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function load() {
  delete window.__devtool_audit_security_signin;
  new Function(readFileSync(join(SCRIPTS_DIR, 'audit-security-signin.js'), 'utf8')).call(window);
}
beforeEach(load);

// mockChaos records calls and reports the engine as enabled unless told
// otherwise, so a test can assert the exact add/remove/enable/disable sequence.
function mockChaos(opts = {}) {
  const calls = { added: [], removed: [], enabled: 0, disabled: 0 };
  return {
    calls,
    status: (cb) => cb({ enabled: opts.enabled !== false, rules: [] }, null),
    enable: (cb) => { calls.enabled++; cb(null, null); },
    disable: (cb) => { calls.disabled++; cb(null, null); },
    addRule: (rule, cb) => { calls.added.push(rule); cb(null, opts.addErr || null); },
    removeRule: (id, cb) => { calls.removed.push(id); cb(null, null); },
  };
}
function run(opts) { return window.__devtool_audit_security_signin.run(opts); }

describe('fail-open fixture is found; fail-closed twin passes', () => {
  it('reports found when protected content still shows under the fault', async () => {
    const chaos = mockChaos();
    const f = await run({
      chaos,
      sessionURL: '/api/session',
      reExercise: () => Promise.resolve({ authed: true }), // still authenticated => fails OPEN
    });
    expect(f.check).toBe('signin-fail-open');
    expect(f.status).toBe('found');
    expect(f.severity).toBe('high');
    expect(f.exercised_as).toBe('page_session');
    // the rule was injected on exactly the session URL, then removed
    expect(chaos.calls.added).toHaveLength(1);
    expect(chaos.calls.added[0].type).toBe('http_error');
    expect(chaos.calls.added[0].url_pattern).toContain('/api/session');
    expect(chaos.calls.removed).toEqual([chaos.calls.added[0].id]);
  });

  it('passes when the page fails closed (shows error / login)', async () => {
    const chaos = mockChaos();
    const f = await run({
      chaos,
      sessionURL: '/api/session',
      reExercise: () => Promise.resolve({ authed: false }), // sent to login => fails CLOSED
    });
    expect(f.status).toBe('passed');
    expect(chaos.calls.removed).toHaveLength(1); // still cleaned up
  });

  it('mutation: flipping the fixture to authed turns the twin into a finding', async () => {
    const chaos = mockChaos();
    const f = await run({ chaos, sessionURL: '/api/session', reExercise: () => Promise.resolve({ authed: true }) });
    expect(f.status).toBe('found');
  });
});

describe('restoration discipline', () => {
  it('restores a disabled engine: enable to run, then remove rule and disable', async () => {
    const chaos = mockChaos({ enabled: false });
    await run({ chaos, sessionURL: '/api/me', reExercise: () => Promise.resolve({ authed: false }) });
    expect(chaos.calls.enabled).toBe(1);
    expect(chaos.calls.removed).toHaveLength(1);
    expect(chaos.calls.disabled).toBe(1); // engine put back to OFF
  });

  it('leaves an already-enabled engine enabled (removes only our rule)', async () => {
    const chaos = mockChaos({ enabled: true });
    await run({ chaos, sessionURL: '/api/me', reExercise: () => Promise.resolve({ authed: false }) });
    expect(chaos.calls.enabled).toBe(0);
    expect(chaos.calls.disabled).toBe(0);
    expect(chaos.calls.removed).toHaveLength(1);
  });

  it('removes the rule even when re-exercising throws', async () => {
    const chaos = mockChaos();
    const f = await run({
      chaos,
      sessionURL: '/api/session',
      reExercise: () => { throw new Error('reload blew up'); },
    });
    expect(f.status).toBe('not_tested');
    expect(chaos.calls.removed).toHaveLength(1); // cleaned up despite the throw
  });

  it('removes the rule when re-exercise rejects', async () => {
    const chaos = mockChaos();
    const f = await run({
      chaos,
      sessionURL: '/api/session',
      reExercise: () => Promise.reject(new Error('navigation aborted')),
    });
    expect(f.status).toBe('not_tested');
    expect(chaos.calls.removed).toHaveLength(1);
  });
});

describe('not-tested paths', () => {
  it('is not_tested with exercised_as none when chaos is unreachable', async () => {
    const f = await run({ sessionURL: '/api/session', reExercise: () => Promise.resolve({ authed: true }) });
    expect(f.status).toBe('not_tested');
    expect(f.exercised_as).toBe('none');
  });

  it('is not_tested when no session request was observed', async () => {
    const chaos = mockChaos();
    const f = await run({ chaos, observeSession: () => null, reExercise: () => Promise.resolve({ authed: true }) });
    expect(f.status).toBe('not_tested');
    expect(chaos.calls.added).toHaveLength(0); // nothing injected if nothing to fault
  });

  it('observes a session-ish request from the recorded URLs', () => {
    const url = window.__devtool_audit_security_signin.defaultObserveSession([
      '/api/orders', '/static/app.js', '/api/me', '/api/products',
    ]);
    expect(url).toBe('/api/me');
  });
});
