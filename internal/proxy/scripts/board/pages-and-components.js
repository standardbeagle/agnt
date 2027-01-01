// Adding, renaming and removing pages, and making and editing components.
window.__devtool_part('board/pages-and-components', [
  'board/shared', 'board/model', 'board/stencils', 'board/render', 'board/widgets', 'board/canvas',
  'board/selected-nodes', 'board/edit-nodes'
], function(
  shared, model, stencils, render, widgets, canvas, selectedNodes, editNodes
) {
  'use strict';

    // ed.view says which tree the canvas edits: a page, or a component's master.
  function viewRoot() {
    var v = shared.ed.view || { kind: 'page', id: model.HOME };
    if (v.kind === 'component' && shared.ed.doc.components && shared.ed.doc.components[v.id]) return shared.ed.doc.components[v.id].root;
    if (v.kind === 'page' && v.id !== model.HOME) {
      var pg = (shared.ed.doc.pages || []).filter(function(x) { return x.id === v.id; })[0];
      if (pg) return pg.root;
    }
    if (v.kind !== 'page' || v.id !== model.HOME) shared.ed.view = { kind: 'page', id: model.HOME };
    return shared.ed.doc.root;
  }
  function view() { return { root: viewRoot() }; }
  function goPage(id) {
    shared.ed.view = { kind: 'page', id: id };
    shared.ed.lastPage = id;
    shared.ed.selected = null; shared.ed.multi = [];
    canvas.paint();
  }
  function uniqueKey(base, taken) {
    var k = base, i = 2;
    while (taken[k]) k = base + '-' + (i++);
    return k;
  }
  function addPage(name) {
    var pages = model.pageList(shared.ed.doc);
    if (pages.length >= model.MAX_PAGES) { widgets.toast('A board has at most ' + model.MAX_PAGES + ' pages', true); return null; }
    var taken = {}; pages.forEach(function(pg) { taken[pg.id] = 1; });
    name = String(name || 'Page ' + (pages.length + 1)).slice(0, 60);
    var id = uniqueKey(render.slugify(name).slice(0, 36), taken);
    var root = model.node('frame', { name: name, style: Object.assign({}, shared.ed.doc.root.style || {}) });
    shared.ed.doc.pages = (shared.ed.doc.pages || []).concat([{ id: id, name: name, root: root }]);
    shared.ed.view = { kind: 'page', id: id };
    shared.ed.lastPage = id;
    shared.ed.selected = null;
    editNodes.commit();
    return id;
  }
  function removePage(id) {
    if (id === model.HOME) return;
    shared.ed.doc.pages = (shared.ed.doc.pages || []).filter(function(pg) { return pg.id !== id; });
    if (!shared.ed.doc.pages.length) delete shared.ed.doc.pages;
    model.allRoots(shared.ed.doc).forEach(function(r) { model.walk(r, function(n) { if (n.link === id) delete n.link; }); });
    if (shared.ed.view && shared.ed.view.id === id) shared.ed.view = { kind: 'page', id: model.HOME };
    editNodes.commit();
  }
  function renamePage(id, name) {
    name = String(name || '').trim().slice(0, 60);
    if (!name) return;
    if (id === model.HOME) shared.ed.doc.root.name = name;
    else (shared.ed.doc.pages || []).forEach(function(pg) { if (pg.id === id) pg.name = name; });
    editNodes.commit();
  }

  // makeComponent turns the selected element into a component: the element
  // becomes the master, and an instance takes its place.
  function makeComponent() {
    var sel = selectedNodes.selectedNode();
    if (!sel || !sel.parent) return;
    if (sel.node.kind === 'instance') { widgets.toast('That is already an instance of a component', true); return; }
    shared.ed.doc.components = shared.ed.doc.components || {};
    if (Object.keys(shared.ed.doc.components).length >= model.MAX_COMPONENTS) { widgets.toast('A board has at most ' + model.MAX_COMPONENTS + ' components', true); return; }
    var n = sel.node;
    var name = (n.kind === 'frame' && n.name && n.name !== 'Stack' && n.name !== 'Row' ? n.name :
      n.kind === 'stencil' ? stencils.STENCILS[n.stencil].label : 'Component').slice(0, 60);
    var id = uniqueKey(render.slugify(name), shared.ed.doc.components);
    // Placement in the parent belongs to the instance, not the master.
    var inst = model.node('instance', { ref: id, style: {} });
    ['gridColumn', 'gridRow', 'gridArea', 'alignSelf', 'justifySelf', 'order', 'flex'].forEach(function(k) {
      if (n.style && n.style[k] != null) { inst.style[k] = n.style[k]; delete n.style[k]; }
    });
    shared.ed.doc.components[id] = { name: name, root: n };
    sel.parent.children.splice(sel.index, 1, inst);
    shared.ed.selected = inst.id; shared.ed.multi = [];
    editNodes.commit();
    widgets.toast('Made the component "' + name + '". Edit it once and every instance follows.');
  }
  function instanceCopy(inst) {
    var comp = shared.ed.doc.components && shared.ed.doc.components[inst.ref];
    if (!comp) return null;
    var copy = JSON.parse(JSON.stringify(comp.root));
    var ov = inst.overrides || {};
    model.walk(copy, function(x) { if (typeof ov[x.id] === 'string') x.text = ov[x.id]; });
    copy = model.cloneWithNewIds(copy);
    copy.style = Object.assign({}, copy.style || {}, inst.style || {});
    if (inst.at) copy.at = Object.assign({}, copy.at || {}, inst.at);
    if (inst.link) copy.link = inst.link;
    return copy;
  }
  function detachSelected() {
    var sel = selectedNodes.selectedNode();
    if (!sel || sel.node.kind !== 'instance' || !sel.parent) return;
    var copy = instanceCopy(sel.node);
    if (!copy) return;
    sel.parent.children.splice(sel.index, 1, copy);
    shared.ed.selected = copy.id;
    editNodes.commit();
  }
  function removeComponent(id) {
    // Every instance becomes a plain copy first, so nothing on the pages changes.
    var roots = model.allRoots(shared.ed.doc).filter(function(r) { return r !== shared.ed.doc.components[id].root; });
    roots.forEach(function(r) {
      model.walk(r, function(n) {
        (n.children || []).forEach(function(c, i) { if (c.kind === 'instance' && c.ref === id) n.children[i] = instanceCopy(c); });
      });
    });
    delete shared.ed.doc.components[id];
    if (!Object.keys(shared.ed.doc.components).length) delete shared.ed.doc.components;
    shared.ed.view = { kind: 'page', id: shared.ed.lastPage || model.HOME };
    shared.ed.selected = null;
    editNodes.commit();
  }
  function editComponent(id) {
    if (!shared.ed.doc.components || !shared.ed.doc.components[id]) return;
    if (shared.ed.view && shared.ed.view.kind === 'page') shared.ed.lastPage = shared.ed.view.id;
    shared.ed.view = { kind: 'component', id: id };
    shared.ed.selected = null; shared.ed.multi = [];
    canvas.paint();
  }
  function textNodes(root) {
    var out = [];
    model.walk(root, function(n) { if (n.kind !== 'frame' && n.kind !== 'instance' && n.kind !== 'html' && typeof n.text === 'string') out.push(n); });
    return out;
  }

  function fillPages() {
    var selEl = shared.ed.pageSel;
    if (!selEl) return;
    selEl.textContent = '';
    model.pageList(shared.ed.doc).forEach(function(pg) {
      var o = widgets.el('option', { value: 'p:' + pg.id, text: pg.name });
      selEl.appendChild(o);
    });
    var v = shared.ed.view || { kind: 'page', id: model.HOME };
    if (v.kind === 'component') {
      selEl.appendChild(widgets.el('option', { value: 'c:' + v.id, text: '◆ ' + shared.ed.doc.components[v.id].name + ' (component)' }));
    }
    selEl.value = (v.kind === 'component' ? 'c:' : 'p:') + v.id;
  }
  function fillComponentPalette() {
    var box = shared.ed.compPal;
    if (!box) return;
    box.textContent = '';
    var keys = Object.keys(shared.ed.doc.components || {});
    if (!keys.length) return;
    box.appendChild(widgets.el('h4', { text: 'Components' }));
    var tiles = widgets.el('div', { class: 'tiles' });
    keys.forEach(function(k) {
      tiles.appendChild(widgets.paletteButton('◆ ' + shared.ed.doc.components[k].name, function() { return model.node('instance', { ref: k, style: {} }); }));
    });
    box.appendChild(tiles);
  }

  function showPages() {
    var body = widgets.el('div', {});
    var dlg = widgets.dialog('Pages', body);
    function fill() {
      body.textContent = '';
      model.pageList(shared.ed.doc).forEach(function(pg) {
        var name = widgets.el('input', { 'aria-label': 'Name of page ' + pg.name, style: 'width:100%;box-sizing:border-box;padding:4px', onchange: function() { renamePage(pg.id, name.value); fill(); } });
        name.value = pg.name;
        var row = widgets.el('div', { style: 'display:grid;grid-template-columns:1fr 70px 80px;gap:6px;align-items:center;margin:6px 0' }, [name,
          widgets.el('button', { text: 'Open', onclick: function() { goPage(pg.id); dlg.remove(); } })]);
        row.appendChild(pg.id === model.HOME ? widgets.el('span', { class: 'meta', text: 'first page' }) : widgets.el('button', { text: 'Remove', 'aria-label': 'Remove page ' + pg.name, onclick: function() { removePage(pg.id); fill(); } }));
        body.appendChild(row);
      });
      body.appendChild(widgets.el('button', { class: 'btn', text: 'Add page', onclick: function() { addPage(); fill(); } }));
      body.appendChild(widgets.el('div', { class: 'note', text: 'Link any element to a page in the inspector ("Links to"), then press Play to click through. The export opens each page at #page-<id>.' }));
    }
    fill();
  }

  return {
    viewRoot: viewRoot,
    view: view,
    goPage: goPage,
    addPage: addPage,
    removePage: removePage,
    renamePage: renamePage,
    makeComponent: makeComponent,
    detachSelected: detachSelected,
    removeComponent: removeComponent,
    editComponent: editComponent,
    textNodes: textNodes,
    fillPages: fillPages,
    fillComponentPalette: fillComponentPalette,
    showPages: showPages
  };
});
