// Small pieces of interface the other parts build with: buttons, sections, notices,
// popover closing and the strip shown during a drag.
window.__devtool_style_editor_part('kit', [
  'theme', 'state', 'number-values', 'panel-place', 'number-controls'
], function(
  theme, state, numberValues, panelPlace, numberControls
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ICONS = theme.ICONS;

  // Use getters to ensure modules are available at call time, not at parse time
  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }

  function showNotice(type, title, message) {
    var toast = window.__devtool_toast;
    if (toast && typeof toast.show === 'function') {
      toast.show({ group: 'inspect', type: type || 'warning', title: title || '', message: message });
    } else if (toast && typeof toast[type] === 'function') {
      toast[type](message, title || '');
    } else {
      console.warn('[StyleEditor] ' + (title ? title + ': ' : '') + message);
    }
  }

  function redesignNotice(root, text) {
    var alert = root.querySelector('[data-layout-notice]') || document.createElement('div');
    alert.setAttribute('data-layout-notice', '');
    alert.setAttribute('role', 'alert');
    alert.style.cssText = 'padding:6px;font-size:12px;flex-shrink:0';
    alert.textContent = text;
    var region = root.querySelector('[data-inspect-header]') || root;
    region.insertBefore(alert, region.firstChild);
    region.scrollTop = 0;
  }

  // displayName: what the panel's title shows for the element: its tag with
  // id and classes (h1.hero-title), the way a designer names it; the full
  // selector stays in the tooltip and in what the AI gets.
  function displayName(element, selector) {
    if (!element || !element.tagName) return selector || '';
    var name = element.tagName.toLowerCase();
    if (element.id) name += '#' + element.id;
    var cls = Array.prototype.slice.call(element.classList || []).filter(function(c) { return c.indexOf('__devtool') !== 0; }).slice(0, 3);
    if (cls.length) name += '.' + cls.join('.');
    return name === element.tagName.toLowerCase() && selector ? selector : name;
  }

  // Keep panel and sheet in layout so their scroll ranges and anchors survive.
  // The gesture owns rollback. Undo cancels just this preview, never history.
  var activeStrip;
  var undoLine = 'flex:none;white-space:nowrap;box-sizing:border-box;height:24px;line-height:22px;padding-block:0;border-width:1px';
  function isDragStripOpen() {
    return !!activeStrip;
  }

  function cancelDragStrip() {
    if (activeStrip) activeStrip.cancel();
  }

  function dragStrip(target, initial, cancel) {
    cancelDragStrip();
    var panel = state.panel, bounds = panel.getBoundingClientRect();
    var left = panelPlace.panelGripSide(bounds.left) === 'right';
    var visibility = panel.style.visibility;
    var scroll = Array.prototype.map.call(panel.querySelectorAll('#__devtool-style-content,[data-popover-scroll]'), function(node) {
      return { node: node, top: node.scrollTop, left: node.scrollLeft };
    });
    var strip = document.createElement('div');
    strip.dataset.dragStrip = '';
    strip.style.cssText = 'position:fixed;box-sizing:border-box;width:56px;padding:4px;display:flex;flex-direction:column;' +
      'gap:6px;align-items:stretch;background:#1e293b;color:white;border-radius:6px;font:12px/16px system-ui;' +
      'text-align:center;pointer-events:auto;z-index:' + SE_Z.critical;
    var value = strip.appendChild(document.createElement('output'));
    value.style.cssText = 'min-height:32px;white-space:pre-line;overflow-wrap:anywhere;overflow:auto';
    var undo = strip.appendChild(ui.button('Undo', abort));
    undo.style.cssText += ';padding:0;min-width:0;width:100%;font-size:11px;' + undoLine;
    // Pointer capture sends release to the handle even over Undo.
    function release(e) {
      var r = undo.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom) {
        e.stopImmediatePropagation();
        abort();
      }
    }
    strip.onmousedown = function(e) { e.preventDefault(); };
    panel.parentNode.appendChild(strip);
    panel.style.visibility = 'hidden';
    function update(text) {
      value.textContent = text;
      var box = target.getBoundingClientRect(), h = window.innerHeight;
      var clear = left ? box.left >= 56 : box.right <= window.innerWidth - 56;
      var above = Math.max(0, box.top), below = Math.max(0, h - box.bottom);
      var top = clear || above >= below ? 0 : box.bottom;
      strip.style[left ? 'left' : 'right'] = '0';
      var room = clear ? h : Math.max(above, below);
      // Defer rollback until the gesture has installed its cleanup callback.
      // Two lines of text, the 28px button, spacing and padding.
      if (room < 32 + 28 + 6 + 8) {
        strip.style.display = 'none';
        Promise.resolve().then(function() {
          if (activeStrip !== session) return;
          abort();
          showNotice('warning', 'Drag cancelled', 'No room for the live values and Undo on this edge. Move the panel or scroll the element away from the edge.');
        });
        return;
      }
      strip.style.maxHeight = room + 'px';
      strip.style.top = Math.max(top, Math.min(bounds.top, (clear || top ? h : above) - strip.offsetHeight)) + 'px';
    }
    function end() {
      if (activeStrip !== session) return;
      activeStrip = null;
      window.removeEventListener('blur', abort);
      window.removeEventListener('keydown', abort, true);
      window.removeEventListener('pointerup', release, true);
      strip.remove();
      panel.style.visibility = visibility;
      // The commit may synchronously rebuild rows and reset the scroll range.
      Promise.resolve().then(function() {
        scroll.forEach(function(saved) {
          saved.node.scrollTop = saved.top;
          saved.node.scrollLeft = saved.left;
        });
      });
    }
    function abort(e) {
      if (e && e.type === 'keydown') {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      end();
      cancel();
    }
    var session = { node: strip, value: value, update: update, end: end, cancel: abort };
    activeStrip = session;
    window.addEventListener('blur', abort);
    window.addEventListener('keydown', abort, true);
    window.addEventListener('pointerup', release, true);
    update(initial);
    return session;
  }

  // Create a small title bar button
  function styleIconButton(button) {
    button.style.cssText = 'box-sizing:border-box;width:24px;height:24px;flex:none;padding:0;' +
      'font:12px/1 system-ui;cursor:pointer;border-radius:4px;border:1px solid ' + TOKENS.colors.border +
      ';background:' + TOKENS.colors.surface + ';color:' + TOKENS.colors.text;
    button.setAttribute('aria-label', button.title);
  }

  // Popover controls are shared with the on-demand editors. All styling
  // stays on the nodes so a page's stylesheet need not know about the kit.
  var ui = (function(c) {
    var sans = 'system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    var mono = 'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace';
    var shadow = '0 8px 24px rgba(15,23,42,.14),0 1px 3px rgba(15,23,42,.08)';
    var box = 'box-sizing:border-box;min-width:24px;min-height:24px;max-width:100%;';
    var control = box + 'height:28px;padding:0 8px;border:1px solid #8795a8;border-radius:6px;background:' +
      c.surface + ';color:' + c.text + ';font:400 12px/16px ' + sans + ';font-variant-numeric:tabular-nums;';
    var stack = 'display:flex;flex-direction:column;gap:8px;min-width:0;';
    var row = 'display:flex;align-items:center;gap:8px;min-width:0;';
    var ellipsis = 'flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;';
    var checker = 'repeating-conic-gradient(#cbd5e1 0% 25%,#fff 0% 50%) 0 0 / 8px 8px';
    function make(tag, part, css, text) {
      var el = document.createElement(tag);
      if (part) el.setAttribute('data-ui-kit', part);
      if (css) el.style.cssText = css;
      if (text) el.textContent = text;
      if (tag === 'button') el.type = 'button';
      return el;
    }
    function focus(root) {
      function ring(e) {
        var el = e.target;
        if (!el.matches('button,input,select')) return;
        var field = el.closest('[data-ui-kit="field"]');
        if (el.type === 'range') el = el.parentNode;
        var on = e.type === 'focusin';
        if (field) {
          field.style.borderColor = on ? c.primary : '#8795a8';
          field.style.boxShadow = on ? '0 0 0 2px rgba(79,70,229,.28)' : '';
        } else {
          if (on) el._restOutline = el.style.outline;
          el.style.outline = on ? '2px solid ' + c.primary : el._restOutline || '';
          el.style.outlineOffset = '1px';
        }
      }
      root.addEventListener('focusin', ring);
      root.addEventListener('focusout', ring);
    }
    function button(text, fn) {
      var b = make('button', 'button', control + 'cursor:pointer;font-weight:500;white-space:nowrap;', text);
      if (fn) b.onclick = function(e) { e.stopPropagation(); fn(e); };
      return b;
    }
    function iconButton(title, glyph, fn, large) {
      var b = button('', fn), size = large ? 28 : 24;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('data-ui-kit', 'icon');
      b.style.cssText = box + 'width:' + size + 'px;height:' + size + 'px;flex:none;border:0;border-radius:4px;' +
        'cursor:pointer;padding:0;background:transparent;color:#475569;line-height:0';
      var paths = { close: 'M3 3l8 8M11 3l-8 8', back: 'M6 2L1 7l5 5M1 7h12',
        grip: 'M5 3h.1M9 3h.1M5 7h.1M9 7h.1M5 11h.1M9 11h.1' };
      b.innerHTML = '<svg aria-hidden="true" viewBox="0 0 14 14" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="' + paths[glyph] + '"/></svg>';
      var danger = glyph === 'close' && !large;
      b.onmouseenter = function() {
        b.style.background = danger ? '#fef2f2' : '#f1f5f9';
        b.style.color = danger ? '#b91c1c' : c.text;
      };
      b.onmouseleave = function() { b.style.background = 'transparent'; b.style.color = '#475569'; };
      return b;
    }
    function strip(part, height, bg) {
      return make('div', part, row + 'gap:6px;box-sizing:border-box;flex:none;height:' + height +
        'px;padding:0 12px;background:' + bg + ';border-bottom:1px solid ' + c.border);
    }
    function popoverHeader(title, onClose) {
      var head = strip('header', 40, c.surface);
      head.appendChild(make('span', '', ellipsis + 'font:600 13px/18px ' + sans, title));
      var close = iconButton('Close', 'close', function() { onClose(true); }, true);
      close.setAttribute('data-popover-close', '');
      head.appendChild(close);
      return head;
    }
    function toolbar() { return strip('toolbar', 36, c.surfaceAlt); }
    function popover(pop, title, close) {
      pop.setAttribute('data-ui-kit', 'popover');
      pop.style.cssText = 'position:fixed;box-sizing:border-box;display:flex;flex-direction:column;width:336px;' +
        'max-height:440px;overflow-wrap:anywhere;outline:none;background:' + c.surface + ';color:' + c.text +
        ';font:400 12px/16px ' + sans + ';border:1px solid #cbd5e1;border-radius:10px;box-shadow:' + shadow +
        ';z-index:' + (SE_Z.panel + 1);
      focus(pop);
      pop.appendChild(popoverHeader(title, close));
      return pop.appendChild(toolbar());
    }
    function body(pop) {
      var list = make('div', 'body', stack + 'flex:1 1 auto;overflow:auto;min-height:0;padding:12px;overscroll-behavior:contain');
      list.setAttribute('data-popover-scroll', '');
      // Keep fades outside the scrolling flex stack. Renderers replace its
      // children, and sticky flex items would affect its gap and scroll range.
      var frame = pop.appendChild(make('div', 'scroll-frame', 'position:relative;display:flex;flex-direction:column;flex:1;min-height:0'));
      frame.appendChild(list);
      ['top', 'bottom'].forEach(function(edge) {
        var fade = make('div', '', 'position:absolute;left:0;right:0;height:20px;pointer-events:none;z-index:2;' +
          edge + ':0;background:linear-gradient(to ' + edge + ',transparent,' + c.surface + ' 85%);box-shadow:inset 0 ' +
          (edge === 'top' ? '1px' : '-1px') + ' 0 ' + c.border);
        fade.setAttribute('data-fade-edge', edge);
        fade.hidden = true;
        frame.appendChild(fade);
      });
      watchMenuScroll(list);
      return list;
    }
    function caption(text) {
      return make('span', 'caption', 'font:400 11px/15px ' + sans + ';color:#59677b', text);
    }
    function swatch(color, size) {
      var s = make('span', 'swatch', 'position:relative;flex:none;border-radius:3px;width:' + size +
        'px;height:' + size + 'px;background:' + checker);
      var fill = s.appendChild(make('span', '', 'position:absolute;inset:0;border-radius:inherit;box-shadow:inset 0 0 0 1px #cbd5e1'));
      if (/gradient\(/i.test(color)) fill.style.backgroundImage = color;
      else fill.style.backgroundColor = color;
      return s;
    }
    function colorButton(color, fn) {
      var b = button('', function() { fn(b); });
      b.style.cssText += ';display:flex;align-items:center;gap:4px;flex:1;text-align:left;font-family:' + mono;
      b.appendChild(swatch(color, 16));
      b.appendChild(make('span', '', ellipsis, color));
      b.title = color;
      return b;
    }
    function segmented(values, value, change) {
      var track = make('div', 'segmented', row + 'width:fit-content;flex:none;min-width:max-content;gap:2px;border:1px solid #cbd5e1;background:#f1f5f9;border-radius:6px;padding:1px;height:28px;box-sizing:border-box');
      values.forEach(function(v) {
        var b = button(v, function() { if (value !== v) change(v); });
        b.style.cssText += ';min-width:max-content;height:24px;border:none;border-radius:4px;flex:none;' +
          (v === value ? 'font-weight:600;box-shadow:0 1px 2px #0f172a1a' : 'background:transparent;color:#475569');
        b.setAttribute('aria-pressed', String(v === value));
        track.appendChild(b);
      });
      return track;
    }
    var turns = { deg: 360, grad: 400, turn: 1, rad: 2 * Math.PI };
    function convert(value, from, to, property) {
      if (turns[from] && turns[to]) return Number((value * turns[to] / turns[from]).toFixed(6));
      return numberValues.convertUnit(value, from, to, property);
    }
    function field(o, inSlider) {
      var f = make('div', 'field', control + 'display:flex;align-items:baseline;overflow:hidden;padding:0;flex:1 1 96px');
      var type = 'font:400 12px/16px ' + mono + ';font-variant-numeric:tabular-nums;';
      var input = make('input', 'input', box + type + 'height:26px;min-width:34px;width:0;flex:1;border:0;outline:none;' +
        'padding:0 6px;background:transparent;text-align:right;color:' + c.text);
      input.type = o.text ? 'text' : 'number';
      if (!o.text) input.step = 'any';
      else input.style.textAlign = 'left';
      input.value = o.value;
      input.setAttribute('aria-label', o.label || 'Value');
      if (!inSlider && o.onInput) input.oninput = function() { o.onInput(input.value); };
      f.input = f.appendChild(input);
      if (o.units) {
        f.suffix = numberControls.unitButton(f, o.units, o.unit, o.onUnit, o.board);
        f.suffix.setAttribute('aria-label', (o.label || 'Value') + ' unit: ' + (o.unit || 'unitless'));
        f.suffix.style.cssText = box + type + 'min-width:38px;height:26px;flex:none;cursor:pointer;border:0;border-left:1px solid ' +
          c.border + ';background:' + c.surfaceAlt + ';padding:0 4px;color:#475569;outline:none';
      } else if (o.unit) {
        f.suffix = f.appendChild(make('span', '', type + 'color:#59677b;flex:none;padding-right:6px', o.unit));
      }
      if (f.suffix) f.suffix.setAttribute('data-ui-kit', 'suffix');
      return f;
    }
    function sliderField(o) {
      var wrap = make('div', 'slider-field', row + 'flex:1 1 100%');
      if (o.caption) wrap.appendChild(caption(o.caption));
      // Keep native range keyboard and pointer handling. The rail and thumb
      // are siblings because inline styles cannot reach browser pseudo-elements.
      var rail = wrap.appendChild(make('div', 'rail', box + 'height:28px;flex:1;position:relative;border-radius:4px'));
      var track = rail.appendChild(make('div', '', 'position:absolute;inset:12px 7px;background:#cbd5e1;border-radius:4px'));
      var fill = track.appendChild(make('div', '', 'height:4px;border-radius:4px;background:' + c.primary));
      var thumb = track.appendChild(make('div', '', 'position:absolute;top:-5px;margin-left:-7px;box-sizing:border-box;' +
        'width:14px;height:14px;border:2px solid ' + c.primary + ';border-radius:50%;background:' + c.surface));
      var range = make('input', 'slider', box + 'position:absolute;inset:0;height:28px;width:100%;margin:0;opacity:0;cursor:pointer');
      range.type = 'range';
      range.min = o.min;
      range.max = o.max;
      range.step = o.step || 0.1;
      range.value = o.value;
      range.setAttribute('aria-label', o.label);
      wrap.slider = rail.appendChild(range);
      wrap.paint = function() {
        var fraction = (Number(range.value) - o.min) / (o.max - o.min);
        thumb.style.left = fill.style.width = 100 * fraction + '%';
      };
      wrap.paint();
      range.addEventListener('input', wrap.paint);
      wrap.field = wrap.appendChild(field(o, true));
      wrap.field.style.flex = '0 0 96px';
      range.oninput = function() {
        wrap.field.input.value = range.value;
        if (o.onInput) o.onInput(range.value);
      };
      return wrap;
    }

    // Drag state belongs to the list, so drops cannot cross nested lists.
    function reorderGrip(card, grip) {
      var b = iconButton('Drag to reorder or use Alt + Up/Down', 'grip');
      b.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
      b.style.cursor = 'grab';
      b.draggable = true;
      b.onkeydown = function(e) {
        if (!e.altKey || !/^Arrow(Up|Down)$/.test(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        var to = grip.index + (e.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= grip.count) return;
        var parent = card.parentNode;
        grip.move(grip.index, to);
        var target = parent.querySelector(':scope > [data-ui-kit=card] > [data-ui-kit=layer-header] > [data-ui-index="' + to + '"]');
        if (target) target.focus();
      };
      b.setAttribute('data-ui-index', grip.index);
      b.ondragstart = function(e) {
        card.parentNode._moving = grip.index;
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', String(grip.index));
        card.style.borderColor = c.primary;
        card.style.boxShadow = shadow;
      };
      b.ondragend = function() {
        if (card.parentNode) delete card.parentNode._moving;
        card.style.borderColor = '#cbd5e1';
        card.style.boxShadow = '';
      };
      card.ondragover = function(e) {
        var from = card.parentNode._moving;
        if (typeof from !== 'number' || from === grip.index) return;
        e.preventDefault();
        card.style.boxShadow = '0 ' + (from < grip.index ? 2 : -2) + 'px ' + c.primary;
      };
      card.ondragleave = function() { card.style.boxShadow = ''; };
      card.ondrop = function(e) {
        var from = card.parentNode._moving;
        if (typeof from !== 'number') return;
        e.preventDefault();
        delete card.parentNode._moving;
        if (from !== grip.index) grip.move(from, grip.index);
      };
      return b;
    }
    function layerCard(o) {
      var card = make('div', 'card', stack + 'flex:none;background:' + c.surfaceAlt + ';border:1px solid #cbd5e1;border-radius:6px;padding:8px');
      var bar = card.appendChild(make('div', 'layer-header', row + 'height:24px;gap:4px'));
      var on = o.on !== false;
      if (o.grip) card.grip = bar.appendChild(reorderGrip(card, o.grip));
      if (o.color) bar.appendChild(swatch(o.color, 14));
      var title = o.select ? button(o.title, o.select) : make('span', '', '', o.title);
      title.style.cssText = ellipsis + 'font:600 12px/16px ' + sans + ';color:' + c.text;
      if (o.select) title.style.cssText += ';height:24px;min-width:24px;padding:0;border:0;text-align:left;background:transparent;cursor:pointer';
      title.title = o.title;
      if (o.color && /gradient\(/.test(o.color)) title.title = o.color;
      card.label = bar.appendChild(title);
      if (o.toggle) {
        var b = button('', o.toggle);
        b.style.cssText = box + 'width:30px;height:24px;padding:3px 0;flex:none;cursor:pointer;background:transparent;border:0';
        b.setAttribute('role', 'switch');
        b.setAttribute('aria-checked', String(on));
        b.setAttribute('aria-label', 'Toggle ' + o.title);
        var track = b.appendChild(make('span', '', 'display:block;box-sizing:border-box;padding:2px;height:18px;border-radius:9999px;background:' + (on ? c.primary : '#8795a8')));
        track.appendChild(make('span', '', 'display:block;width:14px;height:14px;border-radius:50%;background:white;margin-left:' + (on ? 12 : 0) + 'px'));
        card.toggle = bar.appendChild(b);
      }
      if (o.remove) card.removeButton = bar.appendChild(iconButton('Remove ' + o.title, 'close', o.remove));
      card.body = card.appendChild(make('div', 'layer-body', stack));
      var expanded = on && o.expanded !== false;
      if (o.select) {
        title.setAttribute('aria-expanded', String(expanded));
        title.disabled = !on;
        bar.style.cursor = on ? 'pointer' : 'default';
        bar.onclick = function(e) {
          if (!e.target.closest('button')) title.click();
        };
      }
      if (!on) bar.style.opacity = '0.65';
      if (!expanded) { card.body.style.display = 'none'; card.style.paddingBlock = '3px'; }
      return card;
    }
    return { convertUnit: convert, turns: turns, popover: popover, popoverHeader: popoverHeader, toolbar: toolbar, body: body,
      iconButton: iconButton, button: button, segmented: segmented, caption: caption, layerCard: layerCard,
      field: field, sliderField: sliderField, swatch: swatch, colorButton: colorButton, focus: focus,
      control: control, row: row, stack: stack, shadow: shadow, mono: mono, checker: checker };
  })(TOKENS.colors);

  function popoverClose(parent, close) {
    var button = document.createElement('button');
    button.type = 'button';
    button.title = 'Close';
    button.textContent = '\u00D7';
    button.setAttribute('data-popover-close', '');
    styleIconButton(button);
    button.addEventListener('click', function(ev) {
      ev.stopPropagation();
      close(true);
    });
    parent.appendChild(button);
    return button;
  }

  function createTitleButton(icon, title, onClick) {
    var btn = document.createElement('button');
    btn.style.cssText = [
      'width:28px;height:28px;box-sizing:border-box',
      'background: none',
      'border: none',
      'color: ' + TOKENS.colors.textMuted,
      'cursor: pointer',
      'padding: 4px',
      'border-radius: ' + TOKENS.radius.sm,
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'transition: background 0.15s ease, color 0.15s ease',
      'flex-shrink: 0'
    ].join(';');
    btn.innerHTML = icon;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.onclick = onClick;
    btn.onmouseenter = function() {
      btn.style.background = TOKENS.colors.border;
    };
    btn.onmouseleave = function() {
      btn.style.background = 'none';
    };
    return btn;
  }

  function fitSheet(menu, rect) {
    var style = menu.style;
    style.left = rect.left + 'px';
    style.top = rect.top + 'px';
    style.maxWidth = style.width = rect.width + 'px';
    style.maxHeight = style.height = rect.height + 'px';
    if (menu.hasAttribute('data-cascade-popover')) {
      style.height = 'auto';
      var frame = menu.querySelector('[data-ui-kit=scroll-frame]');
      frame.style.flex = '0 1 auto';
      var content = menu.parentNode.querySelector('#__devtool-style-content');
      var chrome = menu.offsetHeight - frame.offsetHeight;
      content.style.setProperty('--rules-height', chrome + frame.firstChild.scrollHeight + 'px');
    }
    if (menu._fitHeader) menu._fitHeader(rect.height);
    if (menu._syncGrid) menu._syncGrid();
  }

  // Some editors keep the header fixed and scroll only the list underneath.
  function watchMenuScroll(el) {
    if (!el._updateFade) {
      el.style.overscrollBehavior = 'contain';
      el.style.scrollbarWidth = 'thin';
      // The sticky fade must not add another flex gap to the scroll range.
      el.style.setProperty('--fade-gap', el.style.rowGap || el.style.gap || '0px');
      var frame = el.getAttribute('data-ui-kit') === 'body' && el.parentNode;
      var top = frame && frame.querySelector('[data-fade-edge=top]');
      var bottom = frame && frame.querySelector('[data-fade-edge=bottom]');
      el._updateFade = function() {
        var more = el.scrollHeight - el.scrollTop > el.clientHeight + 1;
        el.toggleAttribute('data-scroll-top', el.scrollTop > 1);
        if (top) top.hidden = el.scrollTop <= 1;
        if (bottom) bottom.hidden = !more;
        if (more) {
          el.setAttribute('data-scroll-fade', '');
        } else {
          el.removeAttribute('data-scroll-fade');
        }
      };
      el.addEventListener('scroll', el._updateFade);
      // Lists can change after placement (filtering fonts, adding layers).
      new MutationObserver(el._updateFade).observe(el, { childList: true, subtree: true,
        attributes: true, attributeFilter: ['style', 'hidden', 'aria-expanded'] });
      if (window.ResizeObserver) new ResizeObserver(el._updateFade).observe(el);
    }
    el._updateFade();
  }

  // isAgntUIEvent: the event's real target (composedPath()[0] sees through
  // the shadow-root mount) is agnt's own UI, never a page element.
  function isAgntUIEvent(e) {
    var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
    var target = path && path.length ? path[0] : e.target;
    var page = window.__devtool_page;
    return !!(page && typeof page.isAgntNode === 'function' && page.isAgntNode(target));
  }

  // Create a collapsible section element with count and changed badge.
  // Returns the section container; content is appended to the returned
  // element's `.contentEl` property.
  function createSection(title, count, changedCount) {
    var section = document.createElement('div');
    section.style.cssText = [
      'border-bottom: 1px solid ' + TOKENS.colors.border
    ].join(';');

    section.dataset.section = title;
    var expanded = true;

    // Header
    var header = document.createElement('div');
    header.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 6px',
      'padding: 8px 12px',
      'cursor: pointer',
      'user-select: none',
      'transition: background 0.1s ease'
    ].join(';');
    header.style.height = '32px';
    header.style.boxSizing = 'border-box';
    header.tabIndex = 0;
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', 'true');
    header.onkeydown = function(e) {
      if (e.target === header && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); header.click(); }
    };
    header.onmouseenter = function() { header.style.background = TOKENS.colors.surfaceAlt; };
    header.onmouseleave = function() { header.style.background = 'transparent'; };

    // Chevron
    var chevron = document.createElement('span');
    chevron.style.cssText = [
      'display: flex',
      'align-items: center',
      'transition: transform 0.15s ease',
      'color: ' + TOKENS.colors.textMuted,
      'flex-shrink: 0'
    ].join(';');
    chevron.innerHTML = ICONS.chevron;
    header.appendChild(chevron);

    // Title
    var titleEl = document.createElement('span');
    titleEl.style.cssText = [
      'font-size: 11px',
      'font-weight: 600',
      'color: ' + TOKENS.colors.textMuted,
      'text-transform: uppercase',
      'letter-spacing: 0.5px',
      'flex: 1',
      'min-width: 0'
    ].join(';');
    titleEl.textContent = title;
    header.appendChild(titleEl);

    // Count badge
    var countBadge = document.createElement('span');
    countBadge.style.cssText = [
      'font-size: 11px',
      'color: ' + TOKENS.colors.textMuted,
      'flex-shrink: 0'
    ].join(';');
    countBadge.dataset.sectionCount = '';
    countBadge.style.fontVariantNumeric = 'tabular-nums';
    countBadge.textContent = typeof count === 'number' ? '(' + count + ')' : '';
    header.appendChild(countBadge);

    // Changed badge
    var changedBadge = document.createElement('span');
    changedBadge.style.cssText = [
      'font-size: 11px',
      'color: ' + TOKENS.colors.text,
      'font-weight: 600',
      'flex-shrink: 0',
      'display: ' + (changedCount > 0 ? 'inline' : 'none')
    ].join(';');
    changedBadge.textContent = changedCount > 0 ? '(' + changedCount + ' changed)' : '';
    header.appendChild(changedBadge);

    section.appendChild(header);

    // Content area
    var content = document.createElement('div');
    content.style.cssText = [
      'padding: 0 12px 8px 12px',
      'overflow: hidden'
    ].join(';');
    section.appendChild(content);

    header.addEventListener('click', function() { section.setExpanded(!expanded); });
    section.contentEl = content;
    // Menus opened programmatically also reveal their anchor.
    content.__devtoolReveal = function() { if (!expanded) header.click(); };
    section.setExpanded = function(on) {
      expanded = !!on;
      header.setAttribute('aria-expanded', String(expanded));
      content.style.display = expanded ? 'block' : 'none';
      chevron.style.transform = expanded ? 'rotate(0deg)' : 'rotate(-90deg)';
    };
    section.updateCount = function(newCount) {
      countBadge.textContent = String(newCount);
    };
    section.updateChanged = function(newChanged) {
      changedBadge.style.display = newChanged > 0 ? 'inline' : 'none';
      changedBadge.textContent = newChanged > 0 ? '(' + newChanged + ' changed)' : '';
    };

    state.sections.push(section);
    return section;
  }

  function isAgntDOMNode(el) {
    if (!el) return false;
    if (el.id && el.id.indexOf('__devtool') === 0) return true;
    var page = window.__devtool_page;
    if (page && typeof page.isAgntNode === 'function') {
      try { if (page.isAgntNode(el)) return true; } catch (e) { /* ignore */ }
    }
    return false;
  }

  // Show a brief "Copied!" toast near the cursor position.
  function showCopiedToast(anchorEl) {
    var toast = document.createElement('div');
    toast.style.cssText = [
      'position: fixed',
      'z-index: ' + SE_Z.critical,
      'background: ' + TOKENS.colors.text,
      'color: ' + TOKENS.colors.textInverse,
      'font-size: 11px',
      'padding: 3px 8px',
      'border-radius: ' + TOKENS.radius.sm,
      'pointer-events: none',
      'opacity: 1',
      'transition: opacity 0.3s ease'
    ].join(';');
    toast.textContent = 'Copied!';
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(toast);

    var rect = anchorEl.getBoundingClientRect();
    toast.style.left = rect.left + 'px';
    toast.style.top = (rect.top - 24) + 'px';

    setTimeout(function() { toast.style.opacity = '0'; }, 600);
    setTimeout(function() {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 900);
  }

  return {
    getCore: getCore,
    getUtils: getUtils,
    showNotice: showNotice,
    redesignNotice: redesignNotice,
    displayName: displayName,
    undoLine: undoLine,
    isDragStripOpen: isDragStripOpen,
    cancelDragStrip: cancelDragStrip,
    dragStrip: dragStrip,
    styleIconButton: styleIconButton,
    ui: ui,
    popoverClose: popoverClose,
    createTitleButton: createTitleButton,
    fitSheet: fitSheet,
    watchMenuScroll: watchMenuScroll,
    isAgntUIEvent: isAgntUIEvent,
    createSection: createSection,
    isAgntDOMNode: isAgntDOMNode,
    showCopiedToast: showCopiedToast
  };
});
