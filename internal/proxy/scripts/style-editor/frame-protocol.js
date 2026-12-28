// "Show at this width": what the page and the content frame say to each other, and how
// they name the same element.
window.__devtool_style_editor_part('frame-protocol', [
  'state', 'stylesheets', 'kit', 'change-ledger', 'edit-scope', 'editor'
], function(
  state, stylesheets, kit, changeLedger, editScope, editor
) {
  'use strict';

  var FRAME_MIN_WIDTH = 320;
  var FRAME_MAX_WIDTH = 1920;
  var FRAME_RESEND_DELAYS = [1000, 2000, 4000];
  var FRAME_PAUSE_AFTER_LAST_MS = 1000;
  var FRAME_SESSION_END_AFTER_PAUSE_MS = 30000;
  var FRAME_WATCHDOG_MS = 10000;
  var FRAME_VERIFY_REFUSAL = 'This condition is not true at any width agnt can set (orientation: portrait?); edit it at the page\'s own width';
  var FRAME_PAUSED_MSG = 'Connection to the page lost: edits paused';
  var FRAME_OTHER_EL_UNDO_MSG = 'The last change is on another element; undo it in the main window';
  var FRAME_STOPPED_MSG = 'Inspect stopped in the frame; your edits are kept';
  var FRAME_FINGERPRINT_MISMATCH_MSG = 'Element fingerprint does not match in the frame; cannot edit it here';

  var ruleEditMatcherOverride = null;

  function setRuleEditMatcher(fn) {
    ruleEditMatcherOverride = fn || null;
  }

  // §1: returns true if any unattached rule edit's selector matches element
  // (whether or not element is selected). A test hook override is kept for
  // isolated frame-sync tests.
  function hasUnattachedRuleEditMatching(element) {
    if (typeof ruleEditMatcherOverride === 'function') {
      return !!ruleEditMatcherOverride(element);
    }
    if (!element || element.nodeType !== 1) return false;
    for (var i = 0; i < state.ruleEdits.length; i++) {
      var re = state.ruleEdits[i];
      if (!re || re.attached || re.converted) continue;
      var sel = re.resolvedSelector || re.selector;
      if (sel && stylesheets.matchesSelectorSafe(element, sel)) return true;
    }
    return false;
  }

  function nextFrameEpoch() {
    var rnd = Math.floor(Math.random() * 1e9).toString(36);
    var rnd2 = Math.floor(Math.random() * 1e9).toString(36);
    return 'ep-' + Date.now().toString(36) + '-' + rnd + '-' + rnd2;
  }

  function clampFrameWidth(w) {
    var n = Math.round(Number(w));
    if (isNaN(n)) n = 768;
    if (n < FRAME_MIN_WIDTH) n = FRAME_MIN_WIDTH;
    if (n > FRAME_MAX_WIDTH) n = FRAME_MAX_WIDTH;
    return n;
  }

  function rootFontSizePx() {
    try {
      var fs = parseFloat(getComputedStyle(document.documentElement).fontSize);
      if (fs > 0 && !isNaN(fs)) return fs;
    } catch (e) { /* default */ }
    return 16;
  }

  function mediaLengthToPx(numStr, unit) {
    var n = parseFloat(numStr);
    if (isNaN(n)) return 0;
    if (unit === 'rem' || unit === 'em') return n * rootFontSizePx();
    return n;
  }

  function mediaConditionFromScope(scope, scopeLabel) {
    if (scopeLabel && scopeLabel.indexOf('@media ') === 0) {
      return editScope.scopeCondition(scopeLabel).slice(7).trim();
    }
    if (scope && scope.indexOf('mq:') === 0) {
      return editScope.scopeCondition(scope).slice(3).trim();
    }
    var m = /^(max|min):([\d.]+)$/.exec(scope || '');
    if (m) return '(' + m[1] + '-width: ' + m[2] + 'px)';
    if (scope === 'max') return '(max-width: ' + (state.scopeWidth - 1) + 'px)';
    if (scope === 'min') return '(min-width: ' + state.scopeWidth + 'px)';
    return '';
  }

  // widthCandidatesForCondition computes [firstGuess, otherSide, midpoint]
  // per §4 "Choosing the width".
  function widthCandidatesForCondition(condition, currentWidth) {
    var cond = String(condition || '');
    var cur = typeof currentWidth === 'number' && !isNaN(currentWidth) ? currentWidth : (window.innerWidth || 1024);
    var lower = null;
    var upper = null;
    var m;

    // Classic (min-width: X) / (max-width: X)
    var reClassic = /\(\s*(min|max)-width\s*:\s*([\d.]+)(px|rem|em)\s*\)/gi;
    while ((m = reClassic.exec(cond))) {
      var px = mediaLengthToPx(m[2], m[3].toLowerCase());
      if (m[1].toLowerCase() === 'min') {
        if (lower === null || px > lower) lower = px;
      } else {
        if (upper === null || px < upper) upper = px;
      }
    }

    // Two-sided range: (600px <= width <= 900px) or (900px >= width >= 600px)
    var reTwo = /\(\s*([\d.]+)(px|rem|em)\s*(<=|<|>=|>)\s*width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\s*\)/gi;
    while ((m = reTwo.exec(cond))) {
      var leftPx = mediaLengthToPx(m[1], m[2].toLowerCase());
      var op1 = m[3];
      var op2 = m[4];
      var rightPx = mediaLengthToPx(m[5], m[6].toLowerCase());
      if (op1 === '<=' || op1 === '<') {
        var loVal = op1 === '<' ? leftPx + 1 : leftPx;
        if (lower === null || loVal > lower) lower = loVal;
      } else {
        var hiVal1 = op1 === '>' ? leftPx - 1 : leftPx;
        if (upper === null || hiVal1 < upper) upper = hiVal1;
      }
      if (op2 === '<=' || op2 === '<') {
        var hiVal2 = op2 === '<' ? rightPx - 1 : rightPx;
        if (upper === null || hiVal2 < upper) upper = hiVal2;
      } else {
        var loVal2 = op2 === '>' ? rightPx + 1 : rightPx;
        if (lower === null || loVal2 > lower) lower = loVal2;
      }
    }

    // Single-sided range: (width <= X) / (width < X) / (width >= X) / (width > X)
    var reRange = /\(\s*width\s*(<=|<|>=|>)\s*([\d.]+)(px|rem|em)\s*\)/gi;
    while ((m = reRange.exec(cond))) {
      var rpx = mediaLengthToPx(m[2], m[3].toLowerCase());
      var op = m[1];
      if (op === '<=') {
        if (upper === null || rpx < upper) upper = rpx;
      } else if (op === '<') {
        if (upper === null || (rpx - 1) < upper) upper = rpx - 1;
      } else if (op === '>=') {
        if (lower === null || rpx > lower) lower = rpx;
      } else if (op === '>') {
        if (lower === null || (rpx + 1) > lower) lower = rpx + 1;
      }
    }

    var range = editor.extensions.widths && editor.extensions.widths.parse(cond);
    if (range) {
      lower = range.lo || null;
      upper = range.hi === Infinity ? null : range.hi;
    }
    var raw = [];
    function pushUnique(w) {
      var cw = clampFrameWidth(w);
      if (raw.indexOf(cw) === -1) raw.push(cw);
    }

    if (lower !== null && upper !== null) {
      var loEdge = clampFrameWidth(Math.round(lower));
      var hiEdge = clampFrameWidth(Math.round(upper) - 1);
      if (hiEdge < loEdge) hiEdge = clampFrameWidth(Math.round(upper));
      var mid = clampFrameWidth(Math.round((loEdge + hiEdge) / 2));
      if (Math.abs(cur - loEdge) <= Math.abs(cur - hiEdge)) {
        pushUnique(loEdge);
        pushUnique(hiEdge);
      } else {
        pushUnique(hiEdge);
        pushUnique(loEdge);
      }
      pushUnique(mid);
    } else if (upper !== null) {
      // max-width: X -> first guess X - 1, then other side of edge, then midpoint
      pushUnique(Math.round(upper) - 1);
      pushUnique(Math.round(upper) + 1);
      pushUnique(Math.round((FRAME_MIN_WIDTH + upper) / 2));
    } else if (lower !== null) {
      // min-width: X -> first guess X, then other side of edge, then midpoint
      pushUnique(Math.round(lower));
      pushUnique(Math.round(lower) - 1);
      pushUnique(Math.round((lower + FRAME_MAX_WIDTH) / 2));
    } else {
      pushUnique(cur);
      pushUnique(375);
      pushUnique(768);
      pushUnique(1024);
    }
    return raw;
  }

  // verifyConditionInWindow tries candidates in order inside targetWin using matchMedia.
  function verifyConditionInWindow(condition, targetWin, candidates, setWidthFn) {
    var list = candidates && candidates.length ? candidates : widthCandidatesForCondition(condition);
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (typeof setWidthFn === 'function') {
        try { setWidthFn(w); } catch (e) { /* ignore */ }
      }
      var matched = false;
      try {
        if (targetWin && typeof targetWin.matchMedia === 'function') {
          var mq = targetWin.matchMedia(condition);
          matched = !!(mq && mq.matches);
        }
      } catch (e2) {
        matched = false;
      }
      if (matched) {
        return { ok: true, width: w, condition: condition };
      }
    }
    return { ok: false, reason: FRAME_VERIFY_REFUSAL, condition: condition };
  }

  // Element fingerprint: tag, id, sorted classes (excluding __devtool*), data-testid.
  function makeElementFingerprint(el) {
    if (!el || el.nodeType !== 1) return { tag: '', id: '', classes: [], testid: '' };
    var cls = Array.prototype.slice.call(el.classList || []).filter(function(c) {
      return c && c.indexOf('__devtool') !== 0;
    }).sort();
    return {
      tag: el.tagName ? el.tagName.toLowerCase() : '',
      id: el.id || '',
      classes: cls,
      testid: el.getAttribute ? (el.getAttribute('data-testid') || '') : ''
    };
  }

  function fingerprintKey(fp) {
    if (!fp) return '';
    var cls = (fp.classes || []).slice().sort().join('.');
    return (fp.tag || '') + '#' + (fp.id || '') + '.' + cls + '@' + (fp.testid || '');
  }

  function fingerprintMatches(el, fp) {
    if (!el || el.nodeType !== 1 || !fp) return false;
    var actual = makeElementFingerprint(el);
    if (actual.tag !== (fp.tag || '')) return false;
    if (actual.id !== (fp.id || '')) return false;
    if (actual.testid !== (fp.testid || '')) return false;
    var expectedCls = (fp.classes || []).slice().sort();
    if (actual.classes.length !== expectedCls.length) return false;
    for (var i = 0; i < actual.classes.length; i++) {
      if (actual.classes[i] !== expectedCls[i]) return false;
    }
    return true;
  }

  function serializeElementRef(el) {
    if (!el || el.nodeType !== 1) return null;
    var text = stylesheets.sourceText(el).replace(/\s+/g, ' ').trim();
    return {
      xpath: kit.getUtils().generateXPath(el),
      fingerprint: makeElementFingerprint(el),
      selector: changeLedger.safeGenerateSelector(el),
      text: text.length > 80 ? text.slice(0, 77) + '...' : text
    };
  }

  function elementRefKey(ref) {
    if (!ref) return '';
    return (ref.xpath || '') + '|' + fingerprintKey(ref.fingerprint);
  }

  function evaluateXPathInDoc(xpath, doc) {
    if (!xpath || !doc) return null;
    var idMatch = /^\/\/\*\[@id="([^"]+)"\]$/.exec(xpath);
    if (idMatch) {
      return doc.getElementById(idMatch[1]);
    }
    try {
      if (typeof doc.evaluate === 'function') {
        var r = doc.evaluate(xpath, doc, null, 9 /* FIRST_ORDERED_NODE_TYPE */, null);
        if (r && r.singleNodeValue && r.singleNodeValue.nodeType === 1) {
          return r.singleNodeValue;
        }
      }
    } catch (e) { /* fallback to manual walk */ }
    if (xpath.charAt(0) !== '/') return null;
    var parts = xpath.split('/').filter(function(p) { return p.length > 0; });
    var cur = doc;
    for (var i = 0; i < parts.length; i++) {
      var seg = /^([a-z0-9_-]+)(?:\[(\d+)\])?$/i.exec(parts[i]);
      if (!seg) return null;
      var wantTag = seg[1].toLowerCase();
      var wantIdx = seg[2] ? parseInt(seg[2], 10) : 1;
      var count = 0;
      var found = null;
      var kids = cur.childNodes || [];
      for (var k = 0; k < kids.length; k++) {
        if (kids[k].nodeType === 1 && kids[k].nodeName.toLowerCase() === wantTag) {
          count++;
          if (count === wantIdx) { found = kids[k]; break; }
        }
      }
      if (!found) return null;
      cur = found;
    }
    return cur && cur.nodeType === 1 ? cur : null;
  }

  // resolveElementRef matches an element by XPath + fingerprint (tag, id, classes,
  // data-testid). Text only breaks a tie between multiple fingerprint candidates
  // and never causes a refusal.
  function resolveElementRef(ref, doc) {
    if (!ref || !ref.fingerprint || !doc) return { status: 'not_found', element: null };
    var byXPath = evaluateXPathInDoc(ref.xpath, doc);
    if (byXPath) {
      if (fingerprintMatches(byXPath, ref.fingerprint)) {
        return { status: 'matched', element: byXPath };
      }
      return { status: 'mismatch', element: null };
    }
    if (ref.fingerprint.id) {
      var byId = doc.getElementById(ref.fingerprint.id);
      if (byId) {
        if (fingerprintMatches(byId, ref.fingerprint)) {
          return { status: 'matched', element: byId };
        }
        return { status: 'mismatch', element: null };
      }
    }
    var tag = ref.fingerprint.tag || '*';
    var all = [];
    try { all = doc.getElementsByTagName(tag); } catch (e) { all = []; }
    var cands = [];
    for (var i = 0; i < all.length; i++) {
      var node = all[i];
      if (kit.isAgntDOMNode(node)) continue;
      if (fingerprintMatches(node, ref.fingerprint)) cands.push(node);
    }
    if (cands.length === 0) return { status: 'not_found', element: null };
    if (cands.length === 1) return { status: 'matched', element: cands[0] };
    // Multiple fingerprint matches: text breaks a tie only, never refuses.
    var wantText = (ref.text || '').replace(/\s+/g, ' ').trim();
    if (wantText) {
      for (var ci = 0; ci < cands.length; ci++) {
        var ct = stylesheets.sourceText(cands[ci]).replace(/\s+/g, ' ').trim();
        if (ct.length > 80) ct = ct.slice(0, 77) + '...';
        if (ct === wantText) return { status: 'matched', element: cands[ci] };
      }
    }
    return { status: 'matched', element: cands[0] };
  }

  function clonePlainMap(obj) {
    var out = {};
    if (!obj) return out;
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
    }
    return out;
  }

  function cloneChangesList(list, elementRef) {
    var out = [];
    if (!list) return out;
    for (var i = 0; i < list.length; i++) {
      var c = JSON.parse(JSON.stringify(list[i]));
      if (elementRef) c.elementRef = elementRef;
      out.push(c);
    }
    return out;
  }

  return {
    FRAME_RESEND_DELAYS: FRAME_RESEND_DELAYS,
    FRAME_PAUSE_AFTER_LAST_MS: FRAME_PAUSE_AFTER_LAST_MS,
    FRAME_SESSION_END_AFTER_PAUSE_MS: FRAME_SESSION_END_AFTER_PAUSE_MS,
    FRAME_WATCHDOG_MS: FRAME_WATCHDOG_MS,
    FRAME_VERIFY_REFUSAL: FRAME_VERIFY_REFUSAL,
    FRAME_PAUSED_MSG: FRAME_PAUSED_MSG,
    FRAME_OTHER_EL_UNDO_MSG: FRAME_OTHER_EL_UNDO_MSG,
    FRAME_STOPPED_MSG: FRAME_STOPPED_MSG,
    FRAME_FINGERPRINT_MISMATCH_MSG: FRAME_FINGERPRINT_MISMATCH_MSG,
    setRuleEditMatcher: setRuleEditMatcher,
    hasUnattachedRuleEditMatching: hasUnattachedRuleEditMatching,
    nextFrameEpoch: nextFrameEpoch,
    clampFrameWidth: clampFrameWidth,
    mediaConditionFromScope: mediaConditionFromScope,
    widthCandidatesForCondition: widthCandidatesForCondition,
    verifyConditionInWindow: verifyConditionInWindow,
    makeElementFingerprint: makeElementFingerprint,
    fingerprintMatches: fingerprintMatches,
    serializeElementRef: serializeElementRef,
    elementRefKey: elementRefKey,
    resolveElementRef: resolveElementRef,
    clonePlainMap: clonePlainMap,
    cloneChangesList: cloneChangesList
  };
});
