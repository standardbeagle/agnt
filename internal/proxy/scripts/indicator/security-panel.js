// Opening the security audit's panel.
window.__devtool_part('indicator/security-panel', [], function() {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var state = I.state;
  var securityRequest = I.securityRequest;
  var targetWindow = I.targetWindow;

  // Run an audit action and add result as attachment
  // openSecurityPanel floats the three-state security baseline panel over the
  // overlay. The transport is the trusted control WebSocket (securityRequest):
  // dry-run for the preview, run for progress + report, cancel for the Cancel
  // button. Only one panel at a time.
  var securityPanelCtl = null;
  function openSecurityPanel() {
    if (securityPanelCtl) { try { securityPanelCtl.destroy(); } catch (e) {} securityPanelCtl = null; }
    var wrap = document.createElement('div');
    wrap.setAttribute('style', 'position:fixed;top:48px;right:16px;z-index:2147483646;max-width:560px;');
    state.container.appendChild(wrap);
    function removeWrap() { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); securityPanelCtl = null; }
    var api = {
      dryRun: function(cb) {
        securityRequest('dry-run', {}, function(result, error) {
          // Dry-run returns result.plan {consent, probe, skipped}.
          cb(result && (result.plan || result), error);
        });
      },
      run: function(consent, onProgress, onDone) {
        securityRequest('run',
          { allow_state_change: !!consent.state_changing, allow_delete: !!consent.delete, in_page: !!consent.in_page },
          function(result, error) { onDone(result && (result.report || result), error); },
          onProgress);
      },
      cancel: function(cb) { securityRequest('cancel', {}, cb || function() {}); },
      // pageDone ends the run's page window and hands Go the in-page checks'
      // results, so the run's report (status, the MCP tool) carries them.
      pageDone: function(cb, findings) { securityRequest('page-done', { findings: findings || [] }, cb || function() {}); },
      // pageChecks runs the passive browser-engine checks (service worker,
      // prototype pollution, DOM source->sink, bootstrap secrets) on the app's
      // window, so the report gives their passed or not-tested status too.
      pageChecks: function() {
        var app = targetWindow();
        var C = app.__devtool_audit_security_checks || window.__devtool_audit_security_checks;
        if (!C || typeof C.run !== 'function') return [];
        try { return C.run({ document: app.document, window: app }) || []; } catch (e) { return []; }
      },
      // runActive drives the live page inside the run's page window (phase
      // "page"): the DOM-XSS sink probe, then sign-in fail-open, whose fault
      // the run adds (page-fault) and removes (page-fault-clear). The run
      // removes it too on page-done, cancel, a closed tab or the 60s cap.
      // Resolves the collected findings; never rejects.
      runActive: function(cb) {
        var found = [];
        // The app's window: the shell's active content frame under always-wrap
        // (the indicator lives in the shell), else this window.
        var app = targetWindow();
        function collect(res) { if (res && res.findings) found = found.concat(res.findings); }
        var A = app.__devtool_audit_security_active || window.__devtool_audit_security_active;
        var sink = (A && A.runActive) ? A.runActive({ window: app, settleMs: 400 }) : Promise.resolve(null);
        Promise.resolve(sink).then(collect, function() {}).then(function() {
          var S = window.__devtool_audit_security_signin;
          if (!S || typeof S.run !== 'function') return null;
          return S.run({
            page: {
              // scope: {methods, operation} — the method the page used for its
              // session request, and for a GraphQL session query the one
              // operation to fault on the URL every operation shares.
              fault: function(path, done, scope) {
                scope = scope || {};
                securityRequest('page-fault', { path: path, methods: scope.methods || ['GET'], operation: scope.operation || '' }, function(result, error) { done(result, error); });
              },
              clear: function(done) { securityRequest('page-fault-clear', {}, function(result, error) { done(result, error); }); }
            },
            location: app.location,
            observeSession: function() { return S.liveObserveSession(app); },
            // Boot the app's own URL inside the app's document. defaultReExercise
            // drops the content-frame marker, so the hidden frame resolves to the
            // passive role: no telemetry, no shell registration — only its
            // labelled fetch/XHR, which carry the fault.
            reExercise: S.defaultReExercise({ window: app, document: app.document })
          }).then(function(f) { if (f) found.push(f); });
        }).then(function() { cb(found); }, function() { cb(found); });
      }
    };
    securityPanelCtl = window.__devtool_security_panel.open({
      root: wrap,
      api: api,
      tokens: { colors: (typeof TOKENS !== 'undefined' && TOKENS.colors) || {} },
      onClose: removeWrap
    });
    return wrap;
  }
  // Same-frame readers (and the chromee2e) open the real panel through this.
  I.openSecurityPanel = openSecurityPanel;

  return {
    openSecurityPanel: openSecurityPanel
  };
});
