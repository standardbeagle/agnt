// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// page-structure.js (__devtool.pageStructure / elementContext) and
// layout.findOverlaps: the outline keeps the boxes that start something and
// folds trivial wrappers, every tag names its removable cause from the shared
// utils trigger lists, problems from diagnose() and the overlap check land on
// the boxes they name, agnt's own UI is never in it, truncation is reported,
// and nothing returned is a DOM node. elementContext gives one element's
// ancestor chain with its containing block and stacking context marked.
// jsdom has no layout: boxes and the hit test are stubbed; the cascade
// (position, transform, opacity, overflow, display) is real.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator, loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PAGE = `
  <header id="top" style="position: sticky; top: 0">Top</header>
  <main class="layout" style="display: grid; grid-template-columns: 1fr 1fr">
    <section class="trap" style="transform: translateX(0px)">
      <div class="wrap"><div class="inner"><div id="modal" style="position: fixed; top: 0; left: 0">Modal</div></div></div>
    </section>
    <div class="fade" style="opacity: 0.85"><p class="f1">a</p><p class="f2">b</p></div>
    <div class="list" style="overflow-y: auto; height: 100px"><p class="l1">1</p><p class="l2">2</p></div>
  </main>
  <div id="a" class="box">A</div>
  <div id="b" class="box" style="position: relative; top: -40px">B</div>`;
// The analyser-only fixture also carries a stand-in for agnt's root (the
// panel tests get the real one from the indicator).
const FIXTURE = PAGE + `
  <div id="__devtool-root"><div class="agnt-thing" style="position: fixed; opacity: 0.5">agnt</div></div>`;

// Boxes in viewport coordinates: [left, top, width, height].
const BOXES = {
  html: [0, 0, 1000, 2000], body: [0, 0, 1000, 2000],
  '#top': [0, 0, 1000, 50],
  'main.layout': [0, 60, 1000, 300],
  'section.trap': [0, 60, 500, 300], '.wrap': [0, 60, 500, 300], '.inner': [0, 60, 500, 300],
  '#modal': [0, 0, 300, 100],
  '.fade': [500, 60, 500, 150], '.f1': [500, 60, 500, 20], '.f2': [500, 80, 500, 20],
  '.list': [500, 210, 500, 100], '.l1': [500, 210, 500, 20], '.l2': [500, 230, 500, 130],
  '#a': [0, 400, 200, 100], '#b': [0, 460, 200, 100],
  '#__devtool-root': [0, 0, 1000, 2000], '.agnt-thing': [0, 0, 1000, 2000],
};

// applyBoxes stubs each element's border box and the document hit test:
// every boxed element containing the point, deepest first, then later in
// document order first (later siblings paint on top).
function applyBoxes(win, boxes) {
  const doc = win.document;
  Object.defineProperty(win, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(win, 'innerHeight', { value: 800, configurable: true });
  const rectOf = new Map();
  for (const [sel, [left, top, width, height]] of Object.entries(boxes)) {
    const el = doc.querySelector(sel);
    if (!el) continue;
    const r = { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
    rectOf.set(el, r);
    el.getBoundingClientRect = () => r;
  }
  const all = [...doc.querySelectorAll('*')];
  const depth = (el) => { let d = 0; for (let p = el; p; p = p.parentElement) d++; return d; };
  doc.elementsFromPoint = (x, y) => all
    .filter((el) => { const r = rectOf.get(el); return r && x >= r.left && x < r.right && y >= r.top && y < r.bottom; })
    .sort((p, q) => depth(q) - depth(p) || all.indexOf(q) - all.indexOf(p));
  doc.elementFromPoint = (x, y) => doc.elementsFromPoint(x, y)[0] || null;
}

function boot(html = FIXTURE, boxes = BOXES) {
  rt = loadModules(['utils', 'inspection', 'visual', 'layout', 'page-structure'], {
    html: `<!doctype html><html><head></head><body>${html}</body></html>`,
    before: (win) => { for (const level of ['log', 'warn', 'error']) win.console[level] = () => {}; },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  const doc = win.document;
  applyBoxes(win, boxes);
  const PS = win.__devtool_page_structure;
  return { win, doc, PS, layout: win.__devtool_layout };
}

function nodes(root) {
  const out = [];
  (function walk(n) { out.push(n); n.children.forEach(walk); })(root);
  return out;
}
const byLabel = (r, label) => nodes(r.root).find((n) => n.label === label);
const tag = (n, kind) => n.tags.find((t) => t.kind === kind);

describe('pageStructure: the outline and its tags', () => {
  it('names every context a box starts, with the removable cause', () => {
    const { PS } = boot();
    const r = PS.analyze();
    expect(r.root.label).toBe('body');

    const header = byLabel(r, 'header#top');
    expect(tag(header, 'positioned').label).toBe('positioned: sticky');
    expect(tag(header, 'stacking').cause).toBe('position: sticky');

    const trap = byLabel(r, 'section.trap');
    const cb = tag(trap, 'containing-block');
    expect(cb.label).toBe('containing block for 1 fixed descendant');
    expect(cb.cause).toMatch(/^transform: /);
    expect(tag(trap, 'stacking').cause).toMatch(/transform: /);

    expect(tag(byLabel(r, 'div.fade'), 'stacking').cause).toBe('opacity: 0.85');
    expect(tag(byLabel(r, 'div.list'), 'scroll').cause).toBe('overflow-y: auto');
    expect(tag(byLabel(r, 'main.layout'), 'layout').brief).toMatch(/^grid 2 cols/);
  });

  it('uses the same stacking trigger list as findStackingContexts', () => {
    const { PS, layout, doc } = boot();
    const r = PS.analyze();
    const fromLayout = layout.findStackingContexts().contexts.map((c) => c.selector).sort();
    const fromOutline = nodes(r.root).filter((n) => tag(n, 'stacking')).map((n) => n.selector).sort();
    expect(fromOutline.length).toBeGreaterThanOrEqual(4);
    expect(fromOutline).toEqual(fromLayout);
    void doc;
  });

  it('folds trivial wrappers into the child and keeps multi-box blocks', () => {
    const { PS } = boot();
    const r = PS.analyze();
    const labels = nodes(r.root).map((n) => n.label);
    expect(labels).not.toContain('div.wrap');
    expect(labels).not.toContain('div.inner');
    const modal = byLabel(r, 'div#modal');
    expect(modal.wrappers).toBe(2);
    expect(byLabel(r, 'section.trap').children.map((n) => n.id)).toContain(modal.id);
    // Near miss: the plain .fade block would be kept for its two boxes even
    // without its opacity; a one-child wrapper is not.
    expect(r.wrappersFolded).toBeGreaterThanOrEqual(2);
  });

  it('never lists agnt\'s own UI, and returns no DOM nodes', () => {
    const { PS, win } = boot();
    const r = PS.analyze();
    expect(nodes(r.root).some((n) => /__devtool|agnt-thing/.test(n.label))).toBe(false);
    (function noNodes(v, path) {
      if (v && typeof v === 'object') {
        expect(v instanceof win.Node, path).toBe(false);
        for (const k of Object.keys(v)) noNodes(v[k], path + '.' + k);
      }
    })(r, 'result');
    expect(() => JSON.stringify(r)).not.toThrow();
  });

  it('reports a truncated walk instead of answering as if it saw the page', () => {
    const { PS, layout } = boot();
    expect(PS.analyze().capped).toBe(false);
    layout.limits.maxElements = 6;
    const r = PS.analyze();
    expect(r.capped).toBe(true);
    expect(r.walkCapped).toBe(true);
    expect(r.scanned).toBe(6);
    expect(PS.format(r)).toMatch(/CAPPED \(scan budget 6 elements\)/);
  });
});

describe('pageStructure: problems', () => {
  it('attaches the containing-block trap and the overlap to the boxes they name', () => {
    const { PS } = boot();
    const r = PS.analyze();
    const trapProblem = r.problems.find((p) => p.check === 'containing-block-trap');
    expect(trapProblem.selector).toMatch(/modal/);
    expect(trapProblem.node).toBe(byLabel(r, 'div#modal').id);
    expect(trapProblem.causeNode).toBe(byLabel(r, 'section.trap').id);

    const overlap = r.problems.find((p) => p.check === 'overlap');
    expect(overlap).toBeTruthy();
    expect(overlap.selector).toBe('#a');
    expect(overlap.cause).toBe('#b');
    expect(overlap.overlap).toMatchObject({ width: 200, height: 40, percent: 40 });
    expect(byLabel(r, 'div#a.box').problems.map((p) => p.role)).toContain('subject');
    expect(byLabel(r, 'div#b.box').problems.map((p) => p.role)).toContain('cause');
    expect(byLabel(r, 'div#a.box').kind).toBe('problem');
  });

  it('formats the structure as compact text with causes and problems', () => {
    const { PS } = boot();
    const r = PS.analyze();
    const text = PS.format(r, byLabel(r, 'section.trap').id);
    expect(text).toMatch(/section\.trap 500×300 \[containing block for 1 fixed descendant \(transform: [^)]*\)/);
    expect(text).toMatch(/header#top .*\[sticky; stacking context \(position: sticky\)\]/);
    expect(text).toMatch(/\[medium\] overlap: #b is drawn over #a/);
    expect(text).toMatch(/div#modal .*!containing-block trap/);
    expect(text).toMatch(/Selected: `[^`]+` \(section\.trap, 500×300/);
  });
});

