// CSS Color 4 D65 matrices. Keep floating point channels until serialization.
window.__devtool_style_editor_ext_register('colour', function(host) {
  'use strict';
  var ui = host.ui;
  function linear(x) { return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
  function gamma(x) { return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055; }
  function cube(x) { return x * x * x; }
  function okToRgb(v) {
    var h = v[2] * Math.PI / 180, a = v[1] * Math.cos(h), b = v[1] * Math.sin(h);
    var l = cube(v[0] + 0.3963377774*a + 0.2158037573*b);
    var m = cube(v[0] - 0.1055613458*a - 0.0638541728*b);
    var s = cube(v[0] - 0.0894841775*a - 1.291485548*b);
    return [4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
      -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
      -0.0041960863*l - 0.7034186147*m + 1.707614701*s].map(function(x) { return 255 * gamma(x); });
  }
  function rgbToOk(rgb) {
    var v = rgb.map(function(x) { return linear(x / 255); });
    function root(a, b, c) { return Math.pow(a*v[0] + b*v[1] + c*v[2], 1/3); }
    var l = root(0.4122214708, 0.5363325363, 0.0514459929);
    var m = root(0.2119034982, 0.6806995451, 0.1073969566);
    var s = root(0.0883024619, 0.2817188376, 0.6299787005);
    var a = 1.9779984951*l - 2.428592205*m + 0.4505937099*s;
    var b = 0.0259040371*l + 0.7827717662*m - 0.808675766*s;
    var c = Math.sqrt(a*a + b*b);
    return [0.2104542553*l + 0.793617785*m - 0.0040720468*s, c,
      c < 1e-7 ? 0 : (Math.atan2(b, a)*180/Math.PI + 360)%360];
  }
  function channels(p) { return [p.r, p.g, p.b]; }
  function outside(rgb) { return rgb.some(function(x) { return x < -0.001 || x > 255.001; }); }
  function clip(x) { return Math.max(0, Math.min(255, x)); }
  function fmt(x) { return Number(x.toFixed(7)); }
  function parse(css) {
    var m = /^(oklch|hsla?)\(([^()]+)\)$/i.exec(css);
    if (m) {
      var ok = m[1].toLowerCase() === 'oklch';
      var tokens = m[2].trim().split(/\s*[,/]\s*|\s+/);
      if (tokens.length < 3 || tokens.length > 4) return;
      var v = tokens.map(function(t, i) {
        if (i === (ok ? 2 : 0)) t = t.replace(/deg$/, '');
        if (!/^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?%?$/i.test(t)) return NaN;
        return parseFloat(t) * (/%$/.test(t) ? i === 3 ? 0.01 : ok ? i === 1 ? 0.004 : 0.01 : 1 : 1);
      });
      var alpha = v.length === 4 ? v.pop() : 1;
      var hue = ok ? 2 : 0;
      v[hue] = (v[hue] % 360 + 360) % 360;
      if (!(alpha >= 0 && alpha <= 1) || !v.every(function(x, i) {
        return x >= 0 && x <= (ok ? [1, 0.5, 360] : [360, 100, 100])[i];
      })) return;
      return { model: ok ? 'OKLCH' : 'HSL', v: v, alpha: alpha };
    }
    // A raw author token may still have CSS Color 4 space/slash syntax.
    if (/^rgb\(/i.test(css) && css.indexOf('/') !== -1) css = css.replace(/^rgb/i, 'rgba');
    if (/^#[a-f0-9]{4}$/i.test(css)) css = css.replace(/[a-f0-9]/ig, '$&$&');
    var p = host.parseColor(css);
    if (p) return { model: 'Hex/RGB', v: channels(p), alpha: /^#.{8}$/.test(css) ? parseInt(css.slice(-2), 16)/255 : p.a };
  }
  function rgb(model, v) {
    if (model === 'OKLCH') return okToRgb(v);
    if (model === 'HSL') return channels(host.hslToRgb(v[0], v[1], v[2]));
    return v.slice();
  }
  function convert(model, color) {
    if (model === 'OKLCH') return rgbToOk(color);
    if (model === 'Hex/RGB') return color.map(Math.round);
    var hsl = host.rgbToHsl(color[0], color[1], color[2]);
    return [hsl.h, hsl.s, hsl.l];
  }
  function luminance(v) {
    return 0.2126*linear(v[0]/255) + 0.7152*linear(v[1]/255) + 0.0722*linear(v[2]/255);
  }
  function contrast(el, property) {
    var cs = getComputedStyle(el), unknown = 'unknown background';
    if (host.scopeLabel() !== 'inline' || property !== 'color' && property !== 'background-color' ||
        cs.backgroundImage && cs.backgroundImage !== 'none') return unknown;
    for (var n = el; n; n = n.parentElement) {
      var style = getComputedStyle(n);
      if (style.opacity && Number(style.opacity) !== 1 || style.filter && style.filter !== 'none' ||
          style.mixBlendMode && style.mixBlendMode !== 'normal') return unknown;
    }
    var bg = parse(cs.backgroundColor);
    var fg = parse(cs.color);
    if (!bg || !fg || bg.alpha !== 1 || fg.alpha !== 1) return unknown;
    var back = rgb(bg.model, bg.v), front = rgb(fg.model, fg.v);
    if (outside(back) || outside(front)) return unknown;
    var a = luminance(back), b = luminance(front);
    var ratio = (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
    var size = parseFloat(cs.fontSize), bold = cs.fontWeight === 'bold' || Number(cs.fontWeight) >= 700;
    var large = size >= 24 || bold && size >= 56/3;
    return { ratio: ratio, aa: ratio >= (large ? 3 : 4.5), aaa: ratio >= (large ? 4.5 : 7) };
  }

  function showContrast(status, result) {
    if (typeof result === 'string') {
      status.textContent = result;
      return;
    }
    status.textContent = result.ratio.toFixed(2) + ':1';
    ['AA', 'AAA'].forEach(function(label) {
      var pass = result[label.toLowerCase()];
      status.appendChild(document.createTextNode(' · '));
      var badge = status.appendChild(document.createElement('span'));
      badge.textContent = label + (pass ? ' ✓' : ' ×');
      badge.style.cssText = 'padding:2px 5px;border-radius:4px;font-weight:600;' +
        (pass ? 'background:#dcfce7;color:#166534' : 'background:#fee2e2;color:#991b1b');
    });
  }
  // CSSOM normalizes hex and HSL to RGB. Only recover a spelling from
  // one unambiguous declaration whose CSSOM value still agrees.
  function spelling(el, prop, value) {
    if (!/^rgba?\(/i.test(value) || host.change(prop)) return value;
    var text = host.authoredInline(el);
    if (!el.style.getPropertyValue(prop) || host.scopeLabel() !== 'inline') {
      var source = host.authored(el, prop, '', host.scopeLabel());
      var rule = source && source._rule, sheet = rule && rule.parentStyleSheet;
      if (!sheet || rule.parentRule || !sheet.ownerNode || sheet.ownerNode.tagName !== 'STYLE') return value;
      // Accept flat style blocks only. Validate the selector and position
      // against the live rule list in case a script has changed the sheet.
      text = sheet.ownerNode.textContent;
      if (/['"\\@]|\/\*/.test(text)) return value;
      var blocks = text.trim().split('}');
      if (blocks.pop() !== '' || blocks.length !== sheet.cssRules.length) return value;
      var index = Array.prototype.indexOf.call(sheet.cssRules, rule);
      if (index < 0) return value;
      var block = blocks[index].split('{');
      if (block.length !== 2 || block[0].trim() !== rule.selectorText) return value;
      text = block[1];
    }
    if (/['"{}\\]|\/\*/.test(text)) return value;
    var entries = text.split(';').filter(function(s) { return s.split(':')[0].trim().toLowerCase() === prop; });
    if (entries.length !== 1) return value;
    var raw = entries[0].slice(entries[0].indexOf(':') + 1).trim();
    var scratch = document.createElement('div').style;
    scratch.setProperty(prop, raw);
    return scratch.getPropertyValue(prop) === value ? raw : value;
  }

  function open(anchor, property, commit) {
    if (host.selection().length !== 1) return host.warn('Choose one element to verify its colour notation.');
    var el = host.selectedElement(), scope = host.scopeLabel(), source = host.readValue(el, property);
    source = host.resolved ? host.resolved(source) : spelling(el, property, source);
    var initial = parse(source);
    if (!initial) return host.warn('Cannot represent this colour or its units exactly. Use a literal RGB, HSL or OKLCH colour.');
    var model = initial.model, v = initial.v, alpha = initial.alpha, current = source;
    var panel = host.panel(), pop = document.createElement('div'), stack = !host.preview && window.__devtoolOverlayStack;
    var unwatch = host.watchMenu(close, function() { close(); });
    function close() {
      if (stack) stack.pop('colour-models');
      pop.remove();
      unwatch();
    }
    pop.dataset.colourEditor = '';
    var bar = ui.popover(pop, 'Colour', close), body = ui.body(pop);
    var status = ui.caption('');
    status.dataset.contrast = '';
    var warning, clamp, sample;
    function update(changed, preview) {
      if (el !== host.selectedElement() || scope !== host.scopeLabel() || !el.isConnected) return close();
      var color = rgb(model, v), out = outside(color);
      warning.textContent = out ? 'Outside sRGB gamut' : '';
      clamp.style.display = out ? '' : 'none';
      if (out && initial.model !== 'OKLCH') {
        warning.textContent += ' · clamp before applying';
        status.textContent = 'Contrast unavailable';
        return;
      }
      if (changed) {
        var values = (model === initial.model ? v : convert(initial.model, color.map(clip))).map(fmt);
        var suffix = alpha === 1 ? ')' : ' / ' + fmt(alpha) + ')';
        if (initial.model === 'OKLCH') current = 'oklch(' + values.join(' ') + suffix;
        else if (/^hsla\(/i.test(source)) current = 'hsla(' + values[0] + ', ' + values[1] + '%, ' + values[2] + '%, ' + fmt(alpha) + ')';
        else if (initial.model === 'HSL') current = 'hsl(' + values[0] + ' ' + values[1] + '% ' + values[2] + '%' + suffix;
        else current = host.encodeColor({ r: values[0], g: values[1], b: values[2], a: alpha },
          /^rgb/i.test(source) ? alpha === 1 && !/^rgba/i.test(source) ? 'rgb' : 'rgba' :
            alpha !== 1 || /^#(?:[a-f0-9]{4}|[a-f0-9]{8})$/i.test(source) ? 'hex8' :
            /^#[a-f0-9]{3}$/i.test(source) ? 'hex3' : 'hex6');
        if (preview) host.preview(property, current);
        else commit(current);
      }
      sample.style.backgroundColor = current;
      sample.title = current;
      showContrast(status, contrast(el, property));
    }
    function draw() {
      bar.textContent = body.textContent = '';
      bar.appendChild(ui.segmented(['Hex/RGB', 'HSL', 'OKLCH'], model, function(next) {
        var color = rgb(model, v);
        if (outside(color)) return host.warn('Clamp to sRGB before switching models.');
        // Re-read the last emitted CSS so switching through an integer
        // slider never quantizes an untouched OKLCH or HSL value.
        var last = parse(current);
        v = next === last.model ? last.v : convert(next, rgb(last.model, last.v).map(clip));
        model = next;
        draw();
      }));
      sample = body.appendChild(document.createElement('div'));
      sample.style.cssText = 'height:24px;flex:none;border-radius:4px;border:1px solid #94a3b8';
      var names = model === 'OKLCH' ? 'LCH' : model === 'HSL' ? 'HSL' : 'RGB';
      var bounds = model === 'OKLCH' ? [1, 0.5, 360] : model === 'HSL' ? [360, 100, 100] : [255, 255, 255];
      bounds.concat(1).forEach(function(max, i) {
        var label = names[i] || 'Alpha';
        function change(s, preview) {
          if (!s || !(Number(s) >= 0 && Number(s) <= max)) return host.warn('Enter ' + label + ' between 0 and ' + max + '.');
          if (model === 'Hex/RGB' && i < 3 && Number(s) % 1) return host.warn('RGB channels require whole numbers.');
          if (i === 3) alpha = Number(s);
          else v[i] = Number(s);
          update(true, preview);
        }
        var slider = body.appendChild(ui.sliderField({ caption: label, label: model + ' ' + label, min: 0, max: max,
          step: max <= 1 ? 0.001 : 1, value: fmt(i === 3 ? alpha : v[i]), onInput: function(s) { change(s, !!host.preview); } }));
        if (host.preview) slider.slider.onchange = function() { change(this.value); };
        slider.style.flex = 'none';
        slider.style.height = '28px';
        slider.field.input.onchange = function() {
          slider.slider.value = this.value;
          slider.paint();
          change(this.value);
        };
      });
      body.appendChild(status);
      warning = body.appendChild(ui.caption(''));
      clamp = body.appendChild(ui.button('Clamp to sRGB', function() {
        v = rgbToOk(okToRgb(v).map(clip));
        update(true);
        draw();
      }));
      update(false);
    }
    panel.appendChild(pop);
    if (stack) stack.push('colour-models', close);
    draw();
    host.placeMenu(anchor, pop, panel);
  }
  return { open: open };
});
