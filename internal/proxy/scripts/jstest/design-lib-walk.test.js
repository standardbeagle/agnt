// @vitest-environment node
// design-lib-walk.js, the walk mode of design-lib.js and design-lib-panel.js:
// the shipped bytes in jsdom, driven by the frames the proxy sends. jsdom has
// no layout and no canvas, so rectangles and text widths are stubbed; real ones
// are internal/daemon/designlib_walk_chromee2e_test.go's.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const RECT = { x: 10, y: 10, width: 120, height: 40, left: 10, top: 10, right: 130, bottom: 50 };
// What this "browser" has installed, as text widths.
const WIDTH = { monospace: 100, serif: 200, 'Real Sans': 150 };

function boot(html, opts = {}) {
  const sent = [];
  const waiters = new Set();
  const handlers = [];
  rt = loadModules(['utils', 'page-dom', 'react-component', 'design-lib', 'design-lib-walk'], {
    html: `<!doctype html><html><head><title>Ann Smith</title><style>${opts.css || ''}</style></head><body>${html}</body></html>`,
    url: opts.url || 'http://proxy.test/products/42?token=secret#top',
    before: (win) => {
      win.__devtool_core = { send: (type, data) => { sent.push({ type, data }); for (const check of [...waiters]) check(); return true; }, onMessage: (h) => handlers.push(h), reportError: (k, e) => { throw e; } };
      win.Element.prototype.getBoundingClientRect = function () { return this.hasAttribute('data-empty') || this.closest('[style*="display:none"]') ? { ...RECT, width: 0, height: 0 } : RECT; };
      win.HTMLCanvasElement.prototype.getContext = () => (opts.noCanvas ? null : {
        font: '',
        measureText() {
          const fams = this.font.replace(/^.*?px /, '').split(',').map((f) => f.trim().replace(/"/g, ''));
          return { width: WIDTH[fams.find((f) => f in WIDTH)] };
        },
      });
      win.matchMedia = (q) => ({ matches: q === 'all' });
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const push = (msg) => handlers.forEach((h) => h(msg));
  const state = (start = '', name = 'one') => push({ type: 'design_walk_state', payload: { recording: true, name, start } });
  return { win: rt.window, sent, waiters, push, start: state, stop: () => push({ type: 'design_walk_state', payload: { recording: false } }) };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// readings resolves once n were sent, from inside send(). The timeout only
// bounds a failure.
function readings(env, n = 1, timeout = 14000) {
  return new Promise((resolve, reject) => {
    const check = () => {
      const got = env.sent.filter((s) => s.type === 'design_walk_reading').map((s) => s.data.obs);
      if (got.length < n) return false;
      clearTimeout(timer);
      env.waiters.delete(check);
      resolve(got);
      return true;
    };
    const timer = setTimeout(() => {
      env.waiters.delete(check);
      reject(new Error(`no reading ${n}; sent ${JSON.stringify(env.sent.map((s) => s.type))}`));
    }, timeout);
    if (!check()) env.waiters.add(check);
  });
}
async function read(html, opts) {
  const env = boot(html, opts);
  env.start();
  return (await readings(env, 1, opts && opts.within))[0];
}
const kinds = (obs, k) => obs.components.filter((c) => c.kind === k);

describe('when a walk reads', () => {
  it('reads nothing until a recording starts, and nothing after it stops', async () => {
    const env = boot('<button>Go</button>');
    env.win.document.querySelector('button').className = 'x';
    await wait(150);
    expect(env.sent).toEqual([]);
    env.start();
    await readings(env);
    env.stop();
    const n = env.sent.length;
    env.win.document.body.insertAdjacentHTML('beforeend', '<button style="color:red">New</button>');
    await wait(1000); // negative check: nothing more is read
    expect(env.sent.length).toBe(n);
  });

  it('reads again when the page changes, and not when a change looks the same', async () => {
    const env = boot('<button>Go</button>');
    env.start();
    await readings(env);
    env.win.document.body.setAttribute('data-state', 'x');
    await wait(1100); // negative check
    expect((await readings(env)).length).toBe(1);
    env.win.document.body.insertAdjacentHTML('beforeend', '<button style="color: rgb(1, 2, 3)">New</button>');
    expect(kinds((await readings(env, 2))[1], 'button').length).toBe(2);
  });

  it('reads a page that never stops changing', async () => {
    const env = boot('<button>Go</button><p>x</p>');
    let n = 0;
    const tick = env.win.setInterval(() => { env.win.document.querySelector('p').className = 't' + (n++); }, 20);
    env.start();
    await readings(env);
    env.win.clearInterval(tick);
  });

  it('changes nothing in the page, not even for a moment', async () => {
    const env = boot('<form><input name="q" value="typed"><button>Go</button></form><details><summary>More</summary><p>x</p></details><button aria-expanded="false">Menu</button>', { css: ':root{--brand:#2563eb;--gap:1rem;--ann:Ann}' });
    const seen = [];
    const watch = new env.win.MutationObserver((l) => seen.push(...l));
    watch.observe(env.win.document, { childList: true, subtree: true, attributes: true, characterData: true });
    let clicks = 0;
    env.win.document.addEventListener('click', () => clicks++, true);
    env.start();
    await readings(env);
    await wait(0);
    expect(seen).toEqual([]);
    expect(clicks).toBe(0);
  });

  it('reads again when a recording of the same name starts anew', async () => {
    const env = boot('<button>Go</button>');
    env.start('2026-01-01T10:00:00Z');
    await readings(env);
    env.start('2026-01-01T10:00:00Z'); // the live count: not a new recording
    await wait(1100); // negative check
    expect((await readings(env)).length).toBe(1);
    env.start('2026-01-01T11:00:00Z');
    expect((await readings(env, 2)).length).toBe(2);
  });

  it('reads again after a reading that agnt was not connected to receive', async () => {
    const env = boot('<button>Go</button>');
    const send = env.win.__devtool_core.send;
    let online = false;
    await new Promise((asked) => {
      env.win.__devtool_core.send = (t, d) => { asked(); return online ? send(t, d) : false; };
      env.start();
    });
    await wait(0);
    online = true;
    env.start();
    expect((await readings(env)).length).toBe(1);
  });

  it('stops at ten readings of one view and says a change was not read', async () => {
    const env = boot('<button>Go</button>');
    const skipped = new Promise((r) => env.waiters.add(() => { if (env.sent.some((s) => s.type === 'design_walk_skipped')) r(); }));
    env.start();
    for (let i = 1; i <= 11; i++) {
      if (i <= 10) await readings(env, i);
      env.win.document.body.insertAdjacentHTML('beforeend', `<button style="color: rgb(${i}, 2, 3)">New</button>`);
    }
    await skipped;
    expect((await readings(env, 10)).length).toBe(10);
  }, 30000);

  it('shortens a page that is over the size of one reading, and says so', async () => {
    const env = boot('<button class="a">A</button><button class="b" style="padding:3px">B</button><p style="color:rgb(1,2,3)">x</p>');
    const full = (await env.win.__devtool_designlib.extract({ walk: true })).obs;
    const size = JSON.stringify(full).length;
    expect(full.truncated).toEqual([]);
    const cut = (await env.win.__devtool_designlib.extract({ walk: true, maxBytes: size - 100 })).obs;
    expect(JSON.stringify(cut).length).toBeLessThan(size);
    expect(cut.truncated).toContain('selectors');
  });

  it('stays quiet in a frame nested inside the app', async () => {
    const env = boot('<button>Go</button>', { before: (w) => { w.__devtool_context = { isPassive: () => true, isContent: () => false, isChrome: () => false }; } });
    env.start();
    await wait(200); // negative check
    expect(env.sent).toEqual([]);
  });
});

describe('what a walk never carries', () => {
  it('no typed text, no text of the page, no title, no query and no links', async () => {
    const obs = await read(`
      <input value="typed-secret" placeholder="holder-secret"><textarea>textarea-secret</textarea><select><option>option-secret</option></select>
      <input type="password" value="password-secret"><div contenteditable="true"><button>x</button>editable-secret</div>
      <h1>Welcome back Ann Smith</h1><a href="/u/ann">ann@example.test</a>
      <button aria-label="Delete Ann Smith" title="Ann">Call 555-0199</button>`, { css: ':root{--user:"Ann Smith";--word:secret;--brand:#2563eb;--gap:1rem;--fade:linear-gradient(red, blue)}' });
    expect(JSON.stringify(obs)).not.toMatch(/secret|Ann|Smith|ann@|555|\/u\/ann/);
    expect(obs.url).toBe('/products/42');
    expect(obs.links).toEqual([]);
    // Near miss: the custom properties that are values of the design do go.
    expect(Object.keys(obs.vars).sort()).toEqual(['--brand', '--fade', '--gap']);
    expect(obs.vars['--gap'].length).toBe('16px');
    expect(obs.vars['--brand'].color).toBe('#2563eb');
  });

  it('keeps a hash that is a route, without its query', async () => {
    expect((await read('<button>Go</button>', { url: 'http://proxy.test/app#/orders/12?token=secret' })).url).toBe('/app#/orders/12');
  });
});

// The fiber of a button that a component of this type wrote.
function wroteBy(type, mark) {
  const owner = { type, return: null };
  return { type: 'button', _debugOwner: owner, return: owner, ...mark };
}

describe('what a walk reads', () => {
  it('names an element by an id its CSS names, or by position', async () => {
    const obs = await read('<main><button id="buy">A</button></main><section data-testid="customer-jane-doe"><p></p><button style="color:rgb(9,9,9)">B</button></section><button id="row-jane-doe" style="color:rgb(8,8,8)">C</button>', { css: '@media all { main #buy:hover { color: red } }' });
    const sels = kinds(obs, 'button').map((c) => c.sel).sort();
    expect(sels).toEqual(['#buy', 'html > body > button', 'html > body > section > button']);
    expect(JSON.stringify(obs)).not.toContain('jane');
  });

  it('keeps no address or text from an image, a class, a shadow or a source path', async () => {
    const env = boot('<button id="b" class="p-4 flex bg-[url(\'/jane.png\')] content-[Jane]" style="background-image:linear-gradient(red, blue), url(/jane.png?sig=1);color:rgb(1,2,3)">A</button>');
    env.win.document.getElementById('b').__reactFiber$x = wroteBy(function BuyButton() {}, { _debugSource: { fileName: '/home/jane/work/shop/src/ui/Buy.tsx', lineNumber: 3 } });
    const obs = (await env.win.__devtool_designlib.extract({ walk: true })).obs;
    expect(JSON.stringify(obs)).not.toMatch(/jane/i);
    expect(Object.keys(obs.tokens.gradient).join()).toMatch(/^linear-gradient\(red, blue\)$/);
  });

  it('reads open shadow roots, and resolves the selector it wrote', async () => {
    const env = boot('<shop-card id="card"></shop-card>');
    const root = env.win.document.getElementById('card').attachShadow({ mode: 'open' });
    root.innerHTML = '<button>In</button>';
    env.start();
    const b = kinds((await readings(env))[0], 'button')[0];
    expect(b.sel).toBe('html > body > shop-card >>> button');
    expect(b.owners[0].name).toBe('shop-card');
    expect(env.win.__devtool_designlib.resolve(b.sel)).toBe(root.querySelector('button'));
    expect(env.win.__devtool_designlib.resolve('#card >>> a')).toBe(null);
  });

  it('skips what is not shown', async () => {
    const obs = await read('<button>A</button><div style="display:none"><button style="color:rgb(1,1,1)">B</button></div><button data-empty style="color:rgb(3,3,3)">D</button>');
    expect(kinds(obs, 'button').length).toBe(1);
  });

  it('reads hover rules that match, and no others', async () => {
    const obs = await read('<button class="p">A</button><button class="q" style="padding:3px">B</button>', { css: '.p:hover{color:rgb(1,1,1)}@media all{.p:hover{color:rgb(1,2,3)}}.z:hover{color:rgb(9,9,9)}' });
    const states = kinds(obs, 'button').map((c) => c.states).filter(Boolean);
    expect(states.length).toBe(1);
    expect(JSON.stringify(states[0])).toContain('#010203');
    expect(JSON.stringify(states)).not.toContain('#090909');
  });
});

describe('fonts as drawn', () => {
  const by = (obs) => Object.fromEntries(obs.fonts.map((f) => [f.asked, f]));
  it('reports the family that is drawn and the ones that are missing', async () => {
    const f = by(await read('<p style="font-family:\'Gone Sans\',\'Real Sans\',serif">a</p><h1 style="font-family:\'Real Sans\',serif">b</h1><h2 style="font-family:monospace">c</h2>'));
    expect(f['Gone Sans']).toMatchObject({ drawn: 'Real Sans', missing: ['Gone Sans'], how: 'measured' });
    expect(f['Real Sans']).toMatchObject({ drawn: 'Real Sans', missing: [] });
    expect(f.monospace).toMatchObject({ drawn: 'monospace', how: 'generic' });
  });

  it('a crawl reads them too', () => {
    const env = boot('<p style="font-family:\'Gone Sans\',serif">a</p>');
    const f = by(env.win.__devtool_designlib.extract({ ignoreLayout: true }));
    expect(f['Gone Sans']).toMatchObject({ drawn: 'serif', missing: ['Gone Sans'] });
  });

  it('does not call a font that is still loading a fallback, and reads again when it arrives', async () => {
    const listeners = [];
    const face = { family: '"Late Sans"', status: 'loading' };
    const fonts = {
      status: 'loading', ready: Promise.resolve(), forEach: (f) => f(face),
      addEventListener: (t, f) => listeners.push([t, f]), removeEventListener: (t, f) => { listeners.splice(listeners.findIndex((l) => l[1] === f), 1); },
    };
    const env = boot('<p style="font-family:\'Late Sans\',serif">a</p>', { before: (w) => Object.defineProperty(w.document, 'fonts', { value: fonts }) });
    env.start();
    expect(by((await readings(env))[0])['Late Sans']).toMatchObject({ how: 'unknown', missing: [] });
    try {
      WIDTH['Late Sans'] = 170;
      face.status = fonts.status = 'loaded';
      expect(listeners.map((l) => l[0])).toEqual(['loadingdone']);
      listeners[0][1]();
      expect(by((await readings(env, 2))[1])['Late Sans']).toMatchObject({ drawn: 'Late Sans', how: 'measured' });
    } finally { delete WIDTH['Late Sans']; }
    env.stop();
    expect(listeners).toEqual([]);
  });

  it('does not make the browser fetch a font it has not loaded', async () => {
    const face = { family: 'Real Sans', status: 'unloaded' };
    const boots = (faces) => read('<p style="font-family:\'Real Sans\',serif">a</p>', { before: (w) => Object.defineProperty(w.document, 'fonts', { value: { status: 'loaded', ready: Promise.resolve(), forEach: (f) => faces.forEach(f), check: () => true } }) });
    expect(by(await boots([face]))['Real Sans']).toMatchObject({ how: 'unknown', missing: [] });
    // Near misses: the subset that is needed is there, or the font failed.
    rt.close();
    expect(by(await boots([face, { family: 'Real Sans', status: 'loaded' }]))['Real Sans']).toMatchObject({ how: 'measured' });
    rt.close();
    expect(by(await boots([face, { family: 'Real Sans', status: 'error' }]))['Real Sans'].how).toBe('measured');
  });

  it('says unknown when it cannot measure', async () => {
    const f = by(await read('<p style="font-family:\'Gone Sans\',serif">a</p>', { noCanvas: true }));
    expect(f['Gone Sans']).toMatchObject({ drawn: '', how: 'unknown', missing: [] });
  });
});

describe('the component that draws an element', () => {
  // The fiber React keeps on a node it drew. The style editor is not loaded:
  // names must not wait for Inspect to be opened.
  async function drawnBy(name, mark = { _debugSource: { fileName: 'src/Buy.jsx', lineNumber: 7 } }) {
    const env = boot('<button id="a">A</button>');
    const type = { [name]: function () {} }[name];
    env.win.document.getElementById('a').__reactFiber$x1 = wroteBy(type, mark);
    env.start();
    return kinds((await readings(env))[0], 'button')[0].owners;
  }
  const stack = (...frames) => ({ _debugStack: { stack: ['Error: react-stack-top-frame', '    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react.js?v=1:9:9)', ...frames].join('\n') } });
  it('uses the React name and source', async () => {
    expect(await drawnBy('BuyButton')).toEqual([{ name: 'BuyButton', src: 'src/Buy.jsx:7', n: 1 }]);
  });
  it('reads the file from a React 19 stack, without the served line', async () => {
    for (const [frame, src] of [
      ['    at BuyButton (http://localhost:5173/src/ui/Buy.tsx?t=17:21:10)', 'src/ui/Buy.tsx'],
      ['    at BuyButton (webpack-internal:///(app-pages-browser)/./src/ui/Buy.js:21:10)', 'src/ui/Buy.js'],
      ['    at BuyButton (http://localhost:5173/@fs/home/jane/work/shop/ui/Buy.jsx:21:10)', 'work/shop/ui/Buy.jsx'],
      ['    at BuyButton.render (http://localhost:5173/src/Buy.jsx:21:10)', 'src/Buy.jsx'],
      ['BuyButton@http://localhost:5173/src/Buy.jsx:21:10', 'src/Buy.jsx'],
    ]) {
      expect((await drawnBy('BuyButton', stack(frame)))[0].src, frame).toBe(src);
    }
  });
  it('names no file it is not sure of', async () => {
    for (const mark of [
      stack('    at BuyButton (http://localhost:3000/static/js/main.js:21:10)'), // a bundle
      stack('    at BuyButton (webpack-internal:///./node_modules/kit/Buy.js:21:10)'),
      stack('    at renderRow (http://localhost:5173/src/rows.jsx:21:10)'), // another function wrote it
      {},
    ]) {
      expect((await drawnBy('BuyButton', mark))[0].src, JSON.stringify(mark)).toBe('');
    }
  });
  it('does not take the place a component is used for its file', async () => {
    const env = boot('<button id="a">A</button>');
    const page = { type: function Page() {}, return: null };
    env.win.document.getElementById('a').__reactFiber$x1 = {
      type: 'button', _debugOwner: page, _debugSource: { fileName: 'src/Page.jsx', lineNumber: 4 },
      return: { type: function Card() {}, _debugOwner: page, _debugSource: { fileName: 'src/Page.jsx', lineNumber: 3 }, return: page },
    };
    env.start();
    expect(kinds((await readings(env))[0], 'button')[0].owners).toEqual([{ name: 'Card', src: '', n: 1 }]);
  });
  it('treats a minified name as unknown', async () => {
    expect(await drawnBy('tn')).toBeUndefined();
  });
});

describe('the panel card', () => {
  function panel(context) {
    const sent = [];
    const handlers = [];
    const composed = [];
    const opened = [];
    rt = loadModules(['ui-tokens', 'shadow-root', 'ui-kit', 'design-lib-panel'], {
      before: (win) => {
        if (context) win.__devtool_context = context;
        win.open = (url) => opened.push(url);
        win.__devtool_core = { send: (type, data) => { sent.push({ type, data }); return true; }, onMessage: (h) => handlers.push(h) };
        win.__devtool_indicator = { setMessage: (t) => composed.push(t), togglePanel: () => {} };
      },
    });
    expect(rt.errors).toEqual({});
    const win = rt.window;
    const root = () => win.__devtoolGetMountRoot();
    const button = (text) => [...root().querySelectorAll('#__devtool-design-library button')].find((x) => x.textContent.includes(text));
    const click = (text) => {
      if (!button(text)) throw new Error(`no button ${text}`);
      button(text).click();
    };
    const requests = () => sent.filter((s) => s.type === 'design_library_request').map((s) => s.data);
    const answer = async (action, result, error) => {
      const req = requests().reverse().find((r) => r.action === action);
      handlers.forEach((h) => h({ type: 'design_library_response', request_id: req.request_id, result, error }));
      await wait(0);
    };
    return { win, composed, opened, root, button, click, answer, requests, push: (m) => handlers.forEach((h) => h(m)), actions: () => requests().map((r) => r.action) };
  }
  const recording = (more) => ({ type: 'design_walk_state', payload: { recording: true, name: 'one', pages: 1, readings: 1, ...more } });

  it('is drawn by the shell or an unwrapped page, never again inside the app frame', () => {
    const ctx = (chrome, top) => ({ isChrome: () => chrome, isTopLevel: () => top, isContent: () => !top, isPassive: () => false });
    for (const [c, shown] of [[ctx(true, true), true], [ctx(false, true), true], [ctx(false, false), false]]) {
      const p = panel(c);
      p.push(recording());
      expect(!!p.root().querySelector('#__devtool-design-library-pill')).toBe(shown);
      rt.close();
      rt = null;
    }
  });

  it('records only on a press, stops, and hands findings to the composer', async () => {
    const p = panel();
    expect(p.requests()).toEqual([]);
    p.win.__devtool_design_library_panel.open();
    expect(p.actions()).toEqual(['status', 'list']);
    p.click('Start');
    expect(p.actions()).toContain('record');
    await p.answer('record', { recording: true, name: 'one', pages: 0, readings: 0 });
    p.push(recording({ pages: 3, readings: 4 }));
    expect(p.root().textContent).toContain('3 pages, 4 readings');
    p.click('Stop and save');
    await p.answer('stop', { name: 'one', headline: ['9 button styles, 4 used once'] });
    expect(p.root().textContent).toContain('9 button styles, 4 used once');
    expect(p.composed).toEqual([]);
    p.click('Send findings');
    expect(p.requests().at(-1).params).toEqual({ library: 'one' });
    await p.answer('findings', { text: 'AUDIT' });
    expect(p.composed).toEqual(['AUDIT']);
    p.click('Open the library');
    expect(p.opened).toEqual(['/__agnt/design-library/?library=one']);
  });

  it('opens the crawled library when there is one, and compares two saved ones', async () => {
    const p = panel();
    p.win.__devtool_design_library_panel.open();
    await p.answer('list', { saved: [], current_pages: 0 });
    expect(p.button('Open the library')).toBeUndefined();
    p.win.__devtool_design_library_panel.close();
    p.win.__devtool_design_library_panel.open();
    await p.answer('list', { saved: [{ name: 'after' }, { name: 'before' }], current_pages: 12 });
    p.click('Open the library');
    expect(p.opened).toEqual(['/__agnt/design-library/']);
    p.click('Compare');
    expect(p.requests().at(-1).params).toEqual({ before: 'before', after: 'after' });
    await p.answer('compare', { text: 'button styles 5 to 3' });
    expect(p.root().textContent).toContain('button styles 5 to 3');
  });

  it('offers to discard a recording only after a stop that failed', async () => {
    const p = panel();
    p.win.__devtool_design_library_panel.open();
    p.push(recording());
    expect(p.root().textContent).not.toContain('Discard');
    p.click('Stop and save');
    await p.answer('stop', null, 'disk full');
    p.click('Discard');
    await p.answer('discard', { recording: false });
    expect(p.root().textContent).toContain('Nothing is read until you press Start');
  });

  it('shows a refusal, and keeps the recording in sight when closed', async () => {
    const p = panel();
    p.win.__devtool_design_library_panel.open();
    p.click('Start');
    await p.answer('record', null, 'part of agnt Pro');
    expect(p.root().querySelector('[role=alert]').textContent).toContain('agnt Pro');
    p.push(recording());
    p.win.__devtool_design_library_panel.close();
    expect(p.root().getElementById('__devtool-design-library-pill').textContent).toContain('1 page');
    p.push({ type: 'design_walk_state', payload: { recording: false } });
    expect(p.root().getElementById('__devtool-design-library-pill')).toBe(null);
  });
});
