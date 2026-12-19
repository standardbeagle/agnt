// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped, stubMoveRects } from './load-bundle.js';

let rt;
afterEach(() => rt.close());
const find = sel => rt.root.querySelector(sel);
const pop = () => find('[data-grid-areas-editor]');
const cell = xy => find(`[data-area-cell="${xy}"]`);
const click = text => [...pop().querySelectorAll('button')].find(b => b.textContent === text).click();
const undo = (shiftKey = false) => rt.win.document.dispatchEvent(new rt.win.KeyboardEvent('keydown',
  { key: 'z', ctrlKey: true, shiftKey, bubbles: true, cancelable: true }));
const script = () => rt.win.document.querySelector('script[data-devtool-style-editor-ext="grid-areas"]');
function boot(areas = '"a a" "b b"') {
  rt = bootLayout(`<!doctype html><div id="grid" style='display:grid;grid-template-rows:40px 40px;grid-template-columns:60px 60px;grid-template-areas:${areas}'><div id="one"></div><div id="two"></div></div>`, false);
  const g = rt.el('grid');
  g.getClientRects = () => [{width:120,height:80}];
  rt.win.__devtool_style_editor_ext_src['grid-areas'] = '/areas.js';
  rt.se.open(g);
  return g;
}
async function open(areas) {
  const g = boot(areas);
  find('[data-grid-areas-button]').click();
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
  await rt.se._loadExtension('grid-areas');
  expect(pop().querySelector('input'), pop().textContent).toBeTruthy();
  return g;
}
function event(el, type) {
  el.dispatchEvent(new rt.win.MouseEvent(type, { bubbles: true, composed: true, cancelable: true }));
}

it('loads on the first header click, reports failure and retries from the row', async () => {
  boot();
  expect(script()).toBeNull();
  find('[data-grid-button]').click();
  rt.win.console.error = vi.fn();
  rt.win.__devtool_toast = { error: vi.fn() };
  find('[data-grid-editor] [data-grid-areas-button]').click();
  script().onerror();
  expect(rt.win.console.error).toHaveBeenCalled();
  expect(rt.win.__devtool_toast.error).toHaveBeenCalled();
  find('[data-property-control="grid-template-areas"] [data-grid-areas-button]').click();
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
  await rt.se._loadExtension('grid-areas');
  expect(pop()).toBeTruthy();
  expect(find('[data-grid-editor]')).toBeNull();
});

it('shares the 40px header with the tabs when a separate strip would leave under 96px', async () => {
  await open();
  const panel = find('#__devtool-style-panel');
  const content = find('#__devtool-style-content');
  let height = 195;
  content.getBoundingClientRect = () => ({ top: 88, left: 0, width: 320, height });
  const header = pop().querySelector('[data-ui-kit="header"]');
  panel.style.top = '8px';
  await Promise.resolve();
  expect(header.style.height).toBe('40px');
  expect(header.querySelector('[role=tablist]')).toBeTruthy();
  expect(header.lastElementChild.hasAttribute('data-popover-close')).toBe(true);
  click('Children');
  expect(header.querySelector('[aria-selected=true]').textContent).toBe('Children');
  height = 320;
  panel.style.top = '9px';
  await Promise.resolve();
  expect(header.nextElementSibling.querySelector('[role=tablist]')).toBeTruthy();
});

it('switches the sheet body and footer between Areas and Children', async () => {
  await open();
  const body = pop().querySelector('[data-popover-scroll]');
  expect(body.style.overflow).toBe('auto');
  expect(body.querySelector('[data-area-child]')).toBeNull();
  const footer = pop().lastElementChild;
  expect(body.parentNode.nextElementSibling).toBe(footer);
  expect(body.style.paddingBottom).toBe('12px');
  expect(pop().style.overflow).toBe('hidden');
  expect(body.style.minHeight).toBe('0px');
  expect(body.style.flexShrink).toBe('1');
  expect(footer.style.flexShrink).toBe('0');
  expect(footer.style.position).toBe('');
  expect(footer.querySelector('[data-editor-css] input').value).toBe('"a a" "b b"');
  const help = body.querySelector('[data-ui-kit="caption"]');
  expect(help.textContent).toContain('extend the track list.');
  expect(help.style.flexShrink).toBe('0');
  expect(footer.querySelector('[data-area-assign]')).toBeNull();
  click('Children');
  expect(body.querySelector('[data-area-cell]')).toBeNull();
  expect(body.querySelectorAll('[data-area-child-row]')).toHaveLength(2);
  expect(footer.querySelector('[data-editor-css]')).toBeNull();
  expect(footer.querySelector('[data-area-assign]')).toBeTruthy();
  const tab = find('[role=tab][aria-selected=true]');
  expect(tab.textContent).toBe('Children');
  tab.dispatchEvent(new rt.win.KeyboardEvent('keydown', {key:'ArrowLeft'}));
  expect(find('[role=tab][aria-selected=true]').textContent).toBe('Areas');
  expect(footer.querySelector('[data-editor-css] input').value).toBe('"a a" "b b"');
  const close = pop().querySelector('[data-popover-close]');
  expect(close.parentNode.textContent).toContain('Grid areas');
  expect(close.hidden).toBe(false);
  expect(footer.textContent).not.toContain('Close');
  pop().querySelector('[data-popover-close]').click();
  expect(pop()).toBeNull();
});

