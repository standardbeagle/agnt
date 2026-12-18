// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => rt.close());

async function open() {
  rt = bootLayout('<body><main id="list"><div id="a">A</div> <!-- gap --><div id="b">B</div></main><section id="target"></section><img id="void"></body>');
  const { se, el } = rt;
  se.open(el('a'));
  const layout = await se._loadExtension('layout');
  return { ...rt, layout, a: el('a'), b: el('b'), parent: el('list'), next: el('a').nextSibling };
}

it('uses stylesheet order even for React flex lists, including repeated moves', async () => {
  const { win, se, layout, a, b, parent, next } = await open();
  parent.style.display = 'flex';
  const original = win.getComputedStyle(a).order;
  parent.__reactFiber$abc = { type: function List() {}, _debugSource: { fileName: 'List.jsx' } };
  layout.move(a, parent, null);
  expect(a.nextSibling).toBe(next);
  expect(a.style.order).toBe('');
  expect(win.getComputedStyle(a).order).toBe('1');
  expect(win.getComputedStyle(b).order).toBe('0');
  expect(se.getChanges()[0]).toMatchObject({ preview: 'order', fixedNote: expect.stringContaining('List.jsx') });
  layout.move(a, parent, b);
  expect(win.getComputedStyle(a).order).toBe('0');
  se.undo();
  expect(win.getComputedStyle(a).order).toBe('1');
  se.undo();
  expect(win.getComputedStyle(a).order).toBe(original);
  se.redo();
  expect(win.getComputedStyle(a).order).toBe('1');
  se.close();
  expect(win.getComputedStyle(a).order).toBe(original);
});

it('restores the exact DOM anchor on undo, reset and close including attached moves', async () => {
  const { root, el, se, layout, a, parent, next } = await open();
  layout.move(a, parent, null);
  expect(parent.lastChild).toBe(a);
  se.undo();
  expect(a.nextSibling).toBe(next);
  se.redo();
  expect(parent.lastChild).toBe(a);
  layout.move(a, el('target'), null);
  expect(a.parentNode).toBe(el('target'));
  [...root.querySelectorAll('button')].find(b => b.textContent === 'Reset All').click();
  expect(a.parentNode).toBe(parent);
  expect(a.nextSibling).toBe(next);
  expect(se.getChanges()).toEqual([]);
  layout.move(a, el('target'), null);
  se.close();
  expect(a.parentNode).toBe(parent);
  expect(a.nextSibling).toBe(next);
});

it('keeps the original in place through React copy, undo, redo, reset and close', async () => {
  const { win, root, se, layout, a, b, parent, next } = await open();
  parent.__reactFiber$abc = { type: function List() {} };
  a.__reactFiber$abc = { type: function Item() {} };
  a.innerHTML = '<span id="inner">A</span>';
  const original = a.outerHTML;
  function check(active) {
    expect(a.parentNode).toBe(parent);
    expect(a.nextSibling).toBe(next);
    expect(a.hasAttribute('data-devtool-move-source')).toBe(active);
    expect(a.style.display).toBe('');
    expect(win.getComputedStyle(a).display).toBe(active ? 'none' : 'block');
    const copy = parent.querySelector('[data-devtool-move-copy]');
    if (!active) {
      expect(copy).toBeNull();
      expect(a.outerHTML).toBe(original);
      expect(win.document.querySelector('[data-devtool="layout-copy"]')).toBeNull();
      return;
    }
    expect(b.nextSibling).toBe(copy);
    expect(copy.__reactFiber$abc).toBeUndefined();
    expect(copy.hasAttribute('inert')).toBe(true);
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(copy.hasAttribute('id')).toBe(false);
    expect(copy.querySelector('[id]')).toBeNull();
    expect(copy.dataset.devtoolId).toBe('a');
    expect(copy.firstChild.dataset.devtoolId).toBe('inner');
  }
  expect(layout.move(a, parent, null)).toBe(true);
  check(true);
  const [change] = se.getChanges();
  expect(change.preview).toBe('copy');
  expect(change.fixedNote).toContain("The preview showed a copy at the new place because React renders this list; move it in the component's JSX/template.");
  expect(change.fixedNote).toContain('Item renders');
  expect(change.fixedNote).toContain('List renders');
  se.undo();
  check(false);
  se.redo();
  check(true);
  [...root.querySelectorAll('button')].find(b => b.textContent === 'Reset All').click();
  check(false);
  expect(se.getChanges()).toEqual([]);
  layout.move(a, parent, null);
  check(true);
  se.close();
  check(false);
});

it('keeps a stale move queued after a later render', async () => {
  const { win, root, se, layout, a, parent } = await open();
  parent.__reactFiber$abc = {};
  layout.move(a, parent, null);
  await new Promise(resolve => setTimeout(resolve, 600));
  a.remove();
  await Promise.resolve();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(a.hasAttribute('data-devtool-move-source')).toBe(false);
  expect(se.getChanges()[0].preview).toBe('copy');
  expect(root.querySelector('[data-layout-notice]').textContent).toBe('The page re-rendered this list; the move is still queued but no longer previewed.');
  se.undo();
  expect(win.document.body.contains(a)).toBe(false);
});

