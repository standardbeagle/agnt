// Boards: Balsamiq-style wireframes and Webflow-style hi-fi designs.
//
// A board is a tree of nodes rendered as real DOM, so its layout *is* CSS: a
// grid container is display:grid with the user's grid-template-columns, gaps
// and spans, laid out by the browser. Wireframe and hi-fi are two themes over
// the same tree. Boards are saved in the project as .agnt/designs/<slug>.json
// (source of truth), <slug>.html (static render the AI builds from) and
// <slug>.png. docs/design/2026-12-07-boards-wireframe-and-hifi.md
//
// The editor runs full screen, or on the live page (board-place.js): the
// canvas sits in the page's own flow, at the width of its place, and the
// tools float over the page.
//
// board/ holds the parts; this file starts them and publishes
// window.__devtool_board (and __devtool.board via api.js).
window.__devtool_part('board', [
  'board/shared', 'board/model', 'board/sanitize', 'board/stencils', 'board/templates', 'board/render',
  'board/requests', 'board/save-dialog', 'board/redesign-request', 'board/drafts', 'board/editor-shell',
  'board/editor-chrome', 'board/breakpoints', 'board/canvas', 'board/selected-nodes',
  'board/pages-and-components', 'board/edit-nodes', 'board/tokens-panel'
], function(
  shared, model, sanitize, stencils, templates, render, requests, saveDialog, redesignRequest, drafts,
  editorShell, editorChrome, breakpoints, canvas, selectedNodes, pagesAndComponents, editNodes,
  tokensPanel
) {
  'use strict';

  var Place = window.__devtool_board_place;

  // Not in the shell, and not in the app's own iframes: they share this
  // tab's sessionStorage, but the board is the app page's.
  var context = window.__devtool_context;
  if (!context || !(context.isChrome() || context.isPassive())) {
    // After load, so a framework has taken over its server-rendered markup
    // before anything is added to it.
    var later = function() { setTimeout(drafts.restoreAfterReload, 300); };
    if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
  }

  var api = {
    // model
    snapshot: { styleKeys: Object.keys(sanitize.STYLE_PROPS), tokenName: sanitize.tokenName, tokenValue: sanitize.tokenValue, tokenRef: sanitize.tokenRef,
      inherited: model.INHERITED, tag: model.SEMANTIC, attrs: model.semanticAttrs, image: model.snapshotImage, maxText: model.MAX_TEXT,
      maxNodes: model.MAX_NODES, maxDepth: model.MAX_DEPTH },
    create: model.create, normalize: model.normalize, validate: model.validate, sanitizeStyle: sanitize.sanitizeStyle, frameError: sanitize.frameError,
    stencil: stencils.stencil, container: stencils.container, findNode: model.findNode, describe: render.describe, slugify: render.slugify,
    STENCILS: stencils.STENCILS, CONTAINERS: stencils.CONTAINERS, GRID_PRESETS: stencils.GRID_PRESETS, TEMPLATES: templates.TEMPLATES,
    template: function(id) { return templates.TEMPLATES[id] ? templates.TEMPLATES[id].build() : null; },
    // rendering
    compileCSS: render.compileCSS, render: render.render, toHTML: render.toHTML, sanitizeHTML: function(m) { return sanitize.sanitizeHTML(m).html; },
    previewPNG: saveDialog.previewPNG, buildRequest: redesignRequest.buildRequest, redesignDiff: redesignRequest.redesignDiff,
    // persistence
    list: requests.list, load: requests.load, save: requests.save,
    // editor
    open: editorShell.open, close: function(opts) { editorShell.close(opts && opts.discard === true ? 'discard' : undefined); },
    isOpen: function() { return !!shared.ed; },
    // on the page
    startOnPage: editorShell.startOnPage, newPageHere: editorShell.newPageHere, pickComponent: editorShell.pickComponent, designBeside: editorShell.designBeside,
    fullScreen: editorShell.goFull,
    onPage: function(target) { return editorShell.goOnPage(target); },
    // where: {onPage, state, target, width, breakpoint} of the open board.
    where: function() {
      if (!shared.ed) return null;
      return { onPage: shared.ed.onPage, state: shared.ed.onPage ? shared.ed.spot.state() : 'full', target: shared.ed.target ? Object.assign({}, shared.ed.target) : null,
        width: shared.ed.onPage ? shared.ed.spot.width() : 0, breakpoint: shared.ed.bp, fits: shared.ed.onPage && shared.ed.fit };
    },
    // openSaved resolves with where the saved board opened, in words.
    openSaved: function(slug, opts) {
      editorShell.open({ slug: slug, full: !!(opts && opts.full) });
      return shared.ed.opened.then(function() {
        if (!shared.ed) return 'closed';
        if (shared.ed.onPage) return 'on the page: ' + Place.label(shared.ed.target);
        return 'full screen' + (shared.ed.target ? ' (it belongs on ' + shared.ed.target.path + ')' : '');
      });
    },
    current: function() { return shared.ed ? JSON.parse(JSON.stringify(shared.ed.doc)) : null; },
    select: function(id) { if (shared.ed) selectedNodes.select(id); },
    insert: function(n, parentId, index) { if (shared.ed) editNodes.insert(n, parentId, index); },
    setBreakpoint: function(id) { if (shared.ed) editorChrome.chooseBreakpoint(id); },
    showAll: function() { if (shared.ed) editorChrome.chooseBreakpoint('*'); },
    setFidelity: function(f) { if (shared.ed) editNodes.setFidelity(f); },
    showTokens: function() { if (shared.ed) tokensPanel.showTokens(); },
    showBreakpoints: function() { if (shared.ed) breakpoints.showBreakpoints(); },
    checkForChanges: function() { return drafts.checkFile(shared.ed); },
    sendCheck: function() { return shared.ed && shared.ed.check; },
    saveCurrent: function(sendToAI) { return saveDialog.saveCurrent(sendToAI === 'share' ? 'share' : !!sendToAI); },
    shareRequest: redesignRequest.shareRequest,
    undo: function() { if (shared.ed) editNodes.undo(); },
    redo: function() { if (shared.ed) editNodes.redo(); },
    // selection, clipboard, images, zoom
    toggleSelect: function(id) { if (shared.ed) selectedNodes.toggleSelect(id); },
    selection: function() { return shared.ed ? selectedNodes.selectedIds() : []; },
    copy: function() { return shared.ed ? editNodes.copySelected(false) : false; },
    cut: function() { return shared.ed ? editNodes.copySelected(true) : false; },
    paste: function(nodes) { if (shared.ed) editNodes.pasteNodes(nodes || shared.clip); },
    group: function(kind) { if (shared.ed) editNodes.groupSelected(kind); },
    remove: function() { if (shared.ed) editNodes.removeSelected(); },
    duplicate: function() { if (shared.ed) editNodes.duplicateSelected(); },
    addImages: function(files) { return shared.ed ? editNodes.addImageFiles(files) : Promise.resolve(); },
    uploadImage: requests.uploadImage,
    setZoom: function(z) { if (shared.ed) canvas.setZoom(z); },
    // pages, components, prototype links
    pages: function() { return shared.ed ? model.pageList(shared.ed.doc).map(function(pg) { return { id: pg.id, name: pg.name }; }) : []; },
    addPage: function(name) { return shared.ed ? pagesAndComponents.addPage(name) : null; },
    goPage: function(id) { if (shared.ed) pagesAndComponents.goPage(id); },
    removePage: function(id) { if (shared.ed) pagesAndComponents.removePage(id); },
    renamePage: function(id, name) { if (shared.ed) pagesAndComponents.renamePage(id, name); },
    view: function() { return shared.ed ? Object.assign({}, shared.ed.view || { kind: 'page', id: model.HOME }) : null; },
    makeComponent: function() { if (shared.ed) pagesAndComponents.makeComponent(); },
    editComponent: function(id) { if (shared.ed) pagesAndComponents.editComponent(id); },
    detach: function() { if (shared.ed) pagesAndComponents.detachSelected(); },
    removeComponent: function(id) { if (shared.ed) pagesAndComponents.removeComponent(id); },
    setPlay: function(on) { if (shared.ed) canvas.setPlay(on); },
    zoom: function() { return shared.ed ? canvas.currentZoom() : 1; }
  };

  window.__devtool_board = api;

  return {
    api: api
  };
});

window.__devtool_part.start();
