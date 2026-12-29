// design-lib-panel.js: the design library card in the chrome shell. (This
// leading comment keeps wrapModule from merging the IIFE into the shared
// bundle scope.)
//
// Opened from the panel's Tools menu. It opens the library, saved ones too, and
// records a new one: the developer names it, walks the app, and stops; reading
// the pages is design-lib-walk.js's, in the content frame. Nothing here starts
// a recording or sends a finding without a press:
// "Send findings to my AI" fills the composer, and the developer presses Send.

(function() {
  'use strict';

  // The shell shows the card; an unwrapped page has no shell and shows its own.
  var frameContext = window.__devtool_context;
  if (frameContext && !frameContext.isChrome() && !frameContext.isTopLevel()) return;

  var core = window.__devtool_core;
  var kit = window.__devtoolKit;
  if (!core || !kit) return;

  var V = (window.__devtoolTokens && window.__devtoolTokens.vars) || {};
  var v = function(name, fallback) { return V[name] || fallback; };
  var LIBRARY = '/__agnt/design-library/';

  var card = null;      // the open card
  var body = null;
  var pill = null;      // shown while recording with the card closed
  var status = { recording: false };
  var result = null;    // last stop's summary
  var saved = [];       // names, newest first
  var current = 0;      // pages in the library a crawl keeps
  var error = '';
  var note = '';
  var busy = false;
  var stopFailed = false; // offers Discard: a save that keeps failing must have a way out

  // ---------------------------------------------------------------------------
  // Requests
  // ---------------------------------------------------------------------------
  var pending = {};
  var counter = 0;
  function request(action, params) {
    return new Promise(function(resolve, reject) {
      var id = 'dl_' + Date.now().toString(36) + '_' + (++counter);
      var timer = setTimeout(function() { delete pending[id]; reject(new Error('agnt did not answer')); }, 30000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      if (core.send('design_library_request', { request_id: id, action: action, params: params || {} }) === false) {
        clearTimeout(timer);
        delete pending[id];
        reject(new Error('agnt is not connected'));
      }
    });
  }

  core.onMessage(function(msg) {
    if (!msg) return;
    if (msg.type === 'design_library_response') {
      var p = pending[msg.request_id];
      if (!p) return;
      clearTimeout(p.timer);
      delete pending[msg.request_id];
      if (msg.error) p.reject(new Error(msg.error)); else p.resolve(msg.result);
    } else if (msg.type === 'design_walk_state') {
      var was = status.recording;
      status = msg.payload || { recording: false };
      // Started or stopped elsewhere (the AI's tool, another tab).
      if (was && !status.recording && !busy) { result = null; refreshSaved(); }
      if (status.recording) result = null; else stopFailed = false;
      render();
    }
  });

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------
  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function mount() {
    return typeof window.__devtoolGetMountRoot === 'function' ? window.__devtoolGetMountRoot() : document.body;
  }
  function row() { return el('div', 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px;'); }
  function say(text) { return el('p', 'margin:8px 0 0;line-height:1.45;', text); }
  function muted(text) { var p = say(text); p.style.color = v('textMuted', '#64748b'); return p; }
  function plural(n, one) { return n + ' ' + one + (n === 1 ? '' : 's'); }

  function build() {
    card = el('section', 'position:fixed;right:24px;bottom:96px;width:340px;max-width:calc(100vw - 32px);max-height:70vh;overflow:auto;box-sizing:border-box;' +
      'padding:14px 16px 16px;border-radius:12px;z-index:2147483645;font:14px/1.4 system-ui,sans-serif;' +
      'background:' + v('surface', '#ffffff') + ';color:' + v('text', '#1e293b') + ';border:1px solid ' + v('border', '#e2e8f0') + ';box-shadow:0 12px 32px rgba(0,0,0,.22);');
    card.id = '__devtool-design-library';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Design library');
    var head = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:8px;');
    var h = el('strong', 'font-size:15px;', 'Design library');
    head.appendChild(h);
    head.appendChild(kit.button({ icon: 'x', iconOnly: true, label: 'Close design library', variant: 'ghost', onClick: close }));
    body = el('div');
    card.appendChild(head);
    card.appendChild(body);
    mount().appendChild(card);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('design-library', close);
  }

  function render() {
    renderPill();
    if (!card) return;
    var old = body.querySelector('input');
    var typed = old ? old.value : '';
    body.textContent = '';
    if (status.recording) recordingView();
    else if (result) resultView();
    else startView(typed);
    if (error) {
      var e = el('p', 'margin:10px 0 0;color:' + v('danger', '#b91c1c') + ';', error);
      e.setAttribute('role', 'alert');
      body.appendChild(e);
    }
    if (note) {
      var n = el('pre', 'margin:10px 0 0;white-space:pre-wrap;font:12px/1.5 ui-monospace,monospace;', note);
      body.appendChild(n);
    }
    if (!status.recording) savedView();
  }

  function startView(typed) {
    if (current) {
      var top = row();
      top.appendChild(kit.button({ label: 'Open the library', title: 'The library your last crawl made, ' + plural(current, 'page'), onClick: function() { openLibrary(''); } }));
      body.appendChild(top);
    } else {
      body.appendChild(say('No library yet. Ask your AI to crawl the app for its design library, or record one here.'));
    }
    body.appendChild(el('p', 'margin:14px 0 0;font-weight:600;', 'Record the pages you open'));
    body.appendChild(say('Walk your app, signed-in pages too, and agnt reads its fonts, buttons and colors. Nothing is read until you press Start, and what you type never is.'));
    var r = row();
    var input = el('input', 'flex:1;min-width:0;padding:7px 9px;border-radius:7px;font:inherit;color:inherit;background:transparent;border:1px solid ' + v('border', '#cbd5e1') + ';');
    input.type = 'text';
    input.maxLength = 64;
    input.setAttribute('aria-label', 'Name of the new library');
    input.value = typed || nextName();
    input.addEventListener('keydown', function(e) { if (e.key === 'Enter') { e.preventDefault(); start(input.value); } });
    r.appendChild(input);
    r.appendChild(kit.button({ label: 'Start', icon: 'play', variant: 'primary', disabled: busy, onClick: function() { start(input.value); } }));
    body.appendChild(r);
  }

  function recordingView() {
    body.appendChild(say('Recording "' + status.name + '". Open each page you want in the library, and resize the window to include other widths.'));
    var count = el('p', 'margin:10px 0 0;font-weight:600;', plural(status.pages || 0, 'page') + ', ' + plural(status.readings || 0, 'reading'));
    count.setAttribute('role', 'status');
    body.appendChild(count);
    var lost = (status.dropped || 0) + (status.too_large || 0);
    if (lost) body.appendChild(muted(plural(lost, 'reading') + ' did not fit the recording limits'));
    var r = row();
    r.appendChild(kit.button({ label: busy ? 'Saving…' : 'Stop and save', icon: 'stop', variant: 'primary', disabled: busy, onClick: stop }));
    if (stopFailed) r.appendChild(kit.button({ label: 'Discard', title: 'End the recording without saving it', variant: 'ghost', disabled: busy, onClick: discard }));
    body.appendChild(r);
  }

  function resultView() {
    body.appendChild(say('"' + result.name + '" is ready.'));
    var ul = el('ul', 'margin:8px 0 0;padding-left:18px;');
    (result.headline || []).forEach(function(t) { ul.appendChild(el('li', '', t)); });
    body.appendChild(ul);
    var r = row();
    r.appendChild(kit.button({ label: 'Open the library', variant: 'primary', onClick: function() { openLibrary(result.name); } }));
    r.appendChild(kit.button({ label: 'Send findings to my AI', icon: 'send', onClick: function() { sendFindings(result.name); } }));
    body.appendChild(r);
  }

  function savedView() {
    if (!saved.length) return;
    body.appendChild(el('p', 'margin:14px 0 0;font-weight:600;', 'Saved'));
    saved.slice(0, 8).forEach(function(name, i) {
      var r = row();
      r.style.marginTop = '4px';
      r.appendChild(el('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;', name));
      r.appendChild(kit.button({ label: 'Open', variant: 'ghost', title: 'Open the library ' + name, onClick: function() { openLibrary(name); } }));
      if (saved[i + 1]) {
        r.appendChild(kit.button({ label: 'Compare', variant: 'ghost', title: 'Compare with ' + saved[i + 1], onClick: function() { compare(saved[i + 1], name); } }));
      }
      body.appendChild(r);
    });
  }

  // The recording shows while the card is closed, so it is never forgotten.
  function renderPill() {
    if (!status.recording || card) {
      if (pill && pill.parentNode) pill.parentNode.removeChild(pill);
      pill = null;
      return;
    }
    if (!pill) {
      pill = kit.button({ label: '', icon: 'stop', title: 'Open the design library card', onClick: open });
      pill.id = '__devtool-design-library-pill';
      pill.style.cssText += 'position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:2147483645;box-shadow:0 4px 16px rgba(0,0,0,.25);';
      mount().appendChild(pill);
    }
    var l = pill.querySelector('.agnt-btn-label') || pill;
    l.textContent = 'Recording a design library: ' + plural(status.pages || 0, 'page');
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  function nextName() { return 'library-' + (saved.length + 1); }

  function act(p, then) {
    busy = true;
    error = '';
    note = '';
    render();
    return p.then(function(res) { busy = false; then(res); render(); }, function(e) { busy = false; error = e.message; render(); });
  }
  function start(name) { return act(request('record', { name: String(name || '').trim() }), function(s) { status = s; result = null; }); }
  function stop() {
    stopFailed = false;
    return act(request('stop').catch(function(e) { stopFailed = true; throw e; }), function(s) { status = { recording: false }; result = s; refreshSaved(); });
  }
  function discard() {
    return act(request('discard'), function() { status = { recording: false }; stopFailed = false; result = null; });
  }
  function compare(before, after) { return act(request('compare', { before: before, after: after }), function(r) { note = r.text; }); }
  function sendFindings(name) {
    return act(request('findings', { library: name }), function(r) {
      var ind = window.__devtool_indicator;
      if (!ind || typeof ind.setMessage !== 'function') { error = 'The agnt panel is not available here. Ask your AI for the design library "' + name + '".'; return; }
      ind.setMessage(r.text);
      if (typeof ind.togglePanel === 'function') ind.togglePanel(true);
      note = 'The findings are in the agnt panel. Read them and press Send.';
    });
  }
  function openLibrary(name) {
    window.open(LIBRARY + (name ? '?library=' + encodeURIComponent(name) : ''), '_blank', 'noopener');
  }
  function refreshSaved() {
    return request('list').then(function(r) { saved = ((r && r.saved) || []).map(function(l) { return l.name; }); current = (r && r.current_pages) || 0; render(); }, function() { /* offline: the list stays as it was */ });
  }

  function open() {
    if (!card) build();
    error = '';
    note = '';
    render();
    request('status').then(function(s) { status = s || status; render(); }, function(e) { error = e.message; render(); });
    refreshSaved();
  }
  function close() {
    if (!card) return;
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('design-library');
    if (card.parentNode) card.parentNode.removeChild(card);
    card = body = null;
    renderPill();
  }

  window.__devtool_design_library_panel = { open: open, close: close, isOpen: function() { return !!card; } };
})();
