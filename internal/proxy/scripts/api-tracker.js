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
  // labelFetch returns [resource, options] with the probe header added, or
  // null to leave the call untouched.
  function labelFetch(resource, options, label) {
    try {
      var target = (resource && typeof resource.url === 'string') ? resource.url : String(resource);
      if (!sameOrigin(target)) return null;
      var base = (options && options.headers) ? options.headers
        : ((typeof Request !== 'undefined' && resource instanceof Request) ? resource.headers : undefined);
      var h = new Headers(base);
      h.set(PROBE_HEADER, label);
      var opts = {};
      if (options) { for (var k in options) { if (Object.prototype.hasOwnProperty.call(options, k)) opts[k] = options[k]; } }
      opts.headers = h;
      return [resource, opts];
    } catch (e) { return null; }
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
      return {
        timestamp: startTime,
        url: sanitizeUrl(fetchTarget(resource)),
        method: String(method).toUpperCase(),
        status: null,
        duration: null,
        ok: null,
        error: null
      };
    } catch (e) {
      return null;
    }
  }

  /**
   * Intercept fetch API
   */
  if (typeof originalFetch === 'function') {
    window.fetch = function(resource, options) {
      var startTime = Date.now();
      var call = describeFetch(resource, options, startTime);
      var args = arguments;
      var label = probeLabel();
      if (label) { var labelled = labelFetch(resource, options, label); if (labelled) args = labelled; }

      // The native call decides how a bad input fails (it rejects; it does
      // not throw), so it runs outside every try block of ours.
      var result = originalFetch.apply(this, args);
      if (!call || !result || typeof result.then !== 'function') { return result; }

      // Observe on a side branch and return the ORIGINAL promise: the page
      // sees the native resolution/rejection, never one routed through us.
      result.then(function(response) {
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
              meta.startTime = null;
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
      var xlabel = probeLabel();
      if (xlabel && sameOrigin(xhr.__devtool_probe_target)) xhr.setRequestHeader(PROBE_HEADER, xlabel);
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
    clear: clear
  };
})();
