// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// impeccable-detect.js (vendored, agnt-patched) false positives found building
// the showcase apps, each with the near miss that must still fire:
//   - a donut chart's centre label reported as text-occlusion. Two causes: the
//     label is pointer-events:none, so elementFromPoint answers with the ring
//     UNDER it; and any hit inside an <svg> was counted as text.
//   - a translucent dark panel on a dark body gradient composited over an
//     assumed white page, so its light text read 2.6:1 instead of >7:1.
// Plus audit-design.js's score scale, which floored at 0.
// jsdom has no layout: boxes and the hit test are stubbed; the cascade is real.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, shipped } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot(body, css = '') {
  rt = loadModules(['frames', 'utils', 'page-dom'], {
    html: `<!doctype html><html lang="en"><head><title>T</title><style>${css}</style></head><body>${body}</body></html>`,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.__IMPECCABLE_CONFIG__ = { autoScan: false };
      for (const name of ['IntersectionObserver', 'ResizeObserver', 'MutationObserver']) {
        if (!win[name]) win[name] = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
      }
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  Object.defineProperty(win, 'innerWidth', { value: 1280, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 800, configurable: true });
  const $ = (s) => win.document.querySelector(s);
  const box = (sel, left, top, width, height) => {
    const el = typeof sel === 'string' ? $(sel) : sel;
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} });
    return el;
  };
  const detect = () => {
    win.eval(shipped('impeccable-detect.js'));
    return (win.impeccableDetect() || []).flatMap((e) => (e.findings || []).map((f) => ({ type: f.type, detail: f.detail || '' })));
  };
  return { win, $, box, detect };
}

const types = (fs, t) => fs.filter((f) => f.type === t);

describe('text-occlusion: donut centre label', () => {
  const CSS = `
    .donut { position: relative; width: 200px; height: 200px; }
    .centre { position: absolute; left: 50px; top: 80px; pointer-events: none; color: #111; }
    .lid { position: absolute; left: 40px; top: 70px; width: 140px; height: 60px; background: #fff; z-index: 5; }`;

  it('a pointer-events:none label over the ring is not occluded by the ring under it', () => {
    const { win, $, box, detect } = boot(`
      <div class="donut"><svg width="200" height="200"><circle class="ring" cx="100" cy="100" r="80" stroke="#13606b" stroke-width="24" fill="none"></circle></svg>
      <div class="centre">77% saved</div></div>`, CSS);
    box('.donut', 0, 0, 200, 200);
    box('svg', 0, 0, 200, 200);
    box('.centre', 50, 80, 100, 40);
    // Blind probe: the browser skips the label and answers the ring beneath.
    win.document.elementFromPoint = () => $('.ring');
    expect(types(detect(), 'text-occlusion')).toEqual([]);
  });

  it('a blind probe answering an opaque ring BELOW the label is not occlusion (CSS donut)', () => {
    const { win, $, box, detect } = boot(`
      <div class="donut"><div class="disc" style="position:absolute; left:0; top:0; width:200px; height:200px; background:#13606b"></div>
      <div class="centre">77% saved</div></div>`, CSS);
    box('.donut', 0, 0, 200, 200);
    box('.disc', 0, 0, 200, 200);
    box('.centre', 50, 80, 100, 40);
    win.document.elementFromPoint = () => $('.disc'); // earlier in order, same layer: below
    expect(types(detect(), 'text-occlusion')).toEqual([]);
  });

  it('a hit on SVG graphics over a hit-testable label is graphics, not covering text', () => {
    const { win, $, box, detect } = boot(`
      <div class="donut"><div class="centre" style="pointer-events:auto">77% saved</div>
      <svg width="200" height="200" style="position:absolute; left:0; top:0"><path class="spark" d="M0 0L200 200"></path></svg></div>`, CSS);
    box('.donut', 0, 0, 200, 200);
    box('.centre', 50, 80, 100, 40);
    win.document.elementFromPoint = () => $('.spark');
    expect(types(detect(), 'text-occlusion')).toEqual([]);
  });

  it('still reports the label when an opaque box really paints over it (near miss)', () => {
    const { win, $, box, detect } = boot(`
      <div class="donut"><svg width="200" height="200"><circle class="ring" cx="100" cy="100" r="80"></circle></svg>
      <div class="centre">77% saved</div><div class="lid"></div></div>`, CSS);
    box('.donut', 0, 0, 200, 200);
    box('.centre', 50, 80, 100, 40);
    box('.lid', 40, 70, 140, 60);
    win.document.elementFromPoint = () => $('.lid');
    const occ = types(detect(), 'text-occlusion');
    expect(occ).toHaveLength(1);
    expect(occ[0].detail).toMatch(/opaque element/);
  });
});

describe('low-contrast: translucent panel over the body gradient', () => {
  const CSS = (text) => `
    body { background: linear-gradient(180deg, #0b1020, #111a33); }
    .panel { background-color: rgba(10, 14, 30, 0.6); }
    .panel p { color: ${text}; font-size: 14px; }`;
  const page = '<div class="panel"><p>Latency p95 212 ms</p></div>';

  it('composites the panel over the gradient, not over white: light text passes', () => {
    const { win, box, detect } = boot(page, CSS('#e6ecff'));
    win.document.elementFromPoint = () => null;
    box('.panel', 0, 0, 400, 100);
    box('.panel p', 10, 10, 300, 20);
    expect(types(detect(), 'low-contrast')).toEqual([]);
  });

  it('still flags dark text on that dark panel (near miss)', () => {
    const { win, box, detect } = boot(page, CSS('#333'));
    win.document.elementFromPoint = () => null;
    box('.panel', 0, 0, 400, 100);
    box('.panel p', 10, 10, 300, 20);
    const lc = types(detect(), 'low-contrast');
    expect(lc).toHaveLength(1);
  });
});

describe('design score: a weighted deduction that never floors', () => {
  function score(elements) {
    rt = loadModules(['frames', 'utils', 'page-dom', 'audit-utils', 'audit-design'], {
      before: (win) => { win.impeccableDetect = () => elements; },
    });
    expect(rt.errors).toEqual({});
    return rt.window.__devtool_audit_design.auditDesign({ raw: true });
  }
  const els = (type, n, severity = 'warning') =>
    Array.from({ length: n }, (_, i) => ({ selector: `.${type}-${i}`, findings: [{ type, severity, name: type }] }));

  it('one warning is 94, and the explanation shows the arithmetic', async () => {
    const r = await score(els('low-contrast', 1));
    expect(r.score).toBe(94);
    expect(r.scoring.explain).toMatch(/low-contrast ×1/);
    rt.close(); rt = null;
  });

  it('30 warnings no longer floor at 0, and breadth still costs more than repetition', async () => {
    const many = await score([...els('low-contrast', 10), ...els('overused-font', 10), ...els('ai-color-palette', 10)]);
    rt.close(); rt = null;
    const repeated = await score(els('low-contrast', 30));
    rt.close(); rt = null;
    const broken = await score([...els('a', 10, 'error'), ...els('b', 10, 'error'), ...els('c', 10, 'error'), ...els('d', 10, 'error'), ...els('e', 10, 'error')]);
    expect(many.score).toBeGreaterThan(0);
    expect(broken.score).toBeGreaterThan(0);
    expect(repeated.score).toBeGreaterThan(many.score);
    expect(many.score).toBeGreaterThan(broken.score);
  });

  it('advisories still never score (near miss)', async () => {
    const r = await score([{ selector: '.x', findings: [{ type: 'hint', advisory: true, severity: 'warning' }] }]);
    expect(r.score).toBe(100);
  });
});
