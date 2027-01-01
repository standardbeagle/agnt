// The Inspect button's state, its first-use hint and its toggle.
window.__devtool_part('indicator/inspect-mode', ['indicator/micro-toast'], function(microToast) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var INSPECT_SHORTCUT_LABEL = (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '\u2325\u21e7I' : 'Alt+Shift+I');
  var state = I.state;
  var targetWindow = I.targetWindow;

  // Re-render the inspect toolbar button from the style editor's current
  // open state. Exposed as window.__devtool_indicator_syncInspect.
  function updateInspectBtnState() {
    var sw = targetWindow();
    var active = false;
    try {
      active = !!(sw.__devtool_style_editor && sw.__devtool_style_editor.isOpen());
    } catch (e) { /* cross-origin content frame — treat as closed */ }
    [state.inspectBtn, state.inspectQuickBtn].forEach(function(b) {
      if (!b) return;
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active) {
        b.style.background = TOKENS.colors.surface;
        b.style.borderColor = TOKENS.colors.primary;
        b.style.color = TOKENS.colors.primary;
      } else {
        b.style.background = 'transparent';
        b.style.borderColor = 'transparent';
        b.style.color = TOKENS.colors.textMuted;
      }
    });
  }

  // showInspectHintOnce: the first time the panel opens in this browser,
  // a hint names Inspect and its shortcut, so editing the page directly is
  // found without opening Tools.
  var INSPECT_HINT_KEY = 'agnt.inspectHintShown';
  function showInspectHintOnce() {
    var seen = false;
    try { seen = localStorage.getItem(INSPECT_HINT_KEY) === '1'; } catch (e) { seen = true; /* storage blocked: never nag */ }
    if (seen) return;
    try { localStorage.setItem(INSPECT_HINT_KEY, '1'); } catch (e) { /* shown once this load */ }
    setTimeout(function() {
      microToast.showMicroToast('Edit the page directly: Inspect (' + INSPECT_SHORTCUT_LABEL + ')', TOKENS.colors.primary);
    }, 600);
  }

  // toggleInspect opens Inspect (pick an element) or closes it: the
  // Alt+Shift+I shortcut.
  function toggleInspect() {
    var w = targetWindow();
    var se = w && w.__devtool_style_editor;
    if (!se) { console.error('[Indicator] Style editor module not loaded'); return; }
    if (se.isOpen()) se.close(); else se.open();
  }

  return {
    updateInspectBtnState: updateInspectBtnState,
    showInspectHintOnce: showInspectHintOnce,
    toggleInspect: toggleInspect
  };
});
