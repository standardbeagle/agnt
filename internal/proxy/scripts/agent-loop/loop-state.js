// The incidents and the chaos run as the page knows them.
window.__devtool_part('agent-loop/loop-state', [], function() {
  'use strict';

  var state = {
    cards: [],          // visible cards, newest last
    history: {},        // fp -> record (every incident this page was shown)
    order: [],          // fps, oldest first (history retention)
    chaos: null,        // last confirmed chaos_state snapshot
    chaosReq: 0,
    pending: {},        // request_id -> callback
    ctl: null,          // { action, label } while a HUD control is pending
    ctlError: '',       // last control failure, until the next confirmed state
    firingSince: 0,     // when this page saw injection switch on (0 = unknown)
    popOpen: false,
    endUndo: null,      // { rules, enabled, timer } after "End chaos"
    hideUndo: null,     // { fp, timer } after a card is hidden
    overflowed: {},     // fps pushed out of the stack by the cap
    alias: {},          // fp -> fp of the family card that shows it
    // Occurrences already shown on a card that was hidden, per fingerprint.
    // The inbox count is cumulative; a reopened card counts only what is new.
    baseline: {},
    verifyTimer: null,
    tickTimer: null,
    modeOpen: false,
    listeners: []
  };

  return {
    state: state
  };
});
