// Keeps rule edits valid while the page changes its stylesheets, and turns one that
// lost its rule into changes on the elements.
window.__devtool_style_editor_part('rule-edit-checks', [
  'state', 'css-syntax', 'stylesheets', 'kit', 'change-ledger', 'edit-scope', 'css-variables',
  'rule-edits', 'style-rows', 'attachments', 'inspect-panel'
], function(
  state, cssSyntax, stylesheets, kit, changeLedger, editScope, cssVariables, ruleEdits, styleRows,
  attachments, inspectPanel
) {
  'use strict';

  var SHORTHAND_LONGHANDS = cssSyntax.SHORTHAND_LONGHANDS;

  // Revalidation: MutationObserver (with <link> load/error wait), 500 ms poll
  // while any rule edit is unattached, visibilitychange, edit, and Attach.
  function startRuleEditRevalidation() {
    if (!ruleEdits.hasUnattachedRuleEdits()) {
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
          if (ruleEdits.hasUnattachedRuleEdits()) revalidateRuleEdits('link-load');
        };
        linkNode.addEventListener('load', onDone);
        linkNode.addEventListener('error', onDone);
      };
      state.ruleEditObserver = new window.MutationObserver(function(mutations) {
        if (!ruleEdits.hasUnattachedRuleEdits()) return;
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
        if (!ruleEdits.hasUnattachedRuleEdits()) {
          stopRuleEditRevalidation();
          return;
        }
        revalidateRuleEdits('poll');
      }, 500);
    }
    if (!state.ruleEditVisibilityHandler) {
      state.ruleEditVisibilityHandler = function() {
        if (!document.hidden && ruleEdits.hasUnattachedRuleEdits()) {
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
        node.media !== snap.media || stylesheets.fingerprintSheet(sheet) !== re.sheetFingerprint) return false;
    var rule = sheet.cssRules[snap.index];
    if (!rule || rule.cssText !== snap.css || !stylesheets.isRuleInDocument(rule)) return false;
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
    var loc = stylesheets.isRuleInDocument(re.rule);
    if (!loc) return false;
    if (stylesheets.scopeSelectorForRule(loc, re.scope) !== re.resolvedSelector) return false;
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

    var expectedNorm = stylesheets.normaliseCssValueViaSheet(re.property, re.current);
    var actualNorm = actualVal ? stylesheets.normaliseCssValueViaSheet(re.property, actualVal) : '';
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
    if (re.scope && stylesheets.isRuleInDocument(re.rule) && re.steps.length &&
        stylesheets.normaliseCssValueViaSheet(re.property, re.rule.style.getPropertyValue(re.property)) === stylesheets.normaliseCssValueViaSheet(re.property, re.current) &&
        re.rule.style.getPropertyPriority(re.property) === re.priority) {
      ruleEdits.restoreRuleProps(re.rule, re.steps[0].props, re.property);
    }
    var snaps = re.memberSnapshots || [];
    var convertedEntries = [];
    var goneEntries = [];
    var goneNames = [];

    for (var i = 0; i < snaps.length; i++) {
      var sn = snaps[i];
      var el = sn.element;
      var isLive = !!(el && el.isConnected);
      var ledger = changeLedger.getLedger(el, true);
      if (!ledger) continue;
      if (!ledger.selector && sn.selector) ledger.selector = sn.selector;
      var snapBefore = changeLedger.snapshotLedgerFor(ledger, [re.property], label);
      var key = re.property + '|' + label;

      if (isLive) {
        var beforeInline = re.scope ? editScope.getScopedValue(el, label, re.property) : el.style ? el.style.getPropertyValue(re.property) : '';
        var beforePrio = el.style ? el.style.getPropertyPriority(re.property) : '';
        var usePrio = (re.priority === 'important' || stylesheets.hasAnyImportantRuleForElement(el, re.property)) ? 'important' : '';
        if (re.scope) editScope.setScopedValue(el, label, re.property, re.current);
        else el.style.setProperty(re.property, re.current, usePrio);
        var rec0 = stylesheets.writtenRecord(el, re.property);
        var origInl = rec0 ? rec0.origInline : (beforeInline ? beforeInline.trim() : '');
        if (!ledger.originalValues[key]) {
          ledger.originalValues[key] = {
            value: re.original || stylesheets.rowStyle(el, re.scope).getPropertyValue(re.property).trim(),
            scopeElement: el,
            inline: origInl,
            source: re.source
          };
          if (!re.scope) stylesheets.rememberWritten(el, re.property, origInl, re.source);
        }
        var updated = false;
        for (var ci = 0; ci < ledger.changes.length; ci++) {
          if (ledger.changes[ci].property === re.property && ledger.changes[ci].scope === label) {
            ledger.changes[ci].current = re.current;
            ledger.changes[ci].token = cssVariables.tokenFor(el, re.current, re.property, re.scope, re.source);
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
            token: cssVariables.tokenFor(el, re.current, re.property, re.scope, re.source),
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
        ledger.goneElementDesc = sn.desc || attachments.describeElementForGroup(el, sn.selector);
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
        id: changeLedger.nextHistoryId(),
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
    if (editScope.scopeState(re.scope)) editScope.applyForcedState();
    var noticeMsg = 'The stylesheet was reloaded; the change now applies to the ' +
      totalMembers + ' element' + (totalMembers === 1 ? '' : 's') + ' selected when you made it' + (re.scope ? ' in ' + re.scope : '');
    if (goneNames.length > 0) {
      noticeMsg += ' (removed from page: ' + goneNames.join(', ') + ' — kept with elementGone)';
    }
    kit.showNotice('warning', 'Stylesheet reloaded', noticeMsg);

    changeLedger.syncPrimaryLedger();
    inspectPanel.updateAttachButton();
    styleRows.refreshRowForProperty(re.property);
    if (!ruleEdits.hasUnattachedRuleEdits()) stopRuleEditRevalidation();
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
    if (!ruleEdits.hasUnattachedRuleEdits()) stopRuleEditRevalidation();
    return convertedAny;
  }

  return {
    startRuleEditRevalidation: startRuleEditRevalidation,
    stopRuleEditRevalidation: stopRuleEditRevalidation,
    inlineRuleSnapshot: inlineRuleSnapshot,
    revalidateRuleEdits: revalidateRuleEdits
  };
});
