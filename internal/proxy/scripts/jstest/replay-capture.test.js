// @vitest-environment node
// api-tracker.js replay capture: while a replaytest recording has written an
// unexpired __agnt_replay_capture key, every cross-origin response the page can
// read is reported as a replay_capture frame. The proxy already logs
// same-origin traffic, so those calls are never sent.

import { createHash, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, wait } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = 'http://proxy.test/app/';
const flush = async () => { for (let i = 0; i < 5; i++) await wait(); };

function response({ status = 200, body = '{"ok":true}', type = 'cors', contentType = 'application/json' } = {}) {
  const r = {
    status, ok: status >= 200 && status < 300, statusText: '', type,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    bodyUsed: false,
    text() { r.bodyUsed = true; return Promise.resolve(body); },
    clone() { return new Response(body); },
  };
  return r;
}

// boot loads frames + api-tracker with a stubbed core.send that records every
// frame, and a native fetch that answers with the response the test builds.
function boot({ capture = Date.now() + 60_000, answer = () => response(), xhr = false } = {}) {
  const frames = [];
  let sent;
  // Resolves with the first replay_capture frame. The body signature is hashed
  // on a worker thread, so counting ticks is not enough to see it.
  const captured = new Promise((resolve) => { sent = resolve; });
  rt = loadModules(['frames', 'api-tracker'], {
    url: PAGE,
    before: (win) => {
      Object.defineProperty(win, 'crypto', { value: webcrypto, configurable: true });
      win.TextEncoder = TextEncoder;
      win.TextDecoder = TextDecoder;
      win.__devtool_core = { send: (type, data) => { frames.push({ type, data }); if (type === 'replay_capture') sent(); return true; } };
      if (capture !== null) win.localStorage.setItem('__agnt_replay_capture', String(capture));
      win.fetch = (input, init) => Promise.resolve(answer(input, init));
      if (xhr) {
        class FakeXHR extends win.EventTarget {
          constructor() { super(); this.responseType = ''; this.headers = {}; }
          open(method, url) { this.status = 0; this.url = url; }
          send() {}
          getResponseHeader(k) { return this.headers[k.toLowerCase()] || null; }
          finish(status, body, contentType) {
            this.status = status;
            this.responseText = body;
            this.headers['content-type'] = contentType;
            this.dispatchEvent(new win.Event('loadend'));
          }
        }
        win.XMLHttpRequest = FakeXHR;
      }
    },
  });
  expect(rt.errors).toEqual({});
  const captures = () => frames.filter((f) => f.type === 'replay_capture').map((f) => f.data);
  return { win: rt.window, captures, captured };
}

const sig = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

describe('replay capture of cross-origin fetch', () => {
  it('reports a cross-origin response with its body, status, type and request signature', async () => {
    const { win, captures, captured } = boot({ answer: () => response({ status: 201, body: '{"id":7}' }) });
    await win.fetch('https://pay.example/v1/charges?currency=usd', { method: 'post', body: '{"amount":5}' });
    await captured;
    await flush();
    expect(captures()).toEqual([{
      method: 'POST',
      url: 'https://pay.example/v1/charges?currency=usd',
      status: 201,
      content_type: 'application/json',
      body: '{"id":7}',
      truncated: false,
      request_body_sig: sig('{"amount":5}'),
    }]);
  });

  it('leaves the body for the page to read', async () => {
    const { win } = boot({ answer: () => response({ body: '{"n":1}' }) });
    const r = await win.fetch('https://api.other.test/items');
    expect(await r.text()).toBe('{"n":1}');
  });

  it('never sends a same-origin call: the proxy logs those itself', async () => {
    const { win, captures } = boot();
    await win.fetch('/api/items');
    await win.fetch('http://proxy.test/api/other');
    await flush();
    expect(captures()).toEqual([]);
  });

  it('sends nothing when no recording set the key', async () => {
    const { win, captures } = boot({ capture: null });
    await win.fetch('https://api.other.test/items');
    await flush();
    expect(captures()).toEqual([]);
  });

  it('sends nothing once the recording window has expired', async () => {
    const { win, captures } = boot({ capture: Date.now() - 1 });
    await win.fetch('https://api.other.test/items');
    await flush();
    expect(captures()).toEqual([]);
  });

  it('counts an opaque response instead of inventing a body for it', async () => {
    const { win, captures } = boot({ answer: () => response({ type: 'opaque', status: 0, body: '' }) });
    await win.fetch('https://cdn.other.test/pixel', { mode: 'no-cors' });
    await flush();
    expect(captures()).toEqual([]);
    expect(win.__devtool_api.replayCaptureStats()).toMatchObject({ on: true, sent: 0, opaque: 1 });
  });

  it('shares a bounded prefix of an open error stream and cancels the clone', async () => {
    const cancel = vi.fn();
    const r = response({ status: 500 });
    r.clone = vi.fn(() => new Response(new ReadableStream({
      start(c) { c.enqueue(new Uint8Array(32769).fill(120)); },
      cancel,
    })));
    const { win, captures, captured } = boot({ answer: () => r });
    await win.fetch('https://api.other.test/fail');
    await captured;
    await flush();
    expect(cancel).toHaveBeenCalledOnce();
    expect(r.clone).toHaveBeenCalledOnce();
    expect(captures()[0]).toMatchObject({ body: 'x'.repeat(32768), truncated: true });
    expect(win.__devtool_api.getCalls()[0].responseBody).toBe('x'.repeat(1024));
  });

  it('cuts a body past 32KB and says so', async () => {
    const big = 'x'.repeat(32 * 1024 + 10);
    const { win, captures, captured } = boot({ answer: () => response({ body: big, contentType: 'text/plain' }) });
    await win.fetch('https://api.other.test/big');
    await captured;
    await flush();
    expect(captures()[0].body.length).toBe(32 * 1024);
    expect(captures()[0].truncated).toBe(true);
  });
});

describe('replay capture of cross-origin XHR', () => {
  it('reports the response text and the request body signature', async () => {
    const { win, captures, captured } = boot({ xhr: true });
    const x = new win.XMLHttpRequest();
    x.open('PUT', 'https://api.other.test/cart/3');
    x.send('{"qty":2}');
    x.finish(200, '{"qty":2}', 'application/json');
    await captured;
    await flush();
    expect(captures()).toEqual([{
      method: 'PUT',
      url: 'https://api.other.test/cart/3',
      status: 200,
      content_type: 'application/json',
      body: '{"qty":2}',
      truncated: false,
      request_body_sig: sig('{"qty":2}'),
    }]);
  });

  it('skips a status-0 XHR (refused CORS read or network failure)', async () => {
    const { win, captures } = boot({ xhr: true });
    const x = new win.XMLHttpRequest();
    x.open('GET', 'https://api.other.test/x');
    x.send();
    x.finish(0, '', '');
    await flush();
    expect(captures()).toEqual([]);
  });
});
