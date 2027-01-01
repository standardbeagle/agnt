// The editor's keyboard and clipboard.
window.__devtool_part('board/keys', [
  'board/shared', 'board/model', 'board/widgets', 'board/save-dialog', 'board/editor-shell',
  'board/canvas', 'board/selected-nodes', 'board/pages-and-components', 'board/edit-nodes'
], function(
  shared, model, widgets, saveDialog, editorShell, canvas, selectedNodes, pagesAndComponents, editNodes
) {
  'use strict';

  var Place = window.__devtool_board_place;

  function onKeyUp(e) {
    if (shared.ed && e.key === ' ') { shared.ed.spaceDown = false; if (shared.ed.stage) shared.ed.stage.classList.remove('pan-ready'); }
  }
  // Copy and cut follow the browser's own events so the system clipboard gets
  // the nodes even where navigator.clipboard is refused; text selected in a
  // field copies normally.
  function boardOwnsClipboard(e) {
    if (!shared.ed || shared.ed.editing || shared.ed.check || !shared.ed.selected) return false;
    var path = e.composedPath ? e.composedPath() : [];
    if (path.some(function(x) { return x && (x.tagName === 'INPUT' || x.tagName === 'TEXTAREA'); })) return false;
    var sel = window.getSelection && window.getSelection();
    return !(sel && String(sel).length);
  }
  function onCopyEvent(e) { clipEvent(e, false); }
  function onCutEvent(e) { clipEvent(e, true); }
  function clipEvent(e, cut) {
    if (!boardOwnsClipboard(e)) return;
    var ids = editNodes.editableSelection();
    if (!ids.length) return;
    shared.clip = ids.map(function(id) { return JSON.parse(JSON.stringify(model.findNode(pagesAndComponents.view(), id).node)); });
    if (e.clipboardData) e.clipboardData.setData('text/plain', editNodes.CLIP_MARK + JSON.stringify(shared.clip));
    e.preventDefault();
    if (cut) editNodes.removeSelected();
    widgets.toast((cut ? 'Cut ' : 'Copied ') + ids.length + (ids.length === 1 ? ' element' : ' elements'));
  }

  // Run before the document Escape stack can close just the embedded popover.
  function onToolEscape(e) {
    if (shared.ed && shared.ed.check) return shared.ed.check.key(e);
    if (e.key !== 'Escape' || !shared.ed || shared.ed.editing || shared.ed.play || shared.ed.shadow.querySelector('.dlg')) return;
    var back = shared.ed.insp.querySelector('[data-board-back]');
    if (!back || (document.activeElement !== document.body && document.activeElement !== shared.ed.host &&
        (!shared.ed.spot || document.activeElement !== shared.ed.spot.host))) return;
    e.preventDefault();
    e.stopPropagation();
    var editor = back.closest('[data-board-editor]');
    if (!editor.escape || !editor.escape()) back.click();
  }

  function onKey(e) {
    if (!shared.ed || shared.ed.editing || shared.ed.check) return;
    var path = e.composedPath ? e.composedPath() : [];
    var inField = path.some(function(x) { return x && (x.tagName === 'INPUT' || x.tagName === 'TEXTAREA' || x.tagName === 'SELECT'); });
    if (Place.isPicking()) return;
    var ours = function(x) { return x === shared.ed.host || (shared.ed.spot && x === shared.ed.spot.host) || (shared.ed.shell && x === shared.ed.shell.el); };
    if (!path.some(ours) && !inField) {
      // Keys typed elsewhere on the page are not ours (unless nothing has
      // focus, which is the board itself).
      if (document.activeElement && document.activeElement !== document.body) return;
    }
    if (inField) return;
    var mod = e.ctrlKey || e.metaKey;
    var handled = true;
    var openDialog = shared.ed.shadow.querySelector('.dlg');
    if (e.key === 'Enter' && shared.ed.doc.redesign && shared.ed.selected && !shared.ed.play && !openDialog &&
        !path.some(function(x) { return x.tagName === 'BUTTON'; })) {
      shared.ed.frames.some(function(f) {
        if (f.bp.id !== shared.ed.bp) return false;
        canvas.startContent(shared.ed.selected, f.bp);
        return true;
      });
    } else if (e.key === 'Escape' && openDialog) openDialog.remove();
    else if (e.key === 'Escape' && shared.ed.play) canvas.setPlay(false);
    else if (e.key === 'Escape' && shared.ed.view && shared.ed.view.kind === 'component') pagesAndComponents.goPage(shared.ed.lastPage || model.HOME);
    else if (e.key === 'Escape') { if (shared.ed.selected) selectedNodes.select(null); else editorShell.close(); }
    else if (e.key === 'Delete' || e.key === 'Backspace') editNodes.removeSelected();
    else if (mod && (e.key === 'z' || e.key === 'Z')) { if (e.shiftKey) editNodes.redo(); else editNodes.undo(); }
    else if (mod && e.key === 'y') editNodes.redo();
    else if (mod && e.key === 'd') editNodes.duplicateSelected();
    else if (mod && (e.key === 'g' || e.key === 'G')) editNodes.groupSelected(e.shiftKey ? 'row' : 'stack');
    else if (shared.ed.onPage && (e.key === ' ' || (mod && /^[=+\-01]$/.test(e.key)))) handled = false; // the page's scroll, the browser's zoom
    else if (e.key === ' ' && !mod) { shared.ed.spaceDown = true; if (shared.ed.stage) shared.ed.stage.classList.add('pan-ready'); }
    else if (mod && (e.key === '=' || e.key === '+')) canvas.stepZoom(1);
    else if (mod && e.key === '-') canvas.stepZoom(-1);
    else if (mod && e.key === '0') canvas.setZoom(null);
    else if (mod && e.key === '1') canvas.setZoom(1);
    else if (mod && e.key === 's') saveDialog.saveCurrent(false);
    else if (e.altKey && e.key === 'ArrowUp') editNodes.nudge(-1);
    else if (e.altKey && e.key === 'ArrowDown') editNodes.nudge(1);
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  return {
    onKeyUp: onKeyUp,
    onCopyEvent: onCopyEvent,
    onCutEvent: onCutEvent,
    onToolEscape: onToolEscape,
    onKey: onKey
  };
});
