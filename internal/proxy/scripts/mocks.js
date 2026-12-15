// Mocks: the calls the app made to agnt's stand-ins for external services,
// shown in the panel (chrome role). See internal/proxy/mocks.go for the server
// side and internal/mocks for the services.
//
// The tab exists only while the project has a mocks block (mocks_state).
// Request and response text is the app's; it is put in the page as text only.
(function() {
  'use strict';

  if (window.__devtool_mocks) return;

  var core = window.__devtool_core;
  var kit = window.__devtoolKit;
  var T = window.__devtoolTokens;
  var V = (T && T.vars) || {};

  var mocks = { active: false, calls: 0, unsupported: 0 };
  var data = null;
  var error = '';
  var tabRoot = null;
  var open = null;     // id of the call whose bodies are showing
  var detail = null;

  var pending = {};
  var seq = 0;

  function request(action, params) {
    return new Promise(function(resolve, reject) {
      var id = 'mocks_' + Date.now().toString(36) + '_' + (++seq);
      var timer = setTimeout(function() { delete pending[id]; reject(new Error('agnt did not answer in time')); }, 15000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      if (!core || core.send('mocks_request', { request_id: id, action: action, params: params || {} }) === false) {
        clearTimeout(timer);
        delete pending[id];
        reject(new Error('agnt is not connected'));
      }
    });
  }

  function onMessage(message) {
    if (!message) return;
    if (message.type === 'mocks_state') {
      mocks = message.payload || { active: false };
      if (!mocks.active) { data = null; open = null; }
      try { document.dispatchEvent(new CustomEvent('devtool:mocks')); } catch (e) { /* no listeners */ }
      if (mocks.active && tabRoot) later();
    }
    if (message.type !== 'mocks_response') return;
    var p = pending[message.request_id];
    if (!p) return;
    clearTimeout(p.timer);
    delete pending[message.request_id];
    if (message.error) p.reject(new Error(message.error));
    else p.resolve(message.result);
  }

  // A burst of calls is one refresh.
  var timer = null;
  function later() {
    if (timer) return;
    timer = setTimeout(function() { timer = null; if (tabRoot) refresh(); }, 250);
  }

  function refresh() {
    return request('list').then(function(r) { data = r || {}; error = ''; }, function(e) { error = e.message; }).then(render);
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function button(label, onClick, variant) {
    var b = el('button', 'agnt-btn', label);
    b.type = 'button';
    b.setAttribute('data-variant', variant || 'ghost');
    b.setAttribute('data-size', 'sm');
    b.addEventListener('click', function(e) { e.stopPropagation(); onClick(); });
    return b;
  }

  function section(title) {
    tabRoot.appendChild(el('h3', 'agnt-mocks-h', title));
  }

  function showCall(id) {
    if (open === id) { open = null; detail = null; render(); return; }
    open = id;
    detail = null;
    request('get', { id: id }).then(function(c) { if (open === id) detail = c; }, function(e) { if (open === id) detail = { request: '', response: e.message }; }).then(render);
  }

  function callRow(c) {
    var li = el('li');
    var row = el('button', 'agnt-mocks-row');
    row.type = 'button';
    row.setAttribute('data-id', c.id);
    row.setAttribute('aria-expanded', String(open === c.id));
    var top = el('span', 'agnt-mocks-top');
    var status = el('span', 'agnt-mocks-status', c.status ? String(c.status) : 'lost');
    if (!c.status || c.status >= 400) status.setAttribute('data-bad', '');
    top.appendChild(status);
    top.appendChild(el('span', 'agnt-mocks-path', c.method + ' ' + c.path));
    top.appendChild(el('span', 'agnt-mocks-note', c.service));
    row.appendChild(top);
    var notes = [];
    if (!c.supported) notes.push('the mock does not support this');
    if (c.replayed) notes.push('answered from the idempotency key');
    if (c.fault) notes.push('fault: ' + c.fault);
    notes = notes.concat(c.notes || []);
    if (notes.length) row.appendChild(el('span', 'agnt-mocks-note', notes.join(' · ')));
    row.addEventListener('click', function(e) { e.stopPropagation(); showCall(c.id); });
    li.appendChild(row);
    if (open === c.id && detail) {
      [['Request', detail.request], ['Response', detail.response]].forEach(function(p) {
        li.appendChild(el('div', 'agnt-mocks-note', p[0]));
        li.appendChild(el('pre', 'agnt-mocks-pre', p[1] || '(empty)'));
      });
    }
    return li;
  }

  var RESULT = { passed: 'Passed', failed: 'Failed', could_not_run: 'Could not run', stopped: 'Stopped', running: 'Running' };

  function renderReport(r) {
    section('Playbook: ' + r.title);
    tabRoot.appendChild(el('p', 'agnt-mocks-note', (RESULT[r.result] || r.result) + (r.reason ? ': ' + r.reason : '') + ' · seed ' + r.seed));
    var ul = el('ul', 'agnt-mocks-list');
    (r.checks || []).forEach(function(c) {
      var li = el('li', 'agnt-mocks-check');
      li.setAttribute('data-result', c.result);
      li.appendChild(el('strong', null, { passed: 'OK', failed: 'Wrong', not_checked: 'Not checked' }[c.result] + ': ' + c.name));
      if (c.why) li.appendChild(el('span', 'agnt-mocks-note', c.why));
      if (c.result === 'failed' && c.saw) li.appendChild(el('span', 'agnt-mocks-note', 'Saw: ' + c.saw));
      ul.appendChild(li);
    });
    tabRoot.appendChild(ul);
  }

  function render() {
    if (!tabRoot) return;
    var active = tabRoot.getRootNode().activeElement;
    var focus = active && tabRoot.contains(active) ? active.getAttribute('data-id') : null;
    var keep = tabRoot.parentNode ? tabRoot.parentNode.scrollTop : 0;
    tabRoot.textContent = '';
    if (error) {
      var bad = el('p', 'agnt-mocks-note', 'The mocks could not be read: ' + error + '. ');
      bad.setAttribute('role', 'alert');
      bad.appendChild(button('Try again', refresh));
      tabRoot.appendChild(bad);
      return;
    }
    if (!data) { tabRoot.appendChild(el('p', 'agnt-mocks-note', 'Loading…')); return; }

    var bar = el('div', 'agnt-mocks-bar');
    bar.appendChild(el('span', 'agnt-mocks-note', 'Mocks, not the real services. No money moves and nothing is delivered.'));
    bar.appendChild(button('Reset', function() {
      request('reset').then(function() { open = null; refresh(); }, function(e) { error = e.message; render(); });
    }));
    tabRoot.appendChild(bar);

    var ul = el('ul', 'agnt-mocks-list');
    (data.services || []).forEach(function(s) {
      var li = el('li', 'agnt-mocks-service');
      li.appendChild(el('strong', null, s.title));
      li.appendChild(el('span', 'agnt-mocks-note', s.url + (s.webhook ? ' · webhooks to ' + s.webhook : '')));
      ul.appendChild(li);
    });
    tabRoot.appendChild(ul);

    if (data.report) renderReport(data.report);

    section('Calls');
    var calls = data.calls || [];
    if (!calls.length) tabRoot.appendChild(el('p', 'agnt-mocks-note', 'None yet. Point the app at the addresses above; scripts agnt starts get them as AGNT_MOCK_<SERVICE>_URL.'));
    var list = el('ul', 'agnt-mocks-list');
    calls.forEach(function(c) { list.appendChild(callRow(c)); });
    tabRoot.appendChild(list);

    var sent = data.deliveries || [];
    if (sent.length) {
      section('Webhooks');
      var hooks = el('ul', 'agnt-mocks-list');
      sent.forEach(function(d) {
        var li = el('li', 'agnt-mocks-service');
        li.appendChild(el('span', null, d.type));
        var what = d.state === 'no_url' ? 'not sent: no webhook URL in .agnt.kdl' : d.state + (d.status ? ' ' + d.status : '') + (d.error ? ': ' + d.error : '') + (d.attempt > 1 ? ' (attempt ' + d.attempt + ')' : '');
        li.appendChild(el('span', 'agnt-mocks-note', d.service + ' · ' + what));
        hooks.appendChild(li);
      });
      tabRoot.appendChild(hooks);
    }
    if (tabRoot.parentNode) tabRoot.parentNode.scrollTop = keep;
    if (focus) {
      var back = tabRoot.querySelector('[data-id="' + focus + '"]');
      if (back) back.focus({ preventScroll: true });
    }
  }

  function mountTab(container) {
    adoptCss(container);
    tabRoot = el('div', 'agnt-mocks');
    container.appendChild(tabRoot);
    render();
    refresh();
  }

  function type(role) { return T && T.typeCss ? T.typeCss(role) : 'font: 13px/1.5 system-ui, sans-serif;'; }

  function css() {
    return [
      '.agnt-mocks { font-family: ' + (T ? T.font.sans : 'system-ui, sans-serif') + '; color: ' + V.text + '; }',
      '.agnt-mocks-h { ' + type('bodyStrong') + ' margin: 16px 0 4px; color: ' + V.textStrong + '; }',
      '.agnt-mocks-note { ' + type('meta') + ' color: ' + V.textMuted + '; margin: 0; overflow-wrap: anywhere; }',
      '.agnt-mocks-bar, .agnt-mocks-top { display: flex; align-items: center; gap: 8px; }',
      '.agnt-mocks-bar { justify-content: space-between; margin-bottom: 8px; }',
      '.agnt-mocks-list { list-style: none; margin: 0; padding: 0; }',
      '.agnt-mocks-list li + li { border-top: 1px solid ' + V.hairline + '; }',
      '.agnt-mocks-service, .agnt-mocks-check { display: flex; flex-direction: column; gap: 2px; padding: 8px 0; ' + type('control') + ' overflow-wrap: anywhere; }',
      '.agnt-mocks-row { display: flex; flex-direction: column; gap: 2px; width: 100%; box-sizing: border-box; padding: 8px 4px; border: 0; border-radius: 6px; background: transparent; color: ' + V.text + '; font: inherit; text-align: left; cursor: pointer; }',
      '.agnt-mocks-row:hover { background: ' + V.hoverBg + '; }',
      '.agnt-mocks-row:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: -2px; }',
      '.agnt-mocks-path { flex: 1 1 auto; min-width: 0; ' + type('mono') + ' overflow-wrap: anywhere; }',
      '.agnt-mocks-status { flex: 0 0 auto; ' + type('mono') + ' font-weight: 600; color: ' + V.textSecondary + '; }',
      '.agnt-mocks-status[data-bad], .agnt-mocks-check[data-result="failed"] strong { color: ' + (V.dangerFg || V.errorFg || '#b91c1c') + '; }',
      '.agnt-mocks-pre { ' + type('mono') + ' margin: 2px 0 8px; padding: 8px; border-radius: 6px; background: ' + V.surfaceInset + '; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 260px; overflow: auto; }'
    ].join('\n');
  }

  function adoptCss(node) {
    var root = node.getRootNode ? node.getRootNode() : document;
    var host = root.head || (root.nodeType === 9 ? root.documentElement : root);
    if (!host.querySelector || host.querySelector('#__devtool-mocks-css')) return;
    var style = el('style', null, css());
    style.id = '__devtool-mocks-css';
    host.appendChild(style);
    if (kit && kit.adopt) kit.adopt(root);
  }

  if (core && typeof core.onMessage === 'function') core.onMessage(onMessage);

  window.__devtool_mocks = {
    state: function() { return mocks; },
    mountTab: mountTab,
    unmountTab: function() { tabRoot = null; }
  };
})();
