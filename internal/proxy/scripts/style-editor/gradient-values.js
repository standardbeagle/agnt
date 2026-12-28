// Reads and writes background-image and its gradients (CSS Images 3 and 4) as layers.
window.__devtool_style_editor_part('gradient-values', [
  'css-syntax', 'color-values', 'shadow-values', 'stylesheets'
], function(
  cssSyntax, colorValues, shadowValues, stylesheets
) {
  'use strict';

  var SHADOW_LENGTH_UNITS = shadowValues.SHADOW_LENGTH_UNITS;
  var SHADOW_COLOR_FUNCTIONS = shadowValues.SHADOW_COLOR_FUNCTIONS;
  var SHADOW_NESTED_COLOR_FUNCTIONS = shadowValues.SHADOW_NESTED_COLOR_FUNCTIONS;

  var GRADIENT_ANGLE_UNITS = { deg: true, rad: true, grad: true, turn: true };

  var GRADIENT_RECT_SPACES = {
    srgb: true, 'srgb-linear': true, 'display-p3': true, 'a98-rgb': true,
    'prophoto-rgb': true, rec2020: true, lab: true, oklab: true,
    xyz: true, 'xyz-d50': true, 'xyz-d65': true
  };

  var GRADIENT_POLAR_SPACES = {
    hsl: true, hwb: true, lch: true, oklch: true
  };

  var GRADIENT_HUE_METHODS = {
    shorter: true, longer: true, increasing: true, decreasing: true
  };

  var GRADIENT_RADIAL_SIZES = {
    'closest-side': true, 'closest-corner': true,
    'farthest-side': true, 'farthest-corner': true
  };

  var GRADIENT_POS_KEYWORDS = {
    left: true, right: true, top: true, bottom: true, center: true
  };

  var GRADIENT_MATH_FUNCTIONS = {
    calc: true, min: true, max: true, clamp: true
  };

  var GRADIENT_OTHER_IMAGE_FUNCTIONS = {
    'image-set': true, '-webkit-image-set': true,
    'cross-fade': true, image: true, element: true, paint: true, 'var': true
  };

  var GRADIENT_OTHER_NESTED_FUNCTIONS = {
    url: true, type: true, 'image-set': true, '-webkit-image-set': true,
    'cross-fade': true, image: true, element: true, paint: true, 'var': true,
    'linear-gradient': true, 'repeating-linear-gradient': true,
    'radial-gradient': true, 'repeating-radial-gradient': true,
    'conic-gradient': true, 'repeating-conic-gradient': true,
    rgb: true, rgba: true, hsl: true, hsla: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true,
    color: true, 'color-mix': true, 'light-dark': true,
    calc: true, min: true, max: true, clamp: true
  };

  var GRADIENT_FUNCTION_MAP = {
    'linear-gradient': { type: 'linear', repeating: false },
    'repeating-linear-gradient': { type: 'linear', repeating: true },
    'radial-gradient': { type: 'radial', repeating: false },
    'repeating-radial-gradient': { type: 'radial', repeating: true },
    'conic-gradient': { type: 'conic', repeating: false },
    'repeating-conic-gradient': { type: 'conic', repeating: true }
  };

  function isGradientAngleItem(item, raw) {
    if (!item) return false;
    if (item.kind === 'tok') {
      var t = item.token;
      if (t.type === 'dimension' && GRADIENT_ANGLE_UNITS[t.unit.toLowerCase()]) return true;
      if (t.type === 'number' && t.value === 0) return true;
      return false;
    }
    if (item.kind === 'fn' && GRADIENT_MATH_FUNCTIONS[item.name]) {
      return cssSyntax.validateNestedFunctions(item.tokens, GRADIENT_MATH_FUNCTIONS);
    }
    return false;
  }

  function isGradientLengthItem(item) {
    if (!item) return false;
    if (item.kind === 'tok') {
      var t = item.token;
      if (t.type === 'dimension' && SHADOW_LENGTH_UNITS[t.unit.toLowerCase()]) return true;
      if (t.type === 'number' && t.value === 0) return true;
      return false;
    }
    if (item.kind === 'fn' && GRADIENT_MATH_FUNCTIONS[item.name]) {
      return cssSyntax.validateNestedFunctions(item.tokens, GRADIENT_MATH_FUNCTIONS);
    }
    return false;
  }

  function isGradientLengthPctItem(item) {
    if (!item) return false;
    if (item.kind === 'tok' && item.token.type === 'percentage') return true;
    return isGradientLengthItem(item);
  }

  function isGradientAnglePctItem(item, raw) {
    if (!item) return false;
    if (item.kind === 'tok' && item.token.type === 'percentage') return true;
    return isGradientAngleItem(item, raw);
  }

  function isGradientColorItem(item) {
    if (!item) return false;
    if (item.kind === 'tok') {
      var t = item.token;
      if (t.type === 'hash') {
        return /^([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t.value);
      }
      if (t.type === 'ident') {
        return colorValues.isCssNamedColor(t.value);
      }
      return false;
    }
    if (item.kind === 'fn') {
      if (!SHADOW_COLOR_FUNCTIONS[item.name]) return false;
      return cssSyntax.validateNestedFunctions(item.tokens, SHADOW_NESTED_COLOR_FUNCTIONS);
    }
    return false;
  }

  function tryConsumeInterpolation(items, idx) {
    if (idx >= items.length) return null;
    var cur = items[idx];
    if (cur.kind !== 'tok' || cur.token.type !== 'ident' || cur.token.value.toLowerCase() !== 'in') {
      return null;
    }
    if (idx + 1 >= items.length) return { error: true };
    var sp = items[idx + 1];
    if (sp.kind !== 'tok' || sp.token.type !== 'ident') return { error: true };
    var spLow = sp.token.value.toLowerCase();
    var parts = ['in', sp.token.value];
    var nextIdx = idx + 2;
    if (GRADIENT_RECT_SPACES[spLow]) {
      return { value: parts.join(' '), nextIdx: nextIdx };
    }
    if (GRADIENT_POLAR_SPACES[spLow]) {
      if (nextIdx + 1 < items.length &&
          items[nextIdx].kind === 'tok' && items[nextIdx].token.type === 'ident' &&
          GRADIENT_HUE_METHODS[items[nextIdx].token.value.toLowerCase()] &&
          items[nextIdx + 1].kind === 'tok' && items[nextIdx + 1].token.type === 'ident' &&
          items[nextIdx + 1].token.value.toLowerCase() === 'hue') {
        parts.push(items[nextIdx].token.value);
        parts.push(items[nextIdx + 1].token.value);
        nextIdx += 2;
      }
      return { value: parts.join(' '), nextIdx: nextIdx };
    }
    return { error: true };
  }

  function tryConsumeAtPosition(items, idx, raw) {
    if (idx >= items.length) return null;
    var cur = items[idx];
    if (cur.kind !== 'tok' || cur.token.type !== 'ident' || cur.token.value.toLowerCase() !== 'at') {
      return null;
    }
    var posParts = [];
    var nextIdx = idx + 1;
    while (nextIdx < items.length && posParts.length < 4) {
      var it = items[nextIdx];
      if (it.kind === 'tok' && it.token.type === 'ident') {
        var low = it.token.value.toLowerCase();
        if (low === 'in') break;
        if (!GRADIENT_POS_KEYWORDS[low]) return { error: true };
        posParts.push(it.token.value);
        nextIdx++;
      } else if (isGradientLengthPctItem(it)) {
        posParts.push(cssSyntax.itemRaw(it, raw));
        nextIdx++;
      } else {
        break;
      }
    }
    if (posParts.length === 0) return { error: true };
    return { value: posParts.join(' '), nextIdx: nextIdx };
  }

  function parseLinearPrelude(items, raw) {
    var angle = '';
    var interpolation = '';
    var idx = 0;
    while (idx < items.length) {
      var interp = tryConsumeInterpolation(items, idx);
      if (interp) {
        if (interp.error || interpolation) return { error: true };
        interpolation = interp.value;
        idx = interp.nextIdx;
        continue;
      }
      var it = items[idx];
      if (it.kind === 'tok' && it.token.type === 'ident' && it.token.value.toLowerCase() === 'to') {
        if (angle) return { error: true };
        idx++;
        if (idx >= items.length || items[idx].kind !== 'tok' || items[idx].token.type !== 'ident') {
          return { error: true };
        }
        var d1 = items[idx].token.value;
        var d1Low = d1.toLowerCase();
        var isH1 = (d1Low === 'left' || d1Low === 'right');
        var isV1 = (d1Low === 'top' || d1Low === 'bottom');
        if (!isH1 && !isV1) return { error: true };
        idx++;
        var dirParts = ['to', d1];
        if (idx < items.length && items[idx].kind === 'tok' && items[idx].token.type === 'ident') {
          var d2 = items[idx].token.value;
          var d2Low = d2.toLowerCase();
          var isH2 = (d2Low === 'left' || d2Low === 'right');
          var isV2 = (d2Low === 'top' || d2Low === 'bottom');
          if ((isH1 && isV2) || (isV1 && isH2)) {
            dirParts.push(d2);
            idx++;
          } else if (d2Low !== 'in') {
            return { error: true };
          }
        }
        angle = dirParts.join(' ');
        continue;
      }
      if (isGradientAngleItem(it, raw)) {
        if (angle) return { error: true };
        angle = cssSyntax.itemRaw(it, raw);
        idx++;
        continue;
      }
      // If we already parsed part of a prelude, an unexpected trailing item is a syntax error.
      if (angle || interpolation) return { error: true };
      return null;
    }
    if (!angle && !interpolation) return null;
    return { angle: angle, interpolation: interpolation };
  }

  function parseRadialPrelude(items, raw) {
    var shape = '';
    var size = '';
    var position = '';
    var interpolation = '';
    var sawSpatial = false;
    var sawAt = false;
    var idx = 0;

    while (idx < items.length) {
      var interp = tryConsumeInterpolation(items, idx);
      if (interp) {
        if (interp.error || interpolation) return { error: true };
        interpolation = interp.value;
        idx = interp.nextIdx;
        continue;
      }
      var atPos = tryConsumeAtPosition(items, idx, raw);
      if (atPos) {
        if (atPos.error || position) return { error: true };
        position = atPos.value;
        sawAt = true;
        sawSpatial = true;
        idx = atPos.nextIdx;
        continue;
      }
      if (sawAt) return { error: true };

      var it = items[idx];
      if (it.kind === 'tok' && it.token.type === 'ident') {
        var low = it.token.value.toLowerCase();
        if (low === 'circle' || low === 'ellipse') {
          if (shape) return { error: true };
          shape = low;
          sawSpatial = true;
          idx++;
          continue;
        }
        if (GRADIENT_RADIAL_SIZES[low]) {
          if (size) return { error: true };
          size = low;
          sawSpatial = true;
          idx++;
          continue;
        }
      }
      if (isGradientLengthPctItem(it)) {
        if (size) return { error: true };
        var sParts = [cssSyntax.itemRaw(it, raw)];
        idx++;
        if (idx < items.length && isGradientLengthPctItem(items[idx])) {
          sParts.push(cssSyntax.itemRaw(items[idx], raw));
          idx++;
        }
        // Single percentage without second length-percentage is invalid as a circle radius
        if (sParts.length === 1 && it.kind === 'tok' && it.token.type === 'percentage') {
          return { error: true };
        }
        size = sParts.join(' ');
        sawSpatial = true;
        continue;
      }
      if (sawSpatial || interpolation) return { error: true };
      return null;
    }

    if (!shape && !size && !position && !interpolation) return null;
    return { shape: shape, size: size, position: position, interpolation: interpolation };
  }

  function parseConicPrelude(items, raw) {
    var from = '';
    var position = '';
    var interpolation = '';
    var sawFromOrAt = false;
    var idx = 0;

    while (idx < items.length) {
      var interp = tryConsumeInterpolation(items, idx);
      if (interp) {
        if (interp.error || interpolation) return { error: true };
        // CSS Images 4: `in <space>` cannot appear between `from` and `at`.
        interpolation = interp.value;
        idx = interp.nextIdx;
        continue;
      }
      var it = items[idx];
      if (it.kind === 'tok' && it.token.type === 'ident' && it.token.value.toLowerCase() === 'from') {
        if (from || position) return { error: true };
        if (idx + 1 >= items.length || !isGradientAngleItem(items[idx + 1], raw)) return { error: true };
        from = cssSyntax.itemRaw(items[idx + 1], raw);
        sawFromOrAt = true;
        idx += 2;
        continue;
      }
      var atPos = tryConsumeAtPosition(items, idx, raw);
      if (atPos) {
        if (atPos.error || position) return { error: true };
        // `in` between `from` and `at` is invalid in CSS Images 4.
        if (from && interpolation) return { error: true };
        position = atPos.value;
        sawFromOrAt = true;
        idx = atPos.nextIdx;
        continue;
      }
      if (sawFromOrAt || interpolation) return { error: true };
      return null;
    }

    if (!from && !position && !interpolation) return null;
    return { from: from, position: position, interpolation: interpolation };
  }

  function parseGradientFunction(fnItem, raw) {
    var meta = GRADIENT_FUNCTION_MAP[fnItem.name];
    if (!meta) return null;
    var innerTokens = cssSyntax.trimTokenSlice(fnItem.tokens.slice(1, fnItem.tokens.length - 1));
    if (innerTokens.length === 0) return null;

    var argSegments = cssSyntax.splitTopLevelCommas(innerTokens);
    if (!argSegments || argSegments.length < 2) return null;

    var layer = {
      kind: 'gradient',
      type: meta.type,
      repeating: meta.repeating,
      angle: '',
      shape: '',
      size: '',
      position: '',
      from: '',
      interpolation: '',
      stops: []
    };

    var firstItems = cssSyntax.groupSegmentItems(argSegments[0]);
    if (!firstItems || firstItems.length === 0) return null;

    var startIdx = 0;
    var prelude = null;
    if (meta.type === 'linear') prelude = parseLinearPrelude(firstItems, raw);
    else if (meta.type === 'radial') prelude = parseRadialPrelude(firstItems, raw);
    else if (meta.type === 'conic') prelude = parseConicPrelude(firstItems, raw);

    if (prelude) {
      if (prelude.error) return null;
      if (prelude.angle) layer.angle = prelude.angle;
      if (prelude.shape) layer.shape = prelude.shape;
      if (prelude.size) layer.size = prelude.size;
      if (prelude.position) layer.position = prelude.position;
      if (prelude.from) layer.from = prelude.from;
      if (prelude.interpolation) layer.interpolation = prelude.interpolation;
      startIdx = 1;
    }

    var isConic = meta.type === 'conic';
    var pendingHint = '';

    for (var ai = startIdx; ai < argSegments.length; ai++) {
      var segItems = cssSyntax.groupSegmentItems(argSegments[ai]);
      if (!segItems || segItems.length === 0) return null;

      // Colour hint: a bare single position between two colour stops
      if (segItems.length === 1 && !isGradientColorItem(segItems[0])) {
        var isHintPos = isConic ? isGradientAnglePctItem(segItems[0], raw) : isGradientLengthPctItem(segItems[0]);
        if (!isHintPos) return null;
        if (layer.stops.length === 0 || pendingHint) return null;
        pendingHint = cssSyntax.itemRaw(segItems[0], raw);
        continue;
      }

      // Colour stop: <color> [ <pos> [ <pos2> ]? ]?
      if (!isGradientColorItem(segItems[0])) return null;
      if (segItems.length > 3) return null;

      var stop = { color: cssSyntax.itemRaw(segItems[0], raw) };
      if (segItems.length >= 2) {
        var ok1 = isConic ? isGradientAnglePctItem(segItems[1], raw) : isGradientLengthPctItem(segItems[1]);
        if (!ok1) return null;
        stop.pos = cssSyntax.itemRaw(segItems[1], raw);
      }
      if (segItems.length === 3) {
        var ok2 = isConic ? isGradientAnglePctItem(segItems[2], raw) : isGradientLengthPctItem(segItems[2]);
        if (!ok2) return null;
        stop.pos2 = cssSyntax.itemRaw(segItems[2], raw);
      }
      if (pendingHint) {
        stop.hint = pendingHint;
        pendingHint = '';
      }
      layer.stops.push(stop);
    }

    if (pendingHint || layer.stops.length < 2) return null;
    return layer;
  }

  function parseBackgroundImage(cssText) {
    var raw = String(cssText === null || cssText === undefined ? '' : cssText);
    var tokens = cssSyntax.cssTokenize(raw);
    var trimmed = cssSyntax.trimTokenSlice(tokens);
    if (trimmed.length === 0) {
      return { layers: [] };
    }
    if (trimmed.length === 1 && trimmed[0].type === 'ident' && trimmed[0].value.toLowerCase() === 'none') {
      return { layers: [] };
    }

    var segments = cssSyntax.splitTopLevelCommas(trimmed);
    if (!segments) return null;

    var layers = [];
    for (var si = 0; si < segments.length; si++) {
      var seg = segments[si];
      var items = cssSyntax.groupSegmentItems(seg);
      if (!items || items.length !== 1) return null;
      var item = items[0];

      // Multi-layer `none`
      if (item.kind === 'tok' && item.token.type === 'ident' && item.token.value.toLowerCase() === 'none') {
        layers.push({ kind: 'other', raw: 'none' });
        continue;
      }

      // Unquoted url(...)
      if (item.kind === 'tok' && item.token.type === 'url') {
        layers.push({
          kind: 'url',
          raw: cssSyntax.itemRaw(item, raw),
          url: item.token.value
        });
        continue;
      }

      // Quoted url("...") or url('...')
      if (item.kind === 'fn' && item.name === 'url') {
        var urlInner = cssSyntax.trimTokenSlice(item.tokens.slice(1, item.tokens.length - 1));
        if (urlInner.length !== 1 || urlInner[0].type !== 'string') return null;
        layers.push({
          kind: 'url',
          raw: cssSyntax.itemRaw(item, raw),
          url: urlInner[0].value
        });
        continue;
      }

      // Gradient function
      if (item.kind === 'fn' && GRADIENT_FUNCTION_MAP[item.name]) {
        var grad = parseGradientFunction(item, raw);
        if (!grad) return null;
        layers.push(grad);
        continue;
      }

      // Other standard CSS <image> functions (rejecting env() and unknown functions)
      if (item.kind === 'fn' && GRADIENT_OTHER_IMAGE_FUNCTIONS[item.name]) {
        if (!cssSyntax.validateNestedFunctions(item.tokens, GRADIENT_OTHER_NESTED_FUNCTIONS)) return null;
        if (item.name === 'var') {
          var vInner = cssSyntax.trimTokenSlice(item.tokens.slice(1, item.tokens.length - 1));
          if (vInner.length === 0 || vInner[0].type !== 'ident' || vInner[0].value.indexOf('--') !== 0) {
            return null;
          }
        }
        layers.push({
          kind: 'other',
          raw: cssSyntax.itemRaw(item, raw)
        });
        continue;
      }

      // Reject unknown functions, env(), or arbitrary tokens
      return null;
    }

    return { layers: layers };
  }

  function serialiseGradientLayer(layer) {
    if (!layer) return '';
    if (layer.kind === 'url') {
      if (layer.raw) return layer.raw;
      return 'url("' + String(layer.url || '').replace(/"/g, '\\"') + '")';
    }
    if (layer.kind === 'other') {
      return String(layer.raw || '');
    }
    if (layer.kind !== 'gradient') return '';

    var fnName = (layer.repeating ? 'repeating-' : '') + layer.type + '-gradient';
    var preludeParts = [];
    if (layer.type === 'linear') {
      if (layer.angle) preludeParts.push(String(layer.angle).trim());
      if (layer.interpolation) preludeParts.push(String(layer.interpolation).trim());
    } else if (layer.type === 'radial') {
      if (layer.shape) preludeParts.push(String(layer.shape).trim());
      if (layer.size) preludeParts.push(String(layer.size).trim());
      if (layer.position) preludeParts.push('at ' + String(layer.position).trim());
      if (layer.interpolation) preludeParts.push(String(layer.interpolation).trim());
    } else if (layer.type === 'conic') {
      if (layer.from) preludeParts.push('from ' + String(layer.from).trim());
      if (layer.position) preludeParts.push('at ' + String(layer.position).trim());
      if (layer.interpolation) preludeParts.push(String(layer.interpolation).trim());
    }

    var args = [];
    if (preludeParts.length > 0) {
      args.push(preludeParts.join(' '));
    }
    var stops = layer.stops || [];
    for (var i = 0; i < stops.length; i++) {
      var st = stops[i];
      if (!st) continue;
      if (i > 0 && st.hint) {
        args.push(String(st.hint).trim());
      }
      var stopStr = String(st.color || '').trim();
      if (st.pos) stopStr += ' ' + String(st.pos).trim();
      if (st.pos2) stopStr += ' ' + String(st.pos2).trim();
      args.push(stopStr);
    }

    return fnName + '(' + args.join(', ') + ')';
  }

  function serialiseBackgroundImage(model) {
    var list = Array.isArray(model) ? model : (model && Array.isArray(model.layers) ? model.layers : []);
    if (list.length === 0) return 'none';
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var s = serialiseGradientLayer(list[i]);
      if (s) out.push(s);
    }
    return out.length > 0 ? out.join(', ') : 'none';
  }

  function cloneBackgroundLayers(layers) {
    if (!layers || !layers.length) return [];
    var res = [];
    for (var i = 0; i < layers.length; i++) {
      var l = layers[i];
      if (!l) continue;
      if (l.kind === 'url') {
        res.push({ kind: 'url', raw: l.raw || '', url: l.url || '' });
      } else if (l.kind === 'other') {
        res.push({ kind: 'other', raw: l.raw || '' });
      } else if (l.kind === 'gradient') {
        var stopsCopy = [];
        var srcStops = l.stops || [];
        for (var si = 0; si < srcStops.length; si++) {
          var sc = { color: srcStops[si].color };
          if (srcStops[si].off) sc.off = true;
          if (srcStops[si].pos !== undefined && srcStops[si].pos !== '') sc.pos = srcStops[si].pos;
          if (srcStops[si].pos2 !== undefined && srcStops[si].pos2 !== '') sc.pos2 = srcStops[si].pos2;
          if (srcStops[si].hint !== undefined && srcStops[si].hint !== '') sc.hint = srcStops[si].hint;
          stopsCopy.push(sc);
        }
        res.push({
          kind: 'gradient',
          type: l.type,
          repeating: !!l.repeating,
          angle: l.angle || '',
          shape: l.shape || '',
          size: l.size || '',
          position: l.position || '',
          from: l.from || '',
          interpolation: l.interpolation || '',
          stops: stopsCopy
        });
      }
      if (l.off) res[res.length - 1].off = true;
      if (l.settings) res[res.length - 1].settings = JSON.parse(JSON.stringify(l.settings));
    }
    return res;
  }

  function normGradSpace(s) {
    return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normLinearAngle(a) {
    var v = normGradSpace(a);
    if (!v || v === 'to bottom' || v === '180deg') return '180deg';
    return v;
  }

  function normGradPosition(p) {
    var v = normGradSpace(p);
    if (!v || v === 'center' || v === 'center center' || v === '50% 50%') return '50% 50%';
    return v;
  }

  function normConicFrom(f) {
    var v = normGradSpace(f);
    if (!v || v === '0deg' || v === '0') return '0deg';
    return v;
  }

  function normStopPos(p) {
    var v = normGradSpace(p);
    if (v === '0px') return '0px';
    return v;
  }

  function gradientModelsEqual(a, b) {
    if (!a || !b) return false;
    var la = Array.isArray(a) ? a : (a.layers || []);
    var lb = Array.isArray(b) ? b : (b.layers || []);
    if (la.length !== lb.length) return false;
    for (var i = 0; i < la.length; i++) {
      var x = la[i], y = lb[i];
      if (!x || !y || x.kind !== y.kind) return false;
      if (x.kind === 'url') {
        if ((x.url || '') !== (y.url || '')) return false;
        continue;
      }
      if (x.kind === 'other') {
        if (normGradSpace(x.raw) !== normGradSpace(y.raw)) return false;
        continue;
      }
      if (x.type !== y.type) return false;
      if (!!x.repeating !== !!y.repeating) return false;
      if (normGradSpace(x.interpolation) !== normGradSpace(y.interpolation)) return false;
      if (x.type === 'linear') {
        if (normLinearAngle(x.angle) !== normLinearAngle(y.angle)) return false;
      } else if (x.type === 'radial') {
        var sx = normGradSpace(x.shape) || 'ellipse';
        var sy = normGradSpace(y.shape) || 'ellipse';
        if (sx !== sy) return false;
        var zx = normGradSpace(x.size) || 'farthest-corner';
        var zy = normGradSpace(y.size) || 'farthest-corner';
        if (zx !== zy) return false;
        if (normGradPosition(x.position) !== normGradPosition(y.position)) return false;
      } else if (x.type === 'conic') {
        if (normConicFrom(x.from) !== normConicFrom(y.from)) return false;
        if (normGradPosition(x.position) !== normGradPosition(y.position)) return false;
      }
      var xStops = x.stops || [];
      var yStops = y.stops || [];
      if (xStops.length !== yStops.length) return false;
      for (var si = 0; si < xStops.length; si++) {
        var xs = xStops[si], ys = yStops[si];
        if (!shadowValues.shadowColorsEqual(xs.color, ys.color)) return false;
        if (normStopPos(xs.pos) !== normStopPos(ys.pos)) return false;
        if (normStopPos(xs.pos2) !== normStopPos(ys.pos2)) return false;
        if (normStopPos(xs.hint) !== normStopPos(ys.hint)) return false;
      }
    }
    return true;
  }

  function pickGradientSentinel(c0, s0) {
    var a = 'linear-gradient(red, red)';
    var aNorm = 'linear-gradient(rgb(255, 0, 0), rgb(255, 0, 0))';
    var lc = normGradSpace(c0);
    var ls = normGradSpace(s0);
    if (lc === a || lc === aNorm || ls === a || ls === aNorm) {
      return 'none';
    }
    return a;
  }

  var GRADIENT_INTERPOLATION_OPTIONS = [
    { value: '', label: 'Default' },
    { value: 'in srgb', label: 'in srgb' },
    { value: 'in srgb-linear', label: 'in srgb-linear' },
    { value: 'in display-p3', label: 'in display-p3' },
    { value: 'in a98-rgb', label: 'in a98-rgb' },
    { value: 'in prophoto-rgb', label: 'in prophoto-rgb' },
    { value: 'in rec2020', label: 'in rec2020' },
    { value: 'in lab', label: 'in lab' },
    { value: 'in oklab', label: 'in oklab' },
    { value: 'in xyz', label: 'in xyz' },
    { value: 'in xyz-d50', label: 'in xyz-d50' },
    { value: 'in xyz-d65', label: 'in xyz-d65' },
    { value: 'in hsl', label: 'in hsl' },
    { value: 'in hsl shorter hue', label: 'in hsl shorter hue' },
    { value: 'in hsl longer hue', label: 'in hsl longer hue' },
    { value: 'in hsl increasing hue', label: 'in hsl increasing hue' },
    { value: 'in hsl decreasing hue', label: 'in hsl decreasing hue' },
    { value: 'in hwb', label: 'in hwb' },
    { value: 'in lch', label: 'in lch' },
    { value: 'in oklch', label: 'in oklch' },
    { value: 'in oklch shorter hue', label: 'in oklch shorter hue' },
    { value: 'in oklch longer hue', label: 'in oklch longer hue' },
    { value: 'in oklch increasing hue', label: 'in oklch increasing hue' },
    { value: 'in oklch decreasing hue', label: 'in oklch decreasing hue' }
  ];

  // Empty-start default gradient per spec §2b:
  // linear-gradient(180deg, <bg colour>, <bg colour darkened 10%>)
  // If background colour is transparent, use element text colour at 15% and 30% alpha.
  function makeDefaultGradientLayer(element) {
    var bgCol = '';
    if (element) {
      try { bgCol = stylesheets.rowStyle(element).getPropertyValue('background-color').trim(); } catch (e) { bgCol = ''; }
    }
    var parsedBg = colorValues.parseColor(bgCol);
    var c1 = '';
    var c2 = '';

    if (parsedBg && parsedBg.a > 0) {
      c1 = colorValues.formatRgbOrRgba(parsedBg.r, parsedBg.g, parsedBg.b, parsedBg.a);
      var hsl = colorValues.rgbToHsl(parsedBg.r, parsedBg.g, parsedBg.b);
      var darkRgb = colorValues.hslToRgb(hsl.h, hsl.s, Math.max(0, hsl.l - 10));
      c2 = colorValues.formatRgbOrRgba(darkRgb.r, darkRgb.g, darkRgb.b, parsedBg.a);
    } else {
      var textCol = '';
      if (element) {
        try { textCol = stylesheets.rowStyle(element).getPropertyValue('color').trim(); } catch (e2) { textCol = ''; }
      }
      if (!textCol && document.body) {
        try { textCol = getComputedStyle(document.body).getPropertyValue('color').trim(); } catch (e3) { textCol = ''; }
      }
      var pt = colorValues.parseColor(textCol) || { r: 0, g: 0, b: 0, a: 1 };
      c1 = 'rgba(' + pt.r + ', ' + pt.g + ', ' + pt.b + ', 0.15)';
      c2 = 'rgba(' + pt.r + ', ' + pt.g + ', ' + pt.b + ', 0.3)';
    }

    return {
      kind: 'gradient',
      type: 'linear',
      repeating: false,
      angle: '180deg',
      shape: '',
      size: '',
      position: '',
      from: '',
      interpolation: '',
      stops: [
        { color: c1 },
        { color: c2 }
      ]
    };
  }

  function gradientSummary(layer) {
    var angle = layer.type === 'linear' ? ' ' + gradientAngleToDeg(layer.angle) + '°' : '';
    return layer.type + angle + ' · ' + layer.stops.filter(function(stop) { return !stop.off; }).length + ' stops';
  }

  function gradientAngleToDeg(angleStr) {
    var s = normGradSpace(angleStr);
    if (!s || s === 'to bottom') return 180;
    if (s === 'to top') return 0;
    if (s === 'to right') return 90;
    if (s === 'to left') return 270;
    if (s === 'to top right' || s === 'to right top') return 45;
    if (s === 'to bottom right' || s === 'to right bottom') return 135;
    if (s === 'to bottom left' || s === 'to left bottom') return 225;
    if (s === 'to top left' || s === 'to left top') return 315;
    var m = /^(-?\d+(?:\.\d+)?|\.\d+)(deg|rad|grad|turn)?$/i.exec(s);
    if (!m) return 180;
    var num = parseFloat(m[1]);
    var unit = (m[2] || 'deg').toLowerCase();
    if (unit === 'rad') return Math.round(num * 180 / Math.PI);
    if (unit === 'grad') return Math.round(num * 0.9);
    if (unit === 'turn') return Math.round(num * 360);
    return Math.round(num);
  }

  function parseStopPercent(posStr, isConic) {
    if (!posStr) return null;
    var s = String(posStr).trim();
    var pctMatch = /^(-?\d+(?:\.\d+)?|\.\d+)%$/.exec(s);
    if (pctMatch) return colorValues.clampNum(parseFloat(pctMatch[1]), 0, 100);
    if (isConic) {
      var degMatch = /^(-?\d+(?:\.\d+)?|\.\d+)(deg|rad|grad|turn)$/i.exec(s);
      if (degMatch) {
        var v = parseFloat(degMatch[1]);
        var u = degMatch[2].toLowerCase();
        var d = u === 'turn' ? v * 360 : (u === 'rad' ? v * 180 / Math.PI : (u === 'grad' ? v * 0.9 : v));
        return colorValues.clampNum((d / 360) * 100, 0, 100);
      }
    }
    return null;
  }

  // Compute display percentages (0..100) for every stop in a gradient layer
  // following CSS Images stop-position distribution without mutating authored stops.
  function computeStopDisplayPercents(stops, isConic) {
    var n = stops.length;
    var vals = [];
    for (var i = 0; i < n; i++) {
      vals.push(parseStopPercent(stops[i].pos, isConic));
    }
    if (n > 0 && vals[0] === null) vals[0] = 0;
    if (n > 1 && vals[n - 1] === null) vals[n - 1] = 100;
    var idx = 0;
    while (idx < n) {
      if (vals[idx] !== null) { idx++; continue; }
      var start = idx - 1;
      var end = idx;
      while (end < n && vals[end] === null) end++;
      var vStart = vals[start];
      var vEnd = vals[end];
      var span = end - start;
      for (var k = 1; k < span; k++) {
        vals[start + k] = vStart + (vEnd - vStart) * (k / span);
      }
      idx = end;
    }
    return vals;
  }

  function parsePositionToPercent(posStr) {
    var s = normGradSpace(posStr);
    if (!s || s === 'center' || s === 'center center') return { x: 50, y: 50 };
    var parts = s.split(' ');
    var x = 50;
    var y = 50;
    function kwToPct(k) {
      if (k === 'left' || k === 'top') return 0;
      if (k === 'right' || k === 'bottom') return 100;
      if (k === 'center') return 50;
      var pm = /^(-?\d+(?:\.\d+)?)%$/.exec(k);
      if (pm) return colorValues.clampNum(parseFloat(pm[1]), 0, 100);
      return null;
    }
    if (parts.length === 1) {
      if (parts[0] === 'top' || parts[0] === 'bottom') {
        y = kwToPct(parts[0]);
      } else {
        var px1 = kwToPct(parts[0]);
        if (px1 !== null) x = px1;
      }
    } else if (parts.length >= 2) {
      var a = parts[0], b = parts[1];
      if ((a === 'top' || a === 'bottom') && (b === 'left' || b === 'right' || b === 'center')) {
        y = kwToPct(a);
        x = kwToPct(b);
      } else {
        var px = kwToPct(a);
        var py = kwToPct(b);
        if (px !== null) x = px;
        if (py !== null) y = py;
      }
    }
    return { x: x, y: y };
  }

  return {
    parseBackgroundImage: parseBackgroundImage,
    serialiseGradientLayer: serialiseGradientLayer,
    serialiseBackgroundImage: serialiseBackgroundImage,
    cloneBackgroundLayers: cloneBackgroundLayers,
    gradientModelsEqual: gradientModelsEqual,
    pickGradientSentinel: pickGradientSentinel,
    GRADIENT_INTERPOLATION_OPTIONS: GRADIENT_INTERPOLATION_OPTIONS,
    makeDefaultGradientLayer: makeDefaultGradientLayer,
    gradientSummary: gradientSummary,
    gradientAngleToDeg: gradientAngleToDeg,
    parseStopPercent: parseStopPercent,
    computeStopDisplayPercents: computeStopDisplayPercents,
    parsePositionToPercent: parsePositionToPercent
  };
});
