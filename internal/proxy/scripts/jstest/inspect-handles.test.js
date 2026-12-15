// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// Inspect = style editor + quick-style palette + resize handles (transform.js).
// A press inside any of agnt's own surfaces is never "outside": it used to
// hide the palette, whose deselect closed the editor on the first click into
// one of its fields. Every selection path moves palette and handles; every
// deselect takes the handles away; a handle release is acked on the page.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, moduleOrder } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = `<!doctype html><html><head></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px">A</div>
  <div class="card" id="b" style="width: 120px; height: 40px">B</div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot() {
  rt = loadModules(moduleOrder().filter((n) => MODULES.has(n)), {
    html: PAGE,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  for (const s of rt.sockets) s.open();
  const rects = {
    a: { left: 20, top: 20, width: 200, height: 80 },
    b: { left: 300, top: 200, width: 120, height: 40 },
  };
  for (const id of Object.keys(rects)) {
    const r = rects[id];
    win.document.getElementById(id).getBoundingClientRect = () =>
      ({ ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top });
  }
  const root = win.__devtoolGetMountRoot();
  const shows = [];
  win.document.addEventListener('devtool:palette-show', (e) => shows.push(e.detail.element.id));
  return {
    win,
    root,
    shows,
    se: win.__devtool_style_editor,
    palette: win.__devtool_palette,
    transform: win.__devtool_transform,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    handle: (key) => root.querySelector(`[data-transform-handle="${key}"]`),
  };
}

// press dispatches the mousedown a real press starts with, from inside the
// shadow root (composed, as a browser does), then a click.
function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

function sent(type) {
  return rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === type);
}

function serverFrame(msg) {
  rt.sockets.at(-1).onmessage({ data: JSON.stringify(msg) });
}

describe('Inspect: presses inside agnt UI', () => {
  it('a press in a style-editor field keeps the editor, palette and handles', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
    expect(t.transform.isVisible()).toBe(true);

    const field = t.panel().querySelector('input');
    expect(field).not.toBeNull();
    press(t.win, field);
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
    expect(t.transform.isVisible()).toBe(true);
  });

  it('a press on a resize handle closes nothing', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.handle('se').dispatchEvent(new t.win.MouseEvent('mousedown', { bubbles: true, composed: true }));
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.palette.getState().active).toBe(true);
  });

  it('a press on the page still dismisses the palette and the unpinned editor', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    press(t.win, t.el('b'));
    await tick(10);
    expect(t.se.isOpen()).toBe(false);
    expect(t.palette.getState().active).toBe(false);
    expect(t.transform.isVisible()).toBe(false);
  });
});

describe('Inspect: selection and deselection', () => {
  it('Re-select keeps the editor open and moves palette and handles to the new element', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const reselect = [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element');
    press(t.win, reselect);
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.se.getState().selecting).toBe(true);

    t.win.document.elementFromPoint = () => t.el('b');
    const overlay = t.root.querySelector('#__devtool-style-overlay');
    overlay.dispatchEvent(new t.win.MouseEvent('mousemove', { bubbles: true, composed: true, clientX: 310, clientY: 210 }));
    await tick(10);
    press(t.win, overlay);
    await tick(10);

    expect(t.se.isOpen()).toBe(true);
    expect(t.se.getState().selector).toContain('b');
    expect(t.shows.at(-1)).toBe('b');
    expect(t.palette.getState().active).toBe(true);
    // Handles sit on #b's box (300,200 120×40): the se corner at its bottom-right.
    const se = t.handle('se');
    expect(parseFloat(se.style.left)).toBe(300 + 120 - 5);
    expect(parseFloat(se.style.top)).toBe(200 + 40 - 5);
  });

  it('a palette hide (Escape) takes the handles away and leaves the editor open', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.palette.hide();
    expect(t.se.isOpen()).toBe(true);
    expect(t.transform.isVisible()).toBe(false);
    expect(t.handle('se').style.display).toBe('none');
  });

  it('closing the editor takes the handles away', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.se.close();
    expect(t.transform.isVisible()).toBe(false);
    expect(t.handle('se').style.display).toBe('none');
    expect(t.palette.getState().active).toBe(false);
  });

  it('deleting the element from the palette closes the editor', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.el('a').remove();
    t.palette.hide();
    expect(t.se.isOpen()).toBe(false);
  });
});

describe('Inspect: handle drag', () => {
  async function drag(t, dx, dy) {
    const h = t.handle('se');
    const ev = (type, x, y) => new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
    h.dispatchEvent(ev('pointerdown', 220, 100));
    t.win.document.dispatchEvent(ev('pointermove', 220 + dx, 100 + dy));
  }
  function release(t, x, y) {
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: x, clientY: y }));
  }
  const readout = (t) => t.root.querySelector('[data-transform-readout]');
  const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent);

  it('shows a snapped W × H readout mid-drag, removes it on release, and refreshes the editor', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const resized = [];
    t.win.document.addEventListener('devtool:transform-resized', (e) => resized.push(e.detail.props));
    await drag(t, 41, 19); // 241 × 99 → snapped to the 4/8px grid: 240 × 100
    expect(readout(t)).not.toBeNull();
    expect(readout(t).textContent).toBe('240 × 100');
    release(t, 261, 119);
    expect(readout(t)).toBeNull();
    expect(resized).toEqual([{ width: '240px', height: '100px' }]);
    const edits = sent('design_edit');
    expect(edits).toHaveLength(1);
    expect(edits[0].data.client_id).toMatch(/^resize-/);
    expect(edits[0].data.deltas).toEqual({ width: '240px', height: '100px' });
  });

  it('says on the page what became of the edit', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    for (const [status, want] of [
      ['logged', 'No AI session is attached'],
      ['delivered', 'Sent to your AI'],
      ['failed', 'not sent'],
    ]) {
      await drag(t, 41, 19);
      release(t, 261, 119);
      const id = sent('design_edit').at(-1).data.client_id;
      serverFrame({ type: 'panel_ack', client_id: id, status, error: status === 'failed' ? 'refused' : undefined });
      await tick(10);
      expect(toasts(t).join('\n')).toContain(want);
    }
  });

  it('a release with the socket down is a visible failure', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    for (const s of rt.sockets) s.readyState = 3;
    await drag(t, 41, 19);
    release(t, 261, 119);
    await tick(10);
    expect(toasts(t).join('\n')).toContain('not connected');
  });
});
