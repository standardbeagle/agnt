// Reads and writes box-shadow and text-shadow as a list of layers.
window.__devtool_style_editor_part('shadow-values', [
  'css-syntax', 'color-values'
], function(
  cssSyntax, colorValues
) {
  'use strict';

  var SHADOW_LENGTH_UNITS = {
    px: true, em: true, rem: true, ex: true, ch: true,
    vw: true, vh: true, vmin: true, vmax: true,
    svw: true, svh: true, lvw: true, lvh: true, dvw: true, dvh: true,
    vi: true, vb: true, lh: true, rlh: true,
    cqw: true, cqh: true, cqi: true, cqb: true, cqmin: true, cqmax: true,
    cm: true, mm: true, q: true, 'in': true, pt: true, pc: true
  };

  var SHADOW_COLOR_FUNCTIONS = {
    rgb: true, rgba: true, hsl: true, hsla: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true,
    color: true, 'color-mix': true, 'light-dark': true, 'var': true
  };

  var SHADOW_NESTED_COLOR_FUNCTIONS = {
    rgb: true, rgba: true, hsl: true, hsla: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true,
    color: true, 'color-mix': true, 'light-dark': true, 'var': true,
    calc: true
  };

  var shadowLayerSeq = 1;
  function nextShadowLayerId() {
    return 'sh-' + (shadowLayerSeq++);
  }

  function cloneShadowLength(len) {
    if (!len) return { value: 0, unit: '' };
    return { value: len.value, unit: len.unit || '' };
  }

  function cloneShadowLayer(layer) {
    if (!layer) return null;
    if (layer.token) {
      var tc = { id: layer.id, on: layer.on !== false, token: layer.token };
      if (layer.fallback) tc.fallback = layer.fallback;
      return tc;
    }
    var out = {
      id: layer.id,
      on: layer.on !== false,
      x: cloneShadowLength(layer.x),
      y: cloneShadowLength(layer.y),
      blur: cloneShadowLength(layer.blur),
      color: layer.color || ''
    };
    if (Object.prototype.hasOwnProperty.call(layer, 'inset')) out.inset = !!layer.inset;
    if (Object.prototype.hasOwnProperty.call(layer, 'spread')) out.spread = cloneShadowLength(layer.spread);
    return out;
  }

  function cloneShadowLayers(layers) {
    if (!layers || !layers.length) return [];
    // Effects use this history slot for disabled functions only.
    if (layers[0].css !== undefined) return cloneLayersOff(layers);
    var res = [];
    for (var i = 0; i < layers.length; i++) {
      res.push(cloneShadowLayer(layers[i]));
    }
    return res;
  }

  function cloneLayersOff(arr) {
    if (!arr || !arr.length) return [];
    var res = [];
    for (var i = 0; i < arr.length; i++) {
      res.push({ id: arr[i].id, css: arr[i].css, index: arr[i].index });
    }
    return res;
  }

  function parseShadow(cssText, isTextShadow) {
    var raw = String(cssText === null || cssText === undefined ? '' : cssText);
    var tokens = cssSyntax.cssTokenize(raw);
    var trimmed = cssSyntax.trimTokenSlice(tokens);
    if (trimmed.length === 0) {
      return { layers: [] };
    }
    if (trimmed.length === 1 && trimmed[0].type === 'ident' && trimmed[0].value.toLowerCase() === 'none') {
      return { layers: [] };
    }

    // Split top-level tokens by commas, checking balanced parens/brackets/braces.
    var segments = [];
    var current = [];
    var depth = 0;
    for (var i = 0; i < trimmed.length; i++) {
      var tk = trimmed[i];
      if (tk.type === 'bad-string' || tk.type === 'bad-url') return null;
      if (tk.type === 'function' || tk.type === '(' || tk.type === '[' || tk.type === '{') {
        depth++;
        current.push(tk);
      } else if (tk.type === ')' || tk.type === ']' || tk.type === '}') {
        depth--;
        if (depth < 0) return null;
        current.push(tk);
      } else if (tk.type === 'comma' && depth === 0) {
        var seg = cssSyntax.trimTokenSlice(current);
        if (seg.length === 0) return null;
        segments.push(seg);
        current = [];
      } else {
        current.push(tk);
      }
    }
    if (depth !== 0) return null;
    var lastSeg = cssSyntax.trimTokenSlice(current);
    if (lastSeg.length === 0) return null;
    segments.push(lastSeg);

    var layers = [];
    for (var si = 0; si < segments.length; si++) {
      var segTokens = segments[si];

      // Check whole-layer var(--x[, fallback]) token layer
      if (segTokens[0].type === 'function' && segTokens[0].value.toLowerCase() === 'var') {
        var vDepth = 0;
        var vCloseIdx = -1;
        for (var vi = 0; vi < segTokens.length; vi++) {
          var vtk = segTokens[vi];
          if (vtk.type === 'function' || vtk.type === '(') vDepth++;
          else if (vtk.type === ')') {
            vDepth--;
            if (vDepth === 0) { vCloseIdx = vi; break; }
          }
        }
        if (vCloseIdx === segTokens.length - 1) {
          var inner = cssSyntax.trimTokenSlice(segTokens.slice(1, vCloseIdx));
          if (inner.length === 0 || inner[0].type !== 'ident' || inner[0].value.indexOf('--') !== 0) {
            return null;
          }
          var varName = inner[0].value;
          var fallback = '';
          if (inner.length > 1) {
            var restIdx = 1;
            while (restIdx < inner.length && inner[restIdx].type === 'whitespace') restIdx++;
            if (restIdx >= inner.length || inner[restIdx].type !== 'comma') return null;
            var fbTokens = cssSyntax.trimTokenSlice(inner.slice(restIdx + 1));
            if (fbTokens.length === 0) return null;
            // Disallow env() or unknown functions in fallback
            for (var fbi = 0; fbi < fbTokens.length; fbi++) {
              if (fbTokens[fbi].type === 'function' && !SHADOW_NESTED_COLOR_FUNCTIONS[fbTokens[fbi].value.toLowerCase()]) {
                return null;
              }
            }
            fallback = raw.slice(fbTokens[0].start, fbTokens[fbTokens.length - 1].end);
          }
          var tLayer = { id: nextShadowLayerId(), on: true, token: varName };
          if (fallback) tLayer.fallback = fallback;
          layers.push(tLayer);
          continue;
        }
      }

      // Normal shadow layer: inset? && <length>{2,4} (or {2,3} for text-shadow) && <color>?
      var inset = false;
      var sawInset = false;
      var color = '';
      var sawColor = false;
      var lengths = [];
      var inLengths = false;
      var lengthsDone = false;

      var idx = 0;
      while (idx < segTokens.length) {
        var t = segTokens[idx];
        if (t.type === 'whitespace') { idx++; continue; }

        // inset keyword
        if (t.type === 'ident' && t.value.toLowerCase() === 'inset') {
          if (isTextShadow || sawInset) return null;
          if (inLengths) lengthsDone = true;
          sawInset = true;
          inset = true;
          idx++;
          continue;
        }

        // Length: dimension with CSS length unit OR unitless 0
        if (t.type === 'dimension') {
          if (!SHADOW_LENGTH_UNITS[t.unit.toLowerCase()]) return null;
          if (lengthsDone) return null;
          inLengths = true;
          lengths.push({ value: t.value, unit: t.unit });
          if (lengths.length > (isTextShadow ? 3 : 4)) return null;
          idx++;
          continue;
        }
        if (t.type === 'number') {
          if (t.value !== 0) return null;
          if (lengthsDone) return null;
          inLengths = true;
          lengths.push({ value: 0, unit: '' });
          if (lengths.length > (isTextShadow ? 3 : 4)) return null;
          idx++;
          continue;
        }

        // Color: hash
        if (t.type === 'hash') {
          if (sawColor) return null;
          if (!/^([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t.value)) return null;
          if (inLengths) lengthsDone = true;
          sawColor = true;
          color = '#' + t.value;
          idx++;
          continue;
        }

        // Color: named keyword / currentColor
        if (t.type === 'ident') {
          if (!colorValues.isCssNamedColor(t.value)) return null;
          if (sawColor) return null;
          if (inLengths) lengthsDone = true;
          sawColor = true;
          color = t.value;
          idx++;
          continue;
        }

        // Color: allowed color function (rejects env() and unknown functions)
        if (t.type === 'function') {
          var fnLow = t.value.toLowerCase();
          if (!SHADOW_COLOR_FUNCTIONS[fnLow]) return null;
          if (sawColor) return null;
          if (inLengths) lengthsDone = true;
          var fnStart = t.start;
          var fnDepth = 1;
          idx++;
          while (idx < segTokens.length && fnDepth > 0) {
            var ft = segTokens[idx];
            if (ft.type === 'function') {
              if (!SHADOW_NESTED_COLOR_FUNCTIONS[ft.value.toLowerCase()]) return null;
              fnDepth++;
            } else if (ft.type === '(') {
              fnDepth++;
            } else if (ft.type === ')') {
              fnDepth--;
              if (fnDepth === 0) {
                color = raw.slice(fnStart, ft.end);
                sawColor = true;
                idx++;
                break;
              }
            }
            idx++;
          }
          if (!sawColor) return null;
          continue;
        }

        // Any other token is invalid for a shadow layer
        return null;
      }

      if (lengths.length < 2) return null;
      var xLen = lengths[0];
      var yLen = lengths[1];
      var blurLen = lengths.length >= 3 ? lengths[2] : { value: 0, unit: '' };
      if (blurLen.value < 0) return null;

      if (isTextShadow) {
        layers.push({
          id: nextShadowLayerId(),
          on: true,
          x: xLen,
          y: yLen,
          blur: blurLen,
          color: color
        });
      } else {
        var spreadLen = lengths.length >= 4 ? lengths[3] : { value: 0, unit: '' };
        layers.push({
          id: nextShadowLayerId(),
          on: true,
          inset: inset,
          x: xLen,
          y: yLen,
          blur: blurLen,
          spread: spreadLen,
          color: color
        });
      }
    }

    return { layers: layers };
  }

  function formatShadowLength(len) {
    if (!len || typeof len.value !== 'number' || isNaN(len.value)) return '0';
    var v = len.value;
    // Avoid -0
    if (v === 0) v = 0;
    var u = len.unit || '';
    if (v === 0) return u ? ('0' + u) : '0';
    return String(v) + (u || 'px');
  }

  function serialiseShadowLayer(layer, isTextShadow) {
    if (!layer) return '';
    if (layer.token) {
      return layer.fallback ? ('var(' + layer.token + ', ' + layer.fallback + ')') : ('var(' + layer.token + ')');
    }
    var parts = [];
    if (!isTextShadow && layer.inset) parts.push('inset');
    parts.push(formatShadowLength(layer.x));
    parts.push(formatShadowLength(layer.y));
    var hasSpread = !isTextShadow && layer.spread && (layer.spread.value !== 0 || (layer.spread.unit && layer.spread.unit !== ''));
    var hasBlur = layer.blur && (layer.blur.value !== 0 || (layer.blur.unit && layer.blur.unit !== ''));
    if (hasSpread) {
      parts.push(formatShadowLength(layer.blur || { value: 0, unit: '' }));
      parts.push(formatShadowLength(layer.spread));
    } else if (hasBlur) {
      parts.push(formatShadowLength(layer.blur));
    }
    if (layer.color) parts.push(layer.color);
    return parts.join(' ');
  }

  function serialiseShadow(model, isTextShadow) {
    var list = Array.isArray(model) ? model : (model && Array.isArray(model.layers) ? model.layers : []);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].on !== false) {
        var s = serialiseShadowLayer(list[i], isTextShadow);
        if (s) out.push(s);
      }
    }
    return out.length > 0 ? out.join(', ') : 'none';
  }

  function computeLayersOff(layers, isTextShadow) {
    var off = [];
    if (!layers) return off;
    for (var i = 0; i < layers.length; i++) {
      if (layers[i] && layers[i].on === false) {
        off.push({
          id: layers[i].id,
          css: serialiseShadowLayer(layers[i], isTextShadow),
          index: i
        });
      }
    }
    return off;
  }

  function shadowLengthsEqual(a, b) {
    var av = a ? a.value : 0;
    var bv = b ? b.value : 0;
    if (av !== bv) return false;
    var au = (a && a.unit ? a.unit : '').toLowerCase();
    var bu = (b && b.unit ? b.unit : '').toLowerCase();
    if (av === 0) {
      // CSSOM normalizes unitless 0 to 0px; treat '' and 'px' as equivalent for zero.
      if (au === '') au = 'px';
      if (bu === '') bu = 'px';
    }
    return au === bu;
  }

  function shadowColorsEqual(a, b) {
    var sa = String(a || '').trim();
    var sb = String(b || '').trim();
    if (sa === sb) return true;
    if (!sa || !sb) return false;
    var pa = colorValues.parseColor(sa);
    var pb = colorValues.parseColor(sb);
    if (pa && pb) {
      return pa.r === pb.r && pa.g === pb.g && pa.b === pb.b &&
        Math.round(pa.a * 1000) === Math.round(pb.a * 1000);
    }
    return sa.replace(/\s+/g, ' ') === sb.replace(/\s+/g, ' ');
  }

  function shadowModelsEqual(a, b, isTextShadow) {
    if (!a || !b) return false;
    var la = (Array.isArray(a) ? a : a.layers || []).filter(function(l) { return l && l.on !== false; });
    var lb = (Array.isArray(b) ? b : b.layers || []).filter(function(l) { return l && l.on !== false; });
    if (la.length !== lb.length) return false;
    for (var i = 0; i < la.length; i++) {
      var x = la[i], y = lb[i];
      if (!!x.token !== !!y.token) return false;
      if (x.token) {
        if (x.token !== y.token) return false;
        if ((x.fallback || '') !== (y.fallback || '')) return false;
        continue;
      }
      if (!isTextShadow && !!x.inset !== !!y.inset) return false;
      if (!shadowLengthsEqual(x.x, y.x)) return false;
      if (!shadowLengthsEqual(x.y, y.y)) return false;
      if (!shadowLengthsEqual(x.blur, y.blur)) return false;
      if (!isTextShadow && !shadowLengthsEqual(x.spread, y.spread)) return false;
      if (!shadowColorsEqual(x.color, y.color)) return false;
    }
    return true;
  }

  function pickShadowSentinel(c0, s0) {
    var a = '0 1px 1px rgb(1, 2, 3)';
    var b = '1px 2px 3px rgb(4, 5, 6)';
    if (c0 === a || s0 === a) return b;
    return a;
  }

  return {
    SHADOW_LENGTH_UNITS: SHADOW_LENGTH_UNITS,
    SHADOW_COLOR_FUNCTIONS: SHADOW_COLOR_FUNCTIONS,
    SHADOW_NESTED_COLOR_FUNCTIONS: SHADOW_NESTED_COLOR_FUNCTIONS,
    nextShadowLayerId: nextShadowLayerId,
    cloneShadowLayers: cloneShadowLayers,
    cloneLayersOff: cloneLayersOff,
    parseShadow: parseShadow,
    serialiseShadowLayer: serialiseShadowLayer,
    serialiseShadow: serialiseShadow,
    computeLayersOff: computeLayersOff,
    shadowColorsEqual: shadowColorsEqual,
    shadowModelsEqual: shadowModelsEqual,
    pickShadowSentinel: pickShadowSentinel
  };
});
