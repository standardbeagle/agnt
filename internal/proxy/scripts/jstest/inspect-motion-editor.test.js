// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor } from './load-bundle.js';

let rt;
afterEach(() => rt?.close());

async function boot(css, prop = 'transition', inline = '', load = true) {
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
    q(`[data-property-control="${prop}"] [data-motion-button]`).click();
    if (!win.effects) win.eval(shipped('style-editor-ext-effects.js'));
    win.effects = await se._loadExtension('effects');
    await Promise.resolve();
  };
  if (load) await open();
  const edit = (key, value, event = 'change') => {
    const f = q(`[data-motion-editor] [data-effect-field="${key}"]`);
    f.value = value;
    f.dispatchEvent(new win.Event(event, { bubbles: true }));
  };
  return { win, el, root, q, open, edit, se, change: () => se.getChanges()[0] };
}

it('keeps steps and linear() and changes one shorthand field at a time', async () => {
  const t = await boot('#a{transition:opacity 2s steps(3, end), color 1s linear(0, 1)}');
  t.edit('duration', '40ms');
  expect(t.change()).toMatchObject({ property: 'transition', current: 'opacity 40ms steps(3, end), color 1s linear(0, 1)' });
  t.edit('delay', '-5ms');
  t.se.undo();
  expect(t.el.style.transition).toBe('opacity 40ms steps(3, end), color 1s linear(0, 1)');
  t.se.undo();
  expect(t.el.style.transition).toBe('');
});

it('edits separate longhands without rewriting siblings', async () => {
  const t = await boot('#a{transition-duration:1s;transition-property:opacity}');
  t.edit('duration', '300ms');
  expect(t.change()).toMatchObject({ property: 'transition-duration', current: '300ms' });
  expect(t.el.style.transition).toBe('');
  t.se.undo();
  expect(t.el.style.transitionDuration).toBe('');
});

it('lists keyframes, keeps the unknown name and replays without a class edit', async () => {
  const t = await boot('@keyframes spin{to{opacity:0}} #a{animation:missing 2s infinite}', 'animation');
  const select = t.q('[data-effect-field=name]');
  expect([...select.options].map(o => o.value)).toEqual(['none', 'spin', 'missing']);
  t.edit('name', 'spin');
  t.q('[data-motion-preview]').click();
  expect(t.change().current).toBe('spin 2s infinite');
  expect(t.el.className).toBe('');
  t.se.undo();
  expect(t.change()).toBeUndefined();
});

it('clamps x and allows y overshoot on a curve drag', async () => {
  const t = await boot('#a{transition:opacity 2s cubic-bezier(0, 0, 1, 1)}');
  const mouse = type => new t.win.MouseEvent(type, { clientX: 150, clientY: -20, bubbles: true });
  t.q('[data-motion-curve] circle').dispatchEvent(mouse('mousedown'));
  t.win.document.dispatchEvent(mouse('mousemove'));
  expect(t.change()).toBeUndefined();
  t.win.document.dispatchEvent(mouse('mouseup'));
  expect(t.change().current).toBe('opacity 2s cubic-bezier(1, 1.5, 1, 1)');
  t.se.undo();
  expect(t.el.style.transition).toBe('');
});

it('removes matching entries from longhand lists in one reversible step', async () => {
  const t = await boot('#a{transition-property:opacity, color;transition-duration:2s, 3s}');
  t.q('[data-motion-remove]').click();
  expect(t.se.getChanges().map(c => [c.property, c.current])).toEqual([
    ['transition-property', 'color'], ['transition-duration', '3s'],
  ]);
  t.se.undo();
  expect(t.se.getChanges()).toEqual([]);
  expect(t.el.style.transitionProperty).toBe('');
  expect(t.el.style.transitionDuration).toBe('');
  t.se.redo();
  expect(t.el.style.transitionDuration).toBe('3s');
  expect(t.el.style.transitionProperty).toBe('color');
});

