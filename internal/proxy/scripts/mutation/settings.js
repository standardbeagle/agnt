// What is tracked and how much is kept, and reporting a failure of the tracking itself.
window.__devtool_part('mutation/settings', [], function() {
  'use strict';

  var core = window.__devtool_core;

  // Error reporting
  function reportError(context, error) {
    try {
      if (core && typeof core.reportError === 'function') {
        core.reportError('[Mutation] ' + context, error);
      } else {
        console.error('[DevTool][Mutation]', context, error);
      }
    } catch (e) {
      console.error('[DevTool][Mutation] Error reporting failed:', e);
    }
  }

  // Configuration with safe defaults
  var config = {
    maxHistorySize: 200,
    highlightDuration: 2000,
    highlightAddedColor: 'rgba(0, 255, 0, 0.2)',
    highlightRemovedColor: 'rgba(255, 0, 0, 0.2)',
    highlightModifiedColor: 'rgba(255, 255, 0, 0.2)',
    trackAttributes: true,
    trackCharacterData: false,
    enableHighlighting: false,  // OFF by default - enable via API (React-friendly)
    ignoreSelectors: ['.__devtool', '#__devtool-overlays', 'script', 'style', 'link'],
    sendBatchSize: 10,
    sendInterval: 1000
  };

  return {
    reportError: reportError,
    config: config
  };
});
