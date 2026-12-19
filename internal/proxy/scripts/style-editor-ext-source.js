// Inspect source hints. CSSOM identifies the declaration. Only a source map
// can name an original file, and only an actual generated rule can name a class.
(function() {
  'use strict';
  window.__devtool_style_editor_ext_register('source', function(host) {
    var limit = 5 * 1024 * 1024;
    var tooLarge = 'source map larger than 5 MB';
    var noMap = 'no source map for this stylesheet';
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
      // A keyframes prelude names an at-rule. It has no selector to recover.
      if (ctx.rule && ctx.rule.type === 7) return result;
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
        // Resolve the mapped offset against complete blocks. A nested
        // media query can itself be the start emitted by the preprocessor.
        var candidate, found;
        while (start < masked.length && /\s/.test(masked[start])) start++;
        blocks(source, function(prelude, offset, parents, brace) {
          if (offset > start || !prelude || /^["']/.test(prelude)) return;
          var nested = parents.some(function(p) { return p.charAt(0) !== '@'; });
          if (prelude.charAt(0) === '@' && !(nested && /^@media\b/.test(prelude))) return;
          if (!nested && /&/.test(masked.slice(offset, brace))) return;
          candidate = { parents: parents.slice(), selector: prelude, depth: parents.length + 1, nested: nested, brace: brace, offset: offset };
        }, function(depth, end) {
          if (!candidate || candidate.depth !== depth) return;
          if (start <= candidate.brace || (candidate.nested && start < end)) found = candidate;
          candidate = null;
        });
        if (!found) return miss(unreadable);
        if (host.baseSelector(ctx.resolvedSelector) && found.parents.concat(found.selector).some(function(part) {
          return part.charAt(0) !== '@' && !host.baseSelector(part);
        })) return miss('the original selector has a state absent from the generated rule');
        result.selector = found.selector.replace(/[\r\n]+/g, ' ');
        if (found.nested) {
          var selectorLine = source.slice(0, found.offset).split('\n').length - 1;
          result.nestedLine = content.split(/\r\n?|\n/)[selectorLine];
          return result;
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

    function parsed(key, css, url, base) {
      var table = typeof key === 'string' ? links : cache;
      var old = table.get(key);
      var same = old && old.css === css && old.base === base;
      if (/^data:/i.test(url)) {
        if (same) return old.map;
        var map = inlineMap(url);
        table.set(key, { css: css, base: base, map: map });
        return map;
      }
      // Let the browser revalidate with ETag or Last-Modified. Compare the full response
      // even when HMR leaves the CSS (and sourceMappingURL) unchanged.
      return fetchText(local(url, base), true).then(function(json) {
        if (same && old.json === json) return old.map;
        if (table.get(key) === old) table.delete(key);
        var map = parse(json);
        table.set(key, { css: css, base: base, json: json, map: map });
        return map;
      });
    }

    function mapHint(tool) {
      var setting = 'enable CSS source maps in your build tool';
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
      return 'Turn on CSS source maps to map edits to files: ' + setting;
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

    function computedValue(el, prop, value) {
      var parent = el.parentElement;
      var reason = 'cannot resolve ' + prop + ': ' + value + ' in this element’s context';
      var mount = window.__devtoolGetMountRoot && window.__devtoolGetMountRoot();
      if (!parent || !el.isConnected || !mount || !mount.host) fail(reason);
      var probe = el.ownerDocument.createElement('div');
      probe.style.cssText = 'display:none!important;transition:none!important;animation:none!important';
      var computed = window.getComputedStyle(el);
      // A font-size declaration resolves em and % against the parent.
      // Keep the probe out of the page lists watched by copy previews.
      var metrics = prop === 'font-size' ? window.getComputedStyle(parent) : computed;
      if (prop === 'font-size') {
        var context = el.ownerDocument.createElement('div');
        context.style.setProperty('font-size', metrics.fontSize, 'important');
        context.appendChild(probe);
      } else if (metrics.fontSize) probe.style.setProperty('font-size', metrics.fontSize, 'important');
      if (prop !== 'line-height' && metrics.lineHeight) probe.style.setProperty('line-height', metrics.lineHeight, 'important');
      value.replace(/var\(\s*(--[\w-]+)/g, function(_, name) {
        var local = computed.getPropertyValue(name);
        if (local) probe.style.setProperty(name, local, 'important');
        return _;
      });
      probe.style.setProperty(prop, value, 'important');
      if (!probe.style.getPropertyValue(prop)) fail(reason);
      try {
        mount.appendChild(context || probe);
        var result = window.getComputedStyle(probe).getPropertyValue(prop);
        if (!result || /\b(?:var|calc)\(/.test(result)) fail(reason);
        return result;
      } finally { (context || probe).remove(); }
    }

    function restore(el, attr, value) {
      if (value === null) el.removeAttribute(attr);
      else el.setAttribute(attr, value);
    }

    // Computed styles are live. Copy every value before touching the class,
    // including custom properties that may disappear or appear in the swap.
    function snapshot(el, pseudo) {
      var style = window.getComputedStyle(el, pseudo), values = Object.create(null);
      if (pseudo) {
        values.content = style.getPropertyValue('content');
        values.display = style.getPropertyValue('display');
        if (values.content === 'none') return values;
      }
      for (var i = 0; i < style.length; i++) values[style[i]] = style.getPropertyValue(style[i]);
      return values;
    }

    function snapshotNode(node) {
      return [snapshot(node), snapshot(node, '::before'), snapshot(node, '::after')];
    }

    function checkClass(edits, rules, stopped) {
      var states = [];
      edits.forEach(function(edit) {
        var part = host.scopeState(edit.ch.scope);
        var state = part && part.indexOf('::') !== 0 ? edit.ch.scope : '';
        if (states.indexOf(state) < 0) states.push(state);
      });
      // Distinct forced states cannot be rendered simultaneously. Each sees
      // the same complete set of class changes.
      var index = 0;
      function next(mismatch) {
        if (mismatch || index === states.length) return mismatch;
        return then(compareClasses(edits, rules, states[index++], stopped), next);
      }
      return next();
    }

    function withPausedAnimations(compareAll) {
      if (!document.getAnimations) return compareAll();

      var saved = [], result, failed = false;
      try {
        try {
          document.getAnimations().forEach(function(animation) {
            if (animation.playState !== 'running' && !animation.pending) return;
            var item = { animation: animation, time: animation.currentTime, state: animation.playState };
            if (item.time == null || item.state !== 'running' || !animation.play || !animation.pause) {
              throw new Error('Cannot pause this animation');
            }
            saved.push(item);
            animation.pause();
            // Resolve a pending pause now, before the next animation frame.
            animation.currentTime = item.time;
          });
        } catch (e) {
          failed = true;
        }
        if (!failed) result = compareAll();
      } finally {
        // One detached timeline must not leave the other animations paused.
        saved.forEach(function(item) {
          try { item.animation.currentTime = item.time; } catch (e) { failed = true; }
          try { if (item.state === 'running') item.animation.play(); } catch (e) { failed = true; }
        });
      }
      return failed ? miss('the page is animating here; edit again when it settles') : result;
    }

    function compareClasses(edits, rules, pseudo, stopped) {
      var firstEdit = edits[0], ch = firstEdit.ch, from = firstEdit.from, to = firstEdit.to;
      var prop = ch.property, scope = ch.scope, combined = edits.length > 1;
      var el = firstEdit.el, targets = new Map(), omissions = new Map(), touched = new Set(['all']);
      edits.forEach(function(edit) {
        var node = edit.el, change = edit.ch, key = change.property;
        if (!targets.has(node)) targets.set(node, {
          classes: node.getAttribute('class'), style: node.getAttribute('style'), edits: [], props: [],
          force: node.getAttribute(host.forceAttribute), oid: node.getAttribute(host.oidAttribute)
        });
        var target = targets.get(node);
        target.edits.push(edit);
        if (!change.scope || change.scope === 'inline') target.props.push(key);
        else if (host.getScoped(node, change.scope, key)) {
          if (!omissions.has(target.oid)) omissions.set(target.oid, []);
          omissions.get(target.oid).push(change);
        }
        function include(k) {
          touched.add(k);
          (host.longhands[k] || []).forEach(function(longhand) { touched.add(longhand); });
          host.shorthands(k).forEach(function(short) { touched.add(short); });
        }
        include(key);
        edit.styles.forEach(function(style) {
          for (var j = 0; j < style.length; j++) include(style[j]);
        });
      });
      var union = new Set(), roots = new Set(), truncated = [];
      function addTree(root) {
        if (roots.has(root)) return;
        roots.add(root);
        union.add(root);
        var children = root.querySelectorAll('*');
        for (var j = 0; j < children.length; j++) union.add(children[j]);
      }
      targets.forEach(function(target, node) {
        addTree(node);
        if (node.parentElement) union.add(node.parentElement);
        ['previousElementSibling', 'nextElementSibling'].forEach(function(key) {
          var sibling = node[key];
          for (var j = 0; sibling && j < 50; j++, sibling = sibling[key]) addTree(sibling);
          if (sibling) truncated.push(node);
        });
      });
      if (union.size > 1000) return miss('this comparison covers ' + union.size + ' nodes; Inspect can check at most 1000');
      var nodes = Array.from(union);
      var actionTogether = targets.size > 1 ? 'the combined class changes' : 'the class changes for this element together';

      function compareStyles(node, before, after, box) {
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
          if (combined) where = 'on ' + (node.id ? '#' + node.id : host.safeGenerateSelector(node)) + ', ';
          if (box) where += box + ' ';
          // Name the winner in the scope of the edit that owns this property.
          var owner = edits.filter(function(edit) {
            return [edit.ch.property].concat(host.longhands[edit.ch.property] || []).indexOf(diff) >= 0;
          })[0];
          var ownScope = owner ? owner.ch.scope : (pseudo || scope);
          var winner = host.authored(node, diff, '', box || (!ownScope || ownScope === 'inline' ? '' : ownScope));
          var action = combined ? actionTogether :
            (from ? 'swapping ' + from + ' → ' : 'adding ') + to;
          return miss(action +
            ' would not reproduce the preview (' + where + diff + ' would be ' + (after[diff] || 'unset') +
            (winner.selector && !winner.base ? '; ' + winner.selector + ' wins' : '') + ')');
        }
      }

      function beyondLimit(el) {
        var classes = targets.get(el).classes, edits = targets.get(el).edits;
        var candidate = document.createElement('span');
        if (classes !== null) candidate.className = classes;
        edits.forEach(function(edit) {
          if (edit.from) candidate.classList.replace(edit.from, edit.to);
          else candidate.classList.add(edit.to);
        });
        for (var r = 0; r < rules.length; r++) {
          var selector = rules[r].resolvedSelector;
          var structure = mask(selector).replace(/\[[^\]]*\]/g, '');
          if (!/[+~]|:has\(/i.test(structure)) continue;
          var attributes = selector.match(/\[\s*class\s*[~|*^$]?=[^\]]*\]/gi) || [];
          if (attributes.some(function(attr) {
            return matchesClassSelector(el, attr) !== matchesClassSelector(candidate, attr);
          }) || edits.some(function(edit) {
            return references(selector, edit.to) || (edit.from && references(selector, edit.from));
          })) return miss(selector + ' can reach beyond the 50 siblings checked on each side');
        }
      }
      for (var t = 0; t < truncated.length; t++) {
        var risk = beyondLimit(truncated[t]);
        if (risk) return risk;
      }
      // No temporary classes, overrides or paused animations cross a paint.
      var offset = 0;
      function step() {
        if (stopped && stopped()) return miss('mapping stopped');
        var changed = false;
        targets.forEach(function(target, node) {
          if (!node.isConnected || node.getAttribute('class') !== target.classes || node.getAttribute('style') !== target.style ||
              node.getAttribute(host.forceAttribute) !== target.force) changed = true;
        });
        if (changed) return miss('the element changed during class comparison');
        var slice = nodes.slice(offset, offset + 16);
        var result = withPausedAnimations(function() { return compareBatch(slice); });
        offset += slice.length;
        if (result || offset >= nodes.length) return result;
        return new Promise(function(resolve) { window.requestAnimationFrame(resolve); }).then(step);
      }
      return step();

      function compareBatch(nodes) {
        if (!document.getAnimations && nodes.some(function(node) {
          return node.getAnimations && node.getAnimations().some(function(anim) {
            return anim.playState === 'running' || anim.pending;
          });
        })) return miss('the page is animating here; edit again when it settles');

        // Preserve the exact inline declaration, including shorthand order and priority.
        // The class targets change on every pass, even while checking a
        // later slice of descendants. Keep their transitions off too.
        var affected = new Set(nodes);
        targets.forEach(function(target, node) { affected.add(node); });
        var paused = Array.from(affected).filter(function(node) {
          return window.getComputedStyle(node).getPropertyValue('transition-property').split(',').some(function(k) {
            return touched.has(k.trim());
          });
        }).map(function(node) { return { node: node, style: node.getAttribute('style') }; });
        var forced, previous;
        function forcedCSS() {
          var css = '';
          targets.forEach(function(target, node) {
            if (target.edits.some(function(edit) { return edit.ch.scope === pseudo; })) css += host.hoverCss(node, pseudo);
          });
          return css;
        }
        try {
          paused.forEach(function(saved) {
            saved.node.style.setProperty('transition-property', 'none', 'important');
          });
          targets.forEach(function(target, node) { target.inline = node.getAttribute('style'); });
          if (pseudo) {
            targets.forEach(function(target, node) {
              if (target.edits.some(function(edit) { return edit.ch.scope === pseudo; })) {
                node.setAttribute(host.forceAttribute, host.forceToken(pseudo));
              }
            });
            forced = document.getElementById('__devtool_forced_state');
            if (forced) previous = forced.textContent;
            else {
              forced = document.createElement('style');
              forced.id = '__devtool_forced_state';
              document.head.insertBefore(forced, document.getElementById('__devtool_scoped_edits'));
            }
            forced.textContent = forcedCSS();
          }
          var checks = classAttributeChecks(rules, nodes);
          var before = nodes.map(snapshotNode);
          if (omissions.size) host.flushScoped(omissions);
          targets.forEach(function(target, node) {
            target.props.forEach(function(key) {
              node.style.removeProperty(key);
              (host.longhands[key] || []).forEach(function(k) { node.style.removeProperty(k); });
            });
          });
          for (var n = 0; n < edits.length; n++) {
            var edit = edits[n];
            if (!edit.from) edit.el.classList.add(edit.to);
            else if (!edit.el.classList.replace(edit.from, edit.to)) return miss('the authored rule changed or is unavailable');
          }
          if (pseudo) forced.textContent = forcedCSS();
          var conflicts = checks.filter(function(check) {
            return nodes.some(function(node, i) {
              return check.before[i] !== matchesClassSelector(node, check.hostSelector);
            });
          });
          // Prefer the actual computed difference for a joint failure.
          if (combined || !conflicts.length) {
            for (var i = 0; i < nodes.length; i++) {
              var after = snapshotNode(nodes[i]);
              for (var j = 0; j < after.length; j++) {
                var mismatch = compareStyles(nodes[i], before[i][j], after[j], ['', '::before', '::after'][j]);
                if (mismatch) return mismatch;
              }
            }
          }
          if (conflicts.length) {
            var first = conflicts[0];
            if (combined) return miss(actionTogether + ' would change which nodes match ' + first.selector);
            return miss((from && first.before.some(Boolean) ? from : to) + ' is also matched by ' + first.selector +
              (conflicts.length > 1 ? ' (and ' + (conflicts.length - 1) + ' more)' : '') +
              (from ? '; swapping would change that rule too' : '; adding it could change more than ' + prop));
          }
        } finally {
          targets.forEach(function(target, node) {
            restore(node, 'class', target.classes);
            if (target.props.length && target.inline !== undefined) restore(node, 'style', target.inline);
            if (pseudo) {
              restore(node, host.forceAttribute, target.force);
              restore(node, host.oidAttribute, target.oid);
            }
          });
          if (omissions.size) host.flushScoped();
          if (pseudo) {
            if (forced && previous === undefined) forced.remove();
            else if (forced) forced.textContent = previous;
          }
          // Flush restored styles before transitions resume in this same task.
          void document.documentElement.offsetWidth;
          paused.forEach(function(saved) { restore(saved.node, 'style', saved.style); });
        }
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
      if (/\b(?:calc|var)\(|[\d.]%/.test(raw)) raw = computedValue(el, prop, raw);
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

    function matchesClassSelector(node, selector) {
      try { return node.matches(selector); }
      catch (e) { throw new Error('cannot check class selector ' + selector + ' in this browser'); }
    }

    // Compare complete selectors on the same nodes as the computed-style
    // proof. A changed attribute test alone need not change a rule's matches.
    function classAttributeChecks(rules, nodes) {
      var checks = [];
      rules.forEach(function(ctx) {
        var selector = ctx.resolvedSelector;
        if (!/\[\s*class\s*[~|*^$]?=/i.test(selector)) return;
        var hostSelector = host.splitSelectors(selector).map(function(part) {
          return part.trim().replace(/(\s?)(?::(?:before|after)|::[\w-]+(?:\([^)]*\))?)$/i,
            function(_, space) { return space ? ' *' : ''; }) || '*';
        }).join(',');
        checks.push({ selector: selector, hostSelector: hostSelector, before: nodes.map(function(node) {
          return matchesClassSelector(node, hostSelector);
        }) });
      });
      return checks;
    }

    function otherUse(rules, from, name, addingProperty) {
      var first, count = 0;
      rules.forEach(function(ctx) {
        if (ctx === from || !references(ctx.resolvedSelector, name)) return;
        if (!count++) first = ctx.resolvedSelector;
      });
      if (!count) return;
      return miss(name + ' is also used by ' + first +
        (count > 1 ? ' (and ' + (count - 1) + ' more)' : '') +
        (addingProperty ? '; adding it could change more than ' + addingProperty : '; swapping it would change that rule too'));
    }

    var unprovenLayer = 'the utilities layer alone does not identify the generator';

    function batch(attaching, stopped, progress, snapshotScan) {
      var groups = new Map();
      var scan = snapshotScan || host.scanUtilities();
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
              if (/^\/\*!?\s*tailwindcss\b/i.test(t)) info.marker = true;
              if (/^\/\*!\s*tailwindcss\s+v\d/i.test(t)) info.tool = 'tailwind';
              if (/^\/\*!?\s*(?:generated|compiled) (?:by|with) (?:dart )?sass\b/i.test(t)) info.tool = 'sass';
              if (/^\/\*!?\s*(?:generated|processed) (?:by|with) postcss\b/i.test(t)) info.tool = 'postcss';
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
        if (mapped && (mapped.nestedLine !== undefined || mapped.kind === 'module' || mapped.kind === 'unmapped')) return false;
        return (mapped && mapped.kind === 'directive') || (info.marker && (ctx.utilities || (!mapped && info.pure)));
      }

      function contextOf(ctx) {
        return ctx.conditions.filter(function(c) { return c.kind !== 'layer'; })
          .map(function(c) { return c.label; }).join(' ');
      }

      function activeContainer(el, label) {
        var oid = el.getAttribute(host.oidAttribute);
        try { return host.containerMatches(el, label); }
        finally {
          if (!oid) restore(el, host.oidAttribute, oid);
        }
      }

      function utility(ch, el, from, pseudo, slot) {
        var prop = ch.property, source = ch.source || {};
        var context = from ? from.conditionText : /^@(media|container) /.test(ch.scope) ? host.scopeCondition(ch.scope) : '';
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
          if (!from && (!source.base || contextOf(ctx) === context) && el.classList.contains(cls) && (style.getPropertyValue(prop) ||
              host.shorthands(prop).concat(host.longhands[prop] || []).some(function(k) {
                return style.getPropertyValue(k);
              }))) existing = true;
          var media = ctx.sheet.media && ctx.sheet.media.mediaText || '';
          var fromMedia = from && from.sheet.media && from.sheet.media.mediaText || '';
          if ((from ? ctx.conditionText : contextOf(ctx)) !== context || media !== fromMedia) return;
          candidates[cls] = (candidates[cls] || 0) + 1;
          if (cls === name || (!from && el.classList.contains(cls)) || !atomic(style, prop) ||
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
          if (matches.length > 1) {
            var siblings = el.parentElement ? el.parentElement.children : [];
            var present = [], local = [], sameSheet = [];
            var evidence = matches.map(function(m) {
              var uses = 0, ancestor = false, facts = [];
              for (var j = 0; j < siblings.length; j++) {
                if (siblings[j] !== el && siblings[j].classList.contains(m.name)) uses++;
              }
              for (var parent = el.parentElement; parent; parent = parent.parentElement) {
                if (parent.classList.contains(m.name)) ancestor = true;
              }
              if (el.classList.contains(m.name)) {
                present.push(m);
                facts.push('already on this element');
              }
              if (uses || ancestor) local.push(m);
              if (from && m.ctx.sheet === from.sheet) {
                sameSheet.push(m);
                facts.push('same stylesheet');
              }
              if (from && from.conditions.some(function(c) { return c.kind === 'layer'; })) facts.push('same layer');
              if (uses) facts.push('used by ' + uses + (uses === 1 ? ' sibling' : ' siblings'));
              if (ancestor) facts.push('used by an ancestor');
              if (!uses && !ancestor) facts.push('unused on siblings and ancestors');
              return m.name + ' — ' + facts.join(', ');
            });
            var supported = present.length ? present : local.length ? local : sameSheet;
            if (supported.length !== 1) return miss(matches.length +
              ' utilities set that value. No unique class swap: ' + evidence.join('; '));
            matches = supported;
          }
          var target = matches[0];
          var conflict = otherUse(rules, target.ctx, target.name, prop);
          if (conflict) return conflict;
          // A sheet fetch may have outlived any of the enclosing queries.
          for (var i = 0; i < target.ctx.conditions.length; i++) {
            var condition = target.ctx.conditions[i];
            if (condition.kind === 'media' && !window.matchMedia(condition.label.slice(7)).matches) {
              return miss('this width is not active here');
            }
            if (condition.kind === 'container' && !activeContainer(el, condition.label)) {
              return miss('this container condition is not active here; the swap cannot be checked on the page');
            }
          }
          var edit = { el: el, ch: ch, from: name, to: target.name, slot: slot,
            styles: from ? [from.rule.style, target.ctx.rule.style] : [target.ctx.rule.style] };

          var result = { kind: from ? 'class-swap' : 'class-add', framework: 'tailwind',
            classes: Array.prototype.slice.call(el.classList), value: target.value };
          if (from) { result.from = name; result.to = target.name; }
          else { result.add = target.name; result.reason = 'no class sets ' + prop + (source.base ? ' in ' + ch.scope : ''); }
          // Each mapping pass owns its slots. Keep Attach pending until
          // every candidate for this element can be tried together.
          if (!slot) return then(checkClass([edit], rules, stopped), function(error) { return error || result; });
          edit.result = result;
          if (!groups.has(el)) groups.set(el, []);
          groups.get(el).push(edit);
          return miss(slot.reason);
        }
        return pending.some(function(m) { return m && m.then; }) ? Promise.all(pending).then(choose) : choose(pending);
      }

      function mapChange(ch, el, slot) {
        if (ch.keyframeContext) {
          var context = ch.keyframeContext;
          if (!sheets.has(context.sheet)) sheets.set(context.sheet, {});
          return then(locationFor(context), function(m) {
            if (m) return m;
            var result = miss(noMap);
            var tool = sheets.get(context.sheet).tool;
            if (tool) result.tool = tool;
            return result;
          });
        }
        var source = ch.source || {};
        var pseudo = host.scopeState(ch.scope);
        var rule = ch.kind === 'new-rule' ? ch.evidence && ch.evidence.rule : ch.rule;
        if (!rule) {
          if (!el || !el.isConnected) return miss('the element is no longer available');
          if (source.unreadable) return miss('the browser cannot read all stylesheets to verify the winning rule');
          if (!source.selector && !source.none) return miss('the authored rule is unavailable');
          // The page's own style attribute has no stylesheet location: the
          // value comes from whatever renders the element's markup.
          if (!source.sheet && source.selector === 'the element\'s style attribute') {
            return miss('the value is in the element\'s style attribute; change it where the markup is rendered');
          }
          var live = host.authored(el, ch.property, '', ch.scope === 'inline' ? '' : ch.scope);
          if (source.none && live.none) return utility(ch, el, null, pseudo, slot);
          if (!live._rule || !!live.base !== !!source.base || live.selector !== source.selector || live.media !== source.media ||
              live.layer !== source.layer || live.supports !== source.supports ||
              live.container !== source.container || live.nestedIn !== source.nestedIn ||
              live.sheet !== source.sheet || live.value !== source.value || live.important !== source.important ||
              live.via !== source.via) return miss('the authored rule changed or is unavailable');
          if (source.base) return utility(ch, el, null, pseudo, slot);
          rule = live._rule;
        }
        var ctx = byRule.get(rule);
        if (!ctx) return miss('the authored rule is unavailable');
        if (!pseudo && !host.baseSelector(ctx.resolvedSelector)) return miss('the rule includes a state outside the edited scope');
        var selector = ctx.writtenSelector;
        return then(locationFor(ctx), function(mapped) {
          if (ch.kind === 'new-rule' && (ctx.utilities || sheets.get(ctx.sheet).marker || (mapped && mapped.kind === 'directive'))) {
            ch.evidence.generated = true;
          }
          if (mapped && (mapped.nestedLine !== undefined || mapped.kind === 'module' || mapped.kind === 'unmapped')) return mapped;
          var fallback = mapped && mapped.kind !== 'directive' ? mapped : miss(noMap);
          var evidence = proven(ctx, mapped);
          var info = sheets.get(ctx.sheet);
          if (!mapped && info.tool) fallback.tool = info.tool;
          if (!mapped && !info.marker) return fallback;
          if (ctx.utilities && !evidence) return fallback;
          if (ctx.parentSelector || !single(selector, pseudo)) return fallback;
          if (!ch.rule && (evidence || (!mapped && sheets.get(ctx.sheet).marker)) && atomic(rule.style, ch.property)) {
            var conflict = otherUse(rules, ctx, single(selector, pseudo));
            if (conflict) return conflict;
          }
          if (!evidence) {
            if (mapped || ch.rule || info.tool) return fallback;
            if (!atomic(rule.style, ch.property)) return miss('the value comes from ' + selector + ', not a single utility class');
            return miss('cannot tell whether ' + selector +
              ' is a Tailwind utility (no @layer utilities and no source map to the Tailwind directive)');
          }
          if (!ch.rule) return utility(ch, el, ctx, pseudo, slot);
          if (!atomic(rule.style, ch.property)) return fallback;
          return miss(selector + " looks like a utility; the user still chose to change this rule — change it only if the project's CSS owns it");
        });
      }
      function failed(err) { return miss(err.message || 'source mapping failed'); }
      function mapper(ch, el, slot) {
        try {
          var result = mapChange(ch, el, slot);
          return result && result.then ? result.catch(failed) : result;
        } catch (err) { return failed(err); }
      }
      // Snapshot provenance uses the same rule objects and sheet cache.
      if (snapshotScan) mapper.locationFor = locationFor;
      mapper.prove = function() {
        function prove(edits) {
          try {
            var result = checkClass(edits, rules, stopped);
            return result && result.then ? result.catch(failed) : result;
          } catch (err) { return failed(err); }
        }
        var joint, names = [], queue = Array.from(groups.values());
        if (attaching && groups.size > 1) {
          var all = [];
          groups.forEach(function(edits, el) {
            names.push(el.id ? '#' + el.id : host.safeGenerateSelector(el));
            all = all.concat(edits);
          });
          joint = prove(all);
        }
        return then(joint, function(error) {
          if (error) error = miss('Checking class changes together on ' + names.join(', ') + ': ' + error.reason);
          function next() {
            if (!queue.length || (stopped && stopped())) return;
            var edits = queue.shift();
            return then(error || prove(edits), function(mismatch) {
              if (stopped && stopped()) return;
              edits.forEach(function(edit) {
                var slot = edit.slot;
                Object.keys(slot).forEach(function(key) { delete slot[key]; });
                Object.assign(slot, mismatch || edit.result);
              });
              if (progress) progress();
              return next();
            });
          }
          return next();
        });
      };
      return mapper;
    }

    return { mapHint: mapHint, noMap: noMap, batch: batch, decode: decode, lookup: lookup };
  });
})();
