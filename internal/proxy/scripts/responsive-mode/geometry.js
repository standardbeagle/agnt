// How the stage, the frame and the tray share the window, and where a width snaps.
window.__devtool_part('responsive-mode/geometry', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets'
], function(
  stage, settings, widgets
) {
  'use strict';

  function clampWidth(w) {
    w = Math.round(Number(w));
    if (isNaN(w)) { w = settings.DEFAULT_WIDTH; }
    if (w < settings.MIN_WIDTH) { w = settings.MIN_WIDTH; }
    if (w > settings.MAX_WIDTH) { w = settings.MAX_WIDTH; }
    return w;
  }

  // ---------------------------------------------------------------------------
  // Geometry (pure — unit tested)
  // ---------------------------------------------------------------------------

  // computeStageLayout maps the stage host's VISUAL rect (as returned by
  // getBoundingClientRect) and the CSS zoom factor to the frame box in CSS px:
  // centred horizontally, below the ruler, scaled down only when the requested
  // width is wider than the stage.
  function computeStageLayout(hostRect, zoom, width, opts) {
    opts = opts || {};
    var z = zoom > 0 ? zoom : 1;
    var padX = opts.padX !== undefined ? opts.padX : settings.STAGE_PAD_X;
    var rulerH = opts.rulerH !== undefined ? opts.rulerH : settings.RULER_H;
    var padB = opts.padBottom !== undefined ? opts.padBottom : settings.STAGE_PAD_BOTTOM;
    var hl = hostRect.left / z;
    var ht = hostRect.top / z;
    var hw = hostRect.width / z;
    var hh = hostRect.height / z;
    var availW = Math.max(160, hw - 2 * padX);
    var availH = Math.max(120, hh - rulerH - padB);
    var scale = width > availW ? availW / width : 1;
    var shownW = width * scale;
    var cx = hl + hw / 2;
    return {
      zoom: z,
      scale: scale,
      width: width,
      left: Math.round((cx - shownW / 2) * 100) / 100,
      top: Math.round((ht + rulerH) * 100) / 100,
      height: Math.round(availH / scale),
      shownW: shownW,
      shownH: availH,
      cx: cx,
      hostLeft: hl,
      hostTop: ht,
      hostW: hw,
      hostH: hh
    };
  }

  // dragWidthFor maps a pointer position to a width, linearly from where the
  // drag started: both edges move symmetrically about the centre, so one visual
  // px of pointer travel is 2 / (zoom * scale) CSS px of width. The handle stays
  // under the pointer at any zoom.
  function dragWidthFor(start, clientX) {
    var k = (start.zoom || 1) * (start.scale || 1);
    return start.width + (start.side || 1) * 2 * (clientX - start.x) / k;
  }

  // snapWidth pulls a raw drag width onto the nearest detent within radius:
  // the presets and the page's own @media breakpoints. Returns the width to
  // apply and the detent it landed on (or null).
  function snapWidth(raw, detents, radius) {
    var w = clampWidth(raw);
    var best = null;
    for (var i = 0; i < detents.length; i++) {
      var d = detents[i];
      var dist = Math.abs(d.width - raw);
      if (dist <= radius && (!best || dist < Math.abs(best.width - raw))) { best = d; }
    }
    return best ? { width: best.width, detent: best } : { width: w, detent: null };
  }

  // spillGeometry sizes the hatched overflow band beside the frame: to scale
  // when it fits the right gutter, compressed (and labelled so) when not.
  function spillGeometry(overflow, scale, room) {
    var full = Math.max(0, overflow) * scale;
    var avail = Math.max(0, room);
    var drawn = Math.min(full, avail);
    return { full: full, drawn: drawn, compressed: full > 0 && drawn < full - 0.5, ratio: full > 0 ? drawn / full : 1 };
  }

  // zoomFactor measures visual px per CSS px in the mount root's coordinate
  // space with a hidden 100px probe. 1 when nothing is zoomed.
  function zoomFactor() {
    var probe = stage.state.probe;
    if (!probe || !probe.parentNode) {
      probe = widgets.el('div', 'position: fixed; left: 0; top: 0; width: 100px; height: 1px; visibility: hidden; pointer-events: none');
      probe.setAttribute('aria-hidden', 'true');
      widgets.getMountRoot().appendChild(probe);
      stage.state.probe = probe;
    }
    var w = 0;
    try { w = probe.getBoundingClientRect().width; } catch (e) { w = 0; }
    return w > 0 ? w / 100 : 1;
  }

  function detents() {
    var out = settings.PRESETS.map(function(p) { return { width: p.width, label: p.name, kind: 'preset' }; });
    (stage.state.breakpoints || []).forEach(function(bp) {
      if (bp < settings.MIN_WIDTH || bp > settings.MAX_WIDTH) { return; }
      var dup = out.filter(function(d) { return d.width === bp; })[0];
      if (dup) { dup.label += ' · @' + bp; dup.kind = 'both'; } else { out.push({ width: bp, label: '@' + bp, kind: 'breakpoint' }); }
    });
    out.sort(function(a, b) { return a.width - b.width; });
    return out;
  }

  function detentAt(w) {
    var ds = detents();
    for (var i = 0; i < ds.length; i++) { if (ds[i].width === w) { return ds[i]; } }
    return null;
  }

  return {
    clampWidth: clampWidth,
    computeStageLayout: computeStageLayout,
    dragWidthFor: dragWidthFor,
    snapWidth: snapWidth,
    spillGeometry: spillGeometry,
    zoomFactor: zoomFactor,
    detents: detents,
    detentAt: detentAt
  };
});
