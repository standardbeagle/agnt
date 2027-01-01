// Checking every width in turn.
window.__devtool_part('responsive-mode/sweep', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/content-frame', 'responsive-mode/findings', 'responsive-mode/headline',
  'responsive-mode/session'
], function(
  stage, settings, widgets, contentFrame, findings, headline, session
) {
  'use strict';

  function T() { return window.__devtoolTokens; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }

  // ---------------------------------------------------------------------------
  // Sweep: measure the live page at every preset and breakpoint (both sides
  // of each breakpoint), paint the ruler's health ribbon, and list one row
  // per width. Cancellable; completed rows are kept.
  // ---------------------------------------------------------------------------

  function sweepWidths() {
    var set = {};
    settings.PRESETS.forEach(function(p) { set[p.width] = true; });
    (stage.state.breakpoints || []).forEach(function(bp) {
      [bp, bp + 1].forEach(function(w) { if (w >= settings.MIN_WIDTH && w <= settings.MAX_WIDTH) { set[w] = true; } });
    });
    return Object.keys(set).map(Number).sort(function(a, b) { return a - b; });
  }

  function runAutoSweep() {
    if (stage.state.sweep) { return stage.state.sweep.promise; }
    if (!contentFrame.frameWin()) { renderSweepError('The framed page is not readable'); return Promise.resolve(null); }
    // Read the page's breakpoints now: a stylesheet can change without a
    // reload (hot reload), and the sweep must test both sides of the new ones.
    var rns = window.__devtool_responsive;
    if (rns && typeof rns.parseBreakpoints === 'function') {
      try { stage.state.breakpoints = rns.parseBreakpoints(contentFrame.frameWin()); } catch (e) { /* keep the last parsed set */ }
    }
    var widths = sweepWidths();
    var back = stage.state.width;
    var sw = { rows: [], cancelled: false, total: widths.length };
    stage.state.sweep = sw;
    if (stage.state.sweepBtn) { stage.state.sweepBtn.disabled = true; }
    renderSweepResults();
    sw.promise = new Promise(function(resolve) {
      var i = 0;
      function step() {
        if (sw.cancelled || i >= widths.length || !stage.state.open) { finish(); return; }
        session.applyWidth(widths[i]);
        setTimeout(function() {
          if (!stage.state.open) { finish(); return; }
          findings.captureShifts();
          var a = stage.state.analysis;
          sw.rows.push({ width: widths[i], overflow: a ? a.overflow : null, causes: a ? a.causes.length : 0, top: a && a.causes[0] ? a.causes[0].title : '' });
          i++;
          renderSweepResults();
          step();
        }, 60);
      }
      function finish() {
        stage.state.sweep = null;
        if (stage.state.sweepBtn) { stage.state.sweepBtn.disabled = false; }
        if (stage.state.open) { session.applyWidth(back); renderSweepResults(sw); session.emitState(); }
        resolve(sw.rows);
      }
      step();
    });
    return sw.promise;
  }

  function renderSweepError(msg) {
    if (!stage.state.resultsPane) { return; }
    stage.state.resultsPane.textContent = msg;
    stage.state.resultsPane.style.color = V('dangerFg');
    stage.state.resultsPane.style.display = 'block';
    session.layoutStage();
  }

  function renderSweepResults(done) {
    var pane = stage.state.resultsPane;
    var sw = stage.state.sweep || done;
    if (!pane || !sw) { return; }
    var wasHidden = pane.style.display === 'none';
    pane.textContent = '';
    pane.style.color = V('text');
    pane.style.display = 'block';
    var head = widgets.el('div', 'display: flex; align-items: center; gap: 10px; margin-bottom: 4px;');
    var breaking = sw.rows.filter(function(r) { return r.overflow > 0; }).length;
    head.appendChild(widgets.el('span', type('bodyStrong'), stage.state.sweep
      ? 'Checking ' + (sw.rows.length + 1 > sw.total ? sw.total : sw.rows.length + 1) + ' of ' + sw.total + '…'
      : (breaking ? widgets.plural(breaking, 'width') + ' of ' + sw.rows.length + ' break' : 'All ' + sw.rows.length + ' widths fit') + (sw.cancelled ? ' · cancelled' : '')));
    if (stage.state.sweep) { head.appendChild(headline.linkBtn('Cancel', function() { sw.cancelled = true; })); }
    else { head.appendChild(headline.linkBtn('Close', function() { pane.style.display = 'none'; session.layoutStage(); })); }
    pane.appendChild(head);
    var list = widgets.el('div', 'display: flex; flex-wrap: wrap; gap: 6px;');
    sw.rows.forEach(function(r) {
      var bad = r.overflow > 0;
      var row = widgets.el('button', 'all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 8px;' +
        ' background: ' + V(bad ? 'dangerBg' : 'successBg') + '; box-shadow: inset 0 0 0 1px ' + V(bad ? 'dangerBorder' : 'successBorder') + ';' +
        ' ' + type('control') + ' font-variant-numeric: tabular-nums; color: ' + V('text') + ';');
      row.type = 'button';
      row.setAttribute('data-agnt-resp', 'sweep-row');
      row.appendChild(widgets.el('span', 'font-weight: 700;', r.width + 'px'));
      row.appendChild(widgets.el('span', 'color: ' + V(bad ? 'dangerFg' : 'successFg') + ';', bad ? '+' + r.overflow + 'px · ' + widgets.plural(r.causes, 'cause') : 'fits'));
      row.title = bad && r.top ? 'Top cause: ' + r.top : '';
      row.addEventListener('click', function() { session.applyWidth(r.width); });
      list.appendChild(row);
    });
    pane.appendChild(list);
    if (wasHidden) { session.layoutStage(); }
  }

  return {
    runAutoSweep: runAutoSweep
  };
});
