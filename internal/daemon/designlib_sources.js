// Source lookup for the states crawl, in the content frame's isolated world
// of the ordinary crawl session after rendering. It fetches stylesheets and
// maps same-origin only, through the shared source map reader, and keeps
// them here between the two passes. Go resolves files in between.
window.__agnt_sources = (function(sm) {
  'use strict';
  var sheets = [], lookups = 4000, tool = '';
  var maxContent = 2 << 20, totalContent = 4 << 20;

  function reason(e) { return String(e && e.message || e || 'source lookup failed').slice(0, 200); }

  function keyOf(sheet, hit) {
    var id = sheet.maps.indexOf(hit.map);
    if (id < 0) { id = sheet.maps.length; sheet.maps.push(hit.map); }
    return id + ':' + hit.index;
  }

  function find(map, at) {
    if (--lookups < 0) throw new Error('source lookup budget');
    return sm.lookup(map, at.line, at.column);
  }

  // Pass one: fetch, check the generated side, look up every position and
  // report each source the positions land in.
  async function prepare(requests) {
    sheets = [];
    tool = '';
    var out = [];
    for (var r = 0; r < requests.length; r++) {
      var req = requests[r], sheet = { maps: [], items: [] }, entry = { reason: '', map: '', sources: [] };
      sheets.push(sheet);
      out.push(entry);
      try {
        // A <style> element's text came with the request: it has no URL of
        // its own, and its page may not be the one on screen now.
        var url = sm.local(req.url, location.href);
        var css = req.text || await sm.fetchText(url, false);
        var banner = sm.comments(css), mapURL = banner.url || req.map || '';
        if (!mapURL) tool = tool || banner.tool;
        if (!mapURL) { entry.reason = 'no source map'; continue; }
        entry.map = /^data:/i.test(mapURL) ? url : new URL(mapURL, url).href;
        sheet.map = await sm.loadMap(mapURL, url);
        var tree = sm.tree(css, false);
        var seen = {};
        sheet.items = req.items.map(function(item) {
          var at = item.unique ? sm.unique(css, item.selector, item.line) : { line: item.line, column: item.column };
          if (!at) return { reason: sm.reasons.changed };
          var gen = sm.generated(css, { tree: tree, line: at.line, column: at.column, selector: item.selector, decls: item.decls });
          if (gen.reason) return { reason: gen.reason };
          var state = { gen: gen, decls: [] };
          if (gen.rule.reason) state.reason = gen.rule.reason;
          else {
            state.hit = find(sheet.map, gen.rule.at);
            if (!state.hit) state.reason = sm.reasons.unmapped;
          }
          state.decls = gen.decls.map(function(d) { return d.reason ? null : find(sheet.map, d.at); });
          [state.hit].concat(state.decls).forEach(function(hit) {
            if (!hit) return;
            var key = keyOf(sheet, hit);
            if (seen[key]) return;
            seen[key] = true;
            var m = hit.map, name = m.sources[hit.index];
            if (m.sourceRoot != null && typeof m.sourceRoot !== 'string') throw new Error('invalid source map');
            var source = { key: key, name: typeof name === 'string' ? name : '', root: m.sourceRoot || '', content: null };
            var content = m.sourcesContent && m.sourcesContent[hit.index];
            if (typeof content === 'string') {
              if (content.length > maxContent || content.length > totalContent) source.large = true;
              else { totalContent -= content.length; source.content = content; }
            }
            entry.sources.push(source);
          });
          return state;
        });
      } catch (e) {
        entry.reason = reason(e);
        entry.sources = [];
        sheet.items = [];
      }
    }
    return out;
  }

  // Pass two: verify against the text Go chose for each usable source:
  // true for the map's sourcesContent, a string for the file on disk.
  function finish(usable) {
    return sheets.map(function(sheet, r) {
      var verdicts = usable[r] || {};
      return sheet.items.map(function(state) {
        if (!state || state.reason && !state.hit) return { rule: { reason: state ? state.reason : sm.reasons.changed }, decls: [] };
        function check(hit, property) {
          var key = keyOf(sheet, hit), text = verdicts[key];
          if (text === undefined) return { key: key };
          var m = hit.map;
          if (text === true) text = m.sourcesContent[hit.index];
          var result = sm.original(text, m.sources[hit.index], hit, state.gen.rule, property);
          return { key: key, line: result.line || 0, reason: result.reason || '' };
        }
        var decls = state.decls.map(function(hit, i) {
          if (!hit) return null;
          var d = check(hit, state.gen.decls[i].property);
          return d.line ? { key: d.key, line: d.line } : null;
        });
        return { rule: check(state.hit, ''), decls: decls };
      });
    });
  }

  return { prepare: prepare, finish: finish, hint: function() { return sm.mapHint(tool); } };
})(window.__devtool_source_map);
