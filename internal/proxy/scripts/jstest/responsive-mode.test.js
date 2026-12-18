// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
//
// responsive.js clusterCauses + responsive-mode.js workbench: per-element
// overflow findings collapse to the few constraints causing them; the stage
// geometry and the edge drag stay correct under CSS zoom on <html>; the
// hand-off carries the causes and never fails silently.
//
// jsdom has no layout, so element boxes come from a data-r="left,top,w,h"
// attribute read by a stubbed getBoundingClientRect, and the page's
// scrollWidth / innerWidth are stubbed per case.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The broken dashboard of the drag-resize demo, reduced: a 220px sidebar grid,
// three cards that cannot stack, a 640px-min table, all at a 375px viewport.
const DASHBOARD = `<!doctype html><html><head><style>
  .layout { display: grid; grid-template-columns: 220px 1fr; }
  .cards { display: grid; grid-template-columns: repeat(3, 1fr); }
  .stack { display: grid; grid-template-columns: minmax(0, 1fr); }
  table { min-width: 640px; }
</style></head><body>
<div class="layout" data-r="0,60,375,900">
  <aside data-r="0,60,220,900">nav</aside>
  <main data-r="220,60,737,900">
    <div class="cards" data-r="248,120,680,120">
      <div class="card" data-r="248,120,210,120">Revenue</div>
      <div class="card" data-r="474,120,210,120">Users</div>
      <div class="card" data-r="700,120,210,120">Tickets</div>
    </div>
    <div class="stack" data-r="248,260,680,40"><span data-r="248,260,10,10">ok</span></div>
    <div class="panel" data-r="248,320,680,300">
      <table data-r="268,340,640,200"><tr data-r="268,340,640,40"><td data-r="268,340,160,40">Globex</td><td data-r="428,340,480,40">$4,200</td></tr></table>
    </div>
  </main>
</div>
</body></html>`;

function stubLayout(win, { innerWidth, pageWidth }) {
  win.Element.prototype.getBoundingClientRect = function() {
    const r = (this.getAttribute && this.getAttribute('data-r')) || '';
    const [left, top, width, height] = r ? r.split(',').map(Number) : [0, 0, 0, 0];
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
  };
  Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => innerWidth });
  Object.defineProperty(win.document.documentElement, 'scrollWidth', { configurable: true, get: () => pageWidth() });
  Object.defineProperty(win.document.documentElement, 'clientWidth', { configurable: true, get: () => innerWidth });
}

function loadDetector(html, opts = {}) {
  rt = loadModules(['audit-utils', 'responsive'], { html, before: opts.before });
  for (const [k, e] of Object.entries(rt.errors)) throw new Error(`${k} failed to load: ${e}`);
  return rt.window;
}

