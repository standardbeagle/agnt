/**
 * React render tracker (free) — counts component renders per commit through
 * React's DevTools global hook and reports render storms (re-render loops).
 *
 * Basis: __REACT_DEVTOOLS_GLOBAL_HOOK__ is the integration point React
 * publishes for its DevTools: a renderer calls hook.inject(internals) when it
 * loads and hook.onCommitFiberRoot(id, root) after every commit. This module
 * installs a minimal hook when none exists (it runs in <head>, ahead of the
 * app's bundle) and wraps the existing one when the DevTools extension put it
 * there first. The fiber fields it reads (current, child, sibling, alternate,
 * memoizedProps, memoizedState, dependencies, flags/effectTag, tag, type) are not a versioned
 * API: every read is guarded, and a shape it does not recognise sets status
 * "unrecognised" with the reason — never an empty success.
 *
 * A production build registers with the same hook, but its component names are
 * minified and its hooks carry no kind, so its components are not read: status
 * "production" says so, and one info custom_log per page load
 * (data.kind = 'react_production_build') puts it in the traffic log.
 *
 * Window API: window.__devtool_react.renders() →
 *   {react: 'present'|'absent'|'unrecognised'|'production', reason, version,
 *    commits, renders, truncatedWalks, storms: [...],
 *    components: [{name, renders, unchanged, peak, peak_frames}]}
 *
 * A render storm is one component instance that, for STORM_WINDOWS windows of
 * WINDOW_MS in a row and with no input from the user, either
 *   - renders more than SCREEN_FACTOR times per frame the screen drew
 *     ("faster_than_screen"): nobody can see those renders, or
 *   - renders SAME_VALUE_RENDERS+ times a second while its state is set to a
 *     new object holding the same value ("same_value"): nothing changed.
 * An animation (one render per frame, a new value each time), typing and a
 * live list stay below both. The measured rates: the design note, § 4.
 *
 * Only the component where a storm starts is reported, once per page load, as
 * a custom_log at warn level with data.kind = 'react_render_storm'. The
 * components it re-renders are listed in that record. The incident pipeline
 * turns it into the AI's warning (incident.FromRenderStorm); the Pro flow
 * report reads the same record.
 *
 * Design: docs/design/2026-12-09-flow-history-pro.md § 4.
 */
