// @vitest-environment node
// Panel layout for Inspect's style editor (spec §5):
// resizable width via page-facing grip [320, 560] persisted with position,
// narrow two-line row layout below 400px, dynamic ch-sized number inputs,
// ellipsis property names, keyboard-driven unit menu, unified placeMenu(),
// and Arrow / Shift+Arrow stepping on number inputs.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder , withLazyEditor, wait } from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = `<!doctype html><html><head><style>:root { --space-5: 20px; } .card { padding: 4px; box-sizing: border-box; --card-pad: 3px; }</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px; border-bottom-left-radius: 12px; border-bottom-right-radius: 8px; padding-block-start: 2px; padding-block-end: 4px; transition-timing-function: ease">A</div>
  <div class="card" id="b" style="width: 120px; height: 40px">B</div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => wait(ms);

async function boot(opts = {}) {
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
    html: PAGE,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (opts.storage) {
        for (const [k, v] of Object.entries(opts.storage)) {
          win.localStorage.setItem(k, v);
        }
      }
      if (opts.innerWidth) win.innerWidth = opts.innerWidth;
      if (opts.innerHeight) win.innerHeight = opts.innerHeight;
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
  const attached = [];
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };
  return {
    win,
    root,
    attached,
    se: win.__devtool_style_editor,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
  };
}

function pointerEvent(win, type, x, y) {
  return new win.MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX: x, clientY: y, button: 0 });
}

function dragGrip(t, startX, endX) {
  const grip = t.panel().querySelector('[data-panel-grip]');
  expect(grip, 'premise broken: missing resize grip').not.toBeNull();
  grip.dispatchEvent(pointerEvent(t.win, 'pointerdown', startX, 100));
  t.win.document.dispatchEvent(pointerEvent(t.win, 'pointermove', endX, 100));
  t.win.document.dispatchEvent(pointerEvent(t.win, 'pointerup', endX, 100));
}

describe('Inspect panel layout: resizable width & persistence', () => {
  it('places the grip on the page-facing edge and clamps width to [320, 560] while keeping right edge fixed', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    t.se.open(t.el('a'));
    await tick(10);

    const panel = t.panel();
    const grip = panel.querySelector('[data-panel-grip]');
    expect(grip).not.toBeNull();
    expect(grip.style.cursor).toBe('ew-resize');
    expect(grip.style.width).toBe('6px');
    // Default position is on the right half -> grip on left edge
    expect(grip.style.left).toBe('0px');

    const startLeft = parseFloat(panel.style.left);
    const startRight = startLeft + 360;

    // Drag left grip far to the left -> clamped at 560px, right edge fixed
    dragGrip(t, startLeft, startLeft - 400);
    expect(panel.style.width).toBe('560px');
    expect(parseFloat(panel.style.left) + 560).toBe(startRight);

    // Drag left grip far to the right -> clamped at 320px, right edge fixed
    const wideLeft = parseFloat(panel.style.left);
    dragGrip(t, wideLeft, wideLeft + 500);
    expect(panel.style.width).toBe('320px');
    expect(parseFloat(panel.style.left) + 320).toBe(startRight);
  });

  it('places the grip on the right edge when the panel is on the left half of the viewport', async () => {
    const t = await boot({
      innerWidth: 1280,
      innerHeight: 800,
      storage: { __devtool_style_editor_pos: JSON.stringify({ x: 20, y: 80, w: 360 }) },
    });
    // Place target on the right so avoidElement keeps the panel on the left half
    t.el('b').getBoundingClientRect = () =>
      ({ left: 900, top: 200, width: 120, height: 40, right: 1020, bottom: 240, x: 900, y: 200 });
    t.se.open(t.el('b'));
    await tick(10);

    const panel = t.panel();
    const grip = panel.querySelector('[data-panel-grip]');
    expect(grip.style.right).toBe('0px');

    dragGrip(t, 380, 480);
    expect(panel.style.width).toBe('460px');
    expect(parseFloat(panel.style.left)).toBe(20);
  });

  it('persists panel width alongside position and reloads it in a fresh session', async () => {
    const t1 = await boot({ innerWidth: 1280, innerHeight: 800 });
    t1.se.open(t1.el('a'));
    await tick(10);

    const startLeft = parseFloat(t1.panel().style.left);
    dragGrip(t1, startLeft, startLeft - 120); // 360 + 120 = 480
    expect(t1.panel().style.width).toBe('480px');

    const saved = t1.win.localStorage.getItem('__devtool_style_editor_pos');
    expect(saved).not.toBeNull();
    const parsed = JSON.parse(saved);
    expect(parsed.w).toBe(480);
    expect(typeof parsed.x).toBe('number');
    expect(typeof parsed.y).toBe('number');

    rt.close();
    rt = null;

    const t2 = await boot({
      innerWidth: 1280,
      innerHeight: 800,
      storage: { __devtool_style_editor_pos: saved },
    });
    t2.se.open(t2.el('a'));
    await tick(10);
    expect(t2.panel().style.width).toBe('480px');
  });
});