it('preserves unedited bytes, normalises empty cells and validates rectangles', async () => {
  await open();
  const api = await rt.se._loadExtension('grid-areas');
  const css = ' "one  ... "  " . two" ';
  const model = api.parse(css);
  expect(api.serialise(model)).toBe(css);
  expect(model.rows).toEqual([['one', '.'], ['.', 'two']]);
  expect(api.serialise({rows:model.rows})).toBe('"one ." ".   two"');
  for (const bad of ['"a a" "a ."', '"a . a"', '"a" ". ."']) {
    expect(api.analyse(api.parse(bad).rows).errors).toHaveLength(1);
  }
  expect(api.analyse([['a']]).errors).toEqual([]);
  expect(rt.se.getChanges()).toEqual([]);
});

it('holds invalid paints locally until repaired and restores the exact original', async () => {
  const g = await open('"header   header" ". ..."');
  click('header');
  cell('1:0').click();
  expect(pop().textContent).toContain('header is not a rectangle');
  expect(rt.se.getChanges()).toEqual([]);
  expect(g.style.gridTemplateAreas).toBe('"header   header" ". ..."');
  cell('1:1').click();
  expect(g.style.gridTemplateAreas).toBe('"header header" "header header"');
  undo();
  expect(g.style.gridTemplateAreas).toBe('"header   header" ". ..."');
  expect(rt.se.getChanges()).toEqual([]);
});

it('commits only at pointer up and draws the named page overlay', async () => {
  const g = await open('none');
  pop().querySelector('input').value = '3 bad';
  click('New area');
  expect(pop().textContent).toContain('valid CSS');
  pop().querySelector('input').value = 'main';
  click('New area');
  event(cell('0:0'), 'pointerdown');
  event(cell('1:1'), 'pointerenter');
  expect(rt.se.getChanges()).toHaveLength(0);
  event(cell('1:1'), 'pointerup');
  expect(g.style.gridTemplateAreas).toBe('"main main" "main main"');
  expect(find('[data-grid-areas-overlay]').textContent).toBe('main');
  undo();
  expect(g.style.gridTemplateAreas).toBe('none');
  pop().querySelector('[data-popover-close]').click();
  expect(find('[data-grid-areas-overlay]')).toBeNull();
});

it('keeps the authored shape, changes either edge and extends tracks separately', async () => {
  const g = await open('"a b"');
  expect(find('[data-area-mismatch]').textContent).toContain('1 × 2');
  expect(pop().querySelectorAll('[data-area-cell]')).toHaveLength(2);
  const edge = name => find(`[data-area-edge="${name}"]`).click();
  edge('add-rows-start');
  edge('add-columns-end');
  expect(g.style.gridTemplateAreas).toBe('". . ." "a b ."');
  find('[data-area-track="columns"]').click();
  expect(g.style.gridTemplateColumns).toBe('60px 60px 1fr');
  undo();
  expect(g.style.gridTemplateColumns).toBe('60px 60px');
  expect(g.style.gridTemplateAreas).toBe('". . ." "a b ."');
  edge('remove-columns-start');
  edge('remove-rows-end');
  expect(g.style.gridTemplateAreas).toBe('". ."');
});

it('assigns two children in a single undo and redo and attaches both changes', async () => {
  await open();
  click('Children');
  const values = () => ['one','two'].map(id => rt.el(id).style.gridArea);
  find('[data-area-child="0"]').value = 'b';
  find('[data-area-child="1"]').value = 'a';
  click('Assign children');
  expect(values()).toEqual(['b','a']);
  undo();
  expect(values()).toEqual(['','']);
  undo(true);
  expect(values()).toEqual(['b','a']);
  find('#__devtool-style-attach-btn').click();
  find('[data-review-send]').click();
  expect(rt.attached.map(a => [a.selector, a.changes[0].property, a.changes[0].current]))
    .toEqual([['#one', 'grid-area', 'b'], ['#two', 'grid-area', 'a']]);
});

