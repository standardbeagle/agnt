// The review of a redesign before it goes to the AI.
window.__devtool_part('board/redesign-review', [
  'board/shared', 'board/model', 'board/sanitize', 'board/render', 'board/requests', 'board/widgets',
  'board/save-dialog', 'board/redesign-request', 'board/drafts', 'board/edit-nodes', 'board/layers'
], function(
  shared, model, sanitize, render, requests, widgets, saveDialog, redesignRequest, drafts, editNodes,
  layers
) {
  'use strict';

  var Place = window.__devtool_board_place;

  // Keep the reviewed tree separate from the editor. A save can finish
  // after Back, and a panel can wait for evidence after the save.
  function reviewRedesign(board) {
    var doc, revision, slug, expected, attachments, finish;
    var done = new Promise(function(resolve) { finish = resolve; });
    var check = board.check = window.__devtool_board_check(board.shadow, {
      el: widgets.el, render: render.render, blockRoot: sanitize.blockRoot, walk: model.walk, label: layers.layerLabel, limits: redesignRequest.captureLimits, counts: redesignRequest.changeCounts,
      assets: reviewAssets, kebab: sanitize.kebab, submit: submit, back: back
    });
    check.done = done;
    refresh();
    return done;

    function active() { return shared.ed === board && board.check === check; }
    function back(result) {
      if (!active()) return;
      board.check = null;
      check.close();
      finish(result);
    }
    function panelAttachments() {
      var panel = window.__devtool_indicator;
      return panel && panel.attachmentList && panel.attachmentList() || [];
    }
    function refresh(reason) {
      revision = JSON.stringify(board.doc);
      doc = model.normalize(board.doc);
      slug = board.slug || render.slugify(doc.name);
      expected = board.modified;
      attachments = panelAttachments();
      check.show(doc, redesignRequest.redesignDiff(doc).changes, board.bp, attachments, reason);
      board.host.dispatchEvent(new CustomEvent('board-send-check'));
    }
    function current() {
      if (!active()) return false;
      if (board.uploads || revision !== JSON.stringify(board.doc)) {
        refresh('Board changed. Review the updated changes before sending.');
        return false;
      }
      if (JSON.stringify(attachments) !== JSON.stringify(panelAttachments())) {
        refresh('Panel attachments changed. Review before sending.');
        return false;
      }
      return true;
    }
    function diskChanged(modified) {
      // Do not discard unsaved work or silently overwrite an existing file.
      if (board.dirty || !board.slug || !modified) {
        refresh('Board changed on disk. These are your edits. Sending again will ' +
          (modified ? 'overwrite the version on disk.' : 'restore the deleted file.'));
        expected = modified;
        return;
      }
      return requests.load(slug).then(function(latest) {
        if (!current()) return;
        if (!latest.redesign || ((latest.target || doc.target) && !Place.sameTarget(latest.target, doc.target))) {
          back();
          widgets.toast('Board changed on disk. Reopen it before sending.', true);
          return;
        }
        board.modified = modified;
        board.doc = latest;
        board.sent = false;
        board.selected = null;
        editNodes.commit(true);
        refresh('Board changed on disk. Review the updated changes before sending.');
      });
    }
    function submit(note) {
      return Promise.resolve().then(function() {
        if (current()) return saveDialog.preview().then(saveReviewed);
      });

      function saveReviewed(png) {
        if (!current()) return;
        return requests.save(doc, { slug: slug, png: png, expectedModified: expected }).then(saved);
      }
      function saved(res) {
        if (res.conflict) {
          if (active()) return diskChanged(res.modified);
          return;
        }
        if (shared.ed !== board) return;
        expected = res.modified || 0;
        saveDialog.recordSave(board, slug, revision, res);
        if (!current()) return;
        return requests.request('context', { slug: slug }).then(function(ctx) {
          if (!current()) return;
          if (ctx.modified != null && ctx.modified !== expected) return diskChanged(ctx.modified);
          var text = redesignRequest.buildRequest(doc, res.files, ctx.stack, note);
          var panel = window.__devtool_indicator;
          if (!panel || !panel.sendMessage) throw new Error(saveDialog.PANEL_UNAVAILABLE);
          return Promise.resolve(panel.sendMessage(text, canSend)).then(function(result) {
            if (!active()) return;
            if (!result) throw new Error(saveDialog.PANEL_UNAVAILABLE);
            if (result.cancelled) return;
            if (!result.sent) throw new Error(result.reason);
            board.sent = true;
            drafts.storeDraft();
            back(res);
            widgets.toast('Sent to your AI.');
            if (panel.switchTab) panel.switchTab('compose');
            if (panel.togglePanel) panel.togglePanel(true);
          });
        });
      }
      function canSend(afterWait) {
        if (!current()) return false;
        if (!afterWait) return true;
        return requests.request('stat', { slug: slug }).then(function(st) {
          if (!current()) return false;
          if (st.modified === expected) return true;
          return Promise.resolve(diskChanged(st.modified)).then(function() { return false; });
        });
      }
    }
  }

  // Assets can still be arriving when the review opens. Include image
  // layers too, since a failed mask never fires an error on the element.
  function reviewAssets(n) {
    var paths = [];
    if (n.src && sanitize.ASSET_RE.test(n.src)) paths.push(n.src);
    function collect(style) {
      ['backgroundImage', 'maskImage'].forEach(function(key) {
        if (!style || !style[key]) return;
        (sanitize.imageLayers(style[key]) || []).forEach(function(layer) {
          var path = sanitize.assetLayer(layer);
          if (path) paths.push(path);
        });
      });
    }
    collect(n.style);
    Object.keys(n.at || {}).forEach(function(bp) { collect(n.at[bp]); });
    return paths.map(function(path) {
      return { path: path, layer: path !== n.src, loading: requests.assetLoading[path], data: function() { return requests.assetCache[path]; } };
    });
  }

  return {
    reviewRedesign: reviewRedesign
  };
});