it('shows the matching reduced motion notice and reverts a hover preview on close', async () => {
  const t = await boot('#a{transition:opacity 1s} #a:hover{opacity:.3} @media (prefers-reduced-motion: reduce){#a{color:blue}}', 'transition', '', false);
  t.win.matchMedia = () => ({ matches: true });
  await t.open();
  expect(t.q('[data-motion-editor]').textContent).toContain('prefers-reduced-motion');
  t.q('[data-motion-preview]').click();
  expect(t.el.getAttribute('data-agnt-force-state')).toBe('hover');
  t.q('[data-motion-close]').click();
  expect(t.el.hasAttribute('data-agnt-force-state')).toBe(false);
  expect(t.change()).toBeUndefined();
});

it('keeps shorthand spacing and timing parameters, and reports a missing hover rule', async () => {
  const t = await boot('#a{transition:opacity 1s}');
  const css = 'opacity  200ms ease,   color 2s steps(4, end) -1s';
  const model = t.win.effects.parse('transition', css);
  expect(model[1].fields).toMatchObject({ property: 'color', duration: '2s', delay: '-1s', 'timing-function': 'steps(4, end)' });
  expect(t.win.effects.serialise('transition', model)).toBe(css);
  t.q('[data-motion-preview]').click();
  expect(t.q('[data-motion-editor]').textContent).toContain('nothing to transition between');
});

it('edits animation longhands independently', async () => {
  const t = await boot('#a{animation-name:slide;animation-duration:2s}', 'animation');
  t.edit('iteration-count', 'infinite');
  expect(t.change()).toMatchObject({property: 'animation-iteration-count', current: 'infinite'});
  t.edit('play-state', 'paused');
  t.se.undo();
  expect(t.el.style.animationIterationCount).toBe('infinite');
  expect(t.el.style.animationPlayState).toBe('');
});

it('shows only the timing selector for presets and the matching editor for functions', async () => {
  const t = await boot('#a{transition:opacity 300ms ease-out}');
  const custom = () => t.q('[data-effect-field="timing-function"]');
  expect(custom()).toBeNull();
  t.edit('timing', 'steps');
  expect(custom().value).toBe('steps(2, end)');
  t.edit('timing-function', 'steps(5, start)');
  expect(t.change().current).toBe('opacity 300ms steps(5, start)');
  t.edit('timing', 'linear()');
  expect(custom().value).toBe('linear(0, 1)');
  t.edit('timing', 'cubic-bezier');
  expect(t.q('[data-motion-curve]')).toBeTruthy();
  expect(custom()).toBeNull();
  t.edit('timing', 'linear');
  expect(t.change().current).toBe('opacity 300ms linear');
  expect(t.q('[data-motion-curve]')).toBeNull();
  expect(custom()).toBeNull();
});

it('moves and switches longhand layers with their timing columns', async () => {
  const t = await boot('#a{transition-property:opacity, color;transition-duration:2s, 3s}');
  t.q('[data-motion-drag]').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true }));
  expect(t.el.style.transitionProperty).toBe('color, opacity');
  expect(t.el.style.transitionDuration).toBe('3s, 2s');
  t.q('[data-motion-toggle]').click();
  expect(t.el.style.transitionProperty).toBe('opacity');
  expect(t.el.style.transitionDuration).toBe('2s');
  t.q('[data-motion-close]').click();
  await t.open();
  expect(t.q('[data-motion-on=false]')).toBeTruthy();
  t.q('[data-motion-toggle]').click();
  expect(t.el.style.transitionProperty).toBe('color, opacity');
  expect(t.el.style.transitionDuration).toBe('3s, 2s');
});

it.each(['transition', 'animation'])('opens one %s layer at a time', async prop => {
  const t = await boot('#a{' + prop + ':opacity 1s ease, color 200ms linear}', prop);
  const titles = () => [...t.root.querySelectorAll('[data-motion-layer] > [data-ui-kit=layer-header] > [aria-expanded]')];
  expect(titles()[1].textContent).toBe('color · 200ms linear');
  expect(titles().map(b => b.ariaExpanded)).toEqual(['true','false']);
  titles()[1].click();
  expect(titles().map(b => b.ariaExpanded)).toEqual(['false','true']);
});
