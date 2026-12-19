// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor } from './load-bundle.js';

let rt;
afterEach(() => rt?.close());

async function boot(css, prop = 'transform', inline = '', load = true) {
  const modules = ['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom',
    'toast', 'style-editor-loader', 'style-editor', 'override-store', 'transform'];
  rt = loadModules(withLazyEditor(moduleOrder()).filter(n => modules.includes(n)), {
    html: `<!doctype html><style>${css}</style><div id="a" style="${inline}">Card</div>`,
  });
  expect(rt.errors).toEqual({});
  const win = rt.window, el = win.document.getElementById('a'), root = win.__devtoolGetMountRoot();
  el.getBoundingClientRect = () => ({ left: 20, top: 20, right: 220, bottom: 100, width: 200, height: 80 });
  el.getClientRects = () => [el.getBoundingClientRect()];
  const se = win.__devtool_style_editor;
  win.__devtool_style_editor_ext_src = { effects: '/effects.js', transform3d: '/transform3d.js' };
  se.open(el);
  const q = selector => root.querySelector(selector);
  const open = async () => {
    q(`[data-property-control="${prop}"] [data-transform-button]`).click();
    if (!win.effects) win.eval(shipped('style-editor-ext-transform3d.js'));
    if (!win.effects) win.eval(shipped('style-editor-ext-effects.js'));
    win.effects = await se._loadExtension('effects');
    await Promise.resolve();
  };
  if (load) await open();
  const edit = (key, value, event = 'change') => {
    const f = q(`[data-transform-editor] [data-effect-field="${key}"]`);
    f.value = value;
    f.dispatchEvent(new win.Event(event, { bubbles: true }));
  };
  return { win, el, root, q, open, edit, se, change: () => se.getChanges()[0] };
}

it('keeps units, changes order by drag, and restores disabled layers', async () => {
  const t = await boot('#a{transform:translate(2rem, 30%) rotate(.5turn)}');
  t.edit('x', '3');
  expect(t.change().current).toBe('translate(3rem, 30%) rotate(.5turn)');
  const layers = t.root.querySelectorAll('[data-transform-layer]');
  layers[0].querySelector('[data-transform-drag]').dispatchEvent(new t.win.Event('dragstart'));
  layers[1].dispatchEvent(new t.win.Event('drop'));
  expect(t.change().current).toBe('rotate(.5turn) translate(3rem, 30%)');
  t.q('[data-transform-toggle]').click();
  expect(t.change().layersOff[0].css).toBe('rotate(.5turn)');
  t.se.undo();
  expect(t.el.style.transform).toBe('rotate(.5turn) translate(3rem, 30%)');
  t.se.undo();
  expect(t.el.style.transform).toBe('translate(3rem, 30%) rotate(.5turn)');
});

it.each(['matrix(1,0,0,1,2,3)'])('keeps %s read only', async css => {
  const t = await boot('#a{transform:' + css + '}');
  expect(t.q('[data-transform-decompose]')).toBeTruthy();
  expect(t.q('[data-transform-field]')).toBeNull();
  expect(t.change()).toBeUndefined();
});

it('edits origin with a dot or typed value', async () => {
  const t = await boot('#a{transform-origin:10% 20%}', 'transform-origin');
  expect(t.root.querySelectorAll('[data-transform-origin]')).toHaveLength(9);
  t.q('[data-transform-origin]').click();
  expect(t.change().current).toBe('0% 0%');
  t.edit('origin', '2rem 1px');
  expect(t.change().current).toBe('2rem 1px');
});

it('interleaves a queued move with an adjustment', async () => {
  const t = await boot('#a{transform:none}', 'transform', '', false);
  const store = t.win.__devtool_override_store;
  const oid = store.ensureOID(t.el), props = { transform: 'translate(12px, 0px)' };
  store.upsert(oid, props);
  t.se.queueResize({ element: t.el, oid, kind: 'move', props, before: { transform: 'none' } });
  await t.open();
  t.edit('x', '15');
  expect(t.change()).toMatchObject({ resize: 'move', current: 'translate(15px, 0px)' });
  t.se.undo();
  expect(store.read(oid)).toEqual(props);
  t.se.undo();
  expect(store.read(oid)).toBeNull();
  expect(t.change()).toBeUndefined();
});

it('retains individual rotation units and authored transform whitespace', async () => {
  const t = await boot('#a{rotate:1rad}', 'rotate');
  t.edit('angle', '2');
  expect(t.change()).toMatchObject({property: 'rotate', current: '2rad'});
  const raw = 'translate( 20%,  1rem )   rotate(.25turn)';
  expect(t.win.effects.serialise('transform', t.win.effects.parse('transform', raw))).toBe(raw);
});

