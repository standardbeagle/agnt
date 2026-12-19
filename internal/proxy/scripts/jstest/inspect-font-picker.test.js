// @vitest-environment node
// Font picker for Inspect's style editor (spec §3, task E5):
// zero-fetch font discovery, --font-* tokens first, 2,000-element scan cap,
// drawing gate, weight strip, stack-preserving selection, in-panel load confirm
// with fontNote, refusal of undeclared/uninstalled typed families, and single-step undo.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadIndicator, loadModules, moduleOrder , withLazyEditor} from './load-bundle.js';

// Each test boots whole jsdom pages (hundreds of elements here); on a loaded
// runner running the full jsdom tier that takes longer than the 5s default.
vi.setConfig({ testTimeout: 30000 });

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const DEFAULT_PAGE = `<!doctype html><html><head><style>
  :root {
    --font-sans: "Inter", sans-serif;
    --font-mono: "JetBrains Mono", monospace;
    --space-4: 16px;
  }
  @font-face {
    font-family: "Inter";
    font-weight: 400;
    font-style: normal;
    src: url("/fonts/inter-400.woff2") format("woff2");
  }
  @font-face {
    font-family: "Fraunces";
    font-weight: 400;
    font-style: normal;
    src: url("/fonts/fraunces-400.woff2") format("woff2");
  }
  @font-face {
    font-family: "Fraunces";
    font-weight: 700;
    font-style: normal;
    src: url("/fonts/fraunces-700.woff2") format("woff2");
  }
  .card { font-family: Roboto, "Open Sans", GhostFont, sans-serif; font-weight: 400; }
  .note { font-family: Georgia, serif; }
</style></head><body>
  <div class="card" id="a" style="width: 200px; height: 80px; font-family: Roboto, &quot;Open Sans&quot;, GhostFont, sans-serif">Hello</div>
  <div class="note" id="b" style="width: 120px; height: 40px; font-family: Georgia, serif">Note</div>
</body></html>`;

const MODULES = new Set(['frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom', 'toast',
  'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform']);

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

function makeStubFace(opts) {
  let loadCalls = 0;
  return {
    family: opts.family,
    weight: opts.weight || '400',
    style: opts.style || 'normal',
    status: opts.status || 'unloaded',
    unicodeRange: opts.unicodeRange || 'U+0-10FFFF',
    load() {
      loadCalls++;
      if (opts.throwOnLoad) {
        throw new Error('FontFace.load() must not be called while browsing: ' + opts.family);
      }
      return Promise.resolve(this);
    },
    get _loadCalls() { return loadCalls; },
  };
}

function makeStubFontFaceSet(faces) {
  let setLoadCalls = 0;
  let checkCalls = 0;
  return {
    forEach(cb) {
      for (const f of faces) cb(f, f, this);
    },
    load() {
      setLoadCalls++;
      throw new Error('document.fonts.load() must not be called');
    },
    check() {
      checkCalls++;
      throw new Error('document.fonts.check() must not be relied on');
    },
    get _loadCalls() { return setLoadCalls; },
    get _checkCalls() { return checkCalls; },
  };
}

