// @vitest-environment node
// react-renders.js: the free React render tracker. A fake renderer drives the
// DevTools hook with hand-built fiber trees, the way react-dom does
// (hook.inject on load, hook.onCommitFiberRoot after each commit). Every
// detection has a near-miss negative.

import { afterEach, describe, expect, it } from 'vitest';
import { loadModules } from './load-bundle.js';

let rt = null;
afterEach(() => { if (rt) { rt.close(); rt = null; } });

const PERFORMED_WORK = 1;

// boot loads the module with a controllable clock, timer queue, screen and
// core.send. The screen draws a frame for every 1000/fps ms tick() passes.
function boot(opts = {}) {
  const sent = [];
  const timers = [];
  const clock = { t: 1000 };
  const screen = { fps: opts.fps || 60, drawn: 0, callbacks: [] };
  const socket = { open: opts.socketOpen !== false };
  const listeners = {};
  rt = loadModules(opts.modules || ['react-renders'], {
    before: (win) => {
      win.Date.now = () => clock.t;
      win.setTimeout = (fn) => { timers.push(fn); return timers.length; };
      win.requestAnimationFrame = (fn) => { screen.callbacks.push(fn); return screen.callbacks.length; };
      win.__devtool_core = { send: (type, data) => { if (!socket.open) return false; sent.push({ type, data }); return true; } };
      win.addEventListener = (type, fn) => { listeners[type] = fn; };
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  return {
    win, sent, clock, socket,
    hook: () => win.__REACT_DEVTOOLS_GLOBAL_HOOK__,
    report: () => win.__devtool_react.renders(),
    warnings: () => sent.filter((s) => s.type === 'custom_log' && s.data.level === 'warn').map((s) => s.data),
    // A page cannot make a trusted event, so the module's listener gets one.
    input: (type, isTrusted) => listeners[type]({ isTrusted }),
    flushTimers: () => { for (const fn of timers.splice(0)) fn(); },
    tick: (ms) => {
      clock.t += ms;
      screen.drawn += ms * screen.fps / 1000;
      for (; screen.drawn >= 1; screen.drawn--) for (const fn of screen.callbacks.splice(0)) fn();
    },
  };
}

function Row() {}
function Child() {}

// commit builds a root whose single component fiber re-rendered with
// nextProps (previous props prevProps). opts.flags overrides the work flag;
// opts.child adds a child component fiber; opts.staleChild reuses the
// alternate's child (a subtree React skipped).
function commit(hook, prevProps, nextProps, opts = {}) {
  const prevState = opts.prevState || null;
  const alt = { type: opts.type || Row, memoizedProps: prevProps, memoizedState: prevState, child: null, sibling: null };
  const fiber = {
    type: opts.type || Row, memoizedProps: nextProps,
    memoizedState: 'nextState' in opts ? opts.nextState : prevState,
    flags: 'flags' in opts ? opts.flags : PERFORMED_WORK,
    alternate: alt, child: null, sibling: null,
  };
  if (opts.child) {
    const childAlt = { type: Child, memoizedProps: { n: 0 }, memoizedState: null };
    const child = { type: Child, memoizedProps: { n: 1 }, memoizedState: null, flags: PERFORMED_WORK, alternate: childAlt, child: null, sibling: null };
    fiber.child = child;
    alt.child = opts.staleChild ? child : childAlt;
  }
  const hostRoot = { type: null, child: fiber, sibling: null, alternate: { child: null } };
  hook.onCommitFiberRoot(1, { current: hostRoot }, 0, false);
}

// stateHook is one hook that holds state, as React keeps it on a function
// component: a list node with an update queue.
function basicStateReducer() {}
function stateHook(value, next = null) {
  return { memoizedState: value, queue: { lastRenderedReducer: basicStateReducer }, next };
}
const plainHook = (value, next = null) => ({ memoizedState: value, queue: null, next });

// Instance is one mounted component. React keeps two fibers per instance and
// swaps them at each commit, which next() does. render() commits it with its
// children below it.
class Instance {
  constructor(type, fields = {}) {
    this.fiber = { type, tag: 0, memoizedProps: {}, memoizedState: null, flags: PERFORMED_WORK, child: null, sibling: null, alternate: null, ...fields };
    this.children = [];
  }
  next(fields) {
    const prev = this.fiber;
    const wip = prev.alternate || {};
    Object.assign(wip, prev, { memoizedProps: { ...prev.memoizedProps }, child: null, sibling: null }, fields, { alternate: prev });
    prev.alternate = wip;
    this.fiber = wip;
    return wip;
  }
  render(env, fields, childFields = {}) {
    const fiber = this.next(fields);
    for (const c of this.children) {
      const cf = c.next(childFields);
      cf.sibling = fiber.child;
      fiber.child = cf;
    }
    env.hook().onCommitFiberRoot(1, { current: { type: null, child: fiber, sibling: null, alternate: { child: null } } }, 0, false);
  }
}

// repeat renders perSecond times a second for the given seconds.
function repeat(env, perSecond, seconds, render) {
  for (let i = 0; i < perSecond * seconds; i++) {
    env.tick(1000 / perSecond);
    render(i);
  }
}

describe('hook installation', () => {
  it('installs a hook and says absent until a renderer injects', () => {
    const env = boot();
    expect(env.hook()).toBeTruthy();
    expect(env.hook().supportsFiber).toBe(true);
    expect(env.report().react).toBe('absent');
    expect(env.report().reason).toMatch(/no React renderer/);
    env.hook().inject({});
    expect(env.report().react).toBe('present');
  });

  it('wraps an existing hook and still calls its onCommitFiberRoot', () => {
    let theirs = 0;
    const env = boot({
      before: (win) => {
        win.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
          renderers: new Map(), supportsFiber: true,
          inject() { this.renderers.set(1, {}); return 1; },
          onCommitFiberRoot() { theirs++; },
        };
      },
    });
    env.hook().inject({});
    commit(env.hook(), { label: 'a' }, { label: 'b' });
    expect(theirs).toBe(1);
    expect(env.report().react).toBe('present');
    expect(env.report().renders).toBe(1);
  });

  it('says unrecognised, not empty success, for a root without a fiber tree', () => {
    const env = boot();
    env.hook().inject({});
    env.hook().onCommitFiberRoot(1, { notCurrent: true });
    expect(env.report().react).toBe('unrecognised');
    expect(env.report().reason).toMatch(/no current fiber tree/);
  });
});

describe('storm detection', () => {
  const start = (opts) => { const env = boot(opts); env.hook().inject({ bundleType: 1, version: '19.3.1' }); return env; };
  const counter = (i) => ({ memoizedState: stateHook(i) });
  const sameData = () => ({ memoizedState: stateHook([{ id: 1, name: 'a' }]) });

  it('reports a loop that renders faster than the screen draws, once, as a warning', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook(-1) });
    repeat(env, 500, 9, (i) => row.render(env, counter(i)));
    expect(env.warnings()).toHaveLength(1);
    const { message, data } = env.warnings()[0];
    expect(data).toMatchObject({
      kind: 'react_render_storm', component: 'Row', reason: 'faster_than_screen', react_version: '19.3.1',
      trigger: { kind: 'state', detail: 'state hook 1 (useState)', same_value: false },
    });
    expect(data.window_ms).toBeGreaterThanOrEqual(3000);
    expect(data.renders).toBeGreaterThanOrEqual(1400);
    expect(message).toMatch(/^React render storm: <Row> rendered \d+ times in 3\.\d s and goes on\nTrigger: state hook 1 \(useState\) changed\n/);
    expect(env.report().storms).toHaveLength(1);
  });

  it('reports a slower loop that sets the same value again and again', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 40, 5, () => row.render(env, sameData()));
    expect(env.warnings()).toHaveLength(1);
    expect(env.warnings()[0].data).toMatchObject({ reason: 'same_value', trigger: { kind: 'state', same_value: true } });
    expect(env.warnings()[0].message).toMatch(/set to a new object with the same value/);
  });

  it('reports a loop that waits 100 ms for its data', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 9, 6, () => row.render(env, sameData()));
    expect(env.warnings()).toHaveLength(1);
  });

  it('near miss: a clock set ten times a second, whose value changes once a second', () => {
    const env = start();
    const clock = new Instance(Row, { memoizedState: stateHook({ s: -1 }) });
    repeat(env, 10, 8, (i) => clock.render(env, { memoizedState: stateHook({ s: Math.floor(i / 10) }) }));
    expect(env.warnings()).toEqual([]);
  });

  it('near miss: a poll that gets the same data five times a second', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 5, 8, () => row.render(env, sameData()));
    expect(env.warnings()).toEqual([]);
  });

  it.each([60, 144])('near miss: an animation that sets a new value each frame of a %i Hz screen', (fps) => {
    const env = start({ fps });
    const row = new Instance(Row, { memoizedState: stateHook(-1) });
    repeat(env, fps, 8, (i) => row.render(env, counter(i)));
    expect(env.warnings()).toEqual([]);
    expect(env.report().components[0].peak).toBeGreaterThanOrEqual(fps - 1);
  });

  it('near miss: state agnt cannot read counts as changed, and the page is still read', () => {
    const env = start();
    const locked = () => ({ memoizedState: stateHook([{ get id() { throw new Error('revoked'); } }]) });
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 50, 5, () => row.render(env, locked()));
    expect(env.warnings()).toEqual([]);
    expect(env.report().react).toBe('present');
  });

  it('near miss: an animation and a timer that each set a new value once a frame', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook(-1) });
    repeat(env, 125, 8, (i) => row.render(env, counter(i)));
    expect(env.warnings()).toEqual([]);
  });

  it('near miss: typing, one new value per key', () => {
    const env = start();
    const field = new Instance(Row, { memoizedState: stateHook('') });
    repeat(env, 30, 8, (i) => field.render(env, { memoizedState: stateHook('a'.repeat(i)) }));
    expect(env.warnings()).toEqual([]);
  });

  it('near miss: 200 rows of a live list, which render 6000 times a second between them', () => {
    const env = start();
    const list = new Instance(Row, { memoizedState: stateHook(-1) });
    list.children = Array.from({ length: 200 }, () => new Instance(Child, { memoizedProps: { n: 0 } }));
    repeat(env, 30, 5, (i) => list.render(env, counter(i), { memoizedProps: { n: i } }));
    expect(env.report().components.find((c) => c.name === 'Child').renders).toBe(30000);
    expect(env.warnings()).toEqual([]);
  });

  it('near miss: a loop that stops within three seconds', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 100, 2.5, () => row.render(env, sameData()));
    env.tick(5000);
    repeat(env, 100, 2.5, () => row.render(env, sameData()));
    expect(env.warnings()).toEqual([]);
  });

  it('near miss: renders while the user moves the pointer; the same renders without it are a storm', () => {
    const env = start();
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 50, 6, () => { env.input('pointermove', true); row.render(env, sameData()); });
    expect(env.warnings()).toEqual([]);
    // An event the page made itself is not the user's.
    repeat(env, 50, 6, () => { env.input('pointermove', false); row.render(env, sameData()); });
    expect(env.warnings()).toHaveLength(1);
  });

  it('sends the warning when the control socket opens after it', () => {
    const env = start({ socketOpen: false });
    const row = new Instance(Row, { memoizedState: stateHook([]) });
    repeat(env, 50, 5, () => row.render(env, sameData()));
    env.flushTimers();
    expect(env.warnings()).toEqual([]);
    env.socket.open = true;
    env.flushTimers();
    expect(env.warnings()).toHaveLength(1);
  });
});

