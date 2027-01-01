// An incident's card: building it, updating it, its details and its copy.
window.__devtool_part('agent-loop/incident-card', [
  'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/widgets', 'agent-loop/incident',
  'agent-loop/card-stack'
], function(
  settings, loopState, widgets, incident, cardStack
) {
  'use strict';

  var T = window.__devtoolTokens;
  var kit = window.__devtoolKit;
  var V = T.vars;

  function build(card) {
    var root = widgets.el('div', '__dtal-card');
    root.setAttribute('data-fp', card.fp);
    root.tabIndex = -1;
    var parts = card.parts = {};
    var bar = widgets.el('div', '__dtal-bar');
    bar.appendChild(widgets.el('div', '__dtal-bar-fill'));
    root.appendChild(bar);

    var head = widgets.el('div', '__dtal-head');
    parts.kicon = widgets.el('span', '__dtal-kicon');
    parts.eyebrow = widgets.el('span', '__dtal-eyebrow');
    parts.age = widgets.el('span', '__dtal-age');
    parts.count = widgets.el('span', '__dtal-count');
    var close = kit.button({ icon: 'x', iconOnly: true, label: 'Hide card', variant: 'ghost', size: 'sm',
      onClick: function() { cardStack.hide(card.fp); } });
    close.setAttribute('data-role', 'hide');
    head.appendChild(parts.kicon);
    head.appendChild(parts.eyebrow);
    head.appendChild(parts.age);
    head.appendChild(parts.count);
    head.appendChild(close);
    root.appendChild(head);

    parts.title = widgets.el('div', '__dtal-title');
    parts.title.setAttribute('data-role', 'title');
    root.appendChild(parts.title);
    if (incident.canVerify(card.item)) {
      // The request stays still; only the status group changes.
      parts.req = widgets.el('span', '__dtal-req', card.item.method + ' ' + card.item.path);
      parts.codes = widgets.el('span', '__dtal-codes');
      parts.was = widgets.el('span', '__dtal-code', String(card.item.status));
      parts.was.setAttribute('data-role', 'was');
      parts.arrow = widgets.el('span', '__dtal-arrow', '→');
      var roll = widgets.el('span', '__dtal-roll');
      parts.now = widgets.el('span', '__dtal-code');
      parts.now.setAttribute('data-role', 'now');
      roll.appendChild(parts.now);
      parts.codes.appendChild(parts.was);
      parts.codes.appendChild(parts.arrow);
      parts.codes.appendChild(roll);
      parts.title.appendChild(parts.req);
      parts.title.appendChild(parts.codes);
      parts.title.setAttribute('aria-label', card.item.method + ' ' + card.item.path + ' returned ' + card.item.status);
    }
    parts.detail = widgets.el('div', '__dtal-detail');
    parts.evidence = widgets.el('div', '__dtal-evidence');
    parts.chips = widgets.el('div', '__dtal-chips');
    root.appendChild(parts.detail);
    root.appendChild(parts.evidence);
    root.appendChild(parts.chips);

    // ONE handoff: the kit stepper. A card the page can verify (HTTP, chaos)
    // shows the full rail; others show the compact one-sentence form.
    var verifiable = incident.canVerify(card.item) || incident.isBuild(card.item) || card.item.source === 'chaos_swallowed_error';
    card.stepper = kit.stepper({ flow: 'incident', compact: !verifiable });
    card.stepper.el.removeAttribute('aria-live');
    card.stepper.el.removeAttribute('role');
    var track = widgets.el('div', '__dtal-track');
    track.appendChild(card.stepper.el);
    parts.hint = widgets.el('div', '__dtal-hint');
    track.appendChild(parts.hint);
    root.appendChild(track);
    parts.track = track;

    var foot = widgets.el('div', '__dtal-foot');
    parts.detailsBtn = kit.button({ label: 'Details', icon: 'chevronRight', variant: 'ghost', size: 'sm',
      onClick: function() { toggleDetails(card); } });
    parts.detailsBtn.setAttribute('aria-expanded', 'false');
    parts.copyBtn = kit.button({ label: 'Copy', icon: 'copy', variant: 'ghost', size: 'sm', onClick: function() { copy(card); } });
    foot.appendChild(parts.detailsBtn);
    foot.appendChild(parts.copyBtn);
    if (panelApi()) {
      foot.appendChild(kit.button({ label: 'Open in Errors', icon: 'arrowRight', variant: 'ghost', size: 'sm',
        onClick: function() { openErrors(card.fp); } }));
    }
    parts.more = widgets.el('div', '__dtal-more');
    track.appendChild(parts.more);
    root.appendChild(foot);

    parts.details = widgets.el('div', '__dtal-details');
    parts.details.hidden = true;
    parts.details.id = '__dtal-details-' + card.fp;
    parts.detailsBtn.setAttribute('aria-controls', parts.details.id);
    root.appendChild(parts.details);

    // Timers pause while the card is hovered or focused.
    root.addEventListener('mouseenter', function() { cardStack.pauseTimer(card); });
    root.addEventListener('mouseleave', function() { cardStack.resumeTimer(card); });
    root.addEventListener('focusin', function() { cardStack.pauseTimer(card); });
    root.addEventListener('focusout', function(e) { if (!root.contains(e.relatedTarget)) cardStack.resumeTimer(card); });
    root.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && !parts.details.hidden) {
        e.stopPropagation();
        toggleDetails(card, false);
        parts.detailsBtn.focus();
      }
    });
    card.el = root;
    return root;
  }

  function sync(card) {
    if (!card.el) build(card);
    var kind = incident.kindOf(card);
    var k = incident.KIND[kind];
    var root = card.el;
    var p = card.parts;
    root.setAttribute('data-kind', kind);
    root.setAttribute('role', kind === 'critical' ? 'alert' : 'status');
    // A verified card keeps its original accent under the green wipe, so the
    // bar visibly changes from what it was.
    var barTone = kind === 'fixed' || kind === 'reported' ? incident.KIND[card.baseKind || 'error'].tone : k.tone;
    root.style.setProperty('--dtal-accent', V[barTone] || V.danger);
    root.style.setProperty('--dtal-progress', V[k.tone] || V.danger);
    root.style.setProperty('--dtal-accent-fg', V[k.tone + 'Fg'] || V.dangerFg);
    root.setAttribute('aria-label', k.eyebrow + ': ' + incident.titleOf(card));

    p.kicon.textContent = '';
    p.kicon.appendChild(kit.icon(k.icon, 16));
    p.eyebrow.textContent = k.eyebrow;

    var n = cardStack.shownCount(card);
    var showCount = n > 1 && kind !== 'swallowed' && kind !== 'reported' && kind !== 'expected';
    p.count.hidden = !showCount;
    p.count.textContent = showCount ? '×' + n : '';
    p.count.title = showCount ? widgets.plural(n, 'occurrence', 'occurrences') : '';

    if (!p.req) p.title.textContent = incident.titleOf(card);
    else if (card.fixed) {
      p.now.textContent = String(card.fixedStatus);
      p.title.setAttribute('aria-label', card.item.method + ' ' + card.item.path + ' returned ' + card.item.status +
        ', then ' + card.fixedStatus + ' on retry');
    }

    var detail = incident.detailOf(card);
    var locm = /\s+at (\S+:\d+)(?::\d+)?\s*$/.exec(detail);
    if (locm && kind !== 'fixed' && /\S/.test(detail.slice(0, locm.index))) detail = detail.slice(0, locm.index);
    p.detail.textContent = detail;
    p.detail.hidden = !detail;
    if (kind === 'swallowed' || kind === 'reported') p.detail.setAttribute('data-prose', '');
    else p.detail.removeAttribute('data-prose');

    p.evidence.textContent = '';
    p.evidence.hidden = true;
    if (card.fixed && card.resolvedBy) {
      p.evidence.hidden = false;
      p.evidence.appendChild(widgets.el('b', null, card.resolvedBy === 'loaded' ? 'Served cleanly' : 'Clean build'));
      p.evidence.appendChild(document.createTextNode(' · ' + (card.resolvedEvidence ? card.resolvedEvidence + ' · ' : '') +
        widgets.span(card.fixedAt - card.shownAt) + ' after the error'));
    } else if (card.fixed) {
      p.evidence.hidden = false;
      p.evidence.appendChild(widgets.el('b', null, 'Observed on this page'));
      p.evidence.appendChild(document.createTextNode(' · ' + widgets.span(card.fixedAt - card.shownAt) + ' after the error, from a new page load'));
    } else if (kind === 'retried') {
      p.evidence.hidden = false;
      p.evidence.appendChild(widgets.el('b', null, card.item.status + ' → ' + card.retriedStatus));
      p.evidence.appendChild(document.createTextNode(' on the same page load as the failure · nothing changed in between'));
    } else if (kind === 'reported') {
      p.evidence.hidden = false;
      p.evidence.appendChild(widgets.el('b', null, 'Before'));
      p.evidence.appendChild(document.createTextNode(' ' + widgets.plural(card.swallowedCount || 1, 'injected failure', 'injected failures') +
        ', no error shown · '));
      p.evidence.appendChild(widgets.el('b', null, 'Now'));
      p.evidence.appendChild(document.createTextNode(' the page raised an error ' + widgets.span(card.reportedAt - card.shownAt) + ' later'));
    }

    p.chips.textContent = '';
    if (kind === 'swallowed') p.chips.appendChild(kit.chip({ label: 'No error shown to the user', tone: 'warning', icon: 'eye' }));
    if (kind === 'reported' || kind === 'expected') {
      // Only the console is known to have reported it; whether the user saw
      // an error state is not observed, so it is not claimed.
      p.chips.appendChild(kit.chip({ label: 'Console reported it', tone: kind === 'reported' ? 'success' : 'chaos', icon: 'check' }));
    }
    var loc = /\bat (\S+:\d+)(?::\d+)?\s*$/.exec(card.item.detail || '');
    if (loc && kind !== 'fixed') {
      var c = kit.chip({ label: loc[1], mono: true, title: 'Copy ' + loc[1] });
      c.style.cursor = 'pointer';
      c.setAttribute('role', 'button');
      c.tabIndex = 0;
      c.addEventListener('click', function() { writeClipboard(loc[1]); });
      p.chips.appendChild(c);
    }
    p.chips.hidden = !p.chips.firstChild;

    // Expected (injected) faults need no handoff: the agent was told at info.
    p.track.hidden = kind === 'expected';
    p.hint.textContent = hintOf(card, kind);
    p.hint.hidden = !p.hint.textContent;

    var extra = card.digestExtra || '';
    p.more.textContent = '';
    if (extra) {
      p.more.appendChild(document.createTextNode(extra + ' · '));
      var b = widgets.el('button', null, 'view in Errors');
      b.type = 'button';
      b.addEventListener('click', function() { openErrors(card.fp); });
      if (panelApi()) p.more.appendChild(b);
    }
    p.more.hidden = !extra;

    if (!p.details.hidden) renderDetails(card);
    updateAge(card);
  }

  function hintOf(card, kind) {
    if (card.fixed || kind === 'reported' || kind === 'expected') return '';
    if (kind === 'retried') return 'Reload after the fix, then try again: agnt verifies a success from a new page load.';
    if (incident.canVerify(card.item)) return 'Try the action again. agnt checks the next ' + card.item.method + ' to ' + card.item.path + '.';
    if (kind === 'swallowed') return 'After the fix, run the same action. agnt watches for the page reporting the failure.';
    if (kind === 'build') return 'Fix the source. agnt watches the dev server for a clean build.';
    return '';
  }

  function updateAge(card) {
    if (!card.parts) return;
    card.parts.age.textContent = widgets.rel(Date.now() - card.lastSeen);
    card.parts.age.title = widgets.clock(card.lastSeen);
  }

  // ------------------------------------------------------------- details, copy, panel

  function toggleDetails(card, open) {
    var p = card.parts;
    var show = open === undefined ? p.details.hidden : open;
    p.details.hidden = !show;
    p.detailsBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
    if (show) {
      renderDetails(card);
      cardStack.pauseTimer(card);
    }
  }

  function renderDetails(card) {
    var d = card.parts.details;
    var it = card.item;
    d.textContent = '';
    var dl = widgets.el('dl', '__dtal-dl');
    function row(k, v) {
      if (!v) return;
      dl.appendChild(widgets.el('dt', null, k));
      dl.appendChild(widgets.el('dd', null, v));
    }
    if (it.method && it.path) row('Request', it.method + ' ' + it.path + (it.status ? ' · ' + it.status : '') + (card.fixed ? ' → ' + card.fixedStatus : ''));
    else if (it.path) row('Request', it.path + (it.status ? ' · ' + it.status : ''));
    row('Seen', widgets.plural(it.count || 1, 'time', 'times') + ' · first ' + widgets.clock(incident.record(card).firstSeen));
    if (it.source === 'chaos_swallowed_error') row('Detector', 'Chaos swallowed-error check: an injected failure with no app error within ' + incident.windowOf(it));
    if (incident.kindOf(card) === 'reported' || incident.kindOf(card) === 'expected') row('Shown to user', 'Not checked. Only the console error is observed.');
    incident.record(card).timeline.forEach(function(t) { row(widgets.clock(t.at), t.step + (t.detail ? ' · ' + t.detail : '')); });
    d.appendChild(dl);
    var raw = card.reportedRaw || it.summary || '';
    if (raw) {
      var pre = widgets.el('pre', '__dtal-raw', raw);
      d.appendChild(pre);
      if (raw.split('\n').length > 6 || raw.length > 420) {
        var all = kit.button({ label: 'Show all', variant: 'ghost', size: 'sm', onClick: function() {
          var on = !pre.hasAttribute('data-all');
          if (on) pre.setAttribute('data-all', ''); else pre.removeAttribute('data-all');
          all.querySelector('.agnt-btn-label').textContent = on ? 'Show less' : 'Show all';
        } });
        d.appendChild(all);
      }
    }
  }

  function copyText(card) {
    var it = card.item;
    var lines = [];
    if (card.fixed) {
      lines.push(it.method + ' ' + it.path);
      lines.push('Before: ' + it.status + (it.detail ? ' · ' + it.detail : ''));
      lines.push('Retry: ' + card.fixedStatus + ' · observed on this page');
    } else {
      lines.push(incident.titleOf(card));
      var dt = incident.detailOf(card);
      if (dt) lines.push(dt);
      if (card.reported) lines.push('Before: ' + widgets.plural(card.swallowedCount || 1, 'injected failure', 'injected failures') + ', no error shown');
    }
    return lines.join('\n');
  }

  function writeClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(function() { return true; }, function() { return fallbackCopy(text); });
      }
    } catch (e) { /* fall through */ }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand && document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  function copy(card) {
    var btn = card.parts.copyBtn;
    var label = btn.querySelector('.agnt-btn-label');
    card.lastCopy = copyText(card);
    writeClipboard(card.lastCopy).then(function(ok) {
      label.textContent = ok === false ? 'Copy failed' : 'Copied';
      setTimeout(function() { label.textContent = 'Copy'; }, settings.COPIED_MS);
    });
  }

  function panelApi() {
    var ind = window.__devtool_indicator;
    return ind && typeof ind.switchTab === 'function' && typeof ind.togglePanel === 'function' ? ind : null;
  }

  // openErrors(fp): the card's permanent destination. Opens the panel on the
  // Errors tab and announces which incident the user came from, so the panel
  // can select it (devtool:incident-open { fp, incident }).
  function openErrors(fp) {
    var ind = panelApi();
    if (!ind) return false;
    ind.togglePanel(true);
    ind.switchTab('errors');
    var h = loopState.state.history[fp];
    try {
      document.dispatchEvent(new CustomEvent('devtool:incident-open', { detail: { fp: fp, incident: h && h.card ? incident.snapshotOf(h.card) : null } }));
    } catch (e) { /* old engines */ }
    return true;
  }

  return {
    sync: sync,
    updateAge: updateAge,
    copyText: copyText,
    panelApi: panelApi,
    openErrors: openErrors
  };
});
