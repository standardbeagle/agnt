// The activity bus: what agnt has seen the agent do, from the proxy's frames.
window.__devtool_part('ui-kit/activity', ['ui-kit/shared'], function(shared) {
  'use strict';

    // Kinds derived by the kit from frames this page received. Reserved: a
  // surface cannot publish them, so no module can fake agent progress.
  var DERIVED = {
    'message.ack': 'panel_ack frame: the proxy routed a panel message (ref = client_id)',
    'message.read': 'panel_read frame: a proxylog read returned these panel messages (refs = client_ids)',
    'agent.exec': 'execute frame: the agent ran code in a page (proxy exec)',
    'agent.exec.done': 'exec_done frame: the page answered an agent exec and the agent got it',
    'agent.tool': 'tool_event frame: the agent called a tool (call/done/error)',
    'agent.reply': 'toast frame: the agent replied (channel_reply / proxy toast)',
    'agent.presence': 'activity frame: the agent terminal went active/idle',
    'incident.sent': 'agent_loop frame kind=incident: the pipeline routed an incident',
    'incident.pulled': 'agent_loop frame kind=pulled: the agent read incidents'
  };
  // Kinds a surface publishes because it observed them itself.
  var SURFACE = {
    'message.sent': 'the user sent something to the agent (ref = client_id)',
    'check.verified': 'a fresh re-measure on this page passed (ref, measure)',
    'check.failed': 'a fresh re-measure on this page still fails (ref, measure)',
    'incident.verified': 'the page observed the failed operation succeed (ref = fingerprint)'
  };
  var HISTORY_MAX = 50;
  var history = [];
  var subs = [];

  // Frame role through the frames.js adapter only (never re-derived here).
  function frameRole() {
    var c = window.__devtool_context;
    if (c && c.role) return c.role;
    return window.__devtool_role === 'chrome' ? 'chrome' : 'content';
  }

  function emit(kind, detail) {
    var ev = Object.assign({}, detail || {}, { kind: kind, ts: Date.now(), seq: ++shared.seq, frame: frameRole() });
    history.push(ev);
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    subs.slice().forEach(function(s) {
      if (s.kind === '*' || s.kind === kind || (s.prefix && kind.indexOf(s.prefix) === 0)) {
        try { s.fn(ev); } catch (e) { console.error('[DevTool] activity subscriber failed', kind, e); }
      }
    });
    try {
      document.dispatchEvent(new CustomEvent('devtool:activity', { detail: ev }));
    } catch (e) { /* CustomEvent unavailable */ }
    return ev;
  }

  var activity = {
    // on('agent.exec' | 'agent.*' | '*', fn) -> unsubscribe
    on: function(kind, fn) {
      if (typeof fn !== 'function') return function() {};
      var k = String(kind || '*');
      var s = { kind: k, fn: fn, prefix: /\.\*$/.test(k) ? k.slice(0, -1) : '' };
      subs.push(s);
      return function() {
        var i = subs.indexOf(s);
        if (i !== -1) subs.splice(i, 1);
      };
    },
    // publish(kind, detail): surface observations only (see SURFACE).
    publish: function(kind, detail) {
      if (DERIVED[kind]) {
        console.warn('[DevTool] activity: "' + kind + '" is derived from proxy frames and cannot be published');
        return null;
      }
      if (!SURFACE[kind]) {
        console.warn('[DevTool] activity: unknown kind "' + kind + '"');
        return null;
      }
      return emit(kind, detail);
    },
    last: function(kind) {
      for (var i = history.length - 1; i >= 0; i--) {
        if (!kind || history[i].kind === kind) return history[i];
      }
      return null;
    },
    history: function() { return history.slice(); },
    kinds: function() { return { derived: Object.keys(DERIVED), surface: Object.keys(SURFACE) }; }
  };

  return {
    frameRole: frameRole,
    emit: emit,
    activity: activity
  };
});
