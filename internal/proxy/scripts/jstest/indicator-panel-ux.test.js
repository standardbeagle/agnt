// @vitest-environment node
// The test owns its JSDOM window (load-bundle.js), so the default jsdom
// environment would only build a second, unused DOM per file.
// The panel's presentation contract: a one-row header (three primary tabs +
// More), a composer-first Message tab whose bar holds the capture actions and
// Send (everything else under Tools, still clickable by label), attachment
// chips that say what is attached, colours that follow ui-tokens' scheme at
// runtime, a receipt beside the bug while the panel is closed, and a bug that
// slides off page content.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator, wait } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const header = (root) => root.querySelector('.__devtool-panel-header');
// A tab's own label, without its live badge.
const labels = (els) => [...els].map((b) => (b.firstChild ? b.firstChild.textContent : b.textContent).trim());
const texts = (els) => [...els].map((b) => b.textContent.trim());

describe('panel presentation', { timeout: 30_000 }, () => {
  it('has one header row: title, Message / Errors / Network, and More naming the overflow view', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { ind, root } = rt;
    ind.togglePanel(true);
    const h = header(root);
    const strip = h.querySelector('[role="tablist"]');
    expect(strip, 'the tab strip is inside the header').toBeTruthy();
    expect(root.querySelectorAll('.__devtool-tab-bar')).toHaveLength(1);
    const primary = [...strip.children].filter((el) => el.getAttribute('role') === 'tab');
    expect(labels(primary.filter((el) => !el.hidden))).toEqual(['Message', 'Errors', 'Network']);
    expect(labels(primary.filter((el) => el.hidden)), 'there while the outbox or mocks are on').toEqual(['Outbox', 'Mocks']);
    const more = root.getElementById('__devtool-tab-more');
    const menu = h.querySelector('.__devtool-tab-more-menu');
    expect(menu.hidden).toBe(true);
    expect(labels(menu.querySelectorAll('[role="tab"]'))).toEqual(['Overview', 'Perf', 'Interact', 'History', 'Chaos', 'Structure']);

    more.click();
    expect(menu.hidden).toBe(false);
    root.getElementById('__devtool-tab-history').click();
    expect(menu.hidden).toBe(true);
    expect(more.textContent).toContain('History');
    expect(more.getAttribute('aria-selected')).toBe('true');
    root.getElementById('__devtool-tab-compose').click();
    expect(more.textContent).toContain('More');
    expect(more.getAttribute('aria-selected')).toBe('false');
  });

  it('moves the tabs that do not fit behind More, last one first, and back when there is room', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { ind, root, window } = rt;
    ind.togglePanel(true);
    const strip = header(root).querySelector('[role="tablist"]');
    const menu = root.querySelector('.__devtool-tab-more-menu');
    const more = root.getElementById('__devtool-tab-more');
    const shown = () => labels([...strip.children].filter((el) => el.getAttribute('role') === 'tab' && !el.hidden));
    // jsdom has no layout: every tab and More are 60 wide, the strip as given.
    let room = 360;
    Object.defineProperty(strip, 'clientWidth', { get: () => room });
    Object.defineProperty(strip, 'scrollWidth', { get: () => 60 * (shown().length + 1) });
    window.__devtool_outbox.state = () => ({ active: true, unread: 1 });
    window.__devtool_mocks.state = () => ({ active: true, unsupported: 0 });
    const sync = () => ['outbox', 'mocks'].forEach((n) => window.document.dispatchEvent(new window.CustomEvent('devtool:' + n)));
    sync();
    expect(shown()).toEqual(['Message', 'Errors', 'Network', 'Outbox', 'Mocks']);

    room = 250;
    sync();
    expect(shown()).toEqual(['Message', 'Errors', 'Network']);
    expect(labels(menu.querySelectorAll('[role="tab"]')).slice(0, 3)).toEqual(['Outbox', 'Mocks', 'Overview']);
    more.click();
    root.getElementById('__devtool-tab-mocks').click();
    expect(labels([more])).toEqual(['Mocks']);
    expect(more.getAttribute('aria-selected')).toBe('true');

    room = 360;
    sync();
    expect(shown()).toEqual(['Message', 'Errors', 'Network', 'Outbox', 'Mocks']);
    expect(labels([more])).toEqual(['More']);
  });

  it('puts the capture actions and Send in the composer, the other tools behind Tools — all still named buttons', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { ind, root } = rt;
    ind.togglePanel(true);
    const bar = root.querySelector('#__devtool-card .__devtool-compose-bar');
    expect(bar, 'the action bar sits inside the message card').toBeTruthy();
    const send = [...bar.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Send');
    expect(send.title).toBe('Send message (Ctrl+Enter)');

    const visible = [...bar.querySelectorAll('.__devtool-tool-btn')].filter((b) => !b.closest('.__devtool-hmenu-pop'));
    expect(texts(visible)).toEqual(['Element', 'Screenshot', 'Sketch']);
    const all = texts(root.querySelectorAll('.__devtool-tool-btn'));
    for (const name of ['Element', 'Screenshot', 'Sketch', 'Design', 'Inspect', 'Responsive', 'Refresh']) {
      expect(all.filter((l) => l === name), name).toHaveLength(1);
    }
    expect(root.querySelector('#__devtool-audit-btn').closest('.__devtool-tools-menu')).toBeTruthy();
    // The old full-width tool grid is gone.
    expect(root.querySelector('#__devtool-tab-content').textContent).not.toMatch(/Capture & tools/i);

    const toolsMenu = bar.querySelector('.__devtool-tools-menu');
    expect(toolsMenu.hidden).toBe(true);
    bar.querySelector('.__devtool-tools-btn').click();
    expect(toolsMenu.hidden).toBe(false);
    // A click elsewhere in the panel closes it.
    root.querySelector('#__devtool-message').click();
    expect(toolsMenu.hidden).toBe(true);
  });

  it('puts Inspect in the composer bar with its shortcut, and hints at it once on the first open', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { ind, root, win } = rt;
    const toast = () => (root.querySelector('#__devtool-micro-toast') || {}).textContent || '';
    ind.togglePanel(true);
    const bar = root.querySelector('#__devtool-card .__devtool-compose-bar');
    const pill = bar.querySelector('.__devtool-inspect-btn');
    expect(pill, 'Inspect is one click away, not only under Tools').toBeTruthy();
    expect(pill.closest('.__devtool-hmenu-pop')).toBeNull();
    expect(pill.textContent.trim()).toBe('Inspect');
    expect(pill.getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+I');
    expect(pill.title).toMatch(/Alt\+Shift\+I|⌥⇧I/);
    await wait(700);
    expect(toast()).toContain('Inspect');
    // Only the first time in this browser.
    ind.togglePanel(false);
    root.querySelector('#__devtool-micro-toast').textContent = '';
    ind.togglePanel(true);
    await wait(700);
    expect(toast()).not.toContain('Inspect');
    expect(win.localStorage.getItem('agnt.inspectHintShown')).toBe('1');
  });

  it('shows each attachment as a chip that names it, with the sketch thumbnail', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { ind, root } = rt;
    ind.togglePanel(true);
    ind.addAttachment('element', { selector: 'main > div.card:nth-child(1)', tag: 'div', classes: ['card', 'kpi'], text: 'Revenue\n      $48,250\n  ▲ 12.4%' });
    ind.addAttachment('sketch', {
      label: 'Sketch · 3 shapes', elementCount: 3, thumbnail: 'data:image/png;base64,iVBORw0KGgo=',
      elements: [{ type: 'rectangle' }, { type: 'arrow' }, { type: 'text', text: 'make this the hero' }],
    });
    await wait(50); // VanJS applies state changes on its next tick
    const chips = [...root.querySelectorAll('#__devtool-attachments .__devtool-chip')];
    expect(chips).toHaveLength(2);
    expect(chips[0].querySelector('.__devtool-chip-label').textContent).toBe('div.card "Revenue"');
    expect(chips[0].textContent).toContain('Element');
    expect(chips[0].textContent).toContain('<div>');
    expect(chips[1].textContent).toContain('Sketch · 3 shapes');
    expect(chips[1].querySelector('.__devtool-chip-label').textContent).toBe('“make this the hero”');
    expect(chips[1].querySelector('img').getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(chips.every((c) => !/\b\d+ elements\b/.test(c.textContent))).toBe(true);
  });

  it('re-themes in place when ui-tokens reports a scheme change', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { win, ind, root } = rt;
    // Style strings reference variables, so they need no rebuild: the panel
    // is the kit's floating material (glass + host contrast shield).
    expect(ind.state.panel.style.cssText).toContain('var(--agnt-glass');
    expect(ind.state.panel.style.cssText).toContain('var(--agnt-shield');
    const vars = () => root.getElementById('__devtool-theme-vars').textContent;
    expect(vars()).toContain('--agnt-ind-surface: #ffffff;');

    const dark = { ...win.__devtoolTokens.colorDark, surface: '#101114' };
    win.__devtoolTokens.theme = () => dark;
    win.__devtoolTokens.isDark = () => true;
    win.document.dispatchEvent(new win.CustomEvent('devtool:theme-change', { detail: { dark: true } }));
    expect(vars()).toContain('--agnt-ind-surface: #101114;');
    expect(vars()).toContain('--agnt-ind-text-muted: ' + dark.textMuted + ';');
    expect(ind.state.container.getAttribute('data-scheme')).toBe('dark');
  });

  it('shows the newest receipt beside the bug while the panel is closed', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { win, ind, root } = rt;
    const sock = rt.sockets[0];
    sock.open();
    ind.togglePanel(true);
    const ta = root.querySelector('#__devtool-message');
    ta.value = 'the export menu is cut off';
    ta.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    ind.togglePanel(false);
    const id = sock.sent.find((m) => m.type === 'panel_message').data.payload.client_id;
    const pill = root.getElementById('__devtool-receipt-pill');
    expect(pill.style.opacity).toBe('0');

    sock.onmessage({ data: JSON.stringify({ type: 'panel_ack', client_id: id, status: 'delivered' }) });
    expect(pill.style.opacity).toBe('1');
    // The kit's compact stepper, in one capsule that grows out of the bug:
    // it starts under the bug's centre (default 20,20 bottom-left, 40px bug)
    // at the bug's height, and its text clears the bug.
    expect(pill.querySelector('.agnt-stepper[data-compact]')).toBeTruthy();
    expect(pill.textContent).toBe('Your AI has it · in your AI session');
    expect(pill.style.left).toBe((20 + 20) + 'px');
    expect(pill.style.bottom).toBe('20px');
    expect(pill.style.padding).toBe('0px 14px 0px 30px');

    sock.onmessage({ data: JSON.stringify({ type: 'execute', id: 'e1', code: '__devtool.diagnoseLayoutIssues()' }) });
    expect(pill.textContent).toBe('AI working · diagnosing the layout');
    expect(pill.getAttribute('data-state')).toBe('live');
    expect(pill.textContent).not.toContain('(');

    // Clicking the capsule opens the conversation.
    pill.click();
    expect(ind.state.isExpanded).toBe(true);
    ind.togglePanel(false);
    ind.togglePanel(true);

    ind.togglePanel(true);
    expect(pill.style.opacity, 'the open thread shows it instead').toBe('0');
  });
});

