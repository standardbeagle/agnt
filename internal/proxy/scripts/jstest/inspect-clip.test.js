// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => rt?.close());

async function boot() {
  rt = bootLayout('<!doctype html><body><div id="card">Card</div>', false);
  rt.win.eval(shipped('style-editor-ext-clip.js'));
  return rt.se._loadExtension('clip');
}

it('keeps authored dimensions and independent field meanings for each shape', async () => {
  const api = await boot();
  for (const [css, coords] of [
    ['inset(2em 1% 5px 0 round 4px) padding-box', ['2em','1%','5px','0']],
    ['inset(10px 4%)', ['10px','4%','10px','4%']],
    ['circle(30% at 2rem 40%)', ['2rem','40%','30%']],
    ['ellipse(15px 20% at 35% 4em) content-box', ['35%','4em','15px','20%']],
    ['polygon(evenodd, 0 10%, 20px 2em, 100% 90%)', ['0','10%','20px','2em','100%','90%']],
  ]) {
    const model = api.parse(css);
    expect(model.coords).toEqual(coords);
    expect(api.serialise(model)).toBe(css);
  }
  expect(api.parse('border-box circle(4px)').coords).toEqual(['50%', '50%', '4px']);
  for (const css of ['path("M0 0")','url(#id)','shape(from 0 0)','xywh(0 0 2px 2px)','rect(0 0 0 0)','inset(var(--pad))']) {
    expect(api.parse(css)).toBeNull();
  }
  expect(api.mask.parse('url("image.png")')).toBeNull();
  expect(api.mask.parse('radial-gradient(white, transparent)').layers[0].type).toBe('radial');
});

it('scales by the correct axis and the normalized diagonal for circle radii', async () => {
  const api = await boot();
  const move = (css, ids) => api.drag(api.parse(css), ids, 20, 15, { w:200, h:100 }).coords;
  expect(move('polygon(10% 20%, 0 0, 1px 2px)', [0,1]).slice(0,2)).toEqual(['20%','35%']);
  expect(move('ellipse(10px 10% at 30% 30%)', [2,3])).toEqual(['30%','30%','30px','25%']);
  expect(move('circle(10%)', [2])[2]).toBe('23%');
  expect(move('inset(20%)', [1,2])).toEqual(['20%','10%','5%','20%']);
});

async function edit(prop, css, handles = false) {
  await boot();
  if (handles) rt.win.eval(shipped('transform.js'));
  const el = rt.el('card');
  el.style.setProperty(prop, css);
  el.getBoundingClientRect = () => ({left:10, top:20, width:200, height:100, right:210, bottom:120});
  el.getClientRects = () => [el.getBoundingClientRect()];
  rt.se.open(el);
  const get = s => rt.root.querySelector(s);
  get('[data-compound-summary="' + prop + '"]').click();
  await new Promise(resolve => setTimeout(resolve, 10));
  return {el, get};
}

it('keeps the outline and restores generic handles when clipping closes', async () => {
  const {get, el} = await edit('clip-path', 'circle(30% at 50% 50%)', true);
  rt.win.__devtool_transform.select(el);
  expect(get('[data-selection-outline]')).toBeTruthy();
  expect(get('[data-layout-move-grip]')).toBeNull();
  expect(rt.win.__devtool_transform.isVisible()).toBe(false);
  expect(get('[data-transform-handle=move]').style.display).toBe('none');
  const body = get('[data-clip-editor] [data-popover-scroll]');
  Object.defineProperties(body, { clientHeight: {value: 80}, scrollHeight: {value: 240} });
  body.appendChild(rt.win.document.createElement('div'));
  await Promise.resolve();
  expect(get('[data-clip-editor] [data-fade-edge=bottom]').hidden).toBe(false);
  get('[data-clip-editor] [data-popover-close]').click();
  expect(get('[data-layout-move-grip]')).toBeTruthy();
  expect(rt.win.__devtool_transform.isVisible()).toBe(true);
  expect(get('[data-transform-handle=move]').style.display).toBe('block');
});

