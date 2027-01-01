// What is tracked and how much is kept, and reporting a failure of the tracking itself.
window.__devtool_part('interaction/settings', [], function() {
  'use strict';

  var core = window.__devtool_core;

  // Error reporting
  function reportError(context, error) {
    try {
      if (core && typeof core.reportError === 'function') {
        core.reportError('[Interaction] ' + context, error);
      } else {
        console.error('[DevTool][Interaction]', context, error);
      }
    } catch (e) {
      console.error('[DevTool][Interaction] Error reporting failed:', e);
    }
  }

  // Configuration with safe defaults
  var config = {
    maxHistorySize: 500,
    debounceScroll: 100,
    debounceInput: 300,
    truncateText: 100,
    mouseMoveWindow: 60000,
    mouseMoveInterval: 100,
    sendBatchSize: 10,
    sendInterval: 1000
  };

  return {
    reportError: reportError,
    config: config
  };
});
