// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped, stubMoveRects, wait } from './load-bundle.js';

vi.setConfig({ testTimeout: 30000 });
let t, a, b, messages;
afterEach(() => t?.close());
function boot(style = '') {
  t = bootLayout('<!doctype html><div id="a" style="' + style + '"> A </div><div id="b">B</div><div id="c">C</div><input id="field">', false);
  stubMoveRects(t.win);
  messages = [];
  t.win.__devtool_toast.show = m => messages.push(m.message);
  for (const name of ['clipboard', 'colour', 'autorepeat']) t.win.eval(shipped('style-editor-ext-' + name + '.js'));
  a = t.el('a');
  b = t.el('b');
  const gcs = t.win.getComputedStyle.bind(t.win);
  t.win.getComputedStyle = (el, pseudo) => pseudo ? Object.assign(t.win.document.createElement('div').style, { content: el.dataset.generated || 'none' }) : gcs(el);
  t.se.open(a);
}
const find = sel => t.root.querySelector(sel);
const tick = () => wait(1);
async function shortcut(code) {
  t.win.dispatchEvent(new t.win.KeyboardEvent('keydown', { code, altKey: true, metaKey: true }));
  await tick();
}
it('copies changed properties, pastes into hover on several targets and undoes in one step', async () => {
  boot();
  t.se.editProperty('padding', '10px');
  t.se.editProperty('opacity', '0.6');
  await shortcut('KeyC');
  t.se.setSelection([b, t.el('c')]);
  t.se.setScope(':hover');
  await shortcut('KeyV');
  for (const el of [b, t.el('c')]) {
    expect(t.se.getChanges(el).map(c => [c.property, c.scope])).toEqual([['padding', ':hover'], ['opacity', ':hover']]);
  }
  t.se.undo();
  expect(t.se.getChanges(b)).toEqual([]);
  expect(t.se.getChanges(t.el('c'))).toEqual([]);
  t.se.redo();
  expect(t.se.getChanges(b)).toHaveLength(2);
  expect(t.se.getChanges(t.el('c'))).toHaveLength(2);
});
it('copies checklist values and refuses the whole paste with a list', async () => {
  boot('display:grid;grid-template-columns:100px;opacity:0.5');
  find('[data-style-overflow]').click();
  find('[data-style-clipboard=Copy]').click();
  await tick();
  for (const p of ['grid-template-columns', 'opacity']) find('[data-copy-sheet] input[value="' + p + '"]').checked = true;
  find('[data-copy-sheet] [data-ui-kit=toolbar] button').click();
  t.se.setSelection([b]);
  find('[data-style-overflow]').click();
  find('[data-style-clipboard=Paste]').click();
  await tick();
  expect(messages.at(-1)).toContain('grid-template-columns: requires a grid');
  expect(t.se.getChanges(b)).toEqual([]);
  b.style.display = 'grid';
  await shortcut('KeyV');
  expect(b.style.opacity).toBe('0.5');
  t.se.undo();
  expect(b.style.opacity).toBe('');
});
async function mix() {
  find('[data-property-control=color] [data-colour-models]').click();
  await tick();
  return find('[data-colour-editor]');
}
function slide(name, value) {
  const slider = find('input[type=range][aria-label="' + name + '"]');
  slider.value = String(value);
  slider.dispatchEvent(new t.win.Event('input'));
}
it('retains OKLCH through gamut clamp and HSL editing', async () => {
  boot('color:oklch(60% 0.1 40);background-color:white');
  const sheet = await mix();
  slide('OKLCH C', 0.45);
  expect(sheet.textContent).toContain('Outside sRGB');
  expect(t.se.getChanges()[0].current).toBe('oklch(0.6 0.45 40)');
  const click = label => [...sheet.querySelectorAll('button')].find(x => x.textContent === label).click();
  click('HSL');
  expect(messages.at(-1)).toContain('Clamp');
  click('Clamp to sRGB');
  expect(sheet.textContent).not.toContain('Outside sRGB');
  click('HSL');
  slide('HSL H', 120);
  expect(t.se.getChanges()[0].current).toMatch(/^oklch\(/);
});
it('reports WCAG thresholds, preserves HSL and withholds uncertain contrast', async () => {
  boot('color:hsl(0, 0%, 0%);background-color:white;font-size:19px;font-weight:700');
  await mix();
  expect(find('[data-contrast]').textContent).toContain('21.00:1');
  slide('HSL L', 50);
  expect(t.se.getChanges()[0].current).toMatch(/^hsl\(/);
  expect(find('[data-contrast]').textContent).toContain('AA ✓ · AAA ×');
  a.style.fontWeight = '400';
  slide('HSL L', 51);
  expect(find('[data-contrast]').textContent).toContain('AA ×');
  a.style.backgroundImage = 'linear-gradient(red, blue)';
  slide('HSL L', 52);
  expect(find('[data-contrast]').textContent).toBe('unknown background');
  a.style.backgroundImage = 'none';
  a.style.backgroundColor = 'rgba(0,0,0,0.5)';
  slide('HSL L', 53);
  expect(find('[data-contrast]').textContent).toBe('unknown background');
});
it('rejects named and multi-track auto repeats and invalid minmax bounds', async () => {
  boot();
  const api = await t.se._loadExtension('autorepeat');
  const model = {items:[api.create()]};
  const item = model.items[0];
  item.tracks[0].names = ['start'];
  expect(api.reason(model)).toContain('line names');
  item.tracks[0].names = [];
  item.trailingNames = ['end'];
  expect(api.reason(model)).toContain('line names');
  item.trailingNames = [];
  item.tracks.push(item.tracks[0]);
  expect(api.reason(model)).toContain('one minmax');
  item.tracks.pop();
  item.tracks[0].track.min = {type:'auto'};
  expect(api.reason(model)).toContain('fixed length');
  model.items = [api.create(), api.create()];
  expect(api.reason(model)).toContain('Only one');
});
it('checks box requirements, values, priorities and overlap before pasting', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  for (const [property, value, reason] of [
    ['opacity', 'var(--x)', 'source computed value unavailable'], ['opacity', 'bad', 'unsupported CSS'],
    ['grid-column-start', '2', 'grid item'], ['flex-direction', 'row', 'flex container'],
    ['flex-grow', '1', 'flex item'], ['order', '2', 'flex or grid item'],
    ['align-items', 'center', 'flex or grid container'], ['gap', '2px', 'flex or grid container'],
    ['top', '1px', 'positioning']
  ]) {
    messages.length = 0;
    api.paste([{property, value}]);
    expect(messages.at(-1), property).toContain(reason);
  }
  a.style.display = 'inline';
  api.paste([{property:'width', value:'1px'}]);
  expect(messages.at(-1)).toContain('block or atomic');
  a.style.display = 'none';
  api.paste([{property:'opacity', value:'0.5'}]);
  expect(messages.at(-1)).toContain('no HTML box');
  a.style.display = 'block';
  a.style.setProperty('opacity', '1', 'important');
  api.paste([{property:'opacity', value:'0.5'}]);
  expect(messages.at(-1)).toContain('important');
  a.style.paddingLeft = '2px';
  api.paste([{property:'padding', value:'4px'}]);
  expect(messages.at(-1)).toContain('partial');
  api.paste([{property:'padding', value:'4px'}, {property:'padding-left', value:'8px'}]);
  expect(messages.at(-1)).toContain('longhand');
  expect(t.se.getChanges()).toEqual([]);
});
it('keeps Hex/RGB edits pending until an out-of-gamut OKLCH is clamped', async () => {
  boot('color:#123456;background:white');
  const sheet = await mix();
  const click = label => [...sheet.querySelectorAll('button')].find(x => x.textContent === label).click();
  click('OKLCH');
  slide('OKLCH C', 0.5);
  expect(t.se.getChanges()).toEqual([]);
  expect(sheet.textContent).toContain('clamp before applying');
  click('Clamp to sRGB');
  expect(t.se.getChanges()[0].current).toMatch(/^#/);
});
it('preserves exact auto-repeat tokens and refuses flexible siblings', async () => {
  boot('display:grid;grid-template-columns:1fr');
  const api = await t.se._loadExtension('autorepeat');
  const raw = 'repeat( auto-fill,minmax(10.00rem , 1fr) )';
  const model = t.se._css.parseTrackList(raw);
  expect(api.emit(model, raw)).toBe(raw);
  model.items[0].count = 'auto-fit';
  expect(api.emit(model, raw)).toBe(raw.replace('fill', 'fit'));
  model.items.push({kind:'track', names:[], track:{type:'fr', value:1, unit:'fr'}});
  expect(api.reason(model)).toContain('beside');
});
it('rejects an empty clipboard, multiple sources and stale copy sheets', async () => {
  boot('opacity:0.5');
  const api = await t.se._loadExtension('clipboard');
  api.paste();
  expect(messages.at(-1)).toContain('Copy styles first');
  api.choose();
  const submit = find('[data-copy-sheet] [data-ui-kit=toolbar] button');
  submit.click();
  expect(messages.at(-1)).toContain('at least one');
  find('[data-copy-sheet] input[value=opacity]').checked = true;
  t.se.setSelection([b]);
  submit.click();
  expect(messages.at(-1)).toContain('Source selection');
  t.se.setSelection([a,b]);
  api.copy();
  expect(messages.at(-1)).toContain('one source');
  t.se.setSelection([a]);
  t.se.setScope('::before');
  api.choose();
  expect(find('[data-copy-sheet]')).toBeTruthy();
});
it('rejects impossible RGB inputs and withholds contrast through opacity', async () => {
  boot('color:rgb(0,0,0);background-color:white');
  const pop = await mix();
  const field = pop.querySelector('input[type=number]');
  field.value = '265';
  field.dispatchEvent(new t.win.Event('change'));
  expect(messages.at(-1)).toContain('between');
  field.value = '8.2';
  field.dispatchEvent(new t.win.Event('change'));
  expect(messages.at(-1)).toContain('whole numbers');
  expect(t.se.getChanges()).toEqual([]);
  a.parentNode.style.opacity = '0.5';
  slide('Hex/RGB R', 50);
  expect(find('[data-contrast]').textContent).toBe('unknown background');
  expect(t.se.getChanges()[0].current).toBe('rgb(50, 0, 0)');
});
it('preserves the alpha channel and HSLA function', async () => {
  boot('color:hsla(90, 50%, 40%, 0.5);background:white');
  await mix();
  slide('HSL H', 180);
  expect(t.se.getChanges()[0].current).toBe('hsla(180, 50%, 40%, 0.5)');
  expect(find('[data-contrast]').textContent).toBe('unknown background');
});
it('refuses compound values without guessing their colour', async () => {
  boot('color:var(--brand, red)');
  const api = await t.se._loadExtension('colour');
  api.open(find('[data-style-clipboard=Copy]'), 'color', () => {});
  expect(messages.at(-1)).toContain('Cannot represent');
  t.se.setSelection([a,b]);
  api.open(find('[data-style-clipboard=Copy]'), 'color', () => {});
  expect(messages.at(-1)).toContain('one element');
});

it('keeps colour rows compact and contrast in the scrolling stack in every model', async () => {
  boot('color:rgb(128, 128, 128);background-color:white');
  const sheet = await mix();
  for (const model of ['Hex/RGB', 'HSL', 'OKLCH']) {
    [...sheet.querySelectorAll('button')].find(x => x.textContent === model).click();
    const body = sheet.querySelector('[data-popover-scroll]');
    const rows = [...body.querySelectorAll('[data-ui-kit=slider-field]')];
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.style.flexGrow).toBe('0');
      expect(row.style.height).toBe('28px');
    }
    expect(body.style.gap).toBe('8px');
    expect(rows[3].nextElementSibling).toBe(sheet.querySelector('[data-contrast]'));
  }
});

