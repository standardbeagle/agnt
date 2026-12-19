// Transform Handles Module
//
// Direct-manipulation geometry handles for the element currently selected in
// design mode. Renders 8 resize handles (4 corner, 4 edge) plus a move grip
// around the live DOM node, translates pointer drags into geometry deltas,
// snaps them to design tokens / a spacing grid / sibling edges, previews the
// result non-destructively through the override store, and on release emits a
// `design_edit` code-change request to the agent (selector + computed delta).
//
// Building blocks reused by later passes (spacing handles, sibling reorder,
// inline editing): this handle renderer, the override store, and the
// design_edit channel.
(function() {
  'use strict';

  // Getters so dependencies resolve at call time, not parse time.
  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }
  function getStore() { return window.__devtool_override_store; }

  var SNAP_THRESHOLD = 4;   // px; nearest candidate within this wins
  var MIN_SIZE = 8;         // px; floor for resized width/height
  var HANDLE_SIZE = 10;     // px; visual handle square
  // One below tokens.z.panel so geometry handles never cover the palette or
  // style-editor panels (which sit at z.panel).
  var Z_INDEX = window.__devtoolTokens ? window.__devtoolTokens.z.panel - 1 : 2147483643;

  // Handle anchor table. ax/ay are fractional anchor points on the element
  // rect (0 = left/top, 0.5 = center, 1 = right/bottom). ex/ey name which edge
  // a drag moves ('e'/'w' horizontally, 'n'/'s' vertically); absent = fixed.
  var HANDLES = [
    { key: 'nw', ax: 0,   ay: 0,   ex: 'w', ey: 'n', cursor: 'nwse-resize' },
    { key: 'n',  ax: 0.5, ay: 0,            ey: 'n', cursor: 'ns-resize' },
    { key: 'ne', ax: 1,   ay: 0,   ex: 'e', ey: 'n', cursor: 'nesw-resize' },
    { key: 'e',  ax: 1,   ay: 0.5, ex: 'e',          cursor: 'ew-resize' },
    { key: 'se', ax: 1,   ay: 1,   ex: 'e', ey: 's', cursor: 'nwse-resize' },
    { key: 's',  ax: 0.5, ay: 1,            ey: 's', cursor: 'ns-resize' },
    { key: 'sw', ax: 0,   ay: 1,   ex: 'w', ey: 's', cursor: 'nesw-resize' },
    { key: 'w',  ax: 0,   ay: 0.5, ex: 'w',          cursor: 'ew-resize' }
  ];

  var state = {
    element: null,
    selector: null,
    xpath: null,
    container: null,   // overlay mount holding the handles (shadow DOM)
    handles: {},       // key -> handle DOM element
    moveGrip: null,
    readout: null,     // live "W × H" label shown beside the element mid-drag
    rafPending: false,
    dragging: null     // active drag descriptor or null
  };

  // Active pointer capture {el, pointerId}, released on drag teardown so the
  // handle does not retain the pointer after the drag ends.
  var capture = null;

  // ── Snap engine (pure core) ────────────────────────────────────────────────

  // snapValue returns the nearest candidate to raw within threshold, else raw.
  // Pure — the unit of standalone testing.
  function snapValue(raw, candidates, threshold) {
    if (typeof threshold !== 'number') threshold = SNAP_THRESHOLD;
    var best = raw;
    var bestDist = threshold;
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (typeof c !== 'number' || !isFinite(c)) continue;
      var d = Math.abs(raw - c);
      if (d <= bestDist) {
        bestDist = d;
        best = c;
      }
    }
    return best;
  }

  // gridCandidates returns the nearest 4px and 8px multiples around raw. Pure.
  function gridCandidates(raw) {
    return [Math.round(raw / 4) * 4, Math.round(raw / 8) * 8];
  }

  // collectTokens scans :root / html rules for numeric --custom-property values
  // in px or rem and returns them as px numbers. Cross-origin sheets throw on
  // cssRules access — skipped, not fatal.
  function collectTokens() {
    var rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    var out = [];
    // out.names maps a token's px value to its name, so a size that snapped
    // to a token is sent as var(--name).
    out.names = {};
    var sheets = document.styleSheets;
    for (var s = 0; s < sheets.length; s++) {
      var rules;
      try {
        rules = sheets[s].cssRules;
      } catch (e) {
        continue; // cross-origin stylesheet — cannot read
      }
      if (!rules) continue;
      for (var r = 0; r < rules.length; r++) {
        var rule = rules[r];
        if (!rule.style || !rule.selectorText) continue;
        if (rule.selectorText !== ':root' && rule.selectorText !== 'html') continue;
        for (var p = 0; p < rule.style.length; p++) {
          var name = rule.style[p];
          if (name.indexOf('--') !== 0) continue;
          var val = rule.style.getPropertyValue(name).trim();
          var px = toPx(val, rootPx);
          if (px != null) {
            out.push(px);
            // Only a token named for a size is offered for a width/height.
            if (!out.names[px] && /size|width|height|media|w-|h-|container|screen|col|max|min/i.test(name)) out.names[px] = name;
          }
        }
      }
    }
    return out;
  }

  function toPx(val, rootPx) {
    var m = /^(-?[\d.]+)(px|rem)$/.exec(val);
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!isFinite(n)) return null;
    return m[2] === 'rem' ? n * rootPx : n;
  }

  // ── Selection wiring ───────────────────────────────────────────────────────

  function visualTarget(el) {
    var se = window.__devtool_style_editor;
    return se && se.visualTarget ? se.visualTarget(el) : el;
  }

  function onPaletteShow(e) {
    var el = e && e.detail && e.detail.element;
    if (!el) return;
    select(el);
  }

  function select(element) {
    // Detached-element guard — abort, no phantom handles.
    if (!element || !element.isConnected) {
      console.warn('[DevTool] transform: selected element is detached; handles not rendered');
      hide();
      return;
    }
    state.element = element;
    state.selector = safeSelector(element);
    state.xpath = generateXPath(element);
    ensureContainer();
    showHandles();
    scheduleReposition();
  }

  // observeSize keeps the handles on the box when a style edit (padding,
  // font size, a hover preview) changes its size.
  function observeSize(element) {
    if (state.observed === element) return;
    state.observed = element;
    if (state.sizeObserver) { state.sizeObserver.disconnect(); state.sizeObserver = null; }
    if (!element || typeof window.ResizeObserver !== 'function') return;
    state.sizeObserver = new window.ResizeObserver(function() { scheduleReposition(); });
    state.sizeObserver.observe(element);
  }

  function safeSelector(element) {
    try {
      var utils = getUtils();
      if (utils && utils.generateSelector) return utils.generateSelector(element);
    } catch (e) { /* fall through */ }
    return element.tagName ? element.tagName.toLowerCase() : '';
  }

  // ── Overlay rendering ──────────────────────────────────────────────────────

  function getMountRoot() {
    return typeof window.__devtoolGetMountRoot === 'function'
      ? window.__devtoolGetMountRoot()
      : document.documentElement;
  }

  function ensureContainer() {
    if (state.container && state.container.isConnected) return;
    var container = document.createElement('div');
    container.className = '__devtool-transform-handles';
    container.style.cssText = [
      'position: fixed',
      'top: 0',
      'left: 0',
      'width: 0',
      'height: 0',
      'pointer-events: none',
      'z-index: ' + Z_INDEX
    ].join(';');

    // A thin frame around the selection, like a design tool's, under the
    // handles and never in the pointer's way.
    var frame = document.createElement('div');
    frame.dataset.transformFrame = 'true';
    frame.style.cssText = 'position: fixed; box-sizing: border-box; border: 1px solid #2563eb; pointer-events: none; display: none';
    container.appendChild(frame);
    state.frame = frame;

    HANDLES.forEach(function(def) {
      var h = makeHandle(def);
      state.handles[def.key] = h;
      container.appendChild(h);
    });

    state.moveGrip = makeMoveGrip();
    container.appendChild(state.moveGrip);

    var root = getMountRoot();
    root.appendChild(container);
    // Badges can appear inside an existing overlay without resizing the selection.
    if (window.MutationObserver) {
      new MutationObserver(function(records) {
        if (!state.element) return;
        function grid(n) {
          return n.nodeType === 1 && (n.matches(badgeSelector) ||
            n.matches('[data-grid-overlay],[data-grid-place-overlay],[data-grid-areas-overlay]'));
        }
        if (records.some(function(r) {
          return Array.prototype.some.call(r.addedNodes, grid) || Array.prototype.some.call(r.removedNodes, grid);
        })) scheduleReposition();
      }).observe(root, {childList:true, subtree:true});
    }
    state.container = container;
  }

  function makeHandle(def) {
    var h = document.createElement('div');
    h.dataset.transformHandle = def.key;
    h.style.cssText = [
      'position: fixed',
      'width: ' + HANDLE_SIZE + 'px',
      'height: ' + HANDLE_SIZE + 'px',
      'box-sizing: border-box',
      'background: #ffffff',
      'border: 1.5px solid #2563eb',
      'border-radius: 2px',
      'pointer-events: auto',
      'cursor: ' + def.cursor,
      'display: none'
    ].join(';');
    h.addEventListener('pointerdown', function(ev) { startDrag(ev, def, h); });
    return h;
  }

  function makeMoveGrip() {
    var g = document.createElement('div');
    g.dataset.transformHandle = 'move';
    g.title = 'Drag to move';
    g.style.cssText = [
      'position: fixed',
      'width: 18px',
      'height: 18px',
      'box-sizing: border-box',
      'background: #2563eb',
      'border: 2px solid #ffffff',
      'border-radius: 50%',
      'pointer-events: auto',
      'cursor: move',
      'display: none'
    ].join(';');
    g.addEventListener('pointerdown', function(ev) {
      startDrag(ev, { key: 'move', move: true }, g);
    });
    return g;
  }

  function showHandles() {
    var display = state.suppressed === state.element ? 'none' : 'block';
    eachHandle(function(h) { h.style.display = display; });
    if (state.moveGrip) state.moveGrip.style.display = display;
    if (state.frame) state.frame.style.display = 'block';
    reposition();
    watchMoves();
  }

  // watchMoves keeps the handles on the box when the page moves it without
  // a size change (a sibling grows, content loads above): a light check of
  // the box each 200ms while something is selected.
  function watchMoves() {
    if (state.moveTimer) return;
    var last = '';
    state.moveTimer = setInterval(function() {
      if (!state.element) { clearInterval(state.moveTimer); state.moveTimer = null; return; }
      if (state.dragging) return;
      var r = visualTarget(state.element).getBoundingClientRect();
      var key = r.left + ',' + r.top + ',' + r.width + ',' + r.height;
      if (key !== last) { last = key; scheduleReposition(); }
    }, 200);
  }

  function hide() {
    if (state.dragging) cancelDrag();
    removeReadout();
    state.element = null;
    state.selector = null;
    state.xpath = null;
    observeSize(null);
    eachHandle(function(h) { h.style.display = 'none'; });
    if (state.moveGrip) state.moveGrip.style.display = 'none';
    if (state.frame) state.frame.style.display = 'none';
    if (state.moveTimer) { clearInterval(state.moveTimer); state.moveTimer = null; }
  }

  function eachHandle(fn) {
    for (var k in state.handles) {
      if (Object.prototype.hasOwnProperty.call(state.handles, k)) fn(state.handles[k]);
    }
  }

  var badgeSelector = '[data-track-size],[data-grid-place-line],[data-grid-area-label],[data-grid-place-badge],' +
    '[data-grid-overlay-notice],[data-grid-padlock],[data-grid-overlay] [data-grid-place-button],[data-drag-strip]';

  // reposition places every handle on the element's current viewport rect.
  function reposition() {
    if (!state.element) return;
    if (!state.element.isConnected) {
      console.warn('[DevTool] transform: element detached; hiding handles');
      hide();
      return;
    }
    var target = visualTarget(state.element);
    observeSize(target);
    var rect = target.getBoundingClientRect();
    if (state.frame) {
      state.frame.style.left = rect.left + 'px';
      state.frame.style.top = rect.top + 'px';
      state.frame.style.width = rect.width + 'px';
      state.frame.style.height = rect.height + 'px';
    }
    var small = rect.width < 48 || rect.height < 32 || getComputedStyle(target).display === 'list-item';
    var obstacles = Array.prototype.map.call(getMountRoot().querySelectorAll(badgeSelector), function(label) {
      return label.getBoundingClientRect();
    });
    function overlapsBadge(x, y, size) {
      return obstacles.some(function(b) {
        return b.left < x + size && b.right > x && b.top < y + size && b.bottom > y;
      });
    }
    var size = small ? 6 : HANDLE_SIZE;
    HANDLES.forEach(function(def) {
      var h = state.handles[def.key];
      if (!h) return;
      var gap = small ? 4 + size / 2 : 0;
      var x = rect.left + rect.width * def.ax + (2 * def.ax - 1) * gap - size / 2;
      var y = rect.top + rect.height * def.ay + (2 * def.ay - 1) * gap - size / 2;
      h.style.display = state.suppressed === state.element || overlapsBadge(x, y, size) ||
        (small && (def.ax === 0.5 || def.ay === 0.5)) ? 'none' : 'block';
      h.style.width = h.style.height = size + 'px';
      h.style.left = x + 'px';
      h.style.top = y + 'px';
    });
    if (state.moveGrip) {
      var gy = rect.top - 28, mid = rect.left + rect.width / 2;
      var tight = rect.top < 24;
      for (var n = target; !tight && n && n.parentElement; n = n.parentElement) {
        var prev = n.previousElementSibling;
        if (!prev) continue;
        var b = prev.getBoundingClientRect();
        tight = b.bottom <= rect.top && rect.top - b.bottom < 24 && b.left < mid + 9 && b.right > mid - 9;
      }
      if (tight && rect.bottom + 28 <= window.innerHeight) gy = rect.bottom + 10;
      if (obstacles.length) {
        var positions = [gy, rect.top - 50, rect.bottom + 10, rect.bottom + 32, rect.top + 10];
        var clear = positions.some(function(y) {
          if (y < 0 || y + 18 > window.innerHeight || overlapsBadge(mid - 9, y, 18)) return false;
          gy = y;
          return true;
        });
        if (!clear) { state.moveGrip.style.display = 'none'; return; }
      }
      state.moveGrip.style.display = state.suppressed === state.element ? 'none' : 'block';
      state.moveGrip.style.left = (mid - 9) + 'px';
      state.moveGrip.style.top = gy + 'px';
    }
  }

  function scheduleReposition() {
    if (state.rafPending) return;
    state.rafPending = true;
    requestAnimationFrame(function() {
      state.rafPending = false;
      reposition();
    });
  }

  // ── Drag ───────────────────────────────────────────────────────────────────

  // getSelectedElements returns all elements currently selected in Inspect
  // when multiple are selected, or [state.element] for a single selection.
  function getSelectedElements() {
    var se = window.__devtool_style_editor;
    if (se && typeof se.isOpen === 'function' && se.isOpen() && typeof se.getSelection === 'function') {
      var sel = se.getSelection();
      if (sel && sel.length > 0 && sel.indexOf(state.element) !== -1) {
        return sel;
      }
    }
    return state.element ? [state.element] : [];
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
    var unit = match[1].toLowerCase(), box = visualTarget(item.el), node = box, factor = 1;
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
    newPx = Math.max(0, MIN_SIZE - extra, newPx);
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
      if (item.props) restorePreview(item.el, item.el.getAttribute(store.OID_ATTR), item.prevRule, item.props);
      item.props = null;
      excluded.push((item.el.id ? '#' + item.el.id : item.el.tagName.toLowerCase()) + ' — ' + item.error);
    });
    if (excluded.length) notify('warning', excluded.join(' · '), 'Excluded from resize');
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
    if (!state.element) return;
    if (!state.element.isConnected) {
      console.warn('[DevTool] transform: element detached at drag start; aborting');
      hide();
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();

    var selectedEls = getSelectedElements();
    if (selectedEls.length > 1 && hasContainedElement(selectedEls)) {
      notify('warning', 'Move or resize the outer element only', 'Cannot resize or move nested elements');
      return;
    }

    var target = visualTarget(state.element);
    var rect = target.getBoundingClientRect();
    var cs = getComputedStyle(target);
    var st = getStore();
    var items = null;
    if (selectedEls.length > 1) {
      items = [];
      for (var i = 0; i < selectedEls.length; i++) {
        var el = selectedEls[i];
        if (!el || !el.isConnected) continue;
        var box = visualTarget(el);
        var er = box.getBoundingClientRect();
        var ecs = getComputedStyle(box);
        var eoid = el.getAttribute('data-devtool-oid');
        var previous = st && eoid ? st.read(eoid) : null;
        var scope = editScope();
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

    state.dragging = {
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
      sources: authoredSources(state.element, ['width', 'height']),
      dimCandidates: collectTokens(),
      guides: collectGuides(target),
      // The preview rule before this drag, for undo.
      prevRule: (function() {
        var o = state.element.getAttribute('data-devtool-oid');
        return st && o ? st.read(o) : null;
      })(),
      items: items,
      props: null
    };

    try {
      document.dispatchEvent(new CustomEvent('devtool:transform-drag', { detail: { on: true, element: state.element } }));
    } catch (e) { /* the palette stays where it is */ }
    var editor = window.__devtool_style_editor;
    if (editor && editor.dragStrip && editor.isOpen()) {
      var start = def.move ? 'transform ' + cs.transform :
        [def.ex && 'width ' + cs.width, def.ey && 'height ' + cs.height].filter(Boolean).join(' ');
      state.dragging.strip = editor.dragStrip(target, start, cancelDrag);
    }
    document.addEventListener('pointercancel', cancelDrag, true);
    try { handleEl.setPointerCapture(ev.pointerId); } catch (e) { /* non-fatal */ }
    capture = { el: handleEl, pointerId: ev.pointerId };
    document.addEventListener('pointermove', onDragMove, true);
    document.addEventListener('pointerup', onDragEnd, true);
  }

  function onDragMove(ev) {
    var d = state.dragging;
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
        var oid = store.ensureOID(state.element);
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
    scheduleReposition();
  }

  function onDragEnd(ev) {
    var d = state.dragging;
    teardownDragListeners();
    removeReadout();
    try {
      document.dispatchEvent(new CustomEvent('devtool:transform-drag', { detail: { on: false, element: state.element } }));
    } catch (e) { /* nothing to restore */ }
    if (!d) return;
    state.dragging = null;

    if (!d.props) return; // no movement → nothing to commit
    if (!state.element || !state.element.isConnected) {
      console.warn('[DevTool] transform: element detached before commit; no edit emitted');
      notify('error', 'The element left the page before the drag ended, so nothing was sent to your AI.', 'Resize not sent');
      return;
    }
    scheduleReposition();
    // The style editor's box model and the palette's position follow the
    // new size (style-editor.js, palette.js listen for this).
    try {
      document.dispatchEvent(new CustomEvent('devtool:transform-resized', {
        detail: { element: state.element, props: d.props }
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
      if (!queueMultiEdit(d)) notify('error', 'Could not queue the selected elements.', 'Resize not sent');
      return;
    }
    if (!queueEdit(d)) emitEdit(d);
  }

  // queueMultiEdit hands a finished multi-element resize or move drag to the
  // style editor as ONE history step covering every selected element.
  function queueMultiEdit(d) {
    var se = window.__devtool_style_editor;
    if (!se || typeof se.queueMultiResize !== 'function' || typeof se.isOpen !== 'function' || !se.isOpen()) return false;
    var store = getStore();
    var scope = editScope();
    var kind = d.def.move ? 'move' : 'resize';
    var payloadItems = [];
    for (var i = 0; i < d.items.length; i++) {
      var item = d.items[i];
      if (!item || !item.el || !item.el.isConnected || !item.props || Object.keys(item.props).length === 0) continue;
      var oid = item.el.getAttribute(store.OID_ATTR);
      var scopedPrev = null;
      if (scope && scope !== 'inline' && typeof se.scopeResize === 'function') {
        try {
          scopedPrev = se.scopeResize(item.el, item.props) || {};
          store.pop(oid);
          if (item.prevRule && Object.keys(item.prevRule).length) store.upsert(oid, item.prevRule);
        } catch (e) {
          console.error('[DevTool] transform: moving multi-resize into ' + scope + ' failed', e);
          scopedPrev = null;
        }
      }
      payloadItems.push({
        element: item.el,
        oid: oid,
        props: item.props,
        before: item.before,
        prevRule: item.prevRule,
        scopedPrev: scopedPrev,
        tokens: sizeTokens(item.props, d.dimCandidates),
        fixedNotes: item.notes
      });
    }
    var ok = false;
    try {
      ok = se.queueMultiResize({
        kind: kind,
        scope: scope,
        items: payloadItems
      }) !== false;
    } catch (e) {
      console.error('[DevTool] transform: queueing multi-resize failed', e);
      ok = false;
    }
    scheduleReposition();
    return ok;
  }

  // queueEdit hands a finished drag to the style editor's change queue.
  // While the editor edits a state or a width the preview moves from the
  // base override into that scoped rule, as the queued change says.
  // Returns false when no open style editor took it.
  function queueEdit(d) {
    var se = window.__devtool_style_editor;
    if (!se || typeof se.queueResize !== 'function' || typeof se.isOpen !== 'function' || !se.isOpen()) return false;
    var store = getStore();
    var oid = state.element.getAttribute(store.OID_ATTR);
    var scope = editScope();
    var scopedPrev = null;
    if (scope && scope !== 'inline' && typeof se.scopeResize === 'function') {
      try {
        scopedPrev = se.scopeResize(state.element, d.props) || {};
        store.pop(oid);
        if (d.prevRule && Object.keys(d.prevRule).length) store.upsert(oid, d.prevRule);
      } catch (e) {
        console.error('[DevTool] transform: moving the resize into ' + scope + ' failed', e);
        scopedPrev = null;
        scope = 'inline';
      }
    }
    var ok = false;
    try {
      ok = se.queueResize({
        element: state.element,
        oid: oid,
        kind: d.def.move ? 'move' : 'resize',
        props: d.props,
        before: d.before,
        prevRule: d.prevRule,
        scope: scope,
        scopedPrev: scopedPrev,
        tokens: sizeTokens(d.props, d.dimCandidates)
      }) !== false;
    } catch (e) {
      console.error('[DevTool] transform: queueing the resize failed', e);
      ok = false;
    }
    scheduleReposition();
    return ok;
  }

  function cancelDrag() {
    var d = state.dragging;
    teardownDragListeners();
    if (d && d.props) {
      (d.items || [{ el: state.element, prevRule: d.prevRule, props: d.props }]).forEach(function(item) {
        if (item.props) restorePreview(item.el, item.el.getAttribute(getStore().OID_ATTR), item.prevRule, item.props);
      });
      scheduleReposition();
    }
    document.dispatchEvent(new CustomEvent('devtool:transform-drag', { detail: { on: false, element: state.element } }));
    removeReadout();
    state.dragging = null;
  }

  // ── Live size readout ─────────────────────────────────────────────────────

  // Keep the snapped border-box size or offset in the strip. Standalone
  // handles without an open editor use the floating readout.
  function showReadout(d, props) {
    if (!state.container) return;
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
    if (!state.readout) {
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
      } else state.container.appendChild(r);
      state.readout = r;
    }
    state.readout.textContent = text;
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
    var rw = state.readout.offsetWidth || 80;
    var rh = state.readout.offsetHeight || 20;
    if (x + rw > window.innerWidth - 4) x = Math.max(4, d.rect.left + tx + w2 - rw);
    if (y + rh > window.innerHeight - 4) y = Math.max(4, d.rect.top + ty + h2 - rh - 8);
    state.readout.style.left = x + 'px';
    state.readout.style.top = y + 'px';
  }

  function removeReadout() {
    if (state.readout && state.readout.parentNode) state.readout.parentNode.removeChild(state.readout);
    state.readout = null;
  }

  function teardownDragListeners() {
    if (state.dragging && state.dragging.strip) state.dragging.strip.end();
    document.removeEventListener('pointercancel', cancelDrag, true);
    document.removeEventListener('pointermove', onDragMove, true);
    document.removeEventListener('pointerup', onDragEnd, true);
    if (capture) {
      try { capture.el.releasePointerCapture(capture.pointerId); } catch (e) { /* pointer may be lost */ }
      capture = null;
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
      var left = snapValue(r.left + dx, d.guides.x.concat(gridCandidates(r.left + dx)));
      var top = snapValue(r.top + dy, d.guides.y.concat(gridCandidates(r.top + dy)));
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
      w = Math.max(MIN_SIZE, snapDim(r.width + dx, d));
    } else if (d.def.ex === 'w') {
      w = Math.max(MIN_SIZE, snapDim(r.width - dx, d));
      tX = r.width - w; // anchor the right edge
    }

    if (d.def.ey === 's') {
      h = Math.max(MIN_SIZE, snapDim(r.height + dy, d));
    } else if (d.def.ey === 'n') {
      h = Math.max(MIN_SIZE, snapDim(r.height - dy, d));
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

  function snapDim(raw, d) {
    return snapValue(raw, d.dimCandidates.concat(gridCandidates(raw)));
  }

  // collectGuides gathers sibling + parent box edges as snap targets, split
  // into vertical guides (x: left/right coords) and horizontal (y: top/bottom).
  function collectGuides(element) {
    var x = [];
    var y = [];
    var parent = element.parentElement;
    if (parent) {
      var pr = parent.getBoundingClientRect();
      x.push(pr.left, pr.right);
      y.push(pr.top, pr.bottom);
      var sibs = parent.children;
      for (var i = 0; i < sibs.length; i++) {
        if (sibs[i] === element || sibs[i].hasAttribute('data-devtool-move-source')) continue;
        var sr = sibs[i].getBoundingClientRect();
        x.push(sr.left, sr.right);
        y.push(sr.top, sr.bottom);
      }
    }
    return { x: x, y: y };
  }

  // ── Emit ───────────────────────────────────────────────────────────────────

  function emitEdit(d) {
    var core = getCore();
    if (!core || !core.send) {
      console.warn('[DevTool] transform: core unavailable; design_edit not sent');
      notify('error', 'agnt is not loaded on this page, so the new size was not sent to your AI.', 'Resize not sent');
      return;
    }
    var store = getStore();
    var oid = state.element.getAttribute(store.OID_ATTR);
    var deltas = store.read(oid) || d.props;
    var cs = getComputedStyle(visualTarget(state.element));
    var clientId = newClientId();
    var label = describeEdit(state.selector, cs);

    // While the style editor edits a state or a width, the resize belongs
    // there: its preview moves from the base override into that scoped rule.
    var scope = editScope();
    var se = window.__devtool_style_editor;
    if (scope && scope !== 'inline' && se && typeof se.scopeResize === 'function') {
      try { se.scopeResize(state.element, d.props); store.pop(oid); if (d.prevRule) store.upsert(oid, d.prevRule); } catch (e) { /* keep the base preview */ }
    }
    var sent = core.send('design_edit', {
      client_id: clientId,
      selector: state.selector,
      xpath: state.xpath,
      oid: oid,
      deltas: deltas,
      computedBefore: d.before,
      computedAfter: { width: cs.width, height: cs.height, boxSizing: cs.boxSizing },
      sources: d.sources,
      tokens: sizeTokens(deltas, d.dimCandidates),
      scope: scope,
      metadata: buildMetadata(state.element)
    });
    if (!sent) {
      notify('error', 'agnt is not connected to the proxy, so ' + label + ' was not sent to your AI. Drag again once it reconnects.', 'Resize not sent');
      return;
    }
    awaitAck(clientId, label);
    // Tell the other surfaces a resize went out, so the style editor's undo
    // history can take it back (and tell the AI).
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'transform', kind: 'resize', element: state.element, oid: oid,
          prevRule: d.prevRule, before: d.before, props: d.props }
      }));
    } catch (e) { /* no CustomEvent: no undo for this resize */ }
  }

  // revert takes a sent resize back: the preview returns to its rule before
  // the drag, and the AI gets a design_edit marked revert with the earlier
  // size, so the source goes back too.
  function revert(element, oid, prevRule, before, props) {
    var store = getStore();
    var core = getCore();
    if (!store || !element || !oid) return false;
    store.pop(oid);
    if (prevRule && Object.keys(prevRule).length) store.upsert(oid, prevRule);
    var deltas = {};
    for (var k in (props || {})) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
      deltas[k] = prevRule && prevRule[k] ? prevRule[k] : (before && before[k] ? before[k] : (k === 'transform' ? 'none' : ''));
    }
    scheduleReposition();
    if (!core || !core.send) return true;
    var cs = getComputedStyle(visualTarget(element));
    var clientId = newClientId();
    var sel = safeSelector(element);
    var sent = core.send('design_edit', {
      client_id: clientId,
      selector: sel,
      xpath: generateXPath(element),
      oid: oid,
      deltas: deltas,
      computedBefore: { width: cs.width, height: cs.height },
      computedAfter: before || {},
      revert: true,
      scope: editScope(),
      metadata: buildMetadata(element)
    });
    if (sent) awaitAck(clientId, 'the undo of the resize');
    else notify('error', 'agnt is not connected to the proxy, so the undo was not sent to your AI.', 'Undo not sent');
    return true;
  }

  // restorePreview puts the base preview rule back to what it was before a
  // queued (not yet attached) resize, without telling the AI: nothing was
  // sent. With props, only those properties go back (a row's reset).
  function restorePreview(element, oid, prevRule, props) {
    var store = getStore();
    if (!store || !element || !oid) return false;
    var now = store.read(oid) || {};
    var next = {};
    var k;
    for (k in now) if (Object.prototype.hasOwnProperty.call(now, k)) next[k] = now[k];
    var keys = props ? Object.keys(props) : Object.keys(now);
    if (!props && prevRule) {
      for (k in prevRule) if (Object.prototype.hasOwnProperty.call(prevRule, k) && keys.indexOf(k) < 0) keys.push(k);
    }
    for (var i = 0; i < keys.length; i++) {
      k = keys[i];
      if (prevRule && prevRule[k]) next[k] = prevRule[k];
      else delete next[k];
    }
    store.pop(oid);
    if (Object.keys(next).length) store.upsert(oid, next);
    if (element === state.element) scheduleReposition();
    return true;
  }

  // ── Delivery outcome ───────────────────────────────────────────────────────
  //
  // The proxy answers every design_edit with a panel_ack keyed by client_id:
  // delivered (your AI session took it), logged (no AI session attached; the
  // edit is in agnt's proxy log, where a channel-mode or watching AI reads
  // it) or failed. Each outcome is a toast, so a release never vanishes. No
  // ack in ACK_TIMEOUT_MS says so too.
  var ACK_TIMEOUT_MS = 8000;
  var pendingAcks = {};
  var ackSeq = 0;
  var ackListening = false;

  function newClientId() {
    ackSeq++;
    return 'resize-' + Date.now().toString(36) + '-' + ackSeq + '-' + Math.random().toString(36).slice(2, 6);
  }

  function describeEdit(selector, cs) {
    return (selector || 'the element') + ' at ' + Math.round(parseFloat(cs.width) || 0) + ' \u00d7 ' +
      Math.round(parseFloat(cs.height) || 0);
  }

  function awaitAck(clientId, label) {
    listenForAcks();
    pendingAcks[clientId] = {
      label: label,
      timer: setTimeout(function() {
        if (!pendingAcks[clientId]) return;
        delete pendingAcks[clientId];
        notify('warning', 'agnt did not confirm ' + label + '; it may not have reached your AI.', 'Resize unconfirmed');
      }, ACK_TIMEOUT_MS)
    };
  }

  function listenForAcks() {
    if (ackListening) return;
    var core = getCore();
    if (!core || typeof core.onMessage !== 'function') return;
    ackListening = core.onMessage(onAck) !== false;
  }

  function onAck(message) {
    if (!message || message.type !== 'panel_ack' || typeof message.client_id !== 'string') return;
    var p = pendingAcks[message.client_id];
    if (!p) return;
    delete pendingAcks[message.client_id];
    clearTimeout(p.timer);
    if (message.status === 'delivered') {
      notify('success', 'Your AI has ' + p.label + ' and will write it into the source.', 'Sent to your AI');
    } else if (message.status === 'logged') {
      notify('warning', 'No AI session is attached, so nobody took ' + p.label + ' live. It is saved in agnt\u2019s proxy log; start your AI with agnt run to get resizes straight away.', 'Saved, no AI session');
    } else {
      notify('error', p.label + ' was not sent: ' + (message.error || 'your AI session did not accept it') + '.', 'Resize not sent');
    }
  }

  // notify shows the outcome as a toast; without the toast module it falls
  // back to the console so the outcome is still recorded somewhere visible.
  function notify(kind, message, title) {
    var t = window.__devtool_toast;
    if (t && typeof t[kind] === 'function') {
      try { t[kind](message, title); return; } catch (e) { /* fall through to console */ }
    }
    (kind === 'error' ? console.error : console.warn)('[DevTool] transform: ' + title + ': ' + message);
  }

  // sizeTokens names the token each sent width/height equals.
  function sizeTokens(deltas, candidates) {
    var out = {};
    var names = candidates && candidates.names;
    if (!names || !deltas) return out;
    ['width', 'height'].forEach(function(p) {
      var v = deltas[p];
      if (!v || !/px$/.test(v)) return;
      var n = names[parseFloat(v)];
      if (n) out[p] = n;
    });
    return out;
  }

  // editScope: the style editor's Edit menu ("inline" for the base style),
  // so a resize made while editing a state or a width says so.
  function editScope() {
    var se = window.__devtool_style_editor;
    try { return se && typeof se.editScopeLabel === 'function' ? se.editScopeLabel() : 'inline'; } catch (e) { return 'inline'; }
  }

  // authoredSources asks the style editor where each property is authored
  // ({prop: {selector, sheet, media, value, important}}); {} without it.
  function authoredSources(element, props) {
    var out = {};
    var se = window.__devtool_style_editor;
    if (!se || typeof se.authoredSource !== 'function') return out;
    for (var i = 0; i < props.length; i++) {
      try {
        // authoredSourceFor sees through inline values agnt itself wrote.
        var src = typeof se.authoredSourceFor === 'function' ? se.authoredSourceFor(element, props[i])
          : se.authoredSource(element, props[i], element.style.getPropertyValue(props[i]));
        if (src && src.selector) out[props[i]] = src;
      } catch (e) {
        // A source we cannot resolve is left out; the computed delta still goes.
      }
    }
    return out;
  }

  function buildMetadata(element) {
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || null,
      classes: Array.prototype.slice.call(element.classList),
      attributes: captureAttributes(element),
      text: (element.textContent || '').trim().substring(0, 100),
      rect: { width: visualTarget(element).offsetWidth, height: visualTarget(element).offsetHeight }
    };
  }

  function captureAttributes(element) {
    var attrs = {};
    var list = element.attributes;
    for (var i = 0; i < list.length; i++) {
      attrs[list[i].name] = list[i].value;
    }
    return attrs;
  }

  // generateXPath mirrors design.js so payloads from either path are
  // interchangeable for the agent.
  function generateXPath(element) {
    if (element.id) return '//*[@id="' + element.id + '"]';
    var path = '';
    var node = element;
    while (node && node.nodeType === 1) {
      var index = 0;
      var sibling = node.previousSibling;
      while (sibling) {
        if (sibling.nodeType === 1 && sibling.nodeName === node.nodeName) index++;
        sibling = sibling.previousSibling;
      }
      var tag = node.nodeName.toLowerCase();
      var idx = index > 0 ? '[' + (index + 1) + ']' : '';
      path = '/' + tag + idx + path;
      node = node.parentNode;
    }
    return path;
  }

  // ── Global listeners + API ──────────────────────────────────────────────────

  document.addEventListener('devtool:palette-show', onPaletteShow);
  document.addEventListener('devtool:selection-change', function(e) {
    var primary = e && e.detail && e.detail.primary;
    if (!primary) hide();
    else if (primary !== state.element) select(primary);
    else scheduleReposition();
  });
  // Deselect from either surface (palette Escape / press on the page /
  // delete, or the style editor closing) takes the handles away with it.
  document.addEventListener('devtool:design-state', function(e) {
    if (e && e.detail && e.detail.kind === 'deselect') hide();
    // An edit from the panel or palette can move or resize the box.
    else if (e && e.detail && e.detail.kind === 'edit') scheduleReposition();
  });
  window.addEventListener('scroll', scheduleReposition, true);
  window.addEventListener('resize', scheduleReposition);

  window.__devtool_transform = {
    select: select,
    suppressHandles: function(element) {
      state.suppressed = element;
      if (state.element) showHandles();
    },
    hide: hide,
    revert: revert,
    restorePreview: restorePreview,
    // isVisible: handles are on screen for an element.
    isVisible: function() { return !!state.element && state.suppressed !== state.element; },
    // Pure snap helpers exposed for standalone unit testing.
    snapValue: snapValue,
    gridCandidates: gridCandidates
  };
})();