describe('activity capsule keeps off the page', { timeout: 30_000 }, () => {
  // A row of page controls where the capsule would grow out of the bug
  // (default bug 20,20 bottom-left, 40px; 768px viewport: the side capsule
  // spans y 708..748). x < 70 is left clear so the bug itself stays home.
  const receipt = async (hit) => {
    rt = await loadIndicator({
      role: 'chrome',
      before: (win) => {
        win.document.addEventListener('DOMContentLoaded', () => {
          const btn = win.document.createElement('button');
          btn.textContent = 'Shop';
          win.document.body.appendChild(btn);
          win.document.elementFromPoint = (x, y) => (hit(x, y) ? btn : win.document.body);
        });
      },
    });
    const { win, ind, root } = rt;
    await wait(1200);
    expect(ind.state.position, 'premise: the bug stays home').toEqual({ x: 20, y: 20 });
    const sock = rt.sockets[0];
    sock.open();
    ind.togglePanel(true);
    const ta = root.querySelector('#__devtool-message');
    ta.value = 'the menu is cut off';
    ta.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    ind.togglePanel(false);
    const id = sock.sent.find((m) => m.type === 'panel_message').data.payload.client_id;
    sock.onmessage({ data: JSON.stringify({ type: 'panel_ack', client_id: id, status: 'delivered' }) });
    return { ind, pill: root.getElementById('__devtool-receipt-pill') };
  };

  it('stacks above the bug when its usual spot would cover page controls', async () => {
    const { pill } = await receipt((x, y) => x >= 70 && y > 700);
    expect(pill.style.opacity).toBe('1');
    expect(pill.getAttribute('data-spot')).toBe('stack-2');
    expect(pill.style.bottom).toBe((20 + 40 + 8) + 'px');
    expect(pill.style.left).toBe('20px');
  });

  it('keeps its usual spot when nothing is under it', async () => {
    const { pill } = await receipt(() => false);
    expect(pill.getAttribute('data-spot')).toBe('side');
    expect(pill.style.left).toBe('40px');
    expect(pill.style.bottom).toBe('20px');
  });

  it('stays folded, with the step on the bug, when every spot covers the page', async () => {
    const { ind, pill } = await receipt((x) => x >= 70);
    expect(pill.style.opacity).toBe('0');
    expect(pill.style.pointerEvents).toBe('none');
    expect(pill.getAttribute('data-spot')).toBe('folded');
    expect(ind.state.bug.getAttribute('title')).toContain('Your AI has it');
  });

  it('goes with the bug when the window changes size', async () => {
    let covered = (x, y) => x >= 70 && y > 700;
    const { ind, pill } = await receipt((x, y) => covered(x, y));
    expect(pill.getAttribute('data-spot'), 'premise: stacked above the bug').toBe('stack-2');

    covered = () => false;
    rt.win.dispatchEvent(new rt.win.Event('resize'));
    await wait(350);
    expect(pill.getAttribute('data-spot')).toBe('side');
    expect(pill.style.bottom).toBe('20px');

    covered = (x) => x >= 70;
    rt.win.dispatchEvent(new rt.win.Event('resize'));
    await wait(350);
    expect(pill.style.opacity, 'the page now fills every spot').toBe('0');
    expect(ind.state.bug.getAttribute('title')).toContain('Your AI has it');
  });

  it('goes with the bug when the host page moves its home', async () => {
    const { ind, pill } = await receipt(() => false);
    const before = pill.style.left;
    expect(ind.setHome(300, 200)).toBe(true);
    expect(pill.style.left, 'premise: the bug moved').not.toBe(before);
    expect(pill.style.left).toBe('320px');
    expect(pill.style.bottom).toBe('200px');
  });

  it('makes way for the sketch compare bar that opens in its row', async () => {
    const { pill } = await receipt(() => false);
    expect(pill.getAttribute('data-spot'), 'premise: beside the bug').toBe('side');
    const { win, root } = rt;
    const bar = win.document.createElement('div');
    bar.id = '__devtool-sketch-compare';
    // The 768px viewport's bottom row, where the side capsule spans 708..748.
    bar.getBoundingClientRect = () => ({ left: 100, right: 900, top: 712, bottom: 752, width: 800, height: 40 });
    root.appendChild(bar);
    win.document.dispatchEvent(new win.CustomEvent('devtool:sketch-compare', { detail: { shown: true } }));
    expect(pill.getAttribute('data-spot')).toBe('stack-2');
    expect(pill.style.opacity).toBe('1');
  });

  it('moves the bug off a compare bar that reaches it, and home when the bar goes', async () => {
    const { ind } = await receipt(() => false);
    const { win, root } = rt;
    const bar = win.document.createElement('div');
    bar.id = '__devtool-sketch-compare';
    bar.getBoundingClientRect = () => ({ left: 16, right: 900, top: 712, bottom: 752, width: 884, height: 40 });
    const announce = () => win.document.dispatchEvent(new win.CustomEvent('devtool:sketch-compare', { detail: {} }));
    root.appendChild(bar);
    announce();
    await wait(300);
    expect(ind.state.position.x).toBe(20);
    expect(ind.state.position.y, 'the bug sits above the bar').toBeGreaterThanOrEqual(768 - 712);
    bar.remove();
    announce();
    await wait(300);
    expect(ind.state.position).toEqual({ x: 20, y: 20 });
  });

  it('keeps the bug and the capsule off the failure injection bar', async () => {
    const { ind, pill } = await receipt(() => false);
    const { win, root } = rt;
    const bar = win.document.createElement('div');
    bar.id = '__devtool-chaos-hud';
    let left = 100;
    bar.getBoundingClientRect = () => ({ left, right: 900, top: 712, bottom: 752, width: 900 - left, height: 40 });
    const announce = () => win.document.dispatchEvent(new win.CustomEvent('devtool:chaos-hud'));
    root.appendChild(bar);
    announce();
    expect(pill.getAttribute('data-spot'), 'the capsule clears the bar').toBe('stack-2');
    left = 16;
    announce();
    await wait(300);
    expect(ind.state.position.x).toBe(20);
    expect(ind.state.position.y, 'the bug sits above the bar').toBeGreaterThanOrEqual(768 - 712);
    bar.remove();
    announce();
    await wait(300);
    expect(ind.state.position).toEqual({ x: 20, y: 20 });
  });

  it('still makes way after the content frame loads another page', async () => {
    const { pill } = await receipt(() => false);
    const { win } = rt;
    // jsdom gives a navigated frame a new window; a browser keeps the object
    // and swaps the page behind it. Two frames behind one proxy stand in.
    const pages = [0, 1].map(() => win.document.body.appendChild(win.document.createElement('iframe')));
    // jsdom has no hit testing, without which the capsule takes its first spot.
    pages.forEach((f) => { f.contentDocument.elementFromPoint = () => f.contentDocument.body; });
    const frame = pages[0];
    let page = frame.contentWindow;
    const contentWin = new Proxy({}, {
      get: (_, key) => {
        if (key === 'frameElement') return frame;
        const v = page[key];
        return typeof v === 'function' && /^(add|remove)EventListener$/.test(key) ? v.bind(page) : v;
      },
    });
    const ctx = win.__devtool_context;
    ctx.isChrome = () => true;
    ctx.activeContent = () => ({ win: contentWin, frameId: 'f1' });
    await wait(2100); // the backstop notices the new active frame

    page = pages[1].contentWindow;
    frame.dispatchEvent(new win.Event('load'));
    expect(pill.getAttribute('data-spot'), 'premise: beside the bug').toBe('side');

    const bar = page.document.createElement('div');
    bar.id = '__devtool-sketch-compare';
    bar.getBoundingClientRect = () => ({ left: 100, right: 900, top: 712, bottom: 752, width: 800, height: 40 });
    page.document.body.appendChild(bar);
    page.document.dispatchEvent(new page.CustomEvent('devtool:sketch-compare', { detail: { shown: true } }));
    expect(pill.getAttribute('data-spot')).toBe('stack-2');
  });
});

