// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// layout.js diagnose() (= __devtool.diagnoseLayoutIssues()) false positives
// found building the showcase apps, each paired with the near miss that must
// still fire:
//   - SVG content clipped by its own <svg> viewport, reported with an EMPTY
//     selector (generateSelector refused non-HTML elements);
//   - a containing-block trap on absolute children of a card that is already
//     positioned (position:relative + a tilt transform);
//   - click interception on a .sr-only label, and on content that sits under a
//     floating bar only at the current scroll position;
//   - no way to mark deliberate overlap or clipping (data-agnt-ignore);
//   - agnt's own injected host graded as page content.
// jsdom has no layout, so boxes and the hit test are stubbed per element; the
// cascade (position, transform, overflow, clip) is real.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot(body, css = '') {
  rt = loadModules(['utils', 'layout'], {
    html: `<!doctype html><html><head><style>svg { overflow: hidden; } ${css}</style></head><body>${body}</body></html>`,
    before: (win) => { for (const level of ['log', 'warn', 'error']) win.console[level] = () => {}; },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  Object.defineProperty(win, 'innerWidth', { value: 1920, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 1080, configurable: true });
  const $ = (sel) => win.document.querySelector(sel);
  // box(sel, l, t, w, h) stubs an element's border box.
  const box = (sel, left, top, width, height) => {
    const el = typeof sel === 'string' ? $(sel) : sel;
    el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
    return el;
  };
  // hit(fn): document.elementFromPoint answers fn(x, y).
  const hit = (fn) => { win.document.elementFromPoint = fn; };
  hit(() => null);
  const diagnose = () => win.__devtool_layout.diagnose();
  return { win, $, box, hit, diagnose };
}

const of = (r, check) => r.findings.filter((f) => f.check === check);

describe('diagnose: SVG content', () => {
  it('does not report SVG children clipped by their own viewport, and never emits an empty selector', () => {
    const { win, $, box, diagnose } = boot(`
      <div id="art" style="overflow: hidden">
        <svg id="keyart" viewBox="0 0 100 100"><g><circle class="star" r="80"></circle><path d="M0 0L300 300"></path></g></svg>
      </div>
      <div id="party" style="overflow: hidden"><span id="party-code">K7-MOON</span></div>`);
    box('#art', 0, 0, 300, 200);
    box('#keyart', 0, 0, 300, 200);
    box('g', -40, -40, 400, 300);
    box('.star', -40, -40, 380, 280);
    box('path', 0, 0, 400, 300);
    box('#party', 0, 300, 200, 40);
    box('#party-code', 150, 310, 76, 20); // runs 26px past the right edge

    const r = diagnose();
    const clipped = of(r, 'clipped-descendant');
    expect(clipped.map((f) => f.selector)).toEqual(['#party-code']);
    expect(clipped[0].cause).toBe('#party');
    for (const f of r.findings) expect(f.selector).not.toBe('');

    // generateSelector names SVG elements, case-preserved, and the name resolves.
    const utils = win.__devtool_utils;
    const star = $('.star');
    const sel = utils.generateSelector(star);
    expect(sel).not.toBe('');
    expect(win.document.querySelector(sel)).toBe(star);
  });

  it('still reports the outer <svg> box clipped by an HTML ancestor (near miss)', () => {
    const { box, diagnose } = boot(`<div id="frame" style="overflow: hidden"><svg id="chart"><rect></rect></svg></div>`);
    box('#frame', 0, 0, 200, 100);
    box('#chart', 0, 0, 260, 100);
    box('rect', 0, 0, 260, 100);
    const clipped = of(diagnose(), 'clipped-descendant');
    expect(clipped.map((f) => [f.selector, f.cause])).toEqual([['#chart', '#frame']]);
  });
});

describe('diagnose: containing-block trap', () => {
  const CSS = `
    .card { position: relative; transform: rotateX(4deg) rotateY(-3deg); }
    .play { position: absolute; right: 8px; bottom: 8px; }
    .wrap { position: relative; }
    .tilt { transform: rotate(2deg); }
    .badge { position: absolute; top: 0; }`;

  it('does not flag absolute children of an already-positioned, transformed card', () => {
    const { win, $, diagnose } = boot(`<article class="card"><button class="play">Play</button></article>`, CSS);
    // jsdom kept the transform: the trap check really saw it.
    expect(win.getComputedStyle($('.card')).transform).not.toBe('none');
    expect(of(diagnose(), 'containing-block-trap')).toEqual([]);
  });

  it('still flags a transformed static ancestor below the positioned one (near miss)', () => {
    const { diagnose } = boot(`<div class="wrap"><div class="tilt"><span class="badge">new</span></div></div>`, CSS);
    const traps = of(diagnose(), 'containing-block-trap');
    expect(traps).toHaveLength(1);
    expect(traps[0].cause_property).toBe('transform');
    expect(traps[0].cause).toContain('div');
    expect(traps[0].severity).toBe('medium');
  });

  it('still flags position:fixed under a transformed, positioned ancestor (near miss)', () => {
    const { diagnose } = boot(`<main class="card"><div style="position: fixed; bottom: 0">Ready</div></main>`, CSS);
    const traps = of(diagnose(), 'containing-block-trap');
    expect(traps).toHaveLength(1);
    expect(traps[0].severity).toBe('high');
  });
});

describe('diagnose: click interception', () => {
  const CSS = `
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
    .glare { position: absolute; inset: 0; }
    .bar { position: fixed; left: 0; right: 0; bottom: 0; height: 80px; }`;

  it('ignores a visually hidden (.sr-only) label', () => {
    const { $, box, hit, diagnose } = boot(`<div id="row"><label class="sr-only" for="q">Search</label><input id="q"></div>`, CSS);
    box('.sr-only', 10, 10, 1, 1);
    box('#q', 10, 10, 200, 30);
    hit(() => $('#q'));
    expect(of(diagnose(), 'click-interception')).toEqual([]);
  });

  it('still flags a visible button under a decorative overlay (near miss)', () => {
    const { win, $, box, hit, diagnose } = boot(`<div class="card"><button id="join">Join lobby</button><div class="glare"></div></div>`, CSS);
    box('#join', 20, 20, 120, 40);
    hit(() => $('.glare'));
    const f = of(diagnose(), 'click-interception');
    expect(f.map((x) => x.selector)).toEqual(['#join']);
    expect(win.document.querySelector(f[0].cause)).toBe($('.glare'));
  });

  it('ignores content under a floating bar when scrolling uncovers it', () => {
    const { win, $, box, hit, diagnose } = boot(`<main><button id="more">Load more</button></main><div class="bar"><button id="ready">Ready up</button></div>`, CSS);
    Object.defineProperty(win.document.documentElement, 'scrollHeight', { value: 3000, configurable: true });
    box('#more', 20, 1010, 120, 40);
    box('.bar', 0, 1000, 1920, 80);
    box('#ready', 900, 1020, 120, 40);
    hit((x, y) => (y >= 1000 ? (x >= 900 && x <= 1020 ? $('#ready') : $('.bar')) : null));
    expect(of(diagnose(), 'click-interception')).toEqual([]);
  });

  it('still flags the last control a floating bar covers when the page cannot scroll (near miss)', () => {
    const { win, $, box, hit, diagnose } = boot(`<main><button id="more">Load more</button></main><div class="bar"></div>`, CSS);
    Object.defineProperty(win.document.documentElement, 'scrollHeight', { value: 1080, configurable: true });
    box('#more', 20, 1010, 120, 40);
    box('.bar', 0, 1000, 1920, 80);
    hit(() => $('.bar'));
    const f = of(diagnose(), 'click-interception');
    expect(f.map((x) => x.selector)).toEqual(['#more']);
  });
});

describe('diagnose: data-agnt-ignore', () => {
  it('suppresses the named check on a marked cause, counts it, and leaves other checks alone', () => {
    const { $, box, hit, diagnose } = boot(`
      <div id="feed" data-agnt-ignore="clipped-descendant" style="overflow: hidden"><span id="ticker">BREAKING: neon cabinet ships</span></div>
      <div id="party" style="overflow: hidden"><span id="code">K7-MOON</span></div>
      <div class="card"><button id="join">Join</button><div id="glare" data-agnt-ignore="clipped-descendant" style="position:absolute"></div></div>`);
    box('#feed', 0, 0, 300, 30);
    box('#ticker', 0, 0, 900, 30);
    box('#party', 0, 100, 200, 40);
    box('#code', 150, 110, 80, 20);
    box('#join', 20, 200, 100, 40);
    hit(() => $('#glare'));

    const r = diagnose();
    // The marquee is suppressed; the unmarked clip next to it still fires.
    expect(of(r, 'clipped-descendant').map((f) => f.selector)).toEqual(['#code']);
    // A check the marker does not name still fires on the marked element.
    expect(of(r, 'click-interception').map((f) => [f.selector, f.cause])).toEqual([['#join', '#glare']]);
    expect(r.ignored).toBe(1);
  });

  it('with an empty value covers every check', () => {
    const { $, box, hit, diagnose } = boot(`<div class="card"><button id="join">Join</button><div id="glare" data-agnt-ignore style="position:absolute"></div></div>`);
    box('#join', 20, 200, 100, 40);
    hit(() => $('#glare'));
    const r = diagnose();
    expect(of(r, 'click-interception')).toEqual([]);
    expect(r.ignored).toBe(1);
  });
});

describe('diagnose: agnt never grades its own injection', () => {
  it('skips the #__devtool-* host as subject, clip and overlay', () => {
    const { $, box, hit, diagnose } = boot(`
      <button id="buy">Buy</button>
      <div id="__devtool-root" style="position: fixed; z-index: 2147483647; overflow: hidden"><button id="__devtool-fab">agnt</button></div>`);
    box('#buy', 20, 20, 100, 40);
    box('#__devtool-root', 0, 0, 10, 10);
    box('#__devtool-fab', 0, 0, 60, 60);
    hit(() => $('#__devtool-root'));
    const r = diagnose();
    expect(r.findings).toEqual([]);
  });
});

// content-spill: found filming the hero-pulse-ops demo. At the film's zoom the
// Pulse page is 1280 CSS px wide; its 4 × minmax(190px) KPI tiles and 560px
// charts were wider than the 620px content column and spilled under the event
// feed. No check named it, so the film showed a bug it never found.
describe('diagnose: content-spill', () => {
  // width(sel, client, scroll) stubs an element's client and scroll widths.
  const widths = (rt$, sel, client, scroll) => {
    const el = rt$(sel);
    Object.defineProperty(el, 'clientWidth', { value: client, configurable: true });
    Object.defineProperty(el, 'scrollWidth', { value: scroll, configurable: true });
  };
  const page = (tilesCss = 'display: grid', extra = '') => `
    <div class="shell">
      <main class="main"><div class="tiles" style="${tilesCss}"><div class="tile">a</div><div class="tile">b</div><div class="tile" id="t4">c</div></div></main>
      <aside class="feed"><ul><li id="ev">Wind forecast revised</li></ul></aside>
      ${extra}
    </div>`;
  const stage = (b, $, hitFn) => {
    b('.shell', 0, 0, 1280, 600);
    b('.main', 280, 0, 620, 600);
    b('.tiles', 280, 0, 620, 120);
    b('.tile', 280, 0, 190, 120);
    b('#t4', 898, 0, 190, 120); // 188px past the tiles' right edge (1088 vs 900)
    b('.feed', 920, 0, 340, 600);
    b('#ev', 934, 40, 312, 30);
  };

  it('reports a grid whose tracks are wider than its box, naming what it spills over', () => {
    const { win, $, box, hit, diagnose } = boot(page());
    stage(box, $);
    widths($, '.tiles', 620, 808);
    widths($, '.main', 620, 808); // the ancestor overflows too, but none of ITS children stick out
    hit((x) => (x > 920 ? $('#ev') : $('#t4')));
    const f = of(diagnose(), 'content-spill');
    expect(f.length).toBe(1);
    expect(win.document.querySelector(f[0].selector)).toBe($('.tiles'));
    expect(f[0].cause).toBe('#ev');
    expect(f[0].cause_property).toBe('grid-template-columns');
    expect(f[0].detail).toMatch(/lays out 808px of content in a 620px box/);
    expect(f[0].detail).toMatch(/spills 188px sideways over #ev/);
    expect(f[0].fix).toMatch(/minmax\(0, 1fr\)/);
    expect(f[0].avoid).toMatch(/overflow:hidden/);
  });

  it('near misses: no neighbour under the strip, a clipping ancestor, an absolute child, a scrolling box', () => {
    // Spilling into empty space is a page-width matter, not a spill over content.
    let t = boot(page());
    stage(t.box, t.$);
    t.$('.feed').remove();
    widths(t.$, '.tiles', 620, 808);
    t.hit(() => t.$('.shell'));
    expect(of(t.diagnose(), 'content-spill')).toEqual([]);
    rt.close(); rt = null;

    // The main column clips: the strip is hidden, not spilled.
    t = boot(page(), '.main { overflow: hidden; }');
    stage(t.box, t.$);
    widths(t.$, '.tiles', 620, 808);
    t.hit((x) => (x > 920 ? t.$('#ev') : t.$('#t4')));
    expect(of(t.diagnose(), 'content-spill')).toEqual([]);
    rt.close(); rt = null;

    // An absolutely positioned child (a popover) is meant to sit outside.
    t = boot(page(), '#t4 { position: absolute; }');
    stage(t.box, t.$);
    widths(t.$, '.tiles', 620, 808);
    t.hit((x) => (x > 920 ? t.$('#ev') : t.$('#t4')));
    expect(of(t.diagnose(), 'content-spill')).toEqual([]);
    rt.close(); rt = null;

    // A box that scrolls its own overflow does not spill.
    t = boot(page('display: grid; overflow-x: auto'));
    stage(t.box, t.$);
    widths(t.$, '.tiles', 620, 808);
    t.hit((x) => (x > 920 ? t.$('#ev') : t.$('#t4')));
    expect(of(t.diagnose(), 'content-spill')).toEqual([]);
  });

  it('names the flex and block fixes', () => {
    let t = boot(page('display: flex'));
    stage(t.box, t.$);
    widths(t.$, '.tiles', 620, 808);
    t.hit((x) => (x > 920 ? t.$('#ev') : t.$('#t4')));
    let f = of(t.diagnose(), 'content-spill');
    expect(f[0].cause_property).toBe('min-width');
    expect(f[0].fix).toMatch(/min-width:0/);
    rt.close(); rt = null;

    t = boot(page('display: block'));
    stage(t.box, t.$);
    widths(t.$, '.tiles', 620, 808);
    t.hit((x) => (x > 920 ? t.$('#ev') : t.$('#t4')));
    f = of(t.diagnose(), 'content-spill');
    expect(f[0].cause_property).toBe('width');
    expect(f[0].fix).toMatch(/max-width:100%/);
  });

  it('honours data-agnt-ignore="content-spill"', () => {
    const { $, box, hit, diagnose } = boot(page().replace('class="tiles"', 'class="tiles" data-agnt-ignore="content-spill"'));
    stage(box, $);
    widths($, '.tiles', 620, 808);
    hit((x) => (x > 920 ? $('#ev') : $('#t4')));
    const r = diagnose();
    expect(of(r, 'content-spill')).toEqual([]);
    expect(r.ignored).toBe(1);
  });
});
