// Showing the page's structure: semantics, containers, grid, flex, gaps, stacking.
window.__devtool_part('diagnostics/structure-views', ['diagnostics/marks'], function(marks) {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  
  function outlineAll() {
    var css = [
      '.__devtool-outline-all * {',
      '  outline: 1px solid ' + marks.COLORS.red + ' !important;',
      '  outline-offset: -1px !important;',
      '}',
      '.__devtool-outline-all * * {',
      '  outline-color: ' + marks.COLORS.green + ' !important;',
      '}',
      '.__devtool-outline-all * * * {',
      '  outline-color: ' + marks.COLORS.blue + ' !important;',
      '}',
      '.__devtool-outline-all * * * * {',
      '  outline-color: ' + marks.COLORS.yellow + ' !important;',
      '}',
      '.__devtool-outline-all * * * * * {',
      '  outline-color: ' + marks.COLORS.cyan + ' !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'outline-all');
    pageDom.body().classList.add('__devtool-outline-all');

    return { success: true, mode: 'outline-all' };
  }

  function showSemanticElements() {
    var css = [
      '.__devtool-semantic div { outline: 2px solid ' + marks.COLORS.red + ' !important; }',
      '.__devtool-semantic span { outline: 2px solid ' + marks.COLORS.blue + ' !important; }',
      '.__devtool-semantic section { outline: 3px solid ' + marks.COLORS.green + ' !important; }',
      '.__devtool-semantic article { outline: 3px solid ' + marks.COLORS.purple + ' !important; }',
      '.__devtool-semantic header { outline: 3px solid ' + marks.COLORS.orange + ' !important; }',
      '.__devtool-semantic footer { outline: 3px solid ' + marks.COLORS.cyan + ' !important; }',
      '.__devtool-semantic nav { outline: 3px solid ' + marks.COLORS.magenta + ' !important; }',
      '.__devtool-semantic aside { outline: 3px solid ' + marks.COLORS.lime + ' !important; }',
      '.__devtool-semantic main { outline: 3px solid ' + marks.COLORS.pink + ' !important; }',
      '.__devtool-semantic p { outline: 1px dotted ' + marks.COLORS.yellow + ' !important; }'
    ].join('\n');

    marks.injectCSS(css, 'semantic');
    pageDom.body().classList.add('__devtool-semantic');

    return {
      success: true,
      mode: 'semantic',
      legend: {
        div: marks.COLORS.red,
        span: marks.COLORS.blue,
        section: marks.COLORS.green,
        article: marks.COLORS.purple,
        header: marks.COLORS.orange,
        footer: marks.COLORS.cyan,
        nav: marks.COLORS.magenta,
        aside: marks.COLORS.lime,
        main: marks.COLORS.pink,
        p: marks.COLORS.yellow
      }
    };
  }

  function showContainers() {
    var css = [
      '.__devtool-containers .container,',
      '.__devtool-containers .wrapper,',
      '.__devtool-containers [class*="container"],',
      '.__devtool-containers [class*="wrapper"] {',
      '  outline: 3px dashed ' + marks.COLORS.orange + ' !important;',
      '  background: rgba(255, 136, 0, 0.05) !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'containers');
    pageDom.body().classList.add('__devtool-containers');

    return { success: true, mode: 'containers' };
  }

  function showGrid(options) {
    options = options || {};
    var color = options.color || 'rgba(255, 0, 0, 0.2)';
    var gapColor = options.gapColor || 'rgba(0, 255, 0, 0.3)';

    var css = [
      '.__devtool-grid [style*="display: grid"],',
      '.__devtool-grid [style*="display:grid"],',
      '.__devtool-grid .grid {',
      '  outline: 2px solid ' + marks.COLORS.purple + ' !important;',
      '  background-image: repeating-linear-gradient(90deg, ' + color + ' 0px, transparent 1px, transparent 100%) !important;',
      '  position: relative !important;',
      '}',
      '.__devtool-grid [style*="display: grid"]::before,',
      '.__devtool-grid [style*="display:grid"]::before,',
      '.__devtool-grid .grid::before {',
      '  content: "GRID" !important;',
      '  position: absolute !important;',
      '  top: 0 !important;',
      '  left: 0 !important;',
      '  background: ' + marks.COLORS.purple + ' !important;',
      '  color: white !important;',
      '  padding: 2px 6px !important;',
      '  font-size: 10px !important;',
      '  font-weight: bold !important;',
      '  z-index: 1 !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'grid');
    pageDom.body().classList.add('__devtool-grid');

    return { success: true, mode: 'grid', options: options };
  }

  function showFlexbox(options) {
    options = options || {};

    var css = [
      '.__devtool-flexbox [style*="display: flex"],',
      '.__devtool-flexbox [style*="display:flex"],',
      '.__devtool-flexbox .flex {',
      '  outline: 2px solid ' + marks.COLORS.cyan + ' !important;',
      '  background: rgba(0, 255, 255, 0.05) !important;',
      '  position: relative !important;',
      '}',
      '.__devtool-flexbox [style*="display: flex"]::before,',
      '.__devtool-flexbox [style*="display:flex"]::before,',
      '.__devtool-flexbox .flex::before {',
      '  content: "FLEX" !important;',
      '  position: absolute !important;',
      '  top: 0 !important;',
      '  right: 0 !important;',
      '  background: ' + marks.COLORS.cyan + ' !important;',
      '  color: black !important;',
      '  padding: 2px 6px !important;',
      '  font-size: 10px !important;',
      '  font-weight: bold !important;',
      '  z-index: 1 !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'flexbox');
    pageDom.body().classList.add('__devtool-flexbox');

    return { success: true, mode: 'flexbox', options: options };
  }

  function showGaps(options) {
    options = options || {};

    var css = [
      '.__devtool-gaps [style*="gap"],',
      '.__devtool-gaps [style*="grid-gap"],',
      '.__devtool-gaps [style*="column-gap"],',
      '.__devtool-gaps [style*="row-gap"] {',
      '  outline: 2px dashed ' + marks.COLORS.lime + ' !important;',
      '}',
      '.__devtool-gaps [style*="gap"]::after,',
      '.__devtool-gaps [style*="grid-gap"]::after {',
      '  content: "HAS GAPS" !important;',
      '  position: absolute !important;',
      '  bottom: 0 !important;',
      '  left: 0 !important;',
      '  background: ' + marks.COLORS.lime + ' !important;',
      '  color: black !important;',
      '  padding: 2px 6px !important;',
      '  font-size: 10px !important;',
      '  font-weight: bold !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'gaps');
    pageDom.body().classList.add('__devtool-gaps');

    return { success: true, mode: 'gaps', options: options };
  }

  // ============================================================================
  // STACKING & LAYERING DIAGNOSTICS
  // ============================================================================

  function showStacking() {
    var elements = pageDom.queryAll('*');
    var zIndexElements = [];

    for (var i = 0; i < elements.length; i++) {
      var zIndex = pageDom.computed(elements[i]).zIndex;
      if (zIndex !== 'auto' && zIndex !== '0') {
        // Selector only — no live node in the return value (a DOM element
        // JSON.stringifies to {} and bloats the exec result).
        zIndexElements.push({
          zIndex: parseInt(zIndex, 10),
          selector: utils.generateSelector(elements[i])
        });
      }
    }

    zIndexElements.sort(function(a, b) { return b.zIndex - a.zIndex; });

    var css = [
      '.__devtool-stacking [style*="z-index"] {',
      '  box-shadow: 0 0 0 3px ' + marks.COLORS.orange + ' !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'stacking');
    pageDom.body().classList.add('__devtool-stacking');

    return {
      success: true,
      mode: 'stacking',
      total: zIndexElements.length,
      zIndexElements: marks.capList(zIndexElements, marks.RETURN_LIST_CAP),
      capped: zIndexElements.length > marks.RETURN_LIST_CAP
    };
  }

  function opacity(level) {
    level = level || 0.5;

    var css = [
      '.__devtool-opacity * {',
      '  opacity: ' + level + ' !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'opacity');
    pageDom.body().classList.add('__devtool-opacity');

    return { success: true, mode: 'opacity', level: level };
  }

  function showPositioned() {
    var css = [
      '.__devtool-positioned [style*="position: absolute"],',
      '.__devtool-positioned [style*="position:absolute"] {',
      '  outline: 3px solid ' + marks.COLORS.red + ' !important;',
      '}',
      '.__devtool-positioned [style*="position: fixed"],',
      '.__devtool-positioned [style*="position:fixed"] {',
      '  outline: 3px solid ' + marks.COLORS.orange + ' !important;',
      '}',
      '.__devtool-positioned [style*="position: sticky"],',
      '.__devtool-positioned [style*="position:sticky"] {',
      '  outline: 3px solid ' + marks.COLORS.purple + ' !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'positioned');
    pageDom.body().classList.add('__devtool-positioned');

    return {
      success: true,
      mode: 'positioned',
      legend: {
        absolute: marks.COLORS.red,
        fixed: marks.COLORS.orange,
        sticky: marks.COLORS.purple
      }
    };
  }

  return {
    outlineAll: outlineAll,
    showSemanticElements: showSemanticElements,
    showContainers: showContainers,
    showGrid: showGrid,
    showFlexbox: showFlexbox,
    showGaps: showGaps,
    showStacking: showStacking,
    opacity: opacity,
    showPositioned: showPositioned
  };
});
