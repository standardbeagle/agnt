// @vitest-environment node
// The daemon embeds this script in an isolated content-frame world.
// Layout, clipping and the screenshot bounds are exercised in Chrome.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

const read = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
const attribute = read('coverage/designlib/states.go').match(/const StateAttributePattern = `([^`]+)`/)[1];
const states = read('coverage/designlib/js/css-states.js').replace('__STATE_ATTRIBUTE__', attribute);
const source = read('daemon/designlib_render.js').replace('__STATE_ATTRIBUTE__', attribute);
const freeze = read('daemon/designlib_render.go').match(/const freezeCSS = `([^`]+)`/)[1];
let win, state;

beforeEach(() => {
  win = new JSDOM('<!doctype html><button data-tags="original">Save</button>', {
    runScripts: 'outside-only', pretendToBeVisual: true
  }).window;
  // Supply only the platform APIs jsdom lacks.
  win.CSS ??= {};
  win.CSS.escape ??= s => s;
  win.CSSStyleSheet.prototype.replaceSync ??= function(text) {
    // Parse in a separate document so a constructed sheet never queues
    // mutations on the observed page.
    const scratch = new JSDOM('<style></style>').window;
    try {
      const style = scratch.document.querySelector('style');
      style.textContent = text;
      while (this.cssRules.length) this.deleteRule(0);
      for (const rule of style.sheet.cssRules) this.insertRule(rule.cssText, this.cssRules.length);
    } finally {
      scratch.close();
    }
  };
  if (!('containerType' in win.CSSStyleDeclaration.prototype)) {
    Object.defineProperty(win.CSSStyleDeclaration.prototype, 'containerType', {value: 'normal'});
  }
  win.document.adoptedStyleSheets ??= [];
  win.document.fonts ??= {ready: Promise.resolve()};
  win.Element.prototype.scrollIntoView ??= () => {};
  win.Element.prototype.getAnimations ??= () => [];
  win.TextEncoder ??= TextEncoder;
  Object.defineProperty(win, 'crypto', {value: webcrypto});
  // Use the same sheet identity and selector helpers as the isolated world.
  win.__devtool_page = {query: selector => win.document.querySelector(selector)};
  win.eval(states);
  win.eval(source);
  state = win.renderState;
  expect(state.init('button', freeze)).toBe(true);
});

afterEach(() => win.close());

const attr = (Name, Operation, Value) => ({Kind: 'attr', Anchor: 'self', Name, Operation, Value});

it('includes a preceding checkbox property even when its attributes stay fixed', () => {
  const peer = win.document.createElement('input');
  peer.type = 'checkbox';
  state.element.before(peer);
  const initial = state.startingState().value;
  expect(initial).toBeTruthy();
  peer.checked = true;
  expect(peer.hasAttribute('checked')).toBe(false);
  expect(state.startingState().value).not.toBe(initial);
});

it('preserves existing tokens, excludes renderer writes and sees page reactions', async () => {
  expect(state.apply([attr('data-tags', '~=', 'added')]).reason).toBeUndefined();
  expect(state.element.dataset.tags).toBe('original added');
  await state.settle(0);
  expect(state.verify()).toBe('');
  expect(state.watch()).toEqual({mutated: false, unknown: false, cssChanged: false});
  state.element.dataset.tags = 'added';
  expect(state.verify()).toContain('not realised');
  expect(state.watch().mutated).toBe(true);
});

it('restores presence and absence and refuses non-state attributes', () => {
  state.apply([attr('disabled', 'present', ''), attr('data-tags', 'absent', '')]);
  expect(state.element.disabled).toBe(true);
  expect(state.element.hasAttribute('data-tags')).toBe(false);
  expect(state.verify()).toBe('');
  state.reset();
  expect(state.element.disabled).toBe(false);
  expect(state.element.dataset.tags).toBe('original');
  expect(state.watch().mutated).toBe(false);
  expect(state.apply([attr('href', '=', '/')]).reason).toBe('not forceable');
});

it('keeps the initial sheet digest while detecting a changed sheet set', async () => {
  const digest = await state.sheetDigest();
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  win.document.adoptedStyleSheets.push(new win.CSSStyleSheet());
  expect(state.watch().cssChanged).toBe(true);
  expect(await state.sheetDigest()).toBe(digest);
});
