// CSS text without the page: tokens, selectors, lists and shorthands.
window.__devtool_style_editor_part('css-syntax', [], function() {
  'use strict';

  function escapeCssIdent(str) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(str);
    return String(str).replace(/([^\w-])/g, '\\$1');
  }

  // selectorSpecificity approximates CSS specificity for one complex selector
  // as [ids, classes/attributes/pseudo-classes, types/pseudo-elements].
  function selectorSpecificity(sel) {
    var s = String(sel).replace(/"[^"]*"|'[^']*'/g, '');
    var ids = (s.match(/#[\w-]+/g) || []).length;
    var pseudoEls = (s.match(/::[\w-]+/g) || []).length;
    s = s.replace(/::[\w-]+/g, ' ');
    var cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!not\(|is\(|where\()[\w-]+/g) || []).length;
    var types = (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:[\w-]+(\([^)]*\))?/g, ' ')
      .match(/(^|[\s>+~])([a-zA-Z][\w-]*)/g) || []).length;
    return [ids, cls, types + pseudoEls];
  }

  function compareSpecificity(a, b) {
    for (var i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  // authoredSource finds the declaration that sets `property` on `element`
  // from the page's own stylesheets: the matching rule with the highest
  // (importance, specificity, order). inlineBefore is the element's inline
  // value before agnt's edit, which wins over every non-important rule.
  // Returns {selector, sheet, media, value, important} or null.
  // A longhand can be authored through a shorthand ("background:
  // var(--x)"); CSSOM then reads the longhand back empty. These are the
  // shorthands to try, nearest first.
  function shorthandsFor(property) {
    var m;
    if (property === 'background-color' || property === 'background-image') return ['background'];
    if ((m = /^(padding|margin)-(top|right|bottom|left)$/.exec(property))) return [m[1]];
    if ((m = /^border-(top|right|bottom|left)-(color|width|style)$/.exec(property))) return ['border-' + m[1], 'border-' + m[2], 'border'];
    if (/^border-(top|bottom)-(left|right)-radius$/.test(property)) return ['border-radius'];
    if (/^font-(size|weight|family|style|variant)$/.test(property) || property === 'line-height') return ['font'];
    if (property === 'row-gap' || property === 'column-gap') return ['gap'];
    if (/^flex-(grow|shrink|basis)$/.test(property)) return ['flex'];
    if (/^grid-template-(rows|columns|areas)$/.test(property)) return ['grid-template', 'grid'];
    if (/^(top|right|bottom|left)$/.test(property)) return ['inset'];
    return [];
  }

  // splitSelectorList splits a selector list at its top-level commas (not
  // those inside :is(), :not() or attribute values).
  function splitSelectorList(sel) {
    var out = [];
    var depth = 0;
    var quote = '';
    var start = 0;
    for (var i = 0; i < sel.length; i++) {
      var c = sel.charAt(i);
      if (c === '\\') { i++; continue; }
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) { out.push(sel.slice(start, i)); start = i + 1; }
    }
    out.push(sel.slice(start));
    return out;
  }

  function normalizeCondition(text) {
    return text.trim().replace(/\s+/g, ' ');
  }

  var SHORTHAND_LONGHANDS = {
    'padding': ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    'margin': ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
    'border-style': ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'],
    'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
    'border-top': ['border-top-width', 'border-top-style', 'border-top-color'],
    'border-right': ['border-right-width', 'border-right-style', 'border-right-color'],
    'border-bottom': ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'],
    'border-left': ['border-left-width', 'border-left-style', 'border-left-color'],
    'border': [
      'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
      'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
      'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'
    ],
    'background': [
      'background-color', 'background-image', 'background-position', 'background-size',
      'background-repeat', 'background-origin', 'background-clip', 'background-attachment'
    ],
    'inset': ['top', 'right', 'bottom', 'left'],
    'gap': ['row-gap', 'column-gap'],
    'grid-gap': ['row-gap', 'column-gap'],
    'overflow': ['overflow-x', 'overflow-y'],
    'outline': ['outline-width', 'outline-style', 'outline-color'],
    'flex': ['flex-grow', 'flex-shrink', 'flex-basis'],
    'font': ['font-style', 'font-variant', 'font-weight', 'font-size', 'line-height', 'font-family'],
    'place-items': ['align-items', 'justify-items'],
    'place-content': ['align-content', 'justify-content'],
    'place-self': ['align-self', 'justify-self'],
    'text-decoration': ['text-decoration-line', 'text-decoration-style', 'text-decoration-color']
  };

  function normSelectorText(sel) {
    return String(sel || '').replace(/\s+/g, ' ').trim();
  }

  function cssIsDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  function cssIsHexDigit(ch) {
    return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
  }

  function cssIsWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
  }

  function cssIsNewline(ch) {
    return ch === '\n' || ch === '\r' || ch === '\f';
  }

  function cssIsIdentStartChar(ch) {
    if (!ch) return false;
    var code = ch.charCodeAt(0);
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;
  }

  function cssIsIdentChar(ch) {
    if (!ch) return false;
    return cssIsIdentStartChar(ch) || cssIsDigit(ch) || ch === '-';
  }

  function cssIsValidEscape(str, idx) {
    if (str.charAt(idx) !== '\\') return false;
    if (idx + 1 >= str.length) return true;
    return !cssIsNewline(str.charAt(idx + 1));
  }

  function cssStartsIdent(str, idx) {
    var c0 = str.charAt(idx);
    if (!c0) return false;
    if (c0 === '-') {
      var c1 = str.charAt(idx + 1);
      if (!c1) return false;
      return cssIsIdentStartChar(c1) || c1 === '-' || cssIsValidEscape(str, idx + 1);
    }
    if (cssIsIdentStartChar(c0)) return true;
    return cssIsValidEscape(str, idx);
  }

  function cssStartsNumber(str, idx) {
    var c0 = str.charAt(idx);
    if (cssIsDigit(c0)) return true;
    if (c0 === '.') return cssIsDigit(str.charAt(idx + 1));
    if (c0 === '+' || c0 === '-') {
      var c1 = str.charAt(idx + 1);
      if (cssIsDigit(c1)) return true;
      if (c1 === '.' && cssIsDigit(str.charAt(idx + 2))) return true;
    }
    return false;
  }

  function cssCodePointToString(cp) {
    if (cp === 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return '\uFFFD';
    if (cp <= 0xFFFF) return String.fromCharCode(cp);
    cp -= 0x10000;
    return String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
  }

  // CSS Syntax Level 3 tokenizer. Strips comments, keeps ident case, decodes
  // escapes, and emits number/dimension/percentage/hash/string/url/function/
  // ident/comma/whitespace/bracket/delim tokens with start/end source offsets.
  function cssTokenize(input) {
    var str = String(input === null || input === undefined ? '' : input);
    var len = str.length;
    var pos = 0;
    var tokens = [];

    function consumeEscape() {
      // Assumes str.charAt(pos) === '\\'
      pos++;
      if (pos >= len) return '\uFFFD';
      var ch = str.charAt(pos);
      if (cssIsHexDigit(ch)) {
        var hex = '';
        var count = 0;
        while (pos < len && count < 6 && cssIsHexDigit(str.charAt(pos))) {
          hex += str.charAt(pos);
          pos++;
          count++;
        }
        // Optional single whitespace after hex escape
        if (pos < len && cssIsWhitespace(str.charAt(pos))) {
          if (str.charAt(pos) === '\r' && str.charAt(pos + 1) === '\n') pos += 2;
          else pos++;
        }
        return cssCodePointToString(parseInt(hex, 16));
      }
      pos++;
      return ch;
    }

    function consumeName() {
      var out = '';
      while (pos < len) {
        var ch = str.charAt(pos);
        if (cssIsIdentChar(ch)) {
          out += ch;
          pos++;
        } else if (cssIsValidEscape(str, pos)) {
          out += consumeEscape();
        } else {
          break;
        }
      }
      return out;
    }

    function consumeBadUrlRemnants() {
      while (pos < len) {
        var ch = str.charAt(pos);
        if (ch === ')') {
          pos++;
          return;
        }
        if (cssIsValidEscape(str, pos)) {
          consumeEscape();
        } else {
          pos++;
        }
      }
    }

    function consumeUrl(startPos) {
      // Skip leading whitespace
      while (pos < len && cssIsWhitespace(str.charAt(pos))) pos++;
      var val = '';
      while (pos < len) {
        var ch = str.charAt(pos);
        if (ch === ')') {
          pos++;
          return { type: 'url', value: val, start: startPos, end: pos };
        }
        if (cssIsWhitespace(ch)) {
          while (pos < len && cssIsWhitespace(str.charAt(pos))) pos++;
          if (pos >= len) {
            return { type: 'url', value: val, start: startPos, end: pos };
          }
          if (str.charAt(pos) === ')') {
            pos++;
            return { type: 'url', value: val, start: startPos, end: pos };
          }
          consumeBadUrlRemnants();
          return { type: 'bad-url', value: val, start: startPos, end: pos };
        }
        var code = ch.charCodeAt(0);
        if (ch === '"' || ch === '\'' || ch === '(' ||
            (code <= 0x08) || code === 0x0B || (code >= 0x0E && code <= 0x1F) || code === 0x7F) {
          consumeBadUrlRemnants();
          return { type: 'bad-url', value: val, start: startPos, end: pos };
        }
        if (ch === '\\') {
          if (cssIsValidEscape(str, pos)) {
            val += consumeEscape();
          } else {
            consumeBadUrlRemnants();
            return { type: 'bad-url', value: val, start: startPos, end: pos };
          }
        } else {
          val += ch;
          pos++;
        }
      }
      return { type: 'url', value: val, start: startPos, end: pos };
    }

    while (pos < len) {
      // Strip CSS comments /* ... */
      if (str.charAt(pos) === '/' && str.charAt(pos + 1) === '*') {
        pos += 2;
        while (pos < len) {
          if (str.charAt(pos) === '*' && str.charAt(pos + 1) === '/') {
            pos += 2;
            break;
          }
          pos++;
        }
        continue;
      }

      var start = pos;
      var ch = str.charAt(pos);

      // Whitespace
      if (cssIsWhitespace(ch)) {
        while (pos < len && cssIsWhitespace(str.charAt(pos))) pos++;
        tokens.push({ type: 'whitespace', value: str.slice(start, pos), start: start, end: pos });
        continue;
      }

      // String
      if (ch === '"' || ch === '\'') {
        var quote = ch;
        pos++;
        var sval = '';
        var badStr = false;
        while (pos < len) {
          var sc = str.charAt(pos);
          if (sc === quote) {
            pos++;
            break;
          }
          if (cssIsNewline(sc)) {
            badStr = true;
            break;
          }
          if (sc === '\\') {
            if (pos + 1 >= len) {
              pos++;
              break;
            }
            var nextC = str.charAt(pos + 1);
            if (cssIsNewline(nextC)) {
              // Escaped newline is ignored
              pos += (nextC === '\r' && str.charAt(pos + 2) === '\n') ? 3 : 2;
            } else {
              sval += consumeEscape();
            }
          } else {
            sval += sc;
            pos++;
          }
        }
        tokens.push({ type: badStr ? 'bad-string' : 'string', value: sval, start: start, end: pos });
        continue;
      }

      // Hash
      if (ch === '#') {
        pos++;
        if (pos < len && (cssIsIdentChar(str.charAt(pos)) || cssIsValidEscape(str, pos))) {
          var hFlag = cssStartsIdent(str, pos) ? 'id' : 'unrestricted';
          var hVal = consumeName();
          tokens.push({ type: 'hash', value: hVal, flag: hFlag, start: start, end: pos });
        } else {
          tokens.push({ type: 'delim', value: '#', start: start, end: pos });
        }
        continue;
      }

      // Number / Dimension / Percentage
      if (cssStartsNumber(str, pos)) {
        var isFloat = false;
        if (str.charAt(pos) === '+' || str.charAt(pos) === '-') pos++;
        while (pos < len && cssIsDigit(str.charAt(pos))) pos++;
        if (str.charAt(pos) === '.' && cssIsDigit(str.charAt(pos + 1))) {
          isFloat = true;
          pos++;
          while (pos < len && cssIsDigit(str.charAt(pos))) pos++;
        }
        if ((str.charAt(pos) === 'e' || str.charAt(pos) === 'E')) {
          var expIdx = pos + 1;
          if (str.charAt(expIdx) === '+' || str.charAt(expIdx) === '-') expIdx++;
          if (cssIsDigit(str.charAt(expIdx))) {
            isFloat = true;
            pos = expIdx;
            while (pos < len && cssIsDigit(str.charAt(pos))) pos++;
          }
        }
        var repr = str.slice(start, pos);
        var num = parseFloat(repr);
        if (cssStartsIdent(str, pos)) {
          var unit = consumeName();
          tokens.push({ type: 'dimension', value: num, repr: repr, unit: unit, start: start, end: pos });
        } else if (str.charAt(pos) === '%') {
          pos++;
          tokens.push({ type: 'percentage', value: num, repr: repr, start: start, end: pos });
        } else {
          tokens.push({ type: 'number', value: num, repr: repr, flag: isFloat ? 'number' : 'integer', start: start, end: pos });
        }
        continue;
      }

      // Ident / Function / URL
      if (cssStartsIdent(str, pos)) {
        var ident = consumeName();
        if (str.charAt(pos) === '(') {
          pos++;
          if (ident.toLowerCase() === 'url') {
            var look = pos;
            while (look < len && cssIsWhitespace(str.charAt(look))) look++;
            var nextCh = str.charAt(look);
            if (nextCh === '"' || nextCh === '\'') {
              tokens.push({ type: 'function', value: ident, start: start, end: pos });
            } else {
              tokens.push(consumeUrl(start));
            }
          } else {
            tokens.push({ type: 'function', value: ident, start: start, end: pos });
          }
        } else {
          tokens.push({ type: 'ident', value: ident, start: start, end: pos });
        }
        continue;
      }

      // Punctuation & delimiters
      pos++;
      if (ch === ',') tokens.push({ type: 'comma', value: ',', start: start, end: pos });
      else if (ch === ':') tokens.push({ type: 'colon', value: ':', start: start, end: pos });
      else if (ch === ';') tokens.push({ type: 'semicolon', value: ';', start: start, end: pos });
      else if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}') {
        tokens.push({ type: ch, value: ch, start: start, end: pos });
      } else {
        tokens.push({ type: 'delim', value: ch, start: start, end: pos });
      }
    }

    return tokens;
  }

  function trimTokenSlice(tokens) {
    var s = 0;
    var e = tokens.length;
    while (s < e && tokens[s].type === 'whitespace') s++;
    while (e > s && tokens[e - 1].type === 'whitespace') e--;
    return tokens.slice(s, e);
  }

  function splitTopLevelCommas(tokens) {
    var segments = [];
    var current = [];
    var depth = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.type === 'bad-string' || tk.type === 'bad-url') return null;
      if (tk.type === 'function' || tk.type === '(' || tk.type === '[' || tk.type === '{') {
        depth++;
        current.push(tk);
      } else if (tk.type === ')' || tk.type === ']' || tk.type === '}') {
        depth--;
        if (depth < 0) return null;
        current.push(tk);
      } else if (tk.type === 'comma' && depth === 0) {
        var seg = trimTokenSlice(current);
        if (seg.length === 0) return null;
        segments.push(seg);
        current = [];
      } else {
        current.push(tk);
      }
    }
    if (depth !== 0) return null;
    var lastSeg = trimTokenSlice(current);
    if (lastSeg.length === 0) return null;
    segments.push(lastSeg);
    return segments;
  }

  // Group top-level tokens of a segment (stripping whitespace), keeping each
  // function call together as { kind:'fn', name, tokens, start, end }.
  function groupSegmentItems(tokens) {
    var items = [];
    var i = 0;
    while (i < tokens.length) {
      var t = tokens[i];
      if (t.type === 'whitespace') { i++; continue; }
      if (t.type === 'bad-string' || t.type === 'bad-url') return null;
      if (t.type === 'function') {
        var fnStart = i;
        var depth = 1;
        i++;
        while (i < tokens.length && depth > 0) {
          var ft = tokens[i];
          if (ft.type === 'bad-string' || ft.type === 'bad-url') return null;
          if (ft.type === 'function' || ft.type === '(') depth++;
          else if (ft.type === ')') depth--;
          i++;
        }
        if (depth !== 0) return null;
        var slice = tokens.slice(fnStart, i);
        items.push({
          kind: 'fn',
          name: t.value.toLowerCase(),
          rawName: t.value,
          tokens: slice,
          start: slice[0].start,
          end: slice[slice.length - 1].end
        });
        continue;
      }
      if (t.type === '(' || t.type === ')' || t.type === '[' || t.type === ']' || t.type === '{' || t.type === '}') {
        return null;
      }
      items.push({ kind: 'tok', token: t, start: t.start, end: t.end });
      i++;
    }
    return items;
  }

  function validateNestedFunctions(tokens, allowedMap) {
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.type === 'bad-string' || tk.type === 'bad-url') return false;
      if (tk.type === 'function') {
        var low = tk.value.toLowerCase();
        if (low === 'env' || !allowedMap[low]) return false;
      }
    }
    return true;
  }

  function itemRaw(item, raw) {
    return raw.slice(item.start, item.end);
  }

  function collectBalancedParenTokens(tokens, startIdx) {
    var inner = [];
    var depth = 1;
    var i = startIdx;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'bad-string' || tok.type === 'bad-url') return null;
      if (tok.type === 'function' || tok.type === '(') {
        depth++;
        inner.push(tok);
      } else if (tok.type === ')') {
        depth--;
        if (depth === 0) {
          return { tokens: inner, nextIdx: i + 1 };
        }
        inner.push(tok);
      } else {
        inner.push(tok);
      }
      i++;
    }
    return null;
  }

  // splitTopLevelCommasRaw: the grid parser splits on top-level
  // commas without trimming and keeps empty groups; the gradient parser's
  // splitTopLevelCommas trims and refuses empty segments. Two functions
  // with one name would let the later silently replace the earlier.
  function splitTopLevelCommasRaw(tokens) {
    var groups = [];
    var cur = [];
    var depth = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (tok.type === 'function' || tok.type === '(' || tok.type === '[') {
        depth++;
        cur.push(tok);
      } else if (tok.type === ')' || tok.type === ']') {
        depth--;
        if (depth < 0) return null;
        cur.push(tok);
      } else if (tok.type === ',' || tok.type === 'comma') {
        if (depth === 0) {
          groups.push(cur);
          cur = [];
        } else {
          cur.push(tok);
        }
      } else {
        cur.push(tok);
      }
    }
    if (depth !== 0) return null;
    groups.push(cur);
    return groups;
  }

  function stripWsTokens(tokens) {
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'whitespace') out.push(tokens[i]);
    }
    return out;
  }

  function arraysEqualExact(a, b) {
    var la = a ? a.length : 0;
    var lb = b ? b.length : 0;
    if (la !== lb) return false;
    for (var i = 0; i < la; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function cssPropToCamel(prop) {
    return String(prop || '').replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); });
  }

  return {
    escapeCssIdent: escapeCssIdent,
    selectorSpecificity: selectorSpecificity,
    compareSpecificity: compareSpecificity,
    shorthandsFor: shorthandsFor,
    splitSelectorList: splitSelectorList,
    normalizeCondition: normalizeCondition,
    SHORTHAND_LONGHANDS: SHORTHAND_LONGHANDS,
    normSelectorText: normSelectorText,
    cssTokenize: cssTokenize,
    trimTokenSlice: trimTokenSlice,
    splitTopLevelCommas: splitTopLevelCommas,
    groupSegmentItems: groupSegmentItems,
    validateNestedFunctions: validateNestedFunctions,
    itemRaw: itemRaw,
    collectBalancedParenTokens: collectBalancedParenTokens,
    splitTopLevelCommasRaw: splitTopLevelCommasRaw,
    stripWsTokens: stripWsTokens,
    arraysEqualExact: arraysEqualExact,
    cssPropToCamel: cssPropToCamel
  };
});
