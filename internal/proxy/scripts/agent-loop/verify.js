// Checking again on the page whether an incident is fixed.
window.__devtool_part('agent-loop/verify', [
  'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/incident', 'agent-loop/incident-card',
  'agent-loop/incident-events', 'agent-loop/hud'
], function(
  settings, loopState, incident, incidentCard, incidentEvents, hud
) {
  'use strict';

  // ------------------------------------------------------------- verified

  // observedSteps: the steps this page actually saw, for the kit's
  // verify({ observed }). A fix can land before the agent read the incident
  // (or without it acting on the page); those steps stay hollow
  // (data-unobserved) so the rail shows only what happened. Sent is always
  // listed: its slot already reads Sent, Held or Saved from the delivery.
  function observedSteps(card) {
    var o = ['sent'];
    if (card.pulled) o.push('received');
    if (card.worked) o.push('working');
    return o;
  }

  function pathOf(url) {
    try { return new URL(url, window.location.href).pathname; } catch (e) { return ''; }
  }

  function sameRequest(c, item) {
    return String(c.method || 'GET').toUpperCase() === item.method && pathOf(c.url) === item.path;
  }

  // failingCall: the page's record of the failure a success answers, the
  // newest matching >= 500 call recorded before the success at index okAt.
  // Not "the newest before the card appeared": a recurrence on a card
  // already showing (or a reload between failures) makes that an older
  // load's failure, and a same-load retry would read as a change. A call
  // without a loadId cannot be compared and is skipped (api-tracker stamps
  // every call it records). Null when the page has none.
  function failingCall(calls, card, okAt) {
    for (var j = okAt - 1; j >= 0; j--) {
      var c = calls[j];
      if (!c || !c.loadId || typeof c.status !== 'number' || c.status < 500) continue;
      if (sameRequest(c, card.item)) return c;
    }
    return null;
  }

  // changedSince: did the page that succeeded come from a different load (a
  // reload, a navigation) or a newer hot-updated revision than the one that
  // failed? Only then is the success evidence of a fix. Two records answer it,
  // in this order:
  //   - the page's own record of the failing call (failingCall): it decides
  //     whenever it exists. Same loadId and rev as the success means nothing
  //     changed, however long ago the incident first happened (failed in load
  //     1, failed again in load 2, a retry in load 2 succeeds: not a fix);
  //   - only with no such record, the incident's first occurrence
  //     (item.first_seen, from the daemon): first seen before the succeeding
  //     load started means the failure came from an earlier load this shell
  //     keeps no record of (it was reloaded since). 1s of slack absorbs clock
  //     skew between daemon and browser.
  // With neither, the answer is no: nothing observed changed.
  var LOAD_SKEW_MS = 1000;
  function changedSince(fail, ok, item) {
    if (!ok || !ok.loadId) return false;
    if (fail && fail.loadId) return fail.loadId !== ok.loadId || (fail.rev || 0) !== (ok.rev || 0);
    return !!(item && item.first_seen && ok.loadAt && item.first_seen < ok.loadAt - LOAD_SKEW_MS);
  }

  // verifyNow scans the page's own fetch/XHR record (api-tracker) for the
  // same method + path answering < 400 after the card appeared. A success is
  // only "Verified fixed" when it came from a different page load or code
  // revision than the failure (changedSince): a still-broken page whose fault
  // went away, or that simply retried, must not turn green. That case is
  // shown honestly as "Succeeded on retry · no change observed" and the card
  // keeps watching for a success after a reload.
  function verifyNow() {
    var api = window.__devtool_api;
    if (!api || typeof api.getCalls !== 'function') return;
    var calls;
    try { calls = api.getCalls(); } catch (e) { return; }
    for (var i = 0; i < loopState.state.cards.length; i++) {
      var card = loopState.state.cards[i];
      if (card.fixed || !incident.canVerify(card.item)) continue;
      for (var j = calls.length - 1; j >= 0; j--) {
        var c = calls[j];
        if (!c || typeof c.status !== 'number' || c.status <= 0 || c.status >= 400) continue;
        if ((c.timestamp || 0) < card.shownAt) continue;
        if (!sameRequest(c, card.item)) continue;
        if (changedSince(failingCall(calls, card, j), c, card.item)) incidentEvents.markFixed(card, c.status, c.timestamp || Date.now());
        else if (!card.retried) incidentEvents.markRetried(card, c.status, c.timestamp || Date.now());
        break;
      }
    }
    armVerify();
  }

  function armVerify() {
    var pending = false;
    for (var i = 0; i < loopState.state.cards.length; i++) {
      if (!loopState.state.cards[i].fixed && incident.canVerify(loopState.state.cards[i].item)) { pending = true; break; }
    }
    if (pending && !loopState.state.verifyTimer) {
      loopState.state.verifyTimer = setTimeout(function() { loopState.state.verifyTimer = null; verifyNow(); }, settings.VERIFY_POLL_MS);
    }
  }

  // One 1s tick while anything time-relative is on screen.
  function armTick() {
    if (loopState.state.tickTimer) return;
    if (!loopState.state.cards.length && !(loopState.state.popOpen && loopState.state.firingSince)) return;
    loopState.state.tickTimer = setTimeout(function() {
      loopState.state.tickTimer = null;
      loopState.state.cards.forEach(incidentCard.updateAge);
      if (loopState.state.popOpen) hud.renderPop();
      armTick();
    }, settings.TICK_MS);
  }

  return {
    observedSteps: observedSteps,
    verifyNow: verifyNow,
    armVerify: armVerify,
    armTick: armTick
  };
});
