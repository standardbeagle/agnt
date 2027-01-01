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
window.__devtool_part('ui-kit', [
  'ui-kit/icons', 'ui-kit/kit-styles', 'ui-kit/controls', 'ui-kit/activity', 'ui-kit/spotlight',
  'ui-kit/activity-frames', 'ui-kit/stepper', 'ui-kit/layout', 'ui-kit/roving', 'ui-kit/mode-shell'
], function(
  icons, kitStyles, controls, activity, spotlight, activityFrames, stepper, layout, roving, modeShell
) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Install
  // ---------------------------------------------------------------------------
  var kit = {
    version: 1,
    css: kitStyles.css,
    adopt: kitStyles.adopt,
    icon: icons.icon,
    iconSvg: icons.iconSvg,
    icons: function() { return Object.keys(icons.ICONS); },
    button: controls.button,
    chip: controls.chip,
    kbd: controls.kbd,
    keyLabels: controls.keyLabels,
    isMac: controls.isMac,
    statusRow: controls.statusRow,
    stepper: stepper.stepper,
    modeShell: modeShell.modeShell,
    roving: roving.roving,
    collapse: layout.collapse,
    layout: { safeInsets: layout.safeInsets, place: layout.place, placeNear: layout.placeNear },
    spotlight: spotlight.spotlight,
    describeExec: activityFrames.describeExec,
    describeTool: activityFrames.describeTool
  };

  window.__devtoolKit = kit;
  window.__devtool_activity = activity.activity;

  kitStyles.adopt(kitStyles.defaultRoot());
  if (!activityFrames.subscribe()) {
    // core may finish wiring after us in odd embeddings; try again at ready.
    var retry = function() { activityFrames.subscribe(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', retry);
    else setTimeout(retry, 0);
  }
});

window.__devtool_part.start(function() {
  var T = window.__devtoolTokens;
  if (window.__devtoolKit) return;
  if (!T) {
    // ui-tokens loads first in every bundle; without it there is no kit.
    console.error('[DevTool] ui-kit: __devtoolTokens missing; kit not installed');
    return;
  }
  return true;
});
