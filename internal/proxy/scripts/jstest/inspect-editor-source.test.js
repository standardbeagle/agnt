// @vitest-environment node
// style-editor.js is one large IIFE: two function declarations with one
// name compile without error, and the later silently replaces the earlier
// for every caller. That happened once (the gradient and grid parsers each
// declared splitTopLevelCommas, with different rules). Refuse it.
import { describe, expect, it, vi } from 'vitest';
import { shipped } from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

describe('style-editor.js source', () => {
  it('declares every top-level function name once', () => {
    const src = shipped('style-editor.js');
    const names = [...src.matchAll(/^  function ([A-Za-z0-9_$]+)\s*\(/gm)].map((m) => m[1]);
    const seen = new Map();
    for (const n of names) seen.set(n, (seen.get(n) || 0) + 1);
    const dups = [...seen].filter(([, c]) => c > 1).map(([n]) => n);
    expect(names.length).toBeGreaterThan(100);
    expect(dups).toEqual([]);
  });
});
