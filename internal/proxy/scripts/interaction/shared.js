// The interactions seen so far and what is waiting to be sent.
window.__devtool_part('interaction/shared', [], function() {
  'use strict';

  return {
    // State
    mouseMoveBuffer: [],
    lastInteractionTime: 0,
    lastMouseSampleTime: 0,
    interactionTimeBase: 0,
    interactions: [],
    interactionIndex: 0,
    pendingBatch: [],
    batchDropped: 0, // total records dropped from pendingBatch
    lastScroll: 0,
    inputDebounce: {},
    batchTimer: null,
    // eventSeq orders events stamped in the same millisecond; with pageTime
    // it is the event's place in the user's sequence (see stampNow).
    eventSeq: 0,
    // An interaction begins before the event that is recorded for it: a
    // click with its pointerdown or mousedown, a typed value with the field's
    // focus or its first keystroke (the value is recorded once typing
    // pauses, stamped by the last keystroke). A page can start requests at
    // any of those moments (a fetch on mousedown, a search per keystroke),
    // and the recorder credits a request to the step whose interaction had
    // begun by then. start_time and start_seq stamp that beginning, on the
    // same clock as page_time and seq.
    // pressStart is the last pointerdown or mousedown: { el, stamp }.
    pressStart: null,
    // fieldStart is when the user began on a field: its focus, else its
    // first keystroke since its value was last recorded: { el, stamp }.
    fieldStart: null
  };
});
