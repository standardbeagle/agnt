// Dragging a handle: resizing, moving and the readout.
window.__devtool_part('transform/drag', [
  'transform/shared', 'transform/handle-state', 'transform/snap', 'transform/handles',
  'transform/edit-request', 'transform/revert'
], function(
  shared, handleState, snap, handles, editRequest, revert
) {
  'use strict';

  function getStore() { return window.__devtool_override_store; }

  // ── Drag ───────────────────────────────────────────────────────────────────

  // getSelectedElements returns all elements currently selected in Inspect
  // when multiple are selected, or [state.element] for a single selection.
  function getSelectedElements() {
    var se = window.__devtool_style_editor;
    if (se && typeof se.isOpen === 'function' && se.isOpen() && typeof se.getSelection === 'function') {
      var sel = se.getSelection();
      if (sel && sel.length > 0 && sel.indexOf(handleState.state.element) !== -1) {
        return sel;
      }
    }
    return handleState.state.element ? [handleState.state.element] : [];
  }

  // hasContainedElement returns true when any selected element is an ancestor
  // of another selected element.
  function hasContainedElement(elements) {
    for (var i = 0; i < elements.length; i++) {
      for (var j = 0; j < elements.length; j++) {
        if (i === j) continue;
        if (elements[i] && elements[j] && typeof elements[i].contains === 'function' && elements[i].contains(elements[j])) {
          return true;
        }
      }
    }
    return false;
  }

  // Read before the first preview. A second drag scales the previous
  // preview, while the ledger keeps the original authored declaration.
  function dragValue(el, prop, previous, scope) {
    var se = window.__devtool_style_editor;
    if (scope !== 'inline') {
      var preview = se.getScopedValue(el, scope, prop);
      if (preview) return preview;
      var scoped = se.authoredSource(el, prop, '', scope);
      if (scoped && !scoped.base && scoped.value) return scoped.value.trim();
    }
    if (previous && previous[prop]) return previous[prop];
    var inline = el.style.getPropertyValue(prop);
    if (inline) return inline.trim();
    var src = se.authoredSourceFor(el, prop);
    return (src && src.value || (prop === 'transform' ? 'none' : 'auto')).trim();
  }

  function resizeBasis(item, axis) {
    var raw = item.before[axis];
    var match = /^(?:\d*\.)?\d+(px|em|rem|%)$/i.exec(raw);
    if (!match) return { error: axis + ' is ' + raw + ', not a simple length or percentage' };
    var unit = match[1].toLowerCase(), box = item.el, node = box, factor = 1;
    if (unit === '%') {
      node = box.parentElement;
      var parent = node && getComputedStyle(node);
      // In normal block flow the containing block is the parent's content
      // box. Grid areas, positioned descendants and auto heights need more
      // information than a rendered rectangle supplies.
      if (!parent || !/^(block|inline-block|flow-root|flex|inline-flex)$/.test(parent.display) ||
          /^(absolute|fixed)$/.test(getComputedStyle(box).position) ||
          (axis === 'height' && (!node.computedStyleMap || node.computedStyleMap().get('height').unit !== 'px'))) {
        return { error: 'cannot verify the percentage containing block for ' + axis };
      }
      var extra = parent.boxSizing === 'border-box' ? boxExtra(parent, true) : { w: 0, h: 0 };
      factor = /px$/.test(parent[axis]) ? (parseFloat(parent[axis]) - extra[axis === 'width' ? 'w' : 'h']) / 100 : 0;
    } else if (unit !== 'px') {
      if (unit === 'rem') node = box.ownerDocument.documentElement;
      var size = getComputedStyle(node).fontSize;
      factor = /px$/.test(size) ? parseFloat(size) : 0;
    }
    if (!(factor > 0 && isFinite(factor))) return { error: 'cannot measure the ' + unit + ' basis for ' + axis };
    return { node: node, factor: factor, unit: unit };
  }

  function scaledSize(item, axis, extra, primaryPx, targetPx) {
    var oldPx = Math.max(0, item.rect[axis] - extra);
    var newPx = oldPx && primaryPx > 0 ? oldPx * targetPx / primaryPx : oldPx + targetPx - primaryPx;
    newPx = Math.max(0, handleState.MIN_SIZE - extra, newPx);
    var basis = item.bases[axis];
    var value = (basis.unit === 'px' ? Math.round(newPx) : newPx / basis.factor) + basis.unit;
    if (basis.unit !== 'px') item.notes[axis] = axis + ' was ' + item.before[axis] + ', kept as ' + value;
    return value;
  }

  function validateResize(items, store) {
    var excluded = [];
    items.forEach(function(item) {
      Object.keys(item.bases).forEach(function(axis) {
        if (item.error) return;
        var before = item.bases[axis], now = resizeBasis(item, axis);
        if (now.error || before.node !== now.node || before.factor !== now.factor) {
          item.error = axis + ' basis changed during the drag';
        }
      });
      if (!item.error) return;
      if (item.props) revert.restorePreview(item.el, item.el.getAttribute(store.OID_ATTR), item.prevRule, item.props);
      item.props = null;
      excluded.push((item.el.id ? '#' + item.el.id : item.el.tagName.toLowerCase()) + ' — ' + item.error);
    });
    if (excluded.length) editRequest.notify('warning', excluded.join(' · '), 'Excluded from resize');
  }

  // A translate percentage is relative to the translated box. For other
  // lengths the browser's resolved matrix gives the old offset in pixels.
  function moveAxis(raw, delta, size, resolved) {
    if (!delta) return raw;
    var m = /^([+-]?(?:\d*\.)?\d+)(%|rem|em|vw|vh|ch|px)?$/i.exec(raw);
    if (!m) return null;
    var n = Number(m[1]);
    var unit = m[2] || 'px';
    var factor = unit === 'px' ? 1 : unit === '%' ? size / 100 : resolved / n;
    if (!isFinite(factor) || factor <= 0) return null;
    return Number((n + delta / factor).toPrecision(4)) + unit;
  }

  function movedTransform(item, dx, dy) {
    delete item.notes.transform;
    var base = item.before.transform;
    var m = /^translate([xy]?)\(\s*([^,\s]+)(?:,\s*([^\s]+))?\s*\)$/i.exec(base);
    if (m) {
      var vertical = m[1].toLowerCase() === 'y';
      var x = moveAxis(vertical ? '0px' : m[2], dx, item.rect.width, item.matrix[4]);
      var y = moveAxis(vertical ? m[2] : m[3] || '0px', dy, item.rect.height, item.matrix[5]);
      if (x && y) {
        var value = 'translate(' + x + ', ' + y + ')';
        if (/%|rem|em|vw|vh|ch/i.test(base)) item.notes.transform = 'transform was ' + base + ', kept as ' + value;
        return value;
      }
    }
    // Keep compound transforms intact behind a page-coordinate offset.
    var offset = 'translate(' + dx + 'px, ' + dy + 'px)';
    if (base === 'none') return offset;
    item.notes.transform = 'transform was ' + base + ', added ' + offset + ' fixed';
    return offset + ' ' + base;
  }

  function startDrag(ev, def, handleEl) {
    if (!handleState.state.element) return;
    if (!handleState.state.element.isConnected) {
      console.warn('[DevTool] transform: element detached at drag start; aborting');
      handles.hide();
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();

    var selectedEls = getSelectedElements();
    if (selectedEls.length > 1 && hasContainedElement(selectedEls)) {
      editRequest.notify('warning', 'Move or resize the outer element only', 'Cannot resize or move nested elements');
      return;
    }

    var target = handleState.state.element;
    var rect = target.getBoundingClientRect();
    var cs = getComputedStyle(target);
    var st = getStore();
    var items = null;
    if (selectedEls.length > 1) {
      items = [];
      for (var i = 0; i < selectedEls.length; i++) {
        var el = selectedEls[i];
        if (!el || !el.isConnected) continue;
        var box = el;
        var er = box.getBoundingClientRect();
        var ecs = getComputedStyle(box);
        var eoid = el.getAttribute('data-devtool-oid');
        var previous = st && eoid ? st.read(eoid) : null;
        var scope = editRequest.editScope();
        items.push({
          el: el,
          rect: { left: er.left, top: er.top, width: er.width, height: er.height },
          before: def.move ? { transform: dragValue(el, 'transform', previous, scope) } : {
            width: dragValue(el, 'width', previous, scope),
            height: dragValue(el, 'height', previous, scope)
          },
          extra: boxExtra(ecs),
          prevRule: previous,
          matrix: def.move && /^matrix\(/.test(ecs.transform) ? ecs.transform.slice(7, -1).split(',').map(Number) : [],
          notes: {},
          bases: {},
          props: null
        });
        var item = items[items.length - 1];
        if (!def.move) ['width', 'height'].forEach(function(axis) {
          if (!(axis === 'width' ? def.ex : def.ey)) return;
          var basis = item.bases[axis] = resizeBasis(item, axis);
          if (basis.error) item.error = basis.error;
        });
      }
    }

    handleState.state.dragging = {
      def: def,
      startX: ev.clientX,
      startY: ev.clientY,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      before: { width: cs.width, height: cs.height },
      // A content-box element's CSS width/height excludes padding and border:
      // the drag sizes the visible (border) box, so that much comes off the
      // value written and sent.
      extra: boxExtra(cs),
      // The authored width/height the drag replaces (read before any
      // preview rule exists), so the AI edits that rule.
      sources: editRequest.authoredSources(handleState.state.element, ['width', 'height']),
      dimCandidates: snap.collectTokens(),
      guides: snap.collectGuides(target),
      // The preview rule before this drag, for undo.
      prevRule: (function() {
        var o = handleState.state.element.getAttribute('data-devtool-oid');
        return st && o ? st.read(o) : null;
      })(),
      items: items,
      props: null
    };

    try {
      document.dispatchEvent(new CustomEvent('devtool:transform-drag', { detail: { on: true, element: handleState.state.element } }));
    } catch (e) { /* the palette stays where it is */ }
    var editor = window.__devtool_style_editor;
    if (editor && editor.dragStrip && editor.isOpen()) {
      var start = def.move ? 'transform ' + cs.transform :
        [def.ex && 'width ' + cs.width, def.ey && 'height ' + cs.height].filter(Boolean).join(' ');
      handleState.state.dragging.strip = editor.dragStrip(target, start, cancelDrag);
    }
    document.addEventListener('pointercancel', cancelDrag, true);
    try { handleEl.setPointerCapture(ev.pointerId); } catch (e) { /* non-fatal */ }
    shared.capture = { el: handleEl, pointerId: ev.pointerId };
    document.addEventListener('pointermove', onDragMove, true);
    document.addEventListener('pointerup', onDragEnd, true);
  }

  function onDragMove(ev) {
    var d = handleState.state.dragging;
    if (!d) return;
    var props = computeProps(d, ev.clientX - d.startX, ev.clientY - d.startY);
    d.props = props;
    showReadout(d, props);
    var store = getStore();
    try {
      if (d.items && d.items.length > 1) {
        if (d.def.move) {
          var primPrev = prevTranslate(d.prevRule);
          var primNext = prevTranslate(props);
          var moveDx = primNext.x - primPrev.x;
          var moveDy = primNext.y - primPrev.y;
          for (var mi = 0; mi < d.items.length; mi++) {
            var mItem = d.items[mi];
            var mProps = { transform: movedTransform(mItem, moveDx, moveDy) };
            mItem.props = mProps;
            var mOid = store.ensureOID(mItem.el);
            store.upsert(mOid, mProps);
          }
        } else {
          var ex0 = d.extra || { w: 0, h: 0 };
          for (var ri = 0; ri < d.items.length; ri++) {
            var rItem = d.items[ri];
            if (rItem.error) continue;
            var rProps = {};
            if (d.def.ex) rProps.width = scaledSize(rItem, 'width', rItem.extra.w, d.rect.width - ex0.w, parseFloat(props.width));
            if (d.def.ey) rProps.height = scaledSize(rItem, 'height', rItem.extra.h, d.rect.height - ex0.h, parseFloat(props.height));
            rItem.props = rProps;
            var rOid = store.ensureOID(rItem.el);
            store.upsert(rOid, rProps);
          }
        }
      } else {
        var oid = store.ensureOID(handleState.state.element);
        store.upsert(oid, props);
      }
    } catch (e) {
      console.error('[DevTool] transform: override upsert failed', e);
      cancelDrag();
      return;
    }
    if (d.strip) d.strip.update(Object.keys(props).map(function(key) {
      return key + ' ' + (d.before[key] ? d.before[key] + ' → ' : '') + props[key];
    }).join('\n'));
    handles.scheduleReposition();
  }

  function onDragEnd(ev) {
    var d = handleState.state.dragging;
    teardownDragListeners();
    removeReadout();
    try {
      document.dispatchEvent(new CustomEvent('devtool:transform-drag', { detail: { on: false, element: handleState.state.element } }));
    } catch (e) { /* nothing to restore */ }
    if (!d) return;
    handleState.state.dragging = null;

    if (!d.props) return; // no movement → nothing to commit
    if (!handleState.state.element || !handleState.state.element.isConnected) {
      console.warn('[DevTool] transform: element detached before commit; no edit emitted');
      editRequest.notify('error', 'The element left the page before the drag ended, so nothing was sent to your AI.', 'Resize not sent');
      return;
    }
    handles.scheduleReposition();
    // The style editor's box model and the palette's position follow the
    // new size (style-editor.js, palette.js listen for this).
    try {
      document.dispatchEvent(new CustomEvent('devtool:transform-resized', {
        detail: { element: handleState.state.element, props: d.props }
      }));
    } catch (e) {
      console.error('[DevTool] transform: resize notification failed', e);
    }
    // With Inspect open the resize joins its Attach queue, like a style
    // edit: one undo history, one attachment, one message to the AI.
    // Without it (a scripted caller) the resize goes out on release.
    if (d.items && d.items.length > 1) {
      if (!d.def.move) validateResize(d.items, getStore());
      if (!d.items.some(function(item) { return item.props; })) return;
      if (!editRequest.queueMultiEdit(d)) editRequest.notify('error', 'Could not queue the selected elements.', 'Resize not sent');
      return;
    }
    if (!editRequest.queueEdit(d)) editRequest.emitEdit(d);
  }

  function cancelDrag() {
    var d = handleState.state.dragging;
    teardownDragListeners();
    if (d && d.props) {
      (d.items || [{ el: handleState.state.element, prevRule: d.prevRule, props: d.props }]).forEach(function(item) {
        if (item.props) revert.restorePreview(item.el, item.el.getAttribute(getStore().OID_ATTR), item.prevRule, item.props);
      });
      handles.scheduleReposition();
    }
    document.dispatchEvent(new CustomEvent('devtool:transform-drag', { detail: { on: false, element: handleState.state.element } }));
    removeReadout();
    handleState.state.dragging = null;
  }

  // ── Live size readout ─────────────────────────────────────────────────────

  // Keep the snapped border-box size or offset in the strip. Standalone
  // handles without an open editor use the floating readout.
  function showReadout(d, props) {
    if (!handleState.state.container) return;
    var text;
    if (d.def.move) {
      var m = /translate\((-?\d+)px, (-?\d+)px\)/.exec(props.transform || '');
      text = m ? (m[1] + ', ' + m[2]) : '0, 0';
    } else {
      // The visible (border) box, as dragged: the width written for a
      // content-box element leaves out its padding and border.
      var ex0 = d.extra || { w: 0, h: 0 };
      var w = props.width ? Math.round(parseFloat(props.width) + ex0.w) : Math.round(d.rect.width);
      var h = props.height ? Math.round(parseFloat(props.height) + ex0.h) : Math.round(d.rect.height);
      text = w + ' \u00d7 ' + h;
    }
    if (!handleState.state.readout) {
      var r = document.createElement('div');
      r.className = '__devtool-transform-readout';
      r.dataset.transformReadout = 'true';
      r.setAttribute('aria-live', 'polite');
      r.style.cssText = [
        'position: fixed',
        'padding: 2px 6px',
        'border-radius: 4px',
        'background: #1e293b',
        'color: #ffffff',
        'font: 600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        'white-space: nowrap',
        'pointer-events: none'
      ].join(';');
      if (d.strip) {
        r.style.cssText = 'font-weight:600;overflow-wrap:anywhere;overflow:hidden';
        d.strip.node.insertBefore(r, d.strip.node.firstChild);
      } else handleState.state.container.appendChild(r);
      handleState.state.readout = r;
    }
    handleState.state.readout.textContent = text;
    if (d.strip) return;
    // Beside the dragged box: its predicted bottom-right, clamped on screen.
    var tx = 0;
    var ty = 0;
    var t = /translate\((-?\d+)px, (-?\d+)px\)/.exec(props.transform || '');
    if (t) {
      // The translate includes any earlier offset, which d.rect already shows.
      var pv = prevTranslate(d.prevRule);
      tx = +t[1] - pv.x; ty = +t[2] - pv.y;
    }
    var exr = d.extra || { w: 0, h: 0 };
    var w2 = props.width ? parseFloat(props.width) + exr.w : d.rect.width;
    var h2 = props.height ? parseFloat(props.height) + exr.h : d.rect.height;
    var x = d.rect.left + tx + w2 + 8;
    var y = d.rect.top + ty + h2 + 8;
    var rw = handleState.state.readout.offsetWidth || 80;
    var rh = handleState.state.readout.offsetHeight || 20;
    if (x + rw > window.innerWidth - 4) x = Math.max(4, d.rect.left + tx + w2 - rw);
    if (y + rh > window.innerHeight - 4) y = Math.max(4, d.rect.top + ty + h2 - rh - 8);
    handleState.state.readout.style.left = x + 'px';
    handleState.state.readout.style.top = y + 'px';
  }

  function removeReadout() {
    if (handleState.state.readout && handleState.state.readout.parentNode) handleState.state.readout.parentNode.removeChild(handleState.state.readout);
    handleState.state.readout = null;
  }

  function teardownDragListeners() {
    if (handleState.state.dragging && handleState.state.dragging.strip) handleState.state.dragging.strip.end();
    document.removeEventListener('pointercancel', cancelDrag, true);
    document.removeEventListener('pointermove', onDragMove, true);
    document.removeEventListener('pointerup', onDragEnd, true);
    if (shared.capture) {
      try { shared.capture.el.releasePointerCapture(shared.capture.pointerId); } catch (e) { /* pointer may be lost */ }
      shared.capture = null;
    }
  }

  // computeProps turns a raw drag delta into snapped override properties.
  // Resize snaps width/height to token+grid dimension candidates and keeps the
  // opposite edge anchored; move snaps the top-left to sibling/parent edge
  // guides plus the grid. Output is also the design_edit delta payload.
  function computeProps(d, dx, dy) {
    var r = d.rect;
    var props = {};

    // An earlier move or west/north resize left a translate in the preview
    // rule; r already includes it, so new offsets add to it rather than
    // replace it (the element no longer jumps back on a second drag).
    var prev = prevTranslate(d.prevRule);
    if (d.def.move) {
      var left = snap.snapValue(r.left + dx, d.guides.x.concat(snap.gridCandidates(r.left + dx)));
      var top = snap.snapValue(r.top + dy, d.guides.y.concat(snap.gridCandidates(r.top + dy)));
      var tx = prev.x + left - r.left;
      var ty = prev.y + top - r.top;
      if (tx !== 0 || ty !== 0) {
        props.transform = 'translate(' + Math.round(tx) + 'px, ' + Math.round(ty) + 'px)';
      }
      return props;
    }

    var w = r.width;
    var h = r.height;
    var tX = 0;
    var tY = 0;

    if (d.def.ex === 'e') {
      w = Math.max(handleState.MIN_SIZE, snap.snapDim(r.width + dx, d));
    } else if (d.def.ex === 'w') {
      w = Math.max(handleState.MIN_SIZE, snap.snapDim(r.width - dx, d));
      tX = r.width - w; // anchor the right edge
    }

    if (d.def.ey === 's') {
      h = Math.max(handleState.MIN_SIZE, snap.snapDim(r.height + dy, d));
    } else if (d.def.ey === 'n') {
      h = Math.max(handleState.MIN_SIZE, snap.snapDim(r.height - dy, d));
      tY = r.height - h; // anchor the bottom edge
    }

    var ex = d.extra || { w: 0, h: 0 };
    if (d.def.ex) props.width = Math.round(Math.max(0, w - ex.w)) + 'px';
    if (d.def.ey) props.height = Math.round(Math.max(0, h - ex.h)) + 'px';
    if (tX !== 0 || tY !== 0 || prev.x !== 0 || prev.y !== 0) {
      props.transform = 'translate(' + Math.round(prev.x + tX) + 'px, ' + Math.round(prev.y + tY) + 'px)';
    }
    return props;
  }

  function prevTranslate(rule) {
    var m = rule && rule.transform ? /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(rule.transform) : null;
    return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : { x: 0, y: 0 };
  }

  // boxExtra: what a content-box element's border box adds to its CSS
  // width/height (padding + border); zero for border-box.
  function boxExtra(cs, includeBorderBox) {
    if (!cs || !includeBorderBox && cs.boxSizing === 'border-box') return { w: 0, h: 0 };
    var n = function(v) { return parseFloat(v) || 0; };
    // A border with style none takes no room, whatever its width says.
    var b = function(side) {
      return cs['border' + side + 'Style'] === 'none' || cs['border' + side + 'Style'] === 'hidden' ? 0 : n(cs['border' + side + 'Width']);
    };
    return {
      w: n(cs.paddingLeft) + n(cs.paddingRight) + b('Left') + b('Right'),
      h: n(cs.paddingTop) + n(cs.paddingBottom) + b('Top') + b('Bottom')
    };
  }

  return {
    startDrag: startDrag,
    cancelDrag: cancelDrag,
    removeReadout: removeReadout
  };
});
