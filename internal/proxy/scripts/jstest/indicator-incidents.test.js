// @vitest-environment node
// The panel side of agent-loop.js: the open-incident badge on the indicator
// bug and the Incidents section of the Errors tab. Both read agent-loop's
// public API only (incidents(), onChange, devtool:incidents,
// devtool:incident-open). Driven through the real core.js transport with the
// daemon's agent_loop frames, so the count and stages come from real events.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const http500 = {
  fp: 'fp-http', source: 'http_5xx', severity: 'error', count: 1,
  title: 'POST /api/customers → 500', detail: 'TypeError at api.mjs:4',
  method: 'POST', path: '/api/customers', status: 500,
};
const swallowed = { fp: 'fp-sw', source: 'chaos_swallowed_error', severity: 'warning', count: 3,
  title: 'Page swallowed 3 injected 500s on /api/report', detail: 'no error shown to the user within 2s',
  path: '/api/report', status: 500 };
const reported = { fp: 'fp-rep', source: 'chaos_reported_error', severity: 'info', count: 3,
  title: 'Page reported 3 injected 500s on /api/report', detail: 'Console: report revenue failed: HTTP 500',
  path: '/api/report', status: 500 };
const incident = (items) => ({ type: 'agent_loop', payload: { kind: 'incident', delivery: 'sent', via: 'mcp', items } });
const pulled = (fps) => ({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: fps } });

async function boot() {
  rt = await loadIndicator({ role: 'chrome' });
  const { win, ind, root } = rt;
  const sock = rt.sockets[0];
  sock.open();
  await new Promise((r) => win.setTimeout(r, 0)); // the deferred agent-loop bind
  const send = (msg) => sock.onmessage({ data: JSON.stringify(msg) });
  const badge = () => root.querySelector('#__devtool-incident-badge');
  const rows = () => [...root.querySelectorAll('#__devtool-incidents .__devtool-incident')];
  const row = (fp) => rows().find((r) => r.dataset.fp === fp);
  return { win, ind, root, send, badge, rows, row, al: win.__devtool_agentloop };
}

describe('open-incident badge', { timeout: 30_000 }, () => {
  it('is hidden with no incidents and never counts more than incidents() returns', async () => {
    const t = await boot();
    expect(t.badge().hidden).toBe(true);
    t.send(incident([http500]));
    expect(t.badge().hidden).toBe(false);
    expect(t.badge().textContent).toBe('1');
    expect(t.badge().dataset.tone).toBe('danger');
    expect(t.badge().getAttribute('aria-label')).toBe('1 open incident');
    t.send(incident([swallowed]));
    expect(Number(t.badge().dataset.count)).toBe(2);
    expect(Number(t.badge().dataset.count)).toBeLessThanOrEqual(t.al.incidents().length);
  });

  it('turns agent once the agent read every open one, chaos when only injected failures are unread', async () => {
    const t = await boot();
    t.send(incident([swallowed]));
    expect(t.badge().dataset.tone).toBe('chaos');
    t.send(incident([http500]));
    expect(t.badge().dataset.tone).toBe('danger');
    t.send(pulled(['fp-http', 'fp-sw']));
    expect(t.badge().dataset.tone).toBe('agent');
  });

  it('drops an incident the page resolved (now reported) and counts no expected failures', async () => {
    const t = await boot();
    t.send(incident([swallowed]));
    expect(t.badge().textContent).toBe('1');
    t.send(incident([reported]));
    expect(t.al.incidents().find((i) => i.fp === 'fp-sw').reported).toBe(true);
    expect(t.badge().hidden).toBe(true);
  });
});

describe('Incidents section in the Errors tab', { timeout: 30_000 }, () => {
  it('lists each incident with its headline, kit stepper stage, state and time', async () => {
    const t = await boot();
    t.send(incident([http500]));
    t.send(incident([swallowed]));
    t.ind.togglePanel(true);
    t.ind.switchTab('errors');
    const section = t.root.querySelector('#__devtool-incidents');
    expect(section.querySelector('.__devtool-incidents-count').textContent).toBe('2 open · 2 on this page');
    // Newest first, like incidents().
    expect(t.rows().map((r) => r.dataset.fp)).toEqual(['fp-sw', 'fp-http']);
    const r = t.row('fp-http');
    expect(r.querySelector('.__devtool-incident-title').textContent).toBe('POST /api/customers → 500');
    expect(r.querySelector('.__devtool-incident-state').textContent).toBe('Open');
    expect(r.dataset.state).toBe('open');
    expect(r.querySelector('time.__devtool-incident-time').textContent).not.toBe('');
    const stepper = r.querySelector('.agnt-stepper');
    expect(stepper.dataset.flow).toBe('incident');
    expect(stepper.dataset.stage).toBe(t.al.incident('fp-http').stage);
    expect(t.row('fp-sw').querySelector('.__devtool-incident-state').textContent).toBe('Swallowed');
    expect(t.row('fp-sw').dataset.tone).toBe('chaos');
  });

  it('updates in place on the next change: Received after a read, Reported when the page reports it', async () => {
    const t = await boot();
    t.send(incident([swallowed]));
    t.ind.togglePanel(true);
    t.ind.switchTab('errors');
    t.send(pulled(['fp-sw']));
    expect(t.row('fp-sw').querySelector('.agnt-stepper').dataset.stage).toBe('received');
    t.send(incident([reported]));
    expect(t.row('fp-sw').dataset.state).toBe('reported');
    expect(t.row('fp-sw').querySelector('.__devtool-incident-state').textContent).toBe('Reported to the user');
    expect(t.root.querySelector('.__devtool-incidents-count').textContent).toBe('0 open · 1 on this page');
  });

  it('clicking an item rings the element that targets its path, or says nothing does', async () => {
    const t = await boot();
    const shown = [];
    t.win.__devtoolKit.spotlight.show = (o) => { shown.push(o); return true; };
    t.send(incident([http500]));
    t.ind.togglePanel(true);
    t.ind.switchTab('errors');
    t.row('fp-http').click();
    expect(t.row('fp-http').dataset.selected).toBe('true');
    expect(shown).toEqual([]);
    expect(t.row('fp-http').querySelector('.__devtool-incident-ring').textContent).toBe('Nothing on this page targets /api/customers');

    const form = t.win.document.createElement('form');
    form.setAttribute('action', '/api/customers');
    t.win.document.body.appendChild(form);
    t.row('fp-http').click();
    expect(shown.length).toBe(1);
    expect(t.win.document.querySelector(shown[0].selector)).toBe(form);
    expect(shown[0].tone).toBe('danger');
    expect(t.row('fp-http').querySelector('.__devtool-incident-ring').hidden).toBe(true);
  });

  it('the card\'s Open in Errors opens the panel on that item', async () => {
    const t = await boot();
    t.send(incident([http500]));
    t.send(incident([swallowed]));
    expect(t.ind.state.isExpanded).toBe(false);
    expect(t.al.openErrors('fp-http')).toBe(true);
    expect(t.ind.state.isExpanded).toBe(true);
    expect(t.ind.state.activeTab).toBe('errors');
    expect(t.row('fp-http').dataset.selected).toBe('true');
    expect(t.row('fp-sw').dataset.selected).toBeUndefined();
  });
});
