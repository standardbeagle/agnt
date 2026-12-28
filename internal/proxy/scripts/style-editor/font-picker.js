// The font-family row and its picker. It keeps the rest of the font stack.
window.__devtool_style_editor_part('font-picker', [
  'theme', 'state', 'stylesheets', 'kit', 'panel-place', 'font-catalog'
], function(
  theme, state, stylesheets, kit, panelPlace, fontCatalog
) {
  'use strict';

  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var FONT_CSS_KEYWORDS = fontCatalog.FONT_CSS_KEYWORDS;
  var FONT_WEIGHT_STEPS = fontCatalog.FONT_WEIGHT_STEPS;

  // Font picker control for font-family rows.
  // Shows the current font stack text input + an "Aa ▾" button that opens the
  // zero-fetch picker popover placed with placeMenu().
  function FontPicker(value, onChange, board) {
    var session = board ? { selectedElement: board.selectedElement() } : state;
    var visual, pendingFamily;
    var lastApplied = String(value || '');

    var wrap = document.createElement('div');
    wrap.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0',
      'box-sizing: border-box'
    ].join(';');

    var input = document.createElement('input');
    input.type = 'text';
    input.value = lastApplied;
    input.title = lastApplied;
    input.setAttribute('data-font-stack-input', '1');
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
      'box-sizing: border-box',
      'transition: border-color 0.15s ease'
    ].join(';');

    var fontBtn = document.createElement('button');
    fontBtn.type = 'button';
    fontBtn.setAttribute('data-font-button', '1');
    fontBtn.setAttribute('aria-haspopup', 'listbox');
    fontBtn.setAttribute('aria-expanded', 'false');
    fontBtn.textContent = 'Aa \u25be';
    fontBtn.title = 'Choose font family';
    fontBtn.style.cssText = [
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
    wrap.appendChild(fontBtn);

    var openPicker = null;
    var outsideDownHandler = null;
    var rowNoticeEl = null;

    function showRowNotice(msg) {
      if (rowNoticeEl && rowNoticeEl.parentNode) {
        rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      }
      rowNoticeEl = document.createElement('div');
      rowNoticeEl.setAttribute('data-font-notice', '1');
      rowNoticeEl.setAttribute('role', 'alert');
      rowNoticeEl.textContent = msg;
      rowNoticeEl.style.cssText = [
        'font-size: 11px',
        'color: ' + TOKENS.colors.error,
        'margin-top: 4px',
        'line-height: 1.35',
        'white-space: normal',
        'word-break: break-word'
      ].join(';');
      if (wrap.parentNode) {
        wrap.parentNode.appendChild(rowNoticeEl);
      }
      var toast = window.__devtool_toast;
      if (toast && typeof toast.show === 'function') {
        try { toast.show({ group: 'inspect', type: 'warning', title: 'Font not available', message: msg }); } catch (e) { /* ignore */ }
      }
    }

    function clearRowNotice() {
      if (rowNoticeEl && rowNoticeEl.parentNode) {
        rowNoticeEl.parentNode.removeChild(rowNoticeEl);
      }
      rowNoticeEl = null;
    }

    function commitStackValue(newVal, opts) {
      clearRowNotice();
      lastApplied = newVal;
      input.value = newVal;
      input.title = newVal;
      if (typeof onChange === 'function') {
        onChange(newVal, opts || { commitStep: true });
      }
    }

    function refuseUndeclaredFamily(name, noticeHost) {
      var msg = '"' + name + '" is not declared on this page or installed. Load it first or add it as a fallback in the stack text.';
      if (noticeHost) {
        noticeHost.textContent = msg;
        noticeHost.style.display = 'block';
      } else {
        showRowNotice(msg);
      }
      var toast = window.__devtool_toast;
      if (toast && typeof toast.show === 'function') {
        try { toast.show({ group: 'inspect', type: 'warning', title: 'Font not available', message: msg }); } catch (e) { /* ignore */ }
      }
    }

    function commitTypedStack() {
      var v = String(input.value || '').trim();
      if (v === lastApplied) return;
      if (!v) {
        if (board) return commitStackValue('');
        input.value = lastApplied;
        return;
      }
      // Allow var(--...) and CSS keywords directly
      if (/^var\(/i.test(v) || FONT_CSS_KEYWORDS[v.toLowerCase()]) {
        commitStackValue(v, { commitStep: true });
        return;
      }
      var parts = fontCatalog.parseFontStack(v);
      // If a single family name was typed (not a multi-family fallback stack),
      // verify it is declared, installed, or generic.
      if (parts.length === 1) {
        var singleName = parts[0];
        var singleKey = singleName.toLowerCase();
        if (!fontCatalog.isGenericFont(singleName)) {
          var cat = fontCatalog.discoverFontCatalog(lastApplied, board);
          var existing = cat.familyMap[singleKey];
          if (existing && existing.declared) {
            if (!fontCatalog.allFontFacesLoaded(existing)) {
              // Require in-panel confirm for unloaded declared family
              input.value = lastApplied;
              if (board) {
                pendingFamily = existing;
                board.show('font-family');
              } else openFontPicker(existing);
              return;
            }
            commitStackValue(fontCatalog.buildFontStack(existing.name, lastApplied), { commitStep: true });
            return;
          }
          if (!existing || !existing.installed) {
            if (!cat.fontFaceKeys[singleKey] && cat.measureInstalled(singleName)) {
              commitStackValue(fontCatalog.quoteFontFamily(singleName), { commitStep: true });
              return;
            }
            input.value = lastApplied;
            refuseUndeclaredFamily(singleName, null);
            return;
          }
        }
      }
      commitStackValue(v, { commitStep: true });
    }

    if (board) {
      input.setAttribute('aria-label', 'font-family');
      input.onchange = commitTypedStack;
      wrap.openEditor = function(bound) {
        visual = bound;
        openFontPicker(pendingFamily);
        pendingFamily = null;
      };
    }
    input.addEventListener('focus', function() {
      input.style.borderColor = TOKENS.colors.primary;
    });
    input.addEventListener('blur', function() {
      input.style.borderColor = TOKENS.colors.border;
      if (!board) commitTypedStack();
    });
    input.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitTypedStack();
        input.blur();
      } else if (e.key === 'Escape') {
        input.value = lastApplied;
        clearRowNotice();
        input.blur();
      }
    });

    function closeFontPicker(restoreFocus) {
      if (!openPicker) return;
      var p = openPicker;
      openPicker = null;
      if (p.parentNode) p.parentNode.removeChild(p);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-font-picker');
      }
      fontBtn.setAttribute('aria-expanded', 'false');
      if (session.activeMenuCloser === closeFontPicker) {
        session.activeMenuCloser = null;
      }
      if (!board && restoreFocus && typeof fontBtn.focus === 'function') {
        try { fontBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    function openFontPicker(initialConfirmEntry) {
      if (openPicker && !initialConfirmEntry) {
        closeFontPicker(true);
        return;
      }
      if (openPicker) {
        closeFontPicker(false);
      }
      if (typeof session.activeMenuCloser === 'function') {
        session.activeMenuCloser(false);
      }

      var currentStack = lastApplied;
      var catalog = fontCatalog.discoverFontCatalog(currentStack, board);

      // Determine starting preview weight from selected element (default 400)
      var activeWeight = 400;
      if (session.selectedElement) {
        try {
          var cw = parseInt((board ? getComputedStyle(session.selectedElement) : stylesheets.rowStyle(session.selectedElement)).getPropertyValue('font-weight'), 10);
          if (!isNaN(cw) && cw >= 100 && cw <= 900) {
            activeWeight = Math.round(cw / 100) * 100;
          }
        } catch (e) { /* ignore */ }
      }
      var activeStyle = 'normal';

      var picker = document.createElement('div');
      picker.setAttribute('data-font-picker', '1');
      picker.setAttribute('role', 'dialog');
      picker.setAttribute('aria-label', 'Font family picker');
      picker.tabIndex = -1;
      ui.popover(picker, 'Font family', closeFontPicker).remove();
      picker.style.gap = '6px';

      // Search / type-a-family row
      var searchRow = document.createElement('div');
      searchRow.style.cssText = 'display: flex; gap: 4px; align-items: center; flex-shrink: 0;';

      var searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.placeholder = 'Filter or type font name...';
      searchInput.setAttribute('data-font-search', '1');
      searchInput.setAttribute('aria-label', 'Filter or type font name');
      searchInput.style.cssText = [
        'flex: 1',
        'min-width: 0',
        'font-size: 12px',
        'padding: 4px 6px',
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.text,
        'outline: none',
        'box-sizing: border-box'
      ].join(';');

      var applyTypedBtn = document.createElement('button');
      applyTypedBtn.type = 'button';
      applyTypedBtn.setAttribute('data-font-apply-typed', '1');
      applyTypedBtn.textContent = 'Use';
      applyTypedBtn.style.cssText = [
        'font-size: 11px',
        'padding: 4px 8px',
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surfaceAlt,
        'color: ' + TOKENS.colors.text,
        'cursor: pointer',
        'flex-shrink: 0'
      ].join(';');

      searchRow.appendChild(searchInput);
      searchRow.appendChild(applyTypedBtn);
      picker.appendChild(searchRow);

      // In-panel notice banner (for refused families)
      var noticeEl = document.createElement('div');
      noticeEl.setAttribute('data-font-notice', '1');
      noticeEl.setAttribute('role', 'alert');
      noticeEl.style.cssText = [
        'display: none',
        'padding: 6px 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: #fef2f2',
        'border: 1px solid ' + TOKENS.colors.error,
        'color: ' + TOKENS.colors.error,
        'font-size: 11px',
        'line-height: 1.35',
        'flex-shrink: 0'
      ].join(';');
      picker.appendChild(noticeEl);

      // In-panel confirm banner (never window.confirm)
      var confirmEl = document.createElement('div');
      confirmEl.setAttribute('data-font-confirm', '1');
      confirmEl.style.cssText = [
        'display: none',
        'padding: 8px',
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surfaceAlt,
        'border: 1px solid ' + TOKENS.colors.primary,
        'font-size: 11px',
        'line-height: 1.4',
        'flex-shrink: 0'
      ].join(';');

      var confirmMsgEl = document.createElement('div');
      confirmMsgEl.setAttribute('data-font-confirm-message', '1');
      confirmMsgEl.style.cssText = 'margin-bottom: 6px; color: ' + TOKENS.colors.text + ';';
      confirmEl.appendChild(confirmMsgEl);

      var confirmActions = document.createElement('div');
      confirmActions.style.cssText = 'display: flex; gap: 6px; justify-content: flex-end;';

      var confirmNoBtn = document.createElement('button');
      confirmNoBtn.type = 'button';
      confirmNoBtn.setAttribute('data-font-confirm-no', '1');
      confirmNoBtn.textContent = 'Cancel';
      confirmNoBtn.style.cssText = [
        'font-size: 11px',
        'padding: 3px 8px',
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.surface,
        'color: ' + TOKENS.colors.text,
        'cursor: pointer'
      ].join(';');

      var confirmYesBtn = document.createElement('button');
      confirmYesBtn.type = 'button';
      confirmYesBtn.setAttribute('data-font-confirm-yes', '1');
      confirmYesBtn.textContent = 'Yes';
      confirmYesBtn.style.cssText = [
        'font-size: 11px',
        'padding: 3px 10px',
        'border: none',
        'border-radius: ' + TOKENS.radius.sm,
        'background: ' + TOKENS.colors.primary,
        'color: ' + TOKENS.colors.textInverse,
        'font-weight: 600',
        'cursor: pointer'
      ].join(';');

      confirmActions.appendChild(confirmNoBtn);
      confirmActions.appendChild(confirmYesBtn);
      confirmEl.appendChild(confirmActions);
      picker.appendChild(confirmEl);

      var pendingConfirm = null;

      function hideConfirm() {
        pendingConfirm = null;
        confirmEl.style.display = 'none';
        confirmMsgEl.textContent = '';
      }

      function showConfirmForFamily(entry) {
        noticeEl.style.display = 'none';
        var where = entry.declaredIn || fontCatalog.resolveCrossOriginLinkHref(entry.name, catalog.unreadableHrefs);
        var msg = 'Using ' + entry.name + ' makes the browser load it (declared in ' + where + '). Use it?';
        pendingConfirm = {
          entry: entry,
          where: where
        };
        confirmMsgEl.textContent = msg;
        confirmEl.style.display = 'block';
      }

      confirmNoBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        hideConfirm();
      });

      confirmYesBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (!pendingConfirm) return;
        var chosen = pendingConfirm.entry;
        var where = pendingConfirm.where;
        hideConfirm();
        var nextStack = fontCatalog.buildFontStack(chosen.name, currentStack);
        var note = chosen.name + ' is declared in ' + where + ' and was loaded for this preview';
        commitStackValue(nextStack, { fontNote: note, commitStep: true });
        closeFontPicker(true);
      });

      // Weight strip (100-900)
      var weightSection = document.createElement('div');
      weightSection.setAttribute('data-font-weights', '1');
      weightSection.style.cssText = 'display: flex; flex-direction: column; gap: 3px; flex-shrink: 0;';

      var weightFamilyLabel = document.createElement('div');
      weightFamilyLabel.setAttribute('data-font-weight-family', '1');
      weightFamilyLabel.style.cssText = 'font-size:11px;color:' + TOKENS.colors.textMuted +
        ';white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      weightSection.appendChild(weightFamilyLabel);

      var weightStrip = document.createElement('div');
      weightStrip.setAttribute('role', 'group');
      weightStrip.setAttribute('aria-label', 'Preview weight');
      weightStrip.style.cssText = ui.row + 'flex-wrap:wrap;gap:4px';
      weightStrip.appendChild(ui.caption('Weight'));
      var more = ui.button('More', function() {
        expandedWeights = !expandedWeights;
        renderWeightStrip(inspectedEntry);
      });
      more.setAttribute('data-font-more', '');
      var expandedWeights = false;
      var weightBtns = {};

      // Track which family the weight strip currently inspects
      var stack = fontCatalog.parseFontStack(currentStack);
      var rendered = null;
      for (var si = 0; si < stack.length; si++) {
        var candidate = catalog.familyMap[stack[si].toLowerCase()];
        if (fontCatalog.canDrawInOwnFace(candidate, activeWeight, activeStyle)) {
          rendered = candidate;
          break;
        }
      }
      // Canvas exposes metrics, not a platform font name. Prefer a unique
      // installed match already measured on this page, otherwise keep the generic.
      if (rendered && rendered.kind === 'generic') {
        var matching = catalog.families.filter(function(family) {
          return family.genericMatches && family.genericMatches[rendered.key];
        });
        if (matching.length === 1) rendered = matching[0];
      }
      var inspectedEntry = rendered;
      var fallback = si > 0 && stack.length ? stack[0] + ' unavailable · ' : '';

      function renderWeightStrip(entry) {
        if (entry && entry !== inspectedEntry) expandedWeights = false;
        inspectedEntry = entry || inspectedEntry;
        weightFamilyLabel.textContent = inspectedEntry ?
          (inspectedEntry === rendered ? 'renders as ' : 'preview ') + inspectedEntry.name : 'browser default';
        if (inspectedEntry === rendered && fallback) weightFamilyLabel.textContent = fallback + weightFamilyLabel.textContent;
        weightFamilyLabel.title = weightFamilyLabel.textContent;
        var extras = false;
        for (var wi = 0; wi < FONT_WEIGHT_STEPS.length; wi++) {
          var w = FONT_WEIGHT_STEPS[wi];
          var btn = weightBtns[w];
          if (!btn) continue;
          var isSel = (w === activeWeight);
          var extra = inspectedEntry && inspectedEntry.declared ? !fontCatalog.isFontWeightDeclared(inspectedEntry, w) :
            !isSel && w !== 400 && w !== 700;
          if (extra) extras = true;
          btn.hidden = extra && !expandedWeights;
          btn.setAttribute('aria-pressed', String(isSel));
          btn.innerHTML = '';

          var numSpan = document.createElement('span');
          numSpan.textContent = String(w);
          btn.appendChild(numSpan);

          btn.removeAttribute('data-weight-state');
          btn.removeAttribute('aria-disabled');

          if (inspectedEntry && inspectedEntry.declared) {
            var declared = fontCatalog.isFontWeightDeclared(inspectedEntry, w);
            if (!declared) {
              btn.disabled = true;
              btn.setAttribute('aria-disabled', 'true');
              btn.setAttribute('data-weight-state', 'undeclared');
              btn.title = 'not declared; the browser would fake it';
              btn.style.fontFamily = 'system-ui';
              btn.style.fontWeight = '400';
              btn.style.opacity = '0.35';
              btn.style.cursor = 'not-allowed';
              btn.style.background = 'transparent';
              btn.style.borderColor = TOKENS.colors.border;
            } else {
              btn.disabled = false;
              btn.style.opacity = '1';
              btn.style.cursor = 'pointer';
              var loaded = fontCatalog.isFontWeightLoaded(inspectedEntry, w, activeStyle);
              if (loaded) {
                btn.setAttribute('data-weight-state', 'loaded');
                btn.title = String(w);
                btn.style.fontFamily = fontCatalog.quoteFontFamily(inspectedEntry.name) + ', system-ui';
                btn.style.fontWeight = String(w);
              } else {
                btn.setAttribute('data-weight-state', 'unloaded');
                btn.title = w + ' \u2014 loads when used';
                btn.style.fontFamily = 'system-ui';
                btn.style.fontWeight = '400';
                var dotTag = document.createElement('span');
                dotTag.setAttribute('data-weight-unloaded-label', '1');
                dotTag.textContent = '\u2193';
                dotTag.style.cssText = 'font-size: 8px; display: block; line-height: 1; color: ' + TOKENS.colors.textMuted + ';';
                btn.appendChild(dotTag);
              }
              btn.style.background = isSel ? TOKENS.colors.surfaceAlt : 'transparent';
              btn.style.borderColor = isSel ? TOKENS.colors.primary : TOKENS.colors.border;
            }
          } else {
            // Installed system family or generic: every weight enabled
            btn.disabled = false;
            btn.setAttribute('data-weight-state', 'system');
            btn.title = 'system font: depends on the weights installed on this machine';
            btn.style.opacity = '1';
            btn.style.cursor = 'pointer';
            if (inspectedEntry) {
              btn.style.fontFamily = inspectedEntry.kind === 'generic'
                ? inspectedEntry.name
                : fontCatalog.quoteFontFamily(inspectedEntry.name) + ', system-ui';
            } else {
              btn.style.fontFamily = 'system-ui';
            }
            btn.style.fontWeight = String(w);
            btn.style.background = isSel ? TOKENS.colors.surfaceAlt : 'transparent';
            btn.style.borderColor = isSel ? TOKENS.colors.primary : TOKENS.colors.border;
          }
        }
        more.hidden = !extras;
        more.textContent = expandedWeights ? 'Less' : 'More';
        more.setAttribute('aria-expanded', String(expandedWeights));
      }

      for (var wi = 0; wi < FONT_WEIGHT_STEPS.length; wi++) {
        (function(w) {
          var wb = document.createElement('button');
          wb.type = 'button';
          wb.setAttribute('data-font-weight', String(w));
          wb.style.cssText = [
            'flex: 0 0 48px',
            'min-width: 24px',
            'min-height: 24px',
            'padding: 3px 1px',
            'font-size: 12px',
            'border: 1px solid ' + TOKENS.colors.border,
            'border-radius: 0',
            'background: transparent',
            'color: ' + TOKENS.colors.text,
            'text-align: center',
            'line-height: 1.1',
            'box-sizing: border-box'
          ].join(';');
          wb.addEventListener('click', function(ev) {
            ev.stopPropagation();
            if (wb.disabled) return;
            activeWeight = w;
            renderWeightStrip(inspectedEntry);
            renderFamilyList(searchInput.value);
          });
          weightBtns[w] = wb;
          weightStrip.appendChild(wb);
        })(FONT_WEIGHT_STEPS[wi]);
      }

      weightStrip.appendChild(more);
      weightSection.appendChild(weightStrip);
      picker.appendChild(weightSection);
      [searchRow, weightSection].forEach(function(el) { el.style.margin = '0 12px'; });
      var listEl = ui.body(picker);
      listEl.setAttribute('role', 'listbox');
      listEl.setAttribute('data-font-list', '1');
      listEl.style.gap = '2px';
      listEl.style.padding = '0 8px 10px';

      function chooseFamilyEntry(entry) {
        if (!entry) return;
        noticeEl.style.display = 'none';
        if (entry.kind === 'generic' || (entry.installed && !entry.declared) || (entry.declared && fontCatalog.allFontFacesLoaded(entry))) {
          var nextStack = fontCatalog.buildFontStack(entry.name, currentStack);
          commitStackValue(nextStack, { commitStep: true });
          closeFontPicker(true);
          return;
        }
        if (entry.declared) {
          showConfirmForFamily(entry);
          return;
        }
        refuseUndeclaredFamily(entry.name, noticeEl);
      }

      function chooseTokenEntry(tok) {
        noticeEl.style.display = 'none';
        commitStackValue(tok.cssValue, { commitStep: true });
        closeFontPicker(true);
      }

      function submitTypedFamily() {
        var raw = fontCatalog.stripFontQuotes(searchInput.value);
        if (!raw) return;
        hideConfirm();
        // Match a --font-* token by name
        if (raw.indexOf('--font-') === 0) {
          for (var ti = 0; ti < catalog.tokens.length; ti++) {
            if (catalog.tokens[ti].name === raw) {
              chooseTokenEntry(catalog.tokens[ti]);
              return;
            }
          }
        }
        var key = raw.toLowerCase();
        var existing = catalog.familyMap[key];
        if (existing) {
          if (existing.kind === 'generic' || existing.declared || existing.installed) {
            chooseFamilyEntry(existing);
            return;
          }
        }
        // Check installed ONLY if it has no FontFace in document.fonts
        if (!catalog.fontFaceKeys[key] && catalog.measureInstalled(raw)) {
          var instObj = {
            key: key,
            name: raw,
            kind: 'family',
            declared: false,
            installed: true,
            faces: [],
            rules: []
          };
          chooseFamilyEntry(instObj);
          return;
        }
        refuseUndeclaredFamily(raw, noticeEl);
      }

      function renderFamilyList(filterText) {
        var q = String(filterText || '').trim().toLowerCase();
        listEl.innerHTML = '';

        // 1. --font-* tokens first
        for (var ti = 0; ti < catalog.tokens.length; ti++) {
          (function(tok) {
            if (q && tok.name.toLowerCase().indexOf(q) === -1 && tok.value.toLowerCase().indexOf(q) === -1) return;
            var item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'option');
            item.setAttribute('data-font-option', tok.name);
            item.setAttribute('data-font-kind', 'token');
            item.style.cssText = [
              'display: flex',
              'align-items: center',
              'justify-content: space-between',
              'gap: 6px',
              'width: 100%',
              'padding: 5px 6px',
              'border: none',
              'border-radius: 4px',
              'background: transparent',
              'color: ' + TOKENS.colors.text,
              'cursor: pointer',
              'text-align: left',
              'box-sizing: border-box'
            ].join(';');

            var leftSpan = document.createElement('span');
            leftSpan.textContent = tok.name;
            // Only preview token value in its own face if its first family passes the drawing gate
            var tokFirst = fontCatalog.parseFontStack(tok.value)[0];
            var tokEntry = tokFirst ? catalog.familyMap[tokFirst.toLowerCase()] : null;
            var tokPreviewFont = (tokEntry && fontCatalog.canDrawInOwnFace(tokEntry, activeWeight, activeStyle))
              ? (tokEntry.kind === 'generic' ? tokEntry.name : fontCatalog.quoteFontFamily(tokEntry.name) + ', system-ui')
              : 'system-ui';
            leftSpan.style.cssText = 'font-family: ' + tokPreviewFont + '; font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';

            var badge = document.createElement('span');
            badge.textContent = 'token';
            badge.style.cssText = 'font-size: 10px; color: ' + TOKENS.colors.primary + '; flex-shrink: 0;';

            item.appendChild(leftSpan);
            item.appendChild(badge);
            item.addEventListener('mouseenter', function() {
              item.style.background = TOKENS.colors.surfaceAlt;
              if (tokEntry) renderWeightStrip(tokEntry);
            });
            item.addEventListener('mouseleave', function() {
              item.style.background = 'transparent';
            });
            item.addEventListener('click', function(ev) {
              ev.stopPropagation();
              chooseTokenEntry(tok);
            });
            listEl.appendChild(item);
          })(catalog.tokens[ti]);
        }

        // 2. Named families (declared or installed) + 3. Generics
        var combined = catalog.families.concat(catalog.generics);
        for (var fi = 0; fi < combined.length; fi++) {
          (function(entry) {
            if (q && entry.name.toLowerCase().indexOf(q) === -1) return;
            var ownFace = fontCatalog.canDrawInOwnFace(entry, activeWeight, activeStyle);
            var item = document.createElement('button');
            item.type = 'button';
            item.setAttribute('role', 'option');
            item.setAttribute('data-font-option', entry.name);
            item.setAttribute('data-font-kind', entry.kind);
            item.setAttribute('data-font-drawn', ownFace ? 'own' : 'fallback');
            item.style.cssText = [
              'display: flex',
              'align-items: center',
              'justify-content: space-between',
              'gap: 6px',
              'width: 100%',
              'padding: 5px 6px',
              'border: none',
              'border-radius: 4px',
              'background: transparent',
              'color: ' + TOKENS.colors.text,
              'cursor: pointer',
              'text-align: left',
              'box-sizing: border-box'
            ].join(';');

            var sampleSpan = document.createElement('span');
            sampleSpan.setAttribute('data-font-sample', '1');
            item.style.height = '32px';
            item.style.flex = '0 0 32px';
            var family = item.appendChild(document.createElement('span'));
            family.style.cssText = 'font:400 12px system-ui;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            family.textContent = entry.name;
            item.setAttribute('aria-selected', String(entry === rendered));
            sampleSpan.textContent = 'Aa 123';
            sampleSpan.style.color = '#64748b';
            sampleSpan.style.marginRight = 'auto';
            if (ownFace) {
              sampleSpan.style.fontFamily = entry.kind === 'generic'
                ? entry.name
                : fontCatalog.quoteFontFamily(entry.name) + ', system-ui';
              sampleSpan.style.fontWeight = String(activeWeight);
            } else {
              // Drawing gate: NEVER assign an unloaded declared family to DOM fontFamily.
              sampleSpan.style.fontFamily = 'system-ui';
              sampleSpan.style.fontWeight = '400';
            }
            sampleSpan.style.fontSize = '13px';
            sampleSpan.style.overflow = 'hidden';
            sampleSpan.style.textOverflow = 'ellipsis';
            sampleSpan.style.whiteSpace = 'nowrap';

            item.appendChild(sampleSpan);

            if (!ownFace) {
              var statusBadge = document.createElement('span');
              statusBadge.setAttribute('data-font-status', 'loads-when-used');
              statusBadge.textContent = 'loads when used';
              statusBadge.style.cssText = 'font-size: 10px; color: ' + TOKENS.colors.textMuted + '; flex-shrink: 0; font-family: system-ui;';
              item.appendChild(statusBadge);
            }
            item.appendChild(ui.caption(entry.kind === 'generic' ? 'generic' : entry.declared ? 'web' : 'system'));
            if (entry === rendered) item.appendChild(ui.caption('✓'));

            item.addEventListener('mouseenter', function() {
              item.style.background = TOKENS.colors.surfaceAlt;
              renderWeightStrip(entry);
            });
            item.addEventListener('focus', function() {
              renderWeightStrip(entry);
            });
            item.addEventListener('mouseleave', function() {
              item.style.background = 'transparent';
            });
            item.addEventListener('click', function(ev) {
              ev.stopPropagation();
              renderWeightStrip(entry);
              chooseFamilyEntry(entry);
            });
            listEl.appendChild(item);
          })(combined[fi]);
        }
      }

      searchInput.addEventListener('input', function() {
        noticeEl.style.display = 'none';
        renderFamilyList(searchInput.value);
      });
      searchInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          submitTypedFamily();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (pendingConfirm) hideConfirm();
          else closeFontPicker(true);
        }
      });
      applyTypedBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        submitTypedFamily();
      });

      renderWeightStrip(inspectedEntry);
      renderFamilyList('');

      // Footer (cap notice when > 2,000 elements)
      var footerEl = document.createElement('div');
      footerEl.setAttribute('data-font-footer', '1');
      footerEl.style.cssText = [
        'font-size: 10px',
        'color: ' + TOKENS.colors.textMuted,
        'border-top: 1px solid ' + TOKENS.colors.border,
        'padding-top: 4px',
        'flex-shrink: 0',
        'display: ' + (catalog.capped ? 'block' : 'none')
      ].join(';');
      if (catalog.capped) {
        footerEl.textContent = 'Read 2,000 of ' + fontCatalog.formatCountWithCommas(catalog.totalElements) + ' elements';
      }
      picker.appendChild(footerEl);

      picker.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (pendingConfirm) hideConfirm();
          else closeFontPicker(true);
        }
      });
      picker._closeMenu = function() { closeFontPicker(true); };

      var hostPanel = board ? visual.panel() : (fontBtn && fontBtn.closest && fontBtn.closest('#__devtool-style-panel')) ||
        (session.panel && fontBtn && session.panel.contains(fontBtn) ? session.panel : null);
      var pickerHost = hostPanel || (fontBtn && fontBtn.isConnected ? document.body : wrap);
      pickerHost.appendChild(picker);

      openPicker = picker;
      session.activeMenuCloser = closeFontPicker;
      fontBtn.setAttribute('aria-expanded', 'true');

      // placeMenu reveals the row (folded section, hidden defaults, scrolled
      // away) before placing the picker against it.
      if (board) {
        visual.placeMenu(fontBtn, picker);
        visual.watchMenu(closeFontPicker);
        visual.escape = function() {
          if (!pendingConfirm) return false;
          hideConfirm();
          return true;
        };
      } else panelPlace.placeMenu(fontBtn, picker, hostPanel || session.panel);

      if (initialConfirmEntry) {
        showConfirmForFamily(initialConfirmEntry);
      }

      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-font-picker', function() {
          closeFontPicker(true);
        });
      }

      if (board) return;
      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(picker) !== -1 || path.indexOf(fontBtn) !== -1) return;
        } else if (picker.contains(e.target) || fontBtn.contains(e.target)) {
          return;
        }
        closeFontPicker(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    fontBtn.addEventListener('click', function(ev) {
      ev.stopPropagation();
      if (board) board.show('font-family');
      else openFontPicker(null);
    });

    return wrap;
  }

  return {
    FontPicker: FontPicker
  };
});
