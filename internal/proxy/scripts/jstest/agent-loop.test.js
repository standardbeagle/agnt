// @vitest-environment node
// agent-loop.js: the in-page read-out of the incident pipeline and the chaos
// HUD. Every state shown must follow a real frame — the daemon's agent_loop
// (a ping, an inbox read), the proxy's chaos_state / chaos_response, an agent
// action on the activity bus, or a request the page itself observed. Driven
// through the real core.js transport and the real ui-kit.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const MODULES = ['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'api-tracker', 'agent-loop'];

function boot(opts = {}) {
  const timers = [];
  rt = loadModules(MODULES, {
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.setTimeout = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
      win.clearTimeout = (t) => { if (t) t.cleared = true; };
      if (opts.before) opts.before(win);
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
  const fire = (ms) => { for (const t of timers.filter((x) => !x.cleared && x.ms === ms)) { t.cleared = true; t.fn(); } };
  const live = (ms) => timers.filter((x) => !x.cleared && x.ms === ms).length;
  const sent = (type) => sock.sent.filter((m) => m.type === type).map((m) => m.data || m);
  return { win, sock, send, root, card, rail, fire, live, timers, sent, al: win.__devtool_agentloop };
}

const http500 = {
  fp: 'fp-http', source: 'http_5xx', severity: 'error', count: 1,
  title: 'POST /api/customers → 500',
  detail: "TypeError: Cannot read properties of undefined (reading 'replace') at api.mjs:4",
  method: 'POST', path: '/api/customers', status: 500,
  summary: 'POST /api/customers → 500\n{"error":"TypeError: Cannot read properties of undefined (reading \'replace\')","at":"api.mjs:4"}',
};
const swallowed = (count) => ({ fp: 'fp-sw', source: 'chaos_swallowed_error', severity: 'warning', count,
  title: `Page swallowed ${count} injected 500s on /api/report`, detail: 'no error shown to the user within 2s',
  path: '/api/report', status: 500 });
const reported = { fp: 'fp-rep', source: 'chaos_reported_error', severity: 'info', count: 3,
  title: 'Page reported 3 injected 500s on /api/report', detail: 'Console: report revenue failed: HTTP 500',
  path: '/api/report', status: 500, summary: 'page reported chaos-injected 500 on http://x/api/report: report revenue failed: HTTP 500' };
const incident = (items, delivery = 'sent', via = 'mcp') =>
  ({ type: 'agent_loop', payload: { kind: 'incident', delivery, via, items } });
const pulled = (fps) => ({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: fps } });

describe('incident card: one handoff', () => {
  it('shows the real error with ONE connected track that advances only on observed events', () => {
    const t = boot();
    t.send(incident([http500]));
    const c = t.card('fp-http');
    expect(c.textContent).toContain('POST /api/customers');
    expect(c.textContent).toContain('500');
    // The location is said once, in its chip, not again at the end of the detail.
    expect(c.querySelector('.__dtal-detail').textContent).toBe("TypeError: Cannot read properties of undefined (reading 'replace')");
    expect(c.querySelector('.__dtal-chips').textContent).toContain('api.mjs:4');
    // No lookalike chips and no fake "Re-check" button: one kit stepper.
    expect(c.querySelectorAll('[data-step]').length).toBe(0);
    expect(c.querySelectorAll('.agnt-stepper').length).toBe(1);
    expect(c.textContent).not.toContain('Re-check');
    expect([...c.querySelectorAll('.agnt-rail button')].length).toBe(0);
    expect(t.rail('fp-http')).toEqual(['sent:done', 'received:pending', 'working:pending', 'verified:pending']);
    // The last step is an instruction, not a control: agnt never replays a POST.
    expect(c.querySelector('.__dtal-hint').textContent).toBe('Try the action again. agnt checks the next POST to /api/customers.');

    t.send(pulled(['fp-http']));
    expect(t.rail('fp-http')).toEqual(['sent:done', 'received:current', 'working:pending', 'verified:pending']);
  });

  it('never claims delivery when the push was paused or saved', () => {
    const t = boot();
    t.send(incident([http500], 'paused', ''));
    expect(t.rail('fp-http')[0]).toBe('sent:held');
    expect(t.card('fp-http').textContent).toContain('Held · forwarding paused');
    expect(t.card('fp-http').textContent).not.toContain('Sent to your AI');
  });

  it('marks Working only after the agent read the incident', () => {
    const t = boot();
    t.send(incident([http500]));
    const tool = { type: 'tool_event', payload: { name: 'Edit', action: 'call', detail: 'app/api.mjs' } };
    t.send(tool);
    expect(t.al.cards()[0].stage).toBe('sent'); // an action alone proves nothing
    t.send(pulled(['fp-http']));
    t.send(tool);
    expect(t.al.cards()[0].stage).toBe('working');
    expect(t.rail('fp-http')[2]).toBe('working:live');
  });

  it('folds a repeat into ×N in place instead of stacking', () => {
    const t = boot();
    t.send(incident([http500]));
    const node = t.card('fp-http');
    t.send(incident([{ ...http500, count: 3 }]));
    expect(t.root().querySelectorAll('.__dtal-card').length).toBe(1);
    expect(t.card('fp-http')).toBe(node);
    expect(node.querySelector('.__dtal-count').textContent).toBe('×3');
  });

  it('skips plain warnings but says they rode along, so page and digest agree', () => {
    const t = boot();
    t.send(incident([http500, { fp: 'fp-4xx', source: 'http_4xx', severity: 'warning', count: 1, title: 'GET /x → 404' }]));
    expect(t.card('fp-4xx')).toBeNull();
    expect(t.card('fp-http').querySelector('.__dtal-more').textContent).toContain('+1 warning sent with this');
  });

  it('caps the stack at three and names the rest', () => {
    const t = boot();
    for (let i = 0; i < 4; i++) t.send(incident([{ ...http500, fp: 'fp-' + i, title: 'POST /a' + i + ' → 500', path: '/a' + i }]));
    expect(t.root().querySelectorAll('.__dtal-card:not([data-leaving])').length).toBe(3);
    expect(t.root().querySelector('[data-role="overflow"]').textContent).toContain('+1 more incident');
    expect(t.al.incidents().length).toBe(4); // nothing is lost
  });
});

describe('swallowed error: the story before the detector', () => {
  it('explains the silent failure first and keeps the detector in Details', () => {
    const t = boot();
    t.send(incident([swallowed(3)]));
    const c = t.card('fp-sw');
    expect(c.dataset.kind).toBe('swallowed');
    expect(c.querySelector('.__dtal-eyebrow').textContent).toBe('Missing error feedback');
    expect(c.querySelector('[data-role="title"]').textContent).toBe('3 injected requests failed. The page showed no error.');
    expect(c.querySelector('.__dtal-detail').textContent).toBe('HTTP 500 · /api/report · 2s observation window');
    expect(c.textContent).not.toMatch(/swallowed|caught by agnt/i);
    c.querySelector('.__dtal-foot .agnt-btn').click(); // Details
    expect(c.querySelector('.__dtal-details').textContent).toContain('Chaos swallowed-error check');
  });

  it('resolves IN PLACE when the page now reports the injected failure (no new red card)', () => {
    const t = boot();
    t.send(incident([swallowed(3)]));
    const node = t.card('fp-sw');
    t.send(incident([reported]));
    expect(t.root().querySelectorAll('.__dtal-card').length).toBe(1);
    expect(t.card('fp-rep')).toBeNull();
    expect(t.card('fp-sw')).toBe(node);
    expect(node.dataset.kind).toBe('reported');
    expect(node.querySelector('.__dtal-eyebrow').textContent).toBe('Failure now reported by the page');
    expect(node.querySelector('[data-role="title"]').textContent).toBe('The page now reports the injected 500s on /api/report');
    expect(node.textContent).toContain('Console reported it');
    expect(node.querySelector('.__dtal-evidence').textContent).toMatch(/Before 3 injected failures, no error shown · Now the page raised an error/);
    expect(node.querySelector('.agnt-stepper').dataset.stage).toBe('verified');
    expect(t.root().querySelector('[data-kind="error"]')).toBeNull();
  });

  it('a report its card already told does not come back as a new card once that card is gone', () => {
    const t = boot();
    t.send(incident([swallowed(3)]));
    t.send(incident([reported]));
    expect(t.al.dismiss('fp-sw')).toBe(true);
    t.send(incident([reported])); // the next ping lists it again: still unread
    expect(t.card('fp-rep')).toBeNull();
    t.send(incident([{ ...reported, count: 4 }])); // it happened again
    expect(t.card('fp-rep').dataset.kind).toBe('expected');
  });

  it('a read that returns the report (before any ping carried it) resolves the swallowed card', () => {
    const t = boot();
    t.send(incident([swallowed(3)]));
    t.send({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: ['fp-sw', 'fp-rep'], items: [reported] } });
    expect(t.card('fp-sw').dataset.kind).toBe('reported');
    expect(t.card('fp-rep')).toBeNull();
  });

  it('a fix seen before the agent read the incident does not fill Received or Working', () => {
    const t = boot();
    t.send(incident([swallowed(3)]));
    t.send(incident([reported]));
    expect(t.rail('fp-sw')).toEqual(['sent:done', 'received:pending', 'working:pending', 'verified:verified']);
    expect(t.card('fp-sw').querySelectorAll('.agnt-step[data-unobserved]').length).toBe(2);
  });

  it('a fix after the read and an agent action fills the whole rail', () => {
    const t = boot();
    t.send(incident([swallowed(3)]));
    t.send(pulled(['fp-sw']));
    t.send({ type: 'tool_event', payload: { name: 'Edit', action: 'call', detail: 'app/index.html' } });
    t.send(incident([reported]));
    expect(t.rail('fp-sw')).toEqual(['sent:done', 'received:done', 'working:done', 'verified:verified']);
    expect(t.card('fp-sw').querySelectorAll('.agnt-step[data-unobserved]').length).toBe(0);
  });

  it('a read with no swallowed card to answer shows nothing new', () => {
    const t = boot();
    t.send({ type: 'agent_loop', payload: { kind: 'pulled', fingerprints: ['fp-rep'], items: [reported] } });
    expect(t.root().querySelectorAll('.__dtal-card').length).toBe(0);
  });

  it('an injected failure the page reports, with no swallowed card, is Expected, not an error', () => {
    const t = boot();
    t.send(incident([reported]));
    const c = t.card('fp-rep');
    expect(c.dataset.kind).toBe('expected');
    expect(c.getAttribute('role')).toBe('status');
    expect(c.querySelector('.__dtal-eyebrow').textContent).toBe('Expected · injected by chaos');
    expect(c.style.getPropertyValue('--dtal-accent')).toContain('--agnt-chaos');
    expect(c.querySelector('.__dtal-track').hidden).toBe(true);
  });
});

