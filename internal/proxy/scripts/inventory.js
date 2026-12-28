// inventory.js: the measuring half of the UI inventory (Pro). Content frame
// only. (This leading comment keeps wrapModule from merging the IIFE into the
// shared bundle scope.)
//
// Idle until the proxy says an inventory is recording (an `inventory_state`
// frame, sent to trusted browsers only). It then measures the page's fonts,
// buttons, links, inputs, headings, surfaces, icons, colours, radii, shadows
// and spacing from computed styles, and sends one `inventory_capture` per
// distinct state of the page. It only reads: no class, attribute, style, focus
// or history change, and no field value.
//
// Design, kinds, thresholds and caps: docs/design/2026-12-14-ui-inventory-pro.md.
// The Go side (internal/uiinventory) validates everything again: what a page
// sends is never trusted.

(function() {
  'use strict';

  var SLICE_MS = 12;
  var MAX_ELEMENTS = 5000;
  var MAX_VARIANTS = 400;
  var MAX_SAMPLES = 5;
  var MAX_TOKENS = 400;
  var MAX_COMPONENTS = 40;
  var MAX_STATE_RULES = 400;
  var MAX_CAPTURES_PER_VIEW = 10;
  var TREE_DEPTH = 4;
  var TREE_NODES = 12;
  var SETTLE_MS = 800;
  var SETTLE_MAX_MS = 3000; // a page that never stops changing is measured anyway
  var FONT_WAIT_MS = 3000;
  var SAME_LIMIT = 3;          // equal results in a row before measuring slows down
  var SAME_WAIT_MS = 10000;
  var MAX_BYTES = 240 * 1024;  // the proxy drops a capture over 256 KB
  var ICON_MAX = 48;
  var SURFACE_MIN_W = 80;
  var SURFACE_MIN_H = 40;
  var BUTTON_PAD = 6;

  var page = window.__devtool_page;
  var core = window.__devtool_core;
  if (!page || !core) return;

  function now() { return window.performance && performance.now ? performance.now() : Date.now(); }

  // ---------------------------------------------------------------------------
  // Value helpers
  // ---------------------------------------------------------------------------

  // color normalises any computed colour to rgb()/rgba(), '' when transparent.
  function color(v) {
    if (!v || v === 'none' || v === 'transparent') return '';
    var t = window.__devtoolTokens;
    var c = t && t.parseColor ? t.parseColor(v) : null;
    if (!c) return /^[#a-z0-9(),.%\/ -]{1,80}$/i.test(v) ? v : '';
    if (c.a === 0) return '';
    var a = Math.round(c.a * 1000) / 1000;
    return a >= 1 ? 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')' : 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + a + ')';
  }

  // px rounds every length in a value to two decimals.
  function px(v) {
    return String(v || '').replace(/-?\d*\.\d+/g, function(n) { return String(Math.round(parseFloat(n) * 100) / 100); });
  }

  // sides folds four values to the CSS shorthand.
  function sides(t, r, b, l) {
    if (t === r && r === b && b === l) return t;
    if (t === b && r === l) return t + ' ' + r;
    return [t, r, b, l].join(' ');
  }

  function padding(cs) { return sides(px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)); }
  function radius(cs) { return sides(px(cs.borderTopLeftRadius), px(cs.borderTopRightRadius), px(cs.borderBottomRightRadius), px(cs.borderBottomLeftRadius)); }

  var SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  function borderSide(cs, s) {
    var st = cs['border' + s + 'Style'];
    var w = parseFloat(cs['border' + s + 'Width']) || 0;
    if (!st || st === 'none' || st === 'hidden' || w === 0) return '';
    return px(cs['border' + s + 'Width']) + ' ' + st + ' ' + (color(cs['border' + s + 'Color']) || 'transparent');
  }
  function borders(cs) {
    var b = SIDES.map(function(s) { return borderSide(cs, s); });
    var full = !!(b[0] && b[1] && b[2] && b[3]);
    return { sides: b, full: full, uniform: b[0] === b[1] && b[1] === b[2] && b[2] === b[3], any: !!(b[0] || b[1] || b[2] || b[3]) };
  }

  function shadow(cs) {
    var v = cs.boxShadow;
    if (!v || v === 'none') return '';
    // Colours first in computed shadows: normalise each one.
    return px(v.replace(/[a-z-]+\([^()]*\)/gi, function(c) { return color(c) || 'transparent'; }));
  }

  // paint names a background image without its address.
  function paint(cs) {
    var v = cs.backgroundImage;
    if (!v || v === 'none') return '';
    if (/gradient\(/.test(v) && v.indexOf('url(') === -1) return px(v).slice(0, 300);
    return 'image';
  }

  // ---------------------------------------------------------------------------
  // Text: never carried as written
  // ---------------------------------------------------------------------------
  var LETTER_UP = /[A-Z\u00c0-\u00de]/g;
  var LETTER = /[a-z\u00df-\uffff]/g;

  // label keeps a control's words: 24 characters, with digits, addresses and
  // long tokens masked.
  function label(t) {
    t = String(t || '').replace(/\s+/g, ' ').trim()
      .replace(/\S*@\S*/g, '\u2026')
      .replace(/\S{16,}/g, '\u2026')
      .replace(/[0-9]/g, '0');
    return t.length > 24 ? t.slice(0, 23) + '\u2026' : t;
  }
  // shape keeps only how text is shaped.
  function shape(t) {
    t = String(t || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return t.replace(LETTER, 'x').replace(LETTER_UP, 'X').replace(/[0-9]/g, '0');
  }

  function ownText(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue || '')) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Rendered font
  // ---------------------------------------------------------------------------
  var GENERIC = { 'serif': 1, 'sans-serif': 1, 'monospace': 1, 'cursive': 1, 'fantasy': 1, 'system-ui': 1, 'ui-serif': 1,
    'ui-sans-serif': 1, 'ui-monospace': 1, 'ui-rounded': 1, 'math': 1, 'emoji': 1, 'fangsong': 1 };
  var PROBE = 'mmmMMMwwwlliI10 Rag';
  var fontCache = {};
  var canvasCtx; // undefined: not tried; null: none

  function families(list) {
    var out = [];
    String(list || '').replace(/"([^"]*)"|'([^']*)'|([^,"']+)/g, function(m, d, s, bare) {
      var n = (d !== undefined ? d : s !== undefined ? s : bare).trim();
      if (n) out.push(n);
      return m;
    });
    return out;
  }

  function measure(font) {
    if (canvasCtx === undefined) {
      canvasCtx = null;
      try { canvasCtx = page.doc().createElement('canvas').getContext('2d') || null; } catch (e) { canvasCtx = null; }
    }
    if (!canvasCtx || !canvasCtx.measureText) return null;
    canvasCtx.font = font;
    return canvasCtx.measureText(PROBE).width;
  }

  function quoted(name) { return '"' + name.replace(/["\\]/g, '') + '"'; }

  // loadingFont: whether a face of this family is still on its way.
  function loadingFont(name) {
    var set = page.doc().fonts;
    var found = false;
    if (set && set.status === 'loading' && set.forEach) {
      set.forEach(function(f) {
        if (f.status === 'loading' && String(f.family).replace(/["']/g, '').toLowerCase() === name.toLowerCase()) found = true;
      });
    }
    return found;
  }

  // available: whether naming this family changes the width of the probe text
  // against two different generic baselines. null: cannot tell.
  function available(name, style, weight) {
    var key = name + '|' + style + '|' + weight;
    if (key in fontCache) return fontCache[key];
    var pre = style + ' ' + weight + ' 72px ';
    var mono = measure(pre + 'monospace');
    var v = null;
    if (mono !== null) {
      v = measure(pre + quoted(name) + ', monospace') !== mono ||
          measure(pre + quoted(name) + ', serif') !== measure(pre + 'serif');
      // Not drawn yet is not a fallback: loadingdone measures the page again.
      if (!v && loadingFont(name)) v = null;
    }
    fontCache[key] = v;
    return v;
  }

  // rendered walks the declared list to the first family this browser draws.
  // missing lists the families asked for before it.
  function rendered(cs) {
    var list = families(cs.fontFamily);
    var style = cs.fontStyle === 'italic' ? 'italic' : 'normal';
    var weight = cs.fontWeight || '400';
    var key = 'R|' + cs.fontFamily + '|' + style + '|' + weight;
    if (fontCache[key]) return fontCache[key];
    var missing = [];
    var res = null;
    for (var i = 0; i < list.length && !res; i++) {
      if (GENERIC[list[i].toLowerCase()]) { res = { family: list[i].toLowerCase(), missing: missing, how: 'generic' }; break; }
      var a = available(list[i], style, weight);
      if (a === null) res = { family: '', missing: [], how: 'unknown' };
      else if (a) res = { family: list[i], missing: missing, how: 'measured' };
      else missing.push(list[i]);
    }
    if (!res) res = { family: 'browser default', missing: missing, how: list.length ? 'default' : 'unknown' };
    res.declared = list.join(', ').slice(0, 200);
    res.first = list[0] || '';
    fontCache[key] = res;
    return res;
  }

  function type(cs) {
    var f = rendered(cs);
    var out = {
      'font-family': f.family || f.first || 'unknown',
      'font-size': px(cs.fontSize),
      'font-weight': String(cs.fontWeight || ''),
      'line-height': px(cs.lineHeight)
    };
    if (cs.fontStyle && cs.fontStyle !== 'normal') out['font-style'] = cs.fontStyle;
    if (cs.letterSpacing && cs.letterSpacing !== 'normal' && cs.letterSpacing !== '0px') out['letter-spacing'] = px(cs.letterSpacing);
    if (cs.textTransform && cs.textTransform !== 'none') out['text-transform'] = cs.textTransform;
    var c = color(cs.color);
    if (c) out.color = c;
    return out;
  }

  function box(cs, out) {
    var bg = color(cs.backgroundColor);
    if (bg) out['background-color'] = bg;
    var img = paint(cs);
    if (img) out['background-image'] = img;
    var b = borders(cs);
    if (b.any) {
      if (b.uniform) out.border = b.sides[0];
      else SIDES.forEach(function(s, i) { if (b.sides[i]) out['border-' + s.toLowerCase()] = b.sides[i]; });
    }
    var r = radius(cs);
    if (r && r !== '0px') out['border-radius'] = r;
    var sh = shadow(cs);
    if (sh) out['box-shadow'] = sh;
    var p = padding(cs);
    if (p && p !== '0px') out.padding = p;
    return out;
  }

  // ---------------------------------------------------------------------------
  // Naming: selector and component
  // ---------------------------------------------------------------------------
  function cssEscape(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^\w-])/g, '\\$1'); }

  // selectorOf builds a selector from ids, test ids and positions. The shared
  // generateSelector prefers an accessible name, which can be a person's name,
  // so it is not used for something that is written to disk.
  function selectorOf(el) {
    var root = el.getRootNode ? el.getRootNode() : el.ownerDocument;
    var utils = window.__devtool_utils;
    var parts = [];
    for (var cur = el, i = 0; cur && cur.nodeType === 1 && i < 64; cur = cur.parentElement, i++) {
      var tid = cur.getAttribute('data-testid') || cur.getAttribute('data-test-id') || '';
      var anchor = '';
      if (tid && /^[\w-]{1,60}$/.test(tid) && !/[0-9]{4,}/.test(tid)) {
        anchor = cur.getAttribute('data-testid') ? '[data-testid="' + tid + '"]' : '[data-test-id="' + tid + '"]';
      } else if (typeof cur.id === 'string' && cur.id && utils && utils.isGeneratedId && !utils.isGeneratedId(cur.id)) {
        anchor = '#' + cssEscape(cur.id);
      }
      if (anchor) {
        var hits = [];
        try { hits = root.querySelectorAll(anchor); } catch (e) { hits = []; }
        if (hits.length === 1) { parts.unshift(anchor); break; }
      }
      var tag = cur.localName;
      var n = 1;
      var same = false;
      for (var s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === tag) n++;
      for (var f = cur.nextElementSibling; f && !same; f = f.nextElementSibling) if (f.localName === tag) same = true;
      parts.unshift(cssEscape(tag) + (n > 1 || same ? ':nth-of-type(' + n + ')' : ''));
    }
    var sel = parts.join(' > ');
    if (root && root.nodeType === 11 && root.host) return selectorOf(root.host) + ' >>> ' + sel;
    var frame = null;
    try { var v = el.ownerDocument.defaultView; frame = v && v !== page.win() ? v.frameElement : null; } catch (e) { frame = null; }
    return frame ? selectorOf(frame) + ' >>> ' + sel : sel;
  }

  // resolveSelector follows what selectorOf wrote.
  function resolveSelector(sel) {
    var root = page.doc();
    var el = null;
    var parts = String(sel).split(' >>> ');
    for (var i = 0; i < parts.length; i++) {
      try { el = root.querySelector(parts[i]); } catch (e) { return null; }
      if (!el) return null;
      if (i < parts.length - 1) {
        try { root = el.shadowRoot || el.contentDocument; } catch (e) { return null; }
        if (!root) return null;
      }
    }
    return el && !page.isAgntNode(el) ? el : null;
  }

  // readable: a name a person wrote. A minifier's one or two letters is not.
  function readable(n) { return typeof n === 'string' && n.length > 2 && n.length <= 80 ? n : ''; }

  // componentOf: the component that drew el, from what agnt already reads:
  // React's fiber (react-component.js), Vue 2's __vue__, and custom-element
  // tag names. {name:'', src:''} when unknown; never a guess from class names.
  function componentOf(el) {
    var r = null;
    try { r = window.__devtool_react_component.detect(el); } catch (e) { r = null; }
    if (r) {
      var src = '';
      if (r.source && r.source.fileName) src = String(r.source.fileName) + (r.source.lineNumber ? ':' + r.source.lineNumber : '');
      var name = readable(r.componentName);
      return { name: name, src: name ? src.slice(-200) : '' };
    }
    for (var cur = el, i = 0; cur && i < 256; i++) {
      if (cur.nodeType === 11) { cur = cur.host; continue; }
      if (cur.__vue__) {
        var o = cur.__vue__.$options;
        return { name: readable(o && o.name), src: '' };
      }
      if (cur.localName && cur.localName.indexOf('-') !== -1) return { name: cur.localName.slice(0, 80), src: '' };
      cur = cur.parentNode;
    }
    return { name: '', src: '' };
  }

  // ---------------------------------------------------------------------------
  // Kinds
  // ---------------------------------------------------------------------------
  var BUTTON_INPUT = { submit: 1, button: 1, reset: 1, image: 1 };
  var INPUT_GROUP = { checkbox: 'checkbox', radio: 'radio', range: 'range', color: 'color', file: 'file' };

  // kindOf: {kind, sub} or null.
  function kindOf(el, cs, rect) {
    var tag = el.localName;
    var role = el.getAttribute('role') || '';
    if (tag === 'svg') return { kind: 'icon', sub: 'svg' };
    if (tag === 'img') return rect.width <= ICON_MAX && rect.height <= ICON_MAX ? { kind: 'icon', sub: 'img' } : null;
    // Fields before roles: a field with role=button still holds the user's value.
    if (tag === 'input') {
      var t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'hidden') return null;
      if (BUTTON_INPUT[t]) return { kind: 'button', sub: '' };
      return { kind: 'input', sub: INPUT_GROUP[t] || 'text' };
    }
    if (tag === 'textarea' || tag === 'select') return { kind: 'input', sub: tag };
    if (tag === 'button' || role === 'button') return { kind: 'button', sub: '' };
    if (tag === 'a' && el.hasAttribute('href')) {
      var pad = Math.min(parseFloat(cs.paddingLeft) || 0, parseFloat(cs.paddingRight) || 0);
      var drawn = color(cs.backgroundColor) || paint(cs) || borders(cs).full;
      return drawn && pad >= BUTTON_PAD ? { kind: 'button', sub: '' } : { kind: 'link', sub: '' };
    }
    if (/^h[1-6]$/.test(tag)) return { kind: 'heading', sub: tag };
    if (role === 'heading') return { kind: 'heading', sub: 'h' + ((el.getAttribute('aria-level') || '2').match(/^[1-6]$/) || ['2'])[0] };
    if (tag === 'html' || tag === 'body' || !el.firstElementChild) return null;
    if (rect.width < SURFACE_MIN_W || rect.height < SURFACE_MIN_H) return null;
    if (shadow(cs) || borders(cs).full || (color(cs.backgroundColor) && /[1-9]/.test(radius(cs)))) return { kind: 'surface', sub: '' };
    return null;
  }

  function stateOf(el, kind) {
    if (kind !== 'button' && kind !== 'link' && kind !== 'input') return '';
    try {
      if (el.disabled === true || el.getAttribute('aria-disabled') === 'true') return 'disabled';
      if (el.matches(':active')) return 'active';
      if (el.matches(':hover')) return 'hover';
      if (el.matches(':focus-visible')) return 'focus';
      // A field keeps :focus when :focus-visible is unsupported.
      if (el.ownerDocument.activeElement === el) return 'focus';
    } catch (e) { /* selector unsupported */ }
    return '';
  }

  function styleOf(kind, cs, rect) {
    if (kind === 'icon') {
      var o = { width: px(Math.round(rect.width)) + 'px', height: px(Math.round(rect.height)) + 'px' };
      var f = color(cs.fill);
      var s = color(cs.stroke);
      if (s) { o.stroke = s; if (f && f !== s && cs.fill !== 'rgb(0, 0, 0)') o.fill = f; }
      else if (f) o.fill = f;
      return o;
    }
    if (kind === 'surface') return box(cs, {});
    var st = type(cs);
    if (kind === 'link') {
      var d = cs.textDecorationLine || '';
      st['text-decoration'] = d || 'none';
      return box(cs, st);
    }
    if (kind === 'heading') return st;
    return box(cs, st);
  }

  // ---------------------------------------------------------------------------
  // Pictures: a masked box tree, never markup
  // ---------------------------------------------------------------------------
  var DISPLAY = { 'flex': 'flex', 'inline-flex': 'inline-flex', 'block': 'block', 'inline-block': 'inline-block', 'inline': 'inline', 'grid': 'grid', 'inline-grid': 'inline-grid' };

  function picture(el, keepWords) {
    var left = TREE_NODES;
    function node(e, depth) {
      if (left <= 0) return null;
      left--;
      var cs = page.computed(e);
      if (!cs || cs.display === 'none') return null;
      var r = page.rect(e);
      if (e.localName === 'svg' || e.localName === 'img' || e.localName === 'canvas' || e.localName === 'video') {
        var ic = styleOf('icon', cs, r);
        return { t: 'icon', s: ic };
      }
      var s = box(cs, type(cs));
      s.display = DISPLAY[cs.display] || 'block';
      if (/flex|grid/.test(s.display)) {
        if (cs.flexDirection && cs.flexDirection !== 'row') s['flex-direction'] = cs.flexDirection;
        if (cs.alignItems && cs.alignItems !== 'normal') s['align-items'] = cs.alignItems;
        if (cs.justifyContent && cs.justifyContent !== 'normal') s['justify-content'] = cs.justifyContent;
        if (cs.columnGap && cs.columnGap !== 'normal') s.gap = px(cs.columnGap);
      }
      if (e === el) {
        // Up: a fraction less and the label wraps in the catalogue.
        s.width = Math.min(420, Math.ceil(r.width)) + 'px';
        s['min-height'] = Math.min(240, Math.round(r.height)) + 'px';
      }
      var out = { t: 'box', s: s, c: [] };
      var field = e.localName === 'input' || e.localName === 'textarea' || e.localName === 'select';
      if (field) {
        // A button input's value is its label; every other field's is the user's.
        if (e.localName === 'input' && BUTTON_INPUT[(e.getAttribute('type') || '').toLowerCase()]) {
          out.c.push({ t: 'text', x: label(e.getAttribute('value') || '') });
        }
        return out;
      }
      for (var n = e.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && /\S/.test(n.nodeValue || '')) {
          if (left <= 0) break;
          left--;
          out.c.push({ t: 'text', x: editable(e) ? 'xxxx' : keepWords ? label(n.nodeValue) : shape(n.nodeValue) });
        } else if (n.nodeType === 1 && depth < TREE_DEPTH && !page.isAgntNode(n)) {
          var c = node(n, depth + 1);
          if (c) out.c.push(c);
        }
      }
      return out;
    }
    return node(el, 1);
  }

  // ---------------------------------------------------------------------------
  // One capture, in slices
  // ---------------------------------------------------------------------------
  var STATE_RE = /(^|[^\\]):(hover|focus-visible|focus-within|focus|active|disabled)(?![\w-])/;
  var STATE_RE_G = new RegExp(STATE_RE.source, 'g');
  var STATE_PROPS = /^(color|background|border|outline|box-shadow|text-decoration|opacity|transform|filter)/;

  function Capture() {
    this.items = {};
    this.fonts = {};
    this.tokens = { text: {}, background: {}, border: {}, icon: {}, radius: {}, shadow: {}, spacing: {} };
    this.n = { elements: 0, variants: 0, tokens: 0 };
    this.missed = { elements: 0, variants: 0, tokens: 0, frames: 0, canvases: 0, sheets: 0, animating: 0, state_rules: 0 };
    this.stack = [page.html()];
    this.rules = null;
    this.moving = movingElements();
    this.slices = 0;
    this.ms = 0;
    this.longest = 0;
    this.phase = 'walk';
  }

  // movingElements: elements part-way through a transition or a finite
  // animation. Their computed values are in-between ones nobody designed.
  function movingElements() {
    var out = [];
    try {
      page.doc().getAnimations().forEach(function(a) {
        if (a.playState !== 'running' || !a.effect || !a.effect.target) return;
        var t = a.effect.getTiming ? a.effect.getTiming() : {};
        if (t.iterations === Infinity) return;
        out.push(a.effect.target);
      });
    } catch (e) { /* Web Animations unavailable */ }
    return out;
  }

  Capture.prototype.token = function(role, value, el, comp) {
    if (!value || value === '0px') return;
    var t = this.tokens[role];
    var k = t[value];
    if (!k) {
      if (this.n.tokens >= MAX_TOKENS) { this.missed.tokens++; return; }
      this.n.tokens++;
      k = t[value] = { n: 0, el: el, comps: {}, cn: 0 };
    }
    k.n++;
    addComp(k, comp);
  };

  function addComp(k, comp) {
    var name = comp && comp.name;
    if (!name) return;
    if (k.comps[name]) { k.comps[name]++; return; }
    if (k.cn >= MAX_COMPONENTS) { k.comps['+other'] = (k.comps['+other'] || 0) + 1; return; }
    k.cn++;
    k.comps[name] = 1;
  }

  Capture.prototype.visit = function(el) {
    var cs = page.computed(el);
    if (!cs || cs.display === 'none') return;
    var tag = el.localName;
    if (tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript' || tag === 'head') return;

    // Children first in document order: the stack is last in, first out.
    if (tag === 'iframe') {
      var inner = null;
      try { inner = el.contentDocument && el.contentDocument.documentElement; } catch (e) { inner = null; }
      if (inner) this.stack.push(inner); else this.missed.frames++;
    } else if (tag !== 'svg' && tag !== 'select') {
      var kids = page.children(el);
      for (var i = kids.length - 1; i >= 0; i--) this.stack.push(kids[i]);
      if (el.shadowRoot) {
        var sk = el.shadowRoot.children;
        for (var j = sk.length - 1; j >= 0; j--) this.stack.push(sk[j]);
      }
    }
    if (tag === 'canvas') this.missed.canvases++;

    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return;
    var rect = page.rect(el);
    if (!rect.width || !rect.height) return;
    if (this.moving.indexOf(el) !== -1) { this.missed.animating++; return; }

    var kind = kindOf(el, cs, rect);
    var hasText = ownText(el);
    var bg = color(cs.backgroundColor);
    var b = borders(cs);
    if (!kind && !hasText && !bg && !b.any && cs.boxShadow === 'none' && cs.paddingTop === '0px' && cs.paddingLeft === '0px' && cs.paddingRight === '0px' && cs.paddingBottom === '0px') return;
    var comp = componentOf(el);

    if (hasText || (kind && kind.kind === 'input' && kind.sub !== 'checkbox' && kind.sub !== 'radio' && kind.sub !== 'range' && kind.sub !== 'color')) {
      this.font(el, cs, comp);
      this.token('text', color(cs.color), el, comp);
    }
    if (kind && kind.kind === 'icon') this.token('icon', color(cs.stroke) || color(cs.fill), el, comp);
    else this.token('background', bg, el, comp);
    for (var s = 0; s < 4; s++) {
      if (b.sides[s]) { this.token('border', color(cs['border' + SIDES[s] + 'Color']), el, comp); break; }
    }
    this.token('radius', radius(cs), el, comp);
    this.token('shadow', shadow(cs), el, comp);
    var seen = {};
    [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft, cs.rowGap, cs.columnGap].forEach(function(v) {
      v = px(v);
      if (!/^\d/.test(v) || v === '0px' || seen[v]) return;
      seen[v] = 1;
      this.token('spacing', v, el, comp);
    }, this);

    if (kind) this.item(el, kind, cs, rect, comp);
  };

  Capture.prototype.font = function(el, cs, comp) {
    var f = rendered(cs);
    var k = [f.family, f.declared, cs.fontSize, cs.fontWeight, cs.lineHeight, cs.fontStyle].join('|');
    var e = this.fonts[k];
    if (!e) {
      if (this.n.variants >= MAX_VARIANTS) { this.missed.variants++; return; }
      this.n.variants++;
      e = this.fonts[k] = { f: f, size: px(cs.fontSize), weight: String(cs.fontWeight), lh: px(cs.lineHeight), style: cs.fontStyle || 'normal', n: 0, els: [], comps: {}, cn: 0 };
    }
    e.n++;
    addComp(e, comp);
    if (e.els.length < 2) e.els.push(el);
  };

  Capture.prototype.item = function(el, kind, cs, rect, comp) {
    var style = styleOf(kind.kind, cs, rect);
    var state = stateOf(el, kind.kind);
    var key = kind.kind + '|' + kind.sub + '|' + state + '|' + JSON.stringify(style);
    var it = this.items[key];
    if (!it) {
      if (this.n.variants >= MAX_VARIANTS) { this.missed.variants++; return; }
      this.n.variants++;
      it = this.items[key] = { kind: kind.kind, sub: kind.sub, state: state, style: style, n: 0, els: [], cs: [], comps: {}, cn: 0, decl: {} };
    }
    it.n++;
    addComp(it, comp);
    if (it.els.length < MAX_SAMPLES) { it.els.push(el); it.cs.push(comp); return; }
    // Full: a component not sampled yet takes the place of a repeated one, so
    // every component up to the limit can be traced to a real element.
    var names = it.cs.map(function(c) { return c.name; });
    if (names.indexOf(comp.name) !== -1) return;
    for (var i = names.length - 1; i > 0; i--) {
      if (names.indexOf(names[i]) !== i) { it.els[i] = el; it.cs[i] = comp; return; }
    }
  };

  // startRules and nextRule list the page's own rules that name a state, one
  // rule a step, resolving CSS nesting. Sheets from other origins cannot be
  // read: counted.
  Capture.prototype.startRules = function() {
    var rules = page.cssRules();
    this.missed.sheets = rules.inaccessible || 0;
    this.rules = [];
    this.ruleBudget = 20000;
    this.ruleStack = [];
    for (var i = rules.length - 1; i >= 0; i--) this.ruleStack.push([rules[i], '']);
  };
  Capture.prototype.nextRule = function() {
    var next = this.ruleStack.pop();
    if (!next) return false;
    if (--this.ruleBudget < 0) { this.ruleStack = []; this.missed.state_rules++; return false; }
    var rule = next[0];
    var ctx = next[1];
    var sel = rule.selectorText;
    if (sel && ctx) sel = sel.indexOf('&') !== -1 ? sel.replace(/&/g, ':is(' + ctx + ')') : ':is(' + ctx + ') ' + sel;
    sel = sel || ctx || '';
    if (rule.style && rule.style.length && sel && STATE_RE.test(sel)) {
      if (this.rules.length >= MAX_STATE_RULES) this.missed.state_rules++;
      else this.rules.push({ sel: sel, style: rule.style });
    }
    var kids = null;
    try { kids = rule.cssRules; } catch (e) { kids = null; }
    for (var i = (kids ? kids.length : 0) - 1; i >= 0; i--) this.ruleStack.push([kids[i], sel]);
    return true;
  };

  Capture.prototype.applyRule = function(rule) {
    var items = this.items;
    var parts = /[(\[]/.test(rule.sel) ? [rule.sel] : rule.sel.split(',');
    parts.forEach(function(part) {
      var m = part.match(STATE_RE);
      if (!m) return;
      var base = part.replace(STATE_RE_G, '$1').trim() || '*';
      var name = m[2].indexOf('focus') === 0 ? 'focus' : m[2];
      var props = null;
      Object.keys(items).forEach(function(k) {
        var it = items[k];
        if (it.kind !== 'button' && it.kind !== 'link' && it.kind !== 'input') return;
        var hit = false;
        try { hit = it.els.length > 0 && it.els[0].matches(base); } catch (e) { hit = false; }
        if (!hit) return;
        if (!props) {
          props = {};
          for (var i = 0; i < rule.style.length && i < 60; i++) {
            var p = rule.style[i];
            if (STATE_PROPS.test(p)) props[p] = String(rule.style.getPropertyValue(p)).trim().slice(0, 120);
          }
        }
        var d = it.decl[name] || (it.decl[name] = {});
        Object.keys(props).forEach(function(p) { d[p] = props[p]; });
      });
    });
  };

  // step does one unit of work; false when the capture is complete.
  Capture.prototype.step = function() {
    if (this.phase === 'walk') {
      var el = this.stack.pop();
      if (!el) { this.phase = 'rules'; return true; }
      if (this.n.elements >= MAX_ELEMENTS) {
        this.missed.elements += this.stack.length + 1;
        this.stack = [];
        return true;
      }
      this.n.elements++;
      this.visit(el);
      return true;
    }
    if (this.phase === 'rules') {
      if (!this.rules) { this.startRules(); return true; }
      if (this.nextRule()) return true;
      var r = this.rules.shift(); // in sheet order, so a later rule wins
      if (r) { this.applyRule(r); return true; }
      this.phase = 'write';
      this.out = { items: [], fonts: [], tokens: [] };
      this.todo = Object.keys(this.items);
      this.fontTodo = Object.keys(this.fonts);
      this.tokenTodo = [];
      for (var role in this.tokens) for (var v in this.tokens[role]) this.tokenTodo.push([role, v]);
      return true;
    }
    var k = this.todo.pop();
    if (k) {
      var it = this.items[k];
      this.out.items.push({
        kind: it.kind, sub: it.sub, state: it.state, style: it.style, n: it.n, comps: it.comps, declared: it.decl,
        samples: it.els.map(function(e, i) { return { sel: selectorOf(e), comp: it.cs[i].name, src: it.cs[i].src, label: it.kind === 'button' ? label(words(e)) : '' }; }),
        tree: picture(it.els[0], it.kind === 'button')
      });
      return true;
    }
    k = this.fontTodo.pop();
    if (k) {
      var f = this.fonts[k];
      this.out.fonts.push({ family: f.f.family, how: f.f.how, declared: f.f.declared, missing: f.f.missing, size: f.size, weight: f.weight, lh: f.lh, style: f.style, n: f.n, comps: f.comps, sel: f.els.map(selectorOf) });
      return true;
    }
    var t = this.tokenTodo.pop();
    if (t) {
      var tok = this.tokens[t[0]][t[1]];
      this.out.tokens.push({ role: t[0], value: t[1], n: tok.n, comps: tok.comps, sel: selectorOf(tok.el) });
      return true;
    }
    return false;
  };

  // words: the text of a button, without what a user typed or chose in it.
  function words(el) {
    if (el.localName === 'input') return BUTTON_INPUT[(el.getAttribute('type') || '').toLowerCase()] ? el.getAttribute('value') || '' : '';
    if (el.localName === 'textarea' || el.localName === 'select' || editable(el)) return '';
    var out = '';
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeType === 1) out += words(n);
    }
    return out;
  }
  function editable(el) {
    return el.isContentEditable || (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false');
  }

  Capture.prototype.run = function(done) {
    var self = this;
    function slice() {
      var t0 = now();
      var more = true;
      try {
        while (more && now() - t0 < SLICE_MS) more = self.step();
      } catch (e) {
        if (core.reportError) core.reportError('inventory_capture_failed', e);
        done(null);
        return;
      }
      var d = now() - t0;
      self.slices++;
      self.ms += d;
      if (d > self.longest) self.longest = d;
      if (more) setTimeout(slice, 0);
      else done(self);
    }
    slice();
  };

  // ---------------------------------------------------------------------------
  // When to capture
  // ---------------------------------------------------------------------------
  var rec = null;      // {name, start} while recording
  var view = null;     // {key, count, skipped, same, until}
  var unsent = false;  // a measurement was made while agnt was not connected
  var running = false;
  var again = false;
  var timer = 0;
  var waitingSince = 0; // when the pending capture was first asked for
  var observer = null;
  var lastBody = {};   // view key → last capture body sent

  // route: what the router may have changed. A hash is a route only as #/ or #!.
  function route() {
    var l = page.win().location;
    return l.pathname + (/^#[!\/]/.test(l.hash) ? l.hash.split('?')[0] : '');
  }
  function width() { return page.win().innerWidth || 0; }
  function viewKey() { return route() + '|' + width(); }

  function schedule(ms) {
    if (!rec) return;
    clearTimeout(timer);
    if (!waitingSince) waitingSince = now();
    var wait = Math.max(0, Math.min(ms, waitingSince + SETTLE_MAX_MS - now()));
    // A page that keeps moving and keeps measuring the same is not measured
    // every few seconds for the whole recording. Another route or width is.
    if (view && view.until && view.key === viewKey()) wait = Math.max(wait, view.until - now());
    timer = setTimeout(capture, wait);
  }

  function capture() {
    waitingSince = 0;
    if (!rec) return;
    if (running) { again = true; return; }
    var key = viewKey();
    if (!view || view.key !== key) view = { key: key, count: 0, skipped: 0, same: 0, until: 0 };
    if (view.count >= MAX_CAPTURES_PER_VIEW) {
      view.skipped++;
      core.send('inventory_skipped', { name: rec.name });
      return;
    }
    running = true;
    var mine = rec;
    fontCache = {}; // a font may have arrived since
    var c = new Capture();
    c.run(function(r) {
      running = false;
      if (r && rec === mine && viewKey() === key) send(r, key);
      if (r && r.missed.animating) schedule(SETTLE_MS / 2);
      if (again) { again = false; schedule(SETTLE_MS); }
    });
  }

  function send(c, key) {
    var out = c.out;
    // Work order differs between runs: sort so equal pages read equal.
    var by = function(f) { return function(a, b) { var x = f(a), y = f(b); return x < y ? -1 : x > y ? 1 : 0; }; };
    out.items.sort(by(function(i) { return i.kind + i.sub + i.state + JSON.stringify(i.style); }));
    out.fonts.sort(by(function(f) { return f.family + f.declared + f.size + f.weight + f.lh + f.style; }));
    out.tokens.sort(by(function(t) { return t.role + t.value; }));
    var body = JSON.stringify(out);
    if (lastBody[key] === body) {
      if (++view.same >= SAME_LIMIT) view.until = now() + SAME_WAIT_MS;
      return;
    }
    fit(out, c.missed, body);
    var sent = core.send('inventory_capture', {
      name: rec.name,
      capture: {
        v: 1, path: route(), width: width(), height: page.win().innerHeight || 0,
        elements: c.n.elements, missed: c.missed,
        ms: Math.round(c.ms * 10) / 10, slices: c.slices, longest: Math.round(c.longest * 10) / 10,
        items: out.items, fonts: out.fonts, tokens: out.tokens
      }
    });
    if (sent === false) { unsent = true; return; } // the next inventory_state asks again
    lastBody[key] = body;
    view.count++;
    view.same = view.until = 0;
  }

  // bytes: the size the proxy counts, which spells < > and & with six bytes.
  function bytes(s) {
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      n += c === 60 || c === 62 || c === 38 ? 6 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    }
    return n;
  }

  // fit shortens a capture that is over the proxy's limit, least useful parts
  // first, and counts what went. Without it the whole page would be dropped.
  function fit(out, missed, body) {
    if (bytes(body) <= MAX_BYTES) return;
    var cuts = [
      function(it) { it.samples = it.samples.slice(0, 2); },
      function(it) { it.samples = it.samples.slice(0, 1); },
      function(it) { delete it.tree; }
    ];
    missed.trimmed = out.items.length;
    for (var i = 0; i < cuts.length; i++) {
      out.items.forEach(cuts[i]);
      if (bytes(JSON.stringify(out)) <= MAX_BYTES) return;
    }
    out.items.sort(function(a, b) { return b.n - a.n; });
    while (out.items.length && bytes(JSON.stringify(out)) > MAX_BYTES) {
      var keep = Math.floor(out.items.length * 0.7);
      missed.variants += out.items.length - keep;
      out.items = out.items.slice(0, keep);
    }
  }

  function onChange() { schedule(SETTLE_MS); }

  // begin: start tells two recordings of one name apart.
  function begin(name, start) {
    if (rec && rec.name === name && rec.start === start) {
      if (unsent) { unsent = false; schedule(SETTLE_MS); }
      return;
    }
    end();
    rec = { name: name, start: start };
    unsent = false;
    view = null;
    lastBody = {};
    fontCache = {};
    var win = page.win();
    win.addEventListener('resize', onChange);
    win.addEventListener('popstate', onChange);
    win.addEventListener('hashchange', onChange);
    var fonts = page.doc().fonts;
    if (fonts && fonts.addEventListener) fonts.addEventListener('loadingdone', onChange);
    if (typeof MutationObserver === 'function' && page.html()) {
      observer = new MutationObserver(function(list) {
        for (var i = 0; i < list.length; i++) if (!page.isAgntNode(list[i].target)) { onChange(); return; }
      });
      observer.observe(page.html(), { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'disabled', 'aria-disabled', 'aria-expanded', 'data-state'] });
    }
    whenSettled(function() { schedule(50); });
  }

  function whenSettled(fn) {
    var done = false;
    var go = function() { if (!done) { done = true; fn(); } };
    var fonts = function() {
      var d = page.doc();
      setTimeout(go, FONT_WAIT_MS);
      if (d.fonts && d.fonts.ready && d.fonts.ready.then) d.fonts.ready.then(go, go); else go();
    };
    if (page.doc().readyState === 'complete') fonts();
    else page.win().addEventListener('load', fonts, { once: true });
  }

  function end() {
    if (!rec) return;
    rec = null;
    again = false;
    waitingSince = 0;
    clearTimeout(timer);
    var win = page.win();
    win.removeEventListener('resize', onChange);
    win.removeEventListener('popstate', onChange);
    win.removeEventListener('hashchange', onChange);
    var fonts = page.doc().fonts;
    if (fonts && fonts.removeEventListener) fonts.removeEventListener('loadingdone', onChange);
    if (observer) { observer.disconnect(); observer = null; }
  }

  // nested: a frame inside the app. Its parent's capture walks into it, so it
  // does not report itself as a page of its own.
  function nested() {
    var ctx = window.__devtool_context;
    return !!ctx && ctx.isPassive();
  }

  // ---------------------------------------------------------------------------
  // "Show on the page" from the catalogue
  // ---------------------------------------------------------------------------
  var marker = null;
  function reveal(r) {
    if (!r || page.win().location.pathname !== r.path) return;
    var until = Date.now() + 8000;
    (function look() {
      var el = resolveSelector(r.selector);
      if (!el) {
        if (Date.now() < until) { setTimeout(look, 250); return; }
        toast('That element is not on this page now', 'warning');
        core.send('inventory_revealed', { id: r.id, found: false });
        return;
      }
      core.send('inventory_revealed', { id: r.id, found: true });
      if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'nearest' });
      outline(el);
    })();
  }

  function outline(el) {
    if (marker && marker.parentNode) marker.parentNode.removeChild(marker);
    marker = document.createElement('div');
    marker.id = '__devtool-inventory-marker';
    marker.setAttribute('aria-hidden', 'true');
    marker.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:3px solid #6366f1;border-radius:6px;box-shadow:0 0 0 3px rgba(255,255,255,.9);';
    page.agntRoot().appendChild(marker);
    var stop = Date.now() + 6000;
    (function place() {
      if (!marker) return;
      if (Date.now() > stop || !el.isConnected) { if (marker.parentNode) marker.parentNode.removeChild(marker); marker = null; return; }
      var r = page.rect(el);
      for (var w = el.ownerDocument.defaultView, x = 0, y = 0; w && w !== page.win() && w.frameElement; w = w.parent) {
        var fr = w.frameElement.getBoundingClientRect(); x += fr.left; y += fr.top;
      }
      marker.style.left = (r.left + x - 6) + 'px';
      marker.style.top = (r.top + y - 6) + 'px';
      marker.style.width = r.width + 12 + 'px';
      marker.style.height = r.height + 12 + 'px';
      marker.style.boxSizing = 'border-box';
      requestAnimationFrame(place);
    })();
  }

  function toast(msg, type) {
    var t = window.__devtool_toast;
    if (t && t.show) { try { t.show({ type: type, title: 'UI inventory', message: msg }); } catch (e) { /* toast is optional */ } }
  }

  core.onMessage(function(msg) {
    if (!msg || typeof msg.type !== 'string' || msg.type.indexOf('inventory_') !== 0 || nested()) return;
    if (msg.type === 'inventory_state') {
      var p = msg.payload || {};
      if (p.recording && p.name) begin(String(p.name), String(p.start || '')); else end();
    } else if (msg.type === 'inventory_reveal') {
      reveal(msg.payload);
    }
  });
})();
