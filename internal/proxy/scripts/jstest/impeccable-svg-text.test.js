// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// impeccable-detect.js text-overflow false positive found filming the
// hero-pulse-ops demo: the SVG <text> region labels of a topology map were
// reported as "text.region overflows its box by 66px", which held a redesigned
// page at B 89. SVG content is placed by x/y inside the SVG viewport, not by
// CSS boxes, so scrollWidth vs clientWidth means nothing for it. The near miss
// (an HTML label that really spills its fixed-width box) must still fire.
// jsdom has no layout: the box metrics are stubbed; the cascade is real.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, shipped } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot(body) {
  rt = loadModules(['frames', 'utils', 'page-dom'], {
    html: `<!doctype html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`,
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
  // jsdom has no hit testing; nothing here is occluded.
  win.document.elementFromPoint = () => null;
  win.document.elementsFromPoint = () => [];
  const $ = (s) => win.document.querySelector(s);
  // A box whose content is wider than its client area, as layout would report.
  const spill = (sel, client, scroll) => {
    const el = $(sel);
    Object.defineProperty(el, 'clientWidth', { value: client, configurable: true });
    Object.defineProperty(el, 'scrollWidth', { value: scroll, configurable: true });
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: client, height: 20, right: client, bottom: 20, x: 0, y: 0, toJSON() {} });
    return el;
  };
  const detect = () => {
    win.eval(shipped('impeccable-detect.js'));
    return (win.impeccableDetect() || []).flatMap((e) => (e.findings || []).map((f) => ({ type: f.type, detail: f.detail || '' })));
  };
  return { spill, detect };
}

const overflow = (fs) => fs.filter((f) => f.type === 'text-overflow');

describe('text-overflow: SVG text is not a CSS box', () => {
  it('an SVG <text> label wider than its reported client box is not flagged', () => {
    const { spill, detect } = boot(`
      <svg width="900" height="400" viewBox="0 0 900 400">
        <text class="region" x="120" y="40">HARROW BASIN</text>
      </svg>`);
    spill('text.region', 234, 300);
    expect(overflow(detect())).toEqual([]);
  });

  it('near miss: an HTML label that spills its fixed-width box still fires', () => {
    const { spill, detect } = boot(`<div class="label" style="width:100px;white-space:nowrap">HARROW BASIN REGION</div>`);
    spill('div.label', 100, 166);
    const f = overflow(detect());
    expect(f.length).toBe(1);
    expect(f[0].detail).toMatch(/overflows its box by 66px/);
  });
});
