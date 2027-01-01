// Painting the board on the canvas, and the mouse on it: pick, drag, drop, type.
window.__devtool_part('board/canvas', [
  'board/shared', 'board/model', 'board/sanitize', 'board/render', 'board/requests', 'board/widgets',
  'board/editor-shell', 'board/editor-chrome', 'board/breakpoints', 'board/selected-nodes',
  'board/pages-and-components', 'board/edit-nodes', 'board/inspector', 'board/layers'
], function(
  shared, model, sanitize, render, requests, widgets, editorShell, editorChrome, breakpoints,
  selectedNodes, pagesAndComponents, editNodes, inspector, layers
) {
  'use strict';

  function paint() {
    if (shared.ed.editing) return;
    var sk = window.__devtool_sketch;
    if (shared.ed.doc.fidelity !== 'wireframe' && shared.ed.handFont) {
      shared.ed.handFont.releaseHandFont(shared.ed);
      shared.ed.handFont = null;
    } else if (shared.ed.doc.fidelity === 'wireframe' && !shared.ed.handFont && sk && sk.loadHandFont) {
      var board = shared.ed;
      shared.ed.handFont = sk;
      var fontWait = sk.loadHandFont(board);
      if (fontWait) fontWait.then(function() { if (shared.ed === board && board.handFont) paint(); });
    }
    var s = shared.ed.shadow;
    shared.ed.nameInput.value = shared.ed.doc.name;
    if (shared.ed.onPage && shared.ed.fit) shared.ed.bp = editorChrome.layoutAt(shared.ed.spot.width()).id;
    if (shared.ed.bpSeg) breakpoints.fillBreakpoints(); // undo can change the breakpoints too
    breakpoints.pressBreakpoint();
    s.querySelectorAll('[data-fid]').forEach(function(b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-fid') === shared.ed.doc.fidelity)); });
    var tree = pagesAndComponents.viewRoot();
    pagesAndComponents.fillPages();
    pagesAndComponents.fillComponentPalette();
    var editingComp = shared.ed.view && shared.ed.view.kind === 'component' ? shared.ed.doc.components[shared.ed.view.id] : null;
    shared.ed.stage.classList.toggle('playing', !!shared.ed.play);

    shared.ed.stage.textContent = '';
    shared.ed.frames = [];
    var bps = shared.ed.showAll ? shared.ed.doc.breakpoints : [breakpoints.currentBreakpoint()];
    bps.forEach(function(bp) {
      var r = render.render(shared.ed.doc, 'container', tree);
      var frame = widgets.el('div', { class: 'frame' }, [r.style, r.root]);
      if (sanitize.blockRoot(tree)) frame.style.display = 'block';
      if (shared.ed.onPage) {
        // The real width of its place, never scaled.
        frame.agbScale = 1;
        frame.style.width = shared.ed.fit ? '100%' : Math.min(bp.width, shared.ed.spot.width()) + 'px';
        if (shared.ed.doc.redesign) frame.style.minHeight = '0';
        else if (shared.ed.target.kind === 'page') frame.style.minHeight = 'max(400px, calc(100vh - ' + Math.max(0, Math.round(shared.ed.spot.top() + window.scrollY)) + 'px))';
        shared.ed.stage.appendChild(frame);
        wireFrame(frame, r.ids, bp);
        shared.ed.frames.push({ frame: frame, ids: r.ids, bp: bp });
        editorChrome.matchCopy();
        return;
      }
      var captured = breakpoints.capturedPreview();
      var width = captured || bp.width;
      frame.style.width = width + 'px';
      // The captured component shows at its own size, not on a device page.
      frame.style.minHeight = captured ? '0' : Math.round(width * (width < 600 ? 1.8 : 0.62)) + 'px';
      var label = widgets.el('div', { class: 'frame-label', text: (editingComp ? '◆ ' + editingComp.name + ' (component, every instance follows) · ' : '') + (captured ? 'Preview · Base' : bp.label) + ' · ' + Math.round(width) + 'px' });
      var sizer = widgets.el('div', { class: 'frame-sizer' }, [frame]);
      shared.ed.stage.appendChild(widgets.el('div', { class: 'frame-wrap' }, [label, sizer]));
      // A frame wider than the stage is scaled down to fit, never reflowed:
      // the transform leaves its CSS width (and so its container queries)
      // at the breakpoint's width. "All" scrolls instead.
      // A zoom the user picked (ed.zoom) applies to every frame instead.
      var avail = shared.ed.stage.clientWidth - 48;
      var scale = shared.ed.zoom ? shared.ed.zoom : (!shared.ed.showAll && avail > 200 && width > avail ? avail / width : 1);
      if (captured && !shared.ed.zoom && frame.offsetHeight) {
        var room = shared.ed.stage.clientHeight - 48 - label.offsetHeight - 6;
        var fit = Math.min(avail / width, room / frame.offsetHeight);
        if (fit >= 1.5) {
          scale = Math.min(2, fit);
          sizer.parentNode.style.margin = 'auto';
        }
      }
      frame.agbScale = scale;
      if (scale !== 1) {
        frame.style.transform = 'scale(' + scale + ')';
        sizer.style.width = Math.round(width * scale) + 'px';
        sizer.style.height = Math.round(frame.offsetHeight * scale) + 'px';
        label.textContent += ' · shown at ' + Math.round(scale * 100) + '%';
      }
      wireFrame(frame, r.ids, bp);
      shared.ed.frames.push({ frame: frame, ids: r.ids, bp: bp });
    });
    if (shared.ed.zoomLabel) shared.ed.zoomLabel.textContent = shared.ed.zoom ? Math.round(shared.ed.zoom * 100) + '%' : 'Fit';
    selectedNodes.markSelection();
    inspector.paintInspector();
    editorChrome.syncDock();
  }

  // ---- zoom and pan ----------------------------------------------------------
  var ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3];
  // setZoom: a number from 0.1 to 4, or null to fit wide frames to the stage.
  function setZoom(z) {
    if (shared.ed.onPage) return; // the page's own zoom applies
    editorShell.rememberTool();
    shared.ed.zoom = z == null ? null : Math.min(4, Math.max(0.1, z));
    paint();
  }
  function currentZoom() {
    if (shared.ed.zoom) return shared.ed.zoom;
    var f = shared.ed.frames[0];
    return f && f.frame.agbScale || 1;
  }
  function stepZoom(dir) {
    var z = currentZoom();
    var next = dir > 0 ? ZOOMS.filter(function(x) { return x > z + 0.001; })[0] : ZOOMS.filter(function(x) { return x < z - 0.001; }).pop();
    setZoom(next || z);
  }
  function wireStage(stage) {
    stage.addEventListener('wheel', function(e) {
      if (shared.ed.editing || shared.ed.onPage || (!e.ctrlKey && !e.metaKey)) return; // plain wheel scrolls
      e.preventDefault();
      setZoom(currentZoom() * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    }, { passive: false });
    // Pan: drag with the middle button, or with Space held.
    var pan = null;
    stage.addEventListener('pointerdown', function(e) {
      if (shared.ed.editing || shared.ed.onPage) return;
      if (e.button !== 1 && !(e.button === 0 && shared.ed.spaceDown)) return;
      e.preventDefault();
      pan = { x: e.clientX, y: e.clientY, l: stage.scrollLeft, t: stage.scrollTop };
      stage.classList.add('panning');
      if (stage.setPointerCapture) try { stage.setPointerCapture(e.pointerId); } catch (err) {}
    });
    stage.addEventListener('pointermove', function(e) {
      if (!pan) return;
      stage.scrollLeft = pan.l - (e.clientX - pan.x);
      stage.scrollTop = pan.t - (e.clientY - pan.y);
    });
    var end = function() { pan = null; stage.classList.remove('panning'); };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    // Images dropped from the desktop become image elements.
    stage.addEventListener('dragover', function(e) {
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0) e.preventDefault();
    });
    stage.addEventListener('drop', function(e) {
      if (shared.ed.editing) { e.preventDefault(); e.stopPropagation(); return; }
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      e.preventDefault();
      e.stopPropagation();
      var t = e.target.closest && e.target.closest('[data-b]');
      if (t) selectedNodes.select(t.getAttribute('data-b'));
      var hit = t && selectedNodes.selectedNode();
      if (hit && render.lockedPlaceholder(shared.ed.doc, hit.node.id)) return widgets.toast('Keep the original element here.');
      if (hit && snapshotImageNode(hit.node)) replaceImage(shared.ed, hit.node, files);
      else editNodes.addImageFiles(files);
    }, true);
  }

  function snapshotImageNode(n) {
    return shared.ed.doc.redesign && n.staticNode && n.kind === 'image';
  }

  function replaceImage(board, n, files) {
    if (files.length !== 1) return widgets.toast('Drop one file to replace this image.', true);
    if (board.replacing) return widgets.toast('Wait for the current image upload to finish.', true);
    board.replacing = true;
    requests.uploadInto(board, files[0], function(path) {
      board.replacing = false;
      if (shared.ed !== board) return;
      var hit = model.findNode(pagesAndComponents.view(), n.id);
      if (!hit || hit.node !== n) throw new Error('The image changed or was removed during upload. Select it again.');
      n.src = path;
      delete n.snapshotSrc;
      editNodes.commit();
    }).catch(function(err) {
      board.replacing = false;
      if (shared.ed === board) widgets.toast(err.message, true);
    });
  }

  function chooseImage(replacement) {
    var board = shared.ed;
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.multiple = !replacement;
    input.addEventListener('change', function() {
      if (board !== shared.ed || !input.files || !input.files.length) return;
      if (replacement) replaceImage(board, replacement, input.files);
      else editNodes.addImageFiles(input.files);
    });
    input.click();
  }

  function setPlay(on) {
    shared.ed.play = !!on;
    if (shared.ed.playBtn) shared.ed.playBtn.setAttribute('aria-pressed', String(shared.ed.play));
    if (shared.ed.play) { shared.ed.selected = null; shared.ed.multi = []; }
    paint();
  }

  // Validate the proposed tree before replacing the edited node. The
  // baseline, provenance and all other nodes keep their identity.
  function applyContent(n, result) {
    var hit = model.findNode(pagesAndComponents.view(), n.id);
    if (!hit || hit.node !== n) throw new Error('The edited block changed. Cancel and select it again.');
    var json = JSON.stringify(shared.ed.doc, function(k, value) { return value === n ? result : value; });
    if (new Blob([json]).size > 512 * 1024) throw new Error('The edited board exceeds 512 KiB.');
    var errors = model.validate(JSON.parse(json));
    if (errors.length) throw new Error(errors[0]);
    Object.keys(n).forEach(function(k) { delete n[k]; });
    Object.assign(n, result);
  }

  function startContent(id, bp) {
    var board = shared.ed;
    if (!id || !board.doc.redesign || board.play || board.editing || render.lockedPlaceholder(board.doc, id)) return;
    inspector.dismissBoardTool();
    var doc = board.doc, stage = board.stage, selection = board.selected;
    var editor = window.__devtool_style_editor;
    var ready = editor.ensure ? editor.ensure() : Promise.resolve();
    var content = ready.then(function() { return editor._loadExtension('board-content'); });
    Promise.all([content, board.dockReady]).then(function(loaded) {
      if (shared.ed !== board || board.doc !== doc || board.stage !== stage || board.editing || board.check || board.play || selection !== board.selected) return;
      // Font loading or measurement can replace the frame during lazy load.
      var frame = board.frames.filter(function(f) { return f.bp === bp; })[0];
      if (!frame || !frame.ids[id] || !frame.ids[id].isConnected) return widgets.toast('The selected text is no longer visible.', true);
      loaded[0].start(board, id, frame.ids, {
        find: function(key) { return model.findNode(pagesAndComponents.view(), key); },
        classes: sanitize.pageClasses(board.doc), sanitize: sanitize.sanitizeHTML, href: sanitize.safeHref, node: model.node,
        maxText: model.MAX_TEXT, apply: applyContent, paint: paint, commit: editNodes.commit, toast: widgets.toast
      });
    }).catch(function(err) {
      if (shared.ed === board) widgets.toast('Cannot edit text: ' + err.message, true);
    });
  }

  function wireFrame(frame, ids, bp) {
    frame.addEventListener('dblclick', function(e) {
      var t = e.target.closest('[data-b]');
      if (t) startContent(t.getAttribute('data-b'), bp);
    });
    frame.addEventListener('click', function(e) {
      if (e.target.closest('[data-board-overlays]')) return;
      if (shared.ed.editing) {
        if (e.target.closest('a')) e.preventDefault();
        return;
      }
      var t = e.target.closest && e.target.closest('[data-b]');
      e.preventDefault();
      if (shared.ed.play) {
        var link = e.target.closest && e.target.closest('[data-link]');
        if (link) pagesAndComponents.goPage(link.getAttribute('data-link'));
        return;
      }
      if (shared.ed.spaceDown) return;
      if (!shared.ed.showAll) { /* stay */ } else { shared.ed.bp = bp.id; }
      if (e.shiftKey && t) selectedNodes.toggleSelect(t.getAttribute('data-b'));
      else selectedNodes.select(t ? t.getAttribute('data-b') : null);
    });
    frame.addEventListener('mouseover', function(e) {
      if (shared.ed.editing) return;
      frame.querySelectorAll('.hover').forEach(function(x) { x.classList.remove('hover'); });
      var t = e.target.closest && e.target.closest('[data-b]');
      if (t) t.classList.add('hover');
    });
    frame.addEventListener('mouseleave', function() { if (!shared.ed.editing) frame.querySelectorAll('.hover').forEach(function(x) { x.classList.remove('hover'); }); });
    frame.addEventListener('dragover', function(e) {
      if (shared.ed.editing || !shared.ed.dragMake && !shared.ed.dragId) return;
      e.preventDefault();
      frame.querySelectorAll('.drop').forEach(function(x) { x.classList.remove('drop'); });
      var t = dropTarget(e.target);
      if (t) t.classList.add('drop');
    });
    frame.addEventListener('dragleave', function() { frame.querySelectorAll('.drop').forEach(function(x) { x.classList.remove('drop'); }); });
    frame.addEventListener('drop', function(e) {
      e.preventDefault();
      frame.querySelectorAll('.drop').forEach(function(x) { x.classList.remove('drop'); });
      var t = dropTarget(e.target);
      var parentId = t ? t.getAttribute('data-b') : pagesAndComponents.viewRoot().id;
      var index = dropIndex(t, e);
      if (shared.ed.dragMake) { editNodes.insert(shared.ed.dragMake(), parentId, index); shared.ed.dragMake = null; }
      else if (shared.ed.dragId) { editNodes.move(shared.ed.dragId, parentId, index); shared.ed.dragId = null; }
    });
    // Existing nodes drag to reorder or re-parent. A drag that starts on
    // words takes the element that holds them. The view's own frame cannot
    // move, so words directly in it do.
    var holders = {};
    model.walk(pagesAndComponents.viewRoot(), function(n, parent) {
      if (parent && parent !== pagesAndComponents.viewRoot() && ((n.kind === 'text' && n.inline) || layers.plainWrapper(n))) holders[n.id] = holders[parent.id] || parent.id;
    });
    Object.keys(ids).forEach(function(id) {
      if (id === pagesAndComponents.viewRoot().id || render.lockedPlaceholder(shared.ed.doc, id)) return;
      var x = ids[id];
      x.setAttribute('draggable', 'true');
      x.addEventListener('dragstart', function(e) {
        e.stopPropagation();
        if (shared.ed.editing) { e.preventDefault(); return; }
        shared.ed.dragId = holders[id] || id;
        var held = ids[shared.ed.dragId];
        if (held && held !== x) {
          var box = held.getBoundingClientRect();
          e.dataTransfer.setDragImage(held, e.clientX - box.left, e.clientY - box.top);
        }
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', shared.ed.dragId);
      });
    });
  }

  function dropTarget(t) {
    var n = t && t.closest ? t.closest('[data-k="frame"]') : null;
    if (n && shared.ed.dragId) {
      // A node cannot be dropped into itself or its own descendants.
      var dragged = editorShell.canvasRoot().querySelector('[data-b="' + shared.ed.dragId + '"]');
      while (n && dragged && dragged.contains(n)) n = n.parentElement && n.parentElement.closest('[data-k="frame"]');
    }
    return n;
  }

  // dropIndex picks the child slot nearest the pointer, in reading order.
  function dropIndex(frameEl, e) {
    if (!frameEl) return -1;
    var kids = Array.prototype.filter.call(frameEl.children, function(c) { return c.hasAttribute('data-b'); });
    for (var i = 0; i < kids.length; i++) {
      var r = kids[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2 && e.clientX < r.right) return i;
      if (e.clientY < r.bottom && e.clientX < r.left + r.width / 2) return i;
    }
    return kids.length;
  }

  // showColumns overlays the selected grid's resolved tracks: the browser's
  // own grid-template-columns, so the overlay is exactly what CSS laid out.
  function showColumns(frame, x) {
    var cs = getComputedStyle(x);
    if (cs.display !== 'grid' && cs.display !== 'inline-grid') return;
    var tracks = cs.gridTemplateColumns.split(' ').map(parseFloat).filter(function(v) { return v > 0; });
    if (!tracks.length) return;
    var fr = frame.getBoundingClientRect();
    var xr = x.getBoundingClientRect();
    var gap = parseFloat(cs.columnGap) || 0;
    var k = frame.agbScale || 1; // rects are scaled; the overlay is placed in frame px
    var overlay = widgets.el('div', { class: 'cols' });
    overlay.style.left = ((xr.left - fr.left) / k + (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.borderLeftWidth) || 0)) + 'px';
    overlay.style.top = ((xr.top - fr.top) / k) + 'px';
    overlay.style.height = (xr.height / k) + 'px';
    overlay.style.gap = gap + 'px';
    tracks.forEach(function(w) { var i = document.createElement('i'); i.style.width = w + 'px'; overlay.appendChild(i); });
    frame.appendChild(overlay);
  }

  return {
    paint: paint,
    setZoom: setZoom,
    currentZoom: currentZoom,
    stepZoom: stepZoom,
    wireStage: wireStage,
    snapshotImageNode: snapshotImageNode,
    chooseImage: chooseImage,
    setPlay: setPlay,
    startContent: startContent,
    showColumns: showColumns
  };
});
