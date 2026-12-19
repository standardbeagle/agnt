// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => rt.close());

async function openEditor(property, kind, value, extension) {
  rt = bootLayout(`<!doctype html><style>#a{display:grid;${property}:${value}}</style><div id="a"><div></div></div>`, false);
  const a = rt.el('a');
  a.getClientRects = () => [{ width: 120, height: 80 }];
  const q = selector => rt.root.querySelector(selector);
  if (extension) rt.win.__devtool_style_editor_ext_src[extension] = '/editor.js';
  // The transform editor delegates its 3D layers to the transform3d extension.
  if (property === 'transform') rt.win.__devtool_style_editor_ext_src.transform3d = '/transform3d.js';
  rt.se.open(a);
  q('#__devtool-style-content').getBoundingClientRect = () => ({left: 20, top: 80, width: 358, height: 500, right:378, bottom:580});
  const trigger = q(`[data-property-control="${property}"] [data-${kind}-button]`);
  trigger.getBoundingClientRect = () => ({left:40, top:90, width:80, height:28, right:120, bottom:118});
  trigger.click();
  if (extension) {
    rt.win.eval(shipped(`style-editor-ext-${extension}.js`));
    await rt.se._loadExtension(extension);
    await Promise.resolve();
    if (property === 'transform') {
      rt.win.eval(shipped('style-editor-ext-transform3d.js'));
      await rt.se._loadExtension('transform3d');
      await Promise.resolve();
      await Promise.resolve();
    }
  }
  return q;
}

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
  const q = await openEditor(property, kind, value, extension);
  const menu = kind === 'unit';
  const pop = q(menu ? '[data-unit-menu]' : `[data-${kind}-editor]`);
  expect(pop).toBeTruthy();
  const part = name => pop.querySelector(`[data-ui-kit="${name}"]`);
  if (menu) {
    expect(pop.dataset.menuMode).toBe('below');
    expect(pop.dataset.uiKit).toBe('unit-menu');
    expect(pop.style.maxWidth).toBe('96px');
  } else {
    const row = q(`[data-property-control="${property}"]`);
    expect(row.querySelectorAll('button,input')).toHaveLength(1);
    const css = pop.querySelector('[data-editor-css] input');
    expect(css.getAttribute('aria-label')).toBe(property + ' CSS');
    expect(css.value).toBe(row.querySelector('button').title);
    expect(part('header').style.height).toBe('40px');
    expect(row.querySelector('button').dataset.compoundSummary).toBe(property);
    expect(row.querySelector('button').textContent.trim()).toBeTruthy();
    expect(pop.dataset.menuMode).toBe('sheet');
    expect([pop.style.left, pop.style.top, pop.style.width, pop.style.height]).toEqual(['20px','80px','358px','500px']);
    expect(part('header').querySelector('[data-popover-close]').hidden).toBe(false);
    expect(pop.querySelector('[data-menu-back]')).toBeNull();
    const body = part('body');
    Object.defineProperties(body, { clientHeight: {value: 100}, scrollHeight: {value: 250} });
    expect(body.style.scrollbarWidth).toBe('thin');
    expect(pop.querySelector('[data-fade-edge=bottom]').style.height).toBe('20px');
    for (const y of [0, 1, 60, 149, 150]) {
      body.scrollTop = y;
      body.dispatchEvent(new rt.win.Event('scroll'));
      expect(pop.querySelector('[data-fade-edge=top]').hidden).toBe(y <= 1);
      expect(pop.querySelector('[data-fade-edge=bottom]').hidden).toBe(y >= 149);
    }
    if (kind === 'grid-areas') {
      expect(css.closest('[data-area-footer]')).toBeTruthy();
      expect(css.parentNode.style.whiteSpace).toBe('nowrap');
      expect(css.style.minWidth).toBe('0px');
    }
    expect(part('toolbar').style.height).toBe('36px');
    if (kind !== 'grid-areas') expect(part('card')).toBeTruthy();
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

it.each([
  ['box-shadow', 'shadow', '0 2px 4px black, 0 8px 24px red', '0px 8px 24px · red'],
  ['background-image', 'gradient', 'linear-gradient(red, blue), radial-gradient(white, black)', 'radial · 2'],
  ['filter', 'filter', 'blur(2px) saturate(125%)', 'saturate(125%)', 'effects'],
  ['transform', 'transform', 'rotate(15deg) scale(2)', 'scale(2)', 'effects']
])('%s expands one card and selects additions', async (prop, kind, value, summary, ext) => {
  const q = await openEditor(prop, kind, value, ext);
  const pop = q('[data-' + kind + '-editor]');
  const selector = kind === 'gradient' ? '[data-gradient-tab]' : '[data-' + kind + '-layer] > [data-ui-kit=layer-header] > [aria-expanded]';
  const labels = () => [...pop.querySelectorAll(selector)];
  function check(index) {
    expect(labels().filter(b => b.getAttribute('aria-expanded') === 'true')).toEqual([labels()[index]]);
    labels().forEach((b, i) => {
      const card = b.closest('[data-ui-kit=card]');
      expect(card.body.style.display === 'none').toBe(i !== index);
      expect(b.style.whiteSpace).toBe('nowrap');
    });
  }
  check(0);
  expect(labels()[1].textContent).toContain(summary);
  labels()[1].click();
  check(1);
  if (kind === 'gradient') {
    const stops = () => [...pop.querySelectorAll('[data-gradient-stop-inspector]')];
    expect(stops()[1].body.style.display).toBe('none');
    stops()[1].label.click();
    expect(stops()[0].body.style.display).toBe('none');
  }
  pop.querySelector('[data-' + kind + '-add]').click();
  check(2);
});
