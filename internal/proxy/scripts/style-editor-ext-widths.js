// Widths are whole CSS pixels, the same domain as responsive mode's slider.
window.__devtool_style_editor_ext_register('widths', function(host) {
  'use strict';

  var initialSize;
  function initialPixels() {
    if (initialSize !== undefined) return initialSize;
    initialSize = null;
    var probe = document.createElement('span');
    probe.style.cssText = 'display:none!important;font-size:initial!important';
    try {
      document.documentElement.appendChild(probe);
      var value = window.getComputedStyle(probe).fontSize;
      if (/^(?:\d*\.)?\d+px$/.test(value) && parseFloat(value) > 0) initialSize = parseFloat(value);
    } catch (e) {
      return null;
    } finally {
      probe.remove();
    }
    return initialSize;
  }

  function text(lo, hi) {
    if (lo === hi) return lo + 'px';
    if (hi === Infinity) return lo ? lo + 'px and up' : 'All widths';
    return lo ? lo + '–' + hi + 'px' : 'below ' + (hi + 1) + 'px';
  }

  // Consume the entire query. In particular, neither a comma list nor
  // "not" nor an orientation constraint proves a width-only override.
  function parse(label) {
    var query = label.replace(/^@media\s+/i, '').replace(/^(?:only\s+)?(?:screen|all)\s+and\s+/i, '');
    if (/\dr?em\b/i.test(query) && !initialPixels()) return null;
    var parts = query.toLowerCase().split(/\s+and\s+/);
    var lo = 0, hi = Infinity;
    var reverse = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' };
    function bound(op, length) {
      var n = parseFloat(length) * (/em$/.test(length) ? initialSize : 1);
      if (op === '>' || op === '>=' || op === '=') lo = Math.max(lo, op === '>' ? Math.floor(n) + 1 : Math.ceil(n));
      if (op === '<' || op === '<=' || op === '=') hi = Math.min(hi, op === '<' ? Math.ceil(n) - 1 : Math.floor(n));
    }
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].replace(/\s/g, '');
      var classic = /^\((?:(min|max)-)?width:((?:\d*\.)?\d+(?:px|r?em))\)$/.exec(part);
      if (classic) {
        bound(classic[1] === 'min' ? '>=' : classic[1] === 'max' ? '<=' : '=', classic[2]);
        continue;
      }
      var m = /^\((?:((?:\d*\.)?\d+(?:px|r?em))([<>]=?|=))?width(?:([<>]=?|=)((?:\d*\.)?\d+(?:px|r?em)))?\)$/.exec(part);
      if (!m || (!m[1] && !m[4]) || (m[1] && m[4] && (m[2][0] !== m[3][0] || m[2] === '='))) return null;
      if (m[1]) bound(reverse[m[2]], m[1]);
      if (m[4]) bound(m[3], m[4]);
    }
    return lo <= hi ? { lo: lo, hi: hi, text: text(lo, hi), label: label } : null;
  }

  function ranges(element, property) {
    var unknownSize = false, unknownQuery = false;
    var edges = [0], queries = [], entries = [], byLabel = Object.create(null);
    var incomplete = host.widthRules(element, property, entries, function(label) {
      // Only width conditions can define ladder edges. Mixed conditions
      // still go through the full parser and cannot prove coverage.
      if (!/\bwidth\b/i.test(label) || label in byLabel) return;
      var q = byLabel[label] = parse(label);
      if (!q) {
        unknownQuery = true;
        if (initialSize === null && /\dr?em\b/i.test(label)) unknownSize = true;
        return;
      }
      queries.push(q);
      if (edges.indexOf(q.lo) < 0) edges.push(q.lo);
      if (q.hi !== Infinity && edges.indexOf(q.hi + 1) < 0) edges.push(q.hi + 1);
    });
    if (unknownSize) return [];
    edges.sort(function(a, b) { return a - b; });
    queries.sort(function(a, b) { return b.lo - a.lo || a.hi - b.hi; });
    return edges.map(function(lo, index) {
      var hi = (edges[index + 1] || Infinity) - 1;
      function contains(q) { return q && lo >= q.lo && lo <= q.hi; }
      var winner, base;
      entries.forEach(function(entry) {
        if (entry.media && !contains(byLabel[entry.media])) return;
        if (!entry.media && host.wins(entry, base)) base = entry;
        if (host.wins(entry, winner)) winner = entry;
      });
      var source = winner && winner.media || '';
      var candidates = queries.filter(contains);
      var scope = source || (candidates.length ? candidates[0].label : '');
      return { lo: lo, hi: hi, text: text(lo, hi), source: source || 'Base', scope: scope,
        uncertain: !!incomplete || unknownQuery, value: winner && winner.value, base: base, winner: winner };
    });
  }

  function annotate(ch, el, changes) {
    delete ch.widths;
    delete ch.overriddenAt;
    delete ch.hiddenBase;
    if (/^@media /.test(ch.scope)) {
      var q = parse(host.scopeCondition(ch.scope));
      if (q) ch.widths = q.text;
    } else if ((!ch.scope || ch.scope === 'inline') && el && el.isConnected) {
      var overrides = [];
      var list = ranges(el, ch.property);
      var width = parseFloat(ch.renderedAt);
      var covered = list.length > 0;
      list.forEach(function(r) {
        if (r.uncertain || !r.base || !r.winner || !r.winner.media || (ch.rule && r.base.rule !== ch.rule)) covered = false;
        if (ch.renderedAt === width + 'px' && width >= r.lo && width <= r.hi &&
            !r.uncertain && r.winner && r.winner.media && r.value === ch.original) {
          ch.renderedAt += ' from ' + r.source;
        }
        if (r.uncertain || !r.winner || !r.winner.media || (ch.rule && (!r.base || r.base.rule !== ch.rule))) return;
        // Only an edit to this winner on this element covers this range.
        if (changes && changes.some(function(other) {
          return other.property === ch.property && other.scope === r.source && other.kind !== 'revert';
        })) return;
        var prev = overrides[overrides.length - 1];
        if (prev && prev.hi + 1 === r.lo && prev.source === r.source) prev.hi = r.hi;
        else overrides.push(r);
      });
      if (covered && overrides.length) ch.hiddenBase = true;
      if (overrides.length) ch.overriddenAt = overrides.map(function(r) {
        return text(r.lo, r.hi) + ' by ' + r.source;
      }).join(', ');
    }
  }

  function render(panel, element, property, width, edits) {
    var bar = panel.querySelector('[data-width-ladder]');
    if (!bar || !element) return;
    var list = ranges(element, property);
    bar.textContent = '';
    bar.style.display = list.some(function(r) { return r.scope; }) ? 'flex' : 'none';
    var truncate = 'overflow:hidden;white-space:nowrap;text-overflow:ellipsis';
    var label = bar.appendChild(host.ui.caption(property));
    label.title = property;
    label.style.cssText += 'flex:none;max-width:25%;' + truncate;
    var chips = bar.appendChild(document.createElement('div'));
    chips.style.cssText = 'display:flex;flex:1;min-width:0;flex-wrap:wrap;gap:4px';
    list.forEach(function(r) {
      var current = width >= r.lo && width <= r.hi;
      var button = host.ui.button((current ? '● ' + width + 'px · ' : '') + r.text, function() {
        host.chooseWidth(r.scope, r.lo, r.hi);
      });
      button.style.cssText += 'height:auto;min-height:28px;display:block;' + truncate;
      button.style.flex = current ? '1 1 auto' : '1 1 94px';
      button.dataset.widthScope = r.scope;
      if (current) {
        button.setAttribute('aria-current', 'true');
        button.style.cssText += ';background:#eef2ff;border-color:#6366f1 !important';
      }
      // The range is the button's first line, so the detail names only the
      // kind of rule (Base or @media); the full query stays in the title.
      var kind = r.source === 'Base' ? 'Base' : r.source.split(' ')[0];
      var edit = (edits || []).filter(function(ch) {
        return ch.property === property && (ch.scope || 'inline') === (r.scope || 'inline');
      })[0];
      var value = edit ? edit.original + ' → ' + edit.current : r.value;
      var detail = host.ui.caption(kind + (value ? ' · ' + value : ''));
      detail.dataset.widthSource = r.source;
      detail.style.cssText += 'display:block;' + truncate;
      button.title = button.textContent + ' · ' + detail.textContent + ' · ' + property + ' from ' + r.source + ' · Edit ' + (r.scope || 'Base');
      button.appendChild(detail);
      chips.appendChild(button);
    });
  }

  return { render: render, annotate: annotate, parse: parse, ranges: ranges };
});
