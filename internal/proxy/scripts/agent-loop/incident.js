// One incident: its kind, its title, its record and its family.
window.__devtool_part('agent-loop/incident', [
  'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/card-stack'
], function(
  settings, loopState, cardStack
) {
  'use strict';

  // ------------------------------------------------------------- incident model

  // Which incidents earn a card: errors, crashes, swallowed faults and the
  // page reporting an injected fault. A plain warning (a 4xx, a slow request)
  // stays in the inbox and the Errors tab: the newest card names how many rode
  // along with it instead.
  function cardWorthy(item) {
    if (!item || !item.fp || !item.title) return false;
    if (item.source === 'chaos_swallowed_error' || item.source === 'chaos_reported_error') return true;
    return item.severity === 'error' || item.severity === 'critical';
  }

  // A build failure (the dev server's output, not a request) is verified by
  // the daemon: it retires the failure on a clean build and says so.
  function isBuild(item) { return !!item && item.source === 'build_fail'; }

  function canVerify(item) {
    return item && item.source === 'http_5xx' && !!item.method && !!item.path && item.status >= 500;
  }

  function kindOf(card) {
    if (card.fixed) return 'fixed';
    if (card.retried) return 'retried';
    if (card.reported) return 'reported';
    var src = card.item.source;
    if (src === 'build_fail') return 'build';
    if (src === 'chaos_swallowed_error') return 'swallowed';
    if (src === 'chaos_reported_error') return 'expected';
    return card.item.severity === 'critical' ? 'critical' : (card.item.severity === 'warning' ? 'warning' : 'error');
  }

  // One colour per meaning: red breakage, amber attention, green verified,
  // chaos fuchsia for anything injected.
  var KIND = {
    error: { tone: 'danger', icon: 'alertCircle', eyebrow: 'Error' },
    critical: { tone: 'danger', icon: 'alert', eyebrow: 'Crash' },
    build: { tone: 'danger', icon: 'alertCircle', eyebrow: 'Build failed' },
    warning: { tone: 'warning', icon: 'alert', eyebrow: 'Warning' },
    swallowed: { tone: 'chaos', icon: 'eye', eyebrow: 'Missing error feedback' },
    expected: { tone: 'chaos', icon: 'bolt', eyebrow: 'Expected · injected by chaos' },
    fixed: { tone: 'success', icon: 'checkCircle', eyebrow: 'Verified fixed' },
    retried: { tone: 'warning', icon: 'alert', eyebrow: 'Succeeded on retry · no change observed' },
    reported: { tone: 'success', icon: 'checkCircle', eyebrow: 'Failure now reported by the page' }
  };

  function windowOf(item) {
    var m = /within (\S+)/.exec(item.detail || '');
    return m ? m[1] : '2s';
  }

  // The swallowed story is told before the detector is named: what failed,
  // then that the page said nothing. The detector lives in Details.
  function titleOf(card) {
    var it = card.item;
    var n = cardStack.shownCount(card);
    switch (kindOf(card)) {
      case 'swallowed':
        return n > 1 ? n + ' injected requests failed. The page showed no error.'
          : 'An injected request failed. The page showed no error.';
      case 'reported':
        return 'The page now reports the injected ' + (it.status || '') + (card.reportedCount > 1 ? 's' : '') + ' on ' + (it.path || 'this request');
      default:
        // The eyebrow already says "Build failed".
        return isBuild(it) ? String(it.title || '').replace(/^Build failed: /, '') : it.title;
    }
  }

  function detailOf(card) {
    var it = card.item;
    switch (kindOf(card)) {
      case 'swallowed':
        return (it.status ? 'HTTP ' + it.status : 'Injected fault') + (it.path ? ' · ' + it.path : '') + ' · ' + windowOf(it) + ' observation window';
      case 'reported':
        return card.reportedDetail || 'The page raised an error for the injected failure';
      default:
        return it.detail || '';
    }
  }

  // ------------------------------------------------------------- history (the permanent destination)

  function record(card) {
    var h = loopState.state.history[card.fp];
    if (!h) {
      h = loopState.state.history[card.fp] = { fp: card.fp, firstSeen: Date.now(), timeline: [] };
      loopState.state.order.push(card.fp);
      while (loopState.state.order.length > settings.HISTORY_MAX) delete loopState.state.history[loopState.state.order.shift()];
    }
    return h;
  }

  function mark(card, step, detail) {
    var h = record(card);
    var last = h.timeline[h.timeline.length - 1];
    if (last && last.step === step && last.detail === (detail || '')) return;
    h.timeline.push({ step: step, at: Date.now(), detail: detail || '' });
    if (h.timeline.length > 20) h.timeline.shift();
  }

  function snapshotOf(card) {
    var h = record(card);
    return {
      fp: card.fp, kind: kindOf(card), title: titleOf(card), detail: detailOf(card), source: card.item.source,
      severity: card.item.severity, count: card.item.count || 1, delivery: card.delivery, via: card.via,
      pulled: card.pulled, fixed: card.fixed, fixedStatus: card.fixedStatus, reported: !!card.reported,
      retried: !!card.retried, retriedStatus: card.retriedStatus || 0, resolvedBy: card.resolvedBy || '',
      method: card.item.method || '', path: card.item.path || '', status: card.item.status || 0,
      summary: card.item.summary || '', visible: loopState.state.cards.indexOf(card) !== -1 && !card.leaving,
      stage: card.stepper ? card.stepper.stage() : '', firstSeen: h.firstSeen, lastSeen: card.lastSeen,
      timeline: h.timeline.slice()
    };
  }

  function changed() {
    var list = incidents();
    try { document.dispatchEvent(new CustomEvent('devtool:incidents', { detail: { incidents: list } })); } catch (e) { /* old engines */ }
    loopState.state.listeners.slice().forEach(function(fn) {
      try { fn(list); } catch (e) { console.error('[DevTool] agent-loop: incidents listener failed', e); }
    });
  }

  function incidents() {
    var out = [];
    for (var i = loopState.state.order.length - 1; i >= 0; i--) {
      var h = loopState.state.history[loopState.state.order[i]];
      if (h && h.card) out.push(snapshotOf(h.card));
    }
    return out;
  }

  // ------------------------------------------------------------- card DOM

  function find(fp) {
    var key = loopState.state.alias[fp] || fp;
    for (var i = 0; i < loopState.state.cards.length; i++) if (loopState.state.cards[i].fp === key) return loopState.state.cards[i];
    return null;
  }

  // familyOf: the family a card stands for. Requests group by method + path
  // (one endpoint, one card); everything else by source and title with the
  // numbers taken out, so "retry 1/3", "retry 2/3", "retry 3/3" are one card
  // with ×3, not three cards that push the real outage out of view.
  function familyOf(item) {
    if (item.method && item.path) return item.source + ' ' + item.method + ' ' + item.path;
    if (item.path) return item.source + ' ' + item.path;
    return item.source + ' ' + String(item.title || '').toLowerCase().replace(/\d+/g, '#');
  }

  function findFamily(item) {
    var fam = familyOf(item);
    for (var i = loopState.state.cards.length - 1; i >= 0; i--) {
      var c = loopState.state.cards[i];
      if (c.leaving || c.fixed || c.reported) continue;
      if (familyOf(c.item) === fam) return c;
    }
    return null;
  }

  // absorb returns item as the card shows it: under the card's own fp, with
  // the count summed over every fingerprint the family holds.
  function absorb(card, item) {
    if (!card.members) return item;
    card.members[item.fp] = item.count || 1;
    var total = 0;
    Object.keys(card.members).forEach(function(k) { total += card.members[k]; });
    var merged = {};
    Object.keys(item).forEach(function(k) { merged[k] = item[k]; });
    merged.fp = card.fp;
    merged.count = total;
    return merged;
  }

  return {
    cardWorthy: cardWorthy,
    isBuild: isBuild,
    canVerify: canVerify,
    kindOf: kindOf,
    KIND: KIND,
    windowOf: windowOf,
    titleOf: titleOf,
    detailOf: detailOf,
    record: record,
    mark: mark,
    snapshotOf: snapshotOf,
    changed: changed,
    incidents: incidents,
    find: find,
    findFamily: findFamily,
    absorb: absorb
  };
});
