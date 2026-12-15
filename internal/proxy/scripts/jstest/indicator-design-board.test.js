// @vitest-environment node
// The Tools menu's "Design board" entry: the board opens on the user's click
// and at no other time, and a click never replaces a board already open.

import { afterEach, describe, expect, it } from 'vitest';
import { loadIndicator } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

describe('Design board in the Tools menu', { timeout: 30_000 }, () => {
  it('opens only when clicked, and keeps an open board', async () => {
    rt = await loadIndicator();
    const { win, ind } = rt;
    let opened = 0;
    let isOpen = false;
    win.__devtool_board = { open: () => { opened++; isOpen = true; }, isOpen: () => isOpen };
    ind.togglePanel(true);
    expect(opened).toBe(0);

    const btn = [...ind.state.panel.querySelectorAll('.__devtool-tool-btn')]
      .find((b) => b.textContent.trim() === 'Design board');
    expect(btn).toBeTruthy();
    btn.click();
    expect(opened).toBe(1);
    expect(ind.state.isExpanded).toBe(false);

    ind.togglePanel(true);
    btn.click();
    expect(opened).toBe(1);
  });

  it('Design on this page asks the board to start there, and nothing else does', async () => {
    rt = await loadIndicator();
    const { win, ind } = rt;
    let started = 0, opened = 0;
    win.__devtool_board = { open: () => { opened++; }, isOpen: () => false, startOnPage: () => { started++; } };
    ind.togglePanel(true);
    expect(started).toBe(0);
    [...ind.state.panel.querySelectorAll('.__devtool-tool-btn')]
      .find((b) => b.textContent.trim() === 'Design on this page').click();
    expect([started, opened]).toEqual([1, 0]);
    expect(ind.state.isExpanded).toBe(false);
  });

  it('a page without the board module gets the panel back', async () => {
    rt = await loadIndicator();
    const { win, ind } = rt;
    win.__devtool_board = undefined;
    ind.togglePanel(true);
    [...ind.state.panel.querySelectorAll('.__devtool-tool-btn')]
      .find((b) => b.textContent.trim() === 'Design board').click();
    expect(ind.state.isExpanded).toBe(true);
  });
});
