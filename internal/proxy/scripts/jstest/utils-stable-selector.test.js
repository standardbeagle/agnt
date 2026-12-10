// generateSelector names an element by what survives a reload: a test id,
// then role plus accessible name where CSS can say it, then a stable id, and
// only last an nth-of-type path. Generated ids (React useId, radix-*,
// headlessui-*) differ on the next load, so a selector built on one names
// nothing at replay; they are skipped.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadUtils() {
  delete window.__devtool_utils;
  new Function(readFileSync(join(SCRIPTS_DIR, 'utils.js'), 'utf8')).call(window);
  return window.__devtool_utils;
}

describe('generateSelector prefers stable names', () => {
  let utils;
  beforeEach(() => {
    document.body.innerHTML = '';
    utils = loadUtils();
  });

  function sel(html, pick) {
    document.body.innerHTML = html;
    const el = document.querySelector(pick);
    const s = utils.generateSelector(el);
    expect(document.querySelectorAll(s)).toHaveLength(1);
    expect(document.querySelector(s)).toBe(el);
    return s;
  }

  it('uses data-testid, data-test and data-cy before anything else', () => {
    expect(sel('<div><button id="save" data-testid="save-btn">Save</button></div>', 'button')).toBe('[data-testid="save-btn"]');
    expect(sel('<div><button data-test="go">Go</button></div>', 'button')).toBe('[data-test="go"]');
    expect(sel('<div><button data-cy="submit">Go</button></div>', 'button')).toBe('[data-cy="submit"]');
  });

  it('qualifies a test id shared by different tags', () => {
    expect(sel('<span data-testid="row"></span><li data-testid="row"></li>', 'li')).toBe('li[data-testid="row"]');
  });

  it('uses role plus accessible name when CSS can express it', () => {
    expect(sel('<div><button aria-label="Close dialog">x</button><button>y</button></div>', 'button'))
      .toBe('button[aria-label="Close dialog"]');
    expect(sel('<div role="tab" aria-label="Billing"></div><div role="tab" aria-label="Plan"></div>', '[aria-label="Plan"]'))
      .toBe('div[role="tab"][aria-label="Plan"]');
    expect(sel('<form><input name="email"><input name="password" type="password"></form>', '[name="password"]'))
      .toBe('input[name="password"]');
  });

  it('uses a stable id', () => {
    expect(sel('<input id="title">', 'input')).toBe('#title');
  });

  it('skips React useId, radix and headlessui ids and falls back to a path', () => {
    const generated = [':r1:', ':R2a6:', '«r3»', '_r_4_', 'radix-:r5:', 'radix-7', 'headlessui-menu-button-12', 'headlessui-dialog-:r9:', 'react-aria-1234', 'mui-42', 'ember123', 'field-cmxhexhxv001'];
    for (const id of generated) {
      expect(utils.isGeneratedId(id), id).toBe(true);
      document.body.innerHTML = '<main><div><button>a</button><button>b</button></div></main>';
      const b = document.querySelectorAll('button')[1];
      b.id = id;
      const s = utils.generateSelector(b);
      expect(s, id).not.toContain(id);
      expect(document.querySelector(s), id).toBe(b);
      expect(s, id).toMatch(/nth-of-type\(2\)$/);
    }
    for (const id of ['title', 'description', 'login-form', 'nav2', 'step-3']) {
      expect(utils.isGeneratedId(id), id).toBe(false);
    }
  });

  it('anchors a fallback path at the nearest ancestor with a stable id or test id', () => {
    const html = '<div><div id="create-world"><form><button>Cancel</button><button>Create</button></form></div></div>';
    expect(sel(html, 'button:nth-of-type(2)')).toBe('#create-world > form > button:nth-of-type(2)');
    const html2 = '<section data-testid="login"><form><button>Sign in</button></form></section>';
    expect(sel(html2, 'button')).toBe('[data-testid="login"] > form > button');
    // A generated ancestor id is no anchor: the path runs to the root.
    const html3 = '<div id=":r7:"><button>a</button><button>b</button></div>';
    expect(sel(html3, 'button:nth-of-type(2)')).toBe('html > body > div > button:nth-of-type(2)');
  });

  it('never returns a selector that matches several elements', () => {
    // Duplicate ids and labels are not unique names.
    const s = sel('<button id="dup" aria-label="Edit">a</button><button id="dup" aria-label="Edit">b</button>', 'button:nth-of-type(2)');
    expect(s).toBe('html > body > button:nth-of-type(2)');
  });
});
