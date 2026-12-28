// @vitest-environment node
// inventory.js and inventory-panel.js: the shipped bytes in jsdom, driven by
// the frames the proxy sends. jsdom has no layout and no canvas, so rectangles
// and text widths are stubbed; real ones are the chromee2e test's
// (internal/uiinventory/inventory_e2e_test.go).

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const RECT = { width: 120, height: 40, left: 10, top: 10, right: 130, bottom: 50 };
// What this "browser" has installed, as text widths.
const WIDTH = { monospace: 100, serif: 200, 'Real Sans': 150 };

function boot(html, opts = {}) {
  const sent = [];
  const waiters = new Set();
  const handlers = [];
  rt = loadModules(['utils', 'page-dom', 'ui-tokens', 'react-component', 'inventory'], {
    html: `<!doctype html><html><head><style>${opts.css || ''}</style></head><body>${html}</body></html>`,
    url: opts.url || 'http://proxy.test/products/42?token=secret#top',
    before: (win) => {
      win.__devtool_core = { send: (type, data) => { sent.push({ type, data }); for (const check of [...waiters]) check(); return true; }, onMessage: (h) => handlers.push(h), reportError: (k, e) => { throw e; } };
      win.Element.prototype.getBoundingClientRect = function () { return this.hasAttribute('data-empty') ? { ...RECT, width: 0, height: 0 } : { ...RECT, width: Number(this.getAttribute('data-w')) || RECT.width }; };
      win.HTMLCanvasElement.prototype.getContext = () => (opts.noCanvas ? null : {
        font: '',
        measureText() {
          const fams = this.font.replace(/^.*72px /, '').split(',').map((f) => f.trim().replace(/"/g, ''));
          return { width: WIDTH[fams.find((f) => f in WIDTH)] };
        },
      });
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const push = (msg) => handlers.forEach((h) => h(msg));
  return { win: rt.window, sent, waiters, push, start: (name = 'one') => push({ type: 'inventory_state', payload: { recording: true, name } }), stop: () => push({ type: 'inventory_state', payload: { recording: false } }) };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// captures resolves with everything measured once there are n captures, from
// inside send(). The timeout only bounds a failure: a big page takes a loaded
// runner many times what it takes a free one.
function captures(env, n = 1, timeout = 14000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const got = env.sent.filter((s) => s.type === 'inventory_capture').map((s) => s.data.capture);
      if (got.length < n) return false;
      clearTimeout(timer);
      env.waiters.delete(check);
      resolve(got);
      return true;
    };
    const timer = setTimeout(() => {
      env.waiters.delete(check);
      reject(new Error(`no capture ${n}; sent ${JSON.stringify(env.sent.map((s) => s.type))}`));
    }, timeout);
    if (!check()) env.waiters.add(check);
  });
}
async function measure(html, opts) {
  const env = boot(html, opts);
  env.start();
  return (await captures(env, 1, opts && opts.within))[0];
}
const kinds = (c, k) => c.items.filter((i) => i.kind === k);

describe('when it runs', () => {
  it('measures nothing until a recording starts, and nothing after it stops', async () => {
    const env = boot('<button>Go</button>');
    env.win.document.querySelector('button').className = 'x';
    await wait(150);
    expect(env.sent).toEqual([]);
    env.start();
    await captures(env);
    env.stop();
    const n = env.sent.length;
    env.win.document.body.insertAdjacentHTML('beforeend', '<button style="color:red">New</button>');
    await wait(1000);
    expect(env.sent.length).toBe(n);
  });

  it('captures again when the page changes, and not when a change looks the same', async () => {
    const env = boot('<button>Go</button>');
    env.start();
    await captures(env);
    env.win.document.body.insertAdjacentHTML('beforeend', '<p data-empty></p>');
    await wait(1100);
    expect((await captures(env)).length).toBe(1);
    env.win.document.body.insertAdjacentHTML('beforeend', '<button style="color: rgb(1, 2, 3)">New</button>');
    expect(kinds((await captures(env, 2))[1], 'button').length).toBe(2);
  });

  it('never draws a picture narrower than the element, which would wrap its label', async () => {
    const c = await measure('<button data-w="125.4">Pay invoice</button>');
    expect(c.items[0].tree.s.width).toBe('126px');
  });

  it('measures a page that never stops changing', async () => {
    const env = boot('<button>Go</button><p></p>');
    let n = 0;
    let tick;
    const changing = new Promise((r) => {
      tick = env.win.setInterval(() => { env.win.document.querySelector('p').className = 't' + (n++); if (n > 50) r(); }, 20);
    });
    env.start();
    await captures(env);
    await changing;
    // Judged while it is still changing: stopping would let the page settle.
    expect(env.sent.filter((x) => x.type === 'inventory_capture').length).toBe(1);
    env.win.clearInterval(tick);
  });

  it('changes nothing in the page', async () => {
    const env = boot('<form><input name="q" value="typed"><button>Go</button></form>');
    const before = env.win.document.documentElement.outerHTML;
    env.start();
    await captures(env);
    expect(env.win.document.documentElement.outerHTML).toBe(before);
  });

  it('measures again when a recording of the same name starts anew', async () => {
    const env = boot('<button>Go</button>');
    const state = (start) => env.push({ type: 'inventory_state', payload: { recording: true, name: 'one', start } });
    state('2026-01-01T10:00:00Z');
    await captures(env);
    state('2026-01-01T10:00:00Z'); // the live count: not a new recording
    await wait(1100);
    expect((await captures(env)).length).toBe(1);
    state('2026-01-01T11:00:00Z');
    expect((await captures(env, 2)).length).toBe(2);
  });

  it('measures again after a capture that agnt was not connected to receive', async () => {
    let online = false;
    const env = boot('<button>Go</button>');
    const send = env.win.__devtool_core.send;
    let tried = 0;
    await new Promise((asked) => {
      env.win.__devtool_core.send = (t, d) => { tried++; asked(); return online ? send(t, d) : false; };
      env.start();
    });
    expect(tried).toBe(1);
    online = true;
    env.start();
    expect((await captures(env)).length).toBe(1);
  });

  it('slows down on a page that keeps moving and measures the same', async () => {
    const env = boot('<button>Go</button>');
    let walks = 0, onWalk = () => {};
    const real = env.win.getComputedStyle.bind(env.win);
    const button = env.win.document.querySelector('button');
    env.win.getComputedStyle = (el, p) => { if (el === button) { walks++; onWalk(); } return real(el, p); };
    env.start();
    await captures(env);
    const per = walks;
    // Four changes that look the same. The first three are measured, each
    // given time to finish; the fourth waits for the slower pace.
    for (let i = 0; i < 4; i++) {
      const walked = i === 3 ? null : new Promise((r) => { onWalk = () => { if (walks >= per * (i + 2)) r(); }; });
      env.win.document.body.setAttribute('data-state', String(i));
      await walked;
      await wait(1000); // negative check: nothing more is measured
    }
    expect(walks).toBe(per * 4);
    // Another route is measured at the usual pace.
    env.win.history.pushState({}, '', '/other');
    env.win.document.body.setAttribute('data-state', 'x');
    expect((await captures(env, 2))[1].path).toBe('/other');
  });

  it('shortens a page that is over the size of one capture, and says so', async () => {
    let html = '';
    for (let i = 0; i < 390; i++) html += `<button style="padding:${i + 1}px;color:rgb(${i % 250},1,2)"><b>aa</b><i>bb</i><u>cc</u><s>dd</s></button>`;
    const c = await measure(html, { within: 55000 });
    expect(new TextEncoder().encode(JSON.stringify(c).replace(/[<>&]/g, 'xxxxxx')).length).toBeLessThan(256 * 1024);
    expect(kinds(c, 'button').length).toBeGreaterThan(50);
    expect(c.missed.trimmed).toBeGreaterThan(0);
  }, 60000);

  it('stays quiet in a frame nested inside the app', async () => {
    const env = boot('<button>Go</button>', { before: (w) => { w.__devtool_context = { isPassive: () => true, isContent: () => false, isChrome: () => false }; } });
    env.start();
    await wait(200);
    expect(env.sent).toEqual([]);
  });
});

describe('privacy', () => {
  it('never carries a field value, and masks text', async () => {
    const c = await measure(`
      <input value="typed-secret"><textarea>textarea-secret</textarea><select><option>option-secret</option></select>
      <input type="password" value="password-secret"><div contenteditable="true"><button>x</button>editable-secret</div>
      <h1>Welcome back Ann Smith</h1><a href="/u/ann">ann@example.test</a>
      <button aria-label="Delete Ann Smith" id="del">Call 555-0199 ann@example.test AAAABBBBCCCCDDDDEEEE</button>
      <input type="submit" value="Send 12">`);
    const all = JSON.stringify(c);
    expect(all).not.toMatch(/secret|Ann|Smith|ann@|555|AAAABBBB|example\.test/);
    expect(c.path).toBe('/products/42');
    const labels = kinds(c, 'button').flatMap((i) => i.samples.map((s) => s.label));
    expect(labels).toContain('Call 000-0000 … …');
    expect(labels).toContain('Send 00');
    expect(all).toContain('Xxxxxxx xxxx Xxx Xxxxx');
  });

  it('never reads a field as a button, or one inside a button', async () => {
    const c = await measure(`<input type="text" role="button" value="typed-secret">
      <div role="button" id="d">Pick<textarea>area-secret</textarea><select><option>option-secret</option></select><span contenteditable="true">edit-secret</span></div>`);
    expect(JSON.stringify(c)).not.toMatch(/secret/);
    expect(kinds(c, 'input').length).toBeGreaterThan(0);
    expect(kinds(c, 'button').map((i) => i.samples[0].label)).toEqual(['Pick']);
  });

  it('names an element by id, test id or position', async () => {
    const c = await measure('<main><button id="buy">A</button></main><section data-testid="cart"><p></p><button style="color:rgb(9,9,9)">B</button></section><button id="r-84211" style="color:rgb(8,8,8)">C</button>');
    const sels = kinds(c, 'button').map((i) => i.samples[0].sel).sort();
    expect(sels).toEqual(['#buy', '[data-testid="cart"] > button', 'html > body > button']);
  });
});

describe('kinds', () => {
  it('tells a link drawn as a button from a link', async () => {
    const c = await measure(`<a href="/a" style="background:rgb(1,2,3);padding:4px 12px">Button</a>
      <a href="/b" style="background:rgb(1,2,3);padding:4px 2px">Highlighted</a><a href="/c">Plain</a><a>No address</a>`);
    expect(kinds(c, 'button').length).toBe(1);
    expect(kinds(c, 'link').reduce((n, i) => n + i.n, 0)).toBe(2);
  });

  it('calls a box a surface only when something draws it', async () => {
    const card = (s) => `<div style="${s}"><p>x</p></div>`;
    const c = await measure(card('background-color:rgb(1,2,3);border-top-left-radius:8px') + card('background-color:rgb(1,2,3)') + card('border-top:1px solid rgb(1,2,3)') + card('border:1px solid rgb(4,5,6)') + '<div style="border:1px solid rgb(4,5,6)">no children</div>');
    expect(kinds(c, 'surface').reduce((n, i) => n + i.n, 0)).toBe(2);
  });

  it('groups equal styles and keeps states apart', async () => {
    const c = await measure('<button>A</button><button>B</button><button disabled>C</button><button style="padding:9px">D</button>');
    expect(kinds(c, 'button').map((i) => [i.state, i.n]).sort()).toEqual([['', 1], ['', 2], ['disabled', 1]]);
  });

  it('skips what is not shown', async () => {
    const c = await measure('<button>A</button><div style="display:none"><button style="color:rgb(1,1,1)">B</button></div><button style="visibility:hidden;color:rgb(2,2,2)">C</button><button data-empty style="color:rgb(3,3,3)">D</button>');
    expect(kinds(c, 'button').length).toBe(1);
  });

  it('reads open shadow roots and says which element it was', async () => {
    const env = boot('<shop-card id="card"></shop-card>');
    env.win.document.getElementById('card').attachShadow({ mode: 'open' }).innerHTML = '<button>In</button>';
    env.start();
    const b = kinds((await captures(env))[0], 'button')[0];
    expect(b.samples[0].sel).toBe('#card >>> button');
    expect(b.comps).toEqual({ 'shop-card': 1 });
  });
});

describe('fonts', () => {
  it('reports the family that is drawn and the ones that are missing', async () => {
    const c = await measure('<p style="font-family:\'Gone Sans\',\'Real Sans\',serif">a</p><h1 style="font-family:\'Real Sans\',serif">b</h1><h2 style="font-family:monospace">c</h2>');
    const by = Object.fromEntries(c.fonts.map((f) => [f.declared, f]));
    expect(by['Gone Sans, Real Sans, serif']).toMatchObject({ family: 'Real Sans', missing: ['Gone Sans'], how: 'measured' });
    expect(by['Real Sans, serif']).toMatchObject({ family: 'Real Sans', missing: [] });
    expect(by.monospace).toMatchObject({ family: 'monospace', how: 'generic' });
  });

  it('does not call a font that is still loading a fallback, and measures again when it arrives', async () => {
    const listeners = [];
    const face = { family: '"Late Sans"', status: 'loading' };
    const fonts = {
      status: 'loading', ready: Promise.resolve(), forEach: (f) => f(face),
      addEventListener: (t, f) => listeners.push([t, f]), removeEventListener: (t, f) => { listeners.splice(listeners.findIndex((l) => l[1] === f), 1); },
    };
    const env = boot('<p style="font-family:\'Late Sans\',serif">a</p>', { before: (w) => Object.defineProperty(w.document, 'fonts', { value: fonts }) });
    env.start();
    expect((await captures(env))[0].fonts[0]).toMatchObject({ how: 'unknown', missing: [] });
    try {
      WIDTH['Late Sans'] = 170;
      face.status = fonts.status = 'loaded';
      expect(listeners.map((l) => l[0])).toEqual(['loadingdone']);
      listeners[0][1]();
      expect((await captures(env, 2))[1].fonts[0]).toMatchObject({ family: 'Late Sans', how: 'measured' });
    } finally { delete WIDTH['Late Sans']; }
    env.stop();
    expect(listeners).toEqual([]);
  });

  it('says unknown when it cannot measure', async () => {
    const c = await measure('<p style="font-family:\'Gone Sans\',serif">a</p>', { noCanvas: true });
    expect(c.fonts[0]).toMatchObject({ family: '', how: 'unknown', missing: [] });
  });
});

describe('components', () => {
  // The fiber React keeps on a node it drew. The style editor is not loaded:
  // names must not wait for Inspect to be opened.
  async function drawnBy(name) {
    const env = boot('<button id="a">A</button>');
    const type = { [name]: function () {} }[name];
    env.win.document.getElementById('a').__reactFiber$x1 = { type: 'button', return: { type, _debugSource: { fileName: 'src/Buy.jsx', lineNumber: 7 }, return: null } };
    env.start();
    return kinds((await captures(env))[0], 'button')[0].samples[0];
  }
  it('uses the React name and source, with the style editor not loaded', async () => {
    expect(await drawnBy('BuyButton')).toMatchObject({ comp: 'BuyButton', src: 'src/Buy.jsx:7' });
  });
  it('treats a minified name as unknown', async () => {
    expect(await drawnBy('tn')).toMatchObject({ comp: '', src: '' });
  });
});

describe('states declared in the CSS', () => {
  it('reads hover rules that match, and no others', async () => {
    const c = await measure('<button class="p">A</button><button class="q" style="padding:3px">B</button>', { css: '.p:hover{background-color:rgb(1,2,3);width:9px}.q:focus{outline:2px solid red}.hover\\:x{color:red}.z:hover{color:red}' });
    const decl = kinds(c, 'button').map((i) => i.declared);
    expect(decl).toContainEqual({ hover: { 'background-color': 'rgb(1, 2, 3)' } });
    expect(decl.filter((d) => d.focus).length).toBe(1);
    expect(JSON.stringify(decl)).not.toContain('"color"');
  });
  it('lets the later of two rules win, nested ones included', async () => {
    const c = await measure('<button class="p">A</button>', { css: '.p:hover{color:rgb(1,1,1)}@media all{.p:hover{color:rgb(2,2,2)}}' });
    expect(kinds(c, 'button')[0].declared.hover.color).toBe('rgb(2, 2, 2)');
  });
});

describe('show on the page', () => {
  it('outlines the element, and answers', async () => {
    const env = boot('<button id="buy">A</button>');
    env.push({ type: 'inventory_reveal', payload: { id: 'b.0', path: '/products/42', selector: '#buy' } });
    expect(env.sent).toEqual([{ type: 'inventory_revealed', data: { id: 'b.0', found: true } }]);
    expect(env.win.document.getElementById('__devtool-inventory-marker')).toBeTruthy();
  });
  it('does nothing on another page', () => {
    const env = boot('<button id="buy">A</button>');
    env.push({ type: 'inventory_reveal', payload: { id: 'b.0', path: '/cart', selector: '#buy' } });
    expect(env.sent).toEqual([]);
  });
});

describe('the panel card', () => {
  function panel(context) {
    const sent = [];
    const handlers = [];
    const composed = [];
    rt = loadModules(['ui-tokens', 'shadow-root', 'ui-kit', 'inventory-panel'], {
      before: (win) => {
        if (context) win.__devtool_context = context;
        win.__devtool_core = { send: (type, data) => { sent.push({ type, data }); return true; }, onMessage: (h) => handlers.push(h) };
        win.__devtool_indicator = { setMessage: (t) => composed.push(t), togglePanel: () => {} };
      },
    });
    expect(rt.errors).toEqual({});
    const win = rt.window;
    const root = () => win.__devtoolGetMountRoot();
    const click = (text) => {
      const b = [...root().querySelectorAll('#__devtool-inventory button')].find((x) => x.textContent.includes(text));
      if (!b) throw new Error(`no button ${text}`);
      b.click();
    };
    const answer = async (action, result, error) => {
      const req = [...sent].reverse().find((s) => s.type === 'inventory_request' && s.data.action === action);
      handlers.forEach((h) => h({ type: 'inventory_response', request_id: req.data.request_id, result, error }));
      await wait(0);
    };
    return { win, sent, composed, root, click, answer, push: (m) => handlers.forEach((h) => h(m)), actions: () => sent.filter((s) => s.type === 'inventory_request').map((s) => s.data.action) };
  }

  it('is drawn by the shell or an unwrapped page, never again inside the app frame', () => {
    const ctx = (chrome, top) => ({ isChrome: () => chrome, isTopLevel: () => top, isContent: () => !top, isPassive: () => false });
    const recording = { type: 'inventory_state', payload: { recording: true, name: 'one', pages: 1, captures: 1 } };
    for (const [c, shown] of [[ctx(true, true), true], [ctx(false, true), true], [ctx(false, false), false]]) {
      const p = panel(c);
      p.push(recording);
      expect(!!p.root().querySelector('#__devtool-inventory-pill')).toBe(shown);
      rt.close();
      rt = null;
    }
  });

  it('starts only on a press, stops, and hands findings to the composer', async () => {
    const p = panel();
    expect(p.sent.filter((s) => s.type === 'inventory_request')).toEqual([]);
    p.win.__devtool_inventory_panel.open();
    expect(p.actions()).toEqual(['status', 'list']);
    p.click('Start');
    expect(p.actions()).toContain('start');
    await p.answer('start', { recording: true, name: 'one', pages: 0, captures: 0 });
    p.push({ type: 'inventory_state', payload: { recording: true, name: 'one', pages: 3, captures: 4 } });
    expect(p.root().textContent).toContain('3 pages, 4 measurements');
    p.click('Stop and build');
    await p.answer('stop', { name: 'one', headline: ['9 button styles, 4 used once'] });
    expect(p.root().textContent).toContain('9 button styles, 4 used once');
    expect(p.composed).toEqual([]);
    p.click('Send findings');
    await p.answer('findings', { text: 'AUDIT' });
    expect(p.composed).toEqual(['AUDIT']);
  });

  it('offers to discard a recording only after a stop that failed', async () => {
    const p = panel();
    p.win.__devtool_inventory_panel.open();
    p.push({ type: 'inventory_state', payload: { recording: true, name: 'x', pages: 1, captures: 1 } });
    expect(p.root().textContent).not.toContain('Discard');
    p.click('Stop and build');
    await p.answer('stop', null, 'disk full');
    p.click('Discard');
    await p.answer('discard', { recording: false });
    expect(p.root().textContent).toContain('Nothing is measured until you press Start');
  });

  it('shows a refusal, and keeps the recording in sight when closed', async () => {
    const p = panel();
    p.win.__devtool_inventory_panel.open();
    p.click('Start');
    await p.answer('start', null, 'UI inventory requires a Pro license');
    expect(p.root().querySelector('[role=alert]').textContent).toContain('Pro license');
    p.push({ type: 'inventory_state', payload: { recording: true, name: 'x', pages: 1, captures: 1 } });
    p.win.__devtool_inventory_panel.close();
    expect(p.root().getElementById('__devtool-inventory-pill').textContent).toContain('1 page');
    p.push({ type: 'inventory_state', payload: { recording: false } });
    expect(p.root().getElementById('__devtool-inventory-pill')).toBe(null);
  });
});
