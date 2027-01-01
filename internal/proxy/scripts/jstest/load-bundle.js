// Evaluates the SHIPPED modules in the bundle's real load order inside a fresh
// jsdom window.
//
// The order is read from moduleOrder in embed.go, not copied here, so a module
// added to (or reordered in) the bundle is picked up by these tests without an
// edit. Each file is evaluated verbatim — the same bytes the proxy injects.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { JSDOM } from 'jsdom';
import { installClock } from './clock.js';

export { wait } from './clock.js';

// AGNT_JSTEST_SCRIPTS_DIR points the loader at another copy of the scripts —
// used to mutation-check a test against an older tree (the test must FAIL
// there). Unset, it is the directory these tests ship beside.
export const SCRIPTS_DIR = process.env.AGNT_JSTEST_SCRIPTS_DIR ||
  join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (name) => readFileSync(join(SCRIPTS_DIR, name), 'utf8');

// partsOf returns the files that make a module, in the order module_parts.go
// joins them, or undefined for a module that is one file. A tree from before
// the split (AGNT_JSTEST_SCRIPTS_DIR) has no list: there every module is.
export function partsOf(module) {
  if (!existsSync(join(SCRIPTS_DIR, 'module_parts.go'))) return undefined;
  const list = read('module_parts.go').match(new RegExp(`^\\t"${module}": \\{\\n([\\s\\S]*?)^\\t\\}`, 'm'));
  if (!list) return undefined;
  const parts = [...list[1].matchAll(/^\t\t"([^"]+)",/gm)].map((m) => m[1]);
  if (parts.at(-1) !== `${module}.js`) throw new Error(`the parts of ${module} did not end at ${module}.js`);
  return parts;
}

export const styleEditorParts = () => partsOf('style-editor') || ['style-editor.js'];

// shipped returns a script as a page receives it: some are several files the
// proxy joins (module_parts.go, and styleEditorExtensions in on_demand.go).
export function shipped(name) {
  const files = name === 'style-editor-ext-source.js' ? ['source-map.js', name] : partsOf(name.replace(/\.js$/, '')) || [name];
  return files.map(read).join('\n');
}

// moduleOrder returns the module names in bundle order, parsed from embed.go.
export function moduleOrder() {
  const embed = shipped('embed.go');
  const start = embed.indexOf('var moduleOrder = []moduleEntry{');
  const end = embed.indexOf('\n}\n', start);
  if (start === -1 || end === -1) throw new Error('moduleOrder not found in embed.go');
  const names = [...embed.slice(start, end).matchAll(/^\t\{"([a-z0-9-]+)",/gm)].map((m) => m[1]);
  if (names.length < 40) throw new Error(`moduleOrder parse found only ${names.length} modules`);
  return names;
}

// withLazyEditor returns order with the style editor evaluated right after its
// loader. The editor is not in the injected bundle: style-editor-loader.js
// fetches it when Inspect first opens. Tests of Inspect itself load both, so
// the editor registers with the loader's stand-in exactly as it does in a page.
export function withLazyEditor(order) {
  const out = [];
  for (const n of order) {
    out.push(n);
    if (n === 'style-editor-loader') out.push('style-editor');
  }
  return out;
}

// FakeWebSocket records every socket the page opens and every frame it sends.
// Sockets start CONNECTING; the test drives open()/serverClose() itself.
//
// Wait on frames, never on time: `await socket.frame('asset_put')` resolves
// from inside send(), so a test neither sleeps nor polls. reply() answers one.
export function fakeWebSocket() {
  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      this.waiters = new Set();
      sockets.push(this);
    }

    send(payload) {
      this.sent.push(typeof payload === 'string' ? JSON.parse(payload) : payload);
      for (const check of [...this.waiters]) check();
    }

    // frames returns what was sent under this name: a request's action, or a
    // message's type. Each is the payload (data) when the message has one.
    frames(name) {
      return this.sent.filter((f) => f.type === name || (f.data || f).action === name).map((f) => f.data || f);
    }

    // frame resolves with the nth frame of that name (1 is the first), already
    // sent or not. The timeout only bounds a failure, and says what was sent.
    frame(name, nth = 1, timeout = 4000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = this.frames(name)[nth - 1];
          if (!found) return false;
          clearTimeout(timer);
          this.waiters.delete(check);
          resolve(found);
          return true;
        };
        const timer = setTimeout(() => {
          this.waiters.delete(check);
          reject(new Error(`frame ${nth} of "${name}" was never sent; sent: ` +
            (this.sent.map((f) => (f.data || f).action || f.type).join(', ') || 'nothing')));
        }, timeout);
        if (!check()) this.waiters.add(check);
      });
    }

    // reply answers a board request with its result, or with an Error.
    reply(frame, result) {
      const body = result instanceof Error ? { error: result.message } : { result };
      this.onmessage({ data: JSON.stringify({ type: 'board_response', request_id: frame.request_id, ...body }) });
    }

    // close() mirrors a real socket: the close event is delivered to whatever
    // handler is installed, even when the page closed it deliberately.
    close() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      if (typeof this.onclose === 'function') this.onclose({ code: 1000, reason: '', wasClean: true });
    }

    open() {
      this.readyState = FakeWebSocket.OPEN;
      if (typeof this.onopen === 'function') this.onopen({});
    }

    serverClose() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      if (typeof this.onclose === 'function') this.onclose({ code: 1006, reason: '', wasClean: false });
    }
  }
  return { FakeWebSocket, sockets };
}

