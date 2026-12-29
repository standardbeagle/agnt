// Checks that a visual control can show a value, and that what it writes does what it
// says, before and after each edit.
window.__devtool_style_editor_part('visual-guards', [
  'state', 'css-syntax', 'shadow-values', 'gradient-values', 'grid-values', 'stylesheets',
  'change-ledger', 'edit-scope', 'rule-edits'
], function(
  state, cssSyntax, shadowValues, gradientValues, gridValues, stylesheets, changeLedger, editScope,
  ruleEdits
) {
  'use strict';

  // Exported for tests on window.__devtool_style_editor._css
  var cssApi = {
    tokenize: cssSyntax.cssTokenize,
    parseShadow: shadowValues.parseShadow,
    serialiseShadow: shadowValues.serialiseShadow,
    parseBackgroundImage: gradientValues.parseBackgroundImage,
    serialiseBackgroundImage: gradientValues.serialiseBackgroundImage,
    parseTrackList: gridValues.parseTrackList,
    serialiseTrackList: gridValues.serialiseTrackList
  };

  function transitionProperties(element) {
    var list = getComputedStyle(element).getPropertyValue('transition-property') || 'all';
    return cssSyntax.splitSelectorList(list).map(function(p) { return p.trim(); });
  }

  function probeWouldInterruptAnimation(element, property, transitions) {
    if (!element || typeof element.getAnimations !== 'function') return false;
    var anims;
    try { anims = element.getAnimations(); } catch (e) { return true; }
    if (!anims || !anims.length) return false;
    var camel = cssSyntax.cssPropToCamel(property);
    for (var i = 0; i < anims.length; i++) {
      var a = anims[i];
      if (!a) continue;
      if (a.playState && a.playState !== 'running') continue;
      // Suspending 'all' would cancel even an unrelated transition.
      if (a.transitionProperty && transitions.indexOf('all') !== -1) return true;
      if (a.transitionProperty === property || a.transitionProperty === 'all' || a.property === property) {
        return true;
      }
      if (a.effect && typeof a.effect.getKeyframes === 'function') {
        try {
          var kfs = a.effect.getKeyframes();
          for (var ki = 0; ki < kfs.length; ki++) {
            if (kfs[ki] && (Object.prototype.hasOwnProperty.call(kfs[ki], camel) ||
                Object.prototype.hasOwnProperty.call(kfs[ki], property))) {
              return true;
            }
          }
        } catch (e2) { /* ignore */ }
      }
    }
    return false;
  }

  // Spec §0 I6: read the most authored value available for (element, property).
  function readVisualSourceValue(element, property) {
    var scopeLabel = editScope.editScopeLabel();
    // 1. Read the target ledger, including when editing a parent.
    var ledger = changeLedger.getLedger(element, false);
    var changes = element === state.selectedElement ? state.changes : ledger ? ledger.changes : [];
    for (var i = 0; i < changes.length; i++) {
      if (changes[i].property === property && changes[i].scope === scopeLabel) {
        return changes[i].current;
      }
    }
    // 2. Scoped preview rule (when in state/width scope)
    if (scopeLabel !== 'inline') {
      var scopedVal = editScope.getScopedValue(element, scopeLabel, property);
      if (scopedVal) return scopedVal;
      var sSrc = null;
      try { sSrc = stylesheets.authoredSource(element, property, '', scopeLabel); } catch (e) { sSrc = null; }
      if (sSrc && !sSrc.none && sSrc.value && !sSrc.via) return sSrc.value;
      return stylesheets.rowStyle(element).getPropertyValue(property).trim();
    }
    // 3. Inline style
    var inlineVal = element.style ? element.style.getPropertyValue(property).trim() : '';
    if (inlineVal) return inlineVal;
    // 4. authoredSource(...).value (when authored via shorthand, read the resolved longhand)
    var src = null;
    try { src = stylesheets.authoredSource(element, property, ''); } catch (e2) { src = null; }
    if (src && !src.none && src.value) {
      if (!src.via) return src.value;
      var compVia = getComputedStyle(element).getPropertyValue(property).trim();
      if (compVia) return compVia;
    }
    // 5. Fallback to computed value
    return getComputedStyle(element).getPropertyValue(property).trim();
  }

  // Open guard per spec §2.0 (rev 7).
  function runVisualOpenGuard(element, property, opts) {
    var parser = opts.parse;
    var serialiser = opts.serialise;
    var equalsFn = opts.equals;

    // 1. Refuse unrendered elements
    if (!element || !element.isConnected || typeof element.getClientRects !== 'function' || element.getClientRects().length === 0) {
      return { ok: false, reason: 'unrendered', notice: 'this element is not rendered; edit it where it is visible' };
    }

    // 2. Refuse animated properties without probing
    var transitions = transitionProperties(element);
    if (probeWouldInterruptAnimation(element, property, transitions)) {
      return { ok: false, reason: 'animating', notice: 'animating; edit when it settles' };
    }

    var S0 = readVisualSourceValue(element, property) || opts.initial || '';
    var C0 = stylesheets.rowStyle(element).getPropertyValue(property).trim();
    var parsedS0 = parser(S0);
    if (!parsedS0) {
      return { ok: false, reason: 'unparseable', notice: 'this value cannot be edited visually; edit it as text' };
    }

    var roundTrip = serialiser(parsedS0);

    // Inactive @media width scope: check model round-trip only
    if (editScope.isWidthScopeInactive()) {
      var reParsedInactive = parser(roundTrip);
      var specOkInactive = true;
      if (opts && typeof opts.specifiedMatches === 'function') {
        specOkInactive = !!opts.specifiedMatches(S0, roundTrip, parsedS0, reParsedInactive);
      }
      if (!reParsedInactive || !equalsFn(parsedS0, reParsedInactive) || !specOkInactive) {
        return { ok: false, reason: 'roundtrip', notice: 'this value cannot be edited visually; edit it as text' };
      }
      return {
        ok: true,
        parsed: parsedS0,
        sourceValue: S0,
        notice: 'checked without the page: this width is not active here',
        uncheckedPage: true
      };
    }

    var scopeLabel = editScope.editScopeLabel();
    var isScoped = scopeLabel !== 'inline';
    var origInlineVal = element.style.getPropertyValue(property);
    var origInlinePrio = element.style.getPropertyPriority(property);
    var origScopedVal = isScoped ? editScope.getScopedValue(element, scopeLabel, property) : '';

    var sentinel = (opts && typeof opts.pickSentinel === 'function')
      ? opts.pickSentinel(C0, S0)
      : shadowValues.pickShadowSentinel(C0, S0);
    var result;
    var resumeTransitions = pauseTransitions(element, property, transitions);

    try {
      // Step 2: Sentinel write through the same preview path and priority
      if (isScoped) {
        editScope.setScopedValue(element, scopeLabel, property, sentinel);
      } else {
        element.style.setProperty(property, sentinel, '');
      }
      var cSent = stylesheets.rowStyle(element).getPropertyValue(property).trim();
      if (cSent === C0) {
        result = { ok: false, reason: 'sentinel', notice: 'this property cannot be previewed on this element' };
      } else {
        // Step 3: Write serialise(parse(S0)) and check C1 === C0 and re-parse of specified value
        var specifiedAfter = '';
        if (isScoped) {
          editScope.setScopedValue(element, scopeLabel, property, roundTrip);
          specifiedAfter = stylesheets.verifyCssomSpecified(property, roundTrip);
        } else {
          element.style.removeProperty(property);
          element.style.setProperty(property, roundTrip, '');
          specifiedAfter = element.style.getPropertyValue(property).trim();
        }
        var C1 = stylesheets.rowStyle(element).getPropertyValue(property).trim();
        var cMatches = (C1 === C0) ||
          (opts.initial && !C0 && C1 === opts.initial && !S0) ||
          (!C0 && C1 === opts.initial && S0 === opts.initial) ||
          (C0 === '' && C1 === 'none' && (S0 === '' || S0.toLowerCase() === 'none'));
        var reParsed = specifiedAfter ? parser(specifiedAfter) : null;
        var specMatches = true;
        if (opts && typeof opts.specifiedMatches === 'function') {
          specMatches = !!opts.specifiedMatches(S0, specifiedAfter, parsedS0, reParsed);
        }
        if (!cMatches || !specifiedAfter || !reParsed || !equalsFn(parsedS0, reParsed) || !specMatches) {
          result = { ok: false, reason: 'roundtrip', notice: 'this value cannot be edited visually; edit it as text' };
        } else {
          result = { ok: true, parsed: parsedS0, sourceValue: S0 };
        }
      }
    } finally {
      // Step 4: Restore inline (value AND priority) or scoped declaration exactly
      if (isScoped) {
        editScope.setScopedValue(element, scopeLabel, property, origScopedVal);
      } else {
        if (origInlineVal) {
          element.style.setProperty(property, origInlineVal, origInlinePrio);
        } else {
          element.style.removeProperty(property);
        }
      }
      resumeTransitions();
    }

    return result;
  }

  // Snapshot the computed lists before writing (computed style is live).
  // Shorter lists cycle against transition-property, including across a
  // removed slot. Keep functional easings containing commas intact.
  function pauseTransitions(element, property, props) {
    var matches = [property, 'all'].concat(cssSyntax.shorthandsFor(property));
    if (/^grid-(area|column|row)$/.test(property)) {
      matches.push('grid-area');
      ['grid-column', 'grid-row'].forEach(function(axis) {
        if (property === axis || property === 'grid-area') matches.push(axis, axis + '-start', axis + '-end');
      });
    }
    var keep = [];
    props.forEach(function(p, index) {
      if (matches.indexOf(p) === -1 && ruleEdits.touchedPropertiesForRuleEdit(p, 'initial').indexOf(property) === -1) keep.push(index);
    });
    var originalStyle = element.getAttribute('style');
    function restoreStyle() {
      if (element.getAttribute('style') === originalStyle) return;
      if (originalStyle === null) element.removeAttribute('style');
      else element.setAttribute('style', originalStyle);
    }
    if (keep.length === props.length) return restoreStyle;

    var computed = stylesheets.rowStyle(element);
    var fields = ['property'];
    if (keep.length) fields.push('duration', 'delay', 'timing-function', 'behavior');
    var style = element.style;
    var changes = [];
    fields.forEach(function(field) {
      var name = 'transition-' + field;
      var value = computed.getPropertyValue(name);
      if (!value && field !== 'property') return;
      var list = cssSyntax.splitSelectorList(value);
      changes.push({
        name: name,
        next: keep.length ? keep.map(function(index) { return list[index % list.length].trim(); }).join(', ') : 'none'
      });
    });
    changes.forEach(function(c) { style.setProperty(c.name, c.next, 'important'); });
    return function() {
      // Flush the restored target before re-enabling its transition.
      try { stylesheets.rowStyle(element).getPropertyValue(property); } catch (e) { /* flush only */ }
      restoreStyle();
    };
  }

  // Emit guard per spec §2.0.
  function runVisualEmitGuard(element, property, model, out, opts) {
    var parser = opts.parse;
    var equalsFn = opts.equals;

    // 1. Model check: parse(out) must equal model (ignoring layer ids and off layers)
    var parsedOut = parser(out);
    if (!parsedOut || !equalsFn(model, parsedOut)) {
      return { ok: false, reason: 'model-mismatch', notice: 'could not apply value: output did not match model' };
    }

    // Inactive @media width scope: skip page checks
    if (editScope.isWidthScopeInactive()) {
      return { ok: true, notice: 'checked without the page: this width is not active here', uncheckedPage: true };
    }

    if (!element || !element.isConnected) {
      return { ok: false, reason: 'disconnected', notice: 'the element left the page' };
    }

    var scopeLabel = editScope.editScopeLabel();
    var isScoped = scopeLabel !== 'inline';
    var origInlineVal = element.style.getPropertyValue(property);
    var origInlinePrio = element.style.getPropertyPriority(property);
    var origScopedVal = isScoped ? editScope.getScopedValue(element, scopeLabel, property) : '';

    var transitions = transitionProperties(element);
    if (probeWouldInterruptAnimation(element, property, transitions)) {
      return { ok: false, reason: 'animating', notice: 'animating; edit when it settles' };
    }
    var cBefore = stylesheets.rowStyle(element).getPropertyValue(property).trim();
    var sentinel = (opts && typeof opts.pickSentinel === 'function')
      ? opts.pickSentinel(cBefore, out)
      : shadowValues.pickShadowSentinel(cBefore, out);
    var result;
    var resumeTransitions = pauseTransitions(element, property, transitions);

    try {
      // 2. Re-run sentinel through the same preview path and priority
      if (isScoped) {
        editScope.setScopedValue(element, scopeLabel, property, sentinel);
      } else {
        element.style.setProperty(property, sentinel, '');
      }
      var cSent = stylesheets.rowStyle(element).getPropertyValue(property).trim();
      if (cSent === cBefore) {
        result = { ok: false, reason: 'sentinel', notice: 'this property cannot be previewed on this element' };
      } else {
        // 3. Browser accepted `out`: clear then write `out`, verify specified is non-empty and re-parses to model
        var specifiedAfter = '';
        if (isScoped) {
          editScope.setScopedValue(element, scopeLabel, property, out);
          specifiedAfter = stylesheets.verifyCssomSpecified(property, out);
        } else {
          element.style.removeProperty(property);
          element.style.setProperty(property, out, '');
          specifiedAfter = element.style.getPropertyValue(property).trim();
        }
        var parsedAfter = specifiedAfter ? parser(specifiedAfter) : null;
        if (!specifiedAfter || !parsedAfter || !equalsFn(model, parsedAfter) ||
            (opts.acceptComputed && !opts.acceptComputed(stylesheets.rowStyle(element), model))) {
          result = { ok: false, reason: 'cssom-rejected', notice: (opts && opts.rejectNotice) || 'the browser rejected this shadow value' };
        } else {
          result = { ok: true };
        }
      }
    } finally {
      if (isScoped) {
        editScope.setScopedValue(element, scopeLabel, property, origScopedVal);
      } else {
        if (origInlineVal) {
          element.style.setProperty(property, origInlineVal, origInlinePrio);
        } else {
          element.style.removeProperty(property);
        }
      }
      resumeTransitions();
    }

    return result;
  }

  return {
    cssApi: cssApi,
    transitionProperties: transitionProperties,
    probeWouldInterruptAnimation: probeWouldInterruptAnimation,
    readVisualSourceValue: readVisualSourceValue,
    runVisualOpenGuard: runVisualOpenGuard,
    pauseTransitions: pauseTransitions,
    runVisualEmitGuard: runVisualEmitGuard
  };
});
