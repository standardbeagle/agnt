// The messages the proxy caught, and asking it for them.
window.__devtool_part('outbox/caught-messages', [
  'outbox/shared', 'outbox/outbox-tab', 'outbox/message-viewer'
], function(
  shared, outboxTab, messageViewer
) {
  'use strict';

  var core = window.__devtool_core;

  
  var pending = {};
  var reqCounter = 0;

  function request(action, params) {
    return new Promise(function(resolve, reject) {
      var id = 'outbox_' + Date.now().toString(36) + '_' + (++reqCounter);
      var timer = setTimeout(function() {
        delete pending[id];
        reject(new Error('agnt did not answer in time'));
      }, 15000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      if (!core || core.send('outbox_request', { request_id: id, action: action, params: params || {} }) === false) {
        clearTimeout(timer);
        delete pending[id];
        reject(new Error('agnt is not connected'));
      }
    });
  }

  function onMessage(message) {
    if (!message) return;
    if (message.type === 'outbox_state') onState(message.payload || {});
    if (message.type !== 'outbox_response') return;
    var p = pending[message.request_id];
    if (!p) return;
    clearTimeout(p.timer);
    delete pending[message.request_id];
    if (message.error) p.reject(new Error(message.error));
    else p.resolve(message.result);
  }

  function onState(next) {
    var before = shared.outbox;
    shared.outbox = next;
    if (!next.active) {
      shared.messages = [];
      shared.loaded = false;
      if (shared.viewer) messageViewer.closeViewer();
    }
    try { document.dispatchEvent(new CustomEvent('devtool:outbox', { detail: { state: next, arrived: !!(before.active && next.latest && next.latest !== before.latest) } })); } catch (e) { /* no listeners */ }
    if (next.active && (shared.tabRoot || shared.viewer)) refresh();
  }

  var refreshing = false;
  var again = false;
  function refresh() {
    if (refreshing) { again = true; return; }
    refreshing = true;
    request('list').then(function(r) {
      shared.messages = (r && r.messages) || [];
      shared.listError = '';
    }, function(e) {
      shared.listError = e.message;
    }).then(function() {
      shared.loaded = true;
      refreshing = false;
      outboxTab.renderTab();
      if (shared.viewer) shared.viewer.onList();
      if (again) { again = false; refresh(); }
    });
  }

  return {
    request: request,
    onMessage: onMessage,
    refresh: refresh
  };
});
