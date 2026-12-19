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
