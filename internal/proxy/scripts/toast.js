// Toast Notification System for DevTool
// Displays temporary notifications to the user.
//
// Look: the kit's floating material (glass + the dual-ring host contrast
// shield, __devtoolTokens.material('floating')) following the HOST PAGE's
// scheme, re-painted live on 'devtool:theme-change'. Type comes from the token
// ramp: title 15/600, body 14, control 13 for actions, micro 12 for the ×N
// count. Motion uses the motion tokens (base/emphasized in, fast/exit out)
// and is off under prefers-reduced-motion. Icons come from the kit's one
// outline set when ui-kit is loaded.
//
// Stack: the newest toast is the full card nearest the corner; older ones
// fold to a one-line row (icon + title) behind it and unfold while the
// pointer is over the stack. An open secret prompt never folds.
//
// Replace in place: a toast whose `key` matches a live toast updates that
// toast instead of stacking a new one (its timer and progress restart, and an
// identical repeat shows a ×N count). Without an explicit key, a toast with a
// caller-given title (other than the generic 'Error' / 'Warning') is keyed by
// its title, so a mode's stream of status toasts ('Design mode', ...) is one
// card that changes, not a pile. Errors are never keyed implicitly — two
// different errors both stay visible — but an exact repeat of a live toast of
// any type folds into it as ×N.
//
// Corner neighbours: while the agent-loop incident cards (#__devtool-agentloop)
// are showing in the same corner, the stack sits above them.
(function() {
  'use strict';

  // Configuration (can be overridden via __devtool.toast.configure())
  var config = {
    duration: 4000,
    position: 'bottom-right', // top-right, top-left, bottom-right, bottom-left
    maxVisible: 3,
    gap: 8
  };

  // Errors and warnings carry the story on camera and in real use: they get
  // longer floors unless the caller set a duration explicitly.
  var MIN_DURATION = { error: 6000, warning: 5000 };

  // Secret-entry submissions awaiting the daemon's 'secret_ack' reply, keyed
  // by secret name: { token, cb(ok, error) }. The wire protocol (ws_messages.go)
  // carries no per-request id, only the name, so only the most recent
  // in-flight submission for a given name can be resolved — a second submit
  // of the same name before the first acks replaces the pending entry, and
  // the stale timeout below no-ops via the token check.
  var pendingSecretAcks = {};
  var SECRET_ACK_TIMEOUT_MS = 10000;

  // State
  var state = {
    container: null,
    toasts: [], // oldest first: { id, key, sig, count, element, parts, timer, ... }
    nextId: 1,
    expanded: false,
    collapseTimer: null
  };

  // ui-tokens always loads before toast (moduleOrder deps), so every colour,
  // size and duration below is a token; this file carries no hex literal.
  var tokens = window.__devtoolTokens;
  var FONT = tokens.font.sans;
  var MONO = tokens.font.mono;
  // Motion is re-read on each paint so a reduced-motion change applies to the
  // next toast without a reload.
  function motion() { return tokens.motion(); }
  function enterT(props) { return motion().t(props, 'base', 'emphasized'); }

  // Live theme: read on every paint so a scheme flip re-colours open toasts.
  function colors() {
    return tokens.theme();
  }
  function isDark() {
    return tokens.isDark();
  }
  function glass() {
    return tokens.glass();
  }
  // Message text is the content, not decoration: brighter than textMuted.
  function messageColor() {
    return colors().textSecondary;
  }
  function kitIcon(name) {
    var kit = window.__devtoolKit;
    return kit ? kit.iconSvg(name, 18) : '';
  }
  function typeColor(type) {
    var c = colors();
    return c[type] || c.info;
  }

  // #rgb / #rrggbb -> rgba() for tinted icon wells.
  function tint(hex, alpha) {
    var c = tokens && tokens.parseColor ? tokens.parseColor(hex) : null;
    if (!c) return 'transparent';
    return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + alpha + ')';
  }

  // Icons (stroke is currentColor; the well sets the type colour).
  var ICONS = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="7" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="11" x2="12" y2="17"/><line x1="12" y1="7" x2="12.01" y2="7"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
  };

  // Initialize container
  function init() {
    if (state.container) return;

    state.container = document.createElement('div');
    state.container.id = '__devtool-toast-container';
    // Announce toast arrivals to assistive tech without stealing focus.
    state.container.setAttribute('aria-live', 'polite');
    paintContainer();

    // Mount into the devtool shadow root for style isolation; falls back to
    // document.documentElement when shadow-root.js is unavailable.
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.documentElement;
    mount.appendChild(state.container);
    watchCornerNeighbours(mount);
  }

  // Corner neighbours: other agnt surfaces anchored in a toast corner. The
  // agent-loop incident cards (#__devtool-agentloop, agent-loop.js) sit
  // bottom-right, so while that container holds cards the toast stack rises
  // above it instead of overlapping. Re-measured when anything in the mount
  // root changes (cards come and go) and on resize.
  var CORNER_NEIGHBOURS = ['__devtool-agentloop'];
  var NEIGHBOUR_GAP = 12;
  var CONTAINER_PAD = 16;

  function neighbourOffset() {
    if (isTop()) return 0;
    var mount = state.container && state.container.parentNode;
    if (!mount || !mount.querySelector) return 0;
    var vw = window.innerWidth || 0;
    var vh = window.innerHeight || 0;
    var left = config.position.indexOf('left') !== -1;
    var offset = 0;
    for (var i = 0; i < CORNER_NEIGHBOURS.length; i++) {
      var n = mount.querySelector('#' + CORNER_NEIGHBOURS[i]);
      if (!n || !n.firstElementChild) continue; // absent or holding no cards
      var r = n.getBoundingClientRect();
      if (!r || !(r.height > 0)) continue;
      // Same side of the screen as the toast corner?
      var centre = r.left + r.width / 2;
      if (vw && (left ? centre > vw / 2 : centre < vw / 2)) continue;
      offset = Math.max(offset, vh - r.top + NEIGHBOUR_GAP - CONTAINER_PAD);
    }
    return Math.max(0, Math.round(offset));
  }

  function placeAboveNeighbours() {
    if (!state.container || isTop()) return;
    var off = neighbourOffset();
    var want = off + 'px';
    if (state.container.style.bottom !== want) state.container.style.bottom = want;
  }

  function watchCornerNeighbours(mount) {
    if (typeof MutationObserver === 'function') {
      try {
        // childList only: our own style writes (attributes) never re-trigger.
        new MutationObserver(placeAboveNeighbours).observe(mount, { childList: true, subtree: true });
      } catch (e) { /* unobservable mount — measured on every show instead */ }
    }
    window.addEventListener('resize', placeAboveNeighbours);
  }

  function paintContainer() {
    if (!state.container) return;
    state.container.style.cssText = [
      'position: fixed',
      'z-index: ' + (tokens ? tokens.z.toast : 2147483646),
      'display: flex',
      'gap: ' + config.gap + 'px',
      'pointer-events: none',
      'box-sizing: border-box',
      'width: 392px',
      'max-width: 100vw',
      'padding: 16px',
      'transition: ' + motion().t('bottom', 'base', 'standard'),
      // Scope layout/style invalidation so adding/removing toasts does not
      // invalidate the rest of the document. paint is omitted because per-toast
      // box-shadows extend beyond the flex box and must render freely.
      'contain: layout style'
    ].join(';');
    updatePosition();
  }

  function isTop() {
    return config.position.indexOf('top') === 0;
  }

  // slideOffset returns the off-screen offset for enter/leave: a short rise
  // from (or drop toward) the configured edge.
  function slideOffset() {
    return 'translateY(' + (isTop() ? '-12px' : '12px') + ') scale(0.98)';
  }

  function updatePosition() {
    if (!state.container) return;

    var pos = config.position.split('-');
    var vertical = pos[0]; // top or bottom
    var horizontal = pos[1]; // left or right

    state.container.style.top = 'auto';
    state.container.style.bottom = 'auto';
    state.container.style.left = 'auto';
    state.container.style.right = 'auto';

    // DOM order is oldest first, so the newest toast sits nearest the corner:
    // last at the bottom for bottom corners, first at the top for top ones.
    if (vertical === 'top') {
      state.container.style.top = '0';
      state.container.style.flexDirection = 'column-reverse';
    } else {
      state.container.style.bottom = '0';
      state.container.style.flexDirection = 'column';
      if (state.container.parentNode) placeAboveNeighbours();
    }

    if (horizontal === 'left') {
      state.container.style.left = '0';
      state.container.style.alignItems = 'flex-start';
    } else {
      state.container.style.right = '0';
      state.container.style.alignItems = 'flex-end';
    }
  }

  // appendRichText renders text with an inline swatch before every hex colour
  // ('#7c3aed' reads as a colour, not a string). Built from text nodes only:
  // toast text can come from the agent or the page and is never parsed as HTML.
  function appendRichText(el, text) {
    var s = String(text);
    var re = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g;
    var last = 0;
    var m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) el.appendChild(document.createTextNode(s.slice(last, m.index)));
      var chip = document.createElement('span');
      chip.setAttribute('data-agnt-swatch', m[0]);
      chip.style.cssText = [
        'display: inline-flex', 'align-items: center', 'gap: 4px',
        'font-family: ' + MONO, 'font-size: 0.92em', 'white-space: nowrap'
      ].join(';');
      var sw = document.createElement('span');
      sw.setAttribute('aria-hidden', 'true');
      sw.style.cssText = [
        'display: inline-block', 'width: 12px', 'height: 12px', 'border-radius: 3px',
        'background: ' + m[0], 'box-shadow: inset 0 0 0 1px rgba(127, 127, 127, 0.45)',
        'flex-shrink: 0'
      ].join(';');
      chip.appendChild(sw);
      chip.appendChild(document.createTextNode(m[0]));
      el.appendChild(chip);
      last = m.index + m[0].length;
    }
    if (last < s.length) el.appendChild(document.createTextNode(s.slice(last)));
  }

  // Secret-entry mode: masked password field whose value is sent via the
  // dedicated 'secret_submit' WS message — NEVER via panel_message or any
  // other telemetry path. The interaction tracker skips devtool elements
  // and password inputs, so keystrokes/values are not captured either.
  function buildSecretForm(options, content, parts) {
    var form = document.createElement('form');
    form.style.cssText = 'display:flex;gap:6px;margin-top:10px;';

    var secretInput = document.createElement('input');
    secretInput.type = 'password';
    secretInput.autocomplete = 'off';
    secretInput.placeholder = options.name;
    secretInput.setAttribute('aria-label', 'Secret value for ' + options.name);

    var submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.textContent = 'Save';

    form.appendChild(secretInput);
    form.appendChild(submitBtn);

    // Inline status line: the ONLY place a submission's real outcome is
    // shown. A prior version dismissed the toast (and claimed "saved") the
    // instant WebSocket.send() returned true — the daemon's actual
    // secret_ack (ws_messages.go) had no listener, so a rejected or
    // never-persisted secret was reported to the visitor as a success.
    var statusEl = document.createElement('div');
    statusEl.setAttribute('role', 'status');

    parts.secretInput = secretInput;
    parts.submitBtn = submitBtn;
    parts.statusEl = statusEl;

    form.onsubmit = function(ev) {
      ev.preventDefault();
      var v = secretInput.value;
      if (!v) return;
      var core = window.__devtool_core;
      var sent = core && core.send && core.send('secret_submit', { name: options.name, value: v });
      secretInput.value = '';

      if (!sent) {
        statusEl.textContent = 'Not connected — try again once reconnected.';
        statusEl.setAttribute('data-tone', 'error');
        statusEl.style.color = colors().error;
        return;
      }

      submitBtn.disabled = true;
      secretInput.disabled = true;
      statusEl.textContent = 'Saving…';
      statusEl.removeAttribute('data-tone');
      statusEl.style.color = glass().textMuted;

      var settled = false;
      function finish(ok, reason) {
        if (settled) return;
        settled = true;
        submitBtn.disabled = false;
        secretInput.disabled = false;
        if (ok) {
          if (options.onSubmitted) options.onSubmitted();
        } else {
          // Left open on failure so the visitor can retry without
          // re-triggering the whole toast (Silent Failure Prohibition: a
          // rejected or unanswered secret_ack must never look like success).
          // A prompt the user closed while waiting has no status line left
          // to show it, so the failure gets a toast of its own.
          if (options.isOpen && !options.isOpen()) {
            error(options.name + ': ' + reason, 'Secret not saved');
            return;
          }
          statusEl.textContent = reason;
          statusEl.setAttribute('data-tone', 'error');
          statusEl.style.color = colors().error;
          secretInput.focus();
        }
      }

      var token = {};
      pendingSecretAcks[options.name] = {
        token: token,
        // ack.error is the server's reason (a store failure, or a
        // connection not allowed to write secrets); say it, not just "no".
        cb: function(ok, reason) {
          finish(ok, ok ? '' : (reason ? 'Not saved: ' + reason + ' — try again.' : 'Rejected — try again.'));
        }
      };
      setTimeout(function() {
        var pending = pendingSecretAcks[options.name];
        if (pending && pending.token === token) {
          delete pendingSecretAcks[options.name];
          finish(false, 'No response — try again.');
        }
      }, SECRET_ACK_TIMEOUT_MS);
    };

    content.appendChild(form);
    content.appendChild(statusEl);
  }

  // Create a toast element. Structure (tests and callers rely on it):
  //   toast > [icon well, content > [title, message, (actions), (form, status)],
  //            close button, (progress)]
  function createToastElement(options) {
    var toast = document.createElement('div');
    toast.setAttribute('data-agnt-toast', options.type || 'info');
    // Errors interrupt via role=alert; everything else is announced politely
    // by the container's aria-live region.
    if (options.type === 'error') {
      toast.setAttribute('role', 'alert');
    }

    var parts = {};

    var icon = document.createElement('div');
    icon.setAttribute('aria-hidden', 'true');
    toast.appendChild(icon);
    parts.icon = icon;

    var content = document.createElement('div');
    parts.content = content;

    var head = document.createElement('div');
    parts.head = head;
    var title = document.createElement('div');
    title.setAttribute('data-agnt-toast-title', '');
    parts.title = title;
    var count = document.createElement('span');
    count.setAttribute('data-agnt-toast-count', '');
    parts.count = count;
    head.appendChild(title);
    head.appendChild(count);
    content.appendChild(head);

    var message = document.createElement('div');
    message.setAttribute('data-agnt-toast-message', '');
    parts.message = message;
    content.appendChild(message);

    var actions = document.createElement('div');
    parts.actions = actions;
    content.appendChild(actions);

    if (options.input === 'secret' && options.name) {
      buildSecretForm(options, content, parts);
    }

    toast.appendChild(content);

    // Close button
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.innerHTML = kitIcon('x') || ICONS.close;
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.onmouseenter = function() { closeBtn.style.opacity = '1'; };
    closeBtn.onmouseleave = function() { closeBtn.style.opacity = '0.55'; };
    toast.appendChild(closeBtn);
    parts.closeBtn = closeBtn;

    if (options.showProgress !== false) {
      var progress = document.createElement('div');
      progress.setAttribute('aria-hidden', 'true');
      toast.appendChild(progress);
      parts.progress = progress;
    }

    return { element: toast, closeBtn: closeBtn, parts: parts };
  }

  // fillContent writes title/message/actions/icon for the toast's current
  // options (used at creation and on an in-place replace).
  function fillContent(t) {
    var o = t.options;
    var p = t.parts;
    t.element.setAttribute('data-agnt-toast', o.type || 'info');
    if (o.type === 'error') t.element.setAttribute('role', 'alert');
    else t.element.removeAttribute('role');
    var kitName = { success: 'checkCircle', error: 'alertCircle', warning: 'alert', info: 'info' }[o.type] || 'info';
    p.icon.innerHTML = kitIcon(kitName) || ICONS[o.type] || ICONS.info;
    p.title.textContent = '';
    if (o.title) p.title.textContent = o.title;
    p.message.textContent = '';
    if (o.message) appendRichText(p.message, o.message);
    p.count.textContent = t.count > 1 ? '×' + t.count : '';
    p.actions.textContent = '';
    var list = Array.isArray(o.actions) ? o.actions : [];
    list.forEach(function(a) {
      if (!a || !a.label) return;
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = a.label;
      b.setAttribute('data-agnt-toast-action', a.label);
      b.onclick = function(ev) {
        ev.stopPropagation();
        try {
          if (typeof a.onClick === 'function') a.onClick();
        } catch (err) {
          console.error('[DevTool] toast action failed', a.label, err);
        }
        if (a.dismiss !== false) dismiss(t.id);
      };
      p.actions.appendChild(b);
    });
  }

  // paint applies every style from the CURRENT theme and the toast's stack
  // position. Idempotent; re-run on theme change, replace and stack changes.
  function paint(t) {
    var g = glass();
    var c = colors();
    var dark = g.dark;
    var p = t.parts;
    var accent = typeColor(t.options.type);
    var compact = t.compact;
    var shown = t.visible;

    t.element.style.cssText = [
      'position: relative',
      'box-sizing: border-box',
      'display: flex',
      'align-items: ' + (compact ? 'center' : 'flex-start'),
      'gap: ' + (compact ? '10px' : '12px'),
      'width: 100%',
      'padding: ' + (compact ? '8px 12px 8px 10px' : '12px 12px 12px 12px'),
      'overflow: hidden',
      // The one floating material: glass + the dual-ring host contrast shield
      // (reads on light, dark and split hosts) + elevation 3.
      'background: ' + g.background,
      '-webkit-backdrop-filter: ' + g.blur,
      'backdrop-filter: ' + g.blur,
      'border: 1px solid ' + c.shieldInner,
      'border-radius: ' + (compact ? tokens.radius.md : tokens.radius.lg),
      'box-shadow: 0 0 0 1px ' + c.shieldOuter + ', ' + g.shadow,
      'font-family: ' + FONT,
      'font-size: ' + tokens.type.body.size + 'px',
      'color: ' + g.text,
      'color-scheme: ' + (dark ? 'dark' : 'light'),
      'pointer-events: auto',
      'opacity: ' + (shown ? (compact ? '0.82' : '1') : '0'),
      'transform: ' + (shown ? (compact ? 'scale(0.97)' : 'none') : slideOffset()),
      'transform-origin: ' + (isTop() ? 'top' : 'bottom') + ' center',
      'transition: ' + (shown ? enterT('opacity, transform, padding') : motion().t('opacity, transform', 'fast', 'exit')),
      // Each toast is short-lived; contain keeps per-toast relayouts scoped and
      // will-change promotes it for the enter/leave transition. Bounded by
      // maxVisible.
      'contain: layout style',
      'will-change: transform, opacity'
    ].join(';');

    var well = compact ? 22 : 30;
    p.icon.style.cssText = [
      'flex-shrink: 0',
      'display: flex', 'align-items: center', 'justify-content: center',
      'width: ' + well + 'px', 'height: ' + well + 'px',
      'border-radius: 50%',
      'background: ' + tint(accent, dark ? 0.18 : 0.14),
      'color: ' + accent
    ].join(';');
    var svg = p.icon.firstChild;
    if (svg && svg.style) {
      svg.style.width = (compact ? 14 : 18) + 'px';
      svg.style.height = (compact ? 14 : 18) + 'px';
    }

    p.content.style.cssText = 'flex: 1; min-width: 0;' + (compact ? '' : ' padding-top: 1px;');
    p.head.style.cssText = 'display: flex; align-items: baseline; gap: 8px; min-width: 0;';
    var hasTitle = !!t.options.title;
    var titleRole = tokens.type[compact ? 'bodyStrong' : 'title'];
    p.title.style.cssText = [
      'font-weight: ' + titleRole.weight,
      'font-size: ' + titleRole.size + 'px',
      'line-height: ' + titleRole.line + 'px',
      'letter-spacing: -0.01em',
      'color: ' + c.textStrong,
      'min-width: 0',
      'overflow: hidden',
      'text-overflow: ellipsis',
      'white-space: ' + (compact ? 'nowrap' : 'normal'),
      'display: ' + (hasTitle ? 'block' : 'none')
    ].join(';');
    // A compact row with no title shows its message's first line instead.
    if (compact && !hasTitle && t.options.message) {
      p.title.style.display = 'block';
      p.title.textContent = String(t.options.message);
    } else if (hasTitle) {
      p.title.textContent = t.options.title;
    } else {
      p.title.textContent = '';
    }
    p.count.style.cssText = [
      'flex-shrink: 0',
      'font-size: ' + tokens.type.micro.size + 'px', 'font-weight: ' + tokens.type.micro.weight,
      'font-variant-numeric: ' + tokens.font.numeric,
      'padding: 1px 7px', 'border-radius: 999px',
      'background: ' + tint(accent, dark ? 0.2 : 0.14),
      'color: ' + accent,
      'display: ' + (t.count > 1 ? 'inline-block' : 'none')
    ].join(';');
    p.message.style.cssText = [
      'margin-top: ' + (hasTitle ? '2px' : '0'),
      'font-size: ' + tokens.type.body.size + 'px',
      'line-height: ' + tokens.type.body.line + 'px',
      'color: ' + (hasTitle ? messageColor() : g.text),
      'overflow-wrap: anywhere',
      'display: ' + (compact || !t.options.message ? 'none' : 'block')
    ].join(';');
    p.actions.style.cssText = [
      'display: ' + (compact || !p.actions.firstChild ? 'none' : 'flex'),
      'gap: 6px', 'margin-top: 10px', 'flex-wrap: wrap'
    ].join(';');
    for (var b = p.actions.firstChild; b; b = b.nextSibling) {
      // Same anatomy as the kit's secondary button (control type, 28px).
      b.style.cssText = [
        'font-family: ' + FONT,
        'font-size: ' + tokens.type.control.size + 'px',
        'font-weight: ' + tokens.type.control.weight,
        'line-height: ' + tokens.type.control.line + 'px',
        'height: ' + tokens.control.md + 'px',
        'padding: 0 12px',
        'border-radius: ' + tokens.radius.sm,
        'border: 1px solid ' + c.border,
        'background: ' + c.chipBg,
        'color: ' + c.text,
        'cursor: pointer'
      ].join(';');
    }

    if (p.secretInput) {
      p.secretInput.style.cssText = [
        'flex:1', 'min-width:0', 'padding:7px 9px',
        'border:1px solid ' + g.border,
        'border-radius:' + tokens.radius.sm, 'font-size:' + tokens.type.body.size + 'px',
        'background:' + c.surfaceInset,
        'color:' + g.text
      ].join(';');
      // Filled primary: primarySolid under onPrimary in BOTH schemes (the old
      // dark-scheme pastel indigo under white text was ~3:1).
      p.submitBtn.style.cssText = [
        'height:' + tokens.control.md + 'px', 'padding:0 14px', 'border:none', 'border-radius:' + tokens.radius.sm,
        'background:' + c.primarySolid, 'color:' + c.onPrimary,
        'font-size:' + tokens.type.control.size + 'px', 'font-weight:600', 'cursor:pointer'
      ].join(';');
      var tone = p.statusEl.getAttribute('data-tone');
      p.statusEl.style.cssText = [
        'font-size:' + tokens.type.meta.size + 'px', 'margin-top:6px', 'min-height:16px',
        'color:' + (tone === 'error' ? c.dangerFg : g.textMuted)
      ].join(';');
    }

    p.closeBtn.style.cssText = [
      'flex-shrink: 0',
      'display: flex', 'align-items: center', 'justify-content: center',
      'width: ' + tokens.control.sm + 'px', 'height: ' + tokens.control.sm + 'px',
      'margin: ' + (compact ? '0' : '-2px -2px 0 0'),
      'background: none',
      'border: none',
      'border-radius: 6px',
      'padding: 4px',
      'cursor: pointer',
      'color: ' + g.textMuted,
      'opacity: 0.55',
      'transition: ' + motion().t('opacity', 'fast', 'standard')
    ].join(';');

    if (p.progress) {
      p.progress.style.position = 'absolute';
      p.progress.style.left = '0';
      p.progress.style.bottom = '0';
      p.progress.style.height = '2px';
      p.progress.style.background = accent;
      p.progress.style.opacity = compact ? '0' : '0.6';
    }
  }

  // startProgress restarts the countdown bar for `duration` ms.
  function startProgress(t, duration) {
    var bar = t.parts.progress;
    if (!bar) return;
    if (!(duration > 0)) { bar.style.width = '0'; return; }
    bar.style.transition = 'none';
    bar.style.width = '100%';
    requestAnimationFrame(function() {
      bar.style.transition = 'width ' + duration + 'ms linear';
      bar.style.width = '0%';
    });
  }

  // layout marks the newest toast (and every secret prompt) full-size and folds
  // the rest, unless the pointer is over the stack.
  function layout() {
    var n = state.toasts.length;
    var anyPrompt = false;
    for (var i = 0; i < n; i++) if (state.toasts[i].secretPrompt) anyPrompt = true;
    for (var j = 0; j < n; j++) {
      var t = state.toasts[j];
      var compact = !(state.expanded || anyPrompt || t.secretPrompt || j === n - 1);
      t.element.setAttribute('data-agnt-stack', compact ? 'back' : 'front');
      if (t.compact !== compact || t.painted !== true) {
        t.compact = compact;
        t.painted = true;
        paint(t);
      }
    }
  }

  function setExpanded(v) {
    if (state.collapseTimer) {
      clearTimeout(state.collapseTimer);
      state.collapseTimer = null;
    }
    if (state.expanded === v) return;
    state.expanded = v;
    layout();
  }

  function armTimer(t, ms) {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    if (ms > 0) {
      t.timer = setTimeout(function() { dismiss(t.id); }, ms);
    }
  }

  function resolveDuration(options) {
    if (options.duration) return options.duration;
    var floor = MIN_DURATION[options.type] || 0;
    return Math.max(config.duration, floor);
  }

  // keyOf: explicit key, else a caller-given (non-generic) title for
  // non-error toasts. Secret prompts are never keyed.
  function keyOf(options) {
    if (options.input === 'secret') return null;
    if (options.key) return String(options.key);
    if (options.type === 'error') return null;
    if (options.title && options.title !== 'Error' && options.title !== 'Warning') {
      return 'title:' + options.title;
    }
    return null;
  }

  function sigOf(options) {
    return (options.type || 'info') + '\u0000' + (options.title || '') + '\u0000' + (options.message || '');
  }

  function findLive(pred) {
    for (var i = state.toasts.length - 1; i >= 0; i--) {
      if (pred(state.toasts[i])) return state.toasts[i];
    }
    return null;
  }

  // replaceInPlace updates live toast `t` with new options and moves it to the
  // front of the stack.
  function replaceInPlace(t, options, duration) {
    var sig = sigOf(options);
    t.count = sig === t.sig ? t.count + 1 : 1;
    t.sig = sig;
    t.options = options;
    t.duration = duration;
    fillContent(t);
    var idx = state.toasts.indexOf(t);
    if (idx !== -1 && idx !== state.toasts.length - 1) {
      state.toasts.splice(idx, 1);
      state.toasts.push(t);
      state.container.appendChild(t.element);
    }
    t.painted = false;
    layout();
    startProgress(t, duration);
    armTimer(t, duration);
    // A brief lift so the change registers on screen.
    var m = motion();
    if (!m.reduce && t.element.animate) {
      try {
        t.element.animate([{ transform: 'scale(1.025)' }, { transform: 'none' }], { duration: m.dur.slow, easing: m.ease.emphasized });
      } catch (e) { /* WAAPI unavailable — no pulse */ }
    }
    return t.id;
  }

  // Show a toast. show(options) | show(message) | show(message, options).
  function show(options, extra) {
    init();

    if (typeof options === 'string') {
      var o = { message: options };
      if (extra && typeof extra === 'object') {
        for (var k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
        }
      }
      options = o;
    }
    options = options || {};
    if (!options.type) options.type = 'info';

    var isPrompt = options.input === 'secret' && !!options.name;
    var duration = resolveDuration(options);

    if (!isPrompt) {
      var key = keyOf(options);
      var sig = sigOf(options);
      var existing = findLive(function(t) {
        if (t.secretPrompt) return false;
        if (key && t.key === key) return true;
        return t.sig === sig;
      });
      if (existing) {
        existing.key = key || existing.key;
        return replaceInPlace(existing, options, duration);
      }
    }

    var id = state.nextId++;

    // Secret-entry toasts persist until submitted or dismissed. onSubmitted
    // fires only once the daemon's secret_ack confirms the value was
    // actually stored (the form's own status line handles the in-place
    // failure/retry case, so this toast just closes out on success).
    if (isPrompt) {
      duration = 0;
      options.showProgress = false;
      // isOpen tells the form whether its toast is still showing (dismissed
      // toasts leave state at once but stay in the DOM through the fade-out).
      options.isOpen = function() {
        for (var i = 0; i < state.toasts.length; i++) {
          if (state.toasts[i].id === id) return true;
        }
        return false;
      };
      options.onSubmitted = function() {
        dismiss(id);
        info(options.name + ' saved to the agnt store (value never shared with your AI)', 'Secret received');
      };
    }

    // Remove excess toasts, oldest first — but never an open secret prompt:
    // it persists until the user submits or dismisses it, and evicting it
    // would throw away what they are typing. Prompts alone may exceed the cap.
    var evictAt = 0;
    while (state.toasts.length >= config.maxVisible && evictAt < state.toasts.length) {
      if (state.toasts[evictAt].secretPrompt) {
        evictAt++;
      } else {
        dismiss(state.toasts[evictAt].id);
      }
    }

    var toastData = createToastElement(options);
    var toastObj = {
      id: id,
      key: isPrompt ? null : keyOf(options),
      sig: sigOf(options),
      count: 1,
      options: options,
      duration: duration,
      element: toastData.element,
      parts: toastData.parts,
      timer: null,
      visible: false,
      compact: false,
      painted: false,
      secretPrompt: options.input === 'secret' && !!options.name
    };
    fillContent(toastObj);

    toastData.closeBtn.onclick = function() {
      dismiss(id);
    };

    state.toasts.push(toastObj);
    state.container.appendChild(toastData.element);
    placeAboveNeighbours();
    layout();

    // Animate in
    requestAnimationFrame(function() {
      if (state.toasts.indexOf(toastObj) === -1) return; // dismissed already
      toastObj.visible = true;
      paint(toastObj);
    });
    startProgress(toastObj, duration);
    armTimer(toastObj, duration);

    // Hover: hold the timer and unfold the stack.
    toastData.element.onmouseenter = function() {
      if (toastObj.timer) {
        clearTimeout(toastObj.timer);
        toastObj.timer = null;
      }
      setExpanded(true);
    };

    // Keyboard focus holds the timer too: a toast must not vanish while a
    // keyboard user is on its action.
    toastData.element.addEventListener('focusin', function() {
      if (toastObj.timer) {
        clearTimeout(toastObj.timer);
        toastObj.timer = null;
      }
      toastObj.focusHeld = true;
    });
    toastData.element.addEventListener('focusout', function(e) {
      if (e.relatedTarget && toastData.element.contains(e.relatedTarget)) return;
      toastObj.focusHeld = false;
      if (toastObj.duration > 0 && !toastObj.timer && state.toasts.indexOf(toastObj) !== -1) {
        armTimer(toastObj, 1000);
      }
    });

    toastData.element.onmouseleave = function() {
      if (toastObj.duration > 0 && !toastObj.timer && !toastObj.focusHeld && state.toasts.indexOf(toastObj) !== -1) {
        armTimer(toastObj, 1000); // Short delay after hover
      }
      if (state.collapseTimer) clearTimeout(state.collapseTimer);
      state.collapseTimer = setTimeout(function() {
        state.collapseTimer = null;
        setExpanded(false);
      }, 160);
    };

    return id;
  }

  // Dismiss a toast
  function dismiss(id) {
    var index = -1;
    for (var i = 0; i < state.toasts.length; i++) {
      if (state.toasts[i].id === id) {
        index = i;
        break;
      }
    }

    if (index === -1) return;

    var toastObj = state.toasts[index];

    if (toastObj.timer) {
      clearTimeout(toastObj.timer);
      toastObj.timer = null;
    }

    // Animate out
    toastObj.visible = false;
    toastObj.element.style.opacity = '0';
    toastObj.element.style.transform = slideOffset();
    toastObj.element.style.pointerEvents = 'none';

    setTimeout(function() {
      if (toastObj.element.parentNode) {
        toastObj.element.parentNode.removeChild(toastObj.element);
      }
    }, 300);

    state.toasts.splice(index, 1);
    if (!state.toasts.length) state.expanded = false;
    layout();
  }

  // Dismiss all toasts
  function dismissAll() {
    var ids = state.toasts.map(function(t) { return t.id; });
    ids.forEach(dismiss);
  }

  // Configure toast system
  function configure(options) {
    if (options.duration !== undefined) config.duration = options.duration;
    if (options.position !== undefined) {
      config.position = options.position;
      updatePosition();
    }
    if (options.maxVisible !== undefined) config.maxVisible = options.maxVisible;
  }

  // Re-paint every live toast in the new scheme.
  function repaintAll() {
    for (var i = 0; i < state.toasts.length; i++) {
      state.toasts[i].painted = false;
    }
    layout();
  }
  document.addEventListener('devtool:theme-change', repaintAll);

  // Convenience methods. The optional third argument takes extra options
  // (key, duration, actions) without changing the two-argument contract.
  function merge(base, extra) {
    if (extra && typeof extra === 'object') {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k) && base[k] === undefined) base[k] = extra[k];
      }
    }
    return base;
  }

  function success(message, title, extra) {
    return show(merge({ type: 'success', message: message, title: title }, extra));
  }

  function error(message, title, extra) {
    return show(merge({ type: 'error', message: message, title: title || 'Error' }, extra));
  }

  function warning(message, title, extra) {
    return show(merge({ type: 'warning', message: message, title: title || 'Warning' }, extra));
  }

  function info(message, title, extra) {
    return show(merge({ type: 'info', message: message, title: title }, extra));
  }

  // Listen for toast messages from WebSocket (via core message handlers)
  function handleMessage(message) {
    if (message.type === 'toast') {
      var payload = message.payload || message;
      show({
        type: payload.type || 'info',
        title: payload.title,
        message: payload.message,
        duration: payload.duration,
        key: payload.key,
        input: payload.input,
        name: payload.name
      });
      return;
    }
    // The daemon's reply to 'secret_submit' (ws_messages.go: {type:
    // 'secret_ack', name, ok, error?}). Resolves the in-flight submission for that
    // name registered by buildSecretForm's form handler above.
    if (message.type === 'secret_ack') {
      var pending = pendingSecretAcks[message.name];
      if (pending) {
        delete pendingSecretAcks[message.name];
        pending.cb(message.ok === true, typeof message.error === 'string' ? message.error : '');
      }
    }
  }

  // Register message handler if core is available
  if (window.__devtool_core && window.__devtool_core.onMessage) {
    window.__devtool_core.onMessage(handleMessage);
  }

  // Export
  window.__devtool_toast = {
    show: show,
    dismiss: dismiss,
    dismissGroup: function(group) {
      state.toasts.slice().forEach(function(t) {
        if (group && t.options.group === group && !t.secretPrompt) dismiss(t.id);
      });
    },
    dismissAll: dismissAll,
    configure: configure,
    success: success,
    error: error,
    warning: warning,
    info: info
  };
})();
