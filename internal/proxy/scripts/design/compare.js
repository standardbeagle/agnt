// Comparing an alternative with the original.
window.__devtool_part('design/compare', [
  'design/design-state', 'design/alternatives-view', 'design/frame-preview'
], function(
  designState, alternativesView, framePreview
) {
  'use strict';

  function kit() { return window.__devtoolKit || null; }
  function tok() { return window.__devtoolTokens || null; }
  function reduceMotion() { try { return !!tok().motion().reduce; } catch (e) { return false; } }

  // ── Compare scrubber ────────────────────────────────────────────────────────
  // Inside the element's own box: the option stays in the real slot, the
  // original (rendered at the same width with the page CSS) lies over it,
  // clipped to the left of a draggable divider. Drag it, or use [ and ]
  // (10%) and the arrow keys on the focused divider; it springs to 0, 50 or
  // 100% when released within 8% of one. Holding O flips fully to the
  // original. Tags name each side.
  function showCompare() {
    var p = designState.state.panel, K = kit();
    if (!p) return;
    var clone = designState.state.swap && designState.state.swap.clone;
    p.cmp.textContent = '';
    if (!clone || designState.state.currentIndex === 0) { p.cmp.style.display = 'none'; return; }
    var w = (designState.state.origGeom && designState.state.origGeom.width) || Math.round(clone.getBoundingClientRect().width);
    var orig = designState.div('cmp-orig');
    orig.appendChild(framePreview.renderFrame(framePreview.buildPreviewDoc(0, 0, w), 1));
    var divider = designState.div('cmp-div');
    divider.tabIndex = 0;
    divider.setAttribute('role', 'slider');
    divider.setAttribute('aria-label', 'Compare the original with “' + alternativesView.altName(designState.state.currentIndex) + '”');
    divider.setAttribute('aria-valuemin', '0');
    divider.setAttribute('aria-valuemax', '100');
    var grip = designState.div('cmp-grip');
    if (K) grip.appendChild(K.icon('grip', 14));
    divider.appendChild(grip);
    var tl = designState.div('cmp-tag l'); tl.textContent = 'Original';
    var tr = designState.div('cmp-tag r'); tr.textContent = alternativesView.altName(designState.state.currentIndex);
    p.cmp.appendChild(orig); p.cmp.appendChild(divider); p.cmp.appendChild(tl); p.cmp.appendChild(tr);
    p.cmpOrig = orig; p.cmpDiv = divider;
    divider.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      try { divider.setPointerCapture(e.pointerId); } catch (er) { /* synthetic event */ }
      var move = function (ev) {
        var r = p.cmp.getBoundingClientRect();
        if (r.width > 0) setCompare((ev.clientX - r.left) / r.width * 100, false);
      };
      var up = function () {
        divider.removeEventListener('pointermove', move);
        divider.removeEventListener('pointerup', up);
        divider.removeEventListener('pointercancel', up);
        var v = designState.state.cmpPos;
        var snap = [0, 50, 100].filter(function (s) { return Math.abs(s - v) <= 8; })[0];
        if (snap != null) setCompare(snap, true);
      };
      divider.addEventListener('pointermove', move);
      divider.addEventListener('pointerup', up);
      divider.addEventListener('pointercancel', up);
    });
    divider.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        nudgeCompare(e.key === 'ArrowRight' ? 10 : -10);
      }
    });
    if (designState.state.cmpPos == null) designState.state.cmpPos = 50;
    p.cmp.style.display = 'block';
    positionCompare();
  }

  function hideCompare() {
    var p = designState.state.panel;
    if (!p || !p.cmp) return;
    p.cmp.style.display = 'none';
    p.cmp.textContent = '';
    p.cmpOrig = p.cmpDiv = null;
  }

  function positionCompare() {
    var p = designState.state.panel;
    if (!p || !p.cmpOrig) return;
    var clone = designState.state.swap && designState.state.swap.clone;
    if (!clone) return;
    var r = clone.getBoundingClientRect();
    var oh = (designState.state.origGeom && designState.state.origGeom.height) || r.height;
    var ow = (designState.state.origGeom && designState.state.origGeom.width) || r.width;
    p.cmp.style.left = r.left + 'px';
    p.cmp.style.top = r.top + 'px';
    p.cmp.style.width = r.width + 'px';
    p.cmp.style.height = Math.max(r.height, oh) + 'px';
    p.cmpOrig.style.width = ow + 'px';
    p.cmpOrig.style.height = oh + 'px';
    setCompare(designState.state.cmpPos == null ? 50 : designState.state.cmpPos, false);
  }

  function setCompare(pos, spring) {
    var p = designState.state.panel;
    pos = Math.max(0, Math.min(100, Math.round(pos)));
    if (!designState.state.holding) designState.state.cmpPos = pos;
    if (!designState.state.holding || pos !== 100) designState.state.cmpPrev = designState.state.cmpPos;
    if (!p || !p.cmpOrig) return;
    var springy = !!spring && !reduceMotion();
    p.cmpOrig.classList.toggle('spring', springy);
    p.cmpDiv.classList.toggle('spring', springy);
    p.cmpOrig.style.clipPath = 'inset(0 ' + (100 - pos) + '% 0 0)';
    p.cmpDiv.style.left = pos + '%';
    p.cmpDiv.setAttribute('aria-valuenow', String(pos));
    p.cmpDiv.setAttribute('aria-valuetext', pos + '% original');
  }

  function nudgeCompare(delta) {
    setCompare((designState.state.cmpPos == null ? 50 : designState.state.cmpPos) + delta, true);
  }

  return {
    showCompare: showCompare,
    hideCompare: hideCompare,
    positionCompare: positionCompare,
    setCompare: setCompare,
    nudgeCompare: nudgeCompare
  };
});
