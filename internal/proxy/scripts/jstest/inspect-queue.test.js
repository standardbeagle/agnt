// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// Inspect's one queue: style edits, state and width edits, token edits,
// resizes and moves all wait for Attach, undo and redo through one history,
// and never leave the page, the queue and what the AI was told disagreeing.
// The state-consistency sweep walks every edit kind through every step and
// checks those three agree after each one.

import { clockFor } from './keyframes-fixture.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { loadModules, shipped, moduleOrder, withLazyEditor, focusInspectRows } from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => {
  if (!rt) return;
  // jsdom.close() removes the document without dispatching pagehide.
  // Let any attached copy release its observer while the page still exists.
  rt.window.dispatchEvent(new rt.window.Event('pagehide'));
  rt.close();
  rt = null;
});

const PAGE = `<!doctype html><html><head><style>.card { filter: blur(2px); transform: rotate(2deg); transition: opacity 1s; margin-left: 0px; padding: 4px; box-sizing: border-box; font-family: Arial, sans-serif; color: rgb(0, 0, 0); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1); text-shadow: 0 1px 2px rgba(0, 0, 0, 0.1); background-image: linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)); } .tile { width: 100px; } .tile:hover { width: 120px; } .grid-box { display: grid; grid-template-columns: 100px 100px; grid-template-rows: 80px; grid-template-areas: ". ."; column-gap: 16px; }.card:hover { margin-left: 3px; } @media (min-width: 9999px) { .card { margin-left: 5px; } }</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px">A</div>
  <div class="card" id="b" style="width: 120px; height: 40px">B</div>
  <div class="card" id="c" style="width: 120px; height: 40px">C</div>
  <div class="tile" id="t1">T1</div>
  <div class="tile" id="t2">T2</div>
  <div class="grid-box" id="g" style="width: 200px; height: 80px">G</div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform']);

// The fixture schedules animation frames and outside-click registration on the next task.
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const scripts = new Map();
async function boot({ withIndicator, kind, resetRow } = {}) {
  const names = withLazyEditor(moduleOrder()).filter(n => {
    if (withIndicator) return n !== 'bootstrap';
    if (kind && (n === 'palette' || n === 'transform')) return n === kind.tool;
    return MODULES.has(n);
  });
  rt = loadModules(names, {
    scripts,
    html: PAGE,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  // Palette, handle and API edits only visit the property row for a row reset.
  if (kind) {
    const { control = kind.tool || kind.isRuleEdit ? null : kind.prop } = kind;
    await focusInspectRows(win, resetRow ? [control, kind.prop] : [control]);
  } else {
    await focusInspectRows(win, ['width', 'padding', 'color', 'opacity']);
  }
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  // Keep getComputedStyle in sync with live CSSRule.style mutations in jsdom
  // so in-place rule edits and their toggle check run genuinely.
  const origGCS = win.getComputedStyle.bind(win);
  win.getComputedStyle = (el, pseudo) => {
    if (pseudo && el.matches('.card')) {
      const rule = [...win.document.styleSheets[0].cssRules].find(r => r.selectorText === '.card' + pseudo);
      if (rule) return rule.style;
    }
    const base = origGCS(el, pseudo);
    if (pseudo || !el || el.nodeType !== 1) return base;
    return new Proxy(base, {
      get(target, prop) {
        if (prop === 'getPropertyValue') {
          return (p) => {
            // jsdom has no transform resolver. Supply the computed matrix
            // for the exact equivalent translation in the decomposition case.
            if (p === 'transform' && el.dataset.matrix && el.style.transform === 'translate(2px, 3px)') return el.dataset.matrix;
            if (p === 'padding' && !el.style.getPropertyValue('padding') && el.classList && el.classList.contains('card')) {
              const preview = win.document.getElementById('__devtool_scoped_targets')?.sheet;
              const added = [...(preview?.cssRules || [])].find(r => el.matches(r.selectorText) && r.style.padding);
              if (added) return added.style.padding;
              const sheet = win.document.styleSheets && win.document.styleSheets[0];
              if (sheet && sheet.cssRules) {
                for (let i = 0; i < sheet.cssRules.length; i++) {
                  if (sheet.cssRules[i].selectorText === '.card') {
                    return sheet.cssRules[i].style.getPropertyValue('padding') || '0px';
                  }
                }
              }
            }
            return target.getPropertyValue(p);
          };
        }
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  };
  for (const s of rt.sockets) s.open();
  const rects = {
    a: { left: 20, top: 20, width: 200, height: 80 },
    b: { left: 300, top: 200, width: 120, height: 40 },
    c: { left: 440, top: 200, width: 120, height: 40 },
    t1: { left: 20, top: 300, width: 100, height: 40 },
    t2: { left: 200, top: 300, width: 100, height: 40 },
    g: { left: 20, top: 400, width: 200, height: 80 },
  };
  for (const id of Object.keys(rects)) {
    const r = rects[id];
    const box = { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top };
    win.document.getElementById(id).getBoundingClientRect = () => box;
    win.document.getElementById(id).getClientRects = () => [box];
  }
  const root = win.__devtoolGetMountRoot();
  const attached = [];
  const format = withIndicator && win.__devtool_indicator.formatStyleEdit;
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };
  return {
    win,
    root,
    attached, format,
    se: win.__devtool_style_editor,
    transform: win.__devtool_transform,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    handle: (key) => root.querySelector(`[data-transform-handle="${key}"]`),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

const sentEdits = () => rt.sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'design_edit');
const overrides = (t) => (t.win.document.getElementById('__devtool_overrides') || {}).textContent || '';
const scoped = (t) => (t.win.document.getElementById('__devtool_scoped_edits') || {}).textContent || '';
const toasts = (t) => [...t.root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n');
const key = (t, k, mods = {}) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown',
  { key: k, bubbles: true, cancelable: true, ...mods }));
const undo = (t) => key(t, 'z', { ctrlKey: true });
const redo = (t) => key(t, 'z', { ctrlKey: true, shiftKey: true });
const attach = (t) => {
  press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
  press(t.win, t.panel().querySelector('[data-review-send]'));
};
const resetAll = (t) => press(t.win, [...t.panel().querySelectorAll('button')].find((b) => b.textContent === 'Reset All'));

function mouse(t, type, x, y) {
  return new t.win.MouseEvent(type, { bubbles: true, composed: true, clientX: x, clientY: y });
}
function dragHandle(t, handleKey, from, to) {
  t.handle(handleKey).dispatchEvent(mouse(t, 'pointerdown', from[0], from[1]));
  t.win.document.dispatchEvent(mouse(t, 'pointermove', to[0], to[1]));
  t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: to[0], clientY: to[1] }));
}
function palEdit(t, id, value) {
  const input = t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);
  input.value = value;
  input.dispatchEvent(new t.win.Event('input', { bubbles: true }));
}
async function reselectTo(t, id) {
  const reselect = [...t.panel().querySelectorAll('button')].find((b) => b.title === 'Re-select element');
  press(t.win, reselect);
  await tick();
  t.win.document.elementFromPoint = () => t.el(id);
  const overlay = t.root.querySelector('#__devtool-style-overlay');
  overlay.dispatchEvent(new t.win.MouseEvent('mousemove', { bubbles: true, composed: true, clientX: 310, clientY: 210 }));
  await tick();
  press(t.win, overlay);
  await tick();
}

// Every edit kind: how to make it, the property and scope it lands in, the
// value, and how to read whether the page shows it.
const KINDS = [
  {
    name: 'text', prop: 'text', scope: 'inline', value: 'New copy', noRow: 'in-place editor',
    async setup(t) {
      t.win.eval(shipped('style-editor-ext-text.js'));
      t.el('a').dispatchEvent(new t.win.MouseEvent('dblclick', { bubbles: true }));
      await tick();
    },
    make(t) {
      const box = t.root.querySelector('[data-text-editor]');
      box.textContent = 'New copy';
      box.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    },
    shows: t => t.el('a').textContent === 'New copy',
  },
  ...[false, true].map(shared => ({
    name: 'keyframes ' + (shared ? 'fork' : 'in place'), keyframes: true, control: 'animation-name', value: '0%: opacity 1 → 0.6',
    beforeOpen(t) {
      const style = t.win.document.createElement('style');
      style.textContent = '@keyframes pulse { from { opacity: 1 } to { opacity: 0 } } ' +
        (shared ? '.card' : '#a') + ' { animation-name:pulse }';
      t.win.document.head.appendChild(style);
      t.keyRule = style.sheet.cssRules[0];
      clockFor(t.win, t.el('a'));
    },
    async setup(t) {
      t.win.eval(shipped('style-editor-ext-effects.js'));
      t.win.eval(shipped('style-editor-ext-keyframes.js'));
      t.panel().querySelector('[data-keyframes-button]').click();
      await tick();
    },
    make(t) {
      const field = t.panel().querySelector('[data-keyframes-editor] [aria-label="opacity"]');
      field.value = '0.6';
      field.dispatchEvent(new t.win.Event('change'));
    },
    reset: t => t.panel().querySelector('[data-keyframes-reset]'),
    shows(t) {
      expect(t.keyRule.cssRules[0].style.opacity).toBe('1');
      return scoped(t).includes('opacity: 0.6;');
    },
  })),
  ...[false, true].map(copy => ({
    reset: t => t.panel().querySelector('[data-changed-strip] [data-undo-move]'),
    name: copy ? 'layout move with a copy' : 'layout move with CSS order',
    setup: async (t) => {
      t.win.eval(shipped('style-editor-ext-layout.js'));
      if (copy) {
        const proto = t.win.Element.prototype, original = proto.getBoundingClientRect;
        proto.getBoundingClientRect = function() {
          return this.hasAttribute("data-devtool-move-copy") ? new t.win.DOMRect(420,200,20,40) : original.call(this);
        };
        proto.getClientRects = function() { return [this.getBoundingClientRect()]; };
      }
      if (!copy) {
        t.win.document.body.style.display = 'flex';
        // jsdom computes order but has no flex layout.
        for (const [i, id] of ['a', 'b', 'c'].entries()) {
          const node = t.el(id);
          node.getBoundingClientRect = () => new t.win.DOMRect(200 * Number(t.win.getComputedStyle(node).order || i), 20, 180, 80);
        }
      }
      t.layout = await t.se._loadExtension('layout');
    },
    make: (t) => t.layout.move(t.el('a'), t.win.document.body, t.el('c')),
    prop: 'dom-position', scope: 'inline', value: 'inside html > body after #b before #c',
    shows: (t) => copy
      ? t.win.getComputedStyle(t.el('a')).display === 'none' &&
        t.el('b').nextElementSibling.matches('[data-devtool-move-copy][data-devtool-id="a"]')
      : t.win.getComputedStyle(t.el('a')).order === '1',
  })),
  {
    name: 'typed property (base)',
    control: null,
    setup: () => {},
    make: (t) => t.se.editProperty('padding', '20px'),
    prop: 'padding', scope: 'inline', value: '20px',
    shows: (t) => t.el('a').style.getPropertyValue('padding') === '20px',
  },
  ...['::before', '::after', ':focus-within', ':checked', ':disabled', ':hover:focus-visible', '@media (max-width: 767px) · :focus-within:hover::before'].map(scope => ({
    name: 'style in ' + scope,
    control: null,
    beforeOpen(t) {
      const el = t.el('a');
      if (scope.includes(':focus-visible')) el.tabIndex = 0;
      if (scope.includes(':focus-within')) el.innerHTML = '<button>Focus</button>';
      if (scope === ':checked' || scope === ':disabled') {
        el.outerHTML = '<input type="checkbox" id="a" class="card" style="width:200px">';
      }
      if (scope.startsWith('::')) {
        t.win.document.styleSheets[0].insertRule('.card' + scope + ' { content: "x"; }', 0);
      }
    },
    setup: t => t.se.setScope(scope),
    make: t => t.se.editProperty('padding', '30px'),
    prop: 'padding', scope, value: '30px',
    shows: t => scope.split(' · ').every(part => scoped(t).includes(part)) && scoped(t).includes('padding: 30px'),
  })),
  {
    name: 'add ::before',
    setup() {},
    make(t) {
      scopeChoices(t).querySelector('[value="::before"]').click();
    },
    prop: 'content', scope: '::before', value: '""',
    shows: t => scoped(t).includes('::before { content: ""'),
  },
  ...[false, true].map(stateFirst => ({
    name: stateFirst ? 'hover then breakpoint' : 'breakpoint then hover',
    control: null,
    setup(t) {
      t.win.innerWidth = 768;
      for (const value of stateFirst ? [':hover', 'max'] : ['max', ':hover']) {
        scopeChoices(t).querySelector('[value="' + value + '"]').click();
      }
    },
    make: t => t.se.editProperty('padding', '30px'),
    prop: 'padding', scope: '@media (max-width: 767px) · :hover', value: '30px',
    shows: t => /@media \(max-width: 767px\) \{ [^{}]*:hover[^{}]*\{ padding: 30px/.test(scoped(t)),
  })),
  {
    name: 'style in :hover',
    setup: (t) => t.se.setScope(':hover'),
    tool: 'palette',
    make: (t) => palEdit(t, 'padding', '30'),
    prop: 'padding', scope: ':hover', value: '30px',
    shows: (t) => /padding: 30px/.test(scoped(t)),
  },
  {
    name: 'style in a breakpoint',
    setup: (t) => { t.win.innerWidth = 768; t.se.setScope('max'); },
    tool: 'palette',
    make: (t) => palEdit(t, 'padding', '12'),
    prop: 'padding', scope: '@media (max-width: 767px)', value: '12px',
    shows: (t) => /@media \(max-width: 767px\)[\s\S]*padding: 12px/.test(scoped(t)),
  },
  {
    name: 'token',
    beforeOpen: t => t.win.document.styleSheets[0].insertRule(':root { --space-5: 20px; }', 0),
    setup: () => {},
    make(t) {
      const menu = t.panel().querySelector('[data-token-for="padding"]');
      menu.value = this.value;
      menu.dispatchEvent(new t.win.Event('change'));
    },
    prop: 'padding', scope: 'inline', value: 'var(--space-5)',
    shows: t => t.el('a').style.padding === 'var(--space-5)',
  },
  {
    name: 'remove', noRow: 'Removal is a palette action with no removal row',
    control: null,
    setup: () => {},
    make: t => t.se.queueRemove(t.el('a')),
    prop: 'display', scope: 'inline', value: 'none',
    shows: t => t.el('a').style.display === 'none',
  },
  {
    name: 'multi-resize', targets: ['a', 'b'],
    setup: async t => {
      t.el('b').style.width = '200px';
      t.el('b').getBoundingClientRect = t.el('a').getBoundingClientRect;
      t.se.setSelection([t.el('a'), t.el('b')]);
      await tick();
    },
    tool: 'transform',
    make: t => dragHandle(t, 'e', [220, 60], [260, 60]),
    prop: 'width', scope: 'inline', value: '240px',
    showsFor: (t, id) => overrides(t).includes(`[data-devtool-oid="${t.el(id).dataset.devtoolOid}"] { width: 240px`),
    shows(t) { return this.targets.every(id => this.showsFor(t, id)); },
  },
  ...['transition', 'animation'].map(kind => ({
    name: kind + ' longhand',
    beforeOpen(t) {
      t.el('a').style.setProperty(kind === 'transition' ? 'transition-property' : 'animation-name', kind === 'transition' ? 'opacity' : 'slide');
      t.el('a').style.setProperty(kind + '-duration', '2s');
    },
    setup: async t => {
      t.win.eval(shipped('style-editor-ext-effects.js'));
      press(t.win, t.panel().querySelector(`[data-property-control="${kind}"] [data-motion-button]`));
      await tick();
    },
    make(t) {
      const field = t.panel().querySelector('[data-effect-field="duration"]');
      field.value = this.value;
      field.dispatchEvent(new t.win.Event('change'));
    },
    control: kind, prop: kind + '-duration', scope: 'inline', value: '300ms',
    shows: t => t.el('a').style.getPropertyValue(kind + '-duration') === '300ms',
  })),
  ...['grid-column', 'grid-row', 'grid-area'].map(prop => ({
    name: prop + ' placement',
    beforeOpen(t) {
      const grid = t.el('g');
      grid.style.gridTemplateRows = '80px 80px';
      grid.style.gridTemplateAreas = '"Hero Hero" ". ."';
      grid.appendChild(t.el('a'));
    },
    setup: async t => {
      t.win.eval(shipped('style-editor-ext-grid-place.js'));
      press(t.win, t.panel().querySelector(`[data-grid-place-button="${prop}"]`));
      await tick();
    },
    make(t) {
      const field = t.panel().querySelector('[data-grid-place-editor] select');
      field.value = prop === 'grid-area' ? 'Hero' : 'Lines';
      field.dispatchEvent(new t.win.Event('change'));
    },
    prop, scope: 'inline', value: prop === 'grid-area' ? 'Hero' : '1 / 2',
    shows(t) { return t.el('a').style.getPropertyValue(prop) === this.value; },
  })),
  {
    name: 'child grid-area assignment', control: 'grid-template-areas', target: 'g', child: 'child',
    noRow: 'Assignments edit a child from the parent grid without a child reset row',
    setup: async t => {
      t.el('g').style.gridTemplateAreas = '"a ."';
      t.el('g').innerHTML = '<div id="child"></div>';
      t.win.eval(shipped('style-editor-ext-grid-areas.js'));
      press(t.win, t.panel().querySelector('[data-grid-areas-button]'));
      await tick();
    },
    make(t) {
      press(t.win, t.panel().querySelector('[data-area-tab="Children"]'));
      t.panel().querySelector('[data-area-child]').value = 'a';
      press(t.win, [...t.panel().querySelectorAll('button')].find(b => b.textContent === 'Assign children'));
    },
    prop: 'grid-area', scope: 'inline', value: 'a',
    shows: t => t.el('child').style.gridArea === 'a',
  },
  {
    name: 'variable',
    beforeOpen: t => t.win.document.styleSheets[0].insertRule('.card { --card-pad: 3px; }', 0),
    reset: t => t.panel().querySelector('[title^="--card-pad (scope:"]').parentNode.querySelector('button'),
    setup: () => {},
    make: (t) => t.se.editVariable('--card-pad', '7px', t.el('a'), '#a'),
    prop: '--card-pad', scope: '#a', value: '7px',
    shows: (t) => t.el('a').style.getPropertyValue('--card-pad') === '7px',
  },
  {
    name: 'resize (base)',
    setup: () => {},
    tool: 'transform',
    make: (t) => dragHandle(t, 'se', [220, 100], [261, 119]),
    prop: 'width', scope: 'inline', value: '240px',
    shows: (t) => /width: 240px/.test(overrides(t)),
  },
  {
    name: 'resize in :hover',
    setup: (t) => t.se.setScope(':hover'),
    tool: 'transform',
    make: (t) => dragHandle(t, 'se', [220, 100], [261, 119]),
    prop: 'width', scope: ':hover', value: '240px',
    shows: (t) => /width: 240px/.test(scoped(t)) && !/width: 240px/.test(overrides(t)),
  },
  {
    name: 'resize in a breakpoint',
    setup: (t) => { t.win.innerWidth = 768; t.se.setScope('max'); },
    tool: 'transform',
    make: (t) => dragHandle(t, 'se', [220, 100], [261, 119]),
    prop: 'width', scope: '@media (max-width: 767px)', value: '240px',
    shows: (t) => /@media \(max-width: 767px\)[\s\S]*width: 240px/.test(scoped(t)) && !/width: 240px/.test(overrides(t)),
  },
  {
    name: 'font family (base)',
    setup: () => {},
    make: (t) => {
      t.panel().querySelector('[data-font-button]').click();
      const input = t.panel().querySelector('[data-font-picker] [data-font-stack-input]');
      input.value = 'Georgia, serif';
      input.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    },
    prop: 'font-family', scope: 'inline', value: 'Georgia, serif',
    shows: (t) => t.el('a').style.getPropertyValue('font-family') === 'Georgia, serif',
  },
  {
    name: 'font family in :hover',
    setup: (t) => t.se.setScope(':hover'),
    make: (t) => {
      t.panel().querySelector('[data-font-button]').click();
      const input = t.panel().querySelector('[data-font-picker] [data-font-stack-input]');
      input.value = 'Georgia, serif';
      input.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    },
    prop: 'font-family', scope: ':hover', value: 'Georgia, serif',
    shows: (t) => /font-family: Georgia, serif/.test(scoped(t)),
  },
  {
    name: 'move by handle',
    setup: () => {},
    tool: 'transform',
    make: (t) => dragHandle(t, 'move', [120, 60], [160, 60]),
    prop: 'transform', scope: 'inline', value: 'translate(40px, 0px)',
    shows: (t) => /translate\(40px, 0px\)/.test(overrides(t)),
  },
  ...[
    ['filter', 'filter', 'blur(2px) brightness(100%)'],
    ['transform', 'transform', 'rotate(2deg) translate(0px, 0px)'],
    ['transition', 'motion', 'opacity 1s, opacity 200ms'],
  ].map(([prop, kind, value]) => ({
    name: prop + ' editor',
    setup: async t => {
      t.win.eval(shipped('style-editor-ext-transform3d.js'));
      t.win.eval(shipped('style-editor-ext-effects.js'));
      press(t.win, t.panel().querySelector(`[data-property-control="${prop}"] [data-${kind}-button]`));
      await tick();
    },
    make: t => press(t.win, t.root.querySelector(`[data-${kind}-editor] [data-${kind}-add]`)),
    prop, scope: 'inline', value,
    shows: t => t.el('a').style.getPropertyValue(prop) === value,
  })),
  ...[
    ['matrix decomposition', 'transform', 'translate(2px, 3px)'],
    ['3D rotation ring', 'transform', 'rotate(2deg) rotateY(90deg)'],
    ['individual rotation ring', 'rotate', 'y 100deg'],
    ['3D transform layer', 'transform', 'rotate(2deg) translate3d(0px, 0px, 0px)'],
    ['parent perspective', 'perspective', '800px'],
    ['perspective distance', 'perspective', '900px'],
    ['perspective origin', 'perspective-origin', '0% 0%'],
    ['transform depth origin', 'transform-origin', '50% 50% 4px'],
    ['transform style', 'transform-style', 'preserve-3d'],
    ['backface visibility', 'backface-visibility', 'hidden'],
    ['individual translate Z', 'translate', '2px 0px 0px'],
    ['individual scale Z', 'scale', '2 2 1'],
  ].map(([name, prop, value]) => ({
    name, prop, value, scope: 'inline',
    child: name === 'parent perspective' ? 'stage' : undefined,
    control: name === 'parent perspective' || prop === 'rotate' ? 'transform' : prop,
    noRow: name === 'parent perspective' ? 'The parent has its own ledger and no row on the child' : undefined,
    beforeOpen(t) {
      const stage = t.win.document.body;
      stage.id = 'stage';
      stage.getClientRects = () => [t.el('a').getBoundingClientRect()];
      if (name === 'matrix decomposition') {
        t.el('a').style.transform = t.el('a').dataset.matrix = 'matrix(1,0,0,1,2,3)';
      }
      if (prop === 'rotate') t.el('a').style.rotate = 'y 10deg';
      if (prop === 'translate') t.el('a').style.translate = '2px';
      if (prop === 'scale') t.el('a').style.scale = '2';
    },
    async setup(t) {
      t.win.eval(shipped('style-editor-ext-transform3d.js'));
      t.win.eval(shipped('style-editor-ext-effects.js'));
      const row = this.control;
      press(t.win, t.panel().querySelector(`[data-property-control="${row}"] [data-transform-button]`));
      await tick();
    },
    make(t) {
      const q = s => t.root.querySelector(s);
      if (name.endsWith('ring')) {
        q('[data-rotation-ring=Y]').dispatchEvent(mouse(t, 'pointerdown', 149, 60));
        t.win.document.dispatchEvent(mouse(t, 'pointermove', 140, 90));
        t.win.document.dispatchEvent(mouse(t, 'pointerup', 120, 122));
      } else if (this.child) {
        t.win.confirm = () => true;
        q('[data-parent-perspective]').click();
      } else if (name === 'matrix decomposition') {
        q('[data-transform-decompose]').click();
        q('[data-transform-apply]').click();
      } else if (prop === 'transform') {
        q('[data-effect-field=function]').value = 'translate3d';
        q('[data-transform-add]').click();
      } else if (prop === 'perspective-origin') q('[data-perspective-origin]').click();
      else if (prop === 'scale' || prop === 'translate') q('[data-transform-z]').click();
      else if (prop === 'transform-style' || prop === 'backface-visibility') {
        [...q('[data-transform-editor]').querySelectorAll('button')].find(b => b.textContent === value).click();
      } else {
        const input = q(prop === 'perspective' ? '[data-effect-field=perspective]' : '[data-effect-field=z]');
        input.value = prop === 'perspective' ? value : '4px';
        input.dispatchEvent(new t.win.Event('change'));
      }
    },
    shows(t) { return t.el(this.child || 'a').style.getPropertyValue(prop) === value; },
  })),
  {
    name: 'box-shadow (base)',
    setup: () => {},
    make: (t) => {
      press(t.win, t.panel().querySelector('[data-property-control="box-shadow"] [data-shadow-button]'));
      press(t.win, t.root.querySelector('[data-shadow-editor] [data-shadow-add]'));
    },
    prop: 'box-shadow', scope: 'inline', value: '0 1px 2px rgba(0, 0, 0, 0.1), 0 2px 4px rgba(0, 0, 0, 0.2)',
    shows: (t) => t.el('a').style.getPropertyValue('box-shadow') === '0 1px 2px rgba(0, 0, 0, 0.1), 0 2px 4px rgba(0, 0, 0, 0.2)',
  },
  {
    name: 'text-shadow (base)',
    setup: () => {},
    make: (t) => {
      press(t.win, t.panel().querySelector('[data-property-control="text-shadow"] [data-shadow-button]'));
      press(t.win, t.root.querySelector('[data-shadow-editor] [data-shadow-add]'));
    },
    prop: 'text-shadow', scope: 'inline', value: '0 1px 2px rgba(0, 0, 0, 0.1), 0 2px 4px rgba(0, 0, 0, 0.2)',
    shows: (t) => t.el('a').style.getPropertyValue('text-shadow') === '0 1px 2px rgba(0, 0, 0, 0.1), 0 2px 4px rgba(0, 0, 0, 0.2)',
  },
  ...[
    ['SVG path anchor', 'path("M0 0 L10 20 Z")', 'path("M0 0 L30 20 Z")'],
    ['shape anchor', 'shape(from 0 0, line to 10px 20%, close)', 'shape(from 0 0, line to 30px 20%, close)'],
  ].map(([name, original, value]) => ({
    name, prop: 'clip-path', scope: 'inline', value,
    beforeOpen(t) {
      t.el('a').style.transform = 'none';
      t.el('a').style.clipPath = original;
      if (name === 'shape anchor') {
        const supports = t.win.CSS.supports.bind(t.win.CSS);
        t.win.CSS.supports = (p, v) => p === 'clip-path' || supports(p, v);
      }
    },
    async setup(t) {
      t.win.eval(shipped('style-editor-ext-clip.js'));
      press(t.win, t.panel().querySelector('[data-clip-button]'));
      await tick();
    },
    make(t) {
      const field = t.root.querySelector('[aria-label="Anchor X 2"]');
      field.value = '30';
      field.dispatchEvent(new t.win.Event('change'));
    },
    shows: t => t.el('a').style.clipPath === value,
  })),
  {
    name: 'parent isolation', control: 'mix-blend-mode', prop: 'isolation', child: 'stage', scope: 'inline', value: 'isolate',
    noRow: 'The parent has its own ledger and no row on the child',
    beforeOpen(t) {
      t.win.document.body.id = 'stage';
      t.el('stage').getClientRects = () => [t.el('a').getBoundingClientRect()];
    },
    async setup(t) {
      t.win.eval(shipped('style-editor-ext-clip.js'));
      press(t.win, t.panel().querySelector('[data-blend-button="mix-blend-mode"]'));
      await tick();
    },
    make: t => press(t.win, t.root.querySelector('[data-blend-editor] [role=switch]')),
    shows: t => t.el('stage').style.isolation === 'isolate',
  },
  {
    name: 'URL mask position', control: 'mask-image', prop: 'mask-position', scope: 'inline', value: '50% 100%',
    beforeOpen: t => { t.el('a').style.maskImage = 'url("/mask.svg")'; },
    async setup(t) {
      t.win.eval(shipped('style-editor-ext-clip.js'));
      press(t.win, t.panel().querySelector('[data-compound-summary="mask-image"]'));
      await tick();
    },
    make: t => press(t.win, t.root.querySelector('[aria-label="Position 50% 100%"]')),
    shows: t => t.el('a').style.maskPosition === '50% 100%',
  },
  ...[
    ['clip-path', 'clip', '[data-clip-preset="Triangle"]', 'polygon(50% 0%, 100% 100%, 0% 100%)'],
    ['mix-blend-mode', 'blend', '[data-blend-mode="multiply"]', 'multiply'],
    ['background-blend-mode', 'blend', '[data-blend-mode="screen"]', 'screen'],
    ['mask-image', 'gradient', '[data-gradient-add]', 'linear-gradient(180deg, white, transparent)'],
  ].map(([prop, kind, control, value]) => ({
    name: prop + ' editor',
    beforeOpen: t => t.el('a').style.setProperty(prop, kind === 'blend' ? 'normal' : 'none'),
    setup: async t => {
      t.win.eval(shipped('style-editor-ext-clip.js'));
      press(t.win, t.panel().querySelector(`[data-property-control="${prop}"] [data-${kind}-button]`));
      await tick();
    },
    make: t => press(t.win, t.root.querySelector(control)),
    prop, scope: 'inline', value,
    shows: t => t.el('a').style.getPropertyValue(prop) === value,
  })),
  {
    name: 'gradient (base)',
    setup: () => {},
    make: (t) => {
      press(t.win, t.panel().querySelector('[data-property-control="background-image"] [data-gradient-button]'));
      press(t.win, t.root.querySelector('[data-gradient-editor] [data-gradient-add]'));
    },
    prop: 'background-image', scope: 'inline',
    value: 'linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)), linear-gradient(180deg, rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.3))',
    shows: (t) => t.el('a').style.getPropertyValue('background-image') === 'linear-gradient(90deg, rgb(255, 0, 0), rgb(0, 0, 255)), linear-gradient(180deg, rgba(0, 0, 0, 0.15), rgba(0, 0, 0, 0.3))',
  },
  {
    name: 'grid areas (base)',
    target: 'g',
    setup: async (t) => {
      t.win.eval(shipped('style-editor-ext-grid-areas.js'));
      press(t.win, t.panel().querySelector('[data-grid-areas-button]'));
      await tick();
    },
    make: (t) => {
      const editor = t.panel().querySelector('[data-grid-areas-editor]');
      editor.querySelector('input').value = 'a';
      press(t.win, [...editor.querySelectorAll('button')].find(b => b.textContent === 'New area'));
      press(t.win, editor.querySelector('[data-area-cell="0:0"]'));
    },
    prop: 'grid-template-areas', scope: 'inline',
    value: '"a ."',
    shows: (t) => t.el('g').style.gridTemplateAreas === '"a ."',
  },
  {
    name: 'grid track (base)',
    target: 'g',
    setup: () => {},
    make: (t) => {
      press(t.win, t.panel().querySelector('[data-property-control="grid-template-columns"] [data-grid-button]'));
      press(t.win, t.root.querySelector('[data-grid-editor] [data-grid-add]'));
    },
    prop: 'grid-template-columns', scope: 'inline',
    value: '100px 100px 1fr',
    shows: (t) => t.el('g').style.getPropertyValue('grid-template-columns') === '100px 100px 1fr',
  },
  {
    name: 'gap (base)', control: 'grid-template-columns',
    target: 'g',
    setup: () => {},
    make: (t) => {
      press(t.win, t.panel().querySelector('[data-property-control="grid-template-columns"] [data-grid-button]'));
      const gh = t.root.querySelector('[data-grid-overlay] [data-grid-gap-handle="0"]');
      gh.dispatchEvent(mouse(t, 'pointerdown', 128, 440));
      t.win.document.dispatchEvent(mouse(t, 'pointermove', 136, 440));
      t.win.document.dispatchEvent(mouse(t, 'pointerup', 136, 440));
    },
    prop: 'column-gap', scope: 'inline',
    value: '24px',
    shows: (t) => t.el('g').style.getPropertyValue('column-gap') === '24px',
  },
  {
    name: 'multi-select in a breakpoint', targets: ['a', 'b'],
    control: null,
    setup(t) { t.se.setSelection([t.el('a'), t.el('b')]); t.se.setScope('mq:(max-width: 767px)'); },
    make(t) { t.se.editProperty('padding', '12px'); },
    prop: 'padding', scope: '@media (max-width: 767px)', value: '12px',
    showsFor(t, id) {
      const oid = t.el(id).getAttribute('data-devtool-oid');
      return !!oid && scoped(t).split(oid).slice(1).some(s => s.split('}')[0].includes('padding: 12px'));
    },
  },
  {
    name: 'multi-select per element',
    targets: ['a', 'b', 'c'],
    setup: (t) => t.se.setSelection([t.el('a'), t.el('b'), t.el('c')]),
    tool: 'palette',
    make: (t) => palEdit(t, 'padding', '20'),
    prop: 'padding', scope: 'inline', value: '20px',
    showsFor: (t, id) => t.el(id).style.getPropertyValue('padding') === '20px',
    shows: (t) => ['a', 'b', 'c'].every((id) => t.el(id).style.getPropertyValue('padding') === '20px'),
  },
  ...['rule target', 'new-rule'].map(name => ({
    name, isRuleEdit: true, targets: ['a', 'b', 'c'],
    prop: 'padding', scope: '', value: '20px',
    setup(t) {
      t.panel().querySelector('[data-scope-picker]').click();
      if (name === 'rule target') {
        t.panel().querySelector('[data-target-kind="rule"]').click();
      } else {
        const input = t.panel().querySelector('[data-target-selector]');
        input.value = 'div.card';
        input.dispatchEvent(new t.win.KeyboardEvent('keydown', {key:'Enter'}));
      }
    },
    make(t) { t.se.editProperty('padding', '20px'); },
    showsFor(t, id) {
      return t.win.getComputedStyle(t.el(id)).getPropertyValue('padding') === '20px' && !t.el(id).style.padding;
    },
  })),
  {
    name: 'rule edit (base)',
    isRuleEdit: true,
    targets: ['a', 'b', 'c'],
    setup: (t) => t.se.setSelection([t.el('a'), t.el('b'), t.el('c')]),
    make: (t) => { t.se.applyToRule('padding', '20px', { confirmedUtility: true }); },
    prop: 'padding', scope: '', value: '20px',
    showsFor: (t, id) => {
      const rule = [...t.win.document.styleSheets[0].cssRules].find((r) => r.selectorText === '.card');
      return !!rule && rule.style.getPropertyValue('padding') === '20px' &&
        t.el(id).style.getPropertyValue('padding') === '';
    },
    shows: (t) => {
      const rule = [...t.win.document.styleSheets[0].cssRules].find((r) => r.selectorText === '.card');
      return !!rule && rule.style.getPropertyValue('padding') === '20px';
    },
  },
  ...[':hover', '::before', '::after', '@media (min-width: 9999px)', '@container card (min-width: 400px)'].map((scope) => ({
    name: scope + ' rule edit',
    isRuleEdit: true,
    scope, prop: 'margin-left', value: '20px',
    setup(t) {
      t.win.matchMedia = () => ({ matches: false });
      if (scope.startsWith('@container')) {
        t.win.document.body.style.cssText = 'container-name:card;container-type:inline-size';
        t.win.document.styleSheets[0].insertRule(scope + ' { .card { margin-left: 3px; } }', 0);
        t.se.setScope('cq:card|(min-width: 400px)');
        return;
      }
      if (scope.startsWith('::')) t.win.document.styleSheets[0].insertRule('.card' + scope + ' { content: "x"; margin-left: 3px; }', 0);
      t.se.setScope(scope.startsWith(':') ? scope : 'mq:(min-width: 9999px)');
    },
    make(t) {
      expect(t.se.applyToRule(this.prop, this.value, { confirmedUtility: true }).ok).toBe(true);
    },
    shows(t) {
      const rules = [...t.win.document.styleSheets[0].cssRules];
      const rule = scope.startsWith(':') ? rules.find(r => r.selectorText === '.card' + scope)
        : scope.startsWith('@container') ? rules[0].cssRules[0] : rules.find(r => r.media).cssRules[0];
      return rule.style.getPropertyValue(this.prop) === this.value;
    },
  })),
];

function queued(t, k, el) {
  if (k.keyframes) {
    const block = t.se.attachChanges();
    if (block && block.type === 'style-keyframes-edit') return { current: block.diff[0] };
    return undefined;
  }
  if (k.isRuleEdit) {
    return t.se.getRuleEdits().find((r) => !r.attached && !r.converted && r.property === k.prop);
  }
  // Re-select changes the primary element. Inspect the original ledger.
  const target = k.child ? t.el(k.child) : el || t.el(k.target || 'a');
  const list = t.se.getChanges(target);
  return list.find((c) => c.kind !== 'revert' && c.property === k.prop && c.scope === k.scope);
}
function attachedChange(t, k) {
  if (k.keyframes) {
    const a = t.attached.find(x => x.type === 'style-keyframes-edit');
    if (!a) return null;
    expect(a.data.choice).toBe(k.name.split(' ').slice(1).join(' '));
    expect(a.data.css).toContain('opacity: 0.6;');
    return { current: a.data.diff[0] };
  }
  for (const a of t.attached) {
    const c = (a.data.changes || a.data.declarations || []).find((x) => x.property === k.prop && x.scope === k.scope);
    if (c) return c;
  }
  return null;
}
function attachedBlockFor(t, k) {
  for (const a of t.attached) {
    const c = (a.data.changes || a.data.declarations || []).find((x) => x.property === k.prop && x.scope === k.scope);
    if (c) return { type: a.type, change: c, data: a.data };
  }
  return null;
}

// agree asserts page, queue and AI for one step. want: 'queued' (on the
// page, in the queue, not with the AI), 'none' (nowhere), 'attached' (on
// the page, out of the queue, in an attachment).
function agree(t, k, want, step) {
  const label = `${k.name} after ${step}`;
  const a = attachedChange(t, k);
  expect(sentEdits(), `${label}: nothing goes to the AI outside Attach`).toHaveLength(0);
  if (k.targets && k.targets.length > 1) {
    const blk = attachedBlockFor(t, k);
    for (const id of k.targets) {
      const el = t.el(id);
      const qEl = queued(t, k, el);
      const shown = k.showsFor ? k.showsFor(t, id) : k.shows(t);
      if (want === 'queued') {
        expect(shown, `${label} (#${id}): the page shows it`).toBe(true);
        expect(qEl && qEl.current, `${label} (#${id}): the queue holds it`).toBe(k.value);
        expect(a, `${label} (#${id}): not attached yet`).toBeNull();
      } else if (want === 'none') {
        expect(shown, `${label} (#${id}): the page no longer shows it`).toBe(false);
        expect(qEl, `${label} (#${id}): the queue no longer holds it`).toBeUndefined();
        expect(a, `${label} (#${id}): nothing attached`).toBeNull();
      } else if (want === 'attached') {
        expect(shown, `${label} (#${id}): the page shows it`).toBe(true);
        expect(qEl, `${label} (#${id}): out of the queue`).toBeUndefined();
        expect(blk && blk.change.current, `${label} (#${id}): the attachment carries it`).toBe(k.value);
        const ids = (blk && (k.isRuleEdit ? blk.data.members : blk.data.elements) || []).map((e) => e.id);
        expect(ids, `${label} (#${id}): listed in grouped attachment`).toContain(id);
      }
    }
    return;
  }
  const q = queued(t, k);
  if (want === 'queued') {
    expect(k.shows(t), `${label}: the page shows it`).toBe(true);
    expect(q && q.current, `${label}: the queue holds it`).toBe(k.value);
    expect(a, `${label}: not attached yet`).toBeNull();
  } else if (want === 'none') {
    expect(k.shows(t), `${label}: the page no longer shows it`).toBe(false);
    expect(q, `${label}: the queue no longer holds it`).toBeUndefined();
    expect(a, `${label}: nothing attached`).toBeNull();
  } else if (want === 'attached') {
    // Keyframe playback is session-only. Attach closes it and restores the original.
    expect(k.shows(t), `${label}: expected page state`).toBe(!k.keyframes);
    if (k.keyframes) expect(t.el('a').getAnimations()[0].animationName).toBe('pulse');
    expect(q, `${label}: out of the queue`).toBeUndefined();
    expect(a && a.current, `${label}: the attachment carries it`).toBe(k.value);
  }
}

