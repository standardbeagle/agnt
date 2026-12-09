// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// sketch.js page previews: Make room (drag a page section down to open a
// real gap above it, described to the AI, put back on undo, clear and close)
// and New page in this layout (the app's header, nav and footer stay, its
// content area shows empty). Each has a near miss that must refuse, with the
// reason in the hint, and leave the page alone.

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

async function boot(html) {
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
  const holder = win.document.createElement('div');
  holder.innerHTML = html;
  while (holder.firstChild) win.document.body.appendChild(holder.firstChild);
  const sketch = win.__devtool_sketch;
  sketch.init();
  return { win, doc: win.document, sketch };
}

// Lays out elements by id: [left, top, width, height]; hit tests return the
// deepest boxes holding the point, then the body.
function layout(win, boxes) {
  const doc = win.document;
  const els = Object.keys(boxes).map((sel) => {
    const el = doc.querySelector(sel);
    const [l, t, w, h] = boxes[sel];
    el.getBoundingClientRect = () => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t });
    return el;
  });
  doc.elementsFromPoint = (x, y) => els.filter((el) => {
    const r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  }).reverse().concat([doc.body, doc.documentElement]);
}

function drag(win, sketch, from, to) {
  const c = sketch.state.canvas;
  const ev = (type, p) => c.dispatchEvent(new win.MouseEvent(type, { clientX: p[0], clientY: p[1], bubbles: true }));
  ev('pointerdown', from);
  ev('pointermove', [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
  ev('pointermove', to);
  ev('pointerup', to);
}

const hint = (sketch) => sketch.state.ui.hint.textContent;

const LAUNCH = '<header id="top" style="position:fixed">Brand</header>' +
  '<main><section id="hero"><h1>Light, folded</h1></section>' +
  '<section id="features"><h2>Designed for the desk</h2><div class="card">Card</div></section></main>' +
  '<footer>Footer</footer>';
const LAUNCH_BOXES = {
  '#top': [0, 0, 1024, 60], main: [0, 60, 1024, 900], '#hero': [0, 60, 1024, 240],
  '#features': [0, 300, 1024, 400], '#features .card': [40, 360, 300, 200], footer: [0, 960, 1024, 80],
};

describe('sketch: Make room', () => {
  it('drags a section down, opens a real gap, and tells the AI what goes there', async () => {
    const { win, doc, sketch } = await boot(LAUNCH);
    layout(win, LAUNCH_BOXES);
    sketch.setTool('room');
    drag(win, sketch, [500, 420], [500, 740]);

    const features = doc.querySelector('#features');
    expect(features.style.getPropertyValue('margin-top')).toBe('320px');
    expect(features.style.getPropertyPriority('margin-top')).toBe('important');
    const room = sketch.toJSON().elements.find((e) => e.type === 'room');
    expect(room).toMatchObject({ gap: 320, x: 0, y: 300, width: 1024, height: 320 });
    expect(room.selector).toMatch(/features/);
    expect(hint(sketch)).toMatch(/Room made: 320px above section#features/);

    // A box drawn in the gap belongs to the new space, not to a neighbour.
    sketch.fromJSON({ version: 1, elements: sketch.toJSON().elements.concat([
      { id: 'b1', type: 'rectangle', x: 40, y: 340, width: 400, height: 100, strokeColor: '#f00', strokeWidth: 3, label: '' },
    ]) });
    const d = sketch.describe();
    expect(d.items[0]).toBe('make room: move section#features "Designed for the desk" down 320px; the new content drawn in the 320px gap above it goes there');
    expect(d.items[1]).toBe('box 400×100 in the new space above section#features "Designed for the desk"');
    const box = sketch.toJSON().elements.find((e) => e.id === 'b1');
    expect(box.target).toMatchObject({ relation: 'new-space' });
    expect(box.target.selector).toMatch(/features/);
  });

  it('dragging the same section again resizes its one room', async () => {
    const { win, doc, sketch } = await boot(LAUNCH);
    layout(win, LAUNCH_BOXES);
    sketch.setTool('room');
    drag(win, sketch, [500, 420], [500, 620]);
    drag(win, sketch, [500, 420], [500, 520]);
    const rooms = sketch.toJSON().elements.filter((e) => e.type === 'room');
    expect(rooms).toHaveLength(1);
    expect(rooms[0].gap).toBe(300);
    expect(doc.querySelector('#features').style.getPropertyValue('margin-top')).toBe('300px');
  });

  it('puts the page back on undo, redo moves it again, and clear and close revert it', async () => {
    const { win, doc, sketch } = await boot(LAUNCH);
    layout(win, LAUNCH_BOXES);
    const features = doc.querySelector('#features');
    features.style.setProperty('margin-top', '8px');
    sketch.setTool('room');
    drag(win, sketch, [500, 420], [500, 620]);
    expect(features.style.getPropertyValue('margin-top')).toBe('208px');

    sketch.undo();
    expect(features.style.getPropertyValue('margin-top')).toBe('8px');
    expect(features.style.getPropertyPriority('margin-top')).toBe('');
    sketch.redo();
    expect(features.style.getPropertyValue('margin-top')).toBe('208px');

    sketch.clearAll();
    expect(features.style.getPropertyValue('margin-top')).toBe('8px');
    sketch.undo();
    expect(features.style.getPropertyValue('margin-top')).toBe('208px');

    sketch.close('api');
    expect(features.style.getPropertyValue('margin-top')).toBe('8px');
  });

  it('near miss: no section under the pointer, or a pinned header, refuses and leaves the page alone', async () => {
    const { win, doc, sketch } = await boot(LAUNCH);
    layout(win, LAUNCH_BOXES);
    sketch.setTool('room');
    drag(win, sketch, [500, 1200], [500, 1500]); // below everything: body only
    expect(hint(sketch)).toBe('No page section under the pointer to move');

    const getCS = win.getComputedStyle;
    win.getComputedStyle = (el) => (el.id === 'top' ? { position: 'fixed', marginTop: '0px' } : getCS(el));
    drag(win, sketch, [500, 30], [500, 330]);
    expect(hint(sketch)).toMatch(/header#top .* is pinned \(position: fixed\), so moving it opens no space/);

    expect(sketch.toJSON().elements).toHaveLength(0);
    for (const el of doc.querySelectorAll('header, section, main, footer')) {
      expect(el.style.getPropertyValue('margin-top')).toBe('');
    }
  });

  it('a short drag is not a room', async () => {
    const { win, doc, sketch } = await boot(LAUNCH);
    layout(win, LAUNCH_BOXES);
    sketch.setTool('room');
    drag(win, sketch, [500, 420], [500, 426]);
    expect(sketch.toJSON().elements).toHaveLength(0);
    expect(doc.querySelector('#features').style.getPropertyValue('margin-top')).toBe('');
  });
});

describe('sketch: New page in this layout', () => {
  it('keeps the header and footer, empties <main>, and says so to the AI; off puts it back', async () => {
    const { win, doc, sketch } = await boot(LAUNCH);
    layout(win, LAUNCH_BOXES);
    const hero = doc.querySelector('#hero');
    hero.style.setProperty('display', 'grid');
    expect(sketch.blankPage(true)).toBe(true);
    expect(hero.style.getPropertyValue('display')).toBe('none');
    expect(doc.querySelector('#features').style.getPropertyValue('display')).toBe('none');
    expect(doc.querySelector('#top').style.getPropertyValue('display')).toBe('');
    expect(doc.querySelector('footer').style.getPropertyValue('display')).toBe('');
    expect(doc.querySelector('main').style.getPropertyValue('min-height')).not.toBe('');

    sketch.fromJSON({ version: 1, elements: [
      { id: 'b1', type: 'rectangle', x: 40, y: 120, width: 400, height: 100, strokeColor: '#f00', strokeWidth: 3 },
    ] });
    const d = sketch.describe();
    expect(d.summary).toMatch(/^New page in this app's layout \(as on \/[^)]*\): keep its header, navigation and footer; main is shown empty, and what is drawn in it is the new page's content\. 1 shape: 1\) box/);
    expect(sketch.toJSON().page).toMatchObject({ mode: 'new-page', content: 'html > body > main' });

    sketch.blankPage(false);
    expect(hero.style.getPropertyValue('display')).toBe('grid');
    expect(doc.querySelector('#features').style.getPropertyValue('display')).toBe('');
    expect(doc.querySelector('main').style.getPropertyValue('min-height')).toBe('');
    expect(sketch.toJSON().page).toBeNull();
    expect(sketch.describe().summary).toMatch(/^1 shape: /);
  });

  it('finds the content block beside a header inside a single app wrapper (no <main>)', async () => {
    const { win, doc, sketch } = await boot('<div id="root"><nav>Menu</nav><div class="page"><p>Old content</p></div><footer>F</footer></div>');
    layout(win, { '#root': [0, 0, 1024, 900], nav: [0, 0, 1024, 60], '.page': [0, 60, 1024, 760], footer: [0, 820, 1024, 80] });
    expect(sketch.blankPage(true)).toBe(true);
    expect(doc.querySelector('.page p').style.getPropertyValue('display')).toBe('none');
    expect(doc.querySelector('nav').style.getPropertyValue('display')).toBe('');
    sketch.close('api');
    expect(doc.querySelector('.page p').style.getPropertyValue('display')).toBe('');
  });

  it('near miss: no <main> and no header, nav or footer refuses with the reason', async () => {
    const { win, doc, sketch } = await boot('<div class="a"><p>One</p></div><div class="b"><p>Two</p></div>');
    layout(win, { '.a': [0, 0, 1024, 400], '.b': [0, 400, 1024, 400] });
    expect(sketch.blankPage(true)).toBe(false);
    expect(hint(sketch)).toBe('Cannot find this page\'s content area: no <main>, and no block beside a header, nav or footer');
    for (const p of doc.querySelectorAll('p')) expect(p.style.getPropertyValue('display')).toBe('');
    expect(sketch.toJSON().page).toBeNull();
  });
});

describe('sketch: names skip hidden headings', () => {
  // The hidden menu comes first, as a heading the header's name would pick.
  const MENU = '<header class="nav"><div class="mega" hidden><h4>Lamps</h4></div><span class="site-title">Brand</span></header>' +
    '<main><section id="body"><p>Body</p></section></main>';
  const BOXES = { 'header.nav': [0, 0, 1024, 80], main: [0, 80, 1024, 600], '#body': [0, 80, 1024, 600] };

  it('a closed menu\'s heading does not name the header that holds it', async () => {
    const { win, sketch } = await boot(MENU);
    layout(win, BOXES);
    sketch.setTool('room');
    drag(win, sketch, [500, 40], [500, 140]);
    expect(sketch.toJSON().elements.find((e) => e.type === 'room').name).toBe('header.nav "Brand"');
  });

  it('near miss: the same heading, shown, does name it', async () => {
    const { win, doc, sketch } = await boot(MENU);
    layout(win, BOXES);
    doc.querySelector('.mega').hidden = false;
    sketch.setTool('room');
    drag(win, sketch, [500, 40], [500, 140]);
    expect(sketch.toJSON().elements.find((e) => e.type === 'room').name).toBe('header.nav "Lamps"');
  });
});
