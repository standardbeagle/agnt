// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt, api;
afterEach(() => rt?.close());
async function boot() {
  rt = bootLayout(undefined, false);
  rt.win.eval(shipped('style-editor-ext-grid-place.js'));
  api = await rt.se._loadExtension('grid-place');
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
