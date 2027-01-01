// Where a page's CSS could use newer CSS in place of what it does by hand.
window.__devtool_part('audit-css/modern-css', ['audit-css'], function(root) {
  'use strict';

    // The hygiene checks above answer "what is wrong on this page". This scan
  // answers a different question: "what does this page hand-roll that CSS now
  // has a primitive for". Findings are ADVISORY and never move the score — a
  // page written before a primitive shipped is not defective.
  //
  // Every finding carries `baseline` and `fallback` because these primitives
  // landed at different times: some are interoperable today, some still drop
  // on the floor in one engine. Emitting the suggestion without the support
  // reality would push callers into shipping a value that silently does
  // nothing, which is the failure mode this project treats as worse than no
  // suggestion at all.
  var MODERN_CSS = {
    'alpha-shorthand': {
      feature: 'alpha() relative color',
      baseline: 'Chrome 151+, Safari 27+, Firefox nightly (as of 2026-09)',
      fallback: 'keep the rgba()/hsla() literal and layer alpha() behind @supports (color: alpha(red / 50%))'
    },
    'progress-function': {
      feature: 'progress()',
      baseline: 'Chrome, Edge, Safari; Firefox intent-to-ship (as of 2026-09)',
      fallback: 'keep the calc() form behind @supports (width: progress(1px, 0px, 2px))'
    },
    'typed-attr': {
      feature: 'attr() with a type — attr(data-x type(<length>))',
      baseline: 'Chrome, Edge, Safari; Firefox intent-to-ship (as of 2026-09)',
      fallback: 'keep the per-value rules, or pass the value in as a custom property (style="--size: 12px")'
    },
    'sibling-index': {
      feature: 'sibling-index() / sibling-count()',
      baseline: 'Chrome, Safari 26.2+, Firefox — interoperable as of 2026-09',
      fallback: 'none needed'
    },
    'text-box-trim': {
      feature: 'text-box-trim / text-box-edge',
      baseline: 'Chrome (since 2025-02), Safari; Firefox intent-to-prototype (as of 2026-09)',
      fallback: 'safe to add unconditionally — an engine without it renders exactly what the page renders today'
    },
    'shrink-to-fit': {
      feature: 'max-content-sizing: shrink-to-fit',
      baseline: 'newest of the set, not yet interoperable (as of 2026-09)',
      fallback: 'gate on @supports (max-content-sizing: shrink-to-fit) and keep the current wrapper sizing'
    }
  };

  // Ratio-of-differences: calc((v - a) / (b - a)) — the manual normalisation
  // progress() replaces. Matched structurally rather than with one regex,
  // because the real-world form nests var() inside both differences, which a
  // "no parens between the parens" pattern can never match. Requiring a
  // PARENTHESISED divisor keeps this off ordinary division such as
  // calc((100% - 2 * 10px) / 3).
  //
  // Limit worth knowing: an engine folds purely numeric calc() before any
  // audit can read it, so only the var()-bearing form survives to be matched.
  // That is the form worth reporting anyway — arithmetic over custom
  // properties is exactly what progress() replaces.
  var PAREN_DIV_RE = /\)\s*\/\s*\(/;
  var SUBTRACT_RE = /\s-\s/g;
  function hasRatioShape(value) {
    if (value.indexOf('calc(') === -1) return false;
    if (!PAREN_DIV_RE.test(value)) return false;
    var minus = value.match(SUBTRACT_RE);
    return !!minus && minus.length >= 2;
  }
  var FIT_RE = /\b(fit|max|min)-content\b/;
  // Every property that sizes THE BOX to its own content. Track sizing
  // (grid-template-columns: max-content) is deliberately absent: it sizes a
  // track, not a box, and max-content-sizing has nothing to say about it.
  var FIT_SIZING_PROPS = {
    'width': 1, 'height': 1, 'inline-size': 1, 'block-size': 1,
    'min-width': 1, 'min-height': 1, 'min-inline-size': 1, 'min-block-size': 1,
    'max-width': 1, 'max-height': 1, 'max-inline-size': 1, 'max-block-size': 1,
    'flex-basis': 1
  };
  var HEX_RE = /#([0-9a-f]{3,8})\b/gi;
  var FUNC_COLOR_RE = /\b(rgba?|hsla?)\(([^()]*)\)/gi;
  // All four positional pseudo-classes, not just :nth-child. A rule set that
  // counts from the end, or within one element type, breaks on insertion in
  // exactly the same way — the replacement expression differs, not the defect.
  var NTH_INT_RE = /:(nth-child|nth-last-child|nth-of-type|nth-last-of-type)\((\d+)\)/g;
  var NTH_KEY_RE = /:(nth-child|nth-last-child|nth-of-type|nth-last-of-type)\(\d+\)/g;
  var ATTR_SEL_SRC = '\\[\\s*([-\\w]+)\\s*([~^$*|]?=)\\s*("[^"]*"|\'[^\']*\'|[^\\]]*?)\\s*\\]';
  var ATTR_SEL_RE = new RegExp(ATTR_SEL_SRC, 'g');
  // Separate object: String.replace() with a /g regex resets that regex's
  // lastIndex, so stripping with the same matcher we are iterating would
  // restart the walk forever.
  var ATTR_SEL_STRIP_RE = new RegExp(ATTR_SEL_SRC, 'g');

  var MODERN_RULE_CAP = 3000;   // bounded walk: a huge sheet must not stall the page
  var MODERN_FINDING_CAP = 3;   // per feature

  function newModernState() {
    return {
      colors: {},        // colorKey -> { opaque, alphas, sample }
      attrGroups: {},    // base|attr -> { base, attr, values }
      nthGroups: {},     // normalized selector -> { selector, indexes }
      progress: [],      // { selector, snippet }
      textBox: [],       // { selector, top, bottom }
      fitContent: 0,
      rulesScanned: 0,
      truncated: false
    };
  }

  function alphaToken(token) {
    if (!token) return 1;
    var n = parseFloat(token);
    if (isNaN(n)) return 1;
    return token.charAt(token.length - 1) === '%' ? n / 100 : n;
  }

  // Normalize one color literal to { key, alpha }. Hex and rgb()/rgba() share
  // an 'rgb:' key space so "#0b5fff" and "rgba(11,95,255,.4)" collapse onto
  // the same base color; hsl() keeps its own space rather than guessing a
  // conversion the page never asked for.
  function colorEntry(space, channels, alpha) {
    return { key: space + ':' + channels.join(','), alpha: alpha };
  }

  function parseColorsIn(value, out) {
    var m;
    HEX_RE.lastIndex = 0;
    while ((m = HEX_RE.exec(value)) !== null) {
      var hex = m[1].toLowerCase();
      var r, g, b, a = 1;
      if (hex.length === 3 || hex.length === 4) {
        r = String(parseInt(hex[0] + hex[0], 16));
        g = String(parseInt(hex[1] + hex[1], 16));
        b = String(parseInt(hex[2] + hex[2], 16));
        if (hex.length === 4) a = parseInt(hex[3] + hex[3], 16) / 255;
      } else if (hex.length === 6 || hex.length === 8) {
        r = String(parseInt(hex.substring(0, 2), 16));
        g = String(parseInt(hex.substring(2, 4), 16));
        b = String(parseInt(hex.substring(4, 6), 16));
        if (hex.length === 8) a = parseInt(hex.substring(6, 8), 16) / 255;
      } else {
        continue; // 5- and 7-digit hex is not a color
      }
      out.push({ entry: colorEntry('rgb', [r, g, b], a), raw: m[0] });
    }
    FUNC_COLOR_RE.lastIndex = 0;
    while ((m = FUNC_COLOR_RE.exec(value)) !== null) {
      var fn = m[1].toLowerCase();
      var parts = m[2].split(/[\s,\/]+/).filter(function(p) { return p !== ''; });
      if (parts.length < 3) continue;
      var space = fn.charAt(0) === 'r' ? 'rgb' : 'hsl';
      var channels = [parts[0], parts[1], parts[2]].map(function(p) { return p.toLowerCase(); });
      out.push({ entry: colorEntry(space, channels, alphaToken(parts[3])), raw: m[0] });
    }
  }

  // Declaration-level scan, shared by the inline-style pass and the rule walk.
  function modernScanDeclaration(state, prop, value, selector) {
    if (!value) return;

    var colors = [];
    parseColorsIn(value, colors);
    for (var ci = 0; ci < colors.length; ci++) {
      var key = colors[ci].entry.key;
      var alpha = colors[ci].entry.alpha;
      var bucket = state.colors[key];
      if (!bucket) {
        bucket = state.colors[key] = { opaque: 0, alphas: {}, sample: colors[ci].raw };
      }
      if (alpha >= 1) bucket.opaque++;
      else bucket.alphas[String(alpha)] = (bucket.alphas[String(alpha)] || 0) + 1;
    }

    if (state.progress.length < MODERN_FINDING_CAP && hasRatioShape(value)) {
      state.progress.push({
        selector: selector,
        snippet: (prop + ': ' + value).substring(0, 80)
      });
    }

    if (FIT_SIZING_PROPS[prop] === 1 && FIT_RE.test(value)) {
      state.fitContent++;
    }
  }

  // Selector-level scan: the two shapes that only exist in a stylesheet.
  function modernScanSelector(state, selectorText) {
    var m;

    NTH_INT_RE.lastIndex = 0;
    var indexes = [];
    var pseudo = '';
    while ((m = NTH_INT_RE.exec(selectorText)) !== null) {
      if (!pseudo) pseudo = m[1];
      indexes.push(m[2]);
    }
    if (indexes.length > 0) {
      // The pseudo-class stays in the group key, so a :nth-child set and a
      // :nth-of-type set over the same elements are never merged into one
      // finding — they call for different replacement expressions.
      var nthKey = selectorText.replace(NTH_KEY_RE, ':$1(N)');
      var nthGroup = state.nthGroups[nthKey];
      if (!nthGroup) {
        nthGroup = state.nthGroups[nthKey] = { selector: selectorText, pseudo: pseudo, indexes: {} };
      }
      for (var ni = 0; ni < indexes.length; ni++) nthGroup.indexes[indexes[ni]] = true;
    }

    ATTR_SEL_RE.lastIndex = 0;
    while ((m = ATTR_SEL_RE.exec(selectorText)) !== null) {
      var attr = m[1].toLowerCase();
      var val = m[3].replace(/^["']|["']$/g, '');
      if (!val) continue; // presence selectors carry no value to hand to attr()
      var base = selectorText.replace(ATTR_SEL_STRIP_RE, '').trim() || '*';
      var attrKey = base + '|' + attr;
      var attrGroup = state.attrGroups[attrKey];
      if (!attrGroup) {
        attrGroup = state.attrGroups[attrKey] = { base: base, attr: attr, sample: selectorText, values: {} };
      }
      attrGroup.values[val] = true;
    }
  }

  // The block-direction padding pair, whichever way the rule spells it. The
  // physical and logical properties are separate entries in the CSSOM — a rule
  // that sets padding-block leaves padding-top empty — so reading only the
  // physical longhands misses every logical-property stylesheet.
  function verticalPadding(style) {
    var top = style.getPropertyValue('padding-top');
    var bottom = style.getPropertyValue('padding-bottom');
    if (top && bottom) {
      return { top: top, bottom: bottom, spelling: 'padding-top/padding-bottom' };
    }
    var blockStart = style.getPropertyValue('padding-block-start');
    var blockEnd = style.getPropertyValue('padding-block-end');
    if (blockStart && blockEnd) {
      return { top: blockStart, bottom: blockEnd, spelling: 'padding-block-start/padding-block-end' };
    }
    var block = style.getPropertyValue('padding-block');
    if (block) {
      var parts = block.trim().split(/\s+/);
      if (parts.length === 1) return { top: parts[0], bottom: parts[0], spelling: 'padding-block' };
      if (parts.length === 2) return { top: parts[0], bottom: parts[1], spelling: 'padding-block' };
    }
    return null;
  }

  // Optical-centring tell: an explicit line-height paired with vertical padding
  // that differs top vs bottom is almost always compensation for the font's
  // half-leading, which text-box-trim removes at the source.
  function modernScanTextBox(state, style, selectorText) {
    if (state.textBox.length >= MODERN_FINDING_CAP) return;
    var lineHeight = style.getPropertyValue('line-height');
    if (!lineHeight || lineHeight === 'normal') return;
    var padding = verticalPadding(style);
    if (!padding || padding.top === padding.bottom) return;
    state.textBox.push({
      selector: selectorText,
      top: padding.top,
      bottom: padding.bottom,
      spelling: padding.spelling
    });
  }

  function modernFinding(kind, selector, message, fix, extra) {
    var meta = MODERN_CSS[kind];
    var id = root.computeFindingID(kind, selector || meta.feature, message);
    if (selector) root.registerFinding(id, selector);
    var finding = {
      id: id,
      type: kind,
      severity: 'info',
      advisory: true,          // opportunity, not a defect — never scored
      feature: meta.feature,
      message: message,
      fix: fix,
      baseline: meta.baseline,
      fallback: meta.fallback
    };
    if (selector) finding.selector = selector;
    if (extra) {
      for (var k in extra) {
        if (extra.hasOwnProperty(k)) finding[k] = extra[k];
      }
    }
    return finding;
  }

  // The replacement expression is not the same for all four positional
  // pseudo-classes, and handing over the wrong one is worse than handing over
  // nothing: sibling-index() counts every sibling from the start, so a
  // counts-from-the-end or per-element-type rule set needs the difference
  // spelled out rather than glossed over.
  function siblingIndexFix(pseudo) {
    var base = 'one rule covers any count: calc(360deg * sibling-index() / sibling-count()), no JS index pass and no per-position rule';
    if (pseudo === 'nth-last-child') {
      return 'one rule covers any count — count from the end with sibling-count() - sibling-index() + 1, no per-position rule';
    }
    if (pseudo === 'nth-of-type' || pseudo === 'nth-last-of-type') {
      return base + '. Note sibling-index() counts EVERY sibling, so this maps directly only where the siblings are all the same element type';
    }
    return base;
  }

  function buildModernFindings(state) {
    var out = [];
    var i;

    // alpha(): the same base color repeated once per opacity level.
    var colorKeys = Object.keys(state.colors).filter(function(k) {
      var b = state.colors[k];
      var alphaCount = Object.keys(b.alphas).length;
      return (b.opaque > 0 && alphaCount > 0) || alphaCount >= 2;
    }).sort(function(a, b) {
      return Object.keys(state.colors[b].alphas).length - Object.keys(state.colors[a].alphas).length;
    }).slice(0, MODERN_FINDING_CAP);
    for (i = 0; i < colorKeys.length; i++) {
      var bucket = state.colors[colorKeys[i]];
      var levels = Object.keys(bucket.alphas).length + (bucket.opaque > 0 ? 1 : 0);
      out.push(modernFinding('alpha-shorthand', null,
        bucket.sample + ' is declared at ' + levels + ' opacity levels as separate literals',
        'derive the translucent variants from the one token — alpha(var(--brand) / 60%) — so a color change lands in one place',
        { color: bucket.sample, opacityLevels: levels }));
    }

    // progress(): hand-rolled normalisation in calc().
    for (i = 0; i < state.progress.length; i++) {
      out.push(modernFinding('progress-function', state.progress[i].selector,
        'manual ratio math in calc(): ' + state.progress[i].snippet,
        'progress(<value>, <from>, <to>) returns the same unitless ratio and accepts mixed units on either end',
        { snippet: state.progress[i].snippet }));
    }

    // attr(): one rule per attribute value.
    var attrKeys = Object.keys(state.attrGroups).filter(function(k) {
      return Object.keys(state.attrGroups[k].values).length >= 3;
    }).sort(function(a, b) {
      return Object.keys(state.attrGroups[b].values).length - Object.keys(state.attrGroups[a].values).length;
    }).slice(0, MODERN_FINDING_CAP);
    for (i = 0; i < attrKeys.length; i++) {
      var g = state.attrGroups[attrKeys[i]];
      var valueCount = Object.keys(g.values).length;
      out.push(modernFinding('typed-attr', g.sample,
        valueCount + ' rules differ only by the [' + g.attr + '] value',
        'read the attribute as a typed value instead — e.g. padding: attr(' + g.attr + ' type(<length>), 1rem) — so a new value needs no new rule',
        { attribute: g.attr, valueCount: valueCount }));
    }

    // sibling-index()/sibling-count(): a rule per position.
    var nthKeys = Object.keys(state.nthGroups).filter(function(k) {
      return Object.keys(state.nthGroups[k].indexes).length >= 3;
    }).sort(function(a, b) {
      return Object.keys(state.nthGroups[b].indexes).length - Object.keys(state.nthGroups[a].indexes).length;
    }).slice(0, MODERN_FINDING_CAP);
    for (i = 0; i < nthKeys.length; i++) {
      var ng = state.nthGroups[nthKeys[i]];
      var idxCount = Object.keys(ng.indexes).length;
      out.push(modernFinding('sibling-index', ng.selector,
        idxCount + ' :' + ng.pseudo + '() rules differ only by index — the set breaks when an item is added',
        siblingIndexFix(ng.pseudo),
        { indexCount: idxCount, pseudo: ng.pseudo }));
    }

    // text-box-trim: font-metric compensation done by hand.
    for (i = 0; i < state.textBox.length; i++) {
      var tb = state.textBox[i];
      out.push(modernFinding('text-box-trim', tb.selector,
        'line-height with asymmetric vertical padding (' + tb.top + ' / ' + tb.bottom + ') — the shape of half-leading compensation',
        'trim the leading at the source: text-box-trim: trim-both; text-box-edge: cap alphabetic — then equal padding centres the text',
        { paddingTop: tb.top, paddingBottom: tb.bottom, spelling: tb.spelling }));
    }

    // shrink-to-fit: a fit-content child inside a full-width wrapper.
    if (state.fitContent > 0) {
      out.push(modernFinding('shrink-to-fit', null,
        state.fitContent + ' declaration(s) size an element to its content',
        'a wrapper that must hug such a child can do it directly with max-content-sizing: shrink-to-fit, instead of float/inline-block',
        { declarations: state.fitContent }));
    }

    return out;
  }

  return {
    MODERN_RULE_CAP: MODERN_RULE_CAP,
    newModernState: newModernState,
    modernScanDeclaration: modernScanDeclaration,
    modernScanSelector: modernScanSelector,
    modernScanTextBox: modernScanTextBox,
    buildModernFindings: buildModernFindings
  };
});
