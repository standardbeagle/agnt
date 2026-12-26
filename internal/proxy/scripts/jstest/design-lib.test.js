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

  it('keeps active navigation links together and names button modifiers', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<nav><a href="/" aria-current="page" class="nav__link" style="padding:8px;background:white">Start</a>' +
      '<a href="/next" class="nav__link" style="padding:8px">Next</a></nav><button class="btn btn--sm btn--ghost" style="padding:2px">Small</button>' +
      '<a class="btn btn--link" href="/more" style="color:red">More</a>');
    const items = win.__devtool_designlib.extract({ignoreLayout:true}).components;
    const links = items.filter(c => c.name === 'nav__link');
    expect(links).toHaveLength(2);
    expect(links.every(c => c.kind === 'link' && c.family === links[0].family)).toBe(true);
    expect(items.find(c => c.modifiers?.includes('btn--sm')).modifiers).toEqual(['btn--ghost','btn--sm']);
    expect(items.find(c => c.modifiers?.includes('btn--link')).kind).toBe('button');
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

  it('reads text colour, typography and placeholder colour from form fields', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<input class="in-a" type="text" placeholder="Boat name" style="color:#0f172a;font-family:Mono,monospace;font-size:15px;font-weight:500;line-height:22px">' +
      '<input class="in-same" type="text" placeholder="Same" style="color:#0f172a">' +
      '<select style="color:#1e293b;font-size:13px"></select>' +
      '<textarea style="color:#334155;font-size:17px"></textarea>');
    // jsdom does not implement getComputedStyle(el, pseudo); stub ::placeholder
    // so we verify the reader queries it and skips when it equals el color.
    const origGCS = win.getComputedStyle.bind(win);
    win.getComputedStyle = (el, pseudo) => {
      if (pseudo === '::placeholder') {
        if (el.classList.contains('in-a')) return { color: 'rgb(148, 163, 184)' };
        if (el.classList.contains('in-same')) return { color: 'rgb(15, 23, 42)' };
      }
      return origGCS(el, pseudo);
    };
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.tokens.color_text['#0f172a'].props).toContain('color');
    expect(obs.tokens.color_text['#1e293b'].n).toBe(1);
    expect(obs.tokens.color_text['#334155'].n).toBe(1);
    expect(obs.tokens.font_family.Mono.n).toBe(1);
    expect(obs.tokens.font_size['15px'].n).toBe(1);
    expect(obs.tokens.font_size['13px'].n).toBe(1);
    expect(obs.tokens.font_size['17px'].n).toBe(1);
    expect(obs.tokens.font_weight['500'].n).toBe(1);
    expect(obs.tokens.text_style['Mono 15px/22px 500'].n).toBe(1);
    expect(obs.tokens.color_text['#94a3b8'].n).toBe(1);
    expect(obs.tokens.color_text['#94a3b8'].props).toContain('placeholder-color');
    expect(obs.tokens.color_all['#94a3b8'].n).toBe(1);
    expect(obs.tokens.color_text['#0f172a'].props).not.toContain('placeholder-color');
  });

  it('captures gradients as tokens, style.bg_image, and treats gradient links as buttons', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<span class="promo" style="display:inline-block;padding:2px 8px;border-radius:9999px;background-image:linear-gradient(90deg,#2563eb,#7c3aed);color:#fff;font-size:12px">Summer</span>' +
      '<a class="grad-cta" href="/go" style="padding:8px 16px;background-image:linear-gradient(90deg,#2563eb,#7c3aed);color:#fff">Go</a>');
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    const gradKeys = Object.keys(obs.tokens.gradient);
    expect(gradKeys).toHaveLength(1);
    expect(gradKeys[0]).toContain('linear-gradient(');
    expect(obs.tokens.gradient[gradKeys[0]].n).toBe(2);
    expect(obs.tokens.gradient[gradKeys[0]].props).toContain('background-image');
    const promo = obs.components.find((c) => c.name === 'promo');
    expect(promo.kind).toBe('badge');
    expect(promo.style.bg_image).toBe(gradKeys[0]);
    const cta = obs.components.find((c) => c.name === 'grad-cta');
    expect(cta.kind).toBe('button');
    expect(cta.style.bg_image).toBe(gradKeys[0]);
  });

  it('styleFor returns the component style object or null', () => {
    const win = boot();
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    const primary = obs.components.find((c) => c.name === 'btn-primary');
    expect(win.__devtool_designlib.styleFor('.btn-primary')).toEqual(primary.style);
    expect(win.__devtool_designlib.styleFor('.does-not-exist')).toBeNull();
  });

  it('openMenus finds a closed details panel with state "open", restores it, and never clicks links', async () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<details class="menu"><summary class="btn btn-ghost">More</summary>' +
      '<div class="menu-panel" style="background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;padding:8px;box-shadow:0 4px 12px rgba(15,23,42,0.12)">' +
      '<a class="menu-item" href="/about">Team</a></div></details>' +
      '<a id="tricky-link" href="/danger" role="button" aria-haspopup="true">Trap</a>');
    let linkClicked = false;
    win.document.getElementById('tricky-link').addEventListener('click', (e) => {
      e.preventDefault();
      linkClicked = true;
    });
    const det = win.document.querySelector('details.menu');
    expect(det.open).toBe(false);

    // Without openMenus, extract is synchronous and hides the closed details panel.
    const syncObs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(typeof syncObs.then).toBe('undefined');
    expect(syncObs.components.find((c) => c.name === 'menu-panel')).toBeUndefined();

    // With openMenus: true, extract returns a Promise, records the panel as state:"open",
    // records its tokens, and closes the details afterwards.
    const p = win.__devtool_designlib.extract({ ignoreLayout: true, openMenus: true });
    expect(typeof p.then).toBe('function');
    const obs = await p;
    const panel = obs.components.find((c) => c.name === 'menu-panel');
    expect(panel).toBeDefined();
    expect(panel.state).toBe('open');
    expect(Object.keys(obs.tokens.shadow).some((k) => k.includes('12px'))).toBe(true);
    expect(obs.components.find((c) => c.name === 'btn-primary').state).toBeUndefined();
    expect(det.open).toBe(false);
    expect(linkClicked).toBe(false);

    // settleAndExtract passes openMenus through.
    const settled = await win.__devtool_designlib.settleAndExtract({ ignoreLayout: true, openMenus: true, quietMs: 20, maxMs: 500 });
    expect(settled.settle).toBe('high');
    expect(settled.components.find((c) => c.name === 'menu-panel').state).toBe('open');
    expect(det.open).toBe(false);
  });

  it('records vars[name].uses across regular and nested @media rules', () => {
    const win = boot();
    const st = win.document.createElement('style');
    st.textContent = `
      :root { --accent: #2563eb; --line: #e2e8f0; --gap: 8px; --rad: 6px; --fs: 14px; --sh: 0 1px 2px rgba(0,0,0,0.1); }
      .a { color: var(--accent); background-color: var(--accent); border: 1px solid var(--line); padding-top: var(--gap); border-top-left-radius: var(--rad); }
      @media (min-width: 1px) {
        .b { outline-color: var(--accent); row-gap: var(--gap); top: var(--gap); font-size: var(--fs); box-shadow: var(--sh); }
      }
    `;
    win.document.head.appendChild(st);
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.vars['--accent'].uses).toEqual(['background', 'border', 'color']);
    expect(obs.vars['--line'].uses).toEqual(['border']);
    expect(obs.vars['--gap'].uses).toEqual(['spacing']);
    expect(obs.vars['--rad'].uses).toEqual(['radius']);
    expect(obs.vars['--fs'].uses).toEqual(['font_size']);
    expect(obs.vars['--sh'].uses).toEqual(['shadow']);
  });

  it('records selectors and links truncation when values are cut', () => {
    const win = boot();
    const longPath = '/' + 'a'.repeat(600);
    win.document.querySelector('nav').insertAdjacentHTML('beforeend', `<a href="${longPath}">Long</a>`);
    const origGen = win.__devtool_utils.generateSelector;
    win.__devtool_utils.generateSelector = (el) => {
      if (el.classList && el.classList.contains('off')) return 'main > ' + 'div > '.repeat(60) + 'p.off';
      return origGen(el);
    };
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    expect(obs.truncated).toContain('selectors');
    expect(obs.truncated).toContain('links');
    expect(obs.tokens.color_text['#343434'].ex[0].length).toBe(300);
    expect(obs.links.find((l) => l.startsWith('/aaa')).length).toBe(512);
  });

  it('never presses a menu button that would submit a form', async () => {
    const win = boot();
    let submitted = 0;
    win.document.querySelector('main').insertAdjacentHTML('beforeend',
      '<form id="f"><button aria-haspopup="true" class="btn">Options</button></form>');
    win.document.getElementById('f').addEventListener('submit', (e) => { submitted++; e.preventDefault(); });
    await win.__devtool_designlib.extract({ ignoreLayout: true, openMenus: true });
    expect(submitted).toBe(0);
  });

  it('familyAt names the recorded family that holds an element, as extract fingerprints it', () => {
    const win = boot();
    win.document.querySelector('main').insertAdjacentHTML('beforeend', '<button id="ib" class="btn btn-primary"><span class="ic">+</span>Add</button>');
    const obs = win.__devtool_designlib.extract({ ignoreLayout: true });
    const families = obs.components.map((c) => c.family);
    const primary = obs.components.find((c) => c.sel && win.document.querySelector(c.sel) === win.document.querySelector('main > div.card button'));
    const iconed = obs.components.find((c) => c.sel && win.document.querySelector(c.sel) === win.document.getElementById('ib'));
    expect(win.__devtool_designlib.familyAt('main > div.card button', families)).toBe(primary.family);
    expect(win.__devtool_designlib.familyAt('#ib .ic', families)).toBe(iconed.family); // the closest component ancestor
    expect(iconed.family).not.toBe(primary.family);
    expect(win.__devtool_designlib.familyAt('h1', families)).toBeNull();
    expect(win.__devtool_designlib.familyAt('main > div.card button', [])).toBeNull();
    expect(win.__devtool_designlib.familyAt('#nothing-here', families)).toBeNull();
  });
});

