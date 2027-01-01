// Sending what is queued: in batches, and at once when the page is going away.
window.__devtool_part('interaction/sending', [
  'interaction/shared', 'interaction/settings', 'interaction/recording', 'interaction/listeners'
], function(
  shared, settings, recording, listeners
) {
  'use strict';

  var core = window.__devtool_core;

  // Safe batch send. A batch the socket did not take (not open yet: a
  // document that has just loaded) goes back to the front of the queue
  // instead of being dropped.
  function sendBatch() {
    try {
      if (shared.pendingBatch.length === 0) return;

      var batch = shared.pendingBatch.splice(0, settings.config.sendBatchSize);

      var sent = false;
      if (core && typeof core.send === 'function') {
        sent = core.send('interactions', { events: batch }) !== false;
      }
      if (!sent) {
        shared.pendingBatch = batch.concat(shared.pendingBatch);
        if (shared.pendingBatch.length > recording.MAX_PENDING_BATCH) {
          var overflow = shared.pendingBatch.length - recording.MAX_PENDING_BATCH;
          shared.pendingBatch.splice(0, overflow);
          shared.batchDropped += overflow;
        }
      }
    } catch (e) {
      settings.reportError('sendBatch_failed', e);
    }
  }

  // Most events in one beacon: a beacon's body is capped (64 KB in flight
  // per page in Chrome), so a long queue goes as several.
  var BEACON_BATCH = 40;

  // flushNow sends every queued event at once, typed values included, as
  // beacons (core.sendBeacon), which survive the document unloading. It
  // runs when the page is likely to go away: a form submit, a click on a
  // link or a submit button, pagehide. Waiting for the 1s batch timer lost
  // the click that loaded the next page, and everything queued with it.
  // Events keep their page stamp (page_time, seq), so the proxy orders them
  // with the socket's, across documents. Without a beacon transport the
  // socket is tried; what neither takes stays queued.
  function flushNow() {
    try {
      listeners.flushPendingInputs();
      while (shared.pendingBatch.length > 0) {
        var chunk = shared.pendingBatch.slice(0, BEACON_BATCH);
        var ok = false;
        if (core && typeof core.sendBeacon === 'function') {
          ok = core.sendBeacon('interactions', { events: chunk }) === true;
        }
        if (!ok && core && typeof core.send === 'function') {
          ok = core.send('interactions', { events: chunk }) !== false;
        }
        if (!ok) return;
        shared.pendingBatch.splice(0, chunk.length);
      }
    } catch (e) {
      settings.reportError('flushNow_failed', e);
    }
  }

  // navigatesAway reports whether a click on el is likely to unload the
  // page: it is in a link with an href that is not a fragment or script,
  // or it is a submit button of a form.
  function navigatesAway(el) {
    try {
      var cur = el;
      for (var hops = 0; cur && hops < 20; hops++, cur = cur.parentNode) {
        if (cur.nodeType !== 1) continue;
        var tag = String(cur.tagName || '').toLowerCase();
        if (tag === 'a' || tag === 'area') {
          var href = cur.getAttribute('href');
          if (!href) return false;
          href = String(href).replace(/^\s+/, '');
          return href.charAt(0) !== '#' && href.toLowerCase().indexOf('javascript:') !== 0;
        }
        if (tag === 'button') {
          var bt = String(cur.getAttribute('type') || 'submit').toLowerCase();
          return bt === 'submit' && !!cur.form;
        }
        if (tag === 'input') {
          var it = String(cur.type || '').toLowerCase();
          return (it === 'submit' || it === 'image') && !!cur.form;
        }
      }
    } catch (e) {
      // unknown: not flushed early; pagehide still flushes
    }
    return false;
  }

  // Start batch sender
  try {
    shared.batchTimer = setInterval(function() {
      try {
        sendBatch();
      } catch (e) {
        settings.reportError('batch_timer_callback_failed', e);
      }
    }, settings.config.sendInterval);
  } catch (e) {
    settings.reportError('setInterval_failed', e);
  }

  return {
    flushNow: flushNow,
    navigatesAway: navigatesAway
  };
});
