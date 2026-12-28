// The fonts the page has, found without fetching any, and whether each can be drawn.
window.__devtool_style_editor_part('font-catalog', ['stylesheets', 'kit'], function(stylesheets, kit) {
  'use strict';

  var ui = kit.ui;

  var FONT_GENERIC_LIST = ['serif', 'sans-serif', 'monospace', 'system-ui', 'cursive'];
  var FONT_ALL_GENERICS = {
    'serif': true,
    'sans-serif': true,
    'monospace': true,
    'system-ui': true,
    'cursive': true,
    'fantasy': true,
    'ui-serif': true,
    'ui-sans-serif': true,
    'ui-monospace': true,
    'ui-rounded': true,
    'emoji': true,
    'math': true,
    'fangsong': true
  };
  var FONT_CSS_KEYWORDS = {
    'inherit': true,
    'initial': true,
    'unset': true,
    'revert': true,
    'revert-layer': true
  };
  var FONT_MEASURE_SAMPLE = 'mmmmmmmmmmlli1WQ';
  var FONT_MEASURE_BASES = ['monospace', 'serif', 'sans-serif'];
  var FONT_ELEMENT_CAP = 2000;
  var FONT_WEIGHT_STEPS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

  function stripFontQuotes(name) {
    var s = String(name || '').trim();
    if (s.length >= 2) {
      var first = s.charAt(0);
      var last = s.charAt(s.length - 1);
      if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
        s = s.slice(1, -1);
      }
    }
    return s.trim();
  }

  function normalizeFontKey(name) {
    return stripFontQuotes(name).toLowerCase();
  }

  function isGenericFont(name) {
    return !!FONT_ALL_GENERICS[normalizeFontKey(name)];
  }

  function quoteFontFamily(name) {
    var clean = stripFontQuotes(name);
    if (!clean) return '';
    if (isGenericFont(clean) || /^var\(/i.test(clean) || FONT_CSS_KEYWORDS[clean.toLowerCase()]) {
      return clean;
    }
    if (/^[A-Za-z0-9_-]+$/.test(clean)) {
      return clean;
    }
    return '"' + clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function parseFontStack(stackStr) {
    var s = String(stackStr || '').trim();
    if (!s) return [];
    var parts = [];
    var cur = '';
    var quote = null;
    var depth = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (quote) {
        cur += ch;
        if (ch === '\\' && i + 1 < s.length) {
          i++;
          cur += s.charAt(i);
        } else if (ch === quote) {
          quote = null;
        }
      } else {
        if (ch === '"' || ch === '\'') {
          quote = ch;
          cur += ch;
        } else if (ch === '(') {
          depth++;
          cur += ch;
        } else if (ch === ')') {
          if (depth > 0) depth--;
          cur += ch;
        } else if (ch === ',' && depth === 0) {
          var item = stripFontQuotes(cur);
          if (item) parts.push(item);
          cur = '';
        } else {
          cur += ch;
        }
      }
    }
    var last = stripFontQuotes(cur);
    if (last) parts.push(last);
    return parts;
  }

  function buildFontStack(chosenFamily, currentStack) {
    var cleanChosen = stripFontQuotes(chosenFamily);
    if (!cleanChosen) return String(currentStack || '');
    if (/^var\(/i.test(cleanChosen)) return cleanChosen;
    var chosenKey = cleanChosen.toLowerCase();
    var existing = parseFontStack(currentStack);
    var out = [quoteFontFamily(cleanChosen)];
    var seen = {};
    seen[chosenKey] = true;
    for (var i = 0; i < existing.length; i++) {
      var k = existing[i].toLowerCase();
      if (!k || seen[k] || /^var\(/i.test(existing[i])) continue;
      seen[k] = true;
      out.push(quoteFontFamily(existing[i]));
    }
    return out.join(', ');
  }

  function formatCountWithCommas(n) {
    var str = String(n);
    var out = '';
    var count = 0;
    for (var i = str.length - 1; i >= 0; i--) {
      if (count > 0 && count % 3 === 0) out = ',' + out;
      out = str.charAt(i) + out;
      count++;
    }
    return out;
  }

  function parseWeightRange(desc) {
    var raw = String(desc || '').trim().toLowerCase();
    if (!raw || raw === 'normal') return [400, 400];
    if (raw === 'bold') return [700, 700];
    var parts = raw.split(/\s+/);
    var nums = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === 'normal') nums.push(400);
      else if (p === 'bold') nums.push(700);
      else {
        var n = parseInt(p, 10);
        if (!isNaN(n)) nums.push(n);
      }
    }
    if (nums.length === 0) return [400, 400];
    if (nums.length === 1) return [nums[0], nums[0]];
    return [Math.min(nums[0], nums[1]), Math.max(nums[0], nums[1])];
  }

  function weightMatchesRange(weight, range) {
    return weight >= range[0] && weight <= range[1];
  }

  function normalizeFontStyle(st) {
    var s = String(st || '').trim().toLowerCase();
    if (!s) return 'normal';
    if (s.indexOf('oblique') === 0) return 'oblique';
    return s;
  }

  function sheetDisplayWhere(sheet) {
    if (!sheet || !sheet.href) return '<style>';
    try {
      var u = new URL(sheet.href, window.location.href);
      if (u.origin === window.location.origin) return u.pathname;
      return sheet.href;
    } catch (e) {
      return sheet.href;
    }
  }

  function extractRuleProp(rule, prop) {
    var val = '';
    if (rule && rule.style && typeof rule.style.getPropertyValue === 'function') {
      try { val = rule.style.getPropertyValue(prop); } catch (e) { val = ''; }
    }
    if (val && String(val).trim()) return String(val).trim();
    if (rule && rule.cssText) {
      var re = new RegExp('(?:^|[;{\\s])' + prop + '\\s*:\\s*([^;\\}]+)', 'i');
      var m = rule.cssText.match(re);
      if (m && m[1]) return m[1].trim();
    }
    return '';
  }

  function collectRootFontTokens(board) {
    var tokensMap = {};
    var order = [];

    function recordToken(prop, rawVal) {
      if (!prop || prop.indexOf('--font-') !== 0) return;
      var val = String(rawVal || '').trim();
      if (!val) return;
      // Skip obvious non-family font tokens (e.g. --font-size-md: 16px, --font-weight-bold: 700)
      if (/^--font-(size|weight|line|leading|tracking|letter)/.test(prop) &&
          /^-?\d+(\.\d+)?(px|rem|em|%|vw|vh|pt|ch|ex)?$/i.test(val)) {
        return;
      }
      if (!tokensMap[prop]) order.push(prop);
      tokensMap[prop] = val;
    }

    var rootEl = board ? null : document.documentElement;
    if (board) {
      for (var key in board.tokens) recordToken(key, board.tokens[key]);
    }
    if (rootEl) {
      var rootComputed = null;
      try { rootComputed = getComputedStyle(rootEl); } catch (e) { rootComputed = null; }
      if (rootComputed) {
        for (var ci = 0; ci < rootComputed.length; ci++) {
          var cp = rootComputed[ci];
          if (cp && cp.indexOf('--font-') === 0) {
            recordToken(cp, rootComputed.getPropertyValue(cp));
          }
        }
      }
      if (rootEl.style) {
        for (var si = 0; si < rootEl.style.length; si++) {
          var sp = rootEl.style[si];
          if (sp && sp.indexOf('--font-') === 0) {
            recordToken(sp, rootEl.style.getPropertyValue(sp));
          }
        }
      }

      // Scan readable stylesheets for :root / html rules (jsdom does not
      // always enumerate custom properties on getComputedStyle indices).
      var scanRootRules = function(rules) {
        if (!rules) return;
        for (var ri = 0; ri < rules.length; ri++) {
          var r = rules[ri];
          if (!r) continue;
          if (r.cssRules) {
            scanRootRules(r.cssRules);
            continue;
          }
          if (r.selectorText && r.style) {
            var sels = String(r.selectorText).split(',');
            var isRoot = false;
            for (var sdi = 0; sdi < sels.length; sdi++) {
              var st = sels[sdi].trim();
              if (st === ':root' || st === 'html') { isRoot = true; break; }
            }
            if (isRoot) {
              for (var pi = 0; pi < r.style.length; pi++) {
                var rp = r.style[pi];
                if (rp && rp.indexOf('--font-') === 0) {
                  var resolved = rootComputed ? rootComputed.getPropertyValue(rp).trim() : '';
                  recordToken(rp, resolved || r.style.getPropertyValue(rp));
                }
              }
            }
          }
        }
      };

      var sheets = document.styleSheets || [];
      for (var shi = 0; shi < sheets.length; shi++) {
        try {
          var rules = sheets[shi].cssRules || sheets[shi].rules;
          if (rules) scanRootRules(rules);
        } catch (e) { /* cross-origin sheet */ }
      }
    }

    var result = [];
    for (var oi = 0; oi < order.length; oi++) {
      var name = order[oi];
      result.push({
        kind: 'token',
        name: name,
        value: tokensMap[name],
        cssValue: 'var(' + name + ')'
      });
    }
    return result;
  }

  function createCanvasFontMeasurer() {
    var ctx = null;
    var baseWidths = null;
    var initAttempted = false;

    function ensureInit() {
      if (initAttempted) return !!ctx;
      initAttempted = true;
      try {
        var canvas = document.createElement('canvas');
        if (!canvas || typeof canvas.getContext !== 'function') return false;
        ctx = canvas.getContext('2d');
        if (!ctx || typeof ctx.measureText !== 'function') {
          ctx = null;
          return false;
        }
        baseWidths = {};
        for (var i = 0; i < FONT_MEASURE_BASES.length; i++) {
          var g = FONT_MEASURE_BASES[i];
          ctx.font = '72px ' + g;
          baseWidths[g] = ctx.measureText(FONT_MEASURE_SAMPLE).width;
        }
        return true;
      } catch (e) {
        ctx = null;
        return false;
      }
    }

    return function isInstalled(familyName, matches) {
      var clean = stripFontQuotes(familyName);
      if (!clean || isGenericFont(clean)) return false;
      if (!ensureInit()) return false;
      var escaped = clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      var diffs = 0;
      for (var i = 0; i < FONT_MEASURE_BASES.length; i++) {
        var g = FONT_MEASURE_BASES[i];
        ctx.font = '72px "' + escaped + '", ' + g;
        var w = ctx.measureText(FONT_MEASURE_SAMPLE).width;
        if (w !== baseWidths[g]) diffs++;
        else if (matches) matches[g] = true;
      }
      return diffs >= 2;
    };
  }

  function resolveCrossOriginLinkHref(familyName, unreadableHrefs) {
    var links = document.querySelectorAll ? document.querySelectorAll('link[rel~="stylesheet"][href]') : [];
    var linkHrefs = [];
    for (var li = 0; li < links.length; li++) {
      var h = links[li].href || (links[li].getAttribute ? links[li].getAttribute('href') : '');
      if (h) linkHrefs.push(h);
    }

    var lower = String(familyName || '').toLowerCase();
    var plusForm = lower.replace(/\s+/g, '+');
    var pctForm = encodeURIComponent(familyName || '').toLowerCase();

    function hrefMatchesFamily(href) {
      var lh = String(href || '').toLowerCase();
      return (lower && lh.indexOf(lower) !== -1) ||
        (plusForm && lh.indexOf(plusForm) !== -1) ||
        (pctForm && lh.indexOf(pctForm) !== -1);
    }

    for (var ui = 0; ui < unreadableHrefs.length; ui++) {
      if (hrefMatchesFamily(unreadableHrefs[ui])) return unreadableHrefs[ui];
    }
    for (var lmi = 0; lmi < linkHrefs.length; lmi++) {
      if (hrefMatchesFamily(linkHrefs[lmi])) return linkHrefs[lmi];
    }
    if (unreadableHrefs.length > 0) return unreadableHrefs[0];

    // Prefer a cross-origin <link> href if any exists
    for (var coi = 0; coi < linkHrefs.length; coi++) {
      try {
        var u = new URL(linkHrefs[coi], window.location.href);
        if (u.origin !== window.location.origin) return linkHrefs[coi];
      } catch (e) { /* ignore */ }
    }
    if (linkHrefs.length > 0) return linkHrefs[0];
    return 'cross-origin stylesheet';
  }

  // Discover all font sources without triggering any network request.
  // Never calls FontFace.load(), document.fonts.load(), or document.fonts.check().
  // Never calls canvas measureText for any family that has a FontFace in
  // document.fonts (any face, any status) or a @font-face rule.
  function discoverFontCatalog(currentStack, board) {
    var tokens = collectRootFontTokens(board);
    var familyMap = {};
    var familyOrder = [];
    var fontFaceKeys = {}; // families present in document.fonts (any face, any status)
    var candidateNames = [];
    var candidateSeen = {};
    var unreadableHrefs = [];

    function ensureFamily(name) {
      var clean = stripFontQuotes(name);
      if (!clean) return null;
      var key = clean.toLowerCase();
      if (FONT_CSS_KEYWORDS[key] || /^var\(/i.test(clean)) return null;
      if (!familyMap[key]) {
        familyMap[key] = {
          key: key,
          name: clean,
          kind: isGenericFont(clean) ? 'generic' : 'family',
          declared: false,
          installed: isGenericFont(clean),
          faces: [],
          rules: [],
          declaredIn: '',
          fromComputed: false
        };
        familyOrder.push(key);
      }
      return familyMap[key];
    }

    function addCandidate(name) {
      var clean = stripFontQuotes(name);
      if (!clean) return;
      var key = clean.toLowerCase();
      if (isGenericFont(clean) || FONT_CSS_KEYWORDS[key] || /^var\(/i.test(clean)) return;
      if (!candidateSeen[key]) {
        candidateSeen[key] = true;
        candidateNames.push(clean);
      }
    }

    function addCandidatesFromStack(stackStr) {
      var parts = parseFontStack(stackStr);
      for (var i = 0; i < parts.length; i++) {
        addCandidate(parts[i]);
      }
    }

    // Collect candidates from token values and current stack
    for (var ti = 0; ti < tokens.length; ti++) {
      addCandidatesFromStack(tokens[ti].value);
    }
    if (currentStack) addCandidatesFromStack(currentStack);

    // (c) document.fonts entries — read metadata only, NEVER call .load() or .check()
    var docFonts = document.fonts;
    if (docFonts) {
      var handleFace = function(face) {
        if (!face || !face.family) return;
        var clean = stripFontQuotes(face.family);
        if (!clean) return;
        var key = clean.toLowerCase();
        fontFaceKeys[key] = true;
        var entry = ensureFamily(clean);
        if (!entry) return;
        entry.declared = true;
        entry.faces.push({
          weight: String(face.weight || '400'),
          weightRange: parseWeightRange(face.weight || '400'),
          style: normalizeFontStyle(face.style || 'normal'),
          status: String(face.status || 'unloaded'),
          unicodeRange: String(face.unicodeRange || '')
        });
      };

      try {
        if (typeof docFonts.forEach === 'function') {
          docFonts.forEach(handleFace);
        } else if (typeof Symbol !== 'undefined' && docFonts[Symbol.iterator]) {
          var iter = docFonts[Symbol.iterator]();
          var step;
          while (!(step = iter.next()).done) {
            handleFace(step.value);
          }
        } else if (typeof docFonts.length === 'number') {
          for (var dfi = 0; dfi < docFonts.length; dfi++) {
            handleFace(docFonts[dfi]);
          }
        }
      } catch (e) { /* ignore malformed stub */ }
    }

    // (a) Readable @font-face rules + stylesheet font-family stacks
    var sheets = document.styleSheets || [];
    var walkRules = function(rules, sheetWhere) {
      if (!rules) return;
      for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        if (!rule) continue;
        var isFontFace = (rule.type === 5) ||
          (typeof CSSFontFaceRule !== 'undefined' && rule instanceof CSSFontFaceRule) ||
          (!rule.selectorText && rule.cssText && /^\s*@font-face\b/i.test(rule.cssText));
        if (isFontFace) {
          var fam = stripFontQuotes(extractRuleProp(rule, 'font-family'));
          if (fam) {
            var entry = ensureFamily(fam);
            if (entry) {
              entry.declared = true;
              if (!entry.declaredIn) entry.declaredIn = sheetWhere;
              var wt = extractRuleProp(rule, 'font-weight') || '400';
              var st = extractRuleProp(rule, 'font-style') || 'normal';
              entry.rules.push({
                weight: wt,
                weightRange: parseWeightRange(wt),
                style: normalizeFontStyle(st),
                where: sheetWhere
              });
            }
          }
          continue;
        }
        if (rule.cssRules) {
          walkRules(rule.cssRules, sheetWhere);
        }
        if (rule.style && typeof rule.style.getPropertyValue === 'function') {
          var ff = rule.style.getPropertyValue('font-family');
          if (ff) addCandidatesFromStack(ff);
        }
      }
    };

    for (var shi = 0; shi < sheets.length; shi++) {
      var sheet = sheets[shi];
      var rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (e) {
        var uh = sheet.href || (sheet.ownerNode && sheet.ownerNode.getAttribute && sheet.ownerNode.getAttribute('href')) || '';
        if (uh) unreadableHrefs.push(uh);
        continue;
      }
      if (rules) {
        walkRules(rules, sheetDisplayWhere(sheet));
      }
    }

    // (b) First family of computed font-family of up to 2,000 elements (document order)
    var allNodes = document.querySelectorAll ? document.querySelectorAll('*') : [];
    var pageElements = [];
    for (var ni = 0; ni < allNodes.length; ni++) {
      if (!kit.isAgntDOMNode(allNodes[ni])) {
        pageElements.push(allNodes[ni]);
      }
    }
    var totalElements = pageElements.length;
    var capped = totalElements > FONT_ELEMENT_CAP;
    var scanLimit = capped ? FONT_ELEMENT_CAP : totalElements;

    for (var ei = 0; ei < scanLimit; ei++) {
      var el = pageElements[ei];
      var compFF = '';
      try {
        compFF = (board ? getComputedStyle(el) : stylesheets.rowStyle(el)).getPropertyValue('font-family');
      } catch (e) { compFF = ''; }
      if (!compFF) continue;
      var parsed = parseFontStack(compFF);
      if (parsed.length > 0) {
        var firstFam = parsed[0];
        var firstKey = firstFam.toLowerCase();
        if (!isGenericFont(firstFam) && !FONT_CSS_KEYWORDS[firstKey] && !/^var\(/i.test(firstFam)) {
          addCandidate(firstFam);
          if (familyMap[firstKey]) {
            familyMap[firstKey].fromComputed = true;
          }
        }
        for (var pi = 1; pi < parsed.length; pi++) {
          addCandidate(parsed[pi]);
        }
      }
    }

    // (d) Canvas installed-font check ONLY for names with NO FontFace in
    // document.fonts (any face, any status) and NO @font-face rule.
    var measureInstalled = createCanvasFontMeasurer();
    for (var ci = 0; ci < candidateNames.length; ci++) {
      var cand = candidateNames[ci];
      var ckey = cand.toLowerCase();
      if (fontFaceKeys[ckey]) continue;
      if (familyMap[ckey] && familyMap[ckey].declared) continue;
      var matches = {};
      if (measureInstalled(cand, matches)) {
        var instEntry = ensureFamily(cand);
        if (instEntry) {
          instEntry.installed = true;
          instEntry.genericMatches = matches;
        }
      }
    }

    // Fill declaredIn for cross-origin declared families (present in document.fonts
    // but not in any readable @font-face rule).
    for (var fi = 0; fi < familyOrder.length; fi++) {
      var fe = familyMap[familyOrder[fi]];
      if (fe && fe.declared && !fe.declaredIn) {
        fe.declaredIn = resolveCrossOriginLinkHref(fe.name, unreadableHrefs);
      }
    }

    // (e) Generic families
    for (var gi = 0; gi < FONT_GENERIC_LIST.length; gi++) {
      ensureFamily(FONT_GENERIC_LIST[gi]);
    }

    // Build ordered, deduplicated list:
    // 1. --font-* tokens
    // 2. Named families (declared or installed; neither declared nor installed is omitted)
    // 3. Generic families
    var namedFamilies = [];
    var genericFamilies = [];
    for (var oi = 0; oi < familyOrder.length; oi++) {
      var ent = familyMap[familyOrder[oi]];
      if (!ent) continue;
      if (ent.kind === 'generic') {
        genericFamilies.push(ent);
      } else if (ent.declared || ent.installed) {
        namedFamilies.push(ent);
      }
    }

    return {
      tokens: tokens,
      families: namedFamilies,
      generics: genericFamilies,
      familyMap: familyMap,
      fontFaceKeys: fontFaceKeys,
      unreadableHrefs: unreadableHrefs,
      measureInstalled: measureInstalled,
      totalElements: totalElements,
      scannedElements: scanLimit,
      capped: capped
    };
  }

  function isFontWeightDeclared(entry, weight) {
    if (!entry || !entry.declared) return true;
    for (var i = 0; i < entry.faces.length; i++) {
      if (weightMatchesRange(weight, entry.faces[i].weightRange)) return true;
    }
    for (var j = 0; j < entry.rules.length; j++) {
      if (weightMatchesRange(weight, entry.rules[j].weightRange)) return true;
    }
    return false;
  }

  function isFontWeightLoaded(entry, weight, style) {
    if (!entry) return false;
    var wantStyle = normalizeFontStyle(style || 'normal');
    if (entry.kind === 'generic') return true;
    if (entry.declared) {
      if (!entry.faces || entry.faces.length === 0) return false;
      var matched = 0;
      for (var i = 0; i < entry.faces.length; i++) {
        var f = entry.faces[i];
        if (weightMatchesRange(weight, f.weightRange) && f.style === wantStyle) {
          matched++;
          if (f.status !== 'loaded') return false;
        }
      }
      return matched > 0;
    }
    return !!entry.installed;
  }

  function canDrawInOwnFace(entry, weight, style) {
    if (!entry) return false;
    if (entry.kind === 'generic') return true;
    if (entry.declared) {
      return isFontWeightLoaded(entry, weight, style);
    }
    return !!entry.installed;
  }

  function allFontFacesLoaded(entry) {
    if (!entry) return false;
    if (entry.kind === 'generic') return true;
    if (!entry.declared) return !!entry.installed;
    if (!entry.faces || entry.faces.length === 0) return false;
    for (var i = 0; i < entry.faces.length; i++) {
      if (entry.faces[i].status !== 'loaded') return false;
    }
    return true;
  }

  function fontStatus(row, stack) {
    var name = parseFontStack(stack)[0];
    if (!name || isGenericFont(name) || FONT_CSS_KEYWORDS[name.toLowerCase()]) return;
    var faces = [];
    if (document.fonts && document.fonts.forEach) document.fonts.forEach(function(face) {
      if (normalizeFontKey(face.family) === normalizeFontKey(name)) faces.push(face);
    });
    function loaded() { return faces.every(function(face) { return face.status === 'loaded'; }); }
    if (faces.length ? loaded() : createCanvasFontMeasurer()(name)) return;
    var note = row.appendChild(ui.caption(name + ' is not loaded. The board may show a fallback.'));
    faces.forEach(function(face) {
      if (face.loaded) face.loaded.then(function() { if (loaded()) note.remove(); }, function() {});
    });
  }

  return {
    FONT_CSS_KEYWORDS: FONT_CSS_KEYWORDS,
    FONT_WEIGHT_STEPS: FONT_WEIGHT_STEPS,
    stripFontQuotes: stripFontQuotes,
    isGenericFont: isGenericFont,
    quoteFontFamily: quoteFontFamily,
    parseFontStack: parseFontStack,
    buildFontStack: buildFontStack,
    formatCountWithCommas: formatCountWithCommas,
    resolveCrossOriginLinkHref: resolveCrossOriginLinkHref,
    discoverFontCatalog: discoverFontCatalog,
    isFontWeightDeclared: isFontWeightDeclared,
    isFontWeightLoaded: isFontWeightLoaded,
    canDrawInOwnFace: canDrawInOwnFace,
    allFontFacesLoaded: allFontFacesLoaded,
    fontStatus: fontStatus
  };
});