describe('verified on retry: a real event on the same card', () => {
  it('keeps the 500 as history, adds the observed 201, and holds (pausable) before folding into history', () => {
    const t = boot();
    const verified = [];
    t.win.__devtool_activity.on('incident.verified', (e) => verified.push(e));
    // The failure, as the page recorded it, on page load L1.
    t.win.__devtool_api_ingest({ method: 'POST', url: 'http://proxy.test/api/customers', status: 500, timestamp: Date.now() - 100, loadId: 'L1', rev: 0 });
    t.send(incident([http500]));
    const node = t.card('fp-http');
    const shown = Date.now();
    // An older success, a different path and a failure prove nothing.
    t.win.__devtool_api_ingest({ method: 'POST', url: 'http://proxy.test/api/customers', status: 201, timestamp: shown - 5000 });
    t.win.__devtool_api_ingest({ method: 'POST', url: 'http://proxy.test/api/other', status: 201, timestamp: shown + 10 });
    t.win.__devtool_api_ingest({ method: 'POST', url: 'http://proxy.test/api/customers', status: 500, timestamp: shown + 20 });
    t.al.verifyNow();
    expect(node.dataset.kind).toBe('error');

    // The success, after a reload: page load L2.
    t.win.__devtool_api_ingest({ method: 'POST', url: 'http://proxy.test/api/customers', status: 201, timestamp: shown + 30, loadId: 'L2', rev: 0 });
    t.fire(600);
    expect(t.card('fp-http')).toBe(node); // transformed, not repainted
    expect(node.dataset.kind).toBe('fixed');
    expect(node.querySelector('.__dtal-req').textContent).toBe('POST /api/customers');
    expect(node.querySelector('[data-role="was"]').textContent).toBe('500');
    expect(node.querySelector('[data-role="now"]').textContent).toBe('201');
    expect(node.querySelector('.__dtal-eyebrow').textContent).toBe('Verified fixed');
    expect(node.querySelector('.__dtal-evidence').textContent).toMatch(/^Observed on this page · \d+s after the error/);
    expect(node.querySelector('.agnt-stepper').dataset.stage).toBe('verified');
    expect(node.querySelector('.agnt-check')).not.toBeNull();
    expect(node.querySelector('.__dtal-progress')).not.toBeNull();
    expect(verified.map((e) => [e.ref, e.measure])).toEqual([['fp-http', '500 → 201']]);
    // Never read by the agent here: the kit keeps Received and Working hollow.
    expect(verified[0].observed).toEqual(['sent']);
    expect(t.rail('fp-http')).toEqual(['sent:done', 'received:pending', 'working:pending', 'verified:verified']);
    expect(t.al.copyText('fp-http')).toBe("POST /api/customers\nBefore: 500 · TypeError: Cannot read properties of undefined (reading 'replace') at api.mjs:4\nRetry: 201 · observed on this page");

    // Hover pauses the hold; leaving resumes it.
    node.dispatchEvent(new t.win.MouseEvent('mouseenter'));
    t.fire(10000);
    expect(t.card('fp-http')).toBe(node);
    node.dispatchEvent(new t.win.MouseEvent('mouseleave'));
    const resumed = t.timers.filter((x) => !x.cleared && x.ms >= 2000 && x.ms <= 10000).pop();
    resumed.cleared = true; resumed.fn();
    expect(t.card('fp-http')).toBeNull();
    // History is kept: the panel's Incidents list still has it, with its timeline.
    const inc = t.al.incident('fp-http');
    expect(inc.fixed).toBe(true);
    expect(inc.fixedStatus).toBe(201);
    expect(inc.visible).toBe(false);
    expect(inc.timeline.map((s) => s.step)).toEqual(['Captured', 'Sent to your AI', 'Verified fixed']);
  });
});

