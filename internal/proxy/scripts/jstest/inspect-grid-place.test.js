// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt, api, tile;
afterEach(() => rt?.close());
const find = sel => rt.root.querySelector(sel);
const pop = () => find('[data-grid-place-editor]');
const field = label => pop().querySelector('[aria-label="' + label + '"]');
function change(label, value) {
  const input = field(label);
  input.value = value;
  input.dispatchEvent(new rt.win.Event('change'));
}
function pointer(target, type, clientX, clientY) {
  target.dispatchEvent(new rt.win.MouseEvent(type, {clientX, clientY, bubbles:true, composed:true, cancelable:true}));
}
function drag(edge, x, y, dx, dy) {
  pointer(find('[data-grid-place-handle="' + edge + '"]'), 'pointerdown', x, y);
  pointer(rt.win.document, 'pointermove', x + dx, y + dy);
  const badge = find('[data-grid-place-badge]').textContent;
  pointer(rt.win.document, 'pointerup', x + dx, y + dy);
  return badge;
}
async function boot(prop = 'grid-column', style = 'grid-column:1 / 2;grid-row:1 / 2') {
  rt = bootLayout(`<!doctype html><div id="grid" style='display:grid;grid-template-columns:[First] 100px [Middle] 100px 100px [Last];grid-template-rows:80px 80px;grid-template-areas:"Hero Hero Hero" ". . ."'>
    <div id="tile" style="${style}"></div><div id="other" style="grid-column:3 / 4;grid-row:1 / 2"></div></div>`, false);
  tile = rt.el('tile');
  for (const [el,width,height] of [[tile,100,80],[rt.el('grid'),300,160]]) {
    el.getBoundingClientRect = () => ({left:0,top:0,width,height,right:width,bottom:height});
    el.getClientRects = () => [el.getBoundingClientRect()];
  }
  rt.se.open(prop ? tile : rt.el('grid'));
  rt.win.eval(shipped('style-editor-ext-grid-place.js'));
  api = await rt.se._loadExtension('grid-place');
  if (!prop) return;
  find('[data-grid-place-button="' + prop + '"]').click();
  await Promise.resolve();
  expect(pop().querySelector('select'), pop().textContent).toBeTruthy();
}

it('reads each authored form and preserves case and span position', async () => {
  await boot();
  for (const [css,mode,parts] of [
    ['auto','Auto',['auto']],['span 2','Span',['span 2']],['2 / span 3','Span',['2','span 3']],
    ['span 2 / -1','Span',['span 2','-1']], ['-3 / -1','Lines',['-3','-1']],
    ['Hero','Named area',['Hero']],['First / Last','Named lines',['First','Last']]
  ]) {
    const m = api.parse(css, mode === 'Named area' ? 'grid-area' : 'grid-column');
    expect(m).toEqual({mode,parts});
    expect(api.serialise(m)).toBe(css);
  }
  for (const bad of ['0','-0','span -1','span 0','1 /','var(--line)','span 2 / span 3']) expect(api.parse(bad)).toBeNull();
  const a = api.tracks('repeat(3, [start] 1fr [end])', 0);
  expect(a.names.start).toEqual([1,2,3]);
  expect(api.range(api.parse('-3 / -1'),a)).toEqual([2,4]);
  expect(api.implicit([0,5],a)).toEqual(['column 0 before line 1','column 4']);
  expect(api.overlap([[1,3],[1,2]],[[3,4],[1,2]])).toBe(false);
});

it('snaps the edge, offers -1 or a whole area, and replaces queued axes reversibly', async () => {
  await boot();
  expect(find('[data-grid-place-overlay]').textContent).toContain('1 / -4 [First]');
  expect(find('[data-grid-place-line=grid-column]').style.top).toBe('calc(100% + 12px)');
  expect(find('[data-grid-place-line=grid-row]').style.left).toBe('calc(100% + 12px)');
  expect(drag('right',100,40,200,0)).toContain('1 / 4');
  expect(tile.style.gridColumn).toBe('1 / 4');
  expect(rt.se.attachChanges().changes[0].tracksNote).toContain('overlaps #other');
  expect(rt.root.querySelectorAll('[data-grid-overlap]')).toHaveLength(2);
  rt.se.undo();
  expect(tile.style.gridColumn).toBe('1 / 2');
  expect(rt.se.getChanges()).toEqual([]);
  rt.se.redo();
  const click = text => [...pop().querySelectorAll('button')].find(b => b.textContent === text).click();
  click('To the end (-1)');
  expect(tile.style.gridColumn).toBe('1 / -1');
  click('Use grid-area: Hero');
  expect(rt.se.getChanges().map(c => [c.property,c.current])).toEqual([['grid-area','Hero']]);
  expect(rt.se.attachChanges().changes[0].tracksNote).toContain('overlaps #other');
  rt.se.undo();
  expect(tile.style.gridColumn).toBe('1 / -1');
  rt.se.redo();
  expect(tile.style.gridArea).toBe('Hero');
});

