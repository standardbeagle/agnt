// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// indicator-layout.js: the developer panel opens as a compact popover anchored
// to the indicator button by default; docked as a drawer it pushes the shell's
// content frame aside while open; it detaches into a floating window when its
// header is dragged, re-docks when dropped on a side edge, and persists all of
// it. jsdom's viewport is 1024x768.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// pointerDrag applies moves once per animation frame; two frames settle it.
const frames = () => wait(40);

function pointer(win, target, type, x, y) {
  const Ctor = win.PointerEvent || win.MouseEvent;
  target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
}

async function drag(win, el, from, to) {
  pointer(win, el, 'pointerdown', from[0], from[1]);
  pointer(win, win, 'pointermove', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await frames();
  pointer(win, win, 'pointermove', to[0], to[1]);
  await frames();
  pointer(win, win, 'pointerup', to[0], to[1]);
}

const header = (root) => root.querySelector('.__devtool-panel-header');
const handle = (root) => root.querySelector('.__devtool-panel-resize');
const dockAttr = (win) => win.document.documentElement.getAttribute('data-agnt-dock');
const savedLayout = (win) => JSON.parse(win.localStorage.getItem('__devtool_panel_layout'));

function seedLayout(layout) {
  return { before: (win) => win.localStorage.setItem('__devtool_panel_layout', JSON.stringify(layout)) };
}
// The drawer cases start from a saved left dock (the default is the popover).
const LEFT = seedLayout({ mode: 'left', dockWidth: 420, float: null });

// Each case evaluates the whole indicator bundle in jsdom (~1s alone); under
// the full parallel tier that can pass vitest's 5s default, so the ceiling is
// a generous liveness bound, not a latency budget.
describe('panel layout', { timeout: 30_000 }, () => {
  it('defaults to a compact popover anchored above the bug that covers neither the bug nor the app frame', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { win, ind } = rt;
    const panel = ind.state.panel;
    expect(ind.panelLayout()).toEqual({ mode: 'pop', dockWidth: 420, float: null });
    ind.togglePanel(true);
    expect(panel.getAttribute('data-dock')).toBe('pop');
    // Bug at its default (20, 20) from the bottom-left: the popover opens
    // above it, left-aligned with it, 440px wide, content height.
    expect(panel.getAttribute('data-pop-side')).toBe('above');
    expect([panel.style.left, panel.style.width, panel.style.height, panel.style.top]).toEqual(['20px', '440px', 'auto', 'auto']);
    expect(panel.style.bottom).toBe((20 + 40 + 10) + 'px');
    expect(parseInt(panel.style.maxHeight, 10)).toBeLessThanOrEqual(768 - 70 - 8);
    expect(dockAttr(win)).toBeNull();
    expect(win.document.getElementById('__devtool-dock-inset-style')).toBeNull();
    expect(ind.state.bug.style.visibility).toBe('');
  });

  it('the popover opens below and right-aligned for a bug in the top-right corner, and follows a bug drag', async () => {
    rt = await loadIndicator({ role: 'chrome', before: (win) => win.localStorage.setItem('__devtool_prefs', JSON.stringify({ position: { x: 950, y: 690 }, isVisible: true })) });
    const { win, ind } = rt;
    const panel = ind.state.panel;
    ind.togglePanel(true);
    expect(panel.getAttribute('data-pop-side')).toBe('below');
    // Right edges aligned: 950 + 40 - 440.
    expect(panel.style.left).toBe('550px');
    expect(panel.style.top).toBe((768 - 690 + 10) + 'px');
    expect(panel.style.bottom).toBe('auto');

    // Dragging the bug to the bottom-left carries the open popover with it.
    const bug = ind.state.bug;
    const ev = (type, x, y) => new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    bug.dispatchEvent(ev('mousedown', 970, 60));
    win.document.dispatchEvent(ev('mousemove', 300, 600));
    win.document.dispatchEvent(ev('mousemove', 40, 700));
    await frames();
    win.document.dispatchEvent(ev('mouseup', 40, 700));
    expect(panel.getAttribute('data-pop-side')).toBe('above');
    expect(panel.style.left).toBe(ind.state.bug.style.left);
  });

  it('a header drag detaches the popover into a float window', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    await drag(win, header(root), [100, 300], [400, 320]);
    expect(ind.panelLayout().mode).toBe('float');
    expect(ind.state.panel.getAttribute('data-dock')).toBe('float');
    expect(savedLayout(win).mode).toBe('float');
  });

  it('a docked left drawer pushes the content frame while open', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind } = rt;
    const panel = ind.state.panel;
    expect(ind.panelLayout()).toEqual({ mode: 'left', dockWidth: 420, float: null });
    expect(panel.getAttribute('data-dock')).toBe('left');
    expect([panel.style.left, panel.style.top, panel.style.bottom, panel.style.width]).toEqual(['0px', '0px', '0px', '420px']);
    expect(dockAttr(win)).toBeNull();

    ind.togglePanel(true);
    expect(dockAttr(win)).toBe('left');
    expect(win.document.documentElement.style.getPropertyValue('--agnt-dock-width')).toBe('420px');
    expect(win.document.getElementById('__devtool-dock-inset-style')).toBeTruthy();
    // The drawer covers the bug's default bottom-left corner.
    expect(ind.state.bug.style.visibility).toBe('hidden');

    ind.togglePanel(false);
    expect(dockAttr(win)).toBeNull();
    expect(ind.state.bug.style.visibility).toBe('');
  });

  it('overlays instead of pushing outside the chrome shell', async () => {
    rt = await loadIndicator(LEFT);
    const { win, ind } = rt;
    ind.togglePanel(true);
    expect(ind.panelLayout().mode).toBe('left');
    expect(dockAttr(win)).toBeNull();
    expect(win.document.getElementById('__devtool-dock-inset-style')).toBeNull();
  });

  it('a header drag detaches the drawer into a float window that follows the pointer', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    await drag(win, header(root), [100, 20], [400, 120]);
    const layout = ind.panelLayout();
    expect(layout.mode).toBe('float');
    expect(layout.float.w).toBe(420);
    // jsdom rects are all zero, so the grab offset is the pointer itself.
    expect([layout.float.x, layout.float.y]).toEqual([300, 100]);
    expect(ind.state.panel.getAttribute('data-dock')).toBe('float');
    expect(ind.state.panel.style.left).toBe('300px');
    expect(dockAttr(win)).toBeNull();
    expect(ind.state.bug.style.visibility).toBe('');
    expect(savedLayout(win).mode).toBe('float');
  });

  it('a drag shorter than the detach threshold leaves the drawer docked', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    await drag(win, header(root), [100, 20], [104, 23]);
    expect(ind.panelLayout().mode).toBe('left');
    expect(dockAttr(win)).toBe('left');
    // Nothing new was saved: the stored layout is still the seeded drawer.
    expect(savedLayout(win)).toEqual({ mode: 'left', dockWidth: 420, float: null });
  });

  it('dropping a float window on the right edge docks it right; mid-screen does not', async () => {
    rt = await loadIndicator({ role: 'chrome', ...seedLayout({ mode: 'float', dockWidth: 400, float: { x: 200, y: 100, w: 400, h: 400 } }) });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    await drag(win, header(root), [300, 110], [990, 110]);
    expect(ind.panelLayout().mode).toBe('float');

    await drag(win, header(root), [300, 110], [1020, 110]);
    expect(ind.panelLayout().mode).toBe('right');
    expect(dockAttr(win)).toBe('right');
    expect(ind.state.panel.style.right).toBe('0px');
    expect(savedLayout(win).mode).toBe('right');
  });

  it('a drag starting on a header button does not move the panel', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    const closeBtn = header(root).querySelector('button[aria-label="Close panel"]');
    await drag(win, closeBtn, [400, 20], [600, 300]);
    expect(ind.panelLayout().mode).toBe('left');
  });

  it('the resize handle widens a docked drawer within its bounds and persists it', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    await drag(win, handle(root), [420, 300], [520, 300]);
    expect(ind.panelLayout().dockWidth).toBe(520);
    expect(win.document.documentElement.style.getPropertyValue('--agnt-dock-width')).toBe('520px');
    expect(savedLayout(win).dockWidth).toBe(520);

    // 1024 viewport keeps 320px of app: the drawer stops at 704.
    await drag(win, handle(root), [520, 300], [1000, 300]);
    expect(ind.panelLayout().dockWidth).toBe(704);
    // and never narrower than its 320px minimum.
    await drag(win, handle(root), [704, 300], [10, 300]);
    expect(ind.panelLayout().dockWidth).toBe(320);
  });

  it('the resize handle grows a float window in both directions, clamped to the viewport', async () => {
    rt = await loadIndicator({ role: 'chrome', ...seedLayout({ mode: 'float', dockWidth: 420, float: { x: 100, y: 100, w: 400, h: 300 } }) });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    await drag(win, handle(root), [500, 400], [600, 450]);
    expect(ind.panelLayout().float).toEqual({ x: 100, y: 100, w: 500, h: 350 });
    await drag(win, handle(root), [600, 450], [5000, 5000]);
    const f = ind.panelLayout().float;
    expect(f.w).toBe(1024 - 16);
    expect(f.h).toBe(768 - 16);
    expect([f.x, f.y]).toEqual([8, 8]);
  });

  it('the header buttons switch mode and mark the current one pressed', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { win, ind, root } = rt;
    ind.togglePanel(true);
    const btn = (label) => header(root).querySelector(`button[aria-label="${label}"]`);
    // The position buttons live in the header's Panel position menu.
    const menuBtn = btn('Panel position');
    const menu = header(root).querySelector('.__devtool-layout-menu');
    expect(menu.hidden).toBe(true);
    menuBtn.click();
    expect(menu.hidden).toBe(false);
    expect(btn('Popover (anchored to the button)').getAttribute('aria-pressed')).toBe('true');
    btn('Dock left').click();
    expect(menu.hidden, 'picking a position closes the menu').toBe(true);
    expect(ind.panelLayout().mode).toBe('left');
    expect(btn('Dock left').getAttribute('aria-pressed')).toBe('true');

    btn('Float (detach)').click();
    expect(ind.panelLayout().mode).toBe('float');
    expect(btn('Float (detach)').getAttribute('aria-pressed')).toBe('true');
    expect(btn('Dock left').getAttribute('aria-pressed')).toBe('false');
    expect(dockAttr(win)).toBeNull();

    btn('Dock right').click();
    expect(dockAttr(win)).toBe('right');
    // A right drawer does not cover the bug's bottom-left corner.
    expect(ind.state.bug.style.visibility).toBe('');
  });

  it('a viewport too narrow to leave 320px of app overlays the drawer', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind } = rt;
    ind.togglePanel(true);
    expect(dockAttr(win)).toBe('left');
    Object.defineProperty(win, 'innerWidth', { configurable: true, value: 500 });
    win.dispatchEvent(new win.Event('resize'));
    await frames();
    expect(ind.panelLayout().dockWidth).toBe(320);
    expect(dockAttr(win)).toBeNull();
  });

  it('hide() and destroy() release the content-frame inset', async () => {
    rt = await loadIndicator({ role: 'chrome', ...LEFT });
    const { win, ind } = rt;
    ind.togglePanel(true);
    ind.hide();
    expect(dockAttr(win)).toBeNull();
    ind.show();
    expect(dockAttr(win)).toBe('left');
    ind.destroy();
    expect(dockAttr(win)).toBeNull();
  });

  it('ignores malformed saved layout fields', async () => {
    rt = await loadIndicator({ role: 'chrome', ...seedLayout({ mode: 'sideways', dockWidth: 'wide', float: { x: 1 } }) });
    expect(rt.ind.panelLayout()).toEqual({ mode: 'pop', dockWidth: 420, float: null });
  });
});