describe('what triggers a storm', () => {
  function Badge() {}
  class Board {}
  Board.prototype.isReactComponent = {};
  // storm renders inst 500 times a second until it is reported.
  const storm = (inst, fields, childFields) => {
    const env = boot();
    env.hook().inject({ bundleType: 1 });
    repeat(env, 500, 5, (i) => inst.render(env, fields(i), childFields && childFields(i)));
    expect(env.warnings()).toHaveLength(1);
    return env.warnings()[0].data;
  };

  it('names the hook by its place among the hooks that hold state', () => {
    const hooks = (v) => plainHook('ref', stateHook('still', plainHook('memo', stateHook(v))));
    const data = storm(new Instance(Row, { memoizedState: hooks(-1) }), (i) => ({ memoizedState: hooks(i) }));
    expect(data.trigger).toEqual({ kind: 'state', detail: 'state hook 2 (useState)', same_value: false });
  });

  it('names the key of a class component\'s state', () => {
    const data = storm(new Instance(Board, { tag: 1, memoizedState: { a: 1, n: -1 } }), (i) => ({ memoizedState: { a: 1, n: i } }));
    expect(data.trigger).toEqual({ kind: 'state', detail: 'state.n', same_value: false });
  });

  it('warns about the component the storm starts in, and lists the others with their own trigger', () => {
    const cart = { displayName: 'CartContext' };
    const parent = new Instance(Row, { memoizedState: stateHook(-1) });
    const child = new Instance(Child, { memoizedProps: { onPick: function () { return 1; } } });
    const reading = (i) => ({ firstContext: { context: cart, memoizedValue: { i }, next: null } });
    const badge = new Instance(Badge, { dependencies: reading(-1) });
    const env = boot();
    env.hook().inject({ bundleType: 1 });
    repeat(env, 500, 5, (i) => {
      const fiber = parent.next({ memoizedState: stateHook(i) });
      fiber.child = child.next({ memoizedProps: { onPick: function () { return 1; } } });
      fiber.child.sibling = badge.next({ dependencies: reading(i) });
      env.hook().onCommitFiberRoot(1, { current: { type: null, child: fiber, sibling: null, alternate: { child: null } } });
    });
    expect(env.warnings()).toHaveLength(1);
    const { data, message } = env.warnings()[0];
    expect(data.component).toBe('Row');
    const by = Object.fromEntries(data.rerendered.map((r) => [r.component, r.trigger]));
    expect(by.Child).toEqual({ kind: 'props', detail: 'onPick', same_value: true });
    expect(by.Badge).toEqual({ kind: 'context', detail: 'CartContext', same_value: false });
    expect(message).toMatch(/Re-rendered with it: .*<Child> \(props onPick set to a new object with the same value\)/);
  });

  it('says a child with nothing changed rendered because its parent did', () => {
    const parent = new Instance(Row, { memoizedState: stateHook(-1) });
    parent.children = [new Instance(Child)];
    const data = storm(parent, (i) => ({ memoizedState: stateHook(i) }), () => ({}));
    expect(data.rerendered[0].trigger.kind).toBe('parent');
  });

  it('names changed props when the root itself is rendered with new ones', () => {
    const data = storm(new Instance(Row, { memoizedProps: { n: -1 } }), (i) => ({ memoizedProps: { n: i } }));
    expect(data.trigger).toEqual({ kind: 'props', detail: 'n', same_value: false });
  });

  it('says unknown when nothing it can read changed', () => {
    const data = storm(new Instance(Row), () => ({}));
    expect(data.trigger.kind).toBe('unknown');
  });
});

