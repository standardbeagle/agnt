// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, stubMoveRects } from './load-bundle.js';

let rt;
afterEach(() => {
  if (rt.se.isOpen()) rt.se.close();
  rt.close();
});
const rows = () => [...rt.root.querySelectorAll('[role=treeitem]')];
const row = id => rows().find(r => r.textContent.includes('#' + id));
const toggle = () => rt.root.querySelector('[data-layers-button]').click();
const key = (node, key, altKey = false) => node.dispatchEvent(new rt.win.KeyboardEvent('keydown', { key, altKey, bubbles: true }));

async function open(extra = '') {
  rt = bootLayout('<body><aside id="unrelated"></aside><main><div id="a" class="one two three"><p id="b"><i id="c">Text</i></p></div><div id="d">Hello</div><div id="__devtool-test"></div><div data-devtool-test>omit</div>' + extra + '</main></body>');
  // Moves prove the copy renders at its slot; jsdom has no layout.
  stubMoveRects(rt.win);
  rt.se.open(rt.el('a'));
  toggle();
  await Promise.resolve();
}

it('lists context only, expands, navigates and rebuilds on selection', async () => {
  await open();
  expect(row('a').querySelector('[data-layer-eye]').style.color).toBe('rgb(148, 163, 184)');
  expect(row('a').querySelector('[data-layer-grip]').style.visibility).toBe('hidden');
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
  const icon = title => row('a').querySelector('[data-layer-eye][aria-label="' + title + '"] svg[width="16"][height="16"][stroke="currentColor"]');
  const visible = icon('Hide').innerHTML;
  eye();
  expect(icon('Show').innerHTML).not.toBe(visible);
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
  expect(rt.el('d').nextElementSibling.dataset.devtoolId).toBe('a');
  expect(rt.se.getChanges()[0].kind).toBe('move');
  rt.se.undo();
  expect(rt.el('a').nextElementSibling).toBe(rt.el('d'));
});

it('draws a horizontal insertion line and commits one drop on a sibling', async () => {
  await open();
  const { win, root, se } = rt;
  const destination = row('d');
  destination.getBoundingClientRect = () => ({ left: 0, right: 200, top: 40, bottom: 80, width: 200, height: 40 });
  rt.el('d').getBoundingClientRect = () => ({ left: 0, right: 500, top: 100, bottom: 130, width: 500, height: 30 });
  const panel = root.querySelector('#__devtool-style-panel');
  panel.getBoundingClientRect = () => ({ left: 0, right: 200, top: 0, bottom: 500 });
  const opacity = panel.style.opacity;
  const send = (el, type, clientY) => el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, composed: true, clientY }));
  send(row('a'), 'pointerdown', 10);
  send(destination, 'pointermove', 12);
  expect(panel.style.opacity).toBe(opacity);
  send(destination, 'pointermove', 65);
  expect(panel.style.opacity).toBe('0.15');
  expect(root.querySelector('[data-layout-drop-label]').textContent).toBe('after div#d (last)');
  const line = root.querySelector('[data-layout-insertion]');
  expect(line.style.top).toBe('130px');
  expect(line.style.clipPath).toContain('200px');
  expect(line.style.height).toBe('2px');
  send(destination, 'pointerup', 65);
  expect(panel.style.opacity).toBe(opacity);
  expect(line.isConnected).toBe(false);
  expect(se._historyLength()).toBe(1);
  expect(rt.el('d').nextSibling.dataset.devtoolId).toBe('a');
});

it('keeps Layers visibly pressed after pointer leave', async () => {
  await open();
  const b = rt.root.querySelector('[data-layers-button]');
  b.onmouseleave();
  expect(b.getAttribute('aria-pressed')).toBe('true');
  const tint = b.style.background;
  toggle();
  expect(b.getAttribute('aria-pressed')).toBe('false');
  expect(b.style.background).not.toBe(tint);
});

it('keeps a tinted selection with a primary bar through hover', async () => {
  await open();
  const a = row('a'), b = row('b');
  expect(a.style.borderLeftWidth).toBe('3px');
  expect(a.style.borderLeftColor).not.toBe('transparent');
  expect(a.style.backgroundColor).not.toBe(b.style.backgroundColor);
  for (const r of [a, b]) {
    const before = r.style.backgroundColor;
    r.dispatchEvent(new rt.win.MouseEvent('mouseenter'));
    expect(r.style.backgroundColor).not.toBe(before);
    r.dispatchEvent(new rt.win.MouseEvent('mouseleave'));
    expect(r.style.backgroundColor).toBe(before);
  }
});
