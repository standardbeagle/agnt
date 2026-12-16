/**
 * API Call Tracking Module
 * Intercepts fetch and XMLHttpRequest to track API calls
 */

(function() {
  'use strict';

  var frameContext = window.__devtool_context;

  var MAX_ENTRIES = 100;
  var callBuffer = [];
  var originalFetch = window.fetch;
  var originalXHROpen = XMLHttpRequest.prototype.open;
  var originalXHRSend = XMLHttpRequest.prototype.send;

  // Security re-exercise frame labelling. In the offscreen frame the security
  // baseline names "agnt-secaudit:<nonce>", every same-origin fetch/XHR carries
  // the run's probe header, so the proxy faults only these requests and keeps
  // their answers out of incidents. Cross-origin requests are never labelled:
  // the nonce stays on this origin and a custom header must not force a CORS
  // preflight on the app's third-party calls. Outside that frame the label is
  // '' and nothing here runs.
  var PROBE_HEADER = 'X-Agnt-Security-Probe';
  function probeLabel() {
    try {
      var c = window.__devtool_core;
      return (c && typeof c.probeLabel === 'function') ? c.probeLabel() : '';
    } catch (e) { return ''; }
  }
  function sameOrigin(u) {
    try { return new URL(String(u), location.href).origin === location.origin; }
    catch (e) { return false; }
  }
  // A GraphQL app sends every operation to one URL, so the in-page sign-in
  // check cannot fault its session query by path alone. In the labelled frame
  // a same-origin call whose body names a GraphQL operation also carries that
  // name in PROBE_OP_HEADER, and the run's fault can match on it.
  var PROBE_OP_HEADER = 'X-Agnt-Security-Probe-Op';
  var GQL_NAME = /^[_A-Za-z][_0-9A-Za-z]{0,127}$/;
  var GQL_HEAD = /(?:^|[\s{}])(query|mutation|subscription)\s+([_A-Za-z][_0-9A-Za-z]*)/;
  var GQL_FIELD = /\{\s*(?:[_A-Za-z][_0-9A-Za-z]*\s*:\s*)?([_A-Za-z][_0-9A-Za-z]*)/;
  // graphqlOf reads a request body as a single GraphQL operation:
  // {operation: name or '', kind: 'query'|'mutation'|'subscription', field:
  // the first root field}. null for anything else (not JSON, a batch, no
  // query string, an oversized body).
  function graphqlOf(body) {
    try {
      if (typeof body !== 'string' || body.length > 262144) return null;
      var t = body.replace(/^\s+/, '');
      if (t.charAt(0) !== '{') return null;
      var j = JSON.parse(t);
      if (!j || typeof j !== 'object' || typeof j.query !== 'string') return null;
      var q = j.query.replace(/#[^\n]*/g, '');
      var head = GQL_HEAD.exec(q);
      var name = (typeof j.operationName === 'string' && GQL_NAME.test(j.operationName)) ? j.operationName
        : (head ? head[2] : '');
      var kind = head ? head[1] : (/^\s*\{/.test(q) ? 'query' : '');
      if (!kind) return null;
      var rest = head ? q.slice(head.index + head[0].length) : q;
      var field = GQL_FIELD.exec(rest);
      return { operation: name, kind: kind, field: field ? field[1] : '' };
    } catch (e) { return null; }
  }

  // labelFetch returns [resource, options] with the probe header added, or
  // null to leave the call untouched.
  function labelFetch(resource, options, label, op) {
    try {
      var target = (resource && typeof resource.url === 'string') ? resource.url : String(resource);
      if (!sameOrigin(target)) return null;
      var base = (options && options.headers) ? options.headers
        : ((typeof Request !== 'undefined' && resource instanceof Request) ? resource.headers : undefined);
      var h = new Headers(base);
      h.set(PROBE_HEADER, label);
      if (op) h.set(PROBE_OP_HEADER, op);
      var opts = {};
      if (options) { for (var k in options) { if (Object.prototype.hasOwnProperty.call(options, k)) opts[k] = options[k]; } }
      opts.headers = h;
      return [resource, opts];
    } catch (e) { return null; }
  }

  // ---------------------------------------------------------------------
  // api_initiator: who sent each of the app's own same-origin calls.
  // ---------------------------------------------------------------------
  // The security baseline names, beside an API finding, the control the user
  // last acted on before the call and the app code that made it. Only the
  // CONTENT frame (the app) reports: the chrome shell's calls are agnt's own,
  // and a passive frame has no socket. One frame per method+path per page
  // load, never for a probe-labelled call (the audit's own re-exercise), never
  // for a cross-origin call or an agnt route. The page cannot judge trust: the
  // proxy keeps a frame only from a trusted connection (decided at upgrade)
  // and drops it otherwise, so a public visitor cannot attribute a finding.
  //
  // Frame: { method, url: pathname (no query, so it keys like the endpoint
  // list), control: CSS selector, label: visible text or aria-label (never an
  // input's value), call_site: "file:line:col" }. A frame with neither control
  // nor call_site is not sent.
  var INITIATOR_WINDOW_MS = 1500;
  var INITIATOR_MAX = 500;
  var initiatorSent = {};
  var initiatorCount = 0;
  var lastAction = null; // { el, at }

  function initiatorOn() {
    try { return !!(frameContext && frameContext.isContent && frameContext.isContent()); }
    catch (e) { return false; }
  }

  function clip(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n) : s;
  }

  // actionTarget climbs from the event target to the control a user means.
  function actionTarget(el) {
    var cur = el;
    for (var i = 0; cur && i < 6; i++, cur = cur.parentElement) {
      if (cur.nodeType !== 1) continue;
      var tag = cur.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' ||
          tag === 'SUMMARY' || tag === 'FORM' || (cur.getAttribute && cur.getAttribute('role') === 'button')) {
        return cur;
      }
    }
    return el && el.nodeType === 1 ? el : null;
  }

  function controlLabel(el) {
    if (!el || !el.getAttribute) return '';
    var aria = el.getAttribute('aria-label');
    if (aria) return clip(aria, 120);
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      // Never the value: it is what the user typed.
      return clip(el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('name') || '', 120);
    }
    return clip(el.innerText != null && el.innerText !== '' ? el.innerText : el.textContent, 120);
  }

  function controlSelector(el) {
    try {
      var u = window.__devtool_utils;
      if (u && typeof u.generateSelector === 'function') {
        var s = u.generateSelector(el);
        if (s) return clip(s, 300);
      }
    } catch (e) { /* fall back below */ }
    var parts = [];
    for (var cur = el, i = 0; cur && cur.nodeType === 1 && i < 4; cur = cur.parentElement, i++) {
      var p = cur.tagName.toLowerCase();
      if (cur.id) { parts.unshift(p + '#' + cur.id); break; }
      var cls = (cur.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (cls.length) p += '.' + cls.join('.');
      parts.unshift(p);
    }
    return clip(parts.join(' > '), 300);
  }

  function noteAction(el) {
    var t = actionTarget(el);
    if (t) lastAction = { el: t, at: Date.now() };
  }

  if (initiatorOn()) {
    try {
      window.addEventListener('click', function(e) { noteAction(e.target); }, true);
      window.addEventListener('submit', function(e) { noteAction(e.submitter || e.target); }, true);
      window.addEventListener('keydown', function(e) { if (e.key === 'Enter') noteAction(e.target); }, true);
    } catch (e) { /* no listeners: reports carry call_site only */ }
  }

  // callSiteFrom returns the first stack frame outside agnt's own scripts as
  // "file:line:col": same-origin files as their path, others as origin+path,
  // never with a query string.
  function callSiteFrom(stack, origin) {
    var lines = String(stack || '').split('\n');
    var re = /((?:https?|file):\/\/[^\s()]+?):(\d+):(\d+)/;
    for (var i = 0; i < lines.length; i++) {
      var m = re.exec(lines[i]);
      if (!m) continue;
      var file = m[1];
      if (file.indexOf('/__devtool') !== -1 || file.indexOf('/__agnt') !== -1) continue;
      try {
        var u = new URL(file);
        // file: URLs have the opaque origin "null"; keep their scheme.
        file = (u.origin === origin ? '' : (u.origin === 'null' ? u.protocol + '//' : u.origin)) + u.pathname;
      } catch (e) {
        file = file.split('?')[0];
      }
      return clip(file + ':' + m[2] + ':' + m[3], 300);
    }
    return '';
  }

  function noteInitiator(method, target) {
    try {
      if (!initiatorOn() || probeLabel()) return;
      if (initiatorCount >= INITIATOR_MAX) return;
      var u = new URL(String(target), location.href);
      if (u.origin !== location.origin) return;
      var path = u.pathname;
      if (path.indexOf('/__devtool') === 0 || path.indexOf('/__agnt') === 0) return;
      method = String(method || 'GET').toUpperCase();
      var key = method + ' ' + path;
      if (initiatorSent[key]) return;
      var control = '', label = '';
      if (lastAction && Date.now() - lastAction.at <= INITIATOR_WINDOW_MS && lastAction.el && lastAction.el.isConnected !== false) {
        control = controlSelector(lastAction.el);
        label = controlLabel(lastAction.el);
      }
      var callSite = callSiteFrom(new Error().stack, location.origin);
      if (!control && !callSite) return;
      var core = window.__devtool_core;
      if (!core || typeof core.send !== 'function') return;
      initiatorSent[key] = true;
      initiatorCount++;
      core.send('api_initiator', { method: method, url: path, control: control, label: label, call_site: callSite });
    } catch (e) { /* attribution is best-effort; never touch the call */ }
  }

  // Page-load identity. Every call is stamped with the document load it was
  // made from (loadId: new on every load, reload or navigation, because the
  // bundle evaluates afresh) and the code revision within that load (rev:
  // bumped each time the page pulls a hot-module update, Vite's ?t=<ms> or a
  // webpack *.hot-update.* file). agent-loop.js compares them: a success from
  // the SAME load and revision as the failure is a retry, not a verified fix.
  var LOAD_ID = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  // loadAt: when this document load started (ms since epoch).
  var LOAD_AT = Math.round((window.performance && performance.timeOrigin) || Date.now());
  var rev = 0;
  var HOT_UPDATE = /\.hot-update\.(js|json)(\?|$)|[?&]t=\d{12,}(&|$)/;
  try {
    if (typeof PerformanceObserver === 'function') {
      new PerformanceObserver(function(list) {
        list.getEntries().forEach(function(e) { if (HOT_UPDATE.test(e.name || '')) rev++; });
      }).observe({ type: 'resource', buffered: false });
    }
  } catch (e) { /* no resource timing: reloads still count */ }
  function pageLoad() { return { loadId: LOAD_ID, loadAt: LOAD_AT, rev: rev }; }

  /**
   * Add call to buffer (circular)
   */
  function addCall(call) {
    if (call && !call.loadId) {
      call.loadId = LOAD_ID;
      call.loadAt = LOAD_AT;
      call.rev = rev;
    }
    callBuffer.push(call);
    if (callBuffer.length > MAX_ENTRIES) {
      callBuffer.shift();
    }
    // The proxy renders a top-level navigation as a chrome shell wrapping the
    // real page in a content <iframe>. The indicator UI runs in the shell, but
    // fetch/XHR happen in the content frame — so the shell's own buffer is
    // empty. Forward each captured call up to the shell (same-origin direct
    // reach; the proxy serves both frames) so its Network tab + badge update.
    // Best-effort; never let a forwarding failure break capture.
    if (frameContext.isContent()) {
      try {
        var ingest = frameContext.shellExport('__devtool_api_ingest');
        if (typeof ingest === 'function') {
          ingest(call);
        }
      } catch (e) { /* cross-origin / shell gone */ }
    }
  }

  /**
   * Truncate tokens from URLs for privacy
   */
  function sanitizeUrl(url) {
    try {
      // Resolve against the document URL, not the origin: a relative "items"
      // requested from /app/list/ is /app/list/items, not /items.
      var urlObj = new URL(String(url), window.location.href);
      var params = urlObj.searchParams;

      // Truncate sensitive parameters
      var sensitiveParams = ['token', 'api_key', 'apikey', 'key', 'secret', 'password', 'auth'];
      sensitiveParams.forEach(function(param) {
        if (params.has(param)) {
          params.set(param, '...');
        }
      });

      return urlObj.toString();
    } catch (e) {
      return String(url);
    }
  }

  // ==========================================================================
  // Replay capture (replaytest record, Pro)
  // ==========================================================================
  // The proxy logs every same-origin request itself, but a call to another
  // origin (a third-party API, an API on another port) goes straight from the
  // browser. While a replaytest recording is open, `record` writes an expiry
  // (ms since epoch) under REPLAY_CAPTURE_KEY in this origin's localStorage,
  // and each cross-origin response the page can read is reported to the proxy
  // as a replay_capture frame so the recording can replay it offline. The key
  // reaches every tab of the origin and survives navigation; the expiry bounds
  // a recording nobody stopped. Opaque (no-cors) responses are unreadable to
  // the page as well, so they are counted, never invented.
  var REPLAY_CAPTURE_KEY = '__agnt_replay_capture';
  var MAX_REPLAY_CAPTURE_BODY = 32 * 1024;
  var replayCaptureStats = { sent: 0, opaque: 0, unreadable: 0 };

  function replayCaptureOn() {
    try {
      var v = window.localStorage && window.localStorage.getItem(REPLAY_CAPTURE_KEY);
      return v !== null && v !== undefined && Number(v) > Date.now();
    } catch (e) {
      return false;
    }
  }

  function isCrossOrigin(url) {
    try {
      return new URL(String(url), window.location.href).origin !== window.location.origin;
    } catch (e) {
      return false;
    }
  }

  // requestBodySig mirrors the replay worker's sigOf: SHA-256 of a string
  // body, first 8 bytes as hex; '' for no body or a non-string one.
  function requestBodySig(body) {
    var c = window.crypto;
    if (typeof body !== 'string' || body === '' || !c || !c.subtle || typeof TextEncoder !== 'function') {
      return Promise.resolve('');
    }
    return c.subtle.digest('SHA-256', new TextEncoder().encode(body)).then(function(buf) {
      var a = new Uint8Array(buf), out = '';
      for (var i = 0; i < 8; i++) { var h = a[i].toString(16); out += h.length < 2 ? '0' + h : h; }
      return out;
    }, function() { return ''; });
  }

  function sendReplayCapture(call, contentType, body, reqBody, truncated = false) {
    if (typeof body !== 'string') { body = ''; }
    if (body.length > MAX_REPLAY_CAPTURE_BODY) {
      body = body.slice(0, MAX_REPLAY_CAPTURE_BODY);
      truncated = true;
    }
    return requestBodySig(reqBody).then(function(sig) {
      var core = window.__devtool_core;
      if (!core || typeof core.send !== 'function') { return; }
      core.send('replay_capture', {
        method: call.method,
        url: call.url,
        status: call.status,
        content_type: contentType || '',
        body: body,
        truncated: truncated,
        request_body_sig: sig
      });
      replayCaptureStats.sent++;
    });
  }

  async function captureFetchResponse(call, response, reqBody) {
    try {
      var preview = !call.ok && call.status >= 400;
      var replay = !frameContext.isChrome() && replayCaptureOn() && isCrossOrigin(call.url);
      if (!replay && !preview) { return; }
      if (response.type === 'opaque' || response.type === 'opaqueredirect') {
        replayCaptureStats.opaque++;
        return;
      }
      // clone() runs before the page's own handlers read the body: this
      // observer was attached to the promise before fetch returned it.
      var stream = response.clone().body;
      var bytes = new Uint8Array(MAX_REPLAY_CAPTURE_BODY);
      var used = 0, truncated = false;
      if (stream) {
        var reader = stream.getReader();
        for (;;) {
          var chunk = await reader.read();
          if (chunk.done) { break; }
          var part = chunk.value.subarray(0, bytes.length - used);
          bytes.set(part, used);
          used += part.length;
          truncated = part.length < chunk.value.length;
          if (truncated) {
            // A tee's cancellation can wait for the page's branch to finish.
            reader.cancel().catch(function() {});
            break;
          }
        }
      }
      var body = new TextDecoder().decode(bytes.subarray(0, used), { stream: used === bytes.length });
      if (preview) {
        call.responseBody = body.substring(0, 1024);
        try {
          var json = JSON.parse(body);
          call.errorMessage = json.error || json.message || json.detail || json.title || null;
        } catch (e) {}
      }
      if (replay) {
        await sendReplayCapture(call, response.headers.get('content-type'), body, reqBody, truncated);
      }
    } catch (e) {
      if (replay) { replayCaptureStats.unreadable++; }
    }
  }

  function captureXHRResponse(xhr, call, reqBody) {
    try {
      if (frameContext.isChrome() || !replayCaptureOn() || !isCrossOrigin(call.url)) { return; }
      // A status of 0 is a refused CORS read or a network failure: nothing
      // the page received, so nothing to replay.
      if (!xhr.status) { replayCaptureStats.opaque++; return; }
      if (xhr.responseType !== '' && xhr.responseType !== 'text') { replayCaptureStats.unreadable++; return; }
      sendReplayCapture(call, xhr.getResponseHeader('content-type'), xhr.responseText, reqBody);
    } catch (e) {
      replayCaptureStats.unreadable++;
    }
  }

  // The interceptors below observe; they must never change what the page's
  // own call does. Every piece of bookkeeping is wrapped so a surprise input
  // (a URL object, a Request, a non-string method, no argument at all) costs
  // at most a missing or partial record — the native call always runs with
  // the page's original arguments and its result is returned untouched.

  // fetchTarget reads the URL a fetch() input names: a string, a URL (or any
  // object whose string form is the URL), or a Request (.url).
  function fetchTarget(resource) {
    if (typeof resource === 'string') { return resource; }
    if (resource && typeof resource.url === 'string') { return resource.url; }
    return String(resource);
  }

  function recordCall(call) {
    try {
      if (!frameContext.isChrome()) { addCall(call); }
    } catch (e) { /* recording is best-effort */ }
  }

  function describeFetch(resource, options, startTime) {
    try {
      // Request objects carry their own method; explicit options still win.
      var method = (options && options.method) || (resource && resource.method) || 'GET';
      var call = {
        timestamp: startTime,
        url: sanitizeUrl(fetchTarget(resource)),
        method: String(method).toUpperCase(),
        status: null,
        duration: null,
        ok: null,
        error: null
      };
      var gql = graphqlOf(options && options.body);
      if (gql) call.graphql = gql;
      return call;
    } catch (e) {
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // chaos_feedback: the page showed an error for an injected failure.
  // ---------------------------------------------------------------------
  // The swallowed-error heuristic (daemon) raised every injected error that
  // no console error followed, so an app that shows its errors on screen and
  // logs nothing read as swallowing all of them. When a response carries the
  // proxy's X-Chaos-Injected header, the content frame watches the DOM for a
  // short while; an alert/status/live region, or new text that reads as an
  // error, is reported once as a custom_log frame marked chaos_feedback,
  // which the daemon counts as the app handling the fault. Never from the
  // chrome shell or the security audit's frame, and agnt's own UI is ignored.
  var FEEDBACK_WINDOW_MS = 1500;
  var FEEDBACK_TEXT = /\b(error|errors|failed|failure|fail|couldn['\u2019]?t|could not|cannot|can['\u2019]?t|unable|try again|went wrong|unavailable|denied|forbidden|not allowed|expired|timed out|offline|problem)\b/i;
  var FEEDBACK_ROLE = '[role="alert"],[role="alertdialog"],[role="status"],[aria-live="assertive"],[aria-live="polite"],[aria-invalid="true"]';

  function chaosInjected(get) {
    try { return String(get('X-Chaos-Injected') || '').toLowerCase() === 'true'; } catch (e) { return false; }
  }

  function feedbackText(node) {
    try {
      var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
      if (!el || !el.closest) return '';
      if (el.closest('[id^="__devtool"],[id^="__agnt"],[hidden],[aria-hidden="true"]')) return '';
      var text = String(el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) return '';
      if (el.closest(FEEDBACK_ROLE) || (el.querySelector && el.querySelector(FEEDBACK_ROLE))) return text;
      return FEEDBACK_TEXT.test(text) ? text : '';
    } catch (e) { return ''; }
  }

  function watchChaosFeedback(url, status) {
    try {
      if (frameContext.isChrome() || probeLabel()) return;
      var body = document.body;
      if (!body || typeof MutationObserver !== 'function') return;
      var done = false;
      var obs = null;
      var stop = function() { done = true; if (obs) obs.disconnect(); };
      obs = new MutationObserver(function(muts) {
        if (done) return;
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          var nodes = m.type === 'childList' ? m.addedNodes : [m.target];
          for (var j = 0; j < nodes.length; j++) {
            var text = feedbackText(nodes[j]);
            if (!text) continue;
            stop();
            var core = window.__devtool_core;
            if (!core || typeof core.send !== 'function') return;
            var path = url;
            try { path = new URL(String(url), location.href).pathname; } catch (e) {}
            core.send('custom_log', {
              level: 'info',
              message: 'chaos: the page showed error feedback for the injected ' + status + ' on ' + path + ': ' + text.slice(0, 160),
              chaos_feedback: true,
              fault_status: status,
              fault_url: path
            });
            return;
          }
        }
      });
      obs.observe(body, { childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ['role', 'aria-live', 'hidden', 'aria-hidden', 'class', 'style', 'aria-invalid'] });
      setTimeout(stop, FEEDBACK_WINDOW_MS);
    } catch (e) { /* detection is best-effort */ }
  }

  /**
   * Intercept fetch API
   */
  if (typeof originalFetch === 'function') {
    window.fetch = function(resource, options) {
      var startTime = Date.now();
      var call = describeFetch(resource, options, startTime);
      var label = probeLabel();
      var labelled = label ? labelFetch(resource, options, label, call && call.graphql ? call.graphql.operation : '') : null;
      if (call) noteInitiator(call.method, fetchTarget(resource));

      // The native call decides how a bad input fails (it rejects; it does
      // not throw), so it runs outside every try block of ours. Only a
      // same-origin call in the security re-exercise frame gets new args (the
      // probe header); every other call passes the caller's exact arguments.
      var result = labelled ? originalFetch.apply(this, labelled) : originalFetch.apply(this, arguments);
      if (!call || !result || typeof result.then !== 'function') { return result; }

      // Observe on a side branch and return the ORIGINAL promise: the page
      // sees the native resolution/rejection, never one routed through us.
      result.then(function(response) {
        try {
          if (response && response.headers && typeof response.headers.get === 'function' &&
              chaosInjected(function(n) { return response.headers.get(n); })) {
            watchChaosFeedback(call.url, response.status);
          }
        } catch (e) { /* detection is best-effort */ }
        try {
          call.status = response.status;
          call.ok = response.ok;
          call.duration = Date.now() - startTime;
          call.statusText = response.statusText;
          captureFetchResponse(call, response, options && options.body);
        } catch (e) { /* partial record is still worth keeping */ }
        recordCall(call);
      }, function(error) {
        try {
          call.status = 0;
          call.ok = false;
          call.duration = Date.now() - startTime;
          call.error = (error && error.message) || 'Network error';
        } catch (e) { /* partial record is still worth keeping */ }
        recordCall(call);
      });

      return result;
    };
  }

  /**
   * Intercept XMLHttpRequest
   */
  XMLHttpRequest.prototype.open = function(method, url) {
    try { this.__devtool_probe_target = url; } catch (e) {}
    try {
      this.__devtool_api = {
        method: String(method).toUpperCase(),
        url: sanitizeUrl(url),
        startTime: null
      };
    } catch (e) {
      this.__devtool_api = null;
    }
    return originalXHROpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function() {
    var xhr = this;

    try {
      if (xhr.__devtool_api) {
        xhr.__devtool_api.startTime = Date.now();
        xhr.__devtool_api.reqBody = arguments[0];

        // One loadend listener per XHR object, installed on its first send.
        // A page may reuse an XHR (open() + send() again); a listener added
        // per send would pile up and record every later request once per
        // earlier send, the stale ones with the earlier URL. The listener
        // reads the metadata of the request that just ended, which open()
        // replaced for this send.
        if (!xhr.__devtool_api_listening) {
          xhr.__devtool_api_listening = true;
          xhr.addEventListener('loadend', function() {
            var meta = xhr.__devtool_api;
            if (!meta || meta.startTime === null) return;
            try {
              var call = {
                timestamp: meta.startTime,
                url: meta.url,
                method: meta.method,
                status: xhr.status,
                statusText: xhr.statusText,
                duration: Date.now() - meta.startTime,
                ok: xhr.status >= 200 && xhr.status < 300,
                error: xhr.status === 0 ? 'Network error' : null
              };
              var xgql = graphqlOf(meta.reqBody);
              if (xgql) call.graphql = xgql;
              meta.startTime = null;
              if (xhr.status >= 400 && typeof xhr.getResponseHeader === 'function' &&
                  chaosInjected(function(n) { return xhr.getResponseHeader(n); })) {
                watchChaosFeedback(call.url, xhr.status);
              }
              captureXHRResponse(xhr, call, meta.reqBody);
              // Capture error response body (first 1KB) for 4xx/5xx
              if (xhr.status >= 400) {
                try {
                  var body = xhr.responseText || '';
                  call.responseBody = body.substring(0, 1024);
                  try {
                    var json = JSON.parse(body);
                    call.errorMessage = json.error || json.message || json.detail || json.title || null;
                  } catch (e) {}
                } catch (e) {}
              }
              recordCall(call);
            } catch (e) { /* recording is best-effort */ }
          });
        }
      }
    } catch (e) { /* never let bookkeeping stop the request */ }

    try {
      if (xhr.__devtool_api) noteInitiator(xhr.__devtool_api.method, xhr.__devtool_probe_target);
    } catch (e) { /* attribution is best-effort */ }

    try {
      var xlabel = probeLabel();
      if (xlabel && sameOrigin(xhr.__devtool_probe_target)) {
        xhr.setRequestHeader(PROBE_HEADER, xlabel);
        var xop = graphqlOf(arguments[0]);
        if (xop && xop.operation) xhr.setRequestHeader(PROBE_OP_HEADER, xop.operation);
      }
    } catch (e) { /* an unopened XHR throws in the native send below */ }

    return originalXHRSend.apply(this, arguments);
  };

  /**
   * Get all API calls
   */
  function getCalls() {
    return callBuffer.slice();
  }

  /**
   * Get failed calls (4xx/5xx status codes)
   */
  function getFailedCalls() {
    return callBuffer.filter(function(call) {
      return call.status >= 400 || call.status === 0;
    });
  }

  /**
   * Get slow calls (above threshold)
   */
  function getSlowCalls(threshold) {
    threshold = threshold || 2000; // Default 2 seconds
    return callBuffer.filter(function(call) {
      return call.duration && call.duration >= threshold;
    });
  }

  /**
   * Get repeated calls (same URL called multiple times)
   */
  function getRepeatedCalls(windowMs, minCount) {
    windowMs = windowMs || 30000; // Default 30 seconds
    minCount = minCount || 3; // Default 3 times

    var now = Date.now();
    var recentCalls = callBuffer.filter(function(call) {
      return (now - call.timestamp) <= windowMs;
    });

    // Group by method + URL
    var groups = {};
    recentCalls.forEach(function(call) {
      var key = call.method + ' ' + call.url;
      if (!groups[key]) {
        groups[key] = {
          url: call.url,
          method: call.method,
          count: 0,
          calls: [],
          totalDuration: 0
        };
      }
      groups[key].count++;
      groups[key].calls.push(call);
      groups[key].totalDuration += call.duration || 0;
    });

    // Filter groups with count >= minCount
    var repeated = [];
    for (var key in groups) {
      if (groups[key].count >= minCount) {
        groups[key].avgDuration = Math.round(groups[key].totalDuration / groups[key].count);
        repeated.push(groups[key]);
      }
    }

    // Sort by count (most repeated first)
    repeated.sort(function(a, b) {
      return b.count - a.count;
    });

    return repeated;
  }

  /**
   * Get statistics
   */
  function getStats() {
    var total = callBuffer.length;
    var failed = getFailedCalls().length;
    var slow = getSlowCalls(2000).length;
    var repeated = getRepeatedCalls(30000, 3);

    var totalDuration = 0;
    var successfulCalls = 0;
    callBuffer.forEach(function(call) {
      if (call.duration) {
        totalDuration += call.duration;
      }
      if (call.ok) {
        successfulCalls++;
      }
    });

    return {
      total: total,
      failed: failed,
      slow: slow,
      repeated: repeated.length,
      avgDuration: successfulCalls > 0 ? Math.round(totalDuration / successfulCalls) : 0,
      successRate: total > 0 ? Math.round((successfulCalls / total) * 100) : 100
    };
  }

  /**
   * Get calls by status code range
   */
  function getCallsByStatus(minStatus, maxStatus) {
    return callBuffer.filter(function(call) {
      return call.status >= minStatus && call.status <= maxStatus;
    });
  }

  /**
   * Get recent calls (last N seconds)
   */
  function getRecentCalls(seconds) {
    seconds = seconds || 60;
    var cutoff = Date.now() - (seconds * 1000);
    return callBuffer.filter(function(call) {
      return call.timestamp >= cutoff;
    });
  }

  /**
   * Clear all tracked calls
   */
  function clear() {
    callBuffer = [];
  }

  /**
   * Get deduplicated error summary
   */
  function getErrorSummary() {
    var failedCalls = getFailedCalls();
    var errors = {};

    failedCalls.forEach(function(call) {
      var key = call.method + ' ' + call.url + ' [' + call.status + ']';
      if (!errors[key]) {
        errors[key] = {
          method: call.method,
          url: call.url,
          status: call.status,
          error: call.error,
          count: 0,
          firstSeen: call.timestamp,
          lastSeen: call.timestamp,
          examples: []
        };
      }
      errors[key].count++;
      errors[key].lastSeen = call.timestamp;
      if (errors[key].examples.length < 3) {
        errors[key].examples.push({
          timestamp: call.timestamp,
          duration: call.duration
        });
      }
    });

    // Convert to array and sort by count
    var summary = [];
    for (var key in errors) {
      summary.push(errors[key]);
    }
    summary.sort(function(a, b) {
      return b.count - a.count;
    });

    return summary;
  }

  /**
   * Get sparkline data: request counts bucketed by second over a rolling window.
   * Returns { buckets: number[], window: number, maxBucket: number }
   */
  function getSparklineData(windowSec) {
    windowSec = windowSec || 60;
    var now = Date.now();
    var buckets = new Array(windowSec);
    var i;
    for (i = 0; i < windowSec; i++) {
      buckets[i] = 0;
    }
    var maxBucket = 0;
    for (i = 0; i < callBuffer.length; i++) {
      var call = callBuffer[i];
      var age = now - call.timestamp;
      if (age < 0 || age >= windowSec * 1000) continue;
      var idx = Math.floor(age / 1000);
      buckets[windowSec - 1 - idx]++;
    }
    for (i = 0; i < windowSec; i++) {
      if (buckets[i] > maxBucket) maxBucket = buckets[i];
    }
    return { buckets: buckets, window: windowSec, maxBucket: maxBucket };
  }

  // Shell-side ingest: content frames forward their captured calls here (see
  // addCall) because the indicator runs in the chrome shell — a separate window
  // from the content frame where fetch/XHR actually happen. Terminal sink: does
  // not re-forward (the shell has no parent shell), so no loop. Defined in every
  // frame for simplicity; only ever invoked on the shell by its content child.
  window.__devtool_api_ingest = function(call) {
    if (!call) { return; }
    callBuffer.push(call);
    if (callBuffer.length > MAX_ENTRIES) {
      callBuffer.shift();
    }
  };

  // Export API
  window.__devtool_api = {
    getCalls: getCalls,
    getFailedCalls: getFailedCalls,
    getSlowCalls: getSlowCalls,
    getRepeatedCalls: getRepeatedCalls,
    getStats: getStats,
    getCallsByStatus: getCallsByStatus,
    getRecentCalls: getRecentCalls,
    getErrorSummary: getErrorSummary,
    getSparklineData: getSparklineData,
    pageLoad: pageLoad,
    replayCaptureStats: function() {
      return { on: replayCaptureOn(), sent: replayCaptureStats.sent, opaque: replayCaptureStats.opaque, unreadable: replayCaptureStats.unreadable };
    },
    clear: clear,
    _callSiteFrom: callSiteFrom,
    _graphqlOf: graphqlOf
  };
})();
