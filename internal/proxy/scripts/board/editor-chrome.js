// The editor's bars, panels and dock, and keeping them off the selection.
window.__devtool_part('board/editor-chrome', [
  'board/shared', 'board/model', 'board/sanitize', 'board/stencils', 'board/render',
  'board/editor-styles', 'board/widgets', 'board/save-dialog', 'board/editor-shell',
  'board/breakpoints', 'board/canvas', 'board/pages-and-components', 'board/edit-nodes',
  'board/inspector', 'board/tokens-panel'
], function(
  shared, model, sanitize, stencils, render, editorStyles, widgets, saveDialog, editorShell,
  breakpoints, canvas, pagesAndComponents, editNodes, inspector, tokensPanel
) {
  'use strict';

  var Place = window.__devtool_board_place;

  // stamped is the document with its place in it.
  function stamped(doc) {
    if (shared.ed && shared.ed.target) {
      doc.target = Object.assign({}, shared.ed.target);
      var w = shared.ed.onPage && shared.ed.spot && shared.ed.spot.width();
      if (w) doc.target.width = w;
    } else delete doc.target;
    return doc;
  }

  function buildChrome() {
    var s = shared.ed.shadow;
    var bpSeg = widgets.el('div', { class: 'seg', role: 'group', 'aria-label': 'Breakpoint' });
    shared.ed.bpSeg = bpSeg;
    breakpoints.fillBreakpoints();
    var fidSeg = widgets.el('div', { class: 'seg', role: 'group', 'aria-label': 'Fidelity' }, [
      widgets.el('button', { 'data-fid': 'wireframe', text: 'Wireframe', onclick: function() { editNodes.setFidelity('wireframe'); } }),
      widgets.el('button', { 'data-fid': 'hifi', text: 'Hi-fi', onclick: function() { editNodes.setFidelity('hifi'); } })
    ]);
    var name = widgets.el('input', { class: 'name', 'aria-label': 'Board name', onchange: function() { shared.ed.doc.name = name.value || 'Untitled board'; editNodes.commit(); } });
    shared.ed.nameInput = name;
    shared.ed.pageSel = widgets.el('select', { class: 'pages', 'aria-label': 'Page', onchange: function() {
      var v = shared.ed.pageSel.value;
      if (v.slice(0, 2) === 'p:') pagesAndComponents.goPage(v.slice(2));
    } });
    shared.ed.playBtn = widgets.el('button', { class: 'btn', text: 'Play', title: 'Click through the prototype links; Esc stops', 'aria-pressed': 'false', onclick: function() { canvas.setPlay(!shared.ed.play); } });
    var onPage = shared.ed.onPage;
    shared.ed.zoomLabel = null;
    var bar = widgets.el('div', { class: 'bar' }, [
      name, shared.ed.doc.redesign ? null : shared.ed.pageSel,
      shared.ed.doc.redesign ? null : widgets.el('button', { class: 'btn', text: 'Pages', title: 'Add, rename and remove pages', onclick: pagesAndComponents.showPages }),
      shared.ed.doc.redesign ? null : shared.ed.playBtn, bpSeg, shared.ed.doc.redesign ? null : fidSeg,
      onPage ? null : widgets.el('div', { class: 'seg', role: 'group', 'aria-label': 'Zoom' }, [
        widgets.el('button', { text: '−', title: 'Zoom out (Ctrl+−)', 'aria-label': 'Zoom out', onclick: function() { canvas.stepZoom(-1); } }),
        shared.ed.zoomLabel = widgets.el('button', { 'data-zoom': '', text: 'Fit', title: 'Fit to the canvas (Ctrl+0); Ctrl+1 for 100%', onclick: function() { canvas.setZoom(shared.ed.zoom ? null : 1); } }),
        widgets.el('button', { text: '+', title: 'Zoom in (Ctrl+=)', 'aria-label': 'Zoom in', onclick: function() { canvas.stepZoom(1); } })
      ]),
      widgets.el('span', { class: 'sp' }),
      shared.ed.doc.redesign ? null : widgets.el('button', { class: 'btn', text: 'New', title: 'Start from a template', onclick: saveDialog.showTemplates }),
      widgets.el('button', { class: 'btn', text: 'Open', onclick: saveDialog.showOpen }),
      shared.ed.doc.redesign ? null : widgets.el('button', { class: 'btn', text: 'Tokens', title: 'Colours, radii and fonts for the hi-fi look', onclick: tokensPanel.showTokens }),
      widgets.el('button', { class: 'btn', text: 'Draw', title: 'Annotate with the sketch tools', onclick: editorShell.drawOver }),
      widgets.el('button', { class: 'btn', text: 'Export HTML', onclick: saveDialog.exportHTML }),
      onPage ? null : widgets.el('button', { class: 'btn', text: 'On the page', title: 'Design it where it goes: in this page\'s content area, or beside an element', onclick: function() { if (!editorShell.goOnPage()) editorShell.startOnPage(); } }),
      widgets.el('button', { class: 'btn', text: 'Save', onclick: function() { saveDialog.saveCurrent(false); } }),
      widgets.el('button', { class: 'btn', text: 'Share', title: 'Save, then ask your AI to publish a read-only link with comments', onclick: function() { saveDialog.saveCurrent('share'); } }),
      onPage ? null : widgets.el('button', { class: 'btn primary', text: 'Send to AI', title: shared.ed.doc.redesign ? 'Review changes before sending' : 'Save, then put a build request in the agnt panel', onclick: function() { saveDialog.saveCurrent(true); } }),
      onPage ? null : widgets.el('button', { class: 'btn', text: 'Close', 'aria-label': 'Close board', onclick: function() { editorShell.close(); } })
    ]);

    if (shared.ed.doc.redesign && !onPage) {
      var menu = widgets.el('details', { class:'board-actions' }, [
        widgets.el('summary', { class:'btn', text:'⋯', 'aria-label':'More board actions' })
      ]);
      var actions = menu.appendChild(widgets.el('div', {}));
      var send = bar.querySelector('.primary');
      bar.insertBefore(menu, send);
      var spacer = bar.querySelector('.sp');
      while (spacer.nextSibling !== menu) actions.appendChild(spacer.nextSibling);
      actions.addEventListener('click', function(e) { if (e.target.closest('button')) menu.open = false; });
      bar.addEventListener('focusout', function(e) { if (!menu.contains(e.relatedTarget)) menu.open = false; });
    }

    shared.ed.compPal = null;
    var pal = shared.ed.doc.redesign ? null : stencilPalette();
    shared.ed.insp = widgets.el('div', { class: 'insp', 'aria-label': 'Inspector' });
    if (onPage) return { bar: bar, pal: pal };
    shared.ed.stage = widgets.el('div', { class: 'stage' });
    canvas.wireStage(shared.ed.stage);
    s.appendChild(widgets.el('div', { class: shared.ed.doc.redesign ? 'ed redesign' : 'ed' }, [bar, pal, shared.ed.stage, shared.ed.insp]));
    return null;
  }

  function stencilPalette() {
    var pal = widgets.el('div', { class: 'pal', 'aria-label': 'Stencils' });
    shared.ed.compPal = widgets.el('div', {});
    pal.appendChild(shared.ed.compPal);
    pal.appendChild(widgets.el('h4', { text: 'Containers' }));
    var ct = widgets.el('div', { class: 'tiles' });
    Object.keys(stencils.CONTAINERS).forEach(function(id) {
      ct.appendChild(widgets.paletteButton(stencils.CONTAINERS[id].label, function() { return stencils.container(id); }));
    });
    ct.appendChild(widgets.paletteButton('Text', function() { return model.node('text', { text: 'Text' }); }));
    ct.appendChild(widgets.paletteButton('Image', function() { return model.node('image', { text: 'Image', style: { minHeight: '160px' } }); }));
    ct.appendChild(widgets.el('button', { text: 'Upload image', title: 'PNG, JPEG, GIF or WebP; you can also drop or paste images onto the board', onclick: function() { canvas.chooseImage(); } }));
    ct.appendChild(widgets.paletteButton('HTML', function() { return model.node('html', { html: '<p>Custom <strong>HTML</strong></p>' }); }));
    pal.appendChild(ct);
    var cats = {};
    Object.keys(stencils.STENCILS).forEach(function(id) { (cats[stencils.STENCILS[id].cat] = cats[stencils.STENCILS[id].cat] || []).push(id); });
    Object.keys(cats).forEach(function(cat) {
      pal.appendChild(widgets.el('h4', { text: cat }));
      var tiles = widgets.el('div', { class: 'tiles' });
      cats[cat].forEach(function(id) { tiles.appendChild(widgets.paletteButton(stencils.STENCILS[id].label, function() { return stencils.stencil(id); })); });
      pal.appendChild(tiles);
    });

    return pal;
  }

  // ---- the editor on the page ---------------------------------------------------
  // A small dock (the shared mode shell) at the foot of the window, and three
  // floating panels: blocks, properties and the rest of the toolbar. Each can
  // be moved by its header and closed.
  function buildOnPage() {
    var parts = buildChrome();
    var board = shared.ed;
    shared.ed.panels = {
      blocks: parts.pal && floating('Blocks', parts.pal, 'left'),
      props: floating('Properties', shared.ed.insp, 'right', shared.ed.doc.redesign ? 'design-props' : ''),
      more: floating('Board', parts.bar, 'left', 'more')
    };
    shared.ed.shadow.appendChild(widgets.el('div', { class: 'ed onpage' }, [shared.ed.panels.blocks, shared.ed.panels.more, shared.ed.panels.props]));

    shared.ed.spot = Place.spot(shared.ed.target, {
      onState: function(state, reason) { if (shared.ed === board) onSpotState(state, reason); },
      onWidth: function(w) { if (shared.ed === board) onSpotWidth(w); },
      onPageContent: function() {
        // The AI's page arrived while the board still covered it.
        if (shared.ed !== board || !board.sent || board.dirty || board.target.layoutOnly) return;
        editorShell.close('built');
        editorShell.notice('This page changed after you sent the board, so the board closed to show it. It is saved: Design board → Open.');
      }
    });
    shared.ed.spot.root.appendChild(widgets.el('style', { text: editorStyles.EDITOR_CSS }));
    shared.ed.stage = widgets.el('div', { class: 'spot-stage' + (shared.ed.target.relation === 'replace' ? ' in-place' : '') });
    canvas.wireStage(shared.ed.stage);
    shared.ed.spot.root.appendChild(shared.ed.stage);

    buildDock();
    shared.ed.spot.start();
  }

  function floating(title, body, side, cls) {
    var box = widgets.el('div', { class: 'fp' + (cls ? ' ' + cls : ''), role: 'region', 'aria-label': title });
    var head = widgets.el('div', { class: 'ph', title: 'Drag to move' }, [widgets.el('span', { text: title }),
      widgets.el('button', { text: '×', 'aria-label': 'Close ' + title, onclick: function() { togglePanel(box, false, true); } })]);
    box.appendChild(head);
    box.appendChild(body);
    box.style.top = '72px';
    box.style[side] = '12px';
    box.hidden = true;
    head.addEventListener('pointerdown', function(e) {
      if (e.button !== 0 || e.target.closest('button')) return;
      e.preventDefault();
      var r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      box.setAttribute('data-moved', '');
      function move(ev) {
        box.style.right = 'auto';
        box.style.left = Math.max(4, Math.min(ev.clientX - dx, window.innerWidth - r.width - 4)) + 'px';
        box.style.top = Math.max(4, Math.min(ev.clientY - dy, window.innerHeight - 44)) + 'px';
      }
      function up() {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        if (shared.ed && shared.ed.onPage && box === shared.ed.panels.props) checkPropertiesOverlap();
      }
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
    });
    return box;
  }

  // togglePanel shows or hides one panel. On a narrow window they share one
  // place, so opening one closes the others; blocks and the toolbar share a
  // side at any width.
  function togglePanel(box, show, byUser) {
    var P = shared.ed.panels;
    if (!P) return;
    if (show === undefined) show = box.hidden;
    if (box === P.props && byUser) shared.ed.propsOff = !show;
    if (show) {
      if (window.innerWidth <= 720) [P.blocks, P.props, P.more].forEach(function(x) { if (x) x.hidden = true; });
      else if (box === P.blocks) P.more.hidden = true;
      else if (box === P.more && P.blocks) P.blocks.hidden = true;
    }
    box.hidden = !show;
    syncDock();
  }

  function checkPropertiesOverlap() {
    if (!shared.ed || !shared.ed.onPage || !shared.ed.doc.redesign) return;
    var box = shared.ed.panels.props, frame = shared.ed.frames && shared.ed.frames[0];
    if (!box.hidden && frame && frame.frame.isConnected && intersectsPanel(box, frame.frame.getBoundingClientRect())) {
      clearOfSelection();
    }
  }

  function intersectsPanel(box, r) {
    var b = box.getBoundingClientRect();
    return b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
  }

  // clearOfSelection moves the properties to the other side when they would
  // cover the selected element, unless the user put them where they are.
  function clearOfSelection() {
    var box = shared.ed.panels && shared.ed.panels.props;
    var f = shared.ed.frames && shared.ed.frames[0], x = f && f.ids[shared.ed.selected];
    if (!box || box.hidden || !f || !f.frame.isConnected) return;
    if (!shared.ed.doc.redesign && (!x || window.innerWidth <= 720)) return;
    var r = (shared.ed.doc.redesign ? f.frame : x).getBoundingClientRect(), w = box.offsetWidth + 12, vw = window.innerWidth;
    if (box.hasAttribute('data-moved')) {
      if (!shared.ed.doc.redesign || !intersectsPanel(box, r)) return;
      box.removeAttribute('data-moved');
    }
    var rightClear = r.right <= vw - w, leftClear = r.left >= w;
    var left = !rightClear && leftClear && (!shared.ed.panels.blocks || shared.ed.panels.blocks.hidden) && shared.ed.panels.more.hidden;
    box.style.left = left ? '12px' : 'auto';
    box.style.right = left ? 'auto' : '12px';
    if (!shared.ed.doc.redesign) return;
    var editor = window.__devtool_style_editor;
    var limits = editor && editor._panelBounds && editor._panelBounds(box.getBoundingClientRect().left, box.offsetWidth);
    var floor = Math.min(window.innerHeight - 88, shared.ed.dockTop - 12, limits ? limits.bottom : window.innerHeight);
    var ceiling = Math.max(12, limits ? limits.top : 0);
    var top = ceiling;
    // A full-width component leaves no side gutter. Use the larger
    // vertical gap and keep the bottom dock clear.
    if (vw <= 720) {
      // The narrow layout pins Properties to the bottom with !important.
      if (intersectsPanel(box, r)) dockProperties();
      return;
    }
    if (!rightClear && !left) {
      var below = floor - r.bottom - 12, above = r.top - ceiling - 12;
      // Leave 240px of content after the draggable header and borders.
      var minimum = 244 + box.querySelector('.ph').offsetHeight;
      // A centred component can split enough free space into two short
      // gaps. Move it only as far as needed and measure the actual result:
      // document edges, sticky positioning and scroll snapping can clamp it.
      if (Math.max(above, below) < minimum && r.height + minimum + 12 <= floor - ceiling) {
        var up = Math.ceil(minimum - below), down = Math.ceil(minimum - above);
        var delta = down <= up && window.scrollY >= down ? -down : up;
        window.scrollBy({ top: delta, behavior: 'instant' });
        r = f.frame.getBoundingClientRect();
        below = floor - r.bottom - 12;
        above = r.top - ceiling - 12;
      }
      if (below >= above && below >= minimum) top = Math.max(ceiling, r.bottom + 12);
      else if (above >= minimum) {
        top = ceiling;
        floor = Math.min(floor, r.top - 12);
      } else {
        dockProperties();
        return;
      }
    }
    box.style.top = top + 'px';
    box.style.maxHeight = Math.max(0, floor - top) + 'px';

    // Finish dock and spot callbacks before replacing their view.
    function dockProperties() {
      Promise.resolve().then(function() {
        if (shared.ed && shared.ed.onPage && shared.ed.panels.props === box && !box.hidden) editorShell.goFull();
      });
    }
  }

  function buildDock() {
    var K = window.__devtoolKit;
    var board = shared.ed;
    var shell = shared.ed.shell = K.modeShell({
      mode: 'board', label: 'Board', icon: 'layers', id: '__devtool-board-dock', frame: false,
      primary: { label: 'Send to AI', icon: 'send', onClick: function() { saveDialog.saveCurrent(true); } },
      onClose: function(reason) {
        // A switch of view closes the shell after letting go of it.
        if (shared.ed === board && board.shell === shell && reason !== 'api') editorShell.close();
      }
    });
    // The shell focuses its first tool next frame. Do not let that blur
    // a text session opened as the board appears.
    board.dockReady = new Promise(function(resolve) { window.requestAnimationFrame(resolve); });
    // Escape here is staged (a dialog, the selection, then the board), so the
    // board's own key handler takes it, not the shared Escape stack.
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('mode:board');
    var d = shared.ed.dock = {
      add: K.button({ label: 'Add', icon: 'plus', variant: 'ghost', pressed: false, title: 'Blocks to add', onClick: function() { togglePanel(board.panels.blocks, undefined, true); } }),
      props: K.button({ label: 'Properties', icon: 'palette', iconOnly: true, variant: 'ghost', pressed: false, onClick: function() { togglePanel(board.panels.props, undefined, true); } }),
      undo: K.button({ label: 'Undo', icon: 'undo', iconOnly: true, variant: 'ghost', kbd: 'Mod+Z', onClick: editNodes.undo }),
      redo: K.button({ label: 'Redo', icon: 'redo', iconOnly: true, variant: 'ghost', kbd: 'Mod+Shift+Z', onClick: editNodes.redo }),
      size: K.button({ label: 'Fits', icon: 'devices', variant: 'ghost', onClick: function() { togglePanel(board.panels.more, undefined, true); } }),
      more: K.button({ label: board.doc.redesign ? 'Board actions and widths' : 'Name, widths, pages, templates and saving', icon: 'more', iconOnly: true, variant: 'ghost', pressed: false, onClick: function() { togglePanel(board.panels.more, undefined, true); } }),
      move: K.button({ label: 'Move it to another place on the page', icon: 'target', iconOnly: true, variant: 'ghost', onClick: editorShell.startOnPage }),
      full: K.button({ label: 'Full screen', icon: 'square', iconOnly: true, variant: 'ghost', onClick: editorShell.goFull })
    };
    d.size.id = '__devtool-board-size';
    ['add', 'props', 'undo', 'redo', 'size', 'more', 'move', 'full'].forEach(function(k) { if (k !== 'add' || !board.doc.redesign) shell.tools.appendChild(d[k]); });
    // At the foot of the window: a page's header and the top of the canvas
    // stay clear. Dragging the grip moves it for good.
    var fit = board.dockFit = function() {
      if (board.shell !== shell) return;
      var small = window.innerWidth <= 720;
      [d.add, d.size].forEach(function(b) { b.querySelector('.agnt-btn-label').style.display = small && b === d.add ? 'none' : ''; });
      shell.el.querySelector('.agnt-shell-mode').style.display = small ? 'none' : '';
      [d.undo, d.redo, d.move].forEach(function(b) { b.style.display = small ? 'none' : ''; });
      if (shell.el.style.left && shell.el.style.left !== '50%') return;
      // agnt's own button sits in a bottom corner: a dock that reaches the
      // corners goes above it.
      var h = shell.el.offsetHeight || 48;
      var gap = window.innerWidth - shell.el.offsetWidth < 160 ? 72 : 16;
      board.dockTop = Math.max(8, window.innerHeight - h - gap);
      shell.el.style.top = board.dockTop + 'px';
      board.host.style.setProperty('--above-dock', gap + h + 12 + 'px');
    };
    window.addEventListener('resize', fit);
    fit();
  }

  function syncDock() {
    var d = shared.ed.onPage && shared.ed.dock, P = shared.ed.panels;
    if (!d || !P) return;
    if (P.blocks) d.add.setAttribute('aria-pressed', String(!P.blocks.hidden));
    d.props.setAttribute('aria-pressed', String(!P.props.hidden));
    d.more.setAttribute('aria-pressed', String(!P.more.hidden));
    var w = shared.ed.spot.width(), bp = breakpoints.currentBreakpoint();
    d.size.querySelector('.agnt-btn-label').textContent = 'Preview · ' + (shared.ed.doc.redesign && shared.ed.fit ? 'Base' : bp.label) + ' · ' + (shared.ed.fit ? w : Math.min(bp.width, w)) + 'px';
    d.size.title = Place.label(shared.ed.target) + '. ' + (shared.ed.fit ? 'This place is ' + w + 'px wide. Editing ' + (shared.ed.doc.redesign ? 'base styles' : bp.label) + '.' :
      'Showing ' + bp.label + ' inside a place ' + w + 'px wide.') + ' Click for other widths.';
    // The new label can wrap the dock, which moves its top.
    shared.ed.dockFit();
    if (shared.ed.doc.redesign) clearOfSelection();
  }

  // What to say when the board's place is not on the screen.
  var AWAY = {
    route: function(t) { return 'This board belongs on ' + t.path + '. Go back there and it returns to its place.'; },
    missing: function(t) { return (t.name || t.selector || 'The content area') + ' is not on the page now. The board returns when it does.'; },
    evicted: function() { return 'The page keeps removing the board as it updates, so it cannot stay in place here.'; }
  };
  function onSpotState(state, reason) {
    if (shared.ed.away) { shared.ed.away.remove(); shared.ed.away = null; }
    if (state === 'placed') {
      matchCopy();
      syncDock();
      if (shared.ed.initialTool) inspector.paintInspector();
      return;
    }
    shared.ed.away = widgets.el('div', { class: 'away', role: 'status' }, [
      widgets.el('p', { text: (reason || AWAY[state](shared.ed.target)) + ' Nothing is lost.' }),
      widgets.el('div', { class: 'row' }, [
        widgets.el('button', { class: 'btn primary', text: 'Full screen', onclick: editorShell.goFull }),
        widgets.el('button', { class: 'btn', text: 'Choose another place', onclick: editorShell.startOnPage }),
        state === 'evicted' ? widgets.el('button', { class: 'btn', text: 'Try again', onclick: function() { shared.ed.spot.retry(); } }) : null
      ])
    ]);
    shared.ed.shadow.appendChild(shared.ed.away);
  }

  // layoutAt is the breakpoint a container that wide gets: the widest rule it
  // reaches, exactly as the container query decides.
  function layoutAt(w) {
    var out = shared.ed.doc.breakpoints[0];
    if (shared.ed.doc.redesign) return out;
    shared.ed.doc.breakpoints.forEach(function(bp, i) { if (i > 0 && (bp.minWidth || bp.width) <= w && (bp.minWidth || bp.width) >= (out.minWidth || 0)) out = bp; });
    return out;
  }
  function onSpotWidth(w) {
    // Taller content can add a scrollbar that takes the width back under a
    // breakpoint. Do not chase that: one change back in half a second holds.
    var next = layoutAt(w).id, now = Date.now();
    if (shared.ed.fit && next !== shared.ed.bp && !(shared.ed.lastFlip && shared.ed.lastFlip.from === next && now - shared.ed.lastFlip.at < 500)) {
      shared.ed.lastFlip = { from: shared.ed.bp, at: now };
      canvas.paint();
    } else if (!shared.ed.fit && (breakpoints.currentBreakpoint().minWidth || 0) > w) {
      shared.ed.fit = true;
      canvas.paint();
    } else { matchCopy(); breakpoints.fillBreakpoints(); breakpoints.pressBreakpoint(); syncDock(); }
  }

  // matchCopy keeps the margins of the captured first and last child from
  // counting twice. The spot already has them outside, where they were, and
  // the frame is a size container, which holds margins in. What the capture
  // had is taken off, so a later edit to such a margin still moves things.
  function matchCopy() {
    var f = shared.ed.frames && shared.ed.frames[0], was = shared.ed.spot && shared.ed.target.relation === 'replace' && shared.ed.spot.original();
    if (!f || !was || !f.frame.isConnected) return;
    var width = f.frame.getBoundingClientRect().width, edges = shared.ed.copyEdges;
    if (!edges || edges.width !== width) {
      var first = shared.ed.doc.redesign.baseline;
      var r = render.render(Object.assign({}, shared.ed.doc, { root: first }), 'container', first);
      var probe = widgets.el('div', { style: 'width:' + width + 'px;container-type:inline-size;container-name:board;' +
        (sanitize.blockRoot(first) ? '' : 'display:flex;flex-direction:column') });
      var root = probe.attachShadow({ mode: 'open' });
      root.appendChild(r.style);
      root.appendChild(r.root);
      shared.ed.stage.appendChild(probe);
      var outer = probe.getBoundingClientRect(), inner = r.root.getBoundingClientRect(), insets = Place.childInsets(r.root);
      probe.remove();
      var past = { top: inner.top - outer.top, bottom: outer.bottom - inner.bottom };
      // Some components held these margins inside their box on the page: a
      // flex or grid item, its own formatting context, or a clearfix, whose
      // generated content the copy lacks. There the child was further in.
      var holds = edges ? edges.holds : {};
      if (!edges) ['top', 'bottom'].forEach(function(side) {
        holds[side] = was.item || Math.abs(insets[side] + past[side] - was.insets[side]) < Math.abs(insets[side] - was.insets[side]);
      });
      edges = shared.ed.copyEdges = { width: width, past: past, holds: holds };
    }
    ['top', 'bottom'].forEach(function(side) {
      if (edges.holds[side]) f.frame.querySelector('.agb').classList.toggle('holds-' + side, f.frame.style.display === 'block');
      else f.frame.style.setProperty('margin-' + side, -edges.past[side] + 'px');
    });
  }

  // chooseBreakpoint shows one width. On the page only widths that fit are
  // possible: the canvas is as wide as its place.
  function chooseBreakpoint(id) {
    if (shared.ed.onPage) {
      var bp = shared.ed.doc.breakpoints.filter(function(b) { return b.id === id; })[0];
      var w = shared.ed.spot.width();
      if (id === '*') { widgets.toast('Every width side by side needs more room than this place has: use Full screen'); return; }
      if (bp && (bp.minWidth || 0) > w) {
        widgets.toast(bp.label + ' starts at ' + bp.minWidth + 'px and this place is ' + w + 'px wide, so it cannot be shown here. Use Full screen, or a wider window.');
        return;
      }
    }
    shared.ed.fit = false;
    shared.ed.showAll = id === '*';
    if (!shared.ed.showAll) shared.ed.bp = id;
    canvas.paint();
  }

  return {
    stamped: stamped,
    buildChrome: buildChrome,
    buildOnPage: buildOnPage,
    togglePanel: togglePanel,
    checkPropertiesOverlap: checkPropertiesOverlap,
    clearOfSelection: clearOfSelection,
    syncDock: syncDock,
    layoutAt: layoutAt,
    matchCopy: matchCopy,
    chooseBreakpoint: chooseBreakpoint
  };
});
