// The rule choices beside each property row, and the dialogs a rule edit can need.
window.__devtool_style_editor_part('rule-edit-panel', [
  'theme', 'state', 'stylesheets', 'kit', 'panel-place', 'change-ledger', 'edit-scope', 'rule-target',
  'rule-edits', 'style-edits', 'style-rows'
], function(
  theme, state, stylesheets, kit, panelPlace, changeLedger, editScope, ruleTarget, ruleEdits, styleEdits,
  styleRows
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var selectorListReason = ruleEdits.selectorListReason;

  function showRuleLosingBanner(property, newValue, losingMembers, totalSelected, rule, scope) {
    var check = { property: property, losingMembers: losingMembers, rule: rule, scope: scope };
    ruleTarget.describeLosses(check);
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
      styleEdits.applyMultiStyleEdit(losingMembers, property, vals, undefined, undefined, { commitStep: true, forceQueue: true });
      styleRows.refreshRowForProperty(property);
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
    if (anchorEl) panelPlace.placeMenu(anchorEl, dialogEl, state.panel);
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
    if (ruleEdits.isAnySelectionFrameLocked()) return false;
    var sel = changeLedger.activeSelection();
    if (sel.length === 0) return false;

    var overlaps = ruleEdits.findOverlappingPerElementChanges(sel, property);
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
      var utilInfo = ruleEdits.checkUtilityConfirmNeeded(ruleMatch, sel);
      var afterUtil = function() {
        var curOverlaps = ruleEdits.findOverlappingPerElementChanges(sel, property);
        if (curOverlaps.length > 0 && !opts.overlapMode) {
          openRuleOverlapDialog(anchorEl, property, ruleLabel(ruleMatch), function(mode) {
            ruleEdits.applyRuleEditCore(ruleMatch, property, valStr, {
              overlapMode: mode,
              priority: opts.priority,
              confirmedUtility: true
            });
          });
          return;
        }
        ruleEdits.applyRuleEditCore(ruleMatch, property, valStr, {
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
      var initial = ruleMatch.value || styleEdits.readElementPropertyForMulti(sel[0], property);
      openRuleValuePromptDialog(anchorEl, property, ruleLabel(ruleMatch), initial, proceedWithValue);
      return true;
    }

    proceedWithValue(String(targetValue).trim());
    return true;
  }

  // Public helper for scripted callers & tests: applies `value` to the shared
  // rule for `property` (or prompts via UI dialogs unless opts confirm them).
  function applyToRule(property, value, opts) {
    if (ruleEdits.isAnySelectionFrameLocked()) return { ok: false, reason: 'frame-locked' };
    opts = opts || {};
    var act = ruleEdits.resolveRuleEditAction(property);
    if (act.disabledReason) return { ok: false, reason: act.disabledReason };
    if (act.mode !== 'apply') return { ok: false, reason: act.reason || 'no-shared-rule' };
    var sel = changeLedger.activeSelection();
    if (!opts.confirmedUtility) {
      var util = ruleEdits.checkUtilityConfirmNeeded(act.match, sel);
      if (util.needed) {
        openRuleUtilityConfirmDialog(state.panel, util, function() {
          var nextOpts = { confirmedUtility: true, overlapMode: opts.overlapMode, priority: opts.priority };
          var ovs = ruleEdits.findOverlappingPerElementChanges(sel, property);
          if (ovs.length > 0 && !nextOpts.overlapMode) {
            openRuleOverlapDialog(state.panel, property, ruleLabel(act.match), function(mode) {
              nextOpts.overlapMode = mode;
              ruleEdits.applyRuleEditCore(act.match, property, value, nextOpts);
            });
          } else {
            ruleEdits.applyRuleEditCore(act.match, property, value, nextOpts);
          }
        });
        return { ok: false, pending: 'utility-confirm', message: util.message };
      }
    }
    var overlaps = ruleEdits.findOverlappingPerElementChanges(sel, property);
    if (overlaps.length > 0 && !opts.overlapMode) {
      openRuleOverlapDialog(state.panel, property, ruleLabel(act.match), function(mode) {
        ruleEdits.applyRuleEditCore(act.match, property, value, {
          overlapMode: mode,
          priority: opts.priority,
          confirmedUtility: true
        });
      });
      return { ok: false, pending: 'overlap-confirm' };
    }
    return ruleEdits.applyRuleEditCore(act.match, property, value, opts);
  }

  // Public helper to add `property: value` to a chosen candidate CSSRule.
  function addToRule(rule, property, value, opts) {
    if (ruleEdits.isAnySelectionFrameLocked()) return { ok: false, reason: 'frame-locked' };
    opts = opts || {};
    var candRes = ruleEdits.findCandidateRulesForSelection(property);
    var chosen = null;
    for (var i = 0; i < candRes.candidates.length; i++) {
      if (candRes.candidates[i].rule === rule) { chosen = candRes.candidates[i]; break; }
    }
    if (!chosen) return { ok: false, reason: 'rule-not-candidate' };
    return ruleEdits.applyRuleEditCore(chosen, property, value, opts);
  }

  function cascadeEntries(element, property) {
    var entries = [], scope = stylesheets.ruleScope();
    var result = stylesheets.findWinningRuleForElement(element, property, scope, false, entries);
    var inherits = /^(color|font(-.*)?|line-height|letter-spacing|word-spacing|white-space.*|text-(align.*|indent|shadow|transform)|cursor|pointer-events|visibility|--.*)$/.test(property);
    var ancestor = stylesheets.isPseudoElement(scope) ? element : element.parentElement;
    while (inherits && ancestor) {
      var inherited = [];
      stylesheets.findWinningRuleForElement(ancestor, property, '', false, inherited);
      if (inherited.length) {
        var from = changeLedger.safeGenerateSelector(ancestor);
        inherited.forEach(function(item) { item.from = from; });
        entries = entries.concat(inherited);
        break;
      }
      ancestor = ancestor.parentElement;
    }
    entries.sort(function(a, b) {
      if (!!a.from !== !!b.from) return a.from ? 1 : -1;
      return stylesheets.declarationWins(a, b) ? -1 : 1;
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
      toolbar.textContent = editScope.editScopeLabel() === 'inline' ? 'Base style' : editScope.editScopeLabel();
      var body = ui.body(pop);
      body.appendChild(ui.caption('Click an editable rule to set it as the edit target'));
      var list = cascadeEntries(state.selectedElement, property);
      var scan = stylesheets.scanUtilities();
      if (!list.entries.length) body.textContent = 'No matching readable declarations.';
      list.entries.forEach(function(item, index) {
        var disabledReason = item.rule && ruleEdits.ruleEditReason(item, scan);
        var eligible = item.rule && item.scope === stylesheets.ruleScope() &&
          !disabledReason && !ruleEdits.isAnySelectionFrameLocked();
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
        line.appendChild(document.createTextNode((item.sheet ? '\n' + stylesheets.sheetLabel(item.sheet, item.rule) : '') +
          (item.conditionText ? ' ' + item.conditionText : '') +
          (item.from ? '\ninherited from ' + item.from : '')));
        if (disabledReason) {
          line.title = disabledReason;
          if (disabledReason !== selectorListReason) ruleEdits.markGenerated(line, item);
        }
        if (eligible) {
          line.title = 'Use this rule as the edit target';
          line.style.cursor = 'pointer';
          line.onclick = function() {
            pop._closeMenu();
            item.selector = item.writtenSelector;
            item.unreadable = list.unreadable;
            ruleTarget.chooseTarget({ kind: 'rule', selector: item.resolvedSelector, match: item });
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
      return ch.property === property && ch.scope === editScope.editScopeLabel();
    });
    if (state.editTarget) return state.ruleEdits.some(function(re) {
      return ruleTarget.targetsEdit(re) && re.property === property && (!re.attached || includeAttached);
    });
    var sel = changeLedger.activeSelection();
    for (var i = 0; i < sel.length; i++) {
      var ledger = changeLedger.getLedger(sel[i], false);
      var list = ledger ? ledger.changes : (sel[i] === state.selectedElement ? state.changes : null);
      if (!list) continue;
      for (var j = 0; j < list.length; j++) {
        if (list[j].property === property && list[j].scope === editScope.editScopeLabel()) return true;
      }
    }
    for (var k = 0; k < (state.ruleEdits || []).length; k++) {
      var re = state.ruleEdits[k];
      if (re.property !== property || re.scope !== stylesheets.ruleScope() || re.converted || (re.attached && !includeAttached)) continue;
      if (sel.some(function(el) { return stylesheets.matchesSelectorSafe(el, re.resolvedSelector); })) return true;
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
    var action = ruleEdits.resolveRuleEditAction(property);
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
      btn.disabled = !!action.disabledReason || ruleEdits.isAnySelectionFrameLocked();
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
        var liveAct = ruleEdits.resolveRuleEditAction(property);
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
      addBtn.textContent = 'Add to a rule' + (stylesheets.ruleScope() ? ' (' + stylesheets.ruleScope() + ')' : '');
      addBtn.title = 'Add ' + property + ' to a matching rule';
      if (action.disabledReason) addBtn.title = action.disabledReason;
      addBtn.disabled = !!action.disabledReason || ruleEdits.isAnySelectionFrameLocked();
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
        var liveAct = ruleEdits.resolveRuleEditAction(property);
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

  return {
    showRuleLosingBanner: showRuleLosingBanner,
    clearRuleLosingBanner: clearRuleLosingBanner,
    mountRuleEditDialog: mountRuleEditDialog,
    openRuleUtilityConfirmDialog: openRuleUtilityConfirmDialog,
    openRuleOverlapDialog: openRuleOverlapDialog,
    applyToRule: applyToRule,
    addToRule: addToRule,
    cascadeButton: cascadeButton,
    renderRuleEditSlot: renderRuleEditSlot,
    rowHasQueuedChange: rowHasQueuedChange,
    mediaRuleNotice: mediaRuleNotice,
    ruleLabel: ruleLabel,
    populateRuleEditSlot: populateRuleEditSlot,
    refreshAllRuleEditSlots: refreshAllRuleEditSlots
  };
});
