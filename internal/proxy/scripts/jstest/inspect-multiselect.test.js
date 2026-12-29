// @vitest-environment node
// E7a: Multi-select with per-element edits, grouping, mixed values,
// multi-element handles, 200-element / 64 KB caps, Show at this width,
// and line-for-line golden parity with internal/agentmsg/format.go.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder , withLazyEditor, wait } from './load-bundle.js';

// Each test boots whole jsdom pages (hundreds of elements here); on a loaded
// runner running the full jsdom tier that takes longer than the 5s default.
vi.setConfig({ testTimeout: 30000 });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

let rt = null;
// The rAF shim runs on Node's timers, which outlive the jsdom window: a
// frame callback queued by one test could fire after its window closed
// and throw on a missing document, failing whichever test ran next. Track
// the shim's timers and clear them before closing.
const rafTimers = new Set();
const rafShim = (fn) => { const id = setTimeout(() => { rafTimers.delete(id); fn(0); }, 0); rafTimers.add(id); return id; };
const cancelRafShim = (id) => { rafTimers.delete(id); clearTimeout(id); };
afterEach(() => {
  for (const id of rafTimers) clearTimeout(id);
  rafTimers.clear();
  if (rt) { rt.close(); rt = null; }
});

const PAGE = `<!doctype html><html><head><style>
  :root { --space-5: 20px; }
  .card {
    padding: 4px;
    box-sizing: border-box;
    color: rgb(0, 0, 0);
    font-family: Arial, sans-serif;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1);
  }
  .featured { border: 1px solid #ccc; }
  .p-4 { margin: 4px; }
  .auto-card { width: auto; height: 80px; box-sizing: border-box; }
  .pct-card { width: 50%; height: 80px; box-sizing: border-box; }
</style></head><body>
  <div class="card featured p-4" id="c1" style="width: 200px; height: 80px">Card one</div>
  <div class="card p-4" id="c2" style="width: 200px; height: 80px">Card two</div>
  <div class="card" id="c3" style="width: 200px; height: 80px">Card three with a very long heading text exceeding forty characters</div>
  <div class="card" id="c4" style="width: 200px; height: 80px">Card four</div>
  <div class="card" id="c5" style="width: 200px; height: 80px">Card five</div>
  <div class="card" id="c6" style="width: 200px; height: 80px">Card six</div>
  <div class="p-4" id="other-p4">Other p-4</div>
  <section id="outer" style="width: 300px; height: 150px">
    <div id="inner" style="width: 100px; height: 50px">Nested</div>
  </section>
  <div class="auto-card" id="auto1">Auto card</div>
  <div class="pct-card" id="pct1">Pct card</div>
  <input id="page-text-field" type="text" value="keep me" />
</body></html>`;

const MODULES = new Set([
  'frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform',
]);

const tick = (ms = 5) => wait(ms);

async function boot(html = PAGE) {
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
    html,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = rafShim;
      win.cancelAnimationFrame = cancelRafShim;
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  for (const s of rt.sockets) s.open();

  const rects = {
    c1: { left: 20, top: 20, width: 200, height: 80 },
    c2: { left: 240, top: 20, width: 200, height: 80 },
    c3: { left: 460, top: 20, width: 200, height: 80 },
    c4: { left: 20, top: 120, width: 200, height: 80 },
    c5: { left: 240, top: 120, width: 200, height: 80 },
    c6: { left: 460, top: 120, width: 200, height: 80 },
    outer: { left: 20, top: 240, width: 300, height: 150 },
    inner: { left: 40, top: 260, width: 100, height: 50 },
    auto1: { left: 20, top: 420, width: 200, height: 80 },
    pct1: { left: 240, top: 420, width: 180, height: 80 },
  };
  for (const id of Object.keys(rects)) {
    const node = win.document.getElementById(id);
    if (!node) continue;
    const r = rects[id];
    const box = { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
    node.getBoundingClientRect = () => box;
    node.getClientRects = () => [box];
  }

  const root = win.__devtoolGetMountRoot();
  const attached = [];
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };

  return {
    win,
    root,
    attached,
    se: win.__devtool_style_editor,
    transform: win.__devtool_transform,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    handle: (key) => root.querySelector(`[data-transform-handle="${key}"]`),
  };
}

async function loadIndicator() {
  const mods = withLazyEditor(moduleOrder()).filter((n) => n !== 'bootstrap');
  const inst = loadModules(mods, {
    html: '<!doctype html><html><body><div class="card" id="c1">A</div></body></html>',
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = rafShim;
      win.cancelAnimationFrame = cancelRafShim;
    },
  });
  expect(inst.errors).toEqual({});
  const win = inst.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  return {
    win,
    root: win.__devtoolGetMountRoot(),
    ind: win.__devtool_indicator,
    sockets: inst.sockets,
    close: () => inst.close(),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

const overrides = (t) => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n');
const key = (t, k, mods = {}, target = null) =>
  (target || t.win.document).dispatchEvent(new t.win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
const undo = (t) => key(t, 'z', { ctrlKey: true });
const redo = (t) => key(t, 'z', { ctrlKey: true, shiftKey: true });
const attach = (t) => {
  press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
  press(t.win, t.panel().querySelector('[data-review-send]'));
};

function mouse(t, type, x, y, extra = {}) {
  return new t.win.MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y, ...extra });
}
function dragHandle(t, handleKey, from, to) {
  t.handle(handleKey).dispatchEvent(mouse(t, 'pointerdown', from[0], from[1], { button: 0 }));
  t.win.document.dispatchEvent(mouse(t, 'pointermove', to[0], to[1]));
  t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: to[0], clientY: to[1] }));
}
function palEdit(t, id, value) {
  const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
  input.value = value;
  input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
}

async function shiftPick(t, el) {
  t.win.document.elementFromPoint = () => el;
  const overlay = t.root.querySelector('#__devtool-style-overlay');
  overlay.dispatchEvent(mouse(t, 'mousemove', 50, 50));
  await tick(10);
  overlay.dispatchEvent(mouse(t, 'click', 50, 50, { shiftKey: true }));
  await tick(10);
}

