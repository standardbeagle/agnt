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
  win.__devtool_style_editor_ext_src = { effects: '/effects.js' };
  se.open(el);
  const q = selector => root.querySelector(selector);
  const open = async () => {
    q(`[data-property-control="${prop}"] [data-transform-button]`).click();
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

it.each(['matrix(1,0,0,1,2,3)', 'translate3d(2px,3px,4px)'])('keeps %s read only', async css => {
  const t = await boot('#a{transform:' + css + '}');
  expect(t.q('[data-transform-editor]').textContent).toContain('matrix values are edited in the text row');
  expect(t.q('[data-transform-add]')).toBeNull();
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
