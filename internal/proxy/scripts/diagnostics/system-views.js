// Showing the page's colors and spacing.
window.__devtool_part('diagnostics/system-views', ['diagnostics/marks'], function(marks) {
  'use strict';

  var pageDom = window.__devtool_page;

  
  function showColorPalette() {
    var elements = pageDom.queryAll('*');
    var colors = {};

    for (var i = 0; i < elements.length; i++) {
      var computed = pageDom.computed(elements[i]);
      var color = computed.color;
      var bg = computed.backgroundColor;

      if (color && color !== 'rgba(0, 0, 0, 0)') {
        colors[color] = (colors[color] || 0) + 1;
      }
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        colors[bg] = (colors[bg] || 0) + 1;
      }
    }

    var colorArray = [];
    for (var c in colors) {
      colorArray.push({ color: c, count: colors[c] });
    }

    colorArray.sort(function(a, b) { return b.count - a.count; });

    var html = '<div style="font-family: monospace; font-size: 12px;">';
    html += '<div style="margin-bottom: 12px; font-weight: bold;">Found ' + colorArray.length + ' unique colors</div>';

    for (var j = 0; j < Math.min(colorArray.length, 30); j++) {
      var item = colorArray[j];
      html += '<div style="display: flex; align-items: center; margin-bottom: 8px;">';
      html += '<div style="width: 40px; height: 24px; background: ' + marks.escapeHtml(item.color) + '; border: 1px solid #ccc; margin-right: 8px;"></div>';
      html += '<div style="flex: 1;">' + marks.escapeHtml(item.color) + '</div>';
      html += '<div style="color: #666;">' + item.count + '×</div>';
      html += '</div>';
    }

    html += '</div>';

    var panelId = marks.createPanel('Color Palette', html, {
      maxHeight: '600px',
      maxWidth: '400px'
    });

    marks.state.activeModes['color-palette'] = panelId;

    return {
      success: true,
      mode: 'color-palette',
      panelId: panelId,
      uniqueColors: colorArray.length,
      colors: marks.capList(colorArray, marks.RETURN_LIST_CAP),
      capped: colorArray.length > marks.RETURN_LIST_CAP
    };
  }

  function showSpacingScale() {
    var elements = pageDom.queryAll('*');
    var spacing = {};

    for (var i = 0; i < Math.min(elements.length, 500); i++) {
      var computed = pageDom.computed(elements[i]);

      [computed.marginTop, computed.marginRight, computed.marginBottom, computed.marginLeft,
       computed.paddingTop, computed.paddingRight, computed.paddingBottom, computed.paddingLeft].forEach(function(val) {
        if (val && val !== '0px') {
          spacing[val] = (spacing[val] || 0) + 1;
        }
      });
    }

    var spacingArray = [];
    for (var s in spacing) {
      spacingArray.push({ value: s, count: spacing[s] });
    }

    spacingArray.sort(function(a, b) {
      return parseFloat(a.value) - parseFloat(b.value);
    });

    var html = '<div style="font-family: monospace; font-size: 12px;">';
    html += '<div style="margin-bottom: 12px; font-weight: bold;">Found ' + spacingArray.length + ' spacing values</div>';

    for (var j = 0; j < Math.min(spacingArray.length, 40); j++) {
      var item = spacingArray[j];
      var px = parseFloat(item.value);
      var rem = (px / 16).toFixed(2);

      html += '<div style="display: flex; justify-content: space-between; margin-bottom: 4px; padding: 4px; border-bottom: 1px solid #eee;">';
      html += '<div style="display: flex; gap: 12px;">';
      html += '<span style="width: 60px; font-weight: bold;">' + marks.escapeHtml(item.value) + '</span>';
      html += '<span style="width: 60px; color: #666;">' + rem + 'rem</span>';
      html += '</div>';
      html += '<span style="color: #666;">' + item.count + '×</span>';
      html += '</div>';
    }

    html += '</div>';

    var panelId = marks.createPanel('Spacing Scale', html, {
      maxHeight: '600px',
      maxWidth: '350px',
      top: '20px',
      right: '440px'
    });

    marks.state.activeModes['spacing-scale'] = panelId;

    return {
      success: true,
      mode: 'spacing-scale',
      panelId: panelId,
      uniqueValues: spacingArray.length,
      values: marks.capList(spacingArray, 40), // panel renders 40; return matches
      capped: spacingArray.length > 40
    };
  }

  return {
    showColorPalette: showColorPalette,
    showSpacingScale: showSpacingScale
  };
});
