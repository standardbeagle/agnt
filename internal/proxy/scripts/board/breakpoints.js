// The editor's width, and which copy of the board that width edits.
window.__devtool_part('board/breakpoints', [
  'board/shared', 'board/model', 'board/render', 'board/widgets', 'board/editor-chrome', 'board/canvas',
  'board/edit-nodes'
], function(
  shared, model, render, widgets, editorChrome, canvas, editNodes
) {
  'use strict';

  // Full screen can fit the captured component without changing the
  // breakpoint object used for writes or the saved mobile width.
  function capturedPreview() {
    var meta = shared.ed.doc.redesign;
    if (shared.ed.onPage || !shared.ed.fit || shared.ed.showAll || !meta || shared.ed.bp !== shared.ed.doc.breakpoints[0].id) return 0;
    return hasBreakpointStyles(shared.ed.doc) ? 0 : meta.componentWidth || (shared.ed.doc.target && shared.ed.doc.target.width) || 0;
  }

  function hasBreakpointStyles(doc) {
    var found = false;
    model.walk(doc.root, function(n) { if (n.at && Object.keys(n.at).length) found = true; });
    return found;
  }

  function pressBreakpoint() {
    var fitted = (shared.ed.onPage && shared.ed.fit) || capturedPreview();
    shared.ed.shadow.querySelectorAll('[data-bp]').forEach(function(b) {
      var id = b.getAttribute('data-bp');
      b.setAttribute('aria-pressed', String(fitted ? id === 'fit' : shared.ed.showAll ? id === '*' : id === shared.ed.bp));
    });
  }

  // fillBreakpoints (re)builds the breakpoint switcher from the document, so
  // a board with custom breakpoints shows its own.
  function fillBreakpoints() {
    var seg = shared.ed.bpSeg;
    seg.textContent = '';
    var room = shared.ed.onPage && shared.ed.spot ? shared.ed.spot.width() : 0;
    if (room) {
      seg.appendChild(widgets.el('button', { 'data-bp': 'fit', text: 'Fits here ' + room, title: 'As wide as its place on the page: ' + (shared.ed.doc.redesign ? 'edit base styles' : editorChrome.layoutAt(room).label + ' layout'),
        onclick: function() { shared.ed.fit = true; canvas.paint(); } }));
    }
    shared.ed.doc.breakpoints.forEach(function(bp) {
      var b = widgets.el('button', { 'data-bp': bp.id, text: bp.label + ' ' + bp.width, onclick: function() { editorChrome.chooseBreakpoint(bp.id); } });
      if (room && (bp.minWidth || 0) > room) { b.setAttribute('aria-disabled', 'true'); b.title = 'This place is ' + room + 'px wide; ' + bp.label + ' starts at ' + bp.minWidth + 'px'; }
      seg.appendChild(b);
    });
    var all = widgets.el('button', { 'data-bp': '*', text: 'All', onclick: function() { editorChrome.chooseBreakpoint('*'); } });
    if (room) { all.setAttribute('aria-disabled', 'true'); all.title = 'Full screen only'; }
    seg.appendChild(all);
    seg.appendChild(widgets.el('button', { 'data-bp-edit': '', text: '+', title: 'Edit breakpoints', 'aria-label': 'Edit breakpoints', onclick: showBreakpoints }));
  }

  // showBreakpoints edits the board's breakpoints: name, preview width and
  // the min-width the rule starts at. The first is the base (mobile-first,
  // no query). Removing one drops its overrides.
  function showBreakpoints() {
    var body = widgets.el('div', {});
    var d = widgets.dialog('Breakpoints', body);
    function num(v, fallback) { var x = Math.round(Number(v)); return x > 0 && x <= 4096 ? x : fallback; }
    function rows() {
      body.textContent = '';
      body.appendChild(widgets.el('div', { class: 'meta', text: 'Mobile first: the first breakpoint has no query; each other one applies from its min-width up, as a min-width container query in the export.' }));
      shared.ed.doc.breakpoints.forEach(function(bp, i) {
        var label = widgets.el('input', { 'aria-label': 'Name of ' + bp.label, style: 'width:100%;box-sizing:border-box;padding:4px' });
        label.value = bp.label;
        var width = widgets.el('input', { type: 'number', 'aria-label': bp.label + ' preview width', style: 'width:100%;box-sizing:border-box;padding:4px' });
        width.value = bp.width;
        var min = widgets.el('input', { type: 'number', 'aria-label': bp.label + ' min-width', style: 'width:100%;box-sizing:border-box;padding:4px' });
        min.value = i === 0 ? '' : (bp.minWidth || bp.width);
        if (i === 0) { min.disabled = true; min.placeholder = 'base'; }
        label.addEventListener('change', function() { bp.label = label.value.trim().slice(0, 24) || bp.label; apply(); });
        width.addEventListener('change', function() { bp.width = num(width.value, bp.width); apply(); });
        min.addEventListener('change', function() { bp.minWidth = num(min.value, bp.minWidth || bp.width); apply(); });
        var del = i === 0 ? widgets.el('span', {}) : widgets.el('button', { class: 'btn', text: 'Remove', 'aria-label': 'Remove ' + bp.label, onclick: function() {
          shared.ed.doc.breakpoints.splice(shared.ed.doc.breakpoints.indexOf(bp), 1);
          model.allRoots(shared.ed.doc).forEach(function(root) { model.walk(root, function(n) { if (n.at) { delete n.at[bp.id]; if (!Object.keys(n.at).length) delete n.at; } }); });
          if (shared.ed.bp === bp.id) shared.ed.bp = shared.ed.doc.breakpoints[0].id;
          apply();
        } });
        body.appendChild(widgets.el('div', { style: 'display:grid;grid-template-columns:1fr 90px 90px 80px;gap:6px;align-items:center;margin:6px 0' }, [label, width, min, del]));
      });
      var addLabel = widgets.el('input', { placeholder: 'Name, e.g. Wide', style: 'padding:4px' });
      var addWidth = widgets.el('input', { type: 'number', placeholder: 'width px', style: 'padding:4px;width:100px' });
      body.appendChild(widgets.el('div', { class: 'row', style: 'display:flex;gap:6px;margin-top:10px' }, [addLabel, addWidth,
        widgets.el('button', { class: 'btn', text: 'Add breakpoint', onclick: function() {
          var w = num(addWidth.value, 0);
          var name = addLabel.value.trim().slice(0, 24);
          if (!w || !name) { widgets.toast('A breakpoint needs a name and a width in px', true); return; }
          if (shared.ed.doc.breakpoints.length >= 8) { widgets.toast('A board has at most 8 breakpoints', true); return; }
          var id = render.slugify(name).slice(0, 20) || 'bp';
          if (!/^[a-z]/.test(id)) id = 'bp-' + id;
          var base = id, k = 2;
          while (shared.ed.doc.breakpoints.some(function(b) { return b.id === id; })) id = base + '-' + (k++);
          shared.ed.doc.breakpoints.push({ id: id, label: name, width: w, minWidth: w });
          apply();
        } })]));
    }
    function apply() {
      var first = shared.ed.doc.breakpoints[0];
      var rest = shared.ed.doc.breakpoints.slice(1).sort(function(a, b) { return (a.minWidth || a.width) - (b.minWidth || b.width); });
      shared.ed.doc.breakpoints = [first].concat(rest);
      fillBreakpoints();
      editNodes.commit();
      rows();
    }
    rows();
    return d;
  }

  function currentBreakpoint() {
    for (var i = 0; i < shared.ed.doc.breakpoints.length; i++) if (shared.ed.doc.breakpoints[i].id === shared.ed.bp) return shared.ed.doc.breakpoints[i];
    return shared.ed.doc.breakpoints[0];
  }

  return {
    capturedPreview: capturedPreview,
    pressBreakpoint: pressBreakpoint,
    fillBreakpoints: fillBreakpoints,
    showBreakpoints: showBreakpoints,
    currentBreakpoint: currentBreakpoint
  };
});
