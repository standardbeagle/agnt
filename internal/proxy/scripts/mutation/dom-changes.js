// The DOM's changes: reading them, naming what triggered them, and sending them.
window.__devtool_part('mutation/dom-changes', [
  'mutation/shared', 'mutation/settings', 'mutation/highlight'
], function(
  shared, settings, highlight
) {
  'use strict';

  var utils = window.__devtool_utils;
  var core = window.__devtool_core;
  var hasMutationObserver = typeof MutationObserver !== 'undefined';

  var MAX_PENDING_BATCH = 300; // hard cap; oldest entries dropped on overflow

  // Mutation telemetry belongs to the canonical content frame only — the same
  // gate interaction.js applies. The chrome shell never ships this module, but
  // the full bundle also lands in passive foreign frames (nested embeds), where
  // observers and timers would run with no transport to report to. Standalone
  // pages (no frame context) resolve to content and keep full tracking.
  function isTelemetryFrame() {
    try {
      var ctx = window.__devtool_context;
      return !ctx || !ctx.role || ctx.role === 'content';
    } catch (e) {
      return true;
    }
  }

  // Bounded enqueue for the send batch: drop-oldest at MAX_PENDING_BATCH so
  // a mutation storm (or a dead transport) cannot grow the queue unbounded.
  function queueBatchRecord(record) {
    shared.pendingBatch.push(record);
    if (shared.pendingBatch.length > MAX_PENDING_BATCH) {
      var overflow = shared.pendingBatch.length - MAX_PENDING_BATCH;
      shared.pendingBatch.splice(0, overflow);
      shared.batchDropped += overflow;
    }
  }

  // Safe element ignore check
  function shouldIgnore(node) {
    if (!node) return true;
    if (!(node instanceof HTMLElement)) return true;

    try {
      for (var i = 0; i < settings.config.ignoreSelectors.length; i++) {
        try {
          if (node.matches && typeof node.matches === 'function') {
            if (node.matches(settings.config.ignoreSelectors[i])) return true;
          }
          if (node.closest && typeof node.closest === 'function') {
            if (node.closest(settings.config.ignoreSelectors[i])) return true;
          }
        } catch (e) {
          // Invalid selector - skip
        }
      }
    } catch (e) {
      settings.reportError('shouldIgnore_failed', e);
    }

    return false;
  }

  // Safe selector generation
  function safeGenerateSelector(element) {
    try {
      if (!element || typeof utils.generateSelector !== 'function') {
        return null;
      }
      return utils.generateSelector(element);
    } catch (e) {
      settings.reportError('selector_generation_failed', e);
      return null;
    }
  }

  // Safe NodeList to Array conversion
  function nodeListToArray(nodeList) {
    if (!nodeList) return [];

    try {
      if (Array.isArray(nodeList)) return nodeList;

      var arr = [];
      for (var i = 0; i < nodeList.length; i++) {
        arr.push(nodeList[i]);
      }
      return arr;
    } catch (e) {
      settings.reportError('nodeList_conversion_failed', e);
      return [];
    }
  }

  // Find triggering interaction for a mutation
  // Returns the most recent interaction within the correlation window (500ms)
  //
  // This runs on EVERY tracked mutation, so it is gated: the interaction
  // history fetch is cached for a short window, and the whole correlation is
  // skipped (one cached array index check) unless there was an interaction
  // within the last 5 seconds.
  var INTERACTION_RECENT_MS = 5000;
  var interactionCache = { at: 0, list: null };

  function findTriggeringInteraction(timestamp) {
    try {
      // Check if interactions module is available
      if (!window.__devtool_interactions || typeof window.__devtool_interactions.getHistory !== 'function') {
        return null;
      }

      // Throttled history fetch (100ms cache) — mutation bursts reuse it.
      if (!interactionCache.list || timestamp - interactionCache.at >= 100) {
        interactionCache.list = window.__devtool_interactions.getHistory(20) || [];
        interactionCache.at = timestamp;
      }
      var interactions = interactionCache.list;
      if (!interactions || interactions.length === 0) return null;

      // Cheap gate: no interaction in the last 5s -> nothing to correlate.
      var newest = interactions[interactions.length - 1];
      if (!newest || typeof newest.timestamp !== 'number' ||
          timestamp - newest.timestamp > INTERACTION_RECENT_MS) {
        return null;
      }

      var correlationWindow = 500; // 500ms window
      var windowStart = timestamp - correlationWindow;

      // Find most recent interaction before this mutation
      for (var i = interactions.length - 1; i >= 0; i--) {
        var interaction = interactions[i];
        if (interaction && interaction.timestamp <= timestamp && interaction.timestamp >= windowStart) {
          return {
            type: interaction.event_type,
            timestamp: interaction.timestamp,
            latency: timestamp - interaction.timestamp,
            target: interaction.target ? interaction.target.selector : null
          };
        }
      }

      return null;
    } catch (e) {
      // Silently ignore - correlation is optional
      return null;
    }
  }

  // Mutation observer callback with comprehensive error handling
  function handleMutations(mutationsList) {
    if (!mutationsList || mutationsList.length === 0) return;

    try {
      for (var i = 0; i < mutationsList.length; i++) {
        try {
          var mutation = mutationsList[i];
          if (!mutation) continue;

          // Handle added/removed nodes
          if (mutation.type === 'childList') {
            try {
              // Added nodes
              var addedNodes = nodeListToArray(mutation.addedNodes);
              for (var j = 0; j < addedNodes.length; j++) {
                try {
                  var node = addedNodes[j];
                  if (shouldIgnore(node)) continue;

                  var now = Date.now();
                  var triggeredBy = findTriggeringInteraction(now);

                  var record = {
                    mutation_type: 'added',
                    target: {
                      selector: safeGenerateSelector(mutation.target),
                      tag: mutation.target.tagName ? mutation.target.tagName.toLowerCase() : 'unknown',
                      id: mutation.target.id || undefined
                    },
                    added: [{
                      selector: node.nodeType === 1 ? safeGenerateSelector(node) : null,
                      tag: node.nodeName ? node.nodeName.toLowerCase() : 'unknown',
                      id: node.id || undefined,
                      html: utils.passwordSafeOuterHTML(node).substring(0, 500) || undefined
                    }],
                    timestamp: now,
                    triggered_by: triggeredBy
                  };

                  shared.mutations.push(record);
                  queueBatchRecord(record);

                  if (node instanceof HTMLElement) {
                    highlight.highlightMutation(node, settings.config.highlightAddedColor);
                  }
                } catch (e) {
                  settings.reportError('added_node_processing_failed', e);
                }
              }

              // Removed nodes
              var removedNodes = nodeListToArray(mutation.removedNodes);
              for (var k = 0; k < removedNodes.length; k++) {
                try {
                  var rnode = removedNodes[k];
                  if (shouldIgnore(rnode)) continue;

                  var rNow = Date.now();
                  var rTriggeredBy = findTriggeringInteraction(rNow);

                  var rrecord = {
                    mutation_type: 'removed',
                    target: {
                      selector: safeGenerateSelector(mutation.target),
                      tag: mutation.target.tagName ? mutation.target.tagName.toLowerCase() : 'unknown',
                      id: mutation.target.id || undefined
                    },
                    removed: [{
                      tag: rnode.nodeName ? rnode.nodeName.toLowerCase() : 'unknown',
                      id: rnode.id || undefined,
                      html: utils.passwordSafeOuterHTML(rnode).substring(0, 200) || undefined
                    }],
                    timestamp: rNow,
                    triggered_by: rTriggeredBy
                  };

                  shared.mutations.push(rrecord);
                  queueBatchRecord(rrecord);
                } catch (e) {
                  settings.reportError('removed_node_processing_failed', e);
                }
              }
            } catch (e) {
              settings.reportError('childList_mutation_failed', e);
            }
          }

          // Handle attribute changes
          if (mutation.type === 'attributes' && settings.config.trackAttributes) {
            try {
              var target = mutation.target;
              if (shouldIgnore(target)) continue;

              var attrValue = null;
              try {
                if (target && typeof target.getAttribute === 'function' && mutation.attributeName) {
                  attrValue = target.getAttribute(mutation.attributeName);
                }
              } catch (e) {
                // getAttribute failed - use null
              }

              // A password field's value attribute is the password whenever
              // the page mirrors the typed value into it (React's controlled
              // inputs do). The change is still recorded, never its text —
              // the same rule interaction.js applies to the input event.
              var aOldValue = mutation.oldValue || null;
              if (mutation.attributeName === 'value' && utils.isPasswordInput(target)) {
                aOldValue = aOldValue === null ? null : '[redacted]';
                attrValue = attrValue === null ? null : '[redacted]';
              }

              var aNow = Date.now();
              var aTriggeredBy = findTriggeringInteraction(aNow);

              var arecord = {
                mutation_type: 'attributes',
                target: {
                  selector: safeGenerateSelector(target),
                  tag: target.tagName ? target.tagName.toLowerCase() : 'unknown',
                  id: target.id || undefined
                },
                attribute: {
                  name: mutation.attributeName || 'unknown',
                  old_value: aOldValue,
                  new_value: attrValue
                },
                timestamp: aNow,
                triggered_by: aTriggeredBy
              };

              shared.mutations.push(arecord);
              queueBatchRecord(arecord);
              highlight.highlightMutation(target, settings.config.highlightModifiedColor);
            } catch (e) {
              settings.reportError('attribute_mutation_failed', e);
            }
          }
        } catch (e) {
          settings.reportError('mutation_processing_failed', e);
        }
      }

      // Trim history
      try {
        if (shared.mutations.length > settings.config.maxHistorySize) {
          shared.mutations = shared.mutations.slice(-settings.config.maxHistorySize);
        }
      } catch (e) {
        settings.reportError('history_trim_failed', e);
      }

    } catch (e) {
      settings.reportError('handleMutations_failed', e);
    }
  }

  // Safe batch send
  function sendBatch() {
    try {
      if (shared.pendingBatch.length === 0) return;

      var batch = shared.pendingBatch.splice(0, settings.config.sendBatchSize);

      if (core && typeof core.send === 'function') {
        core.send('mutations', { events: batch });
      }
    } catch (e) {
      settings.reportError('sendBatch_failed', e);
    }
  }

  // Safe observer start
  function startObserver() {
    try {
      if (shared.observer || shared.disposed || !isTelemetryFrame()) return;

      if (!hasMutationObserver) {
        console.warn('[DevTool][Mutation] MutationObserver not available');
        return;
      }

      if (!document.body) {
        console.warn('[DevTool][Mutation] document.body not available');
        return;
      }

      // Create observer with wrapped callback
      try {
        shared.observer = new MutationObserver(function(mutations) {
          try {
            handleMutations(mutations);
          } catch (e) {
            settings.reportError('observer_callback_failed', e);
          }
        });
      } catch (e) {
        settings.reportError('observer_creation_failed', e);
        return;
      }

      // Configure options with validation
      var options = {
        childList: true,
        subtree: true,
        attributes: settings.config.trackAttributes,
        attributeOldValue: settings.config.trackAttributes, // Fixed: match attributes setting
        characterData: settings.config.trackCharacterData,
        characterDataOldValue: settings.config.trackCharacterData // Fixed: match characterData setting
      };

      // Start observing with validation
      try {
        shared.observer.observe(document.body, options);
      } catch (e) {
        settings.reportError('observer_observe_failed', e);
        shared.observer = null;
      }

    } catch (e) {
      settings.reportError('startObserver_failed', e);
    }
  }

  // Safe observer stop
  function stopObserver() {
    try {
      if (shared.observer && typeof shared.observer.disconnect === 'function') {
        shared.observer.disconnect();
        shared.observer = null;
      }
    } catch (e) {
      settings.reportError('stopObserver_failed', e);
    }
  }

  // Start batch sender with error handling
  try {
    shared.batchTimer = setInterval(function() {
      try {
        sendBatch();
      } catch (e) {
        settings.reportError('batch_timer_failed', e);
      }
    }, settings.config.sendInterval);
  } catch (e) {
    settings.reportError('setInterval_failed', e);
  }

  return {
    isTelemetryFrame: isTelemetryFrame,
    shouldIgnore: shouldIgnore,
    safeGenerateSelector: safeGenerateSelector,
    nodeListToArray: nodeListToArray,
    startObserver: startObserver,
    stopObserver: stopObserver
  };
});
