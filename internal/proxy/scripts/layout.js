// Layout diagnostic primitives for DevTool
// Find overflows, stacking contexts, and offscreen elements

(function() {
  'use strict';

  // The host page, read only through window.__devtool_page (page-dom.js):
  // the host app's document via __devtool_context, light DOM, agnt's own
  // injection excluded. See TestAuditorsReadThePageThroughPageDom.
  var pageDom = window.__devtool_page;

  var utils = window.__devtool_utils;
  var inspection = window.__devtool_inspection;
  var visual = window.__devtool_visual;

  // Whole-document enumerators are bounded like diagnose(): scan at most
  // DIAG_MAX_ELEMENTS elements and return at most LIST_MAX_RESULTS findings,
  // with `total` (matches seen) + `capped` so truncation is never silent.
  var LIST_MAX_RESULTS = 100;

  function findOverflows() {
    var elements = pageDom.queryAll('*');
    var scanned = Math.min(elements.length, DIAG_MAX_ELEMENTS);
    var results = [];
    var total = 0;

    for (var i = 0; i < scanned; i++) {
      var el = elements[i];
      var overflow = inspection.getOverflow(el);

      if (overflow && overflow.hasOverflow) {
        total++;
        if (results.length >= LIST_MAX_RESULTS) continue;
        results.push({
          selector: utils.generateSelector(el),
          type: overflow.x === 'hidden' || overflow.y === 'hidden' ? 'hidden' : 'scrollable',
          scrollWidth: overflow.scrollWidth,
          scrollHeight: overflow.scrollHeight,
          clientWidth: overflow.clientWidth,
          clientHeight: overflow.clientHeight
        });
      }
    }

    return {
      overflows: results,
      count: results.length,
      total: total,
      scanned: scanned,
      capped: total > results.length || elements.length > scanned
    };
  }

  function findStackingContexts() {
    var elements = pageDom.queryAll('*');
    var scanned = Math.min(elements.length, DIAG_MAX_ELEMENTS);
    var contexts = [];
    var total = 0;

    for (var i = 0; i < scanned; i++) {
      var el = elements[i];
      if (utils.isDevtoolElement && utils.isDevtoolElement(el)) continue;

      var computed = pageDom.computed(el);
      // Canonical, complete trigger set (will-change, isolation, contain,
      // mix-blend-mode, clip-path, mask, backdrop-filter, flex/grid children
      // — all of which the old check silently missed) shared with getStacking
      // via utils so the two never disagree. Each trigger is {property, value}
      // so the agent gets the removable cause, not a bare label.
      var triggers = utils.stackingContextTriggers(computed, utils.isFlexOrGridItem(el));

      if (triggers.length > 0) {
        total++;
        if (contexts.length >= LIST_MAX_RESULTS) continue;
        contexts.push({
          selector: utils.generateSelector(el),
          zIndex: computed.zIndex,
          triggers: triggers,
          // Back-compat: flat reason[] of property names.
          reason: triggers.map(function(t) { return t.property; })
        });
      }
    }

    return {
      contexts: contexts,
      count: contexts.length,
      total: total,
      scanned: scanned,
      capped: total > contexts.length || elements.length > scanned
    };
  }

  function findOffscreen() {
    var elements = pageDom.queryAll('*');
    var scanned = Math.min(elements.length, DIAG_MAX_ELEMENTS);
    var results = [];
    var total = 0;

    for (var i = 0; i < scanned; i++) {
      var el = elements[i];
      var viewport = visual.isInViewport(el);

      // Skip if error or no valid response
      if (!viewport || viewport.error || !viewport.rect) {
        continue;
      }

      if (!viewport.intersecting) {
        // viewport.rect is already a plain serializable object (visual.js
        // hand-copies the DOMRect fields).
        var rect = viewport.rect;
        var direction = [];

        if (rect.bottom < 0) direction.push('above');
        if (rect.top > window.innerHeight) direction.push('below');
        if (rect.right < 0) direction.push('left');
        if (rect.left > window.innerWidth) direction.push('right');

        total++;
        if (results.length >= LIST_MAX_RESULTS) continue;
        results.push({
          selector: utils.generateSelector(el),
          direction: direction,
          rect: rect
        });
      }
    }

    return {
      offscreen: results,
      count: results.length,
      total: total,
      scanned: scanned,
      capped: total > results.length || elements.length > scanned
    };
  }

  // ==========================================================================
  // diagnose(): cause→symptom layout diagnostics
  //
  // A single bounded synchronous pass (~30-80ms on a typical page) that finds
  // the high-diagnostic-distance CSS/layout bugs an agent is otherwise blind to,
  // and — unlike findStackingContexts which only ENUMERATES — names the
  // OFFENDING ANCESTOR and the correct fix (plus the common wrong fix to avoid).
  //
  // Five checks:
  //   containing-block-trap  position:fixed/absolute trapped by an ancestor's
  //                          transform/filter/will-change/contain → not relative
  //                          to the viewport/positioned-parent as the author expects.
  //   ineffective-zindex     z-index on a position:static, non-flex/grid element
  //                          (silently ignored).
  //   click-interception     a visible interactive element whose center hits a
  //                          different element (a transparent overlay eats clicks).
  //   clipped-descendant     content cut off by an ancestor overflow:hidden/clip.
  //   content-spill          a box whose in-flow content is wider than it is
  //                          (grid tracks with a fixed minimum, a fixed-width
  //                          child, flex items at min-width:auto) and spills
  //                          sideways over a neighbouring element.
  // ==========================================================================

  var DIAG_MAX_ELEMENTS = 4000; // budget guard; reported when exceeded
  var DIAG_MAX_PER_CHECK = 15;  // cap findings per check (no silent truncation)
  var INTERACTIVE_SEL = 'a,button,input,select,textarea,label,[role="button"],[onclick],[tabindex]';

  // The CSS properties that make an ancestor the containing block for a
  // position:fixed descendant (plain positioning does NOT — only these do).
  function fixedContainingBlockCause(c) {
    if (c.transform && c.transform !== 'none') return 'transform';
    if (c.perspective && c.perspective !== 'none') return 'perspective';
    if (c.filter && c.filter !== 'none') return 'filter';
    if (c.willChange && /transform|perspective|filter/.test(c.willChange)) return 'will-change';
    if (c.contain && /paint|layout|strict|content/.test(c.contain)) return 'contain';
    return null;
  }

  function isClip(v) { return v === 'hidden' || v === 'clip'; }

  function rectHasArea(r) { return r.width > 0 && r.height > 0; }

  var SVG_NS = 'http://www.w3.org/2000/svg';

  // isSvgContent: an element drawn inside an <svg> (path, circle, g, text…).
  // The outer <svg> itself is an ordinary box and is not SVG content.
  function isSvgContent(el) {
    return el.namespaceURI === SVG_NS && el.localName !== 'svg' ||
      !!(el.parentElement && el.parentElement.closest && el.parentElement.closest('svg'));
  }

  // data-agnt-ignore marks a deliberate overlap or clip (a marquee, a peeking
  // carousel, a decorative layer over a control). On an element or any
  // ancestor it suppresses diagnose() findings whose element or cause lies
  // inside it. An empty value covers every check; a space-separated list
  // ("clipped-descendant click-interception") covers only those. Suppressed
  // findings are counted in `ignored`, never dropped silently.
  function ignoredBy(el, check) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('data-agnt-ignore')) {
        var v = (cur.getAttribute('data-agnt-ignore') || '').trim();
        if (!v || v === 'true' || v.split(/[\s,]+/).indexOf(check) !== -1) return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  // isVisuallyHidden: the screen-reader-only pattern (.sr-only,
  // .visually-hidden): a 1px box, clip: rect(0 0 0 0) or clip-path inset(50%).
  // It is meant to be heard, not clicked, so nothing "intercepts" it.
  function isVisuallyHidden(c, r) {
    if (r.width <= 1 || r.height <= 1) return true;
    var clip = String(c.clip || '').replace(/\s+/g, '');
    if (/^rect\(0(px)?,?0(px)?,?0(px)?,?0(px)?\)$/.test(clip) && (c.position === 'absolute' || c.position === 'fixed')) return true;
    var cp = String(c.clipPath || '');
    if (/inset\(\s*(50|100)%/.test(cp)) return true;
    return false;
  }

  // pinnedAncestor: the nearest position:fixed/sticky element at or above el.
  function pinnedAncestor(el) {
    for (var cur = el; cur && cur.nodeType === 1 && cur !== pageDom.html(); cur = cur.parentElement) {
      var p = pageDom.computed(cur).position;
      if (p === 'fixed' || p === 'sticky') return cur;
    }
    return null;
  }

  // scrollsClearOf: can the page scroll the control r out from under the
  // pinned overlay o and keep it on screen? A floating bar covers whatever
  // sits under it at this scroll position; that is only a trap when no scroll
  // position uncovers the control (the last button under a bottom bar with no
  // room left below it).
  function scrollsClearOf(r, o) {
    var se = document.scrollingElement || pageDom.html();
    var vh = window.innerHeight;
    var y = window.scrollY || se.scrollTop || 0;
    var maxY = Math.max(0, (se.scrollHeight || 0) - vh);
    var down = Math.max(0, maxY - y); // content can move up by this much
    var up = y;                       // …or down by this much
    // Above the overlay: shift s >= r.bottom - o.top, still on screen.
    var s1 = Math.max(0, r.bottom - o.top);
    if (s1 <= down && r.top - s1 >= 0) return true;
    // Below the overlay: shift s <= r.top - o.bottom (negative = scroll up).
    var s2 = Math.min(0, r.top - o.bottom);
    if (-s2 <= up && r.bottom - s2 <= vh) return true;
    return false;
  }

  // selectorFor: a selector for every finding, never ''. generateSelector
  // answers '' when it cannot name the element uniquely; the finding then
  // carries a descriptive tag path marked selector_ambiguous instead.
  function selectorFor(el) {
    var sel = utils.generateSelector(el);
    if (sel) return { selector: sel, ambiguous: false };
    var parts = [];
    for (var cur = el; cur && cur.nodeType === 1 && parts.length < 4; cur = cur.parentElement) {
      var part = cur.localName || String(cur.nodeName || 'element').toLowerCase();
      var cls = cur.getAttribute && cur.getAttribute('class');
      if (cls) part += '.' + cls.trim().split(/\s+/).slice(0, 2).join('.');
      parts.unshift(part);
    }
    return { selector: parts.join(' > ') || 'element', ambiguous: true };
  }

  // spillOf: the content-spill finding for one element, or null. The element is
  // reported only when one of its OWN in-flow children sticks out past its box
  // (so the ancestors of a spilling box stay quiet) and the spilled strip lies
  // over some other element (content spilling into empty space is a page-width
  // concern, which responsive mode covers).
  var SPILL_MIN_PX = 4;
  var SPILL_DISPLAY = /^(block|flow-root|list-item|grid|inline-grid|flex|inline-flex)$/;
  function spillOf(el, isAgnt) {
    if (el === pageDom.html() || el === pageDom.body() || isAgnt(el) || isSvgContent(el)) return null;
    var c = pageDom.computed(el);
    if (c.overflowX !== 'visible' || !SPILL_DISPLAY.test(c.display)) return null;
    var boxW = el.clientWidth, contentW = el.scrollWidth;
    if (!(boxW > 0) || contentW - boxW <= SPILL_MIN_PX) return null;
    var r = el.getBoundingClientRect();
    if (!rectHasArea(r)) return null;
    var rtl = c.direction === 'rtl';
    var worst = null, worstBy = 0;
    for (var k = 0; k < el.children.length; k++) {
      var ch = el.children[k];
      if (isAgnt(ch)) continue;
      var chc = pageDom.computed(ch);
      if (chc.display === 'none' || chc.position === 'absolute' || chc.position === 'fixed') continue;
      var chr = ch.getBoundingClientRect();
      if (!rectHasArea(chr)) continue;
      var by = rtl ? r.left - chr.left : chr.right - r.right;
      if (by > worstBy) { worstBy = by; worst = ch; }
    }
    if (!worst || worstBy <= SPILL_MIN_PX) return null;
    // What lies under the spilled strip: sample its middle at three heights.
    var wr = worst.getBoundingClientRect();
    var x = rtl ? r.left - worstBy / 2 : r.right + worstBy / 2;
    if (x < 0 || x > window.innerWidth - 1) return null;
    // An ancestor that clips the strip hides the spill: that is a
    // clipped-descendant, not a spill over the neighbours.
    for (var a = el.parentElement; a && a !== pageDom.html(); a = a.parentElement) {
      var ac = pageDom.computed(a);
      if (isClip(ac.overflow) || isClip(ac.overflowX)) {
        var ar = a.getBoundingClientRect();
        if (x < ar.left || x > ar.right) return null;
      }
    }
    var over = null;
    var top = Math.max(wr.top, 0), bottom = Math.min(wr.bottom, window.innerHeight - 1);
    for (var f = 1; f <= 3 && !over && bottom > top; f++) {
      var stack = pageDom.elementsFromPoint(x, top + (bottom - top) * f / 4);
      for (var q = 0; q < stack.length; q++) {
        var h = stack[q];
        if (h === pageDom.html() || h === pageDom.body() || isAgnt(h)) continue;
        if (el.contains(h) || h.contains(el)) continue;
        over = h; break;
      }
    }
    if (!over) return null;
    var grid = /grid/.test(c.display), flex = /flex/.test(c.display);
    return {
      box: el, over: over,
      property: grid ? 'grid-template-columns' : flex ? 'min-width' : 'width',
      label: selectorFor(el).selector,
      child: selectorFor(worst).selector,
      overLabel: selectorFor(over).selector,
      boxWidth: Math.round(boxW), contentWidth: Math.round(contentW), by: Math.round(worstBy),
      fix: grid
        ? 'Let the columns shrink: use minmax(0, 1fr) tracks instead of a fixed minimum (or fewer columns at this width), and give fixed-width content inside the cells width:100% or max-width:100%.'
        : flex
          ? 'Let the items shrink: give them min-width:0 (flex items default to min-width:auto, the width of their content) and let wide content inside them take max-width:100%.'
          : 'Size the child to its container (width:100% or max-width:100%) instead of a fixed pixel width.'
    };
  }

  function diagnose() {
    var all = pageDom.queryAll('*');
    var scanned = Math.min(all.length, DIAG_MAX_ELEMENTS);
    var capped = all.length > DIAG_MAX_ELEMENTS;

    var findings = [];
    var perCheck = { 'containing-block-trap': 0, 'ineffective-zindex': 0, 'click-interception': 0, 'clipped-descendant': 0, 'content-spill': 0 };
    var ignored = 0;

    function add(check, severity, el, causeEl, causeProperty, detail, fix, avoid) {
      if (ignoredBy(el, check) || (causeEl && ignoredBy(causeEl, check))) { ignored++; return; }
      if (perCheck[check] >= DIAG_MAX_PER_CHECK) return;
      perCheck[check]++;
      var s = selectorFor(el);
      var finding = {
        check: check,
        severity: severity,
        selector: s.selector,
        cause: causeEl ? selectorFor(causeEl).selector : '',
        cause_property: causeProperty || '',
        detail: detail || '',
        fix: fix || '',
        avoid: avoid || ''
      };
      if (s.ambiguous) finding.selector_ambiguous = true;
      findings.push(finding);
    }

    var isAgnt = function(n) { return !!(utils.isDevtoolElement && utils.isDevtoolElement(n)); };

    for (var i = 0; i < scanned; i++) {
      var el = all[i];
      if (el === pageDom.html() || el === pageDom.body()) continue;
      // agnt's own injected UI is never graded.
      if (isAgnt(el)) continue;
      var c = pageDom.computed(el);
      var pos = c.position;

      // --- containing-block-trap (fixed/absolute) -------------------------
      if (pos === 'fixed' || pos === 'absolute') {
        var anc = el.parentElement;
        while (anc && anc !== pageDom.html()) {
          var ac = pageDom.computed(anc);
          var cause = fixedContainingBlockCause(ac);
          // An absolute element's containing block is its nearest positioned
          // ancestor. When that ancestor is ALSO transformed (a tilt card,
          // position:relative + transform) the containing block is the same
          // either way: nothing is trapped. Only a transformed ancestor BELOW
          // the positioned one changes the reference frame.
          if (pos === 'absolute' && ac.position !== 'static') break;
          if (cause) {
            if (pos === 'fixed') {
              add('containing-block-trap', 'high', el, anc, cause,
                'position:fixed is resolved against this ancestor (its ' + cause + ' makes it the containing block), not the viewport, so the element is positioned/clipped relative to the ancestor instead.',
                'Move the fixed element out of the transformed ancestor (e.g. portal it to <body>), or remove the ancestor ' + cause + '.',
                'Do not tweak top/left/right offsets to compensate — the reference frame is wrong, not the numbers.');
            } else {
              add('containing-block-trap', 'medium', el, anc, cause,
                'position:absolute resolves against this ancestor because its ' + cause + ' establishes a containing block, which may not be the positioned parent you intended.',
                'Add position:relative to the element you actually want as the reference, or remove the ancestor ' + cause + '.',
                'Do not adjust offsets blindly — verify which ancestor is the containing block first.');
            }
            break;
          }
          anc = anc.parentElement;
        }
      }

      // --- ineffective-zindex --------------------------------------------
      if (c.zIndex !== 'auto' && pos === 'static') {
        var parent = el.parentElement;
        var pc = parent ? pageDom.computed(parent) : null;
        var inFlexGrid = pc && /(^|\s)(flex|grid|inline-flex|inline-grid)($|\s)/.test(pc.display);
        if (!inFlexGrid) {
          add('ineffective-zindex', 'high', el, null, 'position:static',
            'z-index ' + c.zIndex + ' is ignored: z-index only applies to positioned elements or flex/grid items, and this element is position:static with a non-flex/grid parent.',
            'Set position:relative on the element (or make the parent display:flex/grid) so the z-index takes effect.',
            'Do not raise the z-index value — it is being discarded entirely, not losing a comparison.');
        }
      }

      // --- clipped-descendant (vs nearest clipping ancestor) -------------
      // SVG content is drawn in the SVG's own viewport, which clips it by
      // design (svg:not(:root) { overflow: hidden } in every UA sheet): a
      // path past the viewBox is artwork, not a layout bug. The outer <svg>
      // box is still checked against its HTML ancestors.
      if (!isSvgContent(el) && rectHasArea(el.getBoundingClientRect())) {
        var clipAnc = el.parentElement, clipStyle = null, clipFound = null;
        while (clipAnc && clipAnc !== pageDom.html()) {
          var cc = pageDom.computed(clipAnc);
          if (isClip(cc.overflow) || isClip(cc.overflowX) || isClip(cc.overflowY)) {
            clipStyle = cc; clipFound = clipAnc; break;
          }
          clipAnc = clipAnc.parentElement;
        }
        if (clipFound && !isAgnt(clipFound)) {
          var er = el.getBoundingClientRect();
          var cr = clipFound.getBoundingClientRect();
          var over = [];
          if (isClip(clipStyle.overflowX) || isClip(clipStyle.overflow)) {
            if (er.right > cr.right + 1) over.push('right');
            if (er.left < cr.left - 1) over.push('left');
          }
          if (isClip(clipStyle.overflowY) || isClip(clipStyle.overflow)) {
            if (er.bottom > cr.bottom + 1) over.push('bottom');
            if (er.top < cr.top - 1) over.push('top');
          }
          // Only report the boundary element: skip if the parent already
          // overflows the same clip box (avoids one finding per descendant).
          if (over.length && el.parentElement && el.parentElement !== clipFound) {
            var ppr = el.parentElement.getBoundingClientRect();
            var parentOver = (ppr.right > cr.right + 1) || (ppr.left < cr.left - 1) ||
              (ppr.bottom > cr.bottom + 1) || (ppr.top < cr.top - 1);
            if (parentOver) over = [];
          }
          if (over.length) {
            add('clipped-descendant', 'medium', el, clipFound, 'overflow',
              'This element extends past its ancestor on the ' + over.join('/') + ' edge and is clipped by the ancestor\'s overflow:' + (clipStyle.overflow !== 'visible' ? clipStyle.overflow : clipStyle.overflowX + '/' + clipStyle.overflowY) + '.',
              'If the content should be visible (dropdown/tooltip/menu), set overflow:visible on the ancestor or render the content in a portal outside it.',
              'Do not just enlarge the child — the ancestor is doing the clipping.');
          }
        }
      }
    }

    // --- content-spill (boxes whose content is wider than they are) -------
    for (var si = 0; si < scanned; si++) {
      if (perCheck['content-spill'] >= DIAG_MAX_PER_CHECK) break;
      var spill = spillOf(all[si], isAgnt);
      if (!spill) continue;
      add('content-spill', 'high', spill.box, spill.over, spill.property,
        spill.label + ' lays out ' + spill.contentWidth + 'px of content in a ' + spill.boxWidth + 'px box, so ' + spill.child + ' spills ' + spill.by + 'px sideways over ' + spill.overLabel + '.',
        spill.fix,
        'Do not set overflow:hidden on the box: it hides the spilled content instead of making it fit, and do not shrink the neighbour to make room.');
    }

    // --- click-interception (small interactive-element loop) --------------
    var interactive = pageDom.queryAll(INTERACTIVE_SEL);
    for (var j = 0; j < interactive.length; j++) {
      if (perCheck['click-interception'] >= DIAG_MAX_PER_CHECK) break;
      var iel = interactive[j];
      if (isAgnt(iel)) continue;
      var ic = pageDom.computed(iel);
      if (ic.display === 'none' || ic.visibility === 'hidden' || parseFloat(ic.opacity) === 0) continue;
      if (ic.pointerEvents === 'none') continue; // intentionally click-through
      var ir = iel.getBoundingClientRect();
      if (!rectHasArea(ir)) continue;
      if (isVisuallyHidden(ic, ir)) continue; // .sr-only: heard, not clicked
      var cx = ir.left + ir.width / 2;
      var cy = ir.top + ir.height / 2;
      if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue;
      var hit = pageDom.elementFromPoint(cx, cy);
      if (!hit) continue;
      // OK when the point lands on the control itself, its own descendant, or a
      // wrapper that contains it.
      if (hit === iel || iel.contains(hit) || hit.contains(iel)) continue;
      // agnt's own overlay over the page is not the page's bug.
      if (isAgnt(hit)) continue;
      // A floating bar (fixed/sticky) covers whatever sits under it at this
      // scroll position; only report it when no scroll position uncovers
      // the control.
      var pin = pinnedAncestor(hit);
      if (pin && !pin.contains(iel) && !pinnedAncestor(iel) &&
          scrollsClearOf(ir, pin.getBoundingClientRect())) continue;
      var hc = pageDom.computed(hit);
      add('click-interception', 'high', iel, hit, 'overlay',
        'The center of this interactive element resolves to a different element (z-index ' + hc.zIndex + ', position ' + hc.position + '), which overlays it and will intercept clicks/taps.',
        'Find the overlay: remove it, lower its z-index/move it out of the way, or set pointer-events:none on it if it is meant to be click-through.',
        'Do not raise the button\'s z-index blindly — confirm the overlay is the one on top first.');
    }

    return {
      findings: findings,
      count: findings.length,
      scanned: scanned,
      capped: capped,
      by_check: perCheck,
      ignored: ignored
    };
  }

  // Export layout functions
  window.__devtool_layout = {
    findOverflows: findOverflows,
    findStackingContexts: findStackingContexts,
    findOffscreen: findOffscreen,
    diagnose: diagnose
  };
})();
