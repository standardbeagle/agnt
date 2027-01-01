// What the bars, cards and the meter are made of.
window.__devtool_part('responsive-mode/widgets', [], function() {
  'use strict';

  function getMountRoot() {
    if (typeof window.__devtoolGetMountRoot === 'function') {
      try {
        var root = window.__devtoolGetMountRoot();
        if (root) { return root; }
      } catch (e) { /* fall through */ }
    }
    return document.body;
  }

  function el(tag, cssText, text) {
    var e = document.createElement(tag);
    if (cssText) { e.style.cssText = cssText; }
    if (text !== undefined && text !== null) { e.textContent = text; }
    return e;
  }

  function attr(node, name, value) { node.setAttribute(name, value); return node; }

  function plural(n, word, many) { return n + ' ' + (n === 1 ? word : (many || word + 's')); }

  function removeNode(n) { if (n && n.parentNode) { n.parentNode.removeChild(n); } }

  return {
    getMountRoot: getMountRoot,
    el: el,
    plural: plural,
    removeNode: removeNode
  };
});
