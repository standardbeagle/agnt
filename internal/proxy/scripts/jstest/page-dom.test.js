// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js).
// page-dom.js (window.__devtool_page) is the one way auditors read the host
// page, and it always excludes agnt's own injection. These tests build a page
// with agnt's injected root (the #__devtool-root host with its shadow tree,
// data-agnt-* markers and the purple --agnt-* tokens in its inline style,
// light-DOM children that would be findings if they were the page's, and an
// agnt stylesheet), and prove for every audit that:
//   1. the result is the same with and without agnt's injection, and
//   2. a real host-page issue next to it is still reported.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules, shipped } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

// agnt's injection, shaped like the real one (see the probe in the showcase
// work: the host's inline style is `all: initial` expanded, then the tokens).
const AGNT = `
  <style data-devtool-ui>:root { --agnt-surface: #7c3aed; } .agnt-chip { color: #a855f7 !important; background: linear-gradient(90deg, #7c3aed, #a855f7); }</style>
  <div id="__devtool-root" data-agnt-scheme="light" data-agnt-motion="full"
       style="all: initial; color: initial; --agnt-primary: #6366f1; --agnt-chaos: #a855f7; --agnt-chaos-deep: #7c3aed">
    <img src="/__devtool/mark.png">
    <span id="agntdup">a</span><span id="agntdup">b</span>
    <a href="javascript:void(0)">agnt</a>
    <div class="wrap-agnt" style="transform: translateZ(0)"><div style="position: fixed">bar</div></div>
  </div>`.replace(/>\s+</g, '><').trim(); // agnt injects no whitespace of its own

// The page: one real issue per audit.
const PAGE = `
  <style>:root { --brand: #13606b; } .hero { color: #13606b; } .xf { transform: translateZ(0); } .bar { position: fixed; bottom: 0; }</style>
  <main>
    <h1 class="hero">Tidepool</h1>
    <img src="hero.png">
    <p id="dup">one</p><p id="dup">two</p>
    <a href="javascript:void(0)">old link</a>
    <div class="xf"><div class="bar">Ready up</div></div>
  </main>`;