it('moves both axes in one step, keeping spans', async () => {
  await boot('grid-row','grid-column:1 / span 2;grid-row:1 / 2');
  drag('body',50,40,100,80);
  expect([tile.style.gridColumn,tile.style.gridRow]).toEqual(['2 / span 2','2 / 3']);
  rt.se.undo();
  expect([tile.style.gridColumn,tile.style.gridRow]).toEqual(['1 / span 2','1 / 2']);
  rt.se.redo();
  expect(rt.se.getChanges()).toHaveLength(2);
});

it('refuses implicit placement until explicitly enabled and records the choice', async () => {
  await boot();
  change('End','5');
  expect(pop().textContent).toContain('implicit column 4');
  expect(find('[data-grid-place-badge]').textContent).toContain('Implicit column 4');
  expect(rt.se.getChanges()).toEqual([]);
  pop().querySelector('[role=switch]').click();
  change('End','5');
  expect(rt.se.attachChanges().changes[0]).toMatchObject({current:'1 / 5',tracksNote:expect.stringContaining('allowed implicit column 4')});
});

it('switches modes and never sends a rejected adjustment', async () => {
  await boot();
  change('Mode','Span');
  change('Span','2');
  expect(tile.style.gridColumn).toBe('span 2');
  change('Mode','Auto');
  expect(tile.style.gridColumn).toBe('auto');
  change('Mode','Named lines');
  change('Start','First');
  change('End','Last');
  expect(tile.style.gridColumn).toBe('First / Last');
  tile.getClientRects = () => [];
  change('End','Middle');
  expect(pop().textContent).toContain('visible');
  expect(rt.se.getChanges()[0].current).toBe('First / Last');
});

it.each(['columns','rows'])('explains auto-repeat %s without offering Place', async axis => {
  await boot(null);
  const grid = rt.el('grid');
  rt.win.eval(shipped('style-editor-ext-autorepeat.js'));
  await rt.se._loadExtension('autorepeat');
  grid.style.setProperty('grid-template-' + axis, 'repeat(auto-fit, minmax(80px, 1fr))');
  rt.se.setSelection([grid]);
  rt.win.Range.prototype.getClientRects = () => [];
  find('[data-property-row=grid-template-columns] [data-grid-button]').click();
  expect(find('[data-grid-overlay-notice]').title).toContain('auto-repeat');
  expect(find('[data-grid-overlay] [data-grid-place-button]')).toBeNull();
  rt.se.close();
  rt.se.open(tile);
  expect(find('[data-property-control=grid-column]').title || find('[data-property-control=grid-column] [title*="auto-repeat"]')?.title).toContain('auto-repeat');
  expect(find('[data-grid-place-button]')).toBeNull();
});

it('opens from the parent overlay', async () => {
  // The empty items have no text rectangles in the browser.
  await boot(null);
  rt.win.Range.prototype.getClientRects = () => [];
  find('[data-grid-button]').click();
  find('[data-grid-overlay] [data-grid-place-button]').click();
  await Promise.resolve();
  expect(pop()).toBeTruthy();
});

it('cancels a drag without touching the page or the queue', async () => {
  await boot();
  pointer(find('[data-grid-place-handle="bottom"]'),'pointerdown',50,80);
  pointer(rt.win.document,'pointermove',50,160);
  expect(find('[data-grid-place-badge]').textContent).toContain('grid-row: 1 / 3');
  pointer(rt.win.document,'pointercancel',50,160);
  expect(tile.style.gridRow).toBe('1 / 2');
  expect(rt.se.getChanges()).toEqual([]);
  expect(find('[data-grid-place-badge]')).toBeNull();
});

it('retains partial declarations through a grid-area probe, assignment and undo', async () => {
  await boot('grid-area', 'grid-column-start: 2; color: red');
  expect(tile.style.gridColumnStart).toBe('2');
  change('Named area', 'Hero');
  expect(rt.se.attachChanges().changes[0].current).toBe('Hero');
  rt.se.undo();
  expect(tile.style.gridColumnStart).toBe('2');
  expect(tile.style.color).toBe('red');
});

it('rechecks overlap notes on Attach after moving away on the other axis', async () => {
  await boot();
  drag('right',100,40,200,0);
  drag('body',50,40,0,80);
  const changes = rt.se.attachChanges().changes;
  expect(changes).toHaveLength(2);
  for (const c of changes) expect(c.tracksNote).not.toContain('overlaps');
});

