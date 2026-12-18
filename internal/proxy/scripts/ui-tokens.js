// Shared UI design tokens for all DevTool chrome surfaces.
//
// Loaded early (right after core, before every UI module) so that
// window.__devtoolTokens is available when indicator/toast/palette/design/
// style-editor build their style strings at module-eval time.
//
// Provides:
//   __devtoolTokens.z         - z-index layer scale (int32-safe; the old
//                               2147483648 literals overflowed int32 and were
//                               silently clamped by the browser)
//   __devtoolTokens.color     - light color palette
//   __devtoolTokens.colorDark - dark color palette (WCAG AA contrast on
//                               surface #1e293b)
//   __devtoolTokens.theme()   - palette for the current scheme (see below)
//   __devtoolTokens.isDark()  - current scheme flag
//   __devtoolTokens.scheme()  - { dark, source, luminance, background }:
//                               what decided the scheme, for diagnostics
//   __devtoolTokens.probeHost()   - re-read the host page now (returns scheme())
//   __devtoolTokens.setScheme(m)  - 'dark' | 'light' | 'auto' user override,
//                                   persisted in localStorage
//   __devtoolTokens.onThemeChange(fn) - subscribe; returns an unsubscribe fn
//   __devtoolTokens.vars      - { key: 'var(--agnt-key, <light hex>)' } for
//                               every palette key: style strings built ONCE
//                               with these follow the live scheme, because
//                               the --agnt-* properties are written onto the
//                               shadow host (#__devtool-root) on every change
//   __devtoolTokens.glass()   - translucent "glass" surface for the scheme
//   __devtoolTokens.font / size / radius - type and shape scale (12px is the
//                               floor; 13px the smallest label meant to be
//                               read in 1080p video)
//   __devtoolTokens.type      - named type ramp (micro, caption, meta, control,
//                               body, bodyStrong, title, display, mono); see
//                               typeCss(role) for ready CSS declarations
//   __devtoolTokens.space / control / elevation - spacing, control heights,
//                               shadows (elevation 3 is floating chrome only)
//   __devtoolTokens.dur / ease - motion tokens (ms / cubic-beziers)
//   __devtoolTokens.material(level) - CSS for the ONE surface material:
//                               'floating' (glass + dual-ring host contrast
//                               shield), 'raised', 'inset'
//   __devtoolTokens.shield()  - the dual-ring box-shadow on its own
//   __devtoolTokens.parseColor(css) / luminance(css) / contrast(a, b)
//   __devtoolTokens.motion()  - { reduce, transition(spec), dur, ease,
//                               t(props, dur, ease) } honoring
//                               prefers-reduced-motion (durations become 0)
//   __devtoolOverlayStack     - Escape-key coordinator: one document-level
//                               keydown listener closes only the top-most
//                               registered overlay/panel.
//
// Scheme: the chrome follows the HOST PAGE, not the OS. The first opaque
// computed background of <body>, then <html>, then the element under the
// viewport centre decides (relative luminance < 0.2 is dark); with nothing
// painted, explicit page hints (class="dark", data-theme / data-bs-theme /
// data-color-scheme, <meta name=color-scheme>) and the root color-scheme
// decide; prefers-color-scheme is only the last resort. The bundle runs in
// <head> after the page's stylesheets, so the first read happens at load with
// a momentary probe <body>, and the page is re-read at DOMContentLoaded, load,
// shortly after load, when <html>/<body> theme attributes change, and when the
// OS preference changes. In the proxy's chrome shell (window.__devtool_role
// 'chrome') the shell's own document is agnt chrome, so the reading comes from
// the content iframe: its copy of this module pushes its result up
// (adoptHost) as soon as it runs, and the shell re-reads on every frame load.
// A flip fires 'devtool:theme-change' on document with
// the scheme() object as detail. Modules that captured hex strings at
// module-eval time must rebuild on that event (or use .vars).
(function() {
  'use strict';

  if (window.__devtoolTokens) return;

  var uiDarkQuery = null;
  var uiMotionQuery = null;
  try {
    if (window.matchMedia) {
      uiDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');
      uiMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    }
  } catch (e) { /* matchMedia unavailable — default to light / full motion */ }

  // Relative luminance below this is a dark host. 0.2 sits at the point where
  // black and white text have equal contrast (~0.18), nudged so mid greys
  // (#6b7280, Y≈0.17) count as dark: a dark panel reads better on them.
  var DARK_LUMINANCE = 0.2;
  var SCHEME_KEY = '__devtool_scheme';

  var uiTokens = {
    // Layer scale — the ONE z-index ladder. Ordering contract (by value):
    // highlight < overlay < annotation < panel < toast < critical. All values
    // fit in int32 (max 2147483647). Every UI module must reference these
    // instead of raw 21474836xx literals. Which layer to use:
    //   highlight  — element outlines the agent or a tool draws on the page
    //   overlay    — full-screen mode layers (sketch canvas, mode frame)
    //   annotation — labels drawn over a mode layer; the agent spotlight
    //   panel      — floating panels, mode docks/HUDs, hint pill
    //   toast      — toasts, incident cards, the floating bug
    //   critical   — instruction bars, capture overlays
    z: {
      highlight: 2147483640, // element highlights, walkthrough hilites
      overlay: 2147483642,   // full-screen mode overlays (selection, sketch base)
      annotation: 2147483643, // labels/callouts drawn over a mode overlay
      panel: 2147483644,     // floating panels (palette, style editor, docks)
      toast: 2147483646,     // toasts, the floating bug indicator
      critical: 2147483647   // instruction bars, capture overlays — top of world
    },
    // Light palette. Superset of every per-module TOKENS.colors key so the
    // module-level TOKENS blocks can source from theme() directly.
    color: {
      primary: '#6366f1',
      primaryDark: '#4f46e5',
      secondary: '#64748b',
      success: '#22c55e',
      error: '#ef4444',
      warning: '#f59e0b',
      info: '#3b82f6',
      active: '#f59e0b',
      chaos: '#c026d3',
      chaosDeep: '#a21caf',
      surface: '#ffffff',
      surfaceAlt: '#f8fafc',
      border: '#e2e8f0',
      text: '#1e293b',
      textMuted: '#64748b',
      textInverse: '#ffffff',
      glassBg: 'rgba(255, 255, 255, 0.88)',
      glassBorder: 'rgba(15, 23, 42, 0.10)',
      focus: '#6366f1',
      // --- kit roles (see the role table below) ---
      accent: '#6366f1',
      primarySolid: '#4f46e5',      // filled primary button; onPrimary 6.3:1
      primarySolidHover: '#4338ca',
      onPrimary: '#ffffff',
      danger: '#ef4444',
      dangerSolid: '#dc2626',       // filled danger button; onPrimary 4.8:1
      agent: '#0891b2',
      textStrong: '#0f172a',
      textSecondary: '#475569',     // message text: brighter than textMuted
      surfaceInset: '#f1f5f9',
      chipBg: 'rgba(15, 23, 42, 0.06)',
      hoverBg: 'rgba(15, 23, 42, 0.06)',
      activeBg: 'rgba(15, 23, 42, 0.10)',
      selectedBg: 'rgba(15, 23, 42, 0.08)',
      selectedBorder: 'rgba(15, 23, 42, 0.16)',
      hairline: 'rgba(15, 23, 42, 0.08)',
      scrim: 'rgba(15, 23, 42, 0.32)',
      shieldInner: 'rgba(15, 23, 42, 0.14)',
      shieldOuter: 'rgba(255, 255, 255, 0.85)',
      onTone: '#ffffff',            // text on a *Fg fill (spotlight tag)
      accentFg: '#4338ca',
      accentBg: 'rgba(99, 102, 241, 0.12)',
      accentBorder: 'rgba(99, 102, 241, 0.32)',
      successFg: '#15803d',
      successBg: 'rgba(34, 197, 94, 0.12)',
      successBorder: 'rgba(34, 197, 94, 0.36)',
      warningFg: '#b45309',
      warningBg: 'rgba(245, 158, 11, 0.14)',
      warningBorder: 'rgba(245, 158, 11, 0.40)',
      dangerFg: '#b91c1c',
      dangerBg: 'rgba(239, 68, 68, 0.12)',
      dangerBorder: 'rgba(239, 68, 68, 0.36)',
      infoFg: '#1d4ed8',
      infoBg: 'rgba(59, 130, 246, 0.12)',
      infoBorder: 'rgba(59, 130, 246, 0.32)',
      agentFg: '#0e7490',
      agentBg: 'rgba(8, 145, 178, 0.12)',
      agentBorder: 'rgba(8, 145, 178, 0.36)',
      chaosFg: '#a21caf',
      chaosBg: 'rgba(192, 38, 211, 0.12)',
      chaosBorder: 'rgba(192, 38, 211, 0.36)',
      elev1: '0 1px 2px rgba(15, 23, 42, 0.06)',
      elev2: '0 4px 12px rgba(15, 23, 42, 0.12)',
      elev3: '0 16px 40px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08)'
    },
    // Dark palette. surface #1e293b / text #e2e8f0 ≈ 11.5:1, textMuted
    // #94a3b8 on #1e293b ≈ 5.6:1 — both clear WCAG AA. Glass is a near-black
    // translucent sheet (Raycast / Vercel Toolbar), text on it ≥ 7:1.
    colorDark: {
      primary: '#818cf8',
      primaryDark: '#6366f1',
      secondary: '#94a3b8',
      success: '#4ade80',
      error: '#f87171',
      warning: '#fbbf24',
      info: '#60a5fa',
      active: '#fbbf24',
      chaos: '#e879f9',
      chaosDeep: '#d946ef',
      surface: '#1e293b',
      surfaceAlt: '#0f172a',
      border: '#334155',
      text: '#e2e8f0',
      textMuted: '#94a3b8',
      textInverse: '#0f172a',
      glassBg: 'rgba(18, 20, 26, 0.88)',
      glassBorder: 'rgba(255, 255, 255, 0.10)',
      focus: '#a5b4fc',
      accent: '#818cf8',
      // The old dark primary button was #818cf8 under dark (or white) text:
      // a pastel slab that inverted the light scheme. Filled primaries are
      // now a saturated indigo under white in both schemes (5.4:1).
      primarySolid: '#5b5bd6',
      primarySolidHover: '#6b6be0',
      onPrimary: '#ffffff',
      danger: '#f87171',
      dangerSolid: '#dc2626',
      agent: '#22d3ee',
      textStrong: '#f8fafc',
      textSecondary: '#cbd5e1',
      surfaceInset: '#101218',
      chipBg: 'rgba(255, 255, 255, 0.08)',
      hoverBg: 'rgba(255, 255, 255, 0.08)',
      activeBg: 'rgba(255, 255, 255, 0.12)',
      selectedBg: 'rgba(255, 255, 255, 0.12)',
      selectedBorder: 'rgba(255, 255, 255, 0.18)',
      hairline: 'rgba(255, 255, 255, 0.08)',
      scrim: 'rgba(0, 0, 0, 0.50)',
      shieldInner: 'rgba(255, 255, 255, 0.14)',
      shieldOuter: 'rgba(0, 0, 0, 0.55)',
      onTone: '#0f172a',
      accentFg: '#a5b4fc',
      accentBg: 'rgba(129, 140, 248, 0.16)',
      accentBorder: 'rgba(129, 140, 248, 0.36)',
      successFg: '#4ade80',
      successBg: 'rgba(74, 222, 128, 0.14)',
      successBorder: 'rgba(74, 222, 128, 0.36)',
      warningFg: '#fbbf24',
      warningBg: 'rgba(251, 191, 36, 0.14)',
      warningBorder: 'rgba(251, 191, 36, 0.40)',
      dangerFg: '#f87171',
      dangerBg: 'rgba(248, 113, 113, 0.14)',
      dangerBorder: 'rgba(248, 113, 113, 0.40)',
      infoFg: '#93c5fd',
      infoBg: 'rgba(96, 165, 250, 0.14)',
      infoBorder: 'rgba(96, 165, 250, 0.36)',
      agentFg: '#67e8f9',
      agentBg: 'rgba(34, 211, 238, 0.14)',
      agentBorder: 'rgba(34, 211, 238, 0.40)',
      chaosFg: '#f0abfc',
      chaosBg: 'rgba(232, 121, 249, 0.14)',
      chaosBorder: 'rgba(232, 121, 249, 0.40)',
      elev1: '0 1px 2px rgba(0, 0, 0, 0.30)',
      elev2: '0 4px 12px rgba(0, 0, 0, 0.32)',
      elev3: '0 16px 40px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.30)'
    },
    // ONE UI stack and ONE mono stack for every agnt surface. Nothing is
    // downloaded: Inter is used when the machine has it, otherwise the
    // platform UI face (SF / Segoe / Roboto). Never the host page's font.
    font: {
      sans: 'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
      mono: 'ui-monospace, SFMono-Regular, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
      // Every number agnt shows (px widths, deltas, counts, statuses) uses
      // tabular figures so digits do not jitter as they change.
      numeric: 'tabular-nums'
    },
    // Type scale. 12px is the floor (micro / caption only); 13px is the
    // smallest label meant to be read on camera at 1080p; body 14px.
    size: { xs: '12px', sm: '13px', md: '14px', lg: '15px', xl: '16px' },
    // Named type ramp. size/line in px. Roles, not sizes, are the contract:
    //   micro      12/16 600  badges and eyebrows only — never body or buttons
    //   caption    12/16 400  secondary metadata, ruler labels
    //   meta       13/18 400  timestamps, hints, detail lines
    //   control    13/18 500  buttons, chips, tabs, inputs
    //   body       14/20 400  messages, diagnoses
    //   bodyStrong 14/20 600  emphasised body
    //   title      15/20 600  card and dock titles
    //   display    16/22 600  a measured headline ("582px → 0px"); tabular
    //   mono       13/18 450  selectors, paths, hex, code; tabular
    type: {
      micro: { size: 12, line: 16, weight: 600, tracking: '0.02em' },
      caption: { size: 12, line: 16, weight: 400 },
      meta: { size: 13, line: 18, weight: 400 },
      control: { size: 13, line: 18, weight: 500 },
      body: { size: 14, line: 20, weight: 400 },
      bodyStrong: { size: 14, line: 20, weight: 600 },
      title: { size: 15, line: 20, weight: 600, tracking: '-0.01em' },
      display: { size: 16, line: 22, weight: 600, tracking: '-0.01em', numeric: true },
      mono: { size: 13, line: 18, weight: 450, mono: true, numeric: true }
    },
    radius: { sm: '6px', md: '10px', lg: '14px', pill: '999px' },
    // Spacing scale (px): 4 / 8 / 12 / 16 / 20 / 24.
    space: { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24 },
    // Control heights (px). coarse is the minimum touch target.
    control: { sm: 24, md: 28, lg: 32, coarse: 44 },
    // Motion tokens. Hover/press use fast; popovers, chips and toasts base;
    // panels and mode entry slow; the verified check and stage changes
    // deliberate. Direct manipulation (drags, drawing, live measurements)
    // never animates, and measured numbers are never tweened.
    dur: { fast: 120, base: 180, slow: 240, deliberate: 360 },
    ease: {
      standard: 'cubic-bezier(0.2, 0, 0, 1)',     // moves and colour changes
      emphasized: 'cubic-bezier(0.16, 1, 0.3, 1)', // things arriving
      exit: 'cubic-bezier(0.4, 0, 1, 1)'           // things leaving
    },
    // Colour roles (enforced by convention, documented in ui-kit.md):
    //   primary/accent indigo — agnt chrome and the user's own action
    //   agent cyan            — what the agent is doing / touching
    //   info blue             — neutral information
    //   warning amber         — a cause, attention needed
    //   danger/error red      — breakage
    //   success green         — verified
    //   chaos fuchsia         — injected failure only
    // <tone> is the mark colour (dots, rings); <tone>Fg is AA text on the
    // surface; <tone>Bg / <tone>Border the soft tint for badges and rows.
    typeCss: function(role) {
      var r = uiTokens.type[role] || uiTokens.type.body;
      var out = 'font-family: ' + (r.mono ? uiTokens.font.mono : uiTokens.font.sans) +
        '; font-size: ' + r.size + 'px; line-height: ' + r.line + 'px; font-weight: ' + r.weight + ';';
      if (r.tracking) out += ' letter-spacing: ' + r.tracking + ';';
      if (r.numeric) out += ' font-variant-numeric: tabular-nums;';
      return out;
    },
    // shield: the dual-ring host contrast shield. The inner ring (1px border
    // colour shieldInner) contrasts with the agnt surface's own scheme; the
    // outer ring (shieldOuter) is the opposite polarity, so a floating
    // surface separates from whatever the host paints behind it: a dark card
    // on a dark app, a light card on a light app, or either across a split
    // light/dark page.
    shield: function() {
      var v = uiTokens.vars;
      return '0 0 0 1px ' + v.shieldInner + ', 0 0 0 2px ' + v.shieldOuter;
    },
    // material(level): CSS declarations for the ONE surface material. Built
    // from vars, so a string built once follows the live scheme.
    //   floating — glass + blur + shield + elevation 3 (panels, docks, HUDs,
    //              toasts, cards that float over the host)
    //   raised   — opaque surface + hairline + elevation 2 (menus, popovers,
    //              inputs inside floating chrome)
    //   inset    — surfaceInset + hairline, no shadow (code, nested content)
    material: function(level) {
      var v = uiTokens.vars;
      if (level === 'inset') {
        return 'background: ' + v.surfaceInset + '; border: 1px solid ' + v.hairline + '; box-shadow: none; color: ' + v.text + ';';
      }
      if (level === 'raised') {
        return 'background: ' + v.surface + '; border: 1px solid ' + v.border + '; box-shadow: ' + v.elev2 + '; color: ' + v.text + ';';
      }
      return 'background: ' + v.glassBg + '; -webkit-backdrop-filter: saturate(160%) blur(16px); backdrop-filter: saturate(160%) blur(16px);' +
        ' border: 1px solid ' + v.shieldInner + '; box-shadow: 0 0 0 1px ' + v.shieldOuter + ', ' + v.elev3 + ';' +
        ' color: ' + v.text + ';';
    },
    isDark: function() {
      if (schemeOverride) return schemeOverride === 'dark';
      if (hostScheme.dark !== null) return hostScheme.dark;
      return !!(uiDarkQuery && uiDarkQuery.matches);
    },
    theme: function() {
      return uiTokens.isDark() ? uiTokens.colorDark : uiTokens.color;
    },
    scheme: function() {
      var source = schemeOverride ? 'override' : (hostScheme.dark !== null ? hostScheme.source : 'media');
      return {
        dark: uiTokens.isDark(),
        source: source,
        luminance: hostScheme.luminance,
        background: hostScheme.background
      };
    },
    glass: function() {
      var dark = uiTokens.isDark();
      var c = dark ? uiTokens.colorDark : uiTokens.color;
      return {
        dark: dark,
        background: c.glassBg,
        border: c.glassBorder,
        blur: 'saturate(160%) blur(16px)',
        shadow: c.elev3,
        // The host contrast shield for this scheme (hex values; material()
        // is the var()-based equivalent).
        shield: '0 0 0 1px ' + c.shieldInner + ', 0 0 0 2px ' + c.shieldOuter,
        text: c.text,
        textMuted: c.textMuted
      };
    },
    probeHost: function() {
      probeHost();
      return uiTokens.scheme();
    },
    setScheme: function(mode) {
      var next = (mode === 'dark' || mode === 'light') ? mode : null;
      schemeOverride = next;
      try {
        if (next) localStorage.setItem(SCHEME_KEY, next);
        else localStorage.removeItem(SCHEME_KEY);
      } catch (e) { /* storage blocked — override lasts for this page only */ }
      settle();
      return uiTokens.scheme();
    },
    onThemeChange: function(fn) {
      var handler = function(e) { fn(e.detail); };
      document.addEventListener('devtool:theme-change', handler);
      return function() { document.removeEventListener('devtool:theme-change', handler); };
    },
    parseColor: parseColor,
    luminance: function(css) {
      var c = typeof css === 'string' ? parseColor(css) : css;
      return c ? relLuminance(c) : null;
    },
    contrast: function(a, b) {
      var la = uiTokens.luminance(a);
      var lb = uiTokens.luminance(b);
      if (la === null || lb === null) return null;
      var hi = Math.max(la, lb);
      var lo = Math.min(la, lb);
      return (hi + 0.05) / (lo + 0.05);
    },
    motion: function() {
      var reduce = !!(uiMotionQuery && uiMotionQuery.matches);
      var dur = {};
      Object.keys(uiTokens.dur).forEach(function(k) { dur[k] = reduce ? 0 : uiTokens.dur[k]; });
      return {
        reduce: reduce,
        // transition('opacity 0.3s ease') -> 'none' under reduced motion.
        transition: function(spec) { return reduce ? 'none' : spec; },
        // Durations in ms, all 0 under reduced motion.
        dur: dur,
        ease: uiTokens.ease,
        // t('opacity, transform', 'base', 'emphasized') ->
        // 'opacity 180ms cubic-bezier(...), transform 180ms cubic-bezier(...)',
        // or 'none' under reduced motion.
        t: function(props, d, e) {
          if (reduce) return 'none';
          var ms = typeof d === 'number' ? d : (uiTokens.dur[d] || uiTokens.dur.base);
          var curve = uiTokens.ease[e] || e || uiTokens.ease.standard;
          return String(props).split(',').map(function(p) {
            return p.trim() + ' ' + ms + 'ms ' + curve;
          }).join(', ');
        }
      };
    }
  };

  // vars: CSS custom-property references with the light value as fallback,
  // e.g. vars.surface === 'var(--agnt-surface, #ffffff)'.
  function cssName(key) {
    return '--agnt-' + key.replace(/[A-Z]/g, function(m) { return '-' + m.toLowerCase(); });
  }
  uiTokens.vars = {};
  Object.keys(uiTokens.color).forEach(function(key) {
    uiTokens.vars[key] = 'var(' + cssName(key) + ', ' + uiTokens.color[key] + ')';
  });

  // ---------------------------------------------------------------------------
  // Color parsing. Computed backgrounds come back as rgb()/rgba() for legacy
  // notations, but as oklch()/oklab()/color(srgb ...) when the page authored
  // them that way (Tailwind v4 emits oklch). Anything else goes through a
  // canvas, which normalises every CSS color the browser understands.
  // Returns { r, g, b, a } (sRGB 0-255, alpha 0-1) or null.
  // ---------------------------------------------------------------------------
  function clamp255(v) { return Math.max(0, Math.min(255, Math.round(v))); }

  function num(tok, scale) {
    if (tok === undefined || tok === 'none') return 0;
    var s = String(tok);
    if (s.charAt(s.length - 1) === '%') return parseFloat(s) / 100 * scale;
    return parseFloat(s);
  }

  function alphaOf(tok) {
    if (tok === undefined) return 1;
    var a = num(tok, 1);
    return isNaN(a) ? 1 : Math.max(0, Math.min(1, a));
  }

  function linearToSrgb(v) {
    v = Math.max(0, Math.min(1, v));
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
  }

  function fromOklab(L, A, B, alpha) {
    var l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3);
    var m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3);
    var s = Math.pow(L - 0.0894841775 * A - 1.2914855480 * B, 3);
    return {
      r: clamp255(linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
      g: clamp255(linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
      b: clamp255(linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)),
      a: alpha
    };
  }

  function parseColor(css) {
    if (typeof css !== 'string') return null;
    var s = css.trim().toLowerCase();
    if (!s) return null;
    if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    var m;
    if (s.charAt(0) === '#') {
      var h = s.slice(1);
      if (h.length === 3 || h.length === 4) {
        h = h.split('').map(function(ch) { return ch + ch; }).join('');
      }
      if ((h.length === 6 || h.length === 8) && /^[0-9a-f]+$/.test(h)) {
        return {
          r: parseInt(h.slice(0, 2), 16),
          g: parseInt(h.slice(2, 4), 16),
          b: parseInt(h.slice(4, 6), 16),
          a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
        };
      }
      return null;
    }
    m = s.match(/^([a-z-]+)\((.*)\)$/);
    if (m) {
      var fn = m[1];
      var body = m[2].replace(/,/g, ' ').replace(/\//g, ' / ').trim();
      var parts = body.split(/\s+/);
      var alpha;
      var slash = parts.indexOf('/');
      if (slash !== -1) {
        alpha = parts[slash + 1];
        parts = parts.slice(0, slash);
      }
      if (fn === 'rgb' || fn === 'rgba') {
        if (parts.length >= 4 && alpha === undefined) alpha = parts[3];
        if (parts.length < 3) return null;
        return {
          r: clamp255(num(parts[0], 255)),
          g: clamp255(num(parts[1], 255)),
          b: clamp255(num(parts[2], 255)),
          a: alphaOf(alpha)
        };
      }
      if (fn === 'color' && (parts[0] === 'srgb' || parts[0] === 'srgb-linear') && parts.length >= 4) {
        var lin = parts[0] === 'srgb-linear';
        var ch = [num(parts[1], 1), num(parts[2], 1), num(parts[3], 1)].map(function(v) {
          return clamp255(lin ? linearToSrgb(v) : v * 255);
        });
        return { r: ch[0], g: ch[1], b: ch[2], a: alphaOf(alpha) };
      }
      if ((fn === 'oklab' || fn === 'oklch') && parts.length >= 3) {
        var L = num(parts[0], 1);
        if (fn === 'oklab') {
          return fromOklab(L, num(parts[1], 0.4), num(parts[2], 0.4), alphaOf(alpha));
        }
        var C = num(parts[1], 0.4);
        var H = num(parts[2], 360) * Math.PI / 180;
        return fromOklab(L, C * Math.cos(H), C * Math.sin(H), alphaOf(alpha));
      }
    }
    return canvasParse(s);
  }

  var colorCanvasCtx;
  function canvasParse(s) {
    try {
      if (colorCanvasCtx === undefined) {
        var cv = document.createElement('canvas');
        colorCanvasCtx = (cv.getContext && cv.getContext('2d')) || null;
      }
    } catch (e) { colorCanvasCtx = null; }
    if (!colorCanvasCtx) return null;
    // Two sentinels: an unparseable colour leaves fillStyle unchanged.
    colorCanvasCtx.fillStyle = '#010203';
    colorCanvasCtx.fillStyle = s;
    var first = colorCanvasCtx.fillStyle;
    colorCanvasCtx.fillStyle = '#030201';
    colorCanvasCtx.fillStyle = s;
    if (first !== colorCanvasCtx.fillStyle) return null;
    // Canvas serialises to #rrggbb or rgba(): parse that without re-entering
    // the canvas path.
    var saved = colorCanvasCtx;
    colorCanvasCtx = null;
    try { return parseColor(first); } finally { colorCanvasCtx = saved; }
  }

  function channel(v) {
    v = v / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }

  function relLuminance(c) {
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  }

  // over: composite colour `top` (with alpha) over opaque `under`.
  function over(top, under) {
    var a = top.a;
    return {
      r: clamp255(top.r * a + under.r * (1 - a)),
      g: clamp255(top.g * a + under.g * (1 - a)),
      b: clamp255(top.b * a + under.b * (1 - a)),
      a: 1
    };
  }

  function toCss(c) {
    return 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')';
  }

  // ---------------------------------------------------------------------------
  // Host scheme detection
  // ---------------------------------------------------------------------------
  var hostScheme = { dark: null, source: 'media', luminance: null, background: null };
  var schemeOverride = null;
  try {
    var savedScheme = localStorage.getItem(SCHEME_KEY);
    if (savedScheme === 'dark' || savedScheme === 'light') schemeOverride = savedScheme;
  } catch (e) { /* storage blocked — no override */ }

  function bgOf(el) {
    try {
      var view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
      var c = parseColor(view.getComputedStyle(el).backgroundColor);
      return c && c.a > 0 ? c : null;
    } catch (e) {
      return null;
    }
  }

  function isDevtoolNode(el) {
    for (var n = el; n; n = n.parentElement) {
      if (n.id && typeof n.id === 'string' && n.id.indexOf('__devtool') === 0) return true;
    }
    return false;
  }

  // Background of the page as painted behind the viewport centre: walk up from
  // the element there to the first opaque background. Catches apps whose
  // <body> is transparent and paint their colour on a full-height wrapper.
  function centreBackground(doc) {
    var view = doc.defaultView || window;
    if (!doc.elementFromPoint) return null;
    var w = view.innerWidth || 0;
    var h = view.innerHeight || 0;
    if (!w || !h) return null;
    var el = null;
    try { el = doc.elementFromPoint(w / 2, h / 2); } catch (e) { el = null; }
    var layers = [];
    for (var n = el; n && n !== doc.body && n !== doc.documentElement; n = n.parentElement) {
      if (isDevtoolNode(n)) return null;
      var c = bgOf(n);
      if (c) {
        layers.push(c);
        if (c.a >= 0.95) break;
      }
    }
    if (!layers.length || layers[layers.length - 1].a < 0.95) return null;
    var out = layers[layers.length - 1];
    for (var i = layers.length - 2; i >= 0; i--) out = over(layers[i], out);
    return out;
  }

  // Explicit page hints, only consulted when nothing opaque is painted.
  function schemeHint(doc) {
    var root = doc.documentElement;
    var els = [root, doc.body];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el || !el.getAttribute) continue;
      var attrs = ['data-theme', 'data-bs-theme', 'data-color-scheme', 'data-mode'];
      for (var j = 0; j < attrs.length; j++) {
        var v = (el.getAttribute(attrs[j]) || '').toLowerCase();
        if (v.indexOf('dark') !== -1) return true;
        if (v.indexOf('light') !== -1) return false;
      }
      var cls = ' ' + (el.className && typeof el.className === 'string' ? el.className : '') + ' ';
      if (/\s(dark|dark-mode|theme-dark)\s/.test(cls)) return true;
      if (/\s(light|light-mode|theme-light)\s/.test(cls)) return false;
    }
    var meta = doc.querySelector && doc.querySelector('meta[name="color-scheme"]');
    var content = meta ? (meta.getAttribute('content') || '').toLowerCase().trim() : '';
    if (content === 'dark' || content === 'only dark') return true;
    if (content === 'light' || content === 'only light') return false;
    return null;
  }

  // canvasColour: what the browser paints when nothing else is — dark only
  // when the root opts into a dark color-scheme that the UA would use.
  function canvasColour(doc) {
    var cs = '';
    var view = doc.defaultView || window;
    try { cs = (view.getComputedStyle(doc.documentElement).colorScheme || '').toLowerCase(); } catch (e) { cs = ''; }
    var hasDark = cs.indexOf('dark') !== -1;
    var hasLight = cs.indexOf('light') !== -1;
    var dark = hasDark && (!hasLight || !!(uiDarkQuery && uiDarkQuery.matches));
    return dark ? { r: 18, g: 18, b: 18, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  }

  // probeBodyBackground: before the parser reaches <body> (the bundle runs in
  // <head>, after the page's stylesheets), read what `body { background }`
  // resolves to on a momentary <body> element, removed in the same tick so it
  // is never painted.
  function probeBodyBackground() {
    var root = document.documentElement;
    if (!root || document.body) return null;
    var probe = null;
    try {
      probe = document.createElement('body');
      probe.setAttribute('data-devtool-probe', '');
      root.appendChild(probe);
      return bgOf(probe);
    } catch (e) {
      return null;
    } finally {
      if (probe && probe.parentNode) probe.parentNode.removeChild(probe);
    }
  }

  // Frame topology goes through the frames.js adapter (window.__devtool_context)
  // only. isChromeShell: this window is the proxy's always-wrap outer shell.
  // Its own document is agnt chrome, not the host page: the page is the
  // same-origin content iframe, whose own copy of this module reports its
  // scheme up via adoptHost (see pushToShell).
  function frameContext() {
    return window.__devtool_context || null;
  }

  function isChromeShell() {
    var ctx = frameContext();
    return ctx ? ctx.isChrome() : window.__devtool_role === 'chrome';
  }

  function contentDocument() {
    var ctx = frameContext();
    if (!ctx) return null;
    try {
      var active = ctx.activeContent();
      if (active && active.win && active.win.document && active.win.document.documentElement) return active.win.document;
    } catch (e) { /* cross-origin or gone */ }
    try {
      var f = ctx.contentFrame();
      var d = f && f.contentDocument;
      if (d && d.documentElement && d.URL !== 'about:blank') return d;
    } catch (e) { /* cross-origin */ }
    return null;
  }

  // detectHost returns { dark, source, luminance, background } or null when
  // the page offers nothing to go on.
  function detectHost() {
    var doc = isChromeShell() ? contentDocument() : document;
    if (!doc) return null;
    var root = doc.documentElement;
    if (!root) return null;
    var canvas = canvasColour(doc);
    var layers = [];
    var source = 'host';
    // The probe <body> is only ever made in our own document.
    var bodyBg = doc.body ? bgOf(doc.body) : (doc === document ? probeBodyBackground() : null);
    if (bodyBg) layers.push(bodyBg);
    if (!bodyBg || bodyBg.a < 0.95) {
      var rootBg = bgOf(root);
      if (rootBg) layers.push(rootBg);
    }
    var painted = null;
    if (layers.length) {
      painted = canvas;
      for (var i = layers.length - 1; i >= 0; i--) painted = over(layers[i], painted);
    } else if (doc.body) {
      painted = centreBackground(doc);
    }
    if (!painted) {
      var hint = schemeHint(doc);
      if (hint !== null) {
        return { dark: hint, source: 'hint', luminance: null, background: null };
      }
      if (!doc.body) return null; // too early to call the page unpainted
      painted = canvas;
      source = 'canvas';
    }
    var lum = relLuminance(painted);
    return {
      dark: lum < DARK_LUMINANCE,
      source: source,
      luminance: Math.round(lum * 1000) / 1000,
      background: toCss(painted)
    };
  }

  var lastDark = null;

  // applyVars writes the current palette as --agnt-* custom properties (and a
  // data-agnt-scheme attribute) on the shadow host so var()-based styles follow
  // the scheme. `all: initial` on the host does not reset custom properties.
  function applyVars() {
    var host = document.getElementById && document.getElementById('__devtool-root');
    if (!host || !host.style || !host.style.setProperty) return;
    var dark = uiTokens.isDark();
    var palette = dark ? uiTokens.colorDark : uiTokens.color;
    Object.keys(palette).forEach(function(key) {
      host.style.setProperty(cssName(key), palette[key]);
    });
    host.style.setProperty('color-scheme', dark ? 'dark' : 'light');
    host.setAttribute('data-agnt-scheme', dark ? 'dark' : 'light');
    // Motion: --agnt-dur-<name> (0ms under reduced motion) and
    // --agnt-ease-<name>, so stylesheet transitions honour the preference.
    var m = uiTokens.motion();
    Object.keys(m.dur).forEach(function(k) {
      host.style.setProperty('--agnt-dur-' + k, m.dur[k] + 'ms');
    });
    Object.keys(uiTokens.ease).forEach(function(k) {
      host.style.setProperty('--agnt-ease-' + k, uiTokens.ease[k]);
    });
    host.setAttribute('data-agnt-motion', m.reduce ? 'reduce' : 'full');
  }

  // paintShell: in the chrome shell, whatever shows around a pushed or resized
  // content frame (the gutter beside a docked panel, the stage around a
  // responsive frame) is the SHELL's canvas — white by default, a glaring slab
  // beside a dark app. Paint it the host page's own background instead.
  function paintShell() {
    if (!isChromeShell()) return;
    var root = document.documentElement;
    if (!root || !root.style) return;
    var dark = uiTokens.isDark();
    var bg = hostScheme.background || (dark ? uiTokens.colorDark.surfaceAlt : null);
    if (bg) root.style.backgroundColor = bg;
    else root.style.removeProperty('background-color');
    root.style.colorScheme = dark ? 'dark' : 'light';
  }

  // settle re-applies vars and fires devtool:theme-change when the effective
  // scheme flipped since the last notification.
  function settle() {
    applyVars();
    paintShell();
    var dark = uiTokens.isDark();
    if (lastDark === null) { lastDark = dark; return; }
    if (dark === lastDark) return;
    lastDark = dark;
    try {
      document.dispatchEvent(new CustomEvent('devtool:theme-change', {
        detail: uiTokens.scheme()
      }));
    } catch (e) { /* CustomEvent unsupported — nothing to notify */ }
  }

  function probeHost() {
    var found = null;
    try { found = detectHost(); } catch (e) { found = null; }
    if (found) {
      hostScheme = found;
      pushToShell(found);
    }
    settle();
  }

  // adoptHost: the shell takes the content frame's reading (the content frame
  // sees its own stylesheets the moment its bundle runs, before the shell can).
  uiTokens.adoptHost = function(found) {
    if (!isChromeShell() || !found || typeof found.dark !== 'boolean') return;
    hostScheme = {
      dark: found.dark,
      source: found.source || 'host',
      luminance: typeof found.luminance === 'number' ? found.luminance : null,
      background: typeof found.background === 'string' ? found.background : null
    };
    settle();
  };

  // pushToShell: a content frame inside our own shell reports its scheme up.
  // The adapter's shell() is non-null only for our own shell; foreign embeds
  // (passive role) stay quiet.
  function pushToShell(found) {
    var ctx = frameContext();
    if (!ctx || !ctx.isContent()) return;
    try {
      var shellTokens = ctx.shellExport('__devtoolTokens');
      if (shellTokens && shellTokens !== uiTokens && typeof shellTokens.adoptHost === 'function') {
        shellTokens.adoptHost({
          dark: found.dark,
          source: found.source,
          luminance: found.luminance,
          background: found.background
        });
      }
    } catch (e) { /* cross-origin — the shell probes on frame load instead */ }
  }

  var probeTimer = null;
  function scheduleProbe(delay) {
    if (probeTimer) return;
    probeTimer = setTimeout(function() {
      probeTimer = null;
      probeHost();
    }, delay || 30);
  }

  // First read, synchronously, so modules that build styles at eval time get
  // the host's scheme. lastDark is primed here: no event for the initial read.
  probeHost();

  var themeAttrs = ['class', 'style', 'data-theme', 'data-bs-theme', 'data-color-scheme', 'data-mode'];
  var themeObserver = null;
  if (typeof MutationObserver === 'function') {
    themeObserver = new MutationObserver(function() { scheduleProbe(); });
    try {
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: themeAttrs });
    } catch (e) { themeObserver = null; }
  }

  function onReady() {
    if (themeObserver && document.body) {
      try { themeObserver.observe(document.body, { attributes: true, attributeFilter: themeAttrs }); } catch (e) { /* ignore */ }
    }
    probeHost();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    setTimeout(onReady, 0);
  }
  window.addEventListener('load', function() {
    probeHost();
    // CSS-in-JS and SPA shells often paint their background after load.
    setTimeout(probeHost, 600);
    setTimeout(probeHost, 2000);
  });

  if (uiDarkQuery && uiDarkQuery.addEventListener) {
    uiDarkQuery.addEventListener('change', function() { probeHost(); });
  }
  if (uiMotionQuery && uiMotionQuery.addEventListener) {
    uiMotionQuery.addEventListener('change', function() { applyVars(); });
  }

  // Shell: re-read whenever a content frame (re)loads. load does not bubble,
  // so listen in the capture phase.
  if (isChromeShell()) {
    document.addEventListener('load', function(e) {
      var t = e.target;
      var ctx = frameContext();
      if (t && t.tagName === 'IFRAME' && (!ctx || t === ctx.contentFrame())) {
        probeHost();
        setTimeout(probeHost, 600);
      }
    }, true);
  }

  window.__devtoolTokens = uiTokens;

  // ---------------------------------------------------------------------------
  // Escape coordinator
  //
  // Each open devtool overlay/panel registers itself with push(id, closeFn).
  // A single capture-phase document keydown listener closes ONLY the top of
  // the stack on Escape, so nested surfaces (panel -> selection overlay)
  // unwind one layer per keypress instead of every surface tearing down at
  // once. When the stack is empty, Escape is left entirely to the page.
  // push() with an existing id re-registers it at the top; pop(id) is
  // idempotent so closeFn implementations may safely pop themselves.
  // ---------------------------------------------------------------------------
  var uiOverlayStack = [];

  window.__devtoolOverlayStack = {
    push: function(id, closeFn) {
      this.pop(id);
      uiOverlayStack.push({ id: id, close: closeFn });
    },
    pop: function(id) {
      for (var i = uiOverlayStack.length - 1; i >= 0; i--) {
        if (uiOverlayStack[i].id === id) {
          uiOverlayStack.splice(i, 1);
          return true;
        }
      }
      return false;
    },
    top: function() {
      return uiOverlayStack.length ? uiOverlayStack[uiOverlayStack.length - 1].id : null;
    },
    size: function() {
      return uiOverlayStack.length;
    }
  };

  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    if (uiOverlayStack.length === 0) return; // nothing open — page owns Escape
    var entry = uiOverlayStack.pop();
    e.preventDefault();
    e.stopPropagation();
    try {
      entry.close();
    } catch (err) {
      // A broken closeFn must not wedge the coordinator for other overlays.
      console.error('[DevTool] overlay close failed', entry.id, err);
    }
  }, true);
})();
