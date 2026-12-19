// Style Editor Module
// Floating panel for inspecting and live-editing CSS variables, inline styles,
// and viewing React props for any selected DOM element.

(function() {
  'use strict';

  // Loaded a second time behind the lazy stand-in: keep the first.
  var existingEditor = window.__devtool_style_editor;
  if (existingEditor && existingEditor.__lazyStub && existingEditor.isLoaded && existingEditor.isLoaded()) return;

  // Use getters to ensure modules are available at call time, not at parse time
  function getCore() { return window.__devtool_core; }
  function getUtils() { return window.__devtool_utils; }

  // localStorage key for panel position and width persistence
  var STORAGE_KEY = '__devtool_style_editor_pos';
  var PANEL_DEFAULT_WIDTH = 360;
  var PANEL_MIN_WIDTH = 320;
  var PANEL_MAX_WIDTH = 560;
  var PANEL_NARROW_THRESHOLD = 400;

  // Shared z-index layer scale (see ui-tokens.js) with load-failure fallbacks.
  var SE_Z = window.__devtoolTokens ? window.__devtoolTokens.z : {
    highlight: 2147483640,
    overlay: 2147483642,
    annotation: 2147483643,
    panel: 2147483644,
    toast: 2147483646,
    critical: 2147483647
  };

  // Numeric properties that are commonly scrubbed and keep their range slider visible.
  var ALWAYS_SLIDER_PROPERTIES = {
    'opacity': true,
    'font-weight': true,
    'line-height': true
  };

  // Design tokens matching indicator.js visual language. Colors come from the
  // shared ui-tokens module (light/dark picked at load via
  // prefers-color-scheme); fallback literals only cover the defensive
  // "ui-tokens failed to load" case.
  var TOKENS = {
    colors: (window.__devtoolTokens && window.__devtoolTokens.theme()) || {
      primary: '#6366f1',
      primaryDark: '#4f46e5',
      surface: '#ffffff',
      surfaceAlt: '#f8fafc',
      border: '#e2e8f0',
      text: '#1e293b',
      textMuted: '#64748b',
      textInverse: '#ffffff',
      warningFg: '#b45309',
      warningBg: 'rgba(245, 158, 11, 0.14)',
      warningBorder: 'rgba(245, 158, 11, 0.40)',
      error: '#ef4444'
    },
    radius: {
      sm: '6px',
      md: '10px',
      lg: '14px'
    },
    shadow: {
      lg: '0 10px 40px rgba(0,0,0,0.15)'
    },
    spacing: {
      xs: '4px',
      sm: '8px',
      md: '12px',
      lg: '16px'
    }
  };

  var SELECTION_CAP = 200;

  var STRUCTURED_PROPERTIES = {
    'filter': true, 'backdrop-filter': true, 'transform': true,
    'transition': true, 'animation': true, 'animation-name': true,
    'box-shadow': true,
    'text-shadow': true,
    'mix-blend-mode': true, 'background-blend-mode': true, 'isolation': true,
    'background-image': true, 'clip-path': true, 'mask-image': true,
    'grid-template-columns': true,
    'grid-template-rows': true,
    'grid-template-areas': true,
    'font-family': true
  };

  // SVG icons (inline, matching indicator.js patterns)
  var ICONS = {
    pin: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 11V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7"/><path d="M5 17h14"/><path d="M7 11l-2 6h14l-2-6"/></svg>',
    pinFilled: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 11V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v7"/><path d="M5 17h14"/><path d="M7 11l-2 6h14l-2-6"/></svg>',
    selectMatching: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    reselect: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>',
    close: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    chevron: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>'
  };

  // State
  var state = {
    isOpen: false,
    selecting: false,
    pinned: false,
    selectedElement: null,
    // Ordered list of selected DOM elements. selection[0] is the primary.
    selection: [],
    // Per-element change ledgers: [{element, selector, xpath, beforeScreenshotId, changes, originalValues}].
    ledgers: [],
    selector: null,
    xpath: null,
    beforeScreenshotId: null,
    panel: null,
    overlay: null,
    outlineContainer: null,
    outlineRaf: 0,
    escapeHandler: null,
    outsideClickHandler: null,
    panelEscapeHandler: null,
    changes: [],
    originalValues: {},
    sections: [],
    panelPosition: null,
    panelWidth: PANEL_DEFAULT_WIDTH,
    activeMenuCloser: null,
    boxModelContainer: null,
    prevFocus: null,
    // One undo history for every style edit made while Inspect is open,
    // from the panel or the palette, across re-selections.
    history: [],
    historySeq: 1,
    undoing: false,
    // Steps Ctrl+Z took back, newest last, for Ctrl+Shift+Z. A new edit
    // clears it. Entries: {kind, element, ...what to apply again}.
    redo: [],
    redoing: false,
    // Base edits use inline style. States, pseudo-elements and queries
    // use scoped preview rules.
    scope: 'base',
    scopeWidth: 0,
    // Per-(element, property, scope) shadow layer models (including ids and
    // turned-off layers) preserved across popover close/reopen and undo/redo.
    shadowModels: [],
    activeShadowRefresh: null,
    activeGradientRefresh: null,
    activeGridRefresh: null,
    // §4 Narrow-only elements keyed by xpath+fingerprint:
    // { [key]: { key, xpath, fingerprint, selector, text, changes: [], originalValues: {} } }
    narrowOnly: {},
    // §4 Main-window owner session when "Show at this width" is active.
    frameSession: null,
    // §4 Frame-side client session when running inside the responsive iframe.
    frameClient: null,
    // Internal flags while applying frame ops / previews.
    applyingFrameOp: false,
    applyingFramePreview: false,
    // §1 In-place rule edits with their scope labels and source context.
    editTarget: null,
    ruleEdits: [],
    ruleEditSeq: 1,
    ruleEditObserver: null,
    ruleEditPollTimer: null,
    ruleEditVisibilityHandler: null
  };

  var cssomScratchEl = null;

  function nextHistoryId() {
    return 'h-' + (state.historySeq++);
  }

  function clearInlineProperty(el, prop) {
    if (!el || !el.style || !prop) return;
    el.style.removeProperty(prop);
    if (prop.indexOf('--') !== 0) {
      try { el.style[cssPropToCamel(prop)] = ''; } catch (e) { /* ignore */ }
    }
    if (prop === 'grid-area' && extensions['grid-areas']) extensions['grid-areas'].restorePlacement(el);
    var lhs = SHORTHAND_LONGHANDS && SHORTHAND_LONGHANDS[prop];
    if (lhs && lhs.length) {
      for (var i = 0; i < lhs.length; i++) {
        el.style.removeProperty(lhs[i]);
      }
    }
  }

  function showNotice(type, title, message) {
    var toast = window.__devtool_toast;
    if (toast && typeof toast.show === 'function') {
      toast.show({ type: type || 'warning', title: title || '', message: message });
    } else if (toast && typeof toast[type] === 'function') {
      toast[type](message, title || '');
    } else {
      console.warn('[StyleEditor] ' + (title ? title + ': ' : '') + message);
    }
  }

  // normaliseCssValue sets value on a detached scratch element's style and
  // reads it back so CSSOM-equivalent values (#fff vs rgb(255, 255, 255),
  // 0 vs 0px) compare equal.
  function normaliseCssValue(property, value) {
    var raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw || !property || property.indexOf('--') === 0) return raw;
    if (!cssomScratchEl) cssomScratchEl = document.createElement('div');
    try {
      cssomScratchEl.style.cssText = '';
      cssomScratchEl.style.setProperty(property, raw);
      var norm = cssomScratchEl.style.getPropertyValue(property).trim();
      if (norm) return norm;
    } catch (e) { /* fall through */ }
    return raw;
  }

  function safeGenerateSelector(element) {
    if (!element) return '';
    try {
      var utils = getUtils();
      if (utils && typeof utils.generateSelector === 'function') {
        return utils.generateSelector(element);
      }
    } catch (e) { /* fallback */ }
    return element.tagName ? element.tagName.toLowerCase() : '';
  }

  // getLedger finds or creates the per-element change ledger keyed by DOM node.
  function getLedger(element, create) {
    if (!element) return null;
    for (var i = 0; i < state.ledgers.length; i++) {
      if (state.ledgers[i].element === element) return state.ledgers[i];
    }
    if (!create) return null;
    var ledger = {
      element: element,
      selector: safeGenerateSelector(element),
      xpath: generateXPath(element),
      beforeScreenshotId: null,
      changes: [],
      requests: [],
      originalValues: {}
    };
    state.ledgers.push(ledger);
    return ledger;
  }

  // syncPrimaryLedger keeps state.selectedElement, state.changes and
  // state.originalValues bound to selection[0]'s ledger so all single-element
  // code paths continue to work unchanged.
  function syncPrimaryLedger() {
    var primary = state.selection.length > 0 ? state.selection[0] : null;
    if (primary !== state.selectedElement) widthProperty = 'padding';
    state.selectedElement = primary;
    if (!primary) {
      state.selector = null;
      state.xpath = null;
      state.beforeScreenshotId = null;
      state.changes = [];
      state.originalValues = {};
      return null;
    }
    var ledger = getLedger(primary, true);
    state.selector = ledger.selector;
    state.xpath = ledger.xpath;
    state.beforeScreenshotId = ledger.beforeScreenshotId;
    state.changes = ledger.changes;
    state.originalValues = ledger.originalValues;
    return ledger;
  }

  function allLedgersWithChanges() {
    var out = [];
    for (var i = 0; i < state.ledgers.length; i++) {
      if (state.ledgers[i].changes.length || state.ledgers[i].requests.length) {
        out.push(state.ledgers[i]);
      }
    }
    return out;
  }

  function narrowOnlyWithChanges() {
    var out = [];
    var map = state.narrowOnly || {};
    for (var k in map) {
      if (Object.prototype.hasOwnProperty.call(map, k) && map[k] && map[k].changes && map[k].changes.length > 0) {
        out.push(map[k]);
      }
    }
    return out;
  }

  function totalPendingChanges() {
    if (state.frameClient) return state.frameClient.syncedChanges.length;
    var total = 0;
    for (var i = 0; i < state.ledgers.length; i++) {
      total += state.ledgers[i].changes.length + state.ledgers[i].requests.length;
    }
    var narrows = narrowOnlyWithChanges();
    for (var ni = 0; ni < narrows.length; ni++) {
      total += narrows[ni].changes.length;
    }
    for (var ri = 0; ri < state.ruleEdits.length; ri++) {
      var re = state.ruleEdits[ri];
      if (re && !re.attached && !re.converted) total++;
    }
    return total + pendingKeyframes().length;
  }

  function activeSelection() {
    if (state.selection && state.selection.length > 0) return state.selection.slice();
    if (state.selectedElement) return [state.selectedElement];
    return [];
  }

  function isInSelection(element) {
    if (!element) return false;
    for (var i = 0; i < state.selection.length; i++) {
      if (state.selection[i] === element) return true;
    }
    return false;
  }

  function clearSelectionOutlines() {
    if (state.outlineRaf) {
      cancelAnimationFrame(state.outlineRaf);
      state.outlineRaf = 0;
    }
    if (state.outlineContainer && state.outlineContainer.parentNode) {
      state.outlineContainer.parentNode.removeChild(state.outlineContainer);
    }
    state.outlineContainer = null;
  }

  // Only geometry and temporary visual probes follow the inert stand-in.
  // Selection, source lookup and history always refer to the page node.
  function visualTarget(el) {
    return extensions.layout ? extensions.layout.visualTarget(el) : el;
  }

  // Keep the selection intact while an editor owns the on-page controls.
  var handleOwner;
  function claimHandles(el) {
    function change(owner) {
      handleOwner = owner;
      var transform = window.__devtool_transform;
      if (transform && transform.suppressHandles) transform.suppressHandles(owner && owner.element);
      updateSelectionOutlines();
    }
    var claim = { element: el };
    change(claim);
    return function() { if (handleOwner === claim) change(null); };
  }

  function updateSelectionOutlines() {
    var sel = targetMembers(), losses = targetLosses();
    updateTargetLabel(sel, losses);
    sel = sel.slice(0, SELECTION_CAP);
    if (!state.isOpen || sel.length === 0) {
      clearSelectionOutlines();
      return;
    }
    var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    if (!mount) return;
    if (!state.outlineContainer || !state.outlineContainer.isConnected) {
      var cont = document.createElement('div');
      cont.id = '__devtool-selection-outlines';
      cont.style.cssText = [
        'position: fixed',
        'top: 0',
        'left: 0',
        'width: 0',
        'height: 0',
        'pointer-events: none',
        'z-index: ' + SE_Z.overlay
      ].join(';');
      mount.appendChild(cont);
      state.outlineContainer = cont;
    }
    var container = state.outlineContainer;
    container.innerHTML = '';
    for (var i = 0; i < sel.length; i++) {
      var el = sel[i];
      if (!el || !el.isConnected || typeof el.getBoundingClientRect !== 'function') continue;
      var rect = visualTarget(el).getBoundingClientRect();
      var box = document.createElement('div');
      box.setAttribute('data-selection-outline', '1');
      if (i === 0) box.setAttribute('data-primary', '1');
      box.style.cssText = [
        'position: fixed',
        'left: ' + rect.left + 'px',
        'top: ' + rect.top + 'px',
        'width: ' + rect.width + 'px',
        'height: ' + rect.height + 'px',
        'box-sizing: border-box',
        'border: ' + (i === 0 ? '2px solid #2563eb' : '2px dashed #6366f1'),
        'background: rgba(99, 102, 241, 0.06)',
        'pointer-events: none',
        'border-radius: 2px'
      ].join(';');
      if (losses.has(el)) {
        box.dataset.targetOverridden = losses.get(el).selector;
        box.style.border = '2px dashed #d97706';
      }
      container.appendChild(box);
      if ((!handleOwner || handleOwner.element !== el) && !state.editTarget && sel.length === 1 && state.scope === 'base') {
        var grip = document.createElement('button');
        grip.textContent = '⠿';
        grip.title = 'Drag to move in the layout';
        grip.setAttribute('aria-label', grip.title);
        grip.setAttribute('data-layout-move-grip', '');
        grip.style.cssText = 'position:fixed;box-sizing:border-box;padding:0;width:20px;height:20px;border:1px solid white;border-radius:4px;pointer-events:auto;touch-action:none;cursor:grab;color:white;background:' + TOKENS.colors.primary;
        grip.addEventListener('pointerdown', startLayoutDrag);
        box.appendChild(grip);
        placeLayoutGrip(grip, rect, mount, visualTarget(el));
      }
    }
  }

  // Keep the grip outside the content whenever the viewport and UI allow.
  function placeLayoutGrip(grip, rect, mount, target) {
    var size = 20;
    var obstacles = [];
    if (state.panel && state.panel.isConnected) obstacles.push(state.panel.getBoundingClientRect());
    var pal = mount && mount.querySelector ? mount.querySelector('#__devtool-palette') : null;
    if (!pal) pal = document.getElementById('__devtool-palette');
    if (pal && pal.getClientRects && pal.getClientRects().length) obstacles.push(pal.getBoundingClientRect());
    // Includes the round offset handle (data-transform-handle="move").
    var handles = mount.querySelectorAll('[data-transform-handle]');
    for (var h = 0; h < handles.length; h++) {
      if (handles[h].getClientRects().length) obstacles.push(handles[h].getBoundingClientRect());
    }
    function pick(candidates, blocked) {
      return window.__devtool_page.bestPlacement([target], candidates, size, size,
        window.innerWidth, window.innerHeight, blocked);
    }
    var inside = { x: rect.left + 6, y: rect.top + 6 };
    var pos = pick([
      { x: rect.left - 28, y: rect.top },
      { x: rect.left, y: rect.top - 22 },
      { x: rect.right - size, y: rect.top - 22 },
      { x: rect.left, y: rect.top - 28 },
      { x: rect.right - size, y: rect.top - 28 },
      { x: rect.left, y: rect.bottom + 8 }
    ], obstacles.concat(rect)) || pick([
      inside, { x: rect.right - size - 6, y: inside.y },
      { x: inside.x, y: rect.bottom - size - 6 },
      { x: rect.right - size - 6, y: rect.bottom - size - 6 }
    ], obstacles) || inside;
    grip.style.left = pos.x + 'px';
    grip.style.top = pos.y + 'px';
  }

  function scheduleOutlineUpdate() {
    if (state.outlineRaf) return;
    state.outlineRaf = requestAnimationFrame(function() {
      state.outlineRaf = 0;
      updateSelectionOutlines();
    });
  }

  function updatePanelHeader() {
    if (!state.panel) return;
    renderPanelTitle(state.panel, state.selector);
  }

  function renderPanelTitle(panel, selector) {
    var disp = panel.querySelector('[data-selector-display]');
    var count = panel.querySelector('[data-selection-count]');
    if (!disp || !count) return;
    count.hidden = state.selection.length < 2;
    count.textContent = count.hidden ? '' : state.selection.length + ' selected';
    var primary = state.selectedElement;
    if (!primary) {
      disp.textContent = 'No selection';
      disp.title = '';
      return;
    }
    disp.textContent = displayName(primary, selector);
    disp.title = selector || disp.textContent;
  }

  var extensions = Object.create(null);
  var extensionLoads = Object.create(null);
  var layersOpen = false;

  // Extension boundary. Readers return live selection, scope and panel state.
  // select follows Re-select. queueMove takes serializable change data plus
  // local apply/restore callbacks which never enter the attachment. The rest
  // are shared panel primitives, selector and source lookup, and notices.
  // Effects share the CSS tokenizer, visual guards and scoped preview path.
  // change reads a snapshot for the current scope. commitProperties groups sibling
  // longhands in one history step. A move continues through the handle's override store
  // and queueResize so undo restores the previous override and move note.
  // savedOff keeps disabled functions available after Attach clears the queue.
  // watchMenu owns dismissal and refresh after history navigation.
  function pendingKeyframes() {
    return extensions && extensions.keyframes ? extensions.keyframes.pending() : [];
  }

  function openKeyframes(anchor, name) {
    var el = state.selectedElement;
    Promise.all([loadExtension('keyframes'), loadExtension('effects')]).then(function(apis) {
      if (anchor.isConnected && el === state.selectedElement) apis[0].open(anchor, name, apis[1]);
    }, function() { /* loadExtension already displayed the error */ });
  }

  function commitParentStyle(parent, property, value) {
    if (state.scope !== 'base' || state.editTarget || getSelection().length !== 1 ||
        state.selectedElement.parentElement !== parent || isElementLockedByFrame(parent) ||
        (state.frameClient && state.frameClient.active)) return false;
    applyMultiStyleEdit([parent], property, [value], undefined, undefined,
      { commitStep: true, parentEditChild: state.selectedElement });
    return true;
  }

  function extensionHost() {
    return {
      overlayZ: SE_Z.panel - 1, sheetLabel: sheetLabel, parseColor: parseColor, formatColor: formatRgbOrRgba,
      openKeyframes: openKeyframes, scopedOid: scopedOid,
      keyframeNotice: function(text) { showNotice('warning', 'Keyframes', text); },
      keyframeBlocked: function(el, property) {
        return el.style.getPropertyPriority(property) === 'important' || hasAnyImportantRuleForElement(el, property);
      },
      keyframeAllowed: function() {
        return !state.editTarget && activeSelection().length === 1 && editScopeLabel() === 'inline' &&
          !(state.frameClient && state.frameClient.active) && !isElementLockedByFrame(state.selectedElement);
      },
      recordKeyframes: function(step) {
        state.history.push({ id: nextHistoryId(), keyframes: step });
        state.redo = [];
        updateAttachButton();
      },
      resetKeyframes: function(record) {
        state.history = state.history.filter(function(e) { return !e.keyframes || e.keyframes.record !== record || e.attached; });
        state.redo = state.redo.filter(function(e) { return !e.keyframes || e.keyframes.record !== record; });
        updateAttachButton();
      },
      wins: declarationWins, chooseWidth: chooseWidth,
      widthRules: function(el, prop, entries, visit) {
        return findWinningRuleForElement(el, prop, '', false, entries, visit).unreadable;
      },
      ui: ui, css: cssApi, groups: groupSegmentItems, segments: splitTopLevelCommas,
      readValue: readVisualSourceValue, openGuard: runVisualOpenGuard, emitGuard: runVisualEmitGuard,
      scopeCondition: scopeCondition, scopeLabel: editScopeLabel, getScoped: getScopedValue, setScoped: setScopedValue,
      // Hover replay reuses forced-state selectors and the scoped rule map.
      flushScoped: flushScoped, containerMatches: containerMatches, hoverCss: pageStateCss, forceAttribute: FORCE_STATE_ATTR, oidAttribute: SCOPE_OID_ATTR,
      hasHover: function(el) {
        var rules = scopedRules[el.getAttribute(SCOPE_OID_ATTR)];
        return !!(rules && rules[':hover'] && Object.keys(rules[':hover']).length);
      },
      change: function(prop) {
        return snapshotLedger([prop], editScopeLabel()).changes.map(function(c) { return c.change; })[0];
      },
      savedOff: function(prop) {
        return getSavedShadowModel(state.selectedElement, prop, editScopeLabel()) || [];
      },
      canGroupMask: function() {
        return !state.editTarget && getSelection().length === 1 && !(state.frameClient && state.frameClient.active);
      },
      commitProperties: commitExtensionProperties,
      commitIsolation: function(parent, value) {
        return commitParentStyle(parent, 'isolation', value);
      },
      commitPerspective: function(parent) {
        return commitParentStyle(parent, 'perspective', '800px');
      },
      commitMove: queueResize,
      watchMenu: function(close, refresh) {
        if (state.activeMenuCloser) state.activeMenuCloser(false);
        state.activeMenuCloser = close;
        state.activeShadowRefresh = refresh;
        return function() {
          if (state.activeMenuCloser === close) state.activeMenuCloser = null;
          if (state.activeShadowRefresh === refresh) state.activeShadowRefresh = null;
        };
      },
      selectedElement: function() { return state.selectedElement; },
      visualTarget: visualTarget,
      claimHandles: claimHandles,
      selection: getSelection, isOpen: isOpen, scope: function() { return state.scope; },
      panel: function() { return state.panel; },
      select: function(el) {
        reselectElement(el, safeGenerateSelector(el), generateXPath(el), captureElementScreenshot(el));
      },
      queueMove: function(element, change, apply, restore, valid) {
        moveChecks.set(change, valid);
        return queueRequests([{ element: element, change: change, apply: apply, restore: restore }]);
      },
      endCopyPreview: endMovePreview,
      previewChanged: notifyTransformMoved,
      setSurfacesPassThrough: setSurfacesPassThrough,
      popoverClose: popoverClose, styleIconButton: styleIconButton,
      placeMenu: placeMenu, TOKENS: TOKENS, SE_Z: SE_Z, createSection: createSection,
      safeGenerateSelector: safeGenerateSelector, authoredSourceFor: authoredSourceFor,
      singleClass: singleClass, scanUtilities: scanUtilities,
      walk: walkReadableRules, splitSelectors: splitSelectorList, escapeIdent: escapeCssIdent, authored: authoredSource, sheets: allPageStyleSheets,
      longhands: SHORTHAND_LONGHANDS, shorthands: shorthandsFor,
      normalize: normaliseCssValueViaSheet, color: parseColor,
      grid: {
        source: readVisualSourceValue, openGuard: runVisualOpenGuard, emitGuard: runVisualEmitGuard,
        trackGuard: makeGridGuardOpts, addTrack: withGridTrack, sizes: parseResolvedTrackSizes, gap: readResolvedGapPx,
        overlay: createGridOverlay, panel: gridPanel, limit: GRID_OVERLAY_MAX_TRACKS,
        menu: function(close, refresh) {
          if (close && state.activeMenuCloser) state.activeMenuCloser(false);
          state.activeMenuCloser = close;
          state.activeGridRefresh = refresh;
        },
        commit: function(property, value) {
          applyInlineStyleEdit(property, value, undefined, undefined, { commitStep: true });
          refreshRowForProperty(property);
        },
        locked: function(el) { return (state.frameClient && state.frameClient.active) || isElementLockedByFrame(el); },
        assign: function(children, values) {
          if ((state.frameClient && state.frameClient.active) || children.some(isElementLockedByFrame)) return false;
          applyMultiStyleEdit(children, 'grid-area', values, undefined, undefined,
            { commitStep: true, gridParent: state.selectedElement });
          return true;
        }
      },
      detectReactComponent: detectReactComponent,
      showNotice: function(root, text) {
        showNotice('warning', 'Layout move', text);
        if (!root) return;
        var alert = root.querySelector('[data-layout-notice]') || document.createElement('div');
        alert.setAttribute('data-layout-notice', '');
        alert.setAttribute('role', 'alert');
        alert.style.cssText = 'padding:6px;font-size:12px;flex-shrink:0';
        alert.textContent = text;
        root.insertBefore(alert, root.firstChild);
      }
    };
  }

  // A grid shorthand can have an empty inline value even though one of
  // its longhands is set. Keep those declarations with the undo snapshot.
  function gridDeclarations(el, prop) {
    var list = [];
    var axes = prop === 'grid-area' ? ['grid-column', 'grid-row'] : [prop];
    axes.forEach(function(axis) {
      [axis + '-start', axis + '-end'].forEach(function(name) {
        var value = el.style.getPropertyValue(name);
        if (value) list.push([name, value, el.style.getPropertyPriority(name)]);
      });
    });
    return list;
  }

  function restoreGridDeclarations(el, list) {
    if (list) list.forEach(function(item) { el.style.setProperty(item[0], item[1], item[2]); });
  }

  // Replace conflicting placement previews without resetting a rule edit.
  function takePlacement(name) {
    var label = editScopeLabel(), el = state.selectedElement;
    var snapshot = snapshotLedger([name], label);
    var old = label === 'inline' ? el.style.getPropertyValue(name) : getScopedValue(el, label, name);
    var orig = snapshot.originals[name + '|' + label];
    if (label !== 'inline') setScopedValue(el, label, name, '');
    else if (orig) {
      el.style.setProperty(name, orig.inline || '');
      restoreGridDeclarations(el, orig.gridDeclarations);
    }
    restoreLedger([name], label, { changes: [], originals: {} });
    refreshRowForProperty(name);
    return { property: name, before: old, ledgerSnap: snapshot };
  }

  // Removing a motion layer can shorten several parallel longhand lists.
  // Reuse multi-edit snapshots for the affected (element, property) pairs.
  function commitExtensionProperties(prop, edits) {
    var subs = [], targets = getSelection();
    edits.forEach(function(edit) {
      var single = state.editTarget || (edits.length === 1 && !edit.tracksNote) || (state.frameClient && state.frameClient.active);
      var options = single ? { commitStep: true } : { collect: subs };
      if (edit.tracksNote) options.tracksNote = edit.tracksNote;
      // Redo supplies the saved layer model on the history subentry.
      if (edit.off || edit.shadowModel) {
        options.shadowModel = edit.off || edit.shadowModel;
        options.prevShadowModel = getSavedShadowModel(state.selectedElement, edit.property, editScopeLabel()) || [];
      }
      if (single) {
        applyInlineStyleEdit(edit.property, edit.value, undefined, undefined, options);
      } else {
        var replaced = edit.replace && edit.replace.map(takePlacement);
        var previousCount = subs.length;
        if (replaced && replaced.length) options.forceQueue = true;
        applyMultiStyleEdit(targets, edit.property, targets.map(function() { return edit.value; }),
          undefined, undefined, options);
        if (edit.tracksNote && subs.length > previousCount) {
          var part = subs[subs.length - 1];
          part.tracksNote = edit.tracksNote;
          part.replaced = replaced;
        }
      }
      refreshRowForProperty(edit.property);
    });
    if (!subs.length) return;
    if (!state.redoing) state.redo = [];
    state.history.push({ id: nextHistoryId(), multi: true, longhands: true, property: prop, scope: editScopeLabel(),
      element: state.selectedElement, subs: subs, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
  }

  window.__devtool_style_editor_ext_register = function(name, factory) {
    var pending = extensionLoads[name];
    if (extensions[name]) return;
    try {
      var api = factory(extensionHost());
      if (!api) throw new Error('Missing extension API');
      extensions[name] = api;
      if (pending) pending.resolve(api);
      delete extensionLoads[name];
    } catch (err) {
      if (!pending) throw err;
      pending.fail(err);
    }
  };

  function loadExtension(name) {
    if (extensions[name]) return Promise.resolve(extensions[name]);
    if (extensionLoads[name]) return extensionLoads[name].promise;
    var pending = extensionLoads[name] = {};
    var script = document.createElement('script');
    pending.promise = new Promise(function(resolve, reject) {
      var timer = setTimeout(function() {
        pending.fail(new Error('Timed out loading ' + name));
      }, 15000);
      pending.resolve = function(api) {
        clearTimeout(timer);
        resolve(api);
      };
      pending.fail = function(err) {
        if (extensionLoads[name] !== pending) return;
        delete extensionLoads[name];
        clearTimeout(timer);
        script.remove();
        reject(err);
        console.error('[StyleEditor] Could not load ' + name, err);
        var msg = name.charAt(0).toUpperCase() + name.slice(1) + ' could not load. Try again; reload the page if it keeps failing.';
        var toast = window.__devtool_toast;
        if (toast && typeof toast.error === 'function') toast.error(msg);
        else if (toast && typeof toast.show === 'function') toast.show(msg, 'error');
      };
    });
    try {
      var paths = window.__devtool_style_editor_ext_src;
      if (!paths || !Object.prototype.hasOwnProperty.call(paths, name) || !paths[name]) throw new Error('No extension path');
      script.src = paths[name];
      script.setAttribute('data-devtool-style-editor-ext', name);
      script.onerror = function() { pending.fail(new Error('Could not load ' + script.src)); };
      script.onload = function() { pending.fail(new Error(name + ' did not register')); };
      (document.head || document.documentElement).appendChild(script);
    } catch (err) { pending.fail(err); }
    return pending.promise;
  }

  function updateLayersButton(button) {
    button.setAttribute('aria-pressed', String(layersOpen));
    button.style.background = layersOpen ? TOKENS.colors.primary + '24' : 'none';
  }

  function toggleLayers() {
    var button = this;
    layersOpen = !layersOpen;
    updateLayersButton(button);
    if (!layersOpen) {
      if (extensions.layout) extensions.layout.hide();
      populatePanelContent(state.panel, state.selectedElement);
      return;
    }
    loadExtension('layout').then(function() {
      if (layersOpen && button.isConnected) populatePanelContent(state.panel, state.selectedElement);
    }, function() {
      if (button.isConnected) {
        layersOpen = false;
        updateLayersButton(button);
      }
    });
  }

  function startLayoutDrag(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    var el = state.selectedElement;
    // Keep the first gesture even if the pointer outruns the asset fetch.
    var last, release, cancelled;
    function moved(ev) { last = ev; }
    function ended(ev) { release = ev; detach(); }
    function cancel(ev) {
      if (ev.type === 'keydown' && ev.key !== 'Escape') return;
      ev.stopPropagation();
      cancelled = true;
      detach();
    }
    function detach() {
      window.removeEventListener('pointermove', moved, true);
      window.removeEventListener('pointerup', ended, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('keydown', cancel, true);
    }
    window.addEventListener('pointermove', moved, true);
    window.addEventListener('pointerup', ended, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', cancel, true);
    loadExtension('layout').then(function(layout) {
      detach();
      if (!cancelled && state.isOpen && state.selectedElement === el &&
          state.scope === 'base' && state.selection.length === 1) layout.drag(el, e, last, release);
    }, detach);
  }

  function reselectElement(el, sel, xpath, screenshotId) {
    if (el !== state.selectedElement || state.selection.length > 1) {
      attachPending();
      state.ledgers = [];
    }
    state.editTarget = null;
    state.selection = [el];
    var ledger = getLedger(el, true);
    ledger.selector = sel;
    ledger.xpath = xpath;
    ledger.beforeScreenshotId = screenshotId;
    syncPrimaryLedger();
    state.shadowModels = [];
    updateAttachButton();
    // A new element starts at its base style, not the last one's state.
    setScope('base');
    if (state.panel && state.panelPosition) {
      var moved = avoidElement(state.panelPosition, el);
      if (moved !== state.panelPosition) {
        state.panel.style.left = moved.x + 'px';
        state.panel.style.top = moved.y + 'px';
        fitPanelHeight(state.panel, moved.y);
        state.panelPosition = moved;
        rememberPanelAnchor(state.panel, moved);
        updatePanelGripSide(state.panel, moved.x);
      }
    }
    updatePanelHeader();
    populatePanelContent(state.panel, el);
    updateSelectionOutlines();
    // Every selection path moves the palette and the resize handles to
    // the element (they follow palette-show). state.selectedElement is
    // already el, so the palette's "select" echo does not rebuild us.
    dispatchPaletteShow(el);
  }

  function populatePanelContent(panel, element) {
    var content = panel ? panel.querySelector('#__devtool-style-content') : null;
    if (!content) return;
    content.innerHTML = '';
    state.sections = [];
    if (!element) return;
    if (layersOpen && extensions.layout) {
      extensions.layout.show(content);
      return;
    }
    state.boxModelContainer = renderBoxModel(element, scrollToBoxModelInput);
    content.appendChild(state.boxModelContainer);

    var variables = discoverCSSVariables(element);
    var varUsage = buildVariableUsageMap(element, variables);
    var varSection = renderCSSVariablesSection(variables, varUsage);
    if (varSection) {
      content.appendChild(varSection);
    }

    var computedStyles = extractComputedStyles(element);
    var computedSections = renderComputedStylesSections(computedStyles);
    var tools = disclosure(computedSections);
    content.insertBefore(tools[0], state.boxModelContainer.nextSibling);
    content.insertBefore(tools[1], tools[0].nextSibling);
    for (var csi = 0; csi < computedSections.length; csi++) {
      content.appendChild(computedSections[csi]);
    }

    var reactSection = renderReactComponentSection(element);
    if (reactSection) {
      content.appendChild(reactSection);
    }
    updateFrameLockUI();
  }

  function refreshSelectionUI(opts) {
    if (handleOwner && state.activeMenuCloser) state.activeMenuCloser(false);
    state.editTarget = null;
    syncPrimaryLedger();
    if (!scopeAvailable(state.scope, activeSelection())) setScope('base');
    refreshScopeOptions(state.panel && state.panel.querySelector('#__devtool-style-scope'));
    updatePanelHeader();
    updateAttachButton();
    applyForcedState();
    updateSelectionOutlines();
    if (state.panel && state.selectedElement) {
      populatePanelContent(state.panel, state.selectedElement);
    }
    updateFrameLockUI();
    if (state.selectedElement && !(opts && opts.skipPalette)) {
      dispatchPaletteShow(state.selectedElement);
    }
    try {
      document.dispatchEvent(new CustomEvent('devtool:selection-change', {
        detail: { selection: state.selection.slice(), primary: state.selectedElement }
      }));
    } catch (e) { /* ignore */ }
  }

  // setSelection replaces the selection list (enforcing SELECTION_CAP).
  // Returns true on success, false if refused.
  function setSelection(elements, opts) {
    var list = [];
    var arr = elements || [];
    for (var i = 0; i < arr.length; i++) {
      var el = arr[i];
      if (!el || el.nodeType !== 1 || !el.isConnected) continue;
      if (isAgntDOMNode(el)) continue;
      if (list.indexOf(el) === -1) list.push(el);
    }
    if (list.length > SELECTION_CAP) {
      showNotice(
        'warning',
        'Selection limit reached',
        'Cannot select ' + list.length + ' elements: selection is capped at ' + SELECTION_CAP + '.'
      );
      return false;
    }
    state.selection = list;
    for (var j = 0; j < list.length; j++) {
      getLedger(list[j], true);
    }
    refreshSelectionUI(opts);
    return true;
  }

  function addToSelection(element) {
    if (!element || element.nodeType !== 1 || !element.isConnected) return false;
    if (isAgntDOMNode(element)) return false;
    if (isInSelection(element)) return true;
    if (state.selection.length >= SELECTION_CAP) {
      showNotice(
        'warning',
        'Selection limit reached',
        'Selection is capped at ' + SELECTION_CAP + ' elements (' + state.selection.length + ' selected; cannot add more).'
      );
      return false;
    }
    state.selection.push(element);
    getLedger(element, true);
    refreshSelectionUI();
    return true;
  }

  function removeFromSelection(element) {
    var idx = state.selection.indexOf(element);
    if (idx === -1) return false;
    state.selection.splice(idx, 1);
    refreshSelectionUI();
    return true;
  }

  function narrowSelectionToPrimary(noticeMsg) {
    if (state.selection.length <= 1) return false;
    var prevCount = state.selection.length;
    var primary = state.selection[0];
    state.selection = [primary];
    refreshSelectionUI();
    if (noticeMsg) {
      showNotice('info', 'Selection narrowed', noticeMsg);
    } else {
      showNotice(
        'info',
        'Selection narrowed',
        'Narrowed selection from ' + prevCount + ' elements to primary (' + displayName(primary, state.selector) + ').'
      );
    }
    return true;
  }

  function showAtThisWidth(opts) {
    if (!state.isOpen || !state.selectedElement) return false;
    var label = editScopeLabel();
    var condition = mediaConditionFromScope(state.scope, label);
    if (!condition) return false;
    var primary = state.selectedElement;
    if (!primary) return false;
    if (!targetMembers().length) {
      showNotice('warning', 'Cannot preview', 'No elements match this selector.');
      return false;
    }
    if (activeSelection().concat(targetMembers()).some(hasUnattachedRuleEditMatching)) {
      showNotice('warning', 'Rule edit active', 'Attach or undo the rule edit first');
      return false;
    }
    return openShowAtWidthSession(primary, state.scope, label, condition, opts || {});
  }

  function getSelection() {
    return state.selection.slice();
  }

  function parseNumericUnit(str) {
    var s = String(str === null || str === undefined ? '' : str).trim();
    if (!s || !NUMERIC_VALUE_RE.test(s)) return null;
    var m = /^(-?\d+\.?\d*)(px|rem|em|%|vw|vh)?$/.exec(s);
    if (!m) return null;
    return { num: parseFloat(m[1]), unit: m[2] || '' };
  }

  // readElementPropertyForMulti reads the most authored/current value for one
  // element so multi-select can detect mixed values and mixed units accurately.
  function readElementPropertyForMulti(el, property) {
    if (!el) return '';
    var label = editScopeLabel();
    var ledger = getLedger(el, false);
    if (ledger) {
      for (var i = 0; i < ledger.changes.length; i++) {
        if (ledger.changes[i].property === property && ledger.changes[i].scope === label) {
          return String(ledger.changes[i].current || '').trim();
        }
      }
    }
    if (label !== 'inline') {
      var sv = getScopedValue(el, label, property);
      if (sv) return sv.trim();
      var pending = findActiveRuleEditForElement(el, property);
      if (pending) return pending.current;
    } else {
      var inl = el.style ? el.style.getPropertyValue(property).trim() : '';
      if (inl) return inl;
    }
    if (STRUCTURED_PROPERTIES[property]) {
      if (property === 'font-family') {
        try {
          var fsrc = authoredSourceFor(el, property, label === 'inline' ? '' : label);
          if (fsrc && fsrc.selector && !fsrc.via && fsrc.value && fsrc.value.indexOf('var(') === -1) {
            return fsrc.value.trim();
          }
        } catch (e) { /* fallback */ }
        return rowStyle(el).getPropertyValue(property).trim();
      }
      var vis = readVisualSourceValue(el, property);
      if (vis) return String(vis).trim();
    } else {
      try {
        var src = authoredSourceFor(el, property, label === 'inline' ? '' : label);
        if (src && src.selector && !src.via && src.value && src.value.indexOf('var(') === -1) {
          return src.value.trim();
        }
      } catch (e2) { /* fallback */ }
    }
    return rowStyle(el).getPropertyValue(property).trim();
  }

  function inspectMultiProperty(property) {
    var sel = activeSelection();
    if (state.editTarget) {
      var pending = state.ruleEdits.filter(function(re) { return targetsEdit(re) && re.property === property; });
      var last = pending[pending.length - 1];
      var match = state.editTarget.match;
      var decl = match && readRuleDeclForProp(match.rule, property);
      var chosen = last ? last.current : decl ? decl.value : '';
      if (chosen) {
        var numeric = parseNumericUnit(chosen);
        return { mixed: false, mixedUnits: false, commonUnit: numeric ? numeric.unit : null,
          distinctCount: 1, primaryValue: chosen, values: [chosen] };
      }
    }
    if (sel.length <= 1) {
      var singleVal = sel[0] ? readElementPropertyForMulti(sel[0], property) : '';
      var sp = parseNumericUnit(singleVal);
      return {
        mixed: false,
        mixedUnits: false,
        commonUnit: sp ? sp.unit : null,
        distinctCount: 1,
        primaryValue: singleVal,
        values: [singleVal]
      };
    }
    var values = [];
    var distinctKeys = {};
    var distinctCount = 0;
    var unitsSeen = {};
    var unitCount = 0;
    var allNumeric = true;
    var firstUnit = null;
    for (var i = 0; i < sel.length; i++) {
      var v = readElementPropertyForMulti(sel[i], property);
      values.push(v);
      var parsed = parseNumericUnit(v);
      var key;
      if (!STRUCTURED_PROPERTIES[property] && parsed) {
        if (firstUnit === null) firstUnit = parsed.unit;
        if (!unitsSeen[parsed.unit]) {
          unitsSeen[parsed.unit] = true;
          unitCount++;
        }
        // Keep unit separate so 16px and 1rem are treated as distinct/mixed.
        key = parsed.num + '|' + parsed.unit;
      } else {
        allNumeric = false;
        var norm = normaliseCssValue(property, v);
        key = norm.replace(/\s+/g, ' ').trim();
      }
      if (!distinctKeys[key]) {
        distinctKeys[key] = true;
        distinctCount++;
      }
    }
    return {
      mixed: distinctCount > 1,
      mixedUnits: !allNumeric || unitCount > 1,
      commonUnit: (allNumeric && unitCount === 1) ? firstUnit : null,
      distinctCount: distinctCount,
      primaryValue: values[0] || '',
      values: values
    };
  }

  // Select matching chooser helpers
  function escapeCssIdent(str) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(str);
    return String(str).replace(/([^\w-])/g, '\\$1');
  }

  function queryPageElements(selectorStr) {
    if (!selectorStr) return [];
    var nodes;
    try { nodes = document.querySelectorAll(selectorStr); } catch (e) { return []; }
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      if (!isAgntDOMNode(nodes[i])) out.push(nodes[i]);
    }
    return out;
  }

  // A target never changes the selection or the ledgers that belong to it.
  function targetMembers() {
    return state.editTarget ? queryPageElements(state.editTarget.selector) : activeSelection();
  }

  function targetsEdit(re) {
    var target = state.editTarget;
    return target && !re.converted && re.scope === ruleScope() &&
      (target.match ? target.match.rule === re.rule : selectorKey(re.resolvedSelector) === target.key);
  }

  function targetLosses() {
    var losses = new Map();
    if (!state.editTarget) return losses;
    var refused = state.editTarget.refused;
    if (refused && refused.scope === ruleScope()) {
      refused.losingMembers.forEach(function(el, i) { losses.set(el, refused.overrides[i]); });
    }
    state.ruleEdits.forEach(function(re) {
      if (!re.targeted || !targetsEdit(re)) return;
      re.losingMembers.forEach(function(el, i) { losses.set(el, re.overrides[i]); });
    });
    return losses;
  }

  function updateTargetLabel(members, losses) {
    var button = state.panel && state.panel.querySelector('[data-edit-target]');
    if (!button) return;
    var target = state.editTarget;
    if (state.frameClient && state.frameClient.selector) {
      button.textContent = 'Target · ' + state.frameClient.selector;
      return;
    }
    button.dataset.editTarget = target ? target.kind : 'elements';
    var name = !target ? 'Selected elements' : target.match ?
      ruleLabel(target.match) + ' · ' + sheetLabel(target.match.sheet, target.match.rule) : target.selector;
    button.textContent = 'Target · ' + name + ' · ' + members.length +
      (members.length === 1 ? ' match' : ' matches') +
      (members.length > SELECTION_CAP ? ' · Only the first ' + SELECTION_CAP + ' outlined!' : '') +
      (losses.size ? ' · ' + losses.size + ' overridden' : '');
    button.style.color = members.length > SELECTION_CAP || losses.size ? '#b45309' : TOKENS.colors.text;
  }

  function chooseTarget(target) {
    if (state.activeMenuCloser) state.activeMenuCloser(false);
    if (target) {
      target.selector = canonicalSelector(target.selector);
      target.key = selectorKey(target.selector);
      if (!scopeAvailable(state.scope, queryPageElements(target.selector))) return;
    }
    state.editTarget = target;
    clearRuleLosingBanner();
    applyForcedState();
    updateSelectionOutlines();
    populatePanelContent(state.panel, state.selectedElement);
  }

  function proposedSelectors() {
    var sel = activeSelection(), el = sel[0], choices = [];
    function add(s) { if (s && choices.indexOf(s) < 0) choices.push(s); }
    function cls(name) { return '.' + escapeCssIdent(name); }
    var names = Array.prototype.slice.call(el.classList);
    var common = names.filter(function(name) {
      return sel.every(function(node) { return node.classList.contains(name); });
    });
    add(common.map(cls).join(''));
    common.forEach(function(name) { add(cls(name)); });
    var anchor = el.parentElement;
    while (anchor && !(anchor.classList.length &&
        (anchor.__vueParentComponent || anchor.__vue__ || detectReactComponent(anchor)))) {
      anchor = anchor.parentElement;
    }
    if (anchor) add(cls(anchor.classList[0]));
    else names.some(function(name) {
      if (queryPageElements(cls(name)).length < 2) return false;
      add(cls(name));
      return true;
    });
    if (names.length) add(el.tagName.toLowerCase() + cls(common[0] || names[0]));
    return choices;
  }

  function createTargetButton() {
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.editTarget = 'elements';
    button.textContent = 'Target · Selected elements';
    button.style.cssText = 'flex:none;text-align:left;padding:6px 12px;background:transparent;border:0;cursor:pointer;overflow-wrap:anywhere;font:500 12px system-ui';
    button.onclick = function() {
      var pop = document.createElement('div');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', 'Edit target');
      pop.dataset.targetPopover = '';
      ui.popover(pop, 'Edit target', function() { pop._closeMenu(); button.focus(); }).remove();
      var body = ui.body(pop);
      function heading(text) {
        var h = body.appendChild(document.createElement('h3'));
        h.style.cssText = 'margin:0;font:600 12px/16px system-ui;color:inherit';
        h.textContent = text;
      }
      function option(kind, text, pick) {
        var b = document.createElement('button');
        b.type = 'button';
        b.dataset.targetKind = kind;
        b.textContent = text;
        b.style.cssText = 'text-align:left;font:inherit;color:inherit;cursor:pointer;padding:5px;background:transparent;border:1px solid ' + TOKENS.colors.border + ';border-radius:4px;overflow-wrap:anywhere';
        b.onclick = pick;
        body.appendChild(b);
        return b;
      }
      heading('Selected elements');
      option('elements', 'Edit individually', function() { chooseTarget(null); });
      heading('A selector');
      var input = document.createElement('input');
      input.dataset.targetSelector = '';
      input.placeholder = 'Type a selector';
      input.setAttribute('aria-label', 'CSS selector');
      if (state.editTarget) input.value = state.editTarget.selector;
      body.appendChild(input);
      var error = document.createElement('span');
      error.setAttribute('role', 'alert');
      error.hidden = true;
      error.style.color = '#b45309';
      body.appendChild(error);
      function submit() {
        var selector = input.value.trim();
        try { document.querySelectorAll(selector); }
        catch (e) { error.hidden = false; error.textContent = 'Invalid CSS selector'; return; }
        chooseTarget({ kind: 'selector', selector: selector });
      }
      input.onkeydown = function(e) {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
      };
      option('selector', 'Use selector', submit);
      proposedSelectors().forEach(function(selector) {
        option('selector', selector, function() { chooseTarget({ kind: 'selector', selector: selector }); });
      });
      heading('A rule');
      var list = findCandidateRulesForSelection('');
      list.candidates.forEach(function(match) {
        var b = option('rule', ruleLabel(match) + ' · ' + match.sheetName, function() {
          chooseTarget({ kind: 'rule', selector: match.resolvedSelector, match: match });
        });
        if (match.disabledReason) { b.disabled = true; b.title = match.disabledReason; }
      });
      if (list.unreadable) body.appendChild(ui.caption(list.unreadable + ' stylesheets could not be read'));
      var losses = targetLosses();
      if (losses.size) heading('Overridden on');
      losses.forEach(function(loss) {
        body.appendChild(ui.caption(loss.element + ' · ' + loss.selector + ' wins · ' + loss.sheet));
      });
      mountRuleEditDialog(pop, button);
    };
    return button;
  }

  // Browsers serialize selectorText, but some CSSOM implementations retain
  // author spacing. Preserve escapes and strings, including attribute values.
  function selectorKey(selector) {
    return selector.trim().replace(/\\(?:[\da-f]{1,6}\s?|.)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\s*([,>+~])\s*|\s+/gi,
      function(token, combinator) { return combinator || (/^\s/.test(token) ? ' ' : token); });
  }

  function canonicalSelector(selector) {
    try {
      var sheet = new CSSStyleSheet();
      sheet.insertRule(selector + '{}', 0);
      return sheet.cssRules[0].selectorText;
    } catch (e) { return selector; }
  }

  // Keep CSSRule identity stable when flushScoped rebuilds element previews.
  var targetStyle;
  function isTargetSheet(sheet) { return targetStyle && sheet === targetStyle.sheet; }

  function insertTargetRule(selector, scope) {
    if (!targetStyle || !targetStyle.isConnected) {
      targetStyle = document.createElement('style');
      targetStyle.id = '__devtool_scoped_targets';
      document.head.appendChild(targetStyle);
    }
    var sheet = targetStyle.sheet;
    var written = splitSelectorList(selector).map(function(part) {
      return part.trim() + scopeState(scope);
    }).join(', ');
    var css = written + ' {}';
    if (scope.charAt(0) === '@') css = scopeCondition(scope) + ' { ' + css + ' }';
    var index = sheet.insertRule(css, sheet.cssRules.length);
    var outer = sheet.cssRules[index];
    return scope.charAt(0) === '@' ? outer.cssRules[0] : outer;
  }

  function discardEmptyTargetRule(rule) {
    if (!targetStyle || !targetStyle.sheet || rule.style.length) return;
    var sheet = targetStyle.sheet;
    for (var i = 0; i < sheet.cssRules.length; i++) {
      var outer = sheet.cssRules[i];
      if (outer === rule || (outer.cssRules && outer.cssRules[0] === rule)) {
        sheet.deleteRule(i);
        return;
      }
    }
  }

  function selectorMatch(selector, scope) {
    var key = selectorKey(selector), found;
    var info = walkReadableRules(function(ctx) {
      if (!ruleInScope(ctx, scope)) return;
      var base = scopeSelectorForRule(ctx, scope);
      if (!base || selectorKey(base) !== key) return;
      if (splitSelectorList(ctx.resolvedSelector).length !== splitSelectorList(base).length) return;
      found = Object.assign({}, ctx, { scope: scope, selector: ctx.writtenSelector,
        resolvedSelector: base, nestedIn: ctx.parentSelector });
    });
    if (!found) {
      var rule = insertTargetRule(selector, scope);
      var loc = isRuleInDocument(rule);
      found = Object.assign({}, loc, { scope: scope, selector: rule.selectorText,
        resolvedSelector: scopeSelectorForRule(loc, scope) });
    }
    found.unreadable = info.unreadable;
    return found;
  }

  function placementEvidence(members, property, scope) {
    var winner = findWinningRuleForElement(members[0], property, scope, true);
    if (winner.rule && !isTargetSheet(winner.sheet)) return winner;
    var best = null, count = 0;
    walkReadableRules(function(ctx) {
      if (isTargetSheet(ctx.sheet) || !ctx.rule.style.length ||
          !(ruleInScope(ctx, scope) || ruleInScope(ctx, ''))) return;
      var selector = (ruleInScope(ctx, scope) && scopeSelectorForRule(ctx, scope)) || scopeSelectorForRule(ctx, '');
      if (!selector) return;
      var n = members.filter(function(el) { return matchesSelectorSafe(el, selector); }).length;
      if (n > count) { count = n; best = ctx; }
    });
    return best;
  }

  function placementText(evidence, map) {
    if (!evidence) return "no readable stylesheet styles these elements; put it with the component's styles";
    var sheet = evidence.sheet;
    var node = sheet.ownerNode || Array.prototype.find.call(document.querySelectorAll('style'), function(n) { return n.sheet === sheet; });
    var scan = scanUtilities();
    var info = scan.sheets.get(sheet);
    if (evidence.generated || (info && info.marker) || scan.rules.some(function(ctx) {
      return ctx.sheet === sheet && ctx.utilities;
    }) || /tailwindcss|tailwind[.-]|\.generated\./i.test(sheet.href || (node && node.textContent))) {
      return "in the project's own CSS file because the matching stylesheet contains generated or utility styles";
    }
    var mapped = map && map.file && map.line;
    if (!mapped && sheet.href) {
      return "in the project's own CSS file because the matching stylesheet's source could not be verified";
    }
    var where = mapped ? map.file + ':' + map.line : sheetLabel(evidence.sheet, evidence.rule);
    return 'in ' + where + ' after ' + (mapped && map.selector || evidence.writtenSelector) +
      ' (the rule that styles these elements)' + (mapped ? ", from the stylesheet's source map" : '');
  }

  function describeLosses(re) {
    re.overrides = re.losingMembers.map(function(el) {
      var winner = findWinningRuleForElement(el, re.property, re.scope, true);
      var inline = !re.scope && el.style.getPropertyValue(re.property) &&
        (!winner.important || el.style.getPropertyPriority(re.property) === 'important');
      return { element: el.id ? '#' + escapeCssIdent(el.id) : safeGenerateSelector(el),
        selector: inline ? 'inline style' : winner.rule && winner.rule !== re.rule ? winner.selector : 'unknown rule',
        sheet: inline ? 'style attribute' : winner.rule && winner.rule !== re.rule ? winner.sheetName : 'unavailable' };
    });
  }

  function editTargetProperty(property, value, opts) {
    var target = state.editTarget, members = targetMembers();
    var anchor = state.panel.querySelector('[data-edit-target]');
    if (!members.length || members.some(isElementLockedByFrame)) {
      showNotice('warning', 'Cannot preview edit', members.length ? 'A match is open in responsive mode.' : 'No elements match this selector.');
      return;
    }
    function commit(mode) {
      if (target !== state.editTarget) return;
      var match;
      try { match = target.match || selectorMatch(target.selector, ruleScope()); }
      catch (e) { showNotice('warning', 'Cannot preview selector', e.message); return; }
      target.refused = null;
      var result = applyRuleEditCore(match, property, value, {
        targeted: true, overlapMode: mode, gesture: opts && opts.gesture
      });
      if (!result.ok) {
        discardEmptyTargetRule(match.rule);
        if (result.losingMembers) {
          target.refused = { property: property, scope: ruleScope(), losingMembers: result.losingMembers };
          describeLosses(target.refused);
          updateSelectionOutlines();
          return;
        }
        showNotice('warning', 'Cannot preview rule edit', result.reason);
      }
    }
    function proceed() {
      if (findOverlappingPerElementChanges(members, property).length) {
        openRuleOverlapDialog(anchor, property, target.selector, commit);
      } else commit('');
    }
    // Typing a selector explicitly chooses its whole match set. A rule
    // picked by name still needs the shared-rule breadth confirmation.
    var confirm = target.match && checkUtilityConfirmNeeded(target.match, activeSelection());
    if (confirm && confirm.needed && target.confirmedCount !== members.length) {
      openRuleUtilityConfirmDialog(anchor, confirm, function() { target.confirmedCount = members.length; proceed(); });
    } else proceed();
  }

  function openSelectMatchingChooser(tickAll) {
    if (!state.isOpen || !state.panel || !state.selectedElement) return;
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);

    var primary = state.selectedElement;
    var tag = primary.tagName ? primary.tagName.toLowerCase() : '';
    var classes = Array.prototype.slice.call(primary.classList || []).filter(function(c) {
      return c && c.indexOf('__devtool') !== 0;
    });

    var anchor = state.panel.querySelector('[data-select-matching]') || state.panel;
    var chooser = document.createElement('div');
    chooser.setAttribute('data-select-matching-chooser', '1');
    chooser.setAttribute('role', 'dialog');
    chooser.setAttribute('aria-label', 'Select matching elements');
    chooser.tabIndex = -1;
    chooser.style.cssText = [
      'position: fixed',
      'z-index: ' + (SE_Z.panel + 2),
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.md,
      'box-shadow: 0 8px 24px rgba(0,0,0,0.18)',
      'padding: 10px 12px',
      'min-width: 220px',
      'max-width: 300px',
      'display: flex',
      'flex-direction: column',
      'gap: 6px',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'outline: none'
    ].join(';');

    var heading = document.createElement('div');
    heading.style.cssText = 'font-weight: 600; font-size: 12px;';
    heading.textContent = 'Select matching';
    chooser.appendChild(heading);

    var listEl = document.createElement('div');
    listEl.style.cssText = 'display: flex; flex-direction: column; gap: 4px; max-height: 200px; overflow-y: auto;';
    listEl.setAttribute('data-popover-scroll', '');
    chooser.appendChild(listEl);

    var checkboxes = [];

    function addOption(kind, token, selectorPart) {
      var count = queryPageElements(selectorPart).length;
      var row = document.createElement('label');
      row.setAttribute('data-match-option', token);
      row.style.cssText = 'display: flex; align-items: center; gap: 6px; cursor: pointer; padding: 2px 4px; border-radius: 4px;';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!tickAll;
      cb.setAttribute('data-match-kind', kind);
      cb.setAttribute('data-match-token', token);
      cb.setAttribute('data-match-count', String(count));
      var nameSpan = document.createElement('span');
      nameSpan.style.cssText = 'flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px;';
      nameSpan.textContent = token;
      var countSpan = document.createElement('span');
      countSpan.setAttribute('data-match-item-count', '1');
      countSpan.style.cssText = 'font-family: ui-monospace, monospace; font-size: 11px; color: ' + TOKENS.colors.textMuted + ';';
      countSpan.textContent = String(count);
      row.appendChild(cb);
      row.appendChild(nameSpan);
      row.appendChild(countSpan);
      listEl.appendChild(row);
      checkboxes.push({ cb: cb, kind: kind, selectorPart: selectorPart });
    }

    if (tag) addOption('tag', tag, tag);
    for (var ci = 0; ci < classes.length; ci++) {
      addOption('class', '.' + classes[ci], '.' + escapeCssIdent(classes[ci]));
    }

    var countRow = document.createElement('div');
    countRow.setAttribute('data-select-matching-count', '1');
    countRow.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.textMuted + '; padding-top: 2px;';
    chooser.appendChild(countRow);

    var noticeRow = document.createElement('div');
    noticeRow.setAttribute('data-select-matching-notice', '1');
    noticeRow.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.error + '; display: none;';
    chooser.appendChild(noticeRow);

    var actionsRow = document.createElement('div');
    actionsRow.style.cssText = 'display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px;';

    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-select-matching-cancel', '1');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.cssText = [
      'padding: 4px 10px', 'font-size: 11px', 'background: transparent',
      'color: ' + TOKENS.colors.textMuted, 'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm, 'cursor: pointer'
    ].join(';');

    var applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.setAttribute('data-select-matching-apply', '1');
    applyBtn.textContent = 'Select';
    applyBtn.style.cssText = [
      'padding: 4px 10px', 'font-size: 11px', 'background: ' + TOKENS.colors.primary,
      'color: ' + TOKENS.colors.textInverse, 'border: none',
      'border-radius: ' + TOKENS.radius.sm, 'cursor: pointer', 'font-weight: 600'
    ].join(';');

    actionsRow.appendChild(cancelBtn);
    actionsRow.appendChild(applyBtn);
    chooser.appendChild(actionsRow);

    function currentMatches() {
      var tagSel = '';
      var clsSel = '';
      for (var i = 0; i < checkboxes.length; i++) {
        if (!checkboxes[i].cb.checked) continue;
        if (checkboxes[i].kind === 'tag') tagSel = checkboxes[i].selectorPart;
        else clsSel += checkboxes[i].selectorPart;
      }
      var combined = tagSel + clsSel;
      if (!combined) return [];
      return queryPageElements(combined);
    }

    function updateCount() {
      var matched = currentMatches();
      if (matched.length > SELECTION_CAP) {
        countRow.textContent = matched.length + ' matching (cap is ' + SELECTION_CAP + ')';
        noticeRow.textContent = 'Cannot select ' + matched.length + ' elements: selection is capped at ' + SELECTION_CAP + '.';
        noticeRow.style.display = 'block';
      } else {
        countRow.textContent = matched.length + ' matching';
        noticeRow.textContent = '';
        noticeRow.style.display = 'none';
      }
      applyBtn.disabled = matched.length === 0;
    }

    for (var bi = 0; bi < checkboxes.length; bi++) {
      checkboxes[bi].cb.addEventListener('change', updateCount);
    }
    updateCount();

    var outsideDown = null;
    function closeChooser(restoreFocus) {
      if (chooser.parentNode) chooser.parentNode.removeChild(chooser);
      if (outsideDown) {
        document.removeEventListener('mousedown', outsideDown, true);
        outsideDown = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-select-matching');
      }
      if (state.activeMenuCloser === closeChooser) state.activeMenuCloser = null;
      if (restoreFocus && anchor && typeof anchor.focus === 'function') {
        try { anchor.focus(); } catch (e) { /* ignore */ }
      }
    }

    chooser._closeMenu = function() { closeChooser(true); };
    chooser.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeChooser(true);
      }
    });
    cancelBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      closeChooser(true);
    });
    applyBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      var matched = currentMatches();
      if (matched.length === 0) return;
      if (matched.length > SELECTION_CAP) {
        noticeRow.textContent = 'Cannot select ' + matched.length + ' elements: selection is capped at ' + SELECTION_CAP + '.';
        noticeRow.style.display = 'block';
        showNotice('warning', 'Selection limit reached', noticeRow.textContent);
        return;
      }
      // Keep the current primary first when it is part of the match.
      var pIdx = matched.indexOf(primary);
      if (pIdx > 0) {
        matched.splice(pIdx, 1);
        matched.unshift(primary);
      }
      closeChooser(false);
      setSelection(matched);
    });

    state.panel.appendChild(chooser);
    state.activeMenuCloser = closeChooser;
    placeMenu(anchor, chooser, state.panel);

    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('style-editor-select-matching', function() {
        closeChooser(true);
      });
    }

    outsideDown = function(e) {
      var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path) {
        if (path.indexOf(chooser) !== -1 || path.indexOf(anchor) !== -1) return;
      } else if (chooser.contains(e.target) || anchor.contains(e.target)) {
        return;
      }
      closeChooser(false);
    };
    document.addEventListener('mousedown', outsideDown, true);
  }

  window.addEventListener('scroll', scheduleOutlineUpdate, true);
  window.addEventListener('resize', scheduleOutlineUpdate);

  // Notify the indicator (shell frame under always-wrap, else this window)
  // that inspect-mode open/close state changed, so its inspect button can
  // re-render without polling isOpen() every second.
  function notifyInspectState() {
    try {
      var fn = window.__devtool_indicator_syncInspect;
		if (!fn) { fn = window.__devtool_context.shellExport('__devtool_indicator_syncInspect'); }
      if (typeof fn === 'function') fn();
    } catch (e) { /* cross-origin parent — nothing to notify */ }
  }

  // Clamp panel width to [PANEL_MIN_WIDTH, PANEL_MAX_WIDTH]
  function clampPanelWidth(w) {
    if (typeof w !== 'number' || isNaN(w)) return PANEL_DEFAULT_WIDTH;
    return Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, Math.round(w)));
  }

  // Apply panel width and narrow-layout attribute (< 400px)
  function applyPanelWidth(panel, width) {
    var w = clampPanelWidth(width);
    var changedLayout = (state.panelWidth < PANEL_NARROW_THRESHOLD) !== (w < PANEL_NARROW_THRESHOLD);
    state.panelWidth = w;
    if (panel) {
      panel.style.width = w + 'px';
      if (w < PANEL_NARROW_THRESHOLD) {
        panel.setAttribute('data-narrow', '1');
      } else {
        panel.removeAttribute('data-narrow');
      }
      if (changedLayout) {
        var labels = panel.querySelectorAll('[data-gradient-summary]');
        for (var i = 0; i < labels.length; i++) updateGradientLabel(labels[i]);
      }
    }
    return w;
  }

  // Determine which edge faces the page: left when panel centre is in the
  // right half of the viewport, otherwise right.
  function panelGripSide(posX) {
    var center = posX + state.panelWidth / 2;
    return center > window.innerWidth / 2 ? 'left' : 'right';
  }

  // Position the panel's resize grip on the edge facing the page
  function updatePanelGripSide(panel, posX) {
    if (!panel) return;
    var grip = panel.querySelector('[data-panel-grip]');
    if (!grip) return;
    var x = typeof posX === 'number' ? posX : (state.panelPosition ? state.panelPosition.x : (parseFloat(panel.style.left) || 0));
    var side = panelGripSide(x);
    grip.setAttribute('data-panel-grip', side);
    if (side === 'left') {
      grip.style.left = '0';
      grip.style.right = 'auto';
    } else {
      grip.style.left = 'auto';
      grip.style.right = '0';
    }
  }

  // Load persisted panel position and width from localStorage
  function loadPosition() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        var pos = JSON.parse(saved);
        if (pos && typeof pos === 'object') {
          if (typeof pos.w === 'number' && !isNaN(pos.w)) {
            state.panelWidth = clampPanelWidth(pos.w);
          }
          if (typeof pos.x === 'number' && typeof pos.y === 'number') {
            return pos;
          }
        }
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  // Save panel position and width to localStorage
  function savePosition(x, y, w) {
    try {
      var width = typeof w === 'number' && !isNaN(w) ? clampPanelWidth(w) : state.panelWidth;
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ x: x, y: y, w: width }));
    } catch (e) { /* ignore */ }
  }

  // Clamp position within viewport bounds
  // The panel is at least PANEL_MIN_H tall where it is placed; below that
  // its top moves up. fitPanelHeight caps its height at what is left of the
  // viewport under its top, so the footer (Attach) never leaves the window.
  var PANEL_MIN_H = 240;
  // The launcher belongs to the shell in framed mode. Map its live rect
  // into content pixels, including the shell's zoom and frame inset.
  function launcher() {
    var context = window.__devtool_context;
    var shell = context && context.shell && context.shell();
    var owner = shell || window;
    var root = owner.__devtoolGetMountRoot ? owner.__devtoolGetMountRoot() : owner.document;
    var ring = root.querySelector('#__devtool-activity-ring');
    return ring && ring.parentNode;
  }

  function panelBounds(x) {
    var bounds = { top: 0, bottom: window.innerHeight - 8 };
    var bug = launcher();
    if (!bug) return bounds;
    var r = bug.getBoundingClientRect();
    if (!r.width || !r.height) return bounds;
    var scale = 1, left = 0, top = 0;
    if (bug.ownerDocument !== document) {
      var frame = window.__devtool_context.contentFrame();
      if (!frame || !frame.offsetWidth) return bounds;
      var box = frame.getBoundingClientRect();
      if (!box.width) return bounds;
      scale = box.width / frame.offsetWidth;
      left = box.left + frame.clientLeft * scale;
      top = box.top + frame.clientTop * scale;
    }
    if (x >= (r.right - left) / scale + 8 || x + state.panelWidth <= (r.left - left) / scale - 8) return bounds;
    var above = (r.top - top) / scale - 8, below = (r.bottom - top) / scale + 8;
    // A dragged launcher near the top leaves more room below it.
    if (above < PANEL_MIN_H && bounds.bottom - below > above) bounds.top = Math.max(0, below);
    else bounds.bottom = Math.min(bounds.bottom, above);
    return bounds;
  }

  function clampPosition(x, y) {
    var panelW = state.panelWidth;
    x = Math.max(0, Math.min(x, window.innerWidth - panelW));
    var bounds = panelBounds(x);
    y = Math.max(bounds.top, Math.min(y, bounds.bottom - PANEL_MIN_H));
    return { x: x, y: y };
  }

  function fitPanelHeight(panel, y, sheetHeight) {
    if (!panel) return;
    var room = Math.max(0, panelBounds(parseFloat(panel.style.left) || 0).bottom - y);
    var cap = Math.max(Math.round(window.innerHeight * 0.7), sheetHeight || 0);
    panel.style.maxHeight = Math.min(cap, room) + 'px';
  }

  // Keep the preferred inset and top independent of temporary viewport
  // clamps (including the narrow viewport during a full-page screenshot).
  function rememberPanelAnchor(panel, pos) {
    var right = panelGripSide(pos.x) === 'left';
    panel._anchor = { right: right, inset: right ? window.innerWidth - state.panelWidth - pos.x : pos.x, y: pos.y };
  }

  function resizePanel() {
    var panel = state.panel;
    if (!panel) return;
    refreshWidths();
    if (editScopeLabel().indexOf('@media ') === 0) updateScopeNote();
    var anchor = panel._anchor;
    if (!anchor) { refitPanel(); return; }
    var x = anchor.right ? window.innerWidth - state.panelWidth - anchor.inset : anchor.inset;
    var pos = clampPosition(x, anchor.y);
    var target = visualTarget(state.selectedElement);
    if (target) {
      var r = target.getBoundingClientRect();
      var bottom = Math.min(panelBounds(pos.x).bottom, pos.y + Math.round(window.innerHeight * 0.7));
      if (pos.x < r.right && pos.x + state.panelWidth > r.left && pos.y < r.bottom && bottom > r.top) {
        pos = avoidElement(pos, state.selectedElement);
      }
    }
    state.panelPosition = pos;
    refitPanel();
    panel._syncMenus();
  }

  function refitPanel() {
    var panel = state.panel;
    if (!panel) return;
    var pos = clampPosition(state.panelPosition.x, state.panelPosition.y);
    state.panelPosition = pos;
    panel.style.left = pos.x + 'px';
    panel.style.top = pos.y + 'px';
    fitPanelHeight(panel, pos.y);
    updatePanelGripSide(panel, pos.x);
  }

  // Default position: right side of viewport, vertically centered
  function defaultPosition() {
    var x = window.innerWidth - state.panelWidth - 20;
    var y = Math.round((window.innerHeight - 400) / 2);
    return clampPosition(x, y);
  }

  // displayName: what the panel's title shows for the element: its tag with
  // id and classes (h1.hero-title), the way a designer names it; the full
  // selector stays in the tooltip and in what the AI gets.
  function displayName(element, selector) {
    if (!element || !element.tagName) return selector || '';
    var name = element.tagName.toLowerCase();
    if (element.id) name += '#' + element.id;
    var cls = Array.prototype.slice.call(element.classList || []).filter(function(c) { return c.indexOf('__devtool') !== 0; }).slice(0, 3);
    if (cls.length) name += '.' + cls.join('.');
    return name === element.tagName.toLowerCase() && selector ? selector : name;
  }

  // Keep the saved position when clear. Compare full-height placements so
  // moving down never wins just by shrinking the editor to its minimum.
  function avoidElement(pos, element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return pos;
    var target = visualTarget(element);
    var r = target.getBoundingClientRect();
    var cs = getComputedStyle(target);
    var columns = /grid$/.test(cs.display) && parseResolvedTrackSizes(cs.gridTemplateColumns);
    var lines = [], areas = [];
    if (columns && columns.length) {
      var line = r.left + target.clientLeft + (parseFloat(cs.paddingLeft) || 0);
      columns.slice(0, GRID_OVERLAY_MAX_TRACKS).forEach(function(size) {
        line += size;
        if (line < r.right) lines.push(line);
        line += parseFloat(cs.columnGap) || 0;
      });
      if (cs.gridTemplateAreas && cs.gridTemplateAreas !== 'none') {
        areas = Array.prototype.slice.call(target.children, 0, GRID_OVERLAY_MAX_TRACKS).map(function(child) {
          return child.getBoundingClientRect();
        });
      }
    }
    var width = state.panelWidth, height = Math.round(window.innerHeight * 0.7);
    var right = window.innerWidth - width - 20;
    var bottom = window.innerHeight - height - 8;
    function score(p) {
      var end = p.x + width, base = p.y + height;
      var w = Math.max(0, Math.min(r.right, end) - Math.max(r.left, p.x));
      var h = Math.max(0, Math.min(r.bottom, base) - Math.max(r.top, p.y));
      function spans(x) { return p.x < x + 8 && end > x - 8; }
      var top = p.y < r.top + 8 && base > r.top - 8 &&
        (spans(r.left) || spans((r.left + r.right) / 2) || spans(r.right));
      var edge = spans(r.right) && p.y < r.bottom + 8 && base > r.top - 8;
      // Charge extra for the reading edge, resize targets and lost areas.
      var first = Math.max(0, Math.min(r.left + r.width / 3, end) - Math.max(r.left, p.x));
      var cost = (w + first * 2) * h;
      lines.forEach(function(x, i) { if (spans(x)) cost += h * (i ? 16 : 48); });
      areas.forEach(function(a) {
        if (a.left >= p.x && a.right <= end && a.top >= p.y && a.bottom <= base) cost += a.width * a.height;
      });
      return { top: top, area: cost, edge: edge };
    }
    var best = score(pos);
    if (!best.area && !best.top && !best.edge) return pos;
    [clampPosition(right, 8), clampPosition(right, bottom),
      clampPosition(20, pos.y), clampPosition(20, 8), clampPosition(20, bottom)].forEach(function(candidate) {
      var next = score(candidate);
      if (next.area !== best.area ? next.area < best.area :
          next.top !== best.top ? !next.top : best.edge && !next.edge) {
        pos = candidate;
        best = next;
      }
    });
    return pos;
  }

  // Generate XPath for an element
  function generateXPath(element) {
    if (element.id) {
      return '//*[@id="' + element.id + '"]';
    }

    var path = '';
    var node = element;

    while (node && node.nodeType === Node.ELEMENT_NODE) {
      var index = 0;
      var sibling = node.previousSibling;

      while (sibling) {
        if (sibling.nodeType === Node.ELEMENT_NODE && sibling.nodeName === node.nodeName) {
          index++;
        }
        sibling = sibling.previousSibling;
      }

      var tagName = node.nodeName.toLowerCase();
      var pathIndex = index > 0 ? '[' + (index + 1) + ']' : '';
      path = '/' + tagName + pathIndex + path;

      node = node.parentNode;
    }

    return path;
  }

  // Capture a screenshot of the given element's bounding rect via the binary
  // WebSocket pipeline. Returns the context ID synchronously; the actual PNG
  // bytes are sent asynchronously. Falls back to full-page capture when no
  // element is provided. Returns null when capture prerequisites are missing.
  function captureElementScreenshot(element) {
    if (typeof html2canvas === 'undefined') {
      return null;
    }

    var core = getCore();
    if (!core || !core.ws) return null;

    var ws = core.ws();
    if (!ws || ws.readyState !== WebSocket.OPEN) return null;

    var id = 'ctx_' + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);

    // Calculate capture region from element bounding rect (absolute coords)
    var opts = {
      allowTaint: true,
      useCORS: true,
      logging: false,
      scrollX: 0,
      scrollY: 0,
      windowWidth: document.documentElement.scrollWidth,
      windowHeight: document.documentElement.scrollHeight
    };

    if (element) {
      var rect = visualTarget(element).getBoundingClientRect();
      opts.x = rect.left + window.scrollX;
      opts.y = rect.top + window.scrollY;
      opts.width = rect.width;
      opts.height = rect.height;
    }

    html2canvas(document.body, opts).then(function(canvas) {
      canvas.toBlob(function(blob) {
        if (!blob) return;
        blob.arrayBuffer().then(function(buf) {
          var wsNow = core.ws();
          if (!wsNow || wsNow.readyState !== WebSocket.OPEN) return;
          var idBytes = new TextEncoder().encode(id);
          var frame = new Uint8Array(1 + idBytes.length + buf.byteLength);
          frame[0] = idBytes.length;
          frame.set(idBytes, 1);
          frame.set(new Uint8Array(buf), 1 + idBytes.length);
          wsNow.send(frame.buffer);
        });
      }, 'image/png');
    });

    return id;
  }

  // Start element selection mode.
  // Creates a hover-to-select overlay with crosshair cursor, highlight box,
  // and tooltip showing the CSS selector. On click, captures element reference,
  // selector, xpath, and triggers a "before" screenshot, then calls onSelect.
  // While picking, agnt's own floating surfaces (the panel, the palette)
  // step aside: they fade and stop taking the pointer, so an element they
  // cover can be hovered and picked. Restored when the pick ends.
  function setSurfacesPassThrough(on, opacity) {
    var root = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document;
    var els = [state.panel, root.querySelector ? root.querySelector('#__devtool-palette') : null];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el) continue;
      if (on) {
        if (el.dataset.agntPassThrough === '1') continue;
        el.dataset.agntPassThrough = '1';
        el.dataset.agntPrevOpacity = el.style.opacity || '';
        el.dataset.agntPrevPointer = el.style.pointerEvents || '';
        el.style.opacity = opacity || '0.2';
        el.style.pointerEvents = 'none';
      } else if (el.dataset.agntPassThrough === '1') {
        el.style.opacity = el.dataset.agntPrevOpacity;
        el.style.pointerEvents = el.dataset.agntPrevPointer;
        delete el.dataset.agntPassThrough;
        delete el.dataset.agntPrevOpacity;
        delete el.dataset.agntPrevPointer;
      }
    }
  }

  function startSelection(onSelect) {
    if (state.selecting) return;
    state.selecting = true;
    setSurfacesPassThrough(true);

    var overlay = document.createElement('div');
    overlay.id = '__devtool-style-overlay';
    overlay.style.cssText = [
      'position: fixed',
      'top: 0',
      'left: 0',
      'right: 0',
      'bottom: 0',
      'z-index: ' + SE_Z.critical,
      'cursor: crosshair',
      'background: rgba(99, 102, 241, 0.05)'
    ].join(';');

    var highlight = document.createElement('div');
    highlight.id = '__devtool-style-highlight';
    highlight.style.cssText = [
      'position: absolute',
      'border: 2px solid #6366f1',
      'background: rgba(99, 102, 241, 0.1)',
      'pointer-events: none',
      'border-radius: 4px',
      'display: none'
    ].join(';');
    overlay.appendChild(highlight);

    var tooltip = document.createElement('div');
    tooltip.id = '__devtool-style-tooltip';
    tooltip.style.cssText = [
      'position: absolute',
      'background: #1e293b',
      'color: white',
      'padding: 4px 8px',
      'border-radius: 6px',
      'font-size: 11px',
      'font-family: ui-monospace, monospace',
      'white-space: nowrap',
      'pointer-events: none',
      'display: none'
    ].join(';');
    overlay.appendChild(tooltip);

    var instructions = document.createElement('div');
    instructions.style.cssText = [
      'position: fixed',
      'bottom: 20px',
      'left: 50%',
      'transform: translateX(-50%)',
      'background: #1e293b',
      'color: white',
      'padding: 10px 20px',
      'border-radius: 9999px',
      'font-size: 13px',
      'font-weight: 500',
      'box-shadow: 0 10px 40px rgba(0,0,0,0.15)',
      // critical, not 2147483648: that literal overflows int32 and browsers
      // clamp it anyway; the bar renders above overlay siblings by DOM order.
      'z-index: ' + SE_Z.critical
    ].join(';');
    instructions.textContent = 'Click an element to inspect \u2022 Shift+click to add/remove \u2022 ESC to finish';
    overlay.appendChild(instructions);

    var hoveredElement = null;
    // rAF-batch layout reads triggered by mousemove. The mousemove handler
    // only records the latest cursor coords; the real work (elementFromPoint
    // + getBoundingClientRect) runs once per animation frame. rafId is
    // cancelled by the teardown hook attached to the overlay.
    var rafId = 0;
    var pendingMove = null;

    function hitTest(x, y) {
      overlay.style.pointerEvents = 'none';
      var el = document.elementFromPoint(x, y);
      overlay.style.pointerEvents = 'auto';
      if (!el || (el.id && el.id.indexOf('__devtool') === 0) || isAgntDOMNode(el)) return null;
      return el;
    }

    function processPendingMove() {
      rafId = 0;
      var move = pendingMove;
      pendingMove = null;
      if (!move) return;

      var el = hitTest(move.x, move.y);
      if (!el) {
        highlight.style.display = 'none';
        tooltip.style.display = 'none';
        hoveredElement = null;
        return;
      }

      hoveredElement = el;
      var rect = el.getBoundingClientRect();

      highlight.style.display = 'block';
      highlight.style.left = rect.left + 'px';
      highlight.style.top = rect.top + 'px';
      highlight.style.width = rect.width + 'px';
      highlight.style.height = rect.height + 'px';

      var selector = getUtils().generateSelector(el);
      tooltip.textContent = selector;
      tooltip.style.display = 'block';
      tooltip.style.left = Math.min(rect.left, window.innerWidth - 200) + 'px';
      tooltip.style.top = Math.max(rect.top - 28, 5) + 'px';
    }

    overlay.addEventListener('mousemove', function(e) {
      pendingMove = { x: e.clientX, y: e.clientY };
      if (rafId) return; // coalesce multiple mousemove events into one frame
      rafId = requestAnimationFrame(processPendingMove);
    });

    overlay.__devtoolCancelRaf = function() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pendingMove = null;
    };

    function updatePickingInstructions() {
      var n = state.selection.length;
      if (n > 0) {
        instructions.textContent = n + ' selected \u2022 Shift+click to add/remove \u2022 ESC to finish';
      } else {
        instructions.textContent = 'Click an element to inspect \u2022 Shift+click to add/remove \u2022 ESC to finish';
      }
    }

    overlay.addEventListener('click', function(e) {
      e.preventDefault();
      e.stopPropagation();

      var element = hoveredElement;
      if (!element && (typeof e.clientX === 'number' || typeof e.clientY === 'number')) {
        element = hitTest(e.clientX || 0, e.clientY || 0);
      }
      if (!element) return;

      if (e.shiftKey) {
        if (isInSelection(element)) {
          removeFromSelection(element);
        } else {
          addToSelection(element);
        }
        updatePickingInstructions();
        return;
      }

      var selector = getUtils().generateSelector(element);
      var xpath = generateXPath(element);

      // Remove overlay before screenshot so it does not appear in the capture
      removeOverlay();

      var screenshotId = captureElementScreenshot(element);

      if (typeof onSelect === 'function') {
        onSelect(element, selector, xpath, screenshotId);
      }
    });

    function finishOnEscape() {
      removeOverlay();
      if (state.isOpen && !state.panel) {
        if (state.selection.length > 0 && state.selectedElement) {
          showPanel(state.selectedElement, state.selector);
          dispatchPaletteShow(state.selectedElement);
        } else {
          state.isOpen = false;
        }
      }
    }

    function handleEscape(e) {
      if (e.key === 'Escape') {
        finishOnEscape();
      }
    }

    function removeOverlay() {
      state.selecting = false;
      setSurfacesPassThrough(false);
      if (typeof overlay.__devtoolCancelRaf === 'function') {
        overlay.__devtoolCancelRaf();
      }
      if (overlay.parentNode) {
        overlay.parentNode.removeChild(overlay);
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-select');
      }
      document.removeEventListener('keydown', handleEscape);
      state.overlay = null;
      state.escapeHandler = null;
    }

    // Escape via the shared overlay stack (top-most surface only); the
    // document listener is the fallback when ui-tokens failed to load.
    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('style-editor-select', function() {
        finishOnEscape();
      });
    } else {
      document.addEventListener('keydown', handleEscape);
      state.escapeHandler = handleEscape;
    }
    state.overlay = overlay;
    // Mount into the devtool shadow root when available; elementFromPoint
    // hit-testing still resolves page elements (pointer-events toggling).
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(overlay);
  }

  // Chrome can carry :focus-visible through a scripted focus after a
  // prevented pointer press (including a layout drag).
  var keyboardFocus = false;
  function trackFocusInput(e) {
    keyboardFocus = e.type === 'keydown';
    if (state.panel) state.panel.toggleAttribute('data-keyboard-focus', keyboardFocus);
  }
  window.addEventListener('keydown', trackFocusInput, true);
  window.addEventListener('pointerdown', trackFocusInput, true);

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

    if (keyboardFocus) panel.setAttribute('data-keyboard-focus', '');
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
      // Scrolling an item into view keeps it clear of the 12px edge fades.
      '#__devtool-style-panel [data-ui-kit=body] { scroll-padding-block: 14px; }',
      '#__devtool-style-panel [data-popover-close][hidden] { display: none !important; }',
      '#__devtool-style-panel [data-scroll-fade]:not([data-ui-kit=body])::after { content: ""; display: block; position: sticky; bottom: 0; height: 12px; flex: none; margin-top: calc(-12px - var(--fade-gap)); pointer-events: none; background: linear-gradient(transparent, ' + TOKENS.colors.surface + '); }',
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
      '#__devtool-style-panel[data-narrow] [data-property-row] [data-row-break] + [data-row-aux] { margin-left: auto; }'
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
    setupResizeGrip(grip, panel);
    panel.appendChild(grip);

    applyPanelWidth(panel, state.panelWidth);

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
    renderPanelTitle(titleBar, selector);

    // Select matching button
    var selectMatchingBtn = createTitleButton(ICONS.selectMatching, 'Select matching', function(e) {
      if (e && e.stopPropagation) e.stopPropagation();
      openSelectMatchingChooser(false);
    });
    selectMatchingBtn.setAttribute('data-select-matching', '1');
    titleBar.appendChild(selectMatchingBtn);

    // Pin button
    var pinBtn = createTitleButton(ICONS.pin, 'Pin panel open', function() {
      state.pinned = !state.pinned;
      pinBtn.innerHTML = state.pinned ? ICONS.pinFilled : ICONS.pin;
      pinBtn.style.color = state.pinned ? TOKENS.colors.primary : TOKENS.colors.textMuted;
      pinBtn.title = state.pinned ? 'Unpin panel' : 'Pin panel open';
    });
    titleBar.appendChild(pinBtn);

    var layersBtn = createTitleButton('Layers', 'Layers', toggleLayers);
    layersBtn.setAttribute('data-layers-button', '');
    layersBtn.onmouseleave = function() { updateLayersButton(layersBtn); };
    updateLayersButton(layersBtn);
    titleBar.appendChild(layersBtn);

    // Re-select button
    var reselectBtn = createTitleButton(ICONS.reselect, 'Re-select element', function() {
      if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
      startSelection(reselectElement);
    });
    titleBar.appendChild(reselectBtn);

    // Close button
    var closeBtn = createTitleButton(ICONS.close, 'Close', function() {
      close();
    });
    titleBar.appendChild(closeBtn);

    panel.appendChild(titleBar);
    var slot = document.createElement('div');
    slot.dataset.paletteSlot = '';
    slot.style.cssText = 'display:none;flex:0 0 36px';
    panel.appendChild(slot);
    panel.appendChild(createScopeBar());
    var ladder = ui.toolbar();
    ladder.dataset.widthLadder = '';
    ladder.style.cssText += 'display:none;height:auto;padding:4px 8px';
    panel.appendChild(ladder);
    function inspectProperty(e) {
      var row = e.target.closest('[data-property-row]');
      if (row && row.dataset.propertyRow !== widthProperty) {
        widthProperty = row.dataset.propertyRow;
        refreshWidths();
      }
    }
    // Capture: the content box stops click propagation, and a row's editor
    // button must still move the ladder to that row's property.
    panel.addEventListener('focusin', inspectProperty, true);
    panel.addEventListener('click', inspectProperty, true);
    panel.appendChild(createTargetButton());
    var summary = document.createElement('div');
    summary.setAttribute('data-rule-summary', '1');
    summary.style.cssText = 'white-space: pre-wrap; overflow-wrap: anywhere; padding: 4px 12px; font-size: 11px; overflow: auto; max-height: 72px';
    summary.hidden = true;
    panel.appendChild(summary);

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
    panel.appendChild(frameLockBanner);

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

    // Fixed menus do not follow the panel on a drag or a content resize.
    // Fit the outer sheet first, then any menu anchored inside it.
    panel._syncMenus = function() {
      Array.prototype.forEach.call(panel.querySelectorAll('[data-menu-mode]'), function(menu) {
        if (menu.dataset.uiKit === 'popover' && menu.dataset.menuMode === 'sheet') fitSheet(menu, content.getBoundingClientRect());
        else if (menu._anchorEl && panel.contains(menu._anchorEl)) placeMenu(menu._anchorEl, menu, panel);
        else if (menu._closeMenu) menu._closeMenu();
      });
    };
    if (window.ResizeObserver) new ResizeObserver(panel._syncMenus).observe(content);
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
    attachBtn.textContent = 'Attach Changes (0)';
    attachBtn.onclick = function() { attachStyleEdits(); };
    attachBtn.onmouseenter = function() { attachBtn.style.background = TOKENS.colors.primaryDark; };
    attachBtn.onmouseleave = function() { attachBtn.style.background = TOKENS.colors.primary; };
    bottomBar.appendChild(attachBtn);

    // Design a new component beside the selected element, on the page.
    if (window.__devtool_board && window.__devtool_board.designBeside) {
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
      besideBtn.textContent = 'Design here';
      besideBtn.title = 'Draw a new component before, after or inside this element. Style changes you have not attached stay on the page.';
      besideBtn.addEventListener('click', function() {
        var chosen = state.selectedElement;
        if (!chosen || !chosen.isConnected) return;
        close();
        window.__devtool_board.designBeside(chosen);
      });
      bottomBar.appendChild(besideBtn);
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
      resetAllVariables();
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
    setupDrag(titleBar, panel);
    panel.addEventListener('keydown', onSelectAllKey);

    return panel;
  }

  // Create a small title bar button
  function styleIconButton(button) {
    button.style.cssText = 'box-sizing:border-box;width:24px;height:24px;flex:none;padding:0;' +
      'font:12px/1 system-ui;cursor:pointer;border-radius:4px;border:1px solid ' + TOKENS.colors.border +
      ';background:' + TOKENS.colors.surface + ';color:' + TOKENS.colors.text;
    button.setAttribute('aria-label', button.title);
  }

  // Popover controls are shared with the on-demand editors. All styling
  // stays on the nodes so a page's stylesheet need not know about the kit.
  var ui = (function(c) {
    var sans = 'system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    var mono = 'ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace';
    var shadow = '0 8px 24px rgba(15,23,42,.14),0 1px 3px rgba(15,23,42,.08)';
    var box = 'box-sizing:border-box;min-width:24px;min-height:24px;max-width:100%;';
    var control = box + 'height:28px;padding:0 8px;border:1px solid #8795a8;border-radius:6px;background:' +
      c.surface + ';color:' + c.text + ';font:400 12px/16px ' + sans + ';font-variant-numeric:tabular-nums;';
    var stack = 'display:flex;flex-direction:column;gap:8px;min-width:0;';
    var row = 'display:flex;align-items:center;gap:8px;min-width:0;';
    var ellipsis = 'flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;';
    var checker = 'repeating-conic-gradient(#cbd5e1 0% 25%,#fff 0% 50%) 0 0 / 8px 8px';
    function make(tag, part, css, text) {
      var el = document.createElement(tag);
      if (part) el.setAttribute('data-ui-kit', part);
      if (css) el.style.cssText = css;
      if (text) el.textContent = text;
      if (tag === 'button') el.type = 'button';
      return el;
    }
    function focus(root) {
      function ring(e) {
        var el = e.target;
        if (!el.matches('button,input,select')) return;
        var field = el.closest('[data-ui-kit="field"]');
        if (el.type === 'range') el = el.parentNode;
        var on = e.type === 'focusin';
        if (field) {
          field.style.borderColor = on ? c.primary : '#8795a8';
          field.style.boxShadow = on ? '0 0 0 2px rgba(79,70,229,.28)' : '';
        } else {
          if (on) el._restOutline = el.style.outline;
          el.style.outline = on ? '2px solid ' + c.primary : el._restOutline || '';
          el.style.outlineOffset = '1px';
        }
      }
      root.addEventListener('focusin', ring);
      root.addEventListener('focusout', ring);
    }
    function button(text, fn) {
      var b = make('button', 'button', control + 'cursor:pointer;font-weight:500;white-space:nowrap;', text);
      if (fn) b.onclick = function(e) { e.stopPropagation(); fn(e); };
      return b;
    }
    function iconButton(title, glyph, fn, large) {
      var b = button('', fn), size = large ? 28 : 24;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('data-ui-kit', 'icon');
      b.style.cssText = box + 'width:' + size + 'px;height:' + size + 'px;flex:none;border:0;border-radius:4px;' +
        'cursor:pointer;padding:0;background:transparent;color:#475569;line-height:0';
      var paths = { close: 'M3 3l8 8M11 3l-8 8', back: 'M6 2L1 7l5 5M1 7h12',
        grip: 'M5 3h.1M9 3h.1M5 7h.1M9 7h.1M5 11h.1M9 11h.1' };
      b.innerHTML = '<svg aria-hidden="true" viewBox="0 0 14 14" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="' + paths[glyph] + '"/></svg>';
      var danger = glyph === 'close' && !large;
      b.onmouseenter = function() {
        b.style.background = danger ? '#fef2f2' : '#f1f5f9';
        b.style.color = danger ? '#b91c1c' : c.text;
      };
      b.onmouseleave = function() { b.style.background = 'transparent'; b.style.color = '#475569'; };
      return b;
    }
    function strip(part, height, bg) {
      return make('div', part, row + 'gap:6px;box-sizing:border-box;flex:none;height:' + height +
        'px;padding:0 12px;background:' + bg + ';border-bottom:1px solid ' + c.border);
    }
    function popoverHeader(title, onClose) {
      var head = strip('header', 40, c.surface);
      head.appendChild(make('span', '', ellipsis + 'font:600 13px/18px ' + sans, title));
      var close = iconButton('Close', 'close', function() { onClose(true); }, true);
      close.setAttribute('data-popover-close', '');
      head.appendChild(close);
      return head;
    }
    function toolbar() { return strip('toolbar', 36, c.surfaceAlt); }
    function popover(pop, title, close) {
      pop.setAttribute('data-ui-kit', 'popover');
      pop.style.cssText = 'position:fixed;box-sizing:border-box;display:flex;flex-direction:column;width:336px;' +
        'max-height:440px;overflow-wrap:anywhere;outline:none;background:' + c.surface + ';color:' + c.text +
        ';font:400 12px/16px ' + sans + ';border:1px solid #cbd5e1;border-radius:10px;box-shadow:' + shadow +
        ';z-index:' + (SE_Z.panel + 1);
      focus(pop);
      pop.appendChild(popoverHeader(title, close));
      return pop.appendChild(toolbar());
    }
    function body(pop) {
      var list = make('div', 'body', stack + 'flex:1 1 auto;overflow:auto;min-height:0;padding:12px;overscroll-behavior:contain');
      list.setAttribute('data-popover-scroll', '');
      // Keep fades outside the scrolling flex stack. Renderers replace its
      // children, and sticky flex items would affect its gap and scroll range.
      var frame = pop.appendChild(make('div', 'scroll-frame', 'position:relative;display:flex;flex-direction:column;flex:1;min-height:0'));
      frame.appendChild(list);
      ['top', 'bottom'].forEach(function(edge) {
        var fade = make('div', '', 'position:absolute;left:0;right:0;height:12px;pointer-events:none;z-index:1;' +
          edge + ':0;background:linear-gradient(to ' + edge + ',transparent,' + c.surface + ' 85%);box-shadow:inset 0 ' +
          (edge === 'top' ? '1px' : '-1px') + ' 0 ' + c.border);
        fade.setAttribute('data-fade-edge', edge);
        fade.hidden = true;
        frame.appendChild(fade);
      });
      watchMenuScroll(list);
      return list;
    }
    function caption(text) {
      return make('span', 'caption', 'font:400 11px/15px ' + sans + ';color:#59677b', text);
    }
    function swatch(color, size) {
      var s = make('span', 'swatch', 'position:relative;flex:none;border-radius:3px;width:' + size +
        'px;height:' + size + 'px;background:' + checker);
      var fill = s.appendChild(make('span', '', 'position:absolute;inset:0;border-radius:inherit'));
      if (/gradient\(/i.test(color)) fill.style.backgroundImage = color;
      else fill.style.backgroundColor = color;
      return s;
    }
    function colorButton(color, fn) {
      var b = button('', function() { fn(b); });
      b.style.cssText += ';display:flex;align-items:center;gap:4px;flex:1;text-align:left;font-family:' + mono;
      b.appendChild(swatch(color, 16));
      b.appendChild(make('span', '', ellipsis, color));
      b.title = color;
      return b;
    }
    function segmented(values, value, change) {
      var track = make('div', 'segmented', row + 'flex:none;min-width:max-content;gap:2px;border:1px solid #cbd5e1;background:#f1f5f9;border-radius:6px;padding:1px;height:28px;box-sizing:border-box');
      values.forEach(function(v) {
        var b = button(v, function() { if (value !== v) change(v); });
        b.style.cssText += ';min-width:max-content;height:24px;border:none;border-radius:4px;flex:none;' +
          (v === value ? 'font-weight:600;box-shadow:0 1px 2px #0f172a1a' : 'background:transparent;color:#475569');
        b.setAttribute('aria-pressed', String(v === value));
        track.appendChild(b);
      });
      return track;
    }
    var turns = { deg: 360, grad: 400, turn: 1, rad: 2 * Math.PI };
    function convert(value, from, to, property) {
      if (turns[from] && turns[to]) return Number((value * turns[to] / turns[from]).toFixed(6));
      return convertUnit(value, from, to, property);
    }
    function field(o, inSlider) {
      var f = make('div', 'field', control + 'display:flex;align-items:baseline;overflow:hidden;padding:0;flex:1 1 96px');
      var type = 'font:400 12px/16px ' + mono + ';font-variant-numeric:tabular-nums;';
      var input = make('input', 'input', box + type + 'height:26px;min-width:34px;width:0;flex:1;border:0;outline:none;' +
        'padding:0 6px;background:transparent;text-align:right;color:' + c.text);
      input.type = o.text ? 'text' : 'number';
      if (!o.text) input.step = 'any';
      input.value = o.value;
      input.setAttribute('aria-label', o.label || 'Value');
      if (!inSlider && o.onInput) input.oninput = function() { o.onInput(input.value); };
      f.input = f.appendChild(input);
      if (o.units) {
        f.suffix = unitButton(f, o.units, o.unit, o.onUnit);
        f.suffix.setAttribute('aria-label', (o.label || 'Value') + ' unit: ' + (o.unit || 'unitless'));
        f.suffix.style.cssText = box + type + 'min-width:38px;height:26px;flex:none;cursor:pointer;border:0;border-left:1px solid ' +
          c.border + ';background:' + c.surfaceAlt + ';padding:0 4px;color:#475569;outline:none';
      } else if (o.unit) {
        f.suffix = f.appendChild(make('span', '', type + 'color:#59677b;flex:none;padding-right:6px', o.unit));
      }
      if (f.suffix) f.suffix.setAttribute('data-ui-kit', 'suffix');
      return f;
    }
    function sliderField(o) {
      var wrap = make('div', 'slider-field', row + 'flex:1 1 100%');
      if (o.caption) wrap.appendChild(caption(o.caption));
      // Keep native range keyboard and pointer handling. The rail and thumb
      // are siblings because inline styles cannot reach browser pseudo-elements.
      var rail = wrap.appendChild(make('div', 'rail', box + 'height:28px;flex:1;position:relative;border-radius:4px'));
      var track = rail.appendChild(make('div', '', 'position:absolute;inset:12px 7px;background:#cbd5e1;border-radius:4px'));
      var fill = track.appendChild(make('div', '', 'height:4px;border-radius:4px;background:' + c.primary));
      var thumb = track.appendChild(make('div', '', 'position:absolute;top:-5px;margin-left:-7px;box-sizing:border-box;' +
        'width:14px;height:14px;border:2px solid ' + c.primary + ';border-radius:50%;background:' + c.surface));
      var range = make('input', 'slider', box + 'position:absolute;inset:0;height:28px;width:100%;margin:0;opacity:0;cursor:pointer');
      range.type = 'range';
      range.min = o.min;
      range.max = o.max;
      range.step = o.step || 0.1;
      range.value = o.value;
      range.setAttribute('aria-label', o.label);
      wrap.slider = rail.appendChild(range);
      wrap.paint = function() {
        var fraction = (Number(range.value) - o.min) / (o.max - o.min);
        thumb.style.left = fill.style.width = 100 * fraction + '%';
      };
      wrap.paint();
      range.addEventListener('input', wrap.paint);
      wrap.field = wrap.appendChild(field(o, true));
      wrap.field.style.flex = '0 0 96px';
      range.oninput = function() {
        wrap.field.input.value = range.value;
        if (o.onInput) o.onInput(range.value);
      };
      return wrap;
    }

    // Drag state belongs to the list, so drops cannot cross nested lists.
    function reorderGrip(card, grip) {
      var b = iconButton('Drag to reorder or use Alt + Up/Down', 'grip');
      b.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
      b.style.cursor = 'grab';
      b.draggable = true;
      b.onkeydown = function(e) {
        if (!e.altKey || !/^Arrow(Up|Down)$/.test(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        var to = grip.index + (e.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= grip.count) return;
        var parent = card.parentNode;
        grip.move(grip.index, to);
        var target = parent.querySelector(':scope > [data-ui-kit=card] > [data-ui-kit=layer-header] > [data-ui-index="' + to + '"]');
        if (target) target.focus();
      };
      b.setAttribute('data-ui-index', grip.index);
      b.ondragstart = function(e) {
        card.parentNode._moving = grip.index;
        if (e.dataTransfer) e.dataTransfer.setData('text/plain', String(grip.index));
        card.style.borderColor = c.primary;
        card.style.boxShadow = shadow;
      };
      b.ondragend = function() {
        if (card.parentNode) delete card.parentNode._moving;
        card.style.borderColor = '#cbd5e1';
        card.style.boxShadow = '';
      };
      card.ondragover = function(e) {
        var from = card.parentNode._moving;
        if (typeof from !== 'number' || from === grip.index) return;
        e.preventDefault();
        card.style.boxShadow = '0 ' + (from < grip.index ? 2 : -2) + 'px ' + c.primary;
      };
      card.ondragleave = function() { card.style.boxShadow = ''; };
      card.ondrop = function(e) {
        var from = card.parentNode._moving;
        if (typeof from !== 'number') return;
        e.preventDefault();
        delete card.parentNode._moving;
        if (from !== grip.index) grip.move(from, grip.index);
      };
      return b;
    }
    function layerCard(o) {
      var card = make('div', 'card', stack + 'flex:none;background:' + c.surfaceAlt + ';border:1px solid #cbd5e1;border-radius:6px;padding:8px');
      var bar = card.appendChild(make('div', 'layer-header', row + 'height:24px;gap:4px'));
      var on = o.on !== false;
      if (o.grip) card.grip = bar.appendChild(reorderGrip(card, o.grip));
      if (o.color) bar.appendChild(swatch(o.color, 14));
      var title = o.select ? button(o.title, o.select) : make('span', '', '', o.title);
      title.style.cssText = ellipsis + 'font:600 12px/16px ' + sans + ';color:' + c.text;
      if (o.select) title.style.cssText += ';height:24px;min-width:24px;padding:0;border:0;text-align:left;background:transparent;cursor:pointer';
      title.title = o.title;
      if (o.color && /gradient\(/.test(o.color)) title.title = o.color;
      card.label = bar.appendChild(title);
      if (o.toggle) {
        var b = button('', o.toggle);
        b.style.cssText = box + 'width:30px;height:24px;padding:3px 0;flex:none;cursor:pointer;background:transparent;border:0';
        b.setAttribute('role', 'switch');
        b.setAttribute('aria-checked', String(on));
        b.setAttribute('aria-label', 'Toggle ' + o.title);
        var track = b.appendChild(make('span', '', 'display:block;box-sizing:border-box;padding:2px;height:18px;border-radius:9999px;background:' + (on ? c.primary : '#8795a8')));
        track.appendChild(make('span', '', 'display:block;width:14px;height:14px;border-radius:50%;background:white;margin-left:' + (on ? 12 : 0) + 'px'));
        card.toggle = bar.appendChild(b);
      }
      if (o.remove) card.removeButton = bar.appendChild(iconButton('Remove ' + o.title, 'close', o.remove));
      card.body = card.appendChild(make('div', 'layer-body', stack));
      var expanded = on && o.expanded !== false;
      if (o.select) {
        title.setAttribute('aria-expanded', String(expanded));
        title.disabled = !on;
        bar.style.cursor = on ? 'pointer' : 'default';
        bar.onclick = function(e) {
          if (!e.target.closest('button')) title.click();
        };
      }
      if (!on) bar.style.opacity = '0.65';
      if (!expanded) card.body.style.display = 'none';
      return card;
    }
    return { convertUnit: convert, turns: turns, popover: popover, popoverHeader: popoverHeader, toolbar: toolbar, body: body,
      iconButton: iconButton, button: button, segmented: segmented, caption: caption, layerCard: layerCard,
      field: field, sliderField: sliderField, colorButton: colorButton, focus: focus,
      control: control, row: row, stack: stack, shadow: shadow, mono: mono, checker: checker };
  })(TOKENS.colors);

  function popoverClose(parent, close) {
    var button = document.createElement('button');
    button.type = 'button';
    button.title = 'Close';
    button.textContent = '\u00D7';
    button.setAttribute('data-popover-close', '');
    styleIconButton(button);
    button.addEventListener('click', function(ev) {
      ev.stopPropagation();
      close(true);
    });
    parent.appendChild(button);
    return button;
  }

  function createTitleButton(icon, title, onClick) {
    var btn = document.createElement('button');
    btn.style.cssText = [
      'min-width: 24px',
      'min-height: 24px',
      'background: none',
      'border: none',
      'color: ' + TOKENS.colors.textMuted,
      'cursor: pointer',
      'padding: 4px',
      'border-radius: ' + TOKENS.radius.sm,
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'transition: background 0.15s ease, color 0.15s ease',
      'flex-shrink: 0'
    ].join(';');
    btn.innerHTML = icon;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.onclick = onClick;
    btn.onmouseenter = function() {
      btn.style.background = TOKENS.colors.border;
    };
    btn.onmouseleave = function() {
      btn.style.background = 'none';
    };
    return btn;
  }

  // Set up title bar drag behavior (matching indicator.js drag pattern)
  function setupDrag(titleBar, panel) {
    titleBar.addEventListener('mousedown', function(e) {
      if (e.button !== 0) return;
      e.preventDefault();

      var startX = e.clientX;
      var startY = e.clientY;
      var startLeft = panel.offsetLeft;
      var startTop = panel.offsetTop;
      var dragged = false;

      titleBar.style.cursor = 'grabbing';

      function onMove(e) {
        var dx = e.clientX - startX;
        var dy = e.clientY - startY;

        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragged = true;

        if (dragged) {
          var pos = clampPosition(startLeft + dx, startTop + dy);
          panel.style.left = pos.x + 'px';
          panel.style.top = pos.y + 'px';
          fitPanelHeight(panel, pos.y);
          state.panelPosition = pos;
          rememberPanelAnchor(panel, pos);
          updatePanelGripSide(panel, pos.x);
        }
      }

      function onUp() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        scheduleOutlineUpdate();
        try { window.__devtool_core.endDragShield(); } catch (e) { /* optional */ }
        titleBar.style.cursor = 'grab';

        if (dragged && state.panelPosition) {
          savePosition(state.panelPosition.x, state.panelPosition.y, state.panelWidth);
        }
      }

      try { window.__devtool_core.beginDragShield(); } catch (e) { /* optional */ }
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  // Set up horizontal resize drag on the panel edge grip
  function setupResizeGrip(grip, panel) {
    grip.addEventListener('pointerdown', function(e) {
      if (typeof e.button === 'number' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      var startX = e.clientX;
      var startWidth = state.panelWidth;
      var startLeft = state.panelPosition ? state.panelPosition.x : (parseFloat(panel.style.left) || 0);
      var startTop = state.panelPosition ? state.panelPosition.y : (parseFloat(panel.style.top) || 0);
      var startRight = startLeft + startWidth;
      var side = grip.getAttribute('data-panel-grip') || panelGripSide(startLeft);
      var pointerId = e.pointerId;

      if (typeof grip.setPointerCapture === 'function' && typeof pointerId === 'number') {
        try { grip.setPointerCapture(pointerId); } catch (err) { /* ignore */ }
      }
      try { window.__devtool_core.beginDragShield(); } catch (err) { /* optional */ }

      function onMove(ev) {
        var dx = ev.clientX - startX;
        var nextW;
        if (side === 'left') {
          nextW = clampPanelWidth(startWidth - dx);
          var nextLeft = Math.max(0, startRight - nextW);
          applyPanelWidth(panel, nextW);
          panel.style.left = nextLeft + 'px';
          state.panelPosition = { x: nextLeft, y: startTop };
        } else {
          nextW = clampPanelWidth(startWidth + dx);
          applyPanelWidth(panel, nextW);
          state.panelPosition = { x: startLeft, y: startTop };
        }
        refitPanel();
        rememberPanelAnchor(panel, state.panelPosition);
      }

      function onUp() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
        if (typeof grip.releasePointerCapture === 'function' && typeof pointerId === 'number') {
          try { grip.releasePointerCapture(pointerId); } catch (err) { /* ignore */ }
        }
        try { window.__devtool_core.endDragShield(); } catch (err) { /* optional */ }
        var x = state.panelPosition ? state.panelPosition.x : startLeft;
        var y = state.panelPosition ? state.panelPosition.y : startTop;
        updatePanelGripSide(panel, x);
        savePosition(x, y, state.panelWidth);
      }

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  }

  // Borrow room only for the lifetime of the editor. Editors have several
  // close paths (including removal by another editor), all of which detach it.
  function growForSheet(panel, menu, content, panelRect, rect) {
    if (!content || !rect.width || rect.height >= 320 || panel._sheetGrowth) return rect;
    var height = Math.ceil(panelRect.height - rect.height + 320);
    var bounds = panelBounds(panelRect.left);
    var y = Math.min(panelRect.top, Math.max(8, bounds.top, bounds.bottom - height));
    var style = panel.style;
    var top = style.top, maxHeight = style.maxHeight, left = style.left;
    style.top = y + 'px';
    fitPanelHeight(panel, y, height);
    var fittedTop = style.top, fittedMax = style.maxHeight;
    function restore() {
      if (panel.contains(menu)) return;
      observer.disconnect();
      panel._sheetGrowth = null;
      if (style.top !== fittedTop || style.left !== left || style.maxHeight !== fittedMax) return;
      style.top = top;
      style.maxHeight = maxHeight;
    }
    var observer = new MutationObserver(restore);
    observer.observe(panel, { childList: true });
    panel._sheetGrowth = restore;
    return content.getBoundingClientRect();
  }

  function fitSheet(menu, rect) {
    var style = menu.style;
    style.left = rect.left + 'px';
    style.top = rect.top + 'px';
    style.maxWidth = style.width = rect.width + 'px';
    style.maxHeight = style.height = rect.height + 'px';
    if (menu._fitHeader) menu._fitHeader(rect.height);
    if (menu._syncGrid) menu._syncGrid();
  }

  // revealInPanel makes an element inside the panel visible before a menu
  // is placed against it: it opens a folded section or the "Show all"
  // defaults that hold it, then scrolls it into view in the content box. A
  // popover opened from a hidden row (through the API, a shortcut or a
  // test) was placed against a 0x0 rect at the viewport's top-left, above
  // the panel.
  function revealInPanel(el, panelEl) {
    if (!el || !panelEl || !panelEl.contains(el)) return;
    var chain = [];
    for (var n = el; n && n !== panelEl; n = n.parentNode) chain.push(n);
    for (var i = chain.length - 1; i >= 0; i--) {
      var node = chain[i];
      if (!node.style || node.style.display !== 'none') continue;
      if (typeof node.__devtoolReveal === 'function') node.__devtoolReveal();
    }
    var row = el.closest ? el.closest('[data-property-row]') : null;
    var target = row || el;
    if (target.scrollIntoView) target.scrollIntoView({ block: 'nearest' });
    // When both fit, reveal the complete diagram with its labelled corners.
    var content = panelEl.querySelector('#__devtool-style-content');
    var box = state.boxModelContainer;
    if (content && box && content.contains(box) && content.contains(target) &&
        content.scrollTop > 0 && content.scrollTop < box.offsetHeight) {
      var fits = target.getBoundingClientRect().bottom + content.scrollTop <= content.getBoundingClientRect().bottom;
      content.scrollTop = fits ? 0 : box.offsetHeight;
    }
  }

  function placeMenu(anchorEl, menuEl, panelEl) {
    menuEl._anchorEl = anchorEl;
    var pEl = panelEl || state.panel || null;
    // A replacement can open before the removal observer runs.
    if (pEl && pEl._sheetGrowth) pEl._sheetGrowth();
    if (pEl && pEl.contains && pEl.contains(anchorEl)) revealInPanel(anchorEl, pEl);
    var boundsEl = (pEl && pEl.querySelector) ? pEl.querySelector('#__devtool-style-content') : null;
    var cRect = boundsEl ? boundsEl.getBoundingClientRect() : null;
    var pRect = pEl ? pEl.getBoundingClientRect() : null;
    if (!cRect || (cRect.width === 0 && cRect.height === 0 && pRect && (pRect.width > 0 || pRect.height > 0))) {
      cRect = pRect;
    }
    if (!cRect) {
      cRect = {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
        width: window.innerWidth,
        height: window.innerHeight
      };
    }

    if (anchorEl.cssInput) mountEditorCSS(anchorEl, menuEl);

    // Measure at the final width, without a previous sheet's height or Back.
    var existingBack = menuEl.querySelector('[data-menu-back]');
    if (existingBack) existingBack.parentNode.removeChild(existingBack);
    var close = menuEl.querySelector('[data-popover-close]');
    if (close) close.hidden = false;
    var style = menuEl.style;
    if (menuEl.getAttribute('data-menu-mode') === 'sheet') {
      style.height = menuEl._naturalHeight;
      style.maxHeight = menuEl._naturalMaxHeight;
    }
    style.boxSizing = 'border-box';
    style.position = 'fixed';
    style.minWidth = '0';
    // All kit editors own the content box. Only anchored menus need the
    // fit calculation and the fallback Back action below.
    if (menuEl.getAttribute('data-ui-kit') === 'popover') {
      style.overflow = 'hidden';
      cRect = growForSheet(pEl, menuEl, boundsEl, pRect, cRect);
      fitSheet(menuEl, cRect);
      menuEl.setAttribute('data-menu-mode', 'sheet');
      Array.prototype.forEach.call(menuEl.querySelectorAll('[data-popover-scroll]'), watchMenuScroll);
      return { mode: 'sheet', left: cRect.left, top: cRect.top };
    }
    style.left = cRect.left + 'px';
    style.maxWidth = style.width = cRect.width + 'px';
    style.overflowY = 'auto';

    var aRect = anchorEl.getBoundingClientRect();
    var compact = menuEl.hasAttribute('data-unit-menu');
    if (compact) {
      var width = Math.min(cRect.width, Math.max(72, Math.min(96, aRect.width)));
      style.minWidth = Math.min(72, width) + 'px';
      style.maxWidth = '96px';
      style.width = width + 'px';
      style.left = Math.max(cRect.left, Math.min(cRect.right, aRect.right) - width) + 'px';
    }
    var menuH = menuEl.getBoundingClientRect().height;
    var hasBox = aRect.width > 0 || aRect.height > 0;
    var aTop = Math.min(Math.max(aRect.top, cRect.top), cRect.bottom);
    var aBottom = Math.min(Math.max(aRect.bottom, cRect.top), cRect.bottom);
    var spaceBelow = hasBox ? cRect.bottom - aBottom : -1;
    var spaceAbove = hasBox ? aTop - cRect.top : -1;
    var mode;
    var top;
    if (spaceBelow >= menuH) {
      mode = 'below';
      top = aBottom + Math.min(2, spaceBelow - menuH);
    } else if (spaceAbove >= menuH) {
      mode = 'above';
      top = aTop - menuH - Math.min(2, spaceAbove - menuH);
    } else {
      mode = 'sheet';
      top = cRect.top;
      menuEl._naturalHeight = style.height;
      menuEl._naturalMaxHeight = style.maxHeight;
      style.maxHeight = style.height = cRect.height + 'px';
      if (close) close.hidden = true;

      var kitHeader = menuEl.querySelector('[data-ui-kit="header"]');
      var backBtn = kitHeader ? ui.iconButton('Back', 'back', null, true) : document.createElement('button');
      backBtn.type = 'button';
      backBtn.setAttribute('data-menu-back', '1');
      backBtn.setAttribute('aria-label', 'Back');
      if (!kitHeader) backBtn.textContent = '\u2190 Back';
      if (!kitHeader) backBtn.style.cssText = [
        'min-height:28px;min-width:28px',
        'display: flex',
        'align-items: center',
        'gap: 4px',
        'background: none',
        'border: none',
        'border-bottom: 1px solid ' + TOKENS.colors.border,
        'color: ' + TOKENS.colors.text,
        'font-size: 12px',
        'padding: 6px 8px',
        'cursor: pointer',
        'text-align: left',
        'width: 100%',
        'flex-shrink: 0'
      ].join(';');
      backBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (typeof menuEl._closeMenu === 'function') {
          menuEl._closeMenu();
        } else if (menuEl.parentNode) {
          menuEl.parentNode.removeChild(menuEl);
        }
      });
      var backParent = kitHeader || menuEl;
      backParent.insertBefore(backBtn, backParent.firstChild);
    }

    style.top = top + 'px';
    menuEl.setAttribute('data-menu-mode', mode);
    var body = menuEl.querySelector('[data-popover-scroll]');
    watchMenuScroll(menuEl);
    if (body) watchMenuScroll(body);
    return { mode: mode, left: parseFloat(style.left), top: top };
  }

  // Some editors keep the header fixed and scroll only the list underneath.
  function watchMenuScroll(el) {
    if (!el._updateFade) {
      el.style.overscrollBehavior = 'contain';
      // The sticky fade must not add another flex gap to the scroll range.
      el.style.setProperty('--fade-gap', el.style.rowGap || el.style.gap || '0px');
      var frame = el.getAttribute('data-ui-kit') === 'body' && el.parentNode;
      var top = frame && frame.querySelector('[data-fade-edge=top]');
      var bottom = frame && frame.querySelector('[data-fade-edge=bottom]');
      el._updateFade = function() {
        var more = el.scrollHeight - el.scrollTop > el.clientHeight + 0.5;
        if (top) top.hidden = el.scrollTop <= 0;
        if (bottom) bottom.hidden = !more;
        if (more) {
          el.setAttribute('data-scroll-fade', '');
        } else {
          el.removeAttribute('data-scroll-fade');
        }
      };
      el.addEventListener('scroll', el._updateFade);
      // Lists can change after placement (filtering fonts, adding layers).
      new MutationObserver(el._updateFade).observe(el, { childList: true, subtree: true,
        attributes: true, attributeFilter: ['style', 'hidden', 'aria-expanded'] });
      if (window.ResizeObserver) new ResizeObserver(el._updateFade).observe(el);
    }
    el._updateFade();
  }

  // Scroll to and focus the first input for the given box model region.
  // region is one of 'margin', 'border', 'padding'.
  function scrollToBoxModelInput(region) {
    // Panel-scoped lookup — getElementById cannot see into the shadow-root mount.
    var content = state.panel ? state.panel.querySelector('#__devtool-style-content') : null;
    if (!content) return;

    // Map region to the first CSS property name to find the matching input
    var target;
    if (region === 'margin') target = 'margin-top';
    else if (region === 'padding') target = 'padding-top';
    else if (region === 'border') target = 'border-top-width';
    else return;

    var row = content.querySelector('[data-property-row="' + target + '"]');
    if (!row) return;
    revealInPanel(row, state.panel);
    var field = row.querySelector('input, select');
    if (field) field.focus();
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
    var pos = loadPosition();
    var panel = createPanel(selector);

    if (!pos) {
      pos = defaultPosition();
    } else {
      pos = clampPosition(pos.x, pos.y);
    }
    pos = avoidElement(pos, element);

    panel.style.left = pos.x + 'px';
    panel.style.top = pos.y + 'px';
    fitPanelHeight(panel, pos.y);
    state.panelPosition = pos;
    rememberPanelAnchor(panel, pos);
    updatePanelGripSide(panel, pos.x);

    // Dialog semantics + programmatic focus target for open/close focus
    // management (non-modal: the page stays interactive).
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-label', 'Style editor');
    panel.tabIndex = -1;

    // Mount into the devtool shadow root when available (style isolation).
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(panel);
    state.panel = panel;
    window.addEventListener('resize', resizePanel);
    var bug = launcher();
    if (bug) {
      panel._launcherObserver = new MutationObserver(refitPanel);
      panel._launcherObserver.observe(bug, { attributes: true, attributeFilter: ['style'] });
    }

    // Move focus into the panel; restore to the previously focused element
    // on hidePanel().
    state.prevFocus = document.activeElement;
    try { panel.focus({ preventScroll: true }); } catch (e) { try { panel.focus(); } catch (e2) {} }

    // Populate content sections (panel-scoped lookup — getElementById cannot
    // see into the shadow-root mount)
    populatePanelContent(panel, element);
    refreshWidths();
    updateSelectionOutlines();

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
        if (isAgntUIEvent(e)) return;
        if (e.target.id && e.target.id.indexOf('__devtool') === 0) return;
        close();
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

  // isAgntUIEvent: the event's real target (composedPath()[0] sees through
  // the shadow-root mount) is agnt's own UI, never a page element.
  function isAgntUIEvent(e) {
    var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
    var target = path && path.length ? path[0] : e.target;
    var page = window.__devtool_page;
    return !!(page && typeof page.isAgntNode === 'function' && page.isAgntNode(target));
  }

  // Remove the panel from the DOM and clean up listeners
  function hidePanel() {
    window.removeEventListener('resize', resizePanel);
    if (state.panel && state.panel._launcherObserver) state.panel._launcherObserver.disconnect();
    layersOpen = false;
    if (extensions.layout) extensions.layout.hide();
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

  // Create a collapsible section element with count and changed badge.
  // Returns the section container; content is appended to the returned
  // element's `.contentEl` property.
  function createSection(title, count, changedCount) {
    var section = document.createElement('div');
    section.style.cssText = [
      'border-bottom: 1px solid ' + TOKENS.colors.border
    ].join(';');

    section.dataset.section = title;
    var expanded = true;

    // Header
    var header = document.createElement('div');
    header.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 6px',
      'padding: 8px 12px',
      'cursor: pointer',
      'user-select: none',
      'transition: background 0.1s ease'
    ].join(';');
    header.style.height = '32px';
    header.style.boxSizing = 'border-box';
    header.tabIndex = 0;
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', 'true');
    header.onkeydown = function(e) {
      if (e.target === header && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); header.click(); }
    };
    header.onmouseenter = function() { header.style.background = TOKENS.colors.surfaceAlt; };
    header.onmouseleave = function() { header.style.background = 'transparent'; };

    // Chevron
    var chevron = document.createElement('span');
    chevron.style.cssText = [
      'display: flex',
      'align-items: center',
      'transition: transform 0.15s ease',
      'color: ' + TOKENS.colors.textMuted,
      'flex-shrink: 0'
    ].join(';');
    chevron.innerHTML = ICONS.chevron;
    header.appendChild(chevron);

    // Title
    var titleEl = document.createElement('span');
    titleEl.style.cssText = [
      'font-size: 11px',
      'font-weight: 600',
      'color: ' + TOKENS.colors.textMuted,
      'text-transform: uppercase',
      'letter-spacing: 0.5px',
      'flex: 1',
      'min-width: 0'
    ].join(';');
    titleEl.textContent = title;
    header.appendChild(titleEl);

    // Count badge
    var countBadge = document.createElement('span');
    countBadge.style.cssText = [
      'font-size: 11px',
      'color: ' + TOKENS.colors.textMuted,
      'flex-shrink: 0'
    ].join(';');
    countBadge.style.fontVariantNumeric = 'tabular-nums';
    countBadge.textContent = typeof count === 'number' ? '(' + count + ')' : '';
    header.appendChild(countBadge);

    // Changed badge
    var changedBadge = document.createElement('span');
    changedBadge.style.cssText = [
      'font-size: 11px',
      'color: ' + TOKENS.colors.text,
      'font-weight: 600',
      'flex-shrink: 0',
      'display: ' + (changedCount > 0 ? 'inline' : 'none')
    ].join(';');
    changedBadge.textContent = changedCount > 0 ? '(' + changedCount + ' changed)' : '';
    header.appendChild(changedBadge);

    section.appendChild(header);

    // Content area
    var content = document.createElement('div');
    content.style.cssText = [
      'padding: 0 12px 8px 12px',
      'overflow: hidden'
    ].join(';');
    section.appendChild(content);

    header.addEventListener('click', function() { section.setExpanded(!expanded); });
    section.contentEl = content;
    // Menus opened programmatically also reveal their anchor.
    content.__devtoolReveal = function() { if (!expanded) header.click(); };
    section.setExpanded = function(on) {
      expanded = !!on;
      header.setAttribute('aria-expanded', String(expanded));
      content.style.display = expanded ? 'block' : 'none';
      chevron.style.transform = expanded ? 'rotate(0deg)' : 'rotate(-90deg)';
    };
    section.updateCount = function(newCount) {
      countBadge.textContent = String(newCount);
    };
    section.updateChanged = function(newChanged) {
      changedBadge.style.display = newChanged > 0 ? 'inline' : 'none';
      changedBadge.textContent = newChanged > 0 ? '(' + newChanged + ' changed)' : '';
    };

    state.sections.push(section);
    return section;
  }

  // Generate a short scope label for an element (used in CSS variable display)
  function scopeLabel(element) {
    if (!element || element === document.documentElement) return ':root';
    if (element === document.body) return 'body';
    return getUtils().generateSelector(element) || element.tagName.toLowerCase();
  }

  // Discover all CSS custom properties (--*) in scope for the given element.
  // Returns array of {name, value, scopeElement, scopeSelector} sorted by
  // closest scope first, alphabetical within each scope.
  function discoverCSSVariables(element) {
    if (!element) return [];

    // Map: variable name -> {name, value, scopeElement, scopeSelector, depth}
    // depth 0 = the element itself, 1 = parent, etc.  Closest scope wins.
    var found = {};

    // Build ancestor chain from element up to documentElement
    var ancestors = [];
    var node = element;
    while (node && node.nodeType === Node.ELEMENT_NODE) {
      ancestors.push(node);
      node = node.parentElement;
    }

    // 1. Computed values are fallbacks. Even :root is closer than a
    // computed value without a readable definition.
    var computed = getComputedStyle(element);
    for (var i = 0; i < computed.length; i++) {
      var prop = computed[i];
      if (prop.indexOf('--') === 0) {
        found[prop] = {
          name: prop,
          value: computed.getPropertyValue(prop).trim(),
          scopeElement: document.documentElement,
          scopeSelector: ':root',
          depth: ancestors.length
        };
      }
    }

    // 2. Walk ancestors — check element.style for inline custom properties
    for (var ai = 0; ai < ancestors.length; ai++) {
      var anc = ancestors[ai];
      var style = anc.style;
      for (var si = 0; si < style.length; si++) {
        var sp = style[si];
        if (sp.indexOf('--') === 0) {
          var existing = found[sp];
          if (!existing || ai < existing.depth) {
            var inlineSelector = scopeLabel(anc);
            found[sp] = {
              name: sp,
              value: style.getPropertyValue(sp).trim(),
              scopeElement: anc,
              scopeSelector: inlineSelector,
              definition: { selector: inlineSelector, sheet: 'inline style' },
              depth: ai
            };
          }
        }
      }
    }

    // 3. Scan document.styleSheets — find rules matching element or ancestors
    for (var shi = 0; shi < document.styleSheets.length; shi++) {
      var sheet = document.styleSheets[shi];
      var rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (e) {
        // Cross-origin stylesheet — skip silently
        continue;
      }
      if (!rules) continue;
      scanRules(rules, ancestors, found);
    }

    // Convert map to array, drop depth field
    var result = [];
    var names = Object.keys(found);
    for (var ri = 0; ri < names.length; ri++) {
      var entry = found[names[ri]];
      result.push({
        name: entry.name,
        value: entry.value,
        scopeElement: entry.scopeElement,
        scopeSelector: entry.scopeSelector,
        definition: entry.definition,
        depth: entry.depth
      });
    }

    // Sort: closest scope first (lowest depth), alphabetical within same depth
    result.sort(function(a, b) {
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });

    // Strip internal depth field from output
    for (var di = 0; di < result.length; di++) {
      delete result[di].depth;
    }

    return result;
  }

  // Scan CSS rules (including nested @media/@supports) for custom properties
  // on elements in the ancestor chain.
  function scanRules(rules, ancestors, found) {
    for (var ri = 0; ri < rules.length; ri++) {
      var rule = rules[ri];

      // Handle nested rules (@media, @supports, @layer, CSS nesting). With
      // CSS nesting every style rule has a cssRules list (usually empty), so
      // a style rule is scanned itself as well as its nested rules.
      if (rule.cssRules && rule.cssRules.length) {
        scanRules(rule.cssRules, ancestors, found);
      }

      // Only process style rules with selectors
      if (rule.type !== CSSRule.STYLE_RULE) continue;

      var ruleStyle = rule.style;
      if (!ruleStyle) continue;

      // Check if this rule has any custom properties at all (fast bail)
      var hasCustom = false;
      for (var pi = 0; pi < ruleStyle.length; pi++) {
        if (ruleStyle[pi].indexOf('--') === 0) {
          hasCustom = true;
          break;
        }
      }
      if (!hasCustom) continue;

      // Find which ancestor (if any) matches this rule's selector
      var matchedAncestorIndex = -1;
      for (var ai = 0; ai < ancestors.length; ai++) {
        try {
          if (ancestors[ai].matches(rule.selectorText)) {
            matchedAncestorIndex = ai;
            break;
          }
        } catch (e) {
          // Invalid selector — skip
          break;
        }
      }
      if (matchedAncestorIndex < 0) continue;

      var matchedEl = ancestors[matchedAncestorIndex];

      // Extract custom properties from this rule
      for (var ci = 0; ci < ruleStyle.length; ci++) {
        var cp = ruleStyle[ci];
        if (cp.indexOf('--') !== 0) continue;

        var existing = found[cp];
        if (!existing || matchedAncestorIndex < existing.depth) {
          found[cp] = {
            name: cp,
            value: ruleStyle.getPropertyValue(cp).trim(),
            scopeElement: matchedEl,
            scopeSelector: scopeLabel(matchedEl),
            definition: { selector: rule.selectorText, sheet: sheetLabel(rule.parentStyleSheet, rule) },
            depth: matchedAncestorIndex
          };
        }
      }
    }
  }

  // Build a reverse map: varName -> [propertyName, ...] showing which CSS
  // properties on the element reference each variable via var(--name).
  // Scans CSS rules matching the element and inline styles for var() usage.
  function buildVariableUsageMap(element, variables) {
    if (!element || !variables || variables.length === 0) return {};

    var usage = {};
    for (var vi = 0; vi < variables.length; vi++) {
      usage[variables[vi].name] = [];
    }

    var varNames = Object.keys(usage);
    if (varNames.length === 0) return usage;

    // Check if a CSS value string references any known variable
    function scanValue(value, property) {
      if (!value || value.indexOf('var(') < 0) return;
      for (var ni = 0; ni < varNames.length; ni++) {
        var name = varNames[ni];
        // Match var(--name) or var(--name, fallback)
        if (value.indexOf('var(' + name + ')') >= 0 ||
            value.indexOf('var(' + name + ',') >= 0) {
          // Avoid duplicates
          var list = usage[name];
          var dup = false;
          for (var di = 0; di < list.length; di++) {
            if (list[di] === property) { dup = true; break; }
          }
          if (!dup) list.push(property);
        }
      }
    }

    // 1. Scan element's inline style
    var style = element.style;
    for (var si = 0; si < style.length; si++) {
      var prop = style[si];
      if (prop.indexOf('--') === 0) continue;
      scanValue(style.getPropertyValue(prop), prop);
    }

    // 2. Scan matching CSS rules from stylesheets
    function scanRulesForUsage(rules) {
      for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        if (rule.cssRules && rule.cssRules.length) {
          scanRulesForUsage(rule.cssRules);
        }
        if (rule.type !== CSSRule.STYLE_RULE) continue;
        var rs = rule.style;
        if (!rs) continue;

        // Check if this rule matches the element
        try {
          if (!element.matches(rule.selectorText)) continue;
        } catch (e) {
          continue;
        }

        for (var pi = 0; pi < rs.length; pi++) {
          var rp = rs[pi];
          if (rp.indexOf('--') === 0) continue;
          scanValue(rs.getPropertyValue(rp), rp);
        }
      }
    }

    for (var shi = 0; shi < document.styleSheets.length; shi++) {
      var sheet = document.styleSheets[shi];
      var cssRules;
      try {
        cssRules = sheet.cssRules || sheet.rules;
      } catch (e) {
        continue;
      }
      if (cssRules) scanRulesForUsage(cssRules);
    }

    return usage;
  }

  // Box model colors matching Chrome DevTools conventions.
  var BOX_MODEL_COLORS = {
    margin:  { bg: 'rgba(246, 178, 107, 0.6)', label: '#192737' },
    border:  { bg: 'rgba(252, 220, 140, 0.6)', label: '#192737' },
    padding: { bg: 'rgba(147, 196, 125, 0.6)', label: '#192737' },
    content: { bg: 'rgba(140, 181, 221, 0.7)', label: '#192737' }
  };

  // Box model property groups for reading computed values.
  var BOX_MODEL_SIDES = ['top', 'right', 'bottom', 'left'];

  // Render an interactive box model diagram for the given element.
  // Returns a container element with a .refresh() method for live updates.
  // onClickRegion(regionName) is called when a region is clicked.
  function renderBoxModel(element, onClickRegion) {
    var container = document.createElement('div');
    container.style.cssText = [
      'padding: ' + TOKENS.spacing.md,
      'border-bottom: 1px solid ' + TOKENS.colors.border,
      'background: ' + TOKENS.colors.surfaceAlt
    ].join(';');

    var diagram = document.createElement('div');
    diagram.style.cssText = [
      'position: relative',
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'line-height: 1',
      'user-select: none'
    ].join(';');

    // Read computed box model values from the element.
    function readValues() {
      var cs = getComputedStyle(visualTarget(element));
      var vals = { margin: [], border: [], padding: [] };
      for (var si = 0; si < BOX_MODEL_SIDES.length; si++) {
        var side = BOX_MODEL_SIDES[si];
        vals.margin.push(parseFloat(cs.getPropertyValue('margin-' + side)) || 0);
        vals.border.push(parseFloat(cs.getPropertyValue('border-' + side + '-width')) || 0);
        vals.padding.push(parseFloat(cs.getPropertyValue('padding-' + side)) || 0);
      }
      vals.width = Math.round(parseFloat(cs.getPropertyValue('width')) || 0);
      vals.height = Math.round(parseFloat(cs.getPropertyValue('height')) || 0);
      return vals;
    }

    // Create a single box layer (margin, border, or padding).
    // Returns {el, labels: [top, right, bottom, left]} for updating.
    function createLayer(name, color) {
      var box = document.createElement('div');
      box.style.cssText = [
        'position: relative',
        'background: ' + color.bg,
        'display: flex',
        'flex-direction: column',
        'align-items: stretch',
        'padding: 17px 28px',
        'cursor: pointer'
      ].join(';');

      box.addEventListener('click', function(e) {
        // Only fire if this layer is the direct target (not a child layer)
        if (e.target === box || e.target === boxLabel || e.target.parentNode === box) {
          e.stopPropagation();
          if (onClickRegion) onClickRegion(name);
        }
      });

      // Layer label (top-left corner)
      var boxLabel = document.createElement('span');
      boxLabel.style.cssText = [
        'position: absolute',
        'top: 2px',
        'left: 4px',
        'font-size: 11px',
        'color: ' + color.label,
        'font-weight: 600',
        'pointer-events: none'
      ].join(';');
      boxLabel.setAttribute('data-box-label', name);
      boxLabel.style.fontFamily = 'system-ui, sans-serif';
      boxLabel.textContent = name;
      box.appendChild(boxLabel);

      // Side value labels: top, right, bottom, left
      var labels = [];
      var positions = [
        { pos: 'top: 2px; left: 50%; transform: translateX(-50%)' },
        { pos: 'top: 50%; right: 4px; transform: translateY(-50%)' },
        { pos: 'bottom: 2px; left: 50%; transform: translateX(-50%)' },
        { pos: 'top: 50%; left: 4px; transform: translateY(-50%)' }
      ];

      for (var li = 0; li < 4; li++) {
        var lbl = document.createElement('span');
        lbl.style.cssText = [
          'position: absolute',
          positions[li].pos,
          'font-size: 11px',
          'color: ' + color.label,
          'font-weight: 500',
          'pointer-events: none',
          'white-space: nowrap'
        ].join(';');
        // Reserve equal gutters so long values stay centred and clear the corner.
        if (li === 0) lbl.setAttribute('data-box-top', name);
        lbl.style.maxWidth = li === 0 ? 'calc(100% - 112px)' : li === 2 ? '100%' : '24px';
        lbl.style.overflow = 'hidden';
        lbl.style.textOverflow = 'ellipsis';
        lbl.textContent = '0';
        box.appendChild(lbl);
        labels.push(lbl);
      }

      return { el: box, labels: labels };
    }

    // Create the content box (innermost)
    var contentBox = document.createElement('div');
    contentBox.style.cssText = [
      'background: ' + BOX_MODEL_COLORS.content.bg,
      'display: flex',
      'align-items: center',
      'justify-content: center',
      'min-height: 32px',
      'font-size: 11px',
      'font-weight: 600',
      'color: ' + BOX_MODEL_COLORS.content.label,
      'white-space: nowrap'
    ].join(';');
    contentBox.addEventListener('click', function(e) { e.stopPropagation(); });
    var contentLabel = document.createElement('span');
    contentLabel.style.cssText = 'pointer-events: none';
    contentLabel.textContent = '0 \u00d7 0';
    contentBox.appendChild(contentLabel);

    // Build layers from outside in: margin > border > padding > content
    var marginLayer = createLayer('margin', BOX_MODEL_COLORS.margin);
    var borderLayer = createLayer('border', BOX_MODEL_COLORS.border);
    var paddingLayer = createLayer('padding', BOX_MODEL_COLORS.padding);

    // Nest: padding wraps content, border wraps padding, margin wraps border
    paddingLayer.el.appendChild(contentBox);
    borderLayer.el.appendChild(paddingLayer.el);
    marginLayer.el.appendChild(borderLayer.el);
    diagram.appendChild(marginLayer.el);
    container.appendChild(diagram);

    // Format a numeric value for display: strip trailing zeros, show '-' for 0
    // Sub-pixel values (a 0.67px border at 150% zoom) round to one decimal
    // so adjacent labels never run together ("0.6720").
    function fmtVal(n) {
      var rounded = Math.round(n * 10) / 10;
      return rounded === 0 ? '-' : String(rounded);
    }

    // Update all labels from current computed styles.
    function refresh() {
      var v = readValues();

      for (var si = 0; si < 4; si++) {
        marginLayer.labels[si].textContent = fmtVal(v.margin[si]);
        borderLayer.labels[si].textContent = fmtVal(v.border[si]);
        paddingLayer.labels[si].textContent = fmtVal(v.padding[si]);
      }

      contentLabel.textContent = v.width + ' \u00d7 ' + v.height;
    }

    // Initial render
    refresh();

    container.refresh = refresh;
    return container;
  }

  // Property-to-category mapping for computed style grouping.
  // Each key is a category name; the value is an array of property name
  // prefixes or exact names.  A property matches the first category whose
  // list contains an entry that the property starts with.
  var STYLE_CATEGORIES = {
    'Layout': [
      'display', 'position', 'top', 'right', 'bottom', 'left',
      'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
      'flex-', 'grid-', 'order', 'float', 'clear', 'overflow',
      'z-index', 'box-sizing', 'vertical-align',
      // Flex and grid alignment and spacing: the controls a design tool's
      // layout section puts first.
      'justify-', 'align-', 'place-', 'gap', 'row-gap', 'column-gap',
      'aspect-ratio'
    ],
    'Spacing': [
      'margin-', 'padding-', 'scroll-padding-', 'scroll-margin-', 'inset-'
    ],
    'Typography': [
      'font-size', 'font-weight', 'font-family', 'font-style', 'font-variant',
      'line-height', 'color', 'text-align', 'text-decoration', 'text-transform',
      'letter-spacing', 'word-spacing', 'white-space', 'text-indent',
      'text-overflow', 'text-shadow'
    ],
    'Background': [
      'background-color', 'background-image', 'background-position',
      'background-repeat', 'background-size'
    ],
    'Border': [
      'border-width', 'border-style', 'border-color', 'border-radius',
      'border-top-', 'border-right-', 'border-bottom-', 'border-left-',
      'border-image', 'outline'
    ],
    'Effects': [
      'opacity', 'box-shadow', 'transform', 'perspective', 'backface-visibility', 'transition', 'filter',
      'transform-origin', 'transform-style', 'perspective-origin',
      'clip-path', 'mask-image', 'mask-size', 'mask-position', 'mask-repeat', 'mask-mode',
      'backdrop-filter', 'translate', 'rotate', 'scale', 'animation', 'animation-name', 'cursor', 'pointer-events', 'visibility', 'mix-blend-mode', 'background-blend-mode', 'isolation', 'mask-composite'
    ]
  };

  // Order of categories for display purposes
  var CATEGORY_ORDER = ['Layout', 'Spacing', 'Typography', 'Background', 'Border', 'Effects'];

  // Determine which category a CSS property belongs to.
  // Returns the category name or null if it does not match any.
  function categorizeProperty(property) {
    for (var ci = 0; ci < CATEGORY_ORDER.length; ci++) {
      var cat = CATEGORY_ORDER[ci];
      var prefixes = STYLE_CATEGORIES[cat];
      for (var pi = 0; pi < prefixes.length; pi++) {
        var prefix = prefixes[pi];
        if (property === prefix || property.indexOf(prefix) === 0) {
          return cat;
        }
      }
    }
    return null;
  }

  var SIDE_GROUPS = {
    padding: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    margin: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius']
  };

  // Compare declarations, not resolved pixels. A browser can resolve auto to
  // a nonzero width, and authors can explicitly choose an initial value.
  function authoredProperties(element) {
    var authored = Object.create(null);
    var targets = isInSelection(element) ? activeSelection() : [element];
    function collect(style) {
      if (!style) return;
      for (var i = 0; i < style.length; i++) authored[style[i]] = true;
    }
    var scope = ruleScope();
    if (!isPseudoElement(scope)) targets.forEach(function(el) { collect(el.style); });
    walkReadableRules(function(ctx) {
      var selector = ctx.conditionsActive && !isPseudoElement(scope) ? ctx.resolvedSelector : '';
      if (scope && ruleInScope(ctx, scope)) selector = scopeSelectorForRule(ctx, scope) || selector;
      if (selector && targets.some(function(el) { return matchesSelectorSafe(el, selector); })) collect(ctx.rule.style);
    });
    return authored;
  }

  function extractComputedStyles(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return [];
    var computed = rowStyle(element);
    var authored = authoredProperties(element);
    var seen = Object.create(null), groups = {};
    CATEGORY_ORDER.forEach(function(cat) { groups[cat] = []; });
    function add(prop, category, fallback) {
      var cat = category || categorizeProperty(prop);
      if (!cat || seen[prop]) return;
      var entry = { category: cat, property: prop, value: computed.getPropertyValue(prop) || fallback || '',
        isDefault: !authored[prop] };
      seen[prop] = entry;
      groups[cat].push(entry);
    }
    for (var i = 0; i < computed.length; i++) add(computed[i]);
    if (isPseudoElement(state.scope)) {
      add('content', 'Typography', 'normal');
      add('background-color', 'Background', 'transparent');
    }
    // Some CSSOM implementations only enumerate set properties.
    ['position','top','right','bottom','left','gap','flex-direction','flex-wrap','justify-content',
      'align-items','grid-template-columns','grid-template-rows','grid-template-areas','opacity',
      'transform','transform-origin','translate','rotate','scale','perspective','perspective-origin',
      'backface-visibility','transform-style',
      'transition','animation','animation-name','clip-path','mask-image','mask-size','mask-position','mask-repeat','mask-mode','mask-composite','mix-blend-mode','background-blend-mode','isolation'].forEach(function(prop) {
      add(prop, null, prop === 'position' ? 'static' : prop === 'opacity' ? '1' :
        /^(top|right|bottom|left)$/.test(prop) ? 'auto' : /^grid|transition|animation/.test(prop) ? 'none' : '');
    });
    if (gridChild(element)) {
      ['grid-column', 'grid-row', 'grid-area'].forEach(function(prop) {
        add(prop, 'Layout', 'auto');
        seen[prop].isDefault = false;
      });
    }
    Object.keys(SIDE_GROUPS).forEach(function(prop) {
      var cat = prop === 'border-radius' ? 'Border' : 'Spacing';
      var sides = SIDE_GROUPS[prop];
      sides.forEach(function(side) { add(side, cat, '0px'); });
      var values = sides.map(function(side) { return seen[side].value; });
      add(prop, cat, values.every(function(v) { return v === values[0]; }) ? values[0] : values.join(' '));
      sides.forEach(function(side) {
        seen[side].group = prop;
        if (!seen[side].isDefault) seen[prop].isDefault = false;
      });
    });

    // Flatten in category order; within a category, in the order a design
    // panel shows them (DESIGN_ORDER), then alphabetical.
    var result = [];
    for (var gi = 0; gi < CATEGORY_ORDER.length; gi++) {
      var catName = CATEGORY_ORDER[gi];
      var entries = groups[catName];
      entries.sort(function(a, b) {
        var ra = designRank(a.property), rb = designRank(b.property);
        if (ra !== rb) return ra - rb;
        return a.property < b.property ? -1 : a.property > b.property ? 1 : 0;
      });
      for (var ei = 0; ei < entries.length; ei++) {
        result.push(entries[ei]);
      }
    }

    return result;
  }

  // The order rows appear in, like a design tool's panel: how the box lays
  // out its children, then its size, then where it sits. Anything else
  // follows alphabetically.
  var DESIGN_ORDER = [
    'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'gap', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-template-rows', 'grid-template-areas', 'grid-column', 'grid-row', 'grid-area', 'justify-items', 'align-self', 'justify-self', 'flex-grow', 'flex-shrink', 'flex-basis', 'order',
    'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'aspect-ratio', 'box-sizing',
    'position', 'top', 'right', 'bottom', 'left', 'z-index', 'overflow', 'overflow-x', 'overflow-y',
    'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'color', 'text-align', 'text-transform', 'text-decoration-line',
    'background-color', 'background-image',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'border-top-width', 'border-top-style', 'border-top-color',
    'opacity', 'box-shadow', 'filter', 'transform'
  ];
  var DESIGN_RANK = {};
  for (var dri = 0; dri < DESIGN_ORDER.length; dri++) DESIGN_RANK[DESIGN_ORDER[dri]] = dri;
  function designRank(prop) {
    return Object.prototype.hasOwnProperty.call(DESIGN_RANK, prop) ? DESIGN_RANK[prop] : DESIGN_ORDER.length;
  }

  // Scan document stylesheets for properties with !important on the selected element.
  // Returns a Set-like object (plain object with property names as keys) for fast lookup.
  function scanImportantProperties(element) {
    var result = {};
    if (!element) return result;

    for (var shi = 0; shi < document.styleSheets.length; shi++) {
      var sheet = document.styleSheets[shi];
      var rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (e) {
        continue;
      }
      if (!rules) continue;
      scanRulesForImportant(rules, element, result);
    }
    return result;
  }

  // Recursively scan CSS rules for !important declarations matching the element.
  function scanRulesForImportant(rules, element, result) {
    for (var ri = 0; ri < rules.length; ri++) {
      var rule = rules[ri];
      if (rule.cssRules && rule.cssRules.length) {
        scanRulesForImportant(rule.cssRules, element, result);
      }
      if (rule.type !== CSSRule.STYLE_RULE) continue;
      var ruleStyle = rule.style;
      if (!ruleStyle) continue;

      var matches = false;
      try {
        matches = element.matches(rule.selectorText);
      } catch (e) {
        continue;
      }
      if (!matches) continue;

      for (var pi = 0; pi < ruleStyle.length; pi++) {
        var prop = ruleStyle[pi];
        if (ruleStyle.getPropertyPriority(prop) === 'important') {
          result[prop] = true;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Shared design-state sync (panel side)
  //
  // Mirror of the palette's outbound dispatch path. When the user edits an
  // inline style here, we emit a 'devtool:design-state' CustomEvent so the
  // mini palette (palette.js) can update its scrubber/swatch in place. We
  // also subscribe so palette-originated edits flow back into our row
  // controls without re-rendering the whole panel.
  //
  // Loop guard: detail.source === 'panel' for our dispatches; the listener
  // ignores 'panel' events. applyingRemoteDesignState additionally
  // suppresses the outbound dispatch from applyInlineStyleEdit when the
  // edit itself originates from an inbound event — both guards are
  // needed because applyInlineStyleEdit also runs from internal panel
  // controls that we cannot easily tell apart from remote application.
  // ---------------------------------------------------------------------------
  // Wire-protocol literals ('devtool:design-state', 'panel') are inline at
  // dispatch/subscribe sites so grep across modules turns up both ends of
  // the contract. The mini palette uses 'palette' as its source tag.
  var applyingRemoteDesignState = false;
  var designStateListener = null;

  function dispatchDesignStateEdit(property, value, target) {
    if (applyingRemoteDesignState) return;
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: {
          source: 'panel',
          kind: 'edit',
          selector: target ? safeGenerateSelector(target) : state.selector || null,
          change: { property: property, value: value }
        }
      }));
    } catch (e) {
      // Legacy IE without CustomEvent constructor — degrade silently.
    }
  }

  function dispatchDesignStateDeselect() {
    if (applyingRemoteDesignState) return;
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'deselect' }
      }));
    } catch (e) { /* ignore */ }
  }

  // Refresh the visible value of a property row after a remote edit.
  // Addresses the row's control container by dataset (set in buildPropertyRow)
  // so the lookup survives re-renders that change inline style strings.
  // If the property is not currently rendered (e.g. category collapsed),
  // the next open of that section will read the live value naturally.
  function refreshRowForProperty(property) {
    if (!state.panel || !state.selectedElement) return;
    // Property names are CSS-safe (lowercase letters + hyphens) so direct
    // attribute-selector interpolation is safe. We restrict to property
    // names matching /^[a-z-]+$/ to defend against accidental injection.
    if (!/^[a-z-]+$/.test(property)) return;
    var controlContainer = state.panel.querySelector(
      '[data-property-control="' + property + '"]'
    );
    if (!controlContainer) return;
    var rowEl = controlContainer.parentNode;
    // Keep the live field mounted through a drag or a run of typed digits.
    if (state.editTarget && !state.undoing && !state.redoing &&
        controlContainer.contains(controlContainer.getRootNode().activeElement)) return;
    // Re-render with the new value pulled live from the element. The
    // control rebuild path mirrors Reset's behaviour so we know it
    // produces a control consistent with the rest of the panel.
    var liveValue = rowStyle(state.selectedElement).getPropertyValue(property);
    var multiInfo = inspectMultiProperty(property);
    if ((state.editTarget || ruleScope()) && !multiInfo.mixed) liveValue = multiInfo.primaryValue;
    if (rowEl && rowEl.setAttribute) {
      if (multiInfo.mixed) rowEl.setAttribute('data-mixed', '1');
      else rowEl.removeAttribute('data-mixed');
    }
    controlContainer.innerHTML = '';
    var freshControl = renderControlForRow(property, liveValue, function(newValue, opts) {
      applyInlineStyleEdit(property, newValue, undefined, undefined, opts);
      refreshRowForProperty(property);
    }, multiInfo);
    controlContainer.appendChild(freshControl);
    syncRowSliderVisibility(rowEl);
    if (rowEl && rowEl.querySelector) {
      var ruleSlot = rowEl.querySelector('[data-rule-edit-slot]');
      if (ruleSlot) populateRuleEditSlot(ruleSlot, property);
    }
  }

  function syncRowSliderVisibility(row) {
    if (!row || !row.querySelectorAll) return;
    var active = row.getAttribute('data-row-hovered') === '1' || row.getAttribute('data-row-focused') === '1';
    var sliders = row.querySelectorAll('input[type="range"][data-numeric-slider]');
    for (var i = 0; i < sliders.length; i++) {
      // visibility, not display: the hidden slider keeps its space, so the
      // number field and unit button never move under the pointer on hover.
      if (sliders[i].getAttribute('data-slider-always') === '1') {
        sliders[i].style.visibility = '';
      } else {
        sliders[i].style.visibility = active ? '' : 'hidden';
      }
    }
  }

  function attachDesignStateListener() {
    if (designStateListener) return;
    designStateListener = function(e) {
      if (!e || !e.detail) return;
      // Loop guard: ignore our own emits. Literal 'panel' source duplicated
      // here so grep across modules surfaces both producer and consumer.
      if (e.detail.source === 'panel') return;
      if (!state.isOpen) return;

      if (e.detail.kind === 'resize') {
        // A resize went to the AI: one more step for Ctrl+Z.
        if (!state.undoing && e.detail.element) {
          state.history.push({ element: e.detail.element, resize: true, oid: e.detail.oid,
            prevRule: e.detail.prevRule, before: e.detail.before, props: e.detail.props, at: Date.now() });
        }
        return;
      }

      if (e.detail.kind === 'deselect') {
        // The palette hid (Escape, a press on the page, delete). A palette
        // hide never closes the editor: the editor has its own outside-click
        // (which honours the pin) and its own Escape. The one exception is
        // a detached element — the element is gone, so there is nothing
        // left to edit. applyingRemoteDesignState suppresses our deselect
        // re-broadcast so the round-trip terminates.
        if (state.selectedElement && !state.selectedElement.isConnected) {
          applyingRemoteDesignState = true;
          try { close(); } finally { applyingRemoteDesignState = false; }
        }
        return;
      }

      if (e.detail.kind === 'select' && e.detail.element === state.selectedElement) {
        // The palette's echo of our own selection (open, Re-select): the
        // panel already shows this element.
        return;
      }

      if (e.detail.kind === 'select' && e.detail.element) {
        // Palette mounted on a new element — re-target the panel without
        // closing/reopening so the user's panel position is preserved.
        // applyingRemoteDesignState suppresses our own re-broadcast.
        applyingRemoteDesignState = true;
        try {
          attachPending();
          state.selection = [e.detail.element];
          state.ledgers = [];
          var nl = getLedger(e.detail.element, true);
          nl.selector = e.detail.selector || safeGenerateSelector(e.detail.element);
          syncPrimaryLedger();
          setScope('base');
          // Re-render panel content for the new element. hidePanel +
          // showPanel rebuilds sections from scratch, which is the
          // simplest correct behaviour and matches what open() does.
          if (state.panel) {
            hidePanel();
            showPanel(e.detail.element, state.selector);
          }
        } finally {
          applyingRemoteDesignState = false;
        }
        return;
      }

      if (e.detail.kind === 'edit' && e.detail.change && state.selectedElement) {
        // Mirror the palette's edit into the panel: write the inline
        // style + re-render the matching row's control. We bypass
        // applyInlineStyleEdit's outbound dispatch via the guard so the
        // event doesn't ricochet back to the palette.
        applyingRemoteDesignState = true;
        try {
          applyInlineStyleEdit(e.detail.change.property, e.detail.change.value, e.detail.change.before, e.detail.change.inlineBefore);
          refreshRowForProperty(e.detail.change.property);
          // Padding, a font size or a border changes the box: the size rows
          // follow, as the box model does.
          refreshRowForProperty('width');
          refreshRowForProperty('height');
        } finally {
          applyingRemoteDesignState = false;
        }
      }
    };
    document.addEventListener('devtool:design-state', designStateListener);
  }


  // ---------------------------------------------------------------------------
  // Where a value comes from: the authored declaration an edit replaces, the
  // design token a new value equals, and what the element is. The AI writes
  // the change into the source, so it gets the rule and stylesheet to edit,
  // not only a computed before/after.
  // ---------------------------------------------------------------------------

  // selectorSpecificity approximates CSS specificity for one complex selector
  // as [ids, classes/attributes/pseudo-classes, types/pseudo-elements].
  function selectorSpecificity(sel) {
    var s = String(sel).replace(/"[^"]*"|'[^']*'/g, '');
    var ids = (s.match(/#[\w-]+/g) || []).length;
    var pseudoEls = (s.match(/::[\w-]+/g) || []).length;
    s = s.replace(/::[\w-]+/g, ' ');
    var cls = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!not\(|is\(|where\()[\w-]+/g) || []).length;
    var types = (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:[\w-]+(\([^)]*\))?/g, ' ')
      .match(/(^|[\s>+~])([a-zA-Z][\w-]*)/g) || []).length;
    return [ids, cls, types + pseudoEls];
  }

  function compareSpecificity(a, b) {
    for (var i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  // isAgntSheet: agnt's own stylesheets (its injected <style>/<link> and the
  // override store's preview rules) are never the source of a page value.
  function isAgntSheet(sheet) {
    var node = sheet && sheet.ownerNode;
    var id = node && node.id ? String(node.id) : '';
    return id.indexOf('__devtool') === 0 || id.indexOf('__agnt') === 0 ||
      !!(node && node.hasAttribute && (node.hasAttribute('data-devtool') || node.hasAttribute('data-agnt')));
  }

  function sheetLabel(sheet, rule) {
    var label;
    if (sheet.href) {
      try {
        var u = new URL(sheet.href, document.baseURI);
        label = u.origin === location.origin ? u.pathname : u.href;
      } catch (e) {
        label = sheet.href;
      }
    } else {
      // A torn-down window (a late frame after the page unloads) has no document.
      if (typeof document === 'undefined' || !document) return 'an unidentified stylesheet';
      var blocks = Array.prototype.filter.call(document.querySelectorAll('style'), function(node) {
        return node.sheet && !isAgntSheet({ ownerNode: node });
      });
      var position = blocks.map(function(node) { return node.sheet; }).indexOf(sheet) + 1;
      if (!position) return 'an unidentified stylesheet';
      var suffix = position % 100 >= 11 && position % 100 <= 13 ? 'th' :
        (['th', 'st', 'nd', 'rd'][position % 10] || 'th');
      label = blocks.length === 1 ? 'a <style> block in the page' :
        'the ' + position + suffix + ' <style> block in the page (of ' + blocks.length + ')';
    }
    if (!rule || !rule.selectorText) return label;
    var same = [];
    function collect(list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].selectorText === rule.selectorText) same.push(list[i]);
        if (list[i].cssRules) collect(list[i].cssRules);
      }
    }
    collect(sheet.cssRules);
    if (same.length > 1 && same.indexOf(rule) >= 0) {
      label += ' (occurrence ' + (same.indexOf(rule) + 1) + ' of ' + rule.selectorText +
        (sheet.href ? ' in that sheet)' : ' in that block)');
    }
    return label;
  }

  // authoredSource finds the declaration that sets `property` on `element`
  // from the page's own stylesheets: the matching rule with the highest
  // (importance, specificity, order). inlineBefore is the element's inline
  // value before agnt's edit, which wins over every non-important rule.
  // Returns {selector, sheet, media, value, important} or null.
  // A longhand can be authored through a shorthand ("background:
  // var(--x)"); CSSOM then reads the longhand back empty. These are the
  // shorthands to try, nearest first.
  function shorthandsFor(property) {
    var m;
    if (property === 'background-color' || property === 'background-image') return ['background'];
    if ((m = /^(padding|margin)-(top|right|bottom|left)$/.exec(property))) return [m[1]];
    if ((m = /^border-(top|right|bottom|left)-(color|width|style)$/.exec(property))) return ['border-' + m[1], 'border-' + m[2], 'border'];
    if (/^border-(top|bottom)-(left|right)-radius$/.test(property)) return ['border-radius'];
    if (/^font-(size|weight|family|style|variant)$/.test(property) || property === 'line-height') return ['font'];
    if (property === 'row-gap' || property === 'column-gap') return ['gap'];
    if (/^flex-(grow|shrink|basis)$/.test(property)) return ['flex'];
    if (/^grid-template-(rows|columns|areas)$/.test(property)) return ['grid-template', 'grid'];
    if (/^(top|right|bottom|left)$/.test(property)) return ['inset'];
    return [];
  }

  function authoredSource(element, property, inlineBefore, stateScope) {
    if (inlineBefore && (!stateScope || stateScope === 'inline')) {
      return { selector: 'the element\'s style attribute', sheet: '', media: '', value: inlineBefore, important: false };
    }
    if (stateScope && stateScope !== 'inline') {
      var scoped = findAuthored(element, property, stateScope);
      if (scoped && scoped.selector) return scoped;
      if (isPseudoElement(stateScope)) return scoped || { selector: '', none: true };
      var base = findAuthored(element, property, '');
      if (base && base.selector) base.base = true;
      return base || scoped || { selector: '', none: true };
    }
    return findAuthored(element, property, '') || { selector: '', none: true };
  }

  // splitSelectorList splits a selector list at its top-level commas (not
  // those inside :is(), :not() or attribute values).
  function splitSelectorList(sel) {
    var out = [];
    var depth = 0;
    var quote = '';
    var start = 0;
    for (var i = 0; i < sel.length; i++) {
      var c = sel.charAt(i);
      if (quote) { if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) { out.push(sel.slice(start, i)); start = i + 1; }
    }
    out.push(sel.slice(start));
    return out;
  }

  // resolveNested turns a nested selector into the one it means: "&"
  // stands for the parent, and a selector without "&" is a descendant of
  // it (CSS Nesting). A parent list becomes :is(...).
  function resolveNested(written, parentSel) {
    var parent = splitSelectorList(parentSel).length > 1 ? ':is(' + parentSel + ')' : parentSel;
    return splitSelectorList(written).map(function(part) {
      part = part.trim();
      if (part.indexOf('&') >= 0) return part.split('&').join(parent);
      return parent + ' ' + part;
    }).join(', ');
  }

  // Authored values and rule actions use the same resolved selector and cascade.
  function findAuthored(element, property, scope) {
    var match = findWinningRuleForElement(element, property, scope, true);
    if (!match.rule) return match.unreadable ? { selector: '', unreadable: match.unreadable } : null;
    var src = buildRuleSourceSnapshot(match, property, match.value, match.priority);
    // Keep CSSOM identity local (source mapping reads it). Never serialized.
    Object.defineProperty(src, '_rule', { value: match.rule });
    var count = queryPageElements(match.resolvedSelector).length;
    if (count > 1) src.shared = count - 1;
    return src;
  }

  function isPseudoElement(scope) {
    return scopeState(scope).indexOf('::') === 0;
  }

  function rowStyle(el, scope) {
    if (scope === undefined) scope = state.scope;
    return isPseudoElement(scope) ? getComputedStyle(el, scopeState(scope)) : getComputedStyle(el);
  }

  function ruleScope() {
    var label = editScopeLabel();
    return label === 'inline' ? '' : label;
  }

  // Strip only a direct state on the subject compound. An ancestor state,
  // :not(:hover), or another interactive state cannot stand in for it.
  function selectorForScope(part, scope) {
    var pseudo = scopeState(scope);
    var depth = 0, quote = '', start = 0, out = '', found = false;
    for (var i = 0; i < part.length; i++) {
      var c = part.charAt(i);
      if (c === '\\') { out += part.slice(i, i + 2); i++; continue; }
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (!depth && /[\s>+~]/.test(c)) {
        if (found) return '';
        start = i + 1;
      } else if (c === ':') {
        var m = /^:(:before|:after|hover|focus-visible|focus-within|focus|active|checked|disabled|visited)(?![\w-])/i.exec(part.slice(i));
        if (m) {
          if (depth || m[0].toLowerCase() !== pseudo) return '';
          if (isPseudoElement(pseudo) && i + m[0].length !== part.length) return '';
          found = true;
          if (i === start) out += '*';
          i += m[0].length - 1;
          continue;
        }
      }
      out += c;
    }
    return pseudo && !found ? '' : out;
  }

  function scopeSelectorForRule(ctx, scope) {
    return splitSelectorList(ctx.resolvedSelector).map(function(part) {
      return selectorForScope(part.trim(), scope);
    }).filter(Boolean).join(', ');
  }

  function normalizeCondition(text) {
    return text.trim().replace(/\s+/g, ' ');
  }

  function ruleInScope(ctx, scope) {
    var target = scope.charAt(0) === '@' ? normalizeCondition(scopeCondition(scope)) : '';
    // Writing a comma list changes every branch, including any base selector.
    if (target && scopeState(scope) && ctx.resolvedSelector.indexOf(',') >= 0 &&
        !splitSelectorList(ctx.resolvedSelector).every(function(part) { return selectorForScope(part.trim(), scope); })) return false;
    var matched = !target;
    for (var i = 0; i < ctx.conditions.length; i++) {
      var cond = ctx.conditions[i];
      if (cond.kind === 'layer' || (cond.kind === 'supports' && cond.active && !(target && scopeState(scope)))) continue;
      if (matched || cond.label !== target) return false;
      matched = true;
    }
    return matched;
  }

  function normalizeTokenValue(v) {
    v = String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
    var m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
    if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
    m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+(1|1\.0+|100%))?\s*\)$/.exec(v);
    if (m) {
      var hex = '#';
      for (var i = 1; i <= 3; i++) {
        var n = parseInt(m[i], 10);
        hex += (n < 16 ? '0' : '') + n.toString(16);
      }
      return hex;
    }
    return v;
  }

  // tokensFor lists the tokens in scope on the selected element that fit a
  // property: colour tokens for colour properties; for lengths, the tokens
  // whose names suit the property (TOKEN_HINTS).
  function tokensFor(property) {
    var el = state.selectedElement;
    if (!el) return [];
    var vars = [];
    try { vars = discoverCSSVariables(el); } catch (e) { vars = []; }
    var isColorProp = /colou?r$|^fill$|^stroke$/.test(property);
    var hint = null;
    for (var h = 0; h < TOKEN_HINTS.length; h++) {
      if (TOKEN_HINTS[h][0].test(property)) { hint = TOKEN_HINTS[h][1]; break; }
    }
    if (!isColorProp && !hint) return [];
    var out = [];
    for (var i = 0; i < vars.length; i++) {
      var v = vars[i];
      if (isColorProp ? !looksLikeColor(v.value) : (looksLikeColor(v.value) || !hint.test(v.name))) continue;
      out.push(v);
    }
    return out.slice(0, 40);
  }

  // tokenSelect: a compact menu of fitting tokens for a row; choosing one
  // applies var(--token). Null when the page has none that fit.
  function tokenSelect(property, onPick) {
    var toks = tokensFor(property);
    if (!toks.length) return null;
    var sel = document.createElement('select');
    sel.title = 'Use a design token';
    sel.setAttribute('aria-label', 'Design token for ' + property);
    sel.setAttribute('data-row-aux', '1');
    sel.dataset.tokenFor = property;
    sel.style.cssText = 'max-width: 58px; font-size: 11px; padding: 0 2px; border: 1px solid ' + TOKENS.colors.border +
      '; border-radius: ' + TOKENS.radius.sm + '; background: ' + TOKENS.colors.surface + '; color: ' + TOKENS.colors.text + '; flex-shrink: 0; cursor: pointer';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = 'token';
    sel.appendChild(first);
    for (var i = 0; i < toks.length; i++) {
      var o = document.createElement('option');
      o.value = 'var(' + toks[i].name + ')';
      o.textContent = toks[i].name + '  ' + toks[i].value;
      sel.appendChild(o);
    }
    sel.addEventListener('change', function() {
      if (sel.value) onPick(sel.value);
      sel.value = '';
    });
    return sel;
  }

  // Name hints per property family: a 16px padding should match
  // --space-4, not --font-base, when both are 16px.
  var TOKEN_HINTS = [
    [/^(color|background-color|border(-\w+)?-color|outline-color|fill|stroke)$/, /colou?r|ink|brand|bg|surface|text|accent|primary|secondary|neutral|gray|grey|line/],
    [/^(padding|margin|gap|row-gap|column-gap|inset|top|right|bottom|left)/, /space|spacing|gap|gutter|pad|margin|inset|size/],
    [/^(font-size)$/, /font|text|fs|type|size/],
    [/^(line-height)$/, /line|leading|lh/],
    [/^(border(-\w+)*-radius)$/, /radius|round|corner/],
    [/^(width|height|min-|max-)/, /size|width|height|media|w-|h-|container|screen/]
  ];

  function looksLikeColor(v) {
    return /^#[0-9a-f]{3,8}$|^rgba?\(|^hsla?\(|^oklch\(|^[a-z]+$/i.test(String(v).trim()) && !/^\d/.test(String(v).trim());
  }

  // tokenFor names the design token (CSS custom property in scope on the
  // element) whose value equals `value` and fits the property: a colour
  // property only takes a colour token, and a name that suits the property
  // (--space-4 for padding) wins over one that only shares the value.
  // Ties carry up to five names and the total, never an arbitrary winner.
  function tokenFor(element, value, property) {
    if (!element || !value || /var\(/.test(value)) return '';
    var want = normalizeTokenValue(value);
    if (!want) return '';
    var vars = [];
    try { vars = discoverCSSVariables(element); } catch (e) { vars = []; }
    var isColorProp = property ? /colou?r$|^fill$|^stroke$/.test(property) : looksLikeColor(value);
    var hint = null;
    for (var h = 0; property && h < TOKEN_HINTS.length; h++) {
      if (TOKEN_HINTS[h][0].test(property)) { hint = TOKEN_HINTS[h][1]; break; }
    }
    var names = [], definitions = [], count = 0, bestScore = -1;
    for (var i = 0; i < vars.length; i++) {
      if (normalizeTokenValue(vars[i].value) !== want) continue;
      if (isColorProp !== looksLikeColor(vars[i].value)) continue;
      var score = hint && hint.test(vars[i].name) ? 1 : 0;
      if (score < bestScore) continue;
      if (score > bestScore) { names = []; definitions = []; count = 0; bestScore = score; }
      count++;
      if (names.length < 5) {
        names.push(vars[i].name);
        var site = vars[i].definition || {};
        definitions.push({ value: vars[i].value, selector: site.selector || 'definition unavailable', sheet: site.sheet || '' });
      }
    }
    // A length token whose name says nothing about this property is a
    // coincidence of value, not a match.
    if (!isColorProp && hint && bestScore === 0) return '';
    return count > 1 ? { names: names, definitions: definitions, count: count } : names[0] || '';
  }

  // elementContext: what a coding assistant greps for to find the element.
  function elementContext(element) {
    if (!element || !element.tagName) return null;
    var text = (element.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || '',
      classes: Array.prototype.slice.call(element.classList || []),
      text: text.length > 80 ? text.slice(0, 77) + '...' : text
    };
  }

  // Apply an inline style edit on the selected element and track in state.changes.
  // ---------------------------------------------------------------------------
  // Edit scope: states and breakpoints
  //
  // A design tool edits a button's hover colour or a heading's size on
  // phones without touching the base style. Scoped edits are previewed by
  // rules in <style id="__devtool_scoped_edits"> on the element's
  // data-devtool-oid, and reach the AI with their scope (":hover",
  // "@media (max-width: 767px)") so it writes the matching rule. A state is
  // also forced on the selected element while it is the scope, so the edit
  // shows without hovering.
  // ---------------------------------------------------------------------------
  // agntWritten remembers, per element and property, the inline value the
  // page had before agnt first wrote one, and the authored rule it replaced.
  // After Attach the preview stays in element.style; a second edit must not
  // mistake that preview for the page's own style attribute.
  var agntWritten = typeof WeakMap === 'function' ? new WeakMap() : null;

  function writtenRecord(element, property) {
    if (!agntWritten || !element) return null;
    var m = agntWritten.get(element);
    return m && m[property] ? m[property] : null;
  }

  function rememberWritten(element, property, origInline, source) {
    if (!agntWritten || !element) return;
    var m = agntWritten.get(element);
    if (!m) { m = {}; agntWritten.set(element, m); }
    if (!m[property]) m[property] = { origInline: origInline || '', source: source };
  }

  // authoredSourceFor: authoredSource for the element as the page wrote it,
  // seeing through inline values agnt itself set.
  function authoredSourceFor(element, property, stateScope) {
    var rec = writtenRecord(element, property);
    if (rec && !stateScope) return rec.source;
    var inline = element && element.style ? element.style.getPropertyValue(property).trim() : '';
    return authoredSource(element, property, rec ? rec.origInline : inline, stateScope);
  }

  // =========================================================================
  // §1 In-place Rule Edits
  // =========================================================================

  var SHORTHAND_LONGHANDS = {
    'padding': ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    'margin': ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
    'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
    'border-style': ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'],
    'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
    'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
    'border-top': ['border-top-width', 'border-top-style', 'border-top-color'],
    'border-right': ['border-right-width', 'border-right-style', 'border-right-color'],
    'border-bottom': ['border-bottom-width', 'border-bottom-style', 'border-bottom-color'],
    'border-left': ['border-left-width', 'border-left-style', 'border-left-color'],
    'border': [
      'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
      'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
      'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'
    ],
    'background': [
      'background-color', 'background-image', 'background-position', 'background-size',
      'background-repeat', 'background-origin', 'background-clip', 'background-attachment'
    ],
    'inset': ['top', 'right', 'bottom', 'left'],
    'gap': ['row-gap', 'column-gap'],
    'grid-gap': ['row-gap', 'column-gap'],
    'overflow': ['overflow-x', 'overflow-y'],
    'outline': ['outline-width', 'outline-style', 'outline-color'],
    'flex': ['flex-grow', 'flex-shrink', 'flex-basis'],
    'font': ['font-style', 'font-variant', 'font-weight', 'font-size', 'line-height', 'font-family'],
    'place-items': ['align-items', 'justify-items'],
    'place-content': ['align-content', 'justify-content'],
    'place-self': ['align-self', 'justify-self'],
    'text-decoration': ['text-decoration-line', 'text-decoration-style', 'text-decoration-color']
  };

  var STATE_PSEUDO_RE = /:(hover|focus|focus-visible|focus-within|active|checked|disabled|visited)\b/;
  var cssomScratchSheetRule = null;

  function getCssomScratchSheetStyle() {
    if (cssomScratchSheetRule && cssomScratchSheetRule.style) return cssomScratchSheetRule.style;
    try {
      if (typeof window.CSSStyleSheet === 'function') {
        var s = new window.CSSStyleSheet();
        if (typeof s.insertRule === 'function') {
          s.insertRule('a {}', 0);
          if (s.cssRules && s.cssRules[0] && s.cssRules[0].style) {
            cssomScratchSheetRule = s.cssRules[0];
            return cssomScratchSheetRule.style;
          }
        }
      }
    } catch (e) { /* fall through to detached document style sheet */ }
    try {
      if (document.implementation && typeof document.implementation.createHTMLDocument === 'function') {
        var doc = document.implementation.createHTMLDocument('');
        var st = doc.createElement('style');
        st.textContent = 'a {}';
        if (doc.head) doc.head.appendChild(st);
        if (st.sheet && st.sheet.cssRules && st.sheet.cssRules[0] && st.sheet.cssRules[0].style) {
          cssomScratchSheetRule = st.sheet.cssRules[0];
          return cssomScratchSheetRule.style;
        }
      }
    } catch (e2) { /* fall through */ }
    if (!cssomScratchEl) cssomScratchEl = document.createElement('div');
    return cssomScratchEl.style;
  }

  // normaliseCssValueViaSheet writes property: value onto a scratch declaration
  // in agnt's own detached CSSStyleSheet and reads it back so CSSOM-normalised
  // forms (#fff vs rgb(255, 255, 255), 0 vs 0px) compare equal.
  function normaliseCssValueViaSheet(property, value) {
    var raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw || !property || property.indexOf('--') === 0) return raw;
    var style = getCssomScratchSheetStyle();
    if (!style) return normaliseCssValue(property, raw);
    try {
      style.cssText = '';
      style.setProperty(property, raw);
      var norm = style.getPropertyValue(property);
      if (norm && norm.trim()) return norm.trim();
      var lhs = SHORTHAND_LONGHANDS[property];
      if (lhs && lhs.length) {
        var parts = [];
        for (var i = 0; i < lhs.length; i++) {
          parts.push(style.getPropertyValue(lhs[i]).trim());
        }
        var joined = parts.join('|');
        if (joined.replace(/\|/g, '')) return joined;
      }
    } catch (e) { /* fallback */ }
    return normaliseCssValue(property, raw);
  }

  function normSelectorText(sel) {
    return String(sel || '').replace(/\s+/g, ' ').trim();
  }

  function matchesSelectorSafe(el, selector) {
    if (!el || el.nodeType !== 1 || !selector) return false;
    var parts = splitSelectorList(selector);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (!part) continue;
      try {
        if (el.matches(part)) return true;
      } catch (e) { /* unsupported selector */ }
    }
    return false;
  }

  function allPageStyleSheets() {
    var out = [];
    var sheets = document.styleSheets || [];
    for (var i = 0; i < sheets.length; i++) {
      var sh = sheets[i];
      if (!sh || (isAgntSheet(sh) && !isTargetSheet(sh))) continue;
      if (out.indexOf(sh) === -1) out.push(sh);
    }
    var adopted = document.adoptedStyleSheets;
    if (adopted && adopted.length) {
      for (var j = 0; j < adopted.length; j++) {
        var ash = adopted[j];
        if (!ash || isAgntSheet(ash)) continue;
        if (out.indexOf(ash) === -1) out.push(ash);
      }
    }
    return out;
  }

  function fingerprintSheet(sheet) {
    if (!sheet) return '';
    if (sheet.href) return 'href:' + sheet.href;
    var node = sheet.ownerNode;
    if (node) {
      var tag = node.tagName ? node.tagName.toLowerCase() : 'style';
      var id = node.id ? ('#' + node.id) : '';
      var sheets = allPageStyleSheets();
      var idx = sheets.indexOf(sheet);
      return tag + id + '@' + idx;
    }
    var all = allPageStyleSheets();
    return 'adopted@' + all.indexOf(sheet);
  }

  function conditionRuleInfo(r) {
    if (!r || !r.cssRules) return null;
    if (r.selectorText) return null;
    var ctorName = r.constructor && r.constructor.name ? String(r.constructor.name) : '';
    var cssTxt = '';
    try { cssTxt = typeof r.cssText === 'string' ? r.cssText : ''; } catch (e) { cssTxt = ''; }
    if (r.media || /MediaRule/i.test(ctorName)) {
      var mCond = r.conditionText || (r.media && r.media.mediaText) || '';
      var mActive = true;
      if (mCond && typeof window.matchMedia === 'function') {
        try { mActive = !!window.matchMedia(mCond).matches; } catch (e2) { mActive = true; }
      }
      return { kind: 'media', label: '@media ' + normalizeCondition(mCond), active: mActive, isContainer: false };
    }
    if (/ContainerRule/i.test(ctorName) || /^@container\b/i.test(cssTxt)) {
      var name = r.containerName || '';
      var query = normalizeCondition(r.containerQuery || r.conditionText || cssTxt.split('{')[0].replace(/^@container\s+/i, ''));
      if (!name) {
        var named = /^(?!not\s)([\w-]+)\s+(.+)$/i.exec(query);
        if (named) { name = named[1]; query = named[2]; }
      } else if (query.indexOf(name + ' ') === 0) query = query.slice(name.length + 1);
      return { kind: 'container', name: name, key: 'cq:' + name + '|' + query,
        label: '@container ' + (name ? name + ' ' : '') + query, active: true, isContainer: true };
    }
    if (/SupportsRule/i.test(ctorName) || /^@supports\b/i.test(cssTxt)) {
      var sCond = r.conditionText || '';
      var sActive = false;
      if (sCond && window.CSS && typeof window.CSS.supports === 'function') {
        try { sActive = !!window.CSS.supports(sCond); } catch (e3) { sActive = false; }
      }
      return { kind: 'supports', label: '@supports ' + sCond, active: sActive, isContainer: false };
    }
    if (/LayerBlockRule/i.test(ctorName) || /^@layer\b/i.test(cssTxt) || (typeof r.name === 'string' && r.conditionText === undefined)) {
      var lName = typeof r.name === 'string' ? r.name : '';
      return { kind: 'layer', label: lName ? ('@layer ' + lName) : '@layer', active: true, isContainer: false };
    }
    if (r.conditionText !== undefined) {
      return { kind: 'other', label: String(r.conditionText || ''), active: true, isContainer: false };
    }
    return { kind: 'group', label: '', active: true, isContainer: false };
  }

  // walkReadableRules visits every CSSStyleRule in document.styleSheets and
  // document.adoptedStyleSheets (excluding agnt's own sheets), tracking
  // enclosing @media/@supports/@container/@layer conditions and CSS nesting.
  function walkReadableRules(visitor) {
    var sheets = allPageStyleSheets();
    var unreadable = 0;
    var order = 0;

    // Layer order is set by first appearance, including ordering statements.
    var layerNames = [];
    function layerRank(parts, name) {
      var key = parts.filter(function(c) { return c.kind === 'layer'; })
        .map(function(c) { return c.rank; }).join('.') + ':' + name;
      if (layerNames.indexOf(key) < 0) layerNames.push(key);
      return layerNames.indexOf(key);
    }

    function visit(rules, sheet, condParts, active, inContainer, parentSel) {
      if (!rules) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (!r) continue;
        if (r.type === 3 && r.styleSheet) {
          var imported, condition = r.media && r.media.mediaText;
          try { imported = r.styleSheet.cssRules; } catch (e) { unreadable++; continue; }
          // An @import with a media list acts like an @media around the sheet.
          var importActive = !condition || !window.matchMedia || window.matchMedia(condition).matches;
          visit(imported, r.styleSheet, condition ? condParts.concat([{ kind: 'media',
            label: '@media ' + normalizeCondition(condition), active: importActive, isContainer: false }]) : condParts,
            active && importActive, inContainer, parentSel);
          continue;
        }
        order++;
        if (r.nameList) {
          Array.prototype.forEach.call(r.nameList, function(name) { layerRank(condParts, name); });
        }
        if (r.cssRules && !r.selectorText) {
          var ci = conditionRuleInfo(r);
          var nextCond = condParts;
          var nextActive = active;
          var nextContainer = inContainer;
          if (ci) {
            if (ci.kind === 'layer') ci.rank = layerRank(condParts, r.name || '#' + order);
            if (ci.label) nextCond = condParts.concat([ci]);
            if (!ci.active) nextActive = false;
            if (ci.isContainer) nextContainer = true;
          }
          visit(r.cssRules, sheet, nextCond, nextActive, nextContainer, parentSel);
          continue;
        }
        var written = r.selectorText || (parentSel && r.style ? '&' : '');
        if (!written || !r.style) continue;
        var resolved = parentSel ? resolveNested(written, parentSel) : written;
        if (r.selectorText && r.cssRules && r.cssRules.length) {
          visit(r.cssRules, sheet, condParts, active, inContainer, resolved);
        }
        visitor({
          rule: r,
          sheet: sheet,
          writtenSelector: written,
          resolvedSelector: resolved,
          parentSelector: parentSel,
          conditions: condParts,
          layers: condParts.filter(function(c) { return c.kind === 'layer'; }).map(function(c) { return c.rank; }),
          conditionText: condParts.map(function(c) { return c.label; }).join(' '),
          layer: condParts.filter(function(c) { return c.kind === 'layer'; }).map(function(c) { return c.label; }).join(' '),
          supports: condParts.filter(function(c) { return c.kind === 'supports'; }).map(function(c) { return c.label; }).join(' '),
          media: condParts.filter(function(c) { return !c.isContainer && c.kind !== 'layer' && c.kind !== 'supports'; }).map(function(c) { return c.label; }).join(' '),
          container: condParts.filter(function(c) { return c.isContainer; }).map(function(c) { return c.label; }).join(' '),
          conditionsActive: active,
          inContainer: inContainer,
          order: order
        });
      }
    }

    for (var si = 0; si < sheets.length; si++) {
      var sheet = sheets[si];
      if (sheet.disabled) continue;
      if (sheet.ownerNode && sheet.ownerNode.isConnected === false) continue;
      var rules = null;
      try { rules = sheet.cssRules; } catch (e) { unreadable++; continue; }
      if (rules) visit(rules, sheet, [], true, false, '');
    }
    return { unreadable: unreadable };
  }

  // isRuleInDocument verifies CSSRule identity by strict object reference (===)
  // across document.styleSheets and document.adoptedStyleSheets. Never matches
  // by selectorText or rule index.
  function isRuleInDocument(targetRule) {
    if (!targetRule) return null;
    var found = null;
    walkReadableRules(function(ctx) {
      if (!found && ctx.rule === targetRule) {
        found = ctx;
      }
    });
    return found;
  }

  function readRuleDeclForProp(rule, property) {
    if (!rule || !rule.style) return null;
    var shorthands = shorthandsFor(property);
    var value = rule.style.getPropertyValue(property);
    var via = '';
    var prioProp = property;
    if (!value) {
      for (var sh = 0; sh < shorthands.length && !value; sh++) {
        value = rule.style.getPropertyValue(shorthands[sh]);
        if (value) { via = shorthands[sh]; prioProp = via; }
      }
    } else if (shorthands.length) {
      var cssTxt = typeof rule.style.cssText === 'string' ? rule.style.cssText : '';
      var explicitLonghand = cssTxt && new RegExp('(?:^|[;\\s])' + property.replace(/-/g, '\\-') + '\\s*:', 'i').test(cssTxt);
      if (!explicitLonghand) {
        for (var sh2 = 0; sh2 < shorthands.length; sh2++) {
          var shVal = rule.style.getPropertyValue(shorthands[sh2]);
          if (shVal) {
            via = shorthands[sh2];
            prioProp = via;
            value = shVal;
            break;
          }
        }
      }
    }
    if (!value) return null;
    return {
      value: value.trim(),
      via: via,
      priority: rule.style.getPropertyPriority(prioProp) || '',
      important: rule.style.getPropertyPriority(prioProp) === 'important'
    };
  }

  function declarationWins(candidate, previous) {
    if (!previous) return true;
    if (candidate.important !== previous.important) return candidate.important;
    if (!!candidate.inline !== !!previous.inline) return !!candidate.inline;
    var a = candidate.layers || [], b = previous.layers || [];
    for (var i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] === b[i]) continue;
      var later = i === a.length || (i < b.length && a[i] > b[i]);
      return candidate.important ? !later : later;
    }
    return (compareSpecificity(candidate.spec, previous.spec) || (candidate.order - previous.order)) >= 0;
  }

  // findWinningRuleForElement finds the readable in-scope CSSRule object that
  // currently supplies `property` on `element` (seeing through agnt's own
  // inline previews). Returns { rule, sheet, ... } or { inline: true } or
  // { none: true, unreadable }.
  function findWinningRuleForElement(element, property, scope, authored, entries, widthVisitor) {
    if (!element || !property) return { none: true, unreadable: 0 };
    var rec = writtenRecord(element, property);
    var inlineVal = rec ? rec.origInline : (element.style ? element.style.getPropertyValue(property).trim() : '');
    if (!scope && !authored && inlineVal) {
      if (!entries) return { inline: true, value: inlineVal, unreadable: 0 };
      entries.push({ inline: true, selector: 'style attribute', value: inlineVal,
        important: element.style.getPropertyPriority(property) === 'important' });
    }
    var best = null;
    var walkInfo = walkReadableRules(function(ctx) {
      if (widthVisitor) {
        if (!ruleInScope(ctx, ctx.media || '')) return;
      } else if (authored && !scope) {
        if (ctx.supports || !ruleInScope(ctx, scope)) return;
      } else if (!ruleInScope(ctx, scope)) return;
      var decl = readRuleDeclForProp(ctx.rule, property);
      if (!decl) return;
      var parts = splitSelectorList(ctx.resolvedSelector);
      var strongest = null;
      var writtenParts = ctx.parentSelector ? splitSelectorList(ctx.writtenSelector) : parts;
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p].trim();
        var test = selectorForScope(part, scope);
        if (!test || !matchesSelectorSafe(element, test)) continue;
        var spec = selectorSpecificity(part);
        var cand = {
          rule: ctx.rule,
          sheet: ctx.sheet,
          selector: ctx.parentSelector ? (writtenParts.length === parts.length ? writtenParts[p] : ctx.writtenSelector).trim() : part,
          writtenSelector: ctx.writtenSelector,
          resolvedSelector: scopeSelectorForRule(ctx, scope),
          scope: scope,
          nestedIn: ctx.parentSelector || '',
          media: ctx.media,
          supports: ctx.supports,
          layer: ctx.layer,
          container: ctx.container,
          conditionText: ctx.conditionText || '',
          inContainer: ctx.inContainer,
          value: decl.value,
          via: decl.via || '',
          priority: decl.priority,
          important: decl.important,
          spec: spec,
          layers: ctx.layers,
          order: ctx.order
        };
        if (declarationWins(cand, strongest)) strongest = cand;
      }
      if (!strongest) return;
      if (widthVisitor && ctx.media) widthVisitor(ctx.media);
      if (entries) entries.push(strongest);
      if (declarationWins(strongest, best)) best = strongest;
    });
    if (!best) {
      return { none: true, unreadable: walkInfo.unreadable };
    }
    best.unreadable = walkInfo.unreadable;
    best.sheetName = sheetLabel(best.sheet, best.rule);
    return best;
  }

  function hasAnyImportantRuleForElement(element, property) {
    if (!element || !property) return false;
    var found = false;
    walkReadableRules(function(ctx) {
      if (found || !ctx.conditionsActive) return;
      var decl = readRuleDeclForProp(ctx.rule, property);
      if (!decl || !decl.important) return;
      var parts = splitSelectorList(ctx.resolvedSelector);
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p].trim();
        if (!part || STATE_PSEUDO_RE.test(part)) continue;
        try {
          if (element.matches(part)) { found = true; return; }
        } catch (e) { /* ignore */ }
      }
    });
    return found;
  }

  // Match one CSS identifier, including CSS.escape hex escapes and their
  // optional terminating space. A pseudo must be outside the identifier.
  function singleClass(selector, pseudo) {
    if (pseudo) {
      if (selector.slice(-pseudo.length) !== pseudo) return '';
      selector = selector.slice(0, -pseudo.length);
    }
    if (!/^\.(?:[\w\u0080-\uffff-]|\\(?:[\da-f]{1,6}\s?|[^\r\n]))+$/i.test(selector)) return '';
    return selector.slice(1).replace(/\\([\da-f]{1,6}\s?|.)/gi, function(_, v) {
      return /^[\da-f]/i.test(v) ? String.fromCodePoint(parseInt(v, 16)) : v;
    });
  }

  function utilityShape(ctx) {
    if (ctx.parentSelector) return false;
    var sel = ctx.writtenSelector;
    if (!singleClass(sel, '')) {
      return sel.split(',').every(function(part) {
        return /^(?:[a-z][\w-]*|\*|::?before|::?after|:root|\[type\s*=\s*[^\]]+\])$/i.test(part.trim());
      });
    }
    var style = ctx.rule.style, props = [];
    for (var i = 0; i < style.length; i++) {
      if (style[i].indexOf('--tw-') !== 0) props.push(style[i]);
    }
    if (!props.length || props[0].indexOf('--') === 0) return false;
    return props.length === 1 || [props[0]].concat(shorthandsFor(props[0])).some(function(prop) {
      var allowed = SHORTHAND_LONGHANDS[prop] || [];
      return props.every(function(k) { return k === prop || allowed.indexOf(k) >= 0; });
    });
  }

  // Rule actions need the same synchronous evidence even before source loads.
  function scanUtilities() {
    var rules = [], byRule = new Map(), sheets = new Map();
    walkReadableRules(function(ctx) {
      rules.push(ctx);
      byRule.set(ctx.rule, ctx);
      var info = sheets.get(ctx.sheet);
      if (!info) {
        info = { pure: true, marker: false };
        sheets.set(ctx.sheet, info);
      }
      ctx.utilities = ctx.conditions.some(function(c) { return c.kind === 'layer' && c.label === '@layer utilities'; });
      // An explicit utilities layer identifies its own rules only.
      if (info.pure && (ctx.utilities || !utilityShape(ctx))) info.pure = false;
      var style = ctx.rule.style;
      for (var i = 0; !info.marker && i < style.length; i++) {
        if (/^--tw-/.test(style[i])) info.marker = true;
      }
    });

    return { rules: rules, byRule: byRule, sheets: sheets };
  }

  function utilityEditReason(match, scan) {
    var ctx = scan.byRule.get(match.rule);
    if (!ctx) return '';
    var info = scan.sheets.get(ctx.sheet);
    if (!info.marker || !(ctx.utilities || (info.pure && singleClass(ctx.writtenSelector, '')))) return '';
    return ctx.writtenSelector + " is a Tailwind utility generated from your markup; change the element's class instead (the row's source hint names the class)";
  }

  function findCandidateRulesForSelection(property, selOverride) {
    var sel = selOverride || activeSelection();
    if (!sel || sel.length === 0) return { candidates: [], unreadable: 0 };
    var scope = ruleScope();
    var seenRules = [];
    var candidates = [];
    var walkInfo = walkReadableRules(function(ctx) {
      if (!ruleInScope(ctx, scope) || seenRules.indexOf(ctx.rule) !== -1) return;
      var baseSel = scopeSelectorForRule(ctx, scope);
      if (!baseSel) return;
      var allMatch = true;
      for (var si = 0; si < sel.length; si++) {
        if (!matchesSelectorSafe(sel[si], baseSel)) { allMatch = false; break; }
      }
      if (!allMatch) return;
      seenRules.push(ctx.rule);
      var matchedNodes = queryPageElements(baseSel);
      var extraMatches = matchedNodes.length - sel.length;
      if (extraMatches < 0) extraMatches = 0;
      candidates.push({
        rule: ctx.rule,
        sheet: ctx.sheet,
        sheetName: sheetLabel(ctx.sheet, ctx.rule),
        selector: ctx.writtenSelector,
        writtenSelector: ctx.writtenSelector,
        resolvedSelector: baseSel,
        scope: scope,
        nestedIn: ctx.parentSelector || '',
        media: ctx.media,
        supports: ctx.supports,
        layer: ctx.layer,
        container: ctx.container,
        conditionText: ctx.conditionText || '',
        totalMatches: matchedNodes.length,
        extraMatches: extraMatches,
        order: ctx.order
      });
    });
    var scan = candidates.length && scanUtilities();
    candidates.forEach(function(candidate) {
      candidate.unreadable = walkInfo.unreadable;
      candidate.disabledReason = utilityEditReason(candidate, scan);
    });
    candidates.sort(function(a, b) {
      if (a.extraMatches !== b.extraMatches) return a.extraMatches - b.extraMatches;
      return a.order - b.order;
    });
    return { candidates: candidates, unreadable: walkInfo.unreadable };
  }

  // Apply requires a single shared winner. Add lists matching rules in this scope.
  function resolveRuleEditAction(property) {
    var sel = activeSelection();
    if (sel.length === 0) {
      return { mode: 'none', reason: 'no-selection' };
    }
    var sharedRule = null;
    var firstMatch = null;
    var allSameRule = true;
    var maxUnreadable = 0;
    for (var i = 0; i < sel.length; i++) {
      var m = findWinningRuleForElement(sel[i], property, ruleScope());
      if (m.unreadable && m.unreadable > maxUnreadable) maxUnreadable = m.unreadable;
      if (!m || !m.rule || m.inline || m.none) {
        allSameRule = false;
        break;
      }
      if (i === 0) {
        sharedRule = m.rule;
        firstMatch = m;
      } else if (m.rule !== sharedRule) {
        // Strict CSSRule object identity — never selectorText.
        allSameRule = false;
        break;
      }
    }
    if (allSameRule && sharedRule && firstMatch) {
      return {
        mode: 'apply',
        disabledReason: utilityEditReason(firstMatch, scanUtilities()),
        unreadable: maxUnreadable,
        rule: sharedRule,
        sheet: firstMatch.sheet,
        match: firstMatch
      };
    }
    var candRes = findCandidateRulesForSelection(property, sel);
    if (candRes.candidates.length > 0) {
      return {
        mode: 'add',
        disabledReason: candRes.candidates.every(function(c) { return c.disabledReason; }) ?
          candRes.candidates[0].disabledReason : '',
        unreadable: candRes.unreadable,
        candidates: candRes.candidates
      };
    }
    return { mode: 'none', reason: candRes.unreadable ? 'cross-origin' : 'no-candidates' };
  }

  function touchedPropertiesForRuleEdit(property, value) {
    var out = [];
    var known = SHORTHAND_LONGHANDS[property];
    if (known && known.length) {
      for (var i = 0; i < known.length; i++) {
        if (out.indexOf(known[i]) === -1) out.push(known[i]);
      }
    }
    try {
      var scratch = getCssomScratchSheetStyle();
      if (scratch) {
        scratch.cssText = '';
        scratch.setProperty(property, String(value || ''));
        for (var j = 0; j < scratch.length; j++) {
          var p = scratch[j];
          if (p && out.indexOf(p) === -1) out.push(p);
        }
      }
    } catch (e) { /* ignore */ }
    if (out.length === 0) out.push(property);
    return out;
  }

  function captureRuleProps(rule, propList) {
    var saved = [];
    if (!rule || !rule.style) return saved;
    for (var i = 0; i < propList.length; i++) {
      var p = propList[i];
      saved.push({
        property: p,
        value: rule.style.getPropertyValue(p) || '',
        priority: rule.style.getPropertyPriority(p) || ''
      });
    }
    return saved;
  }

  // restoreRuleProps writes back ONLY the properties saved in savedProps,
  // never touching rule.style.cssText so any app changes to other properties
  // on the same rule survive undo and reset.
  function restoreRuleProps(rule, savedProps, primaryProp) {
    if (!rule || !rule.style || !savedProps) return;
    var allEmpty = true;
    for (var i = 0; i < savedProps.length; i++) {
      var sp = savedProps[i];
      if (sp.value) {
        allEmpty = false;
        rule.style.setProperty(sp.property, sp.value, sp.priority || '');
      } else {
        rule.style.removeProperty(sp.property);
      }
    }
    if (allEmpty && primaryProp) {
      try {
        if (rule.style.getPropertyValue(primaryProp)) {
          rule.style.removeProperty(primaryProp);
        }
      } catch (e) { /* ignore */ }
    }
  }

  function readComputedForToggle(el, property) {
    if (!el) return '';
    try {
      var cs = getComputedStyle(el);
      var v = cs.getPropertyValue(property);
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        return String(v).trim();
      }
      var lhs = SHORTHAND_LONGHANDS[property];
      if (lhs && lhs.length) {
        var parts = [];
        for (var i = 0; i < lhs.length; i++) {
          parts.push(String(cs.getPropertyValue(lhs[i]) || '').trim());
        }
        return parts.join('|');
      }
      return String(v || '').trim();
    } catch (e) {
      return '';
    }
  }

  // A dormant selector or condition cannot affect computed style. In that
  // case check the declaration against the other rules in the target scope.
  function checkRuleInScope(scope, rule, property, value, priority, members, kept) {
    if (!scope) return runToggleCheckOnRule(rule, property, value, priority, members, kept);
    var live = [], effective = [], losing = [], lifted = [];
    var inactiveMedia = scope.indexOf('@media ') === 0 && typeof window.matchMedia === 'function' && !window.matchMedia(scopeCondition(scope).slice(7)).matches;
    members.forEach(function(el) {
      if (!el.isConnected) return;
      if (scopeState(scope) || inactiveMedia || (scope.indexOf('@container ') === 0 && !containerMatches(el, scope))) {
        var winner = findWinningRuleForElement(el, property, scope);
        (winner.rule === rule ? effective : losing).push(el);
      } else {
        live.push(el);
        if (kept.indexOf(el) !== -1) lifted.push({ el: el, value: setScopedValue(el, scope, property, '') });
      }
    });
    try {
      var result = runToggleCheckOnRule(rule, property, value, priority, live, []);
      return { effective: effective.concat(result.effective), losing: losing.concat(result.losing) };
    } finally {
      lifted.forEach(function(item) { setScopedValue(item.el, scope, property, item.value); });
    }
  }

  // runToggleCheckOnRule tests whether the edited declaration on `rule`
  // actually wins on each connected member by removing agnt's declaration for
  // a moment in the same synchronous task and putting it back. A member counts
  // as effective ONLY if removing the declaration changes its computed value.
  function runToggleCheckOnRule(rule, property, value, priority, members, keepOverrideSet) {
    var effective = [];
    var losing = [];
    if (!rule || !rule.style || !members || members.length === 0) {
      return { effective: effective, losing: losing };
    }
    var live = [];
    for (var i = 0; i < members.length; i++) {
      if (members[i] && members[i].isConnected) live.push(members[i]);
    }
    if (live.length === 0) return { effective: effective, losing: losing };

    var touched = touchedPropertiesForRuleEdit(property, value);

    // If a member has a kept per-element agnt inline override on this property,
    // temporarily lift that inline override during the synchronous toggle check
    // so we measure whether the rule itself wins over other page rules.
    var liftedInline = [];
    if (keepOverrideSet && keepOverrideSet.length) {
      for (var ki = 0; ki < live.length; ki++) {
        var km = live[ki];
        if (keepOverrideSet.indexOf(km) !== -1 && km.style) {
          var kVal = km.style.getPropertyValue(property);
          var kPrio = km.style.getPropertyPriority(property);
          var kLongs = [];
          for (var kl = 0; kl < touched.length; kl++) {
            var lv = km.style.getPropertyValue(touched[kl]);
            if (lv) kLongs.push({ prop: touched[kl], val: lv, prio: km.style.getPropertyPriority(touched[kl]) });
          }
          if (kVal || kLongs.length) {
            liftedInline.push({ el: km, val: kVal, prio: kPrio, longs: kLongs });
            clearInlineProperty(km, property);
            for (var kl2 = 0; kl2 < touched.length; kl2++) {
              km.style.removeProperty(touched[kl2]);
            }
          }
        }
      }
    }

    var afterVals = [];
    for (var a = 0; a < live.length; a++) {
      afterVals.push(readComputedForToggle(live[a], property));
    }

    // Temporarily remove agnt's declaration (property and any expanded longhands)
    // without touching any other property on the rule.
    var curSnap = captureRuleProps(rule, touched);
    var curDirectVal = rule.style.getPropertyValue(property);
    var curDirectPrio = rule.style.getPropertyPriority(property);

    try {
      rule.style.removeProperty(property);
      for (var ti = 0; ti < touched.length; ti++) {
        rule.style.removeProperty(touched[ti]);
      }

      for (var b = 0; b < live.length; b++) {
        var withoutVal = readComputedForToggle(live[b], property);
        if (withoutVal !== afterVals[b]) {
          effective.push(live[b]);
        } else {
          losing.push(live[b]);
        }
      }
    } finally {
      // Put agnt's declaration back synchronously.
      if (curDirectVal) {
        rule.style.setProperty(property, curDirectVal, curDirectPrio || priority || '');
      } else {
        rule.style.setProperty(property, value, priority || '');
      }
      // If any longhand had distinct values, restore exact snapshot.
      for (var rj = 0; rj < curSnap.length; rj++) {
        if (curSnap[rj].value && !rule.style.getPropertyValue(curSnap[rj].property)) {
          rule.style.setProperty(curSnap[rj].property, curSnap[rj].value, curSnap[rj].priority || '');
        }
      }
      for (var li = 0; li < liftedInline.length; li++) {
        var item = liftedInline[li];
        if (item.val) {
          item.el.style.setProperty(property, item.val, item.prio || '');
        } else if (item.longs && item.longs.length) {
          for (var lli = 0; lli < item.longs.length; lli++) {
            item.el.style.setProperty(item.longs[lli].prop, item.longs[lli].val, item.longs[lli].prio || '');
          }
        }
      }
    }

    return { effective: effective, losing: losing };
  }

  function checkUtilityConfirmNeeded(ruleMatch, sel) {
    var selectorForQuery = ruleMatch.resolvedSelector || ruleMatch.selector;
    var matched = queryPageElements(selectorForQuery);
    var selTags = {};
    for (var i = 0; i < sel.length; i++) {
      if (sel[i] && sel[i].tagName) selTags[sel[i].tagName.toLowerCase()] = true;
    }
    var matchedTags = [];
    var hasOtherTag = false;
    for (var j = 0; j < matched.length; j++) {
      var t = matched[j] && matched[j].tagName ? matched[j].tagName.toLowerCase() : '';
      if (!t) continue;
      if (matchedTags.indexOf(t) === -1) matchedTags.push(t);
      if (!selTags[t]) hasOtherTag = true;
    }
    var tooMany = matched.length > sel.length * 3;
    if (!tooMany && !hasOtherTag) {
      return { needed: false, matchCount: matched.length, tags: matchedTags };
    }
    var tagList = matchedTags.length > 3
      ? (matchedTags.slice(0, 3).join(', ') + ' \u2026')
      : matchedTags.join(', ');
    var message = ruleLabel(ruleMatch) + ' styles ' + matched.length + ' elements on this page' +
      (tagList ? (' (' + tagList + ')') : '') + '. Change all of them?';
    return {
      needed: true,
      matchCount: matched.length,
      tags: matchedTags,
      message: message
    };
  }

  function findOverlappingPerElementChanges(sel, property) {
    var out = [];
    for (var i = 0; i < sel.length; i++) {
      var el = sel[i];
      var ledger = getLedger(el, false);
      if (!ledger || !ledger.changes) continue;
      for (var j = 0; j < ledger.changes.length; j++) {
        if (ledger.changes[j].property === property && ledger.changes[j].scope === editScopeLabel()) {
          out.push({ element: el, ledger: ledger, change: ledger.changes[j] });
          break;
        }
      }
    }
    return out;
  }

  function isAnySelectionFrameLocked() {
    if (state.frameClient && state.frameClient.active) return true;
    if (!state.frameSession || !state.frameSession.active || !state.frameSession.element) return false;
    return activeSelection().some(isElementLockedByFrame);
  }

  function pendingRuleEdits() {
    var out = [];
    for (var i = 0; i < state.ruleEdits.length; i++) {
      var re = state.ruleEdits[i];
      if (re && !re.attached && !re.converted) out.push(re);
    }
    return out;
  }

  function hasUnattachedRuleEdits() {
    return pendingRuleEdits().length > 0;
  }

  function findActiveRuleEditForElement(el, property) {
    if (!el || !property) return null;
    for (var i = state.ruleEdits.length - 1; i >= 0; i--) {
      var re = state.ruleEdits[i];
      if (!re || re.converted || re.scope !== ruleScope() || re.property !== property) continue;
      if (re.attached) continue;
      var sel = re.resolvedSelector || re.selector;
      if (sel && matchesSelectorSafe(el, sel)) return re;
    }
    return null;
  }

  function markScopedOverride(el, change) {
    var re = findActiveRuleEditForElement(el, change.property);
    if (!re) return;
    change.overridesRuleEdit = re.id;
    change.overridesRuleSelector = ruleLabel(re);
  }

  function needsImportantForPerElementOverride(el, property, ruleEdit) {
    if (ruleEdit && ruleEdit.priority === 'important') return true;
    return hasAnyImportantRuleForElement(el, property);
  }

  function getRuleEdits() {
    return state.ruleEdits.slice();
  }

  function showRuleLosingBanner(property, newValue, losingMembers, totalSelected) {
    var msg = 'This rule doesn\'t win on ' + losingMembers.length + ' of the ' + totalSelected +
      (state.editTarget ? ' matching elements' : ' selected elements');
    if (!state.panel) return;
    var existing = state.panel.querySelector('[data-rule-losing-banner]');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var banner = ui.toolbar();
    banner.setAttribute('data-rule-losing-banner', '1');
    banner.style.height = 'auto';
    banner.style.padding = '6px ' + TOKENS.spacing.md;
    banner.style.background = TOKENS.colors.warningBg;
    banner.style.borderBottomColor = TOKENS.colors.warningBorder;
    var txt = ui.caption(msg);
    txt.style.color = TOKENS.colors.warningFg;
    txt.setAttribute('data-rule-losing-message', '1');
    var btn = ui.button('Edit ' + losingMembers.length + ' per element', function() {
      var vals = [];
      for (var i = 0; i < losingMembers.length; i++) vals.push(newValue);
      applyMultiStyleEdit(losingMembers, property, vals, undefined, undefined, { commitStep: true, forceQueue: true });
      refreshRowForProperty(property);
      if (banner.parentNode) banner.parentNode.removeChild(banner);
    });
    btn.setAttribute('data-rule-losing-per-element', '1');
    btn.style.flex = 'none';
    banner.appendChild(txt);
    banner.appendChild(btn);
    var content = state.panel.querySelector('#__devtool-style-content');
    if (content && content.parentNode) {
      content.parentNode.insertBefore(banner, content);
    } else {
      state.panel.appendChild(banner);
    }
  }

  function clearRuleLosingBanner() {
    if (!state.panel) return;
    var existing = state.panel.querySelector('[data-rule-losing-banner]');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  function buildRuleSourceSnapshot(ruleMatch, property, origVal, origPrio) {
    var src = {
      selector: ruleMatch.selector || ruleMatch.writtenSelector || '',
      sheet: ruleMatch.sheetName || (ruleMatch.sheet ? sheetLabel(ruleMatch.sheet, ruleMatch.rule) : ''),
      media: ruleMatch.media || '',
      container: ruleMatch.container || '',
      value: origVal || '',
      important: origPrio === 'important'
    };
    if (ruleMatch.layer) src.layer = ruleMatch.layer;
    if (ruleMatch.supports) src.supports = ruleMatch.supports;
    if (ruleMatch.nestedIn) src.nestedIn = ruleMatch.nestedIn;
    if (ruleMatch.via) src.via = ruleMatch.via;
    return src;
  }

  // applyRuleEditCore performs the in-place CSSRule edit, runs the synchronous
  // toggle check, records per-property undo state, and starts revalidation.
  function applyRuleEditCore(ruleMatch, property, newValue, opts) {
    opts = opts || {};
    var scope = ruleScope();
    var label = editScopeLabel();
    if (!state.applyingFrameOp && isAnySelectionFrameLocked()) {
      showNotice('warning', 'Frame session open', 'Rule edits are disabled while editing in responsive mode.');
      return { ok: false, reason: 'frame-locked' };
    }
    if (!ruleMatch || !ruleMatch.rule || !ruleMatch.rule.style) {
      return { ok: false, reason: 'no-rule' };
    }
    if (hasUnattachedRuleEdits()) {
      revalidateRuleEdits('edit');
    }
    var scan = scanUtilities();
    var disabledReason = utilityEditReason(ruleMatch, scan);
    if (disabledReason) return { ok: false, reason: disabledReason };
    var loc = scan.byRule.get(ruleMatch.rule);
    if (!loc || scope !== ruleMatch.scope || loc.conditionText !== ruleMatch.conditionText ||
        !ruleInScope(loc, scope) || scopeSelectorForRule(loc, scope) !== ruleMatch.resolvedSelector) {
      return { ok: false, reason: 'rule-not-in-document' };
    }
    var sel = opts.targeted ? queryPageElements(ruleMatch.resolvedSelector) : activeSelection();
    if (!state.applyingFrameOp && sel.some(isElementLockedByFrame)) return { ok: false, reason: 'frame-locked' };
    if (sel.length === 0) return { ok: false, reason: 'no-selection' };

    if (!scopeAvailable(state.scope, sel)) {
      return { ok: false, reason: state.scope.indexOf('cq:') === 0 ? 'no-container' : 'invalid-state' };
    }
    var rule = ruleMatch.rule;
    var resolvedSel = ruleMatch.resolvedSelector || loc.resolvedSelector || rule.selectorText;
    var writtenSel = ruleMatch.writtenSelector || rule.selectorText;
    var condText = loc.conditionText;
    var newValStr = String(newValue === null || newValue === undefined ? '' : newValue).trim();
    if (!newValStr) return { ok: false, reason: 'empty-value' };
    if (window.CSS && window.CSS.supports && !window.CSS.supports(property, newValStr)) {
      showNotice('warning', 'Cannot preview rule edit', 'Invalid value for ' + property + '.');
      return { ok: false, reason: 'invalid-value' };
    }

    var existingRe = null;
    for (var ei = 0; ei < state.ruleEdits.length; ei++) {
      var candRe = state.ruleEdits[ei];
      if (candRe && !candRe.attached && !candRe.converted && candRe.rule === rule && candRe.property === property) {
        if (candRe.scope !== scope) {
          showNotice('warning', 'Rule already edited', 'Attach or undo the edit to ' + ruleLabel(candRe) + ' first.');
          return { ok: false, reason: 'scope-conflict' };
        }
        existingRe = candRe;
        break;
      }
    }

    var newRule = !!isTargetSheet(loc.sheet);
    var evidence = newRule && (existingRe ? existingRe.evidence : placementEvidence(sel, property, scope));
    var beforeDecl = readRuleDeclForProp(rule, property);
    var beforeVal = beforeDecl ? beforeDecl.value : (rule.style.getPropertyValue(property) || '').trim();
    var beforePrio = beforeDecl ? beforeDecl.priority : (rule.style.getPropertyPriority(property) || '');
    var priority = opts.priority !== undefined ? String(opts.priority || '') : beforePrio;

    // Handle overlapping per-element changes on selected elements.
    var overlaps = findOverlappingPerElementChanges(sel, property);
    var droppedSubs = [];
    var keepOverrideEls = [];
    if (overlaps.length > 0 && opts.overlapMode === 'drop') {
      for (var oi = 0; oi < overlaps.length; oi++) {
        var ov = overlaps[oi];
        var el = ov.element;
        var ledger = ov.ledger;
        var snap = snapshotLedgerFor(ledger, [property], label);
        var prevInl = scope ? getScopedValue(el, label, property) : el.style ? el.style.getPropertyValue(property) : '';
        var prevInlPrio = el.style ? el.style.getPropertyPriority(property) : '';
        var key = property + '|' + label;
        var origRec = ledger.originalValues[key];
        var restoreInline = origRec ? origRec.inline : '';
        if (scope) setScopedValue(el, label, property, '');
        else if (restoreInline) el.style.setProperty(property, restoreInline);
        else clearInlineProperty(el, property);
        delete ledger.originalValues[key];
        for (var ci = ledger.changes.length - 1; ci >= 0; ci--) {
          if (ledger.changes[ci].property === property && ledger.changes[ci].scope === label) {
            ledger.changes.splice(ci, 1);
            break;
          }
        }
        droppedSubs.push({
          type: 'change',
          elementRef: el,
          property: property,
          scope: label,
          before: prevInl || '',
          beforePriority: prevInlPrio || '',
          after: restoreInline || '',
          ledgerSnap: snap
        });
      }
    } else if (overlaps.length > 0 && opts.overlapMode === 'keep') {
      for (var ki = 0; ki < overlaps.length; ki++) {
        keepOverrideEls.push(overlaps[ki].element);
      }
    }

    // Save ONLY the properties this step touches (and expanded longhands for shorthands).
    var touched = touchedPropertiesForRuleEdit(property, newValStr);
    var savedProps = captureRuleProps(rule, touched);

    // If this longhand was originally authored via a shorthand, capture the
    // shorthand's longhands once on the first step so row Reset can restore it.
    var shorthandOrigin = null;
    if (!existingRe && beforeDecl && beforeDecl.via) {
      var shTouched = touchedPropertiesForRuleEdit(beforeDecl.via, beforeDecl.value);
      shorthandOrigin = {
        shorthand: beforeDecl.via,
        props: captureRuleProps(rule, shTouched)
      };
    }

    // Apply in place on the CSSRule itself (never a scoped copy rule).
    rule.style.setProperty(property, newValStr, priority);

    // Run synchronous toggle check on selected members.
    var toggleRes = checkRuleInScope(scope, rule, property, newValStr, priority, sel, keepOverrideEls);
    var effectiveMembers = toggleRes.effective;
    var losingMembers = toggleRes.losing;

    clearRuleLosingBanner();
    if (losingMembers.length > 0) {
      showRuleLosingBanner(property, newValStr, losingMembers, sel.length);
    }

    // If the rule doesn't win on ANY selected member, restore and refuse to queue.
    if (effectiveMembers.length === 0) {
      restoreRuleProps(rule, savedProps, property);
      for (var di = droppedSubs.length - 1; di >= 0; di--) {
        var ds = droppedSubs[di];
        if (ds.elementRef && ds.elementRef.isConnected) {
          if (scope) setScopedValue(ds.elementRef, label, ds.property, ds.before);
          else if (ds.before) ds.elementRef.style.setProperty(ds.property, ds.before, ds.beforePriority || '');
          else clearInlineProperty(ds.elementRef, ds.property);
          restoreLedgerFor(getLedger(ds.elementRef, true), [ds.property], label, ds.ledgerSnap);
        }
      }
      updateAttachButton();
      return { ok: false, reason: 'not-effective', losingMembers: losingMembers };
    }

    var allMatched = opts.targeted ? sel : queryPageElements(resolvedSel);
    var top = state.history[state.history.length - 1];
    var coalesce = opts.gesture && existingRe && top && !top.attached && top.ruleEditId === existingRe.id &&
      !droppedSubs.length && top.gesture === opts.gesture;
    var stepId = coalesce ? top.id : nextHistoryId();
    var memberSnaps = [];
    for (var mi = 0; mi < effectiveMembers.length; mi++) {
      var mel = effectiveMembers[mi];
      memberSnaps.push({
        element: mel,
        selector: safeGenerateSelector(mel),
        desc: describeElementForGroup(mel, safeGenerateSelector(mel))
      });
    }

    var re;
    var prevReExisted = !!existingRe;
    if (existingRe) {
      re = existingRe;
      re.current = newValStr;
      re.priority = priority;
      re.matches = allMatched.length;
      re.members = effectiveMembers.slice();
      re.effectiveMembers = effectiveMembers.slice();
      re.losingMembers = losingMembers.slice();
      re.memberSnapshots = memberSnaps;
      if (!coalesce) re.steps.push({ historyStep: stepId, props: savedProps });
    } else {
      re = {
        id: 're-' + (state.ruleEditSeq++),
        rule: rule,
        sheetFingerprint: fingerprintSheet(loc.sheet),
        selector: writtenSel,
        resolvedSelector: resolvedSel,
        conditionText: condText,
        property: property,
        scope: scope,
        priority: priority,
        original: beforeVal,
        current: newValStr,
        source: buildRuleSourceSnapshot(ruleMatch, property, beforeVal, beforePrio),
        shorthandOrigin: shorthandOrigin,
        matches: allMatched.length,
        members: effectiveMembers.slice(),
        effectiveMembers: effectiveMembers.slice(),
        losingMembers: losingMembers.slice(),
        memberSnapshots: memberSnaps,
        attached: false,
        converted: false,
        steps: [{ historyStep: stepId, props: savedProps }]
      };
      state.ruleEdits.push(re);
    }

    re.unreadable = ruleMatch.unreadable || 0;
    re.targeted = !!opts.targeted;
    if (newRule) {
      re.kind = 'new-rule';
      re.evidence = evidence;
      re.placement = placementText(evidence);
    }
    var topSeenAt = re.seenAt;
    if (opts.frame) {
      re.frameSession = opts.frame;
      re.framePinned = state.frameSession && state.frameSession.pinned;
      re.seenAt = opts.seenAt;
    }
    if (re.targeted) describeLosses(re);

    // If overlapping per-element changes were kept, mark overridesRuleEdit and
    // ensure their inline preview wins (including !important when needed).
    if (overlaps.length > 0 && opts.overlapMode === 'keep') {
      for (var k2 = 0; k2 < overlaps.length; k2++) {
        var kov = overlaps[k2];
        kov.change.overridesRuleEdit = re.id;
        kov.change.overridesRuleSelector = ruleLabel(re);
        if (!scope && needsImportantForPerElementOverride(kov.element, property, re)) {
          kov.element.style.setProperty(property, kov.change.current, 'important');
        }
      }
    }

    var subs = [];
    for (var sdi = 0; sdi < droppedSubs.length; sdi++) {
      subs.push(droppedSubs[sdi]);
    }
    subs.push({
      type: 'ruleEdit',
      ruleEditId: re.id,
      rule: rule,
      selector: re.selector,
      resolvedSelector: re.resolvedSelector,
      conditionText: re.conditionText,
      property: property,
      before: beforeVal,
      beforePriority: beforePrio,
      after: newValStr,
      afterPriority: priority,
      savedProps: savedProps,
      prevSeenAt: topSeenAt,
      prevReExisted: prevReExisted,
      ruleMatchSnap: {
        targeted: re.targeted,
        newRule: newRule,
        unreadable: re.unreadable,
        rule: rule,
        sheet: loc.sheet,
        sheetName: sheetLabel(loc.sheet, rule),
        selector: ruleMatch.selector || writtenSel,
        writtenSelector: writtenSel,
        resolvedSelector: resolvedSel,
        nestedIn: ruleMatch.nestedIn || '',
        scope: scope,
        media: loc.media,
        supports: loc.supports,
        layer: loc.layer,
        container: loc.container,
        conditionText: condText,
        via: ruleMatch.via || ''
      },
      overlapMode: opts.overlapMode || ''
    });

    if (!state.undoing) {
      if (!state.redoing) state.redo = [];
      if (coalesce) {
        var last = top.subs[top.subs.length - 1];
        last.after = newValStr;
        last.afterPriority = priority;
        top.at = Date.now();
      } else state.history.push({
        id: stepId,
        frameSession: opts.frame, seenAt: opts.seenAt,
        kind: newRule ? 'new-rule' : 'rule-edit',
        gesture: opts.gesture,
        isRuleEdit: true,
        ruleEditId: re.id,
        property: property,
        selector: ruleLabel(re),
        element: effectiveMembers[0] || sel[0],
        subs: subs,
        at: Date.now()
      });
      if (state.history.length > 200) state.history.shift();
    }

    if (scopeState(scope)) applyForcedState();
    if (scope.indexOf('@media ') === 0) {
      var note = state.panel && state.panel.querySelector('#__devtool-style-scope-note');
      if (note) note.textContent = mediaRuleNotice(scope);
    }
    startRuleEditRevalidation();
    syncPrimaryLedger();
    updateAttachButton();
    refreshRowForProperty(property);
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    updateSelectionOutlines();
    return {
      ok: true,
      ruleEdit: re,
      effectiveMembers: effectiveMembers,
      losingMembers: losingMembers
    };
  }

  // Revalidation: MutationObserver (with <link> load/error wait), 500 ms poll
  // while any rule edit is unattached, visibilitychange, edit, and Attach.
  function startRuleEditRevalidation() {
    if (!hasUnattachedRuleEdits()) {
      stopRuleEditRevalidation();
      return;
    }
    if (!state.ruleEditObserver && typeof window.MutationObserver === 'function' && document.documentElement) {
      var watchedLinks = typeof WeakSet === 'function' ? new WeakSet() : null;
      var watchLink = function(linkNode) {
        if (!linkNode || linkNode.tagName !== 'LINK') return;
        var rel = String(linkNode.getAttribute('rel') || '').toLowerCase();
        if (rel.indexOf('stylesheet') === -1) return;
        if (watchedLinks && watchedLinks.has(linkNode)) return;
        if (watchedLinks) watchedLinks.add(linkNode);
        var onDone = function() {
          linkNode.removeEventListener('load', onDone);
          linkNode.removeEventListener('error', onDone);
          if (hasUnattachedRuleEdits()) revalidateRuleEdits('link-load');
        };
        linkNode.addEventListener('load', onDone);
        linkNode.addEventListener('error', onDone);
      };
      state.ruleEditObserver = new window.MutationObserver(function(mutations) {
        if (!hasUnattachedRuleEdits()) return;
        var needImmediate = false;
        for (var i = 0; i < mutations.length; i++) {
          var m = mutations[i];
          if (m.type === 'characterData') {
            var p = m.target && m.target.parentNode;
            if (p && p.tagName === 'STYLE' && !isAgntDOMNode(p)) needImmediate = true;
            continue;
          }
          if (m.type === 'attributes') {
            var t = m.target;
            if (t && t.tagName === 'STYLE' && !isAgntDOMNode(t)) needImmediate = true;
            else if (t && t.tagName === 'LINK') {
              if (t.sheet) needImmediate = true;
              watchLink(t);
            }
            continue;
          }
          if (m.type === 'childList') {
            if (m.target && m.target.tagName === 'STYLE' && !isAgntDOMNode(m.target)) {
              needImmediate = true;
            }
            for (var r = 0; r < m.removedNodes.length; r++) {
              var rn = m.removedNodes[r];
              if (rn && rn.nodeType === 1 && (rn.tagName === 'STYLE' || rn.tagName === 'LINK') && !isAgntDOMNode(rn)) {
                needImmediate = true;
              }
            }
            for (var a = 0; a < m.addedNodes.length; a++) {
              var an = m.addedNodes[a];
              if (!an || an.nodeType !== 1 || isAgntDOMNode(an)) continue;
              if (an.tagName === 'STYLE') {
                needImmediate = true;
              } else if (an.tagName === 'LINK') {
                if (an.sheet) needImmediate = true;
                else watchLink(an);
              }
            }
          }
        }
        if (needImmediate) revalidateRuleEdits('mutation');
      });
      try {
        state.ruleEditObserver.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['href', 'rel', 'media', 'disabled'],
          characterData: true
        });
      } catch (e) { /* ignore */ }
    }
    if (!state.ruleEditPollTimer) {
      state.ruleEditPollTimer = setInterval(function() {
        if (!hasUnattachedRuleEdits()) {
          stopRuleEditRevalidation();
          return;
        }
        revalidateRuleEdits('poll');
      }, 500);
    }
    if (!state.ruleEditVisibilityHandler) {
      state.ruleEditVisibilityHandler = function() {
        if (!document.hidden && hasUnattachedRuleEdits()) {
          revalidateRuleEdits('visibility');
        }
      };
      document.addEventListener('visibilitychange', state.ruleEditVisibilityHandler);
    }
  }

  function stopRuleEditRevalidation() {
    if (state.ruleEditObserver) {
      try { state.ruleEditObserver.disconnect(); } catch (e) { /* ignore */ }
      state.ruleEditObserver = null;
    }
    if (state.ruleEditPollTimer) {
      clearInterval(state.ruleEditPollTimer);
      state.ruleEditPollTimer = null;
    }
    if (state.ruleEditVisibilityHandler) {
      document.removeEventListener('visibilitychange', state.ruleEditVisibilityHandler);
      state.ruleEditVisibilityHandler = null;
    }
  }

  function isRuleEditStillValid(re) {
    if (!re || !re.rule || !re.rule.style) return false;
    var loc = isRuleInDocument(re.rule);
    if (!loc) return false;
    if (scopeSelectorForRule(loc, re.scope) !== re.resolvedSelector) return false;
    var curSel = normSelectorText(loc.writtenSelector);
    if (curSel !== normSelectorText(re.selector)) return false;
    if ((loc.conditionText || '') !== (re.conditionText || '')) return false;
    // Read cssText + edited property value and priority on each tick.
    var _cssText = re.rule.style.cssText;
    if (_cssText === undefined) return false;
    var actualVal = re.rule.style.getPropertyValue(re.property);
    var actualPrio = re.rule.style.getPropertyPriority(re.property) || '';
    var expectedPrio = re.priority || '';
    if (actualPrio !== expectedPrio) return false;

    var expectedNorm = normaliseCssValueViaSheet(re.property, re.current);
    var actualNorm = actualVal ? normaliseCssValueViaSheet(re.property, actualVal) : '';
    if (!actualNorm && SHORTHAND_LONGHANDS[re.property]) {
      var lhs = SHORTHAND_LONGHANDS[re.property];
      var parts = [];
      for (var i = 0; i < lhs.length; i++) {
        parts.push(re.rule.style.getPropertyValue(lhs[i]).trim());
      }
      var joined = parts.join('|');
      if (joined.replace(/\|/g, '')) actualNorm = joined;
    }
    if (actualNorm !== expectedNorm) return false;
    return true;
  }

  // convertRuleEditToPerElement converts a rule edit whose sheet/rule changed
  // before Attach into previewed per-element changes on the winning members
  // only. Gone members are named in the notice and kept with elementGone.
  function convertRuleEditToPerElement(re) {
    if (!re || re.attached || re.converted) return false;
    re.converted = true;

    var label = re.scope || 'inline';
    // If the page moved the same object, remove our declaration from its new context.
    if (re.scope && isRuleInDocument(re.rule) && re.steps.length &&
        normaliseCssValueViaSheet(re.property, re.rule.style.getPropertyValue(re.property)) === normaliseCssValueViaSheet(re.property, re.current) &&
        re.rule.style.getPropertyPriority(re.property) === re.priority) {
      restoreRuleProps(re.rule, re.steps[0].props, re.property);
    }
    var snaps = re.memberSnapshots || [];
    var convertedEntries = [];
    var goneEntries = [];
    var goneNames = [];

    for (var i = 0; i < snaps.length; i++) {
      var sn = snaps[i];
      var el = sn.element;
      var isLive = !!(el && el.isConnected);
      var ledger = getLedger(el, true);
      if (!ledger) continue;
      if (!ledger.selector && sn.selector) ledger.selector = sn.selector;
      var snapBefore = snapshotLedgerFor(ledger, [re.property], label);
      var key = re.property + '|' + label;

      if (isLive) {
        var beforeInline = re.scope ? getScopedValue(el, label, re.property) : el.style ? el.style.getPropertyValue(re.property) : '';
        var beforePrio = el.style ? el.style.getPropertyPriority(re.property) : '';
        var usePrio = (re.priority === 'important' || hasAnyImportantRuleForElement(el, re.property)) ? 'important' : '';
        if (re.scope) setScopedValue(el, label, re.property, re.current);
        else el.style.setProperty(re.property, re.current, usePrio);
        var rec0 = writtenRecord(el, re.property);
        var origInl = rec0 ? rec0.origInline : (beforeInline ? beforeInline.trim() : '');
        if (!ledger.originalValues[key]) {
          ledger.originalValues[key] = {
            value: re.original || rowStyle(el, re.scope).getPropertyValue(re.property).trim(),
            scopeElement: el,
            inline: origInl,
            source: re.source
          };
          if (!re.scope) rememberWritten(el, re.property, origInl, re.source);
        }
        var updated = false;
        for (var ci = 0; ci < ledger.changes.length; ci++) {
          if (ledger.changes[ci].property === re.property && ledger.changes[ci].scope === label) {
            ledger.changes[ci].current = re.current;
            ledger.changes[ci].token = tokenFor(el, re.current, re.property);
            delete ledger.changes[ci].overridesRuleEdit;
            delete ledger.changes[ci].overridesRuleSelector;
            updated = true;
            break;
          }
        }
        if (!updated) {
          ledger.changes.push({
            property: re.property,
            scope: label,
            original: re.original || ledger.originalValues[key].value,
            current: re.current,
            token: tokenFor(el, re.current, re.property),
            source: re.source
          });
        }
        convertedEntries.push({
          elementRef: el,
          property: re.property,
          beforeInline: beforeInline || '',
          beforePrio: beforePrio || '',
          scope: label,
          ledgerSnap: snapBefore
        });
      } else {
        // Gone member: keep in ledger with elementGone metadata so it is never
        // dropped silently, and name it in the notice.
        ledger.elementGone = true;
        ledger.goneElementDesc = sn.desc || describeElementForGroup(el, sn.selector);
        if (!ledger.originalValues[key]) {
          ledger.originalValues[key] = {
            value: re.original || '',
            scopeElement: el,
            inline: '',
            source: re.source
          };
        }
        var foundGone = false;
        for (var gi = 0; gi < ledger.changes.length; gi++) {
          if (ledger.changes[gi].property === re.property && ledger.changes[gi].scope === label) {
            ledger.changes[gi].current = re.current;
            foundGone = true;
            break;
          }
        }
        if (!foundGone) {
          ledger.changes.push({
            property: re.property,
            scope: label,
            original: re.original || '',
            current: re.current,
            token: '',
            source: re.source
          });
        }
        var gName = sn.selector || (sn.desc && sn.desc.id ? '#' + sn.desc.id : (sn.desc && sn.desc.tag ? sn.desc.tag : 'element'));
        goneNames.push(gName);
        goneEntries.push({
          elementRef: el,
          ledger: ledger,
          property: re.property,
          scope: label,
          ledgerSnap: snapBefore,
          name: gName
        });
      }
    }

    // Record the conversion mapping directly on the rule edit's history step(s)
    // so Undo reverts all per-element changes it became in one step.
    var attachedToHistory = false;
    for (var hi = state.history.length - 1; hi >= 0; hi--) {
      var he = state.history[hi];
      if (he && he.isRuleEdit && he.ruleEditId === re.id && !he.attached) {
        he.subs.push({
          type: 'convert',
          ruleEditId: re.id,
          convertedEntries: convertedEntries,
          goneEntries: goneEntries,
          before: re.original,
          after: re.current
        });
        attachedToHistory = true;
        break;
      }
    }
    if (!attachedToHistory) {
      state.history.push({
        id: nextHistoryId(),
        kind: 'convert',
        isRuleEdit: true,
        ruleEditId: re.id,
        property: re.property,
        selector: re.selector,
        subs: [{
          type: 'convert',
          ruleEditId: re.id,
          convertedEntries: convertedEntries,
          goneEntries: goneEntries,
          before: re.original,
          after: re.current
        }],
        at: Date.now()
      });
    }

    var totalMembers = snaps.length;
    if (scopeState(re.scope)) applyForcedState();
    var noticeMsg = 'The stylesheet was reloaded; the change now applies to the ' +
      totalMembers + ' element' + (totalMembers === 1 ? '' : 's') + ' selected when you made it' + (re.scope ? ' in ' + re.scope : '');
    if (goneNames.length > 0) {
      noticeMsg += ' (removed from page: ' + goneNames.join(', ') + ' — kept with elementGone)';
    }
    showNotice('warning', 'Stylesheet reloaded', noticeMsg);

    syncPrimaryLedger();
    updateAttachButton();
    refreshRowForProperty(re.property);
    if (!hasUnattachedRuleEdits()) stopRuleEditRevalidation();
    return true;
  }

  function revalidateRuleEdits(reason) {
    var convertedAny = false;
    for (var i = 0; i < state.ruleEdits.length; i++) {
      var re = state.ruleEdits[i];
      if (!re || re.attached || re.converted) continue;
      if (!isRuleEditStillValid(re)) {
        if (convertRuleEditToPerElement(re)) convertedAny = true;
      }
    }
    if (!hasUnattachedRuleEdits()) stopRuleEditRevalidation();
    return convertedAny;
  }

  // Row UI dialogs for Utility Confirm, Keep/Drop overlap, Value input, Add to a rule menu.
  function closeRuleEditDialog(dialogEl) {
    if (dialogEl && dialogEl.parentNode) dialogEl.parentNode.removeChild(dialogEl);
  }

  function mountRuleEditDialog(dialogEl, anchorEl) {
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    var parent = state.panel || (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body);
    if (!parent) return;
    parent.appendChild(dialogEl);
    var closer = function() {
      closeRuleEditDialog(dialogEl);
      if (state.activeMenuCloser === closer) state.activeMenuCloser = null;
    };
    state.activeMenuCloser = closer;
    dialogEl._closeMenu = closer;
    if (anchorEl) placeMenu(anchorEl, dialogEl, state.panel);
    return closer;
  }

  function openRuleUtilityConfirmDialog(anchorEl, utilInfo, onAccept) {
    var dlg = document.createElement('div');
    dlg.setAttribute('data-rule-utility-confirm', '1');
    dlg.setAttribute('role', 'dialog');
    dlg.style.cssText = [
      'position: fixed', 'z-index: ' + (SE_Z.panel + 3),
      'background: ' + TOKENS.colors.surface, 'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.md, 'box-shadow: 0 8px 24px rgba(0,0,0,0.18)',
      'padding: 10px 12px', 'max-width: 300px', 'font-size: 12px',
      'color: ' + TOKENS.colors.text, 'display: flex', 'flex-direction: column', 'gap: 8px'
    ].join(';');
    var msg = document.createElement('div');
    msg.setAttribute('data-rule-utility-message', '1');
    msg.textContent = utilInfo.message;
    var row = document.createElement('div');
    row.style.cssText = 'display: flex; justify-content: flex-end; gap: 6px;';
    var cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.setAttribute('data-rule-utility-cancel', '1');
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'padding: 4px 10px; font-size: 11px; background: transparent; color: ' + TOKENS.colors.textMuted + '; border: 1px solid ' + TOKENS.colors.border + '; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer;';
    var accept = document.createElement('button');
    accept.type = 'button';
    accept.setAttribute('data-rule-utility-accept', '1');
    accept.textContent = 'Change all';
    accept.style.cssText = 'padding: 4px 10px; font-size: 11px; background: ' + TOKENS.colors.primary + '; color: ' + TOKENS.colors.textInverse + '; border: none; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer; font-weight: 600;';
    row.appendChild(cancel);
    row.appendChild(accept);
    dlg.appendChild(msg);
    dlg.appendChild(row);
    var closer = mountRuleEditDialog(dlg, anchorEl);
    cancel.addEventListener('click', function() { if (closer) closer(); });
    accept.addEventListener('click', function() {
      if (closer) closer();
      onAccept();
    });
    return dlg;
  }

  function openRuleOverlapDialog(anchorEl, property, ruleSelector, onPick) {
    var dlg = document.createElement('div');
    dlg.setAttribute('data-rule-overlap-dialog', '1');
    dlg.setAttribute('role', 'dialog');
    dlg.style.cssText = [
      'position: fixed', 'z-index: ' + (SE_Z.panel + 3),
      'background: ' + TOKENS.colors.surface, 'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.md, 'box-shadow: 0 8px 24px rgba(0,0,0,0.18)',
      'padding: 10px 12px', 'max-width: 320px', 'font-size: 12px',
      'color: ' + TOKENS.colors.text, 'display: flex', 'flex-direction: column', 'gap: 8px'
    ].join(';');
    var msg = document.createElement('div');
    msg.textContent = 'Selected elements already have per-element changes to ' + property + '. For ' + ruleSelector + ':';
    var actions = document.createElement('div');
    actions.style.cssText = 'display: flex; flex-direction: column; gap: 6px;';
    var keepBtn = document.createElement('button');
    keepBtn.type = 'button';
    keepBtn.setAttribute('data-rule-overlap-keep', '1');
    keepBtn.textContent = 'Keep their own values';
    keepBtn.style.cssText = 'padding: 5px 10px; font-size: 11px; text-align: left; background: ' + TOKENS.colors.surfaceAlt + '; color: ' + TOKENS.colors.text + '; border: 1px solid ' + TOKENS.colors.border + '; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer;';
    var dropBtn = document.createElement('button');
    dropBtn.type = 'button';
    dropBtn.setAttribute('data-rule-overlap-drop', '1');
    dropBtn.textContent = 'Drop them so the rule shows';
    dropBtn.style.cssText = 'padding: 5px 10px; font-size: 11px; text-align: left; background: ' + TOKENS.colors.primary + '; color: ' + TOKENS.colors.textInverse + '; border: none; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer; font-weight: 600;';
    actions.appendChild(keepBtn);
    actions.appendChild(dropBtn);
    dlg.appendChild(msg);
    dlg.appendChild(actions);
    var closer = mountRuleEditDialog(dlg, anchorEl);
    keepBtn.addEventListener('click', function() {
      if (closer) closer();
      onPick('keep');
    });
    dropBtn.addEventListener('click', function() {
      if (closer) closer();
      onPick('drop');
    });
    return dlg;
  }

  function openRuleValuePromptDialog(anchorEl, property, ruleSelector, initialVal, onCommit) {
    var dlg = document.createElement('div');
    dlg.setAttribute('data-rule-value-dialog', '1');
    dlg.setAttribute('role', 'dialog');
    dlg.style.cssText = [
      'position: fixed', 'z-index: ' + (SE_Z.panel + 3),
      'background: ' + TOKENS.colors.surface, 'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.md, 'box-shadow: 0 8px 24px rgba(0,0,0,0.18)',
      'padding: 10px 12px', 'min-width: 220px', 'font-size: 12px',
      'color: ' + TOKENS.colors.text, 'display: flex', 'flex-direction: column', 'gap: 6px'
    ].join(';');
    var title = document.createElement('div');
    title.style.cssText = 'font-weight: 600; font-size: 11px;';
    title.textContent = 'Set ' + property + ' on ' + ruleSelector;
    var input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-rule-value-input', '1');
    input.value = initialVal || '';
    input.style.cssText = 'padding: 4px 6px; font-size: 12px; font-family: ui-monospace, monospace; border: 1px solid ' + TOKENS.colors.border + '; border-radius: ' + TOKENS.radius.sm + ';';
    var actions = document.createElement('div');
    actions.style.cssText = 'display: flex; justify-content: flex-end; gap: 6px;';
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.cssText = 'padding: 3px 8px; font-size: 11px; background: transparent; color: ' + TOKENS.colors.textMuted + '; border: 1px solid ' + TOKENS.colors.border + '; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer;';
    var applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.setAttribute('data-rule-value-apply', '1');
    applyBtn.textContent = 'Apply';
    applyBtn.style.cssText = 'padding: 3px 8px; font-size: 11px; background: ' + TOKENS.colors.primary + '; color: ' + TOKENS.colors.textInverse + '; border: none; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer; font-weight: 600;';
    actions.appendChild(cancelBtn);
    actions.appendChild(applyBtn);
    dlg.appendChild(title);
    dlg.appendChild(input);
    dlg.appendChild(actions);
    var closer = mountRuleEditDialog(dlg, anchorEl);
    var submit = function() {
      var val = input.value.trim();
      if (!val) return;
      if (closer) closer();
      onCommit(val);
    };
    cancelBtn.addEventListener('click', function() { if (closer) closer(); });
    applyBtn.addEventListener('click', submit);
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); if (closer) closer(); }
    });
    return dlg;
  }

  function openAddToRuleMenu(anchorEl, property, candidates) {
    var menu = document.createElement('div');
    menu.setAttribute('data-add-to-rule-menu', '1');
    menu.setAttribute('role', 'menu');
    menu.style.cssText = [
      'position: fixed', 'z-index: ' + (SE_Z.panel + 3),
      'background: ' + TOKENS.colors.surface, 'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.md, 'box-shadow: 0 8px 24px rgba(0,0,0,0.18)',
      'padding: 6px', 'min-width: 220px', 'max-width: 320px', 'max-height: 220px',
      'overflow-y: auto', 'display: flex', 'flex-direction: column', 'gap: 4px',
      'font-size: 11px', 'color: ' + TOKENS.colors.text
    ].join(';');
    var hdr = document.createElement('div');
    hdr.style.cssText = 'font-weight: 600; padding: 2px 4px; color: ' + TOKENS.colors.textMuted + ';';
    hdr.textContent = 'Add ' + property + ' to a rule';
    menu.appendChild(hdr);
    for (var i = 0; i < candidates.length; i++) {
      (function(cand) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-add-rule-option', '1');
        if (cand.disabledReason) {
          btn.disabled = true;
          btn.title = cand.disabledReason;
        }
        btn.setAttribute('data-rule-selector', cand.selector);
        btn.setAttribute('data-extra-matches', String(cand.extraMatches));
        btn.style.cssText = 'display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 4px 6px; text-align: left; background: transparent; border: 1px solid transparent; border-radius: ' + TOKENS.radius.sm + '; cursor: pointer; color: ' + TOKENS.colors.text + ';';
        var sSpan = document.createElement('span');
        sSpan.style.cssText = 'font-family: ui-monospace, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
        sSpan.textContent = ruleLabel(cand);
        var cSpan = document.createElement('span');
        cSpan.style.cssText = 'color: ' + TOKENS.colors.textMuted + '; flex-shrink: 0;';
        cSpan.textContent = '+' + cand.extraMatches + ' extra';
        btn.appendChild(sSpan);
        btn.appendChild(cSpan);
        btn.addEventListener('click', function() {
          if (closer) closer();
          triggerRuleEditFlow(anchorEl, property, cand, { isAdd: true });
        });
        menu.appendChild(btn);
      })(candidates[i]);
    }
    var closer = mountRuleEditDialog(menu, anchorEl);
    return menu;
  }

  function triggerRuleEditFlow(anchorEl, property, ruleMatch, opts) {
    opts = opts || {};
    if (isAnySelectionFrameLocked()) return false;
    var sel = activeSelection();
    if (sel.length === 0) return false;

    var overlaps = findOverlappingPerElementChanges(sel, property);
    var targetValue = opts.value;
    if (targetValue === undefined || targetValue === null) {
      if (overlaps.length > 0) {
        targetValue = overlaps[0].change.current;
      } else if (!opts.isAdd && !opts.prompt) {
        // Check if the row input currently holds a different value.
        var rowInput = state.panel ? state.panel.querySelector('[data-property-control="' + property + '"] input') : null;
        var inputVal = rowInput ? String(rowInput.value || '').trim() : '';
        if (inputVal && inputVal !== 'Mixed' && ruleMatch.value && inputVal !== ruleMatch.value) {
          targetValue = inputVal;
        }
      }
    }

    var proceedWithValue = function(valStr) {
      var utilInfo = checkUtilityConfirmNeeded(ruleMatch, sel);
      var afterUtil = function() {
        var curOverlaps = findOverlappingPerElementChanges(sel, property);
        if (curOverlaps.length > 0 && !opts.overlapMode) {
          openRuleOverlapDialog(anchorEl, property, ruleLabel(ruleMatch), function(mode) {
            applyRuleEditCore(ruleMatch, property, valStr, {
              overlapMode: mode,
              priority: opts.priority,
              confirmedUtility: true
            });
          });
          return;
        }
        applyRuleEditCore(ruleMatch, property, valStr, {
          overlapMode: opts.overlapMode || '',
          priority: opts.priority,
          confirmedUtility: true
        });
      };
      if (utilInfo.needed && !opts.confirmedUtility) {
        openRuleUtilityConfirmDialog(anchorEl, utilInfo, afterUtil);
        return;
      }
      afterUtil();
    };

    if (targetValue === undefined || targetValue === null || String(targetValue).trim() === '') {
      var initial = ruleMatch.value || readElementPropertyForMulti(sel[0], property);
      openRuleValuePromptDialog(anchorEl, property, ruleLabel(ruleMatch), initial, proceedWithValue);
      return true;
    }

    proceedWithValue(String(targetValue).trim());
    return true;
  }

  // Public helper for scripted callers & tests: applies `value` to the shared
  // rule for `property` (or prompts via UI dialogs unless opts confirm them).
  function applyToRule(property, value, opts) {
    if (isAnySelectionFrameLocked()) return { ok: false, reason: 'frame-locked' };
    opts = opts || {};
    var act = resolveRuleEditAction(property);
    if (act.disabledReason) return { ok: false, reason: act.disabledReason };
    if (act.mode !== 'apply') return { ok: false, reason: act.reason || 'no-shared-rule' };
    var sel = activeSelection();
    if (!opts.confirmedUtility) {
      var util = checkUtilityConfirmNeeded(act.match, sel);
      if (util.needed) {
        openRuleUtilityConfirmDialog(state.panel, util, function() {
          var nextOpts = { confirmedUtility: true, overlapMode: opts.overlapMode, priority: opts.priority };
          var ovs = findOverlappingPerElementChanges(sel, property);
          if (ovs.length > 0 && !nextOpts.overlapMode) {
            openRuleOverlapDialog(state.panel, property, ruleLabel(act.match), function(mode) {
              nextOpts.overlapMode = mode;
              applyRuleEditCore(act.match, property, value, nextOpts);
            });
          } else {
            applyRuleEditCore(act.match, property, value, nextOpts);
          }
        });
        return { ok: false, pending: 'utility-confirm', message: util.message };
      }
    }
    var overlaps = findOverlappingPerElementChanges(sel, property);
    if (overlaps.length > 0 && !opts.overlapMode) {
      openRuleOverlapDialog(state.panel, property, ruleLabel(act.match), function(mode) {
        applyRuleEditCore(act.match, property, value, {
          overlapMode: mode,
          priority: opts.priority,
          confirmedUtility: true
        });
      });
      return { ok: false, pending: 'overlap-confirm' };
    }
    return applyRuleEditCore(act.match, property, value, opts);
  }

  // Public helper to add `property: value` to a chosen candidate CSSRule.
  function addToRule(rule, property, value, opts) {
    if (isAnySelectionFrameLocked()) return { ok: false, reason: 'frame-locked' };
    opts = opts || {};
    var candRes = findCandidateRulesForSelection(property);
    var chosen = null;
    for (var i = 0; i < candRes.candidates.length; i++) {
      if (candRes.candidates[i].rule === rule) { chosen = candRes.candidates[i]; break; }
    }
    if (!chosen) return { ok: false, reason: 'rule-not-candidate' };
    return applyRuleEditCore(chosen, property, value, opts);
  }

  function cascadeEntries(element, property) {
    var entries = [], scope = ruleScope();
    var result = findWinningRuleForElement(element, property, scope, false, entries);
    var inherits = /^(color|font(-.*)?|line-height|letter-spacing|word-spacing|white-space.*|text-(align.*|indent|shadow|transform)|cursor|pointer-events|visibility|--.*)$/.test(property);
    var ancestor = isPseudoElement(scope) ? element : element.parentElement;
    while (inherits && ancestor) {
      var inherited = [];
      findWinningRuleForElement(ancestor, property, '', false, inherited);
      if (inherited.length) {
        var from = safeGenerateSelector(ancestor);
        inherited.forEach(function(item) { item.from = from; });
        entries = entries.concat(inherited);
        break;
      }
      ancestor = ancestor.parentElement;
    }
    entries.sort(function(a, b) {
      if (!!a.from !== !!b.from) return a.from ? 1 : -1;
      return declarationWins(a, b) ? -1 : 1;
    });
    return { entries: entries, unreadable: result.unreadable };
  }

  function cascadeButton(property, slot) {
    var button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-cascade-button', property);
    button.title = 'Rules for ' + property;
    button.setAttribute('aria-label', button.title);
    button.textContent = 'Rules';
    button.style.cssText = 'flex:none;height:24px;padding:0 5px;font:500 12px system-ui;background:transparent;border:1px solid #8795a8;border-radius:4px;cursor:pointer;color:' + TOKENS.colors.textMuted;
    button.onclick = function(e) {
      e.stopPropagation();
      var pop = document.createElement('div');
      pop.setAttribute('data-cascade-popover', property);
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', button.title);
      var toolbar = ui.popover(pop, button.title, function() { pop._closeMenu(); button.focus(); });
      toolbar.textContent = editScopeLabel() === 'inline' ? 'Base style' : editScopeLabel();
      var body = ui.body(pop);
      var list = cascadeEntries(state.selectedElement, property);
      var scan = scanUtilities();
      if (!list.entries.length) body.textContent = 'No matching readable declarations.';
      list.entries.forEach(function(item, index) {
        var eligible = item.rule && item.scope === ruleScope() &&
          !utilityEditReason(item, scan) && !isAnySelectionFrameLocked();
        var line = eligible ? ui.button('') : document.createElement('div');
        line.setAttribute('data-cascade-rule', item.selector);
        line.style.cssText += ';flex:none;height:auto;text-align:left;white-space:pre-wrap;font:inherit;color:inherit;padding:6px;overflow-wrap:anywhere';
        line.appendChild(document.createTextNode(item.selector + ' { '));
        var declaration = line.appendChild(document.createElement('span'));
        declaration.textContent = (item.via || property) + ': ' + item.value + (item.important ? ' !important' : '');
        if (index) declaration.style.textDecoration = 'line-through';
        line.appendChild(document.createTextNode(' }'));
        if (!index) {
          var wins = line.appendChild(ui.caption('wins'));
          wins.style.cssText += ';margin-left:6px;padding:1px 4px;border-radius:4px;background:' +
            TOKENS.colors.primaryDark + ';color:' + TOKENS.colors.textInverse;
        }
        line.appendChild(document.createTextNode((item.sheet ? '\n' + sheetLabel(item.sheet, item.rule) : '') +
          (item.conditionText ? ' ' + item.conditionText : '') +
          (item.from ? '\ninherited from ' + item.from : '')));
        if (eligible) {
          line.title = 'Use this rule as the edit target';
          line.style.cursor = 'pointer';
          line.onclick = function() {
            pop._closeMenu();
            item.selector = item.writtenSelector;
            item.unreadable = list.unreadable;
            chooseTarget({ kind: 'rule', selector: item.resolvedSelector, match: item });
            state.panel.querySelector('[data-edit-target]').focus();
          };
        }
        body.appendChild(line);
      });
      if (list.unreadable) body.appendChild(ui.caption(list.unreadable +
        (list.unreadable === 1 ? ' stylesheet' : ' stylesheets') + ' could not be read'));
      mountRuleEditDialog(pop, button);
    };
    return button;
  }

  function renderRuleEditSlot(property) {
    var slot = document.createElement('span');
    slot.setAttribute('data-rule-edit-slot', property);
    slot.setAttribute('data-row-aux', '1');
    slot.style.cssText = 'display: inline-flex; align-items: center; min-width: 0; max-width: 100%;';
    populateRuleEditSlot(slot, property);
    return slot;
  }

  // rowHasQueuedChange: a rule action belongs on a row the user has changed
  // or already took to a rule (it turns that change into a rule change).
  // Offering it on every row filled the panel with buttons, one or many
  // elements selected.
  function rowHasQueuedChange(property, includeAttached) {
    if (state.frameClient) return state.frameClient.syncedChanges.some(function(ch) {
      return ch.property === property && ch.scope === editScopeLabel();
    });
    if (state.editTarget) return state.ruleEdits.some(function(re) {
      return targetsEdit(re) && re.property === property && (!re.attached || includeAttached);
    });
    var sel = activeSelection();
    for (var i = 0; i < sel.length; i++) {
      var ledger = getLedger(sel[i], false);
      var list = ledger ? ledger.changes : (sel[i] === state.selectedElement ? state.changes : null);
      if (!list) continue;
      for (var j = 0; j < list.length; j++) {
        if (list[j].property === property && list[j].scope === editScopeLabel()) return true;
      }
    }
    for (var k = 0; k < (state.ruleEdits || []).length; k++) {
      var re = state.ruleEdits[k];
      if (re.property !== property || re.scope !== ruleScope() || re.converted || (re.attached && !includeAttached)) continue;
      if (sel.some(function(el) { return matchesSelectorSafe(el, re.resolvedSelector); })) return true;
    }
    return false;
  }

  function mediaRuleNotice(scope) {
    return 'Edits the rule inside ' + scope + '; visible when the window matches it';
  }

  function ruleLabel(match) {
    var label = match.selector;
    if (match.scope && match.scope.charAt(0) === ':' && label.indexOf(match.scope) < 0) label += ' (' + match.scope + ')';
    var source = match.source || match;
    if (source.nestedIn) label += ' (nested inside ' + source.nestedIn + ')';
    if (source.media) label += ' (inside ' + source.media + ')';
    if (source.layer) label += ' (inside ' + source.layer + ')';
    if (source.supports) label += ' (inside ' + source.supports + ')';
    if (source.container) label += ' (inside ' + source.container + ')';
    return label;
  }

  function populateRuleEditSlot(slot, property, target) {
    if (!slot) return;
    slot.innerHTML = '';
    if (state.editTarget) { slot.style.display = 'none'; return; }
    if (target) slot._targetRule = target;
    if (!slot._targetRule && !rowHasQueuedChange(property, true)) {
      slot.style.display = 'none';
      return;
    }
    var action = resolveRuleEditAction(property);
    if (slot._targetRule && action.rule !== slot._targetRule) {
      slot._targetRule = null;
      if (!rowHasQueuedChange(property, true)) { slot.style.display = 'none'; return; }
    }
    if (action.mode === 'apply') {
      slot.style.display = 'inline-flex';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('data-apply-to-rule', '1');
      btn.setAttribute('data-rule-property', property);
      btn.setAttribute('data-rule-selector', action.match.selector || '');
      btn.textContent = 'Apply to ' + ruleLabel(action.match);
      btn.title = 'Edit ' + ruleLabel(action.match) + ' in place';
      if (action.match.scope.indexOf('@media ') === 0) {
        btn.title = mediaRuleNotice(action.match.scope);
      }
      if (action.disabledReason) btn.title = action.disabledReason;
      btn.disabled = !!action.disabledReason || isAnySelectionFrameLocked();
      btn.style.cssText = [
        'padding: 1px 5px', 'font-size: 11px', 'line-height: 1.3',
        'background: transparent', 'color: ' + (TOKENS.colors.accentFg || TOKENS.colors.text),
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'cursor: ' + (btn.disabled ? 'not-allowed' : 'pointer'),
        'white-space: normal', 'overflow-wrap: anywhere', 'min-width: 0',
        btn.disabled ? 'color:' + TOKENS.colors.textMuted : ''
      ].join(';');
      btn.addEventListener('click', function(e) {
        e.stopPropagation();
        if (btn.disabled) return;
        var liveAct = resolveRuleEditAction(property);
        if (liveAct.mode === 'apply' && liveAct.rule === action.rule && !liveAct.disabledReason) {
          triggerRuleEditFlow(btn, property, liveAct.match, { prompt: !!slot._targetRule });
        }
      });
      slot.appendChild(btn);
    } else if (action.mode === 'add') {
      slot.style.display = 'inline-flex';
      var addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.setAttribute('data-add-to-rule', '1');
      addBtn.setAttribute('data-rule-property', property);
      addBtn.textContent = 'Add to a rule' + (ruleScope() ? ' (' + ruleScope() + ')' : '');
      addBtn.title = 'Add ' + property + ' to a matching rule';
      if (action.disabledReason) addBtn.title = action.disabledReason;
      addBtn.disabled = !!action.disabledReason || isAnySelectionFrameLocked();
      addBtn.style.cssText = [
        'padding: 1px 5px', 'font-size: 11px', 'line-height: 1.3',
        'background: transparent', 'color: ' + TOKENS.colors.textMuted,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'cursor: ' + (addBtn.disabled ? 'not-allowed' : 'pointer'),
        'white-space: normal', 'overflow-wrap: anywhere', 'min-width: 0',
        addBtn.disabled ? 'color:' + TOKENS.colors.textMuted : ''
      ].join(';');
      addBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        if (addBtn.disabled) return;
        var liveAct = resolveRuleEditAction(property);
        if (liveAct.mode === 'add' && liveAct.candidates.length > 0) {
          openAddToRuleMenu(addBtn, property, liveAct.candidates);
        }
      });
      slot.appendChild(addBtn);
    } else if (action.reason === 'cross-origin') {
      slot.style.display = 'inline-flex';
      slot.textContent = 'Cannot read the cross-origin stylesheet.';
    } else {
      slot.style.display = 'none';
    }
    if (action.unreadable) {
      var note = document.createElement('small');
      note.style.cssText = 'color: ' + TOKENS.colors.textMuted + '; white-space: normal; overflow-wrap: anywhere;';
      note.textContent = action.unreadable + ' cross-origin stylesheet' + (action.unreadable === 1 ? '' : 's') +
        ' could not be read; the edit was checked on the page';
      slot.style.flexDirection = 'column';
      slot.appendChild(note);
    }
  }

  function refreshAllRuleEditSlots() {
    if (!state.panel) return;
    var slots = state.panel.querySelectorAll('[data-rule-edit-slot]');
    for (var i = 0; i < slots.length; i++) {
      var prop = slots[i].getAttribute('data-rule-edit-slot');
      if (prop) populateRuleEditSlot(slots[i], prop);
    }
  }

  var SCOPED_STYLE_ID = '__devtool_scoped_edits';
  var SCOPE_OID_ATTR = 'data-devtool-oid';
  var FORCE_STATE_ATTR = 'data-agnt-force-state';
  var scopedRules = {}; // oid -> { scopeLabel -> { prop: value } }
  var scopedOidSeq = 1;

  function isSelectorScope(scope) {
    return /^:(hover|focus-visible|active|focus-within|checked|disabled|:before|:after)$/.test(scope);
  }

  // A single canonical order keeps ledger, frame and history keys identical
  // whichever part was chosen first. Only a known terminal selector is split.
  var SCOPE_JOIN = ' · ';

  function scopeState(scope) {
    if (!scope) return '';
    var i = scope.lastIndexOf(SCOPE_JOIN);
    var part = i < 0 ? scope : scope.slice(i + SCOPE_JOIN.length);
    return isSelectorScope(part) ? part : '';
  }

  function scopeCondition(scope) {
    var part = scopeState(scope);
    return !part ? scope : part === scope ? '' : scope.slice(0, -part.length - SCOPE_JOIN.length);
  }

  function joinScope(condition, pseudo) {
    return condition && pseudo ? condition + SCOPE_JOIN + pseudo : condition || pseudo || 'base';
  }

  function scopeKey(label) {
    if (!label || label === 'inline') return 'base';
    if (label.indexOf('@media ') === 0) return 'mq:' + label.slice(7);
    if (label.indexOf('@container ') === 0) {
      var query = label.slice(11);
      var name = /^(?!not )([\w-]+) /.exec(query);
      return 'cq:' + (name ? name[1] + '|' + query.slice(name[0].length) : '|' + query);
    }
    return label;
  }

  function editScopeLabel() {
    var key = scopeCondition(state.scope);
    if (!key || key === 'base') return scopeState(state.scope) || 'inline';
    return joinScope(conditionLabel(key), scopeState(state.scope));
  }

  function conditionLabel(key) {
    var m = /^(max|min):([\d.]+)$/.exec(key);
    if (m) return '@media (' + m[1] + '-width: ' + m[2] + 'px)';
    // A page breakpoint, as the page wrote it ("(min-width: 48rem)").
    if (key.indexOf('mq:') === 0) return '@media ' + normalizeCondition(key.slice(3));
    if (key.indexOf('cq:') === 0) return '@container ' + key.slice(3).replace('|', ' ').trim();
    switch (key) {
      case 'max': return '@media (max-width: ' + (state.scopeWidth - 1) + 'px)';
      case 'min': return '@media (min-width: ' + state.scopeWidth + 'px)';
      default: return 'inline';
    }
  }

  // pageBreakpoints lists the width breakpoints the page's own stylesheets
  // use ({kind: 'max'|'min', px}), so a width edit lands on one of them.
  function pageBreakpoints() {
    var seen = {}, out = [];
    var toPx = function(n, u) { return u === 'px' ? parseFloat(n) : parseFloat(n) * 16; };
    function add(kind, num, unit, cond) {
      if (seen[cond]) return;
      seen[cond] = true;
      out.push({ kind: kind, px: String(Math.round(toPx(num, unit) * 100) / 100), cond: cond, unit: unit, num: num });
    }
    function visit(rules) {
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (r.media && r.conditionText) {
          // (min-width: 48rem), and the range form (width >= 768px).
          var re = /\((max|min)-width:\s*([\d.]+)(px|rem|em)\)/g, m;
          if ((m = re.exec(r.conditionText))) add(m[1], m[2], m[3], normalizeCondition(r.conditionText));
          var rr = /\(width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\)/g;
          if ((m = rr.exec(r.conditionText))) add(m[1].charAt(0) === '<' ? 'max' : 'min', m[2], m[3], normalizeCondition(r.conditionText));
        }
        if (r.cssRules) visit(r.cssRules);
      }
    }
    var sheets = allPageStyleSheets();
    for (var si = 0; si < sheets.length; si++) {
      try { if (sheets[si].cssRules) visit(sheets[si].cssRules); } catch (e) { /* cross-origin */ }
    }
    out.sort(function(a, b) { return parseFloat(a.px) - parseFloat(b.px) || (a.kind < b.kind ? -1 : 1); });
    return out;
  }

  function scopedOid(element) {
    var oid = element.getAttribute(SCOPE_OID_ATTR);
    if (!oid) {
      oid = 'oid-s' + (scopedOidSeq++);
      element.setAttribute(SCOPE_OID_ATTR, oid);
    }
    // Scoped probes read the cascade synchronously, before observer delivery.
    var target = visualTarget(element);
    if (target !== element) target.setAttribute(SCOPE_OID_ATTR, oid);
    return oid;
  }

  // A source probe can omit several previews without reordering declarations
  // or changing the editor's ledger.
  function flushScoped(omissions) {
    var el = document.getElementById(SCOPED_STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = SCOPED_STYLE_ID;
      (document.head || document.documentElement).appendChild(el);
    }
    var css = '';
    for (var oid in scopedRules) {
      var byScope = scopedRules[oid];
      var omitted = omissions && omissions.get(oid);
      for (var label in byScope) {
        var body = '';
        for (var prop in byScope[label]) {
          if (omitted && omitted.some(function(ch) { return label === ch.scope && prop === ch.property; })) continue;
          body += prop + ': ' + byScope[label][prop] + ' !important; ';
        }
        if (!body) continue;
        var base = '[' + SCOPE_OID_ATTR + '="' + oid + '"]';
        var pseudo = scopeState(label);
        var selector = base + pseudo;
        if (pseudo && !isPseudoElement(pseudo)) {
          selector += ', ' + base + '[' + FORCE_STATE_ATTR + '="' + forceToken(label) + '"]';
        }
        css += wrapScope(label, selector + ' { ' + body + '}');
      }
    }
    if (extensions.keyframes) css += extensions.keyframes.previewCSS();
    el.textContent = css;
  }

  function setScopedValue(element, label, property, value) {
    var oid = scopedOid(element);
    var byScope = scopedRules[oid] || (scopedRules[oid] = {});
    var rule = byScope[label] || (byScope[label] = {});
    var prev = Object.prototype.hasOwnProperty.call(rule, property) ? rule[property] : '';
    if (value === '' || value === null || value === undefined) delete rule[property];
    else rule[property] = value;
    flushScoped();
    return prev;
  }

  function wrapScope(label, css) {
    var condition = scopeCondition(label);
    return (condition ? condition + ' { ' + css + ' }' : css) + '\n';
  }

  // A combined force must never activate a standalone preview outside its query.
  function forceToken(label) {
    return (scopeCondition(label) ? 'conditional-' : '') + scopeState(label).slice(1);
  }

  // applyForcedState shows a state scope on every selected element without
  // the pointer: the scoped rule also matches [data-agnt-force-state].
  function applyForcedState() {
    var sel = targetMembers();
    var label = editScopeLabel();
    var force = scopeState(label) && !isPseudoElement(label);
    var prev = document.querySelectorAll('[' + FORCE_STATE_ATTR + ']');
    for (var i = 0; i < prev.length; i++) {
      if (sel.indexOf(prev[i]) === -1 || !force) prev[i].removeAttribute(FORCE_STATE_ATTR);
    }
    var forcedCss = '';
    if (sel.length > 0 && force) {
      for (var j = 0; j < sel.length; j++) {
        sel[j].setAttribute(FORCE_STATE_ATTR, forceToken(label));
        var target = visualTarget(sel[j]);
        if (target !== sel[j]) target.setAttribute(FORCE_STATE_ATTR, forceToken(label));
        forcedCss += pageStateCss(sel[j], label);
      }
    }
    // The page's own rules for that state, copied onto the forced elements,
    // so the preview starts from the page's hover style (agnt's scoped
    // edits come after and win).
    var forcedEl = document.getElementById('__devtool_forced_state');
    if (!forcedEl && forcedCss) {
      forcedEl = document.createElement('style');
      forcedEl.id = '__devtool_forced_state';
      var scopedEl = document.getElementById(SCOPED_STYLE_ID);
      var mount = document.head || document.documentElement;
      if (scopedEl && scopedEl.parentNode === mount) mount.insertBefore(forcedEl, scopedEl);
      else mount.appendChild(forcedEl);
    }
    if (forcedEl && forcedEl.textContent !== forcedCss) forcedEl.textContent = forcedCss;
  }

  // scopeResize puts a resize made while editing a state or a width into
  // that scoped preview rule (transform.js calls it on release).
  function scopeResize(element, props) {
    var label = editScopeLabel();
    if (label === 'inline' || !element || !props) return null;
    // What the scoped rule held before, per property, so undo and reset can
    // put exactly that back.
    var prev = {};
    for (var k in props) {
      if (Object.prototype.hasOwnProperty.call(props, k)) prev[k] = setScopedValue(element, label, k, props[k]) || '';
    }
    return prev;
  }

  // applyResizeToLedger records one element's resize/move props into its ledger.
  function applyResizeToLedger(ledger, info, label) {
    var el = info.element;
    var keys = Object.keys(info.props);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var key = k + '|' + label;
      if (!ledger.originalValues[key]) {
        var orig;
        if (k === 'transform') orig = (info.before && info.before.transform) || (info.prevRule && info.prevRule.transform) || 'none';
        else orig = info.before && info.before[k] ? info.before[k] : rowStyle(el).getPropertyValue(k).trim();
        var src = null;
        if (k !== 'transform' || (info.before && info.before.transform && info.before.transform !== 'none')) {
          try { src = label === 'inline' ? authoredSourceFor(el, k) : authoredSource(el, k, '', label); } catch (e) { src = null; }
        }
        captureOriginal(ledger.originalValues, k, label, {
          value: orig, scopeElement: el, inline: '', source: src, resize: true,
          oid: info.oid, prevRuleValue: info.prevRule && info.prevRule[k] ? info.prevRule[k] : '',
          scopedPrev: info.scopedPrev && info.scopedPrev[k] ? info.scopedPrev[k] : ''
        });
      }
      var box = /^(width|height)$/.test(k) ? rowStyle(visualTarget(el)).boxSizing || 'unknown' : '';
      var token = info.tokens && info.tokens[k] ? info.tokens[k] : (k === 'transform' ? null : tokenFor(el, info.props[k], k));
      var fixedNote = info.fixedNotes && info.fixedNotes[k] ? String(info.fixedNotes[k]) : '';
      var found = false;
      for (var c = 0; c < ledger.changes.length; c++) {
        if (ledger.changes[c].property === k && ledger.changes[c].scope === label) {
          ledger.changes[c].current = info.props[k];
          ledger.changes[c].token = token;
          ledger.changes[c].resize = info.kind || 'resize';
          // Successive drags share one queued change. Describe its first
          // value and final preview, including an earlier switch to px.
          var queued = ledger.changes[c];
          if (box) queued.box = box;
          if (k !== 'transform' && (fixedNote || queued.fixedNote)) {
            queued.fixedNote = k + ' was ' + queued.original +
              (/px$/i.test(queued.current) ? ', now ' + queued.current + ' fixed' : ', kept as ' + queued.current);
          } else if (fixedNote) queued.fixedNote = fixedNote;
          else delete queued.fixedNote;
          found = true;
          break;
        }
      }
      if (!found) {
        var entry = {
          property: k, scope: label, original: ledger.originalValues[key].value,
          current: info.props[k], token: token, source: ledger.originalValues[key].source,
          resize: info.kind || 'resize'
        };
        if (box) entry.box = box;
        if (fixedNote) entry.fixedNote = fixedNote;
        ledger.changes.push(entry);
      }
    }
  }

  // queueResize takes a finished resize or move from the handles
  // (transform.js) into the change queue: it is attached with the style
  // edits, in order, and undone like one. info: {element, oid, kind, props,
  // before, prevRule, scope, scopedPrev, tokens, fixedNotes}. Returns false
  // when the editor is not editing that element.
  function queueResize(info) {
    if (!state.isOpen || !info || !info.element || info.element !== state.selectedElement || !info.props) return false;
    var el = info.element;
    var ledger = getLedger(el, true);
    var label = info.scope && info.scope !== 'inline' ? info.scope : 'inline';
    var keys = Object.keys(info.props);
    var snap = snapshotLedgerFor(ledger, keys, label);
    applyResizeToLedger(ledger, info, label);
    if (info.layersOff) {
      ledger.changes.forEach(function(ch) {
        if (ch.property !== 'transform' || ch.scope !== label) return;
        if (info.layersOff.length) ch.layersOff = cloneLayersOff(info.layersOff);
        else delete ch.layersOff;
      });
    }
    if (!state.redoing) state.redo = [];
    state.history.push({ id: nextHistoryId(), element: el, resize: true, queued: true, kind: info.kind || 'resize', oid: info.oid,
      prevRule: info.prevRule, before: info.before, props: info.props, scope: label, layersOff: info.layersOff,
      scopedPrev: info.scopedPrev || null, fixedNotes: info.fixedNotes || null, ledger: snap, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
    updateAttachButton();
    if (info.props.transform && state.activeShadowRefresh) state.activeShadowRefresh('transform');
    refreshRowForProperty('width');
    refreshRowForProperty('height');
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    updateSelectionOutlines();
    return true;
  }

  // queueMultiResize takes a finished multi-element resize or move drag as ONE
  // history step covering every element in the drag.
  function queueMultiResize(multiInfo) {
    if (!state.isOpen || !multiInfo || !multiInfo.items || multiInfo.items.length === 0) return false;
    var label = multiInfo.scope && multiInfo.scope !== 'inline' ? multiInfo.scope : 'inline';
    var dragKind = multiInfo.kind || 'resize';
    var subs = [];
    var fixedList = [];
    for (var i = 0; i < multiInfo.items.length; i++) {
      var item = multiInfo.items[i];
      if (!item || !item.element || !item.props) continue;
      var ledger = getLedger(item.element, true);
      var keys = Object.keys(item.props);
      var snap = snapshotLedgerFor(ledger, keys, label);
      applyResizeToLedger(ledger, {
        element: item.element,
        oid: item.oid,
        kind: dragKind,
        props: item.props,
        before: item.before,
        prevRule: item.prevRule,
        scope: label,
        scopedPrev: item.scopedPrev || null,
        tokens: item.tokens || null,
        fixedNotes: item.fixedNotes || null
      }, label);
      subs.push({
        type: 'change',
        elementRef: item.element,
        oid: item.oid,
        props: item.props,
        before: item.before,
        prevRule: item.prevRule,
        scopedPrev: item.scopedPrev || null,
        tokens: item.tokens || null,
        fixedNotes: item.fixedNotes || null,
        ledger: snap
      });
      if (item.fixedNotes) {
        var fParts = [];
        for (var fk in item.fixedNotes) {
          if (Object.prototype.hasOwnProperty.call(item.fixedNotes, fk) && / fixed$/.test(item.fixedNotes[fk])) {
            fParts.push(item.fixedNotes[fk]);
          }
        }
        if (fParts.length) {
          fixedList.push(displayName(item.element, ledger.selector) + ' (' + fParts.join(', ') + ')');
        }
      }
    }
    if (subs.length === 0) return false;
    if (!state.redoing) state.redo = [];
    state.history.push({
      id: nextHistoryId(),
      multi: true,
      resize: true,
      queued: true,
      kind: dragKind,
      scope: label,
      element: subs[0].elementRef,
      subs: subs,
      at: Date.now()
    });
    if (state.history.length > 200) state.history.shift();
    if (fixedList.length > 0 && !state.redoing) {
      showNotice(
        'info',
        'Converted to fixed px',
        'Switched to fixed px on: ' + fixedList.join('; ')
      );
    }
    updateAttachButton();
    refreshRowForProperty('width');
    refreshRowForProperty('height');
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    updateSelectionOutlines();
    return true;
  }

  // snapshotLedgerFor copies the changes and original values for these
  // properties in one scope of one ledger, with each change's position.
  function snapshotLedgerFor(ledger, props, label) {
    var snap = { changes: [], originals: {} };
    if (!ledger) return snap;
    for (var i = 0; i < ledger.changes.length; i++) {
      var ch = ledger.changes[i];
      if (ch.scope === label && props.indexOf(ch.property) >= 0) {
        snap.changes.push({ at: i, change: JSON.parse(JSON.stringify(ch)) });
      }
    }
    for (var j = 0; j < props.length; j++) {
      var key = props[j] + '|' + label;
      if (ledger.originalValues[key]) {
        var o = ledger.originalValues[key];
        snap.originals[key] = { value: o.value, rendered: o.rendered, capturedWidth: o.capturedWidth, scopeElement: o.scopeElement, inline: o.inline, source: o.source,
          gridDeclarations: o.gridDeclarations, resize: o.resize, oid: o.oid, prevRuleValue: o.prevRuleValue, scopedPrev: o.scopedPrev };
      }
    }
    return snap;
  }

  function snapshotLedger(props, label) {
    return snapshotLedgerFor(getLedger(state.selectedElement, true), props, label);
  }

  // restoreLedgerFor puts a snapshot back into one ledger: the changes for
  // those properties return to what (and where) they were, or leave the queue.
  function restoreLedgerFor(ledger, props, label, snap) {
    if (!ledger || !snap) return;
    for (var i = ledger.changes.length - 1; i >= 0; i--) {
      var ch = ledger.changes[i];
      if (ch.scope === label && props.indexOf(ch.property) >= 0) ledger.changes.splice(i, 1);
    }
    for (var j = 0; j < snap.changes.length; j++) {
      var at = Math.min(snap.changes[j].at, ledger.changes.length);
      ledger.changes.splice(at, 0, JSON.parse(JSON.stringify(snap.changes[j].change)));
    }
    for (var p = 0; p < props.length; p++) {
      var key = props[p] + '|' + label;
      if (snap.originals[key]) ledger.originalValues[key] = snap.originals[key];
      else delete ledger.originalValues[key];
    }
  }

  function restoreLedger(props, label, snap) {
    restoreLedgerFor(getLedger(state.selectedElement, true), props, label, snap);
  }

  // dropQueuedResizeHistory removes a property from the unattached queued
  // resize steps a reset has just undone, so a later Ctrl+Z does not
  // re-apply or re-revert it.
  function dropQueuedResizeHistory(element, property, label) {
    for (var i = state.history.length - 1; i >= 0; i--) {
      var h = state.history[i];
      if (!h.resize || !h.queued || h.attached || (h.scope || 'inline') !== label) continue;
      if (h.multi && h.subs) {
        for (var si = h.subs.length - 1; si >= 0; si--) {
          var sub = h.subs[si];
          if (sub.elementRef !== element) continue;
          if (sub.props && Object.prototype.hasOwnProperty.call(sub.props, property)) {
            var snp = {};
            for (var sk in sub.props) if (sk !== property && Object.prototype.hasOwnProperty.call(sub.props, sk)) snp[sk] = sub.props[sk];
            if (Object.keys(snp).length) sub.props = snp; else h.subs.splice(si, 1);
          }
        }
        if (h.subs.length === 0) state.history.splice(i, 1);
        continue;
      }
      if (h.element !== element) continue;
      if (h.props && Object.prototype.hasOwnProperty.call(h.props, property)) {
        var np = {};
        for (var k in h.props) if (k !== property && Object.prototype.hasOwnProperty.call(h.props, k)) np[k] = h.props[k];
        if (Object.keys(np).length) h.props = np; else state.history.splice(i, 1);
      }
    }
  }

  // notifyTransformMoved: the handles and palette follow a size the editor
  // changed (undo, reset).
  function notifyTransformMoved(element) {
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'edit', element: element, change: null }
      }));
    } catch (e) { /* handles follow on the next scroll */ }
    // Read obstacles after the handles and palette have repositioned.
    scheduleOutlineUpdate();
  }

  // Requests share the element ledger and history, but must never coalesce
  // with a typed CSS value for the same property.
  // Neither the 200-step history limit nor Attach ends a layout preview.
  // Unwind across ledgers in reverse drop order, including attached moves.
  var activeMoves = [];
  var moveChecks = new WeakMap();

  function excludeStaleMoves() {
    var stale = [];
    state.ledgers.forEach(function(ledger) {
      for (var i = ledger.requests.length - 1; i >= 0; i--) {
        var change = ledger.requests[i];
        if (change.kind !== 'move') continue;
        var valid = moveChecks.get(change);
        if (valid && valid()) continue;
        ledger.requests.splice(i, 1);
        stale.push(change);
        endMovePreview(change);
      }
    });
    if (!stale.length) return;
    state.history.forEach(function(entry) {
      if (entry.requests && stale.indexOf(entry.requests[0].change) >= 0) entry.stale = true;
    });
    updateAttachButton();
    extensionHost().showNotice(state.panel, 'The list changed. The move was not attached. Drop it again.');
  }
  function restoreMoves(element) {
    for (var i = activeMoves.length - 1; i >= 0; i--) {
      if (element && activeMoves[i].element !== element) continue;
      activeMoves.splice(i, 1)[0].restore();
    }
    if (layersOpen && extensions.layout && state.isOpen) extensions.layout.refresh();
  }

  // Retire the preview independently of the pending request and history.
  function endMovePreview(change) {
    for (var i = 0; i < activeMoves.length; i++) {
      if (activeMoves[i].change !== change) continue;
      var item = activeMoves.splice(i, 1)[0];
      item.restore();
      notifyTransformMoved(item.element);
      updateSelectionOutlines();
      if (layersOpen) extensions.layout.refresh();
      return;
    }
  }

  function resetMove(ledger, change) {
    var index = ledger.requests.indexOf(change);
    if (index < 0) return;
    // Like a property reset, retire just this request even after history eviction.
    for (var i = state.history.length - 1; i >= 0; i--) {
      var entry = state.history[i];
      if (!entry.requests || entry.requests[0].change !== change) continue;
      if (i === state.history.length - 1) return undo();
      state.history.splice(i, 1);
      break;
    }
    ledger.requests.splice(index, 1);
    endMovePreview(change);
    updateAttachButton();
  }

  function queueRequests(items, redoing) {
    if (!state.isOpen || !items.length) return false;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var el = item.element;
      var ledger = getLedger(el, true);
      if (item.change.kind === 'move') {
        if (isElementLockedByFrame(el) || (state.frameClient && state.frameClient.active)) {
          showNotice('warning', 'Layout move', 'Close responsive editing before moving this element.');
          return false;
        }
        if (!item.apply()) return false;
        activeMoves.push(item);
        notifyTransformMoved(el);
        if (layersOpen) extensions.layout.refresh(el);
      }
      ledger.requests.push(item.change);
      if (item.change.kind === 'remove') {
        el.style.setProperty('display', 'none', 'important');
        notifyTransformMoved(el);
      }
    }
    if (!redoing) state.redo = [];
    state.history.push({ id: nextHistoryId(), element: items[0].element,
      kind: items[0].change.kind, requests: items, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
    updateAttachButton();
    updateSelectionOutlines();
    return true;
  }

  function queueRemove(el) {
    if (!state.isOpen || el !== state.selectedElement || isElementLockedByFrame(el)) return false;
    var excerpt = el.outerHTML.slice(0, 200);
    var selector = state.selector;
    var source = authoredSourceFor(el, 'display');
    var change = {
      kind: 'remove', selector: selector, excerpt: excerpt, property: 'display', scope: 'inline',
      display: el.style.display, priority: el.style.getPropertyPriority('display'),
      original: getComputedStyle(el).display, current: 'none', source: source && source.selector ? source : null,
      // Both the browser and the overlay print fixedNote verbatim.
      fixedNote: 'Remove this element ' + selector + ' from the source. Preview only uses display: none. ' + excerpt
    };
    return queueRequests([{ element: el, change: change }]);
  }

  function restoreRemoval(el, item) {
    if (item.display) el.style.setProperty('display', item.display, item.priority);
    else el.style.removeProperty('display');
    notifyTransformMoved(el);
  }

  function resetRequests(ledger) {
    if (!ledger.requests) return;
    for (var i = ledger.requests.length - 1; i >= 0; i--) {
      var change = ledger.requests[i];
      if (change.kind === 'remove') restoreRemoval(ledger.element, change);
      if (change.kind === 'move' && activeMoves.length) restoreMoves(ledger.element);
    }
    ledger.requests = [];
  }

  // Capture the final attached values before Attach clears the ledgers.
  // A single drag may have changed more than one property and element.
  function attachedChangesFor(entry) {
    var items = [];
    function add(el, change) {
      var ledger = getLedger(el, false);
      items.push({ element: el, selector: change.selector || (ledger && ledger.selector) || safeGenerateSelector(el),
        change: change });
    }
    if (entry.isRuleEdit) {
      for (var r = 0; r < state.ruleEdits.length; r++) {
        var rule = state.ruleEdits[r];
        if (rule.id === entry.ruleEditId) add(entry.element, rule);
      }
    } else {
      var parts = entry.multi ? entry.subs : [entry];
      for (var i = 0; i < parts.length; i++) {
        var el = parts[i].elementRef || entry.element;
        var ledger = getLedger(entry.variable ? state.selectedElement : el, false);
        if (!ledger) continue;
        for (var j = 0; j < ledger.changes.length; j++) {
          var ch = ledger.changes[j];
          if (ch.scope !== (entry.scopeSelector || entry.scope || 'inline')) continue;
          if (entry.resize ? parts[i].props[ch.property] : ch.property === (parts[i].property || entry.property)) add(el, ch);
        }
      }
    }
    return items;
  }

  function warnUndoneOnPageOnly(what, entry) {
    var toast = window.__devtool_toast;
    var msg = what + ' was already attached. Your AI still has that change.';
    var actions = [];
    if (entry.sent && entry.sent.length) {
      actions.push({ label: 'Revert the change you sent', onClick: function() {
        var items = entry.sent.map(function(item) {
          var ch = item.change;
          var selector = item.selector || ch.selector;
          var original = ch.original;
          if (!ch.resize && !ch.kind && !entry.prevInline && !entry.prevScoped && ch.source && ch.source.value && !ch.source.via) {
            original = ch.source.value;
          }
          return { element: item.element, change: {
            kind: 'revert', selector: selector, property: ch.property, scope: ch.scope || 'inline',
            original: ch.current, current: original, source: ch.source,
            fixedNote: ch.forkName ? 'Revert the keyframes fork on ' + selector + ': restore animation-name ' +
              ch.name + ' in place of ' + ch.forkName + ' and remove @keyframes ' + ch.forkName + ' if unused.' :
              ch.kind === 'move' ? 'Revert the move of ' + selector + ': put it back ' + ch.original + '.' :
              ch.kind === 'remove' ? 'Revert the removal of ' + selector + '. Restore this element: ' + ch.excerpt :
              'Revert the change you sent for ' + selector + ': put ' + ch.property +
              ' back from ' + ch.current + ' to ' + original + '.'
          } };
        });
        if (!queueRequests(items)) showNotice('warning', 'Revert not queued', 'Open Inspect to queue a revert.');
      } });
    }
    if (toast && typeof toast.show === 'function') {
      toast.show({ type: 'warning', title: 'Undone on the page only', message: msg, actions: actions });
    } else {
      console.warn('[StyleEditor] Undone on the page only: ' + msg);
    }
  }

  // pageStateCss copies the declarations of the page's rules for `pseudo`
  // that match the element, onto its forced-state attribute selector.
  function pageStateCss(element, pseudo) {
    if (isPseudoElement(pseudo)) return '';
    var oid = scopedOid(element);
    var target = '[' + SCOPE_OID_ATTR + '="' + oid + '"][' + FORCE_STATE_ATTR + '="' + forceToken(pseudo) + '"]';
    // Resolve all declarations in one walk, using the same state matching
    // and priority comparison as the authored source and Apply action.
    var winners = Object.create(null);
    walkReadableRules(function(ctx) {
      if (!ruleInScope(ctx, pseudo) && !ruleInScope(ctx, scopeState(pseudo))) return;
      var style = ctx.rule.style;
      splitSelectorList(ctx.resolvedSelector).forEach(function(part) {
        var selector = selectorForScope(part.trim(), pseudo);
        if (!selector || !matchesSelectorSafe(element, selector)) return;
        var spec = selectorSpecificity(part);
        for (var k = 0; k < style.length; k++) {
          var name = style[k];
          var cand = {
            important: style.getPropertyPriority(name) === 'important',
            spec: spec, layers: ctx.layers, order: ctx.order, value: style.getPropertyValue(name)
          };
          if (declarationWins(cand, winners[name])) winners[name] = cand;
        }
      });
    });
    var body = Object.keys(winners).map(function(name) {
      return name + ': ' + winners[name].value + ' !important; ';
    }).join('');
    return body ? wrapScope(pseudo, target + ' { ' + body + '}') : '';
  }

  function chooseScope(value) {
    // Keep the original window width even if the page resized between choices.
    var current = scopeCondition(state.scope);
    if (value === 'clear-condition') return setScope(scopeState(state.scope) || 'base');
    if (current === 'min' || current === 'max') current = scopeKey(conditionLabel(current));
    if (value === 'clear-state') return setScope(current);
    if (value === 'base' || (scopeState(value) && !isSelectorScope(value))) return setScope(scopeKey(value));
    if (isSelectorScope(value)) {
      return setScope(joinScope(current === 'base' ? '' : current, value));
    }
    return setScope(joinScope(scopeKey(value), scopeState(state.scope)));
  }

  function setScope(scope) {
    restoreFrameGesture();
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    var previousScope = state.scope;
    if (!scopeAvailable(scope, activeSelection().concat(targetMembers()))) return false;
    var pseudo = scopeState(scope);
    state.scope = scope || 'base';
    refreshWidths();
    if (state.editTarget && state.editTarget.match && previousScope !== state.scope) state.editTarget = null;
    updateSelectionOutlines();
    state.scopeWidth = Math.round(window.innerWidth);
    applyForcedState();
    // Re-read computed values after adding or removing the forced rules.
    // A state can introduce properties that had no visible base row.
    if (previousScope !== state.scope && (scopeState(previousScope) || pseudo)) {
      populatePanelContent(state.panel, state.selectedElement);
    }
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'scope', label: state.scope === 'base' ? '' : editScopeLabel() }
      }));
    } catch (e) { /* the palette shows no badge */ }
    var sel = state.panel ? state.panel.querySelector('#__devtool-style-scope') : null;
    if (state.frameClient && state.isOpen) state.frameClient.scopeLabel = editScopeLabel();
    var widthBtn = state.panel ? state.panel.querySelector('[data-show-at-width]') : null;
    if (widthBtn) {
      var isWidthScope = editScopeLabel().indexOf('@media ') === 0;
      widthBtn.style.display = isWidthScope && !state.frameClient ? 'inline-block' : 'none';
    }
    updateScopeNote();
    refreshScopeOptions(sel);
    refreshAllRuleEditSlots();
    refreshSourceRows();
    return true;
  }

  function updateScopeNote() {
    var note = state.panel ? state.panel.querySelector('#__devtool-style-scope-note') : null;
    if (note && state.scope.indexOf('cq:') === 0) {
      var matches = activeSelection().every(function(el) { return containerMatches(el, editScopeLabel()); });
      note.textContent = matches ? 'The container matches ' + editScopeLabel() + '.' :
        'Visible when the container matches ' + editScopeLabel() + '.';
    } else if (note) {
      note.textContent = isPseudoElement(state.scope) && isSelectorScope(state.scope) ? 'Editing the ' + state.scope + ' pseudo-element.' :
        state.scope === 'base' ? '' :
        (state.scope.charAt(0) === ':' ? 'Shown as if ' + state.scope.slice(1) + '. Rows show the ' + state.scope + ' values.' :
          'Applies in ' + editScopeLabel() + '. ' + (isWidthScopeInactive() ?
            'It shows when the page is that wide. Resize the window or use responsive mode to see it.' :
            'Showing now at ' + window.innerWidth + 'px.'));
    }
  }

  function containerWarning(key) {
    var name = key.slice(3).split('|')[0];
    return 'No ' + (name ? 'container named ' + name : 'size container') + ' around this element';
  }

  function containerAvailable(key, elements) {
    var name = key.slice(3).split('|')[0];
    return elements.length && elements.every(function(el) {
      for (var parent = el.parentElement; parent; parent = parent.parentElement) {
        var style = getComputedStyle(parent);
        var type = style.containerType || style.getPropertyValue('container-type');
        var names = style.containerName || style.getPropertyValue('container-name');
        if (/(^|\s)(inline-size|size)(\s|$)/.test(type) && (!name || names.split(/\s+/).indexOf(name) !== -1)) return true;
      }
      return false;
    });
  }

  // Let the layout engine evaluate ranges, relative units and container names.
  // A temporary custom property changes no layout and disappears before paint.
  function containerMatches(el, label) {
    if (!window.CSS || !window.CSS.supports || !window.CSS.supports('container-type', 'inline-size')) return true;
    var probe = document.createElement('style');
    probe.id = '__devtool_container_probe';
    var oid = scopedOid(el);
    probe.textContent = scopeCondition(label) + ' { [' + SCOPE_OID_ATTR + '="' + oid + '"] { --__devtool-query-match: ' + oid + ' !important; } }';
    (document.head || document.documentElement).appendChild(probe);
    try {
      return getComputedStyle(el).getPropertyValue('--__devtool-query-match').trim() === oid;
    } finally {
      probe.parentNode.removeChild(probe);
    }
  }

  function scopeAvailable(scope, elements) {
    if (scope && scope.indexOf('cq:') === 0 && !containerAvailable(scope, elements)) {
      showNotice('warning', 'Container unavailable', containerWarning(scope));
      return false;
    }
    var pseudo = scopeState(scope);
    if (pseudo && !elements.every(function(el) { return relevantState(el, scope); })) {
      var why = pseudo === ':focus-visible' ? 'Keyboard focus requires a focusable element.' :
        pseudo === ':checked' ? 'Checked requires a checkbox, radio button or option.' :
        pseudo === ':disabled' ? 'Disabled requires a form control or fieldset.' :
        pseudo === ':focus-within' ? 'Focus within requires a focusable descendant.' :
        'Generated content cannot be verified on this element.';
      showNotice('warning', 'Cannot preview ' + pseudo, why + ' Check every selected element.');
      return false;
    }
    return true;
  }

  function relevantState(el, scope) {
    var combined = scopeCondition(scope);
    scope = scopeState(scope);
    if (combined && scope === ':focus-visible') {
      return matchesSelectorSafe(el, 'a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable],audio[controls],video[controls]') &&
        !el.closest('[hidden],[inert]') && !matchesSelectorSafe(el, ':disabled,input[type="hidden"],[contenteditable="false"]');
    }
    if (combined && isPseudoElement(scope) && matchesSelectorSafe(el, 'img,input,textarea,select,video,audio,iframe,canvas,br,hr,object,embed')) return false;
    if (scope === ':checked') return matchesSelectorSafe(el, 'input[type="checkbox"],input[type="radio"],option');
    if (scope === ':disabled') return matchesSelectorSafe(el, 'button,input,select,textarea,fieldset,optgroup,option');
    if (scope === ':focus-within') {
      var nodes = el.querySelectorAll('a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable],audio[controls],video[controls]');
      return Array.prototype.some.call(nodes, function(node) {
        return !node.closest('[hidden],[inert]') && !matchesSelectorSafe(node, ':disabled,input[type="hidden"],[contenteditable="false"]') &&
          getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden';
      });
    }
    return true;
  }

  function missingPseudo(elements, scope) {
    return elements.filter(function(el) {
      // An inactive query can already provide content. Never overwrite it
      // with an empty string just because there is no box at this width.
      var source = scopeCondition(scope) && findAuthored(el, 'content', scope);
      var content = getScopedValue(el, scope, 'content') || (source && source.value) || rowStyle(el, scope).content;
      return !content || content === 'none' || content === 'normal';
    });
  }

  function pseudoOptionLabel(elements, scope) {
    return (missingPseudo(elements, scope).length ? 'Add ' : '') + scope;
  }

  function refreshScopeOptions(menu) {
    if (!menu) return;
    var elements = activeSelection();
    var old = menu.querySelectorAll('[data-dynamic-scope],option[value^="cq:"]');
    for (var i = 0; i < old.length; i++) menu.removeChild(old[i]);
    var widths = menu.querySelector('option[value="max"]');
    [[':focus-within', 'Focus within'], [':checked', 'Checked'], [':disabled', 'Disabled'],
      ['::before', '::before'], ['::after', '::after']].forEach(function(pair) {
      if (!elements.length || !elements.every(function(el) { return relevantState(el, pair[0]); })) return;
      var option = document.createElement('option');
      option.setAttribute('data-dynamic-scope', '');
      option.value = pair[0];
      option.textContent = isPseudoElement(pair[0]) ? pseudoOptionLabel(elements, pair[0]) : pair[1];
      menu.insertBefore(option, widths);
    });
    var seen = {};
    walkReadableRules(function(ctx) {
      if (!ctx.inContainer || !elements.length) return;
      var selector = ['', ':hover', ':active', ':focus-visible', ':focus-within', ':checked', ':disabled', '::before', '::after'].map(function(part) {
        return scopeSelectorForRule(ctx, part);
      }).filter(Boolean).join(', ');
      if (!selector || !elements.every(function(el) { return matchesSelectorSafe(el, selector); })) return;
      ctx.conditions.forEach(function(cond) {
        if (!cond.isContainer || seen[cond.key]) return;
        seen[cond.key] = true;
        var opt = document.createElement('option');
        opt.value = cond.key;
        opt.textContent = cond.label;
        opt.disabled = !containerAvailable(cond.key, elements);
        if (opt.disabled) opt.title = containerWarning(cond.key);
        menu.appendChild(opt);
      });
    });
    function extra(value, text) {
      var option = new Option(text, value);
      option.setAttribute('data-dynamic-scope', '');
      menu.add(option);
    }
    if (scopeState(state.scope) && scopeCondition(state.scope)) {
      extra('clear-state', 'Remove ' + scopeState(state.scope));
      extra('clear-condition', 'Remove condition');
      extra(state.scope, editScopeLabel());
    } else if (state.scope.indexOf('mq:') === 0 && !Array.prototype.some.call(menu.options, function(o) { return o.value === state.scope; })) {
      extra(state.scope, editScopeLabel());
    }
    menu.value = state.scope;
  }

  function createScopeBar() {
    var bar = document.createElement('div');
    bar.style.cssText = [
      'display: flex', 'align-items: center', 'gap: 8px', 'flex-wrap: wrap',
      'padding: 6px 12px', 'border-bottom: 1px solid ' + TOKENS.colors.border,
      'font-size: 12px', 'color: ' + TOKENS.colors.textMuted, 'flex-shrink: 0'
    ].join(';');
    var label = document.createElement('label');
    label.textContent = 'Edit';
    label.setAttribute('for', '__devtool-style-scope');
    bar.appendChild(label);
    var sel = document.createElement('select');
    sel.id = '__devtool-style-scope';
    sel.title = 'Choose a state or pseudo-element and a width or container in either order';
    sel.style.cssText = [
      'font-size: 12px', 'padding: 2px 6px', 'border-radius: ' + TOKENS.radius.sm,
      'border: 1px solid ' + TOKENS.colors.border, 'background: ' + TOKENS.colors.surface,
      'color: ' + TOKENS.colors.text, 'min-width: 0', 'max-width: 100%', 'flex: 1 1 140px'
    ].join(';');
    var w = Math.round(window.innerWidth);
    var opts = [['base', 'Base style'], [':hover', 'Hover'], [':focus-visible', 'Keyboard focus'], [':active', 'Pressed'],
      ['max', 'Below ' + w + 'px wide (this window)'], ['min', 'From ' + w + 'px wide (this window)']];
    var bps = pageBreakpoints();
    for (var bi = 0; bi < bps.length; bi++) {
      opts.push(['mq:' + bps[bi].cond,
        (bps[bi].kind === 'max' ? 'Up to ' : 'From ') + bps[bi].px + 'px (page: ' + bps[bi].cond + ')']);
    }
    for (var i = 0; i < opts.length; i++) {
      var o = document.createElement('option');
      o.value = opts[i][0];
      o.textContent = opts[i][1];
      sel.appendChild(o);
    }
    refreshScopeOptions(sel);
    sel.addEventListener('change', function() {
      var scope = sel.value;
      if (!chooseScope(scope)) { sel.value = state.scope; return; }
      if (!isPseudoElement(state.scope) || isAnySelectionFrameLocked()) return;
      var missing = missingPseudo(activeSelection(), editScopeLabel());
      if (!missing.length) return;
      if (state.editTarget || state.selection.length === 1) applyInlineStyleEdit('content', '""');
      else applyMultiStyleEdit(missing, 'content', missing.map(function() { return '""'; }));
      refreshScopeOptions(sel);
      populatePanelContent(state.panel, state.selectedElement);
    });
    bar.appendChild(sel);
    var widthBtn = document.createElement('button');
    widthBtn.type = 'button';
    widthBtn.setAttribute('data-show-at-width', '1');
    widthBtn.textContent = 'Show at this width';
    var showWidthBtnNow = editScopeLabel().indexOf('@media ') === 0;
    widthBtn.style.cssText = [
      'font-size: 11px', 'padding: 2px 8px', 'border-radius: ' + TOKENS.radius.sm,
      'border: 1px solid ' + TOKENS.colors.border, 'background: ' + TOKENS.colors.surface,
      'color: ' + TOKENS.colors.primary, 'cursor: pointer',
      'display: ' + (showWidthBtnNow ? 'inline-block' : 'none')
    ].join(';');
    widthBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      showAtThisWidth();
    });
    bar.appendChild(widthBtn);
    var note = document.createElement('span');
    note.id = '__devtool-style-scope-note';
    note.style.cssText = 'flex-basis: 100%; font-size: 11px';
    bar.appendChild(note);
    return bar;
  }

  // Scopes share one rendered baseline per element and property. Later
  // reads can already include an inline or scoped preview. Pseudo-elements
  // have their own computed styles and never share the element's baseline.
  function captureOriginal(originals, property, scope, record, width) {
    record.capturedWidth = width || window.innerWidth;
    if (!isPseudoElement(scope)) {
      var prefix = property + '|';
      var keys = Object.keys(originals);
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (key.indexOf(prefix) !== 0 || isPseudoElement(key.slice(prefix.length))) continue;
        var first = originals[key];
        record.value = first.rendered !== undefined ? first.rendered : first.value;
        record.capturedWidth = first.capturedWidth || record.capturedWidth;
        break;
      }
    }
    var src = record.source;
    if (scope !== 'inline' && src && src.selector && !src.base && src.value && !src.via) {
      record.rendered = record.value;
      record.value = src.value;
    }
    originals[property + '|' + scope] = record;
  }

  // applyMultiStyleEdit applies one user edit across multiple selected elements
  // as ONE history step whose subs cover every element (per-element ledgers).
  function applyMultiStyleEdit(targets, property, valuesByIndex, beforePrimary, inlineBeforePrimary, opts) {
    if (state.frameClient && state.frameClient.active) {
      commitFrameEdit(property, valuesByIndex[0], { values: valuesByIndex, scope: editScopeLabel() });
      return;
    }
    var label = editScopeLabel();
    var isScoped = state.scope !== 'base';
    var now = Date.now();
    var hasShadowMeta = !!(opts && (opts.layersOff !== undefined || opts.shadowModel !== undefined));
    var fontNote = opts && opts.fontNote ? String(opts.fontNote) : '';
    var tracksNote = opts && opts.tracksNote ? String(opts.tracksNote) : '';
    var hasTracksNoteOpt = !!(opts && opts.tracksNote !== undefined);
    var nextLayersOff = (opts && opts.layersOff && opts.layersOff.length) ? cloneLayersOff(opts.layersOff) : null;

    var subs = [];
    var anyChanged = false;
    var primaryValue = valuesByIndex[0];

    for (var ti = 0; ti < targets.length; ti++) {
      var el = targets[ti];
      if (!el || !el.isConnected) continue;
      var newValue = valuesByIndex[ti];
      var ledger = getLedger(el, true);
      var isPrimary = (el === state.selectedElement);
      var before = opts && opts.frameMembers ? opts.frameMembers[ti].original : isPrimary ? beforePrimary : undefined;
      var inlineBefore = isPrimary ? inlineBeforePrimary : undefined;

      if (isScoped) {
        if (inlineBefore !== undefined) {
          if (inlineBefore) el.style.setProperty(property, inlineBefore);
          else el.style.removeProperty(property);
        }
        var skey = property + '|' + label;
        var sSnap = snapshotLedgerFor(ledger, [property], label);
        if (!ledger.originalValues[skey]) {
          captureOriginal(ledger.originalValues, property, label, {
            value: before !== undefined && before !== '' ? String(before).trim() : rowStyle(el).getPropertyValue(property).trim(),
            scopeElement: el,
            inline: '',
            source: authoredSource(el, property, '', label)
          }, opts && opts.seenAt);
        }
        var prevScopedShadowModel = (isPrimary && opts && opts.prevShadowModel !== undefined)
          ? cloneEditorModel(opts.prevShadowModel)
          : getSavedShadowModel(el, property, label);
        var prevScoped = setScopedValue(el, label, property, newValue);
        if (opts && opts.shadowModel !== undefined) {
          setSavedShadowModel(el, property, label, opts.shadowModel);
        }
        var stoken = tokenFor(el, newValue, property);
        var sfound = false;
        for (var si = 0; si < ledger.changes.length; si++) {
          if (ledger.changes[si].property === property && ledger.changes[si].scope === label) {
            ledger.changes[si].current = newValue;
            ledger.changes[si].token = stoken;
            markScopedOverride(el, ledger.changes[si]);
            if (fontNote) ledger.changes[si].fontNote = fontNote;
            else if (property === 'font-family') delete ledger.changes[si].fontNote;
            if (tracksNote) ledger.changes[si].tracksNote = tracksNote;
            else if (hasTracksNoteOpt) delete ledger.changes[si].tracksNote;
            if (nextLayersOff) ledger.changes[si].layersOff = nextLayersOff;
            else if (opts && opts.layersOff !== undefined) delete ledger.changes[si].layersOff;
            sfound = true;
            break;
          }
        }
        if (!sfound) {
          var sEntry = {
            property: property,
            scope: label,
            original: ledger.originalValues[skey].value,
            current: newValue,
            token: stoken,
            source: ledger.originalValues[skey].source
          };
          if (fontNote) sEntry.fontNote = fontNote;
          if (tracksNote) sEntry.tracksNote = tracksNote;
          if (nextLayersOff) sEntry.layersOff = nextLayersOff;
          markScopedOverride(el, sEntry);
          ledger.changes.push(sEntry);
        }
        subs.push({
          type: 'change',
          elementRef: el,
          property: property,
          scope: label,
          before: prevScoped,
          after: newValue,
          prevShadowModel: prevScopedShadowModel,
          ledgerSnap: sSnap
        });
        anyChanged = true;
        continue;
      }

      // Base (inline) scope
      var key = property + '|inline';
      var inlineNow = inlineBefore !== undefined ? String(inlineBefore) : el.style.getPropertyValue(property);
      var forceQueue = !!(opts && opts.forceQueue);
      if (!forceQueue && !ledger.originalValues[key] && before === undefined && inlineBefore === undefined && !hasShadowMeta) {
        var shownNow = getComputedStyle(el).getPropertyValue(property).trim();
        if (String(newValue).trim() === shownNow || String(newValue).trim() === inlineNow.trim()) {
          continue;
        }
      }
      var partialGrid = tracksNote && /^grid-(area|column|row)$/.test(property) ?
        gridDeclarations(el, property) : null;
      var iSnap = snapshotLedgerFor(ledger, [property], 'inline');
      var prevShadowModel = (isPrimary && opts && opts.prevShadowModel !== undefined)
        ? cloneEditorModel(opts.prevShadowModel)
        : getSavedShadowModel(el, property, 'inline');

      var ov = ledger.originalValues[key];
      if (ov && ov.resize) {
        ov.resize = false;
        ov.inline = inlineNow ? String(inlineNow).trim() : '';
        rememberWritten(el, property, ov.inline, ov.source);
        for (var rc = 0; rc < ledger.changes.length; rc++) {
          if (ledger.changes[rc].property === property && ledger.changes[rc].scope === 'inline') delete ledger.changes[rc].resize;
        }
      }

      if (!ledger.originalValues[key]) {
        var rec0 = writtenRecord(el, property);
        var prevInlineOrig = rec0 ? rec0.origInline : (inlineNow ? String(inlineNow).trim() : '');
        var src0 = rec0 ? rec0.source : authoredSource(el, property, prevInlineOrig);
        captureOriginal(ledger.originalValues, property, 'inline', {
          value: before !== undefined && before !== '' ? String(before).trim() : getComputedStyle(el).getPropertyValue(property).trim(),
          scopeElement: el,
          inline: prevInlineOrig,
          gridDeclarations: partialGrid,
          source: src0
        }, opts && opts.seenAt);
        rememberWritten(el, property, prevInlineOrig, src0);
      }

      var matchingRuleEdit = findActiveRuleEditForElement(el, property);
      var inlinePrio = matchingRuleEdit && needsImportantForPerElementOverride(el, property, matchingRuleEdit) ? 'important' : '';
      el.style.setProperty(property, newValue, inlinePrio);
      if (opts && opts.shadowModel !== undefined) {
        setSavedShadowModel(el, property, 'inline', opts.shadowModel);
      }
      try {
        var ostore = window.__devtool_override_store;
        var ooid = el.getAttribute('data-devtool-oid');
        var orule = ostore && ooid ? ostore.read(ooid) : null;
        if (orule && Object.prototype.hasOwnProperty.call(orule, property)) {
          delete orule[property];
          ostore.pop(ooid);
          if (Object.keys(orule).length) ostore.upsert(ooid, orule);
        }
      } catch (e) { /* optional */ }

      var token = tokenFor(el, newValue, property);
      var found = false;
      for (var ci = 0; ci < ledger.changes.length; ci++) {
        if (ledger.changes[ci].property === property && ledger.changes[ci].scope === 'inline') {
          found = true;
          if (String(newValue).trim() === ledger.changes[ci].original && !nextLayersOff && !matchingRuleEdit) {
            ledger.changes.splice(ci, 1);
            break;
          }
          ledger.changes[ci].current = newValue;
          ledger.changes[ci].token = token;
          if (matchingRuleEdit) {
            ledger.changes[ci].overridesRuleEdit = matchingRuleEdit.id;
            ledger.changes[ci].overridesRuleSelector = matchingRuleEdit.selector;
          }
          if (fontNote) ledger.changes[ci].fontNote = fontNote;
          else if (property === 'font-family') delete ledger.changes[ci].fontNote;
          if (tracksNote) ledger.changes[ci].tracksNote = tracksNote;
          else if (hasTracksNoteOpt) delete ledger.changes[ci].tracksNote;
          if (nextLayersOff) ledger.changes[ci].layersOff = nextLayersOff;
          else if (opts && opts.layersOff !== undefined) delete ledger.changes[ci].layersOff;
          break;
        }
      }
      if (!found) {
        if (forceQueue || String(newValue).trim() !== ledger.originalValues[key].value || nextLayersOff || matchingRuleEdit) {
          var entryObj = {
            property: property,
            scope: 'inline',
            original: ledger.originalValues[key].value,
            current: newValue,
            token: token,
            source: ledger.originalValues[key].source
          };
          if (matchingRuleEdit) {
            entryObj.overridesRuleEdit = matchingRuleEdit.id;
            entryObj.overridesRuleSelector = matchingRuleEdit.selector;
          }
          if (fontNote) entryObj.fontNote = fontNote;
          if (tracksNote) entryObj.tracksNote = tracksNote;
          if (nextLayersOff) entryObj.layersOff = nextLayersOff;
          ledger.changes.push(entryObj);
        }
      }
      subs.push({
        type: 'change',
        elementRef: el,
        property: property,
        scope: 'inline',
        before: inlineNow || '',
        gridDeclarations: partialGrid,
        after: newValue,
        prevShadowModel: prevShadowModel,
        ledgerSnap: iSnap
      });
      anyChanged = true;
    }

    if (!anyChanged || subs.length === 0) return;
    if (opts && opts.seenAt) subs.forEach(function(sub) {
      getLedger(sub.elementRef, false).changes.forEach(function(ch) {
        if (ch.scope === label && ch.property === property) ch.seenAt = opts.seenAt;
      });
    });

    if (opts && opts.collect) {
      Array.prototype.push.apply(opts.collect, subs);
    } else if (!state.undoing) {
      var top = state.history[state.history.length - 1];
      var canCoalesce = !(opts && opts.commitStep) && top && !top.attached && top.multi && !top.resize &&
        top.property === property && (top.scope || 'inline') === label &&
        ((opts && opts.coalesceWithTop) || (now - top.at < 800)) &&
        top.subs && top.subs.length === subs.length;
      if (canCoalesce) {
        for (var k = 0; k < subs.length; k++) {
          if (top.subs[k].elementRef !== subs[k].elementRef) { canCoalesce = false; break; }
        }
      }
      if (canCoalesce) {
        top.at = now;
        for (var u = 0; u < subs.length; u++) {
          top.subs[u].after = subs[u].after;
        }
      } else {
        if (!state.redoing) state.redo = [];
        state.history.push({
          id: nextHistoryId(),
          kind: isScoped ? 'multi-scoped' : 'multi-inline',
          seenAt: opts && opts.seenAt,
          gridParent: opts && opts.gridParent,
          parentEditChild: opts && opts.parentEditChild,
          multi: true,
          property: property,
          scope: label,
          element: subs[0].elementRef,
          subs: subs,
          at: now
        });
        if (state.history.length > 200) state.history.shift();
      }
    }

    updateAttachButton();
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }
    updateSelectionOutlines();
    if (!isScoped) dispatchDesignStateEdit(property, primaryValue, opts && opts.parentEditChild && targets[0]);
  }

  // before/inlineBefore: the element's computed and inline values before this
  // edit, when the caller already wrote it (the palette writes the inline
  // style first, so reading computed here would see the new value).
  function applyInlineStyleEdit(property, newValue, before, inlineBefore, opts) {
    if (state.editTarget && !state.frameClient && !state.redoing && !state.applyingFrameOp) {
      editTargetProperty(property, newValue, opts);
      return;
    }
    if (!scopeAvailable(state.scope, activeSelection())) {
      if (inlineBefore !== undefined && state.selectedElement) {
        if (inlineBefore) state.selectedElement.style.setProperty(property, inlineBefore);
        else state.selectedElement.style.removeProperty(property);
      }
      return;
    }
    if (state.frameClient && state.frameClient.active && !state.applyingFramePreview) {
      commitFrameEdit(property, newValue, {
        scope: state.scope !== 'base' ? editScopeLabel() : state.frameClient.scopeLabel,
        original: before
      });
      return;
    }
    var element = state.selectedElement;
    if (!element) return;
    if (!state.applyingFrameOp && activeSelection().some(isElementLockedByFrame)) return;
    if (state.selection.length > 1) {
      var vals = [];
      for (var mi = 0; mi < state.selection.length; mi++) vals.push(newValue);
      applyMultiStyleEdit(state.selection, property, vals, before, inlineBefore, opts);
      return;
    }
    if (state.scope !== 'base') {
      applyScopedEdit(element, property, newValue, before, inlineBefore, opts);
      return;
    }

    var key = property + '|inline';

    var inlineNow = inlineBefore !== undefined ? String(inlineBefore) : element.style.getPropertyValue(property);
    var hasShadowMeta = !!(opts && (opts.layersOff !== undefined || opts.shadowModel !== undefined));
    // An "edit" that sets the value already shown (a blur, a click on a
    // label) is no edit: nothing enters the ledger or the history.
    if (!state.originalValues[key] && before === undefined && inlineBefore === undefined && !hasShadowMeta) {
      var shownNow = getComputedStyle(element).getPropertyValue(property).trim();
      if (String(newValue).trim() === shownNow || String(newValue).trim() === inlineNow.trim()) return;
    }
    var prevFontNote = '';
    var prevTracksNote = '';
    var prevLayersOff = null;
    for (var fi = 0; fi < state.changes.length; fi++) {
      if (state.changes[fi].property === property && state.changes[fi].scope === 'inline') {
        prevFontNote = state.changes[fi].fontNote || '';
        prevTracksNote = state.changes[fi].tracksNote || '';
        if (state.changes[fi].layersOff && state.changes[fi].layersOff.length) {
          prevLayersOff = cloneLayersOff(state.changes[fi].layersOff);
        }
        break;
      }
    }
    var prevShadowModel = (opts && opts.prevShadowModel !== undefined)
      ? cloneEditorModel(opts.prevShadowModel)
      : getSavedShadowModel(element, property, 'inline');
    recordHistory(element, property, inlineNow, opts && opts.commitStep ? true : false, prevFontNote, prevLayersOff, prevShadowModel, prevTracksNote);

    // A typed value over a queued resize of the same property: the change
    // becomes an ordinary inline one (the preview below goes), keeping the
    // original value from before the resize.
    var ov = state.originalValues[key];
    if (ov && ov.resize) {
      ov.resize = false;
      ov.inline = inlineNow ? String(inlineNow).trim() : '';
      rememberWritten(element, property, ov.inline, ov.source);
      for (var rc = 0; rc < state.changes.length; rc++) {
        if (state.changes[rc].property === property && state.changes[rc].scope === 'inline') {
          delete state.changes[rc].resize;
          delete state.changes[rc].fixedNote;
        }
      }
    }

    // Capture original on first edit
    if (!state.originalValues[key]) {
      var rec0 = writtenRecord(element, property);
      // An inline value agnt wrote earlier (attached already) is a preview,
      // not the page's style attribute: the page's own inline value and rule
      // come from the first time agnt wrote this property.
      var prevInline = rec0 ? rec0.origInline : (inlineNow ? String(inlineNow).trim() : '');
      var src0 = rec0 ? rec0.source : authoredSource(element, property, prevInline);
      captureOriginal(state.originalValues, property, 'inline', {
        value: before !== undefined && before !== '' ? String(before).trim() : getComputedStyle(element).getPropertyValue(property).trim(),
        scopeElement: element,
        inline: prevInline,
        source: src0
      });
      rememberWritten(element, property, prevInline, src0);
    }

    var matchingSingleRuleEdit = findActiveRuleEditForElement(element, property);
    var singleInlinePrio = matchingSingleRuleEdit && needsImportantForPerElementOverride(element, property, matchingSingleRuleEdit) ? 'important' : '';
    element.style.setProperty(property, newValue, singleInlinePrio);
    if (opts && opts.shadowModel !== undefined) {
      setSavedShadowModel(element, property, 'inline', opts.shadowModel);
    }
    // A resize preview (the override store's !important rule) would beat
    // this inline value: the typed value is the newer intent, so it goes.
    try {
      var ostore = window.__devtool_override_store;
      var ooid = element.getAttribute('data-devtool-oid');
      var orule = ostore && ooid ? ostore.read(ooid) : null;
      if (orule && Object.prototype.hasOwnProperty.call(orule, property)) {
        delete orule[property];
        ostore.pop(ooid);
        if (Object.keys(orule).length) ostore.upsert(ooid, orule);
      }
    } catch (e) { /* no store: nothing previews over this edit */ }

    var fontNote = opts && opts.fontNote ? String(opts.fontNote) : '';
    var tracksNote = opts && opts.tracksNote ? String(opts.tracksNote) : '';
    var hasTracksNoteOpt = !!(opts && opts.tracksNote !== undefined);
    var nextLayersOff = (opts && opts.layersOff && opts.layersOff.length) ? cloneLayersOff(opts.layersOff) : null;
    var token = tokenFor(element, newValue, property);
    var found = false;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === property && state.changes[i].scope === 'inline') {
        found = true;
        if (String(newValue).trim() === state.changes[i].original && !nextLayersOff && !matchingSingleRuleEdit) {
          // Back where it started: no longer a change.
          state.changes.splice(i, 1);
          break;
        }
        state.changes[i].current = newValue;
        state.changes[i].token = token;
        if (matchingSingleRuleEdit) {
          state.changes[i].overridesRuleEdit = matchingSingleRuleEdit.id;
          state.changes[i].overridesRuleSelector = matchingSingleRuleEdit.selector;
        }
        if (fontNote) state.changes[i].fontNote = fontNote;
        else if (property === 'font-family') delete state.changes[i].fontNote;
        if (tracksNote) state.changes[i].tracksNote = tracksNote;
        else if (hasTracksNoteOpt) delete state.changes[i].tracksNote;
        if (nextLayersOff) state.changes[i].layersOff = nextLayersOff;
        else if (opts && opts.layersOff !== undefined) delete state.changes[i].layersOff;
        break;
      }
    }
    if (!found) {
      if (String(newValue).trim() !== state.originalValues[key].value || nextLayersOff || matchingSingleRuleEdit) {
        var entryObj = {
          property: property,
          scope: 'inline',
          original: state.originalValues[key].value,
          current: newValue,
          token: token,
          source: state.originalValues[key].source
        };
        if (matchingSingleRuleEdit) {
          entryObj.overridesRuleEdit = matchingSingleRuleEdit.id;
          entryObj.overridesRuleSelector = matchingSingleRuleEdit.selector;
        }
        if (fontNote) entryObj.fontNote = fontNote;
        if (tracksNote) entryObj.tracksNote = tracksNote;
        if (nextLayersOff) entryObj.layersOff = nextLayersOff;
        state.changes.push(entryObj);
      }
    }

    updateAttachButton();
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }

    // Notify the mini palette so it can mirror this change. The
    // applyingRemoteDesignState guard skips the dispatch when this edit is
    // itself the result of a palette-originated event we're applying.
    // See the design-state listener below for the shared sync wiring.
    dispatchDesignStateEdit(property, newValue);
  }

  // applyScopedEdit is applyInlineStyleEdit for a state or breakpoint scope.
  // An edit mirrored from the palette has already been written inline; it
  // moves into the scoped rule and the inline value is put back.
  function applyScopedEdit(element, property, newValue, before, inlineBefore, opts) {
    if (state.frameClient && state.frameClient.active && !state.applyingFramePreview) {
      commitFrameEdit(property, newValue, {
        element: element,
        scope: editScopeLabel(),
        original: before
      });
      return;
    }
    if (!state.applyingFrameOp && isElementLockedByFrame(element)) return;
    var label = editScopeLabel();
    if (inlineBefore !== undefined) {
      if (inlineBefore) element.style.setProperty(property, inlineBefore);
      else element.style.removeProperty(property);
    }
    var key = property + '|' + label;
    if (!state.originalValues[key]) {
      captureOriginal(state.originalValues, property, label, {
        value: before !== undefined && before !== '' ? String(before).trim() : rowStyle(element).getPropertyValue(property).trim(),
        scopeElement: element,
        inline: '',
        source: authoredSource(element, property, '', label)
      });
    }
    var prevScopedFontNote = '';
    var prevScopedTracksNote = '';
    var prevScopedLayersOff = null;
    for (var sfi = 0; sfi < state.changes.length; sfi++) {
      if (state.changes[sfi].property === property && state.changes[sfi].scope === label) {
        prevScopedFontNote = state.changes[sfi].fontNote || '';
        prevScopedTracksNote = state.changes[sfi].tracksNote || '';
        if (state.changes[sfi].layersOff && state.changes[sfi].layersOff.length) {
          prevScopedLayersOff = cloneLayersOff(state.changes[sfi].layersOff);
        }
        break;
      }
    }
    var prevScopedShadowModel = (opts && opts.prevShadowModel !== undefined)
      ? cloneEditorModel(opts.prevShadowModel)
      : getSavedShadowModel(element, property, label);
    var prev = setScopedValue(element, label, property, newValue);
    if (opts && opts.shadowModel !== undefined) {
      setSavedShadowModel(element, property, label, opts.shadowModel);
    }
    if (!state.undoing) {
      var now = Date.now();
      var top = state.history[state.history.length - 1];
      if (!(opts && opts.commitStep) && top && !top.attached && top.element === element && top.property === property && top.scope === label && now - top.at < 800) {
        top.at = now;
      } else {
        if (!state.redoing) state.redo = [];
        var hRec = { element: element, property: property, scope: label, prevScoped: prev, at: now };
        if (prevScopedFontNote) hRec.prevFontNote = prevScopedFontNote;
        if (prevScopedTracksNote) hRec.prevTracksNote = prevScopedTracksNote;
        if (prevScopedLayersOff && prevScopedLayersOff.length) hRec.prevLayersOff = prevScopedLayersOff;
        if (prevScopedShadowModel !== null && prevScopedShadowModel !== undefined) hRec.prevShadowModel = prevScopedShadowModel;
        state.history.push(hRec);
      }
    }
    var scopedFontNote = opts && opts.fontNote ? String(opts.fontNote) : '';
    var scopedTracksNote = opts && opts.tracksNote ? String(opts.tracksNote) : '';
    var hasScopedTracksNoteOpt = !!(opts && opts.tracksNote !== undefined);
    var nextScopedLayersOff = (opts && opts.layersOff && opts.layersOff.length) ? cloneLayersOff(opts.layersOff) : null;
    var token = tokenFor(element, newValue, property);
    var found = false;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === property && state.changes[i].scope === label) {
        state.changes[i].current = newValue;
        state.changes[i].token = token;
        markScopedOverride(element, state.changes[i]);
        if (scopedFontNote) state.changes[i].fontNote = scopedFontNote;
        else if (property === 'font-family') delete state.changes[i].fontNote;
        if (scopedTracksNote) state.changes[i].tracksNote = scopedTracksNote;
        else if (hasScopedTracksNoteOpt) delete state.changes[i].tracksNote;
        if (nextScopedLayersOff) state.changes[i].layersOff = nextScopedLayersOff;
        else if (opts && opts.layersOff !== undefined) delete state.changes[i].layersOff;
        found = true;
        break;
      }
    }
    if (!found) {
      var sEntry = {
        property: property,
        scope: label,
        original: state.originalValues[key].value,
        current: newValue,
        token: token,
        source: state.originalValues[key].source
      };
      if (scopedFontNote) sEntry.fontNote = scopedFontNote;
      if (scopedTracksNote) sEntry.tracksNote = scopedTracksNote;
      if (nextScopedLayersOff) sEntry.layersOff = nextScopedLayersOff;
      markScopedOverride(element, sEntry);
      state.changes.push(sEntry);
    }
    updateAttachButton();
  }

  // recordHistory adds an undo step. A run of edits to the same property of
  // the same element (a slider drag, typing digits) is one step.
  function recordHistory(element, property, prevInline, forceNewStep, prevFontNote, prevLayersOff, prevShadowModel, prevTracksNote) {
    if (state.undoing) return;
    var now = Date.now();
    var top = state.history[state.history.length - 1];
    if (!forceNewStep && top && !top.isRuleEdit && !top.attached && top.element === element && top.property === property && !top.scope && now - top.at < 800) {
      top.at = now;
      return;
    }
    if (!state.redoing) state.redo = [];
    var rec = { element: element, property: property, prevInline: prevInline || '', at: now };
    if (prevFontNote) rec.prevFontNote = prevFontNote;
    if (prevTracksNote) rec.prevTracksNote = prevTracksNote;
    if (prevLayersOff && prevLayersOff.length) rec.prevLayersOff = cloneLayersOff(prevLayersOff);
    if (prevShadowModel !== null && prevShadowModel !== undefined) rec.prevShadowModel = cloneEditorModel(prevShadowModel);
    state.history.push(rec);
    if (state.history.length > 200) state.history.shift();
  }

  // undo reverts the last style edit made through Inspect. On the selected
  // element the change ledger follows (a property back at its value from
  // before the first edit leaves the ledger). An edit on another element
  // that was already attached is reverted on the page only, and says so.
  function undo() {
    if (state.frameClient && state.frameClient.active) {
      return !!sendFrameBarrier('undo');
    }
    var entry = state.history.pop();
    if (!entry) return false;
    if (entry.keyframes) {
      if (!entry.keyframes.restore(false)) { state.history.push(entry); return false; }
      state.redo.push(entry);
      updateAttachButton();
      if (entry.attached) warnUndoneOnPageOnly('The keyframes edit', entry);
      return true;
    }
    if (entry.requests) {
      for (var qi = 0; qi < entry.requests.length; qi++) {
        var item = entry.requests[qi];
        var ledger = getLedger(item.element, false);
        if (ledger && !entry.attached) {
          var index = ledger.requests.indexOf(item.change);
          if (index !== -1) ledger.requests.splice(index, 1);
        }
        if (item.change.kind === 'remove') restoreRemoval(item.element, item.change);
        if (item.change.kind === 'move') {
          item.restore();
          var moveIndex = activeMoves.indexOf(item);
          if (moveIndex >= 0) activeMoves.splice(moveIndex, 1);
          notifyTransformMoved(item.element);
          if (layersOpen) extensions.layout.refresh(item.element);
        }
      }
      state.redo.push(entry);
      updateAttachButton();
      updateSelectionOutlines();
      if (entry.attached) warnUndoneOnPageOnly('The ' + entry.kind + ' request', entry);
      return true;
    }
    if (entry.isRuleEdit && entry.subs && entry.subs.length > 0) {
      var hadConvert = false;
      var ruleWasGone = false;
      for (var hc = 0; hc < entry.subs.length; hc++) {
        if (entry.subs[hc] && entry.subs[hc].type === 'convert') { hadConvert = true; break; }
      }
      if (state.editTarget) {
        state.editTarget.refused = null;
        clearRuleLosingBanner();
      }
      var againRule = !hadConvert ? redoRecordFor(entry) : null;
      state.undoing = true;
      try {
        for (var rei = entry.subs.length - 1; rei >= 0; rei--) {
          var rsub = entry.subs[rei];
          if (!rsub) continue;
          if (rsub.type === 'convert') {
            var cList = rsub.convertedEntries || [];
            for (var ci = 0; ci < cList.length; ci++) {
              var ce = cList[ci];
              if (ce.elementRef && ce.elementRef.isConnected) {
                if (ce.scope !== 'inline') setScopedValue(ce.elementRef, ce.scope, ce.property, ce.beforeInline);
                else if (ce.beforeInline) ce.elementRef.style.setProperty(ce.property, ce.beforeInline, ce.beforePrio || '');
                else clearInlineProperty(ce.elementRef, ce.property);
              }
              if (!entry.attached && ce.elementRef) {
                var cLedger = getLedger(ce.elementRef, false);
                if (cLedger && ce.ledgerSnap) {
                  restoreLedgerFor(cLedger, [ce.property], ce.scope, ce.ledgerSnap);
                }
              }
            }
            var gList = rsub.goneEntries || [];
            for (var gi = 0; gi < gList.length; gi++) {
              var ge = gList[gi];
              if (!entry.attached && ge.ledger && ge.ledgerSnap) {
                restoreLedgerFor(ge.ledger, [ge.property], ge.scope, ge.ledgerSnap);
                if (ge.ledger.changes.length === 0) {
                  delete ge.ledger.elementGone;
                  delete ge.ledger.goneElementDesc;
                }
              }
            }
          } else if (rsub.type === 'ruleEdit') {
            if (!hadConvert) {
              if (isRuleInDocument(rsub.rule)) {
                restoreRuleProps(rsub.rule, rsub.savedProps, rsub.property);
                discardEmptyTargetRule(rsub.rule);
              } else {
                ruleWasGone = true;
              }
            }
            if (!entry.attached || rsub.ruleMatchSnap.targeted) {
              for (var ridx = state.ruleEdits.length - 1; ridx >= 0; ridx--) {
                var reObj = state.ruleEdits[ridx];
                if (reObj && reObj.id === rsub.ruleEditId) {
                  if (reObj.steps && reObj.steps.length > 0) reObj.steps.pop();
                  if (!reObj.steps || reObj.steps.length === 0 || reObj.converted) {
                    state.ruleEdits.splice(ridx, 1);
                  } else {
                    reObj.current = rsub.before;
                    reObj.seenAt = rsub.prevSeenAt;
                    reObj.priority = rsub.beforePriority || '';
                  }
                  break;
                }
              }
            }
          } else if (rsub.type === 'change') {
            var chEl = rsub.elementRef;
            if (chEl && chEl.isConnected) {
              if (rsub.scope !== 'inline') setScopedValue(chEl, rsub.scope, rsub.property, rsub.before);
              else if (rsub.before) chEl.style.setProperty(rsub.property, rsub.before, rsub.beforePriority || '');
              else clearInlineProperty(chEl, rsub.property);
            }
            if (!entry.attached && chEl && rsub.ledgerSnap) {
              restoreLedgerFor(getLedger(chEl, true), [rsub.property], rsub.scope || 'inline', rsub.ledgerSnap);
            }
          }
        }
        if (scopeState(state.scope)) applyForcedState();
        if (againRule && !ruleWasGone && !hadConvert) {
          state.redo.push(againRule);
          if (state.redo.length > 200) state.redo.shift();
        }
        if (!hasUnattachedRuleEdits()) stopRuleEditRevalidation();
        syncPrimaryLedger();
        updateAttachButton();
        if (entry.property) refreshRowForProperty(entry.property);
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        updateSelectionOutlines();
        if (entry.attached) {
          if (ruleWasGone) {
            showNotice('warning', 'Stylesheet reloaded', 'the stylesheet was reloaded; the attachment still carries this change');
          } else {
            warnUndoneOnPageOnly((entry.selector ? entry.selector + ' ' : '') + entry.property, entry);
          }
        }
      } finally {
        state.undoing = false;
      }
      return true;
    }
    if (entry.narrowOnly) {
      var narrowEntry = state.narrowOnly && state.narrowOnly[entry.narrowKey];
      state.redo.push({
        kind: 'narrowOnly',
        narrowOnly: true,
        narrowKey: entry.narrowKey,
        elementRef: entry.elementRef,
        property: entry.property,
        scope: entry.scope,
        value: entry.newValue,
        seenAt: entry.seenAt
      });
      if (state.redo.length > 200) state.redo.shift();
      if (narrowEntry && !entry.attached) {
        var nKey = entry.property + '|' + entry.scope;
        for (var ni = narrowEntry.changes.length - 1; ni >= 0; ni--) {
          if (narrowEntry.changes[ni].property === entry.property && narrowEntry.changes[ni].scope === entry.scope) {
            if (!entry.prevHadChange) {
              narrowEntry.changes.splice(ni, 1);
              delete narrowEntry.originalValues[nKey];
            } else {
              narrowEntry.changes[ni].current = entry.prevCurrent;
              if (entry.prevSeenAt) narrowEntry.changes[ni].seenAt = entry.prevSeenAt;
            }
            break;
          }
        }
      }
      bumpFrameRevisionsForKey(entry.narrowKey, entry.property, entry.scope);
      updateAttachButton();
      return true;
    }
    if (entry.multi && entry.subs && entry.subs.length > 0) {
      var againMulti = redoRecordFor(entry);
      if (againMulti) { state.redo.push(againMulti); if (state.redo.length > 200) state.redo.shift(); }
      state.undoing = true;
      try {
        var anyLive = false;
        for (var mi = entry.subs.length - 1; mi >= 0; mi--) {
          var sub = entry.subs[mi];
          var sel = sub.elementRef;
          if (!sel || !sel.isConnected) continue;
          anyLive = true;
          var sLedger = getLedger(sel, true);
          if (entry.seenAt) bumpFrameRevisionsForElement(sel, sub.property, entry.scope);
          if (entry.resize && entry.queued) {
            var mrProps = Object.keys(sub.props || {});
            if (entry.scope && entry.scope !== 'inline') {
              for (var mrk = 0; mrk < mrProps.length; mrk++) {
                setScopedValue(sel, entry.scope, mrProps[mrk], sub.scopedPrev && sub.scopedPrev[mrProps[mrk]] ? sub.scopedPrev[mrProps[mrk]] : '');
              }
            } else {
              var trm = window.__devtool_transform;
              if (trm && typeof trm.restorePreview === 'function') trm.restorePreview(sel, sub.oid, sub.prevRule, sub.props);
            }
            if (!entry.attached && sub.ledger) {
              restoreLedgerFor(sLedger, mrProps, entry.scope || 'inline', sub.ledger);
            }
          } else if (entry.scope && entry.scope !== 'inline') {
            setScopedValue(sel, entry.scope, sub.property, sub.before);
            if (sub.prevShadowModel !== undefined) {
              setSavedShadowModel(sel, sub.property, entry.scope, sub.prevShadowModel);
            }
            if (!entry.attached && sub.ledgerSnap) {
              restoreLedgerFor(sLedger, [sub.property], entry.scope, sub.ledgerSnap);
            }
          } else {
            if (sub.before) sel.style.setProperty(sub.property, sub.before);
            else clearInlineProperty(sel, sub.property);
            restoreGridDeclarations(sel, sub.gridDeclarations);
            if (sub.prevShadowModel !== undefined) {
              setSavedShadowModel(sel, sub.property, 'inline', sub.prevShadowModel);
            }
            if (!entry.attached && sub.ledgerSnap) {
              restoreLedgerFor(sLedger, [sub.property], 'inline', sub.ledgerSnap);
            }
          }
          if (sub.replaced) sub.replaced.forEach(function(old) {
            if (entry.scope === 'inline') sel.style.setProperty(old.property, old.before);
            else setScopedValue(sel, entry.scope, old.property, old.before);
            if (!entry.attached) restoreLedgerFor(sLedger, [old.property], entry.scope, old.ledgerSnap);
            refreshRowForProperty(old.property);
          });
        }
        if (!anyLive) {
          state.undoing = false;
          return undo();
        }
        updateAttachButton();
        if (entry.resize) {
          refreshRowForProperty('width');
          refreshRowForProperty('height');
        } else if (entry.property) {
          refreshRowForProperty(entry.property);
          if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
          if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
          if (typeof state.activeGridRefresh === 'function') state.activeGridRefresh(entry.property);
        }
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        updateSelectionOutlines();
        if (entry.property && !entry.resize && (!entry.scope || entry.scope === 'inline')) {
          var primSub = entry.subs[0];
          dispatchDesignStateEdit(entry.property, (primSub && primSub.before) || '', entry.parentEditChild && primSub.elementRef);
        }
        if (state.selectedElement) notifyTransformMoved(state.selectedElement);
        if (entry.attached) {
          warnUndoneOnPageOnly(entry.resize
            ? ('The ' + (entry.kind === 'move' ? 'move' : 'resize'))
            : (entry.property + (entry.scope && entry.scope !== 'inline' ? ' (' + entry.scope + ')' : '')), entry);
        }
      } finally {
        state.undoing = false;
      }
      return true;
    }
    var el = entry.element;
    if (!el || !el.isConnected) return undo();
    // What to apply again on Ctrl+Shift+Z: the value the step set, read
    // before it is taken back. An attached step redoes as a new edit.
    var again = redoRecordFor(entry);
    if (again) { state.redo.push(again); if (state.redo.length > 200) state.redo.shift(); }
    state.undoing = true;
    try {
      if (entry.variable) {
        if (entry.prevInline) el.style.setProperty(entry.property, entry.prevInline);
        else el.style.removeProperty(entry.property);
        var vkey = entry.property + '|' + entry.scopeSelector;
        for (var vi = 0; vi < state.changes.length; vi++) {
          var vch = state.changes[vi];
          if (vch.property !== entry.property || vch.scope !== entry.scopeSelector) continue;
          if (state.originalValues[vkey] && (entry.prevInline || '') === state.originalValues[vkey].inline) {
            state.changes.splice(vi, 1);
            delete state.originalValues[vkey];
          } else {
            vch.current = entry.prevInline || getComputedStyle(el).getPropertyValue(entry.property).trim();
          }
          break;
        }
        updateAttachButton();
        for (var ss = 0; ss < state.sections.length; ss++) {
          if (typeof state.sections[ss].refreshRows === 'function') state.sections[ss].refreshRows();
        }
        if (entry.attached) warnUndoneOnPageOnly('The token ' + entry.property, entry);
        return true;
      }
      if (entry.resize && entry.queued) {
        // A queued resize or move: the page goes back (the scoped rule, or
        // the base preview); the queue goes back unless it was attached.
        var rprops = Object.keys(entry.props || {});
        if (entry.scope && entry.scope !== 'inline') {
          for (var rk = 0; rk < rprops.length; rk++) {
            setScopedValue(el, entry.scope, rprops[rk], entry.scopedPrev && entry.scopedPrev[rprops[rk]] ? entry.scopedPrev[rprops[rk]] : '');
          }
        } else {
          var trq = window.__devtool_transform;
          if (trq && typeof trq.restorePreview === 'function') trq.restorePreview(el, entry.oid, entry.prevRule, entry.props);
        }
        if (!entry.attached && el === state.selectedElement && entry.ledger) {
          restoreLedger(rprops, entry.scope || 'inline', entry.ledger);
          updateAttachButton();
        }
        refreshRowForProperty('width');
        refreshRowForProperty('height');
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        notifyTransformMoved(el);
        if (entry.props.transform && state.activeShadowRefresh) state.activeShadowRefresh('transform');
        if (entry.attached || el !== state.selectedElement) {
          warnUndoneOnPageOnly('The ' + (entry.kind === 'move' ? 'move' : 'resize') + (entry.scope && entry.scope !== 'inline' ? ' (' + entry.scope + ')' : ''), entry);
        }
        return true;
      }
      if (entry.resize) {
        var tr = window.__devtool_transform;
        if (tr && typeof tr.revert === 'function') tr.revert(el, entry.oid, entry.prevRule, entry.before, entry.props);
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        return true;
      }
      if (entry.scope) {
        setScopedValue(el, entry.scope, entry.property, entry.prevScoped);
        if (entry.prevShadowModel !== undefined) {
          setSavedShadowModel(el, entry.property, entry.scope, entry.prevShadowModel);
        }
        var scLedger = getLedger(el, false);
        if (scLedger) {
          var prevScopedHasOff = !!(entry.prevLayersOff && entry.prevLayersOff.length);
          var foundScoped = false;
          for (var si = 0; si < scLedger.changes.length; si++) {
            var sch = scLedger.changes[si];
            if (sch.property !== entry.property || sch.scope !== entry.scope) continue;
            foundScoped = true;
            if (!entry.prevScoped && !prevScopedHasOff) {
              scLedger.changes.splice(si, 1);
              delete scLedger.originalValues[entry.property + '|' + entry.scope];
            } else {
              sch.current = entry.prevScoped;
              if (entry.prevFontNote) sch.fontNote = entry.prevFontNote;
              else delete sch.fontNote;
              if (entry.prevTracksNote) sch.tracksNote = entry.prevTracksNote;
              else delete sch.tracksNote;
              if (prevScopedHasOff) sch.layersOff = cloneLayersOff(entry.prevLayersOff);
              else delete sch.layersOff;
            }
            break;
          }
          if (!foundScoped && !entry.attached && (entry.prevScoped || prevScopedHasOff)) {
            var sOrig = scLedger.originalValues[entry.property + '|' + entry.scope];
            if (sOrig) {
              var reScoped = {
                property: entry.property,
                scope: entry.scope,
                original: sOrig.value,
                current: entry.prevScoped || sOrig.value,
                token: tokenFor(el, entry.prevScoped || sOrig.value, entry.property),
                source: sOrig.source
              };
              if (entry.prevFontNote) reScoped.fontNote = entry.prevFontNote;
              if (entry.prevTracksNote) reScoped.tracksNote = entry.prevTracksNote;
              if (prevScopedHasOff) reScoped.layersOff = cloneLayersOff(entry.prevLayersOff);
              if (entry.prevSeenAt) reScoped.seenAt = entry.prevSeenAt;
              scLedger.changes.push(reScoped);
            }
          }
          if (el === state.selectedElement) {
            updateAttachButton();
            refreshRowForProperty(entry.property);
            if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
            if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
            if (typeof state.activeGridRefresh === 'function') state.activeGridRefresh(entry.property);
          } else {
            updateAttachButton();
          }
        }
        bumpFrameRevisionsForElement(el, entry.property, entry.scope);
        if (entry.attached || (el !== state.selectedElement && !state.applyingFrameOp)) warnUndoneOnPageOnly(entry.property + ' (' + entry.scope + ')', entry);
        return true;
      }
      if (entry.prevInline) el.style.setProperty(entry.property, entry.prevInline);
      else el.style.removeProperty(entry.property);
      if (entry.prevShadowModel !== undefined) {
        setSavedShadowModel(el, entry.property, 'inline', entry.prevShadowModel);
      }
      var inLedger = getLedger(el, false);
      if (inLedger) {
        var key = entry.property + '|inline';
        var orig = inLedger.originalValues[key];
        var prevHasOff = !!(entry.prevLayersOff && entry.prevLayersOff.length);
        var foundInline = false;
        for (var i = 0; i < inLedger.changes.length; i++) {
          var ch = inLedger.changes[i];
          if (ch.property !== entry.property || ch.scope !== 'inline') continue;
          foundInline = true;
          if (orig && (entry.prevInline || '') === orig.inline && !prevHasOff) {
            inLedger.changes.splice(i, 1);
            delete inLedger.originalValues[key];
          } else {
            ch.current = entry.prevInline || getComputedStyle(el).getPropertyValue(entry.property).trim();
            if (entry.prevFontNote) ch.fontNote = entry.prevFontNote;
            else delete ch.fontNote;
            if (entry.prevTracksNote) ch.tracksNote = entry.prevTracksNote;
            else delete ch.tracksNote;
            if (prevHasOff) ch.layersOff = cloneLayersOff(entry.prevLayersOff);
            else delete ch.layersOff;
          }
          break;
        }
        if (!foundInline && !entry.attached && orig && (prevHasOff || (entry.prevInline || '') !== orig.inline)) {
          var restoredVal = entry.prevInline || getComputedStyle(el).getPropertyValue(entry.property).trim();
          var reInline = {
            property: entry.property,
            scope: 'inline',
            original: orig.value,
            current: restoredVal,
            token: tokenFor(el, restoredVal, entry.property),
            source: orig.source
          };
          if (entry.prevFontNote) reInline.fontNote = entry.prevFontNote;
          if (entry.prevTracksNote) reInline.tracksNote = entry.prevTracksNote;
          if (prevHasOff) reInline.layersOff = cloneLayersOff(entry.prevLayersOff);
          if (entry.prevSeenAt) reInline.seenAt = entry.prevSeenAt;
          inLedger.changes.push(reInline);
        }
        if (el === state.selectedElement) {
          updateAttachButton();
          refreshRowForProperty(entry.property);
          if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
          if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
          if (typeof state.activeGridRefresh === 'function') state.activeGridRefresh(entry.property);
          if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
          dispatchDesignStateEdit(entry.property, entry.prevInline || '');
        } else {
          updateAttachButton();
        }
      }
      bumpFrameRevisionsForElement(el, entry.property, 'inline');
      if ((el !== state.selectedElement && !state.applyingFrameOp) || entry.attached) warnUndoneOnPageOnly(entry.property, entry);
    } finally {
      state.undoing = false;
    }
    return true;
  }

  // redoRecordFor reads what an undo step is about to take back.
  function redoRecordFor(entry) {
    if (entry.isRuleEdit && entry.subs && entry.subs.length > 0) {
      var ruleSub = null;
      for (var rsi = 0; rsi < entry.subs.length; rsi++) {
        if (entry.subs[rsi] && entry.subs[rsi].type === 'ruleEdit') { ruleSub = entry.subs[rsi]; break; }
      }
      if (!ruleSub) return null;
      return {
        kind: 'rule-edit', frameSession: entry.frameSession, seenAt: entry.seenAt,
        rule: ruleSub.rule,
        ruleMatchSnap: ruleSub.ruleMatchSnap,
        property: ruleSub.property,
        value: ruleSub.after,
        priority: ruleSub.afterPriority || '',
        overlapMode: ruleSub.overlapMode || ''
      };
    }
    if (entry.multi && entry.subs && entry.subs.length > 0) {
      if (entry.resize && entry.queued) {
        var rItems = [];
        for (var ri = 0; ri < entry.subs.length; ri++) {
          var rsub = entry.subs[ri];
          rItems.push({
            element: rsub.elementRef,
            oid: rsub.oid,
            props: rsub.props,
            before: rsub.before,
            prevRule: rsub.prevRule,
            scopedPrev: rsub.scopedPrev,
            tokens: rsub.tokens,
            fixedNotes: rsub.fixedNotes
          });
        }
        return {
          multi: true,
          kind: 'multi-resize',
          dragKind: entry.kind,
          scope: entry.scope || 'inline',
          element: entry.element,
          items: rItems
        };
      }
      var mSubs = [];
      var mScope = entry.scope || 'inline';
      for (var mi = 0; mi < entry.subs.length; mi++) {
        var msub = entry.subs[mi];
        var mel = msub.elementRef;
        var mVal = '';
        if (mel && mel.isConnected) {
          if (mScope !== 'inline') {
            var mOid = mel.getAttribute(SCOPE_OID_ATTR);
            var mRule = mOid && scopedRules[mOid] && scopedRules[mOid][mScope] ? scopedRules[mOid][mScope] : {};
            mVal = mRule[msub.property] || '';
          } else {
            mVal = mel.style.getPropertyValue(msub.property).trim() || msub.after || '';
          }
        }
        mSubs.push({
          elementRef: mel,
          property: msub.property,
          value: msub.tracksNote ? msub.after : mVal,
          tracksNote: msub.tracksNote,
          replace: msub.replaced && msub.replaced.map(function(old) { return old.property; }),
          shadowModel: mel ? getSavedShadowModel(mel, msub.property, mScope) : null
        });
      }
      return {
        multi: true,
        kind: mScope !== 'inline' ? 'multi-scoped' : 'multi-inline',
        seenAt: entry.seenAt,
        gridParent: entry.gridParent,
        parentEditChild: entry.parentEditChild,
        longhands: entry.longhands,
        property: entry.property,
        scope: mScope,
        element: entry.element,
        subs: mSubs
      };
    }
    var el = entry.element;
    if (entry.resize && entry.queued) {
      return { kind: 'resize', element: el, info: { element: el, oid: entry.oid, kind: entry.kind, props: entry.props,
        before: entry.before, prevRule: entry.prevRule, scope: entry.scope, scopedPrev: entry.scopedPrev, layersOff: entry.layersOff } };
    }
    if (entry.resize) return null; // a resize sent without Inspect is not Inspect's to redo
    if (entry.variable) {
      return { kind: 'variable', element: el, property: entry.property, scopeSelector: entry.scopeSelector,
        value: el.style.getPropertyValue(entry.property).trim() };
    }
    var curFontNote = '';
    var curTracksNote = '';
    // Redoing an enable must clear the previous step's disabled functions.
    var curLayersOff = /^(filter|backdrop-filter|transform|translate|rotate|scale)$/.test(entry.property) ? [] : null;
    var targetScope = entry.scope || 'inline';
    if (el === state.selectedElement) {
      for (var ci = 0; ci < state.changes.length; ci++) {
        if (state.changes[ci].property === entry.property && state.changes[ci].scope === targetScope) {
          curFontNote = state.changes[ci].fontNote || '';
          curTracksNote = state.changes[ci].tracksNote || '';
          if (state.changes[ci].layersOff && state.changes[ci].layersOff.length) {
            curLayersOff = cloneLayersOff(state.changes[ci].layersOff);
          }
          break;
        }
      }
    }
    var curShadowModel = getSavedShadowModel(el, entry.property, targetScope);
    if (entry.scope) {
      var oid = el.getAttribute(SCOPE_OID_ATTR);
      var rule = oid && scopedRules[oid] && scopedRules[oid][entry.scope] ? scopedRules[oid][entry.scope] : {};
      return { kind: 'scope', element: el, property: entry.property, scope: entry.scope, value: rule[entry.property] || '', fontNote: curFontNote, tracksNote: curTracksNote, layersOff: curLayersOff, shadowModel: curShadowModel };
    }
    return { kind: 'inline', element: el, property: entry.property, value: el.style.getPropertyValue(entry.property).trim(), fontNote: curFontNote, tracksNote: curTracksNote, layersOff: curLayersOff, shadowModel: curShadowModel };
  }

  // redo applies the last undone step again, through the same path as the
  // original edit, so the queue, the page and the next undo agree. A step
  // for an element that is no longer selected (or a scope no longer being
  // edited) cannot be applied the same way: it is dropped, and says so.
  function redo() {
    if (state.frameClient && state.frameClient.active) {
      return !!sendFrameBarrier('redo');
    }
    var r = state.redo.pop();
    if (!r) return false;
    if (r.keyframes) {
      if (!r.keyframes.restore(true)) { state.redo.push(r); return false; }
      state.history.push(r);
      updateAttachButton();
      return true;
    }
    if (r.requests) {
      if (r.kind === 'remove' && (!r.element.isConnected || !isInSelection(r.element))) {
        showNotice('warning', 'Nothing redone', 'Redo skipped: the selection has changed.');
        return true;
      }
      return queueRequests(r.requests, true);
    }
    if (r.kind === 'rule-edit') {
      var rWhy = '';
      if (ruleScope() !== r.ruleMatchSnap.scope) rWhy = 'Edit is set to ' + editScopeLabel() + ', not ' + (r.ruleMatchSnap.scope || 'the base style');
      else if (r.ruleMatchSnap.newRule && !isRuleInDocument(r.rule)) {
        r.ruleMatchSnap = selectorMatch(r.ruleMatchSnap.resolvedSelector, ruleScope());
        r.ruleMatchSnap.targeted = true;
      } else if (!isRuleInDocument(r.rule)) rWhy = 'the stylesheet rule is no longer in the page';
      if (rWhy) {
        showNotice('warning', 'Nothing redone', 'Redo skipped: ' + rWhy + '.');
        return true;
      }
      state.redoing = true;
      try {
        applyRuleEditCore(r.ruleMatchSnap, r.property, r.value, {
          frame: r.frameSession, seenAt: r.seenAt,
          targeted: r.ruleMatchSnap.targeted,
          priority: r.priority,
          overlapMode: r.overlapMode,
          confirmedUtility: true
        });
      } finally {
        state.redoing = false;
      }
      return true;
    }
    if (r.kind === 'narrowOnly') {
      state.redoing = true;
      try {
        applyMainFrameNarrowEdit(r.elementRef, {
          property: r.property,
          scope: r.scope,
          value: r.value,
          original: ''
        }, r.seenAt || 0);
        bumpFrameRevisionsForKey(r.narrowKey, r.property, r.scope);
      } finally {
        state.redoing = false;
      }
      return true;
    }
    if (r.multi) {
      var mWhy = '';
      var mScope = r.scope || 'inline';
      var mTargets = [];
      var mValues = [];
      if (r.kind === 'multi-resize') {
        for (var i0 = 0; i0 < r.items.length; i0++) {
          if (!r.items[i0].element || !r.items[i0].element.isConnected) { mWhy = 'an element has left the page'; break; }
          if (!isInSelection(r.items[i0].element)) { mWhy = 'the selection has changed'; break; }
        }
        if (!mWhy && mScope !== editScopeLabel()) mWhy = 'Edit is set to ' + editScopeLabel() + ', not ' + mScope;
      } else {
        for (var i1 = 0; i1 < r.subs.length; i1++) {
          var subEl = r.subs[i1].elementRef;
          if (!subEl || !subEl.isConnected) { mWhy = 'an element has left the page'; break; }
          var selected = r.parentEditChild
            ? state.selectedElement === r.parentEditChild && r.parentEditChild.parentElement === subEl
            : r.gridParent
            ? state.selectedElement === r.gridParent && subEl.parentElement === r.gridParent
            : isInSelection(subEl);
          if (!selected) { mWhy = 'the selection has changed'; break; }
          mTargets.push(subEl);
          mValues.push(r.subs[i1].value);
        }
        if (!mWhy && r.kind === 'multi-scoped' && editScopeLabel() !== mScope) mWhy = 'Edit is set to ' + editScopeLabel() + ', not ' + mScope;
        if (!mWhy && r.kind === 'multi-inline' && state.scope !== 'base') mWhy = 'Edit is set to ' + editScopeLabel() + ', not the base style';
      }
      if (mWhy) {
        showNotice('warning', 'Nothing redone', 'Redo skipped: ' + mWhy + '.');
        return true;
      }
      state.redoing = true;
      try {
        if (r.kind === 'multi-resize') {
          var rStore = window.__devtool_override_store;
          for (var i2 = 0; i2 < r.items.length; i2++) {
            var it = r.items[i2];
            if (mScope !== 'inline') {
              it.scopedPrev = scopeResize(it.element, it.props) || {};
            } else if (rStore && it.oid) {
              rStore.upsert(it.oid, it.props);
            }
          }
          queueMultiResize({ kind: r.dragKind, scope: mScope, items: r.items });
          if (state.selectedElement) notifyTransformMoved(state.selectedElement);
        } else {
          if (r.longhands) {
            var edits = r.subs.filter(function(sub) { return sub.elementRef === r.element; });
            commitExtensionProperties(r.property, edits);
            if (state.activeShadowRefresh) state.activeShadowRefresh(r.property);
            if (state.activeGradientRefresh) state.activeGradientRefresh(r.property);
          } else {
            applyMultiStyleEdit(mTargets, r.property, mValues, undefined, undefined,
              { commitStep: true, gridParent: r.gridParent, parentEditChild: r.parentEditChild, seenAt: r.seenAt });
            if (r.parentEditChild && state.activeShadowRefresh) state.activeShadowRefresh(r.property);
          }
          refreshRowForProperty(r.property);
          if (state.activeGridRefresh) state.activeGridRefresh(r.property);
        }
      } finally {
        state.redoing = false;
      }
      return true;
    }
    var el = r.element;
    var why = '';
    if (!el || !el.isConnected) why = 'the element has left the page';
    else if (r.kind !== 'variable' && el !== state.selectedElement) why = 'another element is selected now';
    else if (r.kind === 'scope' && editScopeLabel() !== r.scope) why = 'Edit is set to ' + editScopeLabel() + ', not ' + r.scope;
    else if (r.kind === 'inline' && state.scope !== 'base') why = 'Edit is set to ' + editScopeLabel() + ', not the base style';
    else if (r.kind === 'resize' && (r.info.scope || 'inline') !== editScopeLabel()) why = 'Edit is set to ' + editScopeLabel() + ', not ' + (r.info.scope || 'the base style');
    if (why) {
      var toast = window.__devtool_toast;
      var msg = 'Redo skipped: ' + why + '.';
      if (toast && typeof toast.show === 'function') toast.show({ type: 'warning', title: 'Nothing redone', message: msg });
      else console.warn('[StyleEditor] ' + msg);
      return true;
    }
    state.redoing = true;
    try {
      if (r.kind === 'inline') {
        var rOpts = { commitStep: true };
        if (r.fontNote) rOpts.fontNote = r.fontNote;
        if (r.tracksNote) rOpts.tracksNote = r.tracksNote;
        if (r.layersOff !== null && r.layersOff !== undefined) rOpts.layersOff = r.layersOff;
        if (r.shadowModel !== null && r.shadowModel !== undefined) rOpts.shadowModel = r.shadowModel;
        applyInlineStyleEdit(r.property, r.value, undefined, undefined, rOpts);
        refreshRowForProperty(r.property);
        if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(r.property);
        if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(r.property);
        if (typeof state.activeGridRefresh === 'function') state.activeGridRefresh(r.property);
      } else if (r.kind === 'scope') {
        var rsOpts = { commitStep: true };
        if (r.fontNote) rsOpts.fontNote = r.fontNote;
        if (r.tracksNote) rsOpts.tracksNote = r.tracksNote;
        if (r.layersOff !== null && r.layersOff !== undefined) rsOpts.layersOff = r.layersOff;
        if (r.shadowModel !== null && r.shadowModel !== undefined) rsOpts.shadowModel = r.shadowModel;
        applyScopedEdit(el, r.property, r.value, undefined, undefined, rsOpts);
        refreshRowForProperty(r.property);
        if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(r.property);
        if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(r.property);
        if (typeof state.activeGridRefresh === 'function') state.activeGridRefresh(r.property);
      } else if (r.kind === 'variable') {
        applyVariableEdit(r.property, r.value, el, r.scopeSelector);
        for (var ss = 0; ss < state.sections.length; ss++) {
          if (typeof state.sections[ss].refreshRows === 'function') state.sections[ss].refreshRows();
        }
      } else if (r.kind === 'resize') {
        var info = r.info;
        if (info.scope && info.scope !== 'inline') {
          info.scopedPrev = scopeResize(el, info.props) || {};
        } else {
          var store = window.__devtool_override_store;
          if (store && info.oid) store.upsert(info.oid, info.props);
        }
        queueResize(info);
        notifyTransformMoved(el);
      }
      if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
      bumpFrameRevisionsForElement(el, r.property, r.scope || 'inline');
    } finally {
      state.redoing = false;
    }
    return true;
  }

  // Ctrl/Cmd+Z while Inspect is open undoes the last style edit, unless the
  // focus is in a text field (that field's own undo runs).
  function onUndoKey(e) {
    if (!state.isOpen) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (!(e.key === 'z' || e.key === 'Z')) return;
    var path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    var t = path && path.length ? path[0] : e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    var type = t && t.type ? String(t.type).toLowerCase() : '';
    if (tag === 'textarea' || (t && t.isContentEditable) || (tag === 'input' && (type === 'text' || type === 'search' || type === 'number'))) return;
    if (e.shiftKey ? redo() : undo()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }
  document.addEventListener('keydown', onUndoKey, true);

  // Ctrl/Cmd+A while focus is in the panel (and not in a text field) opens
  // Select matching with everything ticked. In a text field it selects text as normal.
  function onSelectAllKey(e) {
    if (!state.isOpen || !state.panel || !state.selectedElement) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (!(e.key === 'a' || e.key === 'A')) return;
    var path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    var t = path && path.length ? path[0] : e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    var type = t && t.type ? String(t.type).toLowerCase() : '';
    if (tag === 'textarea' || (t && t.isContentEditable) ||
        (tag === 'input' && /^(text|search|number|email|url|tel|password|)$/.test(type))) {
      return;
    }
    var inPanel = (path && path.indexOf(state.panel) !== -1) ||
      (t && state.panel.contains && state.panel.contains(t));
    if (!inPanel) {
      var active = document.activeElement;
      try {
        var root = state.panel.getRootNode ? state.panel.getRootNode() : document;
        if (root && root.activeElement) active = root.activeElement;
      } catch (err) { /* ignore */ }
      inPanel = !!(active && (active === state.panel || (state.panel.contains && state.panel.contains(active))));
    }
    if (!inPanel) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openSelectMatchingChooser(true);
  }
  document.addEventListener('keydown', onSelectAllKey, true);

  // Alt+Shift+I toggles Inspect from the page (matched by key position, so
  // a Mac's Option character does not matter). A text field keeps the key.
  function onInspectKey(e) {
    if (!(e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyI')) return;
    var t = e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'textarea' || tag === 'input' || (t && t.isContentEditable)) return;
    e.preventDefault();
    e.stopPropagation();
    toggle();
  }
  window.addEventListener('keydown', onInspectKey, true);

  // Check whether an inline style property has been edited on any selected element.
  function isInlineStyleEdited(property) {
    return rowHasQueuedChange(property);
  }

  // Reset a single inline style edit across all selected elements: removes
  // the override and removes the entry from each element's ledger.
  function resetInlineStyleEdit(property) {
    if (state.frameClient && state.frameClient.active) {
      sendFrameBarrier('reset', { property: property });
      return;
    }
    var targets = activeSelection();
    if (targets.length === 0) return;
    if (!state.applyingFrameOp && targets.some(isElementLockedByFrame)) return;

    // In a state or width scope the row's reset undoes that scoped edit.
    var scope = editScopeLabel();
    for (var rei = state.ruleEdits.length - 1; rei >= 0; rei--) {
      var re = state.ruleEdits[rei];
      if (!re || re.attached || re.converted || re.property !== property || re.scope !== ruleScope()) continue;
      if (state.editTarget ? !targetsEdit(re) : !targets.some(function(el) { return matchesSelectorSafe(el, re.resolvedSelector); })) continue;
      if (isRuleInDocument(re.rule) && re.steps && re.steps.length > 0) {
        var firstProps = re.steps[0].props;
        if (re.shorthandOrigin && re.shorthandOrigin.shorthand) {
          var sharedShorthand = false;
          for (var oj = 0; oj < state.ruleEdits.length; oj++) {
            var other = state.ruleEdits[oj];
            if (!other || other === re || other.attached || other.converted) continue;
            if (other.rule === re.rule && other.shorthandOrigin && other.shorthandOrigin.shorthand === re.shorthandOrigin.shorthand) {
              sharedShorthand = true;
              break;
            }
          }
          if (!sharedShorthand) {
            restoreRuleProps(re.rule, re.shorthandOrigin.props, re.shorthandOrigin.shorthand);
          } else {
            restoreRuleProps(re.rule, firstProps, re.property);
            showNotice('info', 'Reset as longhand', re.property + ' was written back as a longhand because another edited property shares ' + re.shorthandOrigin.shorthand + '.');
          }
        } else {
          restoreRuleProps(re.rule, firstProps, re.property);
        }
      }
      for (var hi = state.history.length - 1; hi >= 0; hi--) {
        if (state.history[hi] && state.history[hi].isRuleEdit && state.history[hi].ruleEditId === re.id && !state.history[hi].attached) {
          state.history.splice(hi, 1);
        }
      }
      discardEmptyTargetRule(re.rule);
      state.ruleEdits.splice(rei, 1);
    }
    if (!hasUnattachedRuleEdits()) stopRuleEditRevalidation();
    if (scopeState(scope)) applyForcedState();
    if (state.editTarget) {
      state.editTarget.refused = null;
      clearRuleLosingBanner();
      updateAttachButton();
      updateSelectionOutlines();
      refreshRowForProperty(property);
      return;
    }
    for (var ti = 0; ti < targets.length; ti++) {
      var element = targets[ti];
      var ledger = getLedger(element, true);
      setSavedShadowModel(element, property, scope, null);
      if (scope !== 'inline') {
        var sorig = ledger.originalValues[property + '|' + scope];
        setScopedValue(element, scope, property, sorig && sorig.resize ? sorig.scopedPrev || '' : '');
        if (sorig && sorig.resize) dropQueuedResizeHistory(element, property, scope);
        notifyTransformMoved(element);
        delete ledger.originalValues[property + '|' + scope];
        for (var si = ledger.changes.length - 1; si >= 0; si--) {
          if (ledger.changes[si].property === property && ledger.changes[si].scope === scope) { ledger.changes.splice(si, 1); break; }
        }
        continue;
      }

      var key = property + '|inline';
      var orig = ledger.originalValues[key];
      if (orig && orig.resize) {
        var trr = window.__devtool_transform;
        var one = {}; one[property] = 1;
        var pr = {}; if (orig.prevRuleValue) pr[property] = orig.prevRuleValue;
        if (trr && typeof trr.restorePreview === 'function') trr.restorePreview(element, orig.oid, pr, one);
        delete ledger.originalValues[key];
        for (var ri2 = ledger.changes.length - 1; ri2 >= 0; ri2--) {
          if (ledger.changes[ri2].property === property && ledger.changes[ri2].scope === 'inline') { ledger.changes.splice(ri2, 1); break; }
        }
        dropQueuedResizeHistory(element, property, 'inline');
        notifyTransformMoved(element);
        continue;
      }
      var rec = writtenRecord(element, property);
      if (orig) {
        delete ledger.originalValues[key];
      }

      var hadInline = orig ? orig.inline : (rec ? rec.origInline : null);
      if (hadInline !== null) {
        if (hadInline) element.style.setProperty(property, hadInline);
        else clearInlineProperty(element, property);
        if (orig) restoreGridDeclarations(element, orig.gridDeclarations);
      }

      for (var i = ledger.changes.length - 1; i >= 0; i--) {
        if (ledger.changes[i].property === property && ledger.changes[i].scope === 'inline') {
          ledger.changes.splice(i, 1);
          break;
        }
      }
    }

    updateAttachButton();
    for (var bri = 0; bri < targets.length; bri++) {
      bumpFrameRevisionsForElement(targets[bri], property, scope);
    }
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }
    updateSelectionOutlines();
  }

  // Count inline style edits for a given category.
  function countCategoryChanges(entries) {
    var count = 0;
    for (var i = 0; i < entries.length; i++) {
      if (isInlineStyleEdited(entries[i].property)) {
        count++;
      }
    }
    return count;
  }

  // Keep labels to about 20 characters. Keep the edge or
  // corner visible even when the rest of a longhand needs shortening.
  var propertyLabels = {
    'grid-template-columns': 'template columns',
    'grid-template-rows': 'template rows',
    'grid-template-areas': 'template areas'
  };
  ['top-left', 'top-right', 'bottom-left', 'bottom-right'].forEach(function(corner) {
    propertyLabels['border-' + corner + '-radius'] = 'radius ' + corner;
  });
  ['block-start', 'block-end', 'inline-start', 'inline-end', 'top', 'right', 'bottom', 'left'].forEach(function(edge) {
    ['padding', 'margin', 'inset', 'scroll-padding', 'scroll-margin'].forEach(function(prop) {
      if (edge.indexOf('-') >= 0 || prop.indexOf('scroll-') === 0) {
        propertyLabels[prop + '-' + edge] = prop.replace('scroll-padding', 's-pad').replace('scroll-margin', 's-margin') + ' ' + edge;
      }
    });
  });

  function propertyLabel(prop) {
    if (Object.prototype.hasOwnProperty.call(propertyLabels, prop)) return propertyLabels[prop];
    if (prop.length <= 20) return prop;
    var tail = prop.slice(prop.lastIndexOf('-'));
    var start = prop.lastIndexOf('-', prop.length - tail.length - 1);
    if (start > 0 && prop.length - start <= 12) tail = prop.slice(start);
    if (tail.length > 16 || tail.length < 2) return prop.slice(0, 9) + '…' + prop.slice(-10);
    return prop.slice(0, 18 - tail.length).replace(/-$/, '') + '-…' + tail;
  }

  function contextualProperty(prop, cs) {
    if (/^(top|right|bottom|left)$/.test(prop)) return !!cs.position && cs.position !== 'static';
    if (/^flex-/.test(prop)) return /flex$/.test(cs.display);
    if (/^grid-/.test(prop)) return /grid$/.test(cs.display);
    return /^(gap|row-gap|column-gap|justify-|align-|place-)/.test(prop) && /(flex|grid)$/.test(cs.display);
  }

  function preferredSections(element, entries) {
    var cs = rowStyle(element);
    var text = !/(grid|flex)$/.test(cs.display) &&
      (/^inline/.test(cs.display) || /^(H[1-6]|P|SPAN|LABEL|A|STRONG|EM|LI)$/.test(element.tagName));
    var second = 'Spacing';
    if (!entries.some(function(e) { return e.category === 'Spacing' && !e.isDefault; })) {
      entries.some(function(e) {
        if (e.isDefault || !e.value || e.value === 'none') return false;
        if (e.property === 'background-image') second = 'Background';
        else if (/^(box-shadow|filter|transform|animation)/.test(e.property)) second = 'Effects';
        return second !== 'Spacing';
      });
    }
    return [text ? 'Typography' : 'Layout', second];
  }

  // Move the live rows into CHANGED while it is open. Each property keeps
  // one control, one editor anchor and one reset action across both views.
  function disclosure(sections) {
    var strip = createSection('CHANGED', 0, 0);
    strip.dataset.changedStrip = '';
    strip.firstChild.style.background = TOKENS.colors.accentBg || TOKENS.colors.surfaceAlt;
    strip.firstChild.onmouseleave = function() {
      strip.firstChild.style.background = TOKENS.colors.accentBg || TOKENS.colors.surfaceAlt;
    };
    strip.setExpanded(false);
    var changed = [], wasGrid;
    var moves = document.createElement('div');
    strip.contentEl.appendChild(moves);
    function renderMoves() {
      moves.textContent = '';
      var count = 0;
      state.ledgers.forEach(function(ledger) {
        ledger.requests.forEach(function(change) {
          if (change.kind !== 'move') return;
          count++;
          var row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 0;overflow-wrap:anywhere';
          row.textContent = change.moveLabel;
          var button = document.createElement('button');
          button.type = 'button';
          button.dataset.undoMove = '';
          button.textContent = 'Undo';
          button.setAttribute('aria-label', 'Undo move: ' + change.moveLabel);
          button.style.cssText = 'margin-left:auto;min-height:24px;cursor:pointer';
          button.onclick = function() { resetMove(ledger, change); };
          row.appendChild(button);
          moves.appendChild(row);
        });
      });
      return count;
    }
    var reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = 'Reset';
    reset.style.cssText = 'min-height:24px;background:none;color:inherit;border:none;cursor:pointer';
    reset.onclick = function(e) {
      e.stopPropagation();
      changed.slice().forEach(function(ctrl) { ctrl.resetBtn.click(); });
    };
    strip.firstChild.appendChild(reset);
    var widths = ui.caption('');
    widths.dataset.changedWidths = '';
    strip.firstChild.insertBefore(widths, reset);
    var search = document.createElement('input');
    search.type = 'search';
    search.placeholder = 'Find a property';
    search.setAttribute('aria-label', search.placeholder);
    search.style.cssText = 'display:block;box-sizing:border-box;margin:6px 12px;width:calc(100% - 24px);height:28px;padding:0 8px;border:1px solid #79889c;border-radius:6px;font:12px system-ui;color:' + TOKENS.colors.text + ';background:' + TOKENS.colors.surface;
    function refresh() {
      if (!state.selectedElement) return;
      var cs = rowStyle(visualTarget(state.selectedElement));
      var grid = /grid$/.test(cs.display);
      if (wasGrid !== undefined && wasGrid !== grid) refreshRowForProperty('grid-template-areas');
      wasGrid = grid;
      var query = search.value.trim().toLowerCase();
      var expanded = strip.contentEl.style.display !== 'none';
      changed = [];
      sections.forEach(function(section) {
        section.disclose(cs, query, changed, expanded && !query ? strip.contentEl : null);
      });
      var labels = [];
      function add(ch) { if (ch.widths && labels.indexOf(ch.widths) < 0) labels.push(ch.widths); }
      allLedgersWithChanges().concat(narrowOnlyWithChanges()).forEach(function(l) { l.changes.forEach(add); });
      pendingRuleEdits().forEach(add);
      if (state.frameClient) state.frameClient.syncedChanges.forEach(add);
      widths.textContent = labels.join(' · ');
      var total = changed.length + renderMoves() || labels.length;
      reset.hidden = !changed.length;
      strip.style.display = total && !query ? 'block' : 'none';
      strip.updateCount(total);
    }
    search.oninput = refresh;
    strip.firstChild.addEventListener('click', function() {
      refresh();
      if (strip.contentEl.style.display !== 'none') {
        changed.forEach(function(ctrl) { refreshRowForProperty(ctrl.property); });
      }
    });
    strip.refreshDisclosure = refresh;
    refresh();
    return [strip, search];
  }

  function renderComputedStylesSections(styles) {
    if (!styles || styles.length === 0) return [];

    var preferred = preferredSections(state.selectedElement, styles);
    var importantProps = scanImportantProperties(state.selectedElement);

    // Group styles by category for section rendering
    var byCategory = {};
    for (var i = 0; i < styles.length; i++) {
      var s = styles[i];
      if (!byCategory[s.category]) {
        byCategory[s.category] = [];
      }
      byCategory[s.category].push(s);
    }

    var sections = [];
    for (var ci = 0; ci < CATEGORY_ORDER.length; ci++) {
      (function(cat) {
        var entries = byCategory[cat];
        if (!entries || entries.length === 0) return;

        var labelCounts = Object.create(null);
        entries.forEach(function(entry) {
          var label = propertyLabel(entry.property);
          labelCounts[label] = (labelCounts[label] || 0) + 1;
        });
        var section = createSection(cat, entries.length, 0);
        section.setExpanded(preferred.indexOf(cat) >= 0);

        // Track rows and controls for refresh
        var rowControls = [];
        var showingAll = false;

        // Build a property row with blue dot, name, control, and optional !important icon.
        function buildPropertyRow(entry) {
          var row = document.createElement('div');
          // Tag the row + control container with the property name so the
          // shared design-state listener can address them by attribute
          // selector (refreshRowForProperty) without relying on inline
          // style-string matching, which is brittle across re-renders.
          row.dataset.propertyRow = entry.property;
          row.style.cssText = [
            'display: flex',
            'align-items: center',
            'gap: 6px',
            'padding: 3px 0',
            'font-size: 12px',
            'line-height: 1.4',
            'min-width: 0',
            'max-width: 100%',
            'box-sizing: border-box'
          ].filter(Boolean).join(';');

          row.addEventListener('mouseenter', function() {
            row.setAttribute('data-row-hovered', '1');
            syncRowSliderVisibility(row);
          });
          row.addEventListener('mouseleave', function() {
            row.removeAttribute('data-row-hovered');
            syncRowSliderVisibility(row);
          });
          row.addEventListener('focusin', function() {
            row.setAttribute('data-row-focused', '1');
            syncRowSliderVisibility(row);
          });
          row.addEventListener('focusout', function(e) {
            if (e && e.relatedTarget && row.contains(e.relatedTarget)) return;
            row.removeAttribute('data-row-focused');
            syncRowSliderVisibility(row);
          });

          // Blue dot indicator (hidden by default)
          var dot = document.createElement('span');
          dot.style.cssText = [
            'width: 6px',
            'height: 6px',
            'border-radius: 50%',
            'background: ' + TOKENS.colors.primary,
            'flex-shrink: 0',
            'display: ' + (isInlineStyleEdited(entry.property) ? 'inline-block' : 'none')
          ].join(';');
          row.appendChild(dot);

          // Property name
          var nameEl = document.createElement('span');
          nameEl.style.cssText = [
            'font: 500 12px system-ui, sans-serif',
            'color: ' + (entry.isDefault ? TOKENS.colors.textMuted : TOKENS.colors.text),
            'overflow-wrap: anywhere',
            'flex: 0 1 min(108px, 30%)'
          ].join(';');
          var label = propertyLabel(entry.property);
          nameEl.textContent = labelCounts[label] > 1 ? entry.property : label;
          nameEl.setAttribute('data-property-label', '');
          nameEl.setAttribute('aria-label', entry.property);
          nameEl.title = entry.property;
          row.appendChild(nameEl);

          var multiInfo = inspectMultiProperty(entry.property);
          if (multiInfo.mixed) {
            row.setAttribute('data-mixed', '1');
          }

          // WYSIWYG scrubber: for numeric rows, turn the property-name label
          // into a drag/wheel handle so users can adjust the value without
          // typing. Detection mirrors detectControlType so we only attach
          // the affordance to rows that have a meaningful numeric value.
          // Commit flows through applyInlineStyleEdit (the same write path
          // the per-row controls use), so the design-state event dispatches
          // and the mini palette mirrors the change in real time.
          var scrubDetected = detectControlType(entry.property, entry.value);
          var isMultiNumeric = false;
          if (scrubDetected.type !== 'numeric' && !STRUCTURED_PROPERTIES[entry.property] && state.selection.length > 1) {
            for (var mni = 0; mni < multiInfo.values.length; mni++) {
              if (parseNumericUnit(multiInfo.values[mni])) { isMultiNumeric = true; break; }
            }
          }
          if ((scrubDetected.type === 'numeric' && typeof scrubDetected.config.value === 'number') || isMultiNumeric) {
            // Step heuristic: opacity / line-height want 0.01 per pixel of
            // drag for fine-grained control; integer-valued properties get
            // 1 per pixel which feels natural for px / % / rem ranges
            // typical of the panel.
            var scrubStep = (scrubDetected.config && scrubDetected.config.range && scrubDetected.config.range.step < 1) ? 0.01 : 1;
            var multiScrubCtx = null, ruleScrub;
            attachScrubber(nameEl, {
              onBeforeStart: function() {
                multiScrubCtx = null;
                ruleScrub = state.editTarget ? { gesture: {} } : null;
                if (state.editTarget || (state.frameClient && state.frameClient.selector) || state.selection.length <= 1) return true;
                var sel = state.selection.slice();
                var nums = [];
                var commonU = null;
                for (var si = 0; si < sel.length; si++) {
                  var p = parseNumericUnit(readElementPropertyForMulti(sel[si], entry.property));
                  if (!p) {
                    showNotice('warning', 'Cannot scrub mixed units', 'Mixed units; type a value to set all');
                    return false;
                  }
                  if (commonU === null) commonU = p.unit;
                  else if (p.unit !== commonU) {
                    showNotice('warning', 'Cannot scrub mixed units', 'Mixed units; type a value to set all');
                    return false;
                  }
                  nums.push(p.num);
                }
                multiScrubCtx = { elements: sel, startNums: nums, unit: commonU || '', started: false };
                return true;
              },
              readValue: function() {
                // Read from the live element rather than the cached entry
                // value so the scrubber composes with mid-session edits
                // (palette changes, undo, the per-row reset button).
                if (!state.selectedElement) return entry.value;
                return readElementPropertyForMulti(state.selectedElement, entry.property);
              },
              onScrub: function(newValue, delta) {
                if (state.frameClient) {
                  var draft = multiScrubCtx ? multiScrubCtx.startNums.map(function(start) {
                    return String(Math.round((start + delta) * 100) / 100) + multiScrubCtx.unit;
                  }) : [newValue];
                  previewFrameGesture(entry.property, draft);
                  return;
                }
                if (multiScrubCtx && multiScrubCtx.elements.length > 1) {
                  var vals = [];
                  for (var i = 0; i < multiScrubCtx.elements.length; i++) {
                    var n = Math.round((multiScrubCtx.startNums[i] + (delta || 0)) * 100) / 100;
                    vals.push(multiScrubCtx.unit ? (n + multiScrubCtx.unit) : String(n));
                  }
                  applyMultiStyleEdit(multiScrubCtx.elements, entry.property, vals, undefined, undefined,
                    multiScrubCtx.started ? { coalesceWithTop: true } : { commitStep: true });
                  multiScrubCtx.started = true;
                } else {
                  applyInlineStyleEdit(entry.property, newValue, undefined, undefined, ruleScrub);
                }
                dot.style.display = 'inline-block';
                resetBtn.style.display = 'inline-block';
                section.updateChanged(countCategoryChanges(entries));
                // Reflect the new value in the per-row control without a
                // full row rebuild — keeps the scrub feel snappy.
                refreshRowForProperty(entry.property);
              },
              onCommit: function(newValue, delta) {
                if (state.frameClient) {
                  restoreFrameGesture();
                  if (!delta) return;
                }
                if (multiScrubCtx && multiScrubCtx.elements.length > 1) {
                  var vals = [];
                  for (var i = 0; i < multiScrubCtx.elements.length; i++) {
                    var n = Math.round((multiScrubCtx.startNums[i] + (delta || 0)) * 100) / 100;
                    vals.push(multiScrubCtx.unit ? (n + multiScrubCtx.unit) : String(n));
                  }
                  applyMultiStyleEdit(multiScrubCtx.elements, entry.property, vals, undefined, undefined,
                    multiScrubCtx.started ? { coalesceWithTop: true } : { commitStep: true });
                  multiScrubCtx = null;
                } else {
                  applyInlineStyleEdit(entry.property, newValue, undefined, undefined, ruleScrub);
                }
                refreshRowForProperty(entry.property);
              },
              onRevert: function(originalValue) {
                if (state.frameClient) {
                  restoreFrameGesture();
                  multiScrubCtx = null;
                  refreshRowForProperty(entry.property);
                  return;
                }
                if (multiScrubCtx && multiScrubCtx.elements.length > 1) {
                  var vals = [];
                  for (var i = 0; i < multiScrubCtx.elements.length; i++) {
                    var n = Math.round(multiScrubCtx.startNums[i] * 100) / 100;
                    vals.push(multiScrubCtx.unit ? (n + multiScrubCtx.unit) : String(n));
                  }
                  applyMultiStyleEdit(multiScrubCtx.elements, entry.property, vals, undefined, undefined, { coalesceWithTop: true });
                  multiScrubCtx = null;
                } else {
                  if (ruleScrub) {
                    var top = state.history[state.history.length - 1];
                    if (top && top.gesture === ruleScrub.gesture) undo();
                  } else applyInlineStyleEdit(entry.property, originalValue);
                }
                refreshRowForProperty(entry.property);
              },
              step: scrubStep
            });
            // Tooltip hint so the affordance is discoverable on hover; the
            // full property name leads, since a long name is cut with an
            // ellipsis in the row.
            nameEl.title = entry.property + ': drag to change, or Alt+wheel (Shift = ×10, Esc = revert)';
          }

          // Warning icon for !important properties
          if (importantProps[entry.property]) {
            var warnIcon = document.createElement('button');
            warnIcon.type = 'button';
            warnIcon.style.cssText = [
              'flex-shrink: 0',
              'font-size: 13px',
              'line-height: 1',
              'cursor: help',
              'background: none',
              'color: inherit',
              'border: none',
              'padding: 0'
            ].join(';');
            warnIcon.textContent = '\u26A0';
            warnIcon.title = entry.property + ' has !important in stylesheet';
            warnIcon.setAttribute('aria-label', warnIcon.title);
            warnIcon.onclick = function(e) {
              e.stopPropagation();
              showNotice('warning', 'Stylesheet priority', this.title);
            };
            row.appendChild(warnIcon);
          }

          // Value control
          var controlContainer = document.createElement('div');
          controlContainer.dataset.propertyControl = entry.property;
          controlContainer.style.cssText = [
            'flex: 1',
            'min-width: 0',
            'overflow: hidden'
          ].join(';');

          var resetBtn = document.createElement('button');
          resetBtn.setAttribute('data-row-aux', '1');
          resetBtn.style.cssText = [
            'background: none',
            'border: none',
            'color: ' + TOKENS.colors.textMuted,
            'cursor: pointer',
            'padding: 0 2px',
            'font-size: 14px',
            'line-height: 1',
            'flex-shrink: 0',
            'display: ' + (isInlineStyleEdited(entry.property) ? 'inline-block' : 'none'),
            'opacity: 1'
          ].join(';');
          resetBtn.innerHTML = '&#x21ba;';
          resetBtn.title = 'Reset to original';

          var control = renderControlForRow(entry.property, entry.value, function(newValue, opts) {
            applyInlineStyleEdit(entry.property, newValue, undefined, undefined, opts);
            dot.style.display = 'inline-block';
            resetBtn.style.display = 'inline-block';
            section.updateChanged(countCategoryChanges(entries));
            if (state.selection.length > 1) refreshRowForProperty(entry.property);
            else populateRuleEditSlot(ruleEditSlot, entry.property);
          }, multiInfo);
          controlContainer.appendChild(control);
          row.appendChild(controlContainer);

          var ruleEditSlot = renderRuleEditSlot(entry.property);
          row.appendChild(cascadeButton(entry.property, ruleEditSlot));

          // Line-break helper so aux items (token menu + reset) wrap to line 2
          // when the panel is in narrow layout (< 400px).
          var rowBreak = document.createElement('span');
          rowBreak.setAttribute('data-row-break', '1');
          rowBreak.setAttribute('aria-hidden', 'true');
          row.appendChild(rowBreak);

          // A token menu: the page's design tokens that fit this property.
          var tokSel = tokenSelect(entry.property, function(v) {
            applyInlineStyleEdit(entry.property, v);
            refreshRowForProperty(entry.property);
            dot.style.display = 'inline-block';
            resetBtn.style.display = 'inline-block';
            section.updateChanged(countCategoryChanges(entries));
          });
          if (tokSel) row.appendChild(tokSel);

          row.appendChild(ruleEditSlot);

          resetBtn.addEventListener('click', function(e) {
            e.stopPropagation();
            resetInlineStyleEdit(entry.property);
            populateRuleEditSlot(ruleEditSlot, entry.property);
            dot.style.display = 'none';
            resetBtn.style.display = 'none';
            // Replace control with fresh one showing restored value
            var liveValue = rowStyle(state.selectedElement).getPropertyValue(entry.property);
            var nextMulti = inspectMultiProperty(entry.property);
            if (nextMulti.mixed) row.setAttribute('data-mixed', '1');
            else row.removeAttribute('data-mixed');
            controlContainer.innerHTML = '';
            var freshControl = renderControlForRow(entry.property, liveValue, function(newValue, opts) {
              applyInlineStyleEdit(entry.property, newValue, undefined, undefined, opts);
              dot.style.display = 'inline-block';
              resetBtn.style.display = 'inline-block';
              section.updateChanged(countCategoryChanges(entries));
              if (state.selection.length > 1) refreshRowForProperty(entry.property);
              else populateRuleEditSlot(ruleEditSlot, entry.property);
            }, nextMulti);
            controlContainer.appendChild(freshControl);
            syncRowSliderVisibility(row);
            section.updateChanged(countCategoryChanges(entries));
          });
          row.appendChild(resetBtn);

          showRowSource(row);
          return { entry: entry, row: row, dot: dot, resetBtn: resetBtn, controlContainer: controlContainer,
            ruleEditSlot: ruleEditSlot, property: entry.property };
        }

        var visible = document.createElement('div');
        var defaults = document.createElement('div');
        defaults.dataset.defaults = '';
        var divider = document.createElement('div');
        divider.textContent = 'Defaults';
        divider.style.cssText = 'font-size:11px;padding:6px 0;border-top:1px solid ' + TOKENS.colors.border;
        defaults.appendChild(divider);
        var toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.dataset.showDefaults = '';
        toggle.style.cssText = 'background:none;width:100%;height:28px;border:1px dashed #79889c;border-radius:6px;font:12px system-ui;cursor:pointer;color:' + TOKENS.colors.textMuted;
        section.contentEl.appendChild(visible);
        section.contentEl.appendChild(defaults);
        section.contentEl.appendChild(toggle);
        var groups = Object.create(null), list = [];
        entries.forEach(function(entry) {
          var key = entry.group || entry.property;
          var group = groups[key];
          if (!group) {
            group = groups[key] = { key: key, el: document.createElement('div'), controls: [], open: false };
            list.push(group);
          }
          var ctrl = buildPropertyRow(entry);
          rowControls.push(ctrl);
          ctrl.home = document.createElement('div');
          ctrl.home.appendChild(ctrl.row);
          group.el.appendChild(ctrl.home);
          group.controls.push(ctrl);
        });
        var lastQuery = '', previousExpanded, previousCount = 0;
        function refresh() { state.panel.querySelector('[data-changed-strip]').refreshDisclosure(); }
        list.forEach(function(group) {
          if (!SIDE_GROUPS[group.key]) return;
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.sides = group.key;
          btn.style.cssText = 'float:right;position:relative;margin:3px 0 0 4px;height:28px;min-width:28px;border:1px solid #79889c;border-radius:6px;cursor:pointer;background:' + TOKENS.colors.surfaceAlt + ';color:' + TOKENS.colors.text;
          group.el.style.overflow = 'hidden';
          group.el.insertBefore(btn, group.el.firstChild);
          group.button = btn;
          btn.onclick = function() {
            group.open = !group.open;
            group.controls.forEach(function(ctrl) {
              if (!!ctrl.entry.group === group.open) refreshRowForProperty(ctrl.property);
            });
            refresh();
          };
        });
        toggle.onclick = function() { showingAll = !showingAll; refresh(); };
        defaults.__devtoolReveal = function() { if (!showingAll) toggle.click(); };
        section.disclose = function(cs, query, changed, destination) {
          var count = 0, set = 0, folded = 0, matches = 0;
          if (query && !lastQuery) previousExpanded = section.contentEl.style.display !== 'none';
          list.forEach(function(group) {
            var authored = false, modified = false, match = false, sideMatch = false;
            group.controls.forEach(function(ctrl) {
              var edited = isInlineStyleEdited(ctrl.property);
              if (edited) { changed.push(ctrl); count++; modified = true; }
              ctrl.dot.style.display = ctrl.resetBtn.style.display = edited ? 'inline-block' : 'none';
              var parent = edited && destination ? destination : ctrl.home;
              if (ctrl.row.parentNode !== parent) parent.appendChild(ctrl.row);
              if (!ctrl.entry.isDefault || (!edited && !isPseudoElement(state.scope) && state.selectedElement.style.getPropertyValue(ctrl.property))) authored = true;
              if (ctrl.property.indexOf(query) !== -1) {
                match = true;
                if (ctrl.entry.group) sideMatch = true;
              }
            });
            if (authored || modified) set++;
            var primary = authored || modified || contextualProperty(group.key, cs);
            var holder = primary ? visible : defaults;
            if (group.el.parentNode !== holder) holder.appendChild(group.el);
            if (!primary) folded++;
            if (match) matches++;
            group.el.hidden = !match;
            if (!group.button) return;
            // A group edited through CHANGED must not also show its
            // opposite representation in the original section.
            if (destination && modified) {
              group.el.hidden = true;
              return;
            }
            var sides = group.open || (!!query && sideMatch && group.key.indexOf(query) === -1);
            group.button.textContent = sides ? 'All sides' : 'Sides';
            group.button.setAttribute('aria-expanded', String(sides));
            group.controls.forEach(function(ctrl) {
              ctrl.home.style.display = !!ctrl.entry.group === sides ? 'block' : 'none';
              ctrl.home.__devtoolReveal = function() { if (!!ctrl.entry.group !== group.open) group.button.click(); };
            });
          });
          if (query) section.setExpanded(true);
          else if (lastQuery) section.setExpanded(previousExpanded);
          else if (count > previousCount) section.setExpanded(true);
          section.hidden = !matches;
          previousCount = count;
          lastQuery = query;
          section.updateCount(set + '/' + list.length);
          section.updateChanged(count);
          defaults.style.display = showingAll || query ? 'block' : 'none';
          divider.hidden = !!query;
          toggle.hidden = !!query || !folded;
          toggle.textContent = showingAll ? 'Hide defaults' : 'Show ' + folded + ' default properties';
          toggle.setAttribute('aria-expanded', String(showingAll));
        };

        // Expose a refresh method for rows (used by Reset All)
        section.refreshRows = function() {
          for (var ri = 0; ri < rowControls.length; ri++) {
            var ctrl = rowControls[ri];
            var edited = isInlineStyleEdited(ctrl.property);
            ctrl.dot.style.display = edited ? 'inline-block' : 'none';
            ctrl.resetBtn.style.display = edited ? 'inline-block' : 'none';
            if (ctrl.ruleEditSlot) populateRuleEditSlot(ctrl.ruleEditSlot, ctrl.property);
            if (!edited && state.selectedElement) {
              // Re-render control with restored computed value
              var liveValue = rowStyle(state.selectedElement).getPropertyValue(ctrl.property);
              var mInfo = inspectMultiProperty(ctrl.property);
              if (mInfo.mixed) ctrl.row.setAttribute('data-mixed', '1');
              else ctrl.row.removeAttribute('data-mixed');
              ctrl.controlContainer.innerHTML = '';
              var freshControl = renderControlForRow(ctrl.property, liveValue, (function(prop, dot, resetBtn) {
                return function(newValue, opts) {
                  applyInlineStyleEdit(prop, newValue, undefined, undefined, opts);
                  dot.style.display = 'inline-block';
                  resetBtn.style.display = 'inline-block';
                  section.updateChanged(countCategoryChanges(entries));
                  if (state.selection.length > 1) refreshRowForProperty(prop);
                };
              })(ctrl.property, ctrl.dot, ctrl.resetBtn), mInfo);
              ctrl.controlContainer.appendChild(freshControl);
            }
          }
          section.updateChanged(countCategoryChanges(entries));
        };

        sections.push(section);
      })(CATEGORY_ORDER[ci]);
    }

    return sections;
  }

  // ── Reusable Value Controls ──────────────────────────────────────────

  // Named CSS color keywords mapped to hex values.
  // Covers the CSS Color Level 4 named color set.
  var NAMED_COLORS = {
    aliceblue:'#f0f8ff',antiquewhite:'#faebd7',aqua:'#00ffff',aquamarine:'#7fffd4',
    azure:'#f0ffff',beige:'#f5f5dc',bisque:'#ffe4c4',black:'#000000',
    blanchedalmond:'#ffebcd',blue:'#0000ff',blueviolet:'#8a2be2',brown:'#a52a2a',
    burlywood:'#deb887',cadetblue:'#5f9ea0',chartreuse:'#7fff00',chocolate:'#d2691e',
    coral:'#ff7f50',cornflowerblue:'#6495ed',cornsilk:'#fff8dc',crimson:'#dc143c',
    cyan:'#00ffff',darkblue:'#00008b',darkcyan:'#008b8b',darkgoldenrod:'#b8860b',
    darkgray:'#a9a9a9',darkgreen:'#006400',darkgrey:'#a9a9a9',darkkhaki:'#bdb76b',
    darkmagenta:'#8b008b',darkolivegreen:'#556b2f',darkorange:'#ff8c00',darkorchid:'#9932cc',
    darkred:'#8b0000',darksalmon:'#e9967a',darkseagreen:'#8fbc8f',darkslateblue:'#483d8b',
    darkslategray:'#2f4f4f',darkslategrey:'#2f4f4f',darkturquoise:'#00ced1',darkviolet:'#9400d3',
    deeppink:'#ff1493',deepskyblue:'#00bfff',dimgray:'#696969',dimgrey:'#696969',
    dodgerblue:'#1e90ff',firebrick:'#b22222',floralwhite:'#fffaf0',forestgreen:'#228b22',
    fuchsia:'#ff00ff',gainsboro:'#dcdcdc',ghostwhite:'#f8f8ff',gold:'#ffd700',
    goldenrod:'#daa520',gray:'#808080',green:'#008000',greenyellow:'#adff2f',
    grey:'#808080',honeydew:'#f0fff0',hotpink:'#ff69b4',indianred:'#cd5c5c',
    indigo:'#4b0082',ivory:'#fffff0',khaki:'#f0e68c',lavender:'#e6e6fa',
    lavenderblush:'#fff0f5',lawngreen:'#7cfc00',lemonchiffon:'#fffacd',lightblue:'#add8e6',
    lightcoral:'#f08080',lightcyan:'#e0ffff',lightgoldenrodyellow:'#fafad2',lightgray:'#d3d3d3',
    lightgreen:'#90ee90',lightgrey:'#d3d3d3',lightpink:'#ffb6c1',lightsalmon:'#ffa07a',
    lightseagreen:'#20b2aa',lightskyblue:'#87cefa',lightslategray:'#778899',lightslategrey:'#778899',
    lightsteelblue:'#b0c4de',lightyellow:'#ffffe0',lime:'#00ff00',limegreen:'#32cd32',
    linen:'#faf0e6',magenta:'#ff00ff',maroon:'#800000',mediumaquamarine:'#66cdaa',
    mediumblue:'#0000cd',mediumorchid:'#ba55d3',mediumpurple:'#9370db',mediumseagreen:'#3cb371',
    mediumslateblue:'#7b68ee',mediumspringgreen:'#00fa9a',mediumturquoise:'#48d1cc',mediumvioletred:'#c71585',
    midnightblue:'#191970',mintcream:'#f5fffa',mistyrose:'#ffe4e1',moccasin:'#ffe4b5',
    navajowhite:'#ffdead',navy:'#000080',oldlace:'#fdf5e6',olive:'#808000',
    olivedrab:'#6b8e23',orange:'#ffa500',orangered:'#ff4500',orchid:'#da70d6',
    palegoldenrod:'#eee8aa',palegreen:'#98fb98',paleturquoise:'#afeeee',palevioletred:'#db7093',
    papayawhip:'#ffefd5',peachpuff:'#ffdab9',peru:'#cd853f',pink:'#ffc0cb',
    plum:'#dda0dd',powderblue:'#b0e0e6',purple:'#800080',rebeccapurple:'#663399',
    red:'#ff0000',rosybrown:'#bc8f8f',royalblue:'#4169e1',saddlebrown:'#8b4513',
    salmon:'#fa8072',sandybrown:'#f4a460',seagreen:'#2e8b57',seashell:'#fff5ee',
    sienna:'#a0522d',silver:'#c0c0c0',skyblue:'#87ceeb',slateblue:'#6a5acd',
    slategray:'#708090',slategrey:'#708090',snow:'#fffafa',springgreen:'#00ff7f',
    steelblue:'#4682b4',tan:'#d2b48c',teal:'#008080',thistle:'#d8bfd8',
    tomato:'#ff6347',turquoise:'#40e0d0',violet:'#ee82ee',wheat:'#f5deb3',
    white:'#ffffff',whitesmoke:'#f5f5f5',yellow:'#ffff00',yellowgreen:'#9acd32',
    transparent:'#00000000'
  };

  // Detect the color format of a CSS color string.
  // Returns one of: 'hex3', 'hex6', 'hex8', 'rgb', 'rgba', 'hsl', 'hsla', 'named', or null.
  function detectColorFormat(value) {
    if (!value || typeof value !== 'string') return null;
    var v = value.trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(v)) return 'hex3';
    if (/^#[0-9a-f]{6}$/i.test(v)) return 'hex6';
    if (/^#[0-9a-f]{8}$/i.test(v)) return 'hex8';
    if (/^rgba\s*\(/.test(v)) return 'rgba';
    if (/^rgb\s*\(/.test(v)) return 'rgb';
    if (/^hsla\s*\(/.test(v)) return 'hsla';
    if (/^hsl\s*\(/.test(v)) return 'hsl';
    if (NAMED_COLORS[v] !== undefined) return 'named';
    return null;
  }

  // Clamp a number between min and max.
  function clampNum(n, min, max) {
    return n < min ? min : n > max ? max : n;
  }

  // Parse any supported CSS color value into {r, g, b, a} (0-255 for rgb, 0-1 for a).
  // Returns null if the value cannot be parsed.
  function parseColor(value) {
    if (!value || typeof value !== 'string') return null;
    var v = value.trim().toLowerCase();

    // Named colors
    if (NAMED_COLORS[v] !== undefined) {
      return parseColor(NAMED_COLORS[v]);
    }

    // #rgb
    if (/^#[0-9a-f]{3}$/i.test(v)) {
      return {
        r: parseInt(v[1] + v[1], 16),
        g: parseInt(v[2] + v[2], 16),
        b: parseInt(v[3] + v[3], 16),
        a: 1
      };
    }

    // #rrggbb
    if (/^#[0-9a-f]{6}$/i.test(v)) {
      return {
        r: parseInt(v.substr(1, 2), 16),
        g: parseInt(v.substr(3, 2), 16),
        b: parseInt(v.substr(5, 2), 16),
        a: 1
      };
    }

    // #rrggbbaa
    if (/^#[0-9a-f]{8}$/i.test(v)) {
      return {
        r: parseInt(v.substr(1, 2), 16),
        g: parseInt(v.substr(3, 2), 16),
        b: parseInt(v.substr(5, 2), 16),
        a: Math.round(parseInt(v.substr(7, 2), 16) / 255 * 100) / 100
      };
    }

    // rgb(r, g, b) or rgb(r g b)
    var rgbMatch = v.match(/^rgb\s*\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)\s*\)/);
    if (rgbMatch) {
      return {
        r: clampNum(parseInt(rgbMatch[1], 10), 0, 255),
        g: clampNum(parseInt(rgbMatch[2], 10), 0, 255),
        b: clampNum(parseInt(rgbMatch[3], 10), 0, 255),
        a: 1
      };
    }

    // rgba(r, g, b, a) or rgba(r g b / a)
    var rgbaMatch = v.match(/^rgba\s*\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)\s*[,/]\s*([\d.]+)\s*\)/);
    if (rgbaMatch) {
      return {
        r: clampNum(parseInt(rgbaMatch[1], 10), 0, 255),
        g: clampNum(parseInt(rgbaMatch[2], 10), 0, 255),
        b: clampNum(parseInt(rgbaMatch[3], 10), 0, 255),
        a: clampNum(parseFloat(rgbaMatch[4]), 0, 1)
      };
    }

    // hsl(h, s%, l%) or hsl(h s% l%)
    var hslMatch = v.match(/^hsl\s*\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)%?\s*[,\s]\s*([\d.]+)%?\s*\)/);
    if (hslMatch) {
      var rgba = hslToRgb(parseFloat(hslMatch[1]), parseFloat(hslMatch[2]), parseFloat(hslMatch[3]));
      rgba.a = 1;
      return rgba;
    }

    // hsla(h, s%, l%, a) or hsla(h s% l% / a)
    var hslaMatch = v.match(/^hsla\s*\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)%?\s*[,\s]\s*([\d.]+)%?\s*[,/]\s*([\d.]+)\s*\)/);
    if (hslaMatch) {
      var rgbaFromHsl = hslToRgb(parseFloat(hslaMatch[1]), parseFloat(hslaMatch[2]), parseFloat(hslaMatch[3]));
      rgbaFromHsl.a = clampNum(parseFloat(hslaMatch[4]), 0, 1);
      return rgbaFromHsl;
    }

    return null;
  }

  // Convert HSL values to {r, g, b} (0-255).
  // h: 0-360, s: 0-100, l: 0-100
  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = clampNum(s, 0, 100) / 100;
    l = clampNum(l, 0, 100) / 100;

    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs((h / 60) % 2 - 1));
    var m = l - c / 2;
    var rp, gp, bp;

    if (h < 60)       { rp = c; gp = x; bp = 0; }
    else if (h < 120) { rp = x; gp = c; bp = 0; }
    else if (h < 180) { rp = 0; gp = c; bp = x; }
    else if (h < 240) { rp = 0; gp = x; bp = c; }
    else if (h < 300) { rp = x; gp = 0; bp = c; }
    else               { rp = c; gp = 0; bp = x; }

    return {
      r: Math.round((rp + m) * 255),
      g: Math.round((gp + m) * 255),
      b: Math.round((bp + m) * 255)
    };
  }

  // Convert {r, g, b} to {h, s, l} (h: 0-360, s: 0-100, l: 0-100).
  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var d = max - min;
    var l = (max + min) / 2;
    var h = 0, s = 0;

    if (d > 0) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) h = 60 * (((g - b) / d) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
      if (h < 0) h += 360;
    }

    return {
      h: Math.round(h),
      s: Math.round(s * 100),
      l: Math.round(l * 100)
    };
  }

  // Convert an {r, g, b, a} object to a 6-digit hex string (#rrggbb).
  function rgbaToHex6(rgba) {
    var rr = ('0' + rgba.r.toString(16)).slice(-2);
    var gg = ('0' + rgba.g.toString(16)).slice(-2);
    var bb = ('0' + rgba.b.toString(16)).slice(-2);
    return '#' + rr + gg + bb;
  }

  // Format an {r, g, b, a} color back to the specified format string.
  function formatColor(rgba, format) {
    switch (format) {
      case 'hex3': {
        var hex = rgbaToHex6(rgba);
        // Collapse to 3-digit if possible (each pair is identical digits)
        if (hex[1] === hex[2] && hex[3] === hex[4] && hex[5] === hex[6]) {
          return '#' + hex[1] + hex[3] + hex[5];
        }
        return hex;
      }
      case 'hex6':
        return rgbaToHex6(rgba);
      case 'hex8': {
        var alphaHex = ('0' + Math.round(rgba.a * 255).toString(16)).slice(-2);
        return rgbaToHex6(rgba) + alphaHex;
      }
      case 'rgb':
        return 'rgb(' + rgba.r + ', ' + rgba.g + ', ' + rgba.b + ')';
      case 'rgba':
        return 'rgba(' + rgba.r + ', ' + rgba.g + ', ' + rgba.b + ', ' + rgba.a + ')';
      case 'hsl': {
        var hsl = rgbToHsl(rgba.r, rgba.g, rgba.b);
        return 'hsl(' + hsl.h + ', ' + hsl.s + '%, ' + hsl.l + '%)';
      }
      case 'hsla': {
        var hsla = rgbToHsl(rgba.r, rgba.g, rgba.b);
        return 'hsla(' + hsla.h + ', ' + hsla.s + '%, ' + hsla.l + '%, ' + rgba.a + ')';
      }
      case 'named': {
        // Reverse lookup: find named color matching this hex
        var hexVal = rgbaToHex6(rgba);
        var names = Object.keys(NAMED_COLORS);
        for (var ni = 0; ni < names.length; ni++) {
          if (NAMED_COLORS[names[ni]] === hexVal) return names[ni];
        }
        return hexVal;
      }
      default:
        return rgbaToHex6(rgba);
    }
  }

  // ColorPicker(value, onChange) — Reusable color picker control.
  // Returns a DOM element containing a native color swatch, hex text input,
  // and an opacity slider when the original value uses rgba/hsla format.
  // onChange receives the new color string in the original format.
  function ColorPicker(value, onChange) {
    var format = detectColorFormat(value) || 'hex6';
    var parsed = parseColor(value);
    if (!parsed) {
      parsed = { r: 0, g: 0, b: 0, a: 1 };
    }

    var hasAlpha = (format === 'rgba' || format === 'hsla' || format === 'hex8');
    var debounceTimer = null;

    function debouncedOnChange(newRgba) {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function() {
        if (typeof onChange === 'function') {
          onChange(formatColor(newRgba, format));
        }
      }, 16);
    }

    // Container: single non-wrapping swatch + hex row (plus opacity row for alpha formats)
    var container = document.createElement('div');
    var mainRow;
    if (hasAlpha) {
      container.style.cssText = [
        'display: flex',
        'flex-direction: column',
        'gap: 4px',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');
      mainRow = document.createElement('div');
      mainRow.setAttribute('data-color-main-row', '1');
      mainRow.style.cssText = [
        'display: flex',
        'align-items: center',
        'gap: 4px',
        'flex-wrap: nowrap',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');
      container.appendChild(mainRow);
    } else {
      container.setAttribute('data-color-main-row', '1');
      container.style.cssText = [
        'display: flex',
        'align-items: center',
        'gap: 4px',
        'flex-wrap: nowrap',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');
      mainRow = container;
    }

    // Single native color input (the sole swatch)
    var colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.setAttribute('data-color-swatch', '1');
    colorInput.value = rgbaToHex6(parsed);
    colorInput.style.cssText = [
      'width: 24px',
      'min-width: 24px',
      'height: 22px',
      'padding: 0',
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'cursor: pointer',
      'background: none',
      'flex-shrink: 0',
      'box-sizing: border-box'
    ].join(';');
    mainRow.appendChild(colorInput);

    // Hex text input
    var hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.value = rgbaToHex6(parsed);
    hexInput.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 5px',
      'flex: 1 1 0',
      'min-width: 0',
      'width: 0',
      'max-width: 100%',
      'outline: none',
      'box-sizing: border-box'
    ].join(';');
    hexInput.addEventListener('focus', function() {
      hexInput.style.borderColor = TOKENS.colors.primary;
    });
    hexInput.addEventListener('blur', function() {
      hexInput.style.borderColor = TOKENS.colors.border;
    });
    mainRow.appendChild(hexInput);

    // Opacity slider row (only for rgba/hsla/hex8)
    var opacitySlider = null;
    var opacityLabel = null;
    if (hasAlpha) {
      var opacityRow = document.createElement('div');
      opacityRow.style.cssText = [
        'display: flex',
        'align-items: center',
        'gap: 6px',
        'flex-wrap: nowrap',
        'width: 100%',
        'min-width: 0',
        'box-sizing: border-box'
      ].join(';');

      var opacityText = document.createElement('span');
      opacityText.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.textMuted,
        'flex-shrink: 0'
      ].join(';');
      opacityText.textContent = 'Opacity';
      opacityRow.appendChild(opacityText);

      opacitySlider = document.createElement('input');
      opacitySlider.type = 'range';
      opacitySlider.min = '0';
      opacitySlider.max = '1';
      opacitySlider.step = '0.01';
      opacitySlider.value = String(parsed.a);
      opacitySlider.style.cssText = [
        'flex: 1',
        'min-width: 0',
        'height: 4px',
        'cursor: pointer'
      ].join(';');
      opacityRow.appendChild(opacitySlider);

      opacityLabel = document.createElement('span');
      opacityLabel.style.cssText = [
        'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        'font-size: 11px',
        'color: ' + TOKENS.colors.text,
        'min-width: 32px',
        'text-align: right',
        'flex-shrink: 0'
      ].join(';');
      opacityLabel.textContent = String(parsed.a);
      opacityRow.appendChild(opacityLabel);

      container.appendChild(opacityRow);
    }

    // Sync all controls from a new rgba value
    function syncControls(rgba) {
      colorInput.value = rgbaToHex6(rgba);
      hexInput.value = rgbaToHex6(rgba);
      if (opacitySlider) {
        opacitySlider.value = String(rgba.a);
        opacityLabel.textContent = String(rgba.a);
      }
    }

    // Color input change
    colorInput.addEventListener('input', function() {
      var newParsed = parseColor(colorInput.value);
      if (newParsed) {
        if (hasAlpha) {
          newParsed.a = parseFloat(opacitySlider.value);
        }
        parsed = newParsed;
        hexInput.value = rgbaToHex6(parsed);
        debouncedOnChange(parsed);
      }
    });

    // Hex input commit on Enter or blur
    function commitHexInput() {
      // A token typed in the field is applied as written.
      if (/^var\(--[\w-]+\)$/.test(hexInput.value.trim())) {
        if (typeof onChange === 'function') onChange(hexInput.value.trim());
        return;
      }
      // A hex typed in is sent as typed, not converted to rgb().
      var typedHex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hexInput.value.trim()) ? hexInput.value.trim().toLowerCase() : '';
      if (typedHex && !hasAlpha) {
        var tp = parseColor(typedHex);
        if (tp) { parsed = tp; syncControls(parsed); }
        if (typeof onChange === 'function') onChange(typedHex);
        return;
      }
      var newParsed = parseColor(hexInput.value);
      if (newParsed) {
        if (hasAlpha) {
          newParsed.a = parseFloat(opacitySlider.value);
        }
        parsed = newParsed;
        syncControls(parsed);
        debouncedOnChange(parsed);
      } else {
        // Revert to last valid value
        hexInput.value = rgbaToHex6(parsed);
      }
    }

    hexInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitHexInput();
      }
    });
    hexInput.addEventListener('blur', commitHexInput);

    // Opacity slider change
    if (opacitySlider) {
      opacitySlider.addEventListener('input', function() {
        parsed.a = clampNum(parseFloat(opacitySlider.value), 0, 1);
        opacityLabel.textContent = String(parsed.a);
        debouncedOnChange(parsed);
      });
    }

    return container;
  }

  // Per-property range heuristics for the numeric slider.
  // Maps property name patterns to {min, max, step} in px.
  // The first matching entry wins (checked via indexOf prefix match).
  var NUMERIC_RANGES = {
    'font-size':     { min: 8,   max: 72,  step: 1 },
    'border-radius': { min: 0,   max: 50,  step: 1 },
    'padding':       { min: 0,   max: 100, step: 1 },
    'margin':        { min: 0,   max: 100, step: 1 },
    'gap':           { min: 0,   max: 64,  step: 1 },
    'row-gap':       { min: 0,   max: 64,  step: 1 },
    'column-gap':    { min: 0,   max: 64,  step: 1 },
    'opacity':       { min: 0,   max: 1,   step: 0.01 },
    'line-height':   { min: 0.5, max: 3,   step: 0.1 },
    'border-width':  { min: 0,   max: 20,  step: 1 },
    'font-weight':   { min: 100, max: 900, step: 100 },
    'letter-spacing': { min: -10, max: 20, step: 0.5 }
  };

  // Property name order for range lookup (longest prefix first to avoid
  // 'border-' matching before 'border-radius' or 'border-width').
  var NUMERIC_RANGE_KEYS = [
    'border-radius', 'border-width',
    'font-size', 'font-weight', 'letter-spacing', 'line-height',
    'padding', 'margin', 'row-gap', 'column-gap', 'gap', 'opacity'
  ];

  // line-height is a ratio when unitless and a length otherwise: a computed
  // "55px" must stay 55px, never become the ratio 55.
  var LINE_HEIGHT_LENGTH_RANGE = { min: 8, max: 160, step: 1 };
  var LINE_HEIGHT_EM_RANGE = { min: 0.5, max: 6, step: 0.05 };

  // Unit conversion factors relative to px.
  // rem and em are approximated at 16px base.
  var UNIT_PX_FACTORS = {
    'px': 1,
    'rem': 16,
    'em': 16,
    '%': 1
  };

  // Look up the range heuristics for a given CSS property name.
  // For custom properties (--*), infers a range of 0 to 4x the current value
  // (minimum range of 0-100 when the value is 0).
  // Returns {min, max, step}.
  // getRangeForProperty: the px ranges below, rescaled for rem/em (16px
  // base) and % so a 1.25rem or 33.3% value keeps its precision instead of
  // rounding to the px step.
  function getRangeForProperty(property, currentValue, unit) {
    var r = pxRangeForProperty(property, currentValue, unit);
    if (property === 'line-height') return r;
    if (unit === 'rem' || unit === 'em') {
      return { min: r.min / 16, max: Math.max(r.max / 16, Math.abs(parseFloat(currentValue) || 0) * 2), step: 0.05 };
    }
    if (unit === '%') return { min: Math.min(0, r.min), max: Math.max(100, parseFloat(currentValue) || 0), step: 0.1 };
    return r;
  }

  function pxRangeForProperty(property, currentValue, unit) {
    if (property === 'line-height' && unit) {
      return unit === 'px' ? LINE_HEIGHT_LENGTH_RANGE : LINE_HEIGHT_EM_RANGE;
    }
    // Check known properties
    for (var i = 0; i < NUMERIC_RANGE_KEYS.length; i++) {
      var key = NUMERIC_RANGE_KEYS[i];
      if (property === key || property.indexOf(key) === 0) {
        return NUMERIC_RANGES[key];
      }
    }

    // Custom properties: infer from current value
    if (property.indexOf('--') === 0) {
      var num = parseFloat(currentValue);
      if (isNaN(num) || num === 0) {
        return { min: 0, max: 100, step: 1 };
      }
      var absVal = Math.abs(num);
      return { min: 0, max: Math.round(absVal * 4), step: absVal >= 1 ? 1 : 0.01 };
    }

    // Fallback: infer from current value
    var fallback = parseFloat(currentValue);
    if (isNaN(fallback) || fallback === 0) {
      return { min: 0, max: 100, step: 1 };
    }
    var absFb = Math.abs(fallback);
    return { min: 0, max: Math.round(absFb * 4), step: absFb >= 1 ? 1 : 0.01 };
  }

  // Convert a numeric value from one unit to another.
  // Both units must be keys in UNIT_PX_FACTORS.
  // For '%' conversion, the value is kept as-is (no meaningful px equivalent).
  // unitPx: how many px one `unit` is for the selected element and
  // property: rem from the root's font size, em from the element's own (its
  // parent's for font-size), % from the parent's width (its font size for
  // font-size, its own for line-height).
  function unitPx(unit, property) {
    var el = state.selectedElement;
    var fs = function(n) { try { return parseFloat(getComputedStyle(n).fontSize) || 16; } catch (e) { return 16; } };
    if (unit === 'px' || !unit) return 1;
    if (unit === 'rem') return fs(document.documentElement);
    if (!el) return UNIT_PX_FACTORS[unit] || 1;
    var parent = el.parentElement || document.documentElement;
    if (unit === 'em') return property === 'font-size' ? fs(parent) : fs(el);
    if (unit === '%') {
      if (property === 'font-size') return fs(parent) / 100;
      if (property === 'line-height') return fs(el) / 100;
      var w = parent.getBoundingClientRect ? parent.getBoundingClientRect().width : 0;
      return w > 0 ? w / 100 : 1;
    }
    return UNIT_PX_FACTORS[unit] || 1;
  }

  function convertUnit(value, fromUnit, toUnit, property) {
    if (fromUnit === toUnit) return value;
    // Convert to px first, then to target unit
    var pxValue = value * unitPx(fromUnit, property);
    var result = pxValue / unitPx(toUnit, property);
    // Round to avoid floating point noise
    return Math.round(result * 100) / 100;
  }

  // ---------------------------------------------------------------------------
  // attachScrubber(target, opts) -- WYSIWYG drag/wheel scrubber.
  //
  // Wires the standard "scrub by drag or wheel" UX onto a target element so
  // numeric CSS properties can be edited directly from the inspect panel
  // without typing into the number input. Modeled on the affordance used by
  // Chrome devtools' Styles pane, Photoshop, and Figma: hover shows
  // ew-resize cursor, horizontal drag adjusts value by px-of-drag * step,
  // wheel adjusts by ±step per tick (×10 with shift), Escape mid-scrub
  // reverts to the pre-scrub value.
  //
  // opts:
  //   readValue()           — return the current value string (e.g. '16px',
  //                           '1.5rem', '0.8'). Re-read on each scrub start
  //                           so external mutations stay in sync.
  //   onScrub(newValueStr)  — called continuously during drag/wheel to apply
  //                           the live preview. Should route through
  //                           applyInlineStyleEdit so design-state mirrors.
  //   onCommit(newValueStr) — called on pointerup / wheel idle / blur with
  //                           the final value. Often the same callback as
  //                           onScrub; kept distinct so callers can debounce
  //                           heavy commit work (state.changes ledger update,
  //                           updateAttachButton, etc.).
  //   onRevert(originalStr) — called on Escape; receives the value captured
  //                           at scrub start so the caller can restore both
  //                           DOM and panel state.
  //   step (optional)       — units of value mutated per pixel of drag /
  //                           per wheel tick. Default 1. Pass 0.01 for
  //                           opacity-style fine-grained controls.
  //
  // The scrubber preserves the trailing unit verbatim by parsing with
  // NUMERIC_VALUE_RE — dragging '1.5rem' yields '1.6rem', never '1.6px'.
  // Unitless values (raw numbers) round-trip without a unit suffix.
  //
  // Returns a teardown function that removes the listeners (used when the
  // panel rebuilds rows so we don't accumulate handlers on detached nodes).
  // ---------------------------------------------------------------------------
  function attachScrubber(target, opts) {
    if (!target || !opts) return function() {};
    var readValue = opts.readValue || function() { return '0'; };
    var onScrub = opts.onScrub || function() {};
    var onCommit = opts.onCommit || onScrub;
    var onRevert = opts.onRevert || function() {};
    var stepBase = typeof opts.step === 'number' && opts.step > 0 ? opts.step : 1;

    // Make the target obviously interactive: ew-resize is the
    // industry-standard scrub cursor (Chrome devtools, Figma, Photoshop).
    // We append rather than replace so existing cursor declarations on the
    // element are overridden but related styles are preserved.
    try {
      target.style.cursor = 'ew-resize';
      target.style.userSelect = 'none';
      // Pointer events default to allowing native drag-select on text; the
      // scrubber needs the pointer events but not the selection, so
      // suppress selection explicitly.
      target.style.webkitUserSelect = 'none';
    } catch (e) { /* style setter may throw in unusual hosts; ignore */ }

    // Parse a CSS numeric value into {num, unit}. Falls back to {num: 0,
    // unit: ''} for unparseable input. Reuses NUMERIC_VALUE_RE so the
    // unit set tracked here stays in lockstep with detectControlType.
    function parseNumeric(str) {
      var s = String(str || '').trim();
      if (!NUMERIC_VALUE_RE.test(s)) return { num: 0, unit: '' };
      var m = s.match(/^(-?\d+\.?\d*)(px|rem|em|%|vw|vh)?$/);
      if (!m) return { num: 0, unit: '' };
      return { num: parseFloat(m[1]), unit: m[2] || '' };
    }

    function formatNumeric(num, unit) {
      // Round to 2 decimals to avoid floating-point noise; matches the
      // precision used by NumericSlider's formatOutput.
      var rounded = Math.round(num * 100) / 100;
      return unit ? rounded + unit : String(rounded);
    }

    // Per-scrub session state. Captured on pointerdown / first wheel and
    // cleared on pointerup / Escape so concurrent scrubs can't interleave.
    var session = null;
    var keydownAttached = false;
    var wheelIdleTimer = null;

    function startSession() {
      if (typeof opts.onBeforeStart === 'function' && opts.onBeforeStart() === false) {
        return false;
      }
      var initial = parseNumeric(readValue());
      session = {
        startNum: initial.num,
        currentNum: initial.num,
        unit: initial.unit,
        originalStr: formatNumeric(initial.num, initial.unit)
      };
      attachKeydown();
      return true;
    }

    function endSession(commit) {
      if (!session) return;
      var finalStr = formatNumeric(session.currentNum, session.unit);
      var delta = session.currentNum - session.startNum;
      var s = session;
      session = null;
      detachKeydown();
      if (commit) {
        onCommit(finalStr, delta);
      } else {
        onRevert(s.originalStr);
      }
    }

    // Pointer drag: track horizontal delta. requestPointerLock would be
    // even smoother (infinite drag distance) but adds permission UX
    // friction; the simple delta-from-start model matches the rest of
    // the panel's interaction style.
    var dragStartX = 0;
    var pointerCaptured = false;

    function onPointerDown(e) {
      // Left button only; ignore right-click context menu, middle-click
      // paste, and synthetic events without buttons (some test harnesses).
      if (e.button !== 0) return;
      // If a wheel-idle session is still pending, commit it before the
      // drag begins — the wheel ticks were intentional edits, so they
      // should be preserved. Then start a fresh drag session whose
      // baseline reads the post-wheel value.
      if (session) {
        if (wheelIdleTimer) {
          clearTimeout(wheelIdleTimer);
          wheelIdleTimer = null;
        }
        endSession(true);
      }
      if (!startSession()) return;
      dragStartX = e.clientX;
      pointerCaptured = false;
      try {
        // Pointer capture lets us keep receiving move events even if the
        // pointer leaves the target's bounding box mid-drag.
        if (target.setPointerCapture && typeof e.pointerId === 'number') {
          target.setPointerCapture(e.pointerId);
          pointerCaptured = true;
        }
      } catch (err) { /* setPointerCapture throws on stale pointers */ }
      // preventDefault suppresses native text-selection drag behaviour
      // that would otherwise hijack the drag gesture on the label.
      if (e.preventDefault) e.preventDefault();
    }

    function onPointerMove(e) {
      if (!session) return;
      var dx = e.clientX - dragStartX;
      // Shift accelerates by 10×, matching Chrome devtools and Figma.
      var step = stepBase * (e.shiftKey ? 10 : 1);
      session.currentNum = session.startNum + dx * step;
      onScrub(formatNumeric(session.currentNum, session.unit), session.currentNum - session.startNum);
    }

    function onPointerUp(e) {
      if (!session) return;
      try {
        if (pointerCaptured && target.releasePointerCapture && typeof e.pointerId === 'number') {
          target.releasePointerCapture(e.pointerId);
        }
      } catch (err) { /* releasePointerCapture can throw if capture lost */ }
      pointerCaptured = false;
      // A click on the label without a drag changed nothing: no edit.
      if (session.currentNum === session.startNum) {
        session = null;
        detachKeydown();
        return;
      }
      endSession(true);
    }

    // Wheel: each tick is one step (or 10 with shift). passive: false is
    // mandatory because we need preventDefault() to suppress page scroll
    // — without it the page jumps every time the user scrubs over a
    // property and the scrubber feels broken. The wheelIdleTimer treats
    // a pause as commit so the design-state mirror gets a final value.
    function onWheel(e) {
      // Only with Alt held: a plain wheel over the label column scrolls the
      // panel. Scrolling the list used to change values on the way.
      var focused = false;
      try { focused = target.getRootNode().activeElement === target; } catch (err) { focused = false; }
      if (!e.altKey && !focused && !session) return;
      if (!session && !startSession()) return;
      // deltaY > 0 means scrolling down; convention matches Chrome
      // devtools where down decrements. Inverted on macOS natural
      // scroll? No — we use the raw direction; users with natural
      // scroll get the inverted feel they already expect from other
      // scrubbers (Figma, Photoshop) on macOS.
      var direction = e.deltaY > 0 ? -1 : 1;
      var step = stepBase * (e.shiftKey ? 10 : 1);
      session.currentNum = session.currentNum + direction * step;
      onScrub(formatNumeric(session.currentNum, session.unit), session.currentNum - session.startNum);
      if (e.preventDefault) e.preventDefault();
      // Reset the idle timer on every tick; commit ~250ms after the
      // last tick so a continuous spin batches into one logical edit.
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(function() {
        wheelIdleTimer = null;
        endSession(true);
      }, 250);
    }

    // Escape revert: bound on document during an active session so the
    // user doesn't need to focus the scrub handle first. Detached on
    // session end to keep the global keydown surface lean.
    function onKeyDown(e) {
      if (!session) return;
      if (e.key === 'Escape') {
        if (wheelIdleTimer) {
          clearTimeout(wheelIdleTimer);
          wheelIdleTimer = null;
        }
        endSession(false);
        if (e.preventDefault) e.preventDefault();
      }
    }

    function attachKeydown() {
      if (keydownAttached) return;
      document.addEventListener('keydown', onKeyDown, true);
      keydownAttached = true;
    }

    function detachKeydown() {
      if (!keydownAttached) return;
      document.removeEventListener('keydown', onKeyDown, true);
      keydownAttached = false;
    }

    target.addEventListener('pointerdown', onPointerDown);
    target.addEventListener('pointermove', onPointerMove);
    target.addEventListener('pointerup', onPointerUp);
    target.addEventListener('pointercancel', onPointerUp);
    // passive: false required so onWheel can preventDefault page scroll.
    target.addEventListener('wheel', onWheel, { passive: false });

    return function teardown() {
      target.removeEventListener('pointerdown', onPointerDown);
      target.removeEventListener('pointermove', onPointerMove);
      target.removeEventListener('pointerup', onPointerUp);
      target.removeEventListener('pointercancel', onPointerUp);
      target.removeEventListener('wheel', onWheel);
      detachKeydown();
      if (wheelIdleTimer) {
        clearTimeout(wheelIdleTimer);
        wheelIdleTimer = null;
      }
      if (session) session = null;
    };
  }

  // Keyboard stepping on number inputs: ArrowUp/ArrowDown step by input.step,
  // Shift+Arrow steps by 10x input.step, routed through the normal input path.
  function attachNumberStepKeys(input) {
    input.addEventListener('keydown', function(e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      var step = parseFloat(input.step);
      if (isNaN(step) || step <= 0) step = 1;
      var mult = e.shiftKey ? 10 : 1;
      var delta = (e.key === 'ArrowUp' ? 1 : -1) * step * mult;
      var cur = parseFloat(input.value);
      if (isNaN(cur)) cur = 0;
      var next = cur + delta;
      var precision = step < 1 ? Math.ceil(-Math.log10(step)) : 0;
      next = parseFloat(next.toFixed(precision));
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  function unitButton(container, units, currentUnit, onChange) {
    var owner = null;
    var unitBtn = null;
    var openMenu = null;
    var activeOptIndex = 0;
    var optionEls = [];
    var outsideDownHandler = null;

    function closeUnitMenu(restoreFocus) {
      if (!openMenu) return;
      var m = openMenu;
      openMenu = null;
      if (owner) owner._closeUnitMenu = null;
      optionEls = [];
      if (m.parentNode) m.parentNode.removeChild(m);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-unit-menu');
      }
      if (unitBtn) {
        unitBtn.setAttribute('aria-expanded', 'false');
      }
      if (state.activeMenuCloser === closeUnitMenu) {
        state.activeMenuCloser = null;
      }
      if (restoreFocus && unitBtn && typeof unitBtn.focus === 'function') {
        try { unitBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    function setActiveOption(idx) {
      if (!optionEls.length) return;
      activeOptIndex = (idx + optionEls.length) % optionEls.length;
      for (var i = 0; i < optionEls.length; i++) {
        var isActive = (i === activeOptIndex);
        optionEls[i].tabIndex = isActive ? 0 : -1;
        optionEls[i].style.background = optionEls[i].getAttribute('aria-selected') === 'true' ? '#eef2ff' : isActive ? TOKENS.colors.surfaceAlt : 'transparent';
        if (isActive) {
          optionEls[i].setAttribute('data-active', '1');
        } else {
          optionEls[i].removeAttribute('data-active');
        }
      }
      try { optionEls[activeOptIndex].focus(); } catch (e) { /* ignore */ }
    }

    function showUnit() {
      unitBtn.textContent = currentUnit || '0';
      if (container.getAttribute('data-ui-kit') === 'field') {
        var caret = document.createElement('span');
        caret.style.cssText = 'display:inline-block;margin-left:4px;border:4px solid transparent;border-bottom:0;border-top-color:currentColor;vertical-align:middle';
        unitBtn.appendChild(caret);
      } else unitBtn.textContent += ' \u25be';
    }

    function chooseOption(idx) {
      var chosen = units[idx];
      closeUnitMenu(true);
      currentUnit = chosen;
      showUnit();
      onChange(chosen);
    }

    function handleMenuKeydown(e) {
      if (!openMenu) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setActiveOption(activeOptIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveOption(activeOptIndex - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        chooseOption(activeOptIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeUnitMenu(true);
      }
    }

    function openUnitMenu() {
      if (openMenu) {
        closeUnitMenu(true);
        return;
      }
      // A nested menu is a child of the popover. Keep its outside-click
      // handler and Escape entry alive while this listbox owns focus.
      owner = unitBtn.closest('[data-ui-kit=popover]');
      if (owner && owner._closeUnitMenu) owner._closeUnitMenu(false);
      if (!owner && typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var menu = document.createElement('div');
      menu.setAttribute('data-unit-menu', '1');
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', 'Unit');
      menu.tabIndex = -1;
      menu.setAttribute('data-ui-kit', 'unit-menu');
      if (!owner) ui.focus(menu);
      menu.style.cssText = [
        'position: fixed',
        'z-index: ' + (SE_Z.panel + 1),
        'background: ' + TOKENS.colors.surface,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius:10px',
        'box-shadow:' + ui.shadow,
        'padding:4px',
        'min-width:72px',
        'display: flex',
        'flex-direction: column',
        'outline: none'
      ].join(';');

      optionEls = [];
      activeOptIndex = 0;
      for (var i = 0; i < units.length; i++) {
        (function(idx, u) {
          var optEl = document.createElement('button');
          optEl.type = 'button';
          optEl.setAttribute('role', 'option');
          optEl.setAttribute('data-unit-option', u);
          var isSelected = (u === currentUnit);
          optEl.setAttribute('aria-selected', isSelected ? 'true' : 'false');
          if (isSelected) activeOptIndex = idx;
          optEl.tabIndex = isSelected ? 0 : -1;
          optEl.textContent = u || '0';
          optEl.style.cssText = [
            'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            'font-size:12px;min-width:24px;height:26px;flex:none',
            'color: ' + (isSelected ? TOKENS.colors.primaryDark : TOKENS.colors.text),
            'background: ' + (isSelected ? TOKENS.colors.surfaceAlt : 'transparent'),
            'border: none',
            'border-radius: 4px',
            'padding:0 8px',
            'text-align: left',
            'cursor: pointer',
            'outline: none',
            'width: 100%',
            'box-sizing: border-box',
            'font-weight: ' + (isSelected ? '600' : '400')
          ].join(';');
          optEl.addEventListener('click', function(ev) {
            ev.stopPropagation();
            chooseOption(idx);
          });
          optEl.addEventListener('mouseenter', function() {
            setActiveOption(idx);
          });
          menu.appendChild(optEl);
          optionEls.push(optEl);
        })(i, units[i]);
      }

      menu.addEventListener('keydown', handleMenuKeydown);
      menu._closeMenu = function() { closeUnitMenu(true); };

      var hostPanel = (unitBtn && unitBtn.closest && unitBtn.closest('#__devtool-style-panel')) ||
        (state.panel && unitBtn && state.panel.contains(unitBtn) ? state.panel : null);
      var menuHost = owner || hostPanel || (unitBtn && unitBtn.isConnected ? document.body : container);
      menuHost.appendChild(menu);

      openMenu = menu;
      if (owner) owner._closeUnitMenu = closeUnitMenu;
      else state.activeMenuCloser = closeUnitMenu;
      unitBtn.setAttribute('aria-expanded', 'true');

      placeMenu(unitBtn, menu, hostPanel || state.panel);
      setActiveOption(activeOptIndex);

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-unit-menu', function() {
          closeUnitMenu(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(menu) !== -1 || path.indexOf(unitBtn) !== -1) return;
        } else if (menu.contains(e.target) || unitBtn.contains(e.target)) {
          return;
        }
        closeUnitMenu(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    unitBtn = document.createElement('button');
    unitBtn.type = 'button';
    unitBtn.setAttribute('data-unit-button', '1');
    unitBtn.setAttribute('aria-haspopup', 'listbox');
    unitBtn.setAttribute('aria-expanded', 'false');
    showUnit();
    unitBtn.style.cssText = [
      'min-width: 24px',
      'min-height: 24px',
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 5px',
      'outline: none',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap'
    ].join(';');
    unitBtn.addEventListener('focus', function() {
      unitBtn.style.borderColor = TOKENS.colors.primary;
    });
    unitBtn.addEventListener('blur', function() {
      unitBtn.style.borderColor = TOKENS.colors.border;
    });
    unitBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      openUnitMenu();
    });
    unitBtn.addEventListener('keydown', function(e) {
      if (openMenu) {
        handleMenuKeydown(e);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        openUnitMenu();
      }
    });
    container.appendChild(unitBtn);
    return unitBtn;
  }

  // NumericSlider(property, value, unit, onChange) -- Reusable numeric slider control.
  // Returns a DOM element containing a synced range slider, number input,
  // and unit menu button.  onChange receives the formatted value+unit string
  // (e.g. "16px", "1.5rem", "0.8").
  function NumericSlider(property, value, unit, onChange) {
    var keyword = typeof value === 'string' && /^[a-z-]+$/i.test(value) ? value : '';
    var numValue = parseFloat(value) || 0;

    var currentUnit = unit || '';
    var range = getRangeForProperty(property, numValue, currentUnit);
    var debounceTimer = null;

    // For unitless properties (opacity, a ratio line-height), suppress the
    // unit selector. A line-height with a unit keeps it.
    var isUnitless = (property === 'opacity' || (property === 'line-height' && !currentUnit));
    var units = ['px', 'rem', 'em', '%'];

    function formatOutput(num, u) {
      // Round to step precision to avoid floating point noise
      var precision = range.step < 1 ? Math.ceil(-Math.log10(range.step)) : 0;
      var rounded = parseFloat(num.toFixed(precision));
      if (isUnitless || !u) return String(rounded);
      return rounded + u;
    }

    var gesture;
    function endGesture() {
      if (gesture && gesture.frame) {
        restoreFrameGesture();
        if (state.frameClient === gesture.frame && gesture.scope === editScopeLabel() &&
            this.value !== '' && typeof onChange === 'function') onChange(formatOutput(numValue, currentUnit));
      }
      gesture = null;
    }
    function numericInput() {
      var fc = state.frameClient;
      if (!fc || !fc.elements || (fc.elements.length === 1 && !fc.selector)) {
        debouncedOnChange();
        return;
      }
      gesture = { frame: fc, scope: editScopeLabel() };
      previewFrameGesture(property, [formatOutput(numValue, currentUnit)]);
    }
    function debouncedOnChange() {
      clearTimeout(debounceTimer);
      // One history step per field commit or slider gesture, even on a
      // slow drag. Capture the target before the delayed callback.
      var target = state.editTarget;
      if (!gesture) gesture = {};
      var options = target ? { gesture: gesture } : undefined;
      debounceTimer = setTimeout(function() {
        if (typeof onChange === 'function' && target === state.editTarget) {
          if (options) onChange(formatOutput(numValue, currentUnit), options);
          else onChange(formatOutput(numValue, currentUnit));
        }
      }, 16);
    }

    // Container
    var container = document.createElement('div');
    container.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0',
      'max-width: 100%',
      'box-sizing: border-box'
    ].join(';');

    // Range slider: hidden by default unless property is commonly scrubbed
    // (opacity, font-weight, line-height); revealed on row hover or focus.
    // Hidden with visibility so it keeps its space: a slider that appeared
    // on hover pushed the number and unit button 130px right, out from
    // under the pointer.
    var alwaysShowSlider = !!ALWAYS_SLIDER_PROPERTIES[property];
    var slider = document.createElement('input');
    slider.type = 'range';
    slider.setAttribute('data-numeric-slider', '1');
    if (alwaysShowSlider) slider.setAttribute('data-slider-always', '1');
    slider.min = String(range.min);
    slider.max = String(range.max);
    slider.step = String(range.step);
    slider.disabled = !!keyword;
    if (!keyword) slider.value = String(numValue);
    slider.style.cssText = [
      'flex: 1 1 32px',
      'min-width: 0',
      'max-width: 100%',
      'height: 4px',
      'cursor: pointer',
      alwaysShowSlider ? '' : 'visibility: hidden'
    ].filter(Boolean).join(';');
    container.appendChild(slider);

    // Number input (sized dynamically from 5ch to 10ch)
    var numberInput = document.createElement('input');
    numberInput.type = 'number';
    numberInput.min = String(range.min);
    numberInput.max = String(range.max);
    numberInput.step = String(range.step);
    numberInput.placeholder = keyword;
    numberInput.value = keyword ? '' : String(numValue);
    numberInput.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 4px',
      'flex-shrink: 0',
      'outline: none',
      'box-sizing: border-box',
      '-moz-appearance: textfield'
    ].join(';');

    function sizeNumberInput() {
      var text = numberInput.value || numberInput.placeholder;
      var ch = Math.max(5, Math.min(10, text.length + 2));
      // The text's own width plus the field's padding and border (border-box),
      // so a 5-10 character value is never clipped.
      numberInput.style.width = 'calc(' + ch + 'ch + 10px)';
      numberInput.title = text;
    }
    sizeNumberInput();

    numberInput.addEventListener('focus', function() {
      numberInput.style.borderColor = TOKENS.colors.primary;
    });
    numberInput.addEventListener('blur', function() {
      numberInput.style.borderColor = TOKENS.colors.border;
    });
    attachNumberStepKeys(numberInput);
    container.appendChild(numberInput);

    // Unit menu button + hidden backing select (hidden for unitless properties)
    var unitSelect = null;
    var unitBtn = null;

    function applyUnitChange(newUnit) {
      if (!newUnit || slider.disabled) return;
      numValue = convertUnit(numValue, currentUnit, newUnit, property);
      currentUnit = newUnit;
      if (unitSelect) unitSelect.value = currentUnit;
      if (unitBtn) unitBtn.textContent = currentUnit + ' \u25be';

      // Recalculate range heuristics scaled to the new unit
      var baseRange = getRangeForProperty(property, numValue, currentUnit);
      range = baseRange;
      updateRangeBounds();
      syncControls();
      debouncedOnChange();
    }

    if (!isUnitless && currentUnit) {
      unitSelect = document.createElement('select');
      unitSelect.style.display = 'none';
      unitSelect.setAttribute('aria-hidden', 'true');
      unitSelect.tabIndex = -1;
      for (var ui = 0; ui < units.length; ui++) {
        var opt = document.createElement('option');
        opt.value = units[ui];
        opt.textContent = units[ui];
        if (units[ui] === currentUnit) opt.selected = true;
        unitSelect.appendChild(opt);
      }
      container.appendChild(unitSelect);

      unitBtn = unitButton(container, units, currentUnit, applyUnitChange);
    }

    // Sync controls from current numValue
    function syncControls() {
      slider.value = String(numValue);
      numberInput.value = String(numValue);
      sizeNumberInput();
    }

    // Update range bounds (used when unit changes and ranges need recalculation)
    function updateRangeBounds() {
      slider.min = String(range.min);
      slider.max = String(range.max);
      slider.step = String(range.step);
      numberInput.min = String(range.min);
      numberInput.max = String(range.max);
      numberInput.step = String(range.step);
    }

    slider.addEventListener('change', endGesture);
    numberInput.addEventListener('change', endGesture);
    if (keyword && unitBtn) unitBtn.hidden = true;

    // Slider input
    slider.addEventListener('input', function() {
      if (slider.disabled) return;
      numValue = parseFloat(slider.value);
      numberInput.value = String(numValue);
      sizeNumberInput();
      numericInput();
    });

    // Number input
    numberInput.addEventListener('input', function() {
      sizeNumberInput();
      var parsed = parseFloat(numberInput.value);
      if (!isNaN(parsed)) {
        slider.disabled = false;
        numberInput.placeholder = '';
        if (unitBtn) unitBtn.hidden = false;
        numValue = parsed;
        slider.value = String(numValue);
        numericInput();
      }
    });

    // Backing unit select change: convert the current value to the new unit
    if (unitSelect) {
      unitSelect.addEventListener('change', function() {
        applyUnitChange(unitSelect.value);
      });
    }

    return container;
  }

  // A shared field for the collapsed four-side row. Keep mixed units,
  // auto and elliptical radii lossless. Each expanded side has its own row.
  function MultiValueInput(property, value, onChange) {
    var single = parseNumericUnit(value);
    if (property === 'margin' && value === 'auto') return NumericSlider(property, value, 'px', onChange);
    if (single) return NumericSlider(property, single.num, single.unit, onChange);
    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;gap:4px';
    var field = TextInput(value, function(next) {
      onChange(next);
      refreshRowForProperty(property);
    });
    field.title = value;
    field.style.minWidth = '0';
    wrap.appendChild(field);
    return wrap;
  }

  // Known enum value lists for CSS properties with discrete options.
  var ENUM_VALUES = {
    'mask-mode': ['match-source', 'alpha', 'luminance'],
    'mask-repeat': ['repeat', 'no-repeat', 'repeat-x', 'repeat-y', 'round', 'space'],
    'display': ['none', 'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid'],
    'position': ['static', 'relative', 'absolute', 'fixed', 'sticky'],
    'text-align': ['left', 'center', 'right', 'justify'],
    'flex-direction': ['row', 'row-reverse', 'column', 'column-reverse'],
    'justify-content': ['flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'space-evenly'],
    'align-items': ['flex-start', 'flex-end', 'center', 'stretch', 'baseline'],
    'align-self': ['auto', 'flex-start', 'flex-end', 'center', 'stretch', 'baseline'],
    'align-content': ['normal', 'flex-start', 'flex-end', 'center', 'space-between', 'space-around', 'stretch'],
    'flex-wrap': ['nowrap', 'wrap', 'wrap-reverse'],
    'overflow': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'overflow-x': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'overflow-y': ['visible', 'hidden', 'scroll', 'auto', 'clip'],
    'visibility': ['visible', 'hidden', 'collapse'],
    'cursor': ['pointer', 'default', 'text', 'move', 'not-allowed', 'grab', 'grabbing', 'zoom-in', 'zoom-out', 'crosshair', 'wait', 'help', 'progress']
  };

  // Dropdown control for enum CSS properties.
  // Renders a styled <select> that fires onChange immediately on selection.
  function DropdownControl(property, value, onChange) {
    var options = ENUM_VALUES[property] || [];

    var select = document.createElement('select');
    select.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'cursor: pointer',
      'width: 100%',
      'box-sizing: border-box'
    ].join(';');

    // Populate options; include the current value even if not in the enum list
    var valueInList = false;
    for (var i = 0; i < options.length; i++) {
      var opt = document.createElement('option');
      opt.value = options[i];
      opt.textContent = options[i];
      if (options[i] === value) {
        opt.selected = true;
        valueInList = true;
      }
      select.appendChild(opt);
    }
    if (!valueInList && value) {
      var customOpt = document.createElement('option');
      customOpt.value = value;
      customOpt.textContent = value;
      customOpt.selected = true;
      select.insertBefore(customOpt, select.firstChild);
    }

    select.addEventListener('focus', function() {
      select.style.borderColor = TOKENS.colors.primary;
    });
    select.addEventListener('blur', function() {
      select.style.borderColor = TOKENS.colors.border;
    });
    select.addEventListener('change', function() {
      if (typeof onChange === 'function') {
        onChange(select.value);
      }
    });

    return select;
  }

  // Plain text input for CSS values that don't match any specific control.
  // Commits on Enter or blur; Escape reverts to the last applied value.
  function TextInput(value, onChange) {
    var lastApplied = value;

    var input = document.createElement('input');
    input.type = 'text';
    input.value = value;
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'width: 100%',
      'box-sizing: border-box',
      'transition: border-color 0.15s ease'
    ].join(';');

    input.setCommittedValue = function(v) { lastApplied = input.value = v; };
    function commit() {
      var v = input.value;
      if (v !== lastApplied) {
        lastApplied = v;
        if (typeof onChange === 'function') {
          onChange(v);
        }
      }
    }

    input.addEventListener('focus', function() {
      input.style.borderColor = TOKENS.colors.primary;
    });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commit();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        commit();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    return input;
  }

  // ---------------------------------------------------------------------------
  // Font picker (spec §3): zero-fetch font discovery, drawing gate, weights,
  // in-panel load confirmation, and stack-preserving selection.
  // ---------------------------------------------------------------------------
  var FONT_GENERIC_LIST = ['serif', 'sans-serif', 'monospace', 'system-ui', 'cursive'];
  var FONT_ALL_GENERICS = {
    'serif': true,
    'sans-serif': true,
    'monospace': true,
    'system-ui': true,
    'cursive': true,
    'fantasy': true,
    'ui-serif': true,
    'ui-sans-serif': true,
    'ui-monospace': true,
    'ui-rounded': true,
    'emoji': true,
    'math': true,
    'fangsong': true
  };
  var FONT_CSS_KEYWORDS = {
    'inherit': true,
    'initial': true,
    'unset': true,
    'revert': true,
    'revert-layer': true
  };
  var FONT_MEASURE_SAMPLE = 'mmmmmmmmmmlli1WQ';
  var FONT_MEASURE_BASES = ['monospace', 'serif', 'sans-serif'];
  var FONT_ELEMENT_CAP = 2000;
  var FONT_WEIGHT_STEPS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

  function stripFontQuotes(name) {
    var s = String(name || '').trim();
    if (s.length >= 2) {
      var first = s.charAt(0);
      var last = s.charAt(s.length - 1);
      if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
        s = s.slice(1, -1);
      }
    }
    return s.trim();
  }

  function normalizeFontKey(name) {
    return stripFontQuotes(name).toLowerCase();
  }

  function isGenericFont(name) {
    return !!FONT_ALL_GENERICS[normalizeFontKey(name)];
  }

  function quoteFontFamily(name) {
    var clean = stripFontQuotes(name);
    if (!clean) return '';
    if (isGenericFont(clean) || /^var\(/i.test(clean) || FONT_CSS_KEYWORDS[clean.toLowerCase()]) {
      return clean;
    }
    if (/^[A-Za-z0-9_-]+$/.test(clean)) {
      return clean;
    }
    return '"' + clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function parseFontStack(stackStr) {
    var s = String(stackStr || '').trim();
    if (!s) return [];
    var parts = [];
    var cur = '';
    var quote = null;
    var depth = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (quote) {
        cur += ch;
        if (ch === '\\' && i + 1 < s.length) {
          i++;
          cur += s.charAt(i);
        } else if (ch === quote) {
          quote = null;
        }
      } else {
        if (ch === '"' || ch === '\'') {
          quote = ch;
          cur += ch;
        } else if (ch === '(') {
          depth++;
          cur += ch;
        } else if (ch === ')') {
          if (depth > 0) depth--;
          cur += ch;
        } else if (ch === ',' && depth === 0) {
          var item = stripFontQuotes(cur);
          if (item) parts.push(item);
          cur = '';
        } else {
          cur += ch;
        }
      }
    }
    var last = stripFontQuotes(cur);
    if (last) parts.push(last);
    return parts;
  }

  function buildFontStack(chosenFamily, currentStack) {
    var cleanChosen = stripFontQuotes(chosenFamily);
    if (!cleanChosen) return String(currentStack || '');
    if (/^var\(/i.test(cleanChosen)) return cleanChosen;
    var chosenKey = cleanChosen.toLowerCase();
    var existing = parseFontStack(currentStack);
    var out = [quoteFontFamily(cleanChosen)];
    var seen = {};
    seen[chosenKey] = true;
    for (var i = 0; i < existing.length; i++) {
      var k = existing[i].toLowerCase();
      if (!k || seen[k] || /^var\(/i.test(existing[i])) continue;
      seen[k] = true;
      out.push(quoteFontFamily(existing[i]));
    }
    return out.join(', ');
  }

  function formatCountWithCommas(n) {
    var str = String(n);
    var out = '';
    var count = 0;
    for (var i = str.length - 1; i >= 0; i--) {
      if (count > 0 && count % 3 === 0) out = ',' + out;
      out = str.charAt(i) + out;
      count++;
    }
    return out;
  }

  function parseWeightRange(desc) {
    var raw = String(desc || '').trim().toLowerCase();
    if (!raw || raw === 'normal') return [400, 400];
    if (raw === 'bold') return [700, 700];
    var parts = raw.split(/\s+/);
    var nums = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === 'normal') nums.push(400);
      else if (p === 'bold') nums.push(700);
      else {
        var n = parseInt(p, 10);
        if (!isNaN(n)) nums.push(n);
      }
    }
    if (nums.length === 0) return [400, 400];
    if (nums.length === 1) return [nums[0], nums[0]];
    return [Math.min(nums[0], nums[1]), Math.max(nums[0], nums[1])];
  }

  function weightMatchesRange(weight, range) {
    return weight >= range[0] && weight <= range[1];
  }

  function normalizeFontStyle(st) {
    var s = String(st || '').trim().toLowerCase();
    if (!s) return 'normal';
    if (s.indexOf('oblique') === 0) return 'oblique';
    return s;
  }

  function sheetDisplayWhere(sheet) {
    if (!sheet || !sheet.href) return '<style>';
    try {
      var u = new URL(sheet.href, window.location.href);
      if (u.origin === window.location.origin) return u.pathname;
      return sheet.href;
    } catch (e) {
      return sheet.href;
    }
  }

  function extractRuleProp(rule, prop) {
    var val = '';
    if (rule && rule.style && typeof rule.style.getPropertyValue === 'function') {
      try { val = rule.style.getPropertyValue(prop); } catch (e) { val = ''; }
    }
    if (val && String(val).trim()) return String(val).trim();
    if (rule && rule.cssText) {
      var re = new RegExp('(?:^|[;{\\s])' + prop + '\\s*:\\s*([^;\\}]+)', 'i');
      var m = rule.cssText.match(re);
      if (m && m[1]) return m[1].trim();
    }
    return '';
  }

  function isAgntDOMNode(el) {
    if (!el) return false;
    if (el.id && el.id.indexOf('__devtool') === 0) return true;
    var page = window.__devtool_page;
    if (page && typeof page.isAgntNode === 'function') {
      try { if (page.isAgntNode(el)) return true; } catch (e) { /* ignore */ }
    }
    return false;
  }

  function collectRootFontTokens() {
    var tokensMap = {};
    var order = [];

    function recordToken(prop, rawVal) {
      if (!prop || prop.indexOf('--font-') !== 0) return;
      var val = String(rawVal || '').trim();
      if (!val) return;
      // Skip obvious non-family font tokens (e.g. --font-size-md: 16px, --font-weight-bold: 700)
      if (/^--font-(size|weight|line|leading|tracking|letter)/.test(prop) &&
          /^-?\d+(\.\d+)?(px|rem|em|%|vw|vh|pt|ch|ex)?$/i.test(val)) {
        return;
      }
      if (!tokensMap[prop]) order.push(prop);
      tokensMap[prop] = val;
    }

    var rootEl = document.documentElement;
    if (rootEl) {
      var rootComputed = null;
      try { rootComputed = getComputedStyle(rootEl); } catch (e) { rootComputed = null; }
      if (rootComputed) {
        for (var ci = 0; ci < rootComputed.length; ci++) {
          var cp = rootComputed[ci];
          if (cp && cp.indexOf('--font-') === 0) {
            recordToken(cp, rootComputed.getPropertyValue(cp));
          }
        }
      }
      if (rootEl.style) {
        for (var si = 0; si < rootEl.style.length; si++) {
          var sp = rootEl.style[si];
          if (sp && sp.indexOf('--font-') === 0) {
            recordToken(sp, rootEl.style.getPropertyValue(sp));
          }
        }
      }

      // Scan readable stylesheets for :root / html rules (jsdom does not
      // always enumerate custom properties on getComputedStyle indices).
      var scanRootRules = function(rules) {
        if (!rules) return;
        for (var ri = 0; ri < rules.length; ri++) {
          var r = rules[ri];
          if (!r) continue;
          if (r.cssRules) {
            scanRootRules(r.cssRules);
            continue;
          }
          if (r.selectorText && r.style) {
            var sels = String(r.selectorText).split(',');
            var isRoot = false;
            for (var sdi = 0; sdi < sels.length; sdi++) {
              var st = sels[sdi].trim();
              if (st === ':root' || st === 'html') { isRoot = true; break; }
            }
            if (isRoot) {
              for (var pi = 0; pi < r.style.length; pi++) {
                var rp = r.style[pi];
                if (rp && rp.indexOf('--font-') === 0) {
                  var resolved = rootComputed ? rootComputed.getPropertyValue(rp).trim() : '';
                  recordToken(rp, resolved || r.style.getPropertyValue(rp));
                }
              }
            }
          }
        }
      };

      var sheets = document.styleSheets || [];
      for (var shi = 0; shi < sheets.length; shi++) {
        try {
          var rules = sheets[shi].cssRules || sheets[shi].rules;
          if (rules) scanRootRules(rules);
        } catch (e) { /* cross-origin sheet */ }
      }
    }

    var result = [];
    for (var oi = 0; oi < order.length; oi++) {
      var name = order[oi];
      result.push({
        kind: 'token',
        name: name,
        value: tokensMap[name],
        cssValue: 'var(' + name + ')'
      });
    }
    return result;
  }

  function createCanvasFontMeasurer() {
    var ctx = null;
    var baseWidths = null;
    var initAttempted = false;

    function ensureInit() {
      if (initAttempted) return !!ctx;
      initAttempted = true;
      try {
        var canvas = document.createElement('canvas');
        if (!canvas || typeof canvas.getContext !== 'function') return false;
        ctx = canvas.getContext('2d');
        if (!ctx || typeof ctx.measureText !== 'function') {
          ctx = null;
          return false;
        }
        baseWidths = {};
        for (var i = 0; i < FONT_MEASURE_BASES.length; i++) {
          var g = FONT_MEASURE_BASES[i];
          ctx.font = '72px ' + g;
          baseWidths[g] = ctx.measureText(FONT_MEASURE_SAMPLE).width;
        }
        return true;
      } catch (e) {
        ctx = null;
        return false;
      }
    }

    return function isInstalled(familyName, matches) {
      var clean = stripFontQuotes(familyName);
      if (!clean || isGenericFont(clean)) return false;
      if (!ensureInit()) return false;
      var escaped = clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      var diffs = 0;
      for (var i = 0; i < FONT_MEASURE_BASES.length; i++) {
        var g = FONT_MEASURE_BASES[i];
        ctx.font = '72px "' + escaped + '", ' + g;
        var w = ctx.measureText(FONT_MEASURE_SAMPLE).width;
        if (w !== baseWidths[g]) diffs++;
        else if (matches) matches[g] = true;
      }
      return diffs >= 2;
    };
  }

  function resolveCrossOriginLinkHref(familyName, unreadableHrefs) {
    var links = document.querySelectorAll ? document.querySelectorAll('link[rel~="stylesheet"][href]') : [];
    var linkHrefs = [];
    for (var li = 0; li < links.length; li++) {
      var h = links[li].href || (links[li].getAttribute ? links[li].getAttribute('href') : '');
      if (h) linkHrefs.push(h);
    }

    var lower = String(familyName || '').toLowerCase();
    var plusForm = lower.replace(/\s+/g, '+');
    var pctForm = encodeURIComponent(familyName || '').toLowerCase();

    function hrefMatchesFamily(href) {
      var lh = String(href || '').toLowerCase();
      return (lower && lh.indexOf(lower) !== -1) ||
        (plusForm && lh.indexOf(plusForm) !== -1) ||
        (pctForm && lh.indexOf(pctForm) !== -1);
    }

    for (var ui = 0; ui < unreadableHrefs.length; ui++) {
      if (hrefMatchesFamily(unreadableHrefs[ui])) return unreadableHrefs[ui];
    }
    for (var lmi = 0; lmi < linkHrefs.length; lmi++) {
      if (hrefMatchesFamily(linkHrefs[lmi])) return linkHrefs[lmi];
    }
    if (unreadableHrefs.length > 0) return unreadableHrefs[0];

    // Prefer a cross-origin <link> href if any exists
    for (var coi = 0; coi < linkHrefs.length; coi++) {
      try {
        var u = new URL(linkHrefs[coi], window.location.href);
        if (u.origin !== window.location.origin) return linkHrefs[coi];
      } catch (e) { /* ignore */ }
    }
    if (linkHrefs.length > 0) return linkHrefs[0];
    return 'cross-origin stylesheet';
  }

  // Discover all font sources without triggering any network request.
  // Never calls FontFace.load(), document.fonts.load(), or document.fonts.check().
  // Never calls canvas measureText for any family that has a FontFace in
  // document.fonts (any face, any status) or a @font-face rule.
  function discoverFontCatalog(currentStack) {
    var tokens = collectRootFontTokens();
    var familyMap = {};
    var familyOrder = [];
    var fontFaceKeys = {}; // families present in document.fonts (any face, any status)
    var candidateNames = [];
    var candidateSeen = {};
    var unreadableHrefs = [];

    function ensureFamily(name) {
      var clean = stripFontQuotes(name);
      if (!clean) return null;
      var key = clean.toLowerCase();
      if (FONT_CSS_KEYWORDS[key] || /^var\(/i.test(clean)) return null;
      if (!familyMap[key]) {
        familyMap[key] = {
          key: key,
          name: clean,
          kind: isGenericFont(clean) ? 'generic' : 'family',
          declared: false,
          installed: isGenericFont(clean),
          faces: [],
          rules: [],
          declaredIn: '',
          fromComputed: false
        };
        familyOrder.push(key);
      }
      return familyMap[key];
    }

    function addCandidate(name) {
      var clean = stripFontQuotes(name);
      if (!clean) return;
      var key = clean.toLowerCase();
      if (isGenericFont(clean) || FONT_CSS_KEYWORDS[key] || /^var\(/i.test(clean)) return;
      if (!candidateSeen[key]) {
        candidateSeen[key] = true;
        candidateNames.push(clean);
      }
    }

    function addCandidatesFromStack(stackStr) {
      var parts = parseFontStack(stackStr);
      for (var i = 0; i < parts.length; i++) {
        addCandidate(parts[i]);
      }
    }

    // Collect candidates from token values and current stack
    for (var ti = 0; ti < tokens.length; ti++) {
      addCandidatesFromStack(tokens[ti].value);
    }
    if (currentStack) addCandidatesFromStack(currentStack);

    // (c) document.fonts entries — read metadata only, NEVER call .load() or .check()
    var docFonts = document.fonts;
    if (docFonts) {
      var handleFace = function(face) {
        if (!face || !face.family) return;
        var clean = stripFontQuotes(face.family);
        if (!clean) return;
        var key = clean.toLowerCase();
        fontFaceKeys[key] = true;
        var entry = ensureFamily(clean);
        if (!entry) return;
        entry.declared = true;
        entry.faces.push({
          weight: String(face.weight || '400'),
          weightRange: parseWeightRange(face.weight || '400'),
          style: normalizeFontStyle(face.style || 'normal'),
          status: String(face.status || 'unloaded'),
          unicodeRange: String(face.unicodeRange || '')
        });
      };

      try {
        if (typeof docFonts.forEach === 'function') {
          docFonts.forEach(handleFace);
        } else if (typeof Symbol !== 'undefined' && docFonts[Symbol.iterator]) {
          var iter = docFonts[Symbol.iterator]();
          var step;
          while (!(step = iter.next()).done) {
            handleFace(step.value);
          }
        } else if (typeof docFonts.length === 'number') {
          for (var dfi = 0; dfi < docFonts.length; dfi++) {
            handleFace(docFonts[dfi]);
          }
        }
      } catch (e) { /* ignore malformed stub */ }
    }

    // (a) Readable @font-face rules + stylesheet font-family stacks
    var sheets = document.styleSheets || [];
    var walkRules = function(rules, sheetWhere) {
      if (!rules) return;
      for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        if (!rule) continue;
        var isFontFace = (rule.type === 5) ||
          (typeof CSSFontFaceRule !== 'undefined' && rule instanceof CSSFontFaceRule) ||
          (!rule.selectorText && rule.cssText && /^\s*@font-face\b/i.test(rule.cssText));
        if (isFontFace) {
          var fam = stripFontQuotes(extractRuleProp(rule, 'font-family'));
          if (fam) {
            var entry = ensureFamily(fam);
            if (entry) {
              entry.declared = true;
              if (!entry.declaredIn) entry.declaredIn = sheetWhere;
              var wt = extractRuleProp(rule, 'font-weight') || '400';
              var st = extractRuleProp(rule, 'font-style') || 'normal';
              entry.rules.push({
                weight: wt,
                weightRange: parseWeightRange(wt),
                style: normalizeFontStyle(st),
                where: sheetWhere
              });
            }
          }
          continue;
        }
        if (rule.cssRules) {
          walkRules(rule.cssRules, sheetWhere);
        }
        if (rule.style && typeof rule.style.getPropertyValue === 'function') {
          var ff = rule.style.getPropertyValue('font-family');
          if (ff) addCandidatesFromStack(ff);
        }
      }
    };

    for (var shi = 0; shi < sheets.length; shi++) {
      var sheet = sheets[shi];
      var rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (e) {
        var uh = sheet.href || (sheet.ownerNode && sheet.ownerNode.getAttribute && sheet.ownerNode.getAttribute('href')) || '';
        if (uh) unreadableHrefs.push(uh);
        continue;
      }
      if (rules) {
        walkRules(rules, sheetDisplayWhere(sheet));
      }
    }

    // (b) First family of computed font-family of up to 2,000 elements (document order)
    var allNodes = document.querySelectorAll ? document.querySelectorAll('*') : [];
    var pageElements = [];
    for (var ni = 0; ni < allNodes.length; ni++) {
      if (!isAgntDOMNode(allNodes[ni])) {
        pageElements.push(allNodes[ni]);
      }
    }
    var totalElements = pageElements.length;
    var capped = totalElements > FONT_ELEMENT_CAP;
    var scanLimit = capped ? FONT_ELEMENT_CAP : totalElements;

    for (var ei = 0; ei < scanLimit; ei++) {
      var el = pageElements[ei];
      var compFF = '';
      try {
        compFF = rowStyle(el).getPropertyValue('font-family');
      } catch (e) { compFF = ''; }
      if (!compFF) continue;
      var parsed = parseFontStack(compFF);
      if (parsed.length > 0) {
        var firstFam = parsed[0];
        var firstKey = firstFam.toLowerCase();
        if (!isGenericFont(firstFam) && !FONT_CSS_KEYWORDS[firstKey] && !/^var\(/i.test(firstFam)) {
          addCandidate(firstFam);
          if (familyMap[firstKey]) {
            familyMap[firstKey].fromComputed = true;
          }
        }
        for (var pi = 1; pi < parsed.length; pi++) {
          addCandidate(parsed[pi]);
        }
      }
    }

    // (d) Canvas installed-font check ONLY for names with NO FontFace in
    // document.fonts (any face, any status) and NO @font-face rule.
    var measureInstalled = createCanvasFontMeasurer();
    for (var ci = 0; ci < candidateNames.length; ci++) {
      var cand = candidateNames[ci];
      var ckey = cand.toLowerCase();
      if (fontFaceKeys[ckey]) continue;
      if (familyMap[ckey] && familyMap[ckey].declared) continue;
      var matches = {};
      if (measureInstalled(cand, matches)) {
        var instEntry = ensureFamily(cand);
        if (instEntry) {
          instEntry.installed = true;
          instEntry.genericMatches = matches;
        }
      }
    }

    // Fill declaredIn for cross-origin declared families (present in document.fonts
    // but not in any readable @font-face rule).
    for (var fi = 0; fi < familyOrder.length; fi++) {
      var fe = familyMap[familyOrder[fi]];
      if (fe && fe.declared && !fe.declaredIn) {
        fe.declaredIn = resolveCrossOriginLinkHref(fe.name, unreadableHrefs);
      }
    }

    // (e) Generic families
    for (var gi = 0; gi < FONT_GENERIC_LIST.length; gi++) {
      ensureFamily(FONT_GENERIC_LIST[gi]);
    }

    // Build ordered, deduplicated list:
    // 1. --font-* tokens
    // 2. Named families (declared or installed; neither declared nor installed is omitted)
    // 3. Generic families
    var namedFamilies = [];
    var genericFamilies = [];
    for (var oi = 0; oi < familyOrder.length; oi++) {
      var ent = familyMap[familyOrder[oi]];
      if (!ent) continue;
      if (ent.kind === 'generic') {
        genericFamilies.push(ent);
      } else if (ent.declared || ent.installed) {
        namedFamilies.push(ent);
      }
    }

    return {
      tokens: tokens,
      families: namedFamilies,
      generics: genericFamilies,
      familyMap: familyMap,
      fontFaceKeys: fontFaceKeys,
      unreadableHrefs: unreadableHrefs,
      measureInstalled: measureInstalled,
      totalElements: totalElements,
      scannedElements: scanLimit,
      capped: capped
    };
  }

  function isFontWeightDeclared(entry, weight) {
    if (!entry || !entry.declared) return true;
    for (var i = 0; i < entry.faces.length; i++) {
      if (weightMatchesRange(weight, entry.faces[i].weightRange)) return true;
    }
    for (var j = 0; j < entry.rules.length; j++) {
      if (weightMatchesRange(weight, entry.rules[j].weightRange)) return true;
    }
    return false;
  }

  function isFontWeightLoaded(entry, weight, style) {
    if (!entry) return false;
    var wantStyle = normalizeFontStyle(style || 'normal');
    if (entry.kind === 'generic') return true;
    if (entry.declared) {
      if (!entry.faces || entry.faces.length === 0) return false;
      var matched = 0;
      for (var i = 0; i < entry.faces.length; i++) {
        var f = entry.faces[i];
        if (weightMatchesRange(weight, f.weightRange) && f.style === wantStyle) {
          matched++;
          if (f.status !== 'loaded') return false;
        }
      }
      return matched > 0;
    }
    return !!entry.installed;
  }

  function canDrawInOwnFace(entry, weight, style) {
    if (!entry) return false;
    if (entry.kind === 'generic') return true;
    if (entry.declared) {
      return isFontWeightLoaded(entry, weight, style);
    }
    return !!entry.installed;
  }

  function allFontFacesLoaded(entry) {
    if (!entry) return false;
    if (entry.kind === 'generic') return true;
    if (!entry.declared) return !!entry.installed;
    if (!entry.faces || entry.faces.length === 0) return false;
    for (var i = 0; i < entry.faces.length; i++) {
      if (entry.faces[i].status !== 'loaded') return false;
    }
    return true;
  }

  // Font picker control for font-family rows.
  // Shows the current font stack text input + an "Aa ▾" button that opens the
  // zero-fetch picker popover placed with placeMenu().
  function FontPicker(value, onChange) {
    var lastApplied = String(value || '');

    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var input = document.createElement('input');
    input.type = 'text';
    input.value = lastApplied;
    input.title = lastApplied;
    input.setAttribute('data-font-stack-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box',
      'transition: border-color 0.15s ease'
    ].join(';');

    var fontBtn = document.createElement('button');
    fontBtn.type = 'button';
    fontBtn.setAttribute('data-font-button', '1');
    fontBtn.setAttribute('aria-haspopup', 'listbox');
    fontBtn.setAttribute('aria-expanded', 'false');
    fontBtn.textContent = 'Aa \u25be';
    fontBtn.title = 'Choose font family';
    fontBtn.style.cssText = [
      'font-size: 11px',
      'font-weight: 500',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap',
      'line-height: 1.4'
    ].join(';');

    wrap.appendChild(input);
    wrap.appendChild(fontBtn);

    var openPicker = null;
    var outsideDownHandler = null;
    var rowNoticeEl = null;

    function showRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) {
        rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      }
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-font-notice', '1');
      rowNoticeEl.setAttribute('role', 'alert');
      rowNoticeEl.textContent = msg;
      rowNoticeEl.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'margin-top: 4px',
        'line-height: 1.35',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      if (wrap.parentNode) {
        wrap.parentNode.appendChild(rowNoticeEl);
      }
      var toast = window.__devtool_toast;
      if (toast && typeof toast.show === 'function') {
        try { toast.show({ type: 'warning', title: 'Font not available', message: msg }); } catch (e) { /* ignore */ }
      }
    }

    function clearRowNotice() {
      if (rowNoticeEl && rowNoticeEl.parentNode) {
        rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      }
      rowNoticeEl = null;
    }

    function commitStackValue(newVal, opts) {
      clearRowNotice();
      lastApplied = newVal;
      input.value = newVal;
      input.title = newVal;
      if (typeof onChange === 'function') {
        onChange(newVal, opts || { commitStep: true });
      }
    }

    function refuseUndeclaredFamily(name, noticeHost) {
      var msg = '"' + name + '" is not declared on this page or installed. Load it first or add it as a fallback in the stack text.';
      if (noticeHost) {
        noticeHost.textContent = msg;
        noticeHost.style.display = 'block';
      } else {
        showRowNotice(msg);
      }
      var toast = window.__devtool_toast;
      if (toast && typeof toast.show === 'function') {
        try { toast.show({ type: 'warning', title: 'Font not available', message: msg }); } catch (e) { /* ignore */ }
      }
    }

    function commitTypedStack() {
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v) {
        input.value = lastApplied;
        return;
      }
      // Allow var(--...) and CSS keywords directly
      if (/^var\(/i.test(v) || FONT_CSS_KEYWORDS[v.toLowerCase()]) {
        commitStackValue(v, { commitStep: true });
        return;
      }
      var parts = parseFontStack(v);
      // If a single family name was typed (not a multi-family fallback stack),
      // verify it is declared, installed, or generic.
      if (parts.length === 1) {
        var singleName = parts[0];
        var singleKey = singleName.toLowerCase();
        if (!isGenericFont(singleName)) {
          var cat = discoverFontCatalog(lastApplied);
          var existing = cat.familyMap[singleKey];
          if (existing && existing.declared) {
            if (!allFontFacesLoaded(existing)) {
              // Require in-panel confirm for unloaded declared family
              input.value = lastApplied;
              openFontPicker(existing);
              return;
            }
            commitStackValue(buildFontStack(existing.name, lastApplied), { commitStep: true });
            return;
          }
          if (!existing || !existing.installed) {
            if (!cat.fontFaceKeys[singleKey] && cat.measureInstalled(singleName)) {
              commitStackValue(quoteFontFamily(singleName), { commitStep: true });
              return;
            }
            input.value = lastApplied;
            refuseUndeclaredFamily(singleName, null);
            return;
          }
        }
      }
      commitStackValue(v, { commitStep: true });
    }

    input.addEventListener('focus', function() {
      input.style.borderColor = TOKENS.colors.primary;
    });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitTypedStack();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedStack();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        clearRowNotice();
        input.blur();
      }
    });

    function closeFontPicker(restoreFocus) {
      if (!openPicker) return;
      var p = openPicker;
      openPicker = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-font-picker');
      }
      fontBtn.setAttribute('aria-expanded', 'false');
      if (state.activeMenuCloser === closeFontPicker) {
        state.activeMenuCloser = null;
      }
      if (restoreFocus && typeof fontBtn.focus === 'function') {
        try { fontBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    function openFontPicker(initialConfirmEntry) {
      if (openPicker && !initialConfirmEntry) {
        closeFontPicker(true);
        return;
      }
      if (openPicker) {
        closeFontPicker(false);
      }
      if (typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var currentStack = lastApplied;
      var catalog = discoverFontCatalog(currentStack);

      // Determine starting preview weight from selected element (default 400)
      var activeWeight = 400;
      if (state.selectedElement) {
        try {
          var cw = parseInt(rowStyle(state.selectedElement).getPropertyValue('font-weight'), 10);
          if (!isNaN(cw) && cw >= 100 && cw <= 900) {
            activeWeight = Math.round(cw / 100) * 100;
          }
        } catch (e) { /* ignore */ }
      }
      var activeStyle = 'normal';

      var picker = document.createElement('div');
      picker.setAttribute('data-font-picker', '1');
      picker.setAttribute('role', 'dialog');
      picker.setAttribute('aria-label', 'Font family picker');
      picker.tabIndex = -1;
      picker.style.cssText = [
        'position: fixed',
        'z-index: ' + (SE_Z.panel + 1),
        'background: ' + TOKENS.colors.surface,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'box-shadow: 0 6px 20px rgba(0,0,0,0.18)',
        'padding: 8px',
        'width: 280px',
        'max-height: 360px',
        'display: flex',
        'flex-direction: column',
        'gap: 6px',
        'box-sizing: border-box',
        'outline: none',
        'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        'font-size: 12px',
        'color: ' + TOKENS.colors.text
      ].join(';');

      var header = document.createElement('div');
      header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;flex:none';
      var title = document.createElement('strong');
      title.textContent = 'Font family';
      header.appendChild(title);
      popoverClose(header, closeFontPicker);
      picker.appendChild(header);

      // Search / type-a-family row
      var searchRow = document.createElement('div');
      searchRow.style.cssText = 'display: flex; gap: 4px; align-items: center; flex-shrink: 0;';

      var searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.placeholder = 'Filter or type font name...';
      searchInput.setAttribute('data-font-search', '1');
      searchInput.setAttribute('aria-label', 'Filter or type font name');
      searchInput.style.cssText = [
        'flex: 1',
        'min-width: 0',
        'font-size: 12px',
        'padding: 4px 6px',
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.text,
        'outline: none',
        'box-sizing: border-box'
      ].join(';');

      var applyTypedBtn = document.createElement('button');
      applyTypedBtn.type = 'button';
      applyTypedBtn.setAttribute('data-font-apply-typed', '1');
      applyTypedBtn.textContent = 'Use';
      applyTypedBtn.style.cssText = [
        'font-size: 11px',
        'padding: 4px 8px',
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surfaceAlt,
        'color: ' + TOKENS.colors.text,
        'cursor: pointer',
        'flex-shrink: 0'
      ].join(';');

      searchRow.appendChild(searchInput);
      searchRow.appendChild(applyTypedBtn);
      picker.appendChild(searchRow);

      // In-panel notice banner (for refused families)
      var noticeEl = document.createElement('div');
      noticeEl.setAttribute('data-font-notice', '1');
      noticeEl.setAttribute('role', 'alert');
      noticeEl.style.cssText = [
        'display: none',
        'padding: 6px 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: #fef2f2',
        'border: 1px solid ' + TOKENS.colors.error,
        'color: ' + TOKENS.colors.error,
        'font-size: 11px',
        'line-height: 1.35',
        'flex-shrink: 0'
      ].join(';');
      picker.appendChild(noticeEl);

      // In-panel confirm banner (never window.confirm)
      var confirmEl = document.createElement('div');
      confirmEl.setAttribute('data-font-confirm', '1');
      confirmEl.style.cssText = [
        'display: none',
        'padding: 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surfaceAlt,
        'border: 1px solid ' + TOKENS.colors.primary,
        'font-size: 11px',
        'line-height: 1.4',
        'flex-shrink: 0'
      ].join(';');

      var confirmMsgEl = document.createElement('div');
      confirmMsgEl.setAttribute('data-font-confirm-message', '1');
      confirmMsgEl.style.cssText = 'margin-bottom: 6px; color: ' + TOKENS.colors.text + ';';
      confirmEl.appendChild(confirmMsgEl);

      var confirmActions = document.createElement('div');
      confirmActions.style.cssText = 'display: flex; gap: 6px; justify-content: flex-end;';

      var confirmNoBtn = document.createElement('button');
      confirmNoBtn.type = 'button';
      confirmNoBtn.setAttribute('data-font-confirm-no', '1');
      confirmNoBtn.textContent = 'Cancel';
      confirmNoBtn.style.cssText = [
        'font-size: 11px',
        'padding: 3px 8px',
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.text,
        'cursor: pointer'
      ].join(';');

      var confirmYesBtn = document.createElement('button');
      confirmYesBtn.type = 'button';
      confirmYesBtn.setAttribute('data-font-confirm-yes', '1');
      confirmYesBtn.textContent = 'Yes';
      confirmYesBtn.style.cssText = [
        'font-size: 11px',
        'padding: 3px 10px',
        'border: none',
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.primary,
        'color: ' + TOKENS.colors.textInverse,
        'font-weight: 600',
        'cursor: pointer'
      ].join(';');

      confirmActions.appendChild(confirmNoBtn);
      confirmActions.appendChild(confirmYesBtn);
      confirmEl.appendChild(confirmActions);
      picker.appendChild(confirmEl);

      var pendingConfirm = null;

      function hideConfirm() {
        pendingConfirm = null;
        confirmEl.style.display = 'none';
        confirmMsgEl.textContent = '';
      }

      function showConfirmForFamily(entry) {
        noticeEl.style.display = 'none';
        var where = entry.declaredIn || resolveCrossOriginLinkHref(entry.name, catalog.unreadableHrefs);
        var msg = 'Using ' + entry.name + ' makes the browser load it (declared in ' + where + '). Use it?';
        pendingConfirm = {
          entry: entry,
          where: where
        };
        confirmMsgEl.textContent = msg;
        confirmEl.style.display = 'block';
      }

      confirmNoBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        hideConfirm();
      });

      confirmYesBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (!pendingConfirm) return;
        var chosen = pendingConfirm.entry;
        var where = pendingConfirm.where;
        hideConfirm();
        var nextStack = buildFontStack(chosen.name, currentStack);
        var note = chosen.name + ' is declared in ' + where + ' and was loaded for this preview';
        commitStackValue(nextStack, { fontNote: note, commitStep: true });
        closeFontPicker(true);
      });

      // Weight strip (100-900)
      var weightSection = document.createElement('div');
      weightSection.setAttribute('data-font-weights', '1');
      weightSection.style.cssText = 'display: flex; flex-direction: column; gap: 3px; flex-shrink: 0;';

      var weightFamilyLabel = document.createElement('div');
      weightFamilyLabel.setAttribute('data-font-weight-family', '1');
      weightFamilyLabel.style.cssText = 'font-size:11px;color:' + TOKENS.colors.textMuted +
        ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      weightSection.appendChild(weightFamilyLabel);

      var weightStrip = document.createElement('div');
      weightStrip.setAttribute('role', 'group');
      weightStrip.setAttribute('aria-label', 'Preview weight');
      weightStrip.style.cssText = 'display:flex;flex-wrap:wrap;row-gap:3px';
      var more = ui.button('More', function() {
        expandedWeights = !expandedWeights;
        renderWeightStrip(inspectedEntry);
      });
      more.setAttribute('data-font-more', '');
      var expandedWeights = false;
      var weightBtns = {};

      // Track which family the weight strip currently inspects
      var stack = parseFontStack(currentStack);
      var rendered = null;
      for (var si = 0; si < stack.length; si++) {
        var candidate = catalog.familyMap[stack[si].toLowerCase()];
        if (canDrawInOwnFace(candidate, activeWeight, activeStyle)) {
          rendered = candidate;
          break;
        }
      }
      // Canvas exposes metrics, not a platform font name. Prefer a unique
      // installed match already measured on this page, otherwise keep the generic.
      if (rendered && rendered.kind === 'generic') {
        var matching = catalog.families.filter(function(family) {
          return family.genericMatches && family.genericMatches[rendered.key];
        });
        if (matching.length === 1) rendered = matching[0];
      }
      var inspectedEntry = rendered;
      var fallback = si > 0 && stack.length ? stack[0] + ' unavailable · ' : '';

      var listEl = document.createElement('div');
      listEl.setAttribute('role', 'listbox');
      listEl.setAttribute('data-font-list', '1');
      listEl.style.cssText = [
        'flex: 1',
        'min-height: 0',
        'overflow-y: auto',
        'display: flex',
        'flex-direction: column',
        'gap: 2px'
      ].join(';');

      function renderWeightStrip(entry) {
        if (entry && entry !== inspectedEntry) expandedWeights = false;
        inspectedEntry = entry || inspectedEntry;
        weightFamilyLabel.textContent = inspectedEntry ?
          (inspectedEntry === rendered ? 'renders as ' : 'preview ') + inspectedEntry.name : 'browser default';
        if (inspectedEntry === rendered && fallback) weightFamilyLabel.textContent = fallback + weightFamilyLabel.textContent;
        weightFamilyLabel.title = weightFamilyLabel.textContent;
        var extras = false;
        for (var wi = 0; wi < FONT_WEIGHT_STEPS.length; wi++) {
          var w = FONT_WEIGHT_STEPS[wi];
          var btn = weightBtns[w];
          if (!btn) continue;
          var isSel = (w === activeWeight);
          var extra = inspectedEntry && inspectedEntry.declared ? !isFontWeightDeclared(inspectedEntry, w) :
            !isSel && w !== 400 && w !== 700;
          if (extra) extras = true;
          btn.hidden = extra && !expandedWeights;
          btn.setAttribute('aria-pressed', String(isSel));
          btn.innerHTML = '';

          var numSpan = document.createElement('span');
          numSpan.textContent = String(w);
          btn.appendChild(numSpan);

          btn.removeAttribute('data-weight-state');
          btn.removeAttribute('aria-disabled');

          if (inspectedEntry && inspectedEntry.declared) {
            var declared = isFontWeightDeclared(inspectedEntry, w);
            if (!declared) {
              btn.disabled = true;
              btn.setAttribute('aria-disabled', 'true');
              btn.setAttribute('data-weight-state', 'undeclared');
              btn.title = 'not declared; the browser would fake it';
              btn.style.fontFamily = 'system-ui';
              btn.style.fontWeight = '400';
              btn.style.opacity = '0.35';
              btn.style.cursor = 'not-allowed';
              btn.style.background = 'transparent';
              btn.style.borderColor = TOKENS.colors.border;
            } else {
              btn.disabled = false;
              btn.style.opacity = '1';
              btn.style.cursor = 'pointer';
              var loaded = isFontWeightLoaded(inspectedEntry, w, activeStyle);
              if (loaded) {
                btn.setAttribute('data-weight-state', 'loaded');
                btn.title = String(w);
                btn.style.fontFamily = quoteFontFamily(inspectedEntry.name) + ', system-ui';
                btn.style.fontWeight = String(w);
              } else {
                btn.setAttribute('data-weight-state', 'unloaded');
                btn.title = w + ' \u2014 loads when used';
                btn.style.fontFamily = 'system-ui';
                btn.style.fontWeight = '400';
                var dotTag = document.createElement('span');
                dotTag.setAttribute('data-weight-unloaded-label', '1');
                dotTag.textContent = '\u2193';
                dotTag.style.cssText = 'font-size: 8px; display: block; line-height: 1; color: ' + TOKENS.colors.textMuted + ';';
                btn.appendChild(dotTag);
              }
              btn.style.background = isSel ? TOKENS.colors.surfaceAlt : 'transparent';
              btn.style.borderColor = isSel ? TOKENS.colors.primary : TOKENS.colors.border;
            }
          } else {
            // Installed system family or generic: every weight enabled
            btn.disabled = false;
            btn.setAttribute('data-weight-state', 'system');
            btn.title = 'system font: depends on the weights installed on this machine';
            btn.style.opacity = '1';
            btn.style.cursor = 'pointer';
            if (inspectedEntry) {
              btn.style.fontFamily = inspectedEntry.kind === 'generic'
                ? inspectedEntry.name
                : quoteFontFamily(inspectedEntry.name) + ', system-ui';
            } else {
              btn.style.fontFamily = 'system-ui';
            }
            btn.style.fontWeight = String(w);
            btn.style.background = isSel ? TOKENS.colors.surfaceAlt : 'transparent';
            btn.style.borderColor = isSel ? TOKENS.colors.primary : TOKENS.colors.border;
          }
        }
        more.hidden = !extras;
        more.textContent = expandedWeights ? 'Less' : 'More';
        more.setAttribute('aria-expanded', String(expandedWeights));
      }

      for (var wi = 0; wi < FONT_WEIGHT_STEPS.length; wi++) {
        (function(w) {
          var wb = document.createElement('button');
          wb.type = 'button';
          wb.setAttribute('data-font-weight', String(w));
          wb.style.cssText = [
            'flex: 1', 'margin-right:-1px',
            'min-width: 24px',
            'min-height: 24px',
            'padding: 3px 1px',
            'font-size: 12px',
            'border: 1px solid ' + TOKENS.colors.border,
            'border-radius: 0',
            'background: transparent',
            'color: ' + TOKENS.colors.text,
            'text-align: center',
            'line-height: 1.1',
            'box-sizing: border-box'
          ].join(';');
          wb.addEventListener('click', function(ev) {
            ev.stopPropagation();
            if (wb.disabled) return;
            activeWeight = w;
            renderWeightStrip(inspectedEntry);
            renderFamilyList(searchInput.value);
          });
          weightBtns[w] = wb;
          weightStrip.appendChild(wb);
        })(FONT_WEIGHT_STEPS[wi]);
      }

      weightStrip.appendChild(more);
      weightSection.appendChild(weightStrip);
      picker.appendChild(weightSection);
      listEl.setAttribute('data-popover-scroll', '');
      picker.appendChild(listEl);

      function chooseFamilyEntry(entry) {
        if (!entry) return;
        noticeEl.style.display = 'none';
        if (entry.kind === 'generic' || (entry.installed && !entry.declared) || (entry.declared && allFontFacesLoaded(entry))) {
          var nextStack = buildFontStack(entry.name, currentStack);
          commitStackValue(nextStack, { commitStep: true });
          closeFontPicker(true);
          return;
        }
        if (entry.declared) {
          showConfirmForFamily(entry);
          return;
        }
        refuseUndeclaredFamily(entry.name, noticeEl);
      }

      function chooseTokenEntry(tok) {
        noticeEl.style.display = 'none';
        commitStackValue(tok.cssValue, { commitStep: true });
        closeFontPicker(true);
      }

      function submitTypedFamily() {
        var raw = stripFontQuotes(searchInput.value);
        if (!raw) return;
        hideConfirm();
        // Match a --font-* token by name
        if (raw.indexOf('--font-') === 0) {
          for (var ti = 0; ti < catalog.tokens.length; ti++) {
            if (catalog.tokens[ti].name === raw) {
              chooseTokenEntry(catalog.tokens[ti]);
              return;
            }
          }
        }
        var key = raw.toLowerCase();
        var existing = catalog.familyMap[key];
        if (existing) {
          if (existing.kind === 'generic' || existing.declared || existing.installed) {
            chooseFamilyEntry(existing);
            return;
          }
        }
        // Check installed ONLY if it has no FontFace in document.fonts
        if (!catalog.fontFaceKeys[key] && catalog.measureInstalled(raw)) {
          var instObj = {
            key: key,
            name: raw,
            kind: 'family',
            declared: false,
            installed: true,
            faces: [],
            rules: []
          };
          chooseFamilyEntry(instObj);
          return;
        }
        refuseUndeclaredFamily(raw, noticeEl);
      }

      function renderFamilyList(filterText) {
        var q = String(filterText || '').trim().toLowerCase();
        listEl.innerHTML = '';

        // 1. --font-* tokens first
        for (var ti = 0; ti < catalog.tokens.length; ti++) {
          (function(tok) {
            if (q && tok.name.toLowerCase().indexOf(q) === -1 && tok.value.toLowerCase().indexOf(q) === -1) return;
            var item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'option');
            item.setAttribute('data-font-option', tok.name);
            item.setAttribute('data-font-kind', 'token');
            item.style.cssText = [
              'display: flex',
              'align-items: center',
              'justify-content: space-between',
              'gap: 6px',
              'width: 100%',
              'padding: 5px 6px',
              'border: none',
              'border-radius: 4px',
              'background: transparent',
              'color: ' + TOKENS.colors.text,
              'cursor: pointer',
              'text-align: left',
              'box-sizing: border-box'
            ].join(';');

            var leftSpan = document.createElement('span');
            leftSpan.textContent = tok.name;
            // Only preview token value in its own face if its first family passes the drawing gate
            var tokFirst = parseFontStack(tok.value)[0];
            var tokEntry = tokFirst ? catalog.familyMap[tokFirst.toLowerCase()] : null;
            var tokPreviewFont = (tokEntry && canDrawInOwnFace(tokEntry, activeWeight, activeStyle))
              ? (tokEntry.kind === 'generic' ? tokEntry.name : quoteFontFamily(tokEntry.name) + ', system-ui')
              : 'system-ui';
            leftSpan.style.cssText = 'font-family: ' + tokPreviewFont + '; font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';

            var badge = document.createElement('span');
            badge.textContent = 'token';
            badge.style.cssText = 'font-size: 10px; color: ' + TOKENS.colors.primary + '; flex-shrink: 0;';

            item.appendChild(leftSpan);
            item.appendChild(badge);
            item.addEventListener('mouseenter', function() {
              item.style.background = TOKENS.colors.surfaceAlt;
              if (tokEntry) renderWeightStrip(tokEntry);
            });
            item.addEventListener('mouseleave', function() {
              item.style.background = 'transparent';
            });
            item.addEventListener('click', function(ev) {
              ev.stopPropagation();
              chooseTokenEntry(tok);
            });
            listEl.appendChild(item);
          })(catalog.tokens[ti]);
        }

        // 2. Named families (declared or installed) + 3. Generics
        var combined = catalog.families.concat(catalog.generics);
        for (var fi = 0; fi < combined.length; fi++) {
          (function(entry) {
            if (q && entry.name.toLowerCase().indexOf(q) === -1) return;
            var ownFace = canDrawInOwnFace(entry, activeWeight, activeStyle);
            var item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'option');
            item.setAttribute('data-font-option', entry.name);
            item.setAttribute('data-font-kind', entry.kind);
            item.setAttribute('data-font-drawn', ownFace ? 'own' : 'fallback');
            item.style.cssText = [
              'display: flex',
              'align-items: center',
              'justify-content: space-between',
              'gap: 6px',
              'width: 100%',
              'padding: 5px 6px',
              'border: none',
              'border-radius: 4px',
              'background: transparent',
              'color: ' + TOKENS.colors.text,
              'cursor: pointer',
              'text-align: left',
              'box-sizing: border-box'
            ].join(';');

            var sampleSpan = document.createElement('span');
            sampleSpan.setAttribute('data-font-sample', '1');
            item.style.height = '32px';
            item.style.flex = '0 0 32px';
            sampleSpan.textContent = entry.name + '   Aa 123';
            if (ownFace) {
              sampleSpan.style.fontFamily = entry.kind === 'generic'
                ? entry.name
                : quoteFontFamily(entry.name) + ', system-ui';
              sampleSpan.style.fontWeight = String(activeWeight);
            } else {
              // Drawing gate: NEVER assign an unloaded declared family to DOM fontFamily.
              sampleSpan.style.fontFamily = 'system-ui';
              sampleSpan.style.fontWeight = '400';
            }
            sampleSpan.style.fontSize = '13px';
            sampleSpan.style.overflow = 'hidden';
            sampleSpan.style.textOverflow = 'ellipsis';
            sampleSpan.style.whiteSpace = 'nowrap';

            item.appendChild(sampleSpan);

            if (!ownFace) {
              var statusBadge = document.createElement('span');
              statusBadge.setAttribute('data-font-status', 'loads-when-used');
              statusBadge.textContent = 'loads when used';
              statusBadge.style.cssText = 'font-size: 10px; color: ' + TOKENS.colors.textMuted + '; flex-shrink: 0; font-family: system-ui;';
              item.appendChild(statusBadge);
            } else if (entry.kind === 'generic') {
              var genBadge = document.createElement('span');
              genBadge.textContent = 'generic';
              genBadge.style.cssText = 'font-size: 10px; color: ' + TOKENS.colors.textMuted + '; flex-shrink: 0; font-family: system-ui;';
              item.appendChild(genBadge);
            }

            item.addEventListener('mouseenter', function() {
              item.style.background = TOKENS.colors.surfaceAlt;
              renderWeightStrip(entry);
            });
            item.addEventListener('focus', function() {
              renderWeightStrip(entry);
            });
            item.addEventListener('mouseleave', function() {
              item.style.background = 'transparent';
            });
            item.addEventListener('click', function(ev) {
              ev.stopPropagation();
              renderWeightStrip(entry);
              chooseFamilyEntry(entry);
            });
            listEl.appendChild(item);
          })(combined[fi]);
        }
      }

      searchInput.addEventListener('input', function() {
        noticeEl.style.display = 'none';
        renderFamilyList(searchInput.value);
      });
      searchInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          submitTypedFamily();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (pendingConfirm) hideConfirm();
          else closeFontPicker(true);
        }
      });
      applyTypedBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        submitTypedFamily();
      });

      renderWeightStrip(inspectedEntry);
      renderFamilyList('');

      // Footer (cap notice when > 2,000 elements)
      var footerEl = document.createElement('div');
      footerEl.setAttribute('data-font-footer', '1');
      footerEl.style.cssText = [
        'font-size: 10px',
        'color: ' + TOKENS.colors.textMuted,
        'border-top: 1px solid ' + TOKENS.colors.border,
        'padding-top: 4px',
        'flex-shrink: 0',
        'display: ' + (catalog.capped ? 'block' : 'none')
      ].join(';');
      if (catalog.capped) {
        footerEl.textContent = 'Read 2,000 of ' + formatCountWithCommas(catalog.totalElements) + ' elements';
      }
      picker.appendChild(footerEl);

      picker.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (pendingConfirm) hideConfirm();
          else closeFontPicker(true);
        }
      });
      picker._closeMenu = function() { closeFontPicker(true); };

      var hostPanel = (fontBtn && fontBtn.closest && fontBtn.closest('#__devtool-style-panel')) ||
        (state.panel && fontBtn && state.panel.contains(fontBtn) ? state.panel : null);
      var pickerHost = hostPanel || (fontBtn && fontBtn.isConnected ? document.body : wrap);
      pickerHost.appendChild(picker);

      openPicker = picker;
      state.activeMenuCloser = closeFontPicker;
      fontBtn.setAttribute('aria-expanded', 'true');

      // placeMenu reveals the row (folded section, hidden defaults, scrolled
      // away) before placing the picker against it.
      placeMenu(fontBtn, picker, hostPanel || state.panel);

      if (initialConfirmEntry) {
        showConfirmForFamily(initialConfirmEntry);
      }

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-font-picker', function() {
          closeFontPicker(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(picker) !== -1 || path.indexOf(fontBtn) !== -1) return;
        } else if (picker.contains(e.target) || fontBtn.contains(e.target)) {
          return;
        }
        closeFontPicker(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    fontBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      openFontPicker(null);
    });

    return wrap;
  }

  // ---------------------------------------------------------------------------
  // E2a: Shared visual-editor base — CSS Syntax Level 3 tokenizer, shadow
  // parser/serialiser, open guard, emit guard, and per-element shadow models.
  // ---------------------------------------------------------------------------

  function cssIsDigit(ch) {
    return ch >= '0' && ch <= '9';
  }

  function cssIsHexDigit(ch) {
    return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
  }

  function cssIsWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
  }

  function cssIsNewline(ch) {
    return ch === '\n' || ch === '\r' || ch === '\f';
  }

  function cssIsIdentStartChar(ch) {
    if (!ch) return false;
    var code = ch.charCodeAt(0);
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code >= 128;
  }

  function cssIsIdentChar(ch) {
    if (!ch) return false;
    return cssIsIdentStartChar(ch) || cssIsDigit(ch) || ch === '-';
  }

  function cssIsValidEscape(str, idx) {
    if (str.charAt(idx) !== '\\') return false;
    if (idx + 1 >= str.length) return true;
    return !cssIsNewline(str.charAt(idx + 1));
  }

  function cssStartsIdent(str, idx) {
    var c0 = str.charAt(idx);
    if (!c0) return false;
    if (c0 === '-') {
      var c1 = str.charAt(idx + 1);
      if (!c1) return false;
      return cssIsIdentStartChar(c1) || c1 === '-' || cssIsValidEscape(str, idx + 1);
    }
    if (cssIsIdentStartChar(c0)) return true;
    return cssIsValidEscape(str, idx);
  }

  function cssStartsNumber(str, idx) {
    var c0 = str.charAt(idx);
    if (cssIsDigit(c0)) return true;
    if (c0 === '.') return cssIsDigit(str.charAt(idx + 1));
    if (c0 === '+' || c0 === '-') {
      var c1 = str.charAt(idx + 1);
      if (cssIsDigit(c1)) return true;
      if (c1 === '.' && cssIsDigit(str.charAt(idx + 2))) return true;
    }
    return false;
  }

  function cssCodePointToString(cp) {
    if (cp === 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return '\uFFFD';
    if (cp <= 0xFFFF) return String.fromCharCode(cp);
    cp -= 0x10000;
    return String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
  }

  // CSS Syntax Level 3 tokenizer. Strips comments, keeps ident case, decodes
  // escapes, and emits number/dimension/percentage/hash/string/url/function/
  // ident/comma/whitespace/bracket/delim tokens with start/end source offsets.
  function cssTokenize(input) {
    var str = String(input === null || input === undefined ? '' : input);
    var len = str.length;
    var pos = 0;
    var tokens = [];

    function consumeEscape() {
      // Assumes str.charAt(pos) === '\\'
      pos++;
      if (pos >= len) return '\uFFFD';
      var ch = str.charAt(pos);
      if (cssIsHexDigit(ch)) {
        var hex = '';
        var count = 0;
        while (pos < len && count < 6 && cssIsHexDigit(str.charAt(pos))) {
          hex += str.charAt(pos);
          pos++;
          count++;
        }
        // Optional single whitespace after hex escape
        if (pos < len && cssIsWhitespace(str.charAt(pos))) {
          if (str.charAt(pos) === '\r' && str.charAt(pos + 1) === '\n') pos += 2;
          else pos++;
        }
        return cssCodePointToString(parseInt(hex, 16));
      }
      pos++;
      return ch;
    }

    function consumeName() {
      var out = '';
      while (pos < len) {
        var ch = str.charAt(pos);
        if (cssIsIdentChar(ch)) {
          out += ch;
          pos++;
        } else if (cssIsValidEscape(str, pos)) {
          out += consumeEscape();
        } else {
          break;
        }
      }
      return out;
    }

    function consumeBadUrlRemnants() {
      while (pos < len) {
        var ch = str.charAt(pos);
        if (ch === ')') {
          pos++;
          return;
        }
        if (cssIsValidEscape(str, pos)) {
          consumeEscape();
        } else {
          pos++;
        }
      }
    }

    function consumeUrl(startPos) {
      // Skip leading whitespace
      while (pos < len && cssIsWhitespace(str.charAt(pos))) pos++;
      var val = '';
      while (pos < len) {
        var ch = str.charAt(pos);
        if (ch === ')') {
          pos++;
          return { type: 'url', value: val, start: startPos, end: pos };
        }
        if (cssIsWhitespace(ch)) {
          while (pos < len && cssIsWhitespace(str.charAt(pos))) pos++;
          if (pos >= len) {
            return { type: 'url', value: val, start: startPos, end: pos };
          }
          if (str.charAt(pos) === ')') {
            pos++;
            return { type: 'url', value: val, start: startPos, end: pos };
          }
          consumeBadUrlRemnants();
          return { type: 'bad-url', value: val, start: startPos, end: pos };
        }
        var code = ch.charCodeAt(0);
        if (ch === '"' || ch === '\'' || ch === '(' ||
            (code <= 0x08) || code === 0x0B || (code >= 0x0E && code <= 0x1F) || code === 0x7F) {
          consumeBadUrlRemnants();
          return { type: 'bad-url', value: val, start: startPos, end: pos };
        }
        if (ch === '\\') {
          if (cssIsValidEscape(str, pos)) {
            val += consumeEscape();
          } else {
            consumeBadUrlRemnants();
            return { type: 'bad-url', value: val, start: startPos, end: pos };
          }
        } else {
          val += ch;
          pos++;
        }
      }
      return { type: 'url', value: val, start: startPos, end: pos };
    }

    while (pos < len) {
      // Strip CSS comments /* ... */
      if (str.charAt(pos) === '/' && str.charAt(pos + 1) === '*') {
        pos += 2;
        while (pos < len) {
          if (str.charAt(pos) === '*' && str.charAt(pos + 1) === '/') {
            pos += 2;
            break;
          }
          pos++;
        }
        continue;
      }

      var start = pos;
      var ch = str.charAt(pos);

      // Whitespace
      if (cssIsWhitespace(ch)) {
        while (pos < len && cssIsWhitespace(str.charAt(pos))) pos++;
        tokens.push({ type: 'whitespace', value: str.slice(start, pos), start: start, end: pos });
        continue;
      }

      // String
      if (ch === '"' || ch === '\'') {
        var quote = ch;
        pos++;
        var sval = '';
        var badStr = false;
        while (pos < len) {
          var sc = str.charAt(pos);
          if (sc === quote) {
            pos++;
            break;
          }
          if (cssIsNewline(sc)) {
            badStr = true;
            break;
          }
          if (sc === '\\') {
            if (pos + 1 >= len) {
              pos++;
              break;
            }
            var nextC = str.charAt(pos + 1);
            if (cssIsNewline(nextC)) {
              // Escaped newline is ignored
              pos += (nextC === '\r' && str.charAt(pos + 2) === '\n') ? 3 : 2;
            } else {
              sval += consumeEscape();
            }
          } else {
            sval += sc;
            pos++;
          }
        }
        tokens.push({ type: badStr ? 'bad-string' : 'string', value: sval, start: start, end: pos });
        continue;
      }

      // Hash
      if (ch === '#') {
        pos++;
        if (pos < len && (cssIsIdentChar(str.charAt(pos)) || cssIsValidEscape(str, pos))) {
          var hFlag = cssStartsIdent(str, pos) ? 'id' : 'unrestricted';
          var hVal = consumeName();
          tokens.push({ type: 'hash', value: hVal, flag: hFlag, start: start, end: pos });
        } else {
          tokens.push({ type: 'delim', value: '#', start: start, end: pos });
        }
        continue;
      }

      // Number / Dimension / Percentage
      if (cssStartsNumber(str, pos)) {
        var isFloat = false;
        if (str.charAt(pos) === '+' || str.charAt(pos) === '-') pos++;
        while (pos < len && cssIsDigit(str.charAt(pos))) pos++;
        if (str.charAt(pos) === '.' && cssIsDigit(str.charAt(pos + 1))) {
          isFloat = true;
          pos++;
          while (pos < len && cssIsDigit(str.charAt(pos))) pos++;
        }
        if ((str.charAt(pos) === 'e' || str.charAt(pos) === 'E')) {
          var expIdx = pos + 1;
          if (str.charAt(expIdx) === '+' || str.charAt(expIdx) === '-') expIdx++;
          if (cssIsDigit(str.charAt(expIdx))) {
            isFloat = true;
            pos = expIdx;
            while (pos < len && cssIsDigit(str.charAt(pos))) pos++;
          }
        }
        var repr = str.slice(start, pos);
        var num = parseFloat(repr);
        if (cssStartsIdent(str, pos)) {
          var unit = consumeName();
          tokens.push({ type: 'dimension', value: num, repr: repr, unit: unit, start: start, end: pos });
        } else if (str.charAt(pos) === '%') {
          pos++;
          tokens.push({ type: 'percentage', value: num, repr: repr, start: start, end: pos });
        } else {
          tokens.push({ type: 'number', value: num, repr: repr, flag: isFloat ? 'number' : 'integer', start: start, end: pos });
        }
        continue;
      }

      // Ident / Function / URL
      if (cssStartsIdent(str, pos)) {
        var ident = consumeName();
        if (str.charAt(pos) === '(') {
          pos++;
          if (ident.toLowerCase() === 'url') {
            var look = pos;
            while (look < len && cssIsWhitespace(str.charAt(look))) look++;
            var nextCh = str.charAt(look);
            if (nextCh === '"' || nextCh === '\'') {
              tokens.push({ type: 'function', value: ident, start: start, end: pos });
            } else {
              tokens.push(consumeUrl(start));
            }
          } else {
            tokens.push({ type: 'function', value: ident, start: start, end: pos });
          }
        } else {
          tokens.push({ type: 'ident', value: ident, start: start, end: pos });
        }
        continue;
      }

      // Punctuation & delimiters
      pos++;
      if (ch === ',') tokens.push({ type: 'comma', value: ',', start: start, end: pos });
      else if (ch === ':') tokens.push({ type: 'colon', value: ':', start: start, end: pos });
      else if (ch === ';') tokens.push({ type: 'semicolon', value: ';', start: start, end: pos });
      else if (ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}') {
        tokens.push({ type: ch, value: ch, start: start, end: pos });
      } else {
        tokens.push({ type: 'delim', value: ch, start: start, end: pos });
      }
    }

    return tokens;
  }

  var SHADOW_LENGTH_UNITS = {
    px: true, em: true, rem: true, ex: true, ch: true,
    vw: true, vh: true, vmin: true, vmax: true,
    svw: true, svh: true, lvw: true, lvh: true, dvw: true, dvh: true,
    vi: true, vb: true, lh: true, rlh: true,
    cqw: true, cqh: true, cqi: true, cqb: true, cqmin: true, cqmax: true,
    cm: true, mm: true, q: true, 'in': true, pt: true, pc: true
  };

  var SHADOW_COLOR_FUNCTIONS = {
    rgb: true, rgba: true, hsl: true, hsla: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true,
    color: true, 'color-mix': true, 'light-dark': true, 'var': true
  };

  var SHADOW_NESTED_COLOR_FUNCTIONS = {
    rgb: true, rgba: true, hsl: true, hsla: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true,
    color: true, 'color-mix': true, 'light-dark': true, 'var': true,
    calc: true
  };

  var shadowLayerSeq = 1;
  function nextShadowLayerId() {
    return 'sh-' + (shadowLayerSeq++);
  }

  function cloneShadowLength(len) {
    if (!len) return { value: 0, unit: '' };
    return { value: len.value, unit: len.unit || '' };
  }

  function cloneShadowLayer(layer) {
    if (!layer) return null;
    if (layer.token) {
      var tc = { id: layer.id, on: layer.on !== false, token: layer.token };
      if (layer.fallback) tc.fallback = layer.fallback;
      return tc;
    }
    var out = {
      id: layer.id,
      on: layer.on !== false,
      x: cloneShadowLength(layer.x),
      y: cloneShadowLength(layer.y),
      blur: cloneShadowLength(layer.blur),
      color: layer.color || ''
    };
    if (Object.prototype.hasOwnProperty.call(layer, 'inset')) out.inset = !!layer.inset;
    if (Object.prototype.hasOwnProperty.call(layer, 'spread')) out.spread = cloneShadowLength(layer.spread);
    return out;
  }

  // The history slot originally held shadow layers. Preserve the full
  // disabled list separately from the CSS in the other editors too.
  function cloneEditorModel(layers) {
    if (layers && layers.kind === 'image') return { kind: 'image', layers: cloneBackgroundLayers(layers.layers) };
    if (layers && layers.items) return cloneTrackModel(layers);
    if (layers && layers.length && layers[0].fields) return JSON.parse(JSON.stringify(layers));
    return cloneShadowLayers(layers);
  }

  function cloneShadowLayers(layers) {
    if (!layers || !layers.length) return [];
    // Effects use this history slot for disabled functions only.
    if (layers[0].css !== undefined) return cloneLayersOff(layers);
    var res = [];
    for (var i = 0; i < layers.length; i++) {
      res.push(cloneShadowLayer(layers[i]));
    }
    return res;
  }

  function cloneLayersOff(arr) {
    if (!arr || !arr.length) return [];
    var res = [];
    for (var i = 0; i < arr.length; i++) {
      res.push({ id: arr[i].id, css: arr[i].css, index: arr[i].index });
    }
    return res;
  }

  function getSavedShadowModel(element, property, scopeLabel) {
    if (!element || !property) return null;
    var sc = scopeLabel || 'inline';
    for (var i = 0; i < state.shadowModels.length; i++) {
      var m = state.shadowModels[i];
      if (m.element === element && m.property === property && m.scope === sc) {
        return cloneEditorModel(m.layers);
      }
    }
    return null;
  }

  function setSavedShadowModel(element, property, scopeLabel, layers) {
    if (!element || !property) return;
    var sc = scopeLabel || 'inline';
    for (var i = 0; i < state.shadowModels.length; i++) {
      var m = state.shadowModels[i];
      if (m.element === element && m.property === property && m.scope === sc) {
        if (layers === null || layers === undefined) {
          state.shadowModels.splice(i, 1);
        } else {
          m.layers = cloneEditorModel(layers);
        }
        return;
      }
    }
    if (layers !== null && layers !== undefined) {
      state.shadowModels.push({ element: element, property: property, scope: sc, layers: cloneEditorModel(layers) });
    }
  }

  function trimTokenSlice(tokens) {
    var s = 0;
    var e = tokens.length;
    while (s < e && tokens[s].type === 'whitespace') s++;
    while (e > s && tokens[e - 1].type === 'whitespace') e--;
    return tokens.slice(s, e);
  }

  function isCssNamedColor(ident) {
    var low = ident.toLowerCase();
    return low === 'currentcolor' || NAMED_COLORS[low] !== undefined;
  }

  function parseShadow(cssText, isTextShadow) {
    var raw = String(cssText === null || cssText === undefined ? '' : cssText);
    var tokens = cssTokenize(raw);
    var trimmed = trimTokenSlice(tokens);
    if (trimmed.length === 0) {
      return { layers: [] };
    }
    if (trimmed.length === 1 && trimmed[0].type === 'ident' && trimmed[0].value.toLowerCase() === 'none') {
      return { layers: [] };
    }

    // Split top-level tokens by commas, checking balanced parens/brackets/braces.
    var segments = [];
    var current = [];
    var depth = 0;
    for (var i = 0; i < trimmed.length; i++) {
      var tk = trimmed[i];
      if (tk.type === 'bad-string' || tk.type === 'bad-url') return null;
      if (tk.type === 'function' || tk.type === '(' || tk.type === '[' || tk.type === '{') {
        depth++;
        current.push(tk);
      } else if (tk.type === ')' || tk.type === ']' || tk.type === '}') {
        depth--;
        if (depth < 0) return null;
        current.push(tk);
      } else if (tk.type === 'comma' && depth === 0) {
        var seg = trimTokenSlice(current);
        if (seg.length === 0) return null;
        segments.push(seg);
        current = [];
      } else {
        current.push(tk);
      }
    }
    if (depth !== 0) return null;
    var lastSeg = trimTokenSlice(current);
    if (lastSeg.length === 0) return null;
    segments.push(lastSeg);

    var layers = [];
    for (var si = 0; si < segments.length; si++) {
      var segTokens = segments[si];

      // Check whole-layer var(--x[, fallback]) token layer
      if (segTokens[0].type === 'function' && segTokens[0].value.toLowerCase() === 'var') {
        var vDepth = 0;
        var vCloseIdx = -1;
        for (var vi = 0; vi < segTokens.length; vi++) {
          var vtk = segTokens[vi];
          if (vtk.type === 'function' || vtk.type === '(') vDepth++;
          else if (vtk.type === ')') {
            vDepth--;
            if (vDepth === 0) { vCloseIdx = vi; break; }
          }
        }
        if (vCloseIdx === segTokens.length - 1) {
          var inner = trimTokenSlice(segTokens.slice(1, vCloseIdx));
          if (inner.length === 0 || inner[0].type !== 'ident' || inner[0].value.indexOf('--') !== 0) {
            return null;
          }
          var varName = inner[0].value;
          var fallback = '';
          if (inner.length > 1) {
            var restIdx = 1;
            while (restIdx < inner.length && inner[restIdx].type === 'whitespace') restIdx++;
            if (restIdx >= inner.length || inner[restIdx].type !== 'comma') return null;
            var fbTokens = trimTokenSlice(inner.slice(restIdx + 1));
            if (fbTokens.length === 0) return null;
            // Disallow env() or unknown functions in fallback
            for (var fbi = 0; fbi < fbTokens.length; fbi++) {
              if (fbTokens[fbi].type === 'function' && !SHADOW_NESTED_COLOR_FUNCTIONS[fbTokens[fbi].value.toLowerCase()]) {
                return null;
              }
            }
            fallback = raw.slice(fbTokens[0].start, fbTokens[fbTokens.length - 1].end);
          }
          var tLayer = { id: nextShadowLayerId(), on: true, token: varName };
          if (fallback) tLayer.fallback = fallback;
          layers.push(tLayer);
          continue;
        }
      }

      // Normal shadow layer: inset? && <length>{2,4} (or {2,3} for text-shadow) && <color>?
      var inset = false;
      var sawInset = false;
      var color = '';
      var sawColor = false;
      var lengths = [];
      var inLengths = false;
      var lengthsDone = false;

      var idx = 0;
      while (idx < segTokens.length) {
        var t = segTokens[idx];
        if (t.type === 'whitespace') { idx++; continue; }

        // inset keyword
        if (t.type === 'ident' && t.value.toLowerCase() === 'inset') {
          if (isTextShadow || sawInset) return null;
          if (inLengths) lengthsDone = true;
          sawInset = true;
          inset = true;
          idx++;
          continue;
        }

        // Length: dimension with CSS length unit OR unitless 0
        if (t.type === 'dimension') {
          if (!SHADOW_LENGTH_UNITS[t.unit.toLowerCase()]) return null;
          if (lengthsDone) return null;
          inLengths = true;
          lengths.push({ value: t.value, unit: t.unit });
          if (lengths.length > (isTextShadow ? 3 : 4)) return null;
          idx++;
          continue;
        }
        if (t.type === 'number') {
          if (t.value !== 0) return null;
          if (lengthsDone) return null;
          inLengths = true;
          lengths.push({ value: 0, unit: '' });
          if (lengths.length > (isTextShadow ? 3 : 4)) return null;
          idx++;
          continue;
        }

        // Color: hash
        if (t.type === 'hash') {
          if (sawColor) return null;
          if (!/^([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t.value)) return null;
          if (inLengths) lengthsDone = true;
          sawColor = true;
          color = '#' + t.value;
          idx++;
          continue;
        }

        // Color: named keyword / currentColor
        if (t.type === 'ident') {
          if (!isCssNamedColor(t.value)) return null;
          if (sawColor) return null;
          if (inLengths) lengthsDone = true;
          sawColor = true;
          color = t.value;
          idx++;
          continue;
        }

        // Color: allowed color function (rejects env() and unknown functions)
        if (t.type === 'function') {
          var fnLow = t.value.toLowerCase();
          if (!SHADOW_COLOR_FUNCTIONS[fnLow]) return null;
          if (sawColor) return null;
          if (inLengths) lengthsDone = true;
          var fnStart = t.start;
          var fnDepth = 1;
          idx++;
          while (idx < segTokens.length && fnDepth > 0) {
            var ft = segTokens[idx];
            if (ft.type === 'function') {
              if (!SHADOW_NESTED_COLOR_FUNCTIONS[ft.value.toLowerCase()]) return null;
              fnDepth++;
            } else if (ft.type === '(') {
              fnDepth++;
            } else if (ft.type === ')') {
              fnDepth--;
              if (fnDepth === 0) {
                color = raw.slice(fnStart, ft.end);
                sawColor = true;
                idx++;
                break;
              }
            }
            idx++;
          }
          if (!sawColor) return null;
          continue;
        }

        // Any other token is invalid for a shadow layer
        return null;
      }

      if (lengths.length < 2) return null;
      var xLen = lengths[0];
      var yLen = lengths[1];
      var blurLen = lengths.length >= 3 ? lengths[2] : { value: 0, unit: '' };
      if (blurLen.value < 0) return null;

      if (isTextShadow) {
        layers.push({
          id: nextShadowLayerId(),
          on: true,
          x: xLen,
          y: yLen,
          blur: blurLen,
          color: color
        });
      } else {
        var spreadLen = lengths.length >= 4 ? lengths[3] : { value: 0, unit: '' };
        layers.push({
          id: nextShadowLayerId(),
          on: true,
          inset: inset,
          x: xLen,
          y: yLen,
          blur: blurLen,
          spread: spreadLen,
          color: color
        });
      }
    }

    return { layers: layers };
  }

  function formatShadowLength(len) {
    if (!len || typeof len.value !== 'number' || isNaN(len.value)) return '0';
    var v = len.value;
    // Avoid -0
    if (v === 0) v = 0;
    var u = len.unit || '';
    if (v === 0) return u ? ('0' + u) : '0';
    return String(v) + (u || 'px');
  }

  function serialiseShadowLayer(layer, isTextShadow) {
    if (!layer) return '';
    if (layer.token) {
      return layer.fallback ? ('var(' + layer.token + ', ' + layer.fallback + ')') : ('var(' + layer.token + ')');
    }
    var parts = [];
    if (!isTextShadow && layer.inset) parts.push('inset');
    parts.push(formatShadowLength(layer.x));
    parts.push(formatShadowLength(layer.y));
    var hasSpread = !isTextShadow && layer.spread && (layer.spread.value !== 0 || (layer.spread.unit && layer.spread.unit !== ''));
    var hasBlur = layer.blur && (layer.blur.value !== 0 || (layer.blur.unit && layer.blur.unit !== ''));
    if (hasSpread) {
      parts.push(formatShadowLength(layer.blur || { value: 0, unit: '' }));
      parts.push(formatShadowLength(layer.spread));
    } else if (hasBlur) {
      parts.push(formatShadowLength(layer.blur));
    }
    if (layer.color) parts.push(layer.color);
    return parts.join(' ');
  }

  function serialiseShadow(model, isTextShadow) {
    var list = Array.isArray(model) ? model : (model && Array.isArray(model.layers) ? model.layers : []);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].on !== false) {
        var s = serialiseShadowLayer(list[i], isTextShadow);
        if (s) out.push(s);
      }
    }
    return out.length > 0 ? out.join(', ') : 'none';
  }

  function computeLayersOff(layers, isTextShadow) {
    var off = [];
    if (!layers) return off;
    for (var i = 0; i < layers.length; i++) {
      if (layers[i] && layers[i].on === false) {
        off.push({
          id: layers[i].id,
          css: serialiseShadowLayer(layers[i], isTextShadow),
          index: i
        });
      }
    }
    return off;
  }

  function shadowLengthsEqual(a, b) {
    var av = a ? a.value : 0;
    var bv = b ? b.value : 0;
    if (av !== bv) return false;
    var au = (a && a.unit ? a.unit : '').toLowerCase();
    var bu = (b && b.unit ? b.unit : '').toLowerCase();
    if (av === 0) {
      // CSSOM normalizes unitless 0 to 0px; treat '' and 'px' as equivalent for zero.
      if (au === '') au = 'px';
      if (bu === '') bu = 'px';
    }
    return au === bu;
  }

  function shadowColorsEqual(a, b) {
    var sa = String(a || '').trim();
    var sb = String(b || '').trim();
    if (sa === sb) return true;
    if (!sa || !sb) return false;
    var pa = parseColor(sa);
    var pb = parseColor(sb);
    if (pa && pb) {
      return pa.r === pb.r && pa.g === pb.g && pa.b === pb.b &&
        Math.round(pa.a * 1000) === Math.round(pb.a * 1000);
    }
    return sa.replace(/\s+/g, ' ') === sb.replace(/\s+/g, ' ');
  }

  function shadowModelsEqual(a, b, isTextShadow) {
    if (!a || !b) return false;
    var la = (Array.isArray(a) ? a : a.layers || []).filter(function(l) { return l && l.on !== false; });
    var lb = (Array.isArray(b) ? b : b.layers || []).filter(function(l) { return l && l.on !== false; });
    if (la.length !== lb.length) return false;
    for (var i = 0; i < la.length; i++) {
      var x = la[i], y = lb[i];
      if (!!x.token !== !!y.token) return false;
      if (x.token) {
        if (x.token !== y.token) return false;
        if ((x.fallback || '') !== (y.fallback || '')) return false;
        continue;
      }
      if (!isTextShadow && !!x.inset !== !!y.inset) return false;
      if (!shadowLengthsEqual(x.x, y.x)) return false;
      if (!shadowLengthsEqual(x.y, y.y)) return false;
      if (!shadowLengthsEqual(x.blur, y.blur)) return false;
      if (!isTextShadow && !shadowLengthsEqual(x.spread, y.spread)) return false;
      if (!shadowColorsEqual(x.color, y.color)) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // E3: background-image & gradient parser / serialiser (CSS Images 3 & 4)
  // ---------------------------------------------------------------------------

  var GRADIENT_ANGLE_UNITS = { deg: true, rad: true, grad: true, turn: true };

  var GRADIENT_RECT_SPACES = {
    srgb: true, 'srgb-linear': true, 'display-p3': true, 'a98-rgb': true,
    'prophoto-rgb': true, rec2020: true, lab: true, oklab: true,
    xyz: true, 'xyz-d50': true, 'xyz-d65': true
  };

  var GRADIENT_POLAR_SPACES = {
    hsl: true, hwb: true, lch: true, oklch: true
  };

  var GRADIENT_HUE_METHODS = {
    shorter: true, longer: true, increasing: true, decreasing: true
  };

  var GRADIENT_RADIAL_SIZES = {
    'closest-side': true, 'closest-corner': true,
    'farthest-side': true, 'farthest-corner': true
  };

  var GRADIENT_POS_KEYWORDS = {
    left: true, right: true, top: true, bottom: true, center: true
  };

  var GRADIENT_MATH_FUNCTIONS = {
    calc: true, min: true, max: true, clamp: true
  };

  var GRADIENT_OTHER_IMAGE_FUNCTIONS = {
    'image-set': true, '-webkit-image-set': true,
    'cross-fade': true, image: true, element: true, paint: true, 'var': true
  };

  var GRADIENT_OTHER_NESTED_FUNCTIONS = {
    url: true, type: true, 'image-set': true, '-webkit-image-set': true,
    'cross-fade': true, image: true, element: true, paint: true, 'var': true,
    'linear-gradient': true, 'repeating-linear-gradient': true,
    'radial-gradient': true, 'repeating-radial-gradient': true,
    'conic-gradient': true, 'repeating-conic-gradient': true,
    rgb: true, rgba: true, hsl: true, hsla: true, hwb: true,
    lab: true, lch: true, oklab: true, oklch: true,
    color: true, 'color-mix': true, 'light-dark': true,
    calc: true, min: true, max: true, clamp: true
  };

  var GRADIENT_FUNCTION_MAP = {
    'linear-gradient': { type: 'linear', repeating: false },
    'repeating-linear-gradient': { type: 'linear', repeating: true },
    'radial-gradient': { type: 'radial', repeating: false },
    'repeating-radial-gradient': { type: 'radial', repeating: true },
    'conic-gradient': { type: 'conic', repeating: false },
    'repeating-conic-gradient': { type: 'conic', repeating: true }
  };

  function splitTopLevelCommas(tokens) {
    var segments = [];
    var current = [];
    var depth = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.type === 'bad-string' || tk.type === 'bad-url') return null;
      if (tk.type === 'function' || tk.type === '(' || tk.type === '[' || tk.type === '{') {
        depth++;
        current.push(tk);
      } else if (tk.type === ')' || tk.type === ']' || tk.type === '}') {
        depth--;
        if (depth < 0) return null;
        current.push(tk);
      } else if (tk.type === 'comma' && depth === 0) {
        var seg = trimTokenSlice(current);
        if (seg.length === 0) return null;
        segments.push(seg);
        current = [];
      } else {
        current.push(tk);
      }
    }
    if (depth !== 0) return null;
    var lastSeg = trimTokenSlice(current);
    if (lastSeg.length === 0) return null;
    segments.push(lastSeg);
    return segments;
  }

  // Group top-level tokens of a segment (stripping whitespace), keeping each
  // function call together as { kind:'fn', name, tokens, start, end }.
  function groupSegmentItems(tokens) {
    var items = [];
    var i = 0;
    while (i < tokens.length) {
      var t = tokens[i];
      if (t.type === 'whitespace') { i++; continue; }
      if (t.type === 'bad-string' || t.type === 'bad-url') return null;
      if (t.type === 'function') {
        var fnStart = i;
        var depth = 1;
        i++;
        while (i < tokens.length && depth > 0) {
          var ft = tokens[i];
          if (ft.type === 'bad-string' || ft.type === 'bad-url') return null;
          if (ft.type === 'function' || ft.type === '(') depth++;
          else if (ft.type === ')') depth--;
          i++;
        }
        if (depth !== 0) return null;
        var slice = tokens.slice(fnStart, i);
        items.push({
          kind: 'fn',
          name: t.value.toLowerCase(),
          rawName: t.value,
          tokens: slice,
          start: slice[0].start,
          end: slice[slice.length - 1].end
        });
        continue;
      }
      if (t.type === '(' || t.type === ')' || t.type === '[' || t.type === ']' || t.type === '{' || t.type === '}') {
        return null;
      }
      items.push({ kind: 'tok', token: t, start: t.start, end: t.end });
      i++;
    }
    return items;
  }

  function validateNestedFunctions(tokens, allowedMap) {
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.type === 'bad-string' || tk.type === 'bad-url') return false;
      if (tk.type === 'function') {
        var low = tk.value.toLowerCase();
        if (low === 'env' || !allowedMap[low]) return false;
      }
    }
    return true;
  }

  function isGradientAngleItem(item, raw) {
    if (!item) return false;
    if (item.kind === 'tok') {
      var t = item.token;
      if (t.type === 'dimension' && GRADIENT_ANGLE_UNITS[t.unit.toLowerCase()]) return true;
      if (t.type === 'number' && t.value === 0) return true;
      return false;
    }
    if (item.kind === 'fn' && GRADIENT_MATH_FUNCTIONS[item.name]) {
      return validateNestedFunctions(item.tokens, GRADIENT_MATH_FUNCTIONS);
    }
    return false;
  }

  function isGradientLengthItem(item) {
    if (!item) return false;
    if (item.kind === 'tok') {
      var t = item.token;
      if (t.type === 'dimension' && SHADOW_LENGTH_UNITS[t.unit.toLowerCase()]) return true;
      if (t.type === 'number' && t.value === 0) return true;
      return false;
    }
    if (item.kind === 'fn' && GRADIENT_MATH_FUNCTIONS[item.name]) {
      return validateNestedFunctions(item.tokens, GRADIENT_MATH_FUNCTIONS);
    }
    return false;
  }

  function isGradientLengthPctItem(item) {
    if (!item) return false;
    if (item.kind === 'tok' && item.token.type === 'percentage') return true;
    return isGradientLengthItem(item);
  }

  function isGradientAnglePctItem(item, raw) {
    if (!item) return false;
    if (item.kind === 'tok' && item.token.type === 'percentage') return true;
    return isGradientAngleItem(item, raw);
  }

  function isGradientColorItem(item) {
    if (!item) return false;
    if (item.kind === 'tok') {
      var t = item.token;
      if (t.type === 'hash') {
        return /^([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t.value);
      }
      if (t.type === 'ident') {
        return isCssNamedColor(t.value);
      }
      return false;
    }
    if (item.kind === 'fn') {
      if (!SHADOW_COLOR_FUNCTIONS[item.name]) return false;
      return validateNestedFunctions(item.tokens, SHADOW_NESTED_COLOR_FUNCTIONS);
    }
    return false;
  }

  function itemRaw(item, raw) {
    return raw.slice(item.start, item.end);
  }

  function tryConsumeInterpolation(items, idx) {
    if (idx >= items.length) return null;
    var cur = items[idx];
    if (cur.kind !== 'tok' || cur.token.type !== 'ident' || cur.token.value.toLowerCase() !== 'in') {
      return null;
    }
    if (idx + 1 >= items.length) return { error: true };
    var sp = items[idx + 1];
    if (sp.kind !== 'tok' || sp.token.type !== 'ident') return { error: true };
    var spLow = sp.token.value.toLowerCase();
    var parts = ['in', sp.token.value];
    var nextIdx = idx + 2;
    if (GRADIENT_RECT_SPACES[spLow]) {
      return { value: parts.join(' '), nextIdx: nextIdx };
    }
    if (GRADIENT_POLAR_SPACES[spLow]) {
      if (nextIdx + 1 < items.length &&
          items[nextIdx].kind === 'tok' && items[nextIdx].token.type === 'ident' &&
          GRADIENT_HUE_METHODS[items[nextIdx].token.value.toLowerCase()] &&
          items[nextIdx + 1].kind === 'tok' && items[nextIdx + 1].token.type === 'ident' &&
          items[nextIdx + 1].token.value.toLowerCase() === 'hue') {
        parts.push(items[nextIdx].token.value);
        parts.push(items[nextIdx + 1].token.value);
        nextIdx += 2;
      }
      return { value: parts.join(' '), nextIdx: nextIdx };
    }
    return { error: true };
  }

  function tryConsumeAtPosition(items, idx, raw) {
    if (idx >= items.length) return null;
    var cur = items[idx];
    if (cur.kind !== 'tok' || cur.token.type !== 'ident' || cur.token.value.toLowerCase() !== 'at') {
      return null;
    }
    var posParts = [];
    var nextIdx = idx + 1;
    while (nextIdx < items.length && posParts.length < 4) {
      var it = items[nextIdx];
      if (it.kind === 'tok' && it.token.type === 'ident') {
        var low = it.token.value.toLowerCase();
        if (low === 'in') break;
        if (!GRADIENT_POS_KEYWORDS[low]) return { error: true };
        posParts.push(it.token.value);
        nextIdx++;
      } else if (isGradientLengthPctItem(it)) {
        posParts.push(itemRaw(it, raw));
        nextIdx++;
      } else {
        break;
      }
    }
    if (posParts.length === 0) return { error: true };
    return { value: posParts.join(' '), nextIdx: nextIdx };
  }

  function parseLinearPrelude(items, raw) {
    var angle = '';
    var interpolation = '';
    var idx = 0;
    while (idx < items.length) {
      var interp = tryConsumeInterpolation(items, idx);
      if (interp) {
        if (interp.error || interpolation) return { error: true };
        interpolation = interp.value;
        idx = interp.nextIdx;
        continue;
      }
      var it = items[idx];
      if (it.kind === 'tok' && it.token.type === 'ident' && it.token.value.toLowerCase() === 'to') {
        if (angle) return { error: true };
        idx++;
        if (idx >= items.length || items[idx].kind !== 'tok' || items[idx].token.type !== 'ident') {
          return { error: true };
        }
        var d1 = items[idx].token.value;
        var d1Low = d1.toLowerCase();
        var isH1 = (d1Low === 'left' || d1Low === 'right');
        var isV1 = (d1Low === 'top' || d1Low === 'bottom');
        if (!isH1 && !isV1) return { error: true };
        idx++;
        var dirParts = ['to', d1];
        if (idx < items.length && items[idx].kind === 'tok' && items[idx].token.type === 'ident') {
          var d2 = items[idx].token.value;
          var d2Low = d2.toLowerCase();
          var isH2 = (d2Low === 'left' || d2Low === 'right');
          var isV2 = (d2Low === 'top' || d2Low === 'bottom');
          if ((isH1 && isV2) || (isV1 && isH2)) {
            dirParts.push(d2);
            idx++;
          } else if (d2Low !== 'in') {
            return { error: true };
          }
        }
        angle = dirParts.join(' ');
        continue;
      }
      if (isGradientAngleItem(it, raw)) {
        if (angle) return { error: true };
        angle = itemRaw(it, raw);
        idx++;
        continue;
      }
      // If we already parsed part of a prelude, an unexpected trailing item is a syntax error.
      if (angle || interpolation) return { error: true };
      return null;
    }
    if (!angle && !interpolation) return null;
    return { angle: angle, interpolation: interpolation };
  }

  function parseRadialPrelude(items, raw) {
    var shape = '';
    var size = '';
    var position = '';
    var interpolation = '';
    var sawSpatial = false;
    var sawAt = false;
    var idx = 0;

    while (idx < items.length) {
      var interp = tryConsumeInterpolation(items, idx);
      if (interp) {
        if (interp.error || interpolation) return { error: true };
        interpolation = interp.value;
        idx = interp.nextIdx;
        continue;
      }
      var atPos = tryConsumeAtPosition(items, idx, raw);
      if (atPos) {
        if (atPos.error || position) return { error: true };
        position = atPos.value;
        sawAt = true;
        sawSpatial = true;
        idx = atPos.nextIdx;
        continue;
      }
      if (sawAt) return { error: true };

      var it = items[idx];
      if (it.kind === 'tok' && it.token.type === 'ident') {
        var low = it.token.value.toLowerCase();
        if (low === 'circle' || low === 'ellipse') {
          if (shape) return { error: true };
          shape = low;
          sawSpatial = true;
          idx++;
          continue;
        }
        if (GRADIENT_RADIAL_SIZES[low]) {
          if (size) return { error: true };
          size = low;
          sawSpatial = true;
          idx++;
          continue;
        }
      }
      if (isGradientLengthPctItem(it)) {
        if (size) return { error: true };
        var sParts = [itemRaw(it, raw)];
        idx++;
        if (idx < items.length && isGradientLengthPctItem(items[idx])) {
          sParts.push(itemRaw(items[idx], raw));
          idx++;
        }
        // Single percentage without second length-percentage is invalid as a circle radius
        if (sParts.length === 1 && it.kind === 'tok' && it.token.type === 'percentage') {
          return { error: true };
        }
        size = sParts.join(' ');
        sawSpatial = true;
        continue;
      }
      if (sawSpatial || interpolation) return { error: true };
      return null;
    }

    if (!shape && !size && !position && !interpolation) return null;
    return { shape: shape, size: size, position: position, interpolation: interpolation };
  }

  function parseConicPrelude(items, raw) {
    var from = '';
    var position = '';
    var interpolation = '';
    var sawFromOrAt = false;
    var idx = 0;

    while (idx < items.length) {
      var interp = tryConsumeInterpolation(items, idx);
      if (interp) {
        if (interp.error || interpolation) return { error: true };
        // CSS Images 4: `in <space>` cannot appear between `from` and `at`.
        interpolation = interp.value;
        idx = interp.nextIdx;
        continue;
      }
      var it = items[idx];
      if (it.kind === 'tok' && it.token.type === 'ident' && it.token.value.toLowerCase() === 'from') {
        if (from || position) return { error: true };
        if (idx + 1 >= items.length || !isGradientAngleItem(items[idx + 1], raw)) return { error: true };
        from = itemRaw(items[idx + 1], raw);
        sawFromOrAt = true;
        idx += 2;
        continue;
      }
      var atPos = tryConsumeAtPosition(items, idx, raw);
      if (atPos) {
        if (atPos.error || position) return { error: true };
        // `in` between `from` and `at` is invalid in CSS Images 4.
        if (from && interpolation) return { error: true };
        position = atPos.value;
        sawFromOrAt = true;
        idx = atPos.nextIdx;
        continue;
      }
      if (sawFromOrAt || interpolation) return { error: true };
      return null;
    }

    if (!from && !position && !interpolation) return null;
    return { from: from, position: position, interpolation: interpolation };
  }

  function parseGradientFunction(fnItem, raw) {
    var meta = GRADIENT_FUNCTION_MAP[fnItem.name];
    if (!meta) return null;
    var innerTokens = trimTokenSlice(fnItem.tokens.slice(1, fnItem.tokens.length - 1));
    if (innerTokens.length === 0) return null;

    var argSegments = splitTopLevelCommas(innerTokens);
    if (!argSegments || argSegments.length < 2) return null;

    var layer = {
      kind: 'gradient',
      type: meta.type,
      repeating: meta.repeating,
      angle: '',
      shape: '',
      size: '',
      position: '',
      from: '',
      interpolation: '',
      stops: []
    };

    var firstItems = groupSegmentItems(argSegments[0]);
    if (!firstItems || firstItems.length === 0) return null;

    var startIdx = 0;
    var prelude = null;
    if (meta.type === 'linear') prelude = parseLinearPrelude(firstItems, raw);
    else if (meta.type === 'radial') prelude = parseRadialPrelude(firstItems, raw);
    else if (meta.type === 'conic') prelude = parseConicPrelude(firstItems, raw);

    if (prelude) {
      if (prelude.error) return null;
      if (prelude.angle) layer.angle = prelude.angle;
      if (prelude.shape) layer.shape = prelude.shape;
      if (prelude.size) layer.size = prelude.size;
      if (prelude.position) layer.position = prelude.position;
      if (prelude.from) layer.from = prelude.from;
      if (prelude.interpolation) layer.interpolation = prelude.interpolation;
      startIdx = 1;
    }

    var isConic = meta.type === 'conic';
    var pendingHint = '';

    for (var ai = startIdx; ai < argSegments.length; ai++) {
      var segItems = groupSegmentItems(argSegments[ai]);
      if (!segItems || segItems.length === 0) return null;

      // Colour hint: a bare single position between two colour stops
      if (segItems.length === 1 && !isGradientColorItem(segItems[0])) {
        var isHintPos = isConic ? isGradientAnglePctItem(segItems[0], raw) : isGradientLengthPctItem(segItems[0]);
        if (!isHintPos) return null;
        if (layer.stops.length === 0 || pendingHint) return null;
        pendingHint = itemRaw(segItems[0], raw);
        continue;
      }

      // Colour stop: <color> [ <pos> [ <pos2> ]? ]?
      if (!isGradientColorItem(segItems[0])) return null;
      if (segItems.length > 3) return null;

      var stop = { color: itemRaw(segItems[0], raw) };
      if (segItems.length >= 2) {
        var ok1 = isConic ? isGradientAnglePctItem(segItems[1], raw) : isGradientLengthPctItem(segItems[1]);
        if (!ok1) return null;
        stop.pos = itemRaw(segItems[1], raw);
      }
      if (segItems.length === 3) {
        var ok2 = isConic ? isGradientAnglePctItem(segItems[2], raw) : isGradientLengthPctItem(segItems[2]);
        if (!ok2) return null;
        stop.pos2 = itemRaw(segItems[2], raw);
      }
      if (pendingHint) {
        stop.hint = pendingHint;
        pendingHint = '';
      }
      layer.stops.push(stop);
    }

    if (pendingHint || layer.stops.length < 2) return null;
    return layer;
  }

  function parseBackgroundImage(cssText) {
    var raw = String(cssText === null || cssText === undefined ? '' : cssText);
    var tokens = cssTokenize(raw);
    var trimmed = trimTokenSlice(tokens);
    if (trimmed.length === 0) {
      return { layers: [] };
    }
    if (trimmed.length === 1 && trimmed[0].type === 'ident' && trimmed[0].value.toLowerCase() === 'none') {
      return { layers: [] };
    }

    var segments = splitTopLevelCommas(trimmed);
    if (!segments) return null;

    var layers = [];
    for (var si = 0; si < segments.length; si++) {
      var seg = segments[si];
      var items = groupSegmentItems(seg);
      if (!items || items.length !== 1) return null;
      var item = items[0];

      // Multi-layer `none`
      if (item.kind === 'tok' && item.token.type === 'ident' && item.token.value.toLowerCase() === 'none') {
        layers.push({ kind: 'other', raw: 'none' });
        continue;
      }

      // Unquoted url(...)
      if (item.kind === 'tok' && item.token.type === 'url') {
        layers.push({
          kind: 'url',
          raw: itemRaw(item, raw),
          url: item.token.value
        });
        continue;
      }

      // Quoted url("...") or url('...')
      if (item.kind === 'fn' && item.name === 'url') {
        var urlInner = trimTokenSlice(item.tokens.slice(1, item.tokens.length - 1));
        if (urlInner.length !== 1 || urlInner[0].type !== 'string') return null;
        layers.push({
          kind: 'url',
          raw: itemRaw(item, raw),
          url: urlInner[0].value
        });
        continue;
      }

      // Gradient function
      if (item.kind === 'fn' && GRADIENT_FUNCTION_MAP[item.name]) {
        var grad = parseGradientFunction(item, raw);
        if (!grad) return null;
        layers.push(grad);
        continue;
      }

      // Other standard CSS <image> functions (rejecting env() and unknown functions)
      if (item.kind === 'fn' && GRADIENT_OTHER_IMAGE_FUNCTIONS[item.name]) {
        if (!validateNestedFunctions(item.tokens, GRADIENT_OTHER_NESTED_FUNCTIONS)) return null;
        if (item.name === 'var') {
          var vInner = trimTokenSlice(item.tokens.slice(1, item.tokens.length - 1));
          if (vInner.length === 0 || vInner[0].type !== 'ident' || vInner[0].value.indexOf('--') !== 0) {
            return null;
          }
        }
        layers.push({
          kind: 'other',
          raw: itemRaw(item, raw)
        });
        continue;
      }

      // Reject unknown functions, env(), or arbitrary tokens
      return null;
    }

    return { layers: layers };
  }

  function serialiseGradientLayer(layer) {
    if (!layer) return '';
    if (layer.kind === 'url') {
      if (layer.raw) return layer.raw;
      return 'url("' + String(layer.url || '').replace(/"/g, '\\"') + '")';
    }
    if (layer.kind === 'other') {
      return String(layer.raw || '');
    }
    if (layer.kind !== 'gradient') return '';

    var fnName = (layer.repeating ? 'repeating-' : '') + layer.type + '-gradient';
    var preludeParts = [];
    if (layer.type === 'linear') {
      if (layer.angle) preludeParts.push(String(layer.angle).trim());
      if (layer.interpolation) preludeParts.push(String(layer.interpolation).trim());
    } else if (layer.type === 'radial') {
      if (layer.shape) preludeParts.push(String(layer.shape).trim());
      if (layer.size) preludeParts.push(String(layer.size).trim());
      if (layer.position) preludeParts.push('at ' + String(layer.position).trim());
      if (layer.interpolation) preludeParts.push(String(layer.interpolation).trim());
    } else if (layer.type === 'conic') {
      if (layer.from) preludeParts.push('from ' + String(layer.from).trim());
      if (layer.position) preludeParts.push('at ' + String(layer.position).trim());
      if (layer.interpolation) preludeParts.push(String(layer.interpolation).trim());
    }

    var args = [];
    if (preludeParts.length > 0) {
      args.push(preludeParts.join(' '));
    }
    var stops = layer.stops || [];
    for (var i = 0; i < stops.length; i++) {
      var st = stops[i];
      if (!st) continue;
      if (i > 0 && st.hint) {
        args.push(String(st.hint).trim());
      }
      var stopStr = String(st.color || '').trim();
      if (st.pos) stopStr += ' ' + String(st.pos).trim();
      if (st.pos2) stopStr += ' ' + String(st.pos2).trim();
      args.push(stopStr);
    }

    return fnName + '(' + args.join(', ') + ')';
  }

  function serialiseBackgroundImage(model) {
    var list = Array.isArray(model) ? model : (model && Array.isArray(model.layers) ? model.layers : []);
    if (list.length === 0) return 'none';
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var s = serialiseGradientLayer(list[i]);
      if (s) out.push(s);
    }
    return out.length > 0 ? out.join(', ') : 'none';
  }

  function cloneBackgroundLayers(layers) {
    if (!layers || !layers.length) return [];
    var res = [];
    for (var i = 0; i < layers.length; i++) {
      var l = layers[i];
      if (!l) continue;
      if (l.kind === 'url') {
        res.push({ kind: 'url', raw: l.raw || '', url: l.url || '' });
      } else if (l.kind === 'other') {
        res.push({ kind: 'other', raw: l.raw || '' });
      } else if (l.kind === 'gradient') {
        var stopsCopy = [];
        var srcStops = l.stops || [];
        for (var si = 0; si < srcStops.length; si++) {
          var sc = { color: srcStops[si].color };
          if (srcStops[si].off) sc.off = true;
          if (srcStops[si].pos !== undefined && srcStops[si].pos !== '') sc.pos = srcStops[si].pos;
          if (srcStops[si].pos2 !== undefined && srcStops[si].pos2 !== '') sc.pos2 = srcStops[si].pos2;
          if (srcStops[si].hint !== undefined && srcStops[si].hint !== '') sc.hint = srcStops[si].hint;
          stopsCopy.push(sc);
        }
        res.push({
          kind: 'gradient',
          type: l.type,
          repeating: !!l.repeating,
          angle: l.angle || '',
          shape: l.shape || '',
          size: l.size || '',
          position: l.position || '',
          from: l.from || '',
          interpolation: l.interpolation || '',
          stops: stopsCopy
        });
      }
      if (l.off) res[res.length - 1].off = true;
      if (l.settings) res[res.length - 1].settings = JSON.parse(JSON.stringify(l.settings));
    }
    return res;
  }

  function normGradSpace(s) {
    return String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normLinearAngle(a) {
    var v = normGradSpace(a);
    if (!v || v === 'to bottom' || v === '180deg') return '180deg';
    return v;
  }

  function normGradPosition(p) {
    var v = normGradSpace(p);
    if (!v || v === 'center' || v === 'center center' || v === '50% 50%') return '50% 50%';
    return v;
  }

  function normConicFrom(f) {
    var v = normGradSpace(f);
    if (!v || v === '0deg' || v === '0') return '0deg';
    return v;
  }

  function normStopPos(p) {
    var v = normGradSpace(p);
    if (v === '0px') return '0px';
    return v;
  }

  function gradientModelsEqual(a, b) {
    if (!a || !b) return false;
    var la = Array.isArray(a) ? a : (a.layers || []);
    var lb = Array.isArray(b) ? b : (b.layers || []);
    if (la.length !== lb.length) return false;
    for (var i = 0; i < la.length; i++) {
      var x = la[i], y = lb[i];
      if (!x || !y || x.kind !== y.kind) return false;
      if (x.kind === 'url') {
        if ((x.url || '') !== (y.url || '')) return false;
        continue;
      }
      if (x.kind === 'other') {
        if (normGradSpace(x.raw) !== normGradSpace(y.raw)) return false;
        continue;
      }
      if (x.type !== y.type) return false;
      if (!!x.repeating !== !!y.repeating) return false;
      if (normGradSpace(x.interpolation) !== normGradSpace(y.interpolation)) return false;
      if (x.type === 'linear') {
        if (normLinearAngle(x.angle) !== normLinearAngle(y.angle)) return false;
      } else if (x.type === 'radial') {
        var sx = normGradSpace(x.shape) || 'ellipse';
        var sy = normGradSpace(y.shape) || 'ellipse';
        if (sx !== sy) return false;
        var zx = normGradSpace(x.size) || 'farthest-corner';
        var zy = normGradSpace(y.size) || 'farthest-corner';
        if (zx !== zy) return false;
        if (normGradPosition(x.position) !== normGradPosition(y.position)) return false;
      } else if (x.type === 'conic') {
        if (normConicFrom(x.from) !== normConicFrom(y.from)) return false;
        if (normGradPosition(x.position) !== normGradPosition(y.position)) return false;
      }
      var xStops = x.stops || [];
      var yStops = y.stops || [];
      if (xStops.length !== yStops.length) return false;
      for (var si = 0; si < xStops.length; si++) {
        var xs = xStops[si], ys = yStops[si];
        if (!shadowColorsEqual(xs.color, ys.color)) return false;
        if (normStopPos(xs.pos) !== normStopPos(ys.pos)) return false;
        if (normStopPos(xs.pos2) !== normStopPos(ys.pos2)) return false;
        if (normStopPos(xs.hint) !== normStopPos(ys.hint)) return false;
      }
    }
    return true;
  }

  function pickGradientSentinel(c0, s0) {
    var a = 'linear-gradient(red, red)';
    var aNorm = 'linear-gradient(rgb(255, 0, 0), rgb(255, 0, 0))';
    var lc = normGradSpace(c0);
    var ls = normGradSpace(s0);
    if (lc === a || lc === aNorm || ls === a || ls === aNorm) {
      return 'none';
    }
    return a;
  }

  // ---------------------------------------------------------------------------
  // E4: Grid track list parser, serialiser, expansion and drag math
  // ---------------------------------------------------------------------------

  var GRID_OVERLAY_MAX_TRACKS = 48;

  function formatGridNum(n) {
    var rounded = Math.round(n * 10000) / 10000;
    if (rounded === 0) rounded = 0;
    return String(rounded);
  }

  function cloneTrackSize(t) {
    if (!t) return null;
    if (t.type === 'length') return { type: 'length', value: t.value, unit: t.unit || '' };
    if (t.type === 'percentage') return { type: 'percentage', value: t.value, unit: '%' };
    if (t.type === 'fr') return { type: 'fr', value: t.value, unit: 'fr' };
    if (t.type === 'auto' || t.type === 'min-content' || t.type === 'max-content') {
      return { type: t.type };
    }
    if (t.type === 'fit-content') {
      return { type: 'fit-content', limit: cloneTrackSize(t.limit) };
    }
    if (t.type === 'minmax') {
      return { type: 'minmax', min: cloneTrackSize(t.min), max: cloneTrackSize(t.max) };
    }
    return null;
  }

  function cloneTrackItem(item) {
    if (!item) return null;
    if (item.kind === 'track') {
      return {
        kind: 'track',
        names: item.names ? item.names.slice() : [],
        track: cloneTrackSize(item.track)
      };
    }
    if (item.kind === 'repeat') {
      var sub = [];
      for (var i = 0; i < item.tracks.length; i++) {
        sub.push(cloneTrackItem(item.tracks[i]));
      }
      return {
        kind: 'repeat',
        names: item.names ? item.names.slice() : [],
        count: item.count,
        tracks: sub,
        trailingNames: item.trailingNames ? item.trailingNames.slice() : []
      };
    }
    return null;
  }

  function cloneTrackModel(m) {
    if (!m) return null;
    if (m.kind === 'none') return { kind: 'none', items: [], trailingNames: [] };
    if (m.kind === 'subgrid') {
      return { kind: 'subgrid', items: [], trailingNames: [], raw: m.raw || 'subgrid' };
    }
    var items = [];
    for (var i = 0; i < m.items.length; i++) {
      var item = cloneTrackItem(m.items[i]);
      if (m.items[i].off) item.off = true;
      items.push(item);
    }
    return {
      kind: 'tracks',
      items: items,
      trailingNames: m.trailingNames ? m.trailingNames.slice() : []
    };
  }

  function collectBalancedParenTokens(tokens, startIdx) {
    var inner = [];
    var depth = 1;
    var i = startIdx;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'bad-string' || tok.type === 'bad-url') return null;
      if (tok.type === 'function' || tok.type === '(') {
        depth++;
        inner.push(tok);
      } else if (tok.type === ')') {
        depth--;
        if (depth === 0) {
          return { tokens: inner, nextIdx: i + 1 };
        }
        inner.push(tok);
      } else {
        inner.push(tok);
      }
      i++;
    }
    return null;
  }

  // splitTopLevelCommasRaw: the grid parser splits on top-level
  // commas without trimming and keeps empty groups; the gradient parser's
  // splitTopLevelCommas trims and refuses empty segments. Two functions
  // with one name would let the later silently replace the earlier.
  function splitTopLevelCommasRaw(tokens) {
    var groups = [];
    var cur = [];
    var depth = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (tok.type === 'function' || tok.type === '(' || tok.type === '[') {
        depth++;
        cur.push(tok);
      } else if (tok.type === ')' || tok.type === ']') {
        depth--;
        if (depth < 0) return null;
        cur.push(tok);
      } else if (tok.type === ',' || tok.type === 'comma') {
        if (depth === 0) {
          groups.push(cur);
          cur = [];
        } else {
          cur.push(tok);
        }
      } else {
        cur.push(tok);
      }
    }
    if (depth !== 0) return null;
    groups.push(cur);
    return groups;
  }

  function stripWsTokens(tokens) {
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'whitespace') out.push(tokens[i]);
    }
    return out;
  }

  function parseLineNamesBracket(tokens, startIdx) {
    // Assumes tokens[startIdx].type === '['
    var names = [];
    var i = startIdx + 1;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'whitespace') {
        i++;
        continue;
      }
      if (tok.type === ']') {
        return { names: names, nextIdx: i + 1 };
      }
      if (tok.type === 'ident') {
        // CSS Grid forbids the keyword "span" (case-insensitive) as a custom line name.
        if (tok.value.toLowerCase() === 'span') return null;
        names.push(tok.value);
        i++;
        continue;
      }
      return null;
    }
    return null;
  }

  function parseSingleTrackArg(argTokens, mode) {
    var trimmed = [];
    var s = 0;
    var e = argTokens.length - 1;
    while (s <= e && argTokens[s].type === 'whitespace') s++;
    while (e >= s && argTokens[e].type === 'whitespace') e--;
    for (var i = s; i <= e; i++) trimmed.push(argTokens[i]);
    if (trimmed.length === 0) return null;
    var res = parseTrackSizeAt(trimmed, 0, mode);
    if (!res) return null;
    var rest = res.nextIdx;
    while (rest < trimmed.length && trimmed[rest].type === 'whitespace') rest++;
    if (rest !== trimmed.length) return null;
    return res.track;
  }

  // mode: 'full' | 'minmax-min' | 'minmax-max' | 'fit-limit'
  function parseTrackSizeAt(tokens, idx, mode) {
    var tok = tokens[idx];
    if (!tok) return null;

    if (tok.type === 'ident') {
      var lc = tok.value.toLowerCase();
      if (mode !== 'fit-limit' && (lc === 'auto' || lc === 'min-content' || lc === 'max-content')) {
        return { track: { type: lc }, nextIdx: idx + 1 };
      }
      return null;
    }

    if (tok.type === 'number') {
      if (tok.value === 0) {
        return { track: { type: 'length', value: 0, unit: '' }, nextIdx: idx + 1 };
      }
      return null;
    }

    if (tok.type === 'percentage') {
      if (tok.value < 0) return null;
      return { track: { type: 'percentage', value: tok.value, unit: '%' }, nextIdx: idx + 1 };
    }

    if (tok.type === 'dimension') {
      if (tok.value < 0) return null;
      var unitLc = tok.unit.toLowerCase();
      if (unitLc === 'fr') {
        if (mode === 'minmax-min' || mode === 'fit-limit') return null;
        return { track: { type: 'fr', value: tok.value, unit: 'fr' }, nextIdx: idx + 1 };
      }
      if (SHADOW_LENGTH_UNITS[unitLc]) {
        return { track: { type: 'length', value: tok.value, unit: unitLc }, nextIdx: idx + 1 };
      }
      return null;
    }

    if (tok.type === 'function') {
      var fnLc = tok.value.toLowerCase();
      var collected = collectBalancedParenTokens(tokens, idx + 1);
      if (!collected) return null;

      if (fnLc === 'minmax' && mode === 'full') {
        var parts = splitTopLevelCommasRaw(collected.tokens);
        if (!parts || parts.length !== 2) return null;
        var minSide = parseSingleTrackArg(parts[0], 'minmax-min');
        var maxSide = parseSingleTrackArg(parts[1], 'minmax-max');
        if (!minSide || !maxSide) return null;
        return { track: { type: 'minmax', min: minSide, max: maxSide }, nextIdx: collected.nextIdx };
      }

      if (fnLc === 'fit-content' && mode === 'full') {
        var lim = parseSingleTrackArg(collected.tokens, 'fit-limit');
        if (!lim) return null;
        return { track: { type: 'fit-content', limit: lim }, nextIdx: collected.nextIdx };
      }

      // env(), calc(), var(), or any unknown function -> refuse
      return null;
    }

    return null;
  }

  function parseRepeatBody(bodyTokens) {
    var tracks = [];
    var pendingNames = null;
    var i = 0;
    while (i < bodyTokens.length) {
      var tok = bodyTokens[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === 'bad-string' || tok.type === 'bad-url') return null;
      if (tok.type === '[') {
        if (pendingNames !== null) return null;
        var ln = parseLineNamesBracket(bodyTokens, i);
        if (!ln) return null;
        pendingNames = ln.names;
        i = ln.nextIdx;
        continue;
      }
      // Nested repeat() is invalid in CSS Grid
      if (tok.type === 'function' && tok.value.toLowerCase() === 'repeat') return null;
      var ts = parseTrackSizeAt(bodyTokens, i, 'full');
      if (!ts) return null;
      tracks.push({
        kind: 'track',
        names: pendingNames || [],
        track: ts.track
      });
      pendingNames = null;
      i = ts.nextIdx;
    }
    if (tracks.length === 0) return null;
    return {
      tracks: tracks,
      trailingNames: pendingNames || []
    };
  }

  function parseSubgridRemainder(tokens, startIdx) {
    // Subgrid allows optional line-name brackets and repeat(n|auto-fill, [names]+)
    var parts = ['subgrid'];
    var i = startIdx;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === '[') {
        var ln = parseLineNamesBracket(tokens, i);
        if (!ln) return null;
        parts.push('[' + ln.names.join(' ') + ']');
        i = ln.nextIdx;
        continue;
      }
      if (tok.type === 'function' && tok.value.toLowerCase() === 'repeat') {
        var col = collectBalancedParenTokens(tokens, i + 1);
        if (!col) return null;
        var segs = splitTopLevelCommasRaw(col.tokens);
        if (!segs || segs.length !== 2) return null;
        var cntToks = stripWsTokens(segs[0]);
        if (cntToks.length !== 1) return null;
        var cntStr = '';
        if (cntToks[0].type === 'number' && cntToks[0].flag === 'integer' && cntToks[0].value >= 1) {
          cntStr = String(cntToks[0].value);
        } else if (cntToks[0].type === 'ident' && cntToks[0].value.toLowerCase() === 'auto-fill') {
          cntStr = 'auto-fill';
        } else {
          return null;
        }
        var bParts = [];
        var bi = 0;
        while (bi < segs[1].length) {
          var bt = segs[1][bi];
          if (bt.type === 'whitespace') { bi++; continue; }
          if (bt.type === '[') {
            var bln = parseLineNamesBracket(segs[1], bi);
            if (!bln) return null;
            bParts.push('[' + bln.names.join(' ') + ']');
            bi = bln.nextIdx;
            continue;
          }
          return null;
        }
        if (bParts.length === 0) return null;
        parts.push('repeat(' + cntStr + ', ' + bParts.join(' ') + ')');
        i = col.nextIdx;
        continue;
      }
      return null;
    }
    return parts.join(' ');
  }

  function parseTrackList(input) {
    var str = String(input === null || input === undefined ? '' : input).trim();
    if (!str) return { kind: 'none', items: [], trailingNames: [] };

    var tokens = cssTokenize(str);
    var nonWs = stripWsTokens(tokens);
    if (nonWs.length === 0) return { kind: 'none', items: [], trailingNames: [] };

    if (nonWs.length === 1 && nonWs[0].type === 'ident' && nonWs[0].value.toLowerCase() === 'none') {
      return { kind: 'none', items: [], trailingNames: [] };
    }

    if (nonWs[0].type === 'ident' && nonWs[0].value.toLowerCase() === 'subgrid') {
      // Find index of first non-whitespace token in original tokens
      var firstIdx = 0;
      while (firstIdx < tokens.length && tokens[firstIdx].type === 'whitespace') firstIdx++;
      var subRaw = parseSubgridRemainder(tokens, firstIdx + 1);
      if (!subRaw) return null;
      return { kind: 'subgrid', items: [], trailingNames: [], raw: subRaw };
    }

    var items = [];
    var pendingNames = null;
    var i = 0;
    while (i < tokens.length) {
      var tok = tokens[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === 'bad-string' || tok.type === 'bad-url') return null;

      if (tok.type === '[') {
        if (pendingNames !== null) return null;
        var ln = parseLineNamesBracket(tokens, i);
        if (!ln) return null;
        pendingNames = ln.names;
        i = ln.nextIdx;
        continue;
      }

      if (tok.type === 'function' && tok.value.toLowerCase() === 'repeat') {
        var collected = collectBalancedParenTokens(tokens, i + 1);
        if (!collected) return null;
        var args = splitTopLevelCommasRaw(collected.tokens);
        if (!args || args.length !== 2) return null;
        var countToks = stripWsTokens(args[0]);
        if (countToks.length !== 1) return null;
        var countVal = null;
        if (countToks[0].type === 'number' && countToks[0].flag === 'integer' && countToks[0].value >= 1) {
          countVal = countToks[0].value;
        } else if (countToks[0].type === 'ident') {
          var clc = countToks[0].value.toLowerCase();
          if (clc === 'auto-fill' || clc === 'auto-fit') countVal = clc;
        }
        if (countVal === null) return null;

        var repBody = parseRepeatBody(args[1]);
        if (!repBody) return null;

        items.push({
          kind: 'repeat',
          names: pendingNames || [],
          count: countVal,
          tracks: repBody.tracks,
          trailingNames: repBody.trailingNames
        });
        pendingNames = null;
        i = collected.nextIdx;
        continue;
      }

      var ts = parseTrackSizeAt(tokens, i, 'full');
      if (!ts) return null;
      items.push({
        kind: 'track',
        names: pendingNames || [],
        track: ts.track
      });
      pendingNames = null;
      i = ts.nextIdx;
    }

    if (items.length === 0) return null;
    return {
      kind: 'tracks',
      items: items,
      trailingNames: pendingNames || []
    };
  }

  function serialiseTrackSize(t) {
    if (!t) return '';
    if (t.type === 'length') {
      if (t.value === 0 && !t.unit) return '0';
      return formatGridNum(t.value) + (t.unit || 'px');
    }
    if (t.type === 'percentage') return formatGridNum(t.value) + '%';
    if (t.type === 'fr') return formatGridNum(t.value) + 'fr';
    if (t.type === 'auto' || t.type === 'min-content' || t.type === 'max-content') return t.type;
    if (t.type === 'fit-content') return 'fit-content(' + serialiseTrackSize(t.limit) + ')';
    if (t.type === 'minmax') return 'minmax(' + serialiseTrackSize(t.min) + ', ' + serialiseTrackSize(t.max) + ')';
    return '';
  }

  function serialiseRepeatOnly(rep) {
    var inner = [];
    for (var i = 0; i < rep.tracks.length; i++) {
      var tr = rep.tracks[i];
      if (tr.names && tr.names.length) inner.push('[' + tr.names.join(' ') + ']');
      inner.push(serialiseTrackSize(tr.track));
    }
    if (rep.trailingNames && rep.trailingNames.length) {
      inner.push('[' + rep.trailingNames.join(' ') + ']');
    }
    return 'repeat(' + rep.count + ', ' + inner.join(' ') + ')';
  }

  function serialiseTrackList(model) {
    if (!model || model.kind === 'none') return 'none';
    if (model.kind === 'subgrid') return model.raw || 'subgrid';
    if (!model.items || model.items.length === 0) return 'none';

    var parts = [];
    for (var i = 0; i < model.items.length; i++) {
      var it = model.items[i];
      if (it.names && it.names.length) parts.push('[' + it.names.join(' ') + ']');
      if (it.kind === 'track') {
        parts.push(serialiseTrackSize(it.track));
      } else if (it.kind === 'repeat') {
        parts.push(serialiseRepeatOnly(it));
      }
    }
    if (model.trailingNames && model.trailingNames.length) {
      parts.push('[' + model.trailingNames.join(' ') + ']');
    }
    return parts.join(' ');
  }

  function arraysEqualExact(a, b) {
    var la = a ? a.length : 0;
    var lb = b ? b.length : 0;
    if (la !== lb) return false;
    for (var i = 0; i < la; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function trackSizesEqual(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === 'auto' || a.type === 'min-content' || a.type === 'max-content') return true;
    if (a.type === 'length') {
      if (Math.abs(a.value - b.value) > 1e-6) return false;
      if (a.value === 0 && b.value === 0) {
        var ua = a.unit || '';
        var ub = b.unit || '';
        if ((ua === '' || ua === 'px') && (ub === '' || ub === 'px')) return true;
      }
      return (a.unit || '') === (b.unit || '');
    }
    if (a.type === 'percentage' || a.type === 'fr') {
      return Math.abs(a.value - b.value) <= 1e-6;
    }
    if (a.type === 'fit-content') {
      return trackSizesEqual(a.limit, b.limit);
    }
    if (a.type === 'minmax') {
      return trackSizesEqual(a.min, b.min) && trackSizesEqual(a.max, b.max);
    }
    return false;
  }

  function trackItemsEqual(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (!arraysEqualExact(a.names, b.names)) return false;
    if (a.kind === 'track') return trackSizesEqual(a.track, b.track);
    if (a.kind === 'repeat') {
      if (a.count !== b.count) return false;
      if (!arraysEqualExact(a.trailingNames, b.trailingNames)) return false;
      if (a.tracks.length !== b.tracks.length) return false;
      for (var i = 0; i < a.tracks.length; i++) {
        if (!trackItemsEqual(a.tracks[i], b.tracks[i])) return false;
      }
      return true;
    }
    return false;
  }

  function trackModelsEqual(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === 'none') return true;
    if (a.kind === 'subgrid') return (a.raw || 'subgrid') === (b.raw || 'subgrid');
    if (!arraysEqualExact(a.trailingNames, b.trailingNames)) return false;
    if (a.items.length !== b.items.length) return false;
    for (var i = 0; i < a.items.length; i++) {
      if (!trackItemsEqual(a.items[i], b.items[i])) return false;
    }
    return true;
  }

  function normaliseGridSpecifiedTokens(cssStr) {
    var toks = cssTokenize(String(cssStr || ''));
    var out = [];
    var inBracket = false;
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t.type === 'whitespace') continue;
      if (t.type === '[') { inBracket = true; out.push('['); continue; }
      if (t.type === ']') { inBracket = false; out.push(']'); continue; }
      if (t.type === 'ident') {
        out.push('I:' + (inBracket ? t.value : t.value.toLowerCase()));
      } else if (t.type === 'function') {
        out.push('F:' + t.value.toLowerCase() + '(');
      } else if (t.type === 'dimension') {
        var u = t.unit.toLowerCase();
        if (t.value === 0 && (u === 'px' || SHADOW_LENGTH_UNITS[u])) {
          out.push('L:0');
        } else {
          out.push('D:' + formatGridNum(t.value) + u);
        }
      } else if (t.type === 'number') {
        if (t.value === 0) out.push('L:0');
        else out.push('N:' + formatGridNum(t.value));
      } else if (t.type === 'percentage') {
        out.push('P:' + formatGridNum(t.value) + '%');
      } else {
        out.push('T:' + t.type + ':' + t.value);
      }
    }
    return out.join('|');
  }

  function gridSpecifiedMatches(S0, specifiedAfter) {
    var s0Trim = String(S0 || '').trim();
    var afterTrim = String(specifiedAfter || '').trim();
    if (!afterTrim) return false;
    if ((!s0Trim || s0Trim.toLowerCase() === 'none') && afterTrim.toLowerCase() === 'none') {
      return true;
    }
    return normaliseGridSpecifiedTokens(s0Trim) === normaliseGridSpecifiedTokens(afterTrim);
  }

  function pickGridSentinel(c0, s0) {
    var a = '13px';
    var b = '29px';
    var cNorm = String(c0 || '').trim();
    var sNorm = String(s0 || '').trim();
    if (cNorm === a || sNorm === a) return b;
    return a;
  }

  function expandTrackList(model) {
    if (!model || model.kind !== 'tracks') {
      return { expandable: false, reason: model ? model.kind : 'none', tracks: [] };
    }
    var out = [];
    for (var i = 0; i < model.items.length; i++) {
      var it = model.items[i];
      if (it.kind === 'track') {
        out.push({
          index: out.length,
          track: it.track,
          itemIdx: i,
          inRepeat: false
        });
      } else if (it.kind === 'repeat') {
        if (typeof it.count !== 'number') {
          return { expandable: false, reason: 'auto-repeat', tracks: [] };
        }
        var repRaw = serialiseRepeatOnly(it);
        var startExpanded = out.length;
        for (var r = 0; r < it.count; r++) {
          for (var j = 0; j < it.tracks.length; j++) {
            out.push({
              index: out.length,
              track: it.tracks[j].track,
              itemIdx: i,
              inRepeat: true,
              repeatIter: r,
              repeatSubIdx: j,
              repeatCount: it.count,
              repeatTracksLen: it.tracks.length,
              repeatRaw: repRaw,
              repeatStartExpandedIdx: startExpanded
            });
          }
        }
      }
    }
    return { expandable: true, reason: '', tracks: out };
  }

  function concatLineNames(a, b) {
    var res = [];
    if (a && a.length) {
      for (var i = 0; i < a.length; i++) res.push(a[i]);
    }
    if (b && b.length) {
      for (var j = 0; j < b.length; j++) res.push(b[j]);
    }
    return res;
  }

  // Expand a single integer repeat() item in place, preserving all line names
  // across iterations and merging adjacent bracket lists per CSS Grid §7.2.3.1.
  function expandRepeatInModel(model, itemIdx) {
    var next = cloneTrackModel(model);
    var rep = next.items[itemIdx];
    if (!rep || rep.kind !== 'repeat' || typeof rep.count !== 'number') return null;

    var origRepeatRaw = serialiseRepeatOnly(rep);
    var expandedItems = [];
    for (var r = 0; r < rep.count; r++) {
      for (var j = 0; j < rep.tracks.length; j++) {
        var sub = rep.tracks[j];
        var names;
        if (r === 0 && j === 0) {
          names = concatLineNames(rep.names, sub.names);
        } else if (r > 0 && j === 0) {
          names = concatLineNames(rep.trailingNames, sub.names);
        } else {
          names = sub.names ? sub.names.slice() : [];
        }
        expandedItems.push({
          kind: 'track',
          names: names,
          track: cloneTrackSize(sub.track)
        });
      }
    }

    var args = [itemIdx, 1].concat(expandedItems);
    Array.prototype.splice.apply(next.items, args);

    if (rep.trailingNames && rep.trailingNames.length) {
      var afterIdx = itemIdx + expandedItems.length;
      if (afterIdx < next.items.length) {
        next.items[afterIdx].names = concatLineNames(rep.trailingNames, next.items[afterIdx].names);
      } else {
        next.trailingNames = concatLineNames(rep.trailingNames, next.trailingNames);
      }
    }

    return {
      model: next,
      startItemIdx: itemIdx,
      expandedCount: expandedItems.length,
      origRepeatRaw: origRepeatRaw
    };
  }

  function formatRepeatTracksNote(origRepeatRaw, expandedCount, changedSpecs) {
    if (!origRepeatRaw || !changedSpecs || !changedSpecs.length) return '';
    if (changedSpecs.length === 1) {
      return origRepeatRaw + ' written out as ' + expandedCount + ' tracks to change track ' +
        changedSpecs[0].num + ' to ' + changedSpecs[0].css;
    }
    return origRepeatRaw + ' written out as ' + expandedCount + ' tracks to change tracks ' +
      changedSpecs[0].num + ' and ' + changedSpecs[1].num + ' to ' +
      changedSpecs[0].css + ' and ' + changedSpecs[1].css;
  }

  // Classify a track size for boundary dragging per spec §2c.
  // minmax(0, Nfr) counts as Nfr and remembers its form so it writes back the same way.
  function classifyTrackForDrag(track) {
    if (!track) return { category: 'intrinsic' };
    if (track.type === 'length') {
      return { category: 'length', value: track.value, unit: track.unit || 'px' };
    }
    if (track.type === 'percentage') {
      return { category: 'percentage', value: track.value };
    }
    if (track.type === 'fr') {
      return { category: 'fr', value: track.value, isFlexMinmax: false, minUnit: '' };
    }
    if (track.type === 'minmax' &&
        track.min && track.min.type === 'length' && track.min.value === 0 &&
        track.max && track.max.type === 'fr') {
      return { category: 'fr', value: track.max.value, isFlexMinmax: true, minUnit: track.min.unit || '' };
    }
    return { category: 'intrinsic' };
  }

  function writeFrTrackSize(frValue, isFlexMinmax, minUnit) {
    var frObj = { type: 'fr', value: frValue, unit: 'fr' };
    if (isFlexMinmax) {
      return {
        type: 'minmax',
        min: { type: 'length', value: 0, unit: minUnit || '' },
        max: frObj
      };
    }
    return frObj;
  }

  // Evaluate the spec §2c pair-rule table for boundary between track i and track i+1.
  function evaluateBoundaryRule(leftTrack, rightTrack, wLeft, wRight) {
    var lc = classifyTrackForDrag(leftTrack);
    var rc = classifyTrackForDrag(rightTrack);

    if (lc.category === 'intrinsic' || rc.category === 'intrinsic') {
      return { mode: 'locked', reason: 'intrinsic', message: 'intrinsic track; edit it in the list' };
    }
    if (lc.category === 'length') {
      return { mode: 'left-length', unit: lc.unit || 'px', startVal: lc.value };
    }
    if (lc.category === 'percentage') {
      return { mode: 'left-percentage', startVal: lc.value };
    }
    if (lc.category === 'fr' && rc.category === 'length') {
      return { mode: 'right-length', unit: rc.unit || 'px', startVal: rc.value };
    }
    if (lc.category === 'fr' && rc.category === 'percentage') {
      return { mode: 'right-percentage', startVal: rc.value };
    }
    if (lc.category === 'fr' && rc.category === 'fr') {
      var rawQi = lc.value * 4;
      var rawQj = rc.value * 4;
      if (Math.abs(rawQi - Math.round(rawQi)) > 1e-6 || Math.abs(rawQj - Math.round(rawQj)) > 1e-6) {
        return { mode: 'locked', reason: 'non-quarter', message: 'edit these in the list' };
      }
      var qi = Math.round(rawQi);
      var qj = Math.round(rawQj);
      var Q = qi + qj;
      if (Q < 2) {
        return { mode: 'locked', reason: 'too-small', message: 'too small to split' };
      }
      var W = wLeft + wRight;
      var expectedLeft = W * (qi / Q);
      if (W <= 0 || Math.abs(wLeft - expectedLeft) > 1) {
        return { mode: 'locked', reason: 'content-holding', message: 'content is holding these tracks; edit them in the list' };
      }
      return {
        mode: 'fr-fr',
        qi: qi,
        qj: qj,
        Q: Q,
        wLeft: wLeft,
        wRight: wRight,
        leftFlexMinmax: lc.isFlexMinmax,
        leftMinUnit: lc.minUnit,
        rightFlexMinmax: rc.isFlexMinmax,
        rightMinUnit: rc.minUnit
      };
    }
    return { mode: 'locked', reason: 'intrinsic', message: 'edit it in the list' };
  }

  function computeFrFrSplit(rule, deltaLeftPx) {
    var W = rule.wLeft + rule.wRight;
    var wNewLeft = rule.wLeft + deltaLeftPx;
    var rawQi = Math.round(rule.Q * (wNewLeft / W));
    var nextQi = Math.max(1, Math.min(rule.Q - 1, rawQi));
    var nextQj = rule.Q - nextQi;
    return {
      qi: nextQi,
      qj: nextQj,
      leftFr: nextQi / 4,
      rightFr: nextQj / 4
    };
  }

  // Parse computed grid-template-columns / grid-template-rows into resolved px track sizes.
  // Returns [] for 'none'/empty, or null if non-px values are present.
  function parseResolvedTrackSizes(computedStr) {
    var s = String(computedStr || '').trim();
    if (!s || s.toLowerCase() === 'none') return [];
    var toks = cssTokenize(s);
    var sizes = [];
    var i = 0;
    while (i < toks.length) {
      var tok = toks[i];
      if (tok.type === 'whitespace') { i++; continue; }
      if (tok.type === '[') {
        var ln = parseLineNamesBracket(toks, i);
        if (!ln) return null;
        i = ln.nextIdx;
        continue;
      }
      if (tok.type === 'dimension' && tok.unit.toLowerCase() === 'px' && tok.value >= 0) {
        sizes.push(tok.value);
        i++;
        continue;
      }
      if (tok.type === 'number' && tok.value === 0) {
        sizes.push(0);
        i++;
        continue;
      }
      return null;
    }
    return sizes;
  }

  function readResolvedGapPx(element, gapProp) {
    if (!element) return 0;
    var cs = rowStyle(element);
    var raw = cs.getPropertyValue(gapProp).trim();
    var num = parseFloat(raw);
    if (!isNaN(num)) return Math.max(0, num);
    // Fallback to gap shorthand (e.g. JSDOM when gap is authored via shorthand)
    var sh = cs.getPropertyValue('gap').trim();
    if (sh && sh.toLowerCase() !== 'normal') {
      var parts = sh.split(/\s+/);
      var pick = (gapProp === 'column-gap' && parts.length >= 2) ? parts[1] : parts[0];
      var pnum = parseFloat(pick);
      if (!isNaN(pnum)) return Math.max(0, pnum);
    }
    return 0;
  }

  function gridUnitPxFactor(unit, element) {
    var u = String(unit || 'px').toLowerCase();
    if (u === 'px' || u === '') return 1;
    if (u === 'rem') {
      try { return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16; } catch (e) { return 16; }
    }
    if (u === 'em') {
      try { return parseFloat(getComputedStyle(element).fontSize) || 16; } catch (e2) { return 16; }
    }
    if (u === 'vw') return (window.innerWidth || 1000) / 100;
    if (u === 'vh') return (window.innerHeight || 800) / 100;
    if (u === 'ch') return 8;
    return UNIT_PX_FACTORS[u] || 1;
  }

  // Exported for tests on window.__devtool_style_editor._css
  var cssApi = {
    tokenize: cssTokenize,
    parseShadow: parseShadow,
    serialiseShadow: serialiseShadow,
    parseBackgroundImage: parseBackgroundImage,
    serialiseBackgroundImage: serialiseBackgroundImage,
    parseTrackList: parseTrackList,
    serialiseTrackList: serialiseTrackList
  };

  function cssPropToCamel(prop) {
    return String(prop || '').replace(/-([a-z])/g, function(_, c) { return c.toUpperCase(); });
  }

  function transitionProperties(element) {
    var list = getComputedStyle(element).getPropertyValue('transition-property') || 'all';
    return splitSelectorList(list).map(function(p) { return p.trim(); });
  }

  function probeWouldInterruptAnimation(element, property, transitions) {
    if (!element || typeof element.getAnimations !== 'function') return false;
    var anims;
    try { anims = element.getAnimations(); } catch (e) { return true; }
    if (!anims || !anims.length) return false;
    var camel = cssPropToCamel(property);
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (!a) continue;
      if (a.playState && a.playState !== 'running') continue;
      // Suspending 'all' would cancel even an unrelated transition.
      if (a.transitionProperty && transitions.indexOf('all') !== -1) return true;
      if (a.transitionProperty === property || a.transitionProperty === 'all' || a.property === property) {
        return true;
      }
      if (a.effect && typeof a.effect.getKeyframes === 'function') {
        try {
          var kfs = a.effect.getKeyframes();
          for (var ki = 0; ki < kfs.length; ki++) {
            if (kfs[ki] && (Object.prototype.hasOwnProperty.call(kfs[ki], camel) ||
                Object.prototype.hasOwnProperty.call(kfs[ki], property))) {
              return true;
            }
          }
        } catch (e2) { /* ignore */ }
      }
    }
    return false;
  }

  function isWidthScopeInactive() {
    if (state.scope === 'base' || isSelectorScope(state.scope)) return false;
    var label = editScopeLabel();
    if (label.indexOf('@container ') === 0) return !containerMatches(state.selectedElement, label);
    if (label.indexOf('@media ') !== 0) return false;
    var cond = scopeCondition(label).slice(7).trim();
    if (typeof window.matchMedia === 'function') {
      try { return !window.matchMedia(cond).matches; } catch (e) { return true; }
    }
    return true;
  }

  function getScopedValue(element, label, property) {
    if (!element) return '';
    var oid = element.getAttribute(SCOPE_OID_ATTR);
    if (!oid || !scopedRules[oid] || !scopedRules[oid][label]) return '';
    return scopedRules[oid][label][property] || '';
  }

  // Spec §0 I6: read the most authored value available for (element, property).
  function readVisualSourceValue(element, property) {
    var scopeLabel = editScopeLabel();
    // 1. Read the target ledger, including when editing a parent.
    var ledger = getLedger(element, false);
    var changes = element === state.selectedElement ? state.changes : ledger ? ledger.changes : [];
    for (var i = 0; i < changes.length; i++) {
      if (changes[i].property === property && changes[i].scope === scopeLabel) {
        return changes[i].current;
      }
    }
    // 2. Scoped preview rule (when in state/width scope)
    if (scopeLabel !== 'inline') {
      var scopedVal = getScopedValue(element, scopeLabel, property);
      if (scopedVal) return scopedVal;
      var sSrc = null;
      try { sSrc = authoredSource(element, property, '', scopeLabel); } catch (e) { sSrc = null; }
      if (sSrc && !sSrc.none && sSrc.value && !sSrc.via) return sSrc.value;
      return rowStyle(element).getPropertyValue(property).trim();
    }
    // 3. Inline style
    var inlineVal = element.style ? element.style.getPropertyValue(property).trim() : '';
    if (inlineVal) return inlineVal;
    // 4. authoredSource(...).value (when authored via shorthand, read the resolved longhand)
    var src = null;
    try { src = authoredSource(element, property, ''); } catch (e2) { src = null; }
    if (src && !src.none && src.value) {
      if (!src.via) return src.value;
      var compVia = getComputedStyle(element).getPropertyValue(property).trim();
      if (compVia) return compVia;
    }
    // 5. Fallback to computed value
    return getComputedStyle(element).getPropertyValue(property).trim();
  }

  function pickShadowSentinel(c0, s0) {
    var a = '0 1px 1px rgb(1, 2, 3)';
    var b = '1px 2px 3px rgb(4, 5, 6)';
    if (c0 === a || s0 === a) return b;
    return a;
  }

  function verifyCssomSpecified(property, value) {
    try {
      var scratch = document.createElement('div');
      scratch.style.setProperty(property, value);
      return scratch.style.getPropertyValue(property).trim();
    } catch (e) {
      return '';
    }
  }

  // Open guard per spec §2.0 (rev 7).
  function runVisualOpenGuard(original, property, opts) {
    var element = visualTarget(original);
    var parser = opts.parse;
    var serialiser = opts.serialise;
    var equalsFn = opts.equals;

    // 1. Refuse unrendered elements
    if (!element || !element.isConnected || typeof element.getClientRects !== 'function' || element.getClientRects().length === 0) {
      return { ok: false, reason: 'unrendered', notice: 'this element is not rendered; edit it where it is visible' };
    }

    // 2. Refuse animated properties without probing
    var transitions = transitionProperties(element);
    if (probeWouldInterruptAnimation(element, property, transitions)) {
      return { ok: false, reason: 'animating', notice: 'animating; edit when it settles' };
    }

    var S0 = readVisualSourceValue(original, property) || opts.initial || '';
    var C0 = rowStyle(element).getPropertyValue(property).trim();
    var parsedS0 = parser(S0);
    if (!parsedS0) {
      return { ok: false, reason: 'unparseable', notice: 'this value cannot be edited visually; edit it as text' };
    }

    var roundTrip = serialiser(parsedS0);

    // Inactive @media width scope: check model round-trip only
    if (isWidthScopeInactive()) {
      var reParsedInactive = parser(roundTrip);
      var specOkInactive = true;
      if (opts && typeof opts.specifiedMatches === 'function') {
        specOkInactive = !!opts.specifiedMatches(S0, roundTrip, parsedS0, reParsedInactive);
      }
      if (!reParsedInactive || !equalsFn(parsedS0, reParsedInactive) || !specOkInactive) {
        return { ok: false, reason: 'roundtrip', notice: 'this value cannot be edited visually; edit it as text' };
      }
      return {
        ok: true,
        parsed: parsedS0,
        sourceValue: S0,
        notice: 'checked without the page: this width is not active here',
        uncheckedPage: true
      };
    }

    var scopeLabel = editScopeLabel();
    var isScoped = scopeLabel !== 'inline';
    var origInlineVal = element.style.getPropertyValue(property);
    var origInlinePrio = element.style.getPropertyPriority(property);
    var origScopedVal = isScoped ? getScopedValue(original, scopeLabel, property) : '';

    var sentinel = (opts && typeof opts.pickSentinel === 'function')
      ? opts.pickSentinel(C0, S0)
      : pickShadowSentinel(C0, S0);
    var result;
    var resumeTransitions = pauseTransitions(element, property, transitions);

    try {
      // Step 2: Sentinel write through the same preview path and priority
      if (isScoped) {
        setScopedValue(original, scopeLabel, property, sentinel);
      } else {
        element.style.setProperty(property, sentinel, '');
      }
      var cSent = rowStyle(element).getPropertyValue(property).trim();
      if (cSent === C0) {
        result = { ok: false, reason: 'sentinel', notice: 'this property cannot be previewed on this element' };
      } else {
        // Step 3: Write serialise(parse(S0)) and check C1 === C0 and re-parse of specified value
        var specifiedAfter = '';
        if (isScoped) {
          setScopedValue(original, scopeLabel, property, roundTrip);
          specifiedAfter = verifyCssomSpecified(property, roundTrip);
        } else {
          element.style.removeProperty(property);
          element.style.setProperty(property, roundTrip, '');
          specifiedAfter = element.style.getPropertyValue(property).trim();
        }
        var C1 = rowStyle(element).getPropertyValue(property).trim();
        var cMatches = (C1 === C0) ||
          (opts.initial && !C0 && C1 === opts.initial && !S0) ||
          (!C0 && C1 === opts.initial && S0 === opts.initial) ||
          (C0 === '' && C1 === 'none' && (S0 === '' || S0.toLowerCase() === 'none'));
        var reParsed = specifiedAfter ? parser(specifiedAfter) : null;
        var specMatches = true;
        if (opts && typeof opts.specifiedMatches === 'function') {
          specMatches = !!opts.specifiedMatches(S0, specifiedAfter, parsedS0, reParsed);
        }
        if (!cMatches || !specifiedAfter || !reParsed || !equalsFn(parsedS0, reParsed) || !specMatches) {
          result = { ok: false, reason: 'roundtrip', notice: 'this value cannot be edited visually; edit it as text' };
        } else {
          result = { ok: true, parsed: parsedS0, sourceValue: S0 };
        }
      }
    } finally {
      // Step 4: Restore inline (value AND priority) or scoped declaration exactly
      if (isScoped) {
        setScopedValue(original, scopeLabel, property, origScopedVal);
      } else {
        if (origInlineVal) {
          element.style.setProperty(property, origInlineVal, origInlinePrio);
        } else {
          element.style.removeProperty(property);
        }
      }
      resumeTransitions();
    }

    return result;
  }

  // Snapshot the computed lists before writing (computed style is live).
  // Shorter lists cycle against transition-property, including across a
  // removed slot. Keep functional easings containing commas intact.
  function pauseTransitions(element, property, props) {
    var matches = [property, 'all'].concat(shorthandsFor(property));
    if (/^grid-(area|column|row)$/.test(property)) {
      matches.push('grid-area');
      ['grid-column', 'grid-row'].forEach(function(axis) {
        if (property === axis || property === 'grid-area') matches.push(axis, axis + '-start', axis + '-end');
      });
    }
    var keep = [];
    props.forEach(function(p, index) {
      if (matches.indexOf(p) === -1 && touchedPropertiesForRuleEdit(p, 'initial').indexOf(property) === -1) keep.push(index);
    });
    var originalStyle = element.getAttribute('style');
    function restoreStyle() {
      if (element.getAttribute('style') === originalStyle) return;
      if (originalStyle === null) element.removeAttribute('style');
      else element.setAttribute('style', originalStyle);
    }
    if (keep.length === props.length) return restoreStyle;

    var computed = rowStyle(element);
    var fields = ['property'];
    if (keep.length) fields.push('duration', 'delay', 'timing-function', 'behavior');
    var style = element.style;
    var changes = [];
    fields.forEach(function(field) {
      var name = 'transition-' + field;
      var value = computed.getPropertyValue(name);
      if (!value && field !== 'property') return;
      var list = splitSelectorList(value);
      changes.push({
        name: name,
        next: keep.length ? keep.map(function(index) { return list[index % list.length].trim(); }).join(', ') : 'none'
      });
    });
    changes.forEach(function(c) { style.setProperty(c.name, c.next, 'important'); });
    return function() {
      // Flush the restored target before re-enabling its transition.
      try { rowStyle(element).getPropertyValue(property); } catch (e) { /* flush only */ }
      restoreStyle();
    };
  }

  // Emit guard per spec §2.0.
  function runVisualEmitGuard(original, property, model, out, opts) {
    var element = visualTarget(original);
    var parser = opts.parse;
    var equalsFn = opts.equals;

    // 1. Model check: parse(out) must equal model (ignoring layer ids and off layers)
    var parsedOut = parser(out);
    if (!parsedOut || !equalsFn(model, parsedOut)) {
      return { ok: false, reason: 'model-mismatch', notice: 'could not apply value: output did not match model' };
    }

    // Inactive @media width scope: skip page checks
    if (isWidthScopeInactive()) {
      return { ok: true, notice: 'checked without the page: this width is not active here', uncheckedPage: true };
    }

    if (!element || !element.isConnected) {
      return { ok: false, reason: 'disconnected', notice: 'the element left the page' };
    }

    var scopeLabel = editScopeLabel();
    var isScoped = scopeLabel !== 'inline';
    var origInlineVal = element.style.getPropertyValue(property);
    var origInlinePrio = element.style.getPropertyPriority(property);
    var origScopedVal = isScoped ? getScopedValue(original, scopeLabel, property) : '';

    var transitions = transitionProperties(element);
    if (probeWouldInterruptAnimation(element, property, transitions)) {
      return { ok: false, reason: 'animating', notice: 'animating; edit when it settles' };
    }
    var cBefore = rowStyle(element).getPropertyValue(property).trim();
    var sentinel = (opts && typeof opts.pickSentinel === 'function')
      ? opts.pickSentinel(cBefore, out)
      : pickShadowSentinel(cBefore, out);
    var result;
    var resumeTransitions = pauseTransitions(element, property, transitions);

    try {
      // 2. Re-run sentinel through the same preview path and priority
      if (isScoped) {
        setScopedValue(original, scopeLabel, property, sentinel);
      } else {
        element.style.setProperty(property, sentinel, '');
      }
      var cSent = rowStyle(element).getPropertyValue(property).trim();
      if (cSent === cBefore) {
        result = { ok: false, reason: 'sentinel', notice: 'this property cannot be previewed on this element' };
      } else {
        // 3. Browser accepted `out`: clear then write `out`, verify specified is non-empty and re-parses to model
        var specifiedAfter = '';
        if (isScoped) {
          setScopedValue(original, scopeLabel, property, out);
          specifiedAfter = verifyCssomSpecified(property, out);
        } else {
          element.style.removeProperty(property);
          element.style.setProperty(property, out, '');
          specifiedAfter = element.style.getPropertyValue(property).trim();
        }
        var parsedAfter = specifiedAfter ? parser(specifiedAfter) : null;
        if (!specifiedAfter || !parsedAfter || !equalsFn(model, parsedAfter) ||
            (opts.acceptComputed && !opts.acceptComputed(rowStyle(element), model))) {
          result = { ok: false, reason: 'cssom-rejected', notice: (opts && opts.rejectNotice) || 'the browser rejected this shadow value' };
        } else {
          result = { ok: true };
        }
      }
    } finally {
      if (isScoped) {
        setScopedValue(original, scopeLabel, property, origScopedVal);
      } else {
        if (origInlineVal) {
          element.style.setProperty(property, origInlineVal, origInlinePrio);
        } else {
          element.style.removeProperty(property);
        }
      }
      resumeTransitions();
    }

    return result;
  }

  // ---------------------------------------------------------------------------
  // E2b: box-shadow / text-shadow visual editor
  // ---------------------------------------------------------------------------

  function defaultShadowColorForElement(element) {
    var textCol = '';
    if (element) {
      try { textCol = rowStyle(element).getPropertyValue('color').trim(); } catch (e) { textCol = ''; }
    }
    if (!textCol && document.body) {
      try { textCol = getComputedStyle(document.body).getPropertyValue('color').trim(); } catch (e2) { textCol = ''; }
    }
    var parsed = parseColor(textCol) || { r: 0, g: 0, b: 0, a: 1 };
    return 'rgba(' + parsed.r + ', ' + parsed.g + ', ' + parsed.b + ', 0.2)';
  }

  function makeDefaultShadowLayer(element, isTextShadow) {
    var col = defaultShadowColorForElement(element);
    if (isTextShadow) {
      return {
        id: nextShadowLayerId(),
        on: true,
        x: { value: 0, unit: '' },
        y: { value: 2, unit: 'px' },
        blur: { value: 4, unit: 'px' },
        color: col
      };
    }
    return {
      id: nextShadowLayerId(),
      on: true,
      inset: false,
      x: { value: 0, unit: '' },
      y: { value: 2, unit: 'px' },
      blur: { value: 4, unit: 'px' },
      spread: { value: 0, unit: '' },
      color: col
    };
  }

  // Reconstruct the full shadow layer list (active + off layers in their exact
  // positions, preserving ids) for (element, property, scope).
  function loadShadowLayersForSession(element, property, parsedActive, isTextShadow) {
    var scopeLabel = editScopeLabel();
    var saved = element ? getSavedShadowModel(element, property, scopeLabel) : null;
    if (saved && shadowModelsEqual(saved, parsedActive, isTextShadow)) {
      return saved;
    }

    // Merge active layers with any layersOff stored on the current change entry
    var active = parsedActive && parsedActive.layers ? cloneShadowLayers(parsedActive.layers) : [];
    var offList = null;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === property && state.changes[i].scope === scopeLabel) {
        if (state.changes[i].layersOff && state.changes[i].layersOff.length) {
          offList = state.changes[i].layersOff.slice();
        }
        break;
      }
    }
    if (!offList || offList.length === 0) {
      return active;
    }
    offList.sort(function(a, b) { return a.index - b.index; });
    var merged = active.slice();
    for (var oi = 0; oi < offList.length; oi++) {
      var off = offList[oi];
      var parsedOff = cssApi.parseShadow(off.css, isTextShadow);
      if (parsedOff && parsedOff.layers && parsedOff.layers.length > 0) {
        var offLayerObj = parsedOff.layers[0];
        offLayerObj.id = off.id || offLayerObj.id;
        offLayerObj.on = false;
        var pos = Math.max(0, Math.min(off.index, merged.length));
        merged.splice(pos, 0, offLayerObj);
      }
    }
    return merged;
  }

  function makeShadowGuardOpts(isTextShadow) {
    return {
      parse: function(s) { return cssApi.parseShadow(s, isTextShadow); },
      serialise: function(m) { return cssApi.serialiseShadow(m, isTextShadow); },
      equals: function(a, b) { return shadowModelsEqual(a, b, isTextShadow); }
    };
  }

  function buildShadowTextFallbackRow(value, noticeText, onChange) {
    var fallbackWrap = document.createElement('div');
    fallbackWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';
    fallbackWrap.appendChild(TextInput(value, onChange));
    if (noticeText) {
      var notice = document.createElement('div');
      notice.setAttribute('data-shadow-notice', '1');
      notice.setAttribute('role', 'alert');
      notice.textContent = noticeText;
      notice.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      fallbackWrap.appendChild(notice);
    }
    return fallbackWrap;
  }

  function ShadowControl(property, value, onChange) {
    var isTextShadow = property === 'text-shadow';
    var guardOpts = makeShadowGuardOpts(isTextShadow);
    var el = state.selectedElement;

    // Run open guard when we have a live element; otherwise validate parseability.
    if (el) {
      var initialGuard = runVisualOpenGuard(el, property, guardOpts);
      if (!initialGuard.ok) {
        return buildShadowTextFallbackRow(value, initialGuard.notice, onChange);
      }
    } else if (!cssApi.parseShadow(value, isTextShadow)) {
      return buildShadowTextFallbackRow(value, 'this value cannot be edited visually; edit it as text', onChange);
    }

    var lastApplied = String(value || '').trim();
    if (!lastApplied) lastApplied = 'none';

    var outer = document.createElement('div');
    outer.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';

    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0'
    ].join(';');

    var input = document.createElement('input');
    input.type = 'text';
    input.value = lastApplied;
    input.title = lastApplied;
    input.setAttribute('data-shadow-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var shadowBtn = document.createElement('button');
    shadowBtn.type = 'button';
    shadowBtn.setAttribute('data-shadow-button', '1');
    shadowBtn.setAttribute('aria-haspopup', 'dialog');
    shadowBtn.setAttribute('aria-expanded', 'false');
    shadowBtn.textContent = '\u25E7 \u25BE';
    shadowBtn.title = 'Edit ' + property;
    shadowBtn.style.cssText = [
      'font-size: 11px',
      'font-weight: 500',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap',
      'line-height: 1.4'
    ].join(';');

    wrap.appendChild(input);
    wrap.appendChild(shadowBtn);
    outer.appendChild(wrap);

    var rowNoticeEl = null;
    function setRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      rowNoticeEl = null;
      if (!msg) return;
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-shadow-notice', '1');
      rowNoticeEl.setAttribute('role', 'alert');
      rowNoticeEl.textContent = msg;
      rowNoticeEl.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      outer.appendChild(rowNoticeEl);
    }

    function downgradeToTextRow(noticeMsg) {
      fallbackToCSS(shadowBtn);
      setRowNotice(noticeMsg);
    }

    function commitTypedShadow() {
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v) {
        input.value = lastApplied;
        return;
      }
      lastApplied = v;
      input.title = v;
      if (state.selectedElement) {
        var parsedTyped = cssApi.parseShadow(v, isTextShadow);
        setSavedShadowModel(state.selectedElement, property, editScopeLabel(), parsedTyped ? parsedTyped.layers : null);
      }
      if (typeof onChange === 'function') {
        onChange(v, { commitStep: true });
      }
    }

    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitTypedShadow();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedShadow();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    var openPopover = null;
    var outsideDownHandler = null;
    var openColorMenu = null;
    var activeDragCancel = null;

    function closeColorMenu() {
      if (!openColorMenu) return;
      var cm = openColorMenu;
      openColorMenu = null;
      if (cm.parentNode) cm.parentNode.removeChild(cm);
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-shadow-color');
      }
    }

    function closeShadowPopover(restoreFocus) {
      closeColorMenu();
      if (typeof activeDragCancel === 'function') {
        activeDragCancel();
        activeDragCancel = null;
      }
      if (!openPopover) return;
      if (openPopover._closeUnitMenu) openPopover._closeUnitMenu(false);
      var p = openPopover;
      openPopover = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-shadow-editor');
      }
      shadowBtn.setAttribute('aria-expanded', 'false');
      if (state.activeMenuCloser === closeShadowPopover) {
        state.activeMenuCloser = null;
      }
      if (state.activeShadowRefresh === refreshOpenPopover) {
        state.activeShadowRefresh = null;
      }
      if (restoreFocus && typeof shadowBtn.focus === 'function') {
        try { shadowBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    var currentLayers = [];
    var activeShadowId;
    var renderLayersFn = null;
    var popoverNoticeEl = null;

    function refreshOpenPopover(prop) {
      if (prop && prop !== property) return;
      if (!openPopover || !state.selectedElement) return;
      var s0 = readVisualSourceValue(state.selectedElement, property);
      var parsed = cssApi.parseShadow(s0, isTextShadow);
      if (!parsed) {
        closeShadowPopover(false);
        return;
      }
      currentLayers = loadShadowLayersForSession(state.selectedElement, property, parsed, isTextShadow);
      lastApplied = cssApi.serialiseShadow({ layers: currentLayers }, isTextShadow);
      input.value = lastApplied;
      input.title = lastApplied;
      if (typeof renderLayersFn === 'function') renderLayersFn();
    }

    function showPopoverNotice(msg) {
      if (popoverNoticeEl) {
        popoverNoticeEl.textContent = msg;
        popoverNoticeEl.style.display = msg ? 'block' : 'none';
      }
      if (msg) {
        var toast = window.__devtool_toast;
        if (toast && typeof toast.show === 'function') {
          try { toast.show({ type: 'warning', title: property, message: msg }); } catch (e) { /* ignore */ }
        }
      }
    }

    function openShadowPopover() {
      if (openPopover) {
        closeShadowPopover(true);
        return;
      }
      if (typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var curEl = state.selectedElement;
      var parsedInitial = null;
      var openNotice = '';
      if (curEl) {
        var guard = runVisualOpenGuard(curEl, property, guardOpts);
        if (!guard.ok) {
          downgradeToTextRow(guard.notice);
          return;
        }
        parsedInitial = guard.parsed;
        openNotice = guard.notice || '';
      } else {
        parsedInitial = cssApi.parseShadow(lastApplied, isTextShadow);
        if (!parsedInitial) {
          downgradeToTextRow('this value cannot be edited visually; edit it as text');
          return;
        }
      }

      currentLayers = loadShadowLayersForSession(curEl, property, parsedInitial, isTextShadow);
      if (curEl) {
        setSavedShadowModel(curEl, property, editScopeLabel(), currentLayers);
      }

      var popover = document.createElement('div');
      popover.setAttribute('data-shadow-editor', '1');
      popover.setAttribute('data-shadow-property', property);
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', property + ' editor');
      popover.tabIndex = -1;
      var hdrActions = ui.popover(popover, property, closeShadowPopover);
      var addBtn = hdrActions.appendChild(ui.button('+ Add shadow'));
      addBtn.setAttribute('data-shadow-add', '1');
      addBtn.style.height = '24px';

      // Notice banner
      popoverNoticeEl = document.createElement('div');
      popoverNoticeEl.setAttribute('data-shadow-editor-notice', '1');
      popoverNoticeEl.setAttribute('role', 'alert');
      popoverNoticeEl.style.cssText = [
        'display: ' + (openNotice ? 'block' : 'none'),
        'padding: 5px 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: #fef2f2',
        'border: 1px solid ' + TOKENS.colors.error,
        'color: ' + TOKENS.colors.error,
        'font-size: 11px',
        'line-height: 1.35',
        'flex-shrink: 0'
      ].join(';');
      popoverNoticeEl.textContent = openNotice;
      popover.appendChild(popoverNoticeEl);

      // Layers container
      var listEl = ui.body(popover);
      listEl.setAttribute('data-shadow-list', '1');

      function previewLive(layersSnapshot) {
        var target = state.selectedElement;
        if (!target || !target.isConnected) return;
        var out = cssApi.serialiseShadow({ layers: layersSnapshot }, isTextShadow);
        var scopeLabel = editScopeLabel();
        if (scopeLabel !== 'inline') {
          setScopedValue(target, scopeLabel, property, out);
        } else {
          target.style.setProperty(property, out);
        }
        input.value = out;
        input.title = out;
      }

      function commitLayers(nextLayers, prevLayersSnapshot, restoreBeforeCommit) {
        var target = state.selectedElement;
        if (target && !target.isConnected) {
          showPopoverNotice('the element left the page');
          closeShadowPopover(false);
          attachPending();
          return false;
        }

        // Restore live preview before emit guard + applyInlineStyleEdit so the
        // guard checks against the pre-drag state and history records the true
        // pre-drag value.
        if (typeof restoreBeforeCommit === 'function') {
          restoreBeforeCommit();
        }

        var nextModel = { layers: nextLayers };
        var out = cssApi.serialiseShadow(nextModel, isTextShadow);

        if (target) {
          var emitRes = runVisualEmitGuard(target, property, nextModel, out, guardOpts);
          if (!emitRes.ok) {
            showPopoverNotice(emitRes.notice);
            // Revert UI to previous committed layers
            currentLayers = cloneShadowLayers(prevLayersSnapshot);
            renderLayers();
            return false;
          }
          if (emitRes.notice) showPopoverNotice(emitRes.notice);
          else showPopoverNotice('');
        }

        currentLayers = cloneShadowLayers(nextLayers);
        lastApplied = out;
        input.value = out;
        input.title = out;

        var layersOff = computeLayersOff(currentLayers, isTextShadow);
        if (typeof onChange === 'function') {
          onChange(out, {
            commitStep: true,
            layersOff: layersOff,
            shadowModel: cloneShadowLayers(currentLayers),
            prevShadowModel: cloneShadowLayers(prevLayersSnapshot)
          });
        }
        renderLayers();
        return true;
      }

      addBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        var prev = cloneShadowLayers(currentLayers);
        var next = cloneShadowLayers(currentLayers);
        next.push(makeDefaultShadowLayer(state.selectedElement, isTextShadow));
        activeShadowId = next[next.length - 1].id;
        commitLayers(next, prev);
      });

      function openLayerColorMenu(anchorBtn, layerId) {
        closeColorMenu();
        var layerIdx = -1;
        for (var i = 0; i < currentLayers.length; i++) {
          if (currentLayers[i].id === layerId) { layerIdx = i; break; }
        }
        if (layerIdx < 0) return;
        var layer = currentLayers[layerIdx];
        var initialColor = layer.color || defaultShadowColorForElement(state.selectedElement);

        var menu = document.createElement('div');
        menu.setAttribute('data-shadow-color-menu', '1');
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', 'Shadow colour');
        menu.style.cssText = [
          'position: fixed',
          'z-index: ' + (SE_Z.panel + 2),
          'background: ' + TOKENS.colors.surface,
          'border: 1px solid ' + TOKENS.colors.border,
          'border-radius: ' + TOKENS.radius.sm,
          'box-shadow: 0 6px 20px rgba(0,0,0,0.2)',
          'padding: 8px',
          'width: 220px',
          'box-sizing: border-box'
        ].join(';');

        var cp = ColorPicker(initialColor, function(newColor) {
          var prev = cloneShadowLayers(currentLayers);
          var next = cloneShadowLayers(currentLayers);
          for (var li = 0; li < next.length; li++) {
            if (next[li].id === layerId) {
              next[li].color = newColor;
              break;
            }
          }
          commitLayers(next, prev);
        });
        menu.appendChild(cp);

        menu.addEventListener('keydown', function(e) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeColorMenu();
            if (typeof anchorBtn.focus === 'function') {
              try { anchorBtn.focus(); } catch (err) { /* ignore */ }
            }
          }
        });

        var host = popover.parentNode || document.body;
        host.appendChild(menu);
        openColorMenu = menu;
        menu._closeMenu = closeColorMenu;
        placeMenu(anchorBtn, menu, state.panel);

        if (window.__devtoolOverlayStack) {
          window.__devtoolOverlayStack.push('style-editor-shadow-color', function() {
            closeColorMenu();
          });
        }
      }

      function createLengthField(layer, fieldKey, labelText, minVal) {
        var lenObj = layer[fieldKey] || { value: 0, unit: '' };
        var box = document.createElement('div');
        box.style.cssText = 'display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0;';

        var lbl = box.appendChild(ui.caption(labelText));
        lbl.style.cssText += ';min-height:24px;line-height:24px;cursor:ew-resize;user-select:none;touch-action:none';
        lbl.title = labelText + ': drag to scrub (Esc to cancel)';
        var unit = lenObj.unit || 'px';
        var units = ['px', 'rem', 'em', 'vw', 'vh', 'ch'];
        if (units.indexOf(unit) < 0) units.push(unit);
        var row = box.appendChild(ui.field({
          label: labelText, value: lenObj.value, unit: unit, units: units,
          onUnit: function(u) {
            if (u === unit) return;
            var next = cloneShadowLayers(currentLayers);
            next.forEach(function(item) {
              if (item.id === layer.id) item[fieldKey] = { value: convertUnit(lenObj.value, unit, u, property), unit: u };
            });
            commitLayers(next, currentLayers);
          }
        }));
        row.style.flex = 'none';
        row.suffix.setAttribute('data-shadow-unit', fieldKey);
        var numInput = row.input;
        if (minVal != null) numInput.min = String(minVal);
        numInput.disabled = layer.on === false;
        numInput.setAttribute('data-shadow-field', fieldKey);
        numInput.setAttribute('data-shadow-layer-id', layer.id);

        function commitField() {
          var rawNum = parseFloat(numInput.value);
          if (isNaN(rawNum)) {
            numInput.value = String(lenObj.value);
            return;
          }
          if (minVal !== null && minVal !== undefined && rawNum < minVal) rawNum = minVal;
          numInput.value = String(rawNum);
          if (rawNum === lenObj.value) return;
          var prev = cloneShadowLayers(currentLayers);
          var next = cloneShadowLayers(currentLayers);
          for (var i = 0; i < next.length; i++) {
            if (next[i].id === layer.id) {
              var keptUnit = (next[i][fieldKey] && next[i][fieldKey].unit) ? next[i][fieldKey].unit : (rawNum === 0 ? '' : 'px');
              next[i][fieldKey] = { value: rawNum, unit: keptUnit };
              break;
            }
          }
          commitLayers(next, prev);
        }

        numInput.addEventListener('change', commitField);
        numInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitField();
          }
        });

        // Label drag scrub: live preview during pointermove, ONE history step on pointerup, Escape cancels
        lbl.addEventListener('pointerdown', function(ev) {
          if (layer.on === false) return;
          ev.preventDefault();
          ev.stopPropagation();
          var startX = ev.clientX;
          var startVal = lenObj.value;
          var startUnit = lenObj.unit || '';
          var prevSnapshot = cloneShadowLayers(currentLayers);
          var draftVal = startVal;
          var moved = false;

          var target = state.selectedElement;
          var scopeLabel = editScopeLabel();
          var origInlineVal = target ? target.style.getPropertyValue(property) : '';
          var origInlinePrio = target ? target.style.getPropertyPriority(property) : '';
          var origScopedVal = (target && scopeLabel !== 'inline') ? getScopedValue(target, scopeLabel, property) : '';

          function restorePreview() {
            if (!target) return;
            if (scopeLabel !== 'inline') {
              setScopedValue(target, scopeLabel, property, origScopedVal);
            } else {
              if (origInlineVal) target.style.setProperty(property, origInlineVal, origInlinePrio);
              else target.style.removeProperty(property);
            }
          }

          function cleanupDrag() {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onCancel);
            if (activeDragCancel === onCancel) activeDragCancel = null;
          }

          function onMove(me) {
            var dx = Math.round(me.clientX - startX);
            if (dx === 0 && !moved) return;
            moved = true;
            var nextVal = startVal + dx;
            if (minVal !== null && minVal !== undefined && nextVal < minVal) nextVal = minVal;
            draftVal = nextVal;
            numInput.value = String(draftVal);
            var live = cloneShadowLayers(prevSnapshot);
            for (var i = 0; i < live.length; i++) {
              if (live[i].id === layer.id) {
                live[i][fieldKey] = { value: draftVal, unit: startUnit || (draftVal === 0 ? '' : 'px') };
                break;
              }
            }
            previewLive(live);
          }

          function onUp() {
            cleanupDrag();
            if (!moved || draftVal === startVal) {
              restorePreview();
              return;
            }
            var finalLayers = cloneShadowLayers(prevSnapshot);
            for (var i = 0; i < finalLayers.length; i++) {
              if (finalLayers[i].id === layer.id) {
                finalLayers[i][fieldKey] = { value: draftVal, unit: startUnit || (draftVal === 0 ? '' : 'px') };
                break;
              }
            }
            commitLayers(finalLayers, prevSnapshot, restorePreview);
          }

          function onCancel() {
            cleanupDrag();
            restorePreview();
            numInput.value = String(startVal);
            input.value = lastApplied;
            input.title = lastApplied;
          }

          activeDragCancel = onCancel;
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          document.addEventListener('pointercancel', onCancel);
        });

        return box;
      }

      function renderLayers() {
        listEl.innerHTML = '';
        if (!currentLayers.some(function(l) { return l.id === activeShadowId && l.on !== false; })) {
          var first = currentLayers.filter(function(l) { return l.on !== false; })[0];
          activeShadowId = first && first.id;
        }
        if (currentLayers.length === 0) {
          var empty = document.createElement('div');
          empty.setAttribute('data-shadow-empty', '1');
          empty.style.cssText = 'padding: 12px 6px; text-align: center; color: ' + TOKENS.colors.textMuted + '; font-size: 11px;';
          empty.textContent = 'No shadow layers. Click "+ Add shadow" to add one.';
          listEl.appendChild(empty);
          return;
        }

        for (var i = 0; i < currentLayers.length; i++) {
          (function(layer, idx) {
            var card = ui.layerCard({
              title: serialiseShadowLayer(layer, isTextShadow).replace(/(\d)px\b/g, '$1'),
              expanded: layer.id === activeShadowId,
              select: function() {
                if (layer.on !== false && activeShadowId !== layer.id) {
                  activeShadowId = layer.id;
                  renderLayers();
                }
              },
              color: layer.token ? null : layer.color || 'currentColor',
              grip: { index: idx, count: currentLayers.length, move: function(from, to) {
                var next = cloneShadowLayers(currentLayers);
                next.splice(to, 0, next.splice(from, 1)[0]);
                commitLayers(next, currentLayers);
              } },
              on: layer.on !== false,
              toggle: function() {
                var next = cloneShadowLayers(currentLayers);
                next[idx].on = layer.on === false;
                if (next[idx].on) activeShadowId = layer.id;
                commitLayers(next, currentLayers);
              },
              remove: function() {
                var next = cloneShadowLayers(currentLayers);
                next.splice(idx, 1);
                commitLayers(next, currentLayers);
              }
            });
            card.setAttribute('data-shadow-layer', layer.id);
            card.setAttribute('data-shadow-on', String(layer.on !== false));
            card.grip.setAttribute('data-shadow-drag', layer.id);
            card.grip.setAttribute('data-shadow-up', layer.id);
            card.grip.setAttribute('data-shadow-down', layer.id);
            card.toggle.setAttribute('data-shadow-toggle', layer.id);
            card.removeButton.setAttribute('data-shadow-remove', layer.id);

            // Token layer chip (toggled/reordered/removed only; not field-edited)
            if (layer.token) {
              var resolvedVal = '';
              if (state.selectedElement) {
                try { resolvedVal = rowStyle(state.selectedElement).getPropertyValue(layer.token).trim(); } catch (e) { resolvedVal = ''; }
              }
              var chip = document.createElement('div');
              chip.setAttribute('data-shadow-token-chip', layer.token);
              chip.style.cssText = [
                'display: flex',
                'flex-direction: column',
                'gap: 2px',
                'padding: 4px 6px',
                'border-radius: 4px',
                'border: 1px solid ' + TOKENS.colors.border,
                'background: ' + TOKENS.colors.surface,
                'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                'font-size: 11px'
              ].join(';');
              var chipName = document.createElement('span');
              chipName.style.cssText = 'color: ' + TOKENS.colors.primary + '; font-weight: 600;';
              chipName.textContent = serialiseShadowLayer(layer, isTextShadow);
              chip.appendChild(chipName);
              if (resolvedVal) {
                var chipResolved = document.createElement('span');
                chipResolved.setAttribute('data-shadow-token-resolved', '1');
                chipResolved.style.cssText = 'color: ' + TOKENS.colors.textMuted + '; font-size: 11px;';
                chipResolved.textContent = resolvedVal;
                chip.appendChild(chipResolved);
              }
              card.body.appendChild(chip);
            } else {
              // Fields row: x, y, blur, (spread for box-shadow)
              var fieldsRow = document.createElement('div');
              fieldsRow.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;';
              fieldsRow.appendChild(createLengthField(layer, 'x', 'X', null));
              fieldsRow.appendChild(createLengthField(layer, 'y', 'Y', null));
              fieldsRow.appendChild(createLengthField(layer, 'blur', 'Blur', 0));
              if (!isTextShadow) {
                fieldsRow.appendChild(createLengthField(layer, 'spread', 'Spread', null));
              }
              card.body.appendChild(fieldsRow);

              // Colour + Inset row
              var metaRow = document.createElement('div');
              metaRow.style.cssText = ui.row + 'flex-wrap:wrap;gap:6px';

              var colorBtn = ui.colorButton(layer.color || 'currentColor', function(b) { openLayerColorMenu(b, layer.id); });
              colorBtn.style.flex = '1 1 164px';
              colorBtn.setAttribute('data-shadow-color-btn', layer.id);
              metaRow.appendChild(colorBtn);
              if (!isTextShadow) {
                var inset = ui.segmented(['Outset', 'Inset'], layer.inset ? 'Inset' : 'Outset', function(v) {
                  var next = cloneShadowLayers(currentLayers);
                  next[idx].inset = v === 'Inset';
                  commitLayers(next, currentLayers);
                });
                inset.lastChild.setAttribute('data-shadow-inset', layer.id);
                metaRow.appendChild(inset);
              }
              card.body.appendChild(metaRow);
            }

            listEl.appendChild(card);
          })(currentLayers[i], i);
        }
      }

      renderLayersFn = renderLayers;
      renderLayers();

      popover.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (openColorMenu) {
            closeColorMenu();
          } else if (typeof activeDragCancel === 'function') {
            activeDragCancel();
          } else {
            closeShadowPopover(true);
          }
        }
      });
      popover._closeMenu = function() { closeShadowPopover(true); };

      var hostPanel = (shadowBtn && shadowBtn.closest && shadowBtn.closest('#__devtool-style-panel')) ||
        (state.panel && shadowBtn && state.panel.contains(shadowBtn) ? state.panel : null);
      var popoverHost = hostPanel || (shadowBtn && shadowBtn.isConnected ? document.body : outer);
      popoverHost.appendChild(popover);

      openPopover = popover;
      state.activeMenuCloser = closeShadowPopover;
      state.activeShadowRefresh = refreshOpenPopover;
      shadowBtn.setAttribute('aria-expanded', 'true');

      placeMenu(shadowBtn, popover, hostPanel || state.panel);

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-shadow-editor', function() {
          if (openColorMenu) {
            closeColorMenu();
            return;
          }
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
            // Re-push popover since Escape only cancelled the drag
            window.__devtoolOverlayStack.push('style-editor-shadow-editor', function() {
              closeShadowPopover(true);
            });
            return;
          }
          closeShadowPopover(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(popover) !== -1 || path.indexOf(shadowBtn) !== -1 ||
              (openColorMenu && path.indexOf(openColorMenu) !== -1)) {
            return;
          }
        } else if (popover.contains(e.target) || shadowBtn.contains(e.target) ||
            (openColorMenu && openColorMenu.contains(e.target))) {
          return;
        }
        closeShadowPopover(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    shadowBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      openShadowPopover();
    });

    return outer;
  }

  // ---------------------------------------------------------------------------
  // E3: Gradient visual editor (background-image)
  // ---------------------------------------------------------------------------

  var GRADIENT_INTERPOLATION_OPTIONS = [
    { value: '', label: 'Default' },
    { value: 'in srgb', label: 'in srgb' },
    { value: 'in srgb-linear', label: 'in srgb-linear' },
    { value: 'in display-p3', label: 'in display-p3' },
    { value: 'in a98-rgb', label: 'in a98-rgb' },
    { value: 'in prophoto-rgb', label: 'in prophoto-rgb' },
    { value: 'in rec2020', label: 'in rec2020' },
    { value: 'in lab', label: 'in lab' },
    { value: 'in oklab', label: 'in oklab' },
    { value: 'in xyz', label: 'in xyz' },
    { value: 'in xyz-d50', label: 'in xyz-d50' },
    { value: 'in xyz-d65', label: 'in xyz-d65' },
    { value: 'in hsl', label: 'in hsl' },
    { value: 'in hsl shorter hue', label: 'in hsl shorter hue' },
    { value: 'in hsl longer hue', label: 'in hsl longer hue' },
    { value: 'in hsl increasing hue', label: 'in hsl increasing hue' },
    { value: 'in hsl decreasing hue', label: 'in hsl decreasing hue' },
    { value: 'in hwb', label: 'in hwb' },
    { value: 'in lch', label: 'in lch' },
    { value: 'in oklch', label: 'in oklch' },
    { value: 'in oklch shorter hue', label: 'in oklch shorter hue' },
    { value: 'in oklch longer hue', label: 'in oklch longer hue' },
    { value: 'in oklch increasing hue', label: 'in oklch increasing hue' },
    { value: 'in oklch decreasing hue', label: 'in oklch decreasing hue' }
  ];

  function formatRgbOrRgba(r, g, b, a) {
    if (a !== undefined && a < 1) {
      var cleanA = Math.round(a * 1000) / 1000;
      return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + cleanA + ')';
    }
    return 'rgb(' + r + ', ' + g + ', ' + b + ')';
  }

  // Empty-start default gradient per spec §2b:
  // linear-gradient(180deg, <bg colour>, <bg colour darkened 10%>)
  // If background colour is transparent, use element text colour at 15% and 30% alpha.
  function makeDefaultGradientLayer(element) {
    var bgCol = '';
    if (element) {
      try { bgCol = rowStyle(element).getPropertyValue('background-color').trim(); } catch (e) { bgCol = ''; }
    }
    var parsedBg = parseColor(bgCol);
    var c1 = '';
    var c2 = '';

    if (parsedBg && parsedBg.a > 0) {
      c1 = formatRgbOrRgba(parsedBg.r, parsedBg.g, parsedBg.b, parsedBg.a);
      var hsl = rgbToHsl(parsedBg.r, parsedBg.g, parsedBg.b);
      var darkRgb = hslToRgb(hsl.h, hsl.s, Math.max(0, hsl.l - 10));
      c2 = formatRgbOrRgba(darkRgb.r, darkRgb.g, darkRgb.b, parsedBg.a);
    } else {
      var textCol = '';
      if (element) {
        try { textCol = rowStyle(element).getPropertyValue('color').trim(); } catch (e2) { textCol = ''; }
      }
      if (!textCol && document.body) {
        try { textCol = getComputedStyle(document.body).getPropertyValue('color').trim(); } catch (e3) { textCol = ''; }
      }
      var pt = parseColor(textCol) || { r: 0, g: 0, b: 0, a: 1 };
      c1 = 'rgba(' + pt.r + ', ' + pt.g + ', ' + pt.b + ', 0.15)';
      c2 = 'rgba(' + pt.r + ', ' + pt.g + ', ' + pt.b + ', 0.3)';
    }

    return {
      kind: 'gradient',
      type: 'linear',
      repeating: false,
      angle: '180deg',
      shape: '',
      size: '',
      position: '',
      from: '',
      interpolation: '',
      stops: [
        { color: c1 },
        { color: c2 }
      ]
    };
  }

  function makeGradientGuardOpts() {
    return {
      parse: function(s) { return cssApi.parseBackgroundImage(s); },
      serialise: function(m) { return cssApi.serialiseBackgroundImage(m); },
      equals: function(a, b) { return gradientModelsEqual(a, b); },
      pickSentinel: pickGradientSentinel,
      rejectNotice: 'the browser rejected this gradient value'
    };
  }

  function gradientSummary(layer) {
    var angle = layer.type === 'linear' ? ' ' + gradientAngleToDeg(layer.angle) + '°' : '';
    return layer.type + angle + ' · ' + layer.stops.filter(function(stop) { return !stop.off; }).length + ' stops';
  }

  // Keep the full description for assistive technology and live panel resizing.
  function updateGradientLabel(label) {
    var full = label.dataset.gradientSummary || label.textContent;
    label.dataset.gradientSummary = full;
    label.textContent = state.panelWidth < PANEL_NARROW_THRESHOLD ? full.replace(/ stops$/, '') : full;
  }

  function gradientAngleToDeg(angleStr) {
    var s = normGradSpace(angleStr);
    if (!s || s === 'to bottom') return 180;
    if (s === 'to top') return 0;
    if (s === 'to right') return 90;
    if (s === 'to left') return 270;
    if (s === 'to top right' || s === 'to right top') return 45;
    if (s === 'to bottom right' || s === 'to right bottom') return 135;
    if (s === 'to bottom left' || s === 'to left bottom') return 225;
    if (s === 'to top left' || s === 'to left top') return 315;
    var m = /^(-?\d+(?:\.\d+)?|\.\d+)(deg|rad|grad|turn)?$/i.exec(s);
    if (!m) return 180;
    var num = parseFloat(m[1]);
    var unit = (m[2] || 'deg').toLowerCase();
    if (unit === 'rad') return Math.round(num * 180 / Math.PI);
    if (unit === 'grad') return Math.round(num * 0.9);
    if (unit === 'turn') return Math.round(num * 360);
    return Math.round(num);
  }

  function parseStopPercent(posStr, isConic) {
    if (!posStr) return null;
    var s = String(posStr).trim();
    var pctMatch = /^(-?\d+(?:\.\d+)?|\.\d+)%$/.exec(s);
    if (pctMatch) return clampNum(parseFloat(pctMatch[1]), 0, 100);
    if (isConic) {
      var degMatch = /^(-?\d+(?:\.\d+)?|\.\d+)(deg|rad|grad|turn)$/i.exec(s);
      if (degMatch) {
        var v = parseFloat(degMatch[1]);
        var u = degMatch[2].toLowerCase();
        var d = u === 'turn' ? v * 360 : (u === 'rad' ? v * 180 / Math.PI : (u === 'grad' ? v * 0.9 : v));
        return clampNum((d / 360) * 100, 0, 100);
      }
    }
    return null;
  }

  // Compute display percentages (0..100) for every stop in a gradient layer
  // following CSS Images stop-position distribution without mutating authored stops.
  function computeStopDisplayPercents(stops, isConic) {
    var n = stops.length;
    var vals = [];
    for (var i = 0; i < n; i++) {
      vals.push(parseStopPercent(stops[i].pos, isConic));
    }
    if (n > 0 && vals[0] === null) vals[0] = 0;
    if (n > 1 && vals[n - 1] === null) vals[n - 1] = 100;
    var idx = 0;
    while (idx < n) {
      if (vals[idx] !== null) { idx++; continue; }
      var start = idx - 1;
      var end = idx;
      while (end < n && vals[end] === null) end++;
      var vStart = vals[start];
      var vEnd = vals[end];
      var span = end - start;
      for (var k = 1; k < span; k++) {
        vals[start + k] = vStart + (vEnd - vStart) * (k / span);
      }
      idx = end;
    }
    return vals;
  }

  function parsePositionToPercent(posStr) {
    var s = normGradSpace(posStr);
    if (!s || s === 'center' || s === 'center center') return { x: 50, y: 50 };
    var parts = s.split(' ');
    var x = 50;
    var y = 50;
    function kwToPct(k) {
      if (k === 'left' || k === 'top') return 0;
      if (k === 'right' || k === 'bottom') return 100;
      if (k === 'center') return 50;
      var pm = /^(-?\d+(?:\.\d+)?)%$/.exec(k);
      if (pm) return clampNum(parseFloat(pm[1]), 0, 100);
      return null;
    }
    if (parts.length === 1) {
      if (parts[0] === 'top' || parts[0] === 'bottom') {
        y = kwToPct(parts[0]);
      } else {
        var px1 = kwToPct(parts[0]);
        if (px1 !== null) x = px1;
      }
    } else if (parts.length >= 2) {
      var a = parts[0], b = parts[1];
      if ((a === 'top' || a === 'bottom') && (b === 'left' || b === 'right' || b === 'center')) {
        y = kwToPct(a);
        x = kwToPct(b);
      } else {
        var px = kwToPct(a);
        var py = kwToPct(b);
        if (px !== null) x = px;
        if (py !== null) y = py;
      }
    }
    return { x: x, y: y };
  }

  function buildGradientTextFallbackRow(value, noticeText, onChange) {
    var fallbackWrap = document.createElement('div');
    fallbackWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';
    fallbackWrap.appendChild(TextInput(value, onChange));
    if (noticeText) {
      var notice = document.createElement('div');
      notice.setAttribute('data-gradient-notice', '1');
      notice.setAttribute('role', 'alert');
      notice.textContent = noticeText;
      notice.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      fallbackWrap.appendChild(notice);
    }
    return fallbackWrap;
  }

  function GradientControl(property, value, onChange) {
    var mask = property === 'mask-image', maskConfig;
    var guardOpts = makeGradientGuardOpts();
    var el = state.selectedElement;

    if (el && !mask) {
      var initialGuard = runVisualOpenGuard(el, property, guardOpts);
      if (!initialGuard.ok) {
        return buildGradientTextFallbackRow(value, initialGuard.notice, onChange);
      }
    } else if (!mask && !cssApi.parseBackgroundImage(value)) {
      return buildGradientTextFallbackRow(value, 'this value cannot be edited visually; edit it as text', onChange);
    }

    var lastApplied = String(value || '').trim();
    if (!lastApplied) lastApplied = 'none';

    var outer = document.createElement('div');
    outer.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';

    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0'
    ].join(';');

    var input = document.createElement('input');
    input.type = 'text';
    input.value = lastApplied;
    input.title = lastApplied;
    input.setAttribute('data-gradient-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var gradBtn = document.createElement('button');
    gradBtn.type = 'button';
    if (mask) input.readOnly = true;
    gradBtn.setAttribute('data-gradient-button', '1');
    gradBtn.setAttribute('aria-haspopup', 'dialog');
    gradBtn.setAttribute('aria-expanded', 'false');
    gradBtn.textContent = '\u25D0 \u25BE';
    gradBtn.title = 'Edit ' + property;
    gradBtn.style.cssText = [
      'font-size: 11px',
      'font-weight: 500',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap',
      'line-height: 1.4'
    ].join(';');

    wrap.appendChild(input);
    wrap.appendChild(gradBtn);
    outer.appendChild(wrap);

    var rowNoticeEl = null;
    function setRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      rowNoticeEl = null;
      if (!msg) return;
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-gradient-notice', '1');
      rowNoticeEl.setAttribute('role', 'alert');
      rowNoticeEl.textContent = msg;
      rowNoticeEl.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      outer.appendChild(rowNoticeEl);
    }

    function downgradeToTextRow(noticeMsg) {
      fallbackToCSS(gradBtn);
      setRowNotice(noticeMsg);
    }

    function commitTypedGradient() {
      if (mask) return;
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v) {
        input.value = lastApplied;
        return;
      }
      lastApplied = v;
      input.title = v;
      if (typeof onChange === 'function') {
        onChange(v, { commitStep: true });
      }
    }

    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitTypedGradient();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedGradient();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    var openPopover = null;
    var outsideDownHandler = null;
    var openColorMenu = null;
    var crosshairOverlay = null;
    var activeDragCancel = null;

    function closeColorMenu() {
      if (!openColorMenu) return;
      var cm = openColorMenu;
      openColorMenu = null;
      if (cm.parentNode) cm.parentNode.removeChild(cm);
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-gradient-color');
      }
    }

    function closeCrosshair() {
      if (!crosshairOverlay) return;
      var ch = crosshairOverlay;
      crosshairOverlay = null;
      if (ch.parentNode) ch.parentNode.removeChild(ch);
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-gradient-crosshair');
      }
    }

    function closeGradientPopover(restoreFocus) {
      closeColorMenu();
      closeCrosshair();
      if (typeof activeDragCancel === 'function') {
        activeDragCancel();
        activeDragCancel = null;
      }
      if (!openPopover) return;
      if (openPopover._closeUnitMenu) openPopover._closeUnitMenu(false);
      var p = openPopover;
      openPopover = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-gradient-editor');
      }
      gradBtn.setAttribute('aria-expanded', 'false');
      if (state.activeMenuCloser === closeGradientPopover) {
        state.activeMenuCloser = null;
      }
      if (state.activeGradientRefresh === refreshOpenPopover) {
        state.activeGradientRefresh = null;
      }
      if (restoreFocus && typeof gradBtn.focus === 'function') {
        try { gradBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    var currentLayers = [];
    var selectedLayerIdx = -1;
    var selectedStopIdx = -1;
    var renderBodyFn = null;
    var popoverNoticeEl = null;

    // Preserve off layers and stops in the editor, outside the guarded CSS model.
    function activeImage(layers) {
      var active = cloneBackgroundLayers(layers).filter(function(l) { return !l.off; });
      active.forEach(function(l) {
        if (!l.stops) return;
        l.stops = l.stops.filter(function(stop) { return !stop.off; });
        if (l.stops.length) delete l.stops[0].hint;
      });
      return { layers: active };
    }
    function loadImage(parsed) {
      var saved = getSavedShadowModel(state.selectedElement, property, editScopeLabel());
      var loaded = saved && saved.kind === 'image' && gradientModelsEqual(activeImage(saved.layers), parsed)
        ? saved.layers : cloneBackgroundLayers(parsed.layers);
      return mask ? maskConfig.load(loaded) : loaded;
    }

    function ensureSelectedIndices() {
      if (selectedLayerIdx < 0 || selectedLayerIdx >= currentLayers.length ||
          (!mask && currentLayers[selectedLayerIdx].kind !== 'gradient') || currentLayers[selectedLayerIdx].off) {
        selectedLayerIdx = -1;
        for (var i = 0; i < currentLayers.length; i++) {
          if (!mask && currentLayers[i].kind !== 'gradient') continue;
          selectedLayerIdx = i;
          if (!currentLayers[i].off) break;
        }
      }
      if (selectedLayerIdx >= 0) {
        var stops = currentLayers[selectedLayerIdx].stops || [];
        if (!stops[selectedStopIdx] || stops[selectedStopIdx].off) {
          selectedStopIdx = -1;
        }
      } else {
        selectedStopIdx = -1;
      }
    }

    function refreshOpenPopover(prop) {
      if (prop && prop !== property && !(mask && /^mask-/.test(prop))) return;
      if (!openPopover || !state.selectedElement) return;
      var s0 = readVisualSourceValue(state.selectedElement, property);
      var parsed = guardOpts.parse(s0);
      if (!parsed) {
        closeGradientPopover(false);
        return;
      }
      currentLayers = loadImage(parsed);
      ensureSelectedIndices();
      lastApplied = cssApi.serialiseBackgroundImage(parsed);
      input.value = lastApplied;
      input.title = lastApplied;
      if (typeof renderBodyFn === 'function') renderBodyFn();
    }

    function showPopoverNotice(msg) {
      if (popoverNoticeEl) {
        popoverNoticeEl.textContent = msg;
        popoverNoticeEl.style.display = msg ? 'block' : 'none';
      }
      if (msg) {
        var toast = window.__devtool_toast;
        if (toast && typeof toast.show === 'function') {
          try { toast.show({ type: 'warning', title: property, message: msg }); } catch (e) { /* ignore */ }
        }
      }
    }

    function openGradientPopover() {
      if (openPopover) {
        closeGradientPopover(true);
        return;
      }
      if (typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var curEl = state.selectedElement;
      var parsedInitial = null;
      var openNotice = '';
      if (curEl) {
        var guard = runVisualOpenGuard(curEl, property, guardOpts);
        if (!guard.ok) {
          if (mask) input.value = lastApplied = readVisualSourceValue(curEl, property);
          downgradeToTextRow(mask && guard.reason === 'unparseable' ? maskConfig.notice : guard.notice);
          return;
        }
        parsedInitial = guard.parsed;
        openNotice = guard.notice || '';
      } else {
        parsedInitial = cssApi.parseBackgroundImage(lastApplied);
        if (!parsedInitial) {
          downgradeToTextRow('this value cannot be edited visually; edit it as text');
          return;
        }
      }

      if (mask) input.value = lastApplied = guardOpts.serialise(parsedInitial);
      currentLayers = loadImage(parsedInitial);
      selectedLayerIdx = -1;
      selectedStopIdx = -1;
      ensureSelectedIndices();

      var popover = document.createElement('div');
      popover.setAttribute('data-gradient-editor', '1');
      popover.setAttribute('data-gradient-property', property);
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', property + ' editor');
      popover.tabIndex = -1;
      var hdrActions = ui.popover(popover, property, closeGradientPopover);
      var addBtn = hdrActions.appendChild(ui.button('+ Add gradient'));
      addBtn.setAttribute('data-gradient-add', '1');
      addBtn.style.height = '24px';

      // Notice banner
      popoverNoticeEl = document.createElement('div');
      popoverNoticeEl.setAttribute('data-gradient-editor-notice', '1');
      popoverNoticeEl.setAttribute('role', 'alert');
      popoverNoticeEl.style.cssText = [
        'display: ' + (openNotice ? 'block' : 'none'),
        'padding: 5px 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: #fef2f2',
        'border: 1px solid ' + TOKENS.colors.error,
        'color: ' + TOKENS.colors.error,
        'font-size: 11px',
        'line-height: 1.35',
        'flex-shrink: 0'
      ].join(';');
      popoverNoticeEl.textContent = openNotice;
      popover.appendChild(popoverNoticeEl);

      // Scrollable body
      if (mask) popover.appendChild(ui.caption(maskConfig.hint));
      var bodyEl = ui.body(popover);
      bodyEl.setAttribute('data-gradient-body', '1');

      function capturePreviewState() {
        var target = state.selectedElement;
        var scopeLabel = editScopeLabel();
        var origInlineVal = target ? target.style.getPropertyValue(property) : '';
        var origInlinePrio = target ? target.style.getPropertyPriority(property) : '';
        var origScopedVal = (target && scopeLabel !== 'inline') ? getScopedValue(target, scopeLabel, property) : '';
        return function restorePreview() {
          if (!target) return;
          if (scopeLabel !== 'inline') {
            setScopedValue(target, scopeLabel, property, origScopedVal);
          } else {
            if (origInlineVal) target.style.setProperty(property, origInlineVal, origInlinePrio);
            else target.style.removeProperty(property);
          }
        };
      }

      function previewLive(layersSnapshot) {
        var target = state.selectedElement;
        if (!target || !target.isConnected) return;
        var out = cssApi.serialiseBackgroundImage(activeImage(layersSnapshot));
        var scopeLabel = editScopeLabel();
        if (scopeLabel !== 'inline') {
          setScopedValue(target, scopeLabel, property, out);
        } else {
          target.style.setProperty(property, out);
        }
        input.value = out;
        input.title = out;
      }

      function commitLayers(nextLayers, prevLayersSnapshot, restoreBeforeCommit) {
        var target = state.selectedElement;
        if (target && !target.isConnected) {
          showPopoverNotice('the element left the page');
          closeGradientPopover(false);
          attachPending();
          return false;
        }

        if (typeof restoreBeforeCommit === 'function') {
          restoreBeforeCommit();
        }

        var nextModel = activeImage(nextLayers);
        var out = cssApi.serialiseBackgroundImage(nextModel);

        if (target) {
          var emitRes = mask ? maskConfig.check(property, nextModel, out, guardOpts) :
            runVisualEmitGuard(target, property, nextModel, out, guardOpts);
          if (!emitRes.ok) {
            showPopoverNotice(emitRes.notice);
            currentLayers = cloneBackgroundLayers(prevLayersSnapshot);
            ensureSelectedIndices();
            renderBody();
            return false;
          }
          if (emitRes.notice) showPopoverNotice(emitRes.notice);
          else showPopoverNotice('');
        }

        var parallel = mask && maskConfig.edits(nextLayers);
        if (parallel && parallel.error) {
          showPopoverNotice(parallel.error);
          renderBody();
          return false;
        }
        currentLayers = cloneBackgroundLayers(nextLayers);
        ensureSelectedIndices();
        lastApplied = out;
        input.value = out;
        input.title = out;

        if (typeof onChange === 'function') {
          var options = { commitStep: true };
          if (nextLayers.some(function(l) { return l.off || (l.stops && l.stops.some(function(st) { return st.off; })); }) ||
              getSavedShadowModel(target, property, editScopeLabel())) {
            options.shadowModel = { kind: 'image', layers: nextLayers };
            options.prevShadowModel = { kind: 'image', layers: prevLayersSnapshot };
          }
          if (parallel && parallel.edits.length) {
            if (out !== cssApi.serialiseBackgroundImage(activeImage(prevLayersSnapshot)) || options.shadowModel) {
              parallel.edits.unshift({property:property,value:out,off:options.shadowModel});
            }
            commitExtensionProperties(property,parallel.edits);
          } else onChange(out, options);
        }
        if (mask) maskConfig.load(currentLayers);
        renderBody();
        return true;
      }

      addBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        var prev = cloneBackgroundLayers(currentLayers);
        var next = cloneBackgroundLayers(currentLayers);
        next.push(mask ? maskConfig.create() : makeDefaultGradientLayer(state.selectedElement));
        selectedLayerIdx = next.length - 1;
        selectedStopIdx = -1;
        commitLayers(next, prev);
      });

      function openStopColorMenu(anchorBtn, layerIndex, stopIndex) {
        closeColorMenu();
        var layer = currentLayers[layerIndex];
        if (!layer || layer.kind !== 'gradient' || !layer.stops[stopIndex]) return;
        var initialColor = layer.stops[stopIndex].color || '#000000';

        var menu = document.createElement('div');
        menu.setAttribute('data-gradient-color-menu', '1');
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', 'Gradient stop colour');
        menu.style.cssText = [
          'position: fixed',
          'z-index: ' + (SE_Z.panel + 2),
          'background: ' + TOKENS.colors.surface,
          'border: 1px solid ' + TOKENS.colors.border,
          'border-radius: ' + TOKENS.radius.sm,
          'box-shadow: 0 6px 20px rgba(0,0,0,0.2)',
          'padding: 8px',
          'width: 220px',
          'box-sizing: border-box'
        ].join(';');

        var cp = ColorPicker(initialColor, function(newColor) {
          var prev = cloneBackgroundLayers(currentLayers);
          var next = cloneBackgroundLayers(currentLayers);
          if (next[layerIndex] && next[layerIndex].stops && next[layerIndex].stops[stopIndex]) {
            next[layerIndex].stops[stopIndex].color = newColor;
            commitLayers(next, prev);
          }
        });
        menu.appendChild(cp);

        menu.addEventListener('keydown', function(e) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeColorMenu();
            if (typeof anchorBtn.focus === 'function') {
              try { anchorBtn.focus(); } catch (err) { /* ignore */ }
            }
          }
        });

        var host = popover.parentNode || document.body;
        host.appendChild(menu);
        openColorMenu = menu;
        menu._closeMenu = closeColorMenu;
        placeMenu(anchorBtn, menu, state.panel);

        if (window.__devtoolOverlayStack) {
          window.__devtoolOverlayStack.push('style-editor-gradient-color', function() {
            closeColorMenu();
          });
        }
      }

      function toggleCrosshairForLayer(layerIndex) {
        if (crosshairOverlay) {
          closeCrosshair();
          return;
        }
        var target = visualTarget(state.selectedElement);
        if (!target || !target.isConnected) return;
        var layer = currentLayers[layerIndex];
        if (!layer || layer.kind !== 'gradient') return;

        var rect = target.getBoundingClientRect();
        var cs = getComputedStyle(target);
        var bl = parseFloat(cs.borderLeftWidth) || 0;
        var bt = parseFloat(cs.borderTopWidth) || 0;
        var br = parseFloat(cs.borderRightWidth) || 0;
        var bb = parseFloat(cs.borderBottomWidth) || 0;
        var padLeft = rect.left + bl;
        var padTop = rect.top + bt;
        var padW = Math.max(1, rect.width - bl - br);
        var padH = Math.max(1, rect.height - bt - bb);

        var chEl = document.createElement('div');
        chEl.setAttribute('data-gradient-crosshair', '1');
        chEl.style.cssText = [
          'position: fixed',
          'left: ' + padLeft + 'px',
          'top: ' + padTop + 'px',
          'width: ' + padW + 'px',
          'height: ' + padH + 'px',
          'z-index: ' + (SE_Z.panel + 1),
          'cursor: crosshair',
          'border: 1px dashed ' + TOKENS.colors.primary,
          'background: rgba(99, 102, 241, 0.06)',
          'box-sizing: border-box'
        ].join(';');

        var curPct = parsePositionToPercent(layer.position);
        var dot = document.createElement('div');
        dot.setAttribute('data-gradient-crosshair-dot', '1');
        dot.style.cssText = [
          'position: absolute',
          'width: 12px',
          'height: 12px',
          'margin-left: -6px',
          'margin-top: -6px',
          'border-radius: 50%',
          'border: 2px solid ' + TOKENS.colors.primary,
          'background: #ffffff',
          'left: ' + curPct.x + '%',
          'top: ' + curPct.y + '%',
          'pointer-events: none',
          'box-sizing: border-box'
        ].join(';');
        chEl.appendChild(dot);

        function coordsToPct(clientX, clientY) {
          var xp = clampNum(Math.round(((clientX - padLeft) / padW) * 100), 0, 100);
          var yp = clampNum(Math.round(((clientY - padTop) / padH) * 100), 0, 100);
          return { x: xp, y: yp, text: xp + '% ' + yp + '%' };
        }

        chEl.addEventListener('pointerdown', function(ev) {
          ev.preventDefault();
          ev.stopPropagation();
          var prevSnapshot = cloneBackgroundLayers(currentLayers);
          var restorePreview = capturePreviewState();
          var latest = coordsToPct(ev.clientX, ev.clientY);

          function applyLive(p) {
            dot.style.left = p.x + '%';
            dot.style.top = p.y + '%';
            var live = cloneBackgroundLayers(prevSnapshot);
            if (live[layerIndex]) live[layerIndex].position = p.text;
            previewLive(live);
          }

          applyLive(latest);

          function cleanup() {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onCancel);
            if (activeDragCancel === onCancel) activeDragCancel = null;
          }

          function onMove(me) {
            latest = coordsToPct(me.clientX, me.clientY);
            applyLive(latest);
          }

          function onUp(ue) {
            cleanup();
            if (typeof ue.clientX === 'number' && typeof ue.clientY === 'number') {
              latest = coordsToPct(ue.clientX, ue.clientY);
            }
            var finalLayers = cloneBackgroundLayers(prevSnapshot);
            if (finalLayers[layerIndex]) finalLayers[layerIndex].position = latest.text;
            commitLayers(finalLayers, prevSnapshot, restorePreview);
          }

          function onCancel() {
            cleanup();
            restorePreview();
            var origPct = parsePositionToPercent(prevSnapshot[layerIndex] ? prevSnapshot[layerIndex].position : '');
            dot.style.left = origPct.x + '%';
            dot.style.top = origPct.y + '%';
            input.value = lastApplied;
            input.title = lastApplied;
          }

          activeDragCancel = onCancel;
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          document.addEventListener('pointercancel', onCancel);
        });

        var mountRoot = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
        mountRoot.appendChild(chEl);
        crosshairOverlay = chEl;

        if (window.__devtoolOverlayStack) {
          window.__devtoolOverlayStack.push('style-editor-gradient-crosshair', function() {
            closeCrosshair();
          });
        }
      }

      function createAngleDial(degValue, dataAttr, onLiveDeg, onCommitDeg) {
        var dial = document.createElement('div');
        dial.setAttribute(dataAttr, '1');
        dial.title = 'Drag to set angle';
        dial.style.cssText = [
          'position: relative',
          'width: 28px',
          'height: 28px',
          'border-radius: 50%',
          'border: 1px solid ' + TOKENS.colors.border,
          'background: ' + TOKENS.colors.surface,
          'cursor: grab',
          'flex-shrink: 0',
          'user-select: none',
          'box-sizing: border-box'
        ].join(';');

        var hand = document.createElement('div');
        hand.style.cssText = [
          'position: absolute',
          'left: 50%',
          'top: 2px',
          'width: 2px',
          'height: 11px',
          'margin-left: -1px',
          'background: ' + TOKENS.colors.primary,
          'transform-origin: 50% 11px',
          'transform: rotate(' + degValue + 'deg)',
          'pointer-events: none'
        ].join(';');
        dial.appendChild(hand);

        dial.addEventListener('pointerdown', function(ev) {
          ev.preventDefault();
          ev.stopPropagation();
          var prevSnapshot = cloneBackgroundLayers(currentLayers);
          var restorePreview = capturePreviewState();
          var rect = dial.getBoundingClientRect();
          var cx = rect.width > 0 ? rect.left + rect.width / 2 : ev.clientX;
          var cy = rect.height > 0 ? rect.top + rect.height / 2 : ev.clientY;
          var draftDeg = degValue;
          var moved = false;

          function angleFromEvent(e) {
            var dx = e.clientX - cx;
            var dy = e.clientY - cy;
            if (dx === 0 && dy === 0) return draftDeg;
            return Math.round(((Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360);
          }

          function cleanup() {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onCancel);
            if (activeDragCancel === onCancel) activeDragCancel = null;
          }

          function onMove(me) {
            moved = true;
            draftDeg = angleFromEvent(me);
            hand.style.transform = 'rotate(' + draftDeg + 'deg)';
            onLiveDeg(draftDeg, prevSnapshot);
          }

          function onUp(ue) {
            cleanup();
            if (moved) {
              draftDeg = angleFromEvent(ue);
              onCommitDeg(draftDeg, prevSnapshot, restorePreview);
            } else {
              restorePreview();
            }
          }

          function onCancel() {
            cleanup();
            restorePreview();
            hand.style.transform = 'rotate(' + degValue + 'deg)';
            input.value = lastApplied;
            input.title = lastApplied;
          }

          activeDragCancel = onCancel;
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          document.addEventListener('pointercancel', onCancel);
        });

        return dial;
      }

      function renderBody() {
        bodyEl.innerHTML = '';

        // Background URLs stay fixed. Mask URLs move with their settings.
        var slots = [], editorBox;
        currentLayers.forEach(function(l, idx) { if (mask || l.kind === 'gradient') slots.push(idx); });
        function moveLayer(from, to) {
          closeCrosshair();
          var next = cloneBackgroundLayers(currentLayers);
          var gradients = slots.map(function(idx) { return next[idx]; });
          gradients.splice(to, 0, gradients.splice(from, 1)[0]);
          slots.forEach(function(idx, i) { next[idx] = gradients[i]; });
          selectedLayerIdx = slots[to];
          commitLayers(next, currentLayers);
        }
        var tabs = document.createElement('div');
        tabs.setAttribute('data-gradient-tabs', '1');
        tabs.style.cssText = ui.stack + 'flex:none';
        if (currentLayers.length) bodyEl.appendChild(tabs);
        currentLayers.forEach(function(l, idx) {
          if (!mask && l.kind !== 'gradient') {
            var chip = tabs.appendChild(ui.caption(l.raw || l.url || 'other'));
            chip.setAttribute('data-gradient-chip', idx);
            chip.setAttribute('data-gradient-chip-kind', l.kind);
            chip.title = chip.textContent;
            chip.style.cssText += ';font-family:' + ui.mono + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            return;
          }
          var n = slots.indexOf(idx), selected = selectedLayerIdx === idx;
          var gradient = serialiseGradientLayer(l);
          var card = tabs.appendChild(ui.layerCard({
            title: l.kind === 'url' ? l.url : gradientSummary(l),
            color: l.kind === 'url' ? '' : gradient,
            expanded: selected,
            grip: { index: n, count: slots.length, move: moveLayer },
            select: function() {
              closeCrosshair();
              selectedLayerIdx = idx;
              selectedStopIdx = -1;
              renderBody();
            },
            on: !l.off,
            toggle: function() {
              closeCrosshair();
              var next = cloneBackgroundLayers(currentLayers);
              next[idx].off = !l.off;
              selectedLayerIdx = idx;
              commitLayers(next, currentLayers);
            },
            remove: function() {
              closeCrosshair();
              var next = cloneBackgroundLayers(currentLayers);
              next.splice(idx, 1);
              selectedLayerIdx = -1;
              selectedStopIdx = -1;
              commitLayers(next, currentLayers);
            }
          }));
          if (mask && l.kind === 'url') maskConfig.thumbnail(card,l);
          card.label.setAttribute('aria-label', card.label.textContent);
          if (l.kind === 'gradient') updateGradientLabel(card.label);
          card.label.style.removeProperty('text-overflow');
          card.label.setAttribute('data-gradient-tab', idx);
          card.label.setAttribute('data-gradient-tab-active', String(selected));
          card.grip.setAttribute('data-gradient-layer-drag', idx);
          card.grip.setAttribute('data-gradient-layer-prev', '1');
          card.grip.setAttribute('data-gradient-layer-next', '1');
          card.toggle.setAttribute('data-gradient-layer-toggle', idx);
          card.removeButton.setAttribute('data-gradient-layer-remove', '1');
          if (selected) {
            card.setAttribute('data-gradient-layer-editor', idx);
            editorBox = card.body;
          }
        });

        if (mask && selectedLayerIdx >= 0) {
          var chosen = currentLayers[selectedLayerIdx];
          if (chosen.off) return;
          maskConfig.fields(editorBox,chosen,function(updated) {
            var next = cloneBackgroundLayers(currentLayers);
            next[selectedLayerIdx] = updated;
            commitLayers(next,currentLayers);
          },showPopoverNotice,function(key,value) {
            if (activeDragCancel) activeDragCancel();
            if (!key) return;
            var next = cloneBackgroundLayers(currentLayers);
            next[selectedLayerIdx].settings[key] = value;
            var result = maskConfig.edits(next);
            showPopoverNotice(result.error || '');
            if (result.error || !result.edits.length) return;
            var edit = result.edits[0], prop = edit.property, scope = editScopeLabel();
            var target = state.selectedElement, style = visualTarget(target).style;
            var scoped = scope !== 'inline';
            var before = scoped ? getScopedValue(target,scope,prop) : style.getPropertyValue(prop);
            var priority = style.getPropertyPriority(prop);
            if (scoped) setScopedValue(target,scope,prop,edit.value);
            else style.setProperty(prop,edit.value);
            activeDragCancel = function() {
              activeDragCancel = null;
              if (scoped) setScopedValue(target,scope,prop,before);
              else style.setProperty(prop,before,priority);
            };
          });
          if (chosen.kind === 'url') return;
        }
        // Empty state when no gradient layer exists
        if (selectedLayerIdx < 0 || !currentLayers[selectedLayerIdx] || currentLayers[selectedLayerIdx].kind !== 'gradient') {
          var empty = document.createElement('div');
          empty.setAttribute('data-gradient-empty', '1');
          empty.style.cssText = 'padding: 12px 6px; text-align: center; color: ' + TOKENS.colors.textMuted + '; font-size: 11px;';
          empty.textContent = 'No gradient layers. Click "+ Add gradient" to add one.';
          bodyEl.appendChild(empty);
          return;
        }

        var layerIdx = selectedLayerIdx;
        var layer = currentLayers[layerIdx];
        var isConic = layer.type === 'conic';

        if (layer.off) return;
        var layerBar = document.createElement('div');
        layerBar.style.cssText = ui.row + 'flex-wrap:wrap';
        var typeSel = ui.segmented(mask ? maskConfig.types : ['Linear', 'Radial', 'Conic'], layer.type.charAt(0).toUpperCase() + layer.type.slice(1), function(v) {
          var nt = v.toLowerCase();
          if (nt === layer.type) return;
          closeCrosshair();
          var prev = cloneBackgroundLayers(currentLayers);
          var next = cloneBackgroundLayers(currentLayers);
          var l = next[layerIdx];
          l.type = nt;
          l.angle = nt === 'linear' ? '180deg' : '';
          l.shape = '';
          l.size = '';
          l.position = '';
          l.from = '';
          commitLayers(next, prev);
        });
        typeSel.setAttribute('data-gradient-type', '1');
        layerBar.appendChild(typeSel);

        var repBtn = document.createElement('button');
        repBtn.type = 'button';
        repBtn.setAttribute('data-gradient-repeating', '1');
        repBtn.setAttribute('aria-pressed', layer.repeating ? 'true' : 'false');
        repBtn.textContent = 'Repeat';
        repBtn.style.cssText = ui.control + 'cursor:pointer;' + (layer.repeating ? 'background:' + TOKENS.colors.primaryDark + ';color:white' : '');
        repBtn.addEventListener('click', function(ev) {
          ev.stopPropagation();
          var prev = cloneBackgroundLayers(currentLayers);
          var next = cloneBackgroundLayers(currentLayers);
          next[layerIdx].repeating = !next[layerIdx].repeating;
          commitLayers(next, prev);
        });
        layerBar.appendChild(repBtn);

        editorBox.appendChild(layerBar);

        function angleInput(key, degrees) {
          var angle = layer[key] || '';
          var match = /^([+-]?(?:[0-9]*\.)?[0-9]+)(deg|turn|grad|rad)$/i.exec(angle);
          var unit = match ? match[2].toLowerCase() : 'deg';
          var value = match ? Number(match[1]) : degrees;
          var field = ui.field({
            label: key, value: value, unit: unit, units: Object.keys(ui.turns),
            onUnit: function(u) {
              if (unit === u) return;
              var next = cloneBackgroundLayers(currentLayers);
              next[layerIdx][key] = ui.convertUnit(value, unit, u) + u;
              commitLayers(next, currentLayers);
            }
          });
          field.unit = unit;
          field.input.step = unit === 'deg' ? '1' : 'any';
          return field;
        }

        // Type-specific controls row
        var paramsRow = document.createElement('div');
        paramsRow.style.cssText = 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;';

        if (layer.type === 'linear') {
          var curDeg = gradientAngleToDeg(layer.angle);
          var angleField = angleInput('angle', curDeg);
          var angleNum = angleField.input;
          angleNum.setAttribute('data-gradient-angle-input', '1');

          var dial = createAngleDial(
            curDeg,
            'data-gradient-angle-dial',
            function(deg, prevSnap) {
              angleNum.value = String(ui.convertUnit(deg, 'deg', angleField.unit));
              var live = cloneBackgroundLayers(prevSnap);
              if (live[layerIdx]) live[layerIdx].angle = deg + 'deg';
              previewLive(live);
            },
            function(deg, prevSnap, restorePreview) {
              var next = cloneBackgroundLayers(prevSnap);
              if (next[layerIdx]) next[layerIdx].angle = deg + 'deg';
              commitLayers(next, prevSnap, restorePreview);
            }
          );

          function commitAngleNum() {
            var v = parseFloat(angleNum.value);
            if (isNaN(v)) {
              angleNum.value = String(ui.convertUnit(curDeg, 'deg', angleField.unit));
              return;
            }
            var nextAngle = (angleField.unit === 'deg' ? Math.round(v) : v) + angleField.unit;
            if (nextAngle === layer.angle) return;
            var prev = cloneBackgroundLayers(currentLayers);
            var next = cloneBackgroundLayers(currentLayers);
            next[layerIdx].angle = nextAngle;
            commitLayers(next, prev);
          }
          angleNum.addEventListener('change', commitAngleNum);
          angleNum.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); commitAngleNum(); }
          });

          paramsRow.appendChild(dial);
          paramsRow.appendChild(angleField);
          if (/^to\s/i.test(layer.angle)) paramsRow.appendChild(ui.caption(layer.angle));
        } else if (layer.type === 'radial') {
          var shapeSel = document.createElement('select');
          shapeSel.setAttribute('data-gradient-shape', '1');
          shapeSel.style.cssText = ui.control + 'flex:1 1 90px';
          var shapes = [
            { value: '', label: 'Shape (auto)' },
            { value: 'ellipse', label: 'ellipse' },
            { value: 'circle', label: 'circle' }
          ];
          for (var shi = 0; shi < shapes.length; shi++) {
            var sopt = document.createElement('option');
            sopt.value = shapes[shi].value;
            sopt.textContent = shapes[shi].label;
            if ((layer.shape || '') === shapes[shi].value) sopt.selected = true;
            shapeSel.appendChild(sopt);
          }
          shapeSel.addEventListener('change', function() {
            var prev = cloneBackgroundLayers(currentLayers);
            var next = cloneBackgroundLayers(currentLayers);
            next[layerIdx].shape = shapeSel.value;
            commitLayers(next, prev);
          });
          paramsRow.appendChild(shapeSel);

          var sizeSel = document.createElement('select');
          sizeSel.setAttribute('data-gradient-size', '1');
          sizeSel.style.cssText = ui.control + 'flex:1 1 90px';
          var sizes = ['', 'farthest-corner', 'closest-side', 'closest-corner', 'farthest-side'];
          if (layer.size && sizes.indexOf(layer.size) === -1) sizes.push(layer.size);
          for (var szi = 0; szi < sizes.length; szi++) {
            var zopt = document.createElement('option');
            zopt.value = sizes[szi];
            zopt.textContent = sizes[szi] || 'Size (auto)';
            if ((layer.size || '') === sizes[szi]) zopt.selected = true;
            sizeSel.appendChild(zopt);
          }
          sizeSel.addEventListener('change', function() {
            var prev = cloneBackgroundLayers(currentLayers);
            var next = cloneBackgroundLayers(currentLayers);
            next[layerIdx].size = sizeSel.value;
            commitLayers(next, prev);
          });
          paramsRow.appendChild(sizeSel);
        } else if (layer.type === 'conic') {
          var curFrom = layer.from ? gradientAngleToDeg(layer.from) : 0;
          var fromField = angleInput('from', curFrom);
          var fromNum = fromField.input;
          fromNum.setAttribute('data-gradient-from-input', '1');

          var fromDial = createAngleDial(
            curFrom,
            'data-gradient-from-dial',
            function(deg, prevSnap) {
              fromNum.value = String(ui.convertUnit(deg, 'deg', fromField.unit));
              var live = cloneBackgroundLayers(prevSnap);
              if (live[layerIdx]) live[layerIdx].from = deg + 'deg';
              previewLive(live);
            },
            function(deg, prevSnap, restorePreview) {
              var next = cloneBackgroundLayers(prevSnap);
              if (next[layerIdx]) next[layerIdx].from = deg + 'deg';
              commitLayers(next, prevSnap, restorePreview);
            }
          );

          function commitFromNum() {
            var v = parseFloat(fromNum.value);
            if (isNaN(v)) {
              fromNum.value = String(ui.convertUnit(curFrom, 'deg', fromField.unit));
              return;
            }
            var nextFrom = (fromField.unit === 'deg' ? Math.round(v) : v) + fromField.unit;
            if (nextFrom === layer.from) return;
            var prev = cloneBackgroundLayers(currentLayers);
            var next = cloneBackgroundLayers(currentLayers);
            next[layerIdx].from = nextFrom;
            commitLayers(next, prev);
          }
          fromNum.addEventListener('change', commitFromNum);
          fromNum.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); commitFromNum(); }
          });

          var fromLbl = document.createElement('span');
          fromLbl.textContent = 'from';
          fromLbl.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.textMuted + ';';
          paramsRow.appendChild(fromLbl);
          paramsRow.appendChild(fromDial);
          paramsRow.appendChild(fromField);
        }

        // Position + on-page crosshair for radial & conic
        if (layer.type === 'radial' || layer.type === 'conic') {
          var posInput = document.createElement('input');
          posInput.type = 'text';
          posInput.value = layer.position || '';
          posInput.placeholder = '50% 50%';
          posInput.setAttribute('data-gradient-position-input', '1');
          posInput.style.cssText = ui.control + 'flex:1 1 90px';
          function commitPosInput() {
            var nv = String(posInput.value || '').trim();
            if (nv === (layer.position || '')) return;
            var prev = cloneBackgroundLayers(currentLayers);
            var next = cloneBackgroundLayers(currentLayers);
            next[layerIdx].position = nv;
            commitLayers(next, prev);
          }
          posInput.addEventListener('change', commitPosInput);
          posInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); commitPosInput(); }
          });

          var chBtn = document.createElement('button');
          chBtn.type = 'button';
          chBtn.setAttribute('data-gradient-crosshair-btn', '1');
          chBtn.textContent = '\u2316';
          chBtn.title = 'Set position on page';
          chBtn.style.cssText = ui.control + 'width:28px;padding:0;cursor:pointer';
          chBtn.addEventListener('click', function(ev) {
            ev.stopPropagation();
            toggleCrosshairForLayer(layerIdx);
          });

          paramsRow.appendChild(posInput);
          paramsRow.appendChild(chBtn);
        }

        editorBox.appendChild(paramsRow);

        // Interpolation menu (CSS Color 4 spaces)
        var interpRow = document.createElement('div');
        interpRow.style.cssText = 'display: flex; align-items: center; gap: 6px;';
        var interpLbl = document.createElement('span');
        interpLbl.textContent = 'Space';
        interpLbl.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.textMuted + '; flex-shrink: 0;';
        var interpSel = document.createElement('select');
        interpSel.setAttribute('data-gradient-interpolation', '1');
        interpSel.style.cssText = ui.control + 'flex:1';
        var hasCurrentInterp = false;
        for (var ii = 0; ii < GRADIENT_INTERPOLATION_OPTIONS.length; ii++) {
          var optDef = GRADIENT_INTERPOLATION_OPTIONS[ii];
          var iopt = document.createElement('option');
          iopt.value = optDef.value;
          iopt.textContent = optDef.label;
          if ((layer.interpolation || '') === optDef.value) {
            iopt.selected = true;
            hasCurrentInterp = true;
          }
          interpSel.appendChild(iopt);
        }
        if (!hasCurrentInterp && layer.interpolation) {
          var customOpt = document.createElement('option');
          customOpt.value = layer.interpolation;
          customOpt.textContent = layer.interpolation;
          customOpt.selected = true;
          interpSel.appendChild(customOpt);
        }
        interpSel.addEventListener('change', function() {
          var nv = interpSel.value;
          if (nv === (layer.interpolation || '')) return;
          var prev = cloneBackgroundLayers(currentLayers);
          var next = cloneBackgroundLayers(currentLayers);
          next[layerIdx].interpolation = nv;
          commitLayers(next, prev);
        });
        interpRow.appendChild(interpLbl);
        interpRow.appendChild(interpSel);
        editorBox.appendChild(interpRow);

        // Stop bar
        var stopBarWrap = document.createElement('div');
        stopBarWrap.style.cssText = 'position: relative; padding: 12px;';

        var stopBar = document.createElement('div');
        stopBar.setAttribute('data-gradient-stop-bar', '1');
        var previewStops = [];
        for (var psi = 0; psi < layer.stops.length; psi++) {
          var ps = layer.stops[psi];
          if (ps.off) continue;
          if (previewStops.length && ps.hint) previewStops.push(ps.hint);
          previewStops.push(ps.color + (ps.pos ? ' ' + ps.pos : '') + (ps.pos2 ? ' ' + ps.pos2 : ''));
        }
        stopBar.style.cssText = [
          'position: relative',
          'height: 28px',
          'border-radius: 4px',
          'border: 1px solid ' + TOKENS.colors.border,
          'background: linear-gradient(90deg, ' + previewStops.join(', ') + '),' + ui.checker,
          'cursor: crosshair',
          'user-select: none'
        ].join(';');

        var enabledStops = layer.stops.filter(function(stop) { return !stop.off; }).length;
        var displayPcts = computeStopDisplayPercents(layer.stops, isConic);

        // Clicking empty space on the stop bar adds a stop
        stopBar.addEventListener('click', function(ev) {
          if (ev.target !== stopBar) return;
          ev.stopPropagation();
          var bRect = stopBar.getBoundingClientRect();
          var pct = bRect.width > 0
            ? clampNum(Math.round(((ev.clientX - bRect.left) / bRect.width) * 100), 0, 100)
            : 50;
          var insertIdx = layer.stops.length;
          for (var si = 0; si < displayPcts.length; si++) {
            if (pct < displayPcts[si]) { insertIdx = si; break; }
          }
          var sampleStop = layer.stops[Math.max(0, insertIdx - 1)] || layer.stops[0];
          var newColor = sampleStop ? sampleStop.color : '#888888';
          var prev = cloneBackgroundLayers(currentLayers);
          var next = cloneBackgroundLayers(currentLayers);
          next[layerIdx].stops.splice(insertIdx, 0, { color: newColor, pos: pct + '%' });
          selectedStopIdx = insertIdx;
          commitLayers(next, prev);
        });

        // Render colour hints (diamonds) and stop handles (single or double)
        function attachStopHandleDrag(handleEl, stopIdx, whichPos, startPct) {
          handleEl.addEventListener('pointerdown', function(ev) {
            ev.preventDefault();
            ev.stopPropagation();
            selectedStopIdx = stopIdx;
            var bRect = stopBar.getBoundingClientRect();
            var startX = ev.clientX;
            var startY = ev.clientY;
            var prevSnapshot = cloneBackgroundLayers(currentLayers);
            var restorePreview = capturePreviewState();
            var draftPct = Math.round(startPct);
            var moved = false;
            var removing = false;
            var canRemove = enabledStops > 2;

            function computePct(clientX) {
              if (bRect.width > 0) {
                return clampNum(Math.round(((clientX - bRect.left) / bRect.width) * 100), 0, 100);
              }
              return clampNum(Math.round(startPct + (clientX - startX)), 0, 100);
            }

            function isOffBar(clientY) {
              if (bRect.height > 0) {
                return clientY < bRect.top - 24 || clientY > bRect.bottom + 24;
              }
              return Math.abs(clientY - startY) > 36;
            }

            function buildDraftLayers() {
              var draft = cloneBackgroundLayers(prevSnapshot);
              var stList = draft[layerIdx].stops;
              if (removing && canRemove) {
                stList.splice(stopIdx, 1);
                if (stList.length > 0 && stList[0].hint) delete stList[0].hint;
              } else {
                stList[stopIdx][whichPos] = draftPct + '%';
              }
              return draft;
            }

            function cleanup() {
              document.removeEventListener('pointermove', onMove);
              document.removeEventListener('pointerup', onUp);
              document.removeEventListener('pointercancel', onCancel);
              if (activeDragCancel === onCancel) activeDragCancel = null;
            }

            function onMove(me) {
              moved = true;
              draftPct = computePct(me.clientX);
              removing = canRemove && isOffBar(me.clientY);
              if (removing) {
                handleEl.setAttribute('data-gradient-stop-removing', '1');
                handleEl.style.opacity = '0.35';
              } else {
                handleEl.removeAttribute('data-gradient-stop-removing');
                handleEl.style.opacity = '1';
                handleEl.style.left = draftPct + '%';
              }
              previewLive(buildDraftLayers());
            }

            function onUp() {
              cleanup();
              if (!moved) {
                restorePreview();
                renderBody();
                return;
              }
              if (!removing && draftPct === Math.round(startPct)) {
                restorePreview();
                return;
              }
              var finalLayers = buildDraftLayers();
              if (removing && canRemove) {
                selectedStopIdx = Math.max(0, Math.min(selectedStopIdx, finalLayers[layerIdx].stops.length - 1));
              }
              commitLayers(finalLayers, prevSnapshot, restorePreview);
            }

            function onCancel() {
              cleanup();
              restorePreview();
              handleEl.removeAttribute('data-gradient-stop-removing');
              handleEl.style.opacity = '1';
              handleEl.style.left = startPct + '%';
              input.value = lastApplied;
              input.title = lastApplied;
            }

            activeDragCancel = onCancel;
            document.addEventListener('pointermove', onMove);
            document.addEventListener('pointerup', onUp);
            document.addEventListener('pointercancel', onCancel);
          });
        }

        for (var si = 0; si < layer.stops.length; si++) {
          (function(stopObj, sIdx) {
            if (stopObj.off) return;
            var p1 = displayPcts[sIdx];
            var isSel = (sIdx === selectedStopIdx);

            // Colour hint diamond between stop (sIdx - 1) and sIdx
            if (sIdx > 0 && stopObj.hint) {
              var hintPct = parseStopPercent(stopObj.hint, isConic);
              if (hintPct === null) hintPct = (displayPcts[sIdx - 1] + p1) / 2;
              var diamond = document.createElement('div');
              diamond.setAttribute('data-gradient-hint', String(sIdx));
              diamond.title = 'Colour hint: ' + stopObj.hint;
              diamond.style.cssText = [
                'position: absolute',
                'left: ' + hintPct + '%',
                'top: -12px',
                'width: 24px',
                'height: 24px',
                'margin-left: -12px',
                'cursor: ew-resize',
                'box-sizing: border-box',
                'z-index: 2'
              ].join(';');
              var mark = diamond.appendChild(document.createElement('span'));
              mark.style.cssText = 'position:absolute;inset:7px;transform:rotate(45deg);background:white;border:1.5px solid ' + TOKENS.colors.primary;
              diamond.addEventListener('click', function(ev) { ev.stopPropagation(); });
              diamond.addEventListener('pointerdown', function(ev) {
                ev.preventDefault();
                ev.stopPropagation();
                var bRect = stopBar.getBoundingClientRect();
                var startX = ev.clientX;
                var startY = ev.clientY;
                var prevSnapshot = cloneBackgroundLayers(currentLayers);
                var restorePreview = capturePreviewState();
                var draftPct = Math.round(hintPct);
                var moved = false;
                var removingHint = false;

                function cleanup() {
                  document.removeEventListener('pointermove', onMove);
                  document.removeEventListener('pointerup', onUp);
                  document.removeEventListener('pointercancel', onCancel);
                  if (activeDragCancel === onCancel) activeDragCancel = null;
                }
                function buildDraft() {
                  var d = cloneBackgroundLayers(prevSnapshot);
                  if (removingHint) delete d[layerIdx].stops[sIdx].hint;
                  else d[layerIdx].stops[sIdx].hint = draftPct + '%';
                  return d;
                }
                function onMove(me) {
                  moved = true;
                  draftPct = bRect.width > 0
                    ? clampNum(Math.round(((me.clientX - bRect.left) / bRect.width) * 100), 0, 100)
                    : clampNum(Math.round(hintPct + (me.clientX - startX)), 0, 100);
                  removingHint = bRect.height > 0
                    ? (me.clientY < bRect.top - 24 || me.clientY > bRect.bottom + 24)
                    : (Math.abs(me.clientY - startY) > 36);
                  diamond.style.left = draftPct + '%';
                  diamond.style.opacity = removingHint ? '0.35' : '1';
                  previewLive(buildDraft());
                }
                function onUp() {
                  cleanup();
                  if (!moved) { restorePreview(); return; }
                  commitLayers(buildDraft(), prevSnapshot, restorePreview);
                }
                function onCancel() {
                  cleanup();
                  restorePreview();
                  diamond.style.left = hintPct + '%';
                  diamond.style.opacity = '1';
                  input.value = lastApplied;
                  input.title = lastApplied;
                }
                activeDragCancel = onCancel;
                document.addEventListener('pointermove', onMove);
                document.addEventListener('pointerup', onUp);
                document.addEventListener('pointercancel', onCancel);
              });
              stopBar.appendChild(diamond);
            }

            function makeHandle(pctVal, handleNum, posField) {
              var h = document.createElement('div');
              h.setAttribute('data-gradient-stop', String(sIdx));
              h.setAttribute('data-gradient-stop-handle', String(handleNum));
              h.setAttribute('data-gradient-stop-selected', isSel ? 'true' : 'false');
              h.title = stopObj.color + (stopObj[posField] ? ' ' + stopObj[posField] : '');
              h.style.cssText = [
                'position: absolute',
                'left: ' + pctVal + '%',
                'bottom: -12px',
                'width: 24px',
                'height: 24px',
                'margin-left: -12px',
                'display:flex;align-items:center;justify-content:center',
                'cursor: grab',
                'box-sizing: border-box',
                'z-index: ' + (isSel ? '3' : '2')
              ].join(';');
              var dot = h.appendChild(document.createElement('span'));
              dot.style.cssText = 'width:12px;height:12px;border-radius:50%;box-shadow:0 0 0 1px #8795a8;background:' +
                stopObj.color + ';border:2px solid ' + (isSel ? TOKENS.colors.primary : '#fff');
              h.addEventListener('click', function(ev) {
                ev.stopPropagation();
                selectedStopIdx = sIdx;
                renderBody();
              });
              attachStopHandleDrag(h, sIdx, posField, pctVal);
              return h;
            }

            stopBar.appendChild(makeHandle(p1, 1, 'pos'));

            // Double-position stop renders a second handle for the same stop
            if (stopObj.pos2) {
              var p2 = parseStopPercent(stopObj.pos2, isConic);
              if (p2 === null) p2 = p1;
              stopBar.appendChild(makeHandle(p2, 2, 'pos2'));
            }
          })(layer.stops[si], si);
        }

        stopBarWrap.appendChild(stopBar);
        editorBox.appendChild(stopBarWrap);

        layer.stops.forEach(function(stop, index) {
          function editStop(edit) {
            var next = cloneBackgroundLayers(currentLayers);
            var stops = next[layerIdx].stops;
            edit(stops);
            delete stops[0].hint;
            commitLayers(next, currentLayers);
          }
          var card = editorBox.appendChild(ui.layerCard({
            title: stop.color + (stop.pos ? ' ' + stop.pos : ''), color: stop.color, on: !stop.off,
            expanded: selectedStopIdx === index,
            select: function() {
              selectedStopIdx = selectedStopIdx === index ? -1 : index;
              renderBody();
            },
            grip: { index: index, count: layer.stops.length, move: function(from, to) {
              selectedStopIdx = to;
              editStop(function(stops) { stops.splice(to, 0, stops.splice(from, 1)[0]); });
            } },
            toggle: function() {
              if (stop.off) selectedStopIdx = index;
              editStop(function(stops) { stops[index].off = !stop.off; });
            },
            remove: function() { editStop(function(stops) { stops.splice(index, 1); }); }
          }));
          card.setAttribute('data-gradient-stop-inspector', index);
          card.grip.setAttribute('data-gradient-stop-drag', index);
          card.removeButton.setAttribute('data-gradient-stop-remove', '1');
          card.toggle.setAttribute('data-gradient-stop-toggle', index);
          card.removeButton.disabled = card.toggle.disabled = !stop.off && enabledStops <= 2;
          if (card.toggle.disabled) {
            card.toggle.title = card.removeButton.title = 'A gradient needs at least two active stops';
            card.toggle.style.opacity = card.removeButton.style.opacity = '0.6';
          }
          var color = card.body.appendChild(ui.colorButton(stop.color, function(b) { openStopColorMenu(b, layerIdx, index); }));
          color.style.flex = 'none';
          color.setAttribute('data-gradient-color-btn', index);
          if (mask) maskConfig.alphaField(card.body, stop.color, function(value) {
            editStop(function(stops) { stops[index].color = value; });
          });
          ['pos', 'pos2'].forEach(function(key) {
            if (key === 'pos2' && !stop.pos2) return;
            var pos = stop[key] || '';
            var match = /^([+-]?(?:[0-9]*\.)?[0-9]+)([a-z%]+)$/i.exec(pos);
            var unit = match ? match[2] : pos ? '' : '%';
            var max = ui.turns[unit] || 100;
            var value = match ? match[1] : pos || displayPcts[index];
            var wrap = card.body.appendChild(ui.sliderField({
              value: value, unit: unit, label: key === 'pos' ? 'Position' : 'End position',
              text: true, min: 0, max: max, step: max < 10 ? 0.01 : 0.1
            }));
            wrap.style.flex = 'none';
            var exact = wrap.field.input;
            exact.setAttribute('data-gradient-stop-pos', key === 'pos' ? '1' : '2');
            function commitPosition() {
              var v = exact.value.trim();
              if (v && isFinite(Number(v))) v += unit || '%';
              if (v === pos) return;
              editStop(function(stops) {
                if (v) stops[index][key] = v;
                else delete stops[index][key];
              });
            }
            var restore;
            function cancelPosition() {
              if (!restore) return;
              restore();
              restore = activeDragCancel = null;
              input.value = input.title = lastApplied;
              exact.value = wrap.slider.value = value;
              wrap.paint();
            }
            wrap.slider.oninput = function() {
              if (!restore) restore = capturePreviewState();
              activeDragCancel = cancelPosition;
              exact.value = wrap.slider.value;
              var draft = cloneBackgroundLayers(currentLayers);
              draft[layerIdx].stops[index][key] = exact.value + (unit || '%');
              previewLive(draft);
            };
            wrap.slider.onpointercancel = cancelPosition;
            wrap.slider.onchange = function() {
              var v = wrap.slider.value;
              cancelPosition();
              exact.value = v;
              commitPosition();
            };
            exact.onchange = commitPosition;
            exact.onkeydown = function(e) { if (e.key === 'Enter') { e.preventDefault(); commitPosition(); } };
          });
        });
      }

      renderBodyFn = renderBody;
      renderBody();

      popover.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (openColorMenu) {
            closeColorMenu();
          } else if (typeof activeDragCancel === 'function') {
            activeDragCancel();
          } else if (crosshairOverlay) {
            closeCrosshair();
          } else {
            closeGradientPopover(true);
          }
        }
      });
      popover._closeMenu = function() { closeGradientPopover(true); };

      var hostPanel = (gradBtn && gradBtn.closest && gradBtn.closest('#__devtool-style-panel')) ||
        (state.panel && gradBtn && state.panel.contains(gradBtn) ? state.panel : null);
      var popoverHost = hostPanel || (gradBtn && gradBtn.isConnected ? document.body : outer);
      popoverHost.appendChild(popover);

      openPopover = popover;
      state.activeMenuCloser = closeGradientPopover;
      state.activeGradientRefresh = refreshOpenPopover;
      gradBtn.setAttribute('aria-expanded', 'true');

      placeMenu(gradBtn, popover, hostPanel || state.panel);

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-gradient-editor', function() {
          if (openColorMenu) {
            closeColorMenu();
            return;
          }
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
            window.__devtoolOverlayStack.push('style-editor-gradient-editor', function() {
              closeGradientPopover(true);
            });
            return;
          }
          if (crosshairOverlay) {
            closeCrosshair();
            window.__devtoolOverlayStack.push('style-editor-gradient-editor', function() {
              closeGradientPopover(true);
            });
            return;
          }
          closeGradientPopover(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(popover) !== -1 || path.indexOf(gradBtn) !== -1 ||
              (openColorMenu && path.indexOf(openColorMenu) !== -1) ||
              (crosshairOverlay && path.indexOf(crosshairOverlay) !== -1)) {
            return;
          }
        } else if (popover.contains(e.target) || gradBtn.contains(e.target) ||
            (openColorMenu && openColorMenu.contains(e.target)) ||
            (crosshairOverlay && crosshairOverlay.contains(e.target))) {
          return;
        }
        closeGradientPopover(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    gradBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      if (!mask) return openGradientPopover();
      var target = state.selectedElement, scope = editScopeLabel();
      gradBtn.disabled = true;
      loadExtension('clip').then(function(api) {
        gradBtn.disabled = false;
        if (!gradBtn.isConnected || target !== state.selectedElement || scope !== editScopeLabel()) return;
        maskConfig = api.mask;
        guardOpts.parse = maskConfig.parse;
        openGradientPopover();
      }, function() { gradBtn.disabled = false; });
    });

    return outer;
  }

  // ---------------------------------------------------------------------------
  // E4: Grid tracks and gap visual editor
  // ---------------------------------------------------------------------------

  function makeGridGuardOpts() {
    return {
      parse: function(s) { return cssApi.parseTrackList(s); },
      serialise: function(m) { return cssApi.serialiseTrackList(m); },
      equals: function(a, b) { return trackModelsEqual(a, b); },
      pickSentinel: pickGridSentinel,
      rejectNotice: 'the browser rejected this grid track value',
      specifiedMatches: gridSpecifiedMatches
    };
  }

  function buildGridTextFallbackRow(value, noticeText, onChange) {
    var fallbackWrap = document.createElement('div');
    fallbackWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';
    fallbackWrap.appendChild(TextInput(value, onChange));
    if (noticeText) {
      var notice = document.createElement('div');
      notice.setAttribute('data-grid-notice', '1');
      notice.setAttribute('role', 'alert');
      notice.textContent = noticeText;
      notice.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      fallbackWrap.appendChild(notice);
    }
    return fallbackWrap;
  }

  function parseLineNamesInput(raw) {
    var s = String(raw || '').trim();
    if (!s) return { ok: true, names: [] };
    if (s.charAt(0) === '[' && s.charAt(s.length - 1) === ']') {
      s = s.slice(1, -1).trim();
    }
    if (!s) return { ok: true, names: [] };
    var toks = cssTokenize('[' + s + ']');
    if (!toks.length || toks[0].type !== '[') return { ok: false, names: [] };
    var res = parseLineNamesBracket(toks, 0);
    if (!res) return { ok: false, names: [] };
    var rest = res.nextIdx;
    while (rest < toks.length && toks[rest].type === 'whitespace') rest++;
    if (rest !== toks.length) return { ok: false, names: [] };
    return { ok: true, names: res.names };
  }

  function makeDefaultTrackSizeForType(typeName) {
    if (typeName === 'length') return { type: 'length', value: 100, unit: 'px' };
    if (typeName === 'percentage') return { type: 'percentage', value: 50, unit: '%' };
    if (typeName === 'fr') return { type: 'fr', value: 1, unit: 'fr' };
    if (typeName === 'auto' || typeName === 'min-content' || typeName === 'max-content') {
      return { type: typeName };
    }
    if (typeName === 'fit-content') {
      return { type: 'fit-content', limit: { type: 'length', value: 200, unit: 'px' } };
    }
    if (typeName === 'minmax') {
      return {
        type: 'minmax',
        min: { type: 'length', value: 0, unit: '' },
        max: { type: 'fr', value: 1, unit: 'fr' }
      };
    }
    return { type: 'fr', value: 1, unit: 'fr' };
  }

  // Apply one or more edits specified by expanded track index onto baseModel.
  // If any edited track lies inside an integer repeat(), expands that repeat
  // in full, preserving line names per track, and produces the tracksNote string.
  function applyExpandedTrackEdits(baseModel, edits) {
    var exp = expandTrackList(baseModel);
    if (!exp.expandable) return null;

    var repeatItemIndices = {};
    var repeatOrder = [];
    for (var ei = 0; ei < edits.length; ei++) {
      var entry = exp.tracks[edits[ei].expandedIdx];
      if (!entry) return null;
      if (entry.inRepeat && !repeatItemIndices[entry.itemIdx]) {
        repeatItemIndices[entry.itemIdx] = true;
        repeatOrder.push(entry.itemIdx);
      }
    }

    // Build mapping from original expanded index -> target item index in nextModel
    var nextModel = cloneTrackModel(baseModel);
    var expandedToItemIdx = [];
    for (var k = 0; k < exp.tracks.length; k++) {
      expandedToItemIdx.push(exp.tracks[k].itemIdx);
    }

    var notes = [];
    // Expand repeats from highest itemIdx downward so earlier indices stay valid
    repeatOrder.sort(function(a, b) { return b - a; });
    for (var ri = 0; ri < repeatOrder.length; ri++) {
      var rItemIdx = repeatOrder[ri];
      var expRes = expandRepeatInModel(nextModel, rItemIdx);
      if (!expRes) return null;
      nextModel = expRes.model;
      var delta = expRes.expandedCount - 1;

      var changedInThisRepeat = [];
      for (var ti = 0; ti < exp.tracks.length; ti++) {
        var tr = exp.tracks[ti];
        if (tr.itemIdx === rItemIdx) {
          var offsetInRep = ti - tr.repeatStartExpandedIdx;
          expandedToItemIdx[ti] = rItemIdx + offsetInRep;
        } else if (tr.itemIdx > rItemIdx) {
          expandedToItemIdx[ti] += delta;
        }
      }
      for (var ce = 0; ce < edits.length; ce++) {
        var edEntry = exp.tracks[edits[ce].expandedIdx];
        if (edEntry && edEntry.itemIdx === rItemIdx) {
          changedInThisRepeat.push({
            num: edits[ce].expandedIdx + 1,
            css: serialiseTrackSize(edits[ce].newTrack)
          });
        }
      }
      changedInThisRepeat.sort(function(a, b) { return a.num - b.num; });
      var noteStr = formatRepeatTracksNote(expRes.origRepeatRaw, expRes.expandedCount, changedInThisRepeat);
      if (noteStr) notes.push(noteStr);
    }

    for (var ai = 0; ai < edits.length; ai++) {
      var targetItemIdx = expandedToItemIdx[edits[ai].expandedIdx];
      if (!nextModel.items[targetItemIdx] || nextModel.items[targetItemIdx].kind !== 'track') return null;
      nextModel.items[targetItemIdx].track = cloneTrackSize(edits[ai].newTrack);
    }

    notes.reverse();
    return {
      model: nextModel,
      tracksNote: notes.join('; ')
    };
  }

  function buildBoundaryDragResult(baseModel, boundaryIdx, rule, deltaLeftPx, containerSize, element) {
    if (!rule || rule.mode === 'locked') return null;

    if (rule.mode === 'left-length') {
      var uL = rule.unit || 'px';
      var fL = gridUnitPxFactor(uL, element);
      var rawL = rule.startVal + (deltaLeftPx / fL);
      var valL = uL === 'px' ? Math.max(0, Math.round(rawL)) : Math.max(0, Math.round(rawL * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx, newTrack: { type: 'length', value: valL, unit: uL } }
      ]);
    }

    if (rule.mode === 'left-percentage') {
      var basePctSize = containerSize > 0 ? containerSize : 100;
      var rawPctL = rule.startVal + (deltaLeftPx / basePctSize) * 100;
      var valPctL = Math.max(0, Math.round(rawPctL * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx, newTrack: { type: 'percentage', value: valPctL, unit: '%' } }
      ]);
    }

    if (rule.mode === 'right-length') {
      var uR = rule.unit || 'px';
      var fR = gridUnitPxFactor(uR, element);
      var rawR = rule.startVal - (deltaLeftPx / fR);
      var valR = uR === 'px' ? Math.max(0, Math.round(rawR)) : Math.max(0, Math.round(rawR * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx + 1, newTrack: { type: 'length', value: valR, unit: uR } }
      ]);
    }

    if (rule.mode === 'right-percentage') {
      var basePctSizeR = containerSize > 0 ? containerSize : 100;
      var rawPctR = rule.startVal - (deltaLeftPx / basePctSizeR) * 100;
      var valPctR = Math.max(0, Math.round(rawPctR * 100) / 100);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx + 1, newTrack: { type: 'percentage', value: valPctR, unit: '%' } }
      ]);
    }

    if (rule.mode === 'fr-fr') {
      var split = computeFrFrSplit(rule, deltaLeftPx);
      var leftNew = writeFrTrackSize(split.leftFr, rule.leftFlexMinmax, rule.leftMinUnit);
      var rightNew = writeFrTrackSize(split.rightFr, rule.rightFlexMinmax, rule.rightMinUnit);
      return applyExpandedTrackEdits(baseModel, [
        { expandedIdx: boundaryIdx, newTrack: leftNew },
        { expandedIdx: boundaryIdx + 1, newTrack: rightNew }
      ]);
    }

    return null;
  }

  function withGridTrack(model) {
    var next = model.kind === 'none' ? { kind: 'tracks', items: [], trailingNames: [] } : cloneTrackModel(model);
    next.items.push({ kind: 'track', names: [], track: { type: 'fr', value: 1, unit: 'fr' } });
    return next;
  }

  // Both grid sheets share the same move action and drag lifetime. The
  // overlay stays below the controls, with its labels beside the panel.
  function gridPanel(menu, overlay, parent) {
    var panel = state.panel, target = parent || visualTarget(state.selectedElement);
    if (!panel || !target || !/grid$/.test(getComputedStyle(target).display)) return;
    var header = menu.querySelector('[data-ui-kit=header]');
    var move = ui.button('Move panel', function() {
      var right = window.innerWidth - state.panelWidth;
      var inset = right > 40 ? 20 : 0;
      state.panelPosition.x = state.panelPosition.x < right / 2 ? right - inset : inset;
      refitPanel();
      rememberPanelAnchor(panel, state.panelPosition);
      sync();
    });
    move.setAttribute('data-grid-move-panel', '');
    move.style.minWidth = '28px';
    move.style.flex = 'none';
    header.insertBefore(move, header.lastElementChild);
    var dragging = false;
    function sync() {
      var p = panel.getBoundingClientRect(), r = target.getBoundingClientRect();
      move.hidden = !(p.left < r.right && p.right > r.left && p.top < r.bottom && p.bottom > r.top);
      var ov = overlay();
      if (!ov) return;
      var labels = Array.prototype.slice.call(ov.querySelectorAll('[data-grid-area-label],[data-grid-overlay-notice],[data-grid-padlock]'));
      labels.forEach(function(label) { label.style.transform = ''; });
      var rects = labels.map(function(label) { return label.getBoundingClientRect(); });
      labels.forEach(function(label, index) {
        var b = rects[index];
        if (b.right <= p.left || b.left >= p.right || b.bottom <= p.top || b.top >= p.bottom) return;
        if (Math.max(p.left, window.innerWidth - p.right) >= b.right - b.left + 8) {
          var dx = p.left > window.innerWidth - p.right ? p.left - b.right - 8 : p.right - b.left + 8;
          label.style.transform = 'translateX(' + dx + 'px)';
        } else {
          var dy = p.top > window.innerHeight - p.bottom ? p.top - b.bottom - 8 : p.bottom - b.top + 8;
          label.style.transform = 'translateY(' + dy + 'px)';
        }
      });
    }
    function down(e) {
      var node = e.composedPath()[0];
      if (!node.closest || !node.closest('[data-grid-boundary-locked="0"],[data-grid-gap-handle],[data-grid-place-handle],[data-transform-handle]')) return;
      dragging = true;
      panel.style.opacity = '0.92';
    }
    function drag(e) {
      if (!dragging) return;
      var p = panel.getBoundingClientRect(), r = target.getBoundingClientRect();
      var over = e.clientX >= Math.max(p.left, r.left) && e.clientX < Math.min(p.right, r.right) &&
        e.clientY >= Math.max(p.top, r.top) && e.clientY < Math.min(p.bottom, r.bottom);
      panel.style.opacity = over ? '0.35' : '0.92';
      panel.style.pointerEvents = over ? 'none' : '';
    }
    function end(e) {
      if (!dragging || (e && e.type === 'keydown' && e.key !== 'Escape')) return;
      dragging = false;
      panel.style.opacity = panel.style.pointerEvents = '';
    }
    var events = { pointerdown: down, pointermove: drag, pointerup: end, pointercancel: end, keydown: end };
    Object.keys(events).forEach(function(type) { document.addEventListener(type, events[type], true); });
    window.addEventListener('blur', end);
    window.addEventListener('scroll', sync, true);
    menu._syncGrid = sync;
    menu._releaseGrid = function() {
      end();
      Object.keys(events).forEach(function(type) { document.removeEventListener(type, events[type], true); });
      window.removeEventListener('blur', end);
      window.removeEventListener('scroll', sync, true);
    };
    sync();
  }

  function createGridOverlay(property, readOnly, isRtl, capped) {
    var ov = document.createElement('div');
    ov.setAttribute('data-grid-overlay', '1');
    ov.setAttribute('data-grid-overlay-property', property);
    ov.setAttribute('data-grid-overlay-readonly', readOnly ? '1' : '0');
    ov.setAttribute('data-grid-overlay-rtl', isRtl ? '1' : '0');
    if (capped) ov.setAttribute('data-grid-overlay-capped', '1');
    ov.style.cssText = [
      'position: fixed',
      'left: 0',
      'top: 0',
      'width: 0',
      'height: 0',
      'z-index: ' + SE_Z.overlay,
      'pointer-events: none'
    ].join(';');
    return ov;
  }

  function gridChild(el) {
    return el && el.parentElement && /grid$/.test(getComputedStyle(el.parentElement).display);
  }

  function gridPlaceButton(el, prop, fromOverlay) {
    var button = ui.button('Place', function() {
      loadExtension('grid-place').then(function(api) {
        if (!button.isConnected || !el.isConnected) return;
        if (fromOverlay) {
          if (state.activeMenuCloser) state.activeMenuCloser(false);
          extensionHost().select(el);
        }
        if (state.selectedElement === el) api.open(state.panel.querySelector('[data-grid-place-button="' + prop + '"]') || button, prop);
      }, function() { /* loader reports errors */ });
    });
    button.setAttribute('data-grid-place-button', prop);
    button.title = 'Place ' + safeGenerateSelector(el);
    return button;
  }

  function gridAreasButton() {
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Areas';
    button.setAttribute('data-grid-areas-button', '1');
    button.setAttribute('aria-haspopup', 'dialog');
    button.style.cssText = 'font-size:11px;padding:2px 5px;cursor:pointer;color:' + TOKENS.colors.text +
      ';background:' + TOKENS.colors.surfaceAlt + ';border:1px solid ' + TOKENS.colors.border + ';border-radius:4px';
    button.addEventListener('click', function(e) {
      e.stopPropagation();
      var target = state.selectedElement;
      loadExtension('grid-areas').then(function(api) {
        if (!button.isConnected || target !== state.selectedElement) return;
        // The tracks toolbar also opens Areas. Use the areas row's CSS
        // field there, never the track list's.
        var summary = state.panel.querySelector('[data-compound-summary="grid-template-areas"]');
        api.open(summary || button);
      }, function() { /* loadExtension already reported the failure */ });
    });
    return button;
  }

  function GridTracksControl(property, value, onChange) {
    var isRows = property === 'grid-template-rows';
    var gapProp = isRows ? 'row-gap' : 'column-gap';
    var guardOpts = makeGridGuardOpts();
    var el = state.selectedElement;

    if (el) {
      var initialGuard = runVisualOpenGuard(el, property, guardOpts);
      if (!initialGuard.ok) {
        return buildGridTextFallbackRow(value, initialGuard.notice, onChange);
      }
    } else if (!cssApi.parseTrackList(value)) {
      return buildGridTextFallbackRow(value, 'this value cannot be edited visually; edit it as text', onChange);
    }

    var lastApplied = String(value || '').trim();
    if (!lastApplied) lastApplied = 'none';

    var outer = document.createElement('div');
    outer.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';

    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0'
    ].join(';');

    var input = document.createElement('input');
    input.type = 'text';
    input.value = lastApplied;
    input.title = lastApplied;
    input.setAttribute('data-grid-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var gridBtn = document.createElement('button');
    gridBtn.type = 'button';
    gridBtn.setAttribute('data-grid-button', '1');
    gridBtn.setAttribute('aria-haspopup', 'dialog');
    gridBtn.setAttribute('aria-expanded', 'false');
    gridBtn.textContent = '\u25A6 \u25BE';
    gridBtn.title = 'Edit ' + property;
    gridBtn.style.cssText = [
      'font-size: 11px',
      'font-weight: 500',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap',
      'line-height: 1.4'
    ].join(';');

    wrap.appendChild(input);
    wrap.appendChild(gridBtn);
    outer.appendChild(wrap);

    var rowNoticeEl = null;
    function setRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      rowNoticeEl = null;
      if (!msg) return;
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-grid-notice', '1');
      rowNoticeEl.setAttribute('role', 'alert');
      rowNoticeEl.textContent = msg;
      rowNoticeEl.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      outer.appendChild(rowNoticeEl);
    }

    function downgradeToTextRow(noticeMsg) {
      fallbackToCSS(gridBtn);
      setRowNotice(noticeMsg);
    }

    function commitTypedTracks() {
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v) {
        input.value = lastApplied;
        return;
      }
      lastApplied = v;
      input.title = v;
      if (typeof onChange === 'function') {
        onChange(v, { commitStep: true });
      }
    }

    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitTypedTracks();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedTracks();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    var openPopover = null;
    var gridOverlay = null;
    var outsideDownHandler = null;
    var activeDragCancel = null;
    var currentModel = { kind: 'none', items: [], trailingNames: [] };
    var renderBodyFn = null;
    var renderOverlayFn = null;
    var popoverNoticeEl = null;

    function activeTracks(model) {
      if (model.kind !== 'tracks') return model;
      var active = cloneTrackModel(model);
      active.items = active.items.filter(function(item) { return !item.off; });
      return active.items.length ? active : { kind: 'none', items: [], trailingNames: [] };
    }

    function loadTracks(parsed) {
      var saved = getSavedShadowModel(state.selectedElement, property, editScopeLabel());
      return saved && saved.items && trackModelsEqual(activeTracks(saved), parsed) ? saved : cloneTrackModel(parsed);
    }

    function removeGridOverlay() {
      if (!gridOverlay) return;
      var ov = gridOverlay;
      gridOverlay = null;
      if (ov.parentNode) ov.parentNode.removeChild(ov);
    }

    function closeGridPopover(restoreFocus) {
      if (typeof activeDragCancel === 'function') {
        activeDragCancel();
        activeDragCancel = null;
      }
      removeGridOverlay();
      if (!openPopover) return;
      if (openPopover._releaseGrid) openPopover._releaseGrid();
      if (openPopover._closeUnitMenu) openPopover._closeUnitMenu(false);
      var p = openPopover;
      openPopover = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-grid-editor');
      }
      gridBtn.setAttribute('aria-expanded', 'false');
      if (state.activeMenuCloser === closeGridPopover) {
        state.activeMenuCloser = null;
      }
      if (state.activeGridRefresh === refreshOpenPopover) {
        state.activeGridRefresh = null;
      }
      if (restoreFocus && typeof gridBtn.focus === 'function') {
        try { gridBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    function refreshOpenPopover(prop) {
      if (!openPopover || !state.selectedElement) return;
      if (prop && prop !== property && prop !== gapProp && prop !== 'gap') return;
      var s0 = readVisualSourceValue(state.selectedElement, property);
      var parsed = cssApi.parseTrackList(s0);
      if (!parsed) {
        closeGridPopover(false);
        return;
      }
      currentModel = loadTracks(parsed);
      lastApplied = cssApi.serialiseTrackList(parsed);
      input.value = lastApplied;
      input.title = lastApplied;
      if (typeof renderBodyFn === 'function') renderBodyFn();
      if (typeof renderOverlayFn === 'function') renderOverlayFn();
    }

    function showPopoverNotice(msg) {
      if (popoverNoticeEl) {
        popoverNoticeEl.textContent = msg || '';
        popoverNoticeEl.style.display = msg ? 'block' : 'none';
      }
      if (msg) {
        var toast = window.__devtool_toast;
        if (toast && typeof toast.show === 'function') {
          try { toast.show({ type: 'warning', title: property, message: msg }); } catch (e) { /* ignore */ }
        }
      }
    }

    function openGridPopover() {
      if (openPopover) {
        closeGridPopover(true);
        return;
      }
      if (typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var curEl = state.selectedElement;
      var parsedInitial = null;
      var openNotice = '';
      if (curEl) {
        var guard = runVisualOpenGuard(curEl, property, guardOpts);
        if (!guard.ok) {
          downgradeToTextRow(guard.notice);
          return;
        }
        parsedInitial = guard.parsed;
        openNotice = guard.notice || '';
      } else {
        parsedInitial = cssApi.parseTrackList(lastApplied);
        if (!parsedInitial) {
          downgradeToTextRow('this value cannot be edited visually; edit it as text');
          return;
        }
      }

      currentModel = loadTracks(parsedInitial);

      var popover = document.createElement('div');
      popover.setAttribute('data-grid-editor', '1');
      popover.setAttribute('data-grid-property', property);
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', property + ' editor');
      popover.tabIndex = -1;
      var hdrActions = ui.popover(popover, property, closeGridPopover);
      var addBtn = hdrActions.appendChild(ui.button('+ Add track'));
      addBtn.setAttribute('data-grid-add', '1');
      addBtn.style.height = '24px';
      if (curEl && /grid$/.test(getComputedStyle(visualTarget(curEl)).display)) {
        var areas = gridAreasButton();
        areas.style.cssText = ui.control + 'height:24px;cursor:pointer';
        hdrActions.appendChild(areas);
      }

      // Notice banner
      popoverNoticeEl = document.createElement('div');
      popoverNoticeEl.setAttribute('data-grid-editor-notice', '1');
      popoverNoticeEl.setAttribute('role', 'alert');
      popoverNoticeEl.style.cssText = [
        'display: ' + (openNotice ? 'block' : 'none'),
        'padding: 5px 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: #fef2f2',
        'border: 1px solid ' + TOKENS.colors.error,
        'color: ' + TOKENS.colors.error,
        'font-size: 11px',
        'line-height: 1.35',
        'flex-shrink: 0'
      ].join(';');
      popoverNoticeEl.textContent = openNotice;
      popover.appendChild(popoverNoticeEl);

      // Scrollable body
      var bodyEl = ui.body(popover);
      bodyEl.setAttribute('data-grid-body', '1');

      function capturePreviewStateFor(propName) {
        var target = state.selectedElement;
        var scopeLabel = editScopeLabel();
        var origInlineVal = target ? target.style.getPropertyValue(propName) : '';
        var origInlinePrio = target ? target.style.getPropertyPriority(propName) : '';
        var origScopedVal = (target && scopeLabel !== 'inline') ? getScopedValue(target, scopeLabel, propName) : '';
        return function restorePreview() {
          if (!target) return;
          if (scopeLabel !== 'inline') {
            setScopedValue(target, scopeLabel, propName, origScopedVal);
          } else {
            if (origInlineVal) target.style.setProperty(propName, origInlineVal, origInlinePrio);
            else target.style.removeProperty(propName);
          }
        };
      }

      function previewLiveProp(propName, outStr) {
        var target = state.selectedElement;
        if (!target || !target.isConnected) return;
        var scopeLabel = editScopeLabel();
        if (scopeLabel !== 'inline') {
          setScopedValue(target, scopeLabel, propName, outStr);
        } else {
          target.style.setProperty(propName, outStr);
        }
        if (propName === property) {
          input.value = outStr;
          input.title = outStr;
        }
      }

      function commitModel(nextModel, prevModelSnapshot, restoreBeforeCommit, tracksNote) {
        var target = state.selectedElement;
        if (target && !target.isConnected) {
          showPopoverNotice('the element left the page');
          closeGridPopover(false);
          attachPending();
          return false;
        }

        if (typeof restoreBeforeCommit === 'function') {
          restoreBeforeCommit();
        }

        var active = activeTracks(nextModel);
        var out = cssApi.serialiseTrackList(active);

        if (target) {
          var emitRes = runVisualEmitGuard(target, property, active, out, guardOpts);
          if (!emitRes.ok) {
            showPopoverNotice(emitRes.notice);
            currentModel = cloneTrackModel(prevModelSnapshot);
            renderBody();
            renderOverlay();
            return false;
          }
          if (tracksNote) {
            showPopoverNotice(tracksNote);
          } else if (emitRes.notice) {
            showPopoverNotice(emitRes.notice);
          } else {
            showPopoverNotice('');
          }
        } else if (tracksNote) {
          showPopoverNotice(tracksNote);
        }

        currentModel = cloneTrackModel(nextModel);
        lastApplied = out;
        input.value = out;
        input.title = out;

        if (typeof onChange === 'function') {
          var changeOpts = { commitStep: true };
          if (active.items.length !== nextModel.items.length || getSavedShadowModel(target, property, editScopeLabel())) {
            changeOpts.shadowModel = nextModel;
            changeOpts.prevShadowModel = prevModelSnapshot;
          }
          if (tracksNote) changeOpts.tracksNote = tracksNote;
          onChange(out, changeOpts);
        }
        renderBody();
        renderOverlay();
        return true;
      }

      addBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (currentModel.kind === 'subgrid') return;
        var prev = cloneTrackModel(currentModel);
        var next = withGridTrack(currentModel);
        commitModel(next, prev);
      });

      function buildSizeEditor(trackSize, allowFr, allowCompound, onSizeChange, dataPrefix) {
        var wrapEd = document.createElement('div');
        wrapEd.style.cssText = ui.row + 'flex-wrap:wrap;flex:1';
        var typeSel = document.createElement('select');
        typeSel.setAttribute(dataPrefix + '-type', '1');
        typeSel.setAttribute('aria-label', 'Track size');
        typeSel.style.cssText = ui.control + 'flex:1 1 100px';
        var optsList = ['length', 'percentage'];
        if (allowFr) optsList.push('fr');
        optsList.push('auto', 'min-content', 'max-content');
        if (allowCompound) optsList.push('fit-content', 'minmax');
        for (var oi = 0; oi < optsList.length; oi++) {
          var op = document.createElement('option');
          op.value = optsList[oi];
          op.textContent = optsList[oi] === 'percentage' ? '%' : optsList[oi];
          if (trackSize.type === optsList[oi]) op.selected = true;
          typeSel.appendChild(op);
        }
        typeSel.addEventListener('change', function() {
          var nt = typeSel.value;
          if (nt === trackSize.type) return;
          onSizeChange(makeDefaultTrackSizeForType(nt));
        });
        wrapEd.appendChild(typeSel);

        var fit = trackSize.type === 'fit-content';
        var size = fit ? trackSize.limit : trackSize;
        if (size && /^(length|percentage|fr)$/.test(size.type)) {
          var unit = size.type === 'percentage' ? '%' : size.type === 'fr' ? 'fr' : size.unit || (fit || size.value ? 'px' : '');
          var units = fit ? ['px', '%', 'rem', 'em'] : size.type === 'length' ? ['px', 'rem', 'em', 'vw', 'vh', 'ch'] : null;
          if (units && units.indexOf(unit) < 0) units.push(unit);
          var prefix = dataPrefix + (fit ? '-fit' : '');
          var field = wrapEd.appendChild(ui.field({
            label: fit ? 'Fit limit' : 'Track size', value: formatGridNum(size.value), unit: unit, units: units,
            onUnit: function(u) { unit = u; commitSize(); }
          }));
          if (units) field.suffix.setAttribute(prefix + '-unit', '1');
          var num = field.input;
          num.min = '0';
          if (size.type === 'fr') num.step = '0.25';
          num.setAttribute(prefix + '-value', '1');
          var commitSize = function() {
            var v = parseFloat(num.value);
            if (isNaN(v) || v < 0) {
              num.value = formatGridNum(size.value);
              return;
            }
            var next = { type: unit === '%' ? 'percentage' : unit === 'fr' ? 'fr' : 'length',
              value: v, unit: unit || (v ? 'px' : '') };
            onSizeChange(fit ? { type: 'fit-content', limit: next } : next);
          };
          num.addEventListener('change', commitSize);
          num.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); commitSize(); }
          });
        } else if (trackSize.type === 'minmax') {
          var mmBox = document.createElement('div');
          mmBox.style.cssText = 'display: flex; flex-direction: column; gap: 8px; width: 100%; padding-left: 8px; border-left: 2px solid ' + TOKENS.colors.border + ';';

          var minRow = document.createElement('div');
          minRow.style.cssText = 'display: flex; align-items: center; gap: 4px;';
          var minLbl = document.createElement('span');
          minLbl.textContent = 'min';
          minLbl.style.cssText = 'font-size: 11px; color: #59677b; width: 24px;';
          minRow.appendChild(minLbl);
          minRow.appendChild(buildSizeEditor(trackSize.min, false, false, function(newMin) {
            onSizeChange({ type: 'minmax', min: newMin, max: cloneTrackSize(trackSize.max) });
          }, dataPrefix + '-min'));
          mmBox.appendChild(minRow);

          var maxRow = document.createElement('div');
          maxRow.style.cssText = 'display: flex; align-items: center; gap: 4px;';
          var maxLbl = document.createElement('span');
          maxLbl.textContent = 'max';
          maxLbl.style.cssText = 'font-size: 11px; color: #59677b; width: 24px;';
          maxRow.appendChild(maxLbl);
          maxRow.appendChild(buildSizeEditor(trackSize.max, true, false, function(newMax) {
            onSizeChange({ type: 'minmax', min: cloneTrackSize(trackSize.min), max: newMax });
          }, dataPrefix + '-max'));
          mmBox.appendChild(maxRow);

          wrapEd.appendChild(mmBox);
        }

        return wrapEd;
      }

      function buildLineNamesField(namesArr, attrName, attrVal, placeholder, onCommitNames) {
        var lnInput = document.createElement('input');
        lnInput.type = 'text';
        lnInput.value = namesArr && namesArr.length ? namesArr.join(' ') : '';
        lnInput.placeholder = placeholder || '[line names]';
        lnInput.setAttribute(attrName, String(attrVal));
        lnInput.style.cssText = ui.control + 'width:100%;font-family:' + ui.mono;
        lnInput.setAttribute('aria-label', lnInput.placeholder);
        function commitNames() {
          var parsed = parseLineNamesInput(lnInput.value);
          if (!parsed.ok) {
            showPopoverNotice('invalid line name (use space-separated CSS idents, not "span")');
            lnInput.value = namesArr && namesArr.length ? namesArr.join(' ') : '';
            return;
          }
          if (arraysEqualExact(parsed.names, namesArr || [])) return;
          onCommitNames(parsed.names);
        }
        lnInput.addEventListener('change', commitNames);
        lnInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') { e.preventDefault(); commitNames(); }
        });
        return lnInput;
      }

      function renderBody() {
        bodyEl.innerHTML = '';

        if (currentModel.kind === 'subgrid') {
          addBtn.disabled = true;
          addBtn.style.display = 'none';
          var sg = document.createElement('div');
          sg.setAttribute('data-grid-subgrid', '1');
          sg.style.cssText = 'padding: 8px; border: 1px solid ' + TOKENS.colors.border + '; border-radius: 4px; background: ' + TOKENS.colors.surfaceAlt + '; font-size: 11px; color: #59677b;';
          sg.textContent = (currentModel.raw || 'subgrid') + ' (read-only)';
          bodyEl.appendChild(sg);
          return;
        }

        addBtn.disabled = false;
        addBtn.style.display = '';

        if (currentModel.kind === 'none' || !currentModel.items || currentModel.items.length === 0) {
          var empty = document.createElement('div');
          empty.setAttribute('data-grid-empty', '1');
          empty.style.cssText = 'padding: 10px 6px; text-align: center; color: #59677b; font-size: 11px;';
          empty.textContent = 'No explicit tracks. Click "+ Add track" to add one.';
          bodyEl.appendChild(empty);
          return;
        }

        var expInfo = expandTrackList(currentModel);
        var expCursor = 0;

        for (var idx = 0; idx < currentModel.items.length; idx++) {
          (function(itemIdx) {
            var item = currentModel.items[itemIdx];
            var card = bodyEl.appendChild(ui.layerCard({
              title: item.kind === 'track' ? 'Track ' + (itemIdx + 1) : 'Repeat × ' + item.count,
              on: !item.off,
              grip: { index: itemIdx, count: currentModel.items.length, move: function(from, to) {
                var next = cloneTrackModel(currentModel);
                next.items.splice(to, 0, next.items.splice(from, 1)[0]);
                commitModel(next, currentModel);
              } },
              toggle: function() {
                var next = cloneTrackModel(currentModel);
                next.items[itemIdx].off = !item.off;
                commitModel(next, currentModel);
              },
              remove: function() {
                var next = cloneTrackModel(currentModel);
                next.items.splice(itemIdx, 1);
                if (!next.items.length) next = { kind: 'none', items: [], trailingNames: [] };
                commitModel(next, currentModel);
              }
            }));
            card.grip.setAttribute('data-grid-track-drag', itemIdx);
            card.toggle.setAttribute('data-grid-track-toggle', itemIdx);
            card.removeButton.setAttribute('data-grid-track-remove', itemIdx);
            if (item.kind === 'track') {
              card.setAttribute('data-grid-track-row', itemIdx);
              var trackRow = card.body;
              trackRow.appendChild(buildLineNamesField(
                item.names,
                'data-grid-line-names',
                itemIdx,
                '[line names before track]',
                function(newNames) {
                  var prev = cloneTrackModel(currentModel);
                  var next = cloneTrackModel(currentModel);
                  next.items[itemIdx].names = newNames;
                  commitModel(next, prev);
                }
              ));

              var ctrlRow = document.createElement('div');
              ctrlRow.style.cssText = 'display: flex; align-items: flex-start; gap: 4px;';
              ctrlRow.appendChild(buildSizeEditor(item.track, true, true, function(newSize) {
                var prev = cloneTrackModel(currentModel);
                var next = cloneTrackModel(currentModel);
                next.items[itemIdx].track = newSize;
                commitModel(next, prev);
              }, 'data-grid-track'));

              trackRow.appendChild(ctrlRow);
              expCursor++;
            } else if (item.kind === 'repeat') {
              var repBox = card.body;
              card.setAttribute('data-grid-repeat-group', itemIdx);
              card.setAttribute('data-grid-repeat-count', item.count);
              repBox.appendChild(buildLineNamesField(
                item.names,
                'data-grid-line-names',
                itemIdx,
                '[line names before repeat]',
                function(newNames) {
                  var prev = cloneTrackModel(currentModel);
                  var next = cloneTrackModel(currentModel);
                  next.items[itemIdx].names = newNames;
                  commitModel(next, prev);
                }
              ));

              if (typeof item.count === 'number' && expInfo.expandable) {
                var totalInst = item.count * item.tracks.length;
                var shownInst = Math.min(totalInst, GRID_OVERLAY_MAX_TRACKS);
                var repBaseExp = expCursor;
                for (var inst = 0; inst < shownInst; inst++) {
                  (function(instOffset) {
                    var subIdx = instOffset % item.tracks.length;
                    var expTrackIdx = repBaseExp + instOffset;
                    var instRow = document.createElement('div');
                    instRow.setAttribute('data-grid-repeat-instance', itemIdx + ':' + instOffset);
                    instRow.setAttribute('data-grid-expanded-index', String(expTrackIdx));
                    instRow.style.cssText = 'display: flex; align-items: flex-start; gap: 4px; padding-left: 6px;';

                    var idxLbl = document.createElement('span');
                    idxLbl.textContent = '#' + (expTrackIdx + 1);
                    idxLbl.style.cssText = 'font-size: 11px; color: #59677b; width: 24px; padding-top: 4px; flex-shrink: 0;';
                    instRow.appendChild(idxLbl);

                    instRow.appendChild(buildSizeEditor(item.tracks[subIdx].track, true, true, function(newSize) {
                      var prev = cloneTrackModel(currentModel);
                      var editRes = applyExpandedTrackEdits(currentModel, [
                        { expandedIdx: expTrackIdx, newTrack: newSize }
                      ]);
                      if (editRes) {
                        commitModel(editRes.model, prev, null, editRes.tracksNote);
                      }
                    }, 'data-grid-repeat-track'));

                    repBox.appendChild(instRow);
                  })(inst);
                }
                if (totalInst > GRID_OVERLAY_MAX_TRACKS) {
                  var capLbl = document.createElement('div');
                  capLbl.style.cssText = 'font-size: 11px; color: #59677b; padding-left: 6px;';
                  capLbl.textContent = 'Showing first ' + GRID_OVERLAY_MAX_TRACKS + ' of ' + totalInst + ' repeated tracks';
                  repBox.appendChild(capLbl);
                }
                expCursor += totalInst;
              } else {
                // auto-fill / auto-fit: edit template tracks in the list (keeps repeat)
                for (var sbi = 0; sbi < item.tracks.length; sbi++) {
                  (function(subIdx) {
                    var subRow = document.createElement('div');
                    subRow.setAttribute('data-grid-repeat-template', itemIdx + ':' + subIdx);
                    subRow.style.cssText = 'display: flex; flex-direction: column; gap: 8px; padding-left: 6px;';
                    subRow.appendChild(buildLineNamesField(
                      item.tracks[subIdx].names,
                      'data-grid-repeat-line-names',
                      itemIdx + ':' + subIdx,
                      '[line names]',
                      function(newNames) {
                        var prev = cloneTrackModel(currentModel);
                        var next = cloneTrackModel(currentModel);
                        next.items[itemIdx].tracks[subIdx].names = newNames;
                        commitModel(next, prev);
                      }
                    ));
                    subRow.appendChild(buildSizeEditor(item.tracks[subIdx].track, true, true, function(newSize) {
                      var prev = cloneTrackModel(currentModel);
                      var next = cloneTrackModel(currentModel);
                      next.items[itemIdx].tracks[subIdx].track = newSize;
                      commitModel(next, prev);
                    }, 'data-grid-track'));
                    repBox.appendChild(subRow);
                  })(sbi);
                }
              }

            }
          })(idx);
        }

        // Trailing line names
        var trailWrap = document.createElement('div');
        trailWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px;';
        var trailLbl = document.createElement('span');
        trailLbl.textContent = 'Trailing line names';
        trailLbl.style.cssText = 'font-size: 11px; color: #59677b;';
        trailWrap.appendChild(trailLbl);
        trailWrap.appendChild(buildLineNamesField(
          currentModel.trailingNames,
          'data-grid-trailing-names',
          '1',
          '[trailing line names]',
          function(newNames) {
            var prev = cloneTrackModel(currentModel);
            var next = cloneTrackModel(currentModel);
            next.trailingNames = newNames;
            commitModel(next, prev);
          }
        ));
        bodyEl.appendChild(trailWrap);
      }

      function renderOverlay() {
        removeGridOverlay();
        var target = visualTarget(state.selectedElement);
        if (!target || !target.isConnected) return;

        var cs = getComputedStyle(target);
        var resolved = parseResolvedTrackSizes(cs.getPropertyValue(property));
        var expanded = expandTrackList(currentModel);
        var isRtl = !isRows && (String(cs.direction || '').toLowerCase() === 'rtl');
        var dirSign = isRtl ? -1 : 1;

        var rect = target.getBoundingClientRect();
        function effBorder(side) {
          var bs = String(cs['border' + side + 'Style'] || '').toLowerCase();
          if (!bs || bs === 'none' || bs === 'hidden') return 0;
          return parseFloat(cs['border' + side + 'Width']) || 0;
        }
        var bl = effBorder('Left');
        var bt = effBorder('Top');
        var br = effBorder('Right');
        var bb = effBorder('Bottom');
        var pl = parseFloat(cs.paddingLeft) || 0;
        var pt = parseFloat(cs.paddingTop) || 0;
        var pr = parseFloat(cs.paddingRight) || 0;
        var pb = parseFloat(cs.paddingBottom) || 0;

        var contentLeft = rect.left + bl + pl;
        var contentRight = rect.right - br - pr;
        var contentTop = rect.top + bt + pt;
        var contentW = Math.max(0, contentRight - contentLeft);
        var contentH = Math.max(0, (rect.bottom - bb - pb) - contentTop);
        var containerAxisSize = isRows ? contentH : contentW;

        var gapPx = readResolvedGapPx(target, gapProp);

        var readOnly = false;
        var overlayNotice = '';
        var capped = false;
        var totalTracks = 0;

        if (currentModel.kind === 'subgrid') {
          readOnly = true;
          overlayNotice = 'Read-only overlay: subgrid tracks cannot be dragged';
        } else if (currentModel.items.some(function(item) { return item.off; })) {
          readOnly = true;
          overlayNotice = 'Read-only overlay: enable all tracks to drag boundaries';
        } else if (!expanded.expandable) {
          readOnly = true;
          overlayNotice = expanded.reason === 'auto-repeat'
            ? 'Read-only overlay: auto-fill/auto-fit tracks can only be edited in the list'
            : 'Read-only overlay: no explicit tracks';
        } else if (!resolved) {
          readOnly = true;
          overlayNotice = 'Read-only overlay: computed track sizes are unavailable';
        } else if (expanded.tracks.length !== resolved.length) {
          readOnly = true;
          overlayNotice = 'Read-only overlay: authored track count (' + expanded.tracks.length +
            ') does not match resolved explicit tracks (' + resolved.length + ')';
        }

        if (resolved && resolved.length > 0) {
          totalTracks = resolved.length;
        } else if (expanded.expandable) {
          totalTracks = expanded.tracks.length;
        }

        var visibleCount = totalTracks;
        if (totalTracks > GRID_OVERLAY_MAX_TRACKS) {
          capped = true;
          visibleCount = GRID_OVERLAY_MAX_TRACKS;
          var capMsg = 'Overlay capped at ' + GRID_OVERLAY_MAX_TRACKS + ' of ' + totalTracks + ' tracks';
          overlayNotice = overlayNotice ? (overlayNotice + ' \u00B7 ' + capMsg) : capMsg;
        }

        var ov = createGridOverlay(property, readOnly, isRtl, capped);

        if (overlayNotice) {
          var ovNotice = document.createElement('div');
          ovNotice.setAttribute('data-grid-overlay-notice', '1');
          ovNotice.textContent = overlayNotice;
          ovNotice.style.cssText = [
            'position: fixed',
            'left: ' + contentLeft + 'px',
            'top: ' + Math.max(0, contentTop - 22) + 'px',
            'padding: 2px 6px',
            'font-size: 11px',
            'background: #1e293b',
            'color: #ffffff',
            'border-radius: 4px',
            'white-space: nowrap',
            'pointer-events: none'
          ].join(';');
          ov.appendChild(ovNotice);
        }

        // Compute visible track boxes when resolved pixel widths exist
        var trackSizes = resolved && resolved.length ? resolved : null;
        if (trackSizes && visibleCount > 0) {
          var boxes = [];
          var cursor = isRows ? contentTop : (isRtl ? contentRight : contentLeft);
          for (var i = 0; i < visibleCount; i++) {
            var sz = trackSizes[i];
            var box;
            if (isRows) {
              box = { left: contentLeft, top: cursor, width: Math.max(1, contentW), height: sz };
              cursor += sz + gapPx;
            } else if (isRtl) {
              box = { left: cursor - sz, top: contentTop, width: sz, height: Math.max(1, contentH) };
              cursor -= (sz + gapPx);
            } else {
              box = { left: cursor, top: contentTop, width: sz, height: Math.max(1, contentH) };
              cursor += sz + gapPx;
            }
            boxes.push(box);

            var tEl = document.createElement('div');
            tEl.setAttribute('data-grid-track-box', String(i));
            tEl.style.cssText = [
              'position: fixed',
              'left: ' + box.left + 'px',
              'top: ' + box.top + 'px',
              'width: ' + box.width + 'px',
              'height: ' + box.height + 'px',
              'border: 1px dashed rgba(99, 102, 241, 0.55)',
              'background: rgba(99, 102, 241, 0.05)',
              'box-sizing: border-box',
              'pointer-events: none'
            ].join(';');
            ov.appendChild(tEl);
          }

          // Boundaries and gap handles between track i and track i+1
          for (var b = 0; b < visibleCount - 1; b++) {
            (function(bIdx) {
              var bLeft = boxes[b];
              var bRight = boxes[bIdx + 1];

              var boundaryPos;
              var gapStart;
              var gapHitSize = Math.max(8, gapPx);
              if (isRows) {
                boundaryPos = bLeft.top + bLeft.height;
                gapStart = boundaryPos + (gapPx / 2) - (gapHitSize / 2);
              } else if (isRtl) {
                boundaryPos = bLeft.left;
                gapStart = (boundaryPos - (gapPx / 2)) - (gapHitSize / 2);
              } else {
                boundaryPos = bLeft.left + bLeft.width;
                gapStart = boundaryPos + (gapPx / 2) - (gapHitSize / 2);
              }

              // Boundary handle
              var bHandle = document.createElement('div');
              bHandle.setAttribute('data-grid-boundary', String(bIdx));

              var rule = null;
              if (!readOnly && expanded.expandable && expanded.tracks[bIdx] && expanded.tracks[bIdx + 1]) {
                rule = evaluateBoundaryRule(
                  expanded.tracks[bIdx].track,
                  expanded.tracks[bIdx + 1].track,
                  trackSizes[bIdx],
                  trackSizes[bIdx + 1]
                );
              }

              if (readOnly) {
                bHandle.setAttribute('data-grid-boundary-readonly', '1');
                bHandle.setAttribute('data-grid-boundary-locked', '1');
                bHandle.title = overlayNotice;
              } else if (rule && rule.mode === 'locked') {
                bHandle.setAttribute('data-grid-boundary-locked', '1');
                bHandle.setAttribute('data-grid-lock-reason', rule.reason);
                bHandle.title = rule.message;
                var pad = document.createElement('span');
                pad.setAttribute('data-grid-padlock', '1');
                pad.textContent = '\uD83D\uDD12';
                pad.title = rule.message;
                pad.style.cssText = 'font-size: 10px; line-height: 1; background: #1e293b; color: #ffffff; padding: 1px 3px; border-radius: 3px; pointer-events: none;';
                bHandle.appendChild(pad);
                bHandle.addEventListener('click', function(ev) {
                  ev.stopPropagation();
                  showPopoverNotice(rule.message);
                });
              } else if (rule) {
                bHandle.setAttribute('data-grid-boundary-locked', '0');
                bHandle.setAttribute('data-grid-boundary-mode', rule.mode);
                bHandle.title = 'Drag to resize track boundary';
              }

              if (isRows) {
                bHandle.style.cssText = [
                  'position: fixed',
                  'left: ' + contentLeft + 'px',
                  'top: ' + (boundaryPos - 3) + 'px',
                  'width: ' + Math.max(8, contentW) + 'px',
                  'height: 6px',
                  'display: flex',
                  'align-items: center',
                  'justify-content: center',
                  'cursor: ' + (readOnly || (rule && rule.mode === 'locked') ? 'not-allowed' : 'row-resize'),
                  'background: ' + (readOnly ? 'rgba(100,116,139,0.35)' : (rule && rule.mode === 'locked' ? 'rgba(239,68,68,0.35)' : 'rgba(99,102,241,0.45)')),
                  'pointer-events: auto'
                ].join(';');
              } else {
                bHandle.style.cssText = [
                  'position: fixed',
                  'left: ' + (boundaryPos - 3) + 'px',
                  'top: ' + contentTop + 'px',
                  'width: 6px',
                  'height: ' + Math.max(8, contentH) + 'px',
                  'display: flex',
                  'align-items: center',
                  'justify-content: center',
                  'cursor: ' + (readOnly || (rule && rule.mode === 'locked') ? 'not-allowed' : 'col-resize'),
                  'background: ' + (readOnly ? 'rgba(100,116,139,0.35)' : (rule && rule.mode === 'locked' ? 'rgba(239,68,68,0.35)' : 'rgba(99,102,241,0.45)')),
                  'pointer-events: auto'
                ].join(';');
              }

              if (!readOnly && rule && rule.mode !== 'locked') {
                bHandle.addEventListener('pointerdown', function(ev) {
                  ev.preventDefault();
                  ev.stopPropagation();
                  var startPos = isRows ? ev.clientY : ev.clientX;
                  var prevSnap = cloneTrackModel(currentModel);
                  var restorePreview = capturePreviewStateFor(property);
                  var latestDelta = 0;

                  function cleanup() {
                    document.removeEventListener('pointermove', onMove);
                    document.removeEventListener('pointerup', onUp);
                    document.removeEventListener('pointercancel', onCancel);
                    if (activeDragCancel === onCancel) activeDragCancel = null;
                  }

                  function onMove(mv) {
                    var curPos = isRows ? mv.clientY : mv.clientX;
                    latestDelta = (curPos - startPos) * dirSign;
                    var res = buildBoundaryDragResult(prevSnap, bIdx, rule, latestDelta, containerAxisSize, target);
                    if (res) {
                      previewLiveProp(property, cssApi.serialiseTrackList(res.model));
                    }
                  }

                  function onUp(up) {
                    cleanup();
                    var curPos = isRows ? up.clientY : up.clientX;
                    var finalDelta = (curPos - startPos) * dirSign;
                    var res = buildBoundaryDragResult(prevSnap, bIdx, rule, finalDelta, containerAxisSize, target);
                    if (!res || trackModelsEqual(prevSnap, res.model)) {
                      restorePreview();
                      input.value = lastApplied;
                      input.title = lastApplied;
                      return;
                    }
                    commitModel(res.model, prevSnap, restorePreview, res.tracksNote);
                  }

                  function onCancel() {
                    cleanup();
                    restorePreview();
                    currentModel = cloneTrackModel(prevSnap);
                    input.value = lastApplied;
                    input.title = lastApplied;
                  }

                  activeDragCancel = onCancel;
                  document.addEventListener('pointermove', onMove);
                  document.addEventListener('pointerup', onUp);
                  document.addEventListener('pointercancel', onCancel);
                });
              }

              ov.appendChild(bHandle);

              // Gap handle in each gap: minimum 8px hit width even at gap 0
              var gHandle = document.createElement('div');
              gHandle.setAttribute('data-grid-gap-handle', String(bIdx));
              gHandle.setAttribute('data-grid-gap-prop', gapProp);
              gHandle.title = 'Drag to adjust ' + gapProp;
              if (isRows) {
                gHandle.style.cssText = [
                  'position: fixed',
                  'left: ' + (contentLeft + Math.max(0, contentW / 2 - 20)) + 'px',
                  'top: ' + gapStart + 'px',
                  'width: 40px',
                  'height: ' + gapHitSize + 'px',
                  'cursor: ns-resize',
                  'background: rgba(16, 185, 129, 0.35)',
                  'border: 1px solid rgba(16, 185, 129, 0.7)',
                  'border-radius: 3px',
                  'box-sizing: border-box',
                  'pointer-events: auto'
                ].join(';');
              } else {
                gHandle.style.cssText = [
                  'position: fixed',
                  'left: ' + gapStart + 'px',
                  'top: ' + (contentTop + Math.max(0, contentH / 2 - 20)) + 'px',
                  'width: ' + gapHitSize + 'px',
                  'height: 40px',
                  'cursor: ew-resize',
                  'background: rgba(16, 185, 129, 0.35)',
                  'border: 1px solid rgba(16, 185, 129, 0.7)',
                  'border-radius: 3px',
                  'box-sizing: border-box',
                  'pointer-events: auto'
                ].join(';');
              }

              gHandle.addEventListener('pointerdown', function(ev) {
                ev.preventDefault();
                ev.stopPropagation();
                var startPos = isRows ? ev.clientY : ev.clientX;
                var startGap = readResolvedGapPx(target, gapProp);
                var restoreGap = capturePreviewStateFor(gapProp);

                function cleanupGap() {
                  document.removeEventListener('pointermove', onGapMove);
                  document.removeEventListener('pointerup', onGapUp);
                  document.removeEventListener('pointercancel', onGapCancel);
                  if (activeDragCancel === onGapCancel) activeDragCancel = null;
                }

                function calcGap(pos) {
                  var delta = (pos - startPos) * dirSign;
                  return Math.max(0, Math.round(startGap + delta));
                }

                function onGapMove(mv) {
                  var nextG = calcGap(isRows ? mv.clientY : mv.clientX);
                  previewLiveProp(gapProp, nextG + 'px');
                }

                function onGapUp(up) {
                  cleanupGap();
                  var nextG = calcGap(isRows ? up.clientY : up.clientX);
                  restoreGap();
                  if (nextG === Math.round(startGap)) return;
                  // Always emit longhand (column-gap or row-gap); authoredSource names gap shorthand
                  applyInlineStyleEdit(gapProp, nextG + 'px', undefined, undefined, { commitStep: true });
                  refreshRowForProperty(gapProp);
                  renderOverlay();
                }

                function onGapCancel() {
                  cleanupGap();
                  restoreGap();
                }

                activeDragCancel = onGapCancel;
                document.addEventListener('pointermove', onGapMove);
                document.addEventListener('pointerup', onGapUp);
                document.addEventListener('pointercancel', onGapCancel);
              });

              ov.appendChild(gHandle);
            })(b);
          }
        }

        var mountRoot = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
        Array.prototype.forEach.call(target.children, function(child) {
          var box = child.getBoundingClientRect();
          if (!box.width || !box.height) return;
          var place = gridPlaceButton(child, 'grid-column', true);
          place.style.cssText += ';pointer-events:auto;position:fixed;left:' + (box.left + 4) + 'px;top:' + (box.top + 4) + 'px';
          ov.appendChild(place);
        });
        mountRoot.appendChild(ov);
        gridOverlay = ov;
        if (popover._syncGrid) popover._syncGrid();
      }

      renderBodyFn = renderBody;
      renderOverlayFn = renderOverlay;
      renderBody();
      renderOverlay();

      popover.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
          } else {
            closeGridPopover(true);
          }
        }
      });
      popover._closeMenu = function() { closeGridPopover(true); };

      var hostPanel = (gridBtn && gridBtn.closest && gridBtn.closest('#__devtool-style-panel')) ||
        (state.panel && gridBtn && state.panel.contains(gridBtn) ? state.panel : null);
      var popoverHost = hostPanel || (gridBtn && gridBtn.isConnected ? document.body : outer);
      popoverHost.appendChild(popover);

      openPopover = popover;
      state.activeMenuCloser = closeGridPopover;
      state.activeGridRefresh = refreshOpenPopover;
      gridBtn.setAttribute('aria-expanded', 'true');

      placeMenu(gridBtn, popover, hostPanel || state.panel);
      gridPanel(popover, function() { return gridOverlay; });

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-grid-editor', function() {
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
            window.__devtoolOverlayStack.push('style-editor-grid-editor', function() {
              closeGridPopover(true);
            });
            return;
          }
          closeGridPopover(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(popover) !== -1 || path.indexOf(gridBtn) !== -1 ||
              (gridOverlay && path.indexOf(gridOverlay) !== -1)) {
            return;
          }
        } else if (popover.contains(e.target) || gridBtn.contains(e.target) ||
            (gridOverlay && gridOverlay.contains(e.target))) {
          return;
        }
        closeGridPopover(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    gridBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      openGridPopover();
    });

    return outer;
  }

  // Shorthand CSS properties that accept multi-value (top right bottom left) input.
  var SHORTHAND_PROPERTIES = [
    'margin', 'padding', 'border-radius'
  ];

  // Properties that accept unitless 0-1 float values.
  var UNITLESS_FLOAT_PROPERTIES = [
    'opacity', 'line-height'
  ];

  // Regex for numeric values with optional CSS unit.
  var NUMERIC_VALUE_RE = /^-?\d+\.?\d*(px|rem|em|%|vw|vh)?$/;

  function EffectControl(property, value, onChange, kind) {
    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;width:100%';
    var input = TextInput(value, function(v) {
      onChange(v, { commitStep: true, layersOff: [], shadowModel: null });
    });
    input.style.cssText += ';min-width:0;flex:1';
    var button = document.createElement('button');
    button.type = 'button';
    button.title = 'Edit ' + property;
    if (kind === 'clip') input.readOnly = true;
    button.setAttribute('data-' + kind + '-button', property);
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.style.cssText = 'cursor:pointer;color:inherit;background:none;border:1px solid ' + TOKENS.colors.border + ';border-radius:4px';
    button.textContent = 'Edit ▾';
    wrap.appendChild(input);
    wrap.appendChild(button);
    function fallback(text) {
      fallbackToCSS(button);
      var notice = document.createElement('small');
      notice.setAttribute('data-' + kind + '-notice', '');
      notice.textContent = text;
      notice.style.flexBasis = '100%';
      wrap.appendChild(notice);
    }
    button.onclick = function(e) {
      e.stopPropagation();
      if (button.getAttribute('aria-expanded') === 'true') return state.activeMenuCloser(true);
      var el = state.selectedElement, scope = editScopeLabel();
      button.disabled = true;
      button.textContent = 'Loading…';
      function ready() {
        button.disabled = false;
        if (button.refreshSummary) button.refreshSummary();
        else button.textContent = 'Edit ▾';
      }
      function showEditor(api, geometry) {
        ready();
        if (button.isConnected && state.selectedElement === el && editScopeLabel() === scope) {
          api.open(kind, property, button, input, onChange, fallback, geometry);
        }
      }
      var effects = loadExtension(kind === 'clip' || kind === 'blend' ? 'clip' : 'effects');
      if (kind === 'transform') {
        Promise.all([effects, loadExtension('transform3d')]).then(function(apis) {
          showEditor(apis[0], apis[1]);
        }, ready);
      } else effects.then(showEditor, ready);
    };
    return wrap;
  }

  // Detect the appropriate control type for a CSS property and value.
  function detectControlType(property, value) {
    if (/^(mix-blend-mode|background-blend-mode|isolation)$/.test(property)) return { type: 'blend' };
    if (property === 'clip-path') return { type: 'clip' };
    if (/^(backdrop-)?filter$/.test(property)) return { type: 'filter' };
    if (/^(transform(-origin|-style)?|perspective(-origin)?|backface-visibility|translate|rotate|scale)$/.test(property)) return { type: 'transform' };
    if (property === 'animation-name') return { type: 'keyframes' };
    if (/^(transition|animation)$/.test(property)) return { type: 'motion' };
    var v = (value || '').trim();

    // 0. font-family -> FontPicker
    if (property === 'font-family') {
      return { type: 'font', config: {} };
    }

    // 0b. box-shadow and text-shadow -> ShadowControl
    if (property === 'box-shadow' || property === 'text-shadow') {
      return { type: 'shadow', config: { isTextShadow: property === 'text-shadow' } };
    }

    // 0c. background-image -> GradientControl
    if (property === 'background-image' || property === 'mask-image') {
      return { type: 'gradient', config: {} };
    }

    // 0d. grid-template-columns and grid-template-rows -> GridTracksControl
    if (property === 'grid-template-columns' || property === 'grid-template-rows') {
      return { type: 'tracks', config: {} };
    }

    // 1. Enum properties -> DropdownControl
    if (ENUM_VALUES[property]) {
      return { type: 'dropdown', config: { options: ENUM_VALUES[property] } };
    }

    // 2. Shorthand properties -> MultiValueInput
    for (var si = 0; si < SHORTHAND_PROPERTIES.length; si++) {
      if (property === SHORTHAND_PROPERTIES[si]) {
        return { type: 'multivalue', config: {} };
      }
    }

    // 3. Color values -> ColorPicker
    if (detectColorFormat(v)) {
      return { type: 'color', config: { format: detectColorFormat(v) } };
    }

    // Keep CSS keywords intact until the first numeric edit.
    var ratio = /^(line-height|opacity|font-weight|z-index|flex-grow|flex-shrink|order)$/.test(property);
    var length = /^(?:letter-spacing|word-spacing|font-size|(?:min-|max-)?(?:width|height)|top|left|bottom|right|(?:row-|column-)?gap|margin-.+|flex-basis|inset-.+|border-.*width)$/.test(property);
    if ((ratio || length) && /^[a-z-]+$/i.test(v)) {
      return { type: 'numeric', config: { value: v, unit: ratio ? '' : 'px' } };
    }

    // 4. Numeric + unit values -> NumericSlider
    if (NUMERIC_VALUE_RE.test(v)) {
      var numMatch = v.match(/^(-?\d+\.?\d*)(px|rem|em|%|vw|vh)?$/);
      var numVal = parseFloat(numMatch[1]);
      var numUnit = numMatch[2] || '';
      var numRange = getRangeForProperty(property, numVal, numUnit);
      return { type: 'numeric', config: { value: numVal, unit: numUnit, range: numRange } };
    }

    // 5. Unitless float properties (opacity, line-height) -> NumericSlider
    //    Checked after unit regex so "24px" still gets the unit path above.
    for (var fi = 0; fi < UNITLESS_FLOAT_PROPERTIES.length; fi++) {
      if (property === UNITLESS_FLOAT_PROPERTIES[fi]) {
        var floatRange = getRangeForProperty(property, v);
        return { type: 'numeric', config: { value: parseFloat(v) || 0, unit: '', range: floatRange } };
      }
    }

    // 6. Fallback -> TextInput
    return { type: 'text', config: {} };
  }

  // Create and return the correct DOM control element for a CSS property and value.
  // onChange receives the new value string when the user edits.
  function renderControl(property, value, onChange) {
    if (property === 'grid-template-areas' && state.selectedElement && /grid$/.test(getComputedStyle(visualTarget(state.selectedElement)).display)) {
      var wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;gap:4px;min-width:0;width:100%';
      var text = TextInput(value, onChange);
      text.style.minWidth = '0';
      wrap.appendChild(text);
      wrap.appendChild(gridAreasButton());
      return wrap;
    }
    if (/^grid-(column|row|area)$/.test(property) && gridChild(state.selectedElement)) {
      var holder = document.createElement('div');
      holder.style.cssText = ui.row + 'width:100%;min-width:0';
      holder.appendChild(TextInput(value, onChange)).style.minWidth = '0';
      holder.appendChild(gridPlaceButton(state.selectedElement, property));
      return holder;
    }
    var detected = detectControlType(property, value);

    switch (detected.type) {
      case 'keyframes':
        var wrap = document.createElement('div');
        wrap.style.cssText = ui.row;
        wrap.appendChild(TextInput(value, onChange)).style.minWidth = '0';
        var edit = wrap.appendChild(ui.button('Edit keyframes'));
        edit.setAttribute('data-keyframes-button', '');
        edit.onclick = function() { openKeyframes(edit); };
        return wrap;
      case 'blend': case 'clip': case 'filter': case 'transform': case 'motion':
        return EffectControl(property, value, onChange, detected.type);
      case 'font':
        return FontPicker(value, onChange);
      case 'shadow':
        return ShadowControl(property, value, onChange);
      case 'gradient':
        return GradientControl(property, value, onChange);
      case 'tracks':
        return GridTracksControl(property, value, onChange);
      case 'dropdown':
        return DropdownControl(property, value, onChange);
      case 'multivalue':
        return MultiValueInput(property, value, onChange);
      case 'color':
        return ColorPicker(value, onChange);
      case 'numeric':
        return NumericSlider(property, detected.config.value, detected.config.unit, onChange);
      case 'text':
        return TextInput(value, onChange);
      default:
        return TextInput(value, onChange);
    }
  }

  function compoundSummary(property, raw) {
    if (!raw || raw === 'none') return 'None';
    var parts = splitSelectorList(raw);
    function count(noun) { return parts.length + ' ' + noun + (parts.length > 1 ? 's' : ''); }
    if (property === 'clip-path') {
      var shape = raw.match(/([a-z-]+)\(/i);
      if (shape) return shape[1] === 'polygon' ? 'Polygon · ' + raw.replace(/(?:evenodd|nonzero)\s*,/, '').split(',').length + ' points' : shape[1];
    }
    if (/shadow$/.test(property)) return count('shadow');
    if (property === 'background-image' || property === 'mask-image') {
      if (parts.length > 1) return count('layer');
      var model = parseBackgroundImage(raw);
      var layer = model && model.layers[0];
      if (layer && layer.stops) return gradientSummary(layer);
      if (/^url\(/.test(raw)) return 'Image';
    }
    if (property === 'font-family') return stripFontQuotes(parts[0].trim()) + (parts.length > 1 ? ' + ' + (parts.length - 1) : '');
    if (/^(transition|animation)$/.test(property)) {
      if (parts.length > 1) return count(property);
      var duration = raw.match(/\b[\d.]+m?s\b/);
      var name = raw.replace(/\b(?:ease(?:-in-out|-in|-out)?|linear|infinite|alternate|normal|running|both|forwards|backwards|none|[\d.]+m?s)\b/g, '').trim().split(/\s+/)[0];
      return (name || property) + (duration ? ' · ' + duration[0] : '') + (/\binfinite\b/.test(raw) ? ' ∞' : '');
    }
    if (property === 'grid-template-areas') {
      var rows = raw.match(/"[^"]*"|'[^']*'/g);
      if (rows) return rows.length + ' × ' + rows[0].slice(1, -1).trim().split(/\s+/).length + ' grid';
    }
    if (/^grid-template-(columns|rows)$/.test(property)) {
      var tracks = parseTrackList(raw);
      if (tracks && tracks.items && tracks.items.length > 2) return tracks.items.length + ' tracks';
    }
    if (/filter$|^transform$/.test(property)) {
      var items = groupSegmentItems(cssTokenize(raw));
      if (items) return items.map(function(item) {
        return raw.slice(item.start, item.end).replace(/^([\w-]+)\((.*)\)$/, '$1 $2');
      }).join(' · ');
    }
    return raw;
  }

  // Reuse the editor's validated input. Effects may replace the summary
  // when undo rebuilds a row, while keeping the same popover open.
  function mountEditorCSS(summary, menu) {
    var label = menu.querySelector('[data-editor-css]');
    if (!label) {
      label = document.createElement('label');
      label.setAttribute('data-editor-css', '');
      label.style.cssText = ui.row + 'flex:1;gap:6px;white-space:nowrap;overflow-wrap:normal';
      var footer = menu.querySelector('[data-area-footer]') || menu.appendChild(ui.toolbar());
      footer.appendChild(label);
    }
    if (!label.contains(summary.cssInput)) {
      label.textContent = 'CSS';
      summary.cssInput.style.flex = '1 1 0';
      summary.cssInput.style.minWidth = '0';
      label.appendChild(summary.cssInput);
    }
    if (summary.focusCSS) {
      summary.focusCSS = false;
      summary.cssInput.focus();
      summary.cssInput.select();
    }
  }

  function fallbackToCSS(button) {
    if (button.cssInput) button.replaceWith(button.cssInput);
    else button.remove();
  }

  // Retain each editor's own input and commit/validation path. The raw
  // field is available while editing and directly from the keyboard (F2).
  function compoundControl(property, value, onChange) {
    var button;
    function commit(next, opts) {
      if (button) paint(next);
      onChange(next, opts);
    }
    var control = renderControl(property, value, commit);
    button = control.querySelector('button[aria-haspopup]');
    if (!button) return control; // The visual guard chose a text-only fallback.
    var input = control.querySelector('input');
    input.remove();
    input.setAttribute('aria-label', property + ' CSS');
    input.style.height = '28px';
    button.cssInput = input;
    button.dataset.compoundSummary = property;
    button.setAttribute('aria-keyshortcuts', 'F2');
    button.onkeydown = function(e) {
      if (e.key !== 'F2') return;
      e.preventDefault();
      button.focusCSS = true;
      button.click();
    };
    // Reopen from the newly committed CSS instead of leaving stale visual
    // controls that could overwrite a typed edit.
    var beforeEdit;
    input.addEventListener('focus', function() { beforeEdit = button.title; });
    input.addEventListener('blur', function() {
      if (input.isConnected && input.closest('[data-editor-css]') && beforeEdit !== button.title && state.activeMenuCloser) {
        state.activeMenuCloser(false);
      }
    });
    button.style.cssText = 'display:flex;align-items:center;gap:6px;width:100%;height:28px;min-width:0;border:1px solid #79889c;border-radius:6px;cursor:pointer;padding:0 8px;text-align:left;font:12px system-ui;color:' + TOKENS.colors.text + ';background:' + TOKENS.colors.surface;
    function paint(text) {
      button.title = text || 'none';
      button.textContent = '';
      if (/shadow$|^(background|mask)-image$/.test(property)) {
        var chip = document.createElement('span');
        chip.style.cssText = 'width:16px;height:16px;flex:none;border-radius:3px;background:repeating-conic-gradient(#cbd5e1 0% 25%,white 0% 50%) 0 0/8px 8px';
        var preview = document.createElement('span');
        preview.style.cssText = 'display:block;height:100%;border-radius:3px';
        if (/gradient\(/.test(text) && !/url\(/.test(text)) preview.style.backgroundImage = text;
        else if (/shadow$/.test(property)) {
          var color = text.match(/rgba?\([^)]+\)|#[\da-f]+/i);
          if (color) preview.style.backgroundColor = color[0];
        }
        chip.appendChild(preview);
        button.appendChild(chip);
      }
      var label = document.createElement('span');
      label.style.cssText = 'flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      label.textContent = compoundSummary(property, text);
      if (property === 'background-image') button.setAttribute('aria-label', label.textContent);
      if (property === 'background-image' && /gradient\(/.test(text)) {
        updateGradientLabel(label);
        label.style.cssText = 'flex:1;white-space:normal;line-height:16px;overflow-wrap:anywhere';
        button.style.height = 'auto';
      }
      button.appendChild(label);
      button.appendChild(document.createTextNode('▾'));
    }
    button.refreshSummary = function() { paint(input.value); };
    paint(value || '');
    return control;
  }

  // renderControlForRow wraps renderControl with Mixed states when multiple
  // selected elements disagree on a property.
  function renderControlForRow(property, value, onChange, multiInfo) {
    if (state.editTarget && multiInfo && !multiInfo.mixed) value = multiInfo.primaryValue;
    if (!multiInfo || !multiInfo.mixed) {
      if (STRUCTURED_PROPERTIES[property] || /^(transform-origin|transform-style|perspective(-origin)?|backface-visibility|translate|rotate|scale)$/.test(property)) {
        return compoundControl(property, multiInfo && multiInfo.primaryValue || value, onChange);
      }
      return renderControl(property, value, onChange);
    }

    // Structured row: show "Mixed: N different values" with two choices.
    if (STRUCTURED_PROPERTIES[property]) {
      var sWrap = document.createElement('div');
      sWrap.setAttribute('data-mixed-structured', '1');
      sWrap.setAttribute('data-mixed-count', String(multiInfo.distinctCount));
      sWrap.style.cssText = 'display: flex; flex-direction: column; gap: 4px; width: 100%;';

      var labelEl = document.createElement('span');
      labelEl.setAttribute('data-mixed-label', '1');
      labelEl.style.cssText = [
        'font-size: 11px',
        'font-style: italic',
        'color: ' + TOKENS.colors.textMuted
      ].join(';');
      labelEl.textContent = 'Mixed: ' + multiInfo.distinctCount + ' different values';
      sWrap.appendChild(labelEl);

      var btnRow = document.createElement('div');
      btnRow.style.cssText = 'display: flex; flex-wrap: wrap; gap: 4px;';

      var setAllBtn = document.createElement('button');
      setAllBtn.type = 'button';
      setAllBtn.setAttribute('data-mixed-set-all', '1');
      setAllBtn.textContent = "Set all to this element's value";
      setAllBtn.style.cssText = [
        'font-size: 11px', 'padding: 2px 6px', 'cursor: pointer',
        'border-radius: ' + TOKENS.radius.sm,
        'border: 1px solid ' + TOKENS.colors.primary,
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.primary
      ].join(';');
      setAllBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        var primary = state.selectedElement;
        if (!primary) return;
        if (property === 'clip-path' || property === 'mask-image') {
          var scope = editScopeLabel();
          setAllBtn.disabled = true;
          loadExtension('clip').then(function(api) {
            setAllBtn.disabled = false;
            if (!setAllBtn.isConnected || state.selectedElement !== primary || editScopeLabel() !== scope) return;
            var checked = api.copyToSelection(property, makeGradientGuardOpts(), onChange);
            if (checked.notice) showNotice('warning', property, checked.notice);
          }, function() { setAllBtn.disabled = false; });
          return;
        }
        var primaryVal = readElementPropertyForMulti(primary, property);
        if (!primaryVal) primaryVal = getComputedStyle(primary).getPropertyValue(property).trim();
        if (typeof onChange === 'function') {
          onChange(primaryVal, { commitStep: true });
        }
      });

      var editOneBtn = document.createElement('button');
      editOneBtn.type = 'button';
      editOneBtn.setAttribute('data-mixed-edit-one', '1');
      editOneBtn.textContent = 'Edit one at a time';
      editOneBtn.style.cssText = [
        'font-size: 11px', 'padding: 2px 6px', 'cursor: pointer',
        'border-radius: ' + TOKENS.radius.sm,
        'border: 1px solid ' + TOKENS.colors.border,
        'background: transparent',
        'color: ' + TOKENS.colors.textMuted
      ].join(';');
      editOneBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        narrowSelectionToPrimary();
      });

      btnRow.appendChild(setAllBtn);
      btnRow.appendChild(editOneBtn);
      sWrap.appendChild(btnRow);
      return sWrap;
    }

    var detected = detectControlType(property, value);
    if (detected.type === 'dropdown') {
      var sel = DropdownControl(property, '', onChange);
      sel.setAttribute('data-mixed-input', '1');
      var mixedOpt = document.createElement('option');
      mixedOpt.value = '';
      mixedOpt.textContent = 'Mixed';
      mixedOpt.disabled = true;
      mixedOpt.selected = true;
      sel.insertBefore(mixedOpt, sel.firstChild);
      return sel;
    }

    var wrap = document.createElement('div');
    wrap.setAttribute('data-mixed-scalar', '1');
    wrap.style.cssText = 'display: flex; align-items: center; gap: 4px; width: 100%;';

    var input = document.createElement('input');
    input.type = 'text';
    input.value = '';
    input.placeholder = 'Mixed';
    input.setAttribute('data-mixed-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var committed = '';
    function commitMixed() {
      var raw = String(input.value || '').trim();
      if (!raw || raw === committed) return;
      var out = raw;
      if (detected.type === 'numeric' && /^-?\d+\.?\d*$/.test(raw) && multiInfo.commonUnit) {
        out = raw + multiInfo.commonUnit;
      }
      committed = raw;
      if (typeof onChange === 'function') {
        onChange(out, { commitStep: true });
      }
    }

    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitMixed();
    });
    input.addEventListener('change', function() { commitMixed(); });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        commitMixed();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = '';
        input.blur();
      }
    });

    wrap.appendChild(input);
    return wrap;
  }

  // Apply a CSS variable edit: sets the property on the scope element,
  // captures the original value on first edit, and updates the changes array.
  function applyVariableEdit(name, newValue, scopeElement, scopeSelector) {
    if (!state.applyingFrameOp && isElementLockedByFrame(scopeElement)) return;
    var key = name + '|' + scopeSelector;
    if (!state.undoing) {
      var now = Date.now();
      var top = state.history[state.history.length - 1];
      if (!(top && !top.attached && top.variable && top.element === scopeElement && top.property === name && now - top.at < 800)) {
        if (!state.redoing) state.redo = [];
        state.history.push({ element: scopeElement, property: name, variable: true, scopeSelector: scopeSelector,
          prevInline: scopeElement.style.getPropertyValue(name), at: now });
      } else {
        top.at = now;
      }
    }

    // Capture original on first edit
    if (!state.originalValues[key]) {
      state.originalValues[key] = {
        value: getComputedStyle(scopeElement).getPropertyValue(name).trim(),
        scopeElement: scopeElement,
        inline: scopeElement.style.getPropertyValue(name).trim(),
        source: authoredSource(scopeElement, name, scopeElement.style.getPropertyValue(name).trim())
      };
    }

    // Apply to DOM
    scopeElement.style.setProperty(name, newValue);

    // Update changes array: replace existing entry or add new
    var found = false;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === name && state.changes[i].scope === scopeSelector) {
        state.changes[i].current = newValue;
        found = true;
        break;
      }
    }
    if (!found) {
      state.changes.push({
        property: name,
        scope: scopeSelector,
        original: state.originalValues[key].value,
        current: newValue,
        source: state.originalValues[key].source
      });
    }

    updateAttachButton();
  }

  // Reset a single CSS variable edit: removes the inline override and
  // removes the entry from the changes array.
  function resetVariableEdit(name, scopeSelector) {
    var key = name + '|' + scopeSelector;
    var orig = state.originalValues[key];
    if (orig) {
      orig.scopeElement.style.removeProperty(name);
      delete state.originalValues[key];
    }

    for (var i = state.changes.length - 1; i >= 0; i--) {
      if (state.changes[i].property === name && state.changes[i].scope === scopeSelector) {
        state.changes.splice(i, 1);
        break;
      }
    }

    updateAttachButton();
  }

  // Reset all CSS variable and style edits across every ledger: removes all
  // unattached overrides and clears every ledger.
  function resetAllVariables() {
    if (state.frameClient && state.frameClient.active) {
      sendFrameBarrier('reset');
      return;
    }
    if (extensions.keyframes) extensions.keyframes.resetAll();
    restoreMoves();
    state.history = state.history.filter(function(entry) { return !(entry.requests && entry.kind === 'move'); });
    var ledgersToReset = state.ledgers.length > 0 ? state.ledgers : [{
      element: state.selectedElement,
      changes: state.changes,
      originalValues: state.originalValues
    }];
    for (var li = 0; li < ledgersToReset.length; li++) {
      var ledger = ledgersToReset[li];
      resetRequests(ledger);
      var keys = Object.keys(ledger.originalValues || {});
      for (var i = 0; i < keys.length; i++) {
        var orig = ledger.originalValues[keys[i]];
        var parts = keys[i].split('|');
        var name = parts[0], scope = parts.slice(1).join('|');
        if (orig.resize && scope === 'inline') continue; // the base preview: below
        if (scope === 'inline' || scope.charAt(0) === '-' || scope === '') {
          if (orig.inline) orig.scopeElement.style.setProperty(name, orig.inline);
          else clearInlineProperty(orig.scopeElement, name);
          restoreGridDeclarations(orig.scopeElement, orig.gridDeclarations);
        } else if (isSelectorScope(scope) && name.indexOf('--') !== 0 || scope.indexOf('@media') === 0 || scope.indexOf('@container ') === 0) {
          // A state or breakpoint edit: drop it from the scoped preview rules.
          setScopedValue(orig.scopeElement, scope, name, '');
        } else {
          orig.scopeElement.style.removeProperty(name);
        }
      }
      ledger.originalValues = {};
      ledger.changes = [];
    }
    // Queued resizes and moves not yet attached go too: the base preview
    // returns to the rule from before the first of them (the scoped ones
    // left with their originals above). Nothing was sent, so nothing is
    // sent now. Attached ones are the AI's and stay, as attached style
    // edits do.
    try {
      var tr = window.__devtool_transform;
      var earliestByEl = [];
      function recordEarliest(el, oid, prevRule, props) {
        if (!el) return;
        var found = null;
        for (var ei = 0; ei < earliestByEl.length; ei++) {
          if (earliestByEl[ei].el === el) { found = earliestByEl[ei]; break; }
        }
        if (!found) {
          found = { el: el, oid: oid, prevRule: prevRule, props: {} };
          earliestByEl.push(found);
        } else {
          found.oid = oid;
          found.prevRule = prevRule;
        }
        for (var pk in (props || {})) {
          if (Object.prototype.hasOwnProperty.call(props, pk)) found.props[pk] = props[pk];
        }
      }
      for (var ri = state.history.length - 1; ri >= 0; ri--) {
        var he = state.history[ri];
        if (!he.resize || !he.queued || he.attached) continue;
        if (he.multi && he.subs) {
          if (!he.scope || he.scope === 'inline') {
            for (var ms = 0; ms < he.subs.length; ms++) {
              recordEarliest(he.subs[ms].elementRef, he.subs[ms].oid, he.subs[ms].prevRule, he.subs[ms].props);
            }
          }
          state.history.splice(ri, 1);
          continue;
        }
        if (he.element !== state.selectedElement && !isInSelection(he.element)) continue;
        if (!he.scope || he.scope === 'inline') {
          recordEarliest(he.element, he.oid, he.prevRule, he.props);
        }
        state.history.splice(ri, 1);
      }
      if (tr && typeof tr.restorePreview === 'function') {
        for (var rj = 0; rj < earliestByEl.length; rj++) {
          var rec = earliestByEl[rj];
          tr.restorePreview(rec.el, rec.oid, rec.prevRule, rec.props);
        }
      }
      // Also strip unattached non-resize history entries for reset elements so
      // undo after Reset All does not revive cleared edits.
      for (var hi = state.history.length - 1; hi >= 0; hi--) {
        if (!state.history[hi].attached) state.history.splice(hi, 1);
      }
      state.redo = [];
      if (state.selectedElement) notifyTransformMoved(state.selectedElement);
    } catch (e) { console.error('[StyleEditor] Reset All could not restore the resize preview', e); }
    syncPrimaryLedger();
    // Restore any unattached in-place rule edits (per-property, never cssText).
    for (var rei = state.ruleEdits.length - 1; rei >= 0; rei--) {
      var re = state.ruleEdits[rei];
      if (!re || re.attached) continue;
      if (!re.converted && isRuleInDocument(re.rule) && re.steps && re.steps.length > 0) {
        restoreRuleProps(re.rule, re.steps[0].props, re.property);
      }
      discardEmptyTargetRule(re.rule);
      state.ruleEdits.splice(rei, 1);
    }
    if (!hasUnattachedRuleEdits()) stopRuleEditRevalidation();
    if (scopeState(state.scope)) applyForcedState();
    clearRuleLosingBanner();
    if (state.editTarget) state.editTarget.refused = null;
    state.narrowOnly = {};
    state.shadowModels = [];
    bumpAllFrameRevisions();
    updateAttachButton();
    updateSelectionOutlines();
  }

  // Check whether a variable has been edited
  function isVariableEdited(name, scopeSelector) {
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === name && state.changes[i].scope === scopeSelector) {
        return true;
      }
    }
    return false;
  }

  // Render the CSS Variables section in the panel content area.
  // Returns the section element (or null if no variables found).
  function renderCSSVariablesSection(variables, usageMap) {
    if (!variables || variables.length === 0) return null;
    if (!usageMap) usageMap = {};

    var section = createSection('CSS Variables', variables.length, 0);
    // Folded by default: the element's own Layout, Spacing and Typography
    // come first; the tokens are one click away (and every edit names the
    // token it matches).
    section.setExpanded(false);
    var rowControls = [];

    for (var i = 0; i < variables.length; i++) {
      (function(v) {
        var row = document.createElement('div');
        row.style.cssText = [
          'display: flex',
          'align-items: center',
          'gap: 6px',
          'padding: 3px 0',
          'font-size: 12px',
          'line-height: 1.4'
        ].join(';');

        // Blue dot indicator (hidden by default)
        var dot = document.createElement('span');
        dot.style.cssText = [
          'width: 6px',
          'height: 6px',
          'border-radius: 50%',
          'background: ' + TOKENS.colors.primary,
          'flex-shrink: 0',
          'display: none'
        ].join(';');
        row.appendChild(dot);

        // Variable name
        var nameEl = document.createElement('span');
        nameEl.style.cssText = [
          'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          'color: ' + TOKENS.colors.primary,
          'font-weight: 500',
          'white-space: nowrap',
          'flex-shrink: 0'
        ].join(';');
        nameEl.textContent = v.name;
        nameEl.title = v.name + ' (scope: ' + v.scopeSelector + ')';
        row.appendChild(nameEl);

        // Value container (holds display span or input)
        var valueContainer = document.createElement('span');
        valueContainer.style.cssText = [
          'flex: 1',
          'min-width: 0',
          'display: flex',
          'align-items: center'
        ].join(';');

        // Value display (clickable to edit)
        var valueEl = document.createElement('span');
        valueEl.style.cssText = [
          'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          'color: ' + TOKENS.colors.text,
          'cursor: text',
          'overflow: hidden',
          'text-overflow: ellipsis',
          'white-space: nowrap',
          'flex: 1',
          'min-width: 0',
          'padding: 1px 3px',
          'border-radius: 3px',
          'border: 1px solid transparent'
        ].join(';');
        valueEl.textContent = v.value;
        valueEl.title = 'Click to edit';
        valueContainer.appendChild(valueEl);

        row.appendChild(valueContainer);

        // Per-variable reset button (hidden by default)
        var resetBtn = document.createElement('button');
        resetBtn.style.cssText = [
          'background: none',
          'border: none',
          'color: ' + TOKENS.colors.textMuted,
          'cursor: pointer',
          'padding: 0 2px',
          'font-size: 14px',
          'line-height: 1',
          'flex-shrink: 0',
          'display: none',
          'opacity: 1'
        ].join(';');
        resetBtn.innerHTML = '&#x21ba;';
        resetBtn.title = 'Reset to original';
        row.appendChild(resetBtn);

        // Scope label
        var scopeEl = document.createElement('span');
        scopeEl.style.cssText = [
          'font-size: 11px',
          'color: ' + TOKENS.colors.textMuted,
          'white-space: nowrap',
          'flex-shrink: 0'
        ].join(';');
        scopeEl.textContent = v.scopeSelector;
        row.appendChild(scopeEl);

        // Update visual state of this row based on edit status
        function updateRowState() {
          var edited = isVariableEdited(v.name, v.scopeSelector);
          dot.style.display = edited ? 'inline-block' : 'none';
          resetBtn.style.display = edited ? 'inline-block' : 'none';
          // Update section changed badge
          var changedCount = 0;
          for (var ci = 0; ci < state.changes.length; ci++) {
            // Count all variable changes (scope starts with -- prefix check via property)
            if (state.changes[ci].property.indexOf('--') === 0) {
              changedCount++;
            }
          }
          section.updateChanged(changedCount);
        }

        // Enter edit mode: replace value display with an input
        function startEditing() {
          if (valueContainer.querySelector('input')) return;

          var input = document.createElement('input');
          input.type = 'text';
          input.value = getComputedStyle(v.scopeElement).getPropertyValue(v.name).trim();
          input.style.cssText = [
            'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            'font-size: 12px',
            'color: ' + TOKENS.colors.text,
            'background: ' + TOKENS.colors.surface,
            'border: 1px solid ' + TOKENS.colors.primary,
            'border-radius: 3px',
            'padding: 1px 3px',
            'outline: none',
            'width: 100%',
            'box-sizing: border-box'
          ].join(';');

          valueEl.style.display = 'none';
          valueContainer.appendChild(input);
          input.focus();
          input.select();

          function commitEdit() {
            var newValue = input.value.trim();
            var liveValue = getComputedStyle(v.scopeElement).getPropertyValue(v.name).trim();
            valueContainer.removeChild(input);
            valueEl.style.display = '';

            if (newValue && newValue !== liveValue) {
              applyVariableEdit(v.name, newValue, v.scopeElement, v.scopeSelector);
              valueEl.textContent = newValue;
            } else {
              // No change or empty: show current live value
              valueEl.textContent = liveValue;
            }
            updateRowState();
          }

          input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              valueContainer.removeChild(input);
              valueEl.style.display = '';
            }
          });

          input.addEventListener('blur', function() {
            // Guard: input may already be removed by keydown handler
            if (input.parentNode) {
              commitEdit();
            }
          });
        }

        valueEl.addEventListener('click', startEditing);

        // Per-variable reset
        resetBtn.addEventListener('click', function(e) {
          e.stopPropagation();
          resetVariableEdit(v.name, v.scopeSelector);
          valueEl.textContent = getComputedStyle(v.scopeElement).getPropertyValue(v.name).trim();
          updateRowState();
        });

        // Store controls for Reset All refresh
        rowControls.push({ updateRowState: updateRowState, valueEl: valueEl, variable: v });

        section.contentEl.appendChild(row);

        // Usage hint: show which properties reference this variable
        var props = usageMap[v.name];
        if (props && props.length > 0) {
          var hint = document.createElement('div');
          hint.style.cssText = [
            'font-size: 11px',
            'color: ' + TOKENS.colors.textMuted,
            'padding: 0 0 2px 18px',
            'line-height: 1.3'
          ].join(';');
          hint.textContent = '\u2514 used in: ' + props.join(', ') +
            ' (' + props.length + (props.length === 1 ? ' usage' : ' usages') + ')';
          section.contentEl.appendChild(hint);
        }
      })(variables[i]);
    }

    // Expose a refresh method for Reset All to update all rows
    section.refreshRows = function() {
      for (var ri = 0; ri < rowControls.length; ri++) {
        var ctrl = rowControls[ri];
        ctrl.valueEl.textContent = getComputedStyle(ctrl.variable.scopeElement).getPropertyValue(ctrl.variable.name).trim();
        ctrl.updateRowState();
      }
    };

    return section;
  }

  // Show a brief "Copied!" toast near the cursor position.
  function showCopiedToast(anchorEl) {
    var toast = document.createElement('div');
    toast.style.cssText = [
      'position: fixed',
      'z-index: ' + SE_Z.critical,
      'background: ' + TOKENS.colors.text,
      'color: ' + TOKENS.colors.textInverse,
      'font-size: 11px',
      'padding: 3px 8px',
      'border-radius: ' + TOKENS.radius.sm,
      'pointer-events: none',
      'opacity: 1',
      'transition: opacity 0.3s ease'
    ].join(';');
    toast.textContent = 'Copied!';
    (window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body).appendChild(toast);

    var rect = anchorEl.getBoundingClientRect();
    toast.style.left = rect.left + 'px';
    toast.style.top = (rect.top - 24) + 'px';

    setTimeout(function() { toast.style.opacity = '0'; }, 600);
    setTimeout(function() {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 900);
  }

  // Determine the display type of a prop value.
  function propType(val) {
    if (val === null || val === undefined) return 'string';
    if (Array.isArray(val)) return 'array';
    var t = typeof val;
    if (t === 'object') return 'object';
    if (t === 'function') return 'function';
    if (t === 'boolean') return 'boolean';
    if (t === 'number') return 'number';
    return 'string';
  }

  // Format a prop value for display based on its type.
  function formatPropValue(val, type) {
    if (type === 'string') {
      var s = String(val == null ? '' : val);
      if (s.length > 50) s = s.slice(0, 50) + '\u2026';
      return '"' + s + '"';
    }
    if (type === 'boolean') return String(val);
    if (type === 'number') return String(val);
    if (type === 'function') {
      var name = val.displayName || val.name || '';
      return '\u0192 ' + name + '()';
    }
    if (type === 'array') return '[' + val.length + ' item' + (val.length !== 1 ? 's' : '') + ']';
    if (type === 'object') {
      var keys = Object.keys(val);
      return '{' + keys.length + ' key' + (keys.length !== 1 ? 's' : '') + '}';
    }
    return String(val);
  }

  // Create a type badge element for a prop row.
  function createTypeBadge(type) {
    var badge = document.createElement('span');
    badge.style.cssText = [
      'font-size: 11px',
      'color: ' + TOKENS.colors.textMuted,
      'background: ' + TOKENS.colors.surfaceAlt,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 0 3px',
      'flex-shrink: 0',
      'line-height: 1.6',
      'text-transform: lowercase'
    ].join(';');
    badge.textContent = type;
    return badge;
  }

  // Render expanded JSON content for an object or array prop value.
  function renderExpandedValue(val) {
    var pre = document.createElement('pre');
    pre.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surfaceAlt,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 6px 8px',
      'margin: 4px 0 2px 0',
      'overflow-x: auto',
      'max-height: 200px',
      'white-space: pre-wrap',
      'word-break: break-all'
    ].join(';');
    try {
      pre.textContent = JSON.stringify(val, null, 2);
    } catch (e) {
      pre.textContent = String(val);
    }
    return pre;
  }

  // Render a single prop row with name, type badge, value, expand/copy behavior.
  function renderPropRow(propName, propValue) {
    var type = propType(propValue);
    var isExpandable = type === 'object' || type === 'array';
    var isCopyable = !isExpandable && type !== 'function';
    var expanded = false;

    var wrapper = document.createElement('div');

    var row = document.createElement('div');
    row.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 6px',
      'padding: 3px 0',
      'font-size: 12px',
      'line-height: 1.4',
      'cursor: ' + (isExpandable || isCopyable ? 'pointer' : 'default')
    ].join(';');

    // Prop name
    var nameEl = document.createElement('span');
    nameEl.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'color: ' + TOKENS.colors.primary,
      'font-weight: 500',
      'white-space: nowrap',
      'flex-shrink: 0'
    ].join(';');
    nameEl.textContent = propName;
    row.appendChild(nameEl);

    // Type badge
    row.appendChild(createTypeBadge(type));

    // Value
    var valueEl = document.createElement('span');
    var valueStyles = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'flex: 1',
      'min-width: 0',
      'overflow: hidden',
      'text-overflow: ellipsis',
      'white-space: nowrap'
    ];

    if (type === 'boolean') {
      valueStyles.push('color: ' + TOKENS.colors.textMuted);
    } else if (type === 'function') {
      valueStyles.push('color: ' + TOKENS.colors.textMuted);
      valueStyles.push('font-style: italic');
    } else if (isExpandable) {
      valueStyles.push('color: ' + TOKENS.colors.textMuted);
    } else {
      valueStyles.push('color: ' + TOKENS.colors.text);
    }

    valueEl.style.cssText = valueStyles.join(';');
    valueEl.textContent = formatPropValue(propValue, type);
    row.appendChild(valueEl);

    // Expand indicator for objects/arrays
    if (isExpandable) {
      var arrow = document.createElement('span');
      arrow.style.cssText = [
        'display: flex',
        'align-items: center',
        'transition: transform 0.15s ease',
        'color: ' + TOKENS.colors.textMuted,
        'flex-shrink: 0',
        'transform: rotate(-90deg)'
      ].join(';');
      arrow.innerHTML = ICONS.chevron;
      row.appendChild(arrow);
    }

    wrapper.appendChild(row);

    // Expand container for objects/arrays
    var expandContainer = null;
    if (isExpandable) {
      expandContainer = document.createElement('div');
      expandContainer.style.display = 'none';
      wrapper.appendChild(expandContainer);
    }

    // Click handler
    row.addEventListener('click', function() {
      if (isExpandable && expandContainer) {
        expanded = !expanded;
        if (expanded) {
          expandContainer.innerHTML = '';
          expandContainer.appendChild(renderExpandedValue(propValue));
          expandContainer.style.display = 'block';
          arrow.style.transform = 'rotate(0deg)';
        } else {
          expandContainer.style.display = 'none';
          arrow.style.transform = 'rotate(-90deg)';
        }
      } else if (isCopyable) {
        var text = type === 'string' ? String(propValue == null ? '' : propValue) : String(propValue);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text);
        }
        showCopiedToast(valueEl);
      }
    });

    // Hover feedback
    row.onmouseenter = function() { row.style.background = TOKENS.colors.surfaceAlt; };
    row.onmouseleave = function() { row.style.background = 'transparent'; };

    return wrapper;
  }

  // Capture surrounding DOM context (parent and siblings) for AI context.
  function captureContextHTML(element) {
    var parent = element.parentElement;
    if (!parent) return element.outerHTML.substring(0, 2000);
    var clone = parent.cloneNode(true);
    // Strip script/style content and deeply nested children to keep context compact
    var scripts = clone.querySelectorAll('script, style');
    for (var i = 0; i < scripts.length; i++) scripts[i].remove();
    var html = clone.outerHTML;
    if (html.length > 4000) html = html.substring(0, 4000) + '...';
    return html;
  }

  // Build a serializable props snapshot, converting non-JSON-safe values to descriptors.
  function serializeProps(props) {
    var result = {};
    var keys = Object.keys(props);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (key === 'children') continue;
      var val = props[key];
      if (typeof val === 'function') {
        result[key] = '[Function]';
      } else if (val instanceof Element) {
        result[key] = '[Element: ' + val.tagName.toLowerCase() + ']';
      } else {
        try { JSON.stringify(val); result[key] = val; }
        catch (e) { result[key] = String(val); }
      }
    }
    return result;
  }

  // Send React component data to the AI agent via the indicator compose tab.
  function sendReactPropsToAgent(element, info) {
    var indicator = window.__devtool_indicator;
    if (!indicator || !indicator.addAttachment) return;

    var propsSnapshot = serializeProps(info.props);
    var contextHTML = captureContextHTML(element);

    var reactProps = {
      component: info.componentName,
      props: propsSnapshot,
      source: info.source || null,
      contextHTML: contextHTML
    };

    indicator.addAttachment('style-edit', {
      label: info.componentName + ' React props',
      summary: info.componentName + ' component props + source location',
      selector: state.selector || '',
      changes: state.changes.slice(),
      screenshots: { before: state.beforeScreenshotId || null, after: null },
      reactProps: reactProps
    });

    indicator.setMessage('Update the ' + info.componentName + ' component:');
    indicator.switchTab('compose');
    indicator.togglePanel(true);
  }

  // Render a collapsible section displaying React component info for the selected element.
  // Returns null if no React component is detected.
  function renderReactComponentSection(element) {
    var info = detectReactComponent(element);
    if (!info) return null;

    var propKeys = Object.keys(info.props);
    var sectionTitle = 'React: ' + info.componentName;
    var section = createSection(sectionTitle, propKeys.length, 0);
    section.setExpanded(false);

    // Source row (if available)
    if (info.source && info.source.fileName) {
      var srcRow = document.createElement('div');
      srcRow.style.cssText = [
        'padding: 2px 0 4px 0',
        'font-size: 11px',
        'line-height: 1.4'
      ].join(';');

      var srcValue = document.createElement('span');
      srcValue.style.cssText = [
        'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        'color: ' + TOKENS.colors.textMuted,
        'font-size: 11px',
        'word-break: break-all'
      ].join(';');
      var srcText = info.source.fileName;
      if (info.source.lineNumber) srcText += ':' + info.source.lineNumber;
      srcValue.textContent = srcText;
      srcRow.appendChild(srcValue);

      section.contentEl.appendChild(srcRow);
    }

    // Props list
    for (var i = 0; i < propKeys.length; i++) {
      var key = propKeys[i];
      // Skip children prop (React internal) and key/ref
      if (key === 'children') continue;
      section.contentEl.appendChild(renderPropRow(key, info.props[key]));
    }

    // "Edit via AI" button
    var editBtn = document.createElement('button');
    editBtn.style.cssText = [
      'width: 100%',
      'margin-top: 6px',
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
    editBtn.textContent = 'Edit via AI';
    editBtn.onmouseenter = function() { editBtn.style.background = TOKENS.colors.primaryDark; };
    editBtn.onmouseleave = function() { editBtn.style.background = TOKENS.colors.primary; };
    editBtn.onclick = function() { sendReactPropsToAgent(element, info); };
    section.contentEl.appendChild(editBtn);

    return section;
  }

  // Outstanding sends can be flushed synchronously before navigation.
  var mappingSends = [];
  var loadingReason = 'the source map was still loading';

  function showRowSource(row) {
    var old = row.querySelector('[data-source-hint]');
    if (old) {
      row.style.flexWrap = old.dataset.previousWrap;
      old.remove();
    }
    var prop = row.dataset.propertyRow, scope = editScopeLabel();
    var list = state.frameClient ? state.frameClient.syncedChanges : state.changes;
    var changes = list.filter(function(ch) { return ch.property === prop && ch.scope === scope; });
    if (!changes.length) changes = pendingRuleEdits().filter(function(re) {
      return re.property === prop && (re.scope || 'inline') === scope && re.members.indexOf(state.selectedElement) >= 0;
    });
    var m = changes.length && changes[0].sourceMap;
    var width = changes.length && changes[0].widths;
    if (!m && !width) return;
    m = m || {};
    var hint = document.createElement('small');
    hint.setAttribute('data-source-hint', '');
    hint.style.cssText = 'display:block;flex-basis:100%;font-size:11px;overflow-wrap:anywhere';
    hint.textContent = m.file ? '→ ' + m.file.split('/').pop() + ':' + m.line :
      m.to || m.add ? '→ class ' + (m.to || m.add) : 'unmapped';
    if (width) hint.textContent = width + (changes[0].sourceMap ? ' · ' + hint.textContent : '');
    hint.title = m.nestedLine ? m.file + ':' + m.line +
      ' (nested rule; the selector in source is written relative to its parent) ' + m.nestedLine :
      m.reason || m.file || hint.textContent;
    hint.dataset.previousWrap = row.style.flexWrap;
    row.style.flexWrap = 'wrap';
    row.appendChild(hint);
  }

  function refreshSourceRows() {
    if (!state.panel) return;
    var rows = state.panel.querySelectorAll('[data-property-row]');
    for (var i = 0; i < rows.length; i++) showRowSource(rows[i]);
  }

  // Each pass owns fresh placeholders. A slow queue lookup can never overwrite
  // a later edit, a new Attach pass, or a timed-out attachment.
  function mapPendingSources(attaching) {
    if (!extensions.source && !extensionLoads.source && !(window.__devtool_style_editor_ext_src || {}).source) return;
    var pending = [], closed = false, mapper;
    function mapOne(ch, el) {
      var slot = ch.sourceMap = { kind: 'unmapped', reason: loadingReason };
      function resolve(m) {
        if (closed) return;
        delete slot.reason;
        Object.assign(slot, m);
        if (ch.kind === 'new-rule' && ch.sourceMap === slot) ch.placement = placementText(ch.evidence, slot);
      }
      function reject(err) {
        resolve({ kind: 'unmapped', reason: err.message || 'source mapping failed' });
      }
      function run(api) {
        if (!mapper) mapper = api.batch(attaching);
        return mapper(ch, el, slot);
      }
      try {
        if (!extensions.source && !extensionLoads.source) {
          resolve({ kind: 'unmapped', reason: 'the source extension could not load' });
          return;
        }
        var value = extensions.source ? run(extensions.source) : extensionLoads.source.promise.then(run);
        if (value && value.then) pending.push(value.then(resolve, reject));
        else resolve(value);
      } catch (e) { reject(e); }
    }
    allLedgersWithChanges().concat(narrowOnlyWithChanges()).forEach(function(ledger) {
      ledger.changes.forEach(function(ch) { mapOne(ch, ledger.element); });
    });
    pendingRuleEdits().forEach(function(re) { mapOne(re, null); });
    pendingKeyframes().forEach(function(record) { mapOne(record, null); });
    if (!pending.length && mapper) mapper.prove();
    refreshSourceRows();
    if (!pending.length) return;
    var stop;
    var ready = new Promise(function(done) {
      stop = finish;
      function finish() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        if (mapper) mapper.prove();
        refreshSourceRows();
        done();
      }
      var timer = setTimeout(finish, 3000);
      Promise.all(pending).then(finish);
    });
    return { ready: ready, stop: stop };
  }

  var widthProperty = 'padding';

  function refreshWidths() {
    if (!extensions.widths || !state.panel) return;
    // Width buttons switch to a base or media scope. Neither can keep
    // a pseudo-element as the edit target.
    if (isPseudoElement(state.scope)) {
      state.panel.querySelector('[data-width-ladder]').style.display = 'none';
      return;
    }
    extensions.widths.render(state.panel, state.selectedElement, widthProperty,
      state.frameSession ? state.frameSession.width : window.innerWidth);
  }

  function chooseWidth(label, lo, hi, frameState) {
    var width = clampFrameWidth(Math.max(lo, Math.min(hi, window.innerWidth)));
    var combined = joinScope(label, scopeState(frameState === undefined ? state.scope : frameState));
    var scope = scopeKey(combined);
    var resp = window.__devtool_responsive;
    var fc = state.frameClient;
    if (fc || state.frameSession || (resp && resp.getFrameWindow && resp.getFrameWindow())) {
      if (width < lo || width > hi) {
        showNotice('warning', 'Cannot preview width', 'Close responsive mode before switching this range.');
        return;
      }
      if (fc) {
        fc.port.postMessage({ t: 'width', epoch: fc.epoch, label: label, pseudo: scopeState(state.scope), lo: lo, hi: hi });
        return;
      }
      if (resp) resp.setWidth(width);
      var session = state.frameSession;
      if (session) {
        if (session.pinned && session.scopeLabel !== combined) {
          session.target = null;
          session.pinned = null;
          state.editTarget = null;
        }
        session.width = width;
        session.scope = scope;
        session.scopeLabel = combined === 'base' ? 'inline' : combined;
        session.condition = label.slice(7);
        session.port.postMessage({ t: 'width', epoch: session.epoch, width: width,
          selector: session.target && session.target.selector, scope: scope, scopeLabel: session.scopeLabel });
        updateFrameLockUI();
      }
    }
    setScope(scope);
  }

  function annotateWidths() {
    var api = extensions.widths;
    allLedgersWithChanges().concat(narrowOnlyWithChanges()).forEach(function(ledger) {
      ledger.changes.forEach(function(ch) {
        var saved = ledger.originalValues[ch.property + '|' + ch.scope];
        if (saved && saved.rendered) ch.rendered = saved.rendered;
        var source = ch.source;
        if (!ch.renderedAt && source && source.value && !source.base && !source.via &&
            source.value !== (ch.rendered || ch.original)) {
          ch.renderedAt = ((saved && saved.capturedWidth) || ch.seenAt || window.innerWidth) + 'px';
        }
        if (api) api.annotate(ch, ledger.element);
      });
    });
    if (!api) return;
    pendingRuleEdits().forEach(function(re) {
      api.annotate(re, re.members[0]);
      // A shared rule can lose at different widths for different members.
      if (re.overriddenAt && re.members.some(function(el) {
        var check = { property: re.property, rule: re.rule };
        api.annotate(check, el);
        return check.overriddenAt !== re.overriddenAt || check.hiddenBase !== re.hiddenBase;
      })) { delete re.overriddenAt; delete re.hiddenBase; }
    });
    if (state.frameClient) state.frameClient.syncedChanges.forEach(function(ch) {
      if (!ch.widths) api.annotate(ch);
    });
  }

  function updateAttachButton() {
    annotateWidths();
    refreshWidths();
    var strip = state.panel && state.panel.querySelector('[data-changed-strip]');
    if (strip) strip.refreshDisclosure();
    if (state.panel && isSelectorScope(state.scope) && isPseudoElement(state.scope)) {
      var option = state.panel.querySelector('#__devtool-style-scope option[value="' + state.scope + '"]');
      if (option) option.textContent = pseudoOptionLabel(activeSelection(), state.scope);
    }
    var summary = state.panel && state.panel.querySelector('[data-rule-summary]');
    if (summary) {
      summary.textContent = pendingRuleEdits().map(function(re) { return ruleLabel(re) + ' · ' + re.property + ': ' + re.current; }).join('\n');
      summary.hidden = !summary.textContent;
    }
    mapPendingSources();
    if (extensions.widths && !extensions.source) refreshSourceRows();
    var btn = state.panel ? state.panel.querySelector('#__devtool-style-attach-btn') : null;
    if (btn) {
      btn.textContent = mappingSends.length ? 'Mapping to source…' : 'Attach Changes (' + totalPendingChanges() + ')';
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
    if (paths && paths.widths && !extensions.widths) {
      loadExtension('widths').then(updateAttachButton, function() {});
    }
    if (paths && paths.source && !extensions.source) {
      loadExtension('source').then(updateAttachButton, updateAttachButton);
    }
    notifyInspectState();
    announceUndoOwner(true);

    if (element) {
      state.selection = [element];
      state.ledgers = [];
      var l0 = getLedger(element, true);
      l0.selector = getUtils().generateSelector(element);
      l0.xpath = generateXPath(element);
      l0.beforeScreenshotId = captureElementScreenshot(element);
      syncPrimaryLedger();
      showPanel(element, state.selector);
      dispatchPaletteShow(element);
    } else {
      state.selection = [];
      state.ledgers = [];
      syncPrimaryLedger();
      startSelection(function(el, selector, xpath, screenshotId) {
        state.selection = [el];
        state.ledgers = [];
        var l1 = getLedger(el, true);
        l1.selector = selector;
        l1.xpath = xpath;
        l1.beforeScreenshotId = screenshotId;
        syncPrimaryLedger();
        showPanel(el, selector);
        dispatchPaletteShow(el);
      });
    }
  }

  // Inspect mode pairs the full panel with the inline quick-style palette
  // (palette.js — the p/bg/op/disp bar). They sync via 'devtool:design-state'
  // (see the design-state listener above). Design mode does NOT drive the
  // palette; only Inspect does, via this dispatch.
  function dispatchPaletteShow(element) {
    if (!element) return;
    try {
      document.dispatchEvent(new CustomEvent('devtool:palette-show', {
        detail: { element: element, selection: activeSelection(), source: 'style-editor' }
      }));
    } catch (e) {
      // CustomEvent constructor unsupported in some legacy IE — degrade silently.
    }
    // The palette is placed now: the layout grip picks a corner clear of it.
    scheduleOutlineUpdate();
  }

  // Close the style editor and clean up
  function close() {
    if (!state.isOpen) return;
    clearRuleLosingBanner();
    if (state.frameSession && state.frameSession.active) {
      endMainFrameSession({ closeResponsive: true });
    }
    attachPending();
    if (extensions.keyframes) extensions.keyframes.dispose();
    layersOpen = false;
    restoreMoves();
    var hadSelection = !!state.selectedElement;
    state.isOpen = false;
    notifyInspectState();
    state.selectedElement = null;
    state.selection = [];
    state.ledgers = [];
    state.editTarget = null;
    state.ruleEdits = [];
    stopRuleEditRevalidation();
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
    applyForcedState();
    clearSelectionOutlines();
    announceUndoOwner(false);

    // Notify the mini palette so it can hide in sync. Only dispatch when
    // we actually had a selection — close() can also fire from a no-op
    // toggle path, and a stray deselect would race the palette listener.
    if (hadSelection) {
      dispatchDesignStateDeselect();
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
      changesCount: totalPendingChanges()
    };
  }

  function truncateGroupText(text) {
    var s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // Cut to 40 code points, marked with ellipsis.
    var chars = Array.from ? Array.from(s) : s.split('');
    if (chars.length <= 40) return s;
    return chars.slice(0, 40).join('') + '\u2026';
  }

  function describeElementForGroup(element, selector) {
    if (!element || !element.tagName) {
      return { selector: selector || '', tag: '', id: '', classes: [], text: '' };
    }
    var cls = Array.prototype.slice.call(element.classList || []).filter(function(c) {
      return c && c.indexOf('__devtool') !== 0;
    });
    return {
      selector: selector || safeGenerateSelector(element),
      tag: element.tagName.toLowerCase(),
      id: element.id || '',
      classes: cls,
      text: truncateGroupText(element.textContent || '')
    };
  }

  function sourceRuleKey(src) {
    if (!src) return '';
    if (src.selector) {
      return [
        src.selector, src.value || '',
        src.nestedIn || '',
        src.sheet || '',
        src.media || '',
        src.layer || '',
        src.supports || '',
        src.container || '',
        src.via || '',
        src.important ? '1' : '0',
        src.base ? '1' : '0'
      ].join('\x1f');
    }
    if (src.unreadable) return 'unreadable:' + src.unreadable;
    if (src.none) return 'none';
    return '';
  }

  function changeGroupKey(ch) {
    var normOrig = normaliseCssValue(ch.property, ch.original);
    var normCur = normaliseCssValue(ch.property, ch.current);
    var layersKey = '';
    if (ch.layersOff && ch.layersOff.length) {
      var lp = [];
      for (var i = 0; i < ch.layersOff.length; i++) {
        lp.push((ch.layersOff[i].id || '') + ':' + (ch.layersOff[i].css || '') + ':' + (ch.layersOff[i].index || 0));
      }
      layersKey = lp.join(',');
    }
    return [
      ch.property || '',
      ch.scope || 'inline',
      normOrig,
      normCur,
      sourceRuleKey(ch.source), JSON.stringify(ch.sourceMap),
      ch.resize || '',
      ch.kind || '',
      ch.fixedNote || '',
      JSON.stringify(ch.token || ''),
      ch.fontNote || '',
      ch.tracksNote || '',
      ch.threeDNote || '',
      ch.overriddenAt || '', ch.hiddenBase || '', ch.rendered || '', ch.renderedAt || '', ch.box || '',
      ch.seenAt ? String(ch.seenAt) : '',
      ch.overridesRuleEdit || '',
      ch.overridesRuleSelector || '',
      layersKey
    ].join('\x1e');
  }

  // buildGroupedAttachments groups identical per-element changes (compared after
  // CSSOM normalisation) across all ledgers into minimal style-edit blocks.
  function buildGroupedAttachments(forcedGone) {
    annotateWidths();
    var ledgers = allLedgersWithChanges();
    var narrows = narrowOnlyWithChanges();
    if (ledgers.length === 0 && narrows.length === 0) return [];

    // 1. Group identical changes across elements.
    var changeGroups = [];
    var groupByKey = {};
    for (var li = 0; li < ledgers.length; li++) {
      var ledger = ledgers[li];
      var changes = ledger.changes.concat(ledger.requests);
      for (var ci = 0; ci < changes.length; ci++) {
        var ch = changes[ci];
        if (extensions['grid-place'] && ch.tracksNote && /^grid-(area|column|row)$/.test(ch.property)) {
          extensions['grid-place'].updateNote(ledger.element, ch);
        }
        if (extensions.transform3d) {
          var note = extensions.transform3d.note(ledger.element, ch, getLedger);
          if (note) ch.threeDNote = note;
          else delete ch.threeDNote;
        }
        // Repeated moves can have identical endpoints with a different
        // intervening move. Keep every drop in the attachment.
        var key = ch.kind === 'move' ? 'move:' + li + ':' + ci : changeGroupKey(ch);
        // Unresolved mappings may differ even for identical computed values.
        if (ch.sourceMap && ch.sourceMap.reason === loadingReason) key += ':' + li;
        var grp = groupByKey[key];
        if (!grp) {
          grp = { key: key, change: ch, ledgers: [] };
          groupByKey[key] = grp;
          changeGroups.push(grp);
        }
        if (grp.ledgers.indexOf(ledger) === -1) {
          grp.ledgers.push(ledger);
        }
      }
    }

    // 2. Merge change groups that share the exact same ordered element list
    //    into one style-edit block (preserving change order).
    var blocks = [];
    for (var gi = 0; gi < changeGroups.length; gi++) {
      var cg = changeGroups[gi];
      var merged = null;
      for (var bi = 0; bi < blocks.length; bi++) {
        var blk = blocks[bi];
        if (blk.ledgers.length !== cg.ledgers.length) continue;
        var same = true;
        for (var k = 0; k < blk.ledgers.length; k++) {
          if (blk.ledgers[k] !== cg.ledgers[k]) { same = false; break; }
        }
        if (same) { merged = blk; break; }
      }
      if (merged) {
        merged.changes.push(cg.change);
      } else {
        blocks.push({ ledgers: cg.ledgers.slice(), changes: [cg.change] });
      }
    }

    var selectedCount = state.selection.length > 0 ? state.selection.length : (state.selectedElement ? 1 : 0);
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var cCount = b.changes.length;
      if (b.ledgers.length === 1) {
        var single = b.ledgers[0];
        var isGone = forcedGone === true || !!single.elementGone || (single.element && !single.element.isConnected);
        var afterScreenshotId = isGone ? null : captureElementScreenshot(single.element);
        var selLabel = single.selector || 'element';
        var singleElDesc = (isGone && single.goneElementDesc) ? single.goneElementDesc : elementContext(single.element);
        out.push({
          label: selLabel + ': ' + cCount + ' change' + (cCount !== 1 ? 's' : ''),
          summary: selLabel + ': ' + cCount + ' style change' + (cCount !== 1 ? 's' : ''),
          selector: single.selector,
          element: singleElDesc,
          reactProps: isGone ? undefined : reactContext(single.element),
          changes: b.changes.slice(),
          elementGone: isGone ? true : undefined,
          screenshots: { before: single.beforeScreenshotId, after: afterScreenshotId }
        });
      } else {
        var elDescs = [];
        var anyGone = forcedGone === true;
        for (var ei = 0; ei < b.ledgers.length; ei++) {
          var lg = b.ledgers[ei];
          var lgGone = !!lg.elementGone || (lg.element && !lg.element.isConnected);
          if (lgGone) anyGone = true;
          elDescs.push((lgGone && lg.goneElementDesc) ? lg.goneElementDesc : describeElementForGroup(lg.element, lg.selector));
        }
        var groupSel = (b.ledgers[0].selector || displayName(b.ledgers[0].element, '')) +
          ' (+' + (b.ledgers.length - 1) + ' more)';
        out.push({
          label: b.ledgers.length + ' elements: ' + cCount + ' change' + (cCount !== 1 ? 's' : ''),
          summary: b.ledgers.length + ' elements: ' + cCount + ' style change' + (cCount !== 1 ? 's' : ''),
          selector: groupSel,
          elements: elDescs,
          selection: { selected: Math.max(selectedCount, b.ledgers.length) },
          changes: b.changes.slice(),
          elementGone: anyGone ? true : undefined
        });
      }
    }
    for (var ni = 0; ni < narrows.length; ni++) {
      var ne = narrows[ni];
      var ncCount = ne.changes.length;
      var nSel = ne.selector || ne.xpath || 'element';
      var nFp = ne.fingerprint || { tag: '', id: '', classes: [] };
      out.push({
        label: nSel + ': ' + ncCount + ' change' + (ncCount !== 1 ? 's' : ''),
        summary: nSel + ': ' + ncCount + ' style change' + (ncCount !== 1 ? 's' : ''),
        selector: nSel,
        element: {
          tag: nFp.tag || '',
          id: nFp.id || '',
          classes: (nFp.classes || []).slice(),
          text: ne.text || ''
        },
        changes: ne.changes.slice(),
        narrowOnly: true,
        screenshots: { before: null, after: null }
      });
    }
    return out;
  }

  // buildRuleEditAttachments runs the Attach-time toggle check on each pending
  // rule edit and groups pending edits on the same CSSRule object (===) into
  // one style-rule-edit attachment each.
  function buildRuleEditAttachments(runToggleAtAttach) {
    var pending = pendingRuleEdits();
    if (pending.length === 0) return { attachments: [], includedRuleEdits: [] };
    var groups = [];
    var included = [];

    for (var i = 0; i < pending.length; i++) {
      var re = pending[i];
      var effectiveSnaps = re.memberSnapshots || [];
      if (runToggleAtAttach && re.targeted) {
        var matches = queryPageElements(re.resolvedSelector);
        if (matches.length) {
          var checked = checkRuleInScope(re.scope, re.rule, re.property, re.current, re.priority, matches, []);
          re.losingMembers = checked.losing;
          effectiveSnaps = checked.effective.map(function(el) { return { element: el, selector: safeGenerateSelector(el) }; });
        }
      } else if (runToggleAtAttach) {
        var liveMembers = [];
        var keepSet = [];
        for (var mi = 0; mi < effectiveSnaps.length; mi++) {
          var mel = effectiveSnaps[mi].element;
          if (mel && mel.isConnected) {
            liveMembers.push(mel);
            var mLedger = getLedger(mel, false);
            if (mLedger && mLedger.changes) {
              for (var mc = 0; mc < mLedger.changes.length; mc++) {
                if (mLedger.changes[mc].property === re.property && mLedger.changes[mc].overridesRuleEdit === re.id) {
                  keepSet.push(mel);
                  break;
                }
              }
            }
          }
        }
        if (liveMembers.length > 0) {
          var tRes = checkRuleInScope(re.scope, re.rule, re.property, re.current, re.priority, liveMembers, keepSet);
          if (tRes.losing.length > 0) {
            showRuleLosingBanner(re.property, re.current, tRes.losing, liveMembers.length);
            var nextSnaps = [];
            for (var si = 0; si < effectiveSnaps.length; si++) {
              if (tRes.effective.indexOf(effectiveSnaps[si].element) !== -1) {
                nextSnaps.push(effectiveSnaps[si]);
              }
            }
            effectiveSnaps = nextSnaps;
            re.effectiveMembers = tRes.effective.slice();
            re.losingMembers = tRes.losing.slice();
            re.memberSnapshots = nextSnaps;
          }
          if (tRes.effective.length === 0) continue;
        }
      }

      var grp = null;
      for (var gi = 0; gi < groups.length; gi++) {
        if (groups[gi].rule === re.rule && groups[gi].scope === re.scope) { grp = groups[gi]; break; }
      }
      if (!grp) {
        var allMatched = queryPageElements(re.resolvedSelector || re.selector);
        grp = {
          rule: re.rule,
          scope: re.scope,
          selector: re.selector,
          source: re.source,
          matches: allMatched.length || re.matches || effectiveSnaps.length,
          newRule: re.kind === 'new-rule',
          evidence: re.evidence,
          memberSnaps: [],
          memberEls: [],
          changes: []
        };
        groups.push(grp);
      }
      describeLosses(re);
      if (grp.newRule) {
        effectiveSnaps = queryPageElements(re.resolvedSelector).slice(0, 20).map(function(el) {
          return { element: el, selector: safeGenerateSelector(el) };
        });
      }
      grp.unreadable = Math.max(grp.unreadable || 0, re.unreadable || 0);
      for (var ms = 0; ms < effectiveSnaps.length; ms++) {
        if (grp.memberEls.indexOf(effectiveSnaps[ms].element) === -1) {
          grp.memberEls.push(effectiveSnaps[ms].element);
          grp.memberSnaps.push(effectiveSnaps[ms].desc || describeElementForGroup(effectiveSnaps[ms].element, effectiveSnaps[ms].selector));
        }
      }
      var tokEl = grp.memberEls.length > 0 && grp.memberEls[0] && grp.memberEls[0].isConnected ? grp.memberEls[0] : null;
      grp.changes.push({
        property: re.property,
        scope: re.scope,
        original: re.original,
        current: re.current,
        token: tokEl ? tokenFor(tokEl, re.current, re.property) : '',
        fontNote: re.fontNote, tracksNote: re.tracksNote, layersOff: re.layersOff, threeDNote: re.threeDNote,
        overriddenBy: re.overrides.slice(0, 20), overriddenCount: re.overrides.length,
        hiddenBase: re.hiddenBase, widths: re.widths, overriddenAt: re.overriddenAt, seenAt: re.seenAt,
        source: re.source, sourceMap: re.sourceMap
      });
      included.push(re);
    }

    var atts = [], placements = [];
    for (var ai = 0; ai < groups.length; ai++) {
      var g = groups[ai];
      var cc = g.changes.length;
      var block = {
        type: g.newRule ? 'style-new-rule' : 'style-rule-edit',
        scope: g.scope,
        label: ruleLabel(g) + ': ' + cc + ' rule change' + (cc !== 1 ? 's' : ''),
        summary: ruleLabel(g) + ' (styles ' + g.matches + ' element' + (g.matches === 1 ? '' : 's') + ')',
        selector: g.selector,
        source: g.source,
        matches: g.matches,
        unreadable: g.unreadable,
        members: g.memberSnaps
      };
      if (g.newRule) {
        delete block.source;
        block.declarations = g.changes.map(function(ch) {
          var declaration = { property: ch.property, current: ch.current, scope: ch.scope };
          ['overriddenBy', 'overriddenCount', 'widths', 'seenAt', 'token', 'fontNote', 'tracksNote', 'layersOff', 'threeDNote'].forEach(function(key) {
            if (ch[key]) declaration[key] = ch[key];
          });
          return declaration;
        });
        block.placement = placementText(g.evidence, g.changes[0].sourceMap);
        // The mapper may still be loading when the queue is drained.
        if (g.evidence) placements.push({ block: block, evidence: g.evidence, map: g.changes[0].sourceMap });
      } else block.changes = g.changes;
      atts.push(block);
    }
    return { attachments: atts, includedRuleEdits: included, placements: placements };
  }

  // Build and return a style-edit (or style-rule-edit) attachment from current changes
  function attachChanges() {
    excludeStaleMoves();
    if (totalPendingChanges() === 0) {
      return null;
    }

    if (pendingKeyframes().length) return extensions.keyframes.block(pendingKeyframes()[0]);
    var blocks = buildGroupedAttachments(false);
    if (blocks.length === 0) {
      var rRes = buildRuleEditAttachments(false);
      if (rRes.attachments.length > 0) return rRes.attachments[0];
      return null;
    }
    if (blocks.length === 1) {
      var first = blocks[0];
      return {
        type: 'style-edit',
        selector: first.selector,
        element: first.element,
        elements: first.elements,
        selection: first.selection,
        changes: first.changes,
        narrowOnly: first.narrowOnly,
        screenshots: first.screenshots || { before: state.beforeScreenshotId, after: null }
      };
    }
    return {
      type: 'style-edit',
      selector: state.selector,
      changes: state.changes.slice(),
      screenshots: { before: state.beforeScreenshotId, after: null }
    };
  }

  // Capture an "after" screenshot and add style-edit attachment(s) to the indicator
  function attachStyleEdits(gone) {
    if (state.frameClient && state.frameClient.active) {
      sendFrameBarrier('attach');
      return;
    }
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    excludeStaleMoves();
    // Revalidate pending rule edits at Attach; any invalidated rule converts
    // immediately to per-element changes and is included below.
    if (hasUnattachedRuleEdits()) {
      revalidateRuleEdits('attach');
    }
    var pendingLedgers = allLedgersWithChanges();
    var pendingNarrows = narrowOnlyWithChanges();
    var pendingRules = pendingRuleEdits();
    if (pendingLedgers.length === 0 && pendingNarrows.length === 0 && pendingRules.length === 0 && !pendingKeyframes().length) return;

    var totalChanges = totalPendingChanges();
    var indicator = window.__devtool_indicator;
    if (!indicator || !indicator.addAttachment) {
      // Nowhere to attach to: say so rather than drop the changes.
      console.error('[StyleEditor] agnt\'s message panel is not loaded; ' + totalChanges + ' change(s) were not attached');
      return;
    }

    // Snapshot and drain synchronously, including when close() discards
    // the editor state or a frame immediately sends another operation.
    var wait = mapPendingSources(true);
    var blocks = buildGroupedAttachments(gone);
    var ruleRes = buildRuleEditAttachments(true);
    pendingKeyframes().forEach(function(record) {
      var block = extensions.keyframes.block(record);
      ruleRes.attachments.push(block);
      state.history.forEach(function(entry) {
        if (entry.keyframes && entry.keyframes.record === record && !entry.attached) {
          entry.keyframes.attached = true;
          entry.attached = true;
          entry.sent = [{ element: record.el, selector: block.selector, change: {
            property: '@keyframes ' + block.name, original: record.original, current: block.css,
            forkName: block.forkName, name: block.name
          } }];
        }
      });
      record.attach();
    });
    var attachedRuleIds = {};
    for (var ari = 0; ari < ruleRes.includedRuleEdits.length; ari++) {
      ruleRes.includedRuleEdits[ari].attached = true;
      attachedRuleIds[ruleRes.includedRuleEdits[ari].id] = true;
    }
    // After Attach, revalidation stops for attached rule edits.
    if (!hasUnattachedRuleEdits()) stopRuleEditRevalidation();

    // Undoing one of these later changes the page but not the attachment.
    // That covers multi-element steps, queued resizes and moves, state and
    // width edits, rule edits, and token edits.
    var attachedEls = [];
    for (var li = 0; li < pendingLedgers.length; li++) {
      attachedEls.push(pendingLedgers[li].element);
    }
    var attachedNarrowKeys = {};
    for (var ani = 0; ani < pendingNarrows.length; ani++) {
      attachedNarrowKeys[pendingNarrows[ani].key] = true;
    }
    for (var hi = 0; hi < state.history.length; hi++) {
      var he = state.history[hi];
      if (he.attached || he.stale) continue;
      if (he.isRuleEdit && (attachedRuleIds[he.ruleEditId] || (he.subs && he.subs.some(function(s) { return s.type === 'convert'; })))) {
        he.attached = true;
      } else if (he.narrowOnly && attachedNarrowKeys[he.narrowKey]) {
        he.attached = true;
      } else if (he.variable) {
        he.attached = true;
      } else if (he.multi && he.subs) {
        for (var si = 0; si < he.subs.length; si++) {
          if (attachedEls.indexOf(he.subs[si].elementRef) !== -1) {
            he.attached = true;
            break;
          }
        }
      } else if (attachedEls.indexOf(he.element) !== -1 && (!he.resize || he.queued)) {
        he.attached = true;
      }
      if (he.attached) he.sent = he.requests || attachedChangesFor(he);
    }

    // Attached changes are the AI's now: clear all ledgers so a second attach
    // sends only what changed since and never the same change twice.
    for (var cl = 0; cl < state.ledgers.length; cl++) {
      state.ledgers[cl].changes = [];
      state.ledgers[cl].requests = [];
      state.ledgers[cl].originalValues = {};
      delete state.ledgers[cl].elementGone;
      delete state.ledgers[cl].goneElementDesc;
    }
    for (var nck in state.narrowOnly) {
      if (Object.prototype.hasOwnProperty.call(state.narrowOnly, nck) && state.narrowOnly[nck]) {
        state.narrowOnly[nck].changes = [];
        state.narrowOnly[nck].originalValues = {};
      }
    }
    syncPrimaryLedger();
    function send() {
      if (wait) {
        var index = mappingSends.indexOf(send);
        if (index < 0) return;
        mappingSends.splice(index, 1);
        wait.stop();
      }
      blocks.forEach(function(block) { indicator.addAttachment('style-edit', block); });
      (ruleRes.placements || []).forEach(function(p) { p.block.placement = placementText(p.evidence, p.map); });
      ruleRes.attachments.forEach(function(block) { indicator.addAttachment(block.type, block); });
      updateAttachButton();
      var btn = state.panel && state.panel.querySelector('#__devtool-style-attach-btn');
      if (btn && !mappingSends.length && !totalPendingChanges()) {
        btn.textContent = 'Attached ' + totalChanges + ' ✓';
        setTimeout(updateAttachButton, 1600);
      }
    }
    if (!wait) return send();
    mappingSends.push(send);
    updateAttachButton();
    return wait.ready.then(send);
  }

  // reactContext: the React component that renders the element and its
  // source location when React's dev build exposes it, for the AI to open
  // the component instead of searching ({component, source} or undefined).
  function reactContext(element) {
    var info = null;
    try { info = detectReactComponent(element); } catch (e) { info = null; }
    if (!info || !info.componentName) return undefined;
    var src = '';
    if (info.source && info.source.fileName) {
      src = info.source.fileName + (info.source.lineNumber ? ':' + info.source.lineNumber : '');
    }
    return { component: info.componentName, source: src };
  }

  // attachPending: changes not attached when the editor moves to another
  // element or closes go into the message panel rather than vanish (the
  // page would still show them, with nothing on its way to the AI).
  // An element that left the page (a client-side navigation re-rendered
  // it) still has its changes attached: the user
  // made them, and the page alone no longer shows them. The attachment says
  // the element is gone, and a toast says what happened.
  function attachPending() {
    var pendingLedgers = allLedgersWithChanges();
    var pendingNarrows = narrowOnlyWithChanges();
    var pendingRules = pendingRuleEdits();
    if (pendingLedgers.length === 0 && pendingNarrows.length === 0 && pendingRules.length === 0 && !pendingKeyframes().length) return;
    var goneCount = 0;
    var n = totalPendingChanges();
    for (var i = 0; i < pendingLedgers.length; i++) {
      if (pendingLedgers[i].element && !pendingLedgers[i].element.isConnected) goneCount++;
    }
    var gone = goneCount > 0;
    // No toast for a connected element: it would cover the page being
    // edited. The Attach button reads "Attached N" and the message panel
    // shows the attachment.
    attachStyleEdits(gone);
    if (gone) {
      var toast = window.__devtool_toast;
      var msg = n + ' change' + (n === 1 ? '' : 's') + ' to ' + (state.selector || 'the element') +
        ' were attached, though the element has left the page. Check the attachment before you send it.';
      if (toast && typeof toast.show === 'function') toast.show({ type: 'warning', title: 'Element left the page', message: msg });
      else console.warn('[StyleEditor] ' + msg);
    }
  }

  // Changes not yet attached would vanish with the page. Before it unloads
  // (a reload, a navigation, closing the tab) they go into the message
  // panel; when the panel itself unloads with the page (no agnt shell
  // around it), the browser is asked to confirm leaving.
  window.addEventListener('beforeunload', function(e) {
    if (totalPendingChanges() === 0 && !mappingSends.length) return;
    try {
      attachPending();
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

  // Return a copy of the changes array for element (or primary when omitted).
  function getChanges(element) {
    if (element) {
      var ledger = getLedger(element, false);
      return ledger ? ledger.changes.concat(ledger.requests) : [];
    }
    return state.selectedElement ? getChanges(state.selectedElement) : state.changes.slice();
  }

  // Find the React fiber key on an element.
  // React attaches internal data using a property like
  // __reactFiber$xxxx (React 18+) or __reactInternalInstance$xxxx (React 16-17).
  // Returns the key string or null.
  function findFiberKey(el) {
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0 ||
          keys[i].indexOf('__reactInternalInstance$') === 0) {
        return keys[i];
      }
    }
    return null;
  }

  // Unwrap React.memo / React.forwardRef wrappers to get the actual component type.
  // These wrappers nest the real component under .type or .render.
  function unwrapType(fiberType) {
    if (!fiberType) return fiberType;
    // React.memo wraps in { $$typeof: Symbol(react.memo), type: inner }
    if (fiberType.$$typeof && fiberType.type) return unwrapType(fiberType.type);
    // React.forwardRef wraps in { $$typeof: Symbol(react.forward_ref), render: fn }
    if (fiberType.$$typeof && fiberType.render) return fiberType.render;
    return fiberType;
  }

  // Extract a human-readable component name from a fiber node.
  function getComponentName(fiber) {
    if (!fiber || !fiber.type) return null;
    var t = unwrapType(fiber.type);
    if (typeof t === 'string') return null; // native DOM element like 'div'
    if (typeof t === 'function') return t.displayName || t.name || null;
    if (typeof t === 'object' && t !== null) return t.displayName || t.name || null;
    return null;
  }

  // Detect the React component associated with a DOM element.
  // Walks up the DOM tree to find the nearest fiber, then walks up the fiber
  // tree to find the nearest component boundary (non-host fiber).
  // Returns null if no React detected, or {componentName, props, source, hasState}.
  function detectReactComponent(element) {
    if (!element || !element.nodeType) return null;

    // Walk up DOM to find an element that has a fiber key
    var fiberKey = null;
    var el = element;
    while (el && el.nodeType === 1) {
      fiberKey = findFiberKey(el);
      if (fiberKey) break;
      el = el.parentElement;
    }
    if (!fiberKey) return null;

    // Get the fiber node from the DOM element
    var fiber = el[fiberKey];
    if (!fiber) return null;

    // Walk up the fiber tree to find the nearest component boundary.
    // Host fibers (tag 5 = HostComponent, tag 6 = HostText) represent DOM nodes;
    // we want the first ancestor whose type is a function or object (a React component).
    var current = fiber;
    while (current) {
      var name = getComponentName(current);
      if (name) {
        var source = null;
        if (current._debugSource) {
          source = {
            fileName: current._debugSource.fileName || null,
            lineNumber: current._debugSource.lineNumber || null
          };
        }
        return {
          componentName: name,
          props: current.memoizedProps || {},
          source: source,
          hasState: current.memoizedState !== null && current.memoizedState !== undefined
        };
      }
      current = current.return;
    }

    return null;
  }

  // =========================================================================
  // §4 "Show at this width" — Main-owned queue over a private MessageChannel
  // =========================================================================

  var FRAME_MIN_WIDTH = 320;
  var FRAME_MAX_WIDTH = 1920;
  var FRAME_RESEND_DELAYS = [1000, 2000, 4000];
  var FRAME_PAUSE_AFTER_LAST_MS = 1000;
  var FRAME_SESSION_END_AFTER_PAUSE_MS = 30000;
  var FRAME_WATCHDOG_MS = 10000;
  var FRAME_VERIFY_REFUSAL = 'This condition is not true at any width agnt can set (orientation: portrait?); edit it at the page\'s own width';
  var FRAME_PAUSED_MSG = 'Connection to the page lost: edits paused';
  var FRAME_OTHER_EL_UNDO_MSG = 'The last change is on another element; undo it in the main window';
  var FRAME_STOPPED_MSG = 'Inspect stopped in the frame; your edits are kept';
  var FRAME_FINGERPRINT_MISMATCH_MSG = 'Element fingerprint does not match in the frame; cannot edit it here';

  var ruleEditMatcherOverride = null;
  var frameNavHookInstalled = false;
  var frameWindowMsgListenerInstalled = false;

  // §1: returns true if any unattached rule edit's selector matches element
  // (whether or not element is selected). A test hook override is kept for
  // isolated frame-sync tests.
  function hasUnattachedRuleEditMatching(element) {
    if (typeof ruleEditMatcherOverride === 'function') {
      return !!ruleEditMatcherOverride(element);
    }
    if (!element || element.nodeType !== 1) return false;
    for (var i = 0; i < state.ruleEdits.length; i++) {
      var re = state.ruleEdits[i];
      if (!re || re.attached || re.converted) continue;
      var sel = re.resolvedSelector || re.selector;
      if (sel && matchesSelectorSafe(element, sel)) return true;
    }
    return false;
  }

  function nextFrameEpoch() {
    var rnd = Math.floor(Math.random() * 1e9).toString(36);
    var rnd2 = Math.floor(Math.random() * 1e9).toString(36);
    return 'ep-' + Date.now().toString(36) + '-' + rnd + '-' + rnd2;
  }

  function clampFrameWidth(w) {
    var n = Math.round(Number(w));
    if (isNaN(n)) n = 768;
    if (n < FRAME_MIN_WIDTH) n = FRAME_MIN_WIDTH;
    if (n > FRAME_MAX_WIDTH) n = FRAME_MAX_WIDTH;
    return n;
  }

  function rootFontSizePx() {
    try {
      var fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
      if (fs > 0 && !isNaN(fs)) return fs;
    } catch (e) { /* default */ }
    return 16;
  }

  function mediaLengthToPx(numStr, unit) {
    var n = parseFloat(numStr);
    if (isNaN(n)) return 0;
    if (unit === 'rem' || unit === 'em') return n * rootFontSizePx();
    return n;
  }

  function mediaConditionFromScope(scope, scopeLabel) {
    if (scopeLabel && scopeLabel.indexOf('@media ') === 0) {
      return scopeCondition(scopeLabel).slice(7).trim();
    }
    if (scope && scope.indexOf('mq:') === 0) {
      return scopeCondition(scope).slice(3).trim();
    }
    var m = /^(max|min):([\d.]+)$/.exec(scope || '');
    if (m) return '(' + m[1] + '-width: ' + m[2] + 'px)';
    if (scope === 'max') return '(max-width: ' + (state.scopeWidth - 1) + 'px)';
    if (scope === 'min') return '(min-width: ' + state.scopeWidth + 'px)';
    return '';
  }

  // widthCandidatesForCondition computes [firstGuess, otherSide, midpoint]
  // per §4 "Choosing the width".
  function widthCandidatesForCondition(condition, currentWidth) {
    var cond = String(condition || '');
    var cur = typeof currentWidth === 'number' && !isNaN(currentWidth) ? currentWidth : (window.innerWidth || 1024);
    var lower = null;
    var upper = null;
    var m;

    // Classic (min-width: X) / (max-width: X)
    var reClassic = /\(\s*(min|max)-width\s*:\s*([\d.]+)(px|rem|em)\s*\)/gi;
    while ((m = reClassic.exec(cond))) {
      var px = mediaLengthToPx(m[2], m[3].toLowerCase());
      if (m[1].toLowerCase() === 'min') {
        if (lower === null || px > lower) lower = px;
      } else {
        if (upper === null || px < upper) upper = px;
      }
    }

    // Two-sided range: (600px <= width <= 900px) or (900px >= width >= 600px)
    var reTwo = /\(\s*([\d.]+)(px|rem|em)\s*(<=|<|>=|>)\s*width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\s*\)/gi;
    while ((m = reTwo.exec(cond))) {
      var leftPx = mediaLengthToPx(m[1], m[2].toLowerCase());
      var op1 = m[3];
      var op2 = m[4];
      var rightPx = mediaLengthToPx(m[5], m[6].toLowerCase());
      if (op1 === '<=' || op1 === '<') {
        var loVal = op1 === '<' ? leftPx + 1 : leftPx;
        if (lower === null || loVal > lower) lower = loVal;
      } else {
        var hiVal1 = op1 === '>' ? leftPx - 1 : leftPx;
        if (upper === null || hiVal1 < upper) upper = hiVal1;
      }
      if (op2 === '<=' || op2 === '<') {
        var hiVal2 = op2 === '<' ? rightPx - 1 : rightPx;
        if (upper === null || hiVal2 < upper) upper = hiVal2;
      } else {
        var loVal2 = op2 === '>' ? rightPx + 1 : rightPx;
        if (lower === null || loVal2 > lower) lower = loVal2;
      }
    }

    // Single-sided range: (width <= X) / (width < X) / (width >= X) / (width > X)
    var reRange = /\(\s*width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\s*\)/gi;
    while ((m = reRange.exec(cond))) {
      var rpx = mediaLengthToPx(m[2], m[3].toLowerCase());
      var op = m[1];
      if (op === '<=') {
        if (upper === null || rpx < upper) upper = rpx;
      } else if (op === '<') {
        if (upper === null || (rpx - 1) < upper) upper = rpx - 1;
      } else if (op === '>=') {
        if (lower === null || rpx > lower) lower = rpx;
      } else if (op === '>') {
        if (lower === null || (rpx + 1) > lower) lower = rpx + 1;
      }
    }

    var range = extensions.widths && extensions.widths.parse(cond);
    if (range) {
      lower = range.lo || null;
      upper = range.hi === Infinity ? null : range.hi;
    }
    var raw = [];
    function pushUnique(w) {
      var cw = clampFrameWidth(w);
      if (raw.indexOf(cw) === -1) raw.push(cw);
    }

    if (lower !== null && upper !== null) {
      var loEdge = clampFrameWidth(Math.round(lower));
      var hiEdge = clampFrameWidth(Math.round(upper) - 1);
      if (hiEdge < loEdge) hiEdge = clampFrameWidth(Math.round(upper));
      var mid = clampFrameWidth(Math.round((loEdge + hiEdge) / 2));
      if (Math.abs(cur - loEdge) <= Math.abs(cur - hiEdge)) {
        pushUnique(loEdge);
        pushUnique(hiEdge);
      } else {
        pushUnique(hiEdge);
        pushUnique(loEdge);
      }
      pushUnique(mid);
    } else if (upper !== null) {
      // max-width: X -> first guess X - 1, then other side of edge, then midpoint
      pushUnique(Math.round(upper) - 1);
      pushUnique(Math.round(upper) + 1);
      pushUnique(Math.round((FRAME_MIN_WIDTH + upper) / 2));
    } else if (lower !== null) {
      // min-width: X -> first guess X, then other side of edge, then midpoint
      pushUnique(Math.round(lower));
      pushUnique(Math.round(lower) - 1);
      pushUnique(Math.round((lower + FRAME_MAX_WIDTH) / 2));
    } else {
      pushUnique(cur);
      pushUnique(375);
      pushUnique(768);
      pushUnique(1024);
    }
    return raw;
  }

  // verifyConditionInWindow tries candidates in order inside targetWin using matchMedia.
  function verifyConditionInWindow(condition, targetWin, candidates, setWidthFn) {
    var list = candidates && candidates.length ? candidates : widthCandidatesForCondition(condition);
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (typeof setWidthFn === 'function') {
        try { setWidthFn(w); } catch (e) { /* ignore */ }
      }
      var matched = false;
      try {
        if (targetWin && typeof targetWin.matchMedia === 'function') {
          var mq = targetWin.matchMedia(condition);
          matched = !!(mq && mq.matches);
        }
      } catch (e2) {
        matched = false;
      }
      if (matched) {
        return { ok: true, width: w, condition: condition };
      }
    }
    return { ok: false, reason: FRAME_VERIFY_REFUSAL, condition: condition };
  }

  // Element fingerprint: tag, id, sorted classes (excluding __devtool*), data-testid.
  function makeElementFingerprint(el) {
    if (!el || el.nodeType !== 1) return { tag: '', id: '', classes: [], testid: '' };
    var cls = Array.prototype.slice.call(el.classList || []).filter(function(c) {
      return c && c.indexOf('__devtool') !== 0;
    }).sort();
    return {
      tag: el.tagName ? el.tagName.toLowerCase() : '',
      id: el.id || '',
      classes: cls,
      testid: el.getAttribute ? (el.getAttribute('data-testid') || '') : ''
    };
  }

  function fingerprintKey(fp) {
    if (!fp) return '';
    var cls = (fp.classes || []).slice().sort().join('.');
    return (fp.tag || '') + '#' + (fp.id || '') + '.' + cls + '@' + (fp.testid || '');
  }

  function fingerprintMatches(el, fp) {
    if (!el || el.nodeType !== 1 || !fp) return false;
    var actual = makeElementFingerprint(el);
    if (actual.tag !== (fp.tag || '')) return false;
    if (actual.id !== (fp.id || '')) return false;
    if (actual.testid !== (fp.testid || '')) return false;
    var expectedCls = (fp.classes || []).slice().sort();
    if (actual.classes.length !== expectedCls.length) return false;
    for (var i = 0; i < actual.classes.length; i++) {
      if (actual.classes[i] !== expectedCls[i]) return false;
    }
    return true;
  }

  function serializeElementRef(el) {
    if (!el || el.nodeType !== 1) return null;
    var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      xpath: generateXPath(el),
      fingerprint: makeElementFingerprint(el),
      selector: safeGenerateSelector(el),
      text: text.length > 80 ? text.slice(0, 77) + '...' : text
    };
  }

  function elementRefKey(ref) {
    if (!ref) return '';
    return (ref.xpath || '') + '|' + fingerprintKey(ref.fingerprint);
  }

  function evaluateXPathInDoc(xpath, doc) {
    if (!xpath || !doc) return null;
    var idMatch = /^\/\/\*\[@id="([^"]+)"\]$/.exec(xpath);
    if (idMatch) {
      return doc.getElementById(idMatch[1]);
    }
    try {
      if (typeof doc.evaluate === 'function') {
        var r = doc.evaluate(xpath, doc, null, 9 /* FIRST_ORDERED_NODE_TYPE */, null);
        if (r && r.singleNodeValue && r.singleNodeValue.nodeType === 1) {
          return r.singleNodeValue;
        }
      }
    } catch (e) { /* fallback to manual walk */ }
    if (xpath.charAt(0) !== '/') return null;
    var parts = xpath.split('/').filter(function(p) { return p.length > 0; });
    var cur = doc;
    for (var i = 0; i < parts.length; i++) {
      var seg = /^([a-z0-9_-]+)(?:\[(\d+)\])?$/i.exec(parts[i]);
      if (!seg) return null;
      var wantTag = seg[1].toLowerCase();
      var wantIdx = seg[2] ? parseInt(seg[2], 10) : 1;
      var count = 0;
      var found = null;
      var kids = cur.childNodes || [];
      for (var k = 0; k < kids.length; k++) {
        if (kids[k].nodeType === 1 && kids[k].nodeName.toLowerCase() === wantTag) {
          count++;
          if (count === wantIdx) { found = kids[k]; break; }
        }
      }
      if (!found) return null;
      cur = found;
    }
    return cur && cur.nodeType === 1 ? cur : null;
  }

  // resolveElementRef matches an element by XPath + fingerprint (tag, id, classes,
  // data-testid). Text only breaks a tie between multiple fingerprint candidates
  // and never causes a refusal.
  function resolveElementRef(ref, doc) {
    if (!ref || !ref.fingerprint || !doc) return { status: 'not_found', element: null };
    var byXPath = evaluateXPathInDoc(ref.xpath, doc);
    if (byXPath) {
      if (fingerprintMatches(byXPath, ref.fingerprint)) {
        return { status: 'matched', element: byXPath };
      }
      return { status: 'mismatch', element: null };
    }
    if (ref.fingerprint.id) {
      var byId = doc.getElementById(ref.fingerprint.id);
      if (byId) {
        if (fingerprintMatches(byId, ref.fingerprint)) {
          return { status: 'matched', element: byId };
        }
        return { status: 'mismatch', element: null };
      }
    }
    var tag = ref.fingerprint.tag || '*';
    var all = [];
    try { all = doc.getElementsByTagName(tag); } catch (e) { all = []; }
    var cands = [];
    for (var i = 0; i < all.length; i++) {
      var node = all[i];
      if (isAgntDOMNode(node)) continue;
      if (fingerprintMatches(node, ref.fingerprint)) cands.push(node);
    }
    if (cands.length === 0) return { status: 'not_found', element: null };
    if (cands.length === 1) return { status: 'matched', element: cands[0] };
    // Multiple fingerprint matches: text breaks a tie only, never refuses.
    var wantText = (ref.text || '').replace(/\s+/g, ' ').trim();
    if (wantText) {
      for (var ci = 0; ci < cands.length; ci++) {
        var ct = (cands[ci].textContent || '').replace(/\s+/g, ' ').trim();
        if (ct.length > 80) ct = ct.slice(0, 77) + '...';
        if (ct === wantText) return { status: 'matched', element: cands[ci] };
      }
    }
    return { status: 'matched', element: cands[0] };
  }

  function clonePlainMap(obj) {
    var out = {};
    if (!obj) return out;
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
    }
    return out;
  }

  function cloneChangesList(list, elementRef) {
    var out = [];
    if (!list) return out;
    for (var i = 0; i < list.length; i++) {
      var c = JSON.parse(JSON.stringify(list[i]));
      if (elementRef) c.elementRef = elementRef;
      out.push(c);
    }
    return out;
  }

  // ---- Main-window lock & revision helpers ----

  function isElementLockedByFrame(el) {
    var session = state.frameSession;
    return !!(el && session && session.active && (session.elements.indexOf(el) >= 0 ||
      (session.target && matchesSelectorSafe(el, session.target.selector))));
  }

  function updateFrameLockUI() {
    if (!state.panel) return;
    var lockBanner = state.panel.querySelector('#__devtool-style-frame-lock');
    var content = state.panel.querySelector('#__devtool-style-content');
    var locked = activeSelection().some(isElementLockedByFrame);
    if (locked) {
      if (lockBanner) {
        lockBanner.textContent = 'Editing at ' + state.frameSession.width + 'px';
        lockBanner.style.display = 'flex';
      }
      state.panel.setAttribute('data-frame-readonly', '1');
      if (content) {
        content.style.pointerEvents = 'none';
        content.style.opacity = '0.6';
        var controls = content.querySelectorAll('input, select, textarea, button');
        for (var i = 0; i < controls.length; i++) {
          if (!controls[i].disabled) {
            controls[i].disabled = true;
            controls[i].setAttribute('data-frame-disabled', '1');
          }
        }
      }
    } else {
      if (lockBanner) {
        lockBanner.textContent = '';
        lockBanner.style.display = 'none';
      }
      state.panel.removeAttribute('data-frame-readonly');
      if (content) {
        content.style.pointerEvents = '';
        content.style.opacity = '';
        var reControls = content.querySelectorAll('[data-frame-disabled="1"]');
        for (var j = 0; j < reControls.length; j++) {
          reControls[j].disabled = false;
          reControls[j].removeAttribute('data-frame-disabled');
        }
      }
    }
    refreshAllRuleEditSlots();
  }

  function getMainRevision(session, key, elKey) {
    var kRev = session.revisions[key] || 0;
    var floor = (elKey && session.elementResetFloor[elKey]) || 0;
    return kRev > floor ? kRev : floor;
  }

  function bumpMainElementFloor(session, elKey) {
    if (!session || !elKey) return;
    var next = (session.elementResetFloor[elKey] || 0) + 1;
    // Ensure floor is strictly greater than any existing revision on this element
    var prefix = elKey + '|';
    for (var k in session.revisions) {
      if (Object.prototype.hasOwnProperty.call(session.revisions, k) && k.indexOf(prefix) === 0) {
        if (session.revisions[k] >= next) next = session.revisions[k] + 1;
      }
    }
    session.elementResetFloor[elKey] = next;
    for (var k2 in session.revisions) {
      if (Object.prototype.hasOwnProperty.call(session.revisions, k2) && k2.indexOf(prefix) === 0) {
        session.revisions[k2] = next;
      }
    }
  }

  function bumpFrameRevisionsForKey(elKey, property, scope) {
    var session = state.frameSession;
    if (!session || !session.active || !elKey) return;
    var key = elKey + '|' + property + '|' + (scope || 'inline');
    session.revisions[key] = getMainRevision(session, key, elKey) + 1;
  }

  function bumpFrameRevisionsForElement(el, property, scope) {
    var session = state.frameSession;
    if (!session || !session.active || !el) return;
    var elRef = (el === session.element && session.elementRef) ? session.elementRef : serializeElementRef(el);
    if (!elRef) return;
    bumpFrameRevisionsForKey(elementRefKey(elRef), property, scope);
  }

  function bumpAllFrameRevisions() {
    var session = state.frameSession;
    if (!session || !session.active) return;
    session.elements.forEach(function(el) {
      bumpMainElementFloor(session, elementRefKey(serializeElementRef(el)));
    });
    var seenElKeys = {};
    for (var k in session.revisions) {
      if (!Object.prototype.hasOwnProperty.call(session.revisions, k)) continue;
      var parts = k.split('|');
      var elKey = parts.slice(0, 2).join('|');
      if (!seenElKeys[elKey]) {
        seenElKeys[elKey] = true;
        bumpMainElementFloor(session, elKey);
      }
    }
    for (var fk in session.elementResetFloor) {
      if (Object.prototype.hasOwnProperty.call(session.elementResetFloor, fk) && !seenElKeys[fk]) {
        bumpMainElementFloor(session, fk);
      }
    }
  }

  // ---- Main-window owner session ----

  function clearMainWatchdog(session) {
    if (session && session.watchdogTimer) {
      clearTimeout(session.watchdogTimer);
      session.watchdogTimer = null;
    }
  }

  function armMainWatchdog(session) {
    clearMainWatchdog(session);
    if (!session || !session.active || !session.watchdogMs) return;
    var expectedEpoch = session.epoch;
    session.watchdogTimer = setTimeout(function() {
      session.watchdogTimer = null;
      if (!state.frameSession || state.frameSession !== session || !session.active) return;
      if (session.epoch !== expectedEpoch || session.answered) return;
      endMainFrameSession({ closeResponsive: false });
      showNotice('warning', 'Frame disconnected', FRAME_STOPPED_MSG);
    }, session.watchdogMs);
  }

  function collectSyncPayload(session, targetElRef) {
    var ref = targetElRef || (session.element && session.element.isConnected ? serializeElementRef(session.element) : session.elementRef);
    var changes = [];
    var elements = session.elements.map(function(el) {
      var ref = serializeElementRef(el);
      var ledger = getLedger(el, false);
      if (ledger) changes = changes.concat(cloneChangesList(ledger.changes, ref));
      return ref;
    });
    state.ruleEdits.forEach(function(re) {
      if (re.frameSession === session.id && !re.converted) {
        changes.push({ rulePreview: true, selector: re.resolvedSelector, pinned: re.framePinned,
          property: re.property, scope: re.scope || 'inline', current: re.current, priority: re.priority });
      }
    });
    // Include changes for any other normal ledger edited from frame or narrow-only entries
    if (ref && (!session.element || elementRefKey(ref) !== elementRefKey(session.elementRef))) {
      var res = resolveElementRef(ref, document);
      if (res.status === 'matched' && res.element !== session.element) {
        var otherLedger = getLedger(res.element, false);
        if (otherLedger && otherLedger.changes.length > 0) {
          changes = changes.concat(cloneChangesList(otherLedger.changes, ref));
        }
      }
    }
    for (var nk in state.narrowOnly) {
      if (Object.prototype.hasOwnProperty.call(state.narrowOnly, nk) && state.narrowOnly[nk] && state.narrowOnly[nk].changes.length > 0) {
        var ne = state.narrowOnly[nk];
        changes = changes.concat(cloneChangesList(ne.changes, {
          xpath: ne.xpath,
          fingerprint: ne.fingerprint,
          selector: ne.selector,
          text: ne.text
        }));
      }
    }
    var elementGone = session.elements.filter(function(el) { return !el.isConnected; }).length;
    return {
      t: 'sync',
      epoch: session.epoch,
      width: session.width,
      scope: session.scope,
      scopeLabel: session.scopeLabel,
      element: ref,
      elements: elements,
      selector: session.target && session.target.selector,
      pinned: session.pinned,
      elementGone: elementGone,
      changes: changes,
      revisions: clonePlainMap(session.revisions),
      elementFloors: clonePlainMap(session.elementResetFloor),
      nextSeq: session.expectedSeq
    };
  }

  function applyMainFrameNormalEdit(targetEl, change, seenAtWidth) {
    var property = change.property;
    var scope = change.scope || 'inline';
    var newValue = change.value;
    var ledger = getLedger(targetEl, true);
    var key = property + '|' + scope;
    var now = Date.now();

    if (scope !== 'inline') {
      if (!ledger.originalValues[key]) {
        var origScoped = change.original !== undefined && change.original !== ''
          ? String(change.original).trim()
          : rowStyle(targetEl, scope).getPropertyValue(property).trim();
        var sSrc = authoredSource(targetEl, property, '', scope);
        captureOriginal(ledger.originalValues, property, scope, {
          value: origScoped,
          scopeElement: targetEl,
          inline: '',
          source: sSrc
        }, seenAtWidth);
      }
      var prevSeenAt = 0;
      for (var sfi = 0; sfi < ledger.changes.length; sfi++) {
        if (ledger.changes[sfi].property === property && ledger.changes[sfi].scope === scope) {
          prevSeenAt = ledger.changes[sfi].seenAt || 0;
          break;
        }
      }
      var prevScoped = setScopedValue(targetEl, scope, property, newValue);
      // Committed frame edits are NEVER merged: always push a distinct history step.
      if (!state.redoing) state.redo = [];
      var hScoped = {
        id: nextHistoryId(),
        element: targetEl,
        property: property,
        scope: scope,
        prevScoped: prevScoped,
        prevSeenAt: prevSeenAt,
        seenAt: seenAtWidth,
        at: now
      };
      state.history.push(hScoped);
      if (state.history.length > 200) state.history.shift();

      var sTok = tokenFor(targetEl, newValue, property);
      var sFound = false;
      for (var si = 0; si < ledger.changes.length; si++) {
        if (ledger.changes[si].property === property && ledger.changes[si].scope === scope) {
          ledger.changes[si].current = newValue;
          ledger.changes[si].token = sTok;
          if (seenAtWidth) ledger.changes[si].seenAt = seenAtWidth;
          sFound = true;
          break;
        }
      }
      if (!sFound) {
        var sEntry = {
          property: property,
          scope: scope,
          original: ledger.originalValues[key].value,
          current: newValue,
          token: sTok,
          source: ledger.originalValues[key].source
        };
        if (seenAtWidth) sEntry.seenAt = seenAtWidth;
        ledger.changes.push(sEntry);
      }
    } else {
      var prevInline = targetEl.style ? targetEl.style.getPropertyValue(property) : '';
      if (!ledger.originalValues[key]) {
        var rec0 = writtenRecord(targetEl, property);
        var origInl = rec0 ? rec0.origInline : (prevInline ? String(prevInline).trim() : '');
        var src0 = rec0 ? rec0.source : authoredSource(targetEl, property, origInl);
        captureOriginal(ledger.originalValues, property, scope, {
          value: change.original !== undefined && change.original !== ''
            ? String(change.original).trim()
            : getComputedStyle(targetEl).getPropertyValue(property).trim(),
          scopeElement: targetEl,
          inline: origInl,
          source: src0
        }, seenAtWidth);
        rememberWritten(targetEl, property, origInl, src0);
      }
      var prevInlSeenAt = 0;
      for (var ifi = 0; ifi < ledger.changes.length; ifi++) {
        if (ledger.changes[ifi].property === property && ledger.changes[ifi].scope === 'inline') {
          prevInlSeenAt = ledger.changes[ifi].seenAt || 0;
          break;
        }
      }
      targetEl.style.setProperty(property, newValue);
      // Committed frame edits are NEVER merged: always push a distinct history step.
      if (!state.redoing) state.redo = [];
      state.history.push({
        id: nextHistoryId(),
        element: targetEl,
        property: property,
        prevInline: prevInline || '',
        prevSeenAt: prevInlSeenAt,
        seenAt: seenAtWidth,
        at: now
      });
      if (state.history.length > 200) state.history.shift();

      var iTok = tokenFor(targetEl, newValue, property);
      var iFound = false;
      for (var ii = 0; ii < ledger.changes.length; ii++) {
        if (ledger.changes[ii].property === property && ledger.changes[ii].scope === 'inline') {
          iFound = true;
          if (String(newValue).trim() === ledger.changes[ii].original) {
            ledger.changes.splice(ii, 1);
          } else {
            ledger.changes[ii].current = newValue;
            ledger.changes[ii].token = iTok;
            if (seenAtWidth) ledger.changes[ii].seenAt = seenAtWidth;
          }
          break;
        }
      }
      if (!iFound && String(newValue).trim() !== ledger.originalValues[key].value) {
        var iEntry = {
          property: property,
          scope: 'inline',
          original: ledger.originalValues[key].value,
          current: newValue,
          token: iTok,
          source: ledger.originalValues[key].source
        };
        if (seenAtWidth) iEntry.seenAt = seenAtWidth;
        ledger.changes.push(iEntry);
      }
    }
    if (targetEl === state.selectedElement) {
      syncPrimaryLedger();
      refreshRowForProperty(property);
    }
    updateAttachButton();
  }

  function applyMainFrameNarrowEdit(elRef, change, seenAtWidth) {
    var elKey = elementRefKey(elRef);
    var entry = state.narrowOnly[elKey];
    if (!entry) {
      entry = {
        key: elKey,
        xpath: elRef.xpath || '',
        fingerprint: elRef.fingerprint || { tag: '', id: '', classes: [], testid: '' },
        selector: elRef.selector || elRef.xpath || '',
        text: elRef.text || '',
        changes: [],
        originalValues: {}
      };
      state.narrowOnly[elKey] = entry;
    }
    var property = change.property;
    var scope = change.scope || 'inline';
    var newValue = change.value;
    var oKey = property + '|' + scope;
    if (!entry.originalValues[oKey]) {
      captureOriginal(entry.originalValues, property, scope, {
        value: change.original !== undefined ? String(change.original).trim() : ''
      }, seenAtWidth);
    }
    var prevHadChange = false;
    var prevCurrent = '';
    var prevSeenAt = 0;
    var foundIdx = -1;
    for (var i = 0; i < entry.changes.length; i++) {
      if (entry.changes[i].property === property && entry.changes[i].scope === scope) {
        prevHadChange = true;
        prevCurrent = entry.changes[i].current;
        prevSeenAt = entry.changes[i].seenAt || 0;
        foundIdx = i;
        break;
      }
    }
    if (foundIdx !== -1) {
      entry.changes[foundIdx].current = newValue;
      if (seenAtWidth) entry.changes[foundIdx].seenAt = seenAtWidth;
    } else {
      var chObj = {
        property: property,
        scope: scope,
        original: entry.originalValues[oKey].value,
        current: newValue
      };
      if (seenAtWidth) chObj.seenAt = seenAtWidth;
      entry.changes.push(chObj);
    }
    if (!state.redoing) state.redo = [];
    state.history.push({
      id: nextHistoryId(),
      narrowOnly: true,
      narrowKey: elKey,
      elementRef: elRef,
      property: property,
      scope: scope,
      prevHadChange: prevHadChange,
      prevCurrent: prevCurrent,
      prevSeenAt: prevSeenAt,
      newValue: newValue,
      seenAt: seenAtWidth,
      at: Date.now()
    });
    if (state.history.length > 200) state.history.shift();
    updateAttachButton();
  }

  function currentValueForMainKey(targetEl, narrowKey, property, scope) {
    if (narrowKey && state.narrowOnly[narrowKey]) {
      var nch = state.narrowOnly[narrowKey].changes;
      for (var ni = 0; ni < nch.length; ni++) {
        if (nch[ni].property === property && nch[ni].scope === scope) return nch[ni].current;
      }
      return '';
    }
    if (!targetEl) return '';
    var ledger = getLedger(targetEl, false);
    if (ledger) {
      for (var i = 0; i < ledger.changes.length; i++) {
        if (ledger.changes[i].property === property && ledger.changes[i].scope === scope) {
          return ledger.changes[i].current;
        }
      }
    }
    if (scope && scope !== 'inline') {
      return getScopedValue(targetEl, scope, property) || '';
    }
    return targetEl.style ? targetEl.style.getPropertyValue(property).trim() : '';
  }

  function resolveMainTarget(session, elRef) {
    if (!elRef) {
      return { status: 'matched', element: session.element, narrowKey: null, elKey: elementRefKey(session.elementRef) };
    }
    var elKey = elementRefKey(elRef);
    if (session.element && session.element.isConnected && session.elementRef && elKey === elementRefKey(session.elementRef)) {
      return { status: 'matched', element: session.element, narrowKey: null, elKey: elKey };
    }
    var res = resolveElementRef(elRef, document);
    if (res.status === 'matched') {
      return { status: 'matched', element: res.element, narrowKey: null, elKey: elKey };
    }
    if (res.status === 'mismatch') {
      return { status: 'mismatch', element: null, narrowKey: null, elKey: elKey };
    }
    return { status: 'narrow', element: null, narrowKey: elKey, elKey: elKey };
  }

  function applyFrameGroup(session, msg) {
    var ch = msg.change, members = msg.members, elements = session.elements;
    var keys = [], missing = 0;
    if (members.length !== elements.length) return 'The selection changed.';
    members.forEach(function(member, i) {
      var id = elementRefKey(member.ref);
      var key = id + '|' + ch.property + '|' + ch.scope;
      keys.push(key);
      if (!elements[i].isConnected || resolveElementRef(member.ref, document).element !== elements[i] ||
          getMainRevision(session, key, id) !== member.base) missing++;
    });
    if (missing) return missing + ' of ' + members.length + ' selected elements changed.';
    var savedScope = state.scope;
    state.scope = scopeKey(ch.scope);
    try {
      if (session.target) {
        var target = session.target;
        var match = target.match || selectorMatch(target.selector, ruleScope());
        var result = applyRuleEditCore(match, ch.property, ch.value, { targeted: true, frame: session.id, seenAt: msg.width });
        if (!result.ok) {
          discardEmptyTargetRule(match.rule);
          return result.reason || 'The rule could not be previewed.';
        }
      } else {
        applyMultiStyleEdit(elements, ch.property, members.map(function(member) { return member.value; }),
          undefined, undefined, { commitStep: true, forceQueue: true, frameMembers: members, seenAt: msg.width });
      }
      keys.forEach(function(key, i) { session.revisions[key] = members[i].base + 1; });
    } catch (err) {
      return err.message;
    } finally {
      state.scope = savedScope;
    }
    return '';
  }

  function processMainOp(session, msg) {
    var target = resolveMainTarget(session, msg.element);
    var elKey = target.elKey;
    var key = msg.key || (elKey + '|' + msg.change.property + '|' + (msg.change.scope || 'inline'));
    var curRev = getMainRevision(session, key, elKey);

    if (target.status === 'mismatch') {
      return {
        t: 'ack',
        epoch: session.epoch,
        opId: msg.opId,
        key: key,
        result: 'refused',
        reason: FRAME_FINGERPRINT_MISMATCH_MSG,
        current: '',
        revision: curRev
      };
    }

    // Stale-base check: base must equal current revision.
    if (msg.base !== curRev) {
      var curVal = currentValueForMainKey(target.element, target.narrowKey, msg.change.property, msg.change.scope || 'inline');
      return {
        t: 'ack',
        epoch: session.epoch,
        opId: msg.opId,
        key: key,
        result: 'stale',
        current: curVal,
        revision: curRev
      };
    }

    state.applyingFrameOp = true;
    try {
      if (msg.members) {
        var refusal = applyFrameGroup(session, msg);
        if (refusal) return { t: 'ack', epoch: session.epoch, opId: msg.opId, key: key,
          result: 'refused', reason: refusal, revision: curRev };
      } else if (target.status === 'narrow') {
        applyMainFrameNarrowEdit(msg.element, msg.change, msg.width || session.width);
      } else {
        applyMainFrameNormalEdit(target.element, msg.change, msg.width || session.width);
      }
    } finally {
      state.applyingFrameOp = false;
    }

    var nextRev = curRev + 1;
    session.revisions[key] = nextRev;
    return {
      t: 'ack',
      epoch: session.epoch,
      opId: msg.opId,
      key: key,
      result: 'applied',
      current: msg.change.value,
      revision: nextRev
    };
  }

  function historyEntryBelongsToElement(entry, targetEl, narrowKey) {
    if (!entry) return false;
    if (narrowKey) {
      return !!(entry.narrowOnly && entry.narrowKey === narrowKey);
    }
    if (entry.narrowOnly) return false;
    if (entry.multi && entry.subs && entry.subs.length > 0) {
      return entry.subs.length === 1 && entry.subs[0].elementRef === targetEl;
    }
    return entry.element === targetEl;
  }

  function redoEntryBelongsToElement(entry, targetEl, narrowKey) {
    if (!entry) return false;
    if (narrowKey) {
      return !!(entry.kind === 'narrowOnly' && entry.narrowKey === narrowKey);
    }
    if (entry.kind === 'narrowOnly') return false;
    if (entry.multi && entry.subs && entry.subs.length > 0) {
      return entry.subs.length === 1 && entry.subs[0].elementRef === targetEl;
    }
    return entry.element === targetEl;
  }

  // resetSingleElement resets only one element (normal or narrow-only),
  // leaving other elements' edits untouched (§4: "Reset in the frame resets only that element").
  function resetSingleElement(targetEl, narrowKey) {
    if (narrowKey) {
      if (state.narrowOnly[narrowKey]) {
        state.narrowOnly[narrowKey].changes = [];
        state.narrowOnly[narrowKey].originalValues = {};
      }
      for (var nhi = state.history.length - 1; nhi >= 0; nhi--) {
        var nhe = state.history[nhi];
        if (!nhe.attached && nhe.narrowOnly && nhe.narrowKey === narrowKey) {
          state.history.splice(nhi, 1);
        }
      }
      for (var nri = state.redo.length - 1; nri >= 0; nri--) {
        if (state.redo[nri].narrowKey === narrowKey) state.redo.splice(nri, 1);
      }
      updateAttachButton();
      return;
    }
    if (!targetEl) return;
    var ledger = getLedger(targetEl, false);
    if (ledger) {
      resetRequests(ledger);
      var keys = Object.keys(ledger.originalValues || {});
      for (var i = 0; i < keys.length; i++) {
        var orig = ledger.originalValues[keys[i]];
        var parts = keys[i].split('|');
        var name = parts[0], scope = parts.slice(1).join('|');
        if (scope === 'inline' || scope.charAt(0) === '-' || scope === '') {
          if (orig.inline) orig.scopeElement.style.setProperty(name, orig.inline);
          else clearInlineProperty(orig.scopeElement, name);
          restoreGridDeclarations(orig.scopeElement, orig.gridDeclarations);
        } else if ((isSelectorScope(scope) && name.indexOf('--') !== 0) || scope.indexOf('@media') === 0 || scope.indexOf('@container ') === 0) {
          setScopedValue(orig.scopeElement, scope, name, '');
        } else {
          orig.scopeElement.style.removeProperty(name);
        }
      }
      ledger.originalValues = {};
      ledger.changes = [];
    }
    for (var hi = state.history.length - 1; hi >= 0; hi--) {
      var he = state.history[hi];
      if (!he.attached && !he.narrowOnly && !he.multi && he.element === targetEl) {
        state.history.splice(hi, 1);
      }
    }
    for (var ri = state.redo.length - 1; ri >= 0; ri--) {
      if (!state.redo[ri].narrowOnly && !state.redo[ri].multi && state.redo[ri].element === targetEl) {
        state.redo.splice(ri, 1);
      }
    }
    if (targetEl === state.selectedElement) syncPrimaryLedger();
    updateAttachButton();
  }

  function processMainBarrier(session, msg) {
    var target = resolveMainTarget(session, msg.element);
    var action = msg.action;
    var result = 'applied';
    var reason = '';

    function belongs(entry) {
      if (entry.frameSession) return entry.frameSession === session.id;
      if (entry.multi && entry.subs && target.element === session.element) {
        return entry.subs.every(function(sub) { return session.elements.indexOf(sub.elementRef) >= 0; });
      }
      return false;
    }
    state.applyingFrameOp = true;
    try {
      if (action === 'undo') {
        var topH = state.history.length > 0 ? state.history[state.history.length - 1] : null;
        if (!topH) {
          result = 'noop';
        } else if (!belongs(topH) && !historyEntryBelongsToElement(topH, target.element, target.narrowKey)) {
          result = 'refused';
          reason = FRAME_OTHER_EL_UNDO_MSG;
        } else {
          undo();
        }
      } else if (action === 'redo') {
        var topR = state.redo.length > 0 ? state.redo[state.redo.length - 1] : null;
        if (!topR) {
          result = 'noop';
        } else if (!belongs(topR) && !redoEntryBelongsToElement(topR, target.element, target.narrowKey)) {
          result = 'refused';
          reason = 'The last undone change is on another element; redo it in the main window';
        } else {
          // Temporarily align selectedElement/scope if needed for redo of this element
          var prevSel = state.selectedElement;
          var prevScope = state.scope;
          var prevScopeW = state.scopeWidth;
          if (!topR.narrowOnly && target.element && topR.element === target.element) {
            state.selectedElement = target.element;
            if (topR.scope && topR.scope !== 'inline') {
              state.scope = session.scope;
            }
          }
          var redoScope = topR.ruleMatchSnap ? topR.ruleMatchSnap.scope : topR.scope;
          if (belongs(topR)) state.scope = scopeKey(redoScope);
          try {
            redo();
          } finally {
            state.selectedElement = prevSel;
            state.scope = prevScope;
            state.scopeWidth = prevScopeW;
            syncPrimaryLedger();
          }
        }
      } else if (action === 'reset') {
        if (session.target || msg.property) {
          var oldScope = state.scope, oldTarget = state.editTarget;
          state.editTarget = session.target;
          try {
            if (msg.property) resetInlineStyleEdit(msg.property);
            else pendingRuleEdits().slice().forEach(function(re) {
              if (re.frameSession !== session.id) return;
              state.scope = scopeKey(re.scope);
              resetInlineStyleEdit(re.property);
            });
          } finally {
            state.scope = oldScope;
            state.editTarget = oldTarget;
          }
        } else if (target.element === session.element) {
          session.elements.forEach(function(el) { resetSingleElement(el, null); });
          var keepStep = function(entry) { return entry.attached || !entry.multi || !belongs(entry); };
          state.history = state.history.filter(keepStep);
          state.redo = state.redo.filter(keepStep);
        } else resetSingleElement(target.element, target.narrowKey);
        bumpMainElementFloor(session, target.elKey);
      } else if (action === 'attach') {
        var attaching = attachStyleEdits(false);
        bumpMainElementFloor(session, target.elKey);
      } else {
        result = 'refused';
        reason = 'Unknown barrier action: ' + action;
      }
    } finally {
      state.applyingFrameOp = false;
    }

    var syncPayload = collectSyncPayload(session, msg.element);
    // Advance expectedSeq by 1 in the sync payload since this barrier itself is
    // about to increment session.expectedSeq right after returning.
    syncPayload.nextSeq = session.expectedSeq + 1;
    var ans = {
      t: 'barrier-ack',
      epoch: session.epoch,
      opId: msg.opId,
      result: result,
      sync: syncPayload
    };
    if (reason) ans.reason = reason;
    return attaching ? attaching.then(function() { return ans; }) : ans;
  }

  function enqueueMainSeqMessage(session, msg) {
    // Recorded answers: a resent opId gets the recorded answer and is never applied twice.
    if (msg.opId && Object.prototype.hasOwnProperty.call(session.recordedAnswers, msg.opId)) {
      try { session.port.postMessage(session.recordedAnswers[msg.opId]); } catch (e) { /* ignore */ }
      return;
    }
    var seq = typeof msg.seq === 'number' ? msg.seq : session.expectedSeq;
    if (seq < session.expectedSeq) {
      // Stale/duplicate sequence already processed
      return;
    }
    if (session.waitingForAttach && seq === session.expectedSeq) return;
    if (seq > session.expectedSeq) {
      // Hold until the earlier seq gap fills
      session.holdBuffer[seq] = msg;
      return;
    }
    // seq === session.expectedSeq: process this message and drain any contiguous held messages
    var cur = msg;
    while (cur) {
      if (cur.opId && Object.prototype.hasOwnProperty.call(session.recordedAnswers, cur.opId)) {
        try { session.port.postMessage(session.recordedAnswers[cur.opId]); } catch (e0) { /* ignore */ }
      } else {
        var ans = cur.t === 'barrier' ? processMainBarrier(session, cur) : processMainOp(session, cur);
        if (ans && ans.then) {
          session.waitingForAttach = true;
          ans.then(function(reply) {
            if (session.epoch !== reply.epoch) return;
            session.waitingForAttach = false;
            if (cur.opId) session.recordedAnswers[cur.opId] = reply;
            try { session.port.postMessage(reply); } catch (e) { /* disconnected */ }
            session.expectedSeq++;
            var held = session.holdBuffer[session.expectedSeq];
            if (held) {
              delete session.holdBuffer[session.expectedSeq];
              enqueueMainSeqMessage(session, held);
            }
          });
          return;
        }
        if (cur.opId) session.recordedAnswers[cur.opId] = ans;
        try { session.port.postMessage(ans); } catch (e1) { /* ignore */ }
      }
      session.expectedSeq++;
      var next = session.holdBuffer[session.expectedSeq];
      if (next) {
        delete session.holdBuffer[session.expectedSeq];
        cur = next;
      } else {
        cur = null;
      }
    }
  }

  function restartMainEpoch(reason, newPort) {
    var session = state.frameSession;
    if (!session || !session.active) return null;
    var newEpoch = nextFrameEpoch();
    session.epoch = newEpoch;
    session.waitingForAttach = false;
    session.expectedSeq = 1;
    session.holdBuffer = {};
    session.answered = false;

    if (newPort) {
      if (session.port) {
        try { session.port.onmessage = null; } catch (e0) { /* ignore */ }
      }
      session.port = newPort;
      bindMainPort(session);
    }

    // If element left DOM in main window after navigation/re-render, take elementGone path
    if (session.element && !session.element.isConnected) {
      attachPending();
    }

    if (typeof session.onNewEpoch === 'function') {
      session.onNewEpoch(newEpoch, reason);
    } else if (!newPort && session.port) {
      // Same port (e.g. SPA pushState/replaceState/popstate): notify frame of new epoch
      try {
        session.port.postMessage({
          t: 'epoch',
          epoch: newEpoch,
          width: session.width,
          scope: session.scope,
          scopeLabel: session.scopeLabel,
          element: session.element && session.element.isConnected ? serializeElementRef(session.element) : session.elementRef
        });
      } catch (e1) { /* ignore */ }
    }
    armMainWatchdog(session);
    return newEpoch;
  }

  function onMainPortMessage(ev) {
    var msg = ev && ev.data;
    var session = state.frameSession;
    if (!msg || !session || !session.active) return;
    // Ignore messages from any earlier/other epoch.
    if (msg.epoch !== session.epoch) return;

    session.answered = true;
    clearMainWatchdog(session);

    if (msg.t === 'width') {
      chooseWidth(msg.label, msg.lo, msg.hi, msg.pseudo);
      return;
    }
    if (msg.t === 'hello') {
      // Clear any orphaned holdBuffer on resync so frame & main realign cleanly
      session.holdBuffer = {};
      var syncMsg = collectSyncPayload(session);
      try { session.port.postMessage(syncMsg); } catch (e) { /* ignore */ }
      return;
    }
    if (msg.t === 'op' || msg.t === 'barrier') {
      enqueueMainSeqMessage(session, msg);
      return;
    }
    if (msg.t === 'nav') {
      restartMainEpoch('nav');
      return;
    }
    if (msg.t === 'done') {
      endMainFrameSession({ closeResponsive: true });
      return;
    }
    if (msg.t === 'verify-failed') {
      endMainFrameSession({ closeResponsive: true });
      showNotice('warning', 'Cannot preview width', msg.reason || FRAME_VERIFY_REFUSAL);
    }
  }

  function bindMainPort(session) {
    if (!session || !session.port) return;
    session.port.onmessage = onMainPortMessage;
    if (typeof session.port.start === 'function') {
      try { session.port.start(); } catch (e) { /* ignore */ }
    }
  }

  function openFrameSessionWithPort(element, width, scope, scopeLabel, condition, port, opts) {
    opts = opts || {};
    if (state.frameSession && state.frameSession.active) {
      endMainFrameSession({ closeResponsive: false });
    }
    var epoch = opts.epoch || nextFrameEpoch();
    var session = {
      active: true,
      id: epoch,
      epoch: epoch,
      width: clampFrameWidth(width),
      scope: scope || state.scope,
      scopeLabel: scopeLabel || editScopeLabel(),
      condition: condition || '',
      element: element,
      elementRef: serializeElementRef(element),
      elements: isInSelection(element) ? activeSelection().slice() : [element],
      target: state.editTarget,
      port: port,
      expectedSeq: 1,
      holdBuffer: {},
      revisions: {},
      elementResetFloor: {},
      recordedAnswers: {},
      watchdogTimer: null,
      watchdogMs: typeof opts.watchdogMs === 'number' ? opts.watchdogMs : FRAME_WATCHDOG_MS,
      answered: false,
      viaResponsive: !!opts.viaResponsive,
      onNewEpoch: typeof opts.onNewEpoch === 'function' ? opts.onNewEpoch : null
    };
    if (session.target && session.target.match) {
      var ctx = isRuleInDocument(session.target.match.rule);
      if (ctx) session.pinned = { order: ctx.order, selector: ctx.writtenSelector, conditions: ctx.conditionText };
    }
    state.frameSession = session;
    bindMainPort(session);
    updateFrameLockUI();
    refreshWidths();
    armMainWatchdog(session);
    return session;
  }

  function endMainFrameSession(opts) {
    opts = opts || {};
    var session = state.frameSession;
    if (!session) return;
    session.active = false;
    clearMainWatchdog(session);
    if (session.port) {
      try { session.port.onmessage = null; } catch (e) { /* ignore */ }
      if (typeof session.port.close === 'function') {
        try { session.port.close(); } catch (e2) { /* ignore */ }
      }
    }
    var wasResponsive = session.viaResponsive;
    state.frameSession = null;
    updateFrameLockUI();
    refreshWidths();
    if (opts.closeResponsive && wasResponsive && window.__devtool_responsive && typeof window.__devtool_responsive.close === 'function') {
      try { window.__devtool_responsive.close(); } catch (e3) { /* ignore */ }
    }
  }

  function openShowAtWidthSession(element, scope, scopeLabel, condition, opts) {
    opts = opts || {};
    var candidates = widthCandidatesForCondition(condition, window.innerWidth);
    var firstWidth = candidates[0];

    // If caller supplied a verifyWindow (or test matchMedia harness), verify
    // the condition across candidates before opening any session.
    if (opts.verifyWindow) {
      var vres = verifyConditionInWindow(condition, opts.verifyWindow, candidates, opts.setWidth);
      if (!vres.ok) {
        showNotice('warning', 'Cannot preview width', vres.reason);
        return false;
      }
      firstWidth = vres.width;
    }

    // Direct MessagePort path (used by two-runtime tests or custom harnesses)
    if (opts.port) {
      openFrameSessionWithPort(element, firstWidth, scope, scopeLabel, condition, opts.port, opts);
      return true;
    }

    // Real browser path: reuse responsive-mode.js to open the iframe at width
    // and hand it port2 restricted to window.location.origin.
    var resp = window.__devtool_responsive;
    if (!resp || typeof resp.openAtWidth !== 'function') {
      showNotice('warning', 'Responsive mode unavailable', 'Responsive mode is not loaded.');
      return false;
    }

    var epoch = nextFrameEpoch();
    var ch = new MessageChannel();
    var initMsg = {
      __devtool_inspect_channel: true,
      epoch: epoch,
      width: firstWidth,
      scope: scope,
      scopeLabel: scopeLabel,
      condition: condition,
      candidates: candidates,
      element: serializeElementRef(element)
    };

    var opened = resp.openAtWidth(firstWidth, {
      port: ch.port2,
      message: initMsg,
      origin: window.location.origin,
      onLoad: function(fWin) {
        var curSession = state.frameSession;
        if (!curSession || !curSession.active) return;
        // Frame reloaded: create fresh channel + new epoch and hand port2
        var nextCh = new MessageChannel();
        var nextEp = restartMainEpoch('reload', nextCh.port1);
        if (nextEp) {
          resp.handPort(nextCh.port2, {
            __devtool_inspect_channel: true,
            epoch: nextEp,
            width: curSession.width,
            scope: curSession.scope,
            scopeLabel: curSession.scopeLabel,
            condition: curSession.condition,
            element: curSession.element && curSession.element.isConnected ? serializeElementRef(curSession.element) : curSession.elementRef
          }, window.location.origin);
        }
      },
      onClose: function() {
        if (state.frameSession && state.frameSession.active) {
          endMainFrameSession({ closeResponsive: false });
        }
      }
    });

    if (!opened || opened.open === false) {
      try { ch.port1.close(); ch.port2.close(); } catch (e) { /* ignore */ }
      return false;
    }

    // If frame window is already readable, verify matchMedia immediately.
    var fWin0 = typeof resp.getFrameWindow === 'function' ? resp.getFrameWindow() : null;
    if (fWin0 && fWin0.document && fWin0.document.readyState === 'complete' && fWin0.location && fWin0.location.href !== 'about:blank') {
      var vr0 = verifyConditionInWindow(condition, fWin0, candidates, function(w) { resp.setWidth(w); });
      if (!vr0.ok) {
        try { ch.port1.close(); ch.port2.close(); } catch (e2) { /* ignore */ }
        resp.close();
        showNotice('warning', 'Cannot preview width', vr0.reason);
        return false;
      }
      firstWidth = vr0.width;
    }

    openFrameSessionWithPort(element, firstWidth, scope, scopeLabel, condition, ch.port1, {
      epoch: epoch,
      viaResponsive: true,
      onNewEpoch: function(nextEp, reason) {
        if (reason === 'nav' && state.frameSession && state.frameSession.port) {
          var s = state.frameSession;
          try {
            s.port.postMessage({
              t: 'epoch',
              epoch: nextEp,
              width: s.width,
              scope: s.scope,
              scopeLabel: s.scopeLabel,
              element: s.element && s.element.isConnected ? serializeElementRef(s.element) : s.elementRef
            });
          } catch (e3) { /* ignore */ }
        }
      }
    });
    return true;
  }

  // ---- Frame-side client session ----

  function clearFrameClientTimers(fc) {
    if (!fc) return;
    for (var i = 0; i < fc.inFlight.length; i++) {
      if (fc.inFlight[i].timer) {
        clearTimeout(fc.inFlight[i].timer);
        fc.inFlight[i].timer = null;
      }
    }
    if (fc.pendingBarrier && fc.pendingBarrier.timer) {
      clearTimeout(fc.pendingBarrier.timer);
      fc.pendingBarrier.timer = null;
    }
    if (fc.pauseEndTimer) {
      clearTimeout(fc.pauseEndTimer);
      fc.pauseEndTimer = null;
    }
  }

  function renderFrameBanner(fc) {
    if (!fc || !fc.active) return;
    if (!fc.bannerEl || !fc.bannerEl.isConnected) {
      var banner = document.createElement('div');
      banner.id = '__devtool-frame-banner';
      banner.setAttribute('data-frame-banner', '1');
      banner.style.cssText = [
        'position: fixed',
        'top: 8px',
        'right: 8px',
        'z-index: ' + SE_Z.critical,
        'display: flex',
        'align-items: center',
        'gap: 8px',
        'padding: 6px 10px',
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.text,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.md,
        'box-shadow: ' + TOKENS.shadow.lg,
        'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        'font-size: 12px',
        'font-weight: 600'
      ].join(';');
      var label = document.createElement('span');
      label.setAttribute('data-frame-banner-text', '1');
      banner.appendChild(label);

      var doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.setAttribute('data-frame-done', '1');
      doneBtn.textContent = 'Done';
      doneBtn.style.cssText = [
        'padding: 2px 8px',
        'font-size: 11px',
        'font-weight: 600',
        'background: ' + TOKENS.colors.primary,
        'color: ' + TOKENS.colors.textInverse,
        'border: none',
        'border-radius: ' + TOKENS.radius.sm,
        'cursor: pointer'
      ].join(';');
      doneBtn.addEventListener('click', function(e) {
        e.stopPropagation();
        if (state.frameClient && state.frameClient.port) {
          try { state.frameClient.port.postMessage({ t: 'done', epoch: state.frameClient.epoch }); } catch (err) { /* ignore */ }
        }
        endFrameClientSession();
      });
      banner.appendChild(doneBtn);

      var mount = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
      if (mount) mount.appendChild(banner);
      fc.bannerEl = banner;
    }
    var txtEl = fc.bannerEl.querySelector('[data-frame-banner-text]');
    if (txtEl) {
      if (fc.paused) {
        txtEl.textContent = FRAME_PAUSED_MSG;
        fc.bannerEl.setAttribute('data-frame-paused', '1');
      } else {
        txtEl.textContent = 'Editing at ' + fc.width + 'px';
        fc.bannerEl.removeAttribute('data-frame-paused');
      }
    }
  }

  function removeFrameBanner(fc) {
    if (fc && fc.bannerEl && fc.bannerEl.parentNode) {
      fc.bannerEl.parentNode.removeChild(fc.bannerEl);
    }
    if (fc) fc.bannerEl = null;
  }

  // Preview selector targets with the same cascade as a real rule edit.
  // The main document retains its own CSSRule identity and history.
  function previewFrameRule(fc, change) {
    var scope = change.scope === 'inline' ? '' : change.scope;
    var value = change.value || change.current, prop = change.property;
    var rule, saved;
    var selector = change.selector || fc.selector, pinned = change.pinned || fc.pinned;
    try {
      if (!queryPageElements(selector).length) throw new Error('No elements match ' + selector);
      if (pinned) {
        walkReadableRules(function(ctx) {
          if (ctx.order === pinned.order && ctx.writtenSelector === pinned.selector &&
              ctx.conditionText === pinned.conditions && ruleInScope(ctx, scope)) rule = ctx.rule;
        });
        if (!rule) throw new Error('The selected rule does not match in this frame.');
      } else rule = selectorMatch(selector, scope).rule;
      saved = captureRuleProps(rule, touchedPropertiesForRuleEdit(prop, value));
      var decl = readRuleDeclForProp(rule, prop);
      rule.style.setProperty(prop, value, change.priority || (decl && decl.priority) || '');
      if (!rule.style.getPropertyValue(prop)) throw new Error('The browser refused this declaration.');
      fc.previewApplied.push({ rule: rule, saved: saved, property: prop });
      if (scopeState(scope)) applyForcedState();
      return true;
    } catch (err) {
      if (saved) restoreRuleProps(rule, saved, prop);
      if (rule) discardEmptyTargetRule(rule);
      showNotice('warning', 'Cannot preview rule', err.message);
      return false;
    }
  }

  // Intermediate scrub and slider positions are local drafts. Restore the
  // exact previous preview before capturing the original for the single op.
  function restoreFrameGesture() {
    var fc = state.frameClient;
    if (!fc || !fc.restoreDraft) return;
    fc.restoreDraft();
    fc.restoreDraft = null;
  }

  function previewFrameGesture(property, values) {
    restoreFrameGesture();
    var fc = state.frameClient;
    if (!fc || fc.paused || fc.fingerprintMismatch || fc.pendingBarrier) return;
    var scope = editScopeLabel();
    if (fc.selector) {
      if (!previewFrameRule(fc, { property: property, value: values[0], scope: scope })) return;
      var preview = fc.previewApplied.pop();
      fc.restoreDraft = function() {
        restoreRuleProps(preview.rule, preview.saved, property);
        discardEmptyTargetRule(preview.rule);
      };
      return;
    }
    var restores = fc.elements.map(function(el, i) {
      var value = values.length === 1 ? values[0] : values[i];
      if (scope !== 'inline') {
        var previous = setScopedValue(el, scope, property, value);
        return function() { setScopedValue(el, scope, property, previous); };
      }
      var saved = captureRuleProps(el, touchedPropertiesForRuleEdit(property, value));
      el.style.setProperty(property, value);
      return function() { restoreRuleProps(el, saved, property); };
    });
    fc.restoreDraft = function() { restores.forEach(function(restore) { restore(); }); };
  }

  function clearFramePreviews(fc) {
    restoreFrameGesture();
    if (!fc || !fc.previewApplied) return;
    state.applyingFramePreview = true;
    try {
      for (var i = fc.previewApplied.length - 1; i >= 0; i--) {
        var p = fc.previewApplied[i];
        if (p.rule) {
          restoreRuleProps(p.rule, p.saved, p.property);
          discardEmptyTargetRule(p.rule);
          continue;
        }
        if (!p.element) continue;
        if (p.scope && p.scope !== 'inline') {
          setScopedValue(p.element, p.scope, p.property, '');
        } else if (p.prevInline) {
          p.element.style.setProperty(p.property, p.prevInline);
        } else {
          clearInlineProperty(p.element, p.property);
        }
      }
      fc.previewApplied = [];
      if (scopeState(state.scope)) applyForcedState();
    } finally {
      state.applyingFramePreview = false;
    }
  }

  function writeFramePreview(fc, el, property, scope, value) {
    if (!fc || !el || !property) return;
    state.applyingFramePreview = true;
    try {
      var found = null;
      for (var i = 0; i < fc.previewApplied.length; i++) {
        var p = fc.previewApplied[i];
        if (p.element === el && p.property === property && p.scope === scope) {
          found = p;
          break;
        }
      }
      if (!found) {
        var prevInline = (scope === 'inline' && el.style) ? el.style.getPropertyValue(property) : '';
        fc.previewApplied.push({ element: el, property: property, scope: scope, prevInline: prevInline });
      }
      if (scope && scope !== 'inline') {
        setScopedValue(el, scope, property, value);
      } else if (value) {
        el.style.setProperty(property, value);
      } else {
        clearInlineProperty(el, property);
      }
    } finally {
      state.applyingFramePreview = false;
    }
  }

  function applyFrameSyncedPreviews(fc, changes) {
    clearFramePreviews(fc);
    fc.syncedChanges = cloneChangesList(changes || []);
    for (var i = 0; i < fc.syncedChanges.length; i++) {
      var ch = fc.syncedChanges[i];
      if (ch.rulePreview) {
        previewFrameRule(fc, ch);
        continue;
      }
      var targetEl = fc.element;
      if (ch.elementRef) {
        var r = resolveElementRef(ch.elementRef, document);
        if (r.status === 'matched') targetEl = r.element;
        else targetEl = null;
      }
      if (targetEl) {
        writeFramePreview(fc, targetEl, ch.property, ch.scope || 'inline', ch.current);
      }
    }
  }

  function pauseFrameSession(fc) {
    if (!fc || !fc.active || fc.paused) return;
    clearFrameClientTimers(fc);
    fc.paused = true;
    // Never roll back on its own: keep existing previews until resync or session end.
    renderFrameBanner(fc);
    showNotice('warning', 'Connection lost', FRAME_PAUSED_MSG);
    fc.pauseEndTimer = setTimeout(function() {
      fc.pauseEndTimer = null;
      if (state.frameClient === fc && fc.active && fc.paused) {
        endFrameClientSession();
      }
    }, FRAME_SESSION_END_AFTER_PAUSE_MS);
  }

  function scheduleFrameResend(fc, item) {
    if (!fc || !fc.active || fc.paused) return;
    if (item.timer) {
      clearTimeout(item.timer);
      item.timer = null;
    }
    var expectedEpoch = fc.epoch;
    if (item.attempts < FRAME_RESEND_DELAYS.length) {
      var delay = FRAME_RESEND_DELAYS[item.attempts];
      item.timer = setTimeout(function() {
        item.timer = null;
        if (!state.frameClient || state.frameClient !== fc || !fc.active || fc.epoch !== expectedEpoch || fc.paused) return;
        item.attempts++;
        try { fc.port.postMessage(item.msg); } catch (e) { /* ignore */ }
        scheduleFrameResend(fc, item);
      }, delay);
    } else {
      // Final wait after the 4s (last) resend before pausing edits
      item.timer = setTimeout(function() {
        item.timer = null;
        if (!state.frameClient || state.frameClient !== fc || !fc.active || fc.epoch !== expectedEpoch || fc.paused) return;
        pauseFrameSession(fc);
      }, FRAME_PAUSE_AFTER_LAST_MS);
    }
  }

  function maybeFlushPendingBarrier(fc) {
    if (!fc || !fc.active || fc.paused || !fc.pendingBarrier || fc.pendingBarrier.sent) return;
    var pb = fc.pendingBarrier;
    for (var i = 0; i < fc.inFlight.length; i++) {
      if (fc.inFlight[i].elementKey === pb.elementKey) {
        return; // still waiting for earlier in-flight ops on this element
      }
    }
    pb.seq = fc.nextSeq++;
    pb.opId = 'bar-' + fc.epoch + '-' + pb.seq + '-' + (fc.opSeq++);
    pb.sent = true;
    pb.attempts = 0;
    pb.msg = {
      t: 'barrier',
      epoch: fc.epoch,
      opId: pb.opId,
      seq: pb.seq,
      action: pb.action,
      property: pb.property,
      element: pb.elementRef
    };
    try { fc.port.postMessage(pb.msg); } catch (e) { /* ignore */ }
    scheduleFrameResend(fc, pb);
  }

  function requestFrameResync() {
    var fc = state.frameClient;
    if (!fc || !fc.active || !fc.port) return false;
    try {
      fc.port.postMessage({ t: 'hello', epoch: fc.epoch });
      return true;
    } catch (e) {
      return false;
    }
  }

  function applySyncMessageToFrame(fc, msg) {
    clearFrameClientTimers(fc);
    fc.inFlight = [];
    fc.pendingBarrier = null;
    fc.paused = false;
    if (msg.width) fc.width = msg.width;
    if (msg.scope) fc.scope = msg.scope;
    if (msg.scopeLabel) fc.scopeLabel = msg.scopeLabel;
    fc.revisions = clonePlainMap(msg.revisions || {});
    fc.elementFloors = clonePlainMap(msg.elementFloors || {});
    if (typeof msg.nextSeq === 'number') {
      fc.nextSeq = msg.nextSeq;
    }
    if (msg.element) {
      fc.refs = msg.elements || [msg.element];
      fc.elements = [];
      fc.selector = msg.selector;
      fc.pinned = msg.pinned;
      fc.refs.forEach(function(ref) {
        var resolved = resolveElementRef(ref, document);
        if (resolved.status === 'matched' && fc.elements.indexOf(resolved.element) < 0) fc.elements.push(resolved.element);
      });
      var missing = Math.max(msg.elementGone || 0, fc.refs.length - fc.elements.length);
      fc.fingerprintMismatch = !!missing;
      if (missing) {
        fc.element = fc.elementRef = null;
        clearFramePreviews(fc);
        var reason = missing + ' of ' + fc.refs.length + ' selected elements could not be matched. ' + FRAME_FINGERPRINT_MISMATCH_MSG;
        showNotice('warning', 'Element mismatch', reason);
        renderFrameBanner(fc);
        fc.bannerEl.querySelector('[data-frame-banner-text]').textContent = reason;
        return;
      }
      fc.element = fc.elements[0];
      fc.elementRef = fc.refs[0];
      if (fc.condition || scopeState(fc.scopeLabel) || fc.elements.length > 1 || fc.selector) {
        if (!state.isOpen) open(fc.element);
        setSelection(fc.elements);
        setScope(scopeKey(fc.scopeLabel));
        var targetButton = state.panel.querySelector('[data-edit-target]');
        if (targetButton) {
          targetButton.disabled = true;
          if (fc.selector) targetButton.textContent = 'Target · ' + fc.selector;
        }
      }
    }
    applyFrameSyncedPreviews(fc, msg.changes || []);
    if (state.isOpen) updateAttachButton();
    renderFrameBanner(fc);
  }

  function onFramePortMessage(ev) {
    var msg = ev && ev.data;
    var fc = state.frameClient;
    if (!msg || !fc || !fc.active) return;

    // New epoch initiated by main window (e.g. after pushState/replaceState/popstate)
    if (msg.t === 'epoch' && msg.epoch && msg.epoch !== fc.epoch) {
      clearFrameClientTimers(fc);
      fc.epoch = msg.epoch;
      fc.nextSeq = 1;
      fc.inFlight = [];
      fc.pendingBarrier = null;
      fc.paused = false;
      if (msg.width) fc.width = msg.width;
      if (msg.scope) fc.scope = msg.scope;
      if (msg.scopeLabel) fc.scopeLabel = msg.scopeLabel;
      renderFrameBanner(fc);
      try { fc.port.postMessage({ t: 'hello', epoch: fc.epoch }); } catch (e) { /* ignore */ }
      return;
    }

    // Ignore any message from an earlier/other epoch.
    if (msg.epoch !== fc.epoch) return;

    if (msg.t === 'sync') {
      applySyncMessageToFrame(fc, msg);
      return;
    }

    // If the frame was paused and the channel answers again, resync from main editor.
    if (fc.paused) {
      requestFrameResync();
      return;
    }

    if (msg.t === 'width') {
      if (fc.pinned && !msg.selector) {
        fc.selector = fc.pinned = null;
        showNotice('info', 'Target changed', 'The pinned rule belongs to another width. Editing selected elements.');
      }
      fc.width = msg.width;
      fc.scope = msg.scope;
      fc.scopeLabel = msg.scopeLabel;
      setScope(msg.scope);
      renderFrameBanner(fc);
      refreshWidths();
      return;
    }
    if (msg.t === 'ack') {
      var idx = -1;
      for (var i = 0; i < fc.inFlight.length; i++) {
        if (fc.inFlight[i].opId === msg.opId) { idx = i; break; }
      }
      if (idx !== -1) {
        var item = fc.inFlight[idx];
        if (item.timer) { clearTimeout(item.timer); item.timer = null; }
        fc.inFlight.splice(idx, 1);
        if (typeof msg.revision === 'number') {
          var prevR = fc.revisions[item.key] || 0;
          if (msg.revision > prevR) fc.revisions[item.key] = msg.revision;
        }
        if (item.msg.members) {
          if (msg.result !== 'applied') {
            showNotice('warning', 'Edit refused', msg.reason || 'The selection changed.');
            requestFrameResync();
          } else item.msg.members.forEach(function(member) {
            var memberKey = elementRefKey(member.ref) + '|' + item.msg.change.property + '|' + item.msg.change.scope;
            fc.revisions[memberKey] = Math.max(fc.revisions[memberKey] || 0, member.base + 1);
          });
        } else if (msg.result === 'stale' || msg.result === 'refused') {
          var elRes = item.msg && item.msg.element ? resolveElementRef(item.msg.element, document) : { status: 'matched', element: fc.element };
          if (elRes.status === 'matched' && elRes.element) {
            writeFramePreview(fc, elRes.element, item.msg.change.property, item.msg.change.scope || 'inline', msg.current || '');
          }
          if (msg.result === 'refused' && msg.reason) {
            showNotice('warning', 'Edit refused', msg.reason);
          }
        } else if (msg.result === 'applied') {
          var elOk = item.msg && item.msg.element ? resolveElementRef(item.msg.element, document) : { status: 'matched', element: fc.element };
          if (elOk.status === 'matched' && elOk.element) {
            writeFramePreview(fc, elOk.element, item.msg.change.property, item.msg.change.scope || 'inline', msg.current);
          }
        }
        if (msg.result === 'applied' && state.isOpen) {
          // Read-only row state. Only the main document owns the queue.
          var accepted = item.msg.change;
          fc.syncedChanges = fc.syncedChanges.filter(function(ch) {
            return ch.property !== accepted.property || ch.scope !== accepted.scope;
          });
          fc.syncedChanges.push({ property: accepted.property, scope: accepted.scope, current: accepted.value });
          updateAttachButton();
        }
        if (fc.lastAcks) fc.lastAcks.push(msg);
      }
      maybeFlushPendingBarrier(fc);
      return;
    }

    if (msg.t === 'barrier-ack') {
      var pb = fc.pendingBarrier;
      if (pb && pb.opId === msg.opId) {
        if (pb.timer) { clearTimeout(pb.timer); pb.timer = null; }
        fc.pendingBarrier = null;
      }
      if (fc.lastBarrierAcks) fc.lastBarrierAcks.push(msg);
      if (msg.result === 'refused' && msg.reason) {
        showNotice('warning', 'Undo refused', msg.reason);
      }
      if (msg.sync) {
        fc.revisions = clonePlainMap(msg.sync.revisions || {});
        fc.elementFloors = clonePlainMap(msg.sync.elementFloors || {});
        if (typeof msg.sync.nextSeq === 'number' && msg.sync.nextSeq > fc.nextSeq) {
          fc.nextSeq = msg.sync.nextSeq;
        }
        applyFrameSyncedPreviews(fc, msg.sync.changes || []);
        if (state.isOpen) updateAttachButton();
      }
    }
  }

  function installFrameNavHooks() {
    if (frameNavHookInstalled) return;
    frameNavHookInstalled = true;

    function onFrameRouteChange() {
      var fc = state.frameClient;
      if (!fc || !fc.active || !fc.port) return;
      var oldEpoch = fc.epoch;
      clearFrameClientTimers(fc);
      fc.inFlight = [];
      fc.pendingBarrier = null;
      try { fc.port.postMessage({ t: 'nav', epoch: oldEpoch }); } catch (e) { /* ignore */ }
    }

    if (window.history) {
      if (typeof window.history.pushState === 'function') {
        var origPush = window.history.pushState;
        window.history.pushState = function() {
          var r = origPush.apply(this, arguments);
          onFrameRouteChange();
          return r;
        };
      }
      if (typeof window.history.replaceState === 'function') {
        var origReplace = window.history.replaceState;
        window.history.replaceState = function() {
          var r = origReplace.apply(this, arguments);
          onFrameRouteChange();
          return r;
        };
      }
    }
    window.addEventListener('popstate', onFrameRouteChange);
  }

  function acceptFramePort(port, initData) {
    initData = initData || {};
    if (state.frameClient && state.frameClient.active) {
      endFrameClientSession();
    }
    if (!port) return null;

    // If condition and candidates were provided, verify matchMedia in this frame.
    if (initData.condition && initData.verifyInFrame) {
      var vr = verifyConditionInWindow(initData.condition, window, initData.candidates || widthCandidatesForCondition(initData.condition));
      if (!vr.ok) {
        try { port.postMessage({ t: 'verify-failed', epoch: initData.epoch, reason: vr.reason }); } catch (e) { /* ignore */ }
        showNotice('warning', 'Cannot preview width', vr.reason);
        return null;
      }
    }

    installFrameNavHooks();
    var fc = {
      active: true,
      epoch: initData.epoch || nextFrameEpoch(),
      width: clampFrameWidth(initData.width || window.innerWidth || 766),
      scope: initData.scope || 'max',
      scopeLabel: initData.scopeLabel || '@media (max-width: ' + (clampFrameWidth(initData.width || 766) + 1) + 'px)',
      condition: initData.condition || '',
      port: port,
      element: null,
      elementRef: initData.element || null,
      fingerprintMismatch: false,
      nextSeq: 1,
      opSeq: 1,
      revisions: {},
      elementFloors: {},
      inFlight: [],
      pendingBarrier: null,
      paused: false,
      pauseEndTimer: null,
      bannerEl: null,
      syncedChanges: [],
      previewApplied: [],
      lastAcks: [],
      lastBarrierAcks: []
    };
    state.frameClient = fc;
    port.onmessage = onFramePortMessage;
    if (typeof port.start === 'function') {
      try { port.start(); } catch (e2) { /* ignore */ }
    }
    renderFrameBanner(fc);
    try { port.postMessage({ t: 'hello', epoch: fc.epoch }); } catch (e3) { /* ignore */ }
    return fc;
  }

  function endFrameClientSession() {
    var fc = state.frameClient;
    if (!fc) return;
    fc.active = false;
    clearFrameClientTimers(fc);
    clearFramePreviews(fc);
    removeFrameBanner(fc);
    if (fc.port) {
      try { fc.port.onmessage = null; } catch (e) { /* ignore */ }
      if (typeof fc.port.close === 'function') {
        try { fc.port.close(); } catch (e2) { /* ignore */ }
      }
    }
    state.frameClient = null;
  }

  function selectFrameElement(el) {
    var fc = state.frameClient;
    if (!fc || !fc.active || !el || el.nodeType !== 1) return false;
    fc.elements = [el];
    fc.refs = [serializeElementRef(el)];
    fc.element = el;
    fc.elementRef = fc.refs[0];
    fc.fingerprintMismatch = false;
    return true;
  }

  function commitFrameEdit(property, value, opts) {
    opts = opts || {};
    var fc = state.frameClient;
    if (!fc || !fc.active) return null;
    if (fc.paused) return null;
    if (fc.fingerprintMismatch) return null;
    if (fc.pendingBarrier) return null;

    var el = opts.element || fc.element || state.selectedElement;
    if (!el || el.nodeType !== 1) return null;
    if (el !== fc.element) {
      fc.element = el;
      fc.elementRef = serializeElementRef(el);
    }

    var scope = opts.scope || fc.scopeLabel || 'inline';
    var grouped = fc.elements && (fc.elements.length > 1 || fc.selector);
    if (grouped && state.isOpen && (state.selection.length !== fc.elements.length ||
        state.selection.some(function(node, i) { return node !== fc.elements[i]; }))) {
      showNotice('warning', 'Selection changed', 'Reopen Show at this width for the new selection.');
      return null;
    }
    var elRef = grouped ? fc.refs[0] : serializeElementRef(el);
    var elKey = elementRefKey(elRef);
    var key = elKey + '|' + property + '|' + scope;

    // base = last heard revision + count of earlier in-flight ops on the same key
    var heardRev = fc.revisions[key] || 0;
    var floor = fc.elementFloors[elKey] || 0;
    if (floor > heardRev) heardRev = floor;
    var earlierOnKey = 0;
    for (var i = 0; i < fc.inFlight.length; i++) {
      if (fc.inFlight[i].key === key) earlierOnKey++;
    }
    var base = heardRev + earlierOnKey;
    var seq = fc.nextSeq++;
    var opId = 'op-' + fc.epoch + '-' + seq + '-' + (fc.opSeq++);

    var orig = opts.original;
    if (orig === undefined) {
      try { orig = rowStyle(el, scope).getPropertyValue(property).trim(); } catch (e) { orig = ''; }
    }

    var msg = {
      t: 'op',
      epoch: fc.epoch,
      opId: opId,
      seq: seq,
      key: key,
      base: base,
      element: elRef,
      change: {
        property: property,
        scope: scope,
        value: value,
        original: orig
      }
    };

    msg.width = fc.condition ? window.innerWidth : fc.width;
    if (grouped) {
      var missing = fc.elements.filter(function(node, i) {
        return !node.isConnected || resolveElementRef(fc.refs[i], document).element !== node;
      }).length;
      var values = opts.values || fc.elements.map(function() { return value; });
      if (missing || values.length !== fc.elements.length || values.some(function(v) {
        return !String(v || '').trim() || (window.CSS && window.CSS.supports && !window.CSS.supports(property, v));
      })) {
        fc.nextSeq--;
        showNotice('warning', 'Cannot preview', missing ? missing + ' selected elements no longer match.' : 'Invalid CSS value.');
        return null;
      }
      msg.members = fc.elements.map(function(node, i) {
        var id = elementRefKey(fc.refs[i]);
        var memberKey = id + '|' + property + '|' + scope;
        return { ref: fc.refs[i], value: values[i],
          original: i === 0 ? orig : rowStyle(node, scope).getPropertyValue(property).trim(),
          base: Math.max(fc.revisions[memberKey] || 0, fc.elementFloors[id] || 0) + earlierOnKey };
      });
      if (fc.selector) {
        if (!previewFrameRule(fc, msg.change)) {
          fc.nextSeq--;
          return null;
        }
      } else fc.elements.forEach(function(node, i) { writeFramePreview(fc, node, property, scope, msg.members[i].value); });
    } else writeFramePreview(fc, el, property, scope, value);

    var item = {
      opId: opId,
      seq: seq,
      key: key,
      base: base,
      elementKey: elKey,
      msg: msg,
      attempts: 0,
      timer: null
    };
    fc.inFlight.push(item);
    try { fc.port.postMessage(msg); } catch (e2) { /* ignore */ }
    scheduleFrameResend(fc, item);
    return { opId: opId, seq: seq, base: base, key: key };
  }

  function sendFrameBarrier(action, opts) {
    opts = opts || {};
    var fc = state.frameClient;
    if (!fc || !fc.active || fc.paused || fc.fingerprintMismatch || fc.pendingBarrier) return false;
    var elRef = opts.element ? serializeElementRef(opts.element) : fc.elementRef;
    if (!elRef) return false;
    fc.pendingBarrier = {
      action: action,
      property: opts.property,
      elementRef: elRef,
      elementKey: elementRefKey(elRef),
      opId: null,
      seq: null,
      sent: false,
      attempts: 0,
      timer: null,
      msg: null
    };
    maybeFlushPendingBarrier(fc);
    return true;
  }

  // Receive the private MessageChannel port from the main window, strictly
  // restricted to the proxy's own origin.
  function installFrameWindowMessageListener() {
    if (frameWindowMsgListenerInstalled) return;
    frameWindowMsgListenerInstalled = true;
    window.addEventListener('message', function(e) {
      if (!e || e.origin !== window.location.origin) return;
      if (!e.data || e.data.__devtool_inspect_channel !== true) return;
      if (!e.ports || !e.ports[0]) return;
      acceptFramePort(e.ports[0], e.data);
    });
  }
  installFrameWindowMessageListener();

  // Export public API. In a proxied page the always-injected bundle carries
  // style-editor-loader.js, whose stand-in is already window.__devtool_style_editor
  // and is the object callers hold: hand it the real API. Loaded on its own
  // (tests, or no loader), publish the API directly.
  var publicApi = {
    open: open,
    close: close,
    toggle: toggle,
    getState: getState,
    getChanges: getChanges,
    getRuleEdits: getRuleEdits,
    applyToRule: applyToRule,
    addToRule: addToRule,
    findSharedRule: resolveRuleEditAction,
    findCandidateRules: findCandidateRulesForSelection,
    revalidateRuleEdits: revalidateRuleEdits,
    getSelection: getSelection,
    setSelection: setSelection,
    addToSelection: addToSelection,
    removeFromSelection: removeFromSelection,
    narrowSelectionToPrimary: narrowSelectionToPrimary,
    showAtThisWidth: showAtThisWidth,
    attachChanges: attachChanges,
    attachStyleEdits: attachStyleEdits,
    isOpen: isOpen,
    startSelection: startSelection,
    createSection: createSection,
    showPanel: showPanel,
    hidePanel: hidePanel,
    discoverCSSVariables: discoverCSSVariables,
    authoredSource: authoredSource,
    authoredSourceFor: authoredSourceFor,
    undo: undo,
    redo: redo,
    // editVariable(name, value, scopeElement, scopeSelector): a token edit,
    // as the CSS Variables rows make it (for scripted callers and tests).
    editVariable: applyVariableEdit,
    // editProperty(property, value): a typed edit through the same path as a
    // row (one history step, every selected element).
    editProperty: function(property, value) { applyInlineStyleEdit(property, value, undefined, undefined, { commitStep: true }); refreshAllRuleEditSlots(); },
    scopeResize: scopeResize,
    getScopedValue: getScopedValue,
    queueResize: queueResize,
    queueRemove: queueRemove,
    queueMultiResize: queueMultiResize,
    // API callers supply the entire scope. Only the Edit menu combines choices.
    setScope: function(value) { return setScope(scopeKey(value)); },
    editScopeLabel: editScopeLabel,
    tokenFor: tokenFor,
    elementContext: elementContext,
    buildVariableUsageMap: buildVariableUsageMap,
    extractComputedStyles: extractComputedStyles,
    ColorPicker: ColorPicker,
    NumericSlider: NumericSlider,
    MultiValueInput: MultiValueInput,
    DropdownControl: DropdownControl,
    FontPicker: FontPicker,
    TextInput: TextInput,
    detectControlType: detectControlType,
    renderControl: renderControl,
    detectReactComponent: detectReactComponent,
    visualTarget: visualTarget,
    renderBoxModel: renderBoxModel,
    serializeProps: serializeProps,
    captureContextHTML: captureContextHTML,
    sendReactPropsToAgent: sendReactPropsToAgent,
    _loadExtension: loadExtension,
    _placeMenu: placeMenu,
    _normaliseCssValue: normaliseCssValue,
    _historyLength: function() { return state.history.length; },
    _css: cssApi,
    _frameSync: {
      chooseWidthCandidates: widthCandidatesForCondition,
      verifyCondition: verifyConditionInWindow,
      hasUnattachedRuleEditMatching: hasUnattachedRuleEditMatching,
      setRuleEditMatcher: function(fn) { ruleEditMatcherOverride = fn || null; },
      makeFingerprint: makeElementFingerprint,
      fingerprintMatches: fingerprintMatches,
      serializeElementRef: serializeElementRef,
      resolveElementRef: resolveElementRef,
      openSessionWithPort: openFrameSessionWithPort,
      acceptPort: acceptFramePort,
      commitEdit: commitFrameEdit,
      sendBarrier: sendFrameBarrier,
      selectElement: selectFrameElement,
      restartEpoch: restartMainEpoch,
      endMainSession: endMainFrameSession,
      endFrameClient: endFrameClientSession,
      requestResync: requestFrameResync,
      getMainSession: function() { return state.frameSession; },
      getFrameClient: function() { return state.frameClient; },
      getNarrowOnly: function() { return state.narrowOnly; },
      getHistory: function() { return state.history.slice(); }
    }
  };
  var lazyStandIn = window.__devtool_style_editor;
  if (lazyStandIn && lazyStandIn.__lazyStub && typeof lazyStandIn.__register === 'function') {
    lazyStandIn.__register(publicApi);
  } else {
    window.__devtool_style_editor = publicApi;
  }

  // Attach the cross-surface design-state listener at module load. Idempotent
  // by guard inside attachDesignStateListener — double-loads of the bundle
  // (e.g. hot-reload) won't double-subscribe.
  attachDesignStateListener();

  // A resize-handle release (transform.js) changed the selected element's
  // size: the box model and the width/height rows show the new values.
  document.addEventListener('devtool:transform-resized', function(e) {
    if (!state.isOpen || !e || !e.detail || e.detail.element !== state.selectedElement) return;
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }
    refreshRowForProperty('width');
    refreshRowForProperty('height');
  });
})();
