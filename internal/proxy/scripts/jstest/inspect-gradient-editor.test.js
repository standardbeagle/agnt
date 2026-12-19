// @vitest-environment node
// Gradient visual editor (E3):
// Independent field-semantics parser table, round-trip & refusal table,
// shorthand-authored longhand-only emit + indicator AI line, open & emit guards,
// single-step history & exact undo, radial crosshair + keyword preservation,
// stop bar (add/move/remove, hints as diamonds, double-position two handles),
// empty-start defaults (opaque & transparent bg), and Escape order.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIndicator, loadModules, moduleOrder , withLazyEditor} from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const DEFAULT_PAGE = `<!doctype html><html><head><style>
  .card {
    color: rgb(20, 30, 40);
    background-image: linear-gradient(90deg, rgb(255, 0, 0) 10%, rgb(0, 0, 255) 90%);
  }
  .hero {
    color: rgb(255, 255, 255);
    background: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)) no-repeat rgb(17, 34, 51);
  }
  .radial-box {
    color: rgb(20, 30, 40);
    border: 10px solid rgb(0, 0, 0);
    background-image: radial-gradient(circle closest-side at top left, rgb(255, 0, 0), rgb(0, 0, 255));
  }
  .complex-grad {
    color: rgb(20, 30, 40);
    background-image: url("https://example.com/a.png"), linear-gradient(in oklch, rgb(255, 0, 0) 10%, 30%, rgb(0, 0, 255) 50% 70%), linear-gradient(45deg, rgb(0, 128, 0), rgb(255, 255, 0));
  }
  .empty-opaque {
    color: rgb(20, 30, 40);
    background-color: rgb(60, 120, 180);
    background-image: none;
  }
  .empty-transparent {
    color: rgb(30, 40, 50);
    background-color: transparent;
    background-image: none;
  }
  .imp-grad {
    background-image: linear-gradient(90deg, red, blue) !important;
  }
</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px">A</div>
  <div class="hero" id="hero" style="width: 200px; height: 80px">Hero</div>
  <div class="radial-box" id="radial" style="width: 220px; height: 120px">Radial</div>
  <div class="complex-grad" id="complex" style="width: 200px; height: 80px">Complex</div>
  <div class="empty-opaque" id="emptyOpaque" style="width: 120px; height: 40px">Opaque</div>
  <div class="empty-transparent" id="emptyTrans" style="width: 120px; height: 40px">Trans</div>
  <div class="imp-grad" id="imp" style="width: 120px; height: 40px">Imp</div>
  <div class="card" id="hidden" style="display: none">Hidden</div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot(opts = {}) {
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
    html: opts.html || DEFAULT_PAGE,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (typeof opts.before === 'function') opts.before(win);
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
    hero: { left: 20, top: 120, width: 200, height: 80 },
    radial: { left: 100, top: 200, width: 220, height: 120 },
    complex: { left: 20, top: 340, width: 200, height: 80 },
    emptyOpaque: { left: 20, top: 440, width: 120, height: 40 },
    emptyTrans: { left: 20, top: 500, width: 120, height: 40 },
    imp: { left: 20, top: 560, width: 120, height: 40 },
  };
  for (const id of Object.keys(rects)) {
    const node = win.document.getElementById(id);
    if (!node) continue;
    const r = rects[id];
    const box = { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
    node.getBoundingClientRect = () => box;
    node.getClientRects = () => [box];
  }
  const hidden = win.document.getElementById('hidden');
  if (hidden) {
    hidden.getClientRects = () => [];
  }

  const root = win.__devtoolGetMountRoot();
  const attached = [];
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };
  return {
    win,
    root,
    attached,
    se: win.__devtool_style_editor,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    row: (prop) => root.querySelector(`[data-property-control="${prop}"]`),
    gradBtn: () => root.querySelector('[data-property-control="background-image"] [data-gradient-button]'),
    popover: () => root.querySelector('[data-gradient-editor]'),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

const key = (t, k, mods = {}) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown',
  { key: k, bubbles: true, cancelable: true, ...mods }));
const undo = (t) => key(t, 'z', { ctrlKey: true });
const redo = (t) => key(t, 'z', { ctrlKey: true, shiftKey: true });
const attach = (t) => {
  press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
  press(t.win, t.panel().querySelector('[data-review-send]'));
};

