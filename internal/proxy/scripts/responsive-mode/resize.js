// Dragging the frame's edge, and the width bubble.
window.__devtool_part('responsive-mode/resize', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/geometry', 'responsive-mode/session'
], function(
  stage, settings, widgets, geometry, session
) {
  'use strict';

  function T() { return window.__devtoolTokens; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function zAnnot() { var t = T(); return (t && t.z && t.z.highlight) || 2147483640; }
  function motion() {
    var t = T();
    return t && t.motion ? t.motion() : { reduce: true, t: function() { return 'none'; }, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 } };
  }

  function makeHandle(title, side) {
    var h = widgets.el('div', 'position: fixed; width: 24px; cursor: ew-resize; z-index: ' + (zAnnot() + 1) + ';' +
      ' display: flex; align-items: center; justify-content: center; outline: none; touch-action: none;');
    h.title = title;
    h.tabIndex = 0;
    h.setAttribute('role', 'slider');
    h.setAttribute('aria-label', title);
    h.setAttribute('aria-valuemin', String(settings.MIN_WIDTH));
    h.setAttribute('aria-valuemax', String(settings.MAX_WIDTH));
    h.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight');
    h.setAttribute('data-agnt-resp', side > 0 ? 'handle' : 'handle-left');
    var grip = widgets.el('div', 'box-sizing: border-box; width: 4px; height: 40px; border-radius: 999px; background: ' + V('textMuted') + ';' +
      ' box-shadow: 0 0 0 1px ' + V('shieldOuter') + ';' +
      ' transition: ' + motion().t('width, height, background-color', 'fast'));
    h.appendChild(grip);
    h._grip = grip;
    function hot(on) {
      grip.style.width = on ? '6px' : '4px';
      grip.style.height = on ? '64px' : '40px';
      grip.style.background = on ? V('accent') : V('textMuted');
      grip.style.boxShadow = on ? '0 0 0 1px ' + V('shieldOuter') + ', 0 0 0 4px ' + V('accentBg') : '0 0 0 1px ' + V('shieldOuter');
    }
    h._hot = hot;
    h.addEventListener('mouseenter', function() { stage.state.hoverHandle = h; hot(true); renderBubble(); });
    h.addEventListener('mouseleave', function() { if (stage.state.hoverHandle === h) { stage.state.hoverHandle = null; } if (!stage.state.dragging) { hot(false); } renderBubble(); });
    h.addEventListener('focus', function() { stage.state.hoverHandle = h; hot(true); renderBubble(); });
    h.addEventListener('blur', function() { if (stage.state.hoverHandle === h) { stage.state.hoverHandle = null; } hot(false); renderBubble(); });
    h.addEventListener('keydown', function(e) {
      var step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { session.applyWidth(stage.state.width + step * side); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { session.applyWidth(stage.state.width - step * side); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'Home') { session.applyWidth(settings.MIN_WIDTH); e.preventDefault(); }
      if (e.key === 'End') { session.applyWidth(settings.MAX_WIDTH); e.preventDefault(); }
    });
    h.addEventListener('dblclick', function(e) { stepDetent(e.shiftKey ? 1 : -1); });
    attachResizeDrag(h, side);
    return h;
  }

  // stepDetent moves to the next preset/breakpoint below (-1) or above (+1).
  function stepDetent(dir) {
    var ds = geometry.detents();
    var w = stage.state.width;
    var next = null;
    for (var i = 0; i < ds.length; i++) {
      if (dir < 0 && ds[i].width < w) { next = ds[i]; }
      if (dir > 0 && ds[i].width > w && !next) { next = ds[i]; }
    }
    if (next) { session.applyWidth(next.width); }
    return stage.state.width;
  }

  // attachResizeDrag wires the centre-anchored edge-resize gesture onto a
  // handle with pointer capture (mouse, touch and pen). The start point, zoom
  // and scale are captured once, so the width is a linear function of pointer
  // travel (dragWidthFor). Detents pull within DETENT_PX; Alt disables them;
  // Escape restores the width the drag started from.
  function attachResizeDrag(handle, side) {
    function start(e) {
      if (stage.state.dragging) { return; }
      if (e.button !== undefined && e.button !== 0) { return; }
      e.preventDefault();
      var L = stage.state.layout || { zoom: 1, scale: 1 };
      stage.state.dragging = true;
      stage.state.drag = { x: e.clientX, width: stage.state.width, startWidth: stage.state.width, zoom: L.zoom, scale: L.scale, side: side, handle: handle, detent: null };
      if (e.pointerId !== undefined && handle.setPointerCapture) {
        try { handle.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
      }
      handle._hot(true);
      try { window.__devtool_core.beginDragShield(); } catch (err) { /* optional */ }
      document.addEventListener('pointermove', onDragMove, true);
      document.addEventListener('mousemove', onDragMove, true);
      document.addEventListener('pointerup', onDragEnd, true);
      document.addEventListener('mouseup', onDragEnd, true);
      document.addEventListener('pointercancel', onDragEnd, true);
      renderBubble();
    }
    handle.addEventListener('pointerdown', start);
    handle.addEventListener('mousedown', start);
  }

  function onDragMove(e) {
    if (!stage.state.dragging || !stage.state.drag) { return; }
    stage.state.dragAlt = !!e.altKey;
    if (stage.state.dragPendingX === e.clientX) { return; }
    stage.state.dragPendingX = e.clientX;
    if (stage.state.dragRaf) { return; }
    stage.state.dragRaf = requestAnimationFrame(function() {
      stage.state.dragRaf = 0;
      if (!stage.state.dragging || !stage.state.drag) { return; }
      var raw = geometry.dragWidthFor(stage.state.drag, stage.state.dragPendingX);
      var snap = stage.state.dragAlt ? { width: geometry.clampWidth(raw), detent: null } : geometry.snapWidth(raw, geometry.detents(), settings.DETENT_PX);
      stage.state.drag.detent = snap.detent;
      session.applyWidth(snap.width);
    });
  }

  function onDragEnd() {
    var d = stage.state.drag;
    stage.state.dragging = false;
    stage.state.drag = null;
    stage.state.dragPendingX = null;
    if (stage.state.dragRaf) { cancelAnimationFrame(stage.state.dragRaf); stage.state.dragRaf = 0; }
    document.removeEventListener('pointermove', onDragMove, true);
    document.removeEventListener('mousemove', onDragMove, true);
    document.removeEventListener('pointerup', onDragEnd, true);
    document.removeEventListener('mouseup', onDragEnd, true);
    document.removeEventListener('pointercancel', onDragEnd, true);
    if (d && d.handle && stage.state.hoverHandle !== d.handle) { d.handle._hot(false); }
    try { window.__devtool_core.endDragShield(); } catch (e) { /* optional */ }
    renderBubble();
  }

  function cancelDrag() {
    if (!stage.state.dragging || !stage.state.drag) { return false; }
    var w = stage.state.drag.startWidth;
    onDragEnd();
    session.applyWidth(w);
    return true;
  }

  // renderBubble shows the width glued to the active handle while it is
  // hovered, focused or dragged: the number, plus the detent it sits on, the
  // range limit, or the display scale.
  function renderBubble() {
    var b = stage.state.bubbleEl;
    var L = stage.state.layout;
    var h = (stage.state.drag && stage.state.drag.handle) || stage.state.hoverHandle;
    if (!b || !L || !h || !stage.state.open) { if (b) { b.style.display = 'none'; } return; }
    var right = h === stage.state.handleEl;
    var x = right ? L.left + L.shownW + 13 : L.left - 13;
    b.style.left = x + 'px';
    b.style.top = (L.top + L.shownH / 2 - 44) + 'px';
    b.style.display = 'block';
    b.textContent = '';
    b.appendChild(widgets.el('div', 'font-size: 14px; line-height: 18px; font-weight: 700; font-variant-numeric: tabular-nums; color: ' + V('textStrong'), String(stage.state.width)));
    var sub = '';
    var d = geometry.detentAt(stage.state.width);
    if (stage.state.width === settings.MIN_WIDTH) { sub = 'Minimum'; }
    else if (stage.state.width === settings.MAX_WIDTH) { sub = 'Maximum'; }
    else if (d) { sub = d.label; }
    if (L.scale < 1) { sub = (sub ? sub + ' · ' : '') + 'shown at ' + Math.round(L.scale * 100) + '%'; }
    if (sub) { b.appendChild(widgets.el('div', type('caption') + ' color: ' + V('textSecondary') + '; white-space: nowrap;', sub)); }
  }

  return {
    makeHandle: makeHandle,
    stepDetent: stepDetent,
    onDragEnd: onDragEnd,
    cancelDrag: cancelDrag,
    renderBubble: renderBubble
  };
});