describe('clusterCauses', () => {
  it('collapses every flagged element to the constraints that cause the overflow', () => {
    const win = loadDetector(DASHBOARD);
    stubLayout(win, { innerWidth: 375, pageWidth: () => 957 });
    const ns = win.__devtool_responsive;
    const findings = ns.detectOverflowIssues(win, 375);
    const flagged = findings.filter((f) => f.message.indexOf('horizontal scroll') !== -1);
    expect(flagged.length).toBeGreaterThanOrEqual(8); // the symptom flood

    const a = ns.clusterCauses(win, findings);
    expect(a.pageWidth).toBe(957);
    expect(a.viewportWidth).toBe(375);
    expect(a.overflow).toBe(582);
    expect(a.measured).toBe(false); // jsdom: no constructed stylesheets

    const byName = Object.fromEntries(a.causes.map((c) => [c.name, c]));
    expect(Object.keys(byName).sort()).toEqual(['.cards', '.layout', 'table']);
    expect(byName.table).toMatchObject({ kind: 'min-width', label: 'min-width 640px', property: 'min-width' });
    expect(byName['.layout']).toMatchObject({ kind: 'grid-fixed-track', label: 'fixed 220px column (aside)' });
    expect(byName['.layout'].highlightSelector).toMatch(/aside/);
    expect(byName['.cards']).toMatchObject({ kind: 'grid-columns', label: '3 columns that never stack' });
    // Near miss: a grid whose only track can shrink is not a cause.
    expect(a.causes.find((c) => c.name === '.stack')).toBeUndefined();

    // Every flagged element is explained by exactly one cause.
    const explained = a.causes.reduce((n, c) => n + c.affected, 0);
    expect(explained + a.unattributed).toBe(a.flagged);
    expect(byName.table.affected).toBe(4); // table, tr, both tds
    expect(a.causes.map((c) => c.n)).toEqual([1, 2, 3]);
    expect(a.headline).toBe('page 957px in a 375px viewport · +582px sideways scroll · 3 causes');
  });

  it('reports a fitting page with no causes', () => {
    const win = loadDetector('<!doctype html><html><body><p data-r="0,0,300,20">hi</p></body></html>');
    stubLayout(win, { innerWidth: 375, pageWidth: () => 375 });
    const ns = win.__devtool_responsive;
    const a = ns.clusterCauses(win, ns.detectOverflowIssues(win, 375));
    expect(a.causes).toEqual([]);
    expect(a.overflow).toBe(0);
    expect(a.headline).toBe('fits at 375px · no sideways scroll');
  });

  it('names unexplained overflow instead of dropping it', () => {
    const win = loadDetector('<!doctype html><html><body><div class="wide" data-r="0,0,900,40"><b data-r="0,0,900,20">x</b></div></body></html>');
    stubLayout(win, { innerWidth: 375, pageWidth: () => 900 });
    const ns = win.__devtool_responsive;
    const a = ns.clusterCauses(win, ns.detectOverflowIssues(win, 375));
    expect(a.causes).toHaveLength(1);
    expect(a.causes[0]).toMatchObject({ kind: 'overflow', name: '.wide', affected: 2 });
    expect(a.causes[0].label).toBe('ends 525px past the edge');
  });

  // Constructed stylesheets measure each cause. adoptedStyleSheets is a LIVE
  // array in Chrome; restoring from a reference to it left the relax sheet
  // adopted and the page permanently "fixed". The emulation below is live too.
  it('measures forcesPx through a temporary adopted sheet and removes it', () => {
    const win = loadDetector(DASHBOARD);
    const live = [];
    let relaxed = '';
    win.CSSStyleSheet = class { replaceSync(t) { this.text = t; } };
    Object.defineProperty(win.document, 'adoptedStyleSheets', {
      configurable: true,
      get: () => live,
      set: (v) => { const copy = Array.from(v); live.length = 0; live.push(...copy); },
    });
    // Page width model: 375 + what each un-relaxed constraint forces. A
    // constraint is relaxed when an adopted rule's selector resolves to it.
    const doc = win.document;
    const forces = [[doc.querySelector('table'), 300], [doc.querySelector('.layout'), 180], [doc.querySelector('.cards'), 0]];
    stubLayout(win, {
      innerWidth: 375,
      pageWidth: () => {
        relaxed = live.map((s) => s.text || '').join('\n');
        const hit = new Set(relaxed.split('\n').filter(Boolean).map((line) => doc.querySelector(line.split(' {')[0])));
        return 375 + forces.reduce((n, [el, px]) => n + (hit.has(el) ? 0 : px), 0);
      },
    });
    const ns = win.__devtool_responsive;
    const a = ns.clusterCauses(win, ns.detectOverflowIssues(win, 375));
    expect(a.measured).toBe(true);
    expect(live).toHaveLength(0);                   // relax sheet gone
    expect(win.document.documentElement.scrollWidth).toBe(855); // page back to broken
    expect(a.causes.map((c) => [c.name, c.forcesPx])).toEqual([['table', 300], ['.layout', 180]]); // .cards forces 0: dropped
  });

  // forcesPx overlaps (both constraints push the same page edge), so the
  // per-cause numbers never summed to the headline. savesPx relaxes the
  // causes cumulatively, biggest saving first: the slices plus the
  // unexplained remainder add up to the overflow exactly.
  it('reconciles the causes so their savings add up to the overflow', () => {
    const win = loadDetector(DASHBOARD);
    const live = [];
    win.CSSStyleSheet = class { replaceSync(t) { this.text = t; } };
    Object.defineProperty(win.document, 'adoptedStyleSheets', {
      configurable: true,
      get: () => live,
      set: (v) => { const copy = Array.from(v); live.length = 0; live.push(...copy); },
    });
    const doc = win.document;
    const table = doc.querySelector('table');
    const layout = doc.querySelector('.layout');
    // Overlapping model: the page is as wide as the WIDER of the two
    // constraints, plus 50px no rule explains.
    stubLayout(win, {
      innerWidth: 375,
      pageWidth: () => {
        const text = live.map((x) => x.text || '').join('\n');
        const hit = new Set(text.split('\n').filter(Boolean).map((line) => doc.querySelector(line.split(' {')[0])));
        return 375 + 50 + Math.max(hit.has(table) ? 0 : 300, hit.has(layout) ? 0 : 200);
      },
    });
    const ns = win.__devtool_responsive;
    const a = ns.clusterCauses(win, ns.detectOverflowIssues(win, 375));
    expect(a.overflow).toBe(350);
    expect(a.measured).toBe(true);
    expect(a.reconciled).toBe(true);
    expect(live).toHaveLength(0); // every temporary sheet removed
    const byName = Object.fromEntries(a.causes.map((c) => [c.name, c]));
    // The old numbers overlap: 300 + 200 + 50 ≠ 350.
    expect(byName.table.forcesPx + byName['.layout'].forcesPx).toBe(500);
    // The new ones add up, in fix order.
    expect(a.causes.map((c) => c.name).slice(0, 2)).toEqual(['table', '.layout']);
    expect(byName.table.savesPx).toBe(100);
    expect(byName['.layout'].savesPx).toBe(200);
    expect(a.residualPx).toBe(50);
    const sum = a.causes.reduce((n, c) => n + (c.savesPx || 0), 0) + a.residualPx;
    expect(sum).toBe(a.overflow);
    // Plain-language title and the relaxation rule the preview uses.
    expect(byName.table.title).toBe("Can't shrink below 640px");
    expect(byName.table.relax).toBe('min-width: 0 !important;');
  });

  it('parses the page breakpoints from @media rules', () => {
    const win = loadDetector(`<!doctype html><html><head><style>
      @media (max-width: 700px) { a { color: red } }
      @media (min-width: 48em) { a { color: blue } }
      @media screen and (width >= 1200px) { a { color: green } }
    </style></head><body></body></html>`);
    expect(win.__devtool_responsive.parseBreakpoints(win)).toEqual([700, 768, 1200]);
  });
});