async function boot(opts = {}) {
  const html = opts.html || DEFAULT_PAGE;
  const installedSet = new Set((opts.installed || ['Roboto', 'Open Sans', 'Georgia']).map((n) => n.toLowerCase()));
  const measureCalls = [];
  const faces = opts.faces || [
    makeStubFace({ family: 'Inter', weight: '400', status: 'loaded', throwOnLoad: true }),
    makeStubFace({ family: 'Fraunces', weight: '400', status: 'unloaded', throwOnLoad: true }),
    makeStubFace({ family: 'Fraunces', weight: '700', status: 'unloaded', throwOnLoad: true }),
  ];
  const fontSet = makeStubFontFaceSet(faces);
  const extraModules = opts.includeIndicator ? new Set([...MODULES, 'indicator']) : MODULES;

  rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => extraModules.has(n)), {
    html,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);

      Object.defineProperty(win.document, 'fonts', {
        configurable: true,
        value: fontSet,
      });

      // Deterministic canvas measureText stub that records every measured font string.
      const baseWidths = { monospace: 110, serif: 100, 'sans-serif': 104 };
      win.HTMLCanvasElement.prototype.getContext = function(type) {
        if (type !== '2d') return null;
        return {
          font: '10px sans-serif',
          measureText(text) {
            const f = String(this.font || '');
            measureCalls.push({ font: f, text });
            // Match `"Family", generic`
            const m = f.match(/^\d+px\s+"([^"]+)",\s*([a-z-]+)$/i);
            if (m) {
              const fam = m[1].toLowerCase();
              const gen = m[2].toLowerCase();
              if (installedSet.has(fam) && fam === 'times new roman') return { width: baseWidths.serif };
              if (installedSet.has(fam)) {
                // Differs from at least 2 of the 3 generics
                return { width: (baseWidths[gen] || 100) + 37 };
              }
              return { width: baseWidths[gen] || 100 };
            }
            const gMatch = f.match(/^\d+px\s+([a-z-]+)$/i);
            if (gMatch) {
              const gen = gMatch[1].toLowerCase();
              return { width: baseWidths[gen] || 100 };
            }
            return { width: 100 };
          },
        };
      };

      if (typeof opts.before === 'function') opts.before(win);
    },
  });

  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (win.document.readyState === 'loading') {
    await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
  }
  for (const s of rt.sockets) s.open();

  const a = win.document.getElementById('a');
  if (a) {
    a.getBoundingClientRect = () => ({ left: 20, top: 20, width: 200, height: 80, right: 220, bottom: 100, x: 20, y: 20 });
  }
  const b = win.document.getElementById('b');
  if (b) {
    b.getBoundingClientRect = () => ({ left: 300, top: 200, width: 120, height: 40, right: 420, bottom: 240, x: 300, y: 200 });
  }

  if (opts.extraSheets) {
    const origSheets = Array.from(win.document.styleSheets || []);
    const mergedSheets = [...origSheets, ...opts.extraSheets];
    Object.defineProperty(win.document, 'styleSheets', {
      configurable: true,
      get: () => mergedSheets,
    });
  }

  const root = win.__devtoolGetMountRoot();
  const attached = [];
  if (!opts.includeIndicator) {
    win.__devtool_indicator = { addAttachment: (type, data) => attached.push({ type, data }) };
  }

  return {
    win,
    root,
    attached,
    faces,
    fontSet,
    measureCalls,
    se: win.__devtool_style_editor,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    fontBtn: () => root.querySelector('[data-font-button]'),
    picker: () => root.querySelector('[data-font-picker]'),
    stackInput: () => root.querySelector('[data-font-stack-input]'),
  };
}

function press(win, el) {
  el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true }));
  el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, composed: true }));
  el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, composed: true, cancelable: true }));
}

function key(t, k, mods = {}) {
  t.win.document.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
}