describe('edge-aware bug', { timeout: 30_000 }, () => {
  it('looks under itself in a content frame that is shifted and scaled', async () => {
    rt = await loadIndicator({ role: 'chrome' });
    const { win, ind } = rt;
    const frame = win.document.body.appendChild(win.document.createElement('iframe'));
    const page = frame.contentWindow;
    const doc = frame.contentDocument;
    // Drawn at half size, 400px from the left: the page's 1536px are 768 here.
    page.innerWidth = 1200;
    page.innerHeight = 1536;
    frame.getBoundingClientRect = () => ({ left: 400, top: 0, right: 1000, bottom: 768, width: 600, height: 768 });
    const btn = doc.body.appendChild(doc.createElement('button'));
    const asked = [];
    // Controls across the page's last 136px, which is 68px on screen.
    doc.elementFromPoint = (x, y) => { asked.push([x, y]); return y > 1400 ? btn : doc.body; };
    const ctx = win.__devtool_context;
    ctx.isChrome = () => true;
    ctx.activeContent = () => ({ win: page, frameId: 'f1' });
    ind.setHome(420, 20);
    win.dispatchEvent(new win.Event('resize'));
    await wait(400);
    // The bug's centre, 440,728 on screen, is 80,1456 in the page.
    expect(asked).toContainEqual([80, 1456]);
    // 20 + 16k until its foot, 768 - y, is at 700 or less.
    expect(ind.state.position).toEqual({ x: 420, y: 68 });
  });

  it('slides up its edge off page content, never saving the nudge as its position', async () => {
    rt = await loadIndicator({
      before: (win) => {
        // A footer of controls along the bottom 168px of the 768px viewport.
        win.document.addEventListener('DOMContentLoaded', () => {
          const btn = win.document.createElement('button');
          btn.textContent = 'Export';
          win.document.body.appendChild(btn);
          win.document.elementFromPoint = (x, y) => (y > 600 ? btn : win.document.body);
        });
      },
    });
    const { win, ind } = rt;
    expect(ind.state.position).toEqual({ x: 20, y: 20 });
    await wait(1200);
    // Bottom 20 + 16k until its rim is clear of the footer at y=600, not only
    // its middle: 768 - y <= 600 → y >= 168 → 180.
    expect(ind.state.position).toEqual({ x: 20, y: 180 });
    expect(ind.state.bug.style.bottom).toBe('180px');
    expect(ind.state.bug.getAttribute('data-placed')).toBe('moved');
    ind.hide();
    expect(JSON.parse(win.localStorage.getItem('__devtool_prefs')).position).toEqual({ x: 20, y: 20 });
  });

  it('stays home when nothing is under it', async () => {
    rt = await loadIndicator({
      before: (win) => {
        win.document.addEventListener('DOMContentLoaded', () => {
          win.document.elementFromPoint = () => win.document.body;
        });
      },
    });
    await wait(1200);
    expect(rt.ind.state.position).toEqual({ x: 20, y: 20 });
  });

  it('never slides left of the minX the host page gave setHome', async () => {
    rt = await loadIndicator({
      before: (win) => {
        // Content everywhere from x=400 on; nothing left of it, as under a lane.
        win.document.addEventListener('DOMContentLoaded', () => {
          const btn = win.document.createElement('button');
          win.document.body.appendChild(btn);
          win.document.elementFromPoint = (x) => (x >= 400 ? btn : null);
        });
      },
    });
    const { win, ind } = rt;
    await wait(1200);
    ind.setHome(416, 20);
    win.dispatchEvent(new win.Event('resize'));
    await wait(700);
    expect(ind.state.position.x, 'premise: without minX it goes left').toBeLessThan(400);
    ind.setHome(416, 20, 408);
    win.dispatchEvent(new win.Event('resize'));
    await wait(700);
    expect(ind.state.position).toEqual({ x: 416, y: 20 });
  });

  // The demo engine's lane covers the left of the viewport: setHome moves the
  // spot placement returns to, so the next pass does not pull the bug back.
  it('setHome moves the bug and its home, and leaves the saved position alone', async () => {
    rt = await loadIndicator({
      before: (win) => {
        win.document.addEventListener('DOMContentLoaded', () => {
          win.document.elementFromPoint = () => win.document.body;
        });
      },
    });
    const { win, ind } = rt;
    await wait(1200);
    expect(ind.setHome(443, 20)).toBe(true);
    expect(ind.state.position).toEqual({ x: 443, y: 20 });
    expect(ind.state.bug.style.left).toBe('443px');
    win.dispatchEvent(new win.Event('resize'));        // schedules a placement pass
    await wait(700);
    expect(ind.state.position, 'placement keeps the new home').toEqual({ x: 443, y: 20 });
    expect(ind.state.bug.getAttribute('data-placed')).toBe('home');
    expect(ind.setHome('x', 20), 'non-numbers are refused').toBe(false);
    expect(ind.setHome(NaN, 20), 'NaN is refused').toBe(false);
    expect(ind.setHome(Infinity, 20), 'Infinity is refused').toBe(false);
    expect(ind.setHome(99999, -50)).toBe(true);
    expect(ind.state.position, 'an off-screen home is clamped into the viewport')
      .toEqual({ x: win.innerWidth - 40, y: 0 });
    expect(ind.setHome(443, 20)).toBe(true);
    ind.hide();
    expect(JSON.parse(win.localStorage.getItem('__devtool_prefs')).position).toEqual({ x: 20, y: 20 });
  });
});
