// On-demand, read-only import into the normal board document. No live DOM
// objects, author markup or rule bodies cross the document boundary.
(function() {
  'use strict';
  window.__devtool_style_editor_ext_register('board-snapshot', function(host) {
    var board = window.__devtool_board, place = window.__devtool_board_place;
    var policy = board.snapshot;
    var inherited = policy.inherited;
    var defaults = {
      display: 'block', boxSizing: 'content-box', position: 'static', top: 'auto', bottom: 'auto', left: 'auto', right: 'auto',
      width: 'auto', height: 'auto', minWidth: 'auto', minHeight: 'auto', maxWidth: 'none', maxHeight: 'none',
      marginTop: '0px', marginBottom: '0px', marginLeft: '0px', marginRight: '0px',
      paddingTop: '0px', paddingBottom: '0px', paddingLeft: '0px', paddingRight: '0px',
      backgroundColor: 'rgba(0, 0, 0, 0)', opacity: '1', boxShadow: 'none', textShadow: 'none', borderRadius: '0px',
      overflowX: 'visible', overflowY: 'visible', objectFit: 'fill',
      flexDirection: 'row', flexWrap: 'nowrap', flexGrow: '0', flexShrink: '1', flexBasis: 'auto',
      alignItems: 'normal', alignSelf: 'auto', alignContent: 'normal', justifyContent: 'normal',
      justifyItems: 'legacy', justifySelf: 'auto', rowGap: 'normal', columnGap: 'normal', order: '0',
      clipPath: 'none', maskImage: 'none', maskSize: 'auto', maskPosition: '0% 0%', maskRepeat: 'repeat',
      maskMode: 'match-source', maskOrigin: 'border-box', maskClip: 'border-box', maskComposite: 'add',
      transform: 'none', transformStyle: 'flat', translate: 'none', rotate: 'none', scale: 'none',
      perspective: 'none', backfaceVisibility: 'visible', filter: 'none', backdropFilter: 'none',
      mixBlendMode: 'normal', backgroundBlendMode: 'normal', isolation: 'auto',
      gridTemplateAreas: 'none', gridTemplateRows: 'none', gridTemplateColumns: 'none', gridColumnStart: 'auto', gridColumnEnd: 'auto',
      gridRowStart: 'auto', gridRowEnd: 'auto'
    };

    var nonInherited = Object.keys(defaults).filter(function(key) { return inherited.indexOf(key) < 0; });
    var computedKeys = inherited.concat(nonInherited, ['margin', 'padding', 'border', 'borderTop',
      'borderRight', 'borderBottom', 'borderLeft', 'borderColor', 'textDecoration', 'gap', 'gridArea', 'gridColumn',
      'gridRow', 'gridAutoFlow', 'gridTemplateAreas']);

    function placeholderKind(reason) {
      return /^(inline SVG|canvas|iframe|video|custom element|shadow host)$/.test(reason);
    }

    function describe(reason, count) {
      var plural = count !== 1;
      function sentence(noun, action) {
        return count + ' ' + noun + (plural ? 's were ' : ' was ') + action + '.';
      }
      if (reason === 'canvas picture') {
        return count + (plural ? ' live canvases shown as still pictures of their pixels at capture.' :
          ' live canvas shown as a still picture of its pixels at capture.');
      }
      if (/^canvas: /.test(reason)) {
        return count + (plural ? ' canvases shown as placeholders' : ' canvas shown as a placeholder') +
          ' because ' + reason.slice(8) + '.';
      }
      if (placeholderKind(reason)) {
        return count + ' ' + reason + (plural ? 's shown as placeholders.' : ' shown as a placeholder.');
      }
      if (reason === 'token') return sentence('unsafe or unresolved design token', 'omitted');
      if (reason === 'long token') return sentence('design token value', 'over the 400-character limit and omitted');
      if (reason === 'rest') return 'Captured underlying styles at rest with animation and transition effects temporarily detached.';
      if (reason === 'fixed sizes') return 'Sizes were captured as fixed pixels.';
      if (reason === 'matrix') return sentence('transform', 'captured as a computed matrix because the authored value could not be resolved safely');
      if (reason === 'container') return count + (plural ? ' rules inside container queries were' :
        ' rule inside a container query was') + ' not checked against this element.';
      if (reason === 'uncertain cascade') return sentence('competing selector result', 'omitted because specificity could not be verified');
      if (reason === 'unreadable selector') return sentence('selector', 'not readable');
      if (reason === 'unresolved image') return sentence('image', 'left unresolved because its URL was missing or unsupported');
      if (reason === 'pseudo') return 'Generated content from ' + count +
        (plural ? ' pseudo-elements' : ' pseudo-element') + ' was omitted.';
      return sentence(reason, 'omitted from the snapshot');
    }

    // Leave a quarter of the 512 KiB board limit for edits. Each picture
    // counts twice, in the board and in its baseline.
    var PICTURE_ROOM = 384 * 1024, MAX_CANVAS_PIXELS = 16 * 1024 * 1024;
    var UNREADABLE_CANVAS = 'the browser could not read the pixels';
    var NO_ROOM = 'the pictures would take the snapshot over 384 KiB';

    // Read a canvas as it is now: {src}, or {why} there is no true picture.
    // Never ask the page's canvas for a context: that would create one.
    function canvasPicture(canvas) {
      var width = canvas.width, height = canvas.height, src, data;
      if (!width || !height) return { why: 'the drawing size is zero' };
      if (width * height > MAX_CANVAS_PIXELS) return { why: 'the drawing is over 16 megapixels' };
      try {
        src = canvas.toDataURL('image/png');
        if (typeof src !== 'string' || !/^data:image\/png;base64,/.test(src)) return { why: UNREADABLE_CANVAS };
        if (src.length * 2 > PICTURE_ROOM) return { why: NO_ROOM };
        if (!policy.image(src)) return { why: UNREADABLE_CANVAS };
        var copy = document.createElement('canvas');
        copy.width = width;
        copy.height = height;
        var ctx = copy.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(canvas, 0, 0);
        data = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
      } catch (error) {
        return { why: error && error.name === 'SecurityError' ?
          'the browser blocks reading pixels that came from another site' : UNREADABLE_CANVAS };
      }
      // WebGL clears its buffer once a frame is shown, to transparent or, for
      // an opaque context, to black. Either would pass for a real picture.
      if ((data[0] === 0 || data[0] === 0xff000000) && data.every(function(pixel) { return pixel === data[0]; })) {
        return { why: 'the canvas is blank, or WebGL had already cleared it' };
      }
      return { src: src };
    }

    // getComputedStyle reports line-height in pixels. A unitless one keeps
    // following the font size, on the page and so on the board.
    function lineHeight(css, map) {
      var value = map && map.get('line-height');
      return value && value.unit === 'number' ? String(value.value) : css.lineHeight;
    }

    function styles(css, parent, note, prov, line) {
      var values = {};
      inherited.forEach(function(k) {
        if (css[k] && (!parent || css[k] !== parent.css[k])) values[k] = css[k];
      });
      if (parent && line === parent.lineHeight) delete values.lineHeight;
      else if (line) values.lineHeight = line;
      nonInherited.forEach(function(k) {
        // Outer margins belong to the host in the surrounding page layout.
        if (!parent && /^margin/.test(k)) return;
        if (css[k] && css[k] !== defaults[k]) values[k] = css[k];
      });
      ['Top', 'Bottom', 'Right', 'Left'].forEach(function(side) {
        var key = 'border' + side;
        if (css[key + 'Style'] && css[key + 'Style'] !== 'none') values[key] = css[key];
      });
      if (css.textDecorationLine && css.textDecorationLine !== 'none') values.textDecoration = css.textDecorationLine;
      if (css.backgroundImage && css.backgroundImage !== 'none') {
        if (board.sanitizeStyle({ backgroundImage: css.backgroundImage }).dropped.length) note('background image');
        else values.backgroundImage = css.backgroundImage;
      }
      if (css.transitionDuration && css.transitionDuration !== '0s' && css.transition) values.transition = css.transition;
      var clean = board.sanitizeStyle(values);
      clean.dropped.forEach(function(k) { note(k + ' declaration'); });
      // Preserve omitted values as evidence only. Never fix inherited values
      // on the child, which would prevent subsequent parent edits cascading.
      var missing = {};
      computedKeys.forEach(function(k) {
        if (!clean.style[k] && css[k]) missing[k] = css[k];
      });
      prov.computed = board.sanitizeStyle(missing).style;
      return clean.style;
    }

    function customNames(style, names) {
      for (var i = 0; i < style.length; i++) {
        if (style[i].indexOf('--') === 0) names.add(style[i]);
      }
    }

    function omit(style, computed, key) {
      if (style[key]) computed[key] = style[key];
      delete style[key];
    }

    // CSSOM returns used pixels for every offset of an absolute box, also for
    // the auto side and for percentages. Kept, a used top overrides the
    // page's bottom: 0 and the box stays put when its container grows.
    function offsets(map, css, style, parent, computed) {
      if (css.position !== 'absolute') return;
      ['left','right','top','bottom'].forEach(function(side) {
        var value = String(map.get(side));
        if (!parent || value === 'auto') omit(style, computed, side);
        else if (/^-?\d+(?:\.\d+)?%$/.test(value)) style[side] = value;
      });
      // The root loses its containing block when taken off the page.
      if (!parent) {
        omit(style, computed, 'position');
        style.position = 'relative';
      }
    }

    // getComputedStyle gives used pixels. Consult Typed OM once to decide
    // which of those sizes the captured layout can reproduce on its own.
    function frameSizes(element, map, css, style, parent, computed, componentWidth) {
      var absolute = css.position === 'absolute';
      var outer = !parent && element.parentElement && getComputedStyle(element.parentElement).display;
      var stretched = !parent && (absolute || /(^|[- ])(flex|grid)$/.test(outer));
      var floated = css.cssFloat && css.cssFloat !== 'none';
      var fillsFrame = !stretched && !floated && /^(block|flow-root|flex|grid|list-item)$/.test(css.display);
      // The board uses a column. A basis that sized the root across a
      // page row would now fix its height, even after dropping height.
      if (!parent) ['flexBasis','flexGrow','flexShrink'].forEach(function(key) { omit(style, computed, key); });
      // Inline boxes may report auto even in CSSOM. The board makes the
      // root a flex item, so give it the corresponding CSS width.
      if (!parent && !fillsFrame && !style.width) {
        var pixels = componentWidth;
        if (style.boxSizing !== 'border-box') {
          ['paddingLeft','paddingRight','borderLeftWidth','borderRightWidth'].forEach(function(key) {
            pixels -= parseFloat(css[key]) || 0;
          });
        }
        style.width = Math.max(0, pixels) + 'px';
      }
      ['width','height'].forEach(function(key) {
        var value = String(map.get(key)), width = key === 'width';
        if (!parent && width && !fillsFrame) return;
        if (value === 'auto') {
          if (parent && absolute && !(width ? style.left && style.right : style.top && style.bottom)) return;
          if (stretched && !width && style.height) style.minHeight = style.height;
          omit(style, computed, key);
        } else if (/^(fit|min|max)-content$/.test(value) ||
            (parent && /^\d+(?:\.\d+)?%$/.test(value) && (width || /^\d+(?:\.\d+)?(?:px|%)$/.test(parent.style.height)))) {
          var patch = {};
          patch[key] = value;
          Object.assign(style, board.sanitizeStyle(patch).style);
        }
      });
    }

    // Only enumerate computed properties on the root. For descendants the
    // readable cascade tells us which names may have changed. An opaque
    // sheet removes that shortcut.
    function captureTokens(element, css, parent, prov, names, incomplete, note) {
      customNames(element.style, names);
      if (!parent || incomplete) customNames(css, names);
      var inherited = parent && parent.tokens;
      if (!names.size) return inherited;
      var scope = Object.create(inherited);
      names.forEach(function(name) {
        var value = css.getPropertyValue(name).trim();
        if (inherited && inherited[name] === value) return;
        if (!policy.tokenName(name) || !policy.tokenValue(value)) {
          note(value.length > 400 ? 'long token' : 'token');
          if (!inherited || !inherited[name]) return;
          // An unusable override must still block the parent's definition.
          value = null;
        }
        scope[name] = value;
        if (!prov.tokens) prov.tokens = {};
        prov.tokens[name] = value;
      });
      return scope;
    }

    // Rank each matching selector separately. An unmatched ID in a
    // selector list must not raise the specificity of the matching branch.
    function contributingRules(element, style, prov, rules, note, ruleIndex, incomplete, names, scope) {
      // A captured shorthand is a serialization of the winning longhands.
      // Scoring it separately would keep a completely overridden reset.
      var properties = new Set();
      var keys = scope ? policy.styleKeys : Object.keys(style).concat(Object.keys(prov.computed));
      keys.forEach(function(key) {
        var name = key.replace(/[A-Z]/g, function(c) { return '-' + c.toLowerCase(); });
        (host.longhands[name] || [name]).forEach(function(p) { properties.add(p); });
      });
      var winners = Object.create(null), uncertain = new Set(), conditional = new Set();
      function consider(ctx, selector) {
        var spec = ctx && host.specificity(selector);
        properties.forEach(function(p) {
          var decl = host.declaration(ctx ? ctx.rule : element, p);
          if (!decl) return;
          var candidate = { ctx: ctx, decl: decl, spec: spec, inline: !ctx, important: decl.important,
            layers: ctx && ctx.layers, order: ctx && ctx.order };
          // Inspect's specificity counter approximates functional and
          // escaped selectors. Do not break a tie on that approximation.
          candidate.complex = ctx && (ctx.parentSelector || /[\\(]/.test(selector));
          var previous = winners[p];
          if (previous && previous.ctx !== ctx && !previous.inline && (previous.complex || candidate.complex)) {
            uncertain.add(p);
          }
          if (host.wins(candidate, previous)) winners[p] = candidate;
        });
      }
      // State evidence is a separate cascade. Ignore inline and base values.
      if (!scope) consider(null);
      rules.forEach(function(ctx) {
        if (scope ? !host.ruleInScope(ctx, scope) : !ctx.conditionsActive) return;
        host.splitSelectors(ctx.resolvedSelector).forEach(function(part) {
          var selector = scope ? host.selectorForScope(part.trim(), scope) : part.trim();
          if (!selector) return;
          var matches;
          try { matches = element.matches(selector); }
          catch (e) { incomplete = true; note('unreadable selector'); return; }
          if (!matches) return;
          if (!scope) ctx.tokenNames.forEach(function(name) { names.add(name); });
          if (!scope && ctx.inContainer) {
            properties.forEach(function(p) {
              if (host.declaration(ctx.rule, p)) conditional.add(p);
            });
          } else consider(ctx, part.trim());
        });
      });
      var used = new Set();
      properties.forEach(function(p) {
        if (uncertain.has(p)) note('uncertain cascade');
        else if (winners[p]) used.add(winners[p].ctx);
      });
      var indices = rules.filter(function(ctx) { return used.has(ctx); }).map(ruleIndex);
      var sources = prov[scope ? 'scopeSources' : 'sources'] = {};
      keys.forEach(function(key) {
        var name = key.replace(/[A-Z]/g, function(c) { return '-' + c.toLowerCase(); });
        var parts = host.longhands[name] || [name], first = winners[parts[0]];
        if (parts.some(function(p) { return uncertain.has(p); })) sources[name] = 'uncertain specificity';
        else if (!first || !parts.every(function(p) { return winners[p] && winners[p].ctx === first.ctx; })) {
          if (parts.some(function(p) { return winners[p]; })) sources[name] = 'mixed or incomplete longhand sources';
        } else if (incomplete || parts.some(function(p) { return conditional.has(p); })) sources[name] = 'incomplete cascade';
        else if (scope) {
          var value = first.ctx.rule.style.getPropertyValue(name).trim();
          sources[name] = value ? { value: value, rule: ruleIndex(first.ctx) } : 'cannot isolate shorthand value';
        } else {
          sources[name] = first.ctx ? ruleIndex(first.ctx) : 'inline';
          var raw = first.decl.value;
          // A token in one longhand cannot stand for the whole shorthand.
          var declaration = (first.ctx ? first.ctx.rule : element).style;
          var token = policy.tokenRef(declaration.getPropertyValue(name).trim());
          if (policy.tokenName(token)) {
            if (!prov.declaredTokens) prov.declaredTokens = {};
            prov.declaredTokens[name] = token;
          }
          // Computed grid sizes lose repeat() and include implicit tracks.
          if (!first.decl.via && !/\b(var|env|attr)\(/i.test(raw) &&
              (/^(transform|translate|rotate|scale)$/.test(name) ||
               (/^grid-template-(columns|rows)$/.test(name) && host.css.parseTrackList(raw)))) {
            var patch = {};
            patch[key] = raw;
            if (!board.sanitizeStyle(patch).dropped.length) style[key] = raw;
          }
        }
      });
      if (/^matrix(3d)?\(/.test(style.transform || '') &&
          (!winners.transform || sources.transform === 'incomplete cascade' || uncertain.has('transform') ||
           winners.transform.decl.value !== style.transform)) note('matrix');
      return indices;
    }

    function capture(el, source, progress, focus, inspect) {
      var notes = Object.create(null), count = 0, pending = [], matched = new Map();
      var pictures = [], unfinished = new Set(), animations = [], markup = new Set();
      var api = window.__devtool_provenance;
      function recordMarkup(element, prov) {
        if (!api) return;
        markup.add(prov);
        pending.push(Promise.resolve().then(function() {
          return api.forElement(element);
        }).then(function(result) {
          if (markup.delete(prov)) prov.markup = result;
        }, function(error) {
          if (markup.delete(prov)) prov.markupOmission = error.message || 'Template lookup failed';
        }));
      }
      function captureAnimation(element, node, css) {
        var name = css.animationName;
        if (!name || name === 'none') return;
        function omit(reason) {
          node.animationOmission = reason;
          note('animation (' + JSON.stringify(reason) + ')');
        }
        if (name.indexOf(',') >= 0) return omit('multiple animations on one node');
        var timing = {};
        ['Name','Duration','Delay','TimingFunction','IterationCount','Direction','FillMode','PlayState','Composition'].forEach(function(key) {
          var prop = 'animation' + key;
          if (css[prop]) timing[prop] = css[prop];
        });
        // Only keep timing as provenance until the definition is verified.
        var clean = board.sanitizeStyle(timing);
        Object.assign(meta.provenance[node.id].computed, clean.style);
        animations.push(host.load('keyframes').then(function(api) {
          if (getComputedStyle(element).animationName !== name) return omit('animation changed during capture');
          var frames = api.snapshot(element,name);
          var error = board.frameError(frames);
          if (error) return omit(error);
          if (clean.dropped.length) return omit('unsupported animation timing');
          node.keyframes = frames;
          Object.assign(node.style,timing);
        }).catch(function(error) { omit(error.message); }));
      }
      var meta = { viewportWidth: window.innerWidth, provenance: {}, rules: [], unresolved: [] };
      if (inspect) {
        if (inspect.scope !== 'inline') meta.inspectScope = inspect.scope;
        if (inspect.element) meta.inspectTarget = { selector: host.safeGenerateSelector(inspect.element) };
        meta.attachedEdits = inspect.attached;
      }
      var target = place.componentTarget(el, 'replace');
      function note(reason) { notes[reason] = (notes[reason] || 0) + 1; }
      function checkTarget() {
        if (!target || !place.samePath(target) || place.resolve(target) !== el) {
          throw new Error('Cannot identify this component uniquely. It moved, changed or matches another item.');
        }
        if (window.innerWidth !== meta.viewportWidth) throw new Error('The window width changed. Start Redesign again.');
      }
      function unsupported(element) {
        if (element.shadowRoot || place.closedHost(element)) return 'shadow host';
        if (element.localName.indexOf('-') >= 0) return 'custom element';
        if (element.localName === 'svg') return 'inline SVG';
        if (/^(canvas|iframe|video)$/.test(element.localName)) return element.localName;
        if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
            !(policy.tag.test(element.localName) || element.localName === 'img')) {
          // The name is page markup and reaches the AI in the summary: quote it.
          return JSON.stringify(element.localName.slice(0, 40)) + ' element';
        }
        return '';
      }
      var reason = unsupported(el);
      if (reason) throw new Error('Cannot redesign a ' + reason + '. Select an ordinary light DOM component.');
      checkTarget();
      var rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) throw new Error('The component has no measurable box.');

      target.width = Math.round(rect.width);
      target.name = el.localName;
      var scan = host.scanUtilities();
      meta.unreadableSheets = scan.unreadable;
      scan.rules.forEach(function(ctx) {
        ctx.tokenNames = new Set();
        customNames(ctx.rule.style, ctx.tokenNames);
        if (!ctx.conditionsActive || !ctx.inContainer) return;
        try {
          if (!el.closest(ctx.resolvedSelector) && !el.querySelector(ctx.resolvedSelector)) return;
        } catch (error) { /* Invalid selectors cannot rule out a match. */ }
        note('container');
      });
      var locate = source && source.batch(false, null, null, scan).locationFor;

      function ruleIndex(ctx) {
        if (matched.has(ctx)) return matched.get(ctx);
        var rule = { selector: ctx.resolvedSelector, conditions: ctx.conditionText, source: 'unmapped' };
        if (!locate) rule.reason = 'source mapping unavailable';
        var index = meta.rules.push(rule) - 1;
        matched.set(ctx, index);
        if (locate) {
          unfinished.add(rule);
          pending.push(Promise.resolve().then(function() { return locate(ctx); }).catch(function(error) {
            return { reason: error && error.message || 'source mapping failed' };
          }).then(function(hit) {
            if (!unfinished.delete(rule)) return;
            if (hit && hit.file && hit.line) {
              rule.source = hit.file;
              rule.line = hit.line;
              rule.column = hit.column;
              if (hit.selector) rule.originalSelector = hit.selector;
              if (hit.nestedLine) rule.nestedLine = hit.nestedLine;
              if (hit.kind === 'module') rule.module = true;
            } else if (hit && hit.kind === 'directive') {
              rule.reason = 'the source map points to a Tailwind directive';
            } else rule.reason = hit && hit.reason || source.noMap || 'no source location';
            if (progress) progress(ruleCount - unfinished.size, ruleCount);
          }));
        }
        return index;
      }

      // Board text nodes render as spans. A span around formatting
      // whitespace would become an extra grid/flex item or line box.
      function discardedSpace(text, css) {
        if (/[^ \t\r\n\f]/.test(text.nodeValue)) return false;
        if (/(^|[- ])(flex|grid)$/.test(css.display)) return true;
        if (!/^(block|flow-root|list-item)$/.test(css.display) ||
            !/^(normal|nowrap)?$/.test(css.whiteSpace || '')) return false;
        function boundary(side) {
          var n = text[side];
          while (n && n.nodeType === 8) n = n[side];
          return !n || (n.nodeType === 1 && /^(block|flow-root|grid|flex|table|list-item)$/.test(getComputedStyle(n).display));
        }
        return boundary('previousSibling') || boundary('nextSibling');
      }

      function canvasPlaceholder(entry, why) {
        entry.reason = 'canvas (' + why + ') kept in the original';
        note('canvas: ' + why);
      }
      // Without its pictures the component still has to fit, so a picture
      // never makes Redesign refuse a component that it could open.
      function placePictures(doc) {
        if (!pictures.length) return;
        var size = new Blob([JSON.stringify(doc)]).size;
        pictures.forEach(function(item) {
          var cost = 2 * (item.src.length + 20);
          if (size + cost > PICTURE_ROOM) return canvasPlaceholder(item.entry, NO_ROOM);
          size += cost;
          item.node.snapshotSrc = item.src;
          item.entry.reason = 'canvas, shown as its pixels at capture, kept in the original';
          note('canvas picture');
        });
      }

      var sizeFrames = [];
      function visit(element, parent, depth) {
        if (element.nodeType !== 1 && element.nodeType !== 3) return null;
        if (element.nodeType === 1) {
          var skip = unsupported(element);
          if (skip) {
            if (!placeholderKind(skip)) { note(skip); return null; }
            var box = element.getBoundingClientRect();
            if (!box.width || !box.height || getComputedStyle(element).display === 'none') return null;
            if (skip !== 'canvas') note(skip);
          }
        }
        if (element.nodeType === 3 && discardedSpace(element, parent.css)) return null;
        if (++count > policy.maxNodes) throw new Error('The snapshot exceeds ' + policy.maxNodes + ' nodes.');
        if (depth > policy.maxDepth) throw new Error('The snapshot exceeds ' + policy.maxDepth + ' levels.');
        var n = { id: 's' + count, style: {} };
        if (element.nodeType === 3) {
          n.kind = 'text';
          n.inline = true;
          n.text = element.nodeValue;
          meta.provenance[n.id] = { selector: parent.selector, childIndex:
            Array.prototype.indexOf.call(element.parentNode.childNodes, element), classes: [], rules: [] };
        } else {
          var css = getComputedStyle(element), incomplete = false;
          var map = element.computedStyleMap && element.computedStyleMap(), line = lineHeight(css, map);
          if (!map) note('fixed sizes');
          ['::before', '::after'].forEach(function(pseudo) {
            var content = getComputedStyle(element, pseudo).content;
            if (content && content !== 'none' && content !== 'normal') {
              incomplete = true;
              note('pseudo');
            }
          });
          var path = host.safeGenerateSelector(element);
          if (!path) throw new Error('Cannot record a selector for ' + element.localName + '.');
          var prov = meta.provenance[n.id] = { selector: path, classes: Array.prototype.slice.call(element.classList), rules: [] };
          if (!skip && focus && focus.element === element) focus.id = n.id;
          if (inspect && inspect.element === element) meta.inspectTarget.id = n.id;
          n.staticNode = true;
          n.style = styles(css, parent, note, prov, line);
          var names = new Set();
          if (!skip) {
            recordMarkup(element, prov);
            captureAnimation(element, n, css);
            prov.rules = contributingRules(element, n.style, prov, scan.rules, note, ruleIndex,
              scan.unreadable || notes['unreadable selector'], names);
            if (inspect && inspect.element === element && /(^| · ):|^@/.test(meta.inspectScope)) {
              if (scan.unreadable) prov.scopeUncertainty = 'unreadable stylesheets';
              else {
                var indices = contributingRules(element, n.style, prov, scan.rules, note, ruleIndex, false, names, meta.inspectScope);
                indices.forEach(function(i) { if (prov.rules.indexOf(i) < 0) prov.rules.push(i); });
              }
            }
          }
          if (map) offsets(map, css, n.style, parent, prov.computed);
          var tokens = captureTokens(element, css, parent, prov, names,
            scan.unreadable || notes['unreadable selector'] || skip, note);
          if (skip) {
            n.kind = 'image';
            n.text = element.getAttribute('aria-label') || element.getAttribute('title') || skip;
            // Replaced inline elements take dimensions. An empty div needs inline-block.
            if (!css.display || css.display === 'inline') n.style.display = 'inline-block';
            if (!n.style.width) n.style.width = (element.offsetWidth || box.width) + 'px';
            if (!n.style.height) n.style.height = (element.offsetHeight || box.height) + 'px';
            var entry = { id: n.id, reason: skip + ' kept in the original' };
            meta.unresolved.push(entry);
            if (skip === 'canvas') {
              var picture = canvasPicture(element);
              if (picture.src) pictures.push({ node: n, entry: entry, src: picture.src });
              else canvasPlaceholder(entry, picture.why);
            }
          } else if (element.localName === 'img') {
            n.kind = 'image';
            n.text = element.alt;
            var src = policy.image(element.currentSrc || (element.getAttribute('src') && element.src));
            if (src) n.snapshotSrc = src;
            else {
              meta.unresolved.push({ id: n.id, reason: 'Missing or unsupported image URL' });
              note('unresolved image');
            }
          } else {
            n.kind = 'frame';
            n.tag = n.name = element.localName;
            var attrs = Object.create(null);
            Array.prototype.forEach.call(element.attributes, function(a) { attrs[a.name] = a.value; });
            n.attrs = policy.attrs(attrs);
            n.children = [];
            var context = { css: css, lineHeight: line, style: n.style, selector: path, tokens: tokens };
            // Omissions are known only after visiting the children. Resolve
            // sizes parent first so a percentage sees the emitted height.
            if (map && n.tag !== 'button') {
              sizeFrames.push(function() {
                if (!incomplete) frameSizes(element, map, css, n.style, parent, prov.computed, meta.componentWidth);
              });
            }
            Array.prototype.forEach.call(element.childNodes, function(child) {
              var c = visit(child, context, depth + 1);
              if (c) n.children.push(c);
              else if (child.nodeType === 1) incomplete = true;
            });
          }
        }
        if (n.text && n.text.length > policy.maxText) throw new Error('A text or alt value exceeds ' + policy.maxText + ' characters.');
        return n;
      }

      // Pausing freezes an arbitrary sample. Remove the effects only
      // during the synchronous walk, without cancelling or seeking them.
      var detached = [], doc;
      try {
        if (el.getAnimations) el.getAnimations({ subtree: true }).forEach(function(animation) {
          var effect = animation.effect;
          if (!effect || !effect.target) return;
          detached.push({ effect: effect, target: effect.target });
          effect.target = null;
          note('rest');
        });
        // Compare layout boxes at rest. A transform changes the painted
        // rectangle but not the width the component responds to.
        var layoutWidth = el.offsetWidth;
        meta.componentWidth = layoutWidth && Math.abs(layoutWidth - rect.width) > 1 ? layoutWidth : rect.width;
        meta.componentHeight = el.offsetHeight || rect.height;
        var root = visit(el, null, 0);
        sizeFrames.forEach(function(apply) { apply(); });
        sizeFrames.length = 0;
        doc = board.create({ name: 'Redesign ' + el.localName, fidelity: 'hifi', root: root });
      } finally {
        detached.forEach(function(item) { item.effect.target = item.target; });
      }
      doc.target = target;
      doc.redesign = meta;
      meta.baseline = doc.root;
      var ruleCount = unfinished.size, timer, mapped = Promise.all(pending);
      if (pending.length) {
        if (progress && ruleCount) progress(0, ruleCount);
        mapped = Promise.race([mapped, new Promise(function(resolve) {
          timer = window.setTimeout(function() {
            unfinished.forEach(function(rule) { rule.source = 'unmapped: did not finish within 15s'; });
            unfinished.clear();
            markup.forEach(function(prov) { prov.markupOmission = 'Template lookup did not finish within 15s'; });
            markup.clear();
            resolve();
          }, 15000);
        })]);
      }
      return Promise.all([mapped, place.seal(target.fingerprint), Promise.all(animations)]).then(function(results) {
        window.clearTimeout(timer);
        checkTarget();
        target.fingerprint = results[1];
        placePictures(doc);
        var skipped = Object.keys(notes).map(function(k) { return describe(k, notes[k]); });
        meta.summary = 'Captured at a ' + meta.viewportWidth + 'px window. Component width at capture was ' + meta.componentWidth + 'px.' +
          (meta.componentWidth !== rect.width ? ' Painted width after transform: ' + rect.width + 'px.' : '') +
          (skipped.length ? ' ' + skipped.join(' ') : '') +
          (meta.unreadableSheets ? ' Unreadable stylesheets: ' + meta.unreadableSheets + '. The design token list may be incomplete.' : '') +
          (meta.rules.some(function(r) { return !r.line; }) ? ' Some rule sources are unmapped.' : '');
        var result = board.normalize(doc);
        if (new Blob([JSON.stringify(result)]).size > 512 * 1024) {
          throw new Error('The snapshot including its baseline exceeds 512 KiB. Select a smaller component.');
        }
        return result;
      });
    }
    return { capture: capture };
  });
})();
