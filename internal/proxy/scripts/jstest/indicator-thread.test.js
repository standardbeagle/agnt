// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// indicator-thread.js: the Message tab keeps the conversation with the agent.
// A sent message stays in view with the proxy's delivery status (panel_ack,
// matched by client_id), agent replies (toast frames) land in the thread, the
// panel stays open after Send, and the thread survives a reload of the tab.
// Driven through the real core.js transport, so frames reach the indicator
// the way the server's would.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const ACK_TIMEOUT_MS = 10000;

async function boot(opts = {}) {
  // Only the ack timeout is captured; every other timer runs for real.
  const ackTimers = [];
  rt = await loadIndicator({
    role: 'chrome',
    before: (win) => {
      const real = win.setTimeout.bind(win);
      win.setTimeout = (fn, ms, ...rest) => {
        if (ms === ACK_TIMEOUT_MS) { const t = { fn, cleared: false }; ackTimers.push(t); return t; }
        return real(fn, ms, ...rest);
      };
      const realClear = win.clearTimeout.bind(win);
      win.clearTimeout = (t) => { if (t && typeof t === 'object' && 'cleared' in t) t.cleared = true; else realClear(t); };
      if (opts.before) opts.before(win);
    },
  });
  const { win, ind, root } = rt;
  const sock = rt.sockets[0];
  sock.open();
  ind.togglePanel(true);

  const textarea = () => root.querySelector('#__devtool-message');
  const send = (text) => {
    textarea().value = text;
    textarea().dispatchEvent(new win.Event('input'));
    textarea().dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  };
  const sent = () => sock.sent.filter((m) => m.type === 'panel_message');
  const serverSends = (msg) => sock.onmessage({ data: JSON.stringify(msg) });
  const rows = () => [...root.querySelectorAll('.__devtool-thread-msg')];
  const expireAckTimers = () => {
    for (const t of ackTimers.filter((x) => !x.cleared)) { t.cleared = true; t.fn(); }
  };
  return { win, ind, root, sock, textarea, send, sent, serverSends, rows, expireAckTimers };
}

describe('delivery receipts', { timeout: 30_000 }, () => {
  const stage = (row) => row.querySelector('.__devtool-receipt').getAttribute('data-stage');

  it('advances to "AI working" only on an observed agent action, then to "AI replied"', async () => {
    const t = await boot();
    t.send('the export menu is cut off');
    const id = t.sent()[0].data.payload.client_id;
    // Nothing the agent did yet: an activity frame is PTY output, not an action.
    t.serverSends({ type: 'activity', payload: { active: true } });
    expect(stage(t.rows()[0])).toBe('sending');
    t.serverSends({ type: 'panel_ack', client_id: id, status: 'logged' });
    expect(stage(t.rows()[0])).toBe('logged');

    // The agent's proxy exec lands on this page: that is an agent action.
    t.serverSends({ type: 'execute', id: 'x1', code: 'JSON.stringify(window.__devtool.diagnoseLayoutIssues())' });
    expect(stage(t.rows()[0])).toBe('working');
    expect(t.rows()[0].textContent).toContain('AI working · diagnosing the layout');
    expect(t.rows()[0].textContent).not.toContain('diagnoseLayoutIssues');
    // The receipt is the kit's one stepper.
    const slot = (name) => t.rows()[0].querySelector('.agnt-step[data-slot="' + name + '"]');
    expect(slot('working').getAttribute('data-state')).toBe('live');
    expect(slot('sent').textContent).toBe('Sent');

    // A tool call updates what it is doing, in words.
    t.serverSends({ type: 'tool_event', payload: { name: 'Edit', action: 'call', detail: 'src/app.css' } });
    expect(t.rows()[0].textContent).toContain('AI working · editing app.css');

    t.serverSends({ type: 'toast', payload: { type: 'success', message: 'Fixed the clipping' } });
    expect(stage(t.rows()[0])).toBe('replied');
    expect(t.rows()[0].textContent).toContain('AI replied');
  });

  it('an agent action never advances a message the proxy did not take', async () => {
    const t = await boot();
    t.send('one');
    t.serverSends({ type: 'panel_ack', client_id: t.sent()[0].data.payload.client_id, status: 'failed', error: 'refused' });
    t.serverSends({ type: 'execute', id: 'x2', code: 'document.title' });
    expect(stage(t.rows()[0])).toBe('failed');
    expect(t.rows()[0].textContent).not.toContain('AI working');
  });

  it('the sent message keeps its attachments as named chips', async () => {
    const t = await boot();
    t.ind.addAttachment('element', { selector: 'div.card:nth-child(1)', tag: 'div', classes: ['card', 'kpi'], text: 'Revenue\n   $48,250' });
    t.send('make this the hero');
    const chips = [...t.rows()[0].querySelectorAll('.__devtool-thread-att')].map((c) => c.textContent);
    expect(chips).toEqual(['div.card "Revenue"']);
    expect(t.rows()[0].textContent).not.toContain('+1 attachment');
  });
});

