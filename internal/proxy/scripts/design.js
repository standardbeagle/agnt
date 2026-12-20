// Design Iteration Module
// Enables iterative design exploration by selecting elements and generating alternatives

(function() {
  'use strict';

  // The host page, read only through window.__devtool_page (page-dom.js):
  // the host app's document via __devtool_context, light DOM, agnt's own
  // injection excluded. See TestAuditorsReadThePageThroughPageDom.
  var pageDom = window.__devtool_page;

  // Use getters to ensure modules are available at call time, not at parse time
  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }

  // notify surfaces a deterministic browser toast so the developer always sees
  // design-mode activity even when the heavy lifting (DESIGN.md + alternatives)
  // happens asynchronously on the agent side. Guarded — degrades silently if the
  // toast module is not loaded.
  function notify(message, kind) {
    try {
      var t = window.__devtool_toast;
      if (!t) return;
      (t[kind || 'info'] || t.info)(message, 'Design mode');
    } catch (e) { /* toast unavailable — non-fatal */ }
  }

  // State
  var state = {
    isActive: false,
    selectedElement: null, // DOM element
    selector: null,        // CSS selector
    xpath: null,           // XPath for robustness
    originalHTML: '',
    currentIndex: 0,
    alternatives: [],      // Array of HTML strings
    contextHTML: '',       // Parent context for LLM
    metadata: null,        // Element metadata
    chatHistory: [],       // Chat messages about this element
    slot: null,            // Parent container geometry the alternative must fit
    exemplars: null,       // Same-signature components elsewhere on the page
    pageColors: null,      // Every distinct colour the page renders (clash check)
    swap: null,            // In-place swap: {target, clone, observer}
    overlay: null,         // Selection overlay
    controls: null         // Navigation controls UI
  };

  // Declarative publish variants are kept separate from HTML alternatives.
  // The variant engine owns validation and DOM mutation; design mode only
  // provides a small import/export bridge for authoring hand-off.
  var importedVariantSet = null;
  var importedVariantEngine = null;

  function cloneJSON(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function importVariantSet(variantSet, routeBinding, opts) {
    var api = window.__variantEngine;
    if (!api || typeof api.create !== 'function') {
      throw new Error('[Design] Variant engine not available');
    }
    var snapshot = cloneJSON(variantSet);
    var next = api.create(cloneJSON(snapshot), routeBinding || { when: 'any' }, opts || {});
    if (importedVariantEngine) importedVariantEngine.destroy();
    importedVariantSet = snapshot;
    importedVariantEngine = next;
    return { success: true, variantIds: next.variantIds() };
  }

  function exportVariantSet() {
    return importedVariantSet ? cloneJSON(importedVariantSet) : null;
  }

  function applyVariant(variantId) {
    if (!importedVariantEngine) throw new Error('[Design] No VariantSet imported');
    importedVariantEngine.apply(variantId);
  }

  function revertVariant() {
    if (importedVariantEngine) importedVariantEngine.revert();
  }


  // ── Kit ─────────────────────────────────────────────────────────────────────
  // agnt's own chrome comes from ui-tokens.js / ui-kit.js: colour roles as
  // var(--agnt-*) references (they follow the host page's light or dark
  // scheme live, so nothing rebuilds on a theme change), the type ramp, the
  // motion tokens, the floating material, and the kit primitives (mode shell,
  // buttons, chips, status row, stepper, spotlight). Only the previewed
  // element uses the page's own fonts and colours.
  function kit() { return window.__devtoolKit || null; }
  function tok() { return window.__devtoolTokens || null; }
  function activity() { return window.__devtool_activity || null; }
  var designZ = window.__devtoolTokens ? window.__devtoolTokens.z :
    { highlight: 2147483640, overlay: 2147483642, annotation: 2147483643, panel: 2147483644, critical: 2147483647 };
  function cv(key) { var t = tok(); return (t && t.vars && t.vars[key]) || 'currentColor'; }
  function typeCss(role) { var t = tok(); return t ? t.typeCss(role) : 'font: 13px/18px system-ui, sans-serif;'; }
  function material(level) { var t = tok(); return t ? t.material(level) : 'background: Canvas; color: CanvasText; border: 1px solid GrayText;'; }
  function dur(name) { var t = tok(); return 'var(--agnt-dur-' + name + ', ' + (t ? t.dur[name] : 180) + 'ms)'; }
  function ease(name) { var t = tok(); return 'var(--agnt-ease-' + name + ', ' + (t ? t.ease[name] : 'ease') + ')'; }
  function easeRaw(name) { var t = tok(); return t ? t.ease[name] : 'ease'; }
  function reduceMotion() { try { return !!tok().motion().reduce; } catch (e) { return false; } }
  // mountRoot: agnt's OWN UI root (the panel mounts there), not the page.
  function mountRoot() { return pageDom.agntRoot(); }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function clip(s, n) { s = norm(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function div(cls) { var d = document.createElement('div'); if (cls) d.className = cls; return d; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  // Start design mode - enable element selection
  function start() {
    if (state.isActive) return;
    state.isActive = true;
    // No toast: the selection overlay's own instruction bar is the visible
    // signal, and it sits where the user is looking.
    showSelectionOverlay();
  }

  // Stop design mode
  function stop() {
    if (!state.isActive) return;
    state.isActive = false;
    hideSelectionOverlay();
    hideControls();
    clearSelection();
  }

  // Show overlay for element selection. The hover box glides between
  // elements; the tag names what the element IS and how many look like it
  // (a component with siblings of the same shape is a good target).
  function showSelectionOverlay() {
    var K = kit();
    var overlay = document.createElement('div');
    overlay.id = '__devtool-design-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:' + designZ.critical + ';cursor:crosshair;background:transparent';

    var highlight = document.createElement('div');
    highlight.id = '__devtool-design-highlight';
    highlight.style.cssText = 'position:absolute;box-sizing:border-box;border:2px solid ' + cv('accentFg') + ';background:' + cv('accentBg') +
      ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ';pointer-events:none;border-radius:8px;display:none;' +
      'transition:left 80ms linear,top 80ms linear,width 80ms linear,height 80ms linear';
    overlay.appendChild(highlight);

    var tooltip = document.createElement('div');
    tooltip.id = '__devtool-design-tooltip';
    tooltip.style.cssText = 'position:absolute;box-sizing:border-box;padding:4px 8px;border-radius:6px;pointer-events:none;display:none;' +
      'white-space:nowrap;' + material('raised') + typeCss('mono');
    overlay.appendChild(tooltip);

    // Instruction bar: a sentence plus kbd chips, never inline prose.
    var instructions = document.createElement('div');
    instructions.id = '__devtool-design-instructions';
    instructions.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);display:inline-flex;align-items:center;gap:12px;' +
      'padding:8px 14px;border-radius:999px;' + material('floating') + typeCss('control') + 'z-index:' + designZ.critical;
    var lead = document.createElement('span');
    lead.textContent = 'Click an element to redesign it';
    instructions.appendChild(lead);
    if (K) {
      var esc = document.createElement('span');
      esc.style.cssText = 'display:inline-flex;align-items:center;gap:6px;color:' + cv('textSecondary');
      esc.appendChild(K.kbd('Escape'));
      esc.appendChild(document.createTextNode('Cancel'));
      instructions.appendChild(esc);
    } else {
      lead.textContent += ' · Esc to cancel';
    }
    overlay.appendChild(instructions);

    var hoveredElement = null;
    // rAF-batch layout reads triggered by mousemove. We capture the latest
    // pointer coords into pendingMove and defer the elementFromPoint +
    // getBoundingClientRect work to the next animation frame. Multiple
    // mousemove events within the same frame coalesce to a single layout
    // read. rafId is cancelled on overlay teardown (see hideSelectionOverlay).
    var rafId = 0;
    var pendingMove = null;

    function processPendingMove() {
      rafId = 0;
      var move = pendingMove;
      pendingMove = null;
      if (!move) return;

      overlay.style.pointerEvents = 'none';
      // Raw hit test on the host document: over agnt's own panel the answer
      // is agnt's node (ignored below), never the page element under it.
      var el = pageDom.doc().elementFromPoint(move.x, move.y);
      overlay.style.pointerEvents = 'auto';

      // Ignore devtool elements
      if (!el || (el.id && el.id.startsWith('__devtool'))) {
        highlight.style.display = 'none';
        tooltip.style.display = 'none';
        hoveredElement = null;
        return;
      }

      hoveredElement = el;
      var rect = el.getBoundingClientRect();

      highlight.style.display = 'block';
      highlight.style.left = (rect.left - 2) + 'px';
      highlight.style.top = (rect.top - 2) + 'px';
      highlight.style.width = (rect.width + 4) + 'px';
      highlight.style.height = (rect.height + 4) + 'px';

      tooltip.textContent = describeElement(el, rect);
      tooltip.style.display = 'block';
      tooltip.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 340)) + 'px';
      tooltip.style.top = (rect.top >= 36 ? rect.top - 32 : rect.bottom + 8) + 'px';
    }

    overlay.addEventListener('mousemove', function(e) {
      pendingMove = { x: e.clientX, y: e.clientY };
      if (rafId) return; // already scheduled; coalesce into pending frame
      rafId = requestAnimationFrame(processPendingMove);
    });

    // Expose teardown for hideSelectionOverlay so we cancel any pending frame
    overlay.__devtoolCancelRaf = function() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pendingMove = null;
    };

    overlay.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();

      if (hoveredElement) {
        selectElement(hoveredElement);
      }
    });

    // Escape dismissal via the shared overlay stack (ui-tokens.js) so only
    // the top-most devtool surface closes per keypress; local listener is
    // the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('design-select', stop);
    } else {
      var handleEscape = function(e) {
        if (e.key === 'Escape') {
          stop();
          document.removeEventListener('keydown', handleEscape);
        }
      };
      document.addEventListener('keydown', handleEscape);
      overlay.__devtoolEscapeFallback = handleEscape;
    }

    state.overlay = overlay;
    // Mount into the devtool shadow root when available (style isolation);
    // document.elementFromPoint hit-testing still resolves page elements
    // because the overlay toggles its own pointer-events during reads.
    mountRoot().appendChild(overlay);
  }

  // describeElement is the hover label:
  // `div.card · 324 × 136 · grid item 1 of 3 · 2 similar`.
  function describeElement(el, rect) {
    var label = el.tagName.toLowerCase();
    var cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean);
    if (el.id) label += '#' + el.id;
    else if (cls.length) label += '.' + cls.slice(0, 2).join('.');
    var parts = [label, Math.round(rect.width) + ' × ' + Math.round(rect.height)];
    var parent = el.parentElement;
    if (parent) {
      var d = '';
      try { d = pageDom.computed(parent).display || ''; } catch (e) { d = ''; }
      var kids = parent.children;
      if ((d.indexOf('grid') !== -1 || d.indexOf('flex') !== -1) && kids.length > 1) {
        var pos = Array.prototype.indexOf.call(kids, el) + 1;
        parts.push((d.indexOf('grid') !== -1 ? 'grid' : 'flex') + ' item ' + pos + ' of ' + kids.length);
      }
      if (cls.length) {
        var similar = 0;
        for (var i = 0; i < kids.length; i++) {
          if (kids[i] !== el && kids[i].tagName === el.tagName && kids[i].classList && kids[i].classList.contains(cls[0])) similar++;
        }
        if (similar) parts.push(similar + ' similar');
      }
    }
    return parts.join(' · ');
  }

  // Hide selection overlay
  function hideSelectionOverlay() {
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.pop('design-select');
    }
    if (state.overlay) {
      if (typeof state.overlay.__devtoolCancelRaf === 'function') {
        state.overlay.__devtoolCancelRaf();
      }
      if (state.overlay.__devtoolEscapeFallback) {
        document.removeEventListener('keydown', state.overlay.__devtoolEscapeFallback);
        state.overlay.__devtoolEscapeFallback = null;
      }
      if (state.overlay.parentNode) {
        state.overlay.parentNode.removeChild(state.overlay);
      }
      state.overlay = null;
    }
  }

  // targetName is the human name of the selection for the ring tag and the
  // header: a stat card's own label ("Revenue"), else an aria-label or
  // heading, else tag.class.
  function targetName(el) {
    if (!el) return '';
    var mp = metricParts(el);
    if (mp) return clip(mp.label.textContent, 24);
    var al = el.getAttribute && el.getAttribute('aria-label');
    if (al) return clip(al, 24);
    var h = el.querySelector && el.querySelector('h1, h2, h3, h4, h5, h6, legend, caption');
    if (h && norm(h.textContent)) return clip(h.textContent, 24);
    var cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean)[0];
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  }

  // Select an element for design iteration
  function selectElement(element) {
    if (!element) return;
    removeSwap();

    // Hide selection overlay
    hideSelectionOverlay();

    // Store element reference
    state.selectedElement = element;
    state.selector = getUtils().generateSelector(element);
    state.xpath = generateXPath(element);
    state.originalHTML = element.innerHTML;
    state.currentIndex = 0;
    state.alternatives = [element.innerHTML]; // Start with original

    // Capture context (parent with siblings)
    state.contextHTML = captureContext(element);

    // Capture metadata
    state.metadata = {
      tag: element.tagName.toLowerCase(),
      id: element.id || null,
      classes: Array.from(element.classList),
      attributes: captureAttributes(element),
      text: element.textContent.trim().substring(0, 100),
      rect: {
        width: element.offsetWidth,
        height: element.offsetHeight
      }
    };

    // Reset chat history and per-alternative metadata (index 0 = original)
    state.chatHistory = [];
    state.altMeta = [{ label: 'original', note: 'Original' }];

    // Extract the proxied app's design tokens so generated alternatives stay
    // on-scheme. Best-effort: never throws, returns null when nothing usable.
    var extracted = extractScheme(element);
    state.scheme = extracted.scheme;
    state.pageColors = extracted.colors;
    state.roles = extracted.roles || {};

    // Slot geometry + same-signature exemplars elsewhere on the page: what the
    // alternative must fit, and the house grammar it should vary within.
    state.slot = captureSlot(element);
    state.exemplars = captureExemplars(element);
    // What the fit and meaning guards compare every option with: the
    // original's measured box and line counts, and what a stat card says.
    state.origGeom = captureGeom(element);
    state.facts = metricFacts(element);
    state.name = targetName(element);
    state.fit = {};
    state.meaning = {};
    state.shipRequested = {};
    state.navSinceSend = false;

    // OID-primary locator: stamp a stable data-devtool-oid so preview/apply
    // resolve the target by oid, not a brittle nth-of-type selector that React
    // re-renders invalidate.
    try {
      var os = window.__devtool_override_store;
      state.oid = (os && os.ensureOID) ? os.ensureOID(element) : null;
    } catch (e) { state.oid = null; }
    if (!state.previewMode) state.previewMode = 'inplace';

    // Instant options: restyles built only from the page's own tokens, so the
    // user sees on-scheme alternatives swapped in before the agent replies.
    var instant = buildInstantVariants(element, state.scheme);
    for (var v = 0; v < instant.length; v++) {
      state.alternatives.push(instant[v].html);
      state.altMeta.push({ label: 'instant', name: instant[v].name, note: instant[v].note, style: instant[v].style });
      state.meaning[state.alternatives.length - 1] = contentChanges(instant[v].html);
    }
    if (instant.length) state.currentIndex = 1;

    // Open the panel and re-hydrate any alternatives that survived an HMR
    // recompile.
    state.refusals = [];
    state.guardCollapsed = false;
    state.pendingRequest = null;
    state.status = null;
    state.receipt = null;
    ensurePanel();
    restorePersisted();

    // The agent message goes out immediately: it is the slow leg, so nothing
    // (screenshots, rasterising) may sit in front of it. Its outcome is the
    // panel's status line (no toast): sent, or visibly not sent, and then
    // what the proxy said became of it (panel_ack).
    var ref = sendDesignState(instant);
    var lead = instant.length ? plural(instant.length, 'instant option') + ' ready' : 'Page scheme captured';
    if (ref) {
      state.pendingRequest = { kind: 'design', ref: ref, lead: lead, base: state.alternatives.length, at: Date.now() };
      setStatus(lead + ' · request sent to your AI', 'agent');
    } else {
      setStatus(lead + ' · not sent, agnt is not connected', 'danger');
    }
    renderPreview();

    // Design mode is chat-only iteration: the AI preview panel drives the
    // redesign. The inline quick-style palette (p/bg/op/disp bar) belongs to
    // Inspect mode, not Design — so we deliberately do not fire the palette
    // selection event here. Inspect mode reaches the palette via
    // style-editor.open() instead.
  }

  // Generate XPath for element
  function generateXPath(element) {
    if (element.id) {
      return '//*[@id="' + element.id + '"]';
    }

    var path = '';
    var node = element;

    while (node && node.nodeType === Node.ELEMENT_NODE) {
      var index = 0;
      var sibling = node.previousSibling;

      while (sibling) {
        if (sibling.nodeType === Node.ELEMENT_NODE && sibling.nodeName === node.nodeName) {
          index++;
        }
        sibling = sibling.previousSibling;
      }

      var tagName = node.nodeName.toLowerCase();
      var pathIndex = index > 0 ? '[' + (index + 1) + ']' : '';
      path = '/' + tagName + pathIndex + path;

      node = node.parentNode;
    }

    return path;
  }

  // captureContext summarises the parent: its opening tag, the target in full
  // (marked data-design-target), and up to CONTEXT_SIBLING_CAP siblings as
  // tag/class/id stubs. Built as a string: deep-cloning the parent and
  // rewriting each sibling cost seconds on long lists.
  var CONTEXT_SIBLING_CAP = 30;
  function captureContext(element) {
    var parent = element.parentElement;
    if (!parent) return '';
    var tag = parent.tagName.toLowerCase();
    var shell = parent.cloneNode(false).outerHTML;
    var parts = [shell.slice(0, shell.length - ('</' + tag + '>').length)];
    var kids = parent.children, stubs = 0, skipped = 0;
    for (var i = 0; i < kids.length; i++) {
      var child = kids[i];
      if (child === element) {
        var marked = element.cloneNode(true);
        marked.setAttribute('data-design-target', 'true');
        parts.push(marked.outerHTML);
        continue;
      }
      if (stubs >= CONTEXT_SIBLING_CAP) { skipped++; continue; }
      stubs++;
      var ctag = child.tagName.toLowerCase();
      var stub = '<' + ctag;
      if (typeof child.className === 'string' && child.className) stub += ' class="' + child.className + '"';
      if (child.id) stub += ' id="' + child.id + '"';
      parts.push(stub + '>...</' + ctag + '>');
    }
    if (skipped) parts.push('<!-- ' + skipped + ' more siblings -->');
    parts.push('</' + tag + '>');
    return parts.join('');
  }

  // Capture relevant attributes
  function captureAttributes(element) {
    var attrs = {};
    var relevantAttrs = ['href', 'src', 'type', 'placeholder', 'alt', 'title', 'role', 'aria-label'];

    relevantAttrs.forEach(function(name) {
      if (element.hasAttribute(name)) {
        attrs[name] = element.getAttribute(name);
      }
    });

    return attrs;
  }

  // ── Non-invasive preview panel ──────────────────────────────────────────────
  // Three modes. In place (default) swaps the alternative into the page beside
  // the hidden target (see swapInPlace). Side-by-side and overlay render it in a
  // frame carrying the page CSS. None of them writes into the framework-owned
  // target subtree: React/HMR reconciliation would wipe it.

  // resolveTarget: OID-primary. nth-of-type selectors break the instant React
  // re-renders, so the stable data-devtool-oid is the authoritative locator.
  function resolveTarget() {
    var os = window.__devtool_override_store;
    if (state.oid && os && os.OID_ATTR) {
      var byOid = pageDom.query('[' + os.OID_ATTR + '="' + state.oid + '"]');
      if (byOid) return byOid;
    }
    if (state.selector) {
      try { var bySel = pageDom.query(state.selector); if (bySel) return bySel; } catch (e) {}
    }
    return (state.selectedElement && state.selectedElement.isConnected) ? state.selectedElement : null;
  }

  // collectPageCSS clones the page's stylesheet <link>s and inline <style>s into
  // a string suitable for an <iframe srcdoc> <head>, so the redesign preview
  // renders with the real site CSS instead of bare unstyled HTML. <base> makes
  // relative url()/href resolve against the page origin.
  function collectPageCSS() {
    var parts = ['<base href="' + location.origin + location.pathname + '">'];
    try {
      var links = pageDom.queryAll('link[rel~="stylesheet"][href]');
      for (var i = 0; i < links.length; i++) {
        parts.push('<link rel="stylesheet" href="' + links[i].href + '">');
      }
      var styles = pageDom.queryAll('style');
      for (var j = 0; j < styles.length; j++) {
        // Skip our own injected panels/overlays.
        if (styles[j].closest && styles[j].closest('#__devtool-design-panel')) continue;
        parts.push('<style>' + styles[j].textContent + '</style>');
      }
    } catch (e) { /* best-effort */ }
    return parts.join('\n');
  }

  // captureSegment rasterises the live selected element (with its real CSS) to a
  // PNG data URL via html2canvas, so the agent message can carry a screenshot of
  // exactly what the user is redesigning. Fully guarded; yields null on failure.
  function captureSegment(cb) {
    var t = visibleTarget();
    if (!t) { cb(null); return; }
    // html2canvas is loaded on demand; ensure it before rasterising.
    if (typeof window.html2canvas !== 'function') {
      if (typeof window.__devtool_ensureHtml2canvas === 'function') {
        window.__devtool_ensureHtml2canvas().then(function () { captureSegment(cb); }, function () { cb(null); });
      } else {
        cb(null);
      }
      return;
    }
    try {
      var r = t.getBoundingClientRect();
      window.html2canvas(t, {
        allowTaint: true, useCORS: true, logging: false,
        backgroundColor: null,
        width: Math.ceil(r.width), height: Math.ceil(r.height),
        scale: Math.min(2, window.devicePixelRatio || 1)
      }).then(function (canvas) {
        try { cb(canvas.toDataURL('image/png')); } catch (e) { cb(null); }
      }).catch(function () { cb(null); });
    } catch (e) { cb(null); }
  }

  // captureSlot records the geometry the alternative must fit: the parent
  // container's box and its layout mode (grid tracks / flex direction / gap).
  // Without it, alternatives are generated for a vacuum.
  function captureSlot(element) {
    try {
      var parent = element && element.parentElement;
      if (!parent) return null;
      var cs = pageDom.computed(parent);
      var slot = {
        parentRect: { width: parent.offsetWidth, height: parent.offsetHeight },
        display: cs.display,
        gap: cs.gap !== 'normal' ? cs.gap : undefined
      };
      if (cs.display.indexOf('grid') !== -1) {
        slot.gridColumns = cs.gridTemplateColumns;
      } else if (cs.display.indexOf('flex') !== -1) {
        slot.flexDirection = cs.flexDirection;
        slot.flexWrap = cs.flexWrap;
      }
      return slot;
    } catch (e) { return null; }
  }

  // captureExemplars finds same-signature components elsewhere on the page —
  // same tag, at least one shared class — and returns up to two truncated
  // outerHTML snippets. Real sibling components anchor variation in the
  // site's own grammar better than tokens alone.
  function captureExemplars(element) {
    try {
      if (!element || !element.tagName) return null;
      var tag = element.tagName.toLowerCase();
      var classes = Array.from(element.classList || []);
      var out = [];
      var all = pageDom.queryAll(tag);
      for (var i = 0; i < all.length && out.length < 2; i++) {
        var el = all[i];
        if (el === element || element.contains(el) || el.contains(element)) continue;
        var shared = classes.some(function (c) { return el.classList.contains(c); });
        if (!shared) continue;
        var html = el.outerHTML;
        if (html && html.length > 20) out.push(html.slice(0, 800));
      }
      return out.length ? out : null;
    } catch (e) { return null; }
  }

  // buildConstraints makes the generation contract explicit: which axes are
  // preserved from the site's scheme, which axes the alternatives should vary
  // on (UX over core UI), and the user's own words as the highest-precedence
  // steer. null when nothing is selected.
  function buildConstraints() {
    if (!state.selectedElement) return null;
    var preserve = [];
    if (state.scheme) {
      ['palette', 'fontFamilies', 'fontSizes', 'spacing', 'radius', 'shadows'].forEach(function (k) {
        if (state.scheme[k]) preserve.push(k);
      });
    }
    var steer = null;
    for (var i = state.chatHistory.length - 1; i >= 0; i--) {
      if (state.chatHistory[i].role === 'user') { steer = state.chatHistory[i].message; break; }
    }
    return {
      preserve: preserve,
      vary: ['layout', 'hierarchy', 'density', 'affordance'],
      steer: steer
    };
  }

  // ── Fit guard ───────────────────────────────────────────────────────────────
  // As strict as the scheme guard, but measured, not parsed: after an option
  // is swapped into the page, its box is compared with the original's in the
  // same slot. An option that overflows sideways, wraps a line onto 3+ lines
  // that was on fewer, squeezes text under 48px, or changes the height by
  // more than 25% is flagged on the page ring, the pager and the panel,
  // never silently accepted. Nothing is flagged when the browser has not
  // laid the option out (no geometry to judge).

  // textLeaves: elements that carry their own text (a direct text node).
  function textLeaves(root) {
    var out = [];
    var all = root.querySelectorAll ? root.querySelectorAll('*') : [];
    var own = function (e) {
      for (var c = e.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3 && c.nodeValue.trim()) return true;
      }
      return false;
    };
    if (root.nodeType === 1 && own(root)) out.push(root);
    for (var i = 0; i < all.length && out.length < 40; i++) {
      if (own(all[i])) out.push(all[i]);
    }
    return out;
  }

  function lineCount(el) {
    var r = el.getBoundingClientRect();
    if (!(r.height > 0)) return 0;
    var cs = pageDom.computed(el);
    var lh = parseFloat(cs.lineHeight);
    if (!(lh > 0)) lh = (parseFloat(cs.fontSize) || 16) * 1.2;
    return Math.max(1, Math.round(r.height / lh));
  }

  function captureGeom(el) {
    try {
      var r = el.getBoundingClientRect();
      var lines = {};
      textLeaves(el).forEach(function (l) {
        var n = lineCount(l);
        if (n) lines[norm(l.textContent)] = n;
      });
      return { width: Math.round(r.width), height: Math.round(r.height), lines: lines };
    } catch (e) { return null; }
  }

  // checkFit(clone) -> [whole-sentence issue] for the option in the slot.
  function checkFit(clone) {
    var o = state.origGeom;
    var issues = [];
    if (!o || !clone) return issues;
    var r = clone.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return issues;
    var w = Math.round(r.width);
    var over = (clone.scrollWidth || 0) - (clone.clientWidth || 0);
    if (clone.clientWidth > 0 && over > 1) issues.push('Runs ' + over + 'px past its ' + w + 'px slot');
    textLeaves(clone).forEach(function (l) {
      var t = norm(l.textContent);
      var n = lineCount(l);
      var was = o.lines[t] || 1;
      if (n >= 3 && n - was >= 2) issues.push('“' + clip(t, 28) + '” wraps onto ' + n + ' lines at ' + w + 'px');
      var lr = l.getBoundingClientRect();
      if (lr.width > 0 && lr.width < 48 && t.length > 4) issues.push('“' + clip(t, 28) + '” is squeezed to ' + Math.round(lr.width) + 'px');
    });
    if (o.height > 0) {
      var h = Math.round(r.height);
      var dh = h - o.height;
      if (Math.abs(dh) / o.height > 0.25) {
        issues.push('Height changes ' + o.height + ' → ' + h + 'px (' + (dh > 0 ? '+' : '−') + Math.round(Math.abs(dh) / o.height * 100) + '%)');
      }
    }
    var seen = {};
    return issues.filter(function (s) { if (seen[s]) return false; seen[s] = true; return true; }).slice(0, 4);
  }

  // ── Meaning guard ───────────────────────────────────────────────────────────
  // A stat card's label, value, change and comparison period are content, not
  // layout. An option that drops or rewrites one of them is flagged ("Comparison
  // changed: vs last week → this week") and needs an explicit "Ship anyway".
  // The period check stands down when the user's own prompt talks about it.
  var PERIOD_RE = /\b(?:vs\.?|versus|compared (?:to|with)|since|this|last|past|per|today|yesterday|ytd|mtd|qtd|yoy|mom|wow)\b/i;

  function periodOf(text) {
    var m = PERIOD_RE.exec(text || '');
    return m ? clip(text.slice(m.index), 28) : '';
  }

  function metricFacts(el) {
    try {
      var mp = metricParts(el);
      if (!mp) return null;
      var d = mp.delta ? norm(mp.delta.textContent) : '';
      var num = (/\d[\d,.]*\s*%?/.exec(d) || [''])[0].replace(/\s+/g, '');
      return {
        label: norm(mp.label.textContent),
        value: norm(mp.value.textContent),
        delta: d,
        deltaNum: num,
        period: periodOf(d),
        up: /[▲↑]/.test(d)
      };
    } catch (e) { return null; }
  }

  function latestSteer() {
    var h = state.chatHistory || [];
    for (var i = h.length - 1; i >= 0; i--) if (h[i].role === 'user') return h[i].message || '';
    return '';
  }

  // contentChanges(html) -> [sentence] for one option's markup.
  function contentChanges(html) {
    var f = state.facts;
    if (!f || typeof html !== 'string') return [];
    var tpl = document.createElement('template');
    tpl.innerHTML = html; // inert: nothing in a template runs or loads
    var leaves = textLeaves(wrapFragment(tpl.content)).map(function (l) { return norm(l.textContent); });
    var text = leaves.join(' ');
    var out = [];
    if (f.label && text.indexOf(f.label) === -1) out.push('Label “' + clip(f.label, 24) + '” is missing');
    if (f.value && text.indexOf(f.value) === -1) out.push('Value ' + clip(f.value, 16) + ' is missing or changed');
    if (f.deltaNum && text.indexOf(f.deltaNum) === -1) out.push('Change “' + clip(f.delta, 28) + '” is missing');
    else if (f.up && /[▼↓]/.test(text) && !/[▲↑]/.test(text)) out.push('Change direction flipped: up → down');
    if (f.period && !/\b(period|comparison|compare|vs|week|month|day|year|quarter)\b/i.test(latestSteer())) {
      var found = '';
      for (var i = 0; i < leaves.length && !found; i++) {
        if (leaves[i] === f.label) continue;
        found = periodOf(leaves[i]);
      }
      if (!found) out.push('Comparison period dropped: “' + f.period + '”');
      else if (found.toLowerCase() !== f.period.toLowerCase()) out.push('Comparison changed: ' + f.period + ' → ' + found);
    }
    return out;
  }

  // wrapFragment gives a template's content one element root to walk.
  function wrapFragment(frag) {
    var d = document.createElement('div');
    d.appendChild(frag.cloneNode(true));
    return d;
  }

  // ── Ship verification ───────────────────────────────────────────────────────
  // "Ship this" is a request, not a result. The receipt only advances on what
  // the page observes: the proxy's ack (sent / saved / not sent), the agent's
  // own actions on the activity bus (working), and, after the page reloads
  // or the element re-renders, a comparison of the real element with the
  // preview the user shipped: content, hierarchy, computed type and size.
  var SHIP_KEY_PREFIX = '__devtool_design:ship:';
  function shipKey() { return SHIP_KEY_PREFIX + location.pathname; }

  function signature(el) {
    var r = el.getBoundingClientRect();
    var leaves = textLeaves(el).slice(0, 20).map(function (l) {
      var cs = pageDom.computed(l);
      return { t: norm(l.textContent), fs: Math.round(parseFloat(cs.fontSize) || 0), fw: String(cs.fontWeight || '') };
    });
    var tags = [];
    var all = el.querySelectorAll('*');
    for (var i = 0; i < all.length && i < 80; i++) tags.push(all[i].tagName.toLowerCase());
    return { text: norm(el.textContent), leaves: leaves, tags: tags.join(' '), width: Math.round(r.width), height: Math.round(r.height) };
  }

  // compareSignature(preview, live) -> [difference sentence]; empty = match.
  function compareSignature(want, got) {
    var out = [];
    if (want.text !== got.text) out.push('Text differs from the preview');
    var byText = {};
    (got.leaves || []).forEach(function (l) { byText[l.t] = l; });
    (want.leaves || []).forEach(function (l) {
      var g = byText[l.t];
      if (!g || out.length >= 4) return;
      if (l.fs && g.fs && l.fs !== g.fs) out.push('“' + clip(l.t, 20) + '” is ' + g.fs + 'px, preview ' + l.fs + 'px');
      else if (l.fw && g.fw && l.fw !== g.fw) out.push('“' + clip(l.t, 20) + '” weight ' + g.fw + ', preview ' + l.fw);
    });
    if (want.tags !== got.tags) out.push('Structure differs from the preview');
    if (want.width > 0 && got.width > 0 && (Math.abs(want.width - got.width) > 2 || Math.abs(want.height - got.height) > 2)) {
      out.push('Size ' + got.width + ' × ' + got.height + 'px, preview ' + want.width + ' × ' + want.height + 'px');
    }
    return out.slice(0, 4);
  }

  function readShipRecord() {
    try { return JSON.parse(sessionStorage.getItem(shipKey()) || 'null'); } catch (e) { return null; }
  }
  function writeShipRecord(rec) {
    try {
      if (rec) sessionStorage.setItem(shipKey(), JSON.stringify(rec));
      else sessionStorage.removeItem(shipKey());
      return true;
    } catch (e) { return false; }
  }

  // ── Design panel ────────────────────────────────────────────────────────────
  // A compact floating panel docked against free space beside the selection.
  //   Header (kit mode shell): grip · Design · [In place | Compare | Side |
  //     Overlay] · Ship this · ×. Escape, focus and Mod+Enter follow the shell
  //     contract; the grip drags the whole panel and pins it.
  //   Option row: ‹ 2 / 5 › · option name · kind chip, the element's name,
  //     and the fit / meaning flags.
  //   Checks: the scheme refusal, the fit guard and the meaning guard, each a
  //     whole-sentence card with the action that fixes it.
  //   Side / Overlay preview, the ship receipt (kit stepper), the composer
  //     (Describe changes…, Send), one whole-sentence status row, and a
  //     footer with the pager and what the options are held to.

  var MODES = [
    { id: 'inplace', label: 'In place', aria: 'In place', key: 'In place: the option replaces the element in the page' },
    { id: 'compare', label: 'Compare', aria: 'Compare with original', key: 'Compare: drag the divider across the element' },
    { id: 'side', label: 'Side', aria: 'Side-by-side', key: 'Side by side at the element’s real width' },
    { id: 'overlay', label: 'Overlay', aria: 'Overlay', key: 'Overlay on the element' }
  ];

  function panelCSS() {
    return [
      ':host{all:initial}',
      '.dock{position:fixed;right:16px;bottom:16px;z-index:' + designZ.panel + ';box-sizing:border-box;width:480px;max-width:calc(100vw - 24px);max-height:80vh;' +
        'display:flex;flex-direction:column;overflow:hidden;border-radius:14px;' + material('floating') + typeCss('control') +
        '-webkit-font-smoothing:antialiased;outline:none;animation:dz-in ' + dur('slow') + ' ' + ease('emphasized') + ' both}',
      '.dock *{box-sizing:border-box}',
      '.dock[data-leaving]{opacity:0;transform:translateY(4px);transition:opacity ' + dur('fast') + ' ' + ease('exit') + ',transform ' + dur('fast') + ' ' + ease('exit') + '}',
      // The kit mode shell, docked as the panel's header row.
      '.dock .agnt-shell{position:static;transform:none;left:auto;width:auto;max-width:none;min-height:44px;margin:0;padding:8px 8px 8px 10px;border:0;border-radius:0;' +
        'box-shadow:none;background:transparent;-webkit-backdrop-filter:none;backdrop-filter:none;animation:none;border-bottom:1px solid ' + cv('hairline') + '}',
      '.dock .agnt-shell-grip{cursor:grab}',
      '.dock[data-pinned] .agnt-shell-grip{color:' + cv('accentFg') + '}',
      '.dock .agnt-shell-tools{justify-content:flex-end}',
      '.seg{display:inline-flex;flex-wrap:wrap;gap:2px;padding:2px;border-radius:8px;background:' + cv('chipBg') + '}',
      '.seg .agnt-btn{height:26px;padding:0 8px}',
      // The mode name never clips ("Desig"); the tools give way first.
      '.dock .agnt-shell-mode{flex:none}',
      '.seg .agnt-btn[aria-pressed="true"]{background:' + cv('surface') + ';color:' + cv('textStrong') + ';box-shadow:' + cv('elev1') + ';border-color:' + cv('hairline') + '}',
      // Option row.
      '.opt{display:flex;align-items:center;gap:10px;padding:10px 12px 4px}',
      '.stp{flex:none;display:inline-flex;align-items:center;border:1px solid ' + cv('border') + ';border-radius:8px;overflow:hidden}',
      '.stp .agnt-btn{border-radius:0;height:28px;width:28px}',
      '.stp .prev .agnt-icon{transform:scaleX(-1)}',
      '.cnt{min-width:46px;text-align:center;' + typeCss('meta') + 'font-weight:600;font-variant-numeric:tabular-nums;color:' + cv('text') + '}',
      '.ttl{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}',
      '.name{' + typeCss('title') + 'color:' + cv('textStrong') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.name.fade{animation:dz-fade ' + dur('fast') + ' ' + ease('standard') + '}',
      '.meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;' + typeCss('caption') + 'color:' + cv('textSecondary') + '}',
      '.meta .tgt{white-space:nowrap}',
      '.cap{padding:0 12px;' + typeCss('caption') + 'color:' + cv('textMuted') + ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.cap:empty{display:none}',
      // Checks.
      '.checks{display:flex;flex-direction:column;gap:8px;padding:8px 12px 0}',
      '.checks:empty{display:none}',
      '.guard,.check{border-radius:10px;padding:8px 10px;display:none}',
      '.guard.on,.check.on{display:block}',
      '.guard{border:1px solid ' + cv('dangerBorder') + ';background:' + cv('dangerBg') + '}',
      '.guard.min{border-color:' + cv('hairline') + ';background:' + cv('chipBg') + ';padding:6px 10px}',
      '.guard.min .g-sub,.guard.min .chips{display:none}',
      '.check{border:1px solid ' + cv('warningBorder') + ';background:' + cv('warningBg') + '}',
      '.g-hd{display:flex;align-items:center;gap:8px;' + typeCss('control') + 'font-weight:600;color:' + cv('textStrong') + ';cursor:pointer}',
      '.check .g-hd{cursor:default}',
      '.g-hd .agnt-icon{flex:none}',
      '.guard .g-hd .agnt-icon{color:' + cv('dangerFg') + '}',
      '.guard.min .g-hd .agnt-icon{color:' + cv('textMuted') + '}',
      '.check .g-hd .agnt-icon{color:' + cv('warningFg') + '}',
      '.g-hd .chev{transition:transform ' + dur('fast') + ' ' + ease('standard') + '}',
      '.guard:not(.min) .g-hd .chev{transform:rotate(90deg)}',
      '.g-t{flex:1;min-width:0}',
      '.g-sub{' + typeCss('meta') + 'color:' + cv('textSecondary') + ';margin:4px 0 6px 24px}',
      '.g-list{margin:4px 0 0 24px;padding:0;list-style:none;' + typeCss('meta') + 'color:' + cv('text') + '}',
      '.g-list li{margin:2px 0}',
      '.g-act{margin:8px 0 0 24px;display:flex;gap:8px}',
      '.chips{display:flex;flex-wrap:wrap;gap:6px;margin-left:24px}',
      '.chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px 0 5px;border-radius:999px;' + typeCss('mono') +
        'font-size:12px;background:' + cv('surface') + ';border:1px solid ' + cv('hairline') + ';white-space:nowrap;color:' + cv('text') + ';cursor:pointer}',
      '.chip .bad{color:' + cv('textSecondary') + '}',
      '.chip .arr{color:' + cv('textMuted') + '}',
      '.chip .good{color:' + cv('textStrong') + '}',
      '.sw{flex:none;display:inline-block;width:14px;height:14px;border-radius:50%;box-shadow:inset 0 0 0 1px ' + cv('shieldInner') + '}',
      '.aa{flex:none;font-family:inherit;font-weight:600;font-size:12px;color:' + cv('textSecondary') + '}',
      // Side / overlay preview: specimens at the element's real width.
      '.body{display:flex;flex-direction:column;gap:10px;padding:10px 12px 0;overflow:auto}',
      '.body:empty{display:none}',
      '.pv{min-width:0}',
      '.pv-cap{display:flex;justify-content:space-between;gap:8px;margin:0 2px 4px;' + typeCss('caption') + 'color:' + cv('textSecondary') + '}',
      '.pv-cap b{font-weight:600;color:' + cv('textStrong') + '}',
      '.pv-cap .w{font-variant-numeric:tabular-nums;color:' + cv('textMuted') + '}',
      '.stage{border-radius:10px;overflow:hidden;box-shadow:0 0 0 1px ' + cv('hairline') + '}',
      '.frender{border:0;display:block;transform-origin:0 0}',
      // Ship receipt.
      '.rcpt{padding:10px 12px 0}',
      '.rcpt:empty{display:none}',
      // Composer.
      '.comp{display:flex;gap:8px;padding:10px 12px 0}',
      '.in{flex:1;min-width:0;height:32px;border:1px solid ' + cv('border') + ';border-radius:6px;padding:0 10px;' + typeCss('body') +
        'color:' + cv('text') + ';background:' + cv('surfaceInset') + ';outline:none;margin:0}',
      '.in::placeholder{color:' + cv('textMuted') + '}',
      '.in:focus-visible{border-color:' + cv('focus') + ';box-shadow:0 0 0 2px ' + cv('accentBg') + '}',
      '.comp .agnt-btn{height:32px}',
      // Status: one whole sentence, wraps, never truncated.
      '.st{padding:4px 12px 0}',
      // Footer: pager · what the options are held to.
      '.foot{display:flex;align-items:center;gap:12px;padding:8px 12px;margin-top:8px;border-top:1px solid ' + cv('hairline') + ';background:' + cv('chipBg') + '}',
      '.dots{flex:none;display:flex;align-items:center;gap:8px}',
      '.dot{position:relative;width:10px;height:10px;padding:0;margin:0;border-radius:99px;border:0;cursor:pointer;opacity:.6;background:' + cv('textMuted') +
        ';transition:width ' + dur('fast') + ' ' + ease('standard') + ',opacity ' + dur('fast') + ' ' + ease('standard') + ',background-color ' + dur('fast') + ' ' + ease('standard') + '}',
      '.dot::before{content:"";position:absolute;inset:-6px -3px}',
      '.dot.instant{background:' + cv('accent') + '}',
      '.dot.agent{background:' + cv('agent') + '}',
      '.dot.draft{background:' + cv('warning') + '}',
      '.dot.on{width:20px;opacity:1}',
      '.dot.flag{box-shadow:0 0 0 2px ' + cv('warning') + '}',
      '.dot:focus-visible{outline:2px solid ' + cv('focus') + ';outline-offset:3px}',
      '.dot.ghost{cursor:default;background:transparent;box-shadow:inset 0 0 0 1px ' + cv('agentFg') + ';animation:dz-pulse 1.2s ' + ease('standard') + ' infinite}',
      '.dsep{width:1px;height:12px;background:' + cv('border') + '}',
      '.more{' + typeCss('caption') + 'color:' + cv('textMuted') + ';font-variant-numeric:tabular-nums}',
      '.grow{flex:1}',
      '.scheme{flex:none;display:inline-flex;align-items:center;gap:4px;' + typeCss('caption') + 'color:' + cv('textSecondary') + ';white-space:nowrap}',
      '.scheme .sw{width:12px;height:12px}',
      '.scheme .sl{margin-left:4px;font-variant-numeric:tabular-nums}',
      '.keys{display:flex;flex-wrap:wrap;gap:4px 12px;padding:6px 12px 0;' + typeCss('caption') + 'color:' + cv('textMuted') + '}',
      '.keys:empty{display:none}',
      '.keys span{display:inline-flex;align-items:center;gap:4px}',
      // Collapsed: every dock position covered content, so only the header,
      // option row and composer stay.
      '.dock[data-compact] .checks,.dock[data-compact] .body,.dock[data-compact] .foot,.dock[data-compact] .keys,.dock[data-compact] .cap{display:none}',
      '@keyframes dz-in{from{opacity:0;transform:translateY(4px) scale(.98)}to{opacity:1;transform:none}}',
      '@keyframes dz-fade{from{opacity:.2}to{opacity:1}}',
      '@keyframes dz-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
      '@media (prefers-reduced-motion: reduce){.dock,.name.fade,.dot,.dot.ghost,.g-hd .chev{animation:none!important;transition:none!important}}'
    ].join('');
  }

  // The page-side layer: the selection ring, the compare scrubber and the
  // overlay preview, in their own shadow host so app CSS never reaches them.
  function overlayCSS() {
    return ':host{all:initial}' +
      '.ring{position:fixed;box-sizing:border-box;pointer-events:none;z-index:' + designZ.highlight + ';border:1.5px solid ' + cv('accentFg') +
        ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ',0 0 0 4px ' + cv('accentBg') + ';display:none;' +
        'transition:opacity ' + dur('slow') + ' ' + ease('standard') + ',border-color ' + dur('fast') + ' ' + ease('standard') + '}' +
      '.ring.dim{opacity:.45}' +
      '.ring.draft{border-style:dashed}' +
      '.ring.flag{border-color:' + cv('warningFg') + ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ',0 0 0 4px ' + cv('warningBg') + '}' +
      '.ring-tag{position:absolute;right:-1.5px;bottom:calc(100% + 6px);max-width:calc(100% + 3px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block;padding:3px 8px;border-radius:6px;' +
        'background:' + cv('accentFg') + ';color:' + cv('onTone') + ';' + typeCss('micro') + 'white-space:nowrap;box-shadow:0 0 0 1px ' + cv('shieldOuter') + '}' +
      '.ring.flag .ring-tag{background:' + cv('warningFg') + '}' +
      '.ring.below .ring-tag{bottom:auto;top:calc(100% + 6px)}' +
      '.ol{position:fixed;z-index:' + designZ.panel + ';overflow:visible;border-radius:6px;outline:2px solid ' + cv('accentFg') + ';outline-offset:2px;box-shadow:' + cv('elev3') + '}' +
      '.frender{border:0;display:block}' +
      '.ol-tag{position:absolute;left:0;top:-28px;padding:3px 8px;border-radius:6px;background:' + cv('accentFg') + ';color:' + cv('onTone') + ';' + typeCss('micro') + 'white-space:nowrap}' +
      '.cmp{position:fixed;z-index:' + designZ.annotation + ';pointer-events:none;display:none}' +
      '.cmp-orig{position:absolute;left:0;top:0;overflow:hidden;will-change:clip-path}' +
      '.cmp-orig.spring{transition:clip-path 220ms cubic-bezier(.2,.9,.3,1.2)}' +
      '.cmp-div{position:absolute;top:-8px;bottom:-8px;width:2px;margin-left:-1px;background:' + cv('accentFg') + ';box-shadow:0 0 0 1px ' + cv('shieldOuter') + ';pointer-events:auto;cursor:ew-resize;touch-action:none;outline:none}' +
      '.cmp-div.spring{transition:left 220ms cubic-bezier(.2,.9,.3,1.2)}' +
      '.cmp-grip{position:absolute;top:50%;left:50%;width:24px;height:24px;transform:translate(-50%,-50%);border-radius:50%;background:' + cv('surface') +
        ';border:2px solid ' + cv('accentFg') + ';box-shadow:' + cv('elev2') + ';display:grid;place-items:center;color:' + cv('accentFg') + '}' +
      '.cmp-div:focus-visible .cmp-grip{outline:2px solid ' + cv('focus') + ';outline-offset:2px}' +
      '.cmp-tag{position:absolute;top:-28px;padding:3px 8px;border-radius:6px;' + typeCss('micro') + 'white-space:nowrap;box-shadow:0 0 0 1px ' + cv('shieldOuter') + '}' +
      '.cmp-tag.l{left:0;background:' + cv('surface') + ';color:' + cv('textStrong') + '}' +
      '.cmp-tag.r{right:0;background:' + cv('accentFg') + ';color:' + cv('onTone') + '}' +
      '@media (prefers-reduced-motion: reduce){.ring,.cmp-orig.spring,.cmp-div.spring{transition:none!important}}';
  }

  function ensurePanel() {
    if (state.panel && state.panel.host && state.panel.host.isConnected) return state.panel;
    var K = kit();
    if (!K || typeof K.modeShell !== 'function') {
      // No silent failure: the panel cannot be drawn without the kit.
      console.error('[Design] ui-kit.js is not loaded; the design panel cannot open');
      notify('Design panel unavailable: agnt’s UI kit did not load on this page', 'error');
      return null;
    }

    var host = document.createElement('div');
    host.id = '__devtool-design-panel';
    host.style.cssText = 'all:initial';
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var hostMount = mountRoot();
    hostMount.appendChild(host);
    K.adopt(root.nodeType === 11 ? root : document);

    var style = document.createElement('style');
    style.textContent = panelCSS();
    root.appendChild(style);

    var dock = div('dock');
    dock.tabIndex = -1;
    dock.setAttribute('role', 'dialog');
    dock.setAttribute('aria-modal', 'false');
    dock.setAttribute('aria-label', 'Design iteration panel');
    root.appendChild(dock);

    // Header: the kit mode shell (Escape, focus and Mod+Enter contract).
    var shell = K.modeShell({
      mode: 'design', label: 'Design', icon: 'palette', mount: root, id: '__devtool-design-shell',
      primary: { label: 'Ship this', onClick: function () { ship(); } },
      autofocus: dock,
      onClose: function () { stop(); }
    });
    dock.appendChild(shell.el);
    var shipB = shell.primaryButton;
    shipB.setAttribute('aria-label', 'Ship this option');
    shipB.title = 'Ship this option (' + K.keyLabels('Mod+Enter').join(' ') + ')';
    // Kept from the pre-kit panel: scripts address the close button by name.
    shell.closeButton.setAttribute('aria-label', 'Close design panel');
    var seg = div('seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Preview mode');
    var segBtns = {};
    MODES.forEach(function (m) {
      var b = K.button({ label: m.label, variant: 'ghost', size: 'sm', pressed: false, title: m.key + ' (M cycles)', onClick: function () { setMode(m.id); } });
      b.setAttribute('aria-label', m.aria);
      b.setAttribute('data-mode', m.id);
      segBtns[m.id] = b;
      seg.appendChild(b);
    });
    shell.tools.appendChild(seg);

    // Option row: one stepper on the left, then the option and the element.
    var opt = div('opt');
    var stp = div('stp');
    var prevB = K.button({ icon: 'chevronRight', iconOnly: true, label: 'Previous alternative', kbd: 'ArrowLeft', variant: 'ghost',
      onClick: function () { userGo(state.currentIndex - 1); } });
    prevB.classList.add('prev');
    var cnt = document.createElement('span');
    cnt.className = 'cnt';
    cnt.setAttribute('aria-live', 'off');
    var nextB = K.button({ icon: 'chevronRight', iconOnly: true, label: 'Next alternative', kbd: 'ArrowRight', variant: 'ghost',
      onClick: function () { state.navSinceSend = true; next(); } });
    stp.appendChild(prevB); stp.appendChild(cnt); stp.appendChild(nextB);
    var ttl = div('ttl');
    var name = div('name');
    var meta = div('meta');
    ttl.appendChild(name); ttl.appendChild(meta);
    opt.appendChild(stp); opt.appendChild(ttl);
    var cap = div('cap');

    var checks = div('checks');
    var guard = div('guard');
    guard.setAttribute('role', 'alert');
    var fitCard = div('check fit');
    var meanCard = div('check meaning');
    checks.appendChild(guard); checks.appendChild(fitCard); checks.appendChild(meanCard);

    var body = div('body');
    var rcpt = div('rcpt');

    // Composer.
    var comp = div('comp');
    var chatIn = document.createElement('input');
    chatIn.className = 'in';
    chatIn.type = 'text';
    chatIn.placeholder = 'Describe changes…';
    chatIn.setAttribute('aria-label', 'Refine ' + (state.name || 'the element'));
    chatIn.setAttribute('enterkeyhint', 'send');
    var sendChat = function () {
      var val = chatIn.value.trim();
      if (!val) return;
      if (chat(val) !== false) chatIn.value = '';
    };
    chatIn.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); sendChat(); }
      else if (e.key === 'Escape' && chatIn.value === '') { chatIn.blur(); dock.focus(); e.stopPropagation(); }
    });
    var sendB = K.button({ label: 'Send', variant: 'secondary', onClick: sendChat });
    sendB.setAttribute('aria-label', 'Send to AI');
    sendB.title = 'Send to AI (Enter)';
    comp.appendChild(chatIn); comp.appendChild(sendB);

    var statusRow = K.statusRow({ text: '' });
    statusRow.el.classList.add('status');
    statusRow.el.setAttribute('aria-live', 'polite');
    var st = div('st');
    st.appendChild(statusRow.el);

    var keys = div('keys');
    var foot = div('foot');
    var dots = div('dots');
    dots.setAttribute('role', 'tablist');
    dots.setAttribute('aria-label', 'Options');
    var scheme = div('scheme');
    foot.appendChild(dots); foot.appendChild(div('grow')); foot.appendChild(scheme);

    [opt, cap, checks, body, rcpt, comp, st, keys, foot].forEach(function (n) { dock.appendChild(n); });

    // Page-side layer: ring, compare scrubber, overlay preview.
    var olHost = document.createElement('div');
    olHost.id = '__devtool-design-overlay-preview';
    olHost.style.cssText = 'all:initial';
    var olRoot = olHost.attachShadow ? olHost.attachShadow({ mode: 'open' }) : olHost;
    var olStyle = document.createElement('style');
    olStyle.textContent = overlayCSS();
    olRoot.appendChild(olStyle);
    var ring = div('ring');
    ring.id = '__devtool-design-ring';
    ring.setAttribute('aria-hidden', 'true');
    var ringTag = div('ring-tag');
    ring.appendChild(ringTag);
    var olBox = div('ol');
    olBox.style.display = 'none';
    var cmp = div('cmp');
    olRoot.appendChild(ring); olRoot.appendChild(olBox); olRoot.appendChild(cmp);
    hostMount.appendChild(olHost);

    state.panel = {
      host: host, root: root, dock: dock, style: style, olStyle: olStyle, shell: shell,
      prevB: prevB, nextB: nextB, cnt: cnt, name: name, meta: meta, cap: cap,
      segBtns: segBtns, inBtn: segBtns.inplace, sideBtn: segBtns.side, overBtn: segBtns.overlay, cmpBtn: segBtns.compare,
      guard: guard, fitCard: fitCard, meanCard: meanCard, body: body, rcpt: rcpt,
      chatIn: chatIn, sendB: sendB, shipB: shipB, statusRow: statusRow, status: statusRow.el,
      keys: keys, dots: dots, scheme: scheme,
      olHost: olHost, olBox: olBox, ring: ring, ringTag: ringTag, cmp: cmp
    };

    restorePin();
    wireDrag(shell.el.querySelector('.agnt-shell-grip'));
    renderKeys();

    // The dock tracks the target as the page scrolls/reflows; the ring, the
    // compare layer and the overlay preview follow the element.
    state.reposition = function () {
      if (state.previewMode === 'overlay') positionOverlay();
      if (state.previewMode === 'compare') positionCompare();
      positionSide();
      paintRing();
    };
    window.addEventListener('scroll', state.reposition, true);
    window.addEventListener('resize', state.reposition, true);

    // Keyboard while the panel is open: ← → step, 1-9 jump, hold O for the
    // original, [ ] move the compare divider, M cycles the preview mode, /
    // focuses the composer. Typing in any field (the page's or ours) and IME
    // composition are left alone.
    state.onKey = function (e) { handlePanelKey(e, true); };
    state.onKeyUp = function (e) { handlePanelKey(e, false); };
    document.addEventListener('keydown', state.onKey);
    document.addEventListener('keyup', state.onKeyUp);

    // What the proxy and the agent did with our messages (activity bus):
    // delivery acks and the agent's own actions. Nothing advances on a timer.
    var bus = activity();
    if (bus) {
      state.offBus = bus.on('*', onActivity);
    }

    return state.panel;
  }

  // userGo is a navigation the user made (pager, buttons, keys): it stops
  // newly arriving options from stealing the view.
  function userGo(index) {
    if (index < 0 || index >= state.alternatives.length) return;
    state.navSinceSend = true;
    applyAlternative(index);
  }

  function isTypingTarget(e) {
    var t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || !!t.isContentEditable;
  }

  // inShellTools: arrow keys inside the mode toolbar belong to its roving
  // focus, not the option pager.
  function inShellTools(e) {
    var path = e.composedPath ? e.composedPath() : [];
    for (var i = 0; i < path.length; i++) {
      if (path[i].classList && path[i].classList.contains('agnt-shell-tools')) return true;
    }
    return false;
  }

  function handlePanelKey(e, down) {
    if (!state.panel || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (isTypingTarget(e)) return;
    var k = e.key;
    if (k === 'o' || k === 'O') {
      if (down && e.repeat) { e.preventDefault(); return; }
      holdOriginal(down);
      e.preventDefault();
      return;
    }
    if (!down) return;
    if ((k === 'ArrowRight' || k === 'ArrowLeft') && inShellTools(e)) return;
    var used = true;
    if (k === 'ArrowRight') { state.navSinceSend = true; next(); }
    else if (k === 'ArrowLeft') userGo(state.currentIndex - 1);
    else if (/^[1-9]$/.test(k)) {
      var i = parseInt(k, 10) - 1;
      if (i < state.alternatives.length) userGo(i); else used = false;
    }
    else if ((k === '[' || k === ']') && state.previewMode === 'compare') nudgeCompare(k === ']' ? 10 : -10);
    else if (k === 'm' || k === 'M') {
      var ids = MODES.map(function (m) { return m.id; });
      setMode(ids[(ids.indexOf(state.previewMode) + 1) % ids.length]);
    }
    else if (k === '/') state.panel.chatIn.focus();
    else used = false;
    if (used) {
      e.preventDefault();
      if (!state.keysUsed) { state.keysUsed = true; try { sessionStorage.setItem(KEYS_SEEN, '1'); } catch (er) {} renderKeys(); }
    }
  }

  // The keyboard model, shown once per session until the first key is used.
  var KEYS_SEEN = '__devtool_design:keys-seen';
  function renderKeys() {
    var p = state.panel, K = kit();
    if (!p || !K) return;
    p.keys.textContent = '';
    var seen = state.keysUsed;
    try { seen = seen || sessionStorage.getItem(KEYS_SEEN) === '1'; } catch (e) { /* storage blocked */ }
    if (seen) return;
    [['ArrowLeft', '→', 'Options'], ['O', null, 'Hold original'], ['Enter', null, 'Send'], ['Mod+Enter', null, 'Ship'], ['Escape', null, 'Close']].forEach(function (it) {
      var s = document.createElement('span');
      s.appendChild(K.kbd(it[0]));
      if (it[1]) s.appendChild(K.kbd('ArrowRight'));
      s.appendChild(document.createTextNode(it[2]));
      p.keys.appendChild(s);
    });
  }

  // holdOriginal shows the page as it was while O is held, then puts the
  // current option back: instant both ways (a peek must not animate).
  function holdOriginal(on) {
    if (!!state.holding === on) return;
    state.holding = on;
    var p = state.panel;
    if (state.previewMode === 'inplace') {
      if (on) removeSwap(); else swapInPlace(state.currentIndex, { instant: true });
    } else if (state.previewMode === 'compare') {
      setCompare(on ? 100 : (state.cmpPrev != null ? state.cmpPrev : 50), false);
    } else if (p) {
      if (state.previewMode === 'overlay') p.olBox.style.visibility = on ? 'hidden' : '';
      else p.body.style.opacity = on ? '0.15' : '';
    }
    if (p) p.name.textContent = on ? 'Original (holding O)' : altName(state.currentIndex);
    paintRing();
  }

  function setMode(mode) {
    if (!MODES.some(function (m) { return m.id === mode; })) return;
    state.previewMode = mode;
    persistMode();
    renderPreview();
  }

  // altName / altKind turn the option's metadata into the header text:
  // a 1-3 word name ("Split header") and its provenance.
  function altName(index) {
    var meta = state.altMeta && state.altMeta[index];
    if (!meta || meta.label === 'original' || index === 0) return 'Original';
    var n = meta.name || (meta.note ? String(meta.note).split(/\s+[—–-]\s+/)[0] : '') || 'Option ' + (index + 1);
    n = String(n).trim();
    return n.charAt(0).toUpperCase() + n.slice(1);
  }

  function altKind(index) {
    var meta = state.altMeta && state.altMeta[index];
    if (!meta || index === 0 || meta.label === 'original') return 'original';
    if (meta.label === 'instant') return 'instant';
    if (meta.label === 'draft') return 'draft';
    return 'agent';
  }

  // altCounts: the option list by origin. `total` includes the original and
  // agnt's built-in instant variants; only `agent` counts options an agent
  // generated (agent and draft kinds). The agent payload and the panel report
  // them separately so four built-ins never read as four agent alternatives.
  function altCounts() {
    var c = { total: state.alternatives.length, instant: 0, agent: 0 };
    for (var k = 1; k < state.alternatives.length; k++) {
      var kd = altKind(k);
      if (kd === 'instant') c.instant++;
      else if (kd === 'agent' || kd === 'draft') c.agent++;
    }
    return c;
  }

  var KIND_LABEL = { original: 'Original', instant: 'Instant', draft: 'Draft', agent: 'AI' };
  var KIND_TONE = { original: '', instant: 'accent', draft: 'warning', agent: 'agent' };

  // altDetail is the subtitle: what the option does, without repeating its name.
  function altDetail(index) {
    var meta = state.altMeta && state.altMeta[index];
    if (!meta || index === 0) return 'as on the page';
    var note = String(meta.note || '');
    var parts = note.split(/\s+[—–]\s+/);
    return parts.length > 1 ? parts.slice(1).join(' — ') : (meta.name ? note : '');
  }

  // setStatus is the panel's single status line: one whole sentence (it
  // wraps, it is never cut), a tone, an optional detail and action.
  // tone: agent (waiting on / talking to the agent) | success | warning |
  // danger | info | ''.
  var TONE_ALIAS = { busy: 'agent', ok: 'success', error: 'danger' };
  function setStatus(text, tone, action, detail) {
    state.status = { text: text, tone: TONE_ALIAS[tone] || tone || '', action: action || null, detail: detail || '' };
    renderStatus();
  }

  function renderStatus() {
    var p = state.panel;
    if (!p || !state.status) return;
    var s = state.status;
    p.statusRow.update({ text: s.text, tone: s.tone || null, detail: s.detail || null, action: s.action || null });
    p.status.className = 'agnt-status status' + (s.tone ? ' ' + s.tone : '') + (s.tone === 'danger' ? ' error' : '');
  }

  // renderPreview repaints the panel from state — never mutates the target.
  function renderPreview(opts) {
    var p = state.panel;
    if (!p) return;
    opts = opts || {};
    var K = kit();
    var i = state.currentIndex;
    var n = state.alternatives.length;
    var kind = altKind(i);
    var nm = altName(i);
    if (p.name.textContent !== nm) {
      p.name.textContent = nm;
      p.name.classList.remove('fade');
      void p.name.offsetWidth;
      p.name.classList.add('fade');
    }
    p.name.title = nm + (altDetail(i) ? ' — ' + altDetail(i) : '');
    p.cnt.textContent = (i + 1) + ' / ' + n;
    var ac = altCounts();
    p.cnt.setAttribute('aria-label', 'Option ' + (i + 1) + ' of ' + n + ': original, ' +
      plural(ac.instant, 'instant variant') + ', ' + plural(ac.agent, 'AI alternative'));
    p.cnt.title = plural(ac.instant, 'instant variant') + ' (built in) · ' + plural(ac.agent, 'AI alternative');
    // Meta line: kind · element · flags.
    p.meta.textContent = '';
    var kindChip = K.chip({ label: KIND_LABEL[kind], tone: KIND_TONE[kind] || undefined });
    kindChip.classList.add('kind', kind);
    p.meta.appendChild(kindChip);
    var tgt = document.createElement('span');
    tgt.className = 'tgt';
    tgt.textContent = state.name ? 'on ' + state.name : '';
    p.meta.appendChild(tgt);
    var fit = state.fit[i] || [];
    var mean = state.meaning[i] || [];
    if (fit.length) { var fc = K.chip({ label: 'Tight fit', tone: 'warning', icon: 'alert' }); fc.classList.add('flag-fit'); p.meta.appendChild(fc); }
    if (mean.length) { var mc = K.chip({ label: 'Meaning changed', tone: 'warning', icon: 'alert' }); mc.classList.add('flag-meaning'); p.meta.appendChild(mc); }
    var meta = state.altMeta[i] || {};
    p.cap.textContent = meta.prompt ? 'for “' + meta.prompt + '”' : '';
    p.cap.title = meta.prompt || '';
    p.prevB.disabled = i <= 0;
    var requested = !!state.shipRequested[i];
    p.shipB.disabled = i <= 0 || requested;
    var lbl = p.shipB.querySelector('.agnt-btn-label');
    if (lbl) lbl.textContent = requested ? 'Ship requested' : 'Ship this';
    p.shipB.title = i <= 0 ? 'Pick an option to ship · this is the page as it is' :
      (requested ? '“' + nm + '” is already with your AI' : 'Ship this option (' + K.keyLabels('Mod+Enter').join(' ') + ')');
    MODES.forEach(function (m) {
      var on = state.previewMode === m.id;
      p.segBtns[m.id].setAttribute('aria-pressed', on ? 'true' : 'false');
      p.segBtns[m.id].className = 'agnt-btn' + (on ? ' on' : '');
    });
    renderDots();
    renderGuard();
    renderChecks();
    renderScheme();
    renderStatus();

    var dir = opts.dir || 0;
    if (state.previewMode === 'inplace' || state.previewMode === 'compare') {
      // The alternative replaces the element in the page itself, so it is
      // judged against the real neighbours, not in a detached frame.
      p.olBox.style.display = 'none';
      p.body.textContent = '';
      swapInPlace(i, { dir: dir, instant: opts.instant });
      if (state.previewMode === 'compare') showCompare(); else hideCompare();
      // The fit verdict is measured during the swap: repaint what shows it.
      fit = state.fit[i] || [];
      if (fit.length && !p.meta.querySelector('.flag-fit')) {
        var fc2 = K.chip({ label: 'Tight fit', tone: 'warning', icon: 'alert' });
        fc2.classList.add('flag-fit');
        p.meta.appendChild(fc2);
      }
      renderChecks();
      renderDots();
      positionSide();
      paintRing(true);
      return;
    }
    removeSwap();
    hideCompare();

    var t = resolveTarget();
    if (state.previewMode === 'overlay') {
      // The redesign is superimposed on the target, rendered inside a copy of
      // the element's own wrapper chain so the site CSS resolves exactly.
      p.body.textContent = '';
      p.olBox.textContent = '';
      var tag = div('ol-tag');
      tag.textContent = nm + ' · overlay · ' + ((state.origGeom && state.origGeom.width) || '') + 'px';
      var doc = buildPreviewDoc(i, 0);
      p.olBox.appendChild(renderFrame(doc, 1));
      p.olBox.appendChild(tag);
      p.olBox.style.display = 'block';
      positionOverlay();
    } else {
      // Side by side: both specimens at the element's own width, stacked so
      // neither is squeezed. Scaled only when the viewport itself is
      // narrower than the element, and then it says so.
      p.olBox.style.display = 'none';
      p.body.textContent = '';
      var wNative = (t && Math.round(t.getBoundingClientRect().width)) || (state.origGeom && state.origGeom.width) || 0;
      var avail = dockWidthFor() - 26;
      [0, i].forEach(function (idx, k) {
        if (k === 1 && idx === 0) return;
        var sdoc = buildPreviewDoc(idx, 0, wNative);
        var scale = sdoc.width && sdoc.width > avail ? avail / sdoc.width : 1;
        var pv = div('pv');
        var pc = div('pv-cap');
        var b = document.createElement('b');
        b.textContent = idx === 0 ? 'Original' : altName(idx);
        var w = document.createElement('span');
        w.className = 'w';
        w.textContent = (sdoc.width ? sdoc.width + 'px' : '') + (scale < 1 ? ' · shown at ' + Math.round(scale * 100) + '%' : ' · real width');
        pc.appendChild(b); pc.appendChild(w);
        var stage = div('stage');
        stage.appendChild(renderFrame(sdoc, scale));
        if (sdoc.height) stage.style.height = Math.round(sdoc.height * scale) + 'px';
        if (sdoc.width) stage.style.width = Math.round(sdoc.width * scale) + 'px';
        pv.appendChild(pc); pv.appendChild(stage);
        p.body.appendChild(pv);
      });
    }
    positionSide();
    paintRing(true);
  }

  // renderDots: the pager. Groups Original | Instant | Agent with dividers,
  // marks flagged options, and says how many are off-screen instead of
  // silently windowing. A dashed ghost dot stands for an outstanding request.
  function renderDots() {
    var p = state.panel;
    p.dots.textContent = '';
    var n = state.alternatives.length;
    var MAX = 12;
    var from = Math.max(0, Math.min(state.currentIndex - Math.floor(MAX / 2), n - MAX));
    var to = Math.min(n, from + MAX);
    if (from > 0) { var ml = document.createElement('span'); ml.className = 'more'; ml.textContent = '‹ ' + from; ml.title = from + ' more'; p.dots.appendChild(ml); }
    var lastKind = null;
    for (var k = from; k < to; k++) {
      (function (j) {
        var kind = altKind(j);
        if (lastKind && kind !== lastKind) { var s = document.createElement('span'); s.className = 'dsep'; p.dots.appendChild(s); }
        lastKind = kind;
        var flagged = (state.fit[j] && state.fit[j].length) || (state.meaning[j] && state.meaning[j].length);
        var d = document.createElement('button');
        d.type = 'button';
        d.className = 'dot ' + kind + (j === state.currentIndex ? ' on' : '') + (flagged ? ' flag' : '');
        d.setAttribute('role', 'tab');
        d.setAttribute('aria-selected', j === state.currentIndex ? 'true' : 'false');
        d.setAttribute('aria-label', 'Option ' + (j + 1) + ': ' + altName(j) + (flagged ? ' (flagged)' : ''));
        d.title = (j + 1) + ' · ' + altName(j) + ' · ' + KIND_LABEL[kind] + (flagged ? ' · flagged' : '');
        d.addEventListener('click', function () { userGo(j); });
        p.dots.appendChild(d);
      })(k);
    }
    if (to < n) { var mr = document.createElement('span'); mr.className = 'more'; mr.textContent = (n - to) + ' ›'; mr.title = (n - to) + ' more'; p.dots.appendChild(mr); }
    if (state.pendingRequest && !state.pendingRequest.arrived) {
      var g = document.createElement('span');
      g.className = 'dot ghost';
      g.title = 'Waiting for your AI';
      p.dots.appendChild(g);
    }
  }

  function swatch(css, extra) {
    var s = document.createElement('span');
    s.className = 'sw' + (extra ? ' ' + extra : '');
    if (css) s.style.background = css;
    return s;
  }

  // nearestPageColor names the on-scheme colour closest to a refused one, or
  // null when nothing on the page is close (a far "nearest" would mislead).
  function nearestPageColor(css) {
    var c = parseColor(css);
    var pal = ((state.scheme && state.scheme.palette) || []).slice();
    if (state.roles && state.roles.accent) pal.unshift(state.roles.accent.value);
    // A saturated refusal maps to a saturated page colour (purple → the
    // page's blue accent, not the nearest grey).
    var wantSat = c && saturation(c) >= 0.25;
    var best = null, bd = Infinity;
    for (var i = 0; i < pal.length; i++) {
      var pc = parseColor(pal[i]);
      if (!pc || pc.a < 0.5) continue;
      if (wantSat && saturation(pc) < 0.25) continue;
      var d = c ? colorDistance(pc, c) : 0;
      if (d < bd) { bd = d; best = pal[i]; }
    }
    return best;
  }

  // tokenName: the page custom property holding a colour, if any.
  function tokenName(css) {
    var c = parseColor(css);
    var vars = (state.scheme && state.scheme.cssVars) || {};
    if (state.roles && state.roles.accent && state.roles.accent.cssVar && state.roles.accent.value === css) return state.roles.accent.cssVar;
    for (var k in vars) {
      var vc = parseColor(vars[k]);
      if (c && vc && colorDistance(c, vc) <= 2) return k;
    }
    return '';
  }

  // renderGuard draws the refusal card: which option, each off-scheme value
  // and the page value to use instead (token name first). Once an on-scheme
  // option lands it folds to one neutral line; one click reopens it.
  function renderGuard() {
    var p = state.panel;
    var K = kit();
    var list = state.refusals || [];
    p.guard.textContent = '';
    if (!list.length) { p.guard.className = 'guard'; return; }
    p.guard.className = 'guard on' + (state.guardCollapsed ? ' min' : '');
    var hd = div('g-hd');
    hd.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('.g-x')) return;
      state.guardCollapsed = !state.guardCollapsed;
      renderGuard();
      positionSide();
    });
    hd.appendChild(K.icon('alertCircle', 16));
    var tt = document.createElement('span');
    tt.className = 'g-t';
    var cnt = 0;
    list.forEach(function (e) { cnt += e.clashes.length; });
    tt.textContent = 'Refused ' + list.length + ' AI option' + (list.length === 1 ? '' : 's') + ' · off the page scheme' +
      (state.guardCollapsed ? ' · ' + plural(cnt, 'value') : '');
    var chev = K.icon('chevronRight', 16);
    chev.setAttribute('class', 'agnt-icon chev');
    var gx = K.button({ icon: 'x', iconOnly: true, label: 'Dismiss refusal', variant: 'ghost', size: 'sm',
      onClick: function () { state.refusals = []; renderGuard(); positionSide(); } });
    gx.classList.add('g-x');
    hd.appendChild(tt); hd.appendChild(chev); hd.appendChild(gx);
    p.guard.appendChild(hd);
    var last = list[list.length - 1];
    var sub = div('g-sub');
    sub.textContent = (last.name ? '“' + last.name + '” was not shown. ' : 'Not shown. ') +
      'These values went back to your AI with the page’s tokens; click one to copy the page value.';
    p.guard.appendChild(sub);
    var chips = div('chips');
    var seen = {}, shown = 0;
    for (var r = list.length - 1; r >= 0 && shown < 6; r--) {
      for (var c = 0; c < list[r].clashes.length && shown < 6; c++) {
        var cl = list[r].clashes[c];
        if (seen[cl]) continue;
        seen[cl] = true; shown++;
        chips.appendChild(clashChip(cl));
      }
    }
    p.guard.appendChild(chips);
  }

  function clashChip(cl) {
    var chip = document.createElement('span');
    chip.className = 'chip';
    chip.setAttribute('role', 'button');
    chip.tabIndex = 0;
    var copyVal = '';
    var m = /^colour (.+)$/.exec(cl);
    if (m) {
      chip.appendChild(swatch(m[1]));
      var bad = document.createElement('span'); bad.className = 'bad'; bad.textContent = m[1];
      chip.appendChild(bad);
      var near = nearestPageColor(m[1]);
      var nc = near && parseColor(near), mc = parseColor(m[1]);
      var arr = document.createElement('span'); arr.className = 'arr'; arr.textContent = '→';
      chip.appendChild(arr);
      if (near && (!nc || !mc || colorDistance(nc, mc) <= 250)) {
        var tn = tokenName(near);
        chip.appendChild(swatch(near));
        var good = document.createElement('span'); good.className = 'good'; good.textContent = tn || near;
        chip.appendChild(good);
        copyVal = tn ? 'var(' + tn + ')' : near;
        chip.title = m[1] + ' is not on this page; nearest page colour ' + near + (tn ? ' (' + tn + ')' : '');
      } else {
        var none = document.createElement('span'); none.className = 'arr'; none.textContent = 'no close page colour';
        chip.appendChild(none);
        chip.title = m[1] + ' is not on this page, and no page colour is close to it';
      }
    } else {
      var f = /^font (.+)$/.exec(cl);
      var aa = document.createElement('span'); aa.className = 'aa'; aa.textContent = 'Aa';
      if (f) aa.style.fontFamily = '"' + f[1] + '"';
      chip.appendChild(aa);
      var badf = document.createElement('span'); badf.className = 'bad';
      badf.textContent = f ? f[1] : cl;
      chip.appendChild(badf);
      var fam = pageFamilyName();
      if (f && fam) {
        var arrf = document.createElement('span'); arrf.className = 'arr'; arrf.textContent = '→';
        var gf = document.createElement('span'); gf.className = 'good'; gf.textContent = fam;
        chip.appendChild(arrf); chip.appendChild(gf);
        copyVal = fam;
      }
      chip.title = (f ? f[1] : cl) + ' is not loaded by this page' + (fam ? '; the page uses ' + fam : '');
    }
    var copy = function () {
      if (!copyVal) return;
      try { if (navigator.clipboard) navigator.clipboard.writeText(copyVal); } catch (e) { /* clipboard blocked */ }
      setStatus('Copied ' + copyVal, 'success');
    };
    chip.addEventListener('click', copy);
    chip.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copy(); } });
    return chip;
  }

  // renderChecks: the fit guard and the meaning guard for the option on
  // screen, each a whole-sentence card with the action that fixes it.
  function renderChecks() {
    var p = state.panel;
    var K = kit();
    var i = state.currentIndex;
    var nm = altName(i);
    var card = function (el, issues, title, sub, act) {
      el.textContent = '';
      if (!issues.length) { el.classList.remove('on'); return; }
      el.classList.add('on');
      var hd = div('g-hd');
      hd.appendChild(K.icon('alert', 16));
      var t = document.createElement('span'); t.className = 'g-t'; t.textContent = title;
      hd.appendChild(t);
      el.appendChild(hd);
      var ul = document.createElement('ul'); ul.className = 'g-list';
      issues.forEach(function (s) { var li = document.createElement('li'); li.textContent = s; ul.appendChild(li); });
      el.appendChild(ul);
      if (act) { var a = div('g-act'); a.appendChild(act); el.appendChild(a); }
    };
    var fit = i > 0 ? (state.fit[i] || []) : [];
    card(p.fitCard, fit, 'Tight fit · “' + nm + '” breaks its slot', '',
      K.button({ label: 'Ask your AI to fix the fit', size: 'sm', icon: 'send', onClick: function () { askFix('fit'); } }));
    var mean = i > 0 ? (state.meaning[i] || []) : [];
    card(p.meanCard, mean, 'Meaning changed · “' + nm + '” says something else', '',
      K.button({ label: 'Ask your AI to keep the meaning', size: 'sm', icon: 'send', onClick: function () { askFix('meaning'); } }));
  }

  // pageFamilyName is the page's first named (non-generic) font family.
  function pageFamilyName() {
    var fams = (state.scheme && state.scheme.fontFamilies) || [];
    for (var i = 0; i < fams.length; i++) {
      var parts = fams[i].split(',');
      for (var j = 0; j < parts.length; j++) {
        var n = parts[j].trim().replace(/^['"]|['"]$/g, '');
        if (n && GENERIC_FONTS.indexOf(n.toLowerCase()) === -1 && n.toLowerCase() !== 'blinkmacsystemfont') return n;
      }
    }
    return '';
  }

  // renderScheme shows what the options are held to: page colours (the
  // role accent first) and the slot they must fit.
  function renderScheme() {
    var p = state.panel;
    p.scheme.textContent = '';
    var sc = state.scheme;
    if (!sc) return;
    var acc = state.roles && state.roles.accent;
    var cols = [];
    if (acc) cols.push(acc.value);
    (sc.palette || []).forEach(function (val) {
      var c = parseColor(val);
      if (!c || c.a < 0.9 || cols.length >= 5) return;
      for (var i = 0; i < cols.length; i++) {
        var o = parseColor(cols[i]);
        if (o && colorDistance(o, c) <= COLOR_TOLERANCE) return;
      }
      cols.push(val);
    });
    cols.forEach(function (val) { p.scheme.appendChild(swatch(val)); });
    var slot = state.slot, sl = '';
    if (slot && slot.gridColumns) sl = slot.gridColumns.split(/\s+/).length + ' col';
    else if (slot && slot.flexDirection) sl = 'flex ' + slot.flexDirection;
    var w = state.origGeom && state.origGeom.width;
    var s = document.createElement('span');
    s.className = 'sl';
    s.textContent = 'On-scheme · ' + plural((sc.palette || []).length, 'colour') + (sl ? ' · ' + sl : '') + (w ? ' · ' + w + 'px' : '');
    p.scheme.appendChild(s);
    p.scheme.title = 'Options are held to this page: ' + (sc.palette || []).length + ' colours' +
      (acc ? ', accent ' + (acc.cssVar || acc.value) : '') +
      (sc.fontFamilies ? ', ' + sc.fontFamilies[0] : '') + (sl ? ', slot ' + sl : '') + (slot && slot.gap ? ' · gap ' + slot.gap : '');
  }

  // ── Faithful previews ──────────────────────────────────────────────────────
  // buildPreviewDoc renders an alternative inside a copy of the target's own
  // wrapper chain: each ancestor keeps its tag, classes and attributes (so
  // `.cards .card .num` still matches) with its box neutralised, and the
  // target keeps its tag, classes, attributes and inline style at its measured
  // width. <html>/<body> attributes carry over (class="dark", data-theme).
  var PREVIEW_STRIP = 'display:block;margin:0;padding:0;border:0;width:auto;height:auto;min-width:0;' +
    'min-height:0;max-width:none;max-height:none;position:static;transform:none;overflow:visible;box-shadow:none';

  function escAttr(v) {
    return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  function attrString(el, skipStyle) {
    var os = window.__devtool_override_store;
    var oidAttr = os && os.OID_ATTR;
    var out = '';
    for (var i = 0; i < el.attributes.length; i++) {
      var a = el.attributes[i];
      var nm = a.name.toLowerCase();
      if (nm === 'style' && skipStyle) continue;
      if (nm === oidAttr || nm === SWAP_ATTR || nm.indexOf('on') === 0) continue;
      out += ' ' + a.name + '="' + escAttr(a.value) + '"';
    }
    return out;
  }

  function openTag(el, style, keepOwnStyle) {
    var own = keepOwnStyle ? (el.getAttribute('style') || '') : '';
    own = own.replace(/(^|;)\s*display\s*:\s*none\s*!important\s*;?/gi, '$1');
    var st = [own, style].filter(Boolean).join(';');
    return '<' + el.tagName.toLowerCase() + attrString(el, true) + (st ? ' style="' + escAttr(st) + '"' : '') + '>';
  }

  // widthOverride: the slot width to render at when the target itself is
  // hidden (the compare scrubber shows the original over the swapped option).
  function buildPreviewDoc(index, pad, widthOverride) {
    var altHTML = state.alternatives[index] != null ? state.alternatives[index] : '';
    var meta = state.altMeta && state.altMeta[index];
    var altStyle = (meta && meta.style) || '';
    var t = resolveTarget();
    var bg = '#fff', fg = '';
    try {
      var bodyCS = pageDom.computed(pageDom.body());
      var htmlCS = pageDom.computed(pageDom.html());
      var opaque = function (c) { return c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; };
      if (opaque(bodyCS.backgroundColor)) bg = bodyCS.backgroundColor;
      else if (opaque(htmlCS.backgroundColor)) bg = htmlCS.backgroundColor;
      fg = bodyCS.color || '';
    } catch (e) { /* defaults */ }
    var inner = altHTML, w = 0, h = 0;
    if (t) {
      var r = t.getBoundingClientRect();
      w = Math.round(widthOverride || r.width) || t.offsetWidth || 0;
      h = Math.round(r.height) || t.offsetHeight || 0;
      if (!h && index === 0 && state.origGeom) h = state.origGeom.height || 0;
      var chain = [];
      var a = t.parentElement;
      while (a && a !== pageDom.body() && a !== pageDom.html() && chain.length < 8) {
        chain.unshift(a);
        a = a.parentElement;
      }
      var open = '', close = '';
      for (var i = 0; i < chain.length; i++) {
        open += openTag(chain[i], PREVIEW_STRIP, false);
        close = '</' + chain[i].tagName.toLowerCase() + '>' + close;
      }
      var own = altStyle + ';box-sizing:border-box;margin:0' + (w ? ';width:' + w + 'px;max-width:none' : '');
      inner = open + openTag(t, own, true) + altHTML + '</' + t.tagName.toLowerCase() + '>' + close;
    } else if (altStyle) {
      inner = '<div style="' + escAttr(altStyle) + '">' + altHTML + '</div>';
    }
    var html = '<!doctype html><html' + attrString(pageDom.html(), false) + '><head><meta charset="utf-8">' +
      collectPageCSS() +
      '<style>html,body{margin:0;background:' + bg + (fg ? ';color:' + fg : '') + '}body{padding:' + (pad || 0) + 'px;overflow:hidden;min-height:0}</style>' +
      '</head><body' + (pageDom.body() ? attrString(pageDom.body(), true) : '') + '>' + inner + '</body></html>';
    var pw = w ? w + 2 * (pad || 0) : 0;
    var ph = h ? h + 2 * (pad || 0) : 0;
    return { html: html, width: pw, height: ph };
  }

  // renderFrame puts a preview document in an <iframe srcdoc>: true isolation
  // from React/HMR, with the site's own stylesheets.
  function renderFrame(doc, scale) {
    var f = document.createElement('iframe');
    f.className = 'frender';
    f.setAttribute('sandbox', 'allow-same-origin');
    f.setAttribute('title', 'Design preview');
    f.style.width = doc.width ? doc.width + 'px' : '100%';
    f.style.height = doc.height ? doc.height + 'px' : '160px';
    if (scale && scale !== 1) f.style.transform = 'scale(' + scale + ')';
    // Size the frame to what it really renders: an option taller than the
    // original must not be cropped to the original's height.
    f.addEventListener('load', function () {
      try {
        var h = f.contentDocument && f.contentDocument.documentElement.scrollHeight;
        if (!(h > 0)) return;
        f.style.height = h + 'px';
        var stage = f.parentNode;
        if (stage && stage.classList && stage.classList.contains('stage')) stage.style.height = Math.round(h * (scale || 1)) + 'px';
      } catch (e) { /* frame not readable: keep the measured height */ }
    });
    f.srcdoc = doc.html;
    return f;
  }


  // ── Docking ────────────────────────────────────────────────────────────────
  // positionSide docks the panel against free space, not just beside the
  // target rectangle. Hard obstacles (never covered): the selection, its
  // sibling components and the agnt bug. Soft obstacles (avoided, scored by
  // covered area): the rest of what is on screen around it: the siblings of
  // up to three ancestors (the next section, headings, the table below).
  // Candidates: the four sides of the selection, the four sides of its row
  // or grid, and the viewport's bottom-right / bottom-centre / top-right
  // corners. A zero-overlap candidate wins (nearest first); if every one
  // covers something, the panel collapses to its header, option row and
  // composer and takes the least-covering spot. A panel the user dragged by
  // its grip stays where it was pinned (double-click the grip to unpin).
  function dockWidthFor() {
    var vw = window.innerWidth || 1024;
    var want = 520;
    if (state.previewMode === 'side') {
      var t = resolveTarget();
      var w = (t && t.getBoundingClientRect().width) || (state.origGeom && state.origGeom.width) || 0;
      want = Math.max(520, Math.round(w) + 26);
    }
    return Math.max(300, Math.min(want, vw - 24));
  }

  function isDevtool(el) {
    return !!(el && el.id && typeof el.id === 'string' && el.id.indexOf('__devtool') === 0);
  }

  function visibleRect(r, vw, vh) {
    return r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
  }

  function obstaclesFor(t) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var hard = [t.getBoundingClientRect()];
    var soft = [];
    var parent = t.parentElement;
    if (parent) {
      var kids = parent.children;
      for (var i = 0; i < kids.length && i < 60; i++) {
        var k = kids[i];
        if (k === t || k === state.selectedElement || isDevtool(k)) continue;
        if (state.swap && (k === state.swap.clone || k === state.swap.target)) continue;
        var kr = k.getBoundingClientRect();
        if (visibleRect(kr, vw, vh)) hard.push(kr);
      }
    }
    var a = parent, depth = 0;
    while (a && a.parentElement && a !== pageDom.body() && depth < 3) {
      var sibs = a.parentElement.children;
      for (var j = 0; j < sibs.length && j < 40; j++) {
        var s = sibs[j];
        if (s === a || isDevtool(s) || s.tagName === 'SCRIPT' || s.tagName === 'STYLE') continue;
        var sr = s.getBoundingClientRect();
        if (visibleRect(sr, vw, vh)) soft.push(sr);
      }
      a = a.parentElement;
      depth++;
    }
    var bug = document.getElementById('__devtool-indicator') ||
      (mountRoot() && mountRoot().querySelector && mountRoot().querySelector('#__devtool-indicator'));
    if (bug && bug.getBoundingClientRect) {
      var br = bug.getBoundingClientRect();
      if (visibleRect(br, vw, vh)) hard.push(br);
    }
    return { hard: hard, soft: soft };
  }

  function overlapArea(a, b) {
    var x = Math.max(0, Math.min(a.left + a.width, b.left + (b.width != null ? b.width : b.right - b.left)) - Math.max(a.left, b.left));
    var y = Math.max(0, Math.min(a.top + a.height, b.top + (b.height != null ? b.height : b.bottom - b.top)) - Math.max(a.top, b.top));
    return x * y;
  }

  function insets() {
    var K = kit();
    try { return K.layout.safeInsets({ gap: 12 }); } catch (e) { return { top: 12, right: 12, bottom: 12, left: 12 }; }
  }

  // pickDock(r, row, w, h, obs, ins) -> { left, top, soft } — pure geometry.
  function pickDock(r, row, w, h, obs, ins) {
    var vw = window.innerWidth, vh = window.innerHeight, gap = 12;
    var minX = ins.left, maxX = vw - ins.right - w, minY = ins.top, maxY = vh - ins.bottom - h;
    var cx = function (x) { return Math.max(minX, Math.min(x, maxX)); };
    var cy = function (y) { return Math.max(minY, Math.min(y, maxY)); };
    var cands = [
      { left: cx(r.left), top: r.bottom + gap },             // below the selection
      { left: r.right + gap, top: cy(r.top) },               // right of it
      { left: r.left - gap - w, top: cy(r.top) },            // left of it
      { left: cx(r.left), top: r.top - gap - h }             // above it
    ];
    if (row) {
      cands.push({ left: row.right + gap, top: cy(row.top) });
      cands.push({ left: row.left - gap - w, top: cy(row.top) });
      cands.push({ left: cx(r.left), top: row.bottom + gap });
      cands.push({ left: cx(r.left), top: row.top - gap - h });
    }
    // Just past each nearby section (below or right of it): free space that
    // is still near the selection, before falling back to a viewport corner.
    for (var k = 0; k < obs.soft.length && k < 12; k++) {
      var so = obs.soft[k];
      cands.push({ left: cx(r.left), top: so.bottom + gap });
      cands.push({ left: so.right + gap, top: cy(r.top) });
    }
    cands.push({ left: maxX, top: maxY });                    // bottom-right
    cands.push({ left: cx(Math.round((vw - w) / 2)), top: maxY }); // bottom-centre
    cands.push({ left: maxX, top: minY });                    // top-right
    var best = null;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (c.left < minX - 0.5 || c.left > maxX + 0.5 || c.top < minY - 0.5 || c.top > maxY + 0.5) continue;
      var box = { left: c.left, top: c.top, width: w, height: h };
      var hit = false;
      for (var o = 0; o < obs.hard.length && !hit; o++) if (overlapArea(box, obs.hard[o]) > 0) hit = true;
      if (hit) continue;
      var soft = 0;
      for (var s = 0; s < obs.soft.length; s++) soft += overlapArea(box, obs.soft[s]);
      // Ties go to the nearest spot, so the panel stays by the selection.
      var dist = Math.abs(c.left + w / 2 - (r.left + r.width / 2)) + Math.abs(c.top + h / 2 - (r.top + r.height / 2));
      var score = soft * 4 + dist;
      if (!best || (soft === 0 && best.soft > 0) || ((soft === 0) === (best.soft === 0) && score < best.score)) {
        best = { left: c.left, top: c.top, soft: soft, score: score };
      }
    }
    return best;
  }

  function positionSide(opts) {
    var p = state.panel;
    if (!p || !p.dock) return;
    var dock = p.dock;
    var w = dockWidthFor();
    dock.style.width = w + 'px';
    dock.style.right = 'auto'; dock.style.bottom = 'auto';
    if (state.pinned) {
      var vw0 = window.innerWidth, vh0 = window.innerHeight, h0 = dock.offsetHeight || 150;
      dock.style.left = Math.round(Math.max(8, Math.min(state.pinned.left, vw0 - w - 8))) + 'px';
      dock.style.top = Math.round(Math.max(8, Math.min(state.pinned.top, vh0 - h0 - 8))) + 'px';
      return;
    }
    var t = visibleTarget();
    if (!t) {
      dock.style.left = ''; dock.style.top = '';
      dock.style.right = '16px'; dock.style.bottom = '16px';
      return;
    }
    var r = t.getBoundingClientRect();
    // Hold still while only the panel's own content changes (stepping options,
    // a chip wrapping, a status line): controls must not jump out from under
    // the pointer. Re-dock only when the element moves, the viewport or panel
    // width changes, or the panel would leave the viewport.
    var key = [Math.round(r.left), Math.round(r.top), Math.round(r.width), window.innerWidth, window.innerHeight, w].join(',');
    var hNow = dock.offsetHeight || 150;
    if (!opts || !opts.force) {
      if (state.dockKey === key && dock.style.top && dock.style.top !== 'auto') {
        var top0 = parseFloat(dock.style.top);
        if (top0 + hNow <= window.innerHeight - 4) return;
      }
    }
    state.dockKey = key;
    var row = t.parentElement && t.parentElement !== pageDom.body() ? t.parentElement.getBoundingClientRect() : null;
    if (row && !(row.width > 0)) row = null;
    var obs = obstaclesFor(t);
    var ins = insets();
    dock.removeAttribute('data-compact');
    var h = dock.offsetHeight || 150;
    var best = pickDock(r, row, w, h, obs, ins);
    if (!best || best.soft > 0) {
      // Every spot covers something: try the collapsed panel.
      dock.setAttribute('data-compact', '');
      var hc = dock.offsetHeight || 110;
      var small = pickDock(r, row, w, hc, obs, ins);
      if (small && (!best || small.soft < best.soft)) best = small;
      if (!best || best.soft === 0) dock.removeAttribute('data-compact');
      if (best && best.soft > 0) dock.setAttribute('data-compact', '');
    }
    if (!best) {
      var vh = window.innerHeight;
      best = { left: Math.max(ins.left, Math.min(r.left, window.innerWidth - w - ins.right)), top: Math.max(ins.top, vh - h - ins.bottom) };
    }
    // 'auto', not '': clearing them falls back to the stylesheet's
    // .dock{right:16px;bottom:16px}, and bottom + top together stretch the
    // panel down to the viewport foot (a tall empty slab beside the target).
    dock.style.left = Math.round(best.left) + 'px';
    dock.style.top = Math.round(best.top) + 'px';
  }

  // Drag the whole panel by the shell's grip, then pin it there. Capture on
  // the dock: the kit grip would otherwise drag only the header row.
  var PIN_KEY = '__devtool_design:pin';
  function wireDrag(grip) {
    var p = state.panel;
    if (!p || !grip) return;
    grip.title = 'Drag to move and pin · double-click to unpin';
    p.dock.addEventListener('pointerdown', function (e) {
      var path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(grip) === -1 || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      var r = p.dock.getBoundingClientRect();
      var dx = e.clientX - r.left, dy = e.clientY - r.top, moved = false;
      var move = function (ev) {
        if (!moved && Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 4) return;
        moved = true;
        state.pinned = { left: ev.clientX - dx, top: ev.clientY - dy };
        positionSide();
      };
      var up = function () {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        if (!moved) return;
        p.dock.setAttribute('data-pinned', '');
        try { sessionStorage.setItem(PIN_KEY, JSON.stringify(state.pinned)); } catch (er) { /* in-memory pin still works */ }
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
    }, true);
    grip.addEventListener('dblclick', function () {
      state.pinned = null;
      p.dock.removeAttribute('data-pinned');
      try { sessionStorage.removeItem(PIN_KEY); } catch (er) { /* nothing stored */ }
      positionSide({ force: true });
    });
  }

  function restorePin() {
    state.pinned = null;
    try {
      var raw = JSON.parse(sessionStorage.getItem(PIN_KEY) || 'null');
      if (raw && typeof raw.left === 'number' && typeof raw.top === 'number') state.pinned = raw;
    } catch (e) { /* corrupt entry: dock automatically */ }
    if (state.pinned && state.panel) state.panel.dock.setAttribute('data-pinned', '');
  }

  function positionOverlay() {
    var p = state.panel;
    if (!p || !p.olBox) return;
    var t = resolveTarget();
    if (!t) { p.olBox.style.display = 'none'; return; }
    var r = t.getBoundingClientRect();
    p.olBox.style.top = r.top + 'px';
    p.olBox.style.left = r.left + 'px';
    p.olBox.style.width = Math.max(40, r.width) + 'px';
    p.olBox.style.height = Math.max(24, r.height) + 'px';
  }

  // ── Selection ring ──────────────────────────────────────────────────────────
  // The element being redesigned is marked on the page itself: a ring 4px
  // outside whatever fills the slot (the option or the original), its radius
  // following the element's, with a tag naming the element, the option and
  // its place ("Revenue · Split header · 2 of 5"). Instant options are
  // drafts (dashed); a flagged option rings amber. The ring brightens on
  // every option change and settles to 45% after 1.2s so it stays out of the
  // way of judging the design. While O is held it reads "Original".
  function paintRing(changed) {
    var p = state.panel;
    if (!p || !p.ring) return;
    var ring = p.ring;
    var el = state.previewMode === 'side' || state.previewMode === 'overlay' ? resolveTarget() : visibleTarget();
    var r = el && el.getBoundingClientRect();
    if (!r || !(r.width > 0 && r.height > 0)) { ring.style.display = 'none'; return; }
    var pad = 4, radius = 8;
    try {
      var br = parseFloat(pageDom.computed(el).borderTopLeftRadius);
      if (br > 0) radius = Math.min(br + pad, 24);
    } catch (e) { /* default radius */ }
    ring.style.display = 'block';
    ring.style.left = Math.round(r.left - pad) + 'px';
    ring.style.top = Math.round(r.top - pad) + 'px';
    ring.style.width = Math.round(r.width + pad * 2) + 'px';
    ring.style.height = Math.round(r.height + pad * 2) + 'px';
    ring.style.borderRadius = radius + 'px';
    var i = state.currentIndex;
    var flagged = !state.holding && i > 0 && ((state.fit[i] && state.fit[i].length) || (state.meaning[i] && state.meaning[i].length));
    ring.className = 'ring' + (r.top - pad < 32 ? ' below' : '') + (!state.holding && altKind(i) === 'instant' ? ' draft' : '') + (flagged ? ' flag' : '');
    p.ringTag.textContent = state.holding ? 'Original' :
      (state.name ? state.name + ' · ' : '') + altName(i) + ' · ' + (i + 1) + ' of ' + state.alternatives.length;
    if (changed) {
      clearTimeout(state.ringTimer);
      state.ringTimer = setTimeout(function () { if (state.panel) state.panel.ring.classList.add('dim'); }, 1200);
      // Follow the option while its height settles.
      var until = Date.now() + 260;
      var follow = function () {
        if (!state.panel || Date.now() > until) return;
        try { paintRingBox(); } catch (e) { return; } // page torn down mid-follow
        requestAnimationFrame(follow);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(follow);
    } else if (state.ringTimer == null) {
      ring.classList.add('dim');
    }
  }

  function paintRingBox() {
    var p = state.panel;
    var el = state.previewMode === 'side' || state.previewMode === 'overlay' ? resolveTarget() : visibleTarget();
    var r = el && el.getBoundingClientRect();
    if (!p || !r || !(r.width > 0)) return;
    p.ring.style.left = Math.round(r.left - 4) + 'px';
    p.ring.style.top = Math.round(r.top - 4) + 'px';
    p.ring.style.width = Math.round(r.width + 8) + 'px';
    p.ring.style.height = Math.round(r.height + 8) + 'px';
  }

  // ── Compare scrubber ────────────────────────────────────────────────────────
  // Inside the element's own box: the option stays in the real slot, the
  // original (rendered at the same width with the page CSS) lies over it,
  // clipped to the left of a draggable divider. Drag it, or use [ and ]
  // (10%) and the arrow keys on the focused divider; it springs to 0, 50 or
  // 100% when released within 8% of one. Holding O flips fully to the
  // original. Tags name each side.
  function showCompare() {
    var p = state.panel, K = kit();
    if (!p) return;
    var clone = state.swap && state.swap.clone;
    p.cmp.textContent = '';
    if (!clone || state.currentIndex === 0) { p.cmp.style.display = 'none'; return; }
    var w = (state.origGeom && state.origGeom.width) || Math.round(clone.getBoundingClientRect().width);
    var orig = div('cmp-orig');
    orig.appendChild(renderFrame(buildPreviewDoc(0, 0, w), 1));
    var divider = div('cmp-div');
    divider.tabIndex = 0;
    divider.setAttribute('role', 'slider');
    divider.setAttribute('aria-label', 'Compare the original with “' + altName(state.currentIndex) + '”');
    divider.setAttribute('aria-valuemin', '0');
    divider.setAttribute('aria-valuemax', '100');
    var grip = div('cmp-grip');
    if (K) grip.appendChild(K.icon('grip', 14));
    divider.appendChild(grip);
    var tl = div('cmp-tag l'); tl.textContent = 'Original';
    var tr = div('cmp-tag r'); tr.textContent = altName(state.currentIndex);
    p.cmp.appendChild(orig); p.cmp.appendChild(divider); p.cmp.appendChild(tl); p.cmp.appendChild(tr);
    p.cmpOrig = orig; p.cmpDiv = divider;
    divider.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      try { divider.setPointerCapture(e.pointerId); } catch (er) { /* synthetic event */ }
      var move = function (ev) {
        var r = p.cmp.getBoundingClientRect();
        if (r.width > 0) setCompare((ev.clientX - r.left) / r.width * 100, false);
      };
      var up = function () {
        divider.removeEventListener('pointermove', move);
        divider.removeEventListener('pointerup', up);
        divider.removeEventListener('pointercancel', up);
        var v = state.cmpPos;
        var snap = [0, 50, 100].filter(function (s) { return Math.abs(s - v) <= 8; })[0];
        if (snap != null) setCompare(snap, true);
      };
      divider.addEventListener('pointermove', move);
      divider.addEventListener('pointerup', up);
      divider.addEventListener('pointercancel', up);
    });
    divider.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        nudgeCompare(e.key === 'ArrowRight' ? 10 : -10);
      }
    });
    if (state.cmpPos == null) state.cmpPos = 50;
    p.cmp.style.display = 'block';
    positionCompare();
  }

  function hideCompare() {
    var p = state.panel;
    if (!p || !p.cmp) return;
    p.cmp.style.display = 'none';
    p.cmp.textContent = '';
    p.cmpOrig = p.cmpDiv = null;
  }

  function positionCompare() {
    var p = state.panel;
    if (!p || !p.cmpOrig) return;
    var clone = state.swap && state.swap.clone;
    if (!clone) return;
    var r = clone.getBoundingClientRect();
    var oh = (state.origGeom && state.origGeom.height) || r.height;
    var ow = (state.origGeom && state.origGeom.width) || r.width;
    p.cmp.style.left = r.left + 'px';
    p.cmp.style.top = r.top + 'px';
    p.cmp.style.width = r.width + 'px';
    p.cmp.style.height = Math.max(r.height, oh) + 'px';
    p.cmpOrig.style.width = ow + 'px';
    p.cmpOrig.style.height = oh + 'px';
    setCompare(state.cmpPos == null ? 50 : state.cmpPos, false);
  }

  function setCompare(pos, spring) {
    var p = state.panel;
    pos = Math.max(0, Math.min(100, Math.round(pos)));
    if (!state.holding) state.cmpPos = pos;
    if (!state.holding || pos !== 100) state.cmpPrev = state.cmpPos;
    if (!p || !p.cmpOrig) return;
    var springy = !!spring && !reduceMotion();
    p.cmpOrig.classList.toggle('spring', springy);
    p.cmpDiv.classList.toggle('spring', springy);
    p.cmpOrig.style.clipPath = 'inset(0 ' + (100 - pos) + '% 0 0)';
    p.cmpDiv.style.left = pos + '%';
    p.cmpDiv.setAttribute('aria-valuenow', String(pos));
    p.cmpDiv.setAttribute('aria-valuetext', pos + '% original');
  }

  function nudgeCompare(delta) {
    setCompare((state.cmpPos == null ? 50 : state.cmpPos) + delta, true);
  }

  // sessionStorage persistence: HMR/Turbopack recompiles were thrashing the
  // in-memory alternatives list (count bounced 4→3→1→4). Keyed by oid+path so a
  // recompile re-hydrates instead of losing work.
  function persistKey() { return '__devtool_design:' + (state.oid || state.selector || '') + ':' + location.pathname; }
  function persistAlternatives() {
    try {
      sessionStorage.setItem(persistKey(), JSON.stringify({
        alternatives: state.alternatives, altMeta: state.altMeta,
        originalHTML: state.originalHTML, currentIndex: state.currentIndex
      }));
    } catch (e) { /* storage disabled — in-memory still works */ }
  }
  var MODE_KEY = '__devtool_design:preview-mode';
  function persistMode() { try { sessionStorage.setItem(MODE_KEY, state.previewMode); } catch (e) {} }
  function restorePersisted() {
    try {
      var mode = sessionStorage.getItem(MODE_KEY);
      if (mode && MODES.some(function (m) { return m.id === mode; })) state.previewMode = mode;
      var raw = sessionStorage.getItem(persistKey());
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (saved && Array.isArray(saved.alternatives) && saved.alternatives.length > state.alternatives.length) {
        state.alternatives = saved.alternatives;
        state.altMeta = saved.altMeta || state.altMeta;
        if (typeof saved.currentIndex === 'number') state.currentIndex = saved.currentIndex;
        for (var i = 1; i < state.alternatives.length; i++) state.meaning[i] = contentChanges(state.alternatives[i]);
      }
    } catch (e) { /* corrupt entry — ignore, start fresh */ }
  }

  // hideControls tears down the panel + its global listeners. The panel
  // leaves with a short fade unless motion is reduced.
  function hideControls() {
    removeSwap();
    state.holding = false;
    stopTicker();
    clearTimeout(state.ringTimer);
    state.ringTimer = null;
    if (state.shipWatch) { state.shipWatch.disconnect(); state.shipWatch = null; }
    if (state.offBus) { state.offBus(); state.offBus = null; }
    if (state.receipt && state.receipt.stepper) { state.receipt.stepper.destroy(); }
    state.receipt = null;
    if (state.onKey) {
      document.removeEventListener('keydown', state.onKey);
      document.removeEventListener('keyup', state.onKeyUp);
      state.onKey = state.onKeyUp = null;
    }
    if (state.reposition) {
      window.removeEventListener('scroll', state.reposition, true);
      window.removeEventListener('resize', state.reposition, true);
      state.reposition = null;
    }
    var p = state.panel;
    if (p) {
      state.panel = null;
      if (p.shell && p.shell.isOpen()) p.shell.close('api');
      if (p.olHost && p.olHost.parentNode) p.olHost.parentNode.removeChild(p.olHost);
      var host = p.host;
      if (!reduceMotion() && host && host.isConnected) {
        p.dock.setAttribute('data-leaving', '');
        setTimeout(function () { if (host.parentNode) host.parentNode.removeChild(host); }, 160);
      } else if (host && host.parentNode) {
        host.parentNode.removeChild(host);
      }
    }
  }

  function swapInPlace(index, opts) {
    opts = opts || {};
    var before = visibleTarget();
    var prevH = before ? before.getBoundingClientRect().height : 0;
    removeSwap();
    var target = resolveTarget();
    if (!target || !target.parentNode) return;
    var shown = target;
    if (index !== 0) {
      var clone = target.cloneNode(false);
      clone.removeAttribute('id');
      var os = window.__devtool_override_store;
      if (os && os.OID_ATTR) clone.removeAttribute(os.OID_ATTR);
      clone.setAttribute(SWAP_ATTR, String(index));
      var meta = state.altMeta && state.altMeta[index];
      if (meta && meta.style) clone.setAttribute('style', (clone.getAttribute('style') || '') + ';' + meta.style);
      clone.innerHTML = state.alternatives[index] || '';
      var parent = target.parentNode;
      parent.insertBefore(clone, target.nextSibling);
      var priorDisplay = {
        value: target.style.getPropertyValue('display'),
        priority: target.style.getPropertyPriority('display')
      };
      hideTarget(target);
      // A re-render may drop the clone or rewrite the target's inline style;
      // either way, put the swap back.
      var observer = new MutationObserver(function () {
        if (!state.swap || state.swap.clone !== clone || (state.previewMode !== 'inplace' && state.previewMode !== 'compare')) return;
        if (!clone.isConnected || !target.isConnected) { swapInPlace(state.currentIndex, { instant: true }); return; }
        if (target.style.getPropertyValue('display') !== 'none') hideTarget(target);
      });
      observer.observe(parent, { childList: true });
      observer.observe(target, { attributes: true, attributeFilter: ['style'] });
      state.swap = { target: target, clone: clone, observer: observer, priorDisplay: priorDisplay };
      shown = clone;
      // Measure before any animation moves the box.
      if (state.fit) state.fit[index] = checkFit(clone);
    }
    if (!opts.instant) animateIn(shown, prevH, opts.dir || 0);
  }

  // animateIn: the option enters instead of hard-cutting. Opacity and a 6px
  // slide in the direction of travel (next from the right, previous from the
  // left), and when the height changes the box grows or shrinks from the old
  // height so the rows below glide. Web Animations only: nothing is written
  // to the element's style, so the page's own reconciliation never sees it.
  // Reduced motion: an 80ms opacity fade. A held-O peek never animates.
  function animateIn(el, prevH, dir) {
    if (!el || typeof el.animate !== 'function' || state.holding) return;
    try {
      if (reduceMotion()) {
        el.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 80, easing: 'linear' });
        return;
      }
      var dx = dir > 0 ? 6 : (dir < 0 ? -6 : 0);
      el.animate([
        { opacity: 0, transform: 'translate(' + dx + 'px, ' + (dx ? 0 : 6) + 'px)' },
        { opacity: 1, transform: 'none' }
      ], { duration: 180, easing: easeRaw('emphasized') });
      var h = el.getBoundingClientRect().height;
      if (prevH > 0 && h > 0 && Math.abs(h - prevH) > 1) {
        el.animate([
          { height: prevH + 'px', overflow: 'hidden', boxSizing: 'border-box' },
          { height: h + 'px', overflow: 'hidden', boxSizing: 'border-box' }
        ], { duration: 200, easing: easeRaw('standard') });
      }
    } catch (e) { /* animation refused: the swap itself already happened */ }
  }

  function removeSwap() {
    var sw = state.swap;
    if (!sw) return;
    state.swap = null;
    sw.observer.disconnect();
    if (sw.clone.parentNode) sw.clone.parentNode.removeChild(sw.clone);
    var prior = sw.priorDisplay;
    if (prior.value) sw.target.style.setProperty('display', prior.value, prior.priority);
    else sw.target.style.removeProperty('display');
  }

  // Navigate to next alternative
  function next() {
    if (state.currentIndex < state.alternatives.length - 1) {
      applyAlternative(state.currentIndex + 1);
    } else {
      // No more alternatives - request new ones from agent
      requestAlternatives();
    }
  }

  // Navigate to previous alternative
  function previous() {
    if (state.currentIndex > 0) {
      applyAlternative(state.currentIndex - 1);
    }
  }

  // Select an alternative for preview. Never writes into the framework-owned
  // target subtree (React reconciliation / HMR would wipe it and the stored
  // selector would go stale); renderPreview swaps or frames it instead.
  function applyAlternative(index) {
    if (typeof index !== 'number' || isNaN(index) || index < 0 || index >= state.alternatives.length) return;
    var dir = index > state.currentIndex ? 1 : (index < state.currentIndex ? -1 : 0);
    state.currentIndex = index;
    persistAlternatives();
    renderPreview({ dir: dir });
  }

  // Add one alternative. Storing NEVER depends on a live target node — mid-HMR
  // the node may be briefly absent, and a store that touches the DOM would throw
  // and lose the alternative. We store + persist first, then best-effort render.
  // meta = {label:'variation', note:'<direction>', style?:'<wrapper css>'}.
  // Off-scheme colours or fonts are refused with the clashes listed, so the
  // agent can correct and resend. Options that change what a stat card says
  // are accepted but flagged (meaning guard); options that break the slot
  // are flagged when they are swapped in (fit guard).
  function addAlternative(html, meta) {
    if (typeof html !== 'string') return { error: 'html must be a string' };
    var clashes = findSchemeClashes(html, meta && meta.style);
    if (clashes.length) return rejectClash([{ clashes: clashes, name: metaName(meta) }]);
    state.alternatives.push(html);
    if (!state.altMeta) state.altMeta = [];
    var m = (meta && typeof meta === 'object') ? meta : { label: 'variation', note: '' };
    var idx = state.alternatives.length - 1;
    state.altMeta[idx] = stampRound(m);
    if (state.meaning) state.meaning[idx] = contentChanges(html);
    var res = landArrivals(1);
    return { success: true, index: idx, total: state.alternatives.length, shown: res.shown, flagged: (state.meaning && state.meaning[idx]) || [] };
  }

  // Batch add — push the whole concurrent variation set in one round-trip so a
  // recompile can't race individual adds (the cause of mid-session add failures).
  // items = [{html, label?, note?}, ...].
  function addAlternatives(items) {
    if (!Array.isArray(items)) return { error: 'items must be an array' };
    var added = 0, rejected = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      if (typeof it.html !== 'string') { rejected.push({ index: i, error: 'html must be a string' }); continue; }
      var clashes = findSchemeClashes(it.html, it.style);
      if (clashes.length) { rejected.push({ index: i, clashes: clashes }); continue; }
      state.alternatives.push(it.html);
      if (!state.altMeta) state.altMeta = [];
      var idx = state.alternatives.length - 1;
      state.altMeta[idx] = stampRound({ label: it.label || 'variation', note: it.note || '', style: it.style || '', name: it.name });
      if (state.meaning) state.meaning[idx] = contentChanges(it.html);
      added++;
    }
    if (rejected.length) {
      rejectClash(rejected.filter(function (r) { return r.clashes; }).map(function (r) {
        return { clashes: r.clashes, name: metaName(items[r.index]) };
      }), true);
    }
    if (added > 0) landArrivals(added);
    var res = { success: added > 0, added: added, total: state.alternatives.length };
    if (rejected.length) { res.rejected = rejected; res.hint = CLASH_HINT; }
    return res;
  }

  // stampRound ties an arriving option to the prompt that asked for it.
  function stampRound(meta) {
    var req = state.pendingRequest;
    if (req && req.message && !meta.prompt) meta.prompt = req.message;
    return meta;
  }

  // landArrivals shows new options. The newest is selected unless the user
  // has been stepping through options since the request went out; then it
  // waits behind a "View" action instead of yanking the view away.
  function landArrivals(n) {
    var newest = state.alternatives.length - 1;
    var steal = !state.navSinceSend;
    if (steal) state.currentIndex = newest;
    persistAlternatives();
    noteArrivals(n, steal ? -1 : newest);
    if (state.panel) renderPreview({ dir: steal ? 1 : 0 });
    return { shown: steal };
  }

  // ── Talking to the agent ────────────────────────────────────────────────────
  // Every design message carries a client_id; the proxy answers with a
  // panel_ack (delivered / logged / failed) that reaches us as message.ack on
  // the activity bus. Sent messages are published as message.sent.
  var idSeq = 0;
  function newClientId() {
    idSeq++;
    return 'design-' + Date.now().toString(36) + '-' + idSeq + '-' + Math.random().toString(36).slice(2, 6);
  }

  // sendTracked(type, data, label) -> client_id, or null when not sent.
  function sendTracked(type, data, label) {
    var core = getCore();
    if (!core || !core.send) return null;
    var id = newClientId();
    data.client_id = id;
    if (!core.send(type, data)) return null;
    var bus = activity();
    if (bus) {
      try { bus.publish('message.sent', { ref: id, surface: 'design', label: label || type }); } catch (e) { /* bus refused */ }
    }
    return id;
  }

  // Request new alternatives from agent. Captures a screenshot of the live
  // segment first (async, best-effort) and includes it so the agent sees what it
  // is redesigning. A passed-in shot is reused to avoid a double capture when
  // chat() already grabbed one.
  function requestAlternatives(shot, fromChat) {
    var core = getCore();
    if (!core || !core.send) {
      console.error('[Design] Core not available');
      setStatus('Not sent · agnt is not loaded on this page', 'danger');
      return;
    }
    var emit = function (screenshot) {
      var ref = sendTracked('design_request', {
        timestamp: Date.now(),
        selector: state.selector,
        xpath: state.xpath,
        currentHTML: state.alternatives[state.currentIndex],
        originalHTML: state.originalHTML,
        contextHTML: state.contextHTML,
        metadata: state.metadata,
        alternativesCount: state.alternatives.length,
        instantCount: altCounts().instant,
        agentCount: altCounts().agent,
        chatHistory: state.chatHistory,
        scheme: state.scheme || undefined,
        slot: state.slot || undefined,
        exemplars: state.exemplars || undefined,
        constraints: buildConstraints() || undefined,
        screenshot: screenshot || undefined
      }, 'More design options');
      if (fromChat) return;
      if (ref) {
        state.navSinceSend = false;
        state.pendingRequest = { kind: 'more', ref: ref, lead: 'Asked your AI for more options', base: state.alternatives.length, at: Date.now() };
        setStatus('Asked your AI for more options', 'agent');
        startTicker();
        if (state.panel) renderDots();
      } else {
        setStatus('Not sent · agnt is not connected', 'danger');
      }
    };
    if (shot !== undefined) { emit(shot); return; }
    captureSegment(emit);
  }

  // onActivity: the proxy's ack for our messages, and the agent's own actions
  // while a request or a ship is open. Only observed events move anything.
  function onActivity(ev) {
    if (!state.panel || !ev) return;
    var req = state.pendingRequest;
    var rc = state.receipt;
    if (ev.kind === 'message.ack') {
      if (req && ev.ref === req.ref) {
        req.ack = ev.status;
        if (ev.status === 'failed') {
          req.arrived = true;
          stopTicker();
          setStatus('Not sent · ' + (ev.error || 'your AI session did not accept it'), 'danger',
            req.message ? { label: 'Retry', onClick: function () { chat(req.message); } } : null);
          renderDots();
        } else if (ev.status === 'logged') {
          setStatus(req.lead + ' · saved in agnt\u2019s proxy log; no AI session is attached', 'warning', null,
            'Start your AI with agnt run so it receives design requests live');
        } else {
          setStatus(req.lead + ' · your AI has it', 'agent');
          startTicker();
        }
      }
      if (rc && ev.ref === rc.ref) {
        if (ev.status === 'delivered') rc.stepper.set('sent', 'your AI edits the source for “' + rc.name + '”');
        else if (ev.status === 'logged') rc.stepper.set('saved', 'no live AI took it; it is in agnt\u2019s proxy log');
        else rc.stepper.set('failed', ev.error || 'your AI session did not accept it');
      }
      return;
    }
    if (ev.kind === 'agent.exec' || (ev.kind === 'agent.tool' && ev.action === 'call')) {
      var what = ev.phrase ? String(ev.phrase).replace(/^AI is /, '') : '';
      if (rc && rc.stepper.stage() && rc.stepper.stage() !== 'sending' && rc.stepper.stage() !== 'failed') {
        rc.stepper.set('working', what);
      }
      if (req && !req.arrived && req.ack && req.ack !== 'failed') {
        req.working = what || 'working';
        renderTicker();
      }
    }
  }

  // The waiting line: elapsed time in tabular figures, "Agent working" only
  // once the agent has visibly acted, a nudge at 20s and Resend at 60s.
  function startTicker() {
    stopTicker();
    state.ticker = setInterval(renderTicker, 1000);
  }
  function stopTicker() {
    if (state.ticker) { clearInterval(state.ticker); state.ticker = null; }
  }
  function renderTicker() {
    var req = state.pendingRequest;
    if (!state.panel || !req || req.arrived) { stopTicker(); return; }
    if (req.ack === 'logged' || req.ack === 'failed') return;
    var s = Math.floor((Date.now() - req.at) / 1000);
    var clock = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    var head = req.message ? 'Sent “' + clip(req.message, 120) + '”' : req.lead;
    if (req.working) {
      setStatus(head + ' · AI working · ' + req.working + ' · ' + clock, 'agent');
    } else if (s >= 60) {
      setStatus(head + ' · no reply for ' + clock + ' · is your AI running?', 'warning',
        { label: 'Resend', onClick: function () { if (req.message) chat(req.message); else requestAlternatives(); } });
    } else if (s >= 20) {
      setStatus(head + ' · still waiting ' + clock + ' · is your AI running?', 'warning');
    } else {
      setStatus(head + ' · waiting for your AI ' + clock, 'agent');
    }
  }

  // noteArrivals reports agent options landing, tied to the request that
  // asked for them; when the view was not moved, a View action jumps there.
  function noteArrivals(n, waiting) {
    if (!state.panel) return;
    var req = state.pendingRequest;
    if (state.refusals && state.refusals.length) state.guardCollapsed = true;
    if (req) req.arrived = true;
    stopTicker();
    var what = plural(n, 'new option') + ' received';
    if (req && req.message) what += ' for “' + clip(req.message, 120) + '”';
    else if (req) what += ' from your AI';
    var action = waiting >= 0 ? { label: 'View', onClick: function () { userGo(waiting); } } : null;
    setStatus(what, 'success', action);
  }

  // askFix sends the measured fit or meaning issues of the option on screen
  // back to the agent as a refinement.
  function askFix(kind) {
    var i = state.currentIndex;
    var nm = altName(i);
    var list = kind === 'fit' ? (state.fit[i] || []) : (state.meaning[i] || []);
    if (!list.length) return false;
    var msg = kind === 'fit'
      ? 'Fix the fit of “' + nm + '” at ' + ((state.origGeom && state.origGeom.width) || '?') + 'px: ' + list.join('; ')
      : 'Keep what the metric says in “' + nm + '”: ' + list.join('; ');
    return chat(msg, { intent: kind === 'fit' ? 'fit' : undefined, fitIssues: kind === 'fit' ? list : undefined, contentChanges: kind === 'meaning' ? list : undefined });
  }


  // Extract a compact design-token scheme from the live DOM so generated
  // alternatives match the proxied app's look, plus every distinct colour seen
  // (the clash check's allow-list). Bounded element sample, fully guarded — any
  // failure yields {scheme: null, colors: []} rather than blocking design mode.
  function extractScheme(element) {
    try {
      var rank = function (counts, limit) {
        return Object.keys(counts)
          .sort(function (a, b) { return counts[b] - counts[a]; })
          .slice(0, limit);
      };
      var bump = function (counts, val) {
        if (!val) return;
        val = ('' + val).trim();
        if (!val || val === 'none' || val === 'normal' || val === 'auto') return;
        // Skip fully transparent / zero noise.
        if (val === 'rgba(0, 0, 0, 0)' || val === 'transparent' || val === '0px') return;
        counts[val] = (counts[val] || 0) + 1;
      };

      var palette = {}, families = {}, sizes = {}, weights = {},
          spacing = {}, radius = {}, shadows = {}, fills = {};

      // Sample: selected element + ancestors + a bounded slice of the document.
      var nodes = [];
      var n = element;
      while (n && n.nodeType === 1 && nodes.length < 20) { nodes.push(n); n = n.parentElement; }
      // The element's own subtree: its colours are on the page by definition.
      var own = element.querySelectorAll('*');
      for (var o = 0; o < own.length && o < 80; o++) nodes.push(own[o]);
      var all = pageDom.queryAll('*');
      var cap = Math.min(all.length, 400);
      var stride = Math.max(1, Math.floor(all.length / cap));
      for (var i = 0; i < all.length && nodes.length < 500; i += stride) { nodes.push(all[i]); }

      for (var j = 0; j < nodes.length; j++) {
        // agnt's own injected UI (the #__devtool-root host is `all: initial`:
        // a serif default face, black ink) is not the page's scheme.
        if (pageDom.isAgntNode(nodes[j])) continue;
        var cs;
        try { cs = pageDom.computed(nodes[j]); } catch (e) { continue; }
        if (!cs) continue;
        bump(palette, cs.color);
        bump(palette, cs.backgroundColor);
        bump(palette, cs.borderTopColor);
        bump(fills, cs.color);
        bump(fills, cs.backgroundColor);
        bump(families, cs.fontFamily);
        bump(sizes, cs.fontSize);
        bump(weights, cs.fontWeight);
        bump(spacing, cs.paddingTop);
        bump(spacing, cs.marginTop);
        bump(spacing, cs.gap);
        bump(radius, cs.borderTopLeftRadius);
        bump(shadows, cs.boxShadow);
      }

      var scheme = {
        palette: rank(palette, 8),
        fontFamilies: rank(families, 4),
        fontSizes: rank(sizes, 8),
        fontWeights: rank(weights, 5),
        spacing: rank(spacing, 8),
        radius: rank(radius, 6),
        shadows: rank(shadows, 4),
        cssVars: extractCSSVars()
      };

      var colors = Object.keys(palette).map(parseColor);
      Object.keys(scheme.cssVars).forEach(function (k) { colors.push(parseColor(scheme.cssVars[k])); });
      colors = colors.filter(Boolean);

      // Drop empties; return null if nothing usable so the agent prompt omits
      // the scheme block entirely.
      var hasAny = false;
      Object.keys(scheme).forEach(function (k) {
        var v = scheme[k];
        if (Array.isArray(v) && v.length === 0) { delete scheme[k]; }
        else if (k === 'cssVars' && (!v || Object.keys(v).length === 0)) { delete scheme[k]; }
        else { hasAny = true; }
      });
      return { scheme: hasAny ? scheme : null, colors: colors, roles: resolveRoles(scheme.cssVars || {}, fills) };
    } catch (e) {
      return { scheme: null, colors: [], roles: {} };
    }
  }

  // resolveRoles finds the page's real accent, by role before frequency:
  //   1. a custom property NAMED for the role (--accent, --acc, --brand,
  //      --primary, --color-primary, --brand-500 …), bare names first;
  //   2. the most common saturated fill on interactive elements (buttons,
  //      links), the colour the site actually uses for "act here";
  //   3. the most frequent saturated text/background colour — never a colour
  //      seen only as a border (a saturated --line once won "Emphasis").
  // Returns {accent: {value, cssVar?, source}} or {}.
  var ROLE_VAR = /^--(?:color-|clr-|c-)?(accent|acc|brand|primary)(?:[-_]?(\d+|color|main|base|default))?$/i;
  function resolveRoles(cssVars, fills) {
    var usable = function (v) {
      var c = parseColor(v);
      return c && c.a >= 0.9 && saturation(c) >= 0.25 ? c : null;
    };
    var names = Object.keys(cssVars || {}).filter(function (k) { return ROLE_VAR.test(k); });
    var suffix = function (k) { return ROLE_VAR.exec(k)[2] ? 1 : 0; };
    names.sort(function (a, b) { return suffix(a) - suffix(b); });
    var rootCS = null;
    try { rootCS = pageDom.computed(pageDom.html()); } catch (e) { rootCS = null; }
    for (var i = 0; i < names.length; i++) {
      var raw = (rootCS && rootCS.getPropertyValue(names[i]).trim()) || cssVars[names[i]];
      if (usable(raw)) return { accent: { value: raw, cssVar: names[i], source: 'css-var' } };
    }
    try {
      var counts = {};
      var ints = pageDom.queryAll('button, [role="button"], a[href], input[type="submit"]');
      for (var j = 0; j < ints.length && j < 80; j++) {
        if (pageDom.isAgntNode(ints[j])) continue;
        var cs = pageDom.computed(ints[j]);
        if (usable(cs.backgroundColor)) counts[cs.backgroundColor] = (counts[cs.backgroundColor] || 0) + 2;
        else if (usable(cs.color)) counts[cs.color] = (counts[cs.color] || 0) + 1;
      }
      var top = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
      if (top) return { accent: { value: top, source: 'interactive' } };
    } catch (e) { /* fall through */ }
    var ranked = Object.keys(fills || {}).sort(function (a, b) { return fills[b] - fills[a]; });
    for (var k = 0; k < ranked.length; k++) {
      if (usable(ranked[k])) return { accent: { value: ranked[k], source: 'fill' } };
    }
    return {};
  }

  // Read declared --* custom properties from :root rules of the HOST PAGE's
  // stylesheets (pageDom: agnt's sheets and --agnt-*/--devtool-* excluded).
  // Cross-origin sheets throw on cssRules access — skipped. Capped at 30.
  function extractCSSVars() {
    var vars = {};
    try {
      var sheets = pageDom.styleSheets(); // agnt's sheets already excluded
      for (var s = 0; s < sheets.length; s++) {
        var rules;
        try { rules = sheets[s].cssRules; } catch (e) { continue; }
        if (!rules) continue;
        for (var r = 0; r < rules.length; r++) {
          var rule = rules[r];
          if (!rule.selectorText || rule.selectorText.indexOf(':root') === -1) continue;
          var style = rule.style;
          if (!style) continue;
          for (var p = 0; p < style.length; p++) {
            var prop = style[p];
            if (prop && prop.indexOf('--') === 0 && !pageDom.isAgntProperty(prop) && Object.keys(vars).length < 30) {
              vars[prop] = style.getPropertyValue(prop).trim();
            }
          }
        }
      }
    } catch (e) { /* best-effort */ }
    return vars;
  }


  // ── Colour maths ────────────────────────────────────────────────────────────
  // parseColor reads hex, rgb()/rgba() and hsl()/hsla() (comma or space syntax)
  // into {r,g,b,a}. Anything else — names, var(), color-mix() — yields null.
  function parseColor(str) {
    var s = String(str || '').trim().toLowerCase(), m;
    if ((m = /^#([0-9a-f]{3,8})$/.exec(s))) {
      var h = m[1];
      if (h.length === 3 || h.length === 4) h = h.replace(/./g, '$&$&');
      if (h.length !== 6 && h.length !== 8) return null;
      return {
        r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
      };
    }
    if (!(m = /^(rgba?|hsla?)\(([^()]*)\)$/.exec(s))) return null;
    var parts = m[2].split(/[\s,\/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    var frac = function (v, scale) { return v.slice(-1) === '%' ? parseFloat(v) / 100 * scale : parseFloat(v); };
    var a = parts.length > 3 ? frac(parts[3], 1) : 1;
    var c;
    if (m[1].charAt(0) === 'r') {
      c = { r: frac(parts[0], 255), g: frac(parts[1], 255), b: frac(parts[2], 255), a: a };
    } else {
      c = hslToRgb(parseFloat(parts[0]), parseFloat(parts[1]) / 100, parseFloat(parts[2]) / 100, a);
    }
    return (isNaN(c.r) || isNaN(c.g) || isNaN(c.b) || isNaN(c.a)) ? null : c;
  }

  function hslToRgb(h, s, l, a) {
    h = ((h % 360) + 360) % 360 / 360;
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    var ch = function (t) {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return { r: ch(h + 1 / 3) * 255, g: ch(h) * 255, b: ch(h - 1 / 3) * 255, a: a };
  }

  function colorDistance(x, y) {
    var dr = x.r - y.r, dg = x.g - y.g, db = x.b - y.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  }

  function luminance(c) {
    var lin = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  }

  function contrastRatio(x, y) {
    var a = luminance(x), b = luminance(y);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  function saturation(c) {
    var max = Math.max(c.r, c.g, c.b), min = Math.min(c.r, c.g, c.b);
    return max === 0 ? 0 : (max - min) / max;
  }

  // ── Scheme clash check ──────────────────────────────────────────────────────
  // An alternative may only use colours the page already renders (within
  // COLOR_TOLERANCE, so rounding and alpha variants pass) and font families the
  // page already loads. Literals are read from style attributes, <style> blocks
  // and SVG paint attributes; var(--…) and keywords always pass.
  var COLOR_TOLERANCE = 24;
  var GENERIC_FONTS = ['inherit', 'initial', 'unset', 'serif', 'sans-serif', 'monospace', 'system-ui',
    'ui-sans-serif', 'ui-serif', 'ui-monospace', 'cursive', 'fantasy', '-apple-system'];
  var CLASH_HINT = 'Use only the page palette, its CSS variables (var(--…)) and its font families; ' +
    'prefer the classes the page already uses.';

  function styleContexts(text) {
    var out = [], m;
    var attr = /\b(?:style|fill|stroke|color|bgcolor|stop-color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
    while ((m = attr.exec(text))) out.push(m[1] != null ? m[1] : m[2]);
    var block = /<style[^>]*>([\s\S]*?)<\/style>/gi;
    while ((m = block.exec(text))) out.push(m[1]);
    return out;
  }

  // findSchemeClashes returns a human-readable entry per off-scheme literal in
  // the alternative's markup (plus its wrapper style). Empty when the page gave
  // us nothing to judge against.
  function findSchemeClashes(markup, wrapperStyle) {
    var colors = state.pageColors || [];
    if (!colors.length) return [];
    var css = styleContexts(markup);
    if (wrapperStyle) css.push(wrapperStyle);
    css = css.join(';');
    var clashes = [], seen = {}, m;
    var lit = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^()]*\)/gi;
    while ((m = lit.exec(css))) {
      var c = parseColor(m[0]);
      if (!c || c.a === 0 || seen[m[0]]) continue;
      seen[m[0]] = true;
      var near = colors.some(function (p) { return colorDistance(p, c) <= COLOR_TOLERANCE; });
      if (!near) clashes.push('colour ' + m[0]);
    }
    var fams = ((state.scheme && state.scheme.fontFamilies) || []).join(',').toLowerCase();
    if (fams) {
      var ff = /font-family\s*:\s*([^;}"]+)/gi;
      while ((m = ff.exec(css))) {
        var first = m[1].split(',')[0].trim().replace(/^['"]|['"]$/g, '').toLowerCase();
        if (!first || first.indexOf('var(') === 0 || GENERIC_FONTS.indexOf(first) !== -1) continue;
        if (fams.indexOf(first) === -1 && !seen['f:' + first]) {
          seen['f:' + first] = true;
          clashes.push('font ' + first);
        }
      }
    }
    return clashes;
  }

  // rejectClash records refused options. With the panel open the refusal is
  // an inline card (persistent, with the offending values and the nearest
  // page values); with no panel to draw into, it falls back to a toast so the
  // refusal is never silent.
  function rejectClash(entries, batch) {
    entries = entries.filter(function (e) { return e && e.clashes && e.clashes.length; });
    if (!entries.length) return null;
    if (state.panel) {
      state.refusals = (state.refusals || []).concat(entries).slice(-5);
      state.guardCollapsed = false;
      var n = entries.length;
      setStatus('Refused ' + n + ' option' + (n === 1 ? '' : 's') + ' · off the page scheme', 'error');
      renderPreview();
    } else {
      var all = [];
      entries.forEach(function (e) { all = all.concat(e.clashes); });
      notify('AI option rejected — off the page scheme: ' + all.slice(0, 3).join(', '), 'warning');
    }
    if (batch) return null;
    return { error: 'off-scheme', clashes: entries[0].clashes, hint: CLASH_HINT };
  }

  function metaName(meta) {
    if (!meta || typeof meta !== 'object') return '';
    var n = meta.name || (meta.note ? String(meta.note).split(/\s+[—–-]\s+/)[0] : '');
    return String(n || '').trim();
  }

  // ── Instant variants ────────────────────────────────────────────────────────
  // buildInstantVariants offers options before the agent replies, built only
  // from the element's own content and the page's own tokens, so they cannot
  // clash. Content is kept verbatim (the same child nodes, re-arranged); only
  // layout and emphasis change.
  //   Metric/stat content (a label, a number, maybe a delta) gets up to three
  //   different decisions: Value first, Change first, Compact row.
  //   Anything else gets restyles: Compact, Spacious, Emphasis, Elevated.
  // Each variant is skipped when the page lacks the token it needs.
  // Returns [{html, style, note, name}].
  var VALUE_RE = /^[\s$€£¥₹+\-−]*\d[\d,.\s]*(?:[%kKmMbB]|ms|s)?$/;
  var DELTA_RE = /[%▲▼↑↓]|^[+\-−]\s*\d/;

  // metricParts recognises a stat card: direct children whose text is a
  // short label, a number, and optionally a delta / trend line.
  function metricParts(element) {
    var kids = Array.prototype.slice.call(element.children || []);
    if (kids.length < 2 || kids.length > 5) return null;
    var value = null, label = null, delta = null, rest = [];
    for (var i = 0; i < kids.length; i++) {
      var txt = (kids[i].textContent || '').trim();
      if (!txt || kids[i].children.length > 3) return null;
      if (!value && VALUE_RE.test(txt)) value = kids[i];
      else if (!delta && value && DELTA_RE.test(txt) && txt.length <= 48) delta = kids[i];
      else if (!label && !VALUE_RE.test(txt) && txt.length <= 40 && !DELTA_RE.test(txt)) label = kids[i];
      else rest.push(kids[i]);
    }
    if (!value || !label || rest.length > 1) return null;
    return { value: value, label: label, delta: delta, rest: rest };
  }

  // part re-serialises one child with extra inline style (classes kept, so
  // the page's own rules still style it).
  function part(el, extra) {
    if (!el) return '';
    var c = el.cloneNode(true);
    var os = window.__devtool_override_store;
    if (os && os.OID_ATTR) c.removeAttribute(os.OID_ATTR);
    if (extra) c.setAttribute('style', [(c.getAttribute('style') || ''), extra].filter(Boolean).join(';'));
    return c.outerHTML;
  }

  function pxSteps(list) {
    var seen = {}, vals = [];
    (list || []).forEach(function (v) {
      var n = parseFloat(v);
      if (/px$/.test(v) && n > 0 && !seen[n]) { seen[n] = true; vals.push(n); }
    });
    return vals.sort(function (a, b) { return a - b; });
  }

  function nearest(steps, want) {
    var best = null;
    for (var i = 0; i < steps.length; i++) {
      if (best === null || Math.abs(steps[i] - want) < Math.abs(best - want)) best = steps[i];
    }
    return best === null ? want : best;
  }

  function accentRef() {
    var acc = state.roles && state.roles.accent;
    if (!acc) return null;
    return { css: acc.cssVar ? 'var(' + acc.cssVar + ')' : acc.value, label: acc.cssVar || acc.value, color: parseColor(acc.value) };
  }

  // buildMetricVariants: the first options are different DECISIONS, each
  // answering one question, with the card's own label, value and change
  // (period included) kept verbatim:
  //   Value first  — magnitude: the number leads at its own size.
  //   Change first — the delta and its baseline lead, as a pill.
  //   Compact row  — scanning: one row, the change on a second line only if
  //                  it does not fit.
  // An option whose order of label / value / change matches the original's
  // is dropped (it would be the same card), and so is a duplicate shape.
  function buildMetricVariants(element, scheme, mp) {
    var out = [];
    var steps = pxSteps(scheme.spacing);
    var sizes = pxSteps(scheme.fontSizes);
    var radii = pxSteps(scheme.radius);
    var gapS = nearest(steps, 6), gapM = nearest(steps, 12);
    var valFS = parseFloat(pageDom.computed(mp.value).fontSize) || 0;
    var smallerFS = sizes.filter(function (v) { return valFS && v < valFS && v >= valFS * 0.6; }).pop();
    var pill = radii.length ? radii[radii.length - 1] : 0;
    var rest = mp.rest.map(function (r) { return part(r); }).join('');
    var kids = Array.prototype.slice.call(element.children);
    var origOrder = kids.map(function (k) { return k === mp.value ? 'v' : k === mp.label ? 'l' : k === mp.delta ? 'd' : 'r'; }).join('');

    var add = function (o, order) {
      if (order === origOrder && !o.style) return;
      for (var i = 0; i < out.length; i++) if (out[i].order === order && out[i].style === o.style) return;
      o.order = order;
      out.push(o);
    };

    add({
      name: 'Value first',
      html: part(mp.value, 'margin-top:0') + part(mp.label, 'margin-top:' + gapS + 'px') + part(mp.delta) + rest,
      style: '',
      note: 'Value first — answers “how much”: the number leads, its label and change underneath'
    }, 'vl' + (mp.delta ? 'd' : ''));

    if (mp.delta) {
      add({
        name: 'Change first',
        html: part(mp.delta, 'margin:0 0 ' + gapS + 'px;display:inline-block;white-space:nowrap;padding:1px ' + gapS + 'px;border:1px solid currentColor' + (pill ? ';border-radius:' + pill + 'px' : '')) +
          part(mp.value, 'margin-top:0') + part(mp.label, 'margin-top:' + gapS + 'px') + rest,
        style: '',
        note: 'Change first — answers “which way”: the change and its baseline lead as a pill, then the value'
      }, 'dvl');
    }

    add({
      name: 'Compact row',
      html: part(mp.label, 'margin:0;flex:1 1 auto') +
        part(mp.value, 'margin:0' + (smallerFS ? ';font-size:' + smallerFS + 'px' : '')) +
        (mp.delta ? part(mp.delta, 'margin:0;flex:1 0 100%;text-align:right') : '') + rest,
      style: 'display:flex;align-items:baseline;flex-wrap:wrap;column-gap:' + gapM + 'px;row-gap:' + gapS + 'px',
      note: 'Compact row — for scanning: label and value on one row' + (smallerFS ? ' at ' + smallerFS + 'px' : '') + (mp.delta ? ', the change kept in full beneath' : '')
    }, 'lv' + (mp.delta ? 'd' : '') + '|row');

    return out.slice(0, 3).map(function (o) { delete o.order; return o; });
  }

  function buildInstantVariants(element, scheme) {
    if (!scheme) return [];
    var out = [];
    try {
      var mp = metricParts(element);
      if (mp) return buildMetricVariants(element, scheme, mp);

      var cs = pageDom.computed(element);
      var inner = element.innerHTML;
      var steps = pxSteps(scheme.spacing);
      var pad = parseFloat(cs.paddingTop) || 0;
      var smaller = steps.filter(function (v) { return v < pad; }).pop();
      var larger = steps.filter(function (v) { return v > pad; })[0];
      if (smaller != null) {
        out.push({ name: 'Compact', html: inner, style: 'padding:' + smaller + 'px', note: 'Compact — ' + smaller + 'px padding from the page spacing scale' });
      }
      if (larger != null) {
        out.push({ name: 'Spacious', html: inner, style: 'padding:' + larger + 'px', note: 'Spacious — ' + larger + 'px padding from the page spacing scale' });
      }

      var radius = (scheme.radius || []).filter(function (r) { return r !== cs.borderTopLeftRadius; })[0];
      var palette = (scheme.palette || []).map(function (v) { return { css: v, c: parseColor(v) }; })
        .filter(function (p) { return p.c && p.c.a >= 0.9; });
      // Role accent first (a var named --accent/--brand/--primary, or the
      // fill the page's buttons use); the frequency palette only as a last
      // resort, and then never a border-only colour.
      var acc = accentRef();
      var accent = acc && acc.color ? { css: acc.css, label: acc.label, c: acc.color } : null;
      var bg = parseColor(cs.backgroundColor);
      if (accent && !(bg && colorDistance(bg, accent.c) <= COLOR_TOLERANCE)) {
        var ink = palette.slice().sort(function (a, b) {
          return contrastRatio(b.c, accent.c) - contrastRatio(a.c, accent.c);
        })[0];
        if (ink && contrastRatio(ink.c, accent.c) >= 4.5) {
          out.push({
            name: 'Emphasis',
            html: inner,
            style: 'background-color:' + accent.css + ';color:' + ink.css + (radius ? ';border-radius:' + radius : ''),
            note: 'Emphasis — page accent ' + accent.label + ' with its highest-contrast page colour'
          });
        }
      }

      var shadow = (scheme.shadows || []).filter(function (v) { return v !== cs.boxShadow; })[0];
      if (shadow) {
        out.push({
          name: 'Elevated',
          html: inner,
          style: 'box-shadow:' + shadow + (radius ? ';border-radius:' + radius : ''),
          note: 'Elevated — the page’s own shadow' + (radius ? ' and ' + radius + ' radius' : '')
        });
      }
    } catch (e) { /* computed style unavailable — no instant options */ }
    return out;
  }

  // ── In-place swap ───────────────────────────────────────────────────────────
  // The alternative goes into the page where the element is: a shallow clone of
  // the target (same tag, classes and attributes, so the page's own selectors
  // style it) is inserted beside it and the target is hidden by an inline
  // display:none. Inline, not a stylesheet rule: inserting a <style> makes the
  // browser restyle the whole document (tens of ms on a large page); an inline
  // style invalidates the one element.
  // The framework-owned node is never rewritten, so React/HMR reconciliation
  // cannot wipe it; if a re-render drops the clone, the observer puts it back.
  var SWAP_ATTR = 'data-devtool-design-swap';

  function hideTarget(target) {
    target.style.setProperty('display', 'none', 'important');
  }

  // visibleTarget is what the user currently sees in the element's slot: the
  // swapped-in alternative while one is shown, else the element itself.
  function visibleTarget() {
    return (state.swap && state.swap.clone.isConnected) ? state.swap.clone : resolveTarget();
  }


  // Send design state to agent -> client_id, or null when not sent.
  function sendDesignState(instant) {
    var core = getCore();
    if (!core || !core.send) {
      console.error('[Design] Core not available');
      return null;
    }
    return sendTracked('design_state', {
      timestamp: Date.now(),
      selector: state.selector,
      xpath: state.xpath,
      originalHTML: state.originalHTML,
      contextHTML: state.contextHTML,
      metadata: state.metadata,
      // The accent role (semantic --acc/--brand/--primary var, else the colour
      // interactive elements use) rides inside the scheme so the agent gets the
      // same accent the instant options were built with.
      scheme: state.scheme
        ? (state.roles && state.roles.accent ? Object.assign({}, state.scheme, { accent: state.roles.accent }) : state.scheme)
        : undefined,
      slot: state.slot || undefined,
      exemplars: state.exemplars || undefined,
      instantVariants: (instant || []).map(function (v) { return v.note; }),
      url: window.location.href
    }, 'Redesign ' + (state.name || state.selector));
  }

  // Chat with the agent about the current element. Returns false when the
  // message could not even be queued (nothing selected, agnt not loaded); the
  // network outcome lands on the status line once the screenshot is taken,
  // and the proxy's ack after that. extra = { intent, fitIssues,
  // contentChanges } for the fit / meaning fix requests.
  function chat(message, extra) {
    if (!state.selectedElement) {
      console.error('[Design] No element selected');
      return false;
    }

    var core = getCore();
    if (!core || !core.send) {
      console.error('[Design] Core not available');
      setStatus('Not sent · agnt is not loaded on this page', 'danger');
      return false;
    }
    extra = extra || {};

    state.chatHistory.push({
      timestamp: Date.now(),
      message: message,
      role: 'user'
    });
    setStatus('Sending “' + clip(message, 120) + '”…', 'agent');

    // One screenshot for both the chat note and the follow-on request.
    captureSegment(function (shot) {
      var cons = buildConstraints() || {};
      if (extra.fitIssues) cons.fitIssues = extra.fitIssues;
      if (extra.contentChanges) cons.contentChanges = extra.contentChanges;
      var ref = sendTracked('design_chat', {
        timestamp: Date.now(),
        message: message,
        intent: extra.intent || undefined,
        selector: state.selector,
        xpath: state.xpath,
        currentHTML: state.alternatives[state.currentIndex],
        originalHTML: state.originalHTML,
        contextHTML: state.contextHTML,
        metadata: state.metadata,
        chatHistory: state.chatHistory,
        slot: state.slot || undefined,
        constraints: cons,
        url: window.location.href,
        screenshot: shot || undefined
      }, 'Design: ' + clip(message, 40));
      if (!ref) {
        setStatus('Not sent · agnt is not connected · “' + clip(message, 120) + '”', 'danger',
          { label: 'Retry', onClick: function () { chat(message, extra); } });
        if (state.panel && !state.panel.chatIn.value) state.panel.chatIn.value = message;
        return;
      }
      state.navSinceSend = false;
      state.pendingRequest = { kind: 'chat', ref: ref, message: message, lead: 'Sent “' + clip(message, 120) + '”', base: state.alternatives.length, at: Date.now() };
      setStatus('Sent “' + clip(message, 120) + '” · waiting for your AI', 'agent');
      startTicker();
      if (state.panel) renderDots();

      // Request alternatives based on chat (reuse the same screenshot).
      requestAlternatives(shot, true);
    });
    return true;
  }

  // previewSignature measures the option exactly as it renders in the slot
  // (swapping it in for the measurement when another preview mode is on).
  function previewSignature(i) {
    var mode = state.previewMode;
    var swapped = state.swap && state.swap.clone && state.currentIndex === i;
    if (!swapped) swapInPlace(i, { instant: true });
    var sig = state.swap && state.swap.clone ? signature(state.swap.clone) : null;
    if (!swapped && mode !== 'inplace' && mode !== 'compare') removeSwap();
    return sig;
  }

  // ship asks the agent to make the current option the source. current_html
  // carries the exact element as previewed (wrapper style included). The
  // receipt says "requested", never "shipped": the source edit is the
  // agent's, and the reloaded page compared with this preview is the proof.
  // An option that changes what the metric says needs ship({ force: true })
  // ("Ship anyway"); a repeat request for the same option is suppressed.
  function ship(opts) {
    opts = opts || {};
    var i = state.currentIndex;
    if (!state.selectedElement || i <= 0) {
      setStatus('Pick an option first · the original is already the source', 'danger');
      return false;
    }
    var name = altName(i);
    if (state.shipRequested[i] && !opts.again) {
      setStatus('“' + name + '” is already with your AI · the page is compared after it reloads', 'info');
      return false;
    }
    var changes = state.meaning[i] || [];
    if (changes.length && !opts.force) {
      setStatus('“' + name + '” changes what the metric says: ' + changes.join('; '), 'warning',
        { label: 'Ship anyway', onClick: function () { ship({ force: true }); } });
      return false;
    }
    var core = getCore();
    if (!core || !core.send) {
      setStatus('Not sent · agnt is not loaded on this page', 'danger');
      return false;
    }
    var t = resolveTarget();
    var meta = (state.altMeta && state.altMeta[i]) || {};
    var exact = state.alternatives[i] || '';
    if (t) {
      exact = openTag(t, meta.style || '', true) + exact + '</' + t.tagName.toLowerCase() + '>';
    }
    var sig = previewSignature(i);
    var cons = buildConstraints() || {};
    if (changes.length) cons.contentChanges = changes;
    if (state.fit[i] && state.fit[i].length) cons.fitIssues = state.fit[i];
    var message = 'Ship option ' + (i + 1) + ' of ' + state.alternatives.length + ' (“' + name + '”): ' +
      'make it the source for ' + state.selector + '. current_html is the exact element as previewed.';
    var ref = sendTracked('design_chat', {
      timestamp: Date.now(),
      message: message,
      intent: 'ship',
      selector: state.selector,
      xpath: state.xpath,
      currentHTML: exact,
      originalHTML: state.originalHTML,
      contextHTML: state.contextHTML,
      metadata: state.metadata,
      chatHistory: state.chatHistory,
      slot: state.slot || undefined,
      constraints: cons,
      url: window.location.href
    }, 'Ship “' + name + '”');
    if (!ref) {
      setStatus('Not sent · agnt is not connected', 'danger', { label: 'Retry', onClick: function () { ship({ force: true, again: true }); } });
      return false;
    }
    state.shipRequested[i] = true;
    state.shipped = { index: i, name: name, ref: ref };
    var rec = { ref: ref, index: i, name: name, target: state.name || '', selector: state.selector, sig: sig, at: Date.now(), loads: 0 };
    var stored = writeShipRecord(rec);
    showShipReceipt(rec);
    watchShippedElement(rec);
    setStatus('Ship request sent for “' + name + '” · your AI edits the source, then the page is compared with this preview', 'agent',
      null, stored ? '' : 'Session storage is blocked: the comparison can only run if the element re-renders without a reload');
    renderPreview({ instant: true });
    return true;
  }

  // showShipReceipt: the kit stepper in the panel, driven only by the
  // proxy's ack and the agent's visible actions (onActivity).
  function showShipReceipt(rec) {
    var p = state.panel, K = kit();
    if (!p || !K) return;
    if (state.receipt && state.receipt.stepper) state.receipt.stepper.destroy();
    var stepper = K.stepper({ flow: 'check', stage: 'sending', detail: 'edit requested for “' + rec.name + '”' });
    p.rcpt.textContent = '';
    p.rcpt.appendChild(stepper.el);
    state.receipt = { ref: rec.ref, name: rec.name, stepper: stepper };
    positionSide();
  }

  // watchShippedElement: a dev server that hot-swaps the element instead of
  // reloading still gets verified. When the real element's content changes
  // after a ship, the preview is taken down and the element compared.
  function watchShippedElement(rec) {
    if (state.shipWatch) state.shipWatch.disconnect();
    var t = resolveTarget();
    if (!t || typeof MutationObserver !== 'function') return;
    var timer = null;
    var mo = new MutationObserver(function (records) {
      var real = records.some(function (r) {
        return !(r.type === 'attributes' && (r.attributeName === 'style' || /^data-devtool/.test(r.attributeName || '')));
      });
      if (!real) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!state.panel) return;
        mo.disconnect();
        state.shipWatch = null;
        removeSwap();
        hideCompare();
        var el = resolveTarget();
        if (el) reportShipResult(rec, el, { inPanel: true });
      }, 300);
    });
    mo.observe(t, { childList: true, subtree: true, characterData: true, attributes: true });
    state.shipWatch = mo;
  }

  // reportShipResult compares the live element with the shipped preview and
  // says what it found: Matches preview (verified, ring flashes green) or
  // Reloaded · differs (with the differences and "Ask agent to match").
  function reportShipResult(rec, el, opts) {
    var K = kit();
    var got = signature(el);
    var diffs = rec.sig ? compareSignature(rec.sig, got) : ['The preview was not measured'];
    var bus = activity();
    var stepper, statusRow, done;
    if (opts.inPanel && state.receipt && state.panel) {
      stepper = state.receipt.stepper;
      statusRow = null;
    } else {
      var card = resultCard(rec, el);
      stepper = card.stepper;
      statusRow = card.statusRow;
      done = card.close;
    }
    var what = opts.inPanel ? 'Element re-rendered' : 'Page reloaded';
    if (!diffs.length) {
      stepper.verify({ measure: 'Matches preview', detail: '“' + rec.name + '” is now in the source · ' + what.toLowerCase() + ' and compared' });
      if (K) K.spotlight.show({ element: el, tone: 'success', label: 'Shipped · matches the preview', ttl: 3200 });
      if (bus) { try { bus.publish('check.verified', { ref: rec.ref, measure: 'Matches preview', detail: rec.name }); } catch (e) { /* bus refused */ } }
      writeShipRecord(null);
      var line = 'Shipped · “' + rec.name + '” matches the preview';
      if (statusRow) statusRow.update({ tone: 'success', text: line, detail: what + ' and compared: same text, type, structure and size' });
      else setStatus(line, 'success', null, what + ' and compared: same text, type, structure and size');
      if (done) setTimeout(done, 12000);
    } else {
      stepper.set('working', what.toLowerCase() + ' · differs from the preview');
      if (bus) { try { bus.publish('check.failed', { ref: rec.ref, measure: 'Differs', detail: diffs[0] }); } catch (e) { /* bus refused */ } }
      if (K) K.spotlight.show({ element: el, tone: 'warning', label: 'Differs from the preview', ttl: 3200 });
      var action = { label: 'Ask your AI to match', onClick: function () { askMatch(rec, el, diffs, statusRow); } };
      var head = what + ' · differs from the preview of “' + rec.name + '”';
      if (statusRow) statusRow.update({ tone: 'warning', text: head, detail: diffs.join(' · '), action: action });
      else setStatus(head, 'warning', action, diffs.join(' · '));
    }
    return diffs;
  }

  // askMatch sends the measured differences back as a "match" request.
  function askMatch(rec, el, diffs, statusRow) {
    var html = '';
    try { html = el.outerHTML.slice(0, 4000); } catch (e) { html = ''; }
    var ref = sendTracked('design_chat', {
      timestamp: Date.now(),
      message: 'The source for “' + rec.name + '” differs from the preview after the reload: ' + diffs.join('; '),
      intent: 'match',
      selector: rec.selector,
      currentHTML: html,
      url: window.location.href
    }, 'Match “' + rec.name + '”');
    var text = ref ? 'Sent the differences to your AI · the page is compared again after it reloads' : 'Not sent · agnt is not connected';
    if (statusRow) statusRow.update({ tone: ref ? 'agent' : 'danger', text: text, detail: null, action: null });
    else setStatus(text, ref ? 'agent' : 'danger');
    if (ref) { rec.ref = ref; rec.at = Date.now(); writeShipRecord(rec); }
  }

  // resultCard: after a reload there is no design panel; a small floating
  // card next to the element carries the receipt and the verdict.
  function resultCard(rec, el) {
    var K = kit();
    var old = document.getElementById('__devtool-design-result');
    var mount = mountRoot();
    if (!old && mount && mount.querySelector) old = mount.querySelector('#__devtool-design-result');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var host = document.createElement('div');
    host.id = '__devtool-design-result';
    host.style.cssText = 'all:initial';
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    mount.appendChild(host);
    K.adopt(root.nodeType === 11 ? root : document);
    var style = document.createElement('style');
    style.textContent = ':host{all:initial}.card{position:fixed;right:16px;bottom:16px;z-index:' + designZ.panel + ';box-sizing:border-box;width:380px;max-width:calc(100vw - 24px);' +
      'display:flex;flex-direction:column;gap:8px;padding:10px 12px 12px;border-radius:14px;' + material('floating') + typeCss('control') +
      'animation:dz-in ' + dur('slow') + ' ' + ease('emphasized') + ' both}' +
      '.hd{display:flex;align-items:center;gap:8px;' + typeCss('control') + 'font-weight:600;color:' + cv('textStrong') + '}' +
      '.hd .agnt-icon{color:' + cv('accentFg') + '}.hd .t{flex:1;min-width:0}' +
      '@keyframes dz-in{from{opacity:0;transform:translateY(4px) scale(.98)}to{opacity:1;transform:none}}' +
      '@media (prefers-reduced-motion: reduce){.card{animation:none}}';
    root.appendChild(style);
    var card = div('card');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Design ship result');
    var hd = div('hd');
    hd.appendChild(K.icon('palette', 16));
    var t = document.createElement('span');
    t.className = 't';
    t.textContent = 'Design · ' + (rec.target ? rec.target + ' · ' : '') + '“' + rec.name + '”';
    hd.appendChild(t);
    var close = function () {
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('design-result');
      if (host.parentNode) host.parentNode.removeChild(host);
    };
    hd.appendChild(K.button({ icon: 'x', iconOnly: true, label: 'Dismiss ship result', variant: 'ghost', size: 'sm', onClick: close }));
    var stepper = K.stepper({ flow: 'check', stage: 'sent', detail: 'edit requested' });
    var statusRow = K.statusRow({ text: '' });
    card.appendChild(hd); card.appendChild(stepper.el); card.appendChild(statusRow.el);
    root.appendChild(card);
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('design-result', close);
    if (el) {
      try { K.layout.placeNear(el, card, { gap: 12 }); } catch (e) { /* stays bottom-right */ }
    }
    return { host: host, card: card, stepper: stepper, statusRow: statusRow, close: close };
  }

  // checkShippedOnLoad: a ship request survives the reload in sessionStorage.
  // On the next load, find the element (the page may still be rendering) and
  // compare it with the preview. A match retires the record; a difference or
  // a missing element keeps it for up to 3 loads / 30 minutes, so a reload
  // that came before the agent's edit does not end the check.
  var SHIP_MAX_AGE = 30 * 60 * 1000;
  function checkShippedOnLoad() {
    // The chrome shell is agnt's own page; the app is in the content frame.
    var fctx = window.__devtool_context;
    if (fctx && typeof fctx.isChrome === 'function' && fctx.isChrome()) return;
    var rec = readShipRecord();
    if (!rec) return;
    if (!rec.sig || Date.now() - rec.at > SHIP_MAX_AGE || rec.loads >= 3) { writeShipRecord(null); return; }
    rec.loads = (rec.loads || 0) + 1;
    writeShipRecord(rec);
    var K = kit();
    if (!K) { console.error('[Design] ui-kit.js missing: cannot report the ship result'); return; }
    var tries = 0;
    var find = function () {
      var el = null;
      try { el = rec.selector ? pageDom.query(rec.selector) : null; } catch (e) { el = null; }
      if (el && el.getBoundingClientRect().width > 0) { reportShipResult(rec, el, {}); return; }
      if (el && tries >= 3) { reportShipResult(rec, el, {}); return; }
      if (++tries < 25) { setTimeout(find, 200); return; }
      var card = resultCard(rec, null);
      card.stepper.set('working', 'page reloaded · element not found');
      card.statusRow.update({ tone: 'danger', text: 'Couldn’t locate ' + (rec.target || 'the element') + ' after the reload',
        detail: 'Looked for ' + rec.selector, action: { label: 'Reselect', onClick: function () { card.close(); start(); } } });
    };
    find();
  }

  // Get current state
  function getState() {
    var i = state.currentIndex;
    return {
      isActive: state.isActive,
      hasSelection: !!state.selectedElement,
      selector: state.selector,
      currentIndex: i,
      alternativesCount: state.alternatives.length, // every option, original included
      instantCount: altCounts().instant,            // agnt's built-in instant variants
      agentCount: altCounts().agent,                // options an agent generated
      metadata: state.metadata,
      chatHistory: state.chatHistory,
      // Added for the panel UI (read-only views):
      currentName: state.selectedElement ? altName(i) : null,
      target: state.name || null,
      previewMode: state.previewMode || null,
      status: state.status ? state.status.text : null,
      refused: (state.refusals || []).length,
      accent: (state.roles && state.roles.accent) || null,
      fitIssues: (state.fit && state.fit[i]) || [],
      contentChanges: (state.meaning && state.meaning[i]) || [],
      shipStage: state.receipt && state.receipt.stepper ? state.receipt.stepper.stage() : null,
      pinned: !!state.pinned
    };
  }

  // Clear selection
  function clearSelection() {
    state.selectedElement = null;
    state.selector = null;
    state.xpath = null;
    state.originalHTML = '';
    state.currentIndex = 0;
    state.alternatives = [];
    state.contextHTML = '';
    state.metadata = null;
    state.chatHistory = [];
    state.altMeta = [];
    state.scheme = null;
    state.oid = null;
    state.slot = null;
    state.exemplars = null;
    state.pageColors = null;
    state.roles = null;
    state.refusals = [];
    state.pendingRequest = null;
    state.status = null;
    state.shipped = null;
    state.origGeom = null;
    state.facts = null;
    state.name = '';
    state.fit = {};
    state.meaning = {};
    state.shipRequested = {};
    state.cmpPos = null;
    state.dockKey = null;
  }

  // Export public API
  window.__devtool_design = {
    start: start,
    stop: stop,
    selectElement: selectElement,
    next: next,
    previous: previous,
    addAlternative: addAlternative,
    addAlternatives: addAlternatives,
    applyAlternative: applyAlternative,
    setMode: setMode,
    chat: chat,
    ship: ship,
    getState: getState,
    importVariantSet: importVariantSet,
    exportVariantSet: exportVariantSet,
    applyVariant: applyVariant,
    revertVariant: revertVariant,
    // Read-only checks, also used by tests: what the guards say about markup.
    checkContent: function (html) { return contentChanges(html); }
  };

  // A ship requested before the last reload is verified on this load.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(checkShippedOnLoad, 0); });
  } else {
    setTimeout(checkShippedOnLoad, 0);
  }
})();
