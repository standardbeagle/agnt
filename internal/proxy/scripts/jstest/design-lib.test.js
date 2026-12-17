// @vitest-environment node
// design-lib.js reads one page for the design library (P1.4). jsdom has no
// layout, so these tests run extract({ignoreLayout: true}); rects, component
// sizes and screenshot clips are proven in real Chrome
// (internal/daemon/designlib_chromee2e_test.go).

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const CSS = `
  :root { --brand: #2563eb; --space-2: 8px; }
  body { font-family: "Inter", sans-serif; color: #111827; background: #ffffff; margin: 0; }
  .btn { padding: 8px 16px; border-radius: 6px; font-size: 14px; font-weight: 600; border: 0; }
  .btn-primary { background: #2563eb; color: #ffffff; }
  .btn-ghost { background: transparent; color: #2563eb; border: 1px solid #2563eb; }
  .card { background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); }
  .badge { display: inline-block; background: #dcfce7; color: #166534; border-radius: 9999px; padding: 2px 8px; font-size: 12px; }
  .off { color: #343434; padding: 15px; }
  h1 { font-size: 32px; font-weight: 700; margin: 0 0 16px; }
  p { font-size: 16px; line-height: 24px; margin: 0 0 8px; }
`;

const PAGE = `
  <header><nav><a href="/">Home</a><a href="/products">Products</a><a href="/products/42?x=1">One</a><a href="https://other.example/">Out</a></nav></header>
  <main>
    <h1>Catalogue</h1>
    <p>Intro text</p>
    <div class="card"><p>Card one</p><button class="btn btn-primary">Buy</button></div>
    <div class="card"><p>Card two</p><button class="btn btn-primary">Buy</button></div>
    <div class="card"><p>Card three</p><button class="btn btn-ghost">Save</button></div>
    <span class="badge">New</span>
    <p class="off">Off-system grey</p>
  </main>
  <div id="__devtool-root" style="all: initial; --agnt-primary: #6366f1"><button style="background:#7c3aed;color:#fff;border-radius:3px">agnt</button></div>`;

function boot(url = 'http://127.0.0.1:4321/products') {
  rt = loadModules(['frames', 'utils', 'page-dom', 'design-lib'], {
    html: `<!doctype html><html lang="en"><head><title>Shop</title><style>${CSS}</style></head><body>${PAGE}</body></html>`,
    url,
    before: (win) => { for (const l of ['log', 'warn', 'error']) win.console[l] = () => {}; },
  });
  expect(rt.errors).toEqual({});
  return rt.window;
}