it('compares authored values with the pre-preview rendering and retains media differences', () => {
  boot('display:grid;width:720px;gap:12px;--min:150px;grid-template-columns:repeat(auto-fill, minmax(var(--min), 1fr));background-color:white;padding:1rem;font-size:20px');
  const style = t.win.document.createElement('style');
  style.textContent = '#a { margin-left:1rem } @media (min-width: 800px) { #a { margin-left:24px } }';
  t.win.document.head.appendChild(style);
  const read = t.win.getComputedStyle;
  // jsdom has no grid layout, rem resolution or media cascade.
  t.win.getComputedStyle = (el, pseudo) => {
    const css = read(el, pseudo);
    if (pseudo) return css;
    const get = css.getPropertyValue.bind(css);
    css.getPropertyValue = prop => {
      const value = get(prop);
      if (prop === 'margin-left' && el === a && !el.style.marginLeft) return '24px';
      if (value === '1rem') return '16px';
      if (prop === 'grid-template-columns' && css.display === 'grid' && css.width === '720px' &&
          css.columnGap === '12px' && get('--min') === '150px' && value.startsWith('repeat(auto-fill')) {
        return '171px 171px 171px 171px';
      }
      return value;
    };
    return css;
  };
  a.style.columnGap = '12px';
  t.se.editProperty('background-color', '#ede9fe');
  t.se.editProperty('grid-template-columns', '200px 200px');
  t.se.editProperty('padding', '20px');
  t.se.editProperty('margin-left', '32px');
  const changes = Object.fromEntries(t.se.attachChanges().changes.map(c => [c.property, c]));
  for (const [prop, original] of Object.entries({
    'background-color': 'rgb(255, 255, 255)', 'grid-template-columns': '171px 171px 171px 171px', padding: '16px'
  })) {
    expect(changes[prop].original).toBe(original);
    expect(changes[prop].matchesSource, prop).toBe(true);
    expect(changes[prop].renderedAt).toBeUndefined();
  }
  expect(changes['margin-left']).toMatchObject({ source: { value: '1rem' }, original: '24px', renderedAt: t.win.innerWidth + 'px' });
  expect(changes['margin-left'].matchesSource).toBeFalsy();
});

