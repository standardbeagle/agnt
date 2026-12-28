// CSS variables and design tokens: finding, listing, editing and resetting them.
window.__devtool_style_editor_part('css-variables', [
  'theme', 'state', 'color-values', 'stylesheets', 'kit', 'change-ledger', 'page-selection',
  'edit-scope', 'rule-target', 'rule-edits', 'rule-edit-checks', 'rule-edit-panel', 'style-edits',
  'requests', 'frame-owner-edits', 'frame-owner', 'frame-client', 'inspect-panel'
], function(
  theme, state, colorValues, stylesheets, kit, changeLedger, pageSelection, editScope, ruleTarget,
  ruleEdits, ruleEditChecks, ruleEditPanel, styleEdits, requests, frameOwnerEdits, frameOwner,
  frameClient, inspectPanel
) {
  'use strict';

  var TOKENS = theme.TOKENS;

  // Generate a short scope label for an element (used in CSS variable display)
  function scopeLabel(element) {
    if (!element || element === document.documentElement) return ':root';
    if (element === document.body) return 'body';
    return kit.getUtils().generateSelector(element) || element.tagName.toLowerCase();
  }

  // Discover all CSS custom properties (--*) in scope for the given element.
  // Returns array of {name, value, scopeElement, scopeSelector} sorted by
  // closest scope first, alphabetical within each scope.
  function discoverCSSVariables(element) {
    if (!element) return [];

    // Map: variable name -> {name, value, scopeElement, scopeSelector, depth}
    // depth 0 = the element itself, 1 = parent, etc.  Closest scope wins.
    var found = {};

    // Build ancestor chain from element up to documentElement
    var ancestors = [];
    var node = element;
    while (node && node.nodeType === Node.ELEMENT_NODE) {
      ancestors.push(node);
      node = node.parentElement;
    }

    // 1. Computed values are fallbacks. Even :root is closer than a
    // computed value without a readable definition.
    var computed = getComputedStyle(element);
    for (var i = 0; i < computed.length; i++) {
      var prop = computed[i];
      if (prop.indexOf('--') === 0) {
        found[prop] = {
          name: prop,
          value: computed.getPropertyValue(prop).trim(),
          scopeElement: document.documentElement,
          scopeSelector: ':root',
          depth: ancestors.length
        };
      }
    }

    // 2. Walk ancestors — check element.style for inline custom properties
    for (var ai = 0; ai < ancestors.length; ai++) {
      var anc = ancestors[ai];
      var style = anc.style;
      for (var si = 0; si < style.length; si++) {
        var sp = style[si];
        if (sp.indexOf('--') === 0) {
          var existing = found[sp];
          if (!existing || ai < existing.depth) {
            var inlineSelector = scopeLabel(anc);
            found[sp] = {
              name: sp,
              value: style.getPropertyValue(sp).trim(),
              scopeElement: anc,
              scopeSelector: inlineSelector,
              definition: { selector: inlineSelector, sheet: 'inline style' },
              depth: ai
            };
          }
        }
      }
    }

    // 3. Scan document.styleSheets — find rules matching element or ancestors
    for (var shi = 0; shi < document.styleSheets.length; shi++) {
      var sheet = document.styleSheets[shi];
      var rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (e) {
        // Cross-origin stylesheet — skip silently
        continue;
      }
      if (!rules) continue;
      scanRules(rules, ancestors, found);
    }

    // Convert map to array, drop depth field
    var result = [];
    var names = Object.keys(found);
    for (var ri = 0; ri < names.length; ri++) {
      var entry = found[names[ri]];
      result.push({
        name: entry.name,
        value: entry.value,
        scopeElement: entry.scopeElement,
        scopeSelector: entry.scopeSelector,
        definition: entry.definition,
        depth: entry.depth
      });
      if (entry.styleSheet) Object.defineProperty(result[result.length - 1], '_sheet', { value: entry.styleSheet });
    }

    // Sort: closest scope first (lowest depth), alphabetical within same depth
    result.sort(function(a, b) {
      if (a.depth !== b.depth) return a.depth - b.depth;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });

    // Strip internal depth field from output
    for (var di = 0; di < result.length; di++) {
      delete result[di].depth;
    }

    return result;
  }

  // Scan CSS rules (including nested @media/@supports) for custom properties
  // on elements in the ancestor chain.
  function scanRules(rules, ancestors, found) {
    for (var ri = 0; ri < rules.length; ri++) {
      var rule = rules[ri];

      // Handle nested rules (@media, @supports, @layer, CSS nesting). With
      // CSS nesting every style rule has a cssRules list (usually empty), so
      // a style rule is scanned itself as well as its nested rules.
      if (rule.cssRules && rule.cssRules.length) {
        scanRules(rule.cssRules, ancestors, found);
      }

      // Only process style rules with selectors
      if (rule.type !== CSSRule.STYLE_RULE) continue;

      var ruleStyle = rule.style;
      if (!ruleStyle) continue;

      // Check if this rule has any custom properties at all (fast bail)
      var hasCustom = false;
      for (var pi = 0; pi < ruleStyle.length; pi++) {
        if (ruleStyle[pi].indexOf('--') === 0) {
          hasCustom = true;
          break;
        }
      }
      if (!hasCustom) continue;

      // Find which ancestor (if any) matches this rule's selector
      var matchedAncestorIndex = -1;
      for (var ai = 0; ai < ancestors.length; ai++) {
        try {
          if (ancestors[ai].matches(rule.selectorText)) {
            matchedAncestorIndex = ai;
            break;
          }
        } catch (e) {
          // Invalid selector — skip
          break;
        }
      }
      if (matchedAncestorIndex < 0) continue;

      var matchedEl = ancestors[matchedAncestorIndex];

      // Extract custom properties from this rule
      for (var ci = 0; ci < ruleStyle.length; ci++) {
        var cp = ruleStyle[ci];
        if (cp.indexOf('--') !== 0) continue;

        var existing = found[cp];
        if (!existing || matchedAncestorIndex < existing.depth) {
          found[cp] = {
            name: cp,
            value: ruleStyle.getPropertyValue(cp).trim(),
            scopeElement: matchedEl,
            scopeSelector: scopeLabel(matchedEl),
            definition: { selector: rule.selectorText, sheet: stylesheets.sheetLabel(rule.parentStyleSheet, rule) },
            styleSheet: rule.parentStyleSheet,
            depth: matchedAncestorIndex
          };
        }
      }
    }
  }

  // Build a reverse map: varName -> [propertyName, ...] showing which CSS
  // properties on the element reference each variable via var(--name).
  // Scans CSS rules matching the element and inline styles for var() usage.
  function buildVariableUsageMap(element, variables) {
    if (!element || !variables || variables.length === 0) return {};

    var usage = {};
    for (var vi = 0; vi < variables.length; vi++) {
      usage[variables[vi].name] = [];
    }

    var varNames = Object.keys(usage);
    if (varNames.length === 0) return usage;

    // Check if a CSS value string references any known variable
    function scanValue(value, property) {
      if (!value || value.indexOf('var(') < 0) return;
      for (var ni = 0; ni < varNames.length; ni++) {
        var name = varNames[ni];
        // Match var(--name) or var(--name, fallback)
        if (value.indexOf('var(' + name + ')') >= 0 ||
            value.indexOf('var(' + name + ',') >= 0) {
          // Avoid duplicates
          var list = usage[name];
          var dup = false;
          for (var di = 0; di < list.length; di++) {
            if (list[di] === property) { dup = true; break; }
          }
          if (!dup) list.push(property);
        }
      }
    }

    // 1. Scan element's inline style
    var style = element.style;
    for (var si = 0; si < style.length; si++) {
      var prop = style[si];
      if (prop.indexOf('--') === 0) continue;
      scanValue(style.getPropertyValue(prop), prop);
    }

    // 2. Scan matching CSS rules from stylesheets
    function scanRulesForUsage(rules) {
      for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        if (rule.cssRules && rule.cssRules.length) {
          scanRulesForUsage(rule.cssRules);
        }
        if (rule.type !== CSSRule.STYLE_RULE) continue;
        var rs = rule.style;
        if (!rs) continue;

        // Check if this rule matches the element
        try {
          if (!element.matches(rule.selectorText)) continue;
        } catch (e) {
          continue;
        }

        for (var pi = 0; pi < rs.length; pi++) {
          var rp = rs[pi];
          if (rp.indexOf('--') === 0) continue;
          scanValue(rs.getPropertyValue(rp), rp);
        }
      }
    }

    for (var shi = 0; shi < document.styleSheets.length; shi++) {
      var sheet = document.styleSheets[shi];
      var cssRules;
      try {
        cssRules = sheet.cssRules || sheet.rules;
      } catch (e) {
        continue;
      }
      if (cssRules) scanRulesForUsage(cssRules);
    }

    return usage;
  }

  function normalizeTokenValue(v) {
    v = String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
    var m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
    if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
    m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+(1|1\.0+|100%))?\s*\)$/.exec(v);
    if (m) {
      var hex = '#';
      for (var i = 1; i <= 3; i++) {
        var n = parseInt(m[i], 10);
        hex += (n < 16 ? '0' : '') + n.toString(16);
      }
      return hex;
    }
    return v;
  }

  // tokensFor lists the tokens in scope on the selected element that fit a
  // property: colour tokens for colour properties; for lengths, the tokens
  // whose names suit the property (TOKEN_HINTS).
  function tokensFor(property, board) {
    var el = board ? board.selectedElement() : state.selectedElement;
    if (!el) return [];
    var vars = [];
    if (board) {
      for (var name in board.tokens) {
        if (board.tokens[name]) vars.push({ name: name, value: board.tokens[name] });
      }
    } else {
      try { vars = discoverCSSVariables(el); } catch (e) { vars = []; }
    }
    var isColorProp = /colou?r$|^fill$|^stroke$/.test(property);
    var hint = null;
    for (var h = 0; h < TOKEN_HINTS.length; h++) {
      if (TOKEN_HINTS[h][0].test(property)) { hint = TOKEN_HINTS[h][1]; break; }
    }
    if (!isColorProp && !hint) return [];
    var out = [];
    for (var i = 0; i < vars.length; i++) {
      var v = vars[i];
      if (isColorProp ? !colorValues.looksLikeColor(v.value) : (colorValues.looksLikeColor(v.value) || !hint.test(v.name))) continue;
      out.push(v);
    }
    return out;
  }

  // tokenSelect: a compact menu of fitting tokens for a row; choosing one
  // applies var(--token). Null when the page has none that fit.
  function tokenSelect(property, onPick, board) {
    var toks = tokensFor(property, board);
    if (!toks.length) return null;
    var sel = document.createElement('select');
    sel.title = 'Use a design token';
    sel.setAttribute('aria-label', 'Design token for ' + property);
    sel.setAttribute('data-row-aux', '1');
    sel.dataset.tokenFor = property;
    sel.style.cssText = 'max-width: 58px; font-size: 11px; padding: 0 2px; border: 1px solid ' + TOKENS.colors.border +
      '; border-radius: ' + TOKENS.radius.sm + '; background: ' + TOKENS.colors.surface + '; color: ' + TOKENS.colors.text + '; flex-shrink: 0; cursor: pointer';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = 'token';
    sel.appendChild(first);
    for (var i = 0; i < toks.length; i++) {
      var o = document.createElement('option');
      o.value = 'var(' + toks[i].name + ')';
      o.textContent = toks[i].name + '  ' + toks[i].value;
      sel.appendChild(o);
    }
    sel.addEventListener('change', function() {
      if (sel.value) onPick(sel.value);
      sel.value = '';
    });
    return sel;
  }

  // Name hints per property family: a 16px padding should match
  // --space-4, not --font-base, when both are 16px.
  var TOKEN_HINTS = [
    [/^(color|background-color|border(-\w+)?-color|outline-color|fill|stroke)$/, /colou?r|ink|brand|bg|surface|text|accent|primary|secondary|neutral|gray|grey|line/],
    [/^(padding|margin|gap|row-gap|column-gap|inset|top|right|bottom|left)/, /space|spacing|gap|gutter|pad|margin|inset|size/],
    [/^(font-size)$/, /font|text|fs|type|size/],
    [/^(line-height)$/, /line|leading|lh/],
    [/^(border(-\w+)*-radius)$/, /radius|round|corner/],
    [/^(width|height|min-|max-)/, /size|width|height|media|w-|h-|container|screen/]
  ];

  function revertLabel(ch) {
    var action = window.__devtool_style_descriptions.revert(ch, ch.selector);
    return 'revert: ' + (ch.fixedNote || action.guidance || ch.property + ' on ' + ch.selector + ' → ' + action.current) +
      (ch.scope && ch.scope !== 'inline' ? ' · ' + ch.scope : '');
  }

  // tokenFor names the design token (CSS custom property in scope on the
  // element) whose value equals `value` and fits the property: a colour
  // property only takes a colour token, and a name that suits the property
  // (--space-4 for padding) wins over one that only shares the value.
  // Ties carry each name and its evidence, never an arbitrary winner.
  function tokenFor(element, value, property, scope, originalSource) {
    if (!element || !value || /var\(/.test(value)) return '';
    var want = normalizeTokenValue(value);
    if (!want) return '';
    var vars = [];
    try { vars = discoverCSSVariables(element); } catch (e) { vars = []; }
    var isColorProp = property ? /colou?r$|^fill$|^stroke$/.test(property) : colorValues.looksLikeColor(value);
    var hint = null;
    for (var h = 0; property && h < TOKEN_HINTS.length; h++) {
      if (TOKEN_HINTS[h][0].test(property)) { hint = TOKEN_HINTS[h][1]; break; }
    }
    var computed = getComputedStyle(element);
    var candidates = vars.filter(function(v) {
      if (normalizeTokenValue(v.value) !== want || isColorProp !== colorValues.looksLikeColor(v.value)) return false;
      var resolved = computed.getPropertyValue(v.name).trim();
      return !resolved || normalizeTokenValue(resolved) === want;
    });
    if (!candidates.length) return '';
    var source = originalSource || stylesheets.authoredSourceFor(element, property, scope === 'inline' ? '' : scope);
    var uses = Object.create(null);
    function record(value, where) {
      var ref = /^var\(\s*(--[\w-]+)\s*(?:,|\))/.exec(value || '');
      if (!ref) return;
      var usage = uses[ref[1]] || (uses[ref[1]] = { siblings: 0 });
      if (where === 'sibling') usage.siblings++;
      else usage[where] = true;
    }
    record(source && source.value, 'here');
    if (candidates.length > 1 && (!scope || scope === 'inline')) {
      for (var parent = element.parentElement; parent; parent = parent.parentElement) {
        record(parent.style.getPropertyValue(property), 'ancestor');
      }
      var siblings = element.parentElement ? element.parentElement.children : [];
      for (var j = 0; j < siblings.length; j++) {
        if (siblings[j] !== element) record(siblings[j].style.getPropertyValue(property), 'sibling');
      }
    }
    var names = [], definitions = [], bestScore = -1;
    candidates.forEach(function(v) {
      var site = v.definition || {}, usage = uses[v.name] || {};
      var family = hint && hint.test(v.name);
      var spacing = /^(padding|margin|gap|row-gap|column-gap)/.test(property) &&
        /^--(space|spacing|gap|gutter|pad|padding|margin)(-|$)/.test(v.name);
      var sameSheet = v._sheet && source && source._rule && source._rule.parentStyleSheet === v._sheet;
      var score = usage.here ? 5 : usage.siblings || usage.ancestor ? 4 : sameSheet && family ? 3 :
        spacing ? 2 : family ? 1 : 0;
      if (score < bestScore) return;
      if (score > bestScore) { names = []; definitions = []; bestScore = score; }
      names.push(v.name);
      var definition = { value: v.value, selector: site.selector || 'definition unavailable', sheet: site.sheet || '' };
      var facts = [];
      if (usage.siblings) facts.push('used by ' + usage.siblings + (usage.siblings === 1 ? ' sibling' : ' siblings'));
      if (usage.ancestor) facts.push('used by an ancestor');
      if (sameSheet) facts.push('same stylesheet');
      if (facts.length) definition.evidence = facts.join(', ');
      definitions.push(definition);
    });
    if (!isColorProp && hint && bestScore === 0) return '';
    return names.length > 1 ? { names: names, definitions: definitions, count: names.length } : names[0] || '';
  }

  // Apply a CSS variable edit: sets the property on the scope element,
  // captures the original value on first edit, and updates the changes array.
  function applyVariableEdit(name, newValue, scopeElement, scopeSelector) {
    if (!state.applyingFrameOp && frameOwnerEdits.isElementLockedByFrame(scopeElement)) return;
    var key = name + '|' + scopeSelector;
    if (!state.undoing) {
      var now = Date.now();
      var top = state.history[state.history.length - 1];
      if (!(top && !top.attached && top.variable && top.element === scopeElement && top.property === name && now - top.at < 800)) {
        if (!state.redoing) state.redo = [];
        state.history.push({ element: scopeElement, property: name, variable: true, scopeSelector: scopeSelector,
          prevInline: scopeElement.style.getPropertyValue(name), at: now });
      } else {
        top.at = now;
      }
    }

    // Capture original on first edit
    if (!state.originalValues[key]) {
      state.originalValues[key] = {
        value: getComputedStyle(scopeElement).getPropertyValue(name).trim(),
        scopeElement: scopeElement,
        inline: scopeElement.style.getPropertyValue(name).trim(),
        source: stylesheets.authoredSource(scopeElement, name, scopeElement.style.getPropertyValue(name).trim())
      };
    }

    // Apply to DOM
    scopeElement.style.setProperty(name, newValue);

    // Update changes array: replace existing entry or add new
    var found = false;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === name && state.changes[i].scope === scopeSelector) {
        state.changes[i].current = newValue;
        found = true;
        break;
      }
    }
    if (!found) {
      state.changes.push({
        property: name,
        scope: scopeSelector,
        original: state.originalValues[key].value,
        current: newValue,
        source: state.originalValues[key].source
      });
    }

    inspectPanel.updateAttachButton();
  }

  // Reset a single CSS variable edit: removes the inline override and
  // removes the entry from the changes array.
  function resetVariableEdit(name, scopeSelector) {
    var key = name + '|' + scopeSelector;
    var orig = state.originalValues[key];
    if (orig) {
      orig.scopeElement.style.removeProperty(name);
      delete state.originalValues[key];
    }

    for (var i = state.changes.length - 1; i >= 0; i--) {
      if (state.changes[i].property === name && state.changes[i].scope === scopeSelector) {
        state.changes.splice(i, 1);
        break;
      }
    }

    inspectPanel.updateAttachButton();
  }

  // Reset all CSS variable and style edits across every ledger: removes all
  // unattached overrides and clears every ledger.
  function resetAllVariables() {
    if (state.frameClient && state.frameClient.active) {
      frameClient.sendFrameBarrier('reset');
      return;
    }
    var ledgersToReset = state.ledgers.length > 0 ? state.ledgers : [{
      element: state.selectedElement,
      changes: state.changes,
      originalValues: state.originalValues
    }];
    for (var li = 0; li < ledgersToReset.length; li++) {
      var ledger = ledgersToReset[li];
      changeLedger.resetRequests(ledger);
      var keys = Object.keys(ledger.originalValues || {});
      for (var i = 0; i < keys.length; i++) {
        var orig = ledger.originalValues[keys[i]];
        var parts = keys[i].split('|');
        var name = parts[0], scope = parts.slice(1).join('|');
        if (orig.resize && scope === 'inline') continue; // the base preview: below
        if (scope === 'inline' || scope.charAt(0) === '-' || scope === '') {
          if (orig.inline) orig.scopeElement.style.setProperty(name, orig.inline);
          else changeLedger.clearInlineProperty(orig.scopeElement, name);
          styleEdits.restoreGridDeclarations(orig.scopeElement, orig.gridDeclarations);
        } else if (editScope.isSelectorScope(scope) && name.indexOf('--') !== 0 || scope.indexOf('@media') === 0 || scope.indexOf('@container ') === 0) {
          // A state or breakpoint edit: drop it from the scoped preview rules.
          editScope.setScopedValue(orig.scopeElement, scope, name, '');
        } else {
          orig.scopeElement.style.removeProperty(name);
        }
      }
      ledger.originalValues = {};
      ledger.changes = [];
    }
    // Queued resizes and moves not yet attached go too: the base preview
    // returns to the rule from before the first of them (the scoped ones
    // left with their originals above). Nothing was sent, so nothing is
    // sent now. Attached ones are the AI's and stay, as attached style
    // edits do.
    try {
      var tr = window.__devtool_transform;
      var earliestByEl = [];
      function recordEarliest(el, oid, prevRule, props) {
        if (!el) return;
        var found = null;
        for (var ei = 0; ei < earliestByEl.length; ei++) {
          if (earliestByEl[ei].el === el) { found = earliestByEl[ei]; break; }
        }
        if (!found) {
          found = { el: el, oid: oid, prevRule: prevRule, props: {} };
          earliestByEl.push(found);
        } else {
          found.oid = oid;
          found.prevRule = prevRule;
        }
        for (var pk in (props || {})) {
          if (Object.prototype.hasOwnProperty.call(props, pk)) found.props[pk] = props[pk];
        }
      }
      for (var ri = state.history.length - 1; ri >= 0; ri--) {
        var he = state.history[ri];
        if (!he.resize || !he.queued || he.attached) continue;
        if (he.multi && he.subs) {
          if (!he.scope || he.scope === 'inline') {
            for (var ms = 0; ms < he.subs.length; ms++) {
              recordEarliest(he.subs[ms].elementRef, he.subs[ms].oid, he.subs[ms].prevRule, he.subs[ms].props);
            }
          }
          state.history.splice(ri, 1);
          continue;
        }
        if (he.element !== state.selectedElement && !pageSelection.isInSelection(he.element)) continue;
        if (!he.scope || he.scope === 'inline') {
          recordEarliest(he.element, he.oid, he.prevRule, he.props);
        }
        state.history.splice(ri, 1);
      }
      if (tr && typeof tr.restorePreview === 'function') {
        for (var rj = 0; rj < earliestByEl.length; rj++) {
          var rec = earliestByEl[rj];
          tr.restorePreview(rec.el, rec.oid, rec.prevRule, rec.props);
        }
      }
      // Also strip unattached non-resize history entries for reset elements so
      // undo after Reset All does not revive cleared edits.
      for (var hi = state.history.length - 1; hi >= 0; hi--) {
        if (!state.history[hi].attached) state.history.splice(hi, 1);
      }
      state.redo = [];
      if (state.selectedElement) requests.notifyTransformMoved(state.selectedElement);
    } catch (e) { console.error('[StyleEditor] Reset All could not restore the resize preview', e); }
    changeLedger.syncPrimaryLedger();
    // Restore any unattached in-place rule edits (per-property, never cssText).
    for (var rei = state.ruleEdits.length - 1; rei >= 0; rei--) {
      var re = state.ruleEdits[rei];
      if (!re || re.attached) continue;
      if (!re.converted && stylesheets.isRuleInDocument(re.rule) && re.steps && re.steps.length > 0) {
        ruleEdits.restoreRuleProps(re.rule, re.steps[0].props, re.property);
      }
      ruleTarget.discardEmptyTargetRule(re.rule);
      state.ruleEdits.splice(rei, 1);
    }
    if (!ruleEdits.hasUnattachedRuleEdits()) ruleEditChecks.stopRuleEditRevalidation();
    if (editScope.scopeState(state.scope)) editScope.applyForcedState();
    ruleEditPanel.clearRuleLosingBanner();
    if (state.editTarget) state.editTarget.refused = null;
    state.narrowOnly = {};
    state.shadowModels = [];
    frameOwner.bumpAllFrameRevisions();
    inspectPanel.updateAttachButton();
    pageSelection.updateSelectionOutlines();
  }

  // Check whether a variable has been edited
  function isVariableEdited(name, scopeSelector) {
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === name && state.changes[i].scope === scopeSelector) {
        return true;
      }
    }
    return false;
  }

  // Render the CSS Variables section in the panel content area.
  // Returns the section element (or null if no variables found).
  function renderCSSVariablesSection(variables, usageMap) {
    if (!variables || variables.length === 0) return null;
    if (!usageMap) usageMap = {};

    var section = kit.createSection('CSS Variables', variables.length, 0);
    // Folded by default: the element's own Layout, Spacing and Typography
    // come first; the tokens are one click away (and every edit names the
    // token it matches).
    section.setExpanded(false);
    var rowControls = [];

    for (var i = 0; i < variables.length; i++) {
      (function(v) {
        var row = document.createElement('div');
        row.style.cssText = [
          'display: flex',
          'align-items: center',
          'gap: 6px',
          'padding: 3px 0',
          'font-size: 12px',
          'line-height: 1.4'
        ].join(';');

        // Blue dot indicator (hidden by default)
        var dot = document.createElement('span');
        dot.style.cssText = [
          'width: 6px',
          'height: 6px',
          'border-radius: 50%',
          'background: ' + TOKENS.colors.primary,
          'flex-shrink: 0',
          'display: none'
        ].join(';');
        row.appendChild(dot);

        // Variable name
        var nameEl = document.createElement('span');
        nameEl.style.cssText = [
          'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          'color: ' + TOKENS.colors.primary,
          'font-weight: 500',
          'white-space: nowrap',
          'flex-shrink: 0'
        ].join(';');
        nameEl.textContent = v.name;
        nameEl.title = v.name + ' (scope: ' + v.scopeSelector + ')';
        row.appendChild(nameEl);

        // Value container (holds display span or input)
        var valueContainer = document.createElement('span');
        valueContainer.style.cssText = [
          'flex: 1',
          'min-width: 0',
          'display: flex',
          'align-items: center'
        ].join(';');

        // Value display (clickable to edit)
        var valueEl = document.createElement('span');
        valueEl.style.cssText = [
          'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          'color: ' + TOKENS.colors.text,
          'cursor: text',
          'overflow: hidden',
          'text-overflow: ellipsis',
          'white-space: nowrap',
          'flex: 1',
          'min-width: 0',
          'padding: 1px 3px',
          'border-radius: 3px',
          'border: 1px solid transparent'
        ].join(';');
        valueEl.textContent = v.value;
        valueEl.title = 'Click to edit';
        valueContainer.appendChild(valueEl);

        row.appendChild(valueContainer);

        // Per-variable reset button (hidden by default)
        var resetBtn = document.createElement('button');
        resetBtn.style.cssText = [
          'background: none',
          'border: none',
          'color: ' + TOKENS.colors.textMuted,
          'cursor: pointer',
          'padding: 0 2px',
          'font-size: 14px',
          'line-height: 1',
          'flex-shrink: 0',
          'display: none',
          'opacity: 1'
        ].join(';');
        resetBtn.innerHTML = '&#x21ba;';
        resetBtn.title = 'Reset to original';
        row.appendChild(resetBtn);

        // Scope label
        var scopeEl = document.createElement('span');
        scopeEl.style.cssText = [
          'font-size: 11px',
          'color: ' + TOKENS.colors.textMuted,
          'white-space: nowrap',
          'flex-shrink: 0'
        ].join(';');
        scopeEl.textContent = v.scopeSelector;
        row.appendChild(scopeEl);

        // Update visual state of this row based on edit status
        function updateRowState() {
          var edited = isVariableEdited(v.name, v.scopeSelector);
          dot.style.display = edited ? 'inline-block' : 'none';
          resetBtn.style.display = edited ? 'inline-block' : 'none';
          // Update section changed badge
          var changedCount = 0;
          for (var ci = 0; ci < state.changes.length; ci++) {
            // Count all variable changes (scope starts with -- prefix check via property)
            if (state.changes[ci].property.indexOf('--') === 0) {
              changedCount++;
            }
          }
          section.updateChanged(changedCount);
        }

        // Enter edit mode: replace value display with an input
        function startEditing() {
          if (valueContainer.querySelector('input')) return;

          var input = document.createElement('input');
          input.type = 'text';
          input.value = getComputedStyle(v.scopeElement).getPropertyValue(v.name).trim();
          input.style.cssText = [
            'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            'font-size: 12px',
            'color: ' + TOKENS.colors.text,
            'background: ' + TOKENS.colors.surface,
            'border: 1px solid ' + TOKENS.colors.primary,
            'border-radius: 3px',
            'padding: 1px 3px',
            'outline: none',
            'width: 100%',
            'box-sizing: border-box'
          ].join(';');

          valueEl.style.display = 'none';
          valueContainer.appendChild(input);
          input.focus();
          input.select();

          function commitEdit() {
            var newValue = input.value.trim();
            var liveValue = getComputedStyle(v.scopeElement).getPropertyValue(v.name).trim();
            valueContainer.removeChild(input);
            valueEl.style.display = '';

            if (newValue && newValue !== liveValue) {
              applyVariableEdit(v.name, newValue, v.scopeElement, v.scopeSelector);
              valueEl.textContent = newValue;
            } else {
              // No change or empty: show current live value
              valueEl.textContent = liveValue;
            }
            updateRowState();
          }

          input.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              valueContainer.removeChild(input);
              valueEl.style.display = '';
            }
          });

          input.addEventListener('blur', function() {
            // Guard: input may already be removed by keydown handler
            if (input.parentNode) {
              commitEdit();
            }
          });
        }

        valueEl.addEventListener('click', startEditing);

        // Per-variable reset
        resetBtn.addEventListener('click', function(e) {
          e.stopPropagation();
          resetVariableEdit(v.name, v.scopeSelector);
          valueEl.textContent = getComputedStyle(v.scopeElement).getPropertyValue(v.name).trim();
          updateRowState();
        });

        // Store controls for Reset All refresh
        rowControls.push({ updateRowState: updateRowState, valueEl: valueEl, variable: v });

        section.contentEl.appendChild(row);

        // Usage hint: show which properties reference this variable
        var props = usageMap[v.name];
        if (props && props.length > 0) {
          var hint = document.createElement('div');
          hint.style.cssText = [
            'font-size: 11px',
            'color: ' + TOKENS.colors.textMuted,
            'padding: 0 0 2px 18px',
            'line-height: 1.3'
          ].join(';');
          hint.textContent = '\u2514 used in: ' + props.join(', ') +
            ' (' + props.length + (props.length === 1 ? ' usage' : ' usages') + ')';
          section.contentEl.appendChild(hint);
        }
      })(variables[i]);
    }

    // Expose a refresh method for Reset All to update all rows
    section.refreshRows = function() {
      for (var ri = 0; ri < rowControls.length; ri++) {
        var ctrl = rowControls[ri];
        ctrl.valueEl.textContent = getComputedStyle(ctrl.variable.scopeElement).getPropertyValue(ctrl.variable.name).trim();
        ctrl.updateRowState();
      }
    };

    return section;
  }

  return {
    discoverCSSVariables: discoverCSSVariables,
    buildVariableUsageMap: buildVariableUsageMap,
    tokenSelect: tokenSelect,
    revertLabel: revertLabel,
    tokenFor: tokenFor,
    applyVariableEdit: applyVariableEdit,
    resetAllVariables: resetAllVariables,
    renderCSSVariablesSection: renderCSSVariablesSection
  };
});
