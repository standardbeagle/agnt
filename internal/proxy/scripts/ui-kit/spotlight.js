// The outline that shows which element the agent is working on.
window.__devtool_part('ui-kit/spotlight', [
  'ui-kit/kit-styles', 'ui-kit/activity', 'ui-kit/activity-frames'
], function(
  kitStyles, activity, activityFrames
) {
  'use strict';

  var T = window.__devtoolTokens;

    function ctx() { return window.__devtool_context || null; }
  function myFrameId() {
    var c = ctx();
    try { return c ? c.frameId() : ''; } catch (e) { return ''; }
  }
  // Same predicate core.js uses to decide whether an execute runs here.
  function execRunsHere(target) {
    var role = activity.frameRole();
    var t = target || '';
    // An empty target never matches by id: '' means "every content frame".
    return (t === '' && role !== 'chrome') || (t !== '' && t === myFrameId()) || (t === '@chrome' && role === 'chrome');
  }
  function contentKit() {
    var c = ctx();
    if (!c) return null;
    try {
      var active = c.activeContent && c.activeContent();
      var w = active && active.win;
      if (!w) {
        var f = c.contentFrame && c.contentFrame();
        w = f && f.contentWindow;
      }
      return w && w !== window && w.__devtoolKit ? w.__devtoolKit : null;
    } catch (e) { return null; }
  }

  function deepActive() {
    var a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  function isDevtoolNode(el) {
    for (var n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
      if (n.id && typeof n.id === 'string' && n.id.indexOf('__devtool') === 0) return true;
      if (n === document.documentElement) return false;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Spotlight: a ring on the element the agent is touching, with a plain
  // label. Driven automatically by agent.exec events that name a selector,
  // and by surfaces through spotlight.show().
  // ---------------------------------------------------------------------------
  var spot = { el: null, tag: null, target: null, selector: '', label: '', tone: 'agent', until: 0, raf: 0 };
  var SPOT_TTL = 4000;

  function spotPaint() {
    spot.raf = 0;
    if (!spot.el || !spot.target) return;
    if (Date.now() > spot.until || !spot.target.isConnected) { spotlightClear(); return; }
    var r = spot.target.getBoundingClientRect();
    if (!(r.width > 0 || r.height > 0)) { spotlightClear(); return; }
    var pad = 4;
    var radius = 8;
    try {
      var br = parseFloat(spot.target.ownerDocument.defaultView.getComputedStyle(spot.target).borderTopLeftRadius);
      if (br > 0) radius = Math.min(br + pad, 20);
    } catch (e) { /* default radius */ }
    var s = spot.el.style;
    s.left = Math.round(r.left - pad) + 'px';
    s.top = Math.round(r.top - pad) + 'px';
    s.width = Math.round(r.width + pad * 2) + 'px';
    s.height = Math.round(r.height + pad * 2) + 'px';
    s.borderRadius = radius + 'px';
    if (r.top - pad < 34) spot.el.setAttribute('data-tag-below', '');
    else spot.el.removeAttribute('data-tag-below');
    // Keep the tag on screen: right-align it to the ring when it would run
    // past the right edge.
    var tagW = spot.tag ? spot.tag.getBoundingClientRect().width : 0;
    var vw = window.innerWidth || 0;
    if (vw && tagW && r.left - pad + tagW > vw - 8) spot.el.setAttribute('data-tag-end', '');
    else spot.el.removeAttribute('data-tag-end');
    if (typeof requestAnimationFrame === 'function') spot.raf = requestAnimationFrame(spotPaint);
  }

  function resolveTarget(o) {
    if (o.element && o.element.nodeType === 1) return o.element;
    if (!o.selector) return null;
    try {
      var el = document.querySelector(o.selector);
      return el && !isDevtoolNode(el) ? el : null;
    } catch (e) { return null; }
  }

  // spotlight.show({ selector | element, label, tone, ttl }) -> boolean
  // tone: 'agent' (default) | 'success' | 'warning' | 'danger' | 'accent'.
  // In the chrome shell a selector is resolved in the active content frame.
  function spotlightShow(o) {
    o = o || {};
    if (!o.element && activity.frameRole() === 'chrome') {
      var k = contentKit();
      return k ? k.spotlight.show(o) : false;
    }
    var target = resolveTarget(o);
    if (!target) return false;
    var root = kitStyles.mountRoot();
    if (!root) return false;
    kitStyles.adopt(kitStyles.defaultRoot());
    if (!spot.el || !spot.el.isConnected) {
      spot.el = document.createElement('div');
      spot.el.id = '__devtool-spotlight';
      spot.el.className = 'agnt-spot';
      spot.el.setAttribute('aria-hidden', 'true');
      spot.tag = document.createElement('div');
      spot.tag.className = 'agnt-spot-tag';
      spot.el.appendChild(spot.tag);
      root.appendChild(spot.el);
    }
    spot.target = target;
    spot.selector = o.selector || '';
    spot.tone = ['agent', 'success', 'warning', 'danger', 'accent'].indexOf(o.tone) !== -1 ? o.tone : 'agent';
    spot.label = String(o.label || '').slice(0, 120);
    spot.el.setAttribute('data-tone', spot.tone);
    spot.tag.textContent = '';
    if (spot.tone === 'success') spot.tag.appendChild(activityFrames.checkIcon(14));
    spot.tag.appendChild(document.createTextNode(spot.label));
    spot.tag.hidden = !spot.label;
    spot.until = Date.now() + (o.ttl > 0 ? o.ttl : SPOT_TTL);
    if (spot.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(spot.raf);
    spot.raf = 0;
    spotPaint();
    return true;
  }

  function spotlightClear() {
    if (spot.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(spot.raf);
    spot.raf = 0;
    spot.target = null;
    var el = spot.el;
    if (!el) return;
    spot.el = null;
    if (T.motion().reduce) { if (el.parentNode) el.parentNode.removeChild(el); return; }
    el.setAttribute('data-leaving', '');
    // This ring's own timer: the next ring can arrive before it is gone.
    setTimeout(function() {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, T.dur.fast + 40);
  }

  var spotlight = {
    show: spotlightShow,
    clear: function() {
      if (activity.frameRole() === 'chrome') { var k = contentKit(); if (k) k.spotlight.clear(); }
      spotlightClear();
    },
    current: function() {
      if (activity.frameRole() === 'chrome') { var k = contentKit(); return k ? k.spotlight.current() : null; }
      return spot.target ? { selector: spot.selector, label: spot.label, tone: spot.tone } : null;
    }
  };

  return {
    ctx: ctx,
    execRunsHere: execRunsHere,
    deepActive: deepActive,
    isDevtoolNode: isDevtoolNode,
    spotlightShow: spotlightShow,
    spotlight: spotlight
  };
});