it('reads the pseudo box and reports missing generated layout', () => {
  boot('width:100px;padding:4px');
  const read = t.win.getComputedStyle;
  t.win.getComputedStyle = (el, pseudo) => pseudo === '::before' ?
    Object.assign(t.win.document.createElement('div').style, {content:'"x"',width:'31px',height:'22px',paddingTop:'17px'}) : read(el,pseudo);
  t.se.setScope('::before');
  const box = t.se.renderBoxModel(a);
  expect(box.textContent).toMatch(/::before.*17.*31 × 22/);
  t.se.setScope('::after');
  box.refresh();
  expect(box.textContent).toContain('Box model unavailable for ::after');
  expect(box.lastChild.style.display).toBe('none');
  t.se.setScope('base');
  box.refresh();
  expect(box.textContent).toContain('100 ×');
});

it('round trips authored shorthands, effects, layout and custom property text as a batch', async () => {
  boot();
  const values = {display:'grid', 'grid-template-columns':'20px 30px', gap:'2px', border:'2px solid red',
    'border-radius':'2px 4px', 'background-image':'linear-gradient(red, blue)', 'backdrop-filter':'blur(2px)',
    'clip-path':'circle(10px)', 'mix-blend-mode':'multiply', '--custom':'var(--theme, red)', 'outline':'1px dashed blue'};
  for (const [p,v] of Object.entries(values)) t.se.editProperty(p,v);
  const api = await t.se._loadExtension('clipboard');
  api.copy();
  t.se.setSelection([b]);
  api.paste();
  expect(Object.fromEntries(t.se.getChanges(b).map(c => [c.property,c.current])), messages.at(-1)).toEqual(values);
  t.se.undo();
  expect(b.style.cssText).toBe('');
});

