// @vitest-environment node
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { loadIndicator, loadModules } from './load-bundle.js';

const EMAIL = `<!doctype html><html><head><meta name="agnt-outbox" content="m1"><style>td{color:red}</style></head><body>
  <table class="order"><tr><td>Coat</td><td>80.00</td></tr><tr><td class="total">Totl  to
  pay</td><td>80.00</td></tr></table><p id="sign">Thanks, {{first_name}}</p></body></html>`;

const summary = (id, over = {}) => ({
  id, kind: 'email', source: 'smtp', received_at: '2026-12-14T10:00:00Z', from: 'shop@example.test', to: ['rae@example.test'],
  subject: 'Your order 1042', preview: 'Coat 80.00', has_html: true, unread: true, ...over,
});
const detail = (id, over = {}) => ({
  message: { ...summary(id), headers: [{ name: 'X-Evil', value: '<img src=x onerror=1>' }], size: 900, ...over },
  has_html: true, has_text: true, images: {}, view: '/x',
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const REPORT = {
  id: 'm1',
  summary: ['2 links: 1 ok, 0 with warnings, 1 broken or wrong, 0 not checked', 'compatibility: 2 features used; most unsupported in Outlook (Windows) (1)', 'spam: spam check unavailable: install SpamAssassin'],
  links: { links: [
    { kind: 'link', part: 'html', url: 'http://localhost:3000/verify', result: 'ok', status: 200 },
    { kind: 'link', part: 'html', url: 'http://localhost:3000/<img src=x onerror=alert(1)>', text: '<b>hi</b>', result: 'error', status: 404, problems: ['is broken: 404'] },
  ], notes: ['links point at a development address (localhost:3000)'] },
  compatibility: { data: 'caniemail.com data of 2026-09-16 (MIT)', not_checked: 'AMP and BIMI', clients: [
    { name: 'Outlook (Windows)', unsupported: 1, partial: 0, unsupported_features: ['display:flex'] },
    { name: 'Apple Mail (Mac)', unsupported: 0, partial: 0, unknown: 0 },
    { name: 'Outlook (Mac)', unsupported: 0, partial: 0, unknown: 1, unknown_features: ['display:flex'] },
    { name: 'Gmail (web)', unsupported: 0, partial: 1, partial_features: ['display:flex'] },
  ], features: [
    { title: 'display:flex', count: 3, url: 'https://www.caniemail.com/features/css-display-flex/', support: {
      'Apple Mail (Mac)': 'supported', 'Outlook (Windows)': 'not supported', 'Outlook (Mac)': 'not tested',
      'Gmail (web)': 'partly supported: as of 2019-02; <b>limited</b>',
    } },
    { title: '<img>', count: 1, url: 'https://www.caniemail.com.example.org/features/image/', support: {} },
  ] },
  spam: { available: false, reason: 'spam check unavailable: install SpamAssassin' },
};

async function panel(list = [summary('m1')]) {
  const rt = await loadIndicator({ role: 'chrome' });
  const sock = rt.sockets.find((s) => /__devtool_metrics/.test(s.url)) || rt.sockets[0];
  sock.open();
  let answered = 0;
  const env = {
    ...rt, sock, list, fail: {},
    push: (frame) => sock.onmessage({ data: JSON.stringify(frame) }),
    state: (over = {}) => env.push({ type: 'outbox_state', payload: { active: true, count: env.list.length, unread: 1, latest: env.list[0] && env.list[0].id, ...over } }),
    requests: (action) => sock.sent.filter((f) => f.type === 'outbox_request' && f.data.action === action).map((f) => f.data),
    async answer() {
      for (let i = 0; i < 4; i++) {
        await tick();
        const asked = sock.sent.filter((f) => f.type === 'outbox_request').slice(answered);
        answered += asked.length;
        for (const { data } of asked) {
          const result = { list: { messages: env.list, state: {} }, get: data.params && detail(data.params.id), notes: { message: 'x' }, clear: { cleared: 1 }, check: env.report || REPORT }[data.action];
          const error = env.fail[data.action];
          env.push({ type: 'outbox_response', request_id: data.request_id, ...(error ? { error } : { result }) });
        }
      }
    },
    tab: () => rt.root.querySelector('#__devtool-tab-outbox'),
    viewer: () => rt.root.querySelector('.agnt-outbox-viewer'),
    button: (label) => [...rt.root.querySelectorAll('.agnt-outbox-viewer button, .agnt-outbox button')].find((b) => b.textContent === label),
    // The frame does not load in jsdom: hand it the document and say so.
    loadFrame(frame, html = EMAIL) {
      const doc = new JSDOM(html, { url: 'http://proxy.test/view' }).window.document;
      for (const n of doc.querySelectorAll('*')) n.getBoundingClientRect = () => ({ left: 10, top: 20, width: 30, height: 40 });
      Object.defineProperty(frame, 'contentDocument', { value: doc, configurable: true });
      frame.dispatchEvent(new rt.win.Event('load'));
      return doc;
    },
    async open(id) {
      env.state();
      rt.internal.togglePanel(true);
      env.tab().click();
      await env.answer();
      rt.root.querySelector(`[data-id="${id}"]`).click();
      await env.answer();
      const frame = rt.root.querySelector('.agnt-outbox-frame');
      return { frame, doc: env.loadFrame(frame) };
    },
    click(doc, node) {
      doc.elementFromPoint = () => node;
      doc.caretRangeFromPoint = () => null;
      const layer = rt.root.querySelector('.agnt-outbox-layer');
      for (const type of ['pointerdown', 'pointerup']) {
        layer.dispatchEvent(new rt.win.MouseEvent(type, { clientX: 5, clientY: 5, bubbles: true }));
      }
    },
    write(i, text) {
      const field = rt.root.querySelectorAll('.agnt-outbox-field')[i];
      field.value = text;
      field.dispatchEvent(new rt.win.Event('input'));
    },
  };
  return env;
}

describe('Outbox tab', () => {
  it('exists only while the outbox is on, with the unread count', async () => {
    const p = await panel();
    expect(p.tab().hidden).toBe(true);
    p.internal.switchTab('outbox');
    expect(p.ind.state.activeTab).toBe('compose');
    p.state({ unread: 3 });
    expect(p.tab().hidden).toBe(false);
    expect(p.tab().querySelector('[data-badge]').textContent).toBe('3');
    p.tab().click();
    expect(p.ind.state.activeTab).toBe('outbox');
    p.push({ type: 'outbox_state', payload: { active: false } });
    expect(p.tab().hidden).toBe(true);
    expect(p.ind.state.activeTab).toBe('compose');
    p.close();
  });

  it('shows what the app sent as text, and says when it cannot be read', async () => {
    const p = await panel([summary('m1', { subject: '<img src=x onerror=alert(1)>', from: '<b>x</b>' })]);
    p.state();
    p.tab().click();
    await p.answer();
    const row = p.root.querySelector('.agnt-outbox-row');
    expect(row.querySelector('img, b')).toBe(null);
    expect(row.querySelector('.agnt-outbox-subject').textContent).toBe('<img src=x onerror=alert(1)>');
    p.fail.list = 'not allowed here';
    p.state();
    await p.answer();
    expect(p.root.querySelector('.agnt-outbox [role=alert]').textContent).toContain('not allowed here');
    p.close();
  });

  it('asks for the list only while it is showing', async () => {
    const p = await panel();
    p.state();
    await p.answer();
    expect(p.requests('list')).toHaveLength(0);
    p.close();
  });
});

describe('Outbox viewer', () => {
  it('frames the message with no way to run or go anywhere', async () => {
    const p = await panel();
    const { frame } = await p.open('m1');
    expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
    expect(frame.getAttribute('src')).toBe('/__devtool_outbox/view/m1?part=html');
    expect(p.root.querySelector('.agnt-outbox-stage').lastElementChild.className).toBe('agnt-outbox-layer');
    p.button('Text').click();
    expect(p.root.querySelector('.agnt-outbox-frame').getAttribute('src')).toBe('/__devtool_outbox/view/m1?part=text');
    p.button('Phone').click();
    expect(p.root.querySelector('.agnt-outbox-stage').hasAttribute('data-phone')).toBe(true);
    p.button('Headers').click();
    expect(p.root.querySelector('.agnt-outbox-headers img')).toBe(null);
    expect(p.root.querySelector('.agnt-outbox-headers td').textContent).toContain('<img');
    p.close();
  });

  it('shows an app answer in our place as an error, never as the message', async () => {
    const p = await panel();
    let policy = null;
    p.win.fetch = () => Promise.resolve({ ok: true, headers: { get: () => policy }, text: () => Promise.resolve(policy ? EMAIL : '<html><head></head><body>the app shell</body></html>') });
    p.state();
    p.tab().click();
    await p.answer();
    p.root.querySelector('[data-id="m1"]').click();
    await p.answer();
    let frame = p.root.querySelector('.agnt-outbox-frame');
    p.loadFrame(frame, '<html><head></head><body>the app shell</body></html>');
    await tick(); await tick();
    expect(p.root.querySelector('.agnt-outbox-fail').textContent).toContain('could not be shown');
    expect(frame.srcdoc).toBe('');
    // With the proxy's document, its policy goes along.
    policy = "default-src 'none'";
    p.button('Text').click();
    frame = p.root.querySelector('.agnt-outbox-frame');
    p.loadFrame(frame, '<html><head></head><body>the app shell</body></html>');
    await tick(); await tick();
    expect(frame.getAttribute('srcdoc')).toContain('<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">');
    p.close();
  });

  it('numbers the marks, removes them, and sends them once', async () => {
    const p = await panel();
    const { doc } = await p.open('m1');
    p.click(doc, doc.querySelector('.total'));
    p.write(0, 'Say Total to pay');
    p.click(doc, doc.querySelector('#sign'));
    p.click(doc, doc.querySelectorAll('td')[1]);
    expect([...p.root.querySelectorAll('.agnt-outbox-mark .agnt-outbox-num')].map((n) => n.textContent)).toEqual(['1', '2', '3']);
    expect(p.root.querySelectorAll('.agnt-outbox-field')[0].value).toBe('Say Total to pay');

    p.button('Send to your AI').click();
    await p.answer();
    expect(p.requests('notes')).toHaveLength(0);
    expect(p.root.querySelector('.agnt-outbox-status').textContent).toContain('Correction 2 has no text');

    p.root.querySelectorAll('[title="Remove correction 3"]')[0].click();
    p.write(1, 'Use the name');
    p.button('Send to your AI').click();
    p.button('Send to your AI').click();
    await p.answer();
    const sent = p.requests('notes');
    expect(sent).toHaveLength(1);
    expect(sent[0].params.id).toBe('m1');
    expect(sent[0].params.client_id).toBeTruthy();
    expect(sent[0].params.notes).toEqual([
      { text: 'Totl to pay', path: 'table.order > tbody > tr:nth-of-type(2) > td.total:nth-of-type(1)', note: 'Say Total to pay' },
      { text: 'Thanks, {{first_name}}', path: 'p#sign', note: 'Use the name' },
    ]);
    expect(p.root.querySelector('.agnt-outbox-status').textContent).toContain('Sent.');
    expect(p.button('Send to your AI')).toBe(undefined);
    p.close();
  });

  it('keeps the corrections when the send fails', async () => {
    const p = await panel();
    const { doc } = await p.open('m1');
    p.click(doc, doc.querySelector('.total'));
    p.write(0, 'Say Total');
    p.fail.notes = 'that message is no longer held';
    p.button('Send to your AI').click();
    await p.answer();
    expect(p.root.querySelector('.agnt-outbox-status').textContent).toBe('Not sent: that message is no longer held');
    expect(p.root.querySelector('.agnt-outbox-field').value).toBe('Say Total');
    p.close();
  });

  it('offers before and after when the same template arrives again', async () => {
    const p = await panel();
    const { doc } = await p.open('m1');
    p.click(doc, doc.querySelector('.total'));
    p.write(0, 'half writt');
    const field = p.root.querySelector('.agnt-outbox-field');
    // m2 is another template; m4 follows m3 follows m1.
    p.list = [summary('m4', { previous_id: 'm3' }), summary('m3', { previous_id: 'm1' }), summary('m2'), summary('m1')];
    p.state();
    await p.answer();
    const banner = p.root.querySelector('.agnt-outbox-banner');
    expect(banner.hidden).toBe(false);
    expect(p.root.querySelector('.agnt-outbox-field')).toBe(field); // typing is not interrupted
    p.button('Compare').click();
    expect([...p.root.querySelectorAll('.agnt-outbox-frame')].map((f) => f.getAttribute('src'))).toEqual([
      '/__devtool_outbox/view/m1?part=html', '/__devtool_outbox/view/m4?part=html',
    ]);
    p.button('Open the new one').click();
    await p.answer();
    expect(p.root.querySelectorAll('.agnt-outbox-frame')).toHaveLength(1);
    expect(p.root.querySelector('.agnt-outbox-frame').getAttribute('src')).toContain('/view/m4');
    expect(p.root.querySelector('.agnt-outbox-banner').hidden).toBe(true);
    p.close();
  });

  it('checks the message on request and shows what the check found as text', async () => {
    const env = await panel();
    await env.open('m1');
    expect(env.requests('check')).toHaveLength(0);
    env.button('Checks').click();
    expect(env.viewer().textContent).toContain('Checking links');
    await env.answer();
    expect(env.requests('check')).toEqual([expect.objectContaining({ params: { id: 'm1' } })]);
    const text = env.viewer().textContent;
    expect(text).toContain('is broken: 404');
    expect(text).toContain('development address');
    expect(text).toContain('Not supported (1): display:flex');
    const clientRow = (name) => [...env.viewer().querySelectorAll('th')].find((th) => th.textContent === name).parentElement.textContent;
    expect(clientRow('Apple Mail (Mac)')).toContain('Everything used is supported');
    expect(clientRow('Outlook (Mac)')).toContain('Support unknown or not tested (1): display:flex');
    expect(clientRow('Outlook (Mac)')).not.toContain('Everything used is supported');
    expect(text).toContain('1 of 4 clients support everything this email uses; the most problems are in Outlook (Windows) (1 not supported)');
    const features = [...env.viewer().querySelectorAll('h3')].find((h) => h.textContent === 'Features used').nextElementSibling;
    expect(features.previousElementSibling.previousElementSibling.tagName).toBe('TABLE');
    expect(features.textContent).toContain('display:flex (3)');
    expect(features.textContent).toContain('Outlook (Windows): not supported');
    expect(features.textContent).toContain('Outlook (Mac): not tested');
    expect(features.textContent).toContain('Gmail (web): partly supported: as of 2019-02; <b>limited</b>');
    expect(features.textContent).not.toContain('Apple Mail (Mac)');
    expect(features.textContent).toContain('<img> (1)');
    expect(features.querySelectorAll('a')).toHaveLength(1);
    const link = features.querySelector('a');
    expect(link.textContent).toBe('display:flex');
    expect(link.href).toBe(REPORT.compatibility.features[0].url);
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(text).toContain('install SpamAssassin');
    expect(text).toContain('caniemail.com');
    // What the message put in a link is text, never markup.
    expect(env.viewer().querySelector('.agnt-outbox-checks img, .agnt-outbox-checks b')).toBeNull();
    const bad = [...env.viewer().querySelectorAll('.agnt-outbox-result')].find((n) => n.textContent === 'error');
    expect(bad.getAttribute('data-result')).toBe('error');
    // Shown again from the answer already held; asked again only on request.
    env.button('HTML').click();
    env.button('Checks').click();
    await env.answer();
    expect(env.requests('check')).toHaveLength(1);
    env.button('Check again').click();
    await env.answer();
    expect(env.requests('check')).toHaveLength(2);
  });

  it('says when the checks could not run', async () => {
    const env = await panel();
    await env.open('m1');
    env.fail.check = 'that message is no longer held';
    env.button('Checks').click();
    await env.answer();
    const alert = env.viewer().querySelector('[role="alert"]');
    expect(alert && alert.textContent).toContain('The checks did not run: that message is no longer held');
  });

  it('closes on Escape and when the outbox goes away', async () => {
    const p = await panel();
    await p.open('m1');
    p.win.document.dispatchEvent(new p.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(p.viewer()).toBe(null);
    p.root.querySelector('[data-id="m1"]').click();
    expect(p.viewer()).not.toBe(null);
    p.push({ type: 'outbox_state', payload: { active: false } });
    expect(p.viewer()).toBe(null);
    p.close();
  });
});

describe('notification recorder', () => {
  function page(flag) {
    const beacons = [];
    const shown = [];
    const rt = loadModules(['outbox-recorder'], {
      before: (win) => {
        if (flag) win.__devtool_outbox_notifications = true;
        win.Notification = class Notification {
          static permission = 'granted';
          constructor(title, options) {
            if (!arguments.length) throw new TypeError('title required');
            shown.push([title, options]);
          }
        };
        win.ServiceWorkerRegistration = class { showNotification(title) { shown.push([title]); return Promise.resolve('native'); } };
        win.navigator.sendBeacon = (url, blob) => { beacons.push({ url, blob }); return true; };
      },
    });
    return { win: rt.window, beacons, shown, native: null, close: rt.close };
  }

  it('wraps nothing unless the project records notifications', () => {
    const p = page(false);
    expect(new p.win.Notification('a')).toBeTruthy();
    expect(p.beacons).toHaveLength(0);
    p.close();
  });

  it('shows the notification as asked and posts a copy', async () => {
    const p = page(true);
    const opts = { body: 'On its way', icon: '/i.png' };
    const n = new p.win.Notification('Shipped', opts);
    expect(n instanceof p.win.Notification).toBe(true);
    expect(p.win.Notification.permission).toBe('granted');
    expect(p.shown[0]).toEqual(['Shipped', opts]);
    expect(p.shown[0][1]).toBe(opts);
    expect(p.beacons[0].url).toBe('/__devtool_outbox/notify');
    const reg = new p.win.ServiceWorkerRegistration();
    expect(await reg.showNotification('From the page')).toBe('native');
    expect(p.beacons).toHaveLength(2);
    expect(() => new p.win.Notification()).toThrow();
    expect(p.beacons).toHaveLength(2);
    p.close();
  });
});
