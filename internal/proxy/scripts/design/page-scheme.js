// The page's own colors, fonts and roles, and what clashes with them.
window.__devtool_part('design/page-scheme', [
  'design/design-state', 'design/alternatives-view'
], function(
  designState, alternativesView
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function notify(message, kind) {
    try {
      var t = window.__devtool_toast;
      if (!t) return;
      (t[kind || 'info'] || t.info)(message, 'Design mode');
    } catch (e) { /* toast unavailable — non-fatal */ }
  }

  // Extract a compact design-token scheme from the live DOM so generated
  // alternatives match the proxied app's look, plus every distinct colour seen
  // (the clash check's allow-list). Bounded element sample, fully guarded — any
  // failure yields {scheme: null, colors: []} rather than blocking design mode.
  function extractScheme(element) {
    try {
      var rank = function (counts, limit) {
        return Object.keys(counts)
          .sort(function (a, b) { return counts[b] - counts[a]; })
          .slice(0, limit);
      };
      var bump = function (counts, val) {
        if (!val) return;
        val = ('' + val).trim();
        if (!val || val === 'none' || val === 'normal' || val === 'auto') return;
        // Skip fully transparent / zero noise.
        if (val === 'rgba(0, 0, 0, 0)' || val === 'transparent' || val === '0px') return;
        counts[val] = (counts[val] || 0) + 1;
      };

      var palette = {}, families = {}, sizes = {}, weights = {},
          spacing = {}, radius = {}, shadows = {}, fills = {};

      // Sample: selected element + ancestors + a bounded slice of the document.
      var nodes = [];
      var n = element;
      while (n && n.nodeType === 1 && nodes.length < 20) { nodes.push(n); n = n.parentElement; }
      // The element's own subtree: its colours are on the page by definition.
      var own = element.querySelectorAll('*');
      for (var o = 0; o < own.length && o < 80; o++) nodes.push(own[o]);
      var all = pageDom.queryAll('*');
      var cap = Math.min(all.length, 400);
      var stride = Math.max(1, Math.floor(all.length / cap));
      for (var i = 0; i < all.length && nodes.length < 500; i += stride) { nodes.push(all[i]); }

      for (var j = 0; j < nodes.length; j++) {
        // agnt's own injected UI (the #__devtool-root host is `all: initial`:
        // a serif default face, black ink) is not the page's scheme.
        if (pageDom.isAgntNode(nodes[j])) continue;
        var cs;
        try { cs = pageDom.computed(nodes[j]); } catch (e) { continue; }
        if (!cs) continue;
        bump(palette, cs.color);
        bump(palette, cs.backgroundColor);
        bump(palette, cs.borderTopColor);
        bump(fills, cs.color);
        bump(fills, cs.backgroundColor);
        bump(families, cs.fontFamily);
        bump(sizes, cs.fontSize);
        bump(weights, cs.fontWeight);
        bump(spacing, cs.paddingTop);
        bump(spacing, cs.marginTop);
        bump(spacing, cs.gap);
        bump(radius, cs.borderTopLeftRadius);
        bump(shadows, cs.boxShadow);
      }

      var scheme = {
        palette: rank(palette, 8),
        fontFamilies: rank(families, 4),
        fontSizes: rank(sizes, 8),
        fontWeights: rank(weights, 5),
        spacing: rank(spacing, 8),
        radius: rank(radius, 6),
        shadows: rank(shadows, 4),
        cssVars: extractCSSVars()
      };

      var colors = Object.keys(palette).map(parseColor);
      Object.keys(scheme.cssVars).forEach(function (k) { colors.push(parseColor(scheme.cssVars[k])); });
      colors = colors.filter(Boolean);

      // Drop empties; return null if nothing usable so the agent prompt omits
      // the scheme block entirely.
      var hasAny = false;
      Object.keys(scheme).forEach(function (k) {
        var v = scheme[k];
        if (Array.isArray(v) && v.length === 0) { delete scheme[k]; }
        else if (k === 'cssVars' && (!v || Object.keys(v).length === 0)) { delete scheme[k]; }
        else { hasAny = true; }
      });
      return { scheme: hasAny ? scheme : null, colors: colors, roles: resolveRoles(scheme.cssVars || {}, fills) };
    } catch (e) {
      return { scheme: null, colors: [], roles: {} };
    }
  }

  // resolveRoles finds the page's real accent, by role before frequency:
  //   1. a custom property NAMED for the role (--accent, --acc, --brand,
  //      --primary, --color-primary, --brand-500 …), bare names first;
  //   2. the most common saturated fill on interactive elements (buttons,
  //      links), the colour the site actually uses for "act here";
  //   3. the most frequent saturated text/background colour — never a colour
  //      seen only as a border (a saturated --line once won "Emphasis").
  // Returns {accent: {value, cssVar?, source}} or {}.
  var ROLE_VAR = /^--(?:color-|clr-|c-)?(accent|acc|brand|primary)(?:[-_]?(\d+|color|main|base|default))?$/i;
  function resolveRoles(cssVars, fills) {
    var usable = function (v) {
      var c = parseColor(v);
      return c && c.a >= 0.9 && saturation(c) >= 0.25 ? c : null;
    };
    var names = Object.keys(cssVars || {}).filter(function (k) { return ROLE_VAR.test(k); });
    var suffix = function (k) { return ROLE_VAR.exec(k)[2] ? 1 : 0; };
    names.sort(function (a, b) { return suffix(a) - suffix(b); });
    var rootCS = null;
    try { rootCS = pageDom.computed(pageDom.html()); } catch (e) { rootCS = null; }
    for (var i = 0; i < names.length; i++) {
      var raw = (rootCS && rootCS.getPropertyValue(names[i]).trim()) || cssVars[names[i]];
      if (usable(raw)) return { accent: { value: raw, cssVar: names[i], source: 'css-var' } };
    }
    try {
      var counts = {};
      var ints = pageDom.queryAll('button, [role="button"], a[href], input[type="submit"]');
      for (var j = 0; j < ints.length && j < 80; j++) {
        if (pageDom.isAgntNode(ints[j])) continue;
        var cs = pageDom.computed(ints[j]);
        if (usable(cs.backgroundColor)) counts[cs.backgroundColor] = (counts[cs.backgroundColor] || 0) + 2;
        else if (usable(cs.color)) counts[cs.color] = (counts[cs.color] || 0) + 1;
      }
      var top = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
      if (top) return { accent: { value: top, source: 'interactive' } };
    } catch (e) { /* fall through */ }
    var ranked = Object.keys(fills || {}).sort(function (a, b) { return fills[b] - fills[a]; });
    for (var k = 0; k < ranked.length; k++) {
      if (usable(ranked[k])) return { accent: { value: ranked[k], source: 'fill' } };
    }
    return {};
  }

  // Read declared --* custom properties from :root rules of the HOST PAGE's
  // stylesheets (pageDom: agnt's sheets and --agnt-*/--devtool-* excluded).
  // Cross-origin sheets throw on cssRules access — skipped. Capped at 30.
  function extractCSSVars() {
    var vars = {};
    try {
      var sheets = pageDom.styleSheets(); // agnt's sheets already excluded
      for (var s = 0; s < sheets.length; s++) {
        var rules;
        try { rules = sheets[s].cssRules; } catch (e) { continue; }
        if (!rules) continue;
        for (var r = 0; r < rules.length; r++) {
          var rule = rules[r];
          if (!rule.selectorText || rule.selectorText.indexOf(':root') === -1) continue;
          var style = rule.style;
          if (!style) continue;
          for (var p = 0; p < style.length; p++) {
            var prop = style[p];
            if (prop && prop.indexOf('--') === 0 && !pageDom.isAgntProperty(prop) && Object.keys(vars).length < 30) {
              vars[prop] = style.getPropertyValue(prop).trim();
            }
          }
        }
      }
    } catch (e) { /* best-effort */ }
    return vars;
  }

  // ── Colour maths ────────────────────────────────────────────────────────────
  // parseColor reads hex, rgb()/rgba() and hsl()/hsla() (comma or space syntax)
  // into {r,g,b,a}. Anything else — names, var(), color-mix() — yields null.
  function parseColor(str) {
    var s = String(str || '').trim().toLowerCase(), m;
    if ((m = /^#([0-9a-f]{3,8})$/.exec(s))) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) h = h.replace(/./g, '$&$&');
      if (h.length !== 6 && h.length !== 8) return null;
      return {
        r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
      };
    }
    if (!(m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(s))) return null;
    var parts = m[2].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    var frac = function (v, scale) { return v.slice(-1) === '%' ? parseFloat(v) / 100 * scale : parseFloat(v); };
    var a = parts.length > 3 ? frac(parts[3], 1) : 1;
    var c;
    if (m[1].charAt(0) === 'r') {
      c = { r: frac(parts[0], 255), g: frac(parts[1], 255), b: frac(parts[2], 255), a: a };
    } else {
      c = hslToRgb(parseFloat(parts[0]), parseFloat(parts[1]) / 100, parseFloat(parts[2]) / 100, a);
    }
    return (isNaN(c.r) || isNaN(c.g) || isNaN(c.b) || isNaN(c.a)) ? null : c;
  }

  function hslToRgb(h, s, l, a) {
    h = ((h % 360) + 360) % 360 / 360;
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    var ch = function (t) {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return { r: ch(h + 1 / 3) * 255, g: ch(h) * 255, b: ch(h - 1 / 3) * 255, a: a };
  }

  function colorDistance(x, y) {
    var dr = x.r - y.r, dg = x.g - y.g, db = x.b - y.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function luminance(c) {
    var lin = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  function contrastRatio(x, y) {
    var a = luminance(x), b = luminance(y);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  function saturation(c) {
    var max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b);
    return max === 0 ? 0 : (max - min) / max;
  }

  // ── Scheme clash check ──────────────────────────────────────────────────────
  // An alternative may only use colours the page already renders (within
  // COLOR_TOLERANCE, so rounding and alpha variants pass) and font families the
  // page already loads. Literals are read from style attributes, <style> blocks
  // and SVG paint attributes; var(--…) and keywords always pass.
  var COLOR_TOLERANCE = 24;
  var GENERIC_FONTS = ['inherit', 'initial', 'unset', 'serif', 'sans-serif', 'monospace', 'system-ui',
    'ui-sans-serif', 'ui-serif', 'ui-monospace', 'cursive', 'fantasy', '-apple-system'];
  var CLASH_HINT = 'Use only the page palette, its CSS variables (var(--…)) and its font families; ' +
    'prefer the classes the page already uses.';

  function styleContexts(text) {
    var out = [], m;
    var attr = /\b(?:style|fill|stroke|color|bgcolor|stop-color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    while ((m = attr.exec(text))) out.push(m[1] != null ? m[1] : m[2]);
    var block = /<style[^>]*>([\s\S]*?)<\/style>/gi;
    while ((m = block.exec(text))) out.push(m[1]);
    return out;
  }

  // findSchemeClashes returns a human-readable entry per off-scheme literal in
  // the alternative's markup (plus its wrapper style). Empty when the page gave
  // us nothing to judge against.
  function findSchemeClashes(markup, wrapperStyle) {
    var colors = designState.state.pageColors || [];
    if (!colors.length) return [];
    var css = styleContexts(markup);
    if (wrapperStyle) css.push(wrapperStyle);
    css = css.join(';');
    var clashes = [], seen = {}, m;
    var lit = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^()]*\)/gi;
    while ((m = lit.exec(css))) {
      var c = parseColor(m[0]);
      if (!c || c.a === 0 || seen[m[0]]) continue;
      seen[m[0]] = true;
      var near = colors.some(function (p) { return colorDistance(p, c) <= COLOR_TOLERANCE; });
      if (!near) clashes.push('colour ' + m[0]);
    }
    var fams = ((designState.state.scheme && designState.state.scheme.fontFamilies) || []).join(',').toLowerCase();
    if (fams) {
      var ff = /font-family\s*:\s*([^;}"]+)/gi;
      while ((m = ff.exec(css))) {
        var first = m[1].split(',')[0].trim().replace(/^['"]|['"]$/g, '').toLowerCase();
        if (!first || first.indexOf('var(') === 0 || GENERIC_FONTS.indexOf(first) !== -1) continue;
        if (fams.indexOf(first) === -1 && !seen['f:' + first]) {
          seen['f:' + first] = true;
          clashes.push('font ' + first);
        }
      }
    }
    return clashes;
  }

  // rejectClash records refused options. With the panel open the refusal is
  // an inline card (persistent, with the offending values and the nearest
  // page values); with no panel to draw into, it falls back to a toast so the
  // refusal is never silent.
  function rejectClash(entries, batch) {
    entries = entries.filter(function (e) { return e && e.clashes && e.clashes.length; });
    if (!entries.length) return null;
    if (designState.state.panel) {
      designState.state.refusals = (designState.state.refusals || []).concat(entries).slice(-5);
      designState.state.guardCollapsed = false;
      var n = entries.length;
      alternativesView.setStatus('Refused ' + n + ' option' + (n === 1 ? '' : 's') + ' · off the page scheme', 'error');
      alternativesView.renderPreview();
    } else {
      var all = [];
      entries.forEach(function (e) { all = all.concat(e.clashes); });
      notify('AI option rejected — off the page scheme: ' + all.slice(0, 3).join(', '), 'warning');
    }
    if (batch) return null;
    return { error: 'off-scheme', clashes: entries[0].clashes, hint: CLASH_HINT };
  }

  function metaName(meta) {
    if (!meta || typeof meta !== 'object') return '';
    var n = meta.name || (meta.note ? String(meta.note).split(/\s+[—–-]\s+/)[0] : '');
    return String(n || '').trim();
  }

  return {
    extractScheme: extractScheme,
    parseColor: parseColor,
    colorDistance: colorDistance,
    contrastRatio: contrastRatio,
    saturation: saturation,
    COLOR_TOLERANCE: COLOR_TOLERANCE,
    GENERIC_FONTS: GENERIC_FONTS,
    CLASH_HINT: CLASH_HINT,
    findSchemeClashes: findSchemeClashes,
    rejectClash: rejectClash,
    metaName: metaName
  };
});