describe('conversation thread', { timeout: 30_000 }, () => {
  it('keeps a sent message in view with its delivery status, and the panel open', async () => {
    const t = await boot();
    expect(t.root.querySelector('.__devtool-thread').hidden).toBe(true);

    t.send('the save button does nothing');
    expect(t.sent()).toHaveLength(1);
    const clientId = t.sent()[0].data.payload.client_id;
    expect(clientId).toMatch(/^m-/);
    expect(t.textarea().value).toBe('');
    expect(t.ind.state.isExpanded).toBe(true);

    expect(t.rows()).toHaveLength(1);
    expect(t.rows()[0].getAttribute('data-role')).toBe('user');
    expect(t.rows()[0].textContent).toContain('the save button does nothing');
    expect(t.rows()[0].getAttribute('data-status')).toBe('sending');

    t.serverSends({ type: 'panel_ack', client_id: clientId, status: 'delivered' });
    expect(t.rows()[0].getAttribute('data-status')).toBe('delivered');
    expect(t.rows()[0].textContent).toContain('Your AI has it · in your AI session');
    // The ack cleared the timeout: expiring it changes nothing.
    t.expireAckTimers();
    expect(t.rows()[0].getAttribute('data-status')).toBe('delivered');
  });

  it('shows why a message did not reach the agent', async () => {
    const t = await boot();
    t.send('one');
    t.send('two');
    t.send('three');
    const [a, b] = t.sent().map((m) => m.data.payload.client_id);
    t.serverSends({ type: 'panel_ack', client_id: a, status: 'logged' });
    t.serverSends({ type: 'panel_ack', client_id: b, status: 'failed', error: 'your AI session did not accept it' });
    t.expireAckTimers();
    const status = t.rows().map((r) => r.getAttribute('data-status'));
    expect(status).toEqual(['logged', 'failed', 'unconfirmed']);
    expect(t.rows()[0].textContent).toContain('Saved for your AI');
    // Logged is a success state, not a warning; nobody has read it yet.
    expect(t.rows()[0].querySelector('.agnt-step[data-slot="sent"]').getAttribute('data-state')).toBe('done');
    expect(t.rows()[0].querySelector('.agnt-step[data-slot="received"]').getAttribute('data-state')).toBe('pending');
    expect(t.rows()[1].textContent).toContain('Not sent · your AI session did not accept it');
    // Unconfirmed is not "not sent": the proxy may still have it.
    expect(t.rows()[2].textContent).toContain('Sending… · no confirmation from the proxy yet');
    // An unknown status from the server is a failure, never "sending".
    t.send('four');
    t.serverSends({ type: 'panel_ack', client_id: t.sent()[3].data.payload.client_id, status: 'sending' });
    expect(t.rows()[3].getAttribute('data-status')).toBe('failed');
  });

  it('a send while disconnected is marked failed and the draft is kept', async () => {
    const t = await boot();
    t.sock.serverClose();
    t.send('are you there?');
    expect(t.sent()).toHaveLength(0);
    expect(t.textarea().value).toBe('are you there?');
    expect(t.rows()[0].getAttribute('data-status')).toBe('failed');
    expect(t.rows()[0].textContent).toContain('not connected');
  });

  it('agent replies land in the thread, the working line follows activity', async () => {
    const t = await boot();
    t.send('which layout?');
    t.serverSends({ type: 'activity', payload: { active: true } });
    expect(t.root.querySelector('.__devtool-thread-working')).toBeTruthy();

    t.serverSends({ type: 'toast', payload: { type: 'warning', title: 'Choose layout', message: 'Grid or list?' } });
    t.serverSends({ type: 'toast', payload: { type: 'info', message: 'Paste your key', input: 'secret', name: 'FIGMA_KEY' } });
    t.serverSends({ type: 'toast', payload: { type: 'info', message: '' } });
    t.serverSends({ type: 'activity', payload: { active: false } });

    const rows = t.rows();
    expect(rows.map((r) => r.getAttribute('data-role'))).toEqual(['user', 'agent', 'agent']);
    expect(rows[1].getAttribute('data-severity')).toBe('warning');
    expect(rows[1].textContent).toContain('Choose layout');
    expect(rows[1].textContent).toContain('Grid or list?');
    expect(rows[2].textContent).toContain('Asked for secret FIGMA_KEY');
    expect(t.root.querySelector('.__devtool-thread-working')).toBeNull();
    expect(t.ind.conversation().map((e) => e.role)).toEqual(['user', 'agent', 'agent']);
  });

  it('the thread survives a reload; a message unacked at unload reads unconfirmed', async () => {
    const t = await boot();
    t.send('first');
    t.serverSends({ type: 'panel_ack', client_id: t.sent()[0].data.payload.client_id, status: 'delivered' });
    t.send('second');
    const saved = t.win.sessionStorage.getItem('__devtool_thread');
    rt.close();
    rt = null;

    const t2 = await boot({ before: (win) => win.sessionStorage.setItem('__devtool_thread', saved) });
    expect(t2.rows().map((r) => r.getAttribute('data-status'))).toEqual(['delivered', 'unconfirmed']);

    t2.root.querySelector('.__devtool-thread-clear').click();
    expect(t2.rows()).toHaveLength(0);
    expect(JSON.parse(t2.win.sessionStorage.getItem('__devtool_thread'))).toEqual([]);
  });

  it('keeps the newest 50 entries and ignores malformed saved ones', async () => {
    const seeded = [{ id: 'x', role: 'robot', text: 'no' }, { role: 'user', text: 'no id' }];
    for (let i = 0; i < 60; i++) seeded.push({ id: 'a' + i, role: 'agent', text: 'reply ' + i, ts: 0 });
    const t = await boot({ before: (win) => win.sessionStorage.setItem('__devtool_thread', JSON.stringify(seeded)) });
    expect(t.rows()).toHaveLength(60);
    t.send('newest');
    const conv = t.ind.conversation();
    expect(conv).toHaveLength(50);
    expect(conv[0].text).toBe('reply 11');
    expect(conv[49].text).toBe('newest');
  });
});

