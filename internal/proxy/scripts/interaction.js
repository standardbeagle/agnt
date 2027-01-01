// User interaction tracking module for DevTool
// Tracks mouse, keyboard, and form interactions
//
// INDUSTRIAL-STRENGTH ERROR HANDLING:
// - Top-level error boundary
// - All event handlers wrapped in try-catch
// - Safe DOM operations throughout
// - Input validation on all functions
// - Graceful degradation on failures
window.__devtool_part('interaction', [
  'interaction/shared', 'interaction/settings', 'interaction/recording', 'interaction/listeners',
  'interaction/sending'
], function(
  shared, settings, recording, listeners, sending
) {
  'use strict';

  // Initialize — attach interaction listeners only in the canonical content
  // frame. Under the always-wrap model the chrome shell and passive foreign
  // frames must not capture interactions (the user interacts with the content
  // frame); this keeps exactly one interaction-listener set per page. Role is
  // resolved by the frames.js context adapter; standalone defaults to
  // attaching so non-wrapped pages keep full tracking. See
  // docs/responsive-canonical-target.md §5.
  try {
    var __frameRole = window.__devtool_context.role;
    if (!__frameRole || __frameRole === 'content') {
      listeners.attachListeners();
    }
  } catch (e) {
    settings.reportError('initialization_failed', e);
  }

  // Export interactions API with input validation
  try {
    if (!window.__devtool_interactions) {
      window.__devtool_interactions = {
        getHistory: function(count) {
          try {
            count = typeof count === 'number' ? count : 50;
            if (count < 0) count = 50;

            var ordered = recording.orderedInteractions();
            var start = Math.max(0, ordered.length - count);
            return ordered.slice(start);
          } catch (e) {
            settings.reportError('getHistory_failed', e);
            return [];
          }
        },

        getLastClick: function() {
          try {
            var ordered = recording.orderedInteractions();
            for (var i = ordered.length - 1; i >= 0; i--) {
              if (ordered[i] && ordered[i].event_type === 'click') {
                return ordered[i];
              }
            }
            return null;
          } catch (e) {
            settings.reportError('getLastClick_failed', e);
            return null;
          }
        },

        getClicksOn: function(selector) {
          try {
            if (typeof selector !== 'string') return [];

            return recording.orderedInteractions().filter(function(i) {
              try {
                return i &&
                       i.event_type === 'click' &&
                       i.target &&
                       i.target.selector &&
                       i.target.selector.indexOf(selector) !== -1;
              } catch (e) {
                return false;
              }
            });
          } catch (e) {
            settings.reportError('getClicksOn_failed', e);
            return [];
          }
        },

        getMouseTrail: function(interactionTimestamp, windowMs) {
          try {
            windowMs = typeof windowMs === 'number' ? windowMs : 5000;
            interactionTimestamp = typeof interactionTimestamp === 'number' ? interactionTimestamp : Date.now();

            var start = interactionTimestamp - windowMs;
            var end = interactionTimestamp + windowMs;

            return shared.mouseMoveBuffer.filter(function(m) {
              try {
                return m && m.wall_time >= start && m.wall_time <= end;
              } catch (e) {
                return false;
              }
            });
          } catch (e) {
            settings.reportError('getMouseTrail_failed', e);
            return [];
          }
        },

        getMouseBuffer: function() {
          try {
            return shared.mouseMoveBuffer.slice();
          } catch (e) {
            settings.reportError('getMouseBuffer_failed', e);
            return [];
          }
        },

        getLastClickContext: function(trailMs) {
          try {
            var click = this.getLastClick();
            if (!click) return null;

            trailMs = typeof trailMs === 'number' ? trailMs : 2000;

            return {
              click: click,
              mouseTrail: this.getMouseTrail(click.timestamp, trailMs)
            };
          } catch (e) {
            settings.reportError('getLastClickContext_failed', e);
            return null;
          }
        },

        clear: function() {
          try {
            shared.interactions = [];
            shared.interactionIndex = 0;
            shared.mouseMoveBuffer = [];
            shared.pendingBatch = [];
          } catch (e) {
            settings.reportError('clear_failed', e);
          }
        },

        // Queue health: how many events are waiting for the next send and
        // how many were dropped because the queue hit its cap.
        getQueueStats: function() {
          return { pending: shared.pendingBatch.length, dropped: shared.batchDropped, max: recording.MAX_PENDING_BATCH };
        },

        // flush sends everything queued now, as beacons (see flushNow).
        flush: function() { sending.flushNow(); },

        config: settings.config
      };
    }
  } catch (e) {
    console.error('[DevTool][Interaction] Failed to export API:', e);
  }
});

window.__devtool_part.start(function() {
  var utils = window.__devtool_utils;
  var core = window.__devtool_core;
  var hasAddEventListener = typeof document.addEventListener === 'function';
  if (!utils || typeof utils.generateSelector !== 'function') {
    console.error('[DevTool][Interaction] Missing or invalid utils dependency');
    return;
  }

  if (!core || typeof core.send !== 'function') {
    console.error('[DevTool][Interaction] Missing or invalid core dependency');
    return;
  }

  if (!hasAddEventListener) {
    console.error('[DevTool][Interaction] addEventListener not supported - tracking disabled');
    return;
  }
  return true;
});
