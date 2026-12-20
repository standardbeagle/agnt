// A placement is authored CSS. Resolved pixels are only the snapping surface.
window.__devtool_style_editor_ext_register('grid-place', function(host) {
  'use strict';
  var grid = host.grid, ui = host.ui, colors = host.TOKENS.colors;
  var axes = ['grid-column', 'grid-row'], area = 'grid-area';

  function ident(s) {
    return /^(?:--|-?[_a-zA-Z\u0080-\uffff])[-_a-zA-Z0-9\u0080-\uffff]*$/.test(s) &&
      !/^(auto|span|default|initial|inherit|unset|revert|revert-layer)$/i.test(s);
  }

  function lineSpec(s) {
    var words = s.split(/\s+/), span = /^span$/i.test(words[0]);
    if (span) words.shift();
    if (!words.length || words.length > 2) return null;
    var name = '', n;
    for (var i = 0; i < words.length; i++) {
      var word = words[i];
      if (!name && ident(word)) name = word;
      else if (n === undefined && /^[+-]?\d+$/.test(word)) n = Number(word);
      else return null;
    }
    if (n === 0 || (span && n < 0) || Math.abs(n) > 9007199254740991) return null;
    return { span: span, name: name, count: n === undefined ? 1 : n, explicit: n !== undefined };
  }

  function parse(css, property) {
    var parts = (String(css || '').trim() || 'auto').split(/\s*\/\s*/);
    if (parts.length > (property === area ? 4 : 2)) return null;
    var named = false, span = false;
    for (var i = 0; i < parts.length; i++) {
      var s = parts[i];
      if (/^auto$/i.test(s)) parts[i] = 'auto';
      else {
        var spec = lineSpec(s);
        if (!spec) return null;
        if (spec.span) {
          parts[i] = s.replace(/^span\s+/i, 'span ');
          span = true;
        } else if (spec.name) named = true;
      }
    }
    if (parts.length === 2 && parts.every(isSpan)) return null;
    var mode = parts.every(function(p) { return p === 'auto'; }) ? 'Auto' :
      property === area && ident(parts[0]) && parts.length === 1 ? 'Named area' :
      span ? 'Span' : named ? 'Named lines' : 'Lines';
    return { mode: mode, parts: parts };
  }

  function serialise(m) { return m.parts.join(' / '); }
  function isSpan(s) { return /^span /.test(s); }
  function implied(s) { return ident(s) ? s : 'auto'; }
  function expand(m, property) {
    var p = m.parts;
    return property === area ? [p[0], p[1] || implied(p[0]), p[2] || implied(p[0]), p[3] || implied(p[1] || implied(p[0]))] :
      [p[0], p[1] || implied(p[0])];
  }

  function guard(prop) {
    function equal(a, b) {
      return a && b && expand(a, prop).join('/') === expand(b, prop).join('/');
    }
    return {
      initial: 'auto',
      parse: function(s) { return parse(s, prop); },
      serialise: serialise, equals: equal,
      pickSentinel: function(c) { return c === '2 / 3' ? '1 / 2' : '2 / 3'; },
      acceptComputed: function(cs, model) { return equal(model, parse(cs.getPropertyValue(prop), prop)); },
      rejectNotice: 'This placement cannot be previewed. Check for overriding grid rules.'
    };
  }

  // A shorthand probe can erase a lone inline longhand even when the
  // original shorthand was empty. Restore the exact declaration block.
  function probe(el, prop, model) {
    var target = el, saved = target.getAttribute('style');
    var affected = prop === area ? axes : [prop];
    var running = target.getAnimations && target.getAnimations().some(function(animation) {
      if (animation.playState && animation.playState !== 'running') return false;
      var frames = animation.effect && animation.effect.getKeyframes ? animation.effect.getKeyframes() : [];
      return affected.some(function(axis) {
        return ['-start', '-end'].some(function(suffix) {
          var name = axis + suffix;
          var camel = name.replace(/-([a-z])/g, function(_, letter) { return letter.toUpperCase(); });
          return animation.transitionProperty === name || frames.some(function(frame) { return camel in frame || name in frame; });
        });
      });
    });
    if (running) return { ok: false, notice: 'animating; edit when it settles' };
    try {
      return model ? grid.emitGuard(el, prop, model, serialise(model), guard(prop)) :
        grid.openGuard(el, prop, guard(prop));
    } finally {
      if (target.getAttribute('style') !== saved) {
        if (saved === null) target.removeAttribute('style');
        else target.setAttribute('style', saved);
      }
    }
  }

  function areaMap(css) {
    var boxes = Object.create(null), rows = css.match(/"[^"]*"|'[^']*'/g) || [], width = 0;
    rows.forEach(function(row, y) {
      var cells = row.slice(1, -1).match(/\.+|[^.\s]+/g) || [];
      width = cells.length;
      cells.forEach(function(name, x) {
        if (!ident(name)) return;
        var b = boxes[name] || (boxes[name] = [[x + 1, 0], [y + 1, 0]]);
        b[0][1] = x + 2;
        b[1][1] = y + 2;
      });
    });
    return { boxes: boxes, counts: [width, rows.length] };
  }

  function tracks(css, count) {
    var model = host.css.parseTrackList(css), names = Object.create(null), n = 0;
    if (!model || model.kind === 'subgrid') return null;
    function add(list) {
      list.forEach(function(name) {
        var lines = names[name] || (names[name] = []);
        if (lines.indexOf(n + 1) < 0) lines.push(n + 1);
      });
    }
    for (var i = 0; i < model.items.length; i++) {
      var item = model.items[i];
      add(item.names);
      if (item.kind === 'track') n++;
      else {
        if (typeof item.count !== 'number') return null;
        if (n + item.count * item.tracks.length > grid.limit) n += item.count * item.tracks.length;
        else for (var k = 0; k < item.count; k++) {
          item.tracks.forEach(function(t) { add(t.names); n++; });
          add(item.trailingNames);
        }
      }
    }
    add(model.trailingNames);
    return { css: css, names: names, count: Math.max(n, count) };
  }

  function context(parent) {
    var cs = getComputedStyle(parent);
    var areas = cs.gridTemplateAreas || 'none', map = areaMap(areas);
    var ctx = { boxes: map.boxes, axes: [] };
    ['columns', 'rows'].forEach(function(name, i) {
      var prop = 'grid-template-' + name;
      var src = host.authored(parent, prop, parent.style.getPropertyValue(prop));
      var resolved = cs.getPropertyValue(prop);
      var authored = src.via && src._rule ? src._rule.style.getPropertyValue(prop) : src.value;
      var axis = tracks(authored || 'none', map.counts[i]);
      if (!axis || src.unreadable || (src.via && !authored)) {
        if (/repeat\(\s*auto-(fill|fit)/i.test(authored)) {
          ctx.error = 'Auto repeat makes line numbers width-dependent. Cannot verify explicit ' + name + ' for placement.';
          return;
        }
        ctx.error = 'Cannot verify the explicit ' + name + '. Edit the placement as text.';
        return;
      }
      axis.sizes = grid.sizes(resolved);
      axis.index = i;
      axis.boxes = ctx.boxes;
      var n = Math.max(axis.count, axis.sizes ? axis.sizes.length : 0);
      if (n > grid.limit) ctx.error = n + ' ' + name + ' exceed the overlay limit of ' + grid.limit + '.';
      ctx.axes.push(axis);
    });
    if (!ctx.error) ctx.summary = 'columns ' + ctx.axes[0].css + ', rows ' + ctx.axes[1].css +
      (areas === 'none' ? '' : ', areas ' + areas);
    return ctx;
  }

  function range(model, a) {
    if (!model) return null;
    var p = expand(model), span;
    function nth(lines, n) {
      var value = lines && lines[n > 0 ? n - 1 : lines.length + n];
      return value === undefined ? NaN : value;
    }
    function line(s, end) {
      if (s === 'auto') return null;
      var spec = lineSpec(s), name = spec.name, n = spec.count;
      if (spec.span) { span = spec; return null; }
      if (!name) return n < 0 ? a.count + 2 + n : n;
      if (!spec.explicit) {
        var side = a.names[name + (end ? '-end' : '-start')];
        if (side) return side[0];
        if (a.boxes && a.boxes[name]) return a.boxes[name][a.index][end ? 1 : 0];
      }
      return nth(a.names[name], n);
    }
    function offset(anchor, direction) {
      if (!span || !span.name) return anchor + direction * (span ? span.count : 1);
      var lines = (a.names[span.name] || []).filter(function(n) { return (n - anchor) * direction > 0; });
      return nth(lines, direction * span.count);
    }
    var start = line(p[0], false), end = line(p[1], true);
    if (start === null && end === null) return span && span.name ? [NaN, NaN] : null;
    if (start === null) start = offset(end, -1);
    if (end === null || start === end) end = offset(start, 1);
    return [Math.min(start, end), Math.max(start, end)];
  }

  function implicit(r, a) {
    if (!r) return [];
    var list = [], name = a.index ? 'row ' : 'column ';
    if (r[0] < 1) list.push(name + r[0] + ' before line 1');
    if (r[1] > a.count + 1) list.push(name + (r[1] - 1));
    return list;
  }

  function overlap(a, b) {
    return a.every(function(r, i) { return r && b[i] && r[0] < b[i][1] && b[i][0] < r[1]; });
  }

  function models(el, ctx, authored, computed) {
    var cs = computed || getComputedStyle(el);
    function read(prop) { return authored ? grid.source(el, prop) : cs.getPropertyValue(prop); }
    var name = read(area);
    return axes.map(function(prop) {
      var raw = read(prop);
      if (ctx.boxes[name] && (!raw || (authored && host.change(area)))) raw = name;
      if (!raw && (cs.getPropertyValue(prop + '-start') || cs.getPropertyValue(prop + '-end'))) {
        raw = (cs.getPropertyValue(prop + '-start') || 'auto') + ' / ' + (cs.getPropertyValue(prop + '-end') || 'auto');
      }
      return parse(raw);
    });
  }

  function ranges(ms, ctx) {
    return ms.map(function(m, i) { return range(m, ctx.axes[i]); });
  }

  function siblings(parent, target, ctx) {
    var others = [];
    Array.prototype.forEach.call(parent.children, function(el) {
      if (el === target) return;
      var cs = getComputedStyle(el);
      if (/^(absolute|fixed)$/.test(cs.position) || cs.display === 'none') return;
      others.push({ el: el, box: ranges(models(el, ctx, false, cs), ctx) });
    });
    return others;
  }

  function placementNote(ctx, tracksAdded, collisions) {
    var note = ctx.summary;
    if (tracksAdded.length) note += '; allowed implicit ' + tracksAdded.join(', ');
    if (collisions.length) note += '; overlaps ' + collisions.map(function(s) { return host.safeGenerateSelector(s.el); }).join(', ');
    return note;
  }

  // A subsequent edit on the other axis can remove or create an overlap.
  // Recheck the actual item at Attach, retaining the recorded implicit choice.
  function updateNote(el, change) {
    if (!el || !el.isConnected || !el.parentElement || change.scope !== 'inline') return;
    var ctx = context(el.parentElement);
    if (ctx.error) return;
    var result = change.property === area && ctx.boxes[change.current] ||
      ranges(models(el, ctx), ctx);
    var hits = siblings(el.parentElement, el, ctx).filter(function(s) { return overlap(result, s.box); });
    var i = axes.indexOf(change.property), added = [];
    if (i >= 0) {
      var a = ctx.axes[i], m = parse(change.current);
      if (!m) return;
      var r = range(m, a);
      if (!r && m.mode === 'Span') r = [1, 1 + lineSpec(m.parts.filter(isSpan)[0]).count];
      added = implicit(r, a);
      // A layout change after the edit is not permission to add a track.
      if (added.length && change.tracksNote.indexOf('; allowed implicit ' + added.join(', ')) < 0) return;
    }
    change.tracksNote = placementNote(ctx, added, hits);
  }

  function node(parent, tag, css, text) {
    var n = parent.appendChild(document.createElement(tag));
    n.style.cssText = css || '';
    n.textContent = text || '';
    return n;
  }

  function select(parent, label, options, current, change) {
    var field = node(parent, 'label', ui.row);
    field.appendChild(ui.caption(label));
    var input = node(field, 'select', ui.control + 'flex:1;min-width:0');
    input.setAttribute('aria-label', label);
    options.forEach(function(v) { node(input, 'option', '', v).value = v; });
    input.value = current;
    input.onchange = function() { change(input.value); };
    return input;
  }

  function canvasRect(el) { return host.canvas ? host.canvas.rect(el) : el.getBoundingClientRect(); }
  function point(e) { return host.canvas ? host.canvas.point(e) : [e.clientX,e.clientY]; }

  // Keep CSS line numbers independent of the resolved list, which may
  // include implicit tracks on either side of the explicit grid.
  function geometry(parent, a, boxes) {
    if (!a.sizes || !a.sizes.length) return null;
    var cs = getComputedStyle(parent), rect = canvasRect(parent), row = a.index;
    var rtl = !row && cs.direction === 'rtl', sign = rtl ? -1 : 1;
    var scale = (row ? rect.height / parent.offsetHeight : rect.width / parent.offsetWidth) || 1;
    if (!isFinite(scale)) scale = 1;
    var start = row ? rect.top : rect.left;
    var inset = (row ? parent.clientTop - parent.scrollTop : parent.clientLeft - parent.scrollLeft);
    var low = parseFloat(row ? cs.paddingTop : cs.paddingLeft) || 0;
    var high = parseFloat(row ? cs.paddingBottom : cs.paddingRight) || 0;
    var length = (row ? parent.clientHeight : parent.clientWidth) - low - high;
    var gap = grid.gap(parent, row ? 'row-gap' : 'column-gap');
    var n = a.sizes.length, align = row ? cs.alignContent : cs.justifyContent;
    var free = length - gap * (n - 1) - a.sizes.reduce(function(x, y) { return x + y; }, 0);
    var extra = 0, offset = 0;
    if (align === 'center') offset = free / 2;
    if (/^(flex-)?end$/.test(align)) offset = free;
    if (free > 0) {
      if (align === 'space-between' && n > 1) extra = free / (n - 1);
      if (align === 'space-around') { extra = free / n; offset = extra / 2; }
      if (align === 'space-evenly') offset = extra = free / (n + 1);
    }
    var pos = start + scale * (inset + low + (rtl ? length : 0) + sign * offset);
    var first = 1;
    boxes.forEach(function(b) { if (b[row] && isFinite(b[row][0])) first = Math.min(first, b[row][0]); });
    var points = [pos];
    a.sizes.forEach(function(size, i) {
      pos += scale * sign * (size + (i ? gap + extra : 0));
      points.push(pos + (i === n - 1 ? 0 : scale * sign * (gap + extra) / 2));
    });
    function at(line) {
      var i = line - first;
      if (i < 0) return points[0] + i * sign * Math.max(24, a.sizes[0] * scale);
      if (i > n) return points[n] + (i - n) * sign * Math.max(24, a.sizes[n - 1] * scale);
      return points[i];
    }
    function nearest(pixel) {
      var best = first;
      for (var i = first - 1; i <= first + n + 1; i++) {
        if (Math.abs(at(i) - pixel) < Math.abs(at(best) - pixel)) best = i;
      }
      return best;
    }
    return { first: first, last: first + n, at: at, nearest: nearest, rtl: rtl };
  }

  function pixels(x, y, w, h) {
    return 'position:fixed;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;box-sizing:border-box;';
  }

  function outline(parent, rect, color) {
    return node(parent, 'div', pixels(rect.left, rect.top, rect.width, rect.height) + 'outline:2px solid ' + color);
  }

  function literal(line, a, negative) {
    return String((negative && line <= a.count + 1) || line < 1 ? line - a.count - 2 : line);
  }

  function dragValue(m, a, r, move) {
    var p = expand(m), len = r[1] - r[0];
    var start = literal(r[0], a, Number(p[0]) < 0), end = literal(r[1], a, Number(p[1]) < 0);
    // Dragging must not silently replace a named span or occurrence with a number.
    if (p.some(function(part) {
      var spec = lineSpec(part);
      return spec && spec.name && (spec.span || spec.explicit);
    })) return null;
    if (m.mode === 'Span') {
      if (ident(p[0]) || ident(p[1])) {
        var before = range(m, a);
        if (ident(p[0]) && before[0] !== r[0] || ident(p[1]) && before[1] !== r[1]) return null;
        if (ident(p[0])) start = p[0];
        if (ident(p[1])) end = p[1];
      }
      var span = 'span ' + len;
      if (!move && m.parts.length === 1) return span;
      if (isSpan(p[0])) return span + ' / ' + (p[1] === 'auto' && !move ? 'auto' : end);
      return (p[0] === 'auto' && !move ? 'auto' : start) + ' / ' + span;
    }
    if (m.mode === 'Named lines') {
      var pair = r.map(function(line, j) {
        var keys = Object.keys(a.names).filter(function(name) { return a.names[name][0] === line; });
        if (ident(p[j])) return keys.indexOf(p[j]) >= 0 ? p[j] : keys[0];
        return j ? end : start;
      });
      if (!pair[0] || !pair[1]) return null;
      var named = pair.join(' / ');
      var resolved = range(parse(named), a);
      if (!resolved || resolved[0] !== r[0] || resolved[1] !== r[1]) return null;
      return named;
    }
    return start + ' / ' + end;
  }

  function open(anchor, property) {
    var el = host.selectedElement(), parent = el.parentElement, panel = host.panel();
    var initialArea = grid.source(el, area);
    if (ident(initialArea) && areaMap(getComputedStyle(parent).gridTemplateAreas || '').boxes[initialArea]) property = area;
    var index = property === axes[1] ? 1 : 0, allow = false, drag, overlay, ctx, ms, box, others, geo;
    grid.menu(close, refresh);
    var pop = node(panel, 'div');
    pop.setAttribute('data-grid-place-editor', '');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Grid placement');
    pop._closeMenu = function() { if (drag) cancel(); else close(true); };
    var toolbar = ui.popover(pop, 'Grid placement', close);
    var body = ui.body(pop);
    var footer = pop.appendChild(ui.toolbar());
    var label = node(footer, 'label', ui.row + 'flex:1', 'CSS');
    label.dataset.editorCss = '';
    var css = node(label, 'input', ui.control + 'flex:1;min-width:0;font-family:' + ui.mono);
    css.onchange = function() {
      if (!css.value.trim()) return warn('Enter a grid placement or auto.');
      set(property, css.value.trim());
    };
    var message = pop.insertBefore(ui.caption(''), body.parentNode);
    message.setAttribute('role', 'alert');
    message.style.cssText += ';flex:none;color:' + colors.error + ';padding:0 12px';
    var stack = window.__devtoolOverlayStack;

    function close(focus) {
      if (!pop) return;
      cancel();
      Object.keys(events).forEach(function(type) { document.removeEventListener(type, events[type], true); });
      window.removeEventListener('scroll', redraw, true);
      window.removeEventListener('resize', redraw);
      window.removeEventListener('blur', cancel);
      if (stack) stack.pop('grid-place');
      if (overlay) overlay.remove();
      if (pop._releaseGrid) pop._releaseGrid();
      pop.remove();
      pop = null;
      grid.menu(null, null);
      if (focus && anchor.isConnected) anchor.focus();
    }

    function warn(text) { message.textContent = text; }

    function commit(values) {
      if (host.selectedElement() !== el || !el.isConnected || el.parentElement !== parent ||
          !el.getClientRects().length || grid.locked(el) || host.selection().length !== 1 ||
          !/grid$/.test(getComputedStyle(parent).display)) return warn('Select one visible grid item outside responsive editing.');
      if (/^(absolute|fixed)$/.test(getComputedStyle(el).position)) return warn('Select an in-flow grid item.');
      var fresh = context(parent);
      if (fresh.error || fresh.summary !== ctx.summary) {
        refresh();
        return warn(fresh.error || 'The parent grid changed. Check the new tracks and try again.');
      }
      var next = models(el, fresh, true), edits = [], invalid, notices = [];
      var name = values[area];
      if (!next[0] || !next[1] || JSON.stringify(next) !== JSON.stringify(ms)) {
        refresh();
        return warn('The placement changed. Check the new values and try again.');
      }
      if (name && name !== 'auto' && !fresh.boxes[name]) return warn('Choose an area from this grid.');
      // Replacing a queued area with one axis preserves its other axis.
      if (!name && host.change(area)) {
        axes.forEach(function(prop, i) {
          if (!values[prop]) values[prop] = serialise(next[i]);
        });
      }
      Object.keys(values).forEach(function(prop) {
        var model = parse(values[prop], prop);
        if (!model) { invalid = 'Use nonzero line numbers or a positive span.'; return; }
        if (prop === area) next = [parse(name), parse(name)];
        else next[axes.indexOf(prop)] = model;
        edits.push({ property: prop, value: serialise(model), model: model });
      });
      if (invalid) return warn(invalid);
      var result = ranges(next, fresh), tracksAdded = [];
      fresh.axes.forEach(function(a, i) {
        if (!name && !values[axes[i]]) return;
        var r = result[i];
        if (r && !isFinite(r[0])) invalid = 'Choose a line defined on the parent grid.';
        if (!r && next[i].mode === 'Span') {
          var span = next[i].parts.filter(isSpan)[0];
          r = [1, 1 + lineSpec(span).count];
        }
        if (!r) return;
        var count = Math.max(r[1] - 1, a.count) - Math.min(0, r[0] - 1);
        if (count > grid.limit) invalid = count + ' tracks exceed the overlay limit of ' + grid.limit + '.';
        tracksAdded = tracksAdded.concat(implicit(r, a));
      });
      if (invalid) return warn(invalid);
      if (tracksAdded.length && !allow) {
        preview(result, 'Implicit ' + tracksAdded.join(', '), colors.error);
        return warn('This would create implicit ' + tracksAdded.join(', ') + '. Enable Allow implicit track and try again.');
      }
      // Validate every axis before committing either one.
      edits.forEach(function(edit) {
        var check = probe(el, edit.property, edit.model);
        if (!check.ok) invalid = check.notice;
        else if (check.notice) notices.push(check.notice);
      });
      if (invalid) return warn(invalid);
      var collisions = siblings(parent, el, fresh).filter(function(s) { return overlap(result, s.box); });
      edits.forEach(function(edit) {
        var i = axes.indexOf(edit.property);
        var extra = i < 0 || !result[i] ? tracksAdded : implicit(result[i], fresh.axes[i]);
        edit.tracksNote = placementNote(fresh, extra, collisions);
      });
      edits[0].replace = (name ? axes : [area]).filter(function(prop) { return !!host.change(prop); });
      host.commitProperties(edits[0].property, edits);
      refresh();
      if (notices.length) warn(notices[0]);
    }

    function set(prop, value) {
      var values = {};
      values[prop] = value;
      commit(values);
    }

    function refresh() {
      if (!pop) return;
      cancel();
      box = null;
      css.disabled = true;
      css.value = '';
      toolbar.textContent = body.textContent = message.textContent = '';
      if (overlay) overlay.remove();
      if (!el.isConnected || el.parentElement !== parent || !/grid$/.test(getComputedStyle(parent).display) ||
          /^(absolute|fixed)$/.test(getComputedStyle(el).position)) return warn('Select an in-flow grid item.');
      if (host.selection().length !== 1 || grid.locked(el)) return warn('Select one grid item outside responsive editing.');
      ctx = context(parent);
      if (ctx.error) return warn(ctx.error);
      ms = models(el, ctx, true);
      var check = probe(el, property);
      if (!check.ok || !ms[0] || !ms[1]) return warn(check.notice || 'Edit this placement as text.');
      if (check.notice) warn(check.notice);
      box = ranges(ms, ctx);
      others = siblings(parent, el, ctx);
      draw();
      toolbar.appendChild(ui.segmented(['Column', 'Row', 'Area'], property === area ? 'Area' : index ? 'Row' : 'Column', function(tab) {
        index = tab === 'Row' ? 1 : 0;
        property = tab === 'Area' ? area : axes[index];
        refresh();
      }));
      var current = grid.source(el, area);
      css.disabled = false;
      css.setAttribute('aria-label', property + ' CSS');
      css.value = property === area ? current || 'auto' : serialise(ms[index]);
      var fields = body, m = ms[index], a = ctx.axes[index];
      if (!host.overlayRoot) fields = body.appendChild(ui.layerCard({
        title: property + ' · ' + (property === area ? current || 'auto' : serialise(m))
      })).body;
      var names = Object.keys(a.names), areas = Object.keys(ctx.boxes);
      function switchMode(mode) {
        if (mode === 'Named area') { property = area; refresh(); return; }
        if (mode === 'Named lines') {
          if (!names.length) return warn('The parent has no named lines on this axis.');
          renderFields(mode);
          return;
        }
        if (mode === 'Auto') return set(property, 'auto');
        var r = visibleBox()[index] || [1, 2];
        if (!isFinite(r[0])) return warn('Choose a defined line before switching modes.');
        if (mode === 'Span') return set(property, 'span ' + (r[1] - r[0]));
        set(property, literal(r[0], a) + ' / ' + literal(r[1], a));
      }
      var detail;
      function renderFields(mode) {
        detail.textContent = '';
        function field(label, value, change) {
          var row = node(detail, 'label', ui.row);
          row.appendChild(ui.caption(label)).style.whiteSpace = 'nowrap';
          var f = row.appendChild(ui.field({ label: label, value: value }));
          f.input.step = '1';
          f.input.onchange = function() { change(f.input.value); };
        }
        var pair = expand(m);
        if (mode === 'Span') {
          var slot = isSpan(pair[0]) ? 0 : 1;
          var spec = lineSpec(pair[slot]);
          field('Span', String(spec.count), function(n) {
            var parts = m.parts.slice();
            parts[slot] = 'span ' + n + (spec.name ? ' ' + spec.name : '');
            set(property, parts.join(' / '));
          });
        } else if (mode === 'Lines' || mode === 'Named lines') {
          var fieldsStack = detail;
          detail = node(fieldsStack, 'div', 'display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,148px),1fr));gap:8px');
          pair.forEach(function(v, i) {
            var label = i ? 'End' : 'Start';
            function change(value) {
              var parts = pair.slice();
              parts[i] = value;
              set(property, parts.join(' / '));
            }
            if (mode === 'Lines') field(label, v === 'auto' ? '' : v, change);
            else select(detail, label, names.indexOf(v) < 0 ? [v].concat(names) : names, v, change);
          });
          detail = fieldsStack;
          if (box[index] && box[index][1] === a.count + 1 && mode === 'Lines') {
            detail.appendChild(ui.button(pair[1] === '-1' ? 'Use line ' + (a.count + 1) : 'To the end (-1)', function() {
              set(property, pair[0] + ' / ' + (pair[1] === '-1' ? a.count + 1 : '-1'));
            }));
          }
        }
      }
      if (property === area) {
        if (areas.length) select(fields, 'Named area', ['auto'].concat(areas), current || 'auto', function(v) { set(area, v); });
        else fields.appendChild(ui.caption('The parent has no named areas. Choose Column or Row to place by line.'));
      } else {
        select(fields, 'Mode', ['Auto', 'Span', 'Lines', 'Named lines', 'Named area'], m.mode, switchMode);
        detail = node(fields, 'div', ui.stack);
        renderFields(m.mode);
        var placed = JSON.stringify(visibleBox());
        areas.forEach(function(name) {
          if (JSON.stringify(ctx.boxes[name]) === placed) {
            fields.appendChild(ui.button('Use grid-area: ' + name, function() { property = area; set(area, name); }));
          }
        });
      }
      var toggle = body.appendChild(ui.layerCard({ title: 'Allow implicit track', on: allow, toggle: function() { allow = !allow; refresh(); } }));
      toggle.body.appendChild(ui.caption('The AI will receive the extra track number.'));
      body.appendChild(ui.caption(ctx.summary));
      var hits = others.filter(function(s) { return overlap(box, s.box); });
      if (hits.length) body.appendChild(ui.caption('Overlaps ' + hits.map(function(s) { return host.safeGenerateSelector(s.el); }).join(', ')));
    }

    function redraw(e) {
      if (!pop || !ctx || ctx.error || !box) return;
      if (e.type === 'scroll' && e.target.nodeType && panel.contains(e.target)) return;
      if (drag) cancel();
      if (overlay) overlay.remove();
      if (e.type === 'resize') refresh();
      else draw();
    }

    // Auto-placed items have no explicit coordinates in the CSSOM. Locate
    // the rendered cell only for direct manipulation and area suggestions.
    function visibleBox() {
      var item = canvasRect(el);
      return box.map(function(pair, i) {
        if (pair) return pair.slice();
        var g = geo[i];
        if (!g) return null;
        var lo = Math.max(g.first, Math.min(g.last - 1, g.nearest(i ? item.top : g.rtl ? item.right : item.left)));
        var span = ms[i].parts.filter(isSpan)[0];
        return [lo, lo + (span ? lineSpec(span).count : 1)];
      });
    }

    function draw() {
      // Without mapped pixels only explicit lines can supply a position.
      if (host.handlesLocked) { geo = []; return; }
      var rect = canvasRect(parent), item = canvasRect(el);
      var all = others.map(function(s) { return s.box; }).concat([box]);
      geo = ctx.axes.map(function(a) { return geometry(parent, a, all); });
      overlay = grid.overlay(property, false, getComputedStyle(parent).direction === 'rtl', false);
      overlay.setAttribute('data-grid-place-overlay', '');
      if (host.canvas) overlay.style.cssText += ';' + pixels(item.left,item.top,item.width,item.height);
      overlay.style.zIndex = host.SE_Z.panel - 1;
      (host.overlayRoot || (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body)).appendChild(overlay);
      if (getComputedStyle(parent).writingMode && getComputedStyle(parent).writingMode !== 'horizontal-tb') {
        return warn('Use the fields for this writing direction. Dragging is unavailable.');
      }
      // Edge grips extend 10px beyond the item, which can itself
      // overflow the grid. Offset each gutter from the outermost edge.
      var rowGap = 12 + Math.max(0, item.right - rect.right);
      var colGap = 12 + Math.max(0, item.bottom - rect.bottom);
      var labels = [];
      geo.forEach(function(g, i) {
        if (!g) return;
        var a = ctx.axes[i];
        var last = g.last;
        if (box[i] && isFinite(box[i][1]) && box[i][1] - g.first <= grid.limit) last = Math.max(last, box[i][1]);
        var previousEdge = -Infinity;
        for (var line = g.first; line <= last; line++) {
          var outside = line < 1 || line > a.count + 1;
          var names = Object.keys(a.names).filter(function(name) { return a.names[name].indexOf(line) >= 0; });
          var label = outside ? 'Implicit ' + (i ? 'row ' : 'column ') + (line < 1 ? line : line - 1) :
            line + ' / ' + (line - a.count - 2) + (names.length ? ' [' + names.join(' ') + ']' : '');
          var pos = g.at(line);
          var rule = node(overlay, 'div', (i ? pixels(rect.left, pos, rect.width, 1) : pixels(pos, rect.top, 1, rect.height)) +
            'background:' + (outside ? colors.error : colors.primary));
          var tag = node(rule, 'span', 'position:absolute;white-space:nowrap;font:11px/16px ' + ui.mono +
            ';padding:0 3px;border-radius:3px;background:' + colors.surface + ';color:' + colors.text +
            (i ? ';bottom:2px;left:calc(100% + ' + rowGap + 'px)' :
              ';transform:translateX(-30%);top:calc(100% + ' + colGap + 'px)'), label);
          tag.setAttribute('data-grid-place-line', axes[i]);
          labels.push(tag);
          if (host.canvas) {
            tag.title = outside ? label : (i ? 'Row ' : 'Column ') + label;
            tag.setAttribute('aria-label', tag.title);
            tag.textContent = (i ? 'R' : '') + line;
            tag.style.transform = 'none';
            tag.style.right = tag.style.bottom = 'auto';
            var right = Math.min(rect.right, host.canvas.root.clientWidth) - tag.offsetWidth;
            var bottom = Math.min(rect.bottom, host.canvas.root.clientHeight) - tag.offsetHeight - (i ? 20 : 2);
            var top = Math.max(0, rect.top);
            var start = Math.max(0, rect.left);
            // Leave the last corner to the column number.
            if ((i && line === last) || line < 1 || bottom < top || right < start) { tag.hidden = true; continue; }
            var x = i ? right : Math.max(start, Math.min(pos + 2, right));
            var y = i ? Math.max(top, Math.min(pos + 2, bottom)) : bottom;
            tag.style.left = (x - (i ? rect.left : pos)) + 'px';
            tag.style.top = (y - (i ? pos : rect.top)) + 'px';
            // Compare in canvas coordinates, including at fractional zoom.
            var edge = i ? y : g.rtl ? -x - tag.offsetWidth : x;
            if (edge < previousEdge) tag.hidden = true;
            else previousEdge = edge + (i ? tag.offsetHeight : tag.offsetWidth) + 2;
            continue;
          }
          var bounds = tag.getBoundingClientRect();
          if ((i ? bounds.top : bounds.left) < previousEdge) tag.hidden = true;
          else previousEdge = (i ? bounds.bottom : bounds.right) + 2;
        }
      });
      var collided = false;
      others.forEach(function(s) {
        if (overlap(box, s.box)) {
          collided = true;
          outline(overlay, canvasRect(s.el), colors.error).setAttribute('data-grid-overlap', '');
        }
      });
      var frame = outline(overlay, item, collided ? colors.error : colors.primary);
      if (collided) frame.setAttribute('data-grid-overlap', '');
      if (!geo[0] || !geo[1]) return warn('Track pixels are unavailable. Use the placement fields.');
      var grips = [];
      function handle(edge, x, y, cursor) {
        var bodyHandle = edge === 'body';
        var vertical = edge === 'left' || edge === 'right';
        // A board has no gutter outside the frame. Keep grips inside the
        // item so the frame clip cannot remove its outer edges.
        var inset = host.canvas ? 10 : 0;
        var h = bodyHandle ? frame : node(overlay, 'div', (vertical ?
          pixels(x + (edge === 'left' ? -10 + inset : 4 - inset), y - 10, 6, 20) :
          pixels(x - 10, y + (edge === 'top' ? -10 + inset : 4 - inset), 20, 6)) +
          'border-radius:3px;border:1px solid white;background:' + colors.primary + ';box-shadow:' + ui.shadow);
        if (!bodyHandle) grips.push(h);
        h.setAttribute('data-grid-place-handle', edge);
        h.style.cssText += ';pointer-events:auto;touch-action:none;cursor:' + cursor;
        h.onpointerdown = function(e) {
          if (e.button !== 0) return;
          if (box.some(function(r) { return r && !isFinite(r[0]); })) return warn('Choose a defined line before dragging.');
          e.preventDefault();
          e.stopPropagation();
          drag = { edge: edge, named: ctx.boxes[grid.source(el, area)], origin: visibleBox(), start: point(e), id: e.pointerId };
          drag.strip = host.dragStrip(el, property + ' ' + grid.source(el, property), cancel);
          drag.strip.value.dataset.gridPlaceBadge = '';
          if (h.setPointerCapture && e.pointerId != null) h.setPointerCapture(e.pointerId);
        };
      }
      handle('body', 0, 0, 'move');
      handle('left', item.left, item.top + item.height / 2, 'ew-resize');
      handle('right', item.right, item.top + item.height / 2, 'ew-resize');
      handle('top', item.left + item.width / 2, item.top, 'ns-resize');
      handle('bottom', item.left + item.width / 2, item.bottom, 'ns-resize');
      // Compare painted rectangles so zoom and clipped grids use the same coordinates.
      var occupied = grips.map(function(grip) { return grip.getBoundingClientRect(); });
      labels.forEach(function(tag) {
        if (tag.hidden) return;
        var b = tag.getBoundingClientRect();
        tag.hidden = occupied.some(function(r) {
          return b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
        });
      });
      if (pop._syncGrid) pop._syncGrid();
    }

    function preview(r, badge, color) {
      var previous = overlay.querySelector('[data-grid-place-ghost]');
      if (previous) previous.remove();
      var rect = canvasRect(el);
      var b = r.map(function(pair, i) {
        if (!pair || !geo[i]) return i ? [rect.top, rect.bottom] : [rect.left, rect.right];
        var x = geo[i].at(pair[0]), y = geo[i].at(pair[1]);
        return [Math.min(x, y), Math.max(x, y)];
      });
      var ghost = node(overlay, 'div', pixels(b[0][0], b[1][0], b[0][1] - b[0][0], b[1][1] - b[1][0]) +
        'border:2px dashed ' + color + ';background:rgba(59,130,246,.12)');
      ghost.setAttribute('data-grid-place-ghost', '');
      if (badge) node(ghost, 'span', 'position:absolute;left:4px;top:4px;background:' + color +
        ';color:white;border-radius:4px;white-space:nowrap;padding:4px;font:12px/16px ' + ui.mono, badge)
        .setAttribute('data-grid-place-badge', '');
    }

    function move(e) {
      if (!drag || drag.id !== e.pointerId) return;
      var edge = drag.edge, bodyMove = edge === 'body', values = {}, notes = [], error;
      var pointer = point(e);
      var r = drag.origin.map(function(pair, i) {
        var p = pair.slice(), g = geo[i], pixel = pointer[i];
        if (bodyMove) {
          var d = g.nearest(g.at(p[0]) + pixel - drag.start[i]) - p[0];
          p = [p[0] + d, p[1] + d];
        } else if (i === (edge === 'top' || edge === 'bottom' ? 1 : 0)) {
          var start = i ? edge === 'top' : edge === (g.rtl ? 'right' : 'left');
          if (start) p[0] = Math.min(p[1] - 1, g.nearest(pixel));
          else p[1] = Math.max(p[0] + 1, g.nearest(pixel));
        }
        if (p[0] !== pair[0] || p[1] !== pair[1]) {
          var value = dragValue(ms[i], ctx.axes[i], p, bodyMove);
          if (!value) error = 'No matching named line. Choose Lines to use numbers.';
          else {
            values[axes[i]] = value;
            notes.push(axes[i] + ': ' + value);
            implicit(p, ctx.axes[i]).forEach(function(track) { notes.push('Implicit ' + track); });
          }
        }
        return p;
      });
      if (drag.named && (error || Object.keys(values).length)) {
        var matched = Object.keys(ctx.boxes).filter(function(name) {
          return JSON.stringify(ctx.boxes[name]) === JSON.stringify(r);
        })[0];
        if (matched) {
          error = '';
          values = { 'grid-area': matched };
          notes = ['grid-area: ' + matched];
        } else error = 'Choose Lines before leaving the named area.';
      }
      drag.values = values;
      drag.error = error;
      drag.strip.update(error || notes.join(' · ') || 'Placement unchanged');
      preview(r, null, error ? colors.error : colors.primary);
    }

    function finish(e) {
      if (!drag || drag.id !== e.pointerId) return;
      var d = drag;
      cancel();
      if (d.error) return warn(d.error);
      if (!d.values || !Object.keys(d.values).length) return;
      property = Object.keys(d.values)[0];
      index = Math.max(0, axes.indexOf(property));
      commit(d.values);
    }

    function cancel() {
      if (drag) drag.strip.end();
      drag = null;
      var ghost = overlay && overlay.querySelector('[data-grid-place-ghost]');
      if (ghost) ghost.remove();
    }

    var events = {
      pointermove: move, pointerup: finish, pointercancel: cancel,
      mousedown: function(e) {
        if (!host.overlayRoot && e.composedPath().indexOf(pop) < 0 && e.composedPath().indexOf(overlay) < 0) close();
      },
      keydown: function(e) {
        if (e.key === 'Escape') { e.stopPropagation(); pop._closeMenu(); }
      }
    };
    Object.keys(events).forEach(function(type) { document.addEventListener(type, events[type], true); });
    window.addEventListener('scroll', redraw, true);
    window.addEventListener('resize', redraw);
    window.addEventListener('blur', cancel);
    if (stack) stack.push('grid-place', pop._closeMenu);
    refresh();
    host.placeMenu(anchor, pop, panel);
    grid.panel(pop, function() { return overlay; }, parent);
  }

  return { open: open, updateNote: updateNote, parse: parse, serialise: serialise, tracks: tracks, range: range,
    implicit: implicit, overlap: overlap, dragValue: dragValue };
});
