// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// The style editor is not in the injected bundle. style-editor-loader.js stands
// in for it: callers hold its object, it loads the editor from the proxy the
// first time Inspect opens, hands over to it, and says so loudly when the load
// fails.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor } from './load-bundle.js';

vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const BASE = ['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast'];

function boot(extra = [], opts = {}) {
  const want = new Set([...BASE, 'style-editor-loader', ...extra]);
  const order = withLazyEditor(moduleOrder()).filter((n) => want.has(n));
  const logged = [];
  rt = loadModules(order, {
    before: (win) => {
      win.console.log = () => {};
      win.console.warn = () => {};
      win.console.error = (...a) => logged.push(a.join(' '));
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (opts.src !== undefined) win.__devtool_style_editor_src = opts.src;
      if (opts.before) opts.before(win);
    },
  });
  expect(Object.keys(rt.errors)).toEqual([]);
  return { win: rt.window, logged };
}

const editorTag = (win) => win.document.querySelector('script[data-devtool-style-editor]');

describe('style editor loader', () => {
  it('stands in without the editor: closed, no state, no editor-only methods', () => {
    const { win } = boot([], { src: '/__devtool/style-editor.abc.js' });
    const se = win.__devtool_style_editor;
    expect(se.__lazyStub).toBe(true);
    expect(se.isLoaded()).toBe(false);
    expect(se.isOpen()).toBe(false);
    expect(se.getState().isOpen).toBe(false);
    expect(se.getState().loaded).toBe(false);
    expect(se.getChanges()).toEqual([]);
    expect(se.attachChanges()).toBe(null);
    // transform.js checks typeof before calling these: absent means "not open".
    expect(typeof se.queueResize).toBe('undefined');
    expect(editorTag(win)).toBe(null);
  });

  it('loads the editor from the asset path on first open, then hands over', async () => {
    const { win } = boot([], { src: '/__devtool/style-editor.abc.js' });
    const se = win.__devtool_style_editor;
    const heldIsOpen = se.isOpen; // api.js copies methods at bundle eval
    se.open();
    const tag = editorTag(win);
    expect(tag).not.toBe(null);
    expect(tag.getAttribute('src')).toBe('/__devtool/style-editor.abc.js');
    // The browser runs the script, then fires load.
    win.eval(shipped('style-editor.js'));
    tag.onload();
    await new Promise((r) => setTimeout(r, 20));
    expect(se.isLoaded()).toBe(true);
    expect(typeof se.queueResize).toBe('function'); // editor-only methods arrived
    expect(se.isOpen()).toBe(true);
    expect(heldIsOpen()).toBe(true); // a reference held before the load delegates too
    se.close();
    expect(heldIsOpen()).toBe(false);
  });

  it('a second evaluation of the editor behind a loaded stand-in is ignored', () => {
    const { win } = boot(['style-editor']);
    const se = win.__devtool_style_editor;
    expect(se.isLoaded()).toBe(true);
    const firstGetState = se.__register;
    win.eval(shipped('style-editor.js'));
    expect(win.__devtool_style_editor).toBe(se);
    expect(se.__register).toBe(firstGetState);
  });

  it('a failed load is loud: console error, toast, rejected promise, and the next open retries', async () => {
    const toasts = [];
    const { win, logged } = boot([], { src: '/__devtool/style-editor.bad.js' });
    win.__devtool_toast = { error: (m) => toasts.push(m) };
    const se = win.__devtool_style_editor;
    const p = se.ensure();
    const tag = editorTag(win);
    tag.onerror();
    await expect(p).rejects.toThrow(/could not load \/__devtool\/style-editor\.bad\.js/);
    expect(logged.some((l) => l.includes('style editor failed to load'))).toBe(true);
    expect(toasts.length).toBe(1);
    expect(editorTag(win)).toBe(null); // the failed tag is gone
    se.open();
    expect(editorTag(win)).not.toBe(null); // retried
  });

  it('a missing asset path is loud too', async () => {
    const { win, logged } = boot([]);
    delete win.__devtool_style_editor_src;
    await expect(win.__devtool_style_editor.ensure()).rejects.toThrow(/no style editor asset path/);
    expect(logged.some((l) => l.includes('style editor failed to load'))).toBe(true);
  });

  it('Alt+Shift+I loads the editor before it is loaded, and not while typing', () => {
    const { win } = boot([], { src: '/__devtool/style-editor.abc.js' });
    const input = win.document.createElement('input');
    win.document.body.appendChild(input);
    input.dispatchEvent(new win.KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyI', bubbles: true }));
    expect(editorTag(win)).toBe(null);
    win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyI', bubbles: true }));
    expect(editorTag(win)).not.toBe(null);
  });

  it('a frame-session port that arrives before the editor is kept and handed over in order', () => {
    const { win } = boot([], { src: '/__devtool/style-editor.abc.js' });
    const se = win.__devtool_style_editor;
    // A message event as the browser delivers it: origin, data and a port.
    // Plain stand-in ports: the stand-in only keeps and hands them over.
    const post = (origin, n, port) => {
      const ev = new win.Event('message');
      Object.defineProperties(ev, {
        origin: { value: origin },
        data: { value: { __devtool_inspect_channel: true, n } },
        ports: { value: [port] },
      });
      win.dispatchEvent(ev);
    };
    post(win.location.origin, 1, { id: 'p1' });
    post('http://evil.test', 9, { id: 'p9' });
    post(win.location.origin, 2, { id: 'p2' });
    expect(editorTag(win)).not.toBe(null);
    const accepted = [];
    se.__register({ isOpen: () => false, _frameSync: { acceptPort: (port, data) => accepted.push(data.n) } });
    expect(accepted).toEqual([1, 2]); // the foreign-origin message was never kept
  });
});
