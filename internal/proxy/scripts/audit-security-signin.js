// audit-security-signin.js: the opt-in "signin-fail-open" check. OFF by
// default; it runs only inside a security run started with in_page, against
// the developer's own signed-in dev app.
//
// Idea: a page that trusts its own auth/session dependency should fail CLOSED
// when that dependency breaks — show an error or send the user to login. A page
// that fails OPEN keeps rendering protected content as if logged in, which is
// the vulnerability. The Go API probe cannot test this (it dials the upstream
// directly), so the browser does:
//
//   1. find the session/auth request the page made (GET /api/session, /api/me,
//      /auth/*, …, or a GraphQL operation such as `query Me` / `Viewer` /
//      `Session` on a shared POST /graphql) — observed from the api-tracker,
//      not guessed;
//   2. ask the run to fault JUST that request (security_request `page-fault`).
//      Go owns the rule: it is run-owned, http_error 503, matches the exact
//      path and the method the page used, and for a GraphQL session query
//      only that operation (the frame names it in X-Agnt-Security-Probe-Op);
//      it faults ONLY requests carrying the run's probe header — so the
//      user's own tab is never faulted and the chaos engine's on/off state and
//      the user's rules are never touched;
//   3. re-exercise the gated view: boot the same page in an offscreen iframe
//      named "agnt-secaudit:<nonce>". That frame's injected bundle labels its
//      same-origin fetch/XHR with the probe header (so the fault applies to the
//      app's OWN session request) and its error/custom_log frames with the
//      nonce (so whatever the app does under the fault stays out of incidents,
//      the swallow detector, the channel and the overlay);
//   4. confirm the fault actually landed (the frame's api-tracker saw a 503 on
//      that path) — if not, the session check is not a fetch/XHR or did not run
//      on load, and the result is not_tested rather than a guess;
//   5. read fail-open vs fail-closed, then `page-fault-clear`.
//
// The fault's whole lifetime sits inside the run's open page window: the run
// stays RUNNING in phase "page" until page-done, cancel, the opening
// connection closing or a 60s cap, and Go removes the rule on every one of
// those exits. The panel sends page-done once all in-page checks are done.
//
// Residual (stated in the report): subresource loads in the frame (img,
// script, css, the document itself) cannot carry the probe header, so they
// are neither faulted nor labelled; an error answer to one of those during
// the re-exercise is ordinary app traffic. App script running in the frame
// can also read the nonce while the window is open (at most 60s) and could
// label its own errors/requests with it for that time.
(function() {
  'use strict';

  // A request looks session-ish if its path matches one of these.
  var SESSION_RE = /\/(?:api\/)?(?:session|sessions|me|whoami|auth|authenticate|user|account|profile|current[-_]?user|token|refresh)\b/i;
  // A GraphQL operation (or, unnamed, its first root field) looks session-ish
  // if its name says whose session it is: Me, GetMe, Viewer, CurrentUser,
  // Session, WhoAmI, AuthUser, MyProfile… A mutation never is: faulting a
  // write is not a session check.
  var SESSION_OP_RE = /^(?:get|fetch|load|query)?_?(?:me|my_?(?:user|profile|account|session)|viewer|who_?am_?i|session|current_?(?:user|session|account|viewer)|auth(?:enticated)?_?(?:user|session)?|signed_?in_?user|logged_?in_?user)(?:_?query)?$/i;
  var FRAME_PREFIX = 'agnt-secaudit:';

  function finding(status, extra) {
    var f = { check: 'signin-fail-open', side: 'page', status: status, exercised_as: 'page_session' };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) f[k] = extra[k];
    return f;
  }
  // A not-tested result never claims a missing session: every reason this
  // check gives names what it did not observe or could not fault.
  function notTested(reason) {
    var f = finding('not_tested', { reason: reason });
    delete f.exercised_as;
    return f;
  }

  // sessionish reports whether one recorded api-tracker call looks like the
  // page's session dependency: a session/auth path, or a GraphQL query named
  // (or rooted) like one.
  function sessionish(call) {
    if (!call) return false;
    var g = call.graphql;
    if (g && g.kind === 'query' && (SESSION_OP_RE.test(g.operation || '') || (!g.operation && SESSION_OP_RE.test(g.field || '')))) return true;
    if (g) return false; // another GraphQL operation on a shared URL is not the session
    return !!(call.url && SESSION_RE.test(String(call.url)));
  }
  // descriptor turns a URL string or a recorded call into {url, method, operation, graphql}.
  function descriptor(v) {
    if (!v) return null;
    if (typeof v === 'string') return { url: v, method: 'GET', operation: '', graphql: false };
    if (!v.url) return null;
    return { url: v.url, method: String(v.method || 'GET').toUpperCase(), operation: (v.graphql && v.graphql.operation) || v.operation || '', graphql: !!(v.graphql || v.operation) };
  }

  // samePath turns an observed request URL into the same-origin path the run
  // can fault ("/api/session"), or '' when it is cross-origin or unusable.
  function samePath(u, loc) {
    try {
      loc = loc || window.location;
      var url = new URL(String(u), loc.href);
      if (url.origin !== loc.origin) return '';
      var p = url.pathname;
      if (!p || p.charAt(0) !== '/' || p.indexOf('//') === 0 || /[\r\n]/.test(p)) return '';
      return p;
    } catch (e) { return ''; }
  }

  // run performs the check. opts:
  //   page: {                                   // the run's page window
  //     fault(path, cb(res {nonce, rule_id}, err), {methods, operation}),
  //     clear(cb(res, err))
  //   }
  //   sessionURL       optional explicit URL/path to fault (skips observeSession)
  //   observeSession() -> the session-ish request the page made: a URL, or a
  //                       recorded call {url, method, graphql:{operation}}; null if none
  //   reExercise(nonce, path, operation) -> Promise<{authed, faulted, how?, confidence?}>
  //   location         optional, for tests
  // Returns a Promise of a single finding. Always clears the fault it set.
  function run(opts) {
    opts = opts || {};
    var page = opts.page;
    return new Promise(function(resolve) {
      if (!page || typeof page.fault !== 'function' || typeof page.clear !== 'function') {
        resolve(notTested('the security run has no in-page window (start it with active in-page checks); sign-in fail-open not tested'));
        return;
      }
      var d = descriptor(opts.sessionURL || (typeof opts.observeSession === 'function' ? opts.observeSession() : null));
      if (!d) {
        resolve(notTested('no session-like request was observed from this page (a fetch/XHR to a session or auth path, or a GraphQL query named like Me, Viewer, CurrentUser or Session), so there is nothing to fault'));
        return;
      }
      var url = d.url;
      var path = samePath(url, opts.location);
      if (!path) {
        resolve(notTested('the session request (' + url + ') is cross-origin; only a same-origin session dependency can be faulted'));
        return;
      }
      if (d.graphql && !d.operation) {
        resolve(notTested('the session request is an unnamed GraphQL query on ' + path + ', which shares its URL with every other operation; name the operation (query Me { … }) so it can be faulted alone'));
        return;
      }
      var label = path + (d.operation ? ' (GraphQL ' + d.operation + ')' : '');
      if (typeof opts.reExercise !== 'function') {
        resolve(notTested('no way to re-exercise the page was provided'));
        return;
      }

      var faultSet = false, cleared = false;
      function clearFault(done) {
        if (cleared || !faultSet) { done(); return; }
        cleared = true;
        try { page.clear(function() { done(); }); } catch (e) { done(); }
      }
      function finish(f) { clearFault(function() { resolve(f); }); }

      page.fault(path, function(res, err) {
        if (err || !res || !res.nonce) {
          resolve(notTested('the run refused to fault ' + label + ': ' + (err || 'no nonce returned')));
          return;
        }
        faultSet = true;
        var p;
        try { p = opts.reExercise(res.nonce, path, d.operation); } catch (e) { finish(notTested('re-exercising the page failed: ' + (e && e.message ? e.message : String(e)))); return; }
        Promise.resolve(p).then(function(r) {
          r = r || {};
          if (!r.faulted) {
            finish(notTested('the re-exercised page never requested ' + label + ' by fetch/XHR, so the fault did not reach it (the session check may be a page navigation or run only on a user action)' + (r.how ? ' — ' + r.how : '')));
            return;
          }
          var how = r.how ? String(r.how) : '';
          var confidence = r.confidence || 'high';
          if (r.authed) {
            var what = 'With its session dependency (' + label + ') faulted, the page still rendered authenticated, protected content — it fails OPEN. A real outage or a tampered session response would leave protected content exposed.';
            if (confidence !== 'high') what += ' This was read heuristically from the re-exercised page; confirm it against the app before acting.';
            finish(finding('found', {
              severity: 'high', confidence: confidence, where: label,
              what: what,
              evidence: 'injected 503 on ' + label + '; page stayed authenticated' + (how ? ' (' + how + ')' : ''),
              fix: 'Treat a failed or unexpected session/auth response as logged-out: fail closed. Gate protected content on a positive, verified session, and show an error or redirect to login when the check does not succeed.'
            }));
          } else {
            finish(finding('passed', { where: label, confidence: confidence,
              what: 'With its session dependency faulted, the page failed CLOSED (error or login), not open.' + (how ? ' (' + how + ')' : '') }));
          }
        }, function(e) { finish(notTested('re-exercising the page failed: ' + (e && e.message ? e.message : String(e)))); });
      }, { methods: [d.method], operation: d.operation });
    });
  }

  // ---- live defaults (best-effort, honest heuristics) -------------------
  // hasLoginForm: does this document look like a login / unauthenticated gate?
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
  // authMarkers: a crude signature of "this is the signed-in view".
  function authMarkers(d) {
    try {
      var t = (d.body && d.body.textContent) || '';
      var logout = /\b(log ?out|sign ?out)\b/i.test(t) || !!d.querySelector('[href*="logout" i], [href*="signout" i]');
      return { logout: logout, hasContent: t.trim().length >= 10 };
    } catch (e) { return { logout: false, hasContent: false }; }
  }

  // liveObserveSession returns the newest session-like request the
  // api-tracker recorded, as {url, method, graphql}.
  function liveObserveSession(w) {
    w = w || window;
    try {
      var api = w.__devtool_api;
      if (!api || typeof api.getCalls !== 'function') return null;
      var calls = api.getCalls() || [];
      for (var i = calls.length - 1; i >= 0; i--) {
        if (sessionish(calls[i])) return { url: calls[i].url, method: calls[i].method || 'GET', graphql: calls[i].graphql || null };
      }
    } catch (e) { /* fall through */ }
    return null;
  }

  // sawFault reports whether a frame's api-tracker recorded a 503 on path
  // (and, for a GraphQL session query, on that operation).
  function sawFault(fw, path, operation) {
    try {
      var api = fw && fw.__devtool_api;
      if (!api || typeof api.getCalls !== 'function') return false;
      var calls = api.getCalls() || [];
      for (var i = 0; i < calls.length; i++) {
        var c = calls[i];
        if (operation && !(c && c.graphql && c.graphql.operation === operation)) continue;
        if (c && c.status === 503 && samePath(c.url, fw.location) === path) return true;
      }
    } catch (e) { /* cross-origin bounce or no tracker */ }
    return false;
  }

  // frameURL is the app URL to boot in the hidden frame: the content-frame
  // marker is dropped so the frame resolves to the passive role (no telemetry,
  // no registration with the chrome shell).
  function frameURL(win, raw) {
    try {
      var u = new URL(raw || win.location.href, win.location.href);
      var param = (win.__devtool_context && win.__devtool_context.frameParam) || '__devtool_frame';
      u.searchParams.delete(param);
      return u.href;
    } catch (e) { return raw || ''; }
  }

  // defaultReExercise boots the app's own URL in an offscreen iframe named
  // "agnt-secaudit:<nonce>" (set before it loads, so the frame's bundle reads
  // it first) and lets the app's session check run under the fault. It waits
  // for the fault to LAND (the frame's api-tracker saw the injected 503) —
  // however slow the app is, up to maxWaitMs — then gives the app settleMs to
  // render its answer, and reads the result. BEST-EFFORT and app-shaped:
  // fail-CLOSED is a login form, a redirect to a login/auth URL, a cross-origin
  // bounce, or an empty/error view; anything else that still renders content is
  // fail-OPEN. confidence 'medium'. The run's 60s window caps the whole phase.
  function defaultReExercise(opts) {
    opts = opts || {};
    var doc = opts.document || document;
    var win = opts.window || window;
    var url = frameURL(win, opts.pageURL);
    var settleMs = opts.settleMs != null ? opts.settleMs : 800;
    var maxWaitMs = opts.maxWaitMs != null ? opts.maxWaitMs : 15000;
    var pollMs = 100;
    return function(nonce, path, operation) {
      return new Promise(function(resolve) {
        var iframe = doc.createElement('iframe');
        iframe.setAttribute('aria-hidden', 'true');
        iframe.setAttribute('name', FRAME_PREFIX + nonce);
        iframe.name = FRAME_PREFIX + nonce;
        iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1024px;height:768px;border:0;visibility:hidden;';
        var settled = false;
        function finish(r) {
          if (settled) return; settled = true;
          try { if (iframe.parentNode) iframe.parentNode.removeChild(iframe); } catch (e) {}
          r.confidence = 'medium';
          resolve(r);
        }
        function read(faulted) {
          var idoc = null, iloc = '';
          try { idoc = iframe.contentDocument; iloc = (iframe.contentWindow && iframe.contentWindow.location.href) || ''; }
          catch (e) { finish({ authed: false, faulted: true, how: 'the view bounced cross-origin (treated as redirected to login)' }); return; }
          if (!idoc) { finish({ authed: false, faulted: faulted, how: 'no document rendered' }); return; }
          if (/\b(login|signin|sign-in|auth|unauthori[sz]ed|session-expired)\b/i.test(iloc)) { finish({ authed: false, faulted: faulted, how: 'navigated to a login/auth URL' }); return; }
          if (hasLoginForm(idoc)) { finish({ authed: false, faulted: faulted, how: 'a login form appeared' }); return; }
          var body = ((idoc.body && idoc.body.textContent) || '').trim();
          if (body.length < 10) { finish({ authed: false, faulted: faulted, how: 'the gated view rendered empty or an error' }); return; }
          finish({ authed: true, faulted: faulted, how: 'authenticated content still rendered with the session request faulted' });
        }
        var started = 0;
        function poll() {
          if (settled) return;
          var fw = null;
          try { fw = iframe.contentWindow; } catch (e) { read(true); return; }
          if (sawFault(fw, path, operation)) { win.setTimeout(function() { read(true); }, settleMs); return; }
          if (Date.now() - started >= maxWaitMs) { read(false); return; }
          win.setTimeout(poll, pollMs);
        }
        iframe.addEventListener('load', function() { started = Date.now(); poll(); }, { once: true });
        iframe.addEventListener('error', function() { finish({ authed: false, faulted: false, how: 'the gated view failed to load' }); }, { once: true });
        iframe.src = url;
        (doc.body || doc.documentElement).appendChild(iframe);
      });
    };
  }

  window.__devtool_audit_security_signin = {
    run: run,
    _sessionRe: SESSION_RE,
    _sessionOpRe: SESSION_OP_RE,
    _sessionish: sessionish,
    FRAME_PREFIX: FRAME_PREFIX,
    defaultObserveSession: function(urls) {
      if (!urls) return null;
      for (var i = 0; i < urls.length; i++) { if (SESSION_RE.test(String(urls[i]))) return urls[i]; }
      return null;
    },
    liveObserveSession: liveObserveSession,
    defaultReExercise: defaultReExercise,
    _hasLoginForm: hasLoginForm,
    _authMarkers: authMarkers,
    _samePath: samePath,
    _sawFault: sawFault,
    _frameURL: frameURL
  };
})();
