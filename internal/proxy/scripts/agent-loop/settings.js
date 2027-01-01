// The times, limits and presets of the incident cards and the chaos HUD.
window.__devtool_part('agent-loop/settings', [], function() {
  'use strict';

  var MAX_CARDS = 3;
  // A card the agent has pulled and the page cannot re-check (a JS error) has
  // done its job once the stepper shows Received; it leaves after this long.
  var PULLED_DISMISS_MS = 8000;
  // The verified / reported moment holds this long (paused while hovered or
  // focused), then the card folds away. The incident stays in incidents().
  var VERIFIED_HOLD_MS = 10000;
  var EXPECTED_HOLD_MS = 9000;
  var UNDO_MS = 5000;
  var RESUME_MIN_MS = 2000;
  var VERIFY_POLL_MS = 600;
  var TICK_MS = 1000;
  var CTL_TIMEOUT_MS = 4000;
  var COPIED_MS = 1500;
  var HISTORY_MAX = 50;
  var HIT_LOG_SHOWN = 5;
  var SLOT_KEY = '__devtool_chaos_hud_slot';
  var PRESETS = [['flaky-api', 'Flaky API'], ['slow-connection', 'Slow connection'], ['rate-limited', 'Rate limited']];

  return {
    MAX_CARDS: MAX_CARDS,
    PULLED_DISMISS_MS: PULLED_DISMISS_MS,
    VERIFIED_HOLD_MS: VERIFIED_HOLD_MS,
    EXPECTED_HOLD_MS: EXPECTED_HOLD_MS,
    UNDO_MS: UNDO_MS,
    RESUME_MIN_MS: RESUME_MIN_MS,
    VERIFY_POLL_MS: VERIFY_POLL_MS,
    TICK_MS: TICK_MS,
    CTL_TIMEOUT_MS: CTL_TIMEOUT_MS,
    COPIED_MS: COPIED_MS,
    HISTORY_MAX: HISTORY_MAX,
    HIT_LOG_SHOWN: HIT_LOG_SHOWN,
    SLOT_KEY: SLOT_KEY,
    PRESETS: PRESETS
  };
});
