// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped, stubMoveRects } from './load-bundle.js';

vi.setConfig({ testTimeout: 30000 });
let t, a, b, messages;
afterEach(() => t?.close());
function boot(style = '') {
  t = bootLayout('<!doctype html><div id="a" style="' + style + '"> A </div><div id="b">B</div><div id="c">C</div><input id="field">', false);
  stubMoveRects(t.win);
  messages = [];
  t.win.__devtool_toast.show = m => messages.push(m.message);
  for (const name of ['text', 'clipboard', 'colour', 'autorepeat']) t.win.eval(shipped('style-editor-ext-' + name + '.js'));
  a = t.el('a');
  b = t.el('b');
  const gcs = t.win.getComputedStyle.bind(t.win);
  t.win.getComputedStyle = (el, pseudo) => pseudo ? Object.assign(t.win.document.createElement('div').style, { content: el.dataset.generated || 'none' }) : gcs(el);
  t.se.open(a);
}
const find = sel => t.root.querySelector(sel);
const tick = () => new Promise(resolve => setTimeout(resolve, 1));
async function dbl(el) {
  el.dispatchEvent(new t.win.MouseEvent('dblclick', { bubbles: true }));
  await tick();
  return find('[data-text-editor]');
}
async function shortcut(code) {
  t.win.dispatchEvent(new t.win.KeyboardEvent('keydown', { code, altKey: true, metaKey: true }));
  await tick();
}
it('preserves the text node, cancels Escape, commits blur and refuses stale nodes', async () => {
  boot();
  const old = a.firstChild;
  let box = await dbl(a);
  box.textContent = 'lost';
  box.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(a.textContent).toBe(' A ');
  expect(t.se.getChanges()).toEqual([]);
  box = await dbl(a);
  box.textContent = '<new>';
  box.dispatchEvent(new t.win.Event('blur'));
  expect(a.firstChild).toBe(old);
  expect(t.se.getChanges()[0]).toMatchObject({ kind: 'text', original: ' A ', current: '<new>' });
  a.textContent = '<new>';
  t.se.undo();
  expect(messages.at(-1)).toContain('replaced');
  expect(a.textContent).toBe('<new>');
  expect(t.se.attachChanges()).toBeNull();
  expect(messages.at(-1)).toContain('replaced');
});
it('explains generated, mixed, input and scoped refusals', async () => {
  boot();
  b.dataset.generated = '"prefix"';
  expect(await dbl(b)).toBeNull();
  expect(messages.at(-1)).toContain('::before');
  delete b.dataset.generated;
  b.appendChild(t.win.document.createElement('i'));
  expect(await dbl(b)).toBeNull();
  expect(messages.at(-1)).toContain('one text node');
  expect(await dbl(t.el('field'))).toBeNull();
  expect(messages.at(-1)).toContain('Form fields');
  t.se.setScope(':hover');
  expect(await dbl(a)).toBeNull();
  expect(messages.at(-1)).toContain('base');
});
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
it('refuses shadow content, incomplete Unicode and replay outside base scope', async () => {
  boot();
  b.attachShadow({mode:'open'});
  expect(await dbl(b)).toBeNull();
  expect(messages.at(-1)).toContain('shadow root');
  const box = await dbl(a);
  box.textContent = '\ud800';
  box.dispatchEvent(new t.win.Event('blur'));
  expect(messages.at(-1)).toContain('Unicode');
  for (const s of ['B', ' A ', 'B']) {
    const input = await dbl(a);
    input.textContent = s;
    input.dispatchEvent(new t.win.Event('blur'));
  }
  expect(t.se.attachChanges().changes.map(c => c.current)).toEqual(['B', ' A ', 'B']);
  t.se.undo();
  t.se.setScope(':hover');
  t.se.redo();
  expect(messages.at(-1)).toContain('base element scope');
  expect(a.textContent).toBe(' A ');
});
it('explains automatic line numbers and keeps the placement untouched', async () => {
  boot('display:grid;grid-template-columns:80px;grid-template-rows:80px');
  t.win.eval(shipped('style-editor-ext-grid-place.js'));
  a.appendChild(b);
  t.se.setSelection([b]);
  // Auto-repeat suppresses Place. Exercise the guard if the page changes
  // the tracks after the button was rendered.
  a.style.gridTemplateColumns = 'repeat(auto-fit, minmax(40px, 1fr))';
  find('[data-grid-place-button=grid-column]').click();
  await tick();
  const sheet = find('[data-grid-place-editor]');
  expect(sheet.textContent).toContain('line numbers width-dependent');
  expect(sheet.querySelector('[data-editor-css] input').disabled).toBe(true);
  expect(t.se.getChanges()).toEqual([]);
});
it('adds an auto repeat and restores the original tracks on undo', async () => {
  boot('display:grid;grid-template-columns:100px');
  find('[data-property-control=grid-template-columns] [data-grid-button]').click();
  find('[data-grid-auto-add]').click();
  await tick();
  expect(t.se.getChanges()[0].current).toBe('100px repeat(auto-fill, minmax(100px, 1fr))');
  expect(find('[data-grid-auto-add]').disabled).toBe(true);
  t.se.undo();
  expect(a.style.gridTemplateColumns).toBe('100px');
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
  find('[data-property-control=grid-template-columns] [data-grid-button]').click();
  const select = find('[data-grid-track-type]');
  select.value = 'Auto repeat';
  select.dispatchEvent(new t.win.Event('change'));
  await tick();
  expect(t.se.getChanges()[0].current).toBe('repeat(auto-fill, minmax(100px, 1fr))');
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
it('rejects formatted text and a node changed while the editor was open', async () => {
  boot();
  const box = await dbl(a);
  const span = box.appendChild(t.win.document.createElement('span'));
  span.textContent = 'marked';
  box.dispatchEvent(new t.win.Event('blur'));
  expect(messages.at(-1)).toContain('formatted content');
  const next = await dbl(a);
  next.textContent = 'changed';
  a.firstChild.data = 'page update';
  next.dispatchEvent(new t.win.Event('blur'));
  expect(messages.at(-1)).toContain('page replaced or changed');
  expect(a.textContent).toBe('page update');
  expect(t.se.getChanges()).toEqual([]);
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

it('describes original text in text edits and subsequent grouped attachments', async () => {
  boot();
  const box = await dbl(a);
  box.textContent = 'Preview';
  box.dispatchEvent(new t.win.Event('blur'));
  find('#__devtool-style-attach-btn').click();
  find('[data-review-send]').click();
  const edit = t.attached[0];
  expect(edit.element.text).toBe('A');
  expect(edit.changes[0].current).toBe('Preview');
  expect(a.textContent).toBe('Preview');
  t.se.setSelection([a, b]);
  t.se.editProperty('opacity', '0.5');
  expect(t.se.attachChanges().elements.map(e => e.text)).toEqual(['A', 'B']);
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