// labelRects: every Show on page label in overlay pixels. A label is placed
// inside its box's border, so its page spot is box + border + offset. jsdom
// has no text layout: a label's width is stubbed from its length.
function labelRects(win, doc) {
  const o = doc.getElementById('__devtool-structure-overlay');
  return [...o.querySelectorAll('.__devtool-structure-box')].map((d) => {
    const t = d.querySelector('.__devtool-structure-label');
    const bw = parseFloat(d.style.borderWidth || d.style.border);
    return {
      text: t.textContent,
      x: parseFloat(d.style.left) + bw + parseFloat(t.style.left),
      y: parseFloat(d.style.top) + bw + parseFloat(t.style.top),
      w: t.getBoundingClientRect().width,
      h: parseFloat(t.style.height),
      box: { top: parseFloat(d.style.top), height: parseFloat(d.style.height) },
    };
  });
}
function stubLabelWidths(win) {
  const orig = win.HTMLSpanElement.prototype.getBoundingClientRect;
  win.HTMLSpanElement.prototype.getBoundingClientRect = function () {
    if (this.className !== '__devtool-structure-label') return orig.call(this);
    const width = Math.min(420, this.textContent.length * 7 + 12);
    return { left: 0, top: 0, width, height: 20, right: width, bottom: 20, x: 0, y: 0 };
  };
}

