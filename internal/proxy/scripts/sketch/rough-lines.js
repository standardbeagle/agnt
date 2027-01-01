// Hand-drawn lines and shapes.
window.__devtool_part('sketch/rough-lines', ['sketch/drawing-state'], function(drawingState) {
  'use strict';

  // ==========================================================================
  // ROUGHNESS (seeded, so the halo pass and the ink pass trace the same line
  // and a re-render never makes the drawing shimmer)
  // ==========================================================================

  var rngState = 1;
  function seed(str) {
    var h = 2166136261;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    rngState = (h >>> 0) || 1;
  }
  function rng() {
    rngState ^= rngState << 13; rngState >>>= 0;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5; rngState >>>= 0;
    return (rngState % 100000) / 100000;
  }

  var roughness = {
    jitter: function(value, amount) {
      if (drawingState.sketchState.roughness === 0) return value;
      return value + (rng() - 0.5) * amount * drawingState.sketchState.roughness;
    },

    line: function(ctx, x1, y1, x2, y2) {
      if (drawingState.sketchState.roughness === 0) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        return;
      }
      ctx.beginPath();
      var segments = Math.max(2, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 20));
      ctx.moveTo(roughness.jitter(x1, 2), roughness.jitter(y1, 2));
      for (var i = 1; i <= segments; i++) {
        var t = i / segments;
        ctx.lineTo(roughness.jitter(x1 + (x2 - x1) * t, 2), roughness.jitter(y1 + (y2 - y1) * t, 2));
      }
      ctx.stroke();
    },

    rect: function(ctx, x, y, w, h, fill, radius) {
      if (drawingState.sketchState.roughness === 0) {
        roundRectPath(ctx, x, y, w, h, radius || 0);
        if (fill && fill !== 'transparent') { ctx.fillStyle = fill; ctx.fill(); }
        ctx.stroke();
        return;
      }
      if (fill && fill !== 'transparent') {
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
      }
      roughness.line(ctx, x, y, x + w, y);
      roughness.line(ctx, x + w, y, x + w, y + h);
      roughness.line(ctx, x + w, y + h, x, y + h);
      roughness.line(ctx, x, y + h, x, y);
    },

    ellipse: function(ctx, cx, cy, rx, ry, fill) {
      if (fill && fill !== 'transparent') {
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (drawingState.sketchState.roughness === 0) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        return;
      }
      ctx.beginPath();
      var segments = 36;
      for (var i = 0; i <= segments; i++) {
        var angle = (i / segments) * Math.PI * 2;
        var x = cx + rx * Math.cos(angle);
        var y = cy + ry * Math.sin(angle);
        if (i === 0) ctx.moveTo(roughness.jitter(x, 2), roughness.jitter(y, 2));
        else ctx.lineTo(roughness.jitter(x, 2), roughness.jitter(y, 2));
      }
      ctx.stroke();
    }
  };

  function roundRectPath(ctx, x, y, w, h, r) {
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    if (r) ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    if (r) ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    if (r) ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    if (r) ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  return {
    seed: seed,
    roughness: roughness,
    roundRectPath: roundRectPath
  };
});
