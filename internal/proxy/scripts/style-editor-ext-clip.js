// Basic shapes use authored dimensions throughout. Only the overlay uses pixels.
window.__devtool_style_editor_ext_register('clip', function(host) {
  'use strict';
  var ui = host.ui;
  var boxes = ['border-box', 'padding-box', 'content-box', 'margin-box', 'fill-box', 'stroke-box', 'view-box'];
  var mask = {
    check: checkSelection,
    types: ['Linear', 'Radial'],
    hint: 'In alpha mode, opaque stops reveal the element and transparent stops hide it.',
    notice: 'Read-only mask. Only linear and radial gradients can be edited here.',
    parse: function(text) {
      var image = host.css.parseBackgroundImage(text);
      return image && image.layers.every(function(l) {
        return l.kind === 'gradient' && /^(linear|radial)$/.test(l.type);
      }) ? image : null;
    },
    alphaField: function(parent, color, change) {
      // Do not flatten tokens or colour spaces we cannot represent.
      var rgba = host.parseColor(color);
      if (!rgba || /^hsla?\(/i.test(color)) return;
      var initial = Math.round(rgba.a * 1000) / 10;
      parent.appendChild(ui.caption('Alpha'));
      var wrap = parent.appendChild(ui.sliderField({
        label: 'Stop alpha', value: initial, min: 0, max: 100, step: 0.1, unit: '%'
      }));
      wrap.style.flex = 'none';
      var field = wrap.field.input;
      function apply() {
        var n = Number(field.value);
        if (!field.value || !isFinite(n) || n < 0 || n > 100) {
          field.value = initial;
          field.setCustomValidity('Enter an alpha between 0 and 100.');
          field.reportValidity();
          return;
        }
        if (n !== initial) change(host.formatColor(rgba.r, rgba.g, rgba.b, n / 100));
      }
      field.oninput = function() { field.setCustomValidity(''); };
      field.onkeydown = function(e) { if (e.key === 'Enter') field.blur(); };
      field.onchange = wrap.slider.onchange = apply;
    },
    create: function() {
      return mask.parse('linear-gradient(180deg, white, transparent)').layers[0];
    }
  };

  function copy(m) { return JSON.parse(JSON.stringify(m)); }
  function unit(v) { return (v.match(/[a-z%]+$/i) || [''])[0]; }
  function length(v) {
    return /^[+-]?(?:\d*\.)?\d+(?:%|px|em|rem|vw|vh|vmin|vmax|cm|mm|in|pt|pc|q)?$/.test(v) &&
      isFinite(parseFloat(v)) && (unit(v) || !parseFloat(v));
  }
  function side(v) { return /^(closest|farthest)-side$/.test(v); }
  function quad(a) { return [a[0], a[1] || a[0], a[2] || a[0], a[3] || a[1] || a[0]]; }
  function axis(v, start, end) {
    return !v || v === 'center' ? '50%' : v === start ? '0%' : v === end ? '100%' : v;
  }
  function parse(text) {
    text = String(text || '').trim().toLowerCase();
    var m = { type: 'none', box: '', coords: [], rule: '', round: '' };
    if (!text || text === 'none') return m;
    var items = host.groups(host.css.tokenize(text));
    if (!items || !items.length || items.length > 2) return null;
    var parts = items.map(function(t) { return text.slice(t.start, t.end); });
    if (parts.length === 2) {
      m.boxFirst = boxes.indexOf(parts[0]) >= 0;
      m.box = parts.splice(m.boxFirst ? 0 : 1, 1)[0];
      if (boxes.indexOf(m.box) < 0) return null;
    }
    var fn = /^(polygon|inset|circle|ellipse)\(([^()]*)\)$/.exec(parts[0]);
    if (!fn) return null;
    m.type = fn[1];
    var args = fn[2].trim(), a = args.split(/\s+/);
    if (m.type === 'polygon') {
      var points = args.split(/\s*,\s*/);
      if (/^(evenodd|nonzero)$/.test(points[0])) m.rule = points.shift();
      if (points.length < 3) return null;
      for (var i = 0; i < points.length; i++) {
        var pair = points[i].split(/\s+/);
        if (pair.length !== 2) return null;
        m.coords.push(pair[0], pair[1]);
      }
    } else if (m.type === 'inset') {
      if (a.indexOf('round') >= 0) {
        var radius = a.splice(a.indexOf('round'));
        if (radius.length !== 2 || !length(radius[1]) || parseFloat(radius[1]) < 0) return null;
        m.round = radius[1];
      }
      if (!a.length || a.length > 4) return null;
      m.coords = quad(a);
      m.count = a.length;
    } else {
      if (!args) a = [];
      var at = a.indexOf('at');
      var pos = at < 0 ? [] : a.splice(at).slice(1);
      if (at >= 0 && (!pos.length || pos.length > 2)) return null;
      if (!a.length) {
        m.implicitRadius = true;
        a = m.type === 'circle' ? ['closest-side'] : ['closest-side', 'closest-side'];
      }
      if (a.length !== (m.type === 'circle' ? 1 : 2) || a.some(function(r) { return parseFloat(r) < 0; })) return null;
      m.position = pos.join(' ');
      if (/^(top|bottom)$/.test(pos[0]) || /^(left|right)$/.test(pos[1])) pos = [pos[1], pos[0]];
      m.coords = [axis(pos[0], 'left', 'right'), axis(pos[1], 'top', 'bottom')].concat(a);
    }
    return m.coords.every(function(v, i) {
      return length(v) || (i >= 2 && /^(circle|ellipse)$/.test(m.type) && side(v));
    }) ? m : null;
  }

  function serialise(m) {
    if (m.type === 'none') return 'none';
    var a = m.coords, args;
    if (m.type === 'polygon') {
      var pts = m.rule ? [m.rule] : [];
      for (var i = 0; i < a.length; i += 2) pts.push(a[i] + ' ' + a[i + 1]);
      args = pts.join(', ');
    } else if (m.type === 'inset') {
      args = a.slice(0, m.count).join(' ') + (m.round ? ' round ' + m.round : '');
    } else {
      args = m.implicitRadius ? '' : a.slice(2).join(' ');
      if (m.position) args += (args ? ' ' : '') + 'at ' + m.position;
    }
    var shape = m.type + '(' + args + ')';
    return m.boxFirst ? m.box + ' ' + shape : shape + (m.box ? ' ' + m.box : '');
  }

  function set(m, index, value) {
    m.coords[index] = value;
    if (m.type === 'inset') m.count = 4;
    if (index >= 2) m.implicitRadius = false;
    if (/^(circle|ellipse)$/.test(m.type) && index < 2) m.position = m.coords.slice(0, 2).join(' ');
  }
  // CSSOM compresses quads and drops explicit defaults.
  function canonical(m) {
    function dim(v) { return side(v) ? v : parseFloat(v) + (unit(v) || 'px'); }
    return [m.type, m.box || 'border-box', m.rule || 'nonzero', dim(m.round || '0')].concat(m.coords.map(dim)).join(' ');
  }
  var guard = {
    parse: parse, serialise: serialise,
    equals: function(a, b) { return canonical(a) === canonical(b); },
    pickSentinel: function(c) { return /^inset\(/.test(c) ? 'none' : 'inset(1px)'; },
    rejectNotice: 'The browser rejected this clip path.'
  };

  // A structured edit fans out to every selected element. Refuse the entire
  // operation before the first commit if any target cannot show the result.
  function checkSelection(prop, model, out, options) {
    var targets = host.selection(), result;
    if (!targets.length) targets = [host.selectedElement()];
    for (var i = 0; i < targets.length; i++) {
      if (!host.visualTarget(targets[i]).getClientRects().length) {
        return { ok: false, notice: 'A selected element is no longer rendered.' };
      }
      result = host.emitGuard(targets[i], prop, model, out, options);
      if (!result.ok) return result;
    }
    return result;
  }
  function copyToSelection(prop, gradientOptions, change) {
    var options = guard;
    if (prop === 'mask-image') {
      options = gradientOptions;
      options.parse = mask.parse;
    }
    var current = host.openGuard(host.selectedElement(), prop, options);
    if (!current.ok) return current;
    var out = options.serialise(current.parsed);
    var checked = checkSelection(prop, current.parsed, out, options);
    if (checked.ok) change(out, { commitStep: true });
    return checked;
  }

  function bounds(el, box) {
    var r = el.getBoundingClientRect(), css = getComputedStyle(el);
    function edge(side) {
      function px(prop) { return parseFloat(css.getPropertyValue(prop)) || 0; }
      if (box === 'margin-box') return -px('margin-' + side);
      if (!/^(padding|content|fill)-box$/.test(box)) return 0;
      var style = css.getPropertyValue('border-' + side + '-style');
      var border = /^(none|hidden)$/.test(style) ? 0 : px('border-' + side + '-width');
      return border + (box === 'padding-box' ? 0 : px('padding-' + side));
    }
    var l = edge('left'), t = edge('top');
    return { x: r.left + l, y: r.top + t, w: r.width - l - edge('right'), h: r.height - t - edge('bottom'),
      em: parseFloat(css.fontSize) || 16, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 };
  }
  function scale(u, size, b) {
    var w = window.innerWidth / 100, h = window.innerHeight / 100;
    return { '%': size / 100, em: b.em, rem: b.rem, vw: w, vh: h, vmin: Math.min(w, h), vmax: Math.max(w, h),
      cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, pt: 96 / 72, pc: 16, 'in': 96 }[u] || 1;
  }
  function size(m, i, b) {
    if (m.type === 'circle' && i === 2) return Math.sqrt((b.w * b.w + b.h * b.h) / 2);
    return (i + (m.type === 'inset' ? 1 : 0)) % 2 ? b.h : b.w;
  }
  function pixels(m, b) {
    var p = [];
    m.coords.forEach(function(v, i) {
      if (!side(v)) {
        p.push(parseFloat(v) * scale(unit(v), size(m, i, b), b));
        return;
      }
      var x = [Math.abs(p[0]), Math.abs(b.w - p[0])], y = [Math.abs(p[1]), Math.abs(b.h - p[1])];
      var distances = m.type === 'circle' ? x.concat(y) : i === 2 ? x : y;
      p.push((v === 'closest-side' ? Math.min : Math.max).apply(null, distances));
    });
    return p;
  }
  function snapped(px, u, extent, b) {
    if (u === '%') return Math.round(px * 100 / extent) + '%';
    return Number((Math.round(px) / scale(u, extent, b)).toFixed(5)) + (u || 'px');
  }
  function drag(m, indices, dx, dy, b) {
    var next = copy(m), p = pixels(m, b);
    indices.forEach(function(i) {
      var inset = m.type === 'inset';
      var delta = (i + (inset ? 1 : 0)) % 2 ? dy : dx;
      if (!delta) return;
      var n = p[i] + (inset && (i === 1 || i === 2) ? -delta : delta);
      if (i >= 2 && /^(ellipse|circle)$/.test(m.type)) n = Math.max(0, n);
      set(next, i, snapped(n, side(m.coords[i]) ? 'px' : unit(m.coords[i]), size(m, i, b), b));
    });
    return next;
  }

  var presets = {
    Triangle: 'polygon(50% 0%, 100% 100%, 0% 100%)',
    Hexagon: 'polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)',
    Star: 'polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 93%, 50% 71%, 21% 93%, 32% 57%, 2% 35%, 39% 35%)',
    Chevron: 'polygon(0% 0%, 70% 0%, 100% 50%, 70% 100%, 0% 100%, 30% 50%)',
    'Rounded inset': 'inset(5% round 10%)',
    Circle: 'circle(40% at 50% 50%)', Ellipse: 'ellipse(45% 35% at 50% 50%)'
  };
  function preset(name, m, b) {
    var next = parse(presets[name]);
    next.box = m.box;
    var p = pixels(next, b);
    if (m.type === 'none') return next;
    function axisUnit(vertical) {
      var index = (m.type === 'inset' ? 1 : 0) ^ Number(vertical);
      if (!m.coords.length) return '%';
      if (/^(circle|ellipse)$/.test(m.type) && !side(m.coords[2])) {
        return unit(m.coords[2 + index] || m.coords[2]) || 'px';
      }
      return unit(m.coords[index]) || unit(m.coords[0]) || 'px';
    }
    p.forEach(function(v, i) {
      set(next, i, snapped(v, axisUnit((i + (next.type === 'inset' ? 1 : 0)) % 2), size(next, i, b), b));
    });
    if (next.round) next.round = snapped(b.w / 10, unit(m.round) || axisUnit(false), b.w, b);
    return next;
  }

  function open(kind, prop, anchor, input, onChange, fallback) {
    var el = host.selectedElement(), panel = host.panel(), scope = host.scopeLabel();
    var result = host.openGuard(el, prop, guard);
    if (!result.ok) {
      input.setCommittedValue(host.readValue(el, prop));
      return fallback(result.reason === 'unparseable' ? 'Read-only clip path. This shape or coordinate syntax is unsupported.' : result.notice);
    }
    var model = result.parsed, cancel, release;
    var stack = window.__devtoolOverlayStack, id = 'style-editor-clip';
    var pop = document.createElement('div');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Clip path editor');
    pop.setAttribute('data-clip-editor', '');
    var tools = ui.popover(pop, prop, close);
    var notice = pop.appendChild(ui.caption(result.notice || ''));
    notice.setAttribute('role', 'status');
    var body = ui.body(pop);
    var layer = document.createElement('div');
    layer.setAttribute('data-clip-overlay', '');
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:' + host.overlayZ;
    var observer;
    function box() { return bounds(host.visualTarget(el), model.box); }
    function close(focus) {
      if (cancel) cancel();
      if (observer) observer.disconnect();
      window.removeEventListener('resize', redraw);
      document.removeEventListener('scroll', redraw, true);
      document.removeEventListener('mousedown', outside, true);
      if (stack) stack.pop(id);
      else document.removeEventListener('keydown', escape, true);
      anchor.setAttribute('aria-expanded', 'false');
      restoreHandles();
      layer.remove();
      pop.remove();
      release();
      if (focus) anchor.focus();
    }
    function outside(e) {
      var path = e.composedPath ? e.composedPath() : [e.target];
      if (!cancel && path.indexOf(pop) < 0 && path.indexOf(anchor) < 0 && path.indexOf(layer) < 0) close(false);
    }
    function escape(e) {
      if (e && e.key !== 'Escape') return;
      if (e) e.stopImmediatePropagation();
      if (!cancel) return close(true);
      cancel();
      if (stack) stack.push(id, escape);
    }
    function refresh(property) {
      if (property && property !== prop) return;
      if (cancel) cancel();
      var current = host.openGuard(el, prop, guard);
      if (!current.ok) {
        close(false);
        return fallback(current.notice);
      }
      model = current.parsed;
      render();
    }
    function check(next) {
      var checked = checkSelection(prop, next, serialise(next), guard);
      notice.textContent = checked.notice || '';
      return checked.ok;
    }
    function commit(next) {
      if (!check(next)) return render();
      var value = serialise(next);
      if (canonical(next) !== canonical(model)) {
        model = next;
        onChange(value, { commitStep: true });
      }
      render();
    }
    function startDrag(e, indices) {
      if (e.button !== 0 || cancel) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.focus();
      var b = box(), target = host.visualTarget(el), next, pointer = e.pointerId;
      var scoped = scope !== 'inline';
      var before = scoped ? host.getScoped(el, scope, prop) : target.style.getPropertyValue(prop);
      var priority = target.style.getPropertyPriority(prop);
      function write(value, prio) {
        if (scoped) host.setScoped(el, scope, prop, value);
        else target.style.setProperty(prop, value, prio || '');
      }
      function restore() {
        if (next) write(before, priority);
        next = null;
        input.setCommittedValue(serialise(model));
      }
      function move(ev) {
        if (ev.pointerId !== pointer) return;
        restore();
        var candidate = drag(model, indices, ev.clientX - e.clientX, ev.clientY - e.clientY, b);
        if (check(candidate)) {
          next = candidate;
          write(serialise(next));
          input.setCommittedValue(serialise(next));
        }
        draw(next || model);
      }
      function up(ev) {
        if (ev.pointerId !== pointer) return;
        var final = next;
        cancel();
        if (final) commit(final);
      }
      cancel = function() {
        document.removeEventListener('pointermove', move, true);
        document.removeEventListener('pointerup', up, true);
        document.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('blur', cancel);
        cancel = null;
        restore();
        redraw();
      };
      document.addEventListener('pointermove', move, true);
      document.addEventListener('pointerup', up, true);
      document.addEventListener('pointercancel', cancel, true);
      window.addEventListener('blur', cancel);
    }
    function remove(i) {
      if (model.coords.length <= 6) {
        notice.textContent = 'A polygon needs at least three points.';
        return;
      }
      var next = copy(model);
      next.coords.splice(i, 2);
      commit(next);
    }
    function insert(i, x, y) {
      var next = copy(model), b = box();
      next.coords.splice(i + 2, 0, snapped(x, unit(model.coords[i]), b.w, b),
        snapped(y, unit(model.coords[i + 1]), b.h, b));
      commit(next);
    }
    function redraw() { if (!cancel) draw(model); }
    function draw(m) {
      var b = box(), p = pixels(m, b), c = host.TOKENS.colors.primary;
      var focused = layer.getRootNode().activeElement;
      var key = focused && focused.getAttribute('data-clip-handle');
      layer.textContent = '';
      if (m.type === 'none' || b.w <= 0 || b.h <= 0) return;
      function svg(parent, tag, attrs) {
        var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        Object.keys(attrs).forEach(function(k) { node.setAttribute(k, attrs[k]); });
        return parent.appendChild(node);
      }
      var outline = svg(layer, 'svg', { width: b.w, height: b.h, fill: 'none', stroke: c, 'stroke-width': 2 });
      outline.style.cssText = 'position:absolute;overflow:visible;filter:drop-shadow(0 0 1px white);left:' + b.x + 'px;top:' + b.y + 'px';
      function handle(name, x, y, indices) {
        var h = layer.appendChild(ui.button(''));
        h.setAttribute('data-clip-handle', name);
        h.setAttribute('aria-label', name);
        h.title = name;
        h.style.cssText = 'position:absolute;pointer-events:auto;cursor:move;touch-action:none;padding:0;width:24px;height:24px;' +
          'border:5px solid transparent;border-radius:50%;background:radial-gradient(white 35%,' + c + ' 40%) padding-box;' +
          'box-sizing:border-box;left:' + (b.x + x - 12) + 'px;top:' + (b.y + y - 12) + 'px';
        h.onpointerdown = function(e) { startDrag(e, indices); };
        h.onkeydown = function(e) {
          if (m.type === 'polygon' && e.key === 'Delete') {
            e.stopPropagation();
            e.preventDefault();
            remove(indices[0]);
          }
        };
        if (key === name) h.focus({ preventScroll: true });
      }
      if (m.type === 'polygon') {
        p.forEach(function(x, i) {
          if (i % 2) return;
          var y = p[i + 1], j = (i + 2) % p.length;
          var edge = { x1: x, y1: y, x2: p[j], y2: p[j + 1] };
          svg(outline, 'line', edge);
          edge.stroke = 'transparent';
          edge['stroke-width'] = 24;
          var hit = svg(outline, 'line', edge);
          hit.setAttribute('data-clip-edge', i / 2);
          hit.style.cssText = 'pointer-events:stroke;cursor:copy';
          hit.onclick = function(e) {
            if (e.altKey) insert(i, e.clientX - b.x, e.clientY - b.y);
          };
          handle('Point ' + (i / 2 + 1), x, y, [i, i + 1]);
        });
      } else if (m.type === 'inset') {
        var w = b.w - p[1] - p[3], h = b.h - p[0] - p[2];
        var radius = m.round || '0';
        svg(outline, 'rect', { x: p[3], y: p[0], width: Math.max(0, w), height: Math.max(0, h),
          rx: parseFloat(radius) * scale(unit(radius), w, b), ry: parseFloat(radius) * scale(unit(radius), h, b) });
        handle('Top', p[3] + w / 2, p[0], [0]);
        handle('Right', b.w - p[1], p[0] + h / 2, [1]);
        handle('Bottom', p[3] + w / 2, b.h - p[2], [2]);
        handle('Left', p[3], p[0] + h / 2, [3]);
      } else {
        svg(outline, 'ellipse', { cx: p[0], cy: p[1], rx: p[2], ry: m.type === 'circle' ? p[2] : p[3] });
        handle('Centre', p[0], p[1], [0, 1]);
        handle('Radius X', p[0] + p[2], p[1], [2]);
        if (m.type === 'ellipse') handle('Radius Y', p[0], p[1] + p[3], [3]);
      }
    }

    function button(parent, label, action) {
      var btn = parent.appendChild(ui.button(label));
      btn.onclick = action;
      return btn;
    }
    function field(parent, name, index) {
      var label = parent.appendChild(document.createElement('label'));
      label.style.cssText = ui.stack + 'flex:1;gap:2px';
      label.appendChild(ui.caption(name));
      var value = index === 'round' ? model.round || '0px' : model.coords[index];
      var f = label.appendChild(ui.field({ label: name, text: true, value: value }));
      f.style.flex = 'none';
      f.input.setAttribute('data-clip-field', name);
      f.input.onkeydown = function(e) { if (e.key === 'Enter') f.input.blur(); };
      f.input.onchange = function() {
        var v = f.input.value.trim();
        if (!length(v) && !(side(v) && index >= 2 && /^(circle|ellipse)$/.test(model.type))) {
          notice.textContent = 'Enter a length with a unit or a percentage.';
          f.input.value = value;
          return;
        }
        var next = copy(model);
        if (index === 'round') next.round = v;
        else set(next, index, v);
        commit(next);
      };
    }
    function render() {
      if (!anchor.isConnected) {
        var current = panel.querySelector('[data-clip-button]');
        if (!current) return close(false);
        anchor = current;
        input = anchor.cssInput;
        anchor.setAttribute('aria-expanded', 'true');
      }
      input.setCommittedValue(serialise(model));
      anchor.refreshSummary();
      body.textContent = '';
      tools.textContent = '';
      var select = tools.appendChild(document.createElement('select'));
      select.style.cssText = ui.control + 'height:24px;flex:1';
      select.setAttribute('aria-label', 'Reference box');
      boxes.forEach(function(v) { select.appendChild(new Option(v, v)); });
      select.value = model.box || 'border-box';
      select.disabled = model.type === 'none';
      select.onchange = function() {
        var next = copy(model);
        next.box = select.value;
        commit(next);
      };
      button(tools, 'Clear', function() { commit(parse('none')); }).disabled = select.disabled;
      function row() {
        var line = body.appendChild(document.createElement('div'));
        line.style.cssText = ui.row + 'flex-wrap:wrap';
        return line;
      }
      body.appendChild(ui.caption('Choose a shape'));
      var choices = row();
      Object.keys(presets).forEach(function(name) {
        button(choices, name, function() {
          var b = box();
          if (model.type !== 'none' && (b.w <= 0 || b.h <= 0)) {
            notice.textContent = 'Choose a reference box with a positive width and height.';
            return;
          }
          commit(preset(name, model, b));
        }).setAttribute('data-clip-preset', name);
      });
      if (model.type === 'polygon') {
        body.appendChild(ui.caption('Drag points on the page. Alt-click an edge to insert a point. Delete removes the focused point.'));
        body.appendChild(ui.segmented(['nonzero', 'evenodd'], model.rule || 'nonzero', function(rule) {
          var next = copy(model);
          next.rule = rule;
          commit(next);
        }));
        model.coords.forEach(function(v, i) {
          if (i % 2) return;
          var line = row(), n = i / 2 + 1;
          field(line, 'X' + n, i);
          field(line, 'Y' + n, i + 1);
          button(line, '+', function() {
            var p = pixels(model, box()), j = (i + 2) % p.length;
            insert(i, (p[i] + p[j]) / 2, (p[i + 1] + p[j + 1]) / 2);
          }).setAttribute('aria-label', 'Add point after ' + n);
          var minus = button(line, '−', function() { remove(i); });
          minus.setAttribute('aria-label', 'Remove point ' + n);
          minus.disabled = model.coords.length === 6;
        });
      } else if (model.type !== 'none') {
        var names = model.type === 'inset' ? ['Top', 'Right', 'Bottom', 'Left'] : ['Centre X', 'Centre Y', 'Radius X', 'Radius Y'];
        var line;
        model.coords.forEach(function(v, i) {
          if (!(i % 2)) line = row();
          field(line, names[i], i);
        });
        if (model.type === 'inset') field(row(), 'Round', 'round');
      }
      redraw();
      host.placeMenu(anchor, pop, panel);
    }

    release = host.watchMenu(close, refresh);
    var restoreHandles = host.claimHandles(el);
    pop._closeMenu = function() { close(true); };
    anchor.setAttribute('aria-expanded', 'true');
    panel.appendChild(pop);
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(layer);
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('scroll', redraw, true);
    window.addEventListener('resize', redraw);
    if (window.ResizeObserver) {
      observer = new ResizeObserver(redraw);
      observer.observe(host.visualTarget(el));
    }
    if (stack) stack.push(id, escape);
    else document.addEventListener('keydown', escape, true);
    render();
  }

  return { open: open, copyToSelection: copyToSelection, parse: parse, serialise: serialise, drag: drag, mask: mask };
});