describe('Show on page labels', () => {
  it('keeps every label on screen and off every other label', () => {
    const { win, doc, PS } = boot();
    stubLabelWidths(win);
    PS.analyze();
    PS.show(true);
    const rects = labelRects(win, doc);
    expect(rects.length).toBeGreaterThanOrEqual(6);
    for (const r of rects) {
      expect(r.w).toBeGreaterThan(0);
      expect(r.y, r.text).toBeGreaterThanOrEqual(0);
      expect(r.y + r.h, r.text).toBeLessThanOrEqual(800);
      expect(r.x, r.text).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w, r.text).toBeLessThanOrEqual(1000);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlap, `${a.text} @${a.x},${a.y} vs ${b.text} @${b.x},${b.y}`).toBe(false);
      }
    }
  });

  it('puts the sticky header\'s label inside the header, not over the box below', () => {
    const { win, doc, PS } = boot();
    stubLabelWidths(win);
    PS.analyze();
    PS.show(true);
    const header = labelRects(win, doc).find((r) => r.text.startsWith('header#top'));
    expect(header).toBeTruthy();
    // #top is 0..50; section.trap starts at 60, so its label takes 40..60.
    // Flush with the box's top-left corner: the label sits inside the box's
    // border, so its offset counts from inside that border.
    expect(header.y).toBe(0);
    expect(header.x).toBe(0);
    expect(header.y + header.h).toBeLessThanOrEqual(header.box.top + header.box.height);
  });

  it('draws a selected box once, with its focus label, while every box is shown', () => {
    const { win, doc, PS } = boot();
    stubLabelWidths(win);
    const r = PS.analyze();
    PS.show(true);
    PS.select(byLabel(r, 'section.trap').id, { noScroll: true });
    const texts = labelRects(win, doc).map((l) => l.text);
    // The trap's subject (the modal) and the selected box each appear once.
    expect(texts.filter((t) => /section\.trap/.test(t))).toHaveLength(1);
    expect(texts.filter((t) => /div#modal/.test(t))).toEqual(['containing-block trap · div#modal']);
    // The rest of the shown boxes are still drawn.
    expect(texts.some((t) => t.startsWith('header#top'))).toBe(true);
    expect(texts.some((t) => t.startsWith('div.fade'))).toBe(true);
  });

  it('keeps a label above its box when there is room', () => {
    const { win, doc, PS } = boot();
    stubLabelWidths(win);
    PS.analyze();
    PS.show(true);
    const fade = labelRects(win, doc).find((r) => r.text.startsWith('div.fade'));
    expect(fade.y + fade.h).toBe(fade.box.top);
  });
});

