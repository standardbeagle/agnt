// Reads, converts and writes CSS colors.
window.__devtool_style_editor_part('color-values', [], function() {
  'use strict';

  function looksLikeColor(v) {
    return /^#[0-9a-f]{3,8}$|^rgba?\(|^hsla?\(|^oklch\(|^[a-z]+$/i.test(String(v).trim()) && !/^\d/.test(String(v).trim());
  }

  // Named CSS color keywords mapped to hex values.
  // Covers the CSS Color Level 4 named color set.
  var NAMED_COLORS = {
    aliceblue:'#f0f8ff',antiquewhite:'#faebd7',aqua:'#00ffff',aquamarine:'#7fffd4',
    azure:'#f0ffff',beige:'#f5f5dc',bisque:'#ffe4c4',black:'#000000',
    blanchedalmond:'#ffebcd',blue:'#0000ff',blueviolet:'#8a2be2',brown:'#a52a2a',
    burlywood:'#deb887',cadetblue:'#5f9ea0',chartreuse:'#7fff00',chocolate:'#d2691e',
    coral:'#ff7f50',cornflowerblue:'#6495ed',cornsilk:'#fff8dc',crimson:'#dc143c',
    cyan:'#00ffff',darkblue:'#00008b',darkcyan:'#008b8b',darkgoldenrod:'#b8860b',
    darkgray:'#a9a9a9',darkgreen:'#006400',darkgrey:'#a9a9a9',darkkhaki:'#bdb76b',
    darkmagenta:'#8b008b',darkolivegreen:'#556b2f',darkorange:'#ff8c00',darkorchid:'#9932cc',
    darkred:'#8b0000',darksalmon:'#e9967a',darkseagreen:'#8fbc8f',darkslateblue:'#483d8b',
    darkslategray:'#2f4f4f',darkslategrey:'#2f4f4f',darkturquoise:'#00ced1',darkviolet:'#9400d3',
    deeppink:'#ff1493',deepskyblue:'#00bfff',dimgray:'#696969',dimgrey:'#696969',
    dodgerblue:'#1e90ff',firebrick:'#b22222',floralwhite:'#fffaf0',forestgreen:'#228b22',
    fuchsia:'#ff00ff',gainsboro:'#dcdcdc',ghostwhite:'#f8f8ff',gold:'#ffd700',
    goldenrod:'#daa520',gray:'#808080',green:'#008000',greenyellow:'#adff2f',
    grey:'#808080',honeydew:'#f0fff0',hotpink:'#ff69b4',indianred:'#cd5c5c',
    indigo:'#4b0082',ivory:'#fffff0',khaki:'#f0e68c',lavender:'#e6e6fa',
    lavenderblush:'#fff0f5',lawngreen:'#7cfc00',lemonchiffon:'#fffacd',lightblue:'#add8e6',
    lightcoral:'#f08080',lightcyan:'#e0ffff',lightgoldenrodyellow:'#fafad2',lightgray:'#d3d3d3',
    lightgreen:'#90ee90',lightgrey:'#d3d3d3',lightpink:'#ffb6c1',lightsalmon:'#ffa07a',
    lightseagreen:'#20b2aa',lightskyblue:'#87cefa',lightslategray:'#778899',lightslategrey:'#778899',
    lightsteelblue:'#b0c4de',lightyellow:'#ffffe0',lime:'#00ff00',limegreen:'#32cd32',
    linen:'#faf0e6',magenta:'#ff00ff',maroon:'#800000',mediumaquamarine:'#66cdaa',
    mediumblue:'#0000cd',mediumorchid:'#ba55d3',mediumpurple:'#9370db',mediumseagreen:'#3cb371',
    mediumslateblue:'#7b68ee',mediumspringgreen:'#00fa9a',mediumturquoise:'#48d1cc',mediumvioletred:'#c71585',
    midnightblue:'#191970',mintcream:'#f5fffa',mistyrose:'#ffe4e1',moccasin:'#ffe4b5',
    navajowhite:'#ffdead',navy:'#000080',oldlace:'#fdf5e6',olive:'#808000',
    olivedrab:'#6b8e23',orange:'#ffa500',orangered:'#ff4500',orchid:'#da70d6',
    palegoldenrod:'#eee8aa',palegreen:'#98fb98',paleturquoise:'#afeeee',palevioletred:'#db7093',
    papayawhip:'#ffefd5',peachpuff:'#ffdab9',peru:'#cd853f',pink:'#ffc0cb',
    plum:'#dda0dd',powderblue:'#b0e0e6',purple:'#800080',rebeccapurple:'#663399',
    red:'#ff0000',rosybrown:'#bc8f8f',royalblue:'#4169e1',saddlebrown:'#8b4513',
    salmon:'#fa8072',sandybrown:'#f4a460',seagreen:'#2e8b57',seashell:'#fff5ee',
    sienna:'#a0522d',silver:'#c0c0c0',skyblue:'#87ceeb',slateblue:'#6a5acd',
    slategray:'#708090',slategrey:'#708090',snow:'#fffafa',springgreen:'#00ff7f',
    steelblue:'#4682b4',tan:'#d2b48c',teal:'#008080',thistle:'#d8bfd8',
    tomato:'#ff6347',turquoise:'#40e0d0',violet:'#ee82ee',wheat:'#f5deb3',
    white:'#ffffff',whitesmoke:'#f5f5f5',yellow:'#ffff00',yellowgreen:'#9acd32',
    transparent:'#00000000'
  };

  // Detect the color format of a CSS color string.
  // Returns one of: 'hex3', 'hex6', 'hex8', 'rgb', 'rgba', 'hsl', 'hsla', 'named', or null.
  function detectColorFormat(value) {
    if (!value || typeof value !== 'string') return null;
    var v = value.trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(v)) return 'hex3';
    if (/^#[0-9a-f]{6}$/i.test(v)) return 'hex6';
    if (/^#[0-9a-f]{8}$/i.test(v)) return 'hex8';
    if (/^rgba\s*\(/.test(v)) return 'rgba';
    if (/^rgb\s*\(/.test(v)) return 'rgb';
    if (/^hsla\s*\(/.test(v)) return 'hsla';
    if (/^hsl\s*\(/.test(v)) return 'hsl';
    if (NAMED_COLORS[v] !== undefined) return 'named';
    return null;
  }

  // Clamp a number between min and max.
  function clampNum(n, min, max) {
    return n < min ? min : n > max ? max : n;
  }

  // Parse any supported CSS color value into {r, g, b, a} (0-255 for rgb, 0-1 for a).
  // Returns null if the value cannot be parsed.
  function parseColor(value) {
    if (!value || typeof value !== 'string') return null;
    var v = value.trim().toLowerCase();

    // Named colors
    if (NAMED_COLORS[v] !== undefined) {
      return parseColor(NAMED_COLORS[v]);
    }

    // #rgb
    if (/^#[0-9a-f]{3}$/i.test(v)) {
      return {
        r: parseInt(v[1] + v[1], 16),
        g: parseInt(v[2] + v[2], 16),
        b: parseInt(v[3] + v[3], 16),
        a: 1
      };
    }

    // #rrggbb
    if (/^#[0-9a-f]{6}$/i.test(v)) {
      return {
        r: parseInt(v.substr(1, 2), 16),
        g: parseInt(v.substr(3, 2), 16),
        b: parseInt(v.substr(5, 2), 16),
        a: 1
      };
    }

    // #rrggbbaa
    if (/^#[0-9a-f]{8}$/i.test(v)) {
      return {
        r: parseInt(v.substr(1, 2), 16),
        g: parseInt(v.substr(3, 2), 16),
        b: parseInt(v.substr(5, 2), 16),
        a: Math.round(parseInt(v.substr(7, 2), 16) / 255 * 100) / 100
      };
    }

    // rgb(r, g, b) or rgb(r g b)
    var rgbMatch = v.match(/^rgb\s*\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)\s*\)/);
    if (rgbMatch) {
      return {
        r: clampNum(parseInt(rgbMatch[1], 10), 0, 255),
        g: clampNum(parseInt(rgbMatch[2], 10), 0, 255),
        b: clampNum(parseInt(rgbMatch[3], 10), 0, 255),
        a: 1
      };
    }

    // rgba(r, g, b, a) or rgba(r g b / a)
    var rgbaMatch = v.match(/^rgba\s*\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)\s*[,/]\s*([\d.]+)\s*\)/);
    if (rgbaMatch) {
      return {
        r: clampNum(parseInt(rgbaMatch[1], 10), 0, 255),
        g: clampNum(parseInt(rgbaMatch[2], 10), 0, 255),
        b: clampNum(parseInt(rgbaMatch[3], 10), 0, 255),
        a: clampNum(parseFloat(rgbaMatch[4]), 0, 1)
      };
    }

    // hsl(h, s%, l%) or hsl(h s% l%)
    var hslMatch = v.match(/^hsl\s*\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)%?\s*[,\s]\s*([\d.]+)%?\s*\)/);
    if (hslMatch) {
      var rgba = hslToRgb(parseFloat(hslMatch[1]), parseFloat(hslMatch[2]), parseFloat(hslMatch[3]));
      rgba.a = 1;
      return rgba;
    }

    // hsla(h, s%, l%, a) or hsla(h s% l% / a)
    var hslaMatch = v.match(/^hsla\s*\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)%?\s*[,\s]\s*([\d.]+)%?\s*[,/]\s*([\d.]+)\s*\)/);
    if (hslaMatch) {
      var rgbaFromHsl = hslToRgb(parseFloat(hslaMatch[1]), parseFloat(hslaMatch[2]), parseFloat(hslaMatch[3]));
      rgbaFromHsl.a = clampNum(parseFloat(hslaMatch[4]), 0, 1);
      return rgbaFromHsl;
    }

    return null;
  }

  // Convert HSL values to {r, g, b} (0-255).
  // h: 0-360, s: 0-100, l: 0-100
  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = clampNum(s, 0, 100) / 100;
    l = clampNum(l, 0, 100) / 100;

    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs((h / 60) % 2 - 1));
    var m = l - c / 2;
    var rp, gp, bp;

    if (h < 60)       { rp = c; gp = x; bp = 0; }
    else if (h < 120) { rp = x; gp = c; bp = 0; }
    else if (h < 180) { rp = 0; gp = c; bp = x; }
    else if (h < 240) { rp = 0; gp = x; bp = c; }
    else if (h < 300) { rp = x; gp = 0; bp = c; }
    else               { rp = c; gp = 0; bp = x; }

    return {
      r: Math.round((rp + m) * 255),
      g: Math.round((gp + m) * 255),
      b: Math.round((bp + m) * 255)
    };
  }

  // Convert {r, g, b} to {h, s, l} (h: 0-360, s: 0-100, l: 0-100).
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var d = max - min;
    var l = (max + min) / 2;
    var h = 0, s = 0;

    if (d > 0) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = 60 * (((g - b) / d) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
      if (h < 0) h += 360;
    }

    return {
      h: Math.round(h),
      s: Math.round(s * 100),
      l: Math.round(l * 100)
    };
  }

  // Convert an {r, g, b, a} object to a 6-digit hex string (#rrggbb).
  function rgbaToHex6(rgba) {
    var rr = ('0' + rgba.r.toString(16)).slice(-2);
    var gg = ('0' + rgba.g.toString(16)).slice(-2);
    var bb = ('0' + rgba.b.toString(16)).slice(-2);
    return '#' + rr + gg + bb;
  }

  // Format an {r, g, b, a} color back to the specified format string.
  function formatColor(rgba, format) {
    switch (format) {
      case 'hex3': {
        var hex = rgbaToHex6(rgba);
        // Collapse to 3-digit if possible (each pair is identical digits)
        if (hex[1] === hex[2] && hex[3] === hex[4] && hex[5] === hex[6]) {
          return '#' + hex[1] + hex[3] + hex[5];
        }
        return hex;
      }
      case 'hex6':
        return rgbaToHex6(rgba);
      case 'hex8': {
        var alphaHex = ('0' + Math.round(rgba.a * 255).toString(16)).slice(-2);
        return rgbaToHex6(rgba) + alphaHex;
      }
      case 'rgb':
        return 'rgb(' + rgba.r + ', ' + rgba.g + ', ' + rgba.b + ')';
      case 'rgba':
        return 'rgba(' + rgba.r + ', ' + rgba.g + ', ' + rgba.b + ', ' + rgba.a + ')';
      case 'hsl': {
        var hsl = rgbToHsl(rgba.r, rgba.g, rgba.b);
        return 'hsl(' + hsl.h + ', ' + hsl.s + '%, ' + hsl.l + '%)';
      }
      case 'hsla': {
        var hsla = rgbToHsl(rgba.r, rgba.g, rgba.b);
        return 'hsla(' + hsla.h + ', ' + hsla.s + '%, ' + hsla.l + '%, ' + rgba.a + ')';
      }
      case 'named': {
        // Reverse lookup: find named color matching this hex
        var hexVal = rgbaToHex6(rgba);
        var names = Object.keys(NAMED_COLORS);
        for (var ni = 0; ni < names.length; ni++) {
          if (NAMED_COLORS[names[ni]] === hexVal) return names[ni];
        }
        return hexVal;
      }
      default:
        return rgbaToHex6(rgba);
    }
  }

  function isCssNamedColor(ident) {
    var low = ident.toLowerCase();
    return low === 'currentcolor' || NAMED_COLORS[low] !== undefined;
  }

  function formatRgbOrRgba(r, g, b, a) {
    if (a !== undefined && a < 1) {
      var cleanA = Math.round(a * 1000) / 1000;
      return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + cleanA + ')';
    }
    return 'rgb(' + r + ', ' + g + ', ' + b + ')';
  }

  return {
    looksLikeColor: looksLikeColor,
    detectColorFormat: detectColorFormat,
    clampNum: clampNum,
    parseColor: parseColor,
    hslToRgb: hslToRgb,
    rgbToHsl: rgbToHsl,
    rgbaToHex6: rgbaToHex6,
    formatColor: formatColor,
    isCssNamedColor: isCssNamedColor,
    formatRgbOrRgba: formatRgbOrRgba
  };
});
