// The History tab's entries, and the queue that joins bursts of tool events.
window.__devtool_part('indicator/history', ['indicator/micro-toast'], function(microToast) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var store = I.store;

  // Log an event to the history store
  var MAX_HISTORY = 200;

  function makeHistoryEntry(type, text, detail) {
    return {
      id: Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      type: type,       // 'tool', 'message', 'error', 'network', 'screenshot', 'system'
      text: text,
      detail: detail || '',
      timestamp: Date.now()
    };
  }

  function logHistoryEvent(type, text, detail) {
    var current = store.history.val.slice();
    current.unshift(makeHistoryEntry(type, text, detail));
    if (current.length > MAX_HISTORY) current = current.slice(0, MAX_HISTORY);
    store.history.val = current;
  }

  // Append several history entries in ONE reactive state write, so a burst of
  // events costs a single array copy + a single history-panel re-render instead
  // of one per event. entries are in arrival order (oldest first); the store is
  // newest-first, so reverse the batch onto the front to match
  // logHistoryEvent's semantics (last-arrived ends up at index 0).
  function logHistoryBatch(entries) {
    if (!entries || entries.length === 0) return;
    var current = entries.slice().reverse().concat(store.history.val);
    if (current.length > MAX_HISTORY) current = current.slice(0, MAX_HISTORY);
    store.history.val = current;
  }

  // Coalescing queue for tool_event frames. Pre/post-tool-use hooks fire on
  // EVERY tool call, so a parallel read fan-out or a tight tool loop can deliver
  // dozens of frames in a few milliseconds. Rendering each one directly would
  // thrash the DOM: showMicroToast reads layout (getBoundingClientRect,
  // offsetWidth) and rewrites cssText, and each logHistoryEvent triggers a
  // reactive history re-render. The queue collapses a burst into at most one
  // micro-toast + one batched history write per flush window.
  var toolEventQueue = {
    pending: [],        // history entries awaiting a batched flush
    toast: null,        // most recent frame to surface as a micro-toast
    scheduled: false,
    lastFlush: 0
  };
  var TOOL_EVENT_FLUSH_MS = 250;

  function enqueueToolEvent(name, action, detail) {
    var type = action === 'error' ? 'error' : 'tool';
    var text = action === 'error' ? ('Tool error: ' + name)
      : action === 'done' ? (name + ' done')
        : name;
    toolEventQueue.pending.push(makeHistoryEntry(type, text, detail));
    // An error in the window always wins the toast slot (rare + important);
    // otherwise the newest frame represents current activity.
    if (action === 'error' || !toolEventQueue.toast || toolEventQueue.toast.action !== 'error') {
      toolEventQueue.toast = { name: name, action: action };
    }
    scheduleToolEventFlush();
  }

  function scheduleToolEventFlush() {
    if (toolEventQueue.scheduled) return;
    toolEventQueue.scheduled = true;
    var since = Date.now() - toolEventQueue.lastFlush;
    var delay = since >= TOOL_EVENT_FLUSH_MS ? 0 : (TOOL_EVENT_FLUSH_MS - since);
    setTimeout(function() {
      // rAF-align the DOM writes so a flush that lands mid-frame does not force
      // an extra synchronous layout.
      requestAnimationFrame(flushToolEvents);
    }, delay);
  }

  function flushToolEvents() {
    toolEventQueue.scheduled = false;
    toolEventQueue.lastFlush = Date.now();

    var entries = toolEventQueue.pending;
    toolEventQueue.pending = [];
    var toast = toolEventQueue.toast;
    toolEventQueue.toast = null;

    logHistoryBatch(entries);

    if (!toast) return;
    if (toast.action === 'error') {
      microToast.showMicroToast('✘ ' + toast.name, TOKENS.colors.error);
    } else if (toast.action === 'done') {
      microToast.showMicroToast('✓ ' + toast.name, TOKENS.colors.success);
    } else {
      microToast.showMicroToast('⚙ ' + toast.name, TOKENS.colors.primary);
    }
  }

  return {
    logHistoryEvent: logHistoryEvent,
    enqueueToolEvent: enqueueToolEvent
  };
});