describe('findOverlaps', () => {
  it('flags a box drawn over a sibling, once, and spares the near misses', () => {
    const { layout } = boot();
    const r = layout.findOverlaps();
    expect(r.findings.map((f) => [f.selector, f.cause])).toEqual([['#a', '#b']]);
    expect(r.findings[0].cause_property).toBe('position:relative');
    expect(r.capped).toBe(false);
    // The fixed modal over the sticky header (pinned) and the children over
    // their own parents are not overlaps.
  });

  it('honours data-agnt-ignore="overlap" and counts it', () => {
    const { layout } = boot(FIXTURE.replace('id="b" class="box"', 'id="b" class="box" data-agnt-ignore="overlap"'));
    const r = layout.findOverlaps();
    expect(r.findings).toEqual([]);
    expect(r.ignored).toBe(1);
  });

  it('does not report a badge placed inside a positioned card', () => {
    const { layout } = boot(`
      <div class="card" style="position: relative"><img class="pic"><span class="badge" style="position: absolute; top: 0; right: 0">New</span></div>`,
    { html: [0, 0, 1000, 2000], body: [0, 0, 1000, 2000], '.card': [0, 0, 300, 200], '.pic': [0, 0, 300, 200], '.badge': [200, 0, 100, 40] });
    expect(layout.findOverlaps().findings).toEqual([]);
  });
});

// An open dropdown in one card, and the next card painted over its last
// option: the menu covering its own card's chart is its job, the card over
// the menu is the bug. Paint order is explicit (bottom to top), since a card
// later in the page paints over a deeper element of an earlier one.
const POPUP = (menuAttrs, btnAttrs = '') => `
  <div class="card1"><div class="filter" style="position: relative">
    <button id="btn" ${btnAttrs}>Region</button>
    <div id="menu" style="position: absolute; z-index: 100" ${menuAttrs}>North South East</div>
  </div><div class="chart" id="chart">chart</div></div>
  <div id="berths" style="position: relative">Berths</div>`;
const POPUP_BOXES = {
  html: [0, 0, 1000, 2000], body: [0, 0, 1000, 2000],
  '.card1': [0, 0, 500, 100], '.filter': [300, 10, 150, 30], '#btn': [300, 10, 150, 30],
  '#menu': [300, 40, 150, 200], '.chart': [0, 50, 500, 40], '#berths': [0, 100, 500, 200],
};
function bootPopup(html) {
  const r = boot(html, POPUP_BOXES);
  const doc = r.doc;
  const paint = ['html', 'body', '.card1', '.chart', '.filter', '#btn', '#menu', '#berths'].map((s) => doc.querySelector(s));
  doc.elementsFromPoint = (x, y) => paint.filter((el) => {
    const b = el.getBoundingClientRect(); return x >= b.left && x < b.right && y >= b.top && y < b.bottom;
  }).reverse();
  doc.elementFromPoint = (x, y) => doc.elementsFromPoint(x, y)[0] || null;
  return r;
}
const pairs = (layout) => layout.findOverlaps().findings.map((f) => [f.selector, f.cause]);

