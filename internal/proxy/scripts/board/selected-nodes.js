// Which nodes are selected, and how the canvas marks them.
window.__devtool_part('board/selected-nodes', [
  'board/shared', 'board/model', 'board/editor-shell', 'board/editor-chrome', 'board/canvas',
  'board/pages-and-components', 'board/inspector'
], function(
  shared, model, editorShell, editorChrome, canvas, pagesAndComponents, inspector
) {
  'use strict';

  function select(id) {
    shared.ed.selected = id;
    shared.ed.multi = [];
    markSelection();
    inspector.paintInspector();
    if (shared.ed.onPage && id) {
      if (!shared.ed.propsOff && shared.ed.panels.props.hidden && window.innerWidth > 720) editorChrome.togglePanel(shared.ed.panels.props, true);
      editorChrome.clearOfSelection();
    }
  }

  // toggleSelect adds or removes id from a multi-selection (Shift+click).
  function toggleSelect(id) {
    if (!id || id === pagesAndComponents.viewRoot().id) return select(id);
    var all = selectedIds();
    var i = all.indexOf(id);
    if (i >= 0) all.splice(i, 1); else all.push(id);
    shared.ed.selected = all.length ? all[all.length - 1] : null;
    shared.ed.multi = all.slice(0, -1);
    markSelection();
    inspector.paintInspector();
  }

  // selectedIds lists the selection, primary last; nodes inside another
  // selected node are left out, so an action never applies twice.
  function selectedIds() {
    if (!shared.ed) return [];
    var ids = (shared.ed.multi || []).concat(shared.ed.selected ? [shared.ed.selected] : []);
    var seen = {};
    ids = ids.filter(function(id) { if (seen[id] || !model.findNode(pagesAndComponents.view(), id)) return false; seen[id] = 1; return true; });
    return ids.filter(function(id) {
      return !ids.some(function(other) {
        if (other === id) return false;
        var inside = false;
        model.walk(model.findNode(pagesAndComponents.view(), other).node, function(x) { if (x.id === id) inside = true; });
        return inside;
      });
    });
  }

  function markSelection() {
    var root = editorShell.canvasRoot();
    root.querySelectorAll('.sel').forEach(function(x) { x.classList.remove('sel'); });
    root.querySelectorAll('.cols').forEach(function(x) { x.remove(); });
    if (!shared.ed.selected) return;
    var ids = selectedIds();
    shared.ed.frames.forEach(function(f) {
      ids.forEach(function(id) { var x = f.ids[id]; if (x) x.classList.add('sel'); });
      var x = f.ids[shared.ed.selected];
      if (x && ids.length === 1) canvas.showColumns(f.frame, x);
    });
  }

  function selectedNode() { return shared.ed.selected ? model.findNode(pagesAndComponents.view(), shared.ed.selected) : null; }

  return {
    select: select,
    toggleSelect: toggleSelect,
    selectedIds: selectedIds,
    markSelection: markSelection,
    selectedNode: selectedNode
  };
});
