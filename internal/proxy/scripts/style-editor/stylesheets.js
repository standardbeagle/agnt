// Where a value comes from: the authored declaration an edit replaces, the rules
// that match an element and which of them wins. The AI writes the change into the
// source, so it gets the rule and stylesheet to edit, not only a computed value.
window.__devtool_style_editor_part('stylesheets', [
  'state', 'css-syntax', 'edit-scope', 'rule-target', 'rule-edits'
], function(
  state, cssSyntax, editScope, ruleTarget, ruleEdits
) {
  'use strict';

  var SHORTHAND_LONGHANDS = cssSyntax.SHORTHAND_LONGHANDS;

  var cssomScratchEl = null;

  // normaliseCssValue sets value on a detached scratch element's style and
  // reads it back so CSSOM-equivalent values (#fff vs rgb(255, 255, 255),
  // 0 vs 0px) compare equal.
  function normaliseCssValue(property, value) {
    var raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw || !property || property.indexOf('--') === 0) return raw;
    if (!cssomScratchEl) cssomScratchEl = document.createElement('div');
    try {
      cssomScratchEl.style.cssText = '';
      cssomScratchEl.style.setProperty(property, raw);
      var norm = cssomScratchEl.style.getPropertyValue(property).trim();
      if (norm) return norm;
    } catch (e) { /* fall through */ }
    return raw;
  }

  // Scan document stylesheets for properties with !important on the selected element.
  // Returns a Set-like object (plain object with property names as keys) for fast lookup.
  function scanImportantProperties(element) {
    var result = {};
    if (!element) return result;

    for (var shi = 0; shi < document.styleSheets.length; shi++) {
      var sheet = document.styleSheets[shi];
      var rules;
      try {
        rules = sheet.cssRules || sheet.rules;
      } catch (e) {
        continue;
      }
      if (!rules) continue;
      scanRulesForImportant(rules, element, result);
    }
    return result;
  }

  // Recursively scan CSS rules for !important declarations matching the element.
  function scanRulesForImportant(rules, element, result) {
    for (var ri = 0; ri < rules.length; ri++) {
      var rule = rules[ri];
      if (rule.cssRules && rule.cssRules.length) {
        scanRulesForImportant(rule.cssRules, element, result);
      }
      if (rule.type !== CSSRule.STYLE_RULE) continue;
      var ruleStyle = rule.style;
      if (!ruleStyle) continue;

      var matches = false;
      try {
        matches = element.matches(rule.selectorText);
      } catch (e) {
        continue;
      }
      if (!matches) continue;

      for (var pi = 0; pi < ruleStyle.length; pi++) {
        var prop = ruleStyle[pi];
        if (ruleStyle.getPropertyPriority(prop) === 'important') {
          result[prop] = true;
        }
      }
    }
  }

  // isAgntSheet: agnt's own stylesheets (its injected <style>/<link> and the
  // override store's preview rules) are never the source of a page value.
  function isAgntSheet(sheet) {
    var node = sheet && sheet.ownerNode;
    var id = node && node.id ? String(node.id) : '';
    return id.indexOf('__devtool') === 0 || id.indexOf('__agnt') === 0 ||
      !!(node && node.hasAttribute && (node.hasAttribute('data-devtool') || node.hasAttribute('data-agnt')));
  }

  function sheetLabel(sheet, rule) {
    var label;
    if (sheet.href) {
      try {
        var u = new URL(sheet.href, document.baseURI);
        label = u.origin === location.origin ? u.pathname : u.href;
      } catch (e) {
        label = sheet.href;
      }
    } else {
      // A torn-down window (a late frame after the page unloads) has no document.
      if (typeof document === 'undefined' || !document) return 'an unidentified stylesheet';
      var blocks = Array.prototype.filter.call(document.querySelectorAll('style'), function(node) {
        return node.sheet && !isAgntSheet({ ownerNode: node });
      });
      var position = blocks.map(function(node) { return node.sheet; }).indexOf(sheet) + 1;
      if (!position) return 'an unidentified stylesheet';
      var suffix = position % 100 >= 11 && position % 100 <= 13 ? 'th' :
        (['th', 'st', 'nd', 'rd'][position % 10] || 'th');
      label = blocks.length === 1 ? 'a <style> block in the page' :
        'the ' + position + suffix + ' <style> block in the page (of ' + blocks.length + ')';
    }
    if (!rule || !rule.selectorText) return label;
    var same = [];
    function collect(list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].selectorText === rule.selectorText) same.push(list[i]);
        if (list[i].cssRules) collect(list[i].cssRules);
      }
    }
    collect(sheet.cssRules);
    if (same.length > 1 && same.indexOf(rule) >= 0) {
      label += ' (occurrence ' + (same.indexOf(rule) + 1) + ' of ' + rule.selectorText +
        (sheet.href ? ' in that sheet)' : ' in that block)');
    }
    return label;
  }

  function authoredSource(element, property, inlineBefore, stateScope) {
    if (inlineBefore && (!stateScope || stateScope === 'inline')) {
      return { selector: 'the element\'s style attribute', sheet: '', media: '', value: inlineBefore, important: false };
    }
    if (stateScope && stateScope !== 'inline') {
      var scoped = findAuthored(element, property, stateScope);
      if (scoped && scoped.selector) return scoped;
      if (isPseudoElement(stateScope)) return scoped || { selector: '', none: true };
      var base = findAuthored(element, property, '');
      if (base && base.selector) base.base = true;
      return base || scoped || { selector: '', none: true };
    }
    return findAuthored(element, property, '') || { selector: '', none: true };
  }

  // resolveNested turns a nested selector into the one it means: "&"
  // stands for the parent, and a selector without "&" is a descendant of
  // it (CSS Nesting). A parent list becomes :is(...).
  function resolveNested(written, parentSel) {
    var parent = cssSyntax.splitSelectorList(parentSel).length > 1 ? ':is(' + parentSel + ')' : parentSel;
    return cssSyntax.splitSelectorList(written).map(function(part) {
      part = part.trim();
      if (part.indexOf('&') >= 0) return part.split('&').join(parent);
      return parent + ' ' + part;
    }).join(', ');
  }

  // Authored values and rule actions use the same resolved selector and cascade.
  function findAuthored(element, property, scope) {
    var match = findWinningRuleForElement(element, property, scope, true);
    // Even a readable match may lose to a declaration we cannot inspect.
    if (match.unreadable) return { selector: '', unreadable: match.unreadable, unreadableHrefs: match.unreadableHrefs };
    if (!match.rule) return null;
    var src = ruleEdits.buildRuleSourceSnapshot(match, property, match.value, match.priority);
    // Keep CSSOM identity local (source mapping reads it). Never serialized.
    Object.defineProperty(src, '_rule', { value: match.rule });
    var count = ruleTarget.queryPageElements(match.resolvedSelector).length;
    if (count > 1) src.shared = count - 1;
    return src;
  }

  function isPseudoElement(scope) {
    return !!pseudoBox(scope);
  }

  function pseudoBox(scope) {
    var part = editScope.scopeState(scope);
    var index = part.indexOf('::');
    return index < 0 ? '' : part.slice(index);
  }

  function rowStyle(el, scope) {
    if (scope === undefined) scope = state.scope;
    return isPseudoElement(scope) ? getComputedStyle(el, pseudoBox(scope)) : getComputedStyle(el);
  }

  function ruleScope() {
    var label = editScope.editScopeLabel();
    return label === 'inline' ? '' : label;
  }

  // Strip only a direct state on the subject compound. An ancestor state,
  // :not(:hover), or another interactive state cannot stand in for it.
  function selectorForScope(part, scope, mode) {
    var required = editScope.scopeParts(editScope.scopeState(scope));
    var depth = 0, quote = '', start = 0, out = '', found = '';
    for (var i = 0; i < part.length; i++) {
      var c = part.charAt(i);
      if (c === '\\') { out += part.slice(i, i + 2); i++; continue; }
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (!depth && /[\s>+~]/.test(c)) {
        if (found) return '';
        start = i + 1;
      } else if (c === ':') {
        var m = /^:(:before|:after|hover|focus-visible|focus-within|focus|active|checked|disabled|visited)(?![\w-])/i.exec(part.slice(i));
        if (m) {
          var token = m[0].toLowerCase(), index = required.indexOf(token);
          if (depth || (index < 0 && mode !== 'discover')) return '';
          if (token.indexOf('::') === 0 && i + token.length !== part.length) return '';
          if (index >= 0) required.splice(index, 1);
          found += token;
          if (i === start) out += '*';
          i += m[0].length - 1;
          continue;
        }
      }
      out += c;
    }
    // Preview includes declarations for subsets of the forced states.
    // Source ownership always requires the entire subject compound.
    if (mode === 'discover') return !found || editScope.isSelectorScope(found) ? out : '';
    if (mode === 'preview') return found && !required.some(editScope.isBoxToken) ? out : '';
    return required.length ? '' : out;
  }

  function scopeSelectorForRule(ctx, scope) {
    return cssSyntax.splitSelectorList(ctx.resolvedSelector).map(function(part) {
      return selectorForScope(part.trim(), scope);
    }).filter(Boolean).join(', ');
  }

  function ruleInScope(ctx, scope) {
    var target = scope.charAt(0) === '@' ? cssSyntax.normalizeCondition(editScope.scopeCondition(scope)) : '';
    var matched = !target;
    for (var i = 0; i < ctx.conditions.length; i++) {
      var cond = ctx.conditions[i];
      if (cond.kind === 'layer' || (cond.kind === 'supports' && cond.active)) continue;
      if (matched || cond.label !== target) return false;
      matched = true;
    }
    return matched;
  }

  function sourceText(element) {
    return element.textContent || '';
  }

  // elementContext: what a coding assistant greps for to find the element.
  function elementContext(element) {
    if (!element || !element.tagName) return null;
    var text = sourceText(element).replace(/\s+/g, ' ').trim();
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id || '',
      classes: Array.prototype.slice.call(element.classList || []),
      text: text.length > 80 ? text.slice(0, 77) + '...' : text
    };
  }

  // agntWritten remembers, per element and property, the inline value the
  // page had before agnt first wrote one, and the authored rule it replaced.
  // After Attach the preview stays in element.style; a second edit must not
  // mistake that preview for the page's own style attribute.
  var agntWritten = typeof WeakMap === 'function' ? new WeakMap() : null;

  function writtenRecord(element, property) {
    if (!agntWritten || !element) return null;
    var m = agntWritten.get(element);
    return m && m[property] ? m[property] : null;
  }

  function rememberWritten(element, property, origInline, source) {
    if (!agntWritten || !element) return;
    var m = agntWritten.get(element);
    if (!m) { m = {}; agntWritten.set(element, m); }
    if (!m[property]) m[property] = { origInline: origInline || '', source: source };
  }

  // authoredSourceFor: authoredSource for the element as the page wrote it,
  // seeing through inline values agnt itself set.
  function authoredSourceFor(element, property, stateScope) {
    var rec = writtenRecord(element, property);
    if (rec && !stateScope) return rec.source;
    var inline = element && element.style ? element.style.getPropertyValue(property).trim() : '';
    return authoredSource(element, property, rec ? rec.origInline : inline, stateScope);
  }

  var STATE_PSEUDO_RE = /:(hover|focus|focus-visible|focus-within|active|checked|disabled|visited)\b/;
  var cssomScratchSheetRule = null;

  function getCssomScratchSheetStyle() {
    if (cssomScratchSheetRule && cssomScratchSheetRule.style) return cssomScratchSheetRule.style;
    try {
      if (typeof window.CSSStyleSheet === 'function') {
        var s = new window.CSSStyleSheet();
        if (typeof s.insertRule === 'function') {
          s.insertRule('a {}', 0);
          if (s.cssRules && s.cssRules[0] && s.cssRules[0].style) {
            cssomScratchSheetRule = s.cssRules[0];
            return cssomScratchSheetRule.style;
          }
        }
      }
    } catch (e) { /* fall through to detached document style sheet */ }
    try {
      if (document.implementation && typeof document.implementation.createHTMLDocument === 'function') {
        var doc = document.implementation.createHTMLDocument('');
        var st = doc.createElement('style');
        st.textContent = 'a {}';
        if (doc.head) doc.head.appendChild(st);
        if (st.sheet && st.sheet.cssRules && st.sheet.cssRules[0] && st.sheet.cssRules[0].style) {
          cssomScratchSheetRule = st.sheet.cssRules[0];
          return cssomScratchSheetRule.style;
        }
      }
    } catch (e2) { /* fall through */ }
    if (!cssomScratchEl) cssomScratchEl = document.createElement('div');
    return cssomScratchEl.style;
  }

  // normaliseCssValueViaSheet writes property: value onto a scratch declaration
  // in agnt's own detached CSSStyleSheet and reads it back so CSSOM-normalised
  // forms (#fff vs rgb(255, 255, 255), 0 vs 0px) compare equal.
  function normaliseCssValueViaSheet(property, value) {
    var raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw || !property || property.indexOf('--') === 0) return raw;
    var style = getCssomScratchSheetStyle();
    if (!style) return normaliseCssValue(property, raw);
    try {
      style.cssText = '';
      style.setProperty(property, raw);
      var norm = style.getPropertyValue(property);
      if (norm && norm.trim()) return norm.trim();
      var lhs = SHORTHAND_LONGHANDS[property];
      if (lhs && lhs.length) {
        var parts = [];
        for (var i = 0; i < lhs.length; i++) {
          parts.push(style.getPropertyValue(lhs[i]).trim());
        }
        var joined = parts.join('|');
        if (joined.replace(/\|/g, '')) return joined;
      }
    } catch (e) { /* fallback */ }
    return normaliseCssValue(property, raw);
  }

  function matchesSelectorSafe(el, selector) {
    if (!el || el.nodeType !== 1 || !selector) return false;
    var parts = cssSyntax.splitSelectorList(selector);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (!part) continue;
      try {
        if (el.matches(part)) return true;
      } catch (e) { /* unsupported selector */ }
    }
    return false;
  }

  function allPageStyleSheets() {
    var out = [];
    var sheets = document.styleSheets || [];
    for (var i = 0; i < sheets.length; i++) {
      var sh = sheets[i];
      if (!sh || (isAgntSheet(sh) && !ruleTarget.isTargetSheet(sh))) continue;
      if (out.indexOf(sh) === -1) out.push(sh);
    }
    var adopted = document.adoptedStyleSheets;
    if (adopted && adopted.length) {
      for (var j = 0; j < adopted.length; j++) {
        var ash = adopted[j];
        if (!ash || isAgntSheet(ash)) continue;
        if (out.indexOf(ash) === -1) out.push(ash);
      }
    }
    return out;
  }

  function fingerprintSheet(sheet) {
    if (!sheet) return '';
    if (sheet.href) return 'href:' + sheet.href;
    var node = sheet.ownerNode;
    if (node) {
      var tag = node.tagName ? node.tagName.toLowerCase() : 'style';
      var id = node.id ? ('#' + node.id) : '';
      var sheets = allPageStyleSheets();
      var idx = sheets.indexOf(sheet);
      return tag + id + '@' + idx;
    }
    var all = allPageStyleSheets();
    return 'adopted@' + all.indexOf(sheet);
  }

  function conditionRuleInfo(r) {
    if (!r || !r.cssRules) return null;
    if (r.selectorText) return null;
    var ctorName = r.constructor && r.constructor.name ? String(r.constructor.name) : '';
    var cssTxt = '';
    try { cssTxt = typeof r.cssText === 'string' ? r.cssText : ''; } catch (e) { cssTxt = ''; }
    if (r.media || /MediaRule/i.test(ctorName)) {
      var mCond = r.conditionText || (r.media && r.media.mediaText) || '';
      var mActive = true;
      if (mCond && typeof window.matchMedia === 'function') {
        try { mActive = !!window.matchMedia(mCond).matches; } catch (e2) { mActive = true; }
      }
      return { kind: 'media', label: '@media ' + cssSyntax.normalizeCondition(mCond), active: mActive, isContainer: false };
    }
    if (/ContainerRule/i.test(ctorName) || /^@container\b/i.test(cssTxt)) {
      var name = r.containerName || '';
      var query = cssSyntax.normalizeCondition(r.containerQuery || r.conditionText || cssTxt.split('{')[0].replace(/^@container\s+/i, ''));
      if (!name) {
        var named = /^(?!not\s)([\w-]+)\s+(.+)$/i.exec(query);
        if (named) { name = named[1]; query = named[2]; }
      } else if (query.indexOf(name + ' ') === 0) query = query.slice(name.length + 1);
      return { kind: 'container', name: name, key: 'cq:' + name + '|' + query,
        label: '@container ' + (name ? name + ' ' : '') + query, active: true, isContainer: true };
    }
    if (/SupportsRule/i.test(ctorName) || /^@supports\b/i.test(cssTxt)) {
      var sCond = r.conditionText || '';
      var sActive = false;
      if (sCond && window.CSS && typeof window.CSS.supports === 'function') {
        try { sActive = !!window.CSS.supports(sCond); } catch (e3) { sActive = false; }
      }
      return { kind: 'supports', label: '@supports ' + sCond, active: sActive, isContainer: false };
    }
    if (/LayerBlockRule/i.test(ctorName) || /^@layer\b/i.test(cssTxt) || (typeof r.name === 'string' && r.conditionText === undefined)) {
      var lName = typeof r.name === 'string' ? r.name : '';
      return { kind: 'layer', label: lName ? ('@layer ' + lName) : '@layer', active: true, isContainer: false };
    }
    if (r.conditionText !== undefined) {
      return { kind: 'other', label: String(r.conditionText || ''), active: true, isContainer: false };
    }
    return { kind: 'group', label: '', active: true, isContainer: false };
  }

  // walkReadableRules visits every CSSStyleRule in document.styleSheets and
  // document.adoptedStyleSheets (excluding agnt's own sheets), tracking
  // enclosing @media/@supports/@container/@layer conditions and CSS nesting.
  function walkReadableRules(visitor) {
    var sheets = allPageStyleSheets();
    var unreadable = 0, unreadableHrefs = [];
    function blocked(sheet) {
      unreadable++;
      if (sheet.href && unreadableHrefs.indexOf(sheet.href) < 0) unreadableHrefs.push(sheet.href);
    }
    var order = 0;

    // Layer order is set by first appearance, including ordering statements.
    var layerNames = [];
    function layerRank(parts, name) {
      var key = parts.filter(function(c) { return c.kind === 'layer'; })
        .map(function(c) { return c.rank; }).join('.') + ':' + name;
      if (layerNames.indexOf(key) < 0) layerNames.push(key);
      return layerNames.indexOf(key);
    }

    function visit(rules, sheet, condParts, active, inContainer, parentSel) {
      if (!rules) return;
      for (var i = 0; i < rules.length; i++) {
        var r = rules[i];
        if (!r) continue;
        if (r.type === 3 && r.styleSheet) {
          var imported, condition = r.media && r.media.mediaText;
          try { imported = r.styleSheet.cssRules; } catch (e) { blocked(r.styleSheet); continue; }
          // An @import with a media list acts like an @media around the sheet.
          var importActive = !condition || !window.matchMedia || window.matchMedia(condition).matches;
          visit(imported, r.styleSheet, condition ? condParts.concat([{ kind: 'media',
            label: '@media ' + cssSyntax.normalizeCondition(condition), active: importActive, isContainer: false }]) : condParts,
            active && importActive, inContainer, parentSel);
          continue;
        }
        order++;
        if (r.nameList) {
          Array.prototype.forEach.call(r.nameList, function(name) { layerRank(condParts, name); });
        }
        if (r.cssRules && !r.selectorText) {
          var ci = conditionRuleInfo(r);
          var nextCond = condParts;
          var nextActive = active;
          var nextContainer = inContainer;
          if (ci) {
            if (ci.kind === 'layer') ci.rank = layerRank(condParts, r.name || '#' + order);
            if (ci.label) nextCond = condParts.concat([ci]);
            if (!ci.active) nextActive = false;
            if (ci.isContainer) nextContainer = true;
          }
          visit(r.cssRules, sheet, nextCond, nextActive, nextContainer, parentSel);
          continue;
        }
        var written = r.selectorText || (parentSel && r.style ? '&' : '');
        if (!written || !r.style) continue;
        var resolved = parentSel ? resolveNested(written, parentSel) : written;
        if (r.selectorText && r.cssRules && r.cssRules.length) {
          visit(r.cssRules, sheet, condParts, active, inContainer, resolved);
        }
        visitor({
          rule: r,
          sheet: sheet,
          writtenSelector: written,
          resolvedSelector: resolved,
          parentSelector: parentSel,
          conditions: condParts,
          layers: condParts.filter(function(c) { return c.kind === 'layer'; }).map(function(c) { return c.rank; }),
          conditionText: condParts.map(function(c) { return c.label; }).join(' '),
          layer: condParts.filter(function(c) { return c.kind === 'layer'; }).map(function(c) { return c.label; }).join(' '),
          supports: condParts.filter(function(c) { return c.kind === 'supports'; }).map(function(c) { return c.label; }).join(' '),
          media: condParts.filter(function(c) { return !c.isContainer && c.kind !== 'layer' && c.kind !== 'supports'; }).map(function(c) { return c.label; }).join(' '),
          container: condParts.filter(function(c) { return c.isContainer; }).map(function(c) { return c.label; }).join(' '),
          conditionsActive: active,
          inContainer: inContainer,
          order: order
        });
      }
    }

    for (var si = 0; si < sheets.length; si++) {
      var sheet = sheets[si];
      if (sheet.disabled) continue;
      if (sheet.ownerNode && sheet.ownerNode.isConnected === false) continue;
      var rules = null;
      try { rules = sheet.cssRules; } catch (e) { blocked(sheet); continue; }
      if (rules) visit(rules, sheet, [], true, false, '');
    }
    return { unreadable: unreadable, unreadableHrefs: unreadableHrefs };
  }

  // isRuleInDocument verifies CSSRule identity by strict object reference (===)
  // across document.styleSheets and document.adoptedStyleSheets. Never matches
  // by selectorText or rule index.
  function isRuleInDocument(targetRule) {
    if (!targetRule) return null;
    var found = null;
    walkReadableRules(function(ctx) {
      if (!found && ctx.rule === targetRule) {
        found = ctx;
      }
    });
    return found;
  }

  function readRuleDeclForProp(rule, property) {
    if (!rule || !rule.style) return null;
    var shorthands = cssSyntax.shorthandsFor(property);
    var value = rule.style.getPropertyValue(property);
    var via = '';
    var prioProp = property;
    if (!value) {
      for (var sh = 0; sh < shorthands.length && !value; sh++) {
        value = rule.style.getPropertyValue(shorthands[sh]);
        if (value) { via = shorthands[sh]; prioProp = via; }
      }
    } else if (shorthands.length) {
      var cssTxt = typeof rule.style.cssText === 'string' ? rule.style.cssText : '';
      var explicitLonghand = cssTxt && new RegExp('(?:^|[;\\s])' + property.replace(/-/g, '\\-') + '\\s*:', 'i').test(cssTxt);
      if (!explicitLonghand) {
        for (var sh2 = 0; sh2 < shorthands.length; sh2++) {
          var shVal = rule.style.getPropertyValue(shorthands[sh2]);
          if (shVal) {
            via = shorthands[sh2];
            prioProp = via;
            value = shVal;
            break;
          }
        }
      }
    }
    if (!value) return null;
    return {
      value: value.trim(),
      via: via,
      priority: rule.style.getPropertyPriority(prioProp) || '',
      important: rule.style.getPropertyPriority(prioProp) === 'important'
    };
  }

  function declarationWins(candidate, previous) {
    if (!previous) return true;
    if (candidate.important !== previous.important) return candidate.important;
    if (!!candidate.inline !== !!previous.inline) return !!candidate.inline;
    var a = candidate.layers || [], b = previous.layers || [];
    for (var i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] === b[i]) continue;
      var later = i === a.length || (i < b.length && a[i] > b[i]);
      return candidate.important ? !later : later;
    }
    return (cssSyntax.compareSpecificity(candidate.spec, previous.spec) || (candidate.order - previous.order)) >= 0;
  }

  // findWinningRuleForElement finds the readable in-scope CSSRule object that
  // currently supplies `property` on `element` (seeing through agnt's own
  // inline previews). Returns { rule, sheet, ... } or { inline: true } or
  // { none: true, unreadable }.
  function findWinningRuleForElement(element, property, scope, authored, entries, widthVisitor) {
    if (!element || !property) return { none: true, unreadable: 0 };
    var rec = writtenRecord(element, property);
    var inlineVal = rec ? rec.origInline : (element.style ? element.style.getPropertyValue(property).trim() : '');
    if (!scope && !authored && inlineVal) {
      if (!entries) return { inline: true, value: inlineVal, unreadable: 0 };
      entries.push({ inline: true, selector: 'style attribute', value: inlineVal,
        important: element.style.getPropertyPriority(property) === 'important' });
    }
    var best = null;
    var walkInfo = walkReadableRules(function(ctx) {
      if (widthVisitor) {
        if (!ruleInScope(ctx, ctx.media || '')) return;
      } else if (authored && !scope) {
        if (ctx.supports || !ruleInScope(ctx, scope)) return;
      } else if (!ruleInScope(ctx, scope)) return;
      var decl = readRuleDeclForProp(ctx.rule, property);
      if (!decl) return;
      var parts = cssSyntax.splitSelectorList(ctx.resolvedSelector);
      var strongest = null;
      var writtenParts = ctx.parentSelector ? cssSyntax.splitSelectorList(ctx.writtenSelector) : parts;
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p].trim();
        var test = selectorForScope(part, scope);
        if (!test || !matchesSelectorSafe(element, test)) continue;
        var spec = cssSyntax.selectorSpecificity(part);
        var cand = {
          rule: ctx.rule,
          sheet: ctx.sheet,
          selector: ctx.parentSelector ? (writtenParts.length === parts.length ? writtenParts[p] : ctx.writtenSelector).trim() : part,
          writtenSelector: ctx.writtenSelector,
          resolvedSelector: scopeSelectorForRule(ctx, scope),
          scope: scope,
          nestedIn: ctx.parentSelector || '',
          media: ctx.media,
          supports: ctx.supports,
          layer: ctx.layer,
          container: ctx.container,
          conditionText: ctx.conditionText || '',
          inContainer: ctx.inContainer,
          value: decl.value,
          via: decl.via || '',
          priority: decl.priority,
          important: decl.important,
          spec: spec,
          layers: ctx.layers,
          order: ctx.order
        };
        if (declarationWins(cand, strongest)) strongest = cand;
      }
      if (!strongest) return;
      if (widthVisitor && ctx.media) widthVisitor(ctx.media);
      if (entries) entries.push(strongest);
      if (declarationWins(strongest, best)) best = strongest;
    });
    if (!best) {
      return { none: true, unreadable: walkInfo.unreadable, unreadableHrefs: walkInfo.unreadableHrefs };
    }
    best.unreadable = walkInfo.unreadable;
    best.unreadableHrefs = walkInfo.unreadableHrefs;
    best.sheetName = sheetLabel(best.sheet, best.rule);
    return best;
  }

  function hasAnyImportantRuleForElement(element, property) {
    if (!element || !property) return false;
    var found = false;
    walkReadableRules(function(ctx) {
      if (found || !ctx.conditionsActive) return;
      var decl = readRuleDeclForProp(ctx.rule, property);
      if (!decl || !decl.important) return;
      var parts = cssSyntax.splitSelectorList(ctx.resolvedSelector);
      for (var p = 0; p < parts.length; p++) {
        var part = parts[p].trim();
        if (!part || STATE_PSEUDO_RE.test(part)) continue;
        try {
          if (element.matches(part)) { found = true; return; }
        } catch (e) { /* ignore */ }
      }
    });
    return found;
  }

  // Match one CSS identifier, including CSS.escape hex escapes and their
  // optional terminating space. A pseudo must be outside the identifier.
  function singleClass(selector, pseudo) {
    if (pseudo) {
      if (selector.slice(-pseudo.length) !== pseudo) return '';
      selector = selector.slice(0, -pseudo.length);
    }
    if (!/^\.(?:[\w\u0080-\uffff-]|\\(?:[\da-f]{1,6}\s?|[^\r\n]))+$/i.test(selector)) return '';
    return selector.slice(1).replace(/\\([\da-f]{1,6}\s?|.)/gi, function(_, v) {
      return /^[\da-f]/i.test(v) ? String.fromCodePoint(parseInt(v, 16)) : v;
    });
  }

  function utilityShape(ctx) {
    if (ctx.parentSelector) return false;
    var sel = ctx.writtenSelector;
    if (!singleClass(sel, '')) {
      return sel.split(',').every(function(part) {
        return /^(?:[a-z][\w-]*|\*|::?before|::?after|:root|\[type\s*=\s*[^\]]+\])$/i.test(part.trim());
      });
    }
    var style = ctx.rule.style, props = [];
    for (var i = 0; i < style.length; i++) {
      if (style[i].indexOf('--tw-') !== 0) props.push(style[i]);
    }
    if (!props.length || props[0].indexOf('--') === 0) return false;
    return props.length === 1 || [props[0]].concat(cssSyntax.shorthandsFor(props[0])).some(function(prop) {
      var allowed = SHORTHAND_LONGHANDS[prop] || [];
      return props.every(function(k) { return k === prop || allowed.indexOf(k) >= 0; });
    });
  }

  // Rule actions need the same synchronous evidence even before source loads.
  function scanUtilities() {
    var rules = [], byRule = new Map(), sheets = new Map();
    var infoRead = walkReadableRules(function(ctx) {
      rules.push(ctx);
      byRule.set(ctx.rule, ctx);
      var info = sheets.get(ctx.sheet);
      if (!info) {
        info = { pure: true, marker: false };
        sheets.set(ctx.sheet, info);
      }
      ctx.utilities = ctx.conditions.some(function(c) { return c.kind === 'layer' && c.label === '@layer utilities'; });
      // An explicit utilities layer identifies its own rules only.
      if (info.pure && (ctx.utilities || !utilityShape(ctx))) info.pure = false;
      var style = ctx.rule.style;
      for (var i = 0; !info.marker && i < style.length; i++) {
        if (/^--tw-/.test(style[i])) info.marker = true;
      }
    });

    return { rules: rules, byRule: byRule, sheets: sheets, unreadable: infoRead.unreadable };
  }

  function isReset(match) {
    return /^(?:\*|::?before|::?after)(?:\s*,\s*(?:\*|::?before|::?after))+$/.test(match.rule.selectorText);
  }

  function verifyCssomSpecified(property, value) {
    try {
      var scratch = document.createElement('div');
      scratch.style.setProperty(property, value);
      return scratch.style.getPropertyValue(property).trim();
    } catch (e) {
      return '';
    }
  }

  return {
    normaliseCssValue: normaliseCssValue,
    scanImportantProperties: scanImportantProperties,
    sheetLabel: sheetLabel,
    authoredSource: authoredSource,
    findAuthored: findAuthored,
    isPseudoElement: isPseudoElement,
    pseudoBox: pseudoBox,
    rowStyle: rowStyle,
    ruleScope: ruleScope,
    selectorForScope: selectorForScope,
    scopeSelectorForRule: scopeSelectorForRule,
    ruleInScope: ruleInScope,
    sourceText: sourceText,
    elementContext: elementContext,
    writtenRecord: writtenRecord,
    rememberWritten: rememberWritten,
    authoredSourceFor: authoredSourceFor,
    getCssomScratchSheetStyle: getCssomScratchSheetStyle,
    normaliseCssValueViaSheet: normaliseCssValueViaSheet,
    matchesSelectorSafe: matchesSelectorSafe,
    allPageStyleSheets: allPageStyleSheets,
    fingerprintSheet: fingerprintSheet,
    walkReadableRules: walkReadableRules,
    isRuleInDocument: isRuleInDocument,
    readRuleDeclForProp: readRuleDeclForProp,
    declarationWins: declarationWins,
    findWinningRuleForElement: findWinningRuleForElement,
    hasAnyImportantRuleForElement: hasAnyImportantRuleForElement,
    singleClass: singleClass,
    scanUtilities: scanUtilities,
    isReset: isReset,
    verifyCssomSpecified: verifyCssomSpecified
  };
});
