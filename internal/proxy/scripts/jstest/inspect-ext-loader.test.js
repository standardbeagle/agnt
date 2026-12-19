// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { bootLayout, shipped } from './load-bundle.js';

let rt;
afterEach(() => { rt.close(); vi.useRealTimers(); });
const script = () => rt.win.document.querySelector('script[data-devtool-style-editor-ext="colour"]');

it('shares in-flight requests and caches the registered extension', async () => {
  rt = bootLayout(undefined, false);
  expect(script()).toBeNull();
  const first = rt.se._loadExtension('colour');
  expect(rt.se._loadExtension('colour')).toBe(first);
  expect(script().src).toContain('colour.test.js');
  rt.win.eval(shipped('style-editor-ext-colour.js'));
  script().onload();
  expect(await rt.se._loadExtension('colour')).toBe(await first);
  expect(rt.win.document.querySelectorAll('script[data-devtool-style-editor-ext]')).toHaveLength(1);
});

it.each(['onerror', 'onload', 'timeout'])('reports failure on %s without registration and retries', async event => {
  rt = bootLayout(undefined, false);
  vi.useFakeTimers();
  rt.win.console.error = vi.fn();
  rt.win.__devtool_toast = { error: vi.fn() };
  const first = rt.se._loadExtension('colour');
  const old = script();
  if (event === 'timeout') {
    vi.advanceTimersByTime(14999);
    expect(script()).toBe(old);
    vi.advanceTimersByTime(1);
    expect(script()).toBeNull();
  } else old[event]();
  await expect(first).rejects.toThrow();
  expect(rt.win.console.error).toHaveBeenCalled();
  expect(rt.win.__devtool_toast.error).toHaveBeenCalledWith('Colour could not load. Try again; reload the page if it keeps failing.');
  const retry = rt.se._loadExtension('colour');
  expect(script()).not.toBe(old);
  rt.win.eval(shipped('style-editor-ext-colour.js'));
  expect((await retry).open).toBeTypeOf('function');
});