describe('production build', () => {
  it('says its components cannot be read, and reads none', () => {
    const env = boot();
    env.hook().inject({ bundleType: 0, version: '19.3.1' });
    const row = new Instance(Row, { memoizedState: stateHook(-1) });
    repeat(env, 500, 5, (i) => row.render(env, { memoizedState: stateHook(i) }));
    const r = env.report();
    expect(r.react).toBe('production');
    expect(r.reason).toMatch(/production build of React \(19\.3\.1\)/);
    expect(r.commits).toBe(2500);
    expect(r.components).toEqual([]);
    expect(env.sent).toHaveLength(1);
    expect(env.sent[0].data).toMatchObject({ level: 'info', data: { kind: 'react_production_build' } });
  });

  it('near miss: a development build beside it is still read', () => {
    const env = boot();
    env.hook().inject({ bundleType: 0, version: '19.3.1' });
    env.hook().inject({ bundleType: 1, version: '18.3.1' });
    expect(env.report().react).toBe('present');
  });
});

describe('render accounting', () => {
  it('counts an unchanged-props render and names the prop that changed identity only', () => {
    const env = boot();
    env.hook().inject({});
    commit(env.hook(), { label: 'a', onPick: function () { return 1; } }, { label: 'a', onPick: function () { return 1; } });
    const row = env.report().components.find((c) => c.name === 'Row');
    expect(row).toMatchObject({ renders: 1, unchanged: 1 });
    // The storm report carries the unstable prop names.
    const inst = new Instance(Row, { memoizedProps: { onPick: function () { return 1; } } });
    repeat(env, 50, 5, () => inst.render(env, { memoizedProps: { onPick: function () { return 1; } } }));
    expect(env.report().storms[0]).toMatchObject({ unstable_props: ['onPick'], reason: 'same_value' });
  });

  it('near miss: a prop whose value changed is not unchanged', () => {
    const env = boot();
    env.hook().inject({});
    commit(env.hook(), { label: 'a', onPick: function () { return 1; } }, { label: 'b', onPick: function () { return 1; } });
    expect(env.report().components[0]).toMatchObject({ renders: 1, unchanged: 0 });
  });

  it('near miss: a state change is not unchanged', () => {
    const env = boot();
    env.hook().inject({});
    commit(env.hook(), { label: 'a' }, { label: 'a' }, { prevState: stateHook(1), nextState: stateHook(2) });
    expect(env.report().components[0]).toMatchObject({ renders: 1, unchanged: 0 });
  });

  it('a hook React copied without a change is unchanged', () => {
    const env = boot();
    env.hook().inject({});
    commit(env.hook(), { label: 'a' }, { label: 'a' }, { prevState: stateHook(1), nextState: stateHook(1) });
    expect(env.report().components[0]).toMatchObject({ renders: 1, unchanged: 1 });
  });

  it('near miss: a fiber without PerformedWork did not render', () => {
    const env = boot();
    env.hook().inject({});
    commit(env.hook(), { label: 'a' }, { label: 'b' }, { flags: 0 });
    expect(env.report().renders).toBe(0);
  });

  it('enters a re-rendered subtree, but not one React skipped', () => {
    const env = boot();
    env.hook().inject({});
    commit(env.hook(), { label: 'a' }, { label: 'b' }, { child: true });
    expect(env.report().components.map((c) => c.name).sort()).toEqual(['Child', 'Row']);
    env.win.__devtool_react.reset();
    commit(env.hook(), { label: 'a' }, { label: 'b' }, { child: true, staleChild: true });
    expect(env.report().components.map((c) => c.name)).toEqual(['Row']);
  });
});

describe('framework detector', () => {
  it('does not call agnt\'s own hook React until a renderer injects', () => {
    const env = boot({ modules: ['react-renders', 'framework-detector'] });
    const detect = () => { env.win.__devtool_framework.clearCache(); return JSON.stringify(env.win.__devtool_framework.detect()); };
    expect(detect()).not.toMatch(/React/);
    env.hook().inject({});
    expect(detect()).toMatch(/React/);
  });
});
