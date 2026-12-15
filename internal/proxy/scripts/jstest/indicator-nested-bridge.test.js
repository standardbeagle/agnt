// @vitest-environment node
// Regression: the full bundle (which includes indicator.js) can be served into
// a nested content frame when an in-frame navigation drops the URL marker — a
// React-router pushState followed by any location.reload(). In that frame
// init() runs bridge-only (no panel), yet indicator.js used to still overwrite
// window.__devtool_indicator with its standalone object, whose setMessage /
// togglePanel then act on a frame that has no visible chrome. board.js
// "Send to AI" from the on-page board then dropped the request into that dead
// object while the toast claimed it reached the panel.
//
// The fix: in a nested frame indicator.js keeps the forwarding bridge that
// indicator-bridge.js installed, so the call reaches the TOP-FRAME panel.

import { afterEach, describe, expect, it } from 'vitest';
import { loadBundle } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

// Load the FULL bundle as if it were served into the shell's content iframe.
// frames.js builds window.__devtool_context; both indicator-bridge.js and
// indicator.js capture that one object and call isTopLevel()/shellExport() on
// it. We trap the assignment and patch those two methods in place to model a
// nested frame whose parent chrome shell holds the real (visible) indicator —
// jsdom's window.top/parent are non-configurable, so this is the seam. `panel`
// null models a frame with no reachable parent panel.
function loadNested(panel) {
  return loadBundle({
    role: 'content',
    before: (win) => {
      for (const l of ['log', 'warn', 'error']) win.console[l] = () => {};
      win.fetch = () => new Promise(() => {});
      let ctx;
      Object.defineProperty(win, '__devtool_context', {
        configurable: true,
        get() { return ctx; },
        set(v) {
          ctx = v;
          if (v) {
            v.isTopLevel = () => false;
            v.shellExport = (name) => (name === '__devtool_indicator' ? panel : null);
          }
        },
      });
    },
  });
}

describe('indicator in a nested content frame (marker dropped, full bundle)', () => {
  it('keeps the forwarding bridge so setMessage reaches the visible top-frame panel', () => {
    const got = [];
    const panel = {
      setMessage(text) { got.push(['setMessage', text]); },
      togglePanel(show) { got.push(['togglePanel', show]); },
    };
    rt = loadNested(panel);
    expect(rt.errors['indicator-bridge']).toBeUndefined();
    expect(rt.errors.indicator).toBeUndefined();

    const ind = rt.window.__devtool_indicator;
    // The bridge was NOT replaced by indicator.js's standalone object.
    expect(ind.bridge).toBe(true);
    // And the message is delivered to the real panel in the parent shell.
    expect(ind.setMessage('build this')).toBe(true);
    ind.togglePanel(true);
    expect(got).toEqual([['setMessage', 'build this'], ['togglePanel', true]]);
  });

  it('reports non-delivery when the parent panel is unreachable', () => {
    rt = loadNested(null);
    const ind = rt.window.__devtool_indicator;
    expect(ind.bridge).toBe(true);
    expect(ind.setMessage('build this')).toBe(false);
  });
});

describe('indicator in the top frame (normal)', () => {
  it('installs the full standalone indicator, not the bridge', async () => {
    rt = loadBundle({
      before: (win) => {
        for (const l of ['log', 'warn', 'error']) win.console[l] = () => {};
        win.fetch = () => new Promise(() => {});
      },
    });
    const win = rt.window;
    if (win.document.readyState === 'loading') {
      await new Promise((r) => win.document.addEventListener('DOMContentLoaded', r));
    }
    const ind = win.__devtool_indicator;
    // The real module, not the forwarding surface.
    expect(ind.bridge).toBeUndefined();
    expect(typeof ind.init).toBe('function');
    expect(typeof ind.setHome).toBe('function');
  });
});
