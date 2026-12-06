// @vitest-environment node
// agent-loop.js: a build failure from the dev server's output is a card on
// the project's page, held until the daemon retires it (agent_loop
// kind=resolved), and only then verified, with the observation that proved it.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const MODULES = ['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'api-tracker', 'agent-loop'];

function boot() {
  const timers = [];
  rt = loadModules(MODULES, {
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.setTimeout = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
      win.clearTimeout = (t) => { if (t) t.cleared = true; };
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  const sock = rt.sockets[0];
  sock.open();
  const send = (msg) => sock.onmessage({ data: JSON.stringify(msg) });
  const root = () => win.__devtoolGetMountRoot();
  const card = (fp) => root().querySelector(`[data-fp="${fp}"]:not([data-leaving]):not([data-folding])`);
  const rail = (fp) => [...card(fp).querySelectorAll('.agnt-step[data-slot]')].map((s) => `${s.dataset.slot}:${s.dataset.state}`);
  const live = (ms) => timers.filter((x) => !x.cleared && x.ms === ms).length;
  return { win, send, card, rail, live, al: win.__devtool_agentloop };
}

// The headline the daemon renders for a real Vite failure.
const build = {
  fp: 'fp-build', source: 'build_fail', severity: 'error', count: 1,
  title: 'Build failed: Expected ")" but found ";"',
  detail: 'vite build at src/price.ts:2:34',
};
const incident = (items) => ({ type: 'agent_loop', payload: { kind: 'incident', delivery: 'sent', via: 'mcp', items } });
const pulled = (fps) => ({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: fps } });
const resolved = (reason, evidence, fps = ['fp-build']) =>
  ({ type: 'agent_loop', payload: { kind: 'resolved', reason, evidence, fingerprints: fps } });

describe('build failure card', () => {
  it('names the build failure, its message and source position, with the full rail', () => {
    const t = boot();
    t.send(incident([build]));
    const c = t.card('fp-build');
    expect(c.getAttribute('data-kind')).toBe('build');
    expect(c.querySelector('.__dtal-eyebrow').textContent).toBe('Build failed');
    expect(c.querySelector('.__dtal-title').textContent).toBe('Expected ")" but found ";"');
    expect(c.querySelector('.__dtal-detail').textContent).toBe('vite build');
    expect(c.querySelector('.__dtal-chips').textContent).toContain('src/price.ts:2');
    expect(t.rail('fp-build')).toEqual(['sent:done', 'received:pending', 'working:pending', 'verified:pending']);
    expect(c.querySelector('.__dtal-hint').textContent).toBe('Fix the source. agnt watches the dev server for a clean build.');
  });

  it('stays after the AI reads it (it is not verified by a read)', () => {
    const t = boot();
    t.send(incident([build]));
    t.send(pulled(['fp-build']));
    expect(t.rail('fp-build')).toEqual(['sent:done', 'received:current', 'working:pending', 'verified:pending']);
    expect(t.live(8000)).toBe(0); // no pulled-dismiss timer
    expect(t.al.cards()[0].fixed).toBe(false);
  });

  it('turns verified in place on a clean rebuild, with the build tool\'s own line as evidence', () => {
    const t = boot();
    t.send(incident([build]));
    t.send(pulled(['fp-build']));
    t.send(resolved('rebuilt', 'built in 9ms.'));
    const c = t.card('fp-build');
    expect(c.getAttribute('data-kind')).toBe('fixed');
    expect(c.querySelector('.__dtal-eyebrow').textContent).toBe('Verified fixed');
    expect(c.querySelector('.__dtal-evidence').textContent).toMatch(/^Clean build · built in 9ms\. · /);
    expect(t.rail('fp-build').pop()).toMatch(/^verified:/);
    const snap = t.al.cards()[0];
    expect(snap.fixed).toBe(true);
    expect(snap.resolvedBy).toBe('rebuilt');
    expect(t.live(10000)).toBe(1); // the verified hold, then it folds
  });

  it('a dev-server clean load reads "Served cleanly"', () => {
    const t = boot();
    t.send(incident([build]));
    t.send(resolved('loaded', 'GET /src/price.ts → 200 from the dev server'));
    expect(t.card('fp-build').querySelector('.__dtal-evidence').textContent).toMatch(/^Served cleanly · GET \/src\/price.ts → 200/);
  });

  it('a stopped process clears the card without claiming a fix (near miss)', () => {
    const t = boot();
    t.send(incident([build]));
    t.send(resolved('stopped', 'process stopped'));
    expect(t.card('fp-build')).toBeNull();
    const inc = t.al.incident('fp-build');
    expect(inc.fixed).toBe(false);
    expect(inc.timeline.map((x) => x.step)).toContain('Cleared · process stopped');
  });

  it('a resolved for another fingerprint, or for a non-build card, changes nothing', () => {
    const t = boot();
    const http = { fp: 'fp-http', source: 'http_5xx', severity: 'error', count: 1, title: 'GET /api → 500', method: 'GET', path: '/api', status: 500 };
    t.send(incident([build, http]));
    t.send(resolved('rebuilt', 'built in 9ms.', ['fp-other', 'fp-http']));
    expect(t.card('fp-build').getAttribute('data-kind')).toBe('build');
    expect(t.card('fp-http').getAttribute('data-kind')).toBe('error');
  });

  it('the same failure after a resolution is a fresh card, not hidden as already fixed', () => {
    const t = boot();
    t.send(incident([build]));
    t.send(resolved('rebuilt', 'built in 9ms.'));
    t.send(incident([build]));
    const c = t.card('fp-build');
    expect(c.getAttribute('data-kind')).toBe('build');
    expect(t.al.cards()[0].fixed).toBe(false);
  });
});
