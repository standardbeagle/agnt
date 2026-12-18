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

    // Comments are already blanked. Ignore quoted delimiters and escaped
    // punctuation without shifting the UTF-16 columns used by source maps.
    function blocks(css, visit) {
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
          if (visit) visit(prelude, start, stack);
          stack.push(prelude);
        } else if (c === '}') stack.pop();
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

    function original(map, text, ctx) {
      var selector = ctx.writtenSelector;
      if (!selector) return miss('the rule has no generated selector');
      var wanted = canonical(selector);
      var chain = ctx.conditions.map(function(c) { return condition(c.label); });
      var count = 0, at = -1;
      blocks(mask(text, null, true), function(prelude, start, parents) {
        if (canonical(prelude) !== wanted) return;
        var enclosing = parents.filter(function(p) { return p.charAt(0) === '@'; });
        if (enclosing.length !== chain.length || !enclosing.every(function(p, i) {
          return condition(p) === chain[i];
        })) return;
        count++;
        at = start;
      });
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
        // Mask the entire file first: the mapping may follow a multiline comment.
        var lineComments = /\.(scss|less)$/i.test(path);
        var rows = mask(content, null, true, lineComments).split(/\r\n?|\n/);
        var row = rows[hit.line], unreadable = 'the original selector could not be read';
        if (row === undefined || hit.column > row.length) return miss(unreadable);
        if (/^\s*@(?:tailwind\s+(?:utilities|components)|import\s+(["'])tailwindcss(?:\/utilities)?\1)\s*;?\s*$/.test(row)) {
          return { kind: 'directive' };
        }
        var source = rows.join('\n'), masked = mask(source);
        var start = hit.column;
        for (var line = 0; line < hit.line; line++) start += rows[line].length + 1;
        while (start && !/[;{}]/.test(masked[start - 1])) start--;
        var parents = blocks(source.slice(0, start));
        var match = /^([^;{}]+)\{/.exec(masked.slice(start));
        if (!match || !match[1].trim() || /[&@]/.test(match[1])) return miss(unreadable);
        result.selector = source.slice(start, start + match[1].length).trim().replace(/[\r\n]+/g, ' ');
        if (/^["']/.test(result.selector)) return miss(unreadable);
        for (var i = parents.length - 1; i >= 0; i--) {
          if (parents[i].charAt(0) !== '@') return miss(result.selector + ' is nested inside ' +
            parents[i] + ' in ' + path + '; its full selector cannot be read from the source map');
        }
      }
      if (/\.module\.(css|scss|sass|less)$/.test(path) && result.selector !== selector) {
        result.kind = 'module';
        result.generated = selector;
      }
      return result;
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
      return window.fetch(url, { credentials: 'same-origin', mode: 'same-origin' }).then(function(r) {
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

    function load(url, base) {
      if (!/^data:/i.test(url)) return fetchText(local(url, base), true).then(parse);
      var comma = url.indexOf(',');
      var header = url.slice(5, comma < 0 ? url.length : comma);
      var media = header.split(';')[0].trim() || 'text/plain';
      if (media.toLowerCase() !== 'application/json' || comma < 0) {
        fail('unsupported source map data URL (' + media + ')');
      }
      var raw = decodeURIComponent(url.slice(comma + 1));
      if (!/;\s*base64\s*$/i.test(header)) return parse(raw);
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

    var single = host.singleClass;

    function atomic(style, prop) {
      if (!style.getPropertyValue(prop)) return false;
      var allowed = host.longhands[prop] || [];
      for (var i = 0; i < style.length; i++) {
        var k = style[i];
        if (k !== prop && k.indexOf('--tw-') !== 0 && allowed.indexOf(k) < 0) return false;
      }
      return true;
    }

    function computedValue(prop, value) {
      var root = window.__devtoolGetMountRoot && window.__devtoolGetMountRoot();
      if (!root || !root.host) return value;
      var probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;contain:strict';
      probe.style.setProperty(prop, value);
      root.appendChild(probe);
      try { return window.getComputedStyle(probe).getPropertyValue(prop) || value; }
      finally { probe.remove(); }
    }

    function restore(el, attr, value) {
      if (value === null) el.removeAttribute(attr);
      else el.setAttribute(attr, value);
    }

    // Computed styles are live. Copy every value before touching the class,
    // including custom properties that may disappear or appear in the swap.
    function snapshot(el, pseudo) {
      var style = window.getComputedStyle(el, pseudo), values = Object.create(null);
      for (var i = 0; i < style.length; i++) values[style[i]] = style.getPropertyValue(style[i]);
      return values;
    }

    function checkClass(el, ch, from, to, pseudo) {
      var prop = ch.property, scope = ch.scope, scoped = scope && scope !== 'inline';
      var classes = el.getAttribute('class'), inline = el.getAttribute('style');
      var preview = scoped && host.getScoped(el, scope, prop);
      var nodes = [], count = 0;
      function addTree(root) {
        var children = root.querySelectorAll('*');
        count += 1 + children.length;
        if (count > 200) return;
        nodes.push(root);
        for (var j = 0; j < children.length; j++) nodes.push(children[j]);
      }
      addTree(el);
      if (el.parentElement) {
        nodes.push(el.parentElement);
        count++;
      }
      ['previousElementSibling', 'nextElementSibling'].forEach(function(key) {
        var sibling = el[key];
        for (var j = 0; sibling && j < 50; j++, sibling = sibling[key]) addTree(sibling);
      });
      if (count > 200) return miss('this comparison covers ' + count + ' nodes; Inspect can check at most 200');

      function compareStyles(node, before, after) {
        var diffs = Object.keys(before).concat(Object.keys(after)).filter(function(k) {
          return before[k] !== after[k];
        });
        // Name the difference the user will recognise: the edited property
        // or its physical longhands first (padding-top, not padding-block-end,
        // whose rule a stylesheet search can name), then any other property.
        var mine = [ch.property].concat(host.longhands[ch.property] || []);
        var logical = /-(block|inline)(-|$)/;
        var diff = diffs.filter(function(k) { return mine.indexOf(k) >= 0 && !logical.test(k); })[0] ||
          diffs.filter(function(k) { return !logical.test(k); })[0] || diffs[0];
        if (diff) {
          var where = node === el ? '' : el.contains(node) ? 'on a descendant, ' :
            node === el.parentElement ? 'on the parent, ' : 'in a neighbouring subtree, ';
          var winner = host.authored(node, diff, '', scoped ? scope : '');
          return miss((from ? 'swapping ' + from + ' → ' : 'adding ') + to +
            ' would not reproduce the preview (' + where + diff + ' would be ' + (after[diff] || 'unset') +
            (winner.selector && !winner.base ? '; ' + winner.selector + ' wins' : '') + ')');
        }
      }

      // Both snapshots must see the settled cascade, including on siblings.
      var attr = 'data-devtool-class-probe';
      var saved = nodes.map(function(node) { return node.getAttribute(attr); });
      var pause = document.createElement('style');
      pause.id = '__devtool_class_probe';
      pause.textContent = '[' + attr + '] { transition: none !important; }';
      document.head.appendChild(pause);
      nodes.forEach(function(node) { node.setAttribute(attr, ''); });
      // A generated box is inspected directly. Only states use forced CSS.
      var box = pseudo.indexOf('::') === 0 ? pseudo : '';
      if (box) pseudo = '';
      var forced, previous, force, oid;
      try {
        if (pseudo) {
          force = el.getAttribute(host.forceAttribute);
          oid = el.getAttribute(host.oidAttribute);
          el.setAttribute(host.forceAttribute, pseudo.slice(1));
          forced = document.getElementById('__devtool_forced_state');
          if (forced) previous = forced.textContent;
          else {
            forced = document.createElement('style');
            forced.id = '__devtool_forced_state';
            document.head.insertBefore(forced, document.getElementById('__devtool_scoped_edits'));
          }
          forced.textContent = host.hoverCss(el, pseudo);
        }
        var before = nodes.map(function(node) { return snapshot(node); });
        var boxBefore = box && snapshot(el, box);
        if (preview) host.flushScoped(el.getAttribute(host.oidAttribute), scope, prop);
        if (!scoped) {
          el.style.removeProperty(prop);
          (host.longhands[prop] || []).forEach(function(k) { el.style.removeProperty(k); });
        }
        if (from) {
          if (!el.classList.replace(from, to)) return miss('the authored rule changed or is unavailable');
        } else el.classList.add(to);
        if (pseudo) forced.textContent = host.hoverCss(el, pseudo);
        if (box) {
          var boxMismatch = compareStyles(el, boxBefore, snapshot(el, box), false);
          if (boxMismatch) return boxMismatch;
        }
        for (var i = 0; i < nodes.length; i++) {
          var mismatch = compareStyles(nodes[i], before[i], snapshot(nodes[i]));
          if (mismatch) return mismatch;
        }
      } finally {
        restore(el, 'class', classes);
        if (!scoped) restore(el, 'style', inline);
        if (preview) host.flushScoped();
        if (pseudo) {
          if (forced && previous === undefined) forced.remove();
          else if (forced) forced.textContent = previous;
          restore(el, host.forceAttribute, force);
          restore(el, host.oidAttribute, oid);
        }
        // Flush restored styles before transitions resume in this same task.
        void document.documentElement.offsetWidth;
        pause.remove();
        nodes.forEach(function(node, index) { restore(node, attr, saved[index]); });
      }
    }

    function normalized(el, prop, value, style) {
      var raw = value.trim();
      raw = raw.replace(/var\((--tw-[\w-]+)\)/g, function(v, k) {
        return style && style.getPropertyValue(k).trim() || v;
      });
      if (/color$|^(fill|stroke)$/.test(prop)) {
        raw = raw.replace(/^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\/\s*([\d.]+)\s*\)$/, 'rgba($1,$2,$3,$4)');
      }
      if (/\b(?:calc|var)\(/.test(raw)) raw = computedValue(prop, raw);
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

    function references(selector, name) {
      // Consume escapes as a unit so an escaped dot never starts a class.
      var tokens = mask(selector).match(/\\(?:[\da-f]{1,6}\s?|.)|\.(?:[\w\u0080-\uffff-]|\\(?:[\da-f]{1,6}\s?|.))+/gi) || [];
      return tokens.some(function(token) { return single(token, '') === name; });
    }

    // Let the browser interpret CSS quoting, escapes, operators and case flags.
    // A substring can span multiple tokens, so check the full attribute too.
    function classAttribute(selector, token, before, after) {
      var attrs = selector.match(/\\.|\[(?:\\.|[^\]"'\\]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')*\]/g) || [];
      return attrs.some(function(attr) {
        if (!/^\[\s*class\s*[~|*^$]?=/i.test(attr)) return false;
        return before.matches(attr) || after.matches(attr) || token.matches(attr);
      });
    }

    function otherUse(rules, from, name, el, addingProperty, removed) {
      var token = document.createElement('div'), before = document.createElement('div');
      token.className = name;
      restore(before, 'class', el.getAttribute('class'));
      var after = before.cloneNode(false);
      if (removed) after.classList.replace(removed, name);
      else if (addingProperty) after.classList.add(name);
      var first, byAttribute, count = 0;
      rules.forEach(function(ctx) {
        if (ctx === from) return;
        var selector = ctx.resolvedSelector;
        var attribute = classAttribute(selector, token, before, after);
        if (!attribute && !references(selector, name)) return;
        if (!count++) {
          first = selector;
          byAttribute = attribute;
        }
      });
      if (!count) return;
      return miss(name + (byAttribute ? ' is also matched by ' : ' is also used by ') + first +
        (count > 1 ? ' (and ' + (count - 1) + ' more)' : '') +
        (byAttribute && (removed || !addingProperty) ? '; swapping would change that rule too' :
          addingProperty ? '; adding it could change more than ' + addingProperty : '; swapping it would change that rule too'));
    }

    var unprovenLayer = 'a rule in a utilities layer that Tailwind did not provably generate';

    function batch() {
      var scan = host.scanUtilities();
      var rules = scan.rules, byRule = scan.byRule, sheets = scan.sheets, locations = new Map();

      // Read each sheet once per batch. Only look up mappings for the
      // edited rule and candidates whose declarations actually match.
      function locationFor(ctx) {
        if (locations.has(ctx)) return locations.get(ctx);
        var sheet = ctx.sheet, info = sheets.get(sheet);
        if (!info.loaded) {
          var node = owner(sheet);
          var text = sheet.href ? fetchText(local(sheet.href, document.baseURI), false) : node && node.textContent || '';
          info.loaded = then(text, function(css) {
            var url;
            mask(css, function(t) {
              if (/\btailwindcss\b/i.test(t)) info.marker = true;
              var match = /^\/\*#\s*sourceMappingURL\s*=\s*([\s\S]+?)\s*\*\/$/.exec(t);
              if (match) url = match[1];
            });
            info.css = css;
            if (!url) return true;
            return then(parsed(sheet.href || node, css, url, sheet.href || document.baseURI), function(m) {
              info.map = m;
              return true;
            });
          });
        }
        var result = then(info.loaded, function() {
          if (info.map) return original(info.map, info.css, ctx);
          return null;
        });
        locations.set(ctx, result);
        return result;
      }

      function proven(ctx, mapped) {
        var info = sheets.get(ctx.sheet);
        if (mapped && (mapped.kind === 'module' || mapped.kind === 'unmapped')) return false;
        return (mapped && mapped.kind === 'directive') || (info.marker && (ctx.utilities || (!mapped && info.pure)));
      }

      function contextOf(ctx) {
        return ctx.conditions.filter(function(c) { return c.kind !== 'layer'; })
          .map(function(c) { return c.label; }).join(' ');
      }

      function utility(ch, el, from, pseudo) {
        var prop = ch.property, source = ch.source || {};
        var context = from ? from.conditionText : /^@(media|container) /.test(ch.scope) ? ch.scope : '';
        var name = from && single(from.writtenSelector, pseudo);
        var reason = 'the value comes from ' + source.selector + ', not a single utility class';
        if (from) {
          if (!name || from.parentSelector || !el.classList.contains(name)) return miss(reason);
          if (source.via) return miss(name + (/^(padding|margin)$/.test(source.via) ? ' sets all four sides' :
            ' sets ' + source.via) + '; the edit changed only ' + prop);
          if (!atomic(from.rule.style, prop)) return miss(reason);
        }
        var token = /^var\(/.test(ch.current);
        var wanted = token ? ch.current : normalized(el, prop, ch.current);
        var matches = [], existing = false;
        var candidates = Object.create(null);
        rules.forEach(function(ctx) {
          var style = ctx.rule.style;
          var cls = single(ctx.writtenSelector, pseudo);
          if (!cls || ctx.parentSelector) return;
          if (!from && el.classList.contains(cls) && (style.getPropertyValue(prop) ||
              host.shorthands(prop).concat(host.longhands[prop] || []).some(function(k) {
                return style.getPropertyValue(k);
              }))) existing = true;
          var media = ctx.sheet.media && ctx.sheet.media.mediaText || '';
          var fromMedia = from && from.sheet.media && from.sheet.media.mediaText || '';
          if ((from ? ctx.conditionText : contextOf(ctx)) !== context || media !== fromMedia) return;
          candidates[cls] = (candidates[cls] || 0) + 1;
          if (cls === name || el.classList.contains(cls) || !atomic(style, prop) ||
              (style.getPropertyPriority(prop) === 'important') !== !!source.important) return;
          var value = style.getPropertyValue(prop).trim();
          if ((token ? value : normalized(el, prop, value, style)) === wanted) {
            matches.push({ ctx: ctx, name: cls, value: value });
          }
        });
        if (existing) return miss('an existing class already sets ' + prop);
        if (name && candidates[name] !== 1) return miss('several rules set styles for ' + name);
        var pending = matches.map(function(m) { return locationFor(m.ctx); });
        function choose(mapped) {
          var layered = matches.some(function(m) { return m.ctx.utilities; });
          matches = matches.filter(function(m, i) { return proven(m.ctx, mapped[i]); });
          if (!matches.length && layered) return miss(unprovenLayer);
          if (!matches.length) return miss('no generated utility sets ' + prop + ': ' + ch.current +
            (from ? '; Tailwind only ships classes your source uses, so either use an arbitrary value (the AI chooses the class) or a theme step' : ''));
          if (matches.length > 1) return miss(matches.length + ' utilities set that value (' +
            matches.slice(0, 5).map(function(m) { return m.name; }).join(', ') + '); pick one');
          var target = matches[0];
          var conflict = otherUse(rules, target.ctx, target.name, el, prop, name);
          if (conflict) return conflict;
          // A sheet fetch may have outlived the breakpoint.
          if (/^@media /.test(ch.scope) && !window.matchMedia(ch.scope.slice(7)).matches) {
            return miss('this width is not active here');
          }
          var mismatch = checkClass(el, ch, name, target.name, pseudo);
          if (mismatch) return mismatch;
          var result = { kind: from ? 'class-swap' : 'class-add', framework: 'tailwind',
            classes: Array.prototype.slice.call(el.classList), value: target.value };
          if (from) { result.from = name; result.to = target.name; }
          else { result.add = target.name; result.reason = 'no class sets ' + prop; }
          return result;
        }
        return pending.some(function(m) { return m && m.then; }) ? Promise.all(pending).then(choose) : choose(pending);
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
          if (source.none && live.none) return utility(ch, el, null, pseudo);
          if (!live._rule || live.selector !== source.selector || live.media !== source.media ||
              live.layer !== source.layer || live.supports !== source.supports ||
              live.container !== source.container || live.nestedIn !== source.nestedIn ||
              live.sheet !== source.sheet || live.value !== source.value || live.important !== source.important ||
              live.via !== source.via) return miss('the authored rule changed or is unavailable');
          rule = live._rule;
        }
        var ctx = byRule.get(rule);
        if (!ctx) return miss('the authored rule is unavailable');
        var selector = ctx.writtenSelector;
        return then(locationFor(ctx), function(mapped) {
          if (mapped && (mapped.kind === 'module' || mapped.kind === 'unmapped')) return mapped;
          var fallback = mapped && mapped.kind !== 'directive' ? mapped : miss(noMap);
          var evidence = proven(ctx, mapped);
          if (ctx.utilities && !evidence) return miss(unprovenLayer);
          if (ctx.parentSelector || !single(selector, pseudo)) return fallback;
          if (!ch.rule && (evidence || (!mapped && sheets.get(ctx.sheet).marker)) && atomic(rule.style, ch.property)) {
            var conflict = otherUse(rules, ctx, single(selector, pseudo), el);
            if (conflict) return conflict;
          }
          if (!evidence) {
            if (mapped || ch.rule) return fallback;
            if (!atomic(rule.style, ch.property)) return miss('the value comes from ' + selector + ', not a single utility class');
            return miss('cannot tell whether ' + selector +
              ' is a Tailwind utility (no @layer utilities and no source map to the Tailwind directive)');
          }
          if (!ch.rule) return utility(ch, el, ctx, pseudo);
          if (!atomic(rule.style, ch.property)) return fallback;
          return miss(selector + " looks like a utility; the user still chose to change this rule — change it only if the project's CSS owns it");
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
