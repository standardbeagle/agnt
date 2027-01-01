// Opening and closing the editor, full screen or on the live page.
window.__devtool_part('board/editor-shell', [
  'board/shared', 'board/model', 'board/sanitize', 'board/templates', 'board/requests',
  'board/editor-styles', 'board/widgets', 'board/drafts', 'board/editor-chrome', 'board/canvas',
  'board/selected-nodes', 'board/edit-nodes', 'board/inspector', 'board/keys', 'board'
], function(
  shared, model, sanitize, templates, requests, editorStyles, widgets, drafts, editorChrome, canvas,
  selectedNodes, editNodes, inspector, keys, root
) {
  'use strict';

  var T = window.__devtoolTokens || null;
  var Place = window.__devtool_board_place;
  var Z = (T && T.z) || { overlay: 2147483600, panel: 2147483644, toast: 2147483645 };

  // startDoc is the document a new board opens with.
  function startDoc(opts, target) {
    var doc;
    if (opts.doc) doc = model.normalize(opts.doc);
    else if (opts.template && templates.TEMPLATES[opts.template]) doc = templates.TEMPLATES[opts.template].build();
    else if (target && target.kind === 'component') {
      doc = model.create({ name: 'New component', root: model.node('frame', { name: 'Component',
        style: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '16px', minHeight: '120px' } }) });
    } else doc = templates.TEMPLATES.blank.build();
    if (target && !opts.doc) {
      if (target.kind === 'page' && !opts.template) doc.name = target.layoutOnly ? 'New page' : pathName(target.path);
      var el = Place.resolve(target);
      if (el) Object.assign(doc.tokens, safeTokens(Place.lookTokens(el)));
    }
    if (opts.name) doc.name = String(opts.name).slice(0, 120);
    return doc;
  }
  function safeTokens(t) {
    Object.keys(t).forEach(function(k) { if (typeof t[k] !== 'string' || t[k].length > 400 || sanitize.badValue(t[k])) delete t[k]; });
    return t;
  }
  // pathName: "/team/new-report" reads "New report".
  function pathName(path) {
    var last = '';
    try { last = decodeURIComponent(path.split('/').filter(Boolean).pop() || ''); } catch (e) { last = ''; }
    last = last.replace(/[^\w]+/g, ' ').trim().slice(0, 60);
    return last ? last.charAt(0).toUpperCase() + last.slice(1) : 'Home';
  }

  // A saved replacement can need an asynchronous identity check. Start
  // its spot on this route so it can verify or show the refusal reason.
  function trySpot(target) {
    return !!target && (target.relation === 'replace' && Place.samePath(target) || Place.canPlace(target));
  }

  // open({ doc | slug | template, name, target, full }). With a target (given,
  // or saved in the board) that is on this page, the board opens there;
  // otherwise, and with full: true, it opens full screen.
  function open(opts) {
    opts = opts || {};
    if (shared.ed) close();
    var target = Place.normalizeTarget(opts.target);
    var doc = startDoc(opts, target);
    if (!target) target = doc.target || null;

    var host = widgets.el('div', { 'data-agnt-board': '' });
    var shadow = host.attachShadow({ mode: 'open' });
    document.documentElement.appendChild(host);

    shared.ed = {
      host: host, shadow: shadow, doc: doc, slug: opts.slug || null, target: target, onPage: false,
      bp: 'base', showAll: false, fit: true, selected: null, history: [], future: [], dirty: !!opts.dirty,
      modified: opts.modified || 0
    };
    // A board override is a minimum width. Never infer one for a range
    // with an upper bound, or from a preview width alone.
    var scope = doc.redesign && doc.redesign.inspectScope;
    var min = typeof scope === 'string' && /^@(?:media|container)(?: [\w-]+)?\s*\(\s*(?:min-width\s*:|width\s*>=)\s*([\d.]+)px\s*\)$/i.exec(scope.split(' · ')[0]);
    var override = min && doc.breakpoints.slice(1).find(function(bp) { return (bp.minWidth || bp.width) === +min[1]; });
    if (override) shared.ed.bp = override.id;
    shared.ed.onPage = !override && !opts.full && !!target && (!!opts.wait || trySpot(target));
    buildView();
    editNodes.commit(true);
    if (doc.redesign && opts.focus) {
      shared.ed.initialTool = opts.focus;
      selectedNodes.select(opts.focus.id);
      if (shared.ed.onPage) editorChrome.togglePanel(shared.ed.panels.props, true);
    }
    if (doc.redesign && (scope || doc.redesign.attachedEdits) && !opts.focus && shared.ed.onPage) editorChrome.togglePanel(shared.ed.panels.props, true);
    window.addEventListener('keydown', keys.onToolEscape, true);
    document.addEventListener('keydown', keys.onKey, true);
    document.addEventListener('keyup', keys.onKeyUp, true);
    document.addEventListener('paste', editNodes.onPaste, true);
    document.addEventListener('copy', keys.onCopyEvent, true);
    document.addEventListener('cut', keys.onCutEvent, true);
    if (opts.slug && !opts.doc) {
      var opening = shared.ed;
      opening.opened = Promise.all([requests.load(opts.slug), requests.request('stat', { slug: opts.slug })]).then(function(r) {
        if (shared.ed !== opening) return;
        shared.ed.slug = opts.slug; shared.ed.modified = r[1] && r[1].modified || 0;
        showDoc(r[0], opts.full);
        drafts.watchFile(shared.ed);
      }, function(e) { widgets.toast(e.message, true); throw e; });
      opening.opened.catch(function() { /* the toast said it */ });
    } else if (opts.slug) drafts.watchFile(shared.ed);
    return root.api;
  }

  // showDoc puts a document just read from disk into the editor, on the page
  // when it belongs to a place on this one.
  function showDoc(doc, full) {
    var changeChrome = !!shared.ed.doc.redesign !== !!doc.redesign;
    shared.ed.doc = doc;
    shared.ed.view = null;
    shared.ed.selected = null;
    shared.ed.sent = false;
    shared.ed.target = doc.target || null;
    var onPage = !full && trySpot(shared.ed.target);
    if (onPage || shared.ed.onPage || changeChrome) { shared.ed.onPage = onPage; buildView(); }
    editNodes.commit(true);
    shared.ed.dirty = false;
    drafts.storeDraft();
    if (!onPage && !full && doc.target) {
      widgets.toast(Place.samePath(doc.target) ? 'Shown full screen: ' + (doc.target.name || doc.target.selector || 'its place') + ' is not on this page now' :
        'Shown full screen: this board belongs on ' + doc.target.path);
    }
  }

  function close(reason) {
    if (!shared.ed) return;
    if (shared.ed.check) shared.ed.check.back();
    if (shared.ed.editing) shared.ed.editing(false, true);
    inspector.dismissBoardTool();
    var was = shared.ed;
    if (reason === 'discard') shared.ed.dirty = false;
    if (shared.ed.handFont) shared.ed.handFont.releaseHandFont(shared.ed);
    drafts.storeDraft(true);
    window.removeEventListener('keydown', keys.onToolEscape, true);
    document.removeEventListener('keydown', keys.onKey, true);
    document.removeEventListener('keyup', keys.onKeyUp, true);
    document.removeEventListener('paste', editNodes.onPaste, true);
    document.removeEventListener('copy', keys.onCopyEvent, true);
    document.removeEventListener('cut', keys.onCutEvent, true);
    clearInterval(shared.ed.inkTimer);
    clearInterval(shared.ed.watchTimer);
    dropView();
    shared.ed.host.remove();
    shared.ed = null;
    if (was.onPage && was.dirty && reason !== 'built') {
      notice('Board closed with unsaved changes. Tools → Design on this page → Continue brings it back.');
    }
  }

  // notice speaks on the page after the editor is gone.
  function notice(msg) {
    var t = window.__devtool_toast;
    if (t && typeof t.info === 'function') t.info(msg, 'Design board');
    else console.log('[DevTool] ' + msg);
  }

  // ---- full screen and on the page --------------------------------------------
  // The same editor state in two views. Switching rebuilds only the view, so
  // undo, the selection and unsaved work carry over.
  function rememberTool() {
    var active = shared.ed.selected && shared.ed.shadow.querySelector('[data-board-tools][open] [data-board-editor]');
    if (active && active.dataset.boardEditor && active.dataset.nodeId === shared.ed.selected) {
      shared.ed.initialTool = { id: shared.ed.selected, tool: active.dataset.boardEditor, view: active.remember() };
    }
  }
  function buildView() {
    if (shared.ed.check) shared.ed.check.back();
    rememberTool();
    dropView();
    shared.ed.shadow.textContent = '';
    shared.ed.shadow.appendChild(widgets.el('style', { text: editorStyles.EDITOR_CSS }));
    shared.ed.host.style.cssText = 'position:fixed;inset:0;z-index:' + Z.overlay + ';' + (shared.ed.onPage ? 'pointer-events:none;' : '');
    if (shared.ed.onPage) { shared.ed.host.id = '__devtool-board'; shared.ed.showAll = false; shared.ed.fit = true; shared.ed.zoom = null; editorChrome.buildOnPage(); }
    else { shared.ed.host.removeAttribute('id'); editorChrome.buildChrome(); }
    if (shared.ed.doc.redesign) {
      var editor = window.__devtool_style_editor;
      var bug = editor && editor._launcher && editor._launcher();
      if (bug) {
        shared.ed.launchObserver = new MutationObserver(fitProperties);
        shared.ed.launchObserver.observe(bug, { attributes: true, attributeFilter: ['style'] });
      }
      window.addEventListener('resize', fitProperties);
      if (shared.ed.onPage) window.addEventListener('scroll', editorChrome.checkPropertiesOverlap, true);
      fitProperties();
    }
  }
  function fitProperties() {
    if (!shared.ed || !shared.ed.doc.redesign) return;
    if (shared.ed.onPage) return editorChrome.clearOfSelection();
    var editor = window.__devtool_style_editor;
    if (!editor || !editor._panelBounds) return;
    var r = shared.ed.insp.getBoundingClientRect();
    var limits = editor._panelBounds(r.left, r.width);
    shared.ed.insp.style.marginBottom = Math.max(0, window.innerHeight - limits.bottom) + 'px';
    shared.ed.insp.style.marginTop = Math.max(0, limits.top - shared.ed.shadow.querySelector('.bar').getBoundingClientRect().bottom) + 'px';
  }
  function dropView() {
    if (shared.ed.launchObserver) shared.ed.launchObserver.disconnect();
    window.removeEventListener('resize', fitProperties);
    window.removeEventListener('scroll', editorChrome.checkPropertiesOverlap, true);
    if (shared.ed.editing) shared.ed.editing(false, true);
    var spot = shared.ed.spot, shell = shared.ed.shell, fit = shared.ed.dockFit;
    shared.ed.spot = shared.ed.shell = shared.ed.dockFit = null;
    if (spot) spot.destroy();
    if (fit) window.removeEventListener('resize', fit);
    if (shell) shell.close('api');
  }
  // canvasRoot is the shadow root the board's elements are drawn in.
  function canvasRoot() { return shared.ed.spot ? shared.ed.spot.root : shared.ed.shadow; }

  function goFull() {
    if (!shared.ed || !shared.ed.onPage) return;
    shared.ed.onPage = false;
    buildView();
    canvas.paint();
    drafts.storeDraft();
  }
  // goOnPage moves the open board to a place on this page; false when it
  // cannot go there.
  function goOnPage(target) {
    if (!shared.ed) return false;
    target = Place.normalizeTarget(target || shared.ed.target);
    if (!Place.canPlace(target)) return false;
    var moved = !Place.sameTarget(target, shared.ed.target);
    shared.ed.target = target;
    shared.ed.onPage = true;
    shared.ed.sent = false;
    buildView();
    if (moved) editNodes.commit(); else canvas.paint();
    drafts.storeDraft();
    return true;
  }

  // ---- starting on the page ---------------------------------------------------
  // begin opens a new board at target, or moves the open one there.
  function begin(target, opts) {
    if (shared.ed) { goOnPage(target); return; }
    open(Object.assign({}, opts, { target: target }));
    if (shared.ed && shared.ed.spot) shared.ed.spot.reveal();
  }
  // newPageHere designs this route's content area. Returns '' or why it cannot.
  function newPageHere(opts) {
    var found = Place.pageTarget();
    if (!found.target) { if (shared.ed) widgets.toast(found.error, true); else notice(found.error); return found.error; }
    begin(found.target, opts);
    return '';
  }
  // pickComponent asks the user to point at the place.
  function pickComponent(opts) {
    var hidden = shared.ed;
    if (hidden) { hidden.host.style.display = 'none'; if (hidden.shell) hidden.shell.el.style.display = 'none'; }
    var show = function() {
      if (!hidden || shared.ed !== hidden) return;
      hidden.host.style.display = '';
      if (hidden.shell) hidden.shell.el.style.display = '';
    };
    Place.pick(function(target, relation) {
      var t = Place.componentTarget(target, relation);
      show();
      if (!t || !Place.canPlace(t)) {
        var msg = 'A component cannot go there. Pick the element around it.';
        if (shared.ed) widgets.toast(msg, true); else notice(msg);
        return;
      }
      begin(t, opts);
    }, show);
  }
  // designBeside asks where a component goes around an element that is
  // already chosen (Inspect's).
  function designBeside(target) {
    var make = function(relation, text, meta) {
      var t = Place.componentTarget(target, relation);
      var can = !!t && Place.canPlace(t);
      return { text: text, meta: can ? meta : 'Not possible for this element', off: !can, go: function() { begin(t); } };
    };
    chooser('Design a component here', [
      make('before', 'Before it', 'Above, or to the left in a row'),
      make('after', 'After it', 'Below, or to the right in a row'),
      make('inside', 'Inside it', 'At the end of its content')
    ]);
  }

  // startOnPage is the panel's "Design on this page": what to design, and where.
  function startOnPage() {
    var found = Place.pageTarget();
    var items = [];
    var draft = shared.ed ? null : drafts.readDraft();
    if (draft && !draft.open && draft.dirty) {
      items.push({ text: 'Continue “' + draft.doc.name + '”', meta: 'Closed with unsaved changes', go: function() { drafts.openDraft(draft); } });
    }
    items.push({ text: found.target && !found.target.layoutOnly ? 'This page' : 'A new page in this layout', off: !found.target,
      meta: found.target ? (found.target.layoutOnly ? 'This page has content, so it is hidden while you draw and comes back after' :
        'Draw in the empty content area of ' + found.target.path) : found.error, go: function() { newPageHere(); } });
    items.push({ text: 'A component', meta: 'Point at the page: it goes before, after or inside an element', go: function() { pickComponent(); } });
    if (!shared.ed || shared.ed.onPage) {
      items.push({ text: 'Full screen', meta: 'A standalone page, such as a landing page', go: function() { if (shared.ed) goFull(); else open(); } });
    }
    chooser('Design on this page', items);
  }

  // chooser shows a small dialog, in the editor or on its own.
  function chooser(title, items) {
    var old = document.getElementById('__devtool-board-start');
    if (old) old.remove();
    var grid = widgets.el('div', { class: 'grid' });
    var done;
    items.forEach(function(it) {
      var b = widgets.el('button', { onclick: function() { done(); it.go(); } }, [widgets.el('div', { text: it.text, style: 'font-weight:600' }), widgets.el('div', { class: 'meta', text: it.meta })]);
      if (it.off) b.disabled = true;
      grid.appendChild(b);
    });
    if (shared.ed) { var d = widgets.dialog(title, grid); done = function() { d.remove(); }; return; }
    var host = widgets.el('div', { id: '__devtool-board-start' });
    host.style.cssText = 'position:fixed;inset:0;z-index:' + Z.overlay + ';';
    var shadow = host.attachShadow({ mode: 'open' });
    shadow.appendChild(widgets.el('style', { text: editorStyles.EDITOR_CSS }));
    var stack = window.__devtoolOverlayStack;
    done = function() { if (stack) stack.pop('board-start'); host.remove(); };
    shadow.appendChild(widgets.el('div', { class: 'dlg', onclick: function(e) { if (e.target === this) done(); } }, [
      widgets.el('div', { role: 'dialog', 'aria-label': title }, [widgets.el('h3', { text: title }), grid,
        widgets.el('div', { class: 'row', style: 'margin-top:12px;text-align:right' }, [widgets.el('button', { class: 'btn', text: 'Cancel', onclick: function() { done(); } })])])
    ]));
    document.documentElement.appendChild(host);
    if (stack) stack.push('board-start', done);
    var first = grid.querySelector('button:not([disabled])');
    if (first) first.focus();
  }

  // drawOver opens sketch mode above the board: every drawing tool works on
  // it, and the ink is saved with the board.
  function drawOver() {
    var sk = window.__devtool_sketch;
    if (!sk || typeof sk.init !== 'function') { widgets.toast('Sketch mode is not available on this page', true); return; }
    if (!(sk.state && sk.state.isActive)) sk.init();
    if (shared.ed.doc.ink && typeof sk.fromJSON === 'function') sk.fromJSON(shared.ed.doc.ink);
    // Keep the board's copy of the ink current while sketch is open, so
    // closing sketch mode (which clears its canvas) does not lose it.
    clearInterval(shared.ed.inkTimer);
    var board = shared.ed;
    board.inkTimer = setInterval(function() {
      if (shared.ed !== board) { clearInterval(board.inkTimer); return; }
      var ink = typeof sk.toJSON === 'function' ? sk.toJSON() : null;
      if (ink && ink.elements && ink.elements.length) { board.doc.ink = ink; board.dirty = true; }
      if (!(sk.state && sk.state.isActive)) clearInterval(board.inkTimer);
    }, 500);
  }

  return {
    trySpot: trySpot,
    open: open,
    showDoc: showDoc,
    close: close,
    notice: notice,
    rememberTool: rememberTool,
    canvasRoot: canvasRoot,
    goFull: goFull,
    goOnPage: goOnPage,
    newPageHere: newPageHere,
    pickComponent: pickComponent,
    designBeside: designBeside,
    startOnPage: startOnPage,
    drawOver: drawOver
  };
});