describe('detents and spill geometry', () => {
  it('pulls a drag onto a preset or breakpoint within the radius only', () => {
    rt = loadModules(['ui-tokens', 'ui-kit', 'audit-utils', 'responsive', 'responsive-mode']);
    const g = rt.window.__devtool_responsive._geometry;
    const ds = [{ width: 375, label: 'Phone' }, { width: 700, label: '@700' }];
    expect(g.snapWidth(378.4, ds, 4)).toMatchObject({ width: 375, detent: { label: 'Phone' } });
    expect(g.snapWidth(697, ds, 4).width).toBe(700);
    expect(g.snapWidth(380, ds, 4)).toEqual({ width: 380, detent: null }); // just outside
    expect(g.snapWidth(100, ds, 4).width).toBe(320);                        // clamped
  });

  it('draws the spill to scale when it fits and says so when it is compressed', () => {
    rt = loadModules(['ui-tokens', 'ui-kit', 'audit-utils', 'responsive', 'responsive-mode']);
    const g = rt.window.__devtool_responsive._geometry;
    expect(g.spillGeometry(300, 1, 400)).toMatchObject({ drawn: 300, compressed: false, ratio: 1 });
    const c = g.spillGeometry(582, 1, 400);
    expect(c.drawn).toBe(400);
    expect(c.compressed).toBe(true);
    expect(c.ratio).toBeCloseTo(400 / 582, 5);
    expect(g.spillGeometry(0, 1, 400)).toMatchObject({ drawn: 0, compressed: false });
  });
});

