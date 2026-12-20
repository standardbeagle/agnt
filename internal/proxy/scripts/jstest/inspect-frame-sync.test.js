// @vitest-environment node
// Task E6: "Show at this width" — two independent JSDOM runtimes (main window
// and responsive frame) loaded via loadModules and joined by a real Node
// MessageChannel. Covers §4 ordering, seq, base, stale-base rejection,
// idempotent recorded answers, 1s/2s/4s resends + pause + resync, epochs on
// reload and SPA navigation, element-scoped barriers, fingerprint mismatch,
// narrow-only attachments with seenAt, and matchMedia verification fallback.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageChannel } from 'node:worker_threads';
import { shipped, loadIndicator, loadModules, moduleOrder , withLazyEditor, wait } from './load-bundle.js';

// Booting the Inspect bundle in jsdom is slow on a runner busy with the full
// jsdom tier; the 5s default timed out there.
vi.setConfig({ testTimeout: 30000 });

const MODULES = new Set([
  'frames', 'core', 'ui-tokens', 'shadow-root', 'ui-kit', 'utils', 'page-dom',
  'toast', 'palette', 'style-editor-loader', 'style-editor', 'override-store', 'transform',
]);

const MAIN_HTML = `<!doctype html><html><head><style>
  .card { padding: 8px; width: 200px; color: rgb(0, 0, 0); }
  @media (max-width: 767px) { .card { padding: 4px; } }
</style></head><body>
  <div id="a" class="card" data-testid="hero">Hero card desktop text</div>
  <div id="b" class="card" data-testid="second">Second card</div>
</body></html>`;

const FRAME_HTML = `<!doctype html><html><head><style>
  .card { padding: 8px; width: 200px; color: rgb(0, 0, 0); }
  @media (max-width: 767px) { .card { padding: 4px; } }
  .drawer { padding: 8px; }
</style></head><body>
  <div id="a" class="card" data-testid="hero">Hero short</div>
  <div id="b" class="card" data-testid="second">Second card</div>
  <nav id="mobile-nav" class="drawer" data-testid="mobile-nav">Menu</nav>
</body></html>`;

const cleanups = [];
afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length) {
    const fn = cleanups.pop();
    try { fn(); } catch (_) { /* ignore */ }
  }
});

// Real timers, captured before any test fakes them.
const realSetTimeout = globalThis.setTimeout;
const activeLogs = [];
const sleepReal = (ms) => new Promise((r) => realSetTimeout(r, ms));
const traffic = () => activeLogs.reduce((n, l) => n + l.f2m.length + l.m2f.length, 0);

// flush waits at least ms, then until the bridged channels have been quiet
// for three 10ms checks (at most 3s). A fixed sleep was enough on an idle
// machine and not on a loaded runner, where the handshake had not finished.
async function flush(ms = 15) {
  await sleepReal(ms);
  let last = traffic();
  let quiet = 0;
  const until = Date.now() + 3000;
  while (quiet < 3 && Date.now() < until) {
    await sleepReal(10);
    const now = traffic();
    if (now === last) quiet++; else { quiet = 0; last = now; }
  }
}

