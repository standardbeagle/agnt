// A copy of a component that stands on its own: its HTML and the CSS it uses.
window.__devtool_part('design-lib/copies', [
  'design-lib/limits', 'design-lib/css-values', 'design-lib/spacing'
], function(
  limits, cssValues, spacing
) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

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
    if (css.length > limits.SNAP_CSS) css = css.replace(/@font-face\s*\{[^}]*\}\n?/g, function(f) { if (f.length > 2048) { notes.push('fonts'); return ''; } return f; }); // inline fonts first
    if (css.length > limits.SNAP_CSS) { notes.push('rules'); css = css.slice(0, css.lastIndexOf('}\n', limits.SNAP_CSS) + 2); }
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
        if (state.nodes.length >= limits.SNAP_NODES || state.bytes > limits.SNAP_HTML) { state.cut = true; break; }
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
    if (markup.length > limits.SNAP_HTML * 3) return null;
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
      border: ['Top', 'Right', 'Bottom', 'Left'].map(function(s) { return cssValues.pxNum(cs['border' + s + 'Width']) || 0; }),
      margin: spacing.BOX_PROPS.slice(4, 8).map(function(p) { return cssValues.pxNum(cs[p]) || 0; }),
      padding: spacing.BOX_PROPS.slice(0, 4).map(function(p) { return cssValues.pxNum(cs[p]) || 0; }),
      notes: notes.filter(function(x, i, a) { return a.indexOf(x) === i; })
    };
  }

  return {
    fit: fit,
    snapshot: snapshot
  };
});