describe('stage geometry under CSS zoom', () => {
  it('centres the frame in CSS px and keeps the drag linear', () => {
    rt = loadModules(['ui-tokens', 'audit-utils', 'responsive', 'responsive-mode']);
    const g = rt.window.__devtool_responsive._geometry;
    // Visual host rect of a 1280x900 CSS stage at zoom 1.5.
    const host = { left: 0, top: 150, width: 1920, height: 1350 };
    const L = g.computeStageLayout(host, 1.5, 375, { padX: 24, rulerH: 34, padBottom: 18 });
    expect(L.cx).toBe(640);
    expect(L.left).toBe(640 - 375 / 2);
    expect(L.top).toBe(100 + 34);
    expect(L.scale).toBe(1);
    // Wider than the stage: real CSS width kept, scaled for display.
    const W = g.computeStageLayout(host, 1.5, 1920, { padX: 24, rulerH: 34, padBottom: 18 });
    expect(W.width).toBe(1920);
    expect(W.scale).toBeCloseTo((1280 - 48) / 1920, 5);
    expect(W.left).toBeCloseTo(24, 5);
    // 75 visual px right at zoom 1.5 = 50 CSS px per edge = +100 width.
    expect(g.dragWidthFor({ x: 900, width: 375, zoom: 1.5, scale: 1, side: 1 }, 975)).toBe(475);
    expect(g.dragWidthFor({ x: 900, width: 375, zoom: 1.5, scale: 1, side: -1 }, 975)).toBe(275);
  });
});

// The workbench mounted against a fake shell content frame, with the shell
// zoomed 1.5x: every rect the code reads is visual (1.5x) px.
async function openWorkbench({ send, page, frameHtml, stageW = 1280, stageH = 800 } = {}) {
  rt = loadModules(['ui-tokens', 'ui-kit', 'audit-utils', 'responsive', 'responsive-mode'], {
    html: '<!doctype html><html><body><iframe id="__devtool_content_frame"></iframe></body></html>',
    before: (win) => {
      win.console.error = () => {};
      win.__devtool_context = {
        role: 'chrome',
        isChrome: () => true,
        isContent: () => false,
        activeContent: () => null,
        shellExport: () => null,
        contentFrame: () => win.document.getElementById('__devtool_content_frame'),
        contentURL: () => null,
      };
      win.__devtool_core = { sent: [], send: send || function(t, d) { this.sent.push({ t, d }); return true; } };
    },
  });
  for (const [k, e] of Object.entries(rt.errors)) throw new Error(`${k} failed to load: ${e}`);
  const win = rt.window;
  const Z = 1.5;
  win.Element.prototype.getBoundingClientRect = function() {
    const s = this.style;
    if (this.getAttribute('data-agnt-resp') === 'stage') {
      return { left: 0, top: 100 * Z, width: stageW * Z, height: stageH * Z, right: stageW * Z, bottom: (100 + stageH) * Z };
    }
    const w = parseFloat(s.width) || 0;
    const l = parseFloat(s.left) || 0;
    return { left: l * Z, top: 0, width: w * Z, height: 1, right: (l + w) * Z, bottom: 1 };
  };
  const frame = win.document.getElementById('__devtool_content_frame');
  const fwin = frame.contentWindow;
  if (frameHtml) {
    fwin.document.open();
    fwin.document.write(frameHtml);
    fwin.document.close();
  }
  // The framed page sees exactly the frame's CSS width; its scrollWidth is
  // whatever the case's page model says for that viewport.
  const model = { page: page || ((vw) => Math.max(vw, 957)) };
  const vw = () => parseFloat(frame.style.width) || 768;
  Object.defineProperty(fwin, 'innerWidth', { configurable: true, get: vw });
  Object.defineProperty(fwin.document.documentElement, 'scrollWidth', { configurable: true, get: () => model.page(vw(), fwin) });
  Object.defineProperty(fwin.document.documentElement, 'clientWidth', { configurable: true, get: vw });
  const ns = win.__devtool_responsive;
  ns.open();
  return { win, ns, frame, fwin, model, root: win.document };
}

