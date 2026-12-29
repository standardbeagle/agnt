// @vitest-environment node
// The proxy's outer page can itself be framed, as the docs site's live demos
// do. It is still the app's outermost page, so it draws the visible panel.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';

const frames = readFileSync(new URL('../frames.js', import.meta.url), 'utf8');

function framed(role) {
  const dom = new JSDOM('<iframe></iframe>', { runScripts: 'outside-only' });
  const w = dom.window.document.querySelector('iframe').contentWindow;
  expect(w.top === w.self, 'premise broken: not nested').toBe(false);
  w.__devtool_role = role;
  w.eval(frames);
  return w.__devtool_context.isTopLevel();
}

it.each([['chrome', true], ['content', false]])('a framed %s page counts as top level: %s', (role, want) => {
  expect(framed(role)).toBe(want);
});
