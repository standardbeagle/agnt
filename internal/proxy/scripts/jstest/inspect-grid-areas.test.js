// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => rt.close());
it('preserves unedited bytes, normalises empty cells and validates rectangles', async () => {
  rt = bootLayout(undefined,false);
  rt.win.eval(shipped('style-editor-ext-grid-areas.js'));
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