it('keeps all cells while capping the page overlay at 48 tracks', async () => {
  const g = boot('none');
  g.style.gridTemplateColumns = Array(50).fill('10px').join(' ');
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
  find('[data-grid-areas-button]').click();
  await rt.se._loadExtension('grid-areas');
  expect(pop().querySelectorAll('[data-area-cell]')).toHaveLength(100);
  expect(pop().textContent).toContain('48 tracks per axis for 2 × 50 tracks');
  expect(find('[data-grid-areas-overlay]').style.gridTemplateColumns.split(' ')).toHaveLength(48);
});

it('cancels a drag and repairs a draft back to the original without rewriting it', async () => {
  const g = await open('"a  a" "... ."');
  click('a');
  event(cell('1:0'), 'pointerdown');
  event(cell('1:1'), 'pointermove');
  event(cell('1:1'), 'pointercancel');
  expect(cell('1:1').textContent).toBe('.');
  cell('1:0').click();
  click('Children');
  expect(find('[data-area-assign]').disabled).toBe(true);
  click('Areas');
  find('[data-area-name="."]').click();
  cell('1:0').click();
  expect(g.style.gridTemplateAreas).toBe('"a  a" "... ."');
  expect(rt.se.getChanges()).toEqual([]);
});

it('draws the areas overlay at the copy after moving a grid', async () => {
  const grid = boot();
  const dest = rt.win.document.body.appendChild(rt.win.document.createElement('section'));
  rt.win.eval(shipped('style-editor-ext-layout.js'));
  const layout = await rt.se._loadExtension('layout');
  stubMoveRects(rt.win);
  expect(layout.move(grid, dest, null)).toBe(true);
  const copy = dest.firstChild;
  grid.getClientRects = () => [];
  copy.getClientRects = () => [{ width: 120, height: 80 }];
  copy.getBoundingClientRect = () => ({ left: 57, top: 180, width: 120, height: 80 });
  find('[data-grid-areas-button]').click();
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
  await rt.se._loadExtension('grid-areas');
  const overlay = find('[data-grid-areas-overlay]');
  expect(overlay.style.left).toBe('57px');
  expect(overlay.style.top).toBe('180px');
});

it('falls back to a single CSS input when the grid cannot be previewed', async () => {
  const g = boot();
  g.getClientRects = () => [];
  const row = find('[data-property-control="grid-template-areas"]');
  row.querySelector('[data-grid-areas-button]').click();
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
  await rt.se._loadExtension('grid-areas');
  expect(pop()).toBeNull();
  expect(row.querySelector('button')).toBeNull();
  expect(row.querySelector('input').value).toBe('"a a" "b b"');
  expect(row.querySelector('[role=alert]').textContent).toContain('not rendered');
});

it('moves an area label clear of the panel and restores it on the opposite side', async () => {
  const g = await open();
  const panel = find('#__devtool-style-panel');
  g.getBoundingClientRect = () => ({left:0,right:1024,top:200,bottom:500});
  panel.getBoundingClientRect = () => {
    const left = parseFloat(panel.style.left);
    return {left,right:left+360,top:100,bottom:550};
  };
  const label = find('[data-grid-area-label]');
  label.getBoundingClientRect = () => ({left:60,right:100,top:250,bottom:270});
  panel.style.left = '650px';
  await Promise.resolve();
  const move = pop().querySelector('[data-grid-move-panel]');
  expect(move.hidden).toBe(false);
  move.click();
  expect(label.style.transform).toBe('translateX(328px)');
  move.click();
  expect(label.style.transform).toBe('');
});

it('clears a wide grid by shrinking above it and restores the handles on close', async () => {
  const g = boot();
  const panel = find('#__devtool-style-panel');
  const bounds = (x,y,w,h) => new rt.win.DOMRect(x,y,w,h);
  g.getBoundingClientRect = () => bounds(0,400,1024,360);
  panel.getBoundingClientRect = () => bounds(parseFloat(panel.style.left),parseFloat(panel.style.top),360,550);
  find('#__devtool-style-content').getBoundingClientRect = () => bounds(0,0,360,430);
  find('[data-grid-areas-button]').click();
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
  await rt.se._loadExtension('grid-areas');
  expect(panel.style.top).toBe('0px');
  expect(panel.style.maxHeight).toBe('400px');
  expect(find('[data-layout-move-grip]')).toBeNull();
  expect(find('[data-area-name="."]').textContent).toBe('Clear (.)');
  expect(find('[data-area-name=a]').style.borderBottom).not.toBe(find('[data-area-name=b]').style.borderBottom);
  expect(find('[data-grid-move-panel]').textContent).toBe('← Move left');
  find('[data-grid-move-panel]').click();
  expect(find('[data-grid-move-panel]').textContent).toBe('Move right →');
  pop().querySelector('[data-popover-close]').click();
  expect(find('[data-layout-move-grip]')).toBeTruthy();
});