// loadModules evaluates the named modules (bundle order is the caller's job
// when it passes a subset) and returns the window plus per-module load errors.
export function loadModules(names, opts = {}) {
  const dom = new JSDOM(opts.html || '<!doctype html><html><head></head><body></body></html>', {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: opts.url || 'http://proxy.test/page',
  });
  const { FakeWebSocket, sockets } = fakeWebSocket();
  const win = dom.window;
  installClock(win);
  // jsdom reports a not-implemented error and returns the host style for
  // pseudo-elements. Default to an absent box unless a fixture supplies one.
  if (names.includes('style-editor')) {
    const computed = win.getComputedStyle.bind(win);
    const absent = win.document.createElement('span').style;
    absent.content = 'normal';
    win.getComputedStyle = (el, pseudo) => pseudo === '::before' || pseudo === '::after' ? absent : computed(el, pseudo);
  }
  win.WebSocket = FakeWebSocket;
  if (opts.role) win.__devtool_role = opts.role;
  if (opts.before) opts.before(win);

  const errors = {};
  // A module that reads the page through window.__devtool_page needs
  // page-dom loaded first, as the bundle's moduleOrder guarantees. A subset
  // that names such a module without page-dom gets it inserted before it.
  // The same holds for react-component, which the style editor needs.
  // A module made of parts needs module-parts.
  names = withModule(names, 'page-dom', 'window.__devtool_page');
  names = withModule(names, 'react-component', 'window.__devtool_react_component');
  names = withModule(names, 'module-parts', 'window.__devtool_part');
  function runScript(name) {
    const filename = name + '.js';
    if (!opts.scripts) return win.eval(shipped(filename));
    // Cache only compiled code. Each execution still creates its globals,
    // listeners and closures in this test's own jsdom realm.
    if (!opts.scripts.has(name)) opts.scripts.set(name, new Script(shipped(filename), { filename }));
    return opts.scripts.get(name).runInContext(dom.getInternalVMContext());
  }
  for (const name of names) {
    try {
      runScript(name);
    } catch (e) {
      errors[name] = e;
    }
  }
  return { window: win, sockets, errors, runScript, close: () => win.close() };
}

let focusedWindows = 0;

// Keep the real extraction, ordering and control builders for the properties
// under test. Building every unrelated row dominates jsdom queue tests.
// The lazy loader copies API methods, so wrap the registered implementation.
export async function focusInspectRows(win, properties) {
  // V8 may accumulate hundreds of closed windows on a large default heap.
  // Reclaim the previous batch before creating more controls.
  if (++focusedWindows % 12 === 0) globalThis.gc?.();
  const editor = await win.__devtool_style_editor.ensure();
  const extract = editor.extractComputedStyles;
  editor.extractComputedStyles = el => extract(el).filter(row => properties.includes(row.property));
}

function withModule(names, module, global) {
  if (names.includes(module) || !existsSync(join(SCRIPTS_DIR, `${module}.js`))) return names;
  const i = names.findIndex((n) => shipped(`${n}.js`).includes(global));
  if (i === -1) return names;
  return [...names.slice(0, i), module, ...names.slice(i)];
}

// loadBundle evaluates every module in the bundle, in bundle order.
export function loadBundle(opts = {}) {
  return loadModules(moduleOrder(), opts);
}

// loadIndicator evaluates the whole bundle and waits for the indicator to build
// its UI (it does so on DOMContentLoaded). Console noise is silenced and fetch
// is stubbed to never settle (jsdom has none; the tab bar polls proxy state).
export async function loadIndicator(opts = {}) {
  const rt = loadBundle({
    ...opts,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.fetch = () => new Promise(() => {});
      if (opts.before) opts.before(win);
    },
  });
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  const ind = win.__devtool_indicator;
  if (!ind || !ind.state.panel) throw new Error('indicator panel was not built');
  return {
    ...rt,
    win,
    ind,
    root: win.__devtoolGetMountRoot(),
    internal: win.__devtool_indicator_internal,
  };
}

// Exercise registration through the real loader, substituting the shipped
// extension text for the network response jsdom does not fetch.
export function bootLayout(html, load = true, scripts) {
  const rt = loadModules(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom',
    'toast', 'style-editor-loader', 'style-editor'], { html, scripts });
  const win = rt.window;
  win.__devtool_style_editor_ext_src = { colour: '/__devtool/style-editor-ext.colour.test.js' };
  const se = win.__devtool_style_editor;
  if (load) win.eval(shipped('style-editor-ext-colour.js'));
  const attached = [];
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push(data) };
  const root = win.__devtoolGetMountRoot();
  return Object.assign(rt, { win, se, root, attached, el: id => win.document.getElementById(id) });
}

// jsdom has no layout. Model stacked flow for the move proof, including
// placeholder dimensions and fresh clones created by rebuild and redo.
export function stubMoveRects(win) {
  const proto = win.Element.prototype;
  const original = proto.getBoundingClientRect;
  const client = proto.getClientRects;
  const page = el => el.getRootNode() === win.document && !el.id.startsWith('__devtool');
  proto.getBoundingClientRect = function() {
    if (!page(this)) return original.call(this);
    const index = this.parentElement ? Array.from(this.parentElement.children).indexOf(this) : 0;
    const media = this.style?.outline?.includes('dashed');
    return new win.DOMRect(0, this.parentElement?.localName === 'body' ? 0 : index * 100, media ? parseFloat(this.style.width) : 80,
      media ? parseFloat(this.style.height) : 30);
  };
  proto.getClientRects = function() { return page(this) ? [this.getBoundingClientRect()] : client.call(this); };
}
