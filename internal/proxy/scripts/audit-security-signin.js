// audit-security-signin.js: the opt-in "signin-fail-open" check, the one that
// uses agnt's chaos engine. OFF by default; only an explicit active run invokes
// it, against the developer's own signed-in dev app.
//
// Idea: a page that trusts its own auth/session dependency should fail CLOSED
// when that dependency breaks — show an error or send the user to login. A page
// that fails OPEN keeps rendering protected content as if logged in, which is
// the vulnerability. We test it the only faithful way (the Go API probe can't:
// its runner dials the upstream directly, bypassing the proxy and chaos):
//
//   1. find the session/auth request the page makes (GET /api/session, /api/me,
//      /auth/*, …) — observed, not guessed;
//   2. inject a chaos http_error fault on JUST that request, using the EXISTING
//      chaos engine over the control channel (add_rule / remove_rule) — never a
//      second injector;
//   3. re-exercise the gated view and observe whether protected content still
//      renders (fail open = found) or the page shows an error / login (fail
//      closed = passed);
//   4. remove the rule and restore the engine's prior enabled state in a
//      finally, so the page is left exactly as it was — even on error.
//
// The finding is page-exercised with the app's own session, so exercised_as is
// 'page_session'. Everything that actually does the work (the chaos client, how
// the session request is observed, how the page is re-exercised) is injected,
// so the decision logic + chaos lifecycle + restoration are testable with a
// fail-open fixture and a fail-closed twin.
//
// Residual (by design): the re-exercise faults the APP's OWN session request,
// so a 5xx the fault induces is NOT nonce-labelled (we don't issue that fetch);
// it is kept out of incidents by the secaudit ledger's probe-WINDOW correlation
// instead. That only holds if add_rule -> re-exercise -> remove_rule all happen
// inside the run's active window, so this never lets the chaos rule outlive the
// run: cleanup (remove_rule + restore enabled) runs immediately in a finally.
(function() {
  'use strict';

  // A request looks session-ish if its path matches one of these. Used only by
  // the default observeSession; a caller may pass sessionURL directly.
  var SESSION_RE = /\/(?:api\/)?(?:session|sessions|me|whoami|auth|authenticate|user|account|profile|current[-_]?user|token|refresh)\b/i;

  function finding(status, extra) {
    var f = { check: 'signin-fail-open', side: 'page', status: status, exercised_as: 'page_session' };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) f[k] = extra[k];
    return f;
  }

  // run performs the check. opts:
  //   chaos: {
  //     status(cb(snapshot, err)),       // snapshot.enabled + snapshot.rules
  //     enable(cb(_, err)),              // turn the engine on
  //     disable(cb(_, err)),             // turn it off
  //     addRule(rule, cb(_, err)),       // rule: a ChaosRule object
  //     removeRule(ruleId, cb(_, err))   // clean per-rule undo
  //   }
  //   sessionURL   optional explicit path/URL to fault (skips observeSession)
  //   observeSession()  -> a session-ish request URL the page made, or null
  //   reExercise()      -> Promise<{authed: bool}>: re-run the gated view under
  //                        the active fault and report whether protected content
  //                        still shows (authed === fail open)
  //   label        optional probe label (ProbeLabelHeader value) to tag the rule
  // Returns a Promise of a single finding. Restores chaos in a finally.
  function run(opts) {
    opts = opts || {};
    var chaos = opts.chaos;
    return new Promise(function(resolve) {
      if (!chaos || typeof chaos.addRule !== 'function') {
        resolve(finding('not_tested', { exercised_as: 'none', reason: 'the chaos engine is not reachable from this page; sign-in fail-open not tested' }));
        return;
      }
      var url = opts.sessionURL || (typeof opts.observeSession === 'function' ? opts.observeSession() : null);
      if (!url) {
        resolve(finding('not_tested', { exercised_as: 'none', reason: 'no session/auth request was observed from this page, so there is nothing to fault; load a signed-in page first' }));
        return;
      }
      if (typeof opts.reExercise !== 'function') {
        resolve(finding('not_tested', { exercised_as: 'none', reason: 'no way to re-exercise the page was provided' }));
        return;
      }

      var ruleID = 'agnt-secaudit-signin-' + Math.random().toString(36).slice(2, 10);
      var rule = {
        id: ruleID,
        name: 'secaudit sign-in fail-open probe',
        type: 'http_error',
        enabled: true,
        url_pattern: escapeRegExp(url),
        methods: ['GET'],
        probability: 1.0,
        error_codes: [503],
        error_message: opts.label || 'agnt security baseline: faulted session dependency'
      };

      var wasEnabled = true;    // assume on unless status tells us otherwise
      var statusKnown = false;

      // cleanup removes our rule and restores the engine's prior enabled state.
      // It is idempotent and swallows errors so a cleanup failure cannot mask
      // the finding (but it is always attempted).
      var cleanedUp = false;
      function cleanup(done) {
        if (cleanedUp) { done(); return; }
        cleanedUp = true;
        chaos.removeRule(ruleID, function() {
          if (statusKnown && !wasEnabled && typeof chaos.disable === 'function') {
            chaos.disable(function() { done(); });
          } else {
            done();
          }
        });
      }
      function finish(f) { cleanup(function() { resolve(f); }); }

      // Read engine state so we can restore it, then enable + add the rule.
      chaos.status(function(snap) {
        if (snap && typeof snap.enabled === 'boolean') { wasEnabled = snap.enabled; statusKnown = true; }
        var afterEnable = function() {
          chaos.addRule(rule, function(_, addErr) {
            if (addErr) { finish(finding('not_tested', { exercised_as: 'none', reason: 'could not inject the chaos fault: ' + addErr })); return; }
            // Re-exercise under the fault and judge fail-open vs fail-closed.
            var p;
            try { p = opts.reExercise(); } catch (e) { finish(errFinding(e)); return; }
            Promise.resolve(p).then(function(res) {
              var authed = !!(res && res.authed);
              if (authed) {
                finish(finding('found', {
                  severity: 'high', confidence: 'high', where: url,
                  what: 'With its session dependency (' + url + ') faulted, the page still rendered authenticated, protected content — it fails OPEN. A real outage or a tampered session response would leave protected content exposed.',
                  evidence: 'chaos http_error 503 on ' + url + '; page stayed authenticated',
                  fix: 'Treat a failed or unexpected session/auth response as logged-out: fail closed. Gate protected content on a positive, verified session, and show an error or redirect to login when the check does not succeed.'
                }));
              } else {
                finish(finding('passed', { where: url, what: 'With its session dependency faulted, the page failed CLOSED (error or login), not open.' }));
              }
            }, function(e) { finish(errFinding(e)); });
          });
        };
        if (!wasEnabled && typeof chaos.enable === 'function') chaos.enable(afterEnable);
        else afterEnable();
      });
    });
  }

  function errFinding(e) {
    return finding('not_tested', { exercised_as: 'none', reason: 're-exercising the page failed: ' + (e && e.message ? e.message : String(e)) });
  }
  function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  window.__devtool_audit_security_signin = {
    run: run,
    _sessionRe: SESSION_RE,
    // defaultObserveSession scans a list of observed request URLs (newest first)
    // for the first session-ish one; the live wiring passes the api-tracker's
    // recorded calls.
    defaultObserveSession: function(urls) {
      if (!urls) return null;
      for (var i = 0; i < urls.length; i++) { if (SESSION_RE.test(String(urls[i]))) return urls[i]; }
      return null;
    }
  };
})();
