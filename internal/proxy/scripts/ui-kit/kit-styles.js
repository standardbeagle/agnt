// The kit's stylesheet, its tones and its motion, and putting it in a shadow root.
window.__devtool_part('ui-kit/kit-styles', [], function() {
  'use strict';

  var T = window.__devtoolTokens;
  var V = T.vars;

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
    // Mode shell. It wraps instead of covering its own buttons when text needs
    // more room. Its left edge is at 50%, so an automatic width would stop at
    // half the window.
    r.push('.agnt-shell { box-sizing: border-box; position: fixed; left: 50%; top: 16px; transform: translateX(-50%); z-index: ' + T.z.panel + ';' +
      ' display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: max-content; min-height: 44px; max-width: calc(100vw - 32px); padding: 6px 8px;' +
      ' border-radius: ' + T.radius.lg + '; ' + T.material('floating') + ' font-family: ' + T.font.sans + ';' +
      ' animation: agnt-enter ' + DUR.slow + ' ' + EASE.emphasized + ' both; pointer-events: auto; }');
    r.push('.agnt-shell[data-dragging] { transition: none; animation: none; }');
    r.push('.agnt-shell-grip { display: inline-flex; align-items: center; color: ' + V.textMuted + '; cursor: grab; padding: 4px 0; touch-action: none; }');
    r.push('.agnt-shell-mode { display: inline-flex; align-items: center; gap: 6px; padding: 0 8px 0 2px; ' + T.typeCss('control') + ' font-weight: 600; color: ' + V.textStrong + '; white-space: nowrap; }');
    r.push('.agnt-shell-mode .agnt-icon { color: ' + V.accent + '; }');
    r.push('.agnt-shell-sep { width: 1px; align-self: stretch; margin: 4px 0; background: ' + V.hairline + '; flex-shrink: 0; }');
    r.push('.agnt-shell-tools { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; flex: 1 1 auto; min-width: 0; }');
    r.push('.agnt-shell-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; margin-left: auto; }');
    r.push('.agnt-hint { box-sizing: border-box; position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: ' + T.z.panel + ';' +
      ' display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; width: max-content; padding: 6px 12px; border-radius: ' + T.radius.pill + '; ' + T.material('floating') +
      ' ' + T.typeCss('meta') + ' color: ' + V.textSecondary + '; pointer-events: none; max-width: calc(100vw - 32px);' +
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

  return {
    TONES: TONES,
    css: css,
    adopt: adopt,
    defaultRoot: defaultRoot,
    mountRoot: mountRoot
  };
});
