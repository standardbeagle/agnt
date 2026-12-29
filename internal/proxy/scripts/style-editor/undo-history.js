// Undo, redo, copy and paste of style edits, and their keys.
window.__devtool_style_editor_part('undo-history', [
  'state', 'shadow-values', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'edit-scope',
  'rule-target', 'shadow-control', 'css-variables', 'rule-edits', 'rule-edit-checks', 'rule-edit-panel',
  'style-edits', 'requests', 'design-state', 'style-rows', 'frame-owner-edits', 'frame-owner',
  'frame-client', 'inspect-panel', 'editor'
], function(
  state, shadowValues, stylesheets, kit, changeLedger, pageSelection, editScope, ruleTarget,
  shadowControl, cssVariables, ruleEdits, ruleEditChecks, ruleEditPanel, styleEdits, requests,
  designState, styleRows, frameOwnerEdits, frameOwner, frameClient, inspectPanel, editor
) {
  'use strict';

  var SCOPE_OID_ATTR = editScope.SCOPE_OID_ATTR;
  var scopedRules = editScope.scopedRules;

  // undo reverts the last style edit made through Inspect. On the selected
  // element the change ledger follows (a property back at its value from
  // before the first edit leaves the ledger). An edit on another element
  // that was already attached also queues a separate revert request.
  function undo() {
    if (state.frameClient && state.frameClient.active) {
      return !!frameClient.sendFrameBarrier('undo');
    }
    var entry = state.history.pop();
    if (!entry) return false;
    if (entry.requests) {
      for (var qi = 0; qi < entry.requests.length; qi++) {
        var item = entry.requests[qi];
        var ledger = changeLedger.getLedger(item.element, false);
        if (ledger && !entry.attached) {
          var index = ledger.requests.indexOf(item.change);
          if (index !== -1) ledger.requests.splice(index, 1);
        }
        if (item.change.kind === 'remove') requests.restoreRemoval(item.element, item.change);
      }
      state.redo.push(entry);
      inspectPanel.updateAttachButton();
      pageSelection.updateSelectionOutlines();
      if (entry.attached) requests.queueAttachedRevert('The ' + entry.kind + ' request', entry);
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
        ruleEditPanel.clearRuleLosingBanner();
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
                if (ce.scope !== 'inline') editScope.setScopedValue(ce.elementRef, ce.scope, ce.property, ce.beforeInline);
                else if (ce.beforeInline) ce.elementRef.style.setProperty(ce.property, ce.beforeInline, ce.beforePrio || '');
                else changeLedger.clearInlineProperty(ce.elementRef, ce.property);
              }
              if (!entry.attached && ce.elementRef) {
                var cLedger = changeLedger.getLedger(ce.elementRef, false);
                if (cLedger && ce.ledgerSnap) {
                  changeLedger.restoreLedgerFor(cLedger, [ce.property], ce.scope, ce.ledgerSnap);
                }
              }
            }
            var gList = rsub.goneEntries || [];
            for (var gi = 0; gi < gList.length; gi++) {
              var ge = gList[gi];
              if (!entry.attached && ge.ledger && ge.ledgerSnap) {
                changeLedger.restoreLedgerFor(ge.ledger, [ge.property], ge.scope, ge.ledgerSnap);
                if (ge.ledger.changes.length === 0) {
                  delete ge.ledger.elementGone;
                  delete ge.ledger.goneElementDesc;
                }
              }
            }
          } else if (rsub.type === 'ruleEdit') {
            if (!hadConvert) {
              if (stylesheets.isRuleInDocument(rsub.rule)) {
                ruleEdits.restoreRuleProps(rsub.rule, rsub.savedProps, rsub.property);
                ruleTarget.discardEmptyTargetRule(rsub.rule);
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
              if (rsub.scope !== 'inline') editScope.setScopedValue(chEl, rsub.scope, rsub.property, rsub.before);
              else if (rsub.before) chEl.style.setProperty(rsub.property, rsub.before, rsub.beforePriority || '');
              else changeLedger.clearInlineProperty(chEl, rsub.property);
            }
            if (!entry.attached && chEl && rsub.ledgerSnap) {
              changeLedger.restoreLedgerFor(changeLedger.getLedger(chEl, true), [rsub.property], rsub.scope || 'inline', rsub.ledgerSnap);
            }
          }
        }
        if (editScope.scopeState(state.scope)) editScope.applyForcedState();
        if (againRule && !ruleWasGone && !hadConvert) {
          state.redo.push(againRule);
          if (state.redo.length > 200) state.redo.shift();
        }
        if (!ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.stopRuleEditRevalidation();
        changeLedger.syncPrimaryLedger();
        inspectPanel.updateAttachButton();
        if (entry.property) styleRows.refreshRowForProperty(entry.property);
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        pageSelection.updateSelectionOutlines();
        if (entry.attached) {
          if (ruleWasGone) {
            kit.showNotice('warning', 'Stylesheet reloaded', 'the stylesheet was reloaded; the attachment still carries this change');
          }
          requests.queueAttachedRevert((entry.selector ? entry.selector + ' ' : '') + entry.property, entry);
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
      if (entry.attached) requests.queueAttachedRevert(entry.property, entry);
      frameOwner.bumpFrameRevisionsForKey(entry.narrowKey, entry.property, entry.scope);
      inspectPanel.updateAttachButton();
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
          var sLedger = changeLedger.getLedger(sel, true);
          if (entry.seenAt) frameOwner.bumpFrameRevisionsForElement(sel, sub.property, entry.scope);
          if (entry.resize && entry.queued) {
            var mrProps = Object.keys(sub.props || {});
            if (entry.scope && entry.scope !== 'inline') {
              for (var mrk = 0; mrk < mrProps.length; mrk++) {
                editScope.setScopedValue(sel, entry.scope, mrProps[mrk], sub.scopedPrev && sub.scopedPrev[mrProps[mrk]] ? sub.scopedPrev[mrProps[mrk]] : '');
              }
            } else {
              var trm = window.__devtool_transform;
              if (trm && typeof trm.restorePreview === 'function') trm.restorePreview(sel, sub.oid, sub.prevRule, sub.props);
            }
            if (!entry.attached && sub.ledger) {
              changeLedger.restoreLedgerFor(sLedger, mrProps, entry.scope || 'inline', sub.ledger);
            }
          } else if (entry.scope && entry.scope !== 'inline') {
            editScope.setScopedValue(sel, entry.scope, sub.property, sub.before);
            if (sub.prevShadowModel !== undefined) {
              shadowControl.setSavedShadowModel(sel, sub.property, entry.scope, sub.prevShadowModel);
            }
            if (!entry.attached && sub.ledgerSnap) {
              changeLedger.restoreLedgerFor(sLedger, [sub.property], entry.scope, sub.ledgerSnap);
            }
          } else {
            if (sub.before) sel.style.setProperty(sub.property, sub.before);
            else changeLedger.clearInlineProperty(sel, sub.property);
            styleEdits.restoreGridDeclarations(sel, sub.gridDeclarations);
            if (sub.prevShadowModel !== undefined) {
              shadowControl.setSavedShadowModel(sel, sub.property, 'inline', sub.prevShadowModel);
            }
            if (!entry.attached && sub.ledgerSnap) {
              changeLedger.restoreLedgerFor(sLedger, [sub.property], 'inline', sub.ledgerSnap);
            }
          }
        }
        if (!anyLive) {
          state.undoing = false;
          return undo();
        }
        inspectPanel.updateAttachButton();
        if (entry.resize) {
          styleRows.refreshRowForProperty('width');
          styleRows.refreshRowForProperty('height');
        } else if (entry.property) {
          styleRows.refreshRowForProperty(entry.property);
          if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
          if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
        }
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        pageSelection.updateSelectionOutlines();
        if (entry.property && !entry.resize && (!entry.scope || entry.scope === 'inline')) {
          var primSub = entry.subs[0];
          designState.dispatchDesignStateEdit(entry.property, (primSub && primSub.before) || '', undefined);
        }
        if (state.selectedElement) requests.notifyTransformMoved(state.selectedElement);
        if (entry.attached) {
          requests.queueAttachedRevert(entry.resize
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
        inspectPanel.updateAttachButton();
        for (var ss = 0; ss < state.sections.length; ss++) {
          if (typeof state.sections[ss].refreshRows === 'function') state.sections[ss].refreshRows();
        }
        if (entry.attached) requests.queueAttachedRevert('The token ' + entry.property, entry);
        return true;
      }
      if (entry.resize && entry.queued) {
        // A queued resize or move: the page goes back (the scoped rule, or
        // the base preview); the queue goes back unless it was attached.
        var rprops = Object.keys(entry.props || {});
        if (entry.scope && entry.scope !== 'inline') {
          for (var rk = 0; rk < rprops.length; rk++) {
            editScope.setScopedValue(el, entry.scope, rprops[rk], entry.scopedPrev && entry.scopedPrev[rprops[rk]] ? entry.scopedPrev[rprops[rk]] : '');
          }
        } else {
          var trq = window.__devtool_transform;
          if (trq && typeof trq.restorePreview === 'function') trq.restorePreview(el, entry.oid, entry.prevRule, entry.props);
        }
        if (!entry.attached && el === state.selectedElement && entry.ledger) {
          changeLedger.restoreLedger(rprops, entry.scope || 'inline', entry.ledger);
          inspectPanel.updateAttachButton();
        }
        styleRows.refreshRowForProperty('width');
        styleRows.refreshRowForProperty('height');
        if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
        requests.notifyTransformMoved(el);
        if (entry.props.transform && state.activeShadowRefresh) state.activeShadowRefresh('transform');
        if (entry.attached || el !== state.selectedElement) {
          requests.queueAttachedRevert('The ' + (entry.kind === 'move' ? 'move' : 'resize') + (entry.scope && entry.scope !== 'inline' ? ' (' + entry.scope + ')' : ''), entry);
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
        editScope.setScopedValue(el, entry.scope, entry.property, entry.prevScoped);
        if (entry.prevShadowModel !== undefined) {
          shadowControl.setSavedShadowModel(el, entry.property, entry.scope, entry.prevShadowModel);
        }
        var scLedger = changeLedger.getLedger(el, false);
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
                token: cssVariables.tokenFor(el, entry.prevScoped || sOrig.value, entry.property, entry.scope, sOrig.source),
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
            inspectPanel.updateAttachButton();
            styleRows.refreshRowForProperty(entry.property);
            if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
            if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
          } else {
            inspectPanel.updateAttachButton();
          }
        }
        frameOwner.bumpFrameRevisionsForElement(el, entry.property, entry.scope);
        if (entry.attached || (el !== state.selectedElement && !state.applyingFrameOp)) requests.queueAttachedRevert(entry.property + ' (' + entry.scope + ')', entry);
        return true;
      }
      if (entry.prevInline) el.style.setProperty(entry.property, entry.prevInline);
      else el.style.removeProperty(entry.property);
      if (entry.prevShadowModel !== undefined) {
        shadowControl.setSavedShadowModel(el, entry.property, 'inline', entry.prevShadowModel);
      }
      var inLedger = changeLedger.getLedger(el, false);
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
            token: cssVariables.tokenFor(el, restoredVal, entry.property),
            source: orig.source
          };
          if (entry.prevFontNote) reInline.fontNote = entry.prevFontNote;
          if (entry.prevTracksNote) reInline.tracksNote = entry.prevTracksNote;
          if (prevHasOff) reInline.layersOff = shadowValues.cloneLayersOff(entry.prevLayersOff);
          if (entry.prevSeenAt) reInline.seenAt = entry.prevSeenAt;
          inLedger.changes.push(reInline);
        }
        if (el === state.selectedElement) {
          inspectPanel.updateAttachButton();
          styleRows.refreshRowForProperty(entry.property);
          if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(entry.property);
          if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(entry.property);
          if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
          designState.dispatchDesignStateEdit(entry.property, entry.prevInline || '');
        } else {
          inspectPanel.updateAttachButton();
        }
      }
      frameOwner.bumpFrameRevisionsForElement(el, entry.property, 'inline');
      if ((el !== state.selectedElement && !state.applyingFrameOp) || entry.attached) requests.queueAttachedRevert(entry.property, entry);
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
      return !!frameClient.sendFrameBarrier('redo');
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
      if (step.variable) ledger = changeLedger.getLedger(state.selectedElement, true);
      delete ledger.originalValues[sent.property + '|' + sent.scope];
      ledger.changes = ledger.changes.filter(function(ch) {
        if (ch.kind === 'revert') return ch !== item.change;
        return ch.property !== sent.property || ch.scope !== sent.scope;
      });
    });
    ruleEdits.pendingRuleEdits().forEach(function(re) {
      if (re.id === step.ruleEditId) re.attached = true;
    });
    changeLedger.syncPrimaryLedger();
    inspectPanel.updateAttachButton();
    return result;
  }

  function replay(r) {
    if (r.requests) {
      if (r.kind === 'remove' && (!r.element.isConnected || !pageSelection.isInSelection(r.element))) {
        kit.showNotice('warning', 'Nothing redone', 'Redo skipped: the selection has changed.');
        return true;
      }
      if (requests.queueRequests(r.requests, true)) return true;
      state.redo.push(r);
      return false;
    }
    if (r.kind === 'rule-edit') {
      var rWhy = '';
      if (stylesheets.ruleScope() !== r.ruleMatchSnap.scope) rWhy = 'Scope is set to ' + editScope.editScopeLabel() + ', not ' + (r.ruleMatchSnap.scope || 'the base style');
      else if (r.ruleMatchSnap.newRule && !stylesheets.isRuleInDocument(r.rule)) {
        r.ruleMatchSnap = ruleTarget.selectorMatch(r.ruleMatchSnap.resolvedSelector, stylesheets.ruleScope());
        r.ruleMatchSnap.targeted = true;
      } else if (!stylesheets.isRuleInDocument(r.rule)) rWhy = 'the stylesheet rule is no longer in the page';
      if (rWhy) {
        kit.showNotice('warning', 'Nothing redone', 'Redo skipped: ' + rWhy + '.');
        return true;
      }
      state.redoing = true;
      try {
        ruleEdits.applyRuleEditCore(r.ruleMatchSnap, r.property, r.value, {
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
        frameOwnerEdits.applyMainFrameNarrowEdit(r.elementRef, {
          property: r.property,
          scope: r.scope,
          value: r.value,
          original: ''
        }, r.seenAt || 0);
        frameOwner.bumpFrameRevisionsForKey(r.narrowKey, r.property, r.scope);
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
          if (!pageSelection.isInSelection(r.items[i0].element)) { mWhy = 'the selection has changed'; break; }
        }
        if (!mWhy && mScope !== editScope.editScopeLabel()) mWhy = 'Scope is set to ' + editScope.editScopeLabel() + ', not ' + mScope;
      } else {
        for (var i1 = 0; i1 < r.subs.length; i1++) {
          var subEl = r.subs[i1].elementRef;
          if (!subEl || !subEl.isConnected) { mWhy = 'an element has left the page'; break; }
          var selected = pageSelection.isInSelection(subEl);
          if (!selected) { mWhy = 'the selection has changed'; break; }
          mTargets.push(subEl);
          mValues.push(r.subs[i1].value);
        }
        if (!mWhy && r.kind === 'multi-scoped' && editScope.editScopeLabel() !== mScope) mWhy = 'Scope is set to ' + editScope.editScopeLabel() + ', not ' + mScope;
        if (!mWhy && r.kind === 'multi-inline' && state.scope !== 'base') mWhy = 'Scope is set to ' + editScope.editScopeLabel() + ', not the base style';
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
              it.scopedPrev = requests.scopeResize(it.element, it.props) || {};
            } else if (rStore && it.oid) {
              rStore.upsert(it.oid, it.props);
            }
          }
          requests.queueMultiResize({ kind: r.dragKind, scope: mScope, items: r.items });
          if (state.selectedElement) requests.notifyTransformMoved(state.selectedElement);
        } else {
          if (r.paste) {
            if (r.paste.targets.length !== state.selection.length ||
                r.paste.targets.some(function(el) { return !pageSelection.isInSelection(el); })) {
              kit.showNotice('warning', 'Nothing redone', 'The paste selection changed.');
              return false;
            }
            editor.extensions.clipboard.paste(r.paste.edits);
          } else {
            styleEdits.applyMultiStyleEdit(mTargets, r.property, mValues, undefined, undefined,
              { commitStep: true, seenAt: r.seenAt });
          }
          styleRows.refreshRowForProperty(r.property);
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
    else if (r.kind === 'scope' && editScope.editScopeLabel() !== r.scope) why = 'Scope is set to ' + editScope.editScopeLabel() + ', not ' + r.scope;
    else if (r.kind === 'inline' && state.scope !== 'base') why = 'Scope is set to ' + editScope.editScopeLabel() + ', not the base style';
    else if (r.kind === 'resize' && (r.info.scope || 'inline') !== editScope.editScopeLabel()) why = 'Scope is set to ' + editScope.editScopeLabel() + ', not ' + (r.info.scope || 'the base style');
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
        styleEdits.applyInlineStyleEdit(r.property, r.value, undefined, undefined, rOpts);
        styleRows.refreshRowForProperty(r.property);
        if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(r.property);
        if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(r.property);
      } else if (r.kind === 'scope') {
        var rsOpts = { commitStep: true };
        if (r.fontNote) rsOpts.fontNote = r.fontNote;
        if (r.tracksNote) rsOpts.tracksNote = r.tracksNote;
        if (r.layersOff !== null && r.layersOff !== undefined) rsOpts.layersOff = r.layersOff;
        if (r.shadowModel !== null && r.shadowModel !== undefined) rsOpts.shadowModel = r.shadowModel;
        styleEdits.applyScopedEdit(el, r.property, r.value, undefined, undefined, rsOpts);
        styleRows.refreshRowForProperty(r.property);
        if (typeof state.activeShadowRefresh === 'function') state.activeShadowRefresh(r.property);
        if (typeof state.activeGradientRefresh === 'function') state.activeGradientRefresh(r.property);
      } else if (r.kind === 'variable') {
        cssVariables.applyVariableEdit(r.property, r.value, el, r.scopeSelector);
        for (var ss = 0; ss < state.sections.length; ss++) {
          if (typeof state.sections[ss].refreshRows === 'function') state.sections[ss].refreshRows();
        }
      } else if (r.kind === 'resize') {
        var info = r.info;
        if (info.scope && info.scope !== 'inline') {
          info.scopedPrev = requests.scopeResize(el, info.props) || {};
        } else {
          var store = window.__devtool_override_store;
          if (store && info.oid) store.upsert(info.oid, info.props);
        }
        requests.queueResize(info);
        requests.notifyTransformMoved(el);
      }
      if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
      frameOwner.bumpFrameRevisionsForElement(el, r.property, r.scope || 'inline');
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
    ruleTarget.openSelectMatchingChooser(true);
  }
  document.addEventListener('keydown', onSelectAllKey, true);

  function clipboardReason() {
    if (stylesheets.isPseudoElement(state.scope)) return 'Copy and Paste styles are unavailable for a pseudo-element.';
    if (state.editTarget || (state.frameClient && state.frameClient.selector)) return 'Choose Selected elements to copy or paste styles.';
    return '';
  }

  function styleClipboard(action) {
    if (clipboardReason()) return kit.showNotice('warning', 'Inspect', clipboardReason());
    var selection = changeLedger.getSelection(), scope = editScope.editScopeLabel();
    editor.loadExtension('clipboard').then(function(api) {
      if (!state.isOpen || !state.panel) return;
      if (state.selection.length !== selection.length || selection.some(function(el) { return !pageSelection.isInSelection(el); }) ||
          scope !== editScope.editScopeLabel() || clipboardReason()) return kit.showNotice('warning', 'Inspect', 'Selection, target or scope changed.');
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
    inspectPanel.toggle();
  }
  window.addEventListener('keydown', onInspectKey, true);

  return {
    undo: undo,
    redo: redo,
    onSelectAllKey: onSelectAllKey,
    clipboardReason: clipboardReason,
    styleClipboard: styleClipboard
  };
});