function stubBarRect(bar, rect = { left: 100, top: 200, width: 200, height: 18 }) {
  const box = { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top };
  bar.getBoundingClientRect = () => box;
  return box;
}

describe('E3: field-semantics table (independent of serialiser)', () => {
  it('parses linear, radial, conic, repeating, in oklch, hints, double-position stops, and url() layers accurately', async () => {
    const t = await boot();
    const { parseBackgroundImage } = t.se._css;

    // 1. Linear with angle and stops
    const pLin = parseBackgroundImage('linear-gradient(45deg, red 10%, blue 90%)');
    expect(pLin).not.toBeNull();
    expect(pLin.layers).toEqual([
      {
        kind: 'gradient',
        type: 'linear',
        repeating: false,
        angle: '45deg',
        shape: '',
        size: '',
        position: '',
        from: '',
        interpolation: '',
        stops: [
          { color: 'red', pos: '10%' },
          { color: 'blue', pos: '90%' },
        ],
      },
    ]);

    // 2. Linear with `to right` keyword kept verbatim
    const pDir = parseBackgroundImage('linear-gradient(to right, #fff, #000)');
    expect(pDir).not.toBeNull();
    expect(pDir.layers[0]).toMatchObject({
      kind: 'gradient',
      type: 'linear',
      repeating: false,
      angle: 'to right',
      stops: [{ color: '#fff' }, { color: '#000' }],
    });

    // 3. Radial with shape, size, and position keywords kept verbatim
    const pRad = parseBackgroundImage('radial-gradient(circle closest-side at top left, red, blue)');
    expect(pRad).not.toBeNull();
    expect(pRad.layers[0]).toMatchObject({
      kind: 'gradient',
      type: 'radial',
      repeating: false,
      shape: 'circle',
      size: 'closest-side',
      position: 'top left',
      stops: [{ color: 'red' }, { color: 'blue' }],
    });

    // 4. Conic with `from` and `at`
    const pCon = parseBackgroundImage('conic-gradient(from 45deg at 25% 75%, red, yellow 120deg, blue 240deg)');
    expect(pCon).not.toBeNull();
    expect(pCon.layers[0]).toMatchObject({
      kind: 'gradient',
      type: 'conic',
      repeating: false,
      from: '45deg',
      position: '25% 75%',
      stops: [
        { color: 'red' },
        { color: 'yellow', pos: '120deg' },
        { color: 'blue', pos: '240deg' },
      ],
    });

    // 5. Repeating variants
    const pRep = parseBackgroundImage('repeating-linear-gradient(135deg, #fff 0px, #000 10px), repeating-radial-gradient(circle, red, blue 20px), repeating-conic-gradient(from 0deg, red 0deg 30deg, blue 30deg 60deg)');
    expect(pRep).not.toBeNull();
    expect(pRep.layers).toHaveLength(3);
    expect(pRep.layers[0]).toMatchObject({ type: 'linear', repeating: true, angle: '135deg' });
    expect(pRep.layers[1]).toMatchObject({ type: 'radial', repeating: true, shape: 'circle' });
    expect(pRep.layers[2]).toMatchObject({ type: 'conic', repeating: true, from: '0deg' });

    // 6. `in oklch` and polar hue interpolation method kept verbatim
    const pOklch = parseBackgroundImage('linear-gradient(90deg in oklch, red, blue)');
    expect(pOklch).not.toBeNull();
    expect(pOklch.layers[0]).toMatchObject({
      type: 'linear',
      angle: '90deg',
      interpolation: 'in oklch',
    });
    const pOklchLonger = parseBackgroundImage('conic-gradient(from 90deg at 50% 50% in oklch longer hue, red, blue)');
    expect(pOklchLonger).not.toBeNull();
    expect(pOklchLonger.layers[0]).toMatchObject({
      type: 'conic',
      from: '90deg',
      position: '50% 50%',
      interpolation: 'in oklch longer hue',
    });

    // 7. Colour hint and double-position stop
    const pHintDbl = parseBackgroundImage('linear-gradient(red 10%, 30%, blue 50% 70%)');
    expect(pHintDbl).not.toBeNull();
    expect(pHintDbl.layers[0].stops).toEqual([
      { color: 'red', pos: '10%' },
      { color: 'blue', pos: '50%', pos2: '70%', hint: '30%' },
    ]);

    // 8. url() layers kept as chips in exact layer order
    const pUrl = parseBackgroundImage('url("https://example.com/a.png"), linear-gradient(180deg, red, blue), url(b.png)');
    expect(pUrl).not.toBeNull();
    expect(pUrl.layers).toHaveLength(3);
    expect(pUrl.layers[0]).toEqual({ kind: 'url', raw: 'url("https://example.com/a.png")', url: 'https://example.com/a.png' });
    expect(pUrl.layers[1]).toMatchObject({ kind: 'gradient', type: 'linear', angle: '180deg' });
    expect(pUrl.layers[2]).toEqual({ kind: 'url', raw: 'url(b.png)', url: 'b.png' });

    // 9. Empty / none
    expect(parseBackgroundImage('none')).toEqual({ layers: [] });
    expect(parseBackgroundImage('')).toEqual({ layers: [] });
  });
});