it('checks the source snapshot against each target and restores the exact inline batch', async () => {
  boot();
  a.style.color = 'red';
  b.style.cssText = 'color:blue;letter-spacing:1px';
  const before = b.getAttribute('style');
  t.se.editProperty('border','1px solid currentColor');
  t.se.editProperty('opacity','0.4');
  const api = await t.se._loadExtension('clipboard');
  api.copy();
  a.style.color = 'blue';
  t.se.setSelection([b]);
  api.paste();
  expect(messages.at(-1)).toMatch(/border: target computes/);
  expect(b.getAttribute('style')).toBe(before);
  expect(t.se.getChanges()).toEqual([]);
});

it('refuses grid placement and a missing target pseudo with specific reasons', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  api.paste([{property:'grid-area',value:'1 / 2'}]);
  expect(messages.at(-1)).toContain('grid-area: target is not a grid item');
  t.se.setScope('::before');
  api.paste([{property:'content',value:'"x"'}]);
  expect(messages.at(-1)).toContain('content: target has no ::before');
});

it('refuses inactive queries and keeps the prior scoped preview on mismatch', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  t.se.editProperty('opacity', '0.6');
  api.copy();
  t.se.setSelection([b]);
  t.win.matchMedia = () => ({matches:false});
  t.se.setScope('@media (min-width: 3000px) · :hover');
  api.paste();
  expect(messages.at(-1)).toContain('target query is inactive');
  t.se.setScope(':hover');
  t.se.editProperty('opacity', '0.3');
  const preview = t.win.document.getElementById('__devtool_scoped_edits');
  const before = preview.textContent;
  api.paste([{property:'opacity',value:'0.6',computed:'0.7'}]);
  expect(messages.at(-1)).toContain('target computes');
  expect(preview.textContent).toBe(before);
  expect(t.se.getChanges().map(c => c.current)).toEqual(['0.3']);
});