describe('Inspect panel layout: narrow mode & long text', () => {
  it('sets data-narrow below 400px, clears it at or above 400px, and injects layout style + row aux markers', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    t.se.open(t.el('a'));
    await tick(10);

    const panel = t.panel();
    // Default 360px -> narrow
    expect(panel.getAttribute('data-narrow')).toBe('1');
    const styleEl = panel.querySelector('style[data-panel-layout]');
    expect(styleEl).not.toBeNull();
    expect(styleEl.textContent).toContain('[data-narrow]');
    expect(styleEl.textContent).toContain('flex-wrap: wrap');
    expect(styleEl.textContent).toContain('margin-left: min(106px, 31%)');

    // Existing data attributes kept and aux markers present
    const padRow = panel.querySelector('[data-property-row="padding-top"]') ||
      panel.querySelector('[data-property-row="padding"]');
    expect(padRow).not.toBeNull();
    expect(padRow.querySelector('[data-property-control]')).not.toBeNull();
    expect(padRow.querySelector('button[title="Reset to original"]').hasAttribute('data-row-aux')).toBe(true);
    const tokSel = panel.querySelector('select[data-token-for]');
    if (tokSel) {
      expect(tokSel.hasAttribute('data-row-aux')).toBe(true);
    }

    // Resize to exactly 400px -> data-narrow cleared
    const startLeft = parseFloat(panel.style.left);
    dragGrip(t, startLeft, startLeft - 40);
    expect(panel.style.width).toBe('400px');
    expect(panel.hasAttribute('data-narrow')).toBe(false);

    // Resize back to 399px -> data-narrow set again
    const at400Left = parseFloat(panel.style.left);
    dragGrip(t, at400Left, at400Left + 1);
    expect(panel.style.width).toBe('399px');
    expect(panel.getAttribute('data-narrow')).toBe('1');
  });

  it('sizes the number input between 5ch and 10ch and sets title to the full value', async () => {
    const t = await boot();
    const ctl = t.se.renderControl('width', '8px', () => {});
    const num = ctl.querySelector('input[type="number"]');
    expect(num).not.toBeNull();

    // '8' -> len 1 + 2 = 3 -> clamped to 5ch
    expect(num.style.width).toBe('calc(5ch + 10px)');
    expect(num.title).toBe('8');

    // '12345' -> len 5 + 2 = 7ch
    num.value = '12345';
    num.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    expect(num.style.width).toBe('calc(7ch + 10px)');
    expect(num.title).toBe('12345');

    // '123456789012' -> len 12 + 2 = 14 -> clamped to 10ch, title holds full value
    num.value = '123456789012';
    num.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    expect(num.style.width).toBe('calc(10ch + 10px)');
    expect(num.title).toBe('123456789012');
  });

  it('keeps labels distinct within every section at 320px, including folded rows', async () => {
    const t = await boot({ storage: { __devtool_style_editor_pos: JSON.stringify({ x: 500, y: 20, w: 320 }) } });
    t.se.open(t.el('a'));
    const panel = t.panel();
    expect(panel.style.width).toBe('320px');
    const labels = {};
    for (const section of panel.querySelector('#__devtool-style-content').children) {
      const seen = new Set();
      for (const row of section.querySelectorAll('[data-property-row]')) {
        const prop = row.dataset.propertyRow;
        const name = row.querySelector('[data-property-label]');
        expect(name.title.startsWith(prop)).toBe(true);
        expect(name.getAttribute('aria-label')).toBe(prop);
        expect(seen.has(name.textContent)).toBe(false);
        seen.add(name.textContent);
        labels[prop] = name.textContent;
      }
    }
    expect(labels).toMatchObject({
      'border-bottom-left-radius': 'radius bottom-left', 'border-bottom-right-radius': 'radius bottom-right',
      'padding-block-start': 'padding block-start', 'padding-block-end': 'padding block-end',
      'transition-timing-function': expect.stringMatching(/^trans.*…-function$/)
    });
  });

  it('reserves the primary focus ring for keyboard focus on panel and popovers', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const css = t.panel().querySelector('[data-panel-layout]').textContent;
    expect(css).toContain('[data-keyboard-focus]:focus-visible');
    expect(css).toContain('[data-keyboard-focus] [data-menu-mode]:focus-visible');
    const panel = t.panel();
    expect(panel.hasAttribute('data-keyboard-focus')).toBe(false);
    panel.dispatchEvent(new t.win.KeyboardEvent('keydown', {key:'Tab', bubbles:true, composed:true}));
    expect(panel.hasAttribute('data-keyboard-focus')).toBe(true);
    t.el('a').dispatchEvent(pointerEvent(t.win, 'pointerdown', 30, 30));
    panel.focus();
    expect(panel.hasAttribute('data-keyboard-focus')).toBe(false);
    expect(css).toContain('outline: none');
    expect(css).toContain('outline: 2px solid');
  });
});

describe('Inspect panel layout: unit menu & keyboard', () => {
  it('Down + Enter changes the unit and the element style; Escape closes only the menu, not the panel', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    t.se.open(t.el('a'));
    await tick(10);

    const widthRow = t.panel().querySelector('[data-property-row="width"]');
    expect(widthRow).not.toBeNull();
    const unitBtn = widthRow.querySelector('[data-unit-button]');
    expect(unitBtn).not.toBeNull();
    expect(unitBtn.getAttribute('aria-haspopup')).toBe('listbox');
    expect(unitBtn.textContent).toBe('px \u25be');

    // Open the menu and press Escape -> menu closes, panel stays open
    unitBtn.click();
    let menu = t.panel().querySelector('[data-unit-menu]');
    expect(menu).not.toBeNull();
    expect(menu.getAttribute('role')).toBe('listbox');
    const pxOpt = menu.querySelector('[role="option"][aria-selected="true"]');
    expect(pxOpt).not.toBeNull();
    expect(pxOpt.textContent).toBe('px');

    menu.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(t.panel().querySelector('[data-unit-menu]')).toBeNull();
    expect(t.se.isOpen()).toBe(true);

    // Also verify Escape dispatched with composed:true (document capture overlayStack) keeps panel open
    unitBtn.click();
    menu = t.panel().querySelector('[data-unit-menu]');
    expect(menu).not.toBeNull();
    menu.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
    expect(t.panel().querySelector('[data-unit-menu]')).toBeNull();
    expect(t.se.isOpen()).toBe(true);

    // Open again, press ArrowDown (px -> rem) then Enter
    unitBtn.click();
    menu = t.panel().querySelector('[data-unit-menu]');
    expect(menu).not.toBeNull();
    menu.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    menu.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    // Menu closed, button updated to rem, focus returned to button
    expect(t.panel().querySelector('[data-unit-menu]')).toBeNull();
    expect(unitBtn.textContent).toBe('rem \u25be');
    expect(t.root.activeElement || t.win.document.activeElement).toBe(unitBtn);

    // Debounced onChange updates the element's style to rem (200px / 16 = 12.5rem)
    await tick(40);
    expect(t.el('a').style.width).toBe('12.5rem');
  });

  it('Shift+ArrowUp and ArrowDown step number inputs by 10x and 1x step and prevent default', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    const num = t.panel().querySelector('[data-property-row="width"] input[type="number"]');
    expect(num).not.toBeNull();
    expect(num.value).toBe('200');

    const evUp = new t.win.KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true, cancelable: true });
    num.dispatchEvent(evUp);
    expect(evUp.defaultPrevented).toBe(true);
    expect(num.value).toBe('210');

    await tick(40);
    expect(t.el('a').style.width).toBe('210px');

    const evDown = new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    num.dispatchEvent(evDown);
    expect(evDown.defaultPrevented).toBe(true);
    expect(num.value).toBe('209');

    await tick(40);
    expect(t.el('a').style.width).toBe('209px');
  });
});

