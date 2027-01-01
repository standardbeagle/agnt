// Putting an alternative in the element's place, and adding new ones.
window.__devtool_part('design/swap', [
  'design/design-state', 'design/element-context', 'design/alternatives-view',
  'design/saved-alternatives', 'design/requests', 'design/page-scheme'
], function(
  designState, elementContext, alternativesView, savedAlternatives, requests, pageScheme
) {
  'use strict';

  function getUtils() { return window.__devtool_utils; }
  function tok() { return window.__devtoolTokens || null; }
  function easeRaw(name) { var t = tok(); return t ? t.ease[name] : 'ease'; }
  function reduceMotion() { try { return !!tok().motion().reduce; } catch (e) { return false; } }

  // hideControls tears down the panel + its global listeners. The panel
  // leaves with a short fade unless motion is reduced.
  function hideControls() {
    removeSwap();
    designState.state.holding = false;
    requests.stopTicker();
    clearTimeout(designState.state.ringTimer);
    designState.state.ringTimer = null;
    if (designState.state.shipWatch) { designState.state.shipWatch.disconnect(); designState.state.shipWatch = null; }
    if (designState.state.offBus) { designState.state.offBus(); designState.state.offBus = null; }
    if (designState.state.receipt && designState.state.receipt.stepper) { designState.state.receipt.stepper.destroy(); }
    designState.state.receipt = null;
    if (designState.state.onKey) {
      document.removeEventListener('keydown', designState.state.onKey);
      document.removeEventListener('keyup', designState.state.onKeyUp);
      designState.state.onKey = designState.state.onKeyUp = null;
    }
    if (designState.state.reposition) {
      window.removeEventListener('scroll', designState.state.reposition, true);
      window.removeEventListener('resize', designState.state.reposition, true);
      designState.state.reposition = null;
    }
    var p = designState.state.panel;
    if (p) {
      designState.state.panel = null;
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
    var target = elementContext.resolveTarget();
    if (!target || !target.parentNode) return;
    var shown = target;
    if (index !== 0) {
      var clone = target.cloneNode(false);
      clone.removeAttribute('id');
      var os = window.__devtool_override_store;
      if (os && os.OID_ATTR) clone.removeAttribute(os.OID_ATTR);
      clone.setAttribute(SWAP_ATTR, String(index));
      var meta = designState.state.altMeta && designState.state.altMeta[index];
      if (meta && meta.style) clone.setAttribute('style', (clone.getAttribute('style') || '') + ';' + meta.style);
      clone.innerHTML = designState.state.alternatives[index] || '';
      getUtils().restorePasswordValues(clone, target); // the preview can be submitted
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
        if (!designState.state.swap || designState.state.swap.clone !== clone || (designState.state.previewMode !== 'inplace' && designState.state.previewMode !== 'compare')) return;
        if (!clone.isConnected || !target.isConnected) { swapInPlace(designState.state.currentIndex, { instant: true }); return; }
        if (target.style.getPropertyValue('display') !== 'none') hideTarget(target);
      });
      observer.observe(parent, { childList: true });
      observer.observe(target, { attributes: true, attributeFilter: ['style'] });
      designState.state.swap = { target: target, clone: clone, observer: observer, priorDisplay: priorDisplay };
      shown = clone;
      // Measure before any animation moves the box.
      if (designState.state.fit) designState.state.fit[index] = elementContext.checkFit(clone);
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
    if (!el || typeof el.animate !== 'function' || designState.state.holding) return;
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
    var sw = designState.state.swap;
    if (!sw) return;
    designState.state.swap = null;
    sw.observer.disconnect();
    if (sw.clone.parentNode) sw.clone.parentNode.removeChild(sw.clone);
    var prior = sw.priorDisplay;
    if (prior.value) sw.target.style.setProperty('display', prior.value, prior.priority);
    else sw.target.style.removeProperty('display');
  }

  // Navigate to next alternative
  function next() {
    if (designState.state.currentIndex < designState.state.alternatives.length - 1) {
      applyAlternative(designState.state.currentIndex + 1);
    } else {
      // No more alternatives - request new ones from agent
      requests.requestAlternatives();
    }
  }

  // Navigate to previous alternative
  function previous() {
    if (designState.state.currentIndex > 0) {
      applyAlternative(designState.state.currentIndex - 1);
    }
  }

  // Select an alternative for preview. Never writes into the framework-owned
  // target subtree (React reconciliation / HMR would wipe it and the stored
  // selector would go stale); renderPreview swaps or frames it instead.
  function applyAlternative(index) {
    if (typeof index !== 'number' || isNaN(index) || index < 0 || index >= designState.state.alternatives.length) return;
    var dir = index > designState.state.currentIndex ? 1 : (index < designState.state.currentIndex ? -1 : 0);
    designState.state.currentIndex = index;
    savedAlternatives.persistAlternatives();
    alternativesView.renderPreview({ dir: dir });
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
    var clashes = pageScheme.findSchemeClashes(html, meta && meta.style);
    if (clashes.length) return pageScheme.rejectClash([{ clashes: clashes, name: pageScheme.metaName(meta) }]);
    designState.state.alternatives.push(html);
    if (!designState.state.altMeta) designState.state.altMeta = [];
    var m = (meta && typeof meta === 'object') ? meta : { label: 'variation', note: '' };
    var idx = designState.state.alternatives.length - 1;
    designState.state.altMeta[idx] = stampRound(m);
    if (designState.state.meaning) designState.state.meaning[idx] = elementContext.contentChanges(html);
    var res = landArrivals(1);
    return { success: true, index: idx, total: designState.state.alternatives.length, shown: res.shown, flagged: (designState.state.meaning && designState.state.meaning[idx]) || [] };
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
      var clashes = pageScheme.findSchemeClashes(it.html, it.style);
      if (clashes.length) { rejected.push({ index: i, clashes: clashes }); continue; }
      designState.state.alternatives.push(it.html);
      if (!designState.state.altMeta) designState.state.altMeta = [];
      var idx = designState.state.alternatives.length - 1;
      designState.state.altMeta[idx] = stampRound({ label: it.label || 'variation', note: it.note || '', style: it.style || '', name: it.name });
      if (designState.state.meaning) designState.state.meaning[idx] = elementContext.contentChanges(it.html);
      added++;
    }
    if (rejected.length) {
      pageScheme.rejectClash(rejected.filter(function (r) { return r.clashes; }).map(function (r) {
        return { clashes: r.clashes, name: pageScheme.metaName(items[r.index]) };
      }), true);
    }
    if (added > 0) landArrivals(added);
    var res = { success: added > 0, added: added, total: designState.state.alternatives.length };
    if (rejected.length) { res.rejected = rejected; res.hint = pageScheme.CLASH_HINT; }
    return res;
  }

  // stampRound ties an arriving option to the prompt that asked for it.
  function stampRound(meta) {
    var req = designState.state.pendingRequest;
    if (req && req.message && !meta.prompt) meta.prompt = req.message;
    return meta;
  }

  // landArrivals shows new options. The newest is selected unless the user
  // has been stepping through options since the request went out; then it
  // waits behind a "View" action instead of yanking the view away.
  function landArrivals(n) {
    var newest = designState.state.alternatives.length - 1;
    var steal = !designState.state.navSinceSend;
    if (steal) designState.state.currentIndex = newest;
    savedAlternatives.persistAlternatives();
    requests.noteArrivals(n, steal ? -1 : newest);
    if (designState.state.panel) alternativesView.renderPreview({ dir: steal ? 1 : 0 });
    return { shown: steal };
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
    return (designState.state.swap && designState.state.swap.clone.isConnected) ? designState.state.swap.clone : elementContext.resolveTarget();
  }

  return {
    hideControls: hideControls,
    swapInPlace: swapInPlace,
    removeSwap: removeSwap,
    next: next,
    previous: previous,
    applyAlternative: applyAlternative,
    addAlternative: addAlternative,
    addAlternatives: addAlternatives,
    SWAP_ATTR: SWAP_ATTR,
    visibleTarget: visibleTarget
  };
});
