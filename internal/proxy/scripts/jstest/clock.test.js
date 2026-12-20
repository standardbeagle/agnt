// The clock every other test waits on.
import { afterEach, expect, it, vi } from 'vitest';
import { loadModules, wait } from './load-bundle.js';

const open = [];
const page = () => { const rt = loadModules([]); open.push(rt); return rt.window; };
afterEach(() => { vi.useRealTimers(); while (open.length) open.pop().close(); });

it('runs what falls due, in order, and nothing later', async () => {
  const win = page(), ran = [];
  win.setTimeout(() => ran.push('late'), 100060);
  win.setTimeout(() => { ran.push('second'); win.setTimeout(() => ran.push('nested'), 10); }, 100000);
  win.setTimeout((a) => ran.push(a), 5, 'first');
  const before = performance.now();
  await wait(100050);
  expect(ran).toEqual(['first', 'second', 'nested']);
  expect(performance.now() - before).toBeLessThan(5000);
  await wait(10);
  expect(ran.at(-1)).toBe('late');
});

it('a stalled runner makes no timer due early', async () => {
  const stall = (ms) => { const end = performance.now() + ms; while (performance.now() < end); };
  const win = page(), ran = [];
  win.setTimeout(() => { ran.push('due'); stall(30); }, 50);
  win.setTimeout(() => ran.push('late'), 60);
  stall(30);
  const waited = wait(55);
  stall(30);
  await waited;
  expect(ran).toEqual(['due']);
  stall(30);
  await wait(4);
  expect(ran).toEqual(['due']);
  await wait(1);
  expect(ran).toEqual(['due', 'late']);
});

it('settles promises between timers', async () => {
  const win = page(), ran = [];
  win.setTimeout(async () => { await null; await null; ran.push('promise'); }, 10);
  win.setTimeout(() => ran.push('timer'), 11);
  await wait(20);
  expect(ran).toEqual(['promise', 'timer']);
});

it('repeats, clears, and stops when the page closes', async () => {
  const win = page();
  let ticks = 0;
  const id = win.setInterval(() => { if (++ticks === 3) win.clearInterval(id); }, 1000);
  await wait(10000);
  expect(ticks).toBe(3);
  const never = vi.fn();
  win.clearTimeout(win.setTimeout(never, 5));
  win.cancelAnimationFrame(win.requestAnimationFrame(never));
  win.setTimeout(never, 50);
  win.close();
  await wait(1000);
  expect(never).not.toHaveBeenCalled();
});

it('moves the page clock by the time waited', async () => {
  const win = page(), date = win.Date.now(), perf = win.performance.now();
  await wait(60000);
  expect(win.Date.now() - date).toBeGreaterThanOrEqual(59999);
  expect(win.performance.now() - perf).toBeGreaterThanOrEqual(59999);
});

it('runs at normal speed when nobody waits, and under fake timers', async () => {
  const win = page();
  await new Promise((r) => win.setTimeout(r, 5));
  vi.useFakeTimers();
  const ran = vi.fn();
  win.setTimeout(ran, 500);
  await wait(500);
  expect(ran).toHaveBeenCalledOnce();
});

it('reports an error thrown in a timer to the page, and carries on', async () => {
  const win = page(), seen = vi.fn(), after = vi.fn();
  win.addEventListener('error', (e) => { e.preventDefault(); seen(e.error.message); });
  win.setTimeout(() => { throw new win.Error('boom'); }, 5);
  win.setTimeout(after, 6);
  await wait(10);
  await vi.waitFor(() => expect(seen).toHaveBeenCalledWith('boom'));
  expect(after).toHaveBeenCalledOnce();
});
