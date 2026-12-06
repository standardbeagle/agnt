// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// indicator.js openSketch(): Done attaches the sketch with its image and a
// readable summary. sketch_capture carries the PNG (the proxy saves it and
// puts the file path in the panel message), the panel keeps a chip labelled
// with the shape count, and the stored attachment does not resend the base64
// inside panel_message.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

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

describe('openSketch attach', { timeout: 30_000 }, () => {
  it('sends the sketch image and a readable summary, and keeps base64 out of the stored chip', async () => {
    rt = await loadIndicator({ before: stubCanvas });
    const { ind, root, win } = rt;
    rt.sockets[0].open();
    ind.togglePanel(true);
    const sketchBtn = [...root.querySelectorAll('button.__devtool-tool-btn')].find((b) => /Sketch/.test(b.textContent));
    sketchBtn.click();
    const sketch = win.__devtool_sketch;
    expect(sketch.state.isActive).toBe(true);
    sketch.fromJSON({ version: 1, elements: [
      { id: 'r1', type: 'rectangle', x: 10, y: 10, width: 120, height: 60, strokeColor: '#f00', strokeWidth: 4 },
      { id: 't1', type: 'text', x: 20, y: 90, width: 80, height: 24, text: 'hero', fontSize: 24, strokeColor: '#f00' },
    ] });
    sketch.state.container.querySelector('#__devtool-sketch-done').click();

    const caps = rt.sockets[0].sent.filter((m) => m.type === 'sketch_capture');
    expect(caps).toHaveLength(1);
    expect(caps[0].data.data.image).toMatch(/^data:image\/png;base64,/);
    expect(caps[0].data.data.elementCount).toBe(2);

    expect(ind.state.attachments).toHaveLength(1);
    const att = ind.state.attachments[0];
    expect(att.label).toBe('Sketch · 2 shapes');
    // The note sits under the box, so it is folded into it as its note.
    expect(att.summary).toMatch(/^2 shapes: 1\) box 120×60 .* — note: "hero"$/);
    expect(att.data.captureState).toBe('capturing');
    expect(att.data.caption).toBe('hero · 1 box');
    expect(att.data.editable).toBe(true);
    expect(att.data.image).toBeUndefined();
    expect(att.data.shapes).toHaveLength(1);
    expect(ind.state.isExpanded).toBe(true);
  });

  it('re-attaching an edited sketch replaces its chip instead of adding a second one', async () => {
    rt = await loadIndicator({ before: stubCanvas });
    const { ind, root, win } = rt;
    rt.sockets[0].open();
    ind.togglePanel(true);
    const sketchBtn = [...root.querySelectorAll('button.__devtool-tool-btn')].find((b) => /Sketch/.test(b.textContent));
    sketchBtn.click();
    const sketch = win.__devtool_sketch;
    sketch.fromJSON({ version: 1, elements: [{ id: 'r1', type: 'rectangle', x: 10, y: 10, width: 120, height: 60, strokeColor: '#f00', strokeWidth: 4 }] });
    sketch.state.container.querySelector('#__devtool-sketch-done').click();
    expect(ind.state.attachments).toHaveLength(1);
    const first = ind.state.attachments[0].id;

    // "Edit sketch" (the chip or the compare pill) reopens the same drawing.
    expect(typeof sketch.attachHandler).toBe('function');
    expect(sketch.edit()).toBe(true);
    expect(sketch.state.elements.map((e) => e.id)).toEqual(['r1']);
    sketch.state.elements.push({ id: 'r2', type: 'rectangle', x: 200, y: 10, width: 120, height: 60, strokeColor: '#f00', strokeWidth: 4 });
    sketch.state.container.querySelector('#__devtool-sketch-done').click();
    expect(ind.state.attachments).toHaveLength(1);
    expect(ind.state.attachments[0].id).not.toBe(first);
    expect(ind.state.attachments[0].label).toBe('Sketch · 2 shapes');
  });
});
