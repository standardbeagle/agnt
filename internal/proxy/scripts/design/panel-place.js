// Where the panel sits: docked off the element, or where it was dragged.
window.__devtool_part('design/panel-place', [
  'design/design-state', 'design/element-context', 'design/alternatives-view', 'design/swap'
], function(
  designState, elementContext, alternativesView, swap
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function kit() { return window.__devtoolKit || null; }
  function mountRoot() { return pageDom.agntRoot(); }

  // ── Docking ────────────────────────────────────────────────────────────────
  // positionSide docks the panel against free space, not just beside the
  // target rectangle. Hard obstacles (never covered): the selection, its
  // sibling components and the agnt bug. Soft obstacles (avoided, scored by
  // covered area): the rest of what is on screen around it: the siblings of
  // up to three ancestors (the next section, headings, the table below).
  // Candidates: the four sides of the selection, the four sides of its row
  // or grid, and the viewport's bottom-right / bottom-centre / top-right
  // corners. A zero-overlap candidate wins (nearest first); if every one
  // covers something, the panel collapses to its header, option row and
  // composer and takes the least-covering spot. A panel the user dragged by
  // its grip stays where it was pinned (double-click the grip to unpin).
  function dockWidthFor() {
    var vw = window.innerWidth || 1024;
    var want = 520;
    if (designState.state.previewMode === 'side') {
      var t = elementContext.resolveTarget();
      var w = (t && t.getBoundingClientRect().width) || (designState.state.origGeom && designState.state.origGeom.width) || 0;
      want = Math.max(520, Math.round(w) + 26);
    }
    return Math.max(300, Math.min(want, vw - 24));
  }

  function isDevtool(el) {
    return !!(el && el.id && typeof el.id === 'string' && el.id.indexOf('__devtool') === 0);
  }

  function visibleRect(r, vw, vh) {
    return r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
  }

  function obstaclesFor(t) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var hard = [t.getBoundingClientRect()];
    var soft = [];
    var parent = t.parentElement;
    if (parent) {
      var kids = parent.children;
      for (var i = 0; i < kids.length && i < 60; i++) {
        var k = kids[i];
        if (k === t || k === designState.state.selectedElement || isDevtool(k)) continue;
        if (designState.state.swap && (k === designState.state.swap.clone || k === designState.state.swap.target)) continue;
        var kr = k.getBoundingClientRect();
        if (visibleRect(kr, vw, vh)) hard.push(kr);
      }
    }
    var a = parent, depth = 0;
    while (a && a.parentElement && a !== pageDom.body() && depth < 3) {
      var sibs = a.parentElement.children;
      for (var j = 0; j < sibs.length && j < 40; j++) {
        var s = sibs[j];
        if (s === a || isDevtool(s) || s.tagName === 'SCRIPT' || s.tagName === 'STYLE') continue;
        var sr = s.getBoundingClientRect();
        if (visibleRect(sr, vw, vh)) soft.push(sr);
      }
      a = a.parentElement;
      depth++;
    }
    var bug = document.getElementById('__devtool-indicator') ||
      (mountRoot() && mountRoot().querySelector && mountRoot().querySelector('#__devtool-indicator'));
    if (bug && bug.getBoundingClientRect) {
      var br = bug.getBoundingClientRect();
      if (visibleRect(br, vw, vh)) hard.push(br);
    }
    return { hard: hard, soft: soft };
  }

  function overlapArea(a, b) {
    var x = Math.max(0, Math.min(a.left + a.width, b.left + (b.width != null ? b.width : b.right - b.left)) - Math.max(a.left, b.left));
    var y = Math.max(0, Math.min(a.top + a.height, b.top + (b.height != null ? b.height : b.bottom - b.top)) - Math.max(a.top, b.top));
    return x * y;
  }

  function insets() {
    var K = kit();
    try { return K.layout.safeInsets({ gap: 12 }); } catch (e) { return { top: 12, right: 12, bottom: 12, left: 12 }; }
  }

  // pickDock(r, row, w, h, obs, ins) -> { left, top, soft } — pure geometry.
  function pickDock(r, row, w, h, obs, ins) {
    var vw = window.innerWidth, vh = window.innerHeight, gap = 12;
    var minX = ins.left, maxX = vw - ins.right - w, minY = ins.top, maxY = vh - ins.bottom - h;
    var cx = function (x) { return Math.max(minX, Math.min(x, maxX)); };
    var cy = function (y) { return Math.max(minY, Math.min(y, maxY)); };
    var cands = [
      { left: cx(r.left), top: r.bottom + gap },             // below the selection
      { left: r.right + gap, top: cy(r.top) },               // right of it
      { left: r.left - gap - w, top: cy(r.top) },            // left of it
      { left: cx(r.left), top: r.top - gap - h }             // above it
    ];
    if (row) {
      cands.push({ left: row.right + gap, top: cy(row.top) });
      cands.push({ left: row.left - gap - w, top: cy(row.top) });
      cands.push({ left: cx(r.left), top: row.bottom + gap });
      cands.push({ left: cx(r.left), top: row.top - gap - h });
    }
    // Just past each nearby section (below or right of it): free space that
    // is still near the selection, before falling back to a viewport corner.
    for (var k = 0; k < obs.soft.length && k < 12; k++) {
      var so = obs.soft[k];
      cands.push({ left: cx(r.left), top: so.bottom + gap });
      cands.push({ left: so.right + gap, top: cy(r.top) });
    }
    cands.push({ left: maxX, top: maxY });                    // bottom-right
    cands.push({ left: cx(Math.round((vw - w) / 2)), top: maxY }); // bottom-centre
    cands.push({ left: maxX, top: minY });                    // top-right
    var best = null;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (c.left < minX - 0.5 || c.left > maxX + 0.5 || c.top < minY - 0.5 || c.top > maxY + 0.5) continue;
      var box = { left: c.left, top: c.top, width: w, height: h };
      var hit = false;
      for (var o = 0; o < obs.hard.length && !hit; o++) if (overlapArea(box, obs.hard[o]) > 0) hit = true;
      if (hit) continue;
      var soft = 0;
      for (var s = 0; s < obs.soft.length; s++) soft += overlapArea(box, obs.soft[s]);
      // Ties go to the nearest spot, so the panel stays by the selection.
      var dist = Math.abs(c.left + w / 2 - (r.left + r.width / 2)) + Math.abs(c.top + h / 2 - (r.top + r.height / 2));
      var score = soft * 4 + dist;
      if (!best || (soft === 0 && best.soft > 0) || ((soft === 0) === (best.soft === 0) && score < best.score)) {
        best = { left: c.left, top: c.top, soft: soft, score: score };
      }
    }
    return best;
  }

  function positionSide(opts) {
    var p = designState.state.panel;
    if (!p || !p.dock) return;
    var dock = p.dock;
    var w = dockWidthFor();
    dock.style.width = w + 'px';
    dock.style.right = 'auto'; dock.style.bottom = 'auto';
    if (designState.state.pinned) {
      var vw0 = window.innerWidth, vh0 = window.innerHeight, h0 = dock.offsetHeight || 150;
      dock.style.left = Math.round(Math.max(8, Math.min(designState.state.pinned.left, vw0 - w - 8))) + 'px';
      dock.style.top = Math.round(Math.max(8, Math.min(designState.state.pinned.top, vh0 - h0 - 8))) + 'px';
      return;
    }
    var t = swap.visibleTarget();
    if (!t) {
      dock.style.left = ''; dock.style.top = '';
      dock.style.right = '16px'; dock.style.bottom = '16px';
      return;
    }
    var r = t.getBoundingClientRect();
    // Hold still while only the panel's own content changes (stepping options,
    // a chip wrapping, a status line): controls must not jump out from under
    // the pointer. Re-dock only when the element moves, the viewport or panel
    // width changes, or the panel would leave the viewport.
    var key = [Math.round(r.left), Math.round(r.top), Math.round(r.width), window.innerWidth, window.innerHeight, w].join(',');
    var hNow = dock.offsetHeight || 150;
    if (!opts || !opts.force) {
      if (designState.state.dockKey === key && dock.style.top && dock.style.top !== 'auto') {
        var top0 = parseFloat(dock.style.top);
        if (top0 + hNow <= window.innerHeight - 4) return;
      }
    }
    designState.state.dockKey = key;
    var row = t.parentElement && t.parentElement !== pageDom.body() ? t.parentElement.getBoundingClientRect() : null;
    if (row && !(row.width > 0)) row = null;
    var obs = obstaclesFor(t);
    var ins = insets();
    dock.removeAttribute('data-compact');
    var h = dock.offsetHeight || 150;
    var best = pickDock(r, row, w, h, obs, ins);
    if (!best || best.soft > 0) {
      // Every spot covers something: try the collapsed panel.
      dock.setAttribute('data-compact', '');
      var hc = dock.offsetHeight || 110;
      var small = pickDock(r, row, w, hc, obs, ins);
      if (small && (!best || small.soft < best.soft)) best = small;
      if (!best || best.soft === 0) dock.removeAttribute('data-compact');
      if (best && best.soft > 0) dock.setAttribute('data-compact', '');
    }
    if (!best) {
      var vh = window.innerHeight;
      best = { left: Math.max(ins.left, Math.min(r.left, window.innerWidth - w - ins.right)), top: Math.max(ins.top, vh - h - ins.bottom) };
    }
    // 'auto', not '': clearing them falls back to the stylesheet's
    // .dock{right:16px;bottom:16px}, and bottom + top together stretch the
    // panel down to the viewport foot (a tall empty slab beside the target).
    dock.style.left = Math.round(best.left) + 'px';
    dock.style.top = Math.round(best.top) + 'px';
  }

  // Drag the whole panel by the shell's grip, then pin it there. Capture on
  // the dock: the kit grip would otherwise drag only the header row.
  var PIN_KEY = '__devtool_design:pin';
  function wireDrag(grip) {
    var p = designState.state.panel;
    if (!p || !grip) return;
    grip.title = 'Drag to move and pin · double-click to unpin';
    p.dock.addEventListener('pointerdown', function (e) {
      var path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(grip) === -1 || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      var r = p.dock.getBoundingClientRect();
      var dx = e.clientX - r.left, dy = e.clientY - r.top, moved = false;
      var move = function (ev) {
        if (!moved && Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 4) return;
        moved = true;
        designState.state.pinned = { left: ev.clientX - dx, top: ev.clientY - dy };
        positionSide();
      };
      var up = function () {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        if (!moved) return;
        p.dock.setAttribute('data-pinned', '');
        try { sessionStorage.setItem(PIN_KEY, JSON.stringify(designState.state.pinned)); } catch (er) { /* in-memory pin still works */ }
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
    }, true);
    grip.addEventListener('dblclick', function () {
      designState.state.pinned = null;
      p.dock.removeAttribute('data-pinned');
      try { sessionStorage.removeItem(PIN_KEY); } catch (er) { /* nothing stored */ }
      positionSide({ force: true });
    });
  }

  function restorePin() {
    designState.state.pinned = null;
    try {
      var raw = JSON.parse(sessionStorage.getItem(PIN_KEY) || 'null');
      if (raw && typeof raw.left === 'number' && typeof raw.top === 'number') designState.state.pinned = raw;
    } catch (e) { /* corrupt entry: dock automatically */ }
    if (designState.state.pinned && designState.state.panel) designState.state.panel.dock.setAttribute('data-pinned', '');
  }

  function positionOverlay() {
    var p = designState.state.panel;
    if (!p || !p.olBox) return;
    var t = elementContext.resolveTarget();
    if (!t) { p.olBox.style.display = 'none'; return; }
    var r = t.getBoundingClientRect();
    p.olBox.style.top = r.top + 'px';
    p.olBox.style.left = r.left + 'px';
    p.olBox.style.width = Math.max(40, r.width) + 'px';
    p.olBox.style.height = Math.max(24, r.height) + 'px';
  }

  // ── Selection ring ──────────────────────────────────────────────────────────
  // The element being redesigned is marked on the page itself: a ring 4px
  // outside whatever fills the slot (the option or the original), its radius
  // following the element's, with a tag naming the element, the option and
  // its place ("Revenue · Split header · 2 of 5"). Instant options are
  // drafts (dashed); a flagged option rings amber. The ring brightens on
  // every option change and settles to 45% after 1.2s so it stays out of the
  // way of judging the design. While O is held it reads "Original".
  function paintRing(changed) {
    var p = designState.state.panel;
    if (!p || !p.ring) return;
    var ring = p.ring;
    var el = designState.state.previewMode === 'side' || designState.state.previewMode === 'overlay' ? elementContext.resolveTarget() : swap.visibleTarget();
    var r = el && el.getBoundingClientRect();
    if (!r || !(r.width > 0 && r.height > 0)) { ring.style.display = 'none'; return; }
    var pad = 4, radius = 8;
    try {
      var br = parseFloat(pageDom.computed(el).borderTopLeftRadius);
      if (br > 0) radius = Math.min(br + pad, 24);
    } catch (e) { /* default radius */ }
    ring.style.display = 'block';
    ring.style.left = Math.round(r.left - pad) + 'px';
    ring.style.top = Math.round(r.top - pad) + 'px';
    ring.style.width = Math.round(r.width + pad * 2) + 'px';
    ring.style.height = Math.round(r.height + pad * 2) + 'px';
    ring.style.borderRadius = radius + 'px';
    var i = designState.state.currentIndex;
    var flagged = !designState.state.holding && i > 0 && ((designState.state.fit[i] && designState.state.fit[i].length) || (designState.state.meaning[i] && designState.state.meaning[i].length));
    ring.className = 'ring' + (r.top - pad < 32 ? ' below' : '') + (!designState.state.holding && alternativesView.altKind(i) === 'instant' ? ' draft' : '') + (flagged ? ' flag' : '');
    p.ringTag.textContent = designState.state.holding ? 'Original' :
      (designState.state.name ? designState.state.name + ' · ' : '') + alternativesView.altName(i) + ' · ' + (i + 1) + ' of ' + designState.state.alternatives.length;
    if (changed) {
      clearTimeout(designState.state.ringTimer);
      designState.state.ringTimer = setTimeout(function () { if (designState.state.panel) designState.state.panel.ring.classList.add('dim'); }, 1200);
      // Follow the option while its height settles.
      var until = Date.now() + 260;
      var follow = function () {
        if (!designState.state.panel || Date.now() > until) return;
        try { paintRingBox(); } catch (e) { return; } // page torn down mid-follow
        requestAnimationFrame(follow);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(follow);
    } else if (designState.state.ringTimer == null) {
      ring.classList.add('dim');
    }
  }

  function paintRingBox() {
    var p = designState.state.panel;
    var el = designState.state.previewMode === 'side' || designState.state.previewMode === 'overlay' ? elementContext.resolveTarget() : swap.visibleTarget();
    var r = el && el.getBoundingClientRect();
    if (!p || !r || !(r.width > 0)) return;
    p.ring.style.left = Math.round(r.left - 4) + 'px';
    p.ring.style.top = Math.round(r.top - 4) + 'px';
    p.ring.style.width = Math.round(r.width + 8) + 'px';
    p.ring.style.height = Math.round(r.height + 8) + 'px';
  }

  return {
    dockWidthFor: dockWidthFor,
    positionSide: positionSide,
    wireDrag: wireDrag,
    restorePin: restorePin,
    positionOverlay: positionOverlay,
    paintRing: paintRing
  };
});
