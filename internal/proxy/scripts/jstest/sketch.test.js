// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// sketch.js: keyboard shortcuts stay out of sketch's own text inputs (which
// live in the shadow-root mount), undo/redo walk the drawing history one
// state at a time in both directions, arrows keep the direction they were
// drawn in, the live page is not covered by a grid, the chrome is one dock,
// and Done hands over a digest of what each shape is over plus an image.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

// jsdom has no canvas backend: getContext returns a 2D context whose every
// method is a no-op (measureText answers a fixed width).
// Every method call is recorded in win.__canvasCalls so a test can see what
// was painted.
function stubCanvas(win) {
  win.__canvasCalls = [];
  const ctx = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return () => ({ width: 40 });
      return (...args) => { const c = [key, ...args]; c.alpha = target.globalAlpha; win.__canvasCalls.push(c); return { addColorStop() {} }; };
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
  expect(sketch.state.isActive).toBe(true);
  return { win, sketch };
}

const rect = (id, x) => ({ id, type: 'rectangle', x, y: 10, width: 50, height: 50 });

describe('sketch keyboard shortcuts', () => {
  it('leave a key typed into sketch\'s own text input alone', async () => {
    const { win, sketch } = await boot();
    // The scenario only exists when sketch mounts in a shadow root.
    expect(win.__devtoolIsShadowMount()).toBe(true);

    const el = rect('r1', 10);
    sketch.state.elements = [el];
    sketch.state.selectedElements = [el];

    // An input inside the sketch container, as editElementText creates.
    const input = win.document.createElement('input');
    sketch.state.container.appendChild(input);
    input.focus();
    expect(win.document.activeElement).not.toBe(input); // retargeted to the host

    for (const key of ['Backspace', 'Delete', 'Escape']) {
      input.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
    }
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['r1']);
    expect(sketch.state.isActive).toBe(true);
  });

  it('still act on a key pressed outside a text input', async () => {
    const { win, sketch } = await boot();
    const el = rect('r1', 10);
    sketch.state.elements = [el];
    sketch.state.selectedElements = [el];
    win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(sketch.state.elements).toEqual([]);
  });
});

describe('sketch undo / redo', () => {
  it('moves exactly one state per step in both directions', async () => {
    const { win, sketch } = await boot();
    const key = (k, mods = {}) => win.document.body.dispatchEvent(
      new win.KeyboardEvent('keydown', { key: k, ctrlKey: true, bubbles: true, ...mods }));
    const count = () => sketch.state.elements.length;

    sketch.fromJSON({ version: 1, elements: [rect('r1', 10)] });
    key('a');
    key('c');
    key('v'); // 2 elements
    key('v'); // 3 elements
    expect(count()).toBe(3);

    const seen = [];
    for (let i = 0; i < 3; i++) { sketch.undo(); seen.push(count()); }
    for (let i = 0; i < 3; i++) { sketch.redo(); seen.push(count()); }
    expect(seen).toEqual([2, 1, 1, 2, 3, 3]);

    // The keyboard shortcuts take the same path.
    key('z');
    expect(count()).toBe(2);
    key('z', { shiftKey: true });
    expect(count()).toBe(3);
    key('z');

    // A new edit after an undo drops the redo branch.
    sketch.clearAll();
    expect(count()).toBe(0);
    sketch.redo();
    expect(count()).toBe(0);
    sketch.undo();
    expect(count()).toBe(2);
  });
  it('starts a fresh history when a drawing is loaded', async () => {
    const { sketch } = await boot();
    sketch.fromJSON({ version: 1, elements: [rect('a1', 10)] });
    sketch.clearAll(); // an edit before the load: undo could return to [a1]
    sketch.state.selectedElements = [rect('a1', 10)];

    sketch.fromJSON({ version: 1, elements: [rect('b1', 10), rect('b2', 80)] });
    expect(sketch.state.selectedElements).toEqual([]);

    sketch.undo();
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['b1', 'b2']);
    sketch.redo();
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['b1', 'b2']);

    // Edits after the load are still undoable, back to the loaded drawing.
    sketch.clearAll();
    sketch.undo();
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['b1', 'b2']);
  });
});

