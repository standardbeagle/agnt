// Edits written into a page rule in place, with the checks that they take effect.
window.__devtool_style_editor_part('rule-edits', [
  'state', 'css-syntax', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'edit-scope',
  'rule-target', 'visual-guards', 'rule-edit-checks', 'rule-edit-panel', 'style-rows', 'attachments',
  'frame-owner-edits', 'inspect-panel'
], function(
  state, cssSyntax, stylesheets, kit, changeLedger, pageSelection, editScope, ruleTarget, visualGuards,
  ruleEditChecks, ruleEditPanel, styleRows, attachments, frameOwnerEdits, inspectPanel
) {
  'use strict';

  var ui = kit.ui;
  var SHORTHAND_LONGHANDS = cssSyntax.SHORTHAND_LONGHANDS;

  function markGenerated(line, match) {
    line.style.cssText += ';color:#64748b;border:1px dashed #94a3b8;border-radius:5px;cursor:default';
    line.appendChild(ui.caption(stylesheets.isReset(match) ? 'reset — edit on element' : 'utility — edit on element')).style.cssText +=
      ';display:inline-block;background:#f1f5f9;border-radius:10px;padding:1px 6px';
  }

  var selectorListReason = 'Editing this selector list would change every branch. Edit the selected elements instead.';
  function ruleEditReason(match, scan) {
    var ctx = scan.byRule.get(match.rule);
    if (!ctx) return '';
    var info = scan.sheets.get(ctx.sheet);
    if (info.marker && stylesheets.isReset(match) && Array.prototype.some.call(match.rule.style, function(key) { return /^--tw-/.test(key); })) return 'Generated reset rule. Edit the element instead.';
    // Nesting wraps a parent list in :is() during resolution. Inspect
    // authored selectors up the chain before touching the page rule.
    if (!ruleTarget.isTargetSheet(ctx.sheet)) {
      for (var rule = ctx.rule; rule; rule = rule.parentRule) {
        if (rule.selectorText && cssSyntax.splitSelectorList(rule.selectorText).length > 1) return selectorListReason;
      }
    }
    if (!info.marker || !(ctx.utilities || (info.pure && stylesheets.singleClass(ctx.writtenSelector, '')))) return '';
    return ctx.writtenSelector + " is a Tailwind utility generated from your markup; change the element's class instead (the row's source hint names the class)";
  }

  function findCandidateRulesForSelection(property, selOverride) {
    var sel = selOverride || changeLedger.activeSelection();
    if (!sel || sel.length === 0) return { candidates: [], unreadable: 0 };
    var scope = stylesheets.ruleScope();
    var seenRules = [];
    var candidates = [];
    var walkInfo = stylesheets.walkReadableRules(function(ctx) {
      if (!stylesheets.ruleInScope(ctx, scope) || seenRules.indexOf(ctx.rule) !== -1) return;
      var baseSel = stylesheets.scopeSelectorForRule(ctx, scope);
      if (!baseSel) return;
      var allMatch = true;
      for (var si = 0; si < sel.length; si++) {
        if (!stylesheets.matchesSelectorSafe(sel[si], baseSel)) { allMatch = false; break; }
      }
      if (!allMatch) return;
      seenRules.push(ctx.rule);
      var matchedNodes = ruleTarget.queryPageElements(baseSel);
      var extraMatches = matchedNodes.length - sel.length;
      if (extraMatches < 0) extraMatches = 0;
      candidates.push({
        rule: ctx.rule,
        sheet: ctx.sheet,
        sheetName: stylesheets.sheetLabel(ctx.sheet, ctx.rule),
        selector: ctx.writtenSelector,
        writtenSelector: ctx.writtenSelector,
        resolvedSelector: baseSel,
        scope: scope,
        nestedIn: ctx.parentSelector || '',
        media: ctx.media,
        supports: ctx.supports,
        layer: ctx.layer,
        container: ctx.container,
        conditionText: ctx.conditionText || '',
        totalMatches: matchedNodes.length,
        extraMatches: extraMatches,
        order: ctx.order
      });
    });
    var scan = candidates.length && stylesheets.scanUtilities();
    candidates.forEach(function(candidate) {
      candidate.unreadable = walkInfo.unreadable;
      candidate.disabledReason = ruleEditReason(candidate, scan);
    });
    candidates.sort(function(a, b) {
      if (a.extraMatches !== b.extraMatches) return a.extraMatches - b.extraMatches;
      return a.order - b.order;
    });
    return { candidates: candidates, unreadable: walkInfo.unreadable };
  }

  // Apply requires a single shared winner. Add lists matching rules in this scope.
  function resolveRuleEditAction(property) {
    var sel = changeLedger.activeSelection();
    if (sel.length === 0) {
      return { mode: 'none', reason: 'no-selection' };
    }
    var sharedRule = null;
    var firstMatch = null;
    var allSameRule = true;
    var maxUnreadable = 0;
    for (var i = 0; i < sel.length; i++) {
      var m = stylesheets.findWinningRuleForElement(sel[i], property, stylesheets.ruleScope());
      if (m.unreadable && m.unreadable > maxUnreadable) maxUnreadable = m.unreadable;
      if (!m || !m.rule || m.inline || m.none) {
        allSameRule = false;
        break;
      }
      if (i === 0) {
        sharedRule = m.rule;
        firstMatch = m;
      } else if (m.rule !== sharedRule) {
        // Strict CSSRule object identity — never selectorText.
        allSameRule = false;
        break;
      }
    }
    if (allSameRule && sharedRule && firstMatch) {
      return {
        mode: 'apply',
        disabledReason: ruleEditReason(firstMatch, stylesheets.scanUtilities()),
        unreadable: maxUnreadable,
        rule: sharedRule,
        sheet: firstMatch.sheet,
        match: firstMatch
      };
    }
    var candRes = findCandidateRulesForSelection(property, sel);
    if (candRes.candidates.length > 0) {
      return {
        mode: 'add',
        disabledReason: candRes.candidates.every(function(c) { return c.disabledReason; }) ?
          candRes.candidates[0].disabledReason : '',
        unreadable: candRes.unreadable,
        candidates: candRes.candidates
      };
    }
    return { mode: 'none', reason: candRes.unreadable ? 'cross-origin' : 'no-candidates' };
  }

  function touchedPropertiesForRuleEdit(property, value) {
    var out = [];
    var known = SHORTHAND_LONGHANDS[property];
    if (known && known.length) {
      for (var i = 0; i < known.length; i++) {
        if (out.indexOf(known[i]) === -1) out.push(known[i]);
      }
    }
    try {
      var scratch = stylesheets.getCssomScratchSheetStyle();
      if (scratch) {
        scratch.cssText = '';
        scratch.setProperty(property, String(value || ''));
        for (var j = 0; j < scratch.length; j++) {
          var p = scratch[j];
          if (p && out.indexOf(p) === -1) out.push(p);
        }
      }
    } catch (e) { /* ignore */ }
    if (out.length === 0) out.push(property);
    return out;
  }

  function captureRuleProps(rule, propList) {
    var saved = [];
    if (!rule || !rule.style) return saved;
    for (var i = 0; i < propList.length; i++) {
      var p = propList[i];
      saved.push({
        property: p,
        value: rule.style.getPropertyValue(p) || '',
        priority: rule.style.getPropertyPriority(p) || ''
      });
    }
    return saved;
  }

  // restoreRuleProps writes back ONLY the properties saved in savedProps,
  // never touching rule.style.cssText so any app changes to other properties
  // on the same rule survive undo and reset.
  function restoreRuleProps(rule, savedProps, primaryProp) {
    if (!rule || !rule.style || !savedProps) return;
    var allEmpty = true;
    for (var i = 0; i < savedProps.length; i++) {
      var sp = savedProps[i];
      if (sp.value) {
        allEmpty = false;
        rule.style.setProperty(sp.property, sp.value, sp.priority || '');
      } else {
        rule.style.removeProperty(sp.property);
      }
    }
    if (allEmpty && primaryProp) {
      try {
        if (rule.style.getPropertyValue(primaryProp)) {
          rule.style.removeProperty(primaryProp);
        }
      } catch (e) { /* ignore */ }
    }
  }

  function readComputedForToggle(el, property) {
    if (!el) return '';
    try {
      var cs = getComputedStyle(el);
      var v = cs.getPropertyValue(property);
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        return String(v).trim();
      }
      var lhs = SHORTHAND_LONGHANDS[property];
      if (lhs && lhs.length) {
        var parts = [];
        for (var i = 0; i < lhs.length; i++) {
          parts.push(String(cs.getPropertyValue(lhs[i]) || '').trim());
        }
        return parts.join('|');
      }
      return String(v || '').trim();
    } catch (e) {
      return null;
    }
  }

  // A dormant selector or condition cannot affect computed style. In that
  // case check the declaration against the other rules in the target scope.
  function checkRuleInScope(scope, rule, property, value, priority, members, kept, original) {
    if (!scope) return runToggleCheckOnRule(rule, property, value, priority, members, kept, original);
    var live = [], effective = [], losing = [], lifted = [];
    var inactiveMedia = scope.indexOf('@media ') === 0 && typeof window.matchMedia === 'function' && !window.matchMedia(editScope.scopeCondition(scope).slice(7)).matches;
    members.forEach(function(el) {
      if (!el.isConnected) return;
      if (editScope.scopeState(scope) || inactiveMedia || (scope.indexOf('@container ') === 0 && !editScope.containerMatches(el, scope))) {
        var winner = stylesheets.findWinningRuleForElement(el, property, scope);
        (winner.rule === rule ? effective : losing).push(el);
      } else {
        live.push(el);
        if (kept.indexOf(el) !== -1) lifted.push({ el: el, value: editScope.setScopedValue(el, scope, property, '') });
      }
    });
    try {
      var result = runToggleCheckOnRule(rule, property, value, priority, live, [], original);
      // Inactive conditions and forced states use only the readable
      // cascade. Never report those as a complete live check.
      return { effective: effective.concat(result.effective), losing: losing.concat(result.losing),
        partial: !!(effective.length || losing.length) };
    } finally {
      lifted.forEach(function(item) { editScope.setScopedValue(item.el, scope, property, item.value); });
    }
  }

  // Removing the declaration can reveal an identical, weaker fallback.
  // Change its value in place at the same priority instead. Try a concrete
  // sentinel as well as initial, since the edit may itself be the initial value.
  function ruleSentinels(property, value) {
    var test = document.createElement('div').style;
    var candidates = ['17px', '23px', 'rgb(1, 2, 3)', '0.37', '1', 'block', 'hidden', 'solid', 'translateX(17px)'];
    for (var i = 0; i < candidates.length; i++) {
      test.setProperty(property, candidates[i]);
      var accepted = test.getPropertyValue(property);
      if (accepted && accepted !== value) return [accepted, 'initial'];
    }
    return ['initial'];
  }

  function runToggleCheckOnRule(rule, property, value, priority, members, keepOverrideSet, original) {
    var effective = [];
    var losing = [];
    if (!rule || !rule.style || !members || members.length === 0) {
      return { effective: effective, losing: losing };
    }
    var live = [];
    for (var i = 0; i < members.length; i++) {
      if (members[i] && members[i].isConnected) live.push(members[i]);
    }
    if (live.length === 0) return { effective: effective, losing: losing };

    var touched = touchedPropertiesForRuleEdit(property, value);

    // If a member has a kept per-element agnt inline override on this property,
    // temporarily lift that inline override during the synchronous toggle check
    // so we measure whether the rule itself wins over other page rules.
    var liftedInline = [];
    if (keepOverrideSet && keepOverrideSet.length) {
      for (var ki = 0; ki < live.length; ki++) {
        var km = live[ki];
        if (keepOverrideSet.indexOf(km) !== -1 && km.style) {
          var kVal = km.style.getPropertyValue(property);
          var kPrio = km.style.getPropertyPriority(property);
          var kLongs = [];
          for (var kl = 0; kl < touched.length; kl++) {
            var lv = km.style.getPropertyValue(touched[kl]);
            if (lv) kLongs.push({ prop: touched[kl], val: lv, prio: km.style.getPropertyPriority(touched[kl]) });
          }
          if (kVal || kLongs.length) {
            liftedInline.push({ el: km, val: kVal, prio: kPrio, longs: kLongs });
            changeLedger.clearInlineProperty(km, property);
            for (var kl2 = 0; kl2 < touched.length; kl2++) {
              km.style.removeProperty(touched[kl2]);
            }
          }
        }
      }
    }

    var saved = rule.style.getPropertyValue(property) || value;
    var savedPriority = rule.style.getPropertyPriority(property) || priority || '';
    var resume = [];
    try {
      live.forEach(function(el) {
        if (!/^transition(?:-|$)/.test(property)) {
          resume.push(visualGuards.pauseTransitions(el, property, visualGuards.transitionProperties(el)));
        }
      });
      var afterVals = live.map(function(el) { return readComputedForToggle(el, property); });
      var changed = [];
      var probes = ruleSentinels(property, saved);
      // A property-specific keyword may have no generic non-initial probe.
      if (original && original !== saved) probes.unshift(original);
      for (var p = 0; p < probes.length; p++) {
        rule.style.setProperty(property, probes[p], savedPriority);
        for (var b = 0; b < live.length; b++) {
          if (changed[b]) continue;
          var measured = readComputedForToggle(live[b], property);
          changed[b] = afterVals[b] !== null && measured !== null && measured !== afterVals[b];
        }
        if (changed.every(Boolean)) break;
      }
      live.forEach(function(el, index) {
        (changed[index] ? effective : losing).push(el);
      });
    } finally {
      rule.style.setProperty(property, saved, savedPriority);
      resume.forEach(function(restore) { restore(); });
      for (var li = 0; li < liftedInline.length; li++) {
        var item = liftedInline[li];
        if (item.val) {
          item.el.style.setProperty(property, item.val, item.prio || '');
        } else if (item.longs && item.longs.length) {
          for (var lli = 0; lli < item.longs.length; lli++) {
            item.el.style.setProperty(item.longs[lli].prop, item.longs[lli].val, item.longs[lli].prio || '');
          }
        }
      }
    }

    return { effective: effective, losing: losing };
  }

  function checkUtilityConfirmNeeded(ruleMatch, sel) {
    var selectorForQuery = ruleMatch.resolvedSelector || ruleMatch.selector;
    var matched = ruleTarget.queryPageElements(selectorForQuery);
    var selTags = {};
    for (var i = 0; i < sel.length; i++) {
      if (sel[i] && sel[i].tagName) selTags[sel[i].tagName.toLowerCase()] = true;
    }
    var matchedTags = [];
    var hasOtherTag = false;
    for (var j = 0; j < matched.length; j++) {
      var t = matched[j] && matched[j].tagName ? matched[j].tagName.toLowerCase() : '';
      if (!t) continue;
      if (matchedTags.indexOf(t) === -1) matchedTags.push(t);
      if (!selTags[t]) hasOtherTag = true;
    }
    var tooMany = matched.length > sel.length * 3;
    if (!tooMany && !hasOtherTag) {
      return { needed: false, matchCount: matched.length, tags: matchedTags };
    }
    var tagList = matchedTags.length > 3
      ? (matchedTags.slice(0, 3).join(', ') + ' \u2026')
      : matchedTags.join(', ');
    var message = ruleEditPanel.ruleLabel(ruleMatch) + ' matches ' + matched.length + (matched.length === 1 ? ' element' : ' elements') + ' on this page' +
      (tagList ? (' (' + tagList + ')') : '') + (matched.length === 1 ? '. Change it?' : '. Change all of them?');
    return {
      needed: true,
      matchCount: matched.length,
      tags: matchedTags,
      message: message
    };
  }

  function findOverlappingPerElementChanges(sel, property) {
    var out = [];
    for (var i = 0; i < sel.length; i++) {
      var el = sel[i];
      var ledger = changeLedger.getLedger(el, false);
      if (!ledger || !ledger.changes) continue;
      for (var j = 0; j < ledger.changes.length; j++) {
        if (ledger.changes[j].property === property && ledger.changes[j].scope === editScope.editScopeLabel()) {
          out.push({ element: el, ledger: ledger, change: ledger.changes[j] });
          break;
        }
      }
    }
    return out;
  }

  function isAnySelectionFrameLocked() {
    if (state.frameClient && state.frameClient.active) return true;
    if (!state.frameSession || !state.frameSession.active || !state.frameSession.element) return false;
    return changeLedger.activeSelection().some(frameOwnerEdits.isElementLockedByFrame);
  }

  function pendingRuleEdits() {
    var out = [];
    for (var i = 0; i < state.ruleEdits.length; i++) {
      var re = state.ruleEdits[i];
      if (re && !re.attached && !re.converted) out.push(re);
    }
    return out;
  }

  function hasUnattachedRuleEdits() {
    return pendingRuleEdits().length > 0;
  }

  function findActiveRuleEditForElement(el, property) {
    if (!el || !property) return null;
    for (var i = state.ruleEdits.length - 1; i >= 0; i--) {
      var re = state.ruleEdits[i];
      if (!re || re.converted || re.scope !== stylesheets.ruleScope() || re.property !== property) continue;
      if (re.attached) continue;
      var sel = re.resolvedSelector || re.selector;
      if (sel && stylesheets.matchesSelectorSafe(el, sel)) return re;
    }
    return null;
  }

  function markScopedOverride(el, change) {
    var re = findActiveRuleEditForElement(el, change.property);
    if (!re) return;
    change.overridesRuleEdit = re.id;
    change.overridesRuleSelector = ruleEditPanel.ruleLabel(re);
  }

  function needsImportantForPerElementOverride(el, property, ruleEdit) {
    if (ruleEdit && ruleEdit.priority === 'important') return true;
    return stylesheets.hasAnyImportantRuleForElement(el, property);
  }

  function getRuleEdits() {
    return state.ruleEdits.slice();
  }

  function buildRuleSourceSnapshot(ruleMatch, property, origVal, origPrio) {
    var src = {
      selector: ruleMatch.selector || ruleMatch.writtenSelector || '',
      sheet: ruleMatch.sheetName || (ruleMatch.sheet ? stylesheets.sheetLabel(ruleMatch.sheet, ruleMatch.rule) : ''),
      media: ruleMatch.media || '',
      container: ruleMatch.container || '',
      value: origVal || '',
      important: origPrio === 'important'
    };
    if (ruleMatch.layer) src.layer = ruleMatch.layer;
    if (ruleMatch.supports) src.supports = ruleMatch.supports;
    if (ruleMatch.nestedIn) src.nestedIn = ruleMatch.nestedIn;
    if (ruleMatch.via) src.via = ruleMatch.via;
    return src;
  }

  // applyRuleEditCore performs the in-place CSSRule edit, runs the synchronous
  // toggle check, records per-property undo state, and starts revalidation.
  function applyRuleEditCore(ruleMatch, property, newValue, opts) {
    opts = opts || {};
    var scope = stylesheets.ruleScope();
    var label = editScope.editScopeLabel();
    if (!state.applyingFrameOp && isAnySelectionFrameLocked()) {
      kit.showNotice('warning', 'Frame session open', 'Rule edits are disabled while editing in responsive mode.');
      return { ok: false, reason: 'frame-locked' };
    }
    if (!ruleMatch || !ruleMatch.rule || !ruleMatch.rule.style) {
      return { ok: false, reason: 'no-rule' };
    }
    if (hasUnattachedRuleEdits()) {
      ruleEditChecks.revalidateRuleEdits('edit');
    }
    var scan = stylesheets.scanUtilities();
    var disabledReason = ruleEditReason(ruleMatch, scan);
    if (disabledReason) return { ok: false, reason: disabledReason };
    var loc = scan.byRule.get(ruleMatch.rule);
    if (!loc || scope !== ruleMatch.scope || loc.conditionText !== ruleMatch.conditionText ||
        !stylesheets.ruleInScope(loc, scope) || stylesheets.scopeSelectorForRule(loc, scope) !== ruleMatch.resolvedSelector) {
      return { ok: false, reason: 'rule-not-in-document' };
    }
    var sel = opts.targeted ? ruleTarget.queryPageElements(ruleMatch.resolvedSelector) : changeLedger.activeSelection();
    if (!state.applyingFrameOp && sel.some(frameOwnerEdits.isElementLockedByFrame)) return { ok: false, reason: 'frame-locked' };
    if (sel.length === 0) return { ok: false, reason: 'no-selection' };

    if (!editScope.scopeAvailable(state.scope, sel)) {
      return { ok: false, reason: state.scope.indexOf('cq:') === 0 ? 'no-container' : 'invalid-state' };
    }
    var rule = ruleMatch.rule;
    var resolvedSel = ruleMatch.resolvedSelector || loc.resolvedSelector || rule.selectorText;
    var writtenSel = ruleMatch.writtenSelector || rule.selectorText;
    var condText = loc.conditionText;
    var newValStr = String(newValue === null || newValue === undefined ? '' : newValue).trim();
    if (!newValStr) return { ok: false, reason: 'empty-value' };
    if (window.CSS && window.CSS.supports && !window.CSS.supports(property, newValStr)) {
      kit.showNotice('warning', 'Cannot preview rule edit', 'Invalid value for ' + property + '.');
      return { ok: false, reason: 'invalid-value' };
    }

    var existingRe = null;
    for (var ei = 0; ei < state.ruleEdits.length; ei++) {
      var candRe = state.ruleEdits[ei];
      if (candRe && !candRe.attached && !candRe.converted && candRe.rule === rule && candRe.property === property) {
        if (candRe.scope !== scope) {
          kit.showNotice('warning', 'Rule already edited', 'Attach or undo the edit to ' + ruleEditPanel.ruleLabel(candRe) + ' first.');
          return { ok: false, reason: 'scope-conflict' };
        }
        existingRe = candRe;
        break;
      }
    }

    var newRule = !!ruleTarget.isTargetSheet(loc.sheet);
    var evidence = newRule && (existingRe ? existingRe.evidence : ruleTarget.placementEvidence(sel, property, scope));
    var beforeDecl = stylesheets.readRuleDeclForProp(rule, property);
    var beforeVal = beforeDecl ? beforeDecl.value : (rule.style.getPropertyValue(property) || '').trim();
    var beforePrio = beforeDecl ? beforeDecl.priority : (rule.style.getPropertyPriority(property) || '');
    var priority = opts.priority !== undefined ? String(opts.priority || '') : beforePrio;

    // Handle overlapping per-element changes on selected elements.
    var overlaps = findOverlappingPerElementChanges(sel, property);
    var droppedSubs = [];
    var keepOverrideEls = [];
    if (overlaps.length > 0 && opts.overlapMode === 'drop') {
      for (var oi = 0; oi < overlaps.length; oi++) {
        var ov = overlaps[oi];
        var el = ov.element;
        var ledger = ov.ledger;
        var snap = changeLedger.snapshotLedgerFor(ledger, [property], label);
        var prevInl = scope ? editScope.getScopedValue(el, label, property) : el.style ? el.style.getPropertyValue(property) : '';
        var prevInlPrio = el.style ? el.style.getPropertyPriority(property) : '';
        var key = property + '|' + label;
        var origRec = ledger.originalValues[key];
        var restoreInline = origRec ? origRec.inline : '';
        if (scope) editScope.setScopedValue(el, label, property, '');
        else if (restoreInline) el.style.setProperty(property, restoreInline);
        else changeLedger.clearInlineProperty(el, property);
        delete ledger.originalValues[key];
        for (var ci = ledger.changes.length - 1; ci >= 0; ci--) {
          if (ledger.changes[ci].property === property && ledger.changes[ci].scope === label) {
            ledger.changes.splice(ci, 1);
            break;
          }
        }
        droppedSubs.push({
          type: 'change',
          elementRef: el,
          property: property,
          scope: label,
          before: prevInl || '',
          beforePriority: prevInlPrio || '',
          after: restoreInline || '',
          ledgerSnap: snap
        });
      }
    } else if (overlaps.length > 0 && opts.overlapMode === 'keep') {
      for (var ki = 0; ki < overlaps.length; ki++) {
        keepOverrideEls.push(overlaps[ki].element);
      }
    }

    // Save ONLY the properties this step touches (and expanded longhands for shorthands).
    var touched = touchedPropertiesForRuleEdit(property, newValStr);
    var savedProps = captureRuleProps(rule, touched);

    // If this longhand was originally authored via a shorthand, capture the
    // shorthand's longhands once on the first step so row Reset can restore it.
    var shorthandOrigin = null;
    if (!existingRe && beforeDecl && beforeDecl.via) {
      var shTouched = touchedPropertiesForRuleEdit(beforeDecl.via, beforeDecl.value);
      shorthandOrigin = {
        shorthand: beforeDecl.via,
        props: captureRuleProps(rule, shTouched)
      };
    }

    var reload = !existingRe && !scope && !opts.targeted && !newRule &&
      ruleEditChecks.inlineRuleSnapshot(loc.sheet, rule);

    // Apply in place on the CSSRule itself (never a scoped copy rule).
    rule.style.setProperty(property, newValStr, priority);

    // Run synchronous toggle check on selected members.
    var toggleRes = checkRuleInScope(scope, rule, property, newValStr, priority, sel, keepOverrideEls, beforeVal);
    var effectiveMembers = toggleRes.effective;
    var losingMembers = toggleRes.losing;

    ruleEditPanel.clearRuleLosingBanner();
    if (losingMembers.length > 0) {
      ruleEditPanel.showRuleLosingBanner(property, newValStr, losingMembers, sel.length, rule, scope);
    }

    // If the rule doesn't win on ANY selected member, restore and refuse to queue.
    if (effectiveMembers.length === 0) {
      restoreRuleProps(rule, savedProps, property);
      for (var di = droppedSubs.length - 1; di >= 0; di--) {
        var ds = droppedSubs[di];
        if (ds.elementRef && ds.elementRef.isConnected) {
          if (scope) editScope.setScopedValue(ds.elementRef, label, ds.property, ds.before);
          else if (ds.before) ds.elementRef.style.setProperty(ds.property, ds.before, ds.beforePriority || '');
          else changeLedger.clearInlineProperty(ds.elementRef, ds.property);
          changeLedger.restoreLedgerFor(changeLedger.getLedger(ds.elementRef, true), [ds.property], label, ds.ledgerSnap);
        }
      }
      inspectPanel.updateAttachButton();
      return { ok: false, reason: 'not-effective', losingMembers: losingMembers };
    }

    var allMatched = opts.targeted ? sel : ruleTarget.queryPageElements(resolvedSel);
    var top = state.history[state.history.length - 1];
    var coalesce = opts.gesture && existingRe && top && !top.attached && top.ruleEditId === existingRe.id &&
      !droppedSubs.length && top.gesture === opts.gesture;
    var stepId = coalesce ? top.id : changeLedger.nextHistoryId();
    var memberSnaps = [];
    for (var mi = 0; mi < effectiveMembers.length; mi++) {
      var mel = effectiveMembers[mi];
      memberSnaps.push({
        element: mel,
        selector: changeLedger.safeGenerateSelector(mel),
        desc: attachments.describeElementForGroup(mel, changeLedger.safeGenerateSelector(mel))
      });
    }

    var re;
    var prevReExisted = !!existingRe;
    if (existingRe) {
      re = existingRe;
      re.current = newValStr;
      re.priority = priority;
      re.matches = allMatched.length;
      re.members = effectiveMembers.slice();
      re.effectiveMembers = effectiveMembers.slice();
      re.losingMembers = losingMembers.slice();
      re.memberSnapshots = memberSnaps;
      if (!coalesce) re.steps.push({ historyStep: stepId, props: savedProps });
    } else {
      re = {
        id: 're-' + (state.ruleEditSeq++),
        rule: rule,
        reload: reload,
        sheetFingerprint: stylesheets.fingerprintSheet(loc.sheet),
        selector: writtenSel,
        resolvedSelector: resolvedSel,
        conditionText: condText,
        property: property,
        scope: scope,
        priority: priority,
        original: beforeVal,
        current: newValStr,
        source: buildRuleSourceSnapshot(ruleMatch, property, beforeVal, beforePrio),
        shorthandOrigin: shorthandOrigin,
        matches: allMatched.length,
        members: effectiveMembers.slice(),
        effectiveMembers: effectiveMembers.slice(),
        losingMembers: losingMembers.slice(),
        memberSnapshots: memberSnaps,
        attached: false,
        converted: false,
        steps: [{ historyStep: stepId, props: savedProps }]
      };
      state.ruleEdits.push(re);
    }

    re.unreadable = ruleMatch.unreadable || 0;
    re.targeted = !!opts.targeted;
    if (newRule) {
      re.kind = 'new-rule';
      re.evidence = evidence;
      re.placement = ruleTarget.placementText(evidence, null, re.matches);
    }
    var topSeenAt = re.seenAt;
    if (opts.frame) {
      re.frameSession = opts.frame;
      re.framePinned = state.frameSession && state.frameSession.pinned;
      re.seenAt = opts.seenAt;
    }
    if (re.targeted) ruleTarget.describeLosses(re);

    // If overlapping per-element changes were kept, mark overridesRuleEdit and
    // ensure their inline preview wins (including !important when needed).
    if (overlaps.length > 0 && opts.overlapMode === 'keep') {
      for (var k2 = 0; k2 < overlaps.length; k2++) {
        var kov = overlaps[k2];
        kov.change.overridesRuleEdit = re.id;
        kov.change.overridesRuleSelector = ruleEditPanel.ruleLabel(re);
        if (!scope && needsImportantForPerElementOverride(kov.element, property, re)) {
          kov.element.style.setProperty(property, kov.change.current, 'important');
        }
      }
    }

    var subs = [];
    for (var sdi = 0; sdi < droppedSubs.length; sdi++) {
      subs.push(droppedSubs[sdi]);
    }
    subs.push({
      type: 'ruleEdit',
      ruleEditId: re.id,
      rule: rule,
      selector: re.selector,
      resolvedSelector: re.resolvedSelector,
      conditionText: re.conditionText,
      property: property,
      before: beforeVal,
      beforePriority: beforePrio,
      after: newValStr,
      afterPriority: priority,
      savedProps: savedProps,
      prevSeenAt: topSeenAt,
      prevReExisted: prevReExisted,
      ruleMatchSnap: {
        targeted: re.targeted,
        newRule: newRule,
        unreadable: re.unreadable,
        rule: rule,
        sheet: loc.sheet,
        sheetName: stylesheets.sheetLabel(loc.sheet, rule),
        selector: ruleMatch.selector || writtenSel,
        writtenSelector: writtenSel,
        resolvedSelector: resolvedSel,
        nestedIn: ruleMatch.nestedIn || '',
        scope: scope,
        media: loc.media,
        supports: loc.supports,
        layer: loc.layer,
        container: loc.container,
        conditionText: condText,
        via: ruleMatch.via || ''
      },
      overlapMode: opts.overlapMode || ''
    });

    if (!state.undoing) {
      if (!state.redoing) state.redo = [];
      if (coalesce) {
        var last = top.subs[top.subs.length - 1];
        last.after = newValStr;
        last.afterPriority = priority;
        top.at = Date.now();
      } else state.history.push({
        id: stepId,
        frameSession: opts.frame, seenAt: opts.seenAt,
        kind: newRule ? 'new-rule' : 'rule-edit',
        gesture: opts.gesture,
        isRuleEdit: true,
        ruleEditId: re.id,
        property: property,
        selector: ruleEditPanel.ruleLabel(re),
        element: effectiveMembers[0] || sel[0],
        subs: subs,
        at: Date.now()
      });
      if (state.history.length > 200) state.history.shift();
    }

    if (editScope.scopeState(scope)) editScope.applyForcedState();
    if (scope.indexOf('@media ') === 0) {
      var note = state.panel && state.panel.querySelector('#__devtool-style-scope-note');
      if (note) note.textContent = ruleEditPanel.mediaRuleNotice(scope);
    }
    ruleEditChecks.startRuleEditRevalidation();
    changeLedger.syncPrimaryLedger();
    inspectPanel.updateAttachButton();
    styleRows.refreshRowForProperty(property);
    if (state.boxModelContainer && state.boxModelContainer.refresh) state.boxModelContainer.refresh();
    pageSelection.updateSelectionOutlines();
    return {
      ok: true,
      ruleEdit: re,
      effectiveMembers: effectiveMembers,
      losingMembers: losingMembers
    };
  }

  return {
    markGenerated: markGenerated,
    selectorListReason: selectorListReason,
    ruleEditReason: ruleEditReason,
    findCandidateRulesForSelection: findCandidateRulesForSelection,
    resolveRuleEditAction: resolveRuleEditAction,
    touchedPropertiesForRuleEdit: touchedPropertiesForRuleEdit,
    captureRuleProps: captureRuleProps,
    restoreRuleProps: restoreRuleProps,
    checkRuleInScope: checkRuleInScope,
    ruleSentinels: ruleSentinels,
    checkUtilityConfirmNeeded: checkUtilityConfirmNeeded,
    findOverlappingPerElementChanges: findOverlappingPerElementChanges,
    isAnySelectionFrameLocked: isAnySelectionFrameLocked,
    pendingRuleEdits: pendingRuleEdits,
    hasUnattachedRuleEdits: hasUnattachedRuleEdits,
    findActiveRuleEditForElement: findActiveRuleEditForElement,
    markScopedOverride: markScopedOverride,
    needsImportantForPerElementOverride: needsImportantForPerElementOverride,
    getRuleEdits: getRuleEdits,
    buildRuleSourceSnapshot: buildRuleSourceSnapshot,
    applyRuleEditCore: applyRuleEditCore
  };
});