describe('E7a: Selecting (Shift+click, Select matching, Ctrl+A, 200 cap)', () => {
  it('keeps the count outside the shrinking selector and hides it on single selection', async () => {
    const t = await boot();
    t.el('c1').className = 'card p-4 rounded-lg long-selector-with-many-utilities';
    t.se.open(t.el('c1'));
    t.se.setSelection(['c1','c2','c3'].map(id => t.el(id)));
    const title = t.panel().querySelector('[data-selector-display]');
    const count = title.nextElementSibling;
    expect(count.hasAttribute('data-selection-count')).toBe(true);
    expect(count.style.flexShrink).toBe('0');
    expect(count.textContent).toBe('3 selected');
    expect(title.textContent).not.toContain('selected');
    t.se.setSelection([t.el('c1')]);
    expect(t.panel().querySelector('[data-selection-count]').hidden).toBe(true);
  });

  it('insets only nearby secondary outlines at the card gap', async () => {
    const t = await boot();
    const cards = ['c1', 'c2', 'c3'].map(id => t.el(id));
    cards.forEach((card, i) => {
      card.getBoundingClientRect = () => new t.win.DOMRect([20, 132, 300][i], 40, 100, 80);
    });
    t.se.open(cards[0]);
    t.se.setSelection(cards);
    expect([...t.root.querySelectorAll('[data-selection-outline]')].map(n => n.style.left))
      .toEqual(['20px', '133px', '300px']);
  });

  it('Shift+click while picking adds elements and removes already-selected ones, with outlines and primary first', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);
    expect(t.se.getSelection()).toEqual([t.el('c1')]);

    // Enter picking via Re-select
    const reselect = [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element');
    press(t.win, reselect);
    await tick(10);

    await shiftPick(t, t.el('c2'));
    await shiftPick(t, t.el('c3'));
    expect(t.se.getSelection()).toEqual([t.el('c1'), t.el('c2'), t.el('c3')]);
    expect(t.root.querySelectorAll('[data-selection-outline]')).toHaveLength(3);
    expect(t.root.querySelectorAll('[data-selection-outline][data-primary="1"]')).toHaveLength(1);

    // Shift+click on already-selected c2 removes it
    await shiftPick(t, t.el('c2'));
    expect(t.se.getSelection()).toEqual([t.el('c1'), t.el('c3')]);
    expect(t.root.querySelectorAll('[data-selection-outline]')).toHaveLength(2);

    // ESC finishes picking while keeping the selection and panel open
    key(t, 'Escape');
    await tick(10);
    expect(t.se.isOpen()).toBe(true);
    expect(t.se.getSelection()).toEqual([t.el('c1'), t.el('c3')]);
  });

  it('Select matching chooser shows tag and class counts with no heuristics and updates count live', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);

    const btn = t.panel().querySelector('[data-select-matching]');
    expect(btn).not.toBeNull();
    press(t.win, btn);
    await tick(10);

    const chooser = t.panel().querySelector('[data-select-matching-chooser]');
    expect(chooser).not.toBeNull();

    const optCard = chooser.querySelector('input[data-match-token=".card"]');
    const optFeatured = chooser.querySelector('input[data-match-token=".featured"]');
    const optP4 = chooser.querySelector('input[data-match-token=".p-4"]');
    const optTag = chooser.querySelector('input[data-match-token="div"]');
    expect(optCard.getAttribute('data-match-count')).toBe('6');
    expect(optFeatured.getAttribute('data-match-count')).toBe('1');
    expect(optP4.getAttribute('data-match-count')).toBe('3');
    expect(Number(optTag.getAttribute('data-match-count'))).toBeGreaterThanOrEqual(8);

    // Nothing ticked by default (no heuristics)
    expect(optCard.checked).toBe(false);
    expect(optFeatured.checked).toBe(false);
    expect(chooser.querySelector('[data-select-matching-count]').textContent).toBe('0 matching');

    // Tick .card -> 6 matching
    optCard.checked = true;
    optCard.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(chooser.querySelector('[data-select-matching-count]').textContent).toBe('6 matching');

    // Also tick .p-4 -> 2 matching (c1 and c2)
    optP4.checked = true;
    optP4.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(chooser.querySelector('[data-select-matching-count]').textContent).toBe('2 matching');

    // Untick .p-4 -> back to 6 matching, apply selection
    optP4.checked = false;
    optP4.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(chooser.querySelector('[data-select-matching-count]').textContent).toBe('6 matching');

    press(t.win, chooser.querySelector('[data-select-matching-apply]'));
    await tick(10);
    expect(t.se.getSelection().map((el) => el.id)).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6']);
  });

  it('Ctrl+A opens the chooser with everything ticked when focus is in the panel, and leaves text fields alone', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);

    // In a text field (inside panel or page), Ctrl+A must NOT open the chooser or call preventDefault
    const field = t.panel().querySelector('input[type="text"], input[type="number"]');
    expect(field).not.toBeNull();
    field.focus();
    const fieldEv = new t.win.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(fieldEv);
    expect(fieldEv.defaultPrevented).toBe(false);
    expect(t.panel().querySelector('[data-select-matching-chooser]')).toBeNull();

    // Also verify page text input keeps Ctrl+A
    const pageField = t.el('page-text-field');
    pageField.focus();
    const pageEv = new t.win.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true });
    pageField.dispatchEvent(pageEv);
    expect(pageEv.defaultPrevented).toBe(false);
    expect(t.panel().querySelector('[data-select-matching-chooser]')).toBeNull();

    // Focus the panel itself -> Ctrl+A opens chooser with every checkbox ticked
    t.panel().focus();
    const panelEv = new t.win.KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true });
    t.panel().dispatchEvent(panelEv);
    expect(panelEv.defaultPrevented).toBe(true);

    const chooser = t.panel().querySelector('[data-select-matching-chooser]');
    expect(chooser).not.toBeNull();
    const cbs = [...chooser.querySelectorAll('input[type="checkbox"]')];
    expect(cbs.length).toBeGreaterThanOrEqual(4);
    expect(cbs.every((cb) => cb.checked)).toBe(true);
    // div.card.featured.p-4 matches only c1
    expect(chooser.querySelector('[data-select-matching-count]').textContent).toBe('1 matching');
  });

  it('caps selection at 200 and refuses adding beyond 200 with a count', async () => {
    const t = await boot();
    const bulk = [];
    for (let i = 0; i < 205; i++) {
      const d = t.win.document.createElement('div');
      d.className = 'bulk-item';
      d.id = `b${i}`;
      d.textContent = `Item ${i}`;
      t.win.document.body.appendChild(d);
      bulk.push(d);
    }

    t.se.open(bulk[0]);
    await tick(10);

    // Chooser refuses 205 elements with a count
    press(t.win, t.panel().querySelector('[data-select-matching]'));
    await tick(10);
    const chooser = t.panel().querySelector('[data-select-matching-chooser]');
    const cb = chooser.querySelector('input[data-match-token=".bulk-item"]');
    cb.checked = true;
    cb.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(chooser.querySelector('[data-select-matching-count]').textContent).toContain('205');
    press(t.win, chooser.querySelector('[data-select-matching-apply]'));
    await tick(10);
    expect(t.se.getSelection()).toHaveLength(1);
    expect(toasts(t)).toContain('205');
    expect(toasts(t)).toContain('200');

    // Selecting exactly 200 succeeds, adding #201 is refused with a count
    expect(t.se.setSelection(bulk.slice(0, 200))).toBe(true);
    expect(t.se.getSelection()).toHaveLength(200);
    expect(t.se.addToSelection(bulk[200])).toBe(false);
    expect(t.se.getSelection()).toHaveLength(200);
    expect(toasts(t)).toContain('200');
  });
});

