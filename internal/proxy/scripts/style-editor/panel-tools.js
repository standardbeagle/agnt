// Opens the tools that start from the selected element: its states and Redesign.
window.__devtool_style_editor_part('panel-tools', [
  'state', 'stylesheets', 'kit', 'change-ledger', 'edit-scope', 'grid-control', 'rule-edits',
  'rule-edit-checks', 'source-rows', 'attachments', 'inspect-panel', 'editor'
], function(
  state, stylesheets, kit, changeLedger, editScope, gridControl, ruleEdits, ruleEditChecks, sourceRows,
  attachments, inspectPanel, editor
) {
  'use strict';

  var mappingSends = sourceRows.mappingSends;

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
    var scope = editScope.editScopeLabel();
    var focus = tool && { element: chosen }, count, pending;
    // Source lookups can finish while the snapshot is mapping. Compare the
    // edits themselves, including replacements that leave the count unchanged.
    function edits() {
      function key(ch) { return [ch.selector, ch.kind, ch.scope, ch.property, ch.current]; }
      var ledgers = changeLedger.allLedgersWithChanges().concat(changeLedger.narrowOnlyWithChanges());
      return JSON.stringify([ledgers.map(function(l) {
        return [l.selector, l.changes.concat(l.requests || []).map(key)];
      }), ruleEdits.pendingRuleEdits().map(key)]);
    }
    function checkHandoff(stage) {
      if (state.selectedElement !== chosen || !panel.isConnected || !button.isConnected ||
          editScope.editScopeLabel() !== scope || changeLedger.totalPendingChanges() !== count || edits() !== pending) {
        throw new Error('Inspect changed during ' + stage + '. Open Redesign again.');
      }
      if (focus && (!focus.id || !root.isConnected || (placement && chosen.parentElement !== root))) {
        throw new Error('The selected element moved or was omitted from the snapshot.');
      }
      if (window.__devtool_board.isOpen()) throw new Error('Close the open board before starting a redesign.');
    }
    button.disabled = true;
    Promise.all([editor.loadExtension('board-snapshot'), editor.loadExtension('source').catch(function() { return null; })])
      .then(function(parts) {
        if (tool && (state.selection.length !== 1 || state.editTarget || stylesheets.isPseudoElement(state.scope))) {
          throw new Error('Select one page element without a selector target or pseudo-element to redesign it.');
        }
        if (placement && (!gridControl.gridChild(chosen) || chosen.parentElement !== root)) {
          throw new Error('Grid placement needs a direct child of the same grid container.');
        }
        if (state.selectedElement !== chosen || !button.isConnected || editScope.editScopeLabel() !== scope) {
          throw new Error('Selection or scope changed. Open Redesign again.');
        }
        count = changeLedger.totalPendingChanges();
        pending = edits();
        // Keep the force attribute out of the replacement fingerprint.
        // Capture is read-only. Drain the edits only after all refusals.
        editScope.applyForcedState(true);
        return parts[0].capture(root, parts[1], function(done, total) {
          button.textContent = 'Mapping styles ' + done + ' of ' + total;
        }, focus, { scope: scope, attached: count, element: chosen });
      }).then(function(doc) {
        checkHandoff('capture');
        var board = window.__devtool_board, indicator = window.__devtool_indicator;
        // Map a snapshot without draining the ledgers. Until the board and
        // panel both accept it, Inspect still owns every edit and undo step.
        if (count && (!indicator || !indicator.addAttachment)) throw new Error('The message panel is unavailable.');
        if (ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.revalidateRuleEdits('attach');
        var batch = count && attachments.prepareStyleAttachments(false, true);
        var waits = mappingSends.map(function(send) { return send.complete; });
        if (batch && batch.wait) waits.push(batch.wait.ready);
        return Promise.all(waits).then(function() {
          checkHandoff('attachment');
          if (batch && batch.rules.includedRuleEdits.length !== ruleEdits.pendingRuleEdits().length) {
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
          inspectPanel.finishClose(true);
          var toast = window.__devtool_toast;
          if (toast && toast.dismissGroup) toast.dismissGroup('inspect');
        });
      }).catch(function(err) {
        if (state.isOpen) editScope.applyForcedState();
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

  return {
    openComponentStates: openComponentStates,
    startRedesign: startRedesign,
    templateHint: templateHint
  };
});
