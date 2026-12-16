// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// The security baseline's re-exercise frame is named "agnt-secaudit:<nonce>"
// (audit-security-signin.js). Inside it — and only inside it — the bundle
// labels the frame's traffic with the run nonce so the proxy faults just these
// requests and keeps whatever the app does under the fault out of incidents:
//   - core.send adds data.probe to `error` and `custom_log` frames;
//   - api-tracker adds X-Agnt-Security-Probe to SAME-ORIGIN fetch/XHR only.
// Every positive has a near-miss negative (no name, malformed name, other
// frame types, cross-origin requests).

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

const NONCE = 'r4nd0m-n0nce-1234';
let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function bootCore(name) {
  rt = loadModules(['frames', 'core'], {
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      if (name !== undefined) win.name = name;
    },
  });
  expect(rt.errors).toEqual({});
  rt.sockets[0].open();
  return { win: rt.window, sock: rt.sockets[0] };
}
function framesOf(sock, type) { return sock.sent.filter((m) => m && m.type === type); }

describe('core.send labels error/custom_log frames in the probe frame', () => {
  it('adds data.probe to error and custom_log frames', () => {
    const { win, sock } = bootCore('agnt-secaudit:' + NONCE);
    expect(win.__devtool_core.probeLabel()).toBe(NONCE);
    win.__devtool_core.send('error', { message: 'boom' });
    win.__devtool_core.send('custom_log', { level: 'warn', message: 'hi' });
    expect(framesOf(sock, 'error').at(-1).data.probe).toBe(NONCE);
    expect(framesOf(sock, 'custom_log').at(-1).data.probe).toBe(NONCE);
  });

  it('does not label other frame types', () => {
    const { win, sock } = bootCore('agnt-secaudit:' + NONCE);
    win.__devtool_core.send('interactions', { events: [] });
    expect(sock.sent.filter((m) => m.type === 'interactions').at(-1).data.probe).toBeUndefined();
  });

  it('does not mutate the caller\'s data object', () => {
    const { win } = bootCore('agnt-secaudit:' + NONCE);
    const data = { message: 'boom' };
    win.__devtool_core.send('error', data);
    expect(data.probe).toBeUndefined();
  });

  it('keeps the label when the app renames its window after load', () => {
    const { win, sock } = bootCore('agnt-secaudit:' + NONCE);
    win.name = 'app-renamed-me';
    win.__devtool_core.send('error', { message: 'boom' });
    expect(framesOf(sock, 'error').at(-1).data.probe).toBe(NONCE);
  });

  it('near miss: an ordinary page (no name) never labels', () => {
    const { win, sock } = bootCore();
    expect(win.__devtool_core.probeLabel()).toBe('');
    win.__devtool_core.send('error', { message: 'boom' });
    expect(framesOf(sock, 'error').at(-1).data.probe).toBeUndefined();
  });

  it('near miss: a malformed or look-alike name never labels', () => {
    for (const name of ['agnt-secaudit:', 'agnt-secaudit:short', 'xagnt-secaudit:' + NONCE, 'agnt-secaudit:' + NONCE + ' x', 'agnt-secaudit:<script>']) {
      const { win } = bootCore(name);
      expect(win.__devtool_core.probeLabel(), name).toBe('');
      rt.close(); rt = null;
    }
  });
});

// api-tracker with a stubbed native fetch and XHR that record what they got.
function bootTracker(name, url = 'http://proxy.test/dashboard') {
  const fetches = [];
  const xhrs = [];
  rt = loadModules(['frames', 'core', 'api-tracker'], {
    url,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      if (name !== undefined) win.name = name;
      win.fetch = function (...args) { fetches.push(args); return Promise.resolve({ status: 200, ok: true, statusText: 'OK', clone() { return this; }, text: () => Promise.resolve('') }); };
      win.XMLHttpRequest = class {
        constructor() { this.headers = {}; xhrs.push(this); }
        open(m, u) { this.method = m; this.url = u; }
        setRequestHeader(k, v) { this.headers[k] = v; }
        addEventListener() {}
        send() { this.sentAt = true; }
      };
    },
  });
  expect(rt.errors).toEqual({});
  return { win: rt.window, fetches, xhrs };
}
function headerOf(args) {
  const init = args[1];
  if (!init || !init.headers) return null;
  return typeof init.headers.get === 'function' ? init.headers.get('X-Agnt-Security-Probe') : init.headers['X-Agnt-Security-Probe'];
}

