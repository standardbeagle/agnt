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
  var MAX_FONTS = 60;
  var MAX_OWNERS = 8;
  var MAX_READING = 480 * 1024; // of one walk reading; agnt refuses one over 512 KB
  var SLICE_MS = 12; // a walk reads the page a person is using: never longer at once
  var MAX_LINKS = 1000;
  var MAX_VARS = 400;
  var MAX_EXAMPLES = 2;
  var MAX_DISCLOSURES = 5;
  var MAX_BOXES = 200;
  var SNAP_NODES = 400, SNAP_HTML = 48 * 1024, SNAP_CSS = 96 * 1024;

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
      // A colour with a zero alpha in any notation is transparent.
      if (/\/\s*0(?:\.0+)?%?\s*\)$/.test(v) || /,\s*0(?:\.0+)?\s*\)$/.test(v)) return '';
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
  // drawn reports whether a border side shows: a width, a style, a colour
  // that is not transparent.
  function drawn(cs, i) {
    var w = pxNum(cs['border' + SIDES[i] + 'Width']);
    var st = cs['border' + SIDES[i] + 'Style'];
    return w > 0 && st && st !== 'none' && st !== 'hidden' && !!colorHex(cs['border' + SIDES[i] + 'Color']);
  }

  function borderOf(cs) {
    for (var i = 0; i < 4; i++) {
      if (drawn(cs, i)) {
        return { w: pxNum(cs['border' + SIDES[i] + 'Width']), style: cs['border' + SIDES[i] + 'Style'], color: colorHex(cs['border' + SIDES[i] + 'Color']), side: i };
      }
    }
    return null;
  }

  // bordersAll describes every drawn side, for a component's style.
  function bordersAll(cs) {
    var parts = [];
    var count = 0;
    for (var i = 0; i < 4; i++) {
      if (drawn(cs, i)) {
        count++;
        parts.push(SIDES[i].toLowerCase() + ' ' + pxToken(pxNum(cs['border' + SIDES[i] + 'Width'])) + ' ' + cs['border' + SIDES[i] + 'Style'] + ' ' + colorHex(cs['border' + SIDES[i] + 'Color']));
      }
    }
    if (count === 4) {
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

  // --- fonts as drawn ---------------------------------------------------------
  //
  // The computed font-family is what the CSS asks for. Which of its families
  // this browser draws is measured: naming a family the browser has changes the
  // width of a probe text set over a generic one.

  var FONT_PROBE = 'mmmMMMwwwlliI10 Rag';
  var GENERIC_FONT = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji|fangsong|inherit|initial|unset)$/i;

  function fontList(list) {
    var out = [];
    String(list || '').replace(/"([^"]*)"|'([^']*)'|([^,"']+)/g, function(m, d, s, bare) {
      var n = (d !== undefined ? d : s !== undefined ? s : bare).trim();
      if (n) out.push(n.slice(0, 60));
      return m;
    });
    return out;
  }

  // fontReader answers, for a computed style, {asked, drawn, how, missing}:
  // the first family declared, the one drawn, and the families asked for before
  // it that are not there. how is "measured", "generic" (the list ran down to
  // a generic family), "default" (it ran out) or "unknown": no canvas, or a face
  // is not loaded, which is not a fallback.
  function fontReader(doc) {
    var cache = Object.create(null), ctx;

    function width(font) {
      if (ctx === undefined) {
        try { ctx = doc.createElement('canvas').getContext('2d') || null; } catch (e) { ctx = null; }
      }
      if (!ctx || !ctx.measureText) return null;
      ctx.font = font;
      return ctx.measureText(FONT_PROBE).width;
    }

    // pending: a face of this name is not loaded. Measuring with it would make
    // the browser fetch it. A family with a failed face is a fallback, not pending.
    function pending(name, font) {
      var waits = false, failed = false, loaded = false;
      if (!doc.fonts || !doc.fonts.forEach) return false;
      doc.fonts.forEach(function(f) {
        if (String(f.family).replace(/["']/g, '').toLowerCase() !== name.toLowerCase()) return;
        if (f.status === 'error') failed = true;
        else if (f.status === 'loaded') loaded = true;
        else waits = true;
      });
      if (!waits || failed) return false;
      if (!loaded || !doc.fonts.check) return true;
      try { return !doc.fonts.check(font, FONT_PROBE); } catch (e) { return true; }
    }

    // null: cannot tell.
    function has(name, pre) {
      var key = 'H|' + pre + name;
      if (key in cache) return cache[key];
      var q = '"' + name.replace(/["\\]/g, '') + '"';
      if (pending(name, pre + q)) return (cache[key] = null);
      var mono = width(pre + 'monospace'), v = null;
      if (mono !== null) {
        v = width(pre + q + ', monospace') !== mono || width(pre + q + ', serif') !== width(pre + 'serif');
      }
      return (cache[key] = v);
    }

    return function(cs) {
      var pre = (cs.fontStyle === 'italic' ? 'italic' : 'normal') + ' ' + (cs.fontWeight || '400') + ' 72px ';
      var key = 'R|' + pre + cs.fontFamily;
      if (cache[key]) return cache[key];
      var list = fontList(cs.fontFamily), missing = [], drawn = '', how = '';
      for (var i = 0; i < list.length && !how; i++) {
        if (GENERIC_FONT.test(list[i])) { drawn = list[i].toLowerCase(); how = 'generic'; break; }
        var v = has(list[i], pre);
        if (v === null) { how = 'unknown'; missing = []; }
        else if (v) { drawn = list[i]; how = 'measured'; }
        else missing.push(list[i]);
      }
      if (!how) how = list.length ? 'default' : 'unknown';
      return (cache[key] = { asked: list[0] || '', drawn: drawn, how: how, missing: missing.slice(0, 8) });
    };
  }

  // bump counts one element using a value. An element counts once per
  // value however many of its properties use it (four sides of 16px padding
  // is one use), so counts are elements, not declarations.
  function bump(map, key, el, prop) {
    if (!key) return;
    var t = map[key];
    if (!t) { t = map[key] = { n: 0, ex: [], last: null, props: {} }; }
    if (prop) t.props[prop] = true; // which CSS property used the value
    if (el && t.last === el) return;
    t.last = el;
    t.n++;
    if (t.ex.length < MAX_EXAMPLES && el) t.ex.push(el);
  }

  // plainVar is a custom property that is plainly a colour, a length or a
  // gradient, and null for any other: a property can hold any text of the app.
  function plainVar(raw, rem) {
    var entry = { raw: raw.slice(0, 200) };
    if (/^(repeating-)?(linear|radial|conic)-gradient\([^"'<>]*\)$/i.test(raw)) return entry;
    var len = /^(-?[\d.]+)(px|rem)$/.exec(raw);
    if (len) { entry.length = pxToken(parseFloat(len[1]) * (len[2] === 'rem' ? rem : 1)); return entry; }
    if (!supports('color', raw)) return null;
    var hex = colorHex(raw);
    if (hex.charAt(0) !== '#') return null;
    entry.color = hex;
    return entry;
  }

  // bytes is the size agnt counts: it spells < > and & with six bytes.
  function bytes(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      n += c === 60 || c === 62 || c === 38 ? 6 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    }
    return n;
  }

  // fit shortens a reading that is over the limit of one, least useful parts
  // first, and names what went. Without it the whole page would be dropped.
  function fit(obs, max) {
    var note = function(what) { if (obs.truncated.indexOf(what) < 0) obs.truncated.push(what); };
    var over = function() { return bytes(JSON.stringify(obs)) > max; };
    if (!over()) return obs;
    note('selectors');
    Object.keys(obs.tokens).forEach(function(kind) {
      Object.keys(obs.tokens[kind]).forEach(function(v) { obs.tokens[kind][v].ex.length = Math.min(1, obs.tokens[kind][v].ex.length); });
    });
    ['boxes', 'vars', 'components'].forEach(function(part) {
      if (!over()) return;
      note(part);
      if (part === 'vars') { obs.vars = {}; return; }
      while (obs[part].length && over()) obs[part].length = Math.floor(obs[part].length / 2);
    });
    return obs;
  }

  // --- visibility -----------------------------------------------------------

  function inClosedDetails(el) {
    var cur = el;
    while (cur && cur.parentElement) {
      var parent = cur.parentElement;
      if (parent.localName === 'details' && !parent.open) {
        var firstSummary = null;
        for (var c = parent.firstElementChild; c; c = c.nextElementSibling) {
          if (c.localName === 'summary') { firstSummary = c; break; }
        }
        if (cur !== firstSummary) return true;
      }
      cur = parent;
    }
    return false;
  }

  function visible(el, cs, opts) {
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (parseFloat(cs.opacity) === 0) return false;
    if (inClosedDetails(el)) return false;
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

  // layers splits a background-image at its top-level commas.
  function layers(s) {
    var out = [], depth = 0, from = 0, quote = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ',' && depth === 0) { out.push(s.slice(from, i).trim()); from = i + 1; }
    }
    out.push(s.slice(from).trim());
    return out;
  }

  function gradientOf(cs) {
    var bi = cs && cs.backgroundImage;
    if (!bi || bi === 'none') return '';
    bi = ('' + bi).trim();
    // Only the gradients: an image beside one is an address, which can hold a
    // name or a signed query.
    return layers(bi).filter(function(l) { return /^[a-z-]*gradient\(/i.test(l) && !/(?:url|image|image-set|src|element)\(/i.test(l); }).join(', ').slice(0, 300);
  }

  function boxed(cs) {
    var b = borderOf(cs);
    return !!(colorHex(cs.backgroundColor) || gradientOf(cs) || (b && b.color) || (cs.boxShadow && cs.boxShadow !== 'none'));
  }

  // kindOf classifies a candidate, or returns '' for an element that is not a
  // component (layout wrappers, plain text).
  function kindOf(el, cs, rect, vw, vh, opts) {
    var tag = el.localName;
    var role = (el.getAttribute('role') || '').toLowerCase();
    if (tag === 'button' || role === 'button' || (tag === 'input' && /^(submit|button|reset)$/i.test(el.type || ''))) return 'button';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return 'input';
    if (tag === 'a' && el.hasAttribute('href')) {
      // An active navigation item often has a fill only on its own page.
      // Explicit button classes and roles still identify CTA links.
      var buttonClass = /(?:^|\s)(?:btn|button)(?:[-_\s]|$)/i.test(el.className);
      if (buttonClass) return 'button';
      if (el.closest('nav,[role=navigation]') || el.hasAttribute('aria-current') ||
          /(?:^|\s)nav[-_]/i.test(el.className)) return 'link';
      var padded = (pxNum(cs.paddingLeft) || 0) + (pxNum(cs.paddingTop) || 0) > 4;
      return padded && boxed(cs) && (cs.backgroundImage.includes('gradient(') || parseFloat(cs.borderTopWidth) > 0 || /(?:^|[-_])cta\b/i.test(el.className)) ? 'button' : 'link';
    }
    if (SEMANTIC[tag]) return SEMANTIC[tag];
    if (role === 'navigation') return 'nav';
    if (role === 'dialog') return 'dialog';
    if (tag === 'body' || tag === 'html' || tag === 'main') return '';
    // Table parts are the table's, not components of their own.
    if (/^(?:td|th|tr|thead|tbody|tfoot|caption|col|colgroup)$/.test(tag)) return '';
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
    for (var i = 0; i < 4; i++) sides += drawn(cs, i) ? '1' : '0';
    return (colorHex(cs.backgroundColor) || gradientOf(cs) ? 'bg' : '') + '|' + sides + '|' + (cs.boxShadow && cs.boxShadow !== 'none' ? 'sh' : '') +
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
      bg_image: gradientOf(cs),
      color: colorHex(cs.color),
      border: bordersAll(cs),
      radius: radiusOf(cs),
      padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(function(v) { var n = pxNum(v); return n === null ? '0px' : pxToken(n); }).join(' '),
      font: family(cs.fontFamily) + ' ' + (pxNum(cs.fontSize) !== null ? pxToken(pxNum(cs.fontSize)) : '') + ' ' + weight(cs.fontWeight),
      shadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 120) : ''
    };
  }

  function styleFor(sel) {
    if (!sel) return null;
    var pd = pageDom();
    var el = pd.query(sel);
    if (!el) return null;
    try { return styleOf(pd.computed(el)); } catch (e) { return null; }
  }

  // nameOf picks a readable name from the element's own classes: the longest
  // class that reads like a component name (not a utility or a hash).
  // UTILITY matches utility-class names (Tailwind, Bootstrap helpers): they
  // describe a style, not a component.
  var UTILITY = /^(?:-?(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min|max|flex|grid|gap|space|divide|text|font|leading|tracking|bg|from|via|to|border|rounded|shadow|ring|outline|items|justify|content|self|place|col|row|order|z|top|left|right|bottom|inset|overflow|whitespace|break|truncate|transition|duration|ease|delay|animate|opacity|cursor|select|pointer|sr|not|d|align|float|clear|object|aspect|fill|stroke|underline|uppercase|lowercase|capitalize|italic|antialiased|visible|invisible|static|fixed|absolute|relative|sticky|hidden|block|inline|table|contents|list|decoration|indent|backdrop|blur|filter|transform|scale|rotate|translate|skew|origin|appearance|resize|snap|scroll|touch|will|container|columns|basis|grow|shrink|position|display|mw|mh|vw|vh|fs|fw|lh|ms|me|ps|pe|rounded|lg|md|sm|xl)(?:-|$))/;

  // componentName is the component a class names: the BEM block of
  // "card card--featured" is card, of "card__title" card__title.
  function componentName(c) {
    return c.replace(/--[a-z0-9-]+$/i, '');
  }

  // nameOf picks a readable name: data-component, else a data-testid with
  // its per-item number removed (product-card-17 is product-card), else a
  // class that reads like a component name (not a utility, not a hash).
  // A walk does not use the test id: on a signed-in page it can name a person.
  function nameOf(el, kind, walk) {
    var given = (el.getAttribute('data-component') || (walk ? '' : el.getAttribute('data-testid')) || '').trim().toLowerCase();
    given = given.replace(/[-_](?:\d+|[0-9a-f]{6,})$/, '');
    if (given && /^[a-z][\w-]{1,39}$/.test(given)) return given;
    // The most specific (longest) such class names it: "btn btn-primary" is
    // btn-primary; a BEM modifier names its block ("card card--featured" is
    // card).
    var best = '';
    var list = (el.getAttribute('class') || '').split(/\s+/);
    for (var i = 0; i < list.length; i++) {
      var c = list[i].toLowerCase();
      if (c.indexOf(':') >= 0 || !/^[a-z][a-z0-9]*(?:[-_]{1,2}[a-z0-9]+)*$/.test(c)) continue; // variants, hashes, arbitrary values
      if (c.length < 3 || c.length > 40 || /\d{3,}/.test(c) || UTILITY.test(c)) continue;
      c = componentName(c);
      if (c.length > best.length) best = c;
    }
    return best || kind;
  }

  // supports asks the engine whether value is valid for prop; without
  // CSS.supports (jsdom) a colour must look like one and a length must be
  // a number with a unit.
  function supports(prop, value) {
    if (!value) return false;
    try {
      if (window.CSS && typeof window.CSS.supports === 'function') return window.CSS.supports(prop, value);
    } catch (e) { /* fall through */ }
    if (prop === 'color') return /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\(|oklab\(|lab\(|lch\(|color\(|[a-z]+$)/i.test(value);
    return /^-?[\d.]+(px|rem|em|%|vh|vw|ch)$/.test(value);
  }

  function varUseKind(prop) {
    var p = ('' + (prop || '')).trim().toLowerCase();
    if (!p || p.indexOf('--') === 0) return '';
    if (p === 'color') return 'color';
    if (p === 'background' || p === 'background-color') return 'background';
    if (/^border(?:-[a-z]+)*-radius$/.test(p)) return 'radius';
    if (p === 'border' || p === 'outline-color' || /^border(?:-[a-z]+)*-color$/.test(p) ||
        /^border-(?:top|right|bottom|left|inline|block)$/.test(p)) return 'border';
    if (/^(?:padding|margin|inset)(?:-|$)/.test(p) || p === 'gap' || p === 'row-gap' || p === 'column-gap' ||
        p === 'top' || p === 'left' || p === 'right' || p === 'bottom') return 'spacing';
    if (p === 'font-size') return 'font_size';
    if (p === 'box-shadow') return 'shadow';
    return '';
  }

  function collectVarUses(pd) {
    var uses = {};
    var record = function(prop, val) {
      if (!val || val.indexOf('var(') < 0) return;
      var kind = varUseKind(prop);
      if (!kind) return;
      var re = /var\(\s*(--[A-Za-z0-9_-]+)\s*[,)]/g;
      var m;
      while ((m = re.exec(val)) !== null) {
        var vn = m[1];
        if (!uses[vn]) uses[vn] = {};
        uses[vn][kind] = true;
      }
    };
    var scanStyle = function(st) {
      if (!st) return;
      for (var i = 0; i < st.length; i++) {
        var prop = st[i];
        record(prop, st.getPropertyValue(prop));
      }
      var raw = st.cssText;
      if (raw && raw.indexOf('var(') >= 0) {
        var decls = raw.split(';');
        for (var j = 0; j < decls.length; j++) {
          var d = decls[j];
          var idx = d.indexOf(':');
          if (idx <= 0) continue;
          record(d.slice(0, idx), d.slice(idx + 1));
        }
      }
    };
    var visit = function(rules) {
      if (!rules) return;
      for (var r = 0; r < rules.length; r++) {
        var rule = rules[r];
        if (rule.style) scanStyle(rule.style);
        if (rule.cssRules) {
          try { visit(rule.cssRules); } catch (e) { /* skip */ }
        }
      }
    };
    try { visit(pd.cssRules()); } catch (e) { /* ignore */ }
    return uses;
  }

  // --- spacing, compared like with like ---------------------------------------
  //
  // The spacing tokens above say which lengths a page uses; they cannot say
  // that one .card has 20px where every other .card has 24px. spacingBox
  // records an element's ten spacing values under the selectors that name its
  // kind, so the library can compare each kind with itself across pages.

  // Tailwind-style spacing classes: left out of a utility-only element's kind,
  // because they are the thing being compared.
  var SPACE_UTILITY = /^(?:[a-z0-9-]+:)*!?-?(?:[pm][trblxyse]?|gap(?:-[xy])?|space-[xy])-/;
  // A size or density class is a named variant: .btn-sm is meant to differ.
  var MODIFIER = /(?:--[\w-]+|[-_](?:xs|sm|md|lg|xl|xxl|\dxl|small|large|mini|tiny|compact|dense|wide|narrow|block|full|tight|loose|icon))$/i;

  function cssIdent(s) {
    try { if (window.CSS && window.CSS.escape) return window.CSS.escape(s); } catch (e) { /* fall through */ }
    return s.replace(/[^\w-]/g, function(c) { return '\\' + c; });
  }

  // A class named like a utility ("grid") names a kind after all when the
  // site's own .grid rule sets spacing: Tailwind's only sets display.
  function spacingClasses(rules, out) {
    for (var i = 0; i < (rules ? rules.length : 0); i++) {
      var r = rules[i];
      if (r.selectorText && r.style) {
        if (!/(?:^|[;\s])(?:padding|margin|gap|row-gap|column-gap|grid-gap)(?:-[a-z-]+)?\s*:/.test(r.style.cssText)) continue;
        r.selectorText.split(',').forEach(function(s) {
          var m = /^\.([A-Za-z_][\w-]*)$/.exec(s.trim());
          if (m && UTILITY.test(m[1]) && !SPACE_UTILITY.test(m[1])) out[m[1]] = true;
        });
      } else if (r.cssRules) spacingClasses(r.cssRules, out);
    }
    return out;
  }
  var ownNames = {}; // spacingClasses of the page being read

  // kindClasses splits an element's classes into the ones that name a kind
  // and the ones that name a variant of it.
  function kindClasses(el) {
    var out = { kinds: [], mods: [] };
    (el.getAttribute('class') || '').split(/\s+/).forEach(function(c) {
      if (!/^[A-Za-z_][\w-]{1,59}$/.test(c) || (UTILITY.test(c) && !ownNames[c])) return;
      if (/^(?:is|has|js)-/.test(c)) return; // a state or a script hook
      (MODIFIER.test(c) ? out.mods : out.kinds).push(c);
    });
    return out;
  }

  // boxKinds names what an element is, as selectors: its own classes; else
  // its utility classes without the spacing ones; else its tag inside the
  // nearest element that has a class.
  function boxKinds(el) {
    var own = kindClasses(el);
    var comp = (el.getAttribute('data-component') || '').trim();
    var keys = own.kinds.concat(own.mods).map(function(c) { return '.' + cssIdent(c); });
    if (/^[\w-]{1,40}$/.test(comp)) keys.push('[data-component="' + comp + '"]');
    if (keys.length) return { keys: keys.slice(0, 6), mods: own.mods };
    var util = (el.getAttribute('class') || '').split(/\s+/).filter(function(c) { return c && !SPACE_UTILITY.test(c) && !/\[[^\]]*["'(]|content-\[/.test(c); }); // an arbitrary value can hold text or an address
    if (util.length >= 2 && util.length <= 20) {
      var key = el.localName + util.sort().map(function(c) { return '.' + cssIdent(c); }).join('');
      if (key.length <= 200) return { keys: [key], mods: [] };
    }
    for (var up = el.parentElement, depth = 0; up && depth < 12; up = up.parentElement, depth++) {
      var c = kindClasses(up);
      if (c.kinds.length) {
        return { keys: c.kinds.slice(0, 4).map(function(k) { return '.' + cssIdent(k) + ' ' + el.localName; }), mods: c.mods };
      }
    }
    return { keys: [], mods: [] };
  }

  var BOX_PROPS = ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft', 'rowGap', 'columnGap'];
  function kebab(p) { return p.replace(/[A-Z]/g, function(m) { return '-' + m.toLowerCase(); }); }

  // boxValues reads the ten lengths. '-' marks one that says nothing about
  // spacing: auto margins and percentages (layout decides them), a gap on
  // something that lays out no children, and the zero a :first-child or
  // :last-child reset leaves at the end of a stack.
  function boxValues(el, cs) {
    var typed = null;
    try { typed = el.computedStyleMap ? el.computedStyleMap() : null; } catch (e) { typed = null; }
    var lays = /flex|grid/.test(cs.display);
    return BOX_PROPS.map(function(p, i) {
      if (i >= 8) {
        if (!lays) return '-';
        return cs[p] === 'normal' || !cs[p] ? '0px' : (pxNum(cs[p]) === null ? '-' : pxToken(pxNum(cs[p])));
      }
      if (typed) {
        var v;
        try { v = typed.get(kebab(p)); } catch (e) { v = null; }
        if (v && (v.value === 'auto' || v.unit === 'percent' || /%/.test('' + v))) return '-';
      }
      var n = pxNum(cs[p]);
      if (n === null) n = cs[p] === '0' || !cs[p] ? 0 : NaN;
      if (isNaN(n)) return '-';
      if (n === 0 && ((i === 4 && !el.previousElementSibling) || (i === 6 && !el.nextElementSibling))) return '-';
      return pxToken(n);
    });
  }

  function recordBox(boxes, el, cs) {
    if (el.namespaceURI && el.namespaceURI.indexOf('svg') >= 0) return;
    if (/^(?:html|body|br|wbr|option|optgroup|col|colgroup|source|track)$/.test(el.localName)) return;
    var kind = boxKinds(el);
    if (!kind.keys.length) return;
    var values = boxValues(el, cs);
    if (values.every(function(v) { return v === '-'; })) return;
    var fs = pxNum(cs.fontSize) || 0;
    var id = kind.keys.join(',') + '|' + kind.mods.join(',') + '|' + values.join(' ') + '|' + fs;
    var b = boxes[id];
    if (!b) b = boxes[id] = { k: kind.keys, m: kind.mods, v: values, fs: fs, n: 0, el: el };
    b.n++;
  }

  // --- snapshots ---------------------------------------------------------------

  var KEEP_CONDITION = /^(?:CSSContainerRule|CSSSupportsRule|CSSLayerBlockRule|CSSScopeRule|CSSStartingStyleRule)$/;

  function absolute(url, base) {
    try {
      var u = new URL(url, base);
      if (u.protocol === 'data:') return url;
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.origin === pageDom().win().location.origin ? u.pathname + u.search : u.href;
    } catch (e) { return ''; }
  }

  function absoluteURLs(css, base) {
    return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/g, function(all, a, b, c) {
      var u = (a || b || c || '').trim();
      return u && u.charAt(0) !== '#' ? 'url("' + absolute(u, base).replace(/"/g, '%22') + '")' : all;
    });
  }

  // usedCSS serialises the rules that touch the given elements, in cascade
  // order. Media queries are answered now, as the crawl's browser answers
  // them, so the copy looks the same in a dark or narrow window.
  function usedCSS(nodes, notes) {
    var pd = pageDom(), win = pd.win();
    function hits(selector) {
      var plain = selector.replace(/::?(?:before|after|placeholder|marker|selection|first-line|first-letter|hover|focus-visible|focus-within|focus|active|visited|link|backdrop|file-selector-button|-webkit-[\w-]+|-moz-[\w-]+)(?:\([^)]*\))?/g, '');
      plain = plain.split(',').map(function(p) { p = p.trim(); return !p || /[>+~]$/.test(p) ? p + '*' : p; }).join(',');
      for (var i = 0; i < nodes.length; i++) {
        try { if (nodes[i].matches(plain)) return true; } catch (e) { return true; } // cannot tell: keep it
      }
      return false;
    }
    function list(rules, base) {
      var out = '';
      for (var i = 0; i < (rules ? rules.length : 0); i++) {
        var r = rules[i], type = (r.constructor && r.constructor.name) || '', text = '';
        if (r.styleSheet) {
          try { text = (!r.media || !r.media.mediaText || win.matchMedia(r.media.mediaText).matches) ? list(r.styleSheet.cssRules, r.styleSheet.href || base) : ''; }
          catch (e) { notes.push('css'); }
        } else if (r.selectorText !== undefined && r.style) {
          if (/(^|,\s*)(?::root|html|body)\b/i.test(r.selectorText) || hits(r.selectorText)) text = r.cssText + '\n';
        } else if (type === 'CSSMediaRule') {
          if (win.matchMedia(r.media.mediaText).matches) text = list(r.cssRules, base);
        } else if (r.cssRules && KEEP_CONDITION.test(type)) {
          var inner = list(r.cssRules, base);
          if (inner) text = r.cssText.slice(0, r.cssText.indexOf('{')) + '{\n' + inner + '}\n';
        } else if (/^(?:CSSFontFaceRule|CSSKeyframesRule|CSSPropertyRule|CSSLayerStatementRule|CSSCounterStyleRule)$/.test(type)) {
          text = r.cssText + '\n';
        }
        out += r.styleSheet ? text : absoluteURLs(text, base);
      }
      return out;
    }
    var css = '', docURL = pd.doc().baseURI;
    pd.styleSheets().concat(Array.from(pd.doc().adoptedStyleSheets || [])).forEach(function(sheet) {
      if (sheet.disabled) return;
      try {
        if (sheet.media && sheet.media.mediaText && !win.matchMedia(sheet.media.mediaText).matches) return;
        css += list(sheet.cssRules, sheet.href || docURL);
      } catch (e) { notes.push('css'); } // another origin's sheet
    });
    if (css.length > SNAP_CSS) css = css.replace(/@font-face\s*\{[^}]*\}\n?/g, function(f) { if (f.length > 2048) { notes.push('fonts'); return ''; } return f; }); // inline fonts first
    if (css.length > SNAP_CSS) { notes.push('rules'); css = css.slice(0, css.lastIndexOf('}\n', SNAP_CSS) + 2); }
    return css;
  }

  var DROP = /^(?:script|noscript|template|iframe|object|embed|link|style|meta|base|frame|portal)$/;

  // What shows, or lays out, in HTML. Any other attribute (data-*, a
  // framework's state, a custom element's) can hold page data or a token, so
  // it is copied only when a rule selects by it and its value is short.
  var SHOWS = /^(?:class|id|style|type|role|dir|lang|hidden|disabled|checked|selected|open|readonly|required|multiple|size|rows|cols|colspan|rowspan|span|align|valign|width|height|src|poster|href|alt|placeholder|wrap|start|reversed|min|max|low|high|optimum|label|border|cellpadding|cellspacing|bgcolor|color|face|nowrap)$/;
  var styledBy = {}; // the attributes this page's rules select by

  function attributesInRules(rules, out) {
    for (var i = 0; i < (rules ? rules.length : 0); i++) {
      if (rules[i].selectorText) rules[i].selectorText.replace(/\[\s*([\w-]+)/g, function(all, name) { out[name.toLowerCase()] = true; return all; });
      if (rules[i].cssRules) attributesInRules(rules[i].cssRules, out);
    }
    return out;
  }

  function copiesAttribute(el, name, value) {
    // A field's value is what was typed, or what a framework mirrors there.
    if (name === 'value') return /^(?:meter|progress|li)$/.test(el.localName) || (el.localName === 'input' && /^(?:submit|reset|button)$/i.test(el.type));
    if (SHOWS.test(name) || (styledBy[name] && value.length <= 64)) return true;
    return !!el.namespaceURI && el.namespaceURI.indexOf('svg') >= 0 && !/^(?:data-|aria-|x-|v-|ng-)/.test(name) && (name.indexOf(':') < 0 || /^x(?:link:href|ml:space)$/.test(name));
  }

  // copyOf clones an element as inert markup: no scripts, handlers, frames,
  // field values or page data in attributes. Text on the page is kept.
  function copyOf(el, deep, state) {
    var out = el.ownerDocument.createElementNS(el.namespaceURI, el.localName);
    for (var i = 0; i < el.attributes.length; i++) {
      var a = el.attributes[i], name = a.name.toLowerCase(), v = a.value;
      if (/^on/.test(name) || /^data-(?:agnt|devtool)/.test(name) || /^(?:srcdoc|nonce|srcset|sizes|action|formaction|autofocus|ping|loading)$/.test(name)) continue;
      if (!copiesAttribute(el, name, v)) continue;
      if (name === 'href' || name === 'xlink:href') { if (v.charAt(0) !== '#') continue; }
      if (name === 'src' || name === 'poster') { v = absolute(el.currentSrc || v, el.baseURI); if (!v) continue; }
      if (name === 'class') v = v.trim().replace(/\s+/g, ' ');
      if (name === 'style') v = absoluteURLs(v, el.baseURI);
      try { out.setAttribute(a.name, v); } catch (e) { /* a name only a parser accepts */ }
    }
    // An <a> without href is not :link, so it says what it was.
    if (el.localName === 'a' && el.hasAttribute('href') && !out.hasAttribute('href')) out.setAttribute('href', '#');
    if (!deep || el.localName === 'textarea') return out;
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        state.bytes += c.nodeValue.length;
        out.appendChild(el.ownerDocument.createTextNode(c.nodeValue));
      } else if (c.nodeType === 1 && !DROP.test(c.localName) && !pageDom().isAgntNode(c)) {
        if (state.nodes.length >= SNAP_NODES || state.bytes > SNAP_HTML) { state.cut = true; break; }
        state.nodes.push(c);
        state.bytes += (c.getAttribute('class') || '').length + 40;
        out.appendChild(copyOf(c, true, state));
      }
    }
    return out;
  }

  // snapshot copies one element with the CSS rules that style it. Its
  // ancestors come along as empty shells that take no part in layout, so
  // descendant selectors and inherited text styles still apply.
  function snapshot(sel) {
    var pd = pageDom(), el = sel ? pd.query(sel) : null;
    if (!el) return null;
    styledBy = attributesInRules(pd.cssRules(), Object.create(null));
    var cs = pd.computed(el), r = el.getBoundingClientRect();
    var state = { nodes: [el], bytes: 0, cut: false }, notes = [];
    var copy = copyOf(el, true, state);
    copy.setAttribute('data-agnt-snap', '');
    var opening = copy.cloneNode(false).outerHTML.replace(/ data-agnt-snap=""/, '').replace(/<\/[\w-]+>$/, '');
    // So that the merged spacing can be drawn over it.
    if (copy.hasAttribute('style')) copy.setAttribute('style', copy.getAttribute('style').replace(/\s*!\s*important/gi, ''));
    var ups = [];
    for (var up = el.parentElement; up && up.localName !== 'body' && up.localName !== 'html'; up = up.parentElement) {
      var shell = copyOf(up, false);
      shell.setAttribute('data-agnt-shell', '');
      shell.appendChild(copy);
      copy = shell;
      ups.push(up);
    }
    var body = pd.doc().body, html = pd.html();
    var css = usedCSS(state.nodes.concat(ups, [body, html]), notes);
    var own = [];
    (function visit(rules) {
      for (var i = 0; i < (rules ? rules.length : 0) && own.length < 60; i++) {
        var rule = rules[i];
        if (rule.selectorText && rule.style) {
          try { if (el.matches(rule.selectorText)) own.push({ sel: rule.selectorText.slice(0, 200), css: rule.style.cssText.slice(0, 1000) }); } catch (e) { /* a pseudo-element */ }
        } else if (rule.cssRules && (!rule.media || pd.win().matchMedia(rule.media.mediaText).matches)) visit(rule.cssRules);
      }
    })(pd.cssRules());
    if (state.cut) notes.push('cut');
    if (own.length >= 60) notes.push('rules');
    var markup = copy.outerHTML;
    if (markup.length > SNAP_HTML * 3) return null;
    var attrs = function(n) { return { 'class': n.getAttribute('class') || '', id: n.id || '', style: n.getAttribute('style') || '' }; };
    // Where the first gap between columns and between rows starts, from the
    // element's corner, so a wide grid can be cropped to show it.
    var gapX = 0, gapY = 0, kids = Array.from(el.children).map(function(k) { return k.getBoundingClientRect(); }).filter(function(k) { return k.width > 0 && k.height > 0; });
    for (var g = 1; g < kids.length; g++) {
      if (!gapX && kids[g].left >= kids[g - 1].right - 0.5) gapX = Math.round(kids[g - 1].right - r.left);
      if (!gapY && kids[g].top >= kids[g - 1].bottom - 0.5) gapY = Math.round(kids[g - 1].bottom - r.top);
    }
    return {
      gap_x: Math.max(0, gapX), gap_y: Math.max(0, gapY),
      html: markup, css: css, tag: opening.slice(0, 400), rules: own, display: cs.display,
      w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100,
      root: attrs(html), body: attrs(body),
      border: ['Top', 'Right', 'Bottom', 'Left'].map(function(s) { return pxNum(cs['border' + s + 'Width']) || 0; }),
      margin: BOX_PROPS.slice(4, 8).map(function(p) { return pxNum(cs[p]) || 0; }),
      padding: BOX_PROPS.slice(0, 4).map(function(p) { return pxNum(cs[p]) || 0; }),
      notes: notes.filter(function(x, i, a) { return a.indexOf(x) === i; })
    };
  }

  // --- extraction -----------------------------------------------------------

  function selectorOf(el, truncated) {
    try {
      var s = window.__devtool_utils.generateSelector(el) || '';
      if (s.length > 300) {
        if (truncated) truncated.push('selectors');
        return s.slice(0, 300);
      }
      return s;
    } catch (e) { return ''; }
  }

  // idsInCSS collects the ids the page's own rules name.
  function idsInCSS(rules, out) {
    for (var i = 0; i < (rules ? rules.length : 0); i++) {
      if (rules[i].selectorText) rules[i].selectorText.replace(/#((?:[\w-]|\\.)+)/g, function(all, id) { out[id] = true; return all; });
      if (rules[i].cssRules) idsInCSS(rules[i].cssRules, out);
    }
    return out;
  }
  var styledIds = {}; // idsInCSS of the page being walked

  // structuralSelector builds a selector from positions, starting at an id the
  // page's CSS names. Other ids, test ids and accessible names can be a
  // person's ("#row-jane-doe") on a page behind a sign-in. " >>> " enters a shadow root or a
  // same-origin frame; resolve follows it.
  function structuralSelector(el, truncated) {
    var pd = pageDom(), utils = window.__devtool_utils;
    var root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
    var parts = [];
    for (var cur = el, i = 0; cur && cur.nodeType === 1 && i < 64; cur = cur.parentElement, i++) {
      var anchor = '';
      if (typeof cur.id === 'string' && cur.id && styledIds[cssIdent(cur.id)] && !utils.isGeneratedId(cur.id)) anchor = '#' + cssIdent(cur.id);
      if (anchor) {
        var hits = [];
        try { hits = root.querySelectorAll(anchor); } catch (e) { hits = []; }
        if (hits.length === 1) { parts.unshift(anchor); break; }
      }
      var n = 1, same = false;
      for (var s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === cur.localName) n++;
      for (var f = cur.nextElementSibling; f && !same; f = f.nextElementSibling) same = f.localName === cur.localName;
      parts.unshift(cssIdent(cur.localName) + (n > 1 || same ? ':nth-of-type(' + n + ')' : ''));
    }
    var sel = parts.join(' > '), host = null;
    if (root && root.nodeType === 11) host = root.host;
    else {
      try { var v = el.ownerDocument.defaultView; host = v && v !== pd.win() ? v.frameElement : null; } catch (e) { host = null; }
    }
    if (host) sel = structuralSelector(host) + ' >>> ' + sel;
    if (sel.length > 300 && truncated) { truncated.push('selectors'); return sel.slice(0, 300); }
    return sel;
  }

  // resolve finds the page element a library selector names, or null.
  function resolve(sel) {
    var pd = pageDom(), root = pd.doc(), el = null;
    var parts = String(sel).split(' >>> ');
    for (var i = 0; i < parts.length; i++) {
      el = pd.query(parts[i], root);
      if (!el) return null;
      try { root = el.shadowRoot || el.contentDocument; } catch (e) { root = null; }
      if (!root && i < parts.length - 1) return null;
    }
    return el;
  }

  // ownSource is the end of a source path: its start names the computer's user.
  function ownSource(src) {
    return src.replace(/\\/g, '/').replace(/^.*?\/(?:home|Users)\/[^\/]+\//, '').split('/').slice(-4).join('/').slice(-200);
  }

  // ownerOf names the framework component that drew el, and its source file
  // where the framework says: React's fiber, Vue 2's __vue__, or a custom
  // element's tag. null when unknown; never a guess from class names.
  function ownerOf(el) {
    // A name a person wrote: a minifier's one or two letters is not one.
    var readable = function(n) { return typeof n === 'string' && n.length > 2 && n.length <= 80; };
    var r = null;
    try { r = window.__devtool_react_component.detect(el); } catch (e) { r = null; }
    if (r) {
      if (!readable(r.componentName)) return null;
      var src = r.source && r.source.fileName ? String(r.source.fileName) + (r.source.lineNumber ? ':' + r.source.lineNumber : '') : '';
      return { name: r.componentName, src: ownSource(src) };
    }
    for (var cur = el, i = 0; cur && i < 256; i++) {
      if (cur.nodeType === 11) { cur = cur.host; continue; }
      if (cur.__vue__) {
        var o = cur.__vue__.$options;
        return o && readable(o.name) ? { name: o.name, src: '' } : null;
      }
      if (cur.localName && cur.localName.indexOf('-') !== -1) return { name: cur.localName.slice(0, 80), src: '' };
      cur = cur.parentNode;
    }
    return null;
  }

  // declaredStates answers {hover, focus}: el's style with what the page's own
  // rules for that state declare. A walk cannot force a state on the person's
  // page, so it reads the rule. Rules apply in sheet order; specificity is not
  // weighed, and a value that does not resolve is left out.
  var STATE_RE = /(^|[^\\]):(hover|focus-visible|focus-within|focus)(?![\w-])/;
  function stateRules(pd) {
    var out = [], left = 20000;
    (function visit(rules, ctx) {
      for (var i = 0; i < (rules ? rules.length : 0); i++) {
        if (--left < 0 || out.length >= 400) return;
        var r = rules[i];
        if (r.media && !pd.win().matchMedia(r.media.mediaText).matches) continue;
        var sel = r.selectorText || '';
        if (sel && ctx) sel = sel.indexOf('&') !== -1 ? sel.replace(/&/g, ':is(' + ctx + ')') : ':is(' + ctx + ') ' + sel;
        sel = sel || ctx;
        if (r.style && r.style.length && STATE_RE.test(sel)) out.push({ sel: sel, style: r.style });
        var kids = null;
        try { kids = r.cssRules; } catch (e) { kids = null; }
        visit(kids, sel);
      }
    })(pd.cssRules(), '');
    return out;
  }
  function declaredStates(el, base, rules) {
    var cs = pageDom().computed(el), out = null;
    var value = function(style, prop) {
      var v = style.getPropertyValue(prop);
      for (var i = 0; i < 5 && /var\(/.test(v); i++) {
        v = v.replace(/var\(\s*(--[\w-]+)\s*(?:,([^()]*))?\)/g, function(m, name, fallback) { return cs.getPropertyValue(name).trim() || (fallback || '').trim(); });
      }
      return /var\(/.test(v) ? '' : v.trim();
    };
    rules.forEach(function(rule) {
      (/[(\[]/.test(rule.sel) ? [rule.sel] : rule.sel.split(',')).forEach(function(part) {
        var m = STATE_RE.exec(part);
        if (!m || m[2] === 'focus-within') return;
        var hit = false;
        try { hit = el.matches(part.replace(new RegExp(STATE_RE.source, 'g'), '$1').trim() || '*'); } catch (e) { hit = false; }
        if (!hit) return;
        var key = m[2] === 'hover' ? 'hover' : 'focus';
        var st = (out && out[key]) || Object.assign({}, base);
        var bg = value(rule.style, 'background-color'), fg = value(rule.style, 'color');
        var bc = value(rule.style, 'border-top-color'), sh = value(rule.style, 'box-shadow');
        if (bg && supports('color', bg)) st.bg = colorHex(bg);
        if (fg && supports('color', fg)) st.color = colorHex(fg) || st.color;
        if (bc && supports('color', bc)) st.border = st.border.replace(/^([\d.]+px [a-z]+ )#[0-9a-f]+$/, function(all, head) { var c = colorHex(bc); return c ? head + c : all; });
        if (sh && supports('box-shadow', sh)) st.shadow = sh === 'none' ? '' : sh.slice(0, 120);
        out = out || {};
        out[key] = st;
      });
    });
    if (!out) return null;
    Object.keys(out).forEach(function(k) { if (JSON.stringify(out[k]) === JSON.stringify(base)) delete out[k]; });
    return Object.keys(out).length ? out : null;
  }

  function extract(opts) {
    opts = opts || {};
    var pd = pageDom();
    var doc = pd.doc();
    var win = pd.win();
    var vw = win.innerWidth || 1280, vh = win.innerHeight || 800;
    var sx = win.scrollX || 0, sy = win.scrollY || 0;
    var maxNodes = opts.maxNodes || MAX_NODES;
    var nameEl = opts.walk ? structuralSelector : selectorOf;

    var colors = { text: {}, background: {}, border: {}, icon: {}, all: {} };
    var tokens = { font_family: {}, text_style: {}, font_size: {}, font_weight: {}, spacing: {}, radius: {}, shadow: {}, gradient: {} };
    var comps = {};
    var compOrder = [];
    var boxes = {};
    var fonts = {}, fontReaders = [];
    // A frame's own document says which fonts it has.
    function readFont(el, cs) {
      var d = el.ownerDocument || doc;
      for (var i = 0; i < fontReaders.length; i++) if (fontReaders[i].doc === d) return fontReaders[i].read(cs);
      fontReaders.push({ doc: d, read: fontReader(d) });
      return fontReaders[fontReaders.length - 1].read(cs);
    }
    styledIds = opts.walk ? idsInCSS(pd.cssRules(), Object.create(null)) : {};
    ownNames = spacingClasses(pageDom().cssRules(), Object.create(null));
    var styled = 0, truncated = [], variantsSeen = 0;
    var seenEls = typeof Set === 'function' ? new Set() : null;
    var knownFPs = {};

    function recordTokens(el, cs) {
      var tag = el.localName;
      var isField = tag === 'input' || tag === 'select' || tag === 'textarea';
      var text = hasDirectText(el);
      if (text || isField) {
        var tc = colorHex(cs.color);
        bump(colors.text, tc, el, 'color');
        bump(colors.all, tc, el);
        var fam = family(cs.fontFamily);
        var size = pxNum(cs.fontSize);
        bump(tokens.font_family, fam, el);
        var font = readFont(el, cs);
        if (font.asked) {
          var fk = JSON.stringify(font);
          if (!fonts[fk]) fonts[fk] = { font: font, n: 0, el: el };
          fonts[fk].n++;
        }
        if (size !== null) bump(tokens.font_size, pxToken(size), el);
        bump(tokens.font_weight, weight(cs.fontWeight), el);
        var lh = pxNum(cs.lineHeight);
        bump(tokens.text_style, fam + ' ' + (size !== null ? pxToken(size) : '?') + '/' + (lh !== null ? pxToken(lh) : 'normal') + ' ' + weight(cs.fontWeight), el, /^h[1-6]$/.test(tag) ? tag : '');
        if (isField && el.getAttribute('placeholder')) {
          try {
            var pcs = pd.computed(el, '::placeholder');
            var pc = colorHex(pcs && pcs.color);
            if (pc && pc !== tc) {
              bump(colors.text, pc, el, 'placeholder-color');
              bump(colors.all, pc, el);
            }
          } catch (e) { /* unsupported pseudo */ }
        }
      }
      if (tag === 'svg') {
        // The browser's own default, a black fill, is not a colour anyone chose.
        var ic = colorHex(cs.stroke) || (cs.fill === 'rgb(0, 0, 0)' ? '' : colorHex(cs.fill));
        bump(colors.icon, ic, el, colorHex(cs.stroke) ? 'stroke' : 'fill');
        bump(colors.all, ic, el);
      }
      var bgc = colorHex(cs.backgroundColor);
      bump(colors.background, bgc, el, 'background-color');
      bump(colors.all, bgc, el);
      var grad = gradientOf(cs);
      if (grad) bump(tokens.gradient, grad, el, 'background-image');
      for (var bi = 0; bi < 4; bi++) {
        if (drawn(cs, bi)) {
          var bc = colorHex(cs['border' + SIDES[bi] + 'Color']);
          bump(colors.border, bc, el, 'border-' + SIDES[bi].toLowerCase() + '-color');
          bump(colors.all, bc, el);
        }
      }
      // Horizontal margins are left out: "margin: 0 auto" computes to
      // whatever centres the box, which is layout, not a spacing token.
      ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'marginTop', 'marginBottom', 'rowGap', 'columnGap'].forEach(function(p) {
        var n = pxNum(cs[p]);
        if (n !== null && n > 0) bump(tokens.spacing, pxToken(n), el, p.replace(/[A-Z]/g, function(m) { return '-' + m.toLowerCase(); }));
      });
      corners(cs).forEach(function(r) {
        var rn = pxNum(r);
        if (rn !== null ? rn > 0 : (r && r !== '0px' && /%$/.test(r))) bump(tokens.radius, r, el, 'border-radius');
      });
      if (cs.boxShadow && cs.boxShadow !== 'none') bump(tokens.shadow, cs.boxShadow.slice(0, 300), el, 'box-shadow');
    }

    function recordComponent(el, cs, rect, openState) {
      var kind = kindOf(el, cs, rect, vw, vh, opts);
      if (!kind) return;
      var fam2 = fnv(kind + '|' + structure(el, kind, cs));
      var st = styleOf(cs);
      var height = opts.ignoreLayout ? 0 : Math.round(rect.height / 2) * 2;
      var vkey = fam2 + '|' + st.bg + '|' + st.bg_image + '|' + st.color + '|' + st.border + '|' + st.radius + '|' + st.padding + '|' + st.font + '|' + st.shadow + '|' + (kind === 'button' || kind === 'input' || kind === 'badge' ? height : '');
      var fp = fnv(vkey);
      if (openState && knownFPs[fp]) return;
      var c = comps[fp];
      if (!c) {
        variantsSeen++;
        c = comps[fp] = { fp: fp, family: fam2, kind: kind, name: nameOf(el, kind, opts.walk), style: st, n: 0, el: el, owners: {},
          state: openState ? 'open' : '',
          rect: opts.ignoreLayout ? null : { x: Math.round(rect.left + sx), y: Math.round(rect.top + sy), w: Math.round(rect.width), h: Math.round(rect.height) } };
        compOrder.push(fp);
      }
      c.n++;
      var owner = ownerOf(el);
      if (owner && (c.owners[owner.name] || Object.keys(c.owners).length < MAX_OWNERS)) {
        c.owners[owner.name] = c.owners[owner.name] || { name: owner.name, src: owner.src, n: 0 };
        c.owners[owner.name].n++;
      }
      if (!openState) knownFPs[fp] = true;
    }

    // visit reads one element. openState: a second pass, after menus were
    // opened, that adds only what the first one did not see.
    // It answers false once the page's element budget is spent.
    function visit(el, openState) {
      if (el === doc.documentElement || el.localName === 'head' || el.localName === 'script' || el.localName === 'style' || el.localName === 'noscript' || el.localName === 'template') return;
      if (styled >= maxNodes) { truncated.push('nodes'); return false; }
      var cs;
      try { cs = pd.computed(el); } catch (e) { return; }
      if (!visible(el, cs, opts)) return;
      if (!openState || !seenEls || !seenEls.has(el)) {
        styled++;
        if (seenEls) seenEls.add(el);
        recordTokens(el, cs);
        recordBox(boxes, el, cs);
      }
      var rect = opts.ignoreLayout ? { x: 0, y: 0, width: 0, height: 0 } : el.getBoundingClientRect();
      recordComponent(el, cs, rect, openState);
    }

    function finalize() {
      // Most-used variants first; a page keeps MAX_COMPONENTS.
      compOrder.sort(function(a, b) { return comps[b].n - comps[a].n; });
      if (compOrder.length > MAX_COMPONENTS) { truncated.push('components'); compOrder.length = MAX_COMPONENTS; }
      var rulesForStates = opts.walk ? stateRules(pd) : [];
      var components = compOrder.map(function(fp) {
        var c = comps[fp];
        var modifiers = Array.from(c.el.classList).filter(function (token) {
          return /^[a-z][\w-]*--[a-z][\w-]*$/i.test(token) && token.length <= 40 && !UTILITY.test(token);
        }).sort().slice(0, 4);
        var out = { fp: c.fp, family: c.family, kind: c.kind, name: c.name, style: c.style, n: c.n, sel: nameEl(c.el, truncated), rect: c.rect };
        if (modifiers.length) out.modifiers = modifiers;
        if (c.state) out.state = c.state;
        var owners = Object.keys(c.owners).map(function(k) { return c.owners[k]; });
        if (owners.length) out.owners = owners.sort(function(a, b) { return b.n - a.n; });
        if (opts.walk && (c.kind === 'button' || c.kind === 'link' || c.kind === 'input')) {
          var states = declaredStates(c.el, c.style, rulesForStates);
          if (states) out.states = states;
        }
        return out;
      });

      var boxList = Object.keys(boxes).map(function(k) { return boxes[k]; });
      var boxesTotal = boxList.length;
      boxList.sort(function(a, b) { return b.n - a.n; });
      if (boxesTotal > MAX_BOXES) { truncated.push('boxes'); boxList.length = MAX_BOXES; }
      var boxesOut = boxList.map(function(b) {
        var out = { k: b.k, v: b.v, fs: b.fs, n: b.n, sel: nameEl(b.el, truncated) };
        if (b.m.length) out.m = b.m.slice(0, 4);
        return out;
      });

      var fontKeys = Object.keys(fonts).sort(function(a, b) { return fonts[b].n - fonts[a].n; });
      if (fontKeys.length > MAX_FONTS) { truncated.push('fonts'); fontKeys.length = MAX_FONTS; }
      var fontsOut = fontKeys.map(function(k) {
        var f = fonts[k].font;
        return { asked: f.asked, drawn: f.drawn, how: f.how, missing: f.missing, n: fonts[k].n, sel: nameEl(fonts[k].el, truncated) };
      });

      var outTokens = {};
      var finish = function(map) {
        var out = {};
        Object.keys(map).forEach(function(k) {
          out[k] = { n: map[k].n, ex: map[k].ex.map(function(el) { return nameEl(el, truncated); }).filter(Boolean), props: Object.keys(map[k].props || {}) };
        });
        return out;
      };
      outTokens.color_text = finish(colors.text);
      outTokens.color_background = finish(colors.background);
      outTokens.color_border = finish(colors.border);
      outTokens.color_icon = finish(colors.icon);
      // color_all counts each element once per colour, whatever its roles: the
      // colour's use count (an element with text and border in one colour is
      // one use).
      outTokens.color_all = finish(colors.all);
      Object.keys(tokens).forEach(function(k) { outTokens[k] = finish(tokens[k]); });

      var links = [];
      var linksTotal = 0;
      var seen = {};
      var anchors = opts.walk ? [] : pd.queryAll('a[href]'); // a walk goes where the person goes
      var origin = '';
      try { origin = win.location.origin; } catch (e) { origin = ''; }
      var linksUnsafe = 0;
      for (var i = 0; i < anchors.length; i++) {
        var u;
        var a = anchors[i];
        // A link that says it is not a plain page load (Rails/Laravel
        // data-method, a download) is never followed.
        var dm = (a.getAttribute('data-method') || a.getAttribute('data-turbo-method') || '').toLowerCase();
        if ((dm && dm !== 'get') || a.hasAttribute('download') ||
            a.hasAttribute('hx-post') || a.hasAttribute('hx-put') || a.hasAttribute('hx-patch') || a.hasAttribute('hx-delete') ||
            a.hasAttribute('data-confirm') || a.hasAttribute('data-turbo-confirm')) { linksUnsafe++; continue; }
        try { u = new URL(a.getAttribute('href'), win.location.href); } catch (e) { continue; }
        if (u.origin !== origin || (u.protocol !== 'http:' && u.protocol !== 'https:')) continue;
        u.searchParams.delete('__devtool_frame');
        var p = u.pathname + u.search;
        if (seen[p]) continue;
        seen[p] = true;
        linksTotal++;
        if (links.length >= MAX_LINKS) { truncated.push('links'); continue; }
        if (p.length > 512) { truncated.push('links'); p = p.slice(0, 512); }
        links.push(p);
      }

      // Each custom property is resolved where the page resolves it (on the
      // root) through a probe element, so "1rem", "hsl(...)" and "oklch(...)"
      // come back as the px and #hex the tokens are keyed by.
      var vars = {}, varsTotal = 0;
      var varUses = collectVarUses(pd);
      try {
        var declared = pd.customProperties();
        var names = Object.keys(declared).sort();
        varsTotal = names.length;
        if (names.length > MAX_VARS) truncated.push('vars');
        if (opts.walk) { // a walk changes nothing in the page, so it uses no probe
          var root = pd.computed(pd.html());
          names.slice(0, MAX_VARS).forEach(function(name) {
            var entry = plainVar(('' + (root.getPropertyValue(name) || '')).trim(), pxNum(root.fontSize) || 16);
            if (!entry) return;
            if (varUses[name]) entry.uses = Object.keys(varUses[name]).sort();
            vars[name.slice(0, 64)] = entry;
          });
          names = [];
        }
        var probe = opts.walk ? null : doc.createElement('span');
        if (probe) {
          probe.setAttribute('data-agnt-ui', '');
          probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:0;height:0';
          (doc.body || doc.documentElement).appendChild(probe);
        }
        names.slice(0, MAX_VARS).forEach(function(name) {
          var raw = ('' + (pd.computed(pd.html()).getPropertyValue(name) || declared[name] || '')).trim();
          var entry = { raw: raw.slice(0, 200) };
          // A var() that is invalid for a property makes it inherit, so only
          // a value that is a colour (or a length) is resolved as one.
          // A reference to another property (var(--x)) is resolved through
          // that property; probing it here would read an inherited colour.
          if (!/var\(/.test(raw) && supports('color', raw)) {
            probe.style.color = 'var(' + name + ')';
            var cc = pd.computed(probe).color;
            // An engine that does not resolve var() in computed values (jsdom)
            // answers the raw value instead.
            var col = colorHex(/var\(/.test(cc) ? raw : cc);
            if (col) entry.color = col;
            probe.style.color = '';
          }
          if (!/var\(/.test(raw) && supports('width', raw)) {
            probe.style.width = 'var(' + name + ')';
            var cw = pd.computed(probe).width;
            var w = pxNum(/var\(/.test(cw) ? raw : cw);
            if (w !== null) entry.length = pxToken(w);
            probe.style.width = '0';
          }
          if (varUses[name]) {
            var uList = Object.keys(varUses[name]).sort();
            if (uList.length) entry.uses = uList;
          }
          vars[name.slice(0, 64)] = entry;
        });
        if (probe) probe.remove();
      } catch (e) { truncated.push('vars'); }

      var path = '';
      // The content frame's URL carries agnt's frame marker; it is not the app's.
      try {
        var here = new URL(win.location.href);
        here.searchParams.delete('__devtool_frame');
        path = opts.walk ? here.pathname + (/^#!?\//.test(here.hash) ? here.hash.split('?')[0] : '') : here.pathname + here.search;
      } catch (e) { path = ''; }
      return {
        v: 1,
        url: path.slice(0, 2048),
        title: opts.walk ? '' : (doc.title || '').slice(0, 120), // it can name a person
        w: vw, h: vh,
        doc_h: Math.round((doc.documentElement && doc.documentElement.scrollHeight) || 0),
        nodes: styled,
        // Every element of the page (agnt's excluded), styled or not: the
        // denominator of a "read N of M elements" note.
        elements_total: pd.queryAll('*').length,
        components_total: variantsSeen,
        links_total: linksTotal,
        links_unsafe: linksUnsafe,
        vars_total: varsTotal,
        unparsed_colors: Object.keys(unparsed).length,
        status: docStatus(win),
        truncated: truncated.filter(function(x, i, a) { return a.indexOf(x) === i; }),
        tokens: outTokens,
        fonts: fontsOut,
        vars: vars,
        components: components,
        boxes: boxesOut,
        boxes_read: true, boxes_total: boxesTotal,
        links: links
      };
    }

    // readWalk reads the page in slices, with the shadow roots and same-origin
    // frames a crawl leaves out, and presses nothing. moving counts elements
    // skipped part-way through a transition: their values are in-between ones
    // nobody designed.
    function readWalk() {
      var stack = [pd.html()], moving = [], skipped = 0;
      try {
        doc.getAnimations().forEach(function(a) {
          var t = a.playState === 'running' && a.effect && a.effect.target && a.effect.getTiming ? a.effect.getTiming() : null;
          if (t && t.iterations !== Infinity) moving.push(a.effect.target);
        });
      } catch (e) { /* no Web Animations */ }
      var now = function() { return win.performance ? win.performance.now() : Date.now(); };
      return new Promise(function(resolve, reject) {
        (function slice() {
          var t0 = now();
          try {
            while (stack.length && now() - t0 < SLICE_MS) {
              var el = stack.pop(), kids = pd.children(el), inner = null;
              for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
              for (var s = el.shadowRoot && el.shadowRoot.lastElementChild; s; s = s.previousElementSibling) stack.push(s);
              if (el.localName === 'iframe') {
                try { inner = el.contentDocument && el.contentDocument.documentElement; } catch (e) { inner = null; }
                if (inner) stack.push(inner); else truncated.push('frames');
              }
              if (el.localName === 'canvas') truncated.push('canvas');
              if (moving.indexOf(el) !== -1) { skipped++; continue; }
              if (visit(el, false) === false) stack.length = 0;
            }
            if (stack.length) { setTimeout(slice, 0); return; }
            if (pd.cssRules().inaccessible) truncated.push('sheets');
            resolve({ obs: fit(finalize(), opts.maxBytes || MAX_READING), moving: skipped });
          } catch (e) { reject(e); }
        })();
      });
    }

    if (opts.walk) return readWalk();
    pd.walk(function(el) { return visit(el, false); });
    if (opts.openMenus !== true) {
      return finalize();
    }

    // Open up to MAX_DISCLOSURES closed disclosures (summary / buttons only,
    // never links), wait for the DOM to settle, record new components with
    // state:"open" and their tokens, then restore.
    var candidates = [];
    var seenTriggers = typeof Set === 'function' ? new Set() : null;
    var isLink = function(el) {
      return !el || el.localName === 'a' || !!(el.closest && el.closest('a[href]'));
    };
    var detailsList = pd.queryAll('details:not([open])');
    for (var di = 0; di < detailsList.length && candidates.length < MAX_DISCLOSURES; di++) {
      var det = detailsList[di];
      var sum = null;
      for (var dc = det.firstElementChild; dc; dc = dc.nextElementSibling) {
        if (dc.localName === 'summary') { sum = dc; break; }
      }
      if (!sum || isLink(sum)) continue;
      try { if (!visible(sum, pd.computed(sum), opts)) continue; } catch (e) { continue; }
      if (seenTriggers) seenTriggers.add(sum);
      candidates.push({ kind: 'details', details: det, trigger: sum });
    }
    if (candidates.length < MAX_DISCLOSURES) {
      var btns = pd.queryAll('[aria-haspopup], [aria-expanded="false"]');
      for (var bi2 = 0; bi2 < btns.length && candidates.length < MAX_DISCLOSURES; bi2++) {
        var b = btns[bi2];
        if (seenTriggers && seenTriggers.has(b)) continue;
        if (isLink(b)) continue;
        var bRole = (b.getAttribute('role') || '').toLowerCase();
        if (b.localName !== 'button' && bRole !== 'button') continue;
        // A button that would submit a form is never pressed: that sends it.
        if (b.localName === 'button' && b.form && (b.getAttribute('type') || 'submit').toLowerCase() === 'submit') continue;
        if (b.getAttribute('aria-expanded') === 'true') continue;
        try { if (!visible(b, pd.computed(b), opts)) continue; } catch (e) { continue; }
        if (seenTriggers) seenTriggers.add(b);
        candidates.push({ kind: 'button', trigger: b });
      }
    }

    if (candidates.length === 0) {
      return Promise.resolve(finalize());
    }

    var opened = [];
    for (var oi = 0; oi < candidates.length; oi++) {
      var item = candidates[oi];
      try {
        item.trigger.click();
        if (item.kind === 'details' && !item.details.open) item.details.open = true;
        opened.push(item);
      } catch (e) { /* skip failing trigger */ }
    }

    function restoreOpened() {
      for (var ri = opened.length - 1; ri >= 0; ri--) {
        var it = opened[ri];
        try {
          if (it.kind === 'details') {
            if (it.details.open) {
              it.trigger.click();
              if (it.details.open) it.details.open = false;
            }
          } else {
            if (it.trigger.getAttribute('aria-expanded') !== 'false') {
              it.trigger.click();
            }
            try {
              it.trigger.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            } catch (e) { /* ignore */ }
          }
        } catch (e) { /* ignore */ }
      }
    }

    return settle({ quietMs: 300, maxMs: 2000 }).then(function() {
      try {
        pd.walk(function(el) { return visit(el, true); });
        return finalize();
      } finally {
        restoreOpened();
      }
    });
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
      return Promise.resolve(extract(opts)).then(function(obs) {
        obs.settle = s.settled;
        obs.settle_ms = s.ms;
        return obs;
      });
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

  // familyAt answers the family fingerprint of the recorded component that
  // holds the element sel names: the element itself or its closest ancestor
  // that reads as a component of one of the known families (extract()'s for
  // this page), fingerprinted as extract() does. null when none does.
  function familyAt(sel, known) {
    var pd = pageDom();
    var el = sel ? pd.query(sel) : null;
    if (!el) return null;
    var win = pd.win();
    var vw = win.innerWidth || 1280, vh = win.innerHeight || 800;
    var want = {};
    (known || []).forEach(function(f) { want[f] = true; });
    for (; el && el.nodeType === 1; el = el.parentElement) {
      var cs;
      try { cs = pd.computed(el); } catch (e) { continue; }
      var kind = kindOf(el, cs, el.getBoundingClientRect(), vw, vh, {});
      if (!kind) continue;
      var fam = fnv(kind + '|' + structure(el, kind, cs));
      if (want[fam]) return fam;
    }
    return null;
  }

  window.__devtool_designlib = {
    version: 1,
    extract: extract, // {walk: true}: a promise of {obs, moving}, see readWalk
    resolve: resolve,
    familyAt: familyAt,
    styleFor: styleFor,
    settle: settle,
    settleAndExtract: settleAndExtract,
    shotRect: shotRect,
    shotRectPainted: shotRectPainted,
    snapshot: snapshot,
    _colorHex: colorHex
  };
})();
