// The alternatives and the mode kept in the browser for a reload.
window.__devtool_part('design/saved-alternatives', [
  'design/design-state', 'design/element-context'
], function(
  designState, elementContext
) {
  'use strict';

  // sessionStorage persistence: HMR/Turbopack recompiles were thrashing the
  // in-memory alternatives list (count bounced 4→3→1→4). Keyed by oid+path so a
  // recompile re-hydrates instead of losing work.
  function persistKey() { return '__devtool_design:' + (designState.state.oid || designState.state.selector || '') + ':' + location.pathname; }
  function persistAlternatives() {
    try {
      sessionStorage.setItem(persistKey(), JSON.stringify({
        alternatives: designState.state.alternatives, altMeta: designState.state.altMeta,
        originalHTML: designState.state.originalHTML, currentIndex: designState.state.currentIndex
      }));
    } catch (e) { /* storage disabled — in-memory still works */ }
  }
  var MODE_KEY = '__devtool_design:preview-mode';
  function persistMode() { try { sessionStorage.setItem(MODE_KEY, designState.state.previewMode); } catch (e) {} }
  function restorePersisted() {
    try {
      var mode = sessionStorage.getItem(MODE_KEY);
      if (mode && designState.MODES.some(function (m) { return m.id === mode; })) designState.state.previewMode = mode;
      var raw = sessionStorage.getItem(persistKey());
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (saved && Array.isArray(saved.alternatives) && saved.alternatives.length > designState.state.alternatives.length) {
        designState.state.alternatives = saved.alternatives;
        designState.state.altMeta = saved.altMeta || designState.state.altMeta;
        if (typeof saved.currentIndex === 'number') designState.state.currentIndex = saved.currentIndex;
        for (var i = 1; i < designState.state.alternatives.length; i++) designState.state.meaning[i] = elementContext.contentChanges(designState.state.alternatives[i]);
      }
    } catch (e) { /* corrupt entry — ignore, start fresh */ }
  }

  return {
    persistAlternatives: persistAlternatives,
    persistMode: persistMode,
    restorePersisted: restorePersisted
  };
});
