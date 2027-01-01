// Reading and setting a node's styles, at the width being edited.
window.__devtool_part('board/style-panel', [
  'board/shared', 'board/sanitize', 'board/widgets', 'board/breakpoints', 'board/edit-nodes'
], function(
  shared, sanitize, widgets, breakpoints, editNodes
) {
  'use strict';

  // Style edits land in the base style at the first breakpoint, and in
  // at.<bp> at any other: a real min-width override, like writing CSS by hand.
  function styleTarget(n) {
    var bp = breakpoints.currentBreakpoint();
    if (bp.id === shared.ed.doc.breakpoints[0].id) return n.style;
    n.at = n.at || {};
    n.at[bp.id] = n.at[bp.id] || {};
    return n.at[bp.id];
  }

  function effectiveStyle(n) {
    var out = Object.assign({}, n.style);
    var bp = breakpoints.currentBreakpoint();
    for (var i = 1; i < shared.ed.doc.breakpoints.length; i++) {
      var b = shared.ed.doc.breakpoints[i];
      if ((b.minWidth || b.width) <= (bp.minWidth || bp.width) && n.at && n.at[b.id]) Object.assign(out, n.at[b.id]);
    }
    return out;
  }

  function setStyle(n, props) {
    var clean = sanitize.sanitizeStyle(props);
    if (clean.dropped.length) {
      widgets.toast('Not applied (unsupported value): ' + clean.dropped.map(sanitize.kebab).join(', '), true);
      return;
    }
    rememberScoped([{ node: n, patch: props, style: clean.style }]);
    applyStyle(n, props, clean.style);
    editNodes.commit();
    return true;
  }

  // scopedRedesign: the board shows the component at rest, and its CSS
  // changes are for another state or width.
  function scopedRedesign(doc) {
    var scope = doc.redesign && doc.redesign.inspectScope;
    return scope && !/^(inline|base|base style)$/i.test(scope) ? scope : '';
  }

  // The scope can set something else than the at-rest style does, so a value
  // the user chose counts even when it equals the one at rest. Remember the
  // choice on the node: the two trees alone cannot show it. An unchanged
  // value beside a changed one was only written along with it.
  function rememberScoped(entries) {
    if (!scopedRedesign(shared.ed.doc) || breakpoints.currentBreakpoint().id !== shared.ed.doc.breakpoints[0].id) return;
    function same(e, k) { return (e.node.style[k] || '') === (e.style[k] || ''); }
    var repeated = entries.every(function(e) {
      return Object.keys(e.patch).every(function(k) { return same(e, k); });
    });
    entries.forEach(function(e) {
      var chosen = Object.assign({}, e.node.scoped);
      Object.keys(e.patch).forEach(function(k) {
        if (!e.style[k]) delete chosen[k];
        else if (repeated || !same(e, k)) chosen[k] = true;
      });
      if (Object.keys(chosen).length) e.node.scoped = chosen;
      else delete e.node.scoped;
    });
  }

  function applyStyle(n, props, style) {
    var target = styleTarget(n);
    Object.keys(props).forEach(function(k) {
      delete target[k];
      if (style[k]) target[k] = style[k];
    });
    if (n.at) Object.keys(n.at).forEach(function(b) { if (!Object.keys(n.at[b]).length) delete n.at[b]; });
    if (n.at && !Object.keys(n.at).length) delete n.at;
  }

  function field(label, value, onchange, opts) {
    opts = opts || {};
    var input = widgets.el(opts.multiline ? 'textarea' : 'input', { 'aria-label': label });
    input.value = value == null ? '' : value;
    if (opts.placeholder) input.setAttribute('placeholder', opts.placeholder);
    input.addEventListener('change', function() { onchange(input.value); });
    return [widgets.el('label', { text: label }), input];
  }

  function chips(items, onpick) {
    return widgets.el('div', { class: 'row' }, items.map(function(it) {
      return widgets.el('button', { class: 'chip', text: it.label, title: it.title || '', onclick: function() { onpick(it); } });
    }));
  }

  return {
    effectiveStyle: effectiveStyle,
    setStyle: setStyle,
    scopedRedesign: scopedRedesign,
    rememberScoped: rememberScoped,
    applyStyle: applyStyle,
    field: field,
    chips: chips
  };
});
