// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped, stubMoveRects } from './load-bundle.js';

let rt;
afterEach(() => {
  if (rt.se.isOpen()) rt.se.close();
  rt.close();
});

async function open({ moveRects = true } = {}) {
  rt = bootLayout('<body><main id="list"><div id="a">A</div> <!-- gap --><div id="b">B</div></main><section id="target"></section><img id="void"></body>');
  if (moveRects) stubMoveRects(rt.win);
  const { se, el } = rt;
  se.open(el('a'));
  const layout = await se._loadExtension('layout');
  return { ...rt, layout, a: el('a'), b: el('b'), parent: el('list'), next: el('a').nextSibling };
}

it('uses stylesheet order even for React flex lists, including repeated moves', async () => {
  const { win, se, layout, a, b, parent, next } = await open();
  parent.style.display = 'flex';
  for (const [i, node] of [a, b].entries()) {
    node.getBoundingClientRect = () => new win.DOMRect(100 * Number(win.getComputedStyle(node).order || i), 0, 100, 30);
  }
  const original = win.getComputedStyle(a).order;
  parent.__reactFiber$abc = { type: function List() {}, _debugSource: { fileName: 'List.jsx' } };
  layout.move(a, parent, null);
  expect(a.nextSibling).toBe(next);
  expect(a.style.order).toBe('');
  expect(win.getComputedStyle(a).order).toBe('1');
  expect(win.getComputedStyle(b).order).toBe('0');
  expect(se.getChanges()[0]).toMatchObject({ preview: 'order', fixedNote: expect.stringContaining('List.jsx') });
  layout.move(a, parent, b);
  const [first, second] = se.getChanges();
  expect(first.to).toMatchObject({ index: 1, after: '#b', before: '' });
  expect(second.from).toEqual(first.to);
  expect(second.to).toEqual(first.from);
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
  win.document.head.appendChild(win.document.createElement('style')).textContent = 'main > div{order:3}';
  expect(se.authoredSourceFor(a, 'order').selector).toBe('main > div');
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
  stubMoveRects(rt.win);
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

it('prefers the left gutter to a heading above a wide selection', async () => {
  rt = bootLayout('<h2 id="title">Heading</h2><span id="a">Badge</span>');
  stubMoveRects(rt.win);
  rt.el('title').getBoundingClientRect = () => new rt.win.DOMRect(70, 60, 930, 40);
  rt.el('a').getBoundingClientRect = () => new rt.win.DOMRect(70, 100, 930, 16);
  rt.se.open(rt.el('a'));
  const grip = rt.root.querySelector('[data-layout-move-grip]');
  expect(grip.style.top).toBe('100px');
  expect(grip.style.left).toBe('42px');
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
  expect(change.fixedNote).toContain("The preview showed a copy at the new place because React renders this list; move it where the component renders this list (for a list rendered from data, such as .map() or v-for, reorder the data).");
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

it('clears refused moves when the scope changes or Review opens', async () => {
  const {root, se, layout, el, a} = await open();
  const notice = () => root.querySelector('[data-layout-notice]');
  se.editProperty('padding', '20px');
  expect(layout.move(a, el('void'), null)).toBe(false);
  expect(notice()).toBeTruthy();
  se.setScope(':hover');
  expect(notice()).toBeNull();
  se.setScope('base');
  expect(layout.move(a, el('void'), null)).toBe(false);
  expect(notice()).toBeTruthy();
  root.querySelector('#__devtool-style-attach-btn').click();
  expect(notice()).toBeNull();
});

it('keeps late preview failures off a different selection', async () => {
  const {root, se, layout, a, b, parent} = await open();
  parent.__reactFiber$abc = {};
  expect(layout.move(a, parent, null)).toBe(true);
  se.setSelection([b]);
  a.remove();
  await Promise.resolve();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]')).toBeNull();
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

it.each(['original', 'copy', 'list'])('keeps the request on a fast React render removing the %s', async what => {
  const { root, se, el, layout, a, parent } = await open();
  parent.__reactFiber$abc = {};
  layout.move(a, el('target'), null);
  const copy = el('target').firstChild;
  ({ original: a, copy, list: parent })[what].remove();
  await Promise.resolve();
  expect(copy.isConnected).toBe(false);
  expect(a.hasAttribute('data-devtool-move-source')).toBe(false);
  expect(se.getChanges()[0].preview).toBe('copy');
  expect(se._historyLength()).toBe(1);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('still queued');
});

it.each(['list','target'])('retires the copy on sibling changes in %s', async id => {
  const {root,se,el,layout,a} = await open();
  expect(layout.move(a,el('target'),null)).toBe(true);
  await Promise.resolve();
  const copy = el('target').firstChild;
  expect(copy.isConnected).toBe(true);
  const sibling = el(id).appendChild(a.ownerDocument.createTextNode('new'));
  sibling.remove();
  await Promise.resolve();
  expect(copy.isConnected).toBe(false);
  expect(a.hasAttribute('data-devtool-move-source')).toBe(false);
  expect(se.getChanges()[0].preview).toBe('copy');
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('still queued');
});

it.each([true,false])('refuses a custom element before cloning (root %s)', async rootWidget => {
  const {root,se,el,layout,a,win} = await open();
  const widget = a.appendChild(win.document.createElement('my-widget'));
  expect(layout.move(rootWidget ? widget : a,el('target'),null)).toBe(false);
  expect(se.getChanges()).toEqual([]);
  expect(root.querySelector('[data-layout-notice]').textContent).toBe(
    'This element contains <my-widget>, whose own code would run for a preview copy; nothing was queued.');
});

it('CHANGED removes just the earlier move and preserves later undo', async () => {
  const {root,se,layout,a,parent} = await open();
  layout.move(a,parent,null);
  se.editProperty('padding','12px');
  const strip = root.querySelector('[data-changed-strip]');
  expect(strip.firstChild.getAttribute('aria-expanded')).toBe('true');
  expect(strip.textContent).toContain('div#a moved after div#b');
  strip.querySelector('[data-undo-move]').click();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(se.getChanges().map(c => c.property)).toEqual(['padding']);
  se.undo();
  expect(se.getChanges()).toEqual([]);
  expect(se._historyLength()).toBe(0);
});

it('lists both moves and routes the newest row through undo and redo', async () => {
  const {root,se,el,layout,a,parent} = await open();
  const target = el('target');
  target.innerHTML = '<li id="l1">one</li><li id="l3">three</li>';
  layout.move(a,parent,null);
  layout.move(el('l1'),target,null);
  const strip = root.querySelector('[data-changed-strip]');
  expect(strip.firstChild.getAttribute('aria-expanded')).toBe('true');
  const buttons = strip.querySelectorAll('[data-undo-move]');
  expect(buttons).toHaveLength(2);
  expect(buttons[1].parentElement.textContent).toContain('li#l1 moved after li#l3');
  buttons[1].click();
  expect(strip.querySelectorAll('[data-undo-move]')).toHaveLength(1);
  expect(target.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeTruthy();
  se.redo();
  expect(strip.querySelectorAll('[data-undo-move]')).toHaveLength(2);
  expect(target.querySelector('[data-devtool-move-copy]')).toBeTruthy();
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

it('attaches the instruction, warns on undo and queues an exact revert', async () => {
  const { win, root, attached, se, layout, a, parent, next } = await open();
  layout.move(a, parent, null);
  root.querySelector('#__devtool-style-attach-btn').click();
  expect(root.querySelector('[data-review-send]').textContent).toBe('Attach');
  root.querySelector('[data-review-send]').click();
  expect(attached[0].changes[0]).toMatchObject({ kind: 'move', property: 'dom-position', preview: 'copy',
    from: { index: 0, before: '#b' }, to: { index: 1, after: '#b' }, fixedNote: expect.stringContaining('change of document order') });
  win.__devtool_toast = { show: vi.fn() };
  se.undo();
  expect(a.nextSibling).toBe(next);
  const warning = win.__devtool_toast.show.mock.calls.at(-1)[0];
  expect(warning.message).toContain('already attached. Undo left the original attachment unchanged.');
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
  stubMoveRects(rt.win);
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
    expect([n.style.opacity, n.style.pointerEvents]).toEqual(active && i ? ['0.15', 'none'] : initial[i]);
    expect(panel.style.visibility).toBe(active ? 'hidden' : '');
    expect(!!root.querySelector('[data-drag-strip]')).toBe(active);
  });
  const label = () => root.querySelector('[data-layout-drop-label]')?.textContent;
  win.document.elementFromPoint = () => el('b');
  el('b').getBoundingClientRect = () => ({ left: 0, right: 50, top: 50, bottom: 100, width: 50, height: 50 });
  let dim;
  el('a').animate = frames => { dim = frames[0].opacity; return {cancel() { dim = null; }}; };
  pointer(grip(), 'pointerdown', 10);
  pointer(win.document, 'pointermove', 90);
  expect(win.document.querySelector('[data-devtool-style-editor-ext="layout"]')).toBeTruthy();
  win.eval(shipped('style-editor-ext-layout.js'));
  await Promise.resolve();
  expect(root.querySelector('[data-layout-insertion]').style.height).toBe('2px');
  check(true);
  expect(dim).toBe(0.4);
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
  expect(dim).toBeNull();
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

it('anchors the outline, grip, palette, handles and box model to the visible copy', async () => {
  rt = bootLayout('<main id="list"><div id="a">A</div><div>B</div></main>');
  stubMoveRects(rt.win);
  const { win, se, el, root } = rt;
  win.eval(shipped('palette.js'));
  win.eval(shipped('transform.js'));
  win.document.head.appendChild(win.document.createElement('style')).textContent =
    '[data-devtool-move-copy]{width:130px;height:56px}';
  const a = el('a');
  a.getBoundingClientRect = () => new win.DOMRect();
  a.getClientRects = () => [];
  const rect = { left: 80, top: 220, width: 130, height: 56, right: 210, bottom: 276 };
  const getRect = win.Element.prototype.getBoundingClientRect;
  win.Element.prototype.getBoundingClientRect = function() {
    return this.hasAttribute('data-devtool-move-copy') ? rect : getRect.call(this);
  };
  const frame = () => new Promise(resolve => win.requestAnimationFrame(resolve));
  se.open(a);
  root.querySelector('[data-palette-float]').click();
  const layout = await se._loadExtension('layout');
  await frame();
  expect(layout.move(a, el('list'), null)).toBe(true);
  await frame();
  expect(se.getSelection()[0]).toBe(a);
  const style = selector => root.querySelector(selector).style;
  expect(style('[data-selection-outline]').top).toBe('220px');
  expect(style('[data-layout-move-grip]').top).toBe('220px');
  expect(style('#__devtool-palette').left).toBe('80px');
  expect(style('#__devtool-palette').top).toBe('288px');
  expect(style('[data-transform-frame]').width).toBe('130px');
  expect(style('[data-transform-handle=move]').top).toBe('192px');
  expect(root.querySelector('#__devtool-style-panel').textContent).toContain('130 × 56');
  se.undo();
  await frame();
  expect(style('[data-selection-outline]').top).toBe('0px');
  expect(root.querySelector('[data-palette-home] #__devtool-palette')).toBeTruthy();
  expect(style('[data-transform-frame]').width).toBe('0px');
});

it('mirrors inline edits and undo without copying identity or losing preview markers', async () => {
  const { win, se, layout, a, parent } = await open();
  layout.move(a, parent, null);
  const copy = parent.lastChild;
  se.editProperty('padding-left', '17px');
  await Promise.resolve();
  expect(win.getComputedStyle(copy).paddingLeft).toBe('17px');
  expect(a.style.paddingLeft).toBe('17px');
  expect(copy.matches('[data-devtool-move-copy][inert]:not([id])')).toBe(true);
  se.undo();
  await Promise.resolve();
  expect(copy.style.paddingLeft).toBe('');
  a.removeAttribute('style');
  await Promise.resolve();
  expect(copy.hasAttribute('style')).toBe(false);
  se.undo();
  a.style.padding = '5px';
  await Promise.resolve();
  expect(copy.style.paddingLeft).toBe('');
});

it('shares scoped and resize rules but resolves an oid only to the original', async () => {
  const { win, se, layout, a, b, parent } = await open();
  win.eval(shipped('override-store.js'));
  se.setSelection([b]);
  layout.move(b, parent, a);
  const copy = parent.firstChild;
  const store = win.__devtool_override_store;
  const oid = store.ensureOID(b);
  store.upsert(oid, { width: '99px' });
  await Promise.resolve();
  expect(win.getComputedStyle(copy).width).toBe('99px');
  expect(win.__devtool_page.query('[data-devtool-oid="' + oid + '"]')).toBe(b);
  se.setScope(':hover');
  se.editProperty('padding', '12px');
  await Promise.resolve();
  expect(se.getScopedValue(b, ':hover', 'padding')).toBe('12px');
  expect(win.getComputedStyle(copy).paddingLeft).toBe('12px');
  se.setScope('base');
  await Promise.resolve();
  expect(win.getComputedStyle(copy).paddingLeft).not.toBe('12px');
});

it('opens the shadow editor after a move and probes only the visible copy', async () => {
  rt = bootLayout('<main id="list"><div id="a" style="box-shadow:none;color:rgb(10,20,30)">A</div><div>B</div></main>');
  stubMoveRects(rt.win);
  const { win, root, se, el } = rt;
  const a = el('a'), parent = el('list');
  a.getClientRects = () => a.hasAttribute('data-devtool-move-source') ? [] : [{}];
  se.open(a);
  const layout = await se._loadExtension('layout');
  layout.move(a, parent, null);
  const copy = parent.lastChild;
  copy.getClientRects = () => [{ width: 100, height: 60 }];
  const writes = vi.spyOn(a.style, 'setProperty');
  const probes = vi.spyOn(copy.style, 'setProperty');
  function press(node) {
    for (const type of ['mousedown', 'mouseup', 'click']) {
      node.dispatchEvent(new win.MouseEvent(type, { bubbles: true, composed: true, cancelable: true }));
    }
  }
  press(root.querySelector('[data-property-control="box-shadow"] [data-shadow-button]'));
  expect(root.querySelector('[data-shadow-editor]')).toBeTruthy();
  expect(writes).not.toHaveBeenCalled();
  probes.mockClear();
  press(root.querySelector('[data-shadow-add]'));
  expect(probes.mock.calls.some(([name]) => name === 'box-shadow')).toBe(true);
  await Promise.resolve();
  expect(a.style.boxShadow).toContain('0 2px 4px');
  expect(copy.style.boxShadow).toBe(a.style.boxShadow);
  expect(se.getChanges().some(c => c.property === 'box-shadow')).toBe(true);
});

it('rejects a contradictory sibling move while a plain list shows a copy', async () => {
  const { win, se, layout, a, b, parent } = await open();
  const c = parent.appendChild(win.document.createElement('div'));
  c.id = 'c';
  expect(layout.move(a, parent, c)).toBe(true);
  expect(se.getChanges(a)[0].to).toMatchObject({ after: '#b', before: '#c' });
  expect(layout.move(b, parent, null)).toBe(false);
  expect(se.getChanges(b)).toEqual([]);
  expect(se._historyLength()).toBe(1);
});

it('blocks both lists of a copy preview and releases them on undo', async () => {
  const { win, root, se, layout, a, b, parent, el } = await open();
  const dest = el('target');
  dest.innerHTML = '<i></i>';
  const other = win.document.body.appendChild(win.document.createElement('section'));
  other.innerHTML = '<em></em><strong></strong>';
  expect(layout.move(a, dest, null)).toBe(true);
  for (const [node, to] of [[b, other], [a, other], [dest.firstChild, other],
    [other.firstChild, parent], [other.firstChild, dest]]) {
    root.querySelector('[data-layout-notice]')?.remove();
    expect(layout.move(node, to, null)).toBe(false);
    if (node !== a) expect(se.getChanges(node)).toEqual([]);
    expect(root.querySelector('[data-layout-notice]').textContent).toBe(
      'Undo the previous move in this list (or close Inspect after attaching it) to move another element here');
  }
  expect(se._historyLength()).toBe(1);
  expect(layout.move(other.firstChild, other, null)).toBe(true);
  se.undo();
  se.undo();
  expect(layout.move(b, dest, null)).toBe(true);
});

// Supply only the obstacles under test. The move proof's stacked flow
// would put #b at (0, 100) across the left-hand grip candidates.
it('places the layout grip clear of both the round offset and resize handles', async () => {
  const { root, win, se, a } = await open({ moveRects: false });
  a.getBoundingClientRect = () => ({ left: 80, top: 100, right: 100, bottom: 116, width: 20, height: 16 });
  for (const [key, left, top] of [['move', 81, 70], ['w', 67, 101]]) {
    const h = win.document.createElement('div');
    h.dataset.transformHandle = key;
    h.getClientRects = () => [h.getBoundingClientRect()];
    h.getBoundingClientRect = () => ({ left, top, right: left + 18, bottom: top + 18 });
    root.appendChild(h);
  }
  se.setScope('base');
  const grip = root.querySelector('[data-layout-move-grip]');
  expect(grip.style.width).toBe('14px');
  expect(parseFloat(grip.style.left) + 14).toBeLessThan(67);
  expect(grip.style.top).toBe('100px');
});

it('places a small badge grip away from preceding text and clears list markers', async () => {
  const { root, win, se, a } = await open({ moveRects: false });
  a.getBoundingClientRect = () => new win.DOMRect(100, 100, 36, 22);
  a.before('Card one ');
  se.setScope('base');
  const grip = () => root.querySelector('[data-layout-move-grip]').style.left;
  expect(grip()).toBe('146px');
  a.style.display = 'list-item';
  se.setScope('base');
  expect(grip()).toBe('58px');
});

it('scores grip overlap with sampled text and parent siblings', async () => {
  const { win, el, root, se, a } = await open({ moveRects: false });
  a.getBoundingClientRect = () => new win.DOMRect(80, 100, 200, 100);
  el('target').getBoundingClientRect = () => new win.DOMRect(50, 100, 30, 30);
  const text = el('target').appendChild(win.document.createElement('span'));
  text.textContent = 'Heading';
  text.getBoundingClientRect = () => new win.DOMRect(80, 60, 200, 40);
  win.document.elementsFromPoint = (x, y) => y < 100 ? [text] : [];
  se.setScope('base');
  expect(root.querySelector('[data-layout-move-grip]').style.top).toBe('208px');
});

it('refuses copy styles on the root and descendants, counting only matching selectors', async () => {
  const { win, layout, a, parent, root, se } = await open();
  a.innerHTML = '<span id="card">title</span>';
  win.document.head.appendChild(win.document.createElement('style')).textContent =
    '#a .missing, #list span, #card {color:red} #a > span {color:blue}';
  expect(layout.move(a, parent, null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('#card (and 1 more)');
  expect(se._historyLength()).toBe(0);
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
});

it.each(['disabled','enabled','checked','default','required','optional','read-only','read-write','placeholder-shown','indeterminate'])(
  'refuses copy styles on :%s controls', async pseudo => {
    const { win, layout, a, parent, root, se } = await open();
    a.innerHTML = '<input placeholder="x">';
    const input = a.firstChild;
    if (['checked','default','indeterminate'].includes(pseudo)) input.type = 'checkbox';
    if (pseudo === 'indeterminate') input.indeterminate = true;
    if (pseudo === 'checked' || pseudo === 'default') input.defaultChecked = true;
    if (pseudo === 'required') input.required = true;
    if (pseudo === 'read-only') input.readOnly = true;
    win.document.head.appendChild(win.document.createElement('style')).textContent = 'input:' + pseudo + '{color:red}';
    expect(layout.move(a, parent, null)).toBe(false);
    expect(root.querySelector('[data-layout-notice]').textContent).toContain('input:' + pseudo);
    expect(se.getChanges()).toEqual([]);
  });

it.each(['<defs><linearGradient id="paint"/></defs><rect fill="url(#paint)"/>',
  '<path id="icon"/><use href="#icon"/>'])('refuses copy with local SVG references %s', async markup => {
  const { layout, a, parent, root, se } = await open();
  a.innerHTML = '<svg>' + markup + '</svg>';
  expect(layout.move(a, parent, null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('SVG');
  expect(se.getChanges()).toEqual([]);
});

it.each(['grid-row-start','grid-row-end','grid-column-start','grid-column-end','grid-area'])(
  'rejects explicit grid placement before applying order (%s)', async prop => {
    const { win, layout, a, b, parent, root, se } = await open();
    parent.style.display = 'inline-grid';
    (prop.includes('row') ? a : b).style.setProperty(prop, prop === 'grid-area' ? 'main' : '2');
    a.getBoundingClientRect = () => new win.DOMRect(win.getComputedStyle(a).order === '1' ? 100 : 0, 0, 80, 20);
    b.getBoundingClientRect = () => new win.DOMRect(50, 0, 40, 20);
    expect(layout.move(a, parent, null)).toBe(false);
    expect(root.querySelector('[data-layout-notice]').textContent).toContain('grid-row/grid-column');
    expect(se._historyLength()).toBe(0);
  });

it.each(['grid', 'flex'])('restores %s order when neighbours shift together', async display => {
  const { win, layout, a, b, parent, se } = await open();
  parent.style.display = display;
  for (const [i, node] of [a, b].entries()) {
    node.getBoundingClientRect = () => new win.DOMRect(i * 100 + (win.getComputedStyle(a).order === '1' ? 10 : 0), 0, 80, 20);
  }
  expect(layout.move(a, parent, null)).toBe(false);
  expect(win.document.querySelector('[data-devtool="layout-order"]')).toBeNull();
  expect(se.getChanges()).toEqual([]);
  expect(se._historyLength()).toBe(0);
});

it('refuses a flex item that shifts without passing its neighbour', async () => {
  const { win, layout, a, b, parent, se } = await open();
  parent.style.display = 'flex';
  a.getBoundingClientRect = () => new win.DOMRect(win.getComputedStyle(a).order === '1' ? 10 : 0, 0, 80, 20);
  b.getBoundingClientRect = () => new win.DOMRect(100, 0, 80, 20);
  expect(layout.move(a, parent, null)).toBe(false);
  expect(win.document.querySelector('[data-devtool="layout-order"]')).toBeNull();
  expect(se._historyLength()).toBe(0);
});

it('allows an auto-placed grid reorder across rows', async () => {
  const { win, layout, a, b, parent } = await open();
  parent.style.display = 'grid';
  a.style.gridArea = 'auto / auto / auto / auto';
  a.getBoundingClientRect = () => new win.DOMRect(0, win.getComputedStyle(a).order === '1' ? 60 : 0, 80, 20);
  b.getBoundingClientRect = () => new win.DOMRect(0, 30, 80, 20);
  expect(layout.move(a, parent, null)).toBe(true);
});

it('rechecks the root ID on redo without refusing unrelated selectors', async () => {
  const { win, layout, a, parent, root, se } = await open();
  const style = win.document.head.appendChild(win.document.createElement('style'));
  style.textContent = '#list div, #abc, input:disabled { color:red }';
  expect(layout.move(a, parent, null)).toBe(true);
  se.undo();
  style.textContent += '#a { color:blue }';
  se.redo();
  expect(root.querySelector('[data-layout-notice]').textContent).toBe(
    'This element is styled through #a, which the preview copy cannot carry; nothing was queued.');
  expect(se.getChanges()).toEqual([]);
});

it.each([0, 1])('checks sibling order %i before previewing a flex move', async order => {
  const {win, layout, a, b, parent, root, se} = await open();
  parent.style.display = 'flex';
  win.document.head.appendChild(win.document.createElement('style')).textContent = 'main > #b{order:'+order+'}';
  a.getBoundingClientRect = () => new win.DOMRect(win.getComputedStyle(a).order === '1' ? 100 : 0, 0, 80, 20);
  b.getBoundingClientRect = () => new win.DOMRect(50, 0, 40, 20);
  layout.move(a, parent, null);
  if (!order) {
    expect(se.getChanges()[0].preview).toBe('order');
    return;
  }
  expect(root.querySelector('[data-layout-notice]')?.textContent).toContain('already use the CSS order property');
  expect(se.getChanges()).toHaveLength(0);
  expect(win.document.querySelector('[data-devtool="layout-order"]')).toBeNull();
});

it.each(['main div + div', 'main div ~ div', 'main > :not([hidden]) ~ :not([hidden])'])(
  'queues without a preview for sibling selector %s', async selector => {
    const {win,layout,parent,a,root,se,next,attached} = await open();
    const style = win.document.head.appendChild(win.document.createElement('style'));
    style.textContent = selector + '{margin-top:8px}';
    win.__devtool_toast = {show:vi.fn()};
    const notice = "not previewed (the list's sibling rules would style the preview wrongly)";
    expect(layout.move(a,parent,null)).toBe(true);
    expect(a.nextSibling).toBe(next);
    expect(win.document.querySelector('[data-devtool-move-copy],[data-devtool-move-source]')).toBeNull();
    expect(root.querySelector('[data-layout-notice]').textContent).toContain(notice);
    expect(root.querySelector('[data-undo-move]').parentElement.textContent).toContain(notice);
    expect(root.querySelector('#__devtool-style-panel').textContent.split(notice)).toHaveLength(3);
    expect(win.__devtool_toast.show).not.toHaveBeenCalled();
    se.undo();
    expect(root.querySelector('[data-layout-notice]')).toBeNull();
    expect(se.getChanges()).toHaveLength(0);
    se.redo();
    const change = se.attachChanges().changes[0];
    expect(change.preview).toBe('none');
    if (selector === 'main div + div') {
      se.setSelection([parent.lastElementChild]);
      expect(root.querySelector('[data-layout-notice]')).toBeNull();
      root.querySelector('#__devtool-style-attach-btn').click();
      expect(root.querySelector('[data-review-status="not previewed"]').textContent).toContain(notice);
      root.querySelector('[data-review-send]').click();
      expect(attached[0].changes[0].fixedNote).toContain(notice);
      return;
    }
    expect(change.fixedNote).toContain(notice);
    expect(change.fixedNote).not.toContain('showed a copy');
    se.undo();
    style.remove();
    se.redo();
    expect(se.getChanges()[0].preview).toBe('copy');
    expect(se.getChanges()[0].moveLabel).not.toContain(notice);
  });

it.each(['main > div:nth-child(even)', 'section span:only-child'])(
  'refuses copy when a neighbour matches %s', async selector => {
    const {win, layout, el, a, root, se} = await open();
    el('target').innerHTML = '<span></span>';
    a.removeAttribute('id');
    win.document.head.appendChild(win.document.createElement('style')).textContent = selector+'{background:red}';
    expect(layout.move(a, el('target'), null)).toBe(false);
    expect(root.querySelector('[data-layout-notice]').textContent).toContain('depend on element order (e.g. '+selector+')');
    expect(se.getChanges()).toHaveLength(0);
    expect(win.document.querySelector('[data-devtool-move-copy]')).toBeNull();
  });

it.each(['flex','grid'])('refuses %s order when a neighbour matches a structural selector', async display => {
  const {win, layout, parent, a, root, se} = await open();
  parent.style.display = display;
  win.document.head.appendChild(win.document.createElement('style')).textContent = 'main > div:last-child{color:red}';
  expect(layout.move(a, parent, null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('depend on element order (e.g. main > div:last-child)');
  expect(se.getChanges()).toHaveLength(0);
});

it('rebuilds the sanitized copy once per frame and ends a newly unsafe preview', async () => {
  const {win,root,se,layout,a,parent} = await open();
  a.innerHTML = '<span id="child">old</span>';
  layout.move(a,parent,null);
  const frame = () => new Promise(resolve => win.requestAnimationFrame(resolve));
  const copy = () => parent.querySelector('[data-devtool-move-copy]');
  a.firstChild.firstChild.data = 'new';
  await Promise.resolve();
  expect(copy().textContent).toBe('old');
  await frame();
  expect(copy().textContent).toBe('new');
  expect(layout.visualTarget(a)).toBe(copy());
  a.firstChild.setAttribute('title','changed');
  await frame();
  expect(copy().querySelector('[data-devtool-id="child"]').title).toBe('changed');
  a.insertAdjacentHTML('beforeend','<input name="x" id="field">');
  await frame();
  expect(copy().querySelector('input[disabled]:not([name]):not([id])')).toBeTruthy();
  expect(copy().matches('[inert][aria-hidden="true"]:not([data-devtool-move-source])')).toBe(true);
  a.appendChild(win.document.createElement('my-widget'));
  await frame();
  expect(copy()).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('still queued but no longer previewed');
  expect(se.getChanges()[0].preview).toBe('copy');
});

it.each(['source','destination','anchor'])('excludes a stale %s at Attach and retains Undo', async which => {
  const {se,layout,a,b,parent,el,root,attached,win} = await open();
  const target = el('target');
  target.appendChild(win.document.createElement('i'));
  layout.move(a,target,target.firstChild);
  if (which === 'source') parent.replaceChild(b.cloneNode(),b);
  if (which === 'destination') target.appendChild(win.document.createElement('b'));
  if (which === 'anchor') target.prepend('gap');
  await Promise.resolve();
  await se.attachStyleEdits();
  expect(attached).toHaveLength(0);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('Drop it again');
  expect(se.getChanges()).toHaveLength(0);
  expect(se.undo()).toBe(true);
});

it('keeps pre-hide media sizes across rebuilds and retires a copy with new media', async () => {
  const {layout,a,parent,root,win} = await open();
  a.innerHTML = '<video></video><img><canvas></canvas><iframe></iframe>';
  Array.from(a.children).forEach((node,i) => {
    node.getBoundingClientRect = () => a.hasAttribute('data-devtool-move-source') ?
      {width:0,height:0} : {width:100+i,height:50};
  });
  layout.move(a,parent,null);
  a.prepend('updated');
  await new Promise(resolve => win.requestAnimationFrame(resolve));
  expect(parent.lastChild.textContent).toBe('updated');
  expect(Array.from(parent.lastChild.children, n => [n.style.width,n.style.height])).toEqual(
    [0,1,2,3].map(i => [100+i+'px','50px']));
  a.appendChild(win.document.createElement('canvas'));
  await new Promise(resolve => win.requestAnimationFrame(resolve));
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('no longer previewed');
});

it('checks a stale move before observer delivery without losing a valid edit', async () => {
  const {se,layout,a,b,parent,attached,win} = await open();
  se.editProperty('color','red');
  layout.move(a,parent,null);
  b.remove();
  await se.attachStyleEdits();
  expect(attached[0].changes.map(ch => ch.property)).toEqual(['color']);
  win.__devtool_toast = {show:vi.fn()};
  expect(se.undo()).toBe(true);
  expect(win.__devtool_toast.show).not.toHaveBeenCalled();
});

it.each([
  ['.archive .item{display:none}', 'display:none'],
  ['[inert]{visibility:hidden}', 'visibility:hidden'],
  ['[aria-hidden]{opacity:0}', 'opacity:0'],
  ['.archive{opacity:0}', 'an ancestor has opacity:0']
])('rolls back an invisible copy under %s', async (css, reason) => {
  const {win,layout,a,el,se,root} = await open();
  a.className = 'item';
  el('target').className = 'archive';
  win.document.head.appendChild(win.document.createElement('style')).textContent = css;
  expect(layout.move(a,el('target'),null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('copy would not be visible at the drop position because');
  expect(root.querySelector('[data-layout-notice]').textContent).toContain(reason);
  expect(se.getChanges()).toEqual([]);
  expect(a.hasAttribute('data-devtool-move-source')).toBe(false);
  expect(el('target').children).toHaveLength(0);
});

it.each(['zero','before','after','document'])('refuses a copy outside its slot (%s)', async mode => {
  const {win,layout,a,el,root} = await open();
  const target = el('target');
  target.innerHTML = '<div></div><div></div>';
  const insert = target.insertBefore;
  target.insertBefore = function(node,anchor) {
    if (mode === 'zero') node.getClientRects = () => [{width:0,height:1}];
    if (mode === 'before' || mode === 'after') node.getBoundingClientRect = () =>
      new win.DOMRect(0,mode === 'before' ? -100 : 300,80,30);
    return insert.call(this,node,mode === 'document' ? null : anchor);
  };
  expect(layout.move(a,target,target.lastChild)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain(
    mode === 'zero' ? 'non-empty' : mode === 'document' ? 'document neighbours' : 'visual order');
});

it('rechecks visibility on redo and rebuild', async () => {
  const {win,layout,a,parent,se,root} = await open();
  const style = win.document.head.appendChild(win.document.createElement('style'));
  expect(layout.move(a,parent,null)).toBe(true);
  se.undo();
  style.textContent = '[inert]{display:none}';
  se.redo();
  expect(se.getChanges()).toEqual([]);
  style.textContent = '[inert].gone{display:none}';
  expect(layout.move(a,parent,null)).toBe(true);
  a.className = 'gone';
  await new Promise(resolve => win.requestAnimationFrame(resolve));
  expect(parent.querySelector('[inert]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('display:none');
  expect(se.getChanges()).toHaveLength(1);
});

it('preserves media layout and refuses a mismatched placeholder', async () => {
  const {win,layout,a,parent,se,root} = await open();
  a.innerHTML = '<img style="display:inline-block;margin:3px;box-sizing:border-box;flex:2 1 10px;align-self:end;order:2;grid-row-start:3">';
  expect(layout.move(a,parent,null)).toBe(true);
  const box = parent.lastChild.firstChild;
  for (const key of ['display','margin-left','box-sizing','flex-grow','flex-basis','align-self','order','grid-row-start']) {
    expect(box.style.getPropertyValue(key),key).toBe(win.getComputedStyle(a.firstChild).getPropertyValue(key));
  }
  se.undo();
  const original = win.Element.prototype.getBoundingClientRect;
  win.Element.prototype.getBoundingClientRect = function() {
    return this.style?.outline?.includes('dashed') ? new win.DOMRect(0,0,1,1) : original.call(this);
  };
  expect(layout.move(a,parent,null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('preserve its size');
});

it('checks a hidden order preview even when the neighbour crossing succeeded', async () => {
  const {win,layout,a,b,parent,root} = await open();
  parent.style.display = 'flex';
  a.style.opacity = '0';
  a.getBoundingClientRect = () => new win.DOMRect(win.getComputedStyle(a).order === '1' ? 100 : 0,0,40,20);
  b.getBoundingClientRect = () => new win.DOMRect(50,0,40,20);
  expect(layout.move(a,parent,null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('opacity:0');
  expect(win.document.querySelector('[data-devtool="layout-order"]')).toBeNull();
});

it('refuses a copy outside an otherwise empty destination', async () => {
  const {win,layout,a,el,root} = await open();
  el('target').getBoundingClientRect = () => new win.DOMRect(500,500,100,100);
  expect(layout.move(a,el('target'),null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('does not intersect');
});

it('detects an overridden media participation property', async () => {
  const {win,layout,a,parent,root} = await open();
  a.innerHTML = '<img style="order:3">';
  const computed = win.getComputedStyle;
  win.getComputedStyle = (node, pseudo) => {
    const style = computed(node,pseudo);
    if (node.style?.outline?.includes('dashed')) {
      return { getPropertyValue: key => key === 'order' ? '5' : style.getPropertyValue(key) };
    }
    return style;
  };
  expect(layout.move(a,parent,null)).toBe(false);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('preserve order');
});

it.each(['','flex-direction:row-reverse','direction:rtl','flex-wrap:wrap-reverse'])('accepts wrapped rows with %s', async flow => {
  const {win,layout,a,el} = await open();
  const target = el('target');
  target.style.cssText = 'display:flex;flex-wrap:wrap;' + flow;
  target.innerHTML = '<div></div><div></div>';
  // Two items fill the first line; the copy wraps under them.
  const [x, y] = target.children;
  x.getBoundingClientRect = () => new win.DOMRect(0, 0, 80, 30);
  y.getBoundingClientRect = () => new win.DOMRect(90, 0, 80, 30);
  const insert = target.insertBefore;
  target.insertBefore = function(node, anchor) {
    node.getBoundingClientRect = () => new win.DOMRect(0, flow.endsWith('wrap-reverse') ? -40 : 40, 80, 30);
    node.getClientRects = () => [node.getBoundingClientRect()];
    return insert.call(this, node, anchor);
  };
  expect(layout.move(a, target, null)).toBe(true);
});

it('retires the copy when the original becomes visible', async () => {
  const {win,layout,a,parent,root,se} = await open();
  expect(layout.move(a,parent,null)).toBe(true);
  a.removeAttribute('data-devtool-move-source');
  await Promise.resolve();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('original');
  expect(se.getChanges()).toHaveLength(1);
});

it.each(['ancestor','resize','rebuild'])('retires a newly exposed source on %s', async event => {
  const {win,layout,a,b,parent,root} = await open();
  let resize, exposed = false;
  win.ResizeObserver = class {
    constructor(cb) { this.cb = cb; }
    observe(node) { if (node === a) resize = this.cb; }
    disconnect() {}
  };
  const computed = win.getComputedStyle;
  win.getComputedStyle = node => computed(node === a && exposed ? b : node);
  expect(layout.move(a,parent,null)).toBe(true);
  if (event === 'rebuild') {
    a.textContent = 'updated';
    await Promise.resolve();
  }
  exposed = true;
  if (event === 'ancestor') parent.classList.add('visible');
  if (event === 'resize') resize();
  if (event === 'rebuild') await new Promise(resolve => win.requestAnimationFrame(resolve));
  await Promise.resolve();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('original');
});

it('reviews a stale move without draining it, then drops again against replacement nodes', async () => {
  const { root, se, layout, parent, a, b, attached } = await open();
  layout.move(a, parent, null);
  const review = () => root.querySelector('#__devtool-style-attach-btn').click();
  const send = () => root.querySelector('[data-review-send]').click();
  review();
  b.replaceWith(b.cloneNode(true));
  send();
  expect(root.querySelector('[data-review-status=stale]').textContent).toContain('stale, excluded');
  root.querySelector('[data-review-cancel]').click();
  expect(se.getChanges()).toHaveLength(1);
  review();
  send();
  expect(attached).toHaveLength(0);
  const fresh = parent.cloneNode(true);
  parent.replaceWith(fresh);
  root.querySelector('[data-drop-again]').click();
  expect(root.querySelector('[data-drop-again]')).toBeNull();
  expect(se.getChanges(fresh.firstElementChild)[0].to.after).toBe('#b');
  review();
  send();
  expect(attached).toHaveLength(1);
});

it.each(['duplicate','changed text','different list','missing source','missing list'])('explains a refused re-drop with %s', async which => {
  const { root, se, layout, parent, a, b, el } = await open();
  layout.move(a, parent, null);
  parent.appendChild(parent.ownerDocument.createElement('span'));
  await se.attachStyleEdits();
  if (which === 'different list') el('target').append(b);
  if (which === 'missing source') a.remove();
  if (which === 'missing list') parent.remove();
  if (which === 'duplicate') b.replaceWith(b.cloneNode(true), b.cloneNode(true));
  if (which === 'changed text') b.replaceWith(b.cloneNode(false));
  root.querySelector('[data-drop-again]').click();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('Cannot drop again');
  expect(se.getChanges()).toEqual([]);
  expect(root.querySelector('[data-drop-again]')).toBeTruthy();
});

it('reports why an empty target cannot be inferred after a render', async () => {
  const { root, se, layout, a, el } = await open();
  const target = el('target');
  layout.move(a, target, null);
  target.appendChild(target.ownerDocument.createElement('div'));
  await se.attachStyleEdits();
  root.querySelector('[data-drop-again]').click();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('empty target now has children');
  expect(se.getChanges()).toEqual([]);
});

it.each(['id','data-key','href','text'])('excludes a reused list node after its %s changes', async key => {
  const {se,layout,a,parent,attached,root} = await open();
  expect(layout.move(a,parent,null)).toBe(true);
  if (key === 'text') a.firstChild.data = 'Other';
  else a.setAttribute(key,'other');
  await se.attachStyleEdits();
  expect(attached).toHaveLength(0);
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('Drop it again');
});

it('refuses redo when a connected drop neighbour was recycled', async () => {
  const {se,layout,a,b,parent,root} = await open();
  layout.move(a,parent,null);
  se.undo();
  b.dataset.key = 'other';
  se.redo();
  expect(parent.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('Drop again');
  const retry = root.querySelector('[data-drop-again]');
  retry.click();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('another item');
  expect(se.getChanges()).toHaveLength(0);
});

it.each([0.625,1,1.25])('checks media placeholder drift of %s pixels on both axes', async delta => {
  const {layout,a,parent,win} = await open();
  a.innerHTML = '<video></video>';
  a.firstChild.getBoundingClientRect = () => new win.DOMRect(0,0,100.25,50.5);
  const read = win.Element.prototype.getBoundingClientRect;
  win.Element.prototype.getBoundingClientRect = function() {
    return this.style?.outline?.includes('dashed') ? new win.DOMRect(0,0,100.25+delta,50.5-delta) : read.call(this);
  };
  expect(!!layout.move(a,parent,null)).toBe(delta <= 1);
});

it('retires a copy hidden by a destination class change', async () => {
  const {layout,a,el,win,root} = await open();
  win.document.head.appendChild(win.document.createElement('style')).textContent = '.gone {opacity:0}';
  const dest = el('target');
  expect(layout.move(a,dest,null)).toBe(true);
  dest.className = 'gone';
  await Promise.resolve();
  expect(dest.querySelector('[data-devtool-move-copy]')).toBeNull();
  expect(root.querySelector('[data-layout-notice]').textContent).toContain('opacity:0');
});