describe('Inspect font picker (E5)', () => {
  it('names the serif fallback and explains the unavailable first family', async () => {
    const t = await boot({ installed: ['Roboto', 'Times New Roman'],
      html: '<!doctype html><p style="font-family:Roboto">Other</p><p style="font-family:Times New Roman">Sample</p><div id="a" style="font-family:Georgia, serif">Heading</div>' });
    t.se.open(t.el('a'));
    press(t.win, t.fontBtn());
    expect(t.picker().querySelector('[data-font-weight-family]').textContent).toBe('Georgia unavailable · renders as Times New Roman');
    const close = t.picker().querySelector('[data-popover-close]');
    expect(close.hidden).toBe(false);
    expect(close.style.width).toBe('28px');
    expect(close.parentNode.querySelector('[aria-label=Back]')).toBeTruthy();
    const active = t.picker().querySelector('[aria-selected=true]');
    expect(active.textContent).toContain('Times New Roman');
    expect(active.textContent).toContain('system✓');
    expect(active.querySelector('[data-font-sample]').textContent).toBe('Aa 123');
    close.click();
    expect(t.picker()).toBeNull();
  });

  it('opening the picker from a folded section unfolds it first (no 0x0 anchor)', async () => {
    const t = await boot({ html: '<h1 id="a" style="font-family: Georgia">Heading</h1>' });
    t.se.open(t.el('a'));
    await tick(10);
    const panel = t.panel();
    const btn = t.fontBtn();
    const content = panel.querySelector('#__devtool-style-content');
    let sect = btn.parentElement;
    while (sect && sect.parentElement !== content) sect = sect.parentElement;
    const header = sect.firstElementChild;
    const body = sect.lastElementChild;
    expect(header.getAttribute('aria-expanded')).toBe('true');
    header.click();
    expect(body.style.display).toBe('none');
    btn.click();
    expect(t.picker()).not.toBeNull();
    for (let n = btn; n && n !== content; n = n.parentElement) expect(n.style.display).not.toBe('none');
  });

  it('reveals a scrolled-away font row before placing the picker inside the panel', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);
    const panel = t.panel();
    const content = panel.querySelector('#__devtool-style-content');
    const btn = t.fontBtn();
    const row = btn.closest('[data-property-row]');
    // jsdom has no layout. Model the row relative to the scroller and
    // measure the fixed picker using the coordinates placeMenu writes.
    const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    panel.getBoundingClientRect = () => rect(300, 80, 360, 600);
    content.getBoundingClientRect = () => rect(310, 150, 340, 500);
    content.scrollTop = 400;
    row.getBoundingClientRect = () => rect(310, 250 - content.scrollTop, 340, 30);
    btn.getBoundingClientRect = () => rect(600, row.getBoundingClientRect().top, 40, 24);
    row.scrollIntoView = ({ block }) => {
      expect(block).toBe('nearest');
      content.scrollTop += row.getBoundingClientRect().top - content.getBoundingClientRect().top;
    };
    const proto = t.win.HTMLElement.prototype;
    const original = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function () {
      if (!this.hasAttribute('data-font-picker')) return original.call(this);
      return rect(parseFloat(this.style.left), parseFloat(this.style.top), 300, 320);
    };
    expect(row.getBoundingClientRect().bottom).toBeLessThan(content.getBoundingClientRect().top);
    press(t.win, btn);
    const bounds = panel.getBoundingClientRect();
    const picker = t.picker().getBoundingClientRect();
    expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(content.getBoundingClientRect().top);
    expect(row.getBoundingClientRect().bottom).toBeLessThanOrEqual(content.getBoundingClientRect().bottom);
    expect(picker.top).toBeGreaterThanOrEqual(bounds.top);
    expect(picker.bottom).toBeLessThanOrEqual(bounds.bottom);
    expect(picker.left).toBeGreaterThanOrEqual(bounds.left);
    expect(picker.right).toBeLessThanOrEqual(bounds.right);
  });

  it('renders a font summary with the stack input inside the picker', async () => {
    const t = await boot();
    expect(t.se.detectControlType('font-family', 'Roboto, sans-serif').type).toBe('font');

    t.se.open(t.el('a'));
    await tick(10);

    const btn = t.fontBtn();
    expect(t.stackInput()).toBeNull();
    press(t.win, btn);
    const input = t.stackInput();
    expect(btn).not.toBeNull();
    expect(btn.textContent).toContain('Roboto');
    expect(btn.title).toBe(input.value);
    expect(input).not.toBeNull();
    expect(input.value).toContain('Roboto');

    expect(t.picker()).not.toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('true');

    // Escape closes picker via overlay stack, leaving panel open
    key(t, 'Escape');
    expect(t.picker()).toBeNull();
    expect(t.panel()).not.toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
  });

  it('merges and deduplicates sources with --font-* tokens listed first, omits undeclared uninstalled families, and never measures declared families', async () => {
    const crossOriginSheet = {
      href: 'https://fonts.googleapis.com/css2?family=Fraunces',
      get cssRules() { throw new Error('SecurityError: cross-origin'); },
    };
    const t = await boot({
      extraSheets: [crossOriginSheet],
    });
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.fontBtn());
    const picker = t.picker();
    expect(picker).not.toBeNull();

    const options = [...picker.querySelectorAll('[data-font-option]')];
    const names = options.map((o) => o.getAttribute('data-font-option'));
    const kinds = options.map((o) => o.getAttribute('data-font-kind'));

    // --font-* tokens come first
    expect(kinds[0]).toBe('token');
    expect(kinds[1]).toBe('token');
    expect(names.slice(0, 2)).toEqual(['--font-sans', '--font-mono']);

    // Declared web fonts + installed families + 5 generics are present, deduplicated
    expect(names).toContain('Inter');
    expect(names).toContain('Fraunces');
    expect(names).toContain('Roboto');
    expect(names).toContain('Open Sans');
    expect(names).toContain('Georgia');
    for (const g of ['serif', 'sans-serif', 'monospace', 'system-ui', 'cursive']) {
      expect(names).toContain(g);
    }

    // No duplicates
    const lowerNames = names.map((n) => n.toLowerCase());
    expect(new Set(lowerNames).size).toBe(lowerNames.length);

    // Neither declared nor installed family ("GhostFont") must be absent
    expect(names).not.toContain('GhostFont');

    // CRITICAL: measureText must NEVER be called for any declared family (Inter or Fraunces)
    const measuredFonts = t.measureCalls.map((c) => c.font.toLowerCase());
    expect(measuredFonts.some((f) => f.includes('inter'))).toBe(false);
    expect(measuredFonts.some((f) => f.includes('fraunces'))).toBe(false);

    // Installed check uses the specified sample text and 72px size
    expect(t.measureCalls.length).toBeGreaterThan(0);
    for (const call of t.measureCalls) {
      expect(call.text).toBe('mmmmmmmmmmlli1WQ');
      expect(call.font.startsWith('72px ')).toBe(true);
    }
  });

  it('caps computed font scanning at 2,000 elements and shows the cap footer', async () => {
    const items = [];
    for (let i = 0; i < 2045; i++) {
      items.push('<span class="n">x</span>');
    }
    // Element beyond the 2,000 cap with a unique installed family
    items.push('<span id="tail" style="font-family: TailOnlyFont, sans-serif">tail</span>');

    const html = `<!doctype html><html><head><style>
      .card { font-family: Roboto, sans-serif; }
    </style></head><body>
      <div class="card" id="a" style="font-family: Roboto, sans-serif">A</div>
      ${items.join('')}
    </body></html>`;

    const t = await boot({
      html,
      installed: ['Roboto', 'TailOnlyFont'],
      faces: [],
    });
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.fontBtn());
    const picker = t.picker();
    const footer = picker.querySelector('[data-font-footer]');
    expect(footer).not.toBeNull();
    expect(footer.style.display).not.toBe('none');
    expect(footer.textContent).toMatch(/^Read 2,000 of 2,0\d\d elements$/);

    // TailOnlyFont on element > 2,000 must not have been scanned
    const names = [...picker.querySelectorAll('[data-font-option]')].map((o) => o.getAttribute('data-font-option'));
    expect(names).not.toContain('TailOnlyFont');
  });

  it('draws unloaded FontFace in system-ui with label and never calls load() while browsing or switching weights', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.fontBtn());
    const picker = t.picker();

    const frauncesOpt = picker.querySelector('[data-font-option="Fraunces"]');
    expect(frauncesOpt).not.toBeNull();
    expect(frauncesOpt.getAttribute('data-font-drawn')).toBe('fallback');
    const sample = frauncesOpt.querySelector('[data-font-sample]');
    expect(sample.style.fontFamily).toBe('system-ui');
    expect(frauncesOpt.textContent).toContain('loads when used');

    // Loaded FontFace IS drawn in its own face
    const interOpt = picker.querySelector('[data-font-option="Inter"]');
    expect(interOpt).not.toBeNull();
    expect(interOpt.getAttribute('data-font-drawn')).toBe('own');
    expect(interOpt.querySelector('[data-font-sample]').style.fontFamily.toLowerCase()).toContain('inter');

    // Hovering Fraunces and switching declared weights must NOT trigger any load()
    frauncesOpt.dispatchEvent(new t.win.MouseEvent('mouseenter', { bubbles: true }));
    const w700 = picker.querySelector('[data-font-weight="700"]');
    expect(w700.disabled).toBe(false);
    press(t.win, w700);

    for (const f of t.faces) {
      expect(f._loadCalls).toBe(0);
    }
    expect(t.fontSet._loadCalls).toBe(0);
    expect(t.fontSet._checkCalls).toBe(0);
  });

  it('disables undeclared weights for declared families and enables all weights with system title for installed families', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.fontBtn());
    const picker = t.picker();

    for (const weight of picker.querySelectorAll('[data-font-weight]')) {
      expect(weight.style.minHeight).toBe('24px');
      expect(weight.style.minWidth).toBe('24px');
      expect(weight.style.fontSize).toBe('12px');
    }
    // Inspect Fraunces (declared weights 400 and 700, both unloaded)
    const frauncesOpt = picker.querySelector('[data-font-option="Fraunces"]');
    frauncesOpt.dispatchEvent(new t.win.MouseEvent('mouseenter', { bubbles: true }));

    const w300 = picker.querySelector('[data-font-weight="300"]');
    const w400 = picker.querySelector('[data-font-weight="400"]');
    const w700 = picker.querySelector('[data-font-weight="700"]');
    const w900 = picker.querySelector('[data-font-weight="900"]');

    expect(w300.disabled).toBe(true);
    expect(w300.title).toBe('not declared; the browser would fake it');
    expect(w900.disabled).toBe(true);
    expect(w900.title).toBe('not declared; the browser would fake it');

    expect(w400.disabled).toBe(false);
    expect(frauncesOpt.style.height).toBe('32px');
    expect(frauncesOpt.textContent).toContain('Aa 123');
    expect(w300.hidden).toBe(true);
    expect(w400.hidden || w700.hidden).toBe(false);
    picker.querySelector('[data-font-more]').click();
    expect(w300.hidden).toBe(false);
    expect(w300.disabled).toBe(true);
    expect(w400.getAttribute('data-weight-state')).toBe('unloaded');
    expect(w400.title).toContain('loads when used');
    expect(w700.disabled).toBe(false);
    expect(w700.getAttribute('data-weight-state')).toBe('unloaded');

    // Inspect installed system font (Roboto): every weight 100-900 enabled with system title
    const robotoOpt = picker.querySelector('[data-font-option="Roboto"]');
    robotoOpt.dispatchEvent(new t.win.MouseEvent('mouseenter', { bubbles: true }));

    for (const w of [100, 200, 300, 400, 500, 600, 700, 800, 900]) {
      const btn = picker.querySelector(`[data-font-weight="${w}"]`);
      expect(btn.disabled).toBe(false);
      expect(btn.title).toBe('system font: depends on the weights installed on this machine');
    }
  });

  it('refuses a typed family declared nowhere and not installed, queueing nothing', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    const beforeFont = t.el('a').style.getPropertyValue('font-family');
    press(t.win, t.fontBtn());
    const picker = t.picker();

    const search = picker.querySelector('[data-font-search]');
    search.value = 'NonExistentBrandFont';
    search.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    const notice = picker.querySelector('[data-font-notice]');
    expect(notice.style.display).toBe('block');
    expect(notice.textContent.toLowerCase()).toContain('load it first');
    expect(notice.textContent.toLowerCase()).toContain('fallback in the stack text');
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.el('a').style.getPropertyValue('font-family')).toBe(beforeFont);
  });

  it('keeps the existing stack without duplicates and quotes families with spaces', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    // Original stack: Roboto, "Open Sans", GhostFont, sans-serif
    press(t.win, t.fontBtn());
    const openSansOpt = t.picker().querySelector('[data-font-option="Open Sans"]');
    press(t.win, openSansOpt);

    // "Open Sans" moves to front (quoted), Roboto & GhostFont & sans-serif stay, no duplicate Open Sans
    expect(t.el('a').style.getPropertyValue('font-family')).toBe('"Open Sans", Roboto, GhostFont, sans-serif');
    const changes = t.se.getChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].property).toBe('font-family');
    expect(changes[0].current).toBe('"Open Sans", Roboto, GhostFont, sans-serif');
    expect(changes[0].fontNote).toBeUndefined();
  });

  it('shows in-panel confirm for declared-but-unloaded family, writes only on Yes with fontNote, and carries fontNote in attachment', async () => {
    const fontsSheet = {
      href: 'http://proxy.test/fonts.css',
      cssRules: [
        {
          type: 5,
          cssText: '@font-face { font-family: "Fraunces"; font-weight: 400; font-style: normal; src: url("/fonts/fraunces.woff2"); }',
          style: {
            getPropertyValue(p) {
              if (p === 'font-family') return '"Fraunces"';
              if (p === 'font-weight') return '400';
              if (p === 'font-style') return 'normal';
              return '';
            },
          },
        },
      ],
    };

    const html = `<!doctype html><html><head><style>
      .card { font-family: Georgia, serif; }
    </style></head><body>
      <div class="card" id="a" style="font-family: Georgia, serif">Heading</div>
    </body></html>`;

    const t = await boot({
      html,
      installed: ['Georgia'],
      faces: [makeStubFace({ family: 'Fraunces', weight: '400', status: 'unloaded', throwOnLoad: true })],
      extraSheets: [fontsSheet],
    });
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.fontBtn());
    const picker = t.picker();

    // Clicking unloaded Fraunces must show in-panel confirm, NOT write yet
    press(t.win, picker.querySelector('[data-font-option="Fraunces"]'));
    const confirmBox = picker.querySelector('[data-font-confirm]');
    expect(confirmBox.style.display).toBe('block');
    expect(confirmBox.textContent).toContain('Using Fraunces makes the browser load it (declared in /fonts.css). Use it?');
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.el('a').style.getPropertyValue('font-family')).toBe('Georgia, serif');

    // Cancel keeps everything untouched
    press(t.win, picker.querySelector('[data-font-confirm-no]'));
    expect(confirmBox.style.display).toBe('none');
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.el('a').style.getPropertyValue('font-family')).toBe('Georgia, serif');

    // Click again and confirm Yes
    press(t.win, picker.querySelector('[data-font-option="Fraunces"]'));
    press(t.win, picker.querySelector('[data-font-confirm-yes]'));

    expect(t.picker()).toBeNull();
    expect(t.el('a').style.getPropertyValue('font-family')).toBe('Fraunces, Georgia, serif');
    const changes = t.se.getChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].fontNote).toBe('Fraunces is declared in /fonts.css and was loaded for this preview');

    // Attach carries fontNote onto the attachment's changes
    press(t.win, t.panel().querySelector('#__devtool-style-attach-btn'));
    press(t.win, t.panel().querySelector('[data-review-send]'));
    expect(t.attached).toHaveLength(1);
    expect(t.attached[0].type).toBe('style-edit');
    expect(t.attached[0].data.changes[0].fontNote).toBe('Fraunces is declared in /fonts.css and was loaded for this preview');
  });

  it('names the cross-origin <link> href in the confirm and fontNote when the declaring stylesheet cannot be read, and confirms when only some subsets are loaded', async () => {
    const html = `<!doctype html><html><head>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces">
      <style>.card { font-family: Georgia, serif; }</style>
    </head><body>
      <div class="card" id="a" style="font-family: Georgia, serif">Heading</div>
    </body></html>`;

    const crossOriginSheet = {
      href: 'https://fonts.googleapis.com/css2?family=Fraunces',
      get cssRules() { throw new Error('SecurityError'); },
    };

    // One subset loaded, another subset unloaded -> must still confirm
    const t = await boot({
      html,
      installed: ['Georgia'],
      faces: [
        makeStubFace({ family: 'Fraunces', weight: '400', status: 'loaded', unicodeRange: 'U+0000-00FF', throwOnLoad: true }),
        makeStubFace({ family: 'Fraunces', weight: '400', status: 'unloaded', unicodeRange: 'U+0100-024F', throwOnLoad: true }),
      ],
      extraSheets: [crossOriginSheet],
    });
    t.se.open(t.el('a'));
    await tick(10);

    press(t.win, t.fontBtn());
    const picker = t.picker();
    press(t.win, picker.querySelector('[data-font-option="Fraunces"]'));

    const confirmBox = picker.querySelector('[data-font-confirm]');
    expect(confirmBox.style.display).toBe('block');
    expect(confirmBox.textContent).toContain('https://fonts.googleapis.com/css2?family=Fraunces');

    press(t.win, picker.querySelector('[data-font-confirm-yes]'));
    expect(t.se.getChanges()[0].fontNote).toBe(
      'Fraunces is declared in https://fonts.googleapis.com/css2?family=Fraunces and was loaded for this preview'
    );
  });

  it('records one history step so undo restores the old stack and redo re-applies it', async () => {
    const t = await boot();
    t.se.open(t.el('a'));
    await tick(10);

    const originalStack = t.el('a').style.getPropertyValue('font-family');
    press(t.win, t.fontBtn());
    press(t.win, t.picker().querySelector('[data-font-option="Inter"]'));

    expect(t.el('a').style.getPropertyValue('font-family')).toBe('Inter, Roboto, "Open Sans", GhostFont, sans-serif');
    expect(t.se.getChanges()).toHaveLength(1);

    // One undo restores the old stack and clears the change ledger
    key(t, 'z', { ctrlKey: true });
    expect(t.el('a').style.getPropertyValue('font-family')).toBe(originalStack);
    expect(t.se.getChanges()).toHaveLength(0);
    expect(t.fontBtn().title).toBe(originalStack);

    // Redo puts the chosen font stack back
    key(t, 'z', { ctrlKey: true, shiftKey: true });
    expect(t.el('a').style.getPropertyValue('font-family')).toBe('Inter, Roboto, "Open Sans", GhostFont, sans-serif');
    expect(t.se.getChanges()).toHaveLength(1);
  });

  it('indicator formatter writes the font: line after token: for style-edit attachments carrying fontNote', { timeout: 30_000 }, async () => {
    rt = await loadIndicator();
    const { win, ind, root, sockets } = rt;
    for (const s of sockets) s.open();
    ind.togglePanel(true);
    ind.addAttachment('style-edit', {
      label: 'h1: 1 change',
      summary: 'h1: 1 style change',
      selector: 'h1.hero',
      element: { tag: 'h1', id: '', classes: ['hero'], text: 'Hello' },
      changes: [
        {
          property: 'font-family',
          scope: 'inline',
          original: 'Georgia, serif',
          current: 'Fraunces, Georgia, serif',
          token: '--font-display',
          fontNote: 'Fraunces is declared in /fonts.css and was loaded for this preview',
          source: { selector: '.hero', sheet: '/styles.css', value: 'Georgia, serif' },
        },
      ],
    });
    ind.setMessage('Update heading font');
    const sendBtn = root.querySelector('.__devtool-send');
    expect(sendBtn).not.toBeNull();
    press(win, sendBtn);

    const sent = sockets.flatMap((s) => s.sent).filter((m) => m && m.type === 'panel_message');
    expect(sent.length).toBeGreaterThan(0);
    const last = sent[sent.length - 1];
    const msg = (last.payload && last.payload.payload && last.payload.payload.message)
      || (last.payload && last.payload.message)
      || (last.data && last.data.payload && last.data.payload.message)
      || '';
    expect(msg).toContain(
      '    token: the new value equals var(--font-display), a token named for this kind of property; write the token\n' +
      '    font: Fraunces is declared in /fonts.css and was loaded for this preview\n' +
      '    rule: .hero in /styles.css sets font-family: Georgia, serif'
    );
  });
});
