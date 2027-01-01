// Choosing the element, and the outline around it.
window.__devtool_part('design/selection', [
  'design/design-state', 'design/element-context', 'design/panel', 'design/alternatives-view',
  'design/saved-alternatives', 'design/swap', 'design/page-scheme', 'design/instant-variants',
  'design/session'
], function(
  designState, elementContext, panel, alternativesView, savedAlternatives, swap, pageScheme,
  instantVariants, session
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function getUtils() { return window.__devtool_utils; }
  function kit() { return window.__devtoolKit || null; }
  function tok() { return window.__devtoolTokens || null; }
  var designZ = window.__devtoolTokens ? window.__devtoolTokens.z :
    { highlight: 2147483640, overlay: 2147483642, annotation: 2147483643, panel: 2147483644, critical: 2147483647 };
  function cv(key) { var t = tok(); return (t && t.vars && t.vars[key]) || 'currentColor'; }
  function typeCss(role) { var t = tok(); return t ? t.typeCss(role) : 'font: 13px/18px system-ui, sans-serif;'; }
  function material(level) { var t = tok(); return t ? t.material(level) : 'background: Canvas; color: CanvasText; border: 1px solid GrayText;'; }
  function mountRoot() { return pageDom.agntRoot(); }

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
      window.__devtoolOverlayStack.push('design-select', session.stop);
    } else {
      var handleEscape = function(e) {
        if (e.key === 'Escape') {
          session.stop();
          document.removeEventListener('keydown', handleEscape);
        }
      };
      document.addEventListener('keydown', handleEscape);
      overlay.__devtoolEscapeFallback = handleEscape;
    }

    designState.state.overlay = overlay;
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
    if (designState.state.overlay) {
      if (typeof designState.state.overlay.__devtoolCancelRaf === 'function') {
        designState.state.overlay.__devtoolCancelRaf();
      }
      if (designState.state.overlay.__devtoolEscapeFallback) {
        document.removeEventListener('keydown', designState.state.overlay.__devtoolEscapeFallback);
        designState.state.overlay.__devtoolEscapeFallback = null;
      }
      if (designState.state.overlay.parentNode) {
        designState.state.overlay.parentNode.removeChild(designState.state.overlay);
      }
      designState.state.overlay = null;
    }
  }

  // targetName is the human name of the selection for the ring tag and the
  // header: a stat card's own label ("Revenue"), else an aria-label or
  // heading, else tag.class.
  function targetName(el) {
    if (!el) return '';
    var mp = instantVariants.metricParts(el);
    if (mp) return designState.clip(mp.label.textContent, 24);
    var al = el.getAttribute && el.getAttribute('aria-label');
    if (al) return designState.clip(al, 24);
    var h = el.querySelector && el.querySelector('h1, h2, h3, h4, h5, h6, legend, caption');
    if (h && designState.norm(h.textContent)) return designState.clip(h.textContent, 24);
    var cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean)[0];
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  }

  // Select an element for design iteration
  function selectElement(element) {
    if (!element) return;
    swap.removeSwap();

    // Hide selection overlay
    hideSelectionOverlay();

    // Store element reference
    designState.state.selectedElement = element;
    designState.state.selector = getUtils().generateSelector(element);
    designState.state.xpath = getUtils().generateXPath(element);
    designState.state.originalHTML = getUtils().passwordSafeInnerHTML(element);
    designState.state.currentIndex = 0;
    designState.state.alternatives = [designState.state.originalHTML]; // Start with original

    // Capture context (parent with siblings)
    designState.state.contextHTML = elementContext.captureContext(element);

    // Capture metadata
    designState.state.metadata = {
      tag: element.tagName.toLowerCase(),
      id: element.id || null,
      classes: Array.from(element.classList),
      attributes: elementContext.captureAttributes(element),
      text: element.textContent.trim().substring(0, 100),
      rect: {
        width: element.offsetWidth,
        height: element.offsetHeight
      }
    };

    // Reset chat history and per-alternative metadata (index 0 = original)
    designState.state.chatHistory = [];
    designState.state.altMeta = [{ label: 'original', note: 'Original' }];

    // Extract the proxied app's design tokens so generated alternatives stay
    // on-scheme. Best-effort: never throws, returns null when nothing usable.
    var extracted = pageScheme.extractScheme(element);
    designState.state.scheme = extracted.scheme;
    designState.state.pageColors = extracted.colors;
    designState.state.roles = extracted.roles || {};

    // Slot geometry + same-signature exemplars elsewhere on the page: what the
    // alternative must fit, and the house grammar it should vary within.
    designState.state.slot = elementContext.captureSlot(element);
    designState.state.exemplars = elementContext.captureExemplars(element);
    // What the fit and meaning guards compare every option with: the
    // original's measured box and line counts, and what a stat card says.
    designState.state.origGeom = elementContext.captureGeom(element);
    designState.state.facts = elementContext.metricFacts(element);
    designState.state.name = targetName(element);
    designState.state.fit = {};
    designState.state.meaning = {};
    designState.state.shipRequested = {};
    designState.state.navSinceSend = false;

    // OID-primary locator: stamp a stable data-devtool-oid so preview/apply
    // resolve the target by oid, not a brittle nth-of-type selector that React
    // re-renders invalidate.
    try {
      var os = window.__devtool_override_store;
      designState.state.oid = (os && os.ensureOID) ? os.ensureOID(element) : null;
    } catch (e) { designState.state.oid = null; }
    if (!designState.state.previewMode) designState.state.previewMode = 'inplace';

    // Instant options: restyles built only from the page's own tokens, so the
    // user sees on-scheme alternatives swapped in before the agent replies.
    var instant = instantVariants.buildInstantVariants(element, designState.state.scheme);
    for (var v = 0; v < instant.length; v++) {
      designState.state.alternatives.push(instant[v].html);
      designState.state.altMeta.push({ label: 'instant', name: instant[v].name, note: instant[v].note, style: instant[v].style });
      designState.state.meaning[designState.state.alternatives.length - 1] = elementContext.contentChanges(instant[v].html);
    }
    if (instant.length) designState.state.currentIndex = 1;

    // Open the panel and re-hydrate any alternatives that survived an HMR
    // recompile.
    designState.state.refusals = [];
    designState.state.guardCollapsed = false;
    designState.state.pendingRequest = null;
    designState.state.status = null;
    designState.state.receipt = null;
    panel.ensurePanel();
    savedAlternatives.restorePersisted();

    // The agent message goes out immediately: it is the slow leg, so nothing
    // (screenshots, rasterising) may sit in front of it. Its outcome is the
    // panel's status line (no toast): sent, or visibly not sent, and then
    // what the proxy said became of it (panel_ack).
    var ref = session.sendDesignState(instant);
    var lead = instant.length ? designState.plural(instant.length, 'instant option') + ' ready' : 'Page scheme captured';
    if (ref) {
      designState.state.pendingRequest = { kind: 'design', ref: ref, lead: lead, base: designState.state.alternatives.length, at: Date.now() };
      alternativesView.setStatus(lead + ' · request sent to your AI', 'agent');
    } else {
      alternativesView.setStatus(lead + ' · not sent, agnt is not connected', 'danger');
    }
    alternativesView.renderPreview();

    // Design mode is chat-only iteration: the AI preview panel drives the
    // redesign. The inline quick-style palette (p/bg/op/disp bar) belongs to
    // Inspect mode, not Design — so we deliberately do not fire the palette
    // selection event here. Inspect mode reaches the palette via
    // style-editor.open() instead.
  }

  return {
    showSelectionOverlay: showSelectionOverlay,
    hideSelectionOverlay: hideSelectionOverlay,
    selectElement: selectElement
  };
});
