// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// sketch.js digest: shapes are named by their real kind (circles are not
// "boxes"), and a group drawn inside one page element is placed "inside" that
// element (found through window.__devtool_page), not by the nearest neighbour.
// Only shapes with no holder smaller than the page frame fall back to
// relative placement ("above footer").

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
  rt = loadModules(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast', 'sketch'], {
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
  expect(typeof win.__devtool_page.elementsFromPoint).toBe('function');
  const sketch = win.__devtool_sketch;
  sketch.init();
  return { win, sketch };
}

// A dashboard in the shape of the Tidepool demo (1024×768 viewport):
//   main
//     section#tx    .panel-head > h2 "Recent activity"   (40..500 × 100..420)
//     section#goals .panel-head > h2 "Goals"             (520..980 × 100..420)
//       div#goals-empty  "No goals yet."                (540..960 × 160..400)
//     h1 "Pricing"                                       (40..980 × 450..480)
//     div.todo  "TODO: pricing cards"                    (40..980 × 490..700)
//     footer                                             (40..980 × 720..760)
function stubPage(win) {
  const doc = win.document;
  const main = doc.createElement('main');
  main.innerHTML =
    '<section class="panel tx" id="tx"><div class="panel-head"><h2>Recent activity</h2></div><table class="tx-table"></table></section>' +
    '<section class="panel goals" id="goals"><div class="panel-head"><h2>Goals</h2></div>' +
    '<div class="empty" id="goals-empty"><p>No goals yet.</p></div></section>' +
    '<h1>Pricing</h1><div class="todo">TODO: pricing cards</div><footer>footer</footer>';
  doc.body.appendChild(main);
  const $ = (s) => main.querySelector(s);
  const els = {
    main, tx: $('#tx'), txHead: $('#tx .panel-head'), goals: $('#goals'), goalsHead: $('#goals .panel-head'),
    empty: $('#goals-empty'), h1: $('h1'), todo: $('.todo'), footer: $('footer'),
  };
  const box = (el, l, t, w, h) => { el.getBoundingClientRect = () => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t }); };
  box(main, 0, 0, 1024, 768);
  box(els.tx, 40, 100, 460, 320);
  box(els.txHead, 40, 100, 460, 50);
  box(els.goals, 520, 100, 460, 320);
  box(els.goalsHead, 520, 100, 460, 50);
  box(els.empty, 540, 160, 420, 240);
  box(els.h1, 40, 450, 940, 30);
  box(els.todo, 40, 490, 940, 210);
  box(els.footer, 40, 720, 940, 40);
  // Hit test, topmost first: the deepest boxes that contain the point.
  const order = [els.empty, els.txHead, els.goalsHead, els.tx, els.goals, els.h1, els.todo, els.footer];
  doc.elementsFromPoint = (x, y) => order.filter((el) => {
    const r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }).concat([main, doc.body, doc.documentElement]);
  return els;
}

const ellipse = (id, x, y, w, h) => ({ id, type: 'ellipse', x, y, width: w, height: h, strokeColor: '#f00', strokeWidth: 3 });
const rectangle = (id, x, y, w, h) => ({ id, type: 'rectangle', x, y, width: w, height: h, strokeColor: '#f00', strokeWidth: 3 });

describe('sketch digest: shape kinds', () => {
  it('calls a row of ellipses drawn as rings "circles", never "boxes"', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [
      ellipse('c1', 560, 200, 120, 120), ellipse('c2', 690, 200, 120, 120), ellipse('c3', 820, 200, 120, 120),
    ] });
    const d = sketch.describe();
    expect(d.items).toHaveLength(1);
    expect(d.items[0]).toMatch(/^row of 3 equal circles \(120×120, 10px gaps\)/);
    expect(d.summary).not.toMatch(/box/);
  });

  it('names a single oval an ellipse, a round one a circle, and a mixed row "shapes"', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [ellipse('o', 560, 200, 200, 80)] });
    expect(sketch.describe().items[0]).toMatch(/^ellipse 200×80 /);

    sketch.fromJSON({ version: 1, elements: [ellipse('c', 560, 200, 100, 100)] });
    expect(sketch.describe().items[0]).toMatch(/^circle 100×100 /);

    sketch.fromJSON({ version: 1, elements: [
      rectangle('b1', 560, 200, 120, 120), ellipse('c2', 690, 200, 120, 120), rectangle('b3', 820, 200, 120, 120),
    ] });
    expect(sketch.describe().items[0]).toMatch(/^row of 3 equal shapes \(2 boxes, 1 circle, 120×120, 10px gaps\)/);
  });
});

describe('sketch digest: placement', () => {
  it('a row drawn in an empty panel is "inside" it, named by its heading, not left of its neighbour', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [
      ellipse('c1', 560, 200, 120, 120), ellipse('c2', 690, 200, 120, 120), ellipse('c3', 820, 200, 120, 120),
    ] });
    const d = sketch.describe();
    expect(d.items[0]).toBe('row of 3 equal circles (120×120, 10px gaps) inside Goals (div#goals-empty)');
    expect(d.items[0]).not.toMatch(/left of|right of|above|below/);
    const els = sketch.toJSON().elements;
    for (const el of els) {
      expect(el.container).toMatchObject({ relation: 'inside', name: 'Goals (div#goals-empty)' });
      expect(el.target).toMatchObject({ relation: 'inside', name: 'Goals (div#goals-empty)' });
      expect(el.container.selector).toMatch(/goals-empty/);
    }
  });

  it('a single shape inside a panel is inside it too', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [ellipse('c', 600, 200, 100, 100)] });
    expect(sketch.describe().items[0]).toBe('circle 100×100 inside Goals (div#goals-empty)');
  });

  it('pricing boxes drawn over a heading-less placeholder are inside it, by selector', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    sketch.fromJSON({ version: 1, elements: [
      rectangle('p1', 80, 520, 280, 150), rectangle('p2', 380, 520, 280, 150), rectangle('p3', 680, 520, 280, 150),
    ] });
    const d = sketch.describe();
    // The page's h1 "Pricing" sits in main (the page frame), so it is not the
    // placeholder's heading.
    expect(d.items[0]).toBe('row of 3 equal boxes (280×150, 20px gaps) inside div.todo');
  });

  it('near miss: a row spanning two sections has no single holder and is placed by its neighbour', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    // One circle in Recent activity, one in Goals: only main holds both.
    sketch.fromJSON({ version: 1, elements: [
      ellipse('c1', 360, 200, 120, 120), ellipse('c2', 560, 200, 120, 120),
    ] });
    const d = sketch.describe();
    expect(d.items[0]).not.toMatch(/inside/);
    expect(d.items[0]).toMatch(/^row of 2 equal circles \(120×120, 80px gaps\) (above|below|left of|right of) /);
    for (const el of sketch.toJSON().elements) expect(el.container).toBeUndefined();
  });

  it('near miss: a shape overshooting its panel by more than a stroke falls back too', async () => {
    const { win, sketch } = await boot();
    stubPage(win);
    // goals-empty ends at y=400; this circle ends at 440, so goals (420) does
    // not hold it either.
    sketch.fromJSON({ version: 1, elements: [ellipse('c', 600, 340, 100, 100)] });
    expect(sketch.describe().items[0]).not.toMatch(/inside/);
  });
});