// pointer drives one drag on the sketch canvas (jsdom's canvas rect is 0,0).
function drag(win, sketch, from, to, opts = {}) {
  const canvas = sketch.state.canvas;
  const ev = (type, p) => {
    const e = new win.MouseEvent(type, { clientX: p[0], clientY: p[1], bubbles: true, altKey: !!opts.altKey, shiftKey: !!opts.shiftKey });
    e.pointerId = 1;
    canvas.dispatchEvent(e);
  };
  ev('pointerdown', from);
  for (const p of opts.via || []) ev('pointermove', p);
  ev('pointermove', to);
  ev('pointerup', to);
}

describe('sketch arrows keep the drawn direction', () => {
  for (const [name, from, to] of [
    ['leftward', [300, 200], [100, 200]],
    ['upward', [200, 300], [200, 100]],
    ['up-left', [300, 300], [120, 80]],
    ['down-right', [100, 100], [260, 240]],
  ]) {
    it(`a ${name} drag ends its head where the pointer was released`, async () => {
      const { win, sketch } = await boot();
      sketch.setTool('arrow');
      drag(win, sketch, from, to);
      const [a] = sketch.state.elements;
      expect(a.type).toBe('arrow');
      expect([a.x, a.y]).toEqual(from);
      expect([a.x + a.width, a.y + a.height]).toEqual(to);
    });
  }

  it('still normalizes a rectangle drawn up-left to a positive box', async () => {
    const { win, sketch } = await boot();
    sketch.setTool('rectangle');
    drag(win, sketch, [300, 300], [100, 150]);
    const [r] = sketch.state.elements;
    expect([r.x, r.y, r.width, r.height]).toEqual([100, 150, 200, 150]);
  });
});

describe('sketch canvas over the live page', () => {
  it('paints no dot grid unless the grid is turned on', async () => {
    const { win, sketch } = await boot();
    win.__canvasCalls.length = 0;
    sketch.fromJSON({ version: 1, elements: [] });
    expect(win.__canvasCalls.filter((c) => c[0] === 'arc')).toHaveLength(0);
    sketch.state.showGrid = true;
    sketch.fromJSON({ version: 1, elements: [] });
    expect(win.__canvasCalls.filter((c) => c[0] === 'arc').length).toBeGreaterThan(10);
  });

  it('turns a closed freehand loop into an ellipse, and Alt keeps the stroke', async () => {
    const { win, sketch } = await boot();
    sketch.setTool('freedraw');
    const loop = [];
    for (let i = 1; i <= 24; i++) {
      const t = (i / 24) * Math.PI * 2;
      loop.push([200 + 80 * Math.cos(t), 150 + 50 * Math.sin(t)]);
    }
    drag(win, sketch, [280, 150], [281, 151], { via: loop });
    expect(sketch.state.elements.map((e) => e.type)).toEqual(['ellipse']);
    const [e] = sketch.state.elements;
    expect(e.width).toBeGreaterThan(150);
    expect(e.height).toBeGreaterThan(90);

    drag(win, sketch, [280, 150], [281, 151], { via: loop, altKey: true });
    expect(sketch.state.elements.map((e) => e.type)).toEqual(['ellipse', 'freedraw']);
  });
});