function bootRuntime(html, opts = {}) {
  const rt = loadModules(withLazyEditor(moduleOrder()).filter((n) => MODULES.has(n)), {
    html,
    url: opts.url || 'http://proxy.test/page',
    before: (win) => {
      for (const level of ['log', 'warn', 'error']) win.console[level] = () => {};
      win.requestAnimationFrame = (fn) => setTimeout(() => fn(0), 0);
      win.cancelAnimationFrame = (id) => clearTimeout(id);
      win.MessageChannel = MessageChannel;
      if (opts.innerWidth) {
        Object.defineProperty(win, 'innerWidth', { configurable: true, writable: true, value: opts.innerWidth });
      }
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  cleanups.push(() => rt.close());
  const win = rt.window;
  const attached = [];
  const origInd = win.__devtool_indicator;
  win.__devtool_indicator = {
    ...(origInd || {}),
    addAttachment: (type, data) => attached.push({ type, data }),
  };
  const root = win.__devtoolGetMountRoot();
  return {
    rt,
    win,
    root,
    attached,
    se: win.__devtool_style_editor,
    fs: win.__devtool_style_editor._frameSync,
    el: (id) => win.document.getElementById(id),
    panel: () => root.querySelector('#__devtool-style-panel'),
    toasts: () => [...root.querySelectorAll('#__devtool-toast-container > *')].map((n) => n.textContent).join('\n'),
    scopedCss: () => (win.document.getElementById('__devtool_scoped_edits') || {}).textContent || '',
  };
}

// createBridgedChannels joins mainPort and framePort through two real Node
// MessageChannels so tests can observe, delay, reorder, or drop any packet.
function createBridgedChannels(hooks = {}) {
  const mainCh = new MessageChannel();
  const frameCh = new MessageChannel();
  cleanups.push(() => {
    try { mainCh.port1.close(); } catch (_) {}
    try { mainCh.port2.close(); } catch (_) {}
    try { frameCh.port1.close(); } catch (_) {}
    try { frameCh.port2.close(); } catch (_) {}
  });

  const log = { f2m: [], m2f: [] };
  activeLogs.push(log);
  cleanups.push(() => { const i = activeLogs.indexOf(log); if (i >= 0) activeLogs.splice(i, 1); });

  frameCh.port1.onmessage = (ev) => {
    const msg = ev.data;
    log.f2m.push(msg);
    const forward = (override) => mainCh.port2.postMessage(override || msg);
    if (typeof hooks.onFrameToMain === 'function') {
      hooks.onFrameToMain(msg, forward);
    } else {
      forward();
    }
  };
  mainCh.port2.onmessage = (ev) => {
    const msg = ev.data;
    log.m2f.push(msg);
    const forward = (override) => frameCh.port1.postMessage(override || msg);
    if (typeof hooks.onMainToFrame === 'function') {
      hooks.onMainToFrame(msg, forward);
    } else {
      forward();
    }
  };
  frameCh.port1.start();
  mainCh.port2.start();

  return {
    mainPort: mainCh.port1,
    framePort: frameCh.port2,
    injectToMain: (msg) => mainCh.port2.postMessage(msg),
    injectToFrame: (msg) => frameCh.port1.postMessage(msg),
    log,
  };
}

async function setupPair(opts = {}) {
  const main = bootRuntime(opts.mainHtml || MAIN_HTML, { innerWidth: 768 });
  const frame = bootRuntime(opts.frameHtml || FRAME_HTML, { innerWidth: 766 });

  main.se.open(main.el('a'));
  if (opts.multi) main.se.setSelection([main.el("a"), main.el("b")]);
  main.se.setScope(opts.scope || 'max');
  if (opts.configure) opts.configure(main);

  const hooks = opts.hooks || {};
  const bridge = createBridgedChannels(hooks);
  const ok = main.se.showAtThisWidth({ port: bridge.mainPort, watchdogMs: opts.watchdogMs ?? 0 });
  expect(ok).toBe(true);
  const session = main.fs.getMainSession();

  frame.fs.acceptPort(bridge.framePort, {
    epoch: session.epoch,
    width: session.width,
    scope: session.scope,
    scopeLabel: session.scopeLabel,
    element: session.elementRef,
  });

  await flush(30);
  // The handshake (hello and sync) must be done before a test commits.
  const until = Date.now() + 3000;
  while (!(frame.fs.getFrameClient() && frame.fs.getFrameClient().active) && Date.now() < until) await sleepReal(10);
  expect(frame.fs.getFrameClient() && frame.fs.getFrameClient().active, 'frame session active').toBe(true);
  return { main, frame, bridge, session };
}

describe('Inspect E6: Show at this width (two-runtime MessageChannel)', () => {
  it('shows the button only for width scopes, locks main panel read-only, shows frame banner with Done, and enforces origin + rule-edit stub', async () => {
    const main = bootRuntime(MAIN_HTML, { innerWidth: 768 });
    const frame = bootRuntime(FRAME_HTML, { innerWidth: 766 });
    main.se.open(main.el('a'));

    const btn = main.panel().querySelector('[data-show-at-width]');
    expect(btn).toBeTruthy();
    expect(btn.textContent).toBe('Show at this width');
    expect(btn.style.display).toBe('none');

    main.se.setScope(':hover');
    expect(btn.style.display).toBe('none');

    main.se.setScope('max');
    expect(btn.style.display).toBe('inline-block');

    // §1 stub: default false, and when true refuses to open with notice.
    expect(main.fs.hasUnattachedRuleEditMatching(main.el('a'))).toBe(false);
    main.fs.setRuleEditMatcher(() => true);
    expect(main.se.showAtThisWidth({})).toBe(false);
    expect(main.toasts()).toContain('Attach or undo the rule edit first');
    expect(main.fs.getMainSession()).toBeNull();
    main.fs.setRuleEditMatcher(null);

    // Cross-origin postMessage is rejected by frame listener.
    const badCh = new MessageChannel();
    cleanups.push(() => { badCh.port1.close(); badCh.port2.close(); });
    frame.win.dispatchEvent(new frame.win.MessageEvent('message', {
      origin: 'http://evil.test',
      data: { __devtool_inspect_channel: true, epoch: 'ep-evil', width: 766 },
      ports: [badCh.port2],
    }));
    expect(frame.fs.getFrameClient()).toBeNull();

    // Real MessageChannel connection directly between main and frame.
    const ch = new MessageChannel();
    cleanups.push(() => { ch.port1.close(); ch.port2.close(); });
    expect(main.se.showAtThisWidth({ port: ch.port1, watchdogMs: 0 })).toBe(true);
    const session = main.fs.getMainSession();
    expect(session.width).toBe(766);

    // Main panel shows "Editing at 766px" and is read-only for the locked element.
    const lockBanner = main.panel().querySelector('[data-frame-locked]');
    expect(lockBanner.textContent).toBe('Editing at 766px');
    expect(main.panel().getAttribute('data-frame-readonly')).toBe('1');

    // Deliver port2 over same-origin MessageEvent on frame window.
    frame.win.dispatchEvent(new frame.win.MessageEvent('message', {
      origin: 'http://proxy.test',
      data: {
        __devtool_inspect_channel: true,
        epoch: session.epoch,
        width: session.width,
        scope: session.scope,
        scopeLabel: session.scopeLabel,
        element: session.elementRef,
      },
      ports: [ch.port2],
    }));
    await flush(30);

    // Frame shows small banner "Editing at 766px" with Done.
    const banner = frame.root.querySelector('[data-frame-banner]');
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain('Editing at 766px');
    const doneBtn = banner.querySelector('[data-frame-done]');
    expect(doneBtn).toBeTruthy();
    expect(doneBtn.textContent).toBe('Done');

    // Clicking Done ends both frame client and main session, unlocking main panel.
    doneBtn.click();
    await flush(30);
    expect(frame.fs.getFrameClient()).toBeNull();
    expect(main.fs.getMainSession()).toBeNull();
    expect(main.panel().getAttribute('data-frame-readonly')).toBeNull();
  });

  it('keeps the forced state inside the frame media query across sync and commit', async () => {
    const { main, frame } = await setupPair({ scope: 'mq:(max-width: 767px) · :hover' });
    const label = '@media (max-width: 767px) · :hover';
    expect(main.fs.getMainSession().condition).toBe('(max-width: 767px)');
    expect(frame.se.editScopeLabel()).toBe(label);
    frame.se.editProperty('padding', '23px');
    await flush(40);
    expect(main.se.getChanges(main.el('a'))[0]).toMatchObject({ scope: label, current: '23px' });
    expect(frame.scopedCss()).toMatch(/@media \(max-width: 767px\) \{ [^{}]*:hover[^{}]*conditional-hover[^{}]*\{ padding: 23px/);
    expect(frame.el('a').getAttribute('data-agnt-force-state')).toBe('conditional-hover');
  });

  it('carries the exact page media scope through sync and panel edits in the frame', async () => {
    const scope = 'mq:(max-width: 767px)';
    const scopeLabel = '@media (max-width: 767px)';
    const { main, frame, bridge } = await setupPair({ scope });
    expect(bridge.log.m2f.find(m => m.t === 'sync')).toMatchObject({ scope, scopeLabel });
    frame.se.editProperty('padding', '14px');
    await flush(40);
    expect(main.se.getChanges(main.el('a'))[0]).toMatchObject({ scope: scopeLabel, current: '14px' });
    expect(main.se.applyToRule('padding', '17px', { confirmedUtility: true }).reason).toBe('frame-locked');
  });

  it('two committed edits to one key in quick succession give two ops and two history steps, in commit order, with no stale rejection', async () => {
    const { main, frame, bridge } = await setupPair();

    // Commit two edits on the same key back-to-back before any ack arrives.
    const op1 = frame.fs.commitEdit('padding', '12px');
    const op2 = frame.fs.commitEdit('padding', '24px');

    expect(op1.seq).toBe(1);
    expect(op1.base).toBe(0);
    expect(op2.seq).toBe(2);
    expect(op2.base).toBe(1);
    expect(op1.opId).not.toBe(op2.opId);

    await flush(40);

    const acks = bridge.log.m2f.filter((m) => m.t === 'ack');
    expect(acks).toHaveLength(2);
    expect(acks[0]).toMatchObject({ opId: op1.opId, result: 'applied', current: '12px', revision: 1 });
    expect(acks[1]).toMatchObject({ opId: op2.opId, result: 'applied', current: '24px', revision: 2 });

    // Main window owns the queue and has 2 distinct history steps (never merged).
    const changes = main.se.getChanges(main.el('a'));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      property: 'padding',
      scope: '@media (max-width: 767px)',
      current: '24px',
      seenAt: 766,
    });
    expect(main.se._historyLength()).toBe(2);

    // Frame does NOT own its own ledger/history.
    expect(frame.se.getChanges()).toHaveLength(0);
    expect(frame.se._historyLength()).toBe(0);

    // Undoing once reverts only the second edit (24px -> 12px); undoing again reverts 12px.
    frame.fs.sendBarrier('undo');
    await flush(40);
    expect(main.se.getChanges(main.el('a'))[0].current).toBe('12px');
    expect(main.se._historyLength()).toBe(1);

    frame.fs.sendBarrier('undo');
    await flush(40);
    expect(main.se.getChanges(main.el('a'))).toHaveLength(0);
    expect(main.se._historyLength()).toBe(0);
  });

  it('a lost op holds every later op, on any key, until it is resent; history order equals commit order', async () => {
    let droppedSeq1Once = false;
    const { main, frame, bridge } = await setupPair({
      hooks: {
        onFrameToMain: (msg, forward) => {
          if (msg.t === 'op' && msg.seq === 1 && !droppedSeq1Once) {
            droppedSeq1Once = true;
            return; // drop first transmission of seq 1
          }
          forward();
        },
      },
    });

    // Enable fake timers for resend scheduling (after initial handshake settled).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const op1 = frame.fs.commitEdit('width', '240px');
    const op2 = frame.fs.commitEdit('width', '300px');
    const op3 = frame.fs.commitEdit('color', 'rgb(255, 0, 0)');
    expect([op1.seq, op2.seq, op3.seq]).toEqual([1, 2, 3]);

    // Let seq 2 and seq 3 arrive over real MessageChannel while seq 1 is missing.
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Main MUST hold seq 2 and seq 3 (even though seq 3 is on a different key 'color').
    expect(main.se.getChanges(main.el('a'))).toHaveLength(0);
    expect(main.se._historyLength()).toBe(0);
    expect(Object.keys(main.fs.getMainSession().holdBuffer)).toEqual(['2', '3']);

    // Advance 1s: frame resends seq 1 with the same opId and seq.
    vi.advanceTimersByTime(1000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    const hist = main.fs.getHistory();
    expect(hist).toHaveLength(3);
    expect(hist.map((h) => h.property)).toEqual(['width', 'width', 'color']);
    expect(main.se.getChanges(main.el('a')).map((c) => `${c.property}:${c.current}`)).toEqual([
      'width:300px',
      'color:rgb(255, 0, 0)',
    ]);

    // Undo reverts color C first (the last commit).
    frame.fs.sendBarrier('undo');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    expect(main.se.getChanges(main.el('a')).map((c) => `${c.property}:${c.current}`)).toEqual([
      'width:300px',
    ]);
    expect(main.fs.getHistory().map((h) => h.property)).toEqual(['width', 'width']);
    expect(bridge.log.f2m.filter((m) => m.t === 'op' && m.opId === op1.opId)).toHaveLength(2);
  });

  it('a resent opId is applied once', async () => {
    let dropAckOnce = true;
    const { main, frame, bridge } = await setupPair({
      hooks: {
        onMainToFrame: (msg, forward) => {
          if (msg.t === 'ack' && dropAckOnce) {
            dropAckOnce = false;
            return; // drop first ack so frame resends the same opId
          }
          forward();
        },
      },
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const op1 = frame.fs.commitEdit('padding', '18px');
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Main applied it once, but frame did not receive the ack.
    expect(main.se._historyLength()).toBe(1);
    expect(frame.fs.getFrameClient().inFlight).toHaveLength(1);

    // 1s resend arrives at main with identical opId.
    vi.advanceTimersByTime(1000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Recorded answer returned; NOT applied a second time.
    expect(main.se._historyLength()).toBe(1);
    expect(frame.fs.getFrameClient().inFlight).toHaveLength(0);
    const acks = bridge.log.m2f.filter((m) => m.t === 'ack' && m.opId === op1.opId);
    expect(acks).toHaveLength(2);
    expect(acks[0].revision).toBe(1);
    expect(acks[1].revision).toBe(1);
    // The resend gets the recorded answer, not a fresh stale rejection.
    expect(acks[1].result).toBe('applied');
    expect(acks[1]).toEqual(acks[0]);
  });

  it('a stale base is rejected after a Reset in the main window', async () => {
    let holdOp = null;
    let holdNext = false;
    const { main, frame, bridge } = await setupPair({
      hooks: {
        onFrameToMain: (msg, forward) => {
          if (msg.t === 'op' && holdNext) {
            holdNext = false;
            holdOp = () => forward();
            return;
          }
          forward();
        },
      },
    });

    frame.fs.commitEdit('padding', '16px');
    await flush(30);
    expect(main.se.getChanges(main.el('a'))[0].current).toBe('16px');

    // Frame commits a second edit (base = 1), held in flight before reaching main.
    holdNext = true;
    const delayed = frame.fs.commitEdit('padding', '32px');
    expect(delayed.base).toBe(1);
    await flush(20);

    // Main window performs Reset All — clears changes and bumps revisions.
    main.se.resetAllVariables ? main.se.resetAllVariables() : null;
    const resetBtn = [...main.panel().querySelectorAll('button')].find((b) => b.textContent === 'Reset All');
    resetBtn.click();
    expect(main.se.getChanges(main.el('a'))).toHaveLength(0);

    // Now the delayed op with stale base=1 arrives at main.
    expect(holdOp).toBeTruthy();
    holdOp();
    await flush(30);

    const staleAck = bridge.log.m2f.find((m) => m.t === 'ack' && m.opId === delayed.opId);
    expect(staleAck).toBeTruthy();
    expect(staleAck.result).toBe('stale');
    // Main did NOT revive the edit.
    expect(main.se.getChanges(main.el('a'))).toHaveLength(0);
  });

  it('a lost answer shows as applied after resync, and an op that never arrived shows as not applied', async () => {
    let dropAllAnswers = false;
    let dropAllOps = false;
    const { main, frame } = await setupPair({
      hooks: {
        onFrameToMain: (msg, forward) => {
          if (dropAllOps && msg.t === 'op') return;
          forward();
        },
        onMainToFrame: (msg, forward) => {
          if (dropAllAnswers && msg.t === 'ack') return;
          forward();
        },
      },
    });

    // Op 1 reaches main and applies, but its answer is lost.
    dropAllAnswers = true;
    frame.fs.commitEdit('padding', '22px');
    await flush(30);
    expect(main.se.getChanges(main.el('a'))[0].current).toBe('22px');
    expect(frame.fs.getFrameClient().inFlight).toHaveLength(1);

    // Op 2 never arrives at main at all.
    dropAllOps = true;
    frame.fs.commitEdit('color', 'rgb(0, 128, 0)');
    await flush(30);
    expect(main.se.getChanges(main.el('a'))).toHaveLength(1); // only padding
    // Frame still has temporary local preview before resync (never rolls back on its own).
    expect(frame.scopedCss()).toContain('color: rgb(0, 128, 0)');

    // Channel recovers and frame resyncs from main editor.
    dropAllAnswers = false;
    dropAllOps = false;
    frame.fs.requestResync();
    await flush(30);

    const synced = frame.fs.getFrameClient().syncedChanges;
    expect(synced.map((c) => `${c.property}:${c.current}`)).toEqual(['padding:22px']);
    // Lost-answer op shows as applied; never-arrived op shows as not applied.
    expect(frame.scopedCss()).toContain('padding: 22px');
    expect(frame.scopedCss()).not.toContain('color: rgb(0, 128, 0)');
  });

  it('resends at 1s, 2s and 4s with the same opId, then pauses edits without rolling back', async () => {
    let blackhole = false;
    const { frame, bridge } = await setupPair({
      hooks: {
        onFrameToMain: (msg, forward) => {
          if (blackhole) return;
          forward();
        },
      },
    });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    blackhole = true;

    const op = frame.fs.commitEdit('padding', '28px');
    await new Promise((r) => setImmediate(r));

    const sentCount = () => bridge.log.f2m.filter((m) => m.t === 'op' && m.opId === op.opId).length;
    expect(sentCount()).toBe(1);
    expect(frame.fs.getFrameClient().paused).toBe(false);

    // 1s resend
    vi.advanceTimersByTime(1000);
    await new Promise((r) => setImmediate(r));
    expect(sentCount()).toBe(2);
    expect(frame.fs.getFrameClient().paused).toBe(false);

    // 2s resend
    vi.advanceTimersByTime(2000);
    await new Promise((r) => setImmediate(r));
    expect(sentCount()).toBe(3);
    expect(frame.fs.getFrameClient().paused).toBe(false);

    // 4s (last) resend
    vi.advanceTimersByTime(4000);
    await new Promise((r) => setImmediate(r));
    expect(sentCount()).toBe(4);

    // After the last resend times out -> paused, no self-rollback, refuses new edits.
    vi.advanceTimersByTime(1000);
    await new Promise((r) => setImmediate(r));
    expect(frame.fs.getFrameClient().paused).toBe(true);
    expect(frame.root.querySelector('[data-frame-banner]').textContent).toContain('Connection to the page lost: edits paused');
    expect(frame.scopedCss()).toContain('padding: 28px'); // did not roll back on its own
    expect(frame.fs.commitEdit('color', 'rgb(1, 2, 3)')).toBeNull();
  });

  it('allows a preview reload without prompting for edits owned by the main editor', async () => {
    const { main, frame } = await setupPair({ multi: true });
    frame.se.editProperty('padding', '24px');
    await flush(30);
    const client = frame.fs.getFrameClient();
    expect(client.inFlight).toHaveLength(0);
    expect(client.syncedChanges).toContainEqual(expect.objectContaining({ property: 'padding', current: '24px' }));

    const unload = new frame.win.Event('beforeunload', { cancelable: true });
    frame.win.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    expect(frame.attached).toEqual([]);
    for (const id of ['a', 'b']) {
      expect(main.se.getChanges(main.el(id))[0].current).toBe('24px');
    }
  });

  it('after a reload, a new epoch starts and resyncs, and messages from the old epoch are ignored', async () => {
    const { main, frame, session } = await setupPair();
    const epoch1 = session.epoch;

    frame.fs.commitEdit('padding', '14px');
    await flush(30);
    expect(main.se.getChanges(main.el('a'))[0].current).toBe('14px');

    // Simulate frame reload: brand-new runtime + brand-new MessageChannel.
    const frame2 = bootRuntime(FRAME_HTML, { innerWidth: 766 });
    const bridge2 = createBridgedChannels();
    const epoch2 = main.fs.restartEpoch('reload', bridge2.mainPort);
    expect(epoch2).toBeTruthy();
    expect(epoch2).not.toBe(epoch1);

    frame2.fs.acceptPort(bridge2.framePort, {
      epoch: epoch2,
      width: session.width,
      scope: session.scope,
      scopeLabel: session.scopeLabel,
      element: session.elementRef,
    });
    await flush(30);

    // Reloaded frame resynced the prior edit from main.
    expect(frame2.fs.getFrameClient().epoch).toBe(epoch2);
    expect(frame2.scopedCss()).toContain('padding: 14px');

    // Old-epoch op injected into main is ignored.
    bridge2.injectToMain({
      t: 'op',
      epoch: epoch1,
      opId: 'op-old-1',
      seq: 1,
      key: `${main.fs.serializeElementRef(main.el('a')).xpath}|color|@media (max-width: 767px)`,
      base: 0,
      element: session.elementRef,
      change: { property: 'color', scope: '@media (max-width: 767px)', value: 'rgb(255, 0, 255)', original: 'rgb(0, 0, 0)' },
    });
    await flush(30);
    expect(main.se.getChanges(main.el('a'))).toHaveLength(1);
    expect(main.se.getChanges(main.el('a'))[0].property).toBe('padding');

    // Old-epoch sync injected into frame2 is ignored.
    bridge2.injectToFrame({
      t: 'sync',
      epoch: epoch1,
      width: 766,
      element: session.elementRef,
      changes: [],
      revisions: {},
    });
    await flush(30);
    expect(frame2.scopedCss()).toContain('padding: 14px');
  });

  it('pushState, replaceState and popstate in the frame each start a new epoch and resync', async () => {
    const { main, frame, bridge } = await setupPair();
    const ep1 = main.fs.getMainSession().epoch;

    frame.fs.commitEdit('padding', '15px');
    await flush(30);

    // pushState -> new epoch + resync
    frame.win.history.pushState({}, '', '/step-2');
    await flush(40);
    const ep2 = main.fs.getMainSession().epoch;
    expect(ep2).not.toBe(ep1);
    expect(frame.fs.getFrameClient().epoch).toBe(ep2);
    expect(frame.scopedCss()).toContain('padding: 15px');

    // replaceState -> new epoch + resync
    frame.win.history.replaceState({}, '', '/step-3');
    await flush(40);
    const ep3 = main.fs.getMainSession().epoch;
    expect(ep3).not.toBe(ep2);
    expect(frame.fs.getFrameClient().epoch).toBe(ep3);

    // popstate -> new epoch + resync
    frame.win.dispatchEvent(new frame.win.PopStateEvent('popstate'));
    await flush(40);
    const ep4 = main.fs.getMainSession().epoch;
    expect(ep4).not.toBe(ep3);
    expect(frame.fs.getFrameClient().epoch).toBe(ep4);

    // Old epoch op is ignored after SPA navigation.
    bridge.injectToMain({
      t: 'op',
      epoch: ep1,
      opId: 'op-stale-epoch',
      seq: 1,
      key: 'x',
      base: 0,
      element: main.fs.getMainSession().elementRef,
      change: { property: 'color', scope: '@media (max-width: 767px)', value: 'rgb(1, 1, 1)', original: '' },
    });
    await flush(30);
    expect(main.se.getChanges(main.el('a'))).toHaveLength(1);
  });

  it('an undo barrier sent right after an edit waits for the edit and reverts that edit', async () => {
    let releaseOp1 = null;
    let holdFirstOp = true;
    const { main, frame, bridge } = await setupPair({
      hooks: {
        onFrameToMain: (msg, forward) => {
          if (msg.t === 'op' && holdFirstOp) {
            holdFirstOp = false;
            releaseOp1 = () => forward();
            return;
          }
          forward();
        },
      },
    });

    const op1 = frame.fs.commitEdit('padding', '36px');
    // Immediately issue Undo barrier while op1 is still in flight.
    expect(frame.fs.sendBarrier('undo')).toBe(true);
    // While barrier is pending, frame takes no new edits for the element.
    expect(frame.fs.commitEdit('color', 'rgb(10, 20, 30)')).toBeNull();

    await flush(20);
    // Barrier has NOT been sent before op1 is answered.
    expect(bridge.log.f2m.filter((m) => m.t === 'barrier')).toHaveLength(0);

    // Release op1: main applies op1, acks it, frame sends barrier (seq=2), main undoes op1.
    releaseOp1();
    await flush(50);

    const barriers = bridge.log.f2m.filter((m) => m.t === 'barrier');
    expect(barriers).toHaveLength(1);
    expect(barriers[0].seq).toBe(op1.seq + 1);
    expect(main.se.getChanges(main.el('a'))).toHaveLength(0);
    expect(frame.scopedCss()).not.toContain('padding: 36px');
  });

  it('a forwarded undo is refused when the newest step is on another element', async () => {
    const { main, frame } = await setupPair();

    // Edit element #a in the frame (step 1).
    frame.fs.commitEdit('padding', '19px');
    await flush(30);
    expect(main.se._historyLength()).toBe(1);

    // Edit element #b in the main window (step 2 — newest step belongs to #b).
    main.se.setSelection([main.el('b')]);
    main.se.setScope('base');
    // Trigger an inline style edit on #b via palette/style-editor path.
    main.win.document.dispatchEvent(new main.win.CustomEvent('devtool:design-state', {
      detail: { source: 'palette', kind: 'edit', element: main.el('b'), change: { property: 'padding', value: '40px', before: '8px', inlineBefore: '' } },
    }));
    expect(main.se._historyLength()).toBe(2);
    expect(main.se.getChanges(main.el('b'))[0].current).toBe('40px');

    // Frame forwards Undo for #a -> refused because newest step is on #b.
    frame.fs.sendBarrier('undo');
    await flush(40);

    const barAcks = frame.fs.getFrameClient().lastBarrierAcks;
    expect(barAcks).toHaveLength(1);
    expect(barAcks[0].result).toBe('refused');
    expect(barAcks[0].reason).toBe('The last change is on another element; undo it in the main window');
    expect(frame.toasts()).toContain('The last change is on another element; undo it in the main window');
    // Neither #b nor #a was undone.
    expect(main.se.getChanges(main.el('b'))[0].current).toBe('40px');
    expect(main.se.getChanges(main.el('a'))[0].current).toBe('19px');
  });

  it('a fingerprint mismatch is refused, while text differences alone still match', async () => {
    // Notice MAIN_HTML has "Hero card desktop text" and FRAME_HTML has "Hero short" —
    // setupPair already matched them despite different text! Now test mismatch.
    const MISMATCH_FRAME = `<!doctype html><html><body>
      <div id="a" class="different-class" data-testid="wrong">Hero card desktop text</div>
    </body></html>`;

    const { main, frame } = await setupPair({ frameHtml: MISMATCH_FRAME });

    expect(frame.fs.getFrameClient().fingerprintMismatch).toBe(true);
    expect(frame.toasts()).toContain('fingerprint');
    // Frame refuses edits when fingerprint mismatched.
    expect(frame.fs.commitEdit('padding', '20px')).toBeNull();
    expect(main.se.getChanges(main.el('a'))).toHaveLength(0);
  });

  it('a narrow-only element is attached with seenAt and its narrow-only note', async () => {
    const { main, frame } = await setupPair();

    // Pick #mobile-nav inside the frame — it does not exist in MAIN_HTML.
    expect(main.el('mobile-nav')).toBeNull();
    expect(frame.el('mobile-nav')).toBeTruthy();

    frame.fs.selectElement(frame.el('mobile-nav'));
    frame.fs.commitEdit('padding', '16px');
    await flush(40);

    const narrowMap = main.fs.getNarrowOnly();
    const keys = Object.keys(narrowMap);
    expect(keys).toHaveLength(1);
    expect(narrowMap[keys[0]].changes[0]).toMatchObject({
      property: 'padding',
      scope: '@media (max-width: 767px)',
      current: '16px',
      seenAt: 766,
    });

    // Attach via barrier from frame.
    frame.fs.sendBarrier('attach');
    await flush(40);

    expect(main.attached).toHaveLength(1);
    const att = main.attached[0];
    expect(att.type).toBe('style-edit');
    expect(att.data.narrowOnly).toBe(true);
    expect(att.data.changes[0].seenAt).toBe(766);

    // Format with indicator.js formatter and verify both lines match §4.
    const indRt = await loadIndicator();
    cleanups.push(() => indRt.close());
    const formatted = indRt.ind.formatStyleEdit(att.data);
    expect(formatted).toContain('  note: only on the page below 768px');
    expect(formatted).toContain('    seen at: 766px in responsive mode');
    frame.fs.sendBarrier('undo');
    await flush(40);
    expect(narrowMap[keys[0]].changes).toMatchObject([{ kind: 'revert', original: '16px', seenAt: 766 }]);
    frame.fs.sendBarrier('redo');
    await flush(40);
    expect(narrowMap[keys[0]].changes).toEqual([]);
  });

  it('matchMedia verification tries first guess, other side, and midpoint, then falls through to refusal with no session started', async () => {
    const main = bootRuntime(MAIN_HTML, { innerWidth: 1024 });
    const frame = bootRuntime(FRAME_HTML, { innerWidth: 766 });
    main.se.open(main.el('a'));

    // Compound condition: first guess is nearest edge, then other side, then midpoint.
    const tried = [];
    frame.win.matchMedia = () => ({ matches: false });

    main.se.setScope('mq:(min-width: 600px) and (max-width: 900px) and (orientation: portrait)');
    const ch = new MessageChannel();
    cleanups.push(() => { ch.port1.close(); ch.port2.close(); });

    const opened = main.se.showAtThisWidth({
      port: ch.port1,
      verifyWindow: frame.win,
      setWidth: (w) => tried.push(w),
    });

    expect(opened).toBe(false);
    // Nearest edge to 1024 is 899, then other side 600, then midpoint 750.
    expect(tried).toEqual([899, 600, 750]);
    expect(main.fs.getMainSession()).toBeNull();
    expect(main.toasts()).toContain(
      "This condition is not true at any width agnt can set (orientation: portrait?); edit it at the page's own width"
    );

    // Now make the midpoint succeed: session opens at midpoint width.
    const tried2 = [];
    let currentW = 0;
    frame.win.matchMedia = () => ({ matches: currentW === 750 });
    const ch2 = new MessageChannel();
    cleanups.push(() => { ch2.port1.close(); ch2.port2.close(); });

    const opened2 = main.se.showAtThisWidth({
      port: ch2.port1,
      verifyWindow: frame.win,
      setWidth: (w) => { currentW = w; tried2.push(w); },
      watchdogMs: 0,
    });
    expect(opened2).toBe(true);
    expect(tried2).toEqual([899, 600, 750]);
    expect(main.fs.getMainSession().width).toBe(750);
  });
});

describe('Responsive selection', () => {
  it('resolves each member, previews both, and groups a commit through undo, redo and Attach', async () => {
    const { main, frame } = await setupPair({ multi: true, configure(t) {
      t.win.eval(shipped('style-editor-ext-widths.js'));
    } });
    expect(frame.se.getSelection().map(e => e.id)).toEqual(['a', 'b']);
    frame.se.editProperty('padding', '21px');
    await flush(40);
    expect(main.fs.getHistory()).toHaveLength(1);
    expect(frame.scopedCss().match(/padding: 21px/g)).toHaveLength(2);
    for (const id of ['a', 'b']) expect(main.se.getChanges(main.el(id))[0]).toMatchObject({
      property: 'padding', current: '21px', seenAt: 766, widths: 'below 768px',
    });
    expect(main.panel().querySelector('[data-changed-widths]').textContent).toBe('below 768px');
    frame.fs.sendBarrier('undo');
    await flush(40);
    expect(main.scopedCss()).not.toContain('21px');
    frame.fs.sendBarrier('redo');
    await flush(40);
    frame.fs.sendBarrier('attach');
    await flush(40);
    expect(main.attached).toHaveLength(1);
    const data = main.attached[0].data;
    expect(data.elements.map(el => el.id)).toEqual(['a', 'b']);
    expect(data.changes[0].seenAt).toBe(766);
    const rt = await loadIndicator();
    cleanups.push(() => rt.close());
    expect(rt.ind.formatStyleEdit(data).match(/widths: below 768px/g)).toHaveLength(1);
  });

  it('refuses the entire selection with the mismatch count', async () => {
    const { main, frame } = await setupPair({ multi: true, frameHtml: FRAME_HTML.replace('id="b"', 'id="other"') });
    expect(frame.toasts()).toContain('1 of 2');
    expect(frame.fs.commitEdit('padding', '18px')).toBeNull();
    expect(main.fs.getHistory()).toHaveLength(0);
  });

  it('sorts width edges, marks the current range and compares actual declarations', async () => {
    const t = bootRuntime(MAIN_HTML.replace('</style>', `
      @media (min-width: 1024px) { .card { padding: 30px; } }
      @media (640px <= width < 1024px) { #a { padding: 16px; } }
      </style>`), {innerWidth: 800});
    t.win.eval(shipped('style-editor-ext-widths.js'));
    const api = await t.se._loadExtension('widths');
    for (const [query, expected] of [
      ['(width < 640px)', 'below 640px'],
      ['(max-width: 639px)', 'below 640px'], ['(640px <= width < 1024px)', '640–1023px'],
      ['(1024px > width >= 640px)', '640–1023px'],
      ['(min-width: 640px) and (max-width: 1023px)', '640–1023px'],
    ]) expect(api.parse(query).text).toBe(expected);
    expect(api.parse('(orientation: landscape) and (width > 100px)')).toBeNull();
    t.se.open(t.el('a'));
    const ranges = api.ranges(t.el('a'), 'padding');
    expect(ranges.map(r => r.lo)).toEqual([0,640,768,1024]);
    expect(ranges.map(r => r.value)).toEqual(['4px','16px','16px','30px']);
    expect(api.ranges(t.el('a'), 'color').every(r => r.source === 'Base')).toBe(true);
    const current = t.panel().querySelector('[data-width-ladder] [aria-current]');
    expect(current.textContent).toContain('800px');
    expect(current.style.background).toContain('238, 242, 255');
    current.click();
    t.se.editProperty('padding', '18px');
    expect(t.se.getChanges()[0].widths).toBe('640–1023px');
    expect(t.panel().querySelector('[data-width-ladder] [aria-current]').textContent).toContain('16px → 18px');
    t.se.setScope('base');
    t.se.editProperty('padding', '12px');
    expect(t.se.getChanges().find(ch => ch.scope === 'inline').overriddenAt).toContain('1024px and up by @media (min-width: 1024px)');
    // A click anywhere in a row, even on a control whose container stops
    // propagation, moves the ladder to that row's property.
    const row = t.panel().querySelector('[data-property-row="color"]');
    const control = row.querySelector('input, button, select');
    control.addEventListener('click', e => e.stopPropagation());
    control.click();
    await wait();
    expect(t.panel().querySelector('[data-width-ladder]').textContent).toContain('color');
  });
});

it.each(['rule', 'selector'])('keeps the %s target when editing at a breakpoint', async kind => {
  const { main, frame } = await setupPair({ multi: true, configure(t) {
    t.win.matchMedia = () => ({ matches: false });
    t.panel().querySelector('[data-scope-picker]').click();
    if (kind === 'rule') t.panel().querySelector('[data-target-kind="rule"]').click();
    else {
      const input = t.panel().querySelector('[data-target-selector]');
      input.value = 'div.card';
      input.dispatchEvent(new t.win.KeyboardEvent('keydown', { key: 'Enter' }));
    }
  } });
  frame.panel().querySelector('[data-scope-picker]').click();
  expect(frame.panel().querySelector('[data-target-selector]').disabled).toBe(true);
  expect(frame.panel().querySelector('[data-scope-choice=":hover"]').disabled).toBe(false);
  frame.panel().querySelector('[data-target-popover] [data-popover-close]').click();
  frame.se.editProperty('padding', '25px');
  await flush(60);
  expect(main.fs.getHistory(), main.toasts() + frame.toasts()).toHaveLength(1);
  expect(main.fs.getHistory()[0].isRuleEdit).toBe(true);
  expect(main.se.getChanges(main.el('a'))).toHaveLength(0);
  frame.fs.sendBarrier('undo');
  await flush(60);
  expect(main.fs.getHistory()).toHaveLength(0);
  frame.fs.sendBarrier('redo');
  await flush(60);
  frame.fs.sendBarrier('attach');
  await flush(60);
  expect(main.attached[0].type).toBe(kind === 'rule' ? 'style-rule-edit' : 'style-new-rule');
  const data = main.attached[0].data;
  expect((data.changes || data.declarations)[0]).toMatchObject({
    scope: '@media (max-width: 767px)', current: '25px', seenAt: 766,
  });
});

it('resizes the open frame and edits in the page query selected on the ladder', async () => {
  const html = MAIN_HTML.replace('</style>', '@media (min-width: 900px) { .card { padding: 30px; } }</style>');
  const { main, frame } = await setupPair({ mainHtml: html, frameHtml: html, multi: true, configure(t) {
    t.win.eval(shipped('style-editor-ext-widths.js'));
  } });
  const widths = [];
  main.win.__devtool_responsive = { setWidth(width) { widths.push(width); frame.win.innerWidth = width; } };
  main.panel().querySelector('[data-width-scope="@media (min-width: 900px)"]').click();
  await flush(40);
  expect(widths).toEqual([900]);
  expect(frame.fs.getFrameClient().scopeLabel).toBe('@media (min-width: 900px)');
  frame.se.editProperty('padding', '27px');
  await flush(60);
  expect(main.se.getChanges(main.el('b'))[0]).toMatchObject({ seenAt: 900, widths: '900px and up' });
  expect(main.panel().querySelector('[data-changed-widths]').textContent).toContain('900px and up');
  expect(main.panel().querySelector('[data-property-row="padding"]').textContent).not.toContain('900px and up');
  frame.fs.sendBarrier('reset');
  await flush(40);
  expect(main.fs.getHistory()).toHaveLength(0);
  expect(main.se.getChanges(main.el('b'))).toHaveLength(0);
});

it('keeps intermediate slider positions local and commits the release once', async () => {
  const { main, frame } = await setupPair({ multi: true });
  const slider = frame.panel().querySelector('[data-property-row="padding"] [data-numeric-slider]');
  expect(slider).toBeTruthy();
  for (const px of [11, 19]) {
    slider.value = String(px);
    slider.dispatchEvent(new frame.win.Event('input'));
    await flush(30);
    expect(main.fs.getHistory()).toHaveLength(0);
    expect(frame.scopedCss()).toContain('padding: ' + px + 'px');
  }
  slider.dispatchEvent(new frame.win.Event('change'));
  await flush(50);
  expect(main.fs.getHistory()).toHaveLength(1);
  expect(main.se.getChanges(main.el('b'))[0].current).toBe('19px');
});

it('wraps width chips, resets the property and hides unrelated or pseudo ranges', async () => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', '@media(min-width:900px){#a{color:red}}</style>'));
  const read = t.win.getComputedStyle;
  t.win.getComputedStyle = el => read(el);
  t.win.eval(shipped('style-editor-ext-widths.js'));
  await t.se._loadExtension('widths');
  t.se.open(t.el('a'));
  const bar = t.panel().querySelector('[data-width-ladder]');
  const focus = prop => t.panel().querySelector(`[data-property-row="${prop}"]`).dispatchEvent(new t.win.FocusEvent('focusin', { bubbles:true }));
  focus('width');
  expect(bar.style.display).toBe('none');
  focus('color');
  expect(bar.style.display).toBe('flex');
  expect(bar.firstChild.title).toBe('color');
  expect(bar.firstChild.style.textOverflow).toBe('ellipsis');
  const current = bar.querySelector('[aria-current]');
  expect(current.parentNode.style.flexWrap).toBe('wrap');
  expect(current.style.textOverflow).toBe('ellipsis');
  expect(current.style.height).toBe('auto');
  expect(current.lastChild.style.display).toBe('block');
  expect(current.title).toContain(current.firstChild.textContent);
  expect(current.title).toContain(current.lastChild.textContent);
  t.se.setSelection([t.el('b')]);
  expect(bar.firstChild.title).toBe('padding');
  expect(bar.style.display).toBe('flex');
  t.se.setScope('::before');
  expect(bar.style.display).toBe('none');
  t.se.setScope('base');
  expect(bar.style.display).toBe('flex');
  focus('color');
  expect(bar.style.display).toBe('none');
});

it('names only the base declaration at an active breakpoint and still reports media overrides', async () => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', `
    .card { font-size:16px }
    @media (min-width: 1024px) { .card { font-size:18px; letter-spacing:1px } }
    </style>`), {innerWidth:1440});
  t.win.matchMedia = () => ({matches:true});
  t.win.eval(shipped('style-editor-ext-widths.js'));
  await t.se._loadExtension('widths');
  t.se.open(t.el('a'));
  t.se.editProperty('font-size','20px');
  t.se.editProperty('letter-spacing','2px');
  const changes = t.se.attachChanges().changes;
  expect(changes[0].source).toMatchObject({selector:'.card',value:'16px',media:''});
  expect(changes[1].source.none).toBe(true);
  for (const ch of changes) expect(ch.overriddenAt).toBe('1024px and up by @media (min-width: 1024px)');
});

it.each(['20px','medium'])('measures the initial font once for relative breakpoints (%s)', async size => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', '@media (min-width: 40em){.card{padding:10px}}</style>'));
  const computed = t.win.getComputedStyle;
  let calls = 0;
  t.win.getComputedStyle = node => {
    if (node.style.fontSize !== 'initial') return computed(node);
    calls++;
    return {fontSize:size};
  };
  t.win.eval(shipped('style-editor-ext-widths.js'));
  const api = await t.se._loadExtension('widths');
  for (const unit of ['em','rem']) {
    expect(api.parse('(min-width: 40'+unit+')')?.lo).toBe(size === '20px' ? 800 : undefined);
  }
  expect(api.ranges(t.el('a'),'padding').map(r => r.lo)).toEqual(size === '20px' ? [0,768,800] : []);
  expect(calls).toBe(1);
});

it.each([['640',true,''],['639',false,''],
  ['640',true,'@media print{.card{font-size:12px}} @media (prefers-reduced-motion: reduce){.card{font-size:13px}} @media (orientation: portrait){.card{font-size:11px}}'],
  ['640',false,'@media (min-width: 800px) and (orientation: portrait){.card{font-size:12px}}']])(
  'only reports hidden base with full coverage below %s (hidden %s)', async (edge,hidden,extra) => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', `
    .card { font-size:16px }
    ${extra}
    @media (width < ${edge}px) { .card { font-size:14px } }
    @media (min-width: 640px) { .card { font-size:18px } }
    </style>`), {innerWidth:1440});
  t.win.eval(shipped('style-editor-ext-widths.js'));
  await t.se._loadExtension('widths');
  t.se.open(t.el('a'));
  // jsdom skips media rules in computed styles. Supply the active winner.
  const computed = t.win.getComputedStyle;
  t.win.getComputedStyle = node => {
    const style = computed(node);
    if (node === t.el('a') && !node.style.fontSize) style.fontSize = '18px';
    return style;
  };
  t.se.editProperty('font-size','17px');
  const change = t.se.attachChanges().changes[0];
  expect(change).toMatchObject({source:{value:'16px'},original:'18px'});
  expect(change.matchesSource).toBeFalsy();
  expect(!!change.hiddenBase).toBe(hidden);
  if (extra && !hidden) expect(change.overriddenAt).toBeUndefined();
  expect(change.renderedAt).toBe(extra && !hidden ? '1440px' : '1440px from @media (min-width: 640px)');
});

it('keeps the page font size when switching from a base preview to a breakpoint', () => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', `
    .card { font-size:16px }
    @media (min-width: 1024px) { .card { font-size:18px } }
    </style>`), {innerWidth:1440});
  const el = t.el('a');
  const computed = t.win.getComputedStyle;
  t.win.getComputedStyle = node => {
    const style = computed(node);
    if (node === el && !el.style.fontSize) style.fontSize = '18px';
    return style;
  };
  t.se.open(el);
  t.se.editProperty('font-size','17px');
  expect(el.style.fontSize).toBe('17px');
  t.se.setScope('mq:(min-width: 1024px)');
  t.se.editProperty('font-size','21px');
  const media = t.se.attachChanges().changes[1];
  expect(media).toMatchObject({original:'18px',rendered:'18px',current:'21px'});
  expect(media.renderedAt).toBeUndefined();
});

it('keeps each selected element’s rendered value paired with its first viewport width', () => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', '#b { padding: 10px }</style>'), {innerWidth:1440});
  const a = t.el('a'), b = t.el('b');
  t.se.open(a);
  t.se.setSelection([a,b]);
  t.se.editProperty('padding','17px');
  const elsewhere = () => t.panel().querySelector('[data-changed-elsewhere]');
  expect(elsewhere().hidden).toBe(true);
  t.win.innerWidth = 500;
  t.se.setScope('mq:(max-width: 767px)');
  t.se.editProperty('padding','21px');
  for (const [node,rendered] of [[a,'8px'],[b,'10px']]) {
    expect(t.se.getChanges(node)[1]).toMatchObject({original:'4px',rendered,renderedAt:'1440px'});
  }
  expect(elsewhere().textContent).toBe('2 more on other elements or in other scopes');
  t.se.setSelection([a]);
  expect(t.panel().querySelector('#__devtool-style-attach-btn').textContent).toBe('Attach Changes (4)');
  expect(elsewhere().textContent).toBe('3 more on other elements or in other scopes');
});

it('explains a closed pixel interval in the scope sheet', () => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', '@media (min-width:768px) and (max-width:1023px){.card{color:red}}</style>'));
  t.se.open(t.el('a'));
  t.panel().querySelector('[data-scope-picker]').click();
  expect(t.panel().textContent).toContain('Only from 768px to 1023px');
});

it('reports every winning range even when the same block edits it', async () => {
  const t = bootRuntime(MAIN_HTML.replace('</style>', '.card{font-size:16px} @media (width < 640px){.card{font-size:14px}} @media (min-width: 640px){.card{font-size:18px}}</style>'));
  t.win.eval(shipped('style-editor-ext-widths.js'));
  await t.se._loadExtension('widths');
  t.se.open(t.el('a'));
  t.se.editProperty('font-size','17px');
  t.se.setScope('mq:(width < 640px)');
  t.se.editProperty('font-size','15px');
  t.se.setScope('min:640');
  t.se.editProperty('color','red');
  const base = () => t.se.attachChanges().changes.find(ch => ch.scope === 'inline');
  expect(base().hiddenBase).toBe(true);
  const panel = t.panel();
  expect(panel.querySelector('[data-changed-elsewhere]').textContent).toBe('2 more on other elements or in other scopes');
  panel.querySelector('#__devtool-style-attach-btn').click();
  expect(panel.querySelector('[data-review-status=hidden]').closest('[data-review-row]').textContent).toContain('font-size');
  panel.querySelector('[data-review-cancel]').click();
  const ranges = 'below 640px by @media (width < 640px), 640px and up by @media (min-width: 640px)';
  expect(base().overriddenAt).toBe(ranges);
  t.se.editProperty('font-size','19px');
  expect(base().hiddenBase).toBe(true);
  expect(base().overriddenAt).toBe(ranges);
});
