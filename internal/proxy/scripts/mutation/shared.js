// The changes seen so far, and the timers and the observer that run.
window.__devtool_part('mutation/shared', [], function() {
  'use strict';

  return {
    mutations: [],
    pendingBatch: [],
    batchDropped: 0, // total records dropped from pendingBatch
    observer: null,
    batchTimer: null,
    disposed: false,
    // Max mutation rate tracking (starts after page load settles)
    maxRateTracking: false,
    maxRate: 0,
    maxRateTimestamp: 0,
    rateCheckInterval: null
  };
});
