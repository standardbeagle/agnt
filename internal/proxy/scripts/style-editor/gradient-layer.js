// The controls of one gradient layer: its settings, angle dial, position pad and stops.
window.__devtool_style_editor_part('gradient-layer', [
  'theme', 'state', 'color-values', 'gradient-values', 'kit'
], function(
  theme, state, colorValues, gradientValues, kit
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var GRADIENT_INTERPOLATION_OPTIONS = gradientValues.GRADIENT_INTERPOLATION_OPTIONS;

  // Inspect previews live. Redesign commits through the board adapter.
  function gradientStopBar(editorBox, currentLayers, layerIdx, selectedStopIdx, hooks) {
    var layer = currentLayers[layerIdx], isConic = layer.type === 'conic';
    var capturePreviewState = hooks.capture, previewLive = hooks.preview;
    function commit(next, prev, restore) {
      hooks.commit(next, prev, restore, selectedStopIdx);
    }
    var stopBarWrap = document.createElement('div');
    stopBarWrap.style.cssText = 'position: relative; padding: 12px;';

    var stopBar = document.createElement('div');
    stopBar.setAttribute('data-gradient-stop-bar', '1');
    var previewStops = [];
    for (var psi = 0; psi < layer.stops.length; psi++) {
      var ps = layer.stops[psi];
      if (ps.off) continue;
      if (previewStops.length && ps.hint) previewStops.push(ps.hint);
      previewStops.push(ps.color + (ps.pos ? ' ' + ps.pos : '') + (ps.pos2 ? ' ' + ps.pos2 : ''));
    }
    stopBar.style.cssText = [
      'position: relative',
      'height: 28px',
      'border-radius: 4px',
      'border: 1px solid ' + TOKENS.colors.border,
      'background: linear-gradient(90deg, ' + previewStops.join(', ') + '),' + ui.checker,
      'cursor: crosshair',
      'user-select: none'
    ].join(';');

    var enabledStops = layer.stops.filter(function(stop) { return !stop.off; }).length;
    var displayPcts = gradientValues.computeStopDisplayPercents(layer.stops, isConic);

    // Clicking empty space on the stop bar adds a stop
    stopBar.addEventListener('click', function(ev) {
      if (ev.target !== stopBar) return;
      ev.stopPropagation();
      var bRect = stopBar.getBoundingClientRect();
      var pct = bRect.width > 0
        ? colorValues.clampNum(Math.round(((ev.clientX - bRect.left) / bRect.width) * 100), 0, 100)
        : 50;
      var insertIdx = layer.stops.length;
      for (var si = 0; si < displayPcts.length; si++) {
        if (pct < displayPcts[si]) { insertIdx = si; break; }
      }
      var sampleStop = layer.stops[Math.max(0, insertIdx - 1)] || layer.stops[0];
      var newColor = sampleStop ? sampleStop.color : '#888888';
      var prev = gradientValues.cloneBackgroundLayers(currentLayers);
      var next = gradientValues.cloneBackgroundLayers(currentLayers);
      next[layerIdx].stops.splice(insertIdx, 0, { color: newColor, pos: pct + '%' });
      selectedStopIdx = insertIdx;
      commit(next, prev);
    });

    // Render colour hints (diamonds) and stop handles (single or double)
    function attachStopHandleDrag(handleEl, stopIdx, whichPos, startPct) {
      handleEl.addEventListener('pointerdown', function(ev) {
        ev.preventDefault();
        ev.stopPropagation();
        selectedStopIdx = stopIdx;
        var bRect = stopBar.getBoundingClientRect();
        var startX = ev.clientX;
        var startY = ev.clientY;
        var prevSnapshot = gradientValues.cloneBackgroundLayers(currentLayers);
        var restorePreview = capturePreviewState();
        var draftPct = Math.round(startPct);
        var moved = false;
        var removing = false;
        var canRemove = enabledStops > 2;

        function computePct(clientX) {
          if (bRect.width > 0) {
            return colorValues.clampNum(Math.round(((clientX - bRect.left) / bRect.width) * 100), 0, 100);
          }
          return colorValues.clampNum(Math.round(startPct + (clientX - startX)), 0, 100);
        }

        function isOffBar(clientY) {
          if (bRect.height > 0) {
            return clientY < bRect.top - 24 || clientY > bRect.bottom + 24;
          }
          return Math.abs(clientY - startY) > 36;
        }

        function buildDraftLayers() {
          var draft = gradientValues.cloneBackgroundLayers(prevSnapshot);
          var stList = draft[layerIdx].stops;
          if (removing && canRemove) {
            stList.splice(stopIdx, 1);
            if (stList.length > 0 && stList[0].hint) delete stList[0].hint;
          } else {
            stList[stopIdx][whichPos] = draftPct + '%';
          }
          return draft;
        }

        function cleanup() {
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          document.removeEventListener('pointercancel', onCancel);
          hooks.drag(null);
        }

        function onMove(me) {
          moved = true;
          draftPct = computePct(me.clientX);
          removing = canRemove && isOffBar(me.clientY);
          if (removing) {
            handleEl.setAttribute('data-gradient-stop-removing', '1');
            handleEl.style.opacity = '0.35';
          } else {
            handleEl.removeAttribute('data-gradient-stop-removing');
            handleEl.style.opacity = '1';
            handleEl.style.left = draftPct + '%';
          }
          previewLive(buildDraftLayers());
        }

        function onUp() {
          cleanup();
          if (!moved) {
            restorePreview();
            hooks.select(selectedStopIdx);
            return;
          }
          if (!removing && draftPct === Math.round(startPct)) {
            restorePreview();
            return;
          }
          var finalLayers = buildDraftLayers();
          if (removing && canRemove) {
            selectedStopIdx = Math.max(0, Math.min(selectedStopIdx, finalLayers[layerIdx].stops.length - 1));
          }
          commit(finalLayers, prevSnapshot, restorePreview);
        }

        function onCancel() {
          cleanup();
          restorePreview();
          handleEl.removeAttribute('data-gradient-stop-removing');
          handleEl.style.opacity = '1';
          handleEl.style.left = startPct + '%';
          hooks.reset();
        }

        hooks.drag(onCancel);
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onCancel);
      });
    }

    for (var si = 0; si < layer.stops.length; si++) {
      (function(stopObj, sIdx) {
        if (stopObj.off) return;
        var p1 = displayPcts[sIdx];
        var isSel = (sIdx === selectedStopIdx);

        // Colour hint diamond between stop (sIdx - 1) and sIdx
        if (sIdx > 0 && stopObj.hint) {
          var hintPct = gradientValues.parseStopPercent(stopObj.hint, isConic);
          if (hintPct === null) hintPct = (displayPcts[sIdx - 1] + p1) / 2;
          var diamond = document.createElement('div');
          diamond.setAttribute('data-gradient-hint', String(sIdx));
          diamond.title = 'Colour hint: ' + stopObj.hint;
          diamond.style.cssText = [
            'position: absolute',
            'left: ' + hintPct + '%',
            'top: -12px',
            'width: 24px',
            'height: 24px',
            'margin-left: -12px',
            'cursor: ew-resize',
            'box-sizing: border-box',
            'z-index: 2'
          ].join(';');
          var mark = diamond.appendChild(document.createElement('span'));
          mark.style.cssText = 'position:absolute;inset:7px;transform:rotate(45deg);background:white;border:1.5px solid ' + TOKENS.colors.primary;
          diamond.addEventListener('click', function(ev) { ev.stopPropagation(); });
          diamond.addEventListener('pointerdown', function(ev) {
            ev.preventDefault();
            ev.stopPropagation();
            var bRect = stopBar.getBoundingClientRect();
            var startX = ev.clientX;
            var startY = ev.clientY;
            var prevSnapshot = gradientValues.cloneBackgroundLayers(currentLayers);
            var restorePreview = capturePreviewState();
            var draftPct = Math.round(hintPct);
            var moved = false;
            var removingHint = false;

            function cleanup() {
              document.removeEventListener('pointermove', onMove);
              document.removeEventListener('pointerup', onUp);
              document.removeEventListener('pointercancel', onCancel);
              hooks.drag(null);
            }
            function buildDraft() {
              var d = gradientValues.cloneBackgroundLayers(prevSnapshot);
              if (removingHint) delete d[layerIdx].stops[sIdx].hint;
              else d[layerIdx].stops[sIdx].hint = draftPct + '%';
              return d;
            }
            function onMove(me) {
              moved = true;
              draftPct = bRect.width > 0
                ? colorValues.clampNum(Math.round(((me.clientX - bRect.left) / bRect.width) * 100), 0, 100)
                : colorValues.clampNum(Math.round(hintPct + (me.clientX - startX)), 0, 100);
              removingHint = bRect.height > 0
                ? (me.clientY < bRect.top - 24 || me.clientY > bRect.bottom + 24)
                : (Math.abs(me.clientY - startY) > 36);
              diamond.style.left = draftPct + '%';
              diamond.style.opacity = removingHint ? '0.35' : '1';
              previewLive(buildDraft());
            }
            function onUp() {
              cleanup();
              if (!moved) { restorePreview(); return; }
              commit(buildDraft(), prevSnapshot, restorePreview);
            }
            function onCancel() {
              cleanup();
              restorePreview();
              diamond.style.left = hintPct + '%';
              diamond.style.opacity = '1';
              hooks.reset();
            }
            hooks.drag(onCancel);
            document.addEventListener('pointermove', onMove);
            document.addEventListener('pointerup', onUp);
            document.addEventListener('pointercancel', onCancel);
          });
          stopBar.appendChild(diamond);
        }

        function makeHandle(pctVal, handleNum, posField) {
          var h = document.createElement('div');
          h.setAttribute('data-gradient-stop', String(sIdx));
          h.setAttribute('data-gradient-stop-handle', String(handleNum));
          h.setAttribute('data-gradient-stop-selected', isSel ? 'true' : 'false');
          h.title = stopObj.color + (stopObj[posField] ? ' ' + stopObj[posField] : '');
          h.style.cssText = [
            'position: absolute',
            'left: ' + pctVal + '%',
            'bottom: -12px',
            'width: 24px',
            'height: 24px',
            'margin-left: -12px',
            'display:flex;align-items:center;justify-content:center',
            'cursor: grab',
            'box-sizing: border-box',
            'z-index: ' + (isSel ? '3' : '2')
          ].join(';');
          var dot = h.appendChild(document.createElement('span'));
          dot.style.cssText = 'width:12px;height:12px;border-radius:50%;box-shadow:0 0 0 1px #8795a8;background:' +
            stopObj.color + ';border:2px solid ' + (isSel ? TOKENS.colors.primary : '#fff');
          if (isSel) dot.style.boxShadow = '0 0 0 2px #6366f1';
          h.addEventListener('click', function(ev) {
            ev.stopPropagation();
            selectedStopIdx = sIdx;
            hooks.select(selectedStopIdx);
          });
          attachStopHandleDrag(h, sIdx, posField, pctVal);
          return h;
        }

        stopBar.appendChild(makeHandle(p1, 1, 'pos'));

        // Double-position stop renders a second handle for the same stop
        if (stopObj.pos2) {
          var p2 = gradientValues.parseStopPercent(stopObj.pos2, isConic);
          if (p2 === null) p2 = p1;
          stopBar.appendChild(makeHandle(p2, 2, 'pos2'));
        }
      })(layer.stops[si], si);
    }

    stopBarWrap.appendChild(stopBar);
    editorBox.appendChild(stopBarWrap);

    return displayPcts;
  }

  // The pad laid over the selected element to place a gradient's centre. Returns
  // the pad, or null when there is no element or gradient to place.
  function gradientCrosshair(layerIndex, hooks) {
    var target = state.selectedElement;
    if (!target || !target.isConnected) return null;
    var layer = hooks.layers()[layerIndex];
    if (!layer || layer.kind !== 'gradient') return null;

    var rect = target.getBoundingClientRect();
    var cs = getComputedStyle(target);
    var bl = parseFloat(cs.borderLeftWidth) || 0;
    var bt = parseFloat(cs.borderTopWidth) || 0;
    var br = parseFloat(cs.borderRightWidth) || 0;
    var bb = parseFloat(cs.borderBottomWidth) || 0;
    var padLeft = rect.left + bl;
    var padTop = rect.top + bt;
    var padW = Math.max(1, rect.width - bl - br);
    var padH = Math.max(1, rect.height - bt - bb);

    var chEl = document.createElement('div');
    chEl.setAttribute('data-gradient-crosshair', '1');
    chEl.style.cssText = [
      'position: fixed',
      'left: ' + padLeft + 'px',
      'top: ' + padTop + 'px',
      'width: ' + padW + 'px',
      'height: ' + padH + 'px',
      'z-index: ' + (SE_Z.panel + 1),
      'cursor: crosshair',
      'border: 1px dashed ' + TOKENS.colors.primary,
      'background: rgba(99, 102, 241, 0.06)',
      'box-sizing: border-box'
    ].join(';');

    var curPct = gradientValues.parsePositionToPercent(layer.position);
    var dot = document.createElement('div');
    dot.setAttribute('data-gradient-crosshair-dot', '1');
    dot.style.cssText = [
      'position: absolute',
      'width: 12px',
      'height: 12px',
      'margin-left: -6px',
      'margin-top: -6px',
      'border-radius: 50%',
      'border: 2px solid ' + TOKENS.colors.primary,
      'background: #ffffff',
      'left: ' + curPct.x + '%',
      'top: ' + curPct.y + '%',
      'pointer-events: none',
      'box-sizing: border-box'
    ].join(';');
    chEl.appendChild(dot);

    function coordsToPct(clientX, clientY) {
      var xp = colorValues.clampNum(Math.round(((clientX - padLeft) / padW) * 100), 0, 100);
      var yp = colorValues.clampNum(Math.round(((clientY - padTop) / padH) * 100), 0, 100);
      return { x: xp, y: yp, text: xp + '% ' + yp + '%' };
    }

    chEl.addEventListener('pointerdown', function(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var prevSnapshot = gradientValues.cloneBackgroundLayers(hooks.layers());
      var restorePreview = hooks.capture();
      var latest = coordsToPct(ev.clientX, ev.clientY);

      function applyLive(p) {
        dot.style.left = p.x + '%';
        dot.style.top = p.y + '%';
        var live = gradientValues.cloneBackgroundLayers(prevSnapshot);
        if (live[layerIndex]) live[layerIndex].position = p.text;
        hooks.preview(live);
      }

      applyLive(latest);

      function cleanup() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        hooks.dragEnd(onCancel);
      }

      function onMove(me) {
        latest = coordsToPct(me.clientX, me.clientY);
        applyLive(latest);
      }

      function onUp(ue) {
        cleanup();
        if (typeof ue.clientX === 'number' && typeof ue.clientY === 'number') {
          latest = coordsToPct(ue.clientX, ue.clientY);
        }
        var finalLayers = gradientValues.cloneBackgroundLayers(prevSnapshot);
        if (finalLayers[layerIndex]) finalLayers[layerIndex].position = latest.text;
        hooks.commit(finalLayers, prevSnapshot, restorePreview);
      }

      function onCancel() {
        cleanup();
        restorePreview();
        var origPct = gradientValues.parsePositionToPercent(prevSnapshot[layerIndex] ? prevSnapshot[layerIndex].position : '');
        dot.style.left = origPct.x + '%';
        dot.style.top = origPct.y + '%';
        hooks.reset();
      }

      hooks.drag(onCancel);
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
    });

    var mountRoot = window.__devtoolGetMountRoot ? window.__devtoolGetMountRoot() : document.body;
    mountRoot.appendChild(chEl);
    return chEl;
  }

  // hooks.commit and the callbacks get the layers as they were when the drag began.
  function gradientAngleDial(degValue, dataAttr, hooks, onLiveDeg, onCommitDeg) {
    var dial = document.createElement('div');
    dial.setAttribute(dataAttr, '1');
    dial.title = 'Drag to set angle';
    dial.style.cssText = [
      'position: relative',
      'width: 28px',
      'height: 28px',
      'border-radius: 50%',
      'border: 1px solid ' + TOKENS.colors.border,
      'background: ' + TOKENS.colors.surface,
      'cursor: grab',
      'flex-shrink: 0',
      'user-select: none',
      'box-sizing: border-box'
    ].join(';');

    var hand = document.createElement('div');
    hand.style.cssText = [
      'position: absolute',
      'left: 50%',
      'top: 2px',
      'width: 2px',
      'height: 11px',
      'margin-left: -1px',
      'background: ' + TOKENS.colors.primary,
      'transform-origin: 50% 11px',
      'transform: rotate(' + degValue + 'deg)',
      'pointer-events: none'
    ].join(';');
    dial.appendChild(hand);

    dial.addEventListener('pointerdown', function(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var prevSnapshot = gradientValues.cloneBackgroundLayers(hooks.layers());
      var restorePreview = hooks.capture();
      var rect = dial.getBoundingClientRect();
      var cx = rect.width > 0 ? rect.left + rect.width / 2 : ev.clientX;
      var cy = rect.height > 0 ? rect.top + rect.height / 2 : ev.clientY;
      var draftDeg = degValue;
      var moved = false;

      function angleFromEvent(e) {
        var dx = e.clientX - cx;
        var dy = e.clientY - cy;
        if (dx === 0 && dy === 0) return draftDeg;
        return Math.round(((Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360);
      }

      function cleanup() {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        hooks.dragEnd(onCancel);
      }

      function onMove(me) {
        moved = true;
        draftDeg = angleFromEvent(me);
        hand.style.transform = 'rotate(' + draftDeg + 'deg)';
        onLiveDeg(draftDeg, prevSnapshot);
      }

      function onUp(ue) {
        cleanup();
        if (moved) {
          draftDeg = angleFromEvent(ue);
          onCommitDeg(draftDeg, prevSnapshot, restorePreview);
        } else {
          restorePreview();
        }
      }

      function onCancel() {
        cleanup();
        restorePreview();
        hand.style.transform = 'rotate(' + degValue + 'deg)';
        hooks.reset();
      }

      hooks.drag(onCancel);
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
    });

    return dial;
  }

  // Type, repeat, angle, shape, size, position and colour space of one layer.
  function gradientLayerSettings(editorBox, layerIdx, hooks) {
    var layer = hooks.layers()[layerIdx];
    var layerBar = document.createElement('div');
    layerBar.style.cssText = ui.row + 'flex-wrap:wrap';
    var typeSel = ui.segmented(['Linear', 'Radial', 'Conic'], layer.type.charAt(0).toUpperCase() + layer.type.slice(1), function(v) {
      var nt = v.toLowerCase();
      if (nt === layer.type) return;
      hooks.closeCrosshair();
      var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
      var next = gradientValues.cloneBackgroundLayers(hooks.layers());
      var l = next[layerIdx];
      l.type = nt;
      l.angle = nt === 'linear' ? '180deg' : '';
      l.shape = '';
      l.size = '';
      l.position = '';
      l.from = '';
      hooks.commit(next, prev);
    });
    typeSel.setAttribute('data-gradient-type', '1');
    layerBar.appendChild(typeSel);

    var repBtn = document.createElement('button');
    repBtn.type = 'button';
    repBtn.setAttribute('data-gradient-repeating', '1');
    repBtn.setAttribute('aria-pressed', layer.repeating ? 'true' : 'false');
    repBtn.textContent = 'Repeat';
    repBtn.style.cssText = ui.control + 'cursor:pointer;' + (layer.repeating ? 'background:' + TOKENS.colors.primaryDark + ';color:white' : '');
    repBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
      var next = gradientValues.cloneBackgroundLayers(hooks.layers());
      next[layerIdx].repeating = !next[layerIdx].repeating;
      hooks.commit(next, prev);
    });
    layerBar.appendChild(repBtn);

    editorBox.appendChild(layerBar);

    function angleInput(key, degrees) {
      var angle = layer[key] || '';
      var match = /^([+-]?(?:[0-9]*\.)?[0-9]+)(deg|turn|grad|rad)$/i.exec(angle);
      var unit = match ? match[2].toLowerCase() : 'deg';
      var value = match ? Number(match[1]) : degrees;
      var field = ui.field({
        label: key, value: value, unit: unit, units: Object.keys(ui.turns),
        onUnit: function(u) {
          if (unit === u) return;
          var next = gradientValues.cloneBackgroundLayers(hooks.layers());
          next[layerIdx][key] = ui.convertUnit(value, unit, u) + u;
          hooks.commit(next, hooks.layers());
        }
      });
      field.unit = unit;
      field.input.step = unit === 'deg' ? '1' : 'any';
      return field;
    }

    // Type-specific controls row
    var paramsRow = document.createElement('div');
    paramsRow.style.cssText = 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;';

    if (layer.type === 'linear') {
      var curDeg = gradientValues.gradientAngleToDeg(layer.angle);
      var angleField = angleInput('angle', curDeg);
      var angleNum = angleField.input;
      angleNum.setAttribute('data-gradient-angle-input', '1');

      var dial = gradientAngleDial(
        curDeg,
        'data-gradient-angle-dial',
        hooks,
        function(deg, prevSnap) {
          angleNum.value = String(ui.convertUnit(deg, 'deg', angleField.unit));
          var live = gradientValues.cloneBackgroundLayers(prevSnap);
          if (live[layerIdx]) live[layerIdx].angle = deg + 'deg';
          hooks.preview(live);
        },
        function(deg, prevSnap, restorePreview) {
          var next = gradientValues.cloneBackgroundLayers(prevSnap);
          if (next[layerIdx]) next[layerIdx].angle = deg + 'deg';
          hooks.commit(next, prevSnap, restorePreview);
        }
      );

      function commitAngleNum() {
        var v = parseFloat(angleNum.value);
        if (isNaN(v)) {
          angleNum.value = String(ui.convertUnit(curDeg, 'deg', angleField.unit));
          return;
        }
        var nextAngle = (angleField.unit === 'deg' ? Math.round(v) : v) + angleField.unit;
        if (nextAngle === layer.angle) return;
        var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
        var next = gradientValues.cloneBackgroundLayers(hooks.layers());
        next[layerIdx].angle = nextAngle;
        hooks.commit(next, prev);
      }
      angleNum.addEventListener('change', commitAngleNum);
      angleNum.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); commitAngleNum(); }
      });

      paramsRow.appendChild(dial);
      angleField.style.maxWidth = '96px';
      paramsRow.appendChild(angleField);
      if (/^to\s/i.test(layer.angle)) paramsRow.appendChild(ui.caption(layer.angle));
    } else if (layer.type === 'radial') {
      var shapeSel = document.createElement('select');
      shapeSel.setAttribute('data-gradient-shape', '1');
      shapeSel.style.cssText = ui.control + 'flex:1 1 90px';
      var shapes = [
        { value: '', label: 'Shape (auto)' },
        { value: 'ellipse', label: 'ellipse' },
        { value: 'circle', label: 'circle' }
      ];
      for (var shi = 0; shi < shapes.length; shi++) {
        var sopt = document.createElement('option');
        sopt.value = shapes[shi].value;
        sopt.textContent = shapes[shi].label;
        if ((layer.shape || '') === shapes[shi].value) sopt.selected = true;
        shapeSel.appendChild(sopt);
      }
      shapeSel.addEventListener('change', function() {
        var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
        var next = gradientValues.cloneBackgroundLayers(hooks.layers());
        next[layerIdx].shape = shapeSel.value;
        hooks.commit(next, prev);
      });
      paramsRow.appendChild(shapeSel);

      var sizeSel = document.createElement('select');
      sizeSel.setAttribute('data-gradient-size', '1');
      sizeSel.style.cssText = ui.control + 'flex:1 1 90px';
      var sizes = ['', 'farthest-corner', 'closest-side', 'closest-corner', 'farthest-side'];
      if (layer.size && sizes.indexOf(layer.size) === -1) sizes.push(layer.size);
      for (var szi = 0; szi < sizes.length; szi++) {
        var zopt = document.createElement('option');
        zopt.value = sizes[szi];
        zopt.textContent = sizes[szi] || 'Size (auto)';
        if ((layer.size || '') === sizes[szi]) zopt.selected = true;
        sizeSel.appendChild(zopt);
      }
      sizeSel.addEventListener('change', function() {
        var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
        var next = gradientValues.cloneBackgroundLayers(hooks.layers());
        next[layerIdx].size = sizeSel.value;
        hooks.commit(next, prev);
      });
      paramsRow.appendChild(sizeSel);
    } else if (layer.type === 'conic') {
      var curFrom = layer.from ? gradientValues.gradientAngleToDeg(layer.from) : 0;
      var fromField = angleInput('from', curFrom);
      var fromNum = fromField.input;
      fromNum.setAttribute('data-gradient-from-input', '1');

      var fromDial = gradientAngleDial(
        curFrom,
        'data-gradient-from-dial',
        hooks,
        function(deg, prevSnap) {
          fromNum.value = String(ui.convertUnit(deg, 'deg', fromField.unit));
          var live = gradientValues.cloneBackgroundLayers(prevSnap);
          if (live[layerIdx]) live[layerIdx].from = deg + 'deg';
          hooks.preview(live);
        },
        function(deg, prevSnap, restorePreview) {
          var next = gradientValues.cloneBackgroundLayers(prevSnap);
          if (next[layerIdx]) next[layerIdx].from = deg + 'deg';
          hooks.commit(next, prevSnap, restorePreview);
        }
      );

      function commitFromNum() {
        var v = parseFloat(fromNum.value);
        if (isNaN(v)) {
          fromNum.value = String(ui.convertUnit(curFrom, 'deg', fromField.unit));
          return;
        }
        var nextFrom = (fromField.unit === 'deg' ? Math.round(v) : v) + fromField.unit;
        if (nextFrom === layer.from) return;
        var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
        var next = gradientValues.cloneBackgroundLayers(hooks.layers());
        next[layerIdx].from = nextFrom;
        hooks.commit(next, prev);
      }
      fromNum.addEventListener('change', commitFromNum);
      fromNum.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); commitFromNum(); }
      });

      var fromLbl = document.createElement('span');
      fromLbl.textContent = 'from';
      fromLbl.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.textMuted + ';';
      paramsRow.appendChild(fromLbl);
      paramsRow.appendChild(fromDial);
      paramsRow.appendChild(fromField);
    }

    // Position + on-page crosshair for radial & conic
    if (layer.type === 'radial' || layer.type === 'conic') {
      var posInput = document.createElement('input');
      posInput.type = 'text';
      posInput.value = layer.position || '';
      posInput.placeholder = '50% 50%';
      posInput.setAttribute('data-gradient-position-input', '1');
      posInput.style.cssText = ui.control + 'flex:1 1 90px';
      function commitPosInput() {
        var nv = String(posInput.value || '').trim();
        if (nv === (layer.position || '')) return;
        var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
        var next = gradientValues.cloneBackgroundLayers(hooks.layers());
        next[layerIdx].position = nv;
        hooks.commit(next, prev);
      }
      posInput.addEventListener('change', commitPosInput);
      posInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); commitPosInput(); }
      });

      var chBtn = document.createElement('button');
      chBtn.type = 'button';
      chBtn.setAttribute('data-gradient-crosshair-btn', '1');
      chBtn.textContent = '\u2316';
      chBtn.title = 'Set position on page';
      chBtn.style.cssText = ui.control + 'width:28px;padding:0;cursor:pointer';
      chBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        hooks.toggleCrosshair(layerIdx);
      });

      paramsRow.appendChild(posInput);
      paramsRow.appendChild(chBtn);
    }

    editorBox.appendChild(paramsRow);

    // Interpolation menu (CSS Color 4 spaces)
    var interpRow = document.createElement('div');
    interpRow.style.cssText = 'display: flex; align-items: center; gap: 6px;';
    var interpLbl = document.createElement('span');
    interpLbl.textContent = 'Space';
    interpLbl.style.cssText = 'font-size: 11px; color: ' + TOKENS.colors.textMuted + '; flex-shrink: 0;';
    var interpSel = document.createElement('select');
    interpSel.setAttribute('data-gradient-interpolation', '1');
    interpSel.style.cssText = ui.control + 'flex:1';
    var hasCurrentInterp = false;
    for (var ii = 0; ii < GRADIENT_INTERPOLATION_OPTIONS.length; ii++) {
      var optDef = GRADIENT_INTERPOLATION_OPTIONS[ii];
      var iopt = document.createElement('option');
      iopt.value = optDef.value;
      iopt.textContent = optDef.label;
      if ((layer.interpolation || '') === optDef.value) {
        iopt.selected = true;
        hasCurrentInterp = true;
      }
      interpSel.appendChild(iopt);
    }
    if (!hasCurrentInterp && layer.interpolation) {
      var customOpt = document.createElement('option');
      customOpt.value = layer.interpolation;
      customOpt.textContent = layer.interpolation;
      customOpt.selected = true;
      interpSel.appendChild(customOpt);
    }
    interpSel.addEventListener('change', function() {
      var nv = interpSel.value;
      if (nv === (layer.interpolation || '')) return;
      var prev = gradientValues.cloneBackgroundLayers(hooks.layers());
      var next = gradientValues.cloneBackgroundLayers(hooks.layers());
      next[layerIdx].interpolation = nv;
      hooks.commit(next, prev);
    });
    interpRow.appendChild(interpLbl);
    interpRow.appendChild(interpSel);
    interpRow.style.flex = '1 1 110px';
    (layer.type === 'linear' ? paramsRow : editorBox).appendChild(interpRow);
  }

  return {
    gradientStopBar: gradientStopBar,
    gradientCrosshair: gradientCrosshair,
    gradientLayerSettings: gradientLayerSettings
  };
});
