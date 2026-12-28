// Ranges, units and conversions of numeric CSS values.
window.__devtool_style_editor_part('number-values', ['state'], function(state) {
  'use strict';

  function parseNumericUnit(str) {
    var s = String(str === null || str === undefined ? '' : str).trim();
    if (!s || !NUMERIC_VALUE_RE.test(s)) return null;
    var m = /^(-?\d+\.?\d*)(px|rem|em|%|vw|vh)?$/.exec(s);
    if (!m) return null;
    return { num: parseFloat(m[1]), unit: m[2] || '' };
  }

  // Per-property range heuristics for the numeric slider.
  // Maps property name patterns to {min, max, step} in px.
  // The first matching entry wins (checked via indexOf prefix match).
  var NUMERIC_RANGES = {
    'font-size':     { min: 8,   max: 72,  step: 1 },
    'border-radius': { min: 0,   max: 50,  step: 1 },
    'padding':       { min: 0,   max: 100, step: 1 },
    'margin':        { min: 0,   max: 100, step: 1 },
    'gap':           { min: 0,   max: 64,  step: 1 },
    'row-gap':       { min: 0,   max: 64,  step: 1 },
    'column-gap':    { min: 0,   max: 64,  step: 1 },
    'opacity':       { min: 0,   max: 1,   step: 0.01 },
    'line-height':   { min: 0.5, max: 3,   step: 0.1 },
    'border-width':  { min: 0,   max: 20,  step: 1 },
    'font-weight':   { min: 100, max: 900, step: 100 },
    'letter-spacing': { min: -10, max: 20, step: 0.5 }
  };

  // Property name order for range lookup (longest prefix first to avoid
  // 'border-' matching before 'border-radius' or 'border-width').
  var NUMERIC_RANGE_KEYS = [
    'border-radius', 'border-width',
    'font-size', 'font-weight', 'letter-spacing', 'line-height',
    'padding', 'margin', 'row-gap', 'column-gap', 'gap', 'opacity'
  ];

  // line-height is a ratio when unitless and a length otherwise: a computed
  // "55px" must stay 55px, never become the ratio 55.
  var LINE_HEIGHT_LENGTH_RANGE = { min: 8, max: 160, step: 1 };
  var LINE_HEIGHT_EM_RANGE = { min: 0.5, max: 6, step: 0.05 };

  // Unit conversion factors relative to px.
  // rem and em are approximated at 16px base.
  var UNIT_PX_FACTORS = {
    'px': 1,
    'rem': 16,
    'em': 16,
    '%': 1
  };

  // Look up the range heuristics for a given CSS property name.
  // For custom properties (--*), infers a range of 0 to 4x the current value
  // (minimum range of 0-100 when the value is 0).
  // Returns {min, max, step}.
  // getRangeForProperty: the px ranges below, rescaled for rem/em (16px
  // base) and % so a 1.25rem or 33.3% value keeps its precision instead of
  // rounding to the px step.
  function getRangeForProperty(property, currentValue, unit) {
    var r = pxRangeForProperty(property, currentValue, unit);
    if (property === 'line-height') return r;
    if (unit === 'rem' || unit === 'em') {
      return { min: r.min / 16, max: Math.max(r.max / 16, Math.abs(parseFloat(currentValue) || 0) * 2), step: 0.05 };
    }
    if (unit === '%') return { min: Math.min(0, r.min), max: Math.max(100, parseFloat(currentValue) || 0), step: 0.1 };
    return r;
  }

  function pxRangeForProperty(property, currentValue, unit) {
    if (property === 'line-height' && unit) {
      return unit === 'px' ? LINE_HEIGHT_LENGTH_RANGE : LINE_HEIGHT_EM_RANGE;
    }
    // Check known properties
    for (var i = 0; i < NUMERIC_RANGE_KEYS.length; i++) {
      var key = NUMERIC_RANGE_KEYS[i];
      if (property === key || property.indexOf(key) === 0) {
        return NUMERIC_RANGES[key];
      }
    }

    // Custom properties: infer from current value
    if (property.indexOf('--') === 0) {
      var num = parseFloat(currentValue);
      if (isNaN(num) || num === 0) {
        return { min: 0, max: 100, step: 1 };
      }
      var absVal = Math.abs(num);
      return { min: 0, max: Math.round(absVal * 4), step: absVal >= 1 ? 1 : 0.01 };
    }

    // Fallback: infer from current value
    var fallback = parseFloat(currentValue);
    if (isNaN(fallback) || fallback === 0) {
      return { min: 0, max: 100, step: 1 };
    }
    var absFb = Math.abs(fallback);
    return { min: 0, max: Math.round(absFb * 4), step: absFb >= 1 ? 1 : 0.01 };
  }

  // Convert a numeric value from one unit to another.
  // Both units must be keys in UNIT_PX_FACTORS.
  // For '%' conversion, the value is kept as-is (no meaningful px equivalent).
  // unitPx: how many px one `unit` is for the selected element and
  // property: rem from the root's font size, em from the element's own (its
  // parent's for font-size), % from the parent's width (its font size for
  // font-size, its own for line-height).
  function unitPx(unit, property, board) {
    var el = board ? board.selectedElement() : state.selectedElement;
    var fs = function(n) { try { return parseFloat(getComputedStyle(n).fontSize) || 16; } catch (e) { return 16; } };
    if (unit === 'px' || !unit) return 1;
    if (unit === 'rem') return fs(document.documentElement);
    if (!el) return UNIT_PX_FACTORS[unit] || 1;
    var parent = el.parentElement || document.documentElement;
    if (unit === 'em') return property === 'font-size' ? fs(parent) : fs(el);
    if (unit === '%') {
      if (property === 'font-size') return fs(parent) / 100;
      if (property === 'line-height') return fs(el) / 100;
      var w = parent.getBoundingClientRect ? parent.getBoundingClientRect().width : 0;
      return w > 0 ? w / 100 : 1;
    }
    return UNIT_PX_FACTORS[unit] || 1;
  }

  function convertUnit(value, fromUnit, toUnit, property, board) {
    if (fromUnit === toUnit) return value;
    // Convert to px first, then to target unit
    var pxValue = value * unitPx(fromUnit, property, board);
    var result = pxValue / unitPx(toUnit, property, board);
    // Round to avoid floating point noise
    return Math.round(result * 100) / 100;
  }

  // Regex for numeric values with optional CSS unit.
  var NUMERIC_VALUE_RE = /^-?\d+\.?\d*(px|rem|em|%|vw|vh)?$/;

  return {
    parseNumericUnit: parseNumericUnit,
    UNIT_PX_FACTORS: UNIT_PX_FACTORS,
    getRangeForProperty: getRangeForProperty,
    convertUnit: convertUnit,
    NUMERIC_VALUE_RE: NUMERIC_VALUE_RE
  };
});