const q = (doc, sel) => doc.querySelector(sel);
const text = (doc, sel) => (doc.querySelector(sel) || {}).textContent || '';

describe('workbench', () => {
  it('opens a distinct preview when Inspect itself owns the content window', async () => {
    const { win, ns } = await openWorkbench();
    ns.close();
    win.__devtool_context.contentFrame = () => ({ contentWindow: win });
    win.__devtool_context.cleanURL = url => url;
    ns.openAtWidth(390);
    const preview = win.document.getElementById('__devtool_responsive_frame');
    expect(preview.style.width).toBe('390px');
    expect(ns.getFrameWindow()).toBe(preview.contentWindow);
    expect(ns.getFrameWindow()).not.toBe(win);
    ns.close();
  });

  it('lays the adopted frame out centred in CSS px at zoom 1.5 and drags 1:1', async () => {
    const { win, ns, frame } = await openWorkbench();
    // Focus rests on the stage, not on a toolbar button that would look selected.
    expect(win.document.activeElement && win.document.activeElement.getAttribute('data-agnt-resp')).toBe('stage');
    ns.setWidth(375);
    expect(frame.style.width).toBe('375px');
    // Stage is 1280 CSS px wide, centre 640: left = 640 - 187.5.
    expect(parseFloat(frame.style.left)).toBeCloseTo(452.5, 2);
    expect(ns.getState().frame.zoom).toBe(1.5);

    const handle = win.document.querySelector('[title="Drag to resize width"]');
    expect(handle).toBeTruthy();
    expect(win.document.querySelectorAll('[title="Drag to resize width"]')).toHaveLength(1);
    const ev = (type, x) => new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 400 });
    handle.dispatchEvent(ev('mousedown', 1000));
    win.document.dispatchEvent(ev('mousemove', 1075));
    await wait(40);
    win.document.dispatchEvent(ev('mouseup', 1075));
    expect(ns.getState().width).toBe(475);
    expect(parseFloat(frame.style.left)).toBeCloseTo(640 - 237.5, 2); // still centred
    ns.close();
    expect(frame.getAttribute('style') || '').toBe('');
  });

  it('sends causes and headline, and surfaces a failed send', async () => {
    const { win, ns } = await openWorkbench();
    ns.setWidth(414);
    ns.send();
    const core = win.__devtool_core;
    expect(core.sent.map((s) => s.t)).toContain('responsive_request');
    const req = core.sent.find((s) => s.t === 'responsive_request').d;
    expect(req).toHaveProperty('causes');
    expect(req).toHaveProperty('headline');
    expect(req.width).toBe(414);
    expect(ns.getState().lastSent.width).toBe(414);
    ns.close();
    rt.close();

    const failing = await openWorkbench({ send: () => false });
    const res = failing.ns.send();
    expect(res.sent).toBe(false);
    const receipt = failing.win.document.querySelector('[data-agnt-resp="receipt"]');
    expect(receipt && receipt.textContent).toMatch(/Not sent — agnt connection is down/);
  });

  it('toggleOverlays(false/true) restores the previous overlay mode', async () => {
    const { ns } = await openWorkbench();
    expect(ns.getState().overlayMode).toBe('causes');
    ns.setOverlayMode('all');
    expect(ns.toggleOverlays(false)).toBe(false);
    expect(ns.getState()).toMatchObject({ overlayMode: 'off', overlaysVisible: false });
    expect(ns.toggleOverlays(true)).toBe(true);
    expect(ns.getState().overlayMode).toBe('all');
  });
});

