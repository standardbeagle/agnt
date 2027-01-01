// The unsaved board kept in the browser, and bringing it back after a reload.
window.__devtool_part('board/drafts', [
  'board/shared', 'board/model', 'board/requests', 'board/widgets', 'board/editor-shell',
  'board/editor-chrome', 'board/selected-nodes', 'board/edit-nodes', 'board/inspector'
], function(
  shared, model, requests, widgets, editorShell, editorChrome, selectedNodes, editNodes, inspector
) {
  'use strict';

  var Place = window.__devtool_board_place;

    // A dev server reloads the page on every source change. A board open on the
  // page is kept in this tab's sessionStorage and comes back where it was;
  // one closed with unsaved changes is offered by "Design on this page".
  var DRAFT_KEY = '__devtool_board_draft';
  var DRAFT_MS = 30 * 60 * 1000;
  function storeDraft(closing) {
    if (!shared.ed) return;
    try {
      if (!shared.ed.onPage || (closing && !shared.ed.dirty)) { window.sessionStorage.removeItem(DRAFT_KEY); return; }
      window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ v: 1, open: !closing, ts: Date.now(), doc: editorChrome.stamped(shared.ed.doc), slug: shared.ed.slug,
        modified: shared.ed.modified || 0, dirty: shared.ed.dirty, sent: !!shared.ed.sent }));
    } catch (e) {
      if (!shared.ed.draftWarned) console.warn('[DevTool] board: this board will not survive a page reload until it is saved (' + (e && e.message || e) + ')');
      shared.ed.draftWarned = true;
    }
  }
  function readDraft() {
    try {
      var d = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) || 'null');
      if (!d || d.v !== 1 || !d.doc || typeof d.doc !== 'object' || !(Date.now() - d.ts < DRAFT_MS)) return null;
      d.doc = model.normalize(d.doc);
      return d.doc.target ? d : null;
    } catch (e) { return null; }
  }
  function openDraft(d) {
    var slug = /^[a-z0-9][a-z0-9-]{0,63}$/.test(d.slug || '') ? d.slug : null;
    editorShell.open({ doc: d.doc, slug: slug, modified: Number(d.modified) || 0, dirty: !!d.dirty, wait: Place.samePath(d.doc.target) });
  }
  function restoreAfterReload() {
    var d = readDraft();
    // Once the board went to the AI, a reload is the AI's work arriving.
    if (!d || !d.open || d.sent || !Place.samePath(d.doc.target)) return;
    var tries = 0;
    (function wait() {
      if (shared.ed) return;
      if (editorShell.trySpot(d.doc.target)) {
        openDraft(d);
        widgets.toast('The page reloaded. Your board is back where it was.');
      } else if (++tries < 40) setTimeout(wait, 250);
      else {
        openDraft(d);
      }
    })();
  }

  // watchFile polls the saved document's modification time while the board
  // is open, so an edit on disk (the AI rewriting .agnt/designs/<slug>.json)
  // shows up: reloaded at once when there are no unsaved changes, offered
  // when there are. A poll that fails stays quiet and tries again.
  var WATCH_MS = 2000;
  function watchFile(board) {
    if (board.watchTimer || !board.slug) return;
    board.watchTimer = setInterval(function() {
      if (shared.ed !== board) { clearInterval(board.watchTimer); return; }
      checkFile(board);
    }, WATCH_MS);
  }

  // checkFile is one poll: it resolves true when the board was reloaded or a
  // reload was offered.
  function checkFile(board) {
    if (!board || !board.slug || board.checking || board.conflict || board.check) return Promise.resolve(false);
    board.checking = true;
    return requests.request('stat', { slug: board.slug }).then(function(st) {
      board.checking = false;
      if (shared.ed !== board || board.check || !st || !st.modified || !board.modified || st.modified === board.modified) return false;
      if (board.dirty || board.editing || board.uploads) { offerReload(board, st.modified); return true; }
      return reloadFromDisk(board, st.modified, 'Reloaded: ' + board.slug + '.json changed on disk').then(function() { return true; });
    }, function() { board.checking = false; return false; });
  }

  function reloadFromDisk(board, modified, msg) {
    return requests.load(board.slug).then(function(d) {
      if (shared.ed !== board) return;
      var selected = board.selected && model.findNode(d, board.selected) ? board.selected : null;
      board.modified = modified;
      board.conflict = false;
      if (d.target && board.target && !Place.sameTarget(d.target, board.target)) editorShell.showDoc(d);
      else {
        // A file rewritten without its place keeps the one it is open in.
        if (d.target) board.target = d.target;
        board.doc = d;
        editNodes.commit(true);
      }
      board.dirty = false;
      if (selected) selectedNodes.select(selected); else { board.selected = null; selectedNodes.markSelection(); inspector.paintInspector(); }
      widgets.toast(msg);
    }, function(e) { board.conflict = false; widgets.toast('Could not reload ' + board.slug + ': ' + e.message, true); });
  }

  function offerReload(board, modified) {
    board.conflict = true;
    var body = widgets.el('div', {}, [widgets.el('p', { text: board.slug + '.json was changed on disk (by your AI or an editor) while you have unsaved changes here.' })]);
    var d = widgets.dialog('Board changed on disk', body);
    body.appendChild(widgets.el('div', { class: 'row', style: 'display:flex;gap:8px;margin-top:8px' }, [
      widgets.el('button', { class: 'btn primary', text: 'Load the version on disk', onclick: function() { d.remove(); reloadFromDisk(board, modified, 'Loaded the version on disk'); } }),
      widgets.el('button', { class: 'btn', text: 'Keep mine (Save overwrites it)', onclick: function() { d.remove(); board.modified = modified; board.conflict = false; } })
    ]));
  }

  // handToAI puts a build request into the agnt panel's composer: the user
  // reviews and sends it, so it travels the one path every panel message
  // takes to the AI.
  // reached returns whether setMessage actually landed in a visible panel.
  // On the top frame the real indicator's setMessage returns undefined (the
  // panel is here); from a nested content frame window.__devtool_indicator is
  // the forwarding bridge, whose setMessage returns false when no top-frame
  // panel is reachable — so the toast never claims a request was delivered to
  // a panel that no one can see.
  function reached(ind, text) {
    var r = ind.setMessage(text);
    if (typeof ind.togglePanel === 'function') ind.togglePanel(true);
    return r !== false;
  }

  return {
    storeDraft: storeDraft,
    readDraft: readDraft,
    openDraft: openDraft,
    restoreAfterReload: restoreAfterReload,
    watchFile: watchFile,
    checkFile: checkFile,
    reached: reached
  };
});
