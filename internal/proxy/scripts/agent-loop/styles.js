// The stylesheet of the cards and the HUD.
window.__devtool_part('agent-loop/styles', [], function() {
  'use strict';

  var T = window.__devtoolTokens;
  var V = T.vars;
  var Z = T.z.toast;

  function css() {
    var D = T.dur;
    var E = T.ease;
    var r = [];
    r.push('#__devtool-agentloop { position: fixed; right: 16px; bottom: 16px; z-index: ' + Z + '; display: flex; flex-direction: column;' +
      ' align-items: flex-end; gap: 8px; pointer-events: none; width: 400px; max-width: calc(100vw - 32px); font-family: ' + T.font.sans + '; }');
    r.push('@media (max-width: 560px) { #__devtool-agentloop { left: 12px; right: 12px !important; width: auto; max-width: none; } }');
    // Card: the one floating material, a 3px accent bar inset from the
    // corners (no mitred border), 16px insets, 8px rhythm.
    r.push('.__dtal-card { position: relative; box-sizing: border-box; width: 100%; pointer-events: auto; padding: 12px 16px 12px 18px;' +
      ' border-radius: ' + T.radius.lg + '; ' + T.material('floating') + ' overflow: hidden; outline: none;' +
      ' animation: __dtal-in ' + D.base + 'ms ' + E.emphasized + ' both;' +
      ' transition: opacity ' + D.base + 'ms ' + E.exit + ', transform ' + D.base + 'ms ' + E.exit + '; }');
    r.push('.__dtal-card:focus-visible { box-shadow: 0 0 0 2px ' + V.focus + ', 0 0 0 4px ' + V.shieldOuter + '; }');
    r.push('.__dtal-card[data-leaving] { opacity: 0; transform: translateX(12px); pointer-events: none; }');
    r.push('.__dtal-card[data-folding] { opacity: 0; transform: var(--dtal-fold, translateY(8px)) scale(0.6); transition-duration: ' + D.deliberate + 'ms; }');
    r.push('.__dtal-bar { position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 3px 3px 0; background: var(--dtal-accent); overflow: hidden; }');
    r.push('.__dtal-bar-fill { position: absolute; inset: 0; background: ' + V.success + '; transform: scaleY(0); transform-origin: top;' +
      ' transition: transform 400ms ' + E.standard + '; }');
    r.push('.__dtal-card[data-kind="fixed"] .__dtal-bar-fill, .__dtal-card[data-kind="reported"] .__dtal-bar-fill { transform: scaleY(1); }');
    // Header row: kind icon, eyebrow, spacer, age, count, close.
    r.push('.__dtal-head { display: flex; align-items: center; gap: 8px; min-height: 24px; margin-bottom: 4px; }');
    r.push('.__dtal-kicon { display: inline-flex; color: var(--dtal-accent-fg); }');
    r.push('.__dtal-eyebrow { ' + T.typeCss('micro') + ' color: var(--dtal-accent-fg); transition: opacity ' + D.fast + 'ms ' + E.standard + '; }');
    r.push('.__dtal-age { margin-left: auto; ' + T.typeCss('caption') + ' color: ' + V.textMuted + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-count { ' + T.typeCss('caption') + ' font-weight: 600; color: ' + V.textSecondary + '; background: ' + V.chipBg + ';' +
      ' padding: 0 8px; border-radius: ' + T.radius.pill + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-count[data-bump] { animation: __dtal-bump ' + D.slow + 'ms ' + E.emphasized + '; }');
    // Title: the request never breaks inside method/path; the status codes
    // keep their own nowrap group so they are never truncated.
    r.push('.__dtal-title { ' + T.typeCss('title') + ' font-size: 16px; line-height: 22px; font-weight: 650; color: ' + V.textStrong + ';' +
      ' overflow-wrap: anywhere; text-wrap: balance; }');
    r.push('.__dtal-req { white-space: nowrap; }');
    r.push('.__dtal-codes { display: inline-flex; align-items: baseline; gap: 6px; margin-left: 8px; white-space: nowrap; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-code { display: inline-block; color: ' + V.dangerFg + '; }');
    r.push('.__dtal-card[data-kind="fixed"] .__dtal-code[data-role="was"] { color: ' + V.textMuted + '; text-decoration: line-through; text-decoration-thickness: 1.5px; font-weight: 600; }');
    r.push('.__dtal-arrow, .__dtal-code[data-role="now"] { display: none; }');
    r.push('.__dtal-card[data-kind="fixed"] .__dtal-arrow { display: inline; color: ' + V.textMuted + '; }');
    r.push('.__dtal-roll { display: inline-block; overflow: hidden; vertical-align: bottom; height: 22px; }');
    r.push('.__dtal-card[data-kind="fixed"] .__dtal-code[data-role="now"] { display: inline-block; color: ' + V.successFg + ';' +
      ' animation: __dtal-roll 320ms ' + E.emphasized + ' both; }');
    r.push('.__dtal-detail { margin-top: 4px; ' + T.typeCss('mono') + ' color: ' + V.textSecondary + '; overflow-wrap: anywhere;' +
      ' display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }');
    r.push('.__dtal-card[data-kind="fixed"] .__dtal-detail { color: ' + V.textMuted + '; }');
    r.push('.__dtal-detail[data-prose] { ' + T.typeCss('body') + ' color: ' + V.textSecondary + '; }');
    r.push('.__dtal-evidence { margin-top: 4px; ' + T.typeCss('meta') + ' color: ' + V.textSecondary + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-evidence b { font-weight: 600; color: ' + V.text + '; }');
    r.push('.__dtal-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }');
    r.push('.__dtal-track { margin-top: 12px; }');
    r.push('.__dtal-hint { margin-top: 4px; ' + T.typeCss('meta') + ' color: ' + V.textMuted + '; }');
    r.push('.__dtal-foot { display: flex; align-items: center; gap: 4px; margin: 8px -8px -4px; }');
    r.push('.__dtal-foot .agnt-btn[aria-expanded="true"] .agnt-icon { transform: rotate(90deg); }');
    r.push('.__dtal-foot .agnt-icon { transition: transform ' + D.fast + 'ms ' + E.standard + '; }');
    r.push('.__dtal-more { margin-top: 4px; ' + T.typeCss('caption') + ' color: ' + V.textMuted + '; }');
    r.push('.__dtal-more button { all: unset; cursor: pointer; color: ' + V.accentFg + '; text-decoration: underline; text-underline-offset: 2px; }');
    // Details: expands in place.
    r.push('.__dtal-details { display: grid; gap: 8px; margin-top: 8px; padding-top: 8px; border-top: 1px solid ' + V.hairline + '; }');
    r.push('.__dtal-details[hidden] { display: none; }');
    r.push('.__dtal-dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; ' + T.typeCss('meta') + ' color: ' + V.text + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-dl dt { ' + T.typeCss('caption') + ' text-transform: uppercase; letter-spacing: 0.04em; color: ' + V.textMuted + '; padding-top: 1px; }');
    r.push('.__dtal-dl dd { margin: 0; overflow-wrap: anywhere; }');
    r.push('.__dtal-raw { margin: 0; padding: 8px 10px; border-radius: ' + T.radius.sm + '; ' + T.material('inset') + ' ' + T.typeCss('mono') +
      ' white-space: pre-wrap; overflow-wrap: anywhere; max-height: 108px; overflow: hidden; }');
    r.push('.__dtal-raw[data-all] { max-height: 320px; overflow: auto; }');
    r.push('.__dtal-progress { position: absolute; left: 0; bottom: 0; height: 2px; width: 100%; background: var(--dtal-progress, var(--dtal-accent)); opacity: 0.55;' +
      ' transform-origin: left; animation: __dtal-drain linear both; }');
    r.push('.__dtal-card:hover .__dtal-progress, .__dtal-card:focus-within .__dtal-progress { animation-play-state: paused; }');
    // Stack-level rows: overflow and undo.
    r.push('.__dtal-row { pointer-events: auto; display: inline-flex; align-items: center; gap: 8px; padding: 4px 6px 4px 12px; border-radius: ' + T.radius.pill + ';' +
      ' ' + T.material('floating') + ' ' + T.typeCss('control') + ' color: ' + V.text + '; }');
    // Chaos HUD
    r.push('#__devtool-chaos-hud { position: fixed; z-index: ' + Z + '; box-sizing: border-box; display: flex; align-items: center; gap: 8px;' +
      ' min-height: 40px; padding: 4px 4px 4px 12px; border-radius: ' + T.radius.pill + '; ' + T.material('floating') +
      ' border-color: ' + V.chaosBorder + '; font-family: ' + T.font.sans + '; white-space: nowrap; max-width: calc(100vw - 32px);' +
      ' cursor: grab; touch-action: none; user-select: none; animation: __dtal-in ' + D.base + 'ms ' + E.emphasized + ' both; }');
    r.push('#__devtool-chaos-hud[data-state="armed"] { border-style: dashed; border-width: 1.5px; }');
    r.push('#__devtool-chaos-hud[data-dragging] { cursor: grabbing; animation: none; }');
    r.push('.__dtal-hud-icon { display: inline-flex; color: ' + V.chaosFg + '; }');
    r.push('#__devtool-chaos-hud[data-state="firing"] .__dtal-hud-icon { animation: __dtal-blink 1.2s ' + E.standard + ' infinite; }');
    r.push('.__dtal-hud-state { ' + T.typeCss('control') + ' font-weight: 700; color: ' + V.chaosFg + '; }');
    r.push('.__dtal-hud-rule { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; ' + T.typeCss('mono') +
      ' color: ' + V.text + '; padding: 2px 6px; border-radius: ' + T.radius.sm + '; overflow: hidden; text-overflow: ellipsis; max-width: 280px; }');
    r.push('.__dtal-hud-rule:hover { background: ' + V.hoverBg + '; } .__dtal-hud-rule:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: 2px; }');
    r.push('.__dtal-hud-count { display: inline-block; min-width: 9ch; ' + T.typeCss('control') + ' color: ' + V.textSecondary + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-hud-count[data-bump] { animation: __dtal-tick ' + D.base + 'ms ' + E.emphasized + '; }');
    r.push('.__dtal-hud-note { ' + T.typeCss('caption') + ' color: ' + V.dangerFg + '; }');
    r.push('.__dtal-chaos-btn { background: ' + V.chaosFg + ' !important; color: ' + V.onTone + ' !important; border-color: transparent !important; }');
    r.push('#__devtool-chaos-line { position: fixed; left: 0; right: 0; top: 0; height: 2px; z-index: ' + Z + '; pointer-events: none; background: ' + V.chaos + '; opacity: 0.7; }');
    r.push('#__devtool-chaos-pop { position: absolute; z-index: 1; white-space: normal; cursor: default; user-select: text; box-sizing: border-box; width: 340px; max-width: calc(100vw - 32px); max-height: 60vh; overflow: auto;' +
      ' padding: 12px; border-radius: ' + T.radius.lg + '; ' + T.material('floating') + ' font-family: ' + T.font.sans + '; color: ' + V.text + ';' +
      ' animation: __dtal-in ' + D.base + 'ms ' + E.emphasized + ' both; }');
    r.push('.__dtal-pop-h { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }');
    r.push('.__dtal-pop-title { ' + T.typeCss('title') + ' color: ' + V.textStrong + '; }');
    r.push('.__dtal-pop-sub { margin-left: auto; ' + T.typeCss('caption') + ' color: ' + V.textMuted + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-pop-sec { ' + T.typeCss('micro') + ' text-transform: uppercase; letter-spacing: 0.04em; color: ' + V.textMuted + '; margin: 12px 0 4px; }');
    r.push('.__dtal-rule { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid ' + V.hairline + '; }');
    r.push('.__dtal-rule:first-of-type { border-top: 0; }');
    r.push('.__dtal-rule-desc { flex: 1 1 auto; min-width: 0; ' + T.typeCss('mono') + ' overflow-wrap: anywhere; }');
    r.push('.__dtal-rule[data-off] .__dtal-rule-desc { color: ' + V.textMuted + '; }');
    r.push('.__dtal-rule-hits { ' + T.typeCss('caption') + ' color: ' + V.textMuted + '; font-variant-numeric: tabular-nums; }');
    r.push('.__dtal-switch { all: unset; box-sizing: border-box; flex: none; width: 28px; height: 16px; border-radius: 8px; background: ' + V.activeBg + ';' +
      ' position: relative; cursor: pointer; transition: background ' + D.fast + 'ms ' + E.standard + '; }');
    r.push('.__dtal-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: ' + V.surface + ';' +
      ' box-shadow: ' + V.elev1 + '; transition: transform ' + D.fast + 'ms ' + E.standard + '; }');
    r.push('.__dtal-switch[aria-checked="true"] { background: ' + V.chaosFg + '; } .__dtal-switch[aria-checked="true"]::after { transform: translateX(12px); }');
    r.push('.__dtal-switch:focus-visible { outline: 2px solid ' + V.focus + '; outline-offset: 2px; }');
    r.push('.__dtal-hits { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }');
    r.push('.__dtal-hit { display: flex; align-items: center; gap: 8px; min-width: 0; ' + T.typeCss('mono') + ' font-size: 12.5px; }');
    r.push('.__dtal-hit::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: ' + V.chaos + '; flex: none; }');
    r.push('.__dtal-hit-path { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }');
    r.push('.__dtal-hit-out, .__dtal-hit-age { flex: none; white-space: nowrap; }');
    r.push('.__dtal-hit-out { color: ' + V.chaosFg + '; } .__dtal-hit-age { color: ' + V.textMuted + '; font-family: ' + T.font.sans + '; font-size: 12px; }');
    r.push('.__dtal-pop-row { display: flex; flex-wrap: wrap; gap: 6px; }');
    r.push('.__dtal-pop-empty { ' + T.typeCss('meta') + ' color: ' + V.textMuted + '; }');
    // Motion
    r.push('@keyframes __dtal-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }');
    r.push('@keyframes __dtal-roll { from { transform: translateY(100%); opacity: 0; } to { transform: none; opacity: 1; } }');
    r.push('@keyframes __dtal-bump { 0% { transform: scale(1); } 50% { transform: scale(1.15); } 100% { transform: scale(1); } }');
    r.push('@keyframes __dtal-tick { from { transform: translateY(40%); opacity: 0.2; } to { transform: none; opacity: 1; } }');
    r.push('@keyframes __dtal-blink { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }');
    r.push('@keyframes __dtal-drain { from { transform: scaleX(1); } to { transform: scaleX(0); } }');
    var still = '.__dtal-card, .__dtal-card *, #__devtool-chaos-hud, #__devtool-chaos-hud *, #__devtool-chaos-pop { animation: none !important; transition: none !important; }';
    r.push('@media (prefers-reduced-motion: reduce) { ' + still + ' }');
    return r.join('\n');
  }

  return {
    css: css
  };
});