it.each(['original', 'copy', 'list'])('withdraws a fast React render removing the %s', async what => {
  const { root, se, el, layout, a, parent } = await open();
  parent.__reactFiber$abc = {};
  layout.move(a, el('target'), null);
  const copy = el('target').firstChild;
  ({ original: a, copy, list: parent })[what].remove();
  await Promise.resolve();
  expect(copy.isConnected).toBe(false);
  expect(a.hasAttribute('data-devtool-move-source')).toBe(false);
  expect(se.getChanges()).toEqual([]);
  expect(se._historyLength()).toBe(0);
  expect(root.querySelector('[data-layout-notice]').textContent).toBe('This list re-renders too often to preview a move; nothing was queued.');
});

it.each(['empty selection', 'pagehide'])('ends a copy on %s', async event => {
  const { win, se, layout, a, parent } = await open();
  parent.__reactFiber$abc = {};
  layout.move(a, parent, null);
  if (event === 'pagehide') win.dispatchEvent(new win.Event(event));
  else se.setSelection([]);
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(a.hasAttribute('data-devtool-move-source')).toBe(false);
});

it('refuses unsafe destinations even on React lists', async () => {
  const { root, win, el, se, layout, a, parent, next } = await open();
  parent.__reactFiber$abc = {};
  const foreign = win.document.implementation.createHTMLDocument().body;
  a.appendChild(win.document.createElement('div'));
  for (const target of [el('void'), a, a.lastChild, foreign]) {
    expect(layout.move(a, target, null)).toBe(false);
  }
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('Nothing was queued');
  expect(a.nextSibling).toBe(next);
  expect(se.getChanges()).toEqual([]);
  expect(se._historyLength()).toBe(0);
});

it('attaches the instruction, warns on undo and offers an exact revert', async () => {
  const { win, root, attached, se, layout, a, parent, next } = await open();
  layout.move(a, parent, null);
  root.querySelector('#__devtool-style-attach-btn').click();
  expect(attached[0].changes[0]).toMatchObject({ kind: 'move', property: 'dom-position', preview: 'dom',
    from: { index: 0, before: '#b' }, to: { index: 1, after: '#b' }, fixedNote: expect.stringContaining('change of document order') });
  win.__devtool_toast = { show: vi.fn() };
  se.undo();
  expect(a.nextSibling).toBe(next);
  const warning = win.__devtool_toast.show.mock.calls.at(-1)[0];
  expect(warning.message).toContain('already attached');
  warning.actions[0].onClick();
  expect(se.getChanges()[0].fixedNote).toContain('Revert the move of #a: put it back inside #list');
});

it.each([
  ['Vue', n => { n.parentNode.__vue__ = {}; }],
  ['Vue', n => { n.__vueParentComponent = {}; }],
  ['Angular', n => n.setAttribute('ng-version', '18')],
  ['Angular', n => n.setAttribute('_ngcontent-demo', '')],
  ['Svelte', n => { n.__svelte_meta = {}; }],
])('copies across a %s boundary', async (name, mark) => {
  const { layout, se, el, a, next } = await open();
  const target = el('target');
  mark(target);
  expect(layout.move(a, target, null)).toBe(true);
  expect(target.firstChild.dataset.devtoolId).toBe('a');
  expect(a.nextSibling).toBe(next);
  expect(se.getChanges()[0]).toMatchObject({ preview: 'copy', fixedNote: expect.stringContaining(name) });
  se.undo();
  expect(target.firstChild).toBeNull();
});

it('supports the first grip gesture across registration and cancels with Escape', async () => {
  rt = bootLayout('<main><div id="a">A</div><div id="b">B</div></main>', false);
  const { win, se, root, el } = rt;
  const grip = () => root.querySelector('[data-layout-move-grip]');
  const pointer = (target, type, y) => target.dispatchEvent(new win.MouseEvent(type, {
    bubbles: true, composed: true, cancelable: true, clientY: y,
  }));
  se.open(el('a'));
  se.setScope(':hover');
  expect(grip()).toBeNull();
  se.setScope('base');
  win.document.elementFromPoint = () => el('b');
  el('b').getBoundingClientRect = () => ({ left: 0, right: 50, top: 50, bottom: 100, width: 50, height: 50 });
  pointer(grip(), 'pointerdown', 10);
  pointer(win.document, 'pointermove', 90);
  expect(win.document.querySelector('[data-devtool-style-editor-ext="layout"]')).toBeTruthy();
  win.eval(shipped('style-editor-ext-layout.js'));
  await Promise.resolve();
  expect(root.querySelector('[data-layout-insertion]').style.height).toBe('2px');
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  pointer(win.document, 'pointerup', 90);
  expect(root.querySelector('[data-layout-insertion]')).toBeNull();
  expect(se.isOpen()).toBe(true);
  expect(se.getChanges()).toEqual([]);
  pointer(grip(), 'pointerdown', 10);
  pointer(win.document, 'pointermove', 90);
  pointer(win.document, 'pointerup', 90);
  await Promise.resolve();
  expect(el('b').nextSibling).toBe(el('a'));
  expect(se.getChanges()).toHaveLength(1);
});