const STEPS = ['edit', 'undo', 'redo', 'Attach', 'undo after Attach', 'queued revert', 'Reset All', 'row reset', 'Re-select', 'leaving the page'];
const MATRIX = KINDS.map(kind => ({
  kind,
  steps: STEPS.filter(step => step !== 'row reset' || !kind.noRow),
  ran: new Set(),
}));

// Run UPDATE_SWEEP=1 npx vitest run inspect-queue to refresh the spec.
function coverageTable() {
  const row = cells => '| ' + cells.join(' | ') + ' |';
  return [
    '### Invariant sweep coverage', '',
    'Generated by `UPDATE_SWEEP=1 npx vitest run inspect-queue` in `internal/proxy/scripts/jstest`.', '',
    row(['Edit kind', ...STEPS]), row(['---', ...STEPS.map(() => '---')]),
    ...MATRIX.map(({ kind, steps }) => row([kind.name, ...STEPS.map(step => steps.includes(step) ? '✓' : 'n/a — ' + kind.noRow)])),
    '', '',
  ].join('\n');
}

it('keeps the spec invariant sweep coverage table in sync', () => {
  const spec = new URL('../../../../docs/design/2026-12-16-on-page-editors.md', import.meta.url);
  const doc = readFileSync(spec, 'utf8');
  const sections = [...doc.matchAll(/^## (\d+)\./gm)];
  expect(doc.split('## 0.')[0]).toContain('Built through §' + sections.at(-1)[1]);
  const contract = doc.split('## 1.')[0];
  for (const fixture of ['combined-scope', 'text-edit', 'move-unpreviewed']) {
    const path = new URL('../../../../cmd/agnt/testdata/style-edit/' + fixture + '.json', import.meta.url);
    const change = JSON.parse(readFileSync(path, 'utf8')).changes[0];
    const part = change.kind ? contract.split('**Ordered requests.**')[1].split('**`state.ruleEdits`')[0] : contract.split('### Invariants')[0];
    for (const key of ['kind', 'preview', 'scope']) {
      if (change[key]) expect(part, fixture).toContain('`' + change[key] + '`');
    }
  }
  expect(doc).toContain('### JS state');
  const updated = doc.replace(/(?:### Invariant sweep coverage[\s\S]*?)?### JS state/, coverageTable() + '### JS state');
  if (process.env.UPDATE_SWEEP === '1') writeFileSync(spec, updated);
  else expect(doc, 'Regenerate the invariant sweep table').toBe(updated);
});

describe('Inspect: state-consistency sweep (page, queue and AI agree)', () => {
  afterAll(() => {
    for (const { kind, steps, ran } of MATRIX) expect(ran, kind.name).toEqual(new Set(steps));
  });

  for (const { kind: k, ran } of MATRIX) {
    const targetId = k.target || 'a';
    async function edit({ resetRow } = {}) {
      const t = await boot({ kind: k, resetRow });
      if (k.beforeOpen) k.beforeOpen(t);
      t.se.open(t.el(targetId));
      await tick();
      await k.setup(t);
      k.make(t);
      await tick();
      agree(t, k, 'queued', 'the edit');
      return t;
    }

    it(`${k.name}: edit, undo, redo, attach, undo after attach`, async () => {
      const t = await edit();
      ran.add('edit');
      undo(t);
      agree(t, k, 'none', 'undo');
      ran.add('undo');
      redo(t);
      agree(t, k, 'queued', 'redo');
      ran.add('redo');
      attach(t);
      agree(t, k, 'attached', 'attach');
      ran.add('Attach');
      undo(t);
      expect(attachedChange(t, k).current).toBe(k.value);
      for (const id of k.targets || [targetId]) {
        expect(k.showsFor ? k.showsFor(t, id) : k.shows(t)).toBe(false);
        expect(queued(t, k, t.el(id))).toBeUndefined();
      }
      expect(sentEdits()).toHaveLength(0);
      expect(toasts(t), `${k.name}: and says the attachment still carries it`).toContain('already attached');
      expect(t.panel().querySelector('[data-undo-revert]').parentNode.textContent).toContain('revert: ');
      ran.add('queued revert');
      ran.add('undo after Attach');
    });

    it(`${k.name}: Reset All takes it off the page and out of the queue`, async () => {
      const t = await edit();
      resetAll(t);
      agree(t, k, 'none', 'Reset All');
      // The page's own inline size is the page's: Reset All never removes it.
      expect(t.el(targetId).style.width, `${k.name}: the page's own inline width survives Reset All`).toBe('200px');
      // An undo after the reset has nothing of this edit left to change.
      undo(t);
      agree(t, k, 'none', 'undo after Reset All');
      ran.add('Reset All');
    });

    if (!k.noRow) it(`${k.name}: row reset`, async () => {
      const t = await edit({ resetRow: true });
      const reset = k.reset ? k.reset(t) : t.panel().querySelector(`[data-property-row="${k.prop}"] button[title="Reset to original"]`);
      expect(reset, k.name).toBeTruthy();
      reset.click();
      agree(t, k, 'none', 'row reset');
      ran.add('row reset');
    });

    it(`${k.name}: Re-select attaches it, and the page still shows it`, async () => {
      const t = await edit();
      await reselectTo(t, 't2');
      agree(t, k, 'attached', 'Re-select');
      expect(t.se.getChanges()).toEqual([]);
      ran.add('Re-select');
    });

    it(`${k.name}: leaving the page attaches it first`, async () => {
      const t = await edit();
      t.win.dispatchEvent(new t.win.Event('beforeunload', { cancelable: true }));
      agree(t, k, 'attached', 'leaving the page');
      expect(t.se.getChanges()).toEqual([]);
      ran.add('leaving the page');
    });
  }

  it('describes removal of an added declaration identically in CHANGED and the request', async () => {
    const t = await boot({ withIndicator: true });
    t.se.open(t.el('a'));
    t.se.editProperty('letter-spacing', '2px');
    attach(t);
    undo(t);
    const action = t.panel().querySelector('[data-undo-revert]').parentNode.querySelector('span').textContent;
    expect(action).toBe('revert: remove the letter-spacing declaration you added for #a');
    attach(t);
    expect(t.format(t.attached[1].data)).toContain(action.slice('revert: '.length).replace('#a','this element'));
  });

  it('undo after Attach queues a revert with its own undo, redo and attachment', async () => {
    const t = await boot({ withIndicator: true });
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    attach(t);
    undo(t);
    expect(t.el('a').style.padding).toBe('');
    expect(toasts(t)).toContain('already attached');
    expect(t.se.getChanges()).toMatchObject([{ kind: 'revert', property: 'padding', original: '20px', current: '4px' }]);
    expect(t.attached).toHaveLength(1);
    redo(t);
    expect(t.se.getChanges()).toEqual([]);
    expect(t.el('a').style.padding).toBe('20px');
    undo(t);
    expect(t.se.getChanges()[0].kind).toBe('revert');
    attach(t);
    expect(t.se.getChanges()).toEqual([]);
    expect(t.attached[0].data.changes[0].current).toBe('20px');
    const msg = t.format(t.attached[1].data);
    expect(msg).toContain('rule: restore padding: 4px in .card');
    expect(sentEdits()).toHaveLength(0);
  });

  it('reverting a second attachment restores the first attached value', async () => {
    const t = await boot({ withIndicator: true });
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    attach(t);
    palEdit(t, 'padding', '24');
    attach(t);
    undo(t);
    expect(t.el('a').style.padding).toBe('20px');
    expect(t.se.getChanges()).toMatchObject([{ kind: 'revert', original: '24px', current: '20px' }]);
    attach(t);
    expect(t.format(t.attached[2].data)).toContain('rule: restore padding: 20px for this element');
    expect(sentEdits()).toHaveLength(0);
  });

  it('confirmed delete previews removal, undoes exactly, redoes and attaches the excerpt', async () => {
    const t = await boot({ withIndicator: true });
    const el = t.el('a');
    el.style.setProperty('display', 'flex', 'important');
    el.textContent = 'Card'.repeat(80);
    t.se.open(el);
    await tick(10);
    const excerpt = el.outerHTML.slice(0, 200);
    const del = t.root.querySelector('#__devtool-palette [data-palette-ctl="delete"] button');
    press(t.win, del);
    press(t.win, del);
    expect(t.el('a')).toBe(el);
    expect(el.style.display).toBe('none');
    expect(t.se.getChanges()).toMatchObject([{ kind: 'remove', excerpt }]);
    expect(t.attached).toEqual([]);
    undo(t);
    expect(el.style.display).toBe('flex');
    expect(el.style.getPropertyPriority('display')).toBe('important');
    expect(t.se.getChanges()).toEqual([]);
    redo(t);
    expect(el.style.display).toBe('none');
    expect(t.se.getChanges()[0].kind).toBe('remove');
    attach(t);
    expect(t.se.getChanges()).toEqual([]);
    const msg = t.format(t.attached[0].data);
    expect(msg).toMatch(/Remove this element .*#a/);
    expect(msg).toContain(excerpt);
    expect(sentEdits()).toHaveLength(0);
  });

  it('a row reset of a queued resize puts that size back and takes it out of the queue', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    dragHandle(t, 'se', [220, 100], [261, 119]);
    await tick(10);
    const reset = t.panel().querySelector('[data-property-row="width"] button[title="Reset to original"]');
    expect(reset, 'premise broken: the width row has no reset button').not.toBeNull();
    reset.click();
    expect(overrides(t)).not.toContain('width: 240px');
    expect(t.se.getChanges().map((c) => c.property)).toEqual(['height']);
    // The undo history no longer re-reverts the width it already reset.
    undo(t);
    expect(t.se.getChanges()).toEqual([]);
    expect(overrides(t)).not.toContain('height: 100px');
  });

  it('typing a width over a queued resize keeps one change, and the page shows the typed value', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    dragHandle(t, 'se', [220, 100], [261, 119]);
    await tick(10);
    const row = t.panel().querySelector('[data-property-row="width"] input[type=number]') ||
      t.panel().querySelector('[data-property-row="width"] input');
    expect(row, 'premise broken: no width field in the panel').not.toBeNull();
    row.value = '300';
    row.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    row.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    await tick(40); // the field commits after a 16ms debounce
    const w = t.se.getChanges().filter((c) => c.property === 'width' && c.scope === 'inline');
    expect(w).toHaveLength(1);
    expect(w[0].current).toBe('300px');
    expect(w[0].resize).toBeUndefined();
    expect(t.el('a').style.width).toBe('300px');
    expect(overrides(t)).not.toContain('width: 240px');
  });

  it('a redo after the selection moved is skipped, and says so', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    undo(t);
    await reselectTo(t, 'b');
    redo(t);
    expect(t.el('a').style.padding).toBe('');
    expect(toasts(t)).toContain('Redo skipped');
  });
});

describe('Inspect: one Attach for style edits and resizes', () => {
  it('a style edit then a resize go out in one attachment, in the order made, and say which was a resize', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    dragHandle(t, 'se', [220, 100], [261, 119]);
    await tick(10);
    attach(t);
    expect(t.attached).toHaveLength(1);
    const ch = t.attached[0].data.changes;
    expect(ch.map((c) => c.property)).toEqual(['padding', 'width', 'height']);
    expect(ch.map((c) => c.resize || '')).toEqual(['', 'resize', 'resize']);
    expect(ch[1].original).toBe('200px');
    expect(sentEdits()).toHaveLength(0);
  });

  it('an element that left the page still has its changes attached, marked, with a toast', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    palEdit(t, 'padding', '20');
    await tick(10);
    t.el('a').remove();
    t.se.close();
    expect(t.attached).toHaveLength(1);
    expect(t.attached[0].data.elementGone).toBe(true);
    expect(t.attached[0].data.changes.map((c) => c.property)).toEqual(['padding']);
    expect(toasts(t)).toContain('left the page');
  });
});