describe('E3: round-trip table and refusal for env() and unknown functions', () => {
  it('round-trips supported background-image values faithfully and refuses env() and unknown functions', async () => {
    const t = await boot();
    const { parseBackgroundImage, serialiseBackgroundImage } = t.se._css;

    const roundTrips = [
      'none',
      'linear-gradient(180deg, red, blue)',
      'linear-gradient(to right, #fff, #000)',
      'linear-gradient(90deg in oklch, red 10%, 30%, blue 50% 70%)',
      'repeating-linear-gradient(45deg, red 0%, blue 20%)',
      'radial-gradient(circle closest-side at top left, red, blue)',
      'radial-gradient(ellipse farthest-corner at 25% 75% in oklab, rgba(0, 0, 0, 0.5), transparent)',
      'conic-gradient(from 45deg at 50% 50%, red, yellow 120deg, blue 240deg)',
      'repeating-conic-gradient(from 90deg at 20% 80% in oklch longer hue, red 0deg 30deg, blue 30deg 60deg)',
      'url("https://example.com/bg.png"), linear-gradient(180deg, rgba(0, 0, 0, 0.2), rgba(0, 0, 0, 0.6))',
    ];

    for (const css of roundTrips) {
      const parsed = parseBackgroundImage(css);
      expect(parsed, `parse(${css})`).not.toBeNull();
      const out = serialiseBackgroundImage(parsed);
      expect(out, `serialise(parse(${css}))`).toBe(css);
      const reparsed = parseBackgroundImage(out);
      expect(reparsed, `reparse(${out})`).toEqual(parsed);
    }

    // Refusals: env() and unknown functions anywhere in the value
    const refused = [
      'env(safe-area-inset-top)',
      'linear-gradient(env(x), red, blue)',
      'linear-gradient(red env(safe-area-inset-top), blue)',
      'linear-gradient(rgba(env(r), 0, 0, 1), blue)',
      'unknownfn(red, blue)',
      'linear-gradient(unknownfn(45deg), red, blue)',
      'linear-gradient(red, unknownfn(50%))',
      'url("a.png"), unknownfn(1, 2)',
      'linear-gradient(red)', // fewer than 2 stops
      'linear-gradient(25%, red, blue)', // leading hint invalid
      'linear-gradient(red, 25%, 50%, blue)', // consecutive hints invalid
      'linear-gradient(red, blue, 80%)', // trailing hint invalid
    ];
    for (const bad of refused) {
      expect(parseBackgroundImage(bad), `should refuse: ${bad}`).toBeNull();
    }
  });
});