describe('sketch dock', () => {
  it('is the kit mode shell: six tools, one style button, Undo, More, and Attach', async () => {
    const { sketch } = await boot();
    const c = sketch.state.container;
    const dock = c.querySelector('#__devtool-sketch-toolbar');
    expect(dock.classList.contains('agnt-shell')).toBe(true);
    const tools = [...dock.querySelectorAll('.agnt-shell-tools [data-tool]')].map((b) => b.getAttribute('aria-label'));
    expect(tools).toEqual(['Select', 'Box', 'Ellipse', 'Arrow', 'Pen', 'Text']);
    expect(dock.querySelector('#__devtool-sketch-style')).toBeTruthy();
    expect(dock.querySelector('#__devtool-sketch-undo').getAttribute('aria-label')).toBe('Undo');
    // Attach keeps the old id and still answers to "Done" for scripted flows.
    const done = dock.querySelector('#__devtool-sketch-done');
    expect(done.hasAttribute('data-agnt-primary')).toBe(true);
    expect(done.getAttribute('aria-label')).toBe('Attach sketch');
    expect(done.textContent).toContain('Done');
    // The ink swatches live in the style popover, closed by default.
    const pop = c.querySelector('#__devtool-sketch-style-pop');
    expect(pop.hidden).toBe(true);
    expect(pop.querySelectorAll('.__devtool-sketch-swatch')).toHaveLength(5);
    // Pin, Eraser, Redo and Clear moved into More.
    const more = c.querySelector('#__devtool-sketch-sidebar');
    expect(more.style.display).toBe('none');
    for (const id of ['#__devtool-tool-marker', '#__devtool-tool-eraser', '#__devtool-sketch-redo', '#__devtool-sketch-clear']) {
      expect(more.querySelector(id), id).toBeTruthy();
    }
    c.querySelector('#__devtool-sketch-more').click();
    expect(more.style.display).toBe('block');
    expect(c.querySelectorAll('input[type="color"], input[type="number"], select')).toHaveLength(0);
  });

  it('opens on the Box tool, shown pressed, with Attach disabled until something is drawn', async () => {
    const { win, sketch } = await boot();
    const c = sketch.state.container;
    expect(sketch.state.tool).toBe('rectangle');
    expect(c.querySelector('#__devtool-tool-rectangle').getAttribute('aria-pressed')).toBe('true');
    const done = c.querySelector('#__devtool-sketch-done');
    expect(done.disabled).toBe(true);
    expect(c.querySelector('#__devtool-sketch-hint').textContent).toMatch(/Box · drag to frame an element/);
    drag(win, sketch, [100, 100], [200, 180]);
    expect(done.disabled).toBe(false);
    expect(c.querySelector('#__devtool-sketch-hint').textContent).toMatch(/1 shape/);
  });

  it('moves to the bottom edge when the top of the page holds the header', async () => {
    const { win, sketch } = await boot();
    sketch.close();
    const h1 = win.document.createElement('h1');
    h1.textContent = 'Good morning, Riley';
    win.document.body.appendChild(h1);
    win.document.elementsFromPoint = (x, y) => (y < 120 ? [h1, win.document.body] : [win.document.body]);
    sketch.init();
    const dock = sketch.state.container.querySelector('#__devtool-sketch-toolbar');
    expect(dock.getAttribute('data-edge')).toBe('bottom');
    expect(sketch.state.dockEdge).toBe('bottom');
  });

  it('steps aside from a single nav link under the edge of the centred dock', async () => {
    const { win, sketch } = await boot();
    sketch.close();
    const a = win.document.createElement('a');
    a.textContent = 'Billing';
    win.document.body.appendChild(a);
    // 1024 wide, 560 dock: centred, its left edge is x 232. The link spans 222–248.
    win.document.elementsFromPoint = (x, y) => (y < 70 && x >= 222 && x <= 248 ? [a, win.document.body] : [win.document.body]);
    sketch.init();
    const dock = sketch.state.container.querySelector('#__devtool-sketch-toolbar');
    expect(dock.getAttribute('data-edge')).toBe('top');
    expect(parseInt(dock.style.left, 10)).toBeGreaterThan(256);
  });

  it('answers single-key tool shortcuts and number keys for ink', async () => {
    const { win, sketch } = await boot();
    const key = (k) => win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
    key('v');
    expect(sketch.state.tool).toBe('select');
    key('a');
    expect(sketch.state.tool).toBe('arrow');
    key('2');
    // The user's ink is its own palette, not the error colour.
    expect(sketch.state.strokeColor.toLowerCase()).toBe('#f43f5e');
    const swatch = sketch.state.container.querySelectorAll('.__devtool-sketch-swatch')[1];
    expect(swatch.getAttribute('aria-pressed')).toBe('true');
  });

  it('edits text chromelessly at its final size: a note in the hand face, a label in the UI sans', async () => {
    const { win, sketch } = await boot();
    sketch.setTool('text');
    drag(win, sketch, [120, 80], [120, 80]);
    let input = sketch.state.container.querySelector('input.__devtool-sketch-text-input');
    expect(input).toBeTruthy();
    expect(input.style.cssText).not.toMatch(/background(-color)?: (white|#fff|rgb\(255, 255, 255\))/);
    expect(input.style.cssText).not.toMatch(/outline: 1/);
    expect(input.style.font).toContain('agnt-hand');
    expect(input.style.cssText).toContain(sketch.state.fontSize + 'px');
    input.value = 'make this the hero';
    input.dispatchEvent(new win.Event('blur'));
    expect(sketch.state.elements.map((e) => [e.text, e.role])).toEqual([['make this the hero', 'note']]);

    sketch.setTool('rectangle');
    drag(win, sketch, [300, 300], [500, 400]);
    sketch.setTool('text');
    drag(win, sketch, [320, 330], [320, 330]);
    input = sketch.state.container.querySelector('input.__devtool-sketch-text-input');
    expect(input.style.font).not.toContain('agnt-hand');
    input.value = 'Paid';
    input.dispatchEvent(new win.Event('blur'));
    expect(sketch.state.elements[2]).toMatchObject({ text: 'Paid', role: 'label' });
    // Clicked 30px into the box, the label still clears the stroke.
    sketch.setTool('text');
    drag(win, sketch, [304, 304], [304, 304]);
    input = sketch.state.container.querySelector('input.__devtool-sketch-text-input');
    input.value = 'Due';
    input.dispatchEvent(new win.Event('blur'));
    const due = sketch.state.elements[3];
    expect(due.y).toBeGreaterThanOrEqual(300 + 8);
    expect(due.x).toBeGreaterThanOrEqual(300 + 12);
  });

  it('draws a halo under ink text before the ink itself', async () => {
    const { win, sketch } = await boot();
    win.__canvasCalls.length = 0;
    sketch.fromJSON({ version: 1, elements: [{ id: 't', type: 'text', x: 10, y: 10, width: 40, height: 30, text: 'hi', fontSize: 24, strokeColor: '#f43f5e' }] });
    const names = win.__canvasCalls.map((c) => c[0]).filter((n) => n === 'strokeText' || n === 'fillText');
    expect(names).toEqual(['strokeText', 'fillText']);
  });
});

describe('sketch escape', () => {
  const esc = (win) => win.document.body.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  it('exits at once on an empty canvas', async () => {
    const { win, sketch } = await boot();
    esc(win);
    expect(sketch.state.isActive).toBe(false);
  });

  it('asks once before discarding a drawing: the first Escape only warns', async () => {
    const { win, sketch } = await boot();
    drag(win, sketch, [100, 100], [200, 180]);
    esc(win);
    expect(sketch.state.isActive).toBe(true);
    expect(sketch.state.container.querySelector('#__devtool-sketch-hint').textContent).toMatch(/Discard 1 shape\?/);
    esc(win);
    expect(sketch.state.isActive).toBe(false);
  });

  it('clears a selection before anything else', async () => {
    const { win, sketch } = await boot();
    drag(win, sketch, [100, 100], [200, 180]);
    sketch.state.selectedElements = [sketch.state.elements[0]];
    esc(win);
    expect(sketch.state.selectedElements).toEqual([]);
    expect(sketch.state.isActive).toBe(true);
  });

  it('Clear is one undoable step with an Undo action on its toast', async () => {
    const { win, sketch } = await boot();
    drag(win, sketch, [100, 100], [200, 180]);
    drag(win, sketch, [300, 100], [400, 180]);
    sketch.clearAll();
    expect(sketch.state.elements).toHaveLength(0);
    const root = win.__devtoolGetMountRoot();
    const undoBtn = [...root.querySelectorAll('[data-agnt-toast-action]')].find((b) => b.textContent === 'Undo');
    expect(undoBtn).toBeTruthy();
    undoBtn.click();
    expect(sketch.state.elements).toHaveLength(2);
  });
});

// A page with two cards and an empty band below them. elementsFromPoint is
// not in jsdom, so the test supplies the hit stack and the boxes.
function stubPage(win, opts = {}) {
  const doc = win.document;
  const main = doc.createElement('main');
  const cards = doc.createElement('div');
  cards.className = 'cards';
  const card = doc.createElement('div');
  card.className = 'card';
  card.innerHTML = '<h2>Revenue</h2><b>$48,250</b>';
  const other = doc.createElement('div');
  other.className = 'card';
  other.innerHTML = '<h2>Active users</h2>';
  cards.append(card, other);
  const panel = doc.createElement('div');
  panel.className = 'panel';
  panel.innerHTML = '<h2>Recent invoices</h2>';
  main.append(cards, panel);
  doc.body.appendChild(main);
  const box = (el, l, t, w, h) => { el.getBoundingClientRect = () => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t }); };
  box(main, 0, 0, 1024, 768);
  box(cards, 100, 100, 500, 100);
  box(card, 100, 100, 200, 100);
  box(other, 400, 100, 200, 100);
  box(panel, 100, 240, 500, 120);
  const hitList = [card, other, panel];
  doc.elementsFromPoint = (x, y) => {
    const hits = [];
    for (const el of hitList.concat(opts.extra || [])) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) hits.push(el);
    }
    return hits.concat([main, doc.body, doc.documentElement]);
  };
  return { main, cards, card, other, panel, box, hitList };
}