describe('Inspect: bug fixes', () => {
  it('(a) undoing a resize made in :hover takes it off the page, not only out of the queue', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    t.se.setScope(':hover');
    dragHandle(t, 'se', [220, 100], [261, 119]);
    await tick(10);
    expect(scoped(t)).toContain('width: 240px');
    undo(t);
    expect(scoped(t)).not.toContain('width: 240px');
    expect(t.se.getChanges()).toEqual([]);
    expect(sentEdits()).toHaveLength(0);
  });

  it('(a) a row reset of a resize made in a breakpoint clears that @media rule', async () => {
    const t = await boot();
    t.win.innerWidth = 768;
    t.se.open(t.el('a'));
    await tick(10);
    t.se.setScope('max');
    dragHandle(t, 'se', [220, 100], [261, 119]);
    await tick(10);
    expect(scoped(t)).toContain('width: 240px');
    const reset = t.panel().querySelector('[data-property-row="width"] button[title="Reset to original"]');
    expect(reset, 'premise broken: the width row has no reset button').not.toBeNull();
    reset.click();
    expect(scoped(t)).not.toContain('width: 240px');
    expect(t.se.getChanges().map((c) => c.property)).toEqual(['height']);
  });

  it('(b) a rule written with CSS nesting is found, named as written and where it nests', async () => {
    const t = await boot();
    const el = t.el('a');
    el.classList.add('wide');
    el.style.removeProperty('width');
    // What Chrome's CSSOM gives for `.card { & .x {} &.wide { width: 300px } .inner { color: red } }`.
    const decl = (props) => ({
      length: Object.keys(props).length,
      getPropertyValue: (p) => props[p] || '',
      getPropertyPriority: () => '',
    });
    const nested = { selectorText: '&.wide', style: decl({ width: '300px' }), cssRules: [] };
    const parent = { selectorText: '.card', style: decl({ padding: '4px' }), cssRules: [nested] };
    const sheet = { href: null, ownerNode: { id: '', hasAttribute: () => false }, cssRules: [parent] };
    Object.defineProperty(t.win.document, 'styleSheets', { configurable: true, get: () => [sheet] });
    const src = t.se.authoredSource(el, 'width', '');
    expect(src.selector).toBe('&.wide');
    expect(src.nestedIn).toBe('.card');
    expect(src.value).toBe('300px');
    // A nested selector without & is a descendant of the parent.
    const inner = { selectorText: '.label', style: decl({ color: 'red' }), cssRules: [] };
    parent.cssRules.push(inner);
    const child = t.win.document.createElement('span');
    child.className = 'label';
    el.appendChild(child);
    const csrc = t.se.authoredSource(child, 'color', '');
    expect(csrc.selector).toBe('.label');
    expect(csrc.nestedIn).toBe('.card');
    // Not matched when it is not inside a .card.
    t.el('b').classList.remove('card');
    const stray = t.win.document.createElement('span');
    stray.className = 'label';
    t.el('t1').appendChild(stray);
    expect(t.se.authoredSource(stray, 'color', '').none).toBe(true);
  });

  it('(c) a resize names the rule for the scope being edited, and how many other elements it styles', async () => {
    const t = await boot();
    t.se.open(t.el('t1'));
    await tick(10);
    t.handle('se').dispatchEvent(mouse(t, 'pointerdown', 120, 340));
    t.win.document.dispatchEvent(mouse(t, 'pointermove', 161, 340));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 161, clientY: 340 }));
    await tick(10);
    const base = t.se.getChanges().find((c) => c.property === 'width');
    expect(base.source.selector).toBe('.tile');
    expect(base.source.shared).toBe(1);
    t.se.setScope(':hover');
    t.handle('se').dispatchEvent(mouse(t, 'pointerdown', 120, 340));
    t.win.document.dispatchEvent(mouse(t, 'pointermove', 181, 340));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointerup', { bubbles: true, clientX: 181, clientY: 340 }));
    await tick(10);
    const hover = t.se.getChanges().find((c) => c.property === 'width' && c.scope === ':hover');
    expect(hover.source.selector).toBe('.tile:hover');
    expect(hover.source.shared).toBe(1);
    expect(hover.original).toBe('120px');
  });

  it.each(KINDS.filter(k => /hover|breakpoint|token/.test(k.name)))(
    '(d) undoing attached $name warns that the attachment still carries it', async k => {
      const t = await boot({ kind: k });
      if (k.beforeOpen) k.beforeOpen(t);
      t.se.open(t.el('a'));
      await tick(10);
      await k.setup(t);
      k.make(t);
      await tick(10);
      attach(t);
      undo(t);
      expect(toasts(t), k.name).toContain('already attached');
    });

  it('(e) Alt+Shift+I opens Inspect from the page and closes it again; a text field keeps the key', async () => {
    const t = await boot();
    const shortcut = (target) => (target || t.win.document.body).dispatchEvent(new t.win.KeyboardEvent('keydown',
      { key: 'I', code: 'KeyI', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    shortcut();
    await tick(10);
    expect(t.se.getState().selecting || t.se.isOpen()).toBe(true);
    shortcut();
    await tick(10);
    expect(t.se.getState().selecting || t.se.isOpen()).toBe(false);
    const field = t.win.document.createElement('input');
    t.win.document.body.appendChild(field);
    shortcut(field);
    await tick(10);
    expect(t.se.getState().selecting || t.se.isOpen()).toBe(false);
  });
});

describe('Inspect values before editing', () => {
  const field = (t, id) => t.root.querySelector(`#__devtool-palette [data-palette-ctl="${id}"] input`);

  it('shows a checkerboard for transparent fill and lets the user pick a colour', async () => {
    const t = await boot();
    t.se.open(t.el('t1'));
    await tick(10);
    const fill = field(t, 'background-color');
    expect(fill.title).toBe('transparent');
    expect(fill.disabled).toBe(false);
    expect(fill.style.opacity).toBe('0');
    expect(fill.parentNode.style.backgroundImage).toContain('repeating-conic-gradient');
    palEdit(t, 'background-color', '#ff0000');
    expect(fill.style.opacity).toBe('1');
    expect(fill.value).toBe('#ff0000');
  });

  it('previews the page gradient with the colour input disabled', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const fill = field(t, 'background-color');
    expect(fill.title).toBe('gradient (edit in Inspect)');
    expect(fill.disabled).toBe(true);
    expect(fill.style.opacity).toBe('0');
    expect(fill.parentNode.style.backgroundImage).toBe(t.win.getComputedStyle(t.el('a')).backgroundImage);
    expect(t.se.getChanges()).toEqual([]);
  });

  it('preserves asymmetric padding until edited and accepts one to four sides', async () => {
    const t = await boot();
    const el = t.el('a');
    el.style.padding = '8px 12px';
    t.se.open(el);
    await tick(10);
    const pad = field(t, 'padding');
    expect(pad.value).toBe('8 12');
    pad.focus();
    pad.blur();
    expect(el.style.padding).toBe('8px 12px');
    expect(t.se.getChanges()).toEqual([]);
    for (const value of ['6', '5 10', '4 8 12', '1 2 3 4']) {
      palEdit(t, 'padding', value);
      const css = value.split(' ').map(n => n + 'px').join(' ');
      expect(el.style.padding).toBe(css);
      expect(t.se.getChanges().find(c => c.property === 'padding').current).toBe(css);
    }
  });

  it('reads the forced hover width and restores the base width on exit', async () => {
    const t = await boot();
    t.se.open(t.el('t1'));
    await tick(10);
    const width = () => t.panel().querySelector('[data-property-control="width"] input[type="number"]').value;
    expect(width()).toBe('100');
    t.se.setScope(':hover');
    expect(width()).toBe('120');
    expect(t.panel().querySelector('#__devtool-style-scope-note').textContent).toContain('Previewing :hover state. Rows show :hover values.');
    t.se.setScope('base');
    expect(width()).toBe('100');
    expect(t.se.getChanges()).toEqual([]);
  });
});

