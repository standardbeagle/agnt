// Session-local CSS values. Read the destination scope only at paste time.
window.__devtool_style_editor_ext_register('clipboard', function(host) {
  'use strict';
  var saved, ui = host.ui;

  function ready(copying) {
    if (!host.editableSelection() || !host.selection().length || /::/.test(host.scopeLabel())) {
      host.warn('Choose elements outside responsive, rule and pseudo-element editing.');
      return false;
    }
    if (copying && host.selection().length !== 1) {
      host.warn('Choose one source element to copy styles.');
      return false;
    }
    return true;
  }

  function save(list) {
    if (!list.length) return host.warn('Choose at least one property.');
    saved = list.map(function(item) { return { property: item.property, value: item.current }; });
    host.info('Copied styles · ' + saved.map(function(item) { return item.property; }).join(', '));
    return true;
  }

  function choose() {
    if (!ready(true)) return;
    var el = host.selectedElement(), panel = host.panel(), scope = host.scopeLabel();
    var pop = document.createElement('div'), stack = window.__devtoolOverlayStack;
    var unwatch = host.watchMenu(close);
    function close() {
      if (stack) stack.pop('copy-styles');
      unwatch();
      pop.remove();
    }
    pop.dataset.copySheet = '';
    var bar = ui.popover(pop, 'Copy styles', close);
    var body = ui.body(pop), props = Object.create(null), checked = [];
    host.copiedChanges().forEach(function(c) { props[c.property] = c; });
    Array.prototype.forEach.call(panel.querySelectorAll('[data-property-row]'), function(row) {
      var p = row.dataset.propertyRow;
      if (p && !props[p] && p.indexOf('--') !== 0) props[p] = null;
    });
    Object.keys(props).forEach(function(p) {
      var value = props[p] ? props[p].current : host.readValue(el, p);
      if (!value) return;
      var label = body.appendChild(document.createElement('label'));
      label.style.cssText = ui.row + 'cursor:pointer;overflow-wrap:anywhere';
      var box = label.appendChild(document.createElement('input'));
      box.type = 'checkbox';
      box.value = p;
      box.checked = !!props[p];
      label.appendChild(document.createTextNode(p + ' · ' + value));
      checked.push({ property: p, current: value, box: box });
    });
    bar.appendChild(ui.button('Copy selected', function() {
      if (el !== host.selectedElement() || scope !== host.scopeLabel() || !ready(true)) {
        close();
        return host.warn('Source selection or scope changed. Reopen Copy styles.');
      }
      if (save(checked.filter(function(item) { return item.box.checked; }))) close();
    }));
    if (stack) stack.push('copy-styles', close);
    panel.appendChild(pop);
    host.placeMenu(panel.querySelector('[data-style-clipboard=Copy]'), pop, panel);
  }

  // Only admit properties whose box requirements we can check before
  // writing anything. Never leave a partial paste in the ledger.
  function refusal(el, edit) {
    var p = edit.property, value = edit.value, cs = getComputedStyle(el);
    if (!el.isConnected || !(el instanceof HTMLElement) || /^(none|contents)$/.test(cs.display)) return 'no HTML box';
    if (host.keyframeBlocked(el, p)) return 'important declaration';
    if (!value || /var\(|env\(|attr\(/i.test(value)) return 'context-dependent value';
    var scratch = document.createElement('div').style;
    scratch.setProperty(p, value);
    if (!scratch.getPropertyValue(p)) return 'unsupported CSS value';
    var parent = el.parentElement && getComputedStyle(el.parentElement).display || '';
    var item = !/^(absolute|fixed)$/.test(cs.position);
    if (/^grid-(template-|auto-)/.test(p)) return /grid$/.test(cs.display) ? '' : 'requires a grid';
    if (/^grid-(column|row)-(start|end)$/.test(p)) return 'use grid placement to verify line numbers';
    if (/^(flex-direction|flex-wrap)$/.test(p)) return /flex$/.test(cs.display) ? '' : 'requires a flex container';
    if (/^flex-(grow|shrink|basis)$/.test(p)) return item && /flex$/.test(parent) ? '' : 'requires a flex item';
    if (/^(order|align-self)$/.test(p)) return item && /(flex|grid)$/.test(parent) ? '' : 'requires a flex or grid item';
    if (/^(row-gap|column-gap|align-items|justify-content)$/.test(p))
      return /(flex|grid)$/.test(cs.display) ? '' : 'requires a flex or grid container';
    if (/^(top|right|bottom|left)$/.test(p)) return /^(absolute|fixed|relative|sticky)$/.test(cs.position) ? '' : 'requires positioning';
    if (/^((min-|max-)?(width|height)|transform|text-align)$/.test(p) && !/^(block|inline-block|flow-root|inline-grid|grid|inline-flex|flex)$/.test(cs.display))
      return 'requires a block or atomic box';
    if (p === 'gap' && !/(flex|grid)$/.test(cs.display)) return 'requires a flex or grid container';
    if (/^(margin|padding|gap|border-radius)$/.test(p) && !el.style.getPropertyValue(p)) {
      for (var i = 0; i < el.style.length; i++) {
        if (el.style[i].indexOf(p + '-') === 0 || p === 'gap' && /-gap$/.test(el.style[i]) ||
            p === 'border-radius' && /-radius$/.test(el.style[i])) return 'partial inline shorthand';
      }
    }
    return /^(gap|color|background-color|opacity|font-(family|size|style|weight)|line-height|letter-spacing|word-spacing|text-align|text-shadow|box-shadow|border-radius|transform|filter|visibility|(min-|max-)?(width|height)|(padding|margin)(-(top|left|bottom|right))?)$/.test(p) ? '' : 'cannot verify applicability';
  }

  function paste(list) {
    list = list || saved;
    if (!list) return host.warn('Copy styles first.');
    if (!ready(false)) return;
    var problems = [];
    list.forEach(function(edit) {
      var components = host.longhands[edit.property] || [];
      if (list.some(function(other) { return components.indexOf(other.property) !== -1; })) {
        problems.push(edit.property + ' (also selected a longhand)');
        return;
      }
      host.selection().some(function(el) {
        var why = refusal(el, edit);
        if (why) problems.push(edit.property + ' (' + why + ')');
        return !!why;
      });
    });
    if (problems.length) return host.warn('Nothing pasted. ' + problems.join(', '));
    host.commitProperties('paste', list);
  }
  return { choose: choose, paste: paste, copy: function() {
    if (!ready(true)) return;
    var changed = host.copiedChanges();
    if (changed.length) save(changed);
    else choose();
  } };
});
