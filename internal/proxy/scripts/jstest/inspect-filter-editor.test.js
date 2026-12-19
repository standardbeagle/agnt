// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { loadModules, moduleOrder, shipped, withLazyEditor } from './load-bundle.js';

let rt;
afterEach(() => rt?.close());

async function boot(css, prop = 'filter', inline = '', load = true) {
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
    q(`[data-property-control="${prop}"] [data-filter-button]`).click();
    if (!win.effects) win.eval(shipped('style-editor-ext-effects.js'));
    win.effects = await se._loadExtension('effects');
    await Promise.resolve();
  };
  if (load) await open();
  const edit = (key, value, event = 'change') => {
    const f = q(`[data-filter-editor] [data-effect-field="${key}"]`);
    f.value = value;
    f.dispatchEvent(new win.Event(event, { bubbles: true }));
  };
  return { win, el, root, q, open, edit, se, change: () => se.getChanges()[0] };
}

it('loads on demand, reports failure and supports retry', async () => {
  const { win, q } = await boot('#a{filter:none}', 'filter', '', false);
  const script = () => win.document.querySelector('script[data-devtool-style-editor-ext="effects"]');
  expect(script()).toBeNull();
  win.console.error = vi.fn();
  win.__devtool_toast = { error: vi.fn() };
  q('[data-filter-button]').click();
  expect(q('[data-filter-button]').textContent).toContain('Loading');
  script().onerror();
  await Promise.resolve();
  expect(win.__devtool_toast.error).toHaveBeenCalled();
  q('[data-filter-button]').click();
  win.eval(shipped('style-editor-ext-effects.js'));
  await Promise.resolve();
  expect(q('[data-filter-add]')).toBeTruthy();
});

