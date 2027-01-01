// What the agent is told about the element: its HTML, CSS, place, peers and measures.
window.__devtool_part('design/element-context', [
  'design/design-state', 'design/swap', 'design/instant-variants'
], function(
  designState, swap, instantVariants
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function getUtils() { return window.__devtool_utils; }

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
        getUtils().redactPasswordValueAttrs(marked, element);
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
    if (designState.state.oid && os && os.OID_ATTR) {
      var byOid = pageDom.query('[' + os.OID_ATTR + '="' + designState.state.oid + '"]');
      if (byOid) return byOid;
    }
    if (designState.state.selector) {
      try { var bySel = pageDom.query(designState.state.selector); if (bySel) return bySel; } catch (e) {}
    }
    return (designState.state.selectedElement && designState.state.selectedElement.isConnected) ? designState.state.selectedElement : null;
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
    var t = swap.visibleTarget();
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
        var html = getUtils().passwordSafeOuterHTML(el);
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
    if (!designState.state.selectedElement) return null;
    var preserve = [];
    if (designState.state.scheme) {
      ['palette', 'fontFamilies', 'fontSizes', 'spacing', 'radius', 'shadows'].forEach(function (k) {
        if (designState.state.scheme[k]) preserve.push(k);
      });
    }
    var steer = null;
    for (var i = designState.state.chatHistory.length - 1; i >= 0; i--) {
      if (designState.state.chatHistory[i].role === 'user') { steer = designState.state.chatHistory[i].message; break; }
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
        if (n) lines[designState.norm(l.textContent)] = n;
      });
      return { width: Math.round(r.width), height: Math.round(r.height), lines: lines };
    } catch (e) { return null; }
  }

  // checkFit(clone) -> [whole-sentence issue] for the option in the slot.
  function checkFit(clone) {
    var o = designState.state.origGeom;
    var issues = [];
    if (!o || !clone) return issues;
    var r = clone.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return issues;
    var w = Math.round(r.width);
    var over = (clone.scrollWidth || 0) - (clone.clientWidth || 0);
    if (clone.clientWidth > 0 && over > 1) issues.push('Runs ' + over + 'px past its ' + w + 'px slot');
    textLeaves(clone).forEach(function (l) {
      var t = designState.norm(l.textContent);
      var n = lineCount(l);
      var was = o.lines[t] || 1;
      if (n >= 3 && n - was >= 2) issues.push('“' + designState.clip(t, 28) + '” wraps onto ' + n + ' lines at ' + w + 'px');
      var lr = l.getBoundingClientRect();
      if (lr.width > 0 && lr.width < 48 && t.length > 4) issues.push('“' + designState.clip(t, 28) + '” is squeezed to ' + Math.round(lr.width) + 'px');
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
    return m ? designState.clip(text.slice(m.index), 28) : '';
  }

  function metricFacts(el) {
    try {
      var mp = instantVariants.metricParts(el);
      if (!mp) return null;
      var d = mp.delta ? designState.norm(mp.delta.textContent) : '';
      var num = (/\d[\d,.]*\s*%?/.exec(d) || [''])[0].replace(/\s+/g, '');
      return {
        label: designState.norm(mp.label.textContent),
        value: designState.norm(mp.value.textContent),
        delta: d,
        deltaNum: num,
        period: periodOf(d),
        up: /[▲↑]/.test(d)
      };
    } catch (e) { return null; }
  }

  function latestSteer() {
    var h = designState.state.chatHistory || [];
    for (var i = h.length - 1; i >= 0; i--) if (h[i].role === 'user') return h[i].message || '';
    return '';
  }

  // contentChanges(html) -> [sentence] for one option's markup.
  function contentChanges(html) {
    var f = designState.state.facts;
    if (!f || typeof html !== 'string') return [];
    var tpl = document.createElement('template');
    tpl.innerHTML = html; // inert: nothing in a template runs or loads
    var leaves = textLeaves(wrapFragment(tpl.content)).map(function (l) { return designState.norm(l.textContent); });
    var text = leaves.join(' ');
    var out = [];
    if (f.label && text.indexOf(f.label) === -1) out.push('Label “' + designState.clip(f.label, 24) + '” is missing');
    if (f.value && text.indexOf(f.value) === -1) out.push('Value ' + designState.clip(f.value, 16) + ' is missing or changed');
    if (f.deltaNum && text.indexOf(f.deltaNum) === -1) out.push('Change “' + designState.clip(f.delta, 28) + '” is missing');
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

  return {
    captureContext: captureContext,
    captureAttributes: captureAttributes,
    resolveTarget: resolveTarget,
    collectPageCSS: collectPageCSS,
    captureSegment: captureSegment,
    captureSlot: captureSlot,
    captureExemplars: captureExemplars,
    buildConstraints: buildConstraints,
    textLeaves: textLeaves,
    captureGeom: captureGeom,
    checkFit: checkFit,
    metricFacts: metricFacts,
    contentChanges: contentChanges
  };
});
