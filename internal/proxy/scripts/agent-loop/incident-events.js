// What an incident, its delivery and the agent's work on it do to its card.
window.__devtool_part('agent-loop/incident-events', [
  'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/widgets', 'agent-loop/incident',
  'agent-loop/incident-card', 'agent-loop/card-stack', 'agent-loop/verify'
], function(
  settings, loopState, widgets, incident, incidentCard, cardStack, verify
) {
  'use strict';

  var bus = window.__devtool_activity;

  // ------------------------------------------------------------- pipeline frames

  function deliveryStage(card) {
    if (card.delivery === 'paused') return ['held', 'forwarding is paused'];
    if (card.delivery === 'inbox') return ['saved', 'push is off for this AI session'];
    return ['sent', card.via === 'stdin' ? 'typed into your AI\u2019s terminal' : ''];
  }

  function onIncident(p) {
    var items = p.items || [];
    var shown = [];
    var riders = { warning: 0, info: 0, error: 0 };
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!incident.cardWorthy(item)) {
        if (item && item.fp) riders[item.severity === 'warning' ? 'warning' : item.severity === 'info' ? 'info' : 'error']++;
        continue;
      }
      // The page now reports an injected fault it used to swallow: the
      // swallowed card resolves in place; no new card.
      if (item.source === 'chaos_reported_error' && resolveSwallowed(item)) continue;
      // The daemon retired this build failure and it failed again: the
      // resolved card leaves and the new failure gets its own.
      var was = incident.find(item.fp);
      if (was && was.resolvedBy) cardStack.removeCard(was, 'now');
      var card = incident.find(item.fp);
      if (!card && incident.cardWorthy(item)) {
        // Same family as a card on screen: it joins that card.
        card = incident.findFamily(item);
        if (card) {
          if (!card.members) { card.members = {}; card.members[card.fp] = card.item.count || 1; }
          loopState.state.alias[item.fp] = card.fp;
        }
      }
      if (card) {
        item = incident.absorb(card, item);
        var grew = item.count > card.item.count || item.title !== card.item.title;
        card.item = item;
        card.delivery = p.delivery || card.delivery;
        card.via = p.via || card.via;
        if (grew) {
          card.lastSeen = Date.now();
          incident.mark(card, 'Happened again', widgets.plural(item.count || 1, 'occurrence', 'occurrences'));
          if (card.fixed && incident.canVerify(item)) reopenFailed(card);
          card.retried = false; // failing again: the retry proved nothing
          bumpCount(card);
        }
        var ds = deliveryStage(card);
        card.stepper.set(ds[0], ds[1]);
        incidentCard.sync(card);
        shown.push(card);
        continue;
      }
      // A hidden incident comes back only when it happens again: later pings
      // re-list every unread incident, and hiding must stick.
      if (loopState.state.baseline[item.fp] !== undefined && (item.count || 0) <= loopState.state.baseline[item.fp]) continue;
      var h = loopState.state.history[item.fp];
      if (h && h.card && !h.card.resolvedBy && (h.card.fixed || h.card.reported) && (item.count || 0) <= (h.card.item.count || 0)) continue;
      card = h && h.card ? h.card : null;
      if (card) {
        card.item = item;
        card.fixed = false;
        card.reported = false;
        card.resolvedBy = '';
        card.resolvedEvidence = '';
        card.pulled = false;
        card.pulledAt = 0;
        // Nothing from the earlier showing carries over: a retry or agent
        // work seen then says nothing about the failure happening now.
        card.retried = false;
        card.retriedStatus = 0;
        card.retriedAt = 0;
        card.worked = false;
        card.fixedStatus = 0;
        card.el = null;
        card.parts = null;
        if (card.stepper) card.stepper.destroy();
      } else {
        card = { fp: item.fp, item: item, pulled: false, fixed: false, fixedStatus: 0 };
      }
      card.delivery = p.delivery || 'sent';
      card.via = p.via || '';
      card.shownAt = card.lastSeen = Date.now();
      card.baseKind = incident.kindOf(card);
      card.leaving = false;
      incident.record(card).card = card;
      loopState.state.cards.push(card);
      incidentCard.sync(card);
      var ds2 = deliveryStage(card);
      incident.mark(card, 'Captured');
      incident.mark(card, ds2[0] === 'sent' ? (card.via === 'stdin' ? 'Typed to your AI' : 'Sent to your AI') : ds2[0] === 'held' ? 'Held · forwarding paused' : 'Saved to inbox · not sent');
      card.stepper.set(ds2[0], ds2[1]);
      cardStack.ensureStack().appendChild(card.el);
      if (card.baseKind === 'expected') cardStack.startTimer(card, settings.EXPECTED_HOLD_MS, function() { cardStack.removeCard(card, 'fold'); cardStack.afterChange(); }, true);
      shown.push(card);
      cardStack.enforceCap();
    }
    // The page and the digest agree on the count: the newest card names what
    // rode along without a card.
    var parts = [];
    if (riders.error) parts.push('+' + widgets.plural(riders.error, 'error', 'errors'));
    if (riders.warning) parts.push('+' + widgets.plural(riders.warning, 'warning', 'warnings'));
    if (riders.info) parts.push('+' + widgets.plural(riders.info, 'notice', 'notices'));
    if (shown.length) {
      var newest = shown[shown.length - 1];
      newest.digestExtra = parts.length ? parts.join(', ') + ' sent with this' : '';
      incidentCard.sync(newest);
    }
    cardStack.placeStack();
    cardStack.afterChange();
    verify.armVerify();
  }

  function bumpCount(card) {
    if (!card.parts || !widgets.motionOn()) return;
    var c = card.parts.count;
    c.removeAttribute('data-bump');
    void c.offsetWidth;
    c.setAttribute('data-bump', '');
  }

  // A recurrence after a verified retry reopens the incident as failing.
  function reopenFailed(card) {
    var item = card.item;
    card.fixed = false;
    card.fixedStatus = 0;
    cardStack.stopTimer(card);
    var keep = card.el;
    card.stepper.destroy();
    card.el = null;
    card.parts = null;
    card.shownAt = Date.now();
    incidentCard.sync(card);
    var ds = deliveryStage(card);
    card.stepper.set(ds[0], ds[1]);
    if (keep && keep.parentNode) keep.parentNode.replaceChild(card.el, keep);
    card.item = item;
  }

  function onPulled(p) {
    // A read can return an incident no ping carried yet (pulled inside the
    // coalescing window). A chaos report among them still resolves the
    // swallowed card it answers; nothing else is shown from a read.
    var its = p.items || [];
    for (var j = 0; j < its.length; j++) {
      var it = its[j];
      if (it && it.source === 'chaos_reported_error' && !incident.find(it.fp) && !loopState.state.history[it.fp]) resolveSwallowed(it);
    }
    var fps = p.fingerprints || [];
    for (var i = 0; i < fps.length; i++) {
      var card = incident.find(fps[i]) || (loopState.state.history[fps[i]] && loopState.state.history[fps[i]].card);
      if (!card || card.pulled) continue;
      card.pulled = true;
      card.pulledAt = Date.now();
      incident.mark(card, 'Read by your AI');
      if (card.stepper) card.stepper.set('received', 'read this incident');
      if (incident.find(card.fp)) {
        incidentCard.sync(card);
        if (!incident.canVerify(card.item) && !incident.isBuild(card.item) && card.item.source !== 'chaos_swallowed_error' && !card.fixed && !card.reported && !card.timer) {
          cardStack.startTimer(card, settings.PULLED_DISMISS_MS, (function(c) { return function() { cardStack.removeCard(c, 'fold'); cardStack.afterChange(); }; })(card), true);
        }
      }
    }
    incident.changed();
  }

  // Working: the agent acted on the page after reading an incident. Attributed
  // to ONE card, the most recently read one still open, and never before the
  // read (an action alone does not prove the agent saw this incident).
  function onAgentAction(ev) {
    var best = null;
    for (var i = 0; i < loopState.state.cards.length; i++) {
      var c = loopState.state.cards[i];
      if (!c.pulled || c.fixed || c.reported || incident.kindOf(c) === 'expected') continue;
      if (!best || c.pulledAt >= best.pulledAt) best = c;
    }
    if (!best) return;
    var phrase = ev.phrase ? String(ev.phrase).replace(/^AI is /, '') : '';
    best.worked = true;
    if (best.stepper.set('working', phrase)) incident.mark(best, 'AI working', phrase);
    incident.changed();
  }

  // markRetried: the same request succeeded, but from the same page load and
  // code as the failure. That proves the fault went away, not that anything
  // was fixed: the card says so, its stepper stays unverified, and no
  // incident.verified is published.
  function markRetried(card, status, at) {
    card.retried = true;
    card.retriedStatus = status;
    card.retriedAt = Math.max(at, card.shownAt);
    incident.mark(card, 'Succeeded on retry · no change observed', card.item.status + ' → ' + status);
    incidentCard.sync(card);
    incident.changed();
  }

  // markFixed transforms the same card: the 500 stays as history, the 201
  // rolls in beside it, the bar wipes to green, the last node draws its check.
  function markFixed(card, status, at) {
    card.fixed = true;
    card.fixedStatus = status;
    card.fixedAt = Math.max(at, card.shownAt);
    var measure = card.item.status + ' → ' + status;
    card.stepper.verify({ detail: 'the retry returned ' + status, observed: verify.observedSteps(card) });
    incident.mark(card, 'Verified fixed', measure + ' · after a reload or code change');
    incidentCard.sync(card);
    if (bus && bus.publish) {
      try { bus.publish('incident.verified', { ref: card.fp, measure: measure, detail: 'observed on this page', observed: verify.observedSteps(card) }); } catch (e) { /* bus refused */ }
    }
    cardStack.startTimer(card, settings.VERIFIED_HOLD_MS, function() { cardStack.removeCard(card, 'fold'); cardStack.afterChange(); }, true);
    incident.changed();
  }

  // onResolved: the daemon retired build failures (agent_loop kind=resolved).
  // "rebuilt" (the build tool's clean-build line) and "loaded" (the dev
  // server served the failing source without an error) verify the card in
  // place, with that observation as its evidence; "stopped" (the process was
  // stopped) only clears it: nothing was fixed.
  function onResolved(p) {
    var fps = p.fingerprints || [];
    for (var i = 0; i < fps.length; i++) {
      var card = incident.find(fps[i]);
      if (!card || card.fixed || !incident.isBuild(card.item)) continue;
      if (p.reason === 'stopped') {
        incident.mark(card, 'Cleared · process stopped');
        cardStack.removeCard(card, 'fold');
        continue;
      }
      card.fixed = true;
      card.resolvedBy = p.reason === 'loaded' ? 'loaded' : 'rebuilt';
      card.resolvedEvidence = String(p.evidence || '');
      card.fixedAt = Math.max(Date.now(), card.shownAt);
      cardStack.stopTimer(card);
      card.stepper.verify({ detail: card.resolvedEvidence || 'clean build', observed: verify.observedSteps(card) });
      incident.mark(card, 'Verified fixed', (card.resolvedBy === 'loaded' ? 'served cleanly' : 'clean build') +
        (card.resolvedEvidence ? ' · ' + card.resolvedEvidence : ''));
      incidentCard.sync(card);
      if (bus && bus.publish) {
        try { bus.publish('incident.verified', { ref: card.fp, measure: card.resolvedEvidence, detail: 'clean build observed by agnt', observed: verify.observedSteps(card) }); } catch (e) { /* bus refused */ }
      }
      cardStack.startTimer(card, settings.VERIFIED_HOLD_MS, (function(c) { return function() { cardStack.removeCard(c, 'fold'); cardStack.afterChange(); }; })(card), true);
    }
    cardStack.afterChange();
  }

  // resolveSwallowed: the mirror moment for chaos. A chaos_reported_error
  // (the daemon correlated an app error with an injected fault) on the path a
  // swallowed card names turns that card green in place.
  function resolveSwallowed(item) {
    var target = null;
    for (var i = loopState.state.cards.length - 1; i >= 0; i--) {
      var c = loopState.state.cards[i];
      if (c.item.source !== 'chaos_swallowed_error' || c.reported) continue;
      if (c.item.path && item.path && c.item.path !== item.path) continue;
      target = c;
      break;
    }
    if (!target) return false;
    // This card tells the report's story: later pings re-list it while it is
    // unread, and it earns a card of its own only when it happens again.
    loopState.state.baseline[item.fp] = item.count || 0;
    target.swallowedCount = cardStack.shownCount(target);
    target.reported = true;
    target.reportedCount = item.count || 1;
    target.reportedAt = Date.now();
    target.reportedDetail = item.detail || '';
    target.reportedRaw = item.summary || '';
    target.stepper.verify({ detail: 'the page reports the failure now', observed: verify.observedSteps(target) });
    incident.mark(target, 'Page reported the failure', item.detail || '');
    incidentCard.sync(target);
    if (bus && bus.publish) {
      try { bus.publish('incident.verified', { ref: target.fp, measure: 'swallowed → reported', detail: item.detail || '', observed: verify.observedSteps(target) }); } catch (e) { /* bus refused */ }
    }
    cardStack.startTimer(target, settings.VERIFIED_HOLD_MS, function() { cardStack.removeCard(target, 'fold'); cardStack.afterChange(); }, true);
    incident.changed();
    return true;
  }

  return {
    onIncident: onIncident,
    onPulled: onPulled,
    onAgentAction: onAgentAction,
    markRetried: markRetried,
    markFixed: markFixed,
    onResolved: onResolved
  };
});
