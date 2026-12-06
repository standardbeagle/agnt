// @vitest-environment node
// The sketch attachment chip: a readable thumbnail, sketch.js's caption
// (clamped, full text in the tooltip), a hint while the page image is pending
// or after it failed, and Edit, which reopens the drawing through
// __devtool_sketch.edit(sketchId). The existing hooks (.__devtool-chip,
// .__devtool-chip-label, data-id) are unchanged.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const THUMB = 'data:image/png;base64,iVBORw0KGgo=';
const CAPTION = 'Row of 3 boxes below Recent invoices · Paid, Pending, Invoiced';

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

async function boot(opts = {}) {
  rt = await loadIndicator({ role: 'chrome', ...opts });
  rt.ind.togglePanel(true);
  const chip = () => rt.root.querySelector('#__devtool-attachments .__devtool-chip[data-type="sketch"]');
  return { ...rt, chip };
}

const sketchData = (over = {}) => ({
  label: 'Sketch · 3 shapes', elementCount: 3, thumbnail: THUMB, caption: CAPTION,
  labels: ['Paid', 'Pending', 'Invoiced'], elements: [{ type: 'rectangle' }, { type: 'text', text: 'Paid' }],
  sketchId: 'sk-1', captureState: 'page', editable: true, ...over,
});

describe('sketch chip', { timeout: 30_000 }, () => {
  it('shows the whole caption (clamped, full in the tooltip) beside a readable thumbnail', async () => {
    const t = await boot();
    t.ind.addAttachment('sketch', sketchData());
    await wait(50);
    const c = t.chip();
    const label = c.querySelector('.__devtool-chip-label');
    expect(label.textContent).toBe(CAPTION);
    expect(label.title).toBe(CAPTION);
    expect(c.title).toBe('Sketch · 3 shapes — ' + CAPTION);
    expect(label.style.webkitLineClamp || label.style.cssText).toMatch(/2/);
    const thumb = c.querySelector('.__devtool-chip-thumb');
    expect(thumb.style.width).toBe('84px');
    expect(thumb.style.height).toBe('54px');
    expect(thumb.querySelector('img').getAttribute('src')).toBe(THUMB);
    // A captured page needs no hint.
    expect(c.querySelector('.__devtool-chip-capture').hidden).toBe(true);
  });

  it('says what the image holds while the page capture is pending and after it failed', async () => {
    const t = await boot();
    t.ind.addAttachment('sketch', sketchData({ captureState: 'capturing' }));
    await wait(50);
    const hint = () => t.chip().querySelector('.__devtool-chip-capture');
    expect(hint().hidden).toBe(false);
    expect(hint().textContent).toBe('Adding the page…');
    expect(hint().dataset.state).toBe('capturing');
    // compose() updates the stored data in place; the hint follows it.
    const data = t.ind.state.attachments[0].data;
    data.captureState = 'shapes-only';
    data.imageError = 'capture timed out';
    await wait(400);
    expect(hint().textContent).toBe('Shapes only · no page image');
    expect(hint().title).toBe('The image your AI gets shows the sketch alone: capture timed out');
  });

  it('Edit reopens the drawing by its sketchId and closes the panel; no Edit when not editable', async () => {
    const t = await boot();
    const calls = [];
    t.win.__devtool_sketch.edit = (id) => { calls.push(id); return true; };
    t.ind.addAttachment('sketch', sketchData());
    await wait(50);
    const edit = t.chip().querySelector('button.__devtool-chip-edit');
    expect(edit.textContent).toBe('Edit');
    edit.click();
    expect(calls).toEqual(['sk-1']);
    expect(t.ind.state.isExpanded).toBe(false);

    t.ind.togglePanel(true);
    t.ind.addAttachment('sketch', sketchData({ sketchId: 'sk-2', editable: false }));
    await wait(50);
    const chips = [...t.root.querySelectorAll('.__devtool-chip[data-type="sketch"]')];
    expect(chips).toHaveLength(2);
    expect(chips[1].querySelector('.__devtool-chip-edit')).toBeNull();
  });

  it('reopens the panel when the drawing cannot be reopened', async () => {
    const t = await boot();
    t.win.__devtool_sketch.edit = () => false;
    t.ind.addAttachment('sketch', sketchData());
    await wait(50);
    t.chip().querySelector('.__devtool-chip-edit').click();
    expect(t.ind.state.isExpanded).toBe(true);
  });

  it('a real Done carries the caption and capture state onto the chip, and Edit reopens the same drawing', async () => {
    const t = await boot({ before: stubCanvas });
    const sketchBtn = [...t.root.querySelectorAll('button.__devtool-tool-btn')].find((b) => /Sketch/.test(b.textContent));
    sketchBtn.click();
    const sketch = t.win.__devtool_sketch;
    sketch.fromJSON({ version: 1, elements: [
      { id: 'r1', type: 'rectangle', x: 10, y: 10, width: 120, height: 60, strokeColor: '#f00', strokeWidth: 4 },
      { id: 't1', type: 'text', x: 20, y: 90, width: 80, height: 24, text: 'hero', fontSize: 24, strokeColor: '#f00' },
    ] });
    sketch.state.container.querySelector('#__devtool-sketch-done').click();
    await wait(50);
    const c = t.chip();
    expect(c.querySelector('.__devtool-chip-label').textContent).toBe('hero · 1 box');
    const st = t.ind.state.attachments[0].data.captureState;
    const hint = c.querySelector('.__devtool-chip-capture');
    expect(hint.dataset.state).toBe(st);
    expect(hint.hidden).toBe(st === 'page');
    c.querySelector('.__devtool-chip-edit').click();
    expect(sketch.state.isActive).toBe(true);
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['r1', 't1']);
  });
});
