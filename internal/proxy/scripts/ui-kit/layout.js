// Where a surface fits: clear of the host's bars, of the page's edge and of each other.
window.__devtool_part('ui-kit/layout', [
  'ui-kit/shared', 'ui-kit/controls', 'ui-kit/activity', 'ui-kit/spotlight'
], function(
  shared, controls, activity, spotlight
) {
  'use strict';

    // hostView: the document the user's app lives in, and its offset in our
  // viewport. In the chrome shell that is the content frame.
  function hostView() {
    if (activity.frameRole() === 'chrome') {
      var c = spotlight.ctx();
      try {
        var f = c && c.contentFrame && c.contentFrame();
        if (f && f.contentDocument) {
          var fr = f.getBoundingClientRect();
          return { doc: f.contentDocument, x: fr.left, y: fr.top, w: fr.width, h: fr.height };
        }
      } catch (e) { /* cross-origin */ }
    }
    return { doc: document, x: 0, y: 0, w: window.innerWidth || 0, h: window.innerHeight || 0 };
  }

  function pinnedAncestor(el, view) {
    for (var n = el; n && n.nodeType === 1 && n !== view.doc.documentElement && n !== view.doc.body; n = n.parentElement) {
      var pos = '';
      try { pos = view.doc.defaultView.getComputedStyle(n).position; } catch (e) { pos = ''; }
      if (pos === 'fixed' || pos === 'sticky') return n;
    }
    return null;
  }

  // safeInsets({ gap }) -> { top, right, bottom, left, nav: { top, bottom } }
  // gap (default 16) plus whatever fixed/sticky bar the host pins to its top
  // or bottom edge (an app header, a cookie bar), so agnt chrome sits below a
  // sticky nav instead of over it. nav.top/bottom are the raw bar extents.
  function safeInsets(o) {
    var gap = o && typeof o.gap === 'number' ? o.gap : 16;
    var view = hostView();
    var navTop = 0;
    var navBottom = 0;
    var doc = view.doc;
    if (doc && doc.elementFromPoint && view.w > 0 && view.h > 0) {
      [0.2, 0.5, 0.8].forEach(function(fx) {
        var x = Math.round(view.w * fx);
        [[2, 'top'], [view.h - 3, 'bottom']].forEach(function(probe) {
          var hit = null;
          try { hit = doc.elementFromPoint(x, probe[0]); } catch (e) { hit = null; }
          if (!hit || spotlight.isDevtoolNode(hit)) return;
          var bar = pinnedAncestor(hit, view);
          if (!bar) return;
          var r = bar.getBoundingClientRect();
          if (r.height > view.h * 0.4 || r.width < view.w * 0.4) return;
          if (probe[1] === 'top' && r.top <= 4) navTop = Math.max(navTop, Math.round(r.bottom));
          if (probe[1] === 'bottom' && r.bottom >= view.h - 4) navBottom = Math.max(navBottom, Math.round(view.h - r.top));
        });
      });
    }
    var vv = window.visualViewport;
    var vvTop = vv && vv.offsetTop > 0 ? vv.offsetTop : 0;
    return {
      top: gap + Math.max(navTop + view.y, vvTop),
      right: gap,
      bottom: gap + navBottom,
      left: gap,
      nav: { top: navTop, bottom: navBottom }
    };
  }

  function overlap(a, b) {
    var w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    var h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function asRect(r) {
    var left = r.left || 0;
    var top = r.top || 0;
    var right = r.right != null ? r.right : left + (r.width || 0);
    var bottom = r.bottom != null ? r.bottom : top + (r.height || 0);
    return { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top };
  }

  // place(target, size, viewport, opts) -> { left, top, side, ... } — pure.
  //   target   rect of the inspected element (hard: never covered)
  //   size     { width, height } of the panel
  //   viewport { width, height }
  //   opts     { gap = 12, insets = 16 each side, prefer = ['right','left',
  //              'bottom','top'], hard: [rects], soft: [rects] (siblings —
  //              avoided when possible), keep: side to keep while it fits }
  // No side fits without covering a hard rect -> side 'sheet': a dock along
  // the bottom (or top, when the target is in the lower half) capped at 45%
  // of the viewport height, with maxHeight set.
  function place(target, size, viewport, opts) {
    opts = opts || {};
    var t = asRect(target);
    var gap = typeof opts.gap === 'number' ? opts.gap : 12;
    var ins = Object.assign({ top: 16, right: 16, bottom: 16, left: 16 }, opts.insets || {});
    var w = size.width;
    var h = size.height;
    var vw = viewport.width;
    var vh = viewport.height;
    var hard = [t].concat((opts.hard || []).map(asRect));
    var soft = (opts.soft || []).map(asRect);
    var prefer = opts.prefer || ['right', 'left', 'bottom', 'top'];
    if (opts.keep && prefer.indexOf(opts.keep) !== -1) prefer = [opts.keep].concat(prefer.filter(function(s) { return s !== opts.keep; }));
    var minX = ins.left;
    var maxX = vw - ins.right - w;
    var minY = ins.top;
    var maxY = vh - ins.bottom - h;
    var best = null;
    if (maxX >= minX && maxY >= minY) {
      prefer.forEach(function(side, order) {
        var x;
        var y;
        if (side === 'right') { x = t.right + gap; y = clamp(t.top, minY, maxY); }
        else if (side === 'left') { x = t.left - gap - w; y = clamp(t.top, minY, maxY); }
        else if (side === 'bottom') { y = t.bottom + gap; x = clamp(t.left, minX, maxX); }
        else if (side === 'top') { y = t.top - gap - h; x = clamp(t.left, minX, maxX); }
        else return;
        if (x < minX - 0.5 || x > maxX + 0.5 || y < minY - 0.5 || y > maxY + 0.5) return;
        var r = { left: x, top: y, right: x + w, bottom: y + h };
        var hardO = hard.reduce(function(s, a) { return s + overlap(r, a); }, 0);
        if (hardO > 0) return;
        var softO = soft.reduce(function(s, a) { return s + overlap(r, a); }, 0);
        // keep wins while it is collision-free; otherwise least sibling cover.
        var score = softO * 10 + order;
        if (opts.keep === side && softO === 0) score = -1;
        if (!best || score < best.score) best = { left: Math.round(x), top: Math.round(y), side: side, score: score, softOverlap: softO };
      });
    }
    if (best) return { left: best.left, top: best.top, side: best.side, softOverlap: best.softOverlap };
    var sheetH = Math.min(h, Math.round(vh * 0.45));
    var lower = (t.top + t.bottom) / 2 > vh / 2;
    return {
      side: 'sheet',
      left: ins.left,
      top: lower ? ins.top : vh - ins.bottom - sheetH,
      width: Math.max(0, vw - ins.left - ins.right),
      maxHeight: Math.round(vh * 0.45)
    };
  }

  function rectInViewport(el) {
    var r = el.getBoundingClientRect();
    // An element in a content frame, measured from the chrome shell.
    var d = el.ownerDocument;
    var c = spotlight.ctx();
    var f = d && d !== document && c && c.contentFrame ? c.contentFrame() : null;
    if (f && f.contentDocument === d) {
      try {
        var fr = f.getBoundingClientRect();
        return { left: r.left + fr.left, top: r.top + fr.top, right: r.right + fr.left, bottom: r.bottom + fr.top, width: r.width, height: r.height };
      } catch (e) { /* cross-origin parent */ }
    }
    return r;
  }

  // placeNear(target, panel, { avoid, gap, prefer, siblings = true,
  //                            apply = true, insets }) -> place() result
  // Positions a position:fixed panel beside the inspected element without
  // covering it (or any `avoid` element/rect), avoiding its siblings where it
  // can, inside the safe insets. Keeps its current side while that side
  // still fits (no chasing). Writes left/top (and for a sheet width and
  // maxHeight) unless apply is false; records data-agnt-side on the panel.
  function placeNear(target, panel, o) {
    o = o || {};
    var t = target && target.nodeType === 1 ? rectInViewport(target) : asRect(target || {});
    var size = o.size || (panel ? (function() { var r = panel.getBoundingClientRect(); return { width: r.width, height: r.height }; })() : { width: 0, height: 0 });
    var hard = (o.avoid || []).map(function(a) { return a && a.nodeType === 1 ? rectInViewport(a) : a; }).filter(Boolean);
    var soft = [];
    if (o.siblings !== false && target && target.nodeType === 1 && target.parentElement) {
      var kids = target.parentElement.children;
      for (var i = 0; i < kids.length && soft.length < 24; i++) {
        var k = kids[i];
        if (k === target || k === panel) continue;
        var kr = rectInViewport(k);
        if (kr.width > 0 && kr.height > 0) soft.push(kr);
      }
    }
    var insets = o.insets || safeInsets();
    var res = place(t, size, { width: window.innerWidth || 0, height: window.innerHeight || 0 }, {
      gap: o.gap, prefer: o.prefer, hard: hard, soft: soft, insets: insets,
      keep: panel && panel.getAttribute ? panel.getAttribute('data-agnt-side') : null
    });
    if (panel && o.apply !== false) {
      panel.style.position = 'fixed';
      panel.style.left = res.left + 'px';
      panel.style.top = res.top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      if (res.side === 'sheet') {
        panel.style.width = res.width + 'px';
        panel.style.maxHeight = res.maxHeight + 'px';
        panel.style.overflow = 'auto';
      }
      panel.setAttribute('data-agnt-side', res.side);
    }
    return res;
  }

  // collapse(bar, { label = 'More tools', fits }) -> { update, destroy, more }
  // Toolbar-collapse helper. Children of `bar` marked data-agnt-collapse="N"
  // move into a "More" popover, highest N first, while the bar overflows
  // (scrollWidth > clientWidth), and come back in their original order when
  // it has room. Unmarked children (the primary action, close) never move.
  function collapse(bar, o) {
    o = o || {};
    var fits = typeof o.fits === 'function' ? o.fits : function(b) { return b.scrollWidth <= b.clientWidth + 1; };
    var wrap = document.createElement('span');
    wrap.style.position = 'relative';
    wrap.style.display = 'inline-flex';
    wrap.hidden = true;
    var menu = document.createElement('div');
    menu.className = 'agnt-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', o.label || 'More tools');
    menu.hidden = true;
    var more = controls.button({ icon: 'more', iconOnly: true, label: o.label || 'More tools', variant: 'ghost' });
    more.setAttribute('aria-haspopup', 'true');
    more.setAttribute('aria-expanded', 'false');
    var stackId = 'kit-collapse-' + (++shared.seq);
    function setOpen(open) {
      menu.hidden = !open;
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
      var stack = window.__devtoolOverlayStack;
      if (stack) {
        if (open) stack.push(stackId, function() { setOpen(false); more.focus(); });
        else stack.pop(stackId);
      }
    }
    more.addEventListener('click', function() { setOpen(menu.hidden); });
    wrap.appendChild(more);
    wrap.appendChild(menu);
    bar.appendChild(wrap);
    var moved = []; // { el, marker }

    function items() {
      var list = [];
      for (var c = bar.firstElementChild; c; c = c.nextElementSibling) {
        if (c !== wrap && c.hasAttribute('data-agnt-collapse')) list.push(c);
      }
      return list.sort(function(a, b) {
        return (parseFloat(b.getAttribute('data-agnt-collapse')) || 0) - (parseFloat(a.getAttribute('data-agnt-collapse')) || 0);
      });
    }

    function restore() {
      moved.slice().reverse().forEach(function(m) {
        if (m.marker.parentNode) m.marker.parentNode.replaceChild(m.el, m.marker);
      });
      moved = [];
    }

    function update() {
      restore();
      wrap.hidden = true;
      if (fits(bar)) { setOpen(false); return; }
      wrap.hidden = false;
      var list = items();
      for (var i = 0; i < list.length && !fits(bar); i++) {
        var el = list[i];
        var marker = document.createComment('agnt-collapsed');
        el.parentNode.replaceChild(marker, el);
        moved.push({ el: el, marker: marker });
      }
      // Menu order follows the bar's own order, not collapse priority.
      moved.slice().sort(function(a, b) {
        return a.marker.compareDocumentPosition(b.marker) & 4 ? -1 : 1;
      }).forEach(function(m) { menu.appendChild(m.el); });
      if (!moved.length) wrap.hidden = true;
    }

    var ro = null;
    var pending = 0;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(function() {
        if (pending) return;
        pending = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(function() { pending = 0; update(); });
      });
      ro.observe(bar);
    }
    update();
    return {
      more: more,
      menu: menu,
      update: update,
      collapsed: function() { return moved.map(function(m) { return m.el; }); },
      destroy: function() {
        if (ro) ro.disconnect();
        setOpen(false);
        restore();
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      }
    };
  }

  return {
    safeInsets: safeInsets,
    clamp: clamp,
    place: place,
    placeNear: placeNear,
    collapse: collapse
  };
});