describe('Inspect panel layout: placeMenu', () => {
  function stubRect(el, r) {
    el.getBoundingClientRect = () => ({
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      right: r.left + r.width,
      bottom: r.top + r.height,
      x: r.left,
      y: r.top,
    });
  }

  it.each([
    [20, 80, 1160, 140, 820, 232],
    [20, 640, 1160, 100, 820, 8],
    [20, 40, 1160, 720, 820, 232],
    [10, 40, 1010, 720, 820, 232]
  ])('avoids the top handles and minimizes overlap for (%i,%i,%i,%i)', async (left, top, width, height, x, y) => {
    const t = await boot({innerWidth:1200, innerHeight:800});
    stubRect(t.el('a'), {left, top, width, height});
    t.se.open(t.el('a'));
    expect(t.panel().style.left).toBe(x + 'px');
    expect(t.panel().style.top).toBe(y + 'px');
  });

  it.each([[120,120,true],[540,150,true],[120,230,false],[460,200,false]])(
    'keeps a usable panel and clears a wide target only with room at %i+%i', async (top,height,clears) => {
      const t = await boot({innerWidth:1200,innerHeight:800});
      stubRect(t.el('a'), {left:0,top,width:1200,height});
      t.se.open(t.el('a'));
      const panel = t.panel().style, y = parseFloat(panel.top), room = parseFloat(panel.maxHeight);
      // The header takes 40%. A shorter panel would clip its Quick button.
      expect(room).toBeGreaterThanOrEqual(480);
      expect(y >= top + height || y + room <= top).toBe(clears);
    });

  it('keeps Rules beside the value before the narrow row break and opens a sheet', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const button = t.panel().querySelector('[data-cascade-button="width"]');
    expect(button.textContent).toBe('Rules');
    expect(button.style.height).toBe('24px');
    expect(button.previousElementSibling.hasAttribute('data-property-control')).toBe(true);
    expect(button.nextElementSibling.hasAttribute('data-row-break')).toBe(true);
    button.click();
    const pop = t.panel().querySelector('[data-cascade-popover]');
    expect(pop.dataset.menuMode).toBe('sheet');
    expect(pop.querySelector('[data-menu-back]')).toBeNull();
    pop.querySelector('[data-popover-close]').click();
    expect(pop.isConnected).toBe(false);
  });

  it('reveals the whole box model when a unit row fits with it', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const content = t.panel().querySelector('#__devtool-style-content');
    const box = content.firstElementChild;
    Object.defineProperty(box, 'offsetHeight', {value:158});
    stubRect(content, {left:20, top:100, width:360, height:460});
    const unit = content.querySelector('[data-unit-button]');
    stubRect(unit.closest('[data-property-row]'), {left:20, top:300, width:330, height:36});
    content.scrollTop = 60;
    unit.click();
    expect(content.scrollTop).toBe(0);
  });

  it('refits Rules and reveals its row when only the header or diagram resizes', async () => {
    const t = await boot();
    const resize = new Map();
    t.win.ResizeObserver = class {
      constructor(callback) { this.callback = callback; }
      observe(node) { resize.set(node, this.callback); }
      unobserve(node) { resize.delete(node); }
      disconnect() {}
    };
    t.se.open(t.el('a'));
    const panel = t.panel();
    Object.defineProperty(panel, 'clientHeight', {value: 420});
    const content = panel.querySelector('#__devtool-style-content');
    const button = panel.querySelector('[data-cascade-button="width"]');
    const row = button.closest('[data-property-row]');
    stubRect(content, {left:20, top:100, width:360, height:169});
    button.click();
    const sheet = panel.querySelector('[data-cascade-popover]');
    expect(sheet.style.top).toBe('100px');
    stubRect(content, {left:20, top:96, width:360, height:169});
    resize.get(panel.querySelector('[data-inspect-header]'))();
    await new Promise(done => t.win.requestAnimationFrame(done));
    expect(sheet.style.top).toBe('96px');
    row.scrollIntoView = vi.fn();
    resize.get(panel.querySelector('[data-box-toggle]').parentElement)();
    expect(row.scrollIntoView).toHaveBeenCalledWith({block: 'nearest'});
  });

  it('returns below when menu fits below anchor, and aligns with the content box', async () => {
    const t = await boot();
    const doc = t.win.document;
    const panel = doc.createElement('div');
    const anchor = doc.createElement('button');
    const menu = doc.createElement('div');
    panel.appendChild(menu);

    stubRect(panel, { left: 100, top: 100, width: 320, height: 400 }); // right 420, bottom 500
    stubRect(anchor, { left: 370, top: 140, width: 40, height: 24 });  // bottom 164
    stubRect(menu, { left: 0, top: 0, width: 100, height: 120 });

    const res = t.se._placeMenu(anchor, menu, panel);
    expect(res.mode).toBe('below');
    expect(res.top).toBeGreaterThanOrEqual(164);
    expect(res.top + 120).toBeLessThanOrEqual(500);
    expect(res.left).toBe(100);
    expect(menu.querySelector('[data-menu-back]')).toBeNull();
  });

  it('returns above when menu does not fit below anchor but fits above', async () => {
    const t = await boot();
    const doc = t.win.document;
    const panel = doc.createElement('div');
    const anchor = doc.createElement('button');
    const menu = doc.createElement('div');
    panel.appendChild(menu);

    stubRect(panel, { left: 100, top: 100, width: 320, height: 400 }); // bottom 500
    stubRect(anchor, { left: 120, top: 440, width: 40, height: 24 });  // bottom 464 (36px below), 340px above
    stubRect(menu, { left: 0, top: 0, width: 80, height: 120 });

    const res = t.se._placeMenu(anchor, menu, panel);
    expect(res.mode).toBe('above');
    expect(res.top + 120).toBeLessThanOrEqual(440);
    expect(res.top).toBeGreaterThanOrEqual(100);
    expect(res.left).toBe(100);
    expect(menu.querySelector('[data-menu-back]')).toBeNull();
  });

  it('returns sheet filling panel content area with a working back button when neither below nor above fits', async () => {
    const t = await boot();
    const doc = t.win.document;
    const panel = doc.createElement('div');
    const anchor = doc.createElement('button');
    const menu = doc.createElement('div');
    panel.appendChild(menu);

    stubRect(panel, { left: 100, top: 100, width: 320, height: 200 }); // bottom 300
    stubRect(anchor, { left: 140, top: 190, width: 40, height: 20 });  // 90px above, 90px below
    stubRect(menu, { left: 0, top: 0, width: 120, height: 150 });      // fits neither above nor below

    const res = t.se._placeMenu(anchor, menu, panel);
    expect(res.mode).toBe('sheet');
    expect(res.left).toBe(100);
    expect(res.top).toBe(100);
    expect(menu.style.width).toBe('320px');
    expect(menu.style.height).toBe('200px');

    const backBtn = menu.querySelector('[data-menu-back]');
    expect(backBtn).not.toBeNull();
    backBtn.click();
    expect(menu.parentNode).toBeNull();
  });
});

