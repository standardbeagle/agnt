// @vitest-environment node
// ui-tokens.js host-scheme detection: the chrome follows the HOST PAGE's
// painted background, not prefers-color-scheme, and a flip fires
// 'devtool:theme-change' and rewrites the --agnt-* vars on the shadow host.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot(html, opts = {}) {
  rt = loadModules(['ui-tokens', 'shadow-root'], {
    html,
    before: (win) => {
      for (const level of ['log', 'warn']) win.console[level] = () => {};
      // OS says light unless the test says otherwise.
      win.matchMedia = (q) => ({
        matches: !!(opts.osDark && /prefers-color-scheme: dark/.test(q)),
        addEventListener() {},
      });
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  return rt.window;
}

const page = (css, attrs = '') =>
  `<!doctype html><html${attrs}><head><style>${css}</style></head><body><main>app</main></body></html>`;

describe('host scheme', () => {
  it('picks dark tokens for a dark body on a light-preferring OS', () => {
    const win = boot(page('body { background: #0f1117; }'));
    const t = win.__devtoolTokens;
    expect(t.isDark()).toBe(true);
    expect(t.theme()).toBe(t.colorDark);
    expect(t.scheme().source).toBe('host');
    expect(t.scheme().luminance).toBeLessThan(0.05);
  });

  it('picks light tokens for a light page on a dark-preferring OS', () => {
    const win = boot(page('body { background: #f8fafc; }'), { osDark: true });
    expect(win.__devtoolTokens.isDark()).toBe(false);
    expect(win.__devtoolTokens.theme()).toBe(win.__devtoolTokens.color);
  });

  it('falls through a transparent body to <html>', () => {
    const win = boot(page('html { background: rgb(20, 22, 30); } body { background: transparent; }'));
    expect(win.__devtoolTokens.isDark()).toBe(true);
  });

  it('reads oklch backgrounds (Tailwind v4)', () => {
    const t = boot(page('')).__devtoolTokens;
    expect(t.luminance('oklch(0.129 0.042 264.695)')).toBeLessThan(0.03);
    expect(t.luminance('oklch(98.5% 0 0)')).toBeGreaterThan(0.9);
    expect(t.luminance('color(srgb 0.1 0.1 0.12)')).toBeLessThan(0.03);
    expect(t.luminance('rgb(15 17 23 / 1)')).toBeLessThan(0.01);
    expect(t.contrast('#ffffff', '#000000')).toBeCloseTo(21, 0);
  });

  it('uses an explicit page hint when nothing is painted', () => {
    const win = boot(page('', ' class="dark"'));
    expect(win.__devtoolTokens.isDark()).toBe(true);
    expect(win.__devtoolTokens.scheme().source).toBe('hint');
  });

  it('calls an unpainted page light (the canvas is white)', () => {
    const win = boot(page(''), { osDark: true });
    expect(win.__devtoolTokens.isDark()).toBe(false);
    expect(win.__devtoolTokens.scheme().source).toBe('canvas');
  });

  it('reads body { background } before the parser reaches <body>', () => {
    // The bundle runs in <head>: no document.body yet. A probe body reads the
    // stylesheet's answer and is removed in the same tick.
    const win = boot(page('body { background: #0b0f17; }'), {
      before: (w) => { w.document.body.remove(); },
    });
    expect(win.__devtoolTokens.isDark()).toBe(true);
    expect(win.document.querySelector('[data-devtool-probe]')).toBeNull();
    expect(win.document.body).toBeNull();
  });

  it('fires devtool:theme-change and rewrites the host vars on a flip', async () => {
    const win = boot(page('body { background: #ffffff; } body.night { background: #0f1117; }'));
    const t = win.__devtoolTokens;
    await new Promise((r) => setTimeout(r, 10)); // DOMContentLoaded / ready probe
    expect(t.isDark()).toBe(false);
    const host = win.document.getElementById('__devtool-root');
    expect(host.style.getPropertyValue('--agnt-surface')).toBe('#ffffff');
    const events = [];
    t.onThemeChange((d) => events.push(d));
    win.document.body.className = 'night';
    await new Promise((r) => setTimeout(r, 80)); // MutationObserver + coalesce
    expect(events).toHaveLength(1);
    expect(events[0].dark).toBe(true);
    expect(t.isDark()).toBe(true);
    expect(host.getAttribute('data-agnt-scheme')).toBe('dark');
    expect(host.style.getPropertyValue('--agnt-surface')).toBe(t.colorDark.surface);
    expect(t.vars.surface).toBe('var(--agnt-surface, #ffffff)');
    expect(t.vars.textMuted).toBe('var(--agnt-text-muted, #64748b)');
  });

  it('honours a persisted user override over the host', () => {
    const win = boot(page('body { background: #0f1117; }'), {
      before: (w) => { w.localStorage.setItem('__devtool_scheme', 'light'); },
    });
    const t = win.__devtoolTokens;
    expect(t.isDark()).toBe(false);
    expect(t.scheme().source).toBe('override');
    t.setScheme('auto');
    expect(t.isDark()).toBe(true);
    expect(win.localStorage.getItem('__devtool_scheme')).toBeNull();
  });

  it('keeps the existing token API', () => {
    const t = boot(page('')).__devtoolTokens;
    for (const k of ['z', 'color', 'colorDark', 'theme', 'isDark', 'motion']) expect(t[k]).toBeDefined();
    expect(t.z.highlight).toBeLessThan(t.z.annotation);
    expect(t.z.annotation).toBeLessThan(t.z.panel);
    expect(Object.keys(t.colorDark).sort()).toEqual(Object.keys(t.color).sort());
  });
});

describe('chrome shell', () => {
  it('reads the content frame, not the shell document', async () => {
    rt = loadModules(['frames', 'ui-tokens', 'shadow-root'], {
      role: 'chrome',
      html: '<!doctype html><html><head><style>body{background:#ffffff}</style></head><body></body></html>',
      before: (win) => {
        for (const level of ['log', 'warn']) win.console[level] = () => {};
        win.matchMedia = () => ({ matches: false, addEventListener() {} });
      },
    });
    expect(rt.errors).toEqual({});
    const win = rt.window;
    const t = win.__devtoolTokens;
    // The white shell body is agnt chrome: it must not decide the scheme.
    expect(t.scheme().source).toBe('media');
    const f = win.document.createElement('iframe');
    f.id = '__devtool_content_frame';
    win.document.body.appendChild(f);
    const cd = f.contentDocument;
    cd.open();
    cd.write('<!doctype html><html><head><style>body{background:#0f1117}</style></head><body>app</body></html>');
    cd.close();
    win.__devtool_frames.register({ frameId: 'f1', win: f.contentWindow });
    const events = [];
    t.onThemeChange((d) => events.push(d));
    expect(t.probeHost().dark).toBe(true);
    expect(events).toHaveLength(1);
    // The shell canvas (the gutter beside a docked panel) takes the page colour.
    expect(win.document.documentElement.style.backgroundColor).toBe('rgb(15, 17, 23)');
  });

  it('adopts a scheme pushed up by the content frame', () => {
    rt = loadModules(['frames', 'ui-tokens', 'shadow-root'], {
      role: 'chrome',
      before: (win) => { win.matchMedia = () => ({ matches: false, addEventListener() {} }); },
    });
    const t = rt.window.__devtoolTokens;
    expect(t.isDark()).toBe(false);
    t.adoptHost({ dark: true, source: 'host', luminance: 0.006, background: 'rgb(15, 17, 23)' });
    expect(t.isDark()).toBe(true);
    expect(t.scheme().background).toBe('rgb(15, 17, 23)');
  });
});