it('rounds palette opacity only for display, including after undo', async () => {
  const t = await boot();
  const el = t.el('a');
  el.style.opacity = '0.600000023';
  t.se.open(el);
  const field = () => t.root.querySelector('[data-palette-ctl="opacity"] input');
  expect(field().value).toBe('0.6');
  expect(el.style.opacity).toBe('0.600000023');
  expect(t.se.getChanges()).toEqual([]);
  palEdit(t, 'opacity', '0.12345');
  expect(t.se.getChanges()[0].current).toBe('0.12345');
  undo(t);
  expect(field().value).toBe('0.6');
  expect(el.style.opacity).toBe('0.600000023');
});

function scopeChoices(t) {
  t.panel().querySelector('[data-scope-picker]').click();
  return t.panel().querySelector('[data-target-popover]');
}

it('toggles compound states in one picker and attributes only the exact subject', async () => {
  const t = await boot(), el = t.el('a');
  el.tabIndex = 0;
  const sheet = t.win.document.styleSheets[0];
  for (const rule of [
    '@container tile (min-width: 10px) { .card:hover:focus-visible::before { content: "tile"; } }',
    '.card:focus-visible:hover{padding:11px}', '.card:hover{padding:12px}',
    '.card:focus-visible{padding:13px}', '.card:hover:active:focus-visible{padding:14px}',
    'body:hover .card:focus-visible{padding:15px}', '.card:not(:hover):focus-visible{padding:16px}',
  ]) sheet.insertRule(rule, sheet.cssRules.length);
  t.se.open(el);
  const options = scopeChoices(t);
  expect(options.querySelector('[data-scope-choice^="cq:tile"]')).toBeTruthy();
  options.querySelector('[value=":hover"]').click();
  const pick = value => scopeChoices(t).querySelector('[value="' + value + '"]').click();
  pick(':focus-visible');
  const scope = ':hover:focus-visible';
  expect(t.se.editScopeLabel()).toBe(scope);
  expect(t.se.authoredSource(el,'padding','',scope).selector).toBe('.card:focus-visible:hover');
  expect(t.win.document.querySelector('#__devtool_forced_state').textContent).toContain('padding: 11px');
  pick(':hover');
  expect(t.se.editScopeLabel()).toBe(':focus-visible');
  for (const invalid of ['::before::after', ':hover:hover', '::before:hover', ':disabled:focus-visible', 'mq:(min-width: 1px) · :hover · :active']) {
    expect(t.se.setScope(invalid)).toBe(false);
    expect(t.se.editScopeLabel()).toBe(':focus-visible');
    expect(toasts(t)).toContain('Invalid scope');
  }
  t.se.setScope(':hover:focus-visible::after');
  t.se.editProperty('opacity','0.4');
  expect(scoped(t)).toContain('[data-agnt-force-state="hover:focus-visible::after"]::after');
  expect(t.root.querySelector('#__devtool-palette').style.display).toBe('none');
});