describe('design-lib spacing', () => {
  const html = (body, css) => `<!doctype html><html class="theme"><head><style>${css}</style></head><body>${body}</body></html>`;
  function load(body, css) {
    rt = loadModules(['frames', 'utils', 'page-dom', 'design-lib'], { html: html(body, css), url: 'http://127.0.0.1:4321/shop/',
      before: (win) => { for (const l of ['log', 'warn', 'error']) win.console[l] = () => {}; } });
    return rt.window.__devtool_designlib;
  }
  const find = (obs, key) => obs.boxes.filter((b) => b.k.includes(key));

  it('records an element under its classes, and an unclassed one inside its parent class', () => {
    const lib = load('<div class="card is-open"><h2>A</h2><p>x</p></div><div class="card card--wide"><h2>B</h2><p>y</p></div>',
      '.card{padding:24px} .card--wide{padding:32px} h2{margin:0 0 12px}');
    const obs = lib.extract({ ignoreLayout: true });
    const cards = find(obs, '.card');
    expect(cards.map((b) => b.v[0]).sort()).toEqual(['24px', '32px']);
    expect(cards.find((b) => b.v[0] === '32px').m).toEqual(['card--wide']);
    expect(obs.boxes.some((b) => b.k.some((k) => /is-open/.test(k)))).toBe(false);
    expect(find(obs, '.card h2')[0].v[6]).toBe('12px');
    expect(find(obs, '.card h2')[0].v[8]).toBe('-'); // not a grid: no gap
  });

  it('names a utility-only element without the spacing it is compared by', () => {
    const lib = load('<div class="rounded flex p-4">a</div><div class="flex rounded p-5">b</div>', '.p-4{padding:16px}.p-5{padding:20px}');
    const boxes = find(lib.extract({ ignoreLayout: true }), 'div.flex.rounded');
    expect(boxes.map((b) => b.v[0]).sort()).toEqual(['16px', '20px']);
  });

  it('takes a utility-like class for a kind only when its rule sets spacing', () => {
    const body = '<div class="grid events">a</div>';
    let obs = load(body, '.grid{display:grid;gap:24px}').extract({ ignoreLayout: true });
    expect(obs.boxes[0].k).toEqual(['.grid', '.events']);
    rt.close();
    obs = load(body, '.grid{display:grid} .events{gap:20px}').extract({ ignoreLayout: true });
    expect(obs.boxes[0].k).toEqual(['.events']);
  });

  it('copies an element as inert markup with the rules that style it', () => {
    const lib = load(
      `<section class="list" onclick="x()"><div class="card" onmouseover="y()"><script>z()</script><img src="a.png" onerror="w()">
       <a href="javascript:q()">Go</a><input type="password" value="hunter2"><iframe src="/in"></iframe></div></section><p class="other">no</p>`,
      '.list .card{padding:20px;background:url(img/b.png)} .other{color:red}');
    const snap = lib.snapshot('.card');
    expect(snap.html).not.toMatch(/<script|<iframe|onclick|onmouseover|onerror|javascript:|hunter2/);
    expect(snap.html).toMatch(/^<section class="list" data-agnt-shell=""><div class="card" data-agnt-snap="">/);
    expect(snap.html).toContain('src="/shop/a.png"');
    expect(snap.css).toContain('.list .card');
    expect(snap.css).toContain('/shop/img/b.png');
    expect(snap.css).not.toContain('.other');
    expect(snap.tag).toBe('<div class="card">');
    expect(snap.rules).toEqual([{ sel: '.list .card', css: expect.stringContaining('padding: 20px') }]);
    expect(snap.root.class).toBe('theme');
    expect(lib.snapshot('.gone')).toBe(null);
  });

  it('keeps no field values and no page data from attributes', () => {
    const lib = load(
      `<div data-page='{"csrf":"TOK123"}' class="app"><div class="card" data-state="open" data-user="SECRET1" wire:snapshot="SECRET2" x-data="SECRET3">
       <input type="text" value="SECRET4"><input value="SECRET5"><textarea>SECRET6</textarea><input type="submit" value="Send">
       <user-chip token="SECRET7" style="padding:4px">Ana</user-chip><svg viewBox="0 0 4 4" data-id="SECRET8"><path d="M0 0h4"></path></svg></div></div>`,
      '.card{padding:20px} .card[data-state=open]{color:red}');
    const snap = lib.snapshot('.card');
    expect(JSON.stringify(snap)).not.toMatch(/SECRET|TOK123/);
    expect(snap.tag).toBe('<div class="card" data-state="open">');
    expect(snap.html).toContain('value="Send"');
    expect(snap.html).toContain('d="M0 0h4"');
    expect(lib.snapshot('input').tag).toBe('<input type="text">');
  });

  it('keeps long classes, styles and sources that a rule selects by', () => {
    const long = Array.from({ length: 20 }, (_, i) => 'utility-' + i).join(' '), style = 'color: red; '.repeat(8).trim();
    const lib = load(`<div class="card ${long}" style="${style}"><img src="/${'a'.repeat(80)}.svg"></div>`,
      '.card{padding:20px} [class*="col-"]{float:left} [style*="display:none"]{display:none} img[src$=".svg"]{width:9px}');
    const snap = lib.snapshot('.card');
    expect(snap.tag).toContain(`class="card ${long}"`);
    expect(snap.tag).toContain('style=');
    expect(snap.html).toContain('a.svg"');
  });
});
