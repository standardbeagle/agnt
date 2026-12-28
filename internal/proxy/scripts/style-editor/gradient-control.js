// The background-image row and its gradient editor.
window.__devtool_style_editor_part('gradient-control', [
  'theme', 'state', 'gradient-values', 'kit', 'panel-place', 'edit-scope', 'visual-guards',
  'color-picker', 'shadow-control', 'gradient-layer', 'value-controls', 'attachments'
], function(
  theme, state, gradientValues, kit, panelPlace, editScope, visualGuards, colorPicker, shadowControl,
  gradientLayer, valueControls, attachments
) {
  'use strict';

  var PANEL_NARROW_THRESHOLD = theme.PANEL_NARROW_THRESHOLD;
  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var cssApi = visualGuards.cssApi;

  function makeGradientGuardOpts() {
    return {
      parse: function(s) { return cssApi.parseBackgroundImage(s); },
      serialise: function(m) { return cssApi.serialiseBackgroundImage(m); },
      equals: function(a, b) { return gradientValues.gradientModelsEqual(a, b); },
      pickSentinel: gradientValues.pickGradientSentinel,
      rejectNotice: 'the browser rejected this gradient value'
    };
  }

  // Keep the full description for assistive technology and live panel resizing.
  function updateGradientLabel(label) {
    var full = label.dataset.gradientSummary || label.textContent;
    label.dataset.gradientSummary = full;
    var card = label.closest('[data-ui-kit=card]');
    var compact = card ? (card.offsetWidth || state.panelWidth - 28) < 260 : state.panelWidth < PANEL_NARROW_THRESHOLD;
    label.textContent = compact ? full.replace(/ stops$/, '') : full;
  }

  function buildGradientTextFallbackRow(value, noticeText, onChange) {
    var fallbackWrap = document.createElement('div');
    fallbackWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';
    fallbackWrap.appendChild(valueControls.TextInput(value, onChange));
    if (noticeText) {
      var notice = document.createElement('div');
      notice.setAttribute('data-gradient-notice', '1');
      notice.setAttribute('role', 'alert');
      notice.textContent = noticeText;
      notice.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      fallbackWrap.appendChild(notice);
    }
    return fallbackWrap;
  }

  function GradientControl(property, value, onChange) {
    var guardOpts = makeGradientGuardOpts();
    var el = state.selectedElement;

    if (el) {
      var initialGuard = visualGuards.runVisualOpenGuard(el, property, guardOpts);
      if (!initialGuard.ok) {
        return buildGradientTextFallbackRow(value, initialGuard.notice, onChange);
      }
    } else if (!cssApi.parseBackgroundImage(value)) {
      return buildGradientTextFallbackRow(value, 'this value cannot be edited visually; edit it as text', onChange);
    }

    var lastApplied = String(value || '').trim();
    if (!lastApplied) lastApplied = 'none';

    var outer = document.createElement('div');
    outer.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';

    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0'
    ].join(';');

    var input = document.createElement('input');
    input.type = 'text';
    input.value = lastApplied;
    input.title = lastApplied;
    input.setAttribute('data-gradient-input', '1');
    input.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'outline: none',
      'flex: 1',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var gradBtn = document.createElement('button');
    gradBtn.type = 'button';
    gradBtn.setAttribute('data-gradient-button', '1');
    gradBtn.setAttribute('aria-haspopup', 'dialog');
    gradBtn.setAttribute('aria-expanded', 'false');
    gradBtn.textContent = '\u25D0 \u25BE';
    gradBtn.title = 'Edit ' + property;
    gradBtn.style.cssText = [
      'font-size: 11px',
      'font-weight: 500',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 6px',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap',
      'line-height: 1.4'
    ].join(';');

    wrap.appendChild(input);
    wrap.appendChild(gradBtn);
    outer.appendChild(wrap);

    var rowNoticeEl = null;
    function setRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      rowNoticeEl = null;
      if (!msg) return;
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-gradient-notice', '1');
      rowNoticeEl.setAttribute('role', 'alert');
      rowNoticeEl.textContent = msg;
      rowNoticeEl.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'line-height: 1.3',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      outer.appendChild(rowNoticeEl);
    }

    function downgradeToTextRow(noticeMsg) {
      valueControls.fallbackToCSS(gradBtn);
      setRowNotice(noticeMsg);
    }

    function commitTypedGradient() {
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v) {
        input.value = lastApplied;
        return;
      }
      lastApplied = v;
      input.title = v;
      if (typeof onChange === 'function') {
        onChange(v, { commitStep: true });
      }
    }

    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      commitTypedGradient();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedGradient();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    var openPopover = null;
    var outsideDownHandler = null;
    var openColorMenu = null;
    var crosshairOverlay = null;
    var activeDragCancel = null;

    function closeColorMenu() {
      if (!openColorMenu) return;
      var cm = openColorMenu;
      openColorMenu = null;
      if (cm.parentNode) cm.parentNode.removeChild(cm);
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-gradient-color');
      }
    }

    function closeCrosshair() {
      if (!crosshairOverlay) return;
      var ch = crosshairOverlay;
      crosshairOverlay = null;
      if (ch.parentNode) ch.parentNode.removeChild(ch);
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-gradient-crosshair');
      }
    }

    function closeGradientPopover(restoreFocus) {
      closeColorMenu();
      closeCrosshair();
      if (typeof activeDragCancel === 'function') {
        activeDragCancel();
        activeDragCancel = null;
      }
      if (!openPopover) return;
      if (openPopover._closeUnitMenu) openPopover._closeUnitMenu(false);
      var p = openPopover;
      openPopover = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-gradient-editor');
      }
      gradBtn.setAttribute('aria-expanded', 'false');
      if (state.activeMenuCloser === closeGradientPopover) {
        state.activeMenuCloser = null;
      }
      if (state.activeGradientRefresh === refreshOpenPopover) {
        state.activeGradientRefresh = null;
      }
      if (restoreFocus && typeof gradBtn.focus === 'function') {
        try { gradBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    var currentLayers = [];
    var selectedLayerIdx = -1;
    var selectedStopIdx = -1;
    var renderBodyFn = null;
    var popoverNoticeEl = null;

    // Preserve off layers and stops in the editor, outside the guarded CSS model.
    function activeImage(layers) {
      var active = gradientValues.cloneBackgroundLayers(layers).filter(function(l) { return !l.off; });
      active.forEach(function(l) {
        if (!l.stops) return;
        l.stops = l.stops.filter(function(stop) { return !stop.off; });
        if (l.stops.length) delete l.stops[0].hint;
      });
      return { layers: active };
    }
    function loadImage(parsed) {
      var saved = shadowControl.getSavedShadowModel(state.selectedElement, property, editScope.editScopeLabel());
      var loaded = saved && saved.kind === 'image' && gradientValues.gradientModelsEqual(activeImage(saved.layers), parsed)
        ? saved.layers : gradientValues.cloneBackgroundLayers(parsed.layers);
      return loaded;
    }

    function ensureSelectedIndices() {
      if (selectedLayerIdx < 0 || selectedLayerIdx >= currentLayers.length ||
          (currentLayers[selectedLayerIdx].kind !== 'gradient') || currentLayers[selectedLayerIdx].off) {
        selectedLayerIdx = -1;
        for (var i = 0; i < currentLayers.length; i++) {
          if (currentLayers[i].kind !== 'gradient') continue;
          selectedLayerIdx = i;
          if (!currentLayers[i].off) break;
        }
      }
      if (selectedLayerIdx >= 0) {
        var stops = currentLayers[selectedLayerIdx].stops || [];
        if (!stops[selectedStopIdx] || stops[selectedStopIdx].off) {
          selectedStopIdx = -1;
        }
      } else {
        selectedStopIdx = -1;
      }
    }

    function refreshOpenPopover(prop) {
      if (prop && prop !== property) return;
      if (!openPopover || !state.selectedElement) return;
      var s0 = visualGuards.readVisualSourceValue(state.selectedElement, property);
      var parsed = guardOpts.parse(s0);
      if (!parsed) {
        closeGradientPopover(false);
        return;
      }
      currentLayers = loadImage(parsed);
      ensureSelectedIndices();
      lastApplied = cssApi.serialiseBackgroundImage(parsed);
      input.value = lastApplied;
      input.title = lastApplied;
      if (typeof renderBodyFn === 'function') renderBodyFn();
    }

    function showPopoverNotice(msg) {
      if (popoverNoticeEl) {
        popoverNoticeEl.textContent = msg;
        popoverNoticeEl.style.display = msg ? 'block' : 'none';
      }
      if (msg) {
        var toast = window.__devtool_toast;
        if (toast && typeof toast.show === 'function') {
          try { toast.show({ group: 'inspect', type: 'warning', title: property, message: msg }); } catch (e) { /* ignore */ }
        }
      }
    }

    function openGradientPopover() {
      if (openPopover) {
        closeGradientPopover(true);
        return;
      }
      if (typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var curEl = state.selectedElement;
      var parsedInitial = null;
      var openNotice = '';
      if (curEl) {
        var guard = visualGuards.runVisualOpenGuard(curEl, property, guardOpts);
        if (!guard.ok) {
          downgradeToTextRow(guard.notice);
          return;
        }
        parsedInitial = guard.parsed;
        openNotice = guard.notice || '';
      } else {
        parsedInitial = cssApi.parseBackgroundImage(lastApplied);
        if (!parsedInitial) {
          downgradeToTextRow('this value cannot be edited visually; edit it as text');
          return;
        }
      }

      currentLayers = loadImage(parsedInitial);
      selectedLayerIdx = -1;
      selectedStopIdx = -1;
      ensureSelectedIndices();

      var popover = document.createElement('div');
      popover.setAttribute('data-gradient-editor', '1');
      popover.setAttribute('data-gradient-property', property);
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', property + ' editor');
      popover.tabIndex = -1;
      var hdrActions = ui.popover(popover, property, closeGradientPopover);
      var addBtn = hdrActions.appendChild(ui.button('+ Add gradient'));
      addBtn.setAttribute('data-gradient-add', '1');
      addBtn.style.height = '24px';

      // Notice banner
      popoverNoticeEl = document.createElement('div');
      popoverNoticeEl.setAttribute('data-gradient-editor-notice', '1');
      popoverNoticeEl.setAttribute('role', 'alert');
      popoverNoticeEl.style.cssText = [
        'display: ' + (openNotice ? 'block' : 'none'),
        'padding: 5px 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: #fef2f2',
        'border: 1px solid ' + TOKENS.colors.error,
        'color: ' + TOKENS.colors.error,
        'font-size: 11px',
        'line-height: 1.35',
        'flex-shrink: 0'
      ].join(';');
      popoverNoticeEl.textContent = openNotice;
      popover.appendChild(popoverNoticeEl);

      // Scrollable body
      var bodyEl = ui.body(popover);
      bodyEl.setAttribute('data-gradient-body', '1');

      function capturePreviewState() {
        var target = state.selectedElement;
        var scopeLabel = editScope.editScopeLabel();
        var origInlineVal = target ? target.style.getPropertyValue(property) : '';
        var origInlinePrio = target ? target.style.getPropertyPriority(property) : '';
        var origScopedVal = (target && scopeLabel !== 'inline') ? editScope.getScopedValue(target, scopeLabel, property) : '';
        return function restorePreview() {
          if (!target) return;
          if (scopeLabel !== 'inline') {
            editScope.setScopedValue(target, scopeLabel, property, origScopedVal);
          } else {
            if (origInlineVal) target.style.setProperty(property, origInlineVal, origInlinePrio);
            else target.style.removeProperty(property);
          }
        };
      }

      function previewLive(layersSnapshot) {
        var target = state.selectedElement;
        if (!target || !target.isConnected) return;
        var out = cssApi.serialiseBackgroundImage(activeImage(layersSnapshot));
        var scopeLabel = editScope.editScopeLabel();
        if (scopeLabel !== 'inline') {
          editScope.setScopedValue(target, scopeLabel, property, out);
        } else {
          target.style.setProperty(property, out);
        }
        input.value = out;
        input.title = out;
      }

      function commitLayers(nextLayers, prevLayersSnapshot, restoreBeforeCommit) {
        var target = state.selectedElement;
        if (target && !target.isConnected) {
          showPopoverNotice('the element left the page');
          closeGradientPopover(false);
          attachments.attachPending();
          return false;
        }

        if (typeof restoreBeforeCommit === 'function') {
          restoreBeforeCommit();
        }

        var nextModel = activeImage(nextLayers);
        var out = cssApi.serialiseBackgroundImage(nextModel);

        if (target) {
          var emitRes = visualGuards.runVisualEmitGuard(target, property, nextModel, out, guardOpts);
          if (!emitRes.ok) {
            showPopoverNotice(emitRes.notice);
            currentLayers = gradientValues.cloneBackgroundLayers(prevLayersSnapshot);
            ensureSelectedIndices();
            renderBody();
            return false;
          }
          if (emitRes.notice) showPopoverNotice(emitRes.notice);
          else showPopoverNotice('');
        }

        currentLayers = gradientValues.cloneBackgroundLayers(nextLayers);
        ensureSelectedIndices();
        lastApplied = out;
        input.value = out;
        input.title = out;

        if (typeof onChange === 'function') {
          var options = { commitStep: true };
          if (nextLayers.some(function(l) { return l.off || (l.stops && l.stops.some(function(st) { return st.off; })); }) ||
              shadowControl.getSavedShadowModel(target, property, editScope.editScopeLabel())) {
            options.shadowModel = { kind: 'image', layers: nextLayers };
            options.prevShadowModel = { kind: 'image', layers: prevLayersSnapshot };
          }
          onChange(out, options);
        }
        renderBody();
        return true;
      }

      addBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        var prev = gradientValues.cloneBackgroundLayers(currentLayers);
        var next = gradientValues.cloneBackgroundLayers(currentLayers);
        next.push(gradientValues.makeDefaultGradientLayer(state.selectedElement));
        selectedLayerIdx = next.length - 1;
        selectedStopIdx = -1;
        commitLayers(next, prev);
      });

      function openStopColorMenu(anchorBtn, layerIndex, stopIndex) {
        closeColorMenu();
        var layer = currentLayers[layerIndex];
        if (!layer || layer.kind !== 'gradient' || !layer.stops[stopIndex]) return;
        var initialColor = layer.stops[stopIndex].color || '#000000';

        var menu = document.createElement('div');
        menu.setAttribute('data-gradient-color-menu', '1');
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', 'Gradient stop colour');
        menu.style.cssText = [
          'position: fixed',
          'z-index: ' + (SE_Z.panel + 2),
          'background: ' + TOKENS.colors.surface,
          'border: 1px solid ' + TOKENS.colors.border,
          'border-radius: ' + TOKENS.radius.sm,
          'box-shadow: 0 6px 20px rgba(0,0,0,0.2)',
          'padding: 8px',
          'width: 220px',
          'box-sizing: border-box'
        ].join(';');

        var cp = colorPicker.ColorPicker(initialColor, function(newColor) {
          var prev = gradientValues.cloneBackgroundLayers(currentLayers);
          var next = gradientValues.cloneBackgroundLayers(currentLayers);
          if (next[layerIndex] && next[layerIndex].stops && next[layerIndex].stops[stopIndex]) {
            next[layerIndex].stops[stopIndex].color = newColor;
            commitLayers(next, prev);
          }
        });
        menu.appendChild(cp);

        menu.addEventListener('keydown', function(e) {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeColorMenu();
            if (typeof anchorBtn.focus === 'function') {
              try { anchorBtn.focus(); } catch (err) { /* ignore */ }
            }
          }
        });

        var host = popover.parentNode || document.body;
        host.appendChild(menu);
        openColorMenu = menu;
        menu._closeMenu = closeColorMenu;
        panelPlace.placeMenu(anchorBtn, menu, state.panel);

        if (window.__devtoolOverlayStack) {
          window.__devtoolOverlayStack.push('style-editor-gradient-color', function() {
            closeColorMenu();
          });
        }
      }

      function toggleCrosshairForLayer(layerIndex) {
        if (crosshairOverlay) {
          closeCrosshair();
          return;
        }
        crosshairOverlay = gradientLayer.gradientCrosshair(layerIndex, layerHooks);
        if (crosshairOverlay && window.__devtoolOverlayStack) {
          window.__devtoolOverlayStack.push('style-editor-gradient-crosshair', function() {
            closeCrosshair();
          });
        }
      }

      var layerHooks = {
        layers: function() { return currentLayers; },
        capture: capturePreviewState, preview: previewLive, commit: commitLayers,
        drag: function(cancel) { activeDragCancel = cancel; },
        dragEnd: function(cancel) { if (activeDragCancel === cancel) activeDragCancel = null; },
        reset: function() { input.value = input.title = lastApplied; },
        closeCrosshair: closeCrosshair, toggleCrosshair: toggleCrosshairForLayer
      };

      function renderBody() {
        bodyEl.innerHTML = '';

        // Background URLs stay fixed. Mask URLs move with their settings.
        var slots = [], editorBox;
        currentLayers.forEach(function(l, idx) { if (l.kind === 'gradient') slots.push(idx); });
        function moveLayer(from, to) {
          closeCrosshair();
          var next = gradientValues.cloneBackgroundLayers(currentLayers);
          var gradients = slots.map(function(idx) { return next[idx]; });
          gradients.splice(to, 0, gradients.splice(from, 1)[0]);
          slots.forEach(function(idx, i) { next[idx] = gradients[i]; });
          selectedLayerIdx = slots[to];
          commitLayers(next, currentLayers);
        }
        var tabs = document.createElement('div');
        tabs.setAttribute('data-gradient-tabs', '1');
        tabs.style.cssText = ui.stack + 'flex:none';
        if (currentLayers.length) bodyEl.appendChild(tabs);
        currentLayers.forEach(function(l, idx) {
          if (l.kind !== 'gradient') {
            var chip = tabs.appendChild(ui.caption(l.raw || l.url || 'other'));
            chip.setAttribute('data-gradient-chip', idx);
            chip.setAttribute('data-gradient-chip-kind', l.kind);
            chip.title = chip.textContent;
            chip.style.cssText += ';font-family:' + ui.mono + ';overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            return;
          }
          var n = slots.indexOf(idx), selected = selectedLayerIdx === idx;
          var gradient = gradientValues.serialiseGradientLayer(l);
          var card = tabs.appendChild(ui.layerCard({
            title: gradientValues.gradientSummary(l),
            color: l.kind === 'url' ? '' : gradient,
            expanded: selected,
            grip: { index: n, count: slots.length, move: moveLayer },
            select: function() {
              closeCrosshair();
              selectedLayerIdx = idx;
              selectedStopIdx = -1;
              renderBody();
            },
            on: !l.off,
            toggle: function() {
              closeCrosshair();
              var next = gradientValues.cloneBackgroundLayers(currentLayers);
              next[idx].off = !l.off;
              selectedLayerIdx = idx;
              commitLayers(next, currentLayers);
            },
            remove: function() {
              closeCrosshair();
              var next = gradientValues.cloneBackgroundLayers(currentLayers);
              next.splice(idx, 1);
              selectedLayerIdx = -1;
              selectedStopIdx = -1;
              commitLayers(next, currentLayers);
            }
          }));
          card.label.setAttribute('aria-label', card.label.textContent);
          if (l.kind === 'gradient') updateGradientLabel(card.label);
          card.label.style.removeProperty('text-overflow');
          card.label.setAttribute('data-gradient-tab', idx);
          card.label.setAttribute('data-gradient-tab-active', String(selected));
          card.grip.setAttribute('data-gradient-layer-drag', idx);
          card.grip.setAttribute('data-gradient-layer-prev', '1');
          card.grip.setAttribute('data-gradient-layer-next', '1');
          card.toggle.setAttribute('data-gradient-layer-toggle', idx);
          card.removeButton.setAttribute('data-gradient-layer-remove', '1');
          if (selected) {
            card.setAttribute('data-gradient-layer-editor', idx);
            editorBox = card.body;
          }
        });

        // Empty state when no gradient layer exists
        if (selectedLayerIdx < 0 || !currentLayers[selectedLayerIdx] || currentLayers[selectedLayerIdx].kind !== 'gradient') {
          var empty = document.createElement('div');
          empty.setAttribute('data-gradient-empty', '1');
          empty.style.cssText = 'padding: 12px 6px; text-align: center; color: ' + TOKENS.colors.textMuted + '; font-size: 11px;';
          empty.textContent = 'No gradient layers. Click "+ Add gradient" to add one.';
          bodyEl.appendChild(empty);
          return;
        }

        var layerIdx = selectedLayerIdx;
        var layer = currentLayers[layerIdx];
        if (layer.off) return;
        gradientLayer.gradientLayerSettings(editorBox, layerIdx, layerHooks);

        var enabledStops = layer.stops.filter(function(stop) { return !stop.off; }).length;
        var displayPcts = gradientLayer.gradientStopBar(editorBox, currentLayers, layerIdx, selectedStopIdx, {
          capture: capturePreviewState, preview: previewLive,
          drag: layerHooks.drag, reset: layerHooks.reset,
          select: function(index) { selectedStopIdx = index; renderBody(); },
          commit: function(next, prev, restore, index) {
            selectedStopIdx = index;
            commitLayers(next, prev, restore);
          }
        });

        layer.stops.forEach(function(stop, index) {
          function editStop(edit) {
            var next = gradientValues.cloneBackgroundLayers(currentLayers);
            var stops = next[layerIdx].stops;
            edit(stops);
            delete stops[0].hint;
            commitLayers(next, currentLayers);
          }
          var card = editorBox.appendChild(ui.layerCard({
            title: stop.color + (stop.pos ? ' ' + stop.pos : ''), color: stop.color, on: !stop.off,
            expanded: selectedStopIdx === index,
            select: function() {
              selectedStopIdx = selectedStopIdx === index ? -1 : index;
              renderBody();
            },
            grip: { index: index, count: layer.stops.length, move: function(from, to) {
              selectedStopIdx = to;
              editStop(function(stops) { stops.splice(to, 0, stops.splice(from, 1)[0]); });
            } },
            toggle: function() {
              if (stop.off) selectedStopIdx = index;
              editStop(function(stops) { stops[index].off = !stop.off; });
            },
            remove: function() { editStop(function(stops) { stops.splice(index, 1); }); }
          }));
          card.setAttribute('data-gradient-stop-inspector', index);
          card.grip.setAttribute('data-gradient-stop-drag', index);
          card.removeButton.setAttribute('data-gradient-stop-remove', '1');
          card.toggle.setAttribute('data-gradient-stop-toggle', index);
          card.removeButton.disabled = card.toggle.disabled = !stop.off && enabledStops <= 2;
          if (card.toggle.disabled) {
            card.toggle.title = card.removeButton.title = 'A gradient needs at least two active stops';
            card.toggle.style.opacity = card.removeButton.style.opacity = '0.6';
          }
          var color = card.body.appendChild(ui.colorButton(stop.color, function(b) { openStopColorMenu(b, layerIdx, index); }));
          color.style.flex = 'none';
          color.setAttribute('data-gradient-color-btn', index);
          ['pos', 'pos2'].forEach(function(key) {
            if (key === 'pos2' && !stop.pos2) return;
            var pos = stop[key] || '';
            var match = /^([+-]?(?:[0-9]*\.)?[0-9]+)([a-z%]+)$/i.exec(pos);
            var unit = match ? match[2] : pos ? '' : '%';
            var max = ui.turns[unit] || 100;
            var value = match ? match[1] : pos || displayPcts[index];
            var wrap = card.body.appendChild(ui.sliderField({
              value: value, unit: unit, label: key === 'pos' ? 'Position' : 'End position',
              text: true, min: 0, max: max, step: max < 10 ? 0.01 : 0.1
            }));
            wrap.style.flex = 'none';
            var exact = wrap.field.input;
            exact.setAttribute('data-gradient-stop-pos', key === 'pos' ? '1' : '2');
            function commitPosition() {
              var v = exact.value.trim();
              if (v && isFinite(Number(v))) v += unit || '%';
              if (v === pos) return;
              editStop(function(stops) {
                if (v) stops[index][key] = v;
                else delete stops[index][key];
              });
            }
            var restore;
            function cancelPosition() {
              if (!restore) return;
              restore();
              restore = activeDragCancel = null;
              input.value = input.title = lastApplied;
              exact.value = wrap.slider.value = value;
              wrap.paint();
            }
            wrap.slider.oninput = function() {
              if (!restore) restore = capturePreviewState();
              activeDragCancel = cancelPosition;
              exact.value = wrap.slider.value;
              var draft = gradientValues.cloneBackgroundLayers(currentLayers);
              draft[layerIdx].stops[index][key] = exact.value + (unit || '%');
              previewLive(draft);
            };
            wrap.slider.onpointercancel = cancelPosition;
            wrap.slider.onchange = function() {
              var v = wrap.slider.value;
              cancelPosition();
              exact.value = v;
              commitPosition();
            };
            exact.onchange = commitPosition;
            exact.onkeydown = function(e) { if (e.key === 'Enter') { e.preventDefault(); commitPosition(); } };
          });
        });
      }

      renderBodyFn = renderBody;
      renderBody();

      popover.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (openColorMenu) {
            closeColorMenu();
          } else if (typeof activeDragCancel === 'function') {
            activeDragCancel();
          } else if (crosshairOverlay) {
            closeCrosshair();
          } else {
            closeGradientPopover(true);
          }
        }
      });
      popover._closeMenu = function() { closeGradientPopover(true); };

      var hostPanel = (gradBtn && gradBtn.closest && gradBtn.closest('#__devtool-style-panel')) ||
        (state.panel && gradBtn && state.panel.contains(gradBtn) ? state.panel : null);
      var popoverHost = hostPanel || (gradBtn && gradBtn.isConnected ? document.body : outer);
      popoverHost.appendChild(popover);

      openPopover = popover;
      state.activeMenuCloser = closeGradientPopover;
      state.activeGradientRefresh = refreshOpenPopover;
      gradBtn.setAttribute('aria-expanded', 'true');

      panelPlace.placeMenu(gradBtn, popover, hostPanel || state.panel);

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-gradient-editor', function() {
          if (openColorMenu) {
            closeColorMenu();
            return;
          }
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
            window.__devtoolOverlayStack.push('style-editor-gradient-editor', function() {
              closeGradientPopover(true);
            });
            return;
          }
          if (crosshairOverlay) {
            closeCrosshair();
            window.__devtoolOverlayStack.push('style-editor-gradient-editor', function() {
              closeGradientPopover(true);
            });
            return;
          }
          closeGradientPopover(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(popover) !== -1 || path.indexOf(gradBtn) !== -1 ||
              (openColorMenu && path.indexOf(openColorMenu) !== -1) ||
              (crosshairOverlay && path.indexOf(crosshairOverlay) !== -1)) {
            return;
          }
        } else if (popover.contains(e.target) || gradBtn.contains(e.target) ||
            (openColorMenu && openColorMenu.contains(e.target)) ||
            (crosshairOverlay && crosshairOverlay.contains(e.target))) {
          return;
        }
        closeGradientPopover(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    gradBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      openGradientPopover();
    });

    return outer;
  }

  return {
    updateGradientLabel: updateGradientLabel,
    GradientControl: GradientControl
  };
});
