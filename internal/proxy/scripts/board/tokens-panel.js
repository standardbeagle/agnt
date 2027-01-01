// The dialog that edits the board's tokens.
window.__devtool_part('board/tokens-panel', [
  'board/shared', 'board/sanitize', 'board/widgets', 'board/edit-nodes'
], function(
  shared, sanitize, widgets, editNodes
) {
  'use strict';

  // showTokens edits the board's design tokens. They are CSS custom
  // properties on the board root (--b-color-primary …), used by the hi-fi
  // theme and by any style that names them.
  function showTokens() {
    var body = widgets.el('div', {});
    var d = widgets.dialog('Design tokens', body);
    function rows() {
      body.textContent = '';
      Object.keys(shared.ed.doc.tokens).sort().forEach(function(k) {
        var v = shared.ed.doc.tokens[k];
        var input = widgets.el('input', { 'aria-label': k, style: 'width:100%;box-sizing:border-box;font:12px ui-monospace,monospace;padding:4px' });
        input.value = v;
        var row = widgets.el('div', { style: 'display:grid;grid-template-columns:150px 1fr 32px;gap:6px;align-items:center;margin:4px 0' }, [
          widgets.el('code', { text: k }), input
        ]);
        if (/^color\./.test(k) && /^#[0-9a-f]{6}$/i.test(v)) {
          var pick = widgets.el('input', { type: 'color', 'aria-label': k + ' colour' });
          pick.value = v;
          pick.addEventListener('input', function() { input.value = pick.value; apply(k, pick.value); });
          row.appendChild(pick);
        }
        input.addEventListener('change', function() { apply(k, input.value); });
        body.appendChild(row);
      });
      var add = widgets.el('input', { placeholder: 'new token, e.g. color.accent', style: 'margin-top:8px;width:100%;box-sizing:border-box;padding:4px' });
      add.addEventListener('change', function() {
        var k = add.value.trim();
        if (/^[a-z][a-z0-9.-]{0,40}$/.test(k) && !(k in shared.ed.doc.tokens)) { shared.ed.doc.tokens[k] = /^color\./.test(k) ? '#000000' : '0'; editNodes.commit(); rows(); }
        else widgets.toast('Token names are lowercase, like color.accent or space.lg', true);
      });
      body.appendChild(add);
    }
    function apply(k, v) {
      if (sanitize.badValue(v)) { widgets.toast('Not applied: that value is not allowed in a token', true); return; }
      shared.ed.doc.tokens[k] = v;
      editNodes.commit();
    }
    rows();
    return d;
  }

  return {
    showTokens: showTokens
  };
});
