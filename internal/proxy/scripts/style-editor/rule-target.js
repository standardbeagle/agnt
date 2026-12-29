// Editing by selector: which elements a new rule would match, where it would stand and
// where it would lose.
window.__devtool_style_editor_part('rule-target', [
  'theme', 'state', 'css-syntax', 'stylesheets', 'kit', 'panel-place', 'change-ledger', 'page-selection',
  'edit-scope', 'rule-edits', 'rule-edit-panel', 'undo-history', 'react-props', 'frame-owner-edits',
  'inspect-panel'
], function(
  theme, state, cssSyntax, stylesheets, kit, panelPlace, changeLedger, pageSelection, editScope,
  ruleEdits, ruleEditPanel, undoHistory, reactProps, frameOwnerEdits, inspectPanel
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var SELECTION_CAP = pageSelection.SELECTION_CAP;
  var ui = kit.ui;

  function queryPageElements(selectorStr) {
    if (!selectorStr) return [];
    var nodes;
    try { nodes = document.querySelectorAll(selectorStr); } catch (e) { return []; }
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      if (!kit.isAgntDOMNode(nodes[i])) out.push(nodes[i]);
    }
    return out;
  }

  // A target never changes the selection or the ledgers that belong to it.
  function targetMembers() {
    return state.editTarget ? queryPageElements(state.editTarget.selector) : changeLedger.activeSelection();
  }

  function targetsEdit(re) {
    var target = state.editTarget;
    return target && !re.converted && re.scope === stylesheets.ruleScope() &&
      (target.match ? target.match.rule === re.rule : selectorKey(re.resolvedSelector) === target.key);
  }

  function targetLosses() {
    var losses = new Map();
    if (!state.editTarget) return losses;
    var refused = state.editTarget.refused;
    if (refused && refused.scope === stylesheets.ruleScope()) {
      refused.losingMembers.forEach(function(el, i) { losses.set(el, refused.overrides[i]); });
    }
    state.ruleEdits.forEach(function(re) {
      if (!re.targeted || !targetsEdit(re)) return;
      re.losingMembers.forEach(function(el, i) { losses.set(el, re.overrides[i]); });
    });
    return losses;
  }

  function updateTargetLabel(members, losses) {
    var actions = state.panel && state.panel.querySelector('[data-style-actions]');
    if (actions) {
      var hidden = !!undoHistory.clipboardReason();
      actions.style.display = hidden ? 'none' : 'flex';
      state.panel.toggleAttribute('data-no-style-actions', hidden);
      state.panel.toggleAttribute('data-generated-box', stylesheets.isPseudoElement(state.scope));
      state.panel.querySelector('[data-palette-float]').style.display = hidden ? 'none' : '';
    }
    var button = state.panel && state.panel.querySelector('[data-edit-target]');
    if (!button) return;
    var target = state.editTarget;
    if (state.frameClient && state.frameClient.selector) {
      button.textContent = scopePrefix() + state.frameClient.selector;
      return;
    }
    button.dataset.editTarget = target ? target.kind : 'elements';
    var name = !target ? 'Selected elements' : target.match ?
      ruleEditPanel.ruleLabel(target.match) + ' · ' + stylesheets.sheetLabel(target.match.sheet, target.match.rule) : target.selector;
    button.textContent = scopePrefix() + name + ' · ' + members.length +
      (members.length === 1 ? ' match' : ' matches') +
      (members.length > SELECTION_CAP ? ' · Only the first ' + SELECTION_CAP + ' outlined!' : '') +
      (losses.size ? ' · ' + losses.size + ' overridden' : '');
    button.style.color = members.length > SELECTION_CAP || losses.size ? '#b45309' : TOKENS.colors.text;
  }

  function chooseTarget(target) {
    if (state.activeMenuCloser) state.activeMenuCloser(false);
    if (target) {
      target.selector = canonicalSelector(target.selector);
      target.key = selectorKey(target.selector);
      if (!editScope.scopeAvailable(state.scope, queryPageElements(target.selector))) return;
    }
    state.editTarget = target;
    inspectPanel.clearPanelNotice();
    editScope.applyForcedState();
    pageSelection.updateSelectionOutlines();
    inspectPanel.populatePanelContent(state.panel, state.selectedElement);
  }

  function proposedSelectors(candidates) {
    var sel = changeLedger.activeSelection(), el = sel[0], choices = [];
    function add(s) { if (s && choices.indexOf(s) < 0) choices.push(s); }
    function cls(name) { return '.' + cssSyntax.escapeCssIdent(name); }
    var names = Array.prototype.slice.call(el.classList);
    // A generated rule is already disabled on its own. Keep it out of
    // compound suggestions too, unless there is no component class.
    var utilities = new Set();
    candidates.forEach(function(match) {
      if (match.disabledReason && match.disabledReason !== ruleEdits.selectorListReason) utilities.add(match.resolvedSelector);
    });
    var components = names.filter(function(name) {
      // Common spacing, colour and radius utilities also occur in mixed sheets.
      return !utilities.has(cls(name)) && !/^(?:-?[pm][xytrbl]?-(?:\d|px$|auto$|\[)|bg-|rounded(?:-|$))/.test(name);
    });
    if (components.length) names = components;
    var common = names.filter(function(name) {
      return sel.every(function(node) { return node.classList.contains(name); });
    });
    add(common.map(cls).join(''));
    common.forEach(function(name) { add(cls(name)); });
    var anchor = el.parentElement;
    while (anchor && !(anchor.classList.length &&
        (anchor.__vueParentComponent || anchor.__vue__ || reactProps.detectReactComponent(anchor)))) {
      anchor = anchor.parentElement;
    }
    if (anchor) add(cls(anchor.classList[0]));
    else names.some(function(name) {
      if (queryPageElements(cls(name)).length < 2) return false;
      add(cls(name));
      return true;
    });
    if (names.length) add(el.tagName.toLowerCase() + cls(common[0] || names[0]));
    return choices;
  }

  function scopePrefix() {
    return 'Scope · ' + (state.scope === 'base' ? 'Base style' : editScope.editScopeLabel()) + ' · ';
  }

  function createScopePicker() {
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.editTarget = 'elements';
    button.dataset.scopePicker = '';
    button.setAttribute('aria-haspopup', 'dialog');
    button.textContent = scopePrefix() + 'Selected elements';
    button.style.cssText = 'flex:1 1 180px;min-width:0;text-align:left;padding:6px;background:transparent;border:1px solid #cbd5e1;border-radius:5px;cursor:pointer;overflow-wrap:anywhere;font:500 12px system-ui';
    button.onclick = function() {
      var pop = document.createElement('div');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', 'Edit scope');
      pop.dataset.targetPopover = '';
      ui.popover(pop, 'Edit scope', function() { pop._closeMenu(); button.focus(); }).remove();
      var body = ui.body(pop);
      function heading(text) {
        var h = body.appendChild(document.createElement('h3'));
        h.style.cssText = 'margin:0;font:600 12px/16px system-ui;color:inherit';
        h.textContent = text;
      }
      function option(kind, text, pick) {
        var b = document.createElement('button');
        b.type = 'button';
        b.dataset.targetKind = kind;
        b.textContent = text;
        b.style.cssText = 'flex:none;text-align:left;font:inherit;color:inherit;cursor:pointer;padding:5px;background:transparent;border:1px solid ' + TOKENS.colors.border + ';border-radius:4px;overflow-wrap:anywhere';
        b.onclick = pick;
        body.appendChild(b);
        return b;
      }
      function hint(b, text) {
        b.appendChild(ui.caption(text)).style.display = 'block';
      }
      var jump = ui.button('Where · state, width or container ↓', function() { firstScope.focus(); });
      jump.style.flex = 'none';
      body.appendChild(jump);
      heading('What to edit');
      hint(option('elements', 'Selected elements', function() { chooseTarget(null); }), 'Edits only these elements');
      heading('A selector');
      var input = document.createElement('input');
      input.style.cssText = ui.control + 'flex:none;font:13px monospace;border:1px solid #79889c;border-left:3px solid ' + TOKENS.colors.primary;
      input.dataset.targetSelector = '';
      input.placeholder = 'Type a selector';
      input.setAttribute('aria-label', 'CSS selector');
      if (state.editTarget) input.value = state.editTarget.selector;
      body.appendChild(input);
      var error = document.createElement('span');
      error.setAttribute('role', 'alert');
      error.hidden = true;
      error.style.color = '#b45309';
      body.appendChild(error);
      var list = ruleEdits.findCandidateRulesForSelection('');
      function lastCandidate(selector) {
        return list.candidates.filter(function(match) {
          return selectorKey(match.resolvedSelector) === selectorKey(selector);
        }).pop();
      }
      function submit() {
        var selector = input.value.trim();
        try { document.querySelectorAll(selector); }
        catch (e) { error.hidden = false; error.textContent = 'Invalid CSS selector'; return; }
        var match = lastCandidate(selector);
        if (match && match.disabledReason) {
          error.hidden = false;
          error.textContent = match.disabledReason;
          return;
        }
        chooseTarget({ kind: 'selector', selector: selector });
      }
      input.onkeydown = function(e) {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
      };
      hint(option('selector', 'Use selector', submit), 'Edit matches of the typed selector');
      proposedSelectors(list.candidates).forEach(function(selector) {
        var match = lastCandidate(selector);
        if (match && match.disabledReason) return;
        hint(option('selector', selector, function() { chooseTarget({ kind: 'selector', selector: selector }); }), 'Edit every match of this selector');
      });
      heading('A rule');
      list.candidates.forEach(function(match) {
        var b = option('rule', ruleEditPanel.ruleLabel(match), function() {
          chooseTarget({ kind: 'rule', selector: match.resolvedSelector, match: match });
        });
        b.style.font = 'bold 12px monospace';
        var active = state.editTarget && (state.editTarget.match ? state.editTarget.match.rule === match.rule :
          state.ruleEdits.some(function(re) { return targetsEdit(re) && re.rule === match.rule; }));
        if (active) {
          b.setAttribute('aria-current', 'true');
          b.style.cssText += ';background:#eef2ff;border-color:#6366f1';
          b.textContent = '✓ ' + b.textContent;
        }
        var location = match.sheetName.replace('a <style> block in the page', '<style> #1').replace(/^the (\d+)\w+ <style> block in the page \(of \d+\)/, '<style> #$1')
          .replace(/ \(occurrence (\d+) of .* in that block\)$/, ' · match $1');
        hint(b, match.disabledReason || 'Changes the ' + match.selector + ' rule for every match');
        hint(b, location);
        b.title = match.disabledReason || match.sheetName;
        if (match.disabledReason) {
          b.disabled = true;
          if (match.disabledReason !== ruleEdits.selectorListReason) ruleEdits.markGenerated(b, match);
        }
      });
      if (list.unreadable) body.appendChild(ui.caption(list.unreadable + (list.unreadable === 1 ? ' stylesheet' : ' stylesheets') + ' could not be read'));
      var losses = targetLosses();
      if (losses.size) heading('Overridden on');
      losses.forEach(function(loss) {
        body.appendChild(ui.caption(loss.element + ' · ' + loss.selector + ' wins · ' + loss.sheet));
      });
      if (state.frameClient) {
        Array.prototype.forEach.call(body.querySelectorAll('[data-target-kind],input'), function(control) {
          control.disabled = true;
        });
        body.insertBefore(ui.caption('Change the selection or rule in the main window.'), jump.nextSibling);
      }
      heading('Where to apply edits');
      body.appendChild(ui.caption('Choose states together. Choose again to remove. Add one pseudo-element and one condition.'));
      if (state.editTarget && state.editTarget.match) {
        body.appendChild(ui.caption('Changing scope unpins this rule and returns to selected elements.'));
      }
      var firstScope, section, choices;
      editScope.scopeOptions(function(value, label, description, reason) {
        var name = value === 'base' ? 'Base' : value.indexOf('clear-') === 0 ? 'Actions' :
          value.indexOf('::') === 0 ? 'Pseudo-elements' : value.charAt(0) === ':' ? 'States' :
          value.indexOf('cq:') === 0 ? 'Containers' : 'Widths';
        if (name !== section) {
          section = name;
          var title = body.appendChild(document.createElement('h4'));
          title.style.cssText = 'margin:4px 0 0;font:600 11px system-ui;color:' + TOKENS.colors.textMuted;
          title.textContent = name;
          choices = body.appendChild(document.createElement('div'));
          choices.dataset.scopeGroup = name;
          choices.style.cssText = 'flex:none;display:grid;gap:4px;grid-template-columns:' +
            (name === 'States' ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)');
        }
        var b = option('condition', label, function() { editScope.pickScope(value); button.focus(); });
        choices.appendChild(b);
        b.dataset.scopeChoice = value;
        b.value = value;
        if (!firstScope) firstScope = b;
        if (reason) { b.disabled = true; b.title = reason; }
        if (value === state.scope || editScope.scopeParts(editScope.scopeState(state.scope)).indexOf(value) >= 0 || value === editScope.scopeCondition(state.scope)) {
          b.setAttribute('aria-pressed', 'true');
          b.style.cssText += ';background:#eef2ff;color:#3730a3;border-color:#6366f1';
        }
        if (name === 'States') {
          b.style.cssText += ';text-align:center;border-radius:14px;min-height:28px';
          b.title = description;
          b.setAttribute('aria-description', description);
        } else hint(b, reason || description);
      });
      ruleEditPanel.mountRuleEditDialog(pop, button);
      jump.focus();
      body.scrollTop = 0;
    };
    return button;
  }

  // Browsers serialize selectorText, but some CSSOM implementations retain
  // author spacing. Preserve escapes and strings, including attribute values.
  function selectorKey(selector) {
    return selector.trim().replace(/\\(?:[\da-f]{1,6}\s?|.)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\s*([,>+~])\s*|\s+/gi,
      function(token, combinator) { return combinator || (/^\s/.test(token) ? ' ' : token); });
  }

  function canonicalSelector(selector) {
    try {
      var sheet = new CSSStyleSheet();
      sheet.insertRule(selector + '{}', 0);
      return sheet.cssRules[0].selectorText;
    } catch (e) { return selector; }
  }

  // Keep CSSRule identity stable when flushScoped rebuilds element previews.
  var targetStyle;
  function isTargetSheet(sheet) { return targetStyle && sheet === targetStyle.sheet; }

  function insertTargetRule(selector, scope) {
    if (!targetStyle || !targetStyle.isConnected) {
      targetStyle = document.createElement('style');
      targetStyle.id = '__devtool_scoped_targets';
      document.head.appendChild(targetStyle);
    }
    var sheet = targetStyle.sheet;
    var written = cssSyntax.splitSelectorList(selector).map(function(part) {
      return part.trim() + editScope.scopeState(scope);
    }).join(', ');
    var css = written + ' {}';
    if (scope.charAt(0) === '@') css = editScope.scopeCondition(scope) + ' { ' + css + ' }';
    var index = sheet.insertRule(css, sheet.cssRules.length);
    var outer = sheet.cssRules[index];
    return scope.charAt(0) === '@' ? outer.cssRules[0] : outer;
  }

  function discardEmptyTargetRule(rule) {
    if (!targetStyle || !targetStyle.sheet || rule.style.length) return;
    var sheet = targetStyle.sheet;
    for (var i = 0; i < sheet.cssRules.length; i++) {
      var outer = sheet.cssRules[i];
      if (outer === rule || (outer.cssRules && outer.cssRules[0] === rule)) {
        sheet.deleteRule(i);
        return;
      }
    }
  }

  function selectorMatch(selector, scope) {
    var key = selectorKey(selector), found;
    var info = stylesheets.walkReadableRules(function(ctx) {
      if (!stylesheets.ruleInScope(ctx, scope)) return;
      var base = stylesheets.scopeSelectorForRule(ctx, scope);
      if (!base || selectorKey(base) !== key) return;
      if (cssSyntax.splitSelectorList(ctx.resolvedSelector).length !== cssSyntax.splitSelectorList(base).length) return;
      found = Object.assign({}, ctx, { scope: scope, selector: ctx.writtenSelector,
        resolvedSelector: base, nestedIn: ctx.parentSelector });
    });
    if (!found) {
      var rule = insertTargetRule(selector, scope);
      var loc = stylesheets.isRuleInDocument(rule);
      found = Object.assign({}, loc, { scope: scope, selector: rule.selectorText,
        resolvedSelector: stylesheets.scopeSelectorForRule(loc, scope) });
    }
    found.unreadable = info.unreadable;
    return found;
  }

  function placementEvidence(members, property, scope) {
    var winner = stylesheets.findWinningRuleForElement(members[0], property, scope, true);
    if (winner.rule && !isTargetSheet(winner.sheet)) return winner;
    var best = null, count = 0;
    stylesheets.walkReadableRules(function(ctx) {
      if (isTargetSheet(ctx.sheet) || !ctx.rule.style.length ||
          !(stylesheets.ruleInScope(ctx, scope) || stylesheets.ruleInScope(ctx, ''))) return;
      var selector = (stylesheets.ruleInScope(ctx, scope) && stylesheets.scopeSelectorForRule(ctx, scope)) || stylesheets.scopeSelectorForRule(ctx, '');
      if (!selector) return;
      var n = members.filter(function(el) { return stylesheets.matchesSelectorSafe(el, selector); }).length;
      if (n > count) { count = n; best = ctx; }
    });
    return best;
  }

  function placementText(evidence, map, count) {
    var target = count === 1 ? 'this element' : 'these elements';
    if (!evidence) return "no readable stylesheet styles " + target + "; put it with the component's styles";
    var sheet = evidence.sheet;
    var node = sheet.ownerNode || Array.prototype.find.call(document.querySelectorAll('style'), function(n) { return n.sheet === sheet; });
    var scan = stylesheets.scanUtilities();
    var info = scan.sheets.get(sheet);
    if (evidence.generated || (info && info.marker) || scan.rules.some(function(ctx) {
      return ctx.sheet === sheet && ctx.utilities;
    }) || /tailwindcss|tailwind[.-]|\.generated\./i.test(sheet.href || (node && node.textContent))) {
      return "in the project's own CSS file because the matching stylesheet contains generated or utility styles";
    }
    var mapped = map && map.file && map.line;
    if (!mapped && sheet.href) {
      return "in the project's own CSS file because the matching stylesheet's source could not be verified";
    }
    var where = mapped ? map.file + ':' + map.line : stylesheets.sheetLabel(evidence.sheet, evidence.rule);
    return 'in ' + where + ' after ' + (mapped && map.selector || evidence.writtenSelector) +
      ' (the rule that styles ' + target + ')' + (mapped ? ", from the stylesheet's source map" : '');
  }

  function describeLosses(re) {
    re.overrides = re.losingMembers.map(function(el) {
      var winner = stylesheets.findWinningRuleForElement(el, re.property, re.scope, true);
      var inline = !re.scope && el.style.getPropertyValue(re.property) &&
        (!winner.important || el.style.getPropertyPriority(re.property) === 'important');
      return { element: el.id ? '#' + cssSyntax.escapeCssIdent(el.id) : changeLedger.safeGenerateSelector(el),
        selector: inline ? 'inline style' : winner.rule && winner.rule !== re.rule ? winner.selector : 'unknown rule',
        sheet: inline ? 'style attribute' : winner.rule && winner.rule !== re.rule ? winner.sheetName : 'unavailable' };
    });
  }

  function editTargetProperty(property, value, opts) {
    var target = state.editTarget, members = targetMembers();
    var anchor = state.panel.querySelector('[data-edit-target]');
    if (!members.length || members.some(frameOwnerEdits.isElementLockedByFrame)) {
      kit.showNotice('warning', 'Cannot preview edit', members.length ? 'A match is open in responsive mode.' : 'No elements match this selector.');
      return;
    }
    function commit(mode) {
      if (target !== state.editTarget) return;
      var match;
      try { match = target.match || selectorMatch(target.selector, stylesheets.ruleScope()); }
      catch (e) { kit.showNotice('warning', 'Cannot preview selector', e.message); return; }
      target.refused = null;
      var result = ruleEdits.applyRuleEditCore(match, property, value, {
        targeted: true, overlapMode: mode, gesture: opts && opts.gesture
      });
      if (!result.ok) {
        discardEmptyTargetRule(match.rule);
        if (result.losingMembers) {
          target.refused = { property: property, scope: stylesheets.ruleScope(), losingMembers: result.losingMembers };
          describeLosses(target.refused);
          pageSelection.updateSelectionOutlines();
          return;
        }
        kit.showNotice('warning', 'Cannot preview rule edit', result.reason);
      }
    }
    function proceed() {
      if (ruleEdits.findOverlappingPerElementChanges(members, property).length) {
        ruleEditPanel.openRuleOverlapDialog(anchor, property, target.selector, commit);
      } else commit('');
    }
    // Typing a selector explicitly chooses its whole match set. A rule
    // picked by name still needs the shared-rule breadth confirmation.
    var confirm = target.match && ruleEdits.checkUtilityConfirmNeeded(target.match, changeLedger.activeSelection());
    if (confirm && confirm.needed && target.confirmedCount !== members.length) {
      ruleEditPanel.openRuleUtilityConfirmDialog(anchor, confirm, function() { target.confirmedCount = members.length; proceed(); });
    } else proceed();
  }

  function openSelectMatchingChooser(tickAll) {
    if (!state.isOpen || !state.panel || !state.selectedElement) return;
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);

    var primary = state.selectedElement;
    var tag = primary.tagName ? primary.tagName.toLowerCase() : '';
    var classes = Array.prototype.slice.call(primary.classList || []).filter(function(c) {
      return c && c.indexOf('__devtool') !== 0;
    });

    var anchor = state.panel.querySelector('[data-select-matching]') || state.panel;
    var chooser = document.createElement('div');
    chooser.setAttribute('data-select-matching-chooser', '1');
    chooser.setAttribute('role', 'dialog');
    chooser.setAttribute('aria-label', 'Select matching elements');
    chooser.tabIndex = -1;
    chooser.style.cssText = [
      'position: fixed',
      'z-index: ' + (SE_Z.panel + 2),
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.md,
      'box-shadow: 0 8px 24px rgba(0,0,0,0.18)',
      'padding: 10px 12px',
      'min-width: 220px',
      'max-width: 300px',
      'display: flex',
      'flex-direction: column',
      'gap: 6px',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'outline: none'
    ].join(';');

    var heading = document.createElement('div');
    heading.style.cssText = 'font-weight: 600; font-size: 12px;';
    heading.textContent = 'Select matching';
    chooser.appendChild(heading);

    var listEl = document.createElement('div');
    listEl.style.cssText = 'display: flex; flex-direction: column; gap: 4px; max-height: 200px; overflow-y: auto;';
    listEl.setAttribute('data-popover-scroll', '');
    chooser.appendChild(listEl);

    var checkboxes = [];

    function addOption(kind, token, selectorPart) {
      var count = queryPageElements(selectorPart).length;
      var row = document.createElement('label');
      row.setAttribute('data-match-option', token);
      row.style.cssText = 'display: flex; align-items: center; gap: 6px; cursor: pointer; padding: 2px 4px; border-radius: 4px;';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!tickAll;
      cb.setAttribute('data-match-kind', kind);
      cb.setAttribute('data-match-token', token);
      cb.setAttribute('data-match-count', String(count));
      var nameSpan = document.createElement('span');
      nameSpan.style.cssText = 'flex: 1; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px;';
      nameSpan.textContent = token;
      var countSpan = document.createElement('span');
      countSpan.setAttribute('data-match-item-count', '1');
      countSpan.style.cssText = 'font-family: ui-monospace, monospace; font-size: 11px; color: ' + TOKENS.colors.textMuted + ';';
      countSpan.textContent = String(count);
      row.appendChild(cb);
      row.appendChild(nameSpan);
      row.appendChild(countSpan);
      listEl.appendChild(row);
      checkboxes.push({ cb: cb, kind: kind, selectorPart: selectorPart });
    }

    if (tag) addOption('tag', tag, tag);
    for (var ci = 0; ci < classes.length; ci++) {
      addOption('class', '.' + classes[ci], '.' + cssSyntax.escapeCssIdent(classes[ci]));
    }

    var countRow = document.createElement('div');
    countRow.setAttribute('data-select-matching-count', '1');
    countRow.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.textMuted + '; padding-top: 2px;';
    chooser.appendChild(countRow);

    var noticeRow = document.createElement('div');
    noticeRow.setAttribute('data-select-matching-notice', '1');
    noticeRow.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.error + '; display: none;';
    chooser.appendChild(noticeRow);

    var actionsRow = document.createElement('div');
    actionsRow.style.cssText = 'display: flex; justify-content: flex-end; gap: 6px; margin-top: 4px;';

    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.setAttribute('data-select-matching-cancel', '1');
    cancelBtn.textContent = 'Cancel';
    cancelBtn.style.cssText = [
      'padding: 4px 10px', 'font-size: 11px', 'background: transparent',
      'color: ' + TOKENS.colors.textMuted, 'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm, 'cursor: pointer'
    ].join(';');

    var applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.setAttribute('data-select-matching-apply', '1');
    applyBtn.textContent = 'Select';
    applyBtn.style.cssText = [
      'padding: 4px 10px', 'font-size: 11px', 'background: ' + TOKENS.colors.primary,
      'color: ' + TOKENS.colors.textInverse, 'border: none',
      'border-radius: ' + TOKENS.radius.sm, 'cursor: pointer', 'font-weight: 600'
    ].join(';');

    actionsRow.appendChild(cancelBtn);
    actionsRow.appendChild(applyBtn);
    chooser.appendChild(actionsRow);

    function currentMatches() {
      var tagSel = '';
      var clsSel = '';
      for (var i = 0; i < checkboxes.length; i++) {
        if (!checkboxes[i].cb.checked) continue;
        if (checkboxes[i].kind === 'tag') tagSel = checkboxes[i].selectorPart;
        else clsSel += checkboxes[i].selectorPart;
      }
      var combined = tagSel + clsSel;
      if (!combined) return [];
      return queryPageElements(combined);
    }

    function updateCount() {
      var matched = currentMatches();
      if (matched.length > SELECTION_CAP) {
        countRow.textContent = matched.length + ' matching (cap is ' + SELECTION_CAP + ')';
        noticeRow.textContent = 'Cannot select ' + matched.length + ' elements: selection is capped at ' + SELECTION_CAP + '.';
        noticeRow.style.display = 'block';
      } else {
        countRow.textContent = matched.length + ' matching';
        noticeRow.textContent = '';
        noticeRow.style.display = 'none';
      }
      applyBtn.disabled = matched.length === 0;
    }

    for (var bi = 0; bi < checkboxes.length; bi++) {
      checkboxes[bi].cb.addEventListener('change', updateCount);
    }
    updateCount();

    var outsideDown = null;
    function closeChooser(restoreFocus) {
      if (chooser.parentNode) chooser.parentNode.removeChild(chooser);
      if (outsideDown) {
        document.removeEventListener('mousedown', outsideDown, true);
        outsideDown = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-select-matching');
      }
      if (state.activeMenuCloser === closeChooser) state.activeMenuCloser = null;
      if (restoreFocus && anchor && typeof anchor.focus === 'function') {
        try { anchor.focus(); } catch (e) { /* ignore */ }
      }
    }

    chooser._closeMenu = function() { closeChooser(true); };
    chooser.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeChooser(true);
      }
    });
    cancelBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      closeChooser(true);
    });
    applyBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      var matched = currentMatches();
      if (matched.length === 0) return;
      if (matched.length > SELECTION_CAP) {
        noticeRow.textContent = 'Cannot select ' + matched.length + ' elements: selection is capped at ' + SELECTION_CAP + '.';
        noticeRow.style.display = 'block';
        kit.showNotice('warning', 'Selection limit reached', noticeRow.textContent);
        return;
      }
      // Keep the current primary first when it is part of the match.
      var pIdx = matched.indexOf(primary);
      if (pIdx > 0) {
        matched.splice(pIdx, 1);
        matched.unshift(primary);
      }
      closeChooser(false);
      pageSelection.setSelection(matched);
    });

    state.panel.appendChild(chooser);
    state.activeMenuCloser = closeChooser;
    panelPlace.placeMenu(anchor, chooser, state.panel);

    if (window.__devtoolOverlayStack) {
      window.__devtoolOverlayStack.push('style-editor-select-matching', function() {
        closeChooser(true);
      });
    }

    outsideDown = function(e) {
      var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
      if (path) {
        if (path.indexOf(chooser) !== -1 || path.indexOf(anchor) !== -1) return;
      } else if (chooser.contains(e.target) || anchor.contains(e.target)) {
        return;
      }
      closeChooser(false);
    };
    document.addEventListener('mousedown', outsideDown, true);
  }

  return {
    queryPageElements: queryPageElements,
    targetMembers: targetMembers,
    targetsEdit: targetsEdit,
    targetLosses: targetLosses,
    updateTargetLabel: updateTargetLabel,
    chooseTarget: chooseTarget,
    createScopePicker: createScopePicker,
    isTargetSheet: isTargetSheet,
    discardEmptyTargetRule: discardEmptyTargetRule,
    selectorMatch: selectorMatch,
    placementEvidence: placementEvidence,
    placementText: placementText,
    describeLosses: describeLosses,
    editTargetProperty: editTargetProperty,
    openSelectMatchingChooser: openSelectMatchingChooser
  };
});