describe('E3: guards (open guard and emit guard)', () => {
  it('keeps text row on open-guard failure (unrendered element and !important rule)', async () => {
    const t = await boot();

    // Unrendered element
    t.se.open(t.el('hidden'));
    await tick(10);
    expect(t.gradBtn()).toBeNull();
    const hiddenNotice = t.row('background-image').querySelector('[data-gradient-notice]');
    expect(hiddenNotice).not.toBeNull();
    expect(hiddenNotice.textContent).toContain('not rendered');

    // !important page rule caught by open sentinel
    t.se.close();
    t.se.open(t.el('imp'));
    await tick(10);
    expect(t.gradBtn()).toBeNull();
    const impNotice = t.row('background-image').querySelector('[data-gradient-notice]');
    expect(impNotice).not.toBeNull();
    expect(impNotice.textContent).toBe('this property cannot be previewed on this element');
  });

  it('emit guard refuses with a notice and queues nothing when output fails model or browser check', async () => {
    const t = await boot();
    const el = t.el('a');
    t.se.open(el);
    await tick(10);

    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop).not.toBeNull();

    // Force serialiser to emit a value that does not match the model
    const origSer = t.se._css.serialiseBackgroundImage;
    t.se._css.serialiseBackgroundImage = () => 'linear-gradient(12deg, green, yellow)';
    try {
      press(t.win, pop.querySelector('[data-gradient-repeating]'));
    } finally {
      t.se._css.serialiseBackgroundImage = origSer;
    }

    expect(t.se.getChanges()).toHaveLength(0);
    expect(el.style.getPropertyValue('background-image')).toBe('');
    const notice = pop.querySelector('[data-gradient-editor-notice]');
    expect(notice.style.display).toBe('block');
    expect(notice.textContent).toContain('did not match model');
  });

  it('emit guard refuses when a cascade change makes the preview ineffective after open', async () => {
    const t = await boot();
    const el = t.el('a');
    t.se.open(el);
    await tick(10);

    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop).not.toBeNull();

    // Simulate a stronger !important rule arriving while the popover is open
    const origGCS = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (node, pseudo) => {
      const real = origGCS(node, pseudo);
      if (node !== el) return real;
      return new Proxy(real, {
        get(target, prop) {
          if (prop === 'getPropertyValue') {
            return (p) => (p === 'background-image'
              ? 'linear-gradient(90deg, rgb(255, 0, 0) 10%, rgb(0, 0, 255) 90%)'
              : target.getPropertyValue(p));
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    };

    press(t.win, pop.querySelector('[data-gradient-repeating]'));
    expect(t.se.getChanges()).toHaveLength(0);
    expect(el.style.getPropertyValue('background-image')).toBe('');
    const notice = pop.querySelector('[data-gradient-editor-notice]');
    expect(notice.style.display).toBe('block');
    expect(notice.textContent).toBe('this property cannot be previewed on this element');
  });
});

describe('E3: shorthand-authored background emits longhand only', () => {
  it('edits background-image longhand without touching background shorthand, and indicator names the shorthand', { timeout: 30_000 }, async () => {
    const t = await boot();
    const hero = t.el('hero');

    const src = t.se.authoredSource(hero, 'background-image', '');
    expect(src.selector).toBe('.hero');
    expect(src.via).toBe('background');

    t.se.open(hero);
    await tick(10);
    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop).not.toBeNull();

    // Toggle repeating through the UI
    press(t.win, pop.querySelector('[data-gradient-repeating]'));

    // Emitted as background-image longhand only; shorthand untouched
    expect(hero.style.getPropertyValue('background-image')).toBe('repeating-linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255))');
    expect(hero.style.getPropertyValue('background')).toBe('');
    expect(t.win.getComputedStyle(hero).getPropertyValue('background-color')).toBe('rgb(17, 34, 51)');

    const changes = t.se.getChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].property).toBe('background-image');
    expect(changes[0].source.via).toBe('background');

    // Attach and feed the recorded attachment into indicator formatter to confirm existing rule line
    attach(t);
    expect(t.attached).toHaveLength(1);
    const attData = t.attached[0].data;
    rt.close();
    rt = null;

    rt = await loadIndicator();
    const { win, ind, root, sockets } = rt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    ind.addAttachment('style-edit', attData);
    ind.setMessage('Update hero gradient');
    press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    const last = sent[sent.length - 1];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    expect(msg).toContain('  background-image: ');
    expect(msg).toContain('rule: .hero');
    expect(msg).toContain('sets background: ');
    expect(msg).toContain('(background-image is set through the background shorthand)');
  });
});