describe('design-lib extract', () => {
  it('counts colour tokens by role and keeps example selectors', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.v).toBe(1);
    expect(obs.title).toBe('Shop');
    expect(obs.tokens.color_background['#2563eb'].n).toBe(2); // two primary buttons
    expect(obs.tokens.color_background['#f9fafb'].n).toBe(3); // three cards
    expect(obs.tokens.color_text['#343434'].n).toBe(1);
    expect(obs.tokens.color_text['#343434'].ex[0]).toMatch(/off|p/);
    expect(obs.tokens.color_border['#e5e7eb'].n).toBe(3);
    expect(obs.tokens.color_border['#2563eb'].n).toBe(1);
  });

  it('never reads agnt’s own UI', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.tokens.color_background['#7c3aed']).toBeUndefined();
    expect(obs.tokens.radius['3px']).toBeUndefined();
    expect(Object.keys(obs.vars).some((k) => k.startsWith('--agnt'))).toBe(false);
  });

  it('collects typography, spacing, radius and shadow tokens', () => {
    const win = boot();
    const t = win.__devtool_designlib.extract({ ignoreLayout: true }).tokens;
    expect(t.font_family.Inter.n).toBeGreaterThan(3);
    expect(t.font_size['32px'].n).toBe(1);
    expect(t.font_size['14px'].n).toBe(3);
    expect(t.text_style['Inter 16px/24px 400']).toBeDefined();
    expect(t.spacing['16px'].n).toBeGreaterThan(3);
    expect(t.spacing['15px'].n).toBe(1); // .off: one element, however many sides
    expect(t.spacing['15px'].ex).toHaveLength(1);
    expect(t.radius['6px'].n).toBe(3);
    expect(t.radius['9999px'].n).toBe(1);
    expect(Object.keys(t.shadow)).toHaveLength(1);
  });

  it('fingerprints repeated components into families and variants', () => {
    const win = boot();
    const comps = win.__devtool_designlib.extract({ ignoreLayout: true }).components;
    const buttons = comps.filter((c) => c.kind === 'button');
    expect(buttons).toHaveLength(2); // primary and ghost
    const primary = buttons.find((c) => c.style.bg === '#2563eb');
    const ghost = buttons.find((c) => c.style.border.includes('#2563eb'));
    expect(primary.n).toBe(2);
    expect(primary.name).toBe('btn-primary');
    expect(ghost.family).toBe(primary.family); // same structure: one family, two variants
    expect(ghost.fp).not.toBe(primary.fp);
    const cards = comps.filter((c) => c.kind === 'card');
    expect(cards).toHaveLength(1);
    expect(cards[0].n).toBe(3);
    expect(comps.find((c) => c.kind === 'badge').style.radius).toBe('9999px');
    expect(comps.find((c) => c.kind === 'nav')).toBeDefined();
    // A component's example is a working selector.
    expect(win.document.querySelector(primary.sel).textContent).toBe('Buy');
  });

  it('cards with different contents are one card; a button with an icon is its own family', () => {
    const win = boot();
    const main = win.document.querySelector('main');
    main.insertAdjacentHTML('beforeend', '<div class="card"><h2>Other</h2><p>x</p><ul><li>a</li></ul></div><button class="btn btn-primary"><svg></svg>Go</button>');
    const comps = win.__devtool_designlib.extract({ ignoreLayout: true }).components;
    const cards = comps.filter((c) => c.kind === 'card');
    expect(cards).toHaveLength(1);
    expect(cards[0].n).toBe(4);
    const primaries = comps.filter((c) => c.kind === 'button' && c.style.bg === '#2563eb');
    expect(primaries).toHaveLength(2);
    expect(primaries[0].family).not.toBe(primaries[1].family);
  });

  it('a link and a button that look alike are one button family', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend', '<a class="btn btn-primary" href="/buy">Buy</a>');
    const comps = win.__devtool_designlib.extract({ ignoreLayout: true }).components;
    const primary = comps.filter((c) => c.kind === 'button' && c.style.bg === '#2563eb');
    expect(primary).toHaveLength(1);
    expect(primary[0].n).toBe(3);
  });

  it('unnamed boxes of different shapes are different families', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<div style="border-left:4px solid #dc2626;padding:8px">The first alert has a long message</div>' +
      '<div style="border-left:4px solid #dc2626;padding:8px">The second alert has a long message</div>' +
      '<div style="box-shadow:0 2px 4px #0003;border-radius:8px;background:#fff;padding:8px">A panel with a long message in it</div>');
    const comps = win.__devtool_designlib.extract({ ignoreLayout: true }).components.filter((c) => c.kind === 'card');
    const alert = comps.find((c) => c.style.border.includes('#dc2626'));
    const panel = comps.find((c) => c.style.shadow);
    expect(alert.n).toBe(2);
    expect(alert.family).not.toBe(panel.family);
    expect(alert.style.border).toBe('left 4px solid #dc2626');
  });

  it('reads every border side and corner', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<div class="tab" style="border-bottom:2px solid #9333ea;border-radius:8px 8px 0 0;background:#eee">t</div>');
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.tokens.color_border['#9333ea'].n).toBe(1);
    expect(obs.tokens.radius['8px'].n).toBeGreaterThanOrEqual(1);
    const tab = obs.components.find((c) => c.name === 'tab');
    expect(tab.style.radius).toBe('8px 8px 0px 0px');
  });

  it('never offers a data-method or download link to the crawl', () => {
    const win = boot();
    win.document.querySelector('nav').insertAdjacentHTML('beforeend',
      '<a href="/session" data-method="delete">Sign out</a><a href="/report.csv" download>Export</a><a href="/ok" data-method="get">Ok</a>');
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.links).toContain('/ok');
    expect(obs.links).not.toContain('/session');
    expect(obs.links).not.toContain('/report.csv');
    expect(obs.links_unsafe).toBe(2);
  });

  it('table cells are not cards; a card modifier names its block; utilities never name', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<table><tr><td style="border-bottom:1px solid #e5e7eb;background:#fff;padding:12px">cell</td></tr></table>' +
      '<div class="card card--featured">A featured card with a long message</div>' +
      '<div class="overflow-hidden transition-colors whitespace-nowrap rounded-lg" style="background:#fef3c7;padding:8px">A utility box with a long message</div>' +
      '<div data-testid="product-card-17" style="background:#eef;padding:8px">Product seventeen with a long message</div>');
    const comps = win.__devtool_designlib.extract({ ignoreLayout: true }).components;
    expect(comps.some((c) => c.sel.includes('td'))).toBe(false);
    // three .card, the featured one, and the utility box (named for its kind)
    expect(comps.filter((c) => c.name === 'card').reduce((n, c) => n + c.n, 0)).toBe(5);
    expect(comps.find((c) => c.style.bg === '#fef3c7').name).toBe('card');
    expect(comps.find((c) => c.style.bg === '#eeeeff').name).toBe('product-card');
  });

  it('a transparent border is not a border', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    const primary = obs.components.find((c) => c.kind === 'button' && c.style.bg === '#2563eb');
    expect(primary.style.border).toBe('');
  });

  it('a near-miss: a plain paragraph is not a component', () => {
    const win = boot();
    const comps = win.__devtool_designlib.extract({ ignoreLayout: true }).components;
    expect(comps.some((c) => c.kind === 'card' && c.style.color === '#343434')).toBe(false);
  });

  it('lists same-origin links only and collects no page text', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.links).toEqual(['/', '/products', '/products/42?x=1']);
    const json = JSON.stringify(obs);
    for (const text of ['Catalogue', 'Intro text', 'Card one', 'Off-system grey']) expect(json).not.toContain(text);
  });

  it('drops agnt’s content-frame marker from the page URL and its links', () => {
    const win = boot('http://127.0.0.1:4321/products?tab=all&__devtool_frame=abc123');
    win.document.querySelector('nav').insertAdjacentHTML('beforeend', '<a href="/about?__devtool_frame=zz">About</a>');
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.url).toBe('/products?tab=all');
    expect(obs.links).toContain('/about');
    expect(JSON.stringify(obs)).not.toContain('__devtool_frame');
  });

  it('keeps the site’s own custom property names', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.vars['--brand'].color).toBe('#2563eb');
    expect(obs.vars['--brand'].length).toBeUndefined();
    expect(obs.vars['--space-2'].raw).toBe('8px');
    expect(obs.vars['--space-2'].color).toBeUndefined();
    expect(obs.vars_total).toBe(2);
  });

  it('stops at the node budget and says so', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true, maxNodes: 5 });
    expect(obs.nodes).toBe(5);
    expect(obs.truncated).toContain('nodes');
    // The true size of the page travels with the sample.
    expect(obs.elements_total).toBeGreaterThan(20);
    expect(obs.links_total).toBe(obs.links.length);
  });

  it('normalises colours to hex and drops transparent ones', () => {
    const win = boot();
    const hex = win.__devtool_designlib._colorHex;
    expect(hex('rgb(37, 99, 235)')).toBe('#2563eb');
    expect(hex('rgba(0, 0, 0, 0.05)')).toBe('#0000000d');
    expect(hex('rgba(0, 0, 0, 0)')).toBe('');
    expect(hex('transparent')).toBe('');
  });

  it('settle resolves high once the DOM is quiet', async () => {
    const win = boot();
    const s = await win.__devtool_designlib.settle({ quietMs: 50, maxMs: 2000 });
    expect(s.settled).toBe('high');
  });

  it('settle gives up at maxMs on a page that never stops changing', async () => {
    const win = boot();
    const t = win.setInterval(() => { win.document.body.appendChild(win.document.createElement('i')); }, 10);
    const s = await win.__devtool_designlib.settle({ quietMs: 200, maxMs: 400 });
    win.clearInterval(t);
    expect(s.settled).toBe('low');
  });
});