describe('live tier: every readout agrees while the width moves', () => {
  it('states the new width and overflow on the same frame, before causes settle', async () => {
    const { ns, root } = await openWorkbench();
    ns.setWidth(375);
    await wait(320);                          // settle at 375
    expect(ns.getState()).toMatchObject({ measuring: false, overflow: 582, analysisWidth: 375 });

    ns.setWidth(500);                         // no wait: mid-drag
    const st = ns.getState();
    expect(st.measuring).toBe(true);
    expect(st.live).toMatchObject({ width: 500, overflow: 457 });
    expect(text(root, '[data-agnt-resp="verdict"]')).toMatch(/^457px/);
    expect(text(root, '[data-agnt-resp="readout"]')).toMatch(/^500/);
    expect(q(root, '[data-agnt-resp="spill"]').getAttribute('data-overflow')).toBe('457');
    expect(text(root, '[data-agnt-resp="equation"]')).toBe('Measuring causes…');
    expect(q(root, '[data-agnt-resp="status"] [data-agnt-resp="spinner"]')).toBeTruthy();
    // The old 375px causes are not drawn at 500px.
    expect(root.querySelectorAll('[data-cause-callout]').length).toBe(0);

    ns.setWidth(1000);                        // past the page's width: fits, now
    expect(text(root, '[data-agnt-resp="status"]')).toMatch(/Fits/);
    expect(text(root, '[data-agnt-resp="verdict"]')).toBe('Fits horizontally at 1000px');
    expect(q(root, '[data-agnt-resp="spill"]').getAttribute('data-overflow')).toBe('0');
  });

  it('paints the ruler health ribbon from every width it measured', async () => {
    const { ns, root } = await openWorkbench();
    ns.setWidth(375);
    ns.setWidth(1000);
    const svg = q(root, '[data-agnt-resp="health"]');
    expect(svg).toBeTruthy();
    expect(svg.querySelectorAll('path')).toHaveLength(2); // red and green
  });
});

describe('send, recheck, verify', () => {
  it('makes Recheck the primary after a send and verifies only on a fresh same-width pass', async () => {
    const { win, ns, root, model } = await openWorkbench();
    const bus = win.__devtool_activity;
    const seen = [];
    bus.on('*', (ev) => seen.push(ev.kind));
    ns.setWidth(375);
    await wait(320);
    const primary = q(root, '[data-agnt-primary]');
    expect(primary.textContent).toMatch(/Send to AI/);
    primary.click();
    const req = win.__devtool_core.sent.find((x) => x.t === 'responsive_request').d;
    expect(req.ref).toMatch(/^resp-/);
    expect(req.overflow).toBe(582);
    expect(seen).toContain('message.sent');
    expect(q(root, '[data-agnt-primary]').textContent).toMatch(/Recheck 375px/);
    expect(q(root, '[data-agnt-resp="send-again"]').style.display).toBe('none'); // same width: Recheck, not a resend
    expect(ns.getState().receipt).toBe('sent');
    // No "Send to AI" text anywhere else (the demo clicks it by text).
    expect([...root.querySelectorAll('button')].filter((b) => /Send to AI/.test(b.textContent))).toHaveLength(0);

    // Elsewhere, the old pass is not presented as current.
    ns.setWidth(414);
    await wait(320);
    expect(text(root, '[data-agnt-resp="compare-note"]')).toBe('Sent at 375px');
    expect(ns.getState().receipt).toBe('sent');
    expect(q(root, '[data-agnt-primary]').textContent).toMatch(/Recheck 375px/);
    const again = q(root, '[data-agnt-resp="send-again"]');
    expect(again.style.display).toBe('');
    expect(again.textContent).toMatch(/Send 414px/);

    // The agent's fix lands; Recheck returns to 375 and measures now.
    model.page = (vw) => vw;
    q(root, '[data-agnt-primary]').click();
    const st = ns.getState();
    expect(st).toMatchObject({ width: 375, overflow: 0, receipt: 'verified' });
    expect(st.lastSent.outcome).toBe('fixed');
    expect(seen).toContain('check.verified');
    expect(bus.last('check.verified')).toMatchObject({ ref: req.ref, measure: '582 → 0px' });
    expect(text(root, '[data-agnt-resp="verdict"]')).toBe('375px viewport · sideways scroll 582 → 0px');
    expect(q(root, '[data-agnt-resp="spill"]').getAttribute('data-overflow')).toBe('0');
    expect(q(root, '[data-agnt-primary]').textContent).toMatch(/Check all widths/);
  });

  it('reports a partial improvement without verifying', async () => {
    const { win, ns, root, model } = await openWorkbench();
    ns.setWidth(375);
    await wait(320);
    ns.send();
    model.page = (vw) => vw + 120;
    ns.recheck();
    expect(ns.getState().receipt).not.toBe('verified');
    expect(text(root, '[data-agnt-resp="compare-note"]')).toBe('582 → 120px sideways scroll');
    expect(win.__devtool_activity.last('check.failed')).toMatchObject({ measure: '582 → 120px' });
  });
});