describe('E7a: Per-element edits, shared:, and single-step exact undo across 3 elements', () => {
  it('counts edits across a selection and explains shared unmapped reasons once', async () => {
    const t = await boot();
    const cards = ['c1','c2'].map(t.el);
    t.se.open(cards[0]);
    t.se.setSelection(cards);
    t.se.editProperty('font-size','23px');
    const strip = () => t.panel().querySelector('[data-changed-strip]');
    const count = () => strip().querySelector('[data-section-count]').textContent;
    const attach = () => t.panel().querySelector('#__devtool-style-attach-btn');
    expect(count()).toBe('2');
    expect(attach().textContent).toBe('Attach Changes (2)');
    t.se.setSelection([cards[0]]);
    expect(count()).toBe('1');
    expect(strip().querySelector('[data-changed-elsewhere]').textContent).toContain('1 more');
    cards.forEach(card=>t.se.getChanges(card)[0].sourceMap={kind:'unmapped',reason:'no map'});
    attach().click();
    const dialog = t.panel().querySelector('[aria-label="Review changes"]');
    expect(dialog.textContent.match(/no map/g)).toHaveLength(1);
    expect(dialog.textContent.indexOf('no map')).toBeLessThan(dialog.textContent.indexOf('font-size'));
  });

  it('per-element is the default across 3 selected cards, keeps shared:, and leaves unselected cards untouched', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    palEdit(t, 'padding', '20');
    await tick(10);

    for (const id of ['c1', 'c2', 'c3']) {
      expect(t.el(id).style.getPropertyValue('padding')).toBe('20px');
      const ch = t.se.getChanges(t.el(id));
      expect(ch).toHaveLength(1);
      expect(ch[0].property).toBe('padding');
      expect(ch[0].current).toBe('20px');
      expect(ch[0].source.selector).toBe('.card');
      expect(ch[0].source.shared).toBe(5);
    }
    for (const id of ['c4', 'c5', 'c6']) {
      expect(t.el(id).style.getPropertyValue('padding')).toBe('');
      expect(t.se.getChanges(t.el(id))).toEqual([]);
    }
  });

  it('applies across 3 elements in ONE history step and undoes all 3 in one Ctrl+Z', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    expect(t.se._historyLength()).toBe(0);
    palEdit(t, 'padding', '20');
    await tick(10);

    expect(t.se._historyLength()).toBe(1);
    for (const id of ['c1', 'c2', 'c3']) {
      expect(t.el(id).style.getPropertyValue('padding')).toBe('20px');
    }

    // One undo reverts all 3 elements and empties every ledger
    undo(t);
    expect(t.se._historyLength()).toBe(0);
    for (const id of ['c1', 'c2', 'c3']) {
      expect(t.el(id).style.getPropertyValue('padding')).toBe('');
      expect(t.se.getChanges(t.el(id))).toEqual([]);
    }

    // One redo puts all 3 back as one step
    redo(t);
    expect(t.se._historyLength()).toBe(1);
    for (const id of ['c1', 'c2', 'c3']) {
      expect(t.el(id).style.getPropertyValue('padding')).toBe('20px');
      expect(t.se.getChanges(t.el(id))).toHaveLength(1);
    }
  });
});