describe('api-tracker labels same-origin fetch/XHR in the probe frame', () => {
  it('adds the probe header to a same-origin fetch, keeping the page\'s headers', async () => {
    const { win, fetches } = bootTracker('agnt-secaudit:' + NONCE);
    await win.fetch('/api/session', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    expect(headerOf(fetches[0])).toBe(NONCE);
    expect(fetches[0][1].headers.get('Accept')).toBe('application/json');
    expect(fetches[0][1].credentials).toBe('same-origin');
  });

  it('near miss: a cross-origin fetch is passed through untouched', async () => {
    const { win, fetches } = bootTracker('agnt-secaudit:' + NONCE);
    const init = { headers: { Accept: 'application/json' } };
    await win.fetch('https://api.thirdparty.test/v1/me', init);
    expect(fetches[0][1]).toBe(init); // the page's own object, no header added
  });

  it('near miss: outside the probe frame a same-origin fetch is untouched', async () => {
    const { win, fetches } = bootTracker();
    await win.fetch('/api/session');
    expect(fetches[0]).toEqual(['/api/session']);
  });

  it('labels a same-origin XHR and leaves a cross-origin one alone', () => {
    const { win, xhrs } = bootTracker('agnt-secaudit:' + NONCE);
    const a = new win.XMLHttpRequest(); a.open('GET', '/api/session'); a.send();
    const b = new win.XMLHttpRequest(); b.open('GET', 'https://cdn.thirdparty.test/x.json'); b.send();
    expect(xhrs[0].headers['X-Agnt-Security-Probe']).toBe(NONCE);
    expect(xhrs[1].headers['X-Agnt-Security-Probe']).toBeUndefined();
  });
});

// A GraphQL app sends every operation to one URL; the frame names the
// operation so the run's fault can single out the session query.
describe('api-tracker names the GraphQL operation in the probe frame', () => {
  const body = JSON.stringify({ operationName: 'Me', query: 'query Me { me { id } }' });
  it('adds the operation header to a labelled same-origin GraphQL POST and records the operation', async () => {
    const { win, fetches } = bootTracker('agnt-secaudit:' + NONCE);
    await win.fetch('/graphql', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
    expect(fetches[0][1].headers.get('X-Agnt-Security-Probe-Op')).toBe('Me');
    await new Promise((r) => setTimeout(r, 0));
    const call = win.__devtool_api.getCalls().at(-1);
    expect(call.graphql).toEqual({ operation: 'Me', kind: 'query', field: 'me' });
  });

  it('labels an XHR GraphQL body with the operation named in the query when operationName is absent', () => {
    const { win, xhrs } = bootTracker('agnt-secaudit:' + NONCE);
    const x = new win.XMLHttpRequest(); x.open('POST', '/graphql'); x.send(JSON.stringify({ query: 'query Viewer { viewer { id } }' }));
    expect(xhrs[0].headers['X-Agnt-Security-Probe-Op']).toBe('Viewer');
  });

  it('near miss: no operation header outside the probe frame or for a non-GraphQL body', async () => {
    const plain = bootTracker();
    const init = { method: 'POST', body };
    await plain.win.fetch('/graphql', init);
    expect(plain.fetches[0][1]).toBe(init);
    const framed = bootTracker('agnt-secaudit:' + NONCE);
    await framed.win.fetch('/api/items', { method: 'POST', body: '{"name":"x"}' });
    expect(framed.fetches[0][1].headers.get('X-Agnt-Security-Probe-Op')).toBeNull();
  });

  it('graphqlOf reads unnamed queries, refuses batches and non-JSON', () => {
    const { win } = bootTracker();
    const g = win.__devtool_api._graphqlOf;
    expect(g(JSON.stringify({ query: '{ currentUser { id } }' }))).toEqual({ operation: '', kind: 'query', field: 'currentUser' });
    expect(g(JSON.stringify([{ query: 'query A { a }' }]))).toBeNull();
    expect(g('name=x')).toBeNull();
    expect(g(JSON.stringify({ operationName: 'bad name!', query: 'mutation Save { save }' }))).toEqual({ operation: 'Save', kind: 'mutation', field: 'save' });
  });
});

// The tracker never changes an ordinary page's requests: the native fetch/XHR
// receives the caller's exact objects (review_guards_test.go pins the code).
describe('ordinary pages: the caller\'s exact objects reach the native call', () => {
  function identityCase(name) {
    const { win, fetches } = bootTracker(name);
    // jsdom has no streams or Request; Node's are the real thing, and the
    // tracker only needs to pass them through.
    const ctl = new AbortController();
    const body = new ReadableStream({ start(c) { c.close(); } });
    const init = { method: 'POST', body, signal: ctl.signal, duplex: 'half', headers: { 'X-App': '1' } };
    const req = new Request('http://proxy.test/api/upload', { method: 'PUT' });
    win.fetch(req, init);
    return { fetches, req, init };
  }

  it('forwards a Request and an init (signal, body stream) by identity on an ordinary page', () => {
    const { fetches, req, init } = identityCase();
    expect(fetches).toHaveLength(1);
    expect(fetches[0]).toHaveLength(2);
    expect(fetches[0][0]).toBe(req);
    expect(fetches[0][1]).toBe(init);
    expect(fetches[0][1].signal).toBe(init.signal);
    expect(fetches[0][1].body).toBe(init.body);
    expect(fetches[0][1].headers).toBe(init.headers);
    expect(fetches[0][1].headers).toEqual({ 'X-App': '1' }); // no header added
  });

  it('near miss: in the probe frame a same-origin call gets a new init with the label (Request kept)', () => {
    const { fetches, req, init } = identityCase('agnt-secaudit:' + NONCE);
    expect(fetches[0][0]).toBe(req);
    expect(fetches[0][1]).not.toBe(init);
    expect(headerOf(fetches[0])).toBe(NONCE);
    expect(fetches[0][1].signal).toBe(init.signal);
    expect(fetches[0][1].body).toBe(init.body);
  });

  it('forwards an XHR\'s open/send arguments by identity and sets no header on an ordinary page', () => {
    const calls = [];
    rt = loadModules(['frames', 'core', 'api-tracker'], {
      url: 'http://proxy.test/dashboard',
      before: (win) => {
        for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
        win.XMLHttpRequest = class {
          constructor() { this.headers = {}; }
          open(...a) { calls.push(['open', ...a]); }
          setRequestHeader(k, v) { this.headers[k] = v; }
          addEventListener() {}
          send(...a) { calls.push(['send', ...a]); }
        };
      },
    });
    expect(rt.errors).toEqual({});
    const win = rt.window;
    const body = { sentinel: true };
    const x = new win.XMLHttpRequest();
    x.open('POST', '/api/upload', true);
    x.send(body);
    expect(calls).toEqual([['open', 'POST', '/api/upload', true], ['send', body]]);
    expect(calls[1][1]).toBe(body);
    expect(x.headers).toEqual({});
  });
});

