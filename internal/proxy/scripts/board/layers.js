// The layers list.
window.__devtool_part('board/layers', [
  'board/shared', 'board/model', 'board/stencils', 'board/widgets', 'board/selected-nodes',
  'board/pages-and-components'
], function(
  shared, model, stencils, widgets, selectedNodes, pagesAndComponents
) {
  'use strict';

  // plainWrapper reports formatting added in the board, such as bold on part
  // of a text. An element copied from the page is not one.
  function plainWrapper(n) {
    return n.kind === 'frame' && !n.staticNode && /^(span|strong|em|b|i)$/.test(n.tag) &&
      !n.richClass && !n.attrs && !n.at && !n.keyframes && !Object.keys(n.style || {}).length;
  }

  // Editing can split one text run into several wrappers. Keep captured
  // elements and independently styled wrappers reachable in Layers.
  function formattedRun(n) {
    var text = '', formatted = false;
    function collect(child) {
      if (child.kind === 'text' && child.inline) { text += child.text; return true; }
      if (!plainWrapper(child)) return false;
      formatted = true;
      return child.children.every(collect);
    }
    return n.children && n.children.every(collect) && formatted ? text.replace(/\s+/g, ' ').trim() : '';
  }

  function layerLabel(doc, n, run) {
    function shortLabel(value) {
      if (value.length <= 24) return value;
      var cut = value.lastIndexOf(' ', 24);
      return value.slice(0, cut > 0 ? cut : 24) + '…';
    }
    var label = n.kind === 'stencil' ? stencils.STENCILS[n.stencil].label + (n.text ? ': ' + n.text : '') : n.kind === 'frame' ? (n.name || n.tag || 'Frame') :
      n.kind === 'html' ? 'HTML block' : n.kind === 'instance' ? '◆ ' + ((doc.components || {})[n.ref] || { name: n.ref }).name : (n.text || n.kind);
    if (!doc.redesign) return label;
    if (n.kind !== 'frame') return shortLabel(label);
    var own = run || n.children.filter(function(child) { return child.kind === 'text'; })
      .map(function(child) { return child.text; }).join(' ').replace(/\s+/g, ' ').trim();
    var hint = own || (n.attrs && (n.attrs.alt || n.attrs['aria-label']));
    return (n.tag || label) + (hint ? ' · ' + shortLabel(hint) : '');
  }

  function appendTree(p, notes) {
    var tree = widgets.el('div', { class: 'tree', 'aria-label': 'Layers' });
    model.walk(pagesAndComponents.viewRoot(), function(n, parent, depth) {
      if (shared.ed.doc.redesign && n.kind === 'text' && parent && parent.children.length === 1 && n.id !== shared.ed.selected) return;
      var run = shared.ed.doc.redesign && formattedRun(n);
      var label = layerLabel(shared.ed.doc, n, run);
      var row = widgets.el('div', { text: label, class: n.id === shared.ed.selected ? 'sel' : '', onclick: function() { selectedNodes.select(n.id); } });
      row.style.paddingLeft = (4 + depth * 12) + 'px';
      tree.appendChild(row);
      if (run) return false;
    });
    if (!shared.ed.doc.redesign || tree.children.length > 1) {
      if (shared.ed.doc.redesign) p.appendChild(widgets.el('h3', { class: 'layers', text: 'Layers' }));
      p.appendChild(tree);
    }
    if (notes) p.appendChild(notes);
  }

  return {
    plainWrapper: plainWrapper,
    layerLabel: layerLabel,
    appendTree: appendTree
  };
});
