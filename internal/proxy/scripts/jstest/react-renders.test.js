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

// boot loads the module with a controllable clock, timer queue and core.send.
function boot(opts = {}) {
  const sent = [];
  const timers = [];
  const clock = { t: 1000 };
  rt = loadModules(opts.modules || ['react-renders'], {
    before: (win) => {
      win.Date.now = () => clock.t;
      win.setTimeout = (fn) => { timers.push(fn); return timers.length; };
      win.__devtool_core = { send: (type, data) => { sent.push({ type, data }); return true; } };
      if (opts.before) opts.before(win);
    },
  });
  expect(rt.errors).toEqual({});
  const win = rt.window;
  return {
    win, sent, clock,
    hook: () => win.__REACT_DEVTOOLS_GLOBAL_HOOK__,
    report: () => win.__devtool_react.renders(),
    flushTimers: () => { while (timers.length) timers.shift()(); },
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

function renderN(env, n, step = 10) {
  for (let i = 0; i < n; i++) {
    env.clock.t += step;
    commit(env.hook(), { label: 'a', i }, { label: 'a', i: i + 1 });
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
  it('reports a component rendering 20 times inside one second, once, at debug level', () => {
    const env = boot();
    env.hook().inject({});
    renderN(env, 25);
    env.flushTimers();
    const storms = env.report().storms;
    expect(storms).toHaveLength(1);
    expect(storms[0]).toMatchObject({ kind: 'react_render_storm', component: 'Row', renders: 25, window_ms: 1000 });
    const logs = env.sent.filter((s) => s.type === 'custom_log');
    expect(logs).toHaveLength(1);
    expect(logs[0].data.level).toBe('debug');
    expect(logs[0].data.data.kind).toBe('react_render_storm');
  });

  it('near miss: 19 renders inside the window is no storm', () => {
    const env = boot();
    env.hook().inject({});
    renderN(env, 19);
    env.flushTimers();
    expect(env.report().storms).toHaveLength(0);
    expect(env.report().renders).toBe(19);
  });

  it('near miss: 30 renders spread over 3 seconds is no storm', () => {
    const env = boot();
    env.hook().inject({});
    renderN(env, 30, 100);
    env.flushTimers();
    expect(env.report().storms).toHaveLength(0);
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
    renderUnchanged(env, 20);
    env.flushTimers();
    expect(env.report().storms[0].unstable_props).toEqual(['onPick']);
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
    commit(env.hook(), { label: 'a' }, { label: 'a' }, { prevState: { s: 1 }, nextState: { s: 2 } });
    expect(env.report().components[0]).toMatchObject({ renders: 1, unchanged: 0 });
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

function renderUnchanged(env, n) {
  for (let i = 0; i < n; i++) {
    env.clock.t += 10;
    commit(env.hook(), { label: 'a', onPick: function () { return 1; } }, { label: 'a', onPick: function () { return 1; } });
  }
}
