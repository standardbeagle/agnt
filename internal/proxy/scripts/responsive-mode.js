// Responsive mode for DevTool — interactive responsive workbench.
//
// A 4th indicator mode (beside sketch/design). Opens a full-viewport workbench
// that shows the live page at a controllable width on a centred stage. Every
// width control (preset chips, numeric field, both edge handles, ruler ticks,
// keyboard) and the agent's setWidth() funnel through ONE applyWidth(), so
// human- and agent-driven changes share a single source of truth.
//
// Two measurement tiers keep every readout honest:
//   live    — measurePage() (page scrollWidth vs its innerWidth) runs on the
//             same animation frame as every width change, so the toolbar
//             field, the ruler's edge chip, the headline, the meter and the
//             hatched SPILL growing out of the device's right edge always show
//             the same width while you drag.
//   settled — 250ms after the width stops changing, the detectors run and the
//             findings collapse into root causes (clusterCauses). Causes,
//             outlines, callouts and the send payload are committed together,
//             stamped with the width they were measured at.
//
// The chrome is the shared kit: kit.modeShell for the header (close/Escape,
// focus, Mod+Enter), kit.button/chip/icon, kit.stepper for the receipt, the
// token type ramp, material and motion. The workbench follows the host's
// light or dark scheme (tokens.vars); only the stage canvas behind the device
// is a fixed step darker or lighter than the chrome.
//
// Geometry is computed in CSS px of the shell document. getBoundingClientRect
// returns visual px, which differ from CSS px when an ancestor carries CSS
// `zoom`, so every rect read is divided by the measured zoom factor
// (zoomFactor()). When the requested width is wider than the stage the frame
// keeps its real CSS width — the page still sees that viewport — and is scaled
// down for display; the readout states the scale.
//
// It AUGMENTS the existing window.__devtool_responsive object created by
// responsive.js (the headless audit module) rather than replacing it, so the
// audit API (.audit, .detect*, .clusterCauses, DEFAULT_VIEWPORTS) stays
// intact. Load order in embed.go places this module after responsive.js.
window.__devtool_part('responsive-mode', [
  'responsive-mode/stage', 'responsive-mode/geometry', 'responsive-mode/content-frame',
  'responsive-mode/findings', 'responsive-mode/requests', 'responsive-mode/compare',
  'responsive-mode/overlays', 'responsive-mode/sweep', 'responsive-mode/session'
], function(
  stage, geometry, contentFrame, findings, requests, compare, overlays, sweep, session
) {
  'use strict';

  // Augment the existing responsive global without clobbering the audit API.
  stage.state = session.freshState();

  var ns = window.__devtool_responsive = window.__devtool_responsive || {};
  ns.open = session.open;
  ns.close = session.close;
  ns.toggle = session.toggle;
  ns.setWidth = session.setWidth;
  ns.getState = session.getState;
  ns.captureShifts = findings.captureShifts;
  ns.toggleOverlays = overlays.toggleOverlays;
  ns.setOverlayMode = overlays.setOverlayMode;
  ns.recheck = session.recheck;
  ns.send = requests.sendRequest;
  ns.previewFix = function(n, on) {
    var a = stage.state.analysis;
    var c = a && a.causes.filter(function(x) { return x.n === n; })[0];
    if (!c) { return { error: 'No cause #' + n + ' at this width' }; }
    if (on === undefined || !!stage.state.tried[contentFrame.causeKey(c)] !== !!on) { contentFrame.togglePreview(c); }
    return session.getState();
  };
  ns.resetPreview = function() { contentFrame.clearPreview(); findings.captureShifts(); return session.getState(); };
  ns.compare = function(on) { return compare.toggleCompare(on); };
  ns.sweep = sweep.runAutoSweep;
  ns.openAtWidth = session.openAtWidth;
  ns.handPort = session.handPort;
  ns.getFrameWindow = contentFrame.frameWin;
  ns._geometry = { computeStageLayout: geometry.computeStageLayout, dragWidthFor: geometry.dragWidthFor, snapWidth: geometry.snapWidth, spillGeometry: geometry.spillGeometry };
});

window.__devtool_part.start();