it('keeps locked functions and whitespace, toggles and reorders, with exact undo', async () => {
  const t = await boot('#a{filter:url(#soft) blur(2px)}');
  const raw = 'url(#soft)  blur(2px) mystery(1,  2)';
  const api = t.win.effects;
  expect(api.serialise('filter', api.parse('filter', raw))).toBe(raw);
  expect(t.q('[data-filter-editor]').textContent).toContain('Kept as written');
  t.q('[data-filter-toggle]').click();
  expect(t.change().layersOff[0]).toMatchObject({ css: 'blur(2px)', index: 1 });
  t.q('[data-filter-close]').click();
  await t.open();
  t.q('[data-filter-toggle]').click();
  t.q('[data-filter-drag]').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
  expect(t.change().current).toMatch(/^blur\(2px\) url\(#soft\)/);
  t.se.undo();
  t.se.undo();
  expect(t.change().layersOff).toHaveLength(1);
  t.se.undo();
  expect(t.el.style.filter).toBe('');
});

it('previews slider input and commits once from inline, then reads the queued value', async () => {
  const t = await boot('#a{filter:blur(1px)}', 'filter', 'filter:blur(3px)');
  const range = t.q('[data-filter-slider]');
  expect(range.value).toBe('3');
  for (const n of [4, 7]) {
    range.value = n;
    range.dispatchEvent(new t.win.Event('input'));
    expect(t.el.style.filter).toBe('blur(' + n + 'px)');
    expect(t.change()).toBeUndefined();
  }
  range.dispatchEvent(new t.win.Event('change'));
  t.q('[data-filter-close]').click();
  t.el.style.filter = 'blur(7px)';
  await t.open();
  expect(t.q('[data-filter-slider]').value).toBe('7');
  t.se.undo();
  expect(t.el.style.filter).toBe('blur(3px)');
});

it('edits backdrop drop-shadow fields independently', async () => {
  const t = await boot('#a{backdrop-filter:drop-shadow(1px 2px 3px red)}', 'backdrop-filter');
  t.edit('blur', '5px');
  expect(t.change().current).toBe('drop-shadow(1px 2px 5px red)');
});

it('falls back to computed CSS when the rule cannot be read', async () => {
  const t = await boot('#a{filter:blur(8px)}', 'filter', '', false);
  const sheet = t.win.document.styleSheets[0];
  const rules = sheet.cssRules;
  // Only hide the page rule from Inspect's stylesheet scan.
  const original = t.el.matches.bind(t.el);
  t.el.matches = selector => selector !== '#a' && original(selector);
  await t.open();
  expect(rules.length).toBeGreaterThan(0);
  expect(t.q('[data-filter-slider]').value).toBe('8');
  expect(t.change()).toBeUndefined();
});

it('leaves an unrendered element in the text row with a notice', async () => {
  const t = await boot('#a{filter:blur(8px)}', 'filter', '', false);
  t.el.getClientRects = () => [];
  await t.open();
  const row = t.q('[data-property-control="filter"]');
  expect(row.querySelector('button')).toBeNull();
  expect(row.querySelector('input').value).toBe('blur(8px)');
  expect(t.q('[data-filter-notice]').textContent).toContain('not rendered');
  expect(t.q('[data-filter-editor]')).toBeNull();
});

it('cancels a live preview before closing the dialog on a second Escape', async () => {
  const t = await boot('#a{filter:blur(1px)}');
  const slider = t.q('[data-filter-slider]');
  slider.value = 6;
  slider.dispatchEvent(new t.win.Event('input'));
  const escape = () => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  escape();
  expect(t.el.style.filter).toBe('');
  expect(t.q('[data-filter-editor]')).toBeTruthy();
  escape();
  expect(t.q('[data-filter-editor]')).toBeNull();
  expect(t.se.isOpen()).toBe(true);
});

it('clears off metadata when redoing a toggle on an edited layer', async () => {
  const t = await boot('#a{filter:brightness(1.5)}');
  expect(t.q('[data-filter-slider]').value).toBe('150');
  t.edit('brightness', '120');
  t.q('[data-filter-toggle]').click();
  t.q('[data-filter-toggle]').click();
  t.se.undo();
  expect(t.change().layersOff).toHaveLength(1);
  t.se.redo();
  expect(t.change().layersOff).toBeUndefined();
  expect(t.el.style.filter).toBe('brightness(1.2)');
});

it('keeps disabled functions when undoing an adjustment after Attach', async () => {
  const t = await boot('#a{filter:blur(2px) sepia(30%)}');
  const attached = [];
  t.win.__devtool_indicator = { addAttachment: (_, data) => attached.push(data) };
  t.q('[data-filter-toggle]').click();
  t.edit('sepia', '40');
  t.se.attachStyleEdits();
  expect(attached[0].changes[0].layersOff[0].css).toBe('blur(2px)');
  t.se.undo();
  await t.open();
  expect(t.q('[data-filter-on=false]')).toBeTruthy();
  expect(t.q('[data-filter-field=sepia]').value).toBe('30');
  expect(t.el.style.filter).toBe('sepia(30%)');
  expect(t.se.getChanges()).toMatchObject([{
    kind: 'revert', property: 'filter', original: 'sepia(40%)', current: 'sepia(30%)',
  }]);
  t.q('[data-filter-toggle]').click();
  expect(t.el.style.filter).toBe('blur(2px) sepia(30%)');
});

it('refuses an adjustment when the preview path stops working', async () => {
  const t = await boot('#a{filter:blur(1px)}');
  const read = t.win.getComputedStyle.bind(t.win);
  t.win.getComputedStyle = el => el === t.el ? { getPropertyValue: () => 'blur(1px)' } : read(el);
  t.edit('blur', '4');
  expect(t.q('[data-filter-editor-notice]').textContent).toContain('cannot be previewed');
  expect(t.el.style.filter).toBe('');
  expect(t.change()).toBeUndefined();
});

it('uses a switch and a keyboard accessible grip for each function', async () => {
  const { q } = await boot('#a{filter:blur(1px) blur(2px)}');
  expect(q('[data-filter-drag]').draggable).toBe(true);
  const toggle = () => q('[data-filter-toggle][role=switch]');
  expect(toggle().getAttribute('aria-checked')).toBe('true');
  toggle().click();
  expect(toggle().getAttribute('aria-checked')).toBe('false');
  expect(q('[data-ui-kit=layer-body]').style.display).toBe('none');
});

it('changes an angle unit in the nested menu without closing the filter', async () => {
  const t = await boot('#a{filter:hue-rotate(90deg)}');
  t.q('[data-filter-editor] [data-unit-button]').click();
  t.q('[data-unit-option=turn]').click();
  expect(t.change().current).toBe('hue-rotate(0.25turn)');
  expect(t.q('[data-filter-editor]')).toBeTruthy();
  t.se.undo();
  expect(t.change()).toBeUndefined();
});

it('keeps only the summary in the open filter row and commits CSS from the editor', async () => {
  const t = await boot('#a{filter:saturate(120%) blur(0px)}');
  const row = t.q('[data-property-control="filter"]');
  expect(row.querySelectorAll('button,input')).toHaveLength(1);
  const input = t.q('[data-filter-editor] [data-editor-css] input');
  expect(input.value).toBe('saturate(120%) blur(0px)');
  expect(row.querySelector('button').title).toBe(input.value);
  input.focus();
  input.value = 'blur(4px)';
  input.blur();
  expect(t.el.style.filter).toBe('blur(4px)');
  expect(t.q('[data-compound-summary="filter"]').title).toBe('blur(4px)');
});

it('suggests the first unused filter', async () => {
  const t = await boot('#a{filter:saturate(120%) blur(0px)}');
  expect(t.q('[data-filter-editor] [data-effect-field="function"]').value).toBe('brightness');
});
