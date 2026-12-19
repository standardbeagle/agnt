// @vitest-environment node
// Shared visual-editor base (E2a) and box-shadow / text-shadow editor (E2b):
// CSS Syntax Level 3 tokenizer, independent field-semantics shadow parser,
// open guard & emit guard refusals, token layer chips, single-step history,
// off-layer persistence across reorder/reopen/undo/attach, Escape ordering,
// and indicator AI formatting.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIndicator, loadModules, moduleOrder , withLazyEditor} from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const DEFAULT_PAGE = `<!doctype html><html><head><style>
  :root {
    --shadow-md: 0 4px 12px rgba(0, 0, 0, 0.25);
  }
  .card {
    color: rgb(20, 30, 40);
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1), 0 8px 24px 2px rgba(0, 0, 0, 0.2);
    text-shadow: 1px 2px 3px rgba(0, 0, 0, 0.4);
  }
  .empty-shadow {
    color: rgb(10, 20, 30);
    box-shadow: none;
  }
  .tok-shadow {
    box-shadow: var(--shadow-md), 0 1px 2px rgba(0, 0, 0, 0.15);
  }
  .env-shadow {
    box-shadow: 0 4px env(safe-area-inset-top) black;
  }
  .imp-shadow {
    box-shadow: 0 2px 4px red !important;
  }
</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px">A</div>
  <div class="empty-shadow" id="empty" style="width: 120px; height: 40px">Empty</div>
  <div class="tok-shadow" id="tok" style="width: 120px; height: 40px">Tok</div>
  <div class="env-shadow" id="env" style="width: 120px; height: 40px">Env</div>
  <div class="imp-shadow" id="imp" style="width: 120px; height: 40px">Imp</div>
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
    empty: { left: 20, top: 120, width: 120, height: 40 },
    tok: { left: 20, top: 180, width: 120, height: 40 },
    env: { left: 20, top: 240, width: 120, height: 40 },
    imp: { left: 20, top: 300, width: 120, height: 40 },
  };
  for (const id of Object.keys(rects)) {
    const node = win.document.getElementById(id);
    if (!node) continue;
    const r = rects[id];
    const box = { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
    node.getBoundingClientRect = () => box;
    node.getClientRects = () => [box];
  }
  // Explicitly unrendered element returns 0 rects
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
    shadowBtn: (prop) => root.querySelector(`[data-property-control="${prop}"] [data-shadow-button]`),
    popover: () => root.querySelector('[data-shadow-editor]'),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n');
const key = (t, k, mods = {}) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown',
  { key: k, bubbles: true, cancelable: true, ...mods }));
const undo = (t) => key(t, 'z', { ctrlKey: true });
const redo = (t) => key(t, 'z', { ctrlKey: true, shiftKey: true });
const attach = (t) => {
  press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
  press(t.win, t.panel().querySelector('[data-review-send]'));
};

