// The Message tab and its tools menu.
window.__devtool_part('indicator/compose', [
  'indicator/header-menus', 'indicator/capture', 'indicator/modes', 'indicator/audit-menu',
  'indicator/send', 'indicator/inspect-mode'
], function(
  headerMenus, capture, modes, auditMenu, send, inspectMode
) {
  'use strict';

	var frameContext = window.__devtool_context;
  var I = window.__devtool_indicator_internal;
  var TOKENS = I.TOKENS;
  var STYLES = I.STYLES;
  var ICONS = I.ICONS;
  var INSPECT_SHORTCUT_LABEL = (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '\u2325\u21e7I' : 'Alt+Shift+I');
  var van = I.van;
  var mountRoot = I.mountRoot;
  var getInMount = I.getInMount;
  var state = I.state;
  var store = I.store;
  var targetWindow = I.targetWindow;
  var AttachmentAreaComponent = I.AttachmentAreaComponent;
  var thread = I.thread;

  function draftTemplateSetting(text) {
    var textarea = getInMount('__devtool-message');
    textarea.value = textarea.value ? textarea.value + '\n\n' + text : text;
    textarea.oninput();
    textarea.focus();
  }

  function renderComposeTab(container) {
    // Compose area (exact copy of original)
    var compose = document.createElement('div');
    compose.className = '__devtool-compose';
    container.style.padding = '12px';

    // Message card (groups message + attachments - Gestalt: Common Region)
    var card = document.createElement('div');
    card.id = '__devtool-card';
    card.style.cssText = STYLES.messageCard;

    // Scope: the page the message will be about (frozen on the sent bubble).
    var scope = document.createElement('div');
    scope.className = '__devtool-scope';
    scope.title = 'Your AI gets this page with your message';
    var scopePath = '';
    scopePath = thread.pagePath();
    scope.appendChild(document.createTextNode('This page'));
    var scopeCode = document.createElement('span');
    scopeCode.className = '__devtool-scope-path';
    scopeCode.textContent = scopePath;
    scope.appendChild(scopeCode);
    scope.hidden = !scopePath;
    card.appendChild(scope);

    var textarea = document.createElement('textarea');
    textarea.id = '__devtool-message';
    textarea.style.cssText = STYLES.textarea;
    textarea.placeholder = 'Tell your AI what\u2019s wrong on this page\u2026';
    textarea.value = store.message.val;
    textarea.onfocus = function() {
      card.style.cssText = STYLES.messageCard + ';' + STYLES.messageCardFocused;
    };
    textarea.onblur = function() {
      card.style.cssText = STYLES.messageCard;
    };
    // Off-screen measurement element mirrors the textarea so we can read
    // content height without triggering synchronous layout on the live
    // textarea. We defer both the measurement read AND the subsequent
    // style.height write into a single rAF callback, so no read follows a
    // write on the same element within the same frame.
    var measureEl = null;
    var textareaRafId = 0;
    var textareaLastHeight = 0;

    function getMeasureEl() {
      if (measureEl) return measureEl;
      // One per mount: the element from a previous compose render (mounted
      // in the mount root, so clearing the tab content left it) is retired.
      var staleMeasure = getInMount('__devtool-message-measure');
      if (staleMeasure && staleMeasure.parentNode) staleMeasure.parentNode.removeChild(staleMeasure);
      measureEl = document.createElement('div');
      measureEl.id = '__devtool-message-measure';
      // Position off-screen but still laid out so offsetHeight is accurate.
      // visibility:hidden keeps it invisible without opting out of layout.
      measureEl.style.cssText = [
        'position: absolute',
        'left: -9999px',
        'top: 0',
        'visibility: hidden',
        'white-space: pre-wrap',
        'word-wrap: break-word',
        'box-sizing: border-box',
        'pointer-events: none'
      ].join(';');
      // Mirror font + sizing properties once on creation. textarea styles
      // are static (from STYLES.textarea) so we do not need to re-read.
      var cs = window.getComputedStyle(textarea);
      measureEl.style.width = cs.width;
      measureEl.style.fontFamily = cs.fontFamily;
      measureEl.style.fontSize = cs.fontSize;
      measureEl.style.fontWeight = cs.fontWeight;
      measureEl.style.lineHeight = cs.lineHeight;
      measureEl.style.padding = cs.padding;
      measureEl.style.border = cs.border;
      measureEl.style.letterSpacing = cs.letterSpacing;
      // Mount measurement element inside the shadow root when possible so
      // it inherits the same font resolution as the textarea it measures.
      // getComputedStyle values (fontFamily/fontSize) are absolute strings
      // so shadow vs body placement is measurement-equivalent, but keeping
      // all devtool DOM nodes inside the same root keeps cleanup simple.
      mountRoot().appendChild(measureEl);
      return measureEl;
    }

    function scheduleTextareaResize() {
      if (textareaRafId) return;
      textareaRafId = requestAnimationFrame(function() {
        textareaRafId = 0;
        var m = getMeasureEl();
        // Use a trailing space so a pure-newline last line still contributes
        // a measurable row (textContent collapses trailing whitespace runs).
        m.textContent = textarea.value + ' ';
        // Read measurement element's height (safe — no pending write on it)
        var measured = m.offsetHeight;
        var newHeight = Math.min(Math.max(measured, 48), 160);
        if (newHeight === textareaLastHeight) return;

        textarea.style.height = newHeight + 'px';
        textareaLastHeight = newHeight;
      });
    }

    // Auto-expand textarea based on content (rAF-batched, no layout thrash)
    textarea.oninput = function() {
      store.message.val = textarea.value;
      scheduleTextareaResize();
    };
    // Ctrl+Enter to send
    textarea.onkeydown = function(e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        send.handleSend();
      }
    };
    if (window.__devtool_provenance) {
      van.add(card, function() {
        var hints = document.createElement('div');
        for (var att of store.attachments.val) {
          var row = window.__devtool_provenance.hintRow(att.data && att.data.markup, draftTemplateSetting, I);
          if (row) { hints.appendChild(row); break; }
        }
        return hints;
      });
    }
    card.appendChild(textarea);

    // Attachment chips container - REACTIVE with VanJS
    // This automatically updates when store.attachments changes
    van.add(card, AttachmentAreaComponent());

    // Composer bar, inside the card: capture actions on the left (what you
    // attach), Send on the right (what you do with it). Everything else is
    // one click away under Tools.
    var bar = document.createElement('div');
    bar.className = '__devtool-compose-bar';

    var elementBtn = createToolBtn('Element', ICONS.element, capture.startElementMode);
    elementBtn.title = 'Pick an element on the page to attach';
    var screenshotBtn = createToolBtn('Screenshot', ICONS.screenshot, capture.startScreenshotMode);
    screenshotBtn.title = 'Capture an area of the page';
    var sketchBtn = createToolBtn('Sketch', ICONS.sketch, modes.openSketch);
    sketchBtn.title = 'Draw on the page';
    [elementBtn, screenshotBtn, sketchBtn].forEach(function(b) {
      b.style.width = 'auto'; // inline pills in the bar, not menu rows
      b.style.padding = '5px 7px';
      bar.appendChild(b);
    });
    // Inspect sits in the bar, not only under Tools: it is the way into
    // editing the page. Its own class keeps scripted "click the Inspect
    // tool" callers (which look under Tools) unambiguous.
    var quickInspect = createToolBtn('Inspect', ICONS.inspect, modes.startInspectMode);
    quickInspect.className = '__devtool-inspect-btn';
    quickInspect.style.width = 'auto';
    quickInspect.style.padding = '5px 7px';
    quickInspect.title = 'Inspect: pick an element and edit its styles, size and position on the page (' + INSPECT_SHORTCUT_LABEL + ')';
    quickInspect.setAttribute('aria-keyshortcuts', 'Alt+Shift+I');
    quickInspect.onmouseleave = function() { inspectMode.updateInspectBtnState(); };
    state.inspectQuickBtn = quickInspect;
    bar.appendChild(quickInspect);
    bar.appendChild(createToolsMenu());

    var spacer = document.createElement('span');
    spacer.className = '__devtool-compose-spacer';
    bar.appendChild(spacer);

    var sendHint = document.createElement('span');
    sendHint.className = '__devtool-send-hint';
    if (window.__devtoolKit) sendHint.appendChild(window.__devtoolKit.kbd('Mod+Enter'));
    else sendHint.textContent = (/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl') + '↵';
    sendHint.setAttribute('aria-hidden', 'true');
    bar.appendChild(sendHint);

    var sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = '__devtool-send';
    sendBtn.style.cssText = STYLES.sendBtn;
    sendBtn.innerHTML = ICONS.send + ' Send';
    sendBtn.title = 'Send message (Ctrl+Enter)';
    sendBtn.onclick = send.handleSend;
    sendBtn.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
    bar.appendChild(sendBtn);
    card.appendChild(bar);
    // Send reads as unavailable while there is nothing to send. aria-disabled,
    // not disabled: a click still reaches handleSend, which ignores it.
    van.derive(function() {
      var empty = !String(store.message.val || '').trim() && !(store.attachments.val || []).length;
      sendBtn.setAttribute('aria-disabled', empty ? 'true' : 'false');
    });
    sendBtn.setAttribute('aria-disabled', String(!String(store.message.val || '').trim() && !(store.attachments.val || []).length));

    thread.mount(compose);
    compose.appendChild(card);
    container.appendChild(compose);
    // Focus the composer when the panel opens on it, so typing just works.
    if (state.isExpanded) {
      requestAnimationFrame(function() {
        if (state.isExpanded && state.activeTab === 'compose' && textarea.isConnected) {
          try { textarea.focus({ preventScroll: true }); } catch (e) { /* best effort */ }
        }
      });
    }
  }

  // Opens the Tools menu in the top layer, above its button. The menu is taller
  // than the composer, and the tab content it sits in clips whatever rises above
  // its top edge, where no scrolling can reach. Without the Popover API the menu
  // keeps its place in the composer.
  function liftToolsMenu(menu, btn) {
    if (!menu.showPopover) return;
    menu.popover = 'manual'; // agnt's own handlers close it, through `hidden`
    try { menu.hidePopover(); menu.showPopover(); } catch (e) { menu.removeAttribute('popover'); return; }
    menu.style.cssText = 'position: fixed; margin: 0; inset: auto; overflow: auto; max-height: calc(100vh - 16px);';
    // Rects are screen pixels; left and top are pixels inside any CSS zoom.
    var zoom = menu.currentCSSZoom || 1;
    var r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - m.width - 8)) / zoom + 'px';
    menu.style.top = Math.max(8, r.top - m.height - 6) / zoom + 'px';
    window.addEventListener('resize', function() { headerMenus.setHeaderMenu(menu, btn, false); }, { once: true });
  }

  // Tools menu in the composer bar: the modes and actions that are not
  // attachments. Every entry is still a .__devtool-tool-btn with its plain
  // label, so scripted callers that click a tool by name keep working.
  function createToolsMenu() {
    var wrap = document.createElement('div');
    wrap.className = '__devtool-hmenu __devtool-tools';
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-icon-btn __devtool-tools-btn';
    btn.innerHTML = ICONS.actions + '<span>Tools</span>' + ICONS.chevronDown;
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    btn.title = 'Tools: design, design board, design on this page, inspect, page structure, responsive, audit, reload';
    btn.style.padding = '0 6px';
    btn.style.gap = '2px';
    var menu = document.createElement('div');
    menu.className = '__devtool-hmenu-pop __devtool-tools-menu';
    menu.hidden = true;
    btn.onclick = function(e) {
      e.stopPropagation();
      headerMenus.setHeaderMenu(menu, btn, menu.hidden);
      if (!menu.hidden) liftToolsMenu(menu, btn);
    };

    var designBtn = createToolBtn('Design', ICONS.design, modes.startDesignMode);
    designBtn.title = 'Design mode — ask your AI for variants of an element';
    var boardBtn = createToolBtn('Design board', ICONS.board, modes.startDesignBoard);
    boardBtn.title = 'Design board — lay out a page yourself, as a wireframe or in hi-fi';
    var onPageBtn = createToolBtn('Design on this page', ICONS.board, modes.startDesignOnPage);
    onPageBtn.title = 'Design on this page — draw a new page or a component in its place, at its real width';
    state.inspectBtn = createToolBtn('Inspect', ICONS.inspect, modes.startInspectMode);
    state.inspectBtn.title = 'Live style editor — inspect and edit CSS (' + INSPECT_SHORTCUT_LABEL + ')';
    state.inspectBtn.setAttribute('aria-keyshortcuts', 'Alt+Shift+I');

    var structureBtn = createToolBtn('Page structure', ICONS.structure, modes.openPageStructure);
    structureBtn.title = 'Page structure — the page as nested boxes: positioning, containing blocks, stacking contexts, overlaps';
    var responsiveBtn = createToolBtn('Responsive', ICONS.responsive, modes.startResponsiveMode);
    responsiveBtn.title = 'Responsive mode — live iframe at controllable width';
    var refreshBtn = createToolBtn('Refresh', ICONS.refresh, refreshContent);
    refreshBtn.title = 'Reload the app (content frame) without dropping the agnt connection';
    // Inline active-state colors (updateInspectBtnState) must survive hover-out.
    state.inspectBtn.onmouseleave = function() {
      var sw = targetWindow();
      var active = sw.__devtool_style_editor && sw.__devtool_style_editor.isOpen();
      if (!active) {
        state.inspectBtn.style.background = 'transparent';
        state.inspectBtn.style.borderColor = 'transparent';
        state.inspectBtn.style.color = TOKENS.colors.textMuted;
      }
    };
    var libraryBtn = createToolBtn('Design library', ICONS.inspect, function() {
      if (window.__devtool_design_library_panel) window.__devtool_design_library_panel.open();
    });
    libraryBtn.title = 'Design library — the fonts, colors, spacing and components your app really uses';
    [designBtn, boardBtn, onPageBtn, state.inspectBtn, structureBtn, responsiveBtn, libraryBtn, refreshBtn].forEach(function(b) {
      b.style.borderColor = 'transparent';
      b.addEventListener('click', function() { headerMenus.setHeaderMenu(menu, btn, false); });
      menu.appendChild(b);
    });
    // Audit opens its own popover anchored to its button, so the Tools menu
    // stays open behind it.
    var audit = auditMenu.createActionsDropdown();
    audit.className = '__devtool-dropdown';
    menu.insertBefore(audit, refreshBtn);
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    return wrap;
  }

  function createToolBtn(label, icon, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__devtool-tool-btn';
    btn.style.cssText = STYLES.toolBtn;
    btn.style.borderColor = 'transparent';
    btn.innerHTML = icon + ' ' + label;
    btn.onclick = onClick;
    btn.onmouseenter = function() {
      btn.style.background = 'color-mix(in srgb, ' + TOKENS.colors.text + ' 8%, transparent)';
      btn.style.color = TOKENS.colors.text;
    };
    btn.onmouseleave = function() {
      btn.style.background = 'transparent';
      btn.style.borderColor = 'transparent';
      btn.style.color = TOKENS.colors.textMuted;
    };
    return btn;
  }

  // refreshContent reloads the app the developer is looking at (the content
  // frame) without tearing down the chrome shell that hosts the indicator,
  // panel, and control WebSocket — so the agnt connection survives the reload.
  // In the shell this delegates to __devtool_reload_content (frames.js); in an
  // unwrapped/standalone page there is no separate shell, so we reload self.
  function refreshContent() {
    try {
		if (frameContext.isChrome()) {
			frameContext.reloadContent();
        return;
      }
      var w = targetWindow();
      if (w && w.location) { w.location.reload(); }
    } catch (e) { /* best-effort — a failed refresh must not break the toolbar */ }
  }

  return {
    renderComposeTab: renderComposeTab
  };
});