describe('E7a: Grouping at Attach, CSSOM normalisation, golden fixture parity, and 64 KB refusal', () => {
  it('groups identical changes across 3 elements into ONE block listing every element (text cut to 40 with ellipsis)', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    palEdit(t, 'padding', '20');
    await tick(10);
    attach(t);

    expect(t.attached).toHaveLength(1);
    const data = t.attached[0].data;
    expect(data.changes).toHaveLength(1);
    expect(data.changes[0].property).toBe('padding');
    expect(data.changes[0].source.shared).toBe(5);
    expect(data.selection).toEqual({ selected: 3 });
    expect(data.elements).toHaveLength(3);
    expect(data.elements.map((e) => e.id)).toEqual(['c1', 'c2', 'c3']);
    expect(data.elements[0].classes).toEqual(['card', 'featured', 'p-4']);
    expect(data.elements[2].text).toBe('Card three with a very long heading text\u2026');
  });

  it('groups #fff and rgb(255,255,255) together after CSSOM normalisation', async () => {
    const t2 = await boot(`<!doctype html><html><head><style>
      .same { color: rgb(255, 255, 255); }
    </style></head><body>
      <div class="same" id="c1" style="width:100px;height:40px">White hex</div>
      <div class="same" id="c2" style="width:100px;height:40px">White rgb</div>
    </body></html>`);

    // Make computed color report '#fff' on c1 and 'rgb(255,255,255)' on c2 so
    // the raw original strings differ and can only group after CSSOM normalisation.
    const origGCS = t2.win.getComputedStyle;
    t2.win.getComputedStyle = (el) => {
      const real = origGCS.call(t2.win, el);
      if (el === t2.el('c1') || el === t2.el('c2')) {
        return new Proxy(real, {
          get(target, prop) {
            if (prop === 'getPropertyValue') {
              return (p) => {
                if (p === 'color' && !el.style.color) {
                  return el === t2.el('c1') ? '#fff' : 'rgb(255,255,255)';
                }
                return target.getPropertyValue(p);
              };
            }
            const v = target[prop];
            return typeof v === 'function' ? v.bind(target) : v;
          },
        });
      }
      return real;
    };

    t2.se.open(t2.el('c1'));
    await tick(10);
    t2.se.setSelection([t2.el('c1'), t2.el('c2')]);
    await tick(10);

    const colorRow = t2.panel().querySelector('[data-property-row="color"]');
    expect(colorRow).not.toBeNull();
    const colorInput = colorRow.querySelector('input[type="text"]');
    expect(colorInput).not.toBeNull();
    colorInput.value = '#112233';
    colorInput.dispatchEvent(new t2.win.Event('change', { bubbles: true }));
    colorInput.dispatchEvent(new t2.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await tick(25);

    const g1 = t2.se.getChanges(t2.el('c1')).find((c) => c.property === 'color');
    const g2 = t2.se.getChanges(t2.el('c2')).find((c) => c.property === 'color');
    expect(g1.original).toBe('#fff');
    expect(g2.original).toBe('rgb(255,255,255)');

    attach(t2);
    expect(t2.attached).toHaveLength(1);
    expect(t2.attached[0].data.elements.map((e) => e.id)).toEqual(['c1', 'c2']);
  });

  it.each(['combined-scope', 'new-rule', 'responsive', 'grouped', 'grouped-tokens', 'source-map', 'grid-areas', 'grid-place', 'clip', 'transform3d'])('indicator formatter matches %s.txt line for line', { timeout: 30_000 }, async name => {
    const jsonPath = path.join(REPO_ROOT, 'internal/agentmsg/testdata/style-edit', name + '.json');
    const txtPath = path.join(REPO_ROOT, 'internal/agentmsg/testdata/style-edit', name + '.txt');
    const fixture = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const expected = fs.readFileSync(txtPath, 'utf8').trimEnd();

    const indRt = await loadIndicator();
    rt = indRt;
    const { win, ind, root, sockets } = indRt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    ind.addAttachment(fixture.type || 'style-edit', fixture);
    ind.setMessage('Apply grouped edits');
    if (name === 'combined-scope') {
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      win.__devtool_style_editor.pendingAttachments = () => pending;
      press(win, root.querySelector('.__devtool-send'));
      press(win, root.querySelector('.__devtool-send'));
      expect(sockets.flatMap(s => s.sent).filter(m => m.type === 'panel_message')).toHaveLength(0);
      delete win.__devtool_style_editor.pendingAttachments;
      release();
      await tick(1);
    } else press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    expect(sent).toHaveLength(1);
    const last = sent[0];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';

    // Extract the style-edit block from the sent panel message and compare line for line
    const startIdx = msg.indexOf((fixture.type || 'style-edit') + ': ');
    expect(startIdx).toBeGreaterThanOrEqual(0);
    const endIdx = msg.indexOf('\n\n*Use `proxy exec`', startIdx);
    expect(endIdx).toBeGreaterThan(startIdx);
    const actualBlock = msg.slice(startIdx, endIdx).trimEnd();
    if (fixture.type === 'style-edit') {
      const blocks = actualBlock.split(/(?=^  \S[^\n]* → )/m).slice(1);
      expect(blocks).toHaveLength(fixture.changes.length);
      for (const block of blocks) {
        if (/^    (source: (add|swap|remove) class |token: .*Prefer the token)/m.test(block)) {
          expect(block).not.toContain('no declaration identified');
        } else expect(block).toMatch(/^    rule: .+/m);
      }
    }
    expect(actualBlock.split('\n')).toEqual(expected.split('\n'));
  });

  it('splits over 64 KB by whole blocks and refuses one oversized block before sending', { timeout: 30_000 }, async () => {
    const indRt = await loadIndicator();
    rt = indRt;
    const { win, ind, root, sockets } = indRt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);

    // Attach 4 large 200-element blocks (~80 KB total > 64 KB)
    for (let b = 0; b < 4; b++) {
      const elements = [];
      for (let i = 0; i < 200; i++) {
        elements.push({
          selector: `main > section.grid > div#item-${b}-${i}.card.tile`,
          tag: 'div',
          id: `item-${b}-${i}`,
          classes: ['card', 'tile', 'elevated'],
          text: `Card number ${i} with descriptive text label`,
        });
      }
      ind.addAttachment('style-edit', {
        label: `block-${b}`,
        selector: `#item-${b}-0 (+199 more)`,
        selection: { selected: 200 },
        elements,
        changes: [{ property: 'padding', scope: 'inline', original: '4px', current: `${12 + b}px` }],
      });
    }

    ind.setMessage('Big batch');
    press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    expect(sent.length).toBeGreaterThan(1);
    const payloads = sent.map(m => m.payload?.payload || m.data?.payload || m.payload);
    expect(payloads.flatMap(p => p.attachments.map(a => a.data.label))).toEqual(['block-0','block-1','block-2','block-3']);
    payloads.forEach((p, i) => {
      expect(p.message.startsWith('part ' + (i+1) + ' of ' + payloads.length + '\n')).toBe(true);
      expect(Buffer.byteLength(p.message)).toBeLessThanOrEqual(65536);
      expect(p.message.match(/style-edit: /g)).toHaveLength(p.attachments.length);
      for (const a of p.attachments) expect(p.message).toContain(ind.formatStyleEdit(a.data));
    });
    expect(ind.state.attachments).toHaveLength(0);
    ind.addAttachment('style-edit', {selector:'#ok', changes:[]});
    ind.addAttachment('style-edit', {selector:'#big', changes:[{property:'content', original:'', current:'界'.repeat(23000)}]});
    press(win, root.querySelector('.__devtool-send'));
    expect(sockets.flatMap(s => s.sent).filter(m => m?.type === 'panel_message')).toHaveLength(sent.length);
    expect(ind.state.attachments).toHaveLength(2);
    expect(ind.state.lastSendError).toContain('64 KB');
    const toastText = [...root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n');
    expect(toastText).toContain('64 KB');
  });
});

