// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout } from './load-bundle.js';

let rt;
afterEach(() => rt.close());
const rows = () => [...rt.root.querySelectorAll('[role=treeitem]')];
const row = id => rows().find(r => r.textContent.includes('#' + id));
const toggle = () => rt.root.querySelector('[data-layers-button]').click();
const key = (node, key, altKey = false) => node.dispatchEvent(new rt.win.KeyboardEvent('keydown', { key, altKey, bubbles: true }));

async function open(extra = '') {
  rt = bootLayout('<body><aside id="unrelated"></aside><main><div id="a" class="one two three"><p id="b"><i id="c">Text</i></p></div><div id="d">Hello</div><div id="__devtool-test"></div><div data-devtool-test>omit</div>' + extra + '</main></body>');
  rt.se.open(rt.el('a'));
  toggle();
  await Promise.resolve();
}

it('lists context only, expands, navigates and rebuilds on selection', async () => {
  await open();
  expect(rows().map(n => n.querySelector('span').textContent)).toEqual(['body', 'main', 'div#a.one.two', 'p#b', 'div#d Hello']);
  expect(row('a').getAttribute('aria-selected')).toBe('true');
  expect(row('a').tabIndex).toBe(0);
  key(row('a'), 'ArrowDown');
  expect(rt.root.activeElement).toBe(row('b'));
  key(row('b'), 'ArrowRight');
  expect(row('c').getAttribute('aria-level')).toBe('5');
  key(row('b'), 'ArrowLeft');
  expect(row('c')).toBeUndefined();
  key(row('b'), 'ArrowUp');
  expect(rt.root.activeElement).toBe(row('a'));
  row('d').click();
  expect(rt.se.getSelection()[0]).toBe(rt.el('d'));
  expect(row('b')).toBeUndefined();
  key(row('a'), 'Enter');
  expect(row('b')).toBeTruthy();
});

it('counts every omitted row within the 200 row budget', async () => {
  await open('<div></div>'.repeat(220));
  expect(rows()).toHaveLength(199);
  expect(rt.root.textContent).toContain('26 more children not shown');
});

it('hides only while editing and clears on Show all, view close and Inspect close', async () => {
  await open();
  const eye = () => row('a').querySelector('[data-layer-eye]').click();
  const visibility = () => rt.win.getComputedStyle(rt.el('a')).visibility;
  eye();
  expect(visibility()).toBe('hidden');
  expect(row('a').textContent).toContain('hidden while you edit, not sent');
  expect(rt.se.getChanges()).toEqual([]);
  eye();
  expect(visibility()).toBe('visible');
  eye();
  rt.root.querySelector('[title="Show all"]').click();
  expect(visibility()).toBe('visible');
  eye();
  toggle();
  expect(visibility()).toBe('visible');
  toggle();
  await Promise.resolve();
  eye();
  rt.se.close();
  expect(visibility()).toBe('visible');
  expect(rt.attached).toEqual([]);
});

it('reorders by keyboard and restores on undo', async () => {
  await open();
  key(row('a'), 'ArrowDown', true);
  expect(rt.el('a').previousElementSibling).toBe(rt.el('d'));
  expect(rt.se.getChanges()[0].kind).toBe('move');
  rt.se.undo();
  expect(rt.el('a').nextElementSibling).toBe(rt.el('d'));
});

it('draws a horizontal insertion line and commits one drop on a sibling', async () => {
  await open();
  const { win, root, se } = rt;
  const destination = row('d');
  destination.getBoundingClientRect = () => ({ left: 0, right: 200, top: 40, bottom: 80, width: 200, height: 40 });
  root.elementFromPoint = () => destination;
  const send = (el, type, clientY) => el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, composed: true, clientY }));
  send(row('a'), 'pointerdown', 10);
  send(destination, 'pointermove', 65);
  const line = root.querySelector('[data-layout-insertion]');
  expect(line.style.top).toBe('80px');
  expect(line.style.height).toBe('2px');
  send(destination, 'pointerup', 65);
  expect(line.isConnected).toBe(false);
  expect(se._historyLength()).toBe(1);
  expect(rt.el('d').nextSibling).toBe(rt.el('a'));
});