describe('Inspect panel layout: placeMenu never leaves the content box', () => {
  it('a panel placed low keeps its footer in the window: its height is capped by the room under its top', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    t.win.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({ x: 760, y: 700, w: 360 }));
    t.se.open(t.el('a'));
    const panel = t.panel();
    const top = parseFloat(panel.style.top);
    const maxH = parseFloat(panel.style.maxHeight);
    expect(top).toBeLessThanOrEqual(800 - 240 - 8);
    expect(top + maxH).toBeLessThanOrEqual(800 - 8);
    expect(maxH).toBeGreaterThanOrEqual(240);
  });

  function stubRect(el, r) {
    el.getBoundingClientRect = () => ({ left: r.left, top: r.top, width: r.width, height: r.height,
      right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top });
  }
  function rig(t) {
    const doc = t.win.document;
    const panel = doc.createElement('div');
    const content = doc.createElement('div');
    content.id = '__devtool-style-content';
    const menu = doc.createElement('div');
    panel.appendChild(content);
    panel.appendChild(menu);
    stubRect(panel, { left: 100, top: 100, width: 320, height: 500 });  // title bar + Edit row: 100..180
    stubRect(content, { left: 100, top: 180, width: 320, height: 400 }); // content: 180..580
    stubRect(menu, { left: 0, top: 0, width: 200, height: 150 });
    return { doc, panel, content, menu };
  }

  function editor(t, top, height) {
    const { panel, content, menu, doc } = rig(t);
    panel.style.top = top + 'px';
    panel.style.maxHeight = height + 'px';
    panel.getBoundingClientRect = () => ({
      top: parseFloat(panel.style.top), height: parseFloat(panel.style.maxHeight), width: 320
    });
    content.getBoundingClientRect = () => ({
      left: 100, top: parseFloat(panel.style.top) + 80,
      width: 320, height: parseFloat(panel.style.maxHeight) - 129
    });
    menu.dataset.uiKit = 'popover';
    t.se._placeMenu(doc.createElement('button'), menu, panel);
    return { panel, menu };
  }

  it('grows a low panel past 70vh before placing the sheet and restores it on close', async () => {
    const t = await boot({ innerHeight: 600 });
    const { panel, menu } = editor(t, 300, 292);
    expect(panel.style.top).toBe('143px');
    expect(panel.style.maxHeight).toBe('449px');
    expect(menu.style.top).toBe('223px');
    expect(menu.style.height).toBe('320px');
    menu.remove();
    await tick();
    expect(panel.style.top).toBe('300px');
    expect(panel.style.maxHeight).toBe('292px');
  });

  it('uses all available room between the window margins on a short screen', async () => {
    const t = await boot({ innerHeight: 340 });
    const { panel, menu } = editor(t, 92, 240);
    expect(panel.style.top).toBe('8px');
    expect(panel.style.maxHeight).toBe('324px');
    expect(menu.style.height).toBe('195px');
  });

  it('leaves a panel with enough room alone', async () => {
    const t = await boot({ innerHeight: 900 });
    const { panel, menu } = editor(t, 200, 500);
    expect(panel.style.top).toBe('200px');
    expect(panel.style.maxHeight).toBe('500px');
    expect(menu.style.height).toBe('371px');
  });

  it('keeps the user’s new position and height after a drag', async () => {
    const t = await boot({ innerHeight: 600 });
    const { panel, menu } = editor(t, 300, 292);
    panel.style.top = '240px';
    panel.style.maxHeight = '352px';
    menu.remove();
    await tick();
    expect(panel.style.top).toBe('240px');
    expect(panel.style.maxHeight).toBe('352px');
  });

  it('keeps secondary text legible and title and row controls at least 24px', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const panel = t.panel();
    const colors = t.win.__devtoolTokens.theme();
    for (const row of panel.querySelectorAll('[data-property-row]')) {
      expect(Number(row.style.opacity || 1)).toBe(1);
    }
    function luminance(hex) {
      const rgb = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
        .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    }
    for (const surface of [colors.surface, colors.surfaceAlt]) {
      const [a, b] = [surface, colors.textMuted].map(luminance).sort((x, y) => x - y);
      expect((b + 0.05) / (a + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
    for (const btn of panel.querySelector('[data-selector-display]').parentElement.querySelectorAll('button')) {
      expect(btn.style.width).toBe('28px');
      expect(btn.style.height).toBe('28px');
    }
    expect(panel.querySelector('[data-panel-layout]').textContent).toMatch(
      /\[data-property-row\] button, .*\[data-token-for\] \{ min-width: 24px .*min-height: 24px/);
  });

  it('fills the content width and fades only while there is more to scroll', async () => {
    const t = await boot();
    const { doc, panel, menu } = rig(t);
    const anchor = doc.createElement('button');
    stubRect(anchor, { left: 330, top: 185, width: 24, height: 24 });
    Object.defineProperties(menu, { clientHeight: { value: 150 }, scrollHeight: { value: 300 } });
    expect(t.se._placeMenu(anchor, menu, panel).mode).toBe('below');
    expect(menu.style.width).toBe('320px');
    expect(menu.style.left).toBe('100px');
    expect(menu.style.overscrollBehavior).toBe('contain');
    expect(menu.hasAttribute('data-scroll-fade')).toBe(true);
    menu.scrollTop = 150;
    menu.dispatchEvent(new t.win.Event('scroll'));
    expect(menu.hasAttribute('data-scroll-fade')).toBe(false);
  });

  it('keeps only Back in a sheet and restores Close on normal placement', async () => {
    const t = await boot();
    const { doc, panel, menu } = rig(t);
    menu.innerHTML = '<button data-popover-close>Close</button>';
    menu.style.maxHeight = '180px';
    const close = menu.firstChild;
    const anchor = doc.createElement('button');
    t.se._placeMenu(anchor, menu, panel);
    expect(menu.style.maxHeight).toBe('400px');
    expect(menu.querySelector('[data-menu-back]')).toBeTruthy();
    expect(close.hidden).toBe(true);
    stubRect(anchor, { left: 330, top: 185, width: 24, height: 24 });
    t.se._placeMenu(anchor, menu, panel);
    expect(menu.style.maxHeight).toBe('180px');
    expect(menu.querySelector('[data-menu-back]')).toBeNull();
    expect(close.hidden).toBe(false);
    expect(menu.hasAttribute('data-scroll-fade')).toBe(false);
  });

  it('a title-bar anchor opens its menu at the top of the content box, not over the title bar', async () => {
    const t = await boot();
    const { doc, panel, menu } = rig(t);
    const anchor = doc.createElement('button');
    panel.appendChild(anchor);
    stubRect(anchor, { left: 300, top: 110, width: 24, height: 24 });
    const res = t.se._placeMenu(anchor, menu, panel);
    expect(res.mode).toBe('below');
    expect(res.top).toBeGreaterThanOrEqual(180);
    expect(res.top + 150).toBeLessThanOrEqual(580);
  });

  it('an anchor with no box (a hidden row) gets a sheet over the content, never the viewport corner', async () => {
    const t = await boot();
    const { doc, panel, content, menu } = rig(t);
    const anchor = doc.createElement('button');
    content.appendChild(anchor);
    stubRect(anchor, { left: 0, top: 0, width: 0, height: 0 });
    const res = t.se._placeMenu(anchor, menu, panel);
    expect(res.mode).toBe('sheet');
    expect(res.top).toBe(180);
    expect(res.left).toBe(100);
  });

  it('an anchor scrolled below the content box opens above its bottom edge', async () => {
    const t = await boot();
    const { doc, panel, content, menu } = rig(t);
    const anchor = doc.createElement('button');
    content.appendChild(anchor);
    stubRect(anchor, { left: 120, top: 700, width: 40, height: 24 });
    const res = t.se._placeMenu(anchor, menu, panel);
    expect(res.mode).toBe('above');
    expect(res.top).toBeGreaterThanOrEqual(180);
    expect(res.top + 150).toBeLessThanOrEqual(580);
  });

});

describe('Inspect panel layout: numeric slider density, widths, and colour row', () => {
  it('hides numeric range sliders unless hovered/focused or commonly scrubbed (opacity, font-weight, line-height)', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    const target = t.el('a');
    target.style.opacity = '0.8';
    target.style.fontWeight = '600';
    target.style.lineHeight = '1.5';
    target.style.paddingTop = '12px';

    t.se.open(target);
    await tick(10);

    const panel = t.panel();
    const widthRow = panel.querySelector('[data-property-row="width"]');
    expect(widthRow).not.toBeNull();
    const widthSlider = widthRow.querySelector('input[type="range"]');
    expect(widthSlider).not.toBeNull();
    expect(widthSlider.style.visibility).toBe('hidden');
    // Hidden sliders keep their space (no display: none), so nothing moves on hover.
    expect(widthSlider.style.display).not.toBe('none');

    const padRow = panel.querySelector('[data-property-row="padding-top"]');
    expect(padRow).not.toBeNull();
    const padSlider = padRow.querySelector('input[type="range"]');
    expect(padSlider).not.toBeNull();
    expect(padSlider.style.visibility).toBe('hidden');

    // Commonly scrubbed properties always show their range slider.
    for (const prop of ['opacity', 'font-weight', 'line-height']) {
      const row = panel.querySelector(`[data-property-row="${prop}"]`);
      expect(row, `missing row for ${prop}`).not.toBeNull();
      const sl = row.querySelector('input[type="range"]');
      expect(sl, `missing slider for ${prop}`).not.toBeNull();
      expect(sl.style.visibility, `slider for ${prop} must be visible`).not.toBe('hidden');
      expect(sl.getAttribute('data-slider-always')).toBe('1');
    }

    // Hovering width row reveals the slider; leaving hides it again.
    widthRow.dispatchEvent(new t.win.MouseEvent('mouseenter', { bubbles: false }));
    expect(widthSlider.style.visibility).not.toBe('hidden');
    widthRow.dispatchEvent(new t.win.MouseEvent('mouseleave', { bubbles: false }));
    expect(widthSlider.style.visibility).toBe('hidden');

    // Focusing an input in the width row reveals the slider; focusout hides it again.
    const widthNum = widthRow.querySelector('input[type="number"]');
    expect(widthNum).not.toBeNull();
    widthNum.dispatchEvent(new t.win.FocusEvent('focusin', { bubbles: true }));
    expect(widthSlider.style.visibility).not.toBe('hidden');
    widthNum.dispatchEvent(new t.win.FocusEvent('focusout', { bubbles: true, relatedTarget: null }));
    expect(widthSlider.style.visibility).toBe('hidden');

    // Stylesheet also declares CSS :hover and :focus-within reveal rules for real browsers.
    const layoutCss = panel.querySelector('style[data-panel-layout]').textContent;
    expect(layoutCss).toContain(':hover');
    expect(layoutCss).toContain(':focus-within');
  });

  it('prevents horizontal overflow in numeric controls across 320px, 360px, and 400px panel widths', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    t.se.open(t.el('a'));
    await tick(10);

    const panel = t.panel();
    expect(panel.style.boxSizing).toBe('border-box');

    const startLeft = parseFloat(panel.style.left);
    const widths = [320, 360, 400];
    for (const w of widths) {
      const curLeft = parseFloat(panel.style.left);
      const curW = parseFloat(panel.style.width);
      // Right edge is fixed on right-half panels: move left grip by (curW - w)
      dragGrip(t, curLeft, curLeft + (curW - w));
      expect(panel.style.width).toBe(`${w}px`);

      const content = panel.querySelector('#__devtool-style-content');
      expect(content.style.overflowX).toBe('hidden');

      const widthRow = panel.querySelector('[data-property-row="width"]');
      expect(widthRow.style.minWidth).toBe('0px');
      const numCtl = widthRow.querySelector('[data-property-control="width"] > div');
      expect(numCtl.style.minWidth).toBe('0px');
      expect(numCtl.style.maxWidth).toBe('100%');
      expect(numCtl.style.boxSizing).toBe('border-box');

      const slider = numCtl.querySelector('input[type="range"]');
      // Slider must shrink to 0 min-width so revealing it never forces overflow at 320/360/400px
      expect(parseFloat(slider.style.minWidth)).toBe(0);
    }
    // Sanity: panel stayed within viewport after resizing through widths
    expect(parseFloat(panel.style.left)).toBeLessThanOrEqual(startLeft + 40);
  });

  it('keeps the colour row on one line at 360px width at zoom 1.5 with exactly one swatch', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    Object.defineProperty(t.win, 'devicePixelRatio', { value: 1.5, configurable: true });
    const target = t.el('a');
    target.style.color = 'rgb(34, 68, 102)';
    target.style.backgroundColor = 'rgba(34, 68, 102, 0.5)';

    t.se.open(target);
    await tick(10);

    const panel = t.panel();
    expect(panel.style.width).toBe('360px');
    panel.style.zoom = '1.5';

    // Solid color row: single swatch (no duplicate preview div) and nowrap single-line flex row.
    const colorRow = panel.querySelector('[data-property-row="color"]');
    expect(colorRow).not.toBeNull();
    const colorCtl = colorRow.querySelector('[data-property-control="color"] > div');
    expect(colorCtl).not.toBeNull();
    expect(colorCtl.style.flexWrap).toBe('nowrap');
    expect(colorCtl.style.minWidth).toBe('0px');

    const colorInputs = colorCtl.querySelectorAll('input[type="color"]');
    expect(colorInputs).toHaveLength(1);
    expect(colorInputs[0].getAttribute('data-color-swatch')).toBe('1');
    // No duplicate div swatch inside the colour control
    const swatchDivs = [...colorCtl.querySelectorAll('div')].filter((d) => d.style.background || d.style.backgroundColor);
    expect(swatchDivs).toHaveLength(0);

    const hexInput = colorCtl.querySelector('input[type="text"]');
    expect(hexInput).not.toBeNull();
    expect(hexInput.style.minWidth).toBe('0px');
    expect(hexInput.style.boxSizing).toBe('border-box');

    // Alpha color row (rgba): also exactly one swatch and nowrap main swatch+hex row.
    const bgCtl = t.se.renderControl('background-color', 'rgba(34, 68, 102, 0.5)', () => {});
    expect(bgCtl.querySelectorAll('input[type="color"]')).toHaveLength(1);
    const bgSwatchDivs = [...bgCtl.querySelectorAll('div')].filter((d) => d.style.background || d.style.backgroundColor);
    expect(bgSwatchDivs).toHaveLength(0);
    const mainRow = bgCtl.querySelector('[data-color-main-row]');
    expect(mainRow).not.toBeNull();
    expect(mainRow.style.flexWrap).toBe('nowrap');
  });
});