describe('E7a: Mixed values (scalar typing, scrubbing units refusal, structured rows)', () => {
  it('scalar row shows Mixed when elements differ and typing sets all of them; scrubbing refuses mixed units', async () => {
    const t = await boot();
    t.el('c1').style.paddingTop = '10px';
    t.el('c2').style.paddingTop = '20px';
    t.el('c3').style.paddingTop = '30px';

    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    // Same-unit mixed row shows Mixed
    const row = t.panel().querySelector('[data-property-row="padding-top"]');
    expect(row).not.toBeNull();
    expect(row.getAttribute('data-mixed')).toBe('1');
    expect(row.textContent).not.toContain('Mixed');
    const mixedInput = row.querySelector('[data-mixed-input]');
    expect(mixedInput.placeholder).toBe('Mixed');

    // Scrubbing same-unit elements adds the same delta (+5px) in ONE history step
    const label = [...row.querySelectorAll('span')].find((s) => s.textContent === 'padding-top');
    label.dispatchEvent(mouse(t, 'pointerdown', 100, 100, { button: 0 }));
    label.dispatchEvent(mouse(t, 'pointermove', 105, 100));
    label.dispatchEvent(mouse(t, 'pointerup', 105, 100));
    await tick(10);

    expect(t.el('c1').style.getPropertyValue('padding-top')).toBe('15px');
    expect(t.el('c2').style.getPropertyValue('padding-top')).toBe('25px');
    expect(t.el('c3').style.getPropertyValue('padding-top')).toBe('35px');
    expect(t.se._historyLength()).toBe(1);

    // Typing a value into the Mixed scalar input sets all 3 elements
    const rowAfter = t.panel().querySelector('[data-property-row="padding-top"]');
    const inputAfter = rowAfter.querySelector('[data-mixed-input]');
    inputAfter.value = '24px';
    inputAfter.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    await tick(10);
    expect(t.el('c1').style.getPropertyValue('padding-top')).toBe('24px');
    expect(t.el('c2').style.getPropertyValue('padding-top')).toBe('24px');
    expect(t.el('c3').style.getPropertyValue('padding-top')).toBe('24px');

    // Mixed units: 10px vs 2rem -> scrubbing is refused with exact notice
    t.el('c1').style.marginTop = '10px';
    t.el('c2').style.marginTop = '2rem';
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick(10);

    const mRow = t.panel().querySelector('[data-property-row="margin-top"]');
    expect(mRow).not.toBeNull();
    const mLabel = [...mRow.querySelectorAll('span')].find((s) => s.textContent === 'margin-top');
    const histBefore = t.se._historyLength();
    mLabel.dispatchEvent(mouse(t, 'pointerdown', 100, 100, { button: 0 }));
    mLabel.dispatchEvent(mouse(t, 'pointermove', 110, 100));
    mLabel.dispatchEvent(mouse(t, 'pointerup', 110, 100));
    await tick(10);

    expect(toasts(t)).toContain('Mixed units; type a value to set all');
    expect(t.el('c1').style.marginTop).toBe('10px');
    expect(t.el('c2').style.marginTop).toBe('2rem');
    expect(t.se._historyLength()).toBe(histBefore);
  });

  it('structured row shows Mixed: N different values with Set all to this element\'s value (1 step) and Edit one at a time', async () => {
    const t = await boot();
    t.el('c1').style.boxShadow = '0 1px 2px rgba(0, 0, 0, 0.1)';
    t.el('c2').style.boxShadow = '0 4px 8px rgba(0, 0, 0, 0.2)';
    t.el('c3').style.boxShadow = '0 8px 16px rgba(0, 0, 0, 0.3)';

    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    const row = t.panel().querySelector('[data-property-row="box-shadow"]');
    expect(row).not.toBeNull();
    expect(row.querySelector('[data-mixed-label]').textContent).toBe('Mixed: 3 different values');
    const setAllBtn = row.querySelector('[data-mixed-set-all]');
    const editOneBtn = row.querySelector('[data-mixed-edit-one]');
    expect(setAllBtn.textContent).toBe("Set all to this element's value");
    expect(editOneBtn.textContent).toBe('Edit one at a time');

    // Set all to this element's value -> primary value applied to all in ONE step
    press(t.win, setAllBtn);
    await tick(10);
    expect(t.se._historyLength()).toBe(1);
    expect(t.el('c2').style.boxShadow).toBe('0 1px 2px rgba(0, 0, 0, 0.1)');
    expect(t.el('c3').style.boxShadow).toBe('0 1px 2px rgba(0, 0, 0, 0.1)');

    // Undo restores c2 and c3 in one step
    undo(t);
    await tick(10);
    expect(t.el('c2').style.boxShadow).toBe('0 4px 8px rgba(0, 0, 0, 0.2)');
    expect(t.el('c3').style.boxShadow).toBe('0 8px 16px rgba(0, 0, 0, 0.3)');

    // Edit one at a time narrows selection to primary
    const editOneAfterUndo = t.panel().querySelector('[data-property-row="box-shadow"] [data-mixed-edit-one]');
    press(t.win, editOneAfterUndo);
    await tick(10);
    expect(t.se.getSelection()).toEqual([t.el('c1')]);
  });
});

