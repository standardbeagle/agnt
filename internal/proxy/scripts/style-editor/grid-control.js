// The grid-template-columns and grid-template-rows row and its editor.
window.__devtool_style_editor_part('grid-control', [
  'theme', 'css-syntax', 'grid-values', 'kit', 'visual-guards', 'grid-overlay', 'value-controls',
  'editor'
], function(
  theme, cssSyntax, gridValues, kit, visualGuards, gridOverlay, valueControls, editor
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var GRID_OVERLAY_MAX_TRACKS = gridValues.GRID_OVERLAY_MAX_TRACKS;
  var cssApi = visualGuards.cssApi;

  function makeGridGuardOpts() {
    return {
      parse: function(s) { return cssApi.parseTrackList(s); },
      serialise: function(m) { return cssApi.serialiseTrackList(m); },
      equals: function(a, b) { return gridValues.trackModelsEqual(a, b); },
      pickSentinel: gridValues.pickGridSentinel,
      rejectNotice: 'the browser rejected this grid track value',
      specifiedMatches: gridValues.gridSpecifiedMatches
    };
  }

  function buildGridTextFallbackRow(value, noticeText, onChange) {
    var fallbackWrap = document.createElement('div');
    fallbackWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px; width: 100%; min-width: 0;';
    fallbackWrap.appendChild(valueControls.TextInput(value, onChange));
    if (noticeText) {
      var notice = document.createElement('div');
      notice.setAttribute('data-grid-notice', '1');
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

  function gridChild(el) {
    return el && el.parentElement && /grid$/.test(getComputedStyle(el.parentElement).display);
  }

  function GridTracksControl(property, value, onChange, board) {
    // The board owns its frame and menu. Never borrow live Inspect's
    // selection, scope, placement shortcuts or pending changes.
    var gridState = { selectedElement: board.selectedElement(), panel: board.panel() };
    var openGuard = board.openGuard, emitGuard = board.emitGuard;
    var source = board.readValue;
    var releaseBoard;
    var guardOpts = makeGridGuardOpts();
    var el = gridState.selectedElement;

    if (el) {
      var initialGuard = openGuard(el, property, guardOpts);
      if (!initialGuard.ok) {
        var raw = source(el, property);
        var nested = /repeat\(\s*auto-(fit|fill)/i.test(raw) && initialGuard.reason === 'unparseable';
        return buildGridTextFallbackRow(nested ? raw : value, nested ?
          'Auto repeat cannot represent nested repeats or unsupported minmax bounds. Edit the CSS as text.' : initialGuard.notice, onChange);
      }
    } else if (!cssApi.parseTrackList(value)) {
      return buildGridTextFallbackRow(value, 'this value cannot be edited visually; edit it as text', onChange);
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
    input.setAttribute('data-grid-input', '1');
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

    var gridBtn = document.createElement('button');
    gridBtn.type = 'button';
    gridBtn.setAttribute('data-grid-button', '1');
    gridBtn.setAttribute('aria-haspopup', 'dialog');
    gridBtn.setAttribute('aria-expanded', 'false');
    gridBtn.textContent = '\u25A6 \u25BE';
    gridBtn.title = 'Edit ' + property;
    gridBtn.style.cssText = [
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
    wrap.appendChild(gridBtn);
    outer.appendChild(wrap);

    var rowNoticeEl = null;
    function setRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      rowNoticeEl = null;
      if (!msg) return;
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-grid-notice', '1');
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
      valueControls.fallbackToCSS(gridBtn);
      setRowNotice(noticeMsg);
    }

    function commitTypedTracks() {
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
      commitTypedTracks();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedTracks();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        input.blur();
      }
    });

    var openPopover = null;
    var trackOverlay = null;
    var activeDragCancel = null;
    var currentModel = { kind: 'none', items: [], trailingNames: [] };
    var popoverNoticeEl = null;

    function activeTracks(model) {
      if (model.kind !== 'tracks') return model;
      var active = gridValues.cloneTrackModel(model);
      active.items = active.items.filter(function(item) { return !item.off; });
      return active.items.length ? active : { kind: 'none', items: [], trailingNames: [] };
    }

    function loadTracks(parsed) {
      return gridValues.cloneTrackModel(parsed);
    }

    function removeGridOverlay() {
      if (trackOverlay) trackOverlay.remove();
    }

    var autoObserver, restoreAuto;
    function stopAutoPreview() {
      if (restoreAuto) {
        restoreAuto();
        input.value = input.title = lastApplied;
      }
      restoreAuto = null;
    }
    function closeGridPopover(restoreFocus) {
      stopAutoPreview();
      if (autoObserver) autoObserver.disconnect();
      if (typeof activeDragCancel === 'function') {
        activeDragCancel();
        activeDragCancel = null;
      }
      removeGridOverlay();
      if (!openPopover) return;
      if (releaseBoard) releaseBoard();
      if (openPopover._releaseGrid) openPopover._releaseGrid();
      if (openPopover._closeUnitMenu) openPopover._closeUnitMenu(false);
      var p = openPopover;
      openPopover = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-grid-editor');
      }
      gridBtn.setAttribute('aria-expanded', 'false');
      if (gridState.activeMenuCloser === closeGridPopover) {
        gridState.activeMenuCloser = null;
      }
      if (restoreFocus && typeof gridBtn.focus === 'function') {
        try { gridBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    function showPopoverNotice(msg) {
      if (popoverNoticeEl) {
        popoverNoticeEl.textContent = msg || '';
        popoverNoticeEl.style.display = msg ? 'block' : 'none';
      }
      if (msg) board.warn(msg);
    }

    function openGridPopover() {
      if (openPopover) {
        closeGridPopover(true);
        return;
      }
      if (typeof gridState.activeMenuCloser === 'function') {
        gridState.activeMenuCloser(false);
      }

      var curEl = gridState.selectedElement;
      var parsedInitial = null;
      var openNotice = '';
      if (curEl) {
        var guard = openGuard(curEl, property, guardOpts);
        if (!guard.ok) {
          downgradeToTextRow(guard.notice);
          return;
        }
        parsedInitial = guard.parsed;
        openNotice = guard.notice || '';
      } else {
        parsedInitial = cssApi.parseTrackList(lastApplied);
        if (!parsedInitial) {
          downgradeToTextRow('this value cannot be edited visually; edit it as text');
          return;
        }
      }

      currentModel = loadTracks(parsedInitial);
      if (currentModel.items.some(function(it) { return typeof it.count === 'string'; })) {
        if (!editor.extensions.autorepeat) {
          editor.loadExtension('autorepeat').then(function() {
            if (curEl === gridState.selectedElement && gridBtn.isConnected && !openPopover) openGridPopover();
          }, function() {});
          return;
        }
        var why = editor.extensions.autorepeat.reason(currentModel);
        var raw = guard ? guard.sourceValue : lastApplied;
        lastApplied = input.value = input.title = raw;
        if (why || raw !== editor.extensions.autorepeat.emit(parsedInitial, raw)) {
          downgradeToTextRow(why || 'Auto repeat cannot preserve this exact track spelling. Edit the CSS as text.');
          return;
        }
      }

      var popover = document.createElement('div');
      popover.setAttribute('data-grid-editor', '1');
      popover.setAttribute('data-grid-property', property);
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', property + ' editor');
      popover.tabIndex = -1;
      var hdrActions = ui.popover(popover, property, closeGridPopover);
      var addBtn = hdrActions.appendChild(ui.button('+ Add track'));
      addBtn.setAttribute('data-grid-add', '1');
      var autoBtn = hdrActions.appendChild(ui.button('Auto repeat', function() {
        editor.loadExtension('autorepeat').then(function(api) {
          if (!popover.isConnected) return;
          var next = gridValues.withGridTrack(currentModel);
          next.items[next.items.length - 1] = api.create();
          commitModel(next, currentModel);
        }, function() {});
      }));
      autoBtn.dataset.gridAutoAdd = '';
      addBtn.style.height = '24px';
      // Notice banner
      popoverNoticeEl = document.createElement('div');
      popoverNoticeEl.setAttribute('data-grid-editor-notice', '1');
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
      bodyEl.setAttribute('data-grid-body', '1');

      function capturePreviewStateFor(propName) {
        var target = gridState.selectedElement;
        var origInlineVal = target ? target.style.getPropertyValue(propName) : '';
        var origInlinePrio = target ? target.style.getPropertyPriority(propName) : '';
        return function restorePreview() {
          if (!target) return;
          if (origInlineVal) target.style.setProperty(propName, origInlineVal, origInlinePrio);
          else target.style.removeProperty(propName);
        };
      }

      function previewLiveProp(propName, outStr) {
        var target = gridState.selectedElement;
        if (!target || !target.isConnected) return;
        target.style.setProperty(propName, outStr);
        if (propName === property) {
          input.value = outStr;
          input.title = outStr;
        }
      }

      function commitModel(nextModel, prevModelSnapshot, restoreBeforeCommit, tracksNote) {
        var target = gridState.selectedElement;
        if (target && !target.isConnected) {
          showPopoverNotice('the element left the page');
          closeGridPopover(false);
          return false;
        }

        if (typeof restoreBeforeCommit === 'function') {
          restoreBeforeCommit();
        }

        stopAutoPreview();
        var active = activeTracks(nextModel);
        var reason = editor.extensions.autorepeat && editor.extensions.autorepeat.reason(active);
        if (reason) {
          showPopoverNotice(reason);
          renderBody();
          renderOverlay();
          return false;
        }
        var out = editor.extensions.autorepeat ? editor.extensions.autorepeat.emit(active, lastApplied) : cssApi.serialiseTrackList(active);

        if (target) {
          var emitRes = emitGuard(target, property, active, out, guardOpts);
          if (!emitRes.ok) {
            showPopoverNotice(emitRes.notice);
            currentModel = gridValues.cloneTrackModel(prevModelSnapshot);
            renderBody();
            renderOverlay();
            return false;
          }
          if (tracksNote) {
            showPopoverNotice(tracksNote);
          } else if (emitRes.notice) {
            showPopoverNotice(emitRes.notice);
          } else {
            showPopoverNotice('');
          }
        } else if (tracksNote) {
          showPopoverNotice(tracksNote);
        }

        currentModel = gridValues.cloneTrackModel(nextModel);
        lastApplied = out;
        input.value = out;
        input.title = out;

        if (typeof onChange === 'function') {
          onChange(out);
        }
        renderBody();
        renderOverlay();
        return true;
      }

      addBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (currentModel.kind === 'subgrid') return;
        var prev = gridValues.cloneTrackModel(currentModel);
        var next = gridValues.withGridTrack(currentModel);
        commitModel(next, prev);
      });

      function buildSizeEditor(trackSize, allowFr, allowCompound, onSizeChange, dataPrefix, convertAuto) {
        var wrapEd = document.createElement('div');
        wrapEd.style.cssText = ui.row + 'flex-wrap:wrap;flex:1';
        var typeSel = document.createElement('select');
        typeSel.setAttribute(dataPrefix + '-type', '1');
        typeSel.setAttribute('aria-label', 'Track size');
        typeSel.style.cssText = ui.control + 'flex:1 1 100px';
        var optsList = ['length', 'percentage'];
        if (allowFr) optsList.push('fr');
        optsList.push('auto', 'min-content', 'max-content');
        if (allowCompound) optsList.push('fit-content', 'minmax');
        if (convertAuto && !autoBtn.disabled) optsList.push('Auto repeat');
        for (var oi = 0; oi < optsList.length; oi++) {
          var op = document.createElement('option');
          op.value = optsList[oi];
          op.textContent = optsList[oi] === 'percentage' ? '%' : optsList[oi];
          if (trackSize.type === optsList[oi]) op.selected = true;
          typeSel.appendChild(op);
        }
        typeSel.addEventListener('change', function() {
          var nt = typeSel.value;
          if (nt === 'Auto repeat') {
            typeSel.value = trackSize.type;
            editor.loadExtension('autorepeat').then(function(api) {
              if (typeSel.isConnected) convertAuto(api);
            }, function() {});
            return;
          }
          if (nt === trackSize.type) return;
          onSizeChange(gridValues.makeDefaultTrackSizeForType(nt));
        });
        wrapEd.appendChild(typeSel);

        var fit = trackSize.type === 'fit-content';
        var size = fit ? trackSize.limit : trackSize;
        if (size && /^(length|percentage|fr)$/.test(size.type)) {
          var unit = size.type === 'percentage' ? '%' : size.type === 'fr' ? 'fr' : size.unit || (fit || size.value ? 'px' : '');
          var units = fit ? ['px', '%', 'rem', 'em'] : size.type === 'length' ? ['px', 'rem', 'em', 'vw', 'vh', 'ch'] : null;
          if (units && units.indexOf(unit) < 0) units.push(unit);
          var prefix = dataPrefix + (fit ? '-fit' : '');
          var field = wrapEd.appendChild(ui.field({
            label: fit ? 'Fit limit' : 'Track size', value: gridValues.formatGridNum(size.value), unit: unit === 'fr' ? '' : unit, units: units,
            onUnit: function(u) { unit = u; commitSize(); }
          }));
          if (units) field.suffix.setAttribute(prefix + '-unit', '1');
          var num = field.input;
          num.min = '0';
          if (size.type === 'fr') num.step = '0.25';
          num.setAttribute(prefix + '-value', '1');
          var commitSize = function() {
            var v = parseFloat(num.value);
            if (isNaN(v) || v < 0) {
              num.value = gridValues.formatGridNum(size.value);
              return;
            }
            var next = { type: unit === '%' ? 'percentage' : unit === 'fr' ? 'fr' : 'length',
              value: v, unit: unit || (v ? 'px' : '') };
            onSizeChange(fit ? { type: 'fit-content', limit: next } : next);
          };
          num.addEventListener('change', commitSize);
          num.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); commitSize(); }
          });
        } else if (trackSize.type === 'minmax') {
          var mmBox = document.createElement('div');
          mmBox.style.cssText = 'display: flex; flex-direction: column; gap: 8px; width: 100%; padding-left: 8px; border-left: 2px solid ' + TOKENS.colors.border + ';';

          var minRow = document.createElement('div');
          minRow.style.cssText = 'display: flex; align-items: center; gap: 4px;';
          var minLbl = document.createElement('span');
          minLbl.textContent = 'min';
          minLbl.style.cssText = 'font-size: 11px; color: #59677b; width: 24px;';
          minRow.appendChild(minLbl);
          minRow.appendChild(buildSizeEditor(trackSize.min, false, false, function(newMin) {
            onSizeChange({ type: 'minmax', min: newMin, max: gridValues.cloneTrackSize(trackSize.max) });
          }, dataPrefix + '-min'));
          mmBox.appendChild(minRow);

          var maxRow = document.createElement('div');
          maxRow.style.cssText = 'display: flex; align-items: center; gap: 4px;';
          var maxLbl = document.createElement('span');
          maxLbl.textContent = 'max';
          maxLbl.style.cssText = 'font-size: 11px; color: #59677b; width: 24px;';
          maxRow.appendChild(maxLbl);
          maxRow.appendChild(buildSizeEditor(trackSize.max, true, false, function(newMax) {
            onSizeChange({ type: 'minmax', min: gridValues.cloneTrackSize(trackSize.min), max: newMax });
          }, dataPrefix + '-max'));
          mmBox.appendChild(maxRow);

          wrapEd.appendChild(mmBox);
        }

        return wrapEd;
      }

      function buildLineNamesField(namesArr, attrName, attrVal, placeholder, onCommitNames, card) {
        var lnInput = document.createElement('input');
        lnInput.type = 'text';
        lnInput.value = namesArr && namesArr.length ? namesArr.join(' ') : '';
        lnInput.placeholder = placeholder || '[line names]';
        lnInput.setAttribute(attrName, String(attrVal));
        lnInput.style.cssText = ui.control + 'width:100%;font-family:' + ui.mono;
        lnInput.setAttribute('aria-label', lnInput.placeholder);
        function commitNames() {
          var parsed = gridValues.parseLineNamesInput(lnInput.value);
          if (!parsed.ok) {
            showPopoverNotice('invalid line name (use space-separated CSS idents, not "span")');
            lnInput.value = namesArr && namesArr.length ? namesArr.join(' ') : '';
            return;
          }
          if (cssSyntax.arraysEqualExact(parsed.names, namesArr || [])) return;
          onCommitNames(parsed.names);
        }
        lnInput.addEventListener('change', commitNames);
        lnInput.addEventListener('keydown', function(e) {
          if (e.key === 'Enter') { e.preventDefault(); commitNames(); }
        });
        if (!lnInput.value) {
          var wrap = document.createElement('div');
          var show = ui.button('+ Line names', function() {
            show.remove();
            wrap.appendChild(lnInput);
            lnInput.focus();
          });
          show.style.cssText += 'height:24px;font-size:11px;border:none;background:transparent';
          wrap.style.display = 'contents';
          if (card) {
            show.disabled = card.toggle.getAttribute('aria-checked') === 'false';
            card.toggle.parentNode.insertBefore(show, card.toggle);
          } else wrap.appendChild(show);
          return wrap;
        }
        return lnInput;
      }

      function renderBody() {
        bodyEl.innerHTML = '';

        autoBtn.disabled = currentModel.kind === 'subgrid' || currentModel.items.some(function(it) { return typeof it.count === 'string'; });
        if (currentModel.kind === 'subgrid') {
          addBtn.disabled = true;
          addBtn.style.display = 'none';
          var sg = document.createElement('div');
          sg.setAttribute('data-grid-subgrid', '1');
          sg.style.cssText = 'padding: 8px; border: 1px solid ' + TOKENS.colors.border + '; border-radius: 4px; background: ' + TOKENS.colors.surfaceAlt + '; font-size: 11px; color: #59677b;';
          sg.textContent = (currentModel.raw || 'subgrid') + ' (read-only)';
          bodyEl.appendChild(sg);
          return;
        }

        addBtn.disabled = false;
        addBtn.style.display = '';

        if (currentModel.kind === 'none' || !currentModel.items || currentModel.items.length === 0) {
          var empty = document.createElement('div');
          empty.setAttribute('data-grid-empty', '1');
          empty.style.cssText = 'padding: 10px 6px; text-align: center; color: #59677b; font-size: 11px;';
          empty.textContent = 'No explicit tracks. Click "+ Add track" to add one.';
          bodyEl.appendChild(empty);
          return;
        }

        var expInfo = gridValues.expandTrackList(currentModel);
        var expCursor = 0;

        for (var idx = 0; idx < currentModel.items.length; idx++) {
          (function(itemIdx) {
            var item = currentModel.items[itemIdx];
            var card = bodyEl.appendChild(ui.layerCard({
              title: item.kind === 'track' ? 'Track ' + (itemIdx + 1) : typeof item.count === 'string' ? 'Auto repeat' : 'Repeat × ' + item.count,
              on: !item.off,
              grip: { index: itemIdx, count: currentModel.items.length, move: function(from, to) {
                var next = gridValues.cloneTrackModel(currentModel);
                next.items.splice(to, 0, next.items.splice(from, 1)[0]);
                commitModel(next, currentModel);
              } },
              toggle: function() {
                var next = gridValues.cloneTrackModel(currentModel);
                next.items[itemIdx].off = !item.off;
                commitModel(next, currentModel);
              },
              remove: function() {
                var next = gridValues.cloneTrackModel(currentModel);
                next.items.splice(itemIdx, 1);
                if (!next.items.length) next = { kind: 'none', items: [], trailingNames: [] };
                commitModel(next, currentModel);
              }
            }));
            card.grip.setAttribute('data-grid-track-drag', itemIdx);
            card.toggle.setAttribute('data-grid-track-toggle', itemIdx);
            card.removeButton.setAttribute('data-grid-track-remove', itemIdx);
            if (item.kind === 'track') {
              card.setAttribute('data-grid-track-row', itemIdx);
              var trackRow = card.body;
              trackRow.appendChild(buildLineNamesField(
                item.names,
                'data-grid-line-names',
                itemIdx,
                '[line names before track]',
                function(newNames) {
                  var prev = gridValues.cloneTrackModel(currentModel);
                  var next = gridValues.cloneTrackModel(currentModel);
                  next.items[itemIdx].names = newNames;
                  commitModel(next, prev);
                }, card
              ));

              var ctrlRow = document.createElement('div');
              ctrlRow.style.cssText = 'display: flex; align-items: flex-start; gap: 4px;';
              ctrlRow.appendChild(buildSizeEditor(item.track, true, true, function(newSize) {
                var prev = gridValues.cloneTrackModel(currentModel);
                var next = gridValues.cloneTrackModel(currentModel);
                next.items[itemIdx].track = newSize;
                commitModel(next, prev);
              }, 'data-grid-track', function(api) {
                var next = gridValues.cloneTrackModel(currentModel);
                next.items[itemIdx] = api.create(next.items[itemIdx]);
                commitModel(next, currentModel);
              }));

              trackRow.appendChild(ctrlRow);
              expCursor++;
            } else if (item.kind === 'repeat') {
              var repBox = card.body;
              card.setAttribute('data-grid-repeat-group', itemIdx);
              card.setAttribute('data-grid-repeat-count', item.count);
              repBox.appendChild(buildLineNamesField(
                item.names,
                'data-grid-line-names',
                itemIdx,
                '[line names before repeat]',
                function(newNames) {
                  var prev = gridValues.cloneTrackModel(currentModel);
                  var next = gridValues.cloneTrackModel(currentModel);
                  next.items[itemIdx].names = newNames;
                  commitModel(next, prev);
                }, card
              ));

              if (typeof item.count === 'string') {
                var modelFor = function(mode, size) {
                  var next = gridValues.cloneTrackModel(currentModel);
                  next.items[itemIdx].count = mode;
                  next.items[itemIdx].tracks[0].track = size;
                  return next;
                };
                editor.extensions.autorepeat.card(repBox, item, buildSizeEditor, function(mode, size) {
                  commitModel(modelFor(mode, size), currentModel);
                }, function(mode, size) {
                  stopAutoPreview();
                  input.value = lastApplied;
                  if (mode && !item.off) {
                    var model = activeTracks(modelFor(mode, size));
                    var out = editor.extensions.autorepeat.emit(model, lastApplied);
                    var check = emitGuard(curEl, property, model, out, guardOpts);
                    showPopoverNotice(check.notice);
                    if (check.ok) {
                      restoreAuto = capturePreviewStateFor(property);
                      previewLiveProp(property, out);
                    }
                  }
                  renderOverlay();
                });
              } else if (expInfo.expandable) {
                var totalInst = item.count * item.tracks.length;
                var shownInst = Math.min(totalInst, GRID_OVERLAY_MAX_TRACKS);
                var repBaseExp = expCursor;
                for (var inst = 0; inst < shownInst; inst++) {
                  (function(instOffset) {
                    var subIdx = instOffset % item.tracks.length;
                    var expTrackIdx = repBaseExp + instOffset;
                    var instRow = document.createElement('div');
                    instRow.setAttribute('data-grid-repeat-instance', itemIdx + ':' + instOffset);
                    instRow.setAttribute('data-grid-expanded-index', String(expTrackIdx));
                    instRow.style.cssText = 'display: flex; align-items: flex-start; gap: 4px; padding-left: 6px;';

                    var idxLbl = document.createElement('span');
                    idxLbl.textContent = '#' + (expTrackIdx + 1);
                    idxLbl.style.cssText = 'font-size: 11px; color: #59677b; width: 24px; padding-top: 4px; flex-shrink: 0;';
                    instRow.appendChild(idxLbl);

                    instRow.appendChild(buildSizeEditor(item.tracks[subIdx].track, true, true, function(newSize) {
                      var prev = gridValues.cloneTrackModel(currentModel);
                      var editRes = gridValues.applyExpandedTrackEdits(currentModel, [
                        { expandedIdx: expTrackIdx, newTrack: newSize }
                      ]);
                      if (editRes) {
                        commitModel(editRes.model, prev, null, editRes.tracksNote);
                      }
                    }, 'data-grid-repeat-track'));

                    repBox.appendChild(instRow);
                  })(inst);
                }
                if (totalInst > GRID_OVERLAY_MAX_TRACKS) {
                  var capLbl = document.createElement('div');
                  capLbl.style.cssText = 'font-size: 11px; color: #59677b; padding-left: 6px;';
                  capLbl.textContent = 'Showing first ' + GRID_OVERLAY_MAX_TRACKS + ' of ' + totalInst + ' repeated tracks';
                  repBox.appendChild(capLbl);
                }
                expCursor += totalInst;
              } else {
                // Fixed repeat beside an auto repeat.
                for (var sbi = 0; sbi < item.tracks.length; sbi++) {
                  (function(subIdx) {
                    var subRow = document.createElement('div');
                    subRow.setAttribute('data-grid-repeat-template', itemIdx + ':' + subIdx);
                    subRow.style.cssText = 'display: flex; flex-direction: column; gap: 8px; padding-left: 6px;';
                    subRow.appendChild(buildLineNamesField(
                      item.tracks[subIdx].names,
                      'data-grid-repeat-line-names',
                      itemIdx + ':' + subIdx,
                      '[line names]',
                      function(newNames) {
                        var prev = gridValues.cloneTrackModel(currentModel);
                        var next = gridValues.cloneTrackModel(currentModel);
                        next.items[itemIdx].tracks[subIdx].names = newNames;
                        commitModel(next, prev);
                      }
                    ));
                    subRow.appendChild(buildSizeEditor(item.tracks[subIdx].track, true, true, function(newSize) {
                      var prev = gridValues.cloneTrackModel(currentModel);
                      var next = gridValues.cloneTrackModel(currentModel);
                      next.items[itemIdx].tracks[subIdx].track = newSize;
                      commitModel(next, prev);
                    }, 'data-grid-track'));
                    repBox.appendChild(subRow);
                  })(sbi);
                }
              }

            }
          })(idx);
        }

        // Trailing line names
        var trailWrap = document.createElement('div');
        trailWrap.style.cssText = 'display: flex; flex-direction: column; gap: 2px;';
        var trailLbl = document.createElement('span');
        trailLbl.textContent = 'Trailing line names';
        trailLbl.style.cssText = 'font-size: 11px; color: #59677b;';
        trailWrap.appendChild(trailLbl);
        trailWrap.appendChild(buildLineNamesField(
          currentModel.trailingNames,
          'data-grid-trailing-names',
          '1',
          '[trailing line names]',
          function(newNames) {
            var prev = gridValues.cloneTrackModel(currentModel);
            var next = gridValues.cloneTrackModel(currentModel);
            next.trailingNames = newNames;
            commitModel(next, prev);
          }
        ));
        bodyEl.appendChild(trailWrap);
      }

      trackOverlay = gridOverlay.gridTrackOverlay(property, gridState.selectedElement, board, popover, {
        model: function() { return currentModel; },
        lastApplied: function() { return lastApplied; },
        capture: capturePreviewStateFor, preview: previewLiveProp, commit: commitModel, notice: showPopoverNotice,
        drag: function(cancel) { activeDragCancel = cancel; },
        dragEnd: function(cancel) { if (activeDragCancel === cancel) activeDragCancel = null; },
        reset: function(model) {
          if (model) currentModel = model;
          input.value = lastApplied;
          input.title = lastApplied;
        }
      });

      function renderOverlay() {
        trackOverlay.render();
      }

      renderBody();
      renderOverlay();

      popover.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
          } else {
            closeGridPopover(true);
          }
        }
      });
      popover._closeMenu = function() { closeGridPopover(true); };

      // Auto-repeat may finish loading after the inspector has rendered its CSS row.
      gridState.panel.insertBefore(popover, gridBtn.closest('[data-board-css]'));

      openPopover = popover;
      gridState.activeMenuCloser = closeGridPopover;
      gridBtn.setAttribute('aria-expanded', 'true');

      releaseBoard = board.watchMenu(closeGridPopover);
      board.placeMenu(gridBtn, popover);
      if (curEl && window.ResizeObserver) {
        autoObserver = new ResizeObserver(function() { if (openPopover === popover) renderOverlay(); });
        autoObserver.observe(curEl);
      }

      if (window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-grid-editor', function() {
          if (typeof activeDragCancel === 'function') {
            activeDragCancel();
            window.__devtoolOverlayStack.push('style-editor-grid-editor', function() {
              closeGridPopover(true);
            });
            return;
          }
          closeGridPopover(true);
        });
      }
    }

    gridBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      openGridPopover();
    });

    return outer;
  }

  return {
    makeGridGuardOpts: makeGridGuardOpts,
    gridChild: gridChild,
    GridTracksControl: GridTracksControl
  };
});
