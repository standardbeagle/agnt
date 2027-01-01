// The Design panel: building it, its mode and its keys.
window.__devtool_part('design/panel', [
  'design/design-state', 'design/panel-styles', 'design/alternatives-view', 'design/panel-place',
  'design/compare', 'design/saved-alternatives', 'design/swap', 'design/requests', 'design/chat',
  'design/ship', 'design/session'
], function(
  designState, panelStyles, alternativesView, panelPlace, compare, savedAlternatives, swap, requests,
  chat, ship, session
) {
  'use strict';

  var pageDom = window.__devtool_page;
  function notify(message, kind) {
    try {
      var t = window.__devtool_toast;
      if (!t) return;
      (t[kind || 'info'] || t.info)(message, 'Design mode');
    } catch (e) { /* toast unavailable — non-fatal */ }
  }
  function kit() { return window.__devtoolKit || null; }
  function activity() { return window.__devtool_activity || null; }
  function mountRoot() { return pageDom.agntRoot(); }

  function ensurePanel() {
    if (designState.state.panel && designState.state.panel.host && designState.state.panel.host.isConnected) return designState.state.panel;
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
    style.textContent = panelStyles.panelCSS();
    root.appendChild(style);

    var dock = designState.div('dock');
    dock.tabIndex = -1;
    dock.setAttribute('role', 'dialog');
    dock.setAttribute('aria-modal', 'false');
    dock.setAttribute('aria-label', 'Design iteration panel');
    root.appendChild(dock);

    // Header: the kit mode shell (Escape, focus and Mod+Enter contract).
    var shell = K.modeShell({
      mode: 'design', label: 'Design', icon: 'palette', mount: root, id: '__devtool-design-shell',
      primary: { label: 'Ship this', onClick: function () { ship.ship(); } },
      autofocus: dock,
      onClose: function () { session.stop(); }
    });
    dock.appendChild(shell.el);
    var shipB = shell.primaryButton;
    shipB.setAttribute('aria-label', 'Ship this option');
    shipB.title = 'Ship this option (' + K.keyLabels('Mod+Enter').join(' ') + ')';
    // Kept from the pre-kit panel: scripts address the close button by name.
    shell.closeButton.setAttribute('aria-label', 'Close design panel');
    var seg = designState.div('seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Preview mode');
    var segBtns = {};
    designState.MODES.forEach(function (m) {
      var b = K.button({ label: m.label, variant: 'ghost', size: 'sm', pressed: false, title: m.key + ' (M cycles)', onClick: function () { setMode(m.id); } });
      b.setAttribute('aria-label', m.aria);
      b.setAttribute('data-mode', m.id);
      segBtns[m.id] = b;
      seg.appendChild(b);
    });
    shell.tools.appendChild(seg);

    // Option row: one stepper on the left, then the option and the element.
    var opt = designState.div('opt');
    var stp = designState.div('stp');
    var prevB = K.button({ icon: 'chevronRight', iconOnly: true, label: 'Previous alternative', kbd: 'ArrowLeft', variant: 'ghost',
      onClick: function () { userGo(designState.state.currentIndex - 1); } });
    prevB.classList.add('prev');
    var cnt = document.createElement('span');
    cnt.className = 'cnt';
    cnt.setAttribute('aria-live', 'off');
    var nextB = K.button({ icon: 'chevronRight', iconOnly: true, label: 'Next alternative', kbd: 'ArrowRight', variant: 'ghost',
      onClick: function () { designState.state.navSinceSend = true; swap.next(); } });
    stp.appendChild(prevB); stp.appendChild(cnt); stp.appendChild(nextB);
    var ttl = designState.div('ttl');
    var name = designState.div('name');
    var meta = designState.div('meta');
    ttl.appendChild(name); ttl.appendChild(meta);
    opt.appendChild(stp); opt.appendChild(ttl);
    var cap = designState.div('cap');

    var checks = designState.div('checks');
    var guard = designState.div('guard');
    guard.setAttribute('role', 'alert');
    var fitCard = designState.div('check fit');
    var meanCard = designState.div('check meaning');
    checks.appendChild(guard); checks.appendChild(fitCard); checks.appendChild(meanCard);

    var body = designState.div('body');
    var rcpt = designState.div('rcpt');

    // Composer.
    var comp = designState.div('comp');
    var chatIn = document.createElement('input');
    chatIn.className = 'in';
    chatIn.type = 'text';
    chatIn.placeholder = 'Describe changes…';
    chatIn.setAttribute('aria-label', 'Refine ' + (designState.state.name || 'the element'));
    chatIn.setAttribute('enterkeyhint', 'send');
    var sendChat = function () {
      var val = chatIn.value.trim();
      if (!val) return;
      if (chat.chat(val) !== false) chatIn.value = '';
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
    var st = designState.div('st');
    st.appendChild(statusRow.el);

    var keys = designState.div('keys');
    var foot = designState.div('foot');
    var dots = designState.div('dots');
    dots.setAttribute('role', 'tablist');
    dots.setAttribute('aria-label', 'Options');
    var scheme = designState.div('scheme');
    foot.appendChild(dots); foot.appendChild(designState.div('grow')); foot.appendChild(scheme);

    [opt, cap, checks, body, rcpt, comp, st, keys, foot].forEach(function (n) { dock.appendChild(n); });

    // Page-side layer: ring, compare scrubber, overlay preview.
    var olHost = document.createElement('div');
    olHost.id = '__devtool-design-overlay-preview';
    olHost.style.cssText = 'all:initial';
    var olRoot = olHost.attachShadow ? olHost.attachShadow({ mode: 'open' }) : olHost;
    var olStyle = document.createElement('style');
    olStyle.textContent = panelStyles.overlayCSS();
    olRoot.appendChild(olStyle);
    var ring = designState.div('ring');
    ring.id = '__devtool-design-ring';
    ring.setAttribute('aria-hidden', 'true');
    var ringTag = designState.div('ring-tag');
    ring.appendChild(ringTag);
    var olBox = designState.div('ol');
    olBox.style.display = 'none';
    var cmp = designState.div('cmp');
    olRoot.appendChild(ring); olRoot.appendChild(olBox); olRoot.appendChild(cmp);
    hostMount.appendChild(olHost);

    designState.state.panel = {
      host: host, root: root, dock: dock, style: style, olStyle: olStyle, shell: shell,
      prevB: prevB, nextB: nextB, cnt: cnt, name: name, meta: meta, cap: cap,
      segBtns: segBtns, inBtn: segBtns.inplace, sideBtn: segBtns.side, overBtn: segBtns.overlay, cmpBtn: segBtns.compare,
      guard: guard, fitCard: fitCard, meanCard: meanCard, body: body, rcpt: rcpt,
      chatIn: chatIn, sendB: sendB, shipB: shipB, statusRow: statusRow, status: statusRow.el,
      keys: keys, dots: dots, scheme: scheme,
      olHost: olHost, olBox: olBox, ring: ring, ringTag: ringTag, cmp: cmp
    };

    panelPlace.restorePin();
    panelPlace.wireDrag(shell.el.querySelector('.agnt-shell-grip'));
    renderKeys();

    // The dock tracks the target as the page scrolls/reflows; the ring, the
    // compare layer and the overlay preview follow the element.
    designState.state.reposition = function () {
      if (designState.state.previewMode === 'overlay') panelPlace.positionOverlay();
      if (designState.state.previewMode === 'compare') compare.positionCompare();
      panelPlace.positionSide();
      panelPlace.paintRing();
    };
    window.addEventListener('scroll', designState.state.reposition, true);
    window.addEventListener('resize', designState.state.reposition, true);

    // Keyboard while the panel is open: ← → step, 1-9 jump, hold O for the
    // original, [ ] move the compare divider, M cycles the preview mode, /
    // focuses the composer. Typing in any field (the page's or ours) and IME
    // composition are left alone.
    designState.state.onKey = function (e) { handlePanelKey(e, true); };
    designState.state.onKeyUp = function (e) { handlePanelKey(e, false); };
    document.addEventListener('keydown', designState.state.onKey);
    document.addEventListener('keyup', designState.state.onKeyUp);

    // What the proxy and the agent did with our messages (activity bus):
    // delivery acks and the agent's own actions. Nothing advances on a timer.
    var bus = activity();
    if (bus) {
      designState.state.offBus = bus.on('*', requests.onActivity);
    }

    return designState.state.panel;
  }

  // userGo is a navigation the user made (pager, buttons, keys): it stops
  // newly arriving options from stealing the view.
  function userGo(index) {
    if (index < 0 || index >= designState.state.alternatives.length) return;
    designState.state.navSinceSend = true;
    swap.applyAlternative(index);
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
    if (!designState.state.panel || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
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
    if (k === 'ArrowRight') { designState.state.navSinceSend = true; swap.next(); }
    else if (k === 'ArrowLeft') userGo(designState.state.currentIndex - 1);
    else if (/^[1-9]$/.test(k)) {
      var i = parseInt(k, 10) - 1;
      if (i < designState.state.alternatives.length) userGo(i); else used = false;
    }
    else if ((k === '[' || k === ']') && designState.state.previewMode === 'compare') compare.nudgeCompare(k === ']' ? 10 : -10);
    else if (k === 'm' || k === 'M') {
      var ids = designState.MODES.map(function (m) { return m.id; });
      setMode(ids[(ids.indexOf(designState.state.previewMode) + 1) % ids.length]);
    }
    else if (k === '/') designState.state.panel.chatIn.focus();
    else used = false;
    if (used) {
      e.preventDefault();
      if (!designState.state.keysUsed) { designState.state.keysUsed = true; try { sessionStorage.setItem(KEYS_SEEN, '1'); } catch (er) {} renderKeys(); }
    }
  }

  // The keyboard model, shown once per session until the first key is used.
  var KEYS_SEEN = '__devtool_design:keys-seen';
  function renderKeys() {
    var p = designState.state.panel, K = kit();
    if (!p || !K) return;
    p.keys.textContent = '';
    var seen = designState.state.keysUsed;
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
    if (!!designState.state.holding === on) return;
    designState.state.holding = on;
    var p = designState.state.panel;
    if (designState.state.previewMode === 'inplace') {
      if (on) swap.removeSwap(); else swap.swapInPlace(designState.state.currentIndex, { instant: true });
    } else if (designState.state.previewMode === 'compare') {
      compare.setCompare(on ? 100 : (designState.state.cmpPrev != null ? designState.state.cmpPrev : 50), false);
    } else if (p) {
      if (designState.state.previewMode === 'overlay') p.olBox.style.visibility = on ? 'hidden' : '';
      else p.body.style.opacity = on ? '0.15' : '';
    }
    if (p) p.name.textContent = on ? 'Original (holding O)' : alternativesView.altName(designState.state.currentIndex);
    panelPlace.paintRing();
  }

  function setMode(mode) {
    if (!designState.MODES.some(function (m) { return m.id === mode; })) return;
    designState.state.previewMode = mode;
    savedAlternatives.persistMode();
    alternativesView.renderPreview();
  }

  return {
    ensurePanel: ensurePanel,
    userGo: userGo,
    setMode: setMode
  };
});
