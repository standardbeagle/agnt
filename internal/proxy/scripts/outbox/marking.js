// Choosing text in a message: its range and the path to it.
window.__devtool_part('outbox/marking', ['outbox/widgets'], function(widgets) {
  'use strict';

  
  // collapsed walks the text under root and returns it with runs of white
  // space made one space, plus the node and offset each character came from.
  function collapsed(root) {
    var text = '';
    var at = [];
    var walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
    var n;
    while ((n = walker.nextNode())) {
      if (/^(STYLE|TITLE)$/.test(n.parentNode.nodeName)) continue;
      for (var i = 0; i < n.data.length; i++) {
        var c = /\s/.test(n.data[i]) ? ' ' : n.data[i];
        if (c === ' ' && (text === '' || text[text.length - 1] === ' ')) continue;
        text += c;
        at.push([n, i]);
      }
    }
    return { text: text, at: at };
  }

  // rangeFor finds words again in a document that was loaded anew.
  function rangeFor(root, words) {
    var c = collapsed(root);
    var i = c.text.indexOf(words);
    if (i < 0 || !words) return null;
    var r = root.ownerDocument.createRange();
    r.setStart(c.at[i][0], c.at[i][1]);
    var last = c.at[i + words.length - 1];
    r.setEnd(last[0], last[1] + 1);
    return r;
  }

  function step(node, short) {
    var tag = node.nodeName.toLowerCase();
    if (short && node.id) return tag + '#' + node.id;
    var same = 0;
    var pos = 0;
    for (var s = node.parentNode ? node.parentNode.firstElementChild : null; s; s = s.nextElementSibling) {
      if (s.nodeName === node.nodeName) { same++; if (s === node) pos = same; }
    }
    var cls = short && node.classList && node.classList.length ? '.' + node.classList[0] : '';
    return tag + cls + (same > 1 ? ':nth-of-type(' + pos + ')' : '');
  }

  // pathTo is the full path that finds node again; shortPath is the end of it,
  // for a person or an AI looking for the place in a template.
  function pathTo(node) {
    var parts = [];
    for (var n = node; n && n.nodeType === 1 && n.nodeName !== 'HTML'; n = n.parentNode) parts.unshift(step(n, false));
    return parts.join(' > ');
  }

  function shortPath(node) {
    var parts = [];
    for (var n = node; n && n.nodeType === 1 && n.nodeName !== 'BODY' && n.nodeName !== 'HTML' && parts.length < 4; n = n.parentNode) {
      parts.unshift(step(n, true));
      if (n.id) break;
    }
    return parts.join(' > ') || 'body';
  }

  function textOf(node) {
    var img = node.nodeName === 'IMG' ? node : null;
    if (img) return img.alt ? 'image: ' + img.alt : 'image without alternative text';
    return widgets.squash(collapsed(node).text);
  }

  function caretAt(doc, x, y) {
    if (doc.caretPositionFromPoint) {
      var p = doc.caretPositionFromPoint(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    }
    var r = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null;
    return r ? { node: r.startContainer, offset: r.startOffset } : null;
  }

  function rangeBetween(doc, a, b) {
    if (!a || !b) return null;
    var r = doc.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    if (r.collapsed) { // dragged backwards
      r.setStart(b.node, b.offset);
      r.setEnd(a.node, a.offset);
    }
    return r.collapsed ? null : r;
  }

  return {
    rangeFor: rangeFor,
    pathTo: pathTo,
    shortPath: shortPath,
    textOf: textOf,
    caretAt: caretAt,
    rangeBetween: rangeBetween
  };
});
