// In-page agent-loop feedback: what agnt caught, and what happened next.
//
// Two surfaces, both driven only by real pipeline/proxy events and by what the
// page itself observes:
//
//   1. Incident cards (bottom-right). The daemon pushes an `agent_loop` frame
//      each time the incident pinger emits for this proxy (the same coalesced,
//      flow-gated ping the agent receives), and again when the session's inbox
//      is read. A card names the failed operation and the cause, and carries
//      ONE handoff: the kit stepper (Sent · Received · Working · Verified),
//      advanced only on observed events:
//        Sent / Held / Saved   the ping's delivery (agent_loop kind=incident)
//        Received              a read of the inbox returned it (kind=pulled)
//        Working               the agent acted on the page after reading it
//                              (agent.exec / agent.tool on the activity bus)
//        Verified              the page saw the same request succeed (HTTP),
//                              or saw the page report the injected failure it
//                              used to swallow (chaos), or the daemon retired
//                              a build failure on a clean build (agent_loop
//                              kind=resolved: the build tool's own success
//                              line, or the dev server serving the failing
//                              source without an error)
//      The verified moment transforms the same card in place: the original
//      500 stays as history and the observed 201 appears beside it, the
//      accent wipes to green, the last node draws its check, and the evidence
//      line says when and where it was observed. It holds, pausable on hover,
//      then folds away; the incident stays in incidents() (the panel's list).
//
//   2. Chaos HUD (a pill that stays clear of the host's nav and controls),
//      from the proxy's `chaos_state` pushes: hidden with no rules; "Ready ·
//      not injecting" (dashed, with a real Start injection button) when rules
//      are staged; "Injecting" with a live request count and Pause; "Paused ·
//      rules kept" with Resume. Its popover lists every rule (toggle, hits,
//      remove), presets and the hit log. Controls act on the engine through the
//      same chaos_request message the indicator's Chaos tab uses, and show only
//      confirmed state: a pending control is disabled, a failure restores the
//      last confirmed state and says so.
//
// Nothing here talks to the agent: the incident pipeline is the only agent
// alert path, and these cards are a read-out of it.
//
// Chrome-only module (the shell owns page chrome); a standalone, unwrapped
// page runs it too. Built on the ui-kit (tokens, material, stepper, buttons,
// icons, safe insets) and the activity bus.
window.__devtool_part('agent-loop', [
  'agent-loop/loop-state', 'agent-loop/incident', 'agent-loop/incident-card', 'agent-loop/card-stack',
  'agent-loop/incident-events', 'agent-loop/verify', 'agent-loop/chaos', 'agent-loop/hud-place',
  'agent-loop/hud'
], function(
  loopState, incident, incidentCard, cardStack, incidentEvents, verify, chaos, hudPlace, hud
) {
  'use strict';

  var core = window.__devtool_core;
  var bus = window.__devtool_activity;

  // keyOf(button): a stable identity for a popover control across re-renders.
  function keyOf(node) {
    var row = node.closest && node.closest('[data-rule]');
    var what = node.classList && node.classList.contains('__dtal-switch') ? 'switch' : (node.getAttribute('aria-label') || node.textContent);
    return (row ? row.getAttribute('data-rule') : '') + '|' + what;
  }

  // ------------------------------------------------------------- wiring

  function handle(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'agent_loop') {
      var p = msg.payload || {};
      if (p.kind === 'incident') incidentEvents.onIncident(p);
      else if (p.kind === 'pulled') incidentEvents.onPulled(p);
      else if (p.kind === 'resolved') incidentEvents.onResolved(p);
    } else if (msg.type === 'chaos_state') {
      loopState.state.chaos = msg.payload || null;
      hud.updateHud();
    } else if (msg.type === 'chaos_response' && typeof msg.request_id === 'string' && msg.request_id.indexOf('agentloop-') === 0) {
      var cb = loopState.state.pending[msg.request_id];
      delete loopState.state.pending[msg.request_id];
      if (msg.result && !msg.error) loopState.state.chaos = msg.result;
      if (cb) cb(msg.error || null);
      else hud.updateHud();
    }
  }

  if (core && typeof core.onMessage === 'function') core.onMessage(handle);
  // A page opened while chaos is already armed learns it on connect.
  if (core && typeof core.onConnected === 'function') {
    core.onConnected(function(connected) { if (connected) chaos.chaosAction('status'); });
  }
  if (bus && typeof bus.on === 'function') {
    bus.on('agent.exec', incidentEvents.onAgentAction);
    bus.on('agent.tool', function(ev) { if (ev.action === 'call') incidentEvents.onAgentAction(ev); });
  }
  document.addEventListener('devtool:mode', function(e) {
    loopState.state.modeOpen = !!(e.detail && e.detail.open);
    hudPlace.placeHud();
  });
  window.addEventListener('resize', function() { hudPlace.placeHud(); cardStack.placeStack(); });

  window.__devtool_agentloop = {
    handle: handle,
    dismiss: cardStack.dismiss,
    hide: cardStack.hide,
    reopen: cardStack.reopen,
    verifyNow: verify.verifyNow,
    // Visible cards (automation contract).
    cards: function() {
      return loopState.state.cards.map(function(c) {
        return { fp: c.fp, kind: incident.kindOf(c), title: incident.titleOf(c), detail: incident.detailOf(c), count: cardStack.shownCount(c),
          delivery: c.delivery, pulled: c.pulled, fixed: c.fixed, fixedStatus: c.fixedStatus, reported: !!c.reported,
          resolvedBy: c.resolvedBy || '', stage: c.stepper ? c.stepper.stage() : '' };
      });
    },
    // Every incident shown on this page, newest first, including hidden and
    // folded ones, with its timeline: the panel's Incidents list.
    incidents: incident.incidents,
    incident: function(fp) { var h = loopState.state.history[fp]; return h && h.card ? incident.snapshotOf(h.card) : null; },
    onChange: function(fn) {
      if (typeof fn !== 'function') return function() {};
      loopState.state.listeners.push(fn);
      return function() { var i = loopState.state.listeners.indexOf(fn); if (i !== -1) loopState.state.listeners.splice(i, 1); };
    },
    // Focus the newest card (a keyboard path for the panel's commands).
    focusLatest: function() {
      var c = loopState.state.cards[loopState.state.cards.length - 1];
      if (!c || !c.el) return false;
      c.el.focus();
      return true;
    },
    openErrors: incidentCard.openErrors,
    copyText: function(fp) { var h = loopState.state.history[fp]; return h && h.card ? incidentCard.copyText(h.card) : ''; },
    hud: chaos.hudState,
    chaos: {
      start: function() { chaos.control('enable'); },
      pause: function() { chaos.control('disable'); },
      end: chaos.endChaos,
      undoEnd: chaos.undoEnd,
      openRules: function() { hud.togglePop(true); },
      closeRules: function() { hud.togglePop(false); },
      setSlot: hudPlace.setSlot,
      slot: hudPlace.currentSlot
    }
  };

  return {
    keyOf: keyOf
  };
});

window.__devtool_part.start(function() {
  var frameContext = window.__devtool_context;
  var T = window.__devtoolTokens;
  var kit = window.__devtoolKit;
  if (frameContext && !frameContext.isChrome() && !frameContext.isTopLevel()) return;
  if (window.__devtool_agentloop) return;
  if (!T || !kit) {
    console.error('[DevTool] agent-loop: ui-tokens/ui-kit missing; incident cards and the chaos HUD are disabled');
    return;
  }
  return true;
});