it('review groups by scope, Cancel keeps edits, and row Undo dismisses only the revert', async () => {
  const t = await boot();
  t.se.open(t.el('a'));
  const footer = t.panel().querySelector('#__devtool-style-attach-btn');
  expect(footer.disabled).toBe(true);
  t.se.editProperty('padding','20px');
  expect(footer.disabled).toBe(false);
  t.se.getChanges()[0].sourceMap = {kind:'unmapped', reason:'no source file'};
  t.se.setScope(':hover');
  t.se.editProperty('color','red');
  t.panel().querySelector('#__devtool-style-attach-btn').click();
  const dialog = t.panel().querySelector('[aria-label="Review changes"]');
  expect(dialog.dataset.menuMode).toBe('sheet');
  expect(dialog.querySelectorAll('[data-review-row]')).toHaveLength(2);
  expect(dialog.querySelector('[data-review-status=unmapped]').textContent).toContain('unmapped (no source file)');
  expect(dialog.querySelectorAll('strong')).toHaveLength(2);
  expect(dialog.textContent).toMatch(/#a · base.*padding.*20px.*#a · :hover.*color/);
  dialog.querySelector('[data-review-cancel]').click();
  expect(t.attached).toEqual([]);
  expect(t.se.getChanges()).toHaveLength(2);
  attach(t);
  undo(t);
  t.panel().querySelector('[data-undo-revert]').click();
  expect(t.se.getChanges()).toEqual([]);
  expect(t.el('a').style.padding).toBe('20px');
  expect(t.el('a').style.color).toBe('');
});
