// @vitest-environment node
// Grid tracks and gap visual editor (E4):
// Field-semantics table (independent of serialiser), round-trip & refusal table,
// pair-rule table, fr|fr quarter arithmetic (clamp, Q < 2, non-0.25, >1px holding),
// locked intrinsic edges, repeat() write-out with tracksNote + indicator AI line,
// RTL mirroring, overlay count mismatch & 48-track cap & auto-fill/subgrid,
// single-step history & exact undo/redo, gap shorthand -> longhand & 8px hit width at gap 0,
// and open/emit guards including probe misread (minmax(0, 1fr) vs 1fr).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { shipped, loadIndicator, loadModules, moduleOrder , withLazyEditor} from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const DEFAULT_PAGE = `<!doctype html><html><head><style>
  .g-len-fr { display: grid; grid-template-columns: 200px 1fr; column-gap: 16px; }
  .g-rem-fr { display: grid; grid-template-columns: 10rem 1fr; column-gap: 0px; }
  .g-pct-fr { display: grid; grid-template-columns: 25% 1fr; column-gap: 0px; }
  .g-fr-len { display: grid; grid-template-columns: 1fr 200px; column-gap: 0px; }
  .g-fr-pct { display: grid; grid-template-columns: 1fr 25%; column-gap: 0px; }
  .g-fr-fr { display: grid; grid-template-columns: 1fr 1fr; column-gap: 0px; }
  .g-minmax-fr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 0px; }
  .g-small-fr { display: grid; grid-template-columns: 0.25fr 0fr; column-gap: 0px; }
  .g-nonq-fr { display: grid; grid-template-columns: 1.3fr 1fr; column-gap: 0px; }
  .g-intrinsic { display: grid; grid-template-columns: auto 1fr min-content max-content fit-content(200px) minmax(100px, 1fr) 1fr; column-gap: 0px; }
  .g-rep12 { display: grid; grid-template-columns: repeat(12, 1fr); column-gap: 0px; }
  .g-rep-named { display: grid; grid-template-columns: repeat(3, [col-start] 1fr [col-end]); column-gap: 0px; }
  .g-rtl { display: grid; direction: rtl; grid-template-columns: 200px 1fr; column-gap: 0px; }
  .g-autofill { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); column-gap: 0px; }
  .g-subgrid { display: grid; grid-template-columns: subgrid; }
  .g-cap { display: grid; grid-template-columns: repeat(60, 10px); column-gap: 0px; }
  .g-gap-sh { display: grid; grid-template-columns: 200px 200px; gap: 16px; }
  .g-gap-zero { display: grid; grid-template-columns: 200px 200px; gap: 0px; }
  .g-rows { display: grid; grid-template-rows: 100px 1fr; row-gap: 12px; }
  .g-imp { display: grid; grid-template-columns: 1fr 1fr !important; }
  .g-none { display: grid; grid-template-columns: none; }
</style></head><body>
  <div class="g-len-fr" id="lenFr" style="width: 400px; height: 100px"></div>
  <div class="g-rem-fr" id="remFr" style="width: 400px; height: 100px"></div>
  <div class="g-pct-fr" id="pctFr" style="width: 400px; height: 100px"></div>
  <div class="g-fr-len" id="frLen" style="width: 400px; height: 100px"></div>
  <div class="g-fr-pct" id="frPct" style="width: 400px; height: 100px"></div>
  <div class="g-fr-fr" id="frFr" style="width: 400px; height: 100px"></div>
  <div class="g-minmax-fr" id="minmaxFr" style="width: 400px; height: 100px"></div>
  <div class="g-small-fr" id="smallFr" style="width: 400px; height: 100px"></div>
  <div class="g-nonq-fr" id="nonqFr" style="width: 400px; height: 100px"></div>
  <div class="g-intrinsic" id="intrinsic" style="width: 700px; height: 100px"></div>
  <div class="g-rep12" id="rep12" style="width: 1200px; height: 100px"></div>
  <div class="g-rep-named" id="repNamed" style="width: 600px; height: 100px"></div>
  <div class="g-rtl" id="rtlGrid" style="width: 400px; height: 100px"></div>
  <div class="g-autofill" id="autoFill" style="width: 400px; height: 100px"></div>
  <div class="g-subgrid" id="subgrid" style="width: 400px; height: 100px"></div>
  <div class="g-cap" id="capGrid" style="width: 600px; height: 100px"></div>
  <div class="g-gap-sh" id="gapSh" style="width: 416px; height: 100px"></div>
  <div class="g-gap-zero" id="gapZero" style="width: 400px; height: 100px"></div>
  <div class="g-rows" id="rowsGrid" style="width: 400px; height: 300px"></div>
  <div class="g-imp" id="impGrid" style="width: 400px; height: 100px"></div>
  <div class="g-none" id="noneGrid" style="width: 400px; height: 100px"></div>
  <div class="g-len-fr" id="hiddenGrid" style="display: none"></div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// Stub getComputedStyle on one element so the browser's resolved grid-template-columns/rows
