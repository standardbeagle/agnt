// When an interaction happened and when it began, on the page's clock.
window.__devtool_part('interaction/stamps', [
  'interaction/shared', 'interaction/settings'
], function(
  shared, settings
) {
  'use strict';

  // stampNow is taken when the event happens, not when it is recorded or
  // sent: a debounced input is recorded 300ms after its last keystroke and
  // sent in a batch, so its record time can fall after a click that came
  // later. page_time is the page's monotonic clock on the epoch scale
  // (performance.timeOrigin + performance.now()), so stamps from successive
  // documents still order.
  // DOC_ID names this document: a new page load runs this script again and
  // gets another. The recorder tells a click that loaded a new page (the
  // next event has another doc) from one that did not.
  var DOC_ID = (function() {
    var t = 0;
    try { t = Math.round(performance.timeOrigin || 0); } catch (e) { t = 0; }
    return String(t || Date.now()) + '-' + Math.random().toString(36).slice(2, 10);
  })();
  // A press older than this is not the start of the click that follows.
  var PRESS_START_MAX_MS = 10000;

  function related(a, b) {
    try {
      return !!a && !!b && (a === b || (a.contains && a.contains(b)) || (b.contains && b.contains(a)));
    } catch (e) {
      return false;
    }
  }

  function handlePress(e) {
    try {
      var el = e && e.target;
      // mousedown follows pointerdown for the same press: keep the first.
      if (e.type === 'mousedown' && shared.pressStart && shared.pressStart.el === el && shared.pressStart.type === 'pointerdown') return;
      shared.pressStart = { el: el, stamp: stampNow(), type: e.type };
    } catch (err) {
      settings.reportError('handlePress_failed', err);
    }
  }

  // clickStart is the stamp of the press that began a click on el, or null.
  function clickStart(el, stamp) {
    var p = shared.pressStart;
    shared.pressStart = null;
    if (!p || !related(p.el, el)) return null;
    if (stamp.page_time - p.stamp.page_time > PRESS_START_MAX_MS) return null;
    return p.stamp;
  }

  // noteFieldStart notes that the user began on field el. A focus that a
  // press gave the field (a click into it) is that click's: its typing
  // begins at the first keystroke.
  function noteFieldStart(el, byFocus) {
    if (!el || (shared.fieldStart && shared.fieldStart.el === el)) return;
    if (byFocus && shared.pressStart && related(shared.pressStart.el, el)) return;
    shared.fieldStart = { el: el, stamp: stampNow() };
  }

  // currentHref is the page's path and query when an event happens.
  function currentHref() {
    try { return String(location.pathname || '') + String(location.search || ''); } catch (e) { return ''; }
  }

  function stampNow() {
    var t = 0;
    try {
      if (typeof performance !== 'undefined' && performance.now) {
        t = (performance.timeOrigin || performance.timing && performance.timing.navigationStart || 0) + performance.now();
      }
    } catch (e) { t = 0; }
    if (!t) t = Date.now();
    shared.eventSeq++;
    return { page_time: t, seq: shared.eventSeq, href: currentHref() };
  }

  return {
    DOC_ID: DOC_ID,
    handlePress: handlePress,
    clickStart: clickStart,
    noteFieldStart: noteFieldStart,
    currentHref: currentHref,
    stampNow: stampNow
  };
});
