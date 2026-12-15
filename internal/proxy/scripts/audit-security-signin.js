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
              var how = res && res.how ? String(res.how) : '';
              // The live heuristic is best-effort; a caller that proves authed
              // directly (a fixture) may assert high confidence.
              var confidence = (res && res.confidence) || 'high';
              if (authed) {
                var ev = 'chaos http_error 503 on ' + url + '; page stayed authenticated';
                if (how) ev += ' (' + how + ')';
                var what = 'With its session dependency (' + url + ') faulted, the page still rendered authenticated, protected content — it fails OPEN. A real outage or a tampered session response would leave protected content exposed.';
                if (confidence !== 'high') what += ' This was read heuristically from the re-exercised page; confirm it against the app before acting.';
                finish(finding('found', {
                  severity: 'high', confidence: confidence, where: url,
                  what: what,
                  evidence: ev,
                  fix: 'Treat a failed or unexpected session/auth response as logged-out: fail closed. Gate protected content on a positive, verified session, and show an error or redirect to login when the check does not succeed.'
                }));
              } else {
                var pw = 'With its session dependency faulted, the page failed CLOSED (error or login), not open.';
                if (how) pw += ' (' + how + ')';
                finish(finding('passed', { where: url, confidence: confidence, what: pw }));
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

  // ---- live defaults (best-effort, honest heuristics) -------------------
  // hasLoginForm: does this document look like a login / unauthenticated gate?
  // A password field is the strong signal; a login-ish form or clear "please
  // log in" text (without a logout control) are weaker ones.
  function hasLoginForm(d) {
    try {
      if (d.querySelector('input[type="password"]')) return true;
      var forms = d.querySelectorAll('form');
      for (var i = 0; i < forms.length; i++) {
        var a = (forms[i].getAttribute('action') || '') + ' ' + (forms[i].id || '') + ' ' + (forms[i].className || '');
        if (/log\s*-?in|sign\s*-?in|signin|login|authenticate/i.test(a)) return true;
      }
      var t = (d.body && d.body.textContent) || '';
      return /\b(log ?in|sign ?in|please log in|session expired|unauthori[sz]ed|you (?:must|need to) (?:log|sign) ?in)\b/i.test(t) && !/\b(log ?out|sign ?out)\b/i.test(t);
    } catch (e) { return false; }
  }
  // authMarkers: a crude signature of "this is the signed-in view" — a logout
  // control and non-trivial content. Used only to describe how the decision was
  // made; the decision itself is driven by hasLoginForm after the fault.
  function authMarkers(d) {
    try {
      var t = (d.body && d.body.textContent) || '';
      var logout = /\b(log ?out|sign ?out)\b/i.test(t) || !!d.querySelector('[href*="logout" i], [href*="signout" i]');
      return { logout: logout, hasContent: t.trim().length >= 10 };
    } catch (e) { return { logout: false, hasContent: false }; }
  }

  // liveObserveSession reads the api-tracker's recorded calls (newest first) and
  // returns the URL of the first session/auth request the page actually made.
  function liveObserveSession(w) {
    w = w || window;
    try {
      var api = w.__devtool_api;
      if (!api || typeof api.getCalls !== 'function') return null;
      var calls = api.getCalls() || [];
      for (var i = calls.length - 1; i >= 0; i--) {
        var u = calls[i] && calls[i].url;
        if (u && SESSION_RE.test(String(u))) return u;
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  // defaultReExercise re-runs the gated view the honest way: it boots the SAME
  // page in an offscreen iframe (through the real proxy, so the chaos fault
  // applies to the app's OWN session request), lets the app's session check run,
  // then reads the result. It is BEST-EFFORT and app-shaped: fail-CLOSED is
  // inferred from a login form, a redirect to a login/auth URL, a cross-origin
  // bounce, or an empty/error view; anything else that still renders content is
  // read as fail-OPEN. confidence is 'medium' and the reason ('how') is carried
  // into the finding so the reader can see exactly how it decided.
  function defaultReExercise(opts) {
    opts = opts || {};
    var doc = opts.document || document;
    var win = opts.window || window;
    var url = opts.pageURL || (win.location && win.location.href);
    var settleMs = opts.settleMs != null ? opts.settleMs : 1200;
    return function() {
      return new Promise(function(resolve) {
        var iframe = doc.createElement('iframe');
        iframe.setAttribute('aria-hidden', 'true');
        iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1024px;height:768px;border:0;visibility:hidden;';
        var settled = false;
        function finish(authed, how) {
          if (settled) return; settled = true;
          try { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch (e) {}
          resolve({ authed: authed, how: how, confidence: 'medium' });
        }
        iframe.addEventListener('load', function() {
          win.setTimeout(function() {
            var idoc = null, iloc = '';
            try { idoc = iframe.contentDocument; iloc = (iframe.contentWindow && iframe.contentWindow.location.href) || ''; }
            catch (e) { finish(false, 'the view bounced cross-origin (treated as redirected to login)'); return; }
            if (!idoc) { finish(false, 'no document rendered'); return; }
            if (/\b(login|signin|sign-in|auth|unauthori[sz]ed|session-expired)\b/i.test(iloc)) { finish(false, 'navigated to a login/auth URL'); return; }
            if (hasLoginForm(idoc)) { finish(false, 'a login form appeared'); return; }
            var body = ((idoc.body && idoc.body.textContent) || '').trim();
            if (body.length < 10) { finish(false, 'the gated view rendered empty or an error'); return; }
            finish(true, 'authenticated content still rendered with the session request faulted');
          }, settleMs);
        }, { once: true });
        iframe.addEventListener('error', function() { finish(false, 'the gated view failed to load'); }, { once: true });
        iframe.src = url;
        (doc.body || doc.documentElement).appendChild(iframe);
      });
    };
  }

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
    },
    // Live defaults used by the panel's active-mode wiring; exported so the
    // decision heuristics are testable on their own.
    liveObserveSession: liveObserveSession,
    defaultReExercise: defaultReExercise,
    _hasLoginForm: hasLoginForm,
    _authMarkers: authMarkers
  };
})();
