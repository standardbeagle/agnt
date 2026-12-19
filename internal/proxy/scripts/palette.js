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
// Sizing: 288px wide with one row per control group. Prefers nearby
// space clear of page content. Auto-repositions on scroll/resize. Draggable.
// Dismiss with Escape or click outside; re-shows on next selection.

(function() {
  'use strict';

  // The host page, read only through window.__devtool_page (page-dom.js):
  // the host app's document via __devtool_context, light DOM, agnt's own
  // injection excluded. See TestAuditorsReadThePageThroughPageDom.
  var pageDom = window.__devtool_page;

  var PALETTE_WIDTH = 288;
  var floatKey = '__devtool_palette_float', floating = false;
  try { floating = window.localStorage.getItem(floatKey) === '1'; } catch (e) { /* session only */ }
  var PALETTE_HEIGHT_GUESS = 80;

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

  var activeFill = paletteTheme.primarySolid || paletteTheme.primary;
  var activeText = paletteTheme.onPrimary || paletteTheme.textInverse;
  var dangerText = paletteTheme.dangerFg || '#b91c1c';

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
          { id: 'border-radius', label: 'radius', kind: 'scrubber', prop: 'borderRadius', unit: 'px', min: 0, max: 32, step: 1 },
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
  function computePosition(rect, viewportW, viewportH, paletteH, obstacles, targets, width) {
    return computeMultiPosition([rect], viewportW, viewportH, paletteH, obstacles, targets, width);
  }

  function intersects(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function obstacleMap(targets, vw, vh) {
    var doc = pageDom.doc(), body = pageDom.body();
    var map = { content: [], soft: [], full: false };
    var view = { left: 0, top: 0, right: vw, bottom: vh };
    function visible(r) { return r.right > r.left && r.bottom > r.top && intersects(r, view); }
    function add(r) {
      if (map.content.length >= 250) map.full = true; // Unknown space is unsafe.
      else map.content.push(r);
    }
    if (!body) return map;
    var walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    var range = doc.createRange(), node, el, cs, i;
    while (range.getClientRects && !map.full && (node = walker.nextNode())) {
      if (!/\S/.test(node.data) || pageDom.isAgntNode(node.parentElement)) continue;
      range.selectNodeContents(node);
      var lines = range.getClientRects();
      for (i = 0; i < lines.length && !map.full; i++) {
        if (!visible(lines[i])) continue;
        cs = pageDom.win().getComputedStyle(node.parentElement);
        if (cs.visibility === 'visible' && cs.opacity !== '0') add(lines[i]);
      }
    }
    var nodes = body.getElementsByTagName('*');
    for (i = 0; i < nodes.length && !map.full; i++) {
      el = nodes[i];
      var r = el.getBoundingClientRect();
      if (!visible(r) || pageDom.isAgntNode(el) || targets.some(function(t) { return el.contains(t); })) continue;
      cs = pageDom.win().getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
      var sibling = targets.some(function(t) { return t.parentElement === el.parentElement; });
      var painted = (cs.backgroundColor && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor)) ||
        (cs.backgroundImage && cs.backgroundImage !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none') ||
        parseFloat(cs.borderTopWidth) || parseFloat(cs.borderBottomWidth) || parseFloat(cs.borderLeftWidth) || parseFloat(cs.borderRightWidth);
      if (sibling || el.matches('a,button,input,select,textarea,img,svg,video,canvas,iframe,[role=button]') ||
          (painted && r.width * r.height <= vw * vh * 0.6)) add(r);
      else if (!painted && map.soft.length < 250) map.soft.push(r);
    }
    return map;
  }

  function computeMultiPosition(rects, vw, vh, h, obstacles, targets, w, map) {
    if (!rects || !rects.length) return null;
    w = w || PALETTE_WIDTH;
    h = h || PALETTE_HEIGHT_GUESS;
    vw = vw || window.innerWidth;
    vh = vh || window.innerHeight;
    map = map || obstacleMap(targets || [], vw, vh);
    if (map.full) return null;
    var s = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    rects.forEach(function(r) {
      s.left = Math.min(s.left, r.left);
      s.right = Math.max(s.right, r.right);
      s.top = Math.min(s.top, r.top);
      s.bottom = Math.max(s.bottom, r.bottom);
    });
    var guards = (obstacles || []).map(function(r) {
      return { left: r.left - 8, right: r.right + 8, top: r.top - 8, bottom: r.bottom + 8 };
    });
    var g = { left: s.left - 12, right: s.right + 12, top: s.top - 28, bottom: s.bottom + 12 };
    guards.push(g);
    var best = null, lowest = Infinity;
    function consider(x, y, horizontal, bias, nudged) {
      var c = { left: x, top: y, right: x + w, bottom: y + h };
      if (x < 12 || y < 12 || c.right > vw - 12 || c.bottom > vh - 12 ||
          guards.some(function(r) { return intersects(c, r); })) return;
      var dx = Math.max(0, s.left - c.right, x - s.right);
      var dy = Math.max(0, s.top - c.bottom, y - s.bottom);
      var distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > 160) return;
      for (var i = 0; i < map.content.length; i++) {
        var r = map.content[i];
        if (!intersects(c, r)) continue;
        if (!nudged && Math.min(Math.min(c.right, r.right) - Math.max(x, r.left),
            Math.min(c.bottom, r.bottom) - Math.max(y, r.top)) <= 48) {
          if (horizontal) x = c.right - r.left < r.right - x ? r.left - w - 8 : r.right + 8;
          else y = c.bottom - r.top < r.bottom - y ? r.top - h - 8 : r.bottom + 8;
          consider(Math.max(12, Math.min(x, vw - w - 12)), Math.max(12, Math.min(y, vh - h - 12)), horizontal, bias, true);
        }
        return;
      }
      var score = bias + distance * 1.5;
      map.soft.forEach(function(r) {
        if (intersects(c, r)) score += 0.02 * (Math.min(c.right, r.right) - Math.max(x, r.left)) *
          (Math.min(c.bottom, r.bottom) - Math.max(y, r.top));
      });
      if (score < lowest) { lowest = score; best = { x: x, y: y }; }
    }
    for (var i = 0; i < 3; i++) {
      var x = s.left + i * (s.right - s.left - w) / 2;
      var y = s.top + i * (s.bottom - s.top - h) / 2;
      consider(x, g.bottom, true, i * 6);
      consider(x, g.top - h, true, 12 + i * 6);
      consider(g.right, y, false, 24 + i * 6);
      consider(g.left - w, y, false, 24 + i * 6);
    }
    return best;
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
    if (input.style.width === '100%') return;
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
    pad.style.cssText = 'display:none;grid-template-columns:repeat(3,28px);gap:4px;padding:5px;border:1px solid #79889c;border-radius:8px;background:' + paletteTheme.surface;
    var trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.dataset.alignTrigger = '';
    trigger.title = 'Align children';
    trigger.setAttribute('aria-label', trigger.title);
    trigger.style.cssText = 'display:grid;grid-template-columns:repeat(3,4px);gap:2px;place-content:center;width:28px;height:28px;border:1px solid #79889c;border-radius:6px;background:' + paletteTheme.surface;
    function toggle(open) {
      pad.style.display = open ? 'grid' : 'none';
      trigger.setAttribute('aria-expanded', String(open));
      var stack = window.__devtoolOverlayStack;
      if (stack) {
        stack.pop('palette-align');
        if (open) stack.push('palette-align', function() { toggle(false); trigger.focus(); });
      }
      repositionToElement();
    }
    trigger.setAttribute('aria-expanded', 'false');
    trigger.onclick = function() { toggle(pad.style.display === 'none'); };
    pad.trigger = trigger;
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
        trigger.children[i].style.background = on ? paletteTheme.primary : '#79889c';
        c.style.background = on ? activeFill : paletteTheme.surface;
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
          b.style.cssText = 'width:28px;height:28px;padding:0;border:1px solid #79889c;border-radius:2px;cursor:pointer;background:' + paletteTheme.surface;
          b.addEventListener('click', function() {
            var a = axes();
            applyStyle(a.x, vals()[col]);
            applyStyle(a.y, vals()[row]);
            mark();
          });
          pad.appendChild(b);
          var dot = document.createElement('span');
          dot.style.cssText = 'width:4px;height:4px;border-radius:50%';
          trigger.appendChild(dot);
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

  function showDisplay(input, element) {
    var value = computedValue(element, 'display');
    input.value = value;
    if (value && input.value !== value) {
      var option = input.appendChild(document.createElement('option'));
      option.textContent = option.value = value;
      option.selected = true;
    }
  }

  // Round only the display. The input event sends the user's own text.
  function showNumber(input, descriptor, element, shown) {
    var value = parseFloat(shown);
    if (descriptor.prop === 'lineHeight' && /px$/.test(String(shown))) {
      var fs = parseFloat(computedValue(element, 'fontSize'));
      value = fs > 0 ? value / fs : NaN;
    }
    if (!descriptor.unit) value = Number(value.toFixed(3));
    input.value = isNaN(value) ? '' : String(value);
    input.placeholder = isNaN(value) ? (shown || '') : '';
    sizeField(input);
  }

  function buildControl(descriptor, element) {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-palette-ctl';
    wrap.dataset.paletteCtl = descriptor.id;
    wrap.style.cssText = [
      'display: inline-flex',
      'align-items: center',
      'gap: 4px',
      'padding: 0',
      'border-radius: 4px',
      'font-size: 12px',
      'font-family: system-ui, sans-serif',
      'color: ' + paletteTheme.text + '',
      'cursor: default',
      'user-select: none'
    ].join(';');

    var label = document.createElement('span');
    label.textContent = descriptor.label;
    wrap.title = CONTROL_TITLES[descriptor.id] || descriptor.id;
    label.style.cssText = 'color:' + (paletteTheme.textSecondary || paletteTheme.textMuted) + ';font:500 11px system-ui,sans-serif';
    wrap.appendChild(label);

    var input;
    var current = element && element.style ? element.style[descriptor.prop] : '';
    // What the element shows now: the inline value if set, else the computed
    // one, so every field starts at the element's real value.
    var shown = current || computedValue(element, descriptor.prop);

    switch (descriptor.kind) {
      case 'scrubber':
        input = document.createElement('input');
        input.style.cssText = 'flex:none;box-sizing:content-box;appearance:textfield;border:1px solid #79889c;border-radius:3px;padding:1px 3px;font-size:12px;font-family:inherit;background:' + paletteTheme.surface + ';color:' + paletteTheme.text + '';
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
        showNumber(input, descriptor, element, shown);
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
          'border:1px solid #79889c',
          'border-radius:3px',
          'padding:1px 6px',
          'font-size:12px',
          'font-weight:600',
          'font-family:inherit',
          'cursor:pointer',
          'background:' + (isOn ? activeFill : paletteTheme.surface),
          'color:' + (isOn ? activeText : paletteTheme.text)
        ].join(';');
        input.addEventListener('click', function() {
          var nowOn = toggleOn(descriptor, state.selectedElement);
          var next = nowOn ? descriptor.offValue : descriptor.onValue;
          applyStyle(descriptor.prop, next);
          input.style.background = next === descriptor.onValue ? activeFill : paletteTheme.surface;
          input.style.color = next === descriptor.onValue ? activeText : paletteTheme.text;
        });
        wrap.appendChild(input);
        break;

      case 'swatch':
        input = document.createElement('input');
        input.type = 'color';
        var preview = document.createElement('span');
        preview.style.cssText = 'display:inline-flex;border:1px solid #79889c;border-radius:3px';
        input.style.cssText = 'width:26px;height:26px;border:none;padding:0;cursor:pointer;background:transparent';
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
        input.style.cssText = 'border:1px solid #79889c;border-radius:3px;padding:1px 2px;font-size:12px;font-family:inherit;background:' + paletteTheme.surface + ';color:' + paletteTheme.text + '';
        descriptor.options.forEach(function(opt) {
          var option = document.createElement('option');
          option.value = opt;
          option.textContent = opt;
          if (opt === shown) option.selected = true;
          input.appendChild(option);
        });
        if (descriptor.prop === 'display') showDisplay(input, element);
        input.addEventListener('change', function() {
          applyStyle(descriptor.prop, input.value);
        });
        wrap.appendChild(input);
        break;

      case 'alignpad':
        input = buildAlignPad(element);
        wrap.appendChild(input.trigger);
        wrap.appendChild(input);
        break;

      case 'action':
        input = document.createElement('button');
        input.type = 'button';
        input.textContent = descriptor.label;
        input.setAttribute('aria-label', descriptor.action === 'delete' ? 'Delete element' : descriptor.action);
        wrap.removeChild(label);
        input.style.cssText = 'border:1px solid ' + dangerText + ';color:' + dangerText + ';background:' + paletteTheme.surface + ';border-radius:3px;padding:1px 6px;font-size:12px;font-weight:600;font-family:inherit;cursor:pointer';
        if (descriptor.action === 'delete') {
          var trash = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          trash.setAttribute('width', '16');
          trash.setAttribute('height', '16');
          trash.setAttribute('viewBox', '0 0 24 24');
          trash.setAttribute('aria-hidden', 'true');
          var path = document.createElementNS(trash.namespaceURI, 'path');
          path.setAttribute('d', 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7');
          path.setAttribute('stroke', 'currentColor');
          path.setAttribute('stroke-width', '2');
          path.setAttribute('fill', 'none');
          trash.appendChild(path);
          input.style.cssText += ';display:grid;place-items:center;border:0;padding:0';
          var cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.textContent = 'Cancel';
          cancel.style.cssText = input.style.cssText;
          function disarm() {
            input.textContent = '';
            input.appendChild(trash);
            input.style.width = '24px';
            input.setAttribute('aria-label', 'Delete element');
            cancel.remove();
          }
          disarm();
          cancel.style.padding = '0 4px';
          cancel.addEventListener('click', disarm);
          input.addEventListener('click', function() {
            if (!cancel.parentNode) {
              input.style.width = 'auto';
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

    if (descriptor.kind !== 'alignpad') {
      input.style.height = descriptor.kind === 'swatch' ? '26px' : '28px';
      if (descriptor.kind === 'scrubber') {
        input.style.boxSizing = 'border-box';
        input.style.minInlineSize = 'calc(6ch + 8px)';
      }
      input.style.minWidth = descriptor.kind === 'toggle' ? '28px' : '26px';
      input.style.fontVariantNumeric = 'tabular-nums';
      input.setAttribute('aria-label', input.getAttribute('aria-label') || wrap.title);
      if (cancel) {
        input.style.minWidth = input.style.height = cancel.style.height = '24px';
      }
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
    palette.style.cssText = 'position:fixed;z-index:' + (window.__devtoolTokens ? window.__devtoolTokens.z.panel : 2147483644);
    var bank = document.createElement('div');
    bank.dataset.paletteBank = '';
    palette.appendChild(bank);
    bank.style.cssText = [
      'position: relative', 'box-sizing: border-box',

      'width: ' + PALETTE_WIDTH + 'px',
      'max-width: ' + PALETTE_WIDTH + 'px',
      'background: ' + paletteTheme.surface,
      'border: 1px solid #79889c',
      'border-radius: 10px',
      'padding: 8px 8px 8px 20px',
      'box-shadow: 0 4px 16px rgba(0,0,0,0.12)',
      'z-index: ' + (window.__devtoolTokens ? window.__devtoolTokens.z.panel : 2147483644),
      'display: flex',
      'flex-direction: column',
      'gap: 6px',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    ].join(';');

    var fieldStyle = document.createElement('style');
    var homeSelector = '[data-palette-home] #__devtool-palette ';
    fieldStyle.textContent = homeSelector + '{position:relative!important;z-index:auto!important}' +
      homeSelector + '[data-palette-bank]{display:flex;flex-direction:row!important;flex-wrap:wrap;' +
      'max-width:100%!important;width:100%!important;padding:4px 8px!important;box-shadow:none!important;border:0!important;border-radius:0!important;z-index:auto!important}' +
      homeSelector + '[data-palette-group]{flex:1 1 144px!important;padding-top:0!important;border-top:none!important}' +
      homeSelector + '[data-palette-group=Type],' + homeSelector + '[data-palette-group=Box]{flex-basis:100%!important;padding-right:32px}' +
      homeSelector + '[data-palette-group=Layout]:has([data-palette-ctl=align-pad]){flex-basis:168px!important}' +
      homeSelector + '[data-palette-group=Opacity]{flex-basis:124px!important;gap:4px!important}' +
      homeSelector + '[data-palette-ctl=delete]{padding-left:4px!important}' +
      homeSelector + '.__devtool-palette-handle,' + homeSelector + '[data-palette-scope]{display:none!important}' +
      '#__devtool-palette input[type=number]::-webkit-inner-spin-button,' +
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
      'font-size:12px;position:absolute;inset:0 auto 0 0;width:16px;display:grid;place-items:center',
      'text-align: center',
      'user-select: none',
      'flex-shrink: 0'
    ].join(';');
    // Keep each related set on one line. Flexible fields share the space
    // left by the grip, swatches and icon buttons.
    var controls = controlsFor(element);
    var groups = {
      Type: ['font-size', 'font-weight-bold', 'font-style-italic', 'color', 'line-height'],
      Box: ['padding', 'border-radius', 'background-color', 'object-fit'],
      Layout: ['display', 'text-align', 'flex-direction', 'align-pad', 'gap'],
      Opacity: ['opacity', 'delete']
    };
    // Buttons have two swatches and no other type controls.
    if (state.elementType === 'button') {
      delete groups.Type;
      groups.Box.push('color');
    }
    Object.keys(groups).forEach(function(name) {
      var group = document.createElement('div');
      group.dataset.paletteGroup = name;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', name);
      group.style.cssText = 'display:flex;align-items:flex-end;gap:6px;flex:none;min-width:0';
      if (name === 'Type' || name === 'Opacity') group.style.gap = '10px';
      groups[name].forEach(function(id) {
        var descriptor = controls.filter(function(d) { return d.id === id; })[0];
        if (!descriptor) return;
        var ctl = group.appendChild(buildControl(descriptor, element));
        var field = ctl.querySelector('input,select');
        if (descriptor.kind === 'alignpad') {
          // The open pad needs a full line of its own.
          group.style.flexWrap = 'wrap';
          var pad = ctl.lastChild;
          ctl.style.cssText += ';flex-direction:column;align-items:flex-start;gap:2px';
          var column = document.createElement('div');
          column.style.cssText = 'display:flex;flex-direction:column;gap:2px';
          column.appendChild(ctl.firstChild);
          column.appendChild(ctl.firstChild);
          ctl.style.display = 'contents';
          ctl.insertBefore(column, pad);
          pad.style.order = '1';
          pad.style.flexBasis = '100%';
          pad.style.justifyContent = 'center';
        } else if (id === 'opacity') {
          ctl.style.cssText += ';flex:1;min-width:0;display:grid;grid-template-columns:auto 1fr;gap:2px 6px';
          ctl.firstChild.style.gridColumn = '1 / -1';
          var slider = document.createElement('input');
          slider.type = 'range';
          slider.min = field.min;
          slider.max = field.max;
          slider.step = field.step;
          slider.value = field.value;
          slider.setAttribute('aria-label', 'Opacity slider');
          slider.style.cssText = 'min-width:0;width:100%;height:28px;margin:0;accent-color:' + paletteTheme.primary;
          slider.oninput = function() {
            field.value = slider.value;
            field.dispatchEvent(new Event('input', { bubbles: true }));
          };
          field.addEventListener('input', function() { slider.value = field.value; });
          ctl.appendChild(slider);
        } else if (id === 'delete') {
          ctl.style.paddingLeft = '10px';
          ctl.style.borderLeft = '1px solid #cbd5e1';
        } else if (field) {
          ctl.style.cssText += ';flex-direction:column;align-items:flex-start;gap:2px';
          if (descriptor.kind !== 'swatch') {
            ctl.style.cssText += ';flex:1 1 0;min-width:0';
            field.style.cssText += ';align-self:stretch;flex:none;min-inline-size:0;max-width:100%;box-sizing:border-box';
            if (name !== 'Type') field.style.width = '100%';
          }
        }
      });
      if (!group.childElementCount) return;
      if (!bank.childElementCount) bank.appendChild(handle);
      else group.style.cssText += ';padding-top:6px;border-top:1px solid ' + paletteTheme.border;
      bank.appendChild(group);
    });
    state.paletteEl = palette;

    // Mount into the devtool shadow root (style isolation from host page);
    // falls back to document.body when shadow-root.js is unavailable.
    var mount = pageDom.agntRoot(); // agnt's own UI root, not the page
    installDock(palette, bank, element);
    showScopeBadge();
    var home = mount.querySelector('[data-palette-home]');
    var toggle = mount.querySelector('[data-palette-float]');
    function place() {
      if (toggle) {
        var actions = mount.querySelector('[data-style-actions]');
        if (home && actions) {
          if (floating) actions.insertBefore(toggle, actions.firstChild);
          else home.appendChild(toggle);
        }
        toggle.textContent = floating ? '↙' : '↗';
        toggle.setAttribute('aria-pressed', String(floating));
        toggle.style.background = floating ? activeFill : paletteTheme.surface;
        toggle.style.color = floating ? activeText : paletteTheme.text;
        toggle.title = floating ? 'Return the quick palette to the panel' : 'Float the quick palette beside the selection';
      }
      palette.undock();
      palette.style.left = palette.style.top = '';
      state.userMoved = false;
      (home && !floating ? home : mount).appendChild(palette);
    }
    palette.toggleFloat = function() {
      floating = !floating;
      try { window.localStorage.setItem(floatKey, floating ? '1' : '0'); } catch (e) { /* session only */ }
      place();
      repositionToElement();
    };
    place();

    // Measure the full bank after mounting, including wrapped controls.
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
      state.paletteEl.undock();
      if (state.paletteEl.panelObserver) state.paletteEl.panelObserver.disconnect();
      if (state.paletteEl.observer) state.paletteEl.observer.disconnect();
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('palette-align');
      var home = state.paletteEl.closest('[data-palette-home]');
      var toggle = home && home.querySelector('[data-palette-float]');
      if (toggle) {
        var actions = home.parentElement.querySelector('[data-style-actions]');
        actions.insertBefore(toggle, actions.firstChild);
      }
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

  function installDock(palette, bank, element) {
    var pill = document.createElement('button');
    pill.type = 'button';
    pill.dataset.palettePill = '';
    pill.title = 'Quick style palette';
    pill.style.cssText = 'display:none;align-items:center;gap:6px;width:62px;height:28px;box-sizing:border-box;padding:0 6px;border-radius:99px;cursor:pointer;font:500 12px system-ui,sans-serif;box-shadow:0 4px 12px #0002;border:1px solid #79889c;color:' + paletteTheme.text + ';background:' + paletteTheme.surface;
    var label = document.createElement('span');
    label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    label.textContent = 'Quick';
    var chip = document.createElement('span');
    chip.dataset.paletteBackground = '';
    chip.style.cssText = 'width:16px;height:16px;border-radius:3px;border:1px solid #79889c';
    palette.refreshBackground = function() {
      var color = computedValue(element, 'backgroundColor');
      var image = computedValue(element, 'backgroundImage');
      var transparent = !color || color === 'transparent' || /^rgba\(.*,[ ]*0\)$/.test(color);
      chip.style.backgroundColor = color;
      chip.style.backgroundImage = image && image !== 'none' ? image : transparent ?
        'repeating-conic-gradient(#cbd5e1 0% 25%, white 0% 50%)' : 'none';
      chip.style.backgroundSize = transparent && (!image || image === 'none') ? '8px 8px' : 'cover';
    };
    palette.refreshBackground();
    pill.appendChild(label);
    chip.style.display = 'none';
    pill.appendChild(chip);
    pill.appendChild(document.createTextNode('▾'));
    palette.insertBefore(pill, bank);
    var timer, expanded = false, slot;
    function expand(on) {
      clearTimeout(timer);
      if (!palette.hasAttribute('data-docked')) return;
      expanded = on;
      bank.style.visibility = on ? 'visible' : 'hidden';
      pill.setAttribute('aria-expanded', String(on));
      var stack = window.__devtoolOverlayStack;
      if (stack) {
        stack.pop('palette-expand');
        if (on) stack.push('palette-expand', function() { expand(false); });
      }
    }
    pill.onfocus = pill.onclick = function() { expand(true); };
    palette.onmouseenter = function() {
      clearTimeout(timer);
      if (!expanded) timer = setTimeout(function() { expand(true); }, 120);
    };
    palette.onmouseleave = function() {
      clearTimeout(timer);
      timer = setTimeout(function() {
        if (!palette.contains(palette.getRootNode().activeElement) || pill === palette.getRootNode().activeElement) expand(false);
      }, 200);
    };
    palette.onfocusout = function(e) { if (!palette.contains(e.relatedTarget)) expand(false); };
    palette.undock = function() {
      expand(false);
      if (slot) slot.style.display = 'none';
      palette.removeAttribute('data-docked');
      pill.style.display = 'none';
      bank.style.position = 'relative';
      bank.style.visibility = '';
      bank.style.left = bank.style.top = bank.style.right = bank.style.maxHeight = bank.style.overflowY = '';
    };
    palette.dock = function(panel, p, map, guards) {
      slot = panel && panel.querySelector('[data-palette-slot]');
      var x = p ? p.right - 70 : 64, y = p ? p.top - 40 : window.innerHeight - 48;
      var above = { left:x, top:y, right:x + 62, bottom:y + 28 };
      var inside = p && (p.top < 56 || map.full || map.content.concat(guards).some(function(r) { return intersects(above, r); }));
      if (slot) slot.style.display = inside ? 'block' : 'none';
      if (inside && slot) {
        var box = slot.getBoundingClientRect();
        if (box.width) x = box.left;
        y = box.top || p.top + 6;
      }
      palette.dataset.docked = inside ? 'inside' : p ? 'above' : 'corner';
      palette.style.left = x + 'px';
      palette.style.top = y + 'px';
      pill.style.display = 'flex';
      palette.refreshBackground();
      bank.style.position = 'absolute';
      bank.style.left = p ? 'auto' : '0';
      bank.style.right = p ? (inside ? x + 62 - p.right + 8 : 0) + 'px' : 'auto';
      bank.style.top = (p ? (inside ? 34 : 48) : -bank.offsetHeight) + 'px';
      if (palette.syncSheet && palette.syncSheet()) return;
      if (p) {
        bank.style.maxHeight = Math.max(0, p.bottom - y - parseFloat(bank.style.top) - 8) + 'px';
        bank.style.overflowY = 'auto';
      }
      if (!expanded && bank.contains(palette.getRootNode().activeElement)) expand(true);
      bank.style.visibility = expanded ? 'visible' : 'hidden';
      pill.setAttribute('aria-expanded', String(expanded));
    };
    var panel = pageDom.agntRoot().querySelector('#__devtool-style-panel');
    if (panel && window.MutationObserver) {
      palette.syncSheet = function() {
        var sheet = pageDom.agntRoot().querySelector('[data-menu-mode=sheet]');
        var pseudo = /::(?:before|after)$/.test(state.scopeLabel);
        var hide = pseudo || !!sheet;
        palette.style.display = hide ? 'none' : '';
        if (hide) {
          expand(false);
          if (slot) slot.style.display = 'none';
        }
        return hide;
      };
      palette.panelObserver = new MutationObserver(function(records) {
        function hasSheet(node) {
          return node.nodeType === 1 && (node.dataset.menuMode === 'sheet' || node.querySelector('[data-menu-mode=sheet]'));
        }
        if (records.some(function(record) {
          return record.target === panel || record.attributeName === 'data-menu-mode' ||
            Array.prototype.some.call(record.addedNodes, hasSheet) || Array.prototype.some.call(record.removedNodes, hasSheet);
        }) && !palette.syncSheet()) scheduleReposition();
      });
      palette.panelObserver.observe(panel, { attributes:true, attributeFilter:['style'], childList:true });
      palette.panelObserver.observe(pageDom.agntRoot(), {attributes:true, attributeFilter:['data-menu-mode'], childList:true, subtree:true});
    }
    if (window.ResizeObserver) {
      palette.observer = new ResizeObserver(scheduleReposition);
      palette.observer.observe(bank);
      if (panel) palette.observer.observe(panel);
    }
  }

  function repositionToElement() {
    var palette = state.paletteEl;
    if (!palette || !palette.isConnected || !pageDom.doc() || !state.selectedElement || state.userMoved || state.dragging) return;
    if (palette.syncSheet && palette.syncSheet()) return;
    if (palette.parentElement && palette.parentElement.hasAttribute('data-palette-home')) return;
    var bank = palette.querySelector('[data-palette-bank]');
    var targets = getSelectedElements().filter(function(el) { return el && el.isConnected; }).map(visualTarget);
    var rects = targets.map(function(el) { return el.getBoundingClientRect(); });
    var root = pageDom.agntRoot();
    var panel = root.querySelector('#__devtool-style-panel');
    var p = panel && panel.getBoundingClientRect();
    if (p && !p.width) p = null;
    var obstacles = [];
    var ring = root.querySelector('#__devtool-activity-ring');
    if (ring) obstacles.push(ring.parentNode.getBoundingClientRect());
    var ui = root.querySelectorAll('[data-menu-mode],[data-unit-menu]');
    for (var i = 0; i < ui.length; i++) {
      var r = ui[i].getBoundingClientRect();
      if (r.width && r.height) obstacles.push(r);
    }
    var map = obstacleMap(targets, window.innerWidth, window.innerHeight);
    var pos = computeMultiPosition(rects, window.innerWidth, window.innerHeight, bank.scrollHeight ? bank.scrollHeight + 2 : PALETTE_HEIGHT_GUESS,
      p ? obstacles.concat(p) : obstacles, targets, bank.offsetWidth, map);
    if (!pos) return palette.dock(panel, p, map, obstacles.concat(rects));
    if (palette.hasAttribute('data-docked')) palette.undock();
    palette.style.left = pos.x + 'px';
    palette.style.top = pos.y + 'px';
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
    state.scrollResizeHandler = scheduleReposition;
    window.addEventListener('scroll', state.scrollResizeHandler, true);
    window.addEventListener('resize', state.scrollResizeHandler);

    handle.ondblclick = function() {
      state.userMoved = false;
      state.userPos = null;
      repositionToElement();
    };
    // Drag from the handle.
    handle.addEventListener('mousedown', function(e) {
      e.preventDefault();
      state.dragging = true;
      var rect = handle.parentNode.getBoundingClientRect();
      if (state.paletteEl.hasAttribute('data-docked')) {
        state.paletteEl.undock();
        state.paletteEl.style.left = rect.left + 'px';
        state.paletteEl.style.top = rect.top + 'px';
      }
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
    if (/^background/.test(property)) state.paletteEl.refreshBackground();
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
        showNumber(input, descriptor, state.selectedElement, shownV);
        var slider = ctls[i].querySelector('input[type=range]');
        if (slider) slider.value = input.value;
      } else if (input.tagName === 'INPUT' && input.type === 'color') {
        showSwatch(input, state.selectedElement, descriptor.prop);
      } else if (input.tagName === 'SELECT') {
        if (descriptor.prop === 'display') showDisplay(input, state.selectedElement);
        else input.value = shownV;
      } else if (input.tagName === 'BUTTON' && descriptor.kind === 'toggle') {
        var on = toggleOn(descriptor, state.selectedElement);
        input.style.background = on ? activeFill : paletteTheme.surface;
        input.style.color = on ? activeText : paletteTheme.text;
      }
    }
  }

  // showScopeBadge: while the style editor edits a state or a width, the
  // palette says so, since its edits go there too.
  function showScopeBadge() {
    if (!state.paletteEl) return;
    var pseudo = /::(?:before|after)$/.test(state.scopeLabel);
    state.paletteEl.style.display = pseudo ? 'none' : '';
    if (state.paletteEl.syncSheet) state.paletteEl.syncSheet();
    Array.prototype.forEach.call(state.paletteEl.querySelectorAll('[data-palette-group]'), function(group) {
      group.style.display = pseudo ? 'none' : 'flex';
      group.inert = pseudo;
    });
    state.paletteEl.querySelector('[data-palette-background]').hidden = pseudo;
    var b = state.paletteEl.querySelector('[data-palette-scope]');
    var count = getSelectedElements().length;
    if (!state.scopeLabel && count < 2) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement('span');
      b.dataset.paletteScope = 'true';
      b.style.cssText = 'flex-basis:100%;height:22px;line-height:22px;padding:0 8px;border-radius:6px;font-size:11px;font-weight:600;color:' + (paletteTheme.accentFg || paletteTheme.text) + ';background:' + (paletteTheme.accentBg || paletteTheme.surface) + ';font-family:inherit';
      var bank = state.paletteEl.querySelector('[data-palette-bank]');
      bank.insertBefore(b, bank.firstChild);
    }
    b.textContent = pseudo ? 'Edit ' + state.scopeLabel + ' in the panel' : state.scopeLabel ? 'Editing ' + state.scopeLabel : count + ' selected';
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
        scheduleReposition();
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
