// Colors, lengths, corners and borders as the library writes them.
window.__devtool_part('design-lib/css-values', [], function() {
  'use strict';

  
  function hex2(n) { var s = Math.max(0, Math.min(255, Math.round(n))).toString(16); return s.length === 1 ? '0' + s : s; }

  // viaCanvas converts any CSS colour the engine understands (oklch(),
  // color(display-p3 ...), lab()) to sRGB by painting one pixel: the same
  // conversion the browser makes to show it. '' when the engine cannot.
  var canvasCtx = null, colorMemo = {};
  function viaCanvas(v) {
    if (Object.prototype.hasOwnProperty.call(colorMemo, v)) return colorMemo[v];
    var out = '';
    try {
      if (canvasCtx === null) {
        var cv = document.createElement('canvas');
        cv.width = cv.height = 1;
        canvasCtx = (cv.getContext && cv.getContext('2d', { willReadFrequently: true })) || false;
      }
      if (canvasCtx) {
        canvasCtx.fillStyle = '#010203';
        canvasCtx.fillStyle = v;
        if (canvasCtx.fillStyle !== '#010203') { // the engine took the value
          canvasCtx.clearRect(0, 0, 1, 1);
          canvasCtx.fillRect(0, 0, 1, 1);
          var d = canvasCtx.getImageData(0, 0, 1, 1).data;
          if (d[3] > 0) out = '#' + hex2(d[0]) + hex2(d[1]) + hex2(d[2]) + (d[3] < 255 ? hex2(d[3]) : '');
        }
      }
    } catch (e) { out = ''; }
    colorMemo[v] = out;
    return out;
  }

  // colorHex turns a computed colour into #rrggbb (#rrggbbaa when
  // translucent). Fully transparent answers ''. rgb()/rgba() are read
  // directly; any other notation goes through viaCanvas. A colour neither
  // can read is kept verbatim and counted (unparsed), never dropped silently.
  var unparsed = {};
  function colorHex(v) {
    if (!v) return '';
    v = ('' + v).trim().toLowerCase();
    if (v === 'transparent' || v === 'none' || v === 'currentcolor') return '';
    var m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
    if (!m) {
      var c = viaCanvas(v);
      if (c) return c;
      // A colour with a zero alpha in any notation is transparent.
      if (/\/\s*0(?:\.0+)?%?\s*\)$/.test(v) || /,\s*0(?:\.0+)?\s*\)$/.test(v)) return '';
      if (v.length > 48) return '';
      unparsed[v] = true;
      return v;
    }
    var a = m[4] === undefined ? 1 : (m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    if (!(a > 0)) return '';
    var out = '#' + hex2(+m[1]) + hex2(+m[2]) + hex2(+m[3]);
    if (a < 0.995) out += hex2(a * 255);
    return out;
  }

  function pxNum(v) {
    if (!v) return null;
    var m = /^(-?[\d.]+)px$/.exec(('' + v).trim());
    return m ? parseFloat(m[1]) : null;
  }

  // pxToken renders a length the way the library keys it: "16px", "0.5px".
  function pxToken(n) { return (Math.round(n * 100) / 100) + 'px'; }

  // weight renders font-weight as a number: engines differ on "normal"/"bold".
  function weight(w) {
    w = ('' + (w || '')).trim();
    if (w === 'normal' || w === '') return '400';
    if (w === 'bold') return '700';
    return w;
  }

  // corners reads the four corner radii (top-left, top-right, bottom-right,
  // bottom-left). jsdom answers "0" for a longhand set through the
  // shorthand, so the shorthand fills in there.
  function corners(cs) {
    var out = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
    var allZero = out.every(function(r) { return !r || r === '0' || r === '0px'; });
    if (allZero && cs.borderRadius) {
      var sh = ('' + cs.borderRadius).split('/')[0].trim().split(/\s+/);
      out = [sh[0], sh[1] || sh[0], sh[2] || sh[0], sh[3] || sh[1] || sh[0]];
    }
    return out.map(function(r) {
      r = ('' + (r || '0px')).split(/\s+/)[0];
      var n = pxNum(r);
      return n !== null ? pxToken(n) : (r === '0' ? '0px' : r.slice(0, 16));
    });
  }

  // radiusOf is the element's radius as one token: the value when the
  // corners agree, else the four corners.
  function radiusOf(cs) {
    var c = corners(cs);
    return c[0] === c[1] && c[1] === c[2] && c[2] === c[3] ? c[0] : c.join(' ');
  }

  // borderOf is the first drawn side's border, {w, style, color}, or null.
  var SIDES = ['Top', 'Right', 'Bottom', 'Left'];
  // drawn reports whether a border side shows: a width, a style, a colour
  // that is not transparent.
  function drawn(cs, i) {
    var w = pxNum(cs['border' + SIDES[i] + 'Width']);
    var st = cs['border' + SIDES[i] + 'Style'];
    return w > 0 && st && st !== 'none' && st !== 'hidden' && !!colorHex(cs['border' + SIDES[i] + 'Color']);
  }

  function borderOf(cs) {
    for (var i = 0; i < 4; i++) {
      if (drawn(cs, i)) {
        return { w: pxNum(cs['border' + SIDES[i] + 'Width']), style: cs['border' + SIDES[i] + 'Style'], color: colorHex(cs['border' + SIDES[i] + 'Color']), side: i };
      }
    }
    return null;
  }

  // bordersAll describes every drawn side, for a component's style.
  function bordersAll(cs) {
    var parts = [];
    var count = 0;
    for (var i = 0; i < 4; i++) {
      if (drawn(cs, i)) {
        count++;
        parts.push(SIDES[i].toLowerCase() + ' ' + pxToken(pxNum(cs['border' + SIDES[i] + 'Width'])) + ' ' + cs['border' + SIDES[i] + 'Style'] + ' ' + colorHex(cs['border' + SIDES[i] + 'Color']));
      }
    }
    if (count === 4) {
      var b = borderOf(cs);
      var same = parts.every(function(p) { return p.slice(p.indexOf(' ') + 1) === parts[0].slice(parts[0].indexOf(' ') + 1); });
      if (same) return pxToken(b.w) + ' ' + b.style + ' ' + b.color;
    }
    return parts.join(', ');
  }

  function family(ff) {
    if (!ff) return '';
    var first = ('' + ff).split(',')[0].trim().replace(/^["']|["']$/g, '');
    return first.slice(0, 60);
  }

  // layers splits a background-image at its top-level commas.
  function layers(s) {
    var out = [], depth = 0, from = 0, quote = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (c === ',' && depth === 0) { out.push(s.slice(from, i).trim()); from = i + 1; }
    }
    out.push(s.slice(from).trim());
    return out;
  }

  function gradientOf(cs) {
    var bi = cs && cs.backgroundImage;
    if (!bi || bi === 'none') return '';
    bi = ('' + bi).trim();
    // Only the gradients: an image beside one is an address, which can hold a
    // name or a signed query.
    return layers(bi).filter(function(l) { return /^[a-z-]*gradient\(/i.test(l) && !/(?:url|image|image-set|src|element)\(/i.test(l); }).join(', ').slice(0, 300);
  }

  return {
    unparsed: unparsed,
    colorHex: colorHex,
    pxNum: pxNum,
    pxToken: pxToken,
    weight: weight,
    corners: corners,
    radiusOf: radiusOf,
    SIDES: SIDES,
    drawn: drawn,
    borderOf: borderOf,
    bordersAll: bordersAll,
    family: family,
    gradientOf: gradientOf
  };
});
