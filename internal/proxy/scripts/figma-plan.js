(function (global) {
  'use strict';
  var sides = ['top', 'right', 'bottom', 'left'];
  var cap = function (s) {
    return s[0].toUpperCase() + s.slice(1);
  };
  var edge = function (n, k) {
    return sides.map(function (s) {
      return px(n.css[k + '-' + s]);
    });
  };
  var border = function (n) {
    return sides.map(function (s) {
      return px(n.css['border-' + s + '-width']);
    });
  };
  var authored = function (n, k) {
    if (n.unsure && n.unsure.includes(k)) return n.css[k];
    return n.declared && n.declared[k] && n.declared[k].value;
  };
  var onlyVar = /^var\(\s*(--[\w-]+)\s*\)$/;

  function rgba(s) {
    var named = {
      transparent: '#00000000',
      black: '#000000',
      white: '#ffffff',
      red: '#ff0000',
      green: '#008000',
      blue: '#0000ff'
    };
    s = named[s || 'transparent'] || s;
    var channels;
    if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(s)) {
      var hex = s.slice(1);
      if (hex.length <= 4)
        hex = hex.replace(/./g, function (c) {
          return c + c;
        });
      channels = hex.match(/../g).map(function (pair) {
        return parseInt(pair, 16) / 255;
      });
    } else if (/^rgba?\(/.test(s)) {
      channels = s.match(/-?[\d.]+%?/g).map(function (v, i) {
        return Math.max(0, Math.min(1, px(v) / (v.endsWith('%') ? 100 : i === 3 ? 1 : 255)));
      });
    }
    if (!channels || channels.length < 3) throw Error('Unsupported color');
    return { r: channels[0], g: channels[1], b: channels[2], a: channels.length === 4 ? channels[3] : 1 };
  }

  function split(s, sep) {
    sep = sep || ',';
    var depth = 0,
      quote = '',
      start = 0;
    var list = [];
    for (var i = 0; i < s.length; i++) {
      if (s[i] === '\\') {
        i++;
        continue;
      }
      if (quote) {
        if (s[i] === quote) quote = '';
        continue;
      }
      if (s[i] === '"' || s[i] === "'") {
        quote = s[i];
        continue;
      }
      if (s[i] === '(') depth++;
      if (s[i] === ')') depth--;
      if (!depth && s[i] === sep) {
        list.push(s.slice(start, i).trim());
        start = i + 1;
      }
    }
    return list.concat(s.slice(start).trim()).filter(Boolean);
  }

  function gradient(n, s, limit) {
    var args = split(s.slice(s.indexOf('(') + 1, -1)),
      w = n.box.w,
      h = n.box.h;
    var angular = s.includes('conic-gradient'),
      radial = s.includes('radial-gradient');
    var type = angular ? 'GRADIENT_ANGULAR' : radial ? 'GRADIENT_RADIAL' : 'GRADIENT_LINEAR';
    if ((angular || radial) && !/^(rgb|#|transparent|white|black)/.test(args[0])) args.shift();
    if (angular || radial || s.startsWith('repeating-'))
      limit(n, 'background-image', 'Used one gradient fill', 'Its center, spread and repetition may differ', s);
    var dx = 0,
      dy = 1;
    if (args[0].startsWith('to ')) {
      var side = args.shift();
      dx = +side.includes('right') - side.includes('left');
      dy = +side.includes('bottom') - side.includes('top');
      if (dx && dy) {
        dx *= h;
        dy *= w;
      }
      var norm = Math.hypot(dx, dy);
      dx /= norm;
      dy /= norm;
    } else if (/(deg|turn|rad)$/.test(args[0])) {
      var a = args.shift(),
        rad = px(a) * (a.endsWith('turn') ? 2 * Math.PI : a.endsWith('rad') ? 1 : Math.PI / 180);
      dx = Math.sin(rad);
      dy = -Math.cos(rad);
    }
    // Project normalized box coordinates onto the CSS gradient line.
    var length = (radial ? Math.hypot(w, h) / 2 : Math.abs(w * dx) + Math.abs(h * dy)) || 1;
    var row = function (x, y) {
      return [x, y, (1 - x - y) / 2];
    };
    var gradientTransform =
      angular || radial
        ? [
            [1, 0, 0],
            [0, 1, 0]
          ]
        : [row((w * dx) / length, (h * dy) / length), row((-w * dy) / length, (h * dx) / length)];
    var stops = args.flatMap(function (arg) {
      var at = split(arg, ' '),
        c = at.shift();
      return (at.length ? at : [null]).map(function (v) {
        return {
          color: rgba(c),
          position:
            v == null
              ? null
              : px(v) / (v.endsWith('%') ? 100 : v.endsWith('deg') ? 360 : v.endsWith('turn') ? 1 : length)
        };
      });
    });
    if (stops[0].position == null) stops[0].position = 0;
    if (stops.at(-1).position == null) stops.at(-1).position = 1;
    var last = 0;
    for (var i = 1; i < stops.length; i++)
      if (stops[i].position != null) {
        var lo = stops[last].position,
          hi = Math.max(lo, stops[i].position);
        for (var j = last + 1; j <= i; j++) stops[j].position = lo + ((hi - lo) * (j - last)) / (i - last);
        last = i;
      }
    if (
      stops.some(function (s, i) {
        return i && s.position === stops[i - 1].position;
      })
    )
      limit(n, 'background-image', 'Kept the color stops together', 'Sharp edges may look softer', s);
    // Clip after distributing implicit stops. CSS interpolates premultiplied colors.
    function edgeStop(position) {
      var i = stops.findIndex(function (stop) {
        return stop.position >= position;
      });
      if (i <= 0) return { position: position, color: stops.at(i).color };
      var left = stops[i - 1],
        right = stops[i],
        t = (position - left.position) / (right.position - left.position),
        a = left.color.a * (1 - t),
        b = right.color.a * t;
      var color = { a: a + b };
      ['r', 'g', 'b'].forEach(function (key) {
        color[key] = color.a ? (left.color[key] * a + right.color[key] * b) / color.a : 0;
      });
      return { position: position, color: color };
    }
    if (stops[0].position < 0 || stops.at(-1).position > 1) {
      var inside = stops.filter(function (stop) {
        return stop.position >= 0 && stop.position <= 1;
      });
      if (!inside.length || inside[0].position > 0) inside.unshift(edgeStop(0));
      if (inside.at(-1).position < 1) inside.push(edgeStop(1));
      stops = inside;
    }
    return { type: type, gradientTransform: gradientTransform, gradientStops: stops };
  }

  function font(n, fonts, limit) {
    var c = n.css,
      stack = c['font-family'] || '';
    var families = [(fonts || {})[stack]]
      .concat(
        split(stack).map(function (s) {
          return s.replace(/["']/g, '');
        })
      )
      .filter(function (s) {
        return (
          s &&
          !/^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-.*|emoji|math|fangsong|inherit)$/i.test(s)
        );
      });
    if (!families.length)
      limit(n, 'font-family', 'Requested Inter', 'The page only specifies a generic font family', stack);
    return {
      font: {
        families: families.length ? Array.from(new Set(families)) : ['Inter'],
        weight: px(c['font-weight']) || (c['font-weight'] === 'bold' ? 700 : 400),
        italic: /italic|oblique/.test(c['font-style'])
      },
      size: px(c['font-size']) || 16,
      lineHeight: px(c['line-height']) || 'AUTO',
      letterSpacing: px(c['letter-spacing']),
      textCase:
        { uppercase: 'UPPER', lowercase: 'LOWER', capitalize: 'TITLE' }[c['text-transform']] || 'ORIGINAL',
      decoration: /underline/.test(c['text-decoration-line'])
        ? 'UNDERLINE'
        : /line-through/.test(c['text-decoration-line'])
          ? 'STRIKETHROUGH'
          : 'NONE'
    };
  }

  function outline(c) {
    return c['outline-style'] !== 'none' && px(c['outline-width']) > 0;
  }

  function spaceAround(m) {
    return ['above', 'to the right', 'below', 'to the left']
      .map(function (side, i) {
        return m[i] ? Math.round(m[i] * 100) / 100 + ' px ' + side : '';
      })
      .filter(Boolean)
      .join(', ');
  }

  // Browsers name one edge several ways, and newer ones report flex-end as flow-end.
  function edgeName(v) {
    return (v || '')
      .replace(/^(?:safe|unsafe|first|last|legacy) /, '')
      .replace(/^(?:flex|flow|self)-(?=start$|end$)/, '')
      .replace(/^-webkit-/, '');
  }
  function align(v, reverse) {
    // A reversed row starts at its far edge. Plain start and end, left and right do not follow it.
    if (reverse && /^(?:|normal|stretch|(?:flex|flow)-start)$/.test((v || '').replace(/^(?:safe|unsafe) /, ''))) return 'MAX';
    if (reverse && /(?:flex|flow)-end$/.test(v)) return 'MIN';
    return (
      { center: 'CENTER', end: 'MAX', right: 'MAX', 'space-between': 'SPACE_BETWEEN', baseline: 'BASELINE' }[
        edgeName(v)
      ] || 'MIN'
    );
  }

  function positioned(n) {
    return /^(absolute|fixed|sticky)$/.test(n.css.position);
  }

  function transformed(n) {
    return ['transform', 'rotate', 'scale', 'translate'].find(function (k) {
      var v = n.css[k] || (n.extra || {})[k];
      return v && v !== 'none';
    }) || (n.turn && 'transform');
  }

  function sentence(s) {
    var labels = {
      FIXED: 'Kept the measured size',
      HUG: 'Sized the layer to its content',
      FILL: 'Filled the available space',
      AUTO: 'Used automatic line height',
      DROP_SHADOW: 'Applied a shadow to the text',
      itemSpacing: 'Used equal spacing'
    };
    s = labels[s] || s;
    return cap(s) + (/[.!?]$/.test(s) ? '' : '.');
  }

  // The snapshot owns measured geometry. Only CSS and markup decide the layer tree.
  function buildPlan(snap) {
    var wrapped = new Set(),
      wrappers = new Map();
    var limits = [],
      images = snap.images || {},
      owners = new Map(),
      inlineOwners = new Set(),
      byId = new Map();
    var stats = { nodes: 0, wrappers: 0, frozenParents: 0, autoLayout: 0, grid: 0, text: 0, images: 0 };
    function limit(n, property, did, why, css, tier) {
      if (css === undefined) css = authored(n, property) || n.css[property];
      tier = tier || 'approximates';
      limits.push({
        node: n.id,
        property: property,
        css: css,
        tier: tier,
        did: did,
        why: why,
        owner: n
      });
    }

    var tokens = new Map(
      (snap.customProps || []).map(function (t) {
        return [t.declId, t];
      })
    );

    function variable(id, seen) {
      seen = seen || new Set();
      var t = tokens.get(id);
      if (
        !t ||
        seen.has(id) ||
        !['px', 'color'].includes(t.kind) ||
        /\b(calc|clamp|min|max|color-mix)\(/.test(t.value)
      )
        return;
      if (/var\(/.test(t.value)) {
        seen.add(id);
        if (!onlyVar.test(t.value) || (variable(t.aliasOf, seen) || {}).kind !== t.kind) return;
      }
      return t;
    }

    function binding(n, k, type) {
      var d = (n.declared || {})[k];
      if (!d || !onlyVar.test(d.value)) return;
      var t = variable(d.varDecl);
      if (t && onlyVar.exec(d.value)[1] === t.name && t.kind === (type === 'COLOR' ? 'color' : 'px'))
        return t.declId;
    }

    function inverse(n, css, ambiguous) {
      var d = (n.declared || {})[css],
        v = binding(n, css, /color/.test(css) ? 'COLOR' : 'FLOAT');
      var exact = !!d && !ambiguous && (!!v || !/var\(|%|em|vw|vh|calc\(|auto|content|inherit/.test(d.value));
      var inv = { css: css, declId: (d && d.declId) || null, var: v };
      inv[exact ? 'exact' : 'ambiguous'] = true;
      return inv;
    }

    function node(n, type, role, name, b) {
      b = b || n.box;
      if (++stats.nodes > 500) throw Error('This component has more than 500 layers. Select a smaller one.');
      var p = {
        id: 's' + stats.nodes,
        type: type,
        role: role,
        name: name,
        snapshotNodes: [n.id],
        box: Object.assign({}, b),
        w: b.w,
        h: b.h,
        sizingH: 'FIXED',
        sizingV: 'FIXED',
        inv: {}
      };
      if (role !== 'wrapper' && role !== 'merged-text') owners.set(n, p);
      return p;
    }

    // Match design-lib's utility prefixes without loading it in Node.
    var UTILITY =
      /^(?:-?(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|w|h|min|max|flex|grid|gap|space|divide|text|font|leading|tracking|bg|from|via|to|border|rounded|shadow|ring|outline|items|justify|content|self|place|col|row|order|z|top|left|right|bottom|inset|overflow|whitespace|break|truncate|transition|duration|ease|delay|animate|opacity|cursor|select|pointer|sr|not|d|align|float|clear|object|aspect|fill|stroke|underline|uppercase|lowercase|capitalize|italic|antialiased|visible|invisible|static|fixed|absolute|relative|sticky|hidden|block|inline|table|contents|list|decoration|indent|backdrop|blur|filter|transform|scale|rotate|translate|skew|origin|appearance|resize|snap|scroll|touch|will|container|columns|basis|grow|shrink|position|display|mw|mh|vw|vh|fs|fw|lh|ms|me|ps|pe|rounded|lg|md|sm|xl)(?:-|$))/;
    function label(n) {
      if (n.hidden && n !== snap.root) return 'hidden';
      var a = n.attrs || {};
      var cls = (n.classes || []).filter(function (s) {
        return /^[a-z][\w-]*$/i.test(s) && !UTILITY.test(s.toLowerCase()) && !/[a-f0-9]{7,}|\d{3,}/i.test(s);
      });
      return (
        n.generated ||
        a['data-component'] ||
        n.idAttr ||
        (/^[a-z][\w-]*$/i.test(a['data-testid'] || '') && a['data-testid']) ||
        cls.sort(function (a, b) {
          return b.length - a.length;
        })[0] ||
        n.tag
      );
    }

    function image(n, img, size, background) {
      if (!images[img]) {
        if (
          !(snap.limits || []).some(function (l) {
            return l.node === n.id && l.property === 'src';
          })
        )
          limit(n, 'src', 'Left the image out.', 'The image could not be read.', '', 'does not map');
        return;
      }
      stats.images++;
      var info = images[img],
        stretched = !background && size === 'fill';
      // Stretching to a box of the image's own shape is the same picture.
      var same = stretched && Math.abs(info.w * n.box.h - info.h * n.box.w) <= 0.01 * info.h * n.box.w;
      if (size && !same && !['contain', 'cover'].includes(size)) {
        var why = 'The original fit may crop differently.';
        if (background) background('background-size', size, 'Filled the layer', why);
        else limit(n, 'object-fit', 'Filled the layer', why, size);
      }
      return { type: 'IMAGE', img: img, scaleMode: size === 'contain' ? 'FIT' : 'FILL' };
    }

    function solid(n, k) {
      var value;
      try {
        value = rgba(n.css[k] || (k === 'color' ? 'black' : 'transparent'));
      } catch (e) {
        limit(n, k, 'Left out the paint.', 'This color cannot be represented.', n.css[k], 'does not map');
        value = rgba();
      }
      var a = value.a,
        color = { r: value.r, g: value.g, b: value.b };
      return { type: 'SOLID', color: color, opacity: a, var: binding(n, k, 'COLOR') };
    }

    function shadows(n, key) {
      var s = n.css[key];
      if (!s || s === 'none') return [];
      if (key === 'text-shadow') limit(n, key, 'DROP_SHADOW', 'Figma applies the shadow to the whole text layer');
      return split(s).flatMap(function (layer) {
        if (/(?:oklch|oklab|color|lab|lch)\(/.test(layer)) {
          limit(n, key, 'Left out one shadow', 'The shadow color is unsupported', layer, 'does not map');
          return [];
        }
        var parts = split(layer, ' '),
          lengths = parts
            .filter(function (v) {
              return /^-?[\d.]/.test(v);
            })
            .map(px),
          x = lengths[0],
          y = lengths[1],
          radius = lengths[2] || 0,
          spread = lengths[3] || 0;
        return {
          type: parts.includes('inset') ? 'INNER_SHADOW' : 'DROP_SHADOW',
          color: rgba(
            parts.find(function (v) {
              return /^rgba?\(|^#/.test(v);
            }) || n.css.color
          ),
          offset: { x: x, y: y },
          radius: radius,
          spread: spread,
          visible: true,
          blendMode: 'NORMAL'
        };
      });
    }

    function pattern(n, p, key, w) {
      var style = n.css[key];
      if (!style || style === 'solid') return;
      if (style === 'dashed') p.dashPattern = w < 3 ? [3 * w, 2 * w] : [2 * w, w]; // Blink's dash and gap ratios
      limit(
        n,
        key,
        p.dashPattern ? 'Used uniform dashes' : 'Used a solid line',
        'Figma draws this pattern differently',
        style
      );
    }

    var mixedBorders = new Set();
    function paint(n, p) {
      var c = n.css,
        bg = 'background-color',
        layers = split(c['background-image'] || 'none');
      p.fills = [];
      var base = solid(n, bg);
      if (base.opacity || base.var) p.fills.push(base);
      var lists = {};
      function at(key, initial) {
        if (!lists[key]) lists[key] = split(c[key] || (n.extra || {})[key] || initial);
        return lists[key][i % lists[key].length];
      }
      function difference(key, value, did, why) {
        if (layers.length > 1) did += ' for background ' + (i + 1);
        limit(n, key, did, why, value);
      }
      for (var i = layers.length - 1; i >= 0; i--) {
        var l = layers[i];
        if (l === 'none' && !(i === layers.length - 1 && base.opacity)) continue;
        var clip = at('background-clip', 'border-box');
        if (clip !== 'border-box')
          difference('background-clip', clip, 'Painted to the border', 'The fill covers the whole layer');
        if (l === 'none') continue;
        var origin = at('background-origin', 'padding-box'),
          blend = at('background-blend-mode', 'normal'),
          attachment = at('background-attachment', 'scroll');
        if (origin !== 'padding-box')
          difference('background-origin', origin, 'Used the layer bounds', 'The fill has no separate origin');
        if (blend !== 'normal')
          difference('background-blend-mode', blend, 'Used normal blending', 'The fills do not blend separately');
        if (attachment !== 'scroll')
          difference('background-attachment', attachment, 'Kept the background on the layer', 'The export cannot scroll');
        var size = at('background-size', 'auto'),
          repeat = at('background-repeat', 'repeat'),
          url = l.startsWith('url('),
          full = /^(auto|cover|contain|100%|auto auto|100% 100%)$/.test(size);
        ['background-position-x', 'background-position-y'].forEach(function (key) {
          var pos = at(key, '0%');
          if (url ? pos !== '50%' : !(full && pos.endsWith('%')) && !/^0(px|%)?$/.test(pos))
            difference(key, pos, url ? 'Centered the image' : 'Filled the layer', 'The fill has no separate offset');
        });
        if ((url || !full) && repeat !== 'no-repeat')
          difference('background-repeat', repeat, 'Used one fill', 'The fill does not tile');
        if (url) {
          var fill = image(n, l.slice(4, -1).replace(/^["']|["']$/g, ''), size, difference);
          if (fill) p.fills.push(fill);
        } else if (/^(repeating-)?(linear|radial|conic)-gradient\(/.test(l)) {
          try {
            p.fills.push(gradient(n, l, limit));
            if (!full)
              difference('background-size', size, 'Stretched the gradient over the layer', 'The gradient fills the layer');
          } catch (e) {
            limit(
              n,
              'background-image',
              'Left out the gradient',
              'Some of its stops cannot be converted',
              l,
              'does not map'
            );
          }
        } else
          limit(
            n,
            'background-image',
            'Left out this background',
            'Figma cannot draw this kind of background',
            l,
            'does not map'
          );
      }
      if (n.tag === 'img') {
        var fill = image(n, n.img, c['object-fit']);
        if (fill) p.fills.push(fill);
      }
      p.inv.fills = inverse(
        n,
        n.tag === 'img' ? 'src' : layers[0] === 'none' ? bg : 'background-image',
        p.fills.length > 1
      );
      if (p.fills.length > 1 && base.opacity) p.inv['fills.0'] = inverse(n, bg);
      var weights = border(n),
        w = Math.max.apply(null, weights);
      if (w) {
        var sideKey = 'border-' + sides[weights.indexOf(w)] + '-';
        p.strokes = [solid(n, sideKey + 'color')];
        p.inv.strokes = inverse(n, sideKey + 'color');
        p.strokeAlign = 'INSIDE';
        p.strokesIncludedInLayout = true;
        p.strokeWeight = w;
        if (
          weights.some(function (x) {
            return x !== w;
          })
        )
          p.weights = weights;
        weights.forEach(function (weight, i) {
          if (!weight) return;
          var side = 'border-' + sides[i] + '-';
          if (binding(n, side + 'color', 'COLOR') !== p.strokes[0].var) mixedBorders.add(n);
          ['color', 'style'].forEach(function (attr) {
            if (c[side + attr] !== c[sideKey + attr])
              limit(n, side + attr, 'Used the widest side’s ' + attr, 'Figma shares one stroke across the border');
          });
        });
        if (mixedBorders.has(n)) {
          delete p.strokes[0].var;
          p.inv.strokes = inverse(n, sideKey + 'color', true);
          limit(n, 'border-color', 'Left out the variable', 'Only some sides use it', c[sideKey + 'color']);
        }
        pattern(n, p, sideKey + 'style', w);
      }
      var elliptic = '';
      var radii = ['top-left', 'top-right', 'bottom-right', 'bottom-left'].map(function (k) {
        var prop = 'border-' + k + '-radius',
          v = c[prop] || '0';
        if ((/%/.test(v) && Math.abs(p.w - p.h) > 0.5) || / /.test(v)) elliptic = elliptic || v;
        return px(v) * (v.split(' ')[0].endsWith('%') ? Math.min(p.w, p.h) / 100 : 1);
      });
      if (elliptic)
        limit(n, 'border-radius', 'Used circular corners', 'Figma cannot draw an elliptical corner', elliptic);
      if (radii.some(Boolean)) p.radii = radii;
      var effects = shadows(n, 'box-shadow');
      ['filter', 'backdrop-filter'].forEach(function (k) {
        if (c[k] && c[k] !== 'none') {
          if (/^blur\([^)]+\)$/.test(c[k]))
            effects.push({
              type: k === 'filter' ? 'LAYER_BLUR' : 'BACKGROUND_BLUR',
              radius: px(c[k].slice(5)),
              visible: true
            });
          else limit(n, k, 'Left out the filter', 'Only blur can be reproduced', c[k], 'does not map');
        }
      });
      if (effects.length) p.effects = effects;
      if (c.opacity !== '' && +c.opacity < 1) p.opacity = +c.opacity;
      if (c['mix-blend-mode'] && c['mix-blend-mode'] !== 'normal') {
        if (c['mix-blend-mode'].startsWith('plus-'))
          limit(
            n,
            'mix-blend-mode',
            'Used normal blending',
            'This blend is unavailable',
            c['mix-blend-mode'],
            'does not map'
          );
        else p.blendMode = c['mix-blend-mode'].toUpperCase().replaceAll('-', '_');
      }
      ['overflow-x', 'overflow-y'].forEach(function (k) {
        if (/hidden|clip|auto|scroll/.test(c[k])) p.clipsContent = true;
        if (/auto|scroll/.test(c[k])) limit(n, k, 'Clipped the layer', 'The exported view cannot scroll');
      });
    }

    function transform(n, p) {
      var c = n.css;
      var raw = c.transform;
      if (n.turn) {
        // The box lies upright here. Figma places a rotated layer by its own top left corner.
        var t = (n.turn * Math.PI) / 180,
          a = Math.cos(t),
          b = Math.sin(t);
        p.w = n.box.w;
        p.h = n.box.h;
        p.box = Object.assign({}, n.box);
        p.rotation = -n.turn;
        p.x += (p.w - a * p.w + b * p.h) / 2;
        p.y += (p.h - b * p.w - a * p.h) / 2;
        return;
      }
      // The measured box already includes a translation, and a full turn changes nothing.
      if (!raw || raw === 'none' || /^matrix\(1, ?0, ?0, ?1,/.test(raw)) return;
      limit(
        n,
        'transform',
        'Kept the bounding box.',
        'Scaling, skew and 3D effects cannot be edited here.',
        raw,
        'does not map'
      );
    }

    function textItem(n, group) {
      var runs = [],
        merged = [];
      function flatten(owner, kids) {
        kids.forEach(function (child) {
          if (child.text != null) {
            if (child.css && child.id) {
              // Direct text of display:contents keeps its original owner.
              merged.push({ child: child, start: runs.length, end: runs.length + 1 });
              runs.push(Object.assign({ owner: child }, child));
            } else runs.push(Object.assign({ owner: owner }, child));
          } else if (child.tag === 'br') {
            merged.push({ child: child, start: runs.length, end: runs.length + 1 });
            runs.push({ owner: child, text: '\n' });
          } else {
            var start = runs.length;
            flatten(child, content(child));
            merged.push({ child: child, start: start, end: runs.length });
          }
        });
      }
      flatten(n, group);
      var style = n;
      if (group.length === 1 && group[0].text != null && group[0].css)
        style = group[0].id ? group[0] : Object.assign({ id: n.id }, group[0]);
      var preserve = false;
      var chars = '',
        lines = 1;
      var ranges = [],
        refs = [],
        boxes = [],
        first;
      runs.forEach(function (r) {
        var s = r.text,
          css = r.css || r.owner.css;
        if (parseFloat(css['font-size']) === 0) {
          limit(r.owner, 'font-size', 'Left out the text', 'Its font size is zero', '0px', 'does not map');
          return;
        }
        var keep = n.field || /^(pre|pre-wrap|break-spaces)$/.test(css['white-space'] || n.css['white-space']);
        if (!keep && (!chars || chars.endsWith(' '))) s = s.replace(/^ +/, '');
        if (!s) return;
        preserve = keep;
        var range = [chars.length, chars.length + s.length];
        chars += s;
        r.range = range;
        refs.push({ id: r.owner.id, range: range, pseudo: r.owner !== n ? r.owner.generated : undefined });
        if (r.owner !== n && r.owner !== style)
          ranges.push(Object.assign({ range: range, fills: [solid(r.owner, 'color')] }, font(r.owner, snap.fonts, limit)));
        if (r.box && r.box.h) {
          if (!boxes.length) first = r;
          boxes.push(r.box);
        }
        lines = Math.max(lines, r.lines || 1);
      });
      // Capture collapses ordinary CSS whitespace into ASCII spaces.
      if (!preserve) chars = chars.replace(/ +$/, '');
      if (!chars) return;
      refs.forEach(function (ref) {
        ref.range[1] = Math.min(ref.range[1], chars.length);
      });
      var c = style.css,
        f = font(style, snap.fonts, limit),
        lh = +f.lineHeight || f.size * 1.2;
      // The glyphs of one line are shorter than the line. A wrapped run spans several.
      var glyphs = first ? first.box.h - ((first.lines || 1) - 1) * lh : 0;
      var min = function (k) {
          return Math.min.apply(
            null,
            boxes.map(function (b) {
              return b[k];
            })
          );
        },
        max = function (k, d) {
          return Math.max.apply(
            null,
            boxes.map(function (b) {
              return b[k] + b[d];
            })
          );
        };
      var pad = edge(n, 'padding').map(function (v, i) {
        return v + border(n)[i];
      });
      var width = Math.max(0, n.box.w - pad[1] - pad[3]);
      lines = Math.max(
        lines,
        chars.split('\n').length,
        boxes.length ? 1 + Math.round((max('y', 'h') - min('y') - glyphs) / lh) : 1
      );
      var clamp = px(c['-webkit-line-clamp']) || (c['text-overflow'] === 'ellipsis' ? 1 : 0);
      var wrap = lines > 1 || !!clamp;
      var anonymousRow = /flex/.test(c.display) && !(c['flex-direction'] || '').startsWith('column');
      var box = {
        x: boxes.length ? min('x') : n.box.x + pad[3],
        y: boxes.length ? min('y') - (lh - glyphs) / 2 : n.box.y + pad[0],
        w: (!wrap || anonymousRow) && boxes.length ? max('x', 'w') - min('x') : width,
        h: lh * (clamp ? Math.min(lines, clamp) : lines)
      };
      var p = node(n, 'TEXT', 'merged-text', chars.slice(0, 48).trim() || 'Text', box);
      if (style !== n) {
        owners.set(style, p);
        inlineOwners.add(style);
      }
      stats.text++;
      merged.forEach(function (item) {
        var child = item.child,
          start = item.start,
          end = item.end;
        owners.set(child, p);
        inlineOwners.add(child);
        var spans = runs.slice(start, end).filter(function (r) {
          return r.range;
        });
        if (child.generated && spans.some(function (r) { return r.range[1] > r.range[0]; }))
          limit(
            child,
            child.generated,
            'Generated content became part of the text',
            'Inline text shares one layer',
            child.content
          );
        if (
          spans.length &&
          !spans.some(function (r) {
            return r.owner === child;
          })
        )
          refs.push({ id: child.id, range: [spans[0].range[0], spans.at(-1).range[1]] });
      });
      p.snapshotNodes = refs.filter(function (r) {
        return r.range[1] > r.range[0];
      });
      p.text = Object.assign(
        {
          chars: chars,
          ranges: ranges.filter(function (r) {
            return r.range[1] > r.range[0];
          }),
          align:
            { center: 'CENTER', right: 'RIGHT', end: 'RIGHT', justify: 'JUSTIFIED' }[c['text-align']] || 'LEFT',
          textAutoResize: wrap ? 'HEIGHT' : 'WIDTH_AND_HEIGHT'
        },
        f
      );
      if (clamp) Object.assign(p.text, { truncation: 'ENDING', maxLines: clamp });
      p.sizingH = wrap ? (anonymousRow ? 'FIXED' : 'FILL') : 'HUG';
      p.sizingV = 'HUG';
      p.fills = [solid(style, 'color')];
      p.inv.fills = inverse(style, 'color');
      p.inv.chars = inverse(n, n.generated ? 'content' : 'text', refs.length > 1);
      Object.entries({
        fontName: 'font-family',
        fontSize: 'font-size',
        lineHeight: 'line-height',
        letterSpacing: 'letter-spacing',
        textCase: 'text-transform',
        textDecoration: 'text-decoration-line',
        textAlignHorizontal: 'text-align'
      }).forEach(function (pair) {
        var field = pair[0],
          key = pair[1];
        if (authored(style, key))
          p.inv[field] = inverse(
            style,
            key,
            field === 'fontName' || (field === 'lineHeight' && !/px$/.test(authored(style, key)))
          );
      });
      if (c['text-shadow'] && c['text-shadow'] !== 'none') p.effects = shadows(style, 'text-shadow');
      if (f.lineHeight === 'AUTO' || /^[\d.]+$/.test(authored(style, 'line-height'))) {
        limit(
          style,
          'line-height',
          f.lineHeight === 'AUTO' ? 'Used automatic line height' : 'Kept the current line height in pixels',
          'Line spacing may change with the font'
        );
        limits.at(-1).target = p;
      }
      return { p: p, n: { id: n.id, box: box, css: {}, paint: 0 }, margin: [0, 0, 0, 0] };
    }

    function tracks(n, key) {
      var k = 'grid-template-' + key;
      var clean = function (s) {
        return split((s || '').replace(/\[[^\]]+\]/g, ''), ' ').filter(function (t) {
          return t !== 'none';
        });
      };
      var used = clean(n.css[k]).map(px),
        specs = [];
      var raw = authored(n, k) || '';
      if (snap.unreadable && !raw && used.length)
        return used.map(function (size) {
          return { type: 'FIXED', value: size };
        });
      var parts = clean(raw);
      for (var index = 0; index < parts.length; index++) {
        var s = parts[index];
        if (!s.startsWith('repeat(')) {
          specs.push(s);
          continue;
        }
        var repeat = split(s.slice(7, -1)),
          count = repeat[0],
          pattern = repeat[1];
        if (count.startsWith('auto-')) {
          // auto-fit reports the empty tracks it collapsed as trailing 0px tracks
          if (count === 'auto-fit') while (used.length > 1 && !used.at(-1)) used.pop();
          limit(
            n,
            k,
            'Kept the current track count of ' + used.length,
            'The page changes the count at other widths'
          );
          return used.map(function () {
            return { type: 'FLEX', value: 1 };
          });
        }
        var cycle = clean(pattern);
        if (+count * cycle.length > 10000) throw Error('Select a smaller component');
        for (var i = 0; i < +count; i++) specs.push.apply(specs, cycle);
      }
      var intrinsic = false,
        fixed = false;
      var result = Array.from({ length: Math.max(1, used.length, specs.length) }, function (_, i) {
        var t = specs[i] || 'auto';
        if (t.endsWith('fr')) return { type: 'FLEX', value: px(t) };
        if (/^(auto|min-content|max-content)$/.test(t)) {
          intrinsic = intrinsic || t !== 'auto';
          return { type: 'HUG', value: used[i] || 0, stretch: t === 'auto' };
        }
        if (!t.endsWith('px')) fixed = true;
        return { type: 'FIXED', value: t.endsWith('px') ? px(t) : used[i] };
      });
      // Auto tracks share the space that is left over, unless an fr track takes it.
      var cols = key === 'columns';
      var size = authored(n, cols ? 'width' : 'height') || 'auto';
      var alignment = cols ? 'justify-content' : 'align-content';
      var grows =
        /^(?:normal|stretch)?$/.test(edgeName(n.css[alignment] || (n.extra || {})[alignment])) &&
        (cols ? n.css.display !== 'inline-grid' || size !== 'auto' : size !== 'auto') &&
        !result.some(function (t) {
          return t.type === 'FLEX';
        });
      var autos = result.filter(function (t) {
        return t.stretch;
      });
      autos.forEach(function (t) {
        delete t.stretch;
        if (!grows) return;
        t.type = 'FLEX';
        t.value = autos.length > 1 ? t.value || 1 : 1;
      });
      if (grows && autos.length > 1)
        limit(
          n,
          k,
          'Kept the current proportions',
          'The browser sizes these tracks from their contents before it shares the space',
          raw || 'auto'
        );
      if (intrinsic) limit(n, k, 'HUG', 'Figma measures the contents differently', raw || 'auto');
      if (fixed) limit(n, k, 'FIXED', 'Figma cannot calculate this track size');
      return result;
    }

    function grid(n, l, flow) {
      l.cols = tracks(n, 'columns');
      l.rows = tracks(n, 'rows');
      if (/column|dense/.test(n.css['grid-auto-flow']))
        limit(
          n,
          'grid-auto-flow',
          'Placed each item in its current cell',
          'Figma fills the grid in a different order'
        );
      var areas = Array.from(
        (authored(n, 'grid-template-areas') || n.css['grid-template-areas'] || '').matchAll(/["']([^"']+)["']/g)
      ).map(function (m) {
        return m[1].trim().split(/\s+/);
      });
      function starts(key, side, axis, gap) {
        var padding = edge(n, 'padding'), widths = border(n);
        var at = n.box[axis] + padding[side] + widths[side];
        var list = split((n.css['grid-template-' + key] || '').replace(/\[[^\]]+\]/g, ''), ' ').map(function (v) {
          var start = at;
          at += px(v) + gap;
          return start;
        });
        var prop = axis === 'x' ? 'justify-content' : 'align-content';
        var value = n.css[prop] || (n.extra || {})[prop];
        var opposite = axis === 'x' ? 1 : 2;
        var end = n.box[axis] + n.box[axis === 'x' ? 'w' : 'h'] - padding[opposite] - widths[opposite];
        if (value && !/^(normal|stretch|start|flex-start|left)$/.test(value) && at - gap < end - 0.01)
          limit(n, prop, 'Kept the tracks at the start', 'Figma cannot align grid tracks in the frame', value, 'does not map');
        return list;
      }
      var xs = starts('columns', 3, 'x', l.gridColumnGap),
        ys = starts('rows', 0, 'y', l.gridRowGap);
      var occupied = new Set(),
        count = l.cols.length;
      var cursor = 0;
      flow.forEach(function (item) {
        var child = item.n,
          p = item.p;
        function axis(key, list, coord, length) {
          var get = function (end) {
            return authored(child, 'grid-' + key + '-' + end) || child.css['grid-' + key + '-' + end] || 'auto';
          };
          var a = get('start'),
            b = get('end'),
            hits = [];
          areas.forEach(function (row, y) {
            return row.forEach(function (name, x) {
              if (name === a) hits.push(key === 'row' ? y : x);
            });
          });
          if (hits.length)
            return [Math.min.apply(null, hits), Math.max.apply(null, hits) - Math.min.apply(null, hits) + 1, true];
          var line = function (v) {
            return Number(v) < 0 ? length + 1 + Number(v) : Number(v) - 1;
          };
          var span = px(((a + ' ' + b).match(/span\s+(\d+)/) || [])[1]) || 1;
          if (+a && +b) {
            var start = line(a), end = line(b);
            return [Math.min(start, end), Math.abs(end - start) || 1, true];
          }
          if (+a) return [line(a), span, true];
          if (+b) return [line(b) - span, span, true];
          if (
            [a, b].some(function (s) {
              return s !== 'auto' && !s.startsWith('span ');
            })
          )
            limit(
              child,
              'grid-' + key,
              'Kept the current grid position',
              'Figma cannot refer to grid lines by name',
              a + ' / ' + b
            );
          var pos = child.box[coord] - item.margin[coord === 'x' ? 3 : 0];
          return [
            Math.max(
              0,
              list.findLastIndex(function (v) {
                return v <= pos + 0.5;
              })
            ),
            span,
            false
          ];
        }
        var horizontal = axis('column', xs, 'x', count),
          col = horizontal[0],
          cs = horizontal[1],
          explicitX = horizontal[2],
          vertical = axis('row', ys, 'y', l.rows.length),
          row = vertical[0],
          rs = vertical[1],
          explicitY = vertical[2];
        while (occupied.has(cursor)) cursor++;
        if (!explicitX && !explicitY && row * count + col !== cursor)
          limit(
            child,
            'grid-auto-flow',
            'Kept the current grid position',
            'The page fills cells in a different order',
            n.css['grid-auto-flow'] || 'row'
          );
        if (rs * cs > 10000) throw Error('Select a smaller component');
        for (var i = 0; i < rs; i++) for (var j = 0; j < cs; j++) occupied.add((row + i) * count + col + j);
        var alignment = function (key) {
          var self = child.css[key + '-self'];
          var value = self && self !== 'auto' ? self : n.css[key + '-items'];
          return { center: 'CENTER', start: 'MIN', end: 'MAX' }[edgeName(value)];
        };
        p.grid = { row: row, col: col, cs: cs, rs: rs, h: alignment('justify'), v: alignment('align') };
        if (cs > 1) p.sizingH = 'FILL';
        if (rs > 1) p.sizingV = 'FILL';
      });
    }

    function spacing(n, p, base, values) {
      base = base || 'padding';
      values = values || edge(n, base);
      sides.forEach(function (s, i) {
        var field = 'padding' + cap(s);
        p.layout[field] = values[i];
        if (values[i] || authored(n, base + '-' + s))
          p.inv[field] = inverse(n, base + '-' + s, values[i] !== edge(n, base)[i]);
      });
    }

    function wrap(item, kind) {
      var p = item.p,
        n = item.n,
        margin = item.margin,
        m = kind === 'margin' ? margin : [0, 0, 0, 0];
      var q = node(n, 'FRAME', 'wrapper', kind);
      stats.wrappers++;
      if (kind === 'outline') wrapped.add(n);
      wrappers.set(n, (wrappers.get(n) || []).concat(q));
      q.w += m[1] + m[3];
      q.h += m[0] + m[2];
      q.box = { x: n.box.x - m[3], y: n.box.y - m[0], w: q.w, h: q.h };
      q.layout = { mode: 'VERTICAL' };
      q.children = [p];
      ['sizingH', 'sizingV', 'grid', 'layoutPositioning'].forEach(function (key) {
        q[key] = p[key];
        delete p[key];
      });
      [
        ['width', m[1] + m[3]],
        ['height', m[0] + m[2]]
      ].forEach(function (pair) {
        var key = pair[0],
          delta = pair[1];
        q.inv[key] = inverse(n, key, !!delta || !(p.inv[key] && p.inv[key].exact));
      });
      // A frame that hugs a layer needs a layer that does not fill it.
      p.sizingH = q.sizingH === 'HUG' ? 'HUG' : 'FILL';
      p.sizingV = q.sizingV === 'HUG' ? 'HUG' : 'FILL';
      q.x = p.x - m[3];
      q.y = p.y - m[0];
      p.x = m[3];
      p.y = m[0];
      if (kind === 'margin') spacing(n, q, 'margin', m);
      else {
        Object.assign(q, {
          strokes: [solid(n, 'outline-color')],
          strokeAlign: 'OUTSIDE',
          strokeWeight: px(n.css['outline-width']),
          radii: p.radii
        });
        pattern(n, q, 'outline-style', q.strokeWeight);
      }
      limit(
        n,
        kind,
        kind === 'margin' ? 'Added a frame that holds ' + spaceAround(m) : 'Added a frame around the layer',
        kind === 'margin' ? 'Figma has no separate margin setting' : 'The outline sits directly against the layer',
        kind === 'margin' ? m.map(String).join('px ') + 'px' : n.css['outline-style']
      );
      item.p = q;
    }

    function childSize(item, l, parent, grow) {
      var n = item.n,
        p = item.p,
        c = n.css;
      if (p.type === 'TEXT' || p.layoutPositioning) return;
      var flex = /flex/.test(parent.css.display),
        grid = l.mode === 'GRID',
        row = l.mode === 'HORIZONTAL';
      [
        ['width', 'sizingH', true],
        ['height', 'sizingV', false]
      ].forEach(function (pair) {
        var key = pair[0],
          field = pair[1],
          h = pair[2];
        var v = authored(n, key) || 'auto',
          main = row === h;
        var self = grid && h ? 'justify' : 'align';
        var alignment =
          c[self + '-self'] && c[self + '-self'] !== 'auto'
            ? c[self + '-self']
            : parent.css[self + '-items'] || 'normal';
        var stretch = (grid || (flex && !main)) && /normal|stretch/.test(alignment);
        if (main && flex && +c['flex-grow'] > 0) {
          var size = h ? p.w : p.h;
          var clamp = ['min-', 'max-'].some(function (prefix) {
            return /px$/.test(c[prefix + key]) && Math.abs(px(c[prefix + key]) - size) < 0.01;
          });
          if (grow && !clamp && /^0(?:px|%)?$/.test(c['flex-basis'])) p[field] = 'FILL';
          else
            limit(
              n,
              'flex-grow',
              'FIXED',
              'Figma shares remaining space equally and the page uses other sizing rules'
            );
        } else if (main && flex && c['flex-basis'] && c['flex-basis'] !== 'auto') {
          limit(n, 'flex-basis', 'FIXED', 'The starting size cannot vary with available space');
        } else if (
          (v === '100%' && (!main || !flex)) ||
          (v === 'auto' &&
            (stretch ||
              (!grid &&
                !flex &&
                h &&
                !/^inline/.test(c.display) &&
                !['button', 'img', 'input', 'svg'].includes(n.tag))))
        ) {
          p[field] = 'FILL';
        } else if (
          p.layout &&
          /^(auto|fit-content|max-content)$/.test(v) &&
          p.children.some(function (x) {
            return !x.layoutPositioning;
          })
        ) {
          p[field] = 'HUG';
        }
        if (main && flex && /px$/.test(v) && Math.abs(px(v) - px(c[key])) > 0.5)
          limit(n, key, 'Kept the current size', 'The page makes it smaller when space is short', v);
        if (/%|vw|vh|content/.test(v) && !(v === '100%' && p[field] === 'FILL'))
          limit(n, key, p[field], 'The size depends on the page width or content');
      });
      if (
        flex &&
        c['align-self'] &&
        !['auto', 'stretch'].includes(c['align-self']) &&
        edgeName(c['align-self']) !== edgeName(parent.css['align-items'])
      )
        limit(n, 'align-self', 'Used the parent alignment', 'The layer cannot align independently');
    }

    function pseudo(n, key) {
      var a = n[key];
      if (!a) return;
      var text = a.content;
      if (!a.box && a.css.display !== 'inline')
        limit(
          n,
          'content',
          'Added a layer in the text flow',
          'The browser cannot measure generated content directly',
          a.content
        );
      var box = a.box || { x: n.box.x, y: n.box.y, w: n.box.w, h: px(a.css['line-height']) };
      return Object.assign({}, a, {
        box: box,
        id: n.id,
        tag: '::' + key,
        generated: '::' + key,
        children: [{ text: text, lines: 1 }]
      });
    }

    function content(n) {
      return [pseudo(n, 'before')].concat(n.children || [], pseudo(n, 'after')).filter(Boolean);
    }

    function inline(n) {
      return (
        n.text != null ||
        (n.css.display === 'inline' &&
          !n.svg &&
          !n.placeholder &&
          !n.hidden &&
          (!n.generated || n.content !== '') &&
          !['img', 'input', 'textarea'].includes(n.tag) &&
          !transformed(n) &&
          !positioned(n) &&
          (n.tag === 'br' || (content(n).length > 0 && content(n).every(inline))))
      );
    }

    function items(n, block) {
      var out = [];
      var group = [];
      function flush() {
        if (group.length) {
          var item = textItem(n, group);
          if (item) out.push(item);
          group = [];
        }
      }
      content(n).forEach(function (child) {
        if (!child) return;
        if (child.text != null || (block && inline(child))) {
          group.push(child);
          return;
        }
        flush();
        var p = build(child);
        if (/^(absolute|fixed|sticky)$/.test(child.css.position)) {
          p.layoutPositioning = 'ABSOLUTE';
          limit(
            child,
            'position',
            'Kept the current position',
            'The layer will stay at this offset when the frame changes size'
          );
        }
        out.push({ n: child, p: p, margin: edge(child, 'margin') });
      });
      flush();
      out.forEach(function (item) {
        var p = item.p,
          child = item.n;
        p.x = child.box.x - n.box.x;
        p.y = child.box.y - n.box.y;
        transform(child, p);
      });
      return out;
    }

    function blockMargins(n, p, flow) {
      if (!flow.length) return;
      var m = flow.map(function (x) {
          return x.margin;
        }),
        last = flow.at(-1);
      var gaps = flow.slice(1).map(function (item, i) {
        var p = item.p;
        return p.y - flow[i].p.y - flow[i].p.h;
      });
      var fold =
        m.some(function (v) {
          return v[0] || v[2];
        }) &&
        gaps[0] > 0 &&
        gaps.every(function (g) {
          return Math.abs(g - gaps[0]) < 0.1;
        });
      if (fold) {
        p.layout.itemSpacing = gaps[0];
        var ids = flow.flatMap(function (item, i) {
          var n = item.n;
          return ['margin-top', 'margin-bottom'].flatMap(function (k, j) {
            return (j ? i < flow.length - 1 : i > 0) && px(n.css[k])
              ? [((n.declared && n.declared[k]) || {}).declId].filter(Boolean)
              : [];
          });
        });
        p.inv.itemSpacing = { css: 'margin', declId: Array.from(new Set(ids)), ambiguous: true };
        limit(n, 'margin', 'itemSpacing', 'The browser combines neighboring margins', gaps[0]);
      }
      // Assign each collapsed gap once, to the side that supplied it.
      var first = m[0][0],
        end = m.at(-1)[2];
      m[0][0] = Math.min(first, Math.max(0, flow[0].p.y - p.layout.paddingTop - border(n)[0]));
      m.at(-1)[2] = Math.min(end, Math.max(0, p.h - last.p.y - last.p.h - p.layout.paddingBottom - border(n)[2]));
      gaps.forEach(function (g, i) {
        var above = m[i][2] > m[i + 1][0];
        m[i][2] = !fold && above ? Math.max(0, g) : 0;
        m[i + 1][0] = !fold && !above ? Math.max(0, g) : 0;
      });
    }
    function build(n) {
      var c = n.css;
      var p = node(
        n,
        n.svg ? 'SVG' : n.tag === 'img' ? 'RECTANGLE' : 'FRAME',
        n.placeholder ? 'placeholder' : n.svg ? 'vector' : n.generated ? 'generated' : 'direct',
        n.placeholder && !n.field ? n.tag : label(n)
      );
      ['width', 'height'].forEach(function (k) {
        p.inv[k] = inverse(
          n,
          k,
          c['box-sizing'] === 'content-box' && (edge(n, 'padding').some(Boolean) || border(n).some(Boolean))
        );
        ['min', 'max'].forEach(function (s) {
          if (/px$/.test(c[s + '-' + k])) p[s + cap(k)] = px(c[s + '-' + k]);
        });
      });
      if (n.hidden) {
        p.fills = [];
        if (n.children && n.children.length) {
          // Keep the coordinate system for descendants that restore visibility.
          p.layout = null;
          p.children = items(n, false).map(function (item) { return item.p; });
        } else p.visible = false;
        return p;
      }
      if (c.visibility === 'hidden' || c.display === 'none') p.visible = false;
      if (n.placeholder) {
        p.fills = [{ type: 'SOLID', color: { r: 229 / 255, g: 231 / 255, b: 235 / 255 }, opacity: 1 }];
        return p;
      }
      if (n.svg) {
        p.svg = n.svg;
        return p;
      }
      paint(n, p);
      if (p.type === 'RECTANGLE') return p;
      var flex = /flex/.test(c.display),
        isGrid = /grid/.test(c.display),
        block = !flex && !isGrid;
      var row = flex && !(c['flex-direction'] || '').startsWith('column'),
        reverse = flex && (c['flex-direction'] || '').endsWith('reverse');
      var all = items(n, block);
      var flow = all.filter(function (x) {
        return !x.p.layoutPositioning && x.p.visible !== false;
      });
      var z = function (x) {
        return x.n.paint == null ? px(x.n.css['z-index']) : x.n.paint;
      };
      var frozen = false;
      function freeze(child, k) {
        frozen = true;
        limit(
          n,
          k,
          'Kept children at the measured positions',
          'Auto layout would move or reorder the layers',
          authored(child, k) || child.css[k] || (child.extra || {})[k]
        );
      }
      if (/table/.test(c.display)) freeze(n, 'display');
      ['column-count', 'column-width'].forEach(function (k) {
        var value = (n.extra || {})[k] || c[k];
        if (value && value !== 'auto') freeze(n, k);
      });
      if (
        all.some(function (item) {
          return item.n.hidden;
        })
      )
        freeze(n, 'visibility');
      var order = function (x) {
        return flex || isGrid ? px(x.n.css.order) : 0;
      };
      // Auto layout paints in the order it shows, so that is the order z-index has to follow.
      var shown = flow.slice().sort(function (a, b) {
        return order(a) - order(b);
      });
      if (reverse) shown.reverse();
      shown.forEach(function (item, i) {
        var before = shown[i - 1];
        if (i && z(before) > z(item)) freeze(z(item) < 0 ? item.n : before.n, 'z-index');
      });
      flow.forEach(function (item, i) {
        var child = item.n,
          margin = item.margin;
        var transformKey = transformed(child);
        if (transformKey) freeze(child, transformKey);
        if (order(item))
          limit(child, 'order', 'Kept the visual order', 'Figma uses layer order instead of CSS order');
        var neg = margin.findIndex(function (v) {
          return v < 0;
        });
        if (neg >= 0) freeze(child, 'margin-' + sides[neg]);
        if (block && child.css.float && child.css.float !== 'none') freeze(child, 'float');
        if (block && flow.length > 1 && /^inline/.test(child.css.display) && !child.generated)
          freeze(child, 'display');
        if (block && i && item.p.y < flow[i - 1].p.y + flow[i - 1].p.h - 0.5 && neg < 0) freeze(child, 'display');
        if (
          child.css.position === 'relative' &&
          sides.some(function (s) {
            return px(child.css[s]);
          })
        )
          freeze(child, 'position');
      });
      p.children = [];
      if (frozen) {
        stats.frozenParents++;
        p.layout = null;
        all.sort(function (a, b) {
          return z(a) - z(b) || order(a) - order(b);
        });
        all.forEach(function (item) {
          var q = item.p;
          q.sizingH = q.sizingV = 'FIXED';
          q.layoutPositioning = 'ABSOLUTE';
        });
      } else if (!all.length && !flex && !isGrid) p.layout = null;
      else {
        var layout = (p.layout = { mode: isGrid ? 'GRID' : row ? 'HORIZONTAL' : 'VERTICAL' });
        spacing(n, p);
        function gap(field, k) {
          layout[field] = px(c[k]);
          if (authored(n, k) || layout[field]) p.inv[field] = inverse(n, k);
        }
        if (flex || isGrid) {
          if (reverse || flow.some(order)) {
            all.sort(function (a, b) {
              return order(a) - order(b);
            });
            if (reverse) all.reverse();
            flow = all.filter(function (x) {
              return flow.includes(x);
            });
            if (reverse)
              limit(n, 'flex-direction', 'Reordered the layers', 'The page displays these elements in a different order');
          }
        }
        if (flex) {
          if (c['flex-wrap'] === 'wrap-reverse')
            limit(
              n,
              'flex-wrap',
              'Wrapped in normal order',
              'Figma cannot reverse rows of wrapped items',
              c['flex-wrap'],
              'does not map'
            );
          gap('itemSpacing', row ? 'column-gap' : 'row-gap');
          layout.primaryAxisAlignItems = align(c['justify-content'], reverse);
          layout.counterAxisAlignItems = align(c['align-items']);
          if ((c['flex-wrap'] || '').startsWith('wrap')) {
            layout.layoutWrap = 'WRAP';
            gap('counterAxisSpacing', row ? 'row-gap' : 'column-gap');
          }
          if (/around|evenly/.test(c['justify-content']) && flow.length === 1) {
            layout.primaryAxisAlignItems = 'CENTER';
            limit(n, 'justify-content', 'Centered the item', 'The spacing changes when more items are added');
          }
          if (/around|evenly/.test(c['justify-content']) && flow.length > 1) {
            var a = flow[0].p,
              b = flow[1].p,
              // The frames around the layers hold their margins.
              start = row ? 3 : 0,
              end = row ? 1 : 2;
            layout.itemSpacing =
              (row ? b.x - a.x - a.w : b.y - a.y - a.h) - flow[0].margin[end] - flow[1].margin[start];
            layout[row ? 'paddingLeft' : 'paddingTop'] =
              (row ? a.x : a.y) - border(n)[start] - flow[0].margin[start];
            p.inv.itemSpacing = inverse(n, 'justify-content', true);
            p.inv[row ? 'paddingLeft' : 'paddingTop'] = inverse(n, 'justify-content', true);
            limit(
              n,
              'justify-content',
              'Kept the current inset and spacing',
              'The page distributes the available space as its width changes'
            );
          }
        } else if (isGrid) {
          gap('gridColumnGap', 'column-gap');
          gap('gridRowGap', 'row-gap');
        } else {
          blockMargins(n, p, flow);
          if (flow.length === 1 && flow[0].p.type === 'TEXT') layout.counterAxisAlignItems = align(c['text-align']);
          // A button centres its contents vertically whatever its height.
          if (n.tag === 'button') layout.primaryAxisAlignItems = 'CENTER';
          // Beside other layers the parent cannot align one line of text, so the text fills the row.
          if (flow.length > 1)
            flow.forEach(function (item) {
              var q = item.p;
              if (q.type !== 'TEXT' || q.sizingH !== 'HUG' || q.text.align === 'LEFT') return;
              var left = layout.paddingLeft + border(n)[3];
              q.sizingH = 'FILL';
              q.text.textAutoResize = 'HEIGHT';
              q.x = left;
              q.w = n.box.w - left - layout.paddingRight - border(n)[1];
              q.box = { x: n.box.x + left, y: q.box.y, w: q.w, h: q.box.h };
            });
        }
        // Positioned children paint above in-flow siblings (below them for a negative z-index).
        var stack = function (x) {
          return x.p.layoutPositioning ? (z(x) < 0 ? -1 : 1) : 0;
        };
        all.forEach(function (item) {
          if (item.p.layoutPositioning && z(item))
            limit(item.n, 'z-index', 'Kept the stacking order', 'Figma uses layer order to place this layer');
        });
        all.sort(function (a, b) {
          return stack(a) - stack(b) || (stack(a) ? z(a) - z(b) : 0);
        });
        var grow =
          new Set(
            flow
              .map(function (x) {
                return px(x.n.css['flex-grow']);
              })
              .filter(Boolean)
          ).size === 1;
        flow.forEach(function (item) {
          childSize(item, layout, n, grow);
        });
        if (isGrid) grid(n, layout, flow);
        flow.forEach(function (item) {
          if (outline(item.n.css)) wrap(item, 'outline');
          if (item.margin.some(Boolean)) wrap(item, 'margin');
        });
        if (
          all.some(function (x) {
            return x.p.layoutPositioning;
          })
        )
          all.sort(function (a, b) {
            return z(a) - z(b);
          });
      }
      p.children = all.map(function (x) {
        return x.p;
      });
      return p;
    }
    var root = build(snap.root);
    root.x = root.y = 0;
    transform(snap.root, root);
    root.x = root.y = 0;
    if (root.layout && (!authored(snap.root, 'height') || authored(snap.root, 'height') === 'auto'))
      root.sizingV = 'HUG';
    var serial = 0;

    function finalize(p) {
      p.id = 's' + ++serial;
      if (p.layout) {
        stats.autoLayout++;
        if (p.layout.mode === 'GRID') stats.grid++;
        var flow = p.children.filter(function (q) {
          return !q.layoutPositioning;
        });
        ['sizingH', 'sizingV'].forEach(function (field) {
          if (
            p[field] === 'HUG' &&
            flow.length &&
            flow.every(function (q) {
              return q[field] === 'FILL';
            })
          ) {
            p[field] = 'FIXED';
            limits.push({
              target: p,
              node: p.snapshotNodes[0],
              property: field === 'sizingH' ? 'width' : 'height',
              css: 'auto',
              tier: 'approximates',
              did: 'FIXED',
              why: 'Its contents stretch to fill it, so Figma needs one size to start from'
            });
          }
        });
      }
      if (p.children) p.children.forEach(finalize);
    }
    finalize(root);
    // Only bindings on emitted paints and writable layout fields reach Figma.
    var used = new Set(),
      writes = new Map();

    function bindings(p) {
      var add = function (id, key) {
        if (!id) return;
        used.add(id);
        if (!writes.has(p)) writes.set(p, new Set());
        writes.get(p).add(key + ':' + id);
      };
      (p.fills || []).forEach(function (fill) {
        add(fill.var, p.text ? 'color' : 'background-color');
      });
      ((p.text && p.text.ranges) || []).forEach(function (r) {
        r.fills.forEach(function (fill) {
          add(fill.var, 'color');
        });
      });
      (p.strokes || []).forEach(function (stroke) {
        add(stroke.var, p.role === 'wrapper' ? 'outline-color' : 'border-color');
      });
      Object.keys(p.layout || {}).forEach(function (k) {
        var d = p.inv[k];
        if (d && d.exact) add(d.var, d.css);
      });
      (p.children || []).forEach(function (child) {
        bindings(child);
      });
    }
    bindings(root);
    used.forEach(function (id) {
      var token = tokens.get(id);
      if (token.aliasOf) used.add(token.aliasOf);
    });
    var names = new Set(),
      counts = new Map(),
      vars = [];
    used.forEach(function (id) {
      var t = tokens.get(id),
        type = t.kind === 'color' ? 'COLOR' : 'FLOAT';
      var path = t.name.slice(2).replaceAll('-', '/').replace(/[.{}]/g, '_');
      var base = path.includes('/') ? path : (type === 'COLOR' ? 'color/' : 'space/') + path;
      counts.set(base, (counts.get(base) || 0) + 1);
      vars.push({
        declId: id,
        name: base,
        type: type,
        value: type === 'COLOR' ? rgba(t.resolved) : px(t.resolved),
        aliasOf: t.aliasOf
      });
    });

    vars.forEach(function (v) {
      var t = tokens.get(v.declId);
      // A quoted attribute value can itself contain a closing bracket.
      var selector = String(t.selector).replace(
        /\[\s*((?:\\.|[^\s\\\]=])+?)\s*[~|^$*]?=(?:\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'\\])*\]/g,
        '[$1]'
      );
      v.description = t.name + ' in ' + selector;
      if (counts.get(v.name) > 1) v.name += ' · ' + selector.replace(/[.{}]/g, '_');
      var scoped = v.name;
      for (var i = 2; names.has(v.name); i++) v.name = scoped + ' ' + i;
      names.add(v.name);
    });

    function sweep(n, p) {
      var c = n.css,
        inline = inlineOwners.has(n);
      if (!n.generated && !byId.has(n.id)) byId.set(n.id, p);
      var kind = inline
        ? 'inline'
        : n.svg
          ? 'vector'
          : n.placeholder
            ? 'placeholder'
            : n.tag === 'img'
              ? 'image'
              : 'frame';
      var values = Object.assign({}, c, n.extra);
      if (n.turn) delete values.rotate;
      if (p.layout && p.layout.mode === 'GRID') delete values['align-content'];
      if (outline(c) && !wrapped.has(n))
        limit(
          n,
          'outline-width',
          'Left out the outline',
          'This layer has no outline wrapper',
          c['outline-width'],
          'does not map'
        );
      if (n === snap.root && /%|vw|vh/.test(authored(n, 'width')))
        limit(n, 'width', 'Kept the current width', 'The page measures it against its surroundings');
      ['min-width', 'max-width', 'min-height', 'max-height'].forEach(function (k) {
        if (c[k] && !/^(?:auto|none|0|[-.\d]+px)$/.test(c[k]))
          limit(n, k, 'Kept the current size', 'Figma needs a fixed size limit');
      });
      if (c['text-transform'] && !/^(none|uppercase|lowercase|capitalize)$/.test(c['text-transform']))
        limit(
          n,
          'text-transform',
          'Kept the original text',
          'This case change is unavailable',
          c['text-transform'],
          'does not map'
        );
      if (/overline|blink|underline line-through/.test(c['text-decoration-line']))
        limit(
          n,
          'text-decoration-line',
          'Kept at most one text decoration',
          'Figma only offers underline or strikethrough'
        );
      if (n.tag === 'img' && c['object-fit'] && !['contain', 'cover'].includes(c['object-fit']) && !n.img) {
        limit(
          n,
          'object-fit',
          'Left out image sizing',
          'The image could not be read',
          c['object-fit'],
          'does not map'
        );
      }
      var visibleX = (c['overflow-x'] || 'visible') === 'visible',
        visibleY = (c['overflow-y'] || 'visible') === 'visible';
      if (p.clipsContent && visibleX !== visibleY)
        limit(n, visibleX ? 'overflow-y' : 'overflow-x', 'Clipped both axes', 'Figma cannot clip just one axis');
      if (
        kind === 'frame' &&
        c['white-space'] &&
        c['white-space'] !== 'normal' &&
        // One line that sizes itself cannot wrap in Figma either.
        (p.children || []).some(function (q) {
          return q.text && !(c['white-space'] === 'nowrap' && q.text.textAutoResize === 'WIDTH_AND_HEIGHT');
        })
      )
        limit(n, 'white-space', 'Kept the captured text', 'Figma wraps and spaces text differently');
      if (
        c['text-align'] &&
        /^(?:-webkit-)?(left|right|center)$/.test(c['text-align']) &&
        inline &&
        authored(n, 'text-align')
      ) {
        limit(
          n,
          'text-align',
          'Kept the paragraph alignment',
          'A range cannot align independently',
          c['text-align'],
          'does not map'
        );
      }
      if (c.display === '-webkit-box')
        limit(n, 'display', 'Stacked the contents', 'The browser uses a legacy layout');
      Object.entries(values).forEach(function (pair) {
        var k = pair[0],
          v = pair[1];
        if (!v || IGNORED[k] || k.startsWith('--') || (n === snap.root && outer(k))) return;
        if (MAPPED[kind].has(k) || (n.generated && k === 'content')) return;
        if (noEffect(n, k, v, kind)) return;
        if (!Object.hasOwn(n.extra || {}, k) && initial(k, v, c)) return;
        limit(
          n,
          k,
          inline ? 'Kept the text only.' : 'Left out this setting.',
          inline ? 'A text range cannot carry this effect.' : 'This layer has no matching Figma setting.',
          v,
          'does not map'
        );
      });
      Object.entries(n.declared || {}).forEach(function (pair) {
        var k = pair[0],
          d = pair[1];
        if (!/var\(/.test(d.value) || (n === snap.root && outer(k))) return;
        // An icon painted with currentColor loses the variable behind that color.
        var painted = kind === 'vector' && k === 'color' && n.svg.includes(c.color);
        if (!painted && noEffect(n, k, values[k], kind)) return;
        // The text that uses the color is on layers of its own, which report it themselves.
        if (
          !painted &&
          k === 'color' &&
          !inline &&
          !(p.children || []).some(function (q) {
            return q.text;
          })
        )
          return;
        var field = k.replace(/^border-\w+-color$/, 'border-color');
        if (field === 'border-color' && mixedBorders.has(n) && binding(n, k, 'COLOR')) return;
        var key = field + ':' + d.varDecl;
        var bound = function (q) {
          return writes.has(q) && writes.get(q).has(key);
        };
        if (
          (wrappers.get(n) || []).some(bound) ||
          bound(p) ||
          (p.children || []).some(function (q) {
            return q.text && bound(q);
          })
        )
          return;
        var why = /var\([^)]*,/.test(d.value)
          ? 'The variable has a fallback.'
          : /calc\(|clamp\(/.test(d.value)
            ? 'The page calculates this value.'
            : !d.varDecl
              ? 'The winning rule or resolved value could not be verified.'
              : painted
                ? 'The icon was imported as a drawing with the color filled in.'
                : 'Figma cannot bind that variable here.';
        limit(n, k, 'Kept the current value without a variable.', why, d.value, 'does not map');
      });
    }
    owners.forEach(function (p, n) {
      sweep(n, p);
    });
    var seen = new Set(),
      ledger = [],
      notes = new Map();

    (snap.limits || []).concat(limits).forEach(function (entry) {
      var p = entry.target || owners.get(entry.owner) || byId.get(entry.node) || root;
      var record = {
        node: entry.node,
        layer: p.name,
        planNode: p.id,
        property: entry.property,
        css: String(entry.css == null ? '' : entry.css)
          .replace(/url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[^)\\])*)\s*\)/gi, 'url(...)')
          .slice(0, 200),
        tier: entry.tier,
        did: sentence(entry.did),
        why: sentence(entry.why)
      };
      var key = JSON.stringify(record);
      if (seen.has(key)) return;
      seen.add(key);
      ledger.push(record);
      if (!notes.has(p)) notes.set(p, []);
      notes.get(p).push(record.property);
    });

    function annotate(p) {
      Object.values(p.inv).forEach(function (inv) {
        if (inv.var && (!used.has(inv.var) || !inv.exact)) delete inv.var;
      });
      var lines = [],
        props = notes.get(p);
      p.snapshotNodes.forEach(function (ref) {
        if (ref.pseudo) lines.push('Generated by CSS ' + ref.pseudo + ', not an element');
      });
      if (p.role === 'generated') lines.push('Generated by CSS ' + p.name + ', not an element');
      if (props)
        lines.push(
          props.length +
            (props.length === 1 ? ' value differs' : ' values differ') +
            ' from the page: ' +
            props.join(', ')
        );
      if (lines.length) p.note = lines.join('\n');
      (p.children || []).forEach(function (child) {
        annotate(child);
      });
    }
    annotate(root);
    return JSON.parse(
      JSON.stringify(
        {
          v: 'agnt.figma/1',
          name:
            root.name
              .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
              .trim()
              .slice(0, 60) || snap.name,
          vars: vars,
          images: images,
          root: root,
          limits: ledger,
          stats: stats
        },
        function (k, v) {
          return typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v;
        }
      )
    );
  }
  // Classification for agnt.figma/1. New computed properties default to a limit.
  var IGNORED = Object.create(null);
  function ignore(reason, keys) {
    keys.split(' ').forEach(function (k) {
      IGNORED[k] = reason;
    });
  }
  ignore(
    'Only affects interaction with the live page.',
    'cursor pointer-events touch-action user-select -webkit-user-select caret-color scroll-behavior -webkit-tap-highlight-color'
  );
  ignore('Only affects speech or print.', 'speak print-color-adjust -webkit-print-color-adjust');
  var physical = 'The browser also reports the corresponding physical property.';
  ignore(physical, 'inline-size block-size min-inline-size min-block-size max-inline-size max-block-size overflow-inline overflow-block');
  ['inline', 'block'].forEach(function (axis) {
    ['start', 'end'].forEach(function (side) {
      var key = axis + '-' + side;
      ['inset', 'padding', 'margin'].forEach(function (name) {
        ignore(physical, name + '-' + key);
      });
      ['color', 'width', 'style'].forEach(function (attr) {
        ignore(physical, 'border-' + key + '-' + attr);
      });
      ignore(physical, 'border-' + (axis === 'inline' ? 'start' : 'end') + '-' + side + '-radius');
    });
  });
  var textProps =
    'color font-family font-size font-style font-weight line-height letter-spacing text-decoration-line text-transform';
  var boxProps =
    'display position visibility float order z-index box-sizing width height min-width max-width min-height max-height flex-grow flex-basis align-self justify-self grid-row-start grid-row-end grid-column-start grid-column-end transform';
  var paintProps =
    'background-color background-image background-size background-repeat background-origin background-clip background-attachment background-blend-mode background-position-x background-position-y box-shadow outline-width outline-style outline-color filter backdrop-filter opacity mix-blend-mode overflow-x overflow-y';
  var layoutProps =
    'flex-direction flex-wrap align-items justify-items justify-content row-gap column-gap grid-template-rows grid-template-columns grid-template-areas grid-auto-flow text-align text-shadow text-overflow -webkit-line-clamp white-space';
  var MAPPED = {
    inline: new Set(textProps.split(' ')),
    vector: new Set(boxProps.split(' ')),
    placeholder: new Set(boxProps.split(' ')),
    image: new Set((boxProps + ' ' + paintProps + ' object-fit').split(' ')),
    frame: new Set([textProps, boxProps, paintProps, layoutProps].join(' ').split(' '))
  };
  ['top', 'right', 'bottom', 'left'].forEach(function (side) {
    Object.values(MAPPED).forEach(function (props) {
      if (props === MAPPED.inline) return;
      props.add(side);
      props.add('margin-' + side);
    });
    MAPPED.frame.add('padding-' + side);
    [MAPPED.frame, MAPPED.image].forEach(function (props) {
      ['width', 'color', 'style'].forEach(function (attr) {
        props.add('border-' + side + '-' + attr);
      });
      props.add(
        'border-' +
          { top: 'top-left', right: 'top-right', bottom: 'bottom-right', left: 'bottom-left' }[side] +
          '-radius'
      );
    });
  });
  // Settings that draw nothing until the feature they belong to is on.
  var DORMANT = [
    [/^text-decoration-/, 'text-decoration-line'],
    [/^text-emphasis-/, 'text-emphasis-style'],
    [/^column-rule-/, 'column-rule-style'],
    [/^row-rule-/, 'row-rule-style'],
    [/^outline-/, 'outline-style']
  ];
  var TEXT_ONLY = /^(?:color|font|line-height|letter-spacing|word-|text-|white-space|list-style|quotes|hyphens|tab-size)/;
  // True when the value changes nothing on this layer, so reporting it would only hide real losses.
  function noEffect(n, k, v, kind) {
    var c = n.css,
      x = n.extra || {};
    var owner = DORMANT.find(function (pair) {
      return pair[0].test(k);
    });
    if (owner && k !== owner[1] && (c[owner[1]] || x[owner[1]] || 'none') === 'none') return true;
    // An unset background is transparent, even when other colors follow the text.
    var own = ((n.declared && n.declared[k]) || {}).value;
    if (k !== 'background-color' && /-color$/.test(k) && v === c.color &&
        (!own || /^(?:initial|unset|currentcolor)$/i.test(own))) return true;
    if (k === 'text-decoration-color' && v === c.color) return true;
    if (k === '-webkit-text-decorations-in-effect' && v === c['text-decoration-line']) return true;
    if (k === 'text-decoration') return true; // reported through its longhands
    if (k === '-webkit-text-stroke-color' && !px(x['-webkit-text-stroke-width'] || c['-webkit-text-stroke-width'])) return true;
    if (k === 'perspective-origin' && (x.perspective || c.perspective || 'none') === 'none') return true;
    // The measured box already includes the pivot of a rotation.
    if (k === 'transform-origin' && (!transformed(n) || n.turn)) return true;
    if (k === 'unicode-bidi' && v === 'isolate' && c.display !== 'inline' && !own) return true;
    if (k === '-webkit-locale' && !own && !/uppercase|lowercase|capitalize/.test(c['text-transform'])) return true;
    if (k === 'appearance' && v === 'auto' && !own && (n.field || n.tag === 'button')) return true;
    // The browser itself clips a canvas, video, image or drawing to its box, at its own proportions.
    if (k === 'overflow-clip-margin' && v === 'content-box' && kind !== 'frame' && kind !== 'inline' && !own) return true;
    if (k === 'aspect-ratio' && /^auto ./.test(v) && !own) return true;
    if (k === 'background-position' && c['background-position-x'] && c['background-position-y']) return true;
    if (kind === 'vector') {
      // The drawing already carries the resolved paint and stroke of every shape.
      if (/^(?:fill|stroke|stop-|marker|clip-rule|paint-order)/.test(k)) return true;
    }
    if (kind !== 'frame' && kind !== 'inline' && TEXT_ONLY.test(k)) return true;
    if (kind === 'inline' && k === 'box-sizing') return true;
    if (/^overflow-[xy]$/.test(k) && (kind === 'vector' || kind === 'placeholder')) return true;
    // A drawing keeps its size in Figma, so it never shrinks.
    if (k === 'flex-shrink' && v === '0' && kind === 'vector') return true;
    if (/^list-style/.test(k) && (c.display !== 'list-item' || v === 'none')) return true;
    if (n.field && !n.field.placeholder && n.field.blanked && TEXT_ONLY.test(k)) return true;
    var line = /flex/.test(c.display) && !/^wrap/.test(c['flex-wrap'] || '');
    if (line && k === (/^column/.test(c['flex-direction'] || '') ? 'column-gap' : 'row-gap')) return true;
    if (/^background-(attachment|blend-mode|origin|position|position-x|position-y|repeat|size)$/.test(k) &&
        (!c['background-image'] || c['background-image'] === 'none')) return true;
    return false;
  }
  function outer(k) {
    return /^(?:margin-|position$|top$|bottom$|left$|right$|z-index$|float$)/.test(k);
  }
  function initial(k, v, c) {
    if (/^border-.*-color$/.test(k)) return !px(c[k.replace(/color$/, 'width')]);
    if (k === 'outline-color') return !px(c['outline-width']);
    if (k === 'background-color') return /^(transparent|rgba\(0, 0, 0, 0\))$/.test(v);
    if (k === 'flex-shrink' || k === 'opacity') return v === '1';
    if (k === 'transition-duration') return !v.split(',').some(px);
    if (k === 'writing-mode') return v === 'horizontal-tb';
    if (k === 'content') return v === 'normal' || v === 'none';
    if (k === 'object-fit') return v === 'fill';
    if (k === 'background-repeat') return v === 'repeat';
    if (k === 'width' || k === 'height') return v === 'auto';
    if (k === 'display') return v === 'inline';
    if (k === 'box-sizing') return v === 'content-box';
    if (k === 'flex-direction') return v === 'row';
    if (k === 'grid-auto-flow') return v === 'row';
    if (k === 'text-overflow') return v === 'clip';
    if (k === 'white-space') return v === 'normal';
    return /^(none|auto|normal|static|visible|nowrap|start|legacy|0(?:px|%)?)$/.test(v);
  }
  function px(v) {
    return parseFloat(v) || 0;
  }
  function signature(plan) {
    function sig(n) {
      var l = n.layout || {};
      var s = n.type.slice(0, 5) + (n.type === 'TEXT' ? '' : ':' + (l.mode || 'NONE').slice(0, 4));
      if (l.itemSpacing) s += ' gap' + l.itemSpacing;
      if (l.gridColumnGap || l.gridRowGap) s += ' gap' + l.gridColumnGap + '/' + l.gridRowGap;
      if (n.role === 'wrapper') s += ' wrapper';
      if (
        (n.fills || []).some(function (f) {
          return f.img;
        })
      )
        s += ' IMG';
      if (
        (n.fills || [])
          .concat(
            n.strokes || [],
            ((n.text && n.text.ranges) || []).flatMap(function (r) {
              return r.fills;
            })
          )
          .some(function (f) {
            return f.var;
          }) ||
        Object.keys(l || {}).some(function (k) {
          return n.inv[k] && n.inv[k].var && n.inv[k].exact;
        })
      )
        s += ' var';
      if (n.layoutPositioning === 'ABSOLUTE') s += ' abs';
      if (
        n.role === 'generated' ||
        n.snapshotNodes.some(function (r) {
          return r.pseudo;
        })
      )
        s += ' generated';
      return s + (n.children && n.children.length ? ' [' + n.children.map(sig).join(', ') + ']' : '');
    }
    return sig(plan.root);
  }
  function api() {
    return { build: buildPlan, signature: signature };
  }
  if (global) global.__devtool_style_editor_ext_register('figma-plan', api);
  else module.exports = Object.assign(api(), { MAPPED: MAPPED, IGNORED: IGNORED });
})(typeof window === 'undefined' ? null : window);
