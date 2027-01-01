// Showing what a person can do: controls, focus order, click targets, the viewport.
window.__devtool_part('diagnostics/use-views', ['diagnostics/marks'], function(marks) {
  'use strict';

  var pageDom = window.__devtool_page;

  
  function showInteractive() {
    var css = [
      '.__devtool-interactive a,',
      '.__devtool-interactive button,',
      '.__devtool-interactive input,',
      '.__devtool-interactive select,',
      '.__devtool-interactive textarea,',
      '.__devtool-interactive [onclick],',
      '.__devtool-interactive [role="button"] {',
      '  outline: 2px solid ' + marks.COLORS.lime + ' !important;',
      '  background: rgba(136, 255, 0, 0.2) !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'interactive');
    pageDom.body().classList.add('__devtool-interactive');

    return { success: true, mode: 'interactive' };
  }

  function showFocusOrder() {
    var focusable = pageDom.queryAll('a, button, input, select, textarea, [tabindex]:not([tabindex="-1"])');
    var css = [];

    for (var i = 0; i < Math.min(focusable.length, 50); i++) {
      var el = focusable[i];
      el.setAttribute('data-focus-order', i + 1);

      css.push([
        '.__devtool-focus-order [data-focus-order="' + (i + 1) + '"]::before {',
        '  content: "' + (i + 1) + '" !important;',
        '  position: absolute !important;',
        '  top: -10px !important;',
        '  left: -10px !important;',
        '  background: ' + marks.COLORS.red + ' !important;',
        '  color: white !important;',
        '  width: 20px !important;',
        '  height: 20px !important;',
        '  border-radius: 50% !important;',
        '  display: flex !important;',
        '  align-items: center !important;',
        '  justify-content: center !important;',
        '  font-size: 10px !important;',
        '  font-weight: bold !important;',
        '  z-index: 999999 !important;',
        '}'
      ].join('\n'));
    }

    marks.injectCSS(css.join('\n'), 'focus-order');
    pageDom.body().classList.add('__devtool-focus-order');

    return { success: true, mode: 'focus-order', count: focusable.length };
  }

  function showClickTargets() {
    var css = [
      '.__devtool-click-targets a,',
      '.__devtool-click-targets button,',
      '.__devtool-click-targets [onclick] {',
      '  min-width: 44px !important;',
      '  min-height: 44px !important;',
      '  outline: 1px dashed ' + marks.COLORS.orange + ' !important;',
      '}'
    ].join('\n');

    marks.injectCSS(css, 'click-targets');
    pageDom.body().classList.add('__devtool-click-targets');

    return { success: true, mode: 'click-targets' };
  }

  // ============================================================================
  // RESPONSIVE DIAGNOSTICS
  // ============================================================================

  function showViewportInfo() {
    var info = [
      'Viewport: ' + window.innerWidth + ' × ' + window.innerHeight,
      'Screen: ' + window.screen.width + ' × ' + window.screen.height,
      'Device Pixel Ratio: ' + window.devicePixelRatio
    ].join('<br>');

    var panelId = marks.createPanel('Viewport Info', info, {
      top: '80px',
      right: '20px',
      maxWidth: '300px'
    });

    marks.state.activeModes['viewport-info'] = panelId;

    return {
      success: true,
      mode: 'viewport-info',
      panelId: panelId,
      width: window.innerWidth,
      height: window.innerHeight
    };
  }

  return {
    showInteractive: showInteractive,
    showFocusOrder: showFocusOrder,
    showClickTargets: showClickTargets,
    showViewportInfo: showViewportInfo
  };
});
