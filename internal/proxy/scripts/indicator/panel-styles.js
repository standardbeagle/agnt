// The stylesheets of the panel and of the audit menu.
window.__devtool_part('indicator/panel-styles', [], function() {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var IND_Z = I.IND_Z;
  var IND_MOTION = I.IND_MOTION;
  var getInMount = I.getInMount;
  var styleTarget = I.styleTarget;
  var thread = I.thread;

  // Panel stylesheet: header, tab strip, composer, menus, dock/float/popover
  // chrome, and the resize handle. Lives in the mount root beside the panel.
  // Rules here (not inline cssText) so :hover, :focus-visible and [data-dock]
  // variants work. Colours are var() references (see indicator-styles.js), so
  // a scheme change re-themes these rules without rebuilding them.
  function injectPanelStyles() {
    if (getInMount('__devtool-panel-style')) return;

    var c = TOKENS.colors;
    var KV = (window.__devtoolTokens && window.__devtoolTokens.vars) || { shieldInner: c.border, shieldOuter: 'transparent' };
    var KF = (window.__devtoolTokens && window.__devtoolTokens.font) || { sans: 'system-ui, sans-serif', mono: 'monospace' };
    var tint = 'color-mix(in srgb, ' + c.primary + ' 14%, transparent)';
    var hover = 'color-mix(in srgb, ' + c.text + ' 8%, transparent)';
    var style = document.createElement('style');
    style.id = '__devtool-panel-style';
    style.textContent = [
      '#__devtool-panel { container-type: inline-size; container-name: devtool-panel; }',
      '#__devtool-panel:focus { outline: none; }',
      '#__devtool-panel[data-dock="left"] { border-right: 1px solid ' + c.border + '; }',
      '#__devtool-panel[data-dock="right"] { border-left: 1px solid ' + c.border + '; }',
      '#__devtool-panel[data-dock="left"], #__devtool-panel[data-dock="right"] { border-radius: 0; box-shadow: ' + TOKENS.shadow.md + '; }',
      '#__devtool-panel[data-dock="float"], #__devtool-panel[data-dock="pop"] { border: 1px solid ' + KV.shieldInner + '; border-radius: ' + TOKENS.radius.lg + ';',
      '  box-shadow: 0 0 0 1px ' + KV.shieldOuter + ', 0 24px 56px -12px rgba(0,0,0,0.45), 0 8px 20px -8px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.06); }',
      '#__devtool-panel[data-dock="pop"][data-pop-side="above"] { transform-origin: bottom left; }',
      '#__devtool-panel[data-dock="pop"][data-pop-side="below"] { transform-origin: top left; }',
      '#__devtool-panel[data-dock="pop"] .__devtool-panel-resize { display: none; }',
      // Header: one row — title, tab strip, layout menu, close. The bar
      // (minus its buttons) is the drag handle.
      '.__devtool-panel-header {',
      '  display: flex; align-items: center; gap: 6px; flex: 0 0 auto; position: relative;',
      '  padding: 6px 6px 6px 12px; min-height: 44px; box-sizing: border-box;',
      '  border-bottom: 1px solid ' + c.border + ';',
      '  cursor: grab; user-select: none; touch-action: none;',
      '}',
      '#__devtool-panel[data-dock="float"] .__devtool-panel-header, #__devtool-panel[data-dock="pop"] .__devtool-panel-header { border-radius: ' + TOKENS.radius.lg + ' ' + TOKENS.radius.lg + ' 0 0; }',
      '.__devtool-panel-title { flex: 0 0 auto; display: flex; align-items: center; gap: 7px;',
      '  font-size: 14px; font-weight: 650; letter-spacing: -0.01em; color: ' + c.text + '; white-space: nowrap; margin-right: 4px;',
      '  padding-right: 10px; border-right: 1px solid ' + (KV.hairline || c.border) + '; }',
      '.__devtool-panel-mark { display: inline-flex; color: ' + (KV.accentFg || c.primary) + '; }',
      '.__devtool-panel-mark svg { width: 16px; height: 16px; }',
      '.__devtool-panel-spacer { flex: 1 1 auto; min-width: 0; }',
      '.__devtool-icon-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 30px; height: 30px; padding: 0;',
      '  border: none; border-radius: 7px; background: transparent; color: ' + c.textMuted + '; cursor: pointer; flex: 0 0 auto; font: inherit; font-size: 13px; }',
      '.__devtool-icon-btn:hover { background: ' + hover + '; color: ' + c.text + '; }',
      '.__devtool-icon-btn[aria-pressed="true"], .__devtool-icon-btn[aria-expanded="true"] { background: ' + tint + '; color: ' + c.primary + '; }',
      '.__devtool-icon-btn:focus-visible, .__devtool-tab:focus-visible, .__devtool-tool-btn:focus-visible, .__devtool-send:focus-visible { outline: 2px solid ' + c.primary + '; outline-offset: 1px; }',
      // Header dropdowns (More views, Panel position, Tools).
      '.__devtool-hmenu { position: relative; display: inline-flex; flex: 0 0 auto; }',
      '.__devtool-hmenu-pop { position: absolute; top: calc(100% + 6px); right: 0; z-index: 3; min-width: 168px; padding: 4px;',
      '  display: flex; flex-direction: column; gap: 2px; box-sizing: border-box;',
      '  background: ' + c.surface + '; border: 1px solid ' + c.border + '; border-radius: ' + TOKENS.radius.md + ';',
      '  box-shadow: 0 12px 32px -8px rgba(0,0,0,0.4); cursor: default; }',
      '.__devtool-hmenu-pop[hidden] { display: none; }',
      '.__devtool-tab-more .__devtool-hmenu-pop { left: 0; right: auto; }',
      '.__devtool-hmenu-pop .__devtool-tab, .__devtool-hmenu-pop .__devtool-icon-btn, .__devtool-hmenu-pop .__devtool-tool-btn {',
      '  justify-content: flex-start; width: 100%; height: auto; padding: 7px 10px; border: none; text-align: left; }',
      '.__devtool-layout-menu .__devtool-mode-switch { display: flex; flex-direction: column; gap: 2px; }',
      // Tabs: one compact strip in the header.
      '.__devtool-tab-bar { display: flex; align-items: center; gap: 2px; min-width: 0; flex: 0 1 auto; }',
      '.__devtool-tab { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-width: 0;',
      '  padding: 6px 9px; border: none; border-radius: 7px; background: transparent;',
      '  font-family: inherit; font-size: 13px; font-weight: 550; line-height: 1.2; color: ' + c.textMuted + '; cursor: pointer; white-space: nowrap;',
      '  transition: ' + IND_MOTION.transition('color 0.15s ease, background 0.15s ease') + '; }',
      '.__devtool-tab[hidden] { display: none; }',
      '.__devtool-tab:hover { color: ' + c.text + '; background: ' + hover + '; }',
      '.__devtool-tab[aria-selected="true"] { color: ' + c.text + '; background: ' + tint + '; }',
      '.__devtool-tab svg { flex: 0 0 auto; opacity: 0.7; }',
      // In a short panel the conversation gives up its height first and
      // scrolls on its own. A card that still does not fit scrolls under its
      // bar, so Inspect and Send stay in view.
      '#__devtool-tab-content[data-tab="compose"] { display: flex; flex-direction: column; }',
      '.__devtool-compose { display: flex; flex-direction: column; flex: 0 1 auto; min-height: 0; }',
      '.__devtool-compose > .__devtool-thread { flex: 0 1 auto; min-height: 0; }',
      '.__devtool-compose > #__devtool-card { flex: 0 0 auto; }',
      '.__devtool-compose-bar { position: sticky; bottom: 0; z-index: 1; background: ' + (KV.surfaceInset || c.surface) + '; }',
      // Composer: the message card is the hero; capture actions and Send
      // sit in its bottom bar, the rest behind Tools.
      // Wraps rather than clipping: Send must never be pushed out of view.
      '.__devtool-compose-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; padding: 4px 8px 8px; }',
      '.__devtool-compose-bar .__devtool-tool-btn { width: auto; padding: 5px 7px; gap: 5px; }',
      '.__devtool-compose-bar .__devtool-tool-btn:hover { background: ' + hover + '; color: ' + c.text + '; border-color: transparent; }',
      '.__devtool-compose-bar .__devtool-hmenu-pop { top: auto; bottom: calc(100% + 6px); left: 0; right: auto; min-width: 190px; }',
      '.__devtool-compose-bar .__devtool-hmenu-pop .__devtool-dropdown { width: 100%; }',
      '.__devtool-compose-spacer { flex: 1 1 auto; }',
      '.__devtool-send-hint { font-size: 12px; color: ' + c.textMuted + '; margin-right: 4px; white-space: nowrap; }',
      '@container devtool-panel (max-width: 470px) { .__devtool-send-hint { display: none; } }',
      // A narrow panel (the 440px pop, or a persona chip in the header) cannot
      // fit the title word and three padded tabs: the tabs shrank below their
      // labels and the words ran into each other. Keep the mark, tighten the
      // strip, never shrink a tab below its label, and let the persona chip
      // give way instead (its label ellipsizes; its tooltip keeps the email).
      '@container devtool-panel (max-width: 520px) { .__devtool-panel-title > span:last-child { display: none; }',
      '  .__devtool-panel-title { margin-right: 0; padding-right: 8px; } .__devtool-panel-header { gap: 4px; }',
      '  .__devtool-tab { padding: 6px 5px; font-size: 12px; } }',
      '.__devtool-tab-bar > .__devtool-tab, .__devtool-tab-more > .__devtool-tab { flex-shrink: 0; }',
      '.__devtool-panel-header > .__devtool-persona { min-width: 0; flex: 0 1 auto; }',
      '.__devtool-persona-button { min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }',
      // Tools is icon-only in the bar (its name is its tooltip and label) so
      // the three capture pills and Send share one row.
      '.__devtool-tools-btn span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }',
      '.__devtool-send { margin-left: auto; }',
      '.__devtool-send[aria-disabled="true"] { opacity: 0.45; cursor: default; filter: none; }',
      // Errors tab: Incidents section (agent-loop's incidents()).
      '.__devtool-incidents { margin: 0 0 16px; }',
      '.__devtool-incidents[hidden] { display: none; }',
      '.__devtool-incidents-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }',
      '.__devtool-incidents-title { font: 600 14px/20px ' + KF.sans + '; color: ' + c.text + '; }',
      '.__devtool-incidents-count { font: 450 13px/18px ' + KF.sans + '; color: ' + c.textMuted + '; font-variant-numeric: tabular-nums; }',
      '.__devtool-incident-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }',
      '.__devtool-incident { position: relative; padding: 10px 12px 10px 14px; border-radius: 10px; cursor: pointer; background: ' + (KV.surfaceInset || c.surfaceAlt) + '; border: 1px solid ' + (KV.hairline || c.border) + '; outline: none; }',
      '.__devtool-incident::before { content: ""; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 3px 3px 0; background: ' + (KV.dangerFg || '#dc2626') + '; }',
      '.__devtool-incident[data-tone="warning"]::before { background: ' + (KV.warningFg || '#d97706') + '; }',
      '.__devtool-incident[data-tone="chaos"]::before { background: ' + (KV.chaosFg || '#c026d3') + '; }',
      '.__devtool-incident[data-tone="agent"]::before { background: ' + (KV.agentFg || '#0891b2') + '; }',
      '.__devtool-incident[data-tone="success"]::before { background: ' + (KV.successFg || '#16a34a') + '; }',
      '.__devtool-incident:hover { border-color: ' + (KV.border || c.border) + '; }',
      '.__devtool-incident:focus-visible, .__devtool-incident[data-selected="true"] { border-color: ' + (KV.accentBorder || c.active) + '; box-shadow: 0 0 0 3px ' + (KV.accentBg || 'transparent') + '; }',
      '.__devtool-incident-top { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }',
      '.__devtool-incident-time { margin-left: auto; font: 450 12px/16px ' + KF.sans + '; color: ' + c.textMuted + '; font-variant-numeric: tabular-nums; }',
      '.__devtool-incident-title { font: 600 14px/20px ' + KF.sans + '; color: ' + c.text + '; overflow-wrap: anywhere; }',
      '.__devtool-incident-detail { margin-top: 2px; font: 450 12px/18px ' + KF.mono + '; color: ' + c.textMuted + '; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }',
      '.__devtool-incident-stepper { margin-top: 8px; }',
      '.__devtool-incident-ring { margin-top: 6px; font: 450 12px/16px ' + KF.sans + '; color: ' + c.textMuted + '; }',
      '.__devtool-incident-ring[hidden] { display: none; }',
      '.__devtool-scope { display: flex; align-items: center; gap: 6px; padding: 9px 14px 0; font-size: 12px; line-height: 16px; font-weight: 600; letter-spacing: 0.02em; color: ' + c.textMuted + '; }',
      '.__devtool-scope[hidden] { display: none; }',
      '.__devtool-scope-path { font: 450 12px/16px ' + ((window.__devtoolTokens && window.__devtoolTokens.font.mono) || 'monospace') + '; letter-spacing: 0; color: ' + c.text + '; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }',
      '.__devtool-send:hover { filter: brightness(1.08); }',
      '.__devtool-send:active { transform: translateY(1px); }',
      // Resize handle: inner edge of a docked drawer, corner of a float window.
      '.__devtool-panel-resize { position: absolute; z-index: 1; touch-action: none; }',
      '#__devtool-panel[data-dock="left"] .__devtool-panel-resize { top: 0; bottom: 0; right: -4px; width: 8px; cursor: ew-resize; }',
      '#__devtool-panel[data-dock="right"] .__devtool-panel-resize { top: 0; bottom: 0; left: -4px; width: 8px; cursor: ew-resize; }',
      '#__devtool-panel[data-dock="left"] .__devtool-panel-resize:hover, #__devtool-panel[data-dock="right"] .__devtool-panel-resize:hover {',
      '  background: linear-gradient(to right, transparent 3px, ' + c.primary + ' 3px, ' + c.primary + ' 5px, transparent 5px); }',
      '#__devtool-panel[data-dock="float"] .__devtool-panel-resize { right: 2px; bottom: 2px; width: 14px; height: 14px; cursor: nwse-resize;',
      '  background: linear-gradient(135deg, transparent 50%, ' + c.border + ' 50%, ' + c.border + ' 60%, transparent 60%, transparent 75%, ' + c.border + ' 75%, ' + c.border + ' 85%, transparent 85%); }',
      // Receipt pill beside the bug: same dot language as the thread.
      // Activity capsule: the compact kit stepper in one line; the verified
      // stage gets a success ring.
      '#__devtool-receipt-pill .__devtool-receipt-pill-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }',
      '#__devtool-receipt-pill .agnt-stepper { margin: 0; padding: 0; background: none; border: 0; }',
      '#__devtool-receipt-pill .agnt-stepper .agnt-step { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }',
      '#__devtool-receipt-pill[data-stage="verified"] { border-color: ' + (KV.successBorder || c.success) + ' !important; box-shadow: 0 0 0 1px ' + (KV.success || c.success) + ', 0 0 0 4px ' + (KV.successBg || 'transparent') + ', ' + (KV.elev3 || TOKENS.shadow.lg) + ' !important; }',
      '#__devtool-receipt-pill[data-state="bad"] { border-color: ' + (KV.dangerBorder || c.error) + ' !important; }',
      '#__devtool-receipt-pill:hover { filter: brightness(1.06); }',
      // Drop target shown while a dragged window is over a side edge.
      '.__devtool-snap-hint { position: fixed; top: 0; bottom: 0; display: none; pointer-events: none; z-index: ' + IND_Z.panel + ';',
      '  background: ' + tint + '; border: 2px dashed ' + c.primary + '; box-sizing: border-box; }'
    ].concat(thread.cssRules()).join('\n');
    styleTarget().appendChild(style);
  }

  // Inject CSS rules for the audit mega menu popover's fade/translate
  // transition. The native Popover API ties visibility to the :popover-open
  // pseudo-class and the `display`/`overlay` properties — both of which are
  // discrete (not animatable) by default, so the menu would pop in/out
  // instantly without the transition rules below. `allow-discrete` opts into
  // animating the discrete transitions, and `@starting-style` provides the
  // "from" state for the initial open so the fade-in actually happens
  // instead of starting at the "to" state.
  //
  // The `[popover]#__devtool-audit-menu` selector works even when the menu
  // is inside a shadow root because both the `popover` attribute and the id
  // are on the same element; the selector does not cross the shadow
  // boundary, it only matches inside the styleTarget() tree.
  function injectAuditMenuStyles() {
    if (getInMount('__devtool-audit-menu-style')) return;
    // Feature gate: no-op for browsers without popover support so the
    // rules don't leak onto legacy-path elements that toggle visibility
    // via inline cssText.
    if (!(typeof HTMLElement !== 'undefined' && 'popover' in HTMLElement.prototype)) return;

    // Progressive enhancement: CSS Anchor Positioning API.
    // When supported (Chrome 125+, Edge 125+), the browser places the
    // popover directly relative to the audit button without any JS
    // layout reads — no rAF dance, no resize listener, no upper-left
    // corner flash on first open. The `position-try-fallbacks` value
    // makes the browser flip block/inline direction automatically if
    // there's not enough room in the preferred slot.
    //
    // Feature detection uses CSS.supports() which returns true only on
    // engines that have shipped the property, so legacy browsers receive
    // no anchor rules at all and keep the JS fallback path.
    var supportsAnchor =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('anchor-name: --x') &&
      CSS.supports('position-anchor: --x');

    var rules = [
      '[popover]#__devtool-audit-menu {',
      '  opacity: 0;',
      '  transform: translateY(4px);',
      '  pointer-events: none;',
      '  transition: opacity 0.15s ease, transform 0.15s ease, overlay 0.15s allow-discrete, display 0.15s allow-discrete;',
      '}',
      '[popover]#__devtool-audit-menu:popover-open {',
      '  opacity: 1;',
      '  transform: translateY(0);',
      '  pointer-events: auto;',
      '}',
      '@starting-style {',
      '  [popover]#__devtool-audit-menu:popover-open {',
      '    opacity: 0;',
      '    transform: translateY(4px);',
      '  }',
      '}'
    ];

    if (supportsAnchor) {
      // Modern path: declare the anchor on the button, anchor the menu
      // to the button's bottom-left, and let the browser flip sides if
      // the preferred slot overflows the viewport. No JS positioning.
      //
      // The explicit `top`/`left` here override the empty-string auto
      // values that would otherwise leave the popover at the containing
      // block origin (viewport 0,0) — that was the upper-left-corner
      // bug on the pre-anchor rAF path.
      rules.push('#__devtool-audit-btn {');
      rules.push('  anchor-name: --devtool-audit-anchor;');
      rules.push('}');
      // position-area makes the menu's containing block the free space on
      // that side of the button, so max-height: 100% caps the menu to the
      // room actually there; most-block-size picks whichever side (below
      // or above, either inline direction) has the most room. Without the
      // cap a tall menu under a low button (a wrapped composer bar at
      // 150% zoom) overflowed both the preferred and the flipped slot.
      var supportsArea = CSS.supports('position-area: block-end span-inline-end');
      if (!supportsArea) {
        // Anchor positioning without position-area (Chrome 125-128): the
        // older anchor() placement with the inline/block flips.
        rules.push('[popover]#__devtool-audit-menu {');
        rules.push('  position-anchor: --devtool-audit-anchor;');
        rules.push('  top: anchor(bottom);');
        rules.push('  left: anchor(left);');
        rules.push('  position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;');
        rules.push('  max-height: calc(100vh - 16px);');
        rules.push('  box-sizing: border-box;');
        rules.push('  overflow-y: auto;');
        rules.push('}');
      } else {
      rules.push('[popover]#__devtool-audit-menu {');
      rules.push('  position-anchor: --devtool-audit-anchor;');
      rules.push('  position-area: block-end span-inline-end;');
      rules.push('  position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;');
      rules.push('  position-try-order: most-block-size;');
      rules.push('  max-height: 100%;');
      // The cap includes the border and padding, or they spill past it.
      rules.push('  box-sizing: border-box;');
      rules.push('  overflow-y: auto;');
      rules.push('  margin: 0;');
      rules.push('}');
      }
    }

    var style = document.createElement('style');
    style.id = '__devtool-audit-menu-style';
    style.textContent = rules.join('\n');
    styleTarget().appendChild(style);
  }

  return {
    injectPanelStyles: injectPanelStyles,
    injectAuditMenuStyles: injectAuditMenuStyles
  };
});
