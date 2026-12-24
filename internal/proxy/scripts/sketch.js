// Sketch Mode for DevTool
//
// Draw on the live page: boxes, ellipses, arrows, freehand and notes, then
// attach the drawing (plus a picture of the page under it and a readable
// digest of what each shape means) to the next message to the agent.
//
// The drawing is aware of the page it sits on. While a box or arrow is being
// drawn its edges snap (6px) to page element edges, to the other boxes and to
// equal gaps, with 1px guides, gap pills and a live size readout; a target-
// lock tag says what the shape will mean ("Around div.card “Revenue”", "New
// · below div.panel “Recent invoices”"). Alt draws free; Shift squares.
//
// The chrome is the kit's mode shell (ui-kit.js): one compact dock placed
// where it covers the least of the host page, a quiet hint pill, the shared
// Escape / Mod+Enter / focus contract. Escape is staged: it finishes text,
// cancels a stroke, clears the selection, then asks once before discarding.
//
// The sketch does not vanish on attach. Its geometry is kept (per tab, per
// path) and, on the first reload after it was attached, ghosts back over the
// page with a measured verdict per box ("✓ Built here · Δ6px"); the panel or
// the user can re-show it any time with window.__devtool_sketch.compare().
// Every verdict is a fresh measurement of the live DOM against what was under
// the box when it was drawn; nothing is inferred from agent state.

