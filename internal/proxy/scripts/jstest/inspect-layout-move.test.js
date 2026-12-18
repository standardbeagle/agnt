// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => {
  if (rt.se.isOpen()) rt.se.close();
  rt.close();
});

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

it('omits the unrelated order rule from a layout move', async () => {
  const { win, se, layout, a, parent } = await open();
  win.document.head.appendChild(win.document.createElement('style')).textContent = '#a{order:3}';
  expect(se.authoredSourceFor(a, 'order').selector).toBe('#a');
  layout.move(a, parent, null);
  expect(se.attachChanges().changes[0]).toMatchObject({property:'dom-position', source:null});
});

it('previews a plain list with a copy and leaves the original in place', async () => {
  const { root, el, se, layout, a, parent, next } = await open();
  layout.move(a, parent, null);
  expect(se.getChanges()[0]).toMatchObject({ preview: 'copy', fixedNote: expect.stringContaining(
    'The preview showed a copy at the new place; the page itself was not rearranged.') });
  expect(parent.lastChild.dataset.devtoolId).toBe('a');
  expect(a.nextSibling).toBe(next);
  se.undo();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  se.redo();
  expect(parent.lastChild.dataset.devtoolId).toBe('a');
  [...root.querySelectorAll('button')].find(b => b.textContent === 'Reset All').click();
  expect(a.nextSibling).toBe(next);
  expect(se.getChanges()).toEqual([]);
  layout.move(a, el('target'), null);
  expect(el('target').firstChild.dataset.devtoolId).toBe('a');
  se.close();
  expect(el('target').firstChild).toBeNull();
  expect(a.nextSibling).toBe(next);
});

it('isolates form controls, id references and media in a copy', async () => {
  const { win, layout, a, parent } = await open();
  parent.__vue__ = {};
  a.innerHTML = '<form id="f"><label for="x" aria-controls="x">X</label>' +
    '<input id="x" name="x" form="f" autofocus list="choices" aria-labelledby="a" aria-describedby="a">' +
    '<input type="radio" name="r" checked><fieldset name="g"><select name="s"></select>' +
    '<textarea name="t"></textarea><button name="b"></button></fieldset></form>' +
    '<iframe></iframe><video></video><audio></audio><object></object><embed><canvas></canvas>';
  const media = 'iframe,video,audio,object,embed,canvas';
  a.querySelectorAll(media).forEach((node, i) => {
    node.getBoundingClientRect = () => ({ width: 90 + i, height: 50 });
  });
  layout.move(a, parent, null);
  const copy = parent.lastChild;
  expect(copy.querySelector('[name],[form],[autofocus],[for],[list],[aria-labelledby],[aria-describedby],[aria-controls],[id]')).toBeNull();
  const controls = copy.querySelectorAll('input,select,textarea,button,fieldset');
  expect(controls).toHaveLength(6);
  controls.forEach(node => expect(node.disabled).toBe(true));
  expect(copy.querySelector(media)).toBeNull();
  expect(copy.querySelectorAll('div')).toHaveLength(6);
  copy.querySelectorAll('div').forEach((box, i) => {
    expect(box.style.width).toBe(90 + i + 'px');
    expect(box.style.height).toBe('50px');
    expect(box.style.outline).toContain('dashed');
  });
  expect(win.document.getElementById('x').name).toBe('x');
});

it('keeps a copied radio out of the original group and form even at the root', async () => {
  rt = bootLayout('<form id="f"><input id="r" type="radio" name="choice" value="one" checked><span>Next</span></form>');
  const { win, el, se } = rt;
  se.open(el('r'));
  const layout = await se._loadExtension('layout');
  expect(layout.move(el('r'), el('f'), null)).toBe(true);
  const copy = el('f').lastElementChild;
  expect(copy.disabled).toBe(true);
  expect(copy.hasAttribute('name')).toBe(false);
  expect(el('r').checked).toBe(true);
  expect(new win.FormData(el('f')).getAll('choice')).toEqual(['one']);
});

it.each(['destination', 'anchor'])('refuses redo after a change to the %s', async what => {
  const { win, layout, a, el, root, se } = await open();
  const target = el('target');
  target.innerHTML = '<i></i><b></b>';
  const anchor = target.firstChild;
  expect(layout.move(a, target, anchor)).toBe(true);
  se.undo();
  if (what === 'destination') target.lastChild.replaceWith(win.document.createElement('i'));
  else target.prepend(win.document.createComment('gap'));
  se.redo();
  expect(root.querySelector('[data-layout-notice]')?.textContent).toBe('The list changed. Choose the new position again.');
  expect(se.getChanges()).toEqual([]);
  expect(target.querySelector('[data-devtool-move-copy]')).toBeNull();
});

it('puts the grip above the selection when there is room', async () => {
  rt = bootLayout('<span id="a">Badge</span>');
  rt.el('a').getBoundingClientRect = () => ({ top: 100, left: 70, right: 112, bottom: 116, width: 42, height: 16 });
  rt.se.open(rt.el('a'));
  const grip = rt.root.querySelector('[data-layout-move-grip]');
  expect(grip.style.top).toBe('78px');
  expect(grip.style.left).toBe('70px');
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
  expect(attached[0].changes[0]).toMatchObject({ kind: 'move', property: 'dom-position', preview: 'copy',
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
  const panel = root.querySelector('#__devtool-style-panel');
  const palette = win.document.createElement('div');
  palette.id = '__devtool-palette';
  palette.style.opacity = '0.9';
  palette.style.pointerEvents = 'auto';
  root.appendChild(palette);
  const initial = [panel, palette].map(n => [n.style.opacity, n.style.pointerEvents]);
  const check = active => [panel, palette].forEach((n, i) => {
    expect([n.style.opacity, n.style.pointerEvents]).toEqual(active ? ['0.15', 'none'] : initial[i]);
  });
  const label = () => root.querySelector('[data-layout-drop-label]')?.textContent;
  win.document.elementFromPoint = () => el('b');
  el('b').getBoundingClientRect = () => ({ left: 0, right: 50, top: 50, bottom: 100, width: 50, height: 50 });
  pointer(grip(), 'pointerdown', 10);
  pointer(win.document, 'pointermove', 90);
  expect(win.document.querySelector('[data-devtool-style-editor-ext="layout"]')).toBeTruthy();
  win.eval(shipped('style-editor-ext-layout.js'));
  await Promise.resolve();
  expect(root.querySelector('[data-layout-insertion]').style.height).toBe('2px');
  check(true);
  expect(label()).toBe('after div#b (last)');
  pointer(win.document, 'pointermove', 60);
  expect(label()).toBe('before div#b');
  win.document.elementFromPoint = () => el('a').parentNode;
  pointer(win.document, 'pointermove', 80);
  expect(label()).toBe('into main');
  win.document.elementFromPoint = () => el('b');
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  pointer(win.document, 'pointerup', 90);
  expect(root.querySelector('[data-layout-insertion]')).toBeNull();
  check(false);
  expect(label()).toBeUndefined();
  expect(se.isOpen()).toBe(true);
  expect(se.getChanges()).toEqual([]);
  pointer(grip(), 'pointerdown', 10);
  pointer(win.document, 'pointermove', 90);
  pointer(win.document, 'pointerup', 90);
  await Promise.resolve();
  check(false);
  expect(label()).toBeUndefined();
  expect(el('b').nextSibling.dataset.devtoolId).toBe('a');
  expect(se.getChanges()).toHaveLength(1);
});
