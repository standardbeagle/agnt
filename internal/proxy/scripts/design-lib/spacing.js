// The spacing a page's boxes use.
window.__devtool_part('design-lib/spacing', [
  'design-lib/shared', 'design-lib/css-values', 'design-lib/component-kind'
], function(
  shared, cssValues, componentKind
) {
  'use strict';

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
          if (m && componentKind.UTILITY.test(m[1]) && !SPACE_UTILITY.test(m[1])) out[m[1]] = true;
        });
      } else if (r.cssRules) spacingClasses(r.cssRules, out);
    }
    return out;
  }

  // kindClasses splits an element's classes into the ones that name a kind
  // and the ones that name a variant of it.
  function kindClasses(el) {
    var out = { kinds: [], mods: [] };
    (el.getAttribute('class') || '').split(/\s+/).forEach(function(c) {
      if (!/^[A-Za-z_][\w-]{1,59}$/.test(c) || (componentKind.UTILITY.test(c) && !shared.ownNames[c])) return;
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
        return cs[p] === 'normal' || !cs[p] ? '0px' : (cssValues.pxNum(cs[p]) === null ? '-' : cssValues.pxToken(cssValues.pxNum(cs[p])));
      }
      if (typed) {
        var v;
        try { v = typed.get(kebab(p)); } catch (e) { v = null; }
        if (v && (v.value === 'auto' || v.unit === 'percent' || /%/.test('' + v))) return '-';
      }
      var n = cssValues.pxNum(cs[p]);
      if (n === null) n = cs[p] === '0' || !cs[p] ? 0 : NaN;
      if (isNaN(n)) return '-';
      if (n === 0 && ((i === 4 && !el.previousElementSibling) || (i === 6 && !el.nextElementSibling))) return '-';
      return cssValues.pxToken(n);
    });
  }

  function recordBox(boxes, el, cs) {
    if (el.namespaceURI && el.namespaceURI.indexOf('svg') >= 0) return;
    if (/^(?:html|body|br|wbr|option|optgroup|col|colgroup|source|track)$/.test(el.localName)) return;
    var kind = boxKinds(el);
    if (!kind.keys.length) return;
    var values = boxValues(el, cs);
    if (values.every(function(v) { return v === '-'; })) return;
    var fs = cssValues.pxNum(cs.fontSize) || 0;
    var id = kind.keys.join(',') + '|' + kind.mods.join(',') + '|' + values.join(' ') + '|' + fs;
    var b = boxes[id];
    if (!b) b = boxes[id] = { k: kind.keys, m: kind.mods, v: values, fs: fs, n: 0, el: el };
    b.n++;
  }

  return {
    cssIdent: cssIdent,
    spacingClasses: spacingClasses,
    BOX_PROPS: BOX_PROPS,
    recordBox: recordBox
  };
});
