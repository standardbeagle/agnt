// Colours, layers, icons and panel sizes that Inspect draws with.
window.__devtool_style_editor_part('theme', [], function() {
  'use strict';

  var PANEL_DEFAULT_WIDTH = 360;
  var PANEL_MIN_WIDTH = 320;
  var PANEL_MAX_WIDTH = 560;
  var PANEL_NARROW_THRESHOLD = 400;

  // Shared z-index layer scale (see ui-tokens.js) with load-failure fallbacks.
  var SE_Z = window.__devtoolTokens ? window.__devtoolTokens.z : {
    highlight: 2147483640,
    overlay: 2147483642,
    annotation: 2147483643,
    panel: 2147483644,
    toast: 2147483646,
    critical: 2147483647
  };

  // Design tokens matching indicator.js visual language. Colors come from the
  // shared ui-tokens module (light/dark picked at load via
  // prefers-color-scheme); fallback literals only cover the defensive
  // "ui-tokens failed to load" case.
  var TOKENS = {
    colors: (window.__devtoolTokens && window.__devtoolTokens.theme()) || {
      primary: '#6366f1',
      primaryDark: '#4f46e5',
      surface: '#ffffff',
      surfaceAlt: '#f8fafc',
      border: '#e2e8f0',
      text: '#1e293b',
      textMuted: '#64748b',
      textInverse: '#ffffff',
      warningFg: '#b45309',
      warningBg: 'rgba(245, 158, 11, 0.14)',
      warningBorder: 'rgba(245, 158, 11, 0.40)',
      error: '#ef4444'
    },
    radius: {
      sm: '6px',
      md: '10px',
      lg: '14px'
    },
    shadow: {
      lg: '0 10px 40px rgba(0,0,0,0.15)'
    },
    spacing: {
      xs: '4px',
      sm: '8px',
      md: '12px',
      lg: '16px'
    }
  };

  // SVG icons (inline, matching indicator.js patterns)
  var ICONS = {
    pin: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 11V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7"/><path d="M5 17h14"/><path d="M7 11l-2 6h14l-2-6"/></svg>',
    pinFilled: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 11V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7"/><path d="M5 17h14"/><path d="M7 11l-2 6h14l-2-6"/></svg>',
    selectMatching: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    reselect: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-dasharray="4 2" d="M20 9V3H3v17h6"/><path d="M10 10l11 4-5 2-2 5z"/></svg>',
    close: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    chevron: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>'
  };

  return {
    PANEL_DEFAULT_WIDTH: PANEL_DEFAULT_WIDTH,
    PANEL_MIN_WIDTH: PANEL_MIN_WIDTH,
    PANEL_MAX_WIDTH: PANEL_MAX_WIDTH,
    PANEL_NARROW_THRESHOLD: PANEL_NARROW_THRESHOLD,
    SE_Z: SE_Z,
    TOKENS: TOKENS,
    ICONS: ICONS
  };
});