describe('verified fixed is only claimed for a different page load or code revision', () => {
  const POST = (status, ts, loadId, rev = 0) => ({ method: 'POST', url: 'http://proxy.test/api/customers', status, timestamp: ts, loadId, rev });

  it('a success on the SAME load as the failure is "Succeeded on retry · no change observed", not verified', () => {
    const t = boot();
    const verified = [];
    t.win.__devtool_activity.on('incident.verified', (e) => verified.push(e));
    t.win.__devtool_api_ingest(POST(500, Date.now() - 100, 'L1'));
    t.send(incident([http500]));
    const node = t.card('fp-http');
    // The still-broken page polls; the fault happens to go away.
    t.win.__devtool_api_ingest(POST(201, Date.now() + 30, 'L1'));
    t.fire(600);
    expect(node.dataset.kind).toBe('retried');
    expect(node.querySelector('.__dtal-eyebrow').textContent).toBe('Succeeded on retry · no change observed');
    expect(node.querySelector('.agnt-stepper').dataset.stage).not.toBe('verified');
    expect(node.querySelector('.__dtal-evidence').textContent).toMatch(/same page load as the failure/);
    expect(verified).toEqual([]);
    expect(t.al.incident('fp-http')).toMatchObject({ fixed: false, retried: true, retriedStatus: 201 });

    // After a reload (load L2) the same request succeeds: now it is verified.
    t.win.__devtool_api_ingest(POST(201, Date.now() + 60, 'L2'));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('fixed');
    expect(verified.map((e) => e.measure)).toEqual(['500 → 201']);
  });

  it('a hot-module update in the same load counts as a code change (near miss)', () => {
    const t = boot();
    t.win.__devtool_api_ingest(POST(500, Date.now() - 100, 'L1', 0));
    t.send(incident([http500]));
    t.win.__devtool_api_ingest(POST(201, Date.now() + 30, 'L1', 1));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('fixed');
  });

  it('with no page record of the failure, nothing observed changed: never green', () => {
    const t = boot();
    t.send(incident([http500]));
    t.win.__devtool_api_ingest(POST(201, Date.now() + 30, 'L2'));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('retried');
  });

  it('an incident first seen before this page load started is verified by a success on this load (shell reloaded since)', () => {
    const t = boot();
    const loadAt = Date.now() - 2000;
    const born = { ...http500, first_seen: loadAt - 60000 }; // the old code failed a minute ago
    // No record of the failure on this page: the shell was reloaded since.
    t.send(incident([born]));
    t.win.__devtool_api_ingest({ ...POST(201, Date.now() + 30, 'L2'), loadAt });
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('fixed');
  });

  it('an incident first seen during this same load is not (near miss)', () => {
    const t = boot();
    const loadAt = Date.now() - 2000;
    const born = { ...http500, first_seen: loadAt + 500 };
    t.send(incident([born]));
    t.win.__devtool_api_ingest({ ...POST(201, Date.now() + 30, 'L2'), loadAt });
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('retried');
  });

  it('a plain retry in the load that failed is not verified, though the incident was first seen in an earlier load', () => {
    const t = boot();
    const verified = [];
    t.win.__devtool_activity.on('incident.verified', (e) => verified.push(e));
    const l1At = Date.now() - 60000;
    const l2At = Date.now() - 2000;
    // Failed in load L1, the user reloaded, it failed again in L2: the card shows.
    t.win.__devtool_api_ingest({ ...POST(500, l1At + 100, 'L1'), loadAt: l1At });
    t.win.__devtool_api_ingest({ ...POST(500, Date.now() - 100, 'L2'), loadAt: l2At });
    t.send(incident([{ ...http500, count: 2, first_seen: l1At + 100 }]));
    // The page retries in L2 and gets a 201: nothing changed.
    t.win.__devtool_api_ingest({ ...POST(201, Date.now() + 30, 'L2'), loadAt: l2At });
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('retried');
    expect(verified).toEqual([]);
  });

  it('a recurrence on a card already showing moves the baseline: a same-load retry after it is not verified', () => {
    const t = boot();
    const verified = [];
    t.win.__devtool_activity.on('incident.verified', (e) => verified.push(e));
    t.win.__devtool_api_ingest(POST(500, Date.now() - 100, 'L1'));
    t.send(incident([http500]));
    // The user reloads (L2) while the card shows; it fails again there.
    t.win.__devtool_api_ingest(POST(500, Date.now() + 10, 'L2'));
    t.send(incident([{ ...http500, count: 2 }]));
    t.win.__devtool_api_ingest(POST(201, Date.now() + 30, 'L2'));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('retried');
    expect(verified).toEqual([]);
    // Near miss: a success after the next reload (L3) is verified.
    t.win.__devtool_api_ingest(POST(201, Date.now() + 60, 'L3'));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('fixed');
    expect(verified.map((e) => e.measure)).toEqual(['500 → 201']);
  });

  it('a card back from history starts failing, without the earlier showing\'s retry or work', () => {
    const t = boot();
    const verified = [];
    t.win.__devtool_activity.on('incident.verified', (e) => verified.push(e));
    t.win.__devtool_api_ingest(POST(500, Date.now() - 100, 'L1'));
    t.send(incident([http500]));
    t.send(pulled(['fp-http']));
    t.send({ type: 'tool_event', payload: { name: 'Edit', action: 'call', detail: 'app/api.mjs' } });
    t.win.__devtool_api_ingest(POST(201, Date.now() + 30, 'L1'));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('retried');
    t.al.dismiss('fp-http');

    // It happens again: the card returns from history, failing now.
    t.send(incident([{ ...http500, count: 2 }]));
    expect(t.card('fp-http').dataset.kind).toBe('error');
    expect(t.al.incident('fp-http')).toMatchObject({ retried: false, retriedStatus: 0, pulled: false });

    // Verified after a reload: the rail lists only what this showing saw.
    t.win.__devtool_api_ingest(POST(201, Date.now() + 60, 'L2'));
    t.fire(600);
    expect(t.card('fp-http').dataset.kind).toBe('fixed');
    expect(verified.map((e) => e.observed)).toEqual([['sent']]);
  });

  it('api-tracker stamps every recorded call with its page load', () => {
    const t = boot();
    const pl = t.win.__devtool_api.pageLoad();
    expect(pl.loadId).toMatch(/\S+-\S+/);
    expect(pl.rev).toBe(0);
    expect(pl.loadAt).toBeGreaterThan(0);
  });
});