(function() {
  'use strict';

  var core = window.__devtool_core;
  var T = window.__devtoolTokens || null;
  var V = T ? T.vars : null;
  var SK_Z = T ? T.z : { overlay: 2147483600, annotation: 2147483620, panel: 2147483644, toast: 2147483645, critical: 2147483647 };

  function kit() { return window.__devtoolKit || null; }

  // ==========================================================================
  // INK AND PAGE COLOUR
  // ==========================================================================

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

  // ==========================================================================
  // STATE
  // ==========================================================================

  var sketchState = {
    isActive: false,
    container: null,
    canvas: null,
    ctx: null,
    shell: null,
    toolbar: null,
    backgroundImage: null, // Captured page screenshot (only when backgroundMode === 'capture')
    backgroundMode: 'none', // 'none' | 'capture' | 'solid' — default transparent so live page shows through
    backgroundOpacity: 0.4, // Overlay/solid alpha (0..1)
    invertBackground: false, // Invert captured page colors (dark-mode-like)
    showGrid: false, // Dot grid is opt-in (More > Grid, or G): the live page stays crisp

    // Drawing state
    tool: 'rectangle',
    isDrawing: false,
    startPoint: null,
    currentElement: null,

    // Elements
    elements: [],
    selectedElements: [],
    hoveredElement: null,

    // History for undo/redo
    history: [],
    historyIndex: -1,

    // View transform
    offsetX: 0,
    offsetY: 0,
    scale: 1,

    // Tool settings
    strokeColor: '#1e1e1e',
    fillColor: 'transparent',
    strokeWidth: 4, // M preset: reads at 1080p
    fontSize: 24, // M preset: legible at 1080p
    fontFamily: null, // resolved per text: hand face for notes, UI sans for labels
    roughness: 0, // 0 = clean (default), 1 = sketchy (More > Sketchy)

    // Page awareness
    snap: true, // snap to page edges, other boxes and equal gaps (Alt bypasses)
    guides: [], // live 1px guides [{x1, y1, x2, y2}]
    pills: [], // live gap pills [{x, y, text}]
    snapCache: null, // page rects for the current gesture
    dockEdge: 'top',

    // Clipboard
    clipboard: null,

    // Selection
    selectionBox: null,
    isDragging: false,
    isResizing: false,
    resizeHandle: null,
    dragStartPos: null,

    // Voice annotation
    voiceBtn: null,
    isVoiceListening: false,
    voiceAnnotationPos: null,

    // Annotation counter for numbered markers
    annotationCounter: 1,

    sketchId: null
  };

  // Tool definitions: name, kit icon, shortcut. The six drawing tools live
  // in the dock; Pin and Eraser in More.
  var TOOLS = {
    select: { name: 'Select', icon: 'pointer', key: 'V' },
    rectangle: { name: 'Box', icon: 'square', key: 'R' },
    ellipse: { name: 'Ellipse', icon: 'circle', key: 'O' },
    arrow: { name: 'Arrow', icon: 'arrow', key: 'A' },
    freedraw: { name: 'Pen', icon: 'pen', key: 'P' },
    text: { name: 'Text', icon: 'type', key: 'T' },
    marker: { name: 'Pin', icon: null, key: 'M' },
    eraser: { name: 'Eraser', icon: 'eraser', key: 'E' },
    room: { name: 'Make room', icon: null, key: 'K' }
  };
  var DOCK_TOOLS = ['select', 'rectangle', 'ellipse', 'arrow', 'freedraw', 'text'];
  // Single-key tool shortcuts (kept as a map for voice and docs).
  var TOOL_KEYS = {};
  Object.keys(TOOLS).forEach(function(id) { TOOL_KEYS[id] = TOOLS[id].key; });

  // A map pin in the kit's outline style (24 grid, 1.75 stroke).
  var PIN_SVG = '<svg class="agnt-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 21s-6.5-5.8-6.5-11a6.5 6.5 0 0 1 13 0c0 5.2-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.25"/></svg>';

  var STROKE_PRESETS = [{ id: 'S', width: 2, name: 'Thin' }, { id: 'M', width: 4, name: 'Medium' }, { id: 'L', width: 6, name: 'Bold' }];
  var FONT_PRESETS = [{ id: 'S', size: 18 }, { id: 'M', size: 24 }, { id: 'L', size: 32 }];

  // Shapes that enclose an area (they take labels, snap, and resize).
  var BOXY = { rectangle: 1, ellipse: 1, note: 1, button: 1, input: 1, image: 1 };

  var SNAP_TOL = 6;

  // ==========================================================================
  // TYPE: one hand face for notes, the UI sans for labels
  // ==========================================================================

  // Notes are written in Caveat (SIL Open Font License 1.1, (c) 2014 The
  // Caveat Project Authors), a 600-weight Latin subset embedded below and
  // registered as 'agnt-hand' on first use. Labels inside boxes use the kit's
  // UI sans at 600 so a wireframe reads as UI, not handwriting. The same
  // family, weight and metrics drive the inline editor, the canvas and the
  // exported PNG.
  var HAND_FAMILY = '"agnt-hand", "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive';
  var SANS_FAMILY = (T && T.font && T.font.sans) || 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  var MONO_FAMILY = (T && T.font && T.font.mono) || 'ui-monospace, Menlo, Consolas, monospace';
  var handFont = { state: 'idle', promise: null, face: null, owners: new Set() };

  // Cache the face, but keep it out of the page's font list between uses.
  function releaseHandFont(owner) {
    handFont.owners.delete(owner);
    if (!handFont.owners.size && handFont.face) document.fonts.delete(handFont.face);
  }

  function loadHandFont(owner) {
    handFont.owners.add(owner);
    if (handFont.face) document.fonts.add(handFont.face);
    if (handFont.state !== 'idle') return handFont.promise;
    if (typeof FontFace !== 'function' || !document.fonts || typeof document.fonts.add !== 'function') {
      handFont.state = 'unavailable';
      console.warn('[DevTool] sketch: FontFace unavailable; notes use the system handwriting fallback');
      return null;
    }
    try {
      var face = new FontFace('agnt-hand', 'url(data:font/woff2;base64,' + HAND_WOFF2 + ')', { weight: '600', style: 'normal' });
      document.fonts.add(face);
      handFont.face = face;
      handFont.state = 'loading';
      handFont.promise = face.load().then(function() {
        handFont.state = 'ready';
        remeasureText();
        if (sketchState.isActive) render();
      }, function(err) {
        // A strict font-src CSP blocks data: fonts; say so, keep drawing.
        handFont.state = 'failed';
        console.warn('[DevTool] sketch: the note font did not load (' + (err && err.message || err) + '); notes use the system handwriting fallback');
      });
    } catch (err) {
      handFont.state = 'failed';
      console.warn('[DevTool] sketch: the note font could not be registered: ' + (err && err.message || err));
    }
    return handFont.promise;
  }

  function textFont(size, family) {
    return '600 ' + size + 'px ' + (family || HAND_FAMILY);
  }

  function lineHeight(size) { return Math.round(size * 1.25); }

  // ==========================================================================
  // ROUGHNESS (seeded, so the halo pass and the ink pass trace the same line
  // and a re-render never makes the drawing shimmer)
  // ==========================================================================

  var rngState = 1;
  function seed(str) {
    var h = 2166136261;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    rngState = (h >>> 0) || 1;
  }
  function rng() {
    rngState ^= rngState << 13; rngState >>>= 0;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5; rngState >>>= 0;
    return (rngState % 100000) / 100000;
  }

  var roughness = {
    jitter: function(value, amount) {
      if (sketchState.roughness === 0) return value;
      return value + (rng() - 0.5) * amount * sketchState.roughness;
    },

    line: function(ctx, x1, y1, x2, y2) {
      if (sketchState.roughness === 0) {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        return;
      }
      ctx.beginPath();
      var segments = Math.max(2, Math.floor(Math.hypot(x2 - x1, y2 - y1) / 20));
      ctx.moveTo(roughness.jitter(x1, 2), roughness.jitter(y1, 2));
      for (var i = 1; i <= segments; i++) {
        var t = i / segments;
        ctx.lineTo(roughness.jitter(x1 + (x2 - x1) * t, 2), roughness.jitter(y1 + (y2 - y1) * t, 2));
      }
      ctx.stroke();
    },

    rect: function(ctx, x, y, w, h, fill, radius) {
      if (sketchState.roughness === 0) {
        roundRectPath(ctx, x, y, w, h, radius || 0);
        if (fill && fill !== 'transparent') { ctx.fillStyle = fill; ctx.fill(); }
        ctx.stroke();
        return;
      }
      if (fill && fill !== 'transparent') {
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
      }
      roughness.line(ctx, x, y, x + w, y);
      roughness.line(ctx, x + w, y, x + w, y + h);
      roughness.line(ctx, x + w, y + h, x, y + h);
      roughness.line(ctx, x, y + h, x, y);
    },

    ellipse: function(ctx, cx, cy, rx, ry, fill) {
      if (fill && fill !== 'transparent') {
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (sketchState.roughness === 0) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        return;
      }
      ctx.beginPath();
      var segments = 36;
      for (var i = 0; i <= segments; i++) {
        var angle = (i / segments) * Math.PI * 2;
        var x = cx + rx * Math.cos(angle);
        var y = cy + ry * Math.sin(angle);
        if (i === 0) ctx.moveTo(roughness.jitter(x, 2), roughness.jitter(y, 2));
        else ctx.lineTo(roughness.jitter(x, 2), roughness.jitter(y, 2));
      }
      ctx.stroke();
    }
  };

  function roundRectPath(ctx, x, y, w, h, r) {
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    if (r) ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    if (r) ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    if (r) ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    if (r) ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  // Element class
  function newId() {
    return 'el_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  }

  function createElement(type, props) {
    return {
      id: newId(),
      type: type,
      x: props.x || 0,
      y: props.y || 0,
      width: props.width || 0,
      height: props.height || 0,
      strokeColor: props.strokeColor || sketchState.strokeColor,
      fillColor: props.fillColor || sketchState.fillColor,
      strokeWidth: props.strokeWidth || sketchState.strokeWidth,
      roughness: props.roughness !== undefined ? props.roughness : sketchState.roughness,
      text: props.text || '',
      fontSize: props.fontSize || sketchState.fontSize,
      fontFamily: props.fontFamily || sketchState.fontFamily || HAND_FAMILY,
      points: props.points || [], // For freedraw
      rotation: props.rotation || 0,
      locked: false,
      opacity: props.opacity || 1
    };
  }

  // ==========================================================================
  // STYLES (one private sheet, all colours and type from the kit tokens)
  // ==========================================================================

  function v(name, fallback) { return (V && V[name]) || fallback; }
  function typeCss(role, fallback) { return T && T.typeCss ? T.typeCss(role) : fallback; }

  function sheet() {
    var r = [];
    var raised = T && T.material ? T.material('raised') : 'background: #fff; border: 1px solid #ddd;';
    var floating = T && T.material ? T.material('floating') : raised;
    r.push('#__devtool-sketch { position: fixed; inset: 0; z-index: ' + SK_Z.panel + '; background: transparent; font-family: ' + SANS_FAMILY + '; }');
    r.push('#__devtool-sketch-canvas { position: absolute; top: 0; left: 0; cursor: crosshair; touch-action: none; }');
    // The dock: the kit shell, narrowed. Tool buttons are 32px.
    r.push('#__devtool-sketch .agnt-shell { max-width: min(600px, calc(100vw - 24px)); }');
    r.push('#__devtool-sketch .agnt-shell-tools .agnt-btn[data-icon-only] { width: 32px; height: 32px; }');
    r.push('#__devtool-sketch .agnt-shell-tools .agnt-btn[data-tool][aria-pressed="true"] .agnt-icon { color: var(--sk-ink, currentColor); }');
    r.push('#__devtool-sketch .sk-sep { width: 1px; align-self: stretch; margin: 6px 2px; background: ' + v('hairline', 'rgba(127,127,127,.3)') + '; flex-shrink: 0; }');
    r.push('.sk-styleface { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; }');
    r.push('.sk-styleface-dot { width: 14px; height: 14px; border-radius: 50%; box-shadow: 0 0 0 1px ' + v('shieldOuter', 'rgba(0,0,0,.4)') + ', 0 0 0 2px ' + v('shieldInner', 'rgba(255,255,255,.5)') + '; }');
    r.push('.sk-styleface-bar { position: absolute; left: 1px; right: 1px; bottom: -3px; border-radius: 2px; background: currentColor; }');
    // Popovers hang off the dock and follow it when it is dragged.
    r.push('.sk-pop { box-sizing: border-box; position: absolute; top: calc(100% + 8px); z-index: 2; width: 264px; padding: 12px; border-radius: ' + ((T && T.radius && T.radius.md) || '10px') + '; ' + raised + ' ' + typeCss('control', 'font-size: 13px;') + ' }');
    r.push('.agnt-shell[data-edge="bottom"] .sk-pop { top: auto; bottom: calc(100% + 8px); }');
    r.push('.sk-pop[hidden] { display: none; }');
    r.push('.sk-pop-label { display: block; margin: 12px 0 6px; ' + typeCss('micro', 'font-size: 12px; font-weight: 600;') + ' color: ' + v('textMuted', '#64748b') + '; text-transform: uppercase; }');
    r.push('.sk-pop-label:first-child { margin-top: 0; }');
    r.push('.sk-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }');
    r.push('.__devtool-sketch-swatch { position: relative; box-sizing: border-box; width: 28px; height: 28px; padding: 0; border-radius: 50%; cursor: pointer; border: 1px solid ' + v('hairline', 'rgba(127,127,127,.35)') + '; background: var(--sk-swatch); display: inline-flex; align-items: center; justify-content: center; color: var(--sk-on, #fff); transition: transform ' + ((T && T.dur && T.dur.fast) || 120) + 'ms; }');
    r.push('.__devtool-sketch-swatch .agnt-icon { opacity: 0; }');
    r.push('.__devtool-sketch-swatch[aria-pressed="true"] { transform: scale(1.12); box-shadow: 0 0 0 2px ' + v('surface', '#fff') + ', 0 0 0 4px var(--sk-swatch); }');
    r.push('.__devtool-sketch-swatch[aria-pressed="true"] .agnt-icon { opacity: 1; }');
    r.push('.__devtool-sketch-swatch:focus-visible { outline: 2px solid ' + v('focus', '#6366f1') + '; outline-offset: 4px; }');
    r.push('.sk-seg { display: flex; gap: 2px; padding: 2px; border-radius: 8px; background: ' + v('surfaceInset', 'rgba(127,127,127,.12)') + '; }');
    r.push('.sk-seg button { flex: 1; height: 28px; padding: 0 6px; border: 0; border-radius: 6px; background: transparent; color: ' + v('textSecondary', '#475569') + '; cursor: pointer; font: inherit; font-variant-numeric: tabular-nums; white-space: nowrap; }');
    r.push('.sk-seg button[aria-pressed="true"] { background: ' + v('surface', '#fff') + '; color: ' + v('textStrong', '#0f172a') + '; box-shadow: 0 0 0 1px ' + v('selectedBorder', 'rgba(99,102,241,.4)') + ', ' + v('elev1', '0 1px 2px rgba(0,0,0,.1)') + '; }');
    r.push('.sk-seg button:focus-visible { outline: 2px solid ' + v('focus', '#6366f1') + '; outline-offset: 1px; }');
    r.push('.sk-menu-tools { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }');
    r.push('.sk-menu-tools .agnt-btn { justify-content: flex-start; width: 100%; }');
    r.push('.sk-keys { margin-top: 12px; ' + typeCss('caption', 'font-size: 12px;') + ' color: ' + v('textMuted', '#64748b') + '; }');
    // Hint pill (the kit's .agnt-hint), quiet once the user is drawing.
    r.push('#__devtool-sketch-hint { transition: opacity ' + ((T && T.dur && T.dur.slow) || 240) + 'ms; }');
    r.push('#__devtool-sketch-hint[data-quiet] { opacity: 0; }');
    r.push('#__devtool-sketch-hint[data-tone="warning"] { color: ' + v('warningFg', '#b45309') + '; }');
    // Live tags: size readout, target lock, interpretation, arrow relation.
    r.push('.sk-tag { position: absolute; z-index: 1; pointer-events: none; box-sizing: border-box; max-width: 420px; padding: 3px 8px; border-radius: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; ' +
      floating + ' ' + typeCss('caption', 'font-size: 12px;') + ' font-weight: 600; }');
    r.push('.sk-tag[data-kind="readout"] { font-family: ' + MONO_FAMILY + '; font-variant-numeric: tabular-nums; font-weight: 500; padding: 2px 6px; border-radius: 4px; }');
    r.push('.sk-tag[data-kind="lock"] { color: ' + v('accentFg', '#4338ca') + '; }');
    r.push('.sk-tag[hidden], .sk-lock[hidden] { display: none; }');
    r.push('.sk-lock { position: absolute; pointer-events: none; box-sizing: border-box; border: 1.5px dashed ' + v('accent', '#6366f1') + '; border-radius: 6px; box-shadow: 0 0 0 1px ' + v('shieldOuter', 'rgba(0,0,0,.35)') + '; }');
    r.push('.__devtool-sketch-text-input { position: absolute; background: transparent; border: none; border-bottom: 1.5px dashed currentColor; border-radius: 0; outline: none; padding: 0; margin: 0; min-width: 24px; caret-color: currentColor; }');
    r.push('.__devtool-sketch-text-input::placeholder { color: currentColor; opacity: 0.4; }');
    r.push('.sk-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }');
    // Ghost / compare.
    r.push('#__devtool-sketch-ghost { position: fixed; inset: 0; pointer-events: none; z-index: ' + SK_Z.annotation + '; transition: opacity ' + ((T && T.dur && T.dur.deliberate) || 360) + 'ms; }');
    r.push('#__devtool-sketch-ghost[data-leaving] { opacity: 0; }');
    r.push('#__devtool-sketch-ghost canvas { position: absolute; top: 0; left: 0; }');
    r.push('.sk-ghost-tag { position: absolute; transform: translateY(calc(-100% - 6px)); pointer-events: none; }');
    r.push('.sk-ghost-hit { position: absolute; box-sizing: border-box; border: 1.5px solid ' + v('successFg', '#15803d') + '; border-radius: 8px; box-shadow: 0 0 0 1px ' + v('shieldOuter', 'rgba(0,0,0,.35)') + ', 0 0 0 4px ' + v('successBg', 'rgba(22,163,74,.12)') + '; }');
    r.push('#__devtool-sketch-compare { box-sizing: border-box; position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: ' + SK_Z.panel + '; display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px); padding: 6px 6px 6px 12px; border-radius: ' + ((T && T.radius && T.radius.lg) || '14px') + '; ' + floating + ' ' + typeCss('meta', 'font-size: 13px;') + ' pointer-events: auto; font-family: ' + SANS_FAMILY + '; }');
    r.push('#__devtool-sketch-compare .sk-compare-text { color: ' + v('text', '#0f172a') + '; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }');
    r.push('#__devtool-sketch-compare .sk-compare-text b { font-weight: 600; color: ' + v('textStrong', '#0f172a') + '; }');
    r.push('#__devtool-sketch-compare .agnt-icon { color: ' + v('accent', '#6366f1') + '; flex-shrink: 0; }');
    return r.join('\n');
  }

  // ==========================================================================
  // INIT AND CHROME
  // ==========================================================================

  function init() {
    if (sketchState.container) return;
    var k = kit();
    if (!k || !k.modeShell) {
      // The kit loads before sketch in every bundle; without it there is no
      // dock to draw with. Say so where the user is looking.
      console.error('[DevTool] sketch: the UI kit (window.__devtoolKit) is missing; sketch mode cannot open');
      if (window.__devtool_toast && window.__devtool_toast.error) {
        window.__devtool_toast.error('Sketch mode could not open: agnt\'s UI kit did not load on this page.');
      }
      return;
    }
    // Theme-aware default ink — only while the factory default is untouched,
    // so a user's saved/chosen color is never overridden.
    if (sketchState.strokeColor === STROKE_ON_LIGHT_BG) {
      sketchState.strokeColor = defaultStrokeForPage();
    }
    if (sketchState.attached) {
      sketchState.attached = false;
      sketchState.sketchId = null;
      sketchState.elements = [];
      sketchState.selectedElements = [];
      sketchState.history = [];
      sketchState.historyIndex = -1;
      sketchState.blankPage = null;
    }
    if (!sketchState.sketchId) sketchState.sketchId = 'sk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    loadHandFont(sketchState);
    hideGhost(true);
    initSketchUI();
    // Warm html2canvas now: attaching composites the page under the sketch,
    // and the first load should not land on that click.
    if (typeof html2canvas === 'undefined' && typeof window.__devtool_ensureHtml2canvas === 'function') {
      try {
        window.__devtool_ensureHtml2canvas().then(null, function() {
          console.warn('[DevTool] html2canvas unavailable: sketches will attach without the page underneath');
        });
      } catch (e) { /* loader threw synchronously — attach falls back the same way */ }
    }
  }

  // Capture current page into sketchState.backgroundImage (More > Snapshot).
  function capturePageBackground(onDone) {
    if (typeof html2canvas === 'undefined') {
      if (typeof window.__devtool_ensureHtml2canvas === 'function') {
        window.__devtool_ensureHtml2canvas().then(function() {
          capturePageBackground(onDone);
        }, function() {
          console.warn('[DevTool] html2canvas not available');
          if (onDone) onDone(false);
        });
      } else {
        console.warn('[DevTool] html2canvas not available');
        if (onDone) onDone(false);
      }
      return;
    }
    var container = sketchState.container;
    var prevDisplay = container ? container.style.display : '';
    if (container) container.style.display = 'none';
    html2canvas(document.body, {
      scale: 1, useCORS: true, allowTaint: true, logging: false,
      width: window.innerWidth, height: window.innerHeight, x: window.scrollX, y: window.scrollY
    }).then(function(bgCanvas) {
      sketchState.backgroundImage = bgCanvas;
      if (container) container.style.display = prevDisplay;
      render();
      if (onDone) onDone(true);
    }).catch(function(err) {
      console.warn('[DevTool] Background capture failed:', err);
      if (container) container.style.display = prevDisplay;
      if (onDone) onDone(false);
    });
  }

  function isMacPlatform() {
    var k = kit();
    if (k && k.isMac) return k.isMac();
    try { return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || ''); } catch (e) { return false; }
  }

  function initSketchUI() {
    var container = document.createElement('div');
    container.id = '__devtool-sketch';
    sketchState.container = container;
    sketchState.ui = {};

    var style = document.createElement('style');
    style.id = '__devtool-sketch-styles';
    style.textContent = sheet();
    container.appendChild(style);

    var canvas = document.createElement('canvas');
    canvas.id = '__devtool-sketch-canvas';
    sketchState.canvas = canvas;
    sketchState.ctx = canvas.getContext('2d');
    sizeCanvas();
    container.appendChild(canvas);

    // Live tags over the canvas.
    var ui = sketchState.ui;
    ui.readout = tagEl('readout', '__devtool-sketch-readout');
    ui.lock = tagEl('lock', '__devtool-sketch-lock');
    ui.lockOutline = document.createElement('div');
    ui.lockOutline.className = 'sk-lock';
    ui.lockOutline.id = '__devtool-sketch-lock-outline';
    ui.lockOutline.hidden = true;
    container.appendChild(ui.lockOutline);
    container.appendChild(ui.readout);
    container.appendChild(ui.lock);

    // Mount into the devtool shadow root when available (style isolation);
    // fullscreen canvas + pointer events work identically in an open shadow
    // root because events are composed and coordinates are viewport-based.
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    mount.appendChild(container);

    createToolbar(container);
    createHint(container);
    setupEventListeners();

    sketchState.isActive = true;
    applyPreview();
    setTool(sketchState.tool || 'rectangle');
    refreshStyleBar();
    placeDock();
    render();
    console.log('[DevTool] Sketch mode activated');
  }

  function tagEl(kind, id) {
    var t = document.createElement('div');
    t.className = 'sk-tag';
    t.id = id;
    t.setAttribute('data-kind', kind);
    t.hidden = true;
    return t;
  }

  function sizeCanvas() {
    var c = sketchState.canvas;
    if (!c) return;
    var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    var w = window.innerWidth, h = window.innerHeight;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    sketchState.dpr = dpr;
  }

  function sep() {
    var s = document.createElement('span');
    s.className = 'sk-sep';
    s.setAttribute('aria-hidden', 'true');
    return s;
  }

  function createToolbar(container) {
    var k = kit();
    var ui = sketchState.ui;
    var shell = k.modeShell({
      mode: 'sketch',
      label: 'Sketch',
      icon: 'pen',
      id: '__devtool-sketch-toolbar',
      mount: container,
      primary: { label: 'Attach sketch', icon: 'paperclip', onClick: function() { saveAndClose(); } },
      onClose: function(reason) {
        if (!sketchState.shell) return; // close() is already tearing down
        sketchState.shell = null;
        close(reason);
      }
    });
    sketchState.shell = shell;
    sketchState.toolbar = shell.el;
    shell.el.setAttribute('aria-label', 'Sketch tools');

    // Attach: the dock's one primary action. The id and a visually hidden
    // "Done" keep the long-standing selectors working.
    var primary = shell.primaryButton;
    primary.id = '__devtool-sketch-done';
    primary.setAttribute('aria-label', 'Attach sketch');
    primary.title = 'Attach sketch to your message (' + (isMacPlatform() ? '⌘↵' : 'Ctrl+Enter') + ')';
    var legacy = document.createElement('span');
    legacy.className = 'sk-sr';
    legacy.textContent = 'Done';
    primary.appendChild(legacy);
    ui.primary = primary;

    var closeBtn = shell.closeButton;
    closeBtn.id = '__devtool-sketch-close';
    // Close with shapes on the page asks once instead of discarding.
    closeBtn.addEventListener('click', function(e) {
      if (sketchState.elements.length && !escArmed()) {
        e.stopImmediatePropagation();
        e.preventDefault();
        armDiscard();
      }
    }, true);

    var tools = shell.tools;
    DOCK_TOOLS.forEach(function(id) {
      var t = TOOLS[id];
      var b = k.button({ icon: t.icon, iconOnly: true, label: t.name, kbd: t.key, variant: 'ghost', pressed: false,
        onClick: function() { setTool(id); } });
      b.id = '__devtool-tool-' + id;
      b.setAttribute('data-tool', id);
      tools.appendChild(b);
    });
    tools.appendChild(sep());

    // Style: one button showing the current ink and weight; the popover
    // holds the swatches, stroke, text size and fill.
    var styleBtn = k.button({ iconOnly: true, label: 'Ink, stroke and text size', variant: 'ghost', pressed: false,
      onClick: function() { togglePopover('style'); } });
    styleBtn.id = '__devtool-sketch-style';
    styleBtn.setAttribute('aria-haspopup', 'dialog');
    var face = document.createElement('span');
    face.className = 'sk-styleface';
    face.setAttribute('aria-hidden', 'true');
    var dot = document.createElement('span');
    dot.className = 'sk-styleface-dot';
    var bar = document.createElement('span');
    bar.className = 'sk-styleface-bar';
    face.appendChild(dot);
    face.appendChild(bar);
    styleBtn.appendChild(face);
    ui.styleBtn = styleBtn;
    ui.styleDot = dot;
    ui.styleBar = bar;
    tools.appendChild(styleBtn);

    ui.undoBtn = k.button({ icon: 'undo', iconOnly: true, label: 'Undo', kbd: 'Mod+Z', variant: 'ghost', onClick: undo });
    ui.undoBtn.id = '__devtool-sketch-undo';
    tools.appendChild(ui.undoBtn);

    ui.moreBtn = k.button({ icon: 'more', iconOnly: true, label: 'More tools', variant: 'ghost', pressed: false,
      onClick: function() { togglePopover('more'); } });
    ui.moreBtn.id = '__devtool-sketch-more';
    ui.moreBtn.setAttribute('aria-haspopup', 'dialog');
    tools.appendChild(ui.moreBtn);

    createStylePopover(shell.el);
    createMorePopover(shell.el);

    // Re-read the edge after the user drags the dock by its grip.
    var grip = shell.el.querySelector('.agnt-shell-grip');
    if (grip) {
      grip.title = 'Move toolbar';
      grip.addEventListener('pointerdown', function() {
        var up = function() {
          window.removeEventListener('pointerup', up, true);
          var r = shell.el.getBoundingClientRect();
          setEdge(r.top + r.height / 2 > window.innerHeight / 2 ? 'bottom' : 'top');
          positionHint();
        };
        window.addEventListener('pointerup', up, true);
      });
    }

    // Escape guard: sits above the shell's own Escape entry so the first
    // Escapes finish text, cancel, deselect and ask before the mode exits.
    pushEscapeGuard();
  }

  function createStylePopover(host) {
    var k = kit();
    var ui = sketchState.ui;
    var pop = document.createElement('div');
    pop.className = 'sk-pop';
    pop.id = '__devtool-sketch-style-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Ink and stroke');
    pop.hidden = true;

    pop.appendChild(popLabel('Ink'));
    var row = document.createElement('div');
    row.className = 'sk-row';
    ui.swatches = [];
    swatchColors().forEach(function(sw, i) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = '__devtool-sketch-swatch';
      b.setAttribute('data-ink', String(i));
      b.setAttribute('aria-label', sw.name + ' ink (' + sw.key + ')');
      b.title = sw.name + ' (' + sw.key + ')';
      b.appendChild(k.icon('check', 14));
      b.onclick = function() { setStrokeColor(swatchColors()[i].color); };
      ui.swatches.push(b);
      row.appendChild(b);
    });
    pop.appendChild(row);

    pop.appendChild(popLabel('Stroke'));
    ui.strokeBtns = [];
    pop.appendChild(segRow(STROKE_PRESETS.map(function(p) {
      return {
        id: '__devtool-sketch-stroke-' + p.id,
        text: p.name + ' · ' + p.width,
        title: p.name + ' · ' + p.width + 'px',
        isOn: function() { return sketchState.strokeWidth === p.width; },
        onClick: function() {
          sketchState.strokeWidth = p.width;
          updateSelectedElements({ strokeWidth: p.width });
        }
      };
    })));

    pop.appendChild(popLabel('Text size'));
    pop.appendChild(segRow(FONT_PRESETS.map(function(p) {
      return {
        id: '__devtool-sketch-font-' + p.id,
        text: p.id + ' · ' + p.size,
        title: 'Text ' + p.size + 'px',
        isOn: function() { return sketchState.fontSize === p.size; },
        onClick: function() {
          sketchState.fontSize = p.size;
          updateSelectedElements({ fontSize: p.size });
          remeasureText();
          render();
        }
      };
    })));

    pop.appendChild(popLabel('Fill'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-nofill', text: 'Outline', isOn: function() { return sketchState.fillColor === 'transparent'; },
        onClick: function() { if (sketchState.fillColor !== 'transparent') toggleFill(); } },
      { id: '__devtool-sketch-fill', text: 'Tinted fill', title: 'Fill (F)', isOn: function() { return sketchState.fillColor !== 'transparent'; },
        onClick: function() { if (sketchState.fillColor === 'transparent') toggleFill(); } }
    ]));

    host.appendChild(pop);
    ui.stylePop = pop;
  }

  function createMorePopover(host) {
    var k = kit();
    var ui = sketchState.ui;
    var pop = document.createElement('div');
    pop.className = 'sk-pop';
    pop.id = '__devtool-sketch-sidebar';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'More sketch tools and options');
    pop.hidden = true;
    pop.style.display = 'none';
    pop.style.right = '0';

    pop.appendChild(popLabel('Tools'));
    var grid = document.createElement('div');
    grid.className = 'sk-menu-tools';
    var pin = k.button({ label: 'Pin', variant: 'ghost', size: 'sm', kbd: 'M', onClick: function() { setTool('marker'); hidePopovers(); } });
    pin.insertAdjacentHTML('afterbegin', PIN_SVG);
    pin.id = '__devtool-tool-marker';
    pin.setAttribute('data-tool', 'marker');
    var eraser = k.button({ label: 'Eraser', icon: 'eraser', variant: 'ghost', size: 'sm', kbd: 'E', onClick: function() { setTool('eraser'); hidePopovers(); } });
    eraser.id = '__devtool-tool-eraser';
    eraser.setAttribute('data-tool', 'eraser');
    ui.redoBtn = k.button({ label: 'Redo', icon: 'redo', variant: 'ghost', size: 'sm', onClick: redo });
    ui.redoBtn.id = '__devtool-sketch-redo';
    ui.clearBtn = k.button({ label: 'Clear sketch', icon: 'trash', variant: 'ghost', size: 'sm', onClick: function() { hidePopovers(); clearAll(); } });
    ui.clearBtn.id = '__devtool-sketch-clear';
    var room = k.button({ label: 'Make room', icon: 'plus', variant: 'ghost', size: 'sm', kbd: 'K', onClick: function() { setTool('room'); hidePopovers(); } });
    room.id = '__devtool-tool-room';
    room.setAttribute('data-tool', 'room');
    room.title = 'Drag a page section down to open space above it';
    grid.appendChild(pin);
    grid.appendChild(eraser);
    grid.appendChild(room);
    grid.appendChild(ui.redoBtn);
    grid.appendChild(ui.clearBtn);
    // Board: a blank wireframe (stencils, templates, CSS-grid containers,
    // breakpoints) over the page. Sketch closes so the board takes the
    // pointer; the board's Draw button brings these tools back over it.
    if (window.__devtool_board) {
      var boardBtn = k.button({ label: 'Wireframe board', icon: 'layers', variant: 'ghost', size: 'sm',
        onClick: function() {
          var onPage = !!sketchState.blankPage;
          hidePopovers();
          close('api');
          if (onPage && window.__devtool_board.newPageHere) window.__devtool_board.newPageHere();
          else window.__devtool_board.open();
        } });
      boardBtn.id = '__devtool-sketch-board';
      boardBtn.title = 'Lay it out with blocks instead of ink: full screen, or in the empty content area when New page in this layout is on';
      grid.appendChild(boardBtn);
    }
    var voice = window.__devtool_voice;
    if (voice && voice.isSupported && voice.isSupported().any) {
      var voiceBtn = k.button({ label: 'Dictate a note', icon: 'message', variant: 'ghost', size: 'sm', pressed: false,
        onClick: function() { toggleVoiceAnnotation(); } });
      voiceBtn.id = '__devtool-voice-btn';
      sketchState.voiceBtn = voiceBtn;
      grid.appendChild(voiceBtn);
    }
    pop.appendChild(grid);

    // A new page: this app's header, navigation and footer stay, its
    // content area is shown empty, and the drawing is the new content.
    pop.appendChild(popLabel('Page'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-page-this', text: 'This page', title: 'Sketch over this page as it is',
        isOn: function() { return !sketchState.blankPage; }, onClick: function() { setBlankPage(false); } },
      { id: '__devtool-sketch-page-new', text: 'New page in this layout',
        title: 'Keep the header, navigation and footer, empty the content area, and draw a new page in it',
        isOn: function() { return !!sketchState.blankPage; }, onClick: function() { setBlankPage(true); } }
    ]));

    pop.appendChild(popLabel('Snap to the page'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-snap', text: 'Snap', title: 'Snap to page edges, boxes and gaps (hold Alt to draw free)',
        isOn: function() { return sketchState.snap; }, onClick: function() { sketchState.snap = true; } },
      { id: '__devtool-sketch-nosnap', text: 'Free', isOn: function() { return !sketchState.snap; },
        onClick: function() { sketchState.snap = false; } }
    ]));

    pop.appendChild(popLabel('Background'));
    pop.appendChild(segRow([
      ['none', 'Live page'], ['capture', 'Snapshot'], ['solid', 'Wash']
    ].map(function(opt) {
      return {
        id: '__devtool-sketch-bg-' + opt[0],
        text: opt[1],
        isOn: function() { return sketchState.backgroundMode === opt[0]; },
        onClick: function() { setBackgroundMode(opt[0]); }
      };
    })));
    var bgOpacity = document.createElement('input');
    bgOpacity.type = 'range';
    bgOpacity.min = 0;
    bgOpacity.max = 1;
    bgOpacity.step = 0.05;
    bgOpacity.value = sketchState.backgroundOpacity;
    bgOpacity.setAttribute('aria-label', 'Wash opacity');
    bgOpacity.style.cssText = 'width:100%;margin:8px 0 0;accent-color:' + v('accent', '#6366f1');
    bgOpacity.oninput = function(e) {
      sketchState.backgroundOpacity = parseFloat(e.target.value);
      render();
    };
    pop.appendChild(bgOpacity);

    pop.appendChild(popLabel('Canvas'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-grid', text: 'Grid', isOn: function() { return sketchState.showGrid; },
        onClick: function() { sketchState.showGrid = !sketchState.showGrid; render(); } },
      { id: '__devtool-sketch-invert', text: 'Invert', isOn: function() { return sketchState.invertBackground; },
        onClick: function() { sketchState.invertBackground = !sketchState.invertBackground; render(); } },
      { id: '__devtool-sketch-rough', text: 'Sketchy', isOn: function() { return sketchState.roughness > 0; },
        onClick: function() { sketchState.roughness = sketchState.roughness > 0 ? 0 : 1; render(); } }
    ]));

    pop.appendChild(popLabel('Toolbar'));
    pop.appendChild(segRow([
      { id: '__devtool-sketch-dock-top', text: 'Top', isOn: function() { return sketchState.dockEdge === 'top'; },
        onClick: function() { placeDock('top'); } },
      { id: '__devtool-sketch-dock-bottom', text: 'Bottom', isOn: function() { return sketchState.dockEdge === 'bottom'; },
        onClick: function() { placeDock('bottom'); } }
    ]));

    var recaptureBtn = k.button({ label: 'Recapture page', variant: 'secondary', size: 'sm' });
    recaptureBtn.id = '__devtool-sketch-recapture';
    recaptureBtn.style.cssText = 'width:100%;margin-top:12px';
    recaptureBtn.onclick = function() {
      var lbl = recaptureBtn.querySelector('.agnt-btn-label') || recaptureBtn;
      recaptureBtn.disabled = true;
      lbl.textContent = 'Capturing…';
      capturePageBackground(function(ok) {
        recaptureBtn.disabled = false;
        lbl.textContent = ok ? 'Recapture page' : 'Capture failed · retry';
        if (ok && sketchState.backgroundMode !== 'capture') {
          sketchState.backgroundMode = 'capture';
          render();
        }
        refreshStyleBar();
      });
    };
    pop.appendChild(recaptureBtn);

    var keys = document.createElement('div');
    keys.className = 'sk-keys';
    keys.textContent = 'V R O A P T K tools · 1–5 ink · F fill · Alt draws free · Shift squares · arrows nudge';
    pop.appendChild(keys);

    host.appendChild(pop);
    ui.sidebar = pop;
  }

  function popLabel(text) {
    var l = document.createElement('div');
    l.className = 'sk-pop-label';
    l.textContent = text;
    return l;
  }

  function segRow(items) {
    var ui = sketchState.ui;
    ui.segments = ui.segments || [];
    var row = document.createElement('div');
    row.className = 'sk-seg';
    row.setAttribute('role', 'group');
    items.forEach(function(it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.text;
      if (it.id) b.id = it.id;
      if (it.title) b.title = it.title;
      b.onclick = function() { it.onClick(); refreshStyleBar(); };
      ui.segments.push({ btn: b, isOn: it.isOn });
      row.appendChild(b);
    });
    return row;
  }

  // ---- popovers -------------------------------------------------------------

  function togglePopover(which) {
    var ui = sketchState.ui;
    if (!ui) return;
    var pop = which === 'style' ? ui.stylePop : ui.sidebar;
    var open = pop && !pop.hidden;
    hidePopovers();
    if (open || !pop) return;
    pop.hidden = false;
    pop.style.display = 'block';
    var btn = which === 'style' ? ui.styleBtn : ui.moreBtn;
    if (which === 'style' && btn && btn.offsetLeft) pop.style.left = Math.max(0, btn.offsetLeft - 8) + 'px';
    if (btn) btn.setAttribute('aria-pressed', 'true');
    ui.openPop = which;
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('sketch:popover', function() { hidePopovers(); });
    refreshStyleBar();
  }

  function hidePopovers() {
    var ui = sketchState.ui;
    if (!ui) return;
    [ui.stylePop, ui.sidebar].forEach(function(p) {
      if (p) { p.hidden = true; p.style.display = 'none'; }
    });
    if (ui.styleBtn) ui.styleBtn.setAttribute('aria-pressed', 'false');
    if (ui.moreBtn) ui.moreBtn.setAttribute('aria-pressed', 'false');
    if (ui.openPop && window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('sketch:popover');
    ui.openPop = null;
  }
  // Legacy names (the old dock called its More popover the sidebar).
  function toggleSidebar() { togglePopover('more'); }
  function hideSidebar() { hidePopovers(); }

  // ---- dock placement -------------------------------------------------------

  // placeDock puts the dock where it covers the least of the host: top
  // centre, top shifted left or right, or bottom centre, scored by how much
  // of the dock's footprint lands on interactive elements, headings or text.
  // Ties go to the top. A forced edge (More > Toolbar) skips the scoring.
  function placeDock(force) {
    var shell = sketchState.shell;
    var k = kit();
    if (!shell || !k) return;
    var el = shell.el;
    var ins = k.layout.safeInsets({ gap: 12 });
    var w = el.offsetWidth || 560;
    var h = el.offsetHeight || 44;
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var cands = force ? [[force, 0.5]] : [['top', 0.5], ['top', 0.64], ['top', 0.36], ['bottom', 0.5]];
    var best = null;
    cands.forEach(function(c, i) {
      var left = Math.max(8, Math.min(vw - w - 8, vw * c[1] - w / 2));
      var top = c[0] === 'top' ? ins.top : vh - ins.bottom - h;
      var score = force ? 0 : coverScore({ left: left, top: top, width: w, height: h }) + i * 0.01;
      if (!best || score < best.score) best = { edge: c[0], left: left, top: top, score: score };
    });
    el.style.transform = 'none';
    el.style.left = Math.round(best.left) + 'px';
    el.style.top = Math.round(best.top) + 'px';
    setEdge(best.edge);
    positionHint();
    refreshStyleBar();
  }

  function setEdge(edge) {
    sketchState.dockEdge = edge;
    if (sketchState.shell) sketchState.shell.el.setAttribute('data-edge', edge);
  }

  var IMPORTANT_TAGS = /^(a|button|input|select|textarea|label|h1|h2|h3|h4|h5|h6|img|svg|video|canvas|summary)$/;
  function isImportant(el) {
    var tag = el.tagName.toLowerCase();
    if (IMPORTANT_TAGS.test(tag)) return true;
    var role = el.getAttribute && el.getAttribute('role');
    if (role && /^(button|link|tab|menuitem|checkbox|switch|textbox|search)$/.test(role)) return true;
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true;
    }
    return false;
  }

  // coverScore: the share of sample points in rect that land on something a
  // person reads or clicks.
  // Samples every ~20px across the dock plus an 8px margin, so a single nav
  // link under its edge counts.
  function coverScore(rect) {
    var hits = 0, total = 0;
    var L = rect.left - 8, W = rect.width + 16;
    var cols = Math.max(6, Math.ceil(W / 20));
    for (var ix = 0; ix < cols; ix++) {
      for (var iy = 0; iy < 3; iy++) {
        var x = L + W * (ix + 0.5) / cols;
        var y = rect.top + rect.height * (iy + 0.5) / 3;
        total++;
        var stack = pageElementsAt(x, y);
        for (var i = 0; i < stack.length; i++) {
          var tag = stack[i].tagName.toLowerCase();
          if (tag === 'html' || tag === 'body') break;
          if (isImportant(stack[i])) { hits++; break; }
        }
      }
    }
    return total ? hits / total : 0;
  }

  // ---- hint pill ------------------------------------------------------------

  function createHint(container) {
    var hint = document.createElement('div');
    hint.id = '__devtool-sketch-hint';
    hint.className = 'agnt-hint';
    hint.setAttribute('role', 'status');
    hint.setAttribute('aria-live', 'polite');
    container.appendChild(hint);
    sketchState.ui.hint = hint;
    updateHint();
  }

  // positionHint keeps the pill on the bottom edge, above the dock when the
  // dock is down there too.
  function positionHint() {
    var ui = sketchState.ui;
    var k = kit();
    if (!ui || !ui.hint || !k) return;
    var ins = k.layout.safeInsets({ gap: 16 });
    var bottom = ins.bottom;
    if (sketchState.dockEdge === 'bottom' && sketchState.shell) {
      var r = sketchState.shell.el.getBoundingClientRect();
      var top = r.height ? r.top : (window.innerHeight - ins.bottom - 44);
      bottom = Math.max(bottom, window.innerHeight - top + 8);
    }
    ui.hint.style.bottom = Math.round(bottom) + 'px';
  }

  var TOOL_HINTS = {
    select: [[null, 'Select · drag to move, corners to resize'], ['Shift', 'nudge 10px with arrows']],
    rectangle: [[null, 'Box · drag to frame an element · double-click one to box it exactly']],
    ellipse: [[null, 'Ellipse · drag to circle an area']],
    arrow: [[null, 'Arrow · drag from where to where']],
    freedraw: [[null, 'Pen · close a loop to circle something'], ['Alt', 'keeps freehand']],
    text: [[null, 'Text · click to write · inside a box it becomes the label']],
    marker: [[null, 'Pin · click to drop a numbered pin']],
    eraser: [[null, 'Eraser · click a mark to remove it']],
    room: [[null, 'Make room · drag a page section down to open space above it, then draw what goes there']]
  };

  function setHintItems(items, tone) {
    var ui = sketchState.ui;
    var k = kit();
    if (!ui || !ui.hint) return;
    var hint = ui.hint;
    hint.textContent = '';
    items.forEach(function(it) {
      var item = document.createElement('span');
      item.className = 'agnt-hint-item';
      if (it[0] && k) item.appendChild(k.kbd(it[0]));
      if (it[1]) item.appendChild(document.createTextNode(it[1]));
      hint.appendChild(item);
    });
    if (tone) hint.setAttribute('data-tone', tone); else hint.removeAttribute('data-tone');
    hint.removeAttribute('data-quiet');
    clearTimeout(sketchState.hintTimer);
    // Once there is a drawing, the pill steps back after a few seconds; it
    // comes back on the next tool change, attach state or warning.
    if (sketchState.elements.length && !tone) {
      sketchState.hintTimer = setTimeout(function() {
        if (sketchState.ui && sketchState.ui.hint) sketchState.ui.hint.setAttribute('data-quiet', '');
      }, 4000);
    }
  }

  function updateHint() {
    if (escArmed()) return; // the discard question stays until it lapses
    if (sketchState.flash && Date.now() < sketchState.flash.until) {
      setHintItems(sketchState.flash.items, sketchState.flash.tone);
      return;
    }
    var n = sketchState.elements.length;
    if (!n) {
      setHintItems(TOOL_HINTS[sketchState.tool] || TOOL_HINTS.rectangle);
      return;
    }
    var items = [[null, n + (n === 1 ? ' shape' : ' shapes')], ['Mod+Enter', 'attach'], ['Escape', 'exit']];
    if (sketchState.snap && /^(rectangle|ellipse|arrow|select)$/.test(sketchState.tool)) items.push(['Alt', 'free']);
    setHintItems(items);
  }

  function flashHint(items, ms, tone) {
    sketchState.flash = { items: items, until: Date.now() + (ms || 1800), tone: tone || null };
    setHintItems(items, tone);
    clearTimeout(sketchState.flashTimer);
    sketchState.flashTimer = setTimeout(function() { sketchState.flash = null; if (sketchState.isActive) updateHint(); }, ms || 1800);
  }

  // ---- style state ----------------------------------------------------------

  function setStrokeColor(color) {
    sketchState.strokeColor = color;
    // A translucent fill follows the ink it was derived from.
    if (sketchState.fillColor !== 'transparent') sketchState.fillColor = translucent(color);
    updateSelectedElements({ strokeColor: color });
    refreshStyleBar();
  }

  function translucent(color) {
    if (/^#[0-9a-f]{6}$/i.test(color)) return color + '2e';
    return 'rgba(129, 140, 248, 0.18)';
  }

  function toggleFill() {
    var next = sketchState.fillColor === 'transparent' ? translucent(sketchState.strokeColor) : 'transparent';
    sketchState.fillColor = next;
    updateSelectedElements({ fillColor: next });
    refreshStyleBar();
  }

  // refreshStyleBar mirrors ink, weight, fill, size, history and attach
  // state onto the dock and its popovers.
  function refreshStyleBar() {
    var ui = sketchState.ui;
    if (!ui) return;
    var ink = String(sketchState.strokeColor).toLowerCase();
    var colors = swatchColors();
    (ui.swatches || []).forEach(function(b, i) {
      var c = colors[i].color;
      var on = c.toLowerCase() === ink;
      b.style.setProperty('--sk-swatch', c);
      var rgb = hexToRgb(c);
      b.style.setProperty('--sk-on', rgb && luminance(rgb) > 0.6 ? '#111827' : '#ffffff');
      b.setAttribute('data-color', c);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (ui.styleDot) ui.styleDot.style.background = sketchState.strokeColor;
    if (ui.styleBar) {
      ui.styleBar.style.height = Math.max(1.5, sketchState.strokeWidth / 2) + 'px';
      ui.styleBar.style.opacity = sketchState.tool === 'text' ? '0' : '0.8';
    }
    if (sketchState.shell) sketchState.shell.el.style.setProperty('--sk-ink', sketchState.strokeColor);
    (ui.segments || []).forEach(function(seg) {
      seg.btn.setAttribute('aria-pressed', seg.isOn() ? 'true' : 'false');
    });
    refreshHistoryButtons();
  }

  function refreshHistoryButtons() {
    var ui = sketchState.ui;
    if (!ui) return;
    if (ui.undoBtn) ui.undoBtn.disabled = sketchState.historyIndex < 0;
    if (ui.redoBtn) ui.redoBtn.disabled = sketchState.historyIndex >= sketchState.history.length - 1;
    if (ui.clearBtn) ui.clearBtn.disabled = sketchState.elements.length === 0;
    var n = sketchState.elements.length;
    if (sketchState.shell) {
      sketchState.shell.setPrimary({ disabled: n === 0 });
    }
    if (ui.primary) {
      ui.primary.title = n === 0 ? 'Draw something first' : 'Attach ' + n + (n === 1 ? ' shape' : ' shapes') + ' to your message (' + (isMacPlatform() ? '⌘↵' : 'Ctrl+Enter') + ')';
    }
    if (n !== ui.lastCount) {
      ui.lastCount = n;
      updateHint();
    }
  }

  function setBackgroundMode(mode) {
    sketchState.backgroundMode = mode;
    if (mode === 'capture' && !sketchState.backgroundImage) {
      capturePageBackground();
    } else {
      render();
    }
  }

  // ==========================================================================
  // ESCAPE (staged) AND DISCARD
  // ==========================================================================

  function pushEscapeGuard() {
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('sketch:guard', onEscape);
  }

  function escArmed() { return Date.now() < (sketchState.escArmedUntil || 0); }

  function armDiscard() {
    var n = sketchState.elements.length;
    sketchState.escArmedUntil = Date.now() + 2600;
    setHintItems([[null, 'Discard ' + n + (n === 1 ? ' shape?' : ' shapes?')], ['Escape', 'again to discard'], ['Mod+Enter', 'attach']], 'warning');
    clearTimeout(sketchState.armTimer);
    sketchState.armTimer = setTimeout(function() { if (sketchState.isActive) updateHint(); }, 2700);
  }

  // onEscape runs for every Escape while sketch mode is the top surface:
  // finish text, cancel a stroke, clear the selection, then ask once before
  // discarding a drawing. Only the last step leaves the mode.
  function onEscape() {
    if (!sketchState.isActive) return;
    var stay = true;
    if (sketchState.activeEditor) {
      sketchState.activeEditor.commit();
    } else if (sketchState.ui && sketchState.ui.openPop) {
      hidePopovers();
    } else if (sketchState.isDrawing || sketchState.currentElement) {
      cancelGesture();
    } else if (sketchState.selectedElements.length) {
      sketchState.selectedElements = [];
      hideTags();
      render();
    } else if (sketchState.elements.length && !escArmed()) {
      armDiscard();
    } else {
      stay = false;
    }
    if (stay) pushEscapeGuard();
    else close('escape');
  }

  function cancelGesture() {
    if (sketchState.roomDrag) { sketchState.roomDrag = null; applyRooms(); }
    sketchState.isDrawing = false;
    sketchState.currentElement = null;
    sketchState.selectionBox = null;
    sketchState.isDragging = false;
    sketchState.endpointDrag = null;
    sketchState.resize = null;
    endSnap();
    render();
  }

  // ==========================================================================
  // EVENTS
  // ==========================================================================

  function setupEventListeners() {
    var canvas = sketchState.canvas;
    // Pointer events for stylus/pen support (pressure, tilt, unified input).
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointercancel', handlePointerCancel);
    canvas.addEventListener('dblclick', handleDoubleClick);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
  }

  function handlePointerDown(e) {
    if (e.target.setPointerCapture && e.pointerId !== undefined) {
      try { e.target.setPointerCapture(e.pointerId); } catch (err) { /* synthetic event */ }
    }
    if (sketchState.activeEditor) sketchState.activeEditor.commit();
    hidePopovers();
    hideTags();

    var pos = getCanvasPos(e);
    sketchState.isDrawing = true;
    sketchState.startPoint = pos;
    var tool = sketchState.tool;

    if (tool === 'room') {
      beginRoomDrag(pos);
    } else if (tool === 'select') {
      var only = sketchState.selectedElements.length === 1 ? sketchState.selectedElements[0] : null;
      var end = only && endpointAt(only, pos);
      var corner = !end && only && cornerAt(only, pos);
      if (end) {
        saveHistory();
        sketchState.endpointDrag = { el: only, which: end };
        beginSnap(only.id);
      } else if (corner) {
        saveHistory();
        sketchState.resize = { el: only, corner: corner, orig: elementBounds(only) };
        beginSnap(only.id);
      } else {
        var hit = hitTest(pos);
        if (hit) {
          if (sketchState.selectedElements.indexOf(hit) === -1) sketchState.selectedElements = [hit];
          saveHistory();
          sketchState.isDragging = true;
          sketchState.dragStartPos = pos;
          sketchState.dragOrigin = sketchState.selectedElements.map(function(el) {
            return { el: el, x: el.x, y: el.y };
          });
          beginSnap(sketchState.selectedElements.length === 1 ? hit.id : '__multi');
        } else {
          sketchState.selectedElements = [];
          sketchState.selectionBox = { x: pos.x, y: pos.y, width: 0, height: 0 };
        }
      }
    } else if (tool === 'eraser') {
      var target = hitTest(pos);
      if (target) deleteElement(target.id);
    } else if (tool === 'marker') {
      addElement(createElement('marker', {
        x: pos.x, y: pos.y, width: 32, height: 40,
        text: String(sketchState.annotationCounter++)
      }));
      sketchState.isDrawing = false;
    } else if (tool === 'freedraw') {
      sketchState.currentElement = createElement('freedraw', {
        x: pos.x,
        y: pos.y,
        points: [{ x: 0, y: 0, pressure: pos.pressure, tiltX: pos.tiltX, tiltY: pos.tiltY }]
      });
    } else if (tool === 'text') {
      // Text opens its editor on release (a click), see handlePointerUp.
    } else {
      beginSnap(null);
      var start = pos;
      if (snapOn(e) && (tool === 'rectangle' || tool === 'ellipse' || tool === 'arrow')) {
        var s = snapPoint(pos, snapRects(null), { gaps: tool !== 'arrow' });
        start = { x: s.x, y: s.y };
      }
      sketchState.startPoint = start;
      sketchState.currentElement = createElement(tool, { x: start.x, y: start.y });
    }
    render();
  }

  function handlePointerMove(e) {
    var pos = getCanvasPos(e);

    if (!sketchState.isDrawing) {
      sketchState.hoveredElement = hitTest(pos);
      updateCursor(pos);
      return;
    }
    var tool = sketchState.tool;

    if (tool === 'room') {
      if (sketchState.roomDrag) dragRoom(pos);
    } else if (tool === 'select') {
      if (sketchState.endpointDrag) {
        moveEndpoint(pos, e);
      } else if (sketchState.resize) {
        resizeTo(pos, e);
      } else if (sketchState.isDragging && sketchState.selectedElements.length > 0) {
        dragSelection(pos, e);
      } else if (sketchState.selectionBox) {
        sketchState.selectionBox.width = pos.x - sketchState.selectionBox.x;
        sketchState.selectionBox.height = pos.y - sketchState.selectionBox.y;
      }
    } else if (tool === 'freedraw' && sketchState.currentElement) {
      sketchState.currentElement.points.push({
        x: pos.x - sketchState.currentElement.x,
        y: pos.y - sketchState.currentElement.y,
        pressure: pos.pressure,
        tiltX: pos.tiltX,
        tiltY: pos.tiltY
      });
    } else if (sketchState.currentElement) {
      drawTo(pos, e);
    }
    render();
  }

  // drawTo sizes the shape being drawn: Shift squares (45° for arrows),
  // then, unless Alt is held, the moving corner snaps to page edges, other
  // boxes and equal sizes, with guides, gap pills, a size readout and a
  // target-lock tag.
  function drawTo(pos, e) {
    var el = sketchState.currentElement;
    var start = sketchState.startPoint;
    var p = { x: pos.x, y: pos.y };
    var isLine = el.type === 'arrow' || el.type === 'line';
    if (e && e.shiftKey) p = constrain(start, p, isLine);
    sketchState.guides = [];
    sketchState.pills = [];
    var eq = { w: false, h: false };
    if (snapOn(e)) {
      var rects = snapRects(null);
      var s = snapPoint(p, rects, { gaps: false });
      if (s.rx) { p.x = s.x; addGuideX(s.x, s.rx, start, p); }
      if (s.ry) { p.y = s.y; addGuideY(s.y, s.ry, start, p); }
      if (!isLine) {
        var w = Math.abs(p.x - start.x), h = Math.abs(p.y - start.y);
        if (!s.rx) {
          var mw = matchSize(w, 'width');
          if (mw) { p.x = start.x + (p.x >= start.x ? mw : -mw); eq.w = true; }
        }
        if (!s.ry) {
          var mh = matchSize(h, 'height');
          if (mh) { p.y = start.y + (p.y >= start.y ? mh : -mh); eq.h = true; }
        }
      }
    }
    el.width = p.x - start.x;
    el.height = p.y - start.y;
    if (isLine) {
      showArrowTag(el, p);
      hideReadout();
    } else {
      var b = normalizeRect({ x: el.x, y: el.y, width: el.width, height: el.height });
      if (snapOn(e)) addGapPills(b, null);
      showReadout(p, Math.round(b.width) + ' × ' + Math.round(b.height) +
        (eq.w ? ' · = width' : '') + (eq.h ? ' · = height' : ''));
      scheduleLock(b);
    }
  }

  function constrain(start, p, isLine) {
    var dx = p.x - start.x, dy = p.y - start.y;
    if (isLine) {
      var ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      var len = Math.hypot(dx, dy);
      return { x: start.x + Math.round(Math.cos(ang) * len), y: start.y + Math.round(Math.sin(ang) * len) };
    }
    var side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: start.x + (dx < 0 ? -side : side), y: start.y + (dy < 0 ? -side : side) };
  }

  function handlePointerUp(e) {
    if (e.target.releasePointerCapture && e.pointerId !== undefined) {
      try { e.target.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
    }
    var pos = getCanvasPos(e);
    var tool = sketchState.tool;
    var made = null;

    if (tool === 'room') {
      made = endRoomDrag();
    } else if (tool === 'select') {
      if (sketchState.selectionBox) {
        var box = normalizeRect(sketchState.selectionBox);
        sketchState.selectedElements = sketchState.elements.filter(function(el) {
          return isElementInRect(el, box);
        });
        sketchState.selectionBox = null;
      }
      if (sketchState.resize) normalizeElement(sketchState.resize.el);
      sketchState.isDragging = false;
      sketchState.endpointDrag = null;
      sketchState.resize = null;
    } else if (tool === 'text') {
      if (sketchState.isDrawing) showTextInput(pos);
    } else if (sketchState.currentElement) {
      var cur = sketchState.currentElement;
      if (tool === 'freedraw') {
        if (cur.points.length > 2) {
          // "Circle it": a closed loop becomes a clean ellipse, snapped round
          // the element it encloses. Alt keeps the raw stroke.
          var loop = e && e.altKey ? null : closedLoopEllipse(cur);
          made = loop || cur;
          addElement(made);
          if (loop) {
            flashHint([[null, loop.ringOf ? 'Circled ' + loop.ringOf : 'Snapped to an ellipse'], ['Alt', 'keeps freehand']], 1800);
          }
        }
      } else {
        normalizeElement(cur);
        if (Math.abs(cur.width) > 5 || Math.abs(cur.height) > 5) {
          if (tool === 'button') cur.text = 'Button';
          else if (tool === 'input') cur.text = 'Input field';
          else if (tool === 'note') { cur.text = 'Note...'; cur.fillColor = '#fff9c4'; }
          else if (tool === 'image') cur.text = 'Image';
          if (cur.type === 'arrow' || cur.type === 'line') bindArrow(cur);
          made = cur;
          addElement(cur);
        }
      }
      sketchState.currentElement = null;
    }

    sketchState.isDrawing = false;
    endSnap();
    render();
    if (made) showInterpretation(made);
    else if (tool === 'select' && sketchState.selectedElements.length === 1) showInterpretation(sketchState.selectedElements[0]);
  }

  function handlePointerCancel(e) {
    // The OS took the pointer (palm rejection, a gesture): drop the stroke.
    if (e.target.releasePointerCapture && e.pointerId !== undefined) {
      try { e.target.releasePointerCapture(e.pointerId); } catch (err) { /* not captured */ }
    }
    cancelGesture();
  }

  // Double-click: edit a text, or with the Box/Ellipse tool box the page
  // element under the pointer exactly.
  function handleDoubleClick(e) {
    var pos = getCanvasPos(e);
    var hit = hitTest(pos);
    if (hit && (hit.type === 'text' || hit.type === 'note' || hit.type === 'button' || hit.type === 'input')) {
      editElementText(hit, pos);
      return;
    }
    if (sketchState.tool === 'rectangle' || sketchState.tool === 'ellipse') {
      var target = pointTarget(pos.x, pos.y);
      if (!target) return;
      var r = target.getBoundingClientRect();
      var pad = sketchState.tool === 'ellipse' ? 0 : 6;
      var el = sketchState.tool === 'ellipse'
        ? ringAround(r, {})
        : createElement('rectangle', { x: r.left - pad, y: r.top - pad, width: r.width + pad * 2, height: r.height + pad * 2 });
      addElement(el);
      render();
      showInterpretation(el);
    }
  }

  // keyEventOrigin returns the element the key event really came from, looking
  // through any open shadow root (e.target is retargeted to the host).
  function keyEventOrigin(e) {
    try {
      var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path && path.length) return path[0];
    } catch (err) { /* fall through */ }
    return e.target;
  }

  function isTextEntryTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  }

  // Escape and Mod+Enter belong to the mode shell (staged Escape via the
  // overlay stack, Mod+Enter clicks Attach); everything else is here.
  function handleKeyDown(e) {
    if (!sketchState.isActive) return;
    // Don't capture keys when editing text. Sketch's own text inputs live in
    // the shadow-root mount, where document.activeElement is the shadow host,
    // so read the real origin of the event from its composed path.
    if (isTextEntryTarget(keyEventOrigin(e))) return;
    var mod = e.ctrlKey || e.metaKey;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (sketchState.selectedElements.length > 0) {
        deleteSelected();
        e.preventDefault();
      }
    } else if (/^Arrow(Up|Down|Left|Right)$/.test(e.key) && sketchState.selectedElements.length) {
      var step = e.shiftKey ? 10 : 1;
      var dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      var dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      saveHistory();
      sketchState.selectedElements.forEach(function(el) { el.x += dx; el.y += dy; });
      render();
      e.preventDefault();
    } else if (e.key === 'z' && mod) {
      if (e.shiftKey) redo(); else undo();
      e.preventDefault();
    } else if (e.key === 'y' && mod) {
      redo();
      e.preventDefault();
    } else if (e.key === 'c' && mod) {
      copySelection();
    } else if (e.key === 'v' && mod) {
      pasteClipboard();
    } else if (e.key === 'd' && mod) {
      copySelection();
      pasteClipboard();
      e.preventDefault();
    } else if (e.key === 'a' && mod) {
      sketchState.selectedElements = sketchState.elements.slice();
      render();
      e.preventDefault();
    } else if (!mod && !e.altKey) {
      handleShortcutKey(e);
    }
  }

  // handleShortcutKey: single-key tools (V R O A P T M E), ink swatches 1-5,
  // F fill, G grid.
  function handleShortcutKey(e) {
    var key = String(e.key || '').toLowerCase();
    var toolIds = Object.keys(TOOL_KEYS);
    for (var i = 0; i < toolIds.length; i++) {
      if (TOOL_KEYS[toolIds[i]].toLowerCase() === key) {
        setTool(toolIds[i]);
        e.preventDefault();
        return;
      }
    }
    if (/^[1-5]$/.test(key)) {
      var sw = swatchColors()[parseInt(key, 10) - 1];
      if (sw) setStrokeColor(sw.color);
      e.preventDefault();
    } else if (key === 'f') {
      toggleFill();
      e.preventDefault();
    } else if (key === 'g') {
      sketchState.showGrid = !sketchState.showGrid;
      refreshStyleBar();
      render();
      e.preventDefault();
    }
  }

  function handleResize() {
    if (!sketchState.canvas) return;
    sizeCanvas();
    hidePopovers();
    placeDock(sketchState.dockForced || null);
    render();
  }

  function getCanvasPos(e) {
    var rect = sketchState.canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / sketchState.scale - sketchState.offsetX,
      y: (e.clientY - rect.top) / sketchState.scale - sketchState.offsetY,
      // pressure: 0-1 (0.5 default for mouse); tilt: -90..90 (0 for mouse)
      pressure: typeof e.pressure === 'number' ? e.pressure : 0.5,
      tiltX: typeof e.tiltX === 'number' ? e.tiltX : 0,
      tiltY: typeof e.tiltY === 'number' ? e.tiltY : 0,
      pointerType: e.pointerType || 'mouse'
    };
  }

  function setTool(toolId) {
    if (!TOOLS[toolId] && !/^(button|input|note|image|line)$/.test(toolId)) return;
    sketchState.tool = toolId;
    var c = sketchState.container;
    if (c) {
      var btns = c.querySelectorAll('[data-tool]');
      for (var i = 0; i < btns.length; i++) {
        btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-tool') === toolId ? 'true' : 'false');
      }
      // The More button reads as pressed while one of its tools is active.
      if (sketchState.ui && sketchState.ui.moreBtn && !sketchState.ui.openPop) {
        sketchState.ui.moreBtn.setAttribute('aria-pressed', (toolId === 'marker' || toolId === 'eraser') ? 'true' : 'false');
      }
    }
    if (toolId !== 'select') sketchState.selectedElements = [];
    if (sketchState.ui && sketchState.ui.moreBtn && toolId === 'room' && !sketchState.ui.openPop) sketchState.ui.moreBtn.setAttribute('aria-pressed', 'true');
    refreshStyleBar();
    updateCursor();
    updateHint();
    if (sketchState.ctx) render();
  }

  function updateCursor() {
    var cursor = 'crosshair';
    if (sketchState.tool === 'select') cursor = sketchState.hoveredElement ? 'move' : 'default';
    else if (sketchState.tool === 'text') cursor = 'text';
    else if (sketchState.tool === 'eraser') cursor = 'pointer';
    else if (sketchState.tool === 'room') cursor = 'ns-resize';
    if (sketchState.canvas) sketchState.canvas.style.cursor = cursor;
  }

  // ==========================================================================
  // GEOMETRY
  // ==========================================================================

  // A room is moved by dragging its section again (Make room), so only the
  // Eraser picks one up; every other tool draws through it.
  function hitTest(pos) {
    for (var i = sketchState.elements.length - 1; i >= 0; i--) {
      var el = sketchState.elements[i];
      if (el.type === 'room' && sketchState.tool !== 'eraser') continue;
      if (isPointInElement(pos, el)) return el;
    }
    return null;
  }

  function isPointInElement(pos, el) {
    var margin = 5;
    if (el.type === 'freedraw') {
      for (var i = 0; i < el.points.length; i++) {
        var p = el.points[i];
        if (Math.hypot(pos.x - (el.x + p.x), pos.y - (el.y + p.y)) < 10) return true;
      }
      return false;
    }
    if (el.type === 'line' || el.type === 'arrow') {
      return distToSegment(pos, { x: el.x, y: el.y }, { x: el.x + el.width, y: el.y + el.height }) < 10;
    }
    if (el.type === 'ellipse') {
      var cx = el.x + el.width / 2;
      var cy = el.y + el.height / 2;
      var rx = Math.abs(el.width / 2) + margin;
      var ry = Math.abs(el.height / 2) + margin;
      return Math.pow(pos.x - cx, 2) / Math.pow(rx, 2) + Math.pow(pos.y - cy, 2) / Math.pow(ry, 2) <= 1;
    }
    if (el.type === 'text' && el.plate) {
      margin = 10;
    }
    return pos.x >= el.x - margin && pos.x <= el.x + el.width + margin &&
           pos.y >= el.y - margin && pos.y <= el.y + el.height + margin;
  }

  function distToSegment(p, v1, w) {
    var l2 = Math.pow(w.x - v1.x, 2) + Math.pow(w.y - v1.y, 2);
    if (l2 === 0) return Math.hypot(p.x - v1.x, p.y - v1.y);
    var t = Math.max(0, Math.min(1, ((p.x - v1.x) * (w.x - v1.x) + (p.y - v1.y) * (w.y - v1.y)) / l2));
    return Math.hypot(p.x - (v1.x + t * (w.x - v1.x)), p.y - (v1.y + t * (w.y - v1.y)));
  }

  function isElementInRect(el, rect) {
    var b = elementBounds(el);
    return b.x >= rect.x && b.x + b.width <= rect.x + rect.width &&
           b.y >= rect.y && b.y + b.height <= rect.y + rect.height;
  }

  // elementBounds is an element's positive-size box. Lines and arrows keep
  // their drawn direction in x/y/width/height (width/height may be negative),
  // so their box is derived here rather than stored.
  function elementBounds(el) {
    if (el.type === 'freedraw' && el.points && el.points.length) {
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      el.points.forEach(function(p) {
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      });
      return { x: el.x + minX, y: el.y + minY, width: maxX - minX, height: maxY - minY };
    }
    return normalizeRect({ x: el.x, y: el.y, width: el.width || 0, height: el.height || 0 });
  }

  // closedLoopEllipse returns an ellipse for a freehand stroke that ends near
  // where it began (a hand-drawn circle), or null. A loop drawn round a page
  // element becomes a clean ring round that element.
  function closedLoopEllipse(el) {
    var pts = el.points;
    if (!pts || pts.length < 8) return null;
    var b = elementBounds(el);
    var size = Math.max(b.width, b.height);
    if (b.width < 24 || b.height < 24) return null;
    var first = pts[0], last = pts[pts.length - 1];
    if (Math.hypot(last.x - first.x, last.y - first.y) > size * 0.25) return null;
    var len = 0;
    for (var i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    // A loop's path is roughly its perimeter; a scribble back and forth is not.
    if (len < (b.width + b.height) * 1.2) return null;
    var style = { strokeColor: el.strokeColor, strokeWidth: el.strokeWidth, fillColor: el.fillColor, roughness: el.roughness };
    var best = bestOverlap(b);
    if (best && best.score >= 0.45) {
      var ring = ringAround(best.rect, style);
      ring.ringOf = shortName(best.el);
      ring.rawPoints = pts; // the conversion is reversible: the stroke is kept
      return ring;
    }
    var e2 = createElement('ellipse', { x: b.x, y: b.y, width: b.width, height: b.height,
      strokeColor: style.strokeColor, strokeWidth: style.strokeWidth, fillColor: style.fillColor, roughness: style.roughness });
    e2.rawPoints = pts;
    return e2;
  }

  // ringAround: an ellipse that circles a rect with a little air, the way a
  // person circles a card.
  function ringAround(r, style) {
    var w = r.width || (r.right - r.left), h = r.height || (r.bottom - r.top);
    var left = r.left !== undefined ? r.left : r.x;
    var top = r.top !== undefined ? r.top : r.y;
    var rx = w / 2 * 1.12 + 8, ry = h / 2 * 1.22 + 8;
    var cx = left + w / 2, cy = top + h / 2;
    return createElement('ellipse', { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2,
      strokeColor: style.strokeColor, strokeWidth: style.strokeWidth, fillColor: style.fillColor, roughness: style.roughness });
  }

  function normalizeRect(rect) {
    return {
      x: rect.width < 0 ? rect.x + rect.width : rect.x,
      y: rect.height < 0 ? rect.y + rect.height : rect.y,
      width: Math.abs(rect.width),
      height: Math.abs(rect.height)
    };
  }

  function normalizeElement(el) {
    // A line or arrow's direction IS its meaning: x/y is where the drag began
    // (the tail) and x+width/y+height where it ended (the head). Flipping a
    // leftward or upward drag would reverse the instruction.
    if (el.type === 'line' || el.type === 'arrow') return;
    if (el.width < 0) { el.x += el.width; el.width = Math.abs(el.width); }
    if (el.height < 0) { el.y += el.height; el.height = Math.abs(el.height); }
  }

  // ---- select-tool editing --------------------------------------------------

  // endpointAt: 'tail' | 'head' when pos is on a line/arrow end (24px target).
  function endpointAt(el, pos) {
    if (el.type !== 'arrow' && el.type !== 'line') return null;
    if (Math.hypot(pos.x - (el.x + el.width), pos.y - (el.y + el.height)) <= 12) return 'head';
    if (Math.hypot(pos.x - el.x, pos.y - el.y) <= 12) return 'tail';
    return null;
  }

  function cornerAt(el, pos) {
    if (!BOXY[el.type] && el.type !== 'freedraw') return null;
    if (el.type === 'freedraw') return null;
    var b = elementBounds(el);
    var corners = { nw: [b.x, b.y], ne: [b.x + b.width, b.y], sw: [b.x, b.y + b.height], se: [b.x + b.width, b.y + b.height] };
    for (var k in corners) {
      if (Math.hypot(pos.x - corners[k][0], pos.y - corners[k][1]) <= 10) return k;
    }
    return null;
  }

  function moveEndpoint(pos, e) {
    var d = sketchState.endpointDrag;
    var el = d.el;
    var anchor = d.which === 'head' ? { x: el.x, y: el.y } : { x: el.x + el.width, y: el.y + el.height };
    var p = { x: pos.x, y: pos.y };
    if (e && e.shiftKey) p = constrain(anchor, p, true);
    sketchState.guides = [];
    if (snapOn(e)) {
      var s = snapPoint(p, snapRects(el.id), { gaps: false });
      if (s.rx) { p.x = s.x; addGuideX(s.x, s.rx, anchor, p); }
      if (s.ry) { p.y = s.y; addGuideY(s.y, s.ry, anchor, p); }
    }
    if (d.which === 'head') {
      el.width = p.x - el.x;
      el.height = p.y - el.y;
    } else {
      el.x = p.x; el.y = p.y;
      el.width = anchor.x - p.x;
      el.height = anchor.y - p.y;
    }
    bindArrow(el);
    showArrowTag(el, p);
  }

  function resizeTo(pos, e) {
    var r = sketchState.resize;
    var o = r.orig;
    var fixed = {
      nw: { x: o.x + o.width, y: o.y + o.height }, ne: { x: o.x, y: o.y + o.height },
      sw: { x: o.x + o.width, y: o.y }, se: { x: o.x, y: o.y }
    }[r.corner];
    var p = { x: pos.x, y: pos.y };
    if (e && e.shiftKey) p = constrain(fixed, p, false);
    sketchState.guides = [];
    sketchState.pills = [];
    if (snapOn(e)) {
      var s = snapPoint(p, snapRects(r.el.id), { gaps: false });
      if (s.rx) { p.x = s.x; addGuideX(s.x, s.rx, fixed, p); }
      if (s.ry) { p.y = s.y; addGuideY(s.y, s.ry, fixed, p); }
    }
    r.el.x = Math.min(fixed.x, p.x);
    r.el.y = Math.min(fixed.y, p.y);
    r.el.width = Math.abs(p.x - fixed.x);
    r.el.height = Math.abs(p.y - fixed.y);
    showReadout(p, Math.round(r.el.width) + ' × ' + Math.round(r.el.height));
  }

  function dragSelection(pos, e) {
    var dx = pos.x - sketchState.dragStartPos.x;
    var dy = pos.y - sketchState.dragStartPos.y;
    sketchState.guides = [];
    sketchState.pills = [];
    var origin = sketchState.dragOrigin || [];
    if (origin.length === 1 && snapOn(e)) {
      // Snap the moving box's edges (left/right, top/bottom) to the page.
      var el = origin[0].el;
      var b0 = elementBounds(el);
      var offX = b0.x - el.x, offY = b0.y - el.y;
      var b = { x: origin[0].x + offX + dx, y: origin[0].y + offY + dy, width: b0.width, height: b0.height };
      var rects = snapRects(el.id);
      var sx = snapEdges([b.x, b.x + b.width], rects, 'x');
      var sy = snapEdges([b.y, b.y + b.height], rects, 'y');
      if (sx) { dx += sx.delta; addGuideX(sx.value, sx.ref, { x: sx.value, y: b.y }, { x: sx.value, y: b.y + b.height }); }
      if (sy) { dy += sy.delta; addGuideY(sy.value, sy.ref, { x: b.x, y: sy.value }, { x: b.x + b.width, y: sy.value }); }
      var nb = { x: origin[0].x + offX + dx, y: origin[0].y + offY + dy, width: b0.width, height: b0.height };
      addGapPills(nb, el.id);
    }
    origin.forEach(function(o) { o.el.x = o.x + dx; o.el.y = o.y + dy; });
  }

  function addElement(el) {
    saveHistory();
    sketchState.elements.push(el);
    if (sketchState.elements.length === 1) frameAcknowledge();
  }

  // The first committed shape pulses the mode frame once: the drawing is
  // part of the session now.
  function frameAcknowledge() {
    var f = sketchState.shell && sketchState.shell.frame;
    if (!f || !f.animate) return;
    try {
      var reduce = T && T.motion && T.motion().reduce;
      if (!reduce) f.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: (T && T.dur && T.dur.slow) || 240, easing: 'ease-out' });
    } catch (e) { /* Web Animations unavailable */ }
  }

  function deleteElement(id) {
    saveHistory();
    sketchState.elements = sketchState.elements.filter(function(el) { return el.id !== id; });
    sketchState.selectedElements = sketchState.selectedElements.filter(function(el) { return el.id !== id; });
    applyRooms();
  }

  function updateSelectedElements(props) {
    if (sketchState.selectedElements.length === 0) return;
    saveHistory();
    sketchState.selectedElements.forEach(function(el) {
      Object.keys(props).forEach(function(key) { el[key] = props[key]; });
    });
    render();
  }

  // ==========================================================================
  // PAGE-AWARE SNAPPING
  // ==========================================================================

  function snapOn(e) { return sketchState.snap && !(e && e.altKey); }

  function beginSnap() {
    sketchState.snapCache = collectPageRects();
  }

  function endSnap() {
    sketchState.snapCache = null;
    sketchState.guides = [];
    sketchState.pills = [];
    hideReadout();
    hideLock();
  }

  // collectPageRects: the visible page boxes worth aligning to (skipping
  // agnt's own nodes, slivers, and anything as big as the viewport).
  function collectPageRects() {
    var out = [];
    var body = document.body;
    if (!body) return out;
    var vw = window.innerWidth, vh = window.innerHeight;
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : null;
    var host = mount && mount.host;
    var all = body.getElementsByTagName('*');
    var n = Math.min(all.length, 3000);
    for (var i = 0; i < n; i++) {
      var el = all[i];
      if (host && (el === host || host.contains(el))) continue;
      if (el.id && typeof el.id === 'string' && el.id.indexOf('__devtool') === 0) continue;
      var tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BR' || tag === 'OPTION') continue;
      var r;
      try { r = el.getBoundingClientRect(); } catch (e) { continue; }
      if (!r || r.width < 12 || r.height < 12) continue;
      if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
      if (r.width >= vw * 0.97 && r.height >= vh * 0.9) continue;
      out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, el: el });
    }
    return out;
  }

  // snapRects: page rects plus the sketch's own boxes (except `excludeId`).
  function snapRects(excludeId) {
    var rects = (sketchState.snapCache || []).slice();
    sketchState.elements.forEach(function(el) {
      if (el.id === excludeId || !BOXY[el.type]) return;
      if (excludeId === '__multi' && sketchState.selectedElements.indexOf(el) !== -1) return;
      var b = elementBounds(el);
      rects.push({ left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height, sketch: el });
    });
    return rects;
  }

  // snapPoint snaps p's x to the nearest vertical edge and its y to the
  // nearest horizontal edge within SNAP_TOL. With opts.gaps, the next box
  // in a row of sketch boxes also snaps to that row's gap.
  function snapPoint(p, rects, opts) {
    var out = { x: p.x, y: p.y, rx: null, ry: null };
    var bx = SNAP_TOL + 0.001, by = SNAP_TOL + 0.001;
    rects.forEach(function(r) {
      [r.left, r.right].forEach(function(x) {
        var d = Math.abs(p.x - x);
        if (d < bx || (d === bx && r.sketch)) { bx = d; out.x = x; out.rx = r; }
      });
      [r.top, r.bottom].forEach(function(y) {
        var d = Math.abs(p.y - y);
        if (d < by || (d === by && r.sketch)) { by = d; out.y = y; out.ry = r; }
      });
    });
    if (opts && opts.gaps) {
      rowGapCandidates().forEach(function(c) {
        var d = Math.abs(p.x - c.x);
        if (d < bx) { bx = d; out.x = c.x; out.rx = c.ref; out.gap = c.gap; }
      });
    }
    return out;
  }

  // snapEdges: the smallest shift that puts one of `edges` on a rect edge.
  function snapEdges(edges, rects, axis) {
    var best = null;
    rects.forEach(function(r) {
      var lines = axis === 'x' ? [r.left, r.right] : [r.top, r.bottom];
      edges.forEach(function(e) {
        lines.forEach(function(l) {
          var d = l - e;
          if (Math.abs(d) <= SNAP_TOL && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, value: l, ref: r };
        });
      });
    });
    return best;
  }

  // rowGapCandidates: where the next box of an existing row would start if
  // it kept the row's gap ("three boxes, 16px apart").
  function rowGapCandidates() {
    var boxes = sketchState.elements.filter(function(el) { return el.type === 'rectangle' || el.type === 'ellipse'; })
      .map(elementBounds).sort(function(a, b) { return a.x - b.x; });
    var out = [];
    for (var i = 1; i < boxes.length; i++) {
      var a = boxes[i - 1], b = boxes[i];
      if (Math.abs(a.y - b.y) > 10) continue;
      var gap = b.x - (a.x + a.width);
      if (gap <= 0 || gap > 200) continue;
      var x = b.x + b.width + gap;
      out.push({ x: x, gap: gap, ref: { left: x, right: x, top: b.y, bottom: b.y + b.height, width: 0, height: b.height, sketch: b } });
    }
    return out;
  }

  // matchSize: a width/height of another sketch box within SNAP_TOL of v.
  function matchSize(v1, dim) {
    var best = null, bd = SNAP_TOL + 0.001;
    sketchState.elements.forEach(function(el) {
      if (!BOXY[el.type]) return;
      var b = elementBounds(el);
      var d = Math.abs(b[dim] - v1);
      if (d < bd) { bd = d; best = b[dim]; }
    });
    return best;
  }

  function addGuideX(x, ref, a, b) {
    var y1 = Math.min(ref.top, a.y, b.y) - 8;
    var y2 = Math.max(ref.bottom, a.y, b.y) + 8;
    sketchState.guides.push({ x1: x, y1: y1, x2: x, y2: y2 });
  }

  function addGuideY(y, ref, a, b) {
    var x1 = Math.min(ref.left, a.x, b.x) - 8;
    var x2 = Math.max(ref.right, a.x, b.x) + 8;
    sketchState.guides.push({ x1: x1, y1: y, x2: x2, y2: y });
  }

  // addGapPills labels the distance from box b to its nearest neighbour on
  // the left, right and above ("16").
  function addGapPills(b, excludeId) {
    var rects = snapRects(excludeId);
    var left = null, right = null, above = null;
    rects.forEach(function(r) {
      if (r.sketch && r.left === b.x && r.top === b.y) return;
      var vOverlap = Math.min(r.bottom, b.y + b.height) - Math.max(r.top, b.y);
      var hOverlap = Math.min(r.right, b.x + b.width) - Math.max(r.left, b.x);
      if (vOverlap > Math.min(r.height, b.height) * 0.5) {
        var gl = b.x - r.right;
        if (gl >= 1 && gl <= 160 && (!left || gl < left.gap)) left = { gap: gl, r: r };
        var gr = r.left - (b.x + b.width);
        if (gr >= 1 && gr <= 160 && (!right || gr < right.gap)) right = { gap: gr, r: r };
      }
      if (hOverlap > b.width * 0.5 && r.width >= 40) {
        var ga = b.y - r.bottom;
        if (ga >= 1 && ga <= 160 && (!above || ga < above.gap)) above = { gap: ga, r: r };
      }
    });
    if (left) sketchState.pills.push({ x: b.x - left.gap / 2, y: b.y + b.height / 2, text: String(Math.round(left.gap)), line: [b.x - left.gap, b.y + b.height / 2, b.x, b.y + b.height / 2] });
    if (right) sketchState.pills.push({ x: b.x + b.width + right.gap / 2, y: b.y + b.height / 2, text: String(Math.round(right.gap)), line: [b.x + b.width, b.y + b.height / 2, b.x + b.width + right.gap, b.y + b.height / 2] });
    if (above) sketchState.pills.push({ x: b.x + b.width / 2, y: b.y - above.gap / 2, text: String(Math.round(above.gap)), line: [b.x + b.width / 2, b.y - above.gap, b.x + b.width / 2, b.y] });
  }

  // ---- live tags ------------------------------------------------------------

  function showReadout(p, text) {
    var t = sketchState.ui && sketchState.ui.readout;
    if (!t) return;
    t.textContent = text;
    t.hidden = false;
    var x = Math.min(window.innerWidth - 160, p.x + 14);
    var y = Math.min(window.innerHeight - 28, p.y + 14);
    t.style.left = Math.round(x) + 'px';
    t.style.top = Math.round(y) + 'px';
  }

  function hideReadout() {
    var t = sketchState.ui && sketchState.ui.readout;
    if (t) t.hidden = true;
  }

  function hideLock() {
    var ui = sketchState.ui;
    if (!ui) return;
    if (ui.lock) ui.lock.hidden = true;
    if (ui.lockOutline) ui.lockOutline.hidden = true;
    clearTimeout(sketchState.lockTimer);
    sketchState.lockTimer = null;
  }

  function hideTags() {
    hideReadout();
    hideLock();
    clearTimeout(sketchState.interpTimer);
  }

  // scheduleLock resolves what the box being drawn will mean, once per
  // animation frame (elementsFromPoint is not free).
  function scheduleLock(b) {
    sketchState.lockBox = b;
    if (sketchState.lockTimer) return;
    var wait = 40 - (Date.now() - (sketchState.lockAt || 0));
    var run = function() {
      sketchState.lockTimer = null;
      sketchState.lockAt = Date.now();
      if (sketchState.lockBox && sketchState.isDrawing) showLockFor(sketchState.lockBox);
    };
    if (wait <= 0) run();
    else sketchState.lockTimer = setTimeout(run, wait);
  }

  // showLockFor tags the box with its meaning and outlines the element it
  // is locked to: "Around div.card “Revenue”" or "New · below …".
  function showLockFor(b, el) {
    var ui = sketchState.ui;
    if (!ui || !ui.lock) return;
    var meaning = boxMeaning(b, el);
    placeTag(ui.lock, b.x, b.y, meaning.text);
    if (meaning.around) {
      var r = meaning.around.getBoundingClientRect();
      var o = ui.lockOutline;
      o.style.left = Math.round(r.left - 2) + 'px';
      o.style.top = Math.round(r.top - 2) + 'px';
      o.style.width = Math.round(r.width + 4) + 'px';
      o.style.height = Math.round(r.height + 4) + 'px';
      o.hidden = false;
    } else {
      ui.lockOutline.hidden = true;
    }
  }

  function placeTag(tag, x, y, text) {
    tag.textContent = text;
    tag.hidden = false;
    var top = y - 30;
    if (top < 8) top = y + 8;
    tag.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - 220, x))) + 'px';
    tag.style.top = Math.round(top) + 'px';
  }

  // boxMeaning: the plain-language relation of a box to the page.
  function boxMeaning(b, el) {
    var label = el && el.label ? ' “' + cleanText(el.label, 24) + '”' : '';
    var t = boxTarget(b);
    if (t.around) return { text: 'Around ' + shortName(t.around), around: t.around };
    var holder = containerOf([b]);
    if (holder) return { text: (el && el.type === 'ellipse' ? 'New area' : 'New') + label + ' · inside ' + containerLabel(holder) };
    var n = neighbourOf(b);
    var kind = el && el.type === 'ellipse' ? 'New area' : 'New';
    if (n) return { text: kind + label + ' · ' + n.relation + ' ' + shortName(n.el) };
    return { text: kind + label + ' · on empty page' };
  }

  // showInterpretation: after a shape is drawn (or selected), say once what
  // it means; it steps back on its own.
  function showInterpretation(el) {
    var ui = sketchState.ui;
    if (!ui || !ui.lock) return;
    if (el.type === 'arrow' || el.type === 'line') {
      showArrowTag(el, { x: el.x + el.width / 2, y: el.y + el.height / 2 });
    } else if (BOXY[el.type]) {
      bindLabels();
      showLockFor(elementBounds(el), el);
    } else {
      return;
    }
    clearTimeout(sketchState.interpTimer);
    sketchState.interpTimer = setTimeout(function() {
      if (!sketchState.isDrawing) hideLock();
    }, 2400);
  }

  // showArrowTag: "Revenue → Active users" near the arrow.
  function showArrowTag(el, p) {
    var ui = sketchState.ui;
    if (!ui || !ui.lock) return;
    var from = endpointName(el.x, el.y, el);
    var to = endpointName(el.x + el.width, el.y + el.height, el);
    placeTag(ui.lock, Math.min(el.x, el.x + el.width), Math.min(el.y, el.y + el.height), from + ' → ' + to);
    ui.lockOutline.hidden = true;
  }

  // bindArrow records what each end of an arrow is on, at draw time (the
  // describe pass re-checks them).
  function bindArrow(el) {
    var t = endpointTarget(el.x, el.y, el);
    var h = endpointTarget(el.x + el.width, el.y + el.height, el);
    el.bind = { tail: t ? t.name : null, head: h ? h.name : null };
  }

  // ==========================================================================
  // TEXT
  // ==========================================================================

  // containingBox: the smallest sketch box that holds point (x, y).
  function containingBox(x, y, excludeId) {
    var best = null, area = Infinity;
    sketchState.elements.forEach(function(el) {
      if (!BOXY[el.type] || el.id === excludeId) return;
      var b = elementBounds(el);
      if (x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height && b.width * b.height < area) {
        best = el; area = b.width * b.height;
      }
    });
    return best;
  }

  // inlineTextEditor: a chromeless input in the text's final colour, face,
  // weight and size at the spot it will be drawn: a dashed baseline and the
  // caret, nothing else, so typing looks like writing on the page.
  function inlineTextEditor(x, y, value, size, family, color) {
    var input = document.createElement('input');
    input.type = 'text';
    input.className = '__devtool-sketch-text-input';
    input.value = value || '';
    input.setAttribute('aria-label', 'Sketch text');
    var bg = pageBackgroundColor();
    var lh = lineHeight(size);
    input.style.cssText = [
      'left: ' + x + 'px',
      'top: ' + y + 'px',
      'height: ' + lh + 'px',
      'line-height: ' + lh + 'px',
      'font: ' + textFont(size, family),
      'color: ' + color,
      'caret-color: ' + color,
      'text-shadow: 0 0 2px ' + bg + ', 0 0 3px ' + bg + ', 0 0 4px ' + bg
    ].join(';');
    input.placeholder = 'Type…';
    var fit = function() {
      var ctx = sketchState.ctx;
      var w = 120;
      if (ctx && ctx.measureText) {
        ctx.font = textFont(size, family);
        w = ctx.measureText(input.value || input.placeholder).width + size * 0.6;
      }
      input.style.width = Math.max(size * 2, Math.ceil(w)) + 'px';
    };
    input.addEventListener('input', fit);
    fit();
    return input;
  }

  function measureTextEl(textEl) {
    var ctx = sketchState.ctx;
    if (!ctx) return;
    ctx.font = textFont(textEl.fontSize, textEl.fontFamily);
    var metrics = ctx.measureText(textEl.text);
    textEl.width = metrics.width;
    textEl.height = lineHeight(textEl.fontSize);
  }

  function remeasureText() {
    if (!sketchState.ctx) return;
    sketchState.elements.forEach(function(el) { if (el.type === 'text') measureTextEl(el); });
  }

  // showTextInput: inside a box the text is that box's label (UI sans, the
  // box's ink); elsewhere it is a note (hand face), on a plate when it sits
  // over page content.
  function showTextInput(pos) {
    var box = containingBox(pos.x, pos.y);
    var family = box ? SANS_FAMILY : HAND_FAMILY;
    var color = box ? box.strokeColor : sketchState.strokeColor;
    var size = sketchState.fontSize;
    var top = pos.y - lineHeight(size) / 2;
    if (box) {
      // A label sits inside its box, clear of the stroke, never on it.
      var bb = elementBounds(box);
      var pad = 8 + (box.strokeWidth || 2) / 2;
      top = Math.max(top, bb.y + pad);
      pos = { x: Math.max(pos.x, bb.x + pad + 4), y: pos.y };
    }
    var input = inlineTextEditor(pos.x, top, '', size, family, color);
    var done = false;
    var pendingId = newId();

    var build = function(text) {
      var textEl = createElement('text', { x: pos.x, y: top, text: text, fontFamily: family, strokeColor: color, fontSize: size });
      textEl.id = pendingId;
      textEl.role = box ? 'label' : 'note';
      if (!box) {
        var under = pointTarget(pos.x, pos.y);
        textEl.plate = !!(under && !isHuge(under));
      }
      measureTextEl(textEl);
      return textEl;
    };

    var commit = function() {
      if (done) return;
      done = true;
      sketchState.activeEditor = null;
      var text = input.value.trim();
      if (text) {
        var textEl = build(text);
        addElement(textEl);
        render();
        showInterpretation(box || textEl);
      }
      if (input.parentNode) input.parentNode.removeChild(input);
    };
    // preview: the text as it would commit now, for readers (toJSON) that run
    // while the user is still typing; null while the editor is empty.
    var preview = function() {
      var text = input.value.trim();
      if (!text) return null;
      var el = build(text);
      el.pending = true;
      return { add: el };
    };
    input.onblur = commit;
    input.onkeydown = function(e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
    };
    sketchState.activeEditor = { commit: commit, input: input, preview: preview };
    sketchState.container.appendChild(input);
    input.focus();
  }

  function editElementText(el) {
    var isText = el.type === 'text';
    var input = isText
      ? inlineTextEditor(el.x, el.y, el.text, el.fontSize, el.fontFamily, el.strokeColor)
      : inlineTextEditor(el.x + 10, el.y + 6, el.text, el.fontSize, SANS_FAMILY, '#1e293b');
    var original = el.text;
    var done = false;
    // The canvas copy of the words hides while the editor shows them in place.
    sketchState.editingId = el.id;
    render();

    var commit = function() {
      if (done) return;
      done = true;
      sketchState.activeEditor = null;
      sketchState.editingId = null;
      if (input.value !== original) {
        saveHistory();
        el.text = input.value;
        if (isText) measureTextEl(el);
      }
      if (input.parentNode) input.parentNode.removeChild(input);
      render();
    };
    var preview = function() {
      if (input.value === original) return null;
      var copy = {};
      Object.keys(el).forEach(function(k) { copy[k] = el[k]; });
      copy.text = input.value;
      copy.pending = true;
      return { replace: el, with: copy };
    };
    input.onblur = commit;
    input.onkeydown = function(e) {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
    };
    sketchState.activeEditor = { commit: commit, input: input, preview: preview };
    sketchState.container.appendChild(input);
    input.select();
  }

  // ============================================================================
  // VOICE ANNOTATION
  // ============================================================================

  function toggleVoiceAnnotation() {
    var voice = window.__devtool_voice;
    if (!voice) return;
    if (sketchState.isVoiceListening) stopVoiceAnnotation();
    else startVoiceAnnotation();
  }

  function startVoiceAnnotation() {
    var voice = window.__devtool_voice;
    if (!voice) return;
    voice.init({
      onResult: handleVoiceResult,
      onError: handleVoiceError,
      onStateChange: handleVoiceStateChange
    });
    sketchState.voiceAnnotationPos = {
      x: window.innerWidth / 2 - 50,
      y: window.innerHeight / 2
    };
    voice.start('annotate', sketchState.voiceAnnotationPos);
    sketchState.isVoiceListening = true;
    updateVoiceButtonState();
    showVoiceIndicator();
  }

  function stopVoiceAnnotation() {
    var voice = window.__devtool_voice;
    if (!voice) return;
    voice.stop();
    sketchState.isVoiceListening = false;
    updateVoiceButtonState();
    hideVoiceIndicator();
  }

  function handleVoiceResult(result) {
    if (!result.isFinal) {
      updateVoiceIndicator(result.transcript);
      return;
    }
    if (result.transcript && result.transcript.trim()) {
      var pos = sketchState.voiceAnnotationPos || { x: 100, y: 100 };
      var textEl = createElement('text', { x: pos.x, y: pos.y, text: result.transcript.trim(), fontFamily: HAND_FAMILY });
      textEl.role = 'note';
      measureTextEl(textEl);
      addElement(textEl);
      render();
      sketchState.voiceAnnotationPos.y += textEl.fontSize + 10;
    }
    stopVoiceAnnotation();
  }

  function handleVoiceError(error) {
    console.error('[DevTool Sketch] Voice error:', error);
    stopVoiceAnnotation();
    hideVoiceIndicator();
    showVoiceIndicator('Error: ' + (error.message || error.error));
    setTimeout(hideVoiceIndicator, 3000);
  }

  function handleVoiceStateChange(state) {
    sketchState.isVoiceListening = state.listening;
    updateVoiceButtonState();
    if (!state.listening) hideVoiceIndicator();
  }

  function updateVoiceButtonState() {
    var b = sketchState.voiceBtn;
    if (!b) return;
    b.setAttribute('aria-pressed', sketchState.isVoiceListening ? 'true' : 'false');
    b.title = sketchState.isVoiceListening ? 'Stop dictating (listening…)' : 'Dictate a note';
  }

  function showVoiceIndicator(text) {
    if (!sketchState.container) return;
    var existing = sketchState.container.querySelector('#__devtool-voice-indicator');
    if (existing) {
      if (text) existing.lastChild.textContent = text;
      return;
    }
    var indicator = document.createElement('div');
    indicator.id = '__devtool-voice-indicator';
    indicator.className = 'agnt-hint';
    indicator.style.cssText = 'top: 80px; bottom: auto; z-index: ' + SK_Z.critical;
    var k = kit();
    if (k) indicator.appendChild(k.icon('message', 16));
    var label = document.createElement('span');
    label.textContent = text || 'Listening…';
    indicator.appendChild(label);
    sketchState.container.appendChild(indicator);
  }

  function updateVoiceIndicator(text) {
    var indicator = sketchState.container ? sketchState.container.querySelector('#__devtool-voice-indicator') : null;
    if (indicator && indicator.lastChild) indicator.lastChild.textContent = text || 'Listening…';
  }

  function hideVoiceIndicator() {
    var indicator = sketchState.container ? sketchState.container.querySelector('#__devtool-voice-indicator') : null;
    if (indicator && indicator.parentNode) indicator.parentNode.removeChild(indicator);
  }

  // Listen for voice commands from voice module
  document.addEventListener('devtool-voice-command', function(e) {
    if (!sketchState.isActive) return;
    var cmd = e.detail;
    if (cmd.tool) {
      setTool(cmd.tool);
    } else if (cmd.action) {
      switch (cmd.action) {
        case 'undo': undo(); break;
        case 'redo': redo(); break;
        case 'save': saveAndSend(); break;
        case 'clear': clearAll(); break;
        case 'close': close(); break;
        case 'selectAll': selectAll(); break;
        case 'delete': deleteSelected(); break;
      }
    } else if (cmd.color) {
      sketchState.strokeColor = cmd.color;
      updateSelectedElements({ strokeColor: cmd.color });
    } else if (cmd.strokeWidth) {
      sketchState.strokeWidth = cmd.strokeWidth;
      updateSelectedElements({ strokeWidth: cmd.strokeWidth });
    }
    render();
  });

  function selectAll() {
    sketchState.selectedElements = sketchState.elements.slice();
    render();
  }

  function deleteSelected() {
    if (!sketchState.selectedElements.length) return;
    saveHistory();
    var gone = sketchState.selectedElements.map(function(el) { return el.id; });
    sketchState.elements = sketchState.elements.filter(function(el) { return gone.indexOf(el.id) === -1; });
    sketchState.selectedElements = [];
    hideTags();
    applyRooms();
    render();
  }

  // ==========================================================================
  // HISTORY
  // ==========================================================================
  //
  // Every mutation calls saveHistory() BEFORE it changes the drawing, so the
  // live state is never in the array. history[0..historyIndex] are the states
  // undo returns to (newest last); history[historyIndex+1..] are the states
  // redo returns to (nearest first). Undo and redo each swap the live state
  // with the neighbouring snapshot, so every step moves exactly one state and
  // the state left behind is kept for the opposite direction.
  function saveHistory() {
    sketchState.history = sketchState.history.slice(0, sketchState.historyIndex + 1);
    sketchState.history.push(JSON.stringify(sketchState.elements));
    sketchState.historyIndex = sketchState.history.length - 1;
    if (sketchState.history.length > 50) {
      sketchState.history.shift();
      sketchState.historyIndex--;
    }
  }

  function swapLiveWith(index) {
    var live = JSON.stringify(sketchState.elements);
    sketchState.elements = JSON.parse(sketchState.history[index]);
    sketchState.history[index] = live;
    sketchState.selectedElements = [];
    hideTags();
    applyRooms();
    render();
  }

  function undo() {
    if (sketchState.historyIndex >= 0) {
      swapLiveWith(sketchState.historyIndex);
      sketchState.historyIndex--;
      refreshHistoryButtons();
    }
  }

  function redo() {
    if (sketchState.historyIndex < sketchState.history.length - 1) {
      sketchState.historyIndex++;
      swapLiveWith(sketchState.historyIndex);
      refreshHistoryButtons();
    }
  }

  function copySelection() {
    if (sketchState.selectedElements.length > 0) {
      sketchState.clipboard = JSON.stringify(sketchState.selectedElements);
    }
  }

  function pasteClipboard() {
    if (!sketchState.clipboard) return;
    saveHistory();
    var elements = JSON.parse(sketchState.clipboard);
    elements.forEach(function(el) {
      el.id = newId();
      el.x += 20;
      el.y += 20;
      sketchState.elements.push(el);
    });
    sketchState.selectedElements = elements;
    render();
  }

  // clearAll is one undoable step, and says so with an Undo action.
  function clearAll() {
    if (sketchState.elements.length === 0) return;
    var n = sketchState.elements.length;
    saveHistory();
    sketchState.elements = [];
    sketchState.selectedElements = [];
    hideTags();
    applyRooms();
    render();
    var toast = window.__devtool_toast;
    if (toast && toast.show) {
      toast.show({
        type: 'info', key: 'sketch:clear', duration: 5000,
        message: 'Sketch cleared · ' + n + (n === 1 ? ' shape' : ' shapes'),
        actions: [{ label: 'Undo', onClick: function() { if (sketchState.isActive) undo(); } }]
      });
    } else {
      flashHint([[null, 'Sketch cleared'], ['Mod+Z', 'undo']], 3000);
    }
  }

  // ==========================================================================
  // PAGE PREVIEWS: make room, and a new page in this app's layout
  // ==========================================================================
  //
  // Both change the live page while sketch is open, and only then. agnt sets
  // inline styles on the page's own elements, keeping what was there, and
  // puts them back when the room is undone, erased or cleared, when the
  // blank page is switched off, and when sketch closes. The page's source
  // never changes: the AI reads the intent in the sketch summary.

  var ROOM_MIN = 12, ROOM_MAX = 2400;
  var preview = { rooms: [], blank: null };

  function hasPreview() { return preview.rooms.length > 0 || !!preview.blank; }

  // sectionAt: the page section a Make room drag moves. From the element
  // under the pointer it walks up to the first section-like block (section,
  // article, aside, header, footer, form, figure, or a child of main or the
  // body). main and the body never move, and a pinned element (fixed,
  // sticky, absolute) is refused: moving it opens no space. Returns {el} or
  // {error} with the reason for the hint.
  function sectionAt(x, y) {
    var hits = pageElementsAt(x, y);
    for (var cur = hits[0]; cur && cur.nodeType === 1; cur = cur.parentElement) {
      var tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body' || tag === 'main' || cur.getAttribute('role') === 'main') break;
      var parent = cur.parentElement;
      var ptag = parent ? parent.tagName.toLowerCase() : '';
      var sectionLike = /^(section|article|aside|header|footer|form|figure)$/.test(tag) ||
        ptag === 'body' || ptag === 'main' || (parent && parent.getAttribute('role') === 'main');
      if (!sectionLike) continue;
      var position = '';
      try { position = getComputedStyle(cur).position; } catch (e) { position = ''; }
      if (position === 'fixed' || position === 'sticky' || position === 'absolute') {
        return { error: shortName(cur) + ' is pinned (position: ' + position + '), so moving it opens no space' };
      }
      return { el: cur };
    }
    return { error: 'No page section under the pointer to move' };
  }

  function roomEntry(el) {
    for (var i = 0; i < preview.rooms.length; i++) if (preview.rooms[i].el === el) return preview.rooms[i];
    var base = 0;
    try { base = parseFloat(getComputedStyle(el).marginTop) || 0; } catch (e) { base = 0; }
    var entry = { el: el, value: el.style.getPropertyValue('margin-top'), priority: el.style.getPropertyPriority('margin-top'), base: base, extra: 0 };
    preview.rooms.push(entry);
    return entry;
  }

  function setRoom(el, gap) {
    var entry = roomEntry(el);
    el.style.setProperty('margin-top', Math.round(entry.base + gap + entry.extra) + 'px', 'important');
    return entry;
  }

  function restoreRoom(entry) {
    if (entry.value) entry.el.style.setProperty('margin-top', entry.value, entry.priority);
    else entry.el.style.removeProperty('margin-top');
  }

  function roomTarget(r) {
    var el = null;
    try { el = r.selector ? document.querySelector(r.selector) : null; } catch (e) { el = null; }
    return el && !isOwnNode(el) ? el : null;
  }

  // applyRooms makes the page match the room shapes in the drawing: every
  // room's section is moved down by its gap, and a section whose room is
  // gone gets its own margin back. A section that is no longer on the page
  // is named in the hint, never skipped quietly.
  function applyRooms() {
    var want = [], missing = [];
    sketchState.elements.forEach(function(r) {
      if (r.type !== 'room') return;
      var el = roomTarget(r);
      if (!el) { missing.push(r.name); return; }
      want.push(el);
      setRoom(el, r.gap);
    });
    preview.rooms = preview.rooms.filter(function(entry) {
      if (want.indexOf(entry.el) !== -1) return true;
      restoreRoom(entry);
      return false;
    });
    if (missing.length && sketchState.isActive) {
      flashHint([[null, 'Cannot find ' + missing.join(', ') + ' on the page now, so it is not moved']], 3600, 'warning');
    }
  }

  function beginRoomDrag(pos) {
    var found = sectionAt(pos.x, pos.y);
    if (!found.el) {
      sketchState.isDrawing = false;
      flashHint([[null, found.error]], 3200, 'warning');
      return;
    }
    var el = found.el;
    var selector = selectorFor(el);
    var existing = null;
    sketchState.elements.forEach(function(r) { if (r.type === 'room' && roomTarget(r) === el) existing = r; });
    var base = existing ? existing.gap : 0;
    var rect = el.getBoundingClientRect();
    var top = existing ? existing.y : rect.top;
    var shape = createElement('room', { x: rect.left, y: top, width: rect.width, height: base, strokeColor: chrome().accent });
    shape.gap = base;
    shape.selector = selector;
    shape.name = targetName(el);
    sketchState.roomDrag = { el: el, existing: existing, base: base, startY: pos.y, top: top, shape: shape };
  }

  function dragRoom(pos) {
    var d = sketchState.roomDrag;
    var gap = Math.max(0, Math.min(ROOM_MAX, Math.round(d.base + pos.y - d.startY)));
    d.shape.gap = gap;
    d.shape.height = gap;
    setRoom(d.el, gap);
    showReadout(pos, 'Move ' + shortName(d.el) + ' down ' + gap + 'px');
  }

  // endRoomDrag commits the room as one undoable step and returns it, or
  // puts the page back when the drag was too short to mean anything.
  function endRoomDrag() {
    var d = sketchState.roomDrag;
    sketchState.roomDrag = null;
    hideReadout();
    if (!d) return null;
    var gap = d.shape.gap;
    if (gap < ROOM_MIN) {
      if (d.existing) {
        saveHistory();
        sketchState.elements = sketchState.elements.filter(function(r) { return r !== d.existing; });
      }
      applyRooms();
      return null;
    }
    // Margins can collapse into a neighbour's: measure the space that really
    // opened, and make up the difference once.
    var entry = setRoom(d.el, gap);
    var opened = d.el.getBoundingClientRect().top - d.top;
    if (opened > 0 && opened < gap - 1) { entry.extra += gap - opened; setRoom(d.el, gap); }
    var room = d.existing;
    if (room) {
      saveHistory();
      room.gap = gap;
      room.height = gap;
    } else {
      room = d.shape;
      addElement(room);
    }
    applyRooms();
    flashHint([[null, 'Room made: ' + gap + 'px above ' + shortName(d.el) + ' · draw what goes there']], 2400);
    return room;
  }

  // roomAround: the room whose gap holds the middle of bounds b, or null.
  function roomAround(b) {
    var cx = b.x + b.width / 2, cy = b.y + b.height / 2, hit = null;
    sketchState.elements.forEach(function(r) {
      if (r.type !== 'room') return;
      if (cx >= r.x - CONTAIN_TOL && cx <= r.x + r.width + CONTAIN_TOL && cy >= r.y - CONTAIN_TOL && cy <= r.y + r.height + CONTAIN_TOL) hit = r;
    });
    return hit;
  }

  function drawRoom(ctx, el) {
    var ch = chrome();
    var accent = el.strokeColor || ch.accent;
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = accent;
    ctx.fillRect(el.x, el.y, el.width, el.height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(el.x + 1, el.y + 1, Math.max(0, el.width - 2), Math.max(0, el.height - 2));
    ctx.setLineDash([]);
    if (el.height >= 28) {
      ctx.font = '600 14px ' + SANS_FAMILY;
      ctx.fillStyle = accent;
      ctx.fillText('New space · ' + Math.round(el.gap) + 'px', el.x + 12, el.y + 22);
    }
    ctx.restore();
  }

  // contentRegion: the element that holds this page's content: <main> (or
  // role=main), else the largest block beside the page's header, navigation
  // or footer, looking through single wrappers such as div#root. With
  // neither, it says so instead of guessing.
  var FRAME_TAGS = /^(header|nav|footer)$/;
  var FRAME_ROLES = /^(banner|navigation|contentinfo)$/;
  var INERT_TAGS = /^(script|style|template|noscript|link|meta)$/;
  function isFrame(el) {
    return FRAME_TAGS.test(el.tagName.toLowerCase()) || FRAME_ROLES.test(el.getAttribute('role') || '');
  }
  function contentRegion() {
    var main = null;
    try { main = document.querySelector('main, [role="main"]'); } catch (e) { main = null; }
    if (main && !isOwnNode(main)) return { el: main };
    var scope = document.body;
    for (var depth = 0; scope && depth < 4; depth++) {
      var kids = [];
      for (var i = 0; i < scope.children.length; i++) {
        var k = scope.children[i];
        if (!isOwnNode(k) && !INERT_TAGS.test(k.tagName.toLowerCase())) kids.push(k);
      }
      var frame = kids.some(isFrame);
      var content = kids.filter(function(k) { return !isFrame(k); });
      if (frame && content.length) {
        var best = null, bestArea = -1;
        content.forEach(function(k) {
          var r = k.getBoundingClientRect();
          if (r.width * r.height > bestArea) { best = k; bestArea = r.width * r.height; }
        });
        return { el: best };
      }
      if (kids.length !== 1) break;
      scope = kids[0];
    }
    return { error: 'Cannot find this page\'s content area: no <main>, and no block beside a header, nav or footer' };
  }

  // setBlankPage(true) shows this app's layout as a blank page: the header,
  // navigation and footer stay, the content area's children are hidden and
  // it keeps at least the rest of the screen's height. Returns false (and
  // says why in the hint) when there is no content area to empty.
  function setBlankPage(on) {
    if (on && !sketchState.isActive) return false;
    if (!on) {
      sketchState.blankPage = null;
      clearBlank();
      refreshStyleBar();
      return true;
    }
    if (preview.blank) return true;
    var found = contentRegion();
    if (!found.el) {
      flashHint([[null, found.error]], 4000, 'warning');
      refreshStyleBar();
      return false;
    }
    sketchState.blankPage = {
      selector: selectorFor(found.el),
      name: targetName(found.el).replace(/ ".*"$/, ''),
      path: location.pathname || '/'
    };
    applyBlank(found.el);
    flashHint([[null, 'New page in this layout · draw its content in the empty area']], 2400);
    refreshStyleBar();
    render();
    return true;
  }

  function applyBlank(el) {
    clearBlank();
    var r = el.getBoundingClientRect();
    var hidden = [];
    for (var i = 0; i < el.children.length; i++) {
      var c = el.children[i];
      if (isOwnNode(c) || isFrame(c) || INERT_TAGS.test(c.tagName.toLowerCase())) continue;
      hidden.push({ el: c, value: c.style.getPropertyValue('display'), priority: c.style.getPropertyPriority('display') });
      c.style.setProperty('display', 'none', 'important');
    }
    var minHeight = Math.max(400, Math.round((window.innerHeight || 0) - Math.max(0, r.top)));
    preview.blank = { el: el, hidden: hidden, value: el.style.getPropertyValue('min-height'), priority: el.style.getPropertyPriority('min-height') };
    el.style.setProperty('min-height', minHeight + 'px', 'important');
  }

  function clearBlank() {
    var b = preview.blank;
    if (!b) return;
    preview.blank = null;
    b.hidden.forEach(function(h) {
      if (h.value) h.el.style.setProperty('display', h.value, h.priority);
      else h.el.style.removeProperty('display');
    });
    if (b.value) b.el.style.setProperty('min-height', b.value, b.priority);
    else b.el.style.removeProperty('min-height');
  }

  // applyPreview: on open (or reopen to edit), put the drawing's page
  // changes back on the page.
  function applyPreview() {
    if (sketchState.blankPage && !preview.blank) {
      var el = null;
      try { el = document.querySelector(sketchState.blankPage.selector); } catch (e) { el = null; }
      if (el) applyBlank(el);
      else flashHint([[null, 'Cannot find the content area for the new page any more']], 3600, 'warning');
    }
    applyRooms();
  }

  function revertPreview() {
    preview.rooms.forEach(restoreRoom);
    preview.rooms = [];
    clearBlank();
  }

  function blankPageSentence() {
    var b = sketchState.blankPage;
    return 'New page in this app\'s layout (as on ' + b.path + '): keep its header, navigation and footer; ' +
      (b.name || b.selector) + ' is shown empty, and what is drawn in it is the new page\'s content.';
  }

  // ==========================================================================
  // RENDER
  // ==========================================================================

  function render() {
    var ctx = sketchState.ctx;
    var canvas = sketchState.canvas;
    if (!ctx || !canvas) return;
    var dpr = sketchState.dpr || 1;
    if (ctx.setTransform) ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var w = canvas.width / dpr, h = canvas.height / dpr;

    // Background: 'none' leaves the real page showing; 'capture' draws the
    // captured page (optionally inverted) under a wash; 'solid' is a wash.
    var op = sketchState.backgroundOpacity;
    if (sketchState.backgroundMode === 'capture' && sketchState.backgroundImage) {
      if (sketchState.invertBackground) {
        ctx.save();
        ctx.filter = 'invert(1) hue-rotate(180deg)';
        ctx.drawImage(sketchState.backgroundImage, 0, 0, w, h);
        ctx.restore();
      } else {
        ctx.drawImage(sketchState.backgroundImage, 0, 0, w, h);
      }
      if (op > 0) {
        ctx.fillStyle = sketchState.invertBackground ? 'rgba(0, 0, 0, ' + op + ')' : 'rgba(255, 255, 255, ' + op + ')';
        ctx.fillRect(0, 0, w, h);
      }
    } else if (sketchState.backgroundMode === 'solid') {
      ctx.fillStyle = sketchState.invertBackground ? 'rgba(0, 0, 0, ' + op + ')' : 'rgba(255, 255, 255, ' + op + ')';
      ctx.fillRect(0, 0, w, h);
    }

    // Dot grid: opt-in only (More > Grid, or G).
    if (sketchState.showGrid) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
      for (var x = 0; x < w; x += 20) {
        for (var y = 0; y < h; y += 20) {
          ctx.beginPath();
          ctx.arc(x, y, 1, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    var halo = pageBackgroundColor();
    sketchState.elements.forEach(function(el) { drawElement(ctx, el, { haloColor: halo }); });

    if (sketchState.roomDrag && sketchState.roomDrag.shape) drawElement(ctx, sketchState.roomDrag.shape, { haloColor: halo });

    // The shape being drawn: full ink (direct manipulation never fades),
    // plus the arrow's open tail so the start is visible.
    if (sketchState.currentElement) {
      var cur = sketchState.currentElement;
      drawElement(ctx, cur, { haloColor: halo });
      if (cur.type === 'arrow' || cur.type === 'line') {
        ctx.save();
        ctx.lineWidth = 2;
        ctx.strokeStyle = cur.strokeColor;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cur.x, cur.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    drawGuides(ctx);

    if (sketchState.selectionBox) {
      var box = normalizeRect(sketchState.selectionBox);
      var ch = chrome();
      ctx.save();
      ctx.strokeStyle = ch.accent;
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 5]);
      ctx.strokeRect(box.x, box.y, box.width, box.height);
      ctx.globalAlpha = 0.12;
      ctx.fillStyle = ch.accent;
      ctx.fillRect(box.x, box.y, box.width, box.height);
      ctx.restore();
    }

    sketchState.selectedElements.forEach(function(el) { drawSelectionHandles(ctx, el); });
    refreshHistoryButtons();
  }

  // drawGuides: 1px alignment guides and gap pills (never exported).
  function drawGuides(ctx) {
    if (!sketchState.guides.length && !sketchState.pills.length) return;
    var ch = chrome();
    ctx.save();
    ctx.strokeStyle = ch.accent;
    ctx.lineWidth = 1;
    sketchState.guides.forEach(function(g) {
      ctx.beginPath();
      ctx.moveTo(Math.round(g.x1) + 0.5, Math.round(g.y1) + 0.5);
      ctx.lineTo(Math.round(g.x2) + 0.5, Math.round(g.y2) + 0.5);
      ctx.stroke();
    });
    ctx.font = '600 12px ' + SANS_FAMILY;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    sketchState.pills.forEach(function(p) {
      if (p.line) {
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(p.line[0], p.line[1]);
        ctx.lineTo(p.line[2], p.line[3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      var tw = (ctx.measureText(p.text).width || 14) + 10;
      roundRectPath(ctx, p.x - tw / 2, p.y - 9, tw, 18, 9);
      ctx.fillStyle = ch.accent;
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(p.text, p.x, p.y + 0.5);
    });
    ctx.restore();
  }

  // Ink types get a halo pass in the page's own background colour under
  // them, so a stroke or a word stays legible where it crosses page text,
  // on light and dark pages alike, in the canvas and in the exported PNG.
  var HALO_TYPES = { rectangle: 1, ellipse: 1, line: 1, arrow: 1, freedraw: 1, text: 1, marker: 1 };

  function drawElement(ctx, el, opts) {
    opts = opts || {};
    if (el.type === 'text' && sketchState.editingId === el.id) return; // the inline editor shows it
    if (HALO_TYPES[el.type] && opts.halo !== false && !(el.type === 'text' && el.plate)) {
      paintElement(ctx, el, opts, true);
    }
    paintElement(ctx, el, opts, false);
  }

  function paintElement(ctx, el, opts, halo) {
    ctx.save();
    var haloColor = opts.haloColor || pageBackgroundColor();
    var ink = halo ? haloColor : el.strokeColor;
    var baseWidth = el.strokeWidth || 2;
    ctx.strokeStyle = ink;
    ctx.fillStyle = halo ? 'transparent' : el.fillColor;
    ctx.lineWidth = baseWidth + (halo ? 4 : 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (halo) ctx.globalAlpha *= 0.85;
    if (opts.ghost) ctx.setLineDash([6, 6]);
    var fill = halo ? 'transparent' : el.fillColor;

    var oldRoughness = sketchState.roughness;
    sketchState.roughness = el.roughness || 0;
    seed(el.id);

    switch (el.type) {
      case 'rectangle':
        roughness.rect(ctx, el.x, el.y, el.width, el.height, fill, 6);
        break;

      case 'ellipse':
        roughness.ellipse(ctx, el.x + el.width / 2, el.y + el.height / 2,
          Math.abs(el.width / 2), Math.abs(el.height / 2), fill);
        break;

      case 'line':
        roughness.line(ctx, el.x, el.y, el.x + el.width, el.y + el.height);
        break;

      case 'arrow':
        drawArrow(ctx, el, halo, ink);
        break;

      case 'marker':
        drawPin(ctx, el, halo, ink);
        break;

      case 'room':
        drawRoom(ctx, el);
        break;

      case 'freedraw':
        drawStroke(ctx, el);
        break;

      case 'text':
        drawText(ctx, el, halo, haloColor);
        break;

      case 'note':
        ctx.setLineDash([]);
        ctx.fillStyle = el.fillColor || '#fff9c4';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        ctx.strokeStyle = '#e0c000';
        ctx.lineWidth = 2;
        roughness.rect(ctx, el.x, el.y, el.width, el.height);
        ctx.fillStyle = '#333';
        ctx.font = textFont(el.fontSize, HAND_FAMILY);
        wrapText(ctx, el.text, el.x + 10, el.y + 20, el.width - 20, el.fontSize + 4);
        break;

      case 'button':
        ctx.fillStyle = '#f0f0f0';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        roughness.rect(ctx, el.x, el.y, el.width, el.height, null, 6);
        ctx.fillStyle = '#333';
        ctx.font = '600 ' + el.fontSize + 'px ' + SANS_FAMILY;
        ctx.textAlign = 'center';
        ctx.fillText(el.text, el.x + el.width / 2, el.y + el.height / 2 + el.fontSize / 3);
        ctx.textAlign = 'left';
        break;

      case 'input':
        ctx.fillStyle = '#fff';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        roughness.rect(ctx, el.x, el.y, el.width, el.height, null, 6);
        ctx.fillStyle = '#999';
        ctx.font = el.fontSize + 'px ' + SANS_FAMILY;
        ctx.fillText(el.text, el.x + 10, el.y + el.height / 2 + el.fontSize / 3);
        break;

      case 'image':
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(el.x, el.y, el.width, el.height);
        roughness.rect(ctx, el.x, el.y, el.width, el.height);
        ctx.strokeStyle = '#ccc';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(el.x, el.y);
        ctx.lineTo(el.x + el.width, el.y + el.height);
        ctx.moveTo(el.x + el.width, el.y);
        ctx.lineTo(el.x, el.y + el.height);
        ctx.stroke();
        ctx.fillStyle = '#999';
        ctx.font = el.fontSize + 'px ' + SANS_FAMILY;
        ctx.textAlign = 'center';
        ctx.fillText(el.text || 'Image', el.x + el.width / 2, el.y + el.height / 2);
        ctx.textAlign = 'left';
        break;
    }

    sketchState.roughness = oldRoughness;
    ctx.restore();
  }

  function drawStroke(ctx, el) {
    if (el.points.length < 2) return;
    var hasPressure = el.points[0].pressure !== undefined && el.points[0].pressure !== 0.5;
    var base = ctx.lineWidth;
    if (hasPressure) {
      for (var i = 1; i < el.points.length; i++) {
        var p0 = el.points[i - 1];
        var p1 = el.points[i];
        // pressure 0 -> 0.3x, 0.5 -> 1x, 1 -> 2x the base width
        var pressureFactor = 0.3 + (p1.pressure || 0.5) * 1.7;
        ctx.lineWidth = (base - (el.strokeWidth || 2)) + (el.strokeWidth || 2) * pressureFactor;
        ctx.beginPath();
        ctx.moveTo(el.x + p0.x, el.y + p0.y);
        ctx.lineTo(el.x + p1.x, el.y + p1.y);
        ctx.stroke();
      }
      return;
    }
    // Uniform width: quadratic curves through segment midpoints smooth the
    // jagged pointer samples.
    var pts = el.points;
    ctx.beginPath();
    ctx.moveTo(el.x + pts[0].x, el.y + pts[0].y);
    for (var j = 1; j < pts.length - 1; j++) {
      var mx = (pts[j].x + pts[j + 1].x) / 2;
      var my = (pts[j].y + pts[j + 1].y) / 2;
      ctx.quadraticCurveTo(el.x + pts[j].x, el.y + pts[j].y, el.x + mx, el.y + my);
    }
    var lp = pts[pts.length - 1];
    ctx.lineTo(el.x + lp.x, el.y + lp.y);
    ctx.stroke();
  }

  // drawText: labels in the UI sans, notes in the hand face. A note over
  // page content sits on a plate (page background, a 14% wash of its ink,
  // a 1px ink keyline) instead of a halo.
  function drawText(ctx, el, halo, haloColor) {
    var size = el.fontSize || 24;
    var family = el.fontFamily || HAND_FAMILY;
    ctx.setLineDash([]);
    ctx.font = textFont(size, family);
    ctx.textBaseline = 'middle';
    var lh = lineHeight(size);
    var cy = el.y + lh / 2;
    if (halo) {
      ctx.lineWidth = 4;
      ctx.strokeText(el.text, el.x, cy);
      return;
    }
    if (el.plate) {
      var w = el.width || (ctx.measureText(el.text).width || 40);
      var ink = hexToRgb(el.strokeColor) || { r: 99, g: 102, b: 241 };
      roundRectPath(ctx, el.x - 8, el.y - 4, w + 16, lh + 8, 6);
      // Relative to the pass's alpha, so a ghost's plate fades with it.
      var a0 = ctx.globalAlpha;
      ctx.fillStyle = haloColor;
      ctx.globalAlpha = a0 * 0.92;
      ctx.fill();
      ctx.globalAlpha = a0;
      ctx.fillStyle = rgba(ink, 0.08);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = rgba(ink, 0.6);
      ctx.stroke();
    }
    ctx.fillStyle = el.strokeColor;
    ctx.fillText(el.text, el.x, cy);
  }

  function drawPin(ctx, el, halo, ink) {
    var pinX = el.x, pinY = el.y, pinR = 14, pinH = 8;
    var color = halo ? ink : el.strokeColor;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(pinX, pinY - pinR, pinR, 0, Math.PI * 2);
    ctx.moveTo(pinX - 6, pinY - 4);
    ctx.lineTo(pinX, pinY + pinH);
    ctx.lineTo(pinX + 6, pinY - 4);
    if (halo) { ctx.lineWidth = 4; ctx.stroke(); return; }
    ctx.fillStyle = color;
    ctx.fill();
    var rgb = hexToRgb(color);
    ctx.fillStyle = rgb && luminance(rgb) > 0.6 ? '#111827' : '#ffffff';
    ctx.font = '700 13px ' + SANS_FAMILY;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(el.text, pinX, pinY - pinR);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // drawArrow draws from the tail (x, y: where the drag began) to the head
  // (x + width, y + height: where it ended). The head scales with the
  // stroke (4.5x, at least 14px) so direction reads at a glance.
  function drawArrow(ctx, el, halo, ink) {
    var x1 = el.x, y1 = el.y, x2 = el.x + el.width, y2 = el.y + el.height;
    var angle = Math.atan2(y2 - y1, x2 - x1);
    var headLen = Math.max(14, (el.strokeWidth || 2) * 4.5);
    var headAngle = Math.PI / 7;
    // Stop the shaft inside the head so a thick line does not poke through.
    var shaftEnd = Math.max(0, Math.hypot(x2 - x1, y2 - y1) - headLen * 0.6);
    roughness.line(ctx, x1, y1, x1 + Math.cos(angle) * shaftEnd, y1 + Math.sin(angle) * shaftEnd);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - headAngle), y2 - headLen * Math.sin(angle - headAngle));
    ctx.lineTo(x2 - headLen * Math.cos(angle + headAngle), y2 - headLen * Math.sin(angle + headAngle));
    ctx.closePath();
    if (halo) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = ink;
      ctx.stroke();
      return;
    }
    ctx.fillStyle = el.strokeColor;
    ctx.fill();
  }

  function wrapText(ctx, text, x, y, maxWidth, lh) {
    var words = String(text || '').split(' ');
    var line = '';
    for (var n = 0; n < words.length; n++) {
      var testLine = line + words[n] + ' ';
      if (ctx.measureText(testLine).width > maxWidth && n > 0) {
        ctx.fillText(line, x, y);
        line = words[n] + ' ';
        y += lh;
      } else {
        line = testLine;
      }
    }
    ctx.fillText(line, x, y);
  }

  // drawSelectionHandles: a 1px accent outline with 8px square handles; an
  // arrow shows its open tail and filled head, each draggable.
  function drawSelectionHandles(ctx, el) {
    var ch = chrome();
    ctx.save();
    ctx.strokeStyle = ch.accent;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([]);
    ctx.fillStyle = ch.surface;

    if (el.type === 'line' || el.type === 'arrow') {
      [{ x: el.x, y: el.y, head: false }, { x: el.x + el.width, y: el.y + el.height, head: true }].forEach(function(h) {
        ctx.beginPath();
        ctx.arc(h.x, h.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = h.head ? ch.accent : ch.surface;
        ctx.fill();
        ctx.stroke();
      });
      ctx.restore();
      return;
    }

    var b = elementBounds(el);
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(b.x - 4) + 0.5, Math.round(b.y - 4) + 0.5, Math.round(b.width + 8), Math.round(b.height + 8));
    if (BOXY[el.type]) {
      ctx.lineWidth = 1.5;
      [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].forEach(function(h) {
        ctx.fillRect(h[0] - 4, h[1] - 4, 8, 8);
        ctx.strokeRect(h[0] - 4, h[1] - 4, 8, 8);
      });
    }
    ctx.restore();
  }

  // ==========================================================================
  // EXPORT / IMPORT
  // ==========================================================================

  // elementsWithPending: the drawing plus the text still being typed. Text
  // commits on Enter, Escape, blur or the next click; a reader that runs in
  // between (an agent's toJSON(), a capture script that typed and read back)
  // must still see the words, marked pending: true, not lose them. Reading
  // never commits or closes the editor.
  function elementsWithPending() {
    var ed = sketchState.activeEditor;
    var p = null;
    try { p = ed && ed.preview ? ed.preview() : null; } catch (e) { p = null; }
    if (!p) return sketchState.elements;
    if (p.add) return sketchState.elements.concat([p.add]);
    return sketchState.elements.map(function(el) { return el === p.replace ? p.with : el; });
  }

  function toJSON() {
    return {
      version: 1,
      timestamp: Date.now(),
      elements: elementsWithPending(),
      viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: window.scrollX || 0, scrollY: window.scrollY || 0 },
      page: sketchState.blankPage ? { mode: 'new-page', layout: sketchState.blankPage.path, content: sketchState.blankPage.selector } : null,
      settings: {
        strokeColor: sketchState.strokeColor,
        fillColor: sketchState.fillColor,
        strokeWidth: sketchState.strokeWidth,
        roughness: sketchState.roughness,
        fontSize: sketchState.fontSize
      }
    };
  }

  function fromJSON(data) {
    if (data.version !== 1) {
      console.warn('[DevTool Sketch] Unknown version:', data.version);
    }
    sketchState.elements = data.elements || [];
    // A loaded drawing starts a fresh history: undo must not restore the
    // drawing it replaced, and a selection of replaced elements is stale.
    sketchState.history = [];
    sketchState.historyIndex = -1;
    sketchState.selectedElements = [];
    if (data.settings) {
      sketchState.strokeColor = data.settings.strokeColor || sketchState.strokeColor;
      sketchState.fillColor = data.settings.fillColor || sketchState.fillColor;
      sketchState.strokeWidth = data.settings.strokeWidth || sketchState.strokeWidth;
      sketchState.roughness = data.settings.roughness !== undefined ? data.settings.roughness : sketchState.roughness;
      sketchState.fontSize = data.settings.fontSize || sketchState.fontSize;
    }
    if (sketchState.isActive) applyRooms();
    remeasureText();
    refreshStyleBar();
    render();
  }

  function toDataURL() {
    return sketchState.canvas.toDataURL('image/png');
  }

  // ==========================================================================
  // HAND-OFF: what each shape means on the page, and a picture of it
  // ==========================================================================

  // isOwnNode: part of agnt's own UI (the sketch overlay, the shadow mount, or
  // any __devtool-* element), never a page target.
  function isOwnNode(n) {
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : null;
    var host = mount && mount.host;
    for (var cur = n; cur; cur = cur.parentNode || cur.host) {
      if (cur === sketchState.container || (host && cur === host)) return true;
      if (cur.id && typeof cur.id === 'string' && cur.id.indexOf('__devtool') === 0) return true;
    }
    return false;
  }

  function pageElementsAt(x, y) {
    if (typeof document.elementsFromPoint !== 'function') return [];
    var list = [];
    try { list = document.elementsFromPoint(x, y) || []; } catch (e) { return []; }
    return list.filter(function(n) { return n && n.nodeType === 1 && !isOwnNode(n); });
  }

  // cleanText collapses whitespace and trims; it never changes case.
  function cleanText(t, max) {
    t = String(t || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }

  function viewportArea() { return Math.max(1, (window.innerWidth || 1) * (window.innerHeight || 1)); }

  // isHuge: a layout container (a quarter of the screen or more) whose text
  // would be whatever heading happens to come first.
  // isLayoutShell: the page's own frame (main, a landmark, or anything over
  // 60% of the screen), whose first heading says nothing about one spot.
  function isLayoutShell(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'main' || tag === 'body' || tag === 'html' || el.getAttribute('role') === 'main') return true;
    var r = el.getBoundingClientRect();
    return r.width * r.height >= viewportArea() * 0.6;
  }

  function isHuge(el) {
    var r = el.getBoundingClientRect();
    return r.width * r.height >= viewportArea() * 0.25;
  }

  // visibleText: the words as the user sees them (innerText honours CSS
  // text-transform); textContent where layout is unavailable.
  function visibleText(el) {
    var t = typeof el.innerText === 'string' && el.innerText ? el.innerText : el.textContent;
    return t || '';
  }

  // firstShown: the first match of sel inside el that is not hidden (no
  // [hidden] or display:none between it and el). A closed menu's heading
  // must not name the header that holds it.
  function firstShown(el, sel) {
    var list = el.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) {
      var shown = true;
      for (var n = list[i]; n && n !== el; n = n.parentElement) {
        if (n.hidden) { shown = false; break; }
        try { if (getComputedStyle(n).display === 'none') { shown = false; break; } } catch (e) { /* no styles */ }
      }
      if (shown) return list[i];
    }
    return null;
  }

  // targetName: a short, readable name such as div.card "Revenue". A layout
  // container is named by its tag and class only.
  function targetName(el) {
    if (!el || !el.tagName) return 'the page';
    var tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body') return 'the page';
    var s = tag;
    if (el.id && /^[a-zA-Z][\w-]*$/.test(el.id)) {
      s += '#' + el.id;
    } else if (typeof el.className === 'string' && el.className.trim()) {
      s += '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.');
    }
    var text = '';
    try {
      if (!isHuge(el)) {
        var h = firstShown(el, 'h1,h2,h3,h4,h5,h6,label,legend,caption,th,[class*="label"],[class*="title"]');
        text = cleanText(visibleText(h || el), 28);
      } else if (!isLayoutShell(el)) {
        // A big panel is still named by its own heading (a direct child, or
        // one level down), never by a heading deep inside its content.
        var own = firstShown(el, ':scope > h1, :scope > h2, :scope > h3, :scope > * > h1, :scope > * > h2, :scope > * > h3');
        if (own) text = cleanText(visibleText(own), 28);
      }
    } catch (e) { text = ''; }
    return text ? s + ' "' + text + '"' : s;
  }

  // shortName: the human half of targetName for tags in the UI:
  // div.card “Revenue”.
  function shortName(el) {
    return targetName(el).replace(/"([^"]*)"$/, '“$1”');
  }

  function selectorFor(el) {
    var u = window.__devtool_utils;
    try {
      if (u && typeof u.generateSelector === 'function') return u.generateSelector(el) || '';
    } catch (e) { /* fall through to the short name */ }
    return el && el.tagName ? el.tagName.toLowerCase() : '';
  }

  function targetRef(el, relation) {
    if (!el) return null;
    return { relation: relation, selector: selectorFor(el), name: targetName(el) };
  }

  // A named element is one a person would point at: it has an id, a class or
  // a semantic tag. Anonymous wrappers are skipped on the way up.
  var SEMANTIC_TAGS = /^(a|button|input|select|textarea|img|svg|video|canvas|table|thead|tbody|tr|td|th|ul|ol|li|nav|header|footer|main|aside|section|article|form|label|h[1-6]|p|figure)$/;
  function isNamed(el) {
    if (!el || !el.tagName) return false;
    if (el.id) return true;
    if (typeof el.className === 'string' && el.className.trim()) return true;
    return SEMANTIC_TAGS.test(el.tagName.toLowerCase());
  }

  // pointTarget: the named page element under a point, or null over nothing.
  function pointTarget(x, y) {
    var hits = pageElementsAt(x, y);
    for (var i = 0; i < hits.length; i++) {
      var tag = hits[i].tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      if (isNamed(hits[i])) return hits[i];
    }
    return null;
  }

  function iou(a, b) {
    var x1 = Math.max(a.x, b.left), y1 = Math.max(a.y, b.top);
    var x2 = Math.min(a.x + a.width, b.right), y2 = Math.min(a.y + a.height, b.bottom);
    var inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    var union = a.width * a.height + b.width * b.height - inter;
    return union > 0 ? inter / union : 0;
  }

  // bestOverlap: the page element (under the box's centre, or an ancestor)
  // whose box overlaps b best, with its IoU score and rect.
  function bestOverlap(b) {
    var cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    var seen = [];
    var best = null, bestScore = 0, bestRect = null;
    pageElementsAt(cx, cy).forEach(function(n) {
      for (var cur = n; cur && cur.nodeType === 1; cur = cur.parentElement) {
        if (seen.indexOf(cur) !== -1) break;
        seen.push(cur);
        var tag = cur.tagName.toLowerCase();
        if (tag === 'html' || tag === 'body') continue;
        var r = cur.getBoundingClientRect();
        var score = iou(b, r);
        if (score > bestScore) { best = cur; bestScore = score; bestRect = r; }
      }
    });
    return best ? { el: best, score: bestScore, rect: bestRect, seen: seen } : { el: null, score: 0, rect: null, seen: seen };
  }

  // boxTarget finds what a box-like shape means on the page: the element it
  // was drawn around (best overlap), else the named element it sits inside
  // and the element just above it.
  function boxTarget(b) {
    var o = bestOverlap(b);
    if (o.el && o.score >= 0.5) return { around: o.el };
    var inside = null;
    for (var i = 0; i < o.seen.length; i++) {
      var r = o.seen[i].getBoundingClientRect();
      var t = o.seen[i].tagName.toLowerCase();
      if (t === 'html' || t === 'body') continue;
      if (r.left <= b.x + 2 && r.top <= b.y + 2 && r.right >= b.x + b.width - 2 && r.bottom >= b.y + b.height - 2 && isNamed(o.seen[i])) {
        inside = o.seen[i];
        break;
      }
    }
    var above = pointTarget(b.x + b.width / 2, b.y - 10);
    if (above && inside && above === inside) above = null;
    return { inside: inside, above: above };
  }

  // neighbourOf: the nearest named page element above, below, left or right
  // of an empty-space box — what a person would say it is "below".
  function neighbourOf(b) {
    var rects = sketchState.snapCache || collectPageRects();
    var best = null;
    rects.forEach(function(r) {
      if (!isNamed(r.el) || r.width * r.height < 900) return;
      if (r.left <= b.x && r.right >= b.x + b.width && r.top <= b.y && r.bottom >= b.y + b.height) return; // a container
      var hOverlap = Math.min(r.right, b.x + b.width) - Math.max(r.left, b.x);
      var vOverlap = Math.min(r.bottom, b.y + b.height) - Math.max(r.top, b.y);
      var cand = null;
      if (hOverlap > Math.min(r.width, b.width) * 0.3) {
        if (r.bottom <= b.y + 4) cand = { relation: 'below', d: b.y - r.bottom };
        else if (r.top >= b.y + b.height - 4) cand = { relation: 'above', d: r.top - (b.y + b.height) };
      } else if (vOverlap > Math.min(r.height, b.height) * 0.3) {
        if (r.right <= b.x + 4) cand = { relation: 'right of', d: b.x - r.right };
        else if (r.left >= b.x + b.width - 4) cand = { relation: 'left of', d: r.left - (b.x + b.width) };
      }
      if (!cand || cand.d > 240) return;
      // Prefer the outermost element at the same distance (the panel, not
      // its last row), so the name is the thing a person sees.
      var score = cand.d - Math.min(40, Math.sqrt(r.width * r.height) / 20);
      if (!best || score < best.score) best = { el: r.el, relation: cand.relation, score: score };
    });
    return best;
  }

  var KIND_NAMES = {
    rectangle: 'box', ellipse: 'circle', freedraw: 'freehand mark', image: 'image placeholder',
    button: 'button placeholder', input: 'input placeholder', note: 'note', marker: 'pin'
  };

  // pageLayer: the page-access layer (page-dom.js). Hit tests and rects for
  // "what holds these shapes" go through it so agnt's own nodes never answer.
  function pageLayer() {
    var p = window.__devtool_page;
    return p && typeof p.elementsFromPoint === 'function' && typeof p.rect === 'function' ? p : null;
  }

  // CONTAIN_TOL: a hand-drawn shape may overshoot its panel's edge this much
  // and still count as inside it.
  var CONTAIN_TOL = 6;

  // containerOf: the smallest named page element whose box holds every one
  // of the bounds `bs` (each {x, y, width, height}), or null. The page's own
  // frame (main, body, a landmark, anything over 60% of the screen) never
  // counts: shapes "inside main" are placed relative to a neighbour instead.
  function containerOf(bs) {
    var page = pageLayer();
    if (!page || !bs.length) return null;
    var seen = [], best = null, bestArea = Infinity;
    bs.forEach(function(b) {
      var hits = [];
      try { hits = page.elementsFromPoint(b.x + b.width / 2, b.y + b.height / 2) || []; } catch (e) { hits = []; }
      hits.forEach(function(n) {
        for (var cur = n; cur && cur.nodeType === 1; cur = cur.parentElement) {
          if (seen.indexOf(cur) !== -1) break;
          seen.push(cur);
          if (isOwnNode(cur) || isLayoutShell(cur) || !isNamed(cur)) continue;
          var r;
          try { r = page.rect(cur); } catch (e) { continue; }
          if (!r) continue;
          var holdsAll = bs.every(function(s) {
            return r.left <= s.x + CONTAIN_TOL && r.top <= s.y + CONTAIN_TOL &&
              r.right >= s.x + s.width - CONTAIN_TOL && r.bottom >= s.y + s.height - CONTAIN_TOL;
          });
          var area = r.width * r.height;
          if (holdsAll && area < bestArea) { best = cur; bestArea = area; }
        }
      });
    });
    return best;
  }

  // headingFor: the heading a person would call el by: its aria-labelledby
  // text, its own heading, or a heading just before it in an enclosing panel
  // (section > .panel-head > h2 "Goals" + div#goals-empty → "Goals"). Never a
  // heading from a sibling card or from the page shell.
  var HEADING_SEL = 'h1,h2,h3,h4,h5,h6';
  var OWN_HEADING_SEL = ':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, ' +
    ':scope > * > h1, :scope > * > h2, :scope > * > h3, :scope > * > h4, :scope > * > h5, :scope > * > h6';
  function labelledByText(el) {
    var ids = el.getAttribute && el.getAttribute('aria-labelledby');
    if (!ids) return '';
    var page = pageLayer();
    var out = ids.split(/\s+/).map(function(id) {
      var n = page && typeof page.getById === 'function' ? page.getById(id) : null;
      return n ? visibleText(n) : '';
    }).join(' ');
    return cleanText(out, 28);
  }
  function headingFor(el) {
    try {
      var t = labelledByText(el);
      if (t) return t;
      var own = firstShown(el, OWN_HEADING_SEL);
      if (own) return cleanText(visibleText(own), 28);
      var cur = el;
      for (var depth = 0; depth < 3; depth++) {
        var parent = cur.parentElement;
        if (!parent || isLayoutShell(parent)) break;
        for (var sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) {
          var h = sib.matches(HEADING_SEL) ? sib : sib.querySelector(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6');
          if (h) return cleanText(visibleText(h), 28);
        }
        t = labelledByText(parent);
        if (t) return t;
        cur = parent;
      }
    } catch (e) { /* no heading */ }
    return '';
  }

  // containerLabel: "Goals (div#goals-empty)" when the container has a
  // heading, else its selector ("div.todo").
  function containerLabel(el) {
    var sel = targetName(el).replace(/ ".*"$/, '');
    var h = headingFor(el);
    return h ? h + ' (' + sel + ')' : sel;
  }

  function containerRef(el) {
    return { relation: 'inside', selector: selectorFor(el), name: containerLabel(el) };
  }

  // isRound: an ellipse whose sides are within 15% of each other reads as a
  // circle.
  function isRound(el) {
    var b = elementBounds(el);
    var lo = Math.min(b.width, b.height), hi = Math.max(b.width, b.height);
    return hi > 0 && lo / hi >= 0.85;
  }

  // shapeKind: the noun for one shape, by its real kind ("box", "circle",
  // "ellipse", "image placeholder", ...).
  function shapeKind(el) {
    if (el.type === 'ellipse') return isRound(el) ? 'circle' : 'ellipse';
    return KIND_NAMES[el.type] || el.type;
  }

  function plural(noun, n) {
    if (n === 1) return noun;
    return /(x|s|ch|sh)$/.test(noun) ? noun + 'es' : noun + 's';
  }

  // groupNoun: the plural noun for a group of shapes: "boxes", "circles",
  // "ellipses" (any oval among round ones), or "shapes" for a mix, with
  // `mix` saying what the mix is ("2 boxes, 1 circle").
  function groupNoun(els) {
    var kinds = els.map(shapeKind);
    if (kinds.every(function(k) { return k === 'circle' || k === 'ellipse'; }) && kinds.indexOf('ellipse') !== -1 && kinds.indexOf('circle') !== -1) {
      return { noun: 'ellipses', mix: '' };
    }
    var counts = {}, order = [];
    kinds.forEach(function(k) { if (!counts[k]) { counts[k] = 0; order.push(k); } counts[k]++; });
    if (order.length === 1) return { noun: plural(order[0], 2), mix: '' };
    return { noun: 'shapes', mix: order.map(function(k) { return counts[k] + ' ' + plural(k, counts[k]); }).join(', ') };
  }

  function quote(t, max) { return '"' + cleanText(t, max || 40) + '"'; }

  // bindLabels: text inside a box is that box's label; a free note within
  // 80px of a shape (or an arrow end) is a note on it. Recomputed from
  // scratch, so moving a word re-binds it.
  function bindLabels() {
    var els = sketchState.elements;
    els.forEach(function(el) { delete el.label; delete el.note; delete el.labelOf; delete el.noteOf; });
    els.forEach(function(t) {
      if (t.type !== 'text' || !t.text) return;
      var b = elementBounds(t);
      var cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      var box = containingBox(cx, cy, t.id) || containingBox(b.x + 2, cy, t.id);
      if (box) {
        t.labelOf = box.id;
        box.label = box.label ? box.label + ' ' + t.text : t.text;
        return;
      }
      var near = null, nd = 80;
      els.forEach(function(s) {
        if (s === t || s.type === 'text' || s.type === 'room') return;
        var d;
        if (s.type === 'arrow' || s.type === 'line') {
          d = Math.min(rectDistance(b, { x: s.x, y: s.y, width: 0, height: 0 }),
            rectDistance(b, { x: s.x + s.width, y: s.y + s.height, width: 0, height: 0 }));
        } else {
          d = rectDistance(b, elementBounds(s));
        }
        if (d < nd) { nd = d; near = s; }
      });
      if (near) {
        t.noteOf = near.id;
        near.note = near.note ? near.note + ' ' + t.text : t.text;
      }
    });
  }

  function rectDistance(a, b) {
    var dx = Math.max(0, Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width)));
    var dy = Math.max(0, Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height)));
    return Math.hypot(dx, dy);
  }

  // endpointTarget: what an arrow end is on — a free note or an empty-space
  // sketch box first (pointing at your own label), else the page element.
  function endpointTarget(x, y, arrow) {
    var hit = null;
    for (var i = sketchState.elements.length - 1; i >= 0; i--) {
      var s = sketchState.elements[i];
      if (s === arrow || s.type === 'arrow' || s.type === 'line' || s.labelOf) continue;
      var b = elementBounds(s);
      var pad = s.type === 'text' ? 16 : 6;
      if (x >= b.x - pad && x <= b.x + b.width + pad && y >= b.y - pad && y <= b.y + b.height + pad) {
        if (s.type === 'text') { hit = { name: 'note ' + quote(s.text, 40), sketch: s }; break; }
        if (BOXY[s.type] && !(s.target && s.target.relation === 'around') && !sketchAround(s)) {
          hit = { name: shapeKind(s) + (s.label ? ' ' + quote(s.label, 30) : ''), sketch: s };
          break;
        }
      }
    }
    if (hit) return hit;
    var el = pointTarget(x, y);
    if (!el || isHuge(el)) {
      // An arrow head that stops just short of a card points at the card,
      // not at the section around it: look 16px around for something smaller.
      var best = null, bestD = Infinity;
      for (var a = 0; a < 8; a++) {
        for (var r = 6; r <= 16; r += 5) {
          var px = x + Math.cos(a * Math.PI / 4) * r, py = y + Math.sin(a * Math.PI / 4) * r;
          var near = pointTarget(px, py);
          if (near && !isHuge(near) && r < bestD) { best = near; bestD = r; }
        }
      }
      if (best) el = best;
    }
    return el ? { name: targetName(el), el: el } : null;
  }

  function sketchAround(s) {
    try { return !!boxTarget(elementBounds(s)).around; } catch (e) { return false; }
  }

  function endpointName(x, y, arrow) {
    var t = endpointTarget(x, y, arrow);
    if (!t) return 'empty space';
    if (t.el) return shortName(t.el);
    return t.name.replace(/"([^"]*)"/, '“$1”');
  }

  function withNote(s, el) {
    return el.note ? s + ' — note: ' + quote(el.note, 60) : s;
  }

  // describeElement records the page target(s) on a sketch element (so they
  // travel in toJSON) and returns one readable clause for the summary.
  function describeElement(el) {
    var b = elementBounds(el);
    var size = Math.round(b.width) + '×' + Math.round(b.height);
    if (el.type === 'room') {
      el.target = { relation: 'move-down', selector: el.selector, name: el.name };
      var gap = Math.round(el.gap) + 'px';
      return 'make room: move ' + el.name + ' down ' + gap + '; the new content drawn in the ' + gap + ' gap above it goes there';
    }
    if (el.type === 'arrow' || el.type === 'line') {
      var from = endpointTarget(el.x, el.y, el);
      var to = endpointTarget(el.x + el.width, el.y + el.height, el);
      el.from = from && from.el ? targetRef(from.el, 'tail') : (from ? { relation: 'tail', name: from.name } : null);
      el.to = to && to.el ? targetRef(to.el, 'head') : (to ? { relation: 'head', name: to.name } : null);
      var clause = el.type + ' from ' + (from ? from.name : 'empty space') + ' to ' + (to ? to.name : 'empty space');
      // A note the arrow starts from is already named as its tail.
      var tailNote = from && from.sketch && from.sketch.type === 'text' && from.sketch.noteOf === el.id;
      return tailNote ? clause : withNote(clause, el);
    }
    var room = el.type === 'arrow' || el.type === 'line' ? null : roomAround(b);
    if (room) {
      el.target = { relation: 'new-space', selector: room.selector, name: room.name };
      if (el.type === 'text') return 'note ' + quote(el.text, 60) + ' in the new space above ' + room.name;
      var rk = shapeKind(el);
      if (el.text && (el.type === 'note' || el.type === 'button' || el.type === 'input')) rk += ' ' + quote(el.text, 40);
      if (el.label) rk += ' ' + quote(el.label, 40);
      return withNote(rk + ' ' + size + ' in the new space above ' + room.name, el);
    }
    if (el.type === 'text') {
      var over = pointTarget(b.x + Math.min(b.width, 40) / 2, b.y + b.height / 2);
      if (over && isHuge(over)) over = null;
      el.target = targetRef(over, 'over');
      return 'note ' + quote(el.text, 60) + (over ? ' over ' + targetName(over) : '');
    }
    if (el.type === 'marker') {
      var pin = pointTarget(el.x, el.y + 2);
      el.target = targetRef(pin, 'on');
      return withNote('pin ' + el.text + (pin ? ' on ' + targetName(pin) : ''), el);
    }
    var kind = shapeKind(el);
    if (el.text && (el.type === 'note' || el.type === 'button' || el.type === 'input')) kind += ' ' + quote(el.text, 40);
    if (el.label) kind += ' ' + quote(el.label, 40);
    var t = boxTarget(b);
    if (t.around) {
      el.target = targetRef(t.around, 'around');
      return withNote(kind + ' around ' + targetName(t.around), el);
    }
    var parts = [kind + ' ' + size];
    // The element that holds the shape names it before any neighbour: a
    // shape drawn in an empty panel is "inside Goals", not "left of" the
    // panel beside it.
    var holder = containerOf([b]);
    var n = holder ? null : neighbourOf(b);
    if (holder) {
      el.container = containerRef(holder);
      el.target = el.container;
      parts.push('inside ' + el.container.name);
    } else if (n) {
      el.target = targetRef(n.el, n.relation);
      parts.push(n.relation + ' ' + targetName(n.el));
    } else if (t.inside && !isHuge(t.inside)) {
      el.target = targetRef(t.inside, 'inside');
      parts.push('inside ' + targetName(t.inside));
    } else if (t.above) {
      el.target = targetRef(t.above, 'below');
      parts.push('below ' + targetName(t.above));
    } else {
      el.target = null;
      parts.push('on empty page');
    }
    return withNote(parts.join(' '), el);
  }

  // rowGroups: sketch boxes in empty space that share a top (±10px) and a
  // height (±12px) — a row the user is wireframing.
  function rowGroups(boxes) {
    var sorted = boxes.slice().sort(function(a, b) { return elementBounds(a).x - elementBounds(b).x; });
    var groups = [];
    sorted.forEach(function(el) {
      var b = elementBounds(el);
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i][0], gb = elementBounds(g);
        if (Math.abs(gb.y - b.y) <= 10 && Math.abs(gb.height - b.height) <= 12) { groups[i].push(el); return; }
      }
      groups.push([el]);
    });
    return groups.filter(function(g) { return g.length >= 2; });
  }

  // alignedColumns: a page element whose children line up with every box
  // in the row (left edges within 8px), e.g. "div.cards".
  function alignedColumns(row) {
    var rects = sketchState.snapCache || collectPageRects();
    var parent = null;
    for (var i = 0; i < row.length; i++) {
      var b = elementBounds(row[i]);
      var match = null;
      for (var j = 0; j < rects.length; j++) {
        var r = rects[j];
        if (Math.abs(r.left - b.x) <= 8 && Math.abs(r.width - b.width) <= 16 && r.el.parentElement) { match = r; break; }
      }
      if (!match) return null;
      if (parent && parent !== match.el.parentElement) return null;
      parent = match.el.parentElement;
    }
    return parent && isNamed(parent) ? parent : null;
  }

  function describeRow(row) {
    var bs = row.map(elementBounds);
    var w0 = bs[0].width, h0 = bs[0].height;
    var equal = bs.every(function(b) { return Math.abs(b.width - w0) <= 6 && Math.abs(b.height - h0) <= 6; });
    var gaps = [];
    for (var i = 1; i < bs.length; i++) gaps.push(Math.round(bs[i].x - (bs[i - 1].x + bs[i - 1].width)));
    var gapText = gaps.every(function(g) { return Math.abs(g - gaps[0]) <= 3; }) ? gaps[0] + 'px gaps' : 'gaps ' + gaps.join('/') + 'px';
    var all = { x: bs[0].x, y: Math.min.apply(null, bs.map(function(b) { return b.y; })), width: 0, height: h0 };
    all.width = bs[bs.length - 1].x + bs[bs.length - 1].width - all.x;
    var g = groupNoun(row);
    var s = 'row of ' + row.length + (equal ? ' equal ' : ' ') + g.noun + ' (' + (g.mix ? g.mix + ', ' : '') +
      (equal ? Math.round(w0) + '×' + Math.round(h0) + ', ' : '') + gapText + ')';
    // A row that sits wholly inside one page element is "inside" it; only a
    // row with no holder smaller than the page frame is placed by neighbour.
    var room = roomAround(all);
    var holder = room ? null : containerOf(bs);
    var cref = holder ? containerRef(holder) : null;
    var n = holder || room ? null : neighbourOf(all);
    if (room) {
      cref = { relation: 'new-space', selector: room.selector, name: room.name };
      s += ' in the new space above ' + room.name;
    } else if (cref) s += ' inside ' + cref.name;
    else if (n) s += ' ' + n.relation + ' ' + targetName(n.el);
    var cols = alignedColumns(row);
    if (cols) s += ', aligned to ' + targetName(cols).replace(/ ".*"$/, '') + ' columns';
    var labels = row.map(function(el) { return el.label; }).filter(Boolean);
    if (labels.length) s += ' — labels: ' + labels.map(function(l) { return cleanText(l, 24); }).join(', ');
    var notes = row.map(function(el) { return el.note; }).filter(Boolean);
    if (notes.length) s += ' — note: ' + quote(notes.join(' '), 60);
    row.forEach(function(el) {
      el.row = { size: row.length, index: row.indexOf(el) };
      if (cref) { el.container = cref; el.target = cref; } else if (n) el.target = targetRef(n.el, n.relation);
    });
    return s;
  }

  // describeSketch annotates every element with its page target and returns
  // {items, summary, labels}: the ordered clauses and the digest the agent
  // reads beside the image ("4 shapes: 1) row of 3 equal boxes … — labels:
  // Paid, Pending, Invoiced; 2) …"). Labels are folded into their boxes, a
  // row of empty-space boxes is one clause, and page text keeps its case.
  function describeSketch() {
    var own = !sketchState.snapCache;
    if (own) sketchState.snapCache = collectPageRects();
    var items = [];
    try {
      bindLabels();
      // A moved section comes first: the shapes drawn in its gap refer to it.
      var els = sketchState.elements.filter(function(el) { return el.type === 'room'; })
        .concat(sketchState.elements.filter(function(el) { return el.type !== 'room'; }));
      els.forEach(function(el) { delete el.container; });
      var free = els.filter(function(el) {
        if (el.type !== 'rectangle' && el.type !== 'ellipse') return false;
        try { return !boxTarget(elementBounds(el)).around; } catch (e) { return false; }
      });
      var rows = rowGroups(free);
      var inRow = {};
      rows.forEach(function(r, i) { r.forEach(function(el) { inRow[el.id] = i; }); });
      var rowDone = {};
      els.forEach(function(el) {
        if (el.labelOf || el.noteOf) return; // folded into its shape
        if (inRow[el.id] !== undefined) {
          var ri = inRow[el.id];
          if (rowDone[ri]) return;
          rowDone[ri] = true;
          try { items.push(describeRow(rows[ri])); } catch (e) { items.push('row of ' + rows[ri].length + ' ' + groupNoun(rows[ri]).noun); }
          return;
        }
        try { items.push(describeElement(el)); } catch (e) { items.push(shapeKind(el)); }
      });
    } finally {
      if (own) sketchState.snapCache = null;
    }
    var n = sketchState.elements.length;
    var head = n + (n === 1 ? ' shape' : ' shapes');
    var out = (sketchState.blankPage ? blankPageSentence() + ' ' : '') + head + ': ';
    var shown = 0;
    for (var i = 0; i < items.length; i++) {
      var clause = (i + 1) + ') ' + items[i];
      if (shown > 0 && out.length + clause.length > 900) break;
      out += (shown > 0 ? '; ' : '') + clause;
      shown++;
    }
    if (shown < items.length) out += '; +' + (items.length - shown) + ' more';
    var labels = [];
    sketchState.elements.forEach(function(el) {
      if (el.type === 'text' && el.text) labels.push(cleanText(el.text, 32));
    });
    return { items: items, summary: out, labels: labels };
  }

  // sketchBounds: the box around every element (plus stroke), or null.
  function sketchBounds(elements) {
    var b = null;
    elements.forEach(function(el) {
      var e = elementBounds(el);
      var pad = (el.strokeWidth || 2) + (el.type === 'marker' ? 30 : 4);
      var x1 = e.x - pad, y1 = e.y - pad - (el.type === 'marker' ? 10 : 0), x2 = e.x + e.width + pad, y2 = e.y + e.height + pad;
      if (!b) b = { x1: x1, y1: y1, x2: x2, y2: y2 };
      else { b.x1 = Math.min(b.x1, x1); b.y1 = Math.min(b.y1, y1); b.x2 = Math.max(b.x2, x2); b.y2 = Math.max(b.y2, y2); }
    });
    return b ? { x: b.x1, y: b.y1, width: b.x2 - b.x1, height: b.y2 - b.y1 } : null;
  }

  // renderSketchImage draws the elements (no grid, no selection, no editor
  // chrome) over `under` (a canvas/image of the page) or over the page's
  // background colour, and returns {image, thumbnail, crop} PNG data URLs.
  // crop is the marked region only (with air), sized for a chip: it reads
  // at 56×36 where a whole-viewport thumbnail is a dark smear.
  function renderSketchImage(elements, width, height, under) {
    var off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    var ctx = off.getContext('2d');
    var bg = pageBackgroundColor();
    if (under) {
      ctx.drawImage(under, 0, 0, width, height);
    } else {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
    }
    var prevEditing = sketchState.editingId;
    sketchState.editingId = null;
    elements.forEach(function(el) { drawElement(ctx, el, { haloColor: bg }); });
    sketchState.editingId = prevEditing;
    var thumb = null, crop = null;
    try {
      var tw = Math.min(320, width);
      var th = Math.max(1, Math.round(height * tw / width));
      var tc = document.createElement('canvas');
      tc.width = tw;
      tc.height = th;
      tc.getContext('2d').drawImage(off, 0, 0, tw, th);
      thumb = tc.toDataURL('image/png');
    } catch (e) { thumb = null; }
    try {
      var sb = sketchBounds(elements);
      if (sb) {
        // 14:9 like the chip, with 24px of air, clamped to the canvas.
        var air = 24;
        var cx = sb.x + sb.width / 2, cy = sb.y + sb.height / 2;
        var cw = sb.width + air * 2, chh = sb.height + air * 2;
        if (cw / chh > 14 / 9) chh = cw * 9 / 14; else cw = chh * 14 / 9;
        cw = Math.min(cw, width); chh = Math.min(chh, height);
        var sx = Math.max(0, Math.min(width - cw, cx - cw / 2));
        var sy = Math.max(0, Math.min(height - chh, cy - chh / 2));
        var cc = document.createElement('canvas');
        cc.width = 224;
        cc.height = 144;
        cc.getContext('2d').drawImage(off, sx, sy, cw, chh, 0, 0, 224, 144);
        crop = cc.toDataURL('image/png');
      }
    } catch (e) { crop = null; }
    return { image: off.toDataURL('image/png'), thumbnail: crop || thumb, preview: thumb, crop: crop };
  }

  // capturePageForComposite snapshots the visible page with html2canvas,
  // leaving out agnt's own UI. done(canvas | null, reason).
  function capturePageForComposite(done) {
    var settled = false;
    var finish = function(c, reason) { if (!settled) { settled = true; done(c, reason); } };
    var timer = setTimeout(function() { finish(null, 'page capture timed out'); }, 8000);
    var run = function() {
      if (typeof html2canvas === 'undefined') { clearTimeout(timer); finish(null, 'html2canvas unavailable'); return; }
      try {
        html2canvas(document.body, {
          scale: 1, useCORS: true, allowTaint: true, logging: false,
          width: window.innerWidth, height: window.innerHeight, x: window.scrollX, y: window.scrollY,
          ignoreElements: function(n) { return isOwnNode(n); }
        }).then(function(c) { clearTimeout(timer); finish(c, ''); },
          function(err) { clearTimeout(timer); finish(null, 'page capture failed: ' + (err && err.message || err)); });
      } catch (err) {
        clearTimeout(timer);
        finish(null, 'page capture failed: ' + (err && err.message || err));
      }
    };
    if (typeof html2canvas === 'undefined' && typeof window.__devtool_ensureHtml2canvas === 'function') {
      window.__devtool_ensureHtml2canvas().then(run, function() { clearTimeout(timer); finish(null, 'html2canvas unavailable'); });
    } else {
      run();
    }
  }

  // ==========================================================================
  // COMPARE WITH SKETCH (the ghost)
  // ==========================================================================
  //
  // On attach the sketch's geometry is kept in sessionStorage for this path,
  // with what was under each box at that moment. The first reload after an
  // attach (within 30 minutes) shows the sketch as a dashed ghost over the
  // page for a few seconds; each box gets a verdict measured against the
  // live DOM right then:
  //   built     nothing was under the box when drawn; now an element is      "✓ Built here · Δ6px"
  //   changed   a different element, or the same one resized/moved          "✓ Changed here · Δ12px"
  //   unchanged the same element, same place                                 "Unchanged since the sketch"
  //   missing   nothing overlaps the box                                     "≠ Nothing here yet"
  // Offsets are only claimed when the viewport width matches the sketch's;
  // otherwise the ghost says the layout changed and shows no numbers.

  var GHOST_KEY = '__devtool_sketch_ghost';
  var GHOST_MAX_AGE = 30 * 60 * 1000;
  var ghostState = { el: null, record: null, timer: null, pill: null, onScroll: null, pillTimer: null };

  function frameRole() {
    var c = window.__devtool_context;
    if (c && c.role) return c.role;
    return window.__devtool_role === 'chrome' ? 'chrome' : 'content';
  }

  function ghostPath() { return location.pathname || '/'; }

  function readGhostRecord() {
    try {
      var raw = window.sessionStorage && sessionStorage.getItem(GHOST_KEY);
      if (!raw) return null;
      var rec = JSON.parse(raw);
      if (!rec || rec.v !== 1 || rec.path !== ghostPath()) return null;
      if (Date.now() - rec.ts > GHOST_MAX_AGE * 4) return null;
      return rec;
    } catch (e) { return null; }
  }

  function writeGhostRecord(rec) {
    try {
      if (window.sessionStorage) sessionStorage.setItem(GHOST_KEY, JSON.stringify(rec));
      return true;
    } catch (e) {
      console.warn('[DevTool] sketch: could not keep the sketch for "compare with sketch" (' + (e && e.message || e) + ')');
      return false;
    }
  }

  // buildGhostRecord keeps the drawing in document coordinates plus, for
  // each box, what was under it when it was drawn.
  function buildGhostRecord(elements) {
    var sx = window.scrollX || 0, sy = window.scrollY || 0;
    var boxes = [];
    elements.forEach(function(el) {
      if (!BOXY[el.type]) return;
      var b = elementBounds(el);
      var o = bestOverlap(b);
      boxes.push({
        id: el.id,
        label: el.label || '',
        x: b.x + sx, y: b.y + sy, width: b.width, height: b.height,
        before: o.el && o.score >= 0.35 ? { selector: selectorFor(o.el), x: o.rect.left + sx, y: o.rect.top + sy, width: o.rect.width, height: o.rect.height } : null
      });
    });
    // hosts: per drawn element, the page element under its centre when it
    // was drawn. A mark drawn inside an open menu or dialog is replayed only
    // while that part of the page is open again.
    var hosts = {}, hostNames = {};
    elements.forEach(function(el) {
      var b;
      try { b = elementBounds(el); } catch (e) { return; }
      if (!b) return;
      var hit = pageElementsAt(b.x + b.width / 2, b.y + b.height / 2).filter(function(n) {
        var t = n.tagName.toLowerCase();
        return t !== 'html' && t !== 'body';
      })[0];
      if (hit) { hosts[el.id] = selectorFor(hit); hostNames[el.id] = shortName(hit); }
    });
    return {
      v: 1,
      id: sketchState.sketchId,
      path: ghostPath(),
      ts: Date.now(),
      vw: window.innerWidth, vh: window.innerHeight,
      sx: sx, sy: sy,
      elements: elements,
      boxes: boxes,
      hosts: hosts,
      hostNames: hostNames,
      reveal: true
    };
  }

  // isShown: el takes up space and nothing up its tree hides it (display,
  // visibility, opacity 0, the hidden attribute): a closed menu's items fail.
  function isShown(el) {
    if (!el || !el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) return false;
    for (var cur = el, d = 0; cur && cur.nodeType === 1 && d < 40; cur = cur.parentElement, d++) {
      if (cur.hasAttribute('hidden')) return false;
      var cs = window.getComputedStyle ? window.getComputedStyle(cur) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) return false;
    }
    return true;
  }

  // closedHosts: the ids of drawn elements whose host is on the page but
  // not shown now, with that host's selector. An unknown or removed host
  // is not "closed": the verdicts say what became of it.
  function closedHosts(rec) {
    var out = {};
    var hosts = rec.hosts || {};
    Object.keys(hosts).forEach(function(id) {
      var el = null;
      try { el = document.querySelector(hosts[id]); } catch (e) { el = null; }
      // The name without its quoted text, so the pill's sentence fits.
      if (el && !isShown(el)) out[id] = String((rec.hostNames && rec.hostNames[id]) || hosts[id]).replace(/\s*[“"].*$/, '');
    });
    return out;
  }

  // measureGhost compares each box with the live DOM. Pure reads.
  function measureGhost(rec) {
    var sx = window.scrollX || 0, sy = window.scrollY || 0;
    var layoutChanged = Math.abs(window.innerWidth - rec.vw) > 2;
    var closed = closedHosts(rec);
    var verdicts = rec.boxes.map(function(bx) {
      var vr = { x: bx.x - sx, y: bx.y - sy, width: bx.width, height: bx.height };
      var out = { id: bx.id, label: bx.label, rect: vr };
      if (closed[bx.id]) { out.status = 'closed'; out.text = ''; out.host = closed[bx.id]; return out; }
      if (layoutChanged) { out.status = 'layout'; out.text = ''; return out; }
      if (vr.y + vr.height < 0 || vr.y > window.innerHeight) { out.status = 'offscreen'; out.text = ''; return out; }
      var o = bestOverlap(vr);
      if (!o.el || o.score < 0.35) {
        out.status = 'missing';
        out.text = bx.before ? '≠ Element moved or removed' : '≠ Nothing here yet';
        return out;
      }
      var r = o.rect;
      var delta = Math.round(Math.max(Math.abs(r.left - vr.x), Math.abs(r.top - vr.y),
        Math.abs(r.right - (vr.x + vr.width)), Math.abs(r.bottom - (vr.y + vr.height))));
      out.delta = delta;
      out.hit = { left: r.left, top: r.top, width: r.width, height: r.height };
      out.selector = selectorFor(o.el);
      var bf = bx.before;
      if (!bf) {
        out.status = 'built';
        out.text = '✓ Built here · Δ' + delta + 'px';
      } else {
        var same = bf.selector && bf.selector === out.selector;
        var moved = Math.abs(bf.x - (r.left + sx)) > 2 || Math.abs(bf.y - (r.top + sy)) > 2 ||
          Math.abs(bf.width - r.width) > 2 || Math.abs(bf.height - r.height) > 2;
        if (same && !moved) {
          out.status = 'unchanged';
          out.text = 'Unchanged since the sketch';
        } else {
          out.status = 'changed';
          out.text = '✓ Changed here · Δ' + delta + 'px';
        }
      }
      return out;
    });
    return { layoutChanged: layoutChanged, verdicts: verdicts, ageMs: Date.now() - rec.ts, vw: rec.vw, closed: closed };
  }

  function ago(ms) {
    var m = Math.round(ms / 60000);
    if (m < 1) return 'just now';
    if (m === 1) return '1 min ago';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    return h + (h === 1 ? ' hour ago' : ' hours ago');
  }

  function compareSentence(info) {
    if (info.layoutChanged) {
      return 'Page layout changed (' + info.vw + ' → ' + window.innerWidth + 'px wide): showing the sketch where it was drawn';
    }
    var vs = info.verdicts.filter(function(x) { return x.status !== 'offscreen' && x.status !== 'closed'; });
    var shut = info.verdicts.filter(function(x) { return x.status === 'closed'; });
    var built = vs.filter(function(x) { return x.status === 'built' || x.status === 'changed'; }).length;
    var out = 'Your sketch from ' + ago(info.ageMs);
    if (vs.length) out += ' · ' + built + ' of ' + vs.length + (vs.length === 1 ? ' box has' : ' boxes have') + ' a new or changed element';
    if (shut.length) {
      out += ' · ' + shut.length + (shut.length === 1 ? ' box is' : ' boxes are') + ' in a part of the page that is closed now (' +
        shut[0].host + '): open it and press Compare';
    }
    return out;
  }

  // ghost(elements | record, {ttl, record, pill}) draws the sketch over the
  // page, dashed at 45%, with a measured tag per box. pointer-events: none;
  // the returned controller hides it.
  function ghost(arg, opts) {
    opts = opts || {};
    var rec = opts.record || (arg && arg.elements && arg.boxes ? arg : null);
    if (!rec) {
      var els = Array.isArray(arg) ? arg : sketchState.elements;
      rec = buildGhostRecord(els);
      rec.reveal = false;
    }
    hideGhost(true);
    var k = kit();
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    var wrap = document.createElement('div');
    wrap.id = '__devtool-sketch-ghost';
    wrap.setAttribute('aria-hidden', 'true');
    var style = document.createElement('style');
    style.textContent = sheet();
    wrap.appendChild(style);
    var canvas = document.createElement('canvas');
    wrap.appendChild(canvas);
    var tags = document.createElement('div');
    wrap.appendChild(tags);
    mount.appendChild(wrap);
    ghostState.el = wrap;
    ghostState.record = rec;
    // Notes are drawn in the hand face; after a reload it is not loaded yet.
    var fontWait = loadHandFont(wrap);

    var paint = function() {
      var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      var w = window.innerWidth, h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      var ctx = canvas.getContext('2d');
      if (ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      var dx = rec.sx - (window.scrollX || 0), dy = rec.sy - (window.scrollY || 0);
      var info = measureGhost(rec);
      ctx.save();
      ctx.translate(dx, dy);
      ctx.globalAlpha = 0.45;
      var halo = pageBackgroundColor();
      (rec.elements || []).forEach(function(el) {
        if (info.closed[el.id]) return; // drawn in a menu or dialog that is closed now
        drawElement(ctx, el, { ghost: true, haloColor: halo });
      });
      ctx.restore();
      ghostState.info = info;
      tags.textContent = '';
      info.verdicts.forEach(function(vd) {
        if (!vd.text || !k) return;
        if (vd.hit && (vd.status === 'built' || vd.status === 'changed')) {
          var hit = document.createElement('div');
          hit.className = 'sk-ghost-hit';
          hit.style.left = Math.round(vd.hit.left - 3) + 'px';
          hit.style.top = Math.round(vd.hit.top - 3) + 'px';
          hit.style.width = Math.round(vd.hit.width + 6) + 'px';
          hit.style.height = Math.round(vd.hit.height + 6) + 'px';
          tags.appendChild(hit);
        }
        var tone = vd.status === 'built' || vd.status === 'changed' ? 'success' : vd.status === 'missing' ? 'warning' : 'info';
        var c = k.chip({ label: vd.text, tone: tone });
        c.classList.add('sk-ghost-tag');
        c.setAttribute('data-status', vd.status);
        c.style.left = Math.round(Math.max(8, vd.rect.x)) + 'px';
        c.style.top = Math.round(Math.max(30, vd.rect.y)) + 'px';
        tags.appendChild(c);
      });
      return info;
    };
    var info = paint();
    ghostState.onScroll = function() { if (ghostState.el === wrap) paint(); };
    if (fontWait && typeof fontWait.then === 'function') {
      fontWait.then(function() { if (ghostState.el === wrap) paint(); });
    }
    window.addEventListener('scroll', ghostState.onScroll, true);
    window.addEventListener('resize', ghostState.onScroll);

    if (opts.ttl) {
      ghostState.timer = setTimeout(function() { hideGhost(false); }, opts.ttl);
    }
    if (opts.pill !== false) showComparePill(info, { auto: !!opts.ttl });
    announce(true, info);
    return { el: wrap, info: info, hide: function() { hideGhost(false); } };
  }

  function hideGhost(immediate) {
    clearTimeout(ghostState.timer);
    ghostState.timer = null;
    if (ghostState.onScroll) {
      window.removeEventListener('scroll', ghostState.onScroll, true);
      window.removeEventListener('resize', ghostState.onScroll);
      ghostState.onScroll = null;
    }
    var el = ghostState.el;
    ghostState.el = null;
    if (!el) return;
    var remove = function() { releaseHandFont(el); if (el.parentNode) el.parentNode.removeChild(el); };
    var reduce = T && T.motion && T.motion().reduce;
    if (immediate || reduce) remove();
    else { el.setAttribute('data-leaving', ''); setTimeout(remove, (T && T.dur && T.dur.deliberate) || 360); }
    updateComparePill();
    announce(false, ghostState.info || null);
  }

  // The compare pill: what the ghost is, and the controls for it. Press and
  // hold "Compare" to see the sketch, release to see the build; a click
  // toggles. After an automatic reveal it lingers, then steps away.
  function showComparePill(info, o) {
    var k = kit();
    if (!k) return;
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    var pill = ghostState.pill;
    if (!pill || !pill.isConnected) {
      pill = document.createElement('div');
      pill.id = '__devtool-sketch-compare';
      pill.setAttribute('role', 'region');
      pill.setAttribute('aria-label', 'Compare with sketch');
      var style = document.createElement('style');
      style.textContent = sheet();
      pill.appendChild(style);
      pill.appendChild(k.icon('layers', 16));
      var text = document.createElement('span');
      text.className = 'sk-compare-text';
      pill.appendChild(text);
      var cmp = k.button({ label: 'Compare', icon: 'eye', variant: 'secondary', size: 'sm', pressed: true });
      cmp.id = '__devtool-sketch-compare-toggle';
      cmp.title = 'Hold to see the sketch, release to see the page; click to toggle';
      bindHold(cmp);
      pill.appendChild(cmp);
      var editBtn = k.button({ label: 'Edit sketch', icon: 'pen', variant: 'ghost', size: 'sm', onClick: function() { edit(); } });
      editBtn.id = '__devtool-sketch-compare-edit';
      pill.appendChild(editBtn);
      var x = k.button({ icon: 'x', iconOnly: true, label: 'Dismiss', variant: 'ghost', size: 'sm', onClick: function() { dismissCompare(); } });
      pill.appendChild(x);
      mount.appendChild(pill);
      ghostState.pill = pill;
    }
    pill.hidden = false;
    pill.style.display = '';
    clearTimeout(ghostState.pillTimer);
    if (o && o.auto) {
      ghostState.pillTimer = setTimeout(function() { if (!ghostState.el) dismissCompare(); }, 14000);
    }
    updateComparePill(info);
  }

  function updateComparePill(info) {
    var pill = ghostState.pill;
    if (!pill || !pill.isConnected) return;
    var text = pill.querySelector('.sk-compare-text');
    var i = info || ghostState.info;
    if (text && i) {
      text.textContent = '';
      var b = document.createElement('b');
      b.textContent = ghostState.el ? 'Showing sketch' : 'Sketch hidden';
      text.appendChild(b);
      text.appendChild(document.createTextNode(' · ' + compareSentence(i)));
    }
    var t = pill.querySelector('#__devtool-sketch-compare-toggle');
    if (t) t.setAttribute('aria-pressed', ghostState.el ? 'true' : 'false');
  }

  function bindHold(btn) {
    var downAt = 0, held = false, wasShown = false;
    btn.addEventListener('pointerdown', function() {
      downAt = Date.now();
      held = false;
      wasShown = !!ghostState.el;
      setTimeout(function() {
        if (downAt && Date.now() - downAt >= 240) { held = true; if (!ghostState.el) compare(true); }
      }, 250);
    });
    var up = function() {
      if (!downAt) return;
      var wasHeld = held;
      downAt = 0;
      if (wasHeld && !wasShown) compare(false);
    };
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointerleave', up);
    btn.addEventListener('click', function() {
      if (held) { held = false; return; }
      compare(!ghostState.el);
    });
  }

  function dismissCompare() {
    hideGhost(false);
    clearTimeout(ghostState.pillTimer);
    var pill = ghostState.pill;
    if (!pill) return;
    if (pill.parentNode) pill.parentNode.removeChild(pill);
    ghostState.pill = null;
    // Said once the bar is gone, so what made way for it can come back.
    announce(false, ghostState.info || null);
  }

  function announce(shown, info) {
    try {
      document.dispatchEvent(new CustomEvent('devtool:sketch-compare', {
        detail: { available: !!(readGhostRecord() || ghostState.record), shown: shown, summary: info ? compareSentence(info) : '' }
      }));
    } catch (e) { /* CustomEvent unavailable */ }
  }

  // compare(show?) shows (true), hides (false) or toggles (undefined) the
  // last attached sketch over the page. Returns {shown, info} or null when
  // there is no sketch for this page.
  function compare(show) {
    var rec = readGhostRecord() || ghostState.record;
    if (!rec) return null;
    var want = show === undefined ? !ghostState.el : !!show;
    if (want) {
      var g = ghost(rec, { record: rec });
      return { shown: true, info: g.info };
    }
    hideGhost(false);
    return { shown: false, info: ghostState.info || null };
  }

  function hasCompare() { return !!(readGhostRecord() || ghostState.record); }

  function compareInfo() {
    var rec = readGhostRecord() || ghostState.record;
    if (!rec) return null;
    var info = measureGhost(rec);
    return { ts: rec.ts, ageMs: info.ageMs, layoutChanged: info.layoutChanged, sentence: compareSentence(info), boxes: info.verdicts };
  }

  // revealOnLoad: the first load after an attach shows the ghost once.
  function revealOnLoad() {
    if (frameRole() !== 'content') return;
    var rec = readGhostRecord();
    if (!rec || !rec.reveal || Date.now() - rec.ts > GHOST_MAX_AGE) return;
    rec.reveal = false;
    writeGhostRecord(rec);
    ghostState.record = rec;
    // Let the page lay out (and fonts settle) before measuring it.
    setTimeout(function() {
      if (sketchState.isActive) return;
      ghost(rec, { record: rec, ttl: 4500 });
    }, 700);
  }

  // edit() reopens sketch mode with the last attached shapes, so a sketch
  // can be adjusted and attached again (it replaces its chip when the panel
  // still holds it).
  function edit() {
    var rec = readGhostRecord() || ghostState.record;
    dismissCompare();
    if (sketchState.isActive) return true;
    init();
    if (!sketchState.isActive) return false;
    if (rec) {
      var dx = rec.sx - (window.scrollX || 0), dy = rec.sy - (window.scrollY || 0);
      var els = JSON.parse(JSON.stringify(rec.elements || []));
      els.forEach(function(el) { el.x += dx; el.y += dy; });
      sketchState.sketchId = rec.id || sketchState.sketchId;
      fromJSON({ version: 1, elements: els });
    }
    return true;
  }

  // ==========================================================================
  // ATTACH / CLOSE
  // ==========================================================================

  // defaultAttach is used when no panel wired a callback (an edit started
  // from the compare pill after a reload): it hands the sketch to the panel
  // through the indicator bridge, or says why it cannot.
  function defaultAttach(data) {
    var ind = window.__devtool_indicator;
    if (ind && typeof ind.addAttachment === 'function') {
      ind.addAttachment('sketch', {
        label: 'Sketch · ' + data.elementCount + (data.elementCount === 1 ? ' shape' : ' shapes'),
        summary: data.summary,
        elements: data.sketch.elements,
        elementCount: data.elementCount,
        shapes: data.shapes,
        labels: data.labels,
        caption: data.caption,
        sketch: data.sketch,
        sketchId: data.sketchId,
        image: data.image,
        imageKind: data.imageKind,
        thumbnail: data.thumbnail
      });
      if (typeof ind.togglePanel === 'function') ind.togglePanel(true);
      return;
    }
    console.warn('[DevTool] sketch: no agnt panel on this page to attach the sketch to');
    if (window.__devtool_toast && window.__devtool_toast.warning) {
      window.__devtool_toast.warning('Sketch not attached: the agnt panel is not available on this page.');
    }
  }

  // Called by Attach (Mod+Enter). The onSave callback (set by the indicator)
  // receives, synchronously:
  //   sketch       toJSON(), elements annotated with target/from/to/label/note
  //   image        PNG of the sketch alone on the page's background colour
  //   imageKind    'sketch'
  //   thumbnail    chip-sized PNG of the marked region (preview: whole view)
  //   summary      readable digest of the shapes and what each means
  //   shapes       the digest's clauses, in order
  //   labels       the words written on the sketch, in drawing order
  //   caption      "Paid, Pending, Invoiced · 3 boxes" for a chip's 2nd line
  //   elementCount
  //   sketchId     stable across edit(): a re-attach replaces the old chip
  //   captureState 'capturing' until compose() reports
  //   compose(cb)  starts the composite: cb({image, thumbnail, imageKind:
  //                'page' | 'sketch', captureState: 'page' | 'shapes-only',
  //                error}) with the sketch drawn over a capture of the page.
  //                On failure imageKind stays 'sketch' and error says why.
  // The overlay closes first so the page capture never contains it.
  function saveAndClose() {
    if (sketchState.activeEditor) sketchState.activeEditor.commit();
    if (sketchState.elements.length === 0) {
      close('empty');
      return;
    }

    var digest = describeSketch();
    var sketchData = toJSON();
    var elements = JSON.parse(JSON.stringify(sketchState.elements));
    var width = window.innerWidth;
    var height = window.innerHeight;
    var snapshot = sketchState.backgroundMode === 'capture' ? sketchState.backgroundImage : null;
    var plain = renderSketchImage(elements, width, height, null);
    var sketchId = sketchState.sketchId;
    var record = buildGhostRecord(elements);
    writeGhostRecord(record);
    ghostState.record = record;
    var boxy = sketchState.elements.filter(function(el) { return BOXY[el.type]; });
    var boxes = boxy.length;
    var caption = (digest.labels.length ? digest.labels.slice(0, 4).join(', ') + (digest.labels.length > 4 ? '…' : '') + ' · ' : '') +
      (boxes ? boxes + ' ' + (boxes === 1 ? shapeKind(boxy[0]) : groupNoun(boxy).noun) : elements.length + (elements.length === 1 ? ' mark' : ' marks'));
    var cb = window.__devtool_sketch.onSave || window.__devtool_sketch.attachHandler || defaultAttach;
    window.__devtool_sketch.onSave = null; // one-shot

    // A moved section or a blank page stays as drawn until the picture of
    // the page is taken, so the image matches the summary; then (or after
    // 15s if nobody asks for the picture) the page goes back.
    var held = hasPreview();
    sketchState.holdPreview = held;
    close('attach');
    sketchState.holdPreview = false;
    var released = false;
    var release = function() {
      if (released) return;
      released = true;
      clearTimeout(holdTimer);
      if (!sketchState.isActive) revertPreview();
    };
    var holdTimer = held ? setTimeout(release, 15000) : null;

    cb({
      sketch: sketchData,
      image: plain.image,
      imageKind: 'sketch',
      thumbnail: plain.thumbnail,
      preview: plain.preview,
      summary: digest.summary,
      shapes: digest.items,
      labels: digest.labels,
      caption: caption,
      elementCount: elements.length,
      sketchId: sketchId,
      captureState: 'capturing',
      compose: function(deliver) {
        var hand = function(under, reason) {
          var out;
          try {
            out = under ? renderSketchImage(elements, width, height, under) : null;
          } catch (err) {
            // A tainted capture cannot be exported; say so instead of sending nothing.
            out = null;
            reason = 'composite export failed: ' + (err && err.message || err);
          }
          if (held) release();
          if (out) {
            deliver({ image: out.image, thumbnail: out.thumbnail, preview: out.preview, imageKind: 'page', captureState: 'page', error: '' });
          } else {
            console.warn('[DevTool] Sketch attached without the page underneath: ' + reason);
            deliver({ image: plain.image, thumbnail: plain.thumbnail, preview: plain.preview, imageKind: 'sketch', captureState: 'shapes-only', error: reason });
          }
        };
        if (snapshot) hand(snapshot, '');
        else capturePageForComposite(hand);
      }
    });
    // toJSON() keeps answering with the attached drawing (agents read it
    // after the panel message lands); the next open starts a fresh one, and
    // edit() brings this one back.
    sketchState.attached = true;
  }

  // Legacy: send directly to server (kept for backwards compatibility)
  function saveAndSend() {
    var sketchData = toJSON();
    var imageData = toDataURL();
    core.send('sketch', {
      timestamp: Date.now(),
      sketch: sketchData,
      image: imageData,
      element_count: sketchState.elements.length
    });
    close();
  }

  function close(reason) {
    if (sketchState.activeEditor && reason !== 'escape') {
      try { sketchState.activeEditor.commit(); } catch (e) { /* editor gone */ }
    }
    sketchState.activeEditor = null;
    hideTags();
    hidePopovers();
    clearTimeout(sketchState.hintTimer);
    clearTimeout(sketchState.flashTimer);
    clearTimeout(sketchState.armTimer);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('sketch:guard');
    var shell = sketchState.shell;
    sketchState.shell = null;
    if (shell && shell.isOpen()) shell.close(reason === 'escape' ? 'escape' : 'api');

    if (sketchState.container && sketchState.container.parentNode) {
      sketchState.container.parentNode.removeChild(sketchState.container);
    }
    document.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('resize', handleResize);
    sketchState.roomDrag = null;
    // The page goes back as it was, except while an attach is still
    // capturing it (saveAndClose reverts once the picture is taken).
    if (!sketchState.holdPreview) revertPreview();

    sketchState.container = null;
    sketchState.canvas = null;
    sketchState.ctx = null;
    sketchState.backgroundImage = null;
    sketchState.toolbar = null;
    sketchState.ui = null;
    sketchState.editingId = null;
    sketchState.escArmedUntil = 0;
    sketchState.isDrawing = false;
    sketchState.currentElement = null;
    sketchState.snapCache = null;
    sketchState.isActive = false;
    releaseHandFont(sketchState);
    if (reason === 'escape' || reason === 'button') {
      // Discarded on purpose: the next open starts clean.
      sketchState.elements = [];
      sketchState.selectedElements = [];
      sketchState.history = [];
      sketchState.historyIndex = -1;
      sketchState.sketchId = null;
      sketchState.blankPage = null;
    }
    console.log('[DevTool] Sketch mode deactivated');
  }

  function toggle() {
    if (sketchState.isActive) close();
    else init();
  }

  // Export sketch functions
  window.__devtool_sketch = {
    init: init,
    close: close,
    toggle: toggle,
    toJSON: toJSON,
    fromJSON: fromJSON,
    releaseHandFont: releaseHandFont,
    loadHandFont: loadHandFont, // the 'agnt-hand' face, shared with boards
    toDataURL: toDataURL,
    saveAndSend: saveAndSend,
    saveAndClose: saveAndClose,
    state: sketchState,
    setTool: setTool,
    undo: undo,
    redo: redo,
    clearAll: clearAll,
    describe: describeSketch,
    // New page in this layout (true) or this page as it is (false).
    blankPage: function(on) { return setBlankPage(on !== false); },
    // Compare with sketch (the panel's toggle calls these).
    ghost: ghost,
    compare: compare,
    hasCompare: hasCompare,
    compareInfo: compareInfo,
    hideCompare: dismissCompare,
    edit: edit,
    lastSketch: function() { return readGhostRecord() || ghostState.record; },
    // How sketch reads the page, shared with boards drawn on it (board-place.js).
    page: { contentRegion: contentRegion, isFrame: isFrame, isOwnNode: isOwnNode, elementsAt: pageElementsAt,
      selectorFor: selectorFor, targetName: targetName },
    onSave: null, // one-shot callback set by the indicator when opening sketch
    attachHandler: null // persistent callback the indicator keeps for edit()
  };

  // The note face, base64 woff2 (Caveat 600, Latin subset, OFL-1.1).
  var HAND_WOFF2 = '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';

  if (document.readyState === 'complete') revealOnLoad();
  else window.addEventListener('load', revealOnLoad);
})();
