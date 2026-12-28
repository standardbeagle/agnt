// Grid tracks drawn on the page, with handles for tracks and gaps.
window.__devtool_style_editor_part('grid-overlay', [
  'theme', 'grid-values', 'kit', 'edit-scope', 'visual-guards'
], function(
  theme, gridValues, kit, editScope, visualGuards
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var ui = kit.ui;
  var GRID_OVERLAY_MAX_TRACKS = gridValues.GRID_OVERLAY_MAX_TRACKS;
  var cssApi = visualGuards.cssApi;

  function createGridOverlay(property, readOnly, isRtl, capped) {
    var ov = document.createElement('div');
    ov.setAttribute('data-grid-overlay', '1');
    ov.setAttribute('data-grid-overlay-property', property);
    ov.setAttribute('data-grid-overlay-readonly', readOnly ? '1' : '0');
    ov.setAttribute('data-grid-overlay-rtl', isRtl ? '1' : '0');
    if (capped) ov.setAttribute('data-grid-overlay-capped', '1');
    ov.style.cssText = [
      'position: fixed',
      'left: 0',
      'top: 0',
      'width: 0',
      'height: 0',
      'z-index: ' + SE_Z.overlay,
      'pointer-events: none'
    ].join(';');
    return ov;
  }

  var autoPlacementReason = 'Place is unavailable because auto-repeat changes grid line numbers with the available space.';

  // The tracks drawn on the page while the grid popover is open, with handles
  // that drag a track boundary or a gap.
  function gridTrackOverlay(property, selectedElement, board, popover, hooks) {
    var isRows = property === 'grid-template-rows';
    var gapProp = isRows ? 'row-gap' : 'column-gap';
    var gridOverlay = null, gridNotice = null;

    function remove() {
      if (gridNotice) gridNotice.remove();
      gridNotice = null;
      if (!gridOverlay) return;
      var ov = gridOverlay;
      gridOverlay = null;
      if (ov.parentNode) ov.parentNode.removeChild(ov);
    }

    function render() {
      remove();
      if (board.handlesLocked) return;
      var target = selectedElement;
      if (!target || !target.isConnected) return;

      var cs = getComputedStyle(target);
      var resolved = gridValues.parseResolvedTrackSizes(cs.getPropertyValue(property));
      var expanded = gridValues.expandTrackList(hooks.model());
      var isRtl = !isRows && (String(cs.direction || '').toLowerCase() === 'rtl');
      var dirSign = isRtl ? -1 : 1;

      var rect = board.canvas.rect(target);
      function axis(event) { return board.canvas.point(event)[isRows ? 1 : 0]; }
      function effBorder(side) {
        var bs = String(cs['border' + side + 'Style'] || '').toLowerCase();
        if (!bs || bs === 'none' || bs === 'hidden') return 0;
        return parseFloat(cs['border' + side + 'Width']) || 0;
      }
      var bl = effBorder('Left');
      var bt = effBorder('Top');
      var br = effBorder('Right');
      var bb = effBorder('Bottom');
      var pl = parseFloat(cs.paddingLeft) || 0;
      var pt = parseFloat(cs.paddingTop) || 0;
      var pr = parseFloat(cs.paddingRight) || 0;
      var pb = parseFloat(cs.paddingBottom) || 0;

      var contentLeft = rect.left + bl + pl;
      var contentRight = rect.right - br - pr;
      var contentTop = rect.top + bt + pt;
      var contentW = Math.max(0, contentRight - contentLeft);
      var contentH = Math.max(0, (rect.bottom - bb - pb) - contentTop);
      var containerAxisSize = isRows ? contentH : contentW;

      var gapPx = gridValues.readResolvedGapPx(target, gapProp);

      var readOnly = false;
      var overlayNotice = '';
      var capped = false;
      var totalTracks = 0;

      if (hooks.model().kind === 'subgrid') {
        readOnly = true;
        overlayNotice = 'Read-only overlay: subgrid tracks cannot be dragged';
      } else if (hooks.model().items.some(function(item) { return item.off; })) {
        readOnly = true;
        overlayNotice = 'Read-only overlay: enable all tracks to drag boundaries';
      } else if (!expanded.expandable) {
        readOnly = true;
        overlayNotice = expanded.reason === 'auto-repeat'
          ? 'Read-only overlay: auto-fill/auto-fit tracks can only be edited in the list'
          : 'Read-only overlay: no explicit tracks';
      } else if (!resolved) {
        readOnly = true;
        overlayNotice = 'Read-only overlay: computed track sizes are unavailable';
      } else if (expanded.tracks.length !== resolved.length) {
        readOnly = true;
        overlayNotice = 'Read-only overlay: authored track count (' + expanded.tracks.length +
          ') does not match resolved explicit tracks (' + resolved.length + ')';
      }

      if (expanded.reason === 'auto-repeat' && resolved && (board || !editScope.isWidthScopeInactive())) {
        hooks.model().items.forEach(function(it) {
          if (typeof it.count === 'string' && !it.off)
            overlayNotice = it.count + ' · ' + resolved.length + (resolved.length === 1 ? ' track' : ' tracks') + ' at this width';
        });
      }
      if (resolved && resolved.length > 0) {
        totalTracks = resolved.length;
      } else if (expanded.expandable) {
        totalTracks = expanded.tracks.length;
      }

      var visibleCount = totalTracks;
      if (totalTracks > GRID_OVERLAY_MAX_TRACKS) {
        capped = true;
        visibleCount = GRID_OVERLAY_MAX_TRACKS;
        var capMsg = 'Overlay capped at ' + GRID_OVERLAY_MAX_TRACKS + ' of ' + totalTracks + ' tracks';
        overlayNotice = overlayNotice ? (overlayNotice + ' \u00B7 ' + capMsg) : capMsg;
      }

      var ov = createGridOverlay(property, readOnly, isRtl, capped);
      var autoPlacementBlocked = expanded.reason === 'auto-repeat';
      if (autoPlacementBlocked && !overlayNotice) overlayNotice = 'Auto repeat';

      if (overlayNotice) {
        var ovNotice = document.createElement('div');
        ovNotice.setAttribute('data-grid-overlay-notice', '1');
        ovNotice.textContent = overlayNotice;
        ovNotice.style.cssText = [
          'position: absolute',
          'z-index: 2',
          'box-sizing: border-box',
          'padding: 2px 6px',
          'font-size: 11px',
          'background: #1e293b',
          'color: #ffffff',
          'border-radius: 4px',
          'white-space: nowrap',
          'pointer-events: none'
        ].join(';');
        if (autoPlacementBlocked) {
          ovNotice.title = autoPlacementReason;
          ovNotice.style.pointerEvents = 'auto';
        }
        // Both the overlay and frame clip their contents. Use the
        // unscaled wrapper so a root grid can put its count below it.
        var wrapper = board.canvas.wrapper;
        var origin = wrapper.getBoundingClientRect(), gridBox = target.getBoundingClientRect();
        gridNotice = wrapper.appendChild(ovNotice);
        var above = gridBox.top - origin.top - ovNotice.offsetHeight;
        ovNotice.style.left = Math.max(0, gridBox.left - origin.left) + 'px';
        ovNotice.style.top = (above >= 0 ? above : gridBox.bottom - origin.top) + 'px';
      }

      // Compute visible track boxes when resolved pixel widths exist
      var trackSizes = resolved && resolved.length ? resolved : null;
      if (trackSizes && visibleCount > 0) {
        var boxes = [];
        var cursor = isRows ? contentTop : (isRtl ? contentRight : contentLeft);
        for (var i = 0; i < visibleCount; i++) {
          var sz = trackSizes[i];
          var box;
          if (isRows) {
            box = { left: contentLeft, top: cursor, width: Math.max(1, contentW), height: sz };
            cursor += sz + gapPx;
          } else if (isRtl) {
            box = { left: cursor - sz, top: contentTop, width: sz, height: Math.max(1, contentH) };
            cursor -= (sz + gapPx);
          } else {
            box = { left: cursor, top: contentTop, width: sz, height: Math.max(1, contentH) };
            cursor += sz + gapPx;
          }
          boxes.push(box);

          var tEl = document.createElement('div');
          tEl.setAttribute('data-grid-track-box', String(i));
          tEl.style.cssText = [
            'position: fixed',
            'left: ' + box.left + 'px',
            'top: ' + box.top + 'px',
            'width: ' + box.width + 'px',
            'height: ' + box.height + 'px',
            'border: 1px dashed rgba(99, 102, 241, 0.55)',
            'background: rgba(99, 102, 241, 0.05)',
            'box-sizing: border-box',
            'pointer-events: none'
          ].join(';');
          if (!readOnly && expanded.tracks[i]) {
            var pill = tEl.appendChild(ui.caption(gridValues.serialiseTrackSize(expanded.tracks[i].track)));
            pill.dataset.trackSize = '';
            pill.style.cssText += ';position:absolute;top:0;left:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 4px;background:#3730a3;color:white;border-radius:4px';
          }
          ov.appendChild(tEl);
        }

        // Boundaries and gap handles between track i and track i+1
        for (var b = 0; b < visibleCount - 1; b++) {
          (function(bIdx) {
            var bLeft = boxes[b];
            var bRight = boxes[bIdx + 1];

            var boundaryPos;
            var gapStart;
            var gapHitSize = Math.max(8, gapPx);
            if (isRows) {
              boundaryPos = bLeft.top + bLeft.height;
              gapStart = boundaryPos + (gapPx / 2) - (gapHitSize / 2);
            } else if (isRtl) {
              boundaryPos = bLeft.left;
              gapStart = (boundaryPos - (gapPx / 2)) - (gapHitSize / 2);
            } else {
              boundaryPos = bLeft.left + bLeft.width;
              gapStart = boundaryPos + (gapPx / 2) - (gapHitSize / 2);
            }

            // Boundary handle
            var bHandle = document.createElement('div');
            bHandle.setAttribute('data-grid-boundary', String(bIdx));

            var rule = null;
            if (!readOnly && expanded.expandable && expanded.tracks[bIdx] && expanded.tracks[bIdx + 1]) {
              rule = gridValues.evaluateBoundaryRule(
                expanded.tracks[bIdx].track,
                expanded.tracks[bIdx + 1].track,
                trackSizes[bIdx],
                trackSizes[bIdx + 1]
              );
            }

            if (readOnly) {
              bHandle.setAttribute('data-grid-boundary-readonly', '1');
              bHandle.setAttribute('data-grid-boundary-locked', '1');
              bHandle.title = overlayNotice;
            } else if (rule && rule.mode === 'locked') {
              bHandle.setAttribute('data-grid-boundary-locked', '1');
              bHandle.setAttribute('data-grid-lock-reason', rule.reason);
              bHandle.title = rule.message;
              var pad = document.createElement('span');
              pad.setAttribute('data-grid-padlock', '1');
              pad.textContent = '\uD83D\uDD12';
              pad.title = rule.message;
              pad.style.cssText = 'font-size: 10px; line-height: 1; background: #1e293b; color: #ffffff; padding: 1px 3px; border-radius: 3px; pointer-events: none;';
              bHandle.appendChild(pad);
              bHandle.addEventListener('click', function(ev) {
                ev.stopPropagation();
                hooks.notice(rule.message);
              });
            } else if (rule) {
              bHandle.setAttribute('data-grid-boundary-locked', '0');
              bHandle.setAttribute('data-grid-boundary-mode', rule.mode);
              bHandle.title = 'Drag to resize track boundary';
            }

            if (isRows) {
              bHandle.style.cssText = [
                'position: fixed',
                'left: ' + contentLeft + 'px',
                'top: ' + (boundaryPos - 3) + 'px',
                'width: ' + Math.max(8, contentW) + 'px',
                'height: 6px',
                'display: flex',
                'align-items: center',
                'justify-content: center',
                'cursor: ' + (readOnly || (rule && rule.mode === 'locked') ? 'not-allowed' : 'row-resize'),
                'background: ' + (readOnly ? 'rgba(100,116,139,0.35)' : (rule && rule.mode === 'locked' ? 'rgba(239,68,68,0.35)' : 'rgba(99,102,241,0.45)')),
                'pointer-events: auto'
              ].join(';');
            } else {
              bHandle.style.cssText = [
                'position: fixed',
                'left: ' + (boundaryPos - 3) + 'px',
                'top: ' + contentTop + 'px',
                'width: 6px',
                'height: ' + Math.max(8, contentH) + 'px',
                'display: flex',
                'align-items: center',
                'justify-content: center',
                'cursor: ' + (readOnly || (rule && rule.mode === 'locked') ? 'not-allowed' : 'col-resize'),
                'background: ' + (readOnly ? 'rgba(100,116,139,0.35)' : (rule && rule.mode === 'locked' ? 'rgba(239,68,68,0.35)' : 'rgba(99,102,241,0.45)')),
                'pointer-events: auto'
              ].join(';');
            }

            if (!readOnly && rule && rule.mode !== 'locked') {
              bHandle.addEventListener('pointerdown', function(ev) {
                ev.preventDefault();
                ev.stopPropagation();
                var startPos = axis(ev);
                var prevSnap = gridValues.cloneTrackModel(hooks.model());
                var restorePreview = hooks.capture(property);
                var latestDelta = 0;
                var strip = board.dragStrip(target, property + ' ' + hooks.lastApplied(), onCancel);

                function cleanup() {
                  document.removeEventListener('pointermove', onMove);
                  document.removeEventListener('pointerup', onUp);
                  document.removeEventListener('pointercancel', onCancel);
                  strip.end();
                  hooks.dragEnd(onCancel);
                }

                function onMove(mv) {
                  var curPos = axis(mv);
                  latestDelta = (curPos - startPos) * dirSign;
                  var res = gridValues.buildBoundaryDragResult(prevSnap, bIdx, rule, latestDelta, containerAxisSize, target);
                  if (res) {
                    var next = cssApi.serialiseTrackList(res.model);
                    hooks.preview(property, next);
                    strip.update(property + ' ' + hooks.lastApplied() + ' → ' + next);
                  }
                }

                function onUp(up) {
                  cleanup();
                  var curPos = axis(up);
                  var finalDelta = (curPos - startPos) * dirSign;
                  var res = gridValues.buildBoundaryDragResult(prevSnap, bIdx, rule, finalDelta, containerAxisSize, target);
                  if (!res || gridValues.trackModelsEqual(prevSnap, res.model)) {
                    restorePreview();
                    hooks.reset();
                    return;
                  }
                  hooks.commit(res.model, prevSnap, restorePreview, res.tracksNote);
                }

                function onCancel() {
                  cleanup();
                  restorePreview();
                  hooks.reset(gridValues.cloneTrackModel(prevSnap));
                }

                hooks.drag(onCancel);
                document.addEventListener('pointermove', onMove);
                document.addEventListener('pointerup', onUp);
                document.addEventListener('pointercancel', onCancel);
              });
            }

            ov.appendChild(bHandle);

            // Gap handle in each gap: minimum 8px hit width even at gap 0
            var gHandle = document.createElement('div');
            gHandle.setAttribute('data-grid-gap-handle', String(bIdx));
            gHandle.setAttribute('data-grid-gap-prop', gapProp);
            gHandle.title = 'Drag to adjust ' + gapProp;
            if (isRows) {
              gHandle.style.cssText = [
                'position: fixed',
                'left: ' + (contentLeft + Math.max(0, contentW / 2 - 20)) + 'px',
                'top: ' + gapStart + 'px',
                'width: 40px',
                'height: ' + gapHitSize + 'px',
                'cursor: ns-resize',
                'background: rgba(16, 185, 129, 0.35)',
                'border: 1px solid rgba(16, 185, 129, 0.7)',
                'border-radius: 3px',
                'box-sizing: border-box',
                'pointer-events: auto'
              ].join(';');
            } else {
              gHandle.style.cssText = [
                'position: fixed',
                'left: ' + gapStart + 'px',
                'top: ' + (contentTop + Math.max(0, contentH / 2 - 20)) + 'px',
                'width: ' + gapHitSize + 'px',
                'height: 40px',
                'cursor: ew-resize',
                'background: rgba(16, 185, 129, 0.35)',
                'border: 1px solid rgba(16, 185, 129, 0.7)',
                'border-radius: 3px',
                'box-sizing: border-box',
                'pointer-events: auto'
              ].join(';');
            }

            gHandle.addEventListener('pointerdown', function(ev) {
              ev.preventDefault();
              ev.stopPropagation();
              var startPos = axis(ev);
              var startGap = gridValues.readResolvedGapPx(target, gapProp);
              var restoreGap = hooks.capture(gapProp);
              var strip = board.dragStrip(target, gapProp + ' ' + startGap + 'px', onGapCancel);

              function cleanupGap() {
                strip.end();
                document.removeEventListener('pointermove', onGapMove);
                document.removeEventListener('pointerup', onGapUp);
                document.removeEventListener('pointercancel', onGapCancel);
                hooks.dragEnd(onGapCancel);
              }

              function calcGap(pos) {
                var delta = (pos - startPos) * dirSign;
                return Math.max(0, Math.round(startGap + delta));
              }

              function onGapMove(mv) {
                var nextG = calcGap(axis(mv));
                hooks.preview(gapProp, nextG + 'px');
                strip.update(gapProp + ' ' + startGap + 'px → ' + nextG + 'px');
              }

              function onGapUp(up) {
                cleanupGap();
                var nextG = calcGap(axis(up));
                restoreGap();
                if (nextG === Math.round(startGap)) return;
                // Always emit longhand (column-gap or row-gap); authoredSource names gap shorthand
                board.commit(gapProp, nextG + 'px');
                render();
              }

              function onGapCancel() {
                cleanupGap();
                restoreGap();
              }

              hooks.drag(onGapCancel);
              document.addEventListener('pointermove', onGapMove);
              document.addEventListener('pointerup', onGapUp);
              document.addEventListener('pointercancel', onGapCancel);
            });

            ov.appendChild(gHandle);
          })(b);
        }
      }

      ov.style.left = rect.left + 'px';
      ov.style.top = rect.top + 'px';
      ov.style.width = rect.width + 'px';
      ov.style.height = rect.height + 'px';
      board.overlayRoot.appendChild(ov);
      board.canvas.crop(ov, target);
      gridOverlay = ov;
      if (popover._syncGrid) popover._syncGrid();
    }

    return { render: render, remove: remove };
  }

  return {
    createGridOverlay: createGridOverlay,
    gridTrackOverlay: gridTrackOverlay
  };
});