describe('card capacity: families, not one card per message', () => {
  const retry = (n) => ({ fp: 'fp-retry-' + n, source: 'browser_js', severity: 'error', count: 1,
    title: `Load failed (attempt ${n}/3)`, detail: 'fetch /api/status' });
  const outage = { fp: 'fp-503', source: 'http_5xx', severity: 'error', count: 1, title: 'GET /api/status → 503',
    method: 'GET', path: '/api/status', status: 503 };
  const visible = (t) => [...t.root().querySelectorAll('.__dtal-card:not([data-leaving]):not([data-folding])')].map((c) => c.dataset.fp);

  it('folds "attempt 1/2/3" into one card with ×3, and the 503 stays in view', () => {
    const t = boot();
    t.send(incident([outage]));
    t.send(incident([retry(1)]));
    t.send(incident([retry(2)]));
    t.send(incident([retry(3)]));
    expect(visible(t).sort()).toEqual(['fp-503', 'fp-retry-1']);
    const fam = t.card('fp-retry-1');
    expect(fam.querySelector('.__dtal-count').textContent).toBe('×3');
    expect(fam.textContent).toContain('attempt 3/3'); // the newest wording
    // A pulled frame naming a member fingerprint reaches the family card.
    t.send(pulled(['fp-retry-2']));
    expect(t.al.incident('fp-retry-1').pulled).toBe(true);
  });

  it('distinct families still cap at three; the newest error is never the one pushed out (near miss)', () => {
    const t = boot();
    const warn = (n) => ({ fp: 'fp-w' + n, source: 'chaos_swallowed_error', severity: 'warning', count: 1,
      title: `Page swallowed a 500 on /api/w${n}`, path: '/api/w' + n, status: 500 });
    t.send(incident([outage]));
    t.send(incident([warn(1)]));
    t.send(incident([warn(2)]));
    t.send(incident([warn(3)]));
    const v = visible(t);
    expect(v).toHaveLength(3);
    expect(v).toContain('fp-503'); // the oldest, but the only error: kept
    expect(v).toContain('fp-w3');  // the newest: kept
    expect(t.root().querySelector('[data-role="overflow"]').textContent).toMatch(/\+1 more incident/);
  });
});

