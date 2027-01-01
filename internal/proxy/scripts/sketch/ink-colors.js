// Ink and dock colors, chosen against the page's background.
window.__devtool_part('sketch/ink-colors', [], function() {
  'use strict';

  var T = window.__devtoolTokens || null;

  
  // Default ink follows the page theme: #1e1e1e is invisible on dark UIs,
  // which are most of what this tool gets opened on.
  var STROKE_ON_LIGHT_BG = '#1e1e1e';
  var STROKE_ON_DARK_BG = '#e8e9ee';

  // The user's ink is its own palette, not the semantic status colours: a
  // red box is "look here", not "error". Each hue keeps >= 3:1 against both
  // white and #0f172a once the halo is drawn under it.
  var INK = [
    { name: 'Page ink', color: null, key: '1' }, // resolved from the page
    { name: 'Red', color: '#f43f5e', key: '2' },
    { name: 'Amber', color: '#f59e0b', key: '3' },
    { name: 'Green', color: '#10b981', key: '4' },
    { name: 'Blue', color: '#3b82f6', key: '5' }
  ];

  // pageColor: the first opaque background up the body chain of the page
  // this frame shows, as {r, g, b}, or null when nothing is painted.
  function pageColor() {
    var doc = document;
    try {
      var ctx = window.__devtool_context;
      var f = ctx && ctx.role === 'chrome' && ctx.contentFrame && ctx.contentFrame();
      if (f && f.contentDocument && f.contentDocument.body) doc = f.contentDocument;
    } catch (e) { /* fall back to this document */ }
    var el = doc.body;
    while (el) {
      var bg = '';
      try { bg = doc.defaultView.getComputedStyle(el).backgroundColor; } catch (e) { break; }
      var m = bg && bg.match(/[\d.]+/g);
      // rgb() carries 3 components (opaque), rgba() 4; transparent is rgba(0,0,0,0)
      if (m && m.length >= 3 && (m.length === 3 || parseFloat(m[3]) > 0.05)) {
        return { r: +m[0], g: +m[1], b: +m[2] };
      }
      el = el.parentElement;
    }
    return null;
  }

  function luminance(c) {
    return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
  }

  function pageIsDark() {
    var c = pageColor();
    return c ? luminance(c) < 0.5 : false;
  }

  function defaultStrokeForPage() {
    return pageIsDark() ? STROKE_ON_DARK_BG : STROKE_ON_LIGHT_BG;
  }

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(hex || ''));
    return m ? { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) } : null;
  }

  function rgba(c, a) {
    return 'rgba(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ', ' + a + ')';
  }

  // pageBackgroundColor: the page's own background as a CSS colour, for the
  // ink halo and for a sketch-only image with no page capture under it.
  function pageBackgroundColor() {
    var c = pageColor();
    if (c) return rgba(c, 1);
    return '#ffffff';
  }

  function swatchColors() {
    return INK.map(function(s) {
      return { name: s.name, color: s.color || defaultStrokeForPage(), key: s.key };
    });
  }

  // Chrome colours the canvas needs as concrete values (canvas cannot read
  // var()). The kit's palette for the current host scheme.
  function chrome() {
    var c = T && T.theme ? T.theme() : null;
    return {
      accent: (c && (c.accent || c.primary)) || '#6366f1',
      success: (c && (c.successFg || c.success)) || '#16a34a',
      surface: (c && c.surface) || '#ffffff',
      text: (c && c.text) || '#0f172a'
    };
  }

  return {
    STROKE_ON_LIGHT_BG: STROKE_ON_LIGHT_BG,
    luminance: luminance,
    defaultStrokeForPage: defaultStrokeForPage,
    hexToRgb: hexToRgb,
    rgba: rgba,
    pageBackgroundColor: pageBackgroundColor,
    swatchColors: swatchColors,
    chrome: chrome
  };
});
