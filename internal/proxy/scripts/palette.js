// Mini Floating Context Palette
// Compact, context-aware floating palette that appears adjacent to the
// selected element. Shows controls relevant to the element type (text /
// image / button / block) and mutates live styles via window.__devtool
// primitives. Additive to the inspect panel — never replaces it.
//
// Selection feed: listens for a 'devtool:palette-show' CustomEvent on
// document. style-editor.js (Inspect) dispatches it on every selection path
// (open, pick, Re-select) so the palette is decoupled from the editor. The palette
// can also be invoked directly via window.__devtool_palette.show(el).
//
// Sizing: max ~240px wide, single row of icons + scrubbers. Positioned
// 8px to the right of the element's bbox; falls back to below when there
// is no horizontal room. Auto-repositions on scroll/resize. Draggable.
// Dismiss with Escape or click outside; re-shows on next selection.

(function() {
  'use strict';

  // The host page, read only through window.__devtool_page (page-dom.js):
  // the host app's document via __devtool_context, light DOM, agnt's own
  // injection excluded. See TestAuditorsReadThePageThroughPageDom.
  var pageDom = window.__devtool_page;

  // PALETTE_WIDTH must match the inline width set in show() — used by the
  // positioning math (rect.right + GAP + PALETTE_WIDTH > viewport check)
  // and by the drag clamp. Keep in sync with paletteEl.style.width below.
  var PALETTE_WIDTH = 240;
  var PALETTE_HEIGHT_GUESS = 44; // single row; refined after mount via offsetHeight
  var GAP = 8;

  // Shared theme (light/dark) from ui-tokens.js; fallback literals only for
  // the defensive "ui-tokens failed to load" case.
  var paletteTheme = window.__devtoolTokens ? window.__devtoolTokens.theme() : {
    primary: '#6366f1',
    surface: '#ffffff',
    border: '#e2e8f0',
    text: '#1e293b',
    textMuted: '#64748b',
    textInverse: '#ffffff',
    error: '#ef4444'
  };

  // State
  var state = {
    paletteEl: null,
    selectedElement: null,
    selectedElements: [],
    elementType: null,
    dragging: false,
    dragOffsetX: 0,
    dragOffsetY: 0,
    userMoved: false,        // true once the user has dragged; suppresses auto-reposition
    userPos: null,           // {x,y} after drag
    repositionPending: false,
    escapeHandler: null,
    outsideClickHandler: null,
    scrollResizeHandler: null,
    selectionListener: null
  };

  // ---------------------------------------------------------------------------
  // Element classification
  //
  // classifyElement returns one of: 'text' | 'image' | 'button' | 'block'.
  // Order matters — image and button are checked before the text/heading
  // tag set so that <button>Hello</button> classifies as 'button' (not
  // 'text'), and <img alt="..."> classifies as 'image'.
  // ---------------------------------------------------------------------------
  function looksLikeButton(el) {
    var cs;
    try { cs = el.ownerDocument.defaultView.getComputedStyle(el); } catch (e) { return false; }
    if (!cs || cs.display === 'inline' || cs.display === 'none') return false;
    var filled = colorToHex(cs.backgroundColor) !== '';
    var bordered = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
    var padded = parseFloat(cs.paddingTop) > 0 || parseFloat(cs.paddingLeft) > 0;
    return filled || bordered || padded;
  }

  function classifyElement(el) {
    if (!el || !el.tagName) return 'block';
    var tag = el.tagName.toLowerCase();

    // image: <img>, <picture>, <svg>
    if (tag === 'img' || tag === 'picture' || tag === 'svg') {
      return 'image';
    }

    // button/input: form controls
    if (tag === 'button' || tag === 'input' || tag === 'select' ||
        tag === 'textarea' || (el.getAttribute && el.getAttribute('role') === 'button')) {
      return 'button';
    }

    // A link drawn as a button (a CTA): it has a box of its own and a fill,
    // a border or padding. It gets the button bank (padding, radius, colours),
    // not the text one.
    if (tag === 'a' && looksLikeButton(el)) {
      return 'button';
    }

    // text/heading: leaf-ish elements with text content
    var textTags = {
      h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
      p: 1, span: 1, a: 1, label: 1, li: 1,
      strong: 1, em: 1, small: 1, blockquote: 1,
      figcaption: 1, caption: 1, dt: 1, dd: 1
    };
    if (textTags[tag]) {
      return 'text';
    }

    // block: <div>, <section>, etc.
    return 'block';
  }

  // controlsForType returns the bank of control descriptors for a given
  // element type. Each control descriptor is rendered by buildControl().
  // The 'any' suffix bank (opacity / display / quick-delete) is appended
  // to every type — task spec calls these out as universal.
  //
  // Returning a fresh array per call lets tests assert on the exact shape
  // without mutating shared state.
  function controlsForType(type) {
    var base;
    switch (type) {
      case 'text':
        base = [
          { id: 'font-size', label: 'size', kind: 'scrubber', prop: 'fontSize', unit: 'px', min: 8, max: 96, step: 1 },
          { id: 'font-weight-bold', label: 'B', kind: 'toggle', prop: 'fontWeight', onValue: 'bold', offValue: 'normal' },
          { id: 'font-style-italic', label: 'I', kind: 'toggle', prop: 'fontStyle', onValue: 'italic', offValue: 'normal' },
          { id: 'color', label: 'text', kind: 'swatch', prop: 'color' },
          { id: 'line-height', label: 'line', kind: 'scrubber', prop: 'lineHeight', unit: '', min: 0.8, max: 3, step: 0.1 },
          { id: 'text-align', label: 'align', kind: 'select', prop: 'textAlign', options: ['start', 'left', 'center', 'right', 'justify'] }
        ];
        break;
      case 'image':
        base = [
          { id: 'object-fit', label: 'fit', kind: 'select', prop: 'objectFit', options: ['fill', 'contain', 'cover', 'none', 'scale-down'] }
        ];
        break;
      case 'button':
        base = [
          { id: 'padding', label: 'pad', kind: 'scrubber', prop: 'padding', unit: 'px', min: 0, max: 64, step: 1 },
          { id: 'border-radius', label: 'radius', kind: 'scrubber', prop: 'borderRadius', unit: 'px', min: 0, max: 32, step: 1 },
          { id: 'background-color', label: 'fill', kind: 'swatch', prop: 'backgroundColor' },
          { id: 'color', label: 'text', kind: 'swatch', prop: 'color' }
        ];
        break;
      case 'block':
      default:
        base = [
          { id: 'padding', label: 'pad', kind: 'scrubber', prop: 'padding', unit: 'px', min: 0, max: 64, step: 1 },
          { id: 'background-color', label: 'fill', kind: 'swatch', prop: 'backgroundColor' }
        ];
        break;
    }

    // Universal controls — appended to every type
    base.push({ id: 'opacity', label: 'opacity', kind: 'scrubber', prop: 'opacity', unit: '', min: 0, max: 1, step: 0.05 });
    base.push({ id: 'display', label: 'display', kind: 'select', prop: 'display', options: ['block', 'inline', 'inline-block', 'flex', 'grid', 'none'] });
    base.push({ id: 'delete', label: 'x', kind: 'action', action: 'delete' });

    return base;
  }

  // ---------------------------------------------------------------------------
  // Positioning
  //
  // computePosition returns {x,y} for the palette top-left given the
  // selected element's bounding rect. Default placement: 8px to the right
  // of the rect. Falls back to below when right-of would overflow the
  // viewport. Always clamps to viewport bounds so the palette never
  // disappears off-screen on narrow viewports.
  // ---------------------------------------------------------------------------
  function computePosition(rect, viewportW, viewportH, paletteH) {
    var w = PALETTE_WIDTH;
    var h = paletteH || PALETTE_HEIGHT_GUESS;

    // Try right side: 8px gap from element right edge.
    var x = rect.right + GAP;
    var y = rect.top;

    if (x + w > viewportW) {
      // No horizontal room — fall back to below the element.
      x = rect.left;
      y = rect.bottom + GAP;

      // If still no room below either, place above. This is the rare
      // viewport-bottom + viewport-right corner case.
      if (y + h > viewportH) {
        y = Math.max(0, rect.top - h - GAP);
      }
    }

    // Final clamp to viewport bounds.
    x = Math.max(0, Math.min(x, viewportW - w));
    y = Math.max(0, Math.min(y, viewportH - h));

    return { x: x, y: y };
  }

  // computeMultiPosition places the palette outside the union of all selected
  // elements' rects (preferring below the union, then above, then to the side,
  // kept inside the viewport). If no position avoids every selected rect,
  // places the palette at the viewport edge farthest from the union.
  function computeMultiPosition(rects, viewportW, viewportH, paletteH, extraObstacles) {
    var w = PALETTE_WIDTH;
    var h = paletteH || PALETTE_HEIGHT_GUESS;
    var vw = viewportW || window.innerWidth;
    var vh = viewportH || window.innerHeight;
    var maxX = Math.max(0, vw - w);
    var maxY = Math.max(0, vh - h);

    if (!rects || rects.length === 0) return { x: 0, y: 0 };
    if (rects.length === 1) return computePosition(rects[0], vw, vh, h);

    var uLeft = rects[0].left;
    var uTop = rects[0].top;
    var uRight = rects[0].right;
    var uBottom = rects[0].bottom;
    for (var i = 1; i < rects.length; i++) {
      if (rects[i].left < uLeft) uLeft = rects[i].left;
      if (rects[i].top < uTop) uTop = rects[i].top;
      if (rects[i].right > uRight) uRight = rects[i].right;
      if (rects[i].bottom > uBottom) uBottom = rects[i].bottom;
    }
    var union = { left: uLeft, top: uTop, right: uRight, bottom: uBottom };
    var extra = Array.isArray(extraObstacles) ? extraObstacles : [];

    function fit(c) {
      return {
        x: Math.max(0, Math.min(c.x, maxX)),
        y: Math.max(0, Math.min(c.y, maxY))
      };
    }

    function overlaps(c, o) {
      return c.x < o.right && c.x + w > o.left && c.y < o.bottom && c.y + h > o.top;
    }

    function clearsList(c, list) {
      for (var k = 0; k < list.length; k++) {
        if (overlaps(c, list[k])) return false;
      }
      return true;
    }

    var midX = union.left + (union.right - union.left - w) / 2;
    var candidates = [
      // Below the union
      { x: union.left, y: union.bottom + GAP },
      { x: union.right - w, y: union.bottom + GAP },
      { x: midX, y: union.bottom + GAP },
      // Above the union
      { x: union.left, y: union.top - h - GAP },
      { x: union.right - w, y: union.top - h - GAP },
      { x: midX, y: union.top - h - GAP },
      // To the side of the union (right, then left)
      { x: union.right + GAP, y: union.top },
      { x: union.right + GAP, y: union.bottom - h },
      { x: union.left - w - GAP, y: union.top },
      { x: union.left - w - GAP, y: union.bottom - h }
    ];

    // Pass 1: outside union and clear of extra obstacles (e.g. style panel).
    var ci, cand;
    if (extra.length > 0) {
      for (ci = 0; ci < candidates.length; ci++) {
        cand = fit(candidates[ci]);
        if (!overlaps(cand, union) && clearsList(cand, extra)) return cand;
      }
    }

    // Pass 2: outside union (even if adjacent to style panel).
    for (ci = 0; ci < candidates.length; ci++) {
      cand = fit(candidates[ci]);
      if (!overlaps(cand, union)) return cand;
    }

    // Pass 3: try positions (including viewport edges/corners) that still avoid every selected rect.
    var fallbackCandidates = candidates.concat([
      { x: 0, y: maxY },
      { x: maxX, y: maxY },
      { x: 0, y: 0 },
      { x: maxX, y: 0 }
    ]);
    if (extra.length > 0) {
      for (ci = 0; ci < fallbackCandidates.length; ci++) {
        cand = fit(fallbackCandidates[ci]);
        if (clearsList(cand, rects) && clearsList(cand, extra)) return cand;
      }
    }
    for (ci = 0; ci < fallbackCandidates.length; ci++) {
      cand = fit(fallbackCandidates[ci]);
      if (clearsList(cand, rects)) return cand;
    }

    // Pass 4: no position avoids every selected rect — place at the viewport edge
    // farthest from the union (largest clearance; tie-break: bottom, top, right, left).
    var edges = [
      { dist: vh - union.bottom, pos: fit({ x: union.left, y: maxY }) },
      { dist: union.top, pos: fit({ x: union.left, y: 0 }) },
      { dist: vw - union.right, pos: fit({ x: maxX, y: union.top }) },
      { dist: union.left, pos: fit({ x: 0, y: union.top }) }
    ];
    var best = edges[0];
    for (var ei = 1; ei < edges.length; ei++) {
      if (edges[ei].dist > best.dist) best = edges[ei];
    }
    return best.pos;
  }

  function visualTarget(el) {
    var se = window.__devtool_style_editor;
    return se && se.visualTarget ? se.visualTarget(el) : el;
  }

  function getSelectedElements() {
    var se = window.__devtool_style_editor;
    if (se && typeof se.isOpen === 'function' && se.isOpen() && typeof se.getSelection === 'function') {
      var sel = se.getSelection();
      if (sel && sel.length > 0 && (!state.selectedElement || sel.indexOf(state.selectedElement) !== -1)) {
        return sel;
      }
    }
    if (state.selectedElements && state.selectedElements.length > 1) {
      return state.selectedElements;
    }
    return state.selectedElement ? [state.selectedElement] : [];
  }

  // ---------------------------------------------------------------------------
  // Shared design-state sync
  //
  // The palette and the full inspect panel (style-editor.js) share a single
  // logical selection + style-edit stream. Both surfaces dispatch the
  // 'devtool:design-state' CustomEvent on document on every mutation, and
  // both subscribe so changes in one surface mirror to the other within the
  // same render tick. Loop guard: each side tags detail.source ('palette'
  // or 'panel') and ignores events it emitted itself.
  //
  // Event detail shape:
  //   { source: 'palette'|'panel',
  //     kind:   'edit'|'deselect',
  //     selector?: string,                // best-effort element identifier
  //     change?: { property, value } }    // edit payload
  //
  // The palette also owns the cross-surface undo stack: Ctrl+Z (Cmd+Z on
  // macOS) pops the most recent edit and dispatches a revert as a normal
  // edit event so the panel reflects the rollback too.
  // ---------------------------------------------------------------------------
  // Wire-protocol literals (event name 'devtool:design-state' and source
  // tag 'palette') are kept inline at dispatch/subscribe sites for
  // grep-discoverability. Changing either requires a coordinated edit to
  // style-editor.js, which uses 'panel' as its source tag.

  // undoStack entries: { property, prevValue, element }. Cleared on hide()
  // because undoing an edit on a no-longer-selected element would silently
  // mutate page state the user can no longer see.
  var undoStack = [];

  // applyingRemote suppresses outbound dispatches while we apply an event
  // received from the other surface. Without this guard, applyStyle's
  // dispatch would echo back to the panel even though the panel originated
  // the change. The guard works alongside the source-tag filter — both are
  // needed because React-style controlled inputs can fire input events on
  // programmatic value changes.
  var applyingRemote = false;

  function dispatchDesignState(detail) {
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', { detail: detail }));
    } catch (e) {
      // CustomEvent constructor unsupported in some legacy IE — degrade silently.
    }
  }

  // CSS property name conversion. The palette uses camelCase identifiers
  // (descriptor.prop = 'fontSize') because element.style[prop] accepts both
  // forms. The full inspect panel iterates getComputedStyle() which yields
  // kebab-case ('font-size'). The shared design-state event speaks
  // kebab-case (CSS standard) so both surfaces can match by string equality.
  function camelToKebab(name) {
    return name.replace(/[A-Z]/g, function(ch) { return '-' + ch.toLowerCase(); });
  }
  function kebabToCamel(name) {
    return name.replace(/-([a-z])/g, function(_, ch) { return ch.toUpperCase(); });
  }

  // currentSelector returns a best-effort identifier for the selected
  // element. We use generateSelector when utils is loaded; otherwise we
  // fall back to tag name. The selector is informational — both surfaces
  // already hold a direct element reference for matching.
  function currentSelector() {
    if (!state.selectedElement) return null;
    var utils = window.__devtool_utils;
    if (utils && typeof utils.generateSelector === 'function') {
      try {
        return utils.generateSelector(state.selectedElement);
      } catch (e) { /* fall through */ }
    }
    return state.selectedElement.tagName ? state.selectedElement.tagName.toLowerCase() : null;
  }

  // ---------------------------------------------------------------------------
  // Mutation primitives
  //
  // applyStyle writes one CSS property on the selected element. Centralising
  // the write keeps the wiring testable (single seam for verification) and
  // is the load-bearing seam for the cross-surface sync (every user-driven
  // change goes through here, so the dispatch is guaranteed to fire).
  // ---------------------------------------------------------------------------
  function applyStyle(prop, value) {
    if (!state.selectedElement) return;
    var prevValue = state.selectedElement.style[prop] || '';
    var before = computedValue(state.selectedElement, prop);
    try {
      state.selectedElement.style[prop] = value;
    } catch (e) {
      // Some properties throw on invalid values — swallow so the palette
      // never breaks the page. console.error is enough; this is dev tooling.
      console.error('[Palette] applyStyle failed', prop, value, e);
      return;
    }
    // The element may have grown or moved: keep the palette clear of it.
    scheduleReposition();
    if (!applyingRemote) {
      // Capture undo state before broadcast so a Ctrl+Z handler running
      // synchronously after dispatch sees the new top-of-stack entry.
      // Undo entries store the camelCase prop because the restore path
      // writes via element.style[prop] (same path as applyStyle).
      undoStack.push({ property: prop, prevValue: prevValue, element: state.selectedElement });
      dispatchDesignState({
        source: 'palette',
        kind: 'edit',
        selector: currentSelector(),
        change: { property: camelToKebab(prop), value: value, before: before, inlineBefore: prevValue }
      });
    }
  }

  function applyAction(action) {
    if (!state.selectedElement) return;
    if (action === 'delete') {
      var editor = window.__devtool_style_editor;
      var target = state.selectedElement;
      var refused = function() {
        if (window.__devtool_toast) window.__devtool_toast.show({ type: 'warning', title: 'Delete was not queued', message: 'Open Inspect and select the element to delete it. Nothing changed.' });
      };
      if (editor && typeof editor.queueRemove === 'function') {
        if (editor.queueRemove(target)) hide(); else refused();
      } else if (editor && typeof editor.ensure === 'function') {
        // The editor loads on demand: load it, then queue the removal.
        editor.ensure().then(function(api) {
          if (api && typeof api.queueRemove === 'function' && api.queueRemove(target)) hide(); else refused();
        }, refused);
      } else {
        refused();
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Control rendering
  //
  // buildControl returns a DOM node for a single control descriptor. Each
  // control is responsible for reading the current style value, presenting
  // an editor, and calling applyStyle on change.
  // ---------------------------------------------------------------------------
  // computedValue reads one property's computed value ('' when unreadable).
  function computedValue(element, prop) {
    try {
      var cs = element && element.ownerDocument && element.ownerDocument.defaultView
        ? element.ownerDocument.defaultView.getComputedStyle(element) : null;
      return cs ? (cs[prop] || '') : '';
    } catch (e) {
      return '';
    }
  }

  // colorToHex turns #rgb/#rrggbb/rgb()/rgba() into #rrggbb for a color
  // input; '' for anything else, and for a colour with zero alpha.
  function colorToHex(v) {
    if (!v) return '';
    v = String(v).trim();
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return '#' + h.toLowerCase();
    }
    m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(v);
    if (!m) return '';
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return '';
    var out = '#';
    for (var i = 1; i <= 3; i++) {
      var n = Math.max(0, Math.min(255, Math.round(parseFloat(m[i]))));
      out += (n < 16 ? '0' : '') + n.toString(16);
    }
    return out;
  }

  function sizeField(input) {
    input.style.width = Math.max(6, (input.value || input.placeholder).length + 2) + 'ch';
  }

  function showPadding(input, element) {
    var padding = computedValue(element, 'padding');
    input.value = padding.replace(/px\b/g, '');
    input.title = 'padding: ' + padding;
    sizeField(input);
  }

  // Native colour inputs always paint an opaque colour. Keep the input
  // over the preview so a transparent fill can still be picked.
  function showSwatch(input, element, prop) {
    var color = computedValue(element, prop);
    var image = prop === 'backgroundColor' ? computedValue(element, 'backgroundImage') : '';
    var gradient = /(?:linear|radial|conic)-gradient\(/i.test(image);
    var hex = colorToHex(color);
    var preview = input.parentNode;
    input.disabled = gradient;
    input.value = hex || '#000000';
    input.style.opacity = gradient || !hex ? '0' : '1';
    preview.style.backgroundImage = gradient ? image : (hex ? 'none' :
      'repeating-conic-gradient(#ddd 0% 25%, #fff 25% 50%)');
    preview.style.backgroundSize = gradient || hex ? 'auto' : '8px 8px';
    preview.title = input.title = gradient ? 'gradient (edit in Inspect)' :
      (hex ? prop + ': ' + color : 'transparent');
  }

  // toggleOn: whether a toggle's property is on as the element shows it now.
  // font-weight counts as bold from 600 up (computed weights are numbers).
  function toggleOn(descriptor, element) {
    var inline = element && element.style ? element.style[descriptor.prop] : '';
    var v = inline || computedValue(element, descriptor.prop);
    if (descriptor.prop === 'fontWeight') {
      var n = v === 'bold' ? 700 : (v === 'normal' ? 400 : parseInt(v, 10));
      return !isNaN(n) && n >= 600;
    }
    return v === descriptor.onValue;
  }

  // controlsFor: the element type's bank, plus layout controls when the
  // element lays out its children (flex or grid): direction, an alignment
  // pad and the gap, the first things a design tool's layout panel offers.
  function controlsFor(element) {
    var base = controlsForType(state.elementType);
    var display = computedValue(element, 'display');
    if (!/flex|grid/.test(display)) return base;
    var layout = [];
    if (/flex/.test(display)) {
      layout.push({ id: 'flex-direction', label: 'dir', kind: 'select', prop: 'flexDirection', options: ['row', 'column', 'row-reverse', 'column-reverse'] });
    }
    layout.push({ id: 'align-pad', label: 'align', kind: 'alignpad' });
    layout.push({ id: 'gap', label: 'gap', kind: 'scrubber', prop: 'gap', unit: 'px', min: 0, max: 96, step: 1 });
    // Before opacity/display/delete, after the type's own controls.
    var tail = base.splice(base.length - 3, 3);
    return base.concat(layout, tail);
  }

  // The pad's cells map to justify-content along the main axis and
  // align-items across it.
  var PAD_VALUES = ['flex-start', 'center', 'flex-end'];

  function buildAlignPad(element) {
    var pad = document.createElement('div');
    pad.style.cssText = 'display:inline-grid;grid-template-columns:repeat(3,10px);gap:2px;padding:2px;border:1px solid ' + paletteTheme.border + ';border-radius:3px';
    function isGrid() { return /grid/.test(computedValue(state.selectedElement || element, 'display')); }
    function axes() {
      if (isGrid()) return { x: 'justifyItems', y: 'alignItems' };
      var dir = computedValue(state.selectedElement || element, 'flexDirection') || 'row';
      return /column/.test(dir) ? { x: 'alignItems', y: 'justifyContent' } : { x: 'justifyContent', y: 'alignItems' };
    }
    function vals() { return isGrid() ? ['start', 'center', 'end'] : PAD_VALUES; }
    function norm(v) {
      var g = isGrid();
      if (v === 'normal' || v === 'stretch' || v === 'start' || v === 'flex-start' || v === 'self-start' || v === 'left') return g ? 'start' : 'flex-start';
      if (v === 'end' || v === 'flex-end' || v === 'self-end' || v === 'right') return g ? 'end' : 'flex-end';
      return v;
    }
    function mark() {
      var a = axes(), el = state.selectedElement || element;
      var jx = norm(computedValue(el, a.x)), jy = norm(computedValue(el, a.y));
      for (var i = 0; i < pad.children.length; i++) {
        var c = pad.children[i];
        var on = vals()[c.dataset.col] === jx && vals()[c.dataset.row] === jy;
        c.style.background = on ? paletteTheme.primary : paletteTheme.surface;
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    for (var r = 0; r < 3; r++) {
      for (var c = 0; c < 3; c++) {
        (function(row, col) {
          var b = document.createElement('button');
          b.type = 'button';
          b.dataset.row = String(row);
          b.dataset.col = String(col);
          b.title = ['Top', 'Middle', 'Bottom'][row] + ' ' + ['left', 'centre', 'right'][col];
          b.setAttribute('aria-label', 'Align children: ' + b.title.toLowerCase());
          b.style.cssText = 'width:10px;height:10px;padding:0;border:1px solid ' + paletteTheme.border + ';border-radius:2px;cursor:pointer;background:' + paletteTheme.surface;
          b.addEventListener('click', function() {
            var a = axes();
            applyStyle(a.x, vals()[col]);
            applyStyle(a.y, vals()[row]);
            mark();
          });
          pad.appendChild(b);
        })(r, c);
      }
    }
    pad.__agntMark = mark;
    mark();
    return pad;
  }

  // Plain-language names for the palette's short labels (fs, lh, p, r...).
  var CONTROL_TITLES = {
    'font-size': 'Font size (px)',
    'font-weight-bold': 'Bold',
    'font-style-italic': 'Italic',
    'color': 'Text colour',
    'line-height': 'Line height (ratio)',
    'object-fit': 'How the image fills its box',
    'padding': 'Padding (1 to 4 values in px)',
    'border-radius': 'Corner radius (px)',
    'background-color': 'Background colour',
    'opacity': 'Opacity (0 to 1)',
    'display': 'Display',
    'delete': 'Delete this element from the page',
    'text-align': 'Text alignment',
    'flex-direction': 'Direction children flow in',
    'align-pad': 'Where children sit: pick a cell',
    'gap': 'Space between children (px)'
  };

  function buildControl(descriptor, element) {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-palette-ctl';
    wrap.dataset.paletteCtl = descriptor.id;
    wrap.style.cssText = [
      'display: inline-flex',
      'align-items: center',
      'gap: 2px',
      'padding: 2px 4px',
      'border-radius: 4px',
      'font-size: 11px',
      'font-family: ui-monospace, monospace',
      'color: ' + paletteTheme.text + '',
      'cursor: default',
      'user-select: none'
    ].join(';');

    var label = document.createElement('span');
    label.textContent = descriptor.label;
    wrap.title = CONTROL_TITLES[descriptor.id] || descriptor.id;
    label.style.cssText = 'color:' + paletteTheme.textMuted + ';font-size:10px';
    wrap.appendChild(label);

    var input;
    var current = element && element.style ? element.style[descriptor.prop] : '';
    // What the element shows now: the inline value if set, else the computed
    // one, so every field starts at the element's real value.
    var shown = current || computedValue(element, descriptor.prop);

    switch (descriptor.kind) {
      case 'scrubber':
        input = document.createElement('input');
        input.style.cssText = 'flex:none;box-sizing:content-box;appearance:textfield;border:1px solid ' + paletteTheme.border + ';border-radius:3px;padding:1px 3px;font-size:11px;font-family:inherit;background:' + paletteTheme.surface + ';color:' + paletteTheme.text + '';
        if (descriptor.prop === 'padding') {
          input.type = 'text';
          showPadding(input, element);
          input.addEventListener('input', function() {
            var v = input.value;
            sizeField(input);
            if (v === '') return applyStyle('padding', '');
            var sides = v.trim().split(/\s+/);
            if (sides.length > 4) return;
            for (var i = 0; i < sides.length; i++) {
              if (!/^(?:\d+|\d*\.\d+)$/.test(sides[i])) return;
            }
            applyStyle('padding', sides.join('px ') + 'px');
          });
          wrap.appendChild(input);
          break;
        }
        input.type = 'number';
        input.min = String(descriptor.min);
        input.max = String(descriptor.max);
        input.step = String(descriptor.step);
        // Strip unit when prepopulating from inline style ('16px' -> '16').
        var stripped = parseFloat(shown);
        // The palette's line height is a ratio; a computed one is in px.
        if (descriptor.prop === 'lineHeight' && /px$/.test(String(shown))) {
          var fs = parseFloat(computedValue(element, 'fontSize'));
          stripped = fs > 0 ? Math.round(stripped / fs * 100) / 100 : NaN;
        }
        input.value = isNaN(stripped) ? '' : String(stripped);
        input.placeholder = isNaN(stripped) ? (shown || '') : '';
        sizeField(input);
        if (shown) input.title = descriptor.prop + ': ' + shown;
        input.addEventListener('input', function() {
          var v = input.value;
          sizeField(input);
          if (v === '') {
            applyStyle(descriptor.prop, '');
            return;
          }
          applyStyle(descriptor.prop, descriptor.unit ? (v + descriptor.unit) : v);
        });
        wrap.appendChild(input);
        break;

      case 'toggle':
        input = document.createElement('button');
        input.type = 'button';
        input.textContent = descriptor.label;
        // Replace the label span with the button text so the toggle reads
        // as a single character (B / I) instead of label + button.
        wrap.removeChild(label);
        var isOn = toggleOn(descriptor, element);
        input.style.cssText = [
          'border:1px solid ' + paletteTheme.border,
          'border-radius:3px',
          'padding:1px 6px',
          'font-size:11px',
          'font-weight:600',
          'font-family:inherit',
          'cursor:pointer',
          'background:' + (isOn ? paletteTheme.primary : paletteTheme.surface),
          'color:' + (isOn ? paletteTheme.textInverse : paletteTheme.text)
        ].join(';');
        input.addEventListener('click', function() {
          var nowOn = toggleOn(descriptor, state.selectedElement);
          var next = nowOn ? descriptor.offValue : descriptor.onValue;
          applyStyle(descriptor.prop, next);
          input.style.background = next === descriptor.onValue ? paletteTheme.primary : paletteTheme.surface;
          input.style.color = next === descriptor.onValue ? paletteTheme.textInverse : paletteTheme.text;
        });
        wrap.appendChild(input);
        break;

      case 'swatch':
        input = document.createElement('input');
        input.type = 'color';
        var preview = document.createElement('span');
        preview.style.cssText = 'display:inline-flex;border:1px solid ' + paletteTheme.border + ';border-radius:3px';
        input.style.cssText = 'width:24px;height:18px;border:none;padding:0;cursor:pointer;background:transparent';
        preview.appendChild(input);
        wrap.appendChild(preview);
        showSwatch(input, element, descriptor.prop);
        input.addEventListener('input', function() {
          if (input.disabled) return;
          applyStyle(descriptor.prop, input.value);
          showSwatch(input, element, descriptor.prop);
        });
        break;

      case 'select':
        input = document.createElement('select');
        input.style.cssText = 'border:1px solid ' + paletteTheme.border + ';border-radius:3px;padding:1px 2px;font-size:11px;font-family:inherit;background:' + paletteTheme.surface + ';color:' + paletteTheme.text + '';
        descriptor.options.forEach(function(opt) {
          var option = document.createElement('option');
          option.value = opt;
          option.textContent = opt;
          if (opt === shown) option.selected = true;
          input.appendChild(option);
        });
        input.addEventListener('change', function() {
          applyStyle(descriptor.prop, input.value);
        });
        wrap.appendChild(input);
        break;

      case 'alignpad':
        input = buildAlignPad(element);
        wrap.appendChild(input);
        break;

      case 'action':
        input = document.createElement('button');
        input.type = 'button';
        input.textContent = descriptor.label;
        input.setAttribute('aria-label', descriptor.action === 'delete' ? 'Delete element' : descriptor.action);
        wrap.removeChild(label);
        input.style.cssText = 'border:1px solid ' + paletteTheme.error + ';color:' + paletteTheme.error + ';background:' + paletteTheme.surface + ';border-radius:3px;padding:1px 6px;font-size:11px;font-weight:600;font-family:inherit;cursor:pointer';
        if (descriptor.action === 'delete') {
          input.textContent = 'Delete';
          var cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = 'Cancel';
          cancel.style.cssText = input.style.cssText;
          function disarm() {
            input.textContent = 'Delete';
            input.setAttribute('aria-label', 'Delete element');
            cancel.remove();
          }
          cancel.addEventListener('click', disarm);
          input.addEventListener('click', function() {
            if (!cancel.parentNode) {
              input.textContent = 'Delete?';
              input.setAttribute('aria-label', 'Confirm delete');
              wrap.appendChild(cancel);
              return;
            }
            disarm();
            applyAction(descriptor.action);
          });
        } else {
          input.addEventListener('click', function() {
            applyAction(descriptor.action);
          });
        }
        wrap.appendChild(input);
        break;
    }

    return wrap;
  }

  // ---------------------------------------------------------------------------
  // Public API: show / hide
  // ---------------------------------------------------------------------------
  function show(element, selection) {
    if (!element || element.nodeType !== 1) return;

    // If already showing for a different element, tear down first so we
    // get a fresh control bank for the new element type. The teardown is
    // silent: this is a re-selection, not a deselect, so the style editor
    // must not hear "deselect" (it would close) — it hears the "select"
    // dispatched below instead.
    teardown(false);

    state.selectedElement = element;
    state.selectedElements = Array.isArray(selection) ? selection.slice() : [];
    state.elementType = classifyElement(element);
    state.userMoved = false;
    state.userPos = null;

    var palette = document.createElement('div');
    palette.id = '__devtool-palette';
    palette.dataset.devtoolPalette = 'true';
    palette.dataset.elementType = state.elementType;
    palette.setAttribute('role', 'toolbar');
    palette.setAttribute('aria-label', 'Quick style palette');
    palette.style.cssText = [
      'position: fixed',
      'top: 0px',
      'left: 0px',
      'width: ' + PALETTE_WIDTH + 'px',
      'max-width: ' + PALETTE_WIDTH + 'px',
      'background: ' + paletteTheme.surface,
      'border: 1px solid ' + paletteTheme.border,
      'border-radius: 8px',
      'padding: 4px 6px',
      'box-shadow: 0 4px 16px rgba(0,0,0,0.12)',
      'z-index: ' + (window.__devtoolTokens ? window.__devtoolTokens.z.panel : 2147483644),
      'display: flex',
      'flex-direction: row',
      'align-items: center',
      'gap: 4px',
      // Controls wrap onto a second row rather than scrolling out of sight.
      'flex-wrap: wrap',
      'row-gap: 2px',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    ].join(';');

    var fieldStyle = document.createElement('style');
    fieldStyle.textContent = '#__devtool-palette input[type=number]::-webkit-inner-spin-button,' +
      '#__devtool-palette input[type=number]::-webkit-outer-spin-button { appearance:none; margin:0; }';
    palette.appendChild(fieldStyle);

    // Drag handle — small grip on the left, doubles as element-type badge.
    var handle = document.createElement('div');
    handle.className = '__devtool-palette-handle';
    handle.textContent = '⋮⋮';
    handle.title = 'Drag to move • ' + state.elementType;
    handle.setAttribute('aria-hidden', 'true');
    handle.style.cssText = [
      'cursor: grab',
      'color: ' + paletteTheme.textMuted,
      'font-size: 10px',
      'padding: 0 2px',
      'user-select: none',
      'flex-shrink: 0'
    ].join(';');
    palette.appendChild(handle);

    // Build context-aware controls.
    var controls = controlsFor(element);
    controls.forEach(function(desc) {
      palette.appendChild(buildControl(desc, element));
    });
    state.paletteEl = palette;
    showScopeBadge();

    // Mount into the devtool shadow root (style isolation from host page);
    // falls back to document.body when shadow-root.js is unavailable.
    var mount = pageDom.agntRoot(); // agnt's own UI root, not the page
    mount.appendChild(palette);
    state.paletteEl = palette;

    // Position. We measure offsetHeight after mount so the height-guess
    // doesn't matter for the rare top-of-viewport case.
    repositionToElement();

    // Wire dismiss handlers (Escape, click-outside) and live-reposition
    // (scroll, resize).
    attachHandlers(handle);

    // Notify the panel that selection has changed so it can re-target if
    // already open. Suppressed when applyingRemote is set (i.e. show() was
    // invoked from within an inbound design-state listener — currently no
    // such path exists, but the guard makes future composition safe).
    if (!applyingRemote) {
      dispatchDesignState({
        source: 'palette',
        kind: 'select',
        selector: currentSelector(),
        element: element
      });
    }

    return palette;
  }

  // hide dismisses the palette (Escape, a press outside agnt's UI, delete)
  // and tells the other surfaces it was deselected.
  function hide() {
    teardown(true);
  }

  function teardown(notify) {
    var hadSelection = !!state.selectedElement;
    if (state.paletteEl && state.paletteEl.parentNode) {
      state.paletteEl.parentNode.removeChild(state.paletteEl);
    }
    state.paletteEl = null;
    state.selectedElement = null;
    state.selectedElements = [];
    state.elementType = null;
    // Drop the undo stack: undoing into an unselected element would mutate
    // page state with no visible surface, which breaks the spec invariant
    // that undo is observable across both surfaces.
    undoStack = [];
    detachHandlers();
    // Notify the panel only if we actually had a selection — hide() is
    // also called at the top of show() to tear down before re-mount, and
    // a no-op deselect would race with the subsequent edit event.
    if (notify && hadSelection && !applyingRemote) {
      dispatchDesignState({ source: 'palette', kind: 'deselect' });
    }
  }

  var repositionPending = false;
  function scheduleReposition() {
    if (repositionPending) return;
    repositionPending = true;
    requestAnimationFrame(function() {
      repositionPending = false;
      repositionToElement();
    });
  }

  // repositionToElement reads the selected element's bbox (or all selected
  // elements' bboxes in multi-select) and writes the palette's top/left.
  // No-op when the user has dragged the palette.
  function repositionToElement() {
    if (!state.paletteEl || !state.selectedElement) return;
    if (state.userMoved && state.userPos) {
      state.paletteEl.style.left = state.userPos.x + 'px';
      state.paletteEl.style.top = state.userPos.y + 'px';
      return;
    }
    var h = state.paletteEl.offsetHeight || PALETTE_HEIGHT_GUESS;
    var selectedEls = getSelectedElements();
    if (selectedEls.length > 1) {
      var rects = [];
      for (var i = 0; i < selectedEls.length; i++) {
        var el = selectedEls[i];
        if (!el || !el.isConnected || typeof el.getBoundingClientRect !== 'function') continue;
        rects.push(visualTarget(el).getBoundingClientRect());
      }
      if (rects.length > 1) {
        var extraObstacles = [];
        var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
        var panel = root && root.querySelector ? root.querySelector('#__devtool-style-panel') : null;
        if (panel) {
          var p = panel.getBoundingClientRect();
          if (p.width) extraObstacles.push(p);
        }
        var multiPos = computeMultiPosition(rects, window.innerWidth, window.innerHeight, h, extraObstacles);
        state.paletteEl.style.left = multiPos.x + 'px';
        state.paletteEl.style.top = multiPos.y + 'px';
        return;
      }
    }
    var rect = visualTarget(state.selectedElement).getBoundingClientRect();
    var pos = computePosition(
      rect,
      window.innerWidth,
      window.innerHeight,
      h
    );
    pos = avoidStylePanel(pos, rect, h);
    state.paletteEl.style.left = pos.x + 'px';
    state.paletteEl.style.top = pos.y + 'px';
  }

  // avoidStylePanel places the palette off both the style editor panel and
  // the element being edited: the computed place if it is clear, else the
  // first clear one of right of, below, above or left of the element.
  function avoidStylePanel(pos, rect, h) {
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    var panel = root && root.querySelector ? root.querySelector('#__devtool-style-panel') : null;
    var obstacles = [rect];
    if (panel) {
      var p = panel.getBoundingClientRect();
      if (p.width) obstacles.push(p);
    }
    var w = PALETTE_WIDTH;
    var vw = window.innerWidth, vh = window.innerHeight;
    function clear(c) {
      for (var i = 0; i < obstacles.length; i++) {
        var o = obstacles[i];
        if (c.x < o.right && c.x + w > o.left && c.y < o.bottom && c.y + h > o.top) return false;
      }
      return true;
    }
    function fit(c) {
      return { x: Math.max(0, Math.min(c.x, vw - w)), y: Math.max(0, Math.min(c.y, vh - h)) };
    }
    var tries = [
      pos,
      { x: rect.right + GAP, y: rect.top },
      { x: rect.left, y: rect.bottom + GAP },
      { x: rect.left, y: rect.top - h - GAP },
      { x: rect.left - w - GAP, y: rect.top },
      // A wide element under the panel: the same rows, at its right end.
      { x: rect.right - w, y: rect.bottom + GAP },
      { x: rect.right - w, y: rect.top - h - GAP }
    ];
    if (obstacles.length > 1) {
      // ...and just past the panel's edge, below or above the element.
      var pr = obstacles[1];
      tries.push({ x: pr.right + GAP, y: rect.bottom + GAP }, { x: pr.right + GAP, y: rect.top - h - GAP },
        { x: pr.left - w - GAP, y: rect.bottom + GAP }, { x: pr.left - w - GAP, y: rect.top - h - GAP });
    }
    for (var i = 0; i < tries.length; i++) {
      var c = fit(tries[i]);
      if (clear(c)) return c;
    }
    // Nothing clears both: the panel matters more (it holds Attach), so the
    // palette may cover part of the element but never the panel.
    if (obstacles.length > 1) {
      obstacles = [obstacles[1]];
      for (var j = 0; j < tries.length; j++) {
        var d = fit(tries[j]);
        if (clear(d)) return d;
      }
    }
    return pos;
  }

  // isAgntUIEvent: the event's real target (composedPath()[0] sees through
  // the shadow-root mount) is agnt's own UI, never a page element.
  function isAgntUIEvent(e) {
    var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
    var target = path && path.length ? path[0] : e.target;
    return !!(pageDom && typeof pageDom.isAgntNode === 'function' && pageDom.isAgntNode(target));
  }

  // attachHandlers wires Escape, outside-click, scroll/resize, and drag.
  // Handlers are stored on state so detachHandlers() can remove them
  // symmetrically without leaking listeners across show/hide cycles.
  function attachHandlers(handle) {
    // Escape dismissal goes through the shared overlay stack (ui-tokens.js)
    // so only the top-most devtool surface closes per keypress. The local
    // keydown listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('palette', hide);
    } else {
      state.escapeHandler = function(e) {
        if (e.key === 'Escape') hide();
      };
      document.addEventListener('keydown', state.escapeHandler);
    }

    // Ctrl+Z / Cmd+Z undo interception is scoped to the palette being shown;
    // detachHandlers removes it so the page gets its own undo back.
    attachUndoListener();

    state.outsideClickHandler = function(e) {
      if (!state.paletteEl) return;
      // Click on palette itself: keep open. composedPath() sees through the
      // shadow-root mount (e.target retargets to the shadow host at
      // document level, so contains() alone is insufficient).
      var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path && path.indexOf(state.paletteEl) !== -1) return;
      if (!path && state.paletteEl.contains(e.target)) return;
      // A press anywhere in agnt's own UI (the style editor, its Re-select
      // overlay, the resize handles, the panel, a toast) is not "outside":
      // hiding here broadcast a deselect that closed the style editor on
      // the first click into one of its own fields.
      if (isAgntUIEvent(e)) return;
      // Click on any selected element: also keep open. Re-selection of
      // a different element is handled by style-editor.js dispatching another
      // palette-show event, which calls show() and tears the palette down.
      var selEls = getSelectedElements();
      for (var si = 0; si < selEls.length; si++) {
        if (selEls[si] && selEls[si].contains(e.target)) return;
      }
      hide();
    };
    document.addEventListener('mousedown', state.outsideClickHandler);

    // Scroll/resize: rAF-coalesce so we don't thrash layout.
    state.scrollResizeHandler = function() {
      if (state.repositionPending) return;
      state.repositionPending = true;
      requestAnimationFrame(function() {
        state.repositionPending = false;
        repositionToElement();
      });
    };
    window.addEventListener('scroll', state.scrollResizeHandler, true);
    window.addEventListener('resize', state.scrollResizeHandler);

    // Drag from the handle.
    handle.addEventListener('mousedown', function(e) {
      e.preventDefault();
      state.dragging = true;
      var rect = state.paletteEl.getBoundingClientRect();
      state.dragOffsetX = e.clientX - rect.left;
      state.dragOffsetY = e.clientY - rect.top;
      handle.style.cursor = 'grabbing';

      // Cache size once at drag start; reading offsetWidth/offsetHeight on every
      // mousemove forces a synchronous layout after each style write (thrash).
      var w = state.paletteEl.offsetWidth || PALETTE_WIDTH;
      var h = state.paletteEl.offsetHeight || PALETTE_HEIGHT_GUESS;
      // Coalesce moves into one style write per frame to avoid jitter.
      var rafId = 0;
      var pendingPos = null;

      function applyPendingPos() {
        rafId = 0;
        if (!pendingPos) return;
        state.paletteEl.style.left = pendingPos.x + 'px';
        state.paletteEl.style.top = pendingPos.y + 'px';
        state.userMoved = true;
        state.userPos = pendingPos;
      }

      function onMove(ev) {
        if (!state.dragging) return;
        var x = ev.clientX - state.dragOffsetX;
        var y = ev.clientY - state.dragOffsetY;
        x = Math.max(0, Math.min(x, window.innerWidth - w));
        y = Math.max(0, Math.min(y, window.innerHeight - h));
        pendingPos = { x: x, y: y };
        if (rafId) return;
        rafId = requestAnimationFrame(applyPendingPos);
      }

      function onUp() {
        state.dragging = false;
        handle.style.cursor = 'grab';
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        if (pendingPos) applyPendingPos();
        try { window.__devtool_core.endDragShield(); } catch (e) { /* optional */ }
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      }

      try { window.__devtool_core.beginDragShield(); } catch (e) { /* optional */ }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  function detachHandlers() {
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.pop('palette');
    }
    if (state.escapeHandler) {
      document.removeEventListener('keydown', state.escapeHandler);
      state.escapeHandler = null;
    }
    detachUndoListener();
    if (state.outsideClickHandler) {
      document.removeEventListener('mousedown', state.outsideClickHandler);
      state.outsideClickHandler = null;
    }
    if (state.scrollResizeHandler) {
      window.removeEventListener('scroll', state.scrollResizeHandler, true);
      window.removeEventListener('resize', state.scrollResizeHandler);
      state.scrollResizeHandler = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Selection feed
  //
  // The palette listens for a 'devtool:palette-show' CustomEvent on the
  // document. design.js dispatches that event from selectElement() with
  // detail = { element }. This keeps the palette decoupled from design's
  // internal state — anything that wants to drive the palette can dispatch
  // the same event.
  // ---------------------------------------------------------------------------
  function attachSelectionListener() {
    if (state.selectionListener) return;
    state.selectionListener = function(e) {
      if (!e || !e.detail || !e.detail.element) return;
      show(e.detail.element, e.detail.selection);
    };
    document.addEventListener('devtool:palette-show', state.selectionListener);
    document.addEventListener('devtool:selection-change', function(e) {
      if (!state.paletteEl || !e || !e.detail) return;
      state.selectedElements = Array.isArray(e.detail.selection) ? e.detail.selection.slice() : [];
      if (!state.userMoved) repositionToElement();
    });
    // A handle drag grows the element under the palette: step aside until
    // it ends, then find a clear place again.
    document.addEventListener('devtool:transform-drag', function(e) {
      if (!state.paletteEl || !e || !e.detail) return;
      state.paletteEl.style.opacity = e.detail.on ? '0' : '';
      state.paletteEl.style.pointerEvents = e.detail.on ? 'none' : '';
      if (!e.detail.on) scheduleReposition();
    });
    // A resize-handle release (transform.js) changes the element's box: the
    // palette moves off it instead of ending up on top of the new size.
    document.addEventListener('devtool:transform-resized', function(e) {
      if (!e || !e.detail || e.detail.element !== state.selectedElement) return;
      repositionToElement();
    });
  }

  // ---------------------------------------------------------------------------
  // Inbound design-state sync
  //
  // When the panel emits a style edit, we mirror it into the live palette
  // controls so the user sees the value update without re-fetching from the
  // DOM. The detail.source filter prevents echoes from our own dispatches.
  // applyingRemote suppresses the outbound dispatch we'd otherwise emit
  // from applyStyle, so two surfaces synced one way don't ricochet back.
  // ---------------------------------------------------------------------------
  function syncControlValue(property, value) {
    if (!state.paletteEl) return;
    // Find the descriptor whose `prop` matches the incoming property; that
    // is the only control that needs its rendered value patched.
    var ctls = state.paletteEl.querySelectorAll('[data-palette-ctl]');
    for (var i = 0; i < ctls.length; i++) {
      var input = ctls[i].querySelector('input, select, button');
      if (!input) continue;
      // Reverse-lookup: descriptor.prop is on the wrap via dataset.paletteCtl
      // → controlsForType id. We can't introspect descriptors back from DOM
      // directly, so instead we iterate the descriptor list and match by id.
      var descriptors = controlsFor(state.selectedElement);
      var descriptor = null;
      for (var di = 0; di < descriptors.length; di++) {
        if (descriptors[di].id === ctls[i].dataset.paletteCtl) {
          descriptor = descriptors[di];
          break;
        }
      }
      if (!descriptor) continue;
      if (descriptor.prop === 'backgroundColor' && (property === 'backgroundImage' || property === 'background')) {
        showSwatch(input, state.selectedElement, descriptor.prop);
        continue;
      }
      if (descriptor.prop === 'padding' && /^padding/.test(property)) {
        showPadding(input, state.selectedElement);
        continue;
      }
      if (descriptor.prop !== property) continue;

      // Patch the input value without firing change events that would
      // re-dispatch and create a feedback loop.
      // An empty value (an undo back to no inline style) shows what the
      // element shows now, as the fields do when the palette opens.
      // A token (var(--x)) or nothing shows as the value it resolves to.
      var shownV = value && !/^var\(/.test(String(value)) ? value : computedValue(state.selectedElement, descriptor.prop);
      if (input.tagName === 'INPUT' && input.type === 'number') {
        var stripped = parseFloat(shownV);
        if (descriptor.prop === 'lineHeight' && /px$/.test(String(shownV))) {
          var fsz = parseFloat(computedValue(state.selectedElement, 'fontSize'));
          stripped = fsz > 0 ? Math.round(stripped / fsz * 100) / 100 : NaN;
        }
        input.value = isNaN(stripped) ? '' : String(stripped);
        input.placeholder = isNaN(stripped) ? (shownV || '') : '';
        sizeField(input);
      } else if (input.tagName === 'INPUT' && input.type === 'color') {
        showSwatch(input, state.selectedElement, descriptor.prop);
      } else if (input.tagName === 'SELECT') {
        input.value = shownV;
      } else if (input.tagName === 'BUTTON' && descriptor.kind === 'toggle') {
        var on = toggleOn(descriptor, state.selectedElement);
        input.style.background = on ? paletteTheme.primary : paletteTheme.surface;
        input.style.color = on ? paletteTheme.textInverse : paletteTheme.text;
      }
    }
  }

  // showScopeBadge: while the style editor edits a state or a width, the
  // palette says so, since its edits go there too.
  function showScopeBadge() {
    if (!state.paletteEl) return;
    var b = state.paletteEl.querySelector('[data-palette-scope]');
    if (!state.scopeLabel) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('span');
      b.dataset.paletteScope = 'true';
      b.style.cssText = 'flex-basis:100%;font-size:10px;color:' + paletteTheme.primary + ';font-family:inherit';
      state.paletteEl.insertBefore(b, state.paletteEl.firstChild);
    }
    b.textContent = 'Editing ' + state.scopeLabel;
  }

  // refreshAlignPad re-marks the alignment pad after any edit.
  function refreshAlignPad() {
    if (!state.paletteEl) return;
    var w = state.paletteEl.querySelector('[data-palette-ctl="align-pad"]');
    var pad = w ? w.lastChild : null;
    if (pad && typeof pad.__agntMark === 'function') pad.__agntMark();
  }

  var designStateListener = null;
  // undoOwnedElsewhere: another surface (the style editor) handles Ctrl+Z.
  var undoOwnedElsewhere = false;

  function attachDesignStateListener() {
    if (designStateListener) return;
    designStateListener = function(e) {
      if (!e || !e.detail) return;
      // Loop guard: ignore events we emitted ourselves. Literal source name
      // is duplicated here (vs. the SOURCE constant) so grep across modules
      // turns up both ends of the contract.
      if (e.detail.source === 'palette') return;

      if (e.detail.kind === 'undo-owner') {
        undoOwnedElsewhere = !!e.detail.on;
        return;
      }

      if (e.detail.kind === 'scope') {
        state.scopeLabel = e.detail.label || '';
        showScopeBadge();
        return;
      }

      if (e.detail.kind === 'deselect') {
        // The panel closed — tear down the palette in sync. applyingRemote
        // suppresses our own deselect dispatch so the round-trip stops.
        if (state.selectedElement) {
          applyingRemote = true;
          try { hide(); } finally { applyingRemote = false; }
        }
        return;
      }

      if (e.detail.kind === 'edit' && !e.detail.change) scheduleReposition();
      if (e.detail.kind === 'edit' && e.detail.change) {
        // Mirror the panel's edit into the palette without re-dispatching.
        // applyStyle's applyingRemote guard skips the outbound dispatch
        // and skips the undo-stack push (the panel owns its own change
        // tracking — undo is palette-side and intercepts before dispatch).
        // The wire format is kebab-case; convert to camelCase for the
        // descriptor.prop comparison and the element.style assignment
        // (both forms work, but camelCase matches descriptor.prop literally).
        var prop = kebabToCamel(e.detail.change.property);
        applyingRemote = true;
        try {
          if (state.selectedElement) {
            try {
              state.selectedElement.style[prop] = e.detail.change.value;
            } catch (err) {
              console.error('[Palette] remote applyStyle failed', e.detail.change, err);
            }
          }
          syncControlValue(prop, e.detail.change.value);
          refreshAlignPad();
          scheduleReposition();
        } finally {
          applyingRemote = false;
        }
      }
    };
    document.addEventListener('devtool:design-state', designStateListener);
  }

  // ---------------------------------------------------------------------------
  // Cross-surface undo (Ctrl+Z / Cmd+Z)
  //
  // The palette owns the undo stack because applyStyle is the canonical
  // mutation seam — every user edit (palette or panel) ultimately emits a
  // design-state event the palette captures. On Ctrl+Z we pop the most
  // recent {property, prevValue, element} entry, restore it on the element,
  // and dispatch a normal edit event so the panel reflects the rollback.
  //
  // Scope: the listener attaches on document only while the palette is
  // shown (attachHandlers) and is removed on hide (detachHandlers), so the
  // page keeps native Ctrl+Z behavior whenever no palette is on screen.
  // ---------------------------------------------------------------------------
  var undoListener = null;
  function attachUndoListener() {
    if (undoListener) return;
    undoListener = function(e) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      // Accept both 'z' and 'Z' (Caps Lock); Shift+Z is excluded by the
      // shiftKey guard above so the common redo binding (Ctrl+Shift+Z)
      // doesn't fire a single undo.
      if (!(e.key === 'z' || e.key === 'Z')) return;
      // While another surface owns undo (the style editor keeps one history
      // for panel and palette edits alike; it says so with a design-state
      // 'undo-owner' event), this stack stays out of the way.
      if (undoOwnedElsewhere) return;
      if (!state.selectedElement) return;
      if (undoStack.length === 0) return;

      var entry = undoStack.pop();
      // Don't restore against a stale element that's no longer the
      // selection (e.g. selection changed without hide()). Bail silently
      // rather than mutate something the user can't see.
      if (entry.element !== state.selectedElement) return;

      e.preventDefault();
      // Restore via direct write + outbound dispatch. We bypass applyStyle
      // because applyStyle would push *another* entry onto the undo stack,
      // making subsequent undos no-ops.
      try {
        state.selectedElement.style[entry.property] = entry.prevValue;
      } catch (err) {
        console.error('[Palette] undo restore failed', entry, err);
      }
      // Mirror the rollback into our own controls + tell the panel. The
      // panel speaks kebab-case on the wire; entry.property is camelCase
      // (we stored it from applyStyle's prop param, which is descriptor.prop).
      syncControlValue(entry.property, entry.prevValue);
      dispatchDesignState({
        source: 'palette',
        kind: 'edit',
        selector: currentSelector(),
        change: { property: camelToKebab(entry.property), value: entry.prevValue }
      });
    };
    document.addEventListener('keydown', undoListener);
  }

  function detachUndoListener() {
    if (!undoListener) return;
    document.removeEventListener('keydown', undoListener);
    undoListener = null;
  }

  // ---------------------------------------------------------------------------
  // Initialise
  // ---------------------------------------------------------------------------
  attachSelectionListener();
  attachDesignStateListener();

  // Public API
  window.__devtool_palette = {
    show: show,
    hide: hide,
    classifyElement: classifyElement,
    controlsForType: controlsForType,
    computePosition: computePosition,
    computeMultiPosition: computeMultiPosition,
    getState: function() {
      return {
        active: !!state.paletteEl,
        elementType: state.elementType,
        userMoved: state.userMoved,
        userPos: state.userPos,
        undoDepth: undoStack.length
      };
    }
  };
})();
