// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
//
// api_initiator (api-tracker.js): for each of the app's own same-origin
// fetch/XHR calls, the content frame tells the proxy which control the user
// last acted on and which app code made the call, so a security finding can
// name both. The proxy keeps a frame only from a trusted connection (Go side,
// internal/proxy/secaudit_initiators.go); these cases pin the page side:
// content frame only, once per method+path per load, never for the audit's
// own probe-labelled calls, never cross-origin or for an agnt route, and never
// an input's value as a label. Every positive has a near-miss negative.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot({ name, role, url = 'http://proxy.test/shop', html = '' } = {}) {
  rt = loadModules(['frames', 'core', 'api-tracker'], {
    url,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      if (name !== undefined) win.name = name;
      if (role) win.__devtool_role = role;
      win.document.body.innerHTML = html;
      win.fetch = function () { return Promise.resolve({ status: 200, ok: true, statusText: 'OK', clone() { return this; }, text: () => Promise.resolve('') }); };
      win.XMLHttpRequest = class {
        constructor() { this.headers = {}; }
        open(m, u) { this.method = m; this.url = u; }
        setRequestHeader(k, v) { this.headers[k] = v; }
        addEventListener() {}
        send() {}
      };
    },
  });
  expect(rt.errors).toEqual({});
  rt.sockets[0].open();
  return { win: rt.window, sock: rt.sockets[0] };
}
const initiators = (sock) => sock.sent.filter((m) => m && m.type === 'api_initiator').map((m) => m.data);

const SHOP = `<form id="checkout"><input name="coupon" placeholder="Coupon code">
  <button id="place" type="button"><span>Place order</span></button></form>`;

describe('api_initiator from the content frame', () => {
  it('names the clicked control, its visible label and the calling code', async () => {
    const { win, sock } = boot({ html: SHOP });
    // A Chrome-shaped stack as the page realm sees it (vitest's own frames
    // carry no URL scheme, so the real one would point into the runner).
    const RealError = win.Error;
    win.Error = function () { return { stack: 'Error\n    at window.fetch (http://proxy.test/__devtool/inject.0f3a.js:812:19)\n    at placeOrder (http://proxy.test/src/api.ts?t=1734200000000:12:3)' }; };
    win.document.querySelector('#place span').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    try { await win.fetch('/api/orders?draft=1', { method: 'POST' }); } finally { win.Error = RealError; }
    const got = initiators(sock);
    expect(got).toHaveLength(1);
    expect(got[0]).toEqual({ method: 'POST', url: '/api/orders', control: got[0].control, label: 'Place order', call_site: '/src/api.ts:12:3' });
    expect(got[0].control).toContain('place'); // the button, not the inner span
  });

  it('sends once per method+path per load, whatever the query', async () => {
    const { win, sock } = boot({ html: SHOP });
    // A fresh click before each call makes every call reportable, so only the
    // dedupe can suppress the repeat.
    const click = () => win.document.getElementById('place').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    click(); await win.fetch('/api/cart?x=1');
    click(); await win.fetch('/api/cart?x=2');
    click(); await win.fetch('/api/cart', { method: 'DELETE' });
    expect(initiators(sock).map((d) => d.method + ' ' + d.url)).toEqual(['GET /api/cart', 'DELETE /api/cart']);
  });

  it('reports an XHR with its method', () => {
    const { win, sock } = boot({ html: SHOP });
    win.document.getElementById('place').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    const x = new win.XMLHttpRequest(); x.open('put', '/api/orders/7'); x.send();
    expect(initiators(sock)).toMatchObject([{ method: 'PUT', url: '/api/orders/7', label: 'Place order' }]);
  });

  it('labels an input by placeholder or name, never by what the user typed', async () => {
    const { win, sock } = boot({ html: SHOP });
    const input = win.document.querySelector('input[name=coupon]');
    input.value = 'SECRET-COUPON-42';
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await win.fetch('/api/coupon');
    const [d] = initiators(sock);
    expect(d.label).toBe('Coupon code');
    expect(JSON.stringify(d)).not.toContain('SECRET-COUPON-42');
  });

  it('near miss: an action older than the window is not the initiator', async () => {
    const { win, sock } = boot({ html: SHOP });
    const realNow = win.Date.now;
    const t0 = realNow.call(win.Date);
    win.Date.now = () => t0;
    win.document.getElementById('place').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    win.Date.now = () => t0 + 1501;
    await win.fetch('/api/later');
    win.Date.now = realNow;
    const [d] = initiators(sock);
    expect(d.control).toBe('');
    expect(d.label).toBe('');
    expect(d.call_site).not.toBe(''); // still attributable to code
  });

  it('near miss: a keydown other than Enter is not an action', async () => {
    const { win, sock } = boot({ html: SHOP });
    win.document.querySelector('input').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    await win.fetch('/api/typeahead');
    expect(initiators(sock)[0].control).toBe('');
  });

  it('near miss: cross-origin calls and agnt routes are not reported', async () => {
    const { win, sock } = boot({ html: SHOP });
    await win.fetch('https://api.thirdparty.test/v1/me');
    await win.fetch('/__devtool/inject.abc.js');
    await win.fetch('/__agnt/status');
    expect(initiators(sock)).toEqual([]);
  });

  it('near miss: the audit\'s own probe-labelled frame reports nothing', async () => {
    const { win, sock } = boot({ html: SHOP, name: 'agnt-secaudit:r4nd0m-n0nce-1234' });
    win.document.getElementById('place').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await win.fetch('/api/orders');
    expect(initiators(sock)).toEqual([]);
  });

  it('near miss: the chrome shell reports nothing (its calls are agnt\'s own)', async () => {
    const { win, sock } = boot({ html: SHOP, role: 'chrome' });
    win.document.getElementById('place').dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
    await win.fetch('/api/orders');
    expect(initiators(sock)).toEqual([]);
  });
});

describe('call site: the first stack frame outside agnt', () => {
  it('skips agnt frames and drops the query', () => {
    const { win } = boot();
    const stack = [
      'Error',
      '    at window.fetch (http://proxy.test/__devtool/inject.0f3a.js:812:19)',
      '    at noteInitiator (http://proxy.test/__devtool/inject.0f3a.js:140:5)',
      '    at placeOrder (http://proxy.test/src/api.ts?t=1734200000000:12:3)',
      '    at HTMLButtonElement.onclick (http://proxy.test/src/App.tsx:40:9)',
    ].join('\n');
    expect(win.__devtool_api._callSiteFrom(stack, 'http://proxy.test')).toBe('/src/api.ts:12:3');
  });

  it('keeps the origin of a cross-origin frame (Firefox format too)', () => {
    const { win } = boot();
    expect(win.__devtool_api._callSiteFrom('get@https://cdn.lib.test/axios.min.js?v=1:2:4410', 'http://proxy.test'))
      .toBe('https://cdn.lib.test/axios.min.js:2:4410');
  });

  it('near miss: a stack of only agnt frames has no call site', () => {
    const { win } = boot();
    expect(win.__devtool_api._callSiteFrom('Error\n    at x (http://proxy.test/__devtool/inject.1.js:1:1)', 'http://proxy.test')).toBe('');
  });
});
