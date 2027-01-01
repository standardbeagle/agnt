// Comparing a sent sketch with the page the agent built from it.
window.__devtool_part('sketch/compare', [
  'sketch/ink-colors', 'sketch/drawing-state', 'sketch/tool-set', 'sketch/text-font',
  'sketch/sketch-elements', 'sketch/dock', 'sketch/painting', 'sketch/page-targets', 'sketch/session'
], function(
  inkColors, drawingState, toolSet, textFont, sketchElements, dock, painting, pageTargets, session
) {
  'use strict';

  var T = window.__devtoolTokens || null;
  function kit() { return window.__devtoolKit || null; }

    //
  // On attach the sketch's geometry is kept in sessionStorage for this path,
  // with what was under each box at that moment. The first reload after an
  // attach (within 30 minutes) shows the sketch as a dashed ghost over the
  // page for a few seconds; each box gets a verdict measured against the
  // live DOM right then:
  //   built     nothing was under the box when drawn; now an element is      "✓ Built here · Δ6px"
  //   changed   a different element, or the same one resized/moved          "✓ Changed here · Δ12px"
  //   unchanged the same element, same place                                 "Unchanged since the sketch"
  //   missing   nothing overlaps the box                                     "≠ Nothing here yet"
  // Offsets are only claimed when the viewport width matches the sketch's;
  // otherwise the ghost says the layout changed and shows no numbers.

  var GHOST_KEY = '__devtool_sketch_ghost';
  var GHOST_MAX_AGE = 30 * 60 * 1000;
  var ghostState = { el: null, record: null, timer: null, pill: null, onScroll: null, pillTimer: null };

  function frameRole() {
    var c = window.__devtool_context;
    if (c && c.role) return c.role;
    return window.__devtool_role === 'chrome' ? 'chrome' : 'content';
  }

  function ghostPath() { return location.pathname || '/'; }

  function readGhostRecord() {
    try {
      var raw = window.sessionStorage && sessionStorage.getItem(GHOST_KEY);
      if (!raw) return null;
      var rec = JSON.parse(raw);
      if (!rec || rec.v !== 1 || rec.path !== ghostPath()) return null;
      if (Date.now() - rec.ts > GHOST_MAX_AGE * 4) return null;
      return rec;
    } catch (e) { return null; }
  }

  function writeGhostRecord(rec) {
    try {
      if (window.sessionStorage) sessionStorage.setItem(GHOST_KEY, JSON.stringify(rec));
      return true;
    } catch (e) {
      console.warn('[DevTool] sketch: could not keep the sketch for "compare with sketch" (' + (e && e.message || e) + ')');
      return false;
    }
  }

  // buildGhostRecord keeps the drawing in document coordinates plus, for
  // each box, what was under it when it was drawn.
  function buildGhostRecord(elements) {
    var sx = window.scrollX || 0, sy = window.scrollY || 0;
    var boxes = [];
    elements.forEach(function(el) {
      if (!toolSet.BOXY[el.type]) return;
      var b = sketchElements.elementBounds(el);
      var o = pageTargets.bestOverlap(b);
      boxes.push({
        id: el.id,
        label: el.label || '',
        x: b.x + sx, y: b.y + sy, width: b.width, height: b.height,
        before: o.el && o.score >= 0.35 ? { selector: pageTargets.selectorFor(o.el), x: o.rect.left + sx, y: o.rect.top + sy, width: o.rect.width, height: o.rect.height } : null
      });
    });
    // hosts: per drawn element, the page element under its centre when it
    // was drawn. A mark drawn inside an open menu or dialog is replayed only
    // while that part of the page is open again.
    var hosts = {}, hostNames = {};
    elements.forEach(function(el) {
      var b;
      try { b = sketchElements.elementBounds(el); } catch (e) { return; }
      if (!b) return;
      var hit = pageTargets.pageElementsAt(b.x + b.width / 2, b.y + b.height / 2).filter(function(n) {
        var t = n.tagName.toLowerCase();
        return t !== 'html' && t !== 'body';
      })[0];
      if (hit) { hosts[el.id] = pageTargets.selectorFor(hit); hostNames[el.id] = pageTargets.shortName(hit); }
    });
    return {
      v: 1,
      id: drawingState.sketchState.sketchId,
      path: ghostPath(),
      ts: Date.now(),
      vw: window.innerWidth, vh: window.innerHeight,
      sx: sx, sy: sy,
      elements: elements,
      boxes: boxes,
      hosts: hosts,
      hostNames: hostNames,
      reveal: true
    };
  }

  // isShown: el takes up space and nothing up its tree hides it (display,
  // visibility, opacity 0, the hidden attribute): a closed menu's items fail.
  function isShown(el) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    for (var cur = el, d = 0; cur && cur.nodeType === 1 && d < 40; cur = cur.parentElement, d++) {
      if (cur.hasAttribute('hidden')) return false;
      var cs = window.getComputedStyle ? window.getComputedStyle(cur) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
    }
    return true;
  }

  // closedHosts: the ids of drawn elements whose host is on the page but
  // not shown now, with that host's selector. An unknown or removed host
  // is not "closed": the verdicts say what became of it.
  function closedHosts(rec) {
    var out = {};
    var hosts = rec.hosts || {};
    Object.keys(hosts).forEach(function(id) {
      var el = null;
      try { el = document.querySelector(hosts[id]); } catch (e) { el = null; }
      // The name without its quoted text, so the pill's sentence fits.
      if (el && !isShown(el)) out[id] = String((rec.hostNames && rec.hostNames[id]) || hosts[id]).replace(/\s*[“"].*$/, '');
    });
    return out;
  }

  // measureGhost compares each box with the live DOM. Pure reads.
  function measureGhost(rec) {
    var sx = window.scrollX || 0, sy = window.scrollY || 0;
    var layoutChanged = Math.abs(window.innerWidth - rec.vw) > 2;
    var closed = closedHosts(rec);
    var verdicts = rec.boxes.map(function(bx) {
      var vr = { x: bx.x - sx, y: bx.y - sy, width: bx.width, height: bx.height };
      var out = { id: bx.id, label: bx.label, rect: vr };
      if (closed[bx.id]) { out.status = 'closed'; out.text = ''; out.host = closed[bx.id]; return out; }
      if (layoutChanged) { out.status = 'layout'; out.text = ''; return out; }
      if (vr.y + vr.height < 0 || vr.y > window.innerHeight) { out.status = 'offscreen'; out.text = ''; return out; }
      var o = pageTargets.bestOverlap(vr);
      if (!o.el || o.score < 0.35) {
        out.status = 'missing';
        out.text = bx.before ? '≠ Element moved or removed' : '≠ Nothing here yet';
        return out;
      }
      var r = o.rect;
      var delta = Math.round(Math.max(Math.abs(r.left - vr.x), Math.abs(r.top - vr.y),
        Math.abs(r.right - (vr.x + vr.width)), Math.abs(r.bottom - (vr.y + vr.height))));
      out.delta = delta;
      out.hit = { left: r.left, top: r.top, width: r.width, height: r.height };
      out.selector = pageTargets.selectorFor(o.el);
      var bf = bx.before;
      if (!bf) {
        out.status = 'built';
        out.text = '✓ Built here · Δ' + delta + 'px';
      } else {
        var same = bf.selector && bf.selector === out.selector;
        var moved = Math.abs(bf.x - (r.left + sx)) > 2 || Math.abs(bf.y - (r.top + sy)) > 2 ||
          Math.abs(bf.width - r.width) > 2 || Math.abs(bf.height - r.height) > 2;
        if (same && !moved) {
          out.status = 'unchanged';
          out.text = 'Unchanged since the sketch';
        } else {
          out.status = 'changed';
          out.text = '✓ Changed here · Δ' + delta + 'px';
        }
      }
      return out;
    });
    return { layoutChanged: layoutChanged, verdicts: verdicts, ageMs: Date.now() - rec.ts, vw: rec.vw, closed: closed };
  }

  function ago(ms) {
    var m = Math.round(ms / 60000);
    if (m < 1) return 'just now';
    if (m === 1) return '1 min ago';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    return h + (h === 1 ? ' hour ago' : ' hours ago');
  }

  function compareSentence(info) {
    if (info.layoutChanged) {
      return 'Page layout changed (' + info.vw + ' → ' + window.innerWidth + 'px wide): showing the sketch where it was drawn';
    }
    var vs = info.verdicts.filter(function(x) { return x.status !== 'offscreen' && x.status !== 'closed'; });
    var shut = info.verdicts.filter(function(x) { return x.status === 'closed'; });
    var built = vs.filter(function(x) { return x.status === 'built' || x.status === 'changed'; }).length;
    var out = 'Your sketch from ' + ago(info.ageMs);
    if (vs.length) out += ' · ' + built + ' of ' + vs.length + (vs.length === 1 ? ' box has' : ' boxes have') + ' a new or changed element';
    if (shut.length) {
      out += ' · ' + shut.length + (shut.length === 1 ? ' box is' : ' boxes are') + ' in a part of the page that is closed now (' +
        shut[0].host + '): open it and press Compare';
    }
    return out;
  }

  // ghost(elements | record, {ttl, record, pill}) draws the sketch over the
  // page, dashed at 45%, with a measured tag per box. pointer-events: none;
  // the returned controller hides it.
  function ghost(arg, opts) {
    opts = opts || {};
    var rec = opts.record || (arg && arg.elements && arg.boxes ? arg : null);
    if (!rec) {
      var els = Array.isArray(arg) ? arg : drawingState.sketchState.elements;
      rec = buildGhostRecord(els);
      rec.reveal = false;
    }
    hideGhost(true);
    var k = kit();
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    var wrap = document.createElement('div');
    wrap.id = '__devtool-sketch-ghost';
    wrap.setAttribute('aria-hidden', 'true');
    var style = document.createElement('style');
    style.textContent = dock.sheet();
    wrap.appendChild(style);
    var canvas = document.createElement('canvas');
    wrap.appendChild(canvas);
    var tags = document.createElement('div');
    wrap.appendChild(tags);
    mount.appendChild(wrap);
    ghostState.el = wrap;
    ghostState.record = rec;
    // Notes are drawn in the hand face; after a reload it is not loaded yet.
    var fontWait = textFont.loadHandFont(wrap);

    var paint = function() {
      var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      var w = window.innerWidth, h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      var ctx = canvas.getContext('2d');
      if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      var dx = rec.sx - (window.scrollX || 0), dy = rec.sy - (window.scrollY || 0);
      var info = measureGhost(rec);
      ctx.save();
      ctx.translate(dx, dy);
      ctx.globalAlpha = 0.45;
      var halo = inkColors.pageBackgroundColor();
      (rec.elements || []).forEach(function(el) {
        if (info.closed[el.id]) return; // drawn in a menu or dialog that is closed now
        painting.drawElement(ctx, el, { ghost: true, haloColor: halo });
      });
      ctx.restore();
      ghostState.info = info;
      tags.textContent = '';
      info.verdicts.forEach(function(vd) {
        if (!vd.text || !k) return;
        if (vd.hit && (vd.status === 'built' || vd.status === 'changed')) {
          var hit = document.createElement('div');
          hit.className = 'sk-ghost-hit';
          hit.style.left = Math.round(vd.hit.left - 3) + 'px';
          hit.style.top = Math.round(vd.hit.top - 3) + 'px';
          hit.style.width = Math.round(vd.hit.width + 6) + 'px';
          hit.style.height = Math.round(vd.hit.height + 6) + 'px';
          tags.appendChild(hit);
        }
        var tone = vd.status === 'built' || vd.status === 'changed' ? 'success' : vd.status === 'missing' ? 'warning' : 'info';
        var c = k.chip({ label: vd.text, tone: tone });
        c.classList.add('sk-ghost-tag');
        c.setAttribute('data-status', vd.status);
        c.style.left = Math.round(Math.max(8, vd.rect.x)) + 'px';
        c.style.top = Math.round(Math.max(30, vd.rect.y)) + 'px';
        tags.appendChild(c);
      });
      return info;
    };
    var info = paint();
    ghostState.onScroll = function() { if (ghostState.el === wrap) paint(); };
    if (fontWait && typeof fontWait.then === 'function') {
      fontWait.then(function() { if (ghostState.el === wrap) paint(); });
    }
    window.addEventListener('scroll', ghostState.onScroll, true);
    window.addEventListener('resize', ghostState.onScroll);

    if (opts.ttl) {
      ghostState.timer = setTimeout(function() { hideGhost(false); }, opts.ttl);
    }
    if (opts.pill !== false) showComparePill(info, { auto: !!opts.ttl });
    announce(true, info);
    return { el: wrap, info: info, hide: function() { hideGhost(false); } };
  }

  function hideGhost(immediate) {
    clearTimeout(ghostState.timer);
    ghostState.timer = null;
    if (ghostState.onScroll) {
      window.removeEventListener('scroll', ghostState.onScroll, true);
      window.removeEventListener('resize', ghostState.onScroll);
      ghostState.onScroll = null;
    }
    var el = ghostState.el;
    ghostState.el = null;
    if (!el) return;
    var remove = function() { textFont.releaseHandFont(el); if (el.parentNode) el.parentNode.removeChild(el); };
    var reduce = T && T.motion && T.motion().reduce;
    if (immediate || reduce) remove();
    else { el.setAttribute('data-leaving', ''); setTimeout(remove, (T && T.dur && T.dur.deliberate) || 360); }
    updateComparePill();
    announce(false, ghostState.info || null);
  }

  // The compare pill: what the ghost is, and the controls for it. Press and
  // hold "Compare" to see the sketch, release to see the build; a click
  // toggles. After an automatic reveal it lingers, then steps away.
  function showComparePill(info, o) {
    var k = kit();
    if (!k) return;
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    var pill = ghostState.pill;
    if (!pill || !pill.isConnected) {
      pill = document.createElement('div');
      pill.id = '__devtool-sketch-compare';
      pill.setAttribute('role', 'region');
      pill.setAttribute('aria-label', 'Compare with sketch');
      var style = document.createElement('style');
      style.textContent = dock.sheet();
      pill.appendChild(style);
      pill.appendChild(k.icon('layers', 16));
      var text = document.createElement('span');
      text.className = 'sk-compare-text';
      pill.appendChild(text);
      var cmp = k.button({ label: 'Compare', icon: 'eye', variant: 'secondary', size: 'sm', pressed: true });
      cmp.id = '__devtool-sketch-compare-toggle';
      cmp.title = 'Hold to see the sketch, release to see the page; click to toggle';
      bindHold(cmp);
      pill.appendChild(cmp);
      var editBtn = k.button({ label: 'Edit sketch', icon: 'pen', variant: 'ghost', size: 'sm', onClick: function() { session.edit(); } });
      editBtn.id = '__devtool-sketch-compare-edit';
      pill.appendChild(editBtn);
      var x = k.button({ icon: 'x', iconOnly: true, label: 'Dismiss', variant: 'ghost', size: 'sm', onClick: function() { dismissCompare(); } });
      pill.appendChild(x);
      mount.appendChild(pill);
      ghostState.pill = pill;
    }
    pill.hidden = false;
    pill.style.display = '';
    clearTimeout(ghostState.pillTimer);
    if (o && o.auto) {
      ghostState.pillTimer = setTimeout(function() { if (!ghostState.el) dismissCompare(); }, 14000);
    }
    updateComparePill(info);
  }

  function updateComparePill(info) {
    var pill = ghostState.pill;
    if (!pill || !pill.isConnected) return;
    var text = pill.querySelector('.sk-compare-text');
    var i = info || ghostState.info;
    if (text && i) {
      text.textContent = '';
      var b = document.createElement('b');
      b.textContent = ghostState.el ? 'Showing sketch' : 'Sketch hidden';
      text.appendChild(b);
      text.appendChild(document.createTextNode(' · ' + compareSentence(i)));
    }
    var t = pill.querySelector('#__devtool-sketch-compare-toggle');
    if (t) t.setAttribute('aria-pressed', ghostState.el ? 'true' : 'false');
  }

  function bindHold(btn) {
    var downAt = 0, held = false, wasShown = false;
    btn.addEventListener('pointerdown', function() {
      downAt = Date.now();
      held = false;
      wasShown = !!ghostState.el;
      setTimeout(function() {
        if (downAt && Date.now() - downAt >= 240) { held = true; if (!ghostState.el) compare(true); }
      }, 250);
    });
    var up = function() {
      if (!downAt) return;
      var wasHeld = held;
      downAt = 0;
      if (wasHeld && !wasShown) compare(false);
    };
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointerleave', up);
    btn.addEventListener('click', function() {
      if (held) { held = false; return; }
      compare(!ghostState.el);
    });
  }

  function dismissCompare() {
    hideGhost(false);
    clearTimeout(ghostState.pillTimer);
    var pill = ghostState.pill;
    if (!pill) return;
    if (pill.parentNode) pill.parentNode.removeChild(pill);
    ghostState.pill = null;
    // Said once the bar is gone, so what made way for it can come back.
    announce(false, ghostState.info || null);
  }

  function announce(shown, info) {
    try {
      document.dispatchEvent(new CustomEvent('devtool:sketch-compare', {
        detail: { available: !!(readGhostRecord() || ghostState.record), shown: shown, summary: info ? compareSentence(info) : '' }
      }));
    } catch (e) { /* CustomEvent unavailable */ }
  }

  // compare(show?) shows (true), hides (false) or toggles (undefined) the
  // last attached sketch over the page. Returns {shown, info} or null when
  // there is no sketch for this page.
  function compare(show) {
    var rec = readGhostRecord() || ghostState.record;
    if (!rec) return null;
    var want = show === undefined ? !ghostState.el : !!show;
    if (want) {
      var g = ghost(rec, { record: rec });
      return { shown: true, info: g.info };
    }
    hideGhost(false);
    return { shown: false, info: ghostState.info || null };
  }

  function hasCompare() { return !!(readGhostRecord() || ghostState.record); }

  function compareInfo() {
    var rec = readGhostRecord() || ghostState.record;
    if (!rec) return null;
    var info = measureGhost(rec);
    return { ts: rec.ts, ageMs: info.ageMs, layoutChanged: info.layoutChanged, sentence: compareSentence(info), boxes: info.verdicts };
  }

  // revealOnLoad: the first load after an attach shows the ghost once.
  function revealOnLoad() {
    if (frameRole() !== 'content') return;
    var rec = readGhostRecord();
    if (!rec || !rec.reveal || Date.now() - rec.ts > GHOST_MAX_AGE) return;
    rec.reveal = false;
    writeGhostRecord(rec);
    ghostState.record = rec;
    // Let the page lay out (and fonts settle) before measuring it.
    setTimeout(function() {
      if (drawingState.sketchState.isActive) return;
      ghost(rec, { record: rec, ttl: 4500 });
    }, 700);
  }

  return {
    ghostState: ghostState,
    readGhostRecord: readGhostRecord,
    writeGhostRecord: writeGhostRecord,
    buildGhostRecord: buildGhostRecord,
    ghost: ghost,
    hideGhost: hideGhost,
    dismissCompare: dismissCompare,
    compare: compare,
    hasCompare: hasCompare,
    compareInfo: compareInfo,
    revealOnLoad: revealOnLoad
  };
});
