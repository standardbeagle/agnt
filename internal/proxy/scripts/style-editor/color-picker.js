// The color picker.
window.__devtool_style_editor_part('color-picker', [
  'theme', 'color-values', 'editor'
], function(
  theme, colorValues, editor
) {
  'use strict';

  var TOKENS = theme.TOKENS;

  // ColorPicker(value, onChange) — Reusable color picker control.
  // Returns a DOM element containing a native color swatch, hex text input,
  // and an opacity slider when the original value uses rgba/hsla format.
  // onChange receives the new color string in the original format.
  function ColorPicker(value, onChange, board) {
    var original = value;
    if (board) value = board.resolved;
    var format = colorValues.detectColorFormat(value) || 'hex6';
    var parsed = colorValues.parseColor(value);
    if (!parsed) {
      parsed = { r: 0, g: 0, b: 0, a: 1 };
    }

    var hasAlpha = (!board || !!original) && (format === 'rgba' || format === 'hsla' || format === 'hex8');
    var debounceTimer = null;

    function debouncedOnChange(newRgba) {
      if (board) return board.preview(colorValues.formatColor(newRgba, format));
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function() {
        if (typeof onChange === 'function') {
          onChange(colorValues.formatColor(newRgba, format));
        }
      }, 16);
    }

    // Container: single non-wrapping swatch + hex row (plus opacity row for alpha formats)
    var container = document.createElement('div');
    var mainRow;
    if (hasAlpha) {
      container.style.cssText = [
        'display: flex',
        'flex-direction: column',
        'gap: 4px',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');
      mainRow = document.createElement('div');
      mainRow.setAttribute('data-color-main-row', '1');
      mainRow.style.cssText = [
        'display: flex',
        'align-items: center',
        'gap: 4px',
        'flex-wrap: nowrap',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');
      container.appendChild(mainRow);
    } else {
      container.setAttribute('data-color-main-row', '1');
      container.style.cssText = [
        'display: flex',
        'align-items: center',
        'gap: 4px',
        'flex-wrap: nowrap',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');
      mainRow = container;
    }

    // Single native color input (the sole swatch)
    var colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.setAttribute('data-color-swatch', '1');
    colorInput.value = colorValues.rgbaToHex6(parsed);
    colorInput.style.cssText = [
      'width: 24px',
      'min-width: 24px',
      'height: 22px',
      'padding: 0',
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'cursor: pointer',
      'background: none',
      'flex-shrink: 0',
      'box-sizing: border-box'
    ].join(';');
    if (board && parsed.a < 1) {
      // Keep the native picker clickable over the same checker as Inspect.
      var swatch = mainRow.appendChild(editor.ui.swatch(value, 22));
      colorInput.style.cssText += ';position:absolute;inset:0;opacity:0';
      swatch.appendChild(colorInput);
    } else mainRow.appendChild(colorInput);

    // Hex text input
    var hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.value = colorValues.rgbaToHex6(parsed);
    hexInput.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 5px',
      'flex: 1 1 0',
      'min-width: 0',
      'width: 0',
      'max-width: 100%',
      'outline: none',
      'box-sizing: border-box'
    ].join(';');
    hexInput.addEventListener('focus', function() {
      hexInput.style.borderColor = TOKENS.colors.primary;
    });
    hexInput.addEventListener('blur', function() {
      hexInput.style.borderColor = TOKENS.colors.border;
    });
    mainRow.appendChild(hexInput);

    // Opacity slider row (only for rgba/hsla/hex8)
    var opacitySlider = null;
    var opacityLabel = null;
    if (hasAlpha) {
      var opacityRow = document.createElement('div');
      opacityRow.style.cssText = [
        'display: flex',
        'align-items: center',
        'gap: 6px',
        'flex-wrap: nowrap',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');

      var opacityText = document.createElement('span');
      opacityText.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.textMuted,
        'flex-shrink: 0'
      ].join(';');
      opacityText.textContent = board ? 'Alpha' : 'Opacity';
      opacityRow.appendChild(opacityText);

      opacitySlider = document.createElement('input');
      opacitySlider.type = 'range';
      opacitySlider.min = '0';
      opacitySlider.max = '1';
      opacitySlider.step = '0.01';
      opacitySlider.value = String(parsed.a);
      opacitySlider.style.cssText = [
        'flex: 1',
        'min-width: 0',
        'height: 4px',
        'cursor: pointer'
      ].join(';');
      opacityRow.appendChild(opacitySlider);

      opacityLabel = document.createElement('span');
      opacityLabel.style.cssText = [
        'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        'font-size: 11px',
        'color: ' + TOKENS.colors.text,
        'min-width: 32px',
        'text-align: right',
        'flex-shrink: 0'
      ].join(';');
      opacityLabel.textContent = String(parsed.a);
      opacityRow.appendChild(opacityLabel);

      container.appendChild(opacityRow);
    }

    // Sync all controls from a new rgba value
    function syncControls(rgba) {
      colorInput.value = colorValues.rgbaToHex6(rgba);
      hexInput.value = colorValues.rgbaToHex6(rgba);
      if (opacitySlider) {
        opacitySlider.value = String(rgba.a);
        opacityLabel.textContent = String(rgba.a);
      }
    }

    // Color input change
    colorInput.addEventListener('input', function() {
      var newParsed = colorValues.parseColor(colorInput.value);
      if (newParsed) {
        if (hasAlpha) {
          newParsed.a = parseFloat(opacitySlider.value);
        }
        parsed = newParsed;
        hexInput.value = colorValues.rgbaToHex6(parsed);
        debouncedOnChange(parsed);
      }
    });

    // Hex input commit on Enter or blur
    function commitHexInput() {
      // A token typed in the field is applied as written.
      if (/^var\(--[\w-]+\)$/.test(hexInput.value.trim())) {
        if (typeof onChange === 'function') onChange(hexInput.value.trim());
        return;
      }
      // A hex typed in is sent as typed, not converted to rgb().
      var typedHex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hexInput.value.trim()) ? hexInput.value.trim().toLowerCase() : '';
      if (typedHex && !hasAlpha) {
        var tp = colorValues.parseColor(typedHex);
        if (tp) { parsed = tp; syncControls(parsed); }
        if (typeof onChange === 'function') onChange(typedHex);
        return;
      }
      var newParsed = colorValues.parseColor(hexInput.value);
      if (newParsed) {
        if (hasAlpha) {
          newParsed.a = parseFloat(opacitySlider.value);
        }
        parsed = newParsed;
        syncControls(parsed);
        debouncedOnChange(parsed);
      } else {
        // Revert to last valid value
        hexInput.value = colorValues.rgbaToHex6(parsed);
      }
    }

    if (board) {
      // Keep the authored text, including a token, until an explicit edit.
      hexInput.value = original;
      hexInput.setAttribute('aria-label', board.property);
      colorInput.setAttribute('aria-label', (hasAlpha ? 'Choose RGB for ' : 'Choose ') + board.property);
      if (!colorValues.parseColor(value)) {
        colorInput.remove();
        if (value) mainRow.insertBefore(editor.ui.swatch(value, 18), hexInput);
      }
      hexInput.onchange = function() { onChange(hexInput.value); };
      hexInput.onkeydown = function(e) {
        if (e.key === 'Enter') { e.preventDefault(); hexInput.blur(); }
      };
      colorInput.onchange = function() {
        parsed = colorValues.parseColor(colorInput.value);
        if (hasAlpha) parsed.a = Number(opacitySlider.value);
        onChange(colorValues.formatColor(parsed, format));
      };
      if (opacitySlider) {
        opacitySlider.setAttribute('aria-label', board.property + ' alpha');
        opacitySlider.onchange = function() {
          parsed.a = Number(opacitySlider.value);
          onChange(colorValues.formatColor(parsed, format));
        };
      }
    } else hexInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitHexInput();
      }
    });
    if (!board) hexInput.addEventListener('blur', commitHexInput);

    // Opacity slider change
    if (opacitySlider) {
      opacitySlider.addEventListener('input', function() {
        parsed.a = colorValues.clampNum(parseFloat(opacitySlider.value), 0, 1);
        opacityLabel.textContent = String(parsed.a);
        debouncedOnChange(parsed);
      });
    }

    return container;
  }

  return {
    ColorPicker: ColorPicker
  };
});
