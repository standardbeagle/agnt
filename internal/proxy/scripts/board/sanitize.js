// What a board accepts from outside: token values, styles, class names, links and HTML.
window.__devtool_part('board/sanitize', ['board/model', 'board/render'], function(model, render) {
  'use strict';

  // An image node's src is an uploaded image stored beside the board
  // (board_request asset_put): .agnt/designs/assets/<hash>.<ext>.
  var ASSET_RE = /^assets\/[0-9a-f]{32}\.(png|jpg|gif|webp)$/;
  var MAX_HTML = 20000;

  // CSS properties a node may set (camelCase). Everything layout, box,
  // typography, colour, border and effect; nothing that escapes the board
  // (position: fixed is refused by value below).
  var STYLE_PROPS = (
    'display flexDirection flexWrap justifyContent alignItems alignContent alignSelf justifySelf justifyItems ' +
    'placeItems placeContent placeSelf gap rowGap columnGap flex flexGrow flexShrink flexBasis order ' +
    'gridTemplateColumns gridTemplateRows gridTemplateAreas gridAutoFlow gridAutoColumns gridAutoRows ' +
    'gridColumn gridRow gridArea gridColumnStart gridColumnEnd gridRowStart gridRowEnd ' +
    'width height minWidth minHeight maxWidth maxHeight aspectRatio boxSizing ' +
    'margin marginTop marginRight marginBottom marginLeft padding paddingTop paddingRight paddingBottom paddingLeft ' +
    'position top right bottom left inset zIndex overflow overflowX overflowY ' +
    'color background backgroundColor opacity ' +
    'border borderTop borderRight borderBottom borderLeft borderWidth borderStyle borderColor borderRadius ' +
    'boxShadow textShadow outline ' +
    'fontFamily fontSize fontWeight fontStyle lineHeight letterSpacing textAlign textTransform textDecoration whiteSpace ' +
    'animation animationName animationDuration animationTimingFunction animationDelay animationIterationCount ' +
    'animationDirection animationFillMode animationPlayState animationTimeline animationRange animationRangeStart animationRangeEnd animationComposition ' +
    'transition transitionProperty transitionDuration transitionDelay transitionTimingFunction transitionBehavior ' +
    'clipPath maskImage maskSize maskPosition maskRepeat maskMode maskComposite maskOrigin maskClip ' +
    'transform transformOrigin transformStyle translate rotate scale perspective perspectiveOrigin backfaceVisibility ' +
    'filter backdropFilter mixBlendMode backgroundBlendMode isolation backgroundImage objectFit cursor'
  ).split(' ').reduce(function(m, p) { m[p] = 1; return m; }, {});

  // A value may not close the declaration or rule, open markup, load
  // external resources or run script. Values are joined into one stylesheet, so a
  // comment, an unclosed string or a line break would splice one node's
  // value into another's rule (`position:/*` + `*/ fixed` is position:fixed).
  // image-set() and cross-fade() load from a bare string, without url(.
  var BAD_VALUE = /[<>{};\\\n\r\f]|\/\*|\*\/|url\s*\(|image-set\s*\(|cross-fade\s*\(|src\s*\(|expression\s*\(|javascript:|@import|var\s*\(\s*--agnt/i;
  function badValue(v) {
    return BAD_VALUE.test(v) || /["']/.test(v.replace(/"[^"]*"|'[^']*'/g, ''));
  }

  // Custom properties cross the same CSS boundary as ordinary values.
  // They are resolved at capture. Never follow references on the host page.
  function tokenName(name) {
    return typeof name === 'string' && /^--[\w-]+$/.test(name) &&
      !/^--(?:agnt|b-|dtal-|sk-|above-dock$|rules-height$|fade(?:-gap)?$)/i.test(name);
  }

  function tokenValue(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 400 || badValue(value)) return false;
    var plain = value.replace(/"[^"]*"|'[^']*'/g, '');
    if (/var\s*\(|!\s*important/i.test(plain)) return false;
    var stack = [];
    for (var i = 0; i < plain.length; i++) {
      var c = plain[i];
      if (c === '(' || c === '[') stack.push(c);
      if ((c === ')' && stack.pop() !== '(') || (c === ']' && stack.pop() !== '[')) return false;
    }
    return !stack.length;
  }

  function tokenRef(value) {
    var match = /^var\(\s*(--[\w-]+)\s*\)$/i.exec(value);
    return match && match[1];
  }

  function validateTokens(meta) {
    Object.keys(meta.provenance || {}).forEach(function(id) {
      var p = meta.provenance[id];
      ['tokens', 'declaredTokens'].forEach(function(key) {
        if (!p || p[key] === undefined) return;
        var values = p[key];
        if (!values || typeof values !== 'object' || Array.isArray(values) ||
            Object.keys(values).some(function(k) {
              return key === 'tokens' ? !tokenName(k) || (values[k] !== null && !tokenValue(values[k])) :
                !/^[a-z-]+$/.test(k) || !tokenName(values[k]);
            })) throw new Error('Invalid design token metadata for ' + id + '.');
      });
    });
  }

  // Rebuild inheritance from the current tree, including moved or added nodes.
  function tokenScopes(doc) {
    var scopes = Object.create(null), provenance = doc.redesign.provenance || {};
    model.walk(doc.root, function(node, parent) {
      var local = provenance[node.id];
      var inherited = parent && scopes[parent.id];
      scopes[node.id] = local && local.tokens ? Object.assign(Object.create(inherited), local.tokens) : inherited;
    });
    return scopes;
  }

  // The outer margins of the first and last child leave a captured block on
  // the page. A flex frame would hold them inside and draw it too tall.
  function blockRoot(n) {
    return !!n.staticNode && (!n.style.display || n.style.display === 'block');
  }

  // Only a whole image layer may reference an asset. Never strip url()
  // from arbitrary input before checking the rest of the declaration.
  function imageLayers(value) {
    var depth = 0, start = 0, layers = [];
    for (var i = 0; i < value.length; i++) {
      if (value[i] === '(') depth++;
      if (value[i] === ')') {
        depth--;
        if (depth < 0 || (!depth && !/^\s*(?:,|$)/.test(value.slice(i + 1)))) return null;
      }
      if (!depth && value[i] === ',') {
        layers.push(value.slice(start, i).trim());
        start = i + 1;
      }
    }
    if (depth) return null;
    layers.push(value.slice(start).trim());
    if (layers.length > 1 && layers.indexOf('') >= 0) return null;
    return layers;
  }

  function assetLayer(layer) {
    var match = /^url\(("?)([^"]+)\1\)$/.exec(layer);
    return match && ASSET_RE.test(match[2]) ? match[2] : null;
  }

  function unsafeStyle(prop, value) {
    if (prop !== 'backgroundImage' && prop !== 'maskImage') return badValue(value);
    // Reject line breaks before trimming layers.
    if (/[\n\r\f]/.test(value)) return true;
    var layers = imageLayers(value);
    return !layers || layers.some(function(layer) {
      if (assetLayer(layer)) return false;
      return badValue(layer) || (layer !== 'none' && layer !== '' &&
        !/^(?:repeating-)?(?:linear|radial|conic)-gradient\(.+\)$/i.test(layer));
    });
  }

  function kebab(prop) {
    return prop.replace(/[A-Z]/g, function(c) { return '-' + c.toLowerCase(); });
  }

  // sanitizeStyle keeps allow-listed properties with safe values and reports
  // what it dropped, so the editor and the AI see why a declaration is gone.
  function sanitizeStyle(style) {
    var clean = {};
    var dropped = [];
    if (!style || typeof style !== 'object') return { style: clean, dropped: dropped };
    Object.keys(style).forEach(function(prop) {
      var v = style[prop];
      if (typeof v === 'number') v = String(v);
      if (!Object.prototype.hasOwnProperty.call(STYLE_PROPS, prop) || typeof v !== 'string' || v.length > 400 || unsafeStyle(prop, v) ||
          (prop === 'position' && /fixed|sticky/i.test(v))) {
        dropped.push(prop);
        return;
      }
      var t = v.trim();
      if (t) clean[prop] = t;
    });
    return { style: clean, dropped: dropped };
  }

  // A node owns its definition across breakpoints. Never interpolate raw
  // keyframe text, even when compiling a document that bypassed normalize.
  function frameError(frames) {
    if (!frames || typeof frames.name !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(frames.name) ||
        /^(none|initial|inherit|unset|revert|revert-layer|default)$/i.test(frames.name)) return 'Use a CSS identifier for the animation name.';
    if (!Array.isArray(frames.stops) || !frames.stops.length) return 'Add a keyframe stop.';
    for (var i = 0; i < frames.stops.length; i++) {
      var stop = frames.stops[i];
      if (!stop || !/^(from|to|(?:\d+(?:\.\d+)?|\.\d+)%?)$/.test(stop.offset) ||
          !/^(string|number)$/.test(typeof stop.offset) || parseFloat(stop.offset) > 100) return 'Use from, to or an offset from 0 to 100%.';
      var clean = sanitizeStyle(stop.style);
      if (clean.dropped.length) return 'Unsupported keyframe declaration: ' + clean.dropped.map(kebab).join(', ');
      if (!Object.keys(clean.style).length) return 'Each stop needs a declaration.';
    }
    return '';
  }

  // ---- HTML blocks ---------------------------------------------------------
  // An html node is the hi-fi escape hatch: markup the stencils cannot say.
  // It is parsed in an inert <template> (no script runs, no image loads) and
  // rebuilt from an allowlist: no script, style, iframe, form, event handler,
  // id, or link to anything but http(s), mailto and in-page anchors. Inline
  // style goes through the same sanitizeStyle as every node.
  var HTML_TAGS = ('div span p a strong em b i u s small mark sub sup br hr ul ol li dl dt dd h1 h2 h3 h4 h5 h6 ' +
    'blockquote q cite code pre kbd img figure figcaption picture table caption thead tbody tfoot tr th td ' +
    'section header footer nav article aside main address time abbr button label input select option textarea ' +
    'details summary progress meter').split(' ').reduce(function(m, t) { m[t] = 1; return m; }, {});
  var HTML_DROP = { script: 1, style: 1, iframe: 1, frame: 1, frameset: 1, object: 1, embed: 1, link: 1, meta: 1,
    base: 1, template: 1, svg: 1, math: 1, noscript: 1, title: 1, head: 1, audio: 1, video: 1, source: 1, track: 1, canvas: 1, portal: 1 };
  var HTML_ATTRS = ('class alt title href src width height colspan rowspan scope type placeholder value checked ' +
    'disabled selected readonly name for role open max min datetime lang dir target rel loading').split(' ')
    .reduce(function(m, a) { m[a] = 1; return m; }, {});
  var INPUT_TYPES = { text: 1, email: 1, password: 1, search: 1, number: 1, tel: 1, url: 1, checkbox: 1, radio: 1, range: 1, date: 1, button: 1 };

  function styleText(css) {
    var obj = {};
    String(css).split(';').forEach(function(decl) {
      var i = decl.indexOf(':');
      if (i < 1) return;
      var prop = decl.slice(0, i).trim().toLowerCase().replace(/-([a-z])/g, function(m, c) { return c.toUpperCase(); });
      obj[prop] = decl.slice(i + 1).trim();
    });
    return render.declarations(sanitizeStyle(obj).style);
  }

  function safeHref(value) {
    if (typeof value !== 'string') return '';
    var v = value.trim();
    if (!v || /[\x00-\x1f\\]/.test(v) || /^\/\//.test(v)) return '';
    try {
      var url = new URL(v, 'https://board.invalid/');
      return /^https?:$/.test(url.protocol) ? v : '';
    } catch (err) { return ''; }
  }

  function pageClasses(doc) {
    var names = Object.create(null);
    var provenance = doc.redesign && doc.redesign.provenance;
    Object.keys(provenance || {}).forEach(function(id) {
      var p = provenance[id];
      if (p && Array.isArray(p.classes)) p.classes.forEach(function(c) {
        if (typeof c === 'string' && !/\s/.test(c)) names[c] = true;
      });
    });
    return names;
  }

  function richClasses(value, names) {
    return typeof value === 'string' ? value.split(/\s+/).filter(function(c) { return c && names[c]; }).join(' ') : '';
  }

  // sanitizeHTML returns the cleaned markup and a fragment built from it.
  function sanitizeHTML(markup, rich) {
    if (rich && markup.length > MAX_HTML) throw new Error('Rich text exceeds ' + MAX_HTML + ' markup characters.');
    var t = document.createElement('template');
    t.innerHTML = String(markup || '').slice(0, MAX_HTML);
    (function clean(parent, depth) {
      if (rich && depth > model.MAX_DEPTH) throw new Error('Rich text exceeds ' + model.MAX_DEPTH + ' levels.');
      Array.prototype.slice.call(parent.childNodes).forEach(function(c) {
        if (c.nodeType === 3) return;
        if (c.nodeType !== 1) { c.remove(); return; }
        var tag = c.localName;
        if (HTML_DROP[tag]) { c.remove(); return; }
        clean(c, depth + 1);
        var original = rich && rich.ids && rich.ids[c.getAttribute('data-b')];
        if (rich && (tag === 'b' || tag === 'i' || tag === 'div')) {
          var canonical = t.content.ownerDocument.createElement(tag === 'b' ? 'strong' : tag === 'i' ? 'em' : 'p');
          while (c.firstChild) canonical.appendChild(c.firstChild);
          parent.replaceChild(canonical, c);
          c = canonical;
          tag = c.localName;
        }
        if (rich ? !/^(p|a|strong|em|ul|ol|li|h[1-6]|br|span)$/.test(tag) : !HTML_TAGS[tag]) {
          while (c.firstChild) parent.insertBefore(c.firstChild, c);
          c.remove();
          return;
        }
        if (rich) {
          var href = tag === 'a' && safeHref(c.getAttribute('href'));
          var classes = tag === 'span' && richClasses(original ? original.richClass : c.getAttribute('class'), rich.classes);
          // Identity is session-local and never read from pasted attributes.
          if (original) c.boardNode = original;
          while (c.attributes.length) c.removeAttributeNode(c.attributes[0]);
          if (href) c.setAttribute('href', href);
          if (classes) c.setAttribute('class', classes);
          if ((tag === 'a' && !href || tag === 'span' && !classes) && !c.boardNode) {
            while (c.firstChild) parent.insertBefore(c.firstChild, c);
            c.remove();
          }
          return;
        }
        Array.prototype.slice.call(c.attributes).forEach(function(a) {
          var n = a.name.toLowerCase();
          var v = a.value;
          var ok = HTML_ATTRS[n] || /^aria-[a-z]+$/.test(n) || n === 'style';
          if (ok && n === 'href') ok = /^(https?:|mailto:|#|\/(?!\/))/i.test(v.trim());
          if (ok && n === 'src') ok = /^(https:|data:image\/(png|jpeg|gif|webp);base64,)/i.test(v.trim());
          if (ok && n === 'type' && tag === 'input') ok = !!INPUT_TYPES[v.toLowerCase()];
          if (ok && n === 'target') ok = v === '_blank';
          if (!ok) { c.removeAttribute(a.name); return; }
          if (n === 'style') {
            var st = styleText(v);
            if (st) c.setAttribute('style', st); else c.removeAttribute('style');
          }
        });
        if (tag === 'a' && c.getAttribute('target')) c.setAttribute('rel', 'noopener noreferrer');
      });
    })(t.content, 0);
    return { html: t.innerHTML, fragment: t.content };
  }

  return {
    ASSET_RE: ASSET_RE,
    MAX_HTML: MAX_HTML,
    STYLE_PROPS: STYLE_PROPS,
    badValue: badValue,
    tokenName: tokenName,
    tokenValue: tokenValue,
    tokenRef: tokenRef,
    validateTokens: validateTokens,
    tokenScopes: tokenScopes,
    blockRoot: blockRoot,
    imageLayers: imageLayers,
    assetLayer: assetLayer,
    kebab: kebab,
    sanitizeStyle: sanitizeStyle,
    frameError: frameError,
    safeHref: safeHref,
    pageClasses: pageClasses,
    richClasses: richClasses,
    sanitizeHTML: sanitizeHTML
  };
});