describe('findOverlaps: open popups', () => {
  it('reports a plain absolute box over the content, so a stray overlay is still caught', () => {
    const { layout } = bootPopup(POPUP(''));
    expect(pairs(layout)).toContainEqual(['#chart', '#menu']);
    expect(pairs(layout)).toContainEqual(['#menu', '#berths']);
  });

  it('does not report an open menu (role) over its card, and still reports the card painted over the menu', () => {
    const { layout } = bootPopup(POPUP('role="menu"'));
    expect(pairs(layout)).toEqual([['#menu', '#berths']]);
  });

  it('knows a popup by the trigger that controls it (aria-expanded + aria-controls / aria-owns)', () => {
    expect(pairs(bootPopup(POPUP('', 'aria-expanded="true" aria-controls="menu"')).layout)).toEqual([['#menu', '#berths']]);
    expect(pairs(bootPopup(POPUP('', 'aria-expanded="true" aria-owns="other menu"')).layout)).toEqual([['#menu', '#berths']]);
  });

  it('reports the popup when its trigger says it is closed', () => {
    const { layout } = bootPopup(POPUP('', 'aria-expanded="false" aria-controls="menu"'));
    expect(pairs(layout)).toContainEqual(['#chart', '#menu']);
  });

  it('reports an in-flow box with a popup role: only an out-of-flow popup is exempt', () => {
    const { layout } = bootPopup(POPUP('role="menu"').replace('position: absolute; z-index: 100', 'position: relative; z-index: 100'));
    expect(pairs(layout)).toContainEqual(['#chart', '#menu']);
  });
});

describe('elementContext', () => {
  it('breadcrumb leaves no parenthesis open when the cause has one', () => {
    const { PS } = boot();
    const ctx = {
      label: 'p',
      ancestors: [
        { label: 'div#tip.tip', tags: [], containingBlock: { cause: 'nearest block container (display: block)' } },
        { label: 'body', tags: [] },
      ],
    };
    expect(PS.breadcrumb(ctx)).toBe('body › div#tip.tip(nearest block container → containing block) › p');
  });

  it('walks up to body with the containing block and stacking context marked', () => {
    const { PS } = boot();
    const ctx = PS.elementContext('#modal');
    expect(ctx.containingBlock.label).toBe('section.trap');
    expect(ctx.containingBlock.cause).toMatch(/^transform: /);
    expect(ctx.containingBlock.trap).toBe(true);
    expect(ctx.stackingContext.label).toBe('section.trap');
    expect(ctx.ancestors.map((a) => a.label)).toEqual(['section.trap', 'main.layout', 'body']);
    expect(ctx.ancestors[0].wrappers).toBe(2);
    expect(ctx.ancestors[0].containingBlock.cause).toMatch(/^transform/);
    expect(ctx.ancestors[1].display).toMatch(/^grid 2 cols/);
    expect(PS.breadcrumb(ctx)).toBe('body › main.layout(grid) › section.trap(transform → containing block) › div#modal');

    const text = PS.formatElementContext(ctx, '  ');
    expect(text).toMatch(/^ {2}is: block, position: fixed, 300×100/);
    expect(text).toMatch(/containing block: section\.trap `[^`]+` \(transform: .*\) — a trap: not the viewport/);
    expect(text).toMatch(/section\.trap 500×300 block — CONTAINING BLOCK of this element \(transform: translateX\(0px\)\); NEAREST STACKING CONTEXT/);
    expect(text).toMatch(/\(\+2 wrappers below\)/);
    expect(text.split('\n').length).toBeLessThan(20);
  });

  it('summarises children and flags overflow and sibling overlap', () => {
    const { PS } = boot();
    const list = PS.elementContext('.list');
    expect(list.children.count).toBe(2);
    const l2 = list.children.items.find((i) => i.label === 'p.l2');
    expect(l2.overflows).toEqual(['bottom']);
    const body = PS.elementContext('body');
    const a = body.children.items.find((i) => i.label === 'div#a.box');
    expect(a.overlaps).toBe('#b');
    expect(PS.formatElementContext(body)).toMatch(/div#a\.box 200×100 block "A" ⚠ overlaps `#b`/);
  });

  it('bounds the children it lists and says how many more there are', () => {
    const items = Array.from({ length: 20 }, (_, i) => `<p class="c${i}">${i}</p>`).join('');
    const boxes = { html: [0, 0, 1000, 2000], body: [0, 0, 1000, 2000], '.many': [0, 0, 1000, 600] };
    for (let i = 0; i < 20; i++) boxes[`.c${i}`] = [0, i * 30, 1000, 30];
    const { PS } = boot(`<div class="many">${items}</div>`, boxes);
    const ctx = PS.elementContext('.many');
    expect(ctx.children.count).toBe(20);
    expect(ctx.children.items).toHaveLength(8);
    expect(ctx.children.more).toBe(12);
    expect(PS.formatElementContext(ctx)).toMatch(/\+12 more/);
  });
});

