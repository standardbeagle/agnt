// Drawing the boxes over the page.
window.__devtool_part('page-structure/drawing', [
  'page-structure/shared', 'page-structure/kinds', 'page-structure/box-facts', 'page-structure/text'
], function(
  shared, kinds, boxFacts, text
) {
  'use strict';

  var pageDom = window.__devtool_page;

    var overlay = { root: null, showing: false, hoverId: null, selectedId: null, raf: 0, listening: false, placed: [] };

  function mount() {
    if (overlay.root && overlay.root.isConnected) return overlay.root;
    var host = pageDom.agntRoot();
    var doc = (host && host.ownerDocument) || document;
    var root = doc.createElement('div');
    root.id = '__devtool-structure-overlay';
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:hidden;contain:layout style;z-index:' +
      ((window.__devtoolTokens && window.__devtoolTokens.z && window.__devtoolTokens.z.highlight) || 2147483640);
    (host || doc.body).appendChild(root);
    overlay.root = root;
    return root;
  }

  function zoomOf(el) {
    var z = el && el.currentCSSZoom;
    return typeof z === 'number' && z > 0 ? z : 1;
  }

  // Labels sit above their box. With no room above (the box touches the top
  // of the viewport) or another label already there, a label moves inside
  // the top of its box, then below it, then inside the bottom, and slides
  // right past a label it would cover. placeLabel works in the overlay's own
  // pixels; placed holds the labels drawn so far in this pass.
  var LABEL_H = 20;
  function hits(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  function placeLabel(box, w, h, placed, vw, vh) {
    var roomInside = box.height >= h + 4;
    var ys = [box.top - h];
    if (roomInside) ys.push(box.top);
    ys.push(box.bottom);
    if (roomInside) ys.push(box.bottom - h);
    var x0 = Math.max(0, Math.min(box.left - 2, vw - w));
    var fallback = null;
    for (var i = 0; i < ys.length; i++) {
      var y = ys[i];
      if (y < 0 || y + h > vh) continue;
      if (!fallback) fallback = { x: x0, y: y };
      var cand = { x: x0, y: y, w: w, h: h };
      for (var tries = 0; tries < 8; tries++) {
        var block = null;
        for (var j = 0; j < placed.length; j++) if (hits(cand, placed[j])) { block = placed[j]; break; }
        if (!block) return { x: cand.x, y: y };
        cand.x = block.x + block.w + 4;
        if (cand.x + w > vw || cand.x > box.left + box.width - 24) break;
      }
    }
    // Nowhere free (or the box is off screen): the first spot in view, else
    // just above the box.
    return fallback || { x: x0, y: box.top - h >= 0 ? box.top - h : box.top };
  }

  function drawBox(root, el, color, opts) {
    var r = el.getBoundingClientRect();
    if (!boxFacts.hasArea(r)) return null;
    var z = zoomOf(root);
    var d = root.ownerDocument.createElement('div');
    d.className = '__devtool-structure-box';
    var st = d.style;
    st.position = 'absolute';
    st.boxSizing = 'border-box';
    st.left = r.left / z + 'px';
    st.top = r.top / z + 'px';
    st.width = r.width / z + 'px';
    st.height = r.height / z + 'px';
    st.border = (opts.width || 2) + 'px ' + (opts.dashed ? 'dashed ' : 'solid ') + color;
    st.borderRadius = '2px';
    if (opts.fill) st.background = 'color-mix(in srgb, ' + color + ' ' + opts.fill + '%, transparent)';
    root.appendChild(d);
    if (opts.label) {
      var tag = root.ownerDocument.createElement('span');
      tag.className = '__devtool-structure-label';
      tag.textContent = opts.label;
      var ts = tag.style;
      ts.position = 'absolute';
      ts.boxSizing = 'border-box';
      ts.left = '0px';
      ts.top = '0px';
      ts.height = LABEL_H + 'px';
      ts.whiteSpace = 'nowrap';
      ts.font = '600 12px/18px ui-sans-serif, system-ui, sans-serif';
      ts.padding = '1px 6px';
      ts.borderRadius = '4px';
      ts.background = color;
      ts.color = '#fff';
      ts.maxWidth = '420px';
      ts.overflow = 'hidden';
      ts.textOverflow = 'ellipsis';
      ts.boxShadow = '0 1px 3px rgba(0,0,0,0.3)';
      d.appendChild(tag);
      var w = tag.getBoundingClientRect().width / z;
      if (!(w > 0)) w = Math.min(420, opts.label.length * 7 + 12);
      var win = pageDom.win();
      var box = { left: r.left / z, top: r.top / z, width: r.width / z, height: r.height / z, bottom: r.bottom / z };
      var vw = root.clientWidth || win.innerWidth / z;
      var vh = root.clientHeight || win.innerHeight / z;
      var placed = overlay.placed || (overlay.placed = []);
      var at = placeLabel(box, w, LABEL_H, placed, vw, vh);
      placed.push({ x: at.x, y: at.y, w: w, h: LABEL_H });
      // The label is positioned inside the box's border, so offset by it.
      var bw = opts.width || 2;
      ts.left = (at.x - box.left - bw) + 'px';
      ts.top = (at.y - box.top - bw) + 'px';
    }
    return d;
  }

  function nodeFor(id) { return shared.last.result ? text.findNode(shared.last.result.root, id) : null; }

  function shortTag(n) {
    var k = n.kind;
    var t = null;
    for (var i = 0; i < n.tags.length; i++) if (n.tags[i].kind === k || (k === 'scroll' && n.tags[i].kind === 'clip')) { t = n.tags[i]; break; }
    if (k === 'problem') {
      var p = n.problems.filter(function(x) { return x.role === 'subject'; })[0];
      return n.label + ' · ' + (p ? p.label : 'problem');
    }
    if (!t) return n.label;
    if (k === 'containing-block') return n.label + ' · containing block (' + t.cause + ')';
    if (k === 'stacking') return n.label + ' · stacking (' + t.cause + ')';
    if (k === 'positioned') return n.label + ' · ' + t.cause;
    return n.label + ' · ' + (t.brief || t.label);
  }

  function drawAll() {
    var root = mount();
    root.textContent = '';
    overlay.placed = [];
    var focusId = overlay.hoverId || overlay.selectedId;
    var focus = focusId ? focusBoxes(focusId) : [];
    if (overlay.showing && shared.last.result) {
      shared.last.els.forEach(function(el, i) {
        var n = nodeFor('n' + i);
        if (!n || n.kind === 'box' || n.kind === 'layout' && n.tags.length === 1 || el === pageDom.body()) return;
        if (!el.isConnected) return;
        // The focus draws this box with its own label: one box, one label.
        for (var f = 0; f < focus.length; f++) if (focus[f].el === el) return;
        drawBox(root, el, kinds.KIND_COLOR[n.kind] || kinds.KIND_COLOR.layout, { width: 2, fill: n.kind === 'problem' ? 10 : 4, label: shortTag(n) });
      });
    }
    focus.forEach(function(b) { drawBox(root, b.el, b.color, b.opts); });
  }

  // focusBoxes: what one entry's outline draws: its stacking root, and (for an
  // absolute/fixed box) its containing block, whatever its problems name, and
  // the entry itself last, on top.
  function focusBoxes(id) {
    var el = shared.last.byId[id], n = nodeFor(id);
    if (!el || !n || !el.isConnected) return [];
    var out = [];
    var add = function(e, color, opts) {
      if (!e || e === el) return;
      for (var i = 0; i < out.length; i++) if (out[i].el === e) return;
      out.push({ el: e, color: color, opts: opts });
    };
    var c = pageDom.computed(el);
    if (n.stackingRoot && shared.last.byId[n.stackingRoot] && n.stackingRoot !== id) {
      add(shared.last.byId[n.stackingRoot], kinds.KIND_COLOR.stacking, { dashed: true, width: 2, label: 'stacking root · ' + nodeFor(n.stackingRoot).label });
    }
    if (c.position === 'absolute' || c.position === 'fixed') {
      var cb = boxFacts.containingBlockOf(el, c);
      if (cb.el) add(cb.el, kinds.KIND_COLOR['containing-block'], { dashed: true, width: 2, label: 'containing block · ' + boxFacts.labelOf(cb.el) + ' (' + cb.cause + ')' });
    }
    n.problems.forEach(function(p) {
      var f = shared.last.result.problems[p.index];
      if (!f) return;
      var otherId = p.role === 'subject' ? f.causeNode : f.node;
      var other = otherId ? shared.last.byId[otherId] : boxFacts.resolve(p.role === 'subject' ? f.cause : f.selector);
      if (other) add(other, kinds.KIND_COLOR.problem, { dashed: true, width: 2, fill: 6, label: (p.role === 'subject' ? 'cause · ' : f.label + ' · ') + boxFacts.labelOf(other) });
    });
    out.push({ el: el, color: kinds.KIND_COLOR[n.kind] || kinds.KIND_COLOR.positioned, opts: { width: 3, fill: 12, label: shortTag(n) } });
    return out;
  }

  function schedule() {
    if (overlay.raf) return;
    var w = pageDom.win();
    var raf = w.requestAnimationFrame || function(fn) { return setTimeout(fn, 16); };
    overlay.raf = raf.call(w, function() { overlay.raf = 0; drawAll(); });
  }

  function listen(on) {
    var w = pageDom.win();
    if (on === overlay.listening) return;
    overlay.listening = on;
    var fn = on ? 'addEventListener' : 'removeEventListener';
    w[fn]('scroll', schedule, true);
    w[fn]('resize', schedule);
  }

  function refreshListening() {
    var active = overlay.showing || !!overlay.hoverId || !!overlay.selectedId;
    listen(active);
    if (!active && overlay.root) overlay.root.textContent = '';
  }

  // highlight(id): outline that entry (and its context roots). null clears.
  function highlight(id) {
    overlay.hoverId = id || null;
    refreshListening();
    drawAll();
    return !!(id && shared.last.byId[id]);
  }

  // select(id): pin an entry, scroll it into view when it is off screen.
  function select(id, opts) {
    overlay.selectedId = id || null;
    var el = id ? shared.last.byId[id] : null;
    if (el && !(opts && opts.noScroll)) {
      var r = el.getBoundingClientRect(), w = pageDom.win();
      if (r.bottom < 0 || r.top > w.innerHeight) {
        try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* best effort */ }
      }
    }
    refreshListening();
    drawAll();
    return !!el;
  }

  // show(on): draw every context box, colour-coded by kind (see KINDS).
  function show(on) {
    overlay.showing = !!on;
    refreshListening();
    drawAll();
    return overlay.showing;
  }

  function clear() {
    overlay.showing = false;
    overlay.hoverId = null;
    overlay.selectedId = null;
    listen(false);
    if (overlay.root && overlay.root.parentNode) overlay.root.parentNode.removeChild(overlay.root);
    overlay.root = null;
  }

  return {
    overlay: overlay,
    drawAll: drawAll,
    highlight: highlight,
    select: select,
    show: show,
    clear: clear
  };
});
