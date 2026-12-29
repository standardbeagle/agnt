// Chooses and builds the control for a property, including those from extensions.
window.__devtool_style_editor_part('value-controls', [
  'theme', 'state', 'css-syntax', 'color-values', 'number-values', 'gradient-values', 'grid-values',
  'kit', 'change-ledger', 'page-selection', 'visual-guards', 'color-picker', 'number-controls',
  'font-catalog', 'font-picker', 'shadow-control', 'gradient-control', 'style-edits', 'panel-tools',
  'editor'
], function(
  theme, state, cssSyntax, colorValues, numberValues, gradientValues, gridValues, kit, changeLedger,
  pageSelection, visualGuards, colorPicker, numberControls, fontCatalog, fontPicker, shadowControl,
  gradientControl, styleEdits, panelTools, editor
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var NUMERIC_VALUE_RE = numberValues.NUMERIC_VALUE_RE;

  var STRUCTURED_PROPERTIES = {
    'filter': true, 'backdrop-filter': true, 'transform': true,
    'transition': true, 'animation': true, 'animation-name': true,
    'box-shadow': true,
    'text-shadow': true,
    'mix-blend-mode': true, 'background-blend-mode': true, 'isolation': true,
    'background-image': true, 'clip-path': true, 'mask-image': true,
    'grid-template-columns': true,
    'grid-template-rows': true,
    'grid-template-areas': true,
    'font-family': true
  };

  // Known enum value lists for CSS properties with discrete options.
  var ENUM_VALUES = {
    'mask-mode': ['match-source', 'alpha', 'luminance'],
    'mask-repeat': ['repeat', 'no-repeat', 'repeat-x', 'repeat-y', 'round', 'space'],
    'display': ['none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid'],
    'position': ['static', 'relative', 'absolute', 'fixed', 'sticky'],
    'text-align': ['left', 'center', 'right', 'justify'],
    'flex-direction': ['row', 'row-reverse', 'column', 'column-reverse'],
    'justify-content': ['flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'space-evenly'],
    'align-items': ['flex-start', 'flex-end', 'center', 'stretch', 'baseline'],
    'align-self': ['auto', 'flex-start', 'flex-end', 'center', 'stretch', 'baseline'],
    'align-content': ['normal', 'flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'stretch'],
    'flex-wrap': ['nowrap', 'wrap', 'wrap-reverse'],
    'overflow': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'overflow-x': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'overflow-y': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'visibility': ['visible', 'hidden', 'collapse'],
    'cursor': ['pointer', 'default', 'text', 'move', 'not-allowed', 'grab', 'grabbing', 'zoom-in', 'zoom-out', 'crosshair', 'wait', 'help', 'progress']
  };

  // Dropdown control for enum CSS properties.
  // Renders a styled <select> that fires onChange immediately on selection.
  function DropdownControl(property, value, onChange) {
    var options = ENUM_VALUES[property] || [];

    var select = document.createElement('select');
    select.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'cursor: pointer',
      'width: 100%',
      'box-sizing: border-box'
    ].join(';');

    // Populate options; include the current value even if not in the enum list
    var valueInList = false;
    for (var i = 0; i < options.length; i++) {
      var opt = document.createElement('option');
      opt.value = options[i];
      opt.textContent = options[i];
      if (options[i] === value) {
        opt.selected = true;
        valueInList = true;
      }
      select.appendChild(opt);
    }
    if (!valueInList && value) {
      var customOpt = document.createElement('option');
      customOpt.value = value;
      customOpt.textContent = value;
      customOpt.selected = true;
      select.insertBefore(customOpt, select.firstChild);
    }

    select.addEventListener('focus', function() {
      select.style.borderColor = TOKENS.colors.primary;
    });
    select.addEventListener('blur', function() {
      select.style.borderColor = TOKENS.colors.border;
    });
    select.addEventListener('change', function() {
      if (typeof onChange === 'function') {
        onChange(select.value);
      }
    });

    return select;
  }

  // Plain text input for CSS values that don't match any specific control.
  // Commits on Enter or blur; Escape reverts to the last applied value.
  function TextInput(value, onChange, wrap) {
    var lastApplied = value;

    var input = document.createElement(wrap ? 'textarea' : 'input');
    if (wrap) input.rows = 1;
    else input.type = 'text';
    input.value = value;
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'width: 100%',
      'box-sizing: border-box',
      'transition: border-color 0.15s ease'
    ].join(';');

    input.setCommittedValue = function(v) { lastApplied = input.value = v; };
    function commit() {
      var v = input.value;
      if (v !== lastApplied) {
        lastApplied = v;
        if (typeof onChange === 'function') {
          onChange(v);
        }
      }
    }

    input.addEventListener('focus', function() {
      input.style.borderColor = TOKENS.colors.primary;
    });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commit();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        if (wrap) e.preventDefault();
        commit();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    return input;
  }

  // Shorthand CSS properties that accept multi-value (top right bottom left) input.
  var SHORTHAND_PROPERTIES = [
    'margin', 'padding', 'border-radius'
  ];

  // Properties that accept unitless 0-1 float values.
  var UNITLESS_FLOAT_PROPERTIES = [
    'opacity', 'line-height'
  ];

  function redesignTool(prop) {
    if (/^grid-(column|row|area)(-|$)/.test(prop)) return prop.split('-').slice(0, 2).join('-');
    if (/^grid-template-(columns|rows|areas)$/.test(prop)) return prop;
    if (/^mask(-|$)/.test(prop)) return 'mask-image';
    if (prop === 'animation-name') return 'keyframes';
    if (/^(animation|transition)(-|$)/.test(prop)) return prop.split('-')[0];
    if (/^(clip-path|mix-blend-mode|background-blend-mode|isolation|(backdrop-)?filter|transform(-origin|-style)?|perspective(-origin)?|backface-visibility|translate|rotate|scale)$/.test(prop)) return prop;
  }

  function redesignControl(prop, value, tool, onChange, mixed) {
    var wrap = document.createElement('div');
    wrap.style.cssText = ui.row + 'flex-wrap:wrap;width:100%;min-width:0';
    // Keep the whole CSS value above the button. Wrap between tracks.
    var input = wrap.appendChild(TextInput(mixed ? '' : value, onChange, true));
    input.style.cssText += ';flex:1 1 100%;min-width:0;min-height:28px;field-sizing:content;resize:vertical;overflow-wrap:normal';
    input.setAttribute('aria-label', prop);
    if (mixed) {
      input.placeholder = 'Mixed';
      input.dataset.mixedInput = '1';
    }
    wrap.setCommittedValue = input.setCommittedValue;
    var open = wrap.appendChild(ui.button('Open in Redesign', function(e) {
      e.stopPropagation();
      panelTools.startRedesign(open, tool);
    }));
    open.style.cssText += ';font-size:11px;height:24px;padding:0 5px';
    open.dataset.redesignProperty = prop;
    return wrap;
  }

  // Detect the appropriate control type for a CSS property and value.
  function detectControlType(property, value) {
    if (/^(mix-blend-mode|background-blend-mode|isolation)$/.test(property)) return { type: 'blend' };
    if (property === 'clip-path') return { type: 'clip' };
    if (/^(backdrop-)?filter$/.test(property)) return { type: 'filter' };
    if (/^(transform(-origin|-style)?|perspective(-origin)?|backface-visibility|translate|rotate|scale)$/.test(property)) return { type: 'transform' };
    if (property === 'animation-name') return { type: 'keyframes' };
    if (/^(transition|animation)$/.test(property)) return { type: 'motion' };
    var v = (value || '').trim();

    // 0. font-family -> FontPicker
    if (property === 'font-family') {
      return { type: 'font', config: {} };
    }

    // 0b. box-shadow and text-shadow -> ShadowControl
    if (property === 'box-shadow' || property === 'text-shadow') {
      return { type: 'shadow', config: { isTextShadow: property === 'text-shadow' } };
    }

    // 0c. background-image -> GradientControl
    if (property === 'background-image' || property === 'mask-image') {
      return { type: 'gradient', config: {} };
    }

    // 0d. grid-template-columns and grid-template-rows -> GridTracksControl
    if (property === 'grid-template-columns' || property === 'grid-template-rows') {
      return { type: 'tracks', config: {} };
    }

    // 1. Enum properties -> DropdownControl
    if (ENUM_VALUES[property]) {
      return { type: 'dropdown', config: { options: ENUM_VALUES[property] } };
    }

    // 2. Shorthand properties -> MultiValueInput
    for (var si = 0; si < SHORTHAND_PROPERTIES.length; si++) {
      if (property === SHORTHAND_PROPERTIES[si]) {
        return { type: 'multivalue', config: {} };
      }
    }

    // 3. Color values -> ColorPicker
    if (colorValues.detectColorFormat(v) || /^oklch\(/i.test(v)) {
      return { type: 'color', config: { format: colorValues.detectColorFormat(v) } };
    }

    // Keep CSS keywords intact until the first numeric edit.
    var ratio = /^(line-height|opacity|font-weight|z-index|flex-grow|flex-shrink|order)$/.test(property);
    var length = /^(?:letter-spacing|word-spacing|font-size|(?:min-|max-)?(?:width|height)|top|left|bottom|right|(?:row-|column-)?gap|margin-.+|flex-basis|inset-.+|border-.*width)$/.test(property);
    if ((ratio || length) && /^[a-z-]+$/i.test(v)) {
      return { type: 'numeric', config: { value: v, unit: ratio ? '' : 'px' } };
    }

    // 4. Numeric + unit values -> NumericSlider
    if (NUMERIC_VALUE_RE.test(v)) {
      var numMatch = v.match(/^(-?\d+\.?\d*)(px|rem|em|%|vw|vh)?$/);
      var numVal = parseFloat(numMatch[1]);
      var numUnit = numMatch[2] || '';
      var numRange = numberValues.getRangeForProperty(property, numVal, numUnit);
      return { type: 'numeric', config: { value: numVal, unit: numUnit, range: numRange } };
    }

    // 5. Unitless float properties (opacity, line-height) -> NumericSlider
    //    Checked after unit regex so "24px" still gets the unit path above.
    for (var fi = 0; fi < UNITLESS_FLOAT_PROPERTIES.length; fi++) {
      if (property === UNITLESS_FLOAT_PROPERTIES[fi]) {
        var floatRange = numberValues.getRangeForProperty(property, v);
        return { type: 'numeric', config: { value: parseFloat(v) || 0, unit: '', range: floatRange } };
      }
    }

    // 6. Fallback -> TextInput
    return { type: 'text', config: {} };
  }

  // Create and return the correct DOM control element for a CSS property and value.
  // onChange receives the new value string when the user edits.
  function renderControl(property, value, onChange) {
    var detected = detectControlType(property, value);
    switch (detected.type) {
      case 'font':
        return fontPicker.FontPicker(value, onChange);
      case 'shadow':
        return shadowControl.ShadowControl(property, value, onChange);
      case 'gradient':
        return gradientControl.GradientControl(property, value, onChange);
      case 'dropdown':
        return DropdownControl(property, value, onChange);
      case 'multivalue':
        return numberControls.MultiValueInput(property, value, onChange);
      case 'color':
        var authored = state.selectedElement && visualGuards.readVisualSourceValue(state.selectedElement, property) || value;
        var picker;
        if (/^(oklch|hsla?)\(/i.test(authored) || !colorValues.parseColor(value) ||
            state.selectedElement && /hsla?\(/i.test(changeLedger.getLedger(state.selectedElement, true).authoredInline) && /^rgb/.test(authored)) {
          picker = document.createElement('div');
          picker.style.cssText = ui.row + 'width:100%';
          picker.appendChild(ui.colorButton(authored, function() { models.click(); }));
        } else {
          picker = colorPicker.ColorPicker(value, onChange);
        }
        var models = ui.button('Mix', function() {
          editor.loadExtension('colour').then(function(api) {
            if (models.isConnected) api.open(models, property, onChange);
          }, function() {});
        });
        models.dataset.colourModels = '';
        models.title = 'Hex/RGB, HSL, OKLCH and contrast';
        (picker.querySelector('[data-color-main-row]') || picker).appendChild(models);
        return picker;
      case 'numeric':
        return numberControls.NumericSlider(property, detected.config.value, detected.config.unit, onChange);
      case 'text':
        return TextInput(value, onChange);
      default:
        return TextInput(value, onChange);
    }
  }

  function compoundSummary(property, raw) {
    if (!raw || raw === 'none') return 'None';
    var parts = cssSyntax.splitSelectorList(raw);
    function count(noun) { return parts.length + ' ' + noun + (parts.length > 1 ? 's' : ''); }
    if (property === 'clip-path') {
      var shape = raw.match(/([a-z-]+)\(/i);
      if (shape) return shape[1] === 'polygon' ? 'Polygon · ' + raw.replace(/(?:evenodd|nonzero)\s*,/, '').split(',').length + ' points' : shape[1];
    }
    if (/shadow$/.test(property)) return count('shadow');
    if (property === 'background-image' || property === 'mask-image') {
      if (parts.length > 1) return count('layer');
      var model = gradientValues.parseBackgroundImage(raw);
      var layer = model && model.layers[0];
      if (layer && layer.stops) return gradientValues.gradientSummary(layer);
      if (/^url\(/.test(raw)) return 'Image';
    }
    if (property === 'font-family') return fontCatalog.stripFontQuotes(parts[0].trim()) + (parts.length > 1 ? ' + ' + (parts.length - 1) : '');
    if (/^(transition|animation)$/.test(property)) {
      if (parts.length > 1) return count(property);
      var duration = raw.match(/\b[\d.]+m?s\b/);
      var name = raw.replace(/\b(?:ease(?:-in-out|-in|-out)?|linear|infinite|alternate|normal|running|both|forwards|backwards|none|[\d.]+m?s)\b/g, '').trim().split(/\s+/)[0];
      return (name || property) + (duration ? ' · ' + duration[0] : '') + (/\binfinite\b/.test(raw) ? ' ∞' : '');
    }
    if (property === 'grid-template-areas') {
      var rows = raw.match(/"[^"]*"|'[^']*'/g);
      if (rows) return rows.length + ' × ' + rows[0].slice(1, -1).trim().split(/\s+/).length + ' grid';
    }
    if (/^grid-template-(columns|rows)$/.test(property)) {
      var tracks = gridValues.parseTrackList(raw);
      if (tracks && tracks.items && tracks.items.length > 2) return tracks.items.length + ' tracks';
    }
    if (/filter$|^transform$/.test(property)) {
      var items = cssSyntax.groupSegmentItems(cssSyntax.cssTokenize(raw));
      if (items) return items.map(function(item) {
        return raw.slice(item.start, item.end).replace(/^([\w-]+)\((.*)\)$/, '$1 $2');
      }).join(' · ');
    }
    return raw;
  }

  // Reuse the editor's validated input. Effects may replace the summary
  // when undo rebuilds a row, while keeping the same popover open.
  function mountEditorCSS(summary, menu) {
    var label = menu.querySelector('[data-editor-css]');
    if (!label) {
      label = document.createElement('label');
      label.setAttribute('data-editor-css', '');
      label.style.cssText = ui.row + 'flex:1;gap:6px;white-space:nowrap;overflow-wrap:normal';
      var footer = menu.querySelector('[data-area-footer]') || menu.appendChild(ui.toolbar());
      footer.appendChild(label);
    }
    if (!label.contains(summary.cssInput)) {
      label.textContent = 'CSS';
      summary.cssInput.style.flex = '1 1 0';
      summary.cssInput.style.minWidth = '0';
      label.appendChild(summary.cssInput);
    }
    if (summary.focusCSS) {
      summary.focusCSS = false;
      summary.cssInput.focus();
      summary.cssInput.select();
    }
  }

  function fallbackToCSS(button) {
    if (button.cssInput) button.replaceWith(button.cssInput);
    else button.remove();
  }

  // Retain each editor's own input and commit/validation path. The raw
  // field is available while editing and directly from the keyboard (F2).
  function compoundControl(property, value, onChange) {
    var button;
    function commit(next, opts) {
      if (button) paint(next);
      onChange(next, opts);
    }
    var control = renderControl(property, value, commit);
    button = control.querySelector('button[aria-haspopup]');
    if (!button) return control; // The visual guard chose a text-only fallback.
    var input = control.querySelector('input');
    input.remove();
    input.setAttribute('aria-label', property + ' CSS');
    input.style.height = '28px';
    button.cssInput = input;
    button.dataset.compoundSummary = property;
    button.setAttribute('aria-keyshortcuts', 'F2');
    button.onkeydown = function(e) {
      if (e.key !== 'F2') return;
      e.preventDefault();
      button.focusCSS = true;
      button.click();
    };
    // Reopen from the newly committed CSS instead of leaving stale visual
    // controls that could overwrite a typed edit.
    var beforeEdit;
    input.addEventListener('focus', function() { beforeEdit = button.title; });
    input.addEventListener('blur', function() {
      if (input.isConnected && input.closest('[data-editor-css]') && beforeEdit !== button.title && state.activeMenuCloser) {
        state.activeMenuCloser(false);
      }
    });
    button.style.cssText = 'display:flex;align-items:center;gap:6px;width:100%;height:28px;min-width:0;border:1px solid #79889c;border-radius:6px;cursor:pointer;padding:0 8px;text-align:left;font:12px system-ui;color:' + TOKENS.colors.text + ';background:' + TOKENS.colors.surface;
    function paint(text) {
      button.title = text || 'none';
      button.textContent = '';
      if (/shadow$|^(background|mask)-image$/.test(property)) {
        var chip = document.createElement('span');
        chip.style.cssText = 'width:16px;height:16px;flex:none;border-radius:3px;background:repeating-conic-gradient(#cbd5e1 0% 25%,white 0% 50%) 0 0/8px 8px';
        var preview = document.createElement('span');
        preview.style.cssText = 'display:block;height:100%;border-radius:3px';
        if (/gradient\(/.test(text) && !/url\(/.test(text)) preview.style.backgroundImage = text;
        else if (/shadow$/.test(property)) {
          var color = text.match(/rgba?\([^)]+\)|#[\da-f]+/i);
          if (color) preview.style.backgroundColor = color[0];
        }
        chip.appendChild(preview);
        button.appendChild(chip);
      }
      var label = document.createElement('span');
      label.style.cssText = 'flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      label.textContent = compoundSummary(property, text);
      if (property === 'background-image') button.setAttribute('aria-label', label.textContent);
      if (property === 'background-image' && /gradient\(/.test(text)) {
        gradientControl.updateGradientLabel(label);
        label.style.cssText = 'flex:1;white-space:normal;line-height:16px;overflow-wrap:anywhere';
        button.style.height = 'auto';
      }
      button.appendChild(label);
      button.appendChild(document.createTextNode('▾'));
    }
    button.refreshSummary = function() { paint(input.value); };
    paint(value || '');
    return control;
  }

  // renderControlForRow wraps renderControl with Mixed states when multiple
  // selected elements disagree on a property.
  function renderControlForRow(property, value, onChange, multiInfo) {
    if (state.editTarget && multiInfo && !multiInfo.mixed) value = multiInfo.primaryValue;
    var tool = redesignTool(property);
    if (tool) return redesignControl(property, value, tool, onChange, multiInfo && multiInfo.mixed);
    if (!multiInfo || !multiInfo.mixed) {
      if (STRUCTURED_PROPERTIES[property] || /^(transform-origin|transform-style|perspective(-origin)?|backface-visibility|translate|rotate|scale)$/.test(property)) {
        return compoundControl(property, multiInfo && multiInfo.primaryValue || value, onChange);
      }
      return renderControl(property, value, onChange);
    }

    // Structured row: show "Mixed: N different values" with two choices.
    if (STRUCTURED_PROPERTIES[property]) {
      var sWrap = document.createElement('div');
      sWrap.setAttribute('data-mixed-structured', '1');
      sWrap.setAttribute('data-mixed-count', String(multiInfo.distinctCount));
      sWrap.style.cssText = 'display: flex; flex-direction: column; gap: 4px; width: 100%;';

      var labelEl = document.createElement('span');
      labelEl.setAttribute('data-mixed-label', '1');
      labelEl.style.cssText = [
        'font-size: 11px',
        'font-style: italic',
        'color: ' + TOKENS.colors.textMuted
      ].join(';');
      labelEl.textContent = 'Mixed: ' + multiInfo.distinctCount + ' different values';
      sWrap.appendChild(labelEl);

      var btnRow = document.createElement('div');
      btnRow.style.cssText = 'display: flex; flex-wrap: wrap; gap: 4px;';

      var setAllBtn = document.createElement('button');
      setAllBtn.type = 'button';
      setAllBtn.setAttribute('data-mixed-set-all', '1');
      setAllBtn.textContent = "Set all to this element's value";
      setAllBtn.style.cssText = [
        'font-size: 11px', 'padding: 2px 6px', 'cursor: pointer',
        'border-radius: ' + TOKENS.radius.sm,
        'border: 1px solid ' + TOKENS.colors.primary,
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.primary
      ].join(';');
      setAllBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        var primary = state.selectedElement;
        if (!primary) return;
        var primaryVal = styleEdits.readElementPropertyForMulti(primary, property);
        if (!primaryVal) primaryVal = getComputedStyle(primary).getPropertyValue(property).trim();
        if (typeof onChange === 'function') {
          onChange(primaryVal, { commitStep: true });
        }
      });

      var editOneBtn = document.createElement('button');
      editOneBtn.type = 'button';
      editOneBtn.setAttribute('data-mixed-edit-one', '1');
      editOneBtn.textContent = 'Edit one at a time';
      editOneBtn.style.cssText = [
        'font-size: 11px', 'padding: 2px 6px', 'cursor: pointer',
        'border-radius: ' + TOKENS.radius.sm,
        'border: 1px solid ' + TOKENS.colors.border,
        'background: transparent',
        'color: ' + TOKENS.colors.textMuted
      ].join(';');
      editOneBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        pageSelection.narrowSelectionToPrimary();
      });

      btnRow.appendChild(setAllBtn);
      btnRow.appendChild(editOneBtn);
      sWrap.appendChild(btnRow);
      return sWrap;
    }

    var detected = detectControlType(property, value);
    if (detected.type === 'dropdown') {
      var sel = DropdownControl(property, '', onChange);
      sel.setAttribute('data-mixed-input', '1');
      var mixedOpt = document.createElement('option');
      mixedOpt.value = '';
      mixedOpt.textContent = 'Mixed';
      mixedOpt.disabled = true;
      mixedOpt.selected = true;
      sel.insertBefore(mixedOpt, sel.firstChild);
      return sel;
    }

    var wrap = document.createElement('div');
    wrap.setAttribute('data-mixed-scalar', '1');
    wrap.style.cssText = 'display: flex; align-items: center; gap: 4px; width: 100%;';

    var input = document.createElement('input');
    input.type = 'text';
    input.value = '';
    input.placeholder = 'Mixed';
    input.setAttribute('data-mixed-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var committed = '';
    function commitMixed() {
      var raw = String(input.value || '').trim();
      if (!raw || raw === committed) return;
      var out = raw;
      if (detected.type === 'numeric' && /^-?\d+\.?\d*$/.test(raw) && multiInfo.commonUnit) {
        out = raw + multiInfo.commonUnit;
      }
      committed = raw;
      if (typeof onChange === 'function') {
        onChange(out, { commitStep: true });
      }
    }

    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitMixed();
    });
    input.addEventListener('change', function() { commitMixed(); });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        commitMixed();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = '';
        input.blur();
      }
    });

    wrap.appendChild(input);
    return wrap;
  }

  return {
    STRUCTURED_PROPERTIES: STRUCTURED_PROPERTIES,
    DropdownControl: DropdownControl,
    TextInput: TextInput,
    detectControlType: detectControlType,
    renderControl: renderControl,
    mountEditorCSS: mountEditorCSS,
    fallbackToCSS: fallbackToCSS,
    renderControlForRow: renderControlForRow
  };
});
