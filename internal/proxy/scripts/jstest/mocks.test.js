// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const LIST = {
  services: [{ title: 'Stripe', url: 'http://127.0.0.1:4001', webhook: 'http://localhost:3000/hook' }],
  calls: [
    { id: 'call-2', service: 'stripe', method: 'POST', path: '/v1/tax/calculations', status: 501, supported: false },
    { id: 'call-1', service: 'stripe', method: 'POST', path: '/v1/customers', status: 200, supported: true, replayed: true },
  ],
  deliveries: [{ service: 'stripe', type: 'customer.created', state: 'refused', status: 500, attempt: 2 }],
  report: { title: 'The same webhook arrives twice', result: 'failed', seed: 7, checks: [
    { name: 'No message is sent twice', result: 'failed', why: 'The customer gets two receipts.', saw: '2' },
    { name: 'Other', result: 'not_checked', why: 'No email mock.' }] },
};

async function panel(reply = { list: LIST }) {
  const rt = await loadIndicator({ role: 'chrome' });
  const sock = rt.sockets.find((s) => /__devtool_metrics/.test(s.url)) || rt.sockets[0];
  sock.open();
  const push = (f) => sock.onmessage({ data: JSON.stringify(f) });
  let seen = 0;
  const env = {
    ...rt, sock, push,
    tab: () => rt.root.querySelector('#__devtool-tab-mocks'),
    text: () => rt.root.querySelector('.agnt-mocks').textContent,
    async answer() {
      for (let i = 0; i < 3; i++) {
        await tick();
        const asked = sock.sent.filter((f) => f.type === 'mocks_request').slice(seen);
        seen += asked.length;
        for (const { data } of asked) {
          const r = reply[data.action];
          push({ type: 'mocks_response', request_id: data.request_id, ...(r instanceof Error ? { error: r.message } : { result: r }) });
        }
      }
      await tick();
    },
  };
  push({ type: 'mocks_state', payload: { active: true, calls: 2, unsupported: 1 } });
  rt.internal.togglePanel(true);
  return env;
}

describe('the Mocks tab', () => {
  it('is there only while the project has mocks', async () => {
    const env = await panel();
    expect(env.tab().hidden).toBe(false);
    env.push({ type: 'mocks_state', payload: { active: false } });
    expect(env.tab().hidden).toBe(true);
  });

  it('shows calls, what is not supported, webhooks and the report', async () => {
    const env = await panel();
    env.tab().click();
    await env.answer();
    const text = env.text();
    expect(text).toContain('Mocks, not the real services');
    expect(text).toContain('the mock does not support this');
    expect(text).toContain('answered from the idempotency key');
    expect(text).toContain('refused 500 (attempt 2)');
    expect(text).toContain('Wrong: No message is sent twice');
    expect(text).toContain('Not checked: Other');
  });

  it('shows a call\'s text as text', async () => {
    const env = await panel({ list: LIST, get: { request: '<img src=x onerror=alert(1)>', response: '{}' } });
    env.tab().click();
    await env.answer();
    env.root.querySelector('[data-id="call-1"]').click();
    await env.answer();
    expect(env.text()).toContain('<img src=x onerror=alert(1)>');
    expect(env.root.querySelector('.agnt-mocks img')).toBe(null);
  });

  it('says when the list cannot be read', async () => {
    const env = await panel({ list: new Error('gone') });
    env.tab().click();
    await env.answer();
    expect(env.text()).toContain('could not be read: gone');
  });
});