it.each(['padding', 'margin'])('keeps the unit menu on individual sides of multi-value %s', async prop => {
  const t = await boot();
  t.el('a').style[prop] = '16px 32px 48px 64px';
  t.se.open(t.el('a'));
  const row = t.panel().querySelector(`[data-property-control="${prop}"]`);
  expect(row.querySelector('[data-unit-button]')).toBeNull();
  expect(t.panel().querySelector(`[data-property-control="${prop}-top"] [data-unit-button]`)).toBeTruthy();
});

it('explains an important declaration from a keyboard-focusable warning', async () => {
  const t = await boot();
  t.win.document.querySelector('style').textContent += '.card { opacity: .6 !important }';
  t.se.open(t.el('a'));
  const warn = t.panel().querySelector('[data-property-row="opacity"] button[aria-label*="!important"]');
  expect(warn.tabIndex).toBe(0);
  expect(warn.title).toBe(warn.getAttribute('aria-label'));
  warn.click();
  expect(t.root.querySelector('#__devtool-toast-container').textContent).toContain(warn.title);
});

describe('Inspect disclosure', () => {
  it('lists only active changes, retains the live controls and resets them', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const panel = t.panel();
    const strip = panel.querySelector('[data-changed-strip]');
    expect(strip.style.display).toBe('none');
    expect(panel.querySelector('[data-panel-layout]').textContent).toContain('accent-color:#6366f1');
    expect(panel.querySelector('[data-panel-layout]').textContent).toContain('[data-numeric-slider] { order:1');
    expect([...panel.querySelectorAll('[data-section]')].filter(s => s.contentEl.style.display !== 'none')
      .map(s => s.dataset.section)).toEqual(['Layout', 'Spacing']);
    t.se.editProperty('opacity', '0.45');
    expect(strip.style.display).toBe('block');
    expect(panel.querySelector('[data-section="Effects"]').contentEl.style.display).toBe('block');
    expect(strip.firstChild.getAttribute('aria-expanded')).toBe('true');
    expect([...strip.querySelectorAll('[data-property-row]')].map(r => r.dataset.propertyRow)).toEqual(['opacity']);
    expect(strip.querySelector('input[type=number]').value).toBe('0.45');
    strip.querySelector('[title="Reset to original"]').click();
    expect(strip.style.display).toBe('none');
    expect(t.el('a').style.opacity).toBe('');
  });

  // The page a real browser gives a typist: focus stays in one field, and each
  // key replaces its value.
  async function typeInto(t, field, text) {
    field.focus();
    for (let i = 1; i <= text.length; i++) {
      expect(t.root.activeElement).toBe(field);
      expect(field.isConnected).toBe(true);
      field.value = text.slice(0, i);
      field.dispatchEvent(new t.win.Event('input', { bubbles: true }));
      await tick(30);
    }
  }
  const weight = (t) => t.panel().querySelector('[data-property-control="font-weight"] input[type=number]');

  it('takes every digit of a typed number, then lists the row in CHANGED', async () => {
    const t = await boot();
    t.el('a').style.fontWeight = '800';
    t.se.open(t.el('a'));
    const strip = t.panel().querySelector('[data-changed-strip]');
    const field = weight(t);
    await typeInto(t, field, '400');
    expect(t.el('a').style.fontWeight).toBe('400');
    expect(strip.style.display).toBe('block');
    expect(strip.contains(field)).toBe(false);
    field.blur();
    await tick(10);
    expect(strip.firstChild.getAttribute('aria-expanded')).toBe('true');
    expect(strip.contains(field)).toBe(true);
    // The row's second edit starts inside CHANGED.
    await typeInto(t, field, '650');
    expect(t.el('a').style.fontWeight).toBe('650');
  });

  it('takes every digit for a selection of several elements', async () => {
    const t = await boot();
    for (const id of ['a', 'b']) t.el(id).style.fontWeight = '800';
    t.se.open(t.el('a'));
    t.se.setSelection([t.el('a'), t.el('b')]);
    await typeInto(t, weight(t), '400');
    expect(['a', 'b'].map((id) => t.el(id).style.fontWeight)).toEqual(['400', '400']);
  });

  it('moves the row only after the press that left its field has clicked', async () => {
    const t = await boot();
    t.el('a').style.fontWeight = '800';
    t.se.open(t.el('a'));
    const strip = t.panel().querySelector('[data-changed-strip]');
    const field = weight(t);
    await typeInto(t, field, '400');
    const pointer = (type) => t.panel().dispatchEvent(new t.win.MouseEvent(type, { bubbles: true, composed: true }));
    pointer('pointerdown');
    field.blur();
    await tick(10);
    expect(strip.contains(field)).toBe(false);
    pointer('pointerup');
    await tick(10);
    expect(strip.contains(field)).toBe(true);
  });

  it('folds defaults, respects authored initial values, and unlocks layout controls on edit', async () => {
    const t = await boot();
    t.el('b').style.opacity = '1';
    t.el('b').style.left = 'auto';
    t.se.open(t.el('b'));
    const panel = t.panel();
    const row = prop => panel.querySelector(`[data-property-row="${prop}"]`);
    const folded = prop => !!row(prop).closest('[data-defaults]');
    expect(folded('opacity')).toBe(false);
    expect(folded('left')).toBe(false);
    expect(folded('top')).toBe(true);
    expect(folded('gap')).toBe(true);
    const layout = panel.querySelector('[data-section="Layout"]');
    expect(layout.firstChild.textContent).toMatch(/\d+\/\d+/);
    const toggle = layout.querySelector('[data-show-defaults]');
    expect(toggle.textContent).toMatch(/^Show \d+ default properties$/);
    toggle.click();
    expect(row('top').closest('[data-defaults]').style.display).toBe('block');
    toggle.click();
    t.se.editProperty('position', 'relative');
    expect(folded('top')).toBe(false);
    t.se.editProperty('display', 'flex');
    expect(folded('gap')).toBe(false);
    expect(folded('flex-direction')).toBe(false);
    expect(folded('grid-template-columns')).toBe(true);
    t.se.editProperty('display', 'grid');
    expect(folded('grid-template-columns')).toBe(false);
    expect(row('grid-template-areas').querySelector('[data-redesign-property=grid-template-areas]')).not.toBeNull();
    expect(folded('flex-direction')).toBe(true);
  });

  it.each([['padding','padding-top'], ['margin','margin-right'], ['border-radius','border-bottom-left-radius']])(
    'shows either the %s shorthand or its sides', async (prop, side) => {
      const t = await boot();
      t.el('a').style[prop] = '12px';
      t.se.open(t.el('a'));
      const display = name => t.panel().querySelector(`[data-property-row="${name}"]`).parentNode.style.display;
      const toggle = t.panel().querySelector(`[data-sides="${prop}"]`);
      expect([display(prop), display(side)]).toEqual(['block', 'none']);
      toggle.click();
      expect([display(prop), display(side)]).toEqual(['none', 'block']);
      toggle.click();
      expect([display(prop), display(side)]).toEqual(['block', 'none']);
    });

  it('shortens gradient labels below 400px and restores the stop unit on resize', async () => {
    const t = await boot({ innerWidth: 1280, innerHeight: 800 });
    const el = t.el('a');
    el.getClientRects = () => [el.getBoundingClientRect()];
    el.style.backgroundImage = 'linear-gradient(135deg, red, blue, green)';
    t.se.open(el);
    await tick(10);
    const panel = t.panel();
    const summary = panel.querySelector('[data-compound-summary="background-image"]');
    summary.click();
    const tab = panel.querySelector('[data-gradient-tab]');
    expect(tab.style.whiteSpace).toBe('nowrap');
    expect(tab.style.textOverflow).not.toBe('ellipsis');
    for (const button of [summary, tab]) {
      expect(button.getAttribute('aria-label')).toBe('linear 135° · 3 stops');
    }
    for (const width of [320, 400, 560, 399]) {
      const left = parseFloat(panel.style.left);
      dragGrip(t, left, left + parseFloat(panel.style.width) - width);
      expect(panel.style.width).toBe(width + 'px');
      const expected = width < 400 ? 'linear 135° · 3' : 'linear 135° · 3 stops';
      expect(summary.lastElementChild.textContent).toBe(expected);
      expect(tab.textContent).toBe('linear 135° · 3 stops');
    }
  });

  it('summarises compound values and retains the raw CSS as the title', async () => {
    const t = await boot();
    const el = t.el('a');
    el.getClientRects = () => [el.getBoundingClientRect()];
    el.style.filter = 'blur(2px) saturate(120%)';
    el.style.boxShadow = '0 0 4px rgba(0,0,0,.2), 1px 2px 3px black';
    el.style.backgroundImage = 'linear-gradient(45deg, red, blue, green)';
    t.se.open(el);
    expect(t.panel().querySelector('[data-redesign-property=filter]').parentElement.querySelector('textarea').value).toBe('blur(2px) saturate(120%)');
    for (const [prop, summary] of [['box-shadow', '2 shadows'],
      ['background-image', 'linear 45° · 3']]) {
      const button = t.panel().querySelector(`[data-compound-summary="${prop}"]`);
      expect(button, prop).not.toBeNull();
      expect(button.closest('[data-property-control]').querySelectorAll('button,input')).toHaveLength(1);
      expect(button.textContent).toContain(summary);
      expect(button.title).toBe(el.style.getPropertyValue(prop));
      expect(button.style.height).toBe(prop === 'background-image' ? 'auto' : '28px');
    }
  });

  it('right-aligns the compact unit list to its trigger', async () => {
    const stubRect = (el, r) => { el.getBoundingClientRect = () => new t.win.DOMRect(r.left, r.top, r.width, r.height); };
    const t = await boot();
    t.se.open(t.el('a'));
    const panel = t.panel();
    const button = panel.querySelector('[data-property-row="width"] [data-unit-button]');
    stubRect(panel.querySelector('#__devtool-style-content'), { left: 40, top: 80, width: 360, height: 500 });
    stubRect(button, { left: 270, top: 120, width: 40, height: 28 });
    button.click();
    const menu = panel.querySelector('[data-unit-menu]');
    expect(menu.style.width).toBe('72px');
    expect(menu.style.left).toBe('238px');
  });

  it('uses proportional labels and comfortable inputs in the palette', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    const pal = t.root.querySelector('[data-palette-bank]');
    const label = pal.querySelector('[data-palette-ctl="padding"] span');
    expect(label.style.fontSize).toBe('11px');
    expect(label.style.fontFamily).toContain('system-ui');
    expect(pal.style.paddingLeft).toBe('20px');
    expect(pal.querySelector('.__devtool-palette-handle').style.width).toBe('16px');
    expect(pal.querySelector('[data-palette-ctl=delete]').style.paddingLeft).toBe('10px');
    expect(pal.querySelector('input').style.height).toBe('28px');
  });
});

