// "Show at this width", on the page: applies the edits the frame sends.
window.__devtool_style_editor_part('frame-owner-edits', [
  'state', 'stylesheets', 'change-ledger', 'edit-scope', 'rule-target', 'css-variables', 'rule-edits',
  'style-edits', 'style-rows', 'frame-protocol', 'frame-owner', 'inspect-panel'
], function(
  state, stylesheets, changeLedger, editScope, ruleTarget, cssVariables, ruleEdits, styleEdits,
  styleRows, frameProtocol, frameOwner, inspectPanel
) {
  'use strict';

  var FRAME_FINGERPRINT_MISMATCH_MSG = frameProtocol.FRAME_FINGERPRINT_MISMATCH_MSG;

  function isElementLockedByFrame(el) {
    var session = state.frameSession;
    return !!(el && session && session.active && (session.elements.indexOf(el) >= 0 ||
      (session.target && stylesheets.matchesSelectorSafe(el, session.target.selector))));
  }

  function collectSyncPayload(session, targetElRef) {
    var ref = targetElRef || (session.element && session.element.isConnected ? frameProtocol.serializeElementRef(session.element) : session.elementRef);
    var changes = [];
    var elements = session.elements.map(function(el) {
      var ref = frameProtocol.serializeElementRef(el);
      var ledger = changeLedger.getLedger(el, false);
      if (ledger) changes = changes.concat(frameProtocol.cloneChangesList(ledger.changes.concat(ledger.requests.filter(function(ch) {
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
    if (ref && (!session.element || frameProtocol.elementRefKey(ref) !== frameProtocol.elementRefKey(session.elementRef))) {
      var res = frameProtocol.resolveElementRef(ref, document);
      if (res.status === 'matched' && res.element !== session.element) {
        var otherLedger = changeLedger.getLedger(res.element, false);
        if (otherLedger && otherLedger.changes.length > 0) {
          changes = changes.concat(frameProtocol.cloneChangesList(otherLedger.changes, ref));
        }
      }
    }
    for (var nk in state.narrowOnly) {
      if (Object.prototype.hasOwnProperty.call(state.narrowOnly, nk) && state.narrowOnly[nk] && state.narrowOnly[nk].changes.length > 0) {
        var ne = state.narrowOnly[nk];
        changes = changes.concat(frameProtocol.cloneChangesList(ne.changes, {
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
      revisions: frameProtocol.clonePlainMap(session.revisions),
      elementFloors: frameProtocol.clonePlainMap(session.elementResetFloor),
      nextSeq: session.expectedSeq
    };
  }

  function applyMainFrameNormalEdit(targetEl, change, seenAtWidth) {
    var property = change.property;
    var scope = change.scope || 'inline';
    var newValue = change.value;
    var ledger = changeLedger.getLedger(targetEl, true);
    var key = property + '|' + scope;
    var now = Date.now();

    if (scope !== 'inline') {
      if (!ledger.originalValues[key]) {
        var origScoped = change.original !== undefined && change.original !== ''
          ? String(change.original).trim()
          : stylesheets.rowStyle(targetEl, scope).getPropertyValue(property).trim();
        var sSrc = stylesheets.authoredSource(targetEl, property, '', scope);
        changeLedger.captureOriginal(ledger.originalValues, property, scope, {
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
      var prevScoped = editScope.setScopedValue(targetEl, scope, property, newValue);
      // Committed frame edits are NEVER merged: always push a distinct history step.
      if (!state.redoing) state.redo = [];
      var hScoped = {
        id: changeLedger.nextHistoryId(),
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

      var sTok = cssVariables.tokenFor(targetEl, newValue, property, scope);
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
        var rec0 = stylesheets.writtenRecord(targetEl, property);
        var origInl = rec0 ? rec0.origInline : (prevInline ? String(prevInline).trim() : '');
        var src0 = rec0 ? rec0.source : stylesheets.authoredSource(targetEl, property, origInl);
        changeLedger.captureOriginal(ledger.originalValues, property, scope, {
          value: change.original !== undefined && change.original !== ''
            ? String(change.original).trim()
            : getComputedStyle(targetEl).getPropertyValue(property).trim(),
          scopeElement: targetEl,
          inline: origInl,
          source: src0
        }, seenAtWidth);
        stylesheets.rememberWritten(targetEl, property, origInl, src0);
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
        id: changeLedger.nextHistoryId(),
        element: targetEl,
        property: property,
        prevInline: prevInline || '',
        prevSeenAt: prevInlSeenAt,
        seenAt: seenAtWidth,
        at: now
      });
      if (state.history.length > 200) state.history.shift();

      var iTok = cssVariables.tokenFor(targetEl, newValue, property);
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
      changeLedger.syncPrimaryLedger();
      styleRows.refreshRowForProperty(property);
    }
    inspectPanel.updateAttachButton();
  }

  function applyMainFrameNarrowEdit(elRef, change, seenAtWidth) {
    var elKey = frameProtocol.elementRefKey(elRef);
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
      changeLedger.captureOriginal(entry.originalValues, property, scope, {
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
      id: changeLedger.nextHistoryId(),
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
    inspectPanel.updateAttachButton();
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
    var ledger = changeLedger.getLedger(targetEl, false);
    if (ledger) {
      for (var i = 0; i < ledger.changes.length; i++) {
        if (ledger.changes[i].property === property && ledger.changes[i].scope === scope) {
          return ledger.changes[i].current;
        }
      }
    }
    if (scope && scope !== 'inline') {
      return editScope.getScopedValue(targetEl, scope, property) || '';
    }
    return targetEl.style ? targetEl.style.getPropertyValue(property).trim() : '';
  }

  function resolveMainTarget(session, elRef) {
    if (!elRef) {
      return { status: 'matched', element: session.element, narrowKey: null, elKey: frameProtocol.elementRefKey(session.elementRef) };
    }
    var elKey = frameProtocol.elementRefKey(elRef);
    if (session.element && session.element.isConnected && session.elementRef && elKey === frameProtocol.elementRefKey(session.elementRef)) {
      return { status: 'matched', element: session.element, narrowKey: null, elKey: elKey };
    }
    var res = frameProtocol.resolveElementRef(elRef, document);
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
      var id = frameProtocol.elementRefKey(member.ref);
      var key = id + '|' + ch.property + '|' + ch.scope;
      keys.push(key);
      if (!elements[i].isConnected || frameProtocol.resolveElementRef(member.ref, document).element !== elements[i] ||
          frameOwner.getMainRevision(session, key, id) !== member.base) missing++;
    });
    if (missing) return missing + ' of ' + members.length + (members.length === 1 ? ' selected element changed.' : ' selected elements changed.');
    var savedScope = state.scope;
    state.scope = editScope.scopeKey(ch.scope);
    try {
      if (session.target) {
        var target = session.target;
        var match = target.match || ruleTarget.selectorMatch(target.selector, stylesheets.ruleScope());
        var result = ruleEdits.applyRuleEditCore(match, ch.property, ch.value, { targeted: true, frame: session.id, seenAt: msg.width });
        if (!result.ok) {
          ruleTarget.discardEmptyTargetRule(match.rule);
          return result.reason || 'The rule could not be previewed.';
        }
      } else {
        styleEdits.applyMultiStyleEdit(elements, ch.property, members.map(function(member) { return member.value; }),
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
    var curRev = frameOwner.getMainRevision(session, key, elKey);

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
      inspectPanel.updateAttachButton();
      return;
    }
    if (!targetEl) return;
    var ledger = changeLedger.getLedger(targetEl, false);
    if (ledger) {
      changeLedger.resetRequests(ledger);
      var keys = Object.keys(ledger.originalValues || {});
      for (var i = 0; i < keys.length; i++) {
        var orig = ledger.originalValues[keys[i]];
        var parts = keys[i].split('|');
        var name = parts[0], scope = parts.slice(1).join('|');
        if (scope === 'inline' || scope.charAt(0) === '-' || scope === '') {
          if (orig.inline) orig.scopeElement.style.setProperty(name, orig.inline);
          else changeLedger.clearInlineProperty(orig.scopeElement, name);
          styleEdits.restoreGridDeclarations(orig.scopeElement, orig.gridDeclarations);
        } else if ((editScope.isSelectorScope(scope) && name.indexOf('--') !== 0) || scope.indexOf('@media') === 0 || scope.indexOf('@container ') === 0) {
          editScope.setScopedValue(orig.scopeElement, scope, name, '');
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
    if (targetEl === state.selectedElement) changeLedger.syncPrimaryLedger();
    inspectPanel.updateAttachButton();
  }

  return {
    isElementLockedByFrame: isElementLockedByFrame,
    collectSyncPayload: collectSyncPayload,
    applyMainFrameNarrowEdit: applyMainFrameNarrowEdit,
    resolveMainTarget: resolveMainTarget,
    processMainOp: processMainOp,
    historyEntryBelongsToElement: historyEntryBelongsToElement,
    redoEntryBelongsToElement: redoEntryBelongsToElement,
    resetSingleElement: resetSingleElement
  };
});
