// Why an element looks or behaves as it does: its layout, and its clicks.
window.__devtool_part('diagnostics/diagnose', [], function() {
  'use strict';

  var pageDom = window.__devtool_page;
  var utils = window.__devtool_utils;

  
  /**
   * Diagnose layout in one call — composes existing producers only.
   *
   * Runs __devtool_layout.diagnose() (containing-block traps, ineffective
   * z-index, click interception, clipped descendants), the responsive-risk
   * scan (__devtool_responsive_risk.checkResponsiveRisk) for the CURRENT
   * viewport only — no multi-viewport sweep, that stays with responsive_audit
   * — and, for each offscreen/overflow/clipped finding, attaches the stacking
   * or container cause via __devtool.getStacking/__devtool.getContainer.
   * The diagnose MCP tool (action=layout) owns finding projection and the
   * screenshot_recommended block; this helper only collects evidence.
   * opts.selector narrows the diagnosis to that subtree (findings outside it
   * are dropped). A selector that resolves to no element is reported as
   * evidenceMissing, never diagnosed as a ghost.
   *
   * @devtool diagnoseLayoutComposite
   * @signature diagnoseLayoutComposite(opts?)
   * @param {object} [opts] - Options
   * @param {string} [opts.selector] - Narrow the diagnosis to this subtree
   * @returns {object} {layout, responsive, causes, evidenceMissing?}
   *
   * @example
   *   __devtool.diagnoseLayoutComposite()
   *   __devtool.diagnoseLayoutComposite({selector: '.sidebar'})
   */
  function diagnoseLayoutComposite(opts) {
    opts = opts || {};
    var result = { helper: 'diagnoseLayoutComposite', version: 1 };

    var layoutApi = window.__devtool_layout;
    if (!layoutApi || typeof layoutApi.diagnose !== 'function') {
      result.evidenceMissing = 'layout module not loaded';
      return result;
    }

    var root = null;
    if (opts.selector) {
      try {
        root = utils.resolveElement(opts.selector);
      } catch (e) { /* resolution failed — leave root null */ }
      if (!root) {
        result.evidenceMissing = 'selector resolved to no element: ' + opts.selector;
        return result;
      }
    }

    // In-scope check: without a selector everything is in scope; with one,
    // only the root itself and its descendants.
    function inScope(selector) {
      if (!root) return true;
      if (!selector) return false;
      try {
        var el = utils.resolveElement(selector);
        return !!(el && (el === root || root.contains(el)));
      } catch (e) {
        return false;
      }
    }

    // 1. Layout cause→symptom diagnosis (layout.js diagnose()).
    var layout = layoutApi.diagnose();
    if (layout && layout.error) {
      result.evidenceMissing = 'layout diagnose failed: ' + layout.error;
      return result;
    }
    if (layout && layout.findings) {
      layout.findings = layout.findings.filter(function(f) { return inScope(f.selector); });
      layout.count = layout.findings.length;
    }
    result.layout = layout;

    // 2. Responsive risk scan for the current viewport only.
    var riskApi = window.__devtool_responsive_risk;
    if (riskApi && typeof riskApi.checkResponsiveRisk === 'function') {
      var risk = riskApi.checkResponsiveRisk();
      if (risk && risk.issues) {
        risk.issues = risk.issues.filter(function(i) { return inScope(i.selector); });
      }
      result.responsive = risk;
    } else {
      result.responsive = { evidenceMissing: 'responsive-risk module not loaded' };
    }

    // 3. Cause enrichment: for each offscreen/overflow/clipped finding,
    //    attach the stacking root and containing-block trap.
    var visualSelectors = [];
    function addCauseSelector(sel) {
      if (!sel) return;
      for (var i = 0; i < visualSelectors.length; i++) {
        if (visualSelectors[i] === sel) return;
      }
      visualSelectors.push(sel);
    }
    if (layout && layout.findings) {
      layout.findings.forEach(function(f) {
        if (f.check === 'clipped-descendant') addCauseSelector(f.selector);
      });
    }
    if (result.responsive && result.responsive.issues) {
      result.responsive.issues.forEach(function(entry) {
        (entry.issues || []).forEach(function(issue) {
          if (/scroll|offscreen|overflow|overlap/.test(issue.type || '')) {
            addCauseSelector(entry.selector);
          }
        });
      });
    }
    var causes = {};
    var CAUSE_CAP = 15;
    for (var i = 0; i < visualSelectors.length && i < CAUSE_CAP; i++) {
      var sel = visualSelectors[i];
      causes[sel] = {
        stacking: window.__devtool.getStacking ? window.__devtool.getStacking(sel) : { error: 'getStacking not loaded' },
        container: window.__devtool.getContainer ? window.__devtool.getContainer(sel) : { error: 'getContainer not loaded' }
      };
    }
    result.causes = causes;

    return result;
  }

  // ============================================================================
  // DEAD-CLICK DIAGNOSIS
  // ============================================================================

  /**
   * Diagnose a dead click in one call — composes existing evidence only.
   *
    * Reads the last recorded click from __devtool_interactions.getLastClick
    * (interaction.js — scans the full interaction ring buffer, never a
    * fixed event window, so a click followed by many recorded interactions
    * still diagnoses), resolves the element and any obstruction at the click
   * point (document.elementFromPoint + __devtool.getElementInfo), and attaches
   * the stacking root (__devtool.getStacking) and fixed/containing-block trap
   * (__devtool.getContainer). Returns a structured evidence object; the
   * diagnose MCP tool owns the verdict. When no click is recorded and no
   * selector is given, the result carries click:null — the caller must answer
   * "no click recorded", never a fabricated cause. With opts.selector, the
   * recorded click's position drives the hit-test ONLY when that click
   * targeted the same element (clickSel === selector); otherwise the named
   * element's own center is hit-tested — a stale click point must never
   * produce a false obstructor. result.hitTestPoint ("click"|"center")
   * records which point was tested. An unresolvable selector is reported as
   * evidenceMissing, not diagnosed.
   *
   * @devtool diagnoseClick
   * @signature diagnoseClick(opts?)
   * @param {object} [opts] - Options
   * @param {string} [opts.selector] - Diagnose this element instead of the last recorded click
   * @returns {object} {click, element, atPoint, hitTestPoint, obstructed, stacking, container, evidenceMissing?}
   *
   * @example
   *   __devtool.diagnoseClick()
   *   __devtool.diagnoseClick({selector: '.save-btn'})
   */
  function diagnoseClick(opts) {
    opts = opts || {};
    var result = { helper: 'diagnoseClick', version: 1 };

    var interactionsApi = window.__devtool_interactions;
    if (!interactionsApi || typeof interactionsApi.getLastClick !== 'function') {
      result.evidenceMissing = 'interactions module not loaded';
    }

    // Last click from the interaction ring buffer (interaction.js
    // getLastClick scans the entire ring — no fixed window).
    var click = null;
    if (!result.evidenceMissing) {
      try {
        click = interactionsApi.getLastClick() || null;
      } catch (e) {
        click = null;
      }
    }

    var selector = opts.selector || null;
    var position = null;
    if (click) {
      var clickSel = (click.target && click.target.selector) || null;
      if (selector) {
        // Named-element path: only a click that targeted THIS element may
        // drive the hit-test point. A stale click on a different element
        // must never pin the obstruction check.
        if (clickSel === selector) {
          position = click.position || null;
        }
      } else {
        selector = clickSel;
        position = click.position || null;
      }
      result.click = {
        selector: selector,
        timestamp: typeof click.timestamp === 'number' ? click.timestamp : null,
        position: position
      };
    } else if (selector) {
      result.click = { selector: selector, timestamp: null, position: null };
    } else {
      // No recorded click and no explicit selector — caller answers
      // no_click_recorded; do not fabricate a cause.
      result.click = null;
      return result;
    }

    if (!selector) {
      // A click was recorded but carried no selector — not enough to diagnose.
      return result;
    }

    // Unresolvable selector: report the gap; never diagnose a ghost element.
    var targetEl = null;
    try {
      targetEl = utils.resolveElement(selector);
    } catch (e) { /* resolution failed — leave targetEl null */ }
    if (!targetEl) {
      result.evidenceMissing = 'selector resolved to no element: ' + selector;
      return result;
    }

    result.element = window.__devtool.getElementInfo(selector);
    result.stacking = window.__devtool.getStacking(selector);
    result.container = window.__devtool.getContainer(selector);

    // Obstruction evidence: which element is actually hit-testable at the
    // click point (matching click only) or at the named element's center.
    var pt = null;
    if (position && typeof position.client_x === 'number' && typeof position.client_y === 'number') {
      pt = { x: position.client_x, y: position.client_y };
      result.hitTestPoint = 'click';
    } else {
      try {
        var r = utils.getRect(targetEl);
        if (r) {
          pt = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          result.hitTestPoint = 'center';
        }
      } catch (e) { /* rect unavailable — leave pt null */ }
    }
    if (pt) {
      try {
        var hit = pageDom.elementFromPoint(pt.x, pt.y);
        if (hit) {
          result.atPoint = { selector: utils.generateSelector(hit) };
          result.obstructed = !!(hit !== targetEl && !targetEl.contains(hit) && !hit.contains(targetEl));
        }
      } catch (e) { /* elementFromPoint failed — leave evidence absent */ }
    }

    return result;
  }

  return {
    diagnoseLayoutComposite: diagnoseLayoutComposite,
    diagnoseClick: diagnoseClick
  };
});