describe('the panel', { timeout: 30_000 }, () => {
  it('Tools → Page structure opens the Structure view, and Send to AI attaches the text', async () => {
    rt = await loadIndicator({ html: `<!doctype html><html><head></head><body>${PAGE}</body></html>` });
    const { ind, root } = rt;
    applyBoxes(rt.win, BOXES);
    ind.togglePanel(true);
    ind.switchTab('compose');
    const btn = [...root.querySelectorAll('.__devtool-tool-btn')].find((b) => b.textContent.trim() === 'Page structure');
    expect(btn).toBeTruthy();
    btn.click();
    expect(ind.state.activeTab).toBe('structure');
    const view = root.querySelector('#__devtool-structure');
    expect(view).toBeTruthy();
    const rows = [...view.querySelectorAll('.__devtool-ps-row')];
    expect(rows.length).toBeGreaterThan(3);
    const trapRow = rows.find((r) => r.querySelector('.__devtool-ps-label').textContent === 'section.trap');
    expect(trapRow.textContent).toMatch(/containing block for 1 fixed descendant · transform: /);
    trapRow.click();
    expect(trapRow.isConnected ? trapRow.getAttribute('aria-selected') : view.querySelector(`[data-id="${trapRow.dataset.id}"]`).getAttribute('aria-selected')).toBe('true');
    view.querySelector('.__devtool-ps-send').click();
    expect(ind.state.activeTab).toBe('compose');
    const att = ind.state.attachments.find((a) => a.type === 'audit');
    expect(att.data.auditType).toBe('pageStructure');
    expect(att.data.label).toBe('Page structure · section.trap');
    expect(att.data.result.text).toMatch(/Selected: `[^`]+` \(section\.trap/);
  });

  it('an element attachment carries its ancestor chain into the message the AI gets', async () => {
    rt = await loadIndicator({ html: `<!doctype html><html><head></head><body>${PAGE}</body></html>` });
    const { ind, root, win } = rt;
    applyBoxes(win, BOXES);
    rt.sockets[0].open();
    ind.togglePanel(true);
    ind.switchTab('compose');
    const ctx = win.__devtool_page_structure.elementContext('#modal');
    ind.addAttachment('element', { selector: '#modal', tag: 'div', text: 'Modal', context: ctx });
    root.querySelector('#__devtool-message').value = 'why is this not over the page?';
    [...root.querySelectorAll('button')].find((b) => b.title === 'Send message (Ctrl+Enter)').click();
    const msg = rt.sockets[0].sent.find((m) => m.type === 'panel_message').data.payload;
    expect(msg.message).toMatch(/- Element `[^`]+`: `#modal` \(div\)\n {2}is: /);
    expect(msg.message).toMatch(/\n {2}containing block: section\.trap `[^`]+` \(transform: /);
    expect(msg.message).toMatch(/\n {4}section\.trap .*CONTAINING BLOCK of this element/);
    expect(msg.attachments[0].data.context.containingBlock.label).toBe('section.trap');
  });
});