// A frame page with real causes: a 640px-min table and a fixed sidebar.
const FRAME_PAGE = `<!doctype html><html><head><style>
  .layout { display: grid; grid-template-columns: 220px 1fr; }
  table { min-width: 640px; }
</style></head><body>
<div class="layout" data-r="0,60,375,600"><aside data-r="0,60,220,600">nav</aside>
<main data-r="220,60,737,600"><table data-r="240,100,640,200"><tr data-r="240,100,640,40"><td data-r="240,100,640,40">Globex</td></tr></table></main></div>
</body></html>`;

async function openWithCauses(opts = {}) {
  const live = [];
  const env = await openWorkbench({
    ...opts,
    frameHtml: FRAME_PAGE,
    page: (vw, fwin) => {
      const doc = fwin.document;
      const textNow = live.map((x) => x.text || '').join('\n');
      const hit = new Set(textNow.split('\n').filter(Boolean).map((line) => doc.querySelector(line.split(' {')[0])));
      return vw + (hit.has(doc.querySelector('table')) ? 0 : 314) + (hit.has(doc.querySelector('.layout')) ? 0 : 218) + 50;
    },
  });
  const { fwin } = env;
  fwin.CSSStyleSheet = class { replaceSync(t) { this.text = t; } };
  Object.defineProperty(fwin.document, 'adoptedStyleSheets', {
    configurable: true,
    get: () => live,
    set: (v) => { const copy = Array.from(v); live.length = 0; live.push(...copy); },
  });
  fwin.Element.prototype.getBoundingClientRect = function() {
    const r = (this.getAttribute && this.getAttribute('data-r')) || '';
    const [left, top, width, height] = r ? r.split(',').map(Number) : [0, 0, 0, 0];
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
  };
  env.ns.setWidth(375);
  await wait(320);
  return { ...env, live };
}

