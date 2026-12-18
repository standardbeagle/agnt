// Inspect source hints. CSSOM identifies the declaration. Only a source map
// can name an original file, and only an actual generated rule can name a class.
(function() {
  'use strict';
  window.__devtool_style_editor_ext_register('source', function(host) {
    var limit = 5 * 1024 * 1024;
    var tooLarge = 'source map larger than 5 MB';
    var noMap = 'the stylesheet has no source map (enable CSS source maps in dev: Vite css.devSourcemap: true)';
    var cache = new WeakMap();
    var links = new Map();
    var digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

    function miss(reason) { return { kind: 'unmapped', reason: reason }; }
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

    function original(map, text, selector) {
      // Mask comments and quoted strings without moving UTF-16 positions.
      if (!selector) return miss('the rule has no generated selector');
      var css = mask(text, null, true);
      var boundaries = mask(text);
      var count = 0, at = -1, pos = 0;
      while ((pos = css.indexOf(selector, pos)) >= 0) {
        var left = pos - 1, right = pos + selector.length;
        while (left >= 0 && /\s/.test(css[left])) left--;
        while (right < css.length && /\s/.test(css[right])) right++;
        if (boundaries[right] === '{' && (left < 0 || /[;{}]/.test(boundaries[left]))) {
          count++;
          at = pos;
        }
        pos += selector.length;
      }
      if (count !== 1) return miss('the rule appears ' + count + ' times in the generated stylesheet');
      var lines = text.slice(0, at).split(/\r\n?|\n/);
      var hit = lookup(map, lines.length - 1, lines[lines.length - 1].length);
      if (!hit) return miss('no source mapping at the rule on that line');
      var m = hit.map, path = m.sources[hit.index];
      if (!path || typeof path !== 'string') invalid();
      if (m.sourceRoot && typeof m.sourceRoot !== 'string') invalid();
      if (m.sourceRoot) path = m.sourceRoot.replace(/\/?$/, '/') + path.replace(/^\.\//, '');
      path = path.replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '');
      var result = { kind: 'sourcemap', file: path, line: hit.line + 1, column: hit.column + 1 };
      var content = m.sourcesContent && m.sourcesContent[hit.index];
      if (typeof content === 'string') {
        var rows = content.split(/\r\n?|\n/);
        if (hit.line >= rows.length || hit.column > rows[hit.line].length) return miss('the original selector could not be read');
        rows[hit.line] = rows[hit.line].slice(hit.column);
        var match = /^\s*([^;{}]+)\{/.exec(rows.slice(hit.line).join('\n'));
        if (!match || !match[1].trim()) return miss('the original selector could not be read');
        result.selector = match[1].trim().replace(/[\r\n]+/g, ' ');
      }
      if (/\.module\.(css|scss|sass|less)$/.test(path) && result.selector !== selector) {
        result.kind = 'module';
        result.generated = selector;
      }
      return result;
    }

    function mask(text, comment, keepStrings) {
      return text.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, function(t) {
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

    function fetchText(url, capped) {
      return window.fetch(url, { credentials: 'same-origin', mode: 'same-origin' }).then(function(r) {
        if (!r.ok) fail('HTTP ' + r.status + ' loading ' + (capped ? 'source map' : 'stylesheet'));
        if (capped && r.headers && Number(r.headers.get('content-length')) > limit) fail(tooLarge);
        if (!capped || !r.body || !r.body.getReader) return r.text();
        var reader = r.body.getReader(), size = 0, decoder = new TextDecoder(), text = '';
        function read() {
          return reader.read().then(function(chunk) {
            if (chunk.done) return text + decoder.decode();
            size += chunk.value.length;
            if (size > limit) { reader.cancel(); fail(tooLarge); }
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

    function load(url, base) {
      var data = /^data:application\/json(?:;charset=utf-8)?(;base64)?,/i.exec(url);
      if (!data) return fetchText(local(url, base), true).then(parse);
      var raw = url.slice(data[0].length);
      if (!data[1]) return parse(decodeURIComponent(raw));
      if (raw.length > Math.ceil(limit / 3) * 4) fail(tooLarge);
      var binary = atob(raw);
      if (binary.length > limit) fail(tooLarge);
      return parse(decodeURIComponent(escape(binary)));
    }

    function parsed(key, css, url, base) {
      var table = typeof key === 'string' ? links : cache;
      var hash = 0;
      for (var i = 0; i < css.length; i++) hash = (Math.imul(hash, 31) + css.charCodeAt(i)) | 0;
      var old = table.get(key);
      if (old && old.length === css.length && old.hash === hash && old.css === css && old.base === base) return old.map;
      var entry = { length: css.length, hash: hash, css: css, base: base, map: load(url, base) };
      table.set(key, entry);
      if (entry.map && entry.map.then) entry.map.catch(function() {
        if (table.get(key) === entry) table.delete(key);
      });
      return entry.map;
    }

    function then(value, fn) { return value && value.then ? value.then(fn) : fn(value); }
    function owner(sheet) {
      if (sheet.ownerNode) return sheet.ownerNode;
      var nodes = document.querySelectorAll('style,link');
      for (var i = 0; i < nodes.length; i++) if (nodes[i].sheet === sheet) return nodes[i];
    }

    // Match one CSS identifier, including CSS.escape hex escapes and their
    // optional terminating space. A pseudo must be outside the identifier.
    function single(selector, pseudo) {
      if (pseudo) {
        if (selector.slice(-pseudo.length) !== pseudo) return '';
        selector = selector.slice(0, -pseudo.length);
      }
      if (!/^\.(?:[\w\u0080-\uffff-]|\\(?:[\da-f]{1,6}\s?|[^\r\n]))+$/i.test(selector)) return '';
      return selector.slice(1).replace(/\\([\da-f]{1,6}\s?|.)/gi, function(_, v) {
        return /^[\da-f]/i.test(v) ? String.fromCodePoint(parseInt(v, 16)) : v;
      });
    }

    function atomic(style, prop) {
      if (!style.getPropertyValue(prop)) return false;
      var allowed = host.longhands[prop] || [];
      for (var i = 0; i < style.length; i++) {
        var k = style[i];
        if (k !== prop && k.indexOf('--tw-') !== 0 && allowed.indexOf(k) < 0) return false;
      }
      return true;
    }

    function normalized(el, prop, value, style) {
      var raw = value.trim();
      if (/^var\(/.test(raw)) return raw;
      raw = raw.replace(/var\((--tw-[\w-]+)\)/g, function(v, k) {
        return style && style.getPropertyValue(k).trim() || v;
      });
      if (/color$|^(fill|stroke)$/.test(prop)) {
        raw = raw.replace(/^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\/\s*([\d.]+)\s*\)$/, 'rgba($1,$2,$3,$4)');
      }
      var v = host.normalize(prop, raw);
      if (/color$|^(fill|stroke)$/.test(prop)) {
        var rgba = host.color(v);
        if (rgba) return JSON.stringify(rgba);
      }
      return v.replace(/(^|[\s(,])(-?[\d.]+)(r?em)\b/g, function(all, before, num, unit) {
        var ref = unit === 'rem' ? document.documentElement : prop === 'font-size' ? el.parentElement : el;
        var size = ref && window.getComputedStyle(ref).fontSize;
        return /px$/.test(size) ? before + (Number(num) * parseFloat(size)) + 'px' : all;
      });
    }

    function batch() {
      // twSheets: the sheets Tailwind generated, known by a --tw-* declaration
      // or a tailwindcss banner comment. Only a rule in one of them is a
      // utility class; a one-declaration component rule (.card:hover) is not.
      var rules = [], byRule = new Map(), texts = new Map(), tw = false, banners, twSheets = [];
      var sheets = host.sheets();
      host.walk(function(ctx) {
        rules.push(ctx);
        byRule.set(ctx.rule, ctx);
        if (sheets.indexOf(ctx.sheet) < 0) sheets.push(ctx.sheet);
        var style = ctx.rule.style;
        for (var i = 0; i < style.length; i++) {
          if (/^--tw-/.test(style[i])) {
            tw = true;
            if (twSheets.indexOf(ctx.sheet) < 0) twSheets.push(ctx.sheet);
            break;
          }
        }
      });

      function sheetText(sheet) {
        if (!texts.has(sheet)) {
          var node = owner(sheet);
          texts.set(sheet, sheet.href ? fetchText(local(sheet.href, document.baseURI), false) : node && node.textContent || '');
        }
        return texts.get(sheet);
      }

      function utility(ch, el, from, pseudo) {
        var prop = ch.property, source = ch.source || {};
        var context = from ? from.conditionText : ch.scope && ch.scope.indexOf('@media ') === 0 ? ch.scope : '';
        var name = from && single(from.writtenSelector, pseudo);
        var reason = 'the value comes from ' + source.selector + ', not a single utility class';
        if (from && twSheets.indexOf(from.sheet) < 0) {
          return miss('the value comes from ' + source.selector + ', a rule in a stylesheet Tailwind did not generate');
        }
        if (!from && !twSheets.length) return miss('no rule sets ' + prop + ' and the page has no Tailwind stylesheet');
        if (from) {
          if (!name || from.parentSelector || !el.classList.contains(name)) return miss(reason);
          if (source.via) return miss(name + (/^(padding|margin)$/.test(source.via) ? ' sets all four sides' :
            ' sets ' + source.via) + '; the edit changed only ' + prop);
          if (!atomic(from.rule.style, prop)) return miss(reason);
        }
        var wanted = normalized(el, prop, ch.current), matches = [], existing = false;
        var candidates = Object.create(null);
        rules.forEach(function(ctx) {
          var style = ctx.rule.style;
          var cls = single(ctx.writtenSelector, pseudo);
          if (!cls || ctx.parentSelector || twSheets.indexOf(ctx.sheet) < 0) return;
          if (!from && el.classList.contains(cls) && (style.getPropertyValue(prop) ||
              host.shorthands(prop).concat(host.longhands[prop] || []).some(function(k) {
                return style.getPropertyValue(k);
              }))) existing = true;
          var media = ctx.sheet.media && ctx.sheet.media.mediaText || '';
          var fromMedia = from && from.sheet.media && from.sheet.media.mediaText || '';
          if (ctx.conditionText !== context || media !== fromMedia) return;
          candidates[cls] = (candidates[cls] || 0) + 1;
          if (cls === name || el.classList.contains(cls) || !atomic(style, prop) ||
              (style.getPropertyPriority(prop) === 'important') !== !!source.important) return;
          var value = style.getPropertyValue(prop).trim();
          if (normalized(el, prop, value, style) === wanted) matches.push({ name: cls, value: value });
        });
        if (existing) return miss('an existing class already sets ' + prop);
        if (name && candidates[name] !== 1) return miss('several rules set styles for ' + name);
        if (!matches.length) return miss('no generated utility sets ' + prop + ': ' + ch.current +
          (tw ? '; Tailwind only ships classes your source uses, so either use an arbitrary value (the AI chooses the class) or a theme step' : ''));
        if (matches.length > 1) return miss(matches.length + ' utilities set that value (' +
          matches.slice(0, 5).map(function(m) { return m.name; }).join(', ') + '); pick one');
        var target = matches[0];
        if (candidates[target.name] !== 1) return miss('several rules set styles for ' + target.name);
        var result = { kind: from ? 'class-swap' : 'class-add', framework: 'tailwind',
          classes: Array.prototype.slice.call(el.classList), value: target.value };
        if (from) { result.from = name; result.to = target.name; }
        else { result.add = target.name; result.reason = 'no class sets ' + prop; }
        return result;
      }

      function classify(fn) {
        if (banners) return banners.then(fn);
        var pending = [];
        sheets.forEach(function(sheet) {
          if (twSheets.indexOf(sheet) >= 0) return;
          function banner(css) {
            mask(css, function(comment) {
              if (/\btailwindcss\b/i.test(comment)) {
                tw = true;
                if (twSheets.indexOf(sheet) < 0) twSheets.push(sheet);
              }
            });
          }
          try {
            var text = sheetText(sheet);
            if (text.then) pending.push(text.then(banner, function() { /* no readable banner */ }));
            else banner(text);
          } catch (e) { /* cross-origin sheets cannot provide a banner */ }
        });
        if (!pending.length) return fn();
        banners = Promise.all(pending);
        return banners.then(fn);
      }

      function mapChange(ch, el) {
        var source = ch.source || {};
        var pseudo = /^:/.test(ch.scope) ? ch.scope : '';
        var rule = ch.rule;
        if (!rule) {
          if (!el || !el.isConnected) return miss('the element is no longer available');
          if (source.unreadable) return miss('the stylesheet is on another origin');
          if (source.base) return miss('there is no rule for the edited scope');
          if (!source.selector && !source.none) return miss('the authored rule is unavailable');
          var live = host.authored(el, ch.property, '', ch.scope === 'inline' ? '' : ch.scope);
          if (source.none && live.none) return classify(function() { return utility(ch, el, null, pseudo); });
          if (!live._rule || live.selector !== source.selector || live.media !== source.media ||
              live.sheet !== source.sheet || live.value !== source.value || live.important !== source.important ||
              live.via !== source.via) return miss('the authored rule changed or is unavailable');
          rule = live._rule;
        }
        var ctx = byRule.get(rule);
        if (!ctx) return miss('the authored rule is unavailable');
        var selector = ctx.writtenSelector;
        // A rule edit on a Tailwind utility; known only once the sheets'
        // banners are read, so it is a function, called inside classify.
        function utilityRule() {
          return !!ch.rule && twSheets.indexOf(ctx.sheet) >= 0 && !ctx.parentSelector &&
            !!single(selector, pseudo) && atomic(rule.style, ch.property);
        }
        function ruleWarning() {
          return miss('editing the utility rule ' + selector + ' changes every element using it; change the class in the markup instead');
        }
        return then(sheetText(ctx.sheet), function(css) {
          var url;
          mask(css, function(t) {
            var match = /^\/\*#\s*sourceMappingURL\s*=\s*(\S+?)\s*\*\/$/.exec(t);
            if (match) url = match[1];
          });
          if (url) {
            var map = parsed(ctx.sheet.href || owner(ctx.sheet), css, url, ctx.sheet.href || document.baseURI);
            return then(map, function(m) {
              var mapped = original(m, css, selector);
              if (mapped.kind === 'module') return mapped;
              if (ch.rule) return classify(function() { return utilityRule() ? ruleWarning() : mapped; });
              if (!ch.rule && mapped.kind === 'sourcemap' && !ctx.parentSelector &&
                  single(selector, pseudo) && atomic(rule.style, ch.property)) {
                return classify(function() {
                  var swap = utility(ch, el, ctx, pseudo);
                  return swap.kind === 'class-swap' ? swap : mapped;
                });
              }
              return mapped;
            });
          }
          if (ctx.parentSelector || !single(selector, pseudo)) return miss(noMap);
          if (ch.rule) return classify(function() { return utilityRule() ? ruleWarning() : miss(noMap); });
          return classify(function() { return utility(ch, el, ctx, pseudo); });
        });
      }
      function failed(err) { return miss(err.message || 'source mapping failed'); }
      return function(ch, el) {
        try {
          var result = mapChange(ch, el);
          return result && result.then ? result.catch(failed) : result;
        } catch (err) { return failed(err); }
      };
    }

    return { batch: batch, decode: decode, lookup: lookup };
  });
})();