describe('card actions and destination', () => {
  it('Details expands in place with the request, the raw error and the timeline', () => {
    const t = boot();
    t.send(incident([http500]));
    t.send(pulled(['fp-http']));
    const c = t.card('fp-http');
    const btn = [...c.querySelectorAll('.__dtal-foot .agnt-btn')].find((b) => b.textContent.includes('Details'));
    btn.click();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const d = c.querySelector('.__dtal-details');
    expect(d.hidden).toBe(false);
    expect(d.textContent).toContain('POST /api/customers · 500');
    expect(d.querySelector('.__dtal-raw').textContent).toContain('"at":"api.mjs:4"');
    expect(d.textContent).toContain('Read by your AI');
    // The file reference is its own chip.
    expect([...c.querySelectorAll('.agnt-chip[data-mono]')].map((x) => x.textContent)).toEqual(['api.mjs:4']);
  });

  it('× hides the card (never resolves it) with Undo; dismiss() is silent', () => {
    const t = boot();
    t.send(incident([http500]));
    t.card('fp-http').querySelector('[data-role="hide"]').click();
    expect(t.card('fp-http')).toBeNull();
    const undo = t.root().querySelector('[data-role="undo-hide"]');
    expect(undo.textContent).toContain('Card hidden');
    undo.querySelector('button').click();
    expect(t.card('fp-http')).not.toBeNull();
    expect(t.al.dismiss('fp-http')).toBe(true);
    expect(t.root().querySelector('[data-fp="fp-http"]')).toBeNull();
    expect(t.root().querySelector('[data-role="undo-hide"]')).toBeNull();
  });

  it('Open in Errors opens the panel on Errors and names the incident', () => {
    const calls = [];
    const t = boot({ before: (win) => { win.__devtool_indicator = { togglePanel: (v) => calls.push(['panel', v]), switchTab: (id) => calls.push(['tab', id]) }; } });
    let opened = null;
    t.win.document.addEventListener('devtool:incident-open', (e) => { opened = e.detail; });
    t.send(incident([http500]));
    const btn = [...t.card('fp-http').querySelectorAll('.__dtal-foot .agnt-btn')].find((b) => b.textContent.includes('Open in Errors'));
    btn.click();
    expect(calls).toEqual([['panel', true], ['tab', 'errors']]);
    expect(opened.fp).toBe('fp-http');
    expect(opened.incident.title).toBe('POST /api/customers → 500');
  });

  it('publishes incidents() changes for the panel', () => {
    const t = boot();
    const seen = [];
    t.al.onChange((list) => seen.push(list.map((i) => i.fp)));
    t.send(incident([http500]));
    expect(seen.pop()).toEqual(['fp-http']);
  });

  it('a hidden card stays gone until the incident recurs, then counts only the new occurrences', () => {
    const t = boot();
    t.send(incident([{ ...http500, count: 3 }]));
    t.al.dismiss('fp-http');
    t.send(incident([{ ...http500, count: 3 }]));
    expect(t.card('fp-http')).toBeNull();
    t.send(incident([{ ...http500, count: 5 }]));
    expect(t.card('fp-http').querySelector('.__dtal-count').textContent).toBe('×2');
  });

  it('a pulled card the page cannot re-check leaves after its pull', () => {
    const t = boot();
    t.send(incident([{ fp: 'fp-js', source: 'browser_js', severity: 'error', count: 1, title: 'TypeError: x is undefined', detail: 'at app.js:9' }]));
    t.send(pulled(['fp-js']));
    expect(t.card('fp-js')).not.toBeNull();
    t.fire(8000);
    expect(t.card('fp-js')).toBeNull();
  });
});

