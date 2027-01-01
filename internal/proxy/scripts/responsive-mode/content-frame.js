// The frame that shows the page: reaching it, and putting a fix on it to try.
window.__devtool_part('responsive-mode/content-frame', [
  'responsive-mode/stage', 'responsive-mode/findings'
], function(
  stage, findings
) {
  'use strict';

  // responsiveContentSrc builds the URL for the device-preview iframe: the
  // current page with the content-frame marker appended, so the proxy serves it
  // UNWRAPPED (not as another chrome shell) and frames.js registers it as a
  // distinct content frame. A unique id per open keeps it addressable.
  function responsiveContentSrc() {
    var rid = 'resp-' + Date.now();
    var context = window.__devtool_context;
    var u = context.contentURL(context.cleanURL(window.location.href), rid);
    return u ? u.toString() : window.location.href;
  }

  function getContentFrame() {
    return window.__devtool_context.contentFrame();
  }

  // ---------------------------------------------------------------------------
  // Frame access
  // ---------------------------------------------------------------------------

  function frameWin() {
    try { return stage.state.iframe && stage.state.iframe.contentWindow; } catch (e) { return null; }
  }

  function frameDoc() {
    try { return stage.state.iframe && stage.state.iframe.contentDocument; } catch (e) { return null; }
  }

  function frameRoute() {
    try {
      var loc = frameWin().location;
      return loc.pathname + loc.search;
    } catch (e) { return ''; }
  }

  // ---------------------------------------------------------------------------
  // Preview fix: a persistent adopted sheet on the framed document that holds
  // the relaxation rule of every cause the user is trying. No DOM mutation;
  // detached around every real measurement; removed on close.
  // ---------------------------------------------------------------------------

  function causeKey(c) { return (c.selector || '') + '|' + (c.property || ''); }

  function triedList() {
    var out = [];
    for (var k in stage.state.tried) { if (stage.state.tried.hasOwnProperty(k)) { out.push(stage.state.tried[k]); } }
    out.sort(function(a, b) { return a.n - b.n; });
    return out;
  }

  function previewAttached() {
    var doc = frameDoc();
    if (!doc || !stage.state.previewSheet || stage.state.previewDoc !== doc) { return false; }
    var list = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
    return list.indexOf(stage.state.previewSheet) !== -1;
  }

  function detachPreview() {
    var doc = frameDoc();
    if (!previewAttached()) { return false; }
    try {
      var list = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
      doc.adoptedStyleSheets = list.filter(function(s) { return s !== stage.state.previewSheet; });
      return true;
    } catch (e) { return false; }
  }

  function attachPreview() {
    var doc = frameDoc();
    if (!doc || !stage.state.previewSheet || stage.state.previewDoc !== doc || previewAttached()) { return; }
    try {
      var list = Array.prototype.slice.call(doc.adoptedStyleSheets || []);
      doc.adoptedStyleSheets = list.concat([stage.state.previewSheet]);
    } catch (e) { console.error('[Responsive] could not apply the fix preview', e); }
  }

  // applyPreviewSheet makes the sheet hold exactly the tried causes. Returns
  // false (and says why in the console) when the page cannot take one.
  function applyPreviewSheet() {
    var doc = frameDoc();
    var win = frameWin();
    var list = triedList();
    if (!doc || !win) { return false; }
    if (!list.length) { detachPreview(); stage.state.preview = null; return true; }
    if (typeof win.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) {
      console.error('[Responsive] this browser cannot preview a fix (no constructed stylesheets)');
      return false;
    }
    if (!stage.state.previewSheet || stage.state.previewDoc !== doc) {
      try { stage.state.previewSheet = new win.CSSStyleSheet(); } catch (e) { return false; }
      stage.state.previewDoc = doc;
    }
    try {
      stage.state.previewSheet.replaceSync(list.map(function(t) { return t.selector + ' { ' + t.relax + ' }'; }).join('\n'));
    } catch (e) {
      console.error('[Responsive] fix preview rule rejected', e);
      return false;
    }
    attachPreview();
    return true;
  }

  function clearPreview() {
    detachPreview();
    stage.state.tried = {};
    stage.state.preview = null;
    stage.state.previewSheet = null;
    stage.state.previewDoc = null;
  }

  function togglePreview(c) {
    if (!c || !c.relax) { return false; }
    var k = causeKey(c);
    if (stage.state.tried[k]) { delete stage.state.tried[k]; } else {
      stage.state.tried[k] = { n: c.n, selector: c.selector, property: c.property, relax: c.relax, savesPx: c.savesPx };
    }
    if (!applyPreviewSheet()) { delete stage.state.tried[k]; }
    findings.captureShifts();
    return !!stage.state.tried[k];
  }

  return {
    responsiveContentSrc: responsiveContentSrc,
    getContentFrame: getContentFrame,
    frameWin: frameWin,
    frameDoc: frameDoc,
    frameRoute: frameRoute,
    causeKey: causeKey,
    triedList: triedList,
    detachPreview: detachPreview,
    attachPreview: attachPreview,
    clearPreview: clearPreview,
    togglePreview: togglePreview
  };
});