it('reserves corner space for all three box model labels', async () => {
  const t = await boot();
  t.se.open(t.el('a'));
  for (const name of ['margin', 'border', 'padding']) {
    const label = t.panel().querySelector('[data-box-label="' + name + '"]');
    const top = label.parentNode.querySelector('[data-box-top]');
    expect(label.style.fontSize).toBe('11px');
    expect(label.parentNode.style.alignItems).toBe('stretch');
    expect(top.style.left).toBe('50%');
    expect(top.style.maxWidth).toContain('112px');
  }
});

it('groups palette controls, keeps trash with opacity and previews gradients', async () => {
  const t = await boot();
  const el = t.el('a');
  el.style.backgroundImage = 'linear-gradient(red, blue)';
  t.se.open(el);
  const pal = t.root.querySelector('[data-palette-bank]');
  const groups = [...pal.querySelectorAll('[data-palette-group]')];
  expect(groups.map(g => g.dataset.paletteGroup)).toEqual(['Box', 'Layout', 'Opacity']);
  expect(groups[1].style.borderTopWidth).toBe('1px');
  const trash = groups[2].lastChild.querySelector('button');
  expect(trash.querySelector('svg')).toBeTruthy();
  expect([trash.style.width, trash.style.height]).toEqual(['24px', '24px']);
  const fill = groups[0].querySelector('[data-palette-ctl=background-color] input');
  expect(fill.parentNode.style.backgroundImage).toContain('linear-gradient');
  expect(fill.disabled).toBe(true);
  el.style.backgroundImage = 'none';
  t.se.editProperty('background-color','red');
  expect(fill.value).toBe('#ff0000');
  t.se.editProperty('background-color','transparent');
  expect(fill.parentNode.style.backgroundImage).toContain('repeating-conic-gradient');
  const slider = groups[2].querySelector('input[type=range]');
  slider.value = '0.45';
  slider.dispatchEvent(new t.win.Event('input'));
  expect(el.style.opacity).toBe('0.45');
  expect(groups[2].querySelector('input[type=number]').value).toBe('0.45');
});

