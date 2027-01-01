// The indicator button: its rings, its activity states and its traffic pings.
window.__devtool_part('indicator/indicator-button', [
  'indicator/output-preview', 'indicator/button-placement', 'indicator/connection'
], function(
  outputPreview, buttonPlacement, connection
) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var STYLES = I.STYLES;
  var ICONS = I.ICONS;
  var getInMount = I.getInMount;
  var styleTarget = I.styleTarget;
  var state = I.state;

  function createBug() {
    var bug = document.createElement('div');
    bug.style.cssText = STYLES.bug;
    bug.style.left = state.position.x + 'px';
    bug.style.bottom = state.position.y + 'px';
    bug.innerHTML = ICONS.logo;

    // Activity ring (pulses when AI is working)
    var ring = document.createElement('div');
    ring.id = '__devtool-activity-ring';
    ring.style.cssText = STYLES.activityRing;
    bug.appendChild(ring);

    // Activity ripples — two staggered expanding rings, animated only while
    // the AI is active (classes toggled in setActivityState)
    for (var ri = 1; ri <= 2; ri++) {
      var ripple = document.createElement('div');
      ripple.id = '__devtool-ripple-' + ri;
      ripple.className = '__devtool-ripple';
      ripple.style.cssText = STYLES.activityRipple;
      bug.appendChild(ripple);
    }

    // Chaos storm ring + badge (visible only while chaos mode is enabled)
    var chaosRing = document.createElement('div');
    chaosRing.id = '__devtool-chaos-ring';
    chaosRing.style.cssText = STYLES.chaosRing;
    bug.appendChild(chaosRing);

    var chaosBadge = document.createElement('div');
    chaosBadge.id = '__devtool-chaos-badge';
    chaosBadge.style.cssText = STYLES.chaosBadge;
    chaosBadge.textContent = '⛈';
    chaosBadge.title = 'Chaos mode active — failures are being injected';
    bug.appendChild(chaosBadge);

    // Open-incident count from agent-loop's incidents(); hidden at zero.
    var incidentBadge = document.createElement('span');
    incidentBadge.id = '__devtool-incident-badge';
    incidentBadge.className = '__devtool-incident-badge';
    incidentBadge.hidden = true;
    bug.appendChild(incidentBadge);
    state.incidentBadge = incidentBadge;

    // Inject CSS animation for pulse effect
    injectActivityAnimation();

    // Status indicator. Painted through the same applyDotState path the live
    // updates use, so the initial render can never disagree with a later one.
    var dot = document.createElement('div');
    dot.id = '__devtool-status';
    dot.style.cssText = STYLES.statusDot;
    dot.setAttribute('role', 'img');
    connection.applyDotState(dot, connection.currentConnectionState());
    bug.appendChild(dot);

    // Entrance animation, then idle breathing
    bug.classList.add('__devtool-entrance');
    bug.addEventListener('animationend', function handler() {
      bug.classList.remove('__devtool-entrance');
      if (!state.isActive) {
        bug.classList.add('__devtool-breathe');
      }
      bug.removeEventListener('animationend', handler);
    });

    // Drag and click handling
    bug.addEventListener('mousedown', buttonPlacement.handleDragStart);
    bug.addEventListener('mouseenter', function() {
      if (!state.isDragging) {
        bug.style.transform = 'scale(1.08)';
      }
    });
    bug.addEventListener('mouseleave', function() {
      if (!state.isDragging) {
        bug.style.transform = 'scale(1)';
      }
    });

    state.bug = bug;
    state.container.appendChild(bug);
  }

  // Inject CSS keyframes for activity animation
  function injectActivityAnimation() {
    // Dedupe against the appropriate target: shadow root or document.head.
    // getInMount resolves to the correct scope automatically.
    if (getInMount('__devtool-activity-style')) return;

    var AV = (window.__devtoolTokens && window.__devtoolTokens.vars) ||
      { shieldOuter: 'rgba(0,0,0,0.4)', agentBg: 'rgba(34,211,238,0.2)', elev3: '0 10px 30px rgba(0,0,0,0.3)' };
    var style = document.createElement('style');
    style.id = '__devtool-activity-style';
    style.textContent = [
      // Entrance animation - spring bounce with rotation
      '@keyframes __devtool-entrance {',
      '  0% { transform: scale(0) rotate(-180deg); opacity: 0; }',
      '  50% { transform: scale(1.12) rotate(8deg); opacity: 1; }',
      '  70% { transform: scale(0.96) rotate(-3deg); }',
      '  100% { transform: scale(1) rotate(0deg); }',
      '}',
      '.__devtool-entrance {',
      // will-change scoped to the class so it is only present during the
      // 0.6s entrance animation; the class is removed on animationend above.
      '  will-change: transform, opacity;',
      '  animation: __devtool-entrance 0.6s cubic-bezier(0.34, 1.56, 0.64, 1) both;',
      '}',
      // Idle is still: the class stays for callers, but the bug no longer
      // glows when nothing is happening (motion is reserved for state).
      '.__devtool-breathe { animation: none; }',
      // Orbital ring - rotating glow
      // Spinning arc + throb. The arc (transparent border sides) makes the
      // rotation visible; the scale throb pulses the radius so the ring both
      // spins and breathes, clearly signalling "agent working".
      '@keyframes __devtool-orbit {',
      '  0% { transform: rotate(0deg) scale(1); }',
      '  50% { transform: rotate(180deg) scale(1.14); }',
      '  100% { transform: rotate(360deg) scale(1); }',
      '}',
      '.__devtool-active {',
      // Toggled via setActivityState(true/false) in indicator.js; will-change
      // is scoped to the class and removed when the class is removed, so GPU
      // memory is reclaimed when the activity ring is idle.
      '  will-change: transform;',
      '  animation: __devtool-orbit 1s linear infinite;',
      '}',
      // Bug active pulse - scale + shadow throb
      // Agent session busy: an agent-hue halo breathes outside the shield.
      '@keyframes __devtool-active-pulse {',
      '  0%, 100% { box-shadow: 0 0 0 1px ' + AV.shieldOuter + ', 0 0 0 3px ' + AV.agentBg + ', ' + AV.elev3 + '; }',
      '  50% { box-shadow: 0 0 0 1px ' + AV.shieldOuter + ', 0 0 0 7px ' + AV.agentBg + ', ' + AV.elev3 + '; }',
      '}',
      '.__devtool-bug-active {',
      // Toggled via setActivityState(true/false); removed when idle so the
      // bug bug does not keep a compositor layer around when not pulsing.
      '  will-change: transform;',
      '  animation: __devtool-active-pulse 2s ease-in-out infinite !important;',
      '}',
      // Activity ripples - sonar-style expanding rings emitted while active
      '@keyframes __devtool-ripple-out {',
      '  0% { transform: scale(1); opacity: 0.55; }',
      '  100% { transform: scale(2.1); opacity: 0; }',
      '}',
      '.__devtool-ripple-active-1 {',
      '  will-change: transform, opacity;',
      '  animation: __devtool-ripple-out 1.8s cubic-bezier(0.25, 0.6, 0.4, 1) infinite;',
      '}',
      '.__devtool-ripple-active-2 {',
      '  will-change: transform, opacity;',
      '  animation: __devtool-ripple-out 1.8s cubic-bezier(0.25, 0.6, 0.4, 1) 0.9s infinite;',
      '}',
      // One-shot traffic ping - a quick ripple when proxied requests flow
      '@keyframes __devtool-traffic-ping {',
      '  0% { transform: scale(1); opacity: 0.5; border-color: ' + TOKENS.colors.primary + '; }',
      '  100% { transform: scale(1.9); opacity: 0; border-color: ' + TOKENS.colors.primary + '; }',
      '}',
      '.__devtool-traffic-ping {',
      '  animation: __devtool-traffic-ping 0.7s ease-out 1;',
      '}',
      // Chaos storm ring - counter-rotating dashed ring with electric flicker
      '@keyframes __devtool-chaos-spin {',
      '  0% { transform: rotate(0deg); }',
      '  100% { transform: rotate(-360deg); }',
      '}',
      '@keyframes __devtool-chaos-flicker {',
      '  0%, 100% { box-shadow: 0 0 12px rgba(168,85,247,0.45); border-color: ' + TOKENS.colors.chaos + '; }',
      '  30% { box-shadow: 0 0 22px rgba(124,58,237,0.7); border-color: ' + TOKENS.colors.chaosDeep + '; }',
      '  55% { box-shadow: 0 0 14px rgba(236,72,153,0.5); border-color: #ec4899; }',
      '  80% { box-shadow: 0 0 26px rgba(168,85,247,0.65); border-color: ' + TOKENS.colors.chaos + '; }',
      '}',
      '.__devtool-chaos-active {',
      '  will-change: transform;',
      '  animation: __devtool-chaos-spin 6s linear infinite, __devtool-chaos-flicker 2.2s ease-in-out infinite;',
      '}',
      // Chaos badge wobble - the storm marker sways like weather
      '@keyframes __devtool-chaos-wobble {',
      '  0%, 100% { transform: rotate(-8deg) scale(1); }',
      '  50% { transform: rotate(8deg) scale(1.12); }',
      '}',
      // Open-incident count: top-right of the bug, kit tone colours, a
      // shield ring so it reads on any page.
      '.__devtool-incident-badge { position: absolute; top: -5px; right: -5px; min-width: 18px; height: 18px; padding: 0 5px; box-sizing: border-box;' +
        ' display: inline-flex; align-items: center; justify-content: center; border-radius: 9px; pointer-events: none;' +
        ' font: 700 11px/18px ' + ((window.__devtoolTokens && window.__devtoolTokens.font.sans) || 'system-ui, sans-serif') + '; font-variant-numeric: tabular-nums;' +
        ' color: ' + (AV.onTone || '#fff') + '; background: ' + (AV.dangerFg || '#dc2626') + '; box-shadow: 0 0 0 2px ' + (AV.surfaceInset || '#fff') + ', 0 0 0 3px ' + AV.shieldOuter + '; }',
      '.__devtool-incident-badge[hidden] { display: none; }',
      '.__devtool-incident-badge[data-tone="chaos"] { background: ' + (AV.chaosFg || '#c026d3') + '; }',
      '.__devtool-incident-badge[data-tone="agent"] { background: ' + (AV.agentFg || '#0891b2') + '; }',
      '.__devtool-chaos-badge-on {',
      '  animation: __devtool-chaos-wobble 1.6s ease-in-out infinite;',
      '}',
      // Disconnected - bug desaturates and dims, dot blinks urgently
      '.__devtool-disconnected {',
      '  filter: grayscale(0.75) brightness(0.85);',
      '  transition: filter 0.4s ease;',
      '}',
      // Disconnected: urgent blink, and it stays inside the dim intensity band
      // this state owns (base opacity 0.6) so motion and intensity agree.
      '@keyframes __devtool-dot-blink {',
      '  0%, 100% { opacity: 0.6; transform: scale(1); }',
      '  50% { opacity: 0.18; transform: scale(0.82); }',
      '}',
      '.__devtool-dot-lost {',
      '  animation: __devtool-dot-blink 0.9s ease-in-out infinite;',
      '}',
      // Reconnecting: slower, gentler pulse in the mid intensity band, so
      // "still trying" is never mistaken for "gave up".
      '@keyframes __devtool-dot-retry-pulse {',
      '  0%, 100% { opacity: 0.82; transform: scale(1); }',
      '  50% { opacity: 0.5; transform: scale(0.94); }',
      '}',
      '.__devtool-dot-retry {',
      '  animation: __devtool-dot-retry-pulse 1.8s ease-in-out infinite;',
      '}',
      // Under prefers-reduced-motion the states must still be distinguishable,
      // so drop the animation and pin each band's static intensity instead.
      '@media (prefers-reduced-motion: reduce) {',
      '  .__devtool-dot-lost { animation: none; opacity: 0.6; }',
      '  .__devtool-dot-retry { animation: none; opacity: 0.82; }',
      '}',
      // Reconnected - one-shot green shockwave + dot pop
      '@keyframes __devtool-reconnect-flash {',
      '  0% { box-shadow: 0 10px 40px rgba(0,0,0,0.15), 0 0 0 0 rgba(34,197,94,0.65); }',
      '  100% { box-shadow: 0 10px 40px rgba(0,0,0,0.15), 0 0 0 22px rgba(34,197,94,0); }',
      '}',
      '.__devtool-reconnect-flash {',
      '  animation: __devtool-reconnect-flash 0.8s ease-out 1;',
      '}',
      '@keyframes __devtool-dot-pop {',
      '  0% { transform: scale(1); }',
      '  45% { transform: scale(1.65); }',
      '  100% { transform: scale(1); }',
      '}',
      '.__devtool-dot-pop {',
      '  animation: __devtool-dot-pop 0.5s cubic-bezier(0.34, 1.56, 0.64, 1) 1;',
      '}',
      // Output preview throbber - live spinner line, pulses while updating
      '@keyframes __devtool-throbber-pulse {',
      '  0%, 100% { opacity: 1; }',
      '  50% { opacity: 0.55; }',
      '}',
      '.__devtool-throbber-live {',
      '  animation: __devtool-throbber-pulse 1.2s ease-in-out infinite;',
      '}'
    ].join('\n');
    // Append to the shadow root (if active) so the keyframes/classes apply
    // to the indicator UI inside the shadow boundary. Falls back to
    // document.head when the UI mounts on document.body.
    styleTarget().appendChild(style);
  }

  // Set activity state (called when AI tool becomes active/idle)
  function setActivityState(isActive) {
    state.isActive = isActive;
    var ring = getInMount('__devtool-activity-ring');
    var bug = state.bug;
    var ripple1 = getInMount('__devtool-ripple-1');
    var ripple2 = getInMount('__devtool-ripple-2');

    if (isActive) {
      if (bug) {
        bug.classList.remove('__devtool-breathe');
        bug.classList.add('__devtool-bug-active');
      }
      if (ring) {
        ring.classList.add('__devtool-active');
        ring.style.opacity = '1';
      }
      if (ripple1) ripple1.classList.add('__devtool-ripple-active-1');
      if (ripple2) ripple2.classList.add('__devtool-ripple-active-2');
    } else {
      if (bug) {
        bug.classList.remove('__devtool-bug-active');
        bug.classList.add('__devtool-breathe');
      }
      if (ring) {
        ring.classList.remove('__devtool-active');
        ring.style.opacity = '0';
      }
      if (ripple1) ripple1.classList.remove('__devtool-ripple-active-1');
      if (ripple2) ripple2.classList.remove('__devtool-ripple-active-2');
      outputPreview.hideOutputPreview();
    }
  }

  // Toggle the chaos-mode visuals on the bug: counter-rotating dashed storm
  // ring with electric flicker plus a wobbling storm badge. Driven by
  // chaos_state pushes, so MCP/hub changes light it up too.
  function setChaosIndicator(enabled) {
    var ring = getInMount('__devtool-chaos-ring');
    var badge = getInMount('__devtool-chaos-badge');

    if (ring) {
      if (enabled) {
        ring.classList.add('__devtool-chaos-active');
        ring.style.opacity = '1';
      } else {
        ring.classList.remove('__devtool-chaos-active');
        ring.style.opacity = '0';
      }
    }
    if (badge) {
      badge.style.display = enabled ? 'flex' : 'none';
      if (enabled) badge.classList.add('__devtool-chaos-badge-on');
      else badge.classList.remove('__devtool-chaos-badge-on');
    }
  }

  // One-shot traffic ping: quick indigo ripple when proxied requests flow.
  // Reuses ripple-1 only when the sustained activity animation isn't running.
  var trafficPingArmed = true;
  function fireTrafficPing() {
    if (state.isActive || !trafficPingArmed) return;
    var ripple = getInMount('__devtool-ripple-1');
    if (!ripple) return;
    trafficPingArmed = false;
    ripple.classList.add('__devtool-traffic-ping');
    setTimeout(function() {
      ripple.classList.remove('__devtool-traffic-ping');
      trafficPingArmed = true;
    }, 750);
  }

  return {
    createBug: createBug,
    setActivityState: setActivityState,
    setChaosIndicator: setChaosIndicator,
    fireTrafficPing: fireTrafficPing
  };
});
