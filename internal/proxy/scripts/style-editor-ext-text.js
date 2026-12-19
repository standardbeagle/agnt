// Never turn the page node into an editing host. Keep its identity for undo.
window.__devtool_style_editor_ext_register('text', function(host) {
  'use strict';
  var nodes = new WeakMap(), previews = new WeakMap(), active;

  // A preview survives Attach. Use node identity so page replacements keep
  // their own text, including when describing an ancestor of the edited node.
  function sourceText(el) {
    var walker = el.ownerDocument.createTreeWalker(el, 4 /* SHOW_TEXT */);
    var text = '', node;
    while ((node = walker.nextNode())) {
      var preview = previews.get(node);
      text += preview && preview.current === node.data ? preview.original : node.data;
    }
    return text;
  }
  function reason(el) {
    if (!el.isConnected) return 'The text element left the page.';
    if (!(el instanceof HTMLElement) || el.closest('input,textarea,select,script,style,noscript,template') || el.isContentEditable)
      return 'Form fields, editable regions and non-HTML text cannot be edited here.';
    if (el.shadowRoot) return 'Text rendered by a shadow root cannot be verified.';
    if (['::before', '::after'].some(function(p) {
      var content = getComputedStyle(el, p).content;
      return content && !/^(none|normal)$/.test(content);
    })) return 'Generated ::before or ::after content cannot be edited as page text.';
    if (el.childNodes.length !== 1 || el.firstChild.nodeType !== 3)
      return 'Choose an element with one text node and no child elements.';
    return '';
  }

  function write(el, change, undo) {
    var why = reason(el), node = nodes.get(change);
    if (!undo && (!host.editableSelection() || host.scopeLabel() !== 'inline')) {
      host.warn('Return to the base element scope before replaying this text edit.');
      return false;
    }
    if (why || node !== el.firstChild || node.data !== (undo ? change.current : change.original)) {
      host.warn(why || 'The page replaced or changed this text. Its new content was left intact.');
      return false;
    }
    var preview = previews.get(node);
    var original = preview && preview.current === node.data ? preview.original : node.data;
    node.data = undo ? change.original : change.current;
    previews.set(node, { original: original, current: node.data });
    host.previewChanged(el);
    return true;
  }

  function open(el) {
    var why = reason(el);
    if (why) return host.warn(why);
    if (!host.editableSelection() || host.grid.locked(el) || host.scopeLabel() !== 'inline')
      return host.warn('Edit text in the base element scope outside responsive editing.');
    if (host.selectedElement() !== el || host.selection().length !== 1) host.select(el);
    var node = el.firstChild, old = node.data, rect = el.getBoundingClientRect();
    var box = document.createElement('div'), cs = getComputedStyle(el);
    box.setAttribute('data-text-editor', '');
    box.setAttribute('contenteditable', 'plaintext-only');
    box.setAttribute('role', 'textbox');
    box.setAttribute('aria-label', 'Edit text. Enter saves, Escape cancels.');
    box.style.cssText = host.ui.control + 'position:fixed;white-space:pre-wrap;overflow-wrap:anywhere;height:auto;overflow:auto;max-height:60vh;z-index:' +
      (host.SE_Z.panel + 2) + ';left:' + Math.max(0, rect.left) + 'px;top:' + Math.max(0, rect.top) +
      'px;width:' + Math.max(80, rect.width) + 'px;font:' + cs.font + ';direction:' + cs.direction;
    box.textContent = old;
    var stack = window.__devtoolOverlayStack;
    var unwatch = host.watchMenu(cancel);
    active = box;
    function cancel() { finish(false); }
    function finish(save) {
      if (!box.parentNode) return;
      active = null;
      box.onblur = null;
      if (stack) stack.pop('inspect-text');
      unwatch();
      var value = box.textContent;
      if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(old + '\n' + value)) {
        box.remove();
        if (save) host.warn('This text contains an incomplete Unicode character and cannot be sent exactly.');
        return;
      }
      box.remove();
      if (!save || value === old) return;
      if (box.children.length && !(box.children.length === 1 && box.firstChild.tagName === 'BR' && !value))
        return host.warn('The editor received formatted content. Paste plain text only.');
      if (!host.isOpen() || el !== host.selectedElement() || !host.editableSelection() || host.scopeLabel() !== 'inline')
        return host.warn('Selection or scope changed while editing text.');
      var change = { kind: 'text', property: 'text', scope: 'inline', selector: host.safeGenerateSelector(el),
        original: old, current: value };
      nodes.set(change, node);
      host.queueText(el, change);
    }
    box.onblur = function() { finish(true); };
    box.onkeydown = function(e) {
      if (e.isComposing || (e.key !== 'Escape' && e.key !== 'Enter')) return;
      e.preventDefault();
      e.stopPropagation();
      finish(e.key === 'Enter');
    };
    if (stack) stack.push('inspect-text', cancel);
    host.panel().parentNode.appendChild(box);
    box.focus();
    var range = document.createRange();
    range.selectNodeContents(box);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
  return {
    open: open, write: write, sourceText: sourceText, active: function() { return !!active; },
    matches: function(el, change, expected) {
      return nodes.get(change) === el.firstChild && expected === change.current &&
        el.childNodes.length === 1 && (!el.isConnected || !reason(el));
    }
  };
});