describe('E7a: Handles with several selected and Show at this width', () => {
  it('refuses resize and move when one selected element contains another', async () => {
    const t = await boot();
    t.se.open(t.el('outer'));
    await tick(10);
    t.se.setSelection([t.el('outer'), t.el('inner')]);
    await tick(10);

    // Resize attempt
    dragHandle(t, 'se', [320, 390], [360, 410]);
    await tick(10);
    expect(toasts(t)).toContain('Move or resize the outer element only');
    expect(overrides(t)).toBe('');
    expect(t.se._historyLength()).toBe(0);

    // Move attempt
    dragHandle(t, 'move', [170, 240], [210, 240]);
    await tick(10);
    expect(overrides(t)).toBe('');
    expect(t.se._historyLength()).toBe(0);
  });

  it('multi-resize scales % and rem, excludes auto and undoes both in one step', { timeout: 30_000 }, async () => {
    const t = await boot();
    t.win.document.documentElement.style.fontSize = '20px';
    t.win.document.body.style.width = '360px';
    t.el('c1').style.width = '10rem';
    const els = ['c1', 'pct1', 'auto1'].map(t.el);
    const widths = () => els.map((el) => t.se.authoredSourceFor(el, 'width').value);
    const queued = () => els.slice(0,2).map((el) => t.se.getChanges(el).find((c) => c.property === 'width'));
    const notes = ['width was 10rem, kept as 11rem', 'width was 50%, kept as 55%'];
    t.se.open(els[0]);
    await tick(10);
    t.se.setSelection(els);
    await tick(10);
    expect(widths()).toEqual(['10rem', '50%', 'auto']);
    dragHandle(t, 'e', [220, 60], [240, 60]);
    await tick(10);
    expect(t.se._historyLength()).toBe(1);
    expect(queued().map((c) => c.current)).toEqual(['11rem', '55%']);
    expect(queued().map((c) => c.fixedNote)).toEqual(notes);
    for (const c of queued()) expect(overrides(t)).toContain('width: ' + c.current);
    expect(toasts(t)).toContain('auto1');
    expect(toasts(t)).not.toContain('pct1');
    expect(t.attached).toEqual([]);
    undo(t);
    expect(widths()).toEqual(['10rem', '50%', 'auto']);
    expect(overrides(t)).not.toContain('width:');
    for (const el of els) expect(t.se.getChanges(el)).toEqual([]);
    expect(t.attached).toEqual([]);
    redo(t);
    expect(queued().map((c) => c.fixedNote)).toEqual(notes);
    for (const c of queued()) expect(overrides(t)).toContain('width: ' + c.current);
    attach(t);
    for (const el of els) expect(t.se.getChanges(el)).toEqual([]);
    expect(t.attached).toHaveLength(2);

    rt.close();
    rt = null;
    const indRt = await loadIndicator();
    rt = indRt;
    const { win, ind, root, sockets } = indRt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    for (const a of t.attached) ind.addAttachment(a.type, a.data);
    ind.setMessage('Resize auto card');
    press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    const last = sent[sent.length - 1];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    for (const note of notes) expect(msg).toContain('    ' + note);
  });

  it('scoped multi-resize uses the element font and excludes a compound height', async () => {
    const t = await boot();
    const els = ['c1', 'c2'].map(t.el);
    els[0].style.fontSize = '20px';
    els[0].style.height = '3.14159em';
    els[1].style.height = 'calc(100% - 2rem)';
    const original = els.map((el) => el.style.height);
    t.se.open(els[0]);
    await tick(10);
    t.se.setSelection(els);
    t.se.setScope(':hover');
    await tick(10);
    dragHandle(t, 's', [120, 100], [120, 140]);
    await tick(10);
    const scoped = () => t.win.document.getElementById('__devtool_scoped_edits')?.textContent || '';
    expect(scoped()).toContain('height: 6em');
    expect(scoped()).not.toContain('height: 120px');
    expect(toasts(t)).toContain('calc(');
    expect(overrides(t)).not.toContain('height:');
    expect(t.se.getChanges(els[1])).toEqual([]);
    expect(t.attached).toEqual([]);
    undo(t);
    expect(scoped()).not.toContain('height:');
    expect(els.map((el) => el.style.height)).toEqual(original);
    for (const el of els) expect(t.se.getChanges(el)).toEqual([]);
    redo(t);
    attach(t);
    expect(t.attached.map((a) => a.data.changes[0].fixedNote)).toEqual([
      'height was 3.14159em, kept as 6em',
    ]);
  });

  it('restores the preview and sends nothing if every basis changes or is unknown', async () => {
    const t = await boot();
    const els = ['c1', 'c2'].map(t.el);
    els[0].style.cssText = 'font-size:20px;width:10em';
    els[1].style.width = 'max-content';
    t.se.open(els[0]);
    t.se.setSelection(els);
    await tick(10);
    t.handle('e').dispatchEvent(mouse(t, 'pointerdown', 220, 60, { button: 0 }));
    t.win.document.dispatchEvent(mouse(t, 'pointermove', 240, 60));
    expect(overrides(t)).toContain('11em');
    els[0].style.fontSize = '25px';
    t.win.document.dispatchEvent(mouse(t, 'pointerup', 240, 60));
    expect(overrides(t)).not.toContain('width:');
    expect(toasts(t)).toContain('basis changed');
    expect(toasts(t)).toContain('max-content');
    for (const el of els) expect(t.se.getChanges(el)).toEqual([]);
    expect(t.attached).toEqual([]);
  });

  it('multi-move keeps relative translations and restores each transform on undo', async () => {
    const t = await boot();
    const els = ['c1', 'c2'].map(t.el);
    els[0].style.transform = 'translateX(50%)';
    els[1].style.transform = 'translate(10%, 1em)';
    t.se.open(els[0]);
    await tick(10);
    t.se.setSelection(els);
    await tick(10);
    dragHandle(t, 'move', [120, 60], [160, 60]);
    await tick(10);
    const values = ['translate(70%, 0px)', 'translate(30%, 1em)'];
    expect(els.map((el) => t.se.getChanges(el)[0].current)).toEqual(values);
    for (const value of values) expect(overrides(t)).toContain(value);
    expect(t.attached).toEqual([]);
    undo(t);
    expect(els.map((el) => el.style.transform)).toEqual(['translateX(50%)', 'translate(10%, 1em)']);
    expect(overrides(t)).not.toContain('translate');
    for (const el of els) expect(t.se.getChanges(el)).toEqual([]);
    redo(t);
    attach(t);
    expect(t.attached.map((a) => a.data.changes[0].current)).toEqual(values);
  });

  it('multi-move writes the same translate offset to every selected element in ONE step', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    dragHandle(t, 'move', [120, 60], [160, 60]);
    await tick(10);

    expect(t.se._historyLength()).toBe(1);
    for (const id of ['c1', 'c2', 'c3']) {
      const ch = t.se.getChanges(t.el(id)).find((c) => c.property === 'transform');
      expect(ch).toBeTruthy();
      expect(ch.current).toBe('translate(40px, 0px)');
      expect(ch.resize).toBe('move');
    }

    undo(t);
    await tick(10);
    for (const id of ['c1', 'c2', 'c3']) {
      expect(t.se.getChanges(t.el(id))).toEqual([]);
    }
    expect(overrides(t)).not.toContain('translate(40px, 0px)');
  });

  it('Show at this width keeps the whole selection', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2'), t.el('c3')]);
    await tick(10);

    t.win.innerWidth = 768;
    t.se.setScope('max');
    const widthBtn = t.panel().querySelector('[data-show-at-width]');
    expect(widthBtn).not.toBeNull();
    expect(widthBtn.style.display).not.toBe('none');
    press(t.win, widthBtn);
    await tick(10);

    expect(t.se.getSelection()).toEqual([t.el('c1'), t.el('c2'), t.el('c3')]);
    expect(toasts(t)).not.toContain('Narrowed selection');
  });
});

