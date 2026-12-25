// In-page agent-loop feedback: what agnt caught, and what happened next.
//
// Two surfaces, both driven only by real pipeline/proxy events and by what the
// page itself observes:
//
//   1. Incident cards (bottom-right). The daemon pushes an `agent_loop` frame
//      each time the incident pinger emits for this proxy (the same coalesced,
//      flow-gated ping the agent receives), and again when the session's inbox
//      is read. A card names the failed operation and the cause, and carries
//      ONE handoff: the kit stepper (Sent · Received · Working · Verified),
//      advanced only on observed events:
//        Sent / Held / Saved   the ping's delivery (agent_loop kind=incident)
//        Received              a read of the inbox returned it (kind=pulled)
//        Working               the agent acted on the page after reading it
//                              (agent.exec / agent.tool on the activity bus)
//        Verified              the page saw the same request succeed (HTTP),
//                              or saw the page report the injected failure it
//                              used to swallow (chaos), or the daemon retired
//                              a build failure on a clean build (agent_loop
//                              kind=resolved: the build tool's own success
//                              line, or the dev server serving the failing
//                              source without an error)
//      The verified moment transforms the same card in place: the original
//      500 stays as history and the observed 201 appears beside it, the
//      accent wipes to green, the last node draws its check, and the evidence
//      line says when and where it was observed. It holds, pausable on hover,
//      then folds away; the incident stays in incidents() (the panel's list).
//
//   2. Chaos HUD (a pill that stays clear of the host's nav and controls),
//      from the proxy's `chaos_state` pushes: hidden with no rules; "Ready ·
//      not injecting" (dashed, with a real Start injection button) when rules
//      are staged; "Injecting" with a live request count and Pause; "Paused ·
//      rules kept" with Resume. Its popover lists every rule (toggle, hits,
//      remove), presets and the hit log. Controls act on the engine through the
//      same chaos_request message the indicator's Chaos tab uses, and show only
//      confirmed state: a pending control is disabled, a failure restores the
//      last confirmed state and says so.
//
// Nothing here talks to the agent: the incident pipeline is the only agent
// alert path, and these cards are a read-out of it.
//
// Chrome-only module (the shell owns page chrome); a standalone, unwrapped
// page runs it too. Built on the ui-kit (tokens, material, stepper, buttons,
// icons, safe insets) and the activity bus.
(function() {
  'use strict';

  var frameContext = window.__devtool_context;
  if (frameContext && !frameContext.isChrome() && !frameContext.isTopLevel()) return;
  if (window.__devtool_agentloop) return;

  var core = window.__devtool_core;
  var T = window.__devtoolTokens;
  var kit = window.__devtoolKit;
  var bus = window.__devtool_activity;
  if (!T || !kit) {
    console.error('[DevTool] agent-loop: ui-tokens/ui-kit missing; incident cards and the chaos HUD are disabled');
    return;
  }
  var V = T.vars;
  var Z = T.z.toast;

  var MAX_CARDS = 3;
  // A card the agent has pulled and the page cannot re-check (a JS error) has
  // done its job once the stepper shows Received; it leaves after this long.
  var PULLED_DISMISS_MS = 8000;
  // The verified / reported moment holds this long (paused while hovered or
  // focused), then the card folds away. The incident stays in incidents().
  var VERIFIED_HOLD_MS = 10000;
  var EXPECTED_HOLD_MS = 9000;
  var UNDO_MS = 5000;
  var RESUME_MIN_MS = 2000;
  var VERIFY_POLL_MS = 600;
  var TICK_MS = 1000;
  var CTL_TIMEOUT_MS = 4000;
  var COPIED_MS = 1500;
  var HISTORY_MAX = 50;
  var HIT_LOG_SHOWN = 5;
  var SLOT_KEY = '__devtool_chaos_hud_slot';
  var PRESETS = [['flaky-api', 'Flaky API'], ['slow-connection', 'Slow connection'], ['rate-limited', 'Rate limited']];

  var state = {
    cards: [],          // visible cards, newest last
    history: {},        // fp -> record (every incident this page was shown)
    order: [],          // fps, oldest first (history retention)
    chaos: null,        // last confirmed chaos_state snapshot
    chaosReq: 0,
    pending: {},        // request_id -> callback
    ctl: null,          // { action, label } while a HUD control is pending
    ctlError: '',       // last control failure, until the next confirmed state
    firingSince: 0,     // when this page saw injection switch on (0 = unknown)
    popOpen: false,
    endUndo: null,      // { rules, enabled, timer } after "End chaos"
    hideUndo: null,     // { fp, timer } after a card is hidden
    overflowed: {},     // fps pushed out of the stack by the cap
    alias: {},          // fp -> fp of the family card that shows it
    // Occurrences already shown on a card that was hidden, per fingerprint.
    // The inbox count is cumulative; a reopened card counts only what is new.
    baseline: {},
    verifyTimer: null,
    tickTimer: null,
    modeOpen: false,
    listeners: []
  };

  // ------------------------------------------------------------- helpers

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function rel(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 5) return 'now';
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    return Math.floor(m / 60) + 'h';
  }

  function span(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    return m + 'm ' + (s % 60 < 10 ? '0' : '') + (s % 60) + 's';
  }

  function clock(ts) {
    var d = new Date(ts);
    var p = function(n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function motionOn() {
    var m = T.motion ? T.motion() : null;
    return !(m && m.reduce);
  }

  // ------------------------------------------------------------- styles

  var mountRoot = null;
  var stack = null;
  var hud = null;
  var line = null;
  var pop = null;
  var endPill = null;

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

  function mount() {
    if (mountRoot) return mountRoot;
    mountRoot = (typeof window.__devtoolGetMountRoot === 'function' && window.__devtoolGetMountRoot()) || document.documentElement;
    kit.adopt(mountRoot.nodeType === 11 ? mountRoot : document);
    var style = document.createElement('style');
    style.id = '__devtool-agentloop-style';
    style.textContent = css();
    mountRoot.appendChild(style);
    return mountRoot;
  }

  function byId(id) {
    var root = mount();
    return root.getElementById ? root.getElementById(id) : root.querySelector('#' + id);
  }

  function ensureStack() {
    if (stack && stack.isConnected) return stack;
    mount();
    stack = el('div');
    stack.id = '__devtool-agentloop';
    stack.setAttribute('role', 'region');
    stack.setAttribute('aria-label', 'agnt incidents');
    mountRoot.appendChild(stack);
    placeStack();
    return stack;
  }

  function placeStack() {
    if (!stack) return;
    var ins = kit.layout.safeInsets({ gap: 16 });
    stack.style.bottom = ins.bottom + 'px';
  }

  // ------------------------------------------------------------- incident model

  // Which incidents earn a card: errors, crashes, swallowed faults and the
  // page reporting an injected fault. A plain warning (a 4xx, a slow request)
  // stays in the inbox and the Errors tab: the newest card names how many rode
  // along with it instead.
  function cardWorthy(item) {
    if (!item || !item.fp || !item.title) return false;
    if (item.source === 'chaos_swallowed_error' || item.source === 'chaos_reported_error') return true;
    return item.severity === 'error' || item.severity === 'critical';
  }

  // A build failure (the dev server's output, not a request) is verified by
  // the daemon: it retires the failure on a clean build and says so.
  function isBuild(item) { return !!item && item.source === 'build_fail'; }

  function canVerify(item) {
    return item && item.source === 'http_5xx' && !!item.method && !!item.path && item.status >= 500;
  }

  function shownCount(card) {
    return Math.max(1, (card.item.count || 1) - (state.baseline[card.fp] || 0));
  }

  function kindOf(card) {
    if (card.fixed) return 'fixed';
    if (card.retried) return 'retried';
    if (card.reported) return 'reported';
    var src = card.item.source;
    if (src === 'build_fail') return 'build';
    if (src === 'chaos_swallowed_error') return 'swallowed';
    if (src === 'chaos_reported_error') return 'expected';
    return card.item.severity === 'critical' ? 'critical' : (card.item.severity === 'warning' ? 'warning' : 'error');
  }

  // One colour per meaning: red breakage, amber attention, green verified,
  // chaos fuchsia for anything injected.
  var KIND = {
    error: { tone: 'danger', icon: 'alertCircle', eyebrow: 'Error' },
    critical: { tone: 'danger', icon: 'alert', eyebrow: 'Crash' },
    build: { tone: 'danger', icon: 'alertCircle', eyebrow: 'Build failed' },
    warning: { tone: 'warning', icon: 'alert', eyebrow: 'Warning' },
    swallowed: { tone: 'chaos', icon: 'eye', eyebrow: 'Missing error feedback' },
    expected: { tone: 'chaos', icon: 'bolt', eyebrow: 'Expected · injected by chaos' },
    fixed: { tone: 'success', icon: 'checkCircle', eyebrow: 'Verified fixed' },
    retried: { tone: 'warning', icon: 'alert', eyebrow: 'Succeeded on retry · no change observed' },
    reported: { tone: 'success', icon: 'checkCircle', eyebrow: 'Failure now reported by the page' }
  };

  function windowOf(item) {
    var m = /within (\S+)/.exec(item.detail || '');
    return m ? m[1] : '2s';
  }

  // The swallowed story is told before the detector is named: what failed,
  // then that the page said nothing. The detector lives in Details.
  function titleOf(card) {
    var it = card.item;
    var n = shownCount(card);
    switch (kindOf(card)) {
      case 'swallowed':
        return n > 1 ? n + ' injected requests failed. The page showed no error.'
          : 'An injected request failed. The page showed no error.';
      case 'reported':
        return 'The page now reports the injected ' + (it.status || '') + (card.reportedCount > 1 ? 's' : '') + ' on ' + (it.path || 'this request');
      default:
        // The eyebrow already says "Build failed".
        return isBuild(it) ? String(it.title || '').replace(/^Build failed: /, '') : it.title;
    }
  }

  function detailOf(card) {
    var it = card.item;
    switch (kindOf(card)) {
      case 'swallowed':
        return (it.status ? 'HTTP ' + it.status : 'Injected fault') + (it.path ? ' · ' + it.path : '') + ' · ' + windowOf(it) + ' observation window';
      case 'reported':
        return card.reportedDetail || 'The page raised an error for the injected failure';
      default:
        return it.detail || '';
    }
  }

  // ------------------------------------------------------------- history (the permanent destination)

  function record(card) {
    var h = state.history[card.fp];
    if (!h) {
      h = state.history[card.fp] = { fp: card.fp, firstSeen: Date.now(), timeline: [] };
      state.order.push(card.fp);
      while (state.order.length > HISTORY_MAX) delete state.history[state.order.shift()];
    }
    return h;
  }

  function mark(card, step, detail) {
    var h = record(card);
    var last = h.timeline[h.timeline.length - 1];
    if (last && last.step === step && last.detail === (detail || '')) return;
    h.timeline.push({ step: step, at: Date.now(), detail: detail || '' });
    if (h.timeline.length > 20) h.timeline.shift();
  }

  function snapshotOf(card) {
    var h = record(card);
    return {
      fp: card.fp, kind: kindOf(card), title: titleOf(card), detail: detailOf(card), source: card.item.source,
      severity: card.item.severity, count: card.item.count || 1, delivery: card.delivery, via: card.via,
      pulled: card.pulled, fixed: card.fixed, fixedStatus: card.fixedStatus, reported: !!card.reported,
      retried: !!card.retried, retriedStatus: card.retriedStatus || 0, resolvedBy: card.resolvedBy || '',
      method: card.item.method || '', path: card.item.path || '', status: card.item.status || 0,
      summary: card.item.summary || '', visible: state.cards.indexOf(card) !== -1 && !card.leaving,
      stage: card.stepper ? card.stepper.stage() : '', firstSeen: h.firstSeen, lastSeen: card.lastSeen,
      timeline: h.timeline.slice()
    };
  }

  function changed() {
    var list = incidents();
    try { document.dispatchEvent(new CustomEvent('devtool:incidents', { detail: { incidents: list } })); } catch (e) { /* old engines */ }
    state.listeners.slice().forEach(function(fn) {
      try { fn(list); } catch (e) { console.error('[DevTool] agent-loop: incidents listener failed', e); }
    });
  }

  function incidents() {
    var out = [];
    for (var i = state.order.length - 1; i >= 0; i--) {
      var h = state.history[state.order[i]];
      if (h && h.card) out.push(snapshotOf(h.card));
    }
    return out;
  }

  // ------------------------------------------------------------- card DOM

  function find(fp) {
    var key = state.alias[fp] || fp;
    for (var i = 0; i < state.cards.length; i++) if (state.cards[i].fp === key) return state.cards[i];
    return null;
  }

  // familyOf: the family a card stands for. Requests group by method + path
  // (one endpoint, one card); everything else by source and title with the
  // numbers taken out, so "retry 1/3", "retry 2/3", "retry 3/3" are one card
  // with ×3, not three cards that push the real outage out of view.
  function familyOf(item) {
    if (item.method && item.path) return item.source + ' ' + item.method + ' ' + item.path;
    if (item.path) return item.source + ' ' + item.path;
    return item.source + ' ' + String(item.title || '').toLowerCase().replace(/\d+/g, '#');
  }

  function findFamily(item) {
    var fam = familyOf(item);
    for (var i = state.cards.length - 1; i >= 0; i--) {
      var c = state.cards[i];
      if (c.leaving || c.fixed || c.reported) continue;
      if (familyOf(c.item) === fam) return c;
    }
    return null;
  }

  // absorb returns item as the card shows it: under the card's own fp, with
  // the count summed over every fingerprint the family holds.
  function absorb(card, item) {
    if (!card.members) return item;
    card.members[item.fp] = item.count || 1;
    var total = 0;
    Object.keys(card.members).forEach(function(k) { total += card.members[k]; });
    var merged = {};
    Object.keys(item).forEach(function(k) { merged[k] = item[k]; });
    merged.fp = card.fp;
    merged.count = total;
    return merged;
  }

  function build(card) {
    var root = el('div', '__dtal-card');
    root.setAttribute('data-fp', card.fp);
    root.tabIndex = -1;
    var parts = card.parts = {};
    var bar = el('div', '__dtal-bar');
    bar.appendChild(el('div', '__dtal-bar-fill'));
    root.appendChild(bar);

    var head = el('div', '__dtal-head');
    parts.kicon = el('span', '__dtal-kicon');
    parts.eyebrow = el('span', '__dtal-eyebrow');
    parts.age = el('span', '__dtal-age');
    parts.count = el('span', '__dtal-count');
    var close = kit.button({ icon: 'x', iconOnly: true, label: 'Hide card', variant: 'ghost', size: 'sm',
      onClick: function() { hide(card.fp); } });
    close.setAttribute('data-role', 'hide');
    head.appendChild(parts.kicon);
    head.appendChild(parts.eyebrow);
    head.appendChild(parts.age);
    head.appendChild(parts.count);
    head.appendChild(close);
    root.appendChild(head);

    parts.title = el('div', '__dtal-title');
    parts.title.setAttribute('data-role', 'title');
    root.appendChild(parts.title);
    if (canVerify(card.item)) {
      // The request stays still; only the status group changes.
      parts.req = el('span', '__dtal-req', card.item.method + ' ' + card.item.path);
      parts.codes = el('span', '__dtal-codes');
      parts.was = el('span', '__dtal-code', String(card.item.status));
      parts.was.setAttribute('data-role', 'was');
      parts.arrow = el('span', '__dtal-arrow', '→');
      var roll = el('span', '__dtal-roll');
      parts.now = el('span', '__dtal-code');
      parts.now.setAttribute('data-role', 'now');
      roll.appendChild(parts.now);
      parts.codes.appendChild(parts.was);
      parts.codes.appendChild(parts.arrow);
      parts.codes.appendChild(roll);
      parts.title.appendChild(parts.req);
      parts.title.appendChild(parts.codes);
      parts.title.setAttribute('aria-label', card.item.method + ' ' + card.item.path + ' returned ' + card.item.status);
    }
    parts.detail = el('div', '__dtal-detail');
    parts.evidence = el('div', '__dtal-evidence');
    parts.chips = el('div', '__dtal-chips');
    root.appendChild(parts.detail);
    root.appendChild(parts.evidence);
    root.appendChild(parts.chips);

    // ONE handoff: the kit stepper. A card the page can verify (HTTP, chaos)
    // shows the full rail; others show the compact one-sentence form.
    var verifiable = canVerify(card.item) || isBuild(card.item) || card.item.source === 'chaos_swallowed_error';
    card.stepper = kit.stepper({ flow: 'incident', compact: !verifiable });
    card.stepper.el.removeAttribute('aria-live');
    card.stepper.el.removeAttribute('role');
    var track = el('div', '__dtal-track');
    track.appendChild(card.stepper.el);
    parts.hint = el('div', '__dtal-hint');
    track.appendChild(parts.hint);
    root.appendChild(track);
    parts.track = track;

    var foot = el('div', '__dtal-foot');
    parts.detailsBtn = kit.button({ label: 'Details', icon: 'chevronRight', variant: 'ghost', size: 'sm',
      onClick: function() { toggleDetails(card); } });
    parts.detailsBtn.setAttribute('aria-expanded', 'false');
    parts.copyBtn = kit.button({ label: 'Copy', icon: 'copy', variant: 'ghost', size: 'sm', onClick: function() { copy(card); } });
    foot.appendChild(parts.detailsBtn);
    foot.appendChild(parts.copyBtn);
    if (panelApi()) {
      foot.appendChild(kit.button({ label: 'Open in Errors', icon: 'arrowRight', variant: 'ghost', size: 'sm',
        onClick: function() { openErrors(card.fp); } }));
    }
    parts.more = el('div', '__dtal-more');
    track.appendChild(parts.more);
    root.appendChild(foot);

    parts.details = el('div', '__dtal-details');
    parts.details.hidden = true;
    parts.details.id = '__dtal-details-' + card.fp;
    parts.detailsBtn.setAttribute('aria-controls', parts.details.id);
    root.appendChild(parts.details);

    // Timers pause while the card is hovered or focused.
    root.addEventListener('mouseenter', function() { pauseTimer(card); });
    root.addEventListener('mouseleave', function() { resumeTimer(card); });
    root.addEventListener('focusin', function() { pauseTimer(card); });
    root.addEventListener('focusout', function(e) { if (!root.contains(e.relatedTarget)) resumeTimer(card); });
    root.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && !parts.details.hidden) {
        e.stopPropagation();
        toggleDetails(card, false);
        parts.detailsBtn.focus();
      }
    });
    card.el = root;
    return root;
  }

  function sync(card) {
    if (!card.el) build(card);
    var kind = kindOf(card);
    var k = KIND[kind];
    var root = card.el;
    var p = card.parts;
    root.setAttribute('data-kind', kind);
    root.setAttribute('role', kind === 'critical' ? 'alert' : 'status');
    // A verified card keeps its original accent under the green wipe, so the
    // bar visibly changes from what it was.
    var barTone = kind === 'fixed' || kind === 'reported' ? KIND[card.baseKind || 'error'].tone : k.tone;
    root.style.setProperty('--dtal-accent', V[barTone] || V.danger);
    root.style.setProperty('--dtal-progress', V[k.tone] || V.danger);
    root.style.setProperty('--dtal-accent-fg', V[k.tone + 'Fg'] || V.dangerFg);
    root.setAttribute('aria-label', k.eyebrow + ': ' + titleOf(card));

    p.kicon.textContent = '';
    p.kicon.appendChild(kit.icon(k.icon, 16));
    p.eyebrow.textContent = k.eyebrow;

    var n = shownCount(card);
    var showCount = n > 1 && kind !== 'swallowed' && kind !== 'reported' && kind !== 'expected';
    p.count.hidden = !showCount;
    p.count.textContent = showCount ? '×' + n : '';
    p.count.title = showCount ? plural(n, 'occurrence', 'occurrences') : '';

    if (!p.req) p.title.textContent = titleOf(card);
    else if (card.fixed) {
      p.now.textContent = String(card.fixedStatus);
      p.title.setAttribute('aria-label', card.item.method + ' ' + card.item.path + ' returned ' + card.item.status +
        ', then ' + card.fixedStatus + ' on retry');
    }

    var detail = detailOf(card);
    var locm = /\s+at (\S+:\d+)(?::\d+)?\s*$/.exec(detail);
    if (locm && kind !== 'fixed' && /\S/.test(detail.slice(0, locm.index))) detail = detail.slice(0, locm.index);
    p.detail.textContent = detail;
    p.detail.hidden = !detail;
    if (kind === 'swallowed' || kind === 'reported') p.detail.setAttribute('data-prose', '');
    else p.detail.removeAttribute('data-prose');

    p.evidence.textContent = '';
    p.evidence.hidden = true;
    if (card.fixed && card.resolvedBy) {
      p.evidence.hidden = false;
      p.evidence.appendChild(el('b', null, card.resolvedBy === 'loaded' ? 'Served cleanly' : 'Clean build'));
      p.evidence.appendChild(document.createTextNode(' · ' + (card.resolvedEvidence ? card.resolvedEvidence + ' · ' : '') +
        span(card.fixedAt - card.shownAt) + ' after the error'));
    } else if (card.fixed) {
      p.evidence.hidden = false;
      p.evidence.appendChild(el('b', null, 'Observed on this page'));
      p.evidence.appendChild(document.createTextNode(' · ' + span(card.fixedAt - card.shownAt) + ' after the error, from a new page load'));
    } else if (kind === 'retried') {
      p.evidence.hidden = false;
      p.evidence.appendChild(el('b', null, card.item.status + ' → ' + card.retriedStatus));
      p.evidence.appendChild(document.createTextNode(' on the same page load as the failure · nothing changed in between'));
    } else if (kind === 'reported') {
      p.evidence.hidden = false;
      p.evidence.appendChild(el('b', null, 'Before'));
      p.evidence.appendChild(document.createTextNode(' ' + plural(card.swallowedCount || 1, 'injected failure', 'injected failures') +
        ', no error shown · '));
      p.evidence.appendChild(el('b', null, 'Now'));
      p.evidence.appendChild(document.createTextNode(' the page raised an error ' + span(card.reportedAt - card.shownAt) + ' later'));
    }

    p.chips.textContent = '';
    if (kind === 'swallowed') p.chips.appendChild(kit.chip({ label: 'No error shown to the user', tone: 'warning', icon: 'eye' }));
    if (kind === 'reported' || kind === 'expected') {
      // Only the console is known to have reported it; whether the user saw
      // an error state is not observed, so it is not claimed.
      p.chips.appendChild(kit.chip({ label: 'Console reported it', tone: kind === 'reported' ? 'success' : 'chaos', icon: 'check' }));
    }
    var loc = /\bat (\S+:\d+)(?::\d+)?\s*$/.exec(card.item.detail || '');
    if (loc && kind !== 'fixed') {
      var c = kit.chip({ label: loc[1], mono: true, title: 'Copy ' + loc[1] });
      c.style.cursor = 'pointer';
      c.setAttribute('role', 'button');
      c.tabIndex = 0;
      c.addEventListener('click', function() { writeClipboard(loc[1]); });
      p.chips.appendChild(c);
    }
    p.chips.hidden = !p.chips.firstChild;

    // Expected (injected) faults need no handoff: the agent was told at info.
    p.track.hidden = kind === 'expected';
    p.hint.textContent = hintOf(card, kind);
    p.hint.hidden = !p.hint.textContent;

    var extra = card.digestExtra || '';
    p.more.textContent = '';
    if (extra) {
      p.more.appendChild(document.createTextNode(extra + ' · '));
      var b = el('button', null, 'view in Errors');
      b.type = 'button';
      b.addEventListener('click', function() { openErrors(card.fp); });
      if (panelApi()) p.more.appendChild(b);
    }
    p.more.hidden = !extra;

    if (!p.details.hidden) renderDetails(card);
    updateAge(card);
  }

  function hintOf(card, kind) {
    if (card.fixed || kind === 'reported' || kind === 'expected') return '';
    if (kind === 'retried') return 'Reload after the fix, then try again: agnt verifies a success from a new page load.';
    if (canVerify(card.item)) return 'Try the action again. agnt checks the next ' + card.item.method + ' to ' + card.item.path + '.';
    if (kind === 'swallowed') return 'After the fix, run the same action. agnt watches for the page reporting the failure.';
    if (kind === 'build') return 'Fix the source. agnt watches the dev server for a clean build.';
    return '';
  }

  function updateAge(card) {
    if (!card.parts) return;
    card.parts.age.textContent = rel(Date.now() - card.lastSeen);
    card.parts.age.title = clock(card.lastSeen);
  }

  // ------------------------------------------------------------- details, copy, panel

  function toggleDetails(card, open) {
    var p = card.parts;
    var show = open === undefined ? p.details.hidden : open;
    p.details.hidden = !show;
    p.detailsBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
    if (show) {
      renderDetails(card);
      pauseTimer(card);
    }
  }

  function renderDetails(card) {
    var d = card.parts.details;
    var it = card.item;
    d.textContent = '';
    var dl = el('dl', '__dtal-dl');
    function row(k, v) {
      if (!v) return;
      dl.appendChild(el('dt', null, k));
      dl.appendChild(el('dd', null, v));
    }
    if (it.method && it.path) row('Request', it.method + ' ' + it.path + (it.status ? ' · ' + it.status : '') + (card.fixed ? ' → ' + card.fixedStatus : ''));
    else if (it.path) row('Request', it.path + (it.status ? ' · ' + it.status : ''));
    row('Seen', plural(it.count || 1, 'time', 'times') + ' · first ' + clock(record(card).firstSeen));
    if (it.source === 'chaos_swallowed_error') row('Detector', 'Chaos swallowed-error check: an injected failure with no app error within ' + windowOf(it));
    if (kindOf(card) === 'reported' || kindOf(card) === 'expected') row('Shown to user', 'Not checked. Only the console error is observed.');
    record(card).timeline.forEach(function(t) { row(clock(t.at), t.step + (t.detail ? ' · ' + t.detail : '')); });
    d.appendChild(dl);
    var raw = card.reportedRaw || it.summary || '';
    if (raw) {
      var pre = el('pre', '__dtal-raw', raw);
      d.appendChild(pre);
      if (raw.split('\n').length > 6 || raw.length > 420) {
        var all = kit.button({ label: 'Show all', variant: 'ghost', size: 'sm', onClick: function() {
          var on = !pre.hasAttribute('data-all');
          if (on) pre.setAttribute('data-all', ''); else pre.removeAttribute('data-all');
          all.querySelector('.agnt-btn-label').textContent = on ? 'Show less' : 'Show all';
        } });
        d.appendChild(all);
      }
    }
  }

  function copyText(card) {
    var it = card.item;
    var lines = [];
    if (card.fixed) {
      lines.push(it.method + ' ' + it.path);
      lines.push('Before: ' + it.status + (it.detail ? ' · ' + it.detail : ''));
      lines.push('Retry: ' + card.fixedStatus + ' · observed on this page');
    } else {
      lines.push(titleOf(card));
      var dt = detailOf(card);
      if (dt) lines.push(dt);
      if (card.reported) lines.push('Before: ' + plural(card.swallowedCount || 1, 'injected failure', 'injected failures') + ', no error shown');
    }
    return lines.join('\n');
  }

  function writeClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(function() { return true; }, function() { return fallbackCopy(text); });
      }
    } catch (e) { /* fall through */ }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand && document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  function copy(card) {
    var btn = card.parts.copyBtn;
    var label = btn.querySelector('.agnt-btn-label');
    card.lastCopy = copyText(card);
    writeClipboard(card.lastCopy).then(function(ok) {
      label.textContent = ok === false ? 'Copy failed' : 'Copied';
      setTimeout(function() { label.textContent = 'Copy'; }, COPIED_MS);
    });
  }

  function panelApi() {
    var ind = window.__devtool_indicator;
    return ind && typeof ind.switchTab === 'function' && typeof ind.togglePanel === 'function' ? ind : null;
  }

  // openErrors(fp): the card's permanent destination. Opens the panel on the
  // Errors tab and announces which incident the user came from, so the panel
  // can select it (devtool:incident-open { fp, incident }).
  function openErrors(fp) {
    var ind = panelApi();
    if (!ind) return false;
    ind.togglePanel(true);
    ind.switchTab('errors');
    var h = state.history[fp];
    try {
      document.dispatchEvent(new CustomEvent('devtool:incident-open', { detail: { fp: fp, incident: h && h.card ? snapshotOf(h.card) : null } }));
    } catch (e) { /* old engines */ }
    return true;
  }

  // ------------------------------------------------------------- timers (pausable)

  function startTimer(card, ms, fn, progress) {
    stopTimer(card);
    card.timerFn = fn;
    card.timerLeft = ms;
    card.timerAt = Date.now();
    card.timer = setTimeout(function() { card.timer = null; fn(); }, ms);
    if (progress && card.el) {
      var bar = card.el.querySelector('.__dtal-progress');
      if (bar) bar.remove();
      bar = el('div', '__dtal-progress');
      bar.style.animationDuration = ms + 'ms';
      card.el.appendChild(bar);
    }
  }

  function stopTimer(card) {
    if (card.timer) clearTimeout(card.timer);
    card.timer = null;
    card.timerFn = null;
  }

  function pauseTimer(card) {
    if (!card.timer) return;
    clearTimeout(card.timer);
    card.timer = null;
    card.timerLeft = Math.max(0, card.timerLeft - (Date.now() - card.timerAt));
    card.paused = true;
  }

  function resumeTimer(card) {
    if (!card.paused || !card.timerFn) return;
    if (card.parts && !card.parts.details.hidden) return;
    card.paused = false;
    var fn = card.timerFn;
    card.timerAt = Date.now();
    card.timerLeft = Math.max(card.timerLeft, RESUME_MIN_MS);
    card.timer = setTimeout(function() { card.timer = null; fn(); }, card.timerLeft);
  }

  // ------------------------------------------------------------- leaving

  function removeCard(card, how) {
    var i = state.cards.indexOf(card);
    if (i !== -1) state.cards.splice(i, 1);
    stopTimer(card);
    card.leaving = true;
    var node = card.el;
    if (!node || !node.parentNode) return;
    if (how === 'now' || !motionOn()) {
      node.remove();
      return;
    }
    node.setAttribute(how === 'fold' ? 'data-folding' : 'data-leaving', '');
    if (how === 'fold') {
      // Fold toward the floating indicator so the user learns where it went.
      var ind = byId('__devtool-indicator');
      if (ind && ind.getBoundingClientRect) {
        var a = node.getBoundingClientRect();
        var b = ind.getBoundingClientRect();
        if (b.width) node.style.setProperty('--dtal-fold', 'translate(' + Math.round(b.left - a.left) + 'px,' + Math.round(b.top - a.top) + 'px)');
      }
    }
    setTimeout(function() { node.remove(); }, (how === 'fold' ? T.dur.deliberate : T.dur.base) + 40);
  }

  // dismiss(fp): remove a card at once, silently (API and automation). The
  // incident stays in incidents(); it comes back only when it recurs.
  function dismiss(fp) {
    var card = find(fp);
    if (!card) return false;
    state.baseline[fp] = card.item.count || 0;
    removeCard(card, 'now');
    renderOverflow();
    afterChange();
    return true;
  }

  // hide(fp): the × on a card. Hides it (never "resolves" it) and offers
  // "Card hidden · Undo" for 5s.
  function hide(fp) {
    var card = find(fp);
    if (!card) return false;
    state.baseline[fp] = card.item.count || 0;
    mark(card, 'Card hidden');
    removeCard(card, 'leave');
    showHideUndo(card);
    afterChange();
    return true;
  }

  function showHideUndo(card) {
    clearHideUndo();
    var row = el('div', '__dtal-row');
    row.setAttribute('data-role', 'undo-hide');
    row.appendChild(el('span', null, 'Card hidden'));
    row.appendChild(kit.button({ label: 'Undo', variant: 'ghost', size: 'sm', onClick: function() {
      clearHideUndo();
      reopen(card.fp);
    } }));
    ensureStack().insertBefore(row, stack.firstChild);
    state.hideUndo = { fp: card.fp, row: row, timer: setTimeout(clearHideUndo, UNDO_MS) };
  }

  function clearHideUndo() {
    var u = state.hideUndo;
    if (!u) return;
    clearTimeout(u.timer);
    u.row.remove();
    state.hideUndo = null;
  }

  // reopen(fp): bring a hidden or folded card back from incidents().
  function reopen(fp) {
    var h = state.history[fp];
    if (!h || !h.card) return false;
    var card = h.card;
    if (find(fp)) {
      card.el.focus();
      return true;
    }
    delete state.baseline[fp];
    card.leaving = false;
    card.paused = false;
    if (card.el) {
      card.el.removeAttribute('data-leaving');
      card.el.removeAttribute('data-folding');
      var bar = card.el.querySelector('.__dtal-progress');
      if (bar) bar.remove();
    }
    state.cards.push(card);
    delete state.overflowed[fp];
    mark(card, 'Reopened');
    sync(card);
    ensureStack().appendChild(card.el);
    enforceCap();
    afterChange();
    return true;
  }

  // At most MAX_CARDS show; the rest step out (still in incidents()) and a
  // single "+N more incidents" row stands for them. Who steps out: never the
  // newest card and never the newest error/crash; of the others, the least
  // severe first, then the oldest. A burst of warnings cannot push the live
  // 503 out of view.
  var RANK = { critical: 4, error: 3, swallowed: 2, retried: 2, warning: 1, expected: 0, fixed: 0, reported: 0 };
  function evictable() {
    var newest = state.cards[state.cards.length - 1];
    var newestSevere = null;
    for (var i = state.cards.length - 1; i >= 0; i--) {
      var k = kindOf(state.cards[i]);
      if (k === 'critical' || k === 'error') { newestSevere = state.cards[i]; break; }
    }
    var pick = null;
    for (var j = 0; j < state.cards.length; j++) {
      var c = state.cards[j];
      if (c === newest || c === newestSevere) continue;
      if (!pick || (RANK[kindOf(c)] || 0) < (RANK[kindOf(pick)] || 0)) pick = c;
    }
    return pick || state.cards[0];
  }

  function enforceCap() {
    while (state.cards.length > MAX_CARDS) {
      var old = evictable();
      state.baseline[old.fp] = old.item.count || 0;
      removeCard(old, 'now');
      state.overflowed[old.fp] = true;
    }
    renderOverflow();
  }

  function renderOverflow() {
    var row = stack && stack.querySelector('[data-role="overflow"]');
    var n = 0;
    Object.keys(state.overflowed).forEach(function(fp) {
      if (find(fp) || !state.history[fp]) delete state.overflowed[fp];
      else n++;
    });
    if (!n) { if (row) row.remove(); return; }
    if (!row) {
      row = el('div', '__dtal-row');
      row.setAttribute('data-role', 'overflow');
      ensureStack().insertBefore(row, stack.firstChild);
    }
    row.textContent = '';
    row.appendChild(el('span', null, '+' + plural(n, 'more incident', 'more incidents')));
    if (panelApi()) row.appendChild(kit.button({ label: 'Open in Errors', variant: 'ghost', size: 'sm', onClick: function() { openErrors(''); } }));
  }

  function afterChange() {
    updateHud();
    armTick();
    changed();
  }

  // ------------------------------------------------------------- pipeline frames

  function deliveryStage(card) {
    if (card.delivery === 'paused') return ['held', 'forwarding is paused'];
    if (card.delivery === 'inbox') return ['saved', 'push is off for this AI session'];
    return ['sent', card.via === 'stdin' ? 'typed into your AI\u2019s terminal' : ''];
  }

  function onIncident(p) {
    var items = p.items || [];
    var shown = [];
    var riders = { warning: 0, info: 0, error: 0 };
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!cardWorthy(item)) {
        if (item && item.fp) riders[item.severity === 'warning' ? 'warning' : item.severity === 'info' ? 'info' : 'error']++;
        continue;
      }
      // The page now reports an injected fault it used to swallow: the
      // swallowed card resolves in place; no new card.
      if (item.source === 'chaos_reported_error' && resolveSwallowed(item)) continue;
      // The daemon retired this build failure and it failed again: the
      // resolved card leaves and the new failure gets its own.
      var was = find(item.fp);
      if (was && was.resolvedBy) removeCard(was, 'now');
      var card = find(item.fp);
      if (!card && cardWorthy(item)) {
        // Same family as a card on screen: it joins that card.
        card = findFamily(item);
        if (card) {
          if (!card.members) { card.members = {}; card.members[card.fp] = card.item.count || 1; }
          state.alias[item.fp] = card.fp;
        }
      }
      if (card) {
        item = absorb(card, item);
        var grew = item.count > card.item.count || item.title !== card.item.title;
        card.item = item;
        card.delivery = p.delivery || card.delivery;
        card.via = p.via || card.via;
        if (grew) {
          card.lastSeen = Date.now();
          mark(card, 'Happened again', plural(item.count || 1, 'occurrence', 'occurrences'));
          if (card.fixed && canVerify(item)) reopenFailed(card);
          card.retried = false; // failing again: the retry proved nothing
          bumpCount(card);
        }
        var ds = deliveryStage(card);
        card.stepper.set(ds[0], ds[1]);
        sync(card);
        shown.push(card);
        continue;
      }
      // A hidden incident comes back only when it happens again: later pings
      // re-list every unread incident, and hiding must stick.
      if (state.baseline[item.fp] !== undefined && (item.count || 0) <= state.baseline[item.fp]) continue;
      var h = state.history[item.fp];
      if (h && h.card && !h.card.resolvedBy && (h.card.fixed || h.card.reported) && (item.count || 0) <= (h.card.item.count || 0)) continue;
      card = h && h.card ? h.card : null;
      if (card) {
        card.item = item;
        card.fixed = false;
        card.reported = false;
        card.resolvedBy = '';
        card.resolvedEvidence = '';
        card.pulled = false;
        card.pulledAt = 0;
        // Nothing from the earlier showing carries over: a retry or agent
        // work seen then says nothing about the failure happening now.
        card.retried = false;
        card.retriedStatus = 0;
        card.retriedAt = 0;
        card.worked = false;
        card.fixedStatus = 0;
        card.el = null;
        card.parts = null;
        if (card.stepper) card.stepper.destroy();
      } else {
        card = { fp: item.fp, item: item, pulled: false, fixed: false, fixedStatus: 0 };
      }
      card.delivery = p.delivery || 'sent';
      card.via = p.via || '';
      card.shownAt = card.lastSeen = Date.now();
      card.baseKind = kindOf(card);
      card.leaving = false;
      record(card).card = card;
      state.cards.push(card);
      sync(card);
      var ds2 = deliveryStage(card);
      mark(card, 'Captured');
      mark(card, ds2[0] === 'sent' ? (card.via === 'stdin' ? 'Typed to your AI' : 'Sent to your AI') : ds2[0] === 'held' ? 'Held · forwarding paused' : 'Saved to inbox · not sent');
      card.stepper.set(ds2[0], ds2[1]);
      ensureStack().appendChild(card.el);
      if (card.baseKind === 'expected') startTimer(card, EXPECTED_HOLD_MS, function() { removeCard(card, 'fold'); afterChange(); }, true);
      shown.push(card);
      enforceCap();
    }
    // The page and the digest agree on the count: the newest card names what
    // rode along without a card.
    var parts = [];
    if (riders.error) parts.push('+' + plural(riders.error, 'error', 'errors'));
    if (riders.warning) parts.push('+' + plural(riders.warning, 'warning', 'warnings'));
    if (riders.info) parts.push('+' + plural(riders.info, 'notice', 'notices'));
    if (shown.length) {
      var newest = shown[shown.length - 1];
      newest.digestExtra = parts.length ? parts.join(', ') + ' sent with this' : '';
      sync(newest);
    }
    placeStack();
    afterChange();
    armVerify();
  }

  function bumpCount(card) {
    if (!card.parts || !motionOn()) return;
    var c = card.parts.count;
    c.removeAttribute('data-bump');
    void c.offsetWidth;
    c.setAttribute('data-bump', '');
  }

  // A recurrence after a verified retry reopens the incident as failing.
  function reopenFailed(card) {
    var item = card.item;
    card.fixed = false;
    card.fixedStatus = 0;
    stopTimer(card);
    var keep = card.el;
    card.stepper.destroy();
    card.el = null;
    card.parts = null;
    card.shownAt = Date.now();
    sync(card);
    var ds = deliveryStage(card);
    card.stepper.set(ds[0], ds[1]);
    if (keep && keep.parentNode) keep.parentNode.replaceChild(card.el, keep);
    card.item = item;
  }

  function onPulled(p) {
    // A read can return an incident no ping carried yet (pulled inside the
    // coalescing window). A chaos report among them still resolves the
    // swallowed card it answers; nothing else is shown from a read.
    var its = p.items || [];
    for (var j = 0; j < its.length; j++) {
      var it = its[j];
      if (it && it.source === 'chaos_reported_error' && !find(it.fp) && !state.history[it.fp]) resolveSwallowed(it);
    }
    var fps = p.fingerprints || [];
    for (var i = 0; i < fps.length; i++) {
      var card = find(fps[i]) || (state.history[fps[i]] && state.history[fps[i]].card);
      if (!card || card.pulled) continue;
      card.pulled = true;
      card.pulledAt = Date.now();
      mark(card, 'Read by your AI');
      if (card.stepper) card.stepper.set('received', 'read this incident');
      if (find(card.fp)) {
        sync(card);
        if (!canVerify(card.item) && !isBuild(card.item) && card.item.source !== 'chaos_swallowed_error' && !card.fixed && !card.reported && !card.timer) {
          startTimer(card, PULLED_DISMISS_MS, (function(c) { return function() { removeCard(c, 'fold'); afterChange(); }; })(card), true);
        }
      }
    }
    changed();
  }

  // Working: the agent acted on the page after reading an incident. Attributed
  // to ONE card, the most recently read one still open, and never before the
  // read (an action alone does not prove the agent saw this incident).
  function onAgentAction(ev) {
    var best = null;
    for (var i = 0; i < state.cards.length; i++) {
      var c = state.cards[i];
      if (!c.pulled || c.fixed || c.reported || kindOf(c) === 'expected') continue;
      if (!best || c.pulledAt >= best.pulledAt) best = c;
    }
    if (!best) return;
    var phrase = ev.phrase ? String(ev.phrase).replace(/^AI is /, '') : '';
    best.worked = true;
    if (best.stepper.set('working', phrase)) mark(best, 'AI working', phrase);
    changed();
  }

  // ------------------------------------------------------------- verified

  // observedSteps: the steps this page actually saw, for the kit's
  // verify({ observed }). A fix can land before the agent read the incident
  // (or without it acting on the page); those steps stay hollow
  // (data-unobserved) so the rail shows only what happened. Sent is always
  // listed: its slot already reads Sent, Held or Saved from the delivery.
  function observedSteps(card) {
    var o = ['sent'];
    if (card.pulled) o.push('received');
    if (card.worked) o.push('working');
    return o;
  }


  function pathOf(url) {
    try { return new URL(url, window.location.href).pathname; } catch (e) { return ''; }
  }

  function sameRequest(c, item) {
    return String(c.method || 'GET').toUpperCase() === item.method && pathOf(c.url) === item.path;
  }

  // failingCall: the page's record of the failure a success answers, the
  // newest matching >= 500 call recorded before the success at index okAt.
  // Not "the newest before the card appeared": a recurrence on a card
  // already showing (or a reload between failures) makes that an older
  // load's failure, and a same-load retry would read as a change. A call
  // without a loadId cannot be compared and is skipped (api-tracker stamps
  // every call it records). Null when the page has none.
  function failingCall(calls, card, okAt) {
    for (var j = okAt - 1; j >= 0; j--) {
      var c = calls[j];
      if (!c || !c.loadId || typeof c.status !== 'number' || c.status < 500) continue;
      if (sameRequest(c, card.item)) return c;
    }
    return null;
  }

  // changedSince: did the page that succeeded come from a different load (a
  // reload, a navigation) or a newer hot-updated revision than the one that
  // failed? Only then is the success evidence of a fix. Two records answer it,
  // in this order:
  //   - the page's own record of the failing call (failingCall): it decides
  //     whenever it exists. Same loadId and rev as the success means nothing
  //     changed, however long ago the incident first happened (failed in load
  //     1, failed again in load 2, a retry in load 2 succeeds: not a fix);
  //   - only with no such record, the incident's first occurrence
  //     (item.first_seen, from the daemon): first seen before the succeeding
  //     load started means the failure came from an earlier load this shell
  //     keeps no record of (it was reloaded since). 1s of slack absorbs clock
  //     skew between daemon and browser.
  // With neither, the answer is no: nothing observed changed.
  var LOAD_SKEW_MS = 1000;
  function changedSince(fail, ok, item) {
    if (!ok || !ok.loadId) return false;
    if (fail && fail.loadId) return fail.loadId !== ok.loadId || (fail.rev || 0) !== (ok.rev || 0);
    return !!(item && item.first_seen && ok.loadAt && item.first_seen < ok.loadAt - LOAD_SKEW_MS);
  }

  // verifyNow scans the page's own fetch/XHR record (api-tracker) for the
  // same method + path answering < 400 after the card appeared. A success is
  // only "Verified fixed" when it came from a different page load or code
  // revision than the failure (changedSince): a still-broken page whose fault
  // went away, or that simply retried, must not turn green. That case is
  // shown honestly as "Succeeded on retry · no change observed" and the card
  // keeps watching for a success after a reload.
  function verifyNow() {
    var api = window.__devtool_api;
    if (!api || typeof api.getCalls !== 'function') return;
    var calls;
    try { calls = api.getCalls(); } catch (e) { return; }
    for (var i = 0; i < state.cards.length; i++) {
      var card = state.cards[i];
      if (card.fixed || !canVerify(card.item)) continue;
      for (var j = calls.length - 1; j >= 0; j--) {
        var c = calls[j];
        if (!c || typeof c.status !== 'number' || c.status <= 0 || c.status >= 400) continue;
        if ((c.timestamp || 0) < card.shownAt) continue;
        if (!sameRequest(c, card.item)) continue;
        if (changedSince(failingCall(calls, card, j), c, card.item)) markFixed(card, c.status, c.timestamp || Date.now());
        else if (!card.retried) markRetried(card, c.status, c.timestamp || Date.now());
        break;
      }
    }
    armVerify();
  }

  // markRetried: the same request succeeded, but from the same page load and
  // code as the failure. That proves the fault went away, not that anything
  // was fixed: the card says so, its stepper stays unverified, and no
  // incident.verified is published.
  function markRetried(card, status, at) {
    card.retried = true;
    card.retriedStatus = status;
    card.retriedAt = Math.max(at, card.shownAt);
    mark(card, 'Succeeded on retry · no change observed', card.item.status + ' → ' + status);
    sync(card);
    changed();
  }

  // markFixed transforms the same card: the 500 stays as history, the 201
  // rolls in beside it, the bar wipes to green, the last node draws its check.
  function markFixed(card, status, at) {
    card.fixed = true;
    card.fixedStatus = status;
    card.fixedAt = Math.max(at, card.shownAt);
    var measure = card.item.status + ' → ' + status;
    card.stepper.verify({ detail: 'the retry returned ' + status, observed: observedSteps(card) });
    mark(card, 'Verified fixed', measure + ' · after a reload or code change');
    sync(card);
    if (bus && bus.publish) {
      try { bus.publish('incident.verified', { ref: card.fp, measure: measure, detail: 'observed on this page', observed: observedSteps(card) }); } catch (e) { /* bus refused */ }
    }
    startTimer(card, VERIFIED_HOLD_MS, function() { removeCard(card, 'fold'); afterChange(); }, true);
    changed();
  }

  // onResolved: the daemon retired build failures (agent_loop kind=resolved).
  // "rebuilt" (the build tool's clean-build line) and "loaded" (the dev
  // server served the failing source without an error) verify the card in
  // place, with that observation as its evidence; "stopped" (the process was
  // stopped) only clears it: nothing was fixed.
  function onResolved(p) {
    var fps = p.fingerprints || [];
    for (var i = 0; i < fps.length; i++) {
      var card = find(fps[i]);
      if (!card || card.fixed || !isBuild(card.item)) continue;
      if (p.reason === 'stopped') {
        mark(card, 'Cleared · process stopped');
        removeCard(card, 'fold');
        continue;
      }
      card.fixed = true;
      card.resolvedBy = p.reason === 'loaded' ? 'loaded' : 'rebuilt';
      card.resolvedEvidence = String(p.evidence || '');
      card.fixedAt = Math.max(Date.now(), card.shownAt);
      stopTimer(card);
      card.stepper.verify({ detail: card.resolvedEvidence || 'clean build', observed: observedSteps(card) });
      mark(card, 'Verified fixed', (card.resolvedBy === 'loaded' ? 'served cleanly' : 'clean build') +
        (card.resolvedEvidence ? ' · ' + card.resolvedEvidence : ''));
      sync(card);
      if (bus && bus.publish) {
        try { bus.publish('incident.verified', { ref: card.fp, measure: card.resolvedEvidence, detail: 'clean build observed by agnt', observed: observedSteps(card) }); } catch (e) { /* bus refused */ }
      }
      startTimer(card, VERIFIED_HOLD_MS, (function(c) { return function() { removeCard(c, 'fold'); afterChange(); }; })(card), true);
    }
    afterChange();
  }

  // resolveSwallowed: the mirror moment for chaos. A chaos_reported_error
  // (the daemon correlated an app error with an injected fault) on the path a
  // swallowed card names turns that card green in place.
  function resolveSwallowed(item) {
    var target = null;
    for (var i = state.cards.length - 1; i >= 0; i--) {
      var c = state.cards[i];
      if (c.item.source !== 'chaos_swallowed_error' || c.reported) continue;
      if (c.item.path && item.path && c.item.path !== item.path) continue;
      target = c;
      break;
    }
    if (!target) return false;
    // This card tells the report's story: later pings re-list it while it is
    // unread, and it earns a card of its own only when it happens again.
    state.baseline[item.fp] = item.count || 0;
    target.swallowedCount = shownCount(target);
    target.reported = true;
    target.reportedCount = item.count || 1;
    target.reportedAt = Date.now();
    target.reportedDetail = item.detail || '';
    target.reportedRaw = item.summary || '';
    target.stepper.verify({ detail: 'the page reports the failure now', observed: observedSteps(target) });
    mark(target, 'Page reported the failure', item.detail || '');
    sync(target);
    if (bus && bus.publish) {
      try { bus.publish('incident.verified', { ref: target.fp, measure: 'swallowed → reported', detail: item.detail || '', observed: observedSteps(target) }); } catch (e) { /* bus refused */ }
    }
    startTimer(target, VERIFIED_HOLD_MS, function() { removeCard(target, 'fold'); afterChange(); }, true);
    changed();
    return true;
  }

  function armVerify() {
    var pending = false;
    for (var i = 0; i < state.cards.length; i++) {
      if (!state.cards[i].fixed && canVerify(state.cards[i].item)) { pending = true; break; }
    }
    if (pending && !state.verifyTimer) {
      state.verifyTimer = setTimeout(function() { state.verifyTimer = null; verifyNow(); }, VERIFY_POLL_MS);
    }
  }

  // One 1s tick while anything time-relative is on screen.
  function armTick() {
    if (state.tickTimer) return;
    if (!state.cards.length && !(state.popOpen && state.firingSince)) return;
    state.tickTimer = setTimeout(function() {
      state.tickTimer = null;
      state.cards.forEach(updateAge);
      if (state.popOpen) renderPop();
      armTick();
    }, TICK_MS);
  }

  // ------------------------------------------------------------- chaos HUD

  function swallowedCount() {
    var n = 0;
    for (var i = 0; i < state.cards.length; i++) {
      if (kindOf(state.cards[i]) === 'swallowed') n += shownCount(state.cards[i]);
    }
    return n;
  }

  function where(r) {
    return r.url_pattern ? String(r.url_pattern).replace(/^\^/, '').replace(/\$$/, '') : '';
  }

  function secs(ms) { return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms'; }

  function describeRule(r) {
    var w = where(r);
    var on = w ? ' on ' + w : '';
    switch (r.type) {
      case 'http_error': return ((r.error_codes && r.error_codes.length) ? r.error_codes.join('/') : 'HTTP error') + on;
      case 'latency': return '+' + secs(r.min_latency_ms || 0) + (r.max_latency_ms > r.min_latency_ms ? '–' + secs(r.max_latency_ms) : '') + ' latency' + on;
      case 'rate_limit': return '429' + on;
      default: return String(r.type || 'fault').replace(/_/g, ' ') + on;
    }
  }

  function outcomeOf(rule) {
    if (!rule) return 'affected';
    if (rule.type === 'http_error') return '→ ' + ((rule.error_codes && rule.error_codes.length) ? rule.error_codes.join('/') : 'error') + ' injected';
    if (rule.type === 'latency') return 'held +' + secs(rule.min_latency_ms || 0);
    if (rule.type === 'rate_limit') return '→ 429 injected';
    return String(rule.type).replace(/_/g, ' ');
  }

  function hudState() {
    var snap = state.chaos;
    var rules = (snap && snap.rules) || [];
    if (!rules.length) return null;
    var live = rules.filter(function(r) { return r.enabled !== false; });
    // A rule that has used its max_hits injects nothing more: with only such
    // rules left the HUD says so instead of "Injecting".
    var unspent = live.filter(function(r) { return !(r.max_hits > 0 && (r.applied || 0) >= r.max_hits); });
    var stats = snap.stats || {};
    var hits = stats.affected_count || 0;
    var firing = snap.enabled === true && unspent.length > 0;
    var spent = snap.enabled === true && live.length > 0 && unspent.length === 0;
    // Paused = injection off after this rule set already ran (the engine
    // keeps stats until Clear); staged = rules that never fired.
    var ran = hits > 0 || (stats.total_requests || 0) > 0;
    var recent = (snap.recent || []).slice();
    var newestRule = recent.length && recent[0].rules && recent[0].rules.length ? recent[0].rules[0] : '';
    var lead = null;
    for (var i = 0; i < rules.length; i++) if (rules[i].id === newestRule) lead = rules[i];
    lead = lead || live[0] || rules[0];
    return {
      firing: firing,
      spent: spent,
      armed: !firing && !spent && !ran,
      paused: !firing && !spent && ran,
      mode: firing ? 'firing' : spent ? 'spent' : ran ? 'paused' : 'armed',
      rules: rules.length,
      label: rules.length > 1 ? rules.length + ' rules · ' + describeRule(lead) : describeRule(lead),
      hits: hits,
      swallowed: swallowedCount()
    };
  }

  function hitsText(n) {
    return n === 0 ? 'No matches yet' : plural(n, 'request', 'requests');
  }

  function chaosAction(action, params, cb) {
    if (!core || typeof core.send !== 'function') {
      if (cb) cb('not connected');
      return;
    }
    var id = 'agentloop-' + (++state.chaosReq);
    if (cb) {
      state.pending[id] = cb;
      setTimeout(function() {
        if (state.pending[id]) {
          delete state.pending[id];
          cb('no answer from the proxy');
        }
      }, CTL_TIMEOUT_MS);
    }
    core.send('chaos_request', { request_id: id, action: action, params: params || {} });
  }

  var CTL = {
    enable: { pending: 'Starting…', fail: 'Couldn’t start injection' },
    disable: { pending: 'Pausing…', fail: 'Couldn’t pause injection' },
    clear: { pending: 'Ending…', fail: 'Couldn’t end chaos' }
  };

  // control(action): one HUD control at a time; only that control is
  // disabled while pending; a failure restores the last confirmed state and
  // says so with a Retry.
  // onOk runs only after the proxy confirmed the action.
  function control(action, params, onOk) {
    if (state.ctl) return;
    state.ctl = { action: action, label: (CTL[action] && CTL[action].pending) || 'Working…' };
    state.ctlError = '';
    updateHud();
    chaosAction(action, params, function(err) {
      state.ctl = null;
      if (err) state.ctlError = ((CTL[action] && CTL[action].fail) || 'Couldn’t change chaos') + ' · ' + err;
      updateHud();
      if (state.popOpen) renderPop();
      if (!err && onOk) onOk();
    });
  }

  // endChaos: "Chaos ended · rules removed" is claimed only once the proxy
  // confirmed the clear. A failed or unanswered clear keeps the HUD, with
  // the failure, through control()'s error path.
  function endChaos() {
    var snap = state.chaos;
    if (!snap || !snap.rules || !snap.rules.length || state.ctl) return;
    var saved = { rules: snap.rules.map(stripRule), enabled: snap.enabled === true };
    control('clear', null, function() {
      clearEndUndo();
      state.endUndo = saved;
      saved.steps = saved.rules.map(function(r) { return ['add_rule', { rule: r }]; });
      if (saved.enabled) saved.steps.push(['enable', null]);
      saved.timer = setTimeout(clearEndUndo, UNDO_MS);
      renderEndPill();
    });
  }

  function stripRule(r) {
    var o = {};
    Object.keys(r).forEach(function(k) { if (k !== 'applied') o[k] = r[k]; });
    return o;
  }

  // undoEnd restores the ended rule set one request at a time, each waiting
  // for the proxy's answer: the proxy handles every chaos_request in its own
  // goroutine, so requests sent together can apply out of order. A failed
  // or unanswered step stops the restore and says so on the pill, with a
  // Retry that resumes at that step (the HUD may be gone: no rules yet).
  function undoEnd() {
    var u = state.endUndo;
    if (!u || u.busy || state.ctl) return;
    clearTimeout(u.timer);
    u.busy = true;
    u.error = '';
    state.ctl = { action: 'restore', label: 'Restoring…' };
    renderEndPill();
    updateHud();
    (function next() {
      if (state.endUndo !== u) return;
      if (!u.steps.length) {
        state.ctl = null;
        clearEndUndo();
        updateHud();
        return;
      }
      var step = u.steps[0];
      chaosAction(step[0], step[1], function(err) {
        if (state.endUndo !== u) return;
        if (err) {
          state.ctl = null;
          u.busy = false;
          u.error = 'Couldn’t restore the rules · ' + err;
          u.timer = setTimeout(clearEndUndo, UNDO_MS);
          renderEndPill();
          updateHud();
          return;
        }
        u.steps.shift();
        next();
      });
    })();
  }

  function clearEndUndo() {
    if (state.endUndo) clearTimeout(state.endUndo.timer);
    if (state.endUndo && state.endUndo.busy && state.ctl && state.ctl.action === 'restore') state.ctl = null;
    state.endUndo = null;
    if (endPill) endPill.remove();
    endPill = null;
  }

  function renderEndPill() {
    if (!state.endUndo) return;
    mount();
    if (!endPill || !endPill.isConnected) {
      endPill = el('div', '__dtal-row');
      endPill.id = '__devtool-chaos-ended';
      endPill.style.cssText = 'position:fixed;z-index:' + Z + ';';
      mountRoot.appendChild(endPill);
    }
    var u = state.endUndo;
    endPill.textContent = '';
    if (u.error) {
      var note = el('span', null, u.error);
      note.setAttribute('role', 'alert');
      endPill.appendChild(note);
    } else {
      endPill.appendChild(el('span', null, u.busy ? 'Restoring the rules…' : 'Chaos ended · rules removed'));
    }
    var undo = kit.button({ label: u.error ? 'Retry' : 'Undo', variant: 'ghost', size: 'sm', onClick: undoEnd });
    if (u.busy) undo.disabled = true;
    endPill.appendChild(undo);
    placeFixed(endPill, currentSlot());
  }

  function updateHud() {
    var s = hudState();
    updateLine(s);
    if (!s) {
      if (hud) { hud.remove(); hud = null; announceHud(); }
      closePop();
      return;
    }
    mount();
    if (!hud || !hud.isConnected) {
      hud = el('div');
      hud.id = '__devtool-chaos-hud';
      hud.setAttribute('role', 'group');
      hud.setAttribute('aria-label', 'Chaos testing');
      mountRoot.appendChild(hud);
      wireDrag(hud);
    }
    var prevHits = Number(hud.getAttribute('data-hits') || 0);
    // The HUD re-renders on every pushed count; keep keyboard focus on the
    // control that had it.
    var active = mountRoot.activeElement || document.activeElement;
    var focusRole = active && hud.contains(active) && active.closest('[data-role]') ? active.closest('[data-role]').getAttribute('data-role') : '';
    hud.setAttribute('data-state', s.mode);
    hud.setAttribute('data-hits', String(s.hits));
    hud.textContent = '';

    var ic = el('span', '__dtal-hud-icon');
    ic.appendChild(kit.icon('bolt', 16));
    hud.appendChild(ic);
    hud.appendChild(el('span', '__dtal-hud-state', s.firing ? 'Injecting' : s.spent ? 'Spent · max hits reached' : s.paused ? 'Paused · rules kept' : 'Ready · not injecting'));

    var rule = el('button', '__dtal-hud-rule');
    rule.type = 'button';
    rule.setAttribute('data-role', 'rules');
    rule.setAttribute('aria-expanded', state.popOpen ? 'true' : 'false');
    rule.setAttribute('aria-haspopup', 'dialog');
    rule.title = 'Rules, presets and hit log';
    rule.appendChild(el('span', null, s.label));
    rule.appendChild(kit.icon('chevronDown', 12));
    rule.addEventListener('click', function() { togglePop(); });
    hud.appendChild(rule);

    if (s.firing || s.spent || s.paused) {
      var count = el('span', '__dtal-hud-count', hitsText(s.hits));
      count.setAttribute('data-role', 'hits');
      count.setAttribute('aria-live', 'off');
      if (s.hits !== prevHits && prevHits && motionOn()) count.setAttribute('data-bump', '');
      hud.appendChild(count);
    }
    if (s.swallowed) {
      var sw = kit.chip({ label: s.swallowed + ' without error feedback', tone: 'warning', icon: 'eye' });
      sw.setAttribute('data-role', 'swallowed');
      hud.appendChild(sw);
    }
    if (state.ctlError) {
      var note = el('span', '__dtal-hud-note', state.ctlError);
      note.setAttribute('role', 'alert');
      note.setAttribute('data-role', 'error');
      hud.appendChild(note);
    }

    // The primary control keeps its slot: Start injection / Pause / Resume.
    // Spent rules leave the engine on: the control still pauses it.
    var on = s.firing || s.spent;
    var action = on ? 'disable' : 'enable';
    var label = state.ctl ? state.ctl.label : state.ctlError ? 'Retry' : on ? 'Pause' : s.paused ? 'Resume' : 'Start injection';
    var btn = kit.button({ label: label, icon: on ? 'stop' : 'play', variant: on ? 'secondary' : 'primary', size: 'sm',
      title: on ? 'Stop injecting (rules are kept)' : 'Start injecting these rules',
      onClick: function() { control(action); } });
    btn.setAttribute('data-role', 'primary');
    if (!on) btn.classList.add('__dtal-chaos-btn');
    if (state.ctl) btn.disabled = true;
    hud.appendChild(btn);
    var end = kit.button({ icon: 'x', iconOnly: true, label: 'End chaos and remove rules', variant: 'ghost', size: 'sm', onClick: endChaos });
    end.setAttribute('data-role', 'end');
    if (state.ctl) end.disabled = true;
    hud.appendChild(end);

    if (focusRole) {
      var again = hud.querySelector('[data-role="' + focusRole + '"]');
      if (again && !again.disabled) again.focus();
    }
    placeHud();
    if (state.popOpen && pop) { hud.appendChild(pop); renderPop(); }
  }

  function updateLine(s) {
    if (s && s.firing) {
      if (!state.firingSince) state.firingSince = Date.now();
      mount();
      if (!line || !line.isConnected) {
        line = el('div');
        line.id = '__devtool-chaos-line';
        line.setAttribute('aria-hidden', 'true');
        mountRoot.appendChild(line);
      }
    } else {
      state.firingSince = 0;
      if (line) line.remove();
      line = null;
    }
  }

  // --- placement: never over the host's nav or controls

  var SLOTS = ['bottom-center', 'top-center', 'top-right', 'top-left', 'bottom-right', 'bottom-left'];

  function savedSlot() {
    try { var v = sessionStorage.getItem(SLOT_KEY); return SLOTS.indexOf(v) !== -1 ? v : ''; } catch (e) { return ''; }
  }

  function currentSlot() {
    return (hud && hud.getAttribute('data-slot')) || savedSlot() || 'bottom-center';
  }

  // zoomOf: a host (or a recording) may zoom the root element; fixed
  // positions are then in zoomed CSS px, so the viewport is divided by it.
  function zoomOf() {
    var z = parseFloat(document.documentElement.style.zoom || '1');
    return z > 0 ? z : 1;
  }

  // slotRect: where a slot puts a w×h box, in the mount's CSS px. Used to
  // probe for host controls and to snap a drag; placement itself anchors to
  // the viewport edges (placeFixed) so zoom and resizes cannot push it off.
  // bottomBand: a bottom-centre HUD shares the bottom edge with the card
  // stack (bottom right). With cards showing it centres in the space left of
  // the stack instead of sliding under it; returns that left edge in mount
  // px, or -1 when plain centring is clear.
  function bottomBand(slot, w) {
    if (slot !== 'bottom-center' || !stack || !state.cards.length || !stack.getBoundingClientRect) return -1;
    var z = zoomOf();
    var sr = stack.getBoundingClientRect();
    if (!sr.width || !sr.height) return -1;
    var vw = (window.innerWidth || 1024) / z;
    var free = sr.left / z - 16;
    if ((vw + w) / 2 <= free) return -1;
    var left = Math.round((free - w) / 2);
    return left >= 16 ? left : -1;
  }

  function slotRect(slot, w, h) {
    var z = zoomOf();
    var ins = kit.layout.safeInsets({ gap: 16 });
    var vw = (window.innerWidth || 1024) / z;
    var vh = (window.innerHeight || 768) / z;
    var top = slot.indexOf('top') === 0 ? ins.top : vh - ins.bottom - h;
    var band = bottomBand(slot, w);
    var left = band >= 0 ? band : slot.indexOf('center') !== -1 ? Math.round((vw - w) / 2) : slot.indexOf('right') !== -1 ? vw - ins.right - w : ins.left;
    return { left: Math.max(8, left), top: Math.max(8, top), width: w, height: h };
  }

  function hostDoc() {
    try {
      var f = frameContext && frameContext.contentFrame && frameContext.contentFrame();
      if (f && f.contentDocument) { var r = f.getBoundingClientRect(); return { doc: f.contentDocument, x: r.left, y: r.top }; }
    } catch (e) { /* cross-origin */ }
    return { doc: document, x: 0, y: 0 };
  }

  var INTERACTIVE = 'a,button,input,select,textarea,summary,label,nav,header,[role="button"],[role="link"],[role="tab"],[role="navigation"],[contenteditable="true"]';

  // covers(rect): does this rect sit over a host control or nav? Probed with
  // elementFromPoint along the rect; agnt's own chrome does not count.
  function covers(rect) {
    var h = hostDoc();
    if (!h.doc.elementFromPoint) return false;
    var z = zoomOf();
    var ys = [(rect.top + rect.height / 2) * z];
    for (var i = 0; i <= 4; i++) {
      var x = (rect.left + 6 + (rect.width - 12) * i / 4) * z;
      for (var j = 0; j < ys.length; j++) {
        var hit = null;
        try { hit = h.doc.elementFromPoint(x - h.x, ys[j] - h.y); } catch (e) { hit = null; }
        if (!hit || hit.id === '__devtool-root' || (hit.closest && hit.closest('[id^="__devtool"]'))) continue;
        if (hit.closest && hit.closest(INTERACTIVE + ',h1,h2')) return true;
      }
    }
    return false;
  }

  function collides(rect) {
    var others = [stack, byId('__devtool-indicator')];
    for (var i = 0; i < others.length; i++) {
      var o = others[i];
      if (!o || !o.getBoundingClientRect) continue;
      var r = o.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      var zz = zoomOf();
      var q = { left: rect.left * zz, top: rect.top * zz, right: (rect.left + rect.width) * zz, bottom: (rect.top + rect.height) * zz };
      if (q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top) return true;
    }
    return false;
  }

  function pickSlot(w, h) {
    var saved = savedSlot();
    if (saved) return saved; // the user's own choice wins
    var order = ['bottom-center', 'top-center', 'top-right'];
    if (state.modeOpen) order = ['top-right', 'top-center', 'bottom-right'];
    var cur = hud && hud.getAttribute('data-slot');
    if (cur && order.indexOf(cur) !== -1) order = [cur].concat(order.filter(function(s) { return s !== cur; }));
    for (var i = 0; i < order.length; i++) {
      var r = slotRect(order[i], w, h);
      if (!covers(r) && !collides(r)) return order[i];
    }
    return order[0];
  }

  // placeFixed anchors a node to the slot's viewport edges (top/bottom,
  // left/right, or centred with translate), clear of the safe insets.
  function placeFixed(node, slot) {
    var z = zoomOf();
    var ins = kit.layout.safeInsets({ gap: 16 });
    var st = node.style;
    st.top = st.bottom = st.left = st.right = 'auto';
    st.translate = '';
    if (slot.indexOf('top') === 0) st.top = Math.round(ins.top / z) + 'px';
    else st.bottom = Math.round(ins.bottom / z) + 'px';
    var band = bottomBand(slot, node.offsetWidth || 460);
    if (band >= 0) st.left = band + 'px';
    else if (slot.indexOf('center') !== -1) { st.left = '50%'; st.translate = '-50% 0'; }
    else if (slot.indexOf('right') !== -1) st.right = Math.round(ins.right / z) + 'px';
    else st.left = Math.round(ins.left / z) + 'px';
    node.setAttribute('data-slot', slot);
  }

  // Tells agnt's button that the bar appeared, moved or went, so it keeps off it.
  function announceHud() {
    try { document.dispatchEvent(new CustomEvent('devtool:chaos-hud')); } catch (e) { /* old engines */ }
  }

  function placeHud() {
    if (!hud || hud.hasAttribute('data-dragging')) return;
    var slot = pickSlot(hud.offsetWidth || 460, hud.offsetHeight || 40);
    var moved = hud.getAttribute('data-slot') !== slot;
    placeFixed(hud, slot);
    if (moved) announceHud();
    if (pop) placePop();
    if (endPill) placeFixed(endPill, slot);
  }

  function wireDrag(node) {
    var start = null;
    node.addEventListener('pointerdown', function(e) {
      if (e.button !== 0 || (e.target.closest && e.target.closest('button, #__devtool-chaos-pop'))) return;
      var r = node.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false, id: e.pointerId };
    });
    node.addEventListener('pointermove', function(e) {
      if (!start) return;
      var dx = e.clientX - start.x;
      var dy = e.clientY - start.y;
      if (!start.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      if (!start.moved) {
        start.moved = true;
        node.setAttribute('data-dragging', '');
        try { node.setPointerCapture(start.id); } catch (err) { /* jsdom */ }
      }
      var z = zoomOf();
      node.style.right = node.style.bottom = 'auto';
      node.style.translate = '';
      node.style.left = Math.round((start.left + dx) / z) + 'px';
      node.style.top = Math.round((start.top + dy) / z) + 'px';
    });
    var end = function() {
      if (!start) return;
      var moved = start.moved;
      start = null;
      if (!moved) return;
      node.removeAttribute('data-dragging');
      snapHud();
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
  }

  // snapHud: a dropped HUD snaps to the nearest of six edge slots, and the
  // slot is remembered for this tab.
  function snapHud() {
    var z = zoomOf();
    var b = hud.getBoundingClientRect();
    var r = { left: b.left / z, top: b.top / z, width: b.width / z, height: b.height / z };
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    var best = SLOTS[0];
    var bestD = Infinity;
    SLOTS.forEach(function(s) {
      var q = slotRect(s, r.width || 420, r.height || 40);
      var d = Math.pow(q.left + q.width / 2 - cx, 2) + Math.pow(q.top + q.height / 2 - cy, 2);
      if (d < bestD) { bestD = d; best = s; }
    });
    setSlot(best);
  }

  function setSlot(slot) {
    if (SLOTS.indexOf(slot) === -1) return false;
    try { sessionStorage.setItem(SLOT_KEY, slot); } catch (e) { /* storage blocked: lasts until reload */ }
    if (hud) {
      placeFixed(hud, slot);
      if (pop) placePop();
    }
    return true;
  }

  // --- popover: rules, presets, hit log

  function togglePop(open) {
    var show = open === undefined ? !state.popOpen : open;
    if (show) openPop(); else closePop();
  }

  function openPop() {
    if (!hud) return;
    state.popOpen = true;
    mount();
    if (!pop || !pop.isConnected) {
      pop = el('div');
      pop.id = '__devtool-chaos-pop';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', 'Chaos rules');
      pop.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') { e.stopPropagation(); closePop(); var b = hud && hud.querySelector('[data-role="rules"]'); if (b) b.focus(); }
      });
    }
    hud.appendChild(pop);
    var b = hud.querySelector('[data-role="rules"]');
    if (b) b.setAttribute('aria-expanded', 'true');
    renderPop();
    armTick();
  }

  function closePop() {
    state.popOpen = false;
    if (pop) pop.remove();
    pop = null;
    var b = hud && hud.querySelector('[data-role="rules"]');
    if (b) b.setAttribute('aria-expanded', 'false');
  }

  // The popover lives inside the HUD, opening away from the edge the HUD is
  // docked to, so it follows the HUD through zoom, resize and drags.
  function placePop() {
    if (!pop || !hud) return;
    var slot = currentSlot();
    var st = pop.style;
    st.top = st.bottom = st.left = st.right = 'auto';
    st.translate = '';
    if (slot.indexOf('top') === 0) st.top = 'calc(100% + 8px)'; else st.bottom = 'calc(100% + 8px)';
    if (slot.indexOf('center') !== -1) { st.left = '50%'; st.translate = '-50% 0'; }
    else if (slot.indexOf('right') !== -1) st.right = '0';
    else st.left = '0';
  }

  function renderPop() {
    if (!pop) return;
    var snap = state.chaos || { rules: [] };
    var rules = snap.rules || [];
    var s = hudState();
    var act = mountRoot.activeElement || document.activeElement;
    var focusKey = act && pop.contains(act) ? keyOf(act) : '';
    pop.textContent = '';
    var hd = el('div', '__dtal-pop-h');
    hd.appendChild(el('span', '__dtal-pop-title', 'Chaos rules'));
    var sub = s ? (s.firing ? (state.firingSince ? 'firing for ' + span(Date.now() - state.firingSince) : 'firing') :
      s.paused ? 'paused' : 'not injecting yet') : '';
    hd.appendChild(el('span', '__dtal-pop-sub', sub + (s ? ' · ' + hitsText(s.hits).toLowerCase() + ' this run' : '')));
    pop.appendChild(hd);

    if (!rules.length) pop.appendChild(el('div', '__dtal-pop-empty', 'No rules. Pick a preset or ask your AI to add one.'));
    rules.forEach(function(r) {
      var row = el('div', '__dtal-rule');
      row.setAttribute('data-rule', r.id);
      if (r.enabled === false) row.setAttribute('data-off', '');
      var sw = el('button', '__dtal-switch');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-checked', r.enabled === false ? 'false' : 'true');
      sw.setAttribute('aria-label', (r.enabled === false ? 'Enable ' : 'Disable ') + describeRule(r));
      sw.addEventListener('click', function() {
        sw.disabled = true;
        chaosAction('toggle_rule', { rule_id: r.id, enabled: r.enabled === false }, function(err) {
          sw.disabled = false;
          if (err) state.ctlError = 'Couldn’t change the rule · ' + err;
          updateHud();
        });
      });
      row.appendChild(sw);
      var desc = el('div', '__dtal-rule-desc', describeRule(r));
      if (r.probability && r.probability < 1) desc.textContent += ' · ' + Math.round(r.probability * 100) + '%';
      row.appendChild(desc);
      row.appendChild(el('span', '__dtal-rule-hits', hitsText(r.applied || 0).replace('No matches yet', 'no hits')));
      row.appendChild(kit.button({ icon: 'trash', iconOnly: true, label: 'Remove rule ' + describeRule(r), variant: 'ghost', size: 'sm',
        onClick: function() { chaosAction('remove_rule', { rule_id: r.id }, function(err) { if (err) { state.ctlError = 'Couldn’t remove the rule · ' + err; updateHud(); } }); } }));
      pop.appendChild(row);
    });

    pop.appendChild(el('div', '__dtal-pop-sec', 'Presets'));
    var pr = el('div', '__dtal-pop-row');
    PRESETS.forEach(function(p) {
      pr.appendChild(kit.button({ label: p[1], variant: 'secondary', size: 'sm', title: 'Replace the rules with the ' + p[0] + ' preset',
        onClick: function() { chaosAction('preset', { name: p[0] }, function(err) { if (err) { state.ctlError = 'Couldn’t apply ' + p[1] + ' · ' + err; updateHud(); } }); } }));
    });
    pop.appendChild(pr);

    pop.appendChild(el('div', '__dtal-pop-sec', 'Hit log'));
    var recent = (snap.recent || []).slice(0, HIT_LOG_SHOWN);
    if (!recent.length) pop.appendChild(el('div', '__dtal-pop-empty', s && s.firing ? 'No request has matched yet.' : 'Injected requests appear here.'));
    else {
      var ul = el('ul', '__dtal-hits');
      recent.forEach(function(hit) {
        var ruleObj = null;
        for (var i = 0; i < rules.length; i++) if (hit.rules && rules[i].id === hit.rules[0]) ruleObj = rules[i];
        var li = el('li', '__dtal-hit');
        li.appendChild(el('span', '__dtal-hit-path', (hit.method || 'GET') + ' ' + hit.path));
        li.appendChild(el('span', '__dtal-hit-out', outcomeOf(ruleObj)));
        li.appendChild(el('span', '__dtal-hit-age', rel(Date.now() - hit.at)));
        ul.appendChild(li);
      });
      pop.appendChild(ul);
    }
    if (s && s.swallowed) pop.appendChild(el('div', '__dtal-pop-empty', s.swallowed + ' of these drew no error from the page.'));

    var foot = el('div', '__dtal-pop-row');
    foot.style.marginTop = '12px';
    if (s) {
      foot.appendChild(kit.button({ label: s.firing ? 'Pause all' : s.paused ? 'Resume' : 'Start injection', variant: s.firing ? 'secondary' : 'primary', size: 'sm',
        onClick: function() { control(s.firing ? 'disable' : 'enable'); } }));
      foot.appendChild(kit.button({ label: 'Clear rules', variant: 'ghost', size: 'sm', onClick: function() { closePop(); endChaos(); } }));
    }
    pop.appendChild(foot);
    if (focusKey) {
      var btns = pop.querySelectorAll('button');
      for (var b = 0; b < btns.length; b++) if (keyOf(btns[b]) === focusKey) { btns[b].focus(); break; }
    }
    placePop();
  }

  // keyOf(button): a stable identity for a popover control across re-renders.
  function keyOf(node) {
    var row = node.closest && node.closest('[data-rule]');
    var what = node.classList && node.classList.contains('__dtal-switch') ? 'switch' : (node.getAttribute('aria-label') || node.textContent);
    return (row ? row.getAttribute('data-rule') : '') + '|' + what;
  }

  // ------------------------------------------------------------- wiring

  function handle(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'agent_loop') {
      var p = msg.payload || {};
      if (p.kind === 'incident') onIncident(p);
      else if (p.kind === 'pulled') onPulled(p);
      else if (p.kind === 'resolved') onResolved(p);
    } else if (msg.type === 'chaos_state') {
      state.chaos = msg.payload || null;
      updateHud();
    } else if (msg.type === 'chaos_response' && typeof msg.request_id === 'string' && msg.request_id.indexOf('agentloop-') === 0) {
      var cb = state.pending[msg.request_id];
      delete state.pending[msg.request_id];
      if (msg.result && !msg.error) state.chaos = msg.result;
      if (cb) cb(msg.error || null);
      else updateHud();
    }
  }

  if (core && typeof core.onMessage === 'function') core.onMessage(handle);
  // A page opened while chaos is already armed learns it on connect.
  if (core && typeof core.onConnected === 'function') {
    core.onConnected(function(connected) { if (connected) chaosAction('status'); });
  }
  if (bus && typeof bus.on === 'function') {
    bus.on('agent.exec', onAgentAction);
    bus.on('agent.tool', function(ev) { if (ev.action === 'call') onAgentAction(ev); });
  }
  document.addEventListener('devtool:mode', function(e) {
    state.modeOpen = !!(e.detail && e.detail.open);
    placeHud();
  });
  window.addEventListener('resize', function() { placeHud(); placeStack(); });

  window.__devtool_agentloop = {
    handle: handle,
    dismiss: dismiss,
    hide: hide,
    reopen: reopen,
    verifyNow: verifyNow,
    // Visible cards (automation contract).
    cards: function() {
      return state.cards.map(function(c) {
        return { fp: c.fp, kind: kindOf(c), title: titleOf(c), detail: detailOf(c), count: shownCount(c),
          delivery: c.delivery, pulled: c.pulled, fixed: c.fixed, fixedStatus: c.fixedStatus, reported: !!c.reported,
          resolvedBy: c.resolvedBy || '', stage: c.stepper ? c.stepper.stage() : '' };
      });
    },
    // Every incident shown on this page, newest first, including hidden and
    // folded ones, with its timeline: the panel's Incidents list.
    incidents: incidents,
    incident: function(fp) { var h = state.history[fp]; return h && h.card ? snapshotOf(h.card) : null; },
    onChange: function(fn) {
      if (typeof fn !== 'function') return function() {};
      state.listeners.push(fn);
      return function() { var i = state.listeners.indexOf(fn); if (i !== -1) state.listeners.splice(i, 1); };
    },
    // Focus the newest card (a keyboard path for the panel's commands).
    focusLatest: function() {
      var c = state.cards[state.cards.length - 1];
      if (!c || !c.el) return false;
      c.el.focus();
      return true;
    },
    openErrors: openErrors,
    copyText: function(fp) { var h = state.history[fp]; return h && h.card ? copyText(h.card) : ''; },
    hud: hudState,
    chaos: {
      start: function() { control('enable'); },
      pause: function() { control('disable'); },
      end: endChaos,
      undoEnd: undoEnd,
      openRules: function() { togglePop(true); },
      closeRules: function() { togglePop(false); },
      setSlot: setSlot,
      slot: currentSlot
    }
  };
})();
