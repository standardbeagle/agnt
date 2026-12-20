(function () {
  'use strict';
  window.__devtool_style_editor_ext_register('figma-capture', function (host) {
    var sides = ['top', 'right', 'bottom', 'left'];
    var props = new Set(
      (
        'display visibility position float z-index order box-sizing width height min-width max-width min-height max-height ' +
        'flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self justify-content justify-items justify-self row-gap column-gap ' +
        'grid-template-rows grid-template-columns grid-template-areas grid-auto-flow grid-row-start grid-row-end grid-column-start grid-column-end ' +
        'background-color background-image background-size background-repeat background-position-x background-position-y object-fit box-shadow ' +
        'outline-width outline-offset outline-color outline-style filter backdrop-filter opacity mix-blend-mode overflow-x overflow-y transform clip-path mask-image ' +
        'content color font-family font-size font-style font-weight line-height letter-spacing text-align text-decoration-line text-transform text-shadow text-overflow -webkit-line-clamp white-space writing-mode animation-name transition-duration'
      ).split(' ')
    );
    sides.forEach(function (s) {
      [
        s,
        'margin-' + s,
        'padding-' + s,
        'border-' + s + '-width',
        'border-' + s + '-color',
        'border-' + s + '-style'
      ].forEach(function (p) {
        props.add(p);
      });
    });
    ['top-left', 'top-right', 'bottom-right', 'bottom-left'].forEach(function (c) {
      props.add('border-' + c + '-radius');
    });
    var inherited = new Set(
      'border-collapse border-spacing caption-side color cursor direction empty-cells fill fill-opacity fill-rule font-family font-size font-style font-weight hyphens letter-spacing line-height list-style-image list-style-position list-style-type orphans pointer-events quotes stroke stroke-width stroke-dasharray stroke-linecap stroke-linejoin stroke-opacity tab-size text-align text-indent text-shadow text-transform visibility white-space widows word-break word-spacing writing-mode -webkit-font-smoothing -webkit-text-fill-color -webkit-text-stroke-color'.split(
        ' '
      )
    );

    function isInherited(k) {
      return (
        inherited.has(k) ||
        /^(font-|text-emphasis|text-decoration-skip|text-underline|scrollbar-color|white-space-|overflow-wrap|word-wrap|color-scheme|line-break|text-rendering|text-wrap)/.test(
          k
        )
      );
    }

    function own(el) {
      if (window.__devtool_page && window.__devtool_page.isAgntNode) return window.__devtool_page.isAgntNode(el);
      for (var n = el; n; n = n.parentElement || n.getRootNode().host)
        if (/^__devtool/.test(n.id) || n.hasAttribute('data-agnt-board')) return true;
      return false;
    }

    function shadow(el) {
      var place = window.__devtool_board_place;
      return el.shadowRoot || (place && place.closedHost && place.closedHost(el));
    }

    function probe() {
      var el = document.createElement('span'),
        initial = Object.create(null);
      el.style.cssText = 'all:initial!important;direction:ltr!important';
      try {
        (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.documentElement).appendChild(el);
        var style = getComputedStyle(el);
        Array.from(style).forEach(function (k) {
          initial[k] = style.getPropertyValue(k);
        });
        return initial;
      } finally {
        el.remove();
      }
    }

    function decode(s) {
      return s.replace(/\\([0-9a-f]{1,6}\s?|[\s\S])/gi, function (_, esc) {
        if (!/^[\da-f]/i.test(esc)) return esc;
        var code = parseInt(esc, 16);
        return String.fromCodePoint(code && code <= 0x10ffff ? code : 0xfffd);
      });
    }
    var urls = /url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|((?:\\.|[^)\\])*))\s*\)/gi;

    function redact(s) {
      return s.replace(urls, 'url(...)');
    }

    function deadline(promise, timeout) {
      var timer;
      return Promise.race([
        promise,
        new Promise(function (_, reject) {
          timer = setTimeout(function () {
            if (timeout) timeout();
            reject(Error('Timed out'));
          }, 10000);
        })
      ]).finally(function () {
        clearTimeout(timer);
      });
    }

    function locations(source, scan, rules, progress) {
      if (!source || !rules.size) return Promise.resolve();
      var finished = false,
        count = 0;
      return deadline(
        Promise.resolve().then(function () {
          var locate = source.batch(false, null, null, scan).locationFor;
          return Promise.all(
            Array.from(rules, function (pair) {
              return Promise.resolve()
                .then(function () {
                  return locate(pair[0]);
                })
                .catch(function () {
                  return null;
                })
                .then(function (hit) {
                  if (finished) return;
                  if (hit && hit.file && hit.line)
                    pair[1].forEach(function (d) {
                      d.source = hit.file.split(/[?#]/)[0];
                      d.line = hit.line;
                      d.column = hit.column || 0;
                    });
                  if (progress) progress(++count, rules.size);
                });
            })
          );
        })
      ).catch(function () {
        finished = true;
      }); // Unresolved sources stay "unmapped".
    }

    function drawn(ctx, stack) {
      if (!ctx) return '';
      var sample = '0123 mWwÁgφ';

      function measure(font) {
        ctx.font = '40px ' + font;
        return ctx.measureText(sample).width;
      }
      var families = stack.split(',');
      for (var i = 0; i < families.length; i++) {
        var family = families[i].trim();
        if (/^(serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-.*|math|emoji|fangsong)$/i.test(family))
          return '';
        if (
          ['serif', 'monospace'].some(function (base) {
            return measure(family + ',' + base) !== measure(base);
          })
        )
          return family.replace(/^['"]|['"]$/g, '');
      }
      return '';
    }

    function capture(el, source, progress) {
      return Promise.resolve().then(function () {
        if (!el || !el.isConnected) throw Error('The selected element is no longer on the page.');
        if (own(el)) throw Error('Select a page element outside agnt.');
        if (shadow(el)) throw Error('Select a component without a shadow root.');
        if (el.closest('select option, select optgroup'))
          throw Error('Select the whole select control or a parent.');
        if (el.ownerSVGElement) throw Error('Select the svg or a parent.');
        var scan = host.scanUtilities(),
          sheets = Array.from(scan.sheets ? scan.sheets.keys() : document.styleSheets);
        var initial = probe(),
          matched = new Map(),
          tokens = new Map(),
          jobs = new Map();
        var ctx = window.CanvasRenderingContext2D && document.createElement('canvas').getContext('2d');
        var snap = {
          v: 'agnt.figma.snapshot/1',
          name: '',
          path: location.pathname,
          width: innerWidth,
          customProps: [],
          decls: Object.create(null),
          fonts: Object.create(null),
          limits: [],
          images: {}
        };
        var unconfirmed = 'Several rules set this value and the one in use could not be confirmed.',
          SIZES = /^(?:width|height|grid-template-(?:columns|rows))$/;
        var seq = 0,
          count = 0,
          skipped = 0,
          origin;

        function check() {
          if (++count > 500) throw Error('This component has more than 500 elements. Select a smaller one.');
        }

        function note(id, property, why, css, did, tier) {
          snap.limits.push({
            node: id,
            property: property,
            css: redact(String(css || '')).slice(0, 200),
            tier: tier || 'does not map',
            did: did || 'Left it out.',
            why: why
          });
        }

        function color(v) {
          if (!v || /^(currentcolor|inherit|initial|unset)$/i.test(v)) return '';
          if (!ctx) return /^(#|rgba?\()/.test(v) ? v : '';
          ctx.fillStyle = '#010203';
          ctx.fillStyle = v;
          var first = ctx.fillStyle;
          ctx.fillStyle = '#040506';
          ctx.fillStyle = v;
          if (first !== ctx.fillStyle) return '';
          if (/^(#|rgba?\()/.test(first)) return first;
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillRect(0, 0, 1, 1);
          var bytes = ctx.getImageData(0, 0, 1, 1).data;
          return 'rgba(' + [bytes[0], bytes[1], bytes[2], bytes[3] / 255].join(',') + ')';
        }

        function resolve(entry) {
          if (!entry) return;
          var d = entry.record;
          if (tokens.has(entry.id)) return tokens.get(entry.id);
          var value = entry.raw,
            normalized = color(value);
          var t = {
            name: d.property,
            declId: entry.id,
            selector: d.selector,
            value: d.value,
            kind: normalized ? 'color' : /^-?[\d.]+px$/.test(value) ? 'px' : 'other',
            resolved: normalized || redact(value)
          };
          tokens.set(entry.id, t);
          var alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(d.value);
          if (alias) {
            var target = resolve(entry.scope[alias[1]]);
            if (target && target.resolved === t.resolved) t.aliasOf = target.declId;
          }
          return t;
        }

        function record(ctx, selector, property, value, id) {
          // One declaration, whichever branch of its rule's selector matched.
          var key = (ctx ? sheets.indexOf(ctx.sheet) + ':' + ctx.order : 'inline:' + id) + ':' + property;
          if (!snap.decls[key]) {
            var d = (snap.decls[key] = {
              selector: selector,
              property: property,
              value: redact(value),
              conditions: ctx ? ctx.conditionText || '' : '',
              source: 'unmapped',
              line: 0,
              column: 0
            });
            if (ctx) {
              if (!matched.has(ctx)) matched.set(ctx, []);
              matched.get(ctx).push(d);
            }
          }
          return key;
        }
        // Rank the matching selector branch, including pending shorthand substitutions.

        function cascade(element, id, parent, pseudo, style) {
          var css = {},
            extra = {},
            declared = Object.create(null),
            scope = Object.assign(Object.create(null), parent && parent.scope);
          var winners = new Map(),
            uncertain = new Set(),
            unsure = [],
            incomplete = !!scan.unreadable;
          var values = Object.create(null);
          props.forEach(function (k) {
            css[k] = style.getPropertyValue(k);
          });
          Array.from(style).forEach(function (k) {
            if (k.startsWith('--')) return;
            var v = (values[k] = style.getPropertyValue(k));
            if (props.has(k)) return;
            var before =
              parent && parent.values && isInherited(k) && !(element === el && !pseudo)
                ? parent.values[k]
                : initial[k];
            // A black underline can match the probe and still differ from the text.
            if (k === 'text-decoration-color' || k === '-webkit-text-stroke-color') before = css.color;
            if (v !== before) extra[k] = redact(v);
          });

          function consider(ctx, selector) {
            var rule = ctx ? ctx.rule : element,
              spec = ctx && host.specificity(selector);
            var keys = new Set(props);
            Array.from(rule.style || []).forEach(function (k) {
              (host.longhands[k] || [k]).forEach(function (name) {
                keys.add(name);
              });
            });
            keys.forEach(function (k) {
              var decl = host.declaration(rule, k);
              if (!decl) return;
              var candidate = {
                ctx: ctx,
                selector: selector,
                decl: decl,
                spec: spec,
                inline: !ctx,
                important: decl.important,
                layers: ctx && ctx.layers,
                order: ctx && ctx.order,
                complex: ctx && (ctx.parentSelector || /[\\(]/.test(selector))
              };
              var prev = winners.get(k);
              if (
                (ctx && ctx.inContainer) ||
                (prev && prev.ctx !== ctx && !prev.inline && (prev.complex || candidate.complex))
              )
                uncertain.add(k);
              if (host.wins(candidate, prev)) winners.set(k, candidate);
            });
          }
          if (!pseudo && element.style && element.style.length) consider(null, '@' + id);
          scan.rules.forEach(function (ctx) {
            if (!ctx.conditionsActive) return;
            host.splitSelectors(ctx.resolvedSelector).forEach(function (part) {
              var selector = part.trim(),
                match = /::?(before|after|placeholder|marker)$/i.exec(selector);
              if ((match ? match[1].toLowerCase() : '') !== pseudo) return;
              try {
                if (!element.matches(match ? selector.slice(0, match.index) || '*' : selector)) return;
              } catch (e) {
                incomplete = snap.unreadable = true;
                return;
              }
              consider(ctx, selector);
            });
          });
          winners.forEach(function (w, k) {
            if (incomplete || uncertain.has(k)) {
              delete scope[k];
              if (!incomplete && SIZES.test(k) && w.decl.value !== css[k]) {
                unsure.push(k);
                if (/^n/.test(id)) note(id, k, unconfirmed, w.decl.value, 'Kept the measured size.', 'approximates');
                return;
              }
              // A literal loses nothing. Only a lost variable is worth a note.
              if (!k.startsWith('--') && /^n/.test(id) && /var\(/.test(w.decl.value))
                note(
                  id,
                  k,
                  incomplete ? 'A rule that agnt cannot read may set it too.' : unconfirmed,
                  w.decl.value,
                  'Kept the current value without a variable.',
                  'approximates'
                );
              return;
            }
            var d = w.decl,
              property = d.via || k;
            var key = record(w.ctx, w.selector, property, d.value, id);
            if (k.startsWith('--')) {
              scope[k] = { record: snap.decls[key], id: key, scope: scope, raw: style.getPropertyValue(k).trim() };
              return;
            }
            if (!props.has(k) && !Object.hasOwn(extra, k) && !/var\(/.test(d.value)) return;
            var raw = (w.ctx ? w.ctx.rule : element).style.getPropertyValue(k);
            declared[k] = { value: redact(raw || d.value), declId: key };
          });
          Object.keys(declared).forEach(function (k) {
            var d = declared[k],
              refs = Array.from(d.value.matchAll(/var\(\s*(--[\w-]+)\s*\)/g));
            if (refs.length !== 1) return;
            var ref = refs[0],
              mixed = d.value !== ref[0];
            if (snap.decls[d.declId].property === 'background' && k !== 'background-color') {
              d.value = redact(css[k] || values[k] || '');
              return;
            }
            if (mixed && !/^border(?:-\w+)?$/.test(snap.decls[d.declId].property)) return;
            var t = resolve(scope[ref[1]]),
              v = css[k] || values[k];
            if (
              mixed &&
              t &&
              t.kind !== 'other' &&
              !((/color$/.test(k) && t.kind === 'color') || (/width$/.test(k) && t.kind === 'px'))
            ) {
              d.value = redact(v || '');
              return;
            }
            if (mixed && !/(?:^|\s)var\(\s*--[\w-]+\s*\)(?:$|\s)/.test(d.value)) return;
            if (mixed) d.value = ref[0];
            if (
              t &&
              v &&
              ((t.kind === 'color' && color(v) === t.resolved) ||
                (t.kind === 'px' && /px$/.test(v) && Math.abs(parseFloat(v) - parseFloat(t.resolved)) < 0.0001))
            )
              d.varDecl = t.declId;
          });
          if (parent && !incomplete)
            [
              'color',
              'font-family',
              'font-size',
              'font-weight',
              'font-style',
              'line-height',
              'letter-spacing'
            ].forEach(function (k) {
              var prev = parent.declared[k];
              if (
                prev &&
                !uncertain.has(k) &&
                (!declared[k] || /^(inherit|unset)$/.test(declared[k].value)) &&
                css[k] === parent.css[k]
              )
                declared[k] = Object.assign({}, prev, { inheritedFrom: prev.inheritedFrom || parent.id });
            });
          Object.keys(css).forEach(function (key) {
            if (!/(?:color|shadow|background-image)$/.test(key)) return;
            var srgb = css[key].replace(/\b(?:oklab|oklch|lab|lch|color)\([^()]*\)/g, function (v) {
              return color(v) || v;
            });
            if (srgb !== css[key]) {
              if (/^n/.test(id))
                note(
                  id,
                  key,
                  'The page uses a wider color space.',
                  css[key],
                  'Converted the color to sRGB.',
                  'approximates'
                );
              // Unset colors read back as the text color. Keep them equal to it.
              if (key === 'color')
                Object.keys(extra).forEach(function (k) {
                  if (extra[k] === css.color) extra[k] = srgb;
                });
              css[key] = srgb;
            }
          });
          if (!pseudo) css.content = redact(css.content);
          ['mask-image', 'clip-path'].forEach(function (k) {
            css[k] = redact(css[k] || '');
          });
          var family = css['font-family'];
          if (family && !(family in snap.fonts)) snap.fonts[family] = drawn(ctx, family);
          var paint =
            css.position !== 'static' || (parent && /flex|grid/.test(parent.css.display))
              ? +css['z-index'] || 0
              : 0;
          return { id: id, css: css, extra: extra, declared: declared, scope: scope, values: values, paint: paint, unsure: unsure };
        }

        function box(r) {
          return {
            x: (r.x == null ? r.left : r.x) - origin.left,
            y: (r.y == null ? r.top : r.y) - origin.top,
            w: r.width,
            h: r.height
          };
        }

        // The angle of an element that is only rotated. Scale, skew and 3D have none.
        function turned(style) {
          var m = /^matrix\(([^)]+)\)$/.exec(style.transform),
            v = m ? m[1].split(',').map(Number) : [1, 0, 0, 1],
            spin = style.rotate && style.rotate !== 'none' ? /^(-?[\d.]+)deg$/.exec(style.rotate) : [0, 0];
          if (
            (!m && style.transform && style.transform !== 'none') ||
            !spin ||
            (style.scale && style.scale !== 'none') ||
            Math.abs(v[0] - v[3]) + Math.abs(v[1] + v[2]) + Math.abs(v[0] * v[0] + v[1] * v[1] - 1) > 1e-5
          )
            return 0;
          return Math.round(((Math.atan2(v[1], v[0]) * 180) / Math.PI + +spin[1]) * 1e4) / 1e4 % 360;
        }

        function turnAt(x, y, degrees) {
          var t = (degrees * Math.PI) / 180;
          return { x: x, y: y, a: Math.cos(t), b: Math.sin(t) };
        }

        // The browser measures the rectangle around a rotated box. This is the box
        // itself, as it lies before the rotations it is inside of.
        function upright(r, w, h) {
          var x = r.x + r.w / 2,
            y = r.y + r.h / 2;
          turns.forEach(function (t) {
            var dx = x - t.x,
              dy = y - t.y;
            x = t.x + dx * t.a + dy * t.b;
            y = t.y - dx * t.b + dy * t.a;
          });
          return { x: x - w / 2, y: y - h / 2, w: w, h: h };
        }

        function layoutSize(element, style) {
          var size = function (k, a, b) {
            if (!/px$/.test(style[k]) || style.display === 'inline')
              return element[k === 'width' ? 'offsetWidth' : 'offsetHeight'] || 0;
            if (style.boxSizing === 'border-box') return parseFloat(style[k]);
            return [k, 'padding-' + a, 'padding-' + b, 'border-' + a + '-width', 'border-' + b + '-width'].reduce(
              function (sum, name) {
                return sum + (parseFloat(style.getPropertyValue(name)) || 0);
              },
              0
            );
          };
          return { w: size('width', 'left', 'right'), h: size('height', 'top', 'bottom') };
        }

        function measured(element, style, turn) {
          var r = box(element.getBoundingClientRect());
          if (!turn && !turns.length) return r;
          var size = layoutSize(element, style);
          return upright(r, size.w, size.h);
        }

        function generatedBox(el, c, label) {
          var absolute = c.position === 'absolute';
          while (
            absolute &&
            el &&
            getComputedStyle(el).position === 'static' &&
            getComputedStyle(el).transform === 'none' &&
            !/deg/.test(getComputedStyle(el).rotate || '')
          )
            el = el.parentElement;
          var r = el ? measured(el, getComputedStyle(el)) : { x: -origin.x, y: -origin.y };
          var px = function (k) {
            return parseFloat(c[k]) || 0;
          };
          var size = function (k, a, b) {
            return (
              px(k) +
              (c['box-sizing'] === 'border-box'
                ? 0
                : px('padding-' + a) +
                  px('padding-' + b) +
                  px('border-' + a + '-width') +
                  px('border-' + b + '-width'))
            );
          };
          var w = size('width', 'left', 'right'),
            h = size('height', 'top', 'bottom');
          if (c.width === 'auto' && ctx) {
            ctx.font = c['font-style'] + ' ' + c['font-weight'] + ' ' + c['font-size'] + ' ' + c['font-family'];
            w += ctx.measureText(label).width;
          }
          if (c.height === 'auto') h += px('line-height') || px('font-size') * 1.2;
          if (!absolute) return { x: r.x, y: r.y, w: w, h: h };
          var x =
            r.x +
            ((el && el.clientLeft) || 0) +
            (c.left === 'auto'
              ? (el ? el.clientWidth : innerWidth) - px('right') - w - px('margin-right')
              : px('left') + px('margin-left'));
          var y =
            r.y +
            ((el && el.clientTop) || 0) +
            (c.top === 'auto'
              ? (el ? el.clientHeight : innerHeight) - px('bottom') - h - px('margin-bottom')
              : px('top') + px('margin-top'));
          return { x: x, y: y, w: w, h: h };
        }

        function svg(element, n) {
          var refs = new Set(),
            ids = new Set(),
            removed = false,
            text = false;
          var attributes =
            'fill stroke stroke-width fill-opacity stroke-opacity opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit fill-rule clip-rule stop-color stop-opacity color font-size font-family font-weight text-anchor'.split(
              ' '
            );

          // What a fresh svg starts with. Writing it out again only makes every step longer.
          var start = {
            'fill-opacity': '1',
            'stroke-opacity': '1',
            opacity: '1',
            'stroke-linecap': 'butt',
            'stroke-linejoin': 'miter',
            'stroke-dasharray': 'none',
            'stroke-dashoffset': '0px',
            'stroke-miterlimit': '4',
            'fill-rule': 'nonzero',
            'clip-rule': 'nonzero',
            'stop-color': 'rgb(0, 0, 0)',
            'stop-opacity': '1',
            'text-anchor': 'start'
          };
          var lettered = !!element.querySelector('text');

          function clone(src, above, parentStyle) {
            if (src.nodeType === 3) {
              check();
              var mask = parentStyle.getPropertyValue('-webkit-text-security');
              if (mask && mask !== 'none') {
                note(n.id, '-webkit-text-security', 'The page masks this text.', mask, 'Left out the text.');
                return;
              }
              return src.cloneNode();
            }
            if (src.nodeType !== 1) return;
            if (own(src) || src.closest('[contenteditable]')) {
              removed = true;
              return;
            }
            if (/^(?:title|desc|metadata|style)$/.test(src.localName)) return; // draws nothing itself
            if (
              src.namespaceURI !== 'http://www.w3.org/2000/svg' ||
              /^(script|foreignObject|animate.*|set|discard)$/i.test(src.localName)
            ) {
              removed = true;
              return;
            }
            var style = getComputedStyle(src);
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return;
            if (src !== element) check();
            if (/^matrix3d/.test(style.transform)) removed = true;
            if (src.id) ids.add(src.id);
            var copy = src.cloneNode(false);
            if (!copy.hasAttribute('transform') && /^matrix\(/.test(style.transform))
              copy.setAttribute('transform', style.transform);
            Array.from(copy.attributes).forEach(function (a) {
              if (
                /^(?:on|style$|data-|aria-|value$|title$|src$|class$)/i.test(a.name) ||
                (a.localName === 'href' && !/^#[^\s]+$/.test(a.value)) ||
                /url\s*\(\s*["']?(?!#|["']#)/i.test(a.value)
              ) {
                copy.removeAttributeNode(a);
                // Names, labels and inline styles draw nothing: the computed paint is copied below.
                if (!/^(?:style$|data-|aria-|value$|title$|class$)/i.test(a.name)) removed = true;
              }
            });
            if (src.localName === 'use') {
              var link = copy.getAttribute('href') || copy.getAttribute('xlink:href');
              if (!link) return;
              refs.add(link.slice(1));
            }
            var paints = {};
            attributes.forEach(function (k) {
              var v = style.getPropertyValue(k);
              if (!v) return;
              if (k === 'fill' || k === 'stroke') v = v.replace(/currentcolor/gi, style.color);
              if (/url\(/.test(v) && !/^url\(["']?#[^)]*\)/.test(v)) {
                removed = true;
                return;
              }
              v = v.replace(/currentcolor/gi, style.color);
              copy.removeAttribute(k);
              if (/^(?:font|color)/.test(k) && !lettered) return;
              var before = /^(?:opacity|stop-)/.test(k) ? start[k] : above && above[k];
              paints[k] = v;
              // An attribute in the markup may be there to resist what a <use> passes down.
              if (v !== before || src.hasAttribute(k)) copy.setAttribute(k, v);
            });
            Array.from(src.childNodes).forEach(function (child) {
              var result = clone(child, paints, style);
              if (result) copy.appendChild(result);
            });
            if (src.localName === 'text' && copy.textContent.trim()) text = true;
            return copy;
          }
          var copy = clone(element, start),
            defs = document.createElementNS(element.namespaceURI, 'defs');
          refs.forEach(function (id) {
            if (ids.has(id)) return;
            var src = document.getElementById(id),
              target = src && clone(src);
            if (target) defs.appendChild(target);
            else removed = true;
          });
          if (defs.childNodes.length) copy.prepend(defs);
          copy.setAttribute('width', n.box.w);
          copy.setAttribute('height', n.box.h);
          if (text)
            note(
              n.id,
              'svg',
              'Vector text may use different fonts.',
              '',
              'Kept text inside the vector.',
              'approximates'
            );
          if (removed) note(
              n.id,
              'svg',
              'Only static shapes defined on this page can be imported.',
              '',
              'Left out the scripted, animated or external parts of the drawing.'
            );
          return new XMLSerializer().serializeToString(copy);
        }

        function queue(n, url, property, apply) {
          if (!jobs.has(url)) jobs.set(url, []);
          jobs.get(url).push({ id: n.id, property: property, apply: apply, alt: (n.attrs && n.attrs.alt) || '' });
        }

        function background(n) {
          var i = 0;
          n.css['background-image'] = n.css['background-image'].replace(urls, function (_, a, b, c) {
            var marker = 'url(pending' + ++i + ')';
            queue(n, decode(a || b || c || ''), 'background-image', function (id) {
              n.css['background-image'] = n.css['background-image'].replace(
                marker,
                id ? 'url(' + id + ')' : 'none'
              );
            });
            return marker;
          });
        }

        function generated(element, state, key) {
          var style = getComputedStyle(element, '::' + key),
            content = style.content;
          if (!content || /^(none|normal)$/.test(content) || style.display === 'none') return;
          var mask = style.getPropertyValue('-webkit-text-security');
          if (mask && mask !== 'none') {
            note(state.id, '::' + key, 'The page masks this text.', mask, 'Left out the text.');
            return;
          }
          if (style.visibility === 'hidden' || style.opacity === '0') {
            note(state.id, '::' + key, 'Hidden content was left out.');
            return;
          }
          if (!/^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')$/.test(content)) {
            note(state.id, '::' + key, 'Generated content is not plain text.', content);
            return;
          }
          var a = cascade(element, state.id, state, key, style);
          background(a);
          var label = decode(content.slice(1, -1)),
            rect = generatedBox(element, a.css, label);
          if (style.display !== 'inline' && (style.width === 'auto' || style.height === 'auto')) {
            note(
              state.id,
              '::' + key,
              'The browser does not expose a box for generated text.',
              '',
              'Estimated the text size.',
              'approximates'
            );
          }
          return { css: a.css, declared: a.declared, extra: a.extra, content: label, paint: a.paint, box: rect };
        }

        function textNode(child, state) {
          check();
          var range = document.createRange();
          range.selectNodeContents(child);
          var tops = [],
            rects = Array.from(range.getClientRects()).map(box),
            all = box(range.getBoundingClientRect());
          if (turns.length && rects.length) {
            var c = 1,
              s = 0;
            turns.forEach(function (t) {
              var next = c * t.a - s * t.b;
              s = c * t.b + s * t.a;
              c = next;
            });
            c = Math.abs(c);
            s = Math.abs(s);
            range.collapse(true);
            // A caret has no width, so the rectangle around it gives the height of the line.
            var caret = range.getBoundingClientRect(),
              h = Math.hypot(caret.width, caret.height);
            rects = rects.map(function (r) {
              return upright(r, Math.max(0, c > s ? (r.w - h * s) / c : (r.h - h * c) / s), h);
            });
            var left = Math.min.apply(null, rects.map(function (r) { return r.x; })),
              top = Math.min.apply(null, rects.map(function (r) { return r.y; }));
            all = {
              x: left,
              y: top,
              w: Math.max.apply(null, rects.map(function (r) { return r.x + r.w; })) - left,
              h: Math.max.apply(null, rects.map(function (r) { return r.y + r.h; })) - top
            };
          }
          rects.forEach(function (r) {
            if (
              !tops.some(function (y) {
                return Math.abs(y - r.y) <= 2;
              })
            )
              tops.push(r.y);
          });
          var space = state.css['white-space'],
            text = child.data;
          if (space === 'pre-line') text = text.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/[ \t]+/g, ' ');
          else if (!/^(pre|break-spaces)/.test(space)) text = text.replace(/[ \t\r\n\f]+/g, ' ');
          return { text: text, box: all, lines: tops.length };
        }

        function visit(element, parent, children) {
          var tag = element.localName,
            type = tag === 'input' ? element.type : tag;
          if (own(element) || /^(script|style|template|noscript)$/.test(tag) || type === 'hidden') return;
          var style = getComputedStyle(element);
          if (style.display === 'none') {
            skipped++;
            return;
          }
          check();
          var id = 'n' + ++seq,
            state = cascade(element, id, parent, '', style),
            css = state.css;
          var attrs = {},
            turn = turned(style),
            rect = measured(element, style, turn);
          var control = /^(input|textarea|select)$/.test(tag),
            editable = element.isContentEditable || element.closest('[contenteditable]:not([contenteditable="false"])');
          // Only names are read. A page can mirror typed text into a label such as aria-label.
          ['data-component', 'data-testid'].concat(tag === 'img' ? 'alt' : []).forEach(function (k) {
            if (element.hasAttribute(k)) attrs[k] = element.getAttribute(k);
          });
          var n = {
            id: id,
            tag: tag,
            idAttr: element.id,
            classes: Array.from(element.classList),
            attrs: attrs,
            box: rect,
            css: css,
            extra: state.extra,
            declared: state.declared,
            paint: state.paint,
            children: []
          };
          if (state.unsure.length) n.unsure = state.unsure;
          if (turn) n.turn = turn;
          var label = tag === 'input' && /^(button|submit|reset)$/.test(type);
          if (control) {
            // A password box masks what was typed, which is never read. Its placeholder is not masked.
            delete n.extra['-webkit-text-security'];
            n.field = { type: type, blanked: !label, placeholder: element.getAttribute('placeholder') || '' };
          }
          var contents = css.display === 'contents';
          if (!contents) children.push(n);
          else
            note(
              parent.id,
              'display',
              'This element has no box of its own.',
              'contents',
              'Placed the children in the parent.',
              'approximates'
            );
          if (css.visibility === 'hidden' || css.opacity === '0' || (element === el && hiddenAncestor)) {
            // Keep the space that its siblings lay out around.
            n.hidden = true;
            css['background-image'] = 'none';
            n.idAttr = '';
            n.classes = [];
            n.attrs = n.declared = {};
            n.extra = {};
            if (n.field) n.field.placeholder = '';
            snap.limits = snap.limits.filter(function (l) {
              return l.node !== id;
            });
            if (element === el || parent.css.visibility !== 'hidden')
              note(contents ? parent.id : id, 'visibility', 'Hidden content was left out.');
            // A descendant can override visibility, but not a hidden subtree.
            if (css.opacity !== '0' && !hiddenAncestor && style.contentVisibility !== 'hidden' &&
                !control && !editable && !shadow(element) && !/^(svg|canvas|video|iframe|object|embed)$/.test(tag)) {
              if (turn) turns.push(turnAt(rect.x + rect.w / 2, rect.y + rect.h / 2, turn));
              var nested = tag === 'details' && !element.open
                ? [element.querySelector(':scope > summary')].filter(Boolean)
                : Array.from(element.children);
              nested.forEach(function (child) {
                visit(child, state, n.children);
              });
              n.children = n.children.filter(function (child) {
                return !child.hidden || child.children.length;
              });
              if (contents) children.push.apply(children, n.children);
              if (turn) turns.pop();
            }
            return;
          }
          var widget =
            tag === 'input' &&
            /^(checkbox|radio|range|color|date|datetime-local|time|month|week|file|image)$/.test(type);
          var isHost = shadow(element);
          if (isHost || widget || /^(iframe|canvas|video|object|embed|select|progress|meter)$/.test(tag)) {
            n.placeholder = true;
            css['background-image'] = 'none';
            note(
              id,
              widget ? type : tag,
              isHost
                ? 'The ' + tag + ' shadow host has a separate document tree.'
                : 'The ' + (widget ? type : tag) + ' control or embedded view cannot be edited in Figma.',
              '',
              'Kept an empty box.'
            );
            return;
          }
          if (editable) {
            css['background-image'] = 'none';
            note(id, 'contenteditable', 'Editable content can contain typed text.', '', 'Kept an empty box.');
            return;
          }
          if (tag === 'svg') {
            n.svg = svg(element, n);
            css['background-image'] = redact(css['background-image']);
            return;
          }
          if (!contents) background(n);
          if (tag === 'img') {
            queue(n, element.currentSrc || element.src, 'src', function (img) {
              if (img) n.img = img;
            });
            return;
          }
          if (control) {
            var text = label ? element.getAttribute('value') : n.field.placeholder;
            if (text) {
              check();
              var child = { text: text, lines: 1 };
              if (!label) {
                var placeholder = cascade(
                  element,
                  id,
                  state,
                  'placeholder',
                  getComputedStyle(element, '::placeholder')
                );
                child.css = placeholder.css;
                // The browser's own box for the placeholder. No page rule sets these.
                child.css.display = 'inline';
                ['overflow-x', 'overflow-y', 'white-space'].forEach(function (k) {
                  delete child.css[k];
                });
                child.declared = placeholder.declared;
                child.css['background-image'] = redact(child.css['background-image']);
              }
              n.children.push(child);
            }
            note(
              id,
              'type',
              label
                ? 'Figma has no native button, so this is a frame with text.'
                : 'Text typed into a field is never copied.',
              type,
              label ? 'Kept the button label.' : 'Left out the field value.'
            );
            return;
          }
          if (
            /list-item/.test(css.display) &&
            (style.listStyleType !== 'none' ||
              style.listStyleImage !== 'none' ||
              !/^(normal|none|)$/.test(getComputedStyle(element, '::marker').content))
          )
            note(id, '::marker', 'List markers are not supported.');
          if (turn) turns.push(turnAt(rect.x + rect.w / 2, rect.y + rect.h / 2, turn));
          if (contents) {
            ['before', 'after'].forEach(function (key) {
              var content = getComputedStyle(element, '::' + key).content;
              if (content && !/^(none|normal)$/.test(content))
                note(parent.id, '::' + key, 'The generated content has no parent box.');
            });
          } else if (style.contentVisibility !== 'hidden') {
            n.before = generated(element, state, 'before');
            n.after = generated(element, state, 'after');
          }
          var dest = contents ? children : n.children,
            kids = Array.from(element.childNodes);
          // Neither of these gives its hidden contents display: none.
          if (style.contentVisibility === 'hidden' || (tag === 'details' && !element.open)) {
            var summary = tag === 'details' && style.contentVisibility !== 'hidden' && element.querySelector(':scope > summary');
            delete n.extra['content-visibility'];
            if (style.contentVisibility === 'hidden')
              note(contents ? parent.id : id, 'content-visibility', 'Hidden content was left out.');
            else note(contents ? parent.id : id, 'open', 'The closed part was left out.');
            kids = summary ? [summary] : [];
          }
          var mask = state.values['-webkit-text-security'];
          if (mask && mask !== 'none') {
            kids = kids.filter(function (child) {
              return child.nodeType !== 3;
            });
            delete n.extra['-webkit-text-security'];
            note(contents ? parent.id : id, '-webkit-text-security', 'The page masks this text.', mask, 'Left out the text.');
          }
          kids.forEach(function (child) {
            if (child.nodeType === 1) visit(child, state, dest);
            if (child.nodeType === 3) {
              var run = textNode(child, state);
              if (contents) {
                run.id = id;
                run.css = Object.assign({}, css, { display: 'inline', 'background-image': 'none' });
                run.declared = state.declared;
              }
              dest.push(run);
            }
          });
          if (turn) turns.pop();
        }
        var detached = [],
          roots = [],
          turns = [],
          hiddenAncestor = false;
        try {
          // Detach only for the synchronous read. Pausing would capture a random animation frame.
          if (el.getAnimations)
            el.getAnimations({ subtree: true }).forEach(function (animation) {
              var effect = animation.effect;
              // A finished animation holds its last frame, such as a card that has faded in.
              if (!effect || !effect.target || animation.playState === 'finished') return;
              detached.push({ effect: effect, target: effect.target });
              effect.target = null;
            });
          origin = el.getBoundingClientRect();
          if (!origin.width || !origin.height || getComputedStyle(el).display === 'contents')
            throw Error('The component has no measurable box.');
          var ancestors = [],
            around = 0,
            parent;
          for (var ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement)
            ancestors.unshift(ancestor);
          ancestors.forEach(function (a, i) {
            var style = getComputedStyle(a);
            if (style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden')
              hiddenAncestor = true;
            parent = cascade(a, 'a' + i, parent, '', style);
            around += turned(style);
          });
          if (around % 360) {
            // The component is exported upright, with its own box at the origin.
            var rootStyle = getComputedStyle(el),
              size = layoutSize(el, rootStyle),
              self = turnAt(0, 0, turned(rootStyle)),
              w = Math.abs(self.a) * size.w + Math.abs(self.b) * size.h,
              h = Math.abs(self.b) * size.w + Math.abs(self.a) * size.h;
            origin = { left: origin.left + (origin.width - w) / 2, top: origin.top + (origin.height - h) / 2 };
            turns.push(turnAt(w / 2, h / 2, around));
          }
          visit(el, parent, roots);
          if (!roots.length) throw Error('The component has no measurable box.');
          snap.root = roots[0];
          if (scan.unreadable) snap.unreadable = true;
          if (snap.unreadable) {
            note(
              snap.root.id,
              'stylesheet',
              scan.unreadable
                ? 'A stylesheet from another site cannot be read, so agnt cannot tell which sizes it sets.'
                : 'A selector cannot be read, so agnt cannot tell which sizes its rule sets.',
              '',
              'Used the measured sizes for grid tracks, and no variables.',
              'approximates'
            );
          }
          snap.name =
            (snap.root.attrs['data-component'] || snap.root.idAttr || snap.root.classes[0] || el.localName)
              .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
              .trim()
              .slice(0, 60) || el.localName;
          if (skipped)
            note(
              snap.root.id,
              'display',
              skipped + (skipped === 1 ? ' hidden element has no layout.' : ' hidden elements have no layout.'),
              'none'
            );
          snap.customProps = Array.from(tokens.values());
          // Only save declarations referenced by this subtree. Ancestor styles and
          // unused custom properties can describe unrelated page content.
          var retained = new Set(
            snap.customProps.map(function (t) {
              return t.declId;
            })
          );

          function collect(n) {
            Object.values(n.declared || {}).forEach(function (d) {
              retained.add(d.declId);
            });
            if (n.before) collect(n.before);
            if (n.after) collect(n.after);
            (n.children || []).forEach(collect);
          }
          collect(snap.root);
          var keep = new Set();
          Object.keys(snap.decls).forEach(function (k) {
            if (retained.has(k)) keep.add(snap.decls[k]);
            else delete snap.decls[k];
          });
          matched.forEach(function (records, ctx) {
            if (
              !records.some(function (d) {
                return keep.has(d);
              })
            )
              matched.delete(ctx);
          });
        } finally {
          detached.forEach(function (item) {
            item.effect.target = item.target;
          });
        }
        return Promise.all([locations(source, scan, matched, progress), assets(jobs, snap, note)]).then(
          function (results) {
            return {
              snapshot: JSON.parse(
                JSON.stringify(snap, function (k, v) {
                  return typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v;
                })
              ),
              images: results[1]
            };
          }
        );
      });
    }

    function dataURL(blob) {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () {
          resolve(reader.result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }

    function readImage(url) {
      var controller = new AbortController(),
        objectURL;
      return deadline(
        Promise.resolve()
          .then(function () {
            if (!url || !/^(https?:|data:image\/|blob:)/i.test(url)) throw Error('Missing image');
            if (/^data:/i.test(url)) {
              var comma = url.indexOf(','),
                type = url.slice(5, comma),
                body = url.slice(comma + 1);
              if (comma < 0) throw Error('Invalid image');
              var raw = /;base64$/i.test(type)
                ? Uint8Array.from(atob(decodeURIComponent(body)), function (c) {
                    return c.charCodeAt(0);
                  })
                : decodeURIComponent(body);
              return new Blob([raw], { type: type.split(';')[0] });
            }
            return fetch(url, { credentials: 'same-origin', signal: controller.signal }).then(function (res) {
              if (!res.ok) throw Error('Unreadable image');
              return res.blob();
            });
          })
          .then(function (blob) {
            var image = new Image();
            objectURL = URL.createObjectURL(blob);
            image.src = objectURL;
            return image.decode().then(function () {
              var w = image.naturalWidth,
                h = image.naturalHeight;
              if (!w || !h) throw Error('Empty image');
              var redraw = !/^image\/(png|jpeg|webp|gif)$/.test(blob.type) || Math.max(w, h) > 4096;
              if (redraw) {
                var scale = Math.min(blob.type === 'image/svg+xml' ? 2 : 1, 4096 / Math.max(w, h));
                var canvas = document.createElement('canvas');
                canvas.width = w = Math.max(1, Math.round(w * scale));
                canvas.height = h = Math.max(1, Math.round(h * scale));
                canvas.getContext('2d').drawImage(image, 0, 0, w, h);
                return { data: canvas.toDataURL('image/png'), mime: 'image/png', w: w, h: h, redraw: true };
              }
              if (blob.size > 8 * 1024 * 1024) return { large: true };
              return dataURL(blob).then(function (data) {
                return { data: data, mime: blob.type, w: w, h: h };
              });
            });
          }),
        function () {
          controller.abort();
        }
      ).finally(function () {
        if (objectURL) URL.revokeObjectURL(objectURL);
      });
    }

    function assets(jobs, snap, note) {
      var entries = Array.from(jobs),
        byBytes = new Map(),
        total = 0,
        images = [];
      // Commit in DOM order so network timing cannot change image IDs or budget decisions.

      function accept(pair, asset) {
        var uses = pair[1],
          id,
          large = asset && asset.large;
        if (asset && !large) {
          var raw = asset.data.split(',')[1],
            bytes = (raw.length * 3) / 4 - (raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0);
          id = byBytes.get(raw);
          if (!id) {
            large = total + bytes > 8 * 1024 * 1024;
            if (!large) {
              total += bytes;
              id = 'img' + (images.length + 1);
              byBytes.set(raw, id);
              snap.images[id] = { mime: asset.mime, w: asset.w, h: asset.h, bytes: bytes };
              images.push({ id: id, dataURL: asset.data, alt: uses[0].alt, from: uses[0].id });
            }
          }
        }
        uses.forEach(function (use) {
          use.apply(id);
          if (!id)
            note(
              use.id,
              use.property,
              large ? 'The images exceed the 8 MiB limit.' : 'The image could not be read.'
            );
          else if (asset.redraw)
            note(
              use.id,
              use.property,
              'The original format or size is unsupported.',
              '',
              'Redrew the image as PNG.',
              'approximates'
            );
        });
      }

      function batch(i) {
        if (i >= entries.length) return Promise.resolve(images);
        var group = entries.slice(i, i + 8);
        return Promise.all(
          group.map(function (pair) {
            return readImage(pair[0]).catch(function () {
              return null;
            });
          })
        ).then(function (results) {
          group.forEach(function (pair, j) {
            accept(pair, results[j]);
          });
          return batch(i + 8);
        });
      }
      return batch(0);
    }
    return { capture: capture };
  });
})();
