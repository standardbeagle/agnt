// The style editor itself: the last part. It loads extensions, publishes
// window.__devtool_style_editor and starts all parts (style-editor/parts.js).
window.__devtool_style_editor_part('editor', [
  'theme', 'state', 'css-syntax', 'color-values', 'number-values', 'shadow-values', 'gradient-values',
  'grid-values', 'kit', 'visual-guards', 'color-picker', 'number-controls', 'font-catalog',
  'font-picker', 'shadow-control', 'gradient-layer', 'gradient-control', 'grid-overlay', 'grid-control',
  'value-controls'
], function(
  theme, state, cssSyntax, colorValues, numberValues, shadowValues, gradientValues, gridValues, kit,
  visualGuards, colorPicker, numberControls, fontCatalog, fontPicker, shadowControl, gradientLayer,
  gradientControl, gridOverlay, gridControl, valueControls
) {
  'use strict';

  var PANEL_DEFAULT_WIDTH = theme.PANEL_DEFAULT_WIDTH;
  var PANEL_MIN_WIDTH = theme.PANEL_MIN_WIDTH;
  var PANEL_MAX_WIDTH = theme.PANEL_MAX_WIDTH;
  var PANEL_NARROW_THRESHOLD = theme.PANEL_NARROW_THRESHOLD;
  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var STRUCTURED_PROPERTIES = valueControls.STRUCTURED_PROPERTIES;
  var ICONS = theme.ICONS;
  var undoLine = kit.undoLine;
  var ui = kit.ui;
  var SHORTHAND_LONGHANDS = cssSyntax.SHORTHAND_LONGHANDS;
  var GRID_OVERLAY_MAX_TRACKS = gridValues.GRID_OVERLAY_MAX_TRACKS;
  var cssApi = visualGuards.cssApi;

  // localStorage key for panel position and width persistence
  var STORAGE_KEY = '__devtool_style_editor_pos';

  // Numeric properties that are commonly scrubbed and keep their range slider visible.
  var ALWAYS_SLIDER_PROPERTIES = {
    'opacity': true,
    'font-weight': true,
    'line-height': true
  };

  var SELECTION_CAP = 200;

  var cssomScratchEl = null;

  function nextHistoryId() {
    return 'h-' + (state.historySeq++);
  }

  function clearInlineProperty(el, prop) {
    if (!el || !el.style || !prop) return;
    el.style.removeProperty(prop);
    if (prop.indexOf('--') !== 0) {
      try { el.style[cssSyntax.cssPropToCamel(prop)] = ''; } catch (e) { /* ignore */ }
    }
    var lhs = SHORTHAND_LONGHANDS && SHORTHAND_LONGHANDS[prop];
    if (lhs && lhs.length) {
      for (var i = 0; i < lhs.length; i++) {
        el.style.removeProperty(lhs[i]);
      }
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
      var utils = kit.getUtils();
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
      xpath: kit.getUtils().generateXPath(element),
      beforeScreenshotId: null,
      changes: [],
      requests: [],
      authoredInline: element.getAttribute('style') || '',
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
    if (primary !== state.selectedElement) {
      clearPanelNotice();
      state.widthProperty = 'padding';
    }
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
    return localPendingChanges();
  }

  function localPendingChanges() {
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
    return total;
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
    var bounds = sel.map(function(el) {
      return el && el.isConnected && el.getBoundingClientRect && el.getBoundingClientRect();
    });
    for (var i = 0; i < sel.length; i++) {
      var el = sel[i], rect = bounds[i];
      if (!rect) continue;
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
      if (i && bounds.some(function(edge) {
        return edge && edge !== rect && edge.right >= rect.left - 12 && edge.left <= rect.right + 12 &&
          edge.bottom >= rect.top - 12 && edge.top <= rect.bottom + 12;
      })) {
        box.style.left = rect.left + 1 + 'px';
        box.style.top = rect.top + 1 + 'px';
        box.style.width = Math.max(0, rect.width - 2) + 'px';
        box.style.height = Math.max(0, rect.height - 2) + 'px';
      }
      if (losses.has(el)) {
        box.dataset.targetOverridden = losses.get(el).selector;
        box.style.border = '2px dashed #d97706';
      }
      container.appendChild(box);
    }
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
    disp.textContent = kit.displayName(primary, selector);
    disp.title = selector || disp.textContent;
  }

  var extensions = Object.create(null);
  var extensionFactories = Object.create(null);
  var extensionLoads = Object.create(null);
  function extensionHost() {
    return {
      load: loadExtension,
      numericSlider: numberControls.NumericSlider, numericUnit: numberValues.parseNumericUnit,
      colorPicker: colorPicker.ColorPicker, tokenSelect: tokenSelect, fontPicker: fontPicker.FontPicker, shadowControl: shadowControl.ShadowControl, fontStatus: fontCatalog.fontStatus,
      bindExtension: function(name, adapter) { return extensionFactories[name](adapter); },
      info: function(message) { kit.showNotice('info', 'Inspect', message); },
      warn: function(message) { kit.showNotice('warning', 'Inspect', message); },
      authoredInline: function(el) { return getLedger(el, true).authoredInline; },
      rgbToHsl: colorValues.rgbToHsl, hslToRgb: colorValues.hslToRgb, encodeColor: colorValues.formatColor,
      copiedChanges: function() {
        return state.changes.filter(function(c) { return c.scope === editScopeLabel(); });
      },
      editableSelection: function() {
        return !state.editTarget && !(state.frameClient && state.frameClient.active) &&
          !getSelection().some(isElementLockedByFrame);
      },
      overlayZ: SE_Z.panel - 1, sheetLabel: sheetLabel, parseColor: colorValues.parseColor, formatColor: colorValues.formatRgbOrRgba,
      scopedOid: scopedOid,
      wins: declarationWins, chooseWidth: chooseWidth,
      specificity: cssSyntax.selectorSpecificity, declaration: readRuleDeclForProp,
      ruleInScope: ruleInScope, selectorForScope: selectorForScope,
      widthRules: function(el, prop, entries, visit) {
        return findWinningRuleForElement(el, prop, '', false, entries, visit).unreadable;
      },
      dragStrip: kit.dragStrip, ui: ui, css: cssApi, groups: cssSyntax.groupSegmentItems, segments: cssSyntax.splitTopLevelCommas,
      readValue: visualGuards.readVisualSourceValue, openGuard: visualGuards.runVisualOpenGuard, emitGuard: visualGuards.runVisualEmitGuard,
      sourceText: sourceText,
      pauseTransitions: function(el, property) {
        return visualGuards.pauseTransitions(el, property, visualGuards.transitionProperties(el));
      },
      probeWouldInterrupt: function(el, property) {
        return visualGuards.probeWouldInterruptAnimation(el, property, visualGuards.transitionProperties(el));
      },
      ruleSentinels: ruleSentinels,
      scopeState: scopeState, forceToken: forceToken, rowStyle: rowStyle,
      baseSelector: function(selector) {
        return cssSyntax.splitSelectorList(selector).every(function(part) { return !!selectorForScope(part.trim(), ''); });
      },
      scopeCondition: scopeCondition, scopeLabel: editScopeLabel, getScoped: getScopedValue, setScoped: setScopedValue,
      // Hover replay reuses forced-state selectors and the scoped rule map.
      flushScoped: flushScoped, containerMatches: containerMatches, hoverCss: pageStateCss, forceAttribute: FORCE_STATE_ATTR, oidAttribute: SCOPE_OID_ATTR,
      change: function(prop) {
        return snapshotLedger([prop], editScopeLabel()).changes.map(function(c) { return c.change; })[0];
      },
      importantDeclaration: function(el, property) {
        return el.style.getPropertyPriority(property) === 'important' || hasAnyImportantRuleForElement(el, property);
      },
      commitPaste: commitPaste,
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
      selection: getSelection, isOpen: isOpen, scope: function() { return state.scope; },
      panel: function() { return state.panel; },
      select: function(el) {
        reselectElement(el, safeGenerateSelector(el), kit.getUtils().generateXPath(el), captureElementScreenshot(el));
      },
      popoverClose: kit.popoverClose, styleIconButton: kit.styleIconButton,
      placeMenu: placeMenu, TOKENS: TOKENS, SE_Z: SE_Z, createSection: kit.createSection,
      safeGenerateSelector: safeGenerateSelector, authoredSourceFor: authoredSourceFor,
      singleClass: singleClass, scanUtilities: scanUtilities,
      walk: walkReadableRules, splitSelectors: cssSyntax.splitSelectorList, escapeIdent: cssSyntax.escapeCssIdent, authored: authoredSource, sheets: allPageStyleSheets,
      longhands: SHORTHAND_LONGHANDS, shorthands: cssSyntax.shorthandsFor,
      normalize: normaliseCssValueViaSheet, color: colorValues.parseColor,
      grid: {
        source: visualGuards.readVisualSourceValue, openGuard: visualGuards.runVisualOpenGuard, emitGuard: visualGuards.runVisualEmitGuard,
        tracks: gridControl.GridTracksControl, trackGuard: gridControl.makeGridGuardOpts, addTrack: gridValues.withGridTrack, sizes: gridValues.parseResolvedTrackSizes, gap: gridValues.readResolvedGapPx,
        overlay: gridOverlay.createGridOverlay, limit: GRID_OVERLAY_MAX_TRACKS
      },
      gradientStopBar: gradientLayer.gradientStopBar,
      detectReactComponent: detectReactComponent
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

  // A clipboard batch shares a single history entry across properties and targets.
  function commitPaste(edits) {
    var subs = [], targets = getSelection();
    edits.forEach(function(edit) {
      applyMultiStyleEdit(targets, edit.property, targets.map(function() { return edit.value; }),
        undefined, undefined, { collect: subs, forceQueue: true });
      refreshRowForProperty(edit.property);
    });
    if (!subs.length) return;
    if (!state.redoing) state.redo = [];
    state.history.push({ id: nextHistoryId(), multi: true,
      paste: { targets: targets, edits: edits }, property: 'paste', scope: editScopeLabel(),
      element: state.selectedElement, subs: subs, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
  }

  window.__devtool_style_editor_ext_register = function(name, factory) {
    var pending = extensionLoads[name];
    if (extensions[name]) return;
    try {
      var api = factory(extensionHost());
      if (!api) throw new Error('Missing extension API');
      extensionFactories[name] = factory;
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

  function openComponentStates(element) {
    if (!element || !element.isConnected) {
      kit.showNotice('warning', 'Check its states', 'The selected element is no longer on the page.');
      return;
    }
    var page = window.__devtool_page;
    var hostDoc = (page && typeof page.doc === 'function' && page.doc()) || element.ownerDocument || document;
    if (typeof element.getRootNode === 'function' && element.getRootNode() !== (element.ownerDocument || hostDoc)) {
      kit.showNotice('warning', 'Check its states', 'Could not build a page selector for an element inside a shadow root.');
      return;
    }
    var utils = kit.getUtils();
    var selector = '';
    try {
      if (utils && typeof utils.generateSelector === 'function') {
        selector = utils.generateSelector(element) || '';
      }
    } catch (e) { selector = ''; }
    var unique = false;
    if (selector) {
      try {
        var hits = (element.ownerDocument || hostDoc).querySelectorAll(selector);
        unique = hits.length === 1 && hits[0] === element;
      } catch (e) { unique = false; }
    }
    if (!unique) {
      kit.showNotice('warning', 'Check its states', 'Could not build a unique CSS selector for this element.');
      return;
    }
    var hostWin = (page && typeof page.win === 'function' && page.win()) || (hostDoc && hostDoc.defaultView) || window;
    var path = '/';
    try {
      var loc = hostWin && hostWin.location;
      var href = (loc && loc.href) || (hostDoc && hostDoc.URL) || window.location.href || '/';
      var u = new URL(href, window.location.href);
      u.searchParams.delete('__devtool_frame');
      if (u.pathname && u.pathname.charAt(0) === '/') path = u.pathname;
    } catch (e) { /* keep / */ }
    var form = document.createElement('form');
    form.method = 'post';
    form.action = '/__agnt/design-library/crawl';
    form.target = '_blank';
    form.style.display = 'none';
    [['do', 'plan'], ['selector', selector], ['path', path]].forEach(function(pair) {
      var input = document.createElement('input');
      input.type = 'hidden';
      input.name = pair[0];
      input.value = pair[1];
      form.appendChild(input);
    });
    (document.body || document.documentElement).appendChild(form);
    try { form.submit(); } finally {
      if (form.parentNode) form.parentNode.removeChild(form);
    }
  }

  function startRedesign(button, tool) {
    var chosen = state.selectedElement, panel = state.panel, label = button.textContent;
    if (!chosen || button.disabled) return;
    var placement = /^grid-(column|row|area)$/.test(tool);
    var root = placement ? chosen.parentElement : chosen;
    var scope = editScopeLabel();
    var focus = tool && { element: chosen }, count, pending;
    // Source lookups can finish while the snapshot is mapping. Compare the
    // edits themselves, including replacements that leave the count unchanged.
    function edits() {
      function key(ch) { return [ch.selector, ch.kind, ch.scope, ch.property, ch.current]; }
      var ledgers = allLedgersWithChanges().concat(narrowOnlyWithChanges());
      return JSON.stringify([ledgers.map(function(l) {
        return [l.selector, l.changes.concat(l.requests || []).map(key)];
      }), pendingRuleEdits().map(key)]);
    }
    function checkHandoff(stage) {
      if (state.selectedElement !== chosen || !panel.isConnected || !button.isConnected ||
          editScopeLabel() !== scope || totalPendingChanges() !== count || edits() !== pending) {
        throw new Error('Inspect changed during ' + stage + '. Open Redesign again.');
      }
      if (focus && (!focus.id || !root.isConnected || (placement && chosen.parentElement !== root))) {
        throw new Error('The selected element moved or was omitted from the snapshot.');
      }
      if (window.__devtool_board.isOpen()) throw new Error('Close the open board before starting a redesign.');
    }
    button.disabled = true;
    Promise.all([loadExtension('board-snapshot'), loadExtension('source').catch(function() { return null; })])
      .then(function(parts) {
        if (tool && (state.selection.length !== 1 || state.editTarget || isPseudoElement(state.scope))) {
          throw new Error('Select one page element without a selector target or pseudo-element to redesign it.');
        }
        if (placement && (!gridControl.gridChild(chosen) || chosen.parentElement !== root)) {
          throw new Error('Grid placement needs a direct child of the same grid container.');
        }
        if (state.selectedElement !== chosen || !button.isConnected || editScopeLabel() !== scope) {
          throw new Error('Selection or scope changed. Open Redesign again.');
        }
        count = totalPendingChanges();
        pending = edits();
        // Keep the force attribute out of the replacement fingerprint.
        // Capture is read-only. Drain the edits only after all refusals.
        applyForcedState(true);
        return parts[0].capture(root, parts[1], function(done, total) {
          button.textContent = 'Mapping styles ' + done + ' of ' + total;
        }, focus, { scope: scope, attached: count, element: chosen });
      }).then(function(doc) {
        checkHandoff('capture');
        var board = window.__devtool_board, indicator = window.__devtool_indicator;
        // Map a snapshot without draining the ledgers. Until the board and
        // panel both accept it, Inspect still owns every edit and undo step.
        if (count && (!indicator || !indicator.addAttachment)) throw new Error('The message panel is unavailable.');
        if (hasUnattachedRuleEdits()) revalidateRuleEdits('attach');
        var batch = count && prepareStyleAttachments(false, true);
        var waits = mappingSends.map(function(send) { return send.complete; });
        if (batch && batch.wait) waits.push(batch.wait.ready);
        return Promise.all(waits).then(function() {
          checkHandoff('attachment');
          if (batch && batch.rules.includedRuleEdits.length !== pendingRuleEdits().length) {
            throw new Error('A pending rule no longer applies. Review changes in Inspect.');
          }
          var added = [];
          try {
            board.open({ doc: doc, dirty: true, focus: focus && { id: focus.id, tool: tool } });
            if (!board.isOpen()) throw new Error('The redesign board did not open.');
            if (batch) batch.publish(function(type, data) {
              var id = indicator.addAttachment(type, data);
              if (!id) throw new Error('The message panel is unavailable.');
              added.push(id);
            });
          } catch (error) {
            if (board.isOpen()) board.close('discard');
            added.forEach(function(id) { indicator.removeAttachment(id); });
            throw error;
          }
          finishClose(true);
          var toast = window.__devtool_toast;
          if (toast && toast.dismissGroup) toast.dismissGroup('inspect');
        });
      }).catch(function(err) {
        if (state.isOpen) applyForcedState();
        kit.showNotice('warning', 'Redesign', err.message);
        if (state.selectedElement === chosen && panel.isConnected) kit.redesignNotice(panel, err.message);
      }).then(function() {
        button.textContent = label;
        button.disabled = false;
        button.dispatchEvent(new CustomEvent('redesign-finished'));
      });
  }

  function templateHint(content, box, element) {
    var api = window.__devtool_provenance;
    if (!api) return;
    api.forElement(element).then(function(markup) {
      if (state.selectedElement !== element || box.parentNode !== content || !box.isConnected) return;
      var hint = api.hintRow(markup);
      if (hint) content.insertBefore(hint, box.nextSibling);
    }).catch(function(error) { console.warn('[Inspect] Template hint unavailable', error.message); });
  }

  function populatePanelContent(panel, element) {
    var content = panel ? panel.querySelector('#__devtool-style-content') : null;
    if (!content) return;
    if (panel._menuObserver && state.boxModelContainer) panel._menuObserver.unobserve(state.boxModelContainer);
    content.innerHTML = '';
    state.sections = [];
    if (!element) return;
    state.boxModelContainer = renderBoxModel(element, scrollToBoxModelInput);
    content.appendChild(state.boxModelContainer);
    templateHint(content, state.boxModelContainer, element);
    // Folding the diagram moves property rows even if the scrollport stays the same size.
    if (panel._menuObserver) panel._menuObserver.observe(state.boxModelContainer);

    var variables = discoverCSSVariables(element);
    var varUsage = buildVariableUsageMap(element, variables);
    var varSection = renderCSSVariablesSection(variables, varUsage);
    if (varSection) {
      content.appendChild(varSection);
    }

    var computedStyles = publicApi.extractComputedStyles(element);
    var computedSections = renderComputedStylesSections(computedStyles);
    var tools = disclosure(computedSections);
    content.insertBefore(tools[0], state.boxModelContainer.nextSibling);
    content.insertBefore(tools[1], isPseudoElement(state.scope) ? content.firstChild : tools[0].nextSibling);
    if (isPseudoElement(state.scope)) content.scrollTop = 0;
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
    clearPanelNotice();
    state.editTarget = null;
    syncPrimaryLedger();
    if (!scopeAvailable(state.scope, activeSelection())) setScope('base');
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
      if (kit.isAgntDOMNode(el)) continue;
      if (list.indexOf(el) === -1) list.push(el);
    }
    if (list.length > SELECTION_CAP) {
      kit.showNotice(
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
    if (kit.isAgntDOMNode(element)) return false;
    if (isInSelection(element)) return true;
    if (state.selection.length >= SELECTION_CAP) {
      kit.showNotice(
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
      kit.showNotice('info', 'Selection narrowed', noticeMsg);
    } else {
      kit.showNotice(
        'info',
        'Selection narrowed',
        'Narrowed selection from ' + prevCount + ' elements to primary (' + kit.displayName(primary, state.selector) + ').'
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
      kit.showNotice('warning', 'Cannot preview', 'No elements match this selector.');
      return false;
    }
    if (activeSelection().concat(targetMembers()).some(hasUnattachedRuleEditMatching)) {
      kit.showNotice('warning', 'Rule edit active', 'Attach or undo the rule edit first');
      return false;
    }
    return openShowAtWidthSession(primary, state.scope, label, condition, opts || {});
  }

  function getSelection() {
    return state.selection.slice();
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
      var vis = visualGuards.readVisualSourceValue(el, property);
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
        var numeric = numberValues.parseNumericUnit(chosen);
        return { mixed: false, mixedUnits: false, commonUnit: numeric ? numeric.unit : null,
          distinctCount: 1, primaryValue: chosen, values: [chosen] };
      }
    }
    if (sel.length <= 1) {
      var singleVal = sel[0] ? readElementPropertyForMulti(sel[0], property) : '';
      var sp = numberValues.parseNumericUnit(singleVal);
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
      var parsed = numberValues.parseNumericUnit(v);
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

  function queryPageElements(selectorStr) {
    if (!selectorStr) return [];
    var nodes;
    try { nodes = document.querySelectorAll(selectorStr); } catch (e) { return []; }
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      if (!kit.isAgntDOMNode(nodes[i])) out.push(nodes[i]);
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
    var actions = state.panel && state.panel.querySelector('[data-style-actions]');
    if (actions) {
      var hidden = !!clipboardReason();
      actions.style.display = hidden ? 'none' : 'flex';
      state.panel.toggleAttribute('data-no-style-actions', hidden);
      state.panel.toggleAttribute('data-generated-box', isPseudoElement(state.scope));
      state.panel.querySelector('[data-palette-float]').style.display = hidden ? 'none' : '';
    }
    var button = state.panel && state.panel.querySelector('[data-edit-target]');
    if (!button) return;
    var target = state.editTarget;
    if (state.frameClient && state.frameClient.selector) {
      button.textContent = scopePrefix() + state.frameClient.selector;
      return;
    }
    button.dataset.editTarget = target ? target.kind : 'elements';
    var name = !target ? 'Selected elements' : target.match ?
      ruleLabel(target.match) + ' · ' + sheetLabel(target.match.sheet, target.match.rule) : target.selector;
    button.textContent = scopePrefix() + name + ' · ' + members.length +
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
    clearPanelNotice();
    applyForcedState();
    updateSelectionOutlines();
    populatePanelContent(state.panel, state.selectedElement);
  }

  function proposedSelectors(candidates) {
    var sel = activeSelection(), el = sel[0], choices = [];
    function add(s) { if (s && choices.indexOf(s) < 0) choices.push(s); }
    function cls(name) { return '.' + cssSyntax.escapeCssIdent(name); }
    var names = Array.prototype.slice.call(el.classList);
    // A generated rule is already disabled on its own. Keep it out of
    // compound suggestions too, unless there is no component class.
    var utilities = new Set();
    candidates.forEach(function(match) {
      if (match.disabledReason && match.disabledReason !== selectorListReason) utilities.add(match.resolvedSelector);
    });
    var components = names.filter(function(name) {
      // Common spacing, colour and radius utilities also occur in mixed sheets.
      return !utilities.has(cls(name)) && !/^(?:-?[pm][xytrbl]?-(?:\d|px$|auto$|\[)|bg-|rounded(?:-|$))/.test(name);
    });
    if (components.length) names = components;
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

  function scopePrefix() {
    return 'Scope · ' + (state.scope === 'base' ? 'Base style' : editScopeLabel()) + ' · ';
  }

  function createScopePicker() {
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.editTarget = 'elements';
    button.dataset.scopePicker = '';
    button.setAttribute('aria-haspopup', 'dialog');
    button.textContent = scopePrefix() + 'Selected elements';
    button.style.cssText = 'flex:1 1 180px;min-width:0;text-align:left;padding:6px;background:transparent;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;overflow-wrap:anywhere;font:500 12px system-ui';
    button.onclick = function() {
      var pop = document.createElement('div');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', 'Edit scope');
      pop.dataset.targetPopover = '';
      ui.popover(pop, 'Edit scope', function() { pop._closeMenu(); button.focus(); }).remove();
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
        b.style.cssText = 'flex:none;text-align:left;font:inherit;color:inherit;cursor:pointer;padding:5px;background:transparent;border:1px solid ' + TOKENS.colors.border + ';border-radius:4px;overflow-wrap:anywhere';
        b.onclick = pick;
        body.appendChild(b);
        return b;
      }
      function hint(b, text) {
        b.appendChild(ui.caption(text)).style.display = 'block';
      }
      var jump = ui.button('Where · state, width or container ↓', function() { firstScope.focus(); });
      jump.style.flex = 'none';
      body.appendChild(jump);
      heading('What to edit');
      hint(option('elements', 'Selected elements', function() { chooseTarget(null); }), 'Edits only these elements');
      heading('A selector');
      var input = document.createElement('input');
      input.style.cssText = ui.control + 'flex:none;font:13px monospace;border:1px solid #79889c;border-left:3px solid ' + TOKENS.colors.primary;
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
      var list = findCandidateRulesForSelection('');
      function lastCandidate(selector) {
        return list.candidates.filter(function(match) {
          return selectorKey(match.resolvedSelector) === selectorKey(selector);
        }).pop();
      }
      function submit() {
        var selector = input.value.trim();
        try { document.querySelectorAll(selector); }
        catch (e) { error.hidden = false; error.textContent = 'Invalid CSS selector'; return; }
        var match = lastCandidate(selector);
        if (match && match.disabledReason) {
          error.hidden = false;
          error.textContent = match.disabledReason;
          return;
        }
        chooseTarget({ kind: 'selector', selector: selector });
      }
      input.onkeydown = function(e) {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
      };
      hint(option('selector', 'Use selector', submit), 'Edit matches of the typed selector');
      proposedSelectors(list.candidates).forEach(function(selector) {
        var match = lastCandidate(selector);
        if (match && match.disabledReason) return;
        hint(option('selector', selector, function() { chooseTarget({ kind: 'selector', selector: selector }); }), 'Edit every match of this selector');
      });
      heading('A rule');
      list.candidates.forEach(function(match) {
        var b = option('rule', ruleLabel(match), function() {
          chooseTarget({ kind: 'rule', selector: match.resolvedSelector, match: match });
        });
        b.style.font = 'bold 12px monospace';
        var active = state.editTarget && (state.editTarget.match ? state.editTarget.match.rule === match.rule :
          state.ruleEdits.some(function(re) { return targetsEdit(re) && re.rule === match.rule; }));
        if (active) {
          b.setAttribute('aria-current', 'true');
          b.style.cssText += ';background:#eef2ff;border-color:#6366f1';
          b.textContent = '✓ ' + b.textContent;
        }
        var location = match.sheetName.replace('a <style> block in the page', '<style> #1').replace(/^the (\d+)\w+ <style> block in the page \(of \d+\)/, '<style> #$1')
          .replace(/ \(occurrence (\d+) of .* in that block\)$/, ' · match $1');
        hint(b, match.disabledReason || 'Changes the ' + match.selector + ' rule for every match');
        hint(b, location);
        b.title = match.disabledReason || match.sheetName;
        if (match.disabledReason) {
          b.disabled = true;
          if (match.disabledReason !== selectorListReason) markGenerated(b, match);
        }
      });
      if (list.unreadable) body.appendChild(ui.caption(list.unreadable + (list.unreadable === 1 ? ' stylesheet' : ' stylesheets') + ' could not be read'));
      var losses = targetLosses();
      if (losses.size) heading('Overridden on');
      losses.forEach(function(loss) {
        body.appendChild(ui.caption(loss.element + ' · ' + loss.selector + ' wins · ' + loss.sheet));
      });
      if (state.frameClient) {
        Array.prototype.forEach.call(body.querySelectorAll('[data-target-kind],input'), function(control) {
          control.disabled = true;
        });
        body.insertBefore(ui.caption('Change the selection or rule in the main window.'), jump.nextSibling);
      }
      heading('Where to apply edits');
      body.appendChild(ui.caption('Choose states together. Choose again to remove. Add one pseudo-element and one condition.'));
      if (state.editTarget && state.editTarget.match) {
        body.appendChild(ui.caption('Changing scope unpins this rule and returns to selected elements.'));
      }
      var firstScope, section, choices;
      scopeOptions(function(value, label, description, reason) {
        var name = value === 'base' ? 'Base' : value.indexOf('clear-') === 0 ? 'Actions' :
          value.indexOf('::') === 0 ? 'Pseudo-elements' : value.charAt(0) === ':' ? 'States' :
          value.indexOf('cq:') === 0 ? 'Containers' : 'Widths';
        if (name !== section) {
          section = name;
          var title = body.appendChild(document.createElement('h4'));
          title.style.cssText = 'margin:4px 0 0;font:600 11px system-ui;color:' + TOKENS.colors.textMuted;
          title.textContent = name;
          choices = body.appendChild(document.createElement('div'));
          choices.dataset.scopeGroup = name;
          choices.style.cssText = 'flex:none;display:grid;gap:4px;grid-template-columns:' +
            (name === 'States' ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)');
        }
        var b = option('condition', label, function() { pickScope(value); button.focus(); });
        choices.appendChild(b);
        b.dataset.scopeChoice = value;
        b.value = value;
        if (!firstScope) firstScope = b;
        if (reason) { b.disabled = true; b.title = reason; }
        if (value === state.scope || scopeParts(scopeState(state.scope)).indexOf(value) >= 0 || value === scopeCondition(state.scope)) {
          b.setAttribute('aria-pressed', 'true');
          b.style.cssText += ';background:#eef2ff;color:#3730a3;border-color:#6366f1';
        }
        if (name === 'States') {
          b.style.cssText += ';text-align:center;border-radius:14px;min-height:28px';
          b.title = description;
          b.setAttribute('aria-description', description);
        } else hint(b, reason || description);
      });
      mountRuleEditDialog(pop, button);
      jump.focus();
      body.scrollTop = 0;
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
    var written = cssSyntax.splitSelectorList(selector).map(function(part) {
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
      if (cssSyntax.splitSelectorList(ctx.resolvedSelector).length !== cssSyntax.splitSelectorList(base).length) return;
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

  function placementText(evidence, map, count) {
    var target = count === 1 ? 'this element' : 'these elements';
    if (!evidence) return "no readable stylesheet styles " + target + "; put it with the component's styles";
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
      ' (the rule that styles ' + target + ')' + (mapped ? ", from the stylesheet's source map" : '');
  }

  function describeLosses(re) {
    re.overrides = re.losingMembers.map(function(el) {
      var winner = findWinningRuleForElement(el, re.property, re.scope, true);
      var inline = !re.scope && el.style.getPropertyValue(re.property) &&
        (!winner.important || el.style.getPropertyPriority(re.property) === 'important');
      return { element: el.id ? '#' + cssSyntax.escapeCssIdent(el.id) : safeGenerateSelector(el),
        selector: inline ? 'inline style' : winner.rule && winner.rule !== re.rule ? winner.selector : 'unknown rule',
        sheet: inline ? 'style attribute' : winner.rule && winner.rule !== re.rule ? winner.sheetName : 'unavailable' };
    });
  }

  function editTargetProperty(property, value, opts) {
    var target = state.editTarget, members = targetMembers();
    var anchor = state.panel.querySelector('[data-edit-target]');
    if (!members.length || members.some(isElementLockedByFrame)) {
      kit.showNotice('warning', 'Cannot preview edit', members.length ? 'A match is open in responsive mode.' : 'No elements match this selector.');
      return;
    }
    function commit(mode) {
      if (target !== state.editTarget) return;
      var match;
      try { match = target.match || selectorMatch(target.selector, ruleScope()); }
      catch (e) { kit.showNotice('warning', 'Cannot preview selector', e.message); return; }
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
        kit.showNotice('warning', 'Cannot preview rule edit', result.reason);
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
      addOption('class', '.' + classes[ci], '.' + cssSyntax.escapeCssIdent(classes[ci]));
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
        kit.showNotice('warning', 'Selection limit reached', noticeRow.textContent);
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
        for (var i = 0; i < labels.length; i++) gradientControl.updateGradientLabel(labels[i]);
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
  // Shortest panel placed clear of a wide selection. Below this the header
  // clips the Quick button and editors lose their first controls.
  var PANEL_CLEAR_H = 480;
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

  function panelBounds(x, width) {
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
    if (x >= (r.right - left) / scale + 8 || x + (width || state.panelWidth) <= (r.left - left) / scale - 8) return bounds;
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
    if (!sheetHeight && state.selectedElement) {
      var r = state.selectedElement.getBoundingClientRect();
      if (r.width > window.innerWidth * 0.7 && r.top - y >= PANEL_CLEAR_H + 8) room = Math.min(room, r.top - y - 8);
    }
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
    var target = state.selectedElement;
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

  // Keep the saved position when clear. Compare full-height placements so
  // moving down never wins just by shrinking the editor to its minimum.
  function avoidElement(pos, element) {
    if (!element || typeof element.getBoundingClientRect !== 'function') return pos;
    var target = element;
    var r = target.getBoundingClientRect();
    var cs = getComputedStyle(target);
    var columns = /grid$/.test(cs.display) && gridValues.parseResolvedTrackSizes(cs.gridTemplateColumns);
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
    if (best.area && r.width > window.innerWidth * 0.7) {
      var bounds = panelBounds(pos.x);
      var below = Math.max(bounds.top, r.bottom + 8);
      if (bounds.bottom - below >= PANEL_CLEAR_H) return clampPosition(pos.x, below);
      if (r.top - 8 - bounds.top >= PANEL_CLEAR_H) return clampPosition(pos.x, bounds.top);
    }
    return pos;
  }

  // Capture a screenshot of the given element's bounding rect via the binary
  // WebSocket pipeline. Returns the context ID synchronously; the actual PNG
  // bytes are sent asynchronously. Falls back to full-page capture when no
  // element is provided. Returns null when capture prerequisites are missing.
  function captureElementScreenshot(element) {
    if (typeof html2canvas === 'undefined') {
      return null;
    }

    var core = kit.getCore();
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
      var rect = element.getBoundingClientRect();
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
    var els = [kit.isDragStripOpen() ? null : state.panel, root.querySelector ? root.querySelector('#__devtool-palette') : null];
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
      if (!el || (el.id && el.id.indexOf('__devtool') === 0) || kit.isAgntDOMNode(el)) return null;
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

      var selector = kit.getUtils().generateSelector(el);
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

      var selector = kit.getUtils().generateSelector(element);
      var xpath = kit.getUtils().generateXPath(element);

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
  function isKeyboardFocus() {
    return keyboardFocus;
  }
  window.addEventListener('keydown', trackFocusInput, true);
  window.addEventListener('pointerdown', trackFocusInput, true);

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
        styleClipboard(action === 'Copy' ? 'choose' : 'paste');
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

    if (isKeyboardFocus()) panel.setAttribute('data-keyboard-focus', '');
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
    var selectMatchingBtn = kit.createTitleButton(ICONS.selectMatching, 'Select matching', function(e) {
      if (e && e.stopPropagation) e.stopPropagation();
      openSelectMatchingChooser(false);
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
      startSelection(reselectElement);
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
    var scope = header.appendChild(createScopeBar());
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
        refreshWidths();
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
          if (content.contains(menu._anchorEl)) revealInPanel(menu._anchorEl, panel);
        } else if (menu._anchorEl && panel.contains(menu._anchorEl)) placeMenu(menu._anchorEl, menu, panel);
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
    attachBtn.onclick = function() { reviewChanges(attachBtn); };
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
        startRedesign(redesign);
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
        loadExtension('figma-export').then(function(api) { api.open(element); }, function() {});
      });
      figma.id = '__devtool-style-figma-btn';
      figma.setAttribute('role', 'menuitem');
      figma.style.textAlign = 'left';
      designMenu.appendChild(figma);
      var statesBtn = ui.button('Check its states', function() {
        openComponentStates(state.selectedElement);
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

    if (anchorEl.cssInput) valueControls.mountEditorCSS(anchorEl, menuEl);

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
      kit.fitSheet(menuEl, cRect);
      menuEl.setAttribute('data-menu-mode', 'sheet');
      Array.prototype.forEach.call(menuEl.querySelectorAll('[data-popover-scroll]'), kit.watchMenuScroll);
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
    kit.watchMenuScroll(menuEl);
    if (body) kit.watchMenuScroll(body);
    return { mode: mode, left: parseFloat(style.left), top: top };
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
    // The observer waits a frame. Fit now so the first paint is final.
    panel._fitHeader();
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
    window.removeEventListener('resize', resizePanel);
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

  // Generate a short scope label for an element (used in CSS variable display)
  function scopeLabel(element) {
    if (!element || element === document.documentElement) return ':root';
    if (element === document.body) return 'body';
    return kit.getUtils().generateSelector(element) || element.tagName.toLowerCase();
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
      if (entry.styleSheet) Object.defineProperty(result[result.length - 1], '_sheet', { value: entry.styleSheet });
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
            styleSheet: rule.parentStyleSheet,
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
    var toggle = container.appendChild(ui.button('Box model', function() {
      toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'));
      refresh();
    }));
    toggle.dataset.boxToggle = '';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.style.cssText += ';height:24px;width:100%;padding:0;border:0;background:transparent;text-align:left';
    container.style.cssText = [
      'padding: 4px ' + TOKENS.spacing.md,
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
      var cs = rowStyle(element);
      var pseudo = isPseudoElement(state.scope) ? scopeState(state.scope) : '';
      var missing = pseudo && (!cs.content || /^(none|normal)$/.test(cs.content) || /^(none|contents)$/.test(cs.display));
      if (pseudo && !caption.parentNode) container.insertBefore(caption, diagram);
      if (!pseudo && caption.parentNode) caption.remove();
      caption.textContent = missing ? 'Box model unavailable for ' + pseudo : pseudo;
      diagram.style.display = missing ? 'none' : '';
      if (missing) return null;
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
    var caption = document.createElement('div');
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
      toggle.textContent = (toggle.getAttribute('aria-expanded') === 'true' ? '▾ ' : '▸ ') +
        'Box model' + (v ? ' · ' + v.width + ' × ' + v.height : ' · ' + caption.textContent);
      if (!v) return;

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
      'filter','backdrop-filter','transition','animation','animation-name','clip-path','mask-image','mask-size','mask-position','mask-repeat','mask-mode','mask-composite','mix-blend-mode','background-blend-mode','isolation'].forEach(function(prop) {
      add(prop, null, prop === 'position' ? 'static' : prop === 'opacity' ? '1' :
        /^(top|right|bottom|left)$/.test(prop) ? 'auto' : /^grid|transition|animation/.test(prop) ? 'none' : '');
    });
    if (gridControl.gridChild(element)) {
      ['grid-column', 'grid-row', 'grid-area'].forEach(function(prop) {
        add(prop, 'Layout', 'auto');
        if (!/^(auto\s*\/\s*)*auto$/.test(seen[prop].value)) seen[prop].isDefault = false;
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
    var active = controlContainer.getRootNode().activeElement;
    if (!state.undoing && !state.redoing && active && controlContainer.contains(active) &&
        (state.editTarget || (state.fieldEdit === property && rowEl.getAttribute('data-mixed') !== '1' &&
          active.matches('input[type=number], input[type=range]')))) return;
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
    var freshControl = valueControls.renderControlForRow(property, liveValue, function(newValue, opts) {
      editFromField(property, newValue, opts, true);
    }, multiInfo);
    controlContainer.appendChild(freshControl);
    syncRowSliderVisibility(rowEl);
    if (rowEl && rowEl.querySelector) {
      var ruleSlot = rowEl.querySelector('[data-rule-edit-slot]');
      if (ruleSlot) populateRuleEditSlot(ruleSlot, property);
    }
  }

  // Apply an edit made in a row's own control. The refreshes it causes leave
  // the number field or slider in use alone (refreshRowForProperty).
  function editFromField(property, value, opts, refresh) {
    var outer = state.fieldEdit;
    state.fieldEdit = property;
    try {
      applyInlineStyleEdit(property, value, undefined, undefined, opts);
      if (refresh || state.selection.length > 1) refreshRowForProperty(property);
    } finally {
      state.fieldEdit = outer;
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

  // resolveNested turns a nested selector into the one it means: "&"
  // stands for the parent, and a selector without "&" is a descendant of
  // it (CSS Nesting). A parent list becomes :is(...).
  function resolveNested(written, parentSel) {
    var parent = cssSyntax.splitSelectorList(parentSel).length > 1 ? ':is(' + parentSel + ')' : parentSel;
    return cssSyntax.splitSelectorList(written).map(function(part) {
      part = part.trim();
      if (part.indexOf('&') >= 0) return part.split('&').join(parent);
      return parent + ' ' + part;
    }).join(', ');
  }

  // Authored values and rule actions use the same resolved selector and cascade.
  function findAuthored(element, property, scope) {
    var match = findWinningRuleForElement(element, property, scope, true);
    // Even a readable match may lose to a declaration we cannot inspect.
    if (match.unreadable) return { selector: '', unreadable: match.unreadable, unreadableHrefs: match.unreadableHrefs };
    if (!match.rule) return null;
    var src = buildRuleSourceSnapshot(match, property, match.value, match.priority);
    // Keep CSSOM identity local (source mapping reads it). Never serialized.
    Object.defineProperty(src, '_rule', { value: match.rule });
    var count = queryPageElements(match.resolvedSelector).length;
    if (count > 1) src.shared = count - 1;
    return src;
  }

  function isPseudoElement(scope) {
    return !!pseudoBox(scope);
  }

  function pseudoBox(scope) {
    var part = scopeState(scope);
    var index = part.indexOf('::');
    return index < 0 ? '' : part.slice(index);
  }

  function rowStyle(el, scope) {
    if (scope === undefined) scope = state.scope;
    return isPseudoElement(scope) ? getComputedStyle(el, pseudoBox(scope)) : getComputedStyle(el);
  }

  function ruleScope() {
    var label = editScopeLabel();
    return label === 'inline' ? '' : label;
  }

  // Strip only a direct state on the subject compound. An ancestor state,
  // :not(:hover), or another interactive state cannot stand in for it.
  function selectorForScope(part, scope, mode) {
    var required = scopeParts(scopeState(scope));
    var depth = 0, quote = '', start = 0, out = '', found = '';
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
          var token = m[0].toLowerCase(), index = required.indexOf(token);
          if (depth || (index < 0 && mode !== 'discover')) return '';
          if (token.indexOf('::') === 0 && i + token.length !== part.length) return '';
          if (index >= 0) required.splice(index, 1);
          found += token;
          if (i === start) out += '*';
          i += m[0].length - 1;
          continue;
        }
      }
      out += c;
    }
    // Preview includes declarations for subsets of the forced states.
    // Source ownership always requires the entire subject compound.
    if (mode === 'discover') return !found || isSelectorScope(found) ? out : '';
    if (mode === 'preview') return found && !required.some(isBoxToken) ? out : '';
    return required.length ? '' : out;
  }

  function scopeSelectorForRule(ctx, scope) {
    return cssSyntax.splitSelectorList(ctx.resolvedSelector).map(function(part) {
      return selectorForScope(part.trim(), scope);
    }).filter(Boolean).join(', ');
  }

  function ruleInScope(ctx, scope) {
    var target = scope.charAt(0) === '@' ? cssSyntax.normalizeCondition(scopeCondition(scope)) : '';
    var matched = !target;
    for (var i = 0; i < ctx.conditions.length; i++) {
      var cond = ctx.conditions[i];
      if (cond.kind === 'layer' || (cond.kind === 'supports' && cond.active)) continue;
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
  function tokensFor(property, board) {
    var el = board ? board.selectedElement() : state.selectedElement;
    if (!el) return [];
    var vars = [];
    if (board) {
      for (var name in board.tokens) {
        if (board.tokens[name]) vars.push({ name: name, value: board.tokens[name] });
      }
    } else {
      try { vars = discoverCSSVariables(el); } catch (e) { vars = []; }
    }
    var isColorProp = /colou?r$|^fill$|^stroke$/.test(property);
    var hint = null;
    for (var h = 0; h < TOKEN_HINTS.length; h++) {
      if (TOKEN_HINTS[h][0].test(property)) { hint = TOKEN_HINTS[h][1]; break; }
    }
    if (!isColorProp && !hint) return [];
    var out = [];
    for (var i = 0; i < vars.length; i++) {
      var v = vars[i];
      if (isColorProp ? !colorValues.looksLikeColor(v.value) : (colorValues.looksLikeColor(v.value) || !hint.test(v.name))) continue;
      out.push(v);
    }
    return out;
  }

  // tokenSelect: a compact menu of fitting tokens for a row; choosing one
  // applies var(--token). Null when the page has none that fit.
  function tokenSelect(property, onPick, board) {
    var toks = tokensFor(property, board);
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

  function revertLabel(ch) {
    var action = window.__devtool_style_descriptions.revert(ch, ch.selector);
    return 'revert: ' + (ch.fixedNote || action.guidance || ch.property + ' on ' + ch.selector + ' → ' + action.current) +
      (ch.scope && ch.scope !== 'inline' ? ' · ' + ch.scope : '');
  }

  // tokenFor names the design token (CSS custom property in scope on the
  // element) whose value equals `value` and fits the property: a colour
  // property only takes a colour token, and a name that suits the property
  // (--space-4 for padding) wins over one that only shares the value.
  // Ties carry each name and its evidence, never an arbitrary winner.
  function tokenFor(element, value, property, scope, originalSource) {
    if (!element || !value || /var\(/.test(value)) return '';
    var want = normalizeTokenValue(value);
    if (!want) return '';
    var vars = [];
    try { vars = discoverCSSVariables(element); } catch (e) { vars = []; }
    var isColorProp = property ? /colou?r$|^fill$|^stroke$/.test(property) : colorValues.looksLikeColor(value);
    var hint = null;
    for (var h = 0; property && h < TOKEN_HINTS.length; h++) {
      if (TOKEN_HINTS[h][0].test(property)) { hint = TOKEN_HINTS[h][1]; break; }
    }
    var computed = getComputedStyle(element);
    var candidates = vars.filter(function(v) {
      if (normalizeTokenValue(v.value) !== want || isColorProp !== colorValues.looksLikeColor(v.value)) return false;
      var resolved = computed.getPropertyValue(v.name).trim();
      return !resolved || normalizeTokenValue(resolved) === want;
    });
    if (!candidates.length) return '';
    var source = originalSource || authoredSourceFor(element, property, scope === 'inline' ? '' : scope);
    var uses = Object.create(null);
    function record(value, where) {
      var ref = /^var\(\s*(--[\w-]+)\s*(?:,|\))/.exec(value || '');
      if (!ref) return;
      var usage = uses[ref[1]] || (uses[ref[1]] = { siblings: 0 });
      if (where === 'sibling') usage.siblings++;
      else usage[where] = true;
    }
    record(source && source.value, 'here');
    if (candidates.length > 1 && (!scope || scope === 'inline')) {
      for (var parent = element.parentElement; parent; parent = parent.parentElement) {
        record(parent.style.getPropertyValue(property), 'ancestor');
      }
      var siblings = element.parentElement ? element.parentElement.children : [];
      for (var j = 0; j < siblings.length; j++) {
        if (siblings[j] !== element) record(siblings[j].style.getPropertyValue(property), 'sibling');
      }
    }
    var names = [], definitions = [], bestScore = -1;
    candidates.forEach(function(v) {
      var site = v.definition || {}, usage = uses[v.name] || {};
      var family = hint && hint.test(v.name);
      var spacing = /^(padding|margin|gap|row-gap|column-gap)/.test(property) &&
        /^--(space|spacing|gap|gutter|pad|padding|margin)(-|$)/.test(v.name);
      var sameSheet = v._sheet && source && source._rule && source._rule.parentStyleSheet === v._sheet;
      var score = usage.here ? 5 : usage.siblings || usage.ancestor ? 4 : sameSheet && family ? 3 :
        spacing ? 2 : family ? 1 : 0;
      if (score < bestScore) return;
      if (score > bestScore) { names = []; definitions = []; bestScore = score; }
      names.push(v.name);
      var definition = { value: v.value, selector: site.selector || 'definition unavailable', sheet: site.sheet || '' };
      var facts = [];
      if (usage.siblings) facts.push('used by ' + usage.siblings + (usage.siblings === 1 ? ' sibling' : ' siblings'));
      if (usage.ancestor) facts.push('used by an ancestor');
      if (sameSheet) facts.push('same stylesheet');
      if (facts.length) definition.evidence = facts.join(', ');
      definitions.push(definition);
    });
    if (!isColorProp && hint && bestScore === 0) return '';
    return names.length > 1 ? { names: names, definitions: definitions, count: names.length } : names[0] || '';
  }

  function sourceText(element) {
    return element.textContent || '';
  }

  // elementContext: what a coding assistant greps for to find the element.
  function elementContext(element) {
    if (!element || !element.tagName) return null;
    var text = sourceText(element).replace(/\s+/g, ' ').trim();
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

  function matchesSelectorSafe(el, selector) {
    if (!el || el.nodeType !== 1 || !selector) return false;
    var parts = cssSyntax.splitSelectorList(selector);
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
      return { kind: 'media', label: '@media ' + cssSyntax.normalizeCondition(mCond), active: mActive, isContainer: false };
    }
    if (/ContainerRule/i.test(ctorName) || /^@container\b/i.test(cssTxt)) {
      var name = r.containerName || '';
      var query = cssSyntax.normalizeCondition(r.containerQuery || r.conditionText || cssTxt.split('{')[0].replace(/^@container\s+/i, ''));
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
    var unreadable = 0, unreadableHrefs = [];
    function blocked(sheet) {
      unreadable++;
      if (sheet.href && unreadableHrefs.indexOf(sheet.href) < 0) unreadableHrefs.push(sheet.href);
    }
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
          try { imported = r.styleSheet.cssRules; } catch (e) { blocked(r.styleSheet); continue; }
          // An @import with a media list acts like an @media around the sheet.
          var importActive = !condition || !window.matchMedia || window.matchMedia(condition).matches;
          visit(imported, r.styleSheet, condition ? condParts.concat([{ kind: 'media',
            label: '@media ' + cssSyntax.normalizeCondition(condition), active: importActive, isContainer: false }]) : condParts,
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
      try { rules = sheet.cssRules; } catch (e) { blocked(sheet); continue; }
      if (rules) visit(rules, sheet, [], true, false, '');
    }
    return { unreadable: unreadable, unreadableHrefs: unreadableHrefs };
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
    var shorthands = cssSyntax.shorthandsFor(property);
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
    return (cssSyntax.compareSpecificity(candidate.spec, previous.spec) || (candidate.order - previous.order)) >= 0;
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
      var parts = cssSyntax.splitSelectorList(ctx.resolvedSelector);
      var strongest = null;
      var writtenParts = ctx.parentSelector ? cssSyntax.splitSelectorList(ctx.writtenSelector) : parts;
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p].trim();
        var test = selectorForScope(part, scope);
        if (!test || !matchesSelectorSafe(element, test)) continue;
        var spec = cssSyntax.selectorSpecificity(part);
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
      return { none: true, unreadable: walkInfo.unreadable, unreadableHrefs: walkInfo.unreadableHrefs };
    }
    best.unreadable = walkInfo.unreadable;
    best.unreadableHrefs = walkInfo.unreadableHrefs;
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
      var parts = cssSyntax.splitSelectorList(ctx.resolvedSelector);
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
    return props.length === 1 || [props[0]].concat(cssSyntax.shorthandsFor(props[0])).some(function(prop) {
      var allowed = SHORTHAND_LONGHANDS[prop] || [];
      return props.every(function(k) { return k === prop || allowed.indexOf(k) >= 0; });
    });
  }

  // Rule actions need the same synchronous evidence even before source loads.
  function scanUtilities() {
    var rules = [], byRule = new Map(), sheets = new Map();
    var infoRead = walkReadableRules(function(ctx) {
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

    return { rules: rules, byRule: byRule, sheets: sheets, unreadable: infoRead.unreadable };
  }

  function isReset(match) {
    return /^(?:\*|::?before|::?after)(?:\s*,\s*(?:\*|::?before|::?after))+$/.test(match.rule.selectorText);
  }

  function markGenerated(line, match) {
    line.style.cssText += ';color:#64748b;border:1px dashed #94a3b8;border-radius:5px;cursor:default';
    line.appendChild(ui.caption(isReset(match) ? 'reset — edit on element' : 'utility — edit on element')).style.cssText +=
      ';display:inline-block;background:#f1f5f9;border-radius:10px;padding:1px 6px';
  }

  var selectorListReason = 'Editing this selector list would change every branch. Edit the selected elements instead.';
  function ruleEditReason(match, scan) {
    var ctx = scan.byRule.get(match.rule);
    if (!ctx) return '';
    var info = scan.sheets.get(ctx.sheet);
    if (info.marker && isReset(match) && Array.prototype.some.call(match.rule.style, function(key) { return /^--tw-/.test(key); })) return 'Generated reset rule. Edit the element instead.';
    // Nesting wraps a parent list in :is() during resolution. Inspect
    // authored selectors up the chain before touching the page rule.
    if (!isTargetSheet(ctx.sheet)) {
      for (var rule = ctx.rule; rule; rule = rule.parentRule) {
        if (rule.selectorText && cssSyntax.splitSelectorList(rule.selectorText).length > 1) return selectorListReason;
      }
    }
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
      candidate.disabledReason = ruleEditReason(candidate, scan);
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
        disabledReason: ruleEditReason(firstMatch, scanUtilities()),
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
      return null;
    }
  }

  // A dormant selector or condition cannot affect computed style. In that
  // case check the declaration against the other rules in the target scope.
  function checkRuleInScope(scope, rule, property, value, priority, members, kept, original) {
    if (!scope) return runToggleCheckOnRule(rule, property, value, priority, members, kept, original);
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
      var result = runToggleCheckOnRule(rule, property, value, priority, live, [], original);
      // Inactive conditions and forced states use only the readable
      // cascade. Never report those as a complete live check.
      return { effective: effective.concat(result.effective), losing: losing.concat(result.losing),
        partial: !!(effective.length || losing.length) };
    } finally {
      lifted.forEach(function(item) { setScopedValue(item.el, scope, property, item.value); });
    }
  }

  // Removing the declaration can reveal an identical, weaker fallback.
  // Change its value in place at the same priority instead. Try a concrete
  // sentinel as well as initial, since the edit may itself be the initial value.
  function ruleSentinels(property, value) {
    var test = document.createElement('div').style;
    var candidates = ['17px', '23px', 'rgb(1, 2, 3)', '0.37', '1', 'block', 'hidden', 'solid', 'translateX(17px)'];
    for (var i = 0; i < candidates.length; i++) {
      test.setProperty(property, candidates[i]);
      var accepted = test.getPropertyValue(property);
      if (accepted && accepted !== value) return [accepted, 'initial'];
    }
    return ['initial'];
  }

  function runToggleCheckOnRule(rule, property, value, priority, members, keepOverrideSet, original) {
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

    var saved = rule.style.getPropertyValue(property) || value;
    var savedPriority = rule.style.getPropertyPriority(property) || priority || '';
    var resume = [];
    try {
      live.forEach(function(el) {
        if (!/^transition(?:-|$)/.test(property)) {
          resume.push(visualGuards.pauseTransitions(el, property, visualGuards.transitionProperties(el)));
        }
      });
      var afterVals = live.map(function(el) { return readComputedForToggle(el, property); });
      var changed = [];
      var probes = ruleSentinels(property, saved);
      // A property-specific keyword may have no generic non-initial probe.
      if (original && original !== saved) probes.unshift(original);
      for (var p = 0; p < probes.length; p++) {
        rule.style.setProperty(property, probes[p], savedPriority);
        for (var b = 0; b < live.length; b++) {
          if (changed[b]) continue;
          var measured = readComputedForToggle(live[b], property);
          changed[b] = afterVals[b] !== null && measured !== null && measured !== afterVals[b];
        }
        if (changed.every(Boolean)) break;
      }
      live.forEach(function(el, index) {
        (changed[index] ? effective : losing).push(el);
      });
    } finally {
      rule.style.setProperty(property, saved, savedPriority);
      resume.forEach(function(restore) { restore(); });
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
    var message = ruleLabel(ruleMatch) + ' matches ' + matched.length + (matched.length === 1 ? ' element' : ' elements') + ' on this page' +
      (tagList ? (' (' + tagList + ')') : '') + (matched.length === 1 ? '. Change it?' : '. Change all of them?');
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

  function showRuleLosingBanner(property, newValue, losingMembers, totalSelected, rule, scope) {
    var check = { property: property, losingMembers: losingMembers, rule: rule, scope: scope };
    describeLosses(check);
    var unknown = check.overrides.filter(function(loss) { return loss.selector === 'unknown rule'; }).length;
    var known = losingMembers.length - unknown;
    var group = ' of ' + totalSelected + (state.editTarget ? ' matching' : ' selected') +
      (totalSelected === 1 ? ' element' : ' elements');
    var msg = known ? 'Another rule wins on ' + known + group : '';
    if (unknown) msg += (known ? ', and we could not verify that this rule wins on ' : 'Could not verify that this rule wins on ') +
      unknown + (known ? ' more' : group);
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
    var header = state.panel.querySelector('[data-inspect-header]');
    header.insertBefore(banner, header.firstChild);
    header.scrollTop = 0;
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
      kit.showNotice('warning', 'Frame session open', 'Rule edits are disabled while editing in responsive mode.');
      return { ok: false, reason: 'frame-locked' };
    }
    if (!ruleMatch || !ruleMatch.rule || !ruleMatch.rule.style) {
      return { ok: false, reason: 'no-rule' };
    }
    if (hasUnattachedRuleEdits()) {
      revalidateRuleEdits('edit');
    }
    var scan = scanUtilities();
    var disabledReason = ruleEditReason(ruleMatch, scan);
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
      kit.showNotice('warning', 'Cannot preview rule edit', 'Invalid value for ' + property + '.');
      return { ok: false, reason: 'invalid-value' };
    }

    var existingRe = null;
    for (var ei = 0; ei < state.ruleEdits.length; ei++) {
      var candRe = state.ruleEdits[ei];
      if (candRe && !candRe.attached && !candRe.converted && candRe.rule === rule && candRe.property === property) {
        if (candRe.scope !== scope) {
          kit.showNotice('warning', 'Rule already edited', 'Attach or undo the edit to ' + ruleLabel(candRe) + ' first.');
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

    var reload = !existingRe && !scope && !opts.targeted && !newRule &&
      inlineRuleSnapshot(loc.sheet, rule);

    // Apply in place on the CSSRule itself (never a scoped copy rule).
    rule.style.setProperty(property, newValStr, priority);

    // Run synchronous toggle check on selected members.
    var toggleRes = checkRuleInScope(scope, rule, property, newValStr, priority, sel, keepOverrideEls, beforeVal);
    var effectiveMembers = toggleRes.effective;
    var losingMembers = toggleRes.losing;

    clearRuleLosingBanner();
    if (losingMembers.length > 0) {
      showRuleLosingBanner(property, newValStr, losingMembers, sel.length, rule, scope);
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
        reload: reload,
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
      re.placement = placementText(evidence, null, re.matches);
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
            if (p && p.tagName === 'STYLE' && !kit.isAgntDOMNode(p)) needImmediate = true;
            continue;
          }
          if (m.type === 'attributes') {
            var t = m.target;
            if (t && t.tagName === 'STYLE' && !kit.isAgntDOMNode(t)) needImmediate = true;
            else if (t && t.tagName === 'LINK') {
              if (t.sheet) needImmediate = true;
              watchLink(t);
            }
            continue;
          }
          if (m.type === 'childList') {
            if (m.target && m.target.tagName === 'STYLE' && !kit.isAgntDOMNode(m.target)) {
              needImmediate = true;
            }
            for (var r = 0; r < m.removedNodes.length; r++) {
              var rn = m.removedNodes[r];
              if (rn && rn.nodeType === 1 && (rn.tagName === 'STYLE' || rn.tagName === 'LINK') && !kit.isAgntDOMNode(rn)) {
                needImmediate = true;
              }
            }
            for (var a = 0; a < m.addedNodes.length; a++) {
              var an = m.addedNodes[a];
              if (!an || an.nodeType !== 1 || kit.isAgntDOMNode(an)) continue;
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

  // Reassigning the same <style> text creates new CSSRule objects. Only
  // follow the same top-level slot on that very node, never a selector match.
  function inlineRuleSnapshot(sheet, rule) {
    var node = sheet.ownerNode;
    if (!node || node.tagName !== 'STYLE') return null;
    var index = Array.prototype.indexOf.call(sheet.cssRules, rule);
    if (index < 0) return null;
    return { node: node, text: node.textContent, media: node.media,
      index: index, css: rule.cssText, sheet: sheet };
  }

  function recoverInlineRule(re) {
    var snap = re.reload;
    if (!snap) return false;
    var node = snap.node, sheet = node.sheet;
    if (!sheet || sheet === snap.sheet || node.textContent !== snap.text ||
        node.media !== snap.media || fingerprintSheet(sheet) !== re.sheetFingerprint) return false;
    var rule = sheet.cssRules[snap.index];
    if (!rule || rule.cssText !== snap.css || !isRuleInDocument(rule)) return false;
    rule.style.setProperty(re.property, re.current, re.priority);
    snap.sheet = sheet;
    re.rule = rule;
    state.history.forEach(function(entry) {
      if (entry.ruleEditId !== re.id) return;
      entry.subs.forEach(function(sub) {
        if (sub.type !== 'ruleEdit') return;
        sub.rule = sub.ruleMatchSnap.rule = rule;
        sub.ruleMatchSnap.sheet = sheet;
      });
    });
    return true;
  }

  function isRuleEditStillValid(re) {
    if (!re || !re.rule || !re.rule.style) return false;
    var loc = isRuleInDocument(re.rule);
    if (!loc) return false;
    if (scopeSelectorForRule(loc, re.scope) !== re.resolvedSelector) return false;
    var curSel = cssSyntax.normSelectorText(loc.writtenSelector);
    if (curSel !== cssSyntax.normSelectorText(re.selector)) return false;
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
            ledger.changes[ci].token = tokenFor(el, re.current, re.property, re.scope, re.source);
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
            token: tokenFor(el, re.current, re.property, re.scope, re.source),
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
    kit.showNotice('warning', 'Stylesheet reloaded', noticeMsg);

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
      if (!isRuleEditStillValid(re) && !recoverInlineRule(re)) {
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
        var rowInput = state.panel ? state.panel.querySelector('[data-property-control="' + property + '"] :is(input, textarea)') : null;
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
      body.appendChild(ui.caption('Click an editable rule to set it as the edit target'));
      var list = cascadeEntries(state.selectedElement, property);
      var scan = scanUtilities();
      if (!list.entries.length) body.textContent = 'No matching readable declarations.';
      list.entries.forEach(function(item, index) {
        var disabledReason = item.rule && ruleEditReason(item, scan);
        var eligible = item.rule && item.scope === ruleScope() &&
          !disabledReason && !isAnySelectionFrameLocked();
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
        if (disabledReason) {
          line.title = disabledReason;
          if (disabledReason !== selectorListReason) markGenerated(line, item);
        }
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

  function scopeParts(scope) {
    return scope.match(/::?[\w-]+/g) || [];
  }

  function isBoxToken(part) { return part.indexOf('::') === 0; }

  function isSelectorScope(scope) {
    if (!scope || scope.charAt(0) !== ':') return false;
    var parts = scopeParts(scope);
    if (parts.join('') !== scope || (parts.indexOf(':disabled') >= 0 && parts.indexOf(':focus-visible') >= 0)) return false;
    return parts.every(function(part, i) {
      return /^:(hover|focus-visible|active|focus-within|checked|disabled|:before|:after)$/.test(part) &&
        parts.indexOf(part) === i && (!isBoxToken(part) || i === parts.length - 1);
    });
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
    if (key.indexOf('mq:') === 0) return '@media ' + cssSyntax.normalizeCondition(key.slice(3));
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
          if ((m = re.exec(r.conditionText))) add(m[1], m[2], m[3], cssSyntax.normalizeCondition(r.conditionText));
          var rr = /\(width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\)/g;
          if ((m = rr.exec(r.conditionText))) add(m[1].charAt(0) === '<' ? 'max' : 'min', m[2], m[3], cssSyntax.normalizeCondition(r.conditionText));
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
        if (pseudo && !isBoxToken(pseudo)) {
          selector += ', ' + base + '[' + FORCE_STATE_ATTR + '="' + forceToken(label) + '"]' + pseudoBox(label);
        }
        css += wrapScope(label, selector + ' { ' + body + '}');
      }
    }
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
  function applyForcedState(suspend) {
    var sel = suspend ? [] : targetMembers();
    var label = editScopeLabel();
    var force = scopeState(label) && !isBoxToken(scopeState(label));
    var prev = document.querySelectorAll('[' + FORCE_STATE_ATTR + ']');
    for (var i = 0; i < prev.length; i++) {
      if (sel.indexOf(prev[i]) === -1 || !force) prev[i].removeAttribute(FORCE_STATE_ATTR);
    }
    var forcedCss = '';
    if (sel.length > 0 && force) {
      for (var j = 0; j < sel.length; j++) {
        sel[j].setAttribute(FORCE_STATE_ATTR, forceToken(label));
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
      var box = /^(width|height)$/.test(k) ? rowStyle(el).boxSizing || 'unknown' : '';
      var token = info.tokens && info.tokens[k] ? info.tokens[k] : (k === 'transform' ? null : tokenFor(el, info.props[k], k, label));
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
        if (info.layersOff.length) ch.layersOff = shadowValues.cloneLayersOff(info.layersOff);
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
          fixedList.push(kit.displayName(item.element, ledger.selector) + ' (' + fParts.join(', ') + ')');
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
      kit.showNotice(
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
        snap.originals[key] = { value: o.value, rendered: o.rendered, matchesSource: o.matchesSource, capturedWidth: o.capturedWidth, scopeElement: o.scopeElement, inline: o.inline, source: o.source,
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
  function queueRequests(items, redoing) {
    if (!state.isOpen || !items.length) return false;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var el = item.element;
      var ledger = getLedger(el, true);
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
    if (entry.narrowOnly) {
      var narrow = state.narrowOnly[entry.narrowKey];
      narrow.changes.forEach(function(ch) {
        if (ch.property === entry.property && ch.scope === entry.scope && ch.kind !== 'revert') {
          items.push({ narrow: narrow, selector: narrow.selector, change: ch });
        }
      });
    } else if (entry.isRuleEdit) {
      for (var r = 0; r < state.ruleEdits.length; r++) {
        var rule = state.ruleEdits[r];
        if (rule.id === entry.ruleEditId) add(entry.element, {
          selector: ruleLabel(rule), property: rule.property, scope: rule.scope, source: rule.source,
          original: rule.original, current: rule.current, seenAt: rule.seenAt
        });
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

  function queueAttachedRevert(what, entry) {
    var msg = what + ' was already attached. Undo left the original attachment unchanged.';
    if (entry.sent && entry.sent.length) {
      var items = entry.sent.map(function(item) {
        var ch = item.change;
        var selector = item.selector || ch.selector;
        var previous = entry.prevInline || entry.prevScoped || entry.prevCurrent;
        if (entry.multi && !entry.resize) {
          entry.subs.forEach(function(sub) {
            if (sub.elementRef === item.element && sub.property === ch.property && sub.before) previous = sub.before;
          });
        }
        var original = previous || ch.original;
        if (!previous && !entry.isRuleEdit && !ch.resize && !ch.kind && ch.source && !ch.source.base && ch.source.value && !ch.source.via) {
          original = ch.source.value;
        }
        if (entry.isRuleEdit && !original) original = 'remove the added declaration';
        return { ledger: item.narrow || getLedger(item.element, true), sent: item, change: {
          kind: 'revert', selector: selector, seenAt: ch.seenAt, property: ch.property, scope: ch.scope || 'inline',
          original: ch.current, current: original, source: ch.source,
          restorePrevious: !!previous, sourceMap: ch.sourceMap,
          fixedNote: ch.kind === 'remove' ? 'Revert the removal of ' + selector + '. Restore this element: ' + ch.excerpt :
            ''
        } };
      });
      // The row can be dismissed independently. Keep Ctrl+Shift+Z bound
      // to the original step, even across several consecutive undos.
      var again = state.redo[state.redo.length - 1];
      if (again && (!entry.isRuleEdit || again.kind === 'rule-edit' && again.property === entry.property)) {
        again.reverts = items;
      }
      items.forEach(function(item) { (item.ledger.requests || item.ledger.changes).push(item.change); });
      updateAttachButton();
      msg += ' Revert queued in CHANGED.';
    } else {
      msg += ' No exact previous value is available to queue.';
    }
    kit.showNotice('warning', 'Already attached', msg);
  }

  function dismissRevert(ledger, change) {
    var requests = ledger.requests || ledger.changes;
    var index = requests.indexOf(change);
    if (index >= 0) requests.splice(index, 1);
    updateAttachButton();
  }

  // pageStateCss copies the declarations of the page's rules for `pseudo`
  // that match the element, onto its forced-state attribute selector.
  function pageStateCss(element, pseudo) {
    if (isBoxToken(scopeState(pseudo))) return '';
    var box = pseudoBox(pseudo);
    var hostCSS = box ? forcedDeclarations(element, pseudo, scopeState(pseudo).split('::')[0], '') : '';
    return hostCSS + forcedDeclarations(element, pseudo, scopeState(pseudo), box);
  }

  function forcedDeclarations(element, pseudo, subject, box) {
    var oid = scopedOid(element);
    var target = '[' + SCOPE_OID_ATTR + '="' + oid + '"][' + FORCE_STATE_ATTR + '="' + forceToken(pseudo) + '"]';
    // Resolve all declarations in one walk, using the same state matching
    // and priority comparison as the authored source and Apply action.
    var winners = Object.create(null);
    walkReadableRules(function(ctx) {
      if (!ruleInScope(ctx, pseudo) && !ruleInScope(ctx, scopeState(pseudo))) return;
      var style = ctx.rule.style;
      cssSyntax.splitSelectorList(ctx.resolvedSelector).forEach(function(part) {
        var selector = selectorForScope(part.trim(), subject, 'preview');
        if (!selector || !matchesSelectorSafe(element, selector)) return;
        var spec = cssSyntax.selectorSpecificity(part);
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
    return body ? wrapScope(pseudo, target + box + ' { ' + body + '}') : '';
  }

  function chooseScope(value) {
    // Keep the original window width even if the page resized between choices.
    var current = scopeCondition(state.scope);
    if (value === 'clear-condition') return setScope(scopeState(state.scope) || 'base');
    if (current === 'min' || current === 'max') current = scopeKey(conditionLabel(current));
    if (value === 'clear-state') return setScope(current);
    if (value === 'base' || (scopeState(value) && !isSelectorScope(value))) return setScope(scopeKey(value));
    if (isSelectorScope(value)) {
      var parts = scopeParts(scopeState(state.scope)), index = parts.indexOf(value);
      if (index >= 0) parts.splice(index, 1);
      else if (!isBoxToken(value) && parts.some(isBoxToken)) parts.splice(parts.length - 1, 0, value);
      else parts.push(value);
      return setScope(joinScope(current === 'base' ? '' : current, parts.join('')));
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
    if (previousScope !== state.scope) clearPanelNotice();
    refreshWidths();
    if (state.editTarget && state.editTarget.match && previousScope !== state.scope) state.editTarget = null;
    state.scopeWidth = Math.round(window.innerWidth);
    updateSelectionOutlines();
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
    if (state.frameClient && state.isOpen) state.frameClient.scopeLabel = editScopeLabel();
    var widthBtn = state.panel ? state.panel.querySelector('[data-show-at-width]') : null;
    if (widthBtn) {
      var isWidthScope = editScopeLabel().indexOf('@media ') === 0;
      widthBtn.style.display = isWidthScope && !state.frameClient ? 'inline-block' : 'none';
    }
    updateScopeNote();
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
        (state.scope.charAt(0) === ':' ? 'Previewing ' + state.scope + ' state. Rows show ' + state.scope + ' values.' :
          // The Scope button above names the query.
          isWidthScopeInactive() ? 'Not showing at this width. Resize the window or use responsive mode to see it.' :
            'Showing now at ' + window.innerWidth + 'px.');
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
    var condition = scopeCondition(scope) || '';
    if (condition.charAt(0) === ':' || condition.indexOf(SCOPE_JOIN) >= 0) {
      kit.showNotice('warning', 'Invalid scope', 'Use distinct states, one optional condition and at most one ::before or ::after last. Disabled controls cannot have keyboard focus.');
      return false;
    }
    if (scope && scope.indexOf('cq:') === 0 && !containerAvailable(scope, elements)) {
      kit.showNotice('warning', 'Container unavailable', containerWarning(scope));
      return false;
    }
    var pseudo = scopeState(scope);
    var parts = scopeParts(pseudo);
    var invalid = parts.filter(function(part) {
      return !elements.every(function(el) { return relevantState(el, part, parts.length > 1 || !!scopeCondition(scope)); });
    });
    if (invalid.length) {
      pseudo = invalid[0];
      var why = pseudo === ':focus-visible' ? 'Keyboard focus requires a focusable element.' :
        pseudo === ':checked' ? 'Checked requires a checkbox, radio button or option.' :
        pseudo === ':disabled' ? 'Disabled requires a form control or fieldset.' :
        pseudo === ':focus-within' ? 'Focus within requires a focusable descendant.' :
        'Generated content cannot be verified on this element.';
      kit.showNotice('warning', 'Cannot preview ' + pseudo, why + ' Check every selected element.');
      return false;
    }
    return true;
  }

  function relevantState(el, scope, strict) {
    var combined = strict || scopeCondition(scope);
    scope = scopeState(scope);
    if (combined && scope === ':focus-visible') {
      return matchesSelectorSafe(el, 'a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable],audio[controls],video[controls]') &&
        !el.closest('[hidden],[inert]') && !matchesSelectorSafe(el, ':disabled,input[type="hidden"],[contenteditable="false"]');
    }
    if (combined && isPseudoElement(scope) && matchesSelectorSafe(el, 'img,input,textarea,select,video,audio,iframe,canvas,br,hr,object,embed')) return false;
    if (scope === ':checked') return matchesSelectorSafe(el, 'input[type="checkbox"],input[type="radio"],option');
    if (scope === ':disabled') return matchesSelectorSafe(el, 'button,input,select,textarea,fieldset,optgroup,option');
    if (scope === ':focus-within') {
      if (combined && relevantState(el, ':focus-visible', true)) return true;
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

  function scopeOptions(add) {
    var elements = activeSelection(), w = Math.round(window.innerWidth);
    add('base', 'Base style', 'Remove the state and condition');
    [[':hover', 'Hover', 'While the pointer is over the element'],
      [':focus-visible', 'Keyboard focus', 'When the focus indicator is visible'],
      [':active', 'Pressed', 'While activating the element'],
      [':focus-within', 'Focus within', 'When this element or a descendant has focus'],
      [':checked', 'Checked', 'Only while checked'],
      [':disabled', 'Disabled', 'Only while disabled'],
      ['::before', '', 'Generated content before the element’s contents'],
      ['::after', '', 'Generated content after the element’s contents']].forEach(function(pair, i) {
      var current = scopeState(state.scope);
      if (i >= 3 && (!elements.length || !elements.every(function(el) {
        return relevantState(el, pair[0], !!current && current !== pair[0]);
      }))) return;
      add(pair[0], pair[1] || pseudoOptionLabel(elements, pair[0]), pair[2]);
    });
    add('max', 'Below this window', 'Only up to ' + (w - 1) + 'px');
    add('min', 'From this window', 'Only at ' + w + 'px and up');
    pageBreakpoints().forEach(function(bp) {
      var simple = /^\((min|max)-width: *([\d.]+px)\)$/.exec(bp.cond);
      var range = /^\((min|max)-width:\s*([\d.]+px)\)\s+and\s+\((min|max)-width:\s*([\d.]+px)\)$/i.exec(bp.cond);
      var hint = 'Only when this media query matches';
      if (simple) hint = simple[1] === 'min' ? 'Only at ' + simple[2] + ' and up' : 'Only up to ' + simple[2];
      if (range && range[1].toLowerCase() !== range[3].toLowerCase()) {
        var minFirst = range[1].toLowerCase() === 'min';
        hint = 'Only from ' + (minFirst ? range[2] : range[4]) + ' to ' + (minFirst ? range[4] : range[2]);
      }
      add('mq:' + bp.cond, '@media ' + bp.cond, hint);
    });
    var seen = {};
    walkReadableRules(function(ctx) {
      if (!ctx.inContainer || !elements.length) return;
      // Offer the query even when its only rule has a compound suffix
      // and the designer picks the container first.
      var selector = cssSyntax.splitSelectorList(ctx.resolvedSelector).map(function(part) {
        return selectorForScope(part.trim(), '', 'discover');
      }).filter(Boolean).join(', ');
      if (!selector || !elements.every(function(el) { return matchesSelectorSafe(el, selector); })) return;
      ctx.conditions.forEach(function(cond) {
        if (!cond.isContainer || seen[cond.key]) return;
        seen[cond.key] = true;
        add(cond.key, cond.label, 'Only when the enclosing container matches',
          containerAvailable(cond.key, elements) ? '' : containerWarning(cond.key));
      });
    });
    if (scopeState(state.scope) && scopeCondition(state.scope)) {
      add('clear-state', 'Remove ' + scopeState(state.scope), 'Keep the width or container');
      add('clear-condition', 'Remove condition', 'Keep ' + scopeState(state.scope));
    }
  }

  function pickScope(scope) {
    if (!chooseScope(scope) || !isPseudoElement(state.scope) || isAnySelectionFrameLocked()) return;
    var missing = missingPseudo(activeSelection(), editScopeLabel());
    if (!missing.length) return;
    if (state.editTarget || state.selection.length === 1) applyInlineStyleEdit('content', '""');
    else applyMultiStyleEdit(missing, 'content', missing.map(function() { return '""'; }));
    populatePanelContent(state.panel, state.selectedElement);
  }

  function createScopeBar() {
    var bar = document.createElement('div');
    bar.style.cssText = [
      'display: flex', 'align-items: center', 'gap: 8px', 'flex-wrap: wrap',
      'padding: 6px 12px', 'border-bottom: 1px solid ' + TOKENS.colors.border,
      'font-size: 12px', 'color: ' + TOKENS.colors.textMuted, 'flex-shrink: 0'
    ].join(';');
    bar.appendChild(createScopePicker());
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

  // Resolve the authored declaration before the preview changes the element.
  // Grid tracks need layout to serialize as used pixel sizes. Keep the probe
  // in agnt's shadow root so page selectors and list observers never see it.
  function matchesRenderedValue(el, property, scope, value, rendered) {
    var mount = window.__devtoolGetMountRoot && window.__devtoolGetMountRoot();
    if (!el || !el.isConnected || !mount || !rendered) return false;
    var css = rowStyle(el, scope);
    var context = el.ownerDocument.createElement('div');
    context.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;overflow:hidden';
    var parent = isPseudoElement(scope) ? el : el.parentElement;
    if (parent) {
      // font-size in em or percent resolves against the parent, as do
      // percentage lengths that use the containing block.
      var outer = getComputedStyle(parent);
      context.style.fontSize = outer.fontSize;
      context.style.color = outer.color;
      context.style.width = outer.width;
      context.style.height = outer.height;
      context.style.boxSizing = outer.boxSizing;
      context.style.padding = outer.padding;
      context.style.border = outer.border;
    }
    var probe = context.appendChild(el.ownerDocument.createElement('div'));
    var style = probe.style;
    // Copy metrics as longhands so the rendered font shorthand cannot
    // reapply the winning size over the authored size being tested.
    ['font-family', 'font-size', 'font-style', 'font-weight', 'font-stretch',
      'font-variant', 'line-height', 'color'].forEach(function(name) {
      if (name !== property) style.setProperty(name, css.getPropertyValue(name));
    });
    value.replace(/var\(\s*(--[\w-]+)/g, function(_, name) {
      style.setProperty(name, css.getPropertyValue(name));
      return _;
    });
    if (/^grid-template-(columns|rows)$/.test(property)) {
      style.display = 'grid';
      ['width', 'height', 'box-sizing', 'padding', 'border', 'column-gap', 'row-gap',
        'justify-content', 'align-content', 'writing-mode'].forEach(function(name) {
        style.setProperty(name, css.getPropertyValue(name));
      });
    }
    style.setProperty(property, value, 'important');
    if (!style.getPropertyValue(property)) return false;
    try {
      mount.appendChild(context);
      return getComputedStyle(probe).getPropertyValue(property).trim() === rendered;
    } finally {
      context.remove();
    }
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
    if (src && src.value && !src.base && !src.via && src.value !== record.value &&
        matchesRenderedValue(record.scopeElement, property, scope, src.value, record.value)) {
      record.matchesSource = true;
    }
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
    var nextLayersOff = (opts && opts.layersOff && opts.layersOff.length) ? shadowValues.cloneLayersOff(opts.layersOff) : null;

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
          : shadowControl.getSavedShadowModel(el, property, label);
        var prevScoped = setScopedValue(el, label, property, newValue);
        if (opts && opts.shadowModel !== undefined) {
          shadowControl.setSavedShadowModel(el, property, label, opts.shadowModel);
        }
        var stoken = tokenFor(el, newValue, property, label);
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
        : shadowControl.getSavedShadowModel(el, property, 'inline');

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
        shadowControl.setSavedShadowModel(el, property, 'inline', opts.shadowModel);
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
    if (!isScoped) dispatchDesignStateEdit(property, primaryValue, undefined);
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
    if (!state.redoing && !state.originalValues[key] && before === undefined && inlineBefore === undefined && !hasShadowMeta) {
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
          prevLayersOff = shadowValues.cloneLayersOff(state.changes[fi].layersOff);
        }
        break;
      }
    }
    var prevShadowModel = (opts && opts.prevShadowModel !== undefined)
      ? cloneEditorModel(opts.prevShadowModel)
      : shadowControl.getSavedShadowModel(element, property, 'inline');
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
      shadowControl.setSavedShadowModel(element, property, 'inline', opts.shadowModel);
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
    var nextLayersOff = (opts && opts.layersOff && opts.layersOff.length) ? shadowValues.cloneLayersOff(opts.layersOff) : null;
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
          prevScopedLayersOff = shadowValues.cloneLayersOff(state.changes[sfi].layersOff);
        }
        break;
      }
    }
    var prevScopedShadowModel = (opts && opts.prevShadowModel !== undefined)
      ? cloneEditorModel(opts.prevShadowModel)
      : shadowControl.getSavedShadowModel(element, property, label);
    var prev = setScopedValue(element, label, property, newValue);
    if (opts && opts.shadowModel !== undefined) {
      shadowControl.setSavedShadowModel(element, property, label, opts.shadowModel);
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
    var nextScopedLayersOff = (opts && opts.layersOff && opts.layersOff.length) ? shadowValues.cloneLayersOff(opts.layersOff) : null;
    var token = tokenFor(element, newValue, property, label);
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
    if (prevLayersOff && prevLayersOff.length) rec.prevLayersOff = shadowValues.cloneLayersOff(prevLayersOff);
    if (prevShadowModel !== null && prevShadowModel !== undefined) rec.prevShadowModel = cloneEditorModel(prevShadowModel);
    state.history.push(rec);
    if (state.history.length > 200) state.history.shift();
  }

  // undo reverts the last style edit made through Inspect. On the selected
  // element the change ledger follows (a property back at its value from
  // before the first edit leaves the ledger). An edit on another element
  // that was already attached also queues a separate revert request.
  function undo() {
    if (state.frameClient && state.frameClient.active) {
      return !!sendFrameBarrier('undo');
    }
    var entry = state.history.pop();
    if (!entry) return false;
    if (entry.requests) {
      for (var qi = 0; qi < entry.requests.length; qi++) {
        var item = entry.requests[qi];
        var ledger = getLedger(item.element, false);
        if (ledger && !entry.attached) {
          var index = ledger.requests.indexOf(item.change);
          if (index !== -1) ledger.requests.splice(index, 1);
        }
        if (item.change.kind === 'remove') restoreRemoval(item.element, item.change);
      }
      state.redo.push(entry);
      updateAttachButton();
      updateSelectionOutlines();
      if (entry.attached) queueAttachedRevert('The ' + entry.kind + ' request', entry);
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
            kit.showNotice('warning', 'Stylesheet reloaded', 'the stylesheet was reloaded; the attachment still carries this change');
          }
          queueAttachedRevert((entry.selector ? entry.selector + ' ' : '') + entry.property, entry);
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
      if (entry.attached) queueAttachedRevert(entry.property, entry);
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
              shadowControl.setSavedShadowModel(sel, sub.property, entry.scope, sub.prevShadowModel);
            }
            if (!entry.attached && sub.ledgerSnap) {
              restoreLedgerFor(sLedger, [sub.property], entry.scope, sub.ledgerSnap);
            }
          } else {
            if (sub.before) sel.style.setProperty(sub.property, sub.before);
            else clearInlineProperty(sel, sub.property);
            restoreGridDeclarations(sel, sub.gridDeclarations);
            if (sub.prevShadowModel !== undefined) {
              shadowControl.setSavedShadowModel(sel, sub.property, 'inline', sub.prevShadowModel);
            }
            if (!entry.attached && sub.ledgerSnap) {
              restoreLedgerFor(sLedger, [sub.property], 'inline', sub.ledgerSnap);
            }
          }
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
        }
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        updateSelectionOutlines();
        if (entry.property && !entry.resize && (!entry.scope || entry.scope === 'inline')) {
          var primSub = entry.subs[0];
          dispatchDesignStateEdit(entry.property, (primSub && primSub.before) || '', undefined);
        }
        if (state.selectedElement) notifyTransformMoved(state.selectedElement);
        if (entry.attached) {
          queueAttachedRevert(entry.resize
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
        if (entry.attached) queueAttachedRevert('The token ' + entry.property, entry);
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
          queueAttachedRevert('The ' + (entry.kind === 'move' ? 'move' : 'resize') + (entry.scope && entry.scope !== 'inline' ? ' (' + entry.scope + ')' : ''), entry);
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
          shadowControl.setSavedShadowModel(el, entry.property, entry.scope, entry.prevShadowModel);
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
              if (prevScopedHasOff) sch.layersOff = shadowValues.cloneLayersOff(entry.prevLayersOff);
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
                token: tokenFor(el, entry.prevScoped || sOrig.value, entry.property, entry.scope, sOrig.source),
                source: sOrig.source
              };
              if (entry.prevFontNote) reScoped.fontNote = entry.prevFontNote;
              if (entry.prevTracksNote) reScoped.tracksNote = entry.prevTracksNote;
              if (prevScopedHasOff) reScoped.layersOff = shadowValues.cloneLayersOff(entry.prevLayersOff);
              if (entry.prevSeenAt) reScoped.seenAt = entry.prevSeenAt;
              scLedger.changes.push(reScoped);
            }
          }
          if (el === state.selectedElement) {
            updateAttachButton();
            refreshRowForProperty(entry.property);
            if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
            if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
          } else {
            updateAttachButton();
          }
        }
        bumpFrameRevisionsForElement(el, entry.property, entry.scope);
        if (entry.attached || (el !== state.selectedElement && !state.applyingFrameOp)) queueAttachedRevert(entry.property + ' (' + entry.scope + ')', entry);
        return true;
      }
      if (entry.prevInline) el.style.setProperty(entry.property, entry.prevInline);
      else el.style.removeProperty(entry.property);
      if (entry.prevShadowModel !== undefined) {
        shadowControl.setSavedShadowModel(el, entry.property, 'inline', entry.prevShadowModel);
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
            if (prevHasOff) ch.layersOff = shadowValues.cloneLayersOff(entry.prevLayersOff);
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
          if (prevHasOff) reInline.layersOff = shadowValues.cloneLayersOff(entry.prevLayersOff);
          if (entry.prevSeenAt) reInline.seenAt = entry.prevSeenAt;
          inLedger.changes.push(reInline);
        }
        if (el === state.selectedElement) {
          updateAttachButton();
          refreshRowForProperty(entry.property);
          if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
          if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
          if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
          dispatchDesignStateEdit(entry.property, entry.prevInline || '');
        } else {
          updateAttachButton();
        }
      }
      bumpFrameRevisionsForElement(el, entry.property, 'inline');
      if ((el !== state.selectedElement && !state.applyingFrameOp) || entry.attached) queueAttachedRevert(entry.property, entry);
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
          shadowModel: mel ? shadowControl.getSavedShadowModel(mel, msub.property, mScope) : null
        });
      }
      return {
        multi: true,
        kind: mScope !== 'inline' ? 'multi-scoped' : 'multi-inline',
        seenAt: entry.seenAt,
        paste: entry.paste,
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
            curLayersOff = shadowValues.cloneLayersOff(state.changes[ci].layersOff);
          }
          break;
        }
      }
    }
    var curShadowModel = shadowControl.getSavedShadowModel(el, entry.property, targetScope);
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
    if (!r.reverts) return replay(r);
    // Only retire the revert after a successful replay. A rejected redo
    // (selection/scope changed) must leave the request intact.
    var pending = r.reverts.some(function(item) {
      return (item.ledger.requests || item.ledger.changes).indexOf(item.change) >= 0;
    });
    var previous = state.history[state.history.length - 1];
    var result = replay(r);
    var step = state.history[state.history.length - 1];
    if (!pending || !step || step === previous) return result;
    step.attached = true;
    step.sent = r.reverts.map(function(item) { return item.sent; });
    r.reverts.forEach(function(item) {
      var ledger = item.ledger;
      var sent = item.sent.change;
      if (ledger.requests) ledger.requests = ledger.requests.filter(function(ch) { return ch !== item.change && ch !== sent; });
      if (step.requests || step.isRuleEdit) return;
      if (step.variable) ledger = getLedger(state.selectedElement, true);
      delete ledger.originalValues[sent.property + '|' + sent.scope];
      ledger.changes = ledger.changes.filter(function(ch) {
        if (ch.kind === 'revert') return ch !== item.change;
        return ch.property !== sent.property || ch.scope !== sent.scope;
      });
    });
    pendingRuleEdits().forEach(function(re) {
      if (re.id === step.ruleEditId) re.attached = true;
    });
    syncPrimaryLedger();
    updateAttachButton();
    return result;
  }

  function replay(r) {
    if (r.requests) {
      if (r.kind === 'remove' && (!r.element.isConnected || !isInSelection(r.element))) {
        kit.showNotice('warning', 'Nothing redone', 'Redo skipped: the selection has changed.');
        return true;
      }
      if (queueRequests(r.requests, true)) return true;
      state.redo.push(r);
      return false;
    }
    if (r.kind === 'rule-edit') {
      var rWhy = '';
      if (ruleScope() !== r.ruleMatchSnap.scope) rWhy = 'Scope is set to ' + editScopeLabel() + ', not ' + (r.ruleMatchSnap.scope || 'the base style');
      else if (r.ruleMatchSnap.newRule && !isRuleInDocument(r.rule)) {
        r.ruleMatchSnap = selectorMatch(r.ruleMatchSnap.resolvedSelector, ruleScope());
        r.ruleMatchSnap.targeted = true;
      } else if (!isRuleInDocument(r.rule)) rWhy = 'the stylesheet rule is no longer in the page';
      if (rWhy) {
        kit.showNotice('warning', 'Nothing redone', 'Redo skipped: ' + rWhy + '.');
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
        if (!mWhy && mScope !== editScopeLabel()) mWhy = 'Scope is set to ' + editScopeLabel() + ', not ' + mScope;
      } else {
        for (var i1 = 0; i1 < r.subs.length; i1++) {
          var subEl = r.subs[i1].elementRef;
          if (!subEl || !subEl.isConnected) { mWhy = 'an element has left the page'; break; }
          var selected = isInSelection(subEl);
          if (!selected) { mWhy = 'the selection has changed'; break; }
          mTargets.push(subEl);
          mValues.push(r.subs[i1].value);
        }
        if (!mWhy && r.kind === 'multi-scoped' && editScopeLabel() !== mScope) mWhy = 'Scope is set to ' + editScopeLabel() + ', not ' + mScope;
        if (!mWhy && r.kind === 'multi-inline' && state.scope !== 'base') mWhy = 'Scope is set to ' + editScopeLabel() + ', not the base style';
      }
      if (mWhy) {
        kit.showNotice('warning', 'Nothing redone', 'Redo skipped: ' + mWhy + '.');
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
          if (r.paste) {
            if (r.paste.targets.length !== state.selection.length ||
                r.paste.targets.some(function(el) { return !isInSelection(el); })) {
              kit.showNotice('warning', 'Nothing redone', 'The paste selection changed.');
              return false;
            }
            extensions.clipboard.paste(r.paste.edits);
          } else {
            applyMultiStyleEdit(mTargets, r.property, mValues, undefined, undefined,
              { commitStep: true, seenAt: r.seenAt });
          }
          refreshRowForProperty(r.property);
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
    else if (r.kind === 'scope' && editScopeLabel() !== r.scope) why = 'Scope is set to ' + editScopeLabel() + ', not ' + r.scope;
    else if (r.kind === 'inline' && state.scope !== 'base') why = 'Scope is set to ' + editScopeLabel() + ', not the base style';
    else if (r.kind === 'resize' && (r.info.scope || 'inline') !== editScopeLabel()) why = 'Scope is set to ' + editScopeLabel() + ', not ' + (r.info.scope || 'the base style');
    if (why) {
      var toast = window.__devtool_toast;
      var msg = 'Redo skipped: ' + why + '.';
      if (toast && typeof toast.show === 'function') toast.show({ group: 'inspect', type: 'warning', title: 'Nothing redone', message: msg });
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

  function clipboardReason() {
    if (isPseudoElement(state.scope)) return 'Copy and Paste styles are unavailable for a pseudo-element.';
    if (state.editTarget || (state.frameClient && state.frameClient.selector)) return 'Choose Selected elements to copy or paste styles.';
    return '';
  }

  function styleClipboard(action) {
    if (clipboardReason()) return kit.showNotice('warning', 'Inspect', clipboardReason());
    var selection = getSelection(), scope = editScopeLabel();
    loadExtension('clipboard').then(function(api) {
      if (!state.isOpen || !state.panel) return;
      if (state.selection.length !== selection.length || selection.some(function(el) { return !isInSelection(el); }) ||
          scope !== editScopeLabel() || clipboardReason()) return kit.showNotice('warning', 'Inspect', 'Selection, target or scope changed.');
      api[action]();
    }, function() {});
  }
  function onInspectKey(e) {
    if (state.isOpen && state.panel && !state.selecting && e.altKey && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      var code = e.code || 'Key' + String(e.key).toUpperCase();
      if (code === 'KeyC' || code === 'KeyV') {
        e.preventDefault();
        e.stopPropagation();
        styleClipboard(code === 'KeyC' ? 'copy' : 'paste');
        return;
      }
    }
    // Match the key position because Option can change the character.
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
            kit.showNotice('info', 'Reset as longhand', re.property + ' was written back as a longhand because another edited property shares ' + re.shorthandOrigin.shorthand + '.');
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
      shadowControl.setSavedShadowModel(element, property, scope, null);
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
    if (/^grid-(column|row|area)$/.test(prop)) return false;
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
    var strip = kit.createSection('CHANGED', 0, 0);
    strip.dataset.changedStrip = '';
    strip.firstChild.style.background = TOKENS.colors.accentBg || TOKENS.colors.surfaceAlt;
    strip.firstChild.onmouseleave = function() {
      strip.firstChild.style.background = TOKENS.colors.accentBg || TOKENS.colors.surfaceAlt;
    };
    strip.setExpanded(false);
    var changed = [], wasGrid, lastTotal = 0;
    // Moving a focused field drops its focus and the rest of a typed number,
    // and pulls a slider out from under the pointer. A row in use stays where
    // it is; release() moves it once focus has left it.
    var held = false, pressed = false, watching = false;
    function rowInUse() {
      if (state.undoing || state.redoing || !strip.isConnected) return null;
      var active = strip.getRootNode().activeElement;
      return active && active.matches('input, textarea') ? active.closest('[data-property-row]') : null;
    }
    // A press elsewhere takes the focus first and clicks later. Rows move
    // after the click, so it lands where it was aimed.
    function down() { pressed = true; }
    function up() {
      setTimeout(function() { pressed = false; release(); }, 0);
    }
    function watch(on) {
      if (watching === on) return;
      watching = on;
      var change = on ? 'addEventListener' : 'removeEventListener';
      window[change]('pointerdown', down, true);
      window[change]('pointerup', up, true);
      window[change]('pointercancel', up, true);
    }
    function release() {
      if (pressed && strip.isConnected) return;
      if (rowInUse()) return;
      watch(false);
      if (held && strip.isConnected) refresh();
    }
    strip.rowEntered = function() { pressed = false; watch(true); };
    strip.rowLeft = function() { setTimeout(release, 0); };
    var more = strip.contentEl.appendChild(ui.caption(''));
    more.dataset.changedElsewhere = '';
    // Count pending edits, not controls. A single row can edit a selection.
    function elsewhere() {
      var scope = editScopeLabel(), selection = activeSelection();
      function different(ch) { return (ch.scope || 'inline') !== scope; }
      if (state.frameClient) return state.frameClient.syncedChanges.filter(different).length;
      var count = 0;
      allLedgersWithChanges().concat(narrowOnlyWithChanges()).forEach(function(l) {
        count += state.editTarget || selection.indexOf(l.element) < 0 ? l.changes.length : l.changes.filter(different).length;
      });
      pendingRuleEdits().forEach(function(re) {
        if (state.editTarget ? !targetsEdit(re) : re.scope !== ruleScope() ||
            !selection.some(function(el) { return matchesSelectorSafe(el, re.resolvedSelector); })) count++;
      });
      return count;
    }
    var moves = document.createElement('div');
    strip.contentEl.appendChild(moves);
    function renderMoves() {
      moves.textContent = '';
      state.ledgers.concat(narrowOnlyWithChanges()).forEach(function(ledger) {
        (ledger.requests || ledger.changes).forEach(function(change) {
          if (change.kind === 'revert') {
            var revert = moves.appendChild(document.createElement('div'));
            revert.style.cssText = 'display:flex;align-items:center;gap:6px;overflow-wrap:anywhere';
            var description = revert.appendChild(document.createElement('span'));
            description.style.cssText = 'min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden';
            description.title = description.textContent = revertLabel(change);
            var dismiss = revert.appendChild(ui.button('Undo', function() { dismissRevert(ledger, change); }));
            dismiss.dataset.undoRevert = '';
            dismiss.style.cssText += ';margin-left:auto;' + undoLine;
            return;
          }
        });
      });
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
      var cs = rowStyle(state.selectedElement);
      var grid = /grid$/.test(cs.display);
      if (wasGrid !== undefined && wasGrid !== grid) refreshRowForProperty('grid-template-areas');
      wasGrid = grid;
      var query = search.value.trim().toLowerCase();
      var expanded = strip.contentEl.style.display !== 'none';
      changed = [];
      var inUse = rowInUse();
      held = false;
      sections.forEach(function(section) {
        if (section.disclose(cs, query, changed, expanded && !query ? strip.contentEl : null, inUse)) held = true;
      });
      var labels = [];
      function add(ch) { if (ch.widths && labels.indexOf(ch.widths) < 0) labels.push(ch.widths); }
      allLedgersWithChanges().concat(narrowOnlyWithChanges()).forEach(function(l) { l.changes.forEach(add); });
      pendingRuleEdits().forEach(add);
      if (state.frameClient) state.frameClient.syncedChanges.forEach(add);
      widths.textContent = labels.join(' · ');
      var other = elsewhere();
      more.hidden = !other;
      more.textContent = other ? other + ' more on other elements or in other scopes' : '';
      renderMoves();
      var total = totalPendingChanges();
      var grew = total > lastTotal;
      // Opening CHANGED would push the row in use down the panel.
      if (grew && !expanded && inUse) held = true;
      else lastTotal = total;
      if (grew && !expanded && !inUse) {
        strip.setExpanded(true);
        return refresh();
      }
      reset.hidden = !changed.length;
      strip.style.display = (total || (inUse && strip.contains(inUse))) && !query ? 'block' : 'none';
      strip.updateCount(total - other);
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
        var section = kit.createSection(cat, entries.length, 0);
        section.setExpanded(preferred.indexOf(cat) >= 0 && entries.some(function(e) { return !e.isDefault; }));

        // Track rows and controls for refresh
        var rowControls = [];
        var showingAll = false;

        function changedStrip() {
          return (state.panel && state.panel.querySelector('[data-changed-strip]')) || { rowEntered: function() {}, rowLeft: function() {} };
        }

        // Build a property row with blue dot, name, control, and optional !important icon.
        function buildPropertyRow(entry) {
          var row = document.createElement('div');
          // Tag the row + control container with the property name so the
          // shared design-state listener can address them by attribute
          // selector (refreshRowForProperty) without relying on inline
          // style-string matching, which is brittle across re-renders.
          row.dataset.propertyRow = entry.property;
          if (entry.isDefault) row.dataset.defaultProperty = '';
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
            changedStrip().rowEntered();
          });
          row.addEventListener('focusout', function(e) {
            if (e && e.relatedTarget && row.contains(e.relatedTarget)) return;
            row.removeAttribute('data-row-focused');
            syncRowSliderVisibility(row);
            changedStrip().rowLeft();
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
            'flex: 0 1 min(100px, 30%)'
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
          var scrubDetected = valueControls.detectControlType(entry.property, entry.value);
          var isMultiNumeric = false;
          if (scrubDetected.type !== 'numeric' && !STRUCTURED_PROPERTIES[entry.property] && state.selection.length > 1) {
            for (var mni = 0; mni < multiInfo.values.length; mni++) {
              if (numberValues.parseNumericUnit(multiInfo.values[mni])) { isMultiNumeric = true; break; }
            }
          }
          if ((scrubDetected.type === 'numeric' && typeof scrubDetected.config.value === 'number') || isMultiNumeric) {
            // Step heuristic: opacity / line-height want 0.01 per pixel of
            // drag for fine-grained control; integer-valued properties get
            // 1 per pixel which feels natural for px / % / rem ranges
            // typical of the panel.
            var scrubStep = (scrubDetected.config && scrubDetected.config.range && scrubDetected.config.range.step < 1) ? 0.01 : 1;
            var multiScrubCtx = null, ruleScrub;
            numberControls.attachScrubber(nameEl, {
              onBeforeStart: function() {
                multiScrubCtx = null;
                ruleScrub = state.editTarget ? { gesture: {} } : null;
                if (state.editTarget || (state.frameClient && state.frameClient.selector) || state.selection.length <= 1) return true;
                var sel = state.selection.slice();
                var nums = [];
                var commonU = null;
                for (var si = 0; si < sel.length; si++) {
                  var p = numberValues.parseNumericUnit(readElementPropertyForMulti(sel[si], entry.property));
                  if (!p) {
                    kit.showNotice('warning', 'Cannot scrub mixed units', 'Mixed units; type a value to set all');
                    return false;
                  }
                  if (commonU === null) commonU = p.unit;
                  else if (p.unit !== commonU) {
                    kit.showNotice('warning', 'Cannot scrub mixed units', 'Mixed units; type a value to set all');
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
              kit.showNotice('warning', 'Stylesheet priority', this.title);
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

          var control = valueControls.renderControlForRow(entry.property, entry.value, function(newValue, opts) {
            editFromField(entry.property, newValue, opts);
            dot.style.display = 'inline-block';
            resetBtn.style.display = 'inline-block';
            section.updateChanged(countCategoryChanges(entries));
            populateRuleEditSlot(ruleEditSlot, entry.property);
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
            var freshControl = valueControls.renderControlForRow(entry.property, liveValue, function(newValue, opts) {
              editFromField(entry.property, newValue, opts);
              dot.style.display = 'inline-block';
              resetBtn.style.display = 'inline-block';
              section.updateChanged(countCategoryChanges(entries));
              populateRuleEditSlot(ruleEditSlot, entry.property);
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
        section.disclose = function(cs, query, changed, destination, inUse) {
          var kept = false, count = 0, set = 0, folded = 0, matches = 0;
          if (query && !lastQuery) previousExpanded = section.contentEl.style.display !== 'none';
          list.forEach(function(group) {
            var authored = false, modified = false, match = false, sideMatch = false;
            group.controls.forEach(function(ctrl) {
              var edited = isInlineStyleEdited(ctrl.property);
              if (edited) { changed.push(ctrl); count++; modified = true; }
              ctrl.dot.style.display = ctrl.resetBtn.style.display = edited ? 'inline-block' : 'none';
              var parent = edited && destination ? destination : ctrl.home;
              if (ctrl.row.parentNode !== parent) {
                if (ctrl.row === inUse) kept = true;
                else parent.appendChild(ctrl.row);
              }
              if (!ctrl.entry.isDefault || (!edited && !isPseudoElement(state.scope) && state.selectedElement.style.getPropertyValue(ctrl.property))) authored = true;
              if (ctrl.property.indexOf(query) !== -1) {
                match = true;
                if (ctrl.entry.group) sideMatch = true;
              }
            });
            if (authored || modified) set++;
            var primary = authored || modified || contextualProperty(group.key, cs);
            var holder = primary ? visible : defaults;
            var using = !!inUse && group.el.contains(inUse);
            if (group.el.parentNode !== holder) {
              if (using) kept = true;
              else holder.appendChild(group.el);
            }
            if (!primary) folded++;
            if (match) matches++;
            group.el.hidden = !match;
            if (!group.button) return;
            // A group edited through CHANGED must not also show its
            // opposite representation in the original section.
            if (destination && modified && !using) {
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
          return kept;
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
              var freshControl = valueControls.renderControlForRow(ctrl.property, liveValue, (function(prop, dot, resetBtn) {
                return function(newValue, opts) {
                  editFromField(prop, newValue, opts);
                  dot.style.display = 'inline-block';
                  resetBtn.style.display = 'inline-block';
                  section.updateChanged(countCategoryChanges(entries));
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

  // The history slot originally held shadow layers. Preserve the full
  // disabled list separately from the CSS in the other editors too.
  function cloneEditorModel(layers) {
    if (layers && layers.kind === 'image') return { kind: 'image', layers: gradientValues.cloneBackgroundLayers(layers.layers) };
    if (layers && layers.items) return gridValues.cloneTrackModel(layers);
    if (layers && layers.length && layers[0].fields) return JSON.parse(JSON.stringify(layers));
    return shadowValues.cloneShadowLayers(layers);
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

  function verifyCssomSpecified(property, value) {
    try {
      var scratch = document.createElement('div');
      scratch.style.setProperty(property, value);
      return scratch.style.getPropertyValue(property).trim();
    } catch (e) {
      return '';
    }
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

    var section = kit.createSection('CSS Variables', variables.length, 0);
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
        kit.showCopiedToast(valueEl);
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
    var section = kit.createSection(sectionTitle, propKeys.length, 0);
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
    if (!m) return;
    var hint = document.createElement('small');
    hint.setAttribute('data-source-hint', '');
    hint.style.cssText = 'display:block;flex-basis:100%;font-size:11px;overflow-wrap:anywhere';
    hint.textContent = m.file ? '→ ' + m.file.split('/').pop() + ':' + m.line :
      m.to || m.add ? '→ class ' + (m.to || m.add) : 'unmapped';
    hint.title = m.nestedLine ? m.file + ':' + m.line +
      ' (nested rule; the selector in source is written relative to its parent) ' + m.nestedLine :
      m.reason || m.file || hint.textContent;
    if (extensions.source && m.reason === extensions.source.noMap) {
      hint.textContent = extensions.source.mapHint(m.tool);
    }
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
  var stopHints;
  function mappingProgress() {
    var total = 0, done = 0;
    mappingSends.forEach(function(send) {
      total += send.slots.length;
      send.slots.forEach(function(slot) { if (slot.reason !== loadingReason) done++; });
    });
    var btn = state.panel && state.panel.querySelector('#__devtool-style-attach-btn');
    if (btn && total) btn.textContent = 'Mapping ' + done + ' of ' + total + '…';
  }

  function mapPendingSources(attaching, build) {
    if (stopHints) { stopHints(); stopHints = null; }
    var css = extensions.source || extensionLoads.source || (window.__devtool_style_editor_ext_src || {}).source;
    if (!css && !build) return;
    var pending = [], slots = [], closed = false, mapper;
    var deadline = Date.now() + 15000;
    function stopped() { return closed || Date.now() >= deadline; }
    function mapOne(ch, el) {
      if (!css) return;
      var slot = ch.sourceMap = { kind: 'unmapped', reason: loadingReason };
      slots.push(slot);
      function resolve(m) {
        if (stopped()) return;
        delete slot.reason;
        Object.assign(slot, m);
        if (attaching) mappingProgress();
        if (ch.kind === 'new-rule' && ch.sourceMap === slot) ch.placement = placementText(ch.evidence, slot, ch.matches);
      }
      function reject(err) {
        resolve({ kind: 'unmapped', reason: err.message || 'source mapping failed' });
      }
      function run(api) {
        if (stopped()) return;
        if (!mapper) mapper = api.batch(attaching, stopped, attaching && mappingProgress);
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
      ledger.changes.forEach(function(ch) { if (ch.kind !== 'revert') mapOne(ch, ledger.element); });
    });
    pendingRuleEdits().forEach(function(re) { mapOne(re, null); });
    function prove() { if (mapper && !stopped()) return mapper.prove(); }
    var proof = pending.length ? Promise.all(pending).then(prove) : prove();
    if (build) {
      var api = window.__devtool_provenance, lookups = new Map(), evidence = [];
      // A block can only carry one template. Never attribute a mixed group
      // to the first member's file.
      build(function(block, elements) {
        if (!api || !elements.length || elements.some(function(el) { return !el || !el.isConnected; })) return;
        var tasks = elements.map(function(el) {
          if (!lookups.has(el)) lookups.set(el, api.forElement(el));
          return lookups.get(el);
        });
        evidence.push(Promise.all(tasks).then(function(results) {
          if (stopped()) return;
          var first = JSON.stringify(results[0]);
          if (results.every(function(result) { return JSON.stringify(result) === first; })) block.markup = results[0];
        }, function(error) { console.warn('[Inspect] Template lookup failed', error.message); }));
      });
      if (evidence.length) proof = Promise.all(evidence.concat(proof));
    }
    refreshSourceRows();
    if (!proof && !stopped()) return;
    var stop;
    var ready = new Promise(function(done) {
      stop = finish;
      function finish(timeout) {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        if (timeout || Date.now() >= deadline) slots.forEach(function(slot) {
          if (slot.reason === loadingReason) slot.reason = 'mapping did not finish within 15s';
        });
        refreshSourceRows();
        done();
      }
      var timer = setTimeout(function() { finish(true); }, Math.max(0, deadline - Date.now()));
      Promise.resolve(proof).then(function() { finish(false); }, function(err) {
        if (closed) return;
        slots.forEach(function(slot) {
          if (slot.reason === loadingReason) slot.reason = err.message || 'source mapping failed';
        });
        finish(false);
      });
    });
    if (!attaching) stopHints = stop;
    return { ready: ready, stop: stop, slots: slots };
  }

  function refreshWidths() {
    if (!extensions.widths || !state.panel) return;
    // Width buttons switch to a base or media scope. Neither can keep
    // a pseudo-element as the edit target.
    if (isPseudoElement(state.scope)) {
      state.panel.querySelector('[data-width-ladder]').style.display = 'none';
      return;
    }
    extensions.widths.render(state.panel, state.selectedElement, state.widthProperty,
      state.frameSession ? state.frameSession.width : window.innerWidth,
      (state.frameClient ? state.frameClient.syncedChanges : state.changes).concat(pendingRuleEdits().filter(function(re) {
        return re.members.indexOf(state.selectedElement) >= 0;
      })));
  }

  function chooseWidth(label, lo, hi, frameState) {
    var width = clampFrameWidth(Math.max(lo, Math.min(hi, window.innerWidth)));
    var combined = joinScope(label, scopeState(frameState === undefined ? state.scope : frameState));
    var scope = scopeKey(combined);
    var resp = window.__devtool_responsive;
    var fc = state.frameClient;
    if (fc || state.frameSession || (resp && resp.getFrameWindow && resp.getFrameWindow())) {
      if (width < lo || width > hi) {
        kit.showNotice('warning', 'Cannot preview width', 'Close responsive mode before switching this range.');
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
        if (saved && saved.matchesSource) ch.matchesSource = true;
        if (!ch.matchesSource && !ch.renderedAt && source && source.value && !source.base && !source.via &&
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

  function clearPanelNotice() {
    clearRuleLosingBanner();
    var notice = state.panel && state.panel.querySelector('[data-layout-notice]');
    if (notice) notice.remove();
  }

  function updateAttachButton() {
    annotateWidths();
    refreshWidths();
    var strip = state.panel && state.panel.querySelector('[data-changed-strip]');
    if (strip) strip.refreshDisclosure();
    var summary = state.panel && state.panel.querySelector('[data-rule-summary]');
    if (summary) {
      summary.textContent = pendingRuleEdits().map(function(re) { return ruleLabel(re) + ' · ' + re.property + ': ' + re.current; }).join('\n');
      summary.hidden = !summary.textContent;
    }
    mapPendingSources();
    if (extensions.widths && !extensions.source) refreshSourceRows();
    var btn = state.panel ? state.panel.querySelector('#__devtool-style-attach-btn') : null;
    if (btn) {
      var count = totalPendingChanges();
      btn.disabled = !count;
      if (mappingSends.length) mappingProgress();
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
      l0.selector = kit.getUtils().generateSelector(element);
      l0.xpath = kit.getUtils().generateXPath(element);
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
    scheduleOutlineUpdate();
  }

  // Close the style editor and clean up
  function close() {
    finishClose(false);
  }

  function finishClose(attached) {
    kit.cancelDragStrip();
    if (!state.isOpen) return;
    clearRuleLosingBanner();
    if (state.frameSession && state.frameSession.active) {
      endMainFrameSession({ closeResponsive: true });
    }
    if (!attached) attachPending();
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
      text: truncateGroupText(sourceText(element))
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
    if (src.unreadable) return 'unreadable:' + src.unreadable + JSON.stringify(src.unreadableHrefs);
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
      ch.overriddenAt || '', ch.hiddenBase || '', ch.matchesSource || '', ch.rendered || '', ch.renderedAt || '', ch.box || '',
      ch.seenAt ? String(ch.seenAt) : '',
      ch.overridesRuleEdit || '',
      ch.overridesRuleSelector || '',
      layersKey
    ].join('\x1e');
  }

  // buildGroupedAttachments groups identical per-element changes (compared after
  // CSSOM normalisation) across all ledgers into minimal style-edit blocks.
  function buildGroupedAttachments(forcedGone, mark) {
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
        var key = ch.kind === 'revert' ? 'request:' + li + ':' + ci : changeGroupKey(ch);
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
        var groupSel = (b.ledgers[0].selector || kit.displayName(b.ledgers[0].element, '')) +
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
      if (mark && !forcedGone) mark(out[out.length - 1], b.ledgers.map(function(l) { return l.element; }));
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
  function buildRuleEditAttachments(runToggleAtAttach, reviewOnly, mark, staging) {
    var pending = pendingRuleEdits();
    if (pending.length === 0) return { attachments: [], includedRuleEdits: [] };
    var groups = [];
    var included = [];

    for (var i = 0; i < pending.length; i++) {
      // A failed handoff must keep the full selection for a later retry.
      var re = staging ? Object.assign({}, pending[i]) : pending[i];
      var effectiveSnaps = re.memberSnapshots || [];
      var verifiedCount = undefined;
      if (runToggleAtAttach && re.targeted && !reviewOnly) {
        var matches = queryPageElements(re.resolvedSelector);
        if (matches.length) {
          var checked = checkRuleInScope(re.scope, re.rule, re.property, re.current, re.priority, matches, [], re.original);
          if (!checked.partial) verifiedCount = checked.effective.length;
          re.losingMembers = checked.losing;
          effectiveSnaps = checked.effective.map(function(el) { return { element: el, selector: safeGenerateSelector(el) }; });
        }
      } else if (runToggleAtAttach && !re.targeted) {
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
          var tRes = checkRuleInScope(re.scope, re.rule, re.property, re.current, re.priority, liveMembers, keepSet, re.original);
          if (!tRes.partial) verifiedCount = tRes.effective.length;
          if (!reviewOnly && tRes.losing.length > 0) {
            // Attach rechecks every ledger. Never offer edits on a previous selection.
            if (!state.editTarget && re.scope === ruleScope() && liveMembers.length === state.selection.length && liveMembers.every(isInSelection)) {
              showRuleLosingBanner(re.property, re.current, tRes.losing, liveMembers.length, re.rule, re.scope);
            } else {
              kit.showNotice('warning', 'Rule overridden', re.property + ' on ' + re.selector +
                ' no longer wins on ' + tRes.losing.length + (tRes.losing.length === 1 ? ' previously selected element.' : ' previously selected elements.'));
            }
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

      if (reviewOnly) { included.push(re); continue; }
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
        token: tokEl ? tokenFor(tokEl, re.current, re.property, re.scope, re.source) : '',
        fontNote: re.fontNote, tracksNote: re.tracksNote, layersOff: re.layersOff, threeDNote: re.threeDNote,
        verifiedCount: verifiedCount, overriddenBy: re.overrides.slice(0, 20), overriddenCount: re.overrides.length,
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
        summary: ruleLabel(g) + ' (matches ' + g.matches + ' element' + (g.matches === 1 ? '' : 's') + ')',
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
        block.placement = placementText(g.evidence, g.changes[0].sourceMap, g.matches);
        // The mapper may still be loading when the queue is drained.
        if (g.evidence) placements.push({ block: block, evidence: g.evidence, map: g.changes[0].sourceMap });
      } else block.changes = g.changes;
      if (mark) mark(block, g.memberEls);
      atts.push(block);
    }
    return { attachments: atts, includedRuleEdits: included, placements: placements };
  }

  // Build and return a style-edit (or style-rule-edit) attachment from current changes
  function attachChanges() {
    if (totalPendingChanges() === 0) {
      return null;
    }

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

  // Review is read-only. Attach checks the snapshot again before draining.
  function reviewGroups() {
    var groups = [], byHeading = Object.create(null);
    function add(selector, ch, stale, gone, excluded) {
      var scope = ch.scope || 'inline';
      var heading = selector + ' · ' + (scope === 'inline' ? 'base' : scope);
      var group = byHeading[heading];
      if (!group) {
        group = byHeading[heading] = { heading: heading, rows: [] };
        groups.push(group);
      }
      var label = ch.kind === 'revert' ? revertLabel(ch) : (ch.kind === 'remove' ? 'remove element · ' : '') +
        ch.property + ' ' + (ch.original === undefined ? '' : ch.original + ' → ') + ch.current;
      var statuses = [];
      function status(kind, detail) {
        statuses.push({ kind: kind, detail: detail || '' });
      }
      if (ch.hiddenBase) status('hidden');
      if (stale) status('stale', ', excluded');
      else if (excluded) status('excluded', ' (overridden on every match)');
      else if (gone) status('element left the page');
      if (ch.sourceMap && ch.sourceMap.kind === 'unmapped') {
        status('unmapped', ch.sourceMap.reason);
      }
      group.rows.push({ label: label, statuses: statuses });
    }
    if (state.frameClient) {
      state.frameClient.syncedChanges.forEach(function(ch) { add(ch.selector || (ch.elementRef && ch.elementRef.selector) || state.selector, ch); });
      return groups;
    }
    allLedgersWithChanges().concat(narrowOnlyWithChanges()).forEach(function(l) {
      l.changes.concat(l.requests || []).forEach(function(ch) {
        add(ch.selector || l.selector || l.xpath, ch, false, l.element && !l.element.isConnected);
      });
    });
    var eligible = buildRuleEditAttachments(true, true).includedRuleEdits;
    pendingRuleEdits().forEach(function(re) {
      add(ruleLabel(re) + ' (' + re.matches + ' matches)', re, false, false, eligible.indexOf(re) < 0);
    });
    return groups;
  }

  function reviewChanges(button, changed) {
    clearPanelNotice();
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    if (hasUnattachedRuleEdits()) revalidateRuleEdits('attach');
    var groups = reviewGroups();
    var pop = document.createElement('div');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Review changes');
    function cancel() { pop._closeMenu(); button.focus(); }
    var actions = ui.popover(pop, 'Review changes', cancel);
    var heading = pop.firstChild.firstChild;
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', '2');
    heading.tabIndex = -1;
    heading.style.outline = 'none'; // focus lands here only to announce the sheet
    var body = ui.body(pop);
    if (changed) body.appendChild(ui.caption('The changes have updated. Check them again before attaching.'));
    if (!groups.length) body.appendChild(ui.caption('No pending changes.'));
    var commonReason;
    groups.forEach(function(group) {
      group.rows.forEach(function(row) {
        var unmapped = row.statuses.filter(function(s) { return s.kind === 'unmapped'; })[0];
        var reason = unmapped ? unmapped.detail : '';
        if (commonReason === undefined) commonReason = reason;
        else if (reason !== commonReason) commonReason = '';
      });
    });
    if (commonReason) body.appendChild(ui.caption('Unmapped (' + commonReason + ')'));
    groups.forEach(function(group) {
      var header = body.appendChild(document.createElement('strong'));
      header.textContent = group.heading;
      header.style.cssText = 'flex:none;padding:6px 0 3px;border-bottom:1px solid ' + TOKENS.colors.border + ';overflow-wrap:anywhere';
      group.rows.forEach(function(row) {
        var line = body.appendChild(document.createElement('div'));
        line.dataset.reviewRow = '';
        line.tabIndex = 0;
        line.style.cssText = 'flex:none;display:flex;align-items:center;gap:4px;cursor:help';
        line.title = [row.label].concat(row.statuses.map(function(s) {
          return s.kind === 'unmapped' && s.detail ? 'unmapped (' + s.detail + ')' : s.kind + s.detail;
        })).join(' · ');
        line.appendChild(document.createElement('span')).textContent = row.label;
        row.statuses.forEach(function(status) {
          var chip = line.appendChild(document.createElement('span'));
          chip.dataset.reviewStatus = status.kind;
          chip.textContent = status.kind;
          if (status.kind === 'unmapped') chip.title = status.detail;
          else if (status.detail) {
            var detail = chip.appendChild(document.createElement('span'));
            if (status.kind !== 'stale') detail.dataset.reviewDetail = '';
            detail.textContent = status.detail;
          }
          chip.style.cssText = 'flex:0 0 auto;max-width:100%;box-sizing:border-box;font:600 11px/18px system-ui;padding:0 6px;border-radius:9px;' +
            (status.kind === 'unmapped' ? 'background:#f1f5f9;color:#475569' :
              status.kind === 'not previewed' ? 'background:#fef3c7;color:#92400e' : 'background:#fee2e2;color:#991b1b');
        });
      });
    });
    var back = actions.appendChild(ui.button('Cancel', cancel));
    back.dataset.reviewCancel = '';
    var attach = actions.appendChild(ui.button('Attach', function() {
      if (hasUnattachedRuleEdits()) revalidateRuleEdits('attach');
      if (JSON.stringify(groups) !== JSON.stringify(reviewGroups())) return reviewChanges(button, true);
      cancel();
      attachStyleEdits();
    }));
    attach.dataset.reviewSend = '';
    attach.style.cssText += ';background:' + TOKENS.colors.primary + ';color:white;border-color:transparent;font-weight:600';
    attach.disabled = !totalPendingChanges();
    mountRuleEditDialog(pop, button);
    heading.focus();
  }

  function prepareStyleAttachments(gone, staging) {
    var blocks, rules;
    var wait = mapPendingSources(true, function(mark) {
      blocks = buildGroupedAttachments(gone, mark);
      rules = buildRuleEditAttachments(true, false, mark, staging);
    });
    function publish(add) {
      (rules.placements || []).forEach(function(p) { p.block.placement = placementText(p.evidence, p.map, p.block.matches); });
      blocks.forEach(function(block) { add('style-edit', block); });
      rules.attachments.forEach(function(block) { add(block.type, block); });
    }
    return { wait: wait, rules: rules, publish: publish };
  }

  // Capture an "after" screenshot and add style-edit attachment(s) to the indicator
  function attachStyleEdits(gone) {
    if (state.frameClient && state.frameClient.active) {
      sendFrameBarrier('attach');
      return;
    }
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    // Revalidate pending rule edits at Attach; any invalidated rule converts
    // immediately to per-element changes and is included below.
    if (hasUnattachedRuleEdits()) {
      revalidateRuleEdits('attach');
    }
    var pendingLedgers = allLedgersWithChanges();
    var pendingNarrows = narrowOnlyWithChanges();
    var pendingRules = pendingRuleEdits();
    if (pendingLedgers.length === 0 && pendingNarrows.length === 0 && pendingRules.length === 0) return;

    var totalChanges = totalPendingChanges();
    var indicator = window.__devtool_indicator;
    if (!indicator || !indicator.addAttachment) {
      // Nowhere to attach to: say so rather than drop the changes.
      console.error('[StyleEditor] agnt\'s message panel is not loaded; ' + totalChanges + ' change(s) were not attached');
      return;
    }

    // Snapshot and drain synchronously, including when close() discards
    // the editor state or a frame immediately sends another operation.
    var batch = prepareStyleAttachments(gone), wait = batch.wait, ruleRes = batch.rules;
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
      batch.publish(indicator.addAttachment);
      updateAttachButton();
      var btn = state.panel && state.panel.querySelector('#__devtool-style-attach-btn');
      if (btn && !mappingSends.length && !totalPendingChanges()) {
        btn.textContent = 'Attached ' + totalChanges + ' ✓';
        setTimeout(updateAttachButton, 1600);
      }
    }
    if (!wait) return send();
    send.slots = wait.slots;
    send.complete = wait.ready.then(send);
    mappingSends.push(send);
    updateAttachButton();
    return send.complete;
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
    if (pendingLedgers.length === 0 && pendingNarrows.length === 0 && pendingRules.length === 0) return;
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
      if (toast && typeof toast.show === 'function') toast.show({ group: 'inspect', type: 'warning', title: 'Element left the page', message: msg });
      else console.warn('[StyleEditor] ' + msg);
    }
  }

  // Changes not yet attached would vanish with the page. Before it unloads
  // (a reload, a navigation, closing the tab) they go into the message
  // panel; when the panel itself unloads with the page (no agnt shell
  // around it), the browser is asked to confirm leaving.
  window.addEventListener('beforeunload', function(e) {
    // The preview displays synced changes owned by the main editor. They
    // survive a frame reload and must not trigger a leave-page prompt.
    if (localPendingChanges() === 0 && !mappingSends.length) return;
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

  function setRuleEditMatcher(fn) {
    ruleEditMatcherOverride = fn || null;
  }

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
    var text = sourceText(el).replace(/\s+/g, ' ').trim();
    return {
      xpath: kit.getUtils().generateXPath(el),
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
      if (kit.isAgntDOMNode(node)) continue;
      if (fingerprintMatches(node, ref.fingerprint)) cands.push(node);
    }
    if (cands.length === 0) return { status: 'not_found', element: null };
    if (cands.length === 1) return { status: 'matched', element: cands[0] };
    // Multiple fingerprint matches: text breaks a tie only, never refuses.
    var wantText = (ref.text || '').replace(/\s+/g, ' ').trim();
    if (wantText) {
      for (var ci = 0; ci < cands.length; ci++) {
        var ct = sourceText(cands[ci]).replace(/\s+/g, ' ').trim();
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
      kit.showNotice('warning', 'Frame disconnected', FRAME_STOPPED_MSG);
    }, session.watchdogMs);
  }

  function collectSyncPayload(session, targetElRef) {
    var ref = targetElRef || (session.element && session.element.isConnected ? serializeElementRef(session.element) : session.elementRef);
    var changes = [];
    var elements = session.elements.map(function(el) {
      var ref = serializeElementRef(el);
      var ledger = getLedger(el, false);
      if (ledger) changes = changes.concat(cloneChangesList(ledger.changes.concat(ledger.requests.filter(function(ch) {
        return ch.kind === 'revert';
      })), ref));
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

      var sTok = tokenFor(targetEl, newValue, property, scope);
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
      if (entry.changes[i].kind !== 'revert' && entry.changes[i].property === property && entry.changes[i].scope === scope) {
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
    if (missing) return missing + ' of ' + members.length + (members.length === 1 ? ' selected element changed.' : ' selected elements changed.');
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
      kit.showNotice('warning', 'Cannot preview width', msg.reason || FRAME_VERIFY_REFUSAL);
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
        kit.showNotice('warning', 'Cannot preview width', vres.reason);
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
      kit.showNotice('warning', 'Responsive mode unavailable', 'Responsive mode is not loaded.');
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
        kit.showNotice('warning', 'Cannot preview width', vr0.reason);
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
      kit.showNotice('warning', 'Cannot preview rule', err.message);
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
      if (ch.kind === 'revert') continue;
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
    kit.showNotice('warning', 'Connection lost', FRAME_PAUSED_MSG);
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
        var reason = missing + ' of ' + fc.refs.length + (fc.refs.length === 1 ? ' selected element' : ' selected elements') + ' could not be matched. ' + FRAME_FINGERPRINT_MISMATCH_MSG;
        kit.showNotice('warning', 'Element mismatch', reason);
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
        kit.showNotice('info', 'Target changed', 'The pinned rule belongs to another width. Editing selected elements.');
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
            kit.showNotice('warning', 'Edit refused', msg.reason || 'The selection changed.');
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
            kit.showNotice('warning', 'Edit refused', msg.reason);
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
        kit.showNotice('warning', 'Undo refused', msg.reason);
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
        kit.showNotice('warning', 'Cannot preview width', vr.reason);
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
      kit.showNotice('warning', 'Selection changed', 'Reopen Show at this width for the new selection.');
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
        kit.showNotice('warning', 'Cannot preview', missing ? missing + (missing === 1 ? ' selected element no longer matches.' : ' selected elements no longer match.') : 'Invalid CSS value.');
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
    isMixed: function(property) { return inspectMultiProperty(property).mixed; },
    setSelection: setSelection,
    addToSelection: addToSelection,
    removeFromSelection: removeFromSelection,
    narrowSelectionToPrimary: narrowSelectionToPrimary,
    showAtThisWidth: showAtThisWidth,
    attachChanges: attachChanges,
    attachStyleEdits: attachStyleEdits,
    pendingAttachments: function() {
      if (mappingSends.length) return Promise.all(mappingSends.map(function(send) { return send.complete; }));
    },
    isOpen: isOpen,
    startSelection: startSelection,
    createSection: kit.createSection,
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
    editProperty: function(property, value) {
      applyInlineStyleEdit(property, value, undefined, undefined, { commitStep: true });
      refreshRowForProperty(property);
      refreshAllRuleEditSlots();
    },
    scopeResize: scopeResize,
    getScopedValue: getScopedValue,
    queueResize: queueResize,
    queueRemove: queueRemove,
    queueMultiResize: queueMultiResize,
    // API callers supply the entire scope. Only the Scope picker combines choices.
    setScope: function(value) { return setScope(scopeKey(value)); },
    editScopeLabel: editScopeLabel,
    tokenFor: tokenFor,
    elementContext: elementContext,
    buildVariableUsageMap: buildVariableUsageMap,
    extractComputedStyles: extractComputedStyles,
    ColorPicker: colorPicker.ColorPicker,
    NumericSlider: numberControls.NumericSlider,
    MultiValueInput: numberControls.MultiValueInput,
    DropdownControl: valueControls.DropdownControl,
    FontPicker: fontPicker.FontPicker,
    TextInput: valueControls.TextInput,
    detectControlType: valueControls.detectControlType,
    renderControl: valueControls.renderControl,
    detectReactComponent: detectReactComponent,
    renderBoxModel: renderBoxModel,
    serializeProps: serializeProps,
    captureContextHTML: captureContextHTML,
    sendReactPropsToAgent: sendReactPropsToAgent,
    dragStrip: kit.dragStrip,
    _panelBounds: panelBounds,
    _launcher: launcher,
    _loadExtension: loadExtension,
    _placeMenu: placeMenu,
    _normaliseCssValue: normaliseCssValue,
    _historyLength: function() { return state.history.length; },
    _css: cssApi,
    _frameSync: {
      chooseWidthCandidates: widthCandidatesForCondition,
      verifyCondition: verifyConditionInWindow,
      hasUnattachedRuleEditMatching: hasUnattachedRuleEditMatching,
      setRuleEditMatcher: setRuleEditMatcher,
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

  return {
    ALWAYS_SLIDER_PROPERTIES: ALWAYS_SLIDER_PROPERTIES,
    getLedger: getLedger,
    extensions: extensions,
    loadExtension: loadExtension,
    startRedesign: startRedesign,
    narrowSelectionToPrimary: narrowSelectionToPrimary,
    readElementPropertyForMulti: readElementPropertyForMulti,
    panelGripSide: panelGripSide,
    placeMenu: placeMenu,
    refreshRowForProperty: refreshRowForProperty,
    authoredSource: authoredSource,
    rowStyle: rowStyle,
    touchedPropertiesForRuleEdit: touchedPropertiesForRuleEdit,
    editScopeLabel: editScopeLabel,
    setScopedValue: setScopedValue,
    cloneEditorModel: cloneEditorModel,
    isWidthScopeInactive: isWidthScopeInactive,
    getScopedValue: getScopedValue,
    verifyCssomSpecified: verifyCssomSpecified,
    attachPending: attachPending,
    restoreFrameGesture: restoreFrameGesture,
    previewFrameGesture: previewFrameGesture
  };
});
window.__devtool_style_editor_part.start();
