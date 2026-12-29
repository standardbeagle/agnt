// design-lib-walk.js: reads the pages a person opens while a design library is
// being recorded (Pro). (This leading comment keeps wrapModule from merging
// the IIFE into the shared bundle scope.)
//
// Idle until agnt says a recording runs, which it tells trusted connections
// only. Then each distinct state of a page is read once it has settled, by
// __devtool_designlib.extract({walk: true}): it changes nothing in the page,
// presses nothing and reads no text and no field value.

(function() {
  'use strict';

  var core = window.__devtool_core;
  var page = window.__devtool_page;
  if (!core || !page || typeof core.onMessage !== 'function') return;

  var SETTLE_MS = 800;       // quiet time before a changed page is read
  var SETTLE_MAX_MS = 3000;  // a page that never stops changing is read anyway
  var FONT_WAIT_MS = 5000;
  var MAX_READINGS_PER_VIEW = 10;
  var SAME_LIMIT = 3;        // equal readings in a row before backing off
  var SAME_WAIT_MS = 10000;

  var rec = null;       // {name, start} while recording
  var view = null;      // {key, count, same, until}
  var unsent = false;   // a page was read while agnt was not connected
  var running = false;
  var again = false;
  var timer = 0;
  var waitingSince = 0; // when the pending reading was first asked for
  var observer = null;
  var lastBody = {};    // view key → last reading sent

  function now() { return Date.now(); }

  // A hash is part of the route only as #/ or #!.
  function viewKey() {
    var l = page.win().location;
    return l.pathname + (/^#[!\/]/.test(l.hash) ? l.hash.split('?')[0] : '') + '|' + (page.win().innerWidth || 0);
  }

  function schedule(ms) {
    if (!rec) return;
    clearTimeout(timer);
    if (!waitingSince) waitingSince = now();
    var wait = Math.max(0, Math.min(ms, waitingSince + SETTLE_MAX_MS - now()));
    // A page that keeps moving and keeps reading the same is not read every few
    // seconds for the whole recording. Another route or width is.
    if (view && view.until && view.key === viewKey()) wait = Math.max(wait, view.until - now());
    timer = setTimeout(read, wait);
  }

  function read() {
    waitingSince = 0;
    if (!rec) return;
    if (running) { again = true; return; }
    // agnt may be gone for good: read nothing until it says a recording runs.
    if (core.isConnected && !core.isConnected()) { unsent = true; return; }
    var key = viewKey();
    if (!view || view.key !== key) view = { key: key, count: 0, same: 0, until: 0 };
    if (view.count >= MAX_READINGS_PER_VIEW) {
      if (!view.over) { view.over = true; core.send('design_walk_skipped', { name: rec.name }); }
      return;
    }
    running = true;
    var mine = rec;
    window.__devtool_designlib.extract({ walk: true }).then(function(r) {
      if (rec === mine && viewKey() === key) send(r, key);
      if (r.moving) schedule(SETTLE_MS / 2);
    }, function(e) {
      if (core.reportError) core.reportError('design-walk', e);
    }).then(function() {
      running = false;
      if (again) { again = false; schedule(SETTLE_MS); }
    });
  }

  function send(r, key) {
    var body = JSON.stringify(r.obs);
    if (lastBody[key] === body) {
      if (++view.same >= SAME_LIMIT) view.until = now() + SAME_WAIT_MS;
      return;
    }
    if (core.send('design_walk_reading', { name: rec.name, obs: r.obs, moving: r.moving }) === false) {
      unsent = true; // the next design_walk_state asks again
      return;
    }
    lastBody[key] = body;
    view.count++;
    view.same = view.until = 0;
  }

  function onChange() { schedule(SETTLE_MS); }

  function begin(name, start) {
    if (rec && rec.name === name && rec.start === start) {
      if (unsent) { unsent = false; schedule(SETTLE_MS); }
      return;
    }
    end();
    rec = { name: name, start: start };
    unsent = false;
    view = null;
    lastBody = {};
    var win = page.win();
    win.addEventListener('resize', onChange);
    win.addEventListener('popstate', onChange);
    win.addEventListener('hashchange', onChange);
    var fonts = page.doc().fonts;
    if (fonts && fonts.addEventListener) fonts.addEventListener('loadingdone', onChange);
    if (typeof MutationObserver === 'function' && page.html()) {
      observer = new MutationObserver(function(list) {
        for (var i = 0; i < list.length; i++) if (!page.isAgntNode(list[i].target)) { onChange(); return; }
      });
      observer.observe(page.html(), { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'disabled', 'aria-disabled', 'aria-expanded', 'data-state'] });
    }
    whenSettled(function() { schedule(50); });
  }

  function whenSettled(fn) {
    var done = false;
    var go = function() { if (!done) { done = true; fn(); } };
    var fonts = function() {
      var d = page.doc();
      setTimeout(go, FONT_WAIT_MS);
      if (d.fonts && d.fonts.ready && d.fonts.ready.then) d.fonts.ready.then(go, go); else go();
    };
    if (page.doc().readyState === 'complete') fonts();
    else page.win().addEventListener('load', fonts, { once: true });
  }

  function end() {
    if (!rec) return;
    rec = null;
    again = false;
    waitingSince = 0;
    clearTimeout(timer);
    var win = page.win();
    win.removeEventListener('resize', onChange);
    win.removeEventListener('popstate', onChange);
    win.removeEventListener('hashchange', onChange);
    var fonts = page.doc().fonts;
    if (fonts && fonts.removeEventListener) fonts.removeEventListener('loadingdone', onChange);
    if (observer) { observer.disconnect(); observer = null; }
  }

  core.onMessage(function(msg) {
    if (!msg || msg.type !== 'design_walk_state') return;
    // A frame nested in the app is read as part of the page that holds it.
    var ctx = window.__devtool_context;
    if (ctx && ctx.isPassive()) return;
    var p = msg.payload || {};
    if (p.recording && p.name) begin(String(p.name), String(p.start || '')); else end();
  });
})();
