// agnt UI kit: the shared primitives every injected surface builds from, the
// agent activity bus, and the agent spotlight.
//
// Loads right after ui-tokens + shadow-root and before every consumer (toast,
// sketch, design, indicator, agent-loop, responsive-mode). Shared role: it
// ships in the chrome shell and in every content frame, because the spotlight
// has to draw in the frame that owns the element. Vanilla DOM, no framework.
//
//   window.__devtoolKit       primitives, layout contract, spotlight
//   window.__devtool_activity agent lifecycle pub/sub (see "Activity bus")
//
// Primitives return plain elements (button, chip, icon, kbd) or a small
// controller with an `el` (statusRow, stepper, modeShell, collapse). All of
// them are styled by ONE stylesheet (kit.css()) adopted into the agnt shadow
// root at load; a module that mounts in another root calls kit.adopt(root).
// Every colour comes from __devtoolTokens.vars, so the kit follows the host
// page's light/dark scheme live, and every transition from the motion tokens,
// so prefers-reduced-motion turns motion off.
//
// Truthfulness: the activity bus publishes only from frames the page actually
// received (execute, tool_event, panel_ack, toast, activity, agent_loop) plus
// a short list of surface events that are themselves observations (a message
// the user sent, a re-measure that passed). The stepper advances only on bus
// events or explicit set() calls, never on a timer. Full reference:
// site/docs/api/frontend/ui-kit.md.
(function() {
  'use strict';

  if (window.__devtoolKit) return;

  var T = window.__devtoolTokens;
  if (!T) {
    // ui-tokens loads first in every bundle; without it there is no kit.
    console.error('[DevTool] ui-kit: __devtoolTokens missing; kit not installed');
    return;
  }
  var V = T.vars;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  // ---------------------------------------------------------------------------
  // Icons: one outline family. 24px grid, 1.75 stroke, round caps and joins,
  // currentColor; rendered at 16px in controls and 20px in docks.
  // ---------------------------------------------------------------------------
  var ICONS = {
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    more: '<circle cx="5" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="19" cy="12" r="1.25" fill="currentColor"/>',
    grip: '<circle cx="9" cy="6" r="1.25" fill="currentColor"/><circle cx="15" cy="6" r="1.25" fill="currentColor"/><circle cx="9" cy="12" r="1.25" fill="currentColor"/><circle cx="15" cy="12" r="1.25" fill="currentColor"/><circle cx="9" cy="18" r="1.25" fill="currentColor"/><circle cx="15" cy="18" r="1.25" fill="currentColor"/>',
    pointer: '<path d="M5 3.5 18.5 10l-5.75 1.75L10.5 18z"/><path d="m13 13 5 5"/>',
    target: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    square: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
    circle: '<circle cx="12" cy="12" r="8"/>',
    arrow: '<path d="M7 17 17 7M8 7h9v9"/>',
    type: '<path d="M4 7V5h16v2M12 5v14M9 19h6"/>',
    eraser: '<path d="m7 21-4.3-4.3a1 1 0 0 1 0-1.4l9.6-9.6a1 1 0 0 1 1.4 0l5.6 5.6a1 1 0 0 1 0 1.4L13 19"/><path d="M22 21H7M5 11l9 9"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/>',
    send: '<path d="M22 2 11 13"/><path d="m22 2-7 20-4-9-9-4z"/>',
    paperclip: '<path d="m21.4 11-8.8 8.8a5 5 0 0 1-7.1-7.1l8.8-8.8a3.3 3.3 0 0 1 4.7 4.7l-8.8 8.8a1.7 1.7 0 0 1-2.4-2.4l8.1-8.1"/>',
    palette: '<path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4 4h-2a2 2 0 0 0-1.5 3.3A1.6 1.6 0 0 1 12 22z"/><circle cx="7.5" cy="10.5" r="1" fill="currentColor"/><circle cx="12" cy="7" r="1" fill="currentColor"/><circle cx="16.5" cy="10.5" r="1" fill="currentColor"/>',
    devices: '<rect x="2" y="4" width="14" height="11" rx="1.5"/><path d="M6 19h6M9 15v4"/><rect x="17" y="8" width="5" height="12" rx="1"/>',
    ruler: '<path d="M21.3 8.7 8.7 21.3a1 1 0 0 1-1.4 0l-4.6-4.6a1 1 0 0 1 0-1.4L15.3 2.7a1 1 0 0 1 1.4 0l4.6 4.6a1 1 0 0 1 0 1.4z"/><path d="m7.5 10.5 2 2M10.5 7.5l2 2M13.5 4.5l2 2M4.5 13.5l2 2"/>',
    agent: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 13v2M15 13v2"/><circle cx="12" cy="3" r="1" fill="currentColor"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    alertCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
    play: '<path d="M7 4v16l13-8z"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="1.5"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
    message: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 12 10 5 10-5M2 17l10 5 10-5"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>'
  };

  function iconSvg(name, size) {
    var inner = ICONS[name];
    if (!inner) return '';
    var px = size || 16;
    return '<svg class="agnt-icon" data-icon="' + name + '" xmlns="' + SVG_NS + '" width="' + px + '" height="' + px +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"' +
      ' stroke-linejoin="round" aria-hidden="true" focusable="false">' + inner + '</svg>';
  }

  function icon(name, size) {
    var markup = iconSvg(name, size);
    if (!markup) {
      console.warn('[DevTool] ui-kit: unknown icon "' + name + '"');
      return document.createElement('span');
    }
    var holder = document.createElement('span');
    holder.innerHTML = markup; // static markup from ICONS only, never caller text
    return holder.firstChild;
  }

  // ---------------------------------------------------------------------------
  // Stylesheet
  // ---------------------------------------------------------------------------
  var TONES = ['accent', 'success', 'warning', 'danger', 'info', 'agent', 'chaos'];

  function tv(name, fallback) {
    // Motion custom property with its token fallback.
    return 'var(--agnt-' + name + ', ' + fallback + ')';
  }
  var DUR = {
    fast: tv('dur-fast', T.dur.fast + 'ms'),
    base: tv('dur-base', T.dur.base + 'ms'),
    slow: tv('dur-slow', T.dur.slow + 'ms'),
    deliberate: tv('dur-deliberate', T.dur.deliberate + 'ms')
  };
  var EASE = {
    standard: tv('ease-standard', T.ease.standard),
    emphasized: tv('ease-emphasized', T.ease.emphasized),
    exit: tv('ease-exit', T.ease.exit)
  };

  function toneVar(tone, part) {
    return V[tone + part] || V['accent' + part];
  }

  function css() {
    var r = [];
    var focus = 'outline: 2px solid ' + V.focus + '; outline-offset: 2px;';
    r.push('.agnt-icon { display: inline-block; flex-shrink: 0; vertical-align: middle; }');
    // Buttons
    r.push('.agnt-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px;' +
      ' height: ' + T.control.md + 'px; padding: 0 12px; border-radius: ' + T.radius.sm + '; border: 1px solid transparent;' +
      ' ' + T.typeCss('control') + ' white-space: nowrap; cursor: pointer; user-select: none; text-decoration: none;' +
      ' transition: background-color ' + DUR.fast + ' ' + EASE.standard + ', border-color ' + DUR.fast + ' ' + EASE.standard +
      ', color ' + DUR.fast + ' ' + EASE.standard + ', transform ' + DUR.fast + ' ' + EASE.standard + '; margin: 0; }');
    r.push('.agnt-btn:focus-visible { ' + focus + ' }');
    r.push('.agnt-btn:active:not([disabled]) { transform: scale(0.98); }');
    r.push('.agnt-btn[disabled] { opacity: 0.5; cursor: default; }');
    r.push('.agnt-btn[data-variant="primary"] { background: ' + V.primarySolid + '; color: ' + V.onPrimary + '; }');
    r.push('.agnt-btn[data-variant="primary"]:hover:not([disabled]) { background: ' + V.primarySolidHover + '; }');
    r.push('.agnt-btn[data-variant="secondary"] { background: ' + V.chipBg + '; color: ' + V.text + '; border-color: ' + V.border + '; }');
    r.push('.agnt-btn[data-variant="secondary"]:hover:not([disabled]) { background: ' + V.activeBg + '; }');
    r.push('.agnt-btn[data-variant="ghost"] { background: transparent; color: ' + V.textSecondary + '; }');
    r.push('.agnt-btn[data-variant="ghost"]:hover:not([disabled]) { background: ' + V.hoverBg + '; color: ' + V.text + '; }');
    r.push('.agnt-btn[data-variant="ghost"][aria-pressed="true"] { background: ' + V.selectedBg + '; border-color: ' + V.selectedBorder + '; color: ' + V.textStrong + '; }');
    r.push('.agnt-btn[data-variant="danger"] { background: ' + V.dangerSolid + '; color: ' + V.onPrimary + '; }');
    r.push('.agnt-btn[data-size="sm"] { height: ' + T.control.sm + 'px; padding: 0 8px; }');
    r.push('.agnt-btn[data-size="lg"] { height: ' + T.control.lg + 'px; padding: 0 14px; }');
    r.push('.agnt-btn[data-icon-only] { padding: 0; width: ' + T.control.md + 'px; }');
    r.push('.agnt-btn[data-icon-only][data-size="sm"] { width: ' + T.control.sm + 'px; }');
    r.push('.agnt-btn[data-icon-only][data-size="lg"] { width: ' + T.control.lg + 'px; }');
    r.push('@media (pointer: coarse) { .agnt-btn { min-height: ' + T.control.coarse + 'px; } .agnt-btn[data-icon-only] { min-width: ' + T.control.coarse + 'px; } }');
    r.push('.agnt-btn .agnt-kbd-group { margin-left: 2px; }');
    // Chips
    r.push('.agnt-chip { box-sizing: border-box; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px;' +
      ' border-radius: ' + T.radius.pill + '; background: ' + V.chipBg + '; color: ' + V.textSecondary + '; border: 1px solid transparent;' +
      ' font-family: ' + T.font.sans + '; font-size: 12px; line-height: 16px; font-weight: 500; font-variant-numeric: tabular-nums;' +
      ' white-space: nowrap; max-width: 100%; }');
    r.push('.agnt-chip[data-mono] { font-family: ' + T.font.mono + '; }');
    r.push('.agnt-chip-label { overflow: hidden; text-overflow: ellipsis; }');
    r.push('.agnt-chip-remove { all: unset; display: inline-flex; cursor: pointer; border-radius: 4px; margin-right: -4px; opacity: 0.7; }');
    r.push('.agnt-chip-remove:hover { opacity: 1; } .agnt-chip-remove:focus-visible { ' + focus + ' }');
    TONES.forEach(function(t) {
      r.push('.agnt-chip[data-tone="' + t + '"] { background: ' + toneVar(t, 'Bg') + '; color: ' + toneVar(t, 'Fg') +
        '; border-color: ' + toneVar(t, 'Border') + '; }');
    });
    // Kbd
    r.push('.agnt-kbd-group { display: inline-flex; align-items: center; gap: 2px; }');
    r.push('.agnt-kbd { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; min-width: 18px;' +
      ' height: 18px; padding: 0 4px; border-radius: 4px; background: ' + V.chipBg + '; border: 1px solid ' + V.hairline + ';' +
      ' box-shadow: inset 0 -1px 0 ' + V.shieldInner + '; color: ' + V.textSecondary + '; font-family: ' + T.font.mono + ';' +
      ' font-size: 12px; line-height: 16px; font-weight: 500; }');
    r.push('.agnt-btn[data-variant="primary"] .agnt-kbd { background: rgba(255, 255, 255, 0.16); border-color: rgba(255, 255, 255, 0.24); color: ' + V.onPrimary + '; box-shadow: none; }');
    // Status row
    r.push('.agnt-status { box-sizing: border-box; display: flex; align-items: flex-start; gap: 8px; min-height: ' + T.control.md + 'px; padding: 4px 0; color: ' + V.text + '; }');
    r.push('.agnt-status-icon { display: inline-flex; padding-top: 2px; color: ' + V.textMuted + '; }');
    TONES.forEach(function(t) { r.push('.agnt-status[data-tone="' + t + '"] .agnt-status-icon { color: ' + toneVar(t, 'Fg') + '; }'); });
    r.push('.agnt-status-body { flex: 1 1 auto; min-width: 0; }');
    // The sentence wraps; it is never clipped (the verb is the point).
    r.push('.agnt-status-text { ' + T.typeCss('control') + ' color: ' + V.text + '; white-space: normal; overflow-wrap: anywhere; }');
    r.push('.agnt-status-detail { ' + T.typeCss('meta') + ' color: ' + V.textMuted + '; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }');
    r.push('.agnt-status-action { flex-shrink: 0; }');
    // Stepper
    r.push('.agnt-stepper { box-sizing: border-box; display: flex; flex-direction: column; gap: 4px; color: ' + V.text + '; }');
    r.push('.agnt-rail { display: flex; align-items: center; gap: 6px; margin: 0; padding: 0; list-style: none; flex-wrap: wrap; }');
    r.push('.agnt-step { display: inline-flex; align-items: center; gap: 6px; ' + T.typeCss('meta') + ' font-weight: 500; color: ' + V.textMuted + '; white-space: nowrap; }');
    r.push('.agnt-step-dot { box-sizing: border-box; width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid ' + V.textMuted + '; flex-shrink: 0; }');
    r.push('.agnt-step[data-state="done"] { color: ' + V.text + '; }');
    r.push('.agnt-step[data-state="done"] .agnt-step-dot { background: ' + V.success + '; border-color: ' + V.success + '; }');
    r.push('.agnt-step[data-state="live"] { color: ' + V.textStrong + '; }');
    r.push('.agnt-step[data-state="live"] .agnt-step-dot { background: ' + V.agent + '; border-color: ' + V.agent + '; animation: agnt-pulse 1.2s ' + EASE.standard + ' infinite; }');
    r.push('.agnt-step[data-state="current"] { color: ' + V.textStrong + '; }');
    r.push('.agnt-step[data-state="current"] .agnt-step-dot { background: ' + V.accent + '; border-color: ' + V.accent + '; }');
    r.push('.agnt-step[data-state="held"] { color: ' + V.warningFg + '; } .agnt-step[data-state="held"] .agnt-step-dot { background: ' + V.warning + '; border-color: ' + V.warning + '; }');
    r.push('.agnt-step[data-state="bad"] { color: ' + V.dangerFg + '; } .agnt-step[data-state="bad"] .agnt-step-dot { background: ' + V.danger + '; border-color: ' + V.danger + '; }');
    r.push('.agnt-step[data-state="verified"] { color: ' + V.successFg + '; }');
    r.push('.agnt-step-link { width: 12px; height: 1px; background: ' + V.border + '; flex-shrink: 0; }');
    r.push('.agnt-step-link[data-state="done"] { background: ' + V.success + '; }');
    r.push('.agnt-step-detail { ' + T.typeCss('meta') + ' color: ' + V.textSecondary + '; overflow-wrap: anywhere; }');
    r.push('.agnt-stepper[data-compact] .agnt-step { white-space: normal; }');
    r.push('.agnt-measure { ' + T.typeCss('display') + ' color: ' + V.successFg + '; }');
    r.push('.agnt-check { color: ' + V.successFg + '; }');
    r.push('.agnt-check path { stroke-dasharray: 24; stroke-dashoffset: 0; animation: agnt-draw ' + DUR.deliberate + ' ' + EASE.emphasized + ' both; }');
    // Mode shell
    r.push('.agnt-shell { box-sizing: border-box; position: fixed; left: 50%; top: 16px; transform: translateX(-50%); z-index: ' + T.z.panel + ';' +
      ' display: flex; align-items: center; gap: 8px; min-height: 44px; max-width: calc(100vw - 32px); padding: 6px 8px;' +
      ' border-radius: ' + T.radius.lg + '; ' + T.material('floating') + ' font-family: ' + T.font.sans + ';' +
      ' animation: agnt-enter ' + DUR.slow + ' ' + EASE.emphasized + ' both; pointer-events: auto; }');
    r.push('.agnt-shell[data-dragging] { transition: none; animation: none; }');
    r.push('.agnt-shell-grip { display: inline-flex; align-items: center; color: ' + V.textMuted + '; cursor: grab; padding: 4px 0; touch-action: none; }');
    r.push('.agnt-shell-mode { display: inline-flex; align-items: center; gap: 6px; padding: 0 8px 0 2px; ' + T.typeCss('control') + ' font-weight: 600; color: ' + V.textStrong + '; white-space: nowrap; }');
    r.push('.agnt-shell-mode .agnt-icon { color: ' + V.accent + '; }');
    r.push('.agnt-shell-sep { width: 1px; align-self: stretch; margin: 4px 0; background: ' + V.hairline + '; flex-shrink: 0; }');
    r.push('.agnt-shell-tools { position: relative; display: flex; align-items: center; gap: 4px; flex: 1 1 auto; min-width: 0; }');
    r.push('.agnt-shell-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }');
    // Wraps instead of covering its own buttons when text needs more room.
    // Its left edge is at 50%, so an automatic width would stop at half the window.
    r.push('.agnt-shell[data-wrap] { flex-wrap: wrap; width: max-content; }');
    r.push('.agnt-shell[data-wrap] .agnt-shell-tools { flex-wrap: wrap; }');
    r.push('.agnt-shell[data-wrap] .agnt-shell-actions { margin-left: auto; }');
    r.push('.agnt-hint { box-sizing: border-box; position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: ' + T.z.panel + ';' +
      ' display: inline-flex; align-items: center; gap: 12px; padding: 6px 12px; border-radius: ' + T.radius.pill + '; ' + T.material('floating') +
      ' ' + T.typeCss('meta') + ' color: ' + V.textSecondary + '; pointer-events: none; white-space: nowrap; max-width: calc(100vw - 32px);' +
      ' animation: agnt-enter ' + DUR.base + ' ' + EASE.emphasized + ' both; }');
    r.push('.agnt-hint-item { display: inline-flex; align-items: center; gap: 6px; }');
    r.push('.agnt-mode-frame { position: fixed; inset: 0; pointer-events: none; z-index: ' + T.z.overlay + '; box-shadow: inset 0 0 0 2px ' + V.accent + '; }');
    // Menus (collapse popover)
    r.push('.agnt-menu { box-sizing: border-box; position: absolute; top: calc(100% + 8px); right: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 4px;' +
      ' padding: 6px; border-radius: ' + T.radius.md + '; ' + T.material('raised') + ' max-width: min(320px, calc(100vw - 32px)); }');
    r.push('.agnt-menu[hidden] { display: none; }');
    // Spotlight
    r.push('.agnt-spot { box-sizing: border-box; position: fixed; pointer-events: none; z-index: ' + T.z.annotation + '; border: 2px solid ' + V.agentFg + ';' +
      ' border-radius: 8px; animation: agnt-spot-in ' + DUR.base + ' ' + EASE.emphasized + ' both;' +
      ' transition: left ' + DUR.base + ' ' + EASE.standard + ', top ' + DUR.base + ' ' + EASE.standard + ', width ' + DUR.base + ' ' + EASE.standard + ', height ' + DUR.base + ' ' + EASE.standard + ', opacity ' + DUR.fast + ' ' + EASE.exit + '; }');
    r.push('.agnt-spot[data-leaving] { opacity: 0; }');
    r.push('.agnt-spot-tag { position: absolute; left: -2px; bottom: calc(100% + 6px); display: inline-flex; align-items: center; gap: 6px; max-width: 360px;' +
      ' padding: 4px 8px; border-radius: 6px; ' + T.typeCss('control') + ' font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' +
      ' box-shadow: 0 0 0 1px ' + V.shieldOuter + ', ' + V.elev2 + '; }');
    r.push('.agnt-spot[data-tag-below] .agnt-spot-tag { bottom: auto; top: calc(100% + 6px); }');
    r.push('.agnt-spot[data-tag-end] .agnt-spot-tag { left: auto; right: -2px; }');
    ['agent', 'success', 'warning', 'danger', 'accent'].forEach(function(t) {
      r.push('.agnt-spot[data-tone="' + t + '"] { border-color: ' + toneVar(t, 'Fg') + '; box-shadow: 0 0 0 1px ' + V.shieldOuter + ', 0 0 0 5px ' + toneVar(t, 'Bg') + ', inset 0 0 0 1px ' + V.shieldOuter + '; }');
      r.push('.agnt-spot[data-tone="' + t + '"] .agnt-spot-tag { background: ' + toneVar(t, 'Fg') + '; color: ' + V.onTone + '; }');
    });
    // Utility
    r.push('.agnt-num { font-variant-numeric: tabular-nums; }');
    r.push('.agnt-mono { font-family: ' + T.font.mono + '; }');
    // Motion
    r.push('@keyframes agnt-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }');
    r.push('@keyframes agnt-draw { from { stroke-dashoffset: 24; } to { stroke-dashoffset: 0; } }');
    r.push('@keyframes agnt-enter { from { opacity: 0; translate: 0 6px; } to { opacity: 1; translate: 0 0; } }');
    r.push('@keyframes agnt-spot-in { from { opacity: 0; scale: 1.04; } to { opacity: 1; scale: 1; } }');
    var still = '.agnt-btn, .agnt-step-dot, .agnt-check path, .agnt-shell, .agnt-hint, .agnt-spot { animation: none !important; transition: none !important; }';
    r.push('@media (prefers-reduced-motion: reduce) { ' + still + ' }');
    r.push(':host([data-agnt-motion="reduce"]) ' + still.split(', ').join(', :host([data-agnt-motion="reduce"]) '));
    return r.join('\n');
  }

  var STYLE_ID = '__devtool-kit-styles';
  // adopt(root): put the kit stylesheet into a ShadowRoot or Document once.
  function adopt(root) {
    var target = root || defaultRoot();
    if (!target) return false;
    var container = target.nodeType === 9 ? (target.head || target.documentElement) : target;
    if (!container || !container.querySelector) return false;
    if (container.querySelector('#' + STYLE_ID)) return true;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css();
    container.insertBefore(style, container.firstChild);
    return true;
  }

  function defaultRoot() {
    var m = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : null;
    if (!m) return null;
    // Fallback mount (no shadow DOM) is document.body: styles go in <head>.
    return m.nodeType === 11 ? m : document;
  }

  function mountRoot() {
    return window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : (document.body || document.documentElement);
  }

  // ---------------------------------------------------------------------------
  // Keyboard hints
  // ---------------------------------------------------------------------------
  function isMac() {
    var nav = window.navigator || {};
    return /Mac|iPhone|iPad|iPod/i.test(nav.platform || nav.userAgent || '');
  }
  var KEY_MAC = { mod: '⌘', shift: '⇧', alt: '⌥', option: '⌥', ctrl: '⌃', enter: '↵', return: '↵' };
  var KEY_ANY = { mod: 'Ctrl', shift: 'Shift', alt: 'Alt', option: 'Alt', ctrl: 'Ctrl', enter: 'Enter', return: 'Enter',
    escape: 'Esc', esc: 'Esc', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→',
    backspace: '⌫', delete: 'Del', tab: 'Tab', space: 'Space' };

  // keyLabels('Mod+Enter') -> ['⌘', '↵'] on macOS, ['Ctrl', 'Enter'] elsewhere.
  function keyLabels(combo) {
    var mac = isMac();
    return String(combo || '').split('+').filter(Boolean).map(function(k) {
      var low = k.trim().toLowerCase();
      if (mac && KEY_MAC[low]) return KEY_MAC[low];
      if (KEY_ANY[low]) return KEY_ANY[low];
      return k.trim().length === 1 ? k.trim().toUpperCase() : k.trim();
    });
  }

  function kbd(combo) {
    var group = document.createElement('span');
    group.className = 'agnt-kbd-group';
    var labels = keyLabels(combo);
    group.setAttribute('data-keys', String(combo || ''));
    group.setAttribute('aria-label', labels.join(' '));
    labels.forEach(function(l) {
      var k = document.createElement('kbd');
      k.className = 'agnt-kbd';
      k.textContent = l;
      group.appendChild(k);
    });
    return group;
  }

  // ---------------------------------------------------------------------------
  // Button / chip / status row
  // ---------------------------------------------------------------------------
  var VARIANTS = { primary: 1, secondary: 1, ghost: 1, danger: 1 };

  // button({ label, variant, size, icon, iconOnly, kbd, title, onClick,
  //          disabled, pressed, type }) -> <button class="agnt-btn">
  function button(o) {
    o = o || {};
    var b = document.createElement('button');
    b.type = o.type || 'button';
    b.className = 'agnt-btn';
    b.setAttribute('data-variant', VARIANTS[o.variant] ? o.variant : 'secondary');
    if (o.size === 'sm' || o.size === 'lg') b.setAttribute('data-size', o.size);
    var label = o.label == null ? '' : String(o.label);
    if (o.icon) b.appendChild(icon(o.icon, o.iconSize || 16));
    if (o.iconOnly) {
      b.setAttribute('data-icon-only', '');
      if (!label) console.warn('[DevTool] ui-kit: icon-only button needs a label for its accessible name');
      b.setAttribute('aria-label', label);
      b.title = o.title || (label + (o.kbd ? ' (' + keyLabels(o.kbd).join('+') + ')' : ''));
    } else {
      var span = document.createElement('span');
      span.className = 'agnt-btn-label';
      span.textContent = label;
      b.appendChild(span);
      if (o.title) b.title = o.title;
      if (o.kbd) b.appendChild(kbd(o.kbd)).setAttribute('aria-hidden', 'true');
    }
    if (o.kbd) b.setAttribute('aria-keyshortcuts', String(o.kbd).replace(/\bMod\b/, isMac() ? 'Meta' : 'Control'));
    if (o.pressed !== undefined) b.setAttribute('aria-pressed', o.pressed ? 'true' : 'false');
    if (o.disabled) b.disabled = true;
    if (typeof o.onClick === 'function') b.addEventListener('click', o.onClick);
    return b;
  }

  // chip({ label, tone, icon, mono, title, onRemove }) -> <span class="agnt-chip">
  function chip(o) {
    o = typeof o === 'string' ? { label: o } : (o || {});
    var c = document.createElement('span');
    c.className = 'agnt-chip';
    if (TONES.indexOf(o.tone) !== -1) c.setAttribute('data-tone', o.tone);
    if (o.mono) c.setAttribute('data-mono', '');
    if (o.icon) c.appendChild(icon(o.icon, 12));
    var l = document.createElement('span');
    l.className = 'agnt-chip-label';
    l.textContent = o.label == null ? '' : String(o.label);
    c.appendChild(l);
    c.title = o.title || l.textContent;
    if (typeof o.onRemove === 'function') {
      var x = document.createElement('button');
      x.type = 'button';
      x.className = 'agnt-chip-remove';
      x.setAttribute('aria-label', 'Remove ' + l.textContent);
      x.appendChild(icon('x', 12));
      x.addEventListener('click', function(e) { e.stopPropagation(); o.onRemove(c); });
      c.appendChild(x);
    }
    return c;
  }

  var TONE_ICON = { success: 'checkCircle', warning: 'alert', danger: 'alertCircle', info: 'info', agent: 'agent', chaos: 'bolt', accent: 'info' };

  // statusRow({ tone, icon, text, detail, action: { label, onClick, variant } })
  //   -> { el, update(partial) }
  // One whole sentence plus an optional action. The sentence wraps and is
  // never truncated; only the detail line clamps to two lines.
  function statusRow(o) {
    var el = document.createElement('div');
    el.className = 'agnt-status';
    el.setAttribute('role', 'status');
    var iconWrap = document.createElement('span');
    iconWrap.className = 'agnt-status-icon';
    var body = document.createElement('div');
    body.className = 'agnt-status-body';
    var text = document.createElement('div');
    text.className = 'agnt-status-text';
    var detail = document.createElement('div');
    detail.className = 'agnt-status-detail';
    body.appendChild(text);
    body.appendChild(detail);
    var actionWrap = document.createElement('div');
    actionWrap.className = 'agnt-status-action';
    el.appendChild(iconWrap);
    el.appendChild(body);
    el.appendChild(actionWrap);
    var cur = {};
    function update(p) {
      cur = Object.assign({}, cur, p || {});
      if (TONES.indexOf(cur.tone) !== -1) el.setAttribute('data-tone', cur.tone);
      else el.removeAttribute('data-tone');
      iconWrap.textContent = '';
      var ic = cur.icon || TONE_ICON[cur.tone];
      if (ic) iconWrap.appendChild(icon(ic, 16));
      iconWrap.hidden = !ic;
      text.textContent = cur.text == null ? '' : String(cur.text);
      detail.textContent = cur.detail == null ? '' : String(cur.detail);
      detail.hidden = !cur.detail;
      if (cur.detail) detail.title = String(cur.detail);
      actionWrap.textContent = '';
      if (cur.action && cur.action.label) {
        actionWrap.appendChild(button({ label: cur.action.label, variant: cur.action.variant || 'secondary', size: 'sm',
          icon: cur.action.icon, onClick: cur.action.onClick }));
      }
      actionWrap.hidden = !(cur.action && cur.action.label);
    }
    update(o);
    return { el: el, update: update };
  }

  // ---------------------------------------------------------------------------
  // Activity bus
  // ---------------------------------------------------------------------------
  // Kinds derived by the kit from frames this page received. Reserved: a
  // surface cannot publish them, so no module can fake agent progress.
  var DERIVED = {
    'message.ack': 'panel_ack frame: the proxy routed a panel message (ref = client_id)',
    'message.read': 'panel_read frame: a proxylog read returned these panel messages (refs = client_ids)',
    'agent.exec': 'execute frame: the agent ran code in a page (proxy exec)',
    'agent.exec.done': 'exec_done frame: the page answered an agent exec and the agent got it',
    'agent.tool': 'tool_event frame: the agent called a tool (call/done/error)',
    'agent.reply': 'toast frame: the agent replied (channel_reply / proxy toast)',
    'agent.presence': 'activity frame: the agent terminal went active/idle',
    'incident.sent': 'agent_loop frame kind=incident: the pipeline routed an incident',
    'incident.pulled': 'agent_loop frame kind=pulled: the agent read incidents'
  };
  // Kinds a surface publishes because it observed them itself.
  var SURFACE = {
    'message.sent': 'the user sent something to the agent (ref = client_id)',
    'check.verified': 'a fresh re-measure on this page passed (ref, measure)',
    'check.failed': 'a fresh re-measure on this page still fails (ref, measure)',
    'incident.verified': 'the page observed the failed operation succeed (ref = fingerprint)'
  };
  var HISTORY_MAX = 50;
  var history = [];
  var subs = [];
  var seq = 0;

  // Frame role through the frames.js adapter only (never re-derived here).
  function frameRole() {
    var c = window.__devtool_context;
    if (c && c.role) return c.role;
    return window.__devtool_role === 'chrome' ? 'chrome' : 'content';
  }

  function emit(kind, detail) {
    var ev = Object.assign({}, detail || {}, { kind: kind, ts: Date.now(), seq: ++seq, frame: frameRole() });
    history.push(ev);
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
    subs.slice().forEach(function(s) {
      if (s.kind === '*' || s.kind === kind || (s.prefix && kind.indexOf(s.prefix) === 0)) {
        try { s.fn(ev); } catch (e) { console.error('[DevTool] activity subscriber failed', kind, e); }
      }
    });
    try {
      document.dispatchEvent(new CustomEvent('devtool:activity', { detail: ev }));
    } catch (e) { /* CustomEvent unavailable */ }
    return ev;
  }

  var activity = {
    // on('agent.exec' | 'agent.*' | '*', fn) -> unsubscribe
    on: function(kind, fn) {
      if (typeof fn !== 'function') return function() {};
      var k = String(kind || '*');
      var s = { kind: k, fn: fn, prefix: /\.\*$/.test(k) ? k.slice(0, -1) : '' };
      subs.push(s);
      return function() {
        var i = subs.indexOf(s);
        if (i !== -1) subs.splice(i, 1);
      };
    },
    // publish(kind, detail): surface observations only (see SURFACE).
    publish: function(kind, detail) {
      if (DERIVED[kind]) {
        console.warn('[DevTool] activity: "' + kind + '" is derived from proxy frames and cannot be published');
        return null;
      }
      if (!SURFACE[kind]) {
        console.warn('[DevTool] activity: unknown kind "' + kind + '"');
        return null;
      }
      return emit(kind, detail);
    },
    last: function(kind) {
      for (var i = history.length - 1; i >= 0; i--) {
        if (!kind || history[i].kind === kind) return history[i];
      }
      return null;
    },
    history: function() { return history.slice(); },
    kinds: function() { return { derived: Object.keys(DERIVED), surface: Object.keys(SURFACE) }; }
  };

  // ---------------------------------------------------------------------------
  // Describing what the agent did, in words (never raw JS)
  // ---------------------------------------------------------------------------
  var VERBS = [
    [/^(inspect|inspectElement|getElementInfo|describe|explain|getAttributes|getText)$/, 'inspecting'],
    [/^(highlight|outline|flash|showHighlight)$/, 'highlighting'],
    [/^(getBox|getBoxModel|getPosition|getLayout|getRect|getBounds|measure\w*|getBoundingClientRect|checkOverflow|findOverflow\w*|getOverflow\w*|getContainer|getStacking\w*|getDimensions|getSize)$/, 'measuring'],
    [/^(getStyles?|getComputedStyles?|getComputed|getCSS|readStyles?)$/, 'reading styles of'],
    [/^(diagnose\w*|debugLayout\w*|explainLayout\w*)$/, 'diagnosing'],
    [/^(screenshot|capture\w*|snapshot)$/, 'capturing'],
    [/^(click|tap|press)$/, 'clicking'],
    [/^(type|fill|setValue|typeText|input)$/, 'typing into'],
    [/^(scrollTo|scrollIntoView|scroll)$/, 'scrolling to'],
    [/^(hover)$/, 'hovering'],
    [/^(audit\w*|check\w*)$/, 'auditing'],
    [/^(querySelector|querySelectorAll|closest|matches)$/, 'looking at']
  ];

  function verbFor(fn) {
    for (var i = 0; i < VERBS.length; i++) if (VERBS[i][0].test(fn)) return VERBS[i][1];
    return '';
  }

  function cleanSelector(raw) {
    if (typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!s || s.length > 160 || /[\n\r{};]|\$\{/.test(s)) return '';
    // A CSS selector, not a URL, a sentence or a file name.
    if (/^(https?:|\/|\.\/)/.test(s) || /\s{2,}/.test(s)) return '';
    if (!/^[#.\[\w*:>~+\-\s"'=^$|(),@\]]+$/.test(s)) return '';
    return s;
  }

  function shortSelector(s) {
    return s.length > 48 ? s.slice(0, 47) + '…' : s;
  }

  // describeExec(code) -> { verb, fn, selector, phrase }. phrase is the human
  // sentence shown to the user ("AI is measuring .layout"), built from a
  // fixed verb table and the selector string the agent passed. Raw JS never
  // reaches it.
  function describeExec(code) {
    var src = typeof code === 'string' ? code.slice(0, 4000) : '';
    var out = { verb: '', fn: '', selector: '', phrase: '' };
    var m = /__devtool\.(?:[\w$]+\.)*([\w$]+)\s*\(\s*(?:(['"`])((?:(?!\2)[^\\]|\\.){1,200})\2)?/.exec(src);
    if (m) {
      out.fn = m[1];
      out.verb = verbFor(m[1]);
      out.selector = cleanSelector(m[3] && m[2] !== '`' ? m[3] : (m[3] && m[3].indexOf('${') === -1 ? m[3] : ''));
      // screenshot(name, selector): the selector is the second argument.
      if (/^(screenshot|capture\w*)$/.test(m[1])) {
        var two = /__devtool\.(?:[\w$]+\.)*[\w$]+\s*\(\s*(['"`])[^'"`]*\1\s*,\s*(['"])((?:(?!\2)[^\\]|\\.){1,200})\2/.exec(src);
        out.selector = two ? cleanSelector(two[3]) : '';
      }
    }
    if (!out.selector) {
      var q = /\.(querySelector(?:All)?|closest)\s*\(\s*(['"])((?:(?!\2)[^\\]|\\.){1,200})\2/.exec(src);
      if (q) {
        out.selector = cleanSelector(q[3]);
        if (!out.verb) { out.verb = 'looking at'; out.fn = out.fn || q[1]; }
      }
    }
    if (out.selector) {
      out.phrase = 'AI is ' + (out.verb || 'looking at') + ' ' + shortSelector(out.selector);
    } else if (out.verb === 'diagnosing') {
      out.phrase = 'AI is diagnosing the layout';
    } else if (out.verb === 'auditing') {
      out.phrase = 'AI is auditing the page';
    } else if (out.verb === 'capturing') {
      out.phrase = 'AI is capturing the page';
    } else {
      out.phrase = 'AI is checking the page';
    }
    return out;
  }

  function baseName(p) {
    var s = String(p || '');
    var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return (i >= 0 ? s.slice(i + 1) : s).slice(0, 60);
  }

  // describeTool(name, detail) -> phrase for an agent tool call.
  function describeTool(name, detail) {
    var n = String(name || '');
    var short = n.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '');
    if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch|str_replace\w*)$/i.test(n)) {
      return 'AI is editing' + (detail ? ' ' + baseName(detail) : ' a file');
    }
    if (/^(Read|View|cat)$/i.test(n)) return 'AI is reading' + (detail ? ' ' + baseName(detail) : ' a file');
    if (/^(Grep|Glob|Search|LS|find)$/i.test(n)) return 'AI is searching the code';
    if (/^(Bash|Shell|run|exec_command)$/i.test(n)) return 'AI is running a command';
    if (/^(WebFetch|WebSearch)$/i.test(n)) return 'AI is looking something up';
    if (/^(Task|Agent)$/i.test(n)) return 'AI started a sub-task';
    if (/proxy|currentpage|snapshot|screenshot|diagnose|responsive_audit|verify/i.test(short)) return 'AI is inspecting the page';
    if (/proxylog|get_incidents|incident/i.test(short)) return 'AI is reading the page log';
    if (/^proc|process|run$/i.test(short)) return 'AI is managing a process';
    return 'AI is using ' + (short || 'a tool').slice(0, 40);
  }

  // ---------------------------------------------------------------------------
  // Frame helpers
  // ---------------------------------------------------------------------------
  function ctx() { return window.__devtool_context || null; }
  function myFrameId() {
    var c = ctx();
    try { return c ? c.frameId() : ''; } catch (e) { return ''; }
  }
  // Same predicate core.js uses to decide whether an execute runs here.
  function execRunsHere(target) {
    var role = frameRole();
    var t = target || '';
    // An empty target never matches by id: '' means "every content frame".
    return (t === '' && role !== 'chrome') || (t !== '' && t === myFrameId()) || (t === '@chrome' && role === 'chrome');
  }
  function contentKit() {
    var c = ctx();
    if (!c) return null;
    try {
      var active = c.activeContent && c.activeContent();
      var w = active && active.win;
      if (!w) {
        var f = c.contentFrame && c.contentFrame();
        w = f && f.contentWindow;
      }
      return w && w !== window && w.__devtoolKit ? w.__devtoolKit : null;
    } catch (e) { return null; }
  }

  function deepActive() {
    var a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  function isDevtoolNode(el) {
    for (var n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
      if (n.id && typeof n.id === 'string' && n.id.indexOf('__devtool') === 0) return true;
      if (n === document.documentElement) return false;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Spotlight: a ring on the element the agent is touching, with a plain
  // label. Driven automatically by agent.exec events that name a selector,
  // and by surfaces through spotlight.show().
  // ---------------------------------------------------------------------------
  var spot = { el: null, tag: null, target: null, selector: '', label: '', tone: 'agent', until: 0, raf: 0, leaveTimer: 0 };
  var SPOT_TTL = 4000;

  function spotPaint() {
    spot.raf = 0;
    if (!spot.el || !spot.target) return;
    if (Date.now() > spot.until || !spot.target.isConnected) { spotlightClear(); return; }
    var r = spot.target.getBoundingClientRect();
    if (!(r.width > 0 || r.height > 0)) { spotlightClear(); return; }
    var pad = 4;
    var radius = 8;
    try {
      var br = parseFloat(spot.target.ownerDocument.defaultView.getComputedStyle(spot.target).borderTopLeftRadius);
      if (br > 0) radius = Math.min(br + pad, 20);
    } catch (e) { /* default radius */ }
    var s = spot.el.style;
    s.left = Math.round(r.left - pad) + 'px';
    s.top = Math.round(r.top - pad) + 'px';
    s.width = Math.round(r.width + pad * 2) + 'px';
    s.height = Math.round(r.height + pad * 2) + 'px';
    s.borderRadius = radius + 'px';
    if (r.top - pad < 34) spot.el.setAttribute('data-tag-below', '');
    else spot.el.removeAttribute('data-tag-below');
    // Keep the tag on screen: right-align it to the ring when it would run
    // past the right edge.
    var tagW = spot.tag ? spot.tag.getBoundingClientRect().width : 0;
    var vw = window.innerWidth || 0;
    if (vw && tagW && r.left - pad + tagW > vw - 8) spot.el.setAttribute('data-tag-end', '');
    else spot.el.removeAttribute('data-tag-end');
    if (typeof requestAnimationFrame === 'function') spot.raf = requestAnimationFrame(spotPaint);
  }

  function resolveTarget(o) {
    if (o.element && o.element.nodeType === 1) return o.element;
    if (!o.selector) return null;
    try {
      var el = document.querySelector(o.selector);
      return el && !isDevtoolNode(el) ? el : null;
    } catch (e) { return null; }
  }

  // spotlight.show({ selector | element, label, tone, ttl }) -> boolean
  // tone: 'agent' (default) | 'success' | 'warning' | 'danger' | 'accent'.
  // In the chrome shell a selector is resolved in the active content frame.
  function spotlightShow(o) {
    o = o || {};
    if (!o.element && frameRole() === 'chrome') {
      var k = contentKit();
      return k ? k.spotlight.show(o) : false;
    }
    var target = resolveTarget(o);
    if (!target) return false;
    var root = mountRoot();
    if (!root) return false;
    adopt(defaultRoot());
    if (!spot.el || !spot.el.isConnected) {
      spot.el = document.createElement('div');
      spot.el.id = '__devtool-spotlight';
      spot.el.className = 'agnt-spot';
      spot.el.setAttribute('aria-hidden', 'true');
      spot.tag = document.createElement('div');
      spot.tag.className = 'agnt-spot-tag';
      spot.el.appendChild(spot.tag);
      root.appendChild(spot.el);
    }
    if (spot.leaveTimer) { clearTimeout(spot.leaveTimer); spot.leaveTimer = 0; }
    spot.el.removeAttribute('data-leaving');
    spot.target = target;
    spot.selector = o.selector || '';
    spot.tone = ['agent', 'success', 'warning', 'danger', 'accent'].indexOf(o.tone) !== -1 ? o.tone : 'agent';
    spot.label = String(o.label || '').slice(0, 120);
    spot.el.setAttribute('data-tone', spot.tone);
    spot.tag.textContent = '';
    if (spot.tone === 'success') spot.tag.appendChild(checkIcon(14));
    spot.tag.appendChild(document.createTextNode(spot.label));
    spot.tag.hidden = !spot.label;
    spot.until = Date.now() + (o.ttl > 0 ? o.ttl : SPOT_TTL);
    if (spot.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(spot.raf);
    spot.raf = 0;
    spotPaint();
    return true;
  }

  function spotlightClear() {
    if (spot.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(spot.raf);
    spot.raf = 0;
    spot.target = null;
    var el = spot.el;
    if (!el) return;
    spot.el = null;
    if (T.motion().reduce) { if (el.parentNode) el.parentNode.removeChild(el); return; }
    el.setAttribute('data-leaving', '');
    spot.leaveTimer = setTimeout(function() {
      spot.leaveTimer = 0;
      if (el.parentNode) el.parentNode.removeChild(el);
    }, T.dur.fast + 40);
  }

  var spotlight = {
    show: spotlightShow,
    clear: function() {
      if (frameRole() === 'chrome') { var k = contentKit(); if (k) k.spotlight.clear(); }
      spotlightClear();
    },
    current: function() {
      if (frameRole() === 'chrome') { var k = contentKit(); return k ? k.spotlight.current() : null; }
      return spot.target ? { selector: spot.selector, label: spot.label, tone: spot.tone } : null;
    }
  };

  function checkIcon(size) {
    var i = icon('check', size || 16);
    if (i.setAttribute) i.setAttribute('class', 'agnt-icon agnt-check');
    return i;
  }

  // ---------------------------------------------------------------------------
  // Deriving bus events from the page's proxy frames
  // ---------------------------------------------------------------------------
  function onFrame(message) {
    if (!message || typeof message !== 'object') return;
    var p = message.payload || message;
    switch (message.type) {
      case 'execute': {
        if (typeof message.code !== 'string') return;
        var d = describeExec(message.code);
        var here = execRunsHere(message.frame_id);
        var found = false;
        if (here && d.selector) found = spotlightShow({ selector: d.selector, label: d.phrase, tone: 'agent' });
        emit('agent.exec', { id: message.id || '', target: message.frame_id || '', runsHere: here, fn: d.fn,
          verb: d.verb, selector: d.selector, phrase: d.phrase, found: found });
        return;
      }
      case 'tool_event':
        emit('agent.tool', { name: String(p.name || 'tool'), action: p.action || 'call', detail: String(p.detail || '').slice(0, 200),
          phrase: describeTool(p.name, p.detail) });
        return;
      case 'panel_read':
        if (!Array.isArray(message.client_ids)) return;
        emit('message.read', { refs: message.client_ids.filter(function(id) { return typeof id === 'string'; }).slice(0, 50) });
        return;
      case 'exec_done':
        if (typeof message.id !== 'string') return;
        emit('agent.exec.done', { id: message.id, ok: message.ok === true, ms: typeof message.ms === 'number' ? message.ms : null,
          size: typeof message.size === 'number' ? message.size : null, error: String(message.error || ''),
          result: typeof message.result === 'string' ? message.result : '', truncated: message.truncated === true });
        return;
      case 'panel_ack':
        if (typeof message.client_id !== 'string') return;
        emit('message.ack', { ref: message.client_id, status: message.status || 'failed', error: message.error || '' });
        return;
      case 'toast':
        emit('agent.reply', { title: String(p.title || ''), text: String(p.message || ''), severity: p.type || 'info' });
        return;
      case 'activity':
        emit('agent.presence', { active: p.active === true });
        return;
      case 'agent_loop':
        if (p.kind === 'pulled') {
          emit('incident.pulled', { refs: Array.isArray(p.fingerprints) ? p.fingerprints.slice(0, 50) : [] });
        } else if (p.kind === 'incident') {
          var items = Array.isArray(p.items) ? p.items : [];
          emit('incident.sent', { delivery: p.delivery || '', via: p.via || '',
            refs: items.map(function(i) { return i && i.fp; }).filter(Boolean), items: items.slice(0, 20) });
        }
        return;
      default:
        return;
    }
  }

  var subscribed = false;
  function subscribe() {
    if (subscribed) return true;
    var core = window.__devtool_core;
    if (!core || typeof core.onMessage !== 'function') return false;
    subscribed = core.onMessage(onFrame) !== false;
    return subscribed;
  }

  // ---------------------------------------------------------------------------
  // Activity stepper / receipt: ONE component for every agent loop.
  // ---------------------------------------------------------------------------
  // Main stages, in order. Side stages: saved (rank of sent, no live agent
  // took it), held (rank of sent, forwarding paused), failed (terminal).
  var RANK = { sending: 0, sent: 1, saved: 1, held: 1, received: 2, working: 3, replied: 4, verified: 5, failed: 9 };
  var SENTENCE = {
    sending: 'Sending…',
    sent: 'Sent to your AI',
    saved: 'Saved for your AI',
    held: 'Held · forwarding paused',
    received: 'Your AI has it',
    working: 'AI working',
    replied: 'AI replied',
    verified: 'Verified',
    failed: 'Not sent'
  };
  var followers = [];

  // stepper({ flow: 'message' | 'incident' | 'check', compact, stage, detail })
  //   -> { el, set(stage, detail), stage(), verify({ measure, detail }),
  //        follow(ref), destroy() }
  function stepper(o) {
    o = o || {};
    var flow = o.flow === 'incident' || o.flow === 'check' ? o.flow : 'message';
    var last = flow === 'message' ? 'replied' : 'verified';
    var el = document.createElement('div');
    el.className = 'agnt-stepper';
    el.setAttribute('data-flow', flow);
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    if (o.compact) el.setAttribute('data-compact', '');
    var st = { stage: '', detail: '', measure: '', sentAt: 0, reached: {}, unobserved: null };
    var api;

    function railState(slot) {
      var cur = st.stage;
      var r = RANK[cur];
      var slotRank = RANK[slot];
      if (cur === 'failed') return slot === 'sent' ? 'bad' : 'pending';
      if (slot === 'sent') {
        if (cur === 'sending') return 'current';
        if (cur === 'held') return 'held';
        return 'done';
      }
      if (slot === last && (cur === 'verified' || cur === 'replied')) return cur === 'verified' ? 'verified' : 'done';
      if (slot === cur) return cur === 'working' ? 'live' : 'current';
      if (r > slotRank && st.unobserved && st.unobserved[slot]) return 'pending';
      return r > slotRank ? 'done' : 'pending';
    }

    function slotLabel(slot) {
      if (slot === 'sent') {
        if (st.stage === 'sending') return 'Sending';
        if (st.stage === 'saved') return 'Saved';
        if (st.stage === 'held') return 'Held';
        if (st.stage === 'failed') return 'Not sent';
        return 'Sent';
      }
      return { received: 'Received', working: 'Working', replied: 'Replied', verified: 'Verified' }[slot];
    }

    function sentence() {
      var s = SENTENCE[st.stage] || '';
      return st.detail ? s + ' · ' + st.detail : s;
    }

    function render() {
      el.textContent = '';
      el.setAttribute('data-stage', st.stage);
      var slots = ['sent', 'received', 'working', last];
      if (o.compact) {
        var one = document.createElement('div');
        one.className = 'agnt-step';
        var slot = st.stage === 'saved' || st.stage === 'held' || st.stage === 'sending' || st.stage === 'failed' ? 'sent' :
          (st.stage === 'verified' || st.stage === 'replied' ? last : st.stage);
        one.setAttribute('data-state', railState(slot));
        if (st.stage === 'verified') one.appendChild(checkIcon(14));
        else one.appendChild(dot());
        one.appendChild(document.createTextNode(sentence()));
        el.appendChild(one);
      } else {
        var rail = document.createElement('ol');
        rail.className = 'agnt-rail';
        slots.forEach(function(sl, i) {
          var state = railState(sl);
          if (i) {
            var link = document.createElement('li');
            link.className = 'agnt-step-link';
            link.setAttribute('aria-hidden', 'true');
            link.setAttribute('data-state', state === 'pending' ? 'pending' : 'done');
            rail.appendChild(link);
          }
          var li = document.createElement('li');
          li.className = 'agnt-step';
          li.setAttribute('data-slot', sl);
          li.setAttribute('data-state', state);
          if (st.unobserved && st.unobserved[sl] && state === 'pending' && RANK[st.stage] > RANK[sl]) li.setAttribute('data-unobserved', '');
          if (state === 'verified') li.appendChild(checkIcon(14));
          else li.appendChild(dot());
          li.appendChild(document.createTextNode(slotLabel(sl)));
          rail.appendChild(li);
        });
        el.appendChild(rail);
        var line = document.createElement('div');
        line.className = 'agnt-step-detail';
        line.textContent = sentence();
        el.appendChild(line);
      }
      if (st.stage === 'verified' && st.measure) {
        var m = document.createElement('div');
        m.className = 'agnt-measure';
        m.textContent = st.measure;
        el.appendChild(m);
      }
    }

    function dot() {
      var d = document.createElement('span');
      d.className = 'agnt-step-dot';
      d.setAttribute('aria-hidden', 'true');
      return d;
    }

    // set(stage, detail): advances only forward (failed always wins; a
    // same-rank set updates the detail). Returns whether it changed.
    function set(stage, detail) {
      if (!(stage in RANK)) {
        console.warn('[DevTool] ui-kit stepper: unknown stage "' + stage + '"');
        return false;
      }
      var cur = st.stage;
      if (cur === 'failed' || cur === 'verified') return false;
      if (cur && stage !== 'failed' && RANK[stage] < RANK[cur]) return false;
      if (cur === 'replied' && stage === 'working') return false;
      if (stage === cur && (detail || '') === st.detail) return false;
      st.stage = stage;
      st.detail = detail ? String(detail).slice(0, 140) : '';
      st.reached[RANK[stage] === 1 || stage === 'failed' ? 'sent' : stage] = true;
      if (RANK[stage] === 1 && !st.sentAt) st.sentAt = Date.now();
      render();
      return true;
    }

    var offs = [];
    api = {
      el: el,
      set: set,
      stage: function() { return st.stage; },
      // verify({ measure: '582px → 0px', detail: 'No horizontal overflow at 375px',
      //          observed })
      // Call only after a fresh measurement on the page passed. By default
      // every earlier step reads as done. observed: true keeps the steps this
      // stepper never actually reached hollow (data-unobserved); an array
      // (['sent', 'received']) names the observed steps explicitly. A fix
      // that lands before the agent read the incident stays truthful.
      verify: function(v) {
        v = v || {};
        st.measure = v.measure ? String(v.measure) : '';
        if (st.stage === 'verified') return false;
        if (v.observed) {
          var seen = {};
          if (Array.isArray(v.observed)) v.observed.forEach(function(k) { seen[k] = true; });
          else Object.keys(st.reached).forEach(function(k) { seen[k] = true; });
          st.unobserved = {};
          ['sent', 'received', 'working', 'replied'].forEach(function(k) { if (!seen[k]) st.unobserved[k] = true; });
        }
        st.stage = '';
        return set('verified', v.detail || '');
      },
      // follow(ref): advance from the activity bus. ref is the client_id of
      // a panel message or an incident fingerprint.
      follow: function(ref) {
        var r = String(ref || '');
        offs.push(activity.on('*', function(ev) {
          var k = ev.kind;
          if (k === 'message.ack' && ev.ref === r) {
            if (ev.status === 'delivered') set('sent');
            else if (ev.status === 'logged') set('saved');
            else set('failed', ev.error || '');
          } else if (k === 'incident.sent' && ev.refs && ev.refs.indexOf(r) !== -1) {
            if (ev.delivery === 'sent') set('sent');
            else if (ev.delivery === 'paused') set('held');
            else set('saved');
          } else if (k === 'message.read' && ev.refs && ev.refs.indexOf(r) !== -1) {
            set('received');
          } else if (k === 'incident.pulled' && ev.refs && ev.refs.indexOf(r) !== -1) {
            set('received');
          } else if ((k === 'check.verified' || k === 'incident.verified') && ev.ref === r) {
            api.verify({ measure: ev.measure, detail: ev.detail, observed: ev.observed });
          } else if (k === 'check.failed' && ev.ref === r) {
            set('working', ev.detail || 'Still failing');
          } else if ((k === 'agent.exec' || (k === 'agent.tool' && ev.action === 'call')) && newestFollower() === api) {
            if (RANK[st.stage] >= 1 && st.stage !== 'held') set('working', ev.phrase ? ev.phrase.replace(/^AI is /, '') : '');
          } else if (k === 'agent.reply' && flow === 'message' && newestFollower() === api) {
            if (RANK[st.stage] >= 1) set('replied');
          }
        }));
        if (followers.indexOf(api) === -1) followers.push(api);
        return api;
      },
      destroy: function() {
        offs.forEach(function(f) { f(); });
        offs = [];
        var i = followers.indexOf(api);
        if (i !== -1) followers.splice(i, 1);
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      _sentAt: function() { return st.sentAt; }
    };
    if (o.stage) set(o.stage, o.detail);
    else render();
    return api;
  }

  // An agent action is attributed to ONE receipt: the most recently sent
  // one still open (same rule as the panel thread).
  function newestFollower() {
    var best = null;
    for (var i = 0; i < followers.length; i++) {
      var f = followers[i];
      var s = f.stage();
      if (!f._sentAt() || s === 'verified' || s === 'failed' || !f.el.isConnected) continue;
      if (!best || f._sentAt() >= best._sentAt()) best = f;
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Layout contract
  // ---------------------------------------------------------------------------
  // hostView: the document the user's app lives in, and its offset in our
  // viewport. In the chrome shell that is the content frame.
  function hostView() {
    if (frameRole() === 'chrome') {
      var c = ctx();
      try {
        var f = c && c.contentFrame && c.contentFrame();
        if (f && f.contentDocument) {
          var fr = f.getBoundingClientRect();
          return { doc: f.contentDocument, x: fr.left, y: fr.top, w: fr.width, h: fr.height };
        }
      } catch (e) { /* cross-origin */ }
    }
    return { doc: document, x: 0, y: 0, w: window.innerWidth || 0, h: window.innerHeight || 0 };
  }

  function pinnedAncestor(el, view) {
    for (var n = el; n && n.nodeType === 1 && n !== view.doc.documentElement && n !== view.doc.body; n = n.parentElement) {
      var pos = '';
      try { pos = view.doc.defaultView.getComputedStyle(n).position; } catch (e) { pos = ''; }
      if (pos === 'fixed' || pos === 'sticky') return n;
    }
    return null;
  }

  // safeInsets({ gap }) -> { top, right, bottom, left, nav: { top, bottom } }
  // gap (default 16) plus whatever fixed/sticky bar the host pins to its top
  // or bottom edge (an app header, a cookie bar), so agnt chrome sits below a
  // sticky nav instead of over it. nav.top/bottom are the raw bar extents.
  function safeInsets(o) {
    var gap = o && typeof o.gap === 'number' ? o.gap : 16;
    var view = hostView();
    var navTop = 0;
    var navBottom = 0;
    var doc = view.doc;
    if (doc && doc.elementFromPoint && view.w > 0 && view.h > 0) {
      [0.2, 0.5, 0.8].forEach(function(fx) {
        var x = Math.round(view.w * fx);
        [[2, 'top'], [view.h - 3, 'bottom']].forEach(function(probe) {
          var hit = null;
          try { hit = doc.elementFromPoint(x, probe[0]); } catch (e) { hit = null; }
          if (!hit || isDevtoolNode(hit)) return;
          var bar = pinnedAncestor(hit, view);
          if (!bar) return;
          var r = bar.getBoundingClientRect();
          if (r.height > view.h * 0.4 || r.width < view.w * 0.4) return;
          if (probe[1] === 'top' && r.top <= 4) navTop = Math.max(navTop, Math.round(r.bottom));
          if (probe[1] === 'bottom' && r.bottom >= view.h - 4) navBottom = Math.max(navBottom, Math.round(view.h - r.top));
        });
      });
    }
    var vv = window.visualViewport;
    var vvTop = vv && vv.offsetTop > 0 ? vv.offsetTop : 0;
    return {
      top: gap + Math.max(navTop + view.y, vvTop),
      right: gap,
      bottom: gap + navBottom,
      left: gap,
      nav: { top: navTop, bottom: navBottom }
    };
  }

  function overlap(a, b) {
    var w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    var h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function asRect(r) {
    var left = r.left || 0;
    var top = r.top || 0;
    var right = r.right != null ? r.right : left + (r.width || 0);
    var bottom = r.bottom != null ? r.bottom : top + (r.height || 0);
    return { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top };
  }

  // place(target, size, viewport, opts) -> { left, top, side, ... } — pure.
  //   target   rect of the inspected element (hard: never covered)
  //   size     { width, height } of the panel
  //   viewport { width, height }
  //   opts     { gap = 12, insets = 16 each side, prefer = ['right','left',
  //              'bottom','top'], hard: [rects], soft: [rects] (siblings —
  //              avoided when possible), keep: side to keep while it fits }
  // No side fits without covering a hard rect -> side 'sheet': a dock along
  // the bottom (or top, when the target is in the lower half) capped at 45%
  // of the viewport height, with maxHeight set.
  function place(target, size, viewport, opts) {
    opts = opts || {};
    var t = asRect(target);
    var gap = typeof opts.gap === 'number' ? opts.gap : 12;
    var ins = Object.assign({ top: 16, right: 16, bottom: 16, left: 16 }, opts.insets || {});
    var w = size.width;
    var h = size.height;
    var vw = viewport.width;
    var vh = viewport.height;
    var hard = [t].concat((opts.hard || []).map(asRect));
    var soft = (opts.soft || []).map(asRect);
    var prefer = opts.prefer || ['right', 'left', 'bottom', 'top'];
    if (opts.keep && prefer.indexOf(opts.keep) !== -1) prefer = [opts.keep].concat(prefer.filter(function(s) { return s !== opts.keep; }));
    var minX = ins.left;
    var maxX = vw - ins.right - w;
    var minY = ins.top;
    var maxY = vh - ins.bottom - h;
    var best = null;
    if (maxX >= minX && maxY >= minY) {
      prefer.forEach(function(side, order) {
        var x;
        var y;
        if (side === 'right') { x = t.right + gap; y = clamp(t.top, minY, maxY); }
        else if (side === 'left') { x = t.left - gap - w; y = clamp(t.top, minY, maxY); }
        else if (side === 'bottom') { y = t.bottom + gap; x = clamp(t.left, minX, maxX); }
        else if (side === 'top') { y = t.top - gap - h; x = clamp(t.left, minX, maxX); }
        else return;
        if (x < minX - 0.5 || x > maxX + 0.5 || y < minY - 0.5 || y > maxY + 0.5) return;
        var r = { left: x, top: y, right: x + w, bottom: y + h };
        var hardO = hard.reduce(function(s, a) { return s + overlap(r, a); }, 0);
        if (hardO > 0) return;
        var softO = soft.reduce(function(s, a) { return s + overlap(r, a); }, 0);
        // keep wins while it is collision-free; otherwise least sibling cover.
        var score = softO * 10 + order;
        if (opts.keep === side && softO === 0) score = -1;
        if (!best || score < best.score) best = { left: Math.round(x), top: Math.round(y), side: side, score: score, softOverlap: softO };
      });
    }
    if (best) return { left: best.left, top: best.top, side: best.side, softOverlap: best.softOverlap };
    var sheetH = Math.min(h, Math.round(vh * 0.45));
    var lower = (t.top + t.bottom) / 2 > vh / 2;
    return {
      side: 'sheet',
      left: ins.left,
      top: lower ? ins.top : vh - ins.bottom - sheetH,
      width: Math.max(0, vw - ins.left - ins.right),
      maxHeight: Math.round(vh * 0.45)
    };
  }

  function rectInViewport(el) {
    var r = el.getBoundingClientRect();
    // An element in a content frame, measured from the chrome shell.
    var d = el.ownerDocument;
    var c = ctx();
    var f = d && d !== document && c && c.contentFrame ? c.contentFrame() : null;
    if (f && f.contentDocument === d) {
      try {
        var fr = f.getBoundingClientRect();
        return { left: r.left + fr.left, top: r.top + fr.top, right: r.right + fr.left, bottom: r.bottom + fr.top, width: r.width, height: r.height };
      } catch (e) { /* cross-origin parent */ }
    }
    return r;
  }

  // placeNear(target, panel, { avoid, gap, prefer, siblings = true,
  //                            apply = true, insets }) -> place() result
  // Positions a position:fixed panel beside the inspected element without
  // covering it (or any `avoid` element/rect), avoiding its siblings where it
  // can, inside the safe insets. Keeps its current side while that side
  // still fits (no chasing). Writes left/top (and for a sheet width and
  // maxHeight) unless apply is false; records data-agnt-side on the panel.
  function placeNear(target, panel, o) {
    o = o || {};
    var t = target && target.nodeType === 1 ? rectInViewport(target) : asRect(target || {});
    var size = o.size || (panel ? (function() { var r = panel.getBoundingClientRect(); return { width: r.width, height: r.height }; })() : { width: 0, height: 0 });
    var hard = (o.avoid || []).map(function(a) { return a && a.nodeType === 1 ? rectInViewport(a) : a; }).filter(Boolean);
    var soft = [];
    if (o.siblings !== false && target && target.nodeType === 1 && target.parentElement) {
      var kids = target.parentElement.children;
      for (var i = 0; i < kids.length && soft.length < 24; i++) {
        var k = kids[i];
        if (k === target || k === panel) continue;
        var kr = rectInViewport(k);
        if (kr.width > 0 && kr.height > 0) soft.push(kr);
      }
    }
    var insets = o.insets || safeInsets();
    var res = place(t, size, { width: window.innerWidth || 0, height: window.innerHeight || 0 }, {
      gap: o.gap, prefer: o.prefer, hard: hard, soft: soft, insets: insets,
      keep: panel && panel.getAttribute ? panel.getAttribute('data-agnt-side') : null
    });
    if (panel && o.apply !== false) {
      panel.style.position = 'fixed';
      panel.style.left = res.left + 'px';
      panel.style.top = res.top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      if (res.side === 'sheet') {
        panel.style.width = res.width + 'px';
        panel.style.maxHeight = res.maxHeight + 'px';
        panel.style.overflow = 'auto';
      }
      panel.setAttribute('data-agnt-side', res.side);
    }
    return res;
  }

  // collapse(bar, { label = 'More tools', fits }) -> { update, destroy, more }
  // Toolbar-collapse helper. Children of `bar` marked data-agnt-collapse="N"
  // move into a "More" popover, highest N first, while the bar overflows
  // (scrollWidth > clientWidth), and come back in their original order when
  // it has room. Unmarked children (the primary action, close) never move.
  function collapse(bar, o) {
    o = o || {};
    var fits = typeof o.fits === 'function' ? o.fits : function(b) { return b.scrollWidth <= b.clientWidth + 1; };
    var wrap = document.createElement('span');
    wrap.style.position = 'relative';
    wrap.style.display = 'inline-flex';
    wrap.hidden = true;
    var menu = document.createElement('div');
    menu.className = 'agnt-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', o.label || 'More tools');
    menu.hidden = true;
    var more = button({ icon: 'more', iconOnly: true, label: o.label || 'More tools', variant: 'ghost' });
    more.setAttribute('aria-haspopup', 'true');
    more.setAttribute('aria-expanded', 'false');
    var stackId = 'kit-collapse-' + (++seq);
    function setOpen(open) {
      menu.hidden = !open;
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
      var stack = window.__devtoolOverlayStack;
      if (stack) {
        if (open) stack.push(stackId, function() { setOpen(false); more.focus(); });
        else stack.pop(stackId);
      }
    }
    more.addEventListener('click', function() { setOpen(menu.hidden); });
    wrap.appendChild(more);
    wrap.appendChild(menu);
    bar.appendChild(wrap);
    var moved = []; // { el, marker }

    function items() {
      var list = [];
      for (var c = bar.firstElementChild; c; c = c.nextElementSibling) {
        if (c !== wrap && c.hasAttribute('data-agnt-collapse')) list.push(c);
      }
      return list.sort(function(a, b) {
        return (parseFloat(b.getAttribute('data-agnt-collapse')) || 0) - (parseFloat(a.getAttribute('data-agnt-collapse')) || 0);
      });
    }

    function restore() {
      moved.slice().reverse().forEach(function(m) {
        if (m.marker.parentNode) m.marker.parentNode.replaceChild(m.el, m.marker);
      });
      moved = [];
    }

    function update() {
      restore();
      wrap.hidden = true;
      if (fits(bar)) { setOpen(false); return; }
      wrap.hidden = false;
      var list = items();
      for (var i = 0; i < list.length && !fits(bar); i++) {
        var el = list[i];
        var marker = document.createComment('agnt-collapsed');
        el.parentNode.replaceChild(marker, el);
        moved.push({ el: el, marker: marker });
      }
      // Menu order follows the bar's own order, not collapse priority.
      moved.slice().sort(function(a, b) {
        return a.marker.compareDocumentPosition(b.marker) & 4 ? -1 : 1;
      }).forEach(function(m) { menu.appendChild(m.el); });
      if (!moved.length) wrap.hidden = true;
    }

    var ro = null;
    var pending = 0;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(function() {
        if (pending) return;
        pending = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(function() { pending = 0; update(); });
      });
      ro.observe(bar);
    }
    update();
    return {
      more: more,
      menu: menu,
      update: update,
      collapsed: function() { return moved.map(function(m) { return m.el; }); },
      destroy: function() {
        if (ro) ro.disconnect();
        setOpen(false);
        restore();
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      }
    };
  }

  // Roving focus for a toolbar: one Tab stop, arrow keys move within it.
  function roving(bar) {
    bar.setAttribute('role', 'toolbar');
    function buttons() {
      return Array.prototype.filter.call(bar.querySelectorAll('button'), function(b) {
        return !b.disabled && !b.closest('[hidden]');
      });
    }
    function sync(active) {
      var list = buttons();
      var current = active || list.filter(function(b) { return b.tabIndex === 0; })[0] || list[0];
      list.forEach(function(b) { b.tabIndex = b === current ? 0 : -1; });
    }
    bar.addEventListener('focusin', function(e) {
      if (e.target && e.target.tagName === 'BUTTON') sync(e.target);
    });
    bar.addEventListener('keydown', function(e) {
      var keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 'first', End: 'last' };
      var k = keys[e.key];
      if (!k) return;
      var list = buttons();
      var i = list.indexOf(e.target);
      if (i === -1) return;
      e.preventDefault();
      var next = k === 'first' ? list[0] : k === 'last' ? list[list.length - 1] : list[(i + k + list.length) % list.length];
      sync(next);
      next.focus();
    });
    return { sync: sync };
  }

  // ---------------------------------------------------------------------------
  // Mode shell: the shared chrome for sketch / design / responsive.
  // ---------------------------------------------------------------------------
  // modeShell({ mode, label, icon, id, primary: { label, onClick, kbd, icon },
  //             onClose(reason), hint, frame = true, mount, autofocus })
  //   -> { el, tools, actions, primaryButton, closeButton, frame, hintEl,
  //        setHint(items), setPrimary(partial), close(reason), isOpen(),
  //        collapse(opts) }
  //
  // Contract:
  //  - Header row: grip, mode name with its icon, the mode's tools (a
  //    roving-focus toolbar), then ALWAYS the same right cluster: the primary
  //    action and Close.
  //  - Escape goes through __devtoolOverlayStack: popovers registered after
  //    the shell close first; the next Escape closes the mode.
  //  - Mod+Enter runs the primary action (not while focus is in a host
  //    page input).
  //  - Focus: remembers the element focused before the mode opened, moves
  //    focus into the shell (autofocus element, else the first tool, else
  //    the primary), and restores it on close.
  //  - The dock sits below the host's fixed/sticky top nav (safeInsets).
  //  - Opening/closing fires 'devtool:mode' on document
  //    ({ mode, open, reason }) so the bug and other surfaces can step back.
  function modeShell(o) {
    o = o || {};
    var mode = String(o.mode || 'mode');
    var root = o.mount || mountRoot();
    adopt(root && root.nodeType === 11 ? root : defaultRoot());
    var invoker = deepActive();
    var open = true;
    var el = document.createElement('div');
    el.className = 'agnt-shell';
    el.id = o.id || '__devtool-mode-' + mode;
    el.setAttribute('data-mode', mode);
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', (o.label || mode) + ' mode');

    var grip = document.createElement('span');
    grip.className = 'agnt-shell-grip';
    grip.title = 'Drag to move';
    grip.appendChild(icon('grip', 16));
    var name = document.createElement('span');
    name.className = 'agnt-shell-mode';
    if (o.icon) name.appendChild(icon(o.icon, 20));
    name.appendChild(document.createTextNode(o.label || mode));
    var sep = document.createElement('span');
    sep.className = 'agnt-shell-sep';
    var tools = document.createElement('div');
    tools.className = 'agnt-shell-tools';
    tools.setAttribute('aria-label', (o.label || mode) + ' tools');
    var rove = roving(tools);
    var actions = document.createElement('div');
    actions.className = 'agnt-shell-actions';

    var primaryButton = null;
    if (o.primary && o.primary.label) {
      primaryButton = button({ label: o.primary.label, variant: 'primary', icon: o.primary.icon, onClick: o.primary.onClick });
      primaryButton.setAttribute('data-agnt-primary', '');
      if (o.primary.kbd !== false) primaryButton.setAttribute('aria-keyshortcuts', isMac() ? 'Meta+Enter' : 'Control+Enter');
      actions.appendChild(primaryButton);
    }
    var closeButton = button({ icon: 'x', iconOnly: true, label: 'Exit ' + (o.label || mode), kbd: 'Escape', variant: 'ghost',
      onClick: function() { close('button'); } });
    closeButton.setAttribute('data-agnt-close', '');
    actions.appendChild(closeButton);

    el.appendChild(grip);
    el.appendChild(name);
    el.appendChild(sep);
    el.appendChild(tools);
    el.appendChild(actions);

    var frame = null;
    if (o.frame !== false) {
      frame = document.createElement('div');
      frame.className = 'agnt-mode-frame';
      frame.id = '__devtool-mode-frame';
      frame.setAttribute('data-mode', mode);
      frame.setAttribute('aria-hidden', 'true');
      root.appendChild(frame);
    }
    root.appendChild(el);
    el.style.top = safeInsets({ gap: 12 }).top + 'px';

    var hintEl = null;
    function setHint(items) {
      if (!items || (Array.isArray(items) && !items.length)) {
        if (hintEl && hintEl.parentNode) hintEl.parentNode.removeChild(hintEl);
        hintEl = null;
        return;
      }
      if (!hintEl) {
        hintEl = document.createElement('div');
        hintEl.className = 'agnt-hint';
        hintEl.setAttribute('data-mode', mode);
        hintEl.setAttribute('role', 'note');
        root.appendChild(hintEl);
      }
      hintEl.textContent = '';
      (typeof items === 'string' ? [[null, items]] : items).forEach(function(it) {
        var item = document.createElement('span');
        item.className = 'agnt-hint-item';
        if (it[0]) item.appendChild(kbd(it[0]));
        item.appendChild(document.createTextNode(it[1] || ''));
        hintEl.appendChild(item);
      });
    }
    if (o.hint) setHint(o.hint);

    // Drag by the grip. Direct manipulation: no easing while dragging.
    grip.addEventListener('pointerdown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      var r = el.getBoundingClientRect();
      var dx = e.clientX - r.left;
      var dy = e.clientY - r.top;
      el.setAttribute('data-dragging', '');
      function move(ev) {
        var vw = window.innerWidth || 0;
        var vh = window.innerHeight || 0;
        el.style.transform = 'none';
        el.style.left = clamp(ev.clientX - dx, 8, Math.max(8, vw - r.width - 8)) + 'px';
        el.style.top = clamp(ev.clientY - dy, 8, Math.max(8, vh - r.height - 8)) + 'px';
      }
      function up() {
        el.removeAttribute('data-dragging');
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
      }
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
    });

    function inHostEditable(e) {
      var t = e.composedPath ? e.composedPath()[0] : e.target;
      if (!t || el.contains(t) || (hintEl && hintEl.contains(t))) return false;
      if (root.contains && root.contains(t)) return false;
      var tag = (t.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable === true;
    }
    function onKey(e) {
      if (!open || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      if (!primaryButton || primaryButton.disabled || inHostEditable(e)) return;
      e.preventDefault();
      e.stopPropagation();
      primaryButton.click();
    }
    document.addEventListener('keydown', onKey, true);

    var stackId = 'mode:' + mode;
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push(stackId, function() { close('escape'); });

    function fire(isOpen, reason) {
      try {
        document.dispatchEvent(new CustomEvent('devtool:mode', { detail: { mode: mode, open: isOpen, reason: reason || '' } }));
      } catch (e) { /* CustomEvent unavailable */ }
    }

    function close(reason) {
      if (!open) return false;
      open = false;
      document.removeEventListener('keydown', onKey, true);
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop(stackId);
      [el, frame, hintEl].forEach(function(n) { if (n && n.parentNode) n.parentNode.removeChild(n); });
      fire(false, reason);
      if (typeof o.onClose === 'function') {
        try { o.onClose(reason || 'api'); } catch (err) { console.error('[DevTool] mode onClose failed', mode, err); }
      }
      if (invoker && invoker.isConnected && typeof invoker.focus === 'function') {
        try { invoker.focus({ preventScroll: true }); } catch (err) { /* focus refused */ }
      }
      return true;
    }

    fire(true, 'open');
    // Focus moves in on the next frame, once the caller has added its tools.
    var focusIn = function() {
      if (!open) return;
      var target = o.autofocus || tools.querySelector('button:not([disabled])') || primaryButton || closeButton;
      rove.sync(tools.querySelector('button:not([disabled])'));
      try { target.focus({ preventScroll: true }); } catch (err) { /* focus refused */ }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusIn);
    else setTimeout(focusIn, 0);

    return {
      el: el,
      tools: tools,
      actions: actions,
      primaryButton: primaryButton,
      closeButton: closeButton,
      frame: frame,
      get hintEl() { return hintEl; },
      setHint: setHint,
      setPrimary: function(p) {
        if (!primaryButton || !p) return;
        if (p.label != null) primaryButton.querySelector('.agnt-btn-label').textContent = String(p.label);
        if (p.disabled != null) primaryButton.disabled = !!p.disabled;
      },
      collapse: function(opts) { return collapse(tools, opts); },
      close: close,
      isOpen: function() { return open; }
    };
  }

  // ---------------------------------------------------------------------------
  // Install
  // ---------------------------------------------------------------------------
  var kit = {
    version: 1,
    css: css,
    adopt: adopt,
    icon: icon,
    iconSvg: iconSvg,
    icons: function() { return Object.keys(ICONS); },
    button: button,
    chip: chip,
    kbd: kbd,
    keyLabels: keyLabels,
    isMac: isMac,
    statusRow: statusRow,
    stepper: stepper,
    modeShell: modeShell,
    roving: roving,
    collapse: collapse,
    layout: { safeInsets: safeInsets, place: place, placeNear: placeNear },
    spotlight: spotlight,
    describeExec: describeExec,
    describeTool: describeTool
  };

  window.__devtoolKit = kit;
  window.__devtool_activity = activity;

  adopt(defaultRoot());
  if (!subscribe()) {
    // core may finish wiring after us in odd embeddings; try again at ready.
    var retry = function() { subscribe(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', retry);
    else setTimeout(retry, 0);
  }
})();
