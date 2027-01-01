// Shipping an alternative: the request, its receipt and the check that it landed.
window.__devtool_part('design/ship', [
  'design/design-state', 'design/element-context', 'design/alternatives-view', 'design/frame-preview',
  'design/panel-place', 'design/compare', 'design/swap', 'design/requests', 'design/session'
], function(
  designState, elementContext, alternativesView, framePreview, panelPlace, compare, swap, requests,
  session
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }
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
  function mountRoot() { return pageDom.agntRoot(); }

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
    var leaves = elementContext.textLeaves(el).slice(0, 20).map(function (l) {
      var cs = pageDom.computed(l);
      return { t: designState.norm(l.textContent), fs: Math.round(parseFloat(cs.fontSize) || 0), fw: String(cs.fontWeight || '') };
    });
    var tags = [];
    var all = el.querySelectorAll('*');
    for (var i = 0; i < all.length && i < 80; i++) tags.push(all[i].tagName.toLowerCase());
    return { text: designState.norm(el.textContent), leaves: leaves, tags: tags.join(' '), width: Math.round(r.width), height: Math.round(r.height) };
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
      if (l.fs && g.fs && l.fs !== g.fs) out.push('“' + designState.clip(l.t, 20) + '” is ' + g.fs + 'px, preview ' + l.fs + 'px');
      else if (l.fw && g.fw && l.fw !== g.fw) out.push('“' + designState.clip(l.t, 20) + '” weight ' + g.fw + ', preview ' + l.fw);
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

  // previewSignature measures the option exactly as it renders in the slot
  // (swapping it in for the measurement when another preview mode is on).
  function previewSignature(i) {
    var mode = designState.state.previewMode;
    var swapped = designState.state.swap && designState.state.swap.clone && designState.state.currentIndex === i;
    if (!swapped) swap.swapInPlace(i, { instant: true });
    var sig = designState.state.swap && designState.state.swap.clone ? signature(designState.state.swap.clone) : null;
    if (!swapped && mode !== 'inplace' && mode !== 'compare') swap.removeSwap();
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
    var i = designState.state.currentIndex;
    if (!designState.state.selectedElement || i <= 0) {
      alternativesView.setStatus('Pick an option first · the original is already the source', 'danger');
      return false;
    }
    var name = alternativesView.altName(i);
    if (designState.state.shipRequested[i] && !opts.again) {
      alternativesView.setStatus('“' + name + '” is already with your AI · the page is compared after it reloads', 'info');
      return false;
    }
    var changes = designState.state.meaning[i] || [];
    if (changes.length && !opts.force) {
      alternativesView.setStatus('“' + name + '” changes what the metric says: ' + changes.join('; '), 'warning',
        { label: 'Ship anyway', onClick: function () { ship({ force: true }); } });
      return false;
    }
    var core = getCore();
    if (!core || !core.send) {
      alternativesView.setStatus('Not sent · agnt is not loaded on this page', 'danger');
      return false;
    }
    var t = elementContext.resolveTarget();
    var meta = (designState.state.altMeta && designState.state.altMeta[i]) || {};
    var exact = designState.state.alternatives[i] || '';
    if (t) {
      exact = framePreview.openTag(t, meta.style || '', true) + exact + '</' + t.tagName.toLowerCase() + '>';
    }
    var sig = previewSignature(i);
    var cons = elementContext.buildConstraints() || {};
    if (changes.length) cons.contentChanges = changes;
    if (designState.state.fit[i] && designState.state.fit[i].length) cons.fitIssues = designState.state.fit[i];
    var message = 'Ship option ' + (i + 1) + ' of ' + designState.state.alternatives.length + ' (“' + name + '”): ' +
      'make it the source for ' + designState.state.selector + '. current_html is the exact element as previewed.';
    var ref = requests.sendTracked('design_chat', {
      timestamp: Date.now(),
      message: message,
      intent: 'ship',
      selector: designState.state.selector,
      xpath: designState.state.xpath,
      currentHTML: exact,
      originalHTML: designState.state.originalHTML,
      contextHTML: designState.state.contextHTML,
      metadata: designState.state.metadata,
      chatHistory: designState.state.chatHistory,
      slot: designState.state.slot || undefined,
      constraints: cons,
      url: window.location.href
    }, 'Ship “' + name + '”');
    if (!ref) {
      alternativesView.setStatus('Not sent · agnt is not connected', 'danger', { label: 'Retry', onClick: function () { ship({ force: true, again: true }); } });
      return false;
    }
    designState.state.shipRequested[i] = true;
    designState.state.shipped = { index: i, name: name, ref: ref };
    var rec = { ref: ref, index: i, name: name, target: designState.state.name || '', selector: designState.state.selector, sig: sig, at: Date.now(), loads: 0 };
    var stored = writeShipRecord(rec);
    showShipReceipt(rec);
    watchShippedElement(rec);
    alternativesView.setStatus('Ship request sent for “' + name + '” · your AI edits the source, then the page is compared with this preview', 'agent',
      null, stored ? '' : 'Session storage is blocked: the comparison can only run if the element re-renders without a reload');
    alternativesView.renderPreview({ instant: true });
    return true;
  }

  // showShipReceipt: the kit stepper in the panel, driven only by the
  // proxy's ack and the agent's visible actions (onActivity).
  function showShipReceipt(rec) {
    var p = designState.state.panel, K = kit();
    if (!p || !K) return;
    if (designState.state.receipt && designState.state.receipt.stepper) designState.state.receipt.stepper.destroy();
    var stepper = K.stepper({ flow: 'check', stage: 'sending', detail: 'edit requested for “' + rec.name + '”' });
    p.rcpt.textContent = '';
    p.rcpt.appendChild(stepper.el);
    designState.state.receipt = { ref: rec.ref, name: rec.name, stepper: stepper };
    panelPlace.positionSide();
  }

  // watchShippedElement: a dev server that hot-swaps the element instead of
  // reloading still gets verified. When the real element's content changes
  // after a ship, the preview is taken down and the element compared.
  function watchShippedElement(rec) {
    if (designState.state.shipWatch) designState.state.shipWatch.disconnect();
    var t = elementContext.resolveTarget();
    if (!t || typeof MutationObserver !== 'function') return;
    var timer = null;
    var mo = new MutationObserver(function (records) {
      var real = records.some(function (r) {
        return !(r.type === 'attributes' && (r.attributeName === 'style' || /^data-devtool/.test(r.attributeName || '')));
      });
      if (!real) return;
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!designState.state.panel) return;
        mo.disconnect();
        designState.state.shipWatch = null;
        swap.removeSwap();
        compare.hideCompare();
        var el = elementContext.resolveTarget();
        if (el) reportShipResult(rec, el, { inPanel: true });
      }, 300);
    });
    mo.observe(t, { childList: true, subtree: true, characterData: true, attributes: true });
    designState.state.shipWatch = mo;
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
    if (opts.inPanel && designState.state.receipt && designState.state.panel) {
      stepper = designState.state.receipt.stepper;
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
      else alternativesView.setStatus(line, 'success', null, what + ' and compared: same text, type, structure and size');
      if (done) setTimeout(done, 12000);
    } else {
      stepper.set('working', what.toLowerCase() + ' · differs from the preview');
      if (bus) { try { bus.publish('check.failed', { ref: rec.ref, measure: 'Differs', detail: diffs[0] }); } catch (e) { /* bus refused */ } }
      if (K) K.spotlight.show({ element: el, tone: 'warning', label: 'Differs from the preview', ttl: 3200 });
      var action = { label: 'Ask your AI to match', onClick: function () { askMatch(rec, el, diffs, statusRow); } };
      var head = what + ' · differs from the preview of “' + rec.name + '”';
      if (statusRow) statusRow.update({ tone: 'warning', text: head, detail: diffs.join(' · '), action: action });
      else alternativesView.setStatus(head, 'warning', action, diffs.join(' · '));
    }
    return diffs;
  }

  // askMatch sends the measured differences back as a "match" request.
  function askMatch(rec, el, diffs, statusRow) {
    var html = '';
    try { html = getUtils().passwordSafeOuterHTML(el).slice(0, 4000); } catch (e) { html = ''; }
    var ref = requests.sendTracked('design_chat', {
      timestamp: Date.now(),
      message: 'The source for “' + rec.name + '” differs from the preview after the reload: ' + diffs.join('; '),
      intent: 'match',
      selector: rec.selector,
      currentHTML: html,
      url: window.location.href
    }, 'Match “' + rec.name + '”');
    var text = ref ? 'Sent the differences to your AI · the page is compared again after it reloads' : 'Not sent · agnt is not connected';
    if (statusRow) statusRow.update({ tone: ref ? 'agent' : 'danger', text: text, detail: null, action: null });
    else alternativesView.setStatus(text, ref ? 'agent' : 'danger');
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
    var card = designState.div('card');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Design ship result');
    var hd = designState.div('hd');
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
        detail: 'Looked for ' + rec.selector, action: { label: 'Reselect', onClick: function () { card.close(); session.start(); } } });
    };
    find();
  }

  return {
    ship: ship,
    checkShippedOnLoad: checkShippedOnLoad
  };
});