it('refuses a drag when an animation begins on a placement longhand', async () => {
  await boot();
  tile.getAnimations = () => [{playState:'running',transitionProperty:'grid-column-end'}];
  drag('right',100,40,200,0);
  expect(pop().textContent).toContain('animating');
  expect(tile.style.gridColumn).toBe('1 / 2');
  expect(rt.se.getChanges()).toEqual([]);
});

it('keeps a named anchor on a span and the negative end on a line edit', async () => {
  await boot('grid-column','grid-column:First / span 1;grid-row:1 / 2');
  drag('right',100,40,100,0);
  expect(tile.style.gridColumn).toBe('First / span 2');
  change('Mode','Lines');
  change('End','-1');
  drag('left',0,40,100,0);
  expect(tile.style.gridColumn).toBe('2 / -1');
});

it('loads on demand and offers the matching area when the other axis is auto', async () => {
  rt = bootLayout(`<style>#grid {display:grid; grid-template-columns:100px 100px 100px;
    grid-template-rows:80px;grid-template-areas:"Banner Banner Banner"}
    #tile {grid-column:1 / 2}</style><div id="grid"><div id="tile"></div></div>`, false);
  tile = rt.el('tile');
  tile.getBoundingClientRect = () => ({left:0,top:0,right:100,bottom:80,width:100,height:80});
  tile.getClientRects = () => [tile.getBoundingClientRect()];
  rt.win.__devtool_style_editor_ext_src['grid-place'] = '/place.js';
  rt.se.open(tile);
  const script = () => rt.win.document.querySelector('script[data-devtool-style-editor-ext="grid-place"]');
  expect(script()).toBeNull();
  find('[data-grid-place-button="grid-column"]').click();
  expect(script().src).toContain('/place.js');
  rt.win.eval(shipped('style-editor-ext-grid-place.js'));
  await rt.se._loadExtension('grid-place');
  drag('right',100,40,200,0);
  expect(pop().textContent).toContain('Use grid-area: Banner');
  expect(rt.se.attachChanges().changes[0].current).toBe('1 / 4');
});

it('offers line numbers without silently replacing an authored named area', async () => {
  await boot('grid-area','grid-area: Hero');
  expect(field('Named area').value).toBe('Hero');
  drag('right',300,40,-100,0);
  expect(pop().textContent).toContain('Choose Lines');
  expect(rt.se.getChanges()).toEqual([]);
});

it('counts repeated names from either end and named spans from the opposite line', async () => {
  await boot();
  const axis = api.tracks('repeat(3, [col] 1fr 1fr) [col]', 0);
  for (const [css, expected] of [
    ['col 2 / col -1', [3,7]], ['-2 col / 7', [5,7]],
    ['2 / span 2 col', [2,5]], ['2 / span col 2', [2,5]],
    ['span col / 5', [3,5]], ['span col 2 / 6', [3,6]]
  ]) {
    const parsed = api.parse(css);
    expect(api.serialise(parsed)).toBe(css);
    expect(api.range(parsed,axis)).toEqual(expected);
  }
  for (const css of ['span col 0','span -2 col','col col','col 0']) expect(api.parse(css)).toBeNull();
  for (const css of ['col 5 / 7','2 / span missing','span col / 1','span col']) {
    expect(api.range(api.parse(css),axis).every(Number.isNaN)).toBe(true);
  }
});

it('refuses an unavailable named span instead of changing it to a numeric span', async () => {
  await boot('grid-column','grid-column:1 / span Last;grid-row:1 / 2');
  expect(field('Span').value).toBe('1');
  change('Span','2');
  expect(pop().textContent).toContain('Choose a line defined on the parent grid');
  expect(drag('right',100,40,100,0)).toContain('No matching named line');
  expect(rt.se.getChanges()).toEqual([]);
});

it('routes CSS footer edits through placement validation', async () => {
  await boot();
  const input = pop().querySelector('[data-editor-css] input');
  expect(input.value).toBe('1 / 2');
  expect(input.getAttribute('aria-label')).toBe('grid-column CSS');
  expect(find('[data-grid-place-handle=left]').style.left).toBe('-10px');
  expect(find('[data-grid-place-handle=top]').style.height).toBe('6px');
  for (const value of ['', '0 / 1']) {
    input.value = value;
    input.dispatchEvent(new rt.win.Event('change'));
    expect(pop().querySelector('[role=alert]').textContent).toMatch(value ? /nonzero/ : /Enter a grid/);
    expect(rt.se.getChanges()).toHaveLength(0);
  }
  input.value = '1 / 3';
  input.dispatchEvent(new rt.win.Event('change'));
  expect(rt.se.getChanges()[0].current).toBe('1 / 3');
});
