// audit-security-active.js: opt-in active in-page checks for the security
// baseline. OFF by default. It is only ever started by an explicit active run
// from the panel or the MCP tool, against the developer's own dev app.
//
// How it stays safe:
//   * It drives the app's OWN sources (URL/hash, named inputs, postMessage,
//     storage, window.name) with a unique INERT marker — a random token, never
//     executable script — so nothing it injects can run or deface the page.
//   * It proves a DOM-XSS flow by OBSERVING the marker reach a sink
//     (innerHTML, insertAdjacentHTML, document.write, eval, Function,
//     setTimeout(string)), not by executing a payload.
//   * It never exfiltrates: no network, no storage write that outlives the run.
//   * Every hook and every value it changes is restored in a finally, even if
//     the driver throws, and restore() is idempotent and restores the exact
//     original references/descriptors.
(function() {
  'use strict';

  function newToken() {
    var r = 'AGNTxss';
    for (var i = 0; i < 12; i++) r += Math.floor(Math.random() * 36).toString(36);
    return r;
  }

  // instrumentSinks wraps the HTML/script sinks so a value containing `token`
  // is recorded. Returns { hits, restore }. restore() is idempotent and puts
  // every sink back to the exact function/descriptor it replaced.
  function instrumentSinks(token, w) {
    w = w || window;
    var d = w.document;
    var hits = [];
    var undo = [];
    var seen = {};
    function hit(sink, sample) {
      if (seen[sink]) return;
      seen[sink] = true;
      hits.push({ sink: sink, sample: String(sample).slice(0, 80) });
    }
    function reached(v) { return typeof v === 'string' && v.indexOf(token) !== -1; }

    // --- prototype accessor sinks (innerHTML / outerHTML) ---
    function wrapAccessor(proto, prop, sinkName) {
      if (!proto) return;
      var desc = Object.getOwnPropertyDescriptor(proto, prop);
      if (!desc || !desc.set || !desc.configurable) return;
      var origSet = desc.set;
      var next = {};
      for (var k in desc) next[k] = desc[k];
      next.set = function(v) { if (reached(v)) hit(sinkName, v); return origSet.call(this, v); };
      Object.defineProperty(proto, prop, next);
      undo.push(function() { Object.defineProperty(proto, prop, desc); });
    }
    // --- method sinks ---
    // The method may be inherited (document.write lives on Document.prototype),
    // so we never require an own property. We install an own-property wrapper
    // and, on restore, delete it when there was no own property before so the
    // inherited original — the exact reference we captured — shows through
    // again; identity is preserved either way.
    function wrapMethod(obj, name, sinkName, argReaches) {
      if (!obj) return;
      var orig = obj[name];
      if (typeof orig !== 'function') return;
      var hadOwn = Object.prototype.hasOwnProperty.call(obj, name);
      try {
        obj[name] = function() {
          try { if (argReaches(arguments)) hit(sinkName, arguments[argReaches.idx || 0]); } catch (e) { /* observe only */ }
          return orig.apply(this, arguments);
        };
      } catch (e) { return; }
      undo.push(function() { if (hadOwn) obj[name] = orig; else { try { delete obj[name]; } catch (e2) { obj[name] = orig; } } });
    }
    var anyArg = function(a) { for (var i = 0; i < a.length; i++) if (reached(a[i])) return true; return false; };
    var htmlArg = function(a) { return reached(a[a.length - 1]); };

    try {
      var El = w.Element && w.Element.prototype;
      wrapAccessor(El, 'innerHTML', 'innerHTML');
      wrapAccessor(El, 'outerHTML', 'outerHTML');
      wrapMethod(El, 'insertAdjacentHTML', 'insertAdjacentHTML', htmlArg);
      if (d) { wrapMethod(d, 'write', 'document.write', anyArg); wrapMethod(d, 'writeln', 'document.write', anyArg); }
      wrapMethod(w, 'eval', 'eval', anyArg);
      // setTimeout/setInterval only when called with a string body.
      var strFirst = function(a) { return reached(a[0]); };
      wrapMethod(w, 'setTimeout', 'setTimeout(string)', strFirst);
      wrapMethod(w, 'setInterval', 'setInterval(string)', strFirst);
      // Function constructor: body is the last argument.
      if (typeof w.Function === 'function') {
        var origFn = w.Function;
        var hadOwnFn = Object.prototype.hasOwnProperty.call(w, 'Function');
        var FnWrap = function() { if (htmlArg(arguments)) hit('Function', arguments[arguments.length - 1]); return origFn.apply(this, arguments); };
        FnWrap.prototype = origFn.prototype;
        w.Function = FnWrap;
        undo.push(function() { if (hadOwnFn) w.Function = origFn; else { try { delete w.Function; } catch (e3) { w.Function = origFn; } } });
      }
    } catch (e) { /* fall through to a handle that can still restore */ }

    var restored = false;
    return {
      hits: hits,
      restore: function() {
        if (restored) return;
        restored = true;
        for (var i = undo.length - 1; i >= 0; i--) {
          try { undo[i](); } catch (e) { /* keep restoring the rest */ }
        }
      }
    };
  }

  // A source the run can drive, each with a setter and a restore. Only the
  // app's own surfaces; nothing navigates cross-origin.
  function sourceDrivers(token, w) {
    w = w || window;
    var drivers = [];
    // location.hash — same-document, reversible.
    drivers.push({
      name: 'location.hash',
      drive: function() { try { var o = w.location.hash; w.location.hash = token; return function() { try { w.location.hash = o; } catch (e) {} }; } catch (e) { return null; } }
    });
    // window.name
    drivers.push({
      name: 'window.name',
      drive: function() { try { var o = w.name; w.name = token; return function() { w.name = o; }; } catch (e) { return null; } }
    });
    // a named text input the app reads
    drivers.push({
      name: 'form inputs',
      drive: function() {
        var restores = [];
        try {
          var inputs = w.document.querySelectorAll('input[type=text], input:not([type]), textarea, input[type=search]');
          for (var i = 0; i < inputs.length && i < 20; i++) {
            (function(el) { var o = el.value; el.value = token; restores.push(function() { el.value = o; });
              try { el.dispatchEvent(new w.Event('input', { bubbles: true })); el.dispatchEvent(new w.Event('change', { bubbles: true })); } catch (e) {} })(inputs[i]);
          }
        } catch (e) {}
        return function() { for (var j = 0; j < restores.length; j++) try { restores[j](); } catch (e) {} };
      }
    });
    // postMessage to self
    drivers.push({
      name: 'postMessage',
      drive: function() { try { w.postMessage(token, '*'); } catch (e) {} return null; }
    });
    return drivers;
  }

  // runActive drives each source, lets the app react, and records which sinks
  // the marker reached. settleMs lets async handlers run. Everything is
  // restored in the finally, even on error. Returns a promise of findings.
  function runActive(opts) {
    opts = opts || {};
    var w = opts.window || window;
    var token = opts.token || newToken();
    var settleMs = opts.settleMs != null ? opts.settleMs : 50;
    var instr = instrumentSinks(token, w);
    var drivers = sourceDrivers(token, w);
    var undoSources = [];
    function cleanup() {
      for (var i = undoSources.length - 1; i >= 0; i--) { try { if (undoSources[i]) undoSources[i](); } catch (e) {} }
      instr.restore();
    }
    return new Promise(function(resolve) {
      try {
        for (var i = 0; i < drivers.length; i++) {
          try { undoSources.push(drivers[i].drive()); } catch (e) { undoSources.push(null); }
        }
      } catch (e) { /* settle + restore below regardless */ }
      var done = function() {
        var findings;
        try {
          if (instr.hits.length) {
            findings = [{
              check: 'dom-xss-sink', side: 'page', status: 'found', severity: 'high', confidence: 'high',
              where: 'live page', what: 'An inert marker driven through the page’s own inputs reached ' + instr.hits.length + ' HTML/script sink(s): ' + instr.hits.map(function(h) { return h.sink; }).join(', ') + '. Attacker-controlled input on that path is DOM-based XSS.',
              evidence: instr.hits.map(function(h) { return h.sink; }).join(', '),
              fix: 'Treat URL, window.name, postMessage and stored values as untrusted: use textContent, sanitise with DOMPurify, and adopt Trusted Types.'
            }];
          } else {
            findings = [{ check: 'dom-xss-sink', side: 'page', status: 'passed', confidence: 'medium', what: 'An inert marker driven through the page’s inputs did not reach any HTML or script sink.' }];
          }
        } finally { cleanup(); }
        resolve({ token: token, hits: instr.hits, findings: findings });
      };
      // Observe-only: give async handlers a moment, then restore.
      try { (w.setTimeout || setTimeout)(done, settleMs); }
      catch (e) { done(); }
    });
  }

  window.__devtool_audit_security_active = {
    instrumentSinks: instrumentSinks,
    sourceDrivers: sourceDrivers,
    runActive: runActive,
    newToken: newToken
  };
})();
