// The box-shadow and text-shadow row and its editor.
window.__devtool_style_editor_part('shadow-control', [
  'theme', 'state', 'color-values', 'number-values', 'shadow-values', 'stylesheets', 'kit',
  'panel-place', 'change-ledger', 'edit-scope', 'visual-guards', 'color-picker', 'value-controls',
  'attachments'
], function(
  theme, state, colorValues, numberValues, shadowValues, stylesheets, kit, panelPlace, changeLedger,
  editScope, visualGuards, colorPicker, valueControls, attachments
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var cssApi = visualGuards.cssApi;

  function getSavedShadowModel(element, property, scopeLabel) {
    if (!element || !property) return null;
    var sc = scopeLabel || 'inline';
    for (var i = 0; i < state.shadowModels.length; i++) {
      var m = state.shadowModels[i];
      if (m.element === element && m.property === property && m.scope === sc) {
        return changeLedger.cloneEditorModel(m.layers);
      }
    }
    return null;
  }

  function setSavedShadowModel(element, property, scopeLabel, layers) {
    if (!element || !property) return;
    var sc = scopeLabel || 'inline';
    for (var i = 0; i < state.shadowModels.length; i++) {
      var m = state.shadowModels[i];
      if (m.element === element && m.property === property && m.scope === sc) {
        if (layers === null || layers === undefined) {
          state.shadowModels.splice(i, 1);
        } else {
          m.layers = changeLedger.cloneEditorModel(layers);
        }
        return;
      }
    }
    if (layers !== null && layers !== undefined) {
      state.shadowModels.push({ element: element, property: property, scope: sc, layers: changeLedger.cloneEditorModel(layers) });
    }
  }

  function defaultShadowColorForElement(element, board) {
    var textCol = '';
    if (element) {
      try { textCol = (board ? getComputedStyle(element) : stylesheets.rowStyle(element)).getPropertyValue('color').trim(); } catch (e) { textCol = ''; }
    }
    if (!board && !textCol && document.body) {
      try { textCol = getComputedStyle(document.body).getPropertyValue('color').trim(); } catch (e2) { textCol = ''; }
    }
    var parsed = colorValues.parseColor(textCol) || { r: 0, g: 0, b: 0, a: 1 };
    return 'rgba(' + parsed.r + ', ' + parsed.g + ', ' + parsed.b + ', 0.2)';
  }

  function makeDefaultShadowLayer(element, isTextShadow, board) {
    var col = defaultShadowColorForElement(element, board);
    if (isTextShadow) {
      return {
        id: shadowValues.nextShadowLayerId(),
        on: true,
        x: { value: 0, unit: '' },
        y: { value: 2, unit: 'px' },
        blur: { value: 4, unit: 'px' },
        color: col
      };
    }
    return {
      id: shadowValues.nextShadowLayerId(),
      on: true,
      inset: false,
      x: { value: 0, unit: '' },
      y: { value: 2, unit: 'px' },
      blur: { value: 4, unit: 'px' },
      spread: { value: 0, unit: '' },
      color: col
    };
  }

  // Reconstruct the full shadow layer list (active + off layers in their exact
  // positions, preserving ids) for (element, property, scope).
  function loadShadowLayersForSession(element, property, parsedActive, isTextShadow, board) {
    if (board) {
      var previous = board.shadowModel(property);
      return shadowValues.cloneShadowLayers(previous && shadowValues.shadowModelsEqual(previous.layers, parsedActive, isTextShadow) ?
        previous.layers : parsedActive.layers);
    }
    var scopeLabel = editScope.editScopeLabel();
    var saved = element ? getSavedShadowModel(element, property, scopeLabel) : null;
    if (saved && shadowValues.shadowModelsEqual(saved, parsedActive, isTextShadow)) {
      return saved;
    }

    // Merge active layers with any layersOff stored on the current change entry
    var active = parsedActive && parsedActive.layers ? shadowValues.cloneShadowLayers(parsedActive.layers) : [];
    var offList = null;
    for (var i = 0; i < state.changes.length; i++) {
      if (state.changes[i].property === property && state.changes[i].scope === scopeLabel) {
        if (state.changes[i].layersOff && state.changes[i].layersOff.length) {
          offList = state.changes[i].layersOff.slice();
        }
        break;
      }
    }
    if (!offList || offList.length === 0) {
      return active;
    }
    offList.sort(function(a, b) { return a.index - b.index; });
    var merged = active.slice();
    for (var oi = 0; oi < offList.length; oi++) {
      var off = offList[oi];
      var parsedOff = cssApi.parseShadow(off.css, isTextShadow);
      if (parsedOff && parsedOff.layers && parsedOff.layers.length > 0) {
        var offLayerObj = parsedOff.layers[0];
        offLayerObj.id = off.id || offLayerObj.id;
        offLayerObj.on = false;
        var pos = Math.max(0, Math.min(off.index, merged.length));
        merged.splice(pos, 0, offLayerObj);
      }
    }
    return merged;
  }

  function makeShadowGuardOpts(isTextShadow) {
    return {
      parse: function(s) { return cssApi.parseShadow(s, isTextShadow); },
      serialise: function(m) { return cssApi.serialiseShadow(m, isTextShadow); },
      equals: function(a, b) { return shadowValues.shadowModelsEqual(a, b, isTextShadow); }
    };
  }

  function buildShadowTextFallbackRow(value, noticeText, onChange) {
    var fallbackWrap = document.createElement('div');
    fallbackWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';
    fallbackWrap.appendChild(valueControls.TextInput(value, onChange));
    if (noticeText) {
      var notice = document.createElement('div');
      notice.setAttribute('data-shadow-notice', '1');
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

  function ShadowControl(property, value, onChange, board) {
    var session = board ? { selectedElement: board.selectedElement() } : state;
    var visual;
    var isTextShadow = property === 'text-shadow';
    var guardOpts = makeShadowGuardOpts(isTextShadow);
    var el = session.selectedElement;

    // Run open guard when we have a live element; otherwise validate parseability.
    if (el && !board) {
      var initialGuard = visualGuards.runVisualOpenGuard(el, property, guardOpts);
      if (!initialGuard.ok) {
        return buildShadowTextFallbackRow(value, initialGuard.notice, onChange);
      }
    } else if (!board && !cssApi.parseShadow(value, isTextShadow)) {
      return buildShadowTextFallbackRow(value, 'this value cannot be edited visually; edit it as text', onChange);
    }

    var lastApplied = String(value || '').trim();
    if (!board && !lastApplied) lastApplied = 'none';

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
    input.setAttribute('data-shadow-input', '1');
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

    var shadowBtn = document.createElement('button');
    shadowBtn.type = 'button';
    shadowBtn.setAttribute('data-shadow-button', '1');
    shadowBtn.setAttribute('aria-haspopup', 'dialog');
    shadowBtn.setAttribute('aria-expanded', 'false');
    shadowBtn.textContent = '\u25E7 \u25BE';
    shadowBtn.title = 'Edit ' + property;
    shadowBtn.style.cssText = [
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
    wrap.appendChild(shadowBtn);
    outer.appendChild(wrap);

    var rowNoticeEl = null;
    function setRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      rowNoticeEl = null;
      if (!msg) return;
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-shadow-notice', '1');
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
      if (board) return visual.panel().appendChild(ui.caption(noticeMsg));
      valueControls.fallbackToCSS(shadowBtn);
      setRowNotice(noticeMsg);
    }

    function commitTypedShadow() {
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v && !board) {
        input.value = lastApplied;
        return;
      }
      lastApplied = v;
      input.title = v;
      if (!board && session.selectedElement) {
        var parsedTyped = cssApi.parseShadow(v, isTextShadow);
        setSavedShadowModel(session.selectedElement, property, editScope.editScopeLabel(), parsedTyped ? parsedTyped.layers : null);
      }
      if (typeof onChange === 'function') {
        onChange(v, { commitStep: true });
      }
    }

    if (board) {
      input.setAttribute('aria-label', property);
      input.onchange = commitTypedShadow;
      outer.openEditor = function(bound) {
        visual = bound;
        openShadowPopover();
      };
    }
    input.addEventListener('focus', function() { input.style.borderColor = TOKENS.colors.primary; });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      if (!board) commitTypedShadow();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedShadow();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    var openPopover = null;
    var outsideDownHandler = null;
    var openColorMenu = null;
    var activeDragCancel = null;

    function closeColorMenu() {
      if (!openColorMenu) return;
      var cm = openColorMenu;
      openColorMenu = null;
      if (cm.parentNode) cm.parentNode.removeChild(cm);
      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-shadow-color');
      }
    }

    function closeShadowPopover(restoreFocus) {
      closeColorMenu();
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
      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-shadow-editor');
      }
      shadowBtn.setAttribute('aria-expanded', 'false');
      if (session.activeMenuCloser === closeShadowPopover) {
        session.activeMenuCloser = null;
      }
      if (session.activeShadowRefresh === refreshOpenPopover) {
        session.activeShadowRefresh = null;
      }
      if (restoreFocus && typeof shadowBtn.focus === 'function') {
        try { shadowBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    var currentLayers = [];
    var activeShadowId;
    var renderLayersFn = null;
    var popoverNoticeEl = null;

    function refreshOpenPopover(prop) {
      if (prop && prop !== property) return;
      if (!openPopover || !session.selectedElement) return;
      var s0 = visualGuards.readVisualSourceValue(session.selectedElement, property);
      var parsed = cssApi.parseShadow(s0, isTextShadow);
      if (!parsed) {
        closeShadowPopover(false);
        return;
      }
      currentLayers = loadShadowLayersForSession(session.selectedElement, property, parsed, isTextShadow);
      lastApplied = cssApi.serialiseShadow({ layers: currentLayers }, isTextShadow);
      input.value = lastApplied;
      input.title = lastApplied;
      if (typeof renderLayersFn === 'function') renderLayersFn();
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

    function openShadowPopover() {
      if (openPopover) {
        closeShadowPopover(true);
        return;
      }
      if (typeof session.activeMenuCloser === 'function') {
        session.activeMenuCloser(false);
      }

      var curEl = session.selectedElement;
      var parsedInitial = null;
      var openNotice = '';
      if (curEl) {
        var guard = (board ? visual.openGuard : visualGuards.runVisualOpenGuard)(curEl, property, guardOpts);
        if (!guard.ok) {
          downgradeToTextRow(guard.notice);
          return;
        }
        parsedInitial = guard.parsed;
        openNotice = guard.notice || '';
      } else {
        parsedInitial = cssApi.parseShadow(lastApplied, isTextShadow);
        if (!parsedInitial) {
          downgradeToTextRow('this value cannot be edited visually; edit it as text');
          return;
        }
      }

      currentLayers = loadShadowLayersForSession(curEl, property, parsedInitial, isTextShadow, board);
      if (!board && curEl) {
        setSavedShadowModel(curEl, property, editScope.editScopeLabel(), currentLayers);
      }

      var popover = document.createElement('div');
      popover.setAttribute('data-shadow-editor', '1');
      popover.setAttribute('data-shadow-property', property);
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', property + ' editor');
      popover.tabIndex = -1;
      var hdrActions = ui.popover(popover, property, closeShadowPopover);
      var addBtn = hdrActions.appendChild(ui.button('+ Add shadow'));
      addBtn.setAttribute('data-shadow-add', '1');
      addBtn.style.height = '24px';

      // Notice banner
      popoverNoticeEl = document.createElement('div');
      popoverNoticeEl.setAttribute('data-shadow-editor-notice', '1');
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

      // Layers container
      var listEl = ui.body(popover);
      listEl.setAttribute('data-shadow-list', '1');

      function previewLive(layersSnapshot) {
        var target = session.selectedElement;
        if (!target || !target.isConnected) return;
        var out = cssApi.serialiseShadow({ layers: layersSnapshot }, isTextShadow);
        var scopeLabel = board ? visual.scopeLabel() : editScope.editScopeLabel();
        if (scopeLabel !== 'inline') {
          editScope.setScopedValue(target, scopeLabel, property, out);
        } else {
          target.style.setProperty(property, out);
        }
        input.value = out;
        input.title = out;
      }

      function commitLayers(nextLayers, prevLayersSnapshot, restoreBeforeCommit) {
        var target = session.selectedElement;
        if (target && !target.isConnected) {
          showPopoverNotice('the element left the page');
          closeShadowPopover(false);
          if (!board) attachments.attachPending();
          return false;
        }

        // Restore live preview before emit guard + applyInlineStyleEdit so the
        // guard checks against the pre-drag state and history records the true
        // pre-drag value.
        if (typeof restoreBeforeCommit === 'function') {
          restoreBeforeCommit();
        }

        var nextModel = { layers: nextLayers };
        var out = cssApi.serialiseShadow(nextModel, isTextShadow);
        // Computed shadows often put the colour first. Restoring all
        // layers without other edits should restore that spelling too.
        var saved = board && board.shadowModel(property);
        if (saved && saved.original && guardOpts.equals(nextModel, guardOpts.parse(saved.original))) {
          out = saved.original;
        }

        if (target) {
          var emitRes = (board ? visual.emitGuard : visualGuards.runVisualEmitGuard)(target, property, nextModel, out, guardOpts);
          if (!emitRes.ok) {
            showPopoverNotice(emitRes.notice);
            // Revert UI to previous committed layers
            currentLayers = shadowValues.cloneShadowLayers(prevLayersSnapshot);
            renderLayers();
            return false;
          }
          if (emitRes.notice) showPopoverNotice(emitRes.notice);
          else showPopoverNotice('');
        }

        currentLayers = shadowValues.cloneShadowLayers(nextLayers);
        lastApplied = out;
        input.value = out;
        input.title = out;

        if (board) {
          currentLayers.forEach(function(layer, i) {
            if (layer.on && layer.id === activeShadowId) visual.expand(i);
          });
        }
        var layersOff = shadowValues.computeLayersOff(currentLayers, isTextShadow);
        if (typeof onChange === 'function') {
          onChange(out, {
            commitStep: true,
            layersOff: layersOff,
            shadowModel: shadowValues.cloneShadowLayers(currentLayers),
            prevShadowModel: shadowValues.cloneShadowLayers(prevLayersSnapshot)
          });
        }
        if (!board) renderLayers();
        return true;
      }

      addBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        var prev = shadowValues.cloneShadowLayers(currentLayers);
        var next = shadowValues.cloneShadowLayers(currentLayers);
        next.push(makeDefaultShadowLayer(session.selectedElement, isTextShadow, board));
        activeShadowId = next[next.length - 1].id;
        commitLayers(next, prev);
      });

      function openLayerColorMenu(anchorBtn, layerId) {
        closeColorMenu();
        var layerIdx = -1;
        for (var i = 0; i < currentLayers.length; i++) {
          if (currentLayers[i].id === layerId) { layerIdx = i; break; }
        }
        if (layerIdx < 0) return;
        var layer = currentLayers[layerIdx];
        var initialColor = layer.color || defaultShadowColorForElement(session.selectedElement, board);

        var menu = document.createElement('div');
        menu.setAttribute('data-shadow-color-menu', '1');
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', 'Shadow colour');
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

        function recolor(newColor) {
          var next = shadowValues.cloneShadowLayers(currentLayers);
          for (var li = 0; li < next.length; li++) {
            if (next[li].id === layerId) {
              next[li].color = newColor;
              break;
            }
          }
          return next;
        }
        var cp = colorPicker.ColorPicker(initialColor, function(newColor) {
          if (board) board.restore();
          commitLayers(recolor(newColor), currentLayers);
        }, board && {
          property: 'Shadow colour', resolved: board.resolved(initialColor),
          preview: function(color) {
            board.preview(property, cssApi.serialiseShadow({ layers: recolor(color) }, isTextShadow));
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
        if (board) visual.placeMenu(anchorBtn, menu);
        else panelPlace.placeMenu(anchorBtn, menu, session.panel);

        if (!board && window.__devtoolOverlayStack) {
          window.__devtoolOverlayStack.push('style-editor-shadow-color', function() {
            closeColorMenu();
          });
        }
      }

      function createLengthField(layer, fieldKey, labelText, minVal) {
        var lenObj = layer[fieldKey] || { value: 0, unit: '' };
        var box = document.createElement('div');
        box.style.cssText = 'display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0;';

        var lbl = box.appendChild(ui.caption(labelText));
        lbl.style.cssText += ';min-height:24px;line-height:24px;cursor:ew-resize;user-select:none;touch-action:none';
        lbl.title = labelText + ': drag to scrub (Esc to cancel)';
        var unit = lenObj.unit || 'px';
        var units = ['px', 'rem', 'em', 'vw', 'vh', 'ch'];
        if (units.indexOf(unit) < 0) units.push(unit);
        var row = box.appendChild(ui.field({
          board: visual, label: labelText, value: lenObj.value, unit: unit, units: units,
          onUnit: function(u) {
            if (u === unit) return;
            var next = shadowValues.cloneShadowLayers(currentLayers);
            next.forEach(function(item) {
              if (item.id === layer.id) item[fieldKey] = { value: numberValues.convertUnit(lenObj.value, unit, u, property, board), unit: u };
            });
            commitLayers(next, currentLayers);
          }
        }));
        row.style.flex = 'none';
        row.suffix.setAttribute('data-shadow-unit', fieldKey);
        var numInput = row.input;
        if (minVal != null) numInput.min = String(minVal);
        numInput.disabled = layer.on === false;
        numInput.setAttribute('data-shadow-field', fieldKey);
        numInput.setAttribute('data-shadow-layer-id', layer.id);

        function commitField() {
          var rawNum = parseFloat(numInput.value);
          if (isNaN(rawNum)) {
            numInput.value = String(lenObj.value);
            return;
          }
          if (minVal !== null && minVal !== undefined && rawNum < minVal) rawNum = minVal;
          numInput.value = String(rawNum);
          if (rawNum === lenObj.value) return;
          var prev = shadowValues.cloneShadowLayers(currentLayers);
          var next = shadowValues.cloneShadowLayers(currentLayers);
          for (var i = 0; i < next.length; i++) {
            if (next[i].id === layer.id) {
              var keptUnit = (next[i][fieldKey] && next[i][fieldKey].unit) ? next[i][fieldKey].unit : (rawNum === 0 ? '' : 'px');
              next[i][fieldKey] = { value: rawNum, unit: keptUnit };
              break;
            }
          }
          commitLayers(next, prev);
        }

        numInput.addEventListener('change', commitField);
        numInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitField();
          }
        });

        // Label drag scrub: live preview during pointermove, ONE history step on pointerup, Escape cancels
        lbl.addEventListener('pointerdown', function(ev) {
          if (layer.on === false) return;
          ev.preventDefault();
          ev.stopPropagation();
          var startX = ev.clientX;
          var startVal = lenObj.value;
          var startUnit = lenObj.unit || '';
          var prevSnapshot = shadowValues.cloneShadowLayers(currentLayers);
          var draftVal = startVal;
          var moved = false;

          var target = session.selectedElement;
          var scopeLabel = board ? visual.scopeLabel() : editScope.editScopeLabel();
          var origInlineVal = target ? target.style.getPropertyValue(property) : '';
          var origInlinePrio = target ? target.style.getPropertyPriority(property) : '';
          var origScopedVal = (target && scopeLabel !== 'inline') ? editScope.getScopedValue(target, scopeLabel, property) : '';

          function restorePreview() {
            if (!target) return;
            if (scopeLabel !== 'inline') {
              editScope.setScopedValue(target, scopeLabel, property, origScopedVal);
            } else {
              if (origInlineVal) target.style.setProperty(property, origInlineVal, origInlinePrio);
              else target.style.removeProperty(property);
            }
          }

          function cleanupDrag() {
            document.removeEventListener('pointermove', onMove);
            document.removeEventListener('pointerup', onUp);
            document.removeEventListener('pointercancel', onCancel);
            if (activeDragCancel === onCancel) activeDragCancel = null;
          }

          function onMove(me) {
            var dx = Math.round(me.clientX - startX);
            if (dx === 0 && !moved) return;
            moved = true;
            var nextVal = startVal + dx;
            if (minVal !== null && minVal !== undefined && nextVal < minVal) nextVal = minVal;
            draftVal = nextVal;
            numInput.value = String(draftVal);
            var live = shadowValues.cloneShadowLayers(prevSnapshot);
            for (var i = 0; i < live.length; i++) {
              if (live[i].id === layer.id) {
                live[i][fieldKey] = { value: draftVal, unit: startUnit || (draftVal === 0 ? '' : 'px') };
                break;
              }
            }
            previewLive(live);
          }

          function onUp() {
            cleanupDrag();
            if (!moved || draftVal === startVal) {
              restorePreview();
              return;
            }
            var finalLayers = shadowValues.cloneShadowLayers(prevSnapshot);
            for (var i = 0; i < finalLayers.length; i++) {
              if (finalLayers[i].id === layer.id) {
                finalLayers[i][fieldKey] = { value: draftVal, unit: startUnit || (draftVal === 0 ? '' : 'px') };
                break;
              }
            }
            commitLayers(finalLayers, prevSnapshot, restorePreview);
          }

          function onCancel() {
            cleanupDrag();
            restorePreview();
            numInput.value = String(startVal);
            input.value = lastApplied;
            input.title = lastApplied;
          }

          activeDragCancel = onCancel;
          document.addEventListener('pointermove', onMove);
          document.addEventListener('pointerup', onUp);
          document.addEventListener('pointercancel', onCancel);
        });

        return box;
      }

      function renderLayers() {
        listEl.innerHTML = '';
        if (!currentLayers.some(function(l) { return l.id === activeShadowId && l.on !== false; })) {
          var first = currentLayers.filter(function(l) { return l.on !== false; })[0];
          activeShadowId = first && first.id;
        }
        if (currentLayers.length === 0) {
          var empty = document.createElement('div');
          empty.setAttribute('data-shadow-empty', '1');
          empty.style.cssText = 'padding: 12px 6px; text-align: center; color: ' + TOKENS.colors.textMuted + '; font-size: 11px;';
          empty.textContent = 'No shadow layers. Click "+ Add shadow" to add one.';
          listEl.appendChild(empty);
          return;
        }

        for (var i = 0; i < currentLayers.length; i++) {
          (function(layer, idx) {
            var card = ui.layerCard({
              title: shadowValues.serialiseShadowLayer(layer, isTextShadow).replace(/(^| )0(?= |$)/g, '$10px')
                .replace(/ (?!inset)(?=[a-z#])/i, ' · '),
              expanded: layer.id === activeShadowId,
              select: function() {
                if (layer.on !== false && activeShadowId !== layer.id) {
                  activeShadowId = layer.id;
                  renderLayers();
                }
              },
              color: layer.token ? null : layer.color || 'currentColor',
              grip: { index: idx, count: currentLayers.length, move: function(from, to) {
                var next = shadowValues.cloneShadowLayers(currentLayers);
                next.splice(to, 0, next.splice(from, 1)[0]);
                commitLayers(next, currentLayers);
              } },
              on: layer.on !== false,
              toggle: function() {
                var next = shadowValues.cloneShadowLayers(currentLayers);
                next[idx].on = layer.on === false;
                if (next[idx].on) activeShadowId = layer.id;
                commitLayers(next, currentLayers);
              },
              remove: function() {
                var next = shadowValues.cloneShadowLayers(currentLayers);
                next.splice(idx, 1);
                commitLayers(next, currentLayers);
              }
            });
            card.setAttribute('data-shadow-layer', layer.id);
            card.setAttribute('data-shadow-on', String(layer.on !== false));
            card.grip.setAttribute('data-shadow-drag', layer.id);
            card.grip.setAttribute('data-shadow-up', layer.id);
            card.grip.setAttribute('data-shadow-down', layer.id);
            card.toggle.setAttribute('data-shadow-toggle', layer.id);
            card.removeButton.setAttribute('data-shadow-remove', layer.id);

            // Token layer chip (toggled/reordered/removed only; not field-edited)
            if (layer.token) {
              var resolvedVal = '';
              if (session.selectedElement) {
                try { resolvedVal = board ? board.tokens[layer.token] : stylesheets.rowStyle(session.selectedElement).getPropertyValue(layer.token).trim(); } catch (e) { resolvedVal = ''; }
              }
              var chip = document.createElement('div');
              chip.setAttribute('data-shadow-token-chip', layer.token);
              chip.style.cssText = [
                'display: flex',
                'flex-direction: column',
                'gap: 2px',
                'padding: 4px 6px',
                'border-radius: 4px',
                'border: 1px solid ' + TOKENS.colors.border,
                'background: ' + TOKENS.colors.surface,
                'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                'font-size: 11px'
              ].join(';');
              var chipName = document.createElement('span');
              chipName.style.cssText = 'color: ' + TOKENS.colors.primary + '; font-weight: 600;';
              chipName.textContent = shadowValues.serialiseShadowLayer(layer, isTextShadow);
              chip.appendChild(chipName);
              if (resolvedVal) {
                var chipResolved = document.createElement('span');
                chipResolved.setAttribute('data-shadow-token-resolved', '1');
                chipResolved.style.cssText = 'color: ' + TOKENS.colors.textMuted + '; font-size: 11px;';
                chipResolved.textContent = resolvedVal;
                chip.appendChild(chipResolved);
              }
              card.body.appendChild(chip);
            } else {
              // Fields row: x, y, blur, (spread for box-shadow)
              var fieldsRow = document.createElement('div');
              fieldsRow.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;';
              fieldsRow.appendChild(createLengthField(layer, 'x', 'X', null));
              fieldsRow.appendChild(createLengthField(layer, 'y', 'Y', null));
              fieldsRow.appendChild(createLengthField(layer, 'blur', 'Blur', 0));
              if (!isTextShadow) {
                fieldsRow.appendChild(createLengthField(layer, 'spread', 'Spread', null));
              }
              card.body.appendChild(fieldsRow);

              // Colour + Inset row
              var metaRow = document.createElement('div');
              metaRow.style.cssText = ui.row + 'flex-wrap:wrap;gap:6px';

              var colorBtn = ui.colorButton(layer.color || 'currentColor', function(b) { openLayerColorMenu(b, layer.id); });
              colorBtn.style.flex = '1 1 164px';
              colorBtn.setAttribute('data-shadow-color-btn', layer.id);
              metaRow.appendChild(colorBtn);
              if (!isTextShadow) {
                var inset = ui.segmented(['Outset', 'Inset'], layer.inset ? 'Inset' : 'Outset', function(v) {
                  var next = shadowValues.cloneShadowLayers(currentLayers);
                  next[idx].inset = v === 'Inset';
                  commitLayers(next, currentLayers);
                });
                inset.lastChild.setAttribute('data-shadow-inset', layer.id);
                metaRow.appendChild(inset);
              }
              card.body.appendChild(ui.caption('Color'));
              card.body.appendChild(metaRow);
            }

            listEl.appendChild(card);
          })(currentLayers[i], i);
        }
      }

      renderLayersFn = renderLayers;
      renderLayers();

      popover.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (openColorMenu) {
            closeColorMenu();
          } else if (typeof activeDragCancel === 'function') {
            activeDragCancel();
          } else {
            closeShadowPopover(true);
          }
        }
      });
      popover._closeMenu = function() { closeShadowPopover(true); };

      var hostPanel = board ? visual.panel() : (shadowBtn && shadowBtn.closest && shadowBtn.closest('#__devtool-style-panel')) ||
        (session.panel && shadowBtn && session.panel.contains(shadowBtn) ? session.panel : null);
      var popoverHost = hostPanel || (shadowBtn && shadowBtn.isConnected ? document.body : outer);
      popoverHost.appendChild(popover);

      openPopover = popover;
      session.activeMenuCloser = closeShadowPopover;
      session.activeShadowRefresh = refreshOpenPopover;
      shadowBtn.setAttribute('aria-expanded', 'true');

      if (board) {
        visual.placeMenu(shadowBtn, popover);
        visual.watchMenu(closeShadowPopover);
        visual.escape = function() {
          if (popover._closeUnitMenu) popover._closeUnitMenu(true);
          else if (openColorMenu) { board.restore(); closeColorMenu(); }
          else if (activeDragCancel) activeDragCancel();
          else return false;
          return true;
        };
        return;
      }
      panelPlace.placeMenu(shadowBtn, popover, hostPanel || session.panel);

      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-shadow-editor', function() {
          if (openColorMenu) {
            closeColorMenu();
            return;
          }
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
            // Re-push popover since Escape only cancelled the drag
            window.__devtoolOverlayStack.push('style-editor-shadow-editor', function() {
              closeShadowPopover(true);
            });
            return;
          }
          closeShadowPopover(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(popover) !== -1 || path.indexOf(shadowBtn) !== -1 ||
              (openColorMenu && path.indexOf(openColorMenu) !== -1)) {
            return;
          }
        } else if (popover.contains(e.target) || shadowBtn.contains(e.target) ||
            (openColorMenu && openColorMenu.contains(e.target))) {
          return;
        }
        closeShadowPopover(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    shadowBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      if (board) board.show(property);
      else openShadowPopover();
    });

    return outer;
  }

  return {
    getSavedShadowModel: getSavedShadowModel,
    setSavedShadowModel: setSavedShadowModel,
    ShadowControl: ShadowControl
  };
});
