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
    scale: '1, 1', scaleX: '1', scaleY: '1', skew: '0deg, 0deg', skewX: '0deg', skewY: '0deg'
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
  var sentinels = {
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
    } else if (/^(transition-|animation-)/.test(prop) || prop === 'transform-origin') {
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
      parse: function(text) { return parse(prop, text); },
      serialise: function(model) { return serialise(prop, model); },
      equals: function(a, b) {
        var css = canonical(a);
        return !!css && css === canonical(b);
      },
      rejectNotice: 'The browser rejected this value.',
      pickSentinel: function(c) {
        var probe = sentinels[key];
        if (c !== probe) return probe;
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
  var control = 'box-sizing:border-box;min-width:0;max-width:100%;font:inherit;color:inherit;background:' +
    colors.surface + ';border:1px solid ' + colors.border + ';border-radius:4px;padding:4px';
  function row(parent) {
    return node(parent, 'div', '', 'display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin:4px 0');
  }
  function button(parent, text, title, attr, fn) {
    var b = node(parent, 'button', text, control + ';cursor:pointer');
    b.type = 'button';
    b.title = title;
    if (/-(up|down|remove)$/.test(attr)) host.styleIconButton(b);
    b.setAttribute('aria-label', title);
    b.setAttribute('data-' + attr, '');
    b.onclick = fn;
    return b;
  }
  function field(parent, key, value, options, change) {
    var label = node(parent, 'label', '', 'display:flex;flex:1 1 90px;flex-direction:column;gap:2px;min-width:0');
    node(label, 'span', key, 'font-size:11px;color:' + colors.textMuted);
    var f = node(label, options ? 'select' : 'input', '', control + ';width:100%');
    f.setAttribute('data-effect-field', key);
    if (options) {
      if (options.indexOf(value) < 0) options = options.concat([value]);
      options.forEach(function(opt) { node(f, 'option', opt).value = opt; });
    }
    f.value = value;
    f.onchange = function() { if (f.value !== String(value)) change(f.value.trim()); };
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

  function open(kind, prop, anchor, input, onChange, fallback) {
    var el = host.selectedElement(), panel = host.panel(), scope = host.scopeLabel();
    var items, longhands, dragging, cancelDrag, restoreLive, restoreReplay, release;
    var stack = window.__devtoolOverlayStack, stackId = 'style-editor-effects';
    var pop = document.createElement('div');
    pop.setAttribute('data-' + kind + '-editor', '');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', prop + ' editor');
    pop.style.cssText = 'position:fixed;box-sizing:border-box;width:320px;max-height:380px;overflow:auto;' +
      'padding:10px;border-radius:8px;font:12px/1.4 system-ui;overflow-wrap:anywhere;background:' + colors.surface +
      ';color:' + colors.text + ';border:1px solid ' + colors.border + ';box-shadow:0 6px 20px #0003;z-index:' + (host.SE_Z.panel + 1);
    var head = row(pop);
    node(head, 'strong', prop, 'flex:1');
    host.popoverClose(head, close).setAttribute('data-' + kind + '-close', '');
    var notice = node(pop, 'div');
    notice.setAttribute('role', 'status');
    notice.setAttribute('data-' + kind + '-editor-notice', '');
    var body = node(pop, 'div');

    function restore() {
      if (restoreLive) restoreLive();
      restoreLive = null;
      if (restoreReplay) restoreReplay();
      restoreReplay = null;
    }
    function close(focus) {
      if (cancelDrag) cancelDrag();
      restore();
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
      if (path.indexOf(pop) < 0 && path.indexOf(anchor) < 0) close(false);
    }
    function escape(e) {
      if (e && e.key !== 'Escape') return;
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
      } else {
        var res = check(prop);
        if (!res.ok) return fail(res.notice);
        if (res.notice) notice.textContent = res.notice;
        items = res.parsed;
        input.setCommittedValue(res.sourceValue);
        var disabled = change ? change.layersOff || [] : host.savedOff(prop);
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
      if (p === prop || (kind === 'motion' && p && p.indexOf(prop + '-') === 0)) read();
    }
    function write(next, live, key) {
      restore();
      if (!el.isConnected || host.selectedElement() !== el || scope !== host.scopeLabel()) return close(false);
      var p = prop, out;
      if (longhands) {
        // CSS cycles shorter lists. Materialise repetitions only for a
        // changed column, preserving unused trailing values on field edits.
        var keys = next.length && next.length !== items.length ? Object.keys(longhands) : [key];
        var edits = [];
        for (var i = 0; i < keys.length; i++) {
          var column = keys[i], old = longhands[column];
          var values = next.map(function(item) { return item.fields[column]; });
          if (column !== key && values.every(function(v, j) { return v === old[j % old.length]; })) continue;
          if (items.length === next.length) values = values.concat(old.slice(items.length));
          p = prop + '-' + column;
          out = values.join(', ') || 'none';
          var checked = host.emitGuard(el, p, [{ raw: out }], out, guardOptions(p));
          if (!checked.ok) {
            notice.textContent = checked.notice;
            return render();
          }
          edits.push({ property: p, value: out });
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
      items = next;
      input.setCommittedValue(out);
      var options = { commitStep: true };
      if (kind !== 'motion' && prop !== 'transform-origin') {
        options.layersOff = options.shadowModel = off;
        options.prevShadowModel = host.savedOff(prop);
      }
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
      if (kind === 'motion') renderMotion();
      else if (prop === 'transform-origin') renderOrigin();
      else renderFunctions();
      if (pop.isConnected) {
        // Undo and multi-selection refresh rebuild the panel row.
        if (!anchor.isConnected) {
          var current = panel.querySelector('[data-property-control="' + prop + '"] [data-' + kind + '-button]');
          if (!current) return close(false);
          anchor = current;
          anchor.setAttribute('aria-expanded', 'true');
          input = anchor.parentNode.querySelector('input');
          if (!longhands) input.setCommittedValue(serialise(prop, items));
        }
        host.placeMenu(anchor, pop, panel);
      }
    }
    function renderOrigin() {
      var grid = node(body, 'div', '', 'display:grid;grid-template-columns:repeat(3,30px);gap:3px;margin:auto;width:max-content');
      for (var i = 0; i < 9; i++) {
        (function(value) {
          var b = button(grid, '●', value, 'transform-origin', function() { replace(0, value); });
          b.setAttribute('aria-pressed', String(items[0].raw === value));
          if (items[0].raw === value) b.style.color = colors.primary;
        })((i % 3 * 50) + '% ' + (Math.floor(i / 3) * 50) + '%');
      }
      field(body, 'origin', items[0].raw, null, function(v) { replace(0, v); });
    }
    function cardFor(item) {
      var card = node(body, 'div', '', 'border-top:1px solid ' + colors.border + ';margin-top:6px;padding-top:5px');
      if (!item.id) item.id = 'effect-' + (++seq);
      card.setAttribute('data-' + kind + '-layer', item.id);
      card.setAttribute('data-' + kind + '-on', String(!item.off));
      return card;
    }
    function renderFunctions() {
      var individual = /^(translate|rotate|scale)$/.test(prop);
      var menu = kind === 'filter' ? filters : transforms;
      if (kind === 'transform' && items.some(function(item) {
        return /^(matrix|perspective)|3d$|z$/i.test(item.name) ||
          (individual && words(item.raw).length > (prop === 'rotate' ? 1 : 2));
      })) {
        node(body, 'code', serialise(prop, items));
        node(body, 'div', 'matrix values are edited in the text row');
        return;
      }
      if (!individual || !items.length) {
        var addRow = row(body);
        var pick = individual ? null : field(addRow, 'function', Object.keys(menu)[0], Object.keys(menu), function() {});
        button(addRow, '+ Add', 'Add function', kind + '-add', function() {
          var name = individual ? prop : pick.value;
          var raw = individual ? menu[name].replace(',', '') : name + '(' + menu[name] + ')';
          write(items.concat(parse(prop, raw)));
        });
      }
      function reorder(from, to) {
        if (from === to || from < 0 || to < 0 || to >= items.length) return;
        var next = items.slice();
        next.splice(to, 0, next.splice(from, 1)[0]);
        write(next);
      }
      items.forEach(function(item, i) {
        var card = cardFor(item), bar = row(card);
        var name = item.name, fn = name.toLowerCase();
        var args = individual ? item.raw : item.raw.slice(item.raw.indexOf('(') + 1, -1).trim();
        function update(value, live) {
          replace(i, individual ? value : name + '(' + value + ')', live);
        }
        if (!individual) {
          var grip = node(bar, 'span', '⠿', 'cursor:grab;font-size:16px');
          grip.draggable = true;
          grip.title = 'Drag to reorder';
          grip.setAttribute('data-' + kind + '-drag', item.id);
          card.ondragstart = function(e) {
            dragging = i;
            if (e.dataTransfer) e.dataTransfer.setData('text/plain', item.id);
          };
          card.ondragover = function(e) { e.preventDefault(); };
          card.ondragend = function() { dragging = null; };
          card.ondrop = function(e) {
            e.preventDefault();
            if (typeof dragging === 'number') reorder(dragging, i);
            dragging = null;
          };
        }
        node(bar, 'strong', name, 'flex:1');
        if (!individual && items.length > 1) {
          button(bar, '↑', 'Move up', kind + '-up', function() { reorder(i, i - 1); }).disabled = !i;
          button(bar, '↓', 'Move down', kind + '-down', function() { reorder(i, i + 1); }).disabled = i === items.length - 1;
        }
        function locked() {
          node(card, 'code', item.raw);
          node(card, 'div', 'Kept as written; edit in the text row.');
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
            var max = fn === 'blur' ? 50 : fn === 'hue-rotate' ? 360 : /^(brightness|contrast|saturate)$/.test(fn) ? 300 : 100;
            numberControl(card, fn, d.value * factor, unit, 0, max, function(v, live) {
              update(factor === 100 ? String(v / 100) : v + unit, live);
            });
          }
        } else {
          var values = individual ? words(args) : parts(args);
          if (!/^(translate[xy]?|scale[xy]?|rotate|skew[xy]?)$/.test(fn) || !values ||
              !values.length || values.length > 2 || !values.every(dimension)) return locked();
          var fields = row(card);
          values.forEach(function(v, index) {
            var dim = dimension(v), angle = /^(rotate|skew)/.test(fn);
            var unit = dim.unit || (angle ? 'deg' : /^translate/.test(fn) ? 'px' : '');
            var range = angle ? (unit === 'turn' ? 1 : unit === 'rad' ? 6.29 : 360) : /^scale/.test(fn) ? 5 : 200;
            numberControl(fields, fn === 'rotate' ? 'angle' : index || /y$/.test(fn) ? 'y' : 'x',
              dim.value, unit, -range, range, function(n, live) {
                var next = values.slice();
                next[index] = n + unit;
                update(next.join(individual ? ' ' : ', '), live);
              });
          });
          if (values.length === 1 && /^(translate|scale|skew)$/.test(fn)) {
            button(card, '+ Y', 'Set Y separately', 'transform-y', function() {
              update(values[0] + (individual ? ' ' : ', ') + (fn === 'scale' ? values[0] : '0'));
            });
          }
        }
        var eye = button(bar, item.off ? '◌ Off' : '◉ On', 'Toggle ' + name, kind + '-toggle', function() {
          var next = copy(items);
          next[i].off = !item.off;
          write(next);
        });
        eye.setAttribute('aria-pressed', String(!item.off));
        button(bar, '×', 'Remove ' + name, kind + '-remove', function() {
          write(items.filter(function(_, j) { return i !== j; }));
        });
      });
    }
    function invalid() {
      notice.textContent = 'Check the value and its unit.';
      render();
    }
    function numberControl(parent, key, value, unit, min, max, change) {
      var wrap = node(parent, 'div', '', 'display:flex;align-items:center;gap:4px;flex:1 1 130px;min-width:0');
      var slider = node(wrap, 'input', '', 'min-width:0;width:55%;accent-color:' + colors.primary);
      slider.type = 'range';
      slider.min = min;
      slider.max = max;
      slider.step = max < 10 ? 0.01 : 0.1;
      slider.value = value;
      slider.setAttribute('aria-label', key);
      slider.setAttribute('data-' + kind + '-slider', key);
      var num = field(wrap, key, value, null, function(v) {
        if (!v || !isFinite(Number(v))) return invalid();
        change(kind === 'filter' ? Math.max(min, Math.min(max, Number(v))) : Number(v));
      });
      num.type = 'number';
      num.step = 'any';
      num.setAttribute('data-' + kind + '-field', key);
      if (kind === 'filter') { num.min = min; num.max = max; }
      node(wrap, 'span', unit);
      slider.oninput = function() { num.value = slider.value; change(Number(slider.value), true); };
      slider.onchange = function() { change(Number(slider.value)); };
      slider.onpointercancel = function() { restore(); render(); };
    }

    function renderMotion() {
      var anim = prop === 'animation', primary = anim ? 'name' : 'property';
      var page = pageMotion(el);
      var bar = row(body);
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
        if (next.length === 1 && next[0].fields[primary] === 'none') next = [];
        if (longhands) {
          Object.keys(longhands).forEach(function(key) {
            if (key !== primary) layer.fields[key] = longhands[key][next.length % longhands[key].length];
          });
          if (anim) layer.fields.name = page.names[1] || 'none';
        }
        write(next.concat([layer]), false, primary);
      });
      if (page.reduced) node(body, 'div', 'A prefers-reduced-motion: reduce rule matches this element.');
      node(body, 'small', longhands ? 'Editing individual longhands' : 'Editing the ' + prop + ' shorthand');
      var suggestions = node(body, 'datalist');
      suggestions.id = 'motion-properties-' + (++seq);
      ['all', 'opacity', 'transform', 'color', 'background-color', 'box-shadow', 'filter',
        'border-color', 'width', 'height', 'padding', 'margin'].forEach(function(v) {
        node(suggestions, 'option').value = v;
      });
      items.forEach(function(item, i) {
        var card = cardFor(item), line = row(card);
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
        if (!anim) first.setAttribute('list', suggestions.id);
        button(line, '×', 'Remove layer', 'motion-remove', function() {
          write(items.filter(function(_, j) { return j !== i; }), false, primary);
        });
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
        if (cubic) drawCurve(card, cubic[1].split(',').map(Number), setTiming);
        else if (presets.indexOf(mode) < 0) field(card, 'timing-function', timing, null, setTiming);
      });
    }

    function drawCurve(parent, points, setTiming) {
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
        f.parentNode.style.flexBasis = '50px';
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
        h.style.cursor = 'grab';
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
            cancelDrag = null;
          }
          function end() { stop(); apply(false); }
          cancelDrag = stop;
          document.addEventListener('mousemove', move);
          document.addEventListener('mouseup', end);
        };
      });
      paint();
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
  return { open: open, parse: parse, serialise: serialise };
});
