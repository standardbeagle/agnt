// audit-security-panel.js: the three-state panel surface for the API security
// baseline — dry-run preview, then run with live progress and a Cancel button,
// then the combined page+API report.
//
// It drives the Go contract in ws_security.go / secaudit:
//   action "dry-run" -> security_response {mode:"report", report} describing what
//                       a run WOULD do (report.skipped routes, report.consent
//                       opt-ins, default off) — nothing is sent.
//   action "run"     -> security_progress {result:{phase, endpoints_total,
//                       endpoints_done, current, requests, findings, elapsed,
//                       cancelling}} pushed during the run, then a terminal
//                       security_response {mode:"report", report}.
//   action "cancel"  -> {mode:"cancelled", ...}; the run's own response then has
//                       stopped:"cancelled".
//   action "status"  -> {mode:"status", status:{state, progress, report}} to
//                       re-attach to a run this panel did not start.
//
// The honest disclaimer is shown in BOTH the preview and the report: this is a
// baseline for moving out of development, not a proof of security and not a
// penetration test. All state is kept out of the DOM text nodes we build, and
// untrusted strings from the report are set with textContent, never innerHTML.
(function() {
  'use strict';

  var DISCLAIMER = 'A security baseline to help move an app out of development. ' +
    'It finds common, obvious problems; it cannot prove the app is secure, and ' +
    'it is not a penetration test or a code review. A clean result means these ' +
    'checks found nothing, not that there is nothing to find.';

  function T(tokens) {
    tokens = tokens || {};
    var c = tokens.colors || {};
    return {
      fg: c.text || '#e6e6e6',
      dim: c.textDim || '#9aa0a6',
      bg: c.surface || '#1e1f22',
      line: c.border || '#3a3b3e',
      accent: c.active || '#4f8cff',
      warn: c.warning || '#e0a800',
      err: c.error || '#ff5c5c',
      ok: c.success || '#39b54a'
    };
  }

  function elem(tag, style, text) {
    var e = document.createElement(tag);
    if (style) e.setAttribute('style', style);
    if (text != null) e.textContent = text; // textContent: never interpret report text as HTML
    return e;
  }

  // open builds the panel into opts.root and drives it with opts.api:
  //   api.dryRun(cb(report, err))
  //   api.run(consent, onProgress(progress), onDone(report, err))  // consent: {state_change, del}
  //   api.cancel(cb(result, err))
  // Returns a controller { el, destroy }. Pure DOM + injected transport, so the
  // jstest can drive every state with a mock api and assert on the document.
  function open(opts) {
    opts = opts || {};
    var root = opts.root || document.body;
    var api = opts.api || {};
    var t = T(opts.tokens);
    var container = elem('div', 'font:13px/1.45 system-ui,sans-serif;color:' + t.fg + ';background:' + t.bg + ';border:1px solid ' + t.line + ';border-radius:8px;padding:14px;max-width:560px;');
    container.setAttribute('data-security-panel', '1');
    root.appendChild(container);

    var state = 'loading';
    var activeConsent = { state_change: false, del: false };

    function clear() { while (container.firstChild) container.removeChild(container.firstChild); }
    function heading(txt) {
      var h = elem('div', 'font-weight:600;font-size:14px;margin-bottom:6px;', txt);
      return h;
    }
    function disclaimer() {
      return elem('div', 'font-size:11px;color:' + t.dim + ';border-top:1px solid ' + t.line + ';margin-top:12px;padding-top:8px;', DISCLAIMER);
    }
    function button(label, bg, onClick) {
      var b = elem('button', 'font:inherit;cursor:pointer;border:1px solid ' + t.line + ';background:' + (bg || 'transparent') + ';color:' + t.fg + ';border-radius:6px;padding:5px 12px;margin-right:8px;', label);
      b.setAttribute('type', 'button');
      b.addEventListener('click', onClick);
      return b;
    }

    // ---- state: loading (dry-run in flight) ----
    function showLoading() {
      state = 'loading';
      clear();
      container.appendChild(heading('Security baseline — preparing…'));
      container.appendChild(elem('div', 'color:' + t.dim + ';', 'Asking the proxy what a run would do (nothing is sent yet).'));
    }

    // ---- state: preview (from the dry-run report) ----
    function showPreview(report) {
      state = 'preview';
      clear();
      report = report || {};
      container.appendChild(heading('Security baseline — before you run'));

      var target = report.target || report.upstream || '(the proxy’s configured dev upstream)';
      var tgt = elem('div', 'margin-bottom:8px;');
      tgt.appendChild(elem('span', 'color:' + t.dim + ';', 'Target: '));
      tgt.appendChild(elem('span', 'color:' + t.fg + ';', String(target)));
      container.appendChild(tgt);

      // Skips (report.skipped): routes that will not be probed.
      var skipped = report.skipped || report.skips || [];
      var skipWrap = elem('div', 'margin-bottom:8px;');
      skipWrap.appendChild(elem('div', 'color:' + t.dim + ';margin-bottom:2px;', 'Will be skipped (' + skipped.length + '):'));
      if (skipped.length) {
        var ul = elem('ul', 'margin:0 0 0 16px;padding:0;color:' + t.dim + ';');
        for (var i = 0; i < skipped.length && i < 12; i++) {
          var s = skipped[i];
          ul.appendChild(elem('li', '', typeof s === 'string' ? s : (s.route || s.reason || JSON.stringify(s))));
        }
        skipWrap.appendChild(ul);
      } else {
        skipWrap.appendChild(elem('div', 'color:' + t.dim + ';', 'Nothing matched the logout/payment/email skip rules.'));
      }
      container.appendChild(skipWrap);

      // Opt-ins (report.consent): data-changing, default OFF (unticked).
      var consent = report.consent || {};
      var optWrap = elem('div', 'margin-bottom:8px;');
      optWrap.appendChild(elem('div', 'color:' + t.dim + ';margin-bottom:4px;', 'Data-changing checks (off by default):'));
      function optRow(key, label, hint) {
        var row = elem('label', 'display:block;margin-bottom:3px;cursor:pointer;');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = false; // always unticked on open, whatever the server echoes
        cb.setAttribute('data-consent', key);
        cb.style.marginRight = '6px';
        cb.addEventListener('change', function() { activeConsent[key] = cb.checked; });
        row.appendChild(cb);
        row.appendChild(elem('span', '', label));
        if (hint) row.appendChild(elem('span', 'color:' + t.dim + ';', ' — ' + hint));
        return row;
      }
      optWrap.appendChild(optRow('state_change', 'Send state-changing requests (POST/PUT/PATCH)', 'creates or changes test data'));
      optWrap.appendChild(optRow('del', 'Send DELETE requests', 'may remove test data'));
      container.appendChild(optWrap);

      var actions = elem('div', 'margin-top:10px;');
      actions.appendChild(button('Run baseline', t.accent, function() { startRun(); }));
      actions.appendChild(button('Close', null, function() { destroy(); if (opts.onClose) opts.onClose(); }));
      container.appendChild(actions);
      container.appendChild(disclaimer());
    }

    // ---- state: running (progress + cancel) ----
    var progressEls = null;
    function showRunning() {
      state = 'running';
      clear();
      container.appendChild(heading('Security baseline — running'));
      var phase = elem('div', 'margin-bottom:4px;', 'Phase: starting…');
      var bar = elem('div', 'height:8px;background:' + t.line + ';border-radius:4px;overflow:hidden;margin:6px 0;');
      var fill = elem('div', 'height:100%;width:0%;background:' + t.accent + ';transition:width .2s;');
      bar.appendChild(fill);
      var counts = elem('div', 'color:' + t.dim + ';', '0 endpoints · 0 requests · 0 findings');
      var cancelBtn = button('Cancel', null, function() { doCancel(cancelBtn); });
      var actions = elem('div', 'margin-top:10px;');
      actions.appendChild(cancelBtn);
      container.appendChild(phase);
      container.appendChild(bar);
      container.appendChild(counts);
      container.appendChild(actions);
      progressEls = { phase: phase, fill: fill, counts: counts, cancel: cancelBtn };
    }
    function onProgress(p) {
      if (state !== 'running' || !progressEls || !p) return;
      var done = p.endpoints_done || 0, total = p.endpoints_total || 0;
      var pct = total > 0 ? Math.round((done / total) * 100) : (p.phase === 'done' ? 100 : 5);
      progressEls.fill.style.width = pct + '%';
      progressEls.phase.textContent = 'Phase: ' + (p.cancelling ? 'cancelling…' : (p.phase || 'working')) +
        (p.current ? ' — ' + p.current : '');
      progressEls.counts.textContent = done + (total ? '/' + total : '') + ' endpoints · ' +
        (p.requests || 0) + ' requests · ' + (p.findings || 0) + ' findings' +
        (p.elapsed != null ? ' · ' + Math.round(p.elapsed) + 's' : '');
      if (p.cancelling) progressEls.cancel.disabled = true;
    }
    function doCancel(btn) {
      if (btn) { btn.disabled = true; btn.textContent = 'Cancelling…'; }
      if (progressEls) progressEls.phase.textContent = 'Phase: cancelling…';
      if (api.cancel) api.cancel(function() { /* run's own onDone renders the stopped report */ });
    }
    function startRun() {
      showRunning();
      api.run(activeConsent, onProgress, function(report, err) {
        if (err) { showError(err); return; }
        showReport(report);
      });
    }

    // ---- state: report (combined page + API) ----
    function sevColor(sev) {
      if (sev === 'critical' || sev === 'high') return t.err;
      if (sev === 'medium') return t.warn;
      return t.dim;
    }
    function showReport(report) {
      state = 'report';
      clear();
      report = report || {};
      var stopped = report.stopped === 'cancelled';
      container.appendChild(heading('Security baseline — ' + (stopped ? 'cancelled' : 'report')));
      if (stopped) {
        container.appendChild(elem('div', 'color:' + t.warn + ';margin-bottom:6px;', 'The run was cancelled; this report covers only what finished.'));
      }
      var findings = report.findings || [];
      var found = findings.filter(function(f) { return f.status === 'found'; });
      var summary = elem('div', 'margin-bottom:8px;', found.length
        ? (found.length + ' issue' + (found.length > 1 ? 's' : '') + ' found across the page and API')
        : 'No issues from the checks that ran — a baseline pass, not a proof the app is secure.');
      container.appendChild(summary);

      if (found.length) {
        var list = elem('div', 'max-height:220px;overflow:auto;border:1px solid ' + t.line + ';border-radius:6px;');
        for (var i = 0; i < found.length; i++) {
          var f = found[i];
          var row = elem('div', 'padding:6px 8px;border-bottom:1px solid ' + t.line + ';');
          var top = elem('div', '');
          top.appendChild(elem('span', 'color:' + sevColor(f.severity) + ';font-weight:600;', (f.severity || 'info').toUpperCase()));
          top.appendChild(elem('span', 'color:' + t.dim + ';', '  ' + (f.side || '') + ' · ' + (f.check || '')));
          row.appendChild(top);
          if (f.what) row.appendChild(elem('div', 'color:' + t.fg + ';', f.what));
          if (f.where) row.appendChild(elem('div', 'color:' + t.dim + ';font-size:11px;', f.where));
          if (f.fix) row.appendChild(elem('div', 'color:' + t.ok + ';font-size:11px;', 'Fix: ' + f.fix));
          list.appendChild(row);
        }
        container.appendChild(list);
      }

      // Recommended mutation tests (a list; agnt does not run them).
      var rec = report.recommended || report.mutations || [];
      if (rec.length) {
        var recWrap = elem('div', 'margin-top:10px;');
        recWrap.appendChild(elem('div', 'color:' + t.dim + ';margin-bottom:2px;', 'Recommended mutation tests (not run — a list to work through): ' + rec.length));
        container.appendChild(recWrap);
      }

      var actions = elem('div', 'margin-top:10px;');
      actions.appendChild(button('Close', null, function() { destroy(); if (opts.onClose) opts.onClose(); }));
      container.appendChild(actions);
      container.appendChild(disclaimer());
    }

    function showError(err) {
      state = 'error';
      clear();
      container.appendChild(heading('Security baseline — could not run'));
      var msg = String(err || 'unknown error');
      if (/already running/i.test(msg)) msg = 'A security run is already in progress for this proxy. Wait for it to finish, or cancel it, before starting another.';
      container.appendChild(elem('div', 'color:' + t.err + ';', msg));
      var actions = elem('div', 'margin-top:10px;');
      actions.appendChild(button('Close', null, function() { destroy(); if (opts.onClose) opts.onClose(); }));
      container.appendChild(actions);
    }

    function destroy() {
      if (container.parentNode) container.parentNode.removeChild(container);
    }

    // kick off
    showLoading();
    if (api.dryRun) {
      api.dryRun(function(report, err) {
        if (err) { showError(err); return; }
        showPreview(report);
      });
    }

    return {
      el: container,
      destroy: destroy,
      // exposed for the host wiring and tests:
      _onProgress: onProgress,
      _state: function() { return state; }
    };
  }

  window.__devtool_security_panel = { open: open, DISCLAIMER: DISCLAIMER };
})();
