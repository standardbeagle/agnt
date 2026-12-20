// One clock for every page a test opens, and the wait that skips it forward.
//
// `await wait(55)` means "55 ms pass on the page". It runs each page timer
// that falls due in that time, in order, with promises settled in between,
// and takes about a millisecond. A slow runner cannot change the outcome: a
// timer due at 50 ms always runs, and one due at 60 ms never does.
//
// Between waits the clock runs at normal speed, so vi.waitFor and code that
// nobody waits on behave as before. Timers see one time for a whole turn of the
// event loop, and during a wait only the time skipped. So a stalled runner
// cannot make a timer due early. Date.now and performance.now keep moving.
// Under vi.useFakeTimers() new page timers
// follow vitest's clock, and wait moves that clock too. It covers the page's own timers,
// animation frames, Date.now and performance.now. It does not cover timers the
// test itself sets on Node's globals.
//
// To wait for something that is not time, wait for the thing: a promise the
// code returns, or socket.frame(name) in load-bundle.js.

import { vi } from 'vitest';

// Taken at import, so vi.useFakeTimers() in a test cannot stop the clock.
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetImmediate = globalThis.setImmediate;
const realNow = performance.now.bind(performance);

const FRAME_MS = 16;
const timers = new Map(); // id -> {id, win, due, every, run}
// Ids start high, so they never match one of the page's native timers.
let lastId = 1e9, skipped = 0, armed = null;
// held is the real time timers see until this turn ends or the last wait does.
// paused is the real time that waits took, which timers never see.
let held = null, paused = 0, waiting = 0;

function now() {
  if (held === null) hold();
  return held + skipped - paused;
}

function hold() {
  held = realNow();
  realSetImmediate(() => { if (!waiting) held = null; });
}
// Under vi.useFakeTimers() the test drives time itself, through Node's globals.
// A page's native timers follow those, so new timers go there.
const faked = () => globalThis.setTimeout !== realSetTimeout;

function nextTimer() {
  let next = null;
  for (const t of timers.values()) if (!next || t.due < next.due || (t.due === next.due && t.id < next.id)) next = t;
  return next;
}

// arm sets the one real timer that runs page timers while no test is waiting.
function arm() {
  realClearTimeout(armed);
  if (waiting) return;
  const next = nextTimer();
  if (!next) return;
  armed = realSetTimeout(() => {
    for (let t = nextTimer(); t && t.due <= now(); t = nextTimer()) fire(t);
    arm();
  }, Math.max(0, next.due - now()));
  armed.unref?.();
}

function fire(t) {
  // A repeating timer keeps its id, and is due again before it runs so that
  // its own callback can clear it.
  if (t.every) t.due = Math.max(t.due, now()) + t.every;
  else timers.delete(t.id);
  t.run();
}

function add(win, ms, run, repeat) {
  const id = ++lastId;
  const delay = Math.max(1, Number(ms) || 0);
  timers.set(id, { id, win, due: now() + delay, every: repeat ? delay : 0, run });
  arm();
  return id;
}

// installClock puts a page's timers on the shared clock.
export function installClock(win) {
  const native = win.setTimeout.bind(win);
  const nativeInterval = win.setInterval.bind(win);
  const nativeClear = win.clearTimeout.bind(win);
  const guarded = (fn) => () => {
    // Rethrown from a native timer, so the page reports it as it always did.
    try { fn(); } catch (e) { native(() => { throw e; }, 0); }
  };
  const call = (cb, args) => guarded(() => (typeof cb === 'function' ? cb.apply(win, args) : win.eval(String(cb))));
  const clear = (id) => {
    if (timers.get(Number(id))?.win === win) timers.delete(Number(id));
    else if (Number(id) < 1e9) nativeClear(id);
  };
  win.setTimeout = (cb, ms, ...args) => (faked() ? native(cb, ms, ...args) : add(win, ms, call(cb, args)));
  win.setInterval = (cb, ms, ...args) => (faked() ? nativeInterval(cb, ms, ...args) : add(win, ms, call(cb, args), true));
  win.requestAnimationFrame = (cb) => {
    const run = guarded(() => cb.call(win, win.performance.now()));
    return faked() ? native(run, FRAME_MS) : add(win, FRAME_MS, run);
  };
  win.clearTimeout = win.clearInterval = win.cancelAnimationFrame = clear;
  const pageNow = win.performance.now.bind(win.performance);
  win.performance.now = () => pageNow() + skipped;
  const dateNow = win.Date.now.bind(win.Date);
  win.Date.now = () => dateNow() + Math.round(skipped);
  const close = win.close.bind(win);
  win.close = () => {
    for (const t of timers.values()) if (t.win === win) timers.delete(t.id);
    close();
  };
}

const settlePromises = () => new Promise((r) => realSetImmediate(r));
// jsdom's own work (file reads, loads) is queued on Node's timers.
const settleHost = () => new Promise((r) => realSetTimeout(r, 0));

// wait lets ms of page time pass. See the top of this file.
export async function wait(ms = 0) {
  const until = now() + ms;
  waiting++;
  realClearTimeout(armed);
  try {
    await settleHost();
    for (let t = nextTimer(); t && t.due <= until; t = nextTimer()) {
      skipped += Math.max(0, t.due - now());
      fire(t);
      await settlePromises();
    }
    skipped += Math.max(0, until - now());
    if (faked()) await vi.advanceTimersByTimeAsync(ms);
    if (ms > 0) await settleHost();
  } finally {
    if (--waiting === 0) {
      paused += realNow() - held;
      hold();
      arm();
    }
  }
}