describe('causes on the stage', () => {
  it('shows each cause with its fix inline, routed to the left gutter, adding up to the headline', async () => {
    const { ns, root, frame } = await openWithCauses();
    const st = ns.getState();
    expect(st.overflow).toBe(582);
    expect(st.reconciled).toBe(true);
    expect(st.causes.reduce((n, c) => n + (c.savesPx || 0), 0) + st.residualPx).toBe(582);
    const cards = [...root.querySelectorAll('[data-cause-callout]')];
    expect(cards.length).toBe(st.causes.length);
    for (const card of cards) {
      expect(card.querySelector('[data-agnt-resp="fix"]').textContent).toMatch(/^→ /);
      expect(card.getAttribute('title')).toBeNull(); // the fix is not hidden in a tooltip
      expect(parseFloat(card.style.left) + parseFloat(card.style.width)).toBeLessThan(parseFloat(frame.style.left)); // gutter
    }
    // The equation under the meter adds up.
    expect(text(root, '[data-agnt-resp="equation"]')).toMatch(/50 unexplained= 582px$/);
    // Outlines keep the data-cause contract the live overlay test reads.
    expect(root.querySelectorAll('div[data-cause]').length).toBe(st.causes.length);
  });

  it('previews a fix live through the relaxation sheet, never mutating the DOM, and removes it on close', async () => {
    const { ns, root, live, fwin } = await openWithCauses();
    const before = fwin.document.body.innerHTML;
    const table = ns.getState().causes.find((c) => c.name === 'table');
    const sw = q(root, '[data-cause-callout="' + table.n + '"] [role="switch"]');
    expect(sw.getAttribute('aria-checked')).toBe('false');
    sw.click();
    const st = ns.getState();
    expect(st.tried).toEqual([table.n]);
    expect(st.overflow).toBe(582);                   // the real page is still broken
    expect(st.preview.overflow).toBe(582 - 314);     // the preview is measured
    expect(live).toHaveLength(1);
    expect(live[0].text).toMatch(/table \{ min-width: 0 !important; \}/);
    expect(text(root, '[data-agnt-resp="verdict"]')).toMatch(/→ 268px with 1 fix tried/);
    expect(fwin.document.body.innerHTML).toBe(before);

    // The hand-off carries what was tried and what it measured.
    ns.send();
    const req = rt.window.__devtool_core.sent.filter((x) => x.t === 'responsive_request').pop().d;
    expect(req.tried).toEqual([expect.objectContaining({ n: table.n, selector: table.selector })]);
    expect(req.previewOverflow).toBe(268);

    ns.close();
    expect(live).toHaveLength(0);
  });

  it('turns lower-ranked cards into one-line rows instead of stacking them over each other', async () => {
    const { ns, root } = await openWithCauses({ stageH: 220 }); // room for one full card (112px) and rows
    const st = ns.getState();
    expect(st.causes.length).toBeGreaterThan(1);
    const cards = [...root.querySelectorAll('[data-agnt-resp="callouts"] [data-cause-callout]')];
    expect(cards.length).toBe(st.causes.length);
    // Cause 1 keeps its full card with the fix; the rest are compact rows.
    const full = cards.filter((c) => !c.hasAttribute('data-cause-compact'));
    expect(full.map((c) => c.getAttribute('data-cause-callout'))).toEqual(['1']);
    expect(full[0].querySelector('[data-agnt-resp="fix"]')).not.toBeNull();
    // Compact rows keep a (bare) preview switch for causes that have a fix.
    for (const row of cards.filter((c) => c.hasAttribute('data-cause-compact'))) {
      const n = Number(row.getAttribute('data-cause-callout'));
      const cause = st.causes.find((c) => c.n === n);
      expect(!!row.querySelector('[data-agnt-resp="preview-fix"]')).toBe(!!cause.relax);
    }
    // No two cards overlap.
    const spans = cards.map((c) => [parseFloat(c.style.top), parseFloat(c.style.top) + (c.hasAttribute('data-cause-compact') ? 32 : 112)])
      .sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) expect(spans[i][0]).toBeGreaterThanOrEqual(spans[i - 1][1]);
  });

  it('sweeps both sides of a breakpoint that arrived by hot reload, without a page load', async () => {
    const page = `<!doctype html><html><head><style id="app">.box { width: 100%; }</style></head>
      <body><div class="box" data-r="0,0,375,40">lobby</div></body></html>`;
    const { ns, fwin } = await openWorkbench({ frameHtml: page, page: (vw) => vw });
    ns.setWidth(375);
    await wait(320);                                // a settled capture: no breakpoints yet
    expect(ns.getState().breakpoints).toEqual([]);
    // A dev server swaps the stylesheet in place: same document, new @media rule.
    fwin.document.getElementById('app').textContent = '.box { width: 100%; } @media (max-width: 900px) { .box { padding: 0; } }';
    const rows = await ns.sweep();
    const widths = rows.map((r) => r.width);
    expect(widths).toContain(900);
    expect(widths).toContain(901);
  });

  it('docks the causes in a tray when the frame leaves no gutter', async () => {
    const { ns, root } = await openWithCauses({ stageW: 860 }); // (860 - 375) / 2 < 240 + 40
    const st = ns.getState();
    expect(st.frame.tray).toBe(true);
    const tray = q(root, '[data-agnt-resp="tray"]');
    expect(tray.style.display).toBe('flex');
    expect(st.causes.length).toBeGreaterThan(0);
    expect(tray.querySelectorAll('[data-cause-callout]').length).toBe(Math.min(3, st.causes.length));
    expect(root.querySelector('[data-agnt-resp="callouts"] [data-cause-callout]')).toBeNull();
  });
});