describe('E2a: CSS tokenizer (CSS Syntax Level 3)', () => {
  it('tokenizes escapes, strings, url(), comments, exponents, hashes, commas, and case-kept idents', async () => {
    const t = await boot();
    const { tokenize } = t.se._css;

    const table = [
      {
        name: 'case-kept idents and custom properties',
        input: 'GridLine var(--MyShadow)',
        expect: [
          { type: 'ident', value: 'GridLine' },
          { type: 'whitespace' },
          { type: 'function', value: 'var' },
          { type: 'ident', value: '--MyShadow' },
          { type: ')' },
        ],
      },
      {
        name: 'CSS hex and char escapes in idents',
        input: '\\61 bc \\.Foo',
        expect: [
          { type: 'ident', value: 'abc' },
          { type: 'whitespace' },
          { type: 'ident', value: '.Foo' },
        ],
      },
      {
        name: 'strings with escapes and escaped newline',
        input: '"hello \\"world\\"" \'a\\\nb\'',
        expect: [
          { type: 'string', value: 'hello "world"' },
          { type: 'whitespace' },
          { type: 'string', value: 'ab' },
        ],
      },
      {
        name: 'unquoted and quoted url()',
        input: 'url(https://example.com/a.png) url("b.png")',
        expect: [
          { type: 'url', value: 'https://example.com/a.png' },
          { type: 'whitespace' },
          { type: 'function', value: 'url' },
          { type: 'string', value: 'b.png' },
          { type: ')' },
        ],
      },
      {
        name: 'comments stripped and separate adjacent tokens',
        input: '/* lead */10/* mid */px, 0',
        expect: [
          { type: 'number', value: 10 },
          { type: 'ident', value: 'px' },
          { type: 'comma', value: ',' },
          { type: 'whitespace' },
          { type: 'number', value: 0 },
        ],
      },
      {
        name: 'numbers with exponents, dimensions, percentages, and hashes',
        input: '1e2 1.5E-3 +2.5e+1px .5e2% #Ff00aa',
        expect: [
          { type: 'number', value: 100 },
          { type: 'whitespace' },
          { type: 'number', value: 0.0015 },
          { type: 'whitespace' },
          { type: 'dimension', value: 25, unit: 'px' },
          { type: 'whitespace' },
          { type: 'percentage', value: 50 },
          { type: 'whitespace' },
          { type: 'hash', value: 'Ff00aa' },
        ],
      },
    ];

    for (const tc of table) {
      const got = tokenize(tc.input);
      expect(got.length, tc.name).toBe(tc.expect.length);
      for (let i = 0; i < tc.expect.length; i++) {
        for (const [k, v] of Object.entries(tc.expect[i])) {
          expect(got[i][k], `${tc.name} token[${i}].${k}`).toEqual(v);
        }
      }
    }
  });
});

describe('E2b: shadow field-semantics table (independent of serialiser)', () => {
  it('parses box-shadow and text-shadow fields accurately and rejects invalid inputs', async () => {
    const t = await boot();
    const { parseShadow, serialiseShadow } = t.se._css;

    // 1. 4-length box-shadow with rgba
    const p1 = parseShadow('0 8px 24px 2px rgba(0,0,0,.2)', false);
    expect(p1).not.toBeNull();
    expect(p1.layers).toHaveLength(1);
    expect(p1.layers[0]).toMatchObject({
      on: true,
      inset: false,
      x: { value: 0, unit: '' },
      y: { value: 8, unit: 'px' },
      blur: { value: 24, unit: 'px' },
      spread: { value: 2, unit: 'px' },
      color: 'rgba(0,0,0,.2)',
    });

    // 2. inset 2-length box-shadow -> blur=0, spread=0
    const p2 = parseShadow('inset 1px 1px red', false);
    expect(p2).not.toBeNull();
    expect(p2.layers).toHaveLength(1);
    expect(p2.layers[0]).toMatchObject({
      on: true,
      inset: true,
      x: { value: 1, unit: 'px' },
      y: { value: 1, unit: 'px' },
      blur: { value: 0, unit: '' },
      spread: { value: 0, unit: '' },
      color: 'red',
    });

    // 3. Two layers including negative spread and rem/em units preserved per field
    const p3 = parseShadow('0.5rem 1em 2px -0.25rem #fff, inset 0 4px 12px rgba(0, 0, 0, 0.3)', false);
    expect(p3).not.toBeNull();
    expect(p3.layers).toHaveLength(2);
    expect(p3.layers[0]).toMatchObject({
      inset: false,
      x: { value: 0.5, unit: 'rem' },
      y: { value: 1, unit: 'em' },
      blur: { value: 2, unit: 'px' },
      spread: { value: -0.25, unit: 'rem' },
      color: '#fff',
    });
    expect(p3.layers[1]).toMatchObject({
      inset: true,
      x: { value: 0, unit: '' },
      y: { value: 4, unit: 'px' },
      blur: { value: 12, unit: 'px' },
      spread: { value: 0, unit: '' },
      color: 'rgba(0, 0, 0, 0.3)',
    });
    expect(serialiseShadow(p3, false)).toBe('0.5rem 1em 2px -0.25rem #fff, inset 0 4px 12px rgba(0, 0, 0, 0.3)');

    // 4. text-shadow without inset or spread
    const p4 = parseShadow('1px 2px 3px blue', true);
    expect(p4).not.toBeNull();
    expect(p4.layers).toHaveLength(1);
    expect(p4.layers[0]).toMatchObject({
      x: { value: 1, unit: 'px' },
      y: { value: 2, unit: 'px' },
      blur: { value: 3, unit: 'px' },
      color: 'blue',
    });
    expect('inset' in p4.layers[0]).toBe(false);
    expect('spread' in p4.layers[0]).toBe(false);
    // Rejects spread and inset on text-shadow
    expect(parseShadow('1px 2px 3px 4px blue', true)).toBeNull();
    expect(parseShadow('inset 1px 2px blue', true)).toBeNull();

    // 5. Empty and none
    expect(parseShadow('none', false).layers).toEqual([]);
    expect(parseShadow('', false).layers).toEqual([]);
    expect(serialiseShadow({ layers: [] }, false)).toBe('none');

    // 6. Token layer
    const pTok = parseShadow('var(--ShadowMd), 0 1px 2px red', false);
    expect(pTok.layers).toHaveLength(2);
    expect(pTok.layers[0]).toMatchObject({ on: true, token: '--ShadowMd' });
    expect(pTok.layers[1]).toMatchObject({ x: { value: 0, unit: '' }, y: { value: 1, unit: 'px' }, blur: { value: 2, unit: 'px' }, color: 'red' });

    // 7. Invalid / unsupported values rejected
    expect(parseShadow('0 4px env(safe-area-inset-top) black', false)).toBeNull();
    expect(parseShadow('0 4px 8px rgba(env(x), 0, 0, 0.2)', false)).toBeNull();
    expect(parseShadow('0 4px -2px black', false)).toBeNull();
    expect(parseShadow('0 4px unknownfn(1px) black', false)).toBeNull();
  });
});

