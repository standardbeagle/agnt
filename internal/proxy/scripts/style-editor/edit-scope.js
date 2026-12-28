// The state, pseudo-element or width an edit applies to, and the preview rules that
// show such an edit on the page.
window.__devtool_style_editor_part('edit-scope', [
  'theme', 'state', 'css-syntax', 'stylesheets', 'kit', 'change-ledger', 'page-selection', 'rule-target',
  'rule-edits', 'rule-edit-panel', 'style-edits', 'source-rows', 'frame-owner', 'frame-client',
  'inspect-panel'
], function(
  theme, state, cssSyntax, stylesheets, kit, changeLedger, pageSelection, ruleTarget, ruleEdits,
  ruleEditPanel, styleEdits, sourceRows, frameOwner, frameClient, inspectPanel
) {
  'use strict';

  var TOKENS = theme.TOKENS;

  // Edit scope: states and breakpoints
  //
  // A design tool edits a button's hover colour or a heading's size on
  // phones without touching the base style. Scoped edits are previewed by
  // rules in <style id="__devtool_scoped_edits"> on the element's
  // data-devtool-oid, and reach the AI with their scope (":hover",
  // "@media (max-width: 767px)") so it writes the matching rule. A state is
  // also forced on the selected element while it is the scope, so the edit
  // shows without hovering.

  var SCOPED_STYLE_ID = '__devtool_scoped_edits';
  var SCOPE_OID_ATTR = 'data-devtool-oid';
  var FORCE_STATE_ATTR = 'data-agnt-force-state';
  var scopedRules = {}; // oid -> { scopeLabel -> { prop: value } }
  var scopedOidSeq = 1;

  function scopeParts(scope) {
    return scope.match(/::?[\w-]+/g) || [];
  }

  function isBoxToken(part) { return part.indexOf('::') === 0; }

  function isSelectorScope(scope) {
    if (!scope || scope.charAt(0) !== ':') return false;
    var parts = scopeParts(scope);
    if (parts.join('') !== scope || (parts.indexOf(':disabled') >= 0 && parts.indexOf(':focus-visible') >= 0)) return false;
    return parts.every(function(part, i) {
      return /^:(hover|focus-visible|active|focus-within|checked|disabled|:before|:after)$/.test(part) &&
        parts.indexOf(part) === i && (!isBoxToken(part) || i === parts.length - 1);
    });
  }

  // A single canonical order keeps ledger, frame and history keys identical
  // whichever part was chosen first. Only a known terminal selector is split.
  var SCOPE_JOIN = ' · ';

  function scopeState(scope) {
    if (!scope) return '';
    var i = scope.lastIndexOf(SCOPE_JOIN);
    var part = i < 0 ? scope : scope.slice(i + SCOPE_JOIN.length);
    return isSelectorScope(part) ? part : '';
  }

  function scopeCondition(scope) {
    var part = scopeState(scope);
    return !part ? scope : part === scope ? '' : scope.slice(0, -part.length - SCOPE_JOIN.length);
  }

  function joinScope(condition, pseudo) {
    return condition && pseudo ? condition + SCOPE_JOIN + pseudo : condition || pseudo || 'base';
  }

  function scopeKey(label) {
    if (!label || label === 'inline') return 'base';
    if (label.indexOf('@media ') === 0) return 'mq:' + label.slice(7);
    if (label.indexOf('@container ') === 0) {
      var query = label.slice(11);
      var name = /^(?!not )([\w-]+) /.exec(query);
      return 'cq:' + (name ? name[1] + '|' + query.slice(name[0].length) : '|' + query);
    }
    return label;
  }

  function editScopeLabel() {
    var key = scopeCondition(state.scope);
    if (!key || key === 'base') return scopeState(state.scope) || 'inline';
    return joinScope(conditionLabel(key), scopeState(state.scope));
  }

  function conditionLabel(key) {
    var m = /^(max|min):([\d.]+)$/.exec(key);
    if (m) return '@media (' + m[1] + '-width: ' + m[2] + 'px)';
    // A page breakpoint, as the page wrote it ("(min-width: 48rem)").
    if (key.indexOf('mq:') === 0) return '@media ' + cssSyntax.normalizeCondition(key.slice(3));
    if (key.indexOf('cq:') === 0) return '@container ' + key.slice(3).replace('|', ' ').trim();
    switch (key) {
      case 'max': return '@media (max-width: ' + (state.scopeWidth - 1) + 'px)';
      case 'min': return '@media (min-width: ' + state.scopeWidth + 'px)';
      default: return 'inline';
    }
  }

  // pageBreakpoints lists the width breakpoints the page's own stylesheets
  // use ({kind: 'max'|'min', px}), so a width edit lands on one of them.
  function pageBreakpoints() {
    var seen = {}, out = [];
    var toPx = function(n, u) { return u === 'px' ? parseFloat(n) : parseFloat(n) * 16; };
    function add(kind, num, unit, cond) {
      if (seen[cond]) return;
      seen[cond] = true;
      out.push({ kind: kind, px: String(Math.round(toPx(num, unit) * 100) / 100), cond: cond, unit: unit, num: num });
    }
    function visit(rules) {
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (r.media && r.conditionText) {
          // (min-width: 48rem), and the range form (width >= 768px).
          var re = /\((max|min)-width:\s*([\d.]+)(px|rem|em)\)/g, m;
          if ((m = re.exec(r.conditionText))) add(m[1], m[2], m[3], cssSyntax.normalizeCondition(r.conditionText));
          var rr = /\(width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\)/g;
          if ((m = rr.exec(r.conditionText))) add(m[1].charAt(0) === '<' ? 'max' : 'min', m[2], m[3], cssSyntax.normalizeCondition(r.conditionText));
        }
        if (r.cssRules) visit(r.cssRules);
      }
    }
    var sheets = stylesheets.allPageStyleSheets();
    for (var si = 0; si < sheets.length; si++) {
      try { if (sheets[si].cssRules) visit(sheets[si].cssRules); } catch (e) { /* cross-origin */ }
    }
    out.sort(function(a, b) { return parseFloat(a.px) - parseFloat(b.px) || (a.kind < b.kind ? -1 : 1); });
    return out;
  }

  function scopedOid(element) {
    var oid = element.getAttribute(SCOPE_OID_ATTR);
    if (!oid) {
      oid = 'oid-s' + (scopedOidSeq++);
      element.setAttribute(SCOPE_OID_ATTR, oid);
    }
    return oid;
  }

  // A source probe can omit several previews without reordering declarations
  // or changing the editor's ledger.
  function flushScoped(omissions) {
    var el = document.getElementById(SCOPED_STYLE_ID);
    if (!el) {
      el = document.createElement('style');
      el.id = SCOPED_STYLE_ID;
      (document.head || document.documentElement).appendChild(el);
    }
    var css = '';
    for (var oid in scopedRules) {
      var byScope = scopedRules[oid];
      var omitted = omissions && omissions.get(oid);
      for (var label in byScope) {
        var body = '';
        for (var prop in byScope[label]) {
          if (omitted && omitted.some(function(ch) { return label === ch.scope && prop === ch.property; })) continue;
          body += prop + ': ' + byScope[label][prop] + ' !important; ';
        }
        if (!body) continue;
        var base = '[' + SCOPE_OID_ATTR + '="' + oid + '"]';
        var pseudo = scopeState(label);
        var selector = base + pseudo;
        if (pseudo && !isBoxToken(pseudo)) {
          selector += ', ' + base + '[' + FORCE_STATE_ATTR + '="' + forceToken(label) + '"]' + stylesheets.pseudoBox(label);
        }
        css += wrapScope(label, selector + ' { ' + body + '}');
      }
    }
    el.textContent = css;
  }

  function setScopedValue(element, label, property, value) {
    var oid = scopedOid(element);
    var byScope = scopedRules[oid] || (scopedRules[oid] = {});
    var rule = byScope[label] || (byScope[label] = {});
    var prev = Object.prototype.hasOwnProperty.call(rule, property) ? rule[property] : '';
    if (value === '' || value === null || value === undefined) delete rule[property];
    else rule[property] = value;
    flushScoped();
    return prev;
  }

  function wrapScope(label, css) {
    var condition = scopeCondition(label);
    return (condition ? condition + ' { ' + css + ' }' : css) + '\n';
  }

  // A combined force must never activate a standalone preview outside its query.
  function forceToken(label) {
    return (scopeCondition(label) ? 'conditional-' : '') + scopeState(label).slice(1);
  }

  // applyForcedState shows a state scope on every selected element without
  // the pointer: the scoped rule also matches [data-agnt-force-state].
  function applyForcedState(suspend) {
    var sel = suspend ? [] : ruleTarget.targetMembers();
    var label = editScopeLabel();
    var force = scopeState(label) && !isBoxToken(scopeState(label));
    var prev = document.querySelectorAll('[' + FORCE_STATE_ATTR + ']');
    for (var i = 0; i < prev.length; i++) {
      if (sel.indexOf(prev[i]) === -1 || !force) prev[i].removeAttribute(FORCE_STATE_ATTR);
    }
    var forcedCss = '';
    if (sel.length > 0 && force) {
      for (var j = 0; j < sel.length; j++) {
        sel[j].setAttribute(FORCE_STATE_ATTR, forceToken(label));
        forcedCss += pageStateCss(sel[j], label);
      }
    }
    // The page's own rules for that state, copied onto the forced elements,
    // so the preview starts from the page's hover style (agnt's scoped
    // edits come after and win).
    var forcedEl = document.getElementById('__devtool_forced_state');
    if (!forcedEl && forcedCss) {
      forcedEl = document.createElement('style');
      forcedEl.id = '__devtool_forced_state';
      var scopedEl = document.getElementById(SCOPED_STYLE_ID);
      var mount = document.head || document.documentElement;
      if (scopedEl && scopedEl.parentNode === mount) mount.insertBefore(forcedEl, scopedEl);
      else mount.appendChild(forcedEl);
    }
    if (forcedEl && forcedEl.textContent !== forcedCss) forcedEl.textContent = forcedCss;
  }

  // pageStateCss copies the declarations of the page's rules for `pseudo`
  // that match the element, onto its forced-state attribute selector.
  function pageStateCss(element, pseudo) {
    if (isBoxToken(scopeState(pseudo))) return '';
    var box = stylesheets.pseudoBox(pseudo);
    var hostCSS = box ? forcedDeclarations(element, pseudo, scopeState(pseudo).split('::')[0], '') : '';
    return hostCSS + forcedDeclarations(element, pseudo, scopeState(pseudo), box);
  }

  function forcedDeclarations(element, pseudo, subject, box) {
    var oid = scopedOid(element);
    var target = '[' + SCOPE_OID_ATTR + '="' + oid + '"][' + FORCE_STATE_ATTR + '="' + forceToken(pseudo) + '"]';
    // Resolve all declarations in one walk, using the same state matching
    // and priority comparison as the authored source and Apply action.
    var winners = Object.create(null);
    stylesheets.walkReadableRules(function(ctx) {
      if (!stylesheets.ruleInScope(ctx, pseudo) && !stylesheets.ruleInScope(ctx, scopeState(pseudo))) return;
      var style = ctx.rule.style;
      cssSyntax.splitSelectorList(ctx.resolvedSelector).forEach(function(part) {
        var selector = stylesheets.selectorForScope(part.trim(), subject, 'preview');
        if (!selector || !stylesheets.matchesSelectorSafe(element, selector)) return;
        var spec = cssSyntax.selectorSpecificity(part);
        for (var k = 0; k < style.length; k++) {
          var name = style[k];
          var cand = {
            important: style.getPropertyPriority(name) === 'important',
            spec: spec, layers: ctx.layers, order: ctx.order, value: style.getPropertyValue(name)
          };
          if (stylesheets.declarationWins(cand, winners[name])) winners[name] = cand;
        }
      });
    });
    var body = Object.keys(winners).map(function(name) {
      return name + ': ' + winners[name].value + ' !important; ';
    }).join('');
    return body ? wrapScope(pseudo, target + box + ' { ' + body + '}') : '';
  }

  function chooseScope(value) {
    // Keep the original window width even if the page resized between choices.
    var current = scopeCondition(state.scope);
    if (value === 'clear-condition') return setScope(scopeState(state.scope) || 'base');
    if (current === 'min' || current === 'max') current = scopeKey(conditionLabel(current));
    if (value === 'clear-state') return setScope(current);
    if (value === 'base' || (scopeState(value) && !isSelectorScope(value))) return setScope(scopeKey(value));
    if (isSelectorScope(value)) {
      var parts = scopeParts(scopeState(state.scope)), index = parts.indexOf(value);
      if (index >= 0) parts.splice(index, 1);
      else if (!isBoxToken(value) && parts.some(isBoxToken)) parts.splice(parts.length - 1, 0, value);
      else parts.push(value);
      return setScope(joinScope(current === 'base' ? '' : current, parts.join('')));
    }
    return setScope(joinScope(scopeKey(value), scopeState(state.scope)));
  }

  function setScope(scope) {
    frameClient.restoreFrameGesture();
    if (typeof state.activeMenuCloser === 'function') state.activeMenuCloser(false);
    var previousScope = state.scope;
    if (!scopeAvailable(scope, changeLedger.activeSelection().concat(ruleTarget.targetMembers()))) return false;
    var pseudo = scopeState(scope);
    state.scope = scope || 'base';
    if (previousScope !== state.scope) inspectPanel.clearPanelNotice();
    sourceRows.refreshWidths();
    if (state.editTarget && state.editTarget.match && previousScope !== state.scope) state.editTarget = null;
    state.scopeWidth = Math.round(window.innerWidth);
    pageSelection.updateSelectionOutlines();
    applyForcedState();
    // Re-read computed values after adding or removing the forced rules.
    // A state can introduce properties that had no visible base row.
    if (previousScope !== state.scope && (scopeState(previousScope) || pseudo)) {
      inspectPanel.populatePanelContent(state.panel, state.selectedElement);
    }
    try {
      document.dispatchEvent(new CustomEvent('devtool:design-state', {
        detail: { source: 'panel', kind: 'scope', label: state.scope === 'base' ? '' : editScopeLabel() }
      }));
    } catch (e) { /* the palette shows no badge */ }
    if (state.frameClient && state.isOpen) state.frameClient.scopeLabel = editScopeLabel();
    var widthBtn = state.panel ? state.panel.querySelector('[data-show-at-width]') : null;
    if (widthBtn) {
      var isWidthScope = editScopeLabel().indexOf('@media ') === 0;
      widthBtn.style.display = isWidthScope && !state.frameClient ? 'inline-block' : 'none';
    }
    updateScopeNote();
    ruleEditPanel.refreshAllRuleEditSlots();
    sourceRows.refreshSourceRows();
    return true;
  }

  function updateScopeNote() {
    var note = state.panel ? state.panel.querySelector('#__devtool-style-scope-note') : null;
    if (note && state.scope.indexOf('cq:') === 0) {
      var matches = changeLedger.activeSelection().every(function(el) { return containerMatches(el, editScopeLabel()); });
      note.textContent = matches ? 'The container matches ' + editScopeLabel() + '.' :
        'Visible when the container matches ' + editScopeLabel() + '.';
    } else if (note) {
      note.textContent = stylesheets.isPseudoElement(state.scope) && isSelectorScope(state.scope) ? 'Editing the ' + state.scope + ' pseudo-element.' :
        state.scope === 'base' ? '' :
        (state.scope.charAt(0) === ':' ? 'Previewing ' + state.scope + ' state. Rows show ' + state.scope + ' values.' :
          // The Scope button above names the query.
          isWidthScopeInactive() ? 'Not showing at this width. Resize the window or use responsive mode to see it.' :
            'Showing now at ' + window.innerWidth + 'px.');
    }
  }

  function containerWarning(key) {
    var name = key.slice(3).split('|')[0];
    return 'No ' + (name ? 'container named ' + name : 'size container') + ' around this element';
  }

  function containerAvailable(key, elements) {
    var name = key.slice(3).split('|')[0];
    return elements.length && elements.every(function(el) {
      for (var parent = el.parentElement; parent; parent = parent.parentElement) {
        var style = getComputedStyle(parent);
        var type = style.containerType || style.getPropertyValue('container-type');
        var names = style.containerName || style.getPropertyValue('container-name');
        if (/(^|\s)(inline-size|size)(\s|$)/.test(type) && (!name || names.split(/\s+/).indexOf(name) !== -1)) return true;
      }
      return false;
    });
  }

  // Let the layout engine evaluate ranges, relative units and container names.
  // A temporary custom property changes no layout and disappears before paint.
  function containerMatches(el, label) {
    if (!window.CSS || !window.CSS.supports || !window.CSS.supports('container-type', 'inline-size')) return true;
    var probe = document.createElement('style');
    probe.id = '__devtool_container_probe';
    var oid = scopedOid(el);
    probe.textContent = scopeCondition(label) + ' { [' + SCOPE_OID_ATTR + '="' + oid + '"] { --__devtool-query-match: ' + oid + ' !important; } }';
    (document.head || document.documentElement).appendChild(probe);
    try {
      return getComputedStyle(el).getPropertyValue('--__devtool-query-match').trim() === oid;
    } finally {
      probe.parentNode.removeChild(probe);
    }
  }

  function scopeAvailable(scope, elements) {
    var condition = scopeCondition(scope) || '';
    if (condition.charAt(0) === ':' || condition.indexOf(SCOPE_JOIN) >= 0) {
      kit.showNotice('warning', 'Invalid scope', 'Use distinct states, one optional condition and at most one ::before or ::after last. Disabled controls cannot have keyboard focus.');
      return false;
    }
    if (scope && scope.indexOf('cq:') === 0 && !containerAvailable(scope, elements)) {
      kit.showNotice('warning', 'Container unavailable', containerWarning(scope));
      return false;
    }
    var pseudo = scopeState(scope);
    var parts = scopeParts(pseudo);
    var invalid = parts.filter(function(part) {
      return !elements.every(function(el) { return relevantState(el, part, parts.length > 1 || !!scopeCondition(scope)); });
    });
    if (invalid.length) {
      pseudo = invalid[0];
      var why = pseudo === ':focus-visible' ? 'Keyboard focus requires a focusable element.' :
        pseudo === ':checked' ? 'Checked requires a checkbox, radio button or option.' :
        pseudo === ':disabled' ? 'Disabled requires a form control or fieldset.' :
        pseudo === ':focus-within' ? 'Focus within requires a focusable descendant.' :
        'Generated content cannot be verified on this element.';
      kit.showNotice('warning', 'Cannot preview ' + pseudo, why + ' Check every selected element.');
      return false;
    }
    return true;
  }

  function relevantState(el, scope, strict) {
    var combined = strict || scopeCondition(scope);
    scope = scopeState(scope);
    if (combined && scope === ':focus-visible') {
      return stylesheets.matchesSelectorSafe(el, 'a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable],audio[controls],video[controls]') &&
        !el.closest('[hidden],[inert]') && !stylesheets.matchesSelectorSafe(el, ':disabled,input[type="hidden"],[contenteditable="false"]');
    }
    if (combined && stylesheets.isPseudoElement(scope) && stylesheets.matchesSelectorSafe(el, 'img,input,textarea,select,video,audio,iframe,canvas,br,hr,object,embed')) return false;
    if (scope === ':checked') return stylesheets.matchesSelectorSafe(el, 'input[type="checkbox"],input[type="radio"],option');
    if (scope === ':disabled') return stylesheets.matchesSelectorSafe(el, 'button,input,select,textarea,fieldset,optgroup,option');
    if (scope === ':focus-within') {
      if (combined && relevantState(el, ':focus-visible', true)) return true;
      var nodes = el.querySelectorAll('a[href],area[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable],audio[controls],video[controls]');
      return Array.prototype.some.call(nodes, function(node) {
        return !node.closest('[hidden],[inert]') && !stylesheets.matchesSelectorSafe(node, ':disabled,input[type="hidden"],[contenteditable="false"]') &&
          getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden';
      });
    }
    return true;
  }

  function missingPseudo(elements, scope) {
    return elements.filter(function(el) {
      // An inactive query can already provide content. Never overwrite it
      // with an empty string just because there is no box at this width.
      var source = scopeCondition(scope) && stylesheets.findAuthored(el, 'content', scope);
      var content = getScopedValue(el, scope, 'content') || (source && source.value) || stylesheets.rowStyle(el, scope).content;
      return !content || content === 'none' || content === 'normal';
    });
  }

  function pseudoOptionLabel(elements, scope) {
    return (missingPseudo(elements, scope).length ? 'Add ' : '') + scope;
  }

  function scopeOptions(add) {
    var elements = changeLedger.activeSelection(), w = Math.round(window.innerWidth);
    add('base', 'Base style', 'Remove the state and condition');
    [[':hover', 'Hover', 'While the pointer is over the element'],
      [':focus-visible', 'Keyboard focus', 'When the focus indicator is visible'],
      [':active', 'Pressed', 'While activating the element'],
      [':focus-within', 'Focus within', 'When this element or a descendant has focus'],
      [':checked', 'Checked', 'Only while checked'],
      [':disabled', 'Disabled', 'Only while disabled'],
      ['::before', '', 'Generated content before the element’s contents'],
      ['::after', '', 'Generated content after the element’s contents']].forEach(function(pair, i) {
      var current = scopeState(state.scope);
      if (i >= 3 && (!elements.length || !elements.every(function(el) {
        return relevantState(el, pair[0], !!current && current !== pair[0]);
      }))) return;
      add(pair[0], pair[1] || pseudoOptionLabel(elements, pair[0]), pair[2]);
    });
    add('max', 'Below this window', 'Only up to ' + (w - 1) + 'px');
    add('min', 'From this window', 'Only at ' + w + 'px and up');
    pageBreakpoints().forEach(function(bp) {
      var simple = /^\((min|max)-width: *([\d.]+px)\)$/.exec(bp.cond);
      var range = /^\((min|max)-width:\s*([\d.]+px)\)\s+and\s+\((min|max)-width:\s*([\d.]+px)\)$/i.exec(bp.cond);
      var hint = 'Only when this media query matches';
      if (simple) hint = simple[1] === 'min' ? 'Only at ' + simple[2] + ' and up' : 'Only up to ' + simple[2];
      if (range && range[1].toLowerCase() !== range[3].toLowerCase()) {
        var minFirst = range[1].toLowerCase() === 'min';
        hint = 'Only from ' + (minFirst ? range[2] : range[4]) + ' to ' + (minFirst ? range[4] : range[2]);
      }
      add('mq:' + bp.cond, '@media ' + bp.cond, hint);
    });
    var seen = {};
    stylesheets.walkReadableRules(function(ctx) {
      if (!ctx.inContainer || !elements.length) return;
      // Offer the query even when its only rule has a compound suffix
      // and the designer picks the container first.
      var selector = cssSyntax.splitSelectorList(ctx.resolvedSelector).map(function(part) {
        return stylesheets.selectorForScope(part.trim(), '', 'discover');
      }).filter(Boolean).join(', ');
      if (!selector || !elements.every(function(el) { return stylesheets.matchesSelectorSafe(el, selector); })) return;
      ctx.conditions.forEach(function(cond) {
        if (!cond.isContainer || seen[cond.key]) return;
        seen[cond.key] = true;
        add(cond.key, cond.label, 'Only when the enclosing container matches',
          containerAvailable(cond.key, elements) ? '' : containerWarning(cond.key));
      });
    });
    if (scopeState(state.scope) && scopeCondition(state.scope)) {
      add('clear-state', 'Remove ' + scopeState(state.scope), 'Keep the width or container');
      add('clear-condition', 'Remove condition', 'Keep ' + scopeState(state.scope));
    }
  }

  function pickScope(scope) {
    if (!chooseScope(scope) || !stylesheets.isPseudoElement(state.scope) || ruleEdits.isAnySelectionFrameLocked()) return;
    var missing = missingPseudo(changeLedger.activeSelection(), editScopeLabel());
    if (!missing.length) return;
    if (state.editTarget || state.selection.length === 1) styleEdits.applyInlineStyleEdit('content', '""');
    else styleEdits.applyMultiStyleEdit(missing, 'content', missing.map(function() { return '""'; }));
    inspectPanel.populatePanelContent(state.panel, state.selectedElement);
  }

  function createScopeBar() {
    var bar = document.createElement('div');
    bar.style.cssText = [
      'display: flex', 'align-items: center', 'gap: 8px', 'flex-wrap: wrap',
      'padding: 6px 12px', 'border-bottom: 1px solid ' + TOKENS.colors.border,
      'font-size: 12px', 'color: ' + TOKENS.colors.textMuted, 'flex-shrink: 0'
    ].join(';');
    bar.appendChild(ruleTarget.createScopePicker());
    var widthBtn = document.createElement('button');
    widthBtn.type = 'button';
    widthBtn.setAttribute('data-show-at-width', '1');
    widthBtn.textContent = 'Show at this width';
    var showWidthBtnNow = editScopeLabel().indexOf('@media ') === 0;
    widthBtn.style.cssText = [
      'font-size: 11px', 'padding: 2px 8px', 'border-radius: ' + TOKENS.radius.sm,
      'border: 1px solid ' + TOKENS.colors.border, 'background: ' + TOKENS.colors.surface,
      'color: ' + TOKENS.colors.primary, 'cursor: pointer',
      'display: ' + (showWidthBtnNow ? 'inline-block' : 'none')
    ].join(';');
    widthBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      frameOwner.showAtThisWidth();
    });
    bar.appendChild(widthBtn);
    var note = document.createElement('span');
    note.id = '__devtool-style-scope-note';
    note.style.cssText = 'flex-basis: 100%; font-size: 11px';
    bar.appendChild(note);
    return bar;
  }

  function isWidthScopeInactive() {
    if (state.scope === 'base' || isSelectorScope(state.scope)) return false;
    var label = editScopeLabel();
    if (label.indexOf('@container ') === 0) return !containerMatches(state.selectedElement, label);
    if (label.indexOf('@media ') !== 0) return false;
    var cond = scopeCondition(label).slice(7).trim();
    if (typeof window.matchMedia === 'function') {
      try { return !window.matchMedia(cond).matches; } catch (e) { return true; }
    }
    return true;
  }

  function getScopedValue(element, label, property) {
    if (!element) return '';
    var oid = element.getAttribute(SCOPE_OID_ATTR);
    if (!oid || !scopedRules[oid] || !scopedRules[oid][label]) return '';
    return scopedRules[oid][label][property] || '';
  }

  return {
    SCOPE_OID_ATTR: SCOPE_OID_ATTR,
    FORCE_STATE_ATTR: FORCE_STATE_ATTR,
    scopedRules: scopedRules,
    scopeParts: scopeParts,
    isBoxToken: isBoxToken,
    isSelectorScope: isSelectorScope,
    scopeState: scopeState,
    scopeCondition: scopeCondition,
    joinScope: joinScope,
    scopeKey: scopeKey,
    editScopeLabel: editScopeLabel,
    scopedOid: scopedOid,
    flushScoped: flushScoped,
    setScopedValue: setScopedValue,
    forceToken: forceToken,
    applyForcedState: applyForcedState,
    pageStateCss: pageStateCss,
    setScope: setScope,
    updateScopeNote: updateScopeNote,
    containerMatches: containerMatches,
    scopeAvailable: scopeAvailable,
    scopeOptions: scopeOptions,
    pickScope: pickScope,
    createScopeBar: createScopeBar,
    isWidthScopeInactive: isWidthScopeInactive,
    getScopedValue: getScopedValue
  };
});
