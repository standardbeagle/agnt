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
  function button(parent, text, fn) {
    var b = parent.appendChild(ui.button(text, fn));
    b.className = 'chip';
    return b;
  }

  function visualHost(kit, adapter, panel, keyframes) {
    var el = kit.element;
    function source(target, prop) {
      var node = kit.nodeFor(target);
      var value = node && kit.read(node)[camel(prop)];
      return { value: value || '', none: !value };
    }
    function read(target, prop) {
      var value = source(target, prop).value;
      if (value) return value;
      var css = getComputedStyle(target).getPropertyValue(prop);
      return css || (/^(clip-path|filter|backdrop-filter|background-image|grid-template-(areas|rows|columns))$/.test(prop) ? 'none' : '');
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
      var value = panel.appendChild(document.createElement('output'));
      value.textContent = initial;
      value.style.cssText = 'position:fixed;top:12px;left:12px;padding:6px;background:#172033;color:white;z-index:2147483646';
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
      warn:kit.warn, ui:ui, css:host.css, TOKENS:host.TOKENS, SE_Z:host.SE_Z, groups:host.groups, segments:host.segments,
      overlayRoot:el.getRootNode(), overlayZ:host.SE_Z.overlay, grid:grid, dragStrip:dragStrip,
      panel:function() { return panel; }, selectedElement:function() { return el; },
      selection:function() { return [el]; }, visualTarget:function(target) { return target; },
      safeGenerateSelector:function(target) { return target.localName + ' ' + target.getAttribute('data-b'); },
      claimHandles:function() { return function() {}; }, watchMenu:kit.watch,
      placeMenu:function(anchor, pop) {
        pop.style.position = 'relative';
        pop.style.width = '100%';
        pop.style.maxHeight = 'min(65vh, 520px)';
      },
      scope:function() { return 'board'; }, scopeLabel:function() { return 'inline'; },
      change:function(prop) { return adapter.read(prop) ? {current:adapter.read(prop)} : null; },
      savedOff:function() { return []; }, getScoped:function() { return ''; },
      hasHover:function() { return false; }, hoverCss:function() { return ''; },
      readValue:read, authored:source, authoredSourceFor:source, openGuard:open, emitGuard:emit,
      commitProperties:function(prop, edits) { return submit(edits); },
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

  function imageEditor(panel, prop, kit, adapter, bound) {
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
    var upload = button(panel,'Upload layer',function() {
      var input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/gif,image/webp';
      input.onchange = function() {
        if (!input.files.length || !kit.resolve()) return;
        kit.upload(input.files[0]).then(function(path) {
          if (!upload.isConnected || !kit.resolve()) return kit.warn('The selection changed during upload. Reopen the image editor.');
          var add = host.css.parseBackgroundImage('url("' + path + '")');
          save(layers.concat(add.layers));
        }).catch(function(error) { kit.warn(error.message); });
      };
      input.click();
    });
    ['Linear','Radial'].forEach(function(type) {
      button(panel,type + ' gradient',function() {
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
          var angle = field(card,'Gradient angle',layer.angle);
          angle.onchange = function() { replace(Object.assign({},layer,{angle:angle.value})); };
        }
        layer.stops.forEach(function(stop,index) {
          var color = field(card,'Stop ' + (index + 1) + ' colour',stop.color);
          var position = field(card,'Stop ' + (index + 1) + ' position',stop.pos);
          color.onchange = position.onchange = function() {
            var stops = layer.stops.slice();
            stops[index] = Object.assign({},stop,{color:color.value,pos:position.value});
            replace(Object.assign({},layer,{stops:stops}));
          };
        });
      }
      if (mask) mask.fields(card,layer,replace,kit.warn,function() {});
    });
    if (mask) ['size','position','repeat','mode','composite','origin','clip'].forEach(function(key) {
      var p = 'mask-' + key, f = field(panel,p,adapter.read(p));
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
    function stop(data) {
      var box = list.appendChild(ui.layerCard({title:'Keyframe'})).body;
      field(box, 'Offset', String(data.offset));
      function declaration(prop, value) {
        var row = box.appendChild(document.createElement('div'));
        row.dataset.stopDeclaration = '';
        field(row, 'Property', prop);
        field(row, 'Value', value);
        button(row, 'Remove declaration', function() { row.remove(); });
      }
      Object.keys(data.style).forEach(function(k) { declaration(kit.kebab(k), data.style[k]); });
      button(box, 'Add declaration', function() { declaration('', ''); });
      button(box, 'Remove stop', function() { box.parentNode.remove(); });
    }
    (saved ? saved.stops : [{offset:'from',style:{opacity:'0'}},{offset:'to',style:{opacity:'1'}}]).forEach(stop);
    button(parent, 'Add stop', function() { stop({offset:'50%', style:{opacity:'1'}}); });
    button(parent, 'Apply keyframes', function() {
      var error, stops = Array.prototype.map.call(list.children, function(card) {
        var style = Object.create(null);
        Array.prototype.forEach.call(card.querySelectorAll('[data-stop-declaration]'), function(row) {
          var inputs = row.querySelectorAll('input'), p = inputs[0].value.trim(), v = inputs[1].value.trim();
          if (!p || !v || style[camel(p)]) error = 'Each stop needs distinct properties with values.';
          else error = error || adapter.check(p,v);
          style[camel(p)] = v;
        });
        return {offset:card.querySelector('input').value.trim(),style:style};
      });
      if (error) return kit.warn(error);
      if (!duration.value.trim()) return kit.warn('Enter an animation duration.');
      adapter.batch([{property:'animation-name',value:name.value.trim()}, {property:'animation-duration',value:duration.value}],
        {name:name.value.trim(),stops:stops});
    });
  }

  function mount(slot, kit, adapter) {
    var choices = slot.appendChild(document.createElement('div'));
    choices.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin:8px 0';
    var panel = slot.appendChild(document.createElement('div')), generation = 0;
    function tool(label, kind, prop, dependencies) {
      var anchor = button(choices,label,function() {
        kit.dismiss();
        panel.textContent = '';
        var request = ++generation;
        Promise.all(dependencies.map(host.load)).then(function() {
          if (request !== generation || !kit.resolve() || !slot.open) return;
          if (kind === 'frames') return frames(panel,kit,adapter);
          if (!kit.element || !kit.element.isConnected) return kit.warn('The selected node is not rendered at this width.');
          var input = field(panel,prop + ' CSS',adapter.read(prop));
          input.placeholder = kit.computed.getPropertyValue(prop);
          input.onchange = function() { adapter.commit(prop,input.value); };
          input.setCommittedValue = function(value) { input.value = value; };
          var bound = visualHost(kit,adapter,panel,function() { keyframes.click(); });
          if (kind === 'image') return imageEditor(panel,prop,kit,adapter,bound);
          if (kind === 'clip' || kind === 'placement' || kind === 'areas' || kind === 'tracks') {
            for (var node = kit.element; node; node = node.parentElement) {
              var css = getComputedStyle(node);
              if ((node.style.transform && node.style.transform !== 'none') || (css.transform && css.transform !== 'none') || (css.rotate && css.rotate !== 'none') ||
                  (css.scale && css.scale !== 'none') || (css.zoom && css.zoom !== 'normal' && +css.zoom !== 1)) {
                return panel.appendChild(ui.caption('Cannot map handles through a transform or zoom. Use 100% zoom or edit the CSS field.'));
              }
            }
          }
          if (kind === 'tracks') {
            panel.textContent = '';
            var control = panel.appendChild(host.grid.tracks(prop,adapter.read(prop),function(value) {
              bound.commit(prop,value);
            },bound));
            var gridButton = control.querySelector('[data-grid-button]');
            if (gridButton) gridButton.click();
            return;
          }
          var api = host.bindExtension(dependencies[0],bound);
          if (kind === 'areas' || kind === 'placement') return api.open(anchor,prop);
          anchor.refreshSummary = function() { anchor.title = input.value; };
          api.open(kind,prop,anchor,input,function(value) { bound.commit(prop,value); },kit.warn,
            kind === 'transform' ? host.bindExtension('transform3d',bound) : null);
        }).catch(function(error) { if (kit.resolve()) kit.warn(label + ': ' + error.message); });
      });
      anchor.dataset.boardTool = prop;
      return anchor;
    }
    tool('Columns','tracks','grid-template-columns',[]);
    tool('Rows','tracks','grid-template-rows',[]);
    tool('Areas','areas','grid-template-areas',['grid-areas']);
    tool('Placement','placement','grid-column',['grid-place']);
    var keyframes = tool('Keyframes','frames','keyframes',['keyframes']);
    tool('Transition','motion','transition',['effects']);
    tool('Animation','motion','animation',['effects']);
    tool('Clip','clip','clip-path',['clip']);
    tool('Mask','image','mask-image',['clip']);
    tool('Background','image','background-image',[]);
    ['filter','backdrop-filter'].forEach(function(p) { tool(p,'filter',p,['effects']); });
    ['transform','transform-origin','transform-style','translate','rotate','scale','perspective','perspective-origin','backface-visibility'].forEach(function(p) {
      tool(p,'transform',p,['effects','transform3d']);
    });
    ['mix-blend-mode','background-blend-mode','isolation'].forEach(function(p) { tool(p,'blend',p,['clip']); });
  }

  return {mount:mount};
});