describe('E2a: open guard and emit guard refusals', () => {
  it('refuses unrendered elements (getClientRects().length === 0) with a text row and notice', async () => {
    const t = await boot();
    t.se.open(t.el('hidden'));
    await tick(10);

    const row = t.row('box-shadow');
    expect(row).not.toBeNull();
    expect(t.shadowBtn('box-shadow')).toBeNull();
    const notice = row.querySelector('[data-shadow-notice]');
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain('not rendered');
  });

  it('refuses animating properties without probing', async () => {
    const t = await boot();
    const el = t.el('a');
    let setCalls = 0;
    const origSet = el.style.setProperty.bind(el.style);
    el.style.setProperty = (prop, val, prio) => {
      if (prop === 'box-shadow') setCalls++;
      return origSet(prop, val, prio);
    };
    el.getAnimations = () => [{ playState: 'running', transitionProperty: 'box-shadow' }];

    t.se.open(el);
    await tick(10);

    expect(setCalls).toBe(0);
    expect(t.shadowBtn('box-shadow')).toBeNull();
    const notice = t.row('box-shadow').querySelector('[data-shadow-notice]');
    expect(notice).not.toBeNull();
    expect(notice.textContent).toBe('animating; edit when it settles');
  });

  it('refuses when the open sentinel does not change computed value (text row + notice)', async () => {
    const t = await boot();
    const el = t.el('a');
    // Stub getComputedStyle so box-shadow never changes on sentinel write
    const origGCS = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (node, pseudo) => {
      const real = origGCS(node, pseudo);
      if (node !== el) return real;
      return new Proxy(real, {
        get(target, prop) {
          if (prop === 'getPropertyValue') {
            return (p) => (p === 'box-shadow' ? '0 2px 4px rgba(0, 0, 0, 0.1), 0 8px 24px 2px rgba(0, 0, 0, 0.2)' : target.getPropertyValue(p));
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    };

    t.se.open(el);
    await tick(10);

    expect(t.shadowBtn('box-shadow')).toBeNull();
    const notice = t.row('box-shadow').querySelector('[data-shadow-notice]');
    expect(notice).not.toBeNull();
    expect(notice.textContent).toBe('this property cannot be previewed on this element');
  });

  it.each(['box-shadow 1s ease', 'opacity 1s ease 0s'])('a transition on the property preserves exact inline style for %s', async transition => {
    const t = await boot();
    const el = t.el('a');
    const text = 'transition: ' + transition + ';  color:red';
    el.setAttribute('style', text);
    const before = el.style.cssText;
    // Model a running transition: while transition-property is not none,
    // a write to box-shadow still reads the start value.
    const origGCS = t.win.getComputedStyle.bind(t.win);
    let probedWithTransitions = 0;
    t.win.getComputedStyle = (node, pseudo) => {
      const real = origGCS(node, pseudo);
      if (node !== el) return real;
      return new Proxy(real, {
        get(target, prop) {
          if (prop === 'getPropertyValue') {
            return (q) => {
              if (q === 'box-shadow' && el.style.getPropertyValue('transition-property') !== 'none' && el.style.getPropertyValue('box-shadow')) {
                probedWithTransitions++;
                return '0 2px 4px rgba(0, 0, 0, 0.1), 0 8px 24px 2px rgba(0, 0, 0, 0.2)';
              }
              return target.getPropertyValue(q);
            };
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    };
    t.se.open(el);
    await tick(10);
    expect(probedWithTransitions).toBe(0);
    expect(el.getAttribute('style')).toBe(text);
    expect(t.shadowBtn('box-shadow')).not.toBeNull();
    expect(t.row('box-shadow').querySelector('[data-shadow-notice]')).toBeNull();
    expect(el.style.cssText).toBe(before);
  });

  it('also refuses an !important page rule via the open sentinel and restores inline value + priority', async () => {
    const t = await boot();
    const el = t.el('imp');
    t.se.open(el);
    await tick(10);

    expect(t.shadowBtn('box-shadow')).toBeNull();
    const notice = t.row('box-shadow').querySelector('[data-shadow-notice]');
    expect(notice).not.toBeNull();
    expect(notice.textContent).toBe('this property cannot be previewed on this element');

    // Verify inline priority preservation when an inline !important exists
    const el2 = t.el('a');
    el2.style.setProperty('box-shadow', '0 2px 4px red', 'important');
    t.se.close();
    t.se.open(el2);
    await tick(10);
    expect(el2.style.getPropertyValue('box-shadow')).toBe('0 2px 4px red');
    expect(el2.style.getPropertyPriority('box-shadow')).toBe('important');
  });

  it('refuses unparseable values (env() inside) and keeps a text row', async () => {
    const t = await boot();
    const el = t.el('a');
    // Stub computed box-shadow to carry an env() value (as real browsers accept in stylesheets)
    const origGCS = t.win.getComputedStyle.bind(t.win);
    t.win.getComputedStyle = (node, pseudo) => {
      const real = origGCS(node, pseudo);
      if (node !== el) return real;
      return new Proxy(real, {
        get(target, prop) {
          if (prop === 'getPropertyValue') {
            return (p) => (p === 'box-shadow' ? '0 4px env(safe-area-inset-top) black' : target.getPropertyValue(p));
          }
          const v = target[prop];
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    };
    const origSheets = Array.from(t.win.document.styleSheets || []);
    const envSheet = {
      href: null,
      ownerNode: { id: '', hasAttribute: () => false },
      cssRules: [{
        type: 1,
        selectorText: '.card',
        style: {
          length: 1,
          0: 'box-shadow',
          getPropertyValue: (p) => (p === 'box-shadow' ? '0 4px env(safe-area-inset-top) black' : ''),
          getPropertyPriority: () => '',
        },
      }],
    };
    Object.defineProperty(t.win.document, 'styleSheets', {
      configurable: true,
      get: () => [...origSheets, envSheet],
    });

    t.se.open(el);
    await tick(10);

    const row = t.row('box-shadow');
    expect(row).not.toBeNull();
    expect(t.shadowBtn('box-shadow')).toBeNull();
    expect(row.querySelector('input[type="text"]')).not.toBeNull();
    expect(row.querySelector('[data-shadow-notice]')).not.toBeNull();
  });

  it('emit guard refuses when output does not match model (force parse mismatch) and queues nothing', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.shadowBtn('box-shadow'));
    const pop = t.popover();
    expect(pop).not.toBeNull();

    // Force a parse mismatch during emit by swapping the serialiser to emit a different shadow
    const origSerialise = t.se._css.serialiseShadow;
    t.se._css.serialiseShadow = () => '99px 99px 99px red';
    try {
      press(t.win, pop.querySelector('[data-shadow-add]'));
    } finally {
      t.se._css.serialiseShadow = origSerialise;
    }

    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.el('a').style.getPropertyValue('box-shadow')).toBe('');
    const notice = pop.querySelector('[data-shadow-editor-notice]');
    expect(notice.style.display).toBe('block');
    expect(notice.textContent).toContain('did not match model');
  });
});

describe('E2b: shadow editor interactions, history, off layers, token chips, and Escape order', () => {
  it('detectControlType returns shadow, renders token chip for var() layer, and adds default shadow on empty model', async () => {
    const t = await boot();
    expect(t.se.detectControlType('box-shadow', 'none').type).toBe('shadow');
    expect(t.se.detectControlType('text-shadow', 'none').type).toBe('shadow');

    // Token layer chip
    t.se.open(t.el('tok'));
    await tick(10);
    press(t.win, t.shadowBtn('box-shadow'));
    const pop = t.popover();
    const chip = pop.querySelector('[data-shadow-token-chip="--shadow-md"]');
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain('var(--shadow-md)');
    expect(chip.querySelector('[data-shadow-token-resolved]').textContent).toContain('0 4px 12px');
    // Token layer is not field-edited
    const tokCard = chip.closest('[data-shadow-layer]');
    expect(tokCard.querySelector('[data-shadow-field]')).toBeNull();

    // Empty start -> + Add shadow adds 0 2px 4px in element text color at 20% alpha
    t.se.close();
    t.se.open(t.el('empty'));
    await tick(10);
    press(t.win, t.shadowBtn('box-shadow'));
    const emptyPop = t.popover();
    expect(emptyPop.querySelector('[data-shadow-empty]')).not.toBeNull();
    press(t.win, emptyPop.querySelector('[data-shadow-add]'));
    expect(t.el('empty').style.getPropertyValue('box-shadow')).toBe('0 2px 4px rgba(10, 20, 30, 0.2)');
  });

  it('add, toggle, reorder, and remove are each one history step and undo restores exactly', async () => {
    const t = await boot();
    const el = t.el('a');
    t.se.open(el);
    await tick(10);

    press(t.win, t.shadowBtn('box-shadow'));
    const pop = t.popover();

    // Step 1: Add layer
    press(t.win, pop.querySelector('[data-shadow-add]'));
    const afterAdd = el.style.getPropertyValue('box-shadow');
    expect(pop.querySelectorAll('[data-shadow-layer]')).toHaveLength(3);
    expect(afterAdd).toContain('0 2px 4px rgba(20, 30, 40, 0.2)');

    // Step 2: Reorder layer 0 down
    const firstId = pop.querySelectorAll('[data-shadow-layer]')[0].getAttribute('data-shadow-layer');
    pop.querySelector(`[data-shadow-down="${firstId}"]`).dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    const afterReorder = el.style.getPropertyValue('box-shadow');
    expect(afterReorder.startsWith('0 8px 24px 2px rgba(0, 0, 0, 0.2)')).toBe(true);

    // Step 3: Toggle that layer off
    press(t.win, pop.querySelector(`[data-shadow-toggle="${firstId}"]`));
    const afterToggle = el.style.getPropertyValue('box-shadow');
    expect(afterToggle).not.toContain('0 2px 4px rgba(0, 0, 0, 0.1)');

    // Step 4: Remove the added (last) layer
    const lastId = pop.querySelectorAll('[data-shadow-layer]')[2].getAttribute('data-shadow-layer');
    const action = pop.querySelector('[data-shadow-remove]');
    expect([action.style.width, action.style.height]).toEqual(['24px', '24px']);
    expect(pop.querySelector('[data-popover-close]').style.width).toBe('28px');
    press(t.win, pop.querySelector(`[data-shadow-remove="${lastId}"]`));
    expect(pop.querySelectorAll('[data-shadow-layer]')).toHaveLength(2);

    // Undo Step 4 -> back to afterToggle
    undo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe(afterToggle);
    expect(pop.querySelectorAll('[data-shadow-layer]')).toHaveLength(3);

    // Undo Step 3 -> back to afterReorder
    undo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe(afterReorder);

    // Undo Step 2 -> back to afterAdd
    undo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe(afterAdd);

    // Undo Step 1 -> back to original (no inline shadow, empty queue)
    undo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);

    // Redo Step 1 restores afterAdd
    redo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe(afterAdd);
  });

  it('off layer by id survives reorder and popover reopen, and undo after Attach brings it back', async () => {
    const t = await boot();
    const el = t.el('a');
    t.se.open(el);
    await tick(10);

    press(t.win, t.shadowBtn('box-shadow'));
    let pop = t.popover();
    const initialLayers = [...pop.querySelectorAll('[data-shadow-layer]')];
    expect(initialLayers).toHaveLength(2);
    const id0 = initialLayers[0].getAttribute('data-shadow-layer');

    // Turn off layer 0
    press(t.win, pop.querySelector(`[data-shadow-toggle="${id0}"]`));
    expect(el.style.getPropertyValue('box-shadow')).toBe('0 8px 24px 2px rgba(0, 0, 0, 0.2)');
    expect(t.se.getChanges()[0].layersOff).toEqual([
      { id: id0, css: '0 2px 4px rgba(0, 0, 0, 0.1)', index: 0 },
    ]);

    // Reorder the off layer down to index 1 -> survives by id with updated index
    pop.querySelector(`[data-shadow-down="${id0}"]`).dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
    expect(t.se.getChanges()[0].layersOff).toEqual([
      { id: id0, css: '0 2px 4px rgba(0, 0, 0, 0.1)', index: 1 },
    ]);

    // Close and reopen popover -> off layer is still there at index 1 with same id
    key(t, 'Escape');
    expect(t.popover()).toBeNull();
    press(t.win, t.shadowBtn('box-shadow'));
    pop = t.popover();
    const reopened = [...pop.querySelectorAll('[data-shadow-layer]')];
    expect(reopened).toHaveLength(2);
    expect(reopened[1].getAttribute('data-shadow-layer')).toBe(id0);
    expect(reopened[1].getAttribute('data-shadow-on')).toBe('false');

    // Toggle it back ON -> appears at index 1 (after the other layer)
    press(t.win, pop.querySelector(`[data-shadow-toggle="${id0}"]`));
    expect(el.style.getPropertyValue('box-shadow')).toBe(
      '0 8px 24px 2px rgba(0, 0, 0, 0.2), 0 2px 4px rgba(0, 0, 0, 0.1)'
    );
    expect(t.se.getChanges()[0].layersOff).toBeUndefined();

    // Toggle it OFF again, then Attach
    press(t.win, pop.querySelector(`[data-shadow-toggle="${id0}"]`));
    expect(t.se.getChanges()[0].layersOff).toEqual([
      { id: id0, css: '0 2px 4px rgba(0, 0, 0, 0.1)', index: 1 },
    ]);

    attach(t);
    expect(t.attached).toHaveLength(1);
    const attachedCh = t.attached[0].data.changes[0];
    expect(attachedCh.layersOff).toEqual([
      { id: id0, css: '0 2px 4px rgba(0, 0, 0, 0.1)', index: 1 },
    ]);

    // Undo after Attach brings the turned-off layer back on the page and warns
    undo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe(
      '0 8px 24px 2px rgba(0, 0, 0, 0.2), 0 2px 4px rgba(0, 0, 0, 0.1)'
    );
    expect(toasts(t)).toContain('already attached');
  });

  it('Escape closes the innermost layer first: colour picker menu -> shadow popover (panel stays open)', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.shadowBtn('box-shadow'));
    const pop = t.popover();
    expect(pop).not.toBeNull();

    const colorBtn = pop.querySelector('[data-shadow-color-btn]');
    expect(colorBtn).not.toBeNull();
    press(t.win, colorBtn);
    expect(t.root.querySelector('[data-shadow-color-menu]')).not.toBeNull();

    // 1st Escape: closes colour picker menu only
    key(t, 'Escape');
    expect(t.root.querySelector('[data-shadow-color-menu]')).toBeNull();
    expect(t.popover()).not.toBeNull();
    expect(t.panel()).not.toBeNull();

    // 2nd Escape: closes shadow popover only, leaving panel open
    key(t, 'Escape');
    expect(t.popover()).toBeNull();
    expect(t.panel()).not.toBeNull();
  });

  it('scrubbing a shadow length field previews live without recording history and commits one step on release', async () => {
    const t = await boot();
    const el = t.el('a');
    t.se.open(el);
    await tick(10);

    press(t.win, t.shadowBtn('box-shadow'));
    const pop = t.popover();
    const xInput = pop.querySelector('[data-shadow-field="x"]');
    const xLabel = xInput.closest('div').parentNode.querySelector('span');
    expect(xLabel.textContent).toBe('X');

    // Drag start + two pointermoves: live preview updates DOM, no queued change yet
    xLabel.dispatchEvent(new t.win.MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointermove', { bubbles: true, clientX: 105 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointermove', { bubbles: true, clientX: 112 }));
    expect(el.style.getPropertyValue('box-shadow')).toContain('12px 2px 4px');
    expect(t.se.getChanges()).toHaveLength(0);

    // Release commits ONE history step
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 112 }));
    expect(t.se.getChanges()).toHaveLength(1);
    expect(el.style.getPropertyValue('box-shadow')).toContain('12px 2px 4px');

    // One undo reverts the whole drag
    undo(t);
    expect(el.style.getPropertyValue('box-shadow')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);
  });

  it('indicator formatter writes the layers: off: line after token: for style-edit attachments', { timeout: 30_000 }, async () => {
    rt = await loadIndicator();
    const { win, ind, root, sockets } = rt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    ind.addAttachment('style-edit', {
      label: '.card: 1 change',
      summary: '.card: 1 style change',
      selector: 'div.card',
      element: { tag: 'div', id: '', classes: ['card'], text: 'Card' },
      changes: [
        {
          property: 'box-shadow',
          scope: 'inline',
          original: '0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)',
          current: '0 2px 4px rgba(0,0,0,.1)',
          token: '--shadow-sm',
          layersOff: [
            { id: 'sh-2', css: '0 8px 24px rgba(0,0,0,.2)', index: 1 },
          ],
          source: { selector: '.card', sheet: '/styles.css', value: '0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)' },
        },
      ],
    });
    ind.setMessage('Drop outer shadow');
    const sendBtn = root.querySelector('.__devtool-send');
    expect(sendBtn).not.toBeNull();
    press(win, sendBtn);

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    expect(sent.length).toBeGreaterThan(0);
    const last = sent[sent.length - 1];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    expect(msg).toContain(
      '    token: the new value equals var(--shadow-sm), a token named for this kind of property; write the token\n' +
      '    layers: off: 0 8px 24px rgba(0,0,0,.2) (the user turned it off; remove it from the rule)\n' +
      '    rule: .card in /styles.css sets box-shadow: 0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)'
    );
  });
});

it.each([
  ['opacity, box-shadow, color', 'opacity, color'],
  ['opacity, color', null],
  ['all', 'refused'],
])('protects a running opacity transition with transition-property %s', async (list, expected) => {
  const t = await boot();
  const el = t.el('a');
  el.style.cssText = 'transition-property:' + list + ' !important;transition-duration:1s, 2s;transition-delay:0s, 1s, 2s;transition-timing-function:steps(2, end), ease';
  const before = el.style.cssText;
  el.getAnimations = () => [{ playState: 'running', transitionProperty: 'opacity' }];
  const writes = [];
  const set = el.style.setProperty.bind(el.style);
  el.style.setProperty = (p, ...args) => {
    if (p === 'box-shadow') writes.push([el.style.transitionProperty, el.style.transitionDuration,
      el.style.transitionDelay, el.style.transitionTimingFunction]);
    return set(p, ...args);
  };
  t.se.open(el);
  await tick();
  if (expected === 'refused') {
    expect(t.row('box-shadow').textContent).toContain('animating; edit when it settles');
    expect(writes).toEqual([]);
  } else {
    expect(writes[0]).toEqual(expected
      ? [expected, '1s, 1s', '0s, 2s', 'steps(2, end), steps(2, end)']
      : [list, '1s, 2s', '0s, 1s, 2s', 'steps(2, end), ease']);
  }
  expect(el.style.cssText).toBe(before);
});

it('rechecks all at emit when a different transition starts after open', async () => {
  const t = await boot();
  const el = t.el('a');
  el.style.transitionProperty = 'all';
  el.getAnimations = () => [];
  t.se.open(el);
  press(t.win, t.shadowBtn('box-shadow'));
  const before = el.style.cssText;
  el.getAnimations = () => [{ transitionProperty: 'opacity', playState: 'running' }];
  press(t.win, t.popover().querySelector('[data-shadow-add]'));
  expect(t.popover().querySelector('[data-shadow-editor-notice]').textContent).toBe('animating; edit when it settles');
  expect(el.style.cssText).toBe(before);
  expect(t.se.getChanges()).toEqual([]);
});

it('keeps whole shadow segments together and wraps the track below the colour if needed', async () => {
  const t = await boot();
  t.se.open(t.el('a'));
  press(t.win, t.shadowBtn('box-shadow'));
  const track = t.popover().querySelector('[data-ui-kit="segmented"]');
  expect(track.parentNode.style.flexWrap).toBe('wrap');
  expect(track.previousElementSibling.style.flexGrow).toBe('1');
  expect(track.style.flexShrink).toBe('0');
  expect(track.children).toHaveLength(2);
  for (const button of track.children) {
    expect(button.style.whiteSpace).toBe('nowrap');
    expect(button.style.minWidth).toBe('max-content');
  }
});

it.each([['padding-top','padding'],['border-top-color','border'],['padding-top','all']])(
  'pauses only the transition entry covering %s through %s', async (property, shorthand) => {
    const t = await boot();
    const el = t.el('a');
    let guard;
    t.win.__devtool_style_editor_ext_register('probe-test', host => {
      guard = host.grid.openGuard;
      return {};
    });
    el.style.cssText = 'transition-property:opacity,'+shorthand+',color;transition-duration:1s,2s,3s;'+
      property+':'+(property === 'padding-top' ? '2px' : 'red');
    const before = el.style.cssText;
    const writes = [];
    const set = el.style.setProperty.bind(el.style);
    el.style.setProperty = (p,...args) => {
      if (p === property) writes.push([el.style.transitionProperty,el.style.transitionDuration]);
      return set(p,...args);
    };
    guard(el,property,{parse:v=>v,serialise:v=>v,equals:(a,b)=>a===b,pickSentinel:()=>property === 'padding-top' ? '8px' : 'blue'});
    expect(writes[0]).toEqual(['opacity, color','1s, 3s']);
    expect(el.style.cssText).toBe(before);
  });
