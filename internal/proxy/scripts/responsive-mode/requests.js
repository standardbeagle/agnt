// Sending the findings to the agent, and following the receipt.
window.__devtool_part('responsive-mode/requests', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/content-frame', 'responsive-mode/findings', 'responsive-mode/headline',
  'responsive-mode/session'
], function(
  stage, settings, widgets, contentFrame, findings, headline, session
) {
  'use strict';

  function kit() { return window.__devtoolKit; }
  function getCore() { return window.__devtool_core; }

  // sendRequest hands off the measured break to the agent via the proxy WS
  // pipeline. Verdict, causes and payload are committed together: if causes
  // are still settling, they are measured now, at this width, first. A send
  // that never left the page says so — never a silent no-op.
  function sendRequest(onlyCause) {
    if (!findings.settled()) { findings.captureShifts(); }
    var core = getCore();
    var st = session.getState();
    var ref = 'resp-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
    var causes = onlyCause ? st.causes.filter(function(c) { return c.n === onlyCause.n; }) : st.causes;
    var tried = contentFrame.triedList();
    var ok = false;
    if (core && core.send) {
      ok = core.send('responsive_request', {
        ref: ref,
        width: st.width,
        headline: st.headline,
        pageWidth: st.pageWidth,
        viewportWidth: st.viewportWidth,
        overflow: st.overflow,
        causes: causes,
        reconciled: st.reconciled,
        residualPx: st.residualPx,
        tried: tried.map(function(t) { return { n: t.n, selector: t.selector, property: t.property, relax: t.relax }; }),
        previewOverflow: stage.state.preview ? stage.state.preview.overflow : undefined,
        shifts: st.shifts,
        selectors: st.selectors
      }) !== false;
    }
    if (ok) {
      var win = contentFrame.frameWin();
      stage.state.lastSent = {
        ref: ref,
        width: st.width,
        pageWidth: st.pageWidth,
        overflow: st.overflow,
        causeCount: causes.length,
        route: contentFrame.frameRoute(),
        at: Date.now(),
        outcome: '',
        compare: 'here',
        snapshot: win ? findings.captureSnapshot(win, st.width, st.pageWidth) : null
      };
      stage.state.sendError = '';
      startReceipt(ref, causes.length, st.width);
      var bus = window.__devtool_activity;
      if (bus) { bus.publish('message.sent', { ref: ref, surface: 'responsive', label: widgets.plural(causes.length, 'cause') + ' at ' + st.width + 'px' }); }
    } else {
      stage.state.sendError = core && core.send ? 'Not sent — agnt connection is down' : 'Not sent — agnt core not loaded';
      console.error('[Responsive] ' + stage.state.sendError);
    }
    session.renderAll();
    return { sent: ok, error: stage.state.sendError || undefined, lastSent: publicLastSent() };
  }

  function startReceipt(ref, n, width) {
    var k = kit();
    if (stage.state.stepper) { stage.state.stepper.destroy(); stage.state.stepper = null; }
    if (stage.state.pickupTimer) { clearTimeout(stage.state.pickupTimer); stage.state.pickupTimer = null; }
    if (!k) { return; }
    stage.state.stepper = k.stepper({ flow: 'check', compact: true, stage: 'sent', detail: widgets.plural(n, 'cause') + ' at ' + width + 'px' });
    stage.state.stepper.el.setAttribute('data-agnt-resp', 'stepper');
    stage.state.stepper.follow(ref);
    // A hint, not a stage: the receipt itself never advances on a timer.
    stage.state.pickupTimer = setTimeout(function() {
      stage.state.pickupTimer = null;
      if (stage.state.lastSent && stage.state.lastSent.ref === ref && stage.state.stepper && stage.state.stepper.stage() === 'sent') {
        stage.state.lastSent.quiet = true;
        headline.renderHeadline();
      }
    }, settings.NOT_PICKED_UP_MS);
  }

  function publicLastSent() {
    var s = stage.state.lastSent;
    if (!s) { return null; }
    return {
      ref: s.ref, width: s.width, pageWidth: s.pageWidth, overflow: s.overflow, causeCount: s.causeCount,
      route: s.route, at: s.at, outcome: s.outcome || '', hasSnapshot: !!s.snapshot
    };
  }

  return {
    sendRequest: sendRequest,
    publicLastSent: publicLastSent
  };
});
