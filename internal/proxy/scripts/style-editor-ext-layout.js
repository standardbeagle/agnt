// Layers and document-order moves. Loaded on first use by Inspect.
(function() {
  'use strict';

  window.__devtool_style_editor_ext_register('layout', function(host) {
    var colors = host.TOKENS.colors;
    var selector = host.safeGenerateSelector;
    var content, tree, selected, cancelDrag, hideSheet;
    var expanded = [], hidden = [];
    var hiddenAttr = 'data-devtool-layer-hidden';
    var sourceAttr = 'data-devtool-move-source';
    var cap = 200;
    var copies = [], orders = [];

    function visualTarget(el) {
      for (var i = 0; i < copies.length; i++) {
        if (copies[i].source === el && copies[i].copy.isConnected) return copies[i].copy;
      }
      return el;
    }

    function refuse(message) {
      host.showNotice(content || host.panel(), message);
      return false;
    }

    function marked(el, forTree) {
      if (/^__devtool/.test(el.id) || /(^|\s)__devtool/.test(el.getAttribute('class') || '')) return true;
      if (/^(script|link|style)$/.test(el.localName) && /^\/__devtool/.test(el.getAttribute('src') || el.getAttribute('href') || '')) return true;
      for (var i = 0; i < el.attributes.length; i++) {
        var name = el.attributes[i].name;
        // Scope and resize previews put an oid on real page elements.
        // They remain movable by grip. Layers omits marked nodes.
        if (!forTree && name === 'data-devtool-oid' && /^oid-s?[0-9]+$/.test(el.attributes[i].value)) continue;
        if (name === hiddenAttr && hidden.indexOf(el) !== -1) continue;
        if (/^(__devtool|data-devtool)/.test(name)) return true;
      }
      return false;
    }

    function own(el, forTree) {
      for (; el; el = el.parentElement) if (marked(el, forTree)) return true;
      return false;
    }

    function ordered(parent) {
      return /^(inline-)?(flex|grid)$/.test(getComputedStyle(parent).display);
    }

    // Stable ties preserve DOM order. Read order again after every preview.
    function children(parent, forTree) {
      var list = Array.prototype.filter.call(parent.children, function(el) { return !marked(el, forTree); });
      if (!ordered(parent)) return list;
      return list.map(function(el, i) {
        return { el: el, index: i, order: Number(getComputedStyle(el).order) || 0 };
      }).sort(function(a, b) {
        return a.order - b.order || a.index - b.index;
      }).map(function(item) { return item.el; });
    }

    function framework(el) {
      if (Object.getOwnPropertyNames(el).some(function(key) {
        return /^__react(Fiber|InternalInstance)\$/.test(key);
      })) return 'React';
      for (; el; el = el.parentElement) {
        if ('__vue__' in el || '__vueParentComponent' in el || '__vue_app__' in el) return 'Vue';
        if ('__svelte_meta' in el) return 'Svelte';
        if (el.hasAttribute('ng-version') || Array.prototype.some.call(el.attributes, function(a) {
          return /^_ng(host|content)-/.test(a.name);
        })) return 'Angular';
      }
      return '';
    }

    function container(el) {
      return el && el.isConnected && el.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        !/^(html|head|script|style|template|area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr|video|audio|canvas|iframe|object|select|textarea)$/i.test(el.tagName) && !own(el);
    }

    function allowed(el, parent) {
      // Check before own(): the hidden original carries our source marker.
      if (copies.some(function(active) {
        return active.source === el || active.old === el.parentElement || active.parent === el.parentElement ||
          active.old === parent || active.parent === parent;
      })) return refuse('Undo the previous move in this list (or close Inspect after attaching it) to move another element here');
      if (!host.isOpen() || !el || !el.isConnected || !el.parentElement || el.ownerDocument !== document || el === document.body || own(el) ||
          !container(parent) || parent.ownerDocument !== document || el.contains(parent)) {
        return refuse('Choose a container outside the element. Nothing was queued.');
      }
      return true;
    }

    function renderedBy(el, parent) {
      return framework(el) || framework(el.parentElement) || framework(parent);
    }

    var controls = 'input,select,textarea,button,fieldset';
    var controlState = /:(?:disabled|enabled|checked|default|required|optional|read-only|read-write|placeholder-shown|indeterminate)(?![\w-])/i;

    var structural = /:(?:(?:nth(?:-last)?|first|last|only)-(?:child|of-type)|empty)(?![\w-])|:has\(/i;
    var siblingNotice = "not previewed (the list's sibling rules would style the preview wrongly)";

    function canPreview(el, parent, order, rechecking) {
      function reject(message) { return rechecking ? false : refuse(message); }
      var nodes = order ? [] : [el].concat(Array.prototype.slice.call(el.querySelectorAll('*')));
      for (var i = 0; i < nodes.length; i++) {
        var tag = nodes[i].localName;
        if (tag.indexOf('-') !== -1) return reject('This element contains <' + tag +
          '>, whose own code would run for a preview copy; nothing was queued.');
      }
      var ids = new Set(), selectors = new Set();
      nodes.forEach(function(node) {
        if (node.id) ids.add('#' + host.escapeIdent(node.id));
      });
      var localSVG = nodes.some(function(node) {
        if (node.namespaceURI !== 'http://www.w3.org/2000/svg') return false;
        if (node.localName === 'defs' && (node.id || node.querySelector('[id]'))) return true;
        var ref = node.getAttribute('href') || node.getAttribute('xlink:href');
        return ref && ref.charAt(0) === '#' && ids.has('#' + host.escapeIdent(ref.slice(1)));
      });
      if (localSVG) return reject('This SVG uses local IDs that the preview copy cannot carry; nothing was queued.');

      var hasControls = nodes.some(function(node) { return node.matches(controls + ',option,optgroup'); });
      var structuralMatch, siblingMatch;
      var siblings = Array.prototype.slice.call(el.parentElement.children);
      if (parent !== el.parentElement) siblings = siblings.concat(Array.prototype.slice.call(parent.children));
      host.walk(function(ctx) {
        if (structuralMatch) return;
        host.splitSelectors(ctx.resolvedSelector).forEach(function(part) {
          var sel = part.trim();
          // Ignore attribute strings such as [href="#card"]. Match the
          // whole identifier, including CSS.escape escapes, never a prefix.
          var tokens = sel.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, '');
          var clean = tokens.replace(/\\./g, '');
          var positional = structural.test(clean);
          if (!structuralMatch && (positional || /[+~]/.test(clean)) && siblings.some(function(child) {
            try { return child.matches(sel); } catch (e) { return false; }
          })) {
            if (positional) structuralMatch = sel;
            else siblingMatch = true;
          }
          if (!ctx.conditionsActive || (!ids.size && !hasControls)) return;
          var references = tokens.match(/#(?:[\w\u0080-\uffff-]|\\(?:[\da-f]{1,6}\s?|.))+/gi) || [];
          var byID = references.some(function(id) { return ids.has(id); });
          var byState = hasControls && controlState.test(tokens);
          if (!byID && !byState) return;
          // :disabled can start matching only after sanitizing the copy.
          var possible = byState ? sel.replace(/:disabled(?![\w-])/gi, ':is(:disabled,:enabled)') : sel;
          if (nodes.some(function(node) {
            try { return node.matches(sel) || (sel !== possible && node.matches(possible)); }
            catch (e) { return false; }
          })) selectors.add(sel);
        });
      });
      if (structuralMatch) return reject('Styles in this list depend on element order (e.g. ' +
        structuralMatch + '); the preview cannot show them correctly, so nothing was queued.');
      if (siblingMatch) return rechecking ? false : 'siblings';
      if (!selectors.size) return true;
      var first = selectors.values().next().value;
      return reject('This element is styled through ' + first +
        (selectors.size > 1 ? ' (and ' + (selectors.size - 1) + ' more)' : '') +
        ', which the preview copy cannot carry; nothing was queued.');
    }

    function explicitlyPlaced(node) {
      var css = getComputedStyle(node);
      return ['grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end', 'grid-area',
        'grid-row', 'grid-column'].some(function(prop) {
        var value = css.getPropertyValue(prop).trim();
        return value && !/^auto(?:\s*\/\s*auto)*$/.test(value);
      });
    }

    var gridReason = 'These grid items are placed with grid-row/grid-column (or named areas); document order does not move them. Edit their placement (Grid areas, or the grid-column row) instead; nothing was queued.';

    var participation = ['display', 'box-sizing', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
      'flex-grow', 'flex-shrink', 'flex-basis', 'align-self', 'justify-self', 'order',
      'grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end', 'vertical-align'];

    function standIn(el, sizes, capture, boxes) {
      // Build in a template's inert document so media cannot start loading
      // while we remove it, even before the copy reaches the page.
      var staging = document.createElement('template').content.ownerDocument;
      var copy = staging.importNode(el, true);
      var media = 'iframe,video,audio,object,embed,canvas,img';
      var originals = el.querySelectorAll(media);
      var measured = el.matches(media) ? [el] : originals;
      for (var i = 0; i < measured.length; i++) {
        if (capture) {
          var css = getComputedStyle(measured[i]), props = {};
          participation.forEach(function(key) {
            var value = css.getPropertyValue(key);
            props[key] = value === '0' && key.indexOf('margin-') === 0 ? '0px' : value;
          });
          sizes.set(measured[i], { rect: measured[i].getBoundingClientRect(), props: props });
        } else if (!sizes.has(measured[i])) return null;
      }
      function placeholder(original) {
        var box = staging.createElement('div');
        var saved = sizes.get(original), rect = saved.rect;
        box.style.cssText = 'outline:1px dashed #cbd5e1;padding:0;border:0;width:' +
          rect.width + 'px;height:' + rect.height + 'px';
        participation.forEach(function(key) {
          if (saved.props[key]) box.style.setProperty(key, saved.props[key]);
        });
        boxes.push({ node: box, saved: saved });
        if (original.id) box.id = original.id;
        return box;
      }
      if (el.matches(media)) copy = placeholder(el);
      else Array.prototype.forEach.call(copy.querySelectorAll(media), function(node, i) {
        node.parentNode.replaceChild(placeholder(originals[i]), node);
      });
      function sanitize(node) {
        if (node.hasAttribute('id')) {
          node.setAttribute('data-devtool-id', node.getAttribute('id'));
          node.removeAttribute('id');
        }
        if (node.matches(controls)) {
          node.removeAttribute('name');
          node.setAttribute('disabled', '');
        }
        ['autofocus', 'for', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'list', 'form'].forEach(function(attr) {
          node.removeAttribute(attr);
        });
      }
      sanitize(copy);
      Array.prototype.forEach.call(copy.querySelectorAll('*'), sanitize);
      copy.removeAttribute(sourceAttr);
      copy.setAttribute('data-devtool-move-copy', '');
      copy.setAttribute('aria-hidden', 'true');
      copy.setAttribute('inert', '');
      return copy;
    }

    function sheet(kind) {
      var style = document.createElement('style');
      style.setAttribute('data-devtool', 'layout-' + kind);
      document.head.appendChild(style);
      return style;
    }

    // Target the actual nodes, including anonymous siblings. No marker or
    // inline style is written to a framework-owned list. Each drop has its
    // own sheet so undo exposes exactly the previous cascade.
    function orderCSS(list) {
      var parent = list[0].parentElement;
      var path = [];
      for (var n = parent; n !== document.documentElement; n = n.parentElement) {
        path.unshift(':nth-child(' + (Array.prototype.indexOf.call(n.parentElement.children, n) + 1) + ')');
      }
      var prefix = ':root > ' + path.join(' > ') + ' > ';
      return list.map(function(el, index) {
        var pos = Array.prototype.indexOf.call(parent.children, el) + 1;
        return prefix + ':nth-child(' + pos + '){order:' + index + ' !important}';
      }).join('\n');
    }

    function location(parent, list, i) {
      return { parentSelector: selector(parent), index: i,
        before: selector(list[i + 1]), after: selector(list[i - 1]) };
    }

    function summary(loc) {
      return 'inside ' + loc.parentSelector +
        (loc.after ? ' after ' + loc.after : ' as its first child') +
        (loc.before ? ' before ' + loc.before : ' as its last child');
    }

    function component(el) {
      var info = host.detectReactComponent(el);
      if (!info) return '';
      return info.componentName + (info.source && info.source.fileName ? ' (' + info.source.fileName +
        (info.source.lineNumber ? ':' + info.source.lineNumber : '') + ')' : '');
    }

    // Earlier drops on this list must not hide the page's own order values.
    function usesOrder(parent) {
      var prior = orders.filter(function(entry) { return entry.parent === parent; });
      try {
        prior.forEach(function(entry) { entry.style.textContent = ''; });
        return Array.prototype.some.call(parent.children, function(child) {
          return Number(getComputedStyle(child).order) !== 0;
        });
      } finally {
        prior.forEach(function(entry) { entry.style.textContent = entry.css; });
      }
    }

    // before is the target sibling, or null to append. Keep node references
    // in the callbacks only.
    function move(el, parent, before, dropAcross) {
      var old = el.parentElement;
      var order = old === parent && !!old && ordered(old);
      if (!allowed(el, parent)) return false;
      var owner = !order && renderedBy(el, parent);
      var prior = children(old);
      var destination = old === parent ? prior : children(parent);
      var list = destination.filter(function(n) { return n !== el; });
      var index = before ? list.indexOf(before) : list.length;
      if (index < 0 || (old === parent && index === prior.indexOf(el))) return false;
      // Keep trailing instrumentation outside the page's own child list.
      var anchor = before || (index ? list[index - 1].nextSibling : null);
      function anchorPosition() {
        return anchor ? Array.prototype.indexOf.call(parent.childNodes, anchor) : parent.childNodes.length;
      }
      var position = anchorPosition();
      list.splice(index, 0, el);
      var from = location(old, prior, prior.indexOf(el));
      var to = location(parent, list, index);
      var name = selector(el);
      var note = 'Move ' + name + ' in the source: from ' + summary(from) + ' to ' + summary(to) +
        '. This is a change of document order, not a position offset; do not use absolute positioning or transforms.';
      var request = note;
      if (order) note += ' The preview used CSS order. Change the document order in the source.';
      else if (owner) note += " The preview showed a copy at the new place because " + owner +
        " renders this list; move it where the component renders this list (for a list rendered from data, such as .map() or v-for, reorder the data).";
      else note += ' The preview showed a copy at the new place; the page itself was not rearranged.';
      var components = '';
      var itemComponent = component(el), parentComponent = component(parent);
      if (itemComponent) components += ' ' + itemComponent + ' renders the moved element.';
      if (parentComponent) components += ' ' + parentComponent + ' renders the target parent.';
      if (itemComponent && parentComponent && itemComponent !== parentComponent) components += ' This move crosses components.';
      function shortName(node) {
        return node.id ? node.localName + '#' + node.id : selector(node);
      }
      var change = {
        moveLabel: shortName(el) + ' moved ' + (index ? 'after ' + shortName(list[index - 1]) :
          list[1] ? 'before ' + shortName(list[1]) : 'into ' + shortName(parent)),
        kind: 'move', property: 'dom-position', scope: 'inline', selector: name,
        excerpt: el.outerHTML.replace(/ data-devtool-layer-hidden=""/g, '').slice(0, 200), from: from, to: to, preview: order ? 'order' : 'copy',
        original: summary(from), current: summary(to), source: null, fixedNote: note + components
      };
      var label = change.moveLabel;
      var preview, copy, observer, sourceSize, active, rebuildFrame;
      function endPreview() {
        host.endCopyPreview(change);
      }
      function selectionChanged(e) {
        if (!e.detail.selection.length) endPreview();
      }
      function restore() {
        if (change.preview === 'none') return;
        if (!order) {
          if (!copy) return;
          observer.disconnect();
          if (sourceSize) sourceSize.disconnect();
          if (rebuildFrame != null) window.cancelAnimationFrame(rebuildFrame);
          rebuildFrame = null;
          copies.splice(copies.indexOf(active), 1);
          active = null;
          window.removeEventListener('pagehide', endPreview);
          document.removeEventListener('devtool:selection-change', selectionChanged);
          copy.remove();
          copy = null;
          el.removeAttribute(sourceAttr);
          preview.remove();
        } else {
          var index = orders.indexOf(active);
          if (index !== -1) orders.splice(index, 1);
          preview.remove();
        }
      }
      function slotProblem(node, boxes) {
        for (var ancestor = node; ancestor; ancestor = ancestor.parentElement) {
          var css = getComputedStyle(ancestor);
          var subject = ancestor === node ? 'it' : 'an ancestor';
          if (css.display === 'none') return subject + ' has display:none';
          if (/^(hidden|collapse)$/.test(css.visibility)) return subject + ' has visibility:' + css.visibility;
          if (css.opacity && Number(css.opacity) === 0) return subject + ' has opacity:0';
        }
        if (!Array.prototype.some.call(node.getClientRects(), function(r) {
          return r.width > 0 && r.height > 0;
        })) return 'it has no non-empty client rectangle';
        for (var i = 0; i < boxes.length; i++) {
          var item = boxes[i], actual = getComputedStyle(item.node), saved = item.saved;
          for (var k = 0; k < participation.length; k++) {
            var key = participation[k];
            if (saved.props[key] && actual.getPropertyValue(key) !== saved.props[key]) {
              return 'the media placeholder cannot preserve ' + key;
            }
          }
          var size = item.node.getBoundingClientRect();
          if (Math.abs(size.width - saved.rect.width) > 1 || Math.abs(size.height - saved.rect.height) > 1) {
            return 'the media placeholder cannot preserve its size';
          }
        }
        // CSS order leaves the DOM intact. Copies must occupy the actual
        // insertion slot, ignoring the hidden original and instrumentation.
        if (!order) {
          var sequence = Array.prototype.filter.call(parent.children, function(child) {
            return child === node || (child !== el && !marked(child));
          });
          if (sequence[index] !== node || sequence[index - 1] !== list[index - 1] ||
              sequence[index + 1] !== list[index + 1]) return 'its document neighbours changed';
        }
        var layout = getComputedStyle(parent), rect = node.getBoundingClientRect();
        if (list.length === 1) {
          var bounds = parent.getBoundingClientRect();
          if (!(rect.left < bounds.right && rect.right > bounds.left && rect.top < bounds.bottom && rect.bottom > bounds.top)) {
            return 'its box does not intersect the destination';
          }
        }
        var across = dropAcross === undefined ? horizontal(parent, node) : dropAcross;
        var reverse = /flex$/.test(layout.display) && /reverse$/.test(layout.flexDirection);
        if (across && layout.direction === 'rtl') reverse = !reverse;
        for (var step = -1; step <= 1; step += 2) {
          var neighbour = list[index + step];
          if (!neighbour) continue;
          var other = neighbour.getBoundingClientRect();
          if (!(other.width > 0 && other.height > 0)) return 'a neighbouring item has no visible box';
          var earlier = step < 0 ? other : rect;
          var later = earlier === rect ? other : rect;
          if (!inOrder(earlier, later, across, reverse, layout)) {
            return 'its box is out of visual order with ' + shortName(neighbour);
          }
        }
        return '';
      }
      // Wrapped rows (flex-wrap, grid auto-placement) put a neighbour on
      // another line: then line order decides. 1px absorbs sub-pixel layout.
      function inOrder(earlier, later, across, reverse, layout) {
        var flex = /flex$/.test(layout.display);
        var sameLine = across ? earlier.top < later.bottom - 1 && later.top < earlier.bottom - 1 :
          !flex || layout.flexWrap === 'nowrap' || !layout.flexWrap ||
          (earlier.left < later.right - 1 && later.left < earlier.right - 1);
        if (!sameLine) {
          reverse = flex && layout.flexWrap === 'wrap-reverse';
          if (!across && layout.direction === 'rtl') reverse = !reverse;
          across = !across;
        }
        var first = reverse ? later : earlier, second = reverse ? earlier : later;
        return across ? first.right <= second.left + 1 : first.bottom <= second.top + 1;
      }
      function copyReason(problem) {
        return 'The copy would not be visible at the drop position because ' + problem + '. ';
      }
      function applyCopy() {
        var sizes = new WeakMap(), boxes = [];
        copy = standIn(el, sizes, true, boxes);
        active = { source: el, copy: copy, old: old, parent: parent };
        copies.push(active);
        // Mirror editor styling inputs immediately. Keep the sanitized identity and inert
        // controls intact, including when a first resize assigns an oid.
        function mirror(name) {
          var value = el.getAttribute(name);
          if (copy.getAttribute(name) === value) return;
          if (value === null) copy.removeAttribute(name);
          else copy.setAttribute(name, value);
        }
        function originalExposed() {
          if (!copy || getComputedStyle(el).display === 'none') return false;
          endPreview();
          host.showNotice(content || host.panel(),
            'The page made the original visible again. The move is still queued but no longer previewed.', false, change, el);
          return true;
        }
        function stale(problem) {
          endPreview();
          host.showNotice(content || host.panel(),
            (problem ? copyReason(problem) + 'The' : 'The page re-rendered this list; the') + ' move is still queued but no longer previewed.', false, change, el);
        }
        function rebuild() {
          rebuildFrame = null;
          if (!canPreview(el, parent, false, true)) return stale();
          boxes = [];
          var fresh = standIn(el, sizes, false, boxes);
          if (!fresh) return stale();
          // Our replacement must not invalidate the destination list.
          observer.disconnect();
          parent.replaceChild(fresh, copy);
          active.copy = copy = fresh;
          if (originalExposed()) return;
          observe();
          var problem = slotProblem(copy, boxes);
          if (problem) return stale(problem);
          host.previewChanged(el);
        }
        observer = new MutationObserver(function(records) {
          if (!el.isConnected || el.parentNode !== old || !copy.isConnected || copy.parentNode !== parent) return stale();
          if (originalExposed()) return;
          var edited = false;
          for (var i = 0; i < records.length; i++) {
            var record = records[i], name = record.attributeName;
            if (record.type === 'childList' && (record.target === old || record.target === parent)) return stale();
            if (record.type === 'attributes' && record.target.contains(parent)) edited = true;
            if (!el.contains(record.target)) continue;
            if (record.target === el && (name === 'style' || name === 'data-devtool-oid' || name === host.forceAttribute)) {
              mirror(name);
              edited = true;
            } else if (rebuildFrame == null) {
              rebuildFrame = window.requestAnimationFrame(rebuild);
            }
          }
          if (edited) {
            var problem = slotProblem(copy, boxes);
            if (problem) return stale(problem);
            host.previewChanged(el);
          }
        });
        function watch(node) {
          for (; node; node = node.parentNode) observer.observe(node, { childList: true, attributes: true });
        }
        function observe() {
          // A media placeholder was built from scratch instead of cloned.
          mirror('data-devtool-oid');
          mirror(host.forceAttribute);
          observer.observe(el, { attributes: true, characterData: true, childList: true, subtree: true });
          watch(old);
          if (old !== parent) watch(parent);
        }
        parent.insertBefore(copy, anchor);
        preview = sheet('copy');
        // Outrank common ID and class rules without touching inline styles.
        preview.textContent = ':is(#devtool-move,*)[' + sourceAttr + '][' + sourceAttr + ']{display:none !important}';
        el.setAttribute(sourceAttr, '');
        observe();
        if (getComputedStyle(el).display !== 'none') {
          restore();
          return refuse('The page overrides the copy preview. Nothing was queued.');
        }
        var problem = slotProblem(copy, boxes);
        if (problem) {
          restore();
          return refuse(copyReason(problem) + 'Nothing was queued.');
        }
        // A media query or a stylesheet update can reveal the source
        // without mutating any of the observed attributes.
        if (window.ResizeObserver) {
          sourceSize = new ResizeObserver(originalExposed);
          sourceSize.observe(el);
        }
        window.addEventListener('pagehide', endPreview);
        document.addEventListener('devtool:selection-change', selectionChanged);
        return true;
      }
      function changed(node, snapshot) {
        var current = children(node);
        return current.length !== snapshot.length || current.some(function(n, i) { return snapshot[i] !== n; });
      }
      function apply() {
        if (!allowed(el, parent)) return false;
        if (el.parentElement !== old || anchorPosition() !== position ||
            order !== (old === parent && ordered(parent)) || changed(old, prior) ||
            (old !== parent && changed(parent, destination))) {
          return refuse('The list changed. Choose the new position again.');
        }
        var mode = canPreview(el, parent, order);
        if (!mode) return false;
        if (order && usesOrder(parent)) return refuse('These items already use the CSS order property, so moving the element in the source would not put it here. Change their order values instead; nothing was queued.');
        var grid = /^(inline-)?grid$/.test(getComputedStyle(parent).display);
        if (order && grid && list.some(explicitlyPlaced)) return refuse(gridReason);
        // Redo rechecks the current styles, including changes since Undo.
        change.preview = mode === 'siblings' ? 'none' : order ? 'order' : 'copy';
        change.moveLabel = label;
        change.fixedNote = note + components;
        if (mode === 'siblings') {
          change.moveLabel += ' · ' + siblingNotice;
          change.fixedNote = request + ' Move ' + siblingNotice + '.' + components;
          host.showNotice(content || host.panel(), siblingNotice, true, change, el);
          return true;
        }
        if (!order) return applyCopy();
        // This is the new neighbour we must pass, even in reverse or
        // wrapped layouts. A shift of the whole list is not a reorder.
        var neighbour = list[index + (index > prior.indexOf(el) ? -1 : 1)];
        var start = el.getBoundingClientRect(), other = neighbour.getBoundingClientRect();
        preview = sheet('order');
        active = { parent: parent, style: preview, css: orderCSS(list) };
        orders.push(active);
        preview.textContent = active.css;
        if (list.some(function(n, i) { return getComputedStyle(n).order !== String(i); })) {
          restore();
          return refuse('The page overrides the order preview. Nothing was queued.');
        }
        var end = el.getBoundingClientRect(), now = neighbour.getBoundingClientRect();
        // Either axis can establish a crossing in a wrapped layout.
        function passed(axis) {
          var was = start[axis] - other[axis], current = end[axis] - now[axis];
          return current !== 0 && was * current <= 0;
        }
        if ((start.left === end.left && start.top === end.top) || (!passed('left') && !passed('top'))) {
          restore();
          return refuse(grid ? gridReason : 'CSS order did not move this item relative to its neighbours; nothing was queued.');
        }
        var problem = slotProblem(el, []);
        if (problem) {
          restore();
          return refuse('The order preview would not be visible at the drop position because ' + problem + '. Nothing was queued.');
        }
        return true;
      }
      // Compare DOM order, independent of the order stylesheet and our copy.
      function sequence(node) {
        return Array.prototype.filter.call(node.children, function(child) { return child !== copy; });
      }
      var sourceNodes = sequence(old), targetNodes = old === parent ? sourceNodes : sequence(parent);
      function unchanged(node, snapshot) {
        var current = sequence(node);
        return node.isConnected && current.length === snapshot.length &&
          current.every(function(child, i) { return child === snapshot[i]; });
      }
      function valid() {
        var nodes = Array.prototype.filter.call(parent.childNodes, function(child) { return child !== copy; });
        return sameItems() && unchanged(old, sourceNodes) && (old === parent || unchanged(parent, targetNodes)) &&
          (anchor ? nodes.indexOf(anchor) : nodes.length) === position;
      }
      // Keep identity evidence out of the serialised change. A position
      // in the old list is never evidence of identity in the new one.
      function keys(node) {
        return JSON.stringify([node.localName, node.getAttribute('id'), node.getAttribute('data-key'),
          node.getAttribute('data-id'), node.getAttribute('href')]);
      }
      // Compare the full original text, excluding our own text previews.
      function sameItem(saved, node) {
        return keys(node) === saved.keys && host.sourceText(node) === saved.text;
      }
      function sameItems() {
        return keys(old) === sourceList.keys && keys(parent) === targetList.keys &&
          sameItem(source, el) && (!neighbour || sameItem(neighbour, neighbour.node));
      }
      function remember(node) {
        if (!node) return null;
        return { node: node, selector: selector(node).replace(/:nth-(?:child|of-type)\(\d+\)/g, ''),
          text: host.sourceText(node), keys: keys(node) };
      }
      var sourceList = remember(old), targetList = old === parent ? sourceList : remember(parent);
      var source = remember(el), neighbour = remember(before || list[index - 1]);
      function resolve(saved, within, role) {
        if (saved.node.isConnected) {
          if (keys(saved.node) !== saved.keys || (within && !sameItem(saved, saved.node))) {
            return refuse('Cannot drop again. The ' + role + ' now represents another item. Select it and drop again.');
          }
          if (!within || saved.node.parentElement === within) return saved.node;
          return refuse('Cannot drop again. The ' + role + ' moved to another list.');
        }
        var matches;
        try { matches = document.querySelectorAll(saved.selector); }
        catch (err) { return refuse('Cannot drop again. The ' + role + ' selector is invalid.'); }
        var found = Array.prototype.filter.call(matches, function(node) {
          return (!within || node.parentElement === within) && sameItem(saved, node) && !own(node);
        });
        if (found.length !== 1) return refuse('Cannot drop again. ' + (found.length ? 'Multiple matches' : 'No match') +
          ' for the ' + role + ' by selector and text.');
        return found[0];
      }
      function repeat() {
        var fromList = resolve(sourceList, null, 'original list');
        if (!fromList) return false;
        var dest = targetList === sourceList ? fromList : resolve(targetList, null, 'target list');
        if (!dest) return false;
        var item = resolve(source, fromList, 'element');
        if (!item) return false;
        var current = children(dest).filter(function(n) { return n !== item; });
        var next = null;
        if (neighbour) {
          var ref = resolve(neighbour, dest, 'drop neighbour');
          if (!ref) return false;
          var pos = current.indexOf(ref);
          if (pos < 0) return refuse('Cannot drop again. The neighbour is no longer a list item.');
          next = before ? ref : current[pos + 1] || null;
        } else if (current.length) return refuse('Cannot drop again. The empty target now has children.');
        if (dest === fromList && children(dest).indexOf(item) === (next ? current.indexOf(next) : current.length))
          return refuse('The element is already in that position.');
        return move(item, dest, next, dropAcross);
      }
      return host.queueMove(el, change, apply, restore, valid, repeat, sameItems);
    }

    function showAll() {
      while (hidden.length) hidden.pop().removeAttribute(hiddenAttr);
      if (hideSheet) hideSheet.remove();
      hideSheet = null;
    }

    function toggleEye(el) {
      var i = hidden.indexOf(el);
      if (i < 0) {
        if (!hideSheet) {
          hideSheet = sheet('visibility');
          hideSheet.textContent = '[' + hiddenAttr + ']{visibility:hidden !important}';
        }
        hidden.push(el);
        el.setAttribute(hiddenAttr, '');
      } else {
        hidden.splice(i, 1);
        el.removeAttribute(hiddenAttr);
        if (!hidden.length) showAll();
      }
      refresh(el);
    }

    function label(el) {
      var text = el.localName + (el.id ? '#' + el.id : '');
      for (var i = 0; i < Math.min(2, el.classList.length); i++) text += '.' + el.classList[i];
      if (!el.children.length) text += ' ' + el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40);
      return text.trim();
    }

    function button(text, title, action) {
      var b = document.createElement('button');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.textContent = text;
      b.style.cssText = 'cursor:pointer;border:0;background:transparent;color:inherit;padding:4px';
      b.onclick = function(e) { e.stopPropagation(); action(); };
      return b;
    }

    function focus(row) {
      if (!row || !row.layerElement) return;
      var prev = tree.querySelector('[tabindex="0"]');
      if (prev) prev.tabIndex = -1;
      row.tabIndex = 0;
      row.focus();
    }

    function rowFor(el, depth) {
      var row = document.createElement('div');
      var open = expanded.indexOf(el) >= 0;
      var invisible = hidden.indexOf(el) >= 0;
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', depth);
      row.setAttribute('aria-selected', el === selected);
      row.tabIndex = -1;
      row.style.cssText = 'display:flex;align-items:center;cursor:pointer;touch-action:none;min-height:28px;padding-left:' +
        (depth - 1) * 12 + 'px;border-left:3px solid ' + (el === selected ? colors.primary : 'transparent');
      var tint = el === selected ? '#e0e7ff' : 'transparent';
      row.style.backgroundColor = tint;
      row.addEventListener('mouseenter', function() {
        row.style.backgroundColor = el === selected ? '#c7d2fe' : colors.surfaceAlt;
      });
      row.addEventListener('mouseleave', function() { row.style.backgroundColor = tint; });
      function toggle() {
        if (open) expanded.splice(expanded.indexOf(el), 1);
        else expanded.push(el);
        refresh(el);
      }
      if (Array.prototype.some.call(el.children, function(n) { return !marked(n, true); })) {
        row.setAttribute('aria-expanded', open);
        var arrow = button(open ? '▾' : '▸', open ? 'Collapse' : 'Expand', toggle);
        arrow.tabIndex = -1;
        row.appendChild(arrow);
      }
      var name = document.createElement('span');
      name.textContent = label(el);
      name.style.cssText = 'flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      row.appendChild(name);
      if (invisible) {
        var hint = document.createElement('small');
        hint.textContent = 'hidden while you edit, not sent';
        row.appendChild(hint);
      }
      var eye = button('', invisible ? 'Show' : 'Hide', function() { toggleEye(el); });
      eye.setAttribute('data-layer-eye', '');
      eye.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
        (invisible ? '<path d="M3 3l18 18M9 5.5Q17 3 22 12l-3 4M6 6Q3 9 2 12q5 9 15 6M10 10a3 3 0 0 0 4 4"/>' :
          '<path d="M2 12Q12 -2 22 12Q12 26 2 12Z"/><circle cx="12" cy="12" r="3"/>') + '</svg>';
      eye.tabIndex = -1;
      var grip = row.appendChild(document.createElement('span'));
      grip.dataset.layerGrip = '';
      grip.setAttribute('aria-hidden', 'true');
      grip.textContent = '⋮⋮';
      grip.style.cssText = 'visibility:hidden;color:#94a3b8;cursor:grab';
      eye.style.color = invisible ? '#334155' : '#94a3b8';
      row.appendChild(eye);
      row.onclick = function() { host.select(el); refresh(el); };
      row.onkeydown = function(e) {
        if (e.target !== row) return;
        var up = e.key === 'ArrowUp';
        if (up || e.key === 'ArrowDown') {
          if (e.altKey) {
            var siblings = children(el.parentElement);
            var i = siblings.indexOf(el);
            if (siblings[i + (up ? -1 : 1)]) {
              move(el, el.parentElement, siblings[i + (up ? -1 : 2)] || null);
            }
          } else focus(up ? row.previousElementSibling : row.nextElementSibling);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          if (row.hasAttribute('aria-expanded') && open === (e.key === 'ArrowLeft')) toggle();
          else if (e.key === 'ArrowRight' && open) focus(row.nextElementSibling);
          else if (e.key === 'ArrowLeft') focus(findRow(el.parentElement));
        } else if (e.key === 'Enter') row.click();
        else if (e.key === ' ') toggleEye(el);
        else return;
        e.preventDefault();
        e.stopPropagation();
      };
      row.addEventListener('pointerdown', function(e) {
        if (e.button === 0 && !e.target.closest('button')) drag(el, e, null, null, row);
      });
      row.layerElement = el;
      return row;
    }

    function findRow(el) {
      for (var i = 0; i < tree.children.length; i++) {
        if (tree.children[i].layerElement === el) return tree.children[i];
      }
      return null;
    }

    function refresh(focusEl) {
      if (!content) return;
      content.textContent = '';
      if (hidden.length) content.appendChild(button('Show all', 'Show all', function() { showAll(); refresh(); }));
      tree = document.createElement('div');
      tree.setAttribute('data-layers-tree', '');
      tree.setAttribute('role', 'tree');
      tree.setAttribute('aria-label', 'Layers');
      content.appendChild(tree);
      var count = 0;
      var target = focusEl || selected;
      function visit(el, depth) {
        if (count++ < cap) tree.appendChild(rowFor(el, depth));
        else if (el === target) {
          // Keep the focused item reachable even at the end of a long list.
          tree.replaceChild(rowFor(el, depth), tree.lastChild);
        }
        if (expanded.indexOf(el) < 0) return;
        if (el !== selected && el !== selected.parentElement && el.contains(selected)) {
          var child = selected;
          while (child.parentElement !== el) child = child.parentElement;
          visit(child, depth + 1);
        } else {
          children(el, true).forEach(function(n) { visit(n, depth + 1); });
        }
      }
      if (selected && document.body.contains(selected) && !own(selected, true)) visit(document.body, 1);
      else tree.textContent = 'This element is outside the page layers.';
      if (count > cap) {
        (tree.lastChild.layerElement === target ? tree.lastChild.previousElementSibling : tree.lastChild).remove();
        var more = document.createElement('div');
        more.textContent = (count - cap + 1) + ' more children not shown';
        more.setAttribute('role', 'status');
        tree.appendChild(more);
      }
      var current = findRow(focusEl || selected) || tree.firstElementChild;
      if (current) current.tabIndex = 0;
      if (focusEl) focus(current);
    }

    function show(root) {
      content = root;
      selected = host.selectedElement();
      expanded = [];
      for (var n = selected; n; n = n.parentElement) expanded.push(n);
      refresh();
    }

    function hide() {
      if (cancelDrag) cancelDrag();
      showAll();
      expanded = [];
      selected = tree = content = null;
    }

    function horizontal(parent, target) {
      var css = getComputedStyle(parent);
      if (/flex$/.test(css.display)) return !/^column/.test(css.flexDirection);
      var rect = target.getBoundingClientRect();
      return Array.prototype.some.call(parent.children, function(n) {
        if (n === target || marked(n)) return false;
        var r = n.getBoundingClientRect();
        return r.top < rect.bottom && r.bottom > rect.top && (r.left >= rect.right || r.right <= rect.left);
      });
    }

    function dropName(el) {
      return el.localName + (el.id ? '#' + el.id : '');
    }

    function dropPoint(el, e, inTree) {
      var x = e.clientX, y = e.clientY;
      var root = inTree ? tree.getRootNode() : document;
      var hit;
      if (inTree) {
        // The hidden panel no longer participates in pointer hit testing.
        for (var i = 0; i < tree.children.length; i++) {
          var bounds = tree.children[i].getBoundingClientRect();
          if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
            hit = tree.children[i];
            break;
          }
        }
      } else {
        // agnt's own UI (palette, handles, outlines) can sit over the drop
        // point: look through it to the page element under the pointer.
        var stack = root.elementsFromPoint ? root.elementsFromPoint(x, y) :
          [root.elementFromPoint ? root.elementFromPoint(x, y) : e.target];
        for (var si = 0; si < stack.length && !hit; si++) {
          if (stack[si] && stack[si].nodeType === 1 && !own(stack[si])) hit = stack[si];
        }
      }
      if (!hit || !hit.closest) return null;
      var row = inTree && hit.closest('[role="treeitem"]');
      if (inTree && (!row || !tree.contains(row))) return null;
      var target = inTree ? row.layerElement : hit;
      if (!target || own(target) || el.contains(target)) return null;
      var parent = el.parentElement;
      if (!inTree && parent.contains(target) && target !== parent) {
        while (target.parentElement !== parent) target = target.parentElement;
      }
      var rect = (row || target).getBoundingClientRect();
      if (!inTree && /^(absolute|fixed)$/.test(getComputedStyle(target).position) && target.parentElement === parent) return null;
      if (target.parentElement !== parent) {
        if (inTree || !container(target)) return null;
        return { parent: target, before: null, text: 'into ' + dropName(target), x: rect.left, y: rect.bottom, width: rect.width, height: 2 };
      }
      var across = horizontal(parent, target);
      var far = !inTree && across ? x >= rect.left + rect.width / 2 : y >= rect.top + rect.height / 2;
      var css = getComputedStyle(parent);
      var reverse = /flex$/.test(css.display) && /reverse$/.test(css.flexDirection);
      if (across && css.direction === 'rtl') reverse = !reverse;
      // Rows follow logical order. Draw the corresponding edge on the page.
      var after = inTree ? far : far !== reverse;
      if (inTree) {
        rect = target.getBoundingClientRect();
        far = after !== reverse;
      }
      var siblings = children(parent).filter(function(n) { return n !== el; });
      var before = after ? siblings[siblings.indexOf(target) + 1] || null : target;
      return {
        parent: parent, before: before, across: across,
        text: before ? 'before ' + dropName(before) : 'after ' + dropName(target) + ' (last)',
        x: across && far ? rect.right : rect.left, y: !across && far ? rect.bottom : rect.top,
        width: across ? 2 : rect.width, height: across ? rect.height : 2
      };
    }

    function drag(el, start, last, release, row) {
      if (cancelDrag) cancelDrag();
      var line, point, dim, strip;
      function update(e) {
        if (!line && Math.abs(e.clientX - start.clientX) + Math.abs(e.clientY - start.clientY) < 3) return;
        if (!line) {
          strip = host.dragStrip(host.visualTarget(el), 'Move ' + dropName(el), cancel);
          // Check a captured release over Undo before committing the drop.
          window.removeEventListener('pointerup', finish, true);
          window.addEventListener('pointerup', finish, true);
          host.setSurfacesPassThrough(true, '0.15');
          // A transient animation leaves the authored inline style untouched.
          if (el.animate) dim = el.animate([{ opacity:0.4 }, { opacity:0.4 }], { duration:1000, iterations:Infinity });
          line = document.createElement('div');
          line.setAttribute('data-layout-insertion', '');
          line.style.cssText = 'position:fixed;pointer-events:none;z-index:' + host.SE_Z.overlay + ';background:' + colors.primary;
          var mount = host.panel().getRootNode();
          if (mount === document) mount = document.body;
          mount.appendChild(line);
          strip.value.dataset.layoutDropLabel = '';
        }
        point = dropPoint(el, e, !!row);
        strip.update(point ? point.text : 'No destination');
        line.style.display = point ? 'block' : 'none';
        if (!point) return;
        line.style.left = point.x + 'px';
        line.style.top = point.y + 'px';
        line.style.width = point.width + 'px';
        line.style.height = point.height + 'px';
      }
      function finish(e) {
        update(e);
        cancel();
        if (!line) return;
        if (!point) refuse('Choose a valid layout position. Nothing was queued.');
        else move(el, point.parent, point.before, point.across);
      }
      function cancel(e) {
        if (e && e.type === 'keydown' && e.key !== 'Escape') return;
        if (e) e.stopPropagation();
        if (line) {
          if (dim) dim.cancel();
          line.remove();
          host.setSurfacesPassThrough(false);
          strip.end();
        }
        window.removeEventListener('blur', cancel);
        window.removeEventListener('pointermove', update, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('keydown', cancel, true);
        cancelDrag = null;
      }
      cancelDrag = cancel;
      window.addEventListener('blur', cancel);
      window.addEventListener('pointermove', update, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', cancel, true);
      window.addEventListener('keydown', cancel, true);
      if (last) update(last);
      if (release) finish(release);
    }

    return { visualTarget: visualTarget, show: show, hide: hide, refresh: refresh, drag: drag, move: move };
  });
})();
