// audit-security-checks.js: the browser-engine half of the security baseline.
//
// These four checks need the live DOM or JS runtime, so the Go engine
// (internal/secaudit) cannot run them. Each is listed in secaudit.Checks with
// Engine:"browser"; CHECK_IDS below must match that set exactly
// (TestBrowserChecks_RegistryMatchesShippedJS keeps the two in step). Every
// check returns findings in the Go Finding shape {check, side, status,
// severity, confidence, where, what, evidence, fix, reason} so the page and API
// halves render as one report. A check reports:
//   found      a real signal, confirmed as far as a passive read allows;
//   passed     the check ran and the page is clean;
//   not_tested the signal could not be read here, with the reason.
// This is a baseline, not a proof: it reads what the page already exposes and
// never drives inputs (that is audit-security-active.js, and it is opt-in).
(function() {
  'use strict';

  // The registry the Go side mirrors. Keep IDs and order in step with the
  // Engine:"browser" rows of secaudit.Checks.
  var CHECKS = [
    { id: 'service-worker', title: 'A service worker that can cache and replay responses' },
    { id: 'prototype-pollution', title: 'Script that merges input into objects by a key path (prototype pollution)' },
    { id: 'dom-xss-sink', title: 'Untrusted DOM input flowing to an HTML or script sink' },
    { id: 'sensitive-response-fields', title: 'Secrets or tokens in bootstrap JSON the page already holds' },
    // Active, opt-in (chaos): the passive pass reports it not_tested; the real
    // run lives in audit-security-signin.js and is driven in active mode.
    { id: 'signin-fail-open', title: 'Auth that fails open when its session dependency is faulted' }
  ];

  function finding(check, status, extra) {
    var f = { check: check, side: 'page', status: status };
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) f[k] = extra[k];
    return f;
  }

  // mask never lets a real secret value into a finding shown in the panel. The
  // Go side redacts again, so this is defence in depth, not the only guard.
  function mask(v) {
    v = String(v == null ? '' : v);
    if (v.length <= 4) return '****';
    return v.slice(0, 2) + '…' + v.slice(-2) + ' (' + v.length + ' chars)';
  }

  function doc(ctx) { return (ctx && ctx.document) || (typeof document !== 'undefined' ? document : null); }
  function win(ctx) { return (ctx && ctx.window) || (typeof window !== 'undefined' ? window : null); }

  // isDevtoolScript keeps agnt's own injected scripts out of the scan.
  function isDevtoolScript(content, src) {
    if (src && src.indexOf('__devtool') !== -1) return true;
    return content.indexOf('window.__devtool') !== -1 || content.indexOf('__devtool_audit') !== -1;
  }

  // sharedScripts is audit-security.js's same-origin external script cache
  // (the one reader of script bodies), so this module and the page audit see
  // the same scripts: {units, pending}. ctx.scanUnits, when given, wins.
  function sharedScripts(ctx) {
    if (ctx && ctx.scanUnits) return { units: ctx.scanUnits, pending: !!ctx.scriptsPending };
    var w = win(ctx);
    try {
      var A = w && w.__devtool_audit_security;
      if (A && typeof A.externalScripts === 'function') {
        if (typeof A.startExternalScripts === 'function') A.startExternalScripts();
        var x = A.externalScripts();
        return { units: x.units || [], pending: !!x.pending };
      }
    } catch (e) { /* no shared cache: inline scripts only */ }
    return { units: [], pending: false };
  }
  // unreadable is the not-tested reason when no script text could be read.
  function unreadable(ctx) {
    return sharedScripts(ctx).pending
      ? 'the page\'s same-origin scripts are still being fetched; run again in a moment'
      : 'no page scripts were readable';
  }

  // scanUnits returns the page's own script text: inline scripts, plus the
  // same-origin external scripts audit-security.js fetched (sharedScripts), so
  // this module never claims "no scripts" for a page whose bundle the page
  // audit already read.
  function scanUnits(ctx) {
    var units = [];
    var d = doc(ctx);
    if (d) {
      var scripts = d.querySelectorAll('script');
      for (var i = 0; i < scripts.length; i++) {
        var s = scripts[i];
        var type = (s.getAttribute('type') || '').toLowerCase();
        if (type && type !== 'text/javascript' && type !== 'module' && type !== 'application/javascript') continue;
        var content = s.textContent || '';
        if (!content) continue;
        var src = s.getAttribute('src') || '';
        if (isDevtoolScript(content, src)) continue;
        units.push({ content: content, source: src || 'inline script', selector: 'script' });
      }
    }
    var ext = sharedScripts(ctx).units;
    for (var j = 0; j < ext.length; j++) {
      var u = ext[j];
      if (u && u.content && !isDevtoolScript(u.content, u.source)) units.push(u);
    }
    return units;
  }

  // =========================================================================
  // service-worker
  // =========================================================================
  function checkServiceWorker(ctx) {
    var w = win(ctx);
    var units = scanUnits(ctx);
    var registers = [];
    for (var i = 0; i < units.length; i++) {
      if (/navigator\s*\.\s*serviceWorker\s*\.\s*register\s*\(/.test(units[i].content)) registers.push(units[i].source);
    }
    // The live signal (chromee2e): a worker controls this page right now.
    var controlled = false, canRead = false;
    try {
      if (w && w.navigator && 'serviceWorker' in w.navigator) {
        canRead = true;
        controlled = !!w.navigator.serviceWorker.controller;
      }
    } catch (e) { canRead = false; }

    if (!registers.length && !controlled) {
      if (!canRead && !units.length) {
        return [finding('service-worker', 'not_tested', { reason: unreadable(ctx) + ', and navigator.serviceWorker is unavailable here' })];
      }
      return [finding('service-worker', 'passed', { what: 'No service worker registration was found and none controls the page.' })];
    }
    var where = controlled ? 'this page (a worker controls it)' : (registers[0] || 'a page script');
    return [finding('service-worker', 'found', {
      severity: 'low',
      confidence: controlled ? 'high' : 'medium',
      where: where,
      what: 'A service worker is ' + (controlled ? 'controlling this page' : 'registered by the page') + '. A worker intercepts fetches and can cache and replay responses, so a cached authenticated response can be served to a later, different user of the browser, and a stale worker can keep serving old code.',
      evidence: controlled ? 'navigator.serviceWorker.controller is set' : ('serviceWorker.register in ' + (registers[0] || 'a script')),
      fix: 'Scope the worker narrowly, version the cache and clear it on activate, never cache responses to authenticated or user-specific requests, and make sure a new deploy takes over (skipWaiting / clients.claim with care).'
    })];
  }

  // =========================================================================
  // prototype-pollution
  // =========================================================================
  // A deep merge / set-by-path that copies source keys into a target without
  // refusing __proto__/constructor/prototype can let an attacker-controlled key
  // reach Object.prototype. This is a static heuristic (confidence low): it
  // flags the shape and the missing guard, not a proven exploit.
  function checkPrototypePollution(ctx) {
    var units = scanUnits(ctx);
    if (!units.length) return [finding('prototype-pollution', 'not_tested', { reason: unreadable(ctx) })];
    var guard = /__proto__|constructor|prototype|Object\.create\(\s*null\s*\)/;
    // A recursive copy: target[k] = ... with a for-in / Object.keys loop and a
    // recursive call, or a known deep-merge/set call.
    var deepLib = /\$\s*\.\s*extend\s*\(\s*(?:true|!0)\b|jQuery\s*\.\s*extend\s*\(\s*(?:true|!0)\b|_\s*\.\s*(?:merge|mergeWith|set|setWith|defaultsDeep)\s*\(|\bdeepmerge\s*\(|\bmergeDeep\s*\(/;
    var hits = [];
    for (var i = 0; i < units.length; i++) {
      var c = units[i].content;
      var hasLib = deepLib.test(c);
      // A hand-rolled recursive copy keyed by an iterated variable.
      var loop = /for\s*\(\s*(?:var\s+|let\s+|const\s+)?([A-Za-z_$][\w$]*)\s+in\s+/.exec(c) || /Object\s*\.\s*keys\s*\(/.test(c);
      var assignByKey = /\[\s*[A-Za-z_$][\w$]*\s*\]\s*=(?!=)/.test(c);
      var recurses = /\bfunction\s+([A-Za-z_$][\w$]*)[\s\S]{0,400}\b\1\s*\(/.test(c);
      var handRolled = loop && assignByKey && recurses;
      if ((hasLib || handRolled) && !guard.test(c)) {
        hits.push({ source: units[i].source, lib: hasLib });
      }
    }
    if (!hits.length) return [finding('prototype-pollution', 'passed', { what: 'No unguarded deep-merge or set-by-path pattern was found in the readable scripts.' })];
    return [finding('prototype-pollution', 'found', {
      severity: 'medium',
      confidence: 'low',
      where: hits[0].source,
      what: 'A script merges or sets values by a key taken from data without refusing the keys __proto__, constructor or prototype. If any of that data is attacker-controlled, it can write onto Object.prototype and change every object in the page. This is a static heuristic — confirm by hand.',
      evidence: hits[0].lib ? 'a deep-merge/set library call with no __proto__ guard in the same script' : 'a hand-rolled recursive key copy with no __proto__ guard',
      fix: 'Refuse the keys __proto__, constructor and prototype before assigning; build maps with Object.create(null) or Map; and keep merge/set libraries up to date.'
    })];
  }

  // =========================================================================
  // dom-xss-sink  (static source -> sink flow)
  // =========================================================================
  var SOURCES = [
    { re: /location\s*\.\s*hash/, name: 'location.hash' },
    { re: /location\s*\.\s*search/, name: 'location.search' },
    { re: /location\s*\.\s*href/, name: 'location.href' },
    { re: /\bdocument\s*\.\s*URL\b/, name: 'document.URL' },
    { re: /\bdocument\s*\.\s*referrer\b/, name: 'document.referrer' },
    { re: /\bwindow\s*\.\s*name\b/, name: 'window.name' },
    { re: /\.\s*getItem\s*\(/, name: 'localStorage/sessionStorage.getItem' },
    { re: /\bURLSearchParams\b/, name: 'URLSearchParams(location…)' },
    // a plain reference to location used as a value
    { re: /[^.\w]location\s*(?:\)|;|,|\+)/, name: 'location' }
  ];
  var SINKS = [
    { re: /\.\s*innerHTML\s*=(?!=)/, name: 'innerHTML' },
    { re: /\.\s*outerHTML\s*=(?!=)/, name: 'outerHTML' },
    { re: /insertAdjacentHTML\s*\(/, name: 'insertAdjacentHTML' },
    { re: /document\s*\.\s*write(?:ln)?\s*\(/, name: 'document.write' },
    { re: /\beval\s*\(/, name: 'eval' },
    { re: /new\s+Function\s*\(/, name: 'new Function' },
    { re: /\.\s*html\s*\(/, name: 'jQuery.html()' }
  ];
  // A sanitiser between source and sink lowers confidence a lot.
  var SANITISER = /DOMPurify|sanitize(?:Html|HTML|-html)?|escapeHtml|encodeURI(?:Component)?|textContent|createTextNode|\.setAttribute\(/;

  // statements splits on ; and newlines so a source and sink "flow" only when
  // they sit in the same statement, which keeps co-occurrence from firing
  // across unrelated code.
  function statements(src) {
    return src.split(/[;\n]/);
  }
  function checkDomXssSink(ctx) {
    var units = scanUnits(ctx);
    if (!units.length) return [finding('dom-xss-sink', 'not_tested', { reason: unreadable(ctx) })];
    var sawSink = false;
    for (var i = 0; i < units.length; i++) {
      var stmts = statements(units[i].content);
      for (var s = 0; s < stmts.length; s++) {
        var stmt = stmts[s];
        var sink = null;
        for (var k = 0; k < SINKS.length; k++) { if (SINKS[k].re.test(stmt)) { sink = SINKS[k]; break; } }
        if (!sink) continue;
        sawSink = true;
        for (var j = 0; j < SOURCES.length; j++) {
          if (SOURCES[j].re.test(stmt)) {
            var sanitised = SANITISER.test(stmt);
            return [finding('dom-xss-sink', 'found', {
              severity: sanitised ? 'medium' : 'high',
              confidence: sanitised ? 'low' : 'medium',
              where: units[i].source,
              what: 'Untrusted input from ' + SOURCES[j].name + ' flows into the ' + sink.name + ' sink in one statement' + (sanitised ? ', though a sanitiser is present — confirm it covers this path' : '') + '. If that input is attacker-controlled, it can run script in the page (DOM-based XSS).',
              evidence: SOURCES[j].name + ' → ' + sink.name,
              fix: 'Do not put untrusted values into HTML or script sinks. Use textContent, set attributes with setAttribute, or sanitise with a trusted library (DOMPurify) and a strict allow-list; prefer Trusted Types.'
            })];
          }
        }
      }
    }
    if (sawSink) return [finding('dom-xss-sink', 'passed', { what: 'HTML/script sinks are used, but none is fed an untrusted DOM source in the same statement (static read).' })];
    return [finding('dom-xss-sink', 'passed', { what: 'No HTML or script sink was fed an untrusted DOM source in the readable scripts.' })];
  }

  // =========================================================================
  // sensitive-response-fields  (secrets in bootstrap JSON the page holds)
  // =========================================================================
  var SENSITIVE_KEY = /^(?:.*_)?(password|passwd|secret|secretkey|token|accesstoken|refreshtoken|sessiontoken|apikey|api_key|privatekey|clientsecret|client_secret|ssn|creditcard|card_number|cardnumber|cvv|cvc)$/i;
  var STRONG_VALUE = /sk_live_|pk_live_|rk_live_|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{20,}|eyJ[A-Za-z0-9_\-]{10,}\./;

  function bootstrapBlobs(ctx) {
    var d = doc(ctx), w = win(ctx), out = [];
    if (d) {
      var tags = d.querySelectorAll('script[type="application/json"], script[type="application/ld+json"], script#__NEXT_DATA__, template[data-state]');
      for (var i = 0; i < tags.length; i++) out.push({ where: tags[i].id ? ('script#' + tags[i].id) : 'script[type=application/json]', text: tags[i].textContent || '' });
    }
    if (w) {
      var globals = ['__INITIAL_STATE__', '__PRELOADED_STATE__', '__NUXT__', '__APOLLO_STATE__', '__NEXT_DATA__', '__INITIAL_DATA__'];
      for (var g = 0; g < globals.length; g++) {
        try {
          if (w[globals[g]] != null && typeof w[globals[g]] === 'object') out.push({ where: 'window.' + globals[g], obj: w[globals[g]] });
        } catch (e) { /* cross-origin or getter throw: skip */ }
      }
    }
    return out;
  }
  // walk visits every string value with its key, bounded so a huge or cyclic
  // blob cannot wedge the scan.
  function walk(obj, onPair, budget) {
    var stack = [obj], seen = (typeof WeakSet !== 'undefined') ? new WeakSet() : null, n = 0;
    while (stack.length) {
      if (n++ > budget) return;
      var cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (seen) { if (seen.has(cur)) continue; seen.add(cur); }
      for (var k in cur) {
        if (!Object.prototype.hasOwnProperty.call(cur, k)) continue;
        var v = cur[k];
        if (typeof v === 'string') onPair(k, v);
        else if (v && typeof v === 'object') stack.push(v);
      }
    }
  }
  function inspectBlob(blob, hits) {
    function onPair(k, v) {
      if (!v) return;
      var keyHit = SENSITIVE_KEY.test(k) && v.length >= 6 && !/^(?:x{3,}|\*{3,}|redacted|null|undefined|false|true)$/i.test(v);
      var valHit = STRONG_VALUE.test(v);
      if (keyHit || valHit) hits.push({ where: blob.where, key: k, value: v, strong: valHit });
    }
    if (blob.obj) { walk(blob.obj, onPair, 20000); return; }
    var parsed = null;
    try { parsed = JSON.parse(blob.text); } catch (e) { parsed = null; }
    if (parsed && typeof parsed === 'object') walk(parsed, onPair, 20000);
  }
  function checkSensitiveFields(ctx) {
    var blobs = bootstrapBlobs(ctx);
    if (!blobs.length) return [finding('sensitive-response-fields', 'not_tested', { reason: 'the page holds no inline bootstrap JSON or known SSR state to read' })];
    var hits = [];
    for (var i = 0; i < blobs.length; i++) inspectBlob(blobs[i], hits);
    if (!hits.length) return [finding('sensitive-response-fields', 'passed', { what: 'Bootstrap JSON is present and no secret-looking field with a real value was found in it.' })];
    var h = hits[0];
    return [finding('sensitive-response-fields', 'found', {
      severity: 'high',
      confidence: h.strong ? 'high' : 'medium',
      where: h.where,
      what: 'The page ships ' + hits.length + ' secret-looking field' + (hits.length > 1 ? 's' : '') + ' to the browser in bootstrap data (for example "' + h.key + '"). Anything in this data is visible to every visitor and in view-source; a live key or token here is exposed.',
      evidence: h.key + ' = ' + mask(h.value),
      fix: 'Never send secrets, private keys or another user’s tokens in server-rendered state. Keep them server-side and expose only what the client truly needs; rotate anything that shipped.'
    })];
  }

  // signin-fail-open is an active, opt-in check (it injects a chaos fault on the
  // page's session dependency and re-exercises the page). The passive pass can't
  // do that safely, so it reports not_tested; the real run is in
  // audit-security-signin.js, driven only in active mode.
  function checkSigninFailOpen() {
    // Not exercised_as 'none': that reads as "needs a signed-in session",
    // and the reason it did not run is that it is opt-in.
    return [finding('signin-fail-open', 'not_tested', {
      reason: 'active check — tick "Active in-page checks" in the security panel to fault the session dependency and test whether auth fails open'
    })];
  }

  function run(ctx) {
    ctx = ctx || {};
    var out = [];
    var fns = [checkServiceWorker, checkPrototypePollution, checkDomXssSink, checkSensitiveFields, checkSigninFailOpen];
    for (var i = 0; i < fns.length; i++) {
      try { out = out.concat(fns[i](ctx) || []); }
      catch (e) {
        out.push(finding(CHECKS[i].id, 'not_tested', { reason: 'the check threw: ' + (e && e.message ? e.message : String(e)) }));
      }
    }
    return out;
  }

  window.__devtool_audit_security_checks = {
    CHECKS: CHECKS,
    run: run,
    _mask: mask
  };
})();
