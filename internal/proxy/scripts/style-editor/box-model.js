// The box model diagram.
window.__devtool_style_editor_part('box-model', [
  'theme', 'state', 'stylesheets', 'kit', 'edit-scope'
], function(
  theme, state, stylesheets, kit, editScope
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var ui = kit.ui;

  // Box model colors matching Chrome DevTools conventions.
  var BOX_MODEL_COLORS = {
    margin:  { bg: 'rgba(246, 178, 107, 0.6)', label: '#192737' },
    border:  { bg: 'rgba(252, 220, 140, 0.6)', label: '#192737' },
    padding: { bg: 'rgba(147, 196, 125, 0.6)', label: '#192737' },
    content: { bg: 'rgba(140, 181, 221, 0.7)', label: '#192737' }
  };

  // Box model property groups for reading computed values.
  var BOX_MODEL_SIDES = ['top', 'right', 'bottom', 'left'];

  // Render an interactive box model diagram for the given element.
  // Returns a container element with a .refresh() method for live updates.
  // onClickRegion(regionName) is called when a region is clicked.
  function renderBoxModel(element, onClickRegion) {
    var container = document.createElement('div');
    var toggle = container.appendChild(ui.button('Box model', function() {
      toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
      refresh();
    }));
    toggle.dataset.boxToggle = '';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.style.cssText += ';height:24px;width:100%;padding:0;border:0;background:transparent;text-align:left';
    container.style.cssText = [
      'padding: 4px ' + TOKENS.spacing.md,
      'border-bottom: 1px solid ' + TOKENS.colors.border,
      'background: ' + TOKENS.colors.surfaceAlt
    ].join(';');

    var diagram = document.createElement('div');
    diagram.style.cssText = [
      'position: relative',
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'line-height: 1',
      'user-select: none'
    ].join(';');

    // Read computed box model values from the element.
    function readValues() {
      var cs = stylesheets.rowStyle(element);
      var pseudo = stylesheets.isPseudoElement(state.scope) ? editScope.scopeState(state.scope) : '';
      var missing = pseudo && (!cs.content || /^(none|normal)$/.test(cs.content) || /^(none|contents)$/.test(cs.display));
      if (pseudo && !caption.parentNode) container.insertBefore(caption, diagram);
      if (!pseudo && caption.parentNode) caption.remove();
      caption.textContent = missing ? 'Box model unavailable for ' + pseudo : pseudo;
      diagram.style.display = missing ? 'none' : '';
      if (missing) return null;
      var vals = { margin: [], border: [], padding: [] };
      for (var si = 0; si < BOX_MODEL_SIDES.length; si++) {
        var side = BOX_MODEL_SIDES[si];
        vals.margin.push(parseFloat(cs.getPropertyValue('margin-' + side)) || 0);
        vals.border.push(parseFloat(cs.getPropertyValue('border-' + side + '-width')) || 0);
        vals.padding.push(parseFloat(cs.getPropertyValue('padding-' + side)) || 0);
      }
      vals.width = Math.round(parseFloat(cs.getPropertyValue('width')) || 0);
      vals.height = Math.round(parseFloat(cs.getPropertyValue('height')) || 0);
      return vals;
    }

    // Create a single box layer (margin, border, or padding).
    // Returns {el, labels: [top, right, bottom, left]} for updating.
    function createLayer(name, color) {
      var box = document.createElement('div');
      box.style.cssText = [
        'position: relative',
        'background: ' + color.bg,
        'display: flex',
        'flex-direction: column',
        'align-items: stretch',
        'padding: 17px 28px',
        'cursor: pointer'
      ].join(';');

      box.addEventListener('click', function(e) {
        // Only fire if this layer is the direct target (not a child layer)
        if (e.target === box || e.target === boxLabel || e.target.parentNode === box) {
          e.stopPropagation();
          if (onClickRegion) onClickRegion(name);
        }
      });

      // Layer label (top-left corner)
      var boxLabel = document.createElement('span');
      boxLabel.style.cssText = [
        'position: absolute',
        'top: 2px',
        'left: 4px',
        'font-size: 11px',
        'color: ' + color.label,
        'font-weight: 600',
        'pointer-events: none'
      ].join(';');
      boxLabel.setAttribute('data-box-label', name);
      boxLabel.style.fontFamily = 'system-ui, sans-serif';
      boxLabel.textContent = name;
      box.appendChild(boxLabel);

      // Side value labels: top, right, bottom, left
      var labels = [];
      var positions = [
        { pos: 'top: 2px; left: 50%; transform: translateX(-50%)' },
        { pos: 'top: 50%; right: 4px; transform: translateY(-50%)' },
        { pos: 'bottom: 2px; left: 50%; transform: translateX(-50%)' },
        { pos: 'top: 50%; left: 4px; transform: translateY(-50%)' }
      ];

      for (var li = 0; li < 4; li++) {
        var lbl = document.createElement('span');
        lbl.style.cssText = [
          'position: absolute',
          positions[li].pos,
          'font-size: 11px',
          'color: ' + color.label,
          'font-weight: 500',
          'pointer-events: none',
          'white-space: nowrap'
        ].join(';');
        // Reserve equal gutters so long values stay centred and clear the corner.
        if (li === 0) lbl.setAttribute('data-box-top', name);
        lbl.style.maxWidth = li === 0 ? 'calc(100% - 112px)' : li === 2 ? '100%' : '24px';
        lbl.style.overflow = 'hidden';
        lbl.style.textOverflow = 'ellipsis';
        lbl.textContent = '0';
        box.appendChild(lbl);
        labels.push(lbl);
      }

      return { el: box, labels: labels };
    }

    // Create the content box (innermost)
    var contentBox = document.createElement('div');
    contentBox.style.cssText = [
      'background: ' + BOX_MODEL_COLORS.content.bg,
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'min-height: 32px',
      'font-size: 11px',
      'font-weight: 600',
      'color: ' + BOX_MODEL_COLORS.content.label,
      'white-space: nowrap'
    ].join(';');
    contentBox.addEventListener('click', function(e) { e.stopPropagation(); });
    var contentLabel = document.createElement('span');
    contentLabel.style.cssText = 'pointer-events: none';
    contentLabel.textContent = '0 \u00d7 0';
    contentBox.appendChild(contentLabel);

    // Build layers from outside in: margin > border > padding > content
    var marginLayer = createLayer('margin', BOX_MODEL_COLORS.margin);
    var borderLayer = createLayer('border', BOX_MODEL_COLORS.border);
    var paddingLayer = createLayer('padding', BOX_MODEL_COLORS.padding);

    // Nest: padding wraps content, border wraps padding, margin wraps border
    paddingLayer.el.appendChild(contentBox);
    borderLayer.el.appendChild(paddingLayer.el);
    marginLayer.el.appendChild(borderLayer.el);
    var caption = document.createElement('div');
    diagram.appendChild(marginLayer.el);
    container.appendChild(diagram);

    // Format a numeric value for display: strip trailing zeros, show '-' for 0
    // Sub-pixel values (a 0.67px border at 150% zoom) round to one decimal
    // so adjacent labels never run together ("0.6720").
    function fmtVal(n) {
      var rounded = Math.round(n * 10) / 10;
      return rounded === 0 ? '-' : String(rounded);
    }

    // Update all labels from current computed styles.
    function refresh() {
      var v = readValues();
      toggle.textContent = (toggle.getAttribute('aria-expanded') === 'true' ? '▾ ' : '▸ ') +
        'Box model' + (v ? ' · ' + v.width + ' × ' + v.height : ' · ' + caption.textContent);
      if (!v) return;

      for (var si = 0; si < 4; si++) {
        marginLayer.labels[si].textContent = fmtVal(v.margin[si]);
        borderLayer.labels[si].textContent = fmtVal(v.border[si]);
        paddingLayer.labels[si].textContent = fmtVal(v.padding[si]);
      }

      contentLabel.textContent = v.width + ' \u00d7 ' + v.height;
    }

    // Initial render
    refresh();

    container.refresh = refresh;
    return container;
  }

  return {
    renderBoxModel: renderBoxModel
  };
});
