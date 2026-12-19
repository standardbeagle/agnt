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

  function BoardAdapter(kit) {
    var values = {};
    var effective = kit.read(kit.resolve());
    Object.keys(effective).forEach(function(key) { values[kit.kebab(key)] = effective[key]; });
    this.read = function(prop) { return values[prop] || ''; };
    this.commit = function(prop, value) {
      var node = kit.resolve();
      if (!node) return kit.warn('Selection or breakpoint changed. Reopen the board field.');
      var key = prop.replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); });
      var patch = {};
      patch[key] = value.trim();
      if (kit.sanitize(patch).dropped.length) return kit.warn('Board styles disallow this value for ' + prop + '.');
      var probe = document.createElement('div').style;
      probe.setProperty(prop, patch[key]);
      if (patch[key] && !probe.getPropertyValue(prop)) return kit.warn('Invalid CSS value for ' + prop + '.');
      kit.write(node, patch);
      return true;
    };
  }

  function mount(slot, kit) {
    var adapter = new BoardAdapter(kit);
    ui.focus(slot);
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
  }

  return { mount: mount };
});
