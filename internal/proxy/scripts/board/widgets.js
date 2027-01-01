// What the editor's dialogs, bars and lists are made of.
window.__devtool_part('board/widgets', ['board/shared', 'board/edit-nodes'], function(shared, editNodes) {
  'use strict';

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function(k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), attrs[k]);
      else e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function(c) { if (c) e.appendChild(c); });
    return e;
  }

  function paletteButton(label, make) {
    var b = el('button', { draggable: 'true', text: label, title: 'Click to add into the selected container, or drag onto the board',
      onclick: function() { editNodes.insert(make()); } });
    b.addEventListener('dragstart', function(e) {
      if (shared.ed.editing) { e.preventDefault(); return; }
      shared.ed.dragMake = make;
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', label);
    });
    return b;
  }

  function toast(msg, isErr) {
    if (!shared.ed) return;
    // One notice at a time: they share a fixed spot, so a second one would
    // draw over the first. The newest replaces the old.
    var old = shared.ed.shadow.querySelectorAll('.toast');
    for (var i = 0; i < old.length; i++) old[i].remove();
    var t = el('div', { class: 'toast' + (isErr ? ' err' : ''), role: isErr ? 'alert' : 'status', text: msg });
    shared.ed.shadow.appendChild(t);
    setTimeout(function() { t.remove(); }, isErr ? 7000 : 4000);
  }

  function dialog(title, body) {
    var box = el('div', { role: 'dialog', 'aria-label': title }, [el('h3', { text: title }), body,
      el('div', { class: 'row', style: 'margin-top:12px;text-align:right' }, [el('button', { class: 'btn', text: 'Close', onclick: function() { d.remove(); } })])]);
    var d = el('div', { class: 'dlg', onclick: function(e) { if (e.target === d) d.remove(); } }, [box]);
    shared.ed.shadow.appendChild(d);
    return d;
  }

  return {
    el: el,
    paletteButton: paletteButton,
    toast: toast,
    dialog: dialog
  };
});
