// A separate host per opening. Inspect's lazy controls share their parsers
// and gestures, never its live selection, rule writer or pending changes.
window.__devtool_style_editor_ext_register('board-tools', function(host) {
  'use strict';
  var ui = host.ui;
  function camel(p) { return p.replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); }); }
  function field(parent, label, value) {
    var row = parent.appendChild(document.createElement('label'));
    row.appendChild(ui.caption(label));
    return row.appendChild(ui.field({ label: label, text: true, value: value || '' })).input;
  }
  function actions(parent) {
    var row = parent.appendChild(document.createElement('div'));
    row.className = 'row';
    return row;
  }
  function button(parent, text, fn) {
    var b = parent.appendChild(ui.button(text, fn));
    b.className = 'chip';
    return b;
  }

  // Paint containment makes the frame-local layer the containing block
  // for fixed handles. The frame and stage do the scaling and clipping.
  function canvasSpace(frame) {
    var root = frame.querySelector('[data-board-overlays]');
    if (!root) {
      root = frame.appendChild(document.createElement('div'));
      root.dataset.boardOverlays = '';
    }
    var scale = frame.agbScale || 1;
    function point(event) {
      var origin = root.getBoundingClientRect();
      return [(event.clientX - origin.left) / scale, (event.clientY - origin.top) / scale];
    }
    function rect(target) {
      var r = target.getBoundingClientRect(), origin = root.getBoundingClientRect();
      return { left:(r.left-origin.left)/scale, top:(r.top-origin.top)/scale,
        right:(r.right-origin.left)/scale, bottom:(r.bottom-origin.top)/scale,
        width:r.width/scale, height:r.height/scale };
    }
    // A captured grid can have fixed pixel tracks wider than the frame.
    // Crop the painted boxes, keeping labels centred on the visible part
    // and leaving the actual tracks and drag distances unchanged.
    function crop(overlay, target) {
      var bounds = rect(target), width = root.clientWidth, height = root.clientHeight;
      var nodes = [overlay].concat(Array.prototype.slice.call(overlay.children));
      var boxes = nodes.map(function(node) {
        var r = rect(node);
        return { node:node, left:Math.max(0,bounds.left,r.left), top:Math.max(0,bounds.top,r.top),
          right:Math.min(width,bounds.right,r.right), bottom:Math.min(height,bounds.bottom,r.bottom) };
      });
      boxes.forEach(function(b) {
        if (b.right <= b.left || b.bottom <= b.top) return b.node.remove();
        var s = b.node.style;
        s.boxSizing = 'border-box';
        s.position = 'fixed';
        s.left = b.left + 'px';
        s.top = b.top + 'px';
        s.width = (b.right-b.left) + 'px';
        s.height = (b.bottom-b.top) + 'px';
        s.overflow = 'hidden';
      });
    }
    return { root:root, wrapper:frame.parentNode, point:point, rect:rect, crop:crop };
  }

  function visualHost(kit, adapter, panel, keyframes) {
    var el = kit.element, canvas = canvasSpace(kit.frame);
    function source(target, prop) {
      var node = kit.nodeFor(target);
      var value = node && kit.read(node)[camel(prop)];
      return { value: value || '', none: !value };
    }
    function read(target, prop) {
      var value = source(target, prop).value;
      if (value) return value;
      var css = getComputedStyle(target).getPropertyValue(prop);
      return css || (/^(box-shadow|text-shadow|clip-path|filter|backdrop-filter|background-image|grid-template-(areas|rows|columns))$/.test(prop) ? 'none' : '');
    }
    function emit(target, prop, model, value, opts) {
      if (!kit.nodeFor(target)) return { ok:false, notice:'The board target changed. Reopen this tool.' };
      var reason = adapter.check(prop, value);
      if (reason) return { ok:false, notice:reason };
      var parsed = opts.parse(value);
      if (!parsed || !opts.equals(model, parsed)) return { ok:false, notice:'The CSS could not round-trip. Edit it as text.' };
      return { ok:true, parsed:parsed, sourceValue:value };
    }
    function open(target, prop, opts) {
      var value = read(target, prop) || opts.initial || '';
      var parsed = opts.parse(value);
      if (!parsed) return { ok:false, reason:'unparseable', notice:'Cannot parse ' + prop + '. Edit the CSS as text.' };
      var result = emit(target, prop, parsed, opts.serialise(parsed), opts);
      result.sourceValue = value;
      result.parsed = parsed;
      return result;
    }
    // Finish the control's pointer cleanup before commit replaces the frame.
    function submit(edits) {
      if (!kit.resolve()) return false;
      Promise.resolve().then(function() { adapter.batch(edits); });
      return true;
    }
    function change(prop, value, target) { return submit([{ property:prop, value:value, target:target }]); }
    function dragStrip(target, initial) {
      var value = canvas.root.appendChild(document.createElement('output'));
      var r = canvas.rect(target);
      value.dataset.boardDragStrip = '';
      value.textContent = initial;
      value.style.cssText = 'position:absolute;box-sizing:border-box;padding:6px;background:#172033;color:white;' +
        'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;z-index:2147483646';
      value.style.top = Math.max(0,r.top) + 'px';
      value.style.left = Math.max(0,r.left) + 'px';
      value.style.maxWidth = Math.max(0,Math.min(r.right,canvas.root.clientWidth)-Math.max(0,r.left)) + 'px';
      return { value:value, update:function(v) { value.textContent = v; }, end:function() { value.remove(); } };
    }
    var grid = Object.assign({}, host.grid, {
      source:read, openGuard:open, emitGuard:emit, commit:change,
      menu:function(close) { kit.watch(close); }, panel:function() {},
      locked:function(target) { return !kit.nodeFor(target); },
      assign:function(children, values) {
        return submit(children.map(function(child, i) { return { target:child, property:'grid-area', value:values[i] }; }));
      }
    });
    return {
      parseColor:host.parseColor, formatColor:host.formatColor,
      rgbToHsl:host.rgbToHsl, hslToRgb:host.hslToRgb, encodeColor:host.encodeColor,
      scopeLabel:function() { return 'inline'; },
      resolved:adapter.resolved, preview:function(prop, value) { adapter.preview(prop, value); },
      warn:kit.warn, ui:ui, css:host.css, TOKENS:host.TOKENS, SE_Z:host.SE_Z, groups:host.groups, segments:host.segments,
      canvas:canvas, overlayRoot:canvas.root, overlayZ:host.SE_Z.overlay, grid:grid, dragStrip:dragStrip,
      panel:function() { return panel; }, selectedElement:function() { return el; },
      selection:function() { return [el]; },
      safeGenerateSelector:function(target) { return target.localName + ' ' + target.getAttribute('data-b'); },
      watchMenu:kit.watch,
      placeMenu:function(anchor, pop) {
        pop.style.position = 'relative';
        pop.style.width = '100%';
        pop.style.maxHeight = 'none';
      },
      change:function(prop) { return adapter.read(prop) ? {current:adapter.read(prop)} : null; },
      readValue:read, authored:source, authoredSourceFor:source, openGuard:open, emitGuard:emit,
      commitProperties:function(prop, edits) { return submit(edits); },
      nodeFor:kit.nodeFor,
      commitPerspective:function(parent) { return change('perspective','800px',parent); },
      commitIsolation:function(parent, value) { return change('isolation',value,parent); },
      boardMotion:function() {
        var node = kit.resolve();
        return { names:node && node.keyframes ? ['none',node.keyframes.name] : ['none'], reduced:false };
      },
      canGroupMask:function() { return !!kit.resolve(); },
      openKeyframes:keyframes, commit:change
    };
  }

  function imageEditor(panel, prop, kit, adapter, bound, raw) {
    var mask = prop === 'mask-image' && host.bindExtension('clip',bound).mask;
    var value = adapter.read(prop) || 'none';
    var model = host.css.parseBackgroundImage(value);
    if (!model) return panel.appendChild(ui.caption('Cannot separate the image layers. Edit the CSS as text.'));
    var layers = model.layers;
    if (mask) mask.load(layers);
    function save(next) {
      var result = mask ? mask.edits(next) : { edits:[] };
      if (result.error) return kit.warn(result.error);
      var out = host.css.serialiseBackgroundImage(next);
      var parsed = host.css.parseBackgroundImage(out);
      if (!parsed || host.css.serialiseBackgroundImage(parsed) !== out) return kit.warn('Cannot preserve these gradient layers. Edit the CSS as text.');
      result.edits.push({property:prop,value:out});
      adapter.batch(result.edits);
    }
    var addLayer = actions(panel);
    var upload = button(addLayer,'Upload layer',function() {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/gif,image/webp';
      input.onchange = function() {
        if (!input.files.length || !kit.resolve()) return;
        kit.upload(input.files[0],function(path) {
          if (!upload.isConnected || !kit.resolve()) throw new Error('The selection changed during upload. Reopen the image editor.');
          var add = host.css.parseBackgroundImage('url("' + path + '")');
          save(layers.concat(add.layers));
        }).catch(function(error) { kit.warn(error.message); });
      };
      input.click();
    });
    ['Linear','Radial'].forEach(function(type) {
      button(addLayer,type + ' gradient',function() {
        var add = host.css.parseBackgroundImage(type.toLowerCase() + '-gradient(black, transparent)');
        save(layers.concat(add.layers));
      });
    });
    layers.forEach(function(layer, i) {
      var card = panel.appendChild(ui.layerCard({title:'Layer ' + (i + 1), remove:function() {
        save(layers.filter(function(_, index) { return index !== i; }));
      }})).body;
      function replace(next) {
        var copy = layers.slice();
        copy[i] = next;
        save(copy);
      }
      if (i) button(card,'Move layer up',function() {
        var next = layers.slice();
        next.splice(i-1,0,next.splice(i,1)[0]);
        save(next);
      });
      if (layer.kind === 'gradient') {
        if (layer.type === 'linear') {
          var angle = field(card,'Gradient angle',layer.angle || '180deg');
          angle.onchange = function() { replace(Object.assign({},layer,{angle:angle.value})); };
        }
        var stopsBox = card.appendChild(document.createElement('div'));
        function showStop(index) {
          stopsBox.textContent = '';
          var positions = host.gradientStopBar(stopsBox, [layer], 0, index, {
            select:showStop,
            capture:function() { return function() { showStop(index); }; },
            preview:function(draft) {
              stopsBox.querySelector('[data-gradient-stop-bar]').style.backgroundImage =
                host.css.serialiseBackgroundImage([Object.assign({},draft[0],{type:'linear', angle:'90deg'})]);
            },
            reset:function() {},
            drag:function(cancel) { kit.watch(cancel); },
            commit:function(next) { replace(Object.assign({},layer,{stops:next[0].stops})); }
          });
          var stop = layer.stops[index];
          var color = field(stopsBox,'Stop ' + (index + 1) + ' colour',stop.color);
          function update(patch) {
            var stops = layer.stops.slice();
            stops[index] = Object.assign({},stop,patch);
            replace(Object.assign({},layer,{stops:stops}));
          }
          color.onchange = function() { update({color:color.value}); };
          if (mask) mask.alphaField(stopsBox,stop.color,function(value) { update({color:value}); });
          stopsBox.appendChild(ui.caption('Position'));
          var slider = stopsBox.appendChild(ui.sliderField({
            label:'Position', text:true, min:0, max:100, step:0.1, value:positions[index]
          }));
          slider.field.input.value = stop.pos || positions[index] + '%';
          slider.slider.oninput = function() { slider.field.input.value = slider.slider.value + '%'; };
          slider.slider.onchange = slider.field.input.onchange = function() {
            var value = slider.field.input.value.trim();
            update({pos:value && isFinite(Number(value)) ? value + '%' : value});
          };
        }
        showStop(0);
      }
      if (mask) mask.fields(card,layer,replace,kit.warn,function() {});
    });
    if (mask) ['size','position','repeat','mode','composite','origin','clip'].forEach(function(key) {
      var p = 'mask-' + key, f = field(raw,p,adapter.read(p));
      f.onchange = function() { adapter.commit(p,f.value); };
    });
  }

  function frames(parent, kit, adapter) {
    var node = kit.resolve(), saved = node.keyframes;
    if (node.animationOmission && !saved) parent.appendChild(ui.caption('Original animation omitted: ' + node.animationOmission + '. Create a new board animation below.'));
    parent.appendChild(ui.caption('One animation per node. Stops apply at every width.'));
    var name = field(parent, 'Animation name', saved ? saved.name : '');
    var duration = field(parent, 'Animation duration', adapter.read('animation-duration') || '1s');
    var list = parent.appendChild(document.createElement('div'));
    function percent(value) {
      return value === 'from' ? '0%' : value === 'to' ? '100%' : String(value).replace(/(\d)$/, '$1%');
    }
    function stop(data) {
      var item = list.appendChild(document.createElement('details'));
      var title = item.appendChild(document.createElement('summary'));
      title.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid #d9dde5';
      var box = item.appendChild(document.createElement('div'));
      var offset = field(box, 'Offset', percent(data.offset));
      var rows = box.appendChild(document.createElement('div'));
      // Keep captured numbers and authored from/to when only the style changes.
      item.readOffset = function() {
        var value = offset.value.trim();
        return value === percent(data.offset) ? data.offset : value;
      };
      offset.onchange = function() { offset.value = percent(offset.value.trim()); describe(); };
      function describe() {
        var declarations = Array.prototype.map.call(box.querySelectorAll('[data-stop-declaration]'), function(row) {
          var inputs = row.querySelectorAll('input');
          return inputs[0].value + ': ' + inputs[1].value;
        });
        title.textContent = percent(offset.value.trim()) + ' · ' + declarations.join('; ');
        title.title = title.textContent;
      }
      box.oninput = describe;
      function declaration(prop, value) {
        var row = rows.appendChild(document.createElement('div'));
        row.dataset.stopDeclaration = '';
        field(row, 'Property', prop);
        field(row, 'Value', value);
        button(row, 'Remove declaration', function() { row.remove(); describe(); });
        describe();
      }
      Object.keys(data.style).forEach(function(k) { declaration(kit.kebab(k), data.style[k]); });
      var edits = actions(box);
      button(edits, 'Add declaration', function() { declaration('', ''); });
      button(edits, 'Remove stop', function() { item.remove(); });
      return item;
    }
    (saved ? saved.stops : [{offset:'from',style:{opacity:'0'}},{offset:'to',style:{opacity:'1'}}]).forEach(stop);
    var buttons = actions(parent);
    button(buttons, 'Add stop', function() { stop({offset:'50%', style:{opacity:'1'}}).open = true; });
    button(buttons, 'Apply keyframes', function() {
      var error, stops = Array.prototype.map.call(list.children, function(card) {
        var style = Object.create(null);
        Array.prototype.forEach.call(card.querySelectorAll('[data-stop-declaration]'), function(row) {
          var inputs = row.querySelectorAll('input'), p = inputs[0].value.trim(), v = inputs[1].value.trim();
          if (!p || !v || style[camel(p)]) error = 'Each stop needs distinct properties with values.';
          else error = error || adapter.check(p,v);
          style[camel(p)] = v;
        });
        return {offset:card.readOffset(),style:style};
      });
      if (error) return kit.warn(error);
      if (!duration.value.trim()) return kit.warn('Enter an animation duration.');
      adapter.batch([{property:'animation-name',value:name.value.trim()}, {property:'animation-duration',value:duration.value}],
        {name:name.value.trim(),stops:stops});
    });
  }

  function mount(slot, kit, adapter) {
    var groups = slot.appendChild(document.createElement('div'));
    var more = slot.appendChild(document.createElement('details'));
    var summary = more.appendChild(document.createElement('summary'));
    more.dataset.moreTools = '';
    summary.textContent = 'More tools';
    summary.style.cursor = 'pointer';
    var editor = document.createElement('div'), generation = 0, active, initial;
    var openers = {}, saved = kit.view, focus;
    editor.dataset.nodeId = kit.resolve().id;
    editor.dataset.boardEditor = '';
    var panel = document.createElement('div');
    panel.dataset.boardEditorBody = '';
    var all = document.createElement('details');
    all.dataset.allProperties = '';
    all.appendChild(document.createElement('summary')).textContent = 'All properties';
    var heading = slot.firstElementChild;
    var props = slot.closest('.insp');
    function layers() { return panel.querySelectorAll('[data-ui-kit=layer-header] button[aria-expanded]'); }
    function controls(el) {
      return Array.prototype.filter.call(editor.querySelectorAll('button,input,select,textarea,summary'), function(node) {
        return node.localName === el.tag && node.type === el.type &&
          (node.getAttribute('aria-label') || node.dataset.fontOption || '') === el.label;
      });
    }
    // Some controls redraw their contents before the commit microtask.
    // Remember focus when it moves, while the original field still exists.
    editor.addEventListener('focusin', function(e) {
      var node = e.target;
      focus = { tag:node.localName, type:node.type, label:node.getAttribute('aria-label') || node.dataset.fontOption || '' };
      focus.index = controls(focus).indexOf(node);
    });
    editor.remember = function() {
      var layer = -1;
      Array.prototype.forEach.call(layers(), function(b, i) { if (b.getAttribute('aria-expanded') === 'true') layer = i; });
      if (editor.nextLayer != null) layer = editor.nextLayer;
      var mode = panel.querySelector('[data-colour-editor] [aria-pressed=true]');
      var list = panel.querySelector('[data-font-list]');
      var css = panel.querySelector('[data-board-css]');
      return { focus:focus, scroll:props.scrollTop, all:all.open, layer:layer, mode:mode && mode.textContent,
        fontScroll:list && list.scrollTop, css:css && css.open,
        folds:Array.prototype.map.call(editor.querySelectorAll('details:not([data-board-css])'), function(item) { return item.open; }) };
    };
    function resume(view) {
      var layer = layers()[view.layer];
      if (layer && layer.getAttribute('aria-expanded') === 'false') layer.click();
      if (view.mode) Array.prototype.forEach.call(panel.querySelectorAll('[data-colour-editor] [aria-pressed]'), function(b) {
        if (b.textContent === view.mode) b.click();
      });
      all.open = view.all;
      // Adding a mask layer inserts a disclosure ahead of CSS.
      var css = panel.querySelector('[data-board-css]');
      if (css) css.open = view.css;
      Array.prototype.forEach.call(editor.querySelectorAll('details:not([data-board-css])'), function(item, i) {
        if (i < view.folds.length) item.open = view.folds[i];
      });
      var target = view.focus && controls(view.focus)[view.focus.index];
      if (target) target.focus({preventScroll:true});
      var list = panel.querySelector('[data-font-list]');
      if (list) list.scrollTop = view.fontScroll || 0;
      props.scrollTop = view.scroll;
    }
    function back() {
      if (!all.parentNode) return;
      adapter.restore();
      kit.dismiss();
      generation++;
      editor.remove();
      active.setAttribute('aria-pressed','false');
      heading.hidden = false;
      slot.appendChild(groups);
      slot.appendChild(more);
      while (all.children.length > 1) slot.parentNode.appendChild(all.children[1]);
      all.remove();
      if (slot.open) {
        if (more.contains(active)) more.open = true;
        if (active.closest('details')) active.closest('details').open = true;
        active.focus();
      }
    }
    slot.addEventListener('toggle', function() { if (!slot.open) back(); });
    function family(name, applies) {
      var group = (applies ? groups : more).appendChild(document.createElement('div'));
      group.dataset.boardFamily = name;
      group.style.margin = '8px 0';
      if (name) {
        var heading = group.appendChild(ui.caption(name));
        heading.style.fontWeight = '600';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', name);
      }
      var row = group.appendChild(document.createElement('div'));
      row.style.cssText = 'display:flex;gap:4px;margin-top:3px';
      return row;
    }
    function tool(row, label, kind, primary, dependencies, variants) {
      var pickerTool = adapter.pickers[primary];
      var anchor = pickerTool ? pickerTool.anchor : button(row,label,function() { open(primary); });
      openers[primary] = open;
      anchor.dataset.boardTool = primary;
      if (!pickerTool) anchor.style.cssText = 'flex:1 1 auto;min-width:0;padding:4px 2px;white-space:nowrap;border-radius:5px';
      if (kit.initialTool === primary || (variants && Object.prototype.hasOwnProperty.call(variants,kit.initialTool))) {
        initial = function() { open(kit.initialTool); };
      }
      function open(prop) {
        if (active) active.setAttribute('aria-pressed','false');
        active = anchor;
        anchor.setAttribute('aria-pressed','true');
        heading.hidden = true;
        if (!all.parentNode) {
          slot.appendChild(editor);
          slot.appendChild(all);
          all.appendChild(groups);
          all.appendChild(more);
          while (slot.nextElementSibling) all.appendChild(slot.nextElementSibling);
        }
        all.open = false;
        editor.textContent = '';
        var header = actions(editor);
        header.style.cssText = 'align-items:center;margin:0 0 8px;gap:8px';
        var exit = button(header,'‹ Tools',back);
        exit.dataset.boardBack = '';
        var title = header.appendChild(document.createElement('strong'));
        title.dataset.boardTitle = '';
        title.textContent = label;
        if (variants) {
          var picker = editor.appendChild(document.createElement('select'));
          picker.setAttribute('aria-label', label + ' property');
          picker.style.marginBottom = '6px';
          Object.keys(variants).forEach(function(key) {
            var option = picker.appendChild(document.createElement('option'));
            option.value = key;
            option.textContent = variants[key];
          });
          picker.value = prop;
          picker.onchange = function() { render(picker.value); };
        }
        editor.appendChild(panel);
        exit.focus({preventScroll:true});
        render(prop);
      }
      function render(prop) {
        editor.dataset.boardEditor = prop;
        editor.escape = null;
        editor.nextLayer = null;
        adapter.restore();
        kit.dismiss();
        panel.textContent = '';
        var request = ++generation, raw;
        Promise.all(dependencies.map(host.load)).then(function() {
          if (request !== generation || !kit.resolve() || !slot.open) return;
          if (kind === 'frames') return frames(panel,kit,adapter);
          if (!kit.element || !kit.element.isConnected) return kit.warn('The selected node is not rendered at this width.');
          var bound = visualHost(kit,adapter,panel,function() { keyframes.click(); });
          raw = panel.appendChild(document.createElement('details'));
          raw.dataset.boardCss = '';
          raw.appendChild(document.createElement('summary')).textContent = 'CSS';
          var input = field(raw,prop + ' CSS',adapter.read(prop));
          input.placeholder = kit.computed.getPropertyValue(prop);
          input.onchange = function() { adapter.commit(prop,input.value); };
          input.setCommittedValue = function(value) { input.value = value; };
          if (pickerTool) {
            editor.escape = function() { return bound.escape && bound.escape(); };
            bound.expand = function(index) { editor.nextLayer = index; };
            return pickerTool.open(bound);
          }
          if (kind === 'image') return imageEditor(panel,prop,kit,adapter,bound,raw);
          if (kind === 'clip' || kind === 'placement' || kind === 'areas' || kind === 'tracks') {
            for (var node = kit.element; node && node !== kit.frame; node = node.parentElement) {
              var css = getComputedStyle(node);
              if ((node.style.transform && node.style.transform !== 'none') || (css.transform && css.transform !== 'none') || (css.rotate && css.rotate !== 'none') ||
                  (css.scale && css.scale !== 'none') || (css.translate && css.translate !== 'none') ||
                  (css.zoom && css.zoom !== 'normal' && +css.zoom !== 1)) {
                bound.handlesLocked = true;
                panel.appendChild(ui.caption('Cannot map handles through a transform or zoom. Use the fields below.'));
                break;
              }
            }
          }
          if (kind === 'tracks') {
            raw.lastChild.remove();
            var control = raw.appendChild(host.grid.tracks(prop,adapter.read(prop),function(value) {
              bound.commit(prop,value);
            },bound));
            var gridButton = control.querySelector('[data-grid-button]');
            control.querySelector('input').setAttribute('aria-label', prop + ' CSS');
            if (gridButton) gridButton.click();
            else raw.open = true;
            return;
          }
          var api = host.bindExtension(dependencies[0],bound);
          if (kind === 'areas' || kind === 'placement') {
            api.open(anchor,prop);
            var nativeCSS = panel.querySelector('[data-editor-css]');
            if (nativeCSS && nativeCSS.querySelector('input').disabled) nativeCSS.parentNode.remove();
            else if (nativeCSS) {
              raw.lastChild.remove();
              var footer = nativeCSS.parentNode;
              nativeCSS.firstChild.remove();
              raw.appendChild(nativeCSS);
              footer.remove();
            }
            return;
          }
          anchor.refreshSummary = function() { anchor.title = input.value; };
          api.open(kind,prop,anchor,input,function(value) { bound.commit(prop,value); },kit.warn,
            kind === 'transform' ? host.bindExtension('transform3d',bound) : null);
        }).then(function() {
          if (request !== generation || !kit.resolve() || !slot.open) return;
          if (raw && raw.nextSibling) panel.appendChild(raw);
          if (!props) return;
          if (saved) {
            resume(saved);
            saved = null;
          } else scrollIntoView();
          editor.dispatchEvent(new CustomEvent('board-tool-ready', { bubbles:true }));
        }).catch(function(error) { if (kit.resolve()) kit.warn(label + ': ' + error.message); });
        function scrollIntoView() {
          // Scroll just Properties. Moving the document would move the canvas.
          var note = props.querySelector('[data-inspect-scope]');
          var start = (note || editor).getBoundingClientRect().top;
          var body = panel.querySelector('[data-ui-kit=body]') || panel;
          var rect = body.getBoundingClientRect();
          var top = props.getBoundingClientRect().top;
          // Keep the Inspect handoff visible when the body already fits.
          if (rect.bottom - top + props.scrollTop <= props.clientHeight) props.scrollTop = 0;
          else props.scrollTop += Math.max(start, rect.top + Math.min(242, rect.height) - props.clientHeight) - top;
        }
      }
      return anchor;
    }

    function has(props) { return props.split(' ').some(function(p) { return !!adapter.read(p); }); }
    var parent = kit.element && kit.nodeFor(kit.element.parentElement);
    var grid = family('Grid', /^(inline-)?grid$/.test(adapter.read('display')) ||
      (parent && /^(inline-)?grid$/.test(kit.read(parent).display)));
    tool(grid,'Columns','tracks','grid-template-columns',[]);
    tool(grid,'Rows','tracks','grid-template-rows',[]);
    tool(grid,'Areas','areas','grid-template-areas',['grid-areas']);
    tool(grid,'Placement','placement',/^grid-(row|area)$/.test(kit.initialTool) ? kit.initialTool : 'grid-column',['grid-place']);

    var motion = family('Motion', kit.resolve().keyframes || has('animation animation-name transition transition-duration'));
    var keyframes = tool(motion,'Keyframes','frames','keyframes',[]);
    tool(motion,'Transition','motion','transition',['effects']);
    tool(motion,'Animation','motion','animation',['effects']);

    var shape = family('Shape', has('clip-path mask-image'));
    tool(shape,'Clip','clip','clip-path',['clip']);
    tool(shape,'Mask','image','mask-image',['clip']);

    var effects = family('Effects', has('filter backdrop-filter mix-blend-mode background-blend-mode isolation'));
    tool(effects,'Filter','filter','filter',['effects']);
    tool(effects,'Backdrop filter','filter','backdrop-filter',['effects']);
    tool(effects,'Blend','blend','mix-blend-mode',['clip'],{
      'mix-blend-mode':'Layer blend', 'background-blend-mode':'Background blend', isolation:'Isolation'
    });

    var transform = family('Transform', has('transform transform-origin translate rotate scale transform-style perspective perspective-origin backface-visibility'));
    var spatial = ['effects','transform3d'];
    tool(transform,'Transform','transform','transform',spatial,{
      transform:'Function list', translate:'Translate', rotate:'Rotate', scale:'Scale'
    });
    tool(transform,'Origin','transform','transform-origin',spatial);
    tool(transform,'3D','transform','transform-style',spatial,{
      'transform-style':'Transform style', perspective:'Perspective',
      'perspective-origin':'Perspective origin', 'backface-visibility':'Backface visibility'
    });
    tool(family('',true),'Background','image','background-image',[]);
    more.hidden = more.childElementCount === 1;
    Object.keys(adapter.pickers).forEach(function(prop) {
      tool(null, prop, 'picker', prop, adapter.pickers[prop].dependencies);
    });
    if (initial) initial();
    return { open:function(prop) { openers[prop](prop); } };
  }

  return {mount:mount};
});