it.each([
  ['perspective(50rem)', 'distance', '51', 'perspective(51rem)'],
  ['rotateX(.5turn)', 'angle', '1', 'rotateX(1turn)'],
  ['rotateY(2rad)', 'angle', '3', 'rotateY(3rad)'],
  ['rotateZ(10grad)', 'angle', '15', 'rotateZ(15grad)'],
  ['rotate3d(1, 2, 3, 45deg)', 'z', '4', 'rotate3d(1, 2, 4, 45deg)'],
  ['translateZ(-2em)', 'z', '5', 'translateZ(5em)'],
  ['translate3d(30%, 4vw, 1rem)', 'y', '6', 'translate3d(30%, 6vw, 1rem)'],
  ['scaleZ(2)', 'z', '3', 'scaleZ(3)'],
  ['scale3d(1, 2, 3)', 'y', '4', 'scale3d(1, 4, 3)'],
])('round trips and edits %s', async (css, field, next, expected) => {
  const t = await boot('#a{transform:' + css + '}');
  expect(t.win.effects.serialise('transform', t.win.effects.parse('transform', css))).toBe(css);
  t.edit(field, next);
  expect(t.change().current).toBe(expected);
});

it.each([
  ['matrix(1,0,0,1,2,3)', 'translate(2px, 3px)'],
  ['matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,2,3,4,1)', 'translate3d(2px, 3px, 4px)'],
])('only proposes %s after the page reports an identical matrix', async (matrix, css) => {
  const t = await boot('#a{transform:' + matrix + '}');
  const computed = t.win.getComputedStyle.bind(t.win);
  let exact = false;
  // jsdom returns the function text. Model the browser's resolved matrix
  // independently of the candidate, including a changed value before Apply.
  t.win.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    if (el === t.el && el.style.transform === css) style.transform = exact ? matrix : 'matrix(1,0,0,1,2,3.00001)';
    return style;
  };
  const check = () => t.q('[data-transform-decompose]').click();
  check();
  expect(t.q('[data-transform-editor-notice]').textContent).toMatch(/exactly/);
  expect(t.q('[data-transform-apply]')).toBeNull();
  exact = true;
  check();
  expect(t.el.style.transform).toBe('');
  expect(t.change()).toBeUndefined();
  exact = false;
  t.q('[data-transform-apply]').click();
  expect(t.change()).toBeUndefined();
  exact = true;
  t.q('[data-transform-apply]').click();
  expect(t.change().current).toBe(css);
  t.se.undo();
  expect(t.el.style.transform).toBe('');
});

function dragY(t, end = 'pointerup', shiftKey = false) {
  const event = (type, clientX, clientY) => new t.win.MouseEvent(type, {
    bubbles: true, composed: true, clientX, clientY, shiftKey,
  });
  t.q('[data-rotation-ring=Y]').dispatchEvent(event('pointerdown', 149, 60));
  t.win.document.dispatchEvent(event('pointermove', 140, 90));
  expect(t.q('[data-rotation-angle]').textContent).toMatch(/^rotate/);
  expect(t.change()).toBeUndefined();
  t.win.document.dispatchEvent(event(end, shiftKey ? 145 : 120, shiftKey ? 100 : 122));
}

it('previews multiple moves, cancels, snaps absolute angles and commits a single step', async () => {
  const t = await boot('#a{transform:rotateY(4deg) translateZ(1rem)}');
  expect(parseFloat(t.q('[data-rotation-gizmo]').style.width)).toBeCloseTo(88 * 92 / 82);
  expect(t.q('[data-rotation-gizmo] ellipse[stroke=white]')).toBeTruthy();
  dragY(t, 'pointercancel');
  expect(t.q('[data-rotation-angle]')).toBeNull();
  expect(t.el.style.transform).toBe('');
  dragY(t, 'pointerup', true);
  expect(t.change().current).toBe('rotateY(45deg) translateZ(1rem)');
  t.se.undo();
  expect(t.change()).toBeUndefined();
  expect(t.el.style.transform).toBe('');
  dragY(t);
  expect(t.change().current).toBe('rotateY(94deg) translateZ(1rem)');
});

it('keeps individual rotation units and queues the parent separately', async () => {
  const t = await boot('#a{transform:none;rotate:y .25turn}');
  const parent = t.el.parentElement;
  parent.getClientRects = t.el.getClientRects;
  dragY(t);
  expect(t.change()).toMatchObject({ property:'rotate', current:'y 0.5turn' });
  expect(t.el.style.transform).toBe('');
  t.q('[data-parent-perspective]').click();
  expect(t.se.getChanges(parent)).toMatchObject([{ property:'perspective', current:'800px' }]);
  expect(t.se.attachChanges().changes[0].threeDNote).toMatch(/added perspective: 800px/);
  t.se.undo();
  expect(parent.style.perspective).toBe('');
  expect(t.el.style.rotate).toBe('y 0.5turn');
  expect(t.se.attachChanges().changes[0].threeDNote).not.toMatch(/added/);
});

