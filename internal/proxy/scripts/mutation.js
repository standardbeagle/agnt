// DOM mutation tracking module for DevTool
// Tracks added, removed, and modified elements with visual highlighting
//
// INDUSTRIAL-STRENGTH ERROR HANDLING:
// - Top-level error boundary
// - Dependency validation
// - Safe MutationObserver with feature detection
// - All DOM operations wrapped in try-catch
// - Graceful degradation on failures
window.__devtool_part('mutation', [
  'mutation/shared', 'mutation/settings', 'mutation/highlight', 'mutation/dom-changes',
  'mutation/spinners'
], function(
  shared, settings, highlight, domChanges, spinners
) {
  'use strict';

  // Full teardown: disconnect BOTH observers and clear BOTH intervals.
  // Without this the batch timer and rate-check interval ran forever and the
  // observers could never be released. Idempotent; restart is blocked after
  // dispose (start/resume become no-ops via the disposed flag).
  function dispose() {
    shared.disposed = true;
    try {
      domChanges.stopObserver();
    } catch (e) {
      settings.reportError('dispose_stop_observer_failed', e);
    }
    try {
      spinners.stopSpinnerObserver();
    } catch (e) {
      settings.reportError('dispose_stop_spinner_failed', e);
    }
    try {
      if (shared.batchTimer !== null) {
        clearInterval(shared.batchTimer);
        shared.batchTimer = null;
      }
    } catch (e) {
      settings.reportError('dispose_clear_batch_timer_failed', e);
    }
    try {
      if (shared.rateCheckInterval !== null) {
        clearInterval(shared.rateCheckInterval);
        shared.rateCheckInterval = null;
      }
      shared.maxRateTracking = false;
    } catch (e) {
      settings.reportError('dispose_clear_rate_interval_failed', e);
    }
  }

  // Export mutations API with input validation
  try {
    if (!window.__devtool_mutations) {
      window.__devtool_mutations = {
        getHistory: function(count) {
          try {
            count = typeof count === 'number' ? count : 50;
            if (count < 0) count = 50;

            var start = Math.max(0, shared.mutations.length - count);
            return shared.mutations.slice(start);
          } catch (e) {
            settings.reportError('getHistory_failed', e);
            return [];
          }
        },

        getAdded: function(since) {
          try {
            since = typeof since === 'number' ? since : 0;

            return shared.mutations.filter(function(m) {
              try {
                return m && m.mutation_type === 'added' && m.timestamp > since;
              } catch (e) {
                return false;
              }
            });
          } catch (e) {
            settings.reportError('getAdded_failed', e);
            return [];
          }
        },

        getRemoved: function(since) {
          try {
            since = typeof since === 'number' ? since : 0;

            return shared.mutations.filter(function(m) {
              try {
                return m && m.mutation_type === 'removed' && m.timestamp > since;
              } catch (e) {
                return false;
              }
            });
          } catch (e) {
            settings.reportError('getRemoved_failed', e);
            return [];
          }
        },

        getModified: function(since) {
          try {
            since = typeof since === 'number' ? since : 0;

            return shared.mutations.filter(function(m) {
              try {
                return m && m.mutation_type === 'attributes' && m.timestamp > since;
              } catch (e) {
                return false;
              }
            });
          } catch (e) {
            settings.reportError('getModified_failed', e);
            return [];
          }
        },

        highlightRecent: function(duration) {
          try {
            duration = typeof duration === 'number' ? duration : 5000;
            if (duration < 0) duration = 5000;

            var since = Date.now() - duration;

            for (var i = 0; i < shared.mutations.length; i++) {
              try {
                var m = shared.mutations[i];
                if (m && m.timestamp > since && m.mutation_type === 'added' && m.added) {
                  for (var j = 0; j < m.added.length; j++) {
                    try {
                      var node = m.added[j];
                      if (node && node.selector) {
                        var el = document.querySelector(node.selector);
                        if (el) {
                          highlight.highlightMutation(el, settings.config.highlightAddedColor);
                        }
                      }
                    } catch (e) {
                      // querySelector failed or highlight failed - skip
                    }
                  }
                }
              } catch (e) {
                // Mutation processing failed - skip
              }
            }
          } catch (e) {
            settings.reportError('highlightRecent_failed', e);
          }
        },

        clear: function() {
          try {
            shared.mutations = [];
            shared.pendingBatch = [];
          } catch (e) {
            settings.reportError('clear_failed', e);
          }
        },

        pause: function() {
          try {
            domChanges.stopObserver();
          } catch (e) {
            settings.reportError('pause_failed', e);
          }
        },

        resume: function() {
          try {
            domChanges.startObserver();
          } catch (e) {
            settings.reportError('resume_failed', e);
          }
        },

        // Tear down both observers and both intervals (batch sender +
        // rate check). Irreversible for this page load.
        dispose: function() {
          try {
            dispose();
          } catch (e) {
            settings.reportError('dispose_failed', e);
          }
        },

        enableHighlighting: function() {
          try {
            settings.config.enableHighlighting = true;
          } catch (e) {
            settings.reportError('enableHighlighting_failed', e);
          }
        },

        disableHighlighting: function() {
          try {
            settings.config.enableHighlighting = false;
          } catch (e) {
            settings.reportError('disableHighlighting_failed', e);
          }
        },

        getRateStats: function(windows) {
          try {
            // Default windows: 1s, 5s, 30s
            windows = windows || [1000, 5000, 30000];

            var now = Date.now();
            var rates = {};
            var counts = {};

            // Count mutations in each window
            for (var i = 0; i < windows.length; i++) {
              var windowMs = windows[i];
              var windowStart = now - windowMs;
              var count = 0;

              // Count from end (most recent) for efficiency
              for (var j = shared.mutations.length - 1; j >= 0; j--) {
                if (shared.mutations[j].timestamp < windowStart) break;
                count++;
              }

              var label = windowMs < 1000 ? windowMs + 'ms' : (windowMs / 1000) + 's';
              counts[label] = count;
              rates[label] = count / (windowMs / 1000); // mutations per second
            }

            // Calculate acceleration ratios
            var acceleration = {};
            var labels = Object.keys(rates);

            for (var k = 0; k < labels.length - 1; k++) {
              var shortLabel = labels[k];
              var longLabel = labels[k + 1];
              var ratio = rates[shortLabel] / (rates[longLabel] || 0.001); // avoid divide by zero
              acceleration[shortLabel + '/' + longLabel] = Math.round(ratio * 100) / 100;
            }

            // Determine status
            var primaryRatio = acceleration[labels[0] + '/' + labels[1]] || 1;
            var status = primaryRatio > 1.5 ? 'accelerating' :
                         primaryRatio < 0.7 ? 'decelerating' : 'steady';

            // Health check
            var currentRate = rates[labels[0]] || 0;
            var health = currentRate > 50 ? 'critical' :
                         currentRate > 20 ? 'warning' : 'ok';

            return {
              windows: rates,
              counts: counts,
              acceleration: acceleration,
              status: status,
              health: health,
              batch: {
                pending: shared.pendingBatch.length,
                dropped: shared.batchDropped
              },
              max: {
                rate: Math.round(shared.maxRate * 100) / 100,
                timestamp: shared.maxRateTimestamp,
                ago: shared.maxRateTimestamp ? Math.round((now - shared.maxRateTimestamp) / 1000) + 's' : 'n/a'
              }
            };

          } catch (e) {
            settings.reportError('getRateStats_failed', e);
            return { error: e.message || 'getRateStats failed' };
          }
        },

        // Get mutations triggered by specific interaction type
        getTriggeredBy: function(interactionType) {
          try {
            if (typeof interactionType !== 'string') {
              return { error: 'Invalid interaction type' };
            }

            var results = [];
            for (var i = 0; i < shared.mutations.length; i++) {
              try {
                var m = shared.mutations[i];
                if (m && m.triggered_by && m.triggered_by.type === interactionType) {
                  results.push(m);
                }
              } catch (e) {
                // Skip invalid mutation
              }
            }

            return results;
          } catch (e) {
            settings.reportError('getTriggeredBy_failed', e);
            return { error: e.message || 'getTriggeredBy failed' };
          }
        },

        // Get mutations with no triggering interaction (spontaneous updates)
        getUntriggered: function() {
          try {
            var results = [];
            for (var i = 0; i < shared.mutations.length; i++) {
              try {
                var m = shared.mutations[i];
                if (m && !m.triggered_by) {
                  results.push(m);
                }
              } catch (e) {
                // Skip invalid mutation
              }
            }

            return results;
          } catch (e) {
            settings.reportError('getUntriggered_failed', e);
            return { error: e.message || 'getUntriggered failed' };
          }
        },

        // Get correlation statistics
        getCorrelationStats: function() {
          try {
            var stats = {
              total: shared.mutations.length,
              triggered: 0,
              untriggered: 0,
              by_type: {},
              avg_latency: {},
              max_latency: {}
            };

            var latencySum = {};
            var latencyCount = {};
            var latencyMax = {};

            for (var i = 0; i < shared.mutations.length; i++) {
              try {
                var m = shared.mutations[i];
                if (!m) continue;

                if (m.triggered_by) {
                  stats.triggered++;
                  var type = m.triggered_by.type;

                  // Count by type
                  stats.by_type[type] = (stats.by_type[type] || 0) + 1;

                  // Track latency
                  if (typeof m.triggered_by.latency === 'number') {
                    latencySum[type] = (latencySum[type] || 0) + m.triggered_by.latency;
                    latencyCount[type] = (latencyCount[type] || 0) + 1;
                    latencyMax[type] = Math.max(latencyMax[type] || 0, m.triggered_by.latency);
                  }
                } else {
                  stats.untriggered++;
                }
              } catch (e) {
                // Skip invalid mutation
              }
            }

            // Calculate averages
            for (var type in latencySum) {
              if (latencyCount[type] > 0) {
                stats.avg_latency[type] = Math.round(latencySum[type] / latencyCount[type]);
                stats.max_latency[type] = latencyMax[type];
              }
            }

            return stats;
          } catch (e) {
            settings.reportError('getCorrelationStats_failed', e);
            return { error: e.message || 'getCorrelationStats failed' };
          }
        },

        config: settings.config
      };
    }
  } catch (e) {
    console.error('[DevTool][Mutation] Failed to export API:', e);
  }
});

window.__devtool_part.start(function() {
  var utils = window.__devtool_utils;
  var core = window.__devtool_core;
  var hasMutationObserver = typeof MutationObserver !== 'undefined';
  if (!utils || typeof utils.generateSelector !== 'function') {
    console.error('[DevTool][Mutation] Missing or invalid utils dependency');
    return;
  }

  if (!core || typeof core.send !== 'function') {
    console.error('[DevTool][Mutation] Missing or invalid core dependency');
    return;
  }

  if (!hasMutationObserver) {
    console.warn('[DevTool][Mutation] MutationObserver not supported - tracking disabled');
    return;
  }
  return true;
});
