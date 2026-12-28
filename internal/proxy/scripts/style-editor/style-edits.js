// Applies a style edit to the selected elements, on the base style or in a scope.
window.__devtool_style_editor_part('style-edits', [
  'state', 'number-values', 'shadow-values', 'stylesheets', 'kit', 'change-ledger', 'page-selection',
  'edit-scope', 'rule-target', 'visual-guards', 'shadow-control', 'value-controls', 'css-variables',
  'rule-edits', 'rule-edit-checks', 'rule-edit-panel', 'requests', 'design-state', 'style-rows',
  'frame-owner-edits', 'frame-owner', 'frame-client', 'inspect-panel'
], function(
  state, numberValues, shadowValues, stylesheets, kit, changeLedger, pageSelection, editScope,
  ruleTarget, visualGuards, shadowControl, valueControls, cssVariables, ruleEdits, ruleEditChecks,
  ruleEditPanel, requests, designState, styleRows, frameOwnerEdits, frameOwner, frameClient,
  inspectPanel
) {
  'use strict';

  var STRUCTURED_PROPERTIES = valueControls.STRUCTURED_PROPERTIES;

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
    var subs = [], targets = changeLedger.getSelection();
    edits.forEach(function(edit) {
      applyMultiStyleEdit(targets, edit.property, targets.map(function() { return edit.value; }),
        undefined, undefined, { collect: subs, forceQueue: true });
      styleRows.refreshRowForProperty(edit.property);
    });
    if (!subs.length) return;
    if (!state.redoing) state.redo = [];
    state.history.push({ id: changeLedger.nextHistoryId(), multi: true,
      paste: { targets: targets, edits: edits }, property: 'paste', scope: editScope.editScopeLabel(),
      element: state.selectedElement, subs: subs, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
  }

  // readElementPropertyForMulti reads the most authored/current value for one
  // element so multi-select can detect mixed values and mixed units accurately.
  function readElementPropertyForMulti(el, property) {
    if (!el) return '';
    var label = editScope.editScopeLabel();
    var ledger = changeLedger.getLedger(el, false);
    if (ledger) {
      for (var i = 0; i < ledger.changes.length; i++) {
        if (ledger.changes[i].property === property && ledger.changes[i].scope === label) {
          return String(ledger.changes[i].current || '').trim();
        }
      }
    }
    if (label !== 'inline') {
      var sv = editScope.getScopedValue(el, label, property);
      if (sv) return sv.trim();
      var pending = ruleEdits.findActiveRuleEditForElement(el, property);
      if (pending) return pending.current;
    } else {
      var inl = el.style ? el.style.getPropertyValue(property).trim() : '';
      if (inl) return inl;
    }
    if (STRUCTURED_PROPERTIES[property]) {
      if (property === 'font-family') {
        try {
          var fsrc = stylesheets.authoredSourceFor(el, property, label === 'inline' ? '' : label);
          if (fsrc && fsrc.selector && !fsrc.via && fsrc.value && fsrc.value.indexOf('var(') === -1) {
            return fsrc.value.trim();
          }
        } catch (e) { /* fallback */ }
        return stylesheets.rowStyle(el).getPropertyValue(property).trim();
      }
      var vis = visualGuards.readVisualSourceValue(el, property);
      if (vis) return String(vis).trim();
    } else {
      try {
        var src = stylesheets.authoredSourceFor(el, property, label === 'inline' ? '' : label);
        if (src && src.selector && !src.via && src.value && src.value.indexOf('var(') === -1) {
          return src.value.trim();
        }
      } catch (e2) { /* fallback */ }
    }
    return stylesheets.rowStyle(el).getPropertyValue(property).trim();
  }

  function inspectMultiProperty(property) {
    var sel = changeLedger.activeSelection();
    if (state.editTarget) {
      var pending = state.ruleEdits.filter(function(re) { return ruleTarget.targetsEdit(re) && re.property === property; });
      var last = pending[pending.length - 1];
      var match = state.editTarget.match;
      var decl = match && stylesheets.readRuleDeclForProp(match.rule, property);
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
        var norm = stylesheets.normaliseCssValue(property, v);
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

  // Resolve the authored declaration before the preview changes the element.
  // Grid tracks need layout to serialize as used pixel sizes. Keep the probe
  // in agnt's shadow root so page selectors and list observers never see it.
  function matchesRenderedValue(el, property, scope, value, rendered) {
    var mount = window.__devtoolGetMountRoot && window.__devtoolGetMountRoot();
    if (!el || !el.isConnected || !mount || !rendered) return false;
    var css = stylesheets.rowStyle(el, scope);
    var context = el.ownerDocument.createElement('div');
    context.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;overflow:hidden';
    var parent = stylesheets.isPseudoElement(scope) ? el : el.parentElement;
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

  // applyMultiStyleEdit applies one user edit across multiple selected elements
  // as ONE history step whose subs cover every element (per-element ledgers).
  function applyMultiStyleEdit(targets, property, valuesByIndex, beforePrimary, inlineBeforePrimary, opts) {
    if (state.frameClient && state.frameClient.active) {
      frameClient.commitFrameEdit(property, valuesByIndex[0], { values: valuesByIndex, scope: editScope.editScopeLabel() });
      return;
    }
    var label = editScope.editScopeLabel();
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
      var ledger = changeLedger.getLedger(el, true);
      var isPrimary = (el === state.selectedElement);
      var before = opts && opts.frameMembers ? opts.frameMembers[ti].original : isPrimary ? beforePrimary : undefined;
      var inlineBefore = isPrimary ? inlineBeforePrimary : undefined;

      if (isScoped) {
        if (inlineBefore !== undefined) {
          if (inlineBefore) el.style.setProperty(property, inlineBefore);
          else el.style.removeProperty(property);
        }
        var skey = property + '|' + label;
        var sSnap = changeLedger.snapshotLedgerFor(ledger, [property], label);
        if (!ledger.originalValues[skey]) {
          changeLedger.captureOriginal(ledger.originalValues, property, label, {
            value: before !== undefined && before !== '' ? String(before).trim() : stylesheets.rowStyle(el).getPropertyValue(property).trim(),
            scopeElement: el,
            inline: '',
            source: stylesheets.authoredSource(el, property, '', label)
          }, opts && opts.seenAt);
        }
        var prevScopedShadowModel = (isPrimary && opts && opts.prevShadowModel !== undefined)
          ? changeLedger.cloneEditorModel(opts.prevShadowModel)
          : shadowControl.getSavedShadowModel(el, property, label);
        var prevScoped = editScope.setScopedValue(el, label, property, newValue);
        if (opts && opts.shadowModel !== undefined) {
          shadowControl.setSavedShadowModel(el, property, label, opts.shadowModel);
        }
        var stoken = cssVariables.tokenFor(el, newValue, property, label);
        var sfound = false;
        for (var si = 0; si < ledger.changes.length; si++) {
          if (ledger.changes[si].property === property && ledger.changes[si].scope === label) {
            ledger.changes[si].current = newValue;
            ledger.changes[si].token = stoken;
            ruleEdits.markScopedOverride(el, ledger.changes[si]);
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
          ruleEdits.markScopedOverride(el, sEntry);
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
      var iSnap = changeLedger.snapshotLedgerFor(ledger, [property], 'inline');
      var prevShadowModel = (isPrimary && opts && opts.prevShadowModel !== undefined)
        ? changeLedger.cloneEditorModel(opts.prevShadowModel)
        : shadowControl.getSavedShadowModel(el, property, 'inline');

      var ov = ledger.originalValues[key];
      if (ov && ov.resize) {
        ov.resize = false;
        ov.inline = inlineNow ? String(inlineNow).trim() : '';
        stylesheets.rememberWritten(el, property, ov.inline, ov.source);
        for (var rc = 0; rc < ledger.changes.length; rc++) {
          if (ledger.changes[rc].property === property && ledger.changes[rc].scope === 'inline') delete ledger.changes[rc].resize;
        }
      }

      if (!ledger.originalValues[key]) {
        var rec0 = stylesheets.writtenRecord(el, property);
        var prevInlineOrig = rec0 ? rec0.origInline : (inlineNow ? String(inlineNow).trim() : '');
        var src0 = rec0 ? rec0.source : stylesheets.authoredSource(el, property, prevInlineOrig);
        changeLedger.captureOriginal(ledger.originalValues, property, 'inline', {
          value: before !== undefined && before !== '' ? String(before).trim() : getComputedStyle(el).getPropertyValue(property).trim(),
          scopeElement: el,
          inline: prevInlineOrig,
          gridDeclarations: partialGrid,
          source: src0
        }, opts && opts.seenAt);
        stylesheets.rememberWritten(el, property, prevInlineOrig, src0);
      }

      var matchingRuleEdit = ruleEdits.findActiveRuleEditForElement(el, property);
      var inlinePrio = matchingRuleEdit && ruleEdits.needsImportantForPerElementOverride(el, property, matchingRuleEdit) ? 'important' : '';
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

      var token = cssVariables.tokenFor(el, newValue, property);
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
      changeLedger.getLedger(sub.elementRef, false).changes.forEach(function(ch) {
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
          id: changeLedger.nextHistoryId(),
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

    inspectPanel.updateAttachButton();
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }
    pageSelection.updateSelectionOutlines();
    if (!isScoped) designState.dispatchDesignStateEdit(property, primaryValue, undefined);
  }

  // before/inlineBefore: the element's computed and inline values before this
  // edit, when the caller already wrote it (the palette writes the inline
  // style first, so reading computed here would see the new value).
  function applyInlineStyleEdit(property, newValue, before, inlineBefore, opts) {
    if (state.editTarget && !state.frameClient && !state.redoing && !state.applyingFrameOp) {
      ruleTarget.editTargetProperty(property, newValue, opts);
      return;
    }
    if (!editScope.scopeAvailable(state.scope, changeLedger.activeSelection())) {
      if (inlineBefore !== undefined && state.selectedElement) {
        if (inlineBefore) state.selectedElement.style.setProperty(property, inlineBefore);
        else state.selectedElement.style.removeProperty(property);
      }
      return;
    }
    if (state.frameClient && state.frameClient.active && !state.applyingFramePreview) {
      frameClient.commitFrameEdit(property, newValue, {
        scope: state.scope !== 'base' ? editScope.editScopeLabel() : state.frameClient.scopeLabel,
        original: before
      });
      return;
    }
    var element = state.selectedElement;
    if (!element) return;
    if (!state.applyingFrameOp && changeLedger.activeSelection().some(frameOwnerEdits.isElementLockedByFrame)) return;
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
      ? changeLedger.cloneEditorModel(opts.prevShadowModel)
      : shadowControl.getSavedShadowModel(element, property, 'inline');
    changeLedger.recordHistory(element, property, inlineNow, opts && opts.commitStep ? true : false, prevFontNote, prevLayersOff, prevShadowModel, prevTracksNote);

    // A typed value over a queued resize of the same property: the change
    // becomes an ordinary inline one (the preview below goes), keeping the
    // original value from before the resize.
    var ov = state.originalValues[key];
    if (ov && ov.resize) {
      ov.resize = false;
      ov.inline = inlineNow ? String(inlineNow).trim() : '';
      stylesheets.rememberWritten(element, property, ov.inline, ov.source);
      for (var rc = 0; rc < state.changes.length; rc++) {
        if (state.changes[rc].property === property && state.changes[rc].scope === 'inline') {
          delete state.changes[rc].resize;
          delete state.changes[rc].fixedNote;
        }
      }
    }

    // Capture original on first edit
    if (!state.originalValues[key]) {
      var rec0 = stylesheets.writtenRecord(element, property);
      // An inline value agnt wrote earlier (attached already) is a preview,
      // not the page's style attribute: the page's own inline value and rule
      // come from the first time agnt wrote this property.
      var prevInline = rec0 ? rec0.origInline : (inlineNow ? String(inlineNow).trim() : '');
      var src0 = rec0 ? rec0.source : stylesheets.authoredSource(element, property, prevInline);
      changeLedger.captureOriginal(state.originalValues, property, 'inline', {
        value: before !== undefined && before !== '' ? String(before).trim() : getComputedStyle(element).getPropertyValue(property).trim(),
        scopeElement: element,
        inline: prevInline,
        source: src0
      });
      stylesheets.rememberWritten(element, property, prevInline, src0);
    }

    var matchingSingleRuleEdit = ruleEdits.findActiveRuleEditForElement(element, property);
    var singleInlinePrio = matchingSingleRuleEdit && ruleEdits.needsImportantForPerElementOverride(element, property, matchingSingleRuleEdit) ? 'important' : '';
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
    var token = cssVariables.tokenFor(element, newValue, property);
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

    inspectPanel.updateAttachButton();
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }

    // Notify the mini palette so it can mirror this change. The
    // applyingRemoteDesignState guard skips the dispatch when this edit is
    // itself the result of a palette-originated event we're applying.
    // See the design-state listener below for the shared sync wiring.
    designState.dispatchDesignStateEdit(property, newValue);
  }

  // applyScopedEdit is applyInlineStyleEdit for a state or breakpoint scope.
  // An edit mirrored from the palette has already been written inline; it
  // moves into the scoped rule and the inline value is put back.
  function applyScopedEdit(element, property, newValue, before, inlineBefore, opts) {
    if (state.frameClient && state.frameClient.active && !state.applyingFramePreview) {
      frameClient.commitFrameEdit(property, newValue, {
        element: element,
        scope: editScope.editScopeLabel(),
        original: before
      });
      return;
    }
    if (!state.applyingFrameOp && frameOwnerEdits.isElementLockedByFrame(element)) return;
    var label = editScope.editScopeLabel();
    if (inlineBefore !== undefined) {
      if (inlineBefore) element.style.setProperty(property, inlineBefore);
      else element.style.removeProperty(property);
    }
    var key = property + '|' + label;
    if (!state.originalValues[key]) {
      changeLedger.captureOriginal(state.originalValues, property, label, {
        value: before !== undefined && before !== '' ? String(before).trim() : stylesheets.rowStyle(element).getPropertyValue(property).trim(),
        scopeElement: element,
        inline: '',
        source: stylesheets.authoredSource(element, property, '', label)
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
      ? changeLedger.cloneEditorModel(opts.prevShadowModel)
      : shadowControl.getSavedShadowModel(element, property, label);
    var prev = editScope.setScopedValue(element, label, property, newValue);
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
    var token = cssVariables.tokenFor(element, newValue, property, label);
    var found = false;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === property && state.changes[i].scope === label) {
        state.changes[i].current = newValue;
        state.changes[i].token = token;
        ruleEdits.markScopedOverride(element, state.changes[i]);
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
      ruleEdits.markScopedOverride(element, sEntry);
      state.changes.push(sEntry);
    }
    inspectPanel.updateAttachButton();
  }

  // Reset a single inline style edit across all selected elements: removes
  // the override and removes the entry from each element's ledger.
  function resetInlineStyleEdit(property) {
    if (state.frameClient && state.frameClient.active) {
      frameClient.sendFrameBarrier('reset', { property: property });
      return;
    }
    var targets = changeLedger.activeSelection();
    if (targets.length === 0) return;
    if (!state.applyingFrameOp && targets.some(frameOwnerEdits.isElementLockedByFrame)) return;

    // In a state or width scope the row's reset undoes that scoped edit.
    var scope = editScope.editScopeLabel();
    for (var rei = state.ruleEdits.length - 1; rei >= 0; rei--) {
      var re = state.ruleEdits[rei];
      if (!re || re.attached || re.converted || re.property !== property || re.scope !== stylesheets.ruleScope()) continue;
      if (state.editTarget ? !ruleTarget.targetsEdit(re) : !targets.some(function(el) { return stylesheets.matchesSelectorSafe(el, re.resolvedSelector); })) continue;
      if (stylesheets.isRuleInDocument(re.rule) && re.steps && re.steps.length > 0) {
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
            ruleEdits.restoreRuleProps(re.rule, re.shorthandOrigin.props, re.shorthandOrigin.shorthand);
          } else {
            ruleEdits.restoreRuleProps(re.rule, firstProps, re.property);
            kit.showNotice('info', 'Reset as longhand', re.property + ' was written back as a longhand because another edited property shares ' + re.shorthandOrigin.shorthand + '.');
          }
        } else {
          ruleEdits.restoreRuleProps(re.rule, firstProps, re.property);
        }
      }
      for (var hi = state.history.length - 1; hi >= 0; hi--) {
        if (state.history[hi] && state.history[hi].isRuleEdit && state.history[hi].ruleEditId === re.id && !state.history[hi].attached) {
          state.history.splice(hi, 1);
        }
      }
      ruleTarget.discardEmptyTargetRule(re.rule);
      state.ruleEdits.splice(rei, 1);
    }
    if (!ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.stopRuleEditRevalidation();
    if (editScope.scopeState(scope)) editScope.applyForcedState();
    if (state.editTarget) {
      state.editTarget.refused = null;
      ruleEditPanel.clearRuleLosingBanner();
      inspectPanel.updateAttachButton();
      pageSelection.updateSelectionOutlines();
      styleRows.refreshRowForProperty(property);
      return;
    }
    for (var ti = 0; ti < targets.length; ti++) {
      var element = targets[ti];
      var ledger = changeLedger.getLedger(element, true);
      shadowControl.setSavedShadowModel(element, property, scope, null);
      if (scope !== 'inline') {
        var sorig = ledger.originalValues[property + '|' + scope];
        editScope.setScopedValue(element, scope, property, sorig && sorig.resize ? sorig.scopedPrev || '' : '');
        if (sorig && sorig.resize) requests.dropQueuedResizeHistory(element, property, scope);
        requests.notifyTransformMoved(element);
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
        requests.dropQueuedResizeHistory(element, property, 'inline');
        requests.notifyTransformMoved(element);
        continue;
      }
      var rec = stylesheets.writtenRecord(element, property);
      if (orig) {
        delete ledger.originalValues[key];
      }

      var hadInline = orig ? orig.inline : (rec ? rec.origInline : null);
      if (hadInline !== null) {
        if (hadInline) element.style.setProperty(property, hadInline);
        else changeLedger.clearInlineProperty(element, property);
        if (orig) restoreGridDeclarations(element, orig.gridDeclarations);
      }

      for (var i = ledger.changes.length - 1; i >= 0; i--) {
        if (ledger.changes[i].property === property && ledger.changes[i].scope === 'inline') {
          ledger.changes.splice(i, 1);
          break;
        }
      }
    }

    inspectPanel.updateAttachButton();
    for (var bri = 0; bri < targets.length; bri++) {
      frameOwner.bumpFrameRevisionsForElement(targets[bri], property, scope);
    }
    if (state.boxModelContainer && state.boxModelContainer.refresh) {
      state.boxModelContainer.refresh();
    }
    pageSelection.updateSelectionOutlines();
  }

  return {
    restoreGridDeclarations: restoreGridDeclarations,
    commitPaste: commitPaste,
    readElementPropertyForMulti: readElementPropertyForMulti,
    inspectMultiProperty: inspectMultiProperty,
    matchesRenderedValue: matchesRenderedValue,
    applyMultiStyleEdit: applyMultiStyleEdit,
    applyInlineStyleEdit: applyInlineStyleEdit,
    applyScopedEdit: applyScopedEdit,
    resetInlineStyleEdit: resetInlineStyleEdit
  };
});
