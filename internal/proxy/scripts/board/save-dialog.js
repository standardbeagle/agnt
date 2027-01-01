// Small dialogs, saving, and the picture saved with a board.
window.__devtool_part('board/save-dialog', [
  'board/shared', 'board/model', 'board/templates', 'board/render', 'board/requests', 'board/widgets',
  'board/redesign-request', 'board/redesign-review', 'board/drafts', 'board/editor-shell',
  'board/editor-chrome', 'board/edit-nodes'
], function(
  shared, model, templates, render, requests, widgets, redesignRequest, redesignReview, drafts,
  editorShell, editorChrome, editNodes
) {
  'use strict';

  function showTemplates() {
    var grid = widgets.el('div', { class: 'grid' });
    var d = widgets.dialog('Start from a template', grid);
    Object.keys(templates.TEMPLATES).forEach(function(id) {
      grid.appendChild(widgets.el('button', { text: templates.TEMPLATES[id].label, onclick: function() {
        d.remove();
        var tokens = shared.ed.target ? shared.ed.doc.tokens : null; // the page's look, read when the board began
        shared.ed.doc = templates.TEMPLATES[id].build(); shared.ed.view = null;
        if (tokens) shared.ed.doc.tokens = tokens;
        shared.ed.doc.fidelity = shared.ed.doc.fidelity || 'wireframe';
        shared.ed.slug = null;
        shared.ed.modified = 0;
        clearInterval(shared.ed.watchTimer); shared.ed.watchTimer = null;
        shared.ed.selected = null;
        editNodes.commit();
      } }));
    });
  }

  function showOpen() {
    var grid = widgets.el('div', { class: 'grid', text: 'Loading…' });
    var d = widgets.dialog('Open a board from .agnt/designs', grid);
    requests.list().then(function(items) {
      grid.textContent = '';
      if (!items || !items.length) { grid.textContent = 'No saved boards yet.'; return; }
      items.forEach(function(it) {
        grid.appendChild(widgets.el('button', { onclick: function() {
          d.remove();
          var board = shared.ed;
          Promise.all([requests.load(it.slug), requests.request('stat', { slug: it.slug })]).then(function(r) {
            if (shared.ed !== board) return;
            shared.ed.slug = it.slug; shared.ed.modified = r[1] && r[1].modified || 0;
            clearInterval(shared.ed.watchTimer); shared.ed.watchTimer = null;
            editorShell.showDoc(r[0]);
            drafts.watchFile(shared.ed);
          }, function(e) { widgets.toast(e.message, true); });
        } }, [widgets.el('div', { text: it.name || it.slug }), widgets.el('div', { class: 'meta', text: it.slug + ' · ' + it.fidelity })]));
      });
    }, function(e) { grid.textContent = e.message; });
  }

  // preview renders the current breakpoint to a PNG data URL through the
  // html2canvas loader the rest of agnt uses, when present; boards save
  // without a preview otherwise.
  // previewPNG renders the board at one breakpoint (default: the widest)
  // into a PNG data URL. html2canvas is loaded on demand from the proxy. The
  // board is rendered off-screen in the page's light DOM, in a frame that is
  // its own query container, so the capture sees the real layout at that
  // width with no editor chrome, scaling or selection outlines.
  function previewPNG(doc, bpId) {
    doc = model.normalize(doc || (shared.ed && shared.ed.doc));
    var bps = doc.breakpoints;
    var bp = bps.filter(function(b) { return b.id === bpId; })[0] || bps[bps.length - 1];
    // A board drawn on the page is pictured at the width it was drawn.
    if (!bpId && doc.target && doc.target.width) bp = { width: doc.target.width };
    var ensure = typeof window.__devtool_ensureHtml2canvas === 'function' ? window.__devtool_ensureHtml2canvas() : Promise.resolve();
    return Promise.resolve(ensure).then(function() {
      var h2c = window.html2canvas;
      if (typeof h2c !== 'function') throw new Error('html2canvas is not available');
      var r = render.render(doc, 'container');
      var host = document.createElement('div');
      host.setAttribute('data-agnt-board-capture', '');
      host.style.cssText = 'position:absolute;left:-30000px;top:0;width:' + bp.width + 'px;container-type:inline-size;container-name:board;background:#fff;display:flex;flex-direction:column;';
      r.root.style.flex = '1 0 auto';
      host.appendChild(r.style);
      host.appendChild(r.root);
      document.body.appendChild(host);
      // Detach the sheet explicitly. Removing only its ancestor can leave
      // the off-screen rules registered in document.styleSheets.
      var done = function() { r.style.remove(); host.remove(); };
      // html2canvas clones the document. Avoid reloading unrelated page
      // assets and tooling in its short-lived preview frame.
      return h2c(host, { backgroundColor: '#ffffff', scale: 1, logging: false, width: bp.width,
        windowWidth: Math.max(bp.width, window.innerWidth),
        ignoreElements: function(node) {
          return node !== host && (node.parentNode === document.body ||
            (node.parentNode === document.documentElement && node !== document.head && node !== document.body));
        }
      })
        .then(function(c) { done(); return c.toDataURL('image/png'); }, function(e) { done(); throw e; });
    });
  }

  function preview() {
    return previewPNG(shared.ed.doc).catch(function(e) {
      console.warn('[DevTool] board: preview not captured (' + (e && e.message || e) + '); the board is saved without a PNG');
      return '';
    });
  }

  // saveAfterUploads holds a save until the board's images are stored. Pressing
  // again joins the same wait; Send or Share takes over from a plain Save.
  function saveAfterUploads(board, sendToAI) {
    widgets.toast(sendToAI ? 'Waiting for the image upload, then sending.' : 'Waiting for the image upload, then saving.');
    if (board.waitingSave) {
      board.waitingSave.mode = sendToAI || board.waitingSave.mode;
      return board.waitingSave.promise;
    }
    var wait = board.waitingSave = { mode: sendToAI };
    wait.promise = requests.uploadsDone(board).then(function(failed) {
      board.waitingSave = null;
      if (shared.ed !== board) return;
      if (failed) {
        widgets.toast((wait.mode ? 'Not sent: ' : 'Not saved: ') + failed.message, true);
        return;
      }
      return saveCurrent(wait.mode);
    });
    return wait.promise;
  }

  function recordSave(board, slug, revision, res) {
    board.slug = slug;
    board.dirty = revision !== JSON.stringify(board.doc);
    board.modified = res.modified || 0;
    if (shared.ed === board) drafts.storeDraft();
    drafts.watchFile(board);
  }

  function saveCurrent(sendToAI) {
    if (!shared.ed) return Promise.resolve();
    if (shared.ed.check) return shared.ed.check.done;
    if (shared.ed.editing) {
      widgets.toast('Finish editing text before saving.', true);
      return Promise.resolve();
    }
    if (shared.ed.uploads) return saveAfterUploads(shared.ed, sendToAI);
    var slug = shared.ed.slug || render.slugify(shared.ed.doc.name);
    var sk = window.__devtool_sketch;
    if (sk && typeof sk.toJSON === 'function') {
      var ink = sk.toJSON();
      if (ink && ink.elements && ink.elements.length) shared.ed.doc.ink = ink;
    }
    editorChrome.stamped(shared.ed.doc);
    var board = shared.ed;
    if (sendToAI === true && board.doc.redesign) return redesignReview.reviewRedesign(board);
    var saved;
    return preview().then(function(png) {
      saved = JSON.stringify(board.doc);
      return requests.save(board.doc, { slug: slug, png: png });
    }).then(function(res) {
      recordSave(board, slug, saved, res);
      widgets.toast('Saved ' + res.files.join(', '));
      if (sendToAI === 'share' && shared.ed === board) {
        handToPanel(redesignRequest.shareRequest(board.doc, slug), 'Saved. The share request is in the agnt panel: review it and press Send.');
        return res;
      }
      if (sendToAI && shared.ed === board) {
        return requests.request('context').then(function(ctx) { return ctx && ctx.stack || ''; }, function() { return ''; })
          .then(function(stack) {
            if (shared.ed !== board) return res;
            if (board.uploads || saved !== JSON.stringify(board.doc)) {
              widgets.toast('Board changed during save. Send again to include the latest edits.', true);
              return res;
            }
            try {
              board.sent = handToPanel(redesignRequest.buildRequest(board.doc, res.files, stack),
                'Saved. Review the request in the agnt panel and press Send.');
            } catch (error) {
              widgets.toast('Saved but could not prepare the request. ' + error.message, true);
              return res;
            }
            drafts.storeDraft();
            return res;
          });
      }
      return res;
    }, function(e) { widgets.toast('Not saved: ' + e.message, true); throw e; });
  }

  var PANEL_UNAVAILABLE = 'Saved. The agnt panel is not available on this page, so ask your AI directly.';
  function handToPanel(text, okMsg) {
    var ind = window.__devtool_indicator;
    if (ind && typeof ind.setMessage === 'function' && drafts.reached(ind, text)) {
      widgets.toast(okMsg);
      return true;
    }
    widgets.toast(PANEL_UNAVAILABLE, true);
    return false;
  }

  function exportHTML() {
    var blob = new Blob([render.toHTML(model.normalize(shared.ed.doc))], { type: 'text/html' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = render.slugify(shared.ed.doc.name) + '.html';
    a.click();
    setTimeout(function() { URL.revokeObjectURL(a.href); }, 1000);
  }

  return {
    showTemplates: showTemplates,
    showOpen: showOpen,
    previewPNG: previewPNG,
    preview: preview,
    recordSave: recordSave,
    saveCurrent: saveCurrent,
    PANEL_UNAVAILABLE: PANEL_UNAVAILABLE,
    exportHTML: exportHTML
  };
});
