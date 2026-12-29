// Reads and writes grid track lists, expands repeats and computes drags.
window.__devtool_style_editor_part('grid-values', [
  'css-syntax', 'number-values', 'shadow-values', 'stylesheets'
], function(
  cssSyntax, numberValues, shadowValues, stylesheets
) {
  'use strict';

  var UNIT_PX_FACTORS = numberValues.UNIT_PX_FACTORS;
  var SHADOW_LENGTH_UNITS = shadowValues.SHADOW_LENGTH_UNITS;

  var GRID_OVERLAY_MAX_TRACKS = 48;

  function formatGridNum(n) {
    var rounded = Math.round(n * 10000) / 10000;
    if (rounded === 0) rounded = 0;
    return String(rounded);
  }

  function cloneTrackSize(t) {
    if (!t) return null;
    if (t.type === 'length') return { type: 'length', value: t.value, unit: t.unit || '' };
    if (t.type === 'percentage') return { type: 'percentage', value: t.value, unit: '%' };
    if (t.type === 'fr') return { type: 'fr', value: t.value, unit: 'fr' };
    if (t.type === 'auto' || t.type === 'min-content' || t.type === 'max-content') {
      return { type: t.type };
    }
    if (t.type === 'fit-content') {
      return { type: 'fit-content', limit: cloneTrackSize(t.limit) };
    }
    if (t.type === 'minmax') {
      return { type: 'minmax', min: cloneTrackSize(t.min), max: cloneTrackSize(t.max) };
    }
    return null;
  }

  function cloneTrackItem(item) {
    if (!item) return null;
    if (item.kind === 'track') {
      return {
        kind: 'track',
        names: item.names ? item.names.slice() : [],
        track: cloneTrackSize(item.track)
      };
    }
    if (item.kind === 'repeat') {
      var sub = [];
      for (var i = 0; i < item.tracks.length; i++) {
        sub.push(cloneTrackItem(item.tracks[i]));
      }
      return {
        kind: 'repeat',
        names: item.names ? item.names.slice() : [],
        count: item.count,
        tracks: sub,
        trailingNames: item.trailingNames ? item.trailingNames.slice() : []
      };
    }
    return null;
  }

  function cloneTrackModel(m) {
    if (!m) return null;
    if (m.kind === 'none') return { kind: 'none', items: [], trailingNames: [] };
    if (m.kind === 'subgrid') {
      return { kind: 'subgrid', items: [], trailingNames: [], raw: m.raw || 'subgrid' };
    }
    var items = [];
    for (var i = 0; i < m.items.length; i++) {
      var item = cloneTrackItem(m.items[i]);
      if (m.items[i].off) item.off = true;
      items.push(item);
    }
    return {
      kind: 'tracks',
      items: items,
      trailingNames: m.trailingNames ? m.trailingNames.slice() : []
    };
  }

  function parseLineNamesBracket(tokens, startIdx) {
    // Assumes tokens[startIdx].type === '['
    var names = [];
    var i = startIdx + 1;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'whitespace') {
        i++;
        continue;
      }
      if (tok.type === ']') {
        return { names: names, nextIdx: i + 1 };
      }
      if (tok.type === 'ident') {
        // CSS Grid forbids the keyword "span" (case-insensitive) as a custom line name.
        if (tok.value.toLowerCase() === 'span') return null;
        names.push(tok.value);
        i++;
        continue;
      }
      return null;
    }
    return null;
  }

  function parseSingleTrackArg(argTokens, mode) {
    var trimmed = [];
    var s = 0;
    var e = argTokens.length - 1;
    while (s <= e && argTokens[s].type === 'whitespace') s++;
    while (e >= s && argTokens[e].type === 'whitespace') e--;
    for (var i = s; i <= e; i++) trimmed.push(argTokens[i]);
    if (trimmed.length === 0) return null;
    var res = parseTrackSizeAt(trimmed, 0, mode);
    if (!res) return null;
    var rest = res.nextIdx;
    while (rest < trimmed.length && trimmed[rest].type === 'whitespace') rest++;
    if (rest !== trimmed.length) return null;
    return res.track;
  }

  // mode: 'full' | 'minmax-min' | 'minmax-max' | 'fit-limit'
  function parseTrackSizeAt(tokens, idx, mode) {
    var tok = tokens[idx];
    if (!tok) return null;

    if (tok.type === 'ident') {
      var lc = tok.value.toLowerCase();
      if (mode !== 'fit-limit' && (lc === 'auto' || lc === 'min-content' || lc === 'max-content')) {
        return { track: { type: lc }, nextIdx: idx + 1 };
      }
      return null;
    }

    if (tok.type === 'number') {
      if (tok.value === 0) {
        return { track: { type: 'length', value: 0, unit: '' }, nextIdx: idx + 1 };
      }
      return null;
    }

    if (tok.type === 'percentage') {
      if (tok.value < 0) return null;
      return { track: { type: 'percentage', value: tok.value, unit: '%' }, nextIdx: idx + 1 };
    }

    if (tok.type === 'dimension') {
      if (tok.value < 0) return null;
      var unitLc = tok.unit.toLowerCase();
      if (unitLc === 'fr') {
        if (mode === 'minmax-min' || mode === 'fit-limit') return null;
        return { track: { type: 'fr', value: tok.value, unit: 'fr' }, nextIdx: idx + 1 };
      }
      if (SHADOW_LENGTH_UNITS[unitLc]) {
        return { track: { type: 'length', value: tok.value, unit: unitLc }, nextIdx: idx + 1 };
      }
      return null;
    }

    if (tok.type === 'function') {
      var fnLc = tok.value.toLowerCase();
      var collected = cssSyntax.collectBalancedParenTokens(tokens, idx + 1);
      if (!collected) return null;

      if (fnLc === 'minmax' && mode === 'full') {
        var parts = cssSyntax.splitTopLevelCommasRaw(collected.tokens);
        if (!parts || parts.length !== 2) return null;
        var minSide = parseSingleTrackArg(parts[0], 'minmax-min');
        var maxSide = parseSingleTrackArg(parts[1], 'minmax-max');
        if (!minSide || !maxSide) return null;
        return { track: { type: 'minmax', min: minSide, max: maxSide }, nextIdx: collected.nextIdx };
      }

      if (fnLc === 'fit-content' && mode === 'full') {
        var lim = parseSingleTrackArg(collected.tokens, 'fit-limit');
        if (!lim) return null;
        return { track: { type: 'fit-content', limit: lim }, nextIdx: collected.nextIdx };
      }

      // env(), calc(), var(), or any unknown function -> refuse
      return null;
    }

    return null;
  }

  function parseRepeatBody(bodyTokens) {
    var tracks = [];
    var pendingNames = null;
    var i = 0;
    while (i < bodyTokens.length) {
      var tok = bodyTokens[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === 'bad-string' || tok.type === 'bad-url') return null;
      if (tok.type === '[') {
        if (pendingNames !== null) return null;
        var ln = parseLineNamesBracket(bodyTokens, i);
        if (!ln) return null;
        pendingNames = ln.names;
        i = ln.nextIdx;
        continue;
      }
      // Nested repeat() is invalid in CSS Grid
      if (tok.type === 'function' && tok.value.toLowerCase() === 'repeat') return null;
      var ts = parseTrackSizeAt(bodyTokens, i, 'full');
      if (!ts) return null;
      tracks.push({
        kind: 'track',
        names: pendingNames || [],
        track: ts.track
      });
      pendingNames = null;
      i = ts.nextIdx;
    }
    if (tracks.length === 0) return null;
    return {
      tracks: tracks,
      trailingNames: pendingNames || []
    };
  }

  function parseSubgridRemainder(tokens, startIdx) {
    // Subgrid allows optional line-name brackets and repeat(n|auto-fill, [names]+)
    var parts = ['subgrid'];
    var i = startIdx;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === '[') {
        var ln = parseLineNamesBracket(tokens, i);
        if (!ln) return null;
        parts.push('[' + ln.names.join(' ') + ']');
        i = ln.nextIdx;
        continue;
      }
      if (tok.type === 'function' && tok.value.toLowerCase() === 'repeat') {
        var col = cssSyntax.collectBalancedParenTokens(tokens, i + 1);
        if (!col) return null;
        var segs = cssSyntax.splitTopLevelCommasRaw(col.tokens);
        if (!segs || segs.length !== 2) return null;
        var cntToks = cssSyntax.stripWsTokens(segs[0]);
        if (cntToks.length !== 1) return null;
        var cntStr = '';
        if (cntToks[0].type === 'number' && cntToks[0].flag === 'integer' && cntToks[0].value >= 1) {
          cntStr = String(cntToks[0].value);
        } else if (cntToks[0].type === 'ident' && cntToks[0].value.toLowerCase() === 'auto-fill') {
          cntStr = 'auto-fill';
        } else {
          return null;
        }
        var bParts = [];
        var bi = 0;
        while (bi < segs[1].length) {
          var bt = segs[1][bi];
          if (bt.type === 'whitespace') { bi++; continue; }
          if (bt.type === '[') {
            var bln = parseLineNamesBracket(segs[1], bi);
            if (!bln) return null;
            bParts.push('[' + bln.names.join(' ') + ']');
            bi = bln.nextIdx;
            continue;
          }
          return null;
        }
        if (bParts.length === 0) return null;
        parts.push('repeat(' + cntStr + ', ' + bParts.join(' ') + ')');
        i = col.nextIdx;
        continue;
      }
      return null;
    }
    return parts.join(' ');
  }

  function parseTrackList(input) {
    var str = String(input === null || input === undefined ? '' : input).trim();
    if (!str) return { kind: 'none', items: [], trailingNames: [] };

    var tokens = cssSyntax.cssTokenize(str);
    var nonWs = cssSyntax.stripWsTokens(tokens);
    if (nonWs.length === 0) return { kind: 'none', items: [], trailingNames: [] };

    if (nonWs.length === 1 && nonWs[0].type === 'ident' && nonWs[0].value.toLowerCase() === 'none') {
      return { kind: 'none', items: [], trailingNames: [] };
    }

    if (nonWs[0].type === 'ident' && nonWs[0].value.toLowerCase() === 'subgrid') {
      // Find index of first non-whitespace token in original tokens
      var firstIdx = 0;
      while (firstIdx < tokens.length && tokens[firstIdx].type === 'whitespace') firstIdx++;
      var subRaw = parseSubgridRemainder(tokens, firstIdx + 1);
      if (!subRaw) return null;
      return { kind: 'subgrid', items: [], trailingNames: [], raw: subRaw };
    }

    var items = [];
    var pendingNames = null;
    var i = 0;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === 'bad-string' || tok.type === 'bad-url') return null;

      if (tok.type === '[') {
        if (pendingNames !== null) return null;
        var ln = parseLineNamesBracket(tokens, i);
        if (!ln) return null;
        pendingNames = ln.names;
        i = ln.nextIdx;
        continue;
      }

      if (tok.type === 'function' && tok.value.toLowerCase() === 'repeat') {
        var collected = cssSyntax.collectBalancedParenTokens(tokens, i + 1);
        if (!collected) return null;
        var args = cssSyntax.splitTopLevelCommasRaw(collected.tokens);
        if (!args || args.length !== 2) return null;
        var countToks = cssSyntax.stripWsTokens(args[0]);
        if (countToks.length !== 1) return null;
        var countVal = null;
        if (countToks[0].type === 'number' && countToks[0].flag === 'integer' && countToks[0].value >= 1) {
          countVal = countToks[0].value;
        } else if (countToks[0].type === 'ident') {
          var clc = countToks[0].value.toLowerCase();
          if (clc === 'auto-fill' || clc === 'auto-fit') countVal = clc;
        }
        if (countVal === null) return null;

        var repBody = parseRepeatBody(args[1]);
        if (!repBody) return null;

        items.push({
          kind: 'repeat',
          names: pendingNames || [],
          count: countVal,
          tracks: repBody.tracks,
          trailingNames: repBody.trailingNames
        });
        pendingNames = null;
        i = collected.nextIdx;
        continue;
      }

      var ts = parseTrackSizeAt(tokens, i, 'full');
      if (!ts) return null;
      items.push({
        kind: 'track',
        names: pendingNames || [],
        track: ts.track
      });
      pendingNames = null;
      i = ts.nextIdx;
    }

    if (items.length === 0) return null;
    return {
      kind: 'tracks',
      items: items,
      trailingNames: pendingNames || []
    };
  }

  function serialiseTrackSize(t) {
    if (!t) return '';
    if (t.type === 'length') {
      if (t.value === 0 && !t.unit) return '0';
      return formatGridNum(t.value) + (t.unit || 'px');
    }
    if (t.type === 'percentage') return formatGridNum(t.value) + '%';
    if (t.type === 'fr') return formatGridNum(t.value) + 'fr';
    if (t.type === 'auto' || t.type === 'min-content' || t.type === 'max-content') return t.type;
    if (t.type === 'fit-content') return 'fit-content(' + serialiseTrackSize(t.limit) + ')';
    if (t.type === 'minmax') return 'minmax(' + serialiseTrackSize(t.min) + ', ' + serialiseTrackSize(t.max) + ')';
    return '';
  }

  function serialiseRepeatOnly(rep) {
    var inner = [];
    for (var i = 0; i < rep.tracks.length; i++) {
      var tr = rep.tracks[i];
      if (tr.names && tr.names.length) inner.push('[' + tr.names.join(' ') + ']');
      inner.push(serialiseTrackSize(tr.track));
    }
    if (rep.trailingNames && rep.trailingNames.length) {
      inner.push('[' + rep.trailingNames.join(' ') + ']');
    }
    return 'repeat(' + rep.count + ', ' + inner.join(' ') + ')';
  }

  function serialiseTrackList(model) {
    if (!model || model.kind === 'none') return 'none';
    if (model.kind === 'subgrid') return model.raw || 'subgrid';
    if (!model.items || model.items.length === 0) return 'none';

    var parts = [];
    for (var i = 0; i < model.items.length; i++) {
      var it = model.items[i];
      if (it.names && it.names.length) parts.push('[' + it.names.join(' ') + ']');
      if (it.kind === 'track') {
        parts.push(serialiseTrackSize(it.track));
      } else if (it.kind === 'repeat') {
        parts.push(serialiseRepeatOnly(it));
      }
    }
    if (model.trailingNames && model.trailingNames.length) {
      parts.push('[' + model.trailingNames.join(' ') + ']');
    }
    return parts.join(' ');
  }

  function trackSizesEqual(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === 'auto' || a.type === 'min-content' || a.type === 'max-content') return true;
    if (a.type === 'length') {
      if (Math.abs(a.value - b.value) > 1e-6) return false;
      if (a.value === 0 && b.value === 0) {
        var ua = a.unit || '';
        var ub = b.unit || '';
        if ((ua === '' || ua === 'px') && (ub === '' || ub === 'px')) return true;
      }
      return (a.unit || '') === (b.unit || '');
    }
    if (a.type === 'percentage' || a.type === 'fr') {
      return Math.abs(a.value - b.value) <= 1e-6;
    }
    if (a.type === 'fit-content') {
      return trackSizesEqual(a.limit, b.limit);
    }
    if (a.type === 'minmax') {
      return trackSizesEqual(a.min, b.min) && trackSizesEqual(a.max, b.max);
    }
    return false;
  }

  function trackItemsEqual(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (!cssSyntax.arraysEqualExact(a.names, b.names)) return false;
    if (a.kind === 'track') return trackSizesEqual(a.track, b.track);
    if (a.kind === 'repeat') {
      if (a.count !== b.count) return false;
      if (!cssSyntax.arraysEqualExact(a.trailingNames, b.trailingNames)) return false;
      if (a.tracks.length !== b.tracks.length) return false;
      for (var i = 0; i < a.tracks.length; i++) {
        if (!trackItemsEqual(a.tracks[i], b.tracks[i])) return false;
      }
      return true;
    }
    return false;
  }

  function trackModelsEqual(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === 'none') return true;
    if (a.kind === 'subgrid') return (a.raw || 'subgrid') === (b.raw || 'subgrid');
    if (!cssSyntax.arraysEqualExact(a.trailingNames, b.trailingNames)) return false;
    if (a.items.length !== b.items.length) return false;
    for (var i = 0; i < a.items.length; i++) {
      if (!trackItemsEqual(a.items[i], b.items[i])) return false;
    }
    return true;
  }

  function normaliseGridSpecifiedTokens(cssStr) {
    var toks = cssSyntax.cssTokenize(String(cssStr || ''));
    var out = [];
    var inBracket = false;
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t.type === 'whitespace') continue;
      if (t.type === '[') { inBracket = true; out.push('['); continue; }
      if (t.type === ']') { inBracket = false; out.push(']'); continue; }
      if (t.type === 'ident') {
        out.push('I:' + (inBracket ? t.value : t.value.toLowerCase()));
      } else if (t.type === 'function') {
        out.push('F:' + t.value.toLowerCase() + '(');
      } else if (t.type === 'dimension') {
        var u = t.unit.toLowerCase();
        if (t.value === 0 && (u === 'px' || SHADOW_LENGTH_UNITS[u])) {
          out.push('L:0');
        } else {
          out.push('D:' + formatGridNum(t.value) + u);
        }
      } else if (t.type === 'number') {
        if (t.value === 0) out.push('L:0');
        else out.push('N:' + formatGridNum(t.value));
      } else if (t.type === 'percentage') {
        out.push('P:' + formatGridNum(t.value) + '%');
      } else {
        out.push('T:' + t.type + ':' + t.value);
      }
    }
    return out.join('|');
  }

  function gridSpecifiedMatches(S0, specifiedAfter) {
    var s0Trim = String(S0 || '').trim();
    var afterTrim = String(specifiedAfter || '').trim();
    if (!afterTrim) return false;
    if ((!s0Trim || s0Trim.toLowerCase() === 'none') && afterTrim.toLowerCase() === 'none') {
      return true;
    }
    return normaliseGridSpecifiedTokens(s0Trim) === normaliseGridSpecifiedTokens(afterTrim);
  }

  function pickGridSentinel(c0, s0) {
    var a = '13px';
    var b = '29px';
    var cNorm = String(c0 || '').trim();
    var sNorm = String(s0 || '').trim();
    if (cNorm === a || sNorm === a) return b;
    return a;
  }

  function expandTrackList(model) {
    if (!model || model.kind !== 'tracks') {
      return { expandable: false, reason: model ? model.kind : 'none', tracks: [] };
    }
    var out = [];
    for (var i = 0; i < model.items.length; i++) {
      var it = model.items[i];
      if (it.kind === 'track') {
        out.push({
          index: out.length,
          track: it.track,
          itemIdx: i,
          inRepeat: false
        });
      } else if (it.kind === 'repeat') {
        if (typeof it.count !== 'number') {
          return { expandable: false, reason: 'auto-repeat', tracks: [] };
        }
        var repRaw = serialiseRepeatOnly(it);
        var startExpanded = out.length;
        for (var r = 0; r < it.count; r++) {
          for (var j = 0; j < it.tracks.length; j++) {
            out.push({
              index: out.length,
              track: it.tracks[j].track,
              itemIdx: i,
              inRepeat: true,
              repeatIter: r,
              repeatSubIdx: j,
              repeatCount: it.count,
              repeatTracksLen: it.tracks.length,
              repeatRaw: repRaw,
              repeatStartExpandedIdx: startExpanded
            });
          }
        }
      }
    }
    return { expandable: true, reason: '', tracks: out };
  }

  function concatLineNames(a, b) {
    var res = [];
    if (a && a.length) {
      for (var i = 0; i < a.length; i++) res.push(a[i]);
    }
    if (b && b.length) {
      for (var j = 0; j < b.length; j++) res.push(b[j]);
    }
    return res;
  }

  // Expand a single integer repeat() item in place, preserving all line names
  // across iterations and merging adjacent bracket lists per CSS Grid §7.2.3.1.
  function expandRepeatInModel(model, itemIdx) {
    var next = cloneTrackModel(model);
    var rep = next.items[itemIdx];
    if (!rep || rep.kind !== 'repeat' || typeof rep.count !== 'number') return null;

    var origRepeatRaw = serialiseRepeatOnly(rep);
    var expandedItems = [];
    for (var r = 0; r < rep.count; r++) {
      for (var j = 0; j < rep.tracks.length; j++) {
        var sub = rep.tracks[j];
        var names;
        if (r === 0 && j === 0) {
          names = concatLineNames(rep.names, sub.names);
        } else if (r > 0 && j === 0) {
          names = concatLineNames(rep.trailingNames, sub.names);
        } else {
          names = sub.names ? sub.names.slice() : [];
        }
        expandedItems.push({
          kind: 'track',
          names: names,
          track: cloneTrackSize(sub.track)
        });
      }
    }

    var args = [itemIdx, 1].concat(expandedItems);
    Array.prototype.splice.apply(next.items, args);

    if (rep.trailingNames && rep.trailingNames.length) {
      var afterIdx = itemIdx + expandedItems.length;
      if (afterIdx < next.items.length) {
        next.items[afterIdx].names = concatLineNames(rep.trailingNames, next.items[afterIdx].names);
      } else {
        next.trailingNames = concatLineNames(rep.trailingNames, next.trailingNames);
      }
    }

    return {
      model: next,
      startItemIdx: itemIdx,
      expandedCount: expandedItems.length,
      origRepeatRaw: origRepeatRaw
    };
  }

  function formatRepeatTracksNote(origRepeatRaw, expandedCount, changedSpecs) {
    if (!origRepeatRaw || !changedSpecs || !changedSpecs.length) return '';
    if (changedSpecs.length === 1) {
      return origRepeatRaw + ' written out as ' + expandedCount + ' tracks to change track ' +
        changedSpecs[0].num + ' to ' + changedSpecs[0].css;
    }
    return origRepeatRaw + ' written out as ' + expandedCount + ' tracks to change tracks ' +
      changedSpecs[0].num + ' and ' + changedSpecs[1].num + ' to ' +
      changedSpecs[0].css + ' and ' + changedSpecs[1].css;
  }

  // Classify a track size for boundary dragging per spec §2c.
  // minmax(0, Nfr) counts as Nfr and remembers its form so it writes back the same way.
  function classifyTrackForDrag(track) {
    if (!track) return { category: 'intrinsic' };
    if (track.type === 'length') {
      return { category: 'length', value: track.value, unit: track.unit || 'px' };
    }
    if (track.type === 'percentage') {
      return { category: 'percentage', value: track.value };
    }
    if (track.type === 'fr') {
      return { category: 'fr', value: track.value, isFlexMinmax: false, minUnit: '' };
    }
    if (track.type === 'minmax' &&
        track.min && track.min.type === 'length' && track.min.value === 0 &&
        track.max && track.max.type === 'fr') {
      return { category: 'fr', value: track.max.value, isFlexMinmax: true, minUnit: track.min.unit || '' };
    }
    return { category: 'intrinsic' };
  }

  function writeFrTrackSize(frValue, isFlexMinmax, minUnit) {
    var frObj = { type: 'fr', value: frValue, unit: 'fr' };
    if (isFlexMinmax) {
      return {
        type: 'minmax',
        min: { type: 'length', value: 0, unit: minUnit || '' },
        max: frObj
      };
    }
    return frObj;
  }

  // Evaluate the spec §2c pair-rule table for boundary between track i and track i+1.
  function evaluateBoundaryRule(leftTrack, rightTrack, wLeft, wRight) {
    var lc = classifyTrackForDrag(leftTrack);
    var rc = classifyTrackForDrag(rightTrack);

    if (lc.category === 'intrinsic' || rc.category === 'intrinsic') {
      return { mode: 'locked', reason: 'intrinsic', message: 'intrinsic track; edit it in the list' };
    }
    if (lc.category === 'length') {
      return { mode: 'left-length', unit: lc.unit || 'px', startVal: lc.value };
    }
    if (lc.category === 'percentage') {
      return { mode: 'left-percentage', startVal: lc.value };
    }
    if (lc.category === 'fr' && rc.category === 'length') {
      return { mode: 'right-length', unit: rc.unit || 'px', startVal: rc.value };
    }
    if (lc.category === 'fr' && rc.category === 'percentage') {
      return { mode: 'right-percentage', startVal: rc.value };
    }
    if (lc.category === 'fr' && rc.category === 'fr') {
      var rawQi = lc.value * 4;
      var rawQj = rc.value * 4;
      if (Math.abs(rawQi - Math.round(rawQi)) > 1e-6 || Math.abs(rawQj - Math.round(rawQj)) > 1e-6) {
        return { mode: 'locked', reason: 'non-quarter', message: 'edit these in the list' };
      }
      var qi = Math.round(rawQi);
      var qj = Math.round(rawQj);
      var Q = qi + qj;
      if (Q < 2) {
        return { mode: 'locked', reason: 'too-small', message: 'too small to split' };
      }
      var W = wLeft + wRight;
      var expectedLeft = W * (qi / Q);
      if (W <= 0 || Math.abs(wLeft - expectedLeft) > 1) {
        return { mode: 'locked', reason: 'content-holding', message: 'content is holding these tracks; edit them in the list' };
      }
      return {
        mode: 'fr-fr',
        qi: qi,
        qj: qj,
        Q: Q,
        wLeft: wLeft,
        wRight: wRight,
        leftFlexMinmax: lc.isFlexMinmax,
        leftMinUnit: lc.minUnit,
        rightFlexMinmax: rc.isFlexMinmax,
        rightMinUnit: rc.minUnit
      };
    }
    return { mode: 'locked', reason: 'intrinsic', message: 'edit it in the list' };
  }

  function computeFrFrSplit(rule, deltaLeftPx) {
    var W = rule.wLeft + rule.wRight;
    var wNewLeft = rule.wLeft + deltaLeftPx;
    var rawQi = Math.round(rule.Q * (wNewLeft / W));
    var nextQi = Math.max(1, Math.min(rule.Q - 1, rawQi));
    var nextQj = rule.Q - nextQi;
    return {
      qi: nextQi,
      qj: nextQj,
      leftFr: nextQi / 4,
      rightFr: nextQj / 4
    };
  }

  // Parse computed grid-template-columns / grid-template-rows into resolved px track sizes.
  // Returns [] for 'none'/empty, or null if non-px values are present.
  function parseResolvedTrackSizes(computedStr) {
    var s = String(computedStr || '').trim();
    if (!s || s.toLowerCase() === 'none') return [];
    var toks = cssSyntax.cssTokenize(s);
    var sizes = [];
    var i = 0;
    while (i < toks.length) {
      var tok = toks[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === '[') {
        var ln = parseLineNamesBracket(toks, i);
        if (!ln) return null;
        i = ln.nextIdx;
        continue;
      }
      if (tok.type === 'dimension' && tok.unit.toLowerCase() === 'px' && tok.value >= 0) {
        sizes.push(tok.value);
        i++;
        continue;
      }
      if (tok.type === 'number' && tok.value === 0) {
        sizes.push(0);
        i++;
        continue;
      }
      return null;
    }
    return sizes;
  }

  function readResolvedGapPx(element, gapProp) {
    if (!element) return 0;
    var cs = stylesheets.rowStyle(element);
    var raw = cs.getPropertyValue(gapProp).trim();
    var num = parseFloat(raw);
    if (!isNaN(num)) return Math.max(0, num);
    // Fallback to gap shorthand (e.g. JSDOM when gap is authored via shorthand)
    var sh = cs.getPropertyValue('gap').trim();
    if (sh && sh.toLowerCase() !== 'normal') {
      var parts = sh.split(/\s+/);
      var pick = (gapProp === 'column-gap' && parts.length >= 2) ? parts[1] : parts[0];
      var pnum = parseFloat(pick);
      if (!isNaN(pnum)) return Math.max(0, pnum);
    }
    return 0;
  }

  function gridUnitPxFactor(unit, element) {
    var u = String(unit || 'px').toLowerCase();
    if (u === 'px' || u === '') return 1;
    if (u === 'rem') {
      try { return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; } catch (e) { return 16; }
    }
    if (u === 'em') {
      try { return parseFloat(getComputedStyle(element).fontSize) || 16; } catch (e2) { return 16; }
    }
    if (u === 'vw') return (window.innerWidth || 1000) / 100;
    if (u === 'vh') return (window.innerHeight || 800) / 100;
    if (u === 'ch') return 8;
    return UNIT_PX_FACTORS[u] || 1;
  }

  function parseLineNamesInput(raw) {
    var s = String(raw || '').trim();
    if (!s) return { ok: true, names: [] };
    if (s.charAt(0) === '[' && s.charAt(s.length - 1) === ']') {
      s = s.slice(1, -1).trim();
    }
    if (!s) return { ok: true, names: [] };
    var toks = cssSyntax.cssTokenize('[' + s + ']');
    if (!toks.length || toks[0].type !== '[') return { ok: false, names: [] };
    var res = parseLineNamesBracket(toks, 0);
    if (!res) return { ok: false, names: [] };
    var rest = res.nextIdx;
    while (rest < toks.length && toks[rest].type === 'whitespace') rest++;
    if (rest !== toks.length) return { ok: false, names: [] };
    return { ok: true, names: res.names };
  }

  function makeDefaultTrackSizeForType(typeName) {
    if (typeName === 'length') return { type: 'length', value: 100, unit: 'px' };
    if (typeName === 'percentage') return { type: 'percentage', value: 50, unit: '%' };
    if (typeName === 'fr') return { type: 'fr', value: 1, unit: 'fr' };
    if (typeName === 'auto' || typeName === 'min-content' || typeName === 'max-content') {
      return { type: typeName };
    }
    if (typeName === 'fit-content') {
      return { type: 'fit-content', limit: { type: 'length', value: 200, unit: 'px' } };
    }
    if (typeName === 'minmax') {
      return {
        type: 'minmax',
        min: { type: 'length', value: 0, unit: '' },
        max: { type: 'fr', value: 1, unit: 'fr' }
      };
    }
    return { type: 'fr', value: 1, unit: 'fr' };
  }

  // Apply one or more edits specified by expanded track index onto baseModel.
  // If any edited track lies inside an integer repeat(), expands that repeat
  // in full, preserving line names per track, and produces the tracksNote string.
  function applyExpandedTrackEdits(baseModel, edits) {
    var exp = expandTrackList(baseModel);
    if (!exp.expandable) return null;

    var repeatItemIndices = {};
    var repeatOrder = [];
    for (var ei = 0; ei < edits.length; ei++) {
      var entry = exp.tracks[edits[ei].expandedIdx];
      if (!entry) return null;
      if (entry.inRepeat && !repeatItemIndices[entry.itemIdx]) {
        repeatItemIndices[entry.itemIdx] = true;
        repeatOrder.push(entry.itemIdx);
      }
    }

    // Build mapping from original expanded index -> target item index in nextModel
    var nextModel = cloneTrackModel(baseModel);
    var expandedToItemIdx = [];
    for (var k = 0; k < exp.tracks.length; k++) {
      expandedToItemIdx.push(exp.tracks[k].itemIdx);
    }

    var notes = [];
    // Expand repeats from highest itemIdx downward so earlier indices stay valid
    repeatOrder.sort(function(a, b) { return b - a; });
    for (var ri = 0; ri < repeatOrder.length; ri++) {
      var rItemIdx = repeatOrder[ri];
      var expRes = expandRepeatInModel(nextModel, rItemIdx);
      if (!expRes) return null;
      nextModel = expRes.model;
      var delta = expRes.expandedCount - 1;

      var changedInThisRepeat = [];
      for (var ti = 0; ti < exp.tracks.length; ti++) {
        var tr = exp.tracks[ti];
        if (tr.itemIdx === rItemIdx) {
          var offsetInRep = ti - tr.repeatStartExpandedIdx;
          expandedToItemIdx[ti] = rItemIdx + offsetInRep;
        } else if (tr.itemIdx > rItemIdx) {
          expandedToItemIdx[ti] += delta;
        }
      }
      for (var ce = 0; ce < edits.length; ce++) {
        var edEntry = exp.tracks[edits[ce].expandedIdx];
        if (edEntry && edEntry.itemIdx === rItemIdx) {
          changedInThisRepeat.push({
            num: edits[ce].expandedIdx + 1,
            css: serialiseTrackSize(edits[ce].newTrack)
          });
        }
      }
      changedInThisRepeat.sort(function(a, b) { return a.num - b.num; });
      var noteStr = formatRepeatTracksNote(expRes.origRepeatRaw, expRes.expandedCount, changedInThisRepeat);
      if (noteStr) notes.push(noteStr);
    }

    for (var ai = 0; ai < edits.length; ai++) {
      var targetItemIdx = expandedToItemIdx[edits[ai].expandedIdx];
      if (!nextModel.items[targetItemIdx] || nextModel.items[targetItemIdx].kind !== 'track') return null;
      nextModel.items[targetItemIdx].track = cloneTrackSize(edits[ai].newTrack);
    }

    notes.reverse();
    return {
      model: nextModel,
      tracksNote: notes.join('; ')
    };
  }

  function buildBoundaryDragResult(baseModel, boundaryIdx, rule, deltaLeftPx, containerSize, element) {
    if (!rule || rule.mode === 'locked') return null;

    if (rule.mode === 'left-length') {
      var uL = rule.unit || 'px';
      var fL = gridUnitPxFactor(uL, element);
      var rawL = rule.startVal + (deltaLeftPx / fL);
      var valL = uL === 'px' ? Math.max(0, Math.round(rawL)) : Math.max(0, Math.round(rawL * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx, newTrack: { type: 'length', value: valL, unit: uL } }
      ]);
    }

    if (rule.mode === 'left-percentage') {
      var basePctSize = containerSize > 0 ? containerSize : 100;
      var rawPctL = rule.startVal + (deltaLeftPx / basePctSize) * 100;
      var valPctL = Math.max(0, Math.round(rawPctL * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx, newTrack: { type: 'percentage', value: valPctL, unit: '%' } }
      ]);
    }

    if (rule.mode === 'right-length') {
      var uR = rule.unit || 'px';
      var fR = gridUnitPxFactor(uR, element);
      var rawR = rule.startVal - (deltaLeftPx / fR);
      var valR = uR === 'px' ? Math.max(0, Math.round(rawR)) : Math.max(0, Math.round(rawR * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx + 1, newTrack: { type: 'length', value: valR, unit: uR } }
      ]);
    }

    if (rule.mode === 'right-percentage') {
      var basePctSizeR = containerSize > 0 ? containerSize : 100;
      var rawPctR = rule.startVal - (deltaLeftPx / basePctSizeR) * 100;
      var valPctR = Math.max(0, Math.round(rawPctR * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx + 1, newTrack: { type: 'percentage', value: valPctR, unit: '%' } }
      ]);
    }

    if (rule.mode === 'fr-fr') {
      var split = computeFrFrSplit(rule, deltaLeftPx);
      var leftNew = writeFrTrackSize(split.leftFr, rule.leftFlexMinmax, rule.leftMinUnit);
      var rightNew = writeFrTrackSize(split.rightFr, rule.rightFlexMinmax, rule.rightMinUnit);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx, newTrack: leftNew },
        { expandedIdx: boundaryIdx + 1, newTrack: rightNew }
      ]);
    }

    return null;
  }

  function withGridTrack(model) {
    var next = model.kind === 'none' ? { kind: 'tracks', items: [], trailingNames: [] } : cloneTrackModel(model);
    next.items.push({ kind: 'track', names: [], track: { type: 'fr', value: 1, unit: 'fr' } });
    return next;
  }

  return {
    GRID_OVERLAY_MAX_TRACKS: GRID_OVERLAY_MAX_TRACKS,
    formatGridNum: formatGridNum,
    cloneTrackSize: cloneTrackSize,
    cloneTrackModel: cloneTrackModel,
    parseTrackList: parseTrackList,
    serialiseTrackSize: serialiseTrackSize,
    serialiseTrackList: serialiseTrackList,
    trackModelsEqual: trackModelsEqual,
    gridSpecifiedMatches: gridSpecifiedMatches,
    pickGridSentinel: pickGridSentinel,
    expandTrackList: expandTrackList,
    evaluateBoundaryRule: evaluateBoundaryRule,
    parseResolvedTrackSizes: parseResolvedTrackSizes,
    readResolvedGapPx: readResolvedGapPx,
    parseLineNamesInput: parseLineNamesInput,
    makeDefaultTrackSizeForType: makeDefaultTrackSizeForType,
    applyExpandedTrackEdits: applyExpandedTrackEdits,
    buildBoundaryDragResult: buildBoundaryDragResult,
    withGridTrack: withGridTrack
  };
});
