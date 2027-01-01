// Snapping to the grid, to the page's own sizes and to other elements.
window.__devtool_part('transform/snap', ['transform/handle-state'], function(handleState) {
  'use strict';

  // ── Snap engine (pure core) ────────────────────────────────────────────────

  // snapValue returns the nearest candidate to raw within threshold, else raw.
  // Pure — the unit of standalone testing.
  function snapValue(raw, candidates, threshold) {
    if (typeof threshold !== 'number') threshold = handleState.SNAP_THRESHOLD;
    var best = raw;
    var bestDist = threshold;
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (typeof c !== 'number' || !isFinite(c)) continue;
      var d = Math.abs(raw - c);
      if (d <= bestDist) {
        bestDist = d;
        best = c;
      }
    }
    return best;
  }

  // gridCandidates returns the nearest 4px and 8px multiples around raw. Pure.
  function gridCandidates(raw) {
    return [Math.round(raw / 4) * 4, Math.round(raw / 8) * 8];
  }

  // collectTokens scans :root / html rules for numeric --custom-property values
  // in px or rem and returns them as px numbers. Cross-origin sheets throw on
  // cssRules access — skipped, not fatal.
  function collectTokens() {
    var rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    var out = [];
    // out.names maps a token's px value to its name, so a size that snapped
    // to a token is sent as var(--name).
    out.names = {};
    var sheets = document.styleSheets;
    for (var s = 0; s < sheets.length; s++) {
      var rules;
      try {
        rules = sheets[s].cssRules;
      } catch (e) {
        continue; // cross-origin stylesheet — cannot read
      }
      if (!rules) continue;
      for (var r = 0; r < rules.length; r++) {
        var rule = rules[r];
        if (!rule.style || !rule.selectorText) continue;
        if (rule.selectorText !== ':root' && rule.selectorText !== 'html') continue;
        for (var p = 0; p < rule.style.length; p++) {
          var name = rule.style[p];
          if (name.indexOf('--') !== 0) continue;
          var val = rule.style.getPropertyValue(name).trim();
          var px = toPx(val, rootPx);
          if (px != null) {
            out.push(px);
            // Only a token named for a size is offered for a width/height.
            if (!out.names[px] && /size|width|height|media|w-|h-|container|screen|col|max|min/i.test(name)) out.names[px] = name;
          }
        }
      }
    }
    return out;
  }

  function toPx(val, rootPx) {
    var m = /^(-?[\d.]+)(px|rem)$/.exec(val);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    return m[2] === 'rem' ? n * rootPx : n;
  }

  function snapDim(raw, d) {
    return snapValue(raw, d.dimCandidates.concat(gridCandidates(raw)));
  }

  // collectGuides gathers sibling + parent box edges as snap targets, split
  // into vertical guides (x: left/right coords) and horizontal (y: top/bottom).
  function collectGuides(element) {
    var x = [];
    var y = [];
    var parent = element.parentElement;
    if (parent) {
      var pr = parent.getBoundingClientRect();
      x.push(pr.left, pr.right);
      y.push(pr.top, pr.bottom);
      var sibs = parent.children;
      for (var i = 0; i < sibs.length; i++) {
        if (sibs[i] === element || sibs[i].hasAttribute('data-devtool-move-source')) continue;
        var sr = sibs[i].getBoundingClientRect();
        x.push(sr.left, sr.right);
        y.push(sr.top, sr.bottom);
      }
    }
    return { x: x, y: y };
  }

  return {
    snapValue: snapValue,
    gridCandidates: gridCandidates,
    collectTokens: collectTokens,
    snapDim: snapDim,
    collectGuides: collectGuides
  };
});