describe('E3: controls, single-step history, exact undo, empty-start defaults, and Escape order', () => {
  it('detectControlType returns gradient for background-image including url() layers', async () => {
    const t = await boot();
    expect(t.se.detectControlType('background-image', 'none').type).toBe('gradient');
    expect(t.se.detectControlType('background-image', 'url("a.png"), linear-gradient(red, blue)').type).toBe('gradient');
    expect(t.se.detectControlType('background-image', 'url("only.png")').type).toBe('gradient');
  });

  it('every committed adjustment is one history step and undo restores exactly', async () => {
    const t = await boot();
    const el = t.el('a');
    t.se.open(el);
    await tick(10);

    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop).not.toBeNull();

    // Step 1: Add a stop by clicking the stop bar at 50% (clientX = 200 on [100..300])
    const bar1 = pop.querySelector('[data-gradient-stop-bar]');
    stubBarRect(bar1);
    bar1.dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, clientX: 200, clientY: 209 }));
    const s1 = el.style.getPropertyValue('background-image');
    expect(s1).toBe('linear-gradient(90deg, rgb(255, 0, 0) 10%, rgb(255, 0, 0) 50%, rgb(0, 0, 255) 90%)');

    // Step 2: Move stop 1 from 50% to 70% (clientX = 240 on [100..300])
    const bar2 = pop.querySelector('[data-gradient-stop-bar]');
    stubBarRect(bar2);
    const handle1 = pop.querySelector('[data-gradient-stop="1"][data-gradient-stop-handle="1"]');
    handle1.dispatchEvent(new t.win.MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 209 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointermove', { bubbles: true, clientX: 240, clientY: 209 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 240, clientY: 209 }));
    const s2 = el.style.getPropertyValue('background-image');
    expect(s2).toBe('linear-gradient(90deg, rgb(255, 0, 0) 10%, rgb(255, 0, 0) 70%, rgb(0, 0, 255) 90%)');

    // Step 3: Remove stop 1 by dragging it off the stop bar vertically (clientY = 280 > bottom + 24)
    const bar3 = pop.querySelector('[data-gradient-stop-bar]');
    stubBarRect(bar3);
    const handle1b = pop.querySelector('[data-gradient-stop="1"][data-gradient-stop-handle="1"]');
    handle1b.dispatchEvent(new t.win.MouseEvent('pointerdown', { bubbles: true, clientX: 240, clientY: 209 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointermove', { bubbles: true, clientX: 240, clientY: 280 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 240, clientY: 280 }));
    const s3 = el.style.getPropertyValue('background-image');
    expect(s3).toBe('linear-gradient(90deg, rgb(255, 0, 0) 10%, rgb(0, 0, 255) 90%)');

    // Step 4: Commit an angle change (45deg)
    const angleInput = pop.querySelector('[data-gradient-angle-input]');
    angleInput.value = '45';
    angleInput.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    const s4 = el.style.getPropertyValue('background-image');
    expect(s4).toBe('linear-gradient(45deg, rgb(255, 0, 0) 10%, rgb(0, 0, 255) 90%)');

    // Step 5: Toggle repeating
    press(t.win, pop.querySelector('[data-gradient-repeating]'));
    const s5 = el.style.getPropertyValue('background-image');
    expect(s5).toBe('repeating-linear-gradient(45deg, rgb(255, 0, 0) 10%, rgb(0, 0, 255) 90%)');

    // Step 6: Add a gradient layer
    press(t.win, pop.querySelector('[data-gradient-add]'));
    const s6 = el.style.getPropertyValue('background-image');
    expect(pop.querySelectorAll('[data-gradient-tab]')).toHaveLength(2);
    expect(s6).toContain('repeating-linear-gradient(45deg, rgb(255, 0, 0) 10%, rgb(0, 0, 255) 90%), linear-gradient(180deg,');

    // Step 7: Remove the added gradient layer
    const action = pop.querySelector('[data-gradient-layer-editor] [data-gradient-layer-remove]');
    expect([action.style.width, action.style.height]).toEqual(['24px', '24px']);
    expect(pop.querySelector('[data-popover-close]').style.width).toBe('28px');
    press(t.win, pop.querySelector('[data-gradient-layer-editor] [data-gradient-layer-remove]'));
    const s7 = el.style.getPropertyValue('background-image');
    expect(pop.querySelectorAll('[data-gradient-tab]')).toHaveLength(1);
    expect(s7).toBe(s5);

    // Undo each step in reverse and verify exact restoration at every step
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s6);
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s5);
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s4);
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s3);
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s2);
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s1);
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);

    // Redo restores Step 1
    redo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(s1);
  });

  it('renders hints as diamonds, double-position stops as two handles, and keeps url() chip fixed across reorder', async () => {
    const t = await boot();
    const el = t.el('complex');
    t.se.open(el);
    await tick(10);

    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop).not.toBeNull();

    // Layer 0 is url() fixed chip, layers 1 and 2 are gradient tabs
    const chips = pop.querySelectorAll('[data-gradient-chip]');
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute('data-gradient-chip')).toBe('0');
    expect(chips[0].getAttribute('data-gradient-chip-kind')).toBe('url');
    expect(pop.querySelectorAll('[data-gradient-tab]')).toHaveLength(2);

    // Hint diamond and double-position stop (two handles for stop 1)
    expect(pop.querySelectorAll('[data-gradient-hint="1"]')).toHaveLength(1);
    expect(pop.querySelectorAll('[data-gradient-stop="1"][data-gradient-stop-handle="1"]')).toHaveLength(1);
    expect(pop.querySelectorAll('[data-gradient-stop="1"][data-gradient-stop-handle="2"]')).toHaveLength(1);
    expect(pop.querySelector('[data-gradient-interpolation]').value).toBe('in oklch');

    // Reorder gradient layer 1 later (swaps with gradient layer 2); url() stays at index 0
    pop.querySelector('[data-gradient-layer-next]').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    const reordered = el.style.getPropertyValue('background-image');
    expect(reordered.startsWith('url("https://example.com/a.png"), linear-gradient(45deg,')).toBe(true);
    expect(reordered).toContain('linear-gradient(in oklch, rgb(255, 0, 0) 10%, 30%, rgb(0, 0, 255) 50% 70%)');
    expect(pop.querySelector('[data-gradient-chip]').getAttribute('data-gradient-chip')).toBe('0');
  });

  it('keeps radial position keywords until dragged with the on-page crosshair, rounding to 1% within padding box', async () => {
    const t = await boot();
    const el = t.el('radial');
    t.se.open(el);
    await tick(10);

    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop.querySelector('[data-gradient-shape]').value).toBe('circle');
    expect(pop.querySelector('[data-gradient-size]').value).toBe('closest-side');
    expect(pop.querySelector('[data-gradient-position-input]').value).toBe('top left');

    // Editing another field keeps position keywords verbatim
    press(t.win, pop.querySelector('[data-gradient-repeating]'));
    expect(el.style.getPropertyValue('background-image')).toContain('at top left');

    // Open on-page crosshair: element rect is (100, 200, 220x120) with 10px border -> padding box is (110, 210, 200x100)
    press(t.win, pop.querySelector('[data-gradient-crosshair-btn]'));
    const ch = t.root.querySelector('[data-gradient-crosshair]');
    expect(ch).not.toBeNull();

    // Drag to (160, 285) -> x = (160-110)/200 = 25%, y = (285-210)/100 = 75%
    ch.dispatchEvent(new t.win.MouseEvent('pointerdown', { bubbles: true, clientX: 160, clientY: 285 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointermove', { bubbles: true, clientX: 160, clientY: 285 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 160, clientY: 285 }));

    expect(el.style.getPropertyValue('background-image')).toBe(
      'repeating-radial-gradient(circle closest-side at 25% 75%, rgb(255, 0, 0), rgb(0, 0, 255))'
    );
    expect(pop.querySelector('[data-gradient-position-input]').value).toBe('25% 75%');

    // One undo restores `at top left`
    undo(t);
    expect(el.style.getPropertyValue('background-image')).toBe(
      'repeating-radial-gradient(circle closest-side at top left, rgb(255, 0, 0), rgb(0, 0, 255))'
    );
  });

  it('empty-start defaults use bg colour darkened 10% when opaque, and text colour at 15%/30% alpha when transparent', async () => {
    const t = await boot();

    // 1. Opaque background-color: rgb(60, 120, 180)
    const opaqueEl = t.el('emptyOpaque');
    t.se.open(opaqueEl);
    await tick(10);
    press(t.win, t.gradBtn());
    const pop1 = t.popover();
    expect(pop1).not.toBeNull();
    expect(pop1.querySelector('[data-gradient-empty]')).not.toBeNull();
    press(t.win, pop1.querySelector('[data-gradient-add]'));

    const opaqueVal = opaqueEl.style.getPropertyValue('background-image');
    const parsedOpaque = t.se._css.parseBackgroundImage(opaqueVal);
    expect(parsedOpaque).not.toBeNull();
    expect(parsedOpaque.layers).toHaveLength(1);
    expect(parsedOpaque.layers[0]).toMatchObject({
      kind: 'gradient',
      type: 'linear',
      repeating: false,
      angle: '180deg',
    });
    expect(parsedOpaque.layers[0].stops[0].color).toBe('rgb(60, 120, 180)');
    // Second stop is rgb(60, 120, 180) darkened by 10% lightness (HSL l: 47% -> 37% -> rgb(47, 94, 142))
    expect(parsedOpaque.layers[0].stops[1].color).toBe('rgb(47, 94, 142)');

    // 2. Transparent background-color, color: rgb(30, 40, 50)
    t.se.close();
    const transEl = t.el('emptyTrans');
    t.se.open(transEl);
    await tick(10);
    press(t.win, t.gradBtn());
    const pop2 = t.popover();
    expect(pop2).not.toBeNull();
    expect(pop2.querySelector('[data-gradient-empty]')).not.toBeNull();
    press(t.win, pop2.querySelector('[data-gradient-add]'));

    expect(transEl.style.getPropertyValue('background-image')).toBe(
      'linear-gradient(180deg, rgba(30, 40, 50, 0.15), rgba(30, 40, 50, 0.3))'
    );
  });

  it('Escape closes the nested colour menu first, then the gradient popover, leaving the panel open', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.gradBtn());
    const pop = t.popover();
    expect(pop).not.toBeNull();

    const colorBtn = pop.querySelector('[data-gradient-color-btn]');
    expect(colorBtn).not.toBeNull();
    press(t.win, colorBtn);
    expect(t.root.querySelector('[data-gradient-color-menu]')).not.toBeNull();

    // 1st Escape: closes nested colour menu only
    key(t, 'Escape');
    expect(t.root.querySelector('[data-gradient-color-menu]')).toBeNull();
    expect(t.popover()).not.toBeNull();
    expect(t.panel()).not.toBeNull();

    // 2nd Escape: closes gradient popover only, leaving panel open
    key(t, 'Escape');
    expect(t.popover()).toBeNull();
    expect(t.panel()).not.toBeNull();
  });
});

