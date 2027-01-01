// Waiting until a page has settled, and where to take its picture.
window.__devtool_part('design-lib/settling', ['design-lib/reading'], function(reading) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

  // docStatus is the HTTP status the page's document was served with
  // (Navigation Timing responseStatus), or 0 when the engine does not say.
  function docStatus(win) {
    try {
      var nav = win.performance.getEntriesByType('navigation')[0];
      return (nav && nav.responseStatus) || 0;
    } catch (e) { return 0; }
  }

  // settle resolves once the page document has loaded, its web fonts are in,
  // and the DOM has been quiet for quietMs (default 400), or after maxMs
  // (default 5000) whatever happens. It answers {settled: "high"|"low", ms}.
  function settle(opts) {
    opts = opts || {};
    var quietMs = opts.quietMs || 400, maxMs = opts.maxMs || 5000;
    var t0 = Date.now();
    return new Promise(function(resolve) {
      var pd = pageDom();
      var done = false, last = Date.now(), obs = null;
      var finish = function(level) {
        if (done) return;
        done = true;
        if (obs) obs.disconnect();
        resolve({ settled: level, ms: Date.now() - t0 });
      };
      var tick = function() {
        if (done) return;
        var doc = pd.doc();
        if (Date.now() - t0 >= maxMs) { finish('low'); return; }
        if (doc.readyState === 'complete' && doc.body) {
          if (!obs && typeof MutationObserver === 'function') {
            obs = new MutationObserver(function() { last = Date.now(); });
            obs.observe(doc.body, { childList: true, subtree: true, attributes: true, characterData: true });
            last = Date.now();
          }
          var fontsReady = !doc.fonts || doc.fonts.status === 'loaded';
          if (fontsReady && Date.now() - last >= quietMs) { finish('high'); return; }
        }
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  function settleAndExtract(opts) {
    return settle(opts).then(function(s) {
      return Promise.resolve(reading.extract(opts)).then(function(obs) {
        obs.settle = s.settled;
        obs.settle_ms = s.ms;
        return obs;
      });
    });
  }

  // shotRect scrolls a component into view and returns its viewport rect for
  // a screenshot clip, clamped to the viewport, or null when it is gone or
  // hidden. The crawl calls it once per new component variant.
  // shotRectPainted is shotRect after two animation frames, so the scroll
  // has painted before the crawl captures it.
  function shotRectPainted(sel) {
    var r = shotRect(sel);
    if (!r) return Promise.resolve(null);
    var win = pageDom().win();
    var raf = win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : function(f) { return setTimeout(f, 16); };
    return new Promise(function(resolve) {
      raf(function() { raf(function() { resolve(shotRect(sel)); }); });
    });
  }

  function shotRect(sel) {
    var pd = pageDom();
    var el = sel ? pd.query(sel) : null;
    if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* old engine */ }
    var r = el.getBoundingClientRect();
    var win = pd.win();
    var x = Math.max(0, r.left), y = Math.max(0, r.top);
    var w = Math.min(r.right, win.innerWidth) - x, h = Math.min(r.bottom, win.innerHeight) - y;
    if (w < 2 || h < 2) return null;
    return { x: x, y: y, w: w, h: h, clipped: w < r.width - 1 || h < r.height - 1 };
  }

  return {
    docStatus: docStatus,
    settle: settle,
    settleAndExtract: settleAndExtract,
    shotRectPainted: shotRectPainted,
    shotRect: shotRect
  };
});
