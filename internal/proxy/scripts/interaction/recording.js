// Keeping an interaction and queueing it.
window.__devtool_part('interaction/recording', [
  'interaction/shared', 'interaction/settings', 'interaction/stamps', 'interaction/targets'
], function(
  shared, settings, stamps, targets
) {
  'use strict';

  var utils = window.__devtool_utils;

  var MAX_PENDING_BATCH = 300; // hard cap; oldest entries dropped on overflow

  // Bounded enqueue for the send batch (same contract as mutation.js):
  // drop-oldest at MAX_PENDING_BATCH so a burst of events, or a transport
  // that drains slower than the page produces, cannot grow the queue
  // without bound.
  function queueBatchRecord(record) {
    shared.pendingBatch.push(record);
    if (shared.pendingBatch.length > MAX_PENDING_BATCH) {
      var overflow = shared.pendingBatch.length - MAX_PENDING_BATCH;
      shared.pendingBatch.splice(0, overflow);
      shared.batchDropped += overflow;
    }
  }

  // Safe interaction recording. opts.skipText is passed through to
  // getTargetInfo for high-frequency events; opts.field is the event's
  // typedField when it is recorded after its dispatch.
  function recordInteraction(eventType, event, extra, opts) {
    if (!event || typeof eventType !== 'string') return;

    try {
      var target = event.target || event.srcElement;

      // Skip agnt/devtool UI elements
      if (utils.isDevtoolElement && utils.isDevtoolElement(target)) return;

      var targetInfo = targets.getTargetInfo(target, opts);
      if (!targetInfo) return;

      var stamp = (opts && opts.stamp) || stamps.stampNow();
      var interaction = {
        event_type: eventType,
        target: targetInfo,
        timestamp: Date.now(),
        page_time: stamp.page_time,
        seq: stamp.seq,
        doc: stamps.DOC_ID,
        href: stamp.href || stamps.currentHref()
      };
      // When the interaction began, if before the event (see pressStart).
      var start = opts && opts.start;
      if (start && (start.page_time < stamp.page_time || (start.page_time === stamp.page_time && start.seq < stamp.seq))) {
        interaction.start_time = start.page_time;
        interaction.start_seq = start.seq;
      }

      var field = (opts && opts.field) || targets.typedField(event);
      if (targets.isPasswordField(field, target)) interaction.password = true;

      // Add position for mouse events
      try {
        if (event.clientX !== undefined) {
          interaction.position = {
            client_x: event.clientX || 0,
            client_y: event.clientY || 0,
            page_x: event.pageX || 0,
            page_y: event.pageY || 0
          };
        }
      } catch (e) {
        // Position extraction failed
      }

      // Add key info for keyboard events
      try {
        if (event.key !== undefined) {
          interaction.key = targets.keyInfoFor(event, field);
        }
      } catch (e) {
        // Key info extraction failed
      }

      // Add extra data
      if (extra && typeof extra === 'object') {
        try {
          for (var key in extra) {
            if (extra.hasOwnProperty(key)) {
              interaction[key] = extra[key];
            }
          }
        } catch (e) {
          // Extra data merge failed
        }
      }

      // Store locally (circular buffer). A password goes to the proxy only,
      // which decides whether to keep it: this page can outlive the moment
      // a public URL is bound, and its history would still hold the text.
      try {
        var kept = interaction;
        if (interaction.password && interaction.value) kept = Object.assign({}, interaction, { value: '' });
        if (shared.interactions.length < settings.config.maxHistorySize) {
          shared.interactions.push(kept);
        } else {
          shared.interactions[shared.interactionIndex % settings.config.maxHistorySize] = kept;
        }
        shared.interactionIndex++;
      } catch (e) {
        settings.reportError('interaction_storage_failed', e);
      }

      // Queue for server
      try {
        queueBatchRecord(interaction);
      } catch (e) {
        settings.reportError('batch_queue_failed', e);
      }

    } catch (e) {
      settings.reportError('recordInteraction_failed', e);
    }
  }

  // Reset interaction time base
  function resetInteractionTime() {
    try {
      var now = Date.now();
      shared.lastInteractionTime = now;
      shared.interactionTimeBase = now;
      shared.lastMouseSampleTime = 0;
    } catch (e) {
      settings.reportError('resetInteractionTime_failed', e);
    }
  }

  // The interaction store is a circular buffer: once full, new entries
  // overwrite slot (interactionIndex % maxHistorySize), so raw array order
  // is NOT chronological after wrap. orderedInteractions() rebuilds
  // oldest→newest order from interactionIndex; every read goes through it.
  function orderedInteractions() {
    if (shared.interactions.length < settings.config.maxHistorySize) {
      return shared.interactions.slice();
    }
    var head = shared.interactionIndex % settings.config.maxHistorySize;
    return shared.interactions.slice(head).concat(shared.interactions.slice(0, head));
  }

  return {
    MAX_PENDING_BATCH: MAX_PENDING_BATCH,
    recordInteraction: recordInteraction,
    resetInteractionTime: resetInteractionTime,
    orderedInteractions: orderedInteractions
  };
});
