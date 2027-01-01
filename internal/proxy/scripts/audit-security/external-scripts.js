// Reading the page's own script files ahead of the audit, and finding a match in them.
window.__devtool_part('audit-security/external-scripts', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;
  var auditUtils = window.__devtool_audit_utils;

  // Helper to check if script is a devtool script (filter from all audits)
  function isDevtoolScript(script) {
    // Check src attribute for devtool paths
    var src = script.getAttribute('src') || '';
    if (src.indexOf('__devtool') !== -1 || src.indexOf('devtool-mcp') !== -1) return true;

    // Check content for devtool markers
    var content = script.textContent || '';
    if (content.indexOf('__devtool') !== -1 &&
        (content.indexOf('window.__devtool') !== -1 ||
         content.indexOf('__devtool_core') !== -1 ||
         content.indexOf('__devtool_utils') !== -1)) return true;

    return false;
  }

  // === EXTERNAL SAME-ORIGIN SCRIPT PREFETCH ===
  // auditSecurity() is synchronous (auditAll() consumes its return value
  // directly), so external script bodies are fetched into a module-level
  // cache in the background. A caller that can wait (the security_audit
  // tool, the panel's Security action) waits for the cache with
  // whenScriptsReady() first; a call made while the fetch is still running
  // marks its result `provisional` and says so in its note. Same-origin only —
  // cross-origin script bodies are unreadable from the page and are reported
  // as a note. This cache is the one reader of script bodies:
  // audit-security-checks.js reads it too (externalScripts()).
  var EXT_MAX_FILES = 20;               // cap number of external files fetched
  var EXT_MAX_BYTES = 4 * 1024 * 1024;  // cap bytes scanned per file (a production bundle is often 0.5-2 MB)

  var externalScan = {
    state: 'idle',   // idle | loading | done
    fetched: [],     // { source, selector, content }
    total: 0,        // same-origin candidates found
    skipped: 0,      // candidates beyond EXT_MAX_FILES
    truncated: 0,    // files cut at EXT_MAX_BYTES
    errors: 0,       // fetch failures
    crossOrigin: 0   // cross-origin scripts (never fetched)
  };

  function startExternalScriptPrefetch() {
    if (externalScan.state !== 'idle') return;
    externalScan.state = 'loading';

    var candidates = [];
    try {
      var origin = window.location.origin;
      var scriptEls = pageDom.queryAll('script[src]');
      for (var i = 0; i < scriptEls.length; i++) {
        var s = scriptEls[i];
        if (isDevtoolScript(s)) continue;
        try {
          var u = new URL(s.src, origin);
          if (u.origin === origin) {
            candidates.push({ url: s.src, selector: auditUtils.getSelector(s) });
          } else {
            externalScan.crossOrigin++;
          }
        } catch (e) {
          // Invalid URL — skip
        }
      }
    } catch (e) {
      externalScan.state = 'done';
      return;
    }

    externalScan.total = candidates.length;
    if (candidates.length > EXT_MAX_FILES) {
      externalScan.skipped = candidates.length - EXT_MAX_FILES;
      candidates = candidates.slice(0, EXT_MAX_FILES);
    }

    if (candidates.length === 0 || typeof window.fetch !== 'function') {
      externalScan.state = 'done';
      return;
    }

    var remaining = candidates.length;
    candidates.forEach(function(c) {
      window.fetch(c.url, { credentials: 'same-origin' })
        .then(function(resp) {
          if (!resp.ok) throw new Error('http ' + resp.status);
          return resp.text();
        })
        .then(function(text) {
          if (text.length > EXT_MAX_BYTES) {
            text = text.substring(0, EXT_MAX_BYTES);
            externalScan.truncated++;
          }
          externalScan.fetched.push({ source: c.url, selector: c.selector, content: text });
        })
        .catch(function() {
          externalScan.errors++;
        })
        .then(function() {
          remaining--;
          if (remaining === 0) scanDone();
        });
    });
  }

  var readyWaiters = [];
  function scanDone() {
    externalScan.state = 'done';
    var w = readyWaiters; readyWaiters = [];
    for (var i = 0; i < w.length; i++) { try { w[i](); } catch (e) { /* a waiter's own fault */ } }
  }

  // whenScriptsReady starts the same-origin script fetch if needed and
  // resolves once it is done, or after timeoutMs (default 10s) — whichever
  // comes first. It never rejects.
  function whenScriptsReady(timeoutMs) {
    startExternalScriptPrefetch();
    return new Promise(function(resolve) {
      if (externalScan.state === 'done') { resolve(); return; }
      var settled = false;
      function go() { if (!settled) { settled = true; resolve(); } }
      readyWaiters.push(go);
      setTimeout(go, timeoutMs > 0 ? timeoutMs : 10000);
    });
  }

  // externalScripts is the cache as other readers see it.
  function externalScripts() {
    return { units: externalScan.fetched.slice(), pending: externalScan.state === 'loading' };
  }

  // locate turns a character offset into "line:col" (1-based), so a finding
  // in a minified one-line bundle still names where it is.
  function locate(content, index) {
    var line = 1, last = -1;
    for (var i = content.indexOf('\n'); i !== -1 && i < index; i = content.indexOf('\n', i + 1)) { line++; last = i; }
    return line + ':' + (index - last);
  }

  return {
    isDevtoolScript: isDevtoolScript,
    EXT_MAX_FILES: EXT_MAX_FILES,
    EXT_MAX_BYTES: EXT_MAX_BYTES,
    externalScan: externalScan,
    startExternalScriptPrefetch: startExternalScriptPrefetch,
    whenScriptsReady: whenScriptsReady,
    externalScripts: externalScripts,
    locate: locate
  };
});