describe('sketch drawing aware of the page', () => {
  it('snaps a box edge to a page element edge within 6px, and Alt draws free', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    // End 4px past the card's right edge (300) and 3px off its bottom (200).
    drag(win, sketch, [96, 97], [304, 203]);
    const [r] = sketch.state.elements;
    expect([r.x, r.y, r.x + r.width, r.y + r.height]).toEqual([100, 100, 300, 200]);

    drag(win, sketch, [96, 97], [304, 203], { altKey: true });
    const r2 = sketch.state.elements[1];
    expect([r2.x, r2.y, r2.x + r2.width, r2.y + r2.height]).toEqual([96, 97, 304, 203]);
  });

  it('shows a live size readout and a target-lock tag while drawing', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    const canvas = sketch.state.canvas;
    const ev = (type, x, y) => { const e = new win.MouseEvent(type, { clientX: x, clientY: y, bubbles: true }); e.pointerId = 1; canvas.dispatchEvent(e); };
    ev('pointerdown', 92, 92);
    ev('pointermove', 308, 208);
    const c = sketch.state.container;
    const readout = c.querySelector('#__devtool-sketch-readout');
    expect(readout.hidden).toBe(false);
    expect(readout.textContent).toBe('216 × 116');
    const lock = c.querySelector('#__devtool-sketch-lock');
    expect(lock.hidden).toBe(false);
    expect(lock.textContent).toBe('Around div.card “Revenue”');
    expect(c.querySelector('#__devtool-sketch-lock-outline').hidden).toBe(false);
    ev('pointerup', 308, 208);
    expect(readout.hidden).toBe(true);
  });

  it('matches the size of an earlier box and keeps the row gap', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    drag(win, sketch, [100, 420], [250, 520], { altKey: true });
    drag(win, sketch, [266, 420], [416, 520], { altKey: true }); // gap 16
    // Third box: start 3px off the gap, end 4px off the width.
    drag(win, sketch, [435, 421], [586, 524]);
    const r = sketch.state.elements[2];
    expect(r.x).toBe(432); // 416 + 16
    expect(r.width).toBe(150);
    expect(r.height).toBe(100);
  });

  it('double-click with the Box tool frames the element under the pointer', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    const e = new win.MouseEvent('dblclick', { clientX: 150, clientY: 150, bubbles: true });
    sketch.state.canvas.dispatchEvent(e);
    const [r] = sketch.state.elements;
    expect([r.x, r.y, r.width, r.height]).toEqual([94, 94, 212, 112]);
  });

  it('a loop drawn round a card becomes a ring round that card', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.setTool('freedraw');
    const loop = [];
    for (let i = 1; i <= 24; i++) {
      const t = (i / 24) * Math.PI * 2;
      loop.push([200 + 120 * Math.cos(t), 150 + 62 * Math.sin(t)]);
    }
    drag(win, sketch, [320, 150], [321, 151], { via: loop });
    const [ring] = sketch.state.elements;
    expect(ring.type).toBe('ellipse');
    expect(ring.ringOf).toBe('div.card “Revenue”');
    expect(ring.x + ring.width / 2).toBeCloseTo(200, 0);
    expect(ring.y + ring.height / 2).toBeCloseTo(150, 0);
  });

  it('lets a selected arrow\'s head be dragged on its own, keeping the tail', async () => {
    const { win, sketch } = await boot();
    sketch.setTool('arrow');
    drag(win, sketch, [500, 500], [700, 520], { altKey: true });
    const [a] = sketch.state.elements;
    sketch.setTool('select');
    sketch.state.selectedElements = [a];
    drag(win, sketch, [698, 521], [640, 600], { altKey: true });
    expect([a.x, a.y]).toEqual([500, 500]);
    expect([a.x + a.width, a.y + a.height]).toEqual([640, 600]);
    // The tail is draggable too, and the head stays put.
    drag(win, sketch, [501, 499], [450, 450], { altKey: true });
    expect([a.x, a.y]).toEqual([450, 450]);
    expect([a.x + a.width, a.y + a.height]).toEqual([640, 600]);
  });
});

