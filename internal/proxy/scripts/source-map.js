// Source map reading shared by Inspect's source hints and the design
// library's states crawl, which evaluates it in its own isolated world.
// Nothing here touches the page's DOM.
(function() {
  'use strict';
  var limit = 5 * 1024 * 1024;
  var tooLarge = 'source map larger than 5 MB';
  var digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function fail(reason) { throw new Error(reason); }
  function invalid() { fail('invalid source map'); }

  // ECMA-426. Only generated column resets at a line break. A one-field
  // segment explicitly ends the preceding mapping.
  function decode(segment) {
    var values = [], n = 0, scale = 1;
    for (var i = 0; i < segment.length; i++) {
      var d = digits.indexOf(segment[i]);
      if (d < 0 || scale > 1073741824) invalid();
      n += (d & 31) * scale;
      if (n > 4294967295) invalid();
      if (d & 32) scale *= 32;
      else {
        values.push(n === 1 ? -2147483648 : (n & 1 ? -1 : 1) * Math.floor(n / 2));
        scale = 1;
        n = 0;
      }
    }
    if (scale !== 1) invalid();
    return values;
  }

  function lookup(map, line, column) {
    if (!map || map.version !== 3) invalid();
    if (map.sections) {
      var section;
      for (var i = 0; i < map.sections.length; i++) {
        var s = map.sections[i], off = s.offset;
        if (!off || !Number.isInteger(off.line) || !Number.isInteger(off.column) || off.line < 0 || off.column < 0) invalid();
        if (off.line > line || (off.line === line && off.column > column)) break;
        if (section && (off.line < section.offset.line ||
            (off.line === section.offset.line && off.column <= section.offset.column))) invalid();
        section = s;
      }
      if (!section) return null;
      return lookup(section.map, line - section.offset.line,
        column - (line === section.offset.line ? section.offset.column : 0));
    }
    if (!Array.isArray(map.sources) || typeof map.mappings !== 'string') invalid();
    var src = 0, row = 0, col = 0, name = 0, best = -1, hit = null;
    var start = 0;
    for (var l = 0; l <= line; l++) {
      var end = map.mappings.indexOf(';', start);
      if (end < 0) end = map.mappings.length;
      var x = 0;
      while (start < end) {
        var comma = start;
        while (comma < end && map.mappings[comma] !== ',') comma++;
        var a = decode(map.mappings.slice(start, comma));
        start = comma + 1;
        if (a.length !== 1 && a.length !== 4 && a.length !== 5) invalid();
        x += a[0];
        if (x < 0) invalid();
        if (a.length > 1) {
          src += a[1];
          row += a[2];
          col += a[3];
          if (row < 0 || col < 0 || src < 0 || src >= map.sources.length) invalid();
          if (a.length === 5) {
            name += a[4];
            if (!map.names || typeof map.names[name] !== 'string') invalid();
          }
        }
        if (l === line && x <= column && x >= best) {
          if (best === x) invalid();
          best = x;
          hit = a.length === 1 ? null : { map: map, index: src, line: row, column: col };
        }
      }
      if (end === map.mappings.length) break;
      start = end + 1;
    }
    return hit;
  }

  // Comments are already blanked. Ignore quoted delimiters and escaped
  // punctuation without shifting the UTF-16 columns used by source maps.
  function blocks(css, visit, close) {
    var masked = mask(css), stack = [], start = 0, depth = 0;
    for (var i = 0; i < masked.length; i++) {
      var c = masked[i];
      if (c === '\\') { i++; continue; }
      if (c === '(' || c === '[') depth++;
      if (c === ')' || c === ']') depth--;
      if (depth || (c !== '{' && c !== '}' && c !== ';')) continue;
      if (c === '{') {
        while (start < i && /\s/.test(css[start])) start++;
        var prelude = css.slice(start, i).trim();
        if (visit) visit(prelude, start, stack, i);
        stack.push(prelude);
      } else if (c === '}') {
        if (close) close(stack.length, i);
        stack.pop();
      }
      start = i + 1;
    }
    return stack;
  }

  function canonical(text) {
    // Keep strings and escaped combinators in class names intact.
    return text.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|\s*([>+~,])\s*|\s+/g,
      function(token, separator) { return separator || (/^\s/.test(token) ? ' ' : token); });
  }

  function condition(text) {
    // CSSOM supplies spaces in compact queries such as @media(width:1px).
    return canonical(text).replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|\s*([():<=>])\s*/g,
      function(token, separator) { return separator || token; });
  }

  function mask(text, comment, keepStrings, lineComments) {
    var pattern = lineComments ?
      /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g :
      /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
    return text.replace(pattern, function(t) {
      if (t[0] !== '/') return keepStrings ? t : t.replace(/[^\r\n]/g, '_');
      if (comment) comment(t);
      return t.replace(/[^\r\n]/g, ' ');
    });
  }

  function local(url, base) {
    var u = new URL(url, base);
    if (u.origin !== location.origin || !/^https?:$/.test(u.protocol)) fail('the stylesheet is on another origin');
    return u.href;
  }

  function fetchText(url, isMap) {
    var max = isMap ? limit : 10 * 1024 * 1024;
    var reason = isMap ? tooLarge : 'stylesheet larger than 10 MB';
    return window.fetch(url, { credentials: 'same-origin', mode: 'same-origin', cache: isMap ? 'no-cache' : 'default' }).then(function(r) {
      if (!r.ok) fail('HTTP ' + r.status + ' loading ' + (isMap ? 'source map' : 'stylesheet'));
      if (r.headers && Number(r.headers.get('content-length')) > max) fail(reason);
      if (!r.body || !r.body.getReader) return r.text().then(function(text) {
        if (new Blob([text]).size > max) fail(reason);
        return text;
      });
      var reader = r.body.getReader(), size = 0, decoder = new TextDecoder(), text = '';
      function read() {
        return reader.read().then(function(chunk) {
          if (chunk.done) return text + decoder.decode();
          size += chunk.value.length;
          if (size > max) { reader.cancel(); fail(reason); }
          text += decoder.decode(chunk.value, { stream: true });
          return read();
        });
      }
      return read();
    });
  }

  function parse(json) {
    if (json.length > limit || new Blob([json]).size > limit) fail(tooLarge);
    try { return JSON.parse(json); } catch (e) { invalid(); }
  }

  function inlineMap(url) {
    var comma = url.indexOf(',');
    var header = url.slice(5, comma < 0 ? url.length : comma);
    var media = header.split(';')[0].trim() || 'text/plain';
    if (media.toLowerCase() !== 'application/json' || comma < 0) {
      // The type is page text and the reason reaches the AI unquoted.
      fail('unsupported source map data URL (' + (/^[\w.+-]{1,40}\/[\w.+-]{1,40}$/.test(media) ? media : 'unrecognised type') + ')');
    }
    var raw = decodeURIComponent(url.slice(comma + 1));
    if (!/;\s*base64\s*$/i.test(header)) return parse(raw);
    if (raw.length > Math.ceil(limit / 3) * 4) fail(tooLarge);
    var binary = atob(raw);
    if (binary.length > limit) fail(tooLarge);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var json;
    try { json = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) { fail('cannot decode source map as UTF-8'); }
    return parse(json);
  }

  // What the stylesheet's own comments say: its map (the last one wins, as
  // in a browser) and the tool that wrote it.
  function comments(css) {
    var found = { url: '', marker: false, tool: '' };
    mask(css, function(t) {
      if (/^\/\*!?\s*tailwindcss\b/i.test(t)) found.marker = true;
      if (/^\/\*!\s*tailwindcss\s+v\d/i.test(t)) found.tool = 'tailwind';
      if (/^\/\*!?\s*(?:generated|compiled) (?:by|with) (?:dart )?sass\b/i.test(t)) found.tool = 'sass';
      if (/^\/\*!?\s*(?:generated|processed) (?:by|with) postcss\b/i.test(t)) found.tool = 'postcss';
      var match = /^\/\*#\s*sourceMappingURL\s*=\s*([\s\S]+?)\s*\*\/$/.exec(t);
      if (match) found.url = match[1];
    });
    return found;
  }

  function mapHint(tool) {
    var setting = '';
    if (document.querySelector('script#__NEXT_DATA__') || window.__NEXT_DATA__ || window.__next_f) {
      setting = 'Next.js dev generates CSS maps automatically. Check custom CSS loaders';
    } else if (Array.prototype.some.call(document.scripts, function(script) {
      try { return script.src && new URL(script.src, document.baseURI).pathname === '/@vite/client'; }
      catch (e) { return false; }
    })) {
      setting = 'Vite css.devSourcemap: true';
    } else if (window.__webpack_require__ || window.webpackChunk || window.webpackJsonp ||
        Object.keys(window).some(function(k) { return /^webpackChunk/.test(k) && Array.isArray(window[k]); })) {
      setting = 'webpack css-loader sourceMap: true and devtool: "source-map"';
    } else if (tool === 'tailwind') setting = 'Tailwind CLI --map or PostCSS map: true';
    else if (tool === 'postcss') setting = 'PostCSS map: true';
    else if (tool === 'sass') setting = 'Sass CLI --source-map';
    return setting ? 'CSS source maps: ' + setting : 'Turn on CSS source maps in your build tool.';
  }

  function loadMap(url, base) {
    if (/^data:/i.test(url)) return Promise.resolve().then(function() { return inlineMap(url); });
    return fetchText(local(url, base), true).then(parse);
  }

  // Everything below checks a mapping before anyone sees its line. A
  // position is UTF-16 code units, as both CDP and source maps count.
  var reasons = {
    changed: 'the stylesheet changed during the crawl',
    unmapped: 'no source mapping at this rule',
    mismatch: 'the source map points at text that is not this rule; it may be stale or wrong',
    notRule: 'the source map does not point at a rule',
    sass: 'the selector is built by Sass, so the map cannot be checked',
    less: 'the selector is built by Less, so the map cannot be checked',
    mixin: 'the rule comes from a Sass mixin, so the map cannot be checked',
    extend: 'the selector is changed by Sass @extend, so the map cannot be checked',
    tailwind: 'the rule is generated by a Tailwind directive, so the map cannot be checked',
    indented: 'the source uses indented syntax, so the map cannot be checked',
    tooMany: 'the nested selector has too many combinations to check'
  };

  // CDP counts lines at line feeds.
  function offsetAt(text, line, column) {
    var at = 0;
    for (var l = 0; l < line; l++) {
      at = text.indexOf('\n', at);
      if (at < 0) return -1;
      at++;
    }
    var end = text.indexOf('\n', at);
    if (end < 0) end = text.length;
    return at + column <= end ? at + column : -1;
  }

  // The same split Inspect uses for generated and original rows.
  function positionOf(text, offset) {
    var rows = text.slice(0, offset).split(/\r\n?|\n/);
    return { line: rows.length - 1, column: rows[rows.length - 1].length };
  }

  // Sass #{} and Less @{} interpolation braces are not blocks. Keep their
  // width and a marker compose() refuses.
  function tree(text, lineComments) {
    var src = mask(text, null, true, lineComments).replace(/([#@])\{[^{}]*\}/g, function(m, sigil) {
      return sigil + new Array(m.length).join(sigil === '#' ? '\u0001' : '\u0002');
    }), list = [], open = [];
    blocks(src, function(prelude, start, parents, brace) {
      list.push({ prelude: prelude, start: start, brace: brace, end: src.length, parent: open.length ? open[open.length - 1] : -1 });
      open.push(list.length - 1);
    }, function(depth, end) {
      var i = open.pop();
      if (i !== undefined) list[i].end = end;
    });
    return { src: src, list: list };
  }

  // Top-level commas only: not inside strings, brackets or parentheses.
  function split(selector) {
    var masked = mask(selector), parts = [], depth = 0, start = 0;
    for (var i = 0; i < masked.length; i++) {
      var c = masked[i];
      if (c === '\\') { i++; continue; }
      if (c === '(' || c === '[') depth++;
      if (c === ')' || c === ']') depth--;
      if (c === ',' && !depth) { parts.push(selector.slice(start, i).trim()); start = i + 1; }
    }
    parts.push(selector.slice(start).trim());
    return parts;
  }

  function substitute(selector, parent) {
    var masked = mask(selector), out = '', found = false;
    for (var i = 0; i < selector.length; i++) {
      if (masked[i] === '\\') { out += selector.slice(i, i + 2); i++; continue; }
      if (masked[i] === '&') { out += parent; found = true; } else out += selector[i];
    }
    return found ? out : null;
  }

  // Compose the absolute selector list of block i from its ancestors, the
  // way Sass, Less and native nesting write it out.
  function compose(t, i) {
    var chain = [];
    for (var b = i; b >= 0; b = t.list[b].parent) chain.unshift(t.list[b].prelude);
    var current = [''];
    for (var k = 0; k < chain.length; k++) {
      var p = chain[k];
      if (/#\{|\u0001/.test(p)) return { reason: reasons.sass };
      if (/@\{|\u0002/.test(p)) return { reason: reasons.less };
      if (p.charAt(0) === '@') {
        if (/^@(?:media|supports|container|layer|scope|starting-style)\b/i.test(p)) continue;
        if (/^@(?:mixin|include)\b/.test(p)) return { reason: reasons.mixin };
        if (/^@(?:each|for|if|else|while|function|at-root)\b/.test(p)) return { reason: reasons.sass };
        return { reason: reasons.notRule };
      }
      if (/^[.#][\w-]+\s*\(/.test(p) || /\)\s*when\b/.test(p)) return { reason: reasons.less };
      var next = [], parts = split(p);
      for (var a = 0; a < current.length; a++) {
        for (var c = 0; c < parts.length; c++) {
          var replaced = substitute(parts[c], current[a]);
          next.push(replaced !== null ? replaced : current[a] ? current[a] + ' ' + parts[c] : parts[c]);
        }
      }
      if (next.length > 256) return { reason: reasons.tooMany };
      current = next;
    }
    return { list: current.map(selectorKey) };
  }

  // Tolerate the rewrites every build makes: whitespace, legacy
  // pseudo-elements and quoting.
  function selectorKey(selector) {
    return canonical(selector.trim())
      .replace(/(^|[^:\\]):(before|after|first-line|first-letter)\b/gi, function(_, before, name) { return before + '::' + name.toLowerCase(); })
      .replace(/\[\s*([\w-]+)\s*([~|^$*]?=)\s*([^\]"'\s]+)\s*\]/g, '[$1$2"$3"]')
      .replace(/'((?:\\.|[^'\\"])*)'/g, '"$1"');
  }

  function moduleMatch(generated, original) {
    var plain = original.replace(/:(?:global|local)\(([^()]*)\)/g, '$1');
    var pattern = plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\.((?:[\w-]|\\\\.)+)/g, function(_, name) { return '\\.[\\w-]*' + name + '[\\w-]*'; });
    return new RegExp('^' + pattern + '$').test(generated);
  }

  // Every generated alternative must be one the source writes. A source
  // rule can generate several rules, so the source list may be longer.
  function sameSelector(generated, original, file) {
    var module = /\.module\.(?:css|scss|sass|less)$/i.test(file || '');
    return generated.every(function(g) {
      return original.some(function(o) { return g === o || (module && moduleMatch(g, o)); });
    });
  }

  function innermost(t, offset, inPrelude) {
    var found = -1;
    for (var i = 0; i < t.list.length; i++) {
      var b = t.list[i];
      var inside = inPrelude ? offset >= b.start && offset <= b.brace : offset > b.brace && offset < b.end;
      if (inside && (found < 0 || b.start >= t.list[found].start)) found = i;
    }
    return found;
  }

  // The generated side: the selector or property must really be where
  // Chrome said, or the text we fetched is not the text Chrome parsed.
  function generated(css, item) {
    var t = item.tree, at = offsetAt(css, item.line, item.column);
    if (at < 0 || !item.selector || css.slice(at, at + item.selector.length) !== item.selector) return { reason: reasons.changed };
    var block = innermost(t, at, true);
    if (block < 0) return { reason: reasons.changed };
    var composed = compose(t, block);
    var rule = { block: block, list: composed.list, reason: composed.reason, at: positionOf(css, t.list[block].start) };
    var decls = (item.decls || []).map(function(d) {
      var off = offsetAt(css, d.line, d.column), name = d.property || '';
      if (off < 0 || !name || css.slice(off, off + name.length).toLowerCase() !== name.toLowerCase()) return { reason: reasons.changed };
      if (innermost(t, off, false) !== block) return { reason: reasons.changed };
      return { at: positionOf(css, off), property: name };
    });
    return { rule: rule, decls: decls };
  }

  // Find the served rule by its unique selector text, the way the crawl
  // found its served line, and only if that line still matches.
  function unique(css, selector, line) {
    var i = selector ? css.indexOf(selector) : -1;
    if (i < 0 || css.indexOf(selector, i + selector.length) >= 0 || !/^\s*\{/.test(css.slice(i + selector.length))) return null;
    var before = css.slice(0, i), row = before.split('\n').length;
    if (row !== line) return null;
    return { line: row - 1, column: i - before.lastIndexOf('\n') - 1 };
  }

  // The original side, against the source text: sourcesContent, or the
  // file on disk when the map carries none.
  function original(text, file, hit, gen, property) {
    if (/\.(?:sass|styl)$/i.test(file || '')) return { reason: reasons.indented };
    var lineComments = /\.(?:scss|less)$/i.test(file || '');
    var source = text.split(/\r\n?|\n/).join('\n');
    var rows = source.split('\n'), row = rows[hit.line];
    if (row === undefined || hit.column > row.length) return { reason: reasons.mismatch };
    var masked = mask(source, null, true, lineComments).split('\n')[hit.line];
    if (/^\s*@(?:tailwind\s+(?:utilities|components|base)|import\s+(["'])tailwindcss(?:\/[\w-]+)?\1|apply\b)/.test(masked)) return { reason: reasons.tailwind };
    if (/^\s*@include\b/.test(masked)) return { reason: reasons.mixin };
    var t = tree(source, lineComments);
    var offset = hit.column;
    for (var l = 0; l < hit.line; l++) offset += rows[l].length + 1;
    var block;
    if (property) {
      if (t.src.slice(offset, offset + property.length).toLowerCase() !== property.toLowerCase() ||
          !/^\s*:/.test(t.src.slice(offset + property.length))) return { reason: reasons.mismatch };
      // compose() passes through a nested @media to the rule around it.
      block = innermost(t, offset, false);
    } else {
      while (offset < t.src.length && /\s/.test(t.src[offset])) offset++;
      block = innermost(t, offset, true);
    }
    if (block < 0) return { reason: property ? reasons.mismatch : reasons.notRule };
    var composed = compose(t, block);
    if (composed.reason) return { reason: composed.reason };
    if (!sameSelector(gen.list, composed.list, file)) {
      return { reason: /@extend\b/.test(t.src) ? reasons.extend : reasons.mismatch };
    }
    return { line: hit.line + 1 };
  }

  window.__devtool_source_map = {
    limit: limit, tooLarge: tooLarge, decode: decode, lookup: lookup, blocks: blocks, canonical: canonical,
    condition: condition, mask: mask, local: local, fetchText: fetchText, parse: parse, inlineMap: inlineMap,
    comments: comments, mapHint: mapHint, loadMap: loadMap, reasons: reasons, offsetAt: offsetAt, positionOf: positionOf, tree: tree,
    compose: compose, selectorKey: selectorKey, sameSelector: sameSelector, generated: generated,
    unique: unique, original: original
  };
})();
