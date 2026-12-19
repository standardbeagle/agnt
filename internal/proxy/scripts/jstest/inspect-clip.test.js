// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

vi.setConfig({testTimeout:30000});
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
  for (const css of ['path("M0 0 L")','url(#id)','shape(from 0 0)','xywh(0 0 2px 2px)','rect(0 0 0 0)','inset(var(--pad))']) {
    expect(api.parse(css)).toBeNull();
  }
  expect(api.mask.parse('url("image.png")').layers[0].url).toBe('image.png');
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

async function edit(prop, css, handles = false, setup = () => {}) {
  await boot();
  if (handles) rt.win.eval(shipped('transform.js'));
  const el = rt.el('card');
  el.style.setProperty(prop, css);
  setup(el, rt.win);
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

it.each([['clip-path','path("M0 0 L")'], ['mask-image','conic-gradient(white, transparent)']])('keeps unsupported %s read-only', async (prop, css) => {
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

it('round trips generated command streams and preserves case, units and flags', async () => {
  const api = await boot();
  const corpus = ['path(evenodd, "M10-3.5 1e2 4 A20 30 15 0110 20z m1 2 3 4")',
    'shape(evenodd from 0 0, line to 50% 20px, hline by 1%, vline to 0, curve by 10px 20% with 0 0 / 1% 2px, smooth to 20px 20% with 3px 4%, smooth by 2% 3%, arc to 50% 20px of 2px 3% cw large rotate 45deg, close)'];
  for (let i=1;i<=64;i++) {
    const commands = ['M1 2','L3 4','H5','V6','C1 2 3 4 5 6','S4 5 6 7','Q1 2 3 4','T3 4','A4 5 6 1 0 7 8','Z'];
    const data = commands.map((s,j) => (i+j)%3 ? s.toLowerCase() : s).join(' ').replace('1 2',i+' '+(-i));
    corpus.push('path("'+data+'")');
  }
  for (const css of corpus) {
    const model = api.parse(css);
    expect(model,css).toBeTruthy();
    expect(api.parse(api.serialise(model))).toEqual(model);
    if (css.startsWith('path("')) expect(api.serialise(model)).toBe(css);
  }
  for (const data of ['L1 2','M0 0z1','M0 0,','M0 0 A1 2 3 2 0 4 5','M0 0 A-1 2 3 0 0 4 5','M0 1e999','M0 0 X2 4']) {
    expect(api.parse('path("'+data+'")')).toBeNull();
  }
  for (const s of ['line to 0','curve to 0 0 from 0 0','arc to 0 0 from 1px','arc to 0 0 of 2px rotate 1rad','arc to 0 0 of 2px other','line to 1em 2px','curve to 0 0','arc by 1% 2% of 2px cw ccw','arc to 0 0 of -1px','smooth to 0 0 with 0']) {
    expect(api.parse('shape(from 0 0, '+s+')')).toBeNull();
  }
});

it('drags a relative cubic control and restores the path on undo', async () => {
  const css = 'path("M10 10 c20 5 50 30 80 10 Z")';
  const {get,el} = await edit('clip-path',css);
  const send = (target,type,x) => target.dispatchEvent(new rt.win.MouseEvent(type,{clientX:x,clientY:35}));
  send(get('[data-clip-handle="Control 2.1"]'),'pointerdown',40);
  send(rt.win.document,'pointermove',52);
  expect(el.style.clipPath).toContain('c32 5');
  expect(rt.se.getChanges()).toHaveLength(0);
  send(rt.win.document,'pointerup',52);
  rt.se.undo();
  expect(el.style.clipPath).toBe(css);
});

it('refuses shape without browser support', async () => {
  const {get} = await edit('clip-path','shape(from 0 0, line to 10px 0, close)',false,(_,w) => { w.CSS.supports = () => false; });
  expect(get('[data-clip-notice]').textContent).toContain('does not support shape');
});

it('previews blend tiles without history, restores priority and commits once', async () => {
  const {el,get} = await edit('mix-blend-mode','normal');
  el.style.setProperty('mix-blend-mode','normal','important');
  const tile = get('[data-blend-mode=multiply]');
  expect(rt.root.querySelectorAll('[data-blend-mode]')).toHaveLength(16);
  tile.dispatchEvent(new rt.win.MouseEvent('mouseenter'));
  expect(el.style.mixBlendMode).toBe('multiply');
  expect(rt.se.getChanges()).toHaveLength(0);
  tile.dispatchEvent(new rt.win.MouseEvent('mouseleave'));
  expect(el.style.getPropertyPriority('mix-blend-mode')).toBe('important');
  tile.click();
  expect(el.style.mixBlendMode).toBe('multiply');
  rt.se.undo();
  expect(el.style.mixBlendMode).toBe('normal');
});

it.each([
  ['/icons/mark.svg?v=1', 'Image · mark.svg'],
  ['https://other.test/a.png', 'Image'],
  ['data:image/png;base64,' + 'AAAA'.repeat(1024), 'Image · PNG 3 KB'],
  ['data:image/gif;base64,YQ==', 'Image · GIF 1 B'],
  ['data:image/png;base64,invalid!', 'Image · PNG'],
  ['data:image/svg+xml,%3Csvg%2F%3E#mask', 'Image · SVG 6 B'],
  ['data:image/png;base64', 'Image']
])('keeps the full mask URL only in the title (case %#)', async (url, summary) => {
  const css = 'url("' + url + '")';
  const {get} = await edit('mask-image', css);
  const tab = get('[data-gradient-tab]');
  expect(tab.textContent).toBe(summary);
  expect(tab.title).toBe(css);
});

it('never thumbnails remote URLs or applies a remote replacement', async () => {
  const css = 'url("https://other.test/a.png")';
  const {get,el} = await edit('mask-image',css);
  expect(get('[data-gradient-editor] img')).toBeNull();
  const field = get('[aria-label="Replace image"]');
  field.value = '//other.test/b.png';
  field.dispatchEvent(new rt.win.Event('change'));
  expect(get('[data-gradient-editor-notice]').textContent).toContain('same-origin');
  expect(el.style.maskImage).toBe(css);
  field.value = '/local.png';
  field.dispatchEvent(new rt.win.Event('change'));
  expect(get('[data-gradient-editor] img').src).toContain('/local.png');
  expect(el.style.maskImage).toBe('url("/local.png")');
  rt.se.undo();
  expect(el.style.maskImage).toBe(css);
});

it('edits one list slot beside a gradient and undoes it',async () => {
  const {get,el} = await edit('mask-image','url("/a"), linear-gradient(white, transparent)');
  get('[aria-label="Position 50% 100%"]').click();
  expect(el.style.maskPosition).toBe('50% 100%, 0% 0%');
  rt.se.undo();
  expect(el.style.maskPosition).toBe('');
  get('[data-gradient-tab="1"]').click();
  expect(get('[aria-label="Stop alpha"]')).toBeTruthy();
});

it('reorders mixed layers and parallel sizes as one step',async () => {
  const css = 'url("/a"), linear-gradient(white, transparent)';
  const {get,el} = await edit('mask-image',css,false,el => { el.style.maskSize = 'cover, contain'; });
  get('[data-gradient-layer-drag="0"]').dispatchEvent(new rt.win.KeyboardEvent('keydown',{altKey:true,key:'ArrowDown'}));
  expect(el.style.maskSize).toBe('contain, cover');
  expect(el.style.maskImage).toMatch(/^linear/);
  rt.se.undo();
  expect(el.style.maskSize).toBe('cover, contain');
  expect(el.style.maskImage).toBe(css);
  rt.se.redo();
  expect(el.style.maskSize).toBe('contain, cover');
  expect(get('[data-gradient-tab="0"]').textContent).toContain('linear');
});

it('edits relative percentage handles and keeps the authored units',async () => {
  const css = 'shape(from 10% 0, line by 50% 20px, close)';
  const {get,el} = await edit('clip-path',css,false,(_,w) => { w.CSS.supports = () => true; });
  get('[data-clip-handle="Anchor 2"]').dispatchEvent(new rt.win.MouseEvent('pointerdown',{clientX:130,clientY:40}));
  rt.win.document.dispatchEvent(new rt.win.MouseEvent('pointermove',{clientX:150,clientY:50}));
  rt.win.document.dispatchEvent(new rt.win.MouseEvent('pointerup'));
  expect(el.style.clipPath).toContain('line by 60% 30px');
});

it('expands the background list for the selected layer only',async () => {
  const {el} = await edit('background-blend-mode','screen',false,el => { el.style.backgroundImage='url("/a"), url("/b")'; });
  rt.root.querySelectorAll('[data-blend-mode=overlay]')[1].click();
  expect(el.style.backgroundBlendMode).toBe('screen, overlay');
  rt.se.undo();
  expect(el.style.backgroundBlendMode).toBe('screen');
});

it('isolates the parent and keeps the child selected for undo',async () => {
  const {get,el} = await edit('mix-blend-mode','multiply');
  get('[data-blend-editor] [role=switch]').click();
  expect(el.parentElement.style.isolation).toBe('isolate');
  rt.se.undo();
  expect(el.parentElement.style.isolation).toBe('');
});

it('previews absolute anchor coordinates, rebases the next relative command and validates radii',async () => {
  const css = 'path("M10 10 l20 20 a20 30 0 0 1 60 40 Z")';
  const {get,el} = await edit('clip-path',css);
  const field = get('[aria-label="Anchor X 2"]');
  expect(field.value).toBe('30');
  field.value='40';
  field.dispatchEvent(new rt.win.Event('input'));
  expect(el.style.clipPath).toContain('l30 20 a20 30 0 0 1 50 40');
  expect(rt.se.getChanges()).toHaveLength(0);
  field.dispatchEvent(new rt.win.Event('change'));
  expect(rt.se.getChanges()).toHaveLength(1);
  const radius = get('[aria-label="Radius X 3"]');
  radius.value='-5';
  radius.dispatchEvent(new rt.win.Event('change'));
  expect(get('[data-clip-editor] [role=status]').textContent).toContain('nonnegative');
  rt.se.undo();
  expect(el.style.clipPath).toBe(css);
});

it('inserts, deletes and protects a subpath origin',async () => {
  const {get,el} = await edit('clip-path','path("M0 0 l100 0 Z")');
  get('[data-clip-edge="1"]').dispatchEvent(new rt.win.MouseEvent('click',{altKey:true,clientX:50,clientY:20}));
  expect(el.style.clipPath).toContain('L40 0 l60 0');
  const del = i => get('[data-clip-handle="Anchor '+i+'"]').dispatchEvent(new rt.win.KeyboardEvent('keydown',{key:'Delete'}));
  del(2);
  expect(el.style.clipPath).toContain('M0 0 l100 0');
  del(1);
  expect(get('[data-clip-editor] [role=status]').textContent).toContain('starting point');
});

it('keeps path coordinates read-only when viewport mapping is ambiguous',async () => {
  const {get} = await edit('clip-path','path("M0 0 L10 10")',false, el => { el.style.transform='rotate(10deg)'; });
  expect(get('[data-clip-notice]').textContent).toContain('transform');
});

it('toggles a URL without losing its settings and refuses invalid dimensions',async () => {
  const {get,el} = await edit('mask-image','url("/a"), url("/b")',false,el => { el.style.maskMode = 'alpha, luminance'; });
  const size = get('[aria-label="Mask size"]');
  size.value = '-1px';
  size.dispatchEvent(new rt.win.Event('change'));
  expect(get('[data-gradient-editor-notice]').textContent).toContain('nonnegative');
  const toggle = () => get('[data-gradient-layer-toggle="0"]').click();
  toggle();
  expect(el.style.maskImage).toBe('url("/b")');
  expect(el.style.maskMode.split(',')[0]).toBe('luminance');
  toggle();
  expect(el.style.maskImage).toBe('url("/a"), url("/b")');
  expect(el.style.maskMode).toBe('alpha, luminance');
});

it('keeps unresolved parallel lists intact',async () => {
  const {get,el} = await edit('mask-image','url("/a"), url("/b")',false,el => { el.style.maskSize = 'var(--size)'; });
  get('[data-gradient-layer-drag="0"]').dispatchEvent(new rt.win.KeyboardEvent('keydown',{altKey:true,key:'ArrowDown'}));
  expect(get('[data-gradient-editor-notice]').textContent).toContain('unresolved mask-size');
  expect(el.style.maskImage).toBe('url("/a"), url("/b")');
});

it('makes a reflected smooth control explicit with pointer capture',async () => {
  const {get,el} = await edit('clip-path','path("M0 0 Q10 10 20 0 t30 0 Z")');
  const h = get('[data-clip-handle="Reflected control 3"]');
  let captured;
  h.setPointerCapture = id => { captured=id; };
  h.hasPointerCapture = id => id === captured;
  h.releasePointerCapture = () => { captured=null; };
  const send = (node,type,x) => {
    const event = new rt.win.MouseEvent(type,{clientX:x,clientY:10});
    Object.defineProperty(event,'pointerId',{value:7});
    node.dispatchEvent(event);
  };
  send(h,'pointerdown',40);
  send(rt.win.document,'pointermove',50);
  expect(captured).toBe(7);
  expect(h.isConnected).toBe(true);
  send(rt.win.document,'pointerup',50);
  expect(captured).toBeNull();
  expect(el.style.clipPath).toContain('q20 -10 30 0');
});

it('previews mask sizes without queuing intermediate values',async () => {
  const {get,el} = await edit('mask-image','url("/a")');
  const size = get('[aria-label="Mask size"]');
  size.value = '42px';
  size.dispatchEvent(new rt.win.Event('input'));
  expect(el.style.maskSize).toBe('42px');
  expect(rt.se.getChanges()).toHaveLength(0);
  size.dispatchEvent(new rt.win.Event('change'));
  expect(rt.se.getChanges()).toHaveLength(1);
  rt.se.undo();
  expect(el.style.maskSize).toBe('');
});

it('cancels a hover on dismissal without touching history',async () => {
  const {get,el} = await edit('mix-blend-mode','screen');
  get('[data-blend-mode=overlay]').dispatchEvent(new rt.win.MouseEvent('mouseenter'));
  get('[data-blend-editor] [data-popover-close]').click();
  expect(el.style.mixBlendMode).toBe('screen');
  expect(rt.se.getChanges()).toHaveLength(0);
});

it('inserts relative points in the original units and refuses mixed curve offsets',async () => {
  const {get,el} = await edit('clip-path','shape(from 10% 0, line by 50% 20px, curve by 20% 0 with 3px 0, close)',false,(_,w) => { w.CSS.supports = () => true; });
  const insert = i => get('[data-clip-edge="'+i+'"]').dispatchEvent(new rt.win.MouseEvent('click',{altKey:true,clientX:70,clientY:30}));
  insert(1);
  expect(el.style.clipPath).toContain('line by 20% 10px, line by 30% 10px');
  insert(3);
  expect(get('[data-clip-editor] [role=status]').textContent).toContain('mixes pixels');
});

it('marks the matching preset and keeps polygon coordinates on compact rows', async () => {
  const {get} = await edit('clip-path', 'polygon(50% 0%, 100% 100%, 0% 100%)');
  const triangle = get('[data-clip-preset=Triangle]');
  expect(triangle.getAttribute('aria-pressed')).toBe('true');
  expect(triangle.querySelector('svg').getAttribute('width')).toBe('12');
  const x = get('[data-clip-field=X1]');
  expect(x.style.textAlign).toBe('left');
  expect(x.closest('label').parentNode.style.height).toBe('32px');
});
