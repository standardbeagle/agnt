// The most changes seen in one second.
window.__devtool_part('mutation/rate', [
  'mutation/shared', 'mutation/settings', 'mutation/dom-changes'
], function(
  shared, settings, domChanges
) {
  'use strict';

  var maxRateWindow = 1000; // Track max over 1s windows

  // Start max rate tracking (checks current rate and updates max)
  function startMaxRateTracking() {
    try {
      if (shared.disposed || shared.rateCheckInterval || !domChanges.isTelemetryFrame()) return;
      shared.maxRateTracking = true;

      shared.rateCheckInterval = setInterval(function() {
        try {
          if (!shared.maxRateTracking) return;

          var now = Date.now();
          var windowStart = now - maxRateWindow;
          var count = 0;

          // Count mutations in last window (from end for efficiency)
          for (var i = shared.mutations.length - 1; i >= 0; i--) {
            if (shared.mutations[i].timestamp < windowStart) break;
            count++;
          }

          var rate = count / (maxRateWindow / 1000); // mutations per second

          if (rate > shared.maxRate) {
            shared.maxRate = rate;
            shared.maxRateTimestamp = now;
          }
        } catch (e) {
          settings.reportError('rate_check_failed', e);
        }
      }, 1000); // Check every second
    } catch (e) {
      settings.reportError('startMaxRateTracking_failed', e);
    }
  }

  // Initialize when DOM is ready
  try {
    if (document.body) {
      domChanges.startObserver();

      // Start max rate tracking after 3 seconds (let initial render settle)
      setTimeout(function() {
        try {
          startMaxRateTracking();
        } catch (e) {
          settings.reportError('delayed_max_tracking_start_failed', e);
        }
      }, 3000);
    } else {
      if (typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', function() {
          try {
            domChanges.startObserver();

            // Start max rate tracking after 3 seconds
            setTimeout(function() {
              try {
                startMaxRateTracking();
              } catch (e) {
                settings.reportError('delayed_max_tracking_start_failed', e);
              }
            }, 3000);
          } catch (e) {
            settings.reportError('DOMContentLoaded_handler_failed', e);
          }
        });
      }
    }
  } catch (e) {
    settings.reportError('initialization_failed', e);
  }
});
