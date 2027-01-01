// The frame around a full-screen mode: its bar, its keys and its way out.
window.__devtool_part('ui-kit/mode-shell', [
  'ui-kit/icons', 'ui-kit/kit-styles', 'ui-kit/controls', 'ui-kit/spotlight', 'ui-kit/layout',
  'ui-kit/roving'
], function(
  icons, kitStyles, controls, spotlight, layout, roving
) {
  'use strict';

    // modeShell({ mode, label, icon, id, primary: { label, onClick, kbd, icon },
  //             onClose(reason), hint, frame = true, mount, autofocus })
  //   -> { el, tools, actions, primaryButton, closeButton, frame, hintEl,
  //        setHint(items), setPrimary(partial), close(reason), isOpen(),
  //        collapse(opts) }
  //
  // Contract:
  //  - Header row: grip, mode name with its icon, the mode's tools (a
  //    roving-focus toolbar), then ALWAYS the same right cluster: the primary
  //    action and Close.
  //  - Escape goes through __devtoolOverlayStack: popovers registered after
  //    the shell close first; the next Escape closes the mode.
  //  - Mod+Enter runs the primary action (not while focus is in a host
  //    page input).
  //  - Focus: remembers the element focused before the mode opened, moves
  //    focus into the shell (autofocus element, else the first tool, else
  //    the primary), and restores it on close.
  //  - The dock sits below the host's fixed/sticky top nav (safeInsets).
  //  - Opening/closing fires 'devtool:mode' on document
  //    ({ mode, open, reason }) so the bug and other surfaces can step back.
  function modeShell(o) {
    o = o || {};
    var mode = String(o.mode || 'mode');
    var root = o.mount || kitStyles.mountRoot();
    kitStyles.adopt(root && root.nodeType === 11 ? root : kitStyles.defaultRoot());
    var invoker = spotlight.deepActive();
    var open = true;
    var el = document.createElement('div');
    el.className = 'agnt-shell';
    el.id = o.id || '__devtool-mode-' + mode;
    el.setAttribute('data-mode', mode);
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', (o.label || mode) + ' mode');

    var grip = document.createElement('span');
    grip.className = 'agnt-shell-grip';
    grip.title = 'Drag to move';
    grip.appendChild(icons.icon('grip', 16));
    var name = document.createElement('span');
    name.className = 'agnt-shell-mode';
    if (o.icon) name.appendChild(icons.icon(o.icon, 20));
    name.appendChild(document.createTextNode(o.label || mode));
    var sep = document.createElement('span');
    sep.className = 'agnt-shell-sep';
    var tools = document.createElement('div');
    tools.className = 'agnt-shell-tools';
    tools.setAttribute('aria-label', (o.label || mode) + ' tools');
    var rove = roving.roving(tools);
    var actions = document.createElement('div');
    actions.className = 'agnt-shell-actions';

    var primaryButton = null;
    if (o.primary && o.primary.label) {
      primaryButton = controls.button({ label: o.primary.label, variant: 'primary', icon: o.primary.icon, onClick: o.primary.onClick });
      primaryButton.setAttribute('data-agnt-primary', '');
      if (o.primary.kbd !== false) primaryButton.setAttribute('aria-keyshortcuts', controls.isMac() ? 'Meta+Enter' : 'Control+Enter');
      actions.appendChild(primaryButton);
    }
    var closeButton = controls.button({ icon: 'x', iconOnly: true, label: 'Exit ' + (o.label || mode), kbd: 'Escape', variant: 'ghost',
      onClick: function() { close('button'); } });
    closeButton.setAttribute('data-agnt-close', '');
    actions.appendChild(closeButton);

    el.appendChild(grip);
    el.appendChild(name);
    el.appendChild(sep);
    el.appendChild(tools);
    el.appendChild(actions);

    var frame = null;
    if (o.frame !== false) {
      frame = document.createElement('div');
      frame.className = 'agnt-mode-frame';
      frame.id = '__devtool-mode-frame';
      frame.setAttribute('data-mode', mode);
      frame.setAttribute('aria-hidden', 'true');
      root.appendChild(frame);
    }
    root.appendChild(el);
    el.style.top = layout.safeInsets({ gap: 12 }).top + 'px';

    var hintEl = null;
    function setHint(items) {
      if (!items || (Array.isArray(items) && !items.length)) {
        if (hintEl && hintEl.parentNode) hintEl.parentNode.removeChild(hintEl);
        hintEl = null;
        return;
      }
      if (!hintEl) {
        hintEl = document.createElement('div');
        hintEl.className = 'agnt-hint';
        hintEl.setAttribute('data-mode', mode);
        hintEl.setAttribute('role', 'note');
        root.appendChild(hintEl);
      }
      hintEl.textContent = '';
      (typeof items === 'string' ? [[null, items]] : items).forEach(function(it) {
        var item = document.createElement('span');
        item.className = 'agnt-hint-item';
        if (it[0]) item.appendChild(controls.kbd(it[0]));
        item.appendChild(document.createTextNode(it[1] || ''));
        hintEl.appendChild(item);
      });
    }
    if (o.hint) setHint(o.hint);

    // Drag by the grip. Direct manipulation: no easing while dragging.
    grip.addEventListener('pointerdown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      var r = el.getBoundingClientRect();
      var dx = e.clientX - r.left;
      var dy = e.clientY - r.top;
      el.setAttribute('data-dragging', '');
      function move(ev) {
        var vw = window.innerWidth || 0;
        var vh = window.innerHeight || 0;
        el.style.transform = 'none';
        el.style.left = layout.clamp(ev.clientX - dx, 8, Math.max(8, vw - r.width - 8)) + 'px';
        el.style.top = layout.clamp(ev.clientY - dy, 8, Math.max(8, vh - r.height - 8)) + 'px';
      }
      function up() {
        el.removeAttribute('data-dragging');
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
      }
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
    });

    function inHostEditable(e) {
      var t = e.composedPath ? e.composedPath()[0] : e.target;
      if (!t || el.contains(t) || (hintEl && hintEl.contains(t))) return false;
      if (root.contains && root.contains(t)) return false;
      var tag = (t.tagName || '').toLowerCase();
      return tag === 'input' || tag === 'textarea' || tag === 'select' || t.isContentEditable === true;
    }
    function onKey(e) {
      if (!open || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
      if (!primaryButton || primaryButton.disabled || inHostEditable(e)) return;
      e.preventDefault();
      e.stopPropagation();
      primaryButton.click();
    }
    document.addEventListener('keydown', onKey, true);

    var stackId = 'mode:' + mode;
    if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push(stackId, function() { close('escape'); });

    function fire(isOpen, reason) {
      try {
        document.dispatchEvent(new CustomEvent('devtool:mode', { detail: { mode: mode, open: isOpen, reason: reason || '' } }));
      } catch (e) { /* CustomEvent unavailable */ }
    }

    function close(reason) {
      if (!open) return false;
      open = false;
      document.removeEventListener('keydown', onKey, true);
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop(stackId);
      [el, frame, hintEl].forEach(function(n) { if (n && n.parentNode) n.parentNode.removeChild(n); });
      fire(false, reason);
      if (typeof o.onClose === 'function') {
        try { o.onClose(reason || 'api'); } catch (err) { console.error('[DevTool] mode onClose failed', mode, err); }
      }
      if (invoker && invoker.isConnected && typeof invoker.focus === 'function') {
        try { invoker.focus({ preventScroll: true }); } catch (err) { /* focus refused */ }
      }
      return true;
    }

    fire(true, 'open');
    // Focus moves in on the next frame, once the caller has added its tools.
    var focusIn = function() {
      if (!open) return;
      var target = o.autofocus || tools.querySelector('button:not([disabled])') || primaryButton || closeButton;
      rove.sync(tools.querySelector('button:not([disabled])'));
      try { target.focus({ preventScroll: true }); } catch (err) { /* focus refused */ }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusIn);
    else setTimeout(focusIn, 0);

    return {
      el: el,
      tools: tools,
      actions: actions,
      primaryButton: primaryButton,
      closeButton: closeButton,
      frame: frame,
      get hintEl() { return hintEl; },
      setHint: setHint,
      setPrimary: function(p) {
        if (!primaryButton || !p) return;
        if (p.label != null) primaryButton.querySelector('.agnt-btn-label').textContent = String(p.label);
        if (p.disabled != null) primaryButton.disabled = !!p.disabled;
      },
      collapse: function(opts) { return layout.collapse(tools, opts); },
      close: close,
      isOpen: function() { return open; }
    };
  }

  return {
    modeShell: modeShell
  };
});