it('protects the left third of wide selections and reserves launcher clearance on the left', async () => {
  const t = await boot({innerWidth:1200, innerHeight:800});
  const bug = t.root.appendChild(t.win.document.createElement('div'));
  bug.innerHTML = '<span id="__devtool-activity-ring"></span>';
  bug.getBoundingClientRect = () => ({left:20,right:60,top:740,bottom:780,width:40,height:40});
  const a = t.el('a');
  a.getBoundingClientRect = () => ({left:10,right:1190,width:1180,top:280,bottom:640,height:360});
  t.win.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x:20,y:200,w:360}));
  t.se.open(a);
  expect(parseFloat(t.panel().style.left)).toBeGreaterThan(700);
  t.se.close();
  a.getBoundingClientRect = () => ({left:900,right:1190,width:290,top:280,bottom:640,height:360});
  t.se.open(a);
  const {top, maxHeight, left} = t.panel().style;
  expect(left).toBe('20px');
  expect(parseFloat(top) + parseFloat(maxHeight)).toBe(732);
});

it('leaves keyword fields empty until edited, with no implicit zero on focus or blur', async () => {
  const t = await boot();
  const a = t.el('a');
  a.style.lineHeight = 'normal';
  a.style.maxHeight = 'none';
  a.style.marginLeft = 'auto';
  t.se.open(a);
  for (const [prop, value] of [['line-height','normal'], ['margin-left','auto'], ['max-height','none']]) {
    const row = t.panel().querySelector('[data-property-row="' + prop + '"]');
    const field = row.querySelector('input[type=number]');
    expect(field.placeholder).toBe(value);
    expect(field.value).toBe('');
    expect(row.querySelector('input[type=range]').disabled).toBe(true);
    field.focus();
    field.blur();
  }
  await tick(25);
  expect(t.se.getChanges()).toHaveLength(0);
  const row = t.panel().querySelector('[data-property-row="line-height"]');
  const field = row.querySelector('input[type=number]');
  field.value = '1.4';
  field.dispatchEvent(new t.win.Event('input'));
  await tick(25);
  expect(a.style.lineHeight).toBe('1.4');
  expect(row.querySelector('input[type=range]').disabled).toBe(false);
});


