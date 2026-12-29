// Finds the source line of each change, and draws the widths a value is set at.
window.__devtool_style_editor_part('source-rows', [
  'state', 'stylesheets', 'kit', 'change-ledger', 'edit-scope', 'rule-target', 'rule-edits',
  'frame-protocol', 'frame-owner', 'editor'
], function(
  state, stylesheets, kit, changeLedger, editScope, ruleTarget, ruleEdits, frameProtocol, frameOwner,
  editor
) {
  'use strict';

  // Outstanding sends can be flushed synchronously before navigation.
  var mappingSends = [];
  var loadingReason = 'the source map was still loading';

  function showRowSource(row) {
    var old = row.querySelector('[data-source-hint]');
    if (old) {
      row.style.flexWrap = old.dataset.previousWrap;
      old.remove();
    }
    var prop = row.dataset.propertyRow, scope = editScope.editScopeLabel();
    var list = state.frameClient ? state.frameClient.syncedChanges : state.changes;
    var changes = list.filter(function(ch) { return ch.property === prop && ch.scope === scope; });
    if (!changes.length) changes = ruleEdits.pendingRuleEdits().filter(function(re) {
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
    if (editor.extensions.source && m.reason === editor.extensions.source.noMap) {
      hint.textContent = editor.extensions.source.mapHint(m.tool);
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
    var css = editor.extensions.source || editor.extensionLoads.source || (window.__devtool_style_editor_ext_src || {}).source;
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
        if (ch.kind === 'new-rule' && ch.sourceMap === slot) ch.placement = ruleTarget.placementText(ch.evidence, slot, ch.matches);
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
        if (!editor.extensions.source && !editor.extensionLoads.source) {
          resolve({ kind: 'unmapped', reason: 'the source extension could not load' });
          return;
        }
        var value = editor.extensions.source ? run(editor.extensions.source) : editor.extensionLoads.source.promise.then(run);
        if (value && value.then) pending.push(value.then(resolve, reject));
        else resolve(value);
      } catch (e) { reject(e); }
    }
    changeLedger.allLedgersWithChanges().concat(changeLedger.narrowOnlyWithChanges()).forEach(function(ledger) {
      ledger.changes.forEach(function(ch) { if (ch.kind !== 'revert') mapOne(ch, ledger.element); });
    });
    ruleEdits.pendingRuleEdits().forEach(function(re) { mapOne(re, null); });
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
    if (!editor.extensions.widths || !state.panel) return;
    // Width buttons switch to a base or media scope. Neither can keep
    // a pseudo-element as the edit target.
    if (stylesheets.isPseudoElement(state.scope)) {
      state.panel.querySelector('[data-width-ladder]').style.display = 'none';
      return;
    }
    editor.extensions.widths.render(state.panel, state.selectedElement, state.widthProperty,
      state.frameSession ? state.frameSession.width : window.innerWidth,
      (state.frameClient ? state.frameClient.syncedChanges : state.changes).concat(ruleEdits.pendingRuleEdits().filter(function(re) {
        return re.members.indexOf(state.selectedElement) >= 0;
      })));
  }

  function chooseWidth(label, lo, hi, frameState) {
    var width = frameProtocol.clampFrameWidth(Math.max(lo, Math.min(hi, window.innerWidth)));
    var combined = editScope.joinScope(label, editScope.scopeState(frameState === undefined ? state.scope : frameState));
    var scope = editScope.scopeKey(combined);
    var resp = window.__devtool_responsive;
    var fc = state.frameClient;
    if (fc || state.frameSession || (resp && resp.getFrameWindow && resp.getFrameWindow())) {
      if (width < lo || width > hi) {
        kit.showNotice('warning', 'Cannot preview width', 'Close responsive mode before switching this range.');
        return;
      }
      if (fc) {
        fc.port.postMessage({ t: 'width', epoch: fc.epoch, label: label, pseudo: editScope.scopeState(state.scope), lo: lo, hi: hi });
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
        frameOwner.updateFrameLockUI();
      }
    }
    editScope.setScope(scope);
  }

  function annotateWidths() {
    var api = editor.extensions.widths;
    changeLedger.allLedgersWithChanges().concat(changeLedger.narrowOnlyWithChanges()).forEach(function(ledger) {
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
    ruleEdits.pendingRuleEdits().forEach(function(re) {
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

  return {
    mappingSends: mappingSends,
    loadingReason: loadingReason,
    showRowSource: showRowSource,
    refreshSourceRows: refreshSourceRows,
    mappingProgress: mappingProgress,
    mapPendingSources: mapPendingSources,
    refreshWidths: refreshWidths,
    chooseWidth: chooseWidth,
    annotateWidths: annotateWidths
  };
});
