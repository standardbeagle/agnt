import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';

test('breakout refuses non-HTTP navigation before opening a popup', () => {
  window.__devtool_context = { role: 'chrome', isTopLevel: () => true };
  const open = vi.spyOn(window, 'open').mockReturnValue({ focus() {} });
  window.eval(readFileSync('../authbreakout.js', 'utf8'));
  const result = window.__devtool_auth.breakout('data:text/plain,login');
  expect(result.error).toBe('expected HTTP(S) URL');
  expect(open).not.toHaveBeenCalled();
});