it('previews a stop slider and restores its full card after a toggle', async () => {
  const t = await boot();
  const el = t.el('a');
  t.se.open(el);
  press(t.win, t.gradBtn());
  const pop = t.popover();
  expect(t.gradBtn().lastElementChild.textContent).toBe('linear 90° · 2');
  expect(pop.querySelector('[data-gradient-tab]').textContent).toBe('linear 90° · 2 stops');
  expect(pop.querySelector('[data-gradient-angle-dial]')).toBeTruthy();
  expect(pop.querySelector('[data-gradient-angle-input]').value).toBe('90');
  expect(pop.querySelectorAll('[data-gradient-stop-inspector] [aria-expanded=true]')).toHaveLength(0);
  pop.querySelector('[data-gradient-stop-inspector] button[aria-expanded]').click();
  expect(pop.querySelector('[data-gradient-stop-selected=true] span').style.boxShadow).toContain('2px');
  const slider = pop.querySelector('[data-gradient-stop-inspector] input[type=range]');
  slider.value = '25';
  slider.dispatchEvent(new t.win.Event('input'));
  expect(el.style.backgroundImage).toContain('25%');
  expect(t.se.getChanges()).toHaveLength(0);
  slider.dispatchEvent(new t.win.Event('change'));
  expect(t.se.getChanges()[0].current).toContain('25%');
  undo(t);
  expect(t.se.getChanges()).toHaveLength(0);
  press(t.win, pop.querySelector('[data-gradient-stop-bar]'));
  const added = el.style.backgroundImage;
  const toggle = () => pop.querySelector('[data-gradient-stop-toggle="1"]');
  toggle().click();
  expect(el.style.backgroundImage).not.toBe(added);
  toggle().click();
  expect(el.style.backgroundImage).toBe(added);
});
