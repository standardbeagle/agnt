// The cards on screen: timers, hiding, reopening and making room.
window.__devtool_part('agent-loop/card-stack', [
  'agent-loop/shared', 'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/widgets',
  'agent-loop/incident', 'agent-loop/incident-card', 'agent-loop/verify', 'agent-loop/hud'
], function(
  shared, settings, loopState, widgets, incident, incidentCard, verify, hud
) {
  'use strict';

  var T = window.__devtoolTokens;
  var kit = window.__devtoolKit;

  function ensureStack() {
    if (shared.stack && shared.stack.isConnected) return shared.stack;
    widgets.mount();
    shared.stack = widgets.el('div');
    shared.stack.id = '__devtool-agentloop';
    shared.stack.setAttribute('role', 'region');
    shared.stack.setAttribute('aria-label', 'agnt incidents');
    shared.mountRoot.appendChild(shared.stack);
    placeStack();
    return shared.stack;
  }

  function placeStack() {
    if (!shared.stack) return;
    var ins = kit.layout.safeInsets({ gap: 16 });
    shared.stack.style.bottom = ins.bottom + 'px';
  }

  function shownCount(card) {
    return Math.max(1, (card.item.count || 1) - (loopState.state.baseline[card.fp] || 0));
  }

  // ------------------------------------------------------------- timers (pausable)

  function startTimer(card, ms, fn, progress) {
    stopTimer(card);
    card.timerFn = fn;
    card.timerLeft = ms;
    card.timerAt = Date.now();
    card.timer = setTimeout(function() { card.timer = null; fn(); }, ms);
    if (progress && card.el) {
      var bar = card.el.querySelector('.__dtal-progress');
      if (bar) bar.remove();
      bar = widgets.el('div', '__dtal-progress');
      bar.style.animationDuration = ms + 'ms';
      card.el.appendChild(bar);
    }
  }

  function stopTimer(card) {
    if (card.timer) clearTimeout(card.timer);
    card.timer = null;
    card.timerFn = null;
  }

  function pauseTimer(card) {
    if (!card.timer) return;
    clearTimeout(card.timer);
    card.timer = null;
    card.timerLeft = Math.max(0, card.timerLeft - (Date.now() - card.timerAt));
    card.paused = true;
  }

  function resumeTimer(card) {
    if (!card.paused || !card.timerFn) return;
    if (card.parts && !card.parts.details.hidden) return;
    card.paused = false;
    var fn = card.timerFn;
    card.timerAt = Date.now();
    card.timerLeft = Math.max(card.timerLeft, settings.RESUME_MIN_MS);
    card.timer = setTimeout(function() { card.timer = null; fn(); }, card.timerLeft);
  }

  // ------------------------------------------------------------- leaving

  function removeCard(card, how) {
    var i = loopState.state.cards.indexOf(card);
    if (i !== -1) loopState.state.cards.splice(i, 1);
    stopTimer(card);
    card.leaving = true;
    var node = card.el;
    if (!node || !node.parentNode) return;
    if (how === 'now' || !widgets.motionOn()) {
      node.remove();
      return;
    }
    node.setAttribute(how === 'fold' ? 'data-folding' : 'data-leaving', '');
    if (how === 'fold') {
      // Fold toward the floating indicator so the user learns where it went.
      var ind = widgets.byId('__devtool-indicator');
      if (ind && ind.getBoundingClientRect) {
        var a = node.getBoundingClientRect();
        var b = ind.getBoundingClientRect();
        if (b.width) node.style.setProperty('--dtal-fold', 'translate(' + Math.round(b.left - a.left) + 'px,' + Math.round(b.top - a.top) + 'px)');
      }
    }
    setTimeout(function() { node.remove(); }, (how === 'fold' ? T.dur.deliberate : T.dur.base) + 40);
  }

  // dismiss(fp): remove a card at once, silently (API and automation). The
  // incident stays in incidents(); it comes back only when it recurs.
  function dismiss(fp) {
    var card = incident.find(fp);
    if (!card) return false;
    loopState.state.baseline[fp] = card.item.count || 0;
    removeCard(card, 'now');
    renderOverflow();
    afterChange();
    return true;
  }

  // hide(fp): the × on a card. Hides it (never "resolves" it) and offers
  // "Card hidden · Undo" for 5s.
  function hide(fp) {
    var card = incident.find(fp);
    if (!card) return false;
    loopState.state.baseline[fp] = card.item.count || 0;
    incident.mark(card, 'Card hidden');
    removeCard(card, 'leave');
    showHideUndo(card);
    afterChange();
    return true;
  }

  function showHideUndo(card) {
    clearHideUndo();
    var row = widgets.el('div', '__dtal-row');
    row.setAttribute('data-role', 'undo-hide');
    row.appendChild(widgets.el('span', null, 'Card hidden'));
    row.appendChild(kit.button({ label: 'Undo', variant: 'ghost', size: 'sm', onClick: function() {
      clearHideUndo();
      reopen(card.fp);
    } }));
    ensureStack().insertBefore(row, shared.stack.firstChild);
    loopState.state.hideUndo = { fp: card.fp, row: row, timer: setTimeout(clearHideUndo, settings.UNDO_MS) };
  }

  function clearHideUndo() {
    var u = loopState.state.hideUndo;
    if (!u) return;
    clearTimeout(u.timer);
    u.row.remove();
    loopState.state.hideUndo = null;
  }

  // reopen(fp): bring a hidden or folded card back from incidents().
  function reopen(fp) {
    var h = loopState.state.history[fp];
    if (!h || !h.card) return false;
    var card = h.card;
    if (incident.find(fp)) {
      card.el.focus();
      return true;
    }
    delete loopState.state.baseline[fp];
    card.leaving = false;
    card.paused = false;
    if (card.el) {
      card.el.removeAttribute('data-leaving');
      card.el.removeAttribute('data-folding');
      var bar = card.el.querySelector('.__dtal-progress');
      if (bar) bar.remove();
    }
    loopState.state.cards.push(card);
    delete loopState.state.overflowed[fp];
    incident.mark(card, 'Reopened');
    incidentCard.sync(card);
    ensureStack().appendChild(card.el);
    enforceCap();
    afterChange();
    return true;
  }

  // At most MAX_CARDS show; the rest step out (still in incidents()) and a
  // single "+N more incidents" row stands for them. Who steps out: never the
  // newest card and never the newest error/crash; of the others, the least
  // severe first, then the oldest. A burst of warnings cannot push the live
  // 503 out of view.
  var RANK = { critical: 4, error: 3, swallowed: 2, retried: 2, warning: 1, expected: 0, fixed: 0, reported: 0 };
  function evictable() {
    var newest = loopState.state.cards[loopState.state.cards.length - 1];
    var newestSevere = null;
    for (var i = loopState.state.cards.length - 1; i >= 0; i--) {
      var k = incident.kindOf(loopState.state.cards[i]);
      if (k === 'critical' || k === 'error') { newestSevere = loopState.state.cards[i]; break; }
    }
    var pick = null;
    for (var j = 0; j < loopState.state.cards.length; j++) {
      var c = loopState.state.cards[j];
      if (c === newest || c === newestSevere) continue;
      if (!pick || (RANK[incident.kindOf(c)] || 0) < (RANK[incident.kindOf(pick)] || 0)) pick = c;
    }
    return pick || loopState.state.cards[0];
  }

  function enforceCap() {
    while (loopState.state.cards.length > settings.MAX_CARDS) {
      var old = evictable();
      loopState.state.baseline[old.fp] = old.item.count || 0;
      removeCard(old, 'now');
      loopState.state.overflowed[old.fp] = true;
    }
    renderOverflow();
  }

  function renderOverflow() {
    var row = shared.stack && shared.stack.querySelector('[data-role="overflow"]');
    var n = 0;
    Object.keys(loopState.state.overflowed).forEach(function(fp) {
      if (incident.find(fp) || !loopState.state.history[fp]) delete loopState.state.overflowed[fp];
      else n++;
    });
    if (!n) { if (row) row.remove(); return; }
    if (!row) {
      row = widgets.el('div', '__dtal-row');
      row.setAttribute('data-role', 'overflow');
      ensureStack().insertBefore(row, shared.stack.firstChild);
    }
    row.textContent = '';
    row.appendChild(widgets.el('span', null, '+' + widgets.plural(n, 'more incident', 'more incidents')));
    if (incidentCard.panelApi()) row.appendChild(kit.button({ label: 'Open in Errors', variant: 'ghost', size: 'sm', onClick: function() { incidentCard.openErrors(''); } }));
  }

  function afterChange() {
    hud.updateHud();
    verify.armTick();
    incident.changed();
  }

  return {
    ensureStack: ensureStack,
    placeStack: placeStack,
    shownCount: shownCount,
    startTimer: startTimer,
    stopTimer: stopTimer,
    pauseTimer: pauseTimer,
    resumeTimer: resumeTimer,
    removeCard: removeCard,
    dismiss: dismiss,
    hide: hide,
    reopen: reopen,
    enforceCap: enforceCap,
    afterChange: afterChange
  };
});
