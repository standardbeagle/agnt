// Dev OIDC persona chip for the floating indicator (chrome role).
//
// When the project declares a dev-oidc block, the proxy serves an issuer at
// /__agnt/oidc. This chip shows which persona the app is signed in as and
// switches it: choosing one submits the issuer's switch form INTO the content
// frame, so the persona cookie is set and the app is sent back through its
// own login. It is the same POST the `devauth` MCP tool and the overlay's
// `:as` command make.
//
// The menu also lists "Other people": the project's persona handoffs
// (.agnt/handoffs/*.json), each another person's step of a multi-user flow.
// Pressing one asks the issuer to run it as that persona, through the proxy,
// while this browser stays signed in as the developer; the page is left as
// it is unless the handoff says "after": "reload". It is the same request
// the devauth tool's handoff action makes.
//
// The shell document sets window.__devtool_dev_oidc only when the proxy has an
// issuer mounted. Without it the chip never asks: /__agnt/oidc is then the
// app's path, and asking made the app 404 on every page load (a request of
// agnt's own that surfaced to the agent as an http_4xx warning).

(function() {
  'use strict';

  var PREFIX = '/__agnt/oidc';
  // Name given to the content frame when it has none, so a form can target it.
  var FRAME_TARGET = '__agnt_content';

  function contentFrame() {
    var ctx = window.__devtool_context;
    return ctx && ctx.contentFrame ? ctx.contentFrame() : null;
  }

  var theme = window.__devtoolTokens ? window.__devtoolTokens.theme() : {
    primary: '#6366f1', surface: '#ffffff', border: '#e2e8f0',
    text: '#1e293b', textMuted: '#64748b'
  };

  function fetchState() {
    if (!window.__devtool_dev_oidc) { return Promise.resolve(null); }
    return fetch(PREFIX + '/state', { credentials: 'same-origin', cache: 'no-store' })
      .then(function(resp) {
        var type = resp.headers.get('Content-Type') || '';
        if (!resp.ok || type.indexOf('application/json') !== 0) { return null; }
        return resp.json();
      })
      .then(function(st) {
        return st && Array.isArray(st.personas) && st.personas.length ? st : null;
      })
      .catch(function() { return null; });
  }

  // currentPage is the app's path in the content frame: handoffs match their
  // page pattern against it ("/requests/{id}").
  function currentPage() {
    var frame = contentFrame();
    try {
      if (frame && frame.contentWindow && frame.contentWindow.location.pathname) {
        return frame.contentWindow.location.pathname;
      }
    } catch (e) { /* cross-origin frame: use the shell's path */ }
    return window.location.pathname;
  }

  function jsonOrNull(resp) {
    var type = resp.headers.get('Content-Type') || '';
    return resp.ok && type.indexOf('application/json') === 0 ? resp.json() : null;
  }

  // fetchHandoffs lists the handoffs for page. A refusal (a caller that is
  // not the local developer) or an app 404 lists none.
  function fetchHandoffs(page) {
    if (!window.__devtool_dev_oidc) { return Promise.resolve([]); }
    return fetch(PREFIX + '/handoffs?page=' + encodeURIComponent(page), { credentials: 'same-origin', cache: 'no-store' })
      .then(jsonOrNull)
      .then(function(b) { return b && Array.isArray(b.handoffs) ? b.handoffs : []; })
      .catch(function() { return []; });
  }

  // runHandoff asks the issuer to run one handoff. It always resolves with a
  // result: {ok, message} on a run, {ok: false, error} on a refusal.
  function runHandoff(name, page) {
    var body = 'name=' + encodeURIComponent(name) + '&page=' + encodeURIComponent(page);
    return fetch(PREFIX + '/handoff', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body
    }).then(function(resp) {
      var type = resp.headers.get('Content-Type') || '';
      if (resp.ok && type.indexOf('application/json') === 0) { return resp.json(); }
      return resp.text().then(function(t) {
        return { ok: false, error: 'HTTP ' + resp.status + ': ' + String(t || '').trim() };
      });
    }).catch(function(e) { return { ok: false, error: String(e && e.message || e) }; });
  }

  // switchTo submits the switch form so that its response (a redirect to the
  // app's login path) loads in the content frame. Outside the wrapped shell
  // there is no content frame and the form targets this window.
  function switchTo(persona) {
    var frame = contentFrame();
    var form = document.createElement('form');
    form.method = 'POST';
    form.action = PREFIX + '/switch';
    if (frame) {
      if (!frame.name) { frame.name = FRAME_TARGET; }
      form.target = frame.name;
    }
    var input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'persona';
    input.value = persona;
    form.appendChild(input);
    form.style.display = 'none';
    document.body.appendChild(form);
    form.submit();
    form.remove();
    return form;
  }

  function label(p) {
    return p.display_name || p.name;
  }

  function create() {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-persona';
    wrap.style.cssText = 'position:relative;display:none;align-items:center;margin-left:auto;margin-right:4px;';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-persona-button';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.style.cssText = 'font:inherit;font-size:11px;padding:2px 8px;border-radius:999px;cursor:pointer;' +
      'border:1px solid ' + theme.border + ';background:' + theme.surface + ';color:' + theme.text + ';white-space:nowrap;';
    wrap.appendChild(btn);

    var menu = document.createElement('div');
    menu.className = '__devtool-persona-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    menu.style.cssText = 'position:absolute;top:100%;right:0;margin-top:4px;min-width:180px;z-index:1;padding:4px;' +
      'border:1px solid ' + theme.border + ';border-radius:8px;background:' + theme.surface + ';box-shadow:0 4px 12px rgba(0,0,0,.15);';
    wrap.appendChild(menu);

    function setOpen(open) {
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    var lastState = null;
    var lastHandoffs = [];
    var results = {}; // handoff name -> {ok, text}, kept across re-renders

    function renderHandoffs(list) {
      if (!list.length) { return; }
      var sep = document.createElement('div');
      sep.className = '__devtool-handoffs-head';
      sep.textContent = 'Other people';
      sep.style.cssText = 'margin:6px 4px 2px;padding-top:6px;border-top:1px solid ' + theme.border + ';' +
        'color:' + theme.textMuted + ';font-size:10px;text-transform:uppercase;letter-spacing:.05em;';
      menu.appendChild(sep);
      list.forEach(function(hv) {
        var row = document.createElement('div');
        row.className = '__devtool-handoff';
        row.dataset.handoff = hv.name;
        var run = document.createElement('button');
        run.type = 'button';
        run.className = '__devtool-handoff-run';
        run.setAttribute('role', 'menuitem');
        run.style.cssText = 'display:block;width:100%;text-align:left;font:inherit;font-size:12px;padding:6px 8px;border:0;' +
          'border-radius:6px;background:transparent;color:' + theme.text + ';cursor:pointer;';
        var title = document.createElement('div');
        title.textContent = '▶ ' + (hv.label || hv.name);
        var meta = document.createElement('div');
        meta.className = '__devtool-handoff-meta';
        meta.style.cssText = 'color:' + theme.textMuted + ';font-size:11px;';
        var who = (hv.persona_name || hv.persona || '') + ' (test persona)';
        if (hv.error) {
          meta.textContent = '✗ invalid: ' + hv.error;
          run.disabled = true;
        } else if (!hv.ready) {
          meta.textContent = who + ' · on ' + hv.page + ' only';
          run.disabled = true;
        } else {
          meta.textContent = who + ' · ' + (hv.requests || []).join(', ');
        }
        var status = document.createElement('div');
        status.className = '__devtool-handoff-status';
        status.setAttribute('role', 'status');
        status.style.cssText = 'font-size:11px;padding:0 8px 4px;';
        if (results[hv.name]) {
          status.textContent = results[hv.name].text;
          status.style.color = results[hv.name].ok ? '#15803d' : '#b91c1c';
        }
        if (run.disabled) { run.style.cursor = 'default'; run.style.opacity = '.6'; }
        run.appendChild(title);
        run.appendChild(meta);
        run.addEventListener('click', function(e) {
          e.stopPropagation();
          if (run.disabled) { return; }
          run.disabled = true;
          status.style.color = theme.textMuted;
          status.textContent = 'Running as ' + who + '…';
          runHandoff(hv.name, currentPage()).then(function(res) {
            var ok = !!(res && res.ok);
            var text = ok ? '✓ ' + res.message : '✗ ' + ((res && (res.error || res.message)) || 'failed');
            results[hv.name] = { ok: ok, text: text };
            status.textContent = text;
            status.style.color = ok ? '#15803d' : '#b91c1c';
            run.disabled = false;
            try { window.dispatchEvent(new CustomEvent('agnt:handoff', { detail: res })); } catch (err) { /* old browsers */ }
            var frame = contentFrame();
            if (ok && res.after === 'reload' && frame && frame.contentWindow) {
              frame.contentWindow.location.reload();
            }
          });
        });
        row.appendChild(run);
        row.appendChild(status);
        menu.appendChild(row);
      });
    }

    function render(st, handoffs) {
      lastState = st;
      if (handoffs) { lastHandoffs = handoffs; }
      if (!st) {
        wrap.style.display = 'none';
        return;
      }
      wrap.style.display = 'flex';
      var current = null;
      st.personas.forEach(function(p) { if (p.name === st.persona) { current = p; } });
      btn.textContent = 'as: ' + (current ? label(current) : 'choose');
      btn.title = current ? (current.email + (current.roles && current.roles.length ? ' · ' + current.roles.join(', ') : '')) : 'Choose a dev-oidc persona';

      while (menu.firstChild) { menu.removeChild(menu.firstChild); }
      st.personas.forEach(function(p) {
        var item = document.createElement('button');
        item.type = 'button';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', p.name === st.persona ? 'true' : 'false');
        item.dataset.persona = p.name;
        item.style.cssText = 'display:block;width:100%;text-align:left;font:inherit;font-size:12px;padding:6px 8px;border:0;' +
          'border-radius:6px;background:transparent;color:' + theme.text + ';cursor:pointer;';
        var name = document.createElement('div');
        name.textContent = label(p) + (p.name === st.persona ? ' ✓' : '');
        var meta = document.createElement('div');
        meta.style.cssText = 'color:' + theme.textMuted + ';font-size:11px;';
        meta.textContent = p.email + (p.roles && p.roles.length ? ' · ' + p.roles.join(', ') : '');
        item.appendChild(name);
        item.appendChild(meta);
        item.addEventListener('click', function(e) {
          e.stopPropagation();
          setOpen(false);
          switchTo(p.name);
          btn.textContent = 'as: ' + label(p) + '…';
        });
        menu.appendChild(item);
      });
      renderHandoffs(lastHandoffs);
    }

    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      var opening = menu.hidden;
      setOpen(opening);
      // Your coding assistant may have just written a handoff: list afresh.
      if (opening) {
        fetchHandoffs(currentPage()).then(function(h) { if (lastState) { render(lastState, h); } });
      }
    });
    menu.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') { setOpen(false); btn.focus(); }
    });
    document.addEventListener('click', function() { setOpen(false); });

    var refresh = function() {
      return Promise.all([fetchState(), fetchHandoffs(currentPage())])
        .then(function(r) { render(r[0], r[1]); });
    };
    // The app signs in again inside the content frame after a switch, so
    // refresh whenever that frame finishes loading.
    var frame = contentFrame();
    if (frame) { frame.addEventListener('load', refresh); }
    wrap.__devtoolRefresh = refresh;
    refresh();
    return wrap;
  }

  window.__devtool_personaChip = {
    create: create, switchTo: switchTo, fetchState: fetchState,
    fetchHandoffs: fetchHandoffs, runHandoff: runHandoff
  };
})();
