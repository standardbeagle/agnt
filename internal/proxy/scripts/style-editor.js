// The style editor itself: the last part. It loads extensions, publishes
// window.__devtool_style_editor and starts all parts (style-editor/parts.js).
window.__devtool_style_editor_part('editor', [
  'theme', 'state', 'css-syntax', 'color-values', 'number-values', 'grid-values', 'stylesheets', 'kit',
  'panel-place', 'change-ledger', 'page-selection', 'edit-scope', 'visual-guards', 'color-picker',
  'number-controls', 'font-catalog', 'font-picker', 'shadow-control', 'gradient-layer', 'grid-overlay',
  'grid-control', 'value-controls', 'css-variables', 'box-model', 'rule-edits', 'rule-edit-checks',
  'rule-edit-panel', 'style-edits', 'requests', 'undo-history', 'design-state', 'style-rows',
  'react-props', 'source-rows', 'attachments', 'frame-protocol', 'frame-owner-edits', 'frame-owner',
  'frame-client', 'inspect-panel'
], function(
  theme, state, cssSyntax, colorValues, numberValues, gridValues, stylesheets, kit, panelPlace,
  changeLedger, pageSelection, editScope, visualGuards, colorPicker, numberControls, fontCatalog,
  fontPicker, shadowControl, gradientLayer, gridOverlay, gridControl, valueControls, cssVariables,
  boxModel, ruleEdits, ruleEditChecks, ruleEditPanel, styleEdits, requests, undoHistory, designState,
  styleRows, reactProps, sourceRows, attachments, frameProtocol, frameOwnerEdits, frameOwner,
  frameClient, inspectPanel
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var SHORTHAND_LONGHANDS = cssSyntax.SHORTHAND_LONGHANDS;
  var SCOPE_OID_ATTR = editScope.SCOPE_OID_ATTR;
  var FORCE_STATE_ATTR = editScope.FORCE_STATE_ATTR;
  var GRID_OVERLAY_MAX_TRACKS = gridValues.GRID_OVERLAY_MAX_TRACKS;
  var cssApi = visualGuards.cssApi;
  var mappingSends = sourceRows.mappingSends;

  var extensions = Object.create(null);
  var extensionFactories = Object.create(null);
  var extensionLoads = Object.create(null);
  function extensionHost() {
    return {
      load: loadExtension,
      numericSlider: numberControls.NumericSlider, numericUnit: numberValues.parseNumericUnit,
      colorPicker: colorPicker.ColorPicker, tokenSelect: cssVariables.tokenSelect, fontPicker: fontPicker.FontPicker, shadowControl: shadowControl.ShadowControl, fontStatus: fontCatalog.fontStatus,
      bindExtension: function(name, adapter) { return extensionFactories[name](adapter); },
      info: function(message) { kit.showNotice('info', 'Inspect', message); },
      warn: function(message) { kit.showNotice('warning', 'Inspect', message); },
      authoredInline: function(el) { return changeLedger.getLedger(el, true).authoredInline; },
      rgbToHsl: colorValues.rgbToHsl, hslToRgb: colorValues.hslToRgb, encodeColor: colorValues.formatColor,
      copiedChanges: function() {
        return state.changes.filter(function(c) { return c.scope === editScope.editScopeLabel(); });
      },
      editableSelection: function() {
        return !state.editTarget && !(state.frameClient && state.frameClient.active) &&
          !changeLedger.getSelection().some(frameOwnerEdits.isElementLockedByFrame);
      },
      overlayZ: SE_Z.panel - 1, sheetLabel: stylesheets.sheetLabel, parseColor: colorValues.parseColor, formatColor: colorValues.formatRgbOrRgba,
      scopedOid: editScope.scopedOid,
      wins: stylesheets.declarationWins, chooseWidth: sourceRows.chooseWidth,
      specificity: cssSyntax.selectorSpecificity, declaration: stylesheets.readRuleDeclForProp,
      ruleInScope: stylesheets.ruleInScope, selectorForScope: stylesheets.selectorForScope,
      widthRules: function(el, prop, entries, visit) {
        return stylesheets.findWinningRuleForElement(el, prop, '', false, entries, visit).unreadable;
      },
      dragStrip: kit.dragStrip, ui: ui, css: cssApi, groups: cssSyntax.groupSegmentItems, segments: cssSyntax.splitTopLevelCommas,
      readValue: visualGuards.readVisualSourceValue, openGuard: visualGuards.runVisualOpenGuard, emitGuard: visualGuards.runVisualEmitGuard,
      sourceText: stylesheets.sourceText,
      pauseTransitions: function(el, property) {
        return visualGuards.pauseTransitions(el, property, visualGuards.transitionProperties(el));
      },
      probeWouldInterrupt: function(el, property) {
        return visualGuards.probeWouldInterruptAnimation(el, property, visualGuards.transitionProperties(el));
      },
      ruleSentinels: ruleEdits.ruleSentinels,
      scopeState: editScope.scopeState, forceToken: editScope.forceToken, rowStyle: stylesheets.rowStyle,
      baseSelector: function(selector) {
        return cssSyntax.splitSelectorList(selector).every(function(part) { return !!stylesheets.selectorForScope(part.trim(), ''); });
      },
      scopeCondition: editScope.scopeCondition, scopeLabel: editScope.editScopeLabel, getScoped: editScope.getScopedValue, setScoped: editScope.setScopedValue,
      // Hover replay reuses forced-state selectors and the scoped rule map.
      flushScoped: editScope.flushScoped, containerMatches: editScope.containerMatches, hoverCss: editScope.pageStateCss, forceAttribute: FORCE_STATE_ATTR, oidAttribute: SCOPE_OID_ATTR,
      change: function(prop) {
        return changeLedger.snapshotLedger([prop], editScope.editScopeLabel()).changes.map(function(c) { return c.change; })[0];
      },
      importantDeclaration: function(el, property) {
        return el.style.getPropertyPriority(property) === 'important' || stylesheets.hasAnyImportantRuleForElement(el, property);
      },
      commitPaste: styleEdits.commitPaste,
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
      selection: changeLedger.getSelection, isOpen: inspectPanel.isOpen, scope: function() { return state.scope; },
      panel: function() { return state.panel; },
      select: function(el) {
        pageSelection.reselectElement(el, changeLedger.safeGenerateSelector(el), kit.getUtils().generateXPath(el), pageSelection.captureElementScreenshot(el));
      },
      popoverClose: kit.popoverClose, styleIconButton: kit.styleIconButton,
      placeMenu: panelPlace.placeMenu, TOKENS: TOKENS, SE_Z: SE_Z, createSection: kit.createSection,
      safeGenerateSelector: changeLedger.safeGenerateSelector, authoredSourceFor: stylesheets.authoredSourceFor,
      singleClass: stylesheets.singleClass, scanUtilities: stylesheets.scanUtilities,
      walk: stylesheets.walkReadableRules, splitSelectors: cssSyntax.splitSelectorList, escapeIdent: cssSyntax.escapeCssIdent, authored: stylesheets.authoredSource, sheets: stylesheets.allPageStyleSheets,
      longhands: SHORTHAND_LONGHANDS, shorthands: cssSyntax.shorthandsFor,
      normalize: stylesheets.normaliseCssValueViaSheet, color: colorValues.parseColor,
      grid: {
        source: visualGuards.readVisualSourceValue, openGuard: visualGuards.runVisualOpenGuard, emitGuard: visualGuards.runVisualEmitGuard,
        tracks: gridControl.GridTracksControl, trackGuard: gridControl.makeGridGuardOpts, addTrack: gridValues.withGridTrack, sizes: gridValues.parseResolvedTrackSizes, gap: gridValues.readResolvedGapPx,
        overlay: gridOverlay.createGridOverlay, limit: GRID_OVERLAY_MAX_TRACKS
      },
      gradientStopBar: gradientLayer.gradientStopBar,
      detectReactComponent: reactProps.detectReactComponent
    };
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

  // Export public API. In a proxied page the always-injected bundle carries
  // style-editor-loader.js, whose stand-in is already window.__devtool_style_editor
  // and is the object callers hold: hand it the real API. Loaded on its own
  // (tests, or no loader), publish the API directly.
  var publicApi = {
    open: inspectPanel.open,
    close: inspectPanel.close,
    toggle: inspectPanel.toggle,
    getState: inspectPanel.getState,
    getChanges: changeLedger.getChanges,
    getRuleEdits: ruleEdits.getRuleEdits,
    applyToRule: ruleEditPanel.applyToRule,
    addToRule: ruleEditPanel.addToRule,
    findSharedRule: ruleEdits.resolveRuleEditAction,
    findCandidateRules: ruleEdits.findCandidateRulesForSelection,
    revalidateRuleEdits: ruleEditChecks.revalidateRuleEdits,
    getSelection: changeLedger.getSelection,
    isMixed: function(property) { return styleEdits.inspectMultiProperty(property).mixed; },
    setSelection: pageSelection.setSelection,
    addToSelection: pageSelection.addToSelection,
    removeFromSelection: pageSelection.removeFromSelection,
    narrowSelectionToPrimary: pageSelection.narrowSelectionToPrimary,
    showAtThisWidth: frameOwner.showAtThisWidth,
    attachChanges: attachments.attachChanges,
    attachStyleEdits: attachments.attachStyleEdits,
    pendingAttachments: function() {
      if (mappingSends.length) return Promise.all(mappingSends.map(function(send) { return send.complete; }));
    },
    isOpen: inspectPanel.isOpen,
    startSelection: pageSelection.startSelection,
    createSection: kit.createSection,
    showPanel: inspectPanel.showPanel,
    hidePanel: inspectPanel.hidePanel,
    discoverCSSVariables: cssVariables.discoverCSSVariables,
    authoredSource: stylesheets.authoredSource,
    authoredSourceFor: stylesheets.authoredSourceFor,
    undo: undoHistory.undo,
    redo: undoHistory.redo,
    // editVariable(name, value, scopeElement, scopeSelector): a token edit,
    // as the CSS Variables rows make it (for scripted callers and tests).
    editVariable: cssVariables.applyVariableEdit,
    // editProperty(property, value): a typed edit through the same path as a
    // row (one history step, every selected element).
    editProperty: function(property, value) {
      styleEdits.applyInlineStyleEdit(property, value, undefined, undefined, { commitStep: true });
      styleRows.refreshRowForProperty(property);
      ruleEditPanel.refreshAllRuleEditSlots();
    },
    scopeResize: requests.scopeResize,
    getScopedValue: editScope.getScopedValue,
    queueResize: requests.queueResize,
    queueRemove: requests.queueRemove,
    queueMultiResize: requests.queueMultiResize,
    // API callers supply the entire scope. Only the Scope picker combines choices.
    setScope: function(value) { return editScope.setScope(editScope.scopeKey(value)); },
    editScopeLabel: editScope.editScopeLabel,
    tokenFor: cssVariables.tokenFor,
    elementContext: stylesheets.elementContext,
    buildVariableUsageMap: cssVariables.buildVariableUsageMap,
    extractComputedStyles: styleRows.extractComputedStyles,
    ColorPicker: colorPicker.ColorPicker,
    NumericSlider: numberControls.NumericSlider,
    MultiValueInput: numberControls.MultiValueInput,
    DropdownControl: valueControls.DropdownControl,
    FontPicker: fontPicker.FontPicker,
    TextInput: valueControls.TextInput,
    detectControlType: valueControls.detectControlType,
    renderControl: valueControls.renderControl,
    detectReactComponent: reactProps.detectReactComponent,
    renderBoxModel: boxModel.renderBoxModel,
    serializeProps: reactProps.serializeProps,
    captureContextHTML: reactProps.captureContextHTML,
    sendReactPropsToAgent: reactProps.sendReactPropsToAgent,
    dragStrip: kit.dragStrip,
    _panelBounds: panelPlace.panelBounds,
    _launcher: panelPlace.launcher,
    _loadExtension: loadExtension,
    _placeMenu: panelPlace.placeMenu,
    _normaliseCssValue: stylesheets.normaliseCssValue,
    _historyLength: function() { return state.history.length; },
    _css: cssApi,
    _frameSync: {
      chooseWidthCandidates: frameProtocol.widthCandidatesForCondition,
      verifyCondition: frameProtocol.verifyConditionInWindow,
      hasUnattachedRuleEditMatching: frameProtocol.hasUnattachedRuleEditMatching,
      setRuleEditMatcher: frameProtocol.setRuleEditMatcher,
      makeFingerprint: frameProtocol.makeElementFingerprint,
      fingerprintMatches: frameProtocol.fingerprintMatches,
      serializeElementRef: frameProtocol.serializeElementRef,
      resolveElementRef: frameProtocol.resolveElementRef,
      openSessionWithPort: frameOwner.openFrameSessionWithPort,
      acceptPort: frameClient.acceptFramePort,
      commitEdit: frameClient.commitFrameEdit,
      sendBarrier: frameClient.sendFrameBarrier,
      selectElement: frameClient.selectFrameElement,
      restartEpoch: frameOwner.restartMainEpoch,
      endMainSession: frameOwner.endMainFrameSession,
      endFrameClient: frameClient.endFrameClientSession,
      requestResync: frameClient.requestFrameResync,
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
  designState.attachDesignStateListener();

  // A resize-handle release (transform.js) changed the selected element's
  // size: the box model and the width/height rows show the new values.
  document.addEventListener('devtool:transform-resized', function(e) {
    if (!state.isOpen || !e || !e.detail || e.detail.element !== state.selectedElement) return;
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }
    styleRows.refreshRowForProperty('width');
    styleRows.refreshRowForProperty('height');
  });

  return {
    extensions: extensions,
    extensionLoads: extensionLoads,
    loadExtension: loadExtension,
    publicApi: publicApi
  };
});
window.__devtool_style_editor_part.start();
