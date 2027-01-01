// The widths at which the page's own styles change.
window.__devtool_part('responsive/breakpoints', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;

  /**
   * The page's own width breakpoints, parsed from @media rules (min-/max-width
   * and range syntax, px or em/rem at 16px). Sorted, unique, in px.
   */
  function parseBreakpoints(win) {
    var seen = {};
    var out = [];
    function add(v) {
      v = Math.round(v);
      if (v >= 200 && v <= 4000 && !seen[v]) { seen[v] = true; out.push(v); }
    }
    function scanText(t) {
      var re = /(?:(?:min|max)-width\s*:\s*|width\s*[<>]=?\s*)(\d*\.?\d+)(px|em|rem)/gi;
      var m;
      while ((m = re.exec(t)) !== null) {
        var v = parseFloat(m[1]);
        add(m[2].toLowerCase() === 'px' ? v : v * 16);
      }
    }
    function walk(rules, depth) {
      if (!rules || depth > 8) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (!r) continue;
        if (r.media && r.media.mediaText) scanText(r.media.mediaText);
        if (r.styleSheet) { try { walk(r.styleSheet.cssRules, depth + 1); } catch (e) { /* x-origin */ } }
        if (r.cssRules) walk(r.cssRules, depth + 1);
      }
    }
    var sheets;
    try { sheets = pageDom.forWindow(win).styleSheets(); } catch (e) { return out; } // agnt's sheets excluded
    for (var s = 0; sheets && s < sheets.length; s++) {
      try { walk(sheets[s].cssRules, 0); } catch (e) { /* cross-origin */ }
    }
    out.sort(function(a, b) { return a - b; });
    return out;
  }

  return {
    parseBreakpoints: parseBreakpoints
  };
});
