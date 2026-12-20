// Session-local CSS values. Read the destination scope only at paste time.
window.__devtool_style_editor_ext_register('clipboard', function(host) {
  'use strict';
  var saved, ui = host.ui;

  function ready(copying) {
    if (!host.editableSelection() || !host.selection().length) {
      host.warn('Choose elements outside responsive and rule editing.');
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
    var el = host.selectedElement(), scope = host.scopeLabel();
    if (!active(el, scope)) return host.warn('Cannot copy styles outside the active query.');
    var cs = host.rowStyle(el);
    saved = list.map(function(item) {
      var copy = { property: item.property, value: item.current };
      if (item.property.indexOf('--') !== 0) copy.computed = computed(cs, item.property);
      return copy;
    });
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
    Array.prototype.forEach.call(panel.querySelectorAll('[data-property-row]:not([data-default-property])'), function(row) {
      var p = row.dataset.propertyRow;
      if (!p || props[p]) return;
      props[p] = null;
      // An edited side replaces just its part of an authored shorthand.
      var parts = host.longhands[p];
      if (parts && parts.some(function(k) { return props[k]; })) {
        parts.forEach(function(k) { if (!props[k]) props[k] = null; });
      }
    });
    var display = host.rowStyle(el).display;
    var values = Object.create(null);
    Object.keys(props).forEach(function(p) {
      if (containerProblem(p, display)) return;
      if (/^(align-content|place-content|place-items|justify-items)$/.test(p) && !/(flex|grid)$/.test(display)) return;
      values[p] = props[p] ? props[p].current : host.readValue(el, p);
    });
    // One choice per value: a short shorthand stands for its longhands,
    // unless the edits were made on the longhands.
    Object.keys(props).forEach(function(p) {
      var parts = host.longhands[p];
      if (!values[p] || !parts || !parts.every(function(k) { return values[k]; })) return;
      var edited = parts.some(function(k) { return props[k]; });
      if (props[p] || (!edited && values[p].length <= 24)) {
        parts.forEach(function(k) { if (!props[k]) delete values[k]; });
      } else delete values[p];
    });
    Object.keys(values).forEach(function(p) {
      var value = values[p];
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
    host.placeMenu(panel.querySelector('[data-style-overflow]'), pop, panel);
  }

  function active(el, scope) {
    var condition = host.scopeCondition(scope);
    if (condition.indexOf('@media ') === 0) return window.matchMedia && window.matchMedia(condition.slice(7)).matches;
    if (condition.indexOf('@container ') === 0) return host.containerMatches(el, condition);
    return true;
  }

  // CSSOM already canonicalises units, colours and whitespace. Never collapse
  // spaces inside strings. Some shorthands only serialize as longhands.
  function computed(cs, p) {
    var value = host.normalize(p, cs.getPropertyValue(p));
    if (value || !host.longhands[p]) return value;
    var parts = host.longhands[p].map(function(k) { return host.normalize(k, cs.getPropertyValue(k)); });
    return parts.every(Boolean) ? JSON.stringify(parts) : '';
  }

  function refusal(el, p, components, scope) {
    var pseudo = host.scopeState(scope);
    if (!el.isConnected || !(el instanceof HTMLElement)) return 'target is not a connected HTML element';
    if (!active(el, scope)) return 'target query is inactive';
    if (host.probeWouldInterrupt(el, p)) return 'wait for the running animation or transition to finish';
    if (pseudo.indexOf('::') === 0 && /^(none|normal|)$/.test(host.rowStyle(el).content || '')) return 'target has no ' + pseudo;
    if (scope === 'inline' && host.importantDeclaration(el, p)) return 'important declaration';
    if (scope === 'inline' && !el.style.getPropertyValue(p) && components.some(function(k) {
      return el.style.getPropertyValue(k);
    })) return 'partial inline shorthand cannot be restored';
    return '';
  }

  function containerProblem(p, display) {
    if (/^grid($|-template|-auto-)/.test(p)) return /grid$/.test(display) ? '' : 'requires a grid';
    if (/^flex-(direction|wrap|flow)$/.test(p)) return /flex$/.test(display) ? '' : 'requires a flex container';
    if (/^(gap|row-gap|column-gap|align-items|justify-content)$/.test(p))
      return /(flex|grid)$/.test(display) ? '' : 'requires a flex or grid container';
    return '';
  }

  function applicability(el, p, cs, scope) {
    if (p === 'display' || p.indexOf('--') === 0) return '';
    if (/^(none|contents)$/.test(cs.display)) return 'no HTML box';
    if (/^object-(fit|position)$/.test(p) && !/^(img|video|canvas|object|embed)$/.test(el.localName))
      return 'target has no replaced content';
    var container = host.scopeState(scope).indexOf('::') === 0 ? el : el.parentElement;
    var parent = container && getComputedStyle(container).display || '';
    var item = !/^(absolute|fixed)$/.test(cs.position);
    var problem = containerProblem(p, cs.display);
    if (problem) return problem;
    if (/^grid-(area|column|row)($|-)/.test(p)) return item && /grid$/.test(parent) ? '' : 'target is not a grid item';
    if (/^flex($|-(grow|shrink|basis)$)/.test(p)) return item && /flex$/.test(parent) ? '' : 'requires a flex item';
    if (/^(order|align-self)$/.test(p)) return item && /(flex|grid)$/.test(parent) ? '' : 'requires a flex or grid item';
    if (/^(top|right|bottom|left|inset.*)$/.test(p)) return /^(absolute|fixed|relative|sticky)$/.test(cs.position) ? '' : 'requires positioning';
    if (/^((min-|max-)?(width|height)|transform|text-align)$/.test(p) && cs.display === 'inline')
      return 'requires a block or atomic box';
    return '';
  }

  function paste(list) {
    list = list || saved;
    if (!list) return host.warn('Copy styles first.');
    if (!ready(false)) return;
    var problems = [], scope = host.scopeLabel(), targets = host.selection(), restore = [];
    function check(test) {
      list.forEach(function(edit) {
        targets.some(function(el) {
          var why = test(el, edit);
          if (why) problems.push(edit.property + ': ' + why);
          return !!why;
        });
      });
    }
    check(function(el, edit) {
      var scratch = document.createElement('div').style;
      scratch.setProperty(edit.property, edit.value);
      if (!scratch.getPropertyValue(edit.property)) return 'unsupported CSS value';
      var components = host.longhands[edit.property] || Array.prototype.slice.call(scratch).filter(function(k) {
        return k !== edit.property;
      });
      if (list.some(function(other) { return components.indexOf(other.property) !== -1; })) return 'also selected a longhand';
      return refusal(el, edit.property, components, scope);
    });
    // Probe the entire batch together (display can enable grid properties,
    // and a copied variable can supply another value). Keep history untouched.
    if (!problems.length) {
      try {
        targets.forEach(function(el) {
          var oid = el.getAttribute(host.oidAttribute);
          if (!oid && scope !== 'inline') restore.push(function() { el.removeAttribute(host.oidAttribute); });
          list.forEach(function(edit) {
            if (!/^transition(?:-|$)/.test(edit.property)) restore.push(host.pauseTransitions(el, edit.property));
          });
          var before = el.getAttribute('style');
          if (scope === 'inline') restore.push(function() {
            if (before === null) el.removeAttribute('style');
            else el.setAttribute('style', before);
          });
          list.forEach(function(edit) {
            var p = edit.property;
            if (scope === 'inline') el.style.setProperty(p, edit.value);
            else {
              var prev = host.getScoped(el, scope, p);
              restore.push(function() { host.setScoped(el, scope, p, prev); });
              host.setScoped(el, scope, p, edit.value);
            }
          });
        });
        check(function(el, edit) {
          var p = edit.property, cs = host.rowStyle(el);
          var why = applicability(el, p, cs, scope);
          if (why || p.indexOf('--') === 0) return why;
          if (!edit.computed) return 'source computed value unavailable';
          var actual = computed(cs, p);
          if (!actual) return 'target computed value unavailable';
          if (actual !== edit.computed) return 'target computes to ' + actual + ', source was ' + edit.computed;
          // An in-flight value can equal the source even when the declaration
          // loses. Confirm that the same write path can move the computed value.
          if (/^transition(?:-|$)/.test(p)) return;
          function write(value) {
            if (scope === 'inline') el.style.setProperty(p, value);
            else host.setScoped(el, scope, p, value);
          }
          var responds = host.ruleSentinels(p, edit.value).some(function(value) {
            write(value);
            var measured = computed(host.rowStyle(el), p);
            return measured && measured !== actual;
          });
          write(edit.value);
          if (!responds) return 'could not confirm the pasted declaration wins';
        });
      } finally {
        restore.reverse().forEach(function(undo) { undo(); });
      }
    }
    if (problems.length) return host.warn('Nothing pasted. ' + problems.join(', '));
    host.commitPaste(list);
  }
  return { choose: choose, paste: paste, copy: function() {
    if (!ready(true)) return;
    var changed = host.copiedChanges();
    if (changed.length) save(changed);
    else choose();
  } };
});
