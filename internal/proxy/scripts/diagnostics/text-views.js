// Showing the page's text: its typography and its bounds.
window.__devtool_part('diagnostics/text-views', ['diagnostics/marks'], function(marks) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  
  function showTypographyPanel() {
    var elements = pageDom.queryAll('p, h1, h2, h3, h4, h5, h6, span, a, li, td, th, label, button');
    var styles = {};

    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var computed = pageDom.computed(el);

      var key = [
        computed.fontSize,
        computed.fontFamily.split(',')[0].replace(/['"]/g, ''),
        computed.fontWeight,
        computed.lineHeight,
        computed.color
      ].join('|');

      if (!styles[key]) {
        styles[key] = {
          fontSize: computed.fontSize,
          fontFamily: computed.fontFamily.split(',')[0].replace(/['"]/g, ''),
          fontWeight: computed.fontWeight,
          lineHeight: computed.lineHeight,
          color: computed.color,
          count: 0,
          elements: []
        };
      }

      styles[key].count++;
      if (styles[key].elements.length < 3) {
        styles[key].elements.push(utils.generateSelector(el));
      }
    }

    var styleArray = [];
    for (var styleKey in styles) {
      styleArray.push(styles[styleKey]);
    }

    styleArray.sort(function(a, b) { return b.count - a.count; });

    var html = '<div style="font-family: monospace; font-size: 12px;">';
    html += '<div style="margin-bottom: 12px; font-size: 14px; font-weight: bold;">Found ' + styleArray.length + ' unique text styles</div>';

    for (var j = 0; j < styleArray.length; j++) {
      var style = styleArray[j];
      var status = style.count > 10 ? '✓' : (style.count === 1 ? '✗' : '⚠');
      var statusColor = style.count > 10 ? '#22c55e' : (style.count === 1 ? '#ef4444' : '#f59e0b');

      html += '<div style="margin-bottom: 16px; padding: 12px; border: 1px solid #e5e7eb; border-radius: 4px;">';
      html += '<div style="display: flex; justify-content: space-between; margin-bottom: 8px;">';
      html += '<span style="font-weight: bold;">' + marks.escapeHtml(style.fontSize) + ' / ' + marks.escapeHtml(style.fontFamily) + ' / ' + marks.escapeHtml(style.fontWeight) + '</span>';
      html += '<span style="color: ' + statusColor + ';">' + status + ' ' + style.count + '×</span>';
      html += '</div>';
      html += '<div style="font-size: ' + marks.escapeHtml(style.fontSize) + '; font-family: ' + marks.escapeHtml(style.fontFamily) + '; font-weight: ' + marks.escapeHtml(style.fontWeight) + '; line-height: ' + marks.escapeHtml(style.lineHeight) + '; color: ' + marks.escapeHtml(style.color) + '; margin-bottom: 8px;">The quick brown fox jumps over the lazy dog</div>';
      html += '<div style="font-size: 10px; color: #666;">line-height: ' + marks.escapeHtml(style.lineHeight) + ' | color: ' + marks.escapeHtml(style.color) + '</div>';
      html += '</div>';
    }

    html += '</div>';

    var panelId = marks.createPanel('Typography Audit', html, { maxHeight: '600px', maxWidth: '500px' });
    marks.state.activeModes['typography-panel'] = panelId;

    return {
      success: true,
      mode: 'typography-panel',
      panelId: panelId,
      uniqueStyles: styleArray.length,
      styles: marks.capList(styleArray, marks.RETURN_LIST_CAP),
      capped: styleArray.length > marks.RETURN_LIST_CAP
    };
  }

  function highlightInconsistentText() {
    var elements = pageDom.queryAll('p, h1, h2, h3, h4, h5, h6, span, a, li');
    var fontSizes = {};

    for (var i = 0; i < elements.length; i++) {
      var size = pageDom.computed(elements[i]).fontSize;
      fontSizes[size] = (fontSizes[size] || 0) + 1;
    }

    var css = [];
    for (var size in fontSizes) {
      if (fontSizes[size] === 1) {
        css.push('.__devtool-inconsistent-text [style*="font-size: ' + size + '"] { outline: 2px solid ' + marks.COLORS.red + ' !important; }');
      }
    }

    if (css.length > 0) {
      marks.injectCSS(css.join('\n'), 'inconsistent-text');
      pageDom.body().classList.add('__devtool-inconsistent-text');
    }

    return { success: true, mode: 'inconsistent-text', oneOffStyles: css.length };
  }

  function showTextBounds() {
    var css = [
      '.__devtool-text-bounds p,',
      '.__devtool-text-bounds h1,',
      '.__devtool-text-bounds h2,',
      '.__devtool-text-bounds h3,',
      '.__devtool-text-bounds h4,',
      '.__devtool-text-bounds h5,',
      '.__devtool-text-bounds h6,',
      '.__devtool-text-bounds span,',
      '.__devtool-text-bounds a {',
      '  outline: 1px dotted ' + marks.COLORS.blue + ' !important;',
      '  background: rgba(0, 0, 255, 0.03) !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'text-bounds');
    pageDom.body().classList.add('__devtool-text-bounds');

    return { success: true, mode: 'text-bounds' };
  }

  return {
    showTypographyPanel: showTypographyPanel,
    highlightInconsistentText: highlightInconsistentText,
    showTextBounds: showTextBounds
  };
});
