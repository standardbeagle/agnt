// The place and panel state kept in the browser.
window.__devtool_part('indicator/prefs', ['indicator/shared'], function(shared) {
  'use strict';

  var I = window.__devtool_indicator_internal;
  var state = I.state;

  // Preferences
  function savePrefs() {
    try {
      localStorage.setItem('__devtool_prefs', JSON.stringify({
        // An automatic nudge off page content is not the developer's choice.
        position: shared.bugHome || state.position,
        isVisible: state.isVisible
      }));
    } catch (e) {}
  }

  function loadPrefs() {
    try {
      var saved = localStorage.getItem('__devtool_prefs');
      if (saved) {
        var prefs = JSON.parse(saved);
        if (prefs.position) state.position = prefs.position;
        if (typeof prefs.isVisible === 'boolean') state.isVisible = prefs.isVisible;
      }
    } catch (e) {}
  }

  return {
    savePrefs: savePrefs,
    loadPrefs: loadPrefs
  };
});
