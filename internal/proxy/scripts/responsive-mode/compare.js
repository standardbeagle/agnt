// The page before and after a fix, side by side.
window.__devtool_part('responsive-mode/compare', [
  'responsive-mode/stage', 'responsive-mode/widgets', 'responsive-mode/spill-view',
  'responsive-mode/headline', 'responsive-mode/overlays'
], function(
  stage, widgets, spillView, headline, overlays
) {
  'use strict';

  var Z_FRAME = 2147483601;
  function T() { return window.__devtoolTokens; }
  function V(k) {
    var t = T();
    return (t && t.vars && t.vars[k]) || 'currentColor';
  }
  function type(role) { var t = T(); return t ? t.typeCss(role) : ''; }
  function zAnnot() { var t = T(); return (t && t.z && t.z.highlight) || 2147483640; }

  // ---------------------------------------------------------------------------
  // Compare: the page as sent, frozen, over the live frame at the same width
  // and scroll. A sandboxed srcdoc frame: no scripts run in it.
  // ---------------------------------------------------------------------------

  function toggleCompare(on) {
    var s = stage.state.lastSent;
    var next = on === undefined ? !stage.state.comparing : !!on;
    if (next && (!s || !s.snapshot)) { return false; }
    stage.state.comparing = next;
    if (next) {
      var f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-same-origin');
      f.setAttribute('title', 'The page when sent');
      f.setAttribute('data-agnt-resp', 'compare-frame');
      f.srcdoc = s.snapshot.html;
      f.addEventListener('load', function() {
        try { f.contentWindow.scrollTo(s.snapshot.scrollX, s.snapshot.scrollY); } catch (e) { /* sandboxed */ }
      });
      widgets.getMountRoot().appendChild(f);
      stage.state.compareEl = f;
      var tag = widgets.el('div', 'position: fixed; z-index: ' + (zAnnot() + 1) + '; padding: 2px 8px; border-radius: 6px; ' + type('control') +
        ' font-weight: 700; background: ' + V('warningFg') + '; color: ' + V('onTone') + '; pointer-events: none; font-variant-numeric: tabular-nums;',
        'When sent · ' + s.pageWidth + 'px page');
      tag.setAttribute('data-agnt-resp', 'compare-tag');
      widgets.getMountRoot().appendChild(tag);
      f._tag = tag;
      placeCompare();
    } else if (stage.state.compareEl) {
      widgets.removeNode(stage.state.compareEl._tag);
      widgets.removeNode(stage.state.compareEl);
      stage.state.compareEl = null;
    }
    overlays.renderOverlays();
    spillView.renderSpill();
    headline.renderHeadline();
    return stage.state.comparing;
  }

  function placeCompare() {
    var f = stage.state.compareEl;
    var L = stage.state.layout;
    if (!f || !L) { return; }
    f.style.cssText = 'position: fixed; left: ' + L.left + 'px; top: ' + L.top + 'px; width: ' + L.width + 'px; height: ' + L.height + 'px;' +
      ' border: 0; border-radius: 10px; background: #fff; transform-origin: 0 0; transform: ' + (L.scale < 1 ? 'scale(' + L.scale + ')' : 'none') + ';' +
      ' z-index: ' + Z_FRAME + '; pointer-events: none;';
    if (f._tag) { f._tag.style.left = (L.left + 8) + 'px'; f._tag.style.top = (L.top + 8) + 'px'; }
  }

  return {
    toggleCompare: toggleCompare,
    placeCompare: placeCompare
  };
});
