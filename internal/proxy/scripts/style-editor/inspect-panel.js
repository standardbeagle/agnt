// The Inspect panel: building, opening, filling and closing it.
window.__devtool_style_editor_part('inspect-panel', [
  'theme', 'state', 'stylesheets', 'kit', 'panel-place', 'change-ledger', 'page-selection', 'edit-scope',
  'rule-target', 'css-variables', 'box-model', 'rule-edits', 'rule-edit-checks', 'rule-edit-panel',
  'undo-history', 'design-state', 'style-rows', 'react-props', 'source-rows', 'attachments',
  'panel-tools', 'frame-owner', 'editor'
], function(
  theme, state, stylesheets, kit, panelPlace, changeLedger, pageSelection, editScope, ruleTarget,
  cssVariables, boxModel, ruleEdits, ruleEditChecks, ruleEditPanel, undoHistory, designState, styleRows,
  reactProps, sourceRows, attachments, panelTools, frameOwner, editor
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ICONS = theme.ICONS;
  var ui = kit.ui;
  var mappingSends = sourceRows.mappingSends;

  function populatePanelContent(panel, element) {
    var content = panel ? panel.querySelector('#__devtool-style-content') : null;
    if (!content) return;
    if (panel._menuObserver && state.boxModelContainer) panel._menuObserver.unobserve(state.boxModelContainer);
    content.innerHTML = '';
    state.sections = [];
    if (!element) return;
    state.boxModelContainer = boxModel.renderBoxModel(element, panelPlace.scrollToBoxModelInput);
    content.appendChild(state.boxModelContainer);
    panelTools.templateHint(content, state.boxModelContainer, element);
    // Folding the diagram moves property rows even if the scrollport stays the same size.
    if (panel._menuObserver) panel._menuObserver.observe(state.boxModelContainer);

    var variables = cssVariables.discoverCSSVariables(element);
    var varUsage = cssVariables.buildVariableUsageMap(element, variables);
    var varSection = cssVariables.renderCSSVariablesSection(variables, varUsage);
    if (varSection) {
      content.appendChild(varSection);
    }

    var computedStyles = editor.publicApi.extractComputedStyles(element);
    var computedSections = styleRows.renderComputedStylesSections(computedStyles);
    var tools = styleRows.disclosure(computedSections);
    content.insertBefore(tools[0], state.boxModelContainer.nextSibling);
    content.insertBefore(tools[1], stylesheets.isPseudoElement(state.scope) ? content.firstChild : tools[0].nextSibling);
    if (stylesheets.isPseudoElement(state.scope)) content.scrollTop = 0;
    for (var csi = 0; csi < computedSections.length; csi++) {
      content.appendChild(computedSections[csi]);
    }

    var reactSection = reactProps.renderReactComponentSection(element);
    if (reactSection) {
      content.appendChild(reactSection);
    }
    frameOwner.updateFrameLockUI();
  }

  function createQuickRow(panel, header, scope) {
    var home = header.appendChild(document.createElement('div'));
    home.dataset.paletteHome = '';
    home.style.cssText = 'min-width:0;position:relative;container:quick / inline-size';
    var quick = scope.appendChild(ui.button('Quick ▸', function() {
      var open = quick.getAttribute('aria-expanded') !== 'true';
      quick.setAttribute('aria-expanded', String(open));
      quick.textContent = open ? 'Quick ▾' : 'Quick ▸';
    }));
    quick.dataset.quickToggle = '';
    quick.setAttribute('aria-expanded', 'false');

    var tools = home.appendChild(document.createElement('div'));
    tools.dataset.quickTools = '';
    tools.style.cssText = 'display:flex;gap:4px;align-items:center;justify-content:flex-end;padding:4px 8px';
    var key = '__devtool_palette_more';
    function expand(on) {
      home.toggleAttribute('data-show-more', on);
      more.textContent = on ? 'Less' : 'More';
      more.setAttribute('aria-expanded', String(on));
    }
    var more = tools.appendChild(ui.button('More', function() {
      var open = !home.hasAttribute('data-show-more');
      expand(open);
      // Bring the extra row into view even in a short, scrollable header.
      header.scrollTop = open ? Math.max(0, home.offsetHeight + scope.offsetHeight - header.clientHeight) : 0;
      try { window.localStorage.setItem(key, open ? '1' : '0'); } catch (e) { /* storage unavailable */ }
    }));
    more.dataset.paletteMore = '';
    more.style.cssText += ';height:24px;padding:0 5px;border-radius:12px';
    var saved = false;
    try { saved = window.localStorage.getItem(key) === '1'; } catch (e) { /* storage unavailable */ }
    expand(saved);

    var actions = tools.appendChild(document.createElement('div'));
    actions.dataset.styleActions = '';
    actions.style.cssText = 'display:flex;gap:4px';
    var floatButton = actions.appendChild(ui.button('↗', function() {
      var palette = panel.getRootNode().querySelector('#__devtool-palette');
      if (palette && palette.toggleFloat) palette.toggleFloat();
    }));
    floatButton.dataset.paletteFloat = '';
    floatButton.setAttribute('aria-label', 'Float quick palette');
    floatButton.title = 'Float the quick palette beside the selection';
    floatButton.style.cssText += ';width:24px;height:24px;padding:0';

    home.placeActions = function(away) {
      home.hidden = quick.hidden = away;
      // The note after the picker takes a whole line, even when it is empty.
      if (away) scope.insertBefore(actions, scope.querySelector('#__devtool-style-scope-note'));
      else tools.appendChild(actions);
    };

    var menu = panel.appendChild(document.createElement('div'));
    menu.dataset.styleMenu = '';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Style clipboard');
    menu.style.cssText = 'position:absolute;right:8px;z-index:4;padding:4px;background:' + TOKENS.colors.surface +
      ';border-radius:6px;box-shadow:' + ui.shadow;
    menu.hidden = true;
    function dismiss(restoreFocus) {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.pop('style-actions');
      if (state.activeMenuCloser === dismiss) state.activeMenuCloser = null;
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
    function outside(e) {
      var path = e.composedPath();
      if (path.indexOf(menu) < 0 && path.indexOf(trigger) < 0) dismiss(false);
    }
    var trigger = actions.appendChild(ui.button('⋯', function() {
      if (!menu.hidden) return dismiss(true);
      if (state.activeMenuCloser) state.activeMenuCloser(false);
      state.activeMenuCloser = dismiss;
      menu.style.top = trigger.getBoundingClientRect().bottom - panel.getBoundingClientRect().top + 2 + 'px';
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      document.addEventListener('pointerdown', outside, true);
      if (window.__devtoolOverlayStack) window.__devtoolOverlayStack.push('style-actions', function() { dismiss(true); });
      menu.firstChild.focus();
    }));
    trigger.dataset.styleOverflow = '';
    trigger.style.cssText += ';width:24px;height:24px;padding:0';
    trigger.title = 'Copy or paste styles';
    trigger.setAttribute('aria-label', trigger.title);
    trigger.setAttribute('aria-expanded', 'false');
    menu.addEventListener('focusout', function(e) {
      if (!menu.hidden && !menu.contains(e.relatedTarget) && e.relatedTarget !== trigger) dismiss(false);
    });
    ['Copy', 'Paste'].forEach(function(action) {
      var button = menu.appendChild(ui.button(action + ' styles', function() {
        dismiss(true);
        undoHistory.styleClipboard(action === 'Copy' ? 'choose' : 'paste');
      }));
      button.style.cssText += ';display:block;width:100%;border:0;text-align:left';
      button.title = action + ' styles (Ctrl/Cmd+Alt+' + (action === 'Copy' ? 'C' : 'V') + ')';
      button.dataset.styleClipboard = action;
    });
  }

  function createPanel(selector) {
    var panel = document.createElement('div');
    panel.id = '__devtool-style-panel';
    panel.style.cssText = [
      'position: fixed',
      'width: ' + state.panelWidth + 'px',
      'max-width: 100vw',
      'box-sizing: border-box',
      'max-height: 70vh',
      'display: flex',
      'flex-direction: column',
      'background: ' + TOKENS.colors.surface,
      'border-radius: ' + TOKENS.radius.lg,
      'box-shadow: ' + TOKENS.shadow.lg,
      'z-index: ' + SE_Z.panel,
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      'font-size: 13px',
      'color: ' + TOKENS.colors.text,
      'overflow: hidden',
      'user-select: none'
    ].join(';');

    if (pageSelection.isKeyboardFocus()) panel.setAttribute('data-keyboard-focus', '');
    // Inject panel layout stylesheet inside the panel root so it applies
    // inside the devtool shadow root as well as the light DOM.
    var layoutStyle = document.createElement('style');
    layoutStyle.setAttribute('data-panel-layout', '1');
    layoutStyle.textContent = [
      '#__devtool-style-panel [data-property-row] :is(input:not([type=range]), select, button) { min-height:28px !important; box-sizing:border-box; font-variant-numeric:tabular-nums; }',
      '#__devtool-style-panel :is(input,select,button):not(:focus):not([data-menu-mode] *), #__devtool-style-panel [data-unit-menu] { border-color:#79889c !important; }',
      '#__devtool-style-panel [data-property-row] button, #__devtool-style-panel [data-token-for] { min-width: 24px !important; min-height: 24px !important; }',
      '#__devtool-style-panel [data-property-row] button[data-cascade-button] { min-height:24px !important; }',
      '#__devtool-style-panel [data-property-row] button:is([data-unit-button],[data-compound-summary]) { min-height:28px !important; }',
      '#__devtool-style-panel:focus, #__devtool-style-panel [data-menu-mode]:focus { outline: none !important; }',
      '#__devtool-style-panel[data-keyboard-focus]:focus-visible, #__devtool-style-panel[data-keyboard-focus] [data-menu-mode]:focus-visible { outline: 2px solid ' + TOKENS.colors.primary + ' !important; outline-offset: -2px; }',
      '#__devtool-style-panel [data-ui-kit=body] > * { flex-shrink: 0; }',
      '#__devtool-style-panel :is([data-popover-scroll],#__devtool-style-content) { scroll-padding-block:22px; scrollbar-width:thin; scrollbar-color:#94a3b8 transparent; }',
      '#__devtool-style-panel [data-popover-scroll] { padding-bottom:10px !important; }',
      '#__devtool-style-panel [data-popover-close][hidden], #__devtool-style-panel [data-fade-edge][hidden] { display:none !important; }',
      '#__devtool-style-panel :is([data-scroll-top],[data-scroll-fade]):not([data-ui-kit=body]) { --fade:linear-gradient(transparent,#fff); }',
      '#__devtool-style-panel [data-scroll-top]:not([data-ui-kit=body])::before { content:"";display:block;position:sticky;top:0;height:20px;flex:none;margin-bottom:calc(-20px - var(--fade-gap));pointer-events:none;background:linear-gradient(#fff,transparent);z-index:2 }',
      '#__devtool-style-panel [data-scroll-fade]:not([data-ui-kit=body])::after { content:"";display:block;position:sticky;bottom:0;height:20px;flex:none;margin-top:calc(-20px - var(--fade-gap));pointer-events:none;background:var(--fade);z-index:2 }',
      '#__devtool-style-panel [role=treeitem]:is(:hover,:focus-within) [data-layer-grip] { visibility:visible !important }',
      '#__devtool-style-panel [data-layer-eye]:hover { color:#334155 !important }',
      '#__devtool-style-panel:has(> [data-cascade-popover]) #__devtool-style-content { max-height:var(--rules-height) }',
      '#__devtool-style-panel [data-edit-target]::after { content:"›";float:right }',
      '#__devtool-style-panel [data-edit-target]:hover { background:#eef2ff !important;box-shadow:inset 0 0 0 1px #cbd5e1 }',
      '#__devtool-style-panel input[type=range] { accent-color:#6366f1 }',
      '#__devtool-style-panel [data-numeric-slider] { order:1 }',
      // Kit popovers always become sheets. Hide the quick row before
      // placeMenu measures the content box and the grid picks a corner.
      '#__devtool-style-panel:has(> [data-ui-kit=popover]) :is([data-palette-home],[data-quick-toggle]) { display:none; }',
      '#__devtool-style-panel:has([data-review-send]) #__devtool-style-attach-btn { visibility:hidden }',
      '[data-review-row]:not(:focus) > :first-child { overflow:hidden;text-overflow:ellipsis;white-space:nowrap }',
      '[data-review-row]:not(:focus) [data-review-detail] { display:none }',
      '[data-review-row]:focus { flex-wrap:wrap;white-space:pre-wrap }',
      '#__devtool-style-attach-btn:disabled { background:transparent!important;color:' + TOKENS.colors.textMuted + '!important;cursor:default!important }',
      '[data-palette-home]:has(#__devtool-palette) [data-quick-tools] { position:absolute;right:0;top:12px;z-index:1 }',
      '[data-palette-home]:not(:has(#__devtool-palette)) [data-palette-more] { display:none }',
      '[data-inspect-header]:not([data-short]) [data-quick-toggle], [data-inspect-header][data-short]:has([data-quick-toggle][aria-expanded=false]) [data-palette-home] { display:none }',
      '[data-generated-box] :is([data-palette-home],[data-quick-toggle]), [data-no-style-actions] [data-inspect-header]:not(:has(#__devtool-palette)) :is([data-palette-home],[data-quick-toggle]) { display:none }',
      '#__devtool-style-panel:not([data-compact-box]) [data-box-toggle], #__devtool-style-panel[data-compact-box] [data-box-toggle][aria-expanded=false] ~ * { display:none }',
      // Leave the underlying controls in layout, out of sight and out of
      // the tab order, including behind the rounded sheet corners.
      '#__devtool-style-panel:has(> [data-ui-kit=popover][data-menu-mode=sheet]) #__devtool-style-content { visibility:hidden; }',
      '#__devtool-style-panel [data-row-break] { display: none; }',
      // Number fields show no spin buttons: they would take the space the
      // value needs. Arrow keys and the scrubber step instead.
      '#__devtool-style-panel input[type=number]::-webkit-inner-spin-button, #__devtool-style-panel input[type=number]::-webkit-outer-spin-button { -webkit-appearance: none; appearance: none; margin: 0; }',
      '#__devtool-style-panel input[type=number] { -moz-appearance: textfield; appearance: textfield; }',
      // Reveal numeric range sliders on row hover or keyboard focus (in addition to always-visible scrubbed props).
      '#__devtool-style-panel [data-property-row]:hover input[type="range"][data-numeric-slider],',
      '#__devtool-style-panel [data-property-row]:focus-within input[type="range"][data-numeric-slider],',
      '#__devtool-style-panel [data-property-row][data-row-hovered="1"] input[type="range"][data-numeric-slider],',
      '#__devtool-style-panel [data-property-row][data-row-focused="1"] input[type="range"][data-numeric-slider] { visibility: visible !important; }',
      // Keep the single native color swatch compact without UA padding that inflates at zoom 1.5.
      '#__devtool-style-panel input[type="color"][data-color-swatch]::-webkit-color-swatch-wrapper { padding: 0; }',
      '#__devtool-style-panel input[type="color"][data-color-swatch]::-webkit-color-swatch { border: none; border-radius: 4px; }',
      '#__devtool-style-panel[data-narrow] [data-property-row] { flex-wrap: wrap; row-gap: 4px; }',
      '#__devtool-style-panel[data-narrow] [data-property-row] [data-row-break] { display: block; flex-basis: 100%; height: 0; margin: 0; padding: 0; }',
      '#__devtool-style-panel[data-narrow] [data-property-row] [data-row-break] + [data-row-aux] { margin-left: min(106px, 31%); }'
    ].join('\n');
    panel.appendChild(layoutStyle);

    // Resize grip on the edge facing the page
    var grip = document.createElement('div');
    grip.setAttribute('data-panel-grip', 'left');
    grip.style.cssText = [
      'position: absolute',
      'top: 0',
      'bottom: 0',
      'left: 0',
      'width: 6px',
      'cursor: ew-resize',
      'z-index: 2',
      'touch-action: none'
    ].join(';');
    panelPlace.setupResizeGrip(grip, panel);
    panel.appendChild(grip);

    panelPlace.applyPanelWidth(panel, state.panelWidth);

    // Title bar
    var titleBar = document.createElement('div');
    titleBar.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 8px',
      'padding: 8px 12px',
      'background: ' + TOKENS.colors.surfaceAlt,
      'border-bottom: 1px solid ' + TOKENS.colors.border,
      'cursor: grab',
      'flex-shrink: 0'
    ].join(';');

    // Selector display
    var selectorDisplay = document.createElement('div');
    selectorDisplay.setAttribute('data-selector-display', '1');
    selectorDisplay.style.cssText = [
      'flex: 1',
      'min-width: 0',
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'color: ' + TOKENS.colors.primary,
      'white-space: nowrap',
      'overflow: hidden',
      'text-overflow: ellipsis',
      'font-weight: 600'
    ].join(';');
    titleBar.appendChild(selectorDisplay);
    var count = document.createElement('span');
    count.setAttribute('data-selection-count', '');
    count.style.cssText = 'flex-shrink: 0; white-space: nowrap; font-size: 11px; padding: 2px 5px; border-radius: 8px; background: ' + TOKENS.colors.border;
    titleBar.appendChild(count);
    pageSelection.renderPanelTitle(titleBar, selector);

    // Select matching button
    var selectMatchingBtn = kit.createTitleButton(ICONS.selectMatching, 'Select matching', function(e) {
      if (e && e.stopPropagation) e.stopPropagation();
      ruleTarget.openSelectMatchingChooser(false);
    });
    selectMatchingBtn.setAttribute('data-select-matching', '1');
    titleBar.appendChild(selectMatchingBtn);

    // Pin button
    var pinBtn = kit.createTitleButton(ICONS.pin, 'Pin panel open', function() {
      state.pinned = !state.pinned;
      pinBtn.innerHTML = state.pinned ? ICONS.pinFilled : ICONS.pin;
      pinBtn.style.color = state.pinned ? TOKENS.colors.primary : TOKENS.colors.textMuted;
      pinBtn.title = state.pinned ? 'Unpin panel' : 'Pin panel open';
    });
    titleBar.appendChild(pinBtn);

    // Re-select button
    var reselectBtn = kit.createTitleButton(ICONS.reselect, 'Re-select element', function() {
      if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
      pageSelection.startSelection(pageSelection.reselectElement);
    });
    titleBar.appendChild(reselectBtn);

    // Close button
    var closeBtn = kit.createTitleButton(ICONS.close, 'Close', function() {
      close();
    });
    titleBar.appendChild(closeBtn);

    panel.appendChild(titleBar);
    titleBar.style.gap = '3px';
    var header = panel.appendChild(document.createElement('div'));
    header.dataset.inspectHeader = '';
    header.style.cssText = 'flex:none;overflow:auto;scrollbar-width:thin';
    var scope = header.appendChild(editScope.createScopeBar());
    createQuickRow(panel, header, scope);
    panel._fitHeader = fitHeader;
    function fitHeader() {
      var height = panel.clientHeight;
      if (!height) return;
      var room = Math.floor(height * 0.4) - titleBar.offsetHeight;
      // Leave room for the 33px box summary even with More open. Use the
      // natural header height so its own cap cannot flip the diagram on/off.
      // Scope, two rows of quick controls and the summary need about 165px.
      header.toggleAttribute('data-short', room < 165);
      var compact = header.scrollHeight + 144 > room;
      panel.toggleAttribute('data-compact-box', compact);
      header.style.maxHeight = Math.max(32, room - (compact ? 33 : 0)) + 'px';
      // Rules caps the content height. A shorter header can move the
      // scrollport without resizing it, so its observer alone misses this.
      panel._syncMenus();
    }
    if (window.ResizeObserver) {
      // Fitting resizes the observed boxes. Inside the callback that would
      // raise a "ResizeObserver loop" error on the user's page.
      var fitting = 0;
      panel._headerObserver = new ResizeObserver(function() {
        if (!fitting) fitting = requestAnimationFrame(function() { fitting = 0; fitHeader(); });
      });
      panel._headerObserver.observe(panel);
      panel._headerObserver.observe(header);
      panel._headerObserver.observe(scope);
    }
    var ladder = ui.toolbar();
    ladder.dataset.widthLadder = '';
    ladder.style.cssText += 'display:none;height:auto;padding:4px 8px';
    header.appendChild(ladder);
    function inspectProperty(e) {
      var row = e.target.closest('[data-property-row]');
      if (row && row.dataset.propertyRow !== state.widthProperty) {
        state.widthProperty = row.dataset.propertyRow;
        sourceRows.refreshWidths();
      }
    }
    // Capture: the content box stops click propagation, and a row's editor
    // button must still move the ladder to that row's property.
    panel.addEventListener('focusin', inspectProperty, true);
    panel.addEventListener('click', inspectProperty, true);
    var summary = document.createElement('div');
    summary.setAttribute('data-rule-summary', '1');
    summary.style.cssText = 'white-space: pre-wrap; overflow-wrap: anywhere; padding: 4px 12px; font-size: 11px; overflow: auto; max-height: 72px';
    summary.hidden = true;
    header.appendChild(summary);

    // Frame-session lock banner (shown when this element is being edited in responsive frame)
    var frameLockBanner = document.createElement('div');
    frameLockBanner.id = '__devtool-style-frame-lock';
    frameLockBanner.setAttribute('data-frame-locked', '1');
    frameLockBanner.style.cssText = [
      'display: none',
      'align-items: center',
      'justify-content: space-between',
      'gap: 8px',
      'padding: 6px 12px',
      'background: ' + TOKENS.colors.surfaceAlt,
      'border-bottom: 1px solid ' + TOKENS.colors.border,
      'font-size: 12px',
      'font-weight: 600',
      'color: ' + TOKENS.colors.primary,
      'flex-shrink: 0'
    ].join(';');
    header.appendChild(frameLockBanner);

    // Scrollable content area
    var content = document.createElement('div');
    content.id = '__devtool-style-content';
    content.style.cssText = [
      'flex: 1',
      'overflow-y: auto',
      'overflow-x: hidden',
      'min-height: 0',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');
    panel.appendChild(content);
    kit.watchMenuScroll(content);

    // Fixed menus do not follow the panel on a drag or a content resize.
    // Fit the outer sheet first, then any menu anchored inside it.
    panel._syncMenus = function() {
      Array.prototype.forEach.call(panel.querySelectorAll('[data-menu-mode]'), function(menu) {
        if (menu.dataset.uiKit === 'popover' && menu.dataset.menuMode === 'sheet') {
          kit.fitSheet(menu, content.getBoundingClientRect());
          if (content.contains(menu._anchorEl)) panelPlace.revealInPanel(menu._anchorEl, panel);
        } else if (menu._anchorEl && panel.contains(menu._anchorEl)) panelPlace.placeMenu(menu._anchorEl, menu, panel);
        else if (menu._closeMenu) menu._closeMenu();
      });
    };
    if (window.ResizeObserver) {
      panel._menuObserver = new ResizeObserver(panel._syncMenus);
      panel._menuObserver.observe(content);
    }
    new MutationObserver(panel._syncMenus).observe(panel, { attributes: true, attributeFilter: ['style'] });

    // Bottom bar
    var bottomBar = document.createElement('div');
    bottomBar.style.cssText = [
      'display: flex',
      'align-items: center',
      'flex-wrap: wrap',
      'gap: 8px',
      'padding: 8px 12px',
      'background: ' + TOKENS.colors.surfaceAlt,
      'border-top: 1px solid ' + TOKENS.colors.border,
      'flex-shrink: 0',
      'box-sizing: border-box'
    ].join(';');

    // Attach Changes button
    var attachBtn = document.createElement('button');
    attachBtn.id = '__devtool-style-attach-btn';
    attachBtn.style.cssText = [
      'flex: 1',
      'padding: 6px 12px',
      'background: ' + TOKENS.colors.primary,
      'color: ' + TOKENS.colors.textInverse,
      'border: none',
      'border-radius: ' + TOKENS.radius.sm,
      'font-size: 12px',
      'font-weight: 600',
      'cursor: pointer',
      'transition: background 0.15s ease'
    ].join(';');
    attachBtn.disabled = true;
    attachBtn.textContent = 'Attach Changes (0)';
    attachBtn.onclick = function() { attachments.reviewChanges(attachBtn); };
    attachBtn.onmouseenter = function() { attachBtn.style.background = TOKENS.colors.primaryDark; };
    attachBtn.onmouseleave = function() { attachBtn.style.background = TOKENS.colors.primary; };
    bottomBar.appendChild(attachBtn);

    // Design actions share one footer button so the footer stays one row:
    // "Design ▾" opens a small list (Redesign this element, Add a component
    // here). The two actions keep their ids for scripting and tests.
    if (window.__devtool_board && window.__devtool_board.designBeside) {
      var designMenu = document.createElement('div');
      designMenu.setAttribute('data-design-menu', '');
      designMenu.setAttribute('role', 'menu');
      designMenu.style.cssText = 'display:none;position:absolute;right:8px;bottom:calc(100% + 4px);flex-direction:column;gap:4px;' +
        'padding:6px;background:' + TOKENS.colors.surface + ';border:1px solid ' + TOKENS.colors.border + ';border-radius:' +
        TOKENS.radius.md + ';box-shadow:0 6px 20px rgba(15,23,42,.16);z-index:2;min-width:220px';
      var designToggle = ui.button('Design \u25be', function(e) {
        if (e && e.stopPropagation) e.stopPropagation();
        var open = designMenu.style.display === 'none';
        designMenu.style.display = open ? 'flex' : 'none';
        designToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      designToggle.id = '__devtool-style-design-menu-btn';
      designToggle.setAttribute('aria-haspopup', 'menu');
      designToggle.setAttribute('aria-expanded', 'false');
      designToggle.title = 'Redesign this element on a static copy, or add a new component beside it';
      panel.addEventListener('click', function(e) {
        if (designMenu.style.display !== 'none' && !designMenu.contains(e.target) && e.target !== designToggle) {
          designMenu.style.display = 'none';
          designToggle.setAttribute('aria-expanded', 'false');
        }
      });
      var besideBtn = document.createElement('button');
      besideBtn.id = '__devtool-style-design-btn';
      besideBtn.style.cssText = [
        'padding: 6px 12px',
        'background: transparent',
        'color: ' + TOKENS.colors.textMuted,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'font-size: 12px',
        'font-weight: 500',
        'cursor: pointer'
      ].join(';');
      besideBtn.textContent = 'Add a component here';
      besideBtn.setAttribute('role', 'menuitem');
      besideBtn.style.textAlign = 'left';
      besideBtn.title = 'Draw a new component before, after or inside this element. Style changes you have not attached stay on the page.';
      besideBtn.addEventListener('click', function() {
        var chosen = state.selectedElement;
        if (!chosen || !chosen.isConnected) return;
        close();
        window.__devtool_board.designBeside(chosen);
      });
      var redesign = ui.button('Redesign this element', function() {
        panelTools.startRedesign(redesign);
      });
      redesign.id = '__devtool-style-redesign-btn';
      redesign.title = 'Edit a static hi-fi copy in place at this window width';
      redesign.setAttribute('role', 'menuitem');
      redesign.style.textAlign = 'left';
      designMenu.appendChild(redesign);
      var figma = ui.button('Send to Figma', function() {
        var element = state.selectedElement;
        designMenu.style.display = 'none';
        designToggle.setAttribute('aria-expanded', 'false');
        designToggle.focus();
        editor.loadExtension('figma-export').then(function(api) { api.open(element); }, function() {});
      });
      figma.id = '__devtool-style-figma-btn';
      figma.setAttribute('role', 'menuitem');
      figma.style.textAlign = 'left';
      designMenu.appendChild(figma);
      var statesBtn = ui.button('Check its states', function() {
        panelTools.openComponentStates(state.selectedElement);
        designMenu.style.display = 'none';
        designToggle.setAttribute('aria-expanded', 'false');
        designToggle.focus();
      });
      statesBtn.id = '__devtool-style-states-btn';
      statesBtn.setAttribute('role', 'menuitem');
      statesBtn.title = 'Render this component in every state its CSS defines, in a separate browser. Opens the states page.';
      statesBtn.style.textAlign = 'left';
      designMenu.appendChild(statesBtn);
      designMenu.appendChild(besideBtn);
      bottomBar.style.position = bottomBar.style.position || 'relative';
      bottomBar.appendChild(designMenu);
      bottomBar.appendChild(designToggle);
    }

    // Reset All button
    var resetBtn = document.createElement('button');
    resetBtn.style.cssText = [
      'padding: 6px 12px',
      'background: transparent',
      'color: ' + TOKENS.colors.textMuted,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'font-size: 12px',
      'font-weight: 500',
      'cursor: pointer',
      'transition: all 0.15s ease'
    ].join(';');
    resetBtn.textContent = 'Reset All';
    resetBtn.onmouseenter = function() {
      resetBtn.style.borderColor = TOKENS.colors.error;
      resetBtn.style.color = TOKENS.colors.error;
    };
    resetBtn.onmouseleave = function() {
      resetBtn.style.borderColor = TOKENS.colors.border;
      resetBtn.style.color = TOKENS.colors.textMuted;
    };
    resetBtn.addEventListener('click', function() {
      cssVariables.resetAllVariables();
      // Refresh all CSS variable section rows to show restored values
      for (var si = 0; si < state.sections.length; si++) {
        if (typeof state.sections[si].refreshRows === 'function') {
          state.sections[si].refreshRows();
        }
      }
    });
    bottomBar.appendChild(resetBtn);

    panel.appendChild(bottomBar);

    // Wire drag behavior on title bar
    panelPlace.setupDrag(titleBar, panel);
    panel.addEventListener('keydown', undoHistory.onSelectAllKey);

    return panel;
  }

  // Show the panel in the DOM, positioned for the given element and selector
  function showPanel(element, selector) {
    if (state.panel) {
      hidePanel();
    }

    // Determine position and width: load persisted values first so
    // createPanel, defaultPosition, clampPosition and avoidElement all use
    // the persisted state.panelWidth; then keep the panel off the element
    // being edited (without changing the saved place).
    var pos = panelPlace.loadPosition();
    var panel = createPanel(selector);

    if (!pos) {
      pos = panelPlace.defaultPosition();
    } else {
      pos = panelPlace.clampPosition(pos.x, pos.y);
    }
    pos = panelPlace.avoidElement(pos, element);

    panel.style.left = pos.x + 'px';
    panel.style.top = pos.y + 'px';
    panelPlace.fitPanelHeight(panel, pos.y);
    state.panelPosition = pos;
    panelPlace.rememberPanelAnchor(panel, pos);
    panelPlace.updatePanelGripSide(panel, pos.x);

    // Dialog semantics + programmatic focus target for open/close focus
    // management (non-modal: the page stays interactive).
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-label', 'Style editor');
    panel.tabIndex = -1;

    // Mount into the devtool shadow root when available (style isolation).
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(panel);
    state.panel = panel;
    window.addEventListener('resize', panelPlace.resizePanel);
    var bug = panelPlace.launcher();
    if (bug) {
      panel._launcherObserver = new MutationObserver(panelPlace.refitPanel);
      panel._launcherObserver.observe(bug, { attributes: true, attributeFilter: ['style'] });
    }

    // Move focus into the panel; restore to the previously focused element
    // on hidePanel().
    state.prevFocus = document.activeElement;
    try { panel.focus({ preventScroll: true }); } catch (e) { try { panel.focus(); } catch (e2) {} }

    // Populate content sections (panel-scoped lookup — getElementById cannot
    // see into the shadow-root mount)
    populatePanelContent(panel, element);
    sourceRows.refreshWidths();
    // The observer waits a frame. Fit now so the first paint is final.
    panel._fitHeader();
    pageSelection.updateSelectionOutlines();

    // Set up outside-click-to-close (when not pinned)
    // Use setTimeout to avoid the current click event from triggering dismissal
    setTimeout(function() {
      state.outsideClickHandler = function(e) {
        if (state.pinned) return;
        if (!state.panel) return;
        if (state.selecting) return;
        // Use composedPath() for constant-time "is event inside panel" check
        // instead of Node.contains() which walks the DOM tree on each call.
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path && path.indexOf(state.panel) !== -1) return;
        if (!path && state.panel.contains(e.target)) return;
        // Ignore presses in agnt's own UI (palette, resize handles, panel,
        // toasts): only a press on the page is outside.
        if (kit.isAgntUIEvent(e)) return;
        if (e.target.id && e.target.id.indexOf('__devtool') === 0) return;
        // Allow the second press to open the text overlay.
        clearTimeout(outsideTimer);
        if (e.detail === 0) close();
        else outsideTimer = setTimeout(close, 500);
      };
      document.addEventListener('mousedown', state.outsideClickHandler, true);
    }, 0);

    // Set up Escape to close panel — via the shared overlay stack when
    // available (top-most surface only), else a document-level fallback.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('style-editor-panel', function() {
        if (!state.selecting) close();
      });
    } else {
      state.panelEscapeHandler = function(e) {
        if (e.key === 'Escape' && !state.selecting) {
          close();
        }
      };
      document.addEventListener('keydown', state.panelEscapeHandler);
    }
  }

  var outsideTimer;
  // Remove the panel from the DOM and clean up listeners
  function hidePanel() {
    clearTimeout(outsideTimer);
    window.removeEventListener('resize', panelPlace.resizePanel);
    if (state.panel && state.panel._launcherObserver) state.panel._launcherObserver.disconnect();
    if (state.panel && state.panel._headerObserver) state.panel._headerObserver.disconnect();
    if (state.panel && state.panel._menuObserver) state.panel._menuObserver.disconnect();
    if (typeof state.activeMenuCloser === 'function') {
      state.activeMenuCloser(false);
    }
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.pop('style-editor-panel');
    }
    if (state.panel && state.panel.parentNode) {
      state.panel.parentNode.removeChild(state.panel);
    }
    state.panel = null;
    state.sections = [];
    state.boxModelContainer = null;

    // Restore focus to wherever the user was before the panel opened.
    if (state.prevFocus && typeof state.prevFocus.focus === 'function' && state.prevFocus.isConnected) {
      try { state.prevFocus.focus({ preventScroll: true }); } catch (e) { try { state.prevFocus.focus(); } catch (e2) {} }
    }
    state.prevFocus = null;

    if (state.outsideClickHandler) {
      document.removeEventListener('mousedown', state.outsideClickHandler, true);
      state.outsideClickHandler = null;
    }

    if (state.panelEscapeHandler) {
      document.removeEventListener('keydown', state.panelEscapeHandler);
      state.panelEscapeHandler = null;
    }
  }

  function clearPanelNotice() {
    ruleEditPanel.clearRuleLosingBanner();
    var notice = state.panel && state.panel.querySelector('[data-layout-notice]');
    if (notice) notice.remove();
  }

  function updateAttachButton() {
    sourceRows.annotateWidths();
    sourceRows.refreshWidths();
    var strip = state.panel && state.panel.querySelector('[data-changed-strip]');
    if (strip) strip.refreshDisclosure();
    var summary = state.panel && state.panel.querySelector('[data-rule-summary]');
    if (summary) {
      summary.textContent = ruleEdits.pendingRuleEdits().map(function(re) { return ruleEditPanel.ruleLabel(re) + ' · ' + re.property + ': ' + re.current; }).join('\n');
      summary.hidden = !summary.textContent;
    }
    sourceRows.mapPendingSources();
    if (editor.extensions.widths && !editor.extensions.source) sourceRows.refreshSourceRows();
    var btn = state.panel ? state.panel.querySelector('#__devtool-style-attach-btn') : null;
    if (btn) {
      var count = changeLedger.totalPendingChanges();
      btn.disabled = !count;
      if (mappingSends.length) sourceRows.mappingProgress();
      else btn.textContent = 'Attach Changes (' + count + ')';
    }
  }

  // Open the style editor for a given element or enter selection mode
  // announceUndoOwner tells the palette (over the shared design-state
  // stream) that the editor handles Ctrl+Z while it is open.
  function announceUndoOwner(on) {
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'undo-owner', on: !!on }
      }));
    } catch (e) { /* no CustomEvent: the palette keeps its own undo */ }
  }

  function open(element) {
    if (state.isOpen) return;
    state.isOpen = true;
    var paths = window.__devtool_style_editor_ext_src;
    if (paths && paths.widths && !editor.extensions.widths) {
      editor.loadExtension('widths').then(updateAttachButton, function() {});
    }
    if (paths && paths.source && !editor.extensions.source) {
      editor.loadExtension('source').then(updateAttachButton, updateAttachButton);
    }
    pageSelection.notifyInspectState();
    announceUndoOwner(true);

    if (element) {
      state.selection = [element];
      state.ledgers = [];
      var l0 = changeLedger.getLedger(element, true);
      l0.selector = kit.getUtils().generateSelector(element);
      l0.xpath = kit.getUtils().generateXPath(element);
      l0.beforeScreenshotId = pageSelection.captureElementScreenshot(element);
      changeLedger.syncPrimaryLedger();
      showPanel(element, state.selector);
      designState.dispatchPaletteShow(element);
    } else {
      state.selection = [];
      state.ledgers = [];
      changeLedger.syncPrimaryLedger();
      pageSelection.startSelection(function(el, selector, xpath, screenshotId) {
        state.selection = [el];
        state.ledgers = [];
        var l1 = changeLedger.getLedger(el, true);
        l1.selector = selector;
        l1.xpath = xpath;
        l1.beforeScreenshotId = screenshotId;
        changeLedger.syncPrimaryLedger();
        showPanel(el, selector);
        designState.dispatchPaletteShow(el);
      });
    }
  }

  // Close the style editor and clean up
  function close() {
    finishClose(false);
  }

  function finishClose(attached) {
    kit.cancelDragStrip();
    if (!state.isOpen) return;
    ruleEditPanel.clearRuleLosingBanner();
    if (state.frameSession && state.frameSession.active) {
      frameOwner.endMainFrameSession({ closeResponsive: true });
    }
    if (!attached) attachments.attachPending();
    var hadSelection = !!state.selectedElement;
    state.isOpen = false;
    pageSelection.notifyInspectState();
    state.selectedElement = null;
    state.selection = [];
    state.ledgers = [];
    state.editTarget = null;
    state.ruleEdits = [];
    ruleEditChecks.stopRuleEditRevalidation();
    state.narrowOnly = {};
    state.selector = null;
    state.xpath = null;
    state.beforeScreenshotId = null;
    state.changes = [];
    state.originalValues = {};
    state.shadowModels = [];
    state.history = [];
    state.redo = [];
    state.pinned = false;
    state.scope = 'base';
    // The palette keeps its scope badge across a hide; tell it the scope
    // is back to base so the next selection never shows a stale "Editing".
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'scope', label: '' }
      }));
    } catch (e) { /* the palette shows no badge */ }
    editScope.applyForcedState();
    pageSelection.clearSelectionOutlines();
    announceUndoOwner(false);

    // Notify the mini palette so it can hide in sync. Only dispatch when
    // we actually had a selection — close() can also fire from a no-op
    // toggle path, and a stray deselect would race the palette listener.
    if (hadSelection) {
      designState.dispatchDesignStateDeselect();
    }
    // The resize handles belong to the selection: they go with the editor,
    // whatever path closed it (the deselect above is suppressed while a
    // remote deselect is being applied).
    if (window.__devtool_transform && typeof window.__devtool_transform.hide === 'function') {
      try { window.__devtool_transform.hide(); } catch (e) { console.error('[StyleEditor] hiding resize handles failed', e); }
    }

    if (state.selecting) {
      state.selecting = false;
      if (state.overlay) {
        if (typeof state.overlay.__devtoolCancelRaf === 'function') {
          state.overlay.__devtoolCancelRaf();
        }
        if (state.overlay.parentNode) {
          state.overlay.parentNode.removeChild(state.overlay);
        }
      }
      if (state.escapeHandler) {
        document.removeEventListener('keydown', state.escapeHandler);
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-select');
      }
      state.overlay = null;
      state.escapeHandler = null;
    }

    hidePanel();
  }

  // Toggle the style editor open/closed
  function toggle() {
    if (state.isOpen) {
      close();
    } else {
      open();
    }
  }

  // Get current editor state
  function getState() {
    return {
      isOpen: state.isOpen,
      selecting: state.selecting,
      pinned: state.pinned,
      hasSelection: !!state.selectedElement,
      selectionCount: state.selection.length,
      selector: state.selector,
      xpath: state.xpath,
      beforeScreenshotId: state.beforeScreenshotId,
      changesCount: changeLedger.totalPendingChanges()
    };
  }

  // Changes not yet attached would vanish with the page. Before it unloads
  // (a reload, a navigation, closing the tab) they go into the message
  // panel; when the panel itself unloads with the page (no agnt shell
  // around it), the browser is asked to confirm leaving.
  window.addEventListener('beforeunload', function(e) {
    // The preview displays synced changes owned by the main editor. They
    // survive a frame reload and must not trigger a leave-page prompt.
    if (changeLedger.localPendingChanges() === 0 && !mappingSends.length) return;
    try {
      attachments.attachPending();
      mappingSends.slice().forEach(function(send) { send(); });
    } catch (err) { console.error('[StyleEditor] attaching before unload failed', err); }
    // No agnt shell around this page: the panel holding the attachment
    // unloads with it.
    var sameWindowPanel = false;
    try {
      var fc = window.__devtool_context;
      sameWindowPanel = !fc || typeof fc.shell !== 'function' || !fc.shell() || fc.isChrome();
    } catch (err2) { sameWindowPanel = false; }
    if (sameWindowPanel) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Check whether the editor is currently open
  function isOpen() {
    return state.isOpen;
  }

  return {
    populatePanelContent: populatePanelContent,
    showPanel: showPanel,
    hidePanel: hidePanel,
    clearPanelNotice: clearPanelNotice,
    updateAttachButton: updateAttachButton,
    open: open,
    close: close,
    finishClose: finishClose,
    toggle: toggle,
    getState: getState,
    isOpen: isOpen
  };
});
