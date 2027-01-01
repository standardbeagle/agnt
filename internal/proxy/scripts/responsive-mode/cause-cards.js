// The cards that explain each cause, and their lines to the page.
window.__devtool_part('responsive-mode/cause-cards', [
  'responsive-mode/stage', 'responsive-mode/settings', 'responsive-mode/widgets',
  'responsive-mode/content-frame', 'responsive-mode/findings', 'responsive-mode/bars',
  'responsive-mode/overlays'
], function(
  stage, settings, widgets, contentFrame, findings, bars, overlays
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

  // renderCallouts routes cause cards to the LEFT gutter (the right gutter
  // belongs to the spill — the page's real extent), stacked without overlap
  // at the height of their outline, joined by orthogonal 1px leaders that
  // stay in the gutter and end at the frame edge with a tick. Badges sit on
  // the outline's top-left corner. With no room for 240px cards, the causes
  // dock in a tray along the bottom of the stage instead.
  function renderCallouts() {
    var g = stage.state.gutterLayer;
    if (!g) { return; }
    g.textContent = '';
    var tray = stage.state.tray;
    if (tray) { tray.textContent = ''; tray.style.display = 'none'; }
    var a = stage.state.analysis;
    var L = stage.state.layout;
    if (stage.state.overlayMode === 'off' || !findings.settled() || stage.state.comparing || !a || a.overflow <= 0 || !a.causes.length || !L) { return; }
    var doc = contentFrame.frameDoc();
    if (!doc) { return; }
    var frameX = L.left - L.hostLeft;
    var frameTop = L.top - L.hostTop;

    var rects = {};
    a.causes.forEach(function(c) { rects[c.n] = overlays.causeRect(doc, c); });

    // Corner badges, nudged down when two would collide.
    var placed = [];
    a.causes.forEach(function(c) {
      var r = rects[c.n];
      if (!r || r.bottom < 0 || r.top > L.height) { return; }
      var bx = frameX + Math.max(0, Math.min(L.width, r.left)) * L.scale;
      var by = frameTop + Math.max(0, r.top) * L.scale;
      for (var i = 0; i < placed.length; i++) {
        if (Math.abs(placed[i].x - bx) < 20 && Math.abs(placed[i].y - by) < 20) { by = placed[i].y + 22; }
      }
      placed.push({ x: bx, y: by });
      var b = bars.numBadge(c.n, stage.state.tried[contentFrame.causeKey(c)] ? 'success' : overlays.causeTone(c), 20);
      b.style.cssText += '; position: absolute; left: ' + (bx - 10) + 'px; top: ' + (by - 10) + 'px;' + (stage.state.focusCause && stage.state.focusCause !== c.n ? ' opacity: .35;' : '');
      b.setAttribute('data-cause-badge', String(c.n));
      g.appendChild(b);
    });

    if (L.tray) {
      tray.style.display = 'flex';
      a.causes.slice(0, 3).forEach(function(c) { tray.appendChild(overlays.causeCard(c, { row: true })); });
      if (a.causes.length > 3) {
        tray.appendChild(widgets.el('div', type('caption') + ' color: ' + V('textMuted') + '; padding-left: 4px;', '+' + (a.causes.length - 3) + ' more in the report sent to your AI'));
      }
      return;
    }

    var room = frameX;
    var cardW = Math.min(300, room - 48);
    var items = [];
    a.causes.forEach(function(c) {
      var r = rects[c.n];
      var ty;
      var tx = frameX;
      var off = '';
      if (r) {
        var top = Math.max(0, r.top);
        if (r.top > L.height - 10) { off = 'below'; top = L.height - 10; }
        if (r.bottom < 10) { off = 'above'; top = 4; }
        ty = frameTop + (top + Math.min(14, Math.max(4, r.height / 2))) * L.scale;
        tx = frameX + Math.max(0, Math.min(L.width, r.left)) * L.scale;
      } else {
        off = 'missing';
        ty = frameTop + 20;
      }
      items.push({ c: c, r: r, ty: ty, tx: tx, off: off });
    });
    items.sort(function(x, y) { return x.ty - y.ty; });

    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(L.hostW));
    svg.setAttribute('height', String(L.hostH));
    svg.style.cssText = 'position: absolute; left: 0; top: 0; overflow: visible;';
    g.insertBefore(svg, g.firstChild);

    var cardLeft = frameX - 28 - cardW;
    var nextTop = frameTop;
    var m = motion();
    var makeCard = function(it, compact) {
      var card = overlays.causeCard(it.c, compact ? { compact: true } : { row: false });
      card.style.position = 'absolute';
      card.style.width = cardW + 'px';
      card.style.left = cardLeft + 'px';
      if (!compact && (it.off === 'below' || it.off === 'above')) {
        card.appendChild(widgets.el('div', type('caption') + ' color: ' + V('textMuted') + '; margin: 4px 0 0 26px;', it.off === 'below' ? 'Below the fold · click to reveal' : 'Above · click to reveal'));
      }
      g.appendChild(card);
      return { it: it, card: card, h: card.offsetHeight || (compact ? settings.COMPACT_ROW_H : 112), compact: compact };
    };
    var built = items.map(function(it) { return makeCard(it, false); });
    // Never stack cards over each other: while the full stack is taller than
    // the stage, the lowest-ranked full card becomes a one-line row.
    var stackH = function() { return built.reduce(function(n, b) { return n + b.h + 10; }, -10); };
    var avail = L.hostH - 8 - frameTop;
    while (stackH() > avail) {
      var worst = -1;
      built.forEach(function(b, i) { if (!b.compact && (worst < 0 || b.it.c.n > built[worst].it.c.n)) { worst = i; } });
      if (worst < 0 || built.filter(function(b) { return !b.compact; }).length <= 1) { break; }
      g.removeChild(built[worst].card);
      built[worst] = makeCard(built[worst].it, true);
    }
    built.forEach(function(b) {
      b.top = Math.max(nextTop, b.it.ty - (b.compact ? b.h / 2 : 20));
      nextTop = b.top + b.h + 10;
    });
    // Keep the stack on the stage: shift it up if it runs off the bottom.
    var overflowBy = built.length ? built[built.length - 1].top + built[built.length - 1].h - (L.hostH - 8) : 0;
    built.forEach(function(b, i) {
      var top = overflowBy > 0 ? Math.max(frameTop, b.top - overflowBy) : b.top;
      b.card.style.top = top + 'px';
      if (stage.state.enter && !m.reduce && b.card.animate) {
        try { b.card.animate([{ opacity: 0, transform: 'translateX(8px)' }, { opacity: 1, transform: 'none' }], { duration: 160, delay: i * 40, easing: T() ? T().ease.emphasized : 'ease-out', fill: 'backwards' }); } catch (e) { /* static */ }
      }
      var it = b.it;
      var color = mix(V(it.c.kind === 'overflow' ? 'textMuted' : 'dangerFg'), 70);
      var dim = stage.state.focusCause && stage.state.focusCause !== it.c.n;
      var y1 = top + (b.compact ? b.h / 2 : 19);
      var x1 = cardLeft + cardW;
      var xe = frameX - 12;
      var d = 'M' + x1 + ' ' + y1 + ' H' + xe + ' V' + it.ty + ' H' + frameX + ' M' + frameX + ' ' + (it.ty - 3) + ' V' + (it.ty + 3);
      addPath(svg, d, color, 1, dim).setAttribute('data-cause-leader', String(it.c.n));
      // Inside the frame: a faint extension to the outline, never across
      // another cause's box.
      if (it.r && it.tx > frameX + 2 && !crossesOther(it, items, frameX)) {
        addPath(svg, 'M' + frameX + ' ' + it.ty + ' H' + it.tx, mix(V('dangerFg'), 45), 1, dim).setAttribute('data-cause-leader', String(it.c.n));
      }
    });
  }

  function addPath(svg, d, color, w, dim) {
    var p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.style.stroke = color;
    p.style.strokeWidth = String(w);
    if (dim) { p.style.opacity = '.3'; }
    svg.appendChild(p);
    return p;
  }

  function crossesOther(it, items, frameX) {
    var L = stage.state.layout;
    for (var i = 0; i < items.length; i++) {
      var o = items[i];
      if (o === it || !o.r) { continue; }
      var left = frameX + Math.max(0, o.r.left) * L.scale;
      var right = frameX + Math.min(L.width, o.r.right) * L.scale;
      var top = (L.top - L.hostTop) + o.r.top * L.scale;
      var bottom = (L.top - L.hostTop) + o.r.bottom * L.scale;
      if (it.ty > top && it.ty < bottom && left < it.tx - 2 && right > frameX + 2) { return true; }
    }
    return false;
  }

  return {
    renderCallouts: renderCallouts
  };
});
