// The width ruler.
window.__devtool_part('responsive-mode/ruler', [
  'responsive-mode/stage', 'responsive-mode/widgets', 'responsive-mode/geometry',
  'responsive-mode/session'
], function(
  stage, widgets, geometry, session
) {
  'use strict';

  function T() { return window.__devtoolTokens; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function mix(color, pct) { return 'color-mix(in srgb, ' + color + ' ' + pct + '%, transparent)'; }

  // renderRuler: the frame's extent, the viewport-edge chip that moves with
  // the right edge, preset ticks (neutral) and the page's own breakpoints
  // (amber diamonds), labelled on both sides of centre without collisions,
  // and the health ribbon — red where a measured width breaks, green where
  // it fits. Clicking a tick snaps the width to it.
  function renderRuler() {
    var r = stage.state.ruler;
    var L = stage.state.layout;
    if (!r || !L) { return; }
    r.textContent = '';
    var cxLocal = L.cx - L.hostLeft;
    var left = L.left - L.hostLeft;
    var rightEdge = left + L.shownW;
    var k = L.scale;

    r.appendChild(widgets.el('div', 'position: absolute; left: 0; right: 0; bottom: 3px; height: 1px; background: ' + V('hairline')));
    r.appendChild(widgets.el('div', 'position: absolute; bottom: 3px; height: 2px; left: ' + left + 'px; width: ' + L.shownW + 'px;' +
      ' background: ' + mix(V('accent'), 70) + '; border-radius: 1px;'));

    // Health ribbon: one svg, two paths.
    var widths = Object.keys(stage.state.health);
    if (widths.length) {
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('width', String(L.hostW));
      svg.setAttribute('height', '3');
      svg.setAttribute('data-agnt-resp', 'health');
      svg.style.cssText = 'position: absolute; left: 0; bottom: 0; overflow: visible;';
      var d = { 1: '', 0: '' };
      var seg = Math.max(1.5, k);
      widths.forEach(function(w) {
        var off = Number(w) * k / 2;
        [cxLocal - off, cxLocal + off].forEach(function(x) {
          d[stage.state.health[w]] += 'M' + (x - seg / 2).toFixed(1) + ' 0h' + seg.toFixed(1) + 'v3h-' + seg.toFixed(1) + 'z';
        });
      });
      [[1, 'danger'], [0, 'success']].forEach(function(p) {
        if (!d[p[0]]) { return; }
        var path = document.createElementNS(ns, 'path');
        path.setAttribute('d', d[p[0]]);
        path.style.fill = V(p[1]);
        svg.appendChild(path);
      });
      r.appendChild(svg);
    }

    // Viewport-edge chip at the frame's right edge.
    var chip = widgets.el('div', 'position: absolute; top: 3px; left: ' + rightEdge + 'px; transform: translateX(-50%); z-index: 2;' +
      ' display: inline-flex; align-items: center; gap: 6px; height: 18px; padding: 0 7px; border-radius: 999px; white-space: nowrap;' +
      ' background: ' + V('accentBg') + '; box-shadow: inset 0 0 0 1px ' + V('accentBorder') + '; color: ' + V('accentFg') + ';' +
      ' font-size: 12px; line-height: 16px; font-weight: 700; font-variant-numeric: tabular-nums;');
    chip.setAttribute('data-agnt-resp', 'readout');
    chip.title = 'Viewport edge · ' + stage.state.width + ' CSS px wide';
    var txt = String(stage.state.width);
    if (L.scale < 1) { txt += ' · shown at ' + Math.round(L.scale * 100) + '%'; }
    if (!stage.state.measuring && stage.state.measuredWidth && Math.abs(stage.state.measuredWidth - stage.state.width) > 1) {
      txt += ' · page sees ' + stage.state.measuredWidth + 'px';
      chip.style.color = V('warningFg');
      chip.style.background = V('warningBg');
      chip.style.boxShadow = 'inset 0 0 0 1px ' + V('warningBorder');
      chip.title = 'The framed page reports a ' + stage.state.measuredWidth + 'px viewport, not ' + stage.state.width + 'px';
    }
    chip.textContent = txt;
    r.appendChild(chip);
    var chipHalf = 10 + txt.length * 3.6;

    var ds = geometry.detents();
    var last = { l: 1e9, r: -1e9 };
    // The "no breakpoints" chip owns the ruler's left end; labels keep clear.
    var noBp = !!(stage.state.analysis && !stage.state.breakpoints.length);
    var reservedLeft = noBp ? 300 : 0;
    ds.forEach(function(t) {
      var off = t.width * k / 2;
      var bp = t.kind !== 'preset';
      [cxLocal - off, cxLocal + off].forEach(function(x, i) {
        if (x < 4 || x > L.hostW - 4) { return; }
        var color = bp ? V('warningFg') : V('textMuted');
        var tick = widgets.el('div', 'position: absolute; bottom: 3px; width: 11px; height: 10px; margin-left: -5px; left: ' + x + 'px; cursor: pointer;');
        if (bp) {
          tick.appendChild(widgets.el('div', 'position: absolute; left: 3px; top: 2px; width: 5px; height: 5px; transform: rotate(45deg); background: ' + V('warning')));
        } else {
          tick.appendChild(widgets.el('div', 'margin: 0 auto; width: 1px; height: 100%; background: ' + color));
        }
        tick.title = (bp ? 'CSS breakpoint · ' : 'Snap to ') + t.width + 'px' + (t.label && !bp ? ' (' + t.label + ')' : '');
        tick.onclick = function() { session.applyWidth(t.width); };
        r.appendChild(tick);
        // Labels never under the edge chip, never within 34px of the last
        // label on the same side.
        var nearEdge = Math.abs(x - rightEdge) < chipHalf + 14 || Math.abs(x - left) < 16 || x < reservedLeft;
        var side = i === 0 ? 'l' : 'r';
        var clear = side === 'r' ? x - last.r >= 34 : last.l - x >= 34;
        if (nearEdge || !clear) { return; }
        var lab = widgets.el('div', 'position: absolute; top: 3px; transform: translateX(-50%); left: ' + x + 'px; color: ' + color + ';' +
          ' cursor: pointer; white-space: nowrap; font-weight: ' + (bp ? '600' : '500') + ';', (bp ? '@' : '') + t.width);
        lab.onclick = tick.onclick;
        lab.title = tick.title;
        r.appendChild(lab);
        last[side] = x;
      });
    });

    if (noBp) {
      var none = widgets.el('div', 'position: absolute; left: 12px; top: 3px; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 6px;' +
        ' background: ' + V('chipBg') + '; color: ' + V('textSecondary') + '; font-size: 12px;', 'No width breakpoints in this page\'s CSS');
      none.setAttribute('data-agnt-resp', 'no-breakpoints');
      r.appendChild(none);
    }
  }

  return {
    renderRuler: renderRuler
  };
});