(function() {
  'use strict';

  if (window.__devtool_react) return;

  var WINDOW_MS = 1000;
  var STORM_WINDOWS = 3;
  var SCREEN_FACTOR = 4;        // several sources may each update once a frame
  var MIN_FPS = 60;             // a hidden or busy page draws fewer frames
  var SAME_VALUE_RENDERS = 20;  // a second
  var SAME_VALUE_SHARE = 0.9;
  var INPUT_QUIET_MS = 500;
  var MAX_FIBERS = 5000;
  var MAX_COMPONENTS = 500;
  var MAX_HOOKS = 200;
  var MAX_COMPARED = 2000;      // parts compared per changed value
  var MAX_RERENDERED = 20;      // components listed below a storm
  var RESEND_MS = 1000;
  // React's PerformedWork fiber flag: set when the component's render
  // function actually ran in this commit (0b1 in React 16 through 19).
  var PERFORMED_WORK = 1;

  var state = {
    react: 'absent',
    reason: 'no React renderer has registered with the DevTools hook on this page (no React, or React loaded before agnt\'s script)',
    commits: 0,
    renders: 0,
    truncatedWalks: 0,
    version: '',
    components: {},   // name -> {renders, unchanged, peak, peakFrames, reported}
    componentCount: 0,
    storms: []
  };

  function now() { return Date.now(); }

  function nameOf(type) {
    if (!type) return null;
    if (typeof type === 'function') return type.displayName || type.name || 'Anonymous';
    if (typeof type === 'object') {
      if (type.displayName) return type.displayName;
      // forwardRef {render}, memo {type}
      if (type.render) return nameOf(type.render);
      if (type.type) return nameOf(type.type);
    }
    return null;
  }

  // componentName names a fiber that runs a component's own render function:
  // function, class, forwardRef and simple memo. A memo wrapper (tag 14) and a
  // context provider carry a type too, but render nothing themselves.
  function componentName(f) {
    if (typeof f.tag === 'number' && f.tag !== 0 && f.tag !== 1 && f.tag !== 11 && f.tag !== 15) return null;
    return (typeof f.type === 'function' || (f.type && typeof f.type === 'object')) ? nameOf(f.type) : null;
  }

  function isPlainObject(v) {
    if (!v || typeof v !== 'object') return false;
    var p = Object.getPrototypeOf(v);
    // Any window's Object.prototype: data can come from another frame.
    return p === null || Object.getPrototypeOf(p) === null || Array.isArray(v);
  }

  // valueEqual: a prop that changed identity but not value — a function with
  // the same source, or a plain object/array whose entries are identical.
  function valueEqual(a, b) {
    if (typeof a === 'function' && typeof b === 'function') {
      try { return String(a) === String(b); } catch (e) { return false; }
    }
    if (isPlainObject(a) && isPlainObject(b) && Array.isArray(a) === Array.isArray(b)) {
      var ka = Object.keys(a), kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      for (var i = 0; i < ka.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(b, ka[i]) || a[ka[i]] !== b[ka[i]]) return false;
      }
      return true;
    }
    return false;
  }

  // compareProps returns {unchanged, unstable[], changed[]}: unchanged when
  // every prop is identical or value-equal; unstable lists the
  // value-equal-but-new ones, changed the others.
  function compareProps(prev, next) {
    var out = { unchanged: true, unstable: [], changed: [] };
    if (prev === next) return out;
    if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') {
      out.unchanged = false;
      return out;
    }
    var keys = Object.keys(next);
    if (keys.length !== Object.keys(prev).length) out.unchanged = false;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === 'children') {
        if (prev[k] !== next[k] && !valueEqual(prev[k], next[k])) { out.unchanged = false; out.changed.push(k); }
        continue;
      }
      if (prev[k] === next[k]) continue;
      if (valueEqual(prev[k], next[k])) out.unstable.push(k);
      else { out.unchanged = false; out.changed.push(k); }
    }
    return out;
  }

  // sameValue: a and b hold the same data, compared in depth. Functions,
  // class instances and React elements count as different, and so does a value
  // too large to compare, or whose getter throws: "same" is claimed only when
  // seen.
  function sameValue(a, b) {
    try { return sameParts(a, b, { left: MAX_COMPARED }); } catch (e) { return false; }
  }

  function sameParts(a, b, budget) {
    if (Object.is(a, b)) return true;
    if (--budget.left < 0) return false;
    if (!isPlainObject(a) || !isPlainObject(b) || Array.isArray(a) !== Array.isArray(b)) return false;
    if (a.$$typeof || b.$$typeof) return false;
    var ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[i]) || !sameParts(a[ka[i]], b[ka[i]], budget)) return false;
    }
    return true;
  }

  function hookKind(queue) {
    if (typeof queue.getSnapshot === 'function') return 'useSyncExternalStore';
    var r = queue.lastRenderedReducer;
    return r && String(r.name).indexOf('basicStateReducer') === 0 ? 'useState' : 'useReducer';
  }

  // changedState returns what changed in a component's own state since its
  // previous render, {kind, detail, same}, or null. A function component keeps
  // its hooks as a linked list on memoizedState; those that hold state have an
  // update queue. They are numbered in call order, custom hooks' included.
  function changedState(prev, next) {
    var a = prev.memoizedState, b = next.memoizedState;
    if (a === b || !a || !b) return null;
    var names = [], same = true, i;
    if (next.tag === 1 || (next.type.prototype && next.type.prototype.isReactComponent)) {
      var keys = Object.keys(b);
      for (i = 0; i < keys.length; i++) {
        if (Object.is(a[keys[i]], b[keys[i]])) continue;
        names.push('state.' + keys[i]);
        same = same && sameValue(a[keys[i]], b[keys[i]]);
      }
      if (!names.length) names.push('state');
    } else {
      var n = 0;
      for (i = 0; a && b && i < MAX_HOOKS; i++, a = a.next, b = b.next) {
        if (!b.queue || typeof b.queue !== 'object') continue;
        n++;
        if (Object.is(a.memoizedState, b.memoizedState)) continue;
        names.push('state hook ' + n + ' (' + hookKind(b.queue) + ')');
        same = same && sameValue(a.memoizedState, b.memoizedState);
      }
      if (!names.length) return null;
    }
    return { kind: 'state', detail: names.join(', '), same: same };
  }

  function changedContext(prev, next) {
    var a = prev.dependencies && prev.dependencies.firstContext;
    var b = next.dependencies && next.dependencies.firstContext;
    var names = [], same = true;
    for (var i = 0; a && b && i < MAX_HOOKS; i++, a = a.next, b = b.next) {
      if (a.context !== b.context || Object.is(a.memoizedValue, b.memoizedValue)) continue;
      names.push((b.context && b.context.displayName) || 'without a displayName');
      same = same && sameValue(a.memoizedValue, b.memoizedValue);
    }
    return names.length ? { kind: 'context', detail: names.join(', '), same: same } : null;
  }

  function changedProps(cmp) {
    if (cmp.changed.length) return { kind: 'props', detail: cmp.changed.join(', '), same: false };
    if (cmp.unstable.length) return { kind: 'props', detail: cmp.unstable.join(', '), same: true };
    return null;
  }

  function componentEntry(name) {
    var c = state.components[name];
    if (c) return c;
    if (state.componentCount >= MAX_COMPONENTS) return null;
    state.componentCount++;
    c = state.components[name] = { renders: 0, unchanged: 0, peak: 0, peakFrames: 0, reported: false };
    return c;
  }

  // The frames the screen draws, counted only while something renders at
  // least as often as a slow screen does.
  var frames = { count: 0, running: false, wanted: 0 };
  function countFrames(t) {
    frames.wanted = t;
    if (frames.running || typeof window.requestAnimationFrame !== 'function') return;
    frames.running = true;
    window.requestAnimationFrame(function frame() {
      frames.count++;
      if (now() - frames.wanted > 2 * WINDOW_MS) { frames.running = false; return; }
      window.requestAnimationFrame(frame);
    });
  }

  // While the user types, drags or scrolls, a page may render as often as it
  // likes. A scroll event is not listed: a page can cause it itself.
  var lastInput = -Infinity;
  ['pointerdown', 'pointermove', 'wheel', 'touchmove', 'keydown', 'input'].forEach(function(type) {
    window.addEventListener(type, function(e) { if (e.isTrusted) lastInput = now(); }, { capture: true, passive: true });
  });

  // instances: fiber -> the candidate of one mounted component. React keeps
  // two fibers per instance and swaps them, so both lead to the same one.
  // {name, win, run, windows}: win counts the current window, run everything
  // since the first of the consecutive stormy windows.
  var instances = new WeakMap();

  function newCount(t) {
    return { start: t, renders: 0, same: 0, unchanged: 0, frames: frames.count, measured: frames.running,
      triggers: {}, unstable: {}, rerendered: {}, rerenderedCount: 0 };
  }

  function tally(triggers, cause) {
    var key = cause.kind + '|' + cause.detail + '|' + cause.same;
    var entry = triggers[key] || (triggers[key] = { kind: cause.kind, detail: cause.detail, same: cause.same, renders: 0 });
    entry.renders++;
  }

  function mostFrequent(triggers) {
    var best = null;
    for (var k in triggers) if (!best || triggers[k].renders > best.renders) best = triggers[k];
    return best && { kind: best.kind, detail: best.detail, same_value: best.same };
  }

  // stormReason judges one finished window, or returns ''.
  function stormReason(win, ms, t) {
    if (t - lastInput < ms + INPUT_QUIET_MS) return '';
    var perSecond = win.renders * 1000 / ms;
    var fps = win.measured ? Math.max(MIN_FPS, (frames.count - win.frames) * 1000 / ms) : Infinity;
    if (perSecond > SCREEN_FACTOR * fps) return 'faster_than_screen';
    if (perSecond >= SAME_VALUE_RENDERS && win.same >= SAME_VALUE_SHARE * win.renders) return 'same_value';
    return '';
  }

  // closeWindow judges inst's window when it is over and starts the next.
  function closeWindow(inst, c, t) {
    var win = inst.win, ms = win ? t - win.start : 0;
    if (win && ms < WINDOW_MS) return;
    if (win && c && win.renders > c.peak) {
      c.peak = win.renders;
      c.peakFrames = win.measured ? frames.count - win.frames : 0;
    }
    // A pause as long as a window ends the run: a loop does not pause.
    var reason = win && ms < 2 * WINDOW_MS ? stormReason(win, ms, t) : '';
    inst.windows = reason ? inst.windows + 1 : 0;
    if (inst.windows >= STORM_WINDOWS && c && !c.reported) {
      c.reported = true;
      reportStorm(inst, reason, t);
    }
    if (!reason) inst.run = newCount(t);
    inst.win = newCount(t);
  }

  // recordRender counts one render of the component at f and returns the
  // candidate its own re-rendered children belong to. A render starts at f
  // when f's own state changed or nothing above it rendered.
  function recordRender(f, alt, name, above, t) {
    var cmp = compareProps(alt.memoizedProps, f.memoizedProps);
    var own = changedState(alt, f);
    var context = changedContext(alt, f);
    var unchanged = cmp.unchanged && !own && !context;
    state.renders++;
    var c = componentEntry(name);
    if (c) {
      c.renders++;
      if (unchanged) c.unchanged++;
    }
    var cause = own || context || changedProps(cmp);

    if (above && !own) {
      var run = above.run;
      var r = run.rerendered[name];
      if (!r && run.rerenderedCount < MAX_RERENDERED) {
        run.rerenderedCount++;
        r = run.rerendered[name] = { renders: 0, triggers: {} };
      }
      if (r) {
        r.renders++;
        tally(r.triggers, cause || { kind: 'parent', detail: '', same: true });
      }
      return above;
    }

    var inst = instances.get(f) || instances.get(alt);
    if (!inst) inst = { name: name, win: null, run: null, windows: 0 };
    instances.set(f, inst);
    closeWindow(inst, c, t);
    cause = cause || { kind: 'unknown', detail: '', same: false };
    [inst.win, inst.run].forEach(function(count) {
      count.renders++;
      if (cause.same) count.same++;
      if (unchanged) count.unchanged++;
    });
    tally(inst.run.triggers, cause);
    for (var i = 0; i < cmp.unstable.length; i++) inst.run.unstable[cmp.unstable[i]] = true;
    if (inst.win.renders >= MIN_FPS) countFrames(t);
    return inst;
  }

  function describe(trigger) {
    var same = trigger.same_value ? ' set to a new object with the same value' : ' changed';
    switch (trigger.kind) {
      case 'state': return trigger.detail + same;
      case 'context': return 'context ' + trigger.detail + same;
      case 'props': return 'props ' + trigger.detail + same;
      case 'parent': return 'its parent rendered';
      default: return 'unknown (no changed state, props or context; a forced update does that)';
    }
  }

  function reportStorm(inst, reason, t) {
    var run = inst.run, ms = t - run.start, rerendered = [];
    for (var n in run.rerendered) {
      rerendered.push({ component: n, renders: run.rerendered[n].renders, trigger: mostFrequent(run.rerendered[n].triggers) });
    }
    rerendered.sort(function(a, b) { return b.renders - a.renders; });
    var storm = {
      kind: 'react_render_storm',
      component: inst.name,
      renders: run.renders,
      window_ms: ms,
      reason: reason,
      trigger: mostFrequent(run.triggers),
      unchanged_props: run.unchanged,
      unstable_props: Object.keys(run.unstable).sort(),
      rerendered: rerendered,
      react_version: state.version
    };
    state.storms.push(storm);
    var lines = [
      'React render storm: <' + inst.name + '> rendered ' + run.renders + ' times in ' + (ms / 1000).toFixed(1) + ' s and goes on',
      'Trigger: ' + describe(storm.trigger)
    ];
    if (rerendered.length) {
      lines.push('Re-rendered with it: ' + rerendered.slice(0, 5).map(function(r) {
        return '<' + r.component + '> (' + describe(r.trigger) + ')';
      }).join(', ') + (rerendered.length > 5 ? ' and others' : ''));
    }
    lines.push(reason === 'same_value'
      ? 'Nothing it shows changed, and nobody touched the page.'
      : 'That is more often than the screen draws, and nobody touched the page.');
    deliver({ level: 'warn', message: lines.join('\n'), data: storm, timestamp: now() });
  }

  // deliver sends a custom_log, again until the control socket takes it.
  function deliver(entry) {
    var core = window.__devtool_core;
    if (core && typeof core.send === 'function' && core.send('custom_log', entry)) return;
    setTimeout(function() { deliver(entry); }, RESEND_MS);
  }

  function unrecognised(reason) {
    state.react = 'unrecognised';
    state.reason = reason;
  }

  // onCommit walks the committed tree. A subtree React skipped keeps its old
  // child fibers (fiber.child === fiber.alternate.child); it is not entered,
  // so a stale fiber's flags are never read as this commit's work.
  function onCommit(root) {
    var current = root && root.current;
    if (!current || typeof current !== 'object' || !('child' in current)) {
      unrecognised('commit root has no current fiber tree (React changed the hook shape)');
      return;
    }
    state.commits++;
    var t = now();
    // Each entry carries the storm candidate its nearest rendered ancestor
    // belongs to: a component re-rendered from above is counted there.
    var stack = [{ f: current, above: null }];
    var seen = 0;
    while (stack.length) {
      var e = stack.pop(), f = e.f, below = e.above;
      if (++seen > MAX_FIBERS) { state.truncatedWalks++; break; }
      var alt = f.alternate;
      var name = alt && componentName(f);
      if (name) {
        var flags = typeof f.flags === 'number' ? f.flags : f.effectTag;
        if (typeof flags === 'number' && (flags & PERFORMED_WORK)) below = recordRender(f, alt, name, e.above, t);
      }
      if (f.sibling) stack.push({ f: f.sibling, above: e.above });
      if (f.child && (!alt || f.child !== alt.child)) stack.push({ f: f.child, above: below });
    }
  }

  var production = {};  // renderer id -> true

  // rendererRegistered notes a renderer React announced to the hook. React
  // gives bundleType 0 for a production build and 1 for a development one.
  function rendererRegistered(id, internals) {
    if (internals && typeof internals.version === 'string') state.version = internals.version;
    if (internals && internals.bundleType === 0) {
      production[id] = true;
      if (state.react !== 'absent') return;
      state.react = 'production';
      state.reason = 'this page runs a production build of React' + (state.version ? ' (' + state.version + ')' : '') +
        ': component names are minified, so agnt cannot tell which component re-renders. Run the development build to have render storms reported';
      deliver({
        level: 'info',
        message: 'React render tracker: ' + state.reason,
        data: { kind: 'react_production_build', react_version: state.version },
        timestamp: now()
      });
      return;
    }
    if (state.react !== 'unrecognised') {
      state.react = 'present';
      state.reason = '';
    }
  }

  function committed(id, root) {
    if (production[id]) { state.commits++; return; }
    try { onCommit(root); } catch (e) { unrecognised('fiber walk failed: ' + (e && e.message)); }
  }

  var hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (hook && typeof hook === 'object') {
    // Wrap the existing hook (the React DevTools extension's).
    var origCommit = hook.onCommitFiberRoot;
    hook.onCommitFiberRoot = function(id, root) {
      committed(id, root);
      if (typeof origCommit === 'function') return origCommit.apply(this, arguments);
    };
    var origInject = hook.inject;
    if (typeof origInject === 'function') {
      hook.inject = function(internals) {
        var id = origInject.apply(this, arguments);
        rendererRegistered(id, internals);
        return id;
      };
    }
    if (hook.renderers && typeof hook.renderers.forEach === 'function') {
      hook.renderers.forEach(function(internals, id) { rendererRegistered(id, internals); });
    }
  } else if (!hook) {
    var nextID = 1;
    hook = {
      __agnt: true,
      renderers: new Map(),
      supportsFiber: true,
      inject: function(internals) {
        var id = nextID++;
        this.renderers.set(id, internals);
        rendererRegistered(id, internals);
        return id;
      },
      onCommitFiberRoot: function(id, root) {
        committed(id, root);
      },
      onCommitFiberUnmount: function() {},
      onPostCommitFiberRoot: function() {},
      onScheduleFiberRoot: function() {},
      setStrictMode: function() {},
      checkDCE: function() {},
      on: function() {}, off: function() {}, emit: function() {}, sub: function() { return function() {}; }
    };
    try {
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
    } catch (e) {
      unrecognised('could not install the DevTools hook: ' + (e && e.message));
    }
  } else {
    unrecognised('__REACT_DEVTOOLS_GLOBAL_HOOK__ is not an object');
  }

  window.__devtool_react = {
    renders: function() {
      var list = [];
      for (var n in state.components) {
        var c = state.components[n];
        list.push({ name: n, renders: c.renders, unchanged: c.unchanged, peak: c.peak, peak_frames: c.peakFrames });
      }
      list.sort(function(a, b) { return b.renders - a.renders; });
      return {
        react: state.react,
        reason: state.reason,
        version: state.version,
        commits: state.commits,
        renders: state.renders,
        truncatedWalks: state.truncatedWalks,
        componentsCapped: state.componentCount >= MAX_COMPONENTS,
        storms: state.storms.slice(),
        components: list.slice(0, 50)
      };
    },
    reset: function() {
      state.commits = 0;
      state.renders = 0;
      state.truncatedWalks = 0;
      state.components = {};
      state.componentCount = 0;
      state.storms = [];
      instances = new WeakMap();
    }
  };
})();