describe('Multi-select quick palette positioning', () => {
  function stubBox(el, left, top, width, height) {
    const box = { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
    el.getBoundingClientRect = () => box;
    el.getClientRects = () => [box];
    return box;
  }

  function palRect(root) {
    const pal = root.querySelector('#__devtool-palette');
    expect(pal, 'premise broken: missing palette').not.toBeNull();
    const left = parseFloat(pal.style.left);
    const top = parseFloat(pal.style.top);
    const width = pal.offsetWidth || parseFloat(pal.querySelector('[data-palette-bank]').style.width);
    const height = pal.offsetHeight || 80;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }

  function overlaps(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  it('budgets the header as the panel shrinks and restores the diagram on growth', async () => {
    const t = await boot();
    let resize;
    t.win.ResizeObserver = class {
      constructor(callback) { this.callback = callback; }
      observe(node) { if (node.hasAttribute('data-inspect-header')) resize = this.callback; }
      disconnect() {}
      unobserve() {}
    };
    t.se.open(t.el('c1'));
    const panel = t.panel();
    const header = panel.querySelector('[data-inspect-header]');
    Object.defineProperty(header.previousElementSibling, 'offsetHeight', {value: 45});
    Object.defineProperty(header, 'scrollHeight', {value: 104});
    let height = 504;
    Object.defineProperty(panel, 'clientHeight', {get: () => height});
    const frame = () => new Promise(done => t.win.requestAnimationFrame(done));
    const before = header.style.maxHeight;
    resize();
    // Resizing an observed box in the callback is a page error in browsers.
    expect(header.style.maxHeight).toBe(before);
    await frame();
    expect(header.hasAttribute('data-short')).toBe(true);
    expect(header.style.maxHeight).toBe('123px');
    expect(panel.hasAttribute('data-compact-box')).toBe(true);
    const quick = panel.querySelector('[data-quick-toggle]');
    const box = panel.querySelector('[data-box-toggle]');
    for (const button of [quick, box]) {
      button.click();
      expect(button.getAttribute('aria-expanded')).toBe('true');
      button.click();
      expect(button.getAttribute('aria-expanded')).toBe('false');
    }
    height = 800;
    resize();
    await frame();
    expect(header.hasAttribute('data-short')).toBe(false);
    expect(panel.hasAttribute('data-compact-box')).toBe(false);
    expect(header.style.maxHeight).toBe('275px');
  });

  it('starts compact, remembers More and opens both clipboard actions from overflow', async () => {
    const t = await boot();
    const find = selector => t.panel().querySelector(selector);
    t.se.open(t.el('c1'));
    const more = () => find('[data-palette-more]');
    expect(more().getAttribute('aria-expanded')).toBe('false');
    more().click();
    expect(find('[data-palette-home]').hasAttribute('data-show-more')).toBe(true);
    t.se.close();
    t.se.open(t.el('c2'));
    expect(more().textContent).toBe('Less');
    more().click();
    expect(t.win.localStorage.getItem('__devtool_palette_more')).toBe('0');
    const overflow = find('[data-style-overflow]');
    expect(find('[data-style-menu]').hidden).toBe(true);
    overflow.click();
    expect(find('[data-style-menu]').hidden).toBe(false);
    expect(find('[data-style-menu]').querySelectorAll('[data-style-clipboard]')).toHaveLength(2);
    expect(t.root.activeElement).toBe(find('[data-style-clipboard=Copy]'));
    find('[data-style-clipboard=Paste]').focus();
    expect(find('[data-style-menu]').hidden).toBe(false);
    more().focus();
    expect(find('[data-style-menu]').hidden).toBe(true);
    overflow.click();
    overflow.click();
    expect(t.root.activeElement).toBe(overflow);
    expect(find('[data-style-menu]').hidden).toBe(true);
    overflow.click();
    t.win.document.body.dispatchEvent(new t.win.MouseEvent('pointerdown', {bubbles:true, composed:true}));
    expect(overflow.getAttribute('aria-expanded')).toBe('false');
  });

  it('starts under the picker, persists Float across reopen and returns home', async () => {
    const t = await boot();
    t.se.open(t.el('c1'));
    stubBox(t.el('c1'), 300, 480, 200, 80);
    stubBox(t.el('c2'), 540, 480, 200, 80);
    const home = () => t.panel().querySelector('[data-palette-home]');
    const toggle = () => t.panel().querySelector('[data-palette-float]');
    const actions = t.panel().querySelector('[data-style-actions]');
    expect(home().contains(toggle())).toBe(true);
    t.se.setScope('::before');
    expect(actions.style.display).toBe('none');
    expect(toggle().style.display).toBe('none');
    t.se.setScope('base');
    expect(actions.style.display).toBe('flex');
    t.panel().querySelector('[data-scope-picker]').click();
    const field = t.panel().querySelector('[data-target-selector]');
    field.value = '.card';
    field.dispatchEvent(new t.win.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
    expect(actions.style.display).toBe('none');
    expect(toggle().style.display).toBe('none');
    t.se.setSelection([t.el('c1')]);
    expect(actions.style.display).toBe('flex');
    expect(home().previousElementSibling.querySelector('[data-scope-picker]')).toBeTruthy();
    expect(home().querySelector('[data-palette-bank]')).toBeTruthy();
    toggle().click();
    expect(home().querySelector('[data-palette-bank]')).toBeNull();
    expect(toggle().closest('[data-style-actions]').parentNode).toBe(t.panel().querySelector('[data-scope-picker]').parentNode);
    expect(home().hidden).toBe(true);
    expect(t.win.localStorage.getItem('__devtool_palette_float')).toBe('1');
    t.se.close();
    t.se.open(t.el('c2'));
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(home().querySelector('[data-palette-bank]')).toBeNull();
    toggle().click();
    expect(home().querySelector('#__devtool-palette')).toBeTruthy();
    expect(home().hidden).toBe(false);
    expect(home().contains(toggle())).toBe(true);
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });

  it('places palette outside the union of selected rects: below first, then above, then to the side, inside viewport', async () => {
    const t = await boot();
    t.win.innerWidth = 1280;
    t.win.innerHeight = 800;

    for (const node of t.win.document.body.children) stubBox(node, 0, 0, 0, 0);
    // 1. Prefer below the union: c1 and c2 sit side by side at top=20..100.
    // Single-select placement (right of c1 at x=228) would cover c2 (x=240..440).
    const r1 = stubBox(t.el('c1'), 20, 20, 200, 80);
    const r2 = stubBox(t.el('c2'), 240, 20, 200, 80);
    t.se.open(t.el('c1'));
    t.panel().querySelector('[data-palette-float]').click();
    await tick(10);
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick(10);

    const pBelow = palRect(t.root);
    expect(pBelow.top).toBeGreaterThanOrEqual(100);
    expect(overlaps(pBelow, r1)).toBe(false);
    expect(overlaps(pBelow, r2)).toBe(false);
    expect(pBelow.left).toBeGreaterThanOrEqual(0);
    expect(pBelow.right).toBeLessThanOrEqual(1280);
    expect(pBelow.bottom).toBeLessThanOrEqual(800);

    // 2. No room below or beside the union.
    stubBox(t.el('c3'), 445, 600, 800, 200);
    const r1Bot = stubBox(t.el('c1'), 20, 680, 200, 100);
    const r2Bot = stubBox(t.el('c2'), 240, 680, 200, 100);
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick(10);

    const pAbove = palRect(t.root);
    expect(pAbove.bottom).toBeLessThanOrEqual(680);
    expect(overlaps(pAbove, r1Bot)).toBe(false);
    expect(overlaps(pAbove, r2Bot)).toBe(false);
    expect(pAbove.top).toBeGreaterThanOrEqual(0);

    stubBox(t.el('c3'), 0, 0, 0, 0);
    // 3. Neither below nor above fits -> place to the side of the union.
    const r1Tall = stubBox(t.el('c1'), 300, 10, 200, 380);
    const r2Tall = stubBox(t.el('c2'), 300, 400, 200, 390);
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick(10);

    const pSide = palRect(t.root);
    expect(overlaps(pSide, r1Tall)).toBe(false);
    expect(overlaps(pSide, r2Tall)).toBe(false);
    expect(pSide.left >= 500 || pSide.right <= 300).toBe(true);
    expect(pSide.left).toBeGreaterThanOrEqual(0);
    expect(pSide.right).toBeLessThanOrEqual(1280);
    expect(pSide.top).toBeGreaterThanOrEqual(0);
    expect(pSide.bottom).toBeLessThanOrEqual(800);
  });

  it('returns to the same panel row when no floating location fits', async () => {
    const t = await boot();
    stubBox(t.el('c1'), 0, 0, 1000, 400);
    stubBox(t.el('c2'), 0, 400, 1000, 400);
    t.se.open(t.el('c1'));
    t.panel().querySelector('[data-palette-float]').click();
    stubBox(t.panel(), 600, 20, 360, 500);
    t.se.setSelection([t.el('c1'), t.el('c2')]);
    await tick(10);
    const pal = t.root.querySelector('#__devtool-palette');
    expect(pal.parentElement.hasAttribute('data-palette-home')).toBe(true);
    // The first header resize can arrive after placement has already failed.
    const header = t.panel().querySelector('[data-inspect-header]');
    header.setAttribute('data-short', '');
    expect(header.querySelector('[data-quick-toggle]').getAttribute('aria-expanded')).toBe('true');
    expect(pal.querySelector('[data-palette-ctl]')).toBeTruthy();
    expect(t.panel().querySelector('[data-palette-float]').getAttribute('aria-pressed')).toBe('false');
    expect(t.root.querySelector('[data-palette-pill],[data-palette-slot]')).toBeNull();
    t.panel().querySelector('[data-scope-picker]').click();
    await tick(10);
    expect(pal.style.display).toBe('none');
    t.panel().querySelector('[data-target-popover] [data-popover-close]').click();
    await tick(10);
    expect(pal.style.display).toBe('');
  });
});

it('rejects sibling cards for single and multiple selections and docks on a blocking panel', async () => {
  const { win, el, root, se } = await boot();
  win.innerWidth = 1000;
  win.innerHeight = 800;
  const box = (node, ...args) => { node.getBoundingClientRect = () => new win.DOMRect(...args); };
  for (const node of win.document.body.children) box(node, 0, 0, 0, 0);
  box(el('c1'), 30, 100, 200, 80);
  box(el('c2'), 240, 100, 200, 80);
  se.open(el('c1'));
  root.querySelector('[data-palette-float]').click();
  await tick(10);
  const palette = () => root.querySelector('#__devtool-palette').style;
  expect(palette().top).toBe('192px');
  box(el('c3'), 20, 180, 500, 60);
  se.setSelection([el('c1'), el('c2')]);
  await tick(10);
  expect(parseFloat(palette().left)).toBeGreaterThanOrEqual(452);
  expect(parseFloat(palette().top) + 80).toBeLessThanOrEqual(180);
  box(root.querySelector('#__devtool-style-panel'), 0, 0, 350, 500);
  box(el('c1'), 0, 0, 1000, 800);
  for (const selection of [[el('c1')], [el('c1'), el('c2')]]) {
    se.setSelection(selection);
    await tick(10);
    expect(root.querySelector('[data-palette-home] #__devtool-palette')).toBeTruthy();
  }
});

it('floats below Inspect when the grid edge is blocked, docking if the gap closes', async () => {
  const {win, el} = await boot();
  const rect = (x,y,w,h) => new win.DOMRect(x,y,w,h);
  el('c2').getBoundingClientRect = () => rect(32,420,500,96);
  el('c3').getBoundingClientRect = () => rect(32,516,348,160);
  el('c4').getBoundingClientRect = () => rect(32,118,1216,140);
  const position = () => win.__devtool_palette.computePosition(rect(32,360,1216,60),
    1280,720,180,[rect(700,10,560,504)],[el('c1')],288);
  expect(position()).toEqual({x:496,y:522});
  el('c3').getBoundingClientRect = () => rect(32,516,1216,160);
  expect(position()).toBeNull();
});

it('nudges along the same edge to clear a text fragment and rejects distant or obstructed space', async () => {
  const { win, el } = await boot();
  const target = el('c1');
  const other = el('c2');
  for (const node of win.document.body.children) node.getBoundingClientRect = () => new win.DOMRect();
  const s = new win.DOMRect(120, 20, 100, 40);
  const pos = () => win.__devtool_palette.computePosition(s, 640, 480, 80, [], [target], 288);
  win.Range.prototype.getClientRects = function() {
    return this.startContainer.parentNode === other ? [new win.DOMRect(400, 80, 50, 20)] : [];
  };
  expect(pos()).toEqual({ x: 104, y: 72 });
  other.getBoundingClientRect = () => new win.DOMRect(0, 0, 640, 480);
  expect(pos()).toBeNull();
});

it('shows mixed quick values, then common values after editing', async () => {
  const t = await boot();
  const a = t.el('c1'), b = t.el('c2');
  a.style.cssText = 'padding:16px;opacity:.5;background-color:red;display:block';
  b.style.cssText = 'padding:16px 12px;opacity:1;background-color:blue;display:grid';
  t.se.open(a);
  t.se.setSelection([a,b]);
  const ctl = id => t.root.querySelector('[data-palette-ctl="' + id + '"]');
  const pad = () => ctl('padding').querySelector('input');
  expect(pad().value).toBe('');
  expect(pad().placeholder).toBe('Mixed');
  expect(ctl('opacity').querySelector('input').placeholder).toBe('Mixed');
  expect(ctl('opacity').querySelector('input[type=range]').hidden).toBe(true);
  expect(ctl('background-color').textContent).toContain('Mixed');
  expect(ctl('display').querySelector('select').selectedOptions[0].textContent).toBe('Mixed');
  t.se.editProperty('padding','24px');
  expect(pad().value).toBe('24');
  expect(pad().placeholder).toBe('');
  t.se.undo();
  expect(pad().placeholder).toBe('Mixed');
  t.se.setSelection([a]);
  expect(pad().value).toBe('16');
  b.style.padding = '1rem';
  t.se.setSelection([a,b]);
  expect(pad().placeholder).toBe('Mixed');
  palEdit(t, 'padding', '8 ');
  expect(pad().value).toBe('8 ');
  expect(pad().placeholder).toBe('');
  palEdit(t, 'padding', '8 12');
  expect([a.style.padding,b.style.padding]).toEqual(['8px 12px','8px 12px']);
});
