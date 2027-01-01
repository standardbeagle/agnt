// The CSS variables a page uses, and for what.
window.__devtool_part('design-lib/variables', ['design-lib/css-values'], function(cssValues) {
  'use strict';

  // plainVar is a custom property that is plainly a colour, a length or a
  // gradient, and null for any other: a property can hold any text of the app.
  function plainVar(raw, rem) {
    var entry = { raw: raw.slice(0, 200) };
    if (/^(repeating-)?(linear|radial|conic)-gradient\([^"'<>]*\)$/i.test(raw)) return entry;
    var len = /^(-?[\d.]+)(px|rem)$/.exec(raw);
    if (len) { entry.length = cssValues.pxToken(parseFloat(len[1]) * (len[2] === 'rem' ? rem : 1)); return entry; }
    if (!supports('color', raw)) return null;
    var hex = cssValues.colorHex(raw);
    if (hex.charAt(0) !== '#') return null;
    entry.color = hex;
    return entry;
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

  return {
    plainVar: plainVar,
    supports: supports,
    collectVarUses: collectVarUses
  };
});
