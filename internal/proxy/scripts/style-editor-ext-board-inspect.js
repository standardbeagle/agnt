// BoardAdapter has no live element, stylesheet or rule target. Resolve the
// id again on change, since even undo can replace the whole document.
window.__devtool_style_editor_ext_register('board-inspect', function(host) {
  'use strict';
  var ui = host.ui;
  var sections = {
    Colour: 'color background-color border-color opacity',
    Typography: 'font-family font-size font-weight font-style line-height letter-spacing text-align text-decoration text-transform text-shadow white-space',
    Spacing: 'padding padding-top padding-right padding-bottom padding-left margin margin-top margin-right margin-bottom margin-left',
    Borders: 'border border-radius border-top border-right border-bottom border-left box-shadow',
    Size: 'width height min-width min-height max-width max-height',
    Layout: 'display gap row-gap column-gap justify-content align-items align-self flex-direction flex-wrap flex-grow flex-shrink flex-basis order',
    Grid: 'grid-template-columns grid-template-rows grid-template-areas grid-auto-flow grid-column grid-row grid-area'
  };

  function camel(prop) { return prop.replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); }); }

  function BoardAdapter(kit) {
    var values = {}, preview;
    this.tokens = kit.tokens;
    this.selectedElement = function() { return kit.element; };
    this.shadowModel = kit.shadowModel;
    this.resolved = function(value) {
      var name = kit.tokenRef(value);
      return name ? kit.tokens[name] || '' : value;
    };
    this.restore = function() {
      if (!preview) return;
      if (preview.style == null) kit.element.removeAttribute('style');
      else kit.element.setAttribute('style', preview.style);
      preview = null;
    };
    this.preview = function(prop, value) {
      if (!kit.resolve() || !kit.element || !kit.element.isConnected) return;
      var reason = this.check(prop, value);
      if (reason) return kit.warn(reason);
      if (!preview) {
        preview = { style: kit.element.getAttribute('style') };
        kit.onPreview(this.restore);
      }
      kit.element.style.setProperty(prop, value);
    };
    var effective = kit.read(kit.resolve());
    Object.keys(effective).forEach(function(key) { values[kit.kebab(key)] = effective[key]; });
    this.read = function(prop) { return values[prop] || ''; };
    this.check = function(prop, value) {
      var patch = {}, key = camel(prop);
      patch[key] = value.trim();
      if (patch[key].length > 400) return prop + ' has ' + patch[key].length + ' characters. The limit is 400.';
      if (kit.sanitize(patch).dropped.length) return 'Board styles disallow this value for ' + prop + '.';
      if (prop === 'opacity' && (Number(patch[key]) < 0 || Number(patch[key]) > 1)) return 'Opacity must be 0 to 1.';
      var probe = document.createElement('div').style;
      probe.setProperty(prop, patch[key]);
      if (patch[key] && !probe.getPropertyValue(prop)) return 'Invalid CSS value for ' + prop + '.';
      return '';
    };
    this.batch = function(edits, frames) {
      this.restore();
      var entries = [], self = this;
      for (var i = 0; i < edits.length; i++) {
        var e = edits[i], node = e.target ? kit.nodeFor(e.target) : kit.resolve();
        if (!node) return kit.warn('Selection or breakpoint changed. Reopen the board field.');
        var error = self.check(e.property, e.value);
        if (error) return kit.warn(error);
        var patch = {};
        (e.replace || []).forEach(function(p) { patch[camel(p)] = ''; });
        patch[camel(e.property)] = e.value.trim();
        entries.push({ node: node, patch: patch, shadowModel: e.shadowModel });
      }
      return kit.writeBatch(entries, frames);
    };
    this.commit = function(prop, value, opts) {
      var model;
      if (opts && opts.layersOff && opts.layersOff.length) {
        var saved = kit.shadowModel(prop);
        model = { layers: opts.shadowModel, original: saved ? saved.original : this.read(prop) };
      }
      return this.batch([{ property: prop, value: value, shadowModel: model }]);
    };
  }

  function mount(slot, kit) {
    var adapter = new BoardAdapter(kit);
    ui.focus(slot);
    adapter.panel = function() { return slot; };
    adapter.placeMenu = function(anchor, menu) { host.placeMenu(anchor, menu, slot.closest('.insp')); };
    var controls = slot.querySelector('[data-node-properties]');
    var tools = slot.appendChild(document.createElement('details'));
    var title = tools.appendChild(document.createElement('summary'));
    title.textContent = 'Design tools';
    title.style.cursor = 'pointer';
    tools.setAttribute('data-board-tools', '');
    var sheet, loading;
    adapter.pickers = {};
    function loadTools() {
      if (!loading) loading = host.load('board-tools').then(function(api) {
        if (!kit.resolve()) return;
        sheet = api.mount(tools, kit, adapter);
        tools.dispatchEvent(new CustomEvent('board-tools-ready', { bubbles: true }));
      }).catch(function(error) {
        loading = null;
        if (kit.resolve()) kit.warn(error.message);
      });
      return loading;
    }
    adapter.show = function(prop) {
      if (!kit.resolve()) return;
      tools.open = true;
      loadTools().then(function() {
        if (kit.resolve() && sheet && tools.open) sheet.open(prop);
      });
    };
    tools.ontoggle = function() {
      if (!tools.open) {
        if (kit.resolve()) kit.dismiss();
        return;
      }
      loadTools();
    };

    Object.keys(sections).forEach(function(name) {
      var group = slot.appendChild(document.createElement('details'));
      group.style.marginTop = '10px';
      group.open = !!kit.groups[name];
      group.ontoggle = function() { if (slot.isConnected) kit.groups[name] = group.open; };
      var summary = group.appendChild(document.createElement('summary'));
      summary.textContent = name;
      summary.style.cursor = 'pointer';
      sections[name].split(' ').forEach(function(prop) {
        var value = adapter.read(prop);
        if (prop === 'border-color' && !value && !['top','right','bottom','left'].some(function(side) {
          var prefix = 'border-' + side + '-';
          return kit.computed && parseFloat(kit.computed.getPropertyValue(prefix + 'width')) > 0 &&
            !/^(none|hidden)$/.test(kit.computed.getPropertyValue(prefix + 'style'));
        })) return;
        var row = group.appendChild(document.createElement('label'));
        row.appendChild(ui.caption(prop));
        var placeholder = !value && kit.computed ? kit.computed.getPropertyValue(prop) : '';
        var resolved = adapter.resolved(value || placeholder);
        var field, input, anchor;
        var length = /^(font-size|line-height|letter-spacing|(?:padding|margin)(?:-top|-right|-bottom|-left)?|(?:row-|column-)?gap|border-radius|(?:min-|max-)?(?:width|height))$/.test(prop);
        var number = length && host.numericUnit(value || placeholder);
        if (prop === 'opacity' && /^(?:\d+\.?\d*|\.\d+)$/.test(value || placeholder)) {
          number = { num:Number(value || placeholder), unit:'' };
        }
        function save(next, opts) {
          if (!adapter.commit(prop, next, opts)) input.value = number && value ? number.num : value;
        }
        if (/color$/.test(prop)) {
          field = row.appendChild(host.colorPicker(value, save, {
            property: prop, resolved: resolved,
            preview: function(next) { adapter.preview(prop, next); }
          }));
          input = field.querySelector('input[type=text]');
          field = field.querySelector('[data-color-main-row]') || field;
          anchor = ui.button('Mix', function() { adapter.show(prop); });
          anchor.dataset.colourModels = '';
          anchor.title = 'Mix ' + prop + ' and check contrast';
          adapter.pickers[prop] = { anchor: anchor, dependencies: ['colour'], open: function(bound) {
            host.bindExtension('colour', bound).open(anchor, prop, save);
          }};
        } else if (prop === 'font-family' || /-shadow$/.test(prop)) {
          field = row.appendChild(prop === 'font-family' ? host.fontPicker(value, save, adapter) :
            host.shadowControl(prop, value, save, adapter));
          input = field.querySelector('input');
          adapter.pickers[prop] = { anchor: field.querySelector('button'), dependencies: [], open: field.openEditor };
        } else if (number) {
          var unit = number.unit || (prop === 'line-height' || prop === 'opacity' ? '' : 'px');
          field = row.appendChild(host.numericSlider(prop, number.num, unit, save, adapter));
          input = field.querySelector('input[type=text]');
          if (!value) {
            input.value = '';
            placeholder = String(number.num);
          }
        } else {
          field = row.appendChild(ui.field({ label: prop, text: true, value: value }));
          input = field.input;
          input.onchange = function() { save(input.value); };
        }
        input.placeholder = placeholder;
        // A field only reports a new value. In another state or width, the
        // at-rest value it shows can be the change.
        if (kit.scope && value) {
          input.addEventListener('keydown', function(e) {
            if (e.key !== 'Enter' || e.isComposing || input.value !== shown) return;
            e.preventDefault();
            save(value);
          });
          var shown = input.value, now = kit.scope.now(prop), chosen = kit.scope.chosen(prop);
          var color = now && host.parseColor(now), same = color && host.parseColor(value);
          if (now && now !== value && !(same && host.encodeColor(color, 'rgba') === host.encodeColor(same, 'rgba')) && !chosen) {
            row.appendChild(ui.caption(kit.scope.label + ' sets ' + now));
            var use = row.appendChild(ui.button('Use ' + value + ' there', function() { save(value); }));
            use.dataset.useAtRest = prop;
          } else if (chosen && kit.scope.label) row.appendChild(ui.caption('Set for ' + kit.scope.label));
        }
        var menu = host.tokenSelect(prop, save, adapter);
        if (menu) field.appendChild(menu);
        if (anchor) field.appendChild(anchor);
        if (adapter.pickers[prop]) adapter.pickers[prop].anchor.dataset.boardTool = prop;
        var name = kit.tokenRef(value);
        if (name && !resolved) row.appendChild(ui.caption('The board cannot draw ' + name + '. No captured value.'));
        if (kit.declared && kit.declared[prop]) row.appendChild(ui.caption('page uses ' + kit.declared[prop]));
        if (prop === 'font-family' && value && resolved) host.fontStatus(row, resolved);
        if (prop === 'display') {
          group.appendChild(ui.segmented(['block', 'flex', 'grid'], value, function(v) { adapter.commit(prop, v); }));
        }
      });
    });
    if (controls) slot.appendChild(controls);
    if (kit.initialTool) {
      tools.open = true;
      loadTools();
    }
  }

  return { mount: mount, sections: sections };
});