it.each(['Escape', 'selection change'])('releases clip handles on %s', async action => {
  const {get} = await edit('clip-path', 'circle(30% at 50% 50%)', true);
  expect(get('[data-clip-handle]')).toBeTruthy();
  if (action === 'Escape') {
    rt.win.document.dispatchEvent(new rt.win.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
  } else {
    const other = rt.win.document.body.appendChild(rt.win.document.createElement('div'));
    rt.se.setSelection([other]);
  }
  expect(get('[data-clip-editor]')).toBeNull();
  expect(get('[data-layout-move-grip]')).toBeTruthy();
  expect(get('[data-transform-handle=nw]').style.display).toBe('block');
});

it.each([['clip-path','path("M0 0")'], ['mask-image','url("mask.svg")']])('keeps unsupported %s read-only', async (prop, css) => {
  const {get} = await edit(prop, css);
  expect(get('[aria-label="' + prop + ' CSS"]').readOnly).toBe(true);
  expect(get('[data-clip-notice], [data-gradient-notice]').textContent).toMatch(/read-only/i);
  expect(rt.se.getChanges()).toHaveLength(0);
});

it('previews pointer moves, commits once and restores the authored polygon on undo', async () => {
  const css = 'polygon(10% 20%, 90% 20%, 50% 90%)';
  const {el, get} = await edit('clip-path', css);
  const send = (target, type, x, y) => target.dispatchEvent(new rt.win.MouseEvent(type, {bubbles:true, clientX:x, clientY:y}));
  send(get('[data-clip-handle="Point 1"]'), 'pointerdown', 30, 40);
  send(rt.win.document, 'pointermove', 40, 45);
  expect(el.style.clipPath).toContain('15% 25%');
  expect(rt.se.getChanges()).toHaveLength(0);
  send(rt.win.document, 'pointermove', 50, 55);
  send(rt.win.document, 'pointerup', 50, 55);
  expect(el.style.clipPath).toContain('20% 35%');
  expect(rt.se.getChanges()).toHaveLength(1);
  rt.se.undo();
  expect(el.style.clipPath).toBe(css);
  expect(rt.se.getChanges()).toHaveLength(0);
});

it('inserts on Alt-click and removes the focused point on Delete', async () => {
  const css = 'polygon(10% 20%, 90% 20%, 50% 90%)';
  const {el, get} = await edit('clip-path', css);
  get('[data-clip-edge="0"]').dispatchEvent(new rt.win.MouseEvent('click', {altKey:true,clientX:110,clientY:40}));
  expect(el.style.clipPath).toContain('50% 20%');
  const h = get('[data-clip-handle="Point 2"]');
  h.focus();
  h.dispatchEvent(new rt.win.KeyboardEvent('keydown', {key:'Delete'}));
  expect(el.style.clipPath).toBe(css);
});

it('edits mask stops through the gradient editor without changing the background', async () => {
  const {el, get} = await edit('mask-image', 'linear-gradient(90deg, white, transparent)');
  const angle = get('[data-gradient-angle-input]');
  angle.value = '45';
  angle.dispatchEvent(new rt.win.Event('change'));
  expect(el.style.maskImage).toBe('linear-gradient(45deg, white, transparent)');
  expect(el.style.backgroundImage).toBe('');
});

it('adjusts an opaque mask stop in one step without replacing the other stop', async () => {
  const css = 'linear-gradient(90deg, white, transparent)';
  const {el, get} = await edit('mask-image', css);
  const alpha = get('[data-gradient-stop-inspector="0"] input[aria-label="Stop alpha"][type="number"]');
  alpha.value = '25';
  alpha.dispatchEvent(new rt.win.Event('change'));
  expect(el.style.maskImage).toBe('linear-gradient(90deg, rgba(255, 255, 255, 0.25), transparent)');
  rt.se.undo();
  expect(el.style.maskImage).toBe(css);
});

it('refuses to commit if the element stops rendering after the editor opens', async () => {
  const {el, get} = await edit('clip-path', 'circle(20%)');
  el.getClientRects = () => [];
  get('[data-clip-preset="Triangle"]').click();
  expect(get('[data-clip-editor] [role=status]').textContent).toContain('no longer rendered');
  expect(el.style.clipPath).toBe('circle(20%)');
  expect(rt.se.getChanges()).toHaveLength(0);
});

it('cancels a drag without queuing or losing inline priority', async () => {
  const {el, get} = await edit('clip-path', 'circle(25% at 20% 50%)');
  el.style.setProperty('clip-path', el.style.clipPath, 'important');
  get('[data-clip-handle="Centre"]').dispatchEvent(new rt.win.MouseEvent('pointerdown', {clientX:50,clientY:70}));
  rt.win.document.dispatchEvent(new rt.win.MouseEvent('pointermove', {clientX:70,clientY:80}));
  expect(el.style.clipPath).toBe('circle(25% at 30% 60%)');
  rt.win.document.dispatchEvent(new rt.win.MouseEvent('pointercancel'));
  expect(el.style.clipPath).toBe('circle(25% at 20% 50%)');
  expect(el.style.getPropertyPriority('clip-path')).toBe('important');
  expect(rt.se.getChanges()).toHaveLength(0);
});

it('uses the content box for pixel presets and preserves the box on replacement', async () => {
  const {el, get} = await edit('clip-path', 'inset(4px) content-box');
  el.style.padding = '10px';
  get('[data-clip-preset="Triangle"]').click();
  expect(el.style.clipPath).toBe('polygon(90px 0px, 180px 80px, 0px 80px) content-box');
});

it('rejects a mixed selection copy when the primary value is a URL', async () => {
  const {el} = await edit('mask-image', 'url("external.svg")');
  const other = rt.win.document.body.appendChild(rt.win.document.createElement('div'));
  other.style.maskImage = 'none';
  other.getClientRects = el.getClientRects;
  other.getBoundingClientRect = el.getBoundingClientRect;
  rt.se.setSelection([el, other]);
  await new Promise(resolve => setTimeout(resolve, 10));
  rt.root.querySelector('[data-property-control="mask-image"] [data-mixed-set-all]').click();
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(other.style.maskImage).toBe('none');
  expect(el.style.maskImage).toBe('url("external.svg")');
  expect(rt.se.getChanges()).toHaveLength(0);
});
