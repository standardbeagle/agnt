// What the indicator does with a frame from the proxy.
window.__devtool_part('indicator/messages', [
  'indicator/history', 'indicator/micro-toast', 'indicator/output-preview',
  'indicator/indicator-button'
], function(
  history, microToast, outputPreview, indicatorButton
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var state = I.state;
  var store = I.store;
  var chaosPending = I.chaosPending;
  var securityPending = I.securityPending;
  var securityProgress = I.securityProgress;
  var applyChaosSnapshot = I.applyChaosSnapshot;
  var thread = I.thread;

  // Handle incoming WebSocket messages
  function handleMessage(message) {
    if (message.type === 'activity') {
      var payload = message.payload || message;
      var active = payload.active === true;
      indicatorButton.setActivityState(active);
      thread.setAgentActive(active);
      if (active) {
        microToast.showMicroToast('\u26a1 Working...', TOKENS.colors.active);
        history.logHistoryEvent('system', 'AI active', '');
      } else {
        microToast.showMicroToast('\u2713 Idle', TOKENS.colors.success);
        history.logHistoryEvent('system', 'AI idle', '');
      }
    } else if (message.type === 'panel_ack') {
      thread.handleAck(message);
    } else if (message.type === 'toast') {
      // Agent replies (channel_reply, proxy toast) are toasts; toast.js shows
      // the notification, the thread keeps it.
      thread.addAgentMessage(message.payload || message);
      history.logHistoryEvent('message', 'AI replied', ((message.payload || message).message || '').substring(0, 80));
    } else if (message.type === 'output_preview') {
      var payload = message.payload || message;
      var previewLines = Array.isArray(payload.lines) ? payload.lines : [];
      outputPreview.showOutputPreview(previewLines, typeof payload.throbber === 'string' ? payload.throbber : '');
    } else if (message.type === 'tool_event') {
      // Tool call state from the AI agent (hook dispatcher fan-out):
      // call = tool starting, done = finished OK, error = finished with error.
      // Routed through the coalescing queue so a burst of tool calls cannot
      // storm the DOM (see enqueueToolEvent).
      var payload = message.payload || message;
      history.enqueueToolEvent(payload.name || 'unknown', payload.action || 'call', payload.detail || '');
      // An agent tool call is an observed agent action: it advances the
      // newest sent message's receipt to "Agent working".
      if ((payload.action || 'call') === 'call') thread.noteTool(payload.name || 'tool', payload.detail || '');
    } else if (message.type === 'execute') {
      // Named in words (thread.describeAction / the kit's verb table), never
      // shown as code.
      var act = thread.describeAction(message.code);
      thread.noteExec(message);
      history.logHistoryEvent('tool', act ? act.phrase : 'AI ran a script on the page', '');
    } else if (message.type === 'exec_done') {
      thread.handleExecDone(message);
    } else if (message.type === 'panel_read') {
      thread.handleRead(message);
    } else if (message.type === 'proxy_diagnostic') {
      var payload = message.payload || message;
      if (payload.event === 'client_canceled') return;
      var level = payload.level || 'info';
      var diagMsg = payload.message || 'diagnostic';
      var color = level === 'error' ? TOKENS.colors.error : TOKENS.colors.active;
      microToast.showMicroToast((level === 'error' ? '\u2718 ' : '\u26a0 ') + diagMsg.substring(0, 30), color);
      history.logHistoryEvent(level === 'error' ? 'error' : 'system', diagMsg, '');
    } else if (message.type === 'chaos_response') {
      var cb = chaosPending[message.request_id];
      if (cb) {
        delete chaosPending[message.request_id];
        cb(message.result || null, message.error || null);
      }
    } else if (message.type === 'security_progress') {
      // Pushed during a run (not a terminal response): drive the panel's
      // progress bar and live findings count. Keep the pending callback intact.
      var pcb = securityProgress[message.request_id];
      if (pcb) pcb((message.result || message.progress) || null);
    } else if (message.type === 'security_response') {
      var scb = securityPending[message.request_id];
      delete securityProgress[message.request_id];
      if (scb) {
        delete securityPending[message.request_id];
        scb(message.result || null, message.error || null);
      }
    } else if (message.type === 'chaos_state') {
      // Pushed by the proxy on any chaos mutation (panel, MCP, or hub)
      applyChaosSnapshot(message.payload || message);
    } else if (message.type === 'capture_ack' && message.id && message.file_path) {
      // Server confirmed screenshot saved
      store.attachments.val = store.attachments.val.map(function(a) {
        if (a.id !== message.id) return a;
        return Object.assign({}, a, { filePath: message.file_path });
      });
      state.attachments = store.attachments.val;
      microToast.showMicroToast('\ud83d\udcf7 Screenshot saved', TOKENS.colors.success);
      history.logHistoryEvent('screenshot', 'Screenshot captured', message.file_path);
    }
  }

  return {
    handleMessage: handleMessage
  };
});