// What the daemon's proxy navigate sends (tools/proxy_tools.go buildNavigateJS).
const NAV = (url) => `(function(){var h=location.href;setTimeout(function(){location.assign(${JSON.stringify(url)});},0);return {navigating:true,from:h};})()`;
const RELOAD = '(function(){var h=location.href;setTimeout(function(){location.reload();},0);return {navigating:true,from:h};})()';
const MEASURE = `JSON.stringify((function(){ var items = [].map.call(document.querySelectorAll('#items td.li'), function(td){ return 1; });
  var total = document.getElementById('total'); return {sum: 1650, total: 2100, diff: 450}; })())`;

describe('the agent\'s work in the thread', { timeout: 30_000 }, () => {
  async function logged(t, text = 'Globex says the total on INV-1042 is wrong') {
    t.send(text);
    const id = t.sent()[t.sent().length - 1].data.payload.client_id;
    t.serverSends({ type: 'panel_ack', client_id: id, status: 'logged' });
    return id;
  }
  const steps = (t) => [...t.rows()[0].querySelectorAll('.__devtool-step')].map((r) => r.querySelector('.__devtool-step-text').textContent);

  it('a proxylog read of the message is "Received"; a read of anything else changes nothing', async () => {
    const t = await boot();
    t.send('not yet acked');
    t.serverSends({ type: 'panel_read', client_ids: [t.sent()[0].data.payload.client_id] });
    expect(t.rows()[0].querySelector('.__devtool-receipt').getAttribute('data-stage')).toBe('sending');
    const id = await logged(t);
    t.serverSends({ type: 'panel_read', client_ids: ['m-someone-else'] });
    expect(t.rows()[1].querySelector('.__devtool-receipt').getAttribute('data-stage')).toBe('logged');
    t.serverSends({ type: 'panel_read', client_ids: [id] });
    expect(t.rows()[1].querySelector('.__devtool-receipt').getAttribute('data-stage')).toBe('read');
    expect(t.rows()[1].textContent).toContain('Your AI has it · read from the proxy log');
    expect(t.rows()[1].querySelector('.agnt-step[data-slot="received"]').getAttribute('data-state')).toBe('current');
  });

  it('names navigation and reloads in words, never as setTimeout(), and skips a bare timer', async () => {
    const t = await boot();
    await logged(t);
    t.serverSends({ type: 'execute', id: 'n1', code: NAV('/invoices/INV-1042') });
    t.serverSends({ type: 'execute', id: 't1', code: 'setTimeout(function(){}, 0)' });
    t.serverSends({ type: 'execute', id: 'r1', code: RELOAD });
    expect(steps(t)).toEqual(['Opening /invoices/INV-1042', 'Reloading the page']);
    expect(t.rows()[0].textContent).toContain('AI working · reloading the page');
    expect(t.root.textContent).not.toMatch(/setTimeout|location\.|ran /);
    // The page answering an exec turns its step into the past tense with a duration.
    t.serverSends({ type: 'exec_done', id: 'n1', ok: true, ms: 380, result: '{"navigating":true}' });
    expect(steps(t)[0]).toBe('Opened /invoices/INV-1042');
    expect(t.rows()[0].querySelector('.__devtool-step-time').textContent).toBe('380 ms');
  });

  it('folds older steps behind "+N earlier steps"', async () => {
    const t = await boot();
    await logged(t);
    for (let i = 0; i < 6; i++) t.serverSends({ type: 'execute', id: 'q' + i, code: `__devtool.inspect('#card-${i}')` });
    expect(steps(t)).toEqual(['Inspecting #card-2', 'Inspecting #card-3', 'Inspecting #card-4', 'Inspecting #card-5']);
    const more = t.root.querySelector('.__devtool-steps-more');
    expect(more.textContent).toBe('+2 earlier steps');
    more.click();
    expect(steps(t)).toHaveLength(6);
  });

  it('hovering a step rings the element it names on the page; clicking reveals it', async () => {
    const t = await boot();
    await logged(t);
    const calls = [];
    t.win.__devtoolKit.spotlight.show = (o) => { calls.push(o); return true; };
    t.win.__devtoolKit.spotlight.clear = () => calls.push('clear');
    t.serverSends({ type: 'execute', id: 'm1', code: "__devtool.getBox('.activity-wrap')" });
    const row = t.rows()[0].querySelector('.__devtool-step');
    expect(row.getAttribute('data-selector')).toBe('.activity-wrap');
    row.dispatchEvent(new t.win.MouseEvent('mouseenter'));
    row.dispatchEvent(new t.win.MouseEvent('mouseleave'));
    expect(calls[0]).toMatchObject({ selector: '.activity-wrap', label: 'AI is measuring .activity-wrap', tone: 'agent' });
    expect(calls[1]).toBe('clear');
  });

  it('the same check re-run with the problem at zero comes back as Verified, with before → after', async () => {
    const t = await boot();
    const id = await logged(t);
    const verified = [];
    t.win.__devtool_activity.on('check.verified', (ev) => verified.push(ev));
    t.serverSends({ type: 'execute', id: 'c1', code: MEASURE });
    t.serverSends({ type: 'exec_done', id: 'c1', ok: true, ms: 12, result: '{"items":[1200,450],"sum":1650,"total":2100,"diff":450}' });
    expect(t.root.querySelector('.__devtool-result')).toBeNull();
    t.serverSends({ type: 'execute', id: 'r1', code: RELOAD });
    t.serverSends({ type: 'execute', id: 'c2', code: MEASURE });
    t.serverSends({ type: 'exec_done', id: 'c2', ok: true, ms: 9, result: '{"items":[1200,450],"sum":1650,"total":1650,"diff":0}' });

    const card = t.root.querySelector('.__devtool-result');
    expect(card.getAttribute('data-verdict')).toBe('verified');
    expect(card.textContent).toContain('Verified on the page');
    const pairs = [...card.querySelectorAll('dt')].map((dt) => dt.textContent + ' ' + dt.nextSibling.textContent);
    expect(pairs).toEqual(['diff 450 → 0', 'total 2,100 → 1,650']);
    expect(t.rows()[0].querySelector('.__devtool-receipt').getAttribute('data-stage')).toBe('verified');
    expect(t.rows()[0].querySelector('.agnt-stepper').getAttribute('data-stage')).toBe('verified');
    expect(t.rows()[0].querySelector('.agnt-step-detail').textContent).toBe('Verified · diff 450 → 0');
    expect(verified).toHaveLength(1);
    expect(verified[0]).toMatchObject({ ref: id, measure: 'diff 450 → 0' });
  });

  it('a re-check that still fails, a thrown exec, a truncated or unknown result never verify', async () => {
    const t = await boot();
    await logged(t);
    t.serverSends({ type: 'execute', id: 'd1', code: 'JSON.stringify(__devtool.diagnoseLayoutIssues())' });
    t.serverSends({ type: 'exec_done', id: 'd1', ok: true, ms: 40, result: '{"count":5}' });
    expect(steps(t)[0]).toBe('Diagnosed the layout · 5 found');
    t.serverSends({ type: 'exec_done', id: 'nobody', ok: true, result: '{"count":0}' });
    t.serverSends({ type: 'execute', id: 'd2', code: 'JSON.stringify(__devtool.diagnoseLayoutIssues())' });
    t.serverSends({ type: 'exec_done', id: 'd2', ok: true, result: '{"count":0', truncated: true });
    expect(t.root.querySelector('.__devtool-result')).toBeNull();
    t.serverSends({ type: 'execute', id: 'd3', code: 'JSON.stringify(__devtool.diagnoseLayoutIssues())' });
    t.serverSends({ type: 'exec_done', id: 'd3', ok: false, error: 'TypeError', result: '' });
    expect(t.root.querySelector('.__devtool-result')).toBeNull();
    expect(steps(t)[2]).toContain('threw an error');
    t.serverSends({ type: 'execute', id: 'd4', code: 'JSON.stringify(__devtool.diagnoseLayoutIssues())' });
    t.serverSends({ type: 'exec_done', id: 'd4', ok: true, result: '{"count":2}' });
    const card = t.root.querySelector('.__devtool-result');
    expect(card.getAttribute('data-verdict')).toBe('changed');
    expect(card.textContent).toContain('Re-checked · still failing');
    expect(t.rows()[0].querySelector('.__devtool-receipt').getAttribute('data-stage')).not.toBe('verified');
  });

  // Runs the same check once per answer and returns the last result card.
  async function recheck(answers) {
    const t = await boot();
    const events = [];
    for (const kind of ['check.failed', 'check.verified']) t.win.__devtool_activity.on(kind, (ev) => events.push([kind, ev.detail]));
    await logged(t);
    answers.forEach((value, i) => {
      t.serverSends({ type: 'execute', id: 'k' + i, code: MEASURE });
      t.serverSends({ type: 'exec_done', id: 'k' + i, ok: true, result: JSON.stringify(value) });
    });
    const card = t.root.querySelector('.__devtool-result');
    const stage = t.rows()[0].querySelector('.__devtool-receipt').getAttribute('data-stage');
    return { t, card, events, stage, verdict: card.getAttribute('data-verdict') };
  }

  it.each([
    [{ overflowCount: 5 }, { overflowCount: 0 }],
    [{ totalIssues: 4, scanned: 90 }, { totalIssues: 0, scanned: 91 }],
    [{ contrast_failures: 2 }, { contrast_failures: 0 }],
    [{ brokenImages: ['a.png'] }, { brokenImages: [] }],
  ])('reads a problem count under a longer name: %j to %j is verified', async (before, after) => {
    const r = await recheck([before, after]);
    expect(r.verdict).toBe('verified');
    expect(r.events).toEqual([['check.verified', 'Re-checked on /page']]);
    expect((await recheck([after, before])).card.textContent).toContain('still failing');
  });

  it.each([
    [{ overlaps: 5 }, { overlaps: 0 }],
    [{ rowCount: 12 }, { rowCount: 0 }],
    [{ errorsFixed: 0 }, { errorsFixed: 3 }],
    [{ maxErrors: 5 }, { maxErrors: 0 }],
    // The count is gone from the second answer, so nothing measured it again.
    [{ issues: 5, cards: 2 }, { cards: 2 }],
  ])('claims neither a fix nor a failure when it cannot read the count: %j to %j', async (before, after) => {
    const r = await recheck([before, after]);
    expect(r.verdict).toBe('unknown');
    expect(r.card.textContent).toContain('Re-checked · could not compare');
    expect(r.card.textContent).not.toMatch(/still failing|no change/i);
    expect(r.events).toEqual([]);
    expect(r.stage).not.toBe('verified');
  });

  it('reports no failure for an unchanged answer without a problem in it', async () => {
    const same = await recheck([{ width: 40 }, { width: 40 }]);
    expect(same.verdict).toBe('unchanged');
    expect(same.events).toEqual([]);
    expect((await recheck([{ issues: 3 }, { issues: 3 }])).events).toEqual([['check.failed', 'No change on re-check']]);
  });

  const longName = 'missingAlternativeTextOnProductImages';
  const manyCounts = (last) => Object.assign({ issues: last ? 0 : 5 },
    ...Array.from({ length: 12 }, (_, i) => ({ ['errors' + 'ABCDEFGHIJKL'[i]]: 0 })), { brokenImages: 3 });
  it.each([
    ['another count did not move', { issues: 5, errors: 2 }, { issues: 0, errors: 2 }, 'errors 2'],
    ['another count only went down', { issues: 5, errors: 4 }, { issues: 0, errors: 2 }, null],
    ['a flag still says no', { issues: 5, ok: false }, { issues: 0, ok: false }, 'ok false'],
    ['a flag passed but a count remains', { passed: false, errors: 2 }, { passed: true, errors: 2 }, 'errors 2'],
    ['the count left has a long name', { issues: 5, [longName]: 3 }, { issues: 0, [longName]: 3 }, longName + ' 3'],
    ['the count left comes after twelve others', manyCounts(false), manyCounts(true), 'brokenImages 3'],
    ['the count left is a small fraction', { issues: 5, diff: 0.003 }, { issues: 0, diff: 0.003 }, 'diff 0.003'],
  ])('is not Verified while a problem is left: %s', async (_name, before, after, left) => {
    const r = await recheck([before, after]);
    expect(r.verdict).toBe('changed');
    expect(r.stage).not.toBe('verified');
    expect(r.card.textContent).toContain('Re-checked · still failing');
    expect(r.card.textContent).toContain('Better than before.');
    if (left) expect(r.card.textContent).toContain('Left to fix: ' + left + '.');
    else expect(r.card.textContent).not.toContain('Left to fix');
    expect(r.events.map((e) => e[0])).toEqual(['check.failed']);
  });

  it('does not call a re-check better when a count rose', async () => {
    const r = await recheck([{ issues: 5, errors: 0 }, { issues: 0, errors: 1 }]);
    expect(r.verdict).toBe('changed');
    expect(r.card.textContent).not.toContain('Better than before');
  });

  it('is not Verified when a count is gone from the second answer', async () => {
    const r = await recheck([{ issues: 5, errors: 3 }, { issues: 0 }]);
    expect(r.verdict).toBe('unknown');
    expect(r.stage).not.toBe('verified');
    expect(r.events).toEqual([]);
  });

  it('becomes Verified once the last count reaches zero', async () => {
    const r = await recheck([{ issues: 5, errors: 2 }, { issues: 0, errors: 2 }, { issues: 0, errors: 0 }]);
    expect(r.verdict).toBe('verified');
    expect(r.events.map((e) => e[0])).toEqual(['check.failed', 'check.verified']);
    expect(r.card.textContent).toContain('errors2 → 0');
  });

  it('a later run of the same check replaces the result it had', async () => {
    const fixed = await recheck([{ issues: 5 }, { issues: 2 }, { issues: 0 }]);
    expect(fixed.verdict).toBe('verified');
    expect(fixed.stage).toBe('verified');
    expect(fixed.card.textContent).toContain('2 → 0');
    expect((await recheck([{ issues: 5 }, { issues: 0 }, { issues: 0 }])).verdict).toBe('verified');
  });

  it('a message no agent reads gets a connect hint after a while; a read removes it', async () => {
    const hintTimers = [];
    const t = await boot({
      before: (win) => {
        const prev = win.setTimeout;
        win.setTimeout = (fn, ms, ...rest) => (ms === 8050 ? (hintTimers.push(fn), 0) : prev(fn, ms, ...rest));
      },
    });
    const id = await logged(t);
    expect(t.root.querySelector('.__devtool-thread-hint')).toBeNull();
    const realNow = t.win.Date.now.bind(t.win.Date);
    t.win.Date.now = () => realNow() + 9000;
    hintTimers.forEach((fn) => fn());
    const hint = t.root.querySelector('.__devtool-thread-hint');
    expect(hint.textContent).toContain('Your AI has not read this yet');
    expect(hint.textContent).toContain('agnt run claude');
    t.serverSends({ type: 'panel_read', client_ids: [id] });
    expect(t.root.querySelector('.__devtool-thread-hint')).toBeNull();
  });

  it('Clear offers Undo and keeps the draft', async () => {
    const t = await boot();
    t.send('one');
    t.textarea().value = 'a draft';
    t.root.querySelector('.__devtool-thread-clear').click();
    expect(t.rows()).toHaveLength(0);
    const undo = t.root.querySelector('.__devtool-thread-undo');
    expect(undo.textContent).toContain('Panel history cleared');
    undo.querySelector('button').click();
    expect(t.rows()).toHaveLength(1);
    expect(t.textarea().value).toBe('a draft');
  });
});