// The popover never covers the element the message is about: with an
// attached element under the anchored geometry it moves to the nearest side
// that clears the element and the bug; an element it does not cover leaves
// it anchored.
describe('keeps the reported element visible', { timeout: 30_000 }, () => {
  async function withTarget(rect) {
    rt = await loadIndicator();
    const { win, ind } = rt;
    const el = win.document.createElement('section');
    el.id = 'reported';
    win.document.body.appendChild(el);
    el.getBoundingClientRect = () => ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top });
    ind.addAttachment('element', { selector: '#reported', tag: 'section', text: 'Totals' });
    ind.togglePanel(true);
    return ind.state.panel;
  }

  it('moves beside a covered element, clear of it and of the bug', async () => {
    const panel = await withTarget({ left: 100, top: 300, right: 300, bottom: 400 });
    expect(panel.getAttribute('data-agnt-side')).toBe('right');
    const left = parseInt(panel.style.left, 10);
    expect(left).toBeGreaterThanOrEqual(300);
    expect(panel.style.bottom).toBe('auto');
    expect(rt.ind.footprint()).toBeNull(); // jsdom draws no boxes: nothing to avoid
  });

  it('stays anchored when it does not cover the element', async () => {
    const panel = await withTarget({ left: 700, top: 300, right: 900, bottom: 400 });
    expect(panel.getAttribute('data-agnt-side')).toBeNull();
    expect(panel.style.left).toBe('20px');
  });
});