describe('chaos HUD', () => {
  const hud = (t) => t.root().getElementById('__devtool-chaos-hud');
  const rule = { id: 'r', type: 'http_error', enabled: true, url_pattern: '/api/report', error_codes: [500], applied: 3 };
  const st = (enabled, extra = {}) => ({ type: 'chaos_state', payload: { enabled, rules: [rule], stats: { affected_count: 0, total_requests: 0 }, ...extra } });

  it('a staged rule cannot be mistaken for a running one', () => {
    const t = boot();
    t.send({ type: 'chaos_state', payload: { enabled: false, rules: [], stats: {} } });
    expect(hud(t)).toBeNull();
    t.send(st(false));
    expect(hud(t).dataset.state).toBe('armed');
    expect(hud(t).textContent).toContain('Ready · not injecting');
    expect(hud(t).querySelector('[data-role="primary"]').textContent).toBe('Start injection');
    expect(hud(t).querySelector('[data-role="hits"]')).toBeNull();
    expect(t.root().getElementById('__devtool-chaos-line')).toBeNull();

    t.send(st(true, { stats: { affected_count: 0, total_requests: 0 } }));
    expect(hud(t).dataset.state).toBe('firing');
    expect(hud(t).textContent).toContain('Injecting');
    expect(hud(t).querySelector('[data-role="hits"]').textContent).toBe('No matches yet');
    expect(hud(t).querySelector('[data-role="primary"]').textContent).toBe('Pause');
    expect(t.root().getElementById('__devtool-chaos-line')).not.toBeNull();
    t.send(st(true, { stats: { affected_count: 1, total_requests: 1 } }));
    expect(hud(t).querySelector('[data-role="hits"]').textContent).toBe('1 request');
    t.send(st(true, { stats: { affected_count: 3, total_requests: 3 } }));
    expect(hud(t).querySelector('[data-role="hits"]').textContent).toBe('3 requests');

    t.send(st(false, { stats: { affected_count: 3, total_requests: 3 } }));
    expect(hud(t).dataset.state).toBe('paused');
    expect(hud(t).textContent).toContain('Paused · rules kept');
    expect(hud(t).querySelector('[data-role="primary"]').textContent).toBe('Resume');
  });

  it('says when the bar comes and goes, not on every count', () => {
    const t = boot();
    let told = 0;
    t.win.document.addEventListener('devtool:chaos-hud', () => { told++; });
    t.send(st(true));
    expect(told).toBe(1);
    t.send(st(true, { stats: { affected_count: 2, total_requests: 2 } }));
    expect(told).toBe(1);
    t.send({ type: 'chaos_state', payload: { enabled: false, rules: [], stats: {} } });
    expect(hud(t)).toBeNull();
    expect(told).toBe(2);
  });

  // After a max_hits rule was used up the banner still read "Injecting lost
  // response … · 1 request", as if the next request would be hit too.
  it('a rule that used its max_hits reads spent, not injecting', () => {
    const t = boot();
    const once = { id: 'once', type: 'lost_response', enabled: true, url_pattern: 'chaos=x', max_hits: 1, applied: 0 };
    t.send({ type: 'chaos_state', payload: { enabled: true, rules: [once], stats: { affected_count: 0, total_requests: 0 } } });
    expect(hud(t).dataset.state).toBe('firing');
    t.send({ type: 'chaos_state', payload: { enabled: true, rules: [{ ...once, applied: 1 }], stats: { affected_count: 1, total_requests: 1 } } });
    expect(hud(t).dataset.state).toBe('spent');
    expect(hud(t).textContent).not.toContain('Injecting');
    expect(hud(t).textContent).toContain('Spent · max hits reached');
    expect(hud(t).querySelector('[data-role="hits"]').textContent).toBe('1 request');
    expect(hud(t).querySelector('[data-role="primary"]').textContent).toBe('Pause');
    expect(t.root().getElementById('__devtool-chaos-line')).toBeNull();
  });

  it('chaos has its own colour and a stroke icon, not an amber emoji', () => {
    const t = boot();
    t.send(st(true));
    expect(hud(t).textContent).not.toContain('⚡');
    expect(hud(t).querySelector('.__dtal-hud-icon svg')).not.toBeNull();
    const css = t.root().getElementById('__devtool-agentloop-style').textContent;
    expect(css).toMatch(/\.__dtal-hud-state \{[^}]*--agnt-chaos-fg/);
    expect(css).not.toMatch(/\.__dtal-hud-state \{[^}]*--agnt-warning/);
  });

  it('a pending control is disabled; a failure restores the confirmed state and offers Retry', () => {
    const t = boot();
    t.send(st(false));
    hud(t).querySelector('[data-role="primary"]').click();
    const req = t.sent('chaos_request').pop();
    expect(req.action).toBe('enable');
    expect(hud(t).querySelector('[data-role="primary"]').disabled).toBe(true);
    expect(hud(t).querySelector('[data-role="primary"]').textContent).toBe('Starting…');
    expect(hud(t).dataset.state).toBe('armed'); // not claimed before it is confirmed

    t.send({ type: 'chaos_response', request_id: req.request_id, error: 'engine busy' });
    expect(hud(t).dataset.state).toBe('armed');
    expect(hud(t).querySelector('[data-role="error"]').textContent).toBe('Couldn’t start injection · engine busy');
    expect(hud(t).querySelector('[data-role="primary"]').textContent).toBe('Retry');

    hud(t).querySelector('[data-role="primary"]').click();
    const req2 = t.sent('chaos_request').pop();
    t.send({ type: 'chaos_response', request_id: req2.request_id, result: st(true).payload });
    expect(hud(t).dataset.state).toBe('firing');
    expect(hud(t).querySelector('[data-role="error"]')).toBeNull();
  });

  it('shows the swallowed count with a unit', () => {
    const t = boot();
    t.send(st(true, { stats: { affected_count: 3, total_requests: 3 } }));
    t.send(incident([swallowed(3)]));
    expect(hud(t).querySelector('[data-role="swallowed"]').textContent).toBe('3 without error feedback');
  });

  it('expands into rules, presets and a hit log that act on the engine', () => {
    const t = boot();
    const lat = { id: 'slow', type: 'latency', enabled: false, url_pattern: '/api/.*', min_latency_ms: 3000, max_latency_ms: 3400, applied: 0 };
    t.send({ type: 'chaos_state', payload: { enabled: true, rules: [rule, lat], stats: { affected_count: 3, total_requests: 3 },
      recent: [{ at: Date.now(), method: 'GET', path: '/api/report?kind=orders', rules: ['r'] }] } });
    expect(hud(t).querySelector('[data-role="rules"]').textContent).toContain('2 rules · 500 on /api/report');
    hud(t).querySelector('[data-role="rules"]').click();
    const pop = t.root().getElementById('__devtool-chaos-pop');
    expect(pop).not.toBeNull();
    expect([...pop.querySelectorAll('[data-rule]')].map((r) => r.dataset.rule)).toEqual(['r', 'slow']);
    expect(pop.querySelector('[data-rule="slow"] .__dtal-rule-desc').textContent).toBe('+3.0s–3.4s latency on /api/.*');
    expect(pop.querySelector('[data-rule="r"] .__dtal-rule-hits').textContent).toBe('3 requests');
    expect(pop.querySelector('.__dtal-hit').textContent).toContain('GET /api/report?kind=orders→ 500 injected');

    pop.querySelector('[data-rule="slow"] [role="switch"]').click();
    expect(t.sent('chaos_request').pop()).toMatchObject({ action: 'toggle_rule', params: { rule_id: 'slow', enabled: true } });
    pop.querySelector('[data-rule="r"] .agnt-btn').click();
    expect(t.sent('chaos_request').pop()).toMatchObject({ action: 'remove_rule', params: { rule_id: 'r' } });
    [...pop.querySelectorAll('.agnt-btn')].find((b) => b.textContent === 'Flaky API').click();
    expect(t.sent('chaos_request').pop()).toMatchObject({ action: 'preset', params: { name: 'flaky-api' } });
  });

  it('ending chaos clears the rules with a real Undo', () => {
    const t = boot();
    t.send(st(true));
    hud(t).querySelector('[data-role="end"]').click();
    const clear = t.sent('chaos_request').pop();
    expect(clear.action).toBe('clear');
    expect(t.root().getElementById('__devtool-chaos-ended')).toBeNull(); // not before the proxy confirms
    t.send({ type: 'chaos_response', request_id: clear.request_id, result: { enabled: false, rules: [], stats: {} } });
    expect(hud(t)).toBeNull();
    const ended = t.root().getElementById('__devtool-chaos-ended');
    expect(ended.textContent).toContain('Chaos ended');
    ended.querySelector('button').click();
    const add = t.sent('chaos_request').pop();
    expect(add).toMatchObject({ action: 'add_rule', params: { rule: { id: 'r', type: 'http_error' } } });
    expect(add.params.rule.applied).toBeUndefined();
    t.send({ type: 'chaos_response', request_id: add.request_id, result: { enabled: false, rules: [rule], stats: {} } });
    const en = t.sent('chaos_request').pop();
    expect(en.action).toBe('enable');
    t.send({ type: 'chaos_response', request_id: en.request_id, result: st(true).payload });
    expect(hud(t).dataset.state).toBe('firing');
    expect(t.root().getElementById('__devtool-chaos-ended')).toBeNull();
  });

  it('a clear that fails or gets no answer never claims chaos ended', () => {
    const t = boot();
    t.send(st(true));
    hud(t).querySelector('[data-role="end"]').click();
    const clear = t.sent('chaos_request').pop();
    t.send({ type: 'chaos_response', request_id: clear.request_id, error: 'engine busy' });
    expect(t.root().getElementById('__devtool-chaos-ended')).toBeNull();
    expect(hud(t).querySelector('[data-role="error"]').textContent).toBe('Couldn’t end chaos · engine busy');

    hud(t).querySelector('[data-role="end"]').click();
    t.fire(4000); // no chaos_response
    expect(t.root().getElementById('__devtool-chaos-ended')).toBeNull();
    expect(hud(t).querySelector('[data-role="error"]').textContent).toBe('Couldn’t end chaos · no answer from the proxy');
  });

  it('Undo restores one request at a time and says when a step fails, with a Retry that resumes it', () => {
    const t = boot();
    const rule2 = { ...rule, id: 'r2', url_pattern: '/api/other' };
    t.send({ type: 'chaos_state', payload: { enabled: true, rules: [rule, rule2], stats: { affected_count: 0, total_requests: 0 } } });
    hud(t).querySelector('[data-role="end"]').click();
    const clear = t.sent('chaos_request').pop();
    t.send({ type: 'chaos_response', request_id: clear.request_id, result: { enabled: false, rules: [], stats: {} } });
    const before = t.sent('chaos_request').length;
    t.root().getElementById('__devtool-chaos-ended').querySelector('button').click();
    expect(t.sent('chaos_request').length).toBe(before + 1); // one at a time, not all at once
    const a1 = t.sent('chaos_request').pop();
    expect(a1).toMatchObject({ action: 'add_rule', params: { rule: { id: 'r' } } });
    t.send({ type: 'chaos_response', request_id: a1.request_id, result: { enabled: false, rules: [rule], stats: {} } });
    const a2 = t.sent('chaos_request').pop();
    expect(a2).toMatchObject({ action: 'add_rule', params: { rule: { id: 'r2' } } });
    t.send({ type: 'chaos_response', request_id: a2.request_id, error: 'bad rule' });
    expect(t.sent('chaos_request').length).toBe(before + 2); // enable never sent after a failure
    const pill = t.root().getElementById('__devtool-chaos-ended');
    expect(pill.querySelector('[role="alert"]').textContent).toBe('Couldn’t restore the rules · bad rule');

    // Retry resumes at the step that failed.
    pill.querySelector('button').click();
    const again = t.sent('chaos_request').pop();
    expect(again).toMatchObject({ action: 'add_rule', params: { rule: { id: 'r2' } } });
    t.send({ type: 'chaos_response', request_id: again.request_id, result: { enabled: false, rules: [rule, rule2], stats: {} } });
    expect(t.sent('chaos_request').pop().action).toBe('enable');
  });

  it('an Undo with no answer from the proxy says so', () => {
    const t = boot();
    t.send(st(true));
    hud(t).querySelector('[data-role="end"]').click();
    const clear = t.sent('chaos_request').pop();
    t.send({ type: 'chaos_response', request_id: clear.request_id, result: { enabled: false, rules: [], stats: {} } });
    t.root().getElementById('__devtool-chaos-ended').querySelector('button').click();
    t.fire(4000);
    expect(t.root().getElementById('__devtool-chaos-ended').querySelector('[role="alert"]').textContent)
      .toBe('Couldn’t restore the rules · no answer from the proxy');
  });

  it('stays off the host nav: skips a slot that covers host controls, and remembers a chosen slot', () => {
    const t = boot({ before: (win) => {
      const nav = win.document.createElement('button');
      win.document.body.appendChild(nav);
      win.innerWidth = 1280; win.innerHeight = 800;
      // Bottom of the viewport is a host toolbar of buttons.
      win.document.elementFromPoint = (x, y) => (y > 600 ? nav : win.document.body);
    } });
    t.send(st(true));
    expect(hud(t).dataset.slot).toBe('top-center');
    expect(t.al.chaos.setSlot('top-left')).toBe(true);
    expect(t.win.sessionStorage.getItem('__devtool_chaos_hud_slot')).toBe('top-left');
    t.send(st(true, { stats: { affected_count: 2, total_requests: 2 } }));
    expect(hud(t).dataset.slot).toBe('top-left');
  });
});
