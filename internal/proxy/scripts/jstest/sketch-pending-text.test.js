// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// sketch.js: text typed with the Text tool lives in an inline editor until
// Enter, Escape, blur or the next click commits it. A reader that runs in
// between (an agent's toJSON(), a capture script that typed and then read the
// drawing back) used to get the drawing WITHOUT the typed words. toJSON() now
// carries the in-progress text, marked pending, without committing it.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function stubCanvas(win) {
  const ctx = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return () => ({ width: 40 });
      return () => ({ addColorStop() {} });
    },
    set(target, key, value) { target[key] = value; return true; },
  });
  win.HTMLCanvasElement.prototype.getContext = () => ctx;
  win.HTMLCanvasElement.prototype.toDataURL = function() { return 'data:image/png;base64,U0tFVENI'; };
}

async function boot() {
  rt = loadModules(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'toast', 'sketch'], {
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      stubCanvas(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  const sketch = win.__devtool_sketch;
  sketch.init();
  return { win, sketch };
}

// click: one press-release on the sketch canvas, as the Text tool sees a click.
function click(win, sketch, x, y) {
  const canvas = sketch.state.canvas;
  for (const type of ['pointerdown', 'pointerup']) {
    const e = new win.MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
    e.pointerId = 1;
    canvas.dispatchEvent(e);
  }
}

// type: key by key, the way a keyboard fills a focused input (keydown, the
// character lands, input event, keyup).
function type(win, input, text) {
  for (const ch of text) {
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: ch, bubbles: true, composed: true }));
    input.value += ch;
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    input.dispatchEvent(new win.KeyboardEvent('keyup', { key: ch, bubbles: true, composed: true }));
  }
}

const editor = (sketch) => sketch.state.container.querySelector('input.__devtool-sketch-text-input');
const texts = (sketch) => sketch.toJSON().elements.filter((e) => e.type === 'text');

describe('sketch text still being typed', () => {
  it('shows up in toJSON() as pending text, without committing or closing the editor', async () => {
    const { win, sketch } = await boot();
    sketch.setTool('text');
    click(win, sketch, 120, 80);
    const input = editor(sketch);
    expect(input).toBeTruthy();
    type(win, input, 'rings + $ saved');

    const pending = texts(sketch);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ text: 'rings + $ saved', pending: true, role: 'note' });
    // Reading is side-effect free: the editor is still open, nothing committed.
    expect(editor(sketch)).toBe(input);
    expect(sketch.state.elements).toHaveLength(0);

    // Enter commits: the same words, no longer pending, exactly once.
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const committed = texts(sketch);
    expect(committed).toHaveLength(1);
    expect(committed[0].text).toBe('rings + $ saved');
    expect(committed[0].pending).toBeUndefined();
    expect(committed[0].id).toBe(pending[0].id);
  });

  it('shows an edit in progress in place of the old words', async () => {
    const { win, sketch } = await boot();
    sketch.fromJSON({ version: 1, elements: [{ id: 't1', type: 'text', x: 10, y: 10, width: 40, height: 30, text: 'kayak', fontSize: 24 }] });
    // Double-click opens the editor on the existing text.
    sketch.state.canvas.dispatchEvent(new win.MouseEvent('dblclick', { clientX: 20, clientY: 20, bubbles: true }));
    const input = editor(sketch);
    expect(input).toBeTruthy();
    type(win, input, ' 77%');
    expect(texts(sketch).map((e) => [e.id, e.text, e.pending])).toEqual([['t1', 'kayak 77%', true]]);
    expect(sketch.state.elements[0].text).toBe('kayak'); // not committed by the read
  });

  it('adds nothing while the editor is empty (near miss)', async () => {
    const { win, sketch } = await boot();
    sketch.setTool('text');
    click(win, sketch, 120, 80);
    expect(editor(sketch)).toBeTruthy();
    expect(texts(sketch)).toEqual([]);
    type(win, editor(sketch), '   ');
    expect(texts(sketch)).toEqual([]);
  });
});
