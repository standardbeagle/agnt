// The changes made to each element, with the values from before, and the undo entries
// recorded for them.
window.__devtool_style_editor_part('change-ledger', [
  'state', 'css-syntax', 'shadow-values', 'gradient-values', 'grid-values', 'stylesheets', 'kit',
  'rule-edit-panel', 'style-edits', 'requests', 'inspect-panel'
], function(
  state, cssSyntax, shadowValues, gradientValues, gridValues, stylesheets, kit, ruleEditPanel,
  styleEdits, requests, inspectPanel
) {
  'use strict';

  var SHORTHAND_LONGHANDS = cssSyntax.SHORTHAND_LONGHANDS;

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
      inspectPanel.clearPanelNotice();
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

  function getSelection() {
    return state.selection.slice();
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

  function resetRequests(ledger) {
    if (!ledger.requests) return;
    for (var i = ledger.requests.length - 1; i >= 0; i--) {
      var change = ledger.requests[i];
      if (change.kind === 'remove') requests.restoreRemoval(ledger.element, change);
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
          selector: ruleEditPanel.ruleLabel(rule), property: rule.property, scope: rule.scope, source: rule.source,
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

  // Scopes share one rendered baseline per element and property. Later
  // reads can already include an inline or scoped preview. Pseudo-elements
  // have their own computed styles and never share the element's baseline.
  function captureOriginal(originals, property, scope, record, width) {
    record.capturedWidth = width || window.innerWidth;
    if (!stylesheets.isPseudoElement(scope)) {
      var prefix = property + '|';
      var keys = Object.keys(originals);
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        if (key.indexOf(prefix) !== 0 || stylesheets.isPseudoElement(key.slice(prefix.length))) continue;
        var first = originals[key];
        record.value = first.rendered !== undefined ? first.rendered : first.value;
        record.capturedWidth = first.capturedWidth || record.capturedWidth;
        break;
      }
    }
    var src = record.source;
    if (src && src.value && !src.base && !src.via && src.value !== record.value &&
        styleEdits.matchesRenderedValue(record.scopeElement, property, scope, src.value, record.value)) {
      record.matchesSource = true;
    }
    if (scope !== 'inline' && src && src.selector && !src.base && src.value && !src.via) {
      record.rendered = record.value;
      record.value = src.value;
    }
    originals[property + '|' + scope] = record;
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

  // Check whether an inline style property has been edited on any selected element.
  function isInlineStyleEdited(property) {
    return ruleEditPanel.rowHasQueuedChange(property);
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

  // The history slot originally held shadow layers. Preserve the full
  // disabled list separately from the CSS in the other editors too.
  function cloneEditorModel(layers) {
    if (layers && layers.kind === 'image') return { kind: 'image', layers: gradientValues.cloneBackgroundLayers(layers.layers) };
    if (layers && layers.items) return gridValues.cloneTrackModel(layers);
    if (layers && layers.length && layers[0].fields) return JSON.parse(JSON.stringify(layers));
    return shadowValues.cloneShadowLayers(layers);
  }

  // Return a copy of the changes array for element (or primary when omitted).
  function getChanges(element) {
    if (element) {
      var ledger = getLedger(element, false);
      return ledger ? ledger.changes.concat(ledger.requests) : [];
    }
    return state.selectedElement ? getChanges(state.selectedElement) : state.changes.slice();
  }

  return {
    nextHistoryId: nextHistoryId,
    clearInlineProperty: clearInlineProperty,
    safeGenerateSelector: safeGenerateSelector,
    getLedger: getLedger,
    syncPrimaryLedger: syncPrimaryLedger,
    allLedgersWithChanges: allLedgersWithChanges,
    narrowOnlyWithChanges: narrowOnlyWithChanges,
    totalPendingChanges: totalPendingChanges,
    localPendingChanges: localPendingChanges,
    activeSelection: activeSelection,
    getSelection: getSelection,
    snapshotLedgerFor: snapshotLedgerFor,
    snapshotLedger: snapshotLedger,
    restoreLedgerFor: restoreLedgerFor,
    restoreLedger: restoreLedger,
    resetRequests: resetRequests,
    attachedChangesFor: attachedChangesFor,
    captureOriginal: captureOriginal,
    recordHistory: recordHistory,
    isInlineStyleEdited: isInlineStyleEdited,
    countCategoryChanges: countCategoryChanges,
    cloneEditorModel: cloneEditorModel,
    getChanges: getChanges
  };
});