describe('sketch hand-off', () => {
  it('hands onSave a readable digest of each shape and the element it is over, plus an image', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [
      { id: 'r', type: 'rectangle', x: 96, y: 96, width: 210, height: 108, strokeColor: '#f00', strokeWidth: 4 },
      { id: 'a', type: 'arrow', x: 550, y: 150, width: -350, height: 0, strokeColor: '#f00', strokeWidth: 4 },
    ] });
    let got = null;
    sketch.onSave = (d) => { got = d; };
    sketch.saveAndClose();

    expect(sketch.state.isActive).toBe(false);
    expect(got.elementCount).toBe(2);
    expect(got.image).toMatch(/^data:image\/png;base64,/);
    expect(got.thumbnail).toMatch(/^data:image\/png;base64,/);
    expect(got.imageKind).toBe('sketch');
    expect(got.captureState).toBe('capturing');
    expect(got.summary).toBe('2 shapes: 1) box around div.card "Revenue"; 2) arrow from div.card "Active users" to div.card "Revenue"');
    const els = got.sketch.elements;
    expect(els[0].target).toMatchObject({ relation: 'around', name: 'div.card "Revenue"' });
    expect(els[1].from.name).toBe('div.card "Active users"');
    expect(els[1].to.name).toBe('div.card "Revenue"');
    expect(typeof got.compose).toBe('function');
  });

  it('folds labels into their boxes, groups a row, resolves its neighbour and keeps the words\' case', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    const box = (id, x) => ({ id, type: 'rectangle', x, y: 380, width: 150, height: 100, strokeColor: '#f59e0b', strokeWidth: 4 });
    const label = (id, x, text) => ({ id, type: 'text', x: x + 20, y: 395, width: 60, height: 30, text, fontSize: 24, strokeColor: '#f59e0b' });
    sketch.fromJSON({ version: 1, elements: [
      box('b1', 100), box('b2', 266), box('b3', 432),
      label('t1', 100, 'Paid'), label('t2', 266, 'Pending'), label('t3', 432, 'Invoiced'),
      { id: 'n', type: 'text', x: 700, y: 200, width: 120, height: 30, text: 'Match the cards', fontSize: 24, strokeColor: '#f59e0b' },
    ] });
    const d = sketch.describe();
    expect(d.items).toHaveLength(2);
    expect(d.items[0]).toBe('row of 3 equal boxes (150×100, 16px gaps) below div.panel "Recent invoices" — labels: Paid, Pending, Invoiced');
    expect(d.items[1]).toBe('note "Match the cards"');
    expect(d.summary.startsWith('7 shapes: 1) row of 3 equal boxes')).toBe(true);
    expect(d.labels).toEqual(['Paid', 'Pending', 'Invoiced', 'Match the cards']);
    expect(d.summary).not.toMatch(/paid|good morning/);
  });

  it('names a box in empty space by its neighbour, never by the page\'s first heading', async () => {
    const { win, sketch } = await boot();
    const { main } = stubPage(win);
    main.insertAdjacentHTML('afterbegin', '<h1>Good morning, Riley</h1>');
    sketch.fromJSON({ version: 1, elements: [
      { id: 'b', type: 'rectangle', x: 120, y: 380, width: 150, height: 100, strokeColor: '#f00', strokeWidth: 4 },
    ] });
    expect(sketch.describe().items[0]).toBe('box 150×100 below div.panel "Recent invoices"');
  });

  it('names a big panel by its own heading, but not the page shell', async () => {
    const { win, sketch } = await boot();
    const { main, panel, box } = stubPage(win);
    main.insertAdjacentHTML('afterbegin', '<h1>Good morning, Riley</h1>');
    box(panel, 40, 240, 940, 300); // over a quarter of 1024×768
    sketch.fromJSON({ version: 1, elements: [
      { id: 'b', type: 'rectangle', x: 120, y: 580, width: 150, height: 100, strokeColor: '#f00', strokeWidth: 4 },
    ] });
    expect(sketch.describe().items[0]).toBe('box 150×100 below div.panel "Recent invoices"');
  });

  it('a note near a shape becomes that shape\'s note', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [
      { id: 'r', type: 'rectangle', x: 96, y: 96, width: 210, height: 108, strokeColor: '#f00', strokeWidth: 4 },
      { id: 't', type: 'text', x: 320, y: 60, width: 150, height: 30, text: 'make this the hero', fontSize: 24, strokeColor: '#f00' },
    ] });
    expect(sketch.describe().items).toEqual(['box around div.card "Revenue" — note: "make this the hero"']);
  });

  it('keeps answering toJSON() with the attached drawing, and opens fresh next time', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [rect('r1', 10), rect('r2', 90)] });
    sketch.onSave = () => {};
    sketch.saveAndClose();
    expect(sketch.toJSON().elements.map((e) => e.id)).toEqual(['r1', 'r2']);
    sketch.init();
    expect(sketch.state.elements).toEqual([]);
  });

  it('an arrow from a note to just below a card points at the card, and names the note once', async () => {
    const { win, sketch } = await boot();
    const { main, box } = stubPage(win);
    box(main, 0, 0, 1024, 768);
    sketch.fromJSON({ version: 1, elements: [
      { id: 'n', type: 'text', x: 420, y: 300, width: 160, height: 30, text: 'bigger number here', fontSize: 24, strokeColor: '#f00' },
      { id: 'a', type: 'arrow', x: 470, y: 296, width: 0, height: -90, strokeColor: '#f00', strokeWidth: 4 },
    ] });
    // The head stops 6px under div.card "Active users" (bottom 200), over main.
    const items = sketch.describe().items;
    expect(items).toEqual(['arrow from note "bigger number here" to div.card "Active users"']);
  });

  it('compose reports why when the page cannot be captured, instead of failing silently', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [rect('r1', 10)] });
    let got = null;
    sketch.onSave = (d) => { got = d; };
    sketch.saveAndClose();
    const result = await new Promise((resolve) => got.compose(resolve));
    expect(result.imageKind).toBe('sketch');
    expect(result.captureState).toBe('shapes-only');
    expect(result.error).toMatch(/html2canvas unavailable/);
    expect(result.image).toMatch(/^data:image\/png/);
  });
});

