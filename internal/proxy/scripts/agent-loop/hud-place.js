// Where the chaos HUD sits, and dragging it.
window.__devtool_part('agent-loop/hud-place', [
  'agent-loop/shared', 'agent-loop/settings', 'agent-loop/loop-state', 'agent-loop/widgets',
  'agent-loop/hud'
], function(
  shared, settings, loopState, widgets, hud
) {
  'use strict';

  var frameContext = window.__devtool_context;
  var kit = window.__devtoolKit;

  // --- placement: never over the host's nav or controls

  var SLOTS = ['bottom-center', 'top-center', 'top-right', 'top-left', 'bottom-right', 'bottom-left'];

  function savedSlot() {
    try { var v = sessionStorage.getItem(settings.SLOT_KEY); return SLOTS.indexOf(v) !== -1 ? v : ''; } catch (e) { return ''; }
  }

  function currentSlot() {
    return (shared.hud && shared.hud.getAttribute('data-slot')) || savedSlot() || 'bottom-center';
  }

  // zoomOf: a host (or a recording) may zoom the root element; fixed
  // positions are then in zoomed CSS px, so the viewport is divided by it.
  function zoomOf() {
    var z = parseFloat(document.documentElement.style.zoom || '1');
    return z > 0 ? z : 1;
  }

  // slotRect: where a slot puts a w×h box, in the mount's CSS px. Used to
  // probe for host controls and to snap a drag; placement itself anchors to
  // the viewport edges (placeFixed) so zoom and resizes cannot push it off.
  // bottomBand: a bottom-centre HUD shares the bottom edge with the card
  // stack (bottom right). With cards showing it centres in the space left of
  // the stack instead of sliding under it; returns that left edge in mount
  // px, or -1 when plain centring is clear.
  function bottomBand(slot, w) {
    if (slot !== 'bottom-center' || !shared.stack || !loopState.state.cards.length || !shared.stack.getBoundingClientRect) return -1;
    var z = zoomOf();
    var sr = shared.stack.getBoundingClientRect();
    if (!sr.width || !sr.height) return -1;
    var vw = (window.innerWidth || 1024) / z;
    var free = sr.left / z - 16;
    if ((vw + w) / 2 <= free) return -1;
    var left = Math.round((free - w) / 2);
    return left >= 16 ? left : -1;
  }

  function slotRect(slot, w, h) {
    var z = zoomOf();
    var ins = kit.layout.safeInsets({ gap: 16 });
    var vw = (window.innerWidth || 1024) / z;
    var vh = (window.innerHeight || 768) / z;
    var top = slot.indexOf('top') === 0 ? ins.top : vh - ins.bottom - h;
    var band = bottomBand(slot, w);
    var left = band >= 0 ? band : slot.indexOf('center') !== -1 ? Math.round((vw - w) / 2) : slot.indexOf('right') !== -1 ? vw - ins.right - w : ins.left;
    return { left: Math.max(8, left), top: Math.max(8, top), width: w, height: h };
  }

  function hostDoc() {
    try {
      var f = frameContext && frameContext.contentFrame && frameContext.contentFrame();
      if (f && f.contentDocument) { var r = f.getBoundingClientRect(); return { doc: f.contentDocument, x: r.left, y: r.top }; }
    } catch (e) { /* cross-origin */ }
    return { doc: document, x: 0, y: 0 };
  }

  var INTERACTIVE = 'a,button,input,select,textarea,summary,label,nav,header,[role="button"],[role="link"],[role="tab"],[role="navigation"],[contenteditable="true"]';

  // covers(rect): does this rect sit over a host control or nav? Probed with
  // elementFromPoint along the rect; agnt's own chrome does not count.
  function covers(rect) {
    var h = hostDoc();
    if (!h.doc.elementFromPoint) return false;
    var z = zoomOf();
    var ys = [(rect.top + rect.height / 2) * z];
    for (var i = 0; i <= 4; i++) {
      var x = (rect.left + 6 + (rect.width - 12) * i / 4) * z;
      for (var j = 0; j < ys.length; j++) {
        var hit = null;
        try { hit = h.doc.elementFromPoint(x - h.x, ys[j] - h.y); } catch (e) { hit = null; }
        if (!hit || hit.id === '__devtool-root' || (hit.closest && hit.closest('[id^="__devtool"]'))) continue;
        if (hit.closest && hit.closest(INTERACTIVE + ',h1,h2')) return true;
      }
    }
    return false;
  }

  function collides(rect) {
    var others = [shared.stack, widgets.byId('__devtool-indicator')];
    for (var i = 0; i < others.length; i++) {
      var o = others[i];
      if (!o || !o.getBoundingClientRect) continue;
      var r = o.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      var zz = zoomOf();
      var q = { left: rect.left * zz, top: rect.top * zz, right: (rect.left + rect.width) * zz, bottom: (rect.top + rect.height) * zz };
      if (q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top) return true;
    }
    return false;
  }

  function pickSlot(w, h) {
    var saved = savedSlot();
    if (saved) return saved; // the user's own choice wins
    var order = ['bottom-center', 'top-center', 'top-right'];
    if (loopState.state.modeOpen) order = ['top-right', 'top-center', 'bottom-right'];
    var cur = shared.hud && shared.hud.getAttribute('data-slot');
    if (cur && order.indexOf(cur) !== -1) order = [cur].concat(order.filter(function(s) { return s !== cur; }));
    for (var i = 0; i < order.length; i++) {
      var r = slotRect(order[i], w, h);
      if (!covers(r) && !collides(r)) return order[i];
    }
    return order[0];
  }

  // placeFixed anchors a node to the slot's viewport edges (top/bottom,
  // left/right, or centred with translate), clear of the safe insets.
  function placeFixed(node, slot) {
    var z = zoomOf();
    var ins = kit.layout.safeInsets({ gap: 16 });
    var st = node.style;
    st.top = st.bottom = st.left = st.right = 'auto';
    st.translate = '';
    if (slot.indexOf('top') === 0) st.top = Math.round(ins.top / z) + 'px';
    else st.bottom = Math.round(ins.bottom / z) + 'px';
    var band = bottomBand(slot, node.offsetWidth || 460);
    if (band >= 0) st.left = band + 'px';
    else if (slot.indexOf('center') !== -1) { st.left = '50%'; st.translate = '-50% 0'; }
    else if (slot.indexOf('right') !== -1) st.right = Math.round(ins.right / z) + 'px';
    else st.left = Math.round(ins.left / z) + 'px';
    node.setAttribute('data-slot', slot);
  }

  // Tells agnt's button that the bar appeared, moved or went, so it keeps off it.
  function announceHud() {
    try { document.dispatchEvent(new CustomEvent('devtool:chaos-hud')); } catch (e) { /* old engines */ }
  }

  function placeHud() {
    if (!shared.hud || shared.hud.hasAttribute('data-dragging')) return;
    var slot = pickSlot(shared.hud.offsetWidth || 460, shared.hud.offsetHeight || 40);
    var moved = shared.hud.getAttribute('data-slot') !== slot;
    placeFixed(shared.hud, slot);
    if (moved) announceHud();
    if (shared.pop) hud.placePop();
    if (shared.endPill) placeFixed(shared.endPill, slot);
  }

  function wireDrag(node) {
    var start = null;
    node.addEventListener('pointerdown', function(e) {
      if (e.button !== 0 || (e.target.closest && e.target.closest('button, #__devtool-chaos-pop'))) return;
      var r = node.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false, id: e.pointerId };
    });
    node.addEventListener('pointermove', function(e) {
      if (!start) return;
      var dx = e.clientX - start.x;
      var dy = e.clientY - start.y;
      if (!start.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!start.moved) {
        start.moved = true;
        node.setAttribute('data-dragging', '');
        try { node.setPointerCapture(start.id); } catch (err) { /* jsdom */ }
      }
      var z = zoomOf();
      node.style.right = node.style.bottom = 'auto';
      node.style.translate = '';
      node.style.left = Math.round((start.left + dx) / z) + 'px';
      node.style.top = Math.round((start.top + dy) / z) + 'px';
    });
    var end = function() {
      if (!start) return;
      var moved = start.moved;
      start = null;
      if (!moved) return;
      node.removeAttribute('data-dragging');
      snapHud();
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  // snapHud: a dropped HUD snaps to the nearest of six edge slots, and the
  // slot is remembered for this tab.
  function snapHud() {
    var z = zoomOf();
    var b = shared.hud.getBoundingClientRect();
    var r = { left: b.left / z, top: b.top / z, width: b.width / z, height: b.height / z };
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    var best = SLOTS[0];
    var bestD = Infinity;
    SLOTS.forEach(function(s) {
      var q = slotRect(s, r.width || 420, r.height || 40);
      var d = Math.pow(q.left + q.width / 2 - cx, 2) + Math.pow(q.top + q.height / 2 - cy, 2);
      if (d < bestD) { bestD = d; best = s; }
    });
    setSlot(best);
  }

  function setSlot(slot) {
    if (SLOTS.indexOf(slot) === -1) return false;
    try { sessionStorage.setItem(settings.SLOT_KEY, slot); } catch (e) { /* storage blocked: lasts until reload */ }
    if (shared.hud) {
      placeFixed(shared.hud, slot);
      if (shared.pop) hud.placePop();
    }
    return true;
  }

  return {
    currentSlot: currentSlot,
    placeFixed: placeFixed,
    announceHud: announceHud,
    placeHud: placeHud,
    wireDrag: wireDrag,
    setSlot: setSlot
  };
});
