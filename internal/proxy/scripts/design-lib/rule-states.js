// The states a component's rules declare: hover, focus, disabled.
window.__devtool_part('design-lib/rule-states', [
  'design-lib/css-values', 'design-lib/variables'
], function(
  cssValues, variables
) {
  'use strict';

  function pageDom() { return window.__devtool_page; }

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
        if (bg && variables.supports('color', bg)) st.bg = cssValues.colorHex(bg);
        if (fg && variables.supports('color', fg)) st.color = cssValues.colorHex(fg) || st.color;
        if (bc && variables.supports('color', bc)) st.border = st.border.replace(/^([\d.]+px [a-z]+ )#[0-9a-f]+$/, function(all, head) { var c = cssValues.colorHex(bc); return c ? head + c : all; });
        if (sh && variables.supports('box-shadow', sh)) st.shadow = sh === 'none' ? '' : sh.slice(0, 120);
        out = out || {};
        out[key] = st;
      });
    });
    if (!out) return null;
    Object.keys(out).forEach(function(k) { if (JSON.stringify(out[k]) === JSON.stringify(base)) delete out[k]; });
    return Object.keys(out).length ? out : null;
  }

  return {
    stateRules: stateRules,
    declaredStates: declaredStates
  };
});