it('checks unavailable computed values, source conditions and replaced content', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  api.paste([{property:'object-fit', value:'contain', computed:'contain'}]);
  expect(messages.at(-1)).toContain('target has no replaced content');
  t.win.matchMedia = () => ({matches:false});
  t.se.setScope('@media (min-width: 3000px)');
  t.se.editProperty('opacity', '0.6');
  api.copy();
  expect(messages.at(-1)).toContain('outside the active query');
  expect(t.se.getChanges()).toHaveLength(1);
});

it('uses the generated target style and refuses an unreadable computed value', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  a.dataset.generated = '"x"';
  t.se.setScope('::after');
  api.paste([{property:'opacity', value:'0.5',computed:'0.5'}]);
  expect(messages.at(-1)).toContain('opacity: target computed value unavailable');
  expect(t.se.getChanges()).toEqual([]);
});

it('keeps the authored shorthand even if the destination already computes to that value', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  t.se.editProperty('padding','6px');
  api.copy();
  t.win.document.head.appendChild(t.win.document.createElement('style')).textContent = '#b { padding:6px }';
  t.se.setSelection([b]);
  api.paste();
  expect(b.style.padding).toBe('6px');
  expect(t.se.getChanges()).toMatchObject([{property:'padding',current:'6px'}]);
  t.se.undo();
  expect(b.style.padding).toBe('');
});

it('checks paste at the transition endpoint and restores the transition on failure', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  a.style.cssText = 'transition-property:opacity;transition-duration:5s;opacity:0.2';
  const saved = a.getAttribute('style'), read = t.win.getComputedStyle;
  t.win.getComputedStyle = (node,pseudo) => {
    const css = read(node,pseudo);
    if (node === a && a.style.opacity === '0.6' && a.style.transitionProperty !== 'none') {
      const get = css.getPropertyValue.bind(css);
      css.getPropertyValue = k => k === 'opacity' ? '0.2' : get(k);
    }
    return css;
  };
  api.paste([{property:'opacity',value:'0.6',computed:'0.2'}]);
  expect(a.getAttribute('style')).toBe(saved);
  expect(messages.at(-1)).toContain('target computes to 0.6');
  api.paste([{property:'opacity',value:'0.6',computed:'0.6'}]);
  expect(a.style.opacity).toBe('0.6');
  expect(a.style.transitionProperty).toBe('opacity');
});

