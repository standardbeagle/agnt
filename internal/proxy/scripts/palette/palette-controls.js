// The palette's controls.
window.__devtool_part('palette/palette-controls', [
  'palette/palette-state', 'palette/element-kind', 'palette/edits', 'palette/palette-card'
], function(
  paletteState, elementKind, edits, paletteCard
) {
  'use strict';

  var paletteTheme = window.__devtoolTokens ? window.__devtoolTokens.theme() : {
    primary: '#6366f1',
    surface: '#ffffff',
    border: '#e2e8f0',
    text: '#1e293b',
    textMuted: '#64748b',
    textInverse: '#ffffff',
    error: '#ef4444'
  };
  var activeFill = paletteTheme.primarySolid || paletteTheme.primary;
  var activeText = paletteTheme.onPrimary || paletteTheme.textInverse;
  var dangerText = paletteTheme.dangerFg || '#b91c1c';

  // colorToHex turns #rgb/#rrggbb/rgb()/rgba() into #rrggbb for a color
  // input; '' for anything else, and for a colour with zero alpha.
  function colorToHex(v) {
    if (!v) return '';
    v = String(v).trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return '#' + h.toLowerCase();
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(v);
    if (!m) return '';
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return '';
    var out = '#';
    for (var i = 1; i <= 3; i++) {
      var n = Math.max(0, Math.min(255, Math.round(parseFloat(m[i]))));
      out += (n < 16 ? '0' : '') + n.toString(16);
    }
    return out;
  }

  function sizeField(input) {
    if (input.style.width === '100%') return;
    input.style.width = Math.max(6, (input.value || input.placeholder).length + 2) + 'ch';
  }

  // Use the panel's authored values so equal pixel sizes with different
  // units, and changes to just one side of a shorthand, agree in both places.
  function isMixed(prop) {
    var editor = window.__devtool_style_editor;
    return edits.getSelectedElements().length > 1 && editor && editor.isMixed && editor.isMixed(edits.camelToKebab(prop));
  }

  function showPadding(input, element) {
    var mixed = isMixed('padding');
    input.placeholder = mixed ? 'Mixed' : '';
    var padding = mixed ? '' : edits.computedValue(element, 'padding');
    input.value = padding.replace(/px\b/g, '');
    input.title = 'padding: ' + (padding || input.placeholder);
    sizeField(input);
  }

  // Native colour inputs always paint an opaque colour. Keep the input
  // over the preview so a transparent fill can still be picked.
  function showSwatch(input, element, prop) {
    var color = edits.computedValue(element, prop);
    var image = prop === 'backgroundColor' ? edits.computedValue(element, 'backgroundImage') : '';
    var gradient = /(?:linear|radial|conic)-gradient\(/i.test(image);
    var hex = colorToHex(color);
    var preview = input.parentNode;
    var mixed = isMixed(prop) || (prop === 'backgroundColor' && isMixed('backgroundImage'));
    preview.parentNode.firstChild.textContent = mixed ? 'Mixed' : prop === 'color' ? 'text' : 'fill';
    preview.style.background = '';
    input.disabled = gradient;
    input.value = hex || '#000000';
    if (mixed) {
      input.style.opacity = '0';
      preview.style.background = 'linear-gradient(135deg,#79889c 50%,white 50%)';
      preview.title = input.title = prop + ': Mixed';
      return;
    }
    input.style.opacity = gradient || !hex ? '0' : '1';
    preview.style.backgroundImage = gradient ? image : (hex ? 'none' :
      'repeating-conic-gradient(#ddd 0% 25%, #fff 25% 50%)');
    preview.style.backgroundSize = gradient || hex ? 'auto' : '8px 8px';
    preview.title = input.title = gradient ? 'gradient (edit in Inspect)' :
      (hex ? prop + ': ' + color : 'transparent');
  }

  // toggleOn: whether a toggle's property is on as the element shows it now.
  // font-weight counts as bold from 600 up (computed weights are numbers).
  function toggleOn(descriptor, element) {
    var inline = element && element.style ? element.style[descriptor.prop] : '';
    var v = inline || edits.computedValue(element, descriptor.prop);
    if (descriptor.prop === 'fontWeight') {
      var n = v === 'bold' ? 700 : (v === 'normal' ? 400 : parseInt(v, 10));
      return !isNaN(n) && n >= 600;
    }
    return v === descriptor.onValue;
  }

  // controlsFor: the element type's bank, plus layout controls when the
  // element lays out its children (flex or grid): direction, an alignment
  // pad and the gap, the first things a design tool's layout panel offers.
  function controlsFor(element) {
    var base = elementKind.controlsForType(paletteState.state.elementType);
    var display = edits.computedValue(element, 'display');
    if (!/flex|grid/.test(display)) return base;
    var layout = [];
    if (/flex/.test(display)) {
      layout.push({ id: 'flex-direction', label: 'dir', kind: 'select', prop: 'flexDirection', options: ['row', 'column', 'row-reverse', 'column-reverse'] });
    }
    layout.push({ id: 'align-pad', label: 'align', kind: 'alignpad' });
    layout.push({ id: 'gap', label: 'gap', kind: 'scrubber', prop: 'gap', unit: 'px', min: 0, max: 96, step: 1 });
    // Before opacity/display/delete, after the type's own controls.
    var tail = base.splice(base.length - 3, 3);
    return base.concat(layout, tail);
  }

  // The pad's cells map to justify-content along the main axis and
  // align-items across it.
  var PAD_VALUES = ['flex-start', 'center', 'flex-end'];

  function buildAlignPad(element) {
    var pad = document.createElement('div');
    pad.style.cssText = 'display:none;grid-template-columns:repeat(3,28px);gap:4px;padding:5px;border:1px solid #79889c;border-radius:8px;background:' + paletteTheme.surface;
    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.dataset.alignTrigger = '';
    trigger.title = 'Align children';
    trigger.setAttribute('aria-label', trigger.title);
    trigger.style.cssText = 'display:grid;grid-template-columns:repeat(3,4px);gap:2px;place-content:center;width:28px;height:28px;border:1px solid #79889c;border-radius:6px;background:' + paletteTheme.surface;
    function toggle(open) {
      pad.style.display = open ? 'grid' : 'none';
      trigger.setAttribute('aria-expanded', String(open));
      var stack = window.__devtoolOverlayStack;
      if (stack) {
        stack.pop('palette-align');
        if (open) stack.push('palette-align', function() { toggle(false); trigger.focus(); });
      }
      paletteCard.repositionToElement();
    }
    trigger.setAttribute('aria-expanded', 'false');
    trigger.onclick = function() { toggle(pad.style.display === 'none'); };
    pad.trigger = trigger;
    function isGrid() { return /grid/.test(edits.computedValue(paletteState.state.selectedElement || element, 'display')); }
    function axes() {
      if (isGrid()) return { x: 'justifyItems', y: 'alignItems' };
      var dir = edits.computedValue(paletteState.state.selectedElement || element, 'flexDirection') || 'row';
      return /column/.test(dir) ? { x: 'alignItems', y: 'justifyContent' } : { x: 'justifyContent', y: 'alignItems' };
    }
    function vals() { return isGrid() ? ['start', 'center', 'end'] : PAD_VALUES; }
    function norm(v) {
      var g = isGrid();
      if (v === 'normal' || v === 'stretch' || v === 'start' || v === 'flex-start' || v === 'self-start' || v === 'left') return g ? 'start' : 'flex-start';
      if (v === 'end' || v === 'flex-end' || v === 'self-end' || v === 'right') return g ? 'end' : 'flex-end';
      return v;
    }
    function mark() {
      var a = axes(), el = paletteState.state.selectedElement || element;
      var mixed = isMixed(a.x) || isMixed(a.y) || isMixed('display') || (!isGrid() && isMixed('flexDirection'));
      trigger.title = mixed ? 'Align children · Mixed' : 'Align children';
      trigger.setAttribute('aria-label', trigger.title);
      var jx = norm(edits.computedValue(el, a.x)), jy = norm(edits.computedValue(el, a.y));
      for (var i = 0; i < pad.children.length; i++) {
        var c = pad.children[i];
        var on = !mixed && vals()[c.dataset.col] === jx && vals()[c.dataset.row] === jy;
        trigger.children[i].style.background = on ? paletteTheme.primary : '#79889c';
        c.style.background = on ? activeFill : paletteTheme.surface;
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    for (var r = 0; r < 3; r++) {
      for (var c = 0; c < 3; c++) {
        (function(row, col) {
          var b = document.createElement('button');
          b.type = 'button';
          b.dataset.row = String(row);
          b.dataset.col = String(col);
          b.title = ['Top', 'Middle', 'Bottom'][row] + ' ' + ['left', 'centre', 'right'][col];
          b.setAttribute('aria-label', 'Align children: ' + b.title.toLowerCase());
          b.style.cssText = 'width:28px;height:28px;padding:0;border:1px solid #79889c;border-radius:2px;cursor:pointer;background:' + paletteTheme.surface;
          b.addEventListener('click', function() {
            var a = axes();
            edits.applyStyle(a.x, vals()[col]);
            edits.applyStyle(a.y, vals()[row]);
            mark();
          });
          pad.appendChild(b);
          var dot = document.createElement('span');
          dot.style.cssText = 'width:4px;height:4px;border-radius:50%';
          trigger.appendChild(dot);
        })(r, c);
      }
    }
    pad.__agntMark = mark;
    mark();
    return pad;
  }

  // Plain-language names for the palette's short labels (fs, lh, p, r...).
  var CONTROL_TITLES = {
    'font-size': 'Font size (px)',
    'font-weight-bold': 'Bold',
    'font-style-italic': 'Italic',
    'color': 'Text colour',
    'line-height': 'Line height (ratio)',
    'object-fit': 'How the image fills its box',
    'padding': 'Padding (1 to 4 values in px)',
    'border-radius': 'Corner radius (px)',
    'background-color': 'Background colour',
    'opacity': 'Opacity (0 to 1)',
    'display': 'Display',
    'delete': 'Delete this element from the page',
    'text-align': 'Text alignment',
    'flex-direction': 'Direction children flow in',
    'align-pad': 'Where children sit: pick a cell',
    'gap': 'Space between children (px)'
  };

  function showSelect(input, element, prop) {
    var mixed = input.querySelector('option:disabled');
    if (mixed) mixed.remove();
    if (isMixed(prop)) {
      mixed = input.appendChild(document.createElement('option'));
      mixed.textContent = 'Mixed';
      mixed.disabled = mixed.selected = true;
      return;
    }
    var value = edits.computedValue(element, prop);
    input.value = value;
    if (value && input.value !== value) {
      var option = input.appendChild(document.createElement('option'));
      option.textContent = option.value = value;
      option.selected = true;
    }
  }

  // Round only the display. The input event sends the user's own text.
  function showNumber(input, descriptor, element, shown) {
    if (isMixed(descriptor.prop)) shown = 'Mixed';
    input.title = descriptor.prop + ': ' + shown;
    var value = parseFloat(shown);
    if (descriptor.prop === 'lineHeight' && /px$/.test(String(shown))) {
      var fs = parseFloat(edits.computedValue(element, 'fontSize'));
      value = fs > 0 ? value / fs : NaN;
    }
    if (!descriptor.unit) value = Number(value.toFixed(3));
    input.value = isNaN(value) ? '' : String(value);
    input.placeholder = isNaN(value) ? (shown || '') : '';
    sizeField(input);
  }

  function buildControl(descriptor, element) {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-palette-ctl';
    wrap.dataset.paletteCtl = descriptor.id;
    wrap.style.cssText = [
      'display: inline-flex',
      'align-items: center',
      'gap: 4px',
      'padding: 0',
      'border-radius: 4px',
      'font-size: 12px',
      'font-family: system-ui, sans-serif',
      'color: ' + paletteTheme.text + '',
      'cursor: default',
      'user-select: none'
    ].join(';');

    var label = document.createElement('span');
    label.textContent = descriptor.label;
    wrap.title = CONTROL_TITLES[descriptor.id] || descriptor.id;
    label.style.cssText = 'color:' + (paletteTheme.textSecondary || paletteTheme.textMuted) + ';font:500 11px system-ui,sans-serif';
    wrap.appendChild(label);

    var input;
    var current = element && element.style ? element.style[descriptor.prop] : '';
    // What the element shows now: the inline value if set, else the computed
    // one, so every field starts at the element's real value.
    var shown = current || edits.computedValue(element, descriptor.prop);

    switch (descriptor.kind) {
      case 'scrubber':
        input = document.createElement('input');
        input.style.cssText = 'flex:none;box-sizing:content-box;appearance:textfield;border:1px solid #79889c;border-radius:3px;padding:1px 3px;font-size:12px;font-family:inherit;background:' + paletteTheme.surface + ';color:' + paletteTheme.text + '';
        if (descriptor.prop === 'padding') {
          input.type = 'text';
          showPadding(input, element);
          input.addEventListener('input', function() {
            var v = input.value;
            sizeField(input);
            if (v === '') return edits.applyStyle('padding', '');
            var sides = v.trim().split(/\s+/);
            if (sides.length > 4) return;
            for (var i = 0; i < sides.length; i++) {
              if (!/^(?:\d+|\d*\.\d+)$/.test(sides[i])) return;
            }
            edits.applyStyle('padding', sides.join('px ') + 'px');
          });
          wrap.appendChild(input);
          break;
        }
        input.type = 'number';
        input.min = String(descriptor.min);
        input.max = String(descriptor.max);
        input.step = String(descriptor.step);
        showNumber(input, descriptor, element, shown);
        input.addEventListener('input', function() {
          var v = input.value;
          sizeField(input);
          if (v === '') {
            edits.applyStyle(descriptor.prop, '');
            return;
          }
          edits.applyStyle(descriptor.prop, descriptor.unit ? (v + descriptor.unit) : v);
        });
        wrap.appendChild(input);
        break;

      case 'toggle':
        input = document.createElement('button');
        input.type = 'button';
        input.textContent = descriptor.label;
        // Replace the label span with the button text so the toggle reads
        // as a single character (B / I) instead of label + button.
        wrap.removeChild(label);
        var mixed = isMixed(descriptor.prop);
        var isOn = !mixed && toggleOn(descriptor, element);
        if (mixed) input.textContent += ' · Mixed';
        input.style.cssText = [
          'border:1px solid #79889c',
          'border-radius:3px',
          'padding:1px 6px',
          'font-size:12px',
          'font-weight:600',
          'font-family:inherit',
          'cursor:pointer',
          'background:' + (isOn ? activeFill : paletteTheme.surface),
          'color:' + (isOn ? activeText : paletteTheme.text)
        ].join(';');
        input.addEventListener('click', function() {
          var nowOn = toggleOn(descriptor, paletteState.state.selectedElement);
          var next = nowOn ? descriptor.offValue : descriptor.onValue;
          input.style.background = next === descriptor.onValue ? activeFill : paletteTheme.surface;
          input.style.color = next === descriptor.onValue ? activeText : paletteTheme.text;
          edits.applyStyle(descriptor.prop, next);
        });
        wrap.appendChild(input);
        break;

      case 'swatch':
        input = document.createElement('input');
        input.type = 'color';
        var preview = document.createElement('span');
        preview.style.cssText = 'display:inline-flex;border:1px solid #79889c;border-radius:3px';
        input.style.cssText = 'width:26px;height:26px;border:none;padding:0;cursor:pointer;background:transparent';
        preview.appendChild(input);
        wrap.appendChild(preview);
        showSwatch(input, element, descriptor.prop);
        input.addEventListener('input', function() {
          if (input.disabled) return;
          edits.applyStyle(descriptor.prop, input.value);
          showSwatch(input, element, descriptor.prop);
        });
        break;

      case 'select':
        input = document.createElement('select');
        input.style.cssText = 'border:1px solid #79889c;border-radius:3px;padding:1px 2px;font-size:12px;font-family:inherit;background:' + paletteTheme.surface + ';color:' + paletteTheme.text + '';
        descriptor.options.forEach(function(opt) {
          var option = document.createElement('option');
          option.value = opt;
          option.textContent = opt;
          if (opt === shown) option.selected = true;
          input.appendChild(option);
        });
        showSelect(input, element, descriptor.prop);
        input.addEventListener('change', function() {
          edits.applyStyle(descriptor.prop, input.value);
        });
        wrap.appendChild(input);
        break;

      case 'alignpad':
        input = buildAlignPad(element);
        wrap.appendChild(input.trigger);
        wrap.appendChild(input);
        break;

      case 'action':
        input = document.createElement('button');
        input.type = 'button';
        input.textContent = descriptor.label;
        input.setAttribute('aria-label', descriptor.action === 'delete' ? 'Delete element' : descriptor.action);
        wrap.removeChild(label);
        input.style.cssText = 'border:1px solid ' + dangerText + ';color:' + dangerText + ';background:' + paletteTheme.surface + ';border-radius:3px;padding:1px 6px;font-size:12px;font-weight:600;font-family:inherit;cursor:pointer';
        if (descriptor.action === 'delete') {
          var trash = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          trash.setAttribute('width', '16');
          trash.setAttribute('height', '16');
          trash.setAttribute('viewBox', '0 0 24 24');
          trash.setAttribute('aria-hidden', 'true');
          var path = document.createElementNS(trash.namespaceURI, 'path');
          path.setAttribute('d', 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '2');
          path.setAttribute('fill', 'none');
          trash.appendChild(path);
          input.style.cssText += ';display:grid;place-items:center;border:0;padding:0';
          var cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = 'Cancel';
          cancel.style.cssText = input.style.cssText;
          function disarm() {
            input.textContent = '';
            input.appendChild(trash);
            input.style.width = '24px';
            input.setAttribute('aria-label', 'Delete element');
            cancel.remove();
          }
          disarm();
          cancel.style.padding = '0 4px';
          cancel.addEventListener('click', disarm);
          input.addEventListener('click', function() {
            if (!cancel.parentNode) {
              input.style.width = 'auto';
              input.textContent = 'Delete?';
              input.setAttribute('aria-label', 'Confirm delete');
              wrap.appendChild(cancel);
              return;
            }
            disarm();
            edits.applyAction(descriptor.action);
          });
        } else {
          input.addEventListener('click', function() {
            edits.applyAction(descriptor.action);
          });
        }
        wrap.appendChild(input);
        break;
    }

    if (descriptor.kind !== 'alignpad') {
      input.style.height = descriptor.kind === 'swatch' ? '26px' : '28px';
      if (descriptor.kind === 'scrubber') {
        input.style.boxSizing = 'border-box';
        input.style.minInlineSize = 'calc(6ch + 8px)';
      }
      input.style.minWidth = descriptor.kind === 'toggle' ? '28px' : '26px';
      input.style.fontVariantNumeric = 'tabular-nums';
      input.setAttribute('aria-label', input.getAttribute('aria-label') || wrap.title);
      if (cancel) {
        input.style.minWidth = input.style.height = cancel.style.height = '24px';
      }
    }
    return wrap;
  }

  // ---------------------------------------------------------------------------
  // Inbound design-state sync
  //
  // When the panel emits a style edit, we mirror it into the live palette
  // controls so the user sees the value update without re-fetching from the
  // DOM. The detail.source filter prevents echoes from our own dispatches.
  // applyingRemote suppresses the outbound dispatch we'd otherwise emit
  // from applyStyle, so two surfaces synced one way don't ricochet back.
  // ---------------------------------------------------------------------------
  function syncControlValue(property, value, typing) {
    if (!paletteState.state.paletteEl) return;
    // Find the descriptor whose `prop` matches the incoming property; that
    // is the only control that needs its rendered value patched.
    var descriptors = controlsFor(paletteState.state.selectedElement);
    var ctls = paletteState.state.paletteEl.querySelectorAll('[data-palette-ctl]');
    for (var i = 0; i < ctls.length; i++) {
      var input = ctls[i].querySelector('input, select, button');
      if (!input) continue;
      // Reverse-lookup: descriptor.prop is on the wrap via dataset.paletteCtl
      // → controlsForType id. We can't introspect descriptors back from DOM
      // directly, so instead we iterate the descriptor list and match by id.
      var descriptor = null;
      for (var di = 0; di < descriptors.length; di++) {
        if (descriptors[di].id === ctls[i].dataset.paletteCtl) {
          descriptor = descriptors[di];
          break;
        }
      }
      if (!descriptor || !descriptor.prop) continue;
      // Preserve partial numbers and spaces between sides while typing.
      if (typing && descriptor.prop === property && descriptor.kind === 'scrubber') {
        input.placeholder = '';
        input.title = property + ': ' + value;
        var range = ctls[i].querySelector('input[type=range]');
        if (range) range.hidden = false;
        continue;
      }
      if (descriptor.prop === 'backgroundColor' && (property === 'backgroundImage' || property === 'background')) {
        showSwatch(input, paletteState.state.selectedElement, descriptor.prop);
        continue;
      }
      if (descriptor.prop === 'padding' && (!property || /^padding/.test(property))) {
        showPadding(input, paletteState.state.selectedElement);
        continue;
      }
      if (property && descriptor.prop !== property) continue;

      // Patch the input value without firing change events that would
      // re-dispatch and create a feedback loop.
      // An empty value (an undo back to no inline style) shows what the
      // element shows now, as the fields do when the palette opens.
      // A token (var(--x)) or nothing shows as the value it resolves to.
      var shownV = value && !/^var\(/.test(String(value)) ? value : edits.computedValue(paletteState.state.selectedElement, descriptor.prop);
      if (input.tagName === 'INPUT' && input.type === 'number') {
        showNumber(input, descriptor, paletteState.state.selectedElement, shownV);
        var slider = ctls[i].querySelector('input[type=range]');
        if (slider) {
          slider.hidden = input.placeholder === 'Mixed';
          slider.value = input.value;
        }
      } else if (input.tagName === 'INPUT' && input.type === 'color') {
        showSwatch(input, paletteState.state.selectedElement, descriptor.prop);
      } else if (input.tagName === 'SELECT') {
        showSelect(input, paletteState.state.selectedElement, descriptor.prop);
      } else if (input.tagName === 'BUTTON' && descriptor.kind === 'toggle') {
        var mixed = isMixed(descriptor.prop);
        input.textContent = descriptor.label + (mixed ? ' · Mixed' : '');
        var on = !mixed && toggleOn(descriptor, paletteState.state.selectedElement);
        input.style.background = on ? activeFill : paletteTheme.surface;
        input.style.color = on ? activeText : paletteTheme.text;
      }
    }
  }

  // showScopeBadge: while the style editor edits a state or a width, the
  // palette says so, since its edits go there too.
  function showScopeBadge() {
    if (!paletteState.state.paletteEl) return;
    var pseudo = /::(?:before|after)$/.test(paletteState.state.scopeLabel);
    paletteState.state.paletteEl.style.display = pseudo ? 'none' : '';
    if (paletteState.state.paletteEl.syncSheet) paletteState.state.paletteEl.syncSheet();
    Array.prototype.forEach.call(paletteState.state.paletteEl.querySelectorAll('[data-palette-group]'), function(group) {
      group.style.display = pseudo ? 'none' : 'flex';
      group.inert = pseudo;
    });
    var b = paletteState.state.paletteEl.querySelector('[data-palette-scope]');
    var count = edits.getSelectedElements().length;
    if (!paletteState.state.scopeLabel && count < 2) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('span');
      b.dataset.paletteScope = 'true';
      b.style.cssText = 'flex-basis:100%;height:22px;line-height:22px;padding:0 8px;border-radius:6px;font-size:11px;font-weight:600;color:' + (paletteTheme.accentFg || paletteTheme.text) + ';background:' + (paletteTheme.accentBg || paletteTheme.surface) + ';font-family:inherit';
      var bank = paletteState.state.paletteEl.querySelector('[data-palette-bank]');
      bank.insertBefore(b, bank.firstChild);
    }
    b.textContent = pseudo ? 'Edit ' + paletteState.state.scopeLabel + ' in the panel' : paletteState.state.scopeLabel ? 'Editing ' + paletteState.state.scopeLabel : count + ' selected';
  }

  // refreshAlignPad re-marks the alignment pad after any edit.
  function refreshAlignPad() {
    if (!paletteState.state.paletteEl) return;
    var w = paletteState.state.paletteEl.querySelector('[data-palette-ctl="align-pad"]');
    var pad = w ? w.lastChild : null;
    if (pad && typeof pad.__agntMark === 'function') pad.__agntMark();
  }

  return {
    colorToHex: colorToHex,
    controlsFor: controlsFor,
    buildControl: buildControl,
    syncControlValue: syncControlValue,
    showScopeBadge: showScopeBadge,
    refreshAlignPad: refreshAlignPad
  };
});
