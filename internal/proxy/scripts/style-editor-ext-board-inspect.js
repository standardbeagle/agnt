// BoardAdapter has no live element, stylesheet or rule target. Resolve the
// id again on change, since even undo can replace the whole document.
window.__devtool_style_editor_ext_register('board-inspect', function(host) {
  'use strict';
  var ui = host.ui;
  var sections = {
    Colour: 'color background-color opacity',
    Typography: 'font-family font-size font-weight font-style line-height letter-spacing text-align text-decoration text-transform white-space',
    Spacing: 'padding padding-top padding-right padding-bottom padding-left margin margin-top margin-right margin-bottom margin-left',
    Borders: 'border border-radius border-top border-right border-bottom border-left box-shadow',
    Size: 'width height min-width min-height max-width max-height',
    Layout: 'display gap row-gap column-gap justify-content align-items align-self flex-direction flex-wrap flex-grow flex-shrink flex-basis order',
    Grid: 'grid-template-columns grid-template-rows grid-template-areas grid-auto-flow grid-column grid-row grid-area'
  };

  function camel(prop) { return prop.replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); }); }

  function BoardAdapter(kit) {
    var values = {};
    var effective = kit.read(kit.resolve());
    Object.keys(effective).forEach(function(key) { values[kit.kebab(key)] = effective[key]; });
    this.read = function(prop) { return values[prop] || ''; };
    this.check = function(prop, value) {
      var patch = {}, key = camel(prop);
      patch[key] = value.trim();
      if (kit.sanitize(patch).dropped.length) return 'Board styles disallow this value for ' + prop + '.';
      var probe = document.createElement('div').style;
      probe.setProperty(prop, patch[key]);
      if (patch[key] && !probe.getPropertyValue(prop)) return 'Invalid CSS value for ' + prop + '.';
      return '';
    };
    this.batch = function(edits, frames) {
      var entries = [], self = this;
      for (var i = 0; i < edits.length; i++) {
        var e = edits[i], node = e.target ? kit.nodeFor(e.target) : kit.resolve();
        if (!node) return kit.warn('Selection or breakpoint changed. Reopen the board field.');
        var error = self.check(e.property, e.value);
        if (error) return kit.warn(error);
        var patch = {};
        (e.replace || []).forEach(function(p) { patch[camel(p)] = ''; });
        patch[camel(e.property)] = e.value.trim();
        entries.push({ node: node, patch: patch });
      }
      return kit.writeBatch(entries, frames);
    };
    this.commit = function(prop, value) {
      return this.batch([{ property: prop, value: value }]);
    };
  }

  function mount(slot, kit) {
    var adapter = new BoardAdapter(kit);
    ui.focus(slot);
    var controls = slot.querySelector('[data-node-properties]');
    var tools = slot.appendChild(document.createElement('details'));
    var title = tools.appendChild(document.createElement('summary'));
    title.textContent = 'Design tools';
    title.style.cursor = 'pointer';
    tools.setAttribute('data-board-tools', '');
    tools.ontoggle = function() {
      if (!tools.open) {
        if (kit.resolve()) kit.dismiss();
        return;
      }
      if (tools.childElementCount > 1) return;
      host.load('board-tools').then(function(api) {
        if (kit.resolve() && tools.childElementCount === 1) api.mount(tools, kit, adapter);
      }).catch(function(error) { if (kit.resolve()) kit.warn(error.message); });
    };
    if (kit.initialTool) tools.open = true;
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
        var row = group.appendChild(document.createElement('label'));
        row.appendChild(ui.caption(prop));
        var field = row.appendChild(ui.field({ label: prop, text: true, value: value }));
        if (!value && kit.computed) field.input.placeholder = kit.computed.getPropertyValue(prop);
        field.input.onchange = function() {
          if (!adapter.commit(prop, field.input.value)) field.input.value = value;
        };
        if (prop === 'display') {
          group.appendChild(ui.segmented(['block', 'flex', 'grid'], value, function(v) { adapter.commit(prop, v); }));
        }
        if (prop === 'color' || prop === 'background-color') {
          var picker = field.appendChild(document.createElement('input'));
          picker.type = 'color';
          picker.setAttribute('aria-label', 'Choose ' + prop);
          picker.style.cssText = 'width:30px;flex:none;padding:2px;border:0;align-self:center;cursor:pointer';
          var rgb = host.parseColor(value || field.input.placeholder);
          if (rgb && rgb.a === 1) {
            picker.value = '#' + [rgb.r, rgb.g, rgb.b].map(function(channel) {
              return ('0' + channel.toString(16)).slice(-2);
            }).join('');
          } else picker.remove();
          picker.onchange = function() { adapter.commit(prop, picker.value); };
        }
      });
    });
    if (controls) slot.appendChild(controls);
  }

  return { mount: mount, sections: sections };
});
