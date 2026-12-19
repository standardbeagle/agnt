// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => rt.close());

it.each([
  'perspective(50rem)',
  'rotateX(.5turn)',
  'rotateY(2rad)',
  'rotateZ(10grad)',
  'rotate3d(1, 2, 3, 45deg)',
  'translateZ(-2em)',
  'translate3d(30%, 4vw, 1rem)',
  'scaleZ(2)',
  'scale3d(1, 2, 3)',
])('round trips %s', async (css) => {
  rt = bootLayout(undefined, false);
  rt.win.eval(shipped('style-editor-ext-effects.js'));
  const effects = await rt.se._loadExtension('effects');
  expect(effects.serialise('transform', effects.parse('transform', css))).toBe(css);
});