describe('compare with sketch', () => {
  it('keeps the attached sketch and ghosts it back with a measured verdict per box', async () => {
    const { win, sketch } = await boot();
    const page = stubPage(win);
    sketch.fromJSON({ version: 1, elements: [
      { id: 'b1', type: 'rectangle', x: 100, y: 400, width: 150, height: 100, strokeColor: '#f59e0b', strokeWidth: 4 },
      { id: 'r', type: 'rectangle', x: 96, y: 96, width: 210, height: 108, strokeColor: '#f00', strokeWidth: 4 },
    ] });
    sketch.onSave = () => {};
    sketch.saveAndClose();
    expect(sketch.hasCompare()).toBe(true);
    const stored = JSON.parse(win.sessionStorage.getItem('__devtool_sketch_ghost'));
    expect(stored.boxes.map((b) => b.before && b.before.selector ? 'had' : 'empty')).toEqual(['empty', 'had']);
    expect(stored.reveal).toBe(true);

    // Nothing built yet: the empty-space box says so.
    let res = sketch.compare(true);
    expect(res.shown).toBe(true);
    const root = win.__devtoolGetMountRoot();
    const tags = () => [...root.querySelectorAll('#__devtool-sketch-ghost .sk-ghost-tag')].map((t) => t.textContent);
    expect(tags()).toEqual(['≠ Nothing here yet', 'Unchanged since the sketch']);
    expect(root.querySelector('#__devtool-sketch-compare').textContent).toMatch(/0 of 2 boxes/);

    // The agent's card lands 6px lower than drawn.
    const built = win.document.createElement('div');
    built.className = 'card new';
    win.document.querySelector('main').appendChild(built);
    page.box(built, 100, 406, 150, 100);
    page.hitList.push(built);
    res = sketch.compare(true);
    expect(tags()).toEqual(['✓ Built here · Δ6px', 'Unchanged since the sketch']);
    expect(res.info.verdicts[0]).toMatchObject({ status: 'built', delta: 6 });
    expect(root.querySelector('#__devtool-sketch-compare').textContent).toMatch(/1 of 2 boxes have a new or changed element/);

    sketch.compare(false);
    const g = root.querySelector('#__devtool-sketch-ghost');
    expect(!g || g.hasAttribute('data-leaving')).toBe(true);

    // Dismissed with the sketch already hidden: said once the bar is gone, so
    // agnt's own button comes back to its place.
    const seen = [];
    win.document.addEventListener('devtool:sketch-compare', (e) => {
      seen.push({ shown: e.detail.shown, bar: !!root.querySelector('#__devtool-sketch-compare') });
    });
    sketch.hideCompare();
    expect(seen).toEqual([{ shown: false, bar: false }]);
    sketch.hideCompare();
    expect(seen, 'nothing left to dismiss').toHaveLength(1);
  });

  it('holds back a box drawn inside a menu that is closed now, and says where it is', async () => {
    const { win, sketch } = await boot();
    const page = stubPage(win);
    const doc = win.document;
    const menu = doc.createElement('div');
    menu.className = 'mega';
    const foot = doc.createElement('div');
    foot.className = 'mega-foot';
    menu.appendChild(foot);
    page.main.appendChild(menu);
    page.box(menu, 600, 420, 400, 200);
    page.box(foot, 620, 560, 360, 50);
    page.hitList.push(foot, menu);
    sketch.fromJSON({ version: 1, elements: [
      { id: 'b1', type: 'rectangle', x: 100, y: 400, width: 150, height: 100, strokeColor: '#f59e0b', strokeWidth: 4 },
      { id: 'm', type: 'rectangle', x: 820, y: 570, width: 140, height: 30, strokeColor: '#f59e0b', strokeWidth: 4, label: 'Compare lamps' },
    ] });
    sketch.onSave = () => {};
    sketch.saveAndClose();
    const stored = JSON.parse(win.sessionStorage.getItem('__devtool_sketch_ghost'));
    expect(doc.querySelector(stored.hosts.m), 'premise: the box was drawn on the menu').toBe(foot);

    // The menu closes (as after a reload).
    menu.style.display = 'none';
    let res = sketch.compare(true);
    const root = win.__devtoolGetMountRoot();
    const tags = () => [...root.querySelectorAll('#__devtool-sketch-ghost .sk-ghost-tag')].map((t) => t.textContent);
    expect(res.info.verdicts.map((v) => v.status)).toEqual(['missing', 'closed']);
    expect(tags()).toEqual(['≠ Nothing here yet']);
    const bar = root.querySelector('#__devtool-sketch-compare').textContent;
    expect(bar).toMatch(/0 of 1 box has a new or changed element/);
    expect(bar).toMatch(/1 box is in a part of the page that is closed now \(div\.mega-foot\): open it and press Compare/);

    // Opened again, the box is measured like any other.
    menu.style.display = '';
    res = sketch.compare(true);
    expect(res.info.verdicts[1].status).not.toBe('closed');
    expect(tags()).toHaveLength(2);
  });

  it('treats a host that is gone from the page as missing, not closed', async () => {
    const { win, sketch } = await boot();
    const page = stubPage(win);
    const tmp = win.document.createElement('div');
    tmp.className = 'promo';
    page.main.appendChild(tmp);
    page.box(tmp, 600, 420, 300, 120);
    page.hitList.push(tmp);
    sketch.fromJSON({ version: 1, elements: [{ id: 'p', type: 'rectangle', x: 700, y: 450, width: 60, height: 40, strokeColor: '#f00', strokeWidth: 4 }] });
    sketch.onSave = () => {};
    sketch.saveAndClose();
    tmp.remove();
    page.hitList.pop();
    const res = sketch.compare(true);
    expect(res.info.verdicts[0].status).toBe('missing');
  });

  it('fades a note and its plate with the ghost instead of drawing them at full strength', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.close();
    win.__canvasCalls.length = 0;
    sketch.ghost([{ id: 'n', type: 'text', x: 150, y: 150, width: 120, height: 30, text: 'make it pop', fontSize: 24, strokeColor: '#1e1e1e', plate: true }]);
    const draws = win.__canvasCalls.filter((c) => c[0] === 'fill' || c[0] === 'fillText');
    expect(draws.length).toBeGreaterThan(0);
    for (const c of draws) expect(c.alpha, c[0]).toBeLessThanOrEqual(0.45);
  });

  it('claims no offsets when the viewport width changed', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [{ id: 'b1', type: 'rectangle', x: 100, y: 400, width: 150, height: 100, strokeColor: '#f00', strokeWidth: 4 }] });
    sketch.onSave = () => {};
    sketch.saveAndClose();
    const rec = JSON.parse(win.sessionStorage.getItem('__devtool_sketch_ghost'));
    rec.vw += 200;
    win.sessionStorage.setItem('__devtool_sketch_ghost', JSON.stringify(rec));
    const info = sketch.compareInfo();
    expect(info.layoutChanged).toBe(true);
    expect(info.sentence).toMatch(/^Page layout changed/);
    expect(info.boxes.every((b) => !b.text)).toBe(true);
  });

  it('edit() reopens sketch mode with the attached shapes', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [rect('r1', 10), rect('r2', 90)] });
    let got = null;
    sketch.onSave = (d) => { got = d; };
    sketch.saveAndClose();
    const id = got.sketchId;
    expect(sketch.edit()).toBe(true);
    expect(sketch.state.isActive).toBe(true);
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['r1', 'r2']);
    expect(sketch.state.sketchId).toBe(id);
  });
});
