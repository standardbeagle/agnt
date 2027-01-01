// Which style rule stops an element from shrinking.
window.__devtool_part('responsive/constraints', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;

  // collectStyleRules flattens the document's same-origin style rules, keeping
  // rules inside @media blocks that match the current (framed) viewport and
  // descending into @supports / @layer / @import. Cross-origin sheets throw on
  // cssRules access and are skipped.
  function collectStyleRules(win) {
    var out = [];
    var sheets;
    try { sheets = pageDom.forWindow(win).styleSheets(); } catch (e) { return out; } // agnt's sheets excluded
    if (!sheets) return out;
    function mediaMatches(media) {
      var text = media && (media.mediaText !== undefined ? media.mediaText : String(media));
      if (!text) return true;
      try { return win.matchMedia(text).matches; } catch (e) { return true; }
    }
    function walk(rules, depth) {
      if (!rules || depth > 8) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (!r) continue;
        if (typeof r.selectorText === 'string' && r.style) { out.push(r); continue; }
        if (r.styleSheet) { // @import
          if (mediaMatches(r.media)) {
            try { walk(r.styleSheet.cssRules, depth + 1); } catch (e) { /* cross-origin */ }
          }
          continue;
        }
        if (r.media && r.cssRules) { // @media
          if (mediaMatches(r.media)) walk(r.cssRules, depth + 1);
          continue;
        }
        if (r.cssRules) walk(r.cssRules, depth + 1); // @supports, @layer
      }
    }
    for (var s = 0; s < sheets.length; s++) {
      var rules;
      try { rules = sheets[s].cssRules; } catch (e) { continue; }
      walk(rules, 0);
    }
    return out;
  }

  // specifiedValue returns the author-specified value of prop for el: the last
  // matching rule in document order (an !important declaration beats a normal
  // one), then the inline style. Specificity is not ranked — this names the
  // rule to look at, it does not re-implement the cascade.
  function specifiedValue(el, prop, rules) {
    var val = '';
    var imp = false;
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      var v;
      try { v = r.style.getPropertyValue(prop); } catch (e) { continue; }
      if (!v) continue;
      var m = false;
      try { m = el.matches(r.selectorText); } catch (e) { m = false; }
      if (!m) continue;
      var pri = r.style.getPropertyPriority(prop) === 'important';
      if (pri || !imp) { val = v; imp = imp || pri; }
    }
    try {
      var inl = el.style && el.style.getPropertyValue(prop);
      if (inl && (!imp || el.style.getPropertyPriority(prop) === 'important')) val = inl;
    } catch (e) { /* no inline style */ }
    return String(val || '').trim();
  }

  // splitTopLevel splits a track list on whitespace outside (), [].
  function splitTopLevel(s) {
    var out = [];
    var depth = 0;
    var cur = '';
    s = String(s || '');
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
      if (depth === 0 && /\s/.test(ch)) {
        if (cur) { out.push(cur); cur = ''; }
        continue;
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }

  // splitArgs splits "a, b" on top-level commas.
  function splitArgs(s) {
    var out = [];
    var depth = 0;
    var cur = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  function pxValue(t) {
    var m = /^(-?\d*\.?\d+)px$/i.exec(String(t || '').trim());
    return m ? parseFloat(m[1]) : null;
  }

  // classifyTrack: {fixed: px} for a px track or a minmax() with a px minimum;
  // {shrink: true} when the track may shrink to nothing (minmax(0, …), %);
  // {content: true} when its minimum is its content (fr, auto, min-content…).
  function classifyTrack(t) {
    t = String(t || '').trim().toLowerCase();
    var px = pxValue(t);
    if (px !== null) return { fixed: px };
    var mm = /^minmax\((.*)\)$/.exec(t);
    if (mm) {
      var args = splitArgs(mm[1]);
      var lo = args[0] || '';
      var lpx = pxValue(lo);
      if (lpx !== null && lpx > 0) return { fixed: lpx };
      if (lo === '0' || lpx === 0 || /%$/.test(lo)) return { shrink: true };
      return { content: true };
    }
    if (/%$/.test(t)) return { shrink: true };
    return { content: true };
  }

  // parseTracks expands a grid-template-columns value into classified tracks.
  // repeat(N, …) expands; repeat(auto-fit|auto-fill, …) reports its minimum.
  function parseTracks(spec) {
    var res = { tracks: [], autoMin: null };
    if (!spec || spec === 'none' || /subgrid|masonry/.test(spec)) return res;
    var toks = splitTopLevel(spec);
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t.charAt(0) === '[') continue; // line names
      var rep = /^repeat\((.*)\)$/i.exec(t);
      if (rep) {
        var args = splitArgs(rep[1]);
        var count = parseInt(args[0], 10);
        var inner = splitTopLevel(args.slice(1).join(',')).filter(function(x) { return x.charAt(0) !== '['; });
        if (isNaN(count)) {
          for (var a = 0; a < inner.length; a++) {
            var c = classifyTrack(inner[a]);
            if (c.fixed) res.autoMin = Math.max(res.autoMin || 0, c.fixed);
          }
          continue;
        }
        for (var n = 0; n < Math.min(count, 64); n++) {
          for (var k = 0; k < inner.length; k++) res.tracks.push(classifyTrack(inner[k]));
        }
        continue;
      }
      res.tracks.push(classifyTrack(t));
    }
    return res;
  }

  // shortName: '#id', '.class' for a div/span, 'tag.class', or 'tag'.
  function shortName(el) {
    if (!el || !el.tagName) return '?';
    var tag = el.tagName.toLowerCase();
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return '#' + el.id;
    var cls = '';
    if (typeof el.className === 'string') {
      var parts = el.className.split(/\s+/).filter(function(c) { return c && c.indexOf('__devtool') !== 0; });
      cls = parts[0] || '';
    }
    if (cls) return (tag === 'div' || tag === 'span') ? '.' + cls : tag + '.' + cls;
    return tag;
  }

  function trackItemName(el, index) {
    var kids = el.children || [];
    var child = kids[index];
    return child ? shortName(child) : '';
  }

  // constraintFor returns the width-pinning constraint el carries, or null.
  // Strong kinds name an explicit px value; weak kinds (columns, flex-row,
  // nowrap) only count when the element really is wider than it should be.
  function constraintFor(el, win, viewportWidth, rules, flagged) {
    var style;
    try { style = win.getComputedStyle(el); } catch (e) { return null; }
    if (!style || style.display === 'none' || style.display === 'contents') return null;

    // Computed min-width is the px value in browsers; the specified value
    // covers engines that do not resolve it (jsdom reports 0px).
    var minW = Math.max(pxValue(style.minWidth) || 0, pxValue(specifiedValue(el, 'min-width', rules)) || 0);
    if (minW !== null && minW > viewportWidth * 0.5) {
      return {
        kind: 'min-width', property: 'min-width', value: minW + 'px', weight: minW,
        label: 'min-width ' + Math.round(minW) + 'px',
        title: 'Can\'t shrink below ' + Math.round(minW) + 'px',
        fix: 'min-width: 0 at this width, or wrap it in an overflow-x: auto container',
        relax: 'min-width: 0 !important;'
      };
    }

    var display = style.display || '';
    if (display === 'grid' || display === 'inline-grid') {
      var spec = specifiedValue(el, 'grid-template-columns', rules);
      var parsed = parseTracks(spec);
      var fixedSum = 0;
      var fixedIdx = [];
      var shrinkable = false;
      for (var i = 0; i < parsed.tracks.length; i++) {
        var tr = parsed.tracks[i];
        if (tr.fixed) { fixedSum += tr.fixed; fixedIdx.push(i); }
        if (tr.shrink) shrinkable = true;
      }
      var n = parsed.tracks.length;
      var relaxGrid = 'grid-template-columns: minmax(0, 1fr) !important;';
      if (fixedSum > 0 && (n >= 2 || fixedSum > viewportWidth * 0.5)) {
        var vals = fixedIdx.map(function(ix) { return Math.round(parsed.tracks[ix].fixed); });
        var item = fixedIdx.length === 1 ? trackItemName(el, fixedIdx[0]) : '';
        return {
          highlightEl: fixedIdx.length === 1 ? (el.children || [])[fixedIdx[0]] || null : null,
          kind: 'grid-fixed-track', property: 'grid-template-columns', value: spec, weight: fixedSum,
          label: 'fixed ' + vals.join(' + ') + 'px column' + (vals.length > 1 ? 's' : '') + (item ? ' (' + item + ')' : ''),
          title: 'Fixed ' + vals.join(' + ') + 'px column' + (vals.length > 1 ? 's' : '') + (item ? ' (' + item + ')' : '') + ' never collapse' + (vals.length > 1 ? '' : 's'),
          fix: 'collapse to one column at this width: grid-template-columns: minmax(0, 1fr)',
          relax: relaxGrid
        };
      }
      if (parsed.autoMin && parsed.autoMin > viewportWidth * 0.5) {
        return {
          kind: 'grid-columns', property: 'grid-template-columns', value: spec, weight: parsed.autoMin,
          label: 'columns at least ' + Math.round(parsed.autoMin) + 'px wide',
          title: 'Columns stay at least ' + Math.round(parsed.autoMin) + 'px wide',
          fix: 'lower the minmax() minimum, e.g. minmax(min(100%, ' + Math.round(parsed.autoMin) + 'px), 1fr)',
          relax: relaxGrid
        };
      }
      if (n >= 2 && !shrinkable && flagged) {
        return {
          kind: 'grid-columns', property: 'grid-template-columns', value: spec, weight: n,
          label: n + ' columns that never stack',
          title: n + ' columns never stack',
          fix: 'stack them at this width: grid-template-columns: 1fr (or repeat(auto-fit, minmax(…, 1fr)))',
          relax: relaxGrid
        };
      }
    }

    var specW = specifiedValue(el, 'width', rules);
    var wpx = pxValue(specW);
    if (wpx !== null && wpx > viewportWidth * 0.5) {
      var maxW = pxValue(style.maxWidth);
      if (maxW === null || maxW > viewportWidth) {
        return {
          kind: 'fixed-width', property: 'width', value: specW, weight: wpx,
          label: 'width ' + Math.round(wpx) + 'px',
          title: 'Fixed at ' + Math.round(wpx) + 'px wide',
          fix: 'max-width: 100% (or a fluid width) instead of a fixed px width',
          relax: 'width: auto !important; max-width: 100% !important;'
        };
      }
    }

    var overflowsSelf = el.scrollWidth > el.clientWidth + 1;
    if ((display === 'flex' || display === 'inline-flex') &&
        String(style.flexDirection || 'row').indexOf('row') === 0 &&
        (style.flexWrap || 'nowrap') === 'nowrap' && overflowsSelf) {
      var count = (el.children || []).length;
      return {
        kind: 'flex-nowrap', property: 'flex-wrap', value: 'nowrap', weight: el.scrollWidth - el.clientWidth,
        label: count + ' item' + (count === 1 ? '' : 's') + ' in a row that never wraps',
        title: 'Row of ' + count + ' item' + (count === 1 ? '' : 's') + ' never wraps',
        fix: 'flex-wrap: wrap at this width',
        relax: 'flex-wrap: wrap !important;'
      };
    }

    var ws = style.whiteSpace || '';
    if (flagged && (ws === 'nowrap' || ws === 'pre') && el.textContent && el.textContent.trim()) {
      return {
        kind: 'nowrap', property: 'white-space', value: ws, weight: el.scrollWidth,
        label: 'text set to white-space: ' + ws,
        title: 'Text never wraps',
        fix: 'allow wrapping: white-space: normal (or truncate with text-overflow: ellipsis)',
        relax: 'white-space: normal !important;'
      };
    }
    return null;
  }

  return {
    collectStyleRules: collectStyleRules,
    parseTracks: parseTracks,
    shortName: shortName,
    constraintFor: constraintFor
  };
});
