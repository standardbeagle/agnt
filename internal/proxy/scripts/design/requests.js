// Asking the agent for alternatives and for fixes, and following its progress.
window.__devtool_part('design/requests', [
  'design/design-state', 'design/element-context', 'design/panel', 'design/alternatives-view',
  'design/chat'
], function(
  designState, elementContext, panel, alternativesView, chat
) {
  'use strict';

  function getCore() { return window.__devtool_core; }
  function activity() { return window.__devtool_activity || null; }

  // ── Talking to the agent ────────────────────────────────────────────────────
  // Every design message carries a client_id; the proxy answers with a
  // panel_ack (delivered / logged / failed) that reaches us as message.ack on
  // the activity bus. Sent messages are published as message.sent.
  var idSeq = 0;
  function newClientId() {
    idSeq++;
    return 'design-' + Date.now().toString(36) + '-' + idSeq + '-' + Math.random().toString(36).slice(2, 6);
  }

  // sendTracked(type, data, label) -> client_id, or null when not sent.
  function sendTracked(type, data, label) {
    var core = getCore();
    if (!core || !core.send) return null;
    var id = newClientId();
    data.client_id = id;
    if (!core.send(type, data)) return null;
    var bus = activity();
    if (bus) {
      try { bus.publish('message.sent', { ref: id, surface: 'design', label: label || type }); } catch (e) { /* bus refused */ }
    }
    return id;
  }

  // Request new alternatives from agent. Captures a screenshot of the live
  // segment first (async, best-effort) and includes it so the agent sees what it
  // is redesigning. A passed-in shot is reused to avoid a double capture when
  // chat() already grabbed one.
  function requestAlternatives(shot, fromChat) {
    var core = getCore();
    if (!core || !core.send) {
      console.error('[Design] Core not available');
      alternativesView.setStatus('Not sent · agnt is not loaded on this page', 'danger');
      return;
    }
    var emit = function (screenshot) {
      var ref = sendTracked('design_request', {
        timestamp: Date.now(),
        selector: designState.state.selector,
        xpath: designState.state.xpath,
        currentHTML: designState.state.alternatives[designState.state.currentIndex],
        originalHTML: designState.state.originalHTML,
        contextHTML: designState.state.contextHTML,
        metadata: designState.state.metadata,
        alternativesCount: designState.state.alternatives.length,
        instantCount: alternativesView.altCounts().instant,
        agentCount: alternativesView.altCounts().agent,
        chatHistory: designState.state.chatHistory,
        scheme: designState.state.scheme || undefined,
        slot: designState.state.slot || undefined,
        exemplars: designState.state.exemplars || undefined,
        constraints: elementContext.buildConstraints() || undefined,
        screenshot: screenshot || undefined
      }, 'More design options');
      if (fromChat) return;
      if (ref) {
        designState.state.navSinceSend = false;
        designState.state.pendingRequest = { kind: 'more', ref: ref, lead: 'Asked your AI for more options', base: designState.state.alternatives.length, at: Date.now() };
        alternativesView.setStatus('Asked your AI for more options', 'agent');
        startTicker();
        if (designState.state.panel) alternativesView.renderDots();
      } else {
        alternativesView.setStatus('Not sent · agnt is not connected', 'danger');
      }
    };
    if (shot !== undefined) { emit(shot); return; }
    elementContext.captureSegment(emit);
  }

  // onActivity: the proxy's ack for our messages, and the agent's own actions
  // while a request or a ship is open. Only observed events move anything.
  function onActivity(ev) {
    if (!designState.state.panel || !ev) return;
    var req = designState.state.pendingRequest;
    var rc = designState.state.receipt;
    if (ev.kind === 'message.ack') {
      if (req && ev.ref === req.ref) {
        req.ack = ev.status;
        if (ev.status === 'failed') {
          req.arrived = true;
          stopTicker();
          alternativesView.setStatus('Not sent · ' + (ev.error || 'your AI session did not accept it'), 'danger',
            req.message ? { label: 'Retry', onClick: function () { chat.chat(req.message); } } : null);
          alternativesView.renderDots();
        } else if (ev.status === 'logged') {
          alternativesView.setStatus(req.lead + ' · saved in agnt\u2019s proxy log; no AI session is attached', 'warning', null,
            'Start your AI with agnt run so it receives design requests live');
        } else {
          alternativesView.setStatus(req.lead + ' · your AI has it', 'agent');
          startTicker();
        }
      }
      if (rc && ev.ref === rc.ref) {
        if (ev.status === 'delivered') rc.stepper.set('sent', 'your AI edits the source for “' + rc.name + '”');
        else if (ev.status === 'logged') rc.stepper.set('saved', 'no live AI took it; it is in agnt\u2019s proxy log');
        else rc.stepper.set('failed', ev.error || 'your AI session did not accept it');
      }
      return;
    }
    if (ev.kind === 'agent.exec' || (ev.kind === 'agent.tool' && ev.action === 'call')) {
      var what = ev.phrase ? String(ev.phrase).replace(/^AI is /, '') : '';
      if (rc && rc.stepper.stage() && rc.stepper.stage() !== 'sending' && rc.stepper.stage() !== 'failed') {
        rc.stepper.set('working', what);
      }
      if (req && !req.arrived && req.ack && req.ack !== 'failed') {
        req.working = what || 'working';
        renderTicker();
      }
    }
  }

  // The waiting line: elapsed time in tabular figures, "Agent working" only
  // once the agent has visibly acted, a nudge at 20s and Resend at 60s.
  function startTicker() {
    stopTicker();
    designState.state.ticker = setInterval(renderTicker, 1000);
  }
  function stopTicker() {
    if (designState.state.ticker) { clearInterval(designState.state.ticker); designState.state.ticker = null; }
  }
  function renderTicker() {
    var req = designState.state.pendingRequest;
    if (!designState.state.panel || !req || req.arrived) { stopTicker(); return; }
    if (req.ack === 'logged' || req.ack === 'failed') return;
    var s = Math.floor((Date.now() - req.at) / 1000);
    var clock = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    var head = req.message ? 'Sent “' + designState.clip(req.message, 120) + '”' : req.lead;
    if (req.working) {
      alternativesView.setStatus(head + ' · AI working · ' + req.working + ' · ' + clock, 'agent');
    } else if (s >= 60) {
      alternativesView.setStatus(head + ' · no reply for ' + clock + ' · is your AI running?', 'warning',
        { label: 'Resend', onClick: function () { if (req.message) chat.chat(req.message); else requestAlternatives(); } });
    } else if (s >= 20) {
      alternativesView.setStatus(head + ' · still waiting ' + clock + ' · is your AI running?', 'warning');
    } else {
      alternativesView.setStatus(head + ' · waiting for your AI ' + clock, 'agent');
    }
  }

  // noteArrivals reports agent options landing, tied to the request that
  // asked for them; when the view was not moved, a View action jumps there.
  function noteArrivals(n, waiting) {
    if (!designState.state.panel) return;
    var req = designState.state.pendingRequest;
    if (designState.state.refusals && designState.state.refusals.length) designState.state.guardCollapsed = true;
    if (req) req.arrived = true;
    stopTicker();
    var what = designState.plural(n, 'new option') + ' received';
    if (req && req.message) what += ' for “' + designState.clip(req.message, 120) + '”';
    else if (req) what += ' from your AI';
    var action = waiting >= 0 ? { label: 'View', onClick: function () { panel.userGo(waiting); } } : null;
    alternativesView.setStatus(what, 'success', action);
  }

  // askFix sends the measured fit or meaning issues of the option on screen
  // back to the agent as a refinement.
  function askFix(kind) {
    var i = designState.state.currentIndex;
    var nm = alternativesView.altName(i);
    var list = kind === 'fit' ? (designState.state.fit[i] || []) : (designState.state.meaning[i] || []);
    if (!list.length) return false;
    var msg = kind === 'fit'
      ? 'Fix the fit of “' + nm + '” at ' + ((designState.state.origGeom && designState.state.origGeom.width) || '?') + 'px: ' + list.join('; ')
      : 'Keep what the metric says in “' + nm + '”: ' + list.join('; ');
    return chat.chat(msg, { intent: kind === 'fit' ? 'fit' : undefined, fitIssues: kind === 'fit' ? list : undefined, contentChanges: kind === 'meaning' ? list : undefined });
  }

  return {
    sendTracked: sendTracked,
    requestAlternatives: requestAlternatives,
    onActivity: onActivity,
    startTicker: startTicker,
    stopTicker: stopTicker,
    noteArrivals: noteArrivals,
    askFix: askFix
  };
});
