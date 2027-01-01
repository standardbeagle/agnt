// What sticks out of the frame, drawn beside it.
window.__devtool_part('responsive-mode/spill-view', [
  'responsive-mode/stage', 'responsive-mode/widgets', 'responsive-mode/geometry',
  'responsive-mode/content-frame', 'responsive-mode/findings', 'responsive-mode/bars',
  'responsive-mode/overlays'
], function(
  stage, widgets, geometry, contentFrame, findings, bars, overlays
) {
  'use strict';

  function T() { return window.__devtoolTokens; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function mix(color, pct) { return 'color-mix(in srgb, ' + color + ' ' + pct + '%, transparent)'; }
  function motion() {
    var t = T();
    return t && t.motion ? t.motion() : { reduce: true, t: function() { return 'none'; }, dur: { fast: 0, base: 0, slow: 0, deliberate: 0 } };
  }
  function fontMono() { var t = T(); return t ? t.font.mono : 'monospace'; }

  // ---------------------------------------------------------------------------
  // The spill: the page's real extent, drawn as a hatched band growing out of
  // the device's right edge. Live while dragging; split into the causes'
  // slices once they settle; retracting (not snapping) when the page changes
  // at a fixed width — the recheck that proves a fix.
  // ---------------------------------------------------------------------------

  function renderSpill() {
    var layer = stage.state.spillLayer;
    var L = stage.state.layout;
    if (!layer || !L) { return; }
    var lv = stage.state.live && stage.state.live.width === stage.state.width ? stage.state.live : null;
    var s = stage.state.lastSent;
    var comparing = stage.state.comparing && s && s.width === stage.state.width;
    var overflow = comparing ? s.overflow : (lv ? lv.overflow : 0);
    var previewOver = !comparing && lv && lv.previewOverflow !== undefined ? lv.previewOverflow : null;
    var frameRight = L.left + L.shownW - L.hostLeft;
    var room = L.hostW - frameRight - 20;
    var g = geometry.spillGeometry(overflow, L.scale, room);

    var band = layer.querySelector('[data-agnt-resp="spill"]');
    if (!band) {
      band = widgets.el('div', 'position: absolute; box-sizing: border-box; overflow: hidden; border-radius: 0 10px 10px 0;');
      band.setAttribute('data-agnt-resp', 'spill');
      band.setAttribute('aria-hidden', 'true');
      layer.appendChild(band);
    }
    // Width changes from a drag or preset never animate; a change of the
    // page at the same width (a reload, a fix landing) retracts over the
    // deliberate duration. Re-renders inside that window keep the same
    // transition, so they do not cut the motion short.
    var animate = Date.now() < stage.state.spillAnimUntil && !stage.state.dragging;
    band.style.transition = animate ? motion().t('width', 'deliberate', 'emphasized') : 'none';
    band.style.left = frameRight + 'px';
    band.style.top = (L.top - L.hostTop) + 'px';
    band.style.height = L.shownH + 'px';
    band.style.width = g.drawn + 'px';
    band.style.background = 'repeating-linear-gradient(135deg, ' + mix(V('danger'), 18) + ' 0 6px, transparent 6px 12px), ' + mix(V('danger'), 6);
    band.style.borderRight = g.drawn > 0 ? '1px ' + (g.compressed ? 'dotted' : 'dashed') + ' ' + mix(V('danger'), 70) : '0';
    band.style.borderTop = band.style.borderBottom = g.drawn > 0 ? '1px solid ' + mix(V('danger'), 22) : '0';
    band.setAttribute('data-overflow', String(overflow));
    band.textContent = '';
    stage.state.spillW = g.drawn;

    var labels = layer.querySelector('[data-agnt-resp="spill-labels"]');
    if (!labels) {
      labels = widgets.el('div', 'position: absolute; pointer-events: none;');
      labels.setAttribute('data-agnt-resp', 'spill-labels');
      layer.appendChild(labels);
    }
    labels.textContent = '';
    if (overflow <= 0 || g.drawn < 1) { return; }
    var top = L.top - L.hostTop;
    labels.style.left = frameRight + 'px';
    labels.style.top = top + 'px';
    labels.style.width = Math.max(g.drawn, 1) + 'px';
    labels.style.height = L.shownH + 'px';

    // Inside the band: the tried part (green ghost) and the cause slices.
    var a = findings.settled() && !comparing ? stage.state.analysis : null;
    if (previewOver !== null && previewOver < overflow) {
      var keep = previewOver * L.scale * g.ratio;
      band.appendChild(widgets.el('div', 'position: absolute; top: 0; bottom: 0; left: ' + keep + 'px; right: 0;' +
        ' background: ' + V('surface') + '; opacity: .78; border-left: 1.5px dashed ' + V('success') + ';'));
    }
    if (a && a.reconciled && !stage.state.dragging && a.overflow === overflow) {
      var x = 0;
      a.causes.forEach(function(c) {
        if (!c.savesPx) { return; }
        var w = c.savesPx * L.scale * g.ratio;
        var slice = widgets.el('div', 'position: absolute; top: 0; bottom: 0; left: ' + x + 'px; width: ' + w + 'px; box-sizing: border-box;' +
          ' border-right: 1px solid ' + mix(V('danger'), 45) + ';' + (stage.state.focusCause && stage.state.focusCause !== c.n ? ' opacity: .45;' : ''));
        slice.setAttribute('data-cause-slice', String(c.n));
        band.appendChild(slice);
        if (w >= 22) {
          var nb = bars.numBadge(c.n, 'danger', 18);
          nb.style.cssText += '; position: absolute; top: 26px; left: ' + (x + w / 2 - 9) + 'px;';
          labels.appendChild(nb);
        }
        x += w;
      });
      if (a.residualPx > 0) {
        var rw = a.residualPx * L.scale * g.ratio;
        var res = widgets.el('div', 'position: absolute; top: 0; bottom: 0; left: ' + x + 'px; width: ' + rw + 'px;' +
          ' background: repeating-linear-gradient(135deg, ' + mix(V('textMuted'), 22) + ' 0 6px, transparent 6px 12px);');
        res.setAttribute('data-cause-slice', 'unexplained');
        res.title = '+' + a.residualPx + 'px no detected rule explains';
        band.appendChild(res);
      }
      drawSpillGhosts(band, L, g);
    }

    // Bracket along the top: |<—— +582px ——>|
    var tone = comparing ? 'textMuted' : 'dangerFg';
    var bracket = widgets.el('div', 'position: absolute; left: 0; right: 0; top: 8px; height: 9px; border-left: 1px solid ' + V(tone) + ';' +
      ' border-right: 1px solid ' + V(tone) + '; box-sizing: border-box;');
    bracket.appendChild(widgets.el('div', 'position: absolute; left: 0; right: 0; top: 4px; height: 1px; background: ' + V(tone)));
    labels.appendChild(bracket);
    var amount = widgets.el('div', 'position: absolute; top: 2px; left: 50%; transform: translateX(-50%); padding: 0 6px; border-radius: 6px;' +
      ' background: ' + V('surface') + '; box-shadow: 0 0 0 1px ' + V('dangerBorder') + '; white-space: nowrap; ' + type('control') +
      ' font-weight: 700; font-variant-numeric: tabular-nums; color: ' + V(tone) + ';',
      (comparing ? 'was +' : '+') + overflow + 'px' + (g.compressed ? ' · drawn at ' + Math.round(g.ratio * L.scale * 100) + '%' : ''));
    amount.setAttribute('data-agnt-resp', 'spill-amount');
    if (g.drawn < 70) { amount.style.left = '0'; amount.style.transform = 'none'; }
    labels.appendChild(amount);
    var pageW = comparing ? s.pageWidth : (lv ? lv.pageWidth : 0);
    var edge = widgets.el('div', 'position: absolute; bottom: 6px; right: 6px; white-space: nowrap; font-family: ' + fontMono() + ';' +
      ' font-size: 12px; line-height: 16px; font-variant-numeric: tabular-nums; color: ' + V('dangerFg') + ';', 'page edge · ' + pageW + 'px');
    if (g.drawn < 130) { edge.style.right = 'auto'; edge.style.left = (g.drawn + 6) + 'px'; }
    labels.appendChild(edge);
  }

  // drawSpillGhosts draws each cause element's true box beyond the viewport
  // edge, inside the spill, at the spill's scale.
  function drawSpillGhosts(band, L, g) {
    var a = stage.state.analysis;
    var doc = contentFrame.frameDoc();
    if (!a || !doc) { return; }
    var vw = a.viewportWidth;
    a.causes.forEach(function(c) {
      var r = overlays.causeRect(doc, c);
      if (!r || r.right <= vw + 1) { return; }
      var x0 = (Math.max(r.left, vw) - vw) * L.scale * g.ratio;
      var x1 = (r.right - vw) * L.scale * g.ratio;
      var y0 = Math.max(0, r.top) * L.scale;
      var y1 = Math.min(L.height, r.bottom) * L.scale;
      if (y1 - y0 < 2) { return; }
      var tried = !!stage.state.tried[contentFrame.causeKey(c)];
      var ghost = widgets.el('div', 'position: absolute; box-sizing: border-box; left: ' + x0 + 'px; top: ' + y0 + 'px; width: ' + Math.max(1, x1 - x0) + 'px;' +
        ' height: ' + (y1 - y0) + 'px; border: 1.5px dashed ' + V(tried ? 'success' : 'dangerFg') + '; border-left: 0; border-radius: 0 4px 4px 0;' +
        (stage.state.focusCause && stage.state.focusCause !== c.n ? ' opacity: .35;' : ''));
      ghost.setAttribute('data-cause-ghost', String(c.n));
      band.appendChild(ghost);
    });
  }

  return {
    renderSpill: renderSpill
  };
});
