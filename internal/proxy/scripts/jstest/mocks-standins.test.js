// The browser stand-ins in internal/mocks/web, as shipped. The Stripe one is
// also run against the real mock and the official loader in
// internal/mocks/sdktest.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (n) => readFileSync(join(HERE, '../../../mocks/web', `${n}.js`), 'utf8');
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };
let calls;

beforeEach(() => {
  document.body.innerHTML = '<div id="here"></div>';
  calls = [];
  window.fetch = globalThis.fetch = vi.fn(async (url, o) => { calls.push({ url, body: o && o.body ? o.body.toString() : '' }); return { ok: true, status: 200, text: async () => '{"id":"pm_1"}' }; });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  (0, eval)(source('paypal'));
  (0, eval)(source('stripe'));
});

async function press(options, choice) {
  await window.paypal.Buttons(options).render('#here');
  document.querySelector('[data-agnt-mock=paypal-buttons]').shadowRoot.querySelector('button').click();
  await settle();
  const win = document.querySelector('[data-agnt-mock=paypal-window]');
  if (win && choice) {
    expect(win.shadowRoot.textContent).toContain('agnt mock');
    [...win.shadowRoot.querySelectorAll('button')].find((b) => b.textContent === choice).click();
    await settle();
  }
  return win;
}

describe('the PayPal stand-in', () => {
  it('approves the app\'s order', async () => {
    const onApprove = vi.fn(), onCancel = vi.fn();
    await press({ createOrder: async () => 'ORDER1', onApprove, onCancel }, 'Approve');
    expect(calls).toEqual([{ url: '/__devtool_mocks/paypal/checkoutnow?token=ORDER1', body: 'do=approve' }]);
    expect(onApprove.mock.calls[0][0].orderID).toBe('ORDER1');
    expect(onCancel).not.toHaveBeenCalled();
    expect(() => onApprove.mock.calls[0][1].order.capture()).toThrow(/not supported/);
  });

  it('cancels', async () => {
    const onApprove = vi.fn(), onCancel = vi.fn();
    await press({ createOrder: () => 'ORDER2', onApprove, onCancel }, 'Cancel');
    expect(calls[0].body).toBe('do=cancel');
    expect(onCancel).toHaveBeenCalledWith({ orderID: 'ORDER2' }, {});
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('gives a failed createOrder to onError and opens no window', async () => {
    const onError = vi.fn();
    expect(await press({ createOrder: () => Promise.reject(new Error('down')), onError })).toBe(null);
    expect(onError.mock.calls[0][0].message).toBe('down');
  });

  it('names what it does not do', () => {
    expect(() => window.paypal.Buttons({ createSubscription() {} })).toThrow(/createSubscription.*not supported/);
    expect(() => window.paypal.CardFields()).toThrow(/CardFields.*not supported/);
  });
});

describe('the Stripe.js stand-in', () => {
  it('refuses live keys and names what it does not do', () => {
    expect(() => window.Stripe('pk_live_abc')).toThrow(/live key/);
    expect(() => window.Stripe('')).toThrow(/publishable test key/);
    const s = window.Stripe('pk_test_abc');
    expect(() => s.createToken()).toThrow(/createToken.*not supported/);
    expect(() => s.elements().create('iban')).toThrow(/iban.*not supported/);
  });

  it('is labelled, and stops at incomplete fields', async () => {
    const s = window.Stripe('pk_test_abc');
    const elements = s.elements({ clientSecret: 'pi_1_secret_x' });
    elements.create('payment').mount('#here');
    expect(document.querySelector('#here [data-agnt-mock]').shadowRoot.textContent).toContain('agnt mock');
    const r = await s.confirmPayment({ elements, redirect: 'if_required' });
    expect(r.error.code).toBe('incomplete_number');
    expect(calls).toEqual([]);
  });
});