function boot(withAgnt, modules, opts = {}) {
  const body = PAGE + (withAgnt ? AGNT : '');
  rt = loadModules(['frames', 'utils', 'page-dom', ...modules], {
    html: `<!doctype html><html lang="en"><head><title>T</title></head><body>${body}</body></html>`,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  if (withAgnt) {
    // agnt's shadow tree, with content that would be findings in light DOM.
    const host = win.document.getElementById('__devtool-root');
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<img src="x.png"><p id="dup">shadow</p>';
  }
  return win;
}

// norm: the audit result minus wall-clock fields, comparable across runs.
function norm(result) {
  return JSON.parse(JSON.stringify(result, (k, v) => (/^(checkedAt|timestamp|duration\w*|elapsed\w*)$/.test(k) ? undefined : v)));
}

function both(modules, run, opts) {
  const without = norm(run(boot(false, modules, opts)));
  rt.close(); rt = null;
  const withAgnt = norm(run(boot(true, modules, opts)));
  return { without, withAgnt, text: JSON.stringify(withAgnt) };
}

const AGNT_TRACE = /__devtool|agntdup|wrap-agnt|6366f1|a855f7|7c3aed|mark\.png/i;

describe('__devtool_page excludes agnt and states its root', () => {
  it('query/queryAll/walk/styleSheets/customProperties/elementsFromPoint never answer agnt', () => {
    const win = boot(true, []);
    const page = win.__devtool_page;
    expect(page.doc()).toBe(win.document);
    expect(page.queryAll('img').map((i) => i.getAttribute('src'))).toEqual(['hero.png']);
    expect(page.queryAll('[id]').map((e) => e.id)).toEqual(['dup', 'dup']);
    expect(page.getById('agntdup')).toBeNull();
    const seen = [];
    page.walk((el) => { seen.push(el.id || el.localName); });
    expect(seen).not.toContain('__devtool-root');
    expect(seen).not.toContain('agntdup');
    expect(page.styleSheets()).toHaveLength(1);
    expect(page.customProperties()).toEqual({ '--brand': '#13606b' });
    expect(page.isAgntNode(win.document.getElementById('__devtool-root').shadowRoot.querySelector('p'))).toBe(true);
    expect(page.isAgntProperty('--agnt-primary')).toBe(true);
    // data-agnt-ignore is the developer's marker, not an agnt node.
    const marked = win.document.createElement('div');
    marked.setAttribute('data-agnt-ignore', '');
    win.document.body.appendChild(marked);
    expect(page.isAgntNode(marked)).toBe(false);
    // Hit testing: agnt's overlay on top answers the page element under it.
    win.document.elementsFromPoint = () => [win.document.getElementById('__devtool-root'), win.document.querySelector('h1')];
    win.document.elementFromPoint = () => win.document.getElementById('__devtool-root');
    expect(page.elementFromPoint(5, 5)).toBe(win.document.querySelector('h1'));
    expect(page.selectorFor(win.document.querySelector('h1'))).not.toBe('');
    const clean = page.cleanClone().outerHTML;
    expect(clean).not.toMatch(AGNT_TRACE);
    expect(clean).toContain('hero.png');
  });

  it('in the chrome shell answers the active content frame, never the shell', () => {
    const win = boot(false, []);
    const content = { document: { marker: 'content-doc', documentElement: {} } };
    win.__devtool_context = { isChrome: () => true, activeContent: () => ({ win: content }), contentFrame: () => null };
    expect(win.__devtool_page.doc()).toBe(content.document);
    win.__devtool_context = { isChrome: () => true, activeContent: () => null, contentFrame: () => null };
    expect(win.__devtool_page.doc()).not.toBe(win.document); // empty, not the shell
    expect(win.__devtool_page.queryAll('*').length).toBeLessThan(5);
  });
});

describe('every audit ignores agnt and still catches the page', () => {
  it('DOM audit: duplicate ids', () => {
    const r = both(['audit-utils', 'audit-dom'], (w) => w.__devtool_audit_dom.auditDOMComplexity({ raw: true }));
    expect(r.withAgnt).toEqual(r.without);
    expect(r.text).not.toMatch(AGNT_TRACE);
    expect(r.text).toMatch(/dup/);
  });

  it('CSS audit', () => {
    const r = both(['audit-utils', 'audit-css'], (w) => w.__devtool_audit_css.auditCSS({ raw: true }));
    expect(r.withAgnt).toEqual(r.without);
    expect(r.text).not.toMatch(AGNT_TRACE);
  });

  it('page-quality audit: javascript: link, missing alt', () => {
    const r = both(['audit-utils', 'audit-dom', 'audit-css', 'audit-security', 'audit-performance', 'audit-quality'],
      (w) => w.__devtool_audit.auditPageQuality({ raw: true }));
    expect(r.withAgnt).toEqual(r.without);
    expect(r.text).not.toMatch(AGNT_TRACE);
    expect(r.text).toMatch(/javascript:|uncrawlable/i);
  });

  it('accessibility (basic checks) resolves the same with and without agnt', async () => {
    const run = async (withAgnt) => {
      const w = boot(withAgnt, ['audit-utils', 'accessibility']);
      const res = norm(await w.__devtool_accessibility.auditAccessibility({ useBasic: true }));
      rt.close(); rt = null;
      return res;
    };
    const without = await run(false);
    const withAgnt = await run(true);
    expect(withAgnt).toEqual(without);
    const text = JSON.stringify(withAgnt);
    expect(text).not.toMatch(AGNT_TRACE);
    expect(text).toContain('hero.png');
  });

  it('accessibility (axe): axe gets an explicit context excluding agnt, with the level\'s rules', async () => {
    const win = boot(true, ['audit-utils', 'accessibility'], {
      before: (w) => {
        w.axe = {
          version: 'stub',
          run: (context, options) => {
            w.__axeArgs = { context, options };
            return Promise.resolve({ violations: [], passes: [], incomplete: [] });
          },
        };
      },
    });
    await win.__devtool_accessibility.auditAccessibility({ mode: 'standard' });
    const { context, options } = win.__axeArgs;
    expect(context.exclude.flat()).toEqual(expect.arrayContaining(['#__devtool-root', '[id^="__devtool"]']));
    expect(options.runOnly.values).toContain('wcag2aa');
  });

  it('layout diagnostics: the page\'s containing-block trap, not agnt\'s', () => {
    const r = both(['inspection', 'visual', 'layout'], (w) => w.__devtool_layout.diagnose());
    expect(r.withAgnt.findings).toEqual(r.without.findings);
    expect(r.text).not.toMatch(AGNT_TRACE);
    expect(r.withAgnt.findings.map((f) => f.check)).toContain('containing-block-trap');
  });

  it('responsive overflow detector: the page\'s wide element, not agnt\'s', () => {
    const stub = (w) => {
      Object.defineProperty(w, 'innerWidth', { configurable: true, get: () => 375 });
      const wide = (el) => { el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 40, right: 900, bottom: 40, x: 0, y: 0 }); };
      wide(w.document.querySelector('.hero'));
      const agntBar = w.document.querySelector('.wrap-agnt');
      if (agntBar) wide(agntBar);
      return w.__devtool_responsive.detectOverflowIssues(w, 375);
    };
    const r = both(['audit-utils', 'responsive'], stub);
    expect(r.withAgnt).toEqual(r.without);
    expect(r.text).not.toMatch(AGNT_TRACE);
    expect(r.text).toMatch(/hero|h1/);
  });

  it('design audit (Impeccable): agnt\'s purple tokens never cost the page; the page\'s own purple still does', () => {
    const detect = (extraCss) => (w) => {
      if (extraCss) {
        const st = w.document.createElement('style');
        st.textContent = extraCss;
        w.document.head.appendChild(st);
      }
      w.__IMPECCABLE_CONFIG__ = { autoScan: false };
      // jsdom has no observers; the detector only wires them for live mode.
      for (const name of ['IntersectionObserver', 'ResizeObserver', 'MutationObserver']) {
        if (!w[name]) w[name] = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
      }
      w.eval(shipped('impeccable-detect.js'));
      const out = w.impeccableDetect() || [];
      return out.flatMap((e) => (e.findings || []).map((f) => f.type)).sort();
    };
    const clean = both(['audit-utils'], detect(''));
    expect(clean.withAgnt).toEqual(clean.without);
    expect(clean.withAgnt).not.toContain('ai-color-palette');

    const purple = both(['audit-utils'], detect('.cta { color: #7c3aed; background: linear-gradient(90deg, #7c3aed, #a855f7); }'));
    expect(purple.withAgnt).toEqual(purple.without);
    expect(purple.withAgnt).toContain('ai-color-palette');
  });
});
