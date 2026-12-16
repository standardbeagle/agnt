// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
//
// chaos_feedback (api-tracker.js): the swallowed-error heuristic counted only
// console errors as the app handling an injected failure, so an app that shows
// its errors on screen and logs nothing read as swallowing every one. After a
// response the proxy marked X-Chaos-Injected, the content frame reports error
// feedback that appears on the page.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot({ injected = true, status = 503 } = {}) {
  rt = loadModules(['frames', 'core', 'api-tracker'], {
    url: 'http://proxy.test/app',
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.document.body.innerHTML = '<main id="app"><p>Week</p></main>';
      win.fetch = function () {
        return Promise.resolve({
          status, ok: false, statusText: 'x',
          headers: { get: (n) => (injected && n.toLowerCase() === 'x-chaos-injected' ? 'true' : null) },
          clone() { return this; }, text: () => Promise.resolve(''),
        });
      };
    },
  });
  expect(rt.errors).toEqual({});
  rt.sockets[0].open();
  return { win: rt.window, sock: rt.sockets[0] };
}
const feedback = (sock) => sock.sent.filter((m) => m && m.type === 'custom_log' && m.data && m.data.chaos_feedback).map((m) => m.data);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('chaos feedback', () => {
  it('reports an alert the page shows after an injected failure', async () => {
    const { win, sock } = boot();
    await win.fetch('/graphql', { method: 'POST' });
    await tick();
    const p = win.document.createElement('div');
    p.setAttribute('role', 'alert');
    p.textContent = 'Saving the entry did not go through';
    win.document.getElementById('app').appendChild(p);
    await tick(10);
    const got = feedback(sock);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ chaos_feedback: true, fault_status: 503, fault_url: '/graphql' });
    expect(got[0].message).toContain('Saving the entry did not go through');
  });

  it('reports error text with no role, once', async () => {
    const { win, sock } = boot();
    await win.fetch('/api/save', { method: 'POST' });
    await tick();
    const app = win.document.getElementById('app');
    app.insertAdjacentHTML('beforeend', '<span class="toast">Couldn’t save. Try again.</span>');
    app.insertAdjacentHTML('beforeend', '<span>Something went wrong</span>');
    await tick(10);
    expect(feedback(sock)).toHaveLength(1);
  });

  it('ignores ordinary page changes', async () => {
    const { win, sock } = boot();
    await win.fetch('/api/save', { method: 'POST' });
    await tick();
    win.document.getElementById('app').insertAdjacentHTML('beforeend', '<p>Week 51</p>');
    await tick(10);
    expect(feedback(sock)).toHaveLength(0);
  });

  it('does not watch a response the proxy did not fault', async () => {
    const { win, sock } = boot({ injected: false });
    await win.fetch('/api/save', { method: 'POST' });
    await tick();
    win.document.getElementById('app').insertAdjacentHTML('beforeend', '<div role="alert">Request failed</div>');
    await tick(10);
    expect(feedback(sock)).toHaveLength(0);
  });

  it('ignores agnt’s own UI', async () => {
    const { win, sock } = boot();
    await win.fetch('/api/save', { method: 'POST' });
    await tick();
    win.document.body.insertAdjacentHTML('beforeend', '<div id="__devtool-chaos-hud"><span role="alert">Couldn’t start injection</span></div>');
    await tick(10);
    expect(feedback(sock)).toHaveLength(0);
  });
});
