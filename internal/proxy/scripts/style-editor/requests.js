// Changes only the AI can finish: resizes, removals and reverts, queued to be sent.
window.__devtool_style_editor_part('requests', [
  'state', 'shadow-values', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'edit-scope',
  'css-variables', 'style-rows', 'frame-owner-edits', 'inspect-panel'
], function(
  state, shadowValues, stylesheets, kit, changeLedger, pageSelection, editScope, cssVariables, styleRows,
  frameOwnerEdits, inspectPanel
) {
  'use strict';

  // scopeResize puts a resize made while editing a state or a width into
  // that scoped preview rule (transform.js calls it on release).
  function scopeResize(element, props) {
    var label = editScope.editScopeLabel();
    if (label === 'inline' || !element || !props) return null;
    // What the scoped rule held before, per property, so undo and reset can
    // put exactly that back.
    var prev = {};
    for (var k in props) {
      if (Object.prototype.hasOwnProperty.call(props, k)) prev[k] = editScope.setScopedValue(element, label, k, props[k]) || '';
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
        else orig = info.before && info.before[k] ? info.before[k] : stylesheets.rowStyle(el).getPropertyValue(k).trim();
        var src = null;
        if (k !== 'transform' || (info.before && info.before.transform && info.before.transform !== 'none')) {
          try { src = label === 'inline' ? stylesheets.authoredSourceFor(el, k) : stylesheets.authoredSource(el, k, '', label); } catch (e) { src = null; }
        }
        changeLedger.captureOriginal(ledger.originalValues, k, label, {
          value: orig, scopeElement: el, inline: '', source: src, resize: true,
          oid: info.oid, prevRuleValue: info.prevRule && info.prevRule[k] ? info.prevRule[k] : '',
          scopedPrev: info.scopedPrev && info.scopedPrev[k] ? info.scopedPrev[k] : ''
        });
      }
      var box = /^(width|height)$/.test(k) ? stylesheets.rowStyle(el).boxSizing || 'unknown' : '';
      var token = info.tokens && info.tokens[k] ? info.tokens[k] : (k === 'transform' ? null : cssVariables.tokenFor(el, info.props[k], k, label));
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
    var ledger = changeLedger.getLedger(el, true);
    var label = info.scope && info.scope !== 'inline' ? info.scope : 'inline';
    var keys = Object.keys(info.props);
    var snap = changeLedger.snapshotLedgerFor(ledger, keys, label);
    applyResizeToLedger(ledger, info, label);
    if (info.layersOff) {
      ledger.changes.forEach(function(ch) {
        if (ch.property !== 'transform' || ch.scope !== label) return;
        if (info.layersOff.length) ch.layersOff = shadowValues.cloneLayersOff(info.layersOff);
        else delete ch.layersOff;
      });
    }
    if (!state.redoing) state.redo = [];
    state.history.push({ id: changeLedger.nextHistoryId(), element: el, resize: true, queued: true, kind: info.kind || 'resize', oid: info.oid,
      prevRule: info.prevRule, before: info.before, props: info.props, scope: label, layersOff: info.layersOff,
      scopedPrev: info.scopedPrev || null, fixedNotes: info.fixedNotes || null, ledger: snap, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
    inspectPanel.updateAttachButton();
    if (info.props.transform && state.activeShadowRefresh) state.activeShadowRefresh('transform');
    styleRows.refreshRowForProperty('width');
    styleRows.refreshRowForProperty('height');
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    pageSelection.updateSelectionOutlines();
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
      var ledger = changeLedger.getLedger(item.element, true);
      var keys = Object.keys(item.props);
      var snap = changeLedger.snapshotLedgerFor(ledger, keys, label);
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
      id: changeLedger.nextHistoryId(),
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
    inspectPanel.updateAttachButton();
    styleRows.refreshRowForProperty('width');
    styleRows.refreshRowForProperty('height');
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    pageSelection.updateSelectionOutlines();
    return true;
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
    pageSelection.scheduleOutlineUpdate();
  }

  // Requests share the element ledger and history, but must never coalesce
  // with a typed CSS value for the same property.
  function queueRequests(items, redoing) {
    if (!state.isOpen || !items.length) return false;
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var el = item.element;
      var ledger = changeLedger.getLedger(el, true);
      ledger.requests.push(item.change);
      if (item.change.kind === 'remove') {
        el.style.setProperty('display', 'none', 'important');
        notifyTransformMoved(el);
      }
    }
    if (!redoing) state.redo = [];
    state.history.push({ id: changeLedger.nextHistoryId(), element: items[0].element,
      kind: items[0].change.kind, requests: items, at: Date.now() });
    if (state.history.length > 200) state.history.shift();
    inspectPanel.updateAttachButton();
    pageSelection.updateSelectionOutlines();
    return true;
  }

  function queueRemove(el) {
    if (!state.isOpen || el !== state.selectedElement || frameOwnerEdits.isElementLockedByFrame(el)) return false;
    var excerpt = kit.getUtils().passwordSafeOuterHTML(el).slice(0, 200);
    var selector = state.selector;
    var source = stylesheets.authoredSourceFor(el, 'display');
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
        return { ledger: item.narrow || changeLedger.getLedger(item.element, true), sent: item, change: {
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
      inspectPanel.updateAttachButton();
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
    inspectPanel.updateAttachButton();
  }

  return {
    scopeResize: scopeResize,
    queueResize: queueResize,
    queueMultiResize: queueMultiResize,
    dropQueuedResizeHistory: dropQueuedResizeHistory,
    notifyTransformMoved: notifyTransformMoved,
    queueRequests: queueRequests,
    queueRemove: queueRemove,
    restoreRemoval: restoreRemoval,
    queueAttachedRevert: queueAttachedRevert,
    dismissRevert: dismissRevert
  };
});