// is returned for the element's initial value (and when round-tripped back to it), while
// sentinel or edited inline values reflect live changes.
function stubResolvedTracks(win, el, prop, authoredCss, resolvedPxStr, extra = {}) {
  const origGCS = win.getComputedStyle.bind(win);
  const normAuthored = String(authoredCss || '').trim();
  win.getComputedStyle = (node, pseudo) => {
    const real = origGCS(node, pseudo);
    if (node !== el) return real;
    return new Proxy(real, {
      get(target, key) {
        if (key === 'getPropertyValue') {
          return (p) => {
            if (p === prop) {
              const inl = el.style.getPropertyValue(prop).trim();
              if (!inl || inl === normAuthored) return resolvedPxStr;
              if (typeof extra.resolveFor === 'function') {
                const dyn = extra.resolveFor(inl);
                if (dyn !== undefined) return dyn;
              }
              return inl;
            }
            if (extra.props && Object.prototype.hasOwnProperty.call(extra.props, p)) {
              const inlP = el.style.getPropertyValue(p).trim();
              return inlP || extra.props[p];
            }
            return target.getPropertyValue(p);
          };
        }
        if (key === 'direction' && extra.direction) return extra.direction;
        if (key === 'gridTemplateColumns' && prop === 'grid-template-columns') {
          const inl = el.style.getPropertyValue(prop).trim();
          return (!inl || inl === normAuthored) ? resolvedPxStr : inl;
        }
        if (key === 'gridTemplateRows' && prop === 'grid-template-rows') {
          const inl = el.style.getPropertyValue(prop).trim();
          return (!inl || inl === normAuthored) ? resolvedPxStr : inl;
        }
        const v = target[key];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  };
}

async function boot(opts = {}) {
  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
    html: opts.html || DEFAULT_PAGE,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      if (typeof opts.before === 'function') opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  for (const s of rt.sockets) s.open();

  const ids = [
    ['lenFr', 400, 100], ['remFr', 400, 100], ['pctFr', 400, 100],
    ['frLen', 400, 100], ['frPct', 400, 100], ['frFr', 400, 100],
    ['minmaxFr', 400, 100], ['smallFr', 400, 100], ['nonqFr', 400, 100],
    ['intrinsic', 700, 100], ['rep12', 1200, 100], ['repNamed', 600, 100],
    ['rtlGrid', 400, 100], ['autoFill', 400, 100], ['subgrid', 400, 100],
    ['capGrid', 600, 100], ['gapSh', 416, 100], ['gapZero', 400, 100],
    ['rowsGrid', 400, 300], ['impGrid', 400, 100], ['noneGrid', 400, 100],
  ];
  for (const [id, w, h] of ids) {
    const node = win.document.getElementById(id);
    if (!node) continue;
    const box = { left: 100, top: 100, width: w, height: h, right: 100 + w, bottom: 100 + h, x: 100, y: 100 };
    node.getBoundingClientRect = () => box;
    node.getClientRects = () => [box];
  }
  const hidden = win.document.getElementById('hiddenGrid');
  if (hidden) hidden.getClientRects = () => [];

  const root = win.__devtoolGetMountRoot();
  const attached = [];
  win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };
  return {
    win,
    root,
    attached,
    se: win.__devtool_style_editor,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    row: (prop) => root.querySelector(`[data-property-control="${prop}"]`),
    gridBtn: (prop = 'grid-template-columns') => root.querySelector(`[data-property-control="${prop}"] [data-grid-button]`),
    popover: () => root.querySelector('[data-grid-editor]'),
    overlay: () => root.querySelector('[data-grid-overlay]'),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

function dragElement(win, target, from, to) {
  target.dispatchEvent(new win.MouseEvent('pointerdown', { bubbles: true, composed: true, clientX: from[0], clientY: from[1] }));
  win.document.dispatchEvent(new win.MouseEvent('pointermove', { bubbles: true, composed: true, clientX: to[0], clientY: to[1] }));
  win.document.dispatchEvent(new win.MouseEvent('pointerup', { bubbles: true, composed: true, clientX: to[0], clientY: to[1] }));
}

const key = (t, k, mods = {}) => t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown',
  { key: k, bubbles: true, cancelable: true, ...mods }));
const undo = (t) => key(t, 'z', { ctrlKey: true });
const redo = (t) => key(t, 'z', { ctrlKey: true, shiftKey: true });
const attach = (t) => {
  press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
  press(t.win, t.panel().querySelector('[data-review-send]'));
};

describe('E4: field-semantics table (independent of serialiser)', () => {
  it('parses repeat, line names (multi & trailing & case-kept), minmax, fit-content, subgrid, auto-fill/auto-fit and keywords', async () => {
    const t = await boot();
    const { parseTrackList } = t.se._css;

    // 1. Line names with multiple names per bracket, trailing names, case preserved
    const pNames = parseTrackList('[MainStart sidebar] 240px [MainEnd ContentStart] 1fr [OuterEnd]');
    expect(pNames).toEqual({
      kind: 'tracks',
      items: [
        { kind: 'track', names: ['MainStart', 'sidebar'], track: { type: 'length', value: 240, unit: 'px' } },
        { kind: 'track', names: ['MainEnd', 'ContentStart'], track: { type: 'fr', value: 1, unit: 'fr' } },
      ],
      trailingNames: ['OuterEnd'],
    });

    // 2. Integer repeat() with internal line names and trailing names
    const pRep = parseTrackList('repeat(3, [ColStart] 1fr [ColEnd])');
    expect(pRep).toEqual({
      kind: 'tracks',
      items: [
        {
          kind: 'repeat',
          names: [],
          count: 3,
          tracks: [
            { kind: 'track', names: ['ColStart'], track: { type: 'fr', value: 1, unit: 'fr' } },
          ],
          trailingNames: ['ColEnd'],
        },
      ],
      trailingNames: [],
    });

    // 3. repeat(auto-fill, ...) and repeat(auto-fit, ...)
    const pAutoFill = parseTrackList('repeat(auto-fill, minmax(200px, 1fr))');
    expect(pAutoFill).toEqual({
      kind: 'tracks',
      items: [
        {
          kind: 'repeat',
          names: [],
          count: 'auto-fill',
          tracks: [
            {
              kind: 'track',
              names: [],
              track: {
                type: 'minmax',
                min: { type: 'length', value: 200, unit: 'px' },
                max: { type: 'fr', value: 1, unit: 'fr' },
              },
            },
          ],
          trailingNames: [],
        },
      ],
      trailingNames: [],
    });

    const pAutoFit = parseTrackList('repeat(auto-fit, minmax(12rem, 1fr))');
    expect(pAutoFit.items[0].count).toBe('auto-fit');
    expect(pAutoFit.items[0].tracks[0].track.min).toEqual({ type: 'length', value: 12, unit: 'rem' });

    // 4. minmax(0, 1fr), fit-content(), percentage, auto, min-content, max-content
    const pMix = parseTrackList('minmax(0, 1fr) fit-content(300px) fit-content(40%) 25% auto min-content max-content');
    expect(pMix).toEqual({
      kind: 'tracks',
      items: [
        { kind: 'track', names: [], track: { type: 'minmax', min: { type: 'length', value: 0, unit: '' }, max: { type: 'fr', value: 1, unit: 'fr' } } },
        { kind: 'track', names: [], track: { type: 'fit-content', limit: { type: 'length', value: 300, unit: 'px' } } },
        { kind: 'track', names: [], track: { type: 'fit-content', limit: { type: 'percentage', value: 40, unit: '%' } } },
        { kind: 'track', names: [], track: { type: 'percentage', value: 25, unit: '%' } },
        { kind: 'track', names: [], track: { type: 'auto' } },
        { kind: 'track', names: [], track: { type: 'min-content' } },
        { kind: 'track', names: [], track: { type: 'max-content' } },
      ],
      trailingNames: [],
    });

    // 5. subgrid and none
    expect(parseTrackList('subgrid')).toEqual({ kind: 'subgrid', items: [], trailingNames: [], raw: 'subgrid' });
    expect(parseTrackList('subgrid [MainStart] [MainEnd]')).toEqual({
      kind: 'subgrid', items: [], trailingNames: [], raw: 'subgrid [MainStart] [MainEnd]',
    });
    expect(parseTrackList('none')).toEqual({ kind: 'none', items: [], trailingNames: [] });
    expect(parseTrackList('')).toEqual({ kind: 'none', items: [], trailingNames: [] });
  });
});

describe('E4: round-trip table and refusals', () => {
  it('round-trips valid track lists faithfully and refuses invalid/unsupported syntax', async () => {
    const t = await boot();
    const { parseTrackList, serialiseTrackList } = t.se._css;

    const roundTrips = [
      'none',
      'subgrid',
      'subgrid [NavStart] [NavEnd]',
      '200px 1fr 2fr',
      '10rem 25% auto min-content max-content',
      'minmax(0, 1fr) minmax(100px, max-content)',
      'minmax(0px, 1.5fr) fit-content(240px) fit-content(50%)',
      'repeat(3, 1fr)',
      'repeat(2, [ColStart] 100px [ColMid] 1fr [ColEnd]) [OuterEnd]',
      'repeat(auto-fill, minmax(200px, 1fr))',
      'repeat(auto-fit, minmax(12rem, 1fr))',
      '[HeaderStart Rail] 240px [RailEnd MainStart] minmax(0, 1fr) [MainEnd]',
    ];

    for (const css of roundTrips) {
      const parsed = parseTrackList(css);
      expect(parsed, `parse(${css})`).not.toBeNull();
      const out = serialiseTrackList(parsed);
      expect(out, `serialise(parse(${css}))`).toBe(css);
      expect(parseTrackList(out), `reparse(${out})`).toEqual(parsed);
    }

    const refused = [
      'env(safe-area-inset-left) 1fr',
      'unknownfn(100px) 1fr',
      'calc(100% - 20px) 1fr',
      'var(--grid-cols)',
      '-10px 1fr',
      '-1fr 1fr',
      'minmax(1fr, 200px)', // fr invalid in min position
      'minmax(100px)', // missing second arg
      'fit-content(1fr)', // fr invalid in fit-content
      'repeat(0, 1fr)', // count must be >= 1
      'repeat(1.5, 1fr)', // count must be integer
      'repeat(2, repeat(2, 1fr))', // nested repeat invalid
      '[span] 1fr', // reserved line name
      '[a] [b] 1fr', // adjacent line-name brackets
      '[only-names]', // no tracks
      '[unclosed 1fr',
    ];
    for (const bad of refused) {
      expect(parseTrackList(bad), `should refuse: ${bad}`).toBeNull();
    }
  });
});

describe('E4: control type detection', () => {
  it('returns {type: "tracks"} for grid-template-columns/rows and keeps gaps numeric', async () => {
    const t = await boot();
    expect(t.se.detectControlType('grid-template-columns', '1fr 1fr').type).toBe('tracks');
    expect(t.se.detectControlType('grid-template-rows', '100px auto').type).toBe('tracks');
    expect(t.se.detectControlType('column-gap', '16px').type).toBe('numeric');
    expect(t.se.detectControlType('row-gap', '12px').type).toBe('numeric');
    expect(t.se.detectControlType('gap', '16px').type).toBe('numeric');
  });
});

describe('E4: pair-rule table (on-page boundary dragging)', () => {
  it('length | non-intrinsic changes the left track in its own unit (px and rem)', async () => {
    const t = await boot();

    // 1. px | fr
    const elPx = t.el('lenFr');
    stubResolvedTracks(t.win, elPx, 'grid-template-columns', '200px 1fr', '200px 184px');
    t.se.open(elPx);
    await tick(10);
    press(t.win, t.gridBtn());
    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-mode')).toBe('left-length');
    dragElement(t.win, b0, [300, 150], [340, 150]);
    expect(elPx.style.getPropertyValue('grid-template-columns')).toBe('240px 1fr');

    // 2. rem | fr keeps rem unit (16px = 1rem -> +32px = +2rem -> 12rem)
    t.se.close();
    const elRem = t.el('remFr');
    stubResolvedTracks(t.win, elRem, 'grid-template-columns', '10rem 1fr', '160px 240px');
    t.se.open(elRem);
    await tick(10);
    press(t.win, t.gridBtn());
    const bRem = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(bRem.getAttribute('data-grid-boundary-mode')).toBe('left-length');
    dragElement(t.win, bRem, [260, 150], [292, 150]);
    expect(elRem.style.getPropertyValue('grid-template-columns')).toBe('12rem 1fr');
  });

  it('% | non-intrinsic changes the left %', async () => {
    const t = await boot();
    const el = t.el('pctFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '25% 1fr', '100px 300px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());
    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-mode')).toBe('left-percentage');
    // +40px on a 400px container = +10% -> 35%
    dragElement(t.win, b0, [200, 150], [240, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('35% 1fr');
  });

  it('fr | length changes the right length, and fr | % changes the right %', async () => {
    const t = await boot();

    // fr | px: dragging boundary +40px right shrinks the right track by 40px (200px -> 160px)
    const elLen = t.el('frLen');
    stubResolvedTracks(t.win, elLen, 'grid-template-columns', '1fr 200px', '200px 200px');
    t.se.open(elLen);
    await tick(10);
    press(t.win, t.gridBtn());
    const bLen = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(bLen.getAttribute('data-grid-boundary-mode')).toBe('right-length');
    dragElement(t.win, bLen, [300, 150], [340, 150]);
    expect(elLen.style.getPropertyValue('grid-template-columns')).toBe('1fr 160px');

    // fr | %: dragging boundary -40px left grows the right track by +10% (25% -> 35%)
    t.se.close();
    const elPct = t.el('frPct');
    stubResolvedTracks(t.win, elPct, 'grid-template-columns', '1fr 25%', '300px 100px');
    t.se.open(elPct);
    await tick(10);
    press(t.win, t.gridBtn());
    const bPct = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(bPct.getAttribute('data-grid-boundary-mode')).toBe('right-percentage');
    dragElement(t.win, bPct, [400, 150], [360, 150]);
    expect(elPct.style.getPropertyValue('grid-template-columns')).toBe('1fr 35%');
  });

  it('grid-template-rows uses the same model and vertical boundary dragging', async () => {
    const t = await boot();
    const el = t.el('rowsGrid');
    stubResolvedTracks(t.win, el, 'grid-template-rows', '100px 1fr', '100px 188px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn('grid-template-rows'));
    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-mode')).toBe('left-length');
    dragElement(t.win, b0, [200, 200], [200, 250]);
    expect(el.style.getPropertyValue('grid-template-rows')).toBe('150px 1fr');
  });
});

describe('E4: fr | fr quarter-fr arithmetic, clamp, Q < 2, non-0.25, proportional check, and minmax(0, Nfr)', () => {
  it('computes exact quarter-fr splits and clamps to [1, Q - 1]', async () => {
    const t = await boot();
    const el = t.el('frFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '1fr 1fr', '200px 200px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-mode')).toBe('fr-fr');
    // w_i' = 250 / 400 = 0.625, Q = 8 -> round(5) = 5 -> 1.25fr 0.75fr
    dragElement(t.win, b0, [300, 150], [350, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('1.25fr 0.75fr');

    // Reset via undo and drag past the right extreme (+500px): must clamp q_i' to Q - 1 = 7 -> 1.75fr 0.25fr
    undo(t);
    const bRight = t.overlay().querySelector('[data-grid-boundary="0"]');
    dragElement(t.win, bRight, [300, 150], [800, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('1.75fr 0.25fr');

    // Reset via undo and drag past the left extreme (-500px): must clamp q_i' to 1 -> 0.25fr 1.75fr
    undo(t);
    const bLeft = t.overlay().querySelector('[data-grid-boundary="0"]');
    dragElement(t.win, bLeft, [300, 150], [-200, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('0.25fr 1.75fr');
  });

  it('locks fr | fr when resolved widths diverge from the fr ratio by more than 1px', async () => {
    const t = await boot();
    const el = t.el('frFr');
    // 1fr | 1fr expects 200px | 200px, but content holds left track at 250px
    stubResolvedTracks(t.win, el, 'grid-template-columns', '1fr 1fr', '250px 150px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-locked')).toBe('1');
    expect(b0.getAttribute('data-grid-lock-reason')).toBe('content-holding');
    expect(b0.title).toBe('content is holding these tracks; edit them in the list');
    expect(b0.querySelector('[data-grid-padlock]')).not.toBeNull();

    // Dragging a locked boundary makes no change
    dragElement(t.win, b0, [350, 150], [390, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);
  });

  it('locks fr | fr when Q < 2 ("too small to split") and when either fr is not a multiple of 0.25 ("edit these in the list")', async () => {
    const t = await boot();

    // Q < 2: 0.25fr + 0fr => Q = 1
    const elSmall = t.el('smallFr');
    stubResolvedTracks(t.win, elSmall, 'grid-template-columns', '0.25fr 0fr', '400px 0px');
    t.se.open(elSmall);
    await tick(10);
    press(t.win, t.gridBtn());
    const bSmall = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(bSmall.getAttribute('data-grid-boundary-locked')).toBe('1');
    expect(bSmall.getAttribute('data-grid-lock-reason')).toBe('too-small');
    expect(bSmall.title).toBe('too small to split');

    // Non-0.25 multiple: 1.3fr | 1fr
    t.se.close();
    const elNonQ = t.el('nonqFr');
    stubResolvedTracks(t.win, elNonQ, 'grid-template-columns', '1.3fr 1fr', '226px 174px');
    t.se.open(elNonQ);
    await tick(10);
    press(t.win, t.gridBtn());
    const bNonQ = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(bNonQ.getAttribute('data-grid-boundary-locked')).toBe('1');
    expect(bNonQ.getAttribute('data-grid-lock-reason')).toBe('non-quarter');
    expect(bNonQ.title).toBe('edit these in the list');
  });

  it('treats minmax(0, Nfr) as Nfr for dragging and writes it back in minmax(0, ...) form', async () => {
    const t = await boot();
    const el = t.el('minmaxFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', 'minmax(0, 1fr) minmax(0, 1fr)', '200px 200px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-mode')).toBe('fr-fr');
    dragElement(t.win, b0, [300, 150], [350, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('minmax(0, 1.25fr) minmax(0, 0.75fr)');
  });
});

describe('E4: locked intrinsic edges', () => {
  it('locks every boundary touching auto, min-content, max-content, fit-content() or non-zero minmax()', async () => {
    const t = await boot();
    const el = t.el('intrinsic');
    const authored = 'auto 1fr min-content max-content fit-content(200px) minmax(100px, 1fr) 1fr';
    stubResolvedTracks(t.win, el, 'grid-template-columns', authored, '100px 100px 100px 100px 100px 100px 100px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    // All 6 boundaries touch at least one intrinsic track
    for (let i = 0; i < 6; i++) {
      const b = t.overlay().querySelector(`[data-grid-boundary="${i}"]`);
      expect(b, `boundary ${i}`).not.toBeNull();
      expect(b.getAttribute('data-grid-boundary-locked'), `boundary ${i} locked`).toBe('1');
      expect(b.getAttribute('data-grid-lock-reason'), `boundary ${i} reason`).toBe('intrinsic');
      expect(b.querySelector('[data-grid-padlock]'), `boundary ${i} padlock`).not.toBeNull();
    }

    // Dragging boundary 0 does not change styles
    dragElement(t.win, t.overlay().querySelector('[data-grid-boundary="0"]'), [200, 150], [260, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);
  });
});

describe('E4: repeat() write-out with tracksNote and line-name preservation', () => {
  it('writes out repeat(12, 1fr) when track 3 is edited to 2fr, emits tracksNote, and formats the AI line', { timeout: 30_000 }, async () => {
    const t = await boot();
    const el = t.el('rep12');
    const resolved12 = Array(12).fill('100px').join(' ');
    stubResolvedTracks(t.win, el, 'grid-template-columns', 'repeat(12, 1fr)', resolved12);
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const pop = t.popover();
    // Track 3 is expanded index 2 (0-based)
    const inst3 = pop.querySelector('[data-grid-repeat-instance="0:2"]');
    expect(inst3).not.toBeNull();
    const valInput = inst3.querySelector('[data-grid-repeat-track-value]');
    valInput.value = '2';
    valInput.dispatchEvent(new t.win.Event('change', { bubbles: true }));

    const expectedVal = '1fr 1fr 2fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr';
    const expectedNote = 'repeat(12, 1fr) written out as 12 tracks to change track 3 to 2fr';
    expect(el.style.getPropertyValue('grid-template-columns')).toBe(expectedVal);

    const notice = pop.querySelector('[data-grid-editor-notice]');
    expect(notice.style.display).toBe('block');
    expect(notice.textContent).toBe(expectedNote);

    const changes = t.se.getChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].tracksNote).toBe(expectedNote);

    // Attach and feed into indicator formatter to confirm `    tracks: ...` line after token line
    attach(t);
    expect(t.attached).toHaveLength(1);
    const attData = t.attached[0].data;
    rt.close();
    rt = null;

    rt = await loadIndicator();
    const { win, ind, root, sockets } = rt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    ind.addAttachment('style-edit', attData);
    ind.setMessage('Widen column 3');
    press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    const last = sent[sent.length - 1];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    expect(msg).toContain('    tracks: ' + expectedNote);
  });

  it('preserves line names per track when writing out a named repeat()', async () => {
    const t = await boot();
    const el = t.el('repNamed');
    stubResolvedTracks(t.win, el, 'grid-template-columns', 'repeat(3, [col-start] 1fr [col-end])', '200px 200px 200px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const inst2 = t.popover().querySelector('[data-grid-repeat-instance="0:1"]');
    const valInput = inst2.querySelector('[data-grid-repeat-track-value]');
    valInput.value = '2';
    valInput.dispatchEvent(new t.win.Event('change', { bubbles: true }));

    expect(el.style.getPropertyValue('grid-template-columns')).toBe(
      '[col-start] 1fr [col-end col-start] 2fr [col-end col-start] 1fr [col-end]'
    );
    expect(t.se.getChanges()[0].tracksNote).toBe(
      'repeat(3, [col-start] 1fr [col-end]) written out as 3 tracks to change track 2 to 2fr'
    );
  });
});

describe('E4: RTL mirroring, count mismatch, auto-fill, subgrid, and 48-track cap', () => {
  it('mirrors track boxes and boundary drag direction for direction: rtl', async () => {
    const t = await boot();
    const el = t.el('rtlGrid');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 1fr', '200px 200px', { direction: 'rtl' });
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const ov = t.overlay();
    expect(ov.getAttribute('data-grid-overlay-rtl')).toBe('1');
    const box0 = ov.querySelector('[data-grid-track-box="0"]');
    const box1 = ov.querySelector('[data-grid-track-box="1"]');
    // In RTL, track 0 is on the right (left=300) and track 1 is on the left (left=100)
    expect(parseFloat(box0.style.left)).toBe(300);
    expect(parseFloat(box1.style.left)).toBe(100);

    // Dragging boundary 0 to the LEFT (dx = -40) widens track 0 from 200px to 240px in RTL
    const b0 = ov.querySelector('[data-grid-boundary="0"]');
    dragElement(t.win, b0, [300, 150], [260, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('240px 1fr');
  });

  it('shows a read-only overlay with a notice when authored and resolved track counts mismatch', async () => {
    const t = await boot();
    const el = t.el('frFr');
    // Authored has 2 tracks (1fr 1fr), resolved has 3 tracks (implicit track present)
    stubResolvedTracks(t.win, el, 'grid-template-columns', '1fr 1fr', '150px 150px 100px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const ov = t.overlay();
    expect(ov.getAttribute('data-grid-overlay-readonly')).toBe('1');
    const notice = ov.querySelector('[data-grid-overlay-notice]');
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain('Read-only overlay');

    const b0 = ov.querySelector('[data-grid-boundary="0"]');
    expect(b0.getAttribute('data-grid-boundary-readonly')).toBe('1');
    dragElement(t.win, b0, [250, 150], [290, 150]);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('');
  });

  it('keeps repeat(auto-fill, ...) read-only on page but editable in the list, shows subgrid read-only, and caps overlay at 48 tracks', async () => {
    const t = await boot();

    t.win.eval(shipped("style-editor-ext-autorepeat.js"));
    // 1. auto-fill: read-only overlay, editable in list
    const elAf = t.el('autoFill');
    stubResolvedTracks(t.win, elAf, 'grid-template-columns', 'repeat(auto-fill, minmax(100px, 1fr))', '100px 100px 100px 100px');
    t.se.open(elAf);
    await tick(10);
    press(t.win, t.gridBtn());
    expect(t.overlay().getAttribute('data-grid-overlay-readonly')).toBe('1');
    const minVal = t.popover().querySelector('[data-grid-track-min-value]');
    expect(t.overlay().textContent).toContain('auto-fill · 4 tracks at this width');
    minVal.value = '150';
    minVal.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    expect(elAf.style.gridTemplateColumns).toContain('150px');
    expect(t.se.getChanges()).toHaveLength(0);
    minVal.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    expect(elAf.style.getPropertyValue('grid-template-columns')).toBe('repeat(auto-fill, minmax(150px, 1fr))');

    t.popover().querySelector('[data-auto-repeat] button:last-child').click();
    expect(elAf.style.gridTemplateColumns).toBe('repeat(auto-fit, minmax(150px, 1fr))');

    // 2. subgrid: shown, not editable
    t.se.close();
    const elSub = t.el('subgrid');
    stubResolvedTracks(t.win, elSub, 'grid-template-columns', 'subgrid', '200px 200px');
    t.se.open(elSub);
    await tick(10);
    press(t.win, t.gridBtn());
    expect(t.popover().querySelector('[data-grid-subgrid]')).not.toBeNull();
    expect(t.popover().querySelector('[data-grid-add]').disabled).toBe(true);
    expect(t.overlay().getAttribute('data-grid-overlay-readonly')).toBe('1');

    // 3. Cap at 48 tracks with notice
    t.se.close();
    const elCap = t.el('capGrid');
    const resolved60 = Array(60).fill('10px').join(' ');
    stubResolvedTracks(t.win, elCap, 'grid-template-columns', 'repeat(60, 10px)', resolved60);
    t.se.open(elCap);
    await tick(10);
    press(t.win, t.gridBtn());
    const ovCap = t.overlay();
    expect(ovCap.getAttribute('data-grid-overlay-capped')).toBe('1');
    expect(ovCap.querySelectorAll('[data-grid-track-box]')).toHaveLength(48);
    expect(ovCap.querySelector('[data-grid-overlay-notice]').textContent).toContain('48 of 60');
  });
});

describe('E4: single-step history, exact undo/redo, and list editor operations', () => {
  it('commits one history step per adjustment and undo restores each step exactly', async () => {
    const t = await boot();
    const el = t.el('lenFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 1fr', '200px 184px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const pop = t.popover();

    // Step 1: Add a track -> '200px 1fr 1fr'
    press(t.win, pop.querySelector('[data-grid-add]'));
    const s1 = el.style.getPropertyValue('grid-template-columns');
    expect(s1).toBe('200px 1fr 1fr');

    // Step 2: Edit line name on track 0 (case preserved) -> '[MainStart] 200px 1fr 1fr'
    const track = pop.querySelector('[data-grid-track-row="0"]');
    expect(track.querySelector('[data-grid-line-names]')).toBeNull();
    press(t.win, [...track.querySelectorAll('button')].find(b => b.textContent === '+ Line names'));
    const ln0 = pop.querySelector('[data-grid-line-names="0"]');
    ln0.value = 'MainStart';
    ln0.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    const s2 = el.style.getPropertyValue('grid-template-columns');
    expect(s2).toBe('[MainStart] 200px 1fr 1fr');

    // Step 3: Change track 1 type from fr to minmax -> '[MainStart] 200px minmax(0, 1fr) 1fr'
    const row1 = pop.querySelector('[data-grid-track-row="1"]');
    const typeSel1 = row1.querySelector('[data-grid-track-type]');
    typeSel1.value = 'minmax';
    typeSel1.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    const s3 = el.style.getPropertyValue('grid-template-columns');
    expect(s3).toBe('[MainStart] 200px minmax(0, 1fr) 1fr');

    // Step 4: Edit trailing line names -> '[MainStart] 200px minmax(0, 1fr) 1fr [GridEnd]'
    press(t.win, [...pop.querySelectorAll('button')].filter(b => b.textContent === '+ Line names').pop());
    const trail = pop.querySelector('[data-grid-trailing-names]');
    trail.value = 'GridEnd';
    trail.dispatchEvent(new t.win.Event('change', { bubbles: true }));
    const s4 = el.style.getPropertyValue('grid-template-columns');
    expect(s4).toBe('[MainStart] 200px minmax(0, 1fr) 1fr [GridEnd]');

    // Step 5: Remove track 2 -> '[MainStart] 200px minmax(0, 1fr) [GridEnd]'
    const action = pop.querySelector('[data-grid-track-remove]');
    expect([action.style.width, action.style.height]).toEqual(['24px', '24px']);
    expect(pop.querySelector('[data-popover-close]').style.width).toBe('28px');
    press(t.win, pop.querySelector('[data-grid-track-remove="2"]'));
    const s5 = el.style.getPropertyValue('grid-template-columns');
    expect(s5).toBe('[MainStart] 200px minmax(0, 1fr) [GridEnd]');

    // Undo step by step: exact reverse restoration
    undo(t);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe(s4);
    undo(t);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe(s3);
    undo(t);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe(s2);
    undo(t);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe(s1);
    undo(t);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);

    // Redo restores Step 1
    redo(t);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe(s1);
  });
});

describe('E4: gap handles, 8px minimum hit width at gap 0, and gap shorthand -> longhand', () => {
  it('gives gap handles an 8px hit width even when gap is 0', async () => {
    const t = await boot();
    const el = t.el('gapZero');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 200px', '200px 200px', {
      props: { 'column-gap': '0px', gap: '0px' },
    });
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const gh = t.overlay().querySelector('[data-grid-gap-handle="0"]');
    expect(gh).not.toBeNull();
    expect(parseFloat(gh.style.width)).toBeGreaterThanOrEqual(8);

    // Dragging from 0px by +12px sets column-gap: 12px
    dragElement(t.win, gh, [300, 150], [312, 150]);
    expect(el.style.getPropertyValue('column-gap')).toBe('12px');
    expect(el.style.getPropertyValue('gap')).toBe('');
  });

  it('emits column-gap longhand when authored via gap shorthand and indicator names the shorthand', { timeout: 30_000 }, async () => {
    const t = await boot();
    const el = t.el('gapSh');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 200px', '200px 200px');

    const src = t.se.authoredSource(el, 'column-gap', '');
    expect(src.selector).toBe('.g-gap-sh');
    expect(src.via).toBe('gap');

    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const gh = t.overlay().querySelector('[data-grid-gap-handle="0"]');
    expect(gh).not.toBeNull();
    expect(gh.getAttribute('data-grid-gap-prop')).toBe('column-gap');

    // Drag +8px from 16px -> 24px
    dragElement(t.win, gh, [308, 150], [316, 150]);
    expect(el.style.getPropertyValue('column-gap')).toBe('24px');
    expect(el.style.getPropertyValue('gap')).toBe('');

    const changes = t.se.getChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].property).toBe('column-gap');
    expect(changes[0].current).toBe('24px');
    expect(changes[0].source.via).toBe('gap');

    // Attach and verify indicator formats the shorthand rule line
    attach(t);
    const attData = t.attached[0].data;
    rt.close();
    rt = null;

    rt = await loadIndicator();
    const { win, ind, root, sockets } = rt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    ind.addAttachment('style-edit', attData);
    ind.setMessage('Widen grid gap');
    press(win, root.querySelector('.__devtool-send'));

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    const last = sent[sent.length - 1];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    expect(msg).toContain('  column-gap: ');
    expect(msg).toContain('rule: .g-gap-sh');
    expect(msg).toContain('sets gap: 16px');
    expect(msg).toContain('(column-gap is set through the gap shorthand)');
  });
});

describe('E4: open & emit guards (including probe misread minmax(0, 1fr) vs 1fr) and Escape order', () => {
  it('refuses open when the probe misreads minmax(0, 1fr) as 1fr even though computed widths match', async () => {
    const t = await boot();
    const el = t.el('minmaxFr');
    // Both 'minmax(0, 1fr) minmax(0, 1fr)' and '1fr 1fr' resolve to '200px 200px'
    stubResolvedTracks(t.win, el, 'grid-template-columns', 'minmax(0, 1fr) minmax(0, 1fr)', '200px 200px', {
      resolveFor: (v) => (v === '1fr 1fr' ? '200px 200px' : v),
    });

    // Simulate a parser/serialiser bug that collapses minmax(0, 1fr) to 1fr
    const origParse = t.se._css.parseTrackList;
    const origSer = t.se._css.serialiseTrackList;
    t.se._css.parseTrackList = (s) => origParse(String(s || '').replace(/minmax\(\s*0\s*,\s*(\d+(?:\.\d+)?fr)\s*\)/g, '$1'));
    t.se._css.serialiseTrackList = (m) => origSer(m);
    try {
      t.se.open(el);
      await tick(10);
      expect(t.gridBtn()).toBeNull();
      const notice = t.row('grid-template-columns').querySelector('[data-grid-notice]');
      expect(notice).not.toBeNull();
      expect(notice.textContent).toContain('cannot be edited visually');
    } finally {
      t.se._css.parseTrackList = origParse;
      t.se._css.serialiseTrackList = origSer;
    }
  });

  it('refuses unrendered elements, !important page rules on open, and model-mismatch on emit', async () => {
    const t = await boot();

    // 1. Unrendered element
    t.se.open(t.el('hiddenGrid'));
    await tick(10);
    expect(t.gridBtn()).toBeNull();
    expect(t.row('grid-template-columns').querySelector('[data-grid-notice]').textContent).toContain('not rendered');

    // 2. !important rule caught by open sentinel
    t.se.close();
    t.se.open(t.el('impGrid'));
    await tick(10);
    expect(t.gridBtn()).toBeNull();
    expect(t.row('grid-template-columns').querySelector('[data-grid-notice]').textContent).toBe(
      'this property cannot be previewed on this element'
    );

    // 3. Emit guard refuses when output does not match model
    t.se.close();
    const el = t.el('lenFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 1fr', '200px 184px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());
    const pop = t.popover();

    const origSer = t.se._css.serialiseTrackList;
    t.se._css.serialiseTrackList = () => '999px 999px';
    try {
      press(t.win, pop.querySelector('[data-grid-add]'));
    } finally {
      t.se._css.serialiseTrackList = origSer;
    }
    expect(t.se.getChanges()).toHaveLength(0);
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('');
    expect(pop.querySelector('[data-grid-editor-notice]').textContent).toContain('did not match model');
  });

  it('Escape cancels an active drag first, then closes the grid popover & overlay, leaving the panel open', async () => {
    const t = await boot();
    const el = t.el('lenFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 1fr', '200px 184px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const b0 = t.overlay().querySelector('[data-grid-boundary="0"]');
    // Start a drag without releasing
    b0.dispatchEvent(new t.win.MouseEvent('pointerdown', { bubbles: true, composed: true, clientX: 300, clientY: 150 }));
    t.win.document.dispatchEvent(new t.win.MouseEvent('pointermove', { bubbles: true, composed: true, clientX: 360, clientY: 150 }));
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('260px 1fr');

    // 1st Escape: cancels the active drag and restores preview; popover stays open
    key(t, 'Escape');
    expect(el.style.getPropertyValue('grid-template-columns')).toBe('');
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.popover()).not.toBeNull();
    expect(t.overlay()).not.toBeNull();

    // 2nd Escape: closes popover and removes on-page overlay; panel stays open
    key(t, 'Escape');
    expect(t.popover()).toBeNull();
    expect(t.overlay()).toBeNull();
    expect(t.panel()).not.toBeNull();
  });

  it('renders grid overlay below the Inspect panel and its popovers using __devtoolTokens.z scale', async () => {
    const t = await boot();
    const el = t.el('lenFr');
    stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 1fr', '200px 184px');
    t.se.open(el);
    await tick(10);
    press(t.win, t.gridBtn());

    const tokensZ = t.win.__devtoolTokens.z;
    const panelZ = parseInt(t.panel().style.zIndex, 10);
    const popoverZ = parseInt(t.popover().style.zIndex, 10);
    const overlayZ = parseInt(t.overlay().style.zIndex, 10);

    expect(Object.values(tokensZ)).toContain(overlayZ);
    expect(overlayZ).toBe(tokensZ.overlay);
    expect(overlayZ).toBeLessThan(panelZ);
    expect(overlayZ).toBeLessThan(popoverZ);
  });
});

it('keeps grid open across nested unit menu Escape and selection', async () => {
  const t = await boot();
  t.se.open(t.el('lenFr'));
  press(t.win, t.gridBtn());
  const button = t.popover().querySelector('[data-grid-track-unit][data-unit-button]');
  press(t.win, button);
  const menu = () => t.root.querySelector('[data-unit-menu]');
  menu().dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
  expect(menu()).toBeNull();
  expect(t.popover()).toBeTruthy();
  press(t.win, button);
  press(t.win, menu().querySelector('[data-unit-option=rem]'));
  expect(t.popover()).toBeTruthy();
  expect(t.el('lenFr').style.gridTemplateColumns).toBe('200rem 1fr');
});

it('offers the same unit menu for fit-content limits', async () => {
  const t = await boot();
  t.se.open(t.el('intrinsic'));
  press(t.win, t.gridBtn());
  press(t.win, t.popover().querySelector('[data-grid-track-fit-unit][data-unit-button]'));
  press(t.win, t.root.querySelector('[data-unit-option="%"]'));
  expect(t.el('intrinsic').style.gridTemplateColumns).toContain('fit-content(200%)');
});

it('keeps disabled tracks through a reorder, reopen and undo', async () => {
  const t = await boot();
  const el = t.el('lenFr');
  t.se.open(el);
  press(t.win, t.gridBtn());
  const find = attr => t.popover().querySelector('[data-grid-track-' + attr + ']');
  find('toggle').click();
  expect(el.style.gridTemplateColumns).toBe('1fr');
  find('drag').dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true }));
  t.popover().querySelector('[data-popover-close]').click();
  press(t.win, t.gridBtn());
  find('toggle="1"').click();
  expect(el.style.gridTemplateColumns).toBe('1fr 200px');
  t.se.undo();
  expect(el.style.gridTemplateColumns).toBe('1fr');
  expect(find('toggle="1"').getAttribute('aria-checked')).toBe('false');
});

it('keeps the grid sheet and scroll while showing live track sizes in the strip', async () => {
  const t = await boot();
  const el = t.el('lenFr');
  el.getBoundingClientRect = () => ({left:0,top:100,right:1024,bottom:600,width:1024,height:500});
  stubResolvedTracks(t.win, el, 'grid-template-columns', '200px 1fr', '200px 808px');
  t.se.open(el);
  const panel = t.panel();
  panel.getBoundingClientRect = () => {
    const left = parseFloat(panel.style.left);
    return {left, right:left+360, top:100, bottom:650, width:360, height:550};
  };
  press(t.win, t.gridBtn());
  const move = t.popover().querySelector('[data-grid-move-panel]');
  expect(move.hidden).toBe(false);
  expect([...t.overlay().querySelectorAll('[data-track-size]')].map(n => n.textContent)).toEqual(['200px','1fr']);
  expect(t.popover().querySelector('[data-grid-track-row="1"] [data-ui-kit=suffix]')).toBeNull();
  move.click();
  expect(panel.style.left).toBe('20px');
  move.click();
  expect(parseFloat(panel.style.left)).toBeGreaterThan(500);
  const pointer = (type, x, node = t.win.document) => node.dispatchEvent(new t.win.MouseEvent(type,
    {bubbles:true, composed:true, clientX:x, clientY:250}));
  pointer('pointerdown', 200, t.overlay().querySelector('[data-grid-boundary="0"]'));
  pointer('pointermove', 800);
  const strip = () => panel.parentNode.querySelector('[data-drag-strip]');
  const sheet = t.popover();
  expect(panel.style.visibility).toBe('hidden');
  expect(strip().textContent).toContain('grid-template-columns');
  expect(strip().querySelector('button').textContent).toBe('Undo');
  const first = strip().textContent;
  pointer('pointermove', 450);
  expect(strip().textContent).not.toBe(first);
  pointer('pointercancel', 800);
  expect(panel.style.visibility).toBe('');
  expect(strip()).toBeNull();
  expect(t.popover()).toBe(sheet);
});

it.each(['boundary','gap-handle'])('skips the text corner and hides placement during a %s drag', async handle => {
  const t = await boot(), grid = t.el('lenFr');
  const child = grid.appendChild(t.win.document.createElement('div'));
  child.textContent = 'Label';
  child.getBoundingClientRect = () => ({left:100,top:100,right:300,bottom:200,width:200,height:100});
  t.win.Range.prototype.getClientRects = () => [{left:100,top:100,right:300,bottom:122}];
  stubResolvedTracks(t.win, grid, 'grid-template-columns','200px 1fr','200px 200px');
  t.se.open(grid);
  press(t.win,t.gridBtn());
  const chip = t.overlay().querySelector('[data-grid-place-button]');
  expect(chip).not.toBeNull();
  expect(parseFloat(chip.style.top)).toBeGreaterThanOrEqual(122);
  t.overlay().querySelector('[data-grid-' + handle + '="0"]').dispatchEvent(new t.win.MouseEvent('pointerdown'));
  expect(chip.style.visibility).toBe('hidden');
  t.win.document.dispatchEvent(new t.win.MouseEvent('pointercancel'));
  expect(chip.style.visibility).toBe('');
  child.getBoundingClientRect = () => ({left:100,top:100,right:111,bottom:200,width:11,height:100});
  t.win.dispatchEvent(new t.win.Event('resize'));
  expect(t.overlay().querySelector('[data-grid-place-button]')).toBeNull();
});