it('preserves origin depth and refuses a percentage on Z', async () => {
  const t = await boot('#a{transform-origin:10% 20% 2em}', 'transform-origin');
  t.edit('z', '10%');
  expect(t.change()).toBeUndefined();
  t.q('[data-transform-origin]').click();
  expect(t.change().current).toBe('0% 0% 2em');
});

it('attaches the rotation and parent perspective in distinct element blocks', async () => {
  const t = await boot('#a{transform:none}');
  const parent = t.el.parentElement;
  parent.id = 'stage';
  parent.getClientRects = t.el.getClientRects;
  const blocks = [];
  t.win.__devtool_indicator = { addAttachment: (type, data) => blocks.push(data) };
  dragY(t);
  t.q('[data-parent-perspective]').click();
  t.se.attachStyleEdits();
  expect(t.q('[data-rotation-gizmo]')).toBeNull();
  expect(blocks).toHaveLength(2);
  expect(blocks.find(b => b.selector === '#a').changes).toMatchObject([{
    property: 'transform', current: 'rotateY(90deg)',
    threeDNote: 'parent #stage has no perspective; added perspective: 800px on #stage',
  }]);
  expect(blocks.find(b => b.selector === '#stage').changes).toMatchObject([{
    property: 'perspective', current: '800px',
  }]);
});

it('refuses an unrendered parent without queuing anything', async () => {
  const t = await boot('#a{transform:none}');
  t.q('[data-parent-perspective]').click();
  expect(t.q('[data-transform-editor-notice]').textContent).toContain('not rendered');
  expect(t.se.attachChanges()).toBeNull();
});

it('composes an individual X rotation with a Y drag', async () => {
  const t = await boot('#a{transform:none;rotate:x 90deg}');
  dragY(t);
  const [x, y, z, angle] = t.change().current.split(' ');
  expect(Number(x)).toBeCloseTo(1 / Math.sqrt(3));
  expect(Number(y)).toBeCloseTo(1 / Math.sqrt(3));
  expect(Number(z)).toBeCloseTo(-1 / Math.sqrt(3));
  expect(angle).toBe('120deg');
  expect(t.change().property).toBe('rotate');
});

it('leaves singular matrices untouched and explains why', async () => {
  const t = await boot('#a{transform:matrix(0,0,0,0,2,3)}');
  t.q('[data-transform-decompose]').click();
  expect(t.q('[data-transform-editor-notice]').textContent).toContain('singular');
  expect(t.q('[data-transform-apply]')).toBeNull();
  expect(t.change()).toBeUndefined();
});

it('counts only descendants changing containing block and asks in the panel before touching body', async () => {
  const t = await boot('#a{transform:none}');
  const parent = t.el.parentElement;
  parent.getClientRects = t.el.getClientRects;
  parent.insertAdjacentHTML('beforeend', '<div style="position:absolute"></div><div style="position:relative"><i style="position:absolute"></i><i style="position:fixed"></i></div><div style="transform:scale(2)"><i style="position:fixed"></i></div>');
  const confirm = t.win.confirm = vi.fn(() => true);
  t.q('[data-parent-perspective]').click();
  expect(confirm).not.toHaveBeenCalled();
  expect(t.q('[data-transform-editor-notice]').textContent).toMatch(/<body>.*2 positioned descendants.*1 fixed, 1 absolute.*Click again/);
  expect(t.q('[data-parent-perspective]').textContent).toBe('Confirm');
  expect(t.se.getChanges(parent)).toEqual([]);
  // The impact changed, so the next click asks again rather than committing.
  parent.style.position = 'relative';
  t.q('[data-parent-perspective]').click();
  expect(t.q('[data-transform-editor-notice]').textContent).toContain('1 positioned descendant would change containing block (1 fixed, 0 absolute)');
  expect(parent.style.perspective).toBe('');
  t.q('[data-parent-perspective]').click();
  expect(parent.style.perspective).toBe('800px');
});

it('confirms the direct parent even when a nearer transform shields fixed descendants', async () => {
  const t = await boot('#a{transform:none}', 'transform', '', false);
  const parent = t.win.document.body.appendChild(t.win.document.createElement('section'));
  parent.appendChild(t.el);
  parent.getClientRects = t.el.getClientRects;
  t.el.style.transform = 'scale(2)';
  t.el.innerHTML = '<i style="position:fixed"></i>';
  await t.open();
  t.q('[data-parent-perspective]').click();
  // Nothing changes containing block, so no confirmation is needed.
  expect(parent.style.perspective).toBe('800px');
  expect(t.win.document.body.style.perspective).toBe('');
});

it('refuses a perspective count that crosses a shadow boundary', async () => {
  const t = await boot('#a{transform:none}');
  const parent = t.el.parentElement;
  parent.getClientRects = t.el.getClientRects;
  t.el.attachShadow({mode:'open'});
  t.q('[data-parent-perspective]').click();
  expect(t.q('[data-transform-editor-notice]').textContent).toContain('shadow root');
  expect(parent.style.perspective).toBe('');
});
