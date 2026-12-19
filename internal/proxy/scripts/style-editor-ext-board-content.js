// An editing host lives only in the board shadow tree. The model changes
// once, after converting the cleaned fragment back to typed board nodes.
window.__devtool_style_editor_ext_register('board-content', function(host) {
  'use strict';

  function inline(n) {
    return n.kind === 'text' && n.inline || n.kind === 'frame' &&
      /^(strong|em|b|i|span|a|br)$/.test(n.tag) && n.children.every(inline);
  }

  function start(board, id, ids, kit) {
    function warn(message) { kit.toast(message, true); }
    var hit = kit.find(id);
    if (!hit) return;
    var n = hit.node;
    if (n.kind === 'image') return warn('Use Replace image in Properties.');
    // Pick the nearest complete run, never consume adjacent images or layout.
    while (inline(n) && hit.parent && hit.parent.tag && hit.parent.children.every(inline)) {
      hit = kit.find(hit.parent.id);
      n = hit.node;
    }
    if (!(inline(n) || n.kind === 'frame' && n.tag && n.children.every(inline)) ||
        n.tag === 'br' || !ids[n.id] || !ids[n.id].textContent.trim()) {
      return warn('Choose text inside one paragraph or heading. Layout and images cannot be edited as text.');
    }
    var field = ids[n.id];
    var originals = Object.create(null);
    var leaves = [];
    function remember(item) {
      originals[item.id] = item;
      if (item.kind === 'text') leaves.push(item);
      (item.children || []).forEach(remember);
    }
    remember(n);
    var tag = n.tag;
    var toolbar = document.createElement('div');
    toolbar.className = 'seg';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Edit text');
    toolbar.style.cssText = 'position:fixed;z-index:3;pointer-events:auto;background:white;max-width:96vw;flex-wrap:wrap;box-shadow:0 2px 10px #0002';
    toolbar.addEventListener('mousedown', function(e) { e.preventDefault(); });

    function range() {
      var root = field.getRootNode();
      var selection = root.getSelection ? root.getSelection() : window.getSelection();
      var r = selection && selection.rangeCount && selection.getRangeAt(0);
      if (!r || !field.contains(r.commonAncestorContainer)) throw new Error('Select text inside this block first.');
      return r;
    }

    function insert(fragment) {
      var r = range();
      var last = fragment.lastChild;
      if (!last) return warn('The clipboard has no supported text.');
      if (fragment.querySelector('a') && (inLink(r.startContainer) || inLink(r.endContainer))) {
        return warn('Paste links outside existing links.');
      }
      r.deleteContents();
      r.insertNode(fragment);
      r.setStartAfter(last);
      r.collapse(true);
    }

    function inLink(node) {
      return (node.nodeType === 1 ? node : node.parentElement).closest('a');
    }

    function format(action) {
      try {
        if (action === 'done') return finish(true);
        if (action === 'heading') action = /^h[1-5]$/.test(tag) ? 'h' + (Number(tag.slice(1)) + 1) : tag === 'h6' ? 'p' : 'h1';
        if (/^(p|h[1-6])$/.test(action)) {
          if (!/^(p|h[1-6]|div)$/.test(n.tag) || field.querySelector('p,ul,ol,h1,h2,h3,h4,h5,h6')) {
            return warn('Change headings on a single paragraph, heading or text-only div.');
          }
          tag = action;
          heading.textContent = tag.toUpperCase();
          return;
        }
        var r = range();
        if (action === 'strong' || action === 'em' || action === 'a') {
          if (r.collapsed) return warn('Select the text to format first.');
          var mark = document.createElement(action);
          if (action === 'a') {
            if (inLink(r.startContainer) || inLink(r.endContainer) || r.cloneContents().querySelector('a')) {
              return warn('Select text outside existing links.');
            }
            var value = window.prompt('Link URL (HTTP, HTTPS or relative)');
            if (value === null) return;
            var href = kit.href(value);
            if (!href) return warn('Use an HTTP, HTTPS or relative link.');
            mark.setAttribute('href', href);
          }
          if (r.cloneContents().querySelector('p,ul,ol,li,h1,h2,h3,h4,h5,h6')) return warn('Format one line at a time.');
          mark.appendChild(r.extractContents());
          r.insertNode(mark);
          r.selectNodeContents(mark);
        } else if (!document.execCommand || !document.execCommand(action, false, null)) {
          warn('The browser could not apply this format to the selection.');
        }
      } catch (err) { warn(err.message); }
    }

    function button(label, title, action) {
      var b = host.ui.button(label, function() { format(action); });
      b.title = title;
      b.setAttribute('aria-label', title);
      toolbar.appendChild(b);
      return b;
    }
    button('B', 'Bold', 'strong').style.fontWeight = 'bold';
    button('I', 'Italic', 'em').style.fontStyle = 'italic';
    button('Link', 'Add link', 'a');
    button('•', 'Bulleted list', 'insertUnorderedList');
    button('1.', 'Numbered list', 'insertOrderedList');
    var heading = button(/^h[1-6]$/.test(tag) ? tag.toUpperCase() : 'H', 'Cycle heading level', 'heading');
    button('↵', 'Line break', 'insertLineBreak');
    button('Done', 'Finish editing', 'done');

    function key(e) {
      if (e.isComposing) return;
      var mod = e.metaKey || e.ctrlKey;
      var k = e.key.toLowerCase();
      var action = mod && /^(b|i|k|enter)$/.test(k) && ({ b: 'strong', i: 'em', k: 'a', enter: 'done' })[k];
      if (mod && e.shiftKey && e.code === 'Digit7') action = 'insertOrderedList';
      if (mod && e.shiftKey && e.code === 'Digit8') action = 'insertUnorderedList';
      if (mod && e.altKey && /^Digit[0-6]$/.test(e.code)) action = e.code === 'Digit0' ? 'p' : 'h' + e.code.slice(-1);
      if (e.key === 'Enter' && e.shiftKey) action = 'insertLineBreak';
      if (!action && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') finish(false);
      else format(action);
    }

    function paste(e) {
      e.preventDefault();
      var data = e.clipboardData;
      if (!data) return warn('The browser did not provide clipboard text.');
      try {
        var html = data.getData('text/html');
        if (!html) {
          var plain = document.createElement('div');
          plain.textContent = data.getData('text/plain');
          html = plain.innerHTML.replace(/\r?\n/g, '<br>');
        }
        insert(kit.sanitize(html, { classes: kit.classes }).fragment);
      } catch (err) { warn(err.message); }
    }

    function read() {
      var fragment = kit.sanitize(field.innerHTML, { classes: kit.classes, ids: originals }).fragment;
      if (!fragment.textContent.trim()) throw new Error('Keep some text in this block or cancel and delete the block.');
      var used = Object.create(null);
      used[n.id] = true;
      function take(old, kind) {
        if (!old || used[old.id] || old.kind !== kind) return kit.node(kind);
        used[old.id] = true;
        return Object.assign({}, old);
      }
      function children(parent) {
        return Array.prototype.map.call(parent.childNodes, function(c) {
          var old = c.boardNode;
          if (c.nodeType === 3 || old && old.kind === 'text' && !c.children.length) {
            if (c.textContent.length > kit.maxText) throw new Error('A text run exceeds ' + kit.maxText + ' characters.');
            var text = take(old || (leaves.length === 1 && leaves[0]), 'text');
            text.text = c.textContent;
            text.inline = true;
            return text;
          }
          var frame = take(old, 'frame');
          frame.tag = c.localName;
          frame.children = children(c);
          if (c.hasAttribute('href')) frame.href = c.getAttribute('href'); else delete frame.href;
          if (c.className) frame.richClass = c.className; else delete frame.richClass;
          return frame;
        });
      }
      var result = Object.assign({}, n);
      var parts = children(fragment);
      if (n.kind === 'text' && parts.length === 1 && parts[0].kind === 'text') {
        result.text = parts[0].text;
      } else {
        if (fragment.querySelector('p,ul,ol,h1,h2,h3,h4,h5,h6')) {
          if (!/^(p|h[1-6]|div|article|section|li|blockquote)$/.test(tag)) throw new Error('This element cannot contain blocks. Paste inline text here.');
          if (/^(p|h[1-6])$/.test(tag)) tag = 'div';
        }
        result.kind = 'frame';
        result.tag = tag || 'span';
        if (tag !== n.tag) result.name = tag;
        delete result.text;
        result.children = parts;
      }
      return result;
    }

    function finish(save, teardown) {
      if (board.editing !== finish) return;
      var result;
      if (save && (field.innerHTML !== initial || tag !== n.tag)) {
        try {
          result = read();
          kit.apply(n, result);
        } catch (err) {
          warn(err.message);
          field.focus();
          return;
        }
      }
      board.editing = null;
      toolbar.remove();
      if (result) kit.commit();
      else if (!teardown) kit.paint();
    }

    board.editing = finish;
    board.dragId = board.dragMake = null;
    board.spaceDown = false;
    for (var p = field; p && p.nodeType === 1; p = p.parentNode) p.removeAttribute('draggable');
    Array.prototype.forEach.call(field.querySelectorAll('[draggable]'), function(x) { x.removeAttribute('draggable'); });
    field.setAttribute('contenteditable', 'true');
    var initial = field.innerHTML;
    field.addEventListener('keydown', key);
    field.addEventListener('paste', paste);
    field.addEventListener('blur', function() { finish(true); });
    board.shadow.appendChild(toolbar);
    var rect = field.getBoundingClientRect();
    toolbar.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - toolbar.offsetWidth - 4)) + 'px';
    var top = rect.top > toolbar.offsetHeight + 6 ? rect.top - toolbar.offsetHeight - 4 : rect.bottom + 4;
    toolbar.style.top = Math.max(4, Math.min(top, window.innerHeight - toolbar.offsetHeight - 4)) + 'px';
    field.focus();
  }
  return { start: start };
});