it('restores the right inset after a temporary clamp and follows the unit trigger', async () => {
  const t = await boot({innerWidth: 1440, innerHeight: 900,
    storage: { __devtool_style_editor_pos: JSON.stringify({ x: 1040, y: 30, w: 360 }) }});
  t.se.open(t.el('a'));
  const p = t.panel();
  const left = () => parseFloat(p.style.left);
  const btn = p.querySelector('[data-property-row="width"] [data-unit-button]');
  p.querySelector('#__devtool-style-content').getBoundingClientRect = () => new t.win.DOMRect(left(), 100, 360, 500);
  btn.getBoundingClientRect = () => new t.win.DOMRect(left()+240, 120, 40, 28);
  btn.click();
  const menu = p.querySelector('[data-unit-menu]');
  expect(menu.style.left).toBe('1248px');
  for (const [width, x] of [[320,0],[1200,800],[1440,1040]]) {
    t.win.innerWidth = width;
    t.win.dispatchEvent(new t.win.Event('resize'));
    expect(left()).toBe(x);
    expect(menu.style.left).toBe((x+208)+'px');
  }
  // A responsive change moves the card under the preferred position.
  t.el('a').getBoundingClientRect = () => new t.win.DOMRect(1060, 100, 200, 500);
  t.win.dispatchEvent(new t.win.Event('resize'));
  expect(left()).toBe(20);
  expect(menu.style.left).toBe('228px');
  p.style.left = '50px';
  await tick();
  expect(menu.style.left).toBe('258px');
  btn.remove();
  p.style.left = '80px';
  await tick();
  expect(menu.isConnected).toBe(false);
});

it('keeps a clear left anchor even beside a selection handle', async () => {
  const t = await boot({innerWidth: 1200, storage: { __devtool_style_editor_pos: JSON.stringify({x: 20, y: 10, w: 360}) }});
  t.el('b').getBoundingClientRect = () => new t.win.DOMRect(600, 100, 100, 200);
  t.se.open(t.el('b'));
  t.el('b').getBoundingClientRect = () => new t.win.DOMRect(381, 100, 100, 200);
  t.win.innerWidth = 1400;
  t.win.dispatchEvent(new t.win.Event('resize'));
  expect(t.panel().style.left).toBe('20px');
});

it('hides the host palette controls while editing generated content', async () => {
  const t = await boot();
  const read = t.win.getComputedStyle;
  t.win.getComputedStyle = el => read(el);
  t.se.open(t.el('a'));
  const bank = t.root.querySelector('[data-palette-bank]');
  const groups = [...bank.querySelectorAll('[data-palette-group]')];
  expect(groups.length).toBeGreaterThan(0);
  for (const pseudo of ['::before','::after']) {
    t.se.setScope(pseudo);
    expect(bank.parentNode.style.display).toBe('none');
    expect(t.panel().querySelector('#__devtool-style-content').firstChild.placeholder).toBe('Find a property');
    expect(bank.querySelector('[data-palette-scope]').textContent).toBe('Edit '+pseudo+' in the panel');
    expect(groups.every(g => g.inert && g.style.display === 'none')).toBe(true);
  }
  t.se.setScope('base');
  expect(groups.every(g => !g.inert && g.style.display === 'flex')).toBe(true);
});

it('starts sections with zero authored properties closed', async () => {
  const t = await boot();
  const el = t.win.document.body.appendChild(t.win.document.createElement('p'));
  el.textContent = 'Text';
  t.se.open(el);
  const empty = [...t.panel().querySelectorAll('[data-section]')].filter(s => /0\//.test(s.firstChild.textContent));
  expect(empty.length).toBeGreaterThan(0);
  expect(empty.every(s => s.contentEl.style.display === 'none')).toBe(true);
});
