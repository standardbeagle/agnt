// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => rt.close());

it.each([
  ['box-shadow', 'shadow', '0 2px 4px black'],
  ['text-shadow', 'shadow', '1px 2px 3px red'],
  ['background-image', 'gradient', 'linear-gradient(90deg, red, blue)'],
  ['grid-template-columns', 'grid', '100px 1fr'],
  ['grid-template-areas', 'grid-areas', '"a b"', 'grid-areas'],
  ['filter', 'filter', 'blur(2px) saturate(125%) hue-rotate(90deg)', 'effects'],
  ['transform', 'transform', 'rotate(15deg)', 'effects'],
  ['transition', 'motion', 'opacity 2s ease', 'effects'],
  ['animation', 'motion', 'pulse 1s infinite', 'effects'],
  ['font-size', 'unit', '16px'],
])('%s uses shared popover controls', async (property, kind, value, extension) => {
  rt = bootLayout(`<!doctype html><style>#a{display:grid;${property}:${value}}</style><div id="a"><div></div></div>`, false);
  const a = rt.el('a');
  a.getClientRects = () => [{ width: 120, height: 80 }];
  const q = selector => rt.root.querySelector(selector);
  if (extension) rt.win.__devtool_style_editor_ext_src[extension] = '/editor.js';
  rt.se.open(a);
  q(`[data-property-control="${property}"] [data-${kind}-button]`).click();
  if (extension) {
    rt.win.eval(shipped(`style-editor-ext-${extension}.js`));
    await rt.se._loadExtension(extension);
    await Promise.resolve();
  }
  const menu = kind === 'unit';
  const pop = q(menu ? '[data-unit-menu]' : `[data-${kind}-editor]`);
  expect(pop).toBeTruthy();
  const part = name => pop.querySelector(`[data-ui-kit="${name}"]`);
  if (menu) {
    expect(pop.dataset.uiKit).toBe('unit-menu');
    expect(pop.style.maxWidth).toBe('96px');
  } else {
    const row = q(`[data-property-control="${property}"]`);
    expect(row.querySelectorAll('button,input')).toHaveLength(1);
    const css = pop.querySelector('[data-editor-css] input');
    expect(css.getAttribute('aria-label')).toBe(property + ' CSS');
    expect(css.value).toBe(row.querySelector('button').title);
    expect(part('header').style.height).toBe('40px');
    expect(part('toolbar').style.height).toBe('36px');
    expect(part('card')).toBeTruthy();
    expect(part('field').style.height).toBe('28px');
    expect(pop.querySelectorAll('[data-popover-close]')).toHaveLength(1);
  }
  for (const b of pop.querySelectorAll('button')) {
    const size = b.closest('[data-ui-kit=header]') ? 28 : 24;
    for (const axis of ['Width', 'Height']) {
      if (axis === 'Width' && b.closest('[data-ui-kit=segmented]')) {
        expect(b.style.minWidth).toBe('max-content');
        expect(b.style.whiteSpace).toBe('nowrap');
        continue;
      }
      const styles = [b.style[axis.toLowerCase()], b.style['min' + axis]];
      expect(styles.some(s => s.endsWith('px') && parseFloat(s) >= size), b.outerHTML).toBe(true);
    }
  }
  const suffixes = pop.querySelectorAll('[data-ui-kit=suffix]');
  if (kind === 'filter') expect(suffixes).toHaveLength(3);
  for (const suffix of suffixes) {
    const field = suffix.closest('[data-ui-kit=field]');
    const input = field.querySelector('input');
    expect(field.style.alignItems).toBe('baseline');
    expect(suffix.style.fontSize).toBe('12px');
    expect(suffix.style.fontSize).toBe(input.style.fontSize);
    expect(suffix.style.lineHeight).toBe(input.style.lineHeight);
  }
});
