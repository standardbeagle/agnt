// On-demand Inspect editors. Keep the original token spans for untouched
// functions and shorthand fields, including the spelling of their units.
window.__devtool_style_editor_ext_register('effects', function(host) {
  'use strict';

  var colors = host.TOKENS.colors;
  var seq = 0;
  var filters = {
    blur: '0px', brightness: '100%', contrast: '100%', grayscale: '0%',
    'hue-rotate': '0deg', invert: '0%', opacity: '100%', saturate: '100%',
    sepia: '0%', 'drop-shadow': '0px 2px 4px #0008'
  };
  var transforms = {
    translate: '0px, 0px', translateX: '0px', translateY: '0px', rotate: '0deg',
    scale: '1, 1', scaleX: '1', scaleY: '1', skew: '0deg, 0deg', skewX: '0deg', skewY: '0deg',
    perspective: '800px', rotateX: '0deg', rotateY: '0deg', rotateZ: '0deg', rotate3d: '0, 1, 0, 0deg',
    translateZ: '0px', translate3d: '0px, 0px, 0px', scaleZ: '1', scale3d: '1, 1, 1'
  };
  var presets = ['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'step-start', 'step-end'];
  var choices = {
    direction: ['normal', 'reverse', 'alternate', 'alternate-reverse'],
    'fill-mode': ['none', 'forwards', 'backwards', 'both'],
    'play-state': ['running', 'paused']
  };
  var defaults = {
    transition: { property: 'all', duration: '0s', 'timing-function': 'ease', delay: '0s' },
    animation: { name: 'none', duration: '0s', 'timing-function': 'ease', delay: '0s',
      'iteration-count': '1', direction: 'normal', 'fill-mode': 'none', 'play-state': 'running' }
  };
  var spatial = {
    'transform-origin': '50% 50%', 'perspective-origin': '50% 50%', perspective: 'none',
    'transform-style': 'flat', 'backface-visibility': 'visible'
  };
  var sentinels = {
    perspective: '777px', 'perspective-origin': '7px 9px', 'transform-style': 'preserve-3d', 'backface-visibility': 'hidden',
    filter: 'blur(7px)', 'backdrop-filter': 'blur(7px)', transform: 'translateX(7px)',
    translate: '7px', rotate: '7deg', scale: '1.75', 'transform-origin': '7px 9px',
    transition: 'opacity 7s', animation: 'agnt-probe 7s', property: 'opacity',
    duration: '7s', delay: '7s', 'timing-function': 'ease-in', name: 'agnt-probe',
    'iteration-count': '7', direction: 'reverse', 'fill-mode': 'both', 'play-state': 'paused'
  };
  function own(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function copy(obj) { return JSON.parse(JSON.stringify(obj)); }
  function parts(text) {
    var segments = host.segments(host.css.tokenize(text));
    return segments && segments.map(function(tokens) {
      return text.slice(tokens[0].start, tokens[tokens.length - 1].end);
    });
  }
  function words(text) {
    var items = host.groups(host.css.tokenize(text));
    return items && items.map(function(t) { return text.slice(t.start, t.end); });
  }

  function motionLayer(prop, text) {
    var tokens = words(text), fields = copy(defaults[prop]), positions = {};
    if (!tokens || !tokens.length) return null;
    for (var i = 0; i < tokens.length; i++) {
      var v = tokens[i], key;
      if (/^-?(?:\d*\.)?\d+m?s$/i.test(v)) key = own(positions, 'duration') ? 'delay' : 'duration';
      else if (presets.indexOf(v) >= 0 || /^(steps|linear|cubic-bezier)\(/.test(v)) key = 'timing-function';
      else if (prop === 'transition') key = 'property';
      else if (/^(infinite|(?:\d*\.)?\d+)$/.test(v)) key = 'iteration-count';
      else if (choices.direction.indexOf(v) >= 0) key = 'direction';
      else if (choices['play-state'].indexOf(v) >= 0) key = 'play-state';
      else if (choices['fill-mode'].indexOf(v) >= 0 && v !== 'none') key = 'fill-mode';
      else key = 'name';
      if (key === 'name' && v === 'none' && own(positions, 'name')) key = 'fill-mode';
      if (key === 'name' && fields.name === 'none' && own(positions, 'name')) {
        positions['fill-mode'] = positions.name;
        delete positions.name;
      }
      if (own(positions, key) || /^(var|calc|env)\(/.test(v)) return null;
      positions[key] = i;
      fields[key] = v;
    }
    return { raw: text, fields: fields, tokens: tokens, positions: positions };
  }

  function parse(prop, text) {
    text = text.trim();
    if (!text) return null;
    var list, items, i;
    if (own(defaults, prop)) {
      list = parts(text);
      if (!list) return null;
      var cursor = 0;
      items = list.map(function(v) {
        var layer = motionLayer(prop, v);
        var start = text.indexOf(v, cursor);
        if (layer) layer.gap = text.slice(cursor, start);
        cursor = start + v.length;
        return layer;
      });
      if (items.indexOf(null) >= 0) return null;
    } else if (/^(transition-|animation-)/.test(prop) || own(spatial, prop)) {
      if (!parts(text)) return null;
      items = [{ raw: text }];
    } else if (text === 'none') {
      items = [];
    } else if (/^(translate|rotate|scale)$/.test(prop)) {
      items = [{ name: prop, raw: text, individual: true }];
    } else {
      list = host.groups(host.css.tokenize(text));
      if (!list || !list.length) return null;
      items = [];
      for (i = 0; i < list.length; i++) {
        var t = list[i];
        if (t.kind !== 'fn' && t.token.type !== 'url') return null;
        items.push({ name: t.rawName || 'url', raw: text.slice(t.start, t.end),
          gap: i ? text.slice(list[i - 1].end, t.start) : '' });
      }
    }
    return items;
  }
  function serialise(prop, items) {
    var out = '';
    items.forEach(function(item) {
      if (item.off) return;
      if (out) out += item.gap || (own(defaults, prop) ? ', ' : ' ');
      out += item.raw;
    });
    return out || 'none';
  }

  function guardOptions(prop) {
    var key = prop.replace(/^(animation|transition)-/, '');
    function canonical(model) {
      var style = document.createElement('div').style;
      style.setProperty(prop, serialise(prop, model));
      return style.getPropertyValue(prop);
    }
    return {
      initial: spatial[prop] || (/^(transform|translate|rotate|scale)$/.test(prop) ? 'none' : ''),
      parse: function(text) { return parse(prop, text); },
      serialise: function(model) { return serialise(prop, model); },
      equals: function(a, b) {
        var css = canonical(a);
        return !!css && css === canonical(b);
      },
      rejectNotice: 'The browser rejected this value.',
      pickSentinel: function(c, specified) {
        var probe = sentinels[key];
        if (key === 'transform' && (specified === probe || c === 'matrix(1, 0, 0, 1, 7, 0)')) return 'translateY(11px)';
        if (c !== probe) return probe;
        if (own(spatial, key)) return spatial[key];
        return defaults.animation[key] || defaults.transition[key] || (key === 'transform-origin' ? '0px 0px' : 'none');
      }
    };
  }

  function node(parent, tag, text, css) {
    var el = document.createElement(tag);
    if (text) el.textContent = text;
    if (css) el.style.cssText = css;
    parent.appendChild(el);
    return el;
  }
  var ui = host.ui;
  function row(parent) {
    return node(parent, 'div', '', ui.row + 'flex-wrap:wrap');
  }
  function button(parent, text, title, attr, fn) {
    var b = parent.appendChild(ui.button(text));
    if (parent.getAttribute('data-ui-kit') === 'toolbar') b.style.height = '24px';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.setAttribute('data-' + attr, '');
    b.onclick = fn;
    return b;
  }
  function field(parent, key, value, options, change) {
    var toolbar = parent.getAttribute('data-ui-kit') === 'toolbar';
    var label = node(parent, 'div', '', ui.stack + 'gap:2px;flex:1 1 calc(50% - 4px)');
    if (!toolbar) label.appendChild(ui.caption(key));
    var dim = /^(duration|delay|x|y|blur)$/.test(key) && dimension(value);
    var f;
    if (dim && dim.unit) {
      var time = /^(duration|delay)$/.test(key);
      var units = time ? ['ms', 's'] : ['px', 'em', 'rem', 'vw', 'vh'];
      if (units.indexOf(dim.unit) < 0) units.push(dim.unit);
      var integrated = label.appendChild(ui.field({
        label: key, value: dim.value, text: true, unit: dim.unit, units: units,
        onUnit: function(u) {
          if (u !== dim.unit) change((time ? millis(value) / (u === 's' ? 1000 : 1) : ui.convertUnit(dim.value, dim.unit, u, key)) + u);
        }
      }));
      integrated.style.flex = 'none';
      f = integrated.input;
    } else {
      f = node(label, options ? 'select' : 'input', '', ui.control + 'width:100%');
      f.value = value;
      if (toolbar) f.style.height = '24px';
    }
    f.setAttribute('aria-label', key);
    f.setAttribute('data-effect-field', key);
    if (options) {
      if (options.indexOf(value) < 0) options = options.concat([value]);
      options.forEach(function(opt) { node(f, 'option', opt).value = opt; });
      f.value = value;
    }
    f.onchange = function() {
      var v = f.value.trim();
      if (dim && dim.unit && v && isFinite(Number(v))) v += dim.unit;
      if (v !== String(value)) change(v);
    };
    f.onkeydown = function(e) { if (e.key === 'Enter') f.blur(); };
    return f;
  }

  // Temporary writes always unwind before a guard, a history step or dismissal.
  function preview(el, prop, value) {
    var scope = host.scopeLabel();
    if (scope !== 'inline') {
      var prev = host.getScoped(el, scope, prop);
      host.setScoped(el, scope, prop, value);
      return function() { host.setScoped(el, scope, prop, prev); };
    }
    var old = el.style.getPropertyValue(prop), priority = el.style.getPropertyPriority(prop);
    el.style.setProperty(prop, value);
    return function() { el.style.setProperty(prop, old, priority); };
  }
  function moveRule(el, prop) {
    if (prop !== 'transform' || host.scopeLabel() !== 'inline') return null;
    var store = window.__devtool_override_store, oid = el.getAttribute('data-devtool-oid');
    var rule = store && oid && store.read(oid);
    return rule && rule.transform ? { store: store, oid: oid, rule: rule } : null;
  }
  function probe(el, prop, fn) {
    var move = moveRule(el, prop);
    if (!move) return fn();
    // An existing move is !important. Mirror its value inline while the
    // shared guards run, then restore the exact override before yielding.
    var restore = preview(el, prop, move.rule.transform);
    move.store.pop(move.oid);
    try { return fn(); }
    finally { restore(); move.store.upsert(move.oid, move.rule); }
  }

  function drawCurve(parent, points, setTiming, drag, invalid) {
    // Inset the unit square vertically to show overshoot. Captured drags
    // can continue beyond the drawing area.
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '120');
    svg.setAttribute('height', '120');
    svg.setAttribute('data-motion-curve', '');
    svg.style.cssText = 'display:block;margin:6px auto;touch-action:none;background:' + colors.surface;
    parent.appendChild(svg);
    function shape(tag, stroke) {
      var n = document.createElementNS(svg.namespaceURI, tag);
      n.setAttribute('stroke', stroke);
      n.setAttribute('fill', 'none');
      svg.appendChild(n);
      return n;
    }
    var guides = shape('path', colors.textMuted), path = shape('path', colors.primary);
    path.setAttribute('stroke-width', '2');
    var handles = [], fields = row(parent);
    function apply(live) { setTiming('cubic-bezier(' + points.join(', ') + ')', live); }
    var numbers = ['x1', 'y1', 'x2', 'y2'].map(function(key, index) {
      var f = field(fields, key, points[index], null, function(v) {
        if (!v || !isFinite(+v)) return invalid();
        points[index] = index % 2 ? +v : clamp(+v);
        apply(false);
      });
      f.type = 'number';
      f.step = '0.01';
      f.style.fontFamily = ui.mono;
      return f;
    });
    function paint() {
      var coords = handles.map(function(h, i) {
        var x = 6 + 108 * points[2 * i], y = 100 - 80 * points[2 * i + 1];
        h.setAttribute('cx', x);
        h.setAttribute('cy', y);
        return x + ' ' + y;
      });
      guides.setAttribute('d', 'M6 100L' + coords[0] + 'M114 20L' + coords[1]);
      path.setAttribute('d', 'M6 100C' + coords.join(' ') + ' 114 20');
      numbers.forEach(function(f, i) { f.value = points[i]; });
    }
    [0, 2].forEach(function(index) {
      var h = shape('circle', colors.primary);
      handles.push(h);
      h.setAttribute('fill', colors.primary);
      h.setAttribute('r', '5');
      h.style.cssText = 'cursor:grab;stroke:transparent;stroke-width:14px;pointer-events:all';
      h.onmousedown = function(e) {
        e.preventDefault();
        var rect = svg.getBoundingClientRect();
        function move(ev) {
          points[index] = Math.round(clamp((ev.clientX - rect.left - 6) / 108) * 1000) / 1000;
          points[index + 1] = Math.round((100 - ev.clientY + rect.top) / 80 * 1000) / 1000;
          paint();
          apply(true);
        }
        function stop() {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', end);
          drag(null);
        }
        function end() { stop(); apply(false); }
        drag(stop);
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', end);
      };
    });
    paint();
  }

  function open(kind, prop, anchor, input, onChange, fallback, geometry) {
    var el = host.selectedElement(), panel = host.panel(), scope = host.scopeLabel();
    var rings, items, longhands, cancelDrag, restoreLive, restoreReplay, release;
    var stack = window.__devtoolOverlayStack, stackId = 'style-editor-effects';
    var pop = document.createElement('div');
    pop.setAttribute('data-' + kind + '-editor', '');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', prop + ' editor');
    var tools = ui.popover(pop, prop, close);
    pop.querySelector('[data-popover-close]').setAttribute('data-' + kind + '-close', '');
    var notice = node(pop, 'div');
    notice.setAttribute('role', 'status');
    notice.setAttribute('data-' + kind + '-editor-notice', '');
    var body = ui.body(pop);

    function restore() {
      if (restoreLive) restoreLive();
      restoreLive = null;
      if (restoreReplay) restoreReplay();
      restoreReplay = null;
    }
    function close(focus) {
      if (pop._closeUnitMenu) pop._closeUnitMenu(false);
      if (cancelDrag) cancelDrag();
      restore();
      if (rings) rings.close();
      document.removeEventListener('mousedown', outside, true);
      if (stack) stack.pop(stackId);
      else document.removeEventListener('keydown', escape, true);
      pop.remove();
      anchor.setAttribute('aria-expanded', 'false');
      if (release) release();
      if (focus) anchor.focus();
    }
    function outside(e) {
      var path = e.composedPath ? e.composedPath() : [e.target];
      if (rings && path.indexOf(rings.node) >= 0) return;
      if (path.indexOf(pop) < 0 && path.indexOf(anchor) < 0) close(false);
    }
    function escape(e) {
      if (e && (e.key !== 'Escape' || pop._closeUnitMenu)) return;
      if (e) e.stopImmediatePropagation();
      if (cancelDrag || restoreLive) {
        if (cancelDrag) cancelDrag();
        restore();
        render();
        if (stack) stack.push(stackId, escape);
      } else close(true);
    }
    function fail(text) {
      close(false);
      fallback(text || 'This value cannot be read. Edit it in the text row.');
    }
    function check(p) {
      return probe(el, p, function() { return host.openGuard(el, p, guardOptions(p)); });
    }
    function usesShorthand() {
      // A shorthand probe on top of a partial inline declaration would
      // erase those longhands on restore. Keep each declaration independent.
      if (scope === 'inline' && el.style.getPropertyValue(prop)) return true;
      var keys = Object.keys(defaults[prop]);
      for (var i = 0; i < keys.length; i++) {
        var name = prop + '-' + keys[i];
        if (host.change(name) || host.getScoped(el, scope, name) ||
            (scope === 'inline' && el.style.getPropertyValue(name))) return false;
      }
      var source = host.authoredSourceFor(el, prop, scope === 'inline' ? '' : scope);
      return !!(source && source.value);
    }
    function read() {
      restore();
      notice.textContent = '';
      var change = host.change(prop);
      longhands = null;
      if (kind === 'motion' && !change && !host.getScoped(el, scope, prop) && !usesShorthand()) {
        longhands = {};
        var keys = Object.keys(defaults[prop]), n = 1;
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k], p = prop + '-' + key, result = check(p);
          // Some engines return an empty computed string for an unset
          // longhand. Only supply its CSS initial value if there is no rule.
          if (result.reason === 'unparseable' && !host.readValue(el, p) &&
              host.authoredSourceFor(el, p, scope === 'inline' ? '' : scope).none) {
            result = { ok: true, sourceValue: defaults[prop][key] };
          }
          if (!result.ok) return fail(result.notice);
          if (result.notice) notice.textContent = result.notice;
          longhands[key] = parts(result.sourceValue);
          if (key === 'property' || key === 'name') n = longhands[key].length;
        }
        items = [];
        for (var j = 0; j < n; j++) {
          var fields = {};
          keys.forEach(function(key) {
            var list = longhands[key];
            fields[key] = list[j % list.length];
          });
          items.push({ fields: fields });
        }
        var primary = prop === 'animation' ? 'name' : 'property';
        var saved = host.savedOff(prop + '-' + primary);
        if (saved.length && saved[0].active === longhands[primary].join(', ')) {
          if (saved[0].empty) items = [];
          saved.forEach(function(item) { items.splice(item.index, 0, item); });
        }
      } else {
        var res = check(prop);
        if (!res.ok) return fail(res.notice);
        if (res.notice) notice.textContent = res.notice;
        items = res.parsed;
        input.setCommittedValue(res.sourceValue);
        var disabled = change ? change.layersOff || [] : host.savedOff(prop);
        if (kind === 'motion' && disabled.length && res.sourceValue === 'none') items = [];
        disabled.forEach(function(off) {
          var layer = parse(prop, off.css)[0];
          layer.off = true;
          layer.id = off.id;
          items.splice(off.index, 0, layer);
        });
      }
      render();
      return true;
    }
    function refresh(p) {
      if (cancelDrag) cancelDrag();
      if (rings && p === 'perspective') return render();
      if (p === prop || (kind === 'motion' && p && p.indexOf(prop + '-') === 0)) read();
    }
    function write(next, live, key) {
      restore();
      if (!el.isConnected || host.selectedElement() !== el || scope !== host.scopeLabel()) return close(false);
      var p = prop, out;
      if (longhands) {
        // CSS cycles shorter lists. Materialise repetitions only for a
        // changed column, preserving unused trailing values on field edits.
        var active = next.filter(function(item) { return !item.off; });
        var primary = prop === 'animation' ? 'name' : 'property';
        var restructure = !key || next.length !== items.length;
        var keys = restructure ? Object.keys(longhands) : [key];
        if (!active.length) keys = [primary];
        var edits = [];
        for (var i = 0; i < keys.length; i++) {
          var column = keys[i], old = longhands[column];
          var values = active.map(function(item) { return item.fields[column]; });
          if (active.length && column !== primary && column !== key && values.every(function(v, j) { return v === old[j % old.length]; })) continue;
          if (key && items.length === next.length && active.length) values = values.concat(old.slice(active.length));
          p = prop + '-' + column;
          out = values.join(', ') || 'none';
          var checked = host.emitGuard(el, p, [{ raw: out }], out, guardOptions(p));
          if (!checked.ok) {
            notice.textContent = checked.notice;
            return render();
          }
          var edit = { property: p, value: out };
          // Keep disabled rows with the column that determines the layer
          // count. Other columns still commit independently as before.
          if (column === primary) {
            var disabled = [];
            next.forEach(function(item, index) {
              if (item.off) disabled.push({ id: item.id, off: true, index: index, fields: item.fields,
                active: out, empty: !active.length });
            });
            if (disabled.length || host.savedOff(p).length) edit.off = disabled;
          }
          edits.push(edit);
        }
        if (live) restoreLive = preview(el, p, out);
        else {
          host.commitProperties(prop, edits);
          read();
        }
        return;
      }
      out = serialise(prop, next);
      var move = moveRule(el, p);
      if (live) {
        if (move) {
          move.store.upsert(move.oid, { transform: out });
          restoreLive = function() { move.store.upsert(move.oid, move.rule); };
        } else restoreLive = preview(el, p, out);
        return;
      }
      var result = probe(el, p, function() { return host.emitGuard(el, p, next, out, guardOptions(p)); });
      notice.textContent = result.notice || '';
      if (!result.ok) return render();
      var off = [];
      next.forEach(function(item, i) {
        if (item.off) off.push({ id: item.id, css: item.raw, index: i });
      });
      if (move) {
        move.store.upsert(move.oid, { transform: out });
        host.commitMove({ element: el, oid: move.oid, kind: 'move', props: { transform: out },
          prevRule: move.rule, before: move.rule, layersOff: off });
        return;
      }
      input.setCommittedValue(out);
      var options = { commitStep: true };
      if (!own(spatial, prop) && (kind !== 'motion' || off.length || items.some(function(item) { return item.off; }))) {
        options.layersOff = options.shadowModel = off;
        options.prevShadowModel = host.savedOff(prop);
      }
      items = next;
      onChange(out, options);
      render();
    }

    function replace(i, value, live) {
      var next = copy(items);
      next[i].raw = value;
      write(next, live);
    }
    function render() {
      body.textContent = '';
      tools.textContent = '';
      if (!activeEffectId || !items.some(function(item) { return item.id === activeEffectId && !item.off; })) {
        var first = items.filter(function(item) { return !item.off; })[0];
        if (first) activeEffectId = first.id || (first.id = 'effect-' + (++seq));
      }
      if (kind === 'motion') renderMotion();
      else if (/-origin$/.test(prop)) renderOrigin();
      else if (prop === 'perspective') {
        field(body, prop, items[0].raw, null, function(v) {
          if (!v || /%$/.test(v) || parseFloat(v) < 0) return invalid();
          replace(0, v);
        });
      } else if (own(spatial, prop)) {
        var choices = prop === 'transform-style' ? ['flat', 'preserve-3d'] : ['visible', 'hidden'];
        body.appendChild(ui.segmented(choices, items[0].raw, function(v) { replace(0, v); }));
      }
      else renderFunctions();
      if (rings) rings.place();
      tools.style.display = tools.childElementCount ? 'flex' : 'none';
      if (pop.isConnected) {
        // Undo and multi-selection refresh rebuild the panel row.
        if (!anchor.isConnected) {
          var current = panel.querySelector('[data-property-control="' + prop + '"] [data-' + kind + '-button]');
          if (!current) return close(false);
          anchor = current;
          anchor.setAttribute('aria-expanded', 'true');
          input = anchor.cssInput || anchor.parentNode.querySelector('input');
          if (!longhands) input.setCommittedValue(serialise(prop, items));
        }
        host.placeMenu(anchor, pop, panel);
      }
    }
    function renderOrigin() {
      var coords = words(items[0].raw);
      if (!coords || !coords.length || coords.length > 3 || /var\(/i.test(items[0].raw)) {
        node(body, 'div', 'Kept as written. Edit in the CSS field.');
        return;
      }
      var z = coords.length === 3 ? coords.pop() : '';
      if (coords.length === 1) coords.push('center');
      if (/^(top|bottom)$/i.test(coords[0]) || /^(left|right)$/i.test(coords[1])) coords.reverse();
      var grid = node(body, 'div', '', 'display:grid;grid-template-columns:repeat(3,30px);gap:3px;margin:auto;width:max-content');
      for (var i = 0; i < 9; i++) {
        (function(value) {
          var b = button(grid, '●', value, prop, function() { replace(0, value + (z ? ' ' + z : '')); });
          b.setAttribute('aria-pressed', String(coords.join(' ') === value));
          if (coords.join(' ') === value) b.style.color = colors.primary;
        })((i % 3 * 50) + '% ' + (Math.floor(i / 3) * 50) + '%');
      }
      var fields = row(body);
      if (z) coords.push(z);
      (prop === 'transform-origin' ? ['x','y','z'] : ['x','y']).forEach(function(key, i) {
        field(fields, key, coords[i] || '0px', null, function(v) {
          if (!v || (i === 2 && /%$/.test(v))) return invalid();
          var next = coords.slice();
          next[i] = v;
          replace(0, next.join(' '));
        });
      });
      field(body, 'origin', items[0].raw, null, function(v) {
        if (!v || (words(v).length === 3 && /%$/.test(v))) return invalid();
        replace(0, v);
      });
    }
    var activeEffectId;
    function cardFor(item, i, title, fixed, primary) {
      if (!item.id) item.id = 'effect-' + (++seq);
      var card = body.appendChild(ui.layerCard({
        title: kind === 'motion' ? title : item.raw, on: !item.off,
        expanded: activeEffectId === item.id,
        select: function() {
          if (!item.off && activeEffectId !== item.id) {
            activeEffectId = item.id;
            render();
          }
        },
        grip: fixed ? null : { index: i, count: items.length, move: function(from, to) {
          var next = items.slice();
          next.splice(to, 0, next.splice(from, 1)[0]);
          write(next);
        } },
        toggle: function() {
          var next = copy(items);
          next[i].off = !item.off;
          if (next[i].off === false) activeEffectId = item.id;
          write(next);
        },
        remove: function() {
          write(items.filter(function(_, j) { return i !== j; }), false, primary);
        }
      }));
      var prefix = 'data-' + kind + '-';
      card.setAttribute(prefix + 'layer', item.id);
      card.setAttribute(prefix + 'on', String(!item.off));
      card.toggle.setAttribute(prefix + 'toggle', '');
      card.removeButton.setAttribute(prefix + 'remove', '');
      if (card.grip) {
        card.grip.setAttribute(prefix + 'drag', item.id);
        card.grip.setAttribute(prefix + 'up', '');
        card.grip.setAttribute(prefix + 'down', '');
      }
      return card.body;
    }
    function decompose(i, card) {
      var candidate = geometry.decompose(items[i].raw);
      if (candidate.error) { notice.textContent = candidate.error; return; }
      var next = copy(items);
      next.splice.apply(next, [i, 1].concat(parse(prop, candidate.css)));
      var out = serialise(prop, next);
      function verify() {
        if (host.selection().length !== 1 || !el.isConnected) {
          notice.textContent = 'Select one rendered element to verify this matrix.';
          return false;
        }
        // The page oracle is still C0. Compare the first parse with our
        // source list and the browser's re-parse with the proposed list.
        var opts = guardOptions(prop), equal = opts.equals;
        opts.serialise = function() { return out; };
        opts.equals = function(before, after) { return equal(before, items) && equal(next, after); };
        var checked = probe(el, prop, function() { return host.openGuard(el, prop, opts); });
        if (!checked.ok || checked.uncheckedPage) {
          notice.textContent = checked.reason === 'roundtrip' ? 'The proposed functions do not reproduce the computed matrix exactly.' :
            checked.notice || 'Cannot verify this matrix on the page.';
          return false;
        }
        return true;
      }
      if (!verify()) return;
      card.querySelector('[data-transform-decompose]').remove();
      node(card, 'code', candidate.css, 'overflow-wrap:anywhere');
      button(card, 'Apply functions', 'Replace matrix', 'transform-apply', function() {
        if (verify()) write(next);
      });
    }

    function renderRings() {
      if (host.selection().length !== 1) return;
      if (!rings) rings = geometry.gizmo(el, startRing);
      body.appendChild(ui.caption('Drag X, Y or Z on the page. Shift snaps to 15°.'));
      var parent = el.parentElement;
      if (!parent || scope !== 'inline') return;
      var perspective = getComputedStyle(parent).getPropertyValue('perspective');
      if (perspective && perspective !== 'none') return;
      var hint = row(body);
      hint.appendChild(ui.caption('Direct parent <' + parent.localName + '> has no perspective.'));
      var pending = null;
      var add = button(hint, 'Add 800px', 'Add perspective on the parent', 'parent-perspective', function() {
        if (el.parentElement !== parent || (getComputedStyle(parent).getPropertyValue('perspective') || 'none') !== 'none') {
          notice.textContent = 'The parent or its perspective changed. Check it again.';
          return render();
        }
        var opts = guardOptions('perspective');
        var checked = host.openGuard(parent, 'perspective', opts);
        if (checked.ok) checked = host.emitGuard(parent, 'perspective', [{ raw:'800px' }], '800px', opts);
        if (!checked.ok) { notice.textContent = checked.notice; return; }
        var impact = geometry.confirmPerspective(parent);
        if (impact.refused) { notice.textContent = impact.refused; return; }
        // A second click confirms when the parent would capture positioned boxes.
        if (impact.count && pending !== impact.text) {
          pending = impact.text;
          notice.textContent = 'Perspective on <' + parent.localName + '>: ' + impact.text + '. Click again to add it.';
          if (add) add.textContent = 'Confirm';
          return;
        }
        if (!host.commitPerspective(parent)) {
          notice.textContent = 'Select the parent in the main page to edit its perspective.';
          return;
        }
        render();
      });
    }

    function startRing(axis, cancel) {
      restore();
      var source = host.authoredSourceFor(el, 'rotate', scope === 'inline' ? '' : scope);
      var separate = prop === 'rotate' || host.change('rotate') || el.style.getPropertyValue('rotate') ||
        host.getScoped(el, scope, 'rotate') || (source && source.value);
      var p = separate ? 'rotate' : 'transform';
      var checked = check(p);
      if (!checked.ok || checked.uncheckedPage) { notice.textContent = checked.notice; return; }
      var base = p === prop ? items : checked.parsed;
      if (serialise(p, base) !== checked.sourceValue || (separate && host.savedOff('rotate').length)) {
        notice.textContent = 'Reopen the current rotation or enable it before dragging.';
        return;
      }
      var index = -1, name = 'rotate' + axis;
      base.forEach(function(item,i) {
        if (item.off || index >= 0) return;
        if (separate || item.name.toLowerCase() === name.toLowerCase()) index = i;
      });
      var raw = index < 0 ? '' : base[index].raw;
      var spin = geometry.rotation(separate || !raw ? raw : raw.slice(raw.indexOf('(')+1,-1), axis, !!separate);
      if (!spin) { notice.textContent = 'This rotation needs a numeric angle. Edit it in the CSS field.'; return; }
      cancelDrag = cancel;
      return function(delta, snap, live) {
        restore();
        if (!live) cancelDrag = null;
        if (!delta || (index < 0 && snap && Math.round(delta/15) === 0)) return;
        if (!el.isConnected || host.selectedElement() !== el || scope !== host.scopeLabel()) return close(false);
        if (!live && (host.readValue(el, p) || 'none') !== checked.sourceValue) {
          notice.textContent = 'The rotation changed during the drag. Reopen the editor.';
          return;
        }
        var value = spin(delta, snap);
        if (!live && value === raw) return;
        if (separate && p !== prop) {
          if (live) { restoreLive = preview(el, p, value); return value; }
          var result = host.emitGuard(el, p, parse(p, value), value, guardOptions(p));
          if (!result.ok) { notice.textContent = result.notice; return; }
          host.commitProperties(p, [{ property:p, value:value }]);
          return;
        }
        var next = copy(base);
        var css = separate ? value : name + '(' + value + ')';
        if (index < 0) next.push(parse(p, css)[0]);
        else next[index].raw = css;
        write(next, live);
        return value;
      };
    }

    function renderFunctions() {
      var individual = /^(translate|rotate|scale)$/.test(prop);
      var menu = kind === 'filter' ? filters : transforms;
      if (prop === 'transform' || prop === 'rotate') renderRings();
      if (!individual || !items.length) {
        var addRow = tools;
        var unused = kind === 'filter' && Object.keys(menu).filter(function(key) {
          return !items.some(function(item) { return item.name === key; });
        })[0];
        var pick = individual ? null : field(addRow, 'function', unused || Object.keys(menu)[0], Object.keys(menu), function() {});
        button(addRow, '+ Add', 'Add function', kind + '-add', function() {
          var name = individual ? prop : pick.value;
          var raw = individual ? menu[name].replace(',', '') : name + '(' + menu[name] + ')';
          var added = parse(prop, raw);
          added[0].id = activeEffectId = 'effect-' + (++seq);
          write(items.concat(added));
        });
      }
      items.forEach(function(item, i) {
        var card = cardFor(item, i, item.name, individual || /^matrix(3d)?$/i.test(item.name));
        var name = item.name, fn = name.toLowerCase();
        var args = individual ? item.raw : item.raw.slice(item.raw.indexOf('(') + 1, -1).trim();
        function update(value, live) {
          replace(i, individual ? value : name + '(' + value + ')', live);
        }
        function locked() {
          var layer = card.parentNode;
          layer.toggle.remove();
          layer.removeButton.remove();
          node(card, 'code', item.raw);
          node(card, 'div', 'Kept as written. Edit in the CSS field.');
        }
        if (kind === 'filter') {
          if (!own(filters, fn)) return locked();
          if (fn === 'drop-shadow') {
            var parsed = host.css.parseShadow(args, true);
            if (!parsed || parsed.layers.length !== 1 || parsed.layers[0].token) return locked();
            var shadow = parsed.layers[0], lengths = row(card);
            ['x', 'y', 'blur', 'color'].forEach(function(key) {
              var n = shadow[key];
              var val = key === 'color' ? n || 'currentColor' : n.value + (n.unit || 'px');
              field(key === 'color' ? card : lengths, key, val, null, function(v) {
                var model = copy(parsed);
                if (key === 'color') {
                  if (!validColor(v)) return invalid();
                  model.layers[0].color = v;
                } else {
                  var len = dimension(v);
                  if (!len || (key === 'blur' && len.value < 0)) return invalid();
                  model.layers[0][key] = len;
                }
                update(host.css.serialiseShadow(model, true));
              });
            });
          } else {
            var d = dimension(args || (fn === 'blur' ? '0px' : fn === 'hue-rotate' ? '0deg' : '100%'));
            if (!d) return locked();
            var unit = fn === 'blur' ? 'px' : fn === 'hue-rotate' ? 'deg' : '%';
            var factor = !d.unit && unit === '%' ? 100 : 1;
            if (d.unit && d.unit !== unit) unit = d.unit;
            var max = fn === 'blur' ? 50 : fn === 'hue-rotate' ? ui.turns[unit] || 360 : /^(brightness|contrast|saturate)$/.test(fn) ? 300 : 100;
            numberControl(card, fn, d.value * factor, unit, 0, max, function(v, live, selected) {
              update(factor === 100 ? String(v / 100) : v + (selected || unit), live);
            });
          }
        } else {
          var values = individual ? words(args) : parts(args);
          if (/^matrix(3d)?$/.test(fn)) {
            locked();
            if (!item.off) button(card, 'Decompose', 'Check equivalent functions', 'transform-decompose', function() {
              decompose(i, card);
            });
            return;
          }
          if (!Object.keys(transforms).some(function(k) { return k.toLowerCase() === fn; }) ||
              !values || !values.length || values.length > 4) return locked();
          var fields = row(card);
          var angleIndex = values.length - 1;
          if (individual && fn === 'rotate') {
            if (values.length > 1 && /(?:deg|rad|turn)$/i.test(values[0])) angleIndex = 0;
            if (values.length < 3) {
              var axis = values.length === 1 ? 'z' : values[1-angleIndex].toLowerCase();
              if (!/^[xyz]$/.test(axis)) return locked();
              fields.appendChild(ui.segmented(['x','y','z'], axis, function(a) { update(a + ' ' + values[angleIndex]); }));
            }
          }
          if (!values.every(function(v) { return dimension(v) || (individual && fn === 'rotate' && /^[xyz]$/i.test(v)); })) return locked();
          values.forEach(function(v, index) {
            var dim = dimension(v);
            if (!dim) return;
            var rotation = /^rotate/.test(fn) && index === angleIndex;
            var angle = rotation || /^skew/.test(fn);
            var unit = dim.unit || (angle ? 'deg' : /^(translate|perspective)/.test(fn) ? 'px' : '');
            var range = angle ? ui.turns[unit] || 360 : /^scale/.test(fn) ? 5 : fn === 'perspective' ? 2000 : 200;
            var label = rotation ? 'angle' : fn === 'perspective' ? 'distance' :
              /[xyz]$/.test(fn) ? fn.slice(-1) : 'xyz'[angleIndex === 0 && index ? index-1 : index];
            numberControl(fields, label, dim.value, unit, fn === 'perspective' ? 0 : -range, range, function(n, live, selected) {
              if (fn === 'perspective' && n < 0) return invalid();
              var next = values.slice();
              next[index] = n + (selected || unit);
              update(next.join(individual ? ' ' : ', '), live);
            });
          });
          if (individual && /^(translate|scale)$/.test(fn) && values.length < 3) {
            button(card, '+ Z', 'Set Z separately', 'transform-z', function() {
              update([values[0], values[1] || (fn === 'scale' ? values[0] : '0px'), fn === 'scale' ? '1' : '0px'].join(' '));
            });
          }
          if (values.length === 1 && /^(translate|scale|skew)$/.test(fn)) {
            button(card, '+ Y', 'Set Y separately', 'transform-y', function() {
              update(values[0] + (individual ? ' ' : ', ') + (fn === 'scale' ? values[0] : '0'));
            });
          }
        }
      });
    }
    function invalid() {
      restore();
      notice.textContent = 'Check the value and its unit.';
      render();
    }
    function numberControl(parent, key, value, unit, min, max, change) {
      var units = ui.turns[unit] ? Object.keys(ui.turns) : /^(px|rem|em|vw|vh)$/.test(unit) ? ['px', 'rem', 'em', 'vw', 'vh'] : null;
      var wrap = parent.appendChild(ui.sliderField({
        caption: kind === 'transform' ? key : '', units: units,
        onUnit: function(u) {
          if (u !== unit) change(ui.convertUnit(value, unit, u, prop), false, u);
        },
        label: key, value: value, unit: unit, min: min, max: max, step: max < 10 ? 0.01 : 0.1,
        onInput: function(v) { change(Number(v), true); }
      }));
      var slider = wrap.slider, num = wrap.field.input;
      slider.setAttribute('data-' + kind + '-slider', key);
      num.setAttribute('data-effect-field', key);
      num.setAttribute('data-' + kind + '-field', key);
      if (kind === 'filter') { num.min = min; num.max = max; }
      num.onchange = function() {
        if (!num.value || !isFinite(Number(num.value))) return invalid();
        change(kind === 'filter' ? Math.max(min, Math.min(max, Number(num.value))) : Number(num.value));
      };
      num.onkeydown = function(e) { if (e.key === 'Enter') num.blur(); };
      slider.onchange = function() { change(Number(slider.value)); };
      slider.onpointercancel = function() { restore(); render(); };
    }

    function renderMotion() {
      var anim = prop === 'animation', primary = anim ? 'name' : 'property';
      var page = host.boardMotion ? host.boardMotion() : pageMotion(el);
      var bar = tools;
      button(bar, 'Preview', 'Preview ' + prop, 'motion-preview', function() {
        restore();
        notice.textContent = '';
        if (anim) {
          var restoreName = preview(el, 'animation-name', 'none');
          // Force a style flush between removal and restoration.
          getComputedStyle(el).getPropertyValue('animation-name');
          restoreName();
        } else {
          var css = scope === 'inline' && host.hoverCss(el, ':hover');
          if (!css && !(scope === 'inline' && host.hasHover(el))) {
            notice.textContent = 'nothing to transition between';
            return;
          }
          var sheet = document.createElement('style');
          sheet.setAttribute('data-devtool', '');
          sheet.textContent = css || '';
          var scoped = document.getElementById('__devtool_scoped_edits');
          if (scoped) scoped.parentNode.insertBefore(sheet, scoped);
          else document.head.appendChild(sheet);
          var attr = host.forceAttribute, before = el.getAttribute(attr);
          el.setAttribute(attr, 'hover');
          var duration = 0;
          items.forEach(function(item) {
            duration = Math.max(duration, millis(item.fields.duration) + millis(item.fields.delay));
          });
          var timer = window.setTimeout(function() { restore(); }, Math.max(300, Math.min(2147483647, duration)));
          restoreReplay = function() {
            window.clearTimeout(timer);
            if (before === null) el.removeAttribute(attr);
            else el.setAttribute(attr, before);
            sheet.remove();
          };
        }
      });
      button(bar, '+ Add', 'Add ' + prop, 'motion-add', function() {
        var layer = motionLayer(prop, anim ? 'none 1s' : 'opacity 200ms');
        var next = items.slice();
        if (next.length === 1 && !next[0].off && next[0].fields[primary] === 'none') next = [];
        if (longhands) {
          Object.keys(longhands).forEach(function(key) {
            if (key !== primary) layer.fields[key] = longhands[key][next.length % longhands[key].length];
          });
          if (anim) layer.fields.name = page.names[1] || 'none';
        }
        layer.id = activeEffectId = 'effect-' + (++seq);
        write(next.concat([layer]), false, primary);
      });
      if (page.reduced) node(body, 'div', 'A prefers-reduced-motion: reduce rule matches this element.');
      body.appendChild(ui.caption(longhands ? 'Editing individual longhands' : 'Editing the ' + prop + ' shorthand'));
      var suggestions = node(body, 'datalist');
      suggestions.id = 'motion-properties-' + (++seq);
      ['all', 'opacity', 'transform', 'color', 'background-color', 'box-shadow', 'filter',
        'border-color', 'width', 'height', 'padding', 'margin'].forEach(function(v) {
        node(suggestions, 'option').value = v;
      });
      items.forEach(function(item, i) {
        var card = cardFor(item, i, item.fields[primary] + ' · ' + item.fields.duration + ' ' + item.fields['timing-function'], false, primary), line = row(card);
        function set(key, value, live) {
          if (!validMotionField(key, value)) return invalid();
          var next = copy(items);
          next[i].fields[key] = value;
          if (!longhands) {
            var tokens = item.tokens.slice();
            if (own(item.positions, key)) tokens[item.positions[key]] = value;
            else {
              if (key === 'delay' && !own(item.positions, 'duration')) tokens.push('0s');
              tokens.push(value);
            }
            var updated = motionLayer(prop, tokens.join(' '));
            if (!updated || Object.keys(item.fields).some(function(k) {
              return updated.fields[k] !== next[i].fields[k];
            })) return invalid();
            updated.gap = item.gap;
            next[i] = updated;
          }
          write(next, live, key);
        }
        var first = field(line, primary, item.fields[primary], anim ? page.names : null, function(v) { set(primary, v); });
        if (anim && !item.off && first.value !== 'none') {
          button(card, 'Edit keyframes', 'Edit keyframes', 'edit-keyframes', function() {
            close(false);
            host.openKeyframes(anchor, first.value);
          });
        }
        if (!anim) first.setAttribute('list', suggestions.id);
        var times = row(card);
        ['duration', 'delay'].forEach(function(key) {
          field(times, key, item.fields[key], null, function(v) { set(key, v); });
        });
        if (anim) {
          var extras = row(card);
          ['iteration-count', 'direction', 'fill-mode', 'play-state'].forEach(function(key) {
            field(extras, key, item.fields[key], choices[key], function(v) { set(key, v); });
          });
        }
        var timing = item.fields['timing-function'];
        var cubic = /^cubic-bezier\((.*)\)$/.exec(timing);
        var custom = {
          'cubic-bezier': 'cubic-bezier(0.25, 0.1, 0.25, 1)',
          steps: 'steps(2, end)',
          'linear()': 'linear(0, 1)'
        };
        var mode = cubic ? 'cubic-bezier' : /^steps\(/.test(timing) ? 'steps' :
          /^linear\(/.test(timing) ? 'linear()' : timing;
        function setTiming(v, live) { set('timing-function', v, live); }
        var select = field(card, 'timing', mode, presets.concat(Object.keys(custom)), function(v) {
          setTiming(custom[v] || v);
        });
        Object.keys(custom).forEach(function(key, index) {
          select.options[presets.length + index].textContent = key + '…';
        });
        if (cubic) drawCurve(card, cubic[1].split(',').map(Number), setTiming, function(fn) { cancelDrag = fn; }, invalid);
        else if (presets.indexOf(mode) < 0) field(card, 'timing-function', timing, null, setTiming);
      });
    }

    try {
      if (!read()) return;
    } catch (err) {
      console.error('[StyleEditor] Cannot open ' + prop, err);
      return fail();
    }
    release = host.watchMenu(close, refresh);
    pop._closeMenu = function() { close(true); };
    anchor.setAttribute('aria-expanded', 'true');
    panel.appendChild(pop);
    host.placeMenu(anchor, pop, panel);
    document.addEventListener('mousedown', outside, true);
    if (stack) stack.push(stackId, escape);
    else document.addEventListener('keydown', escape, true);
  }

  function dimension(text) {
    var m = /^([+-]?(?:\d*\.)?\d+)([a-z%]*)$/i.exec(text);
    return m && { value: Number(m[1]), unit: m[2] };
  }
  function validColor(text) {
    var style = document.createElement('div').style;
    style.color = text;
    return !!style.color;
  }
  function clamp(n) { return Math.max(0, Math.min(1, n)); }
  function millis(v) { return parseFloat(v) * (/ms$/i.test(v) ? 1 : 1000) || 0; }
  function validMotionField(key, v) {
    var list = parts(v), tokens = words(v);
    if (!list || list.length !== 1 || !tokens || tokens.length !== 1) return false;
    if (key === 'duration' || key === 'delay') return /^-?(?:\d*\.)?\d+m?s$/i.test(v) && (key === 'delay' || parseFloat(v) >= 0);
    if (key === 'iteration-count') return /^(infinite|(?:\d*\.)?\d+)$/.test(v);
    if (key === 'timing-function') return presets.indexOf(v) >= 0 || /^(linear|steps|cubic-bezier)\(.+\)$/.test(v);
    return true;
  }
  function pageMotion(el) {
    var page = { names: ['none'], reduced: false };
    function visit(rules, reduce) {
      for (var i = 0; i < rules.length; i++) {
        var rule = rules[i];
        if (rule.type === 7 && page.names.indexOf(rule.name) < 0) page.names.push(rule.name);
        if (rule.cssRules && rule.cssRules.length) {
          var condition = rule.conditionText || '';
          var matches = /prefers-reduced-motion\s*:\s*reduce/i.test(condition) &&
            window.matchMedia && window.matchMedia(condition).matches;
          visit(rule.cssRules, reduce || matches);
        }
        if (reduce && rule.selectorText) {
          try { if (el.matches(rule.selectorText)) page.reduced = true; } catch (e) { /* unsupported selector */ }
        }
      }
    }
    for (var i = 0; i < document.styleSheets.length; i++) {
      try { visit(document.styleSheets[i].cssRules, false); } catch (e) { /* unreadable sheet */ }
    }
    return page;
  }
  return { drawCurve: drawCurve, open: open, parse: parse, serialise: serialise };
});
