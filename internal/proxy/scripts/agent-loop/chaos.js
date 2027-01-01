// The chaos run: its rules, its figures and ending it.
window.__devtool_part('agent-loop/chaos', [
  'agent-loop/shared', 'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/widgets',
  'agent-loop/incident', 'agent-loop/card-stack', 'agent-loop/hud'
], function(
  shared, settings, loopState, widgets, incident, cardStack, hud
) {
  'use strict';

  var core = window.__devtool_core;

  // ------------------------------------------------------------- chaos HUD

  function swallowedCount() {
    var n = 0;
    for (var i = 0; i < loopState.state.cards.length; i++) {
      if (incident.kindOf(loopState.state.cards[i]) === 'swallowed') n += cardStack.shownCount(loopState.state.cards[i]);
    }
    return n;
  }

  function where(r) {
    return r.url_pattern ? String(r.url_pattern).replace(/^\^/, '').replace(/\$$/, '') : '';
  }

  function secs(ms) { return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms'; }

  function describeRule(r) {
    var w = where(r);
    var on = w ? ' on ' + w : '';
    switch (r.type) {
      case 'http_error': return ((r.error_codes && r.error_codes.length) ? r.error_codes.join('/') : 'HTTP error') + on;
      case 'latency': return '+' + secs(r.min_latency_ms || 0) + (r.max_latency_ms > r.min_latency_ms ? '–' + secs(r.max_latency_ms) : '') + ' latency' + on;
      case 'rate_limit': return '429' + on;
      default: return String(r.type || 'fault').replace(/_/g, ' ') + on;
    }
  }

  function outcomeOf(rule) {
    if (!rule) return 'affected';
    if (rule.type === 'http_error') return '→ ' + ((rule.error_codes && rule.error_codes.length) ? rule.error_codes.join('/') : 'error') + ' injected';
    if (rule.type === 'latency') return 'held +' + secs(rule.min_latency_ms || 0);
    if (rule.type === 'rate_limit') return '→ 429 injected';
    return String(rule.type).replace(/_/g, ' ');
  }

  function hudState() {
    var snap = loopState.state.chaos;
    var rules = (snap && snap.rules) || [];
    if (!rules.length) return null;
    var live = rules.filter(function(r) { return r.enabled !== false; });
    // A rule that has used its max_hits injects nothing more: with only such
    // rules left the HUD says so instead of "Injecting".
    var unspent = live.filter(function(r) { return !(r.max_hits > 0 && (r.applied || 0) >= r.max_hits); });
    var stats = snap.stats || {};
    var hits = stats.affected_count || 0;
    var firing = snap.enabled === true && unspent.length > 0;
    var spent = snap.enabled === true && live.length > 0 && unspent.length === 0;
    // Paused = injection off after this rule set already ran (the engine
    // keeps stats until Clear); staged = rules that never fired.
    var ran = hits > 0 || (stats.total_requests || 0) > 0;
    var recent = (snap.recent || []).slice();
    var newestRule = recent.length && recent[0].rules && recent[0].rules.length ? recent[0].rules[0] : '';
    var lead = null;
    for (var i = 0; i < rules.length; i++) if (rules[i].id === newestRule) lead = rules[i];
    lead = lead || live[0] || rules[0];
    return {
      firing: firing,
      spent: spent,
      armed: !firing && !spent && !ran,
      paused: !firing && !spent && ran,
      mode: firing ? 'firing' : spent ? 'spent' : ran ? 'paused' : 'armed',
      rules: rules.length,
      label: rules.length > 1 ? rules.length + ' rules · ' + describeRule(lead) : describeRule(lead),
      hits: hits,
      swallowed: swallowedCount()
    };
  }

  function hitsText(n) {
    return n === 0 ? 'No matches yet' : widgets.plural(n, 'request', 'requests');
  }

  function chaosAction(action, params, cb) {
    if (!core || typeof core.send !== 'function') {
      if (cb) cb('not connected');
      return;
    }
    var id = 'agentloop-' + (++loopState.state.chaosReq);
    if (cb) {
      loopState.state.pending[id] = cb;
      setTimeout(function() {
        if (loopState.state.pending[id]) {
          delete loopState.state.pending[id];
          cb('no answer from the proxy');
        }
      }, settings.CTL_TIMEOUT_MS);
    }
    core.send('chaos_request', { request_id: id, action: action, params: params || {} });
  }

  var CTL = {
    enable: { pending: 'Starting…', fail: 'Couldn’t start injection' },
    disable: { pending: 'Pausing…', fail: 'Couldn’t pause injection' },
    clear: { pending: 'Ending…', fail: 'Couldn’t end chaos' }
  };

  // control(action): one HUD control at a time; only that control is
  // disabled while pending; a failure restores the last confirmed state and
  // says so with a Retry.
  // onOk runs only after the proxy confirmed the action.
  function control(action, params, onOk) {
    if (loopState.state.ctl) return;
    loopState.state.ctl = { action: action, label: (CTL[action] && CTL[action].pending) || 'Working…' };
    loopState.state.ctlError = '';
    hud.updateHud();
    chaosAction(action, params, function(err) {
      loopState.state.ctl = null;
      if (err) loopState.state.ctlError = ((CTL[action] && CTL[action].fail) || 'Couldn’t change chaos') + ' · ' + err;
      hud.updateHud();
      if (loopState.state.popOpen) hud.renderPop();
      if (!err && onOk) onOk();
    });
  }

  // endChaos: "Chaos ended · rules removed" is claimed only once the proxy
  // confirmed the clear. A failed or unanswered clear keeps the HUD, with
  // the failure, through control()'s error path.
  function endChaos() {
    var snap = loopState.state.chaos;
    if (!snap || !snap.rules || !snap.rules.length || loopState.state.ctl) return;
    var saved = { rules: snap.rules.map(stripRule), enabled: snap.enabled === true };
    control('clear', null, function() {
      clearEndUndo();
      loopState.state.endUndo = saved;
      saved.steps = saved.rules.map(function(r) { return ['add_rule', { rule: r }]; });
      if (saved.enabled) saved.steps.push(['enable', null]);
      saved.timer = setTimeout(clearEndUndo, settings.UNDO_MS);
      hud.renderEndPill();
    });
  }

  function stripRule(r) {
    var o = {};
    Object.keys(r).forEach(function(k) { if (k !== 'applied') o[k] = r[k]; });
    return o;
  }

  // undoEnd restores the ended rule set one request at a time, each waiting
  // for the proxy's answer: the proxy handles every chaos_request in its own
  // goroutine, so requests sent together can apply out of order. A failed
  // or unanswered step stops the restore and says so on the pill, with a
  // Retry that resumes at that step (the HUD may be gone: no rules yet).
  function undoEnd() {
    var u = loopState.state.endUndo;
    if (!u || u.busy || loopState.state.ctl) return;
    clearTimeout(u.timer);
    u.busy = true;
    u.error = '';
    loopState.state.ctl = { action: 'restore', label: 'Restoring…' };
    hud.renderEndPill();
    hud.updateHud();
    (function next() {
      if (loopState.state.endUndo !== u) return;
      if (!u.steps.length) {
        loopState.state.ctl = null;
        clearEndUndo();
        hud.updateHud();
        return;
      }
      var step = u.steps[0];
      chaosAction(step[0], step[1], function(err) {
        if (loopState.state.endUndo !== u) return;
        if (err) {
          loopState.state.ctl = null;
          u.busy = false;
          u.error = 'Couldn’t restore the rules · ' + err;
          u.timer = setTimeout(clearEndUndo, settings.UNDO_MS);
          hud.renderEndPill();
          hud.updateHud();
          return;
        }
        u.steps.shift();
        next();
      });
    })();
  }

  function clearEndUndo() {
    if (loopState.state.endUndo) clearTimeout(loopState.state.endUndo.timer);
    if (loopState.state.endUndo && loopState.state.endUndo.busy && loopState.state.ctl && loopState.state.ctl.action === 'restore') loopState.state.ctl = null;
    loopState.state.endUndo = null;
    if (shared.endPill) shared.endPill.remove();
    shared.endPill = null;
  }

  return {
    describeRule: describeRule,
    outcomeOf: outcomeOf,
    hudState: hudState,
    hitsText: hitsText,
    chaosAction: chaosAction,
    control: control,
    endChaos: endChaos,
    undoEnd: undoEnd
  };
});
