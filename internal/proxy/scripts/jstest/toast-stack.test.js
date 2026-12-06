// @vitest-environment node
// toast.js: replace-in-place by key/title, ×N folding of exact repeats, the
// compact stack (newest full, older folded), hex swatches, actions, the
// show(message, opts) signature, and live re-theming on devtool:theme-change.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

function boot(html) {
  rt = loadModules(['frames', 'core', 'ui-tokens', 'shadow-root', 'toast'], {
    html,
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => { fn(0); return 0; };
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  const root = win.__devtoolGetMountRoot();
  const live = () => [...root.querySelectorAll('#__devtool-toast-container > *')]
    .filter((el) => el.style.opacity !== '0');
  return { win, toast: win.__devtool_toast, live };
}

describe('replace in place', () => {
  it('a same-title status toast updates the live card instead of stacking', () => {
    const { toast, live } = boot();
    const a = toast.info('Click an element to redesign', 'Design mode');
    const b = toast.info('Palette extracted: 6 colours', 'Design mode');
    expect(b).toBe(a);
    expect(live()).toHaveLength(1);
    expect(live()[0].textContent).toContain('Palette extracted');
    expect(live()[0].textContent).not.toContain('Click an element');
  });

  it('an explicit key replaces across titles', () => {
    const { toast, live } = boot();
    toast.show({ key: 'inc', type: 'error', title: 'POST /a → 500', message: 'x' });
    toast.show({ key: 'inc', type: 'success', title: 'Fixed', message: 'y' });
    expect(live()).toHaveLength(1);
    expect(live()[0].getAttribute('data-agnt-toast')).toBe('success');
    expect(live()[0].getAttribute('role')).toBeNull();
  });

  it('different errors both stay visible; an exact repeat folds as ×N', () => {
    const { toast, live } = boot();
    toast.error('TypeError at api.mjs:4');
    toast.error('ReferenceError at ui.mjs:9');
    expect(live()).toHaveLength(2);
    toast.error('TypeError at api.mjs:4');
    toast.error('TypeError at api.mjs:4');
    expect(live()).toHaveLength(2);
    const counts = live().map((el) => el.querySelector('[data-agnt-toast-count]').textContent);
    expect(counts).toContain('×3');
  });

  it('generic default titles do not key unrelated warnings together', () => {
    const { toast, live } = boot();
    toast.warning('slow response');
    toast.warning('large bundle');
    expect(live()).toHaveLength(2);
  });
});

describe('compact stack', () => {
  it('folds older toasts behind the newest and unfolds on hover', () => {
    const { toast, live } = boot();
    toast.info('one');
    toast.info('two');
    toast.info('three');
    const stack = () => live().map((el) => el.getAttribute('data-agnt-stack'));
    expect(stack()).toEqual(['back', 'back', 'front']);
    const back = live()[0];
    expect(back.querySelector('[data-agnt-toast-message]').style.display).toBe('none');
    live()[2].onmouseenter();
    expect(stack()).toEqual(['front', 'front', 'front']);
  });

  it('never folds an open secret prompt', () => {
    const { toast, live } = boot();
    toast.show({ input: 'secret', name: 'API_KEY' });
    toast.info('later');
    expect(live().every((el) => el.getAttribute('data-agnt-stack') === 'front')).toBe(true);
  });
});

describe('content', () => {
  it('renders hex colours as swatches without parsing HTML', () => {
    const { toast, live } = boot();
    toast.warning('off-scheme: #7c3aed, <img src=x onerror=alert(1)>', 'Design mode');
    const el = live()[0];
    expect(el.querySelector('[data-agnt-swatch="#7c3aed"]')).not.toBeNull();
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<img src=x');
  });

  it('runs an action and dismisses', () => {
    const { toast, live } = boot();
    let clicked = 0;
    toast.show({ type: 'error', title: 'POST /api → 500', message: 'TypeError', actions: [{ label: 'Details', onClick: () => clicked++ }] });
    live()[0].querySelector('[data-agnt-toast-action="Details"]').click();
    expect(clicked).toBe(1);
    expect(live()).toHaveLength(0);
  });

  it('accepts show(message, options)', () => {
    const { toast, live } = boot();
    toast.show('Saved', { type: 'success' });
    expect(live()[0].getAttribute('data-agnt-toast')).toBe('success');
  });
});

describe('theme', () => {
  it('paints dark glass on a dark host and re-paints on theme change', async () => {
    const { win, toast, live } = boot('<!doctype html><html><head><style>body{background:#ffffff} body.night{background:#0f1117}</style></head><body></body></html>');
    await new Promise((r) => setTimeout(r, 10));
    toast.info('hello', 'Title');
    const light = live()[0].style.background;
    expect(light).toContain('255, 255, 255');
    win.document.body.className = 'night';
    await new Promise((r) => setTimeout(r, 80));
    expect(win.__devtoolTokens.isDark()).toBe(true);
    expect(live()[0].style.background).toContain('18, 20, 26');
    expect(live()[0].querySelector('[data-agnt-toast-title]').style.fontSize).toBe('15px');
  });
});

describe('corner neighbours', () => {
  it('rises above the agent-loop incident cards while they show, and drops back', async () => {
    const { win, toast } = boot();
    const root = win.__devtoolGetMountRoot();
    toast.info('first');
    const container = root.getElementById('__devtool-toast-container');
    expect(container.style.bottom).toBe('0px');
    // agent-loop.js mounts #__devtool-agentloop bottom-right; jsdom has no
    // layout, so the card stack reports a 1280x720 viewport rect by hand.
    win.innerWidth = 1280; win.innerHeight = 720;
    const cards = win.document.createElement('div');
    cards.id = '__devtool-agentloop';
    cards.getBoundingClientRect = () => ({ top: 520, left: 800, width: 460, height: 180, right: 1260, bottom: 700 });
    root.appendChild(cards);
    const card = win.document.createElement('div');
    cards.appendChild(card);
    await new Promise((r) => setTimeout(r, 0)); // MutationObserver
    // 720 - 520 = 200 above the bottom, + 12 gap - 16 container padding.
    expect(container.style.bottom).toBe('196px');
    cards.removeChild(card);
    await new Promise((r) => setTimeout(r, 0));
    expect(container.style.bottom).toBe('0px');
  });

  it('ignores the cards from the opposite corner', async () => {
    const { win, toast } = boot();
    const root = win.__devtoolGetMountRoot();
    win.innerWidth = 1280; win.innerHeight = 720;
    toast.configure({ position: 'bottom-left' });
    toast.info('x');
    const cards = win.document.createElement('div');
    cards.id = '__devtool-agentloop';
    cards.getBoundingClientRect = () => ({ top: 520, left: 800, width: 460, height: 180 });
    cards.appendChild(win.document.createElement('div'));
    root.appendChild(cards);
    await new Promise((r) => setTimeout(r, 0));
    expect(root.getElementById('__devtool-toast-container').style.bottom).toBe('0px');
  });
});
