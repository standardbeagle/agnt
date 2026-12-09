/**
 * React render tracker (free) — counts component renders per commit through
 * React's DevTools global hook and reports render storms.
 *
 * Basis: __REACT_DEVTOOLS_GLOBAL_HOOK__ is the integration point React
 * publishes for its DevTools: a renderer calls hook.inject(internals) when it
 * loads and hook.onCommitFiberRoot(id, root) after every commit. This module
 * installs a minimal hook when none exists (it runs in <head>, ahead of the
 * app's bundle) and wraps the existing one when the DevTools extension put it
 * there first. The fiber fields it reads (current, child, sibling, alternate,
 * memoizedProps, memoizedState, flags/effectTag, type) are not a versioned
 * API: every read is guarded, and a shape it does not recognise sets status
 * "unrecognised" with the reason — never an empty success.
 *
 * Window API: window.__devtool_react.renders() →
 *   {react: 'present'|'absent'|'unrecognised', reason, commits, renders,
 *    truncatedWalks, storms: [...], components: [{name, renders, unchanged}]}
 *
 * A storm (a component rendering STORM_RENDERS+ times inside STORM_WINDOW_MS)
 * is reported once per component per page load as a custom_log at debug level
 * with data.kind = 'react_render_storm'. Debug keeps it in the traffic log
 * (where the Pro flow report reads it) and below every push threshold.
 *
 * Design: docs/design/2026-12-09-flow-history-pro.md § 4.
 */
(function() {
  'use strict';

  if (window.__devtool_react) return;

  var STORM_RENDERS = 20;
  var STORM_WINDOW_MS = 1000;
  var MAX_FIBERS = 5000;
  var MAX_COMPONENTS = 500;
  // React's PerformedWork fiber flag: set when the component's render
  // function actually ran in this commit (0b1 in React 16 through 19).
  var PERFORMED_WORK = 1;

  var state = {
    react: 'absent',
    reason: 'no React renderer has registered with the DevTools hook on this page (no React, or React loaded before agnt\'s script)',
    commits: 0,
    renders: 0,
    truncatedWalks: 0,
    components: {},   // name -> {renders, unchanged, times: [{t, unchanged, unstable}], peak, reported}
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

  function isPlainObject(v) {
    if (!v || typeof v !== 'object') return false;
    var p = Object.getPrototypeOf(v);
    return p === Object.prototype || p === null || Array.isArray(v);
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

  // compareProps returns {unchanged, unstable[]}: unchanged when every prop is
  // identical or value-equal; unstable lists the value-equal-but-new ones.
  function compareProps(prev, next) {
    var out = { unchanged: true, unstable: [] };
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
        if (prev[k] !== next[k] && !valueEqual(prev[k], next[k])) out.unchanged = false;
        continue;
      }
      if (prev[k] === next[k]) continue;
      if (valueEqual(prev[k], next[k])) out.unstable.push(k);
      else out.unchanged = false;
    }
    return out;
  }

  function componentEntry(name) {
    var c = state.components[name];
    if (c) return c;
    if (state.componentCount >= MAX_COMPONENTS) return null;
    state.componentCount++;
    c = state.components[name] = { renders: 0, unchanged: 0, times: [], peak: 0, reported: false };
    return c;
  }

  function recordRender(name, unchanged, unstable) {
    var c = componentEntry(name);
    state.renders++;
    if (!c) return;
    c.renders++;
    if (unchanged) c.unchanged++;
    var t = now();
    c.times.push({ t: t, unchanged: unchanged, unstable: unstable });
    var cutoff = t - STORM_WINDOW_MS;
    while (c.times.length && c.times[0].t <= cutoff) c.times.shift();
    if (c.times.length > c.peak) {
      c.peak = c.times.length;
      c.peakWindow = c.times.slice();
    }
    if (!c.reported && c.times.length >= STORM_RENDERS) {
      c.reported = true;
      // Report once the window closes, with the peak it reached.
      setTimeout(function() { reportStorm(name, c); }, STORM_WINDOW_MS);
    }
  }

  function reportStorm(name, c) {
    var win = c.peakWindow || c.times;
    var unchanged = 0, unstable = {};
    for (var i = 0; i < win.length; i++) {
      if (win[i].unchanged) unchanged++;
      for (var j = 0; j < win[i].unstable.length; j++) unstable[win[i].unstable[j]] = true;
    }
    var storm = {
      kind: 'react_render_storm',
      component: name,
      renders: c.peak,
      window_ms: STORM_WINDOW_MS,
      unchanged_props: unchanged,
      unstable_props: Object.keys(unstable).sort()
    };
    state.storms.push(storm);
    var core = window.__devtool_core;
    if (core && typeof core.send === 'function') {
      try {
        core.send('custom_log', {
          level: 'debug',
          message: 'React render storm: <' + name + '> rendered ' + storm.renders + ' times in ' + STORM_WINDOW_MS + ' ms',
          data: storm,
          timestamp: now()
        });
      } catch (e) { /* the pull API still has it */ }
    }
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
    var stack = [current];
    var seen = 0;
    while (stack.length) {
      var f = stack.pop();
      if (++seen > MAX_FIBERS) { state.truncatedWalks++; break; }
      var alt = f.alternate;
      var name = (typeof f.type === 'function' || (f.type && typeof f.type === 'object')) ? nameOf(f.type) : null;
      if (name && alt) {
        var flags = typeof f.flags === 'number' ? f.flags : f.effectTag;
        if (typeof flags === 'number' && (flags & PERFORMED_WORK)) {
          var cmp = compareProps(alt.memoizedProps, f.memoizedProps);
          var sameState = alt.memoizedState === f.memoizedState;
          recordRender(name, cmp.unchanged && sameState, cmp.unstable);
        }
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child && (!alt || f.child !== alt.child)) stack.push(f.child);
    }
  }

  function markInjected() {
    if (state.react !== 'unrecognised') {
      state.react = 'present';
      state.reason = '';
    }
  }

  var hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (hook && typeof hook === 'object') {
    // Wrap the existing hook (the React DevTools extension's).
    var origCommit = hook.onCommitFiberRoot;
    hook.onCommitFiberRoot = function(id, root) {
      try { onCommit(root); } catch (e) { unrecognised('fiber walk failed: ' + (e && e.message)); }
      if (typeof origCommit === 'function') return origCommit.apply(this, arguments);
    };
    var origInject = hook.inject;
    if (typeof origInject === 'function') {
      hook.inject = function() {
        markInjected();
        return origInject.apply(this, arguments);
      };
    }
    if (hook.renderers && typeof hook.renderers.size === 'number' && hook.renderers.size > 0) markInjected();
  } else if (!hook) {
    var nextID = 1;
    hook = {
      __agnt: true,
      renderers: new Map(),
      supportsFiber: true,
      inject: function(internals) {
        var id = nextID++;
        this.renderers.set(id, internals);
        markInjected();
        return id;
      },
      onCommitFiberRoot: function(id, root) {
        try { onCommit(root); } catch (e) { unrecognised('fiber walk failed: ' + (e && e.message)); }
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
    STORM_RENDERS: STORM_RENDERS,
    STORM_WINDOW_MS: STORM_WINDOW_MS,
    renders: function() {
      var list = [];
      for (var n in state.components) {
        var c = state.components[n];
        list.push({ name: n, renders: c.renders, unchanged: c.unchanged });
      }
      list.sort(function(a, b) { return b.renders - a.renders; });
      return {
        react: state.react,
        reason: state.reason,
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
    }
  };
})();
