// Changing nodes: insert, move, copy, paste, group, and undo.
window.__devtool_part('board/edit-nodes', [
  'board/shared', 'board/model', 'board/stencils', 'board/render', 'board/requests', 'board/widgets',
  'board/drafts', 'board/editor-shell', 'board/editor-chrome', 'board/canvas', 'board/selected-nodes',
  'board/pages-and-components'
], function(
  shared, model, stencils, render, requests, widgets, drafts, editorShell, editorChrome, canvas,
  selectedNodes, pagesAndComponents
) {
  'use strict';

  function setFidelity(f) { shared.ed.doc.fidelity = f; commit(); }

  // commit records an undo step (unless initial) and repaints.
  function commit(initial) {
    editorChrome.stamped(shared.ed.doc);
    var editable = Object.assign({}, shared.ed.doc);
    delete editable.redesign;
    var snap = JSON.stringify(editable);
    if (!initial) {
      editorShell.rememberTool();
      var last = shared.ed.history[shared.ed.history.length - 1];
      if (last.doc !== snap || last.shadows !== shared.ed.shadows) {
        shared.ed.history.push({ doc: snap, shadows: shared.ed.shadows });
        if (shared.ed.history.length > 100) shared.ed.history.shift();
        shared.ed.future = [];
      }
      shared.ed.dirty = true;
      shared.ed.sent = false;
    } else {
      shared.ed.shadows = {};
      shared.ed.history = [{ doc: snap, shadows: shared.ed.shadows }];
      shared.ed.future = [];
    }
    drafts.storeDraft();
    canvas.paint();
  }

  function restoreStep(step) {
    editorShell.rememberTool();
    shared.ed.shadows = step.shadows;
    var doc = JSON.parse(step.doc);
    if (shared.ed.doc.redesign) doc.redesign = shared.ed.doc.redesign;
    shared.ed.doc = editorChrome.stamped(doc);
  }

  function undo() {
    if (shared.ed.history.length < 2) return;
    shared.ed.future.push(shared.ed.history.pop());
    restoreStep(shared.ed.history[shared.ed.history.length - 1]); // undo edits the board, not its place
    shared.ed.dirty = true;
    drafts.storeDraft();
    canvas.paint();
  }

  function redo() {
    if (!shared.ed.future.length) return;
    var snap = shared.ed.future.pop();
    shared.ed.history.push(snap);
    restoreStep(snap);
    shared.ed.dirty = true;
    drafts.storeDraft();
    canvas.paint();
  }

  // insert adds n into parentId at index; with no parent given, into the
  // selected frame, or after the selected leaf, or at the end of the root.
  function insert(n, parentId, index) {
    var parent;
    if (parentId) {
      parent = model.findNode(pagesAndComponents.view(), parentId);
      parent = parent && parent.node.kind === 'frame' ? parent.node : pagesAndComponents.viewRoot();
    } else {
      var sel = selectedNodes.selectedNode();
      if (sel && sel.node.kind === 'frame') { parent = sel.node; index = -1; }
      else if (sel && sel.parent) { parent = sel.parent; index = sel.index + 1; }
      else parent = pagesAndComponents.viewRoot();
    }
    if (index == null || index < 0 || index > parent.children.length) index = parent.children.length;
    parent.children.splice(index, 0, n);
    shared.ed.selected = n.id;
    commit();
  }

  function move(id, parentId, index) {
    if (id === pagesAndComponents.viewRoot().id || render.lockedPlaceholder(shared.ed.doc, id)) return;
    var from = model.findNode(pagesAndComponents.view(), id);
    var to = model.findNode(pagesAndComponents.view(), parentId);
    if (!from || !to || to.node.kind !== 'frame') return;
    var inside = false;
    model.walk(from.node, function(x) { if (x.id === parentId) inside = true; });
    if (inside) return;
    from.parent.children.splice(from.index, 1);
    if (to.node === from.parent && index > from.index) index--;
    if (index < 0 || index > to.node.children.length) index = to.node.children.length;
    to.node.children.splice(index, 0, from.node);
    commit();
  }

  function editableSelection() {
    return selectedNodes.selectedIds().filter(function(id) { return id !== pagesAndComponents.viewRoot().id && !render.lockedPlaceholder(shared.ed.doc, id); });
  }

  function removeSelected() {
    var ids = editableSelection();
    if (!ids.length) return;
    var next = null;
    ids.forEach(function(id) {
      var sel = model.findNode(pagesAndComponents.view(), id);
      if (!sel || !sel.parent) return;
      sel.parent.children.splice(sel.index, 1);
      var sib = sel.parent.children[Math.min(sel.index, sel.parent.children.length - 1)];
      next = sib ? sib.id : sel.parent.id;
    });
    shared.ed.multi = [];
    shared.ed.selected = next && model.findNode(pagesAndComponents.view(), next) ? next : null;
    commit();
  }

  function duplicateSelected() {
    var ids = editableSelection();
    if (!ids.length) return;
    var made = [];
    ids.forEach(function(id) {
      var sel = model.findNode(pagesAndComponents.view(), id);
      var c = model.cloneWithNewIds(sel.node);
      sel.parent.children.splice(sel.index + 1, 0, c);
      made.push(c.id);
    });
    shared.ed.selected = made[made.length - 1];
    shared.ed.multi = made.slice(0, -1);
    commit();
  }

  // ---- clipboard -------------------------------------------------------------
  // Copied nodes travel as text with a marker, so they paste into a board in
  // another tab; the in-memory copy covers pages without the clipboard API.
  var CLIP_MARK = 'agnt-board-nodes:';
  function copySelected(cut) {
    var ids = editableSelection();
    if (!ids.length) return false;
    shared.clip = ids.map(function(id) { return JSON.parse(JSON.stringify(model.findNode(pagesAndComponents.view(), id).node)); });
    var text = CLIP_MARK + JSON.stringify(shared.clip);
    try { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(function() {}); } catch (e) {}
    if (cut) removeSelected();
    widgets.toast((cut ? 'Cut ' : 'Copied ') + ids.length + (ids.length === 1 ? ' element' : ' elements'));
    return true;
  }

  // pasteNodes puts copies of nodes into the selected container, or after the
  // selected element, or at the end of the page, all at one place. Pasted
  // nodes pass through normalize like a loaded board.
  function pasteNodes(nodes) {
    if (!nodes || !nodes.length) return;
    // Pasted instances and links keep pointing at this board's components
    // and pages; ones this board does not have are repaired by normalize.
    var fresh = model.normalize({ version: model.VERSION, pages: shared.ed.doc.pages, components: shared.ed.doc.components,
      root: { kind: 'frame', children: nodes } }).root.children.map(model.cloneWithNewIds);
    if (!fresh.length) return;
    var sel = selectedNodes.selectedNode();
    var parent = pagesAndComponents.viewRoot(), index = -1;
    if (sel && sel.node.kind === 'frame') parent = sel.node;
    else if (sel && sel.parent) { parent = sel.parent; index = sel.index + 1; }
    if (index < 0 || index > parent.children.length) index = parent.children.length;
    Array.prototype.splice.apply(parent.children, [index, 0].concat(fresh));
    shared.ed.selected = fresh[fresh.length - 1].id;
    shared.ed.multi = fresh.slice(0, -1).map(function(n) { return n.id; });
    commit();
  }

  function onPaste(e) {
    if (!shared.ed || shared.ed.editing || shared.ed.check) return;
    var path = e.composedPath ? e.composedPath() : [];
    if (path.some(function(x) { return x && (x.tagName === 'INPUT' || x.tagName === 'TEXTAREA'); })) return;
    var dt = e.clipboardData;
    var files = dt && dt.files ? Array.prototype.filter.call(dt.files, function(f) { return requests.IMAGE_TYPES[f.type]; }) : [];
    var text = dt ? dt.getData('text/plain') : '';
    if (files.length) {
      e.preventDefault();
      addImageFiles(files);
    } else if (text && text.indexOf(CLIP_MARK) === 0) {
      e.preventDefault();
      var parsed = null;
      try { parsed = JSON.parse(text.slice(CLIP_MARK.length)); } catch (err) { widgets.toast('Could not paste: the copied elements are damaged', true); }
      if (Array.isArray(parsed)) pasteNodes(parsed);
    } else if (text && text.trim()) {
      e.preventDefault();
      pasteNodes([model.node('text', { text: text.trim().slice(0, model.MAX_TEXT) })]);
    } else if (shared.clip) {
      e.preventDefault();
      pasteNodes(shared.clip);
    }
  }

  function addImageFiles(files) {
    var board = shared.ed;
    return Promise.all(Array.prototype.map.call(files, function(f) {
      return requests.uploadInto(board, f, function(p) {
        // Never paste into a board opened since.
        if (shared.ed === board) pasteNodes([requests.imageNode(p, (f.name || '').replace(/\.[a-z0-9]+$/i, ''))]);
      }).catch(function(err) { if (shared.ed === board) widgets.toast(err.message, true); });
    }));
  }

  // groupSelected wraps the selected siblings in a new container.
  function groupSelected(kind) {
    var ids = editableSelection();
    if (!ids.length) return;
    var found = ids.map(function(id) { return model.findNode(pagesAndComponents.view(), id); });
    var parent = found[0].parent;
    if (found.some(function(f) { return f.parent !== parent; })) { widgets.toast('Group needs elements in the same container', true); return; }
    found.sort(function(a, b) { return a.index - b.index; });
    var box = stencils.container(kind || 'stack');
    var at = found[0].index;
    found.slice().reverse().forEach(function(f) { parent.children.splice(f.index, 1); });
    box.children = found.map(function(f) { return f.node; });
    parent.children.splice(at, 0, box);
    shared.ed.selected = box.id;
    shared.ed.multi = [];
    commit();
  }

  function nudge(delta) {
    var sel = selectedNodes.selectedNode();
    if (!sel || !sel.parent || render.lockedPlaceholder(shared.ed.doc, sel.node.id)) return;
    var j = sel.index + delta;
    if (j < 0 || j >= sel.parent.children.length) return;
    sel.parent.children.splice(sel.index, 1);
    sel.parent.children.splice(j, 0, sel.node);
    commit();
  }

  function wrapSelected() {
    var sel = selectedNodes.selectedNode();
    if (!sel || !sel.parent || render.lockedPlaceholder(shared.ed.doc, sel.node.id)) return;
    var f = stencils.container('stack');
    f.children.push(sel.node);
    sel.parent.children.splice(sel.index, 1, f);
    shared.ed.selected = f.id;
    commit();
  }

  return {
    setFidelity: setFidelity,
    commit: commit,
    undo: undo,
    redo: redo,
    insert: insert,
    move: move,
    editableSelection: editableSelection,
    removeSelected: removeSelected,
    duplicateSelected: duplicateSelected,
    CLIP_MARK: CLIP_MARK,
    copySelected: copySelected,
    pasteNodes: pasteNodes,
    onPaste: onPaste,
    addImageFiles: addImageFiles,
    groupSelected: groupSelected,
    nudge: nudge,
    wrapSelected: wrapSelected
  };
});