it('leaves running transitions alone', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  a.getAnimations = () => [{playState:'running', transitionProperty:'opacity'}];
  const list = [{property:'opacity',value:'0.6',computed:'0.6'}];
  api.paste(list);
  expect(messages.at(-1)).toContain('wait for the running');
});

it('refuses a matching but frozen paste result', async () => {
  boot();
  const api = await t.se._loadExtension('clipboard');
  const list = [{property:'opacity',value:'0.6',computed:'0.6'}];
  const read = t.win.getComputedStyle;
  t.win.getComputedStyle = (node,pseudo) => {
    const css = read(node,pseudo), get = css.getPropertyValue.bind(css);
    if (node === a) css.getPropertyValue = k => k === 'opacity' ? '0.6' : get(k);
    return css;
  };
  api.paste(list);
  expect(messages.at(-1)).toContain('could not confirm');
  expect(t.se.getChanges()).toEqual([]);
});

it('edits a mixed heavy property as plain CSS in a shared hover scope', () => {
  boot('transform:rotate(2deg)');
  b.style.transform = 'scale(2)';
  t.se.setSelection([a,b]);
  t.se.setScope(':hover');
  const button = find('[data-redesign-property=transform]');
  const field = button.parentNode.querySelector('textarea');
  expect(field.placeholder).toBe('Mixed');
  field.value = 'rotate(8deg)';
  field.dispatchEvent(new t.win.KeyboardEvent('keydown',{key:'Enter'}));
  for (const el of [a,b]) expect(t.se.getChanges(el)).toMatchObject([{property:'transform',scope:':hover',current:'rotate(8deg)'}]);
  t.se.undo();
  for (const el of [a,b]) expect(t.se.getChanges(el)).toEqual([]);
});

it('folds automatic grid placement even when the item is also a grid', () => {
  boot('display:grid');
  a.parentNode.style.display = 'grid';
  t.se.close();
  t.se.open(a);
  for (const prop of ['grid-column','grid-row','grid-area']) {
    const row = find('[data-property-row="'+prop+'"]');
    expect(row.closest('[data-defaults]'),prop).toBeTruthy();
    expect(row.querySelector('textarea').value).toBe('auto');
  }
});

it('offers one copy choice for a changed shorthand without repeating all its longhands', async () => {
  boot('padding:2px');
  t.se.editProperty('padding','4px');
  (await t.se._loadExtension('clipboard')).choose();
  const boxes = [...find('[data-copy-sheet]').querySelectorAll('input')];
  expect(boxes.find(b=>b.value==='padding').checked).toBe(true);
  expect(boxes.filter(b=>/^padding-/.test(b.value))).toHaveLength(0);
});

it('lists an unedited padding once when copying, and edited sides on their own', async () => {
  boot('padding:2px');
  const list = async () => {
    (await t.se._loadExtension('clipboard')).choose();
    return [...find('[data-copy-sheet]').querySelectorAll('input')].map(b => b.value).filter(v => /^padding/.test(v));
  };
  expect(await list()).toEqual(['padding']);
  t.se.editProperty('padding-top','4px');
  expect(await list()).toEqual(['padding-top','padding-right','padding-bottom','padding-left']);
});

it('lists only authored and edited properties when copying', async () => {
  boot('opacity:0.5');
  (await t.se._loadExtension('clipboard')).choose();
  const boxes = [...find('[data-copy-sheet]').querySelectorAll('input')];
  expect(boxes[0].value).toBe('opacity');
  expect(boxes).toHaveLength(1);
});

it.each(['block','flex','grid'])('filters copy choices for %s containers', async display => {
  boot('display:'+display+';grid-template-columns:1fr;flex-direction:column;gap:5px');
  t.se.editProperty('opacity','0.7');
  (await t.se._loadExtension('clipboard')).choose();
  const offered = p => !!find('[data-copy-sheet] input[value="'+p+'"]');
  expect(offered('opacity')).toBe(true);
  expect.soft(offered('gap')).toBe(display !== 'block');
  expect.soft(offered('grid-template-columns')).toBe(display === 'grid');
  expect(offered('flex-direction')).toBe(display === 'flex');
});
