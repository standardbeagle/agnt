// Design library extraction (P1.4, docs/design/2026-12-16-design-library.md).
//
// window.__devtool_designlib.extract() reads ONE rendered page and returns
// what the design library aggregates across pages:
//
//   tokens      every colour (by role), font family, text style (family, size,
//               weight, line height), spacing, radius and shadow value in use,
//               with how many visible elements use it and up to two example
//               selectors per value (the "where to fix it" for an outlier);
//   components  repeated UI pieces (buttons, inputs, cards, badges, nav, ...)
//               fingerprinted by structure (the family) and by style (the
//               variant), with a count, an example selector and its rect;
//   links       the page's same-origin links, which the crawl follows;
//   vars        the page's CSS custom properties, so tokens keep the site's
//               own names.
//
// The page is read through window.__devtool_page, so agnt's own UI is never
// part of the library, and from the chrome shell it reads the content frame.
// Page text is not collected: no element text, only the document title.
//
// Budgets: at most MAX_NODES elements are styled (document order, so the top
// of a long page wins), MAX_COMPONENTS variants, MAX_LINKS links. A reading
// that hit one says so in `truncated` and carries the true totals
// (elements_total, components_total, links_total), so the library can say
// "read 15,000 of 23,410 elements" instead of passing a sample off as the page.
(function() {
  'use strict';

  var MAX_NODES = 15000;
  var MAX_COMPONENTS = 80;
  var MAX_LINKS = 1000;
  var MAX_VARS = 80;
  var MAX_EXAMPLES = 2;

  function pageDom() { return window.__devtool_page; }

  // --- value normalisation --------------------------------------------------

  function hex2(n) { var s = Math.max(0, Math.min(255, Math.round(n))).toString(16); return s.length === 1 ? '0' + s : s; }

  // viaCanvas converts any CSS colour the engine understands (oklch(),
  // color(display-p3 ...), lab()) to sRGB by painting one pixel: the same
  // conversion the browser makes to show it. '' when the engine cannot.
  var canvasCtx = null, colorMemo = {};
  function viaCanvas(v) {
    if (Object.prototype.hasOwnProperty.call(colorMemo, v)) return colorMemo[v];
    var out = '';
    try {
      if (canvasCtx === null) {
        var cv = document.createElement('canvas');
        cv.width = cv.height = 1;
        canvasCtx = (cv.getContext && cv.getContext('2d', { willReadFrequently: true })) || false;
      }
      if (canvasCtx) {
        canvasCtx.fillStyle = '#010203';
        canvasCtx.fillStyle = v;
        if (canvasCtx.fillStyle !== '#010203') { // the engine took the value
          canvasCtx.clearRect(0, 0, 1, 1);
          canvasCtx.fillRect(0, 0, 1, 1);
          var d = canvasCtx.getImageData(0, 0, 1, 1).data;
          if (d[3] > 0) out = '#' + hex2(d[0]) + hex2(d[1]) + hex2(d[2]) + (d[3] < 255 ? hex2(d[3]) : '');
        }
      }
    } catch (e) { out = ''; }
    colorMemo[v] = out;
    return out;
  }

  // colorHex turns a computed colour into #rrggbb (#rrggbbaa when
  // translucent). Fully transparent answers ''. rgb()/rgba() are read
  // directly; any other notation goes through viaCanvas. A colour neither
  // can read is kept verbatim and counted (unparsed), never dropped silently.
  var unparsed = {};
  function colorHex(v) {
    if (!v) return '';
    v = ('' + v).trim().toLowerCase();
    if (v === 'transparent' || v === 'none' || v === 'currentcolor') return '';
    var m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
    if (!m) {
      var c = viaCanvas(v);
      if (c) return c;
      if (v.length > 48) return '';
      unparsed[v] = true;
      return v;
    }
    var a = m[4] === undefined ? 1 : (m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (!(a > 0)) return '';
    var out = '#' + hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3]);
    if (a < 0.995) out += hex2(a * 255);
    return out;
  }

  function pxNum(v) {
    if (!v) return null;
    var m = /^(-?[\d.]+)px$/.exec(('' + v).trim());
    return m ? parseFloat(m[1]) : null;
  }

  // pxToken renders a length the way the library keys it: "16px", "0.5px".
  function pxToken(n) { return (Math.round(n * 100) / 100) + 'px'; }

  // weight renders font-weight as a number: engines differ on "normal"/"bold".
  function weight(w) {
    w = ('' + (w || '')).trim();
    if (w === 'normal' || w === '') return '400';
    if (w === 'bold') return '700';
    return w;
  }

  // corners reads the four corner radii (top-left, top-right, bottom-right,
  // bottom-left). jsdom answers "0" for a longhand set through the
  // shorthand, so the shorthand fills in there.
  function corners(cs) {
    var out = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
    var allZero = out.every(function(r) { return !r || r === '0' || r === '0px'; });
    if (allZero && cs.borderRadius) {
      var sh = ('' + cs.borderRadius).split('/')[0].trim().split(/\s+/);
      out = [sh[0], sh[1] || sh[0], sh[2] || sh[0], sh[3] || sh[1] || sh[0]];
    }
    return out.map(function(r) {
      r = ('' + (r || '0px')).split(/\s+/)[0];
      var n = pxNum(r);
      return n !== null ? pxToken(n) : (r === '0' ? '0px' : r.slice(0, 16));
    });
  }

  // radiusOf is the element's radius as one token: the value when the
  // corners agree, else the four corners.
  function radiusOf(cs) {
    var c = corners(cs);
    return c[0] === c[1] && c[1] === c[2] && c[2] === c[3] ? c[0] : c.join(' ');
  }

  // borderOf is the first drawn side's border, {w, style, color}, or null.
  var SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  function borderOf(cs) {
    for (var i = 0; i < 4; i++) {
      var w = pxNum(cs['border' + SIDES[i] + 'Width']);
      var st = cs['border' + SIDES[i] + 'Style'];
      if (w > 0 && st && st !== 'none' && st !== 'hidden') {
        return { w: w, style: st, color: colorHex(cs['border' + SIDES[i] + 'Color']), side: i };
      }
    }
    return null;
  }

  // bordersAll describes every drawn side, for a component's style.
  function bordersAll(cs) {
    var parts = [];
    var drawn = 0;
    for (var i = 0; i < 4; i++) {
      var w = pxNum(cs['border' + SIDES[i] + 'Width']);
      var st = cs['border' + SIDES[i] + 'Style'];
      if (w > 0 && st && st !== 'none' && st !== 'hidden') {
        drawn++;
        parts.push(SIDES[i].toLowerCase() + ' ' + pxToken(w) + ' ' + st + ' ' + colorHex(cs['border' + SIDES[i] + 'Color']));
      }
    }
    if (drawn === 4) {
      var b = borderOf(cs);
      var same = parts.every(function(p) { return p.slice(p.indexOf(' ') + 1) === parts[0].slice(parts[0].indexOf(' ') + 1); });
      if (same) return pxToken(b.w) + ' ' + b.style + ' ' + b.color;
    }
    return parts.join(', ');
  }

  function family(ff) {
    if (!ff) return '';
    var first = ('' + ff).split(',')[0].trim().replace(/^["']|["']$/g, '');
    return first.slice(0, 60);
  }

  // bump counts one element using a value. An element counts once per
  // value however many of its properties use it (four sides of 16px padding
  // is one use), so counts are elements, not declarations.
  function bump(map, key, el) {
    if (!key) return;
    var t = map[key];
    if (!t) { t = map[key] = { n: 0, ex: [], last: null }; }
    if (el && t.last === el) return;
    t.last = el;
    t.n++;
    if (t.ex.length < MAX_EXAMPLES && el) t.ex.push(el);
  }

  // --- visibility -----------------------------------------------------------

  function visible(el, cs, opts) {
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    if (opts.ignoreLayout) return true;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function hasDirectText(el) {
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3 && /\S/.test(c.nodeValue)) return true;
    }
    return false;
  }

  // --- components -----------------------------------------------------------

  function fnv(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  var SEMANTIC = { nav: 'nav', header: 'header', footer: 'footer', aside: 'sidebar', table: 'table', dialog: 'dialog', form: 'form' };

  function boxed(cs) {
    var b = borderOf(cs);
    return !!(colorHex(cs.backgroundColor) || (b && b.color) || (cs.boxShadow && cs.boxShadow !== 'none'));
  }

  // kindOf classifies a candidate, or returns '' for an element that is not a
  // component (layout wrappers, plain text).
  function kindOf(el, cs, rect, vw, vh, opts) {
    var tag = el.localName;
    var role = (el.getAttribute('role') || '').toLowerCase();
    if (tag === 'button' || role === 'button' || (tag === 'input' && /^(submit|button|reset)$/i.test(el.type || ''))) return 'button';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return 'input';
    if (tag === 'a' && el.hasAttribute('href')) {
      var padded = (pxNum(cs.paddingLeft) || 0) + (pxNum(cs.paddingTop) || 0) > 4;
      return padded && boxed(cs) ? 'button' : 'link';
    }
    if (SEMANTIC[tag]) return SEMANTIC[tag];
    if (role === 'navigation') return 'nav';
    if (role === 'dialog') return 'dialog';
    if (tag === 'body' || tag === 'html' || tag === 'main') return '';
    if (!boxed(cs) && !(pxNum(radiusOf(cs)) > 0 && colorHex(cs.backgroundColor))) return '';
    // Without layout (jsdom) a box is taken as small: the size rules below
    // are proven in real Chrome.
    var w = opts.ignoreLayout ? 100 : rect.width, h = opts.ignoreLayout ? 24 : rect.height;
    if (!opts.ignoreLayout && w * h > 0.6 * vw * vh) return ''; // a page-sized wrapper
    if (w < 8 || h < 8) return '';
    var text = (el.textContent || '').trim();
    if (h <= 32 && text.length > 0 && text.length <= 24 && el.children.length <= 1 && (cs.display.indexOf('inline') === 0 || w < 160)) return 'badge';
    if (tag === 'li' || role === 'listitem') return 'list-item';
    return 'card';
  }

  // CONTAINERS hold content that differs from one use to the next (a card's
  // text, a table's rows), so their contents are not their identity. A
  // container's family is its component name (data-component, or a class that
  // reads as one: "card", "alert", "panel"); an unnamed one is grouped by the
  // shape of its box (background, border sides, shadow, rounded or not), so
  // an alert with a left border and a shadowed card stay apart. Controls keep
  // their inner shape (a button with an icon is not a plain button), and
  // their tag does not matter: <a class="btn"> and <button class="btn"> that
  // look alike are one button.
  var CONTAINERS = { card: 1, 'list-item': 1, table: 1, form: 1, dialog: 1, sidebar: 1, header: 1, footer: 1, nav: 1 };

  function boxShape(cs) {
    var sides = '';
    for (var i = 0; i < 4; i++) {
      var w = pxNum(cs['border' + SIDES[i] + 'Width']);
      var st = cs['border' + SIDES[i] + 'Style'];
      sides += w > 0 && st && st !== 'none' ? '1' : '0';
    }
    return (colorHex(cs.backgroundColor) ? 'bg' : '') + '|' + sides + '|' + (cs.boxShadow && cs.boxShadow !== 'none' ? 'sh' : '') +
      '|' + (pxNum(corners(cs)[0]) > 0 ? 'r' : '');
  }

  // structure is a component's shape without its text.
  function structure(el, kind, cs) {
    if (CONTAINERS[kind]) {
      var name = nameOf(el, kind);
      if (name !== kind) return 'named:' + name;
      return (el.getAttribute('role') || '') + '|' + boxShape(cs);
    }
    var head = kind === 'button' || kind === 'link' ? kind : el.localName;
    var parts = [head + (el.getAttribute('role') && el.getAttribute('role') !== 'button' ? '[' + el.getAttribute('role') + ']' : '')];
    var kids = el.children;
    for (var i = 0; i < kids.length && i < 8; i++) {
      var k = kids[i];
      var sub = [];
      for (var j = 0; j < k.children.length && j < 6; j++) sub.push(k.children[j].localName);
      parts.push(k.localName + (sub.length ? '(' + sub.join(',') + ')' : ''));
    }
    if (kids.length > 8) parts.push('+' + Math.min(kids.length - 8, 99));
    if (el.localName === 'input') parts.push('type=' + (el.type || 'text'));
    return parts.join('>');
  }

  function styleOf(cs) {
    return {
      bg: colorHex(cs.backgroundColor),
      color: colorHex(cs.color),
      border: bordersAll(cs),
      radius: radiusOf(cs),
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(function(v) { var n = pxNum(v); return n === null ? '0px' : pxToken(n); }).join(' '),
      font: family(cs.fontFamily) + ' ' + (pxNum(cs.fontSize) !== null ? pxToken(pxNum(cs.fontSize)) : '') + ' ' + weight(cs.fontWeight),
      shadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 120) : ''
    };
  }

  // nameOf picks a readable name from the element's own classes: the longest
  // class that reads like a component name (not a utility or a hash).
  function nameOf(el, kind) {
    var aria = (el.getAttribute('data-component') || el.getAttribute('data-testid') || '').trim();
    if (aria && /^[a-z][\w-]{1,39}$/i.test(aria)) return aria.toLowerCase();
    var best = '';
    var list = (el.getAttribute('class') || '').split(/\s+/);
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!/^[a-z][a-z0-9]*(?:[-_]{1,2}[a-z0-9]+)*$/i.test(c)) continue; // hashes, tailwind arbitrary values
      if (c.length < 3 || c.length > 40) continue;
      if (/^(?:p|px|py|m|mx|my|w|h|flex|grid|gap|text|font|bg|border|rounded|shadow|items|justify|col|row)-/.test(c)) continue;
      if (/\d{3,}/.test(c)) continue;
      if (c.length > best.length) best = c;
    }
    return (best || kind).toLowerCase();
  }

  // --- extraction -----------------------------------------------------------

  function selectorOf(el) {
    try { return window.__devtool_utils.generateSelector(el).slice(0, 300); } catch (e) { return ''; }
  }

  function extract(opts) {
    opts = opts || {};
    var pd = pageDom();
    var doc = pd.doc();
    var win = pd.win();
    var vw = win.innerWidth || 1280, vh = win.innerHeight || 800;
    var sx = win.scrollX || 0, sy = win.scrollY || 0;
    var maxNodes = opts.maxNodes || MAX_NODES;

    var colors = { text: {}, background: {}, border: {} };
    var tokens = { font_family: {}, text_style: {}, font_size: {}, font_weight: {}, spacing: {}, radius: {}, shadow: {} };
    var comps = {};
    var compOrder = [];
    var styled = 0, truncated = [], variantsSeen = 0;

    pd.walk(function(el) {
      if (el === doc.documentElement || el.localName === 'head' || el.localName === 'script' || el.localName === 'style' || el.localName === 'noscript' || el.localName === 'template') {
        return el.localName === 'html' ? undefined : undefined;
      }
      if (styled >= maxNodes) { truncated.push('nodes'); return false; }
      var cs;
      try { cs = pd.computed(el); } catch (e) { return; }
      if (!visible(el, cs, opts)) return;
      styled++;
      var rect = opts.ignoreLayout ? { x: 0, y: 0, width: 0, height: 0 } : el.getBoundingClientRect();
      var text = hasDirectText(el);
      if (text) {
        bump(colors.text, colorHex(cs.color), el);
        var fam = family(cs.fontFamily);
        var size = pxNum(cs.fontSize);
        bump(tokens.font_family, fam, el);
        if (size !== null) bump(tokens.font_size, pxToken(size), el);
        bump(tokens.font_weight, weight(cs.fontWeight), el);
        var lh = pxNum(cs.lineHeight);
        bump(tokens.text_style, fam + ' ' + (size !== null ? pxToken(size) : '?') + '/' + (lh !== null ? pxToken(lh) : 'normal') + ' ' + weight(cs.fontWeight), el);
      }
      bump(colors.background, colorHex(cs.backgroundColor), el);
      for (var bi = 0; bi < 4; bi++) {
        var bw = pxNum(cs['border' + SIDES[bi] + 'Width']);
        var bs = cs['border' + SIDES[bi] + 'Style'];
        if (bw > 0 && bs && bs !== 'none' && bs !== 'hidden') bump(colors.border, colorHex(cs['border' + SIDES[bi] + 'Color']), el);
      }
      ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'rowGap', 'columnGap'].forEach(function(p) {
        var n = pxNum(cs[p]);
        if (n !== null && n > 0) bump(tokens.spacing, pxToken(n), el);
      });
      corners(cs).forEach(function(r) {
        var rn = pxNum(r);
        if (rn !== null ? rn > 0 : (r && r !== '0px' && /%$/.test(r))) bump(tokens.radius, r, el);
      });
      if (cs.boxShadow && cs.boxShadow !== 'none') bump(tokens.shadow, cs.boxShadow.slice(0, 160), el);

      var kind = kindOf(el, cs, rect, vw, vh, opts);
      if (!kind) return;
      var fam2 = fnv(kind + '|' + structure(el, kind, cs));
      var st = styleOf(cs);
      var height = opts.ignoreLayout ? 0 : Math.round(rect.height / 2) * 2;
      var vkey = fam2 + '|' + st.bg + '|' + st.color + '|' + st.border + '|' + st.radius + '|' + st.padding + '|' + st.font + '|' + st.shadow + '|' + (kind === 'button' || kind === 'input' || kind === 'badge' ? height : '');
      var fp = fnv(vkey);
      var c = comps[fp];
      if (!c) {
        variantsSeen++;
        if (compOrder.length >= MAX_COMPONENTS * 4) { truncated.push('components'); return; }
        c = comps[fp] = { fp: fp, family: fam2, kind: kind, name: nameOf(el, kind), style: st, n: 0, el: el,
          rect: opts.ignoreLayout ? null : { x: Math.round(rect.left + sx), y: Math.round(rect.top + sy), w: Math.round(rect.width), h: Math.round(rect.height) } };
        compOrder.push(fp);
      }
      c.n++;
    });

    // Most-used variants first; a page keeps MAX_COMPONENTS.
    compOrder.sort(function(a, b) { return comps[b].n - comps[a].n; });
    if (compOrder.length > MAX_COMPONENTS) { truncated.push('components'); compOrder.length = MAX_COMPONENTS; }
    var components = compOrder.map(function(fp) {
      var c = comps[fp];
      return { fp: c.fp, family: c.family, kind: c.kind, name: c.name, style: c.style, n: c.n, sel: selectorOf(c.el), rect: c.rect };
    });

    var outTokens = {};
    var finish = function(map) {
      var out = {};
      Object.keys(map).forEach(function(k) {
        out[k] = { n: map[k].n, ex: map[k].ex.map(selectorOf).filter(Boolean) };
      });
      return out;
    };
    outTokens.color_text = finish(colors.text);
    outTokens.color_background = finish(colors.background);
    outTokens.color_border = finish(colors.border);
    Object.keys(tokens).forEach(function(k) { outTokens[k] = finish(tokens[k]); });

    var links = [];
    var linksTotal = 0;
    var seen = {};
    var anchors = pd.queryAll('a[href]');
    var origin = '';
    try { origin = win.location.origin; } catch (e) { origin = ''; }
    var linksUnsafe = 0;
    for (var i = 0; i < anchors.length; i++) {
      var u;
      var a = anchors[i];
      // A link that says it is not a plain page load (Rails/Laravel
      // data-method, a download) is never followed.
      var dm = (a.getAttribute('data-method') || '').toLowerCase();
      if ((dm && dm !== 'get') || a.hasAttribute('download')) { linksUnsafe++; continue; }
      try { u = new URL(a.getAttribute('href'), win.location.href); } catch (e) { continue; }
      if (u.origin !== origin || (u.protocol !== 'http:' && u.protocol !== 'https:')) continue;
      u.searchParams.delete('__devtool_frame');
      var p = u.pathname + u.search;
      if (seen[p]) continue;
      seen[p] = true;
      linksTotal++;
      if (links.length >= MAX_LINKS) { truncated.push('links'); continue; }
      links.push(p.slice(0, 512));
    }

    var vars = {};
    try {
      var declared = pd.customProperties();
      var rootCS = pd.computed(pd.html());
      var names = Object.keys(declared).slice(0, MAX_VARS);
      names.forEach(function(name) {
        var v = (rootCS.getPropertyValue(name) || declared[name] || '').trim();
        if (v && v.length <= 64) vars[name.slice(0, 64)] = v;
      });
    } catch (e) { /* cross-origin sheets */ }

    var path = '';
    // The content frame's URL carries agnt's frame marker; it is not the app's.
    try {
      var here = new URL(win.location.href);
      here.searchParams.delete('__devtool_frame');
      path = here.pathname + here.search;
    } catch (e) { path = ''; }
    return {
      v: 1,
      url: path.slice(0, 2048),
      title: (doc.title || '').slice(0, 120),
      w: vw, h: vh,
      doc_h: Math.round((doc.documentElement && doc.documentElement.scrollHeight) || 0),
      nodes: styled,
      // Every element of the page (agnt's excluded), styled or not: the
      // denominator of a "read N of M elements" note.
      elements_total: pd.queryAll('*').length,
      components_total: variantsSeen,
      links_total: linksTotal,
      links_unsafe: linksUnsafe,
      unparsed_colors: Object.keys(unparsed).length,
      status: docStatus(win),
      truncated: truncated.filter(function(x, i, a) { return a.indexOf(x) === i; }),
      tokens: outTokens,
      vars: vars,
      components: components,
      links: links
    };
  }

  // docStatus is the HTTP status the page's document was served with
  // (Navigation Timing responseStatus), or 0 when the engine does not say.
  function docStatus(win) {
    try {
      var nav = win.performance.getEntriesByType('navigation')[0];
      return (nav && nav.responseStatus) || 0;
    } catch (e) { return 0; }
  }

  // settle resolves once the page document has loaded, its web fonts are in,
  // and the DOM has been quiet for quietMs (default 400), or after maxMs
  // (default 5000) whatever happens. It answers {settled: "high"|"low", ms}.
  function settle(opts) {
    opts = opts || {};
    var quietMs = opts.quietMs || 400, maxMs = opts.maxMs || 5000;
    var t0 = Date.now();
    return new Promise(function(resolve) {
      var pd = pageDom();
      var done = false, last = Date.now(), obs = null;
      var finish = function(level) {
        if (done) return;
        done = true;
        if (obs) obs.disconnect();
        resolve({ settled: level, ms: Date.now() - t0 });
      };
      var tick = function() {
        if (done) return;
        var doc = pd.doc();
        if (Date.now() - t0 >= maxMs) { finish('low'); return; }
        if (doc.readyState === 'complete' && doc.body) {
          if (!obs && typeof MutationObserver === 'function') {
            obs = new MutationObserver(function() { last = Date.now(); });
            obs.observe(doc.body, { childList: true, subtree: true, attributes: true, characterData: true });
            last = Date.now();
          }
          var fontsReady = !doc.fonts || doc.fonts.status === 'loaded';
          if (fontsReady && Date.now() - last >= quietMs) { finish('high'); return; }
        }
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  function settleAndExtract(opts) {
    return settle(opts).then(function(s) {
      var obs = extract(opts);
      obs.settle = s.settled;
      obs.settle_ms = s.ms;
      return obs;
    });
  }

  // shotRect scrolls a component into view and returns its viewport rect for
  // a screenshot clip, clamped to the viewport, or null when it is gone or
  // hidden. The crawl calls it once per new component variant.
  // shotRectPainted is shotRect after two animation frames, so the scroll
  // has painted before the crawl captures it.
  function shotRectPainted(sel) {
    var r = shotRect(sel);
    if (!r) return Promise.resolve(null);
    var win = pageDom().win();
    var raf = win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : function(f) { return setTimeout(f, 16); };
    return new Promise(function(resolve) {
      raf(function() { raf(function() { resolve(shotRect(sel)); }); });
    });
  }

  function shotRect(sel) {
    var pd = pageDom();
    var el = sel ? pd.query(sel) : null;
    if (!el) return null;
    try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* old engine */ }
    var r = el.getBoundingClientRect();
    var win = pd.win();
    var x = Math.max(0, r.left), y = Math.max(0, r.top);
    var w = Math.min(r.right, win.innerWidth) - x, h = Math.min(r.bottom, win.innerHeight) - y;
    if (w < 2 || h < 2) return null;
    return { x: x, y: y, w: w, h: h, clipped: w < r.width - 1 || h < r.height - 1 };
  }

  window.__devtool_designlib = {
    version: 1,
    extract: extract,
    settle: settle,
    settleAndExtract: settleAndExtract,
    shotRect: shotRect,
    shotRectPainted: shotRectPainted,
    _colorHex: colorHex
  };
})();
