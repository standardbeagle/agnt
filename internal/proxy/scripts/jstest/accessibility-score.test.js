// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// accessibility.js scored axe results per failing NODE (serious = 8 points
// each), so one rule failing on 38 nodes (a palette with a too-light grey)
// scored 0, the same as a page with no labels, no alt text and no landmarks.
// Scoring is now per failing RULE, weighted by impact and by log2 of its node
// count, capped at 3× the weight. Breadth still drives the score down.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

async function audit(violations) {
  rt = loadModules(['frames', 'utils', 'page-dom', 'audit-utils', 'accessibility'], {
    before: (w) => {
      for (const level of ['log', 'warn', 'error']) w.console[level] = () => {};
      w.axe = { version: 'stub', run: () => Promise.resolve({ violations, passes: [], incomplete: [] }) };
    },
  });
  expect(rt.errors).toEqual({});
  const r = await rt.window.__devtool_accessibility.auditAccessibility({ mode: 'standard', raw: true });
  rt.close(); rt = null;
  return r;
}

const rule = (id, impact, nodes) => ({ id, impact, help: id, description: id, nodes: Array.from({ length: nodes }, (_, i) => ({ target: [`#n${i}`], html: '<p></p>' })) });

describe('axe scoring: per rule, not per node', () => {
  it('one serious rule on 38 nodes is 76, not 0, and says why', async () => {
    const r = await audit([rule('color-contrast', 'serious', 38)]);
    expect(r.score).toBe(76);
    expect(r.scoring.explain).toMatch(/color-contrast, serious, 38 nodes/);
  });

  it('many distinct failing rules still sink the score (near miss)', async () => {
    const r = await audit([
      rule('color-contrast', 'serious', 38), rule('image-alt', 'critical', 4), rule('label', 'critical', 3),
      rule('button-name', 'critical', 2), rule('link-name', 'serious', 5), rule('landmark-one-main', 'moderate', 1),
      rule('region', 'moderate', 9), rule('heading-order', 'moderate', 2),
    ]);
    expect(r.score).toBeLessThan(30);
  });
});
