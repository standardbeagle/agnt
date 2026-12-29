// Number inputs: scrubbing, arrow keys, the unit menu and the slider.
window.__devtool_style_editor_part('number-controls', [
  'theme', 'state', 'number-values', 'kit', 'panel-place', 'edit-scope', 'value-controls', 'style-rows',
  'frame-client'
], function(
  theme, state, numberValues, kit, panelPlace, editScope, valueControls, styleRows, frameClient
) {
  'use strict';

  var SE_Z = theme.SE_Z;
  var TOKENS = theme.TOKENS;
  var ui = kit.ui;
  var NUMERIC_VALUE_RE = numberValues.NUMERIC_VALUE_RE;

  // ---------------------------------------------------------------------------
  // attachScrubber(target, opts) -- WYSIWYG drag/wheel scrubber.
  //
  // Wires the standard "scrub by drag or wheel" UX onto a target element so
  // numeric CSS properties can be edited directly from the inspect panel
  // without typing into the number input. Modeled on the affordance used by
  // Chrome devtools' Styles pane, Photoshop, and Figma: hover shows
  // ew-resize cursor, horizontal drag adjusts value by px-of-drag * step,
  // wheel adjusts by ±step per tick (×10 with shift), Escape mid-scrub
  // reverts to the pre-scrub value.
  //
  // opts:
  //   readValue()           — return the current value string (e.g. '16px',
  //                           '1.5rem', '0.8'). Re-read on each scrub start
  //                           so external mutations stay in sync.
  //   onScrub(newValueStr)  — called continuously during drag/wheel to apply
  //                           the live preview. Should route through
  //                           applyInlineStyleEdit so design-state mirrors.
  //   onCommit(newValueStr) — called on pointerup / wheel idle / blur with
  //                           the final value. Often the same callback as
  //                           onScrub; kept distinct so callers can debounce
  //                           heavy commit work (state.changes ledger update,
  //                           updateAttachButton, etc.).
  //   onRevert(originalStr) — called on Escape; receives the value captured
  //                           at scrub start so the caller can restore both
  //                           DOM and panel state.
  //   step (optional)       — units of value mutated per pixel of drag /
  //                           per wheel tick. Default 1. Pass 0.01 for
  //                           opacity-style fine-grained controls.
  //
  // The scrubber preserves the trailing unit verbatim by parsing with
  // NUMERIC_VALUE_RE — dragging '1.5rem' yields '1.6rem', never '1.6px'.
  // Unitless values (raw numbers) round-trip without a unit suffix.
  //
  // Returns a teardown function that removes the listeners (used when the
  // panel rebuilds rows so we don't accumulate handlers on detached nodes).
  // ---------------------------------------------------------------------------
  function attachScrubber(target, opts) {
    if (!target || !opts) return function() {};
    var readValue = opts.readValue || function() { return '0'; };
    var onScrub = opts.onScrub || function() {};
    var onCommit = opts.onCommit || onScrub;
    var onRevert = opts.onRevert || function() {};
    var stepBase = typeof opts.step === 'number' && opts.step > 0 ? opts.step : 1;

    // Make the target obviously interactive: ew-resize is the
    // industry-standard scrub cursor (Chrome devtools, Figma, Photoshop).
    // We append rather than replace so existing cursor declarations on the
    // element are overridden but related styles are preserved.
    try {
      target.style.cursor = 'ew-resize';
      target.style.userSelect = 'none';
      // Pointer events default to allowing native drag-select on text; the
      // scrubber needs the pointer events but not the selection, so
      // suppress selection explicitly.
      target.style.webkitUserSelect = 'none';
    } catch (e) { /* style setter may throw in unusual hosts; ignore */ }

    // Parse a CSS numeric value into {num, unit}. Falls back to {num: 0,
    // unit: ''} for unparseable input. Reuses NUMERIC_VALUE_RE so the
    // unit set tracked here stays in lockstep with detectControlType.
    function parseNumeric(str) {
      var s = String(str || '').trim();
      if (!NUMERIC_VALUE_RE.test(s)) return { num: 0, unit: '' };
      var m = s.match(/^(-?\d+\.?\d*)(px|rem|em|%|vw|vh)?$/);
      if (!m) return { num: 0, unit: '' };
      return { num: parseFloat(m[1]), unit: m[2] || '' };
    }

    function formatNumeric(num, unit) {
      // Round to 2 decimals to avoid floating-point noise; matches the
      // precision used by NumericSlider's formatOutput.
      var rounded = Math.round(num * 100) / 100;
      return unit ? rounded + unit : String(rounded);
    }

    // Per-scrub session state. Captured on pointerdown / first wheel and
    // cleared on pointerup / Escape so concurrent scrubs can't interleave.
    var session = null;
    var keydownAttached = false;
    var wheelIdleTimer = null;

    function startSession() {
      if (typeof opts.onBeforeStart === 'function' && opts.onBeforeStart() === false) {
        return false;
      }
      var initial = parseNumeric(readValue());
      session = {
        startNum: initial.num,
        currentNum: initial.num,
        unit: initial.unit,
        originalStr: formatNumeric(initial.num, initial.unit)
      };
      attachKeydown();
      return true;
    }

    function endSession(commit) {
      if (!session) return;
      var finalStr = formatNumeric(session.currentNum, session.unit);
      var delta = session.currentNum - session.startNum;
      var s = session;
      session = null;
      detachKeydown();
      if (commit) {
        onCommit(finalStr, delta);
      } else {
        onRevert(s.originalStr);
      }
    }

    // Pointer drag: track horizontal delta. requestPointerLock would be
    // even smoother (infinite drag distance) but adds permission UX
    // friction; the simple delta-from-start model matches the rest of
    // the panel's interaction style.
    var dragStartX = 0;
    var pointerCaptured = false;

    function onPointerDown(e) {
      // Left button only; ignore right-click context menu, middle-click
      // paste, and synthetic events without buttons (some test harnesses).
      if (e.button !== 0) return;
      // If a wheel-idle session is still pending, commit it before the
      // drag begins — the wheel ticks were intentional edits, so they
      // should be preserved. Then start a fresh drag session whose
      // baseline reads the post-wheel value.
      if (session) {
        if (wheelIdleTimer) {
          clearTimeout(wheelIdleTimer);
          wheelIdleTimer = null;
        }
        endSession(true);
      }
      if (!startSession()) return;
      dragStartX = e.clientX;
      pointerCaptured = false;
      try {
        // Pointer capture lets us keep receiving move events even if the
        // pointer leaves the target's bounding box mid-drag.
        if (target.setPointerCapture && typeof e.pointerId === 'number') {
          target.setPointerCapture(e.pointerId);
          pointerCaptured = true;
        }
      } catch (err) { /* setPointerCapture throws on stale pointers */ }
      // preventDefault suppresses native text-selection drag behaviour
      // that would otherwise hijack the drag gesture on the label.
      if (e.preventDefault) e.preventDefault();
    }

    function onPointerMove(e) {
      if (!session) return;
      var dx = e.clientX - dragStartX;
      // Shift accelerates by 10×, matching Chrome devtools and Figma.
      var step = stepBase * (e.shiftKey ? 10 : 1);
      session.currentNum = session.startNum + dx * step;
      onScrub(formatNumeric(session.currentNum, session.unit), session.currentNum - session.startNum);
    }

    function onPointerUp(e) {
      if (!session) return;
      try {
        if (pointerCaptured && target.releasePointerCapture && typeof e.pointerId === 'number') {
          target.releasePointerCapture(e.pointerId);
        }
      } catch (err) { /* releasePointerCapture can throw if capture lost */ }
      pointerCaptured = false;
      // A click on the label without a drag changed nothing: no edit.
      if (session.currentNum === session.startNum) {
        session = null;
        detachKeydown();
        return;
      }
      endSession(true);
    }

    // Wheel: each tick is one step (or 10 with shift). passive: false is
    // mandatory because we need preventDefault() to suppress page scroll
    // — without it the page jumps every time the user scrubs over a
    // property and the scrubber feels broken. The wheelIdleTimer treats
    // a pause as commit so the design-state mirror gets a final value.
    function onWheel(e) {
      // Only with Alt held: a plain wheel over the label column scrolls the
      // panel. Scrolling the list used to change values on the way.
      var focused = false;
      try { focused = target.getRootNode().activeElement === target; } catch (err) { focused = false; }
      if (!e.altKey && !focused && !session) return;
      if (!session && !startSession()) return;
      // deltaY > 0 means scrolling down; convention matches Chrome
      // devtools where down decrements. Inverted on macOS natural
      // scroll? No — we use the raw direction; users with natural
      // scroll get the inverted feel they already expect from other
      // scrubbers (Figma, Photoshop) on macOS.
      var direction = e.deltaY > 0 ? -1 : 1;
      var step = stepBase * (e.shiftKey ? 10 : 1);
      session.currentNum = session.currentNum + direction * step;
      onScrub(formatNumeric(session.currentNum, session.unit), session.currentNum - session.startNum);
      if (e.preventDefault) e.preventDefault();
      // Reset the idle timer on every tick; commit ~250ms after the
      // last tick so a continuous spin batches into one logical edit.
      if (wheelIdleTimer) clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(function() {
        wheelIdleTimer = null;
        endSession(true);
      }, 250);
    }

    // Escape revert: bound on document during an active session so the
    // user doesn't need to focus the scrub handle first. Detached on
    // session end to keep the global keydown surface lean.
    function onKeyDown(e) {
      if (!session) return;
      if (e.key === 'Escape') {
        if (wheelIdleTimer) {
          clearTimeout(wheelIdleTimer);
          wheelIdleTimer = null;
        }
        endSession(false);
        if (e.preventDefault) e.preventDefault();
      }
    }

    function attachKeydown() {
      if (keydownAttached) return;
      document.addEventListener('keydown', onKeyDown, true);
      keydownAttached = true;
    }

    function detachKeydown() {
      if (!keydownAttached) return;
      document.removeEventListener('keydown', onKeyDown, true);
      keydownAttached = false;
    }

    target.addEventListener('pointerdown', onPointerDown);
    target.addEventListener('pointermove', onPointerMove);
    target.addEventListener('pointerup', onPointerUp);
    target.addEventListener('pointercancel', onPointerUp);
    // passive: false required so onWheel can preventDefault page scroll.
    target.addEventListener('wheel', onWheel, { passive: false });

    return function teardown() {
      target.removeEventListener('pointerdown', onPointerDown);
      target.removeEventListener('pointermove', onPointerMove);
      target.removeEventListener('pointerup', onPointerUp);
      target.removeEventListener('pointercancel', onPointerUp);
      target.removeEventListener('wheel', onWheel);
      detachKeydown();
      if (wheelIdleTimer) {
        clearTimeout(wheelIdleTimer);
        wheelIdleTimer = null;
      }
      if (session) session = null;
    };
  }

  var BARE_NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;

  // Keyboard stepping on number inputs: ArrowUp/ArrowDown step by input.step,
  // Shift+Arrow steps by 10x input.step, routed through the normal input path.
  function attachNumberStepKeys(input, commit) {
    var stepping = false;
    input.addEventListener('keydown', function(e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      if (commit && input.value && !BARE_NUMBER.test(input.value)) return;
      stepping = true;
      var step = parseFloat(input.step);
      if (isNaN(step) || step <= 0) step = 1;
      var mult = e.shiftKey ? 10 : 1;
      var delta = (e.key === 'ArrowUp' ? 1 : -1) * step * mult;
      var cur = parseFloat(input.value || (commit && input.placeholder));
      if (isNaN(cur)) cur = 0;
      var next = cur + delta;
      var precision = step < 1 ? Math.ceil(-Math.log10(step)) : 0;
      next = parseFloat(next.toFixed(precision));
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Programmatic stepping does not fire a native change event.
    if (commit) input.addEventListener('keyup', function(e) {
      if (stepping && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        stepping = false;
        commit();
      }
    });
  }

  function unitButton(container, units, currentUnit, onChange, board) {
    var owner = null;
    var unitBtn = null;
    var openMenu = null;
    var activeOptIndex = 0;
    var optionEls = [];
    var outsideDownHandler = null;

    function closeUnitMenu(restoreFocus) {
      if (!openMenu) return;
      var m = openMenu;
      openMenu = null;
      if (owner) owner._closeUnitMenu = null;
      optionEls = [];
      if (m.parentNode) m.parentNode.removeChild(m);
      if (outsideDownHandler) {
        document.removeEventListener('mousedown', outsideDownHandler, true);
        outsideDownHandler = null;
      }
      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.pop('style-editor-unit-menu');
      }
      if (unitBtn) {
        unitBtn.setAttribute('aria-expanded', 'false');
      }
      if (!board && state.activeMenuCloser === closeUnitMenu) {
        state.activeMenuCloser = null;
      }
      if (restoreFocus && unitBtn && typeof unitBtn.focus === 'function') {
        try { unitBtn.focus(); } catch (e) { /* ignore */ }
      }
    }

    function setActiveOption(idx) {
      if (!optionEls.length) return;
      activeOptIndex = (idx + optionEls.length) % optionEls.length;
      for (var i = 0; i < optionEls.length; i++) {
        var isActive = (i === activeOptIndex);
        optionEls[i].tabIndex = isActive ? 0 : -1;
        optionEls[i].style.background = optionEls[i].getAttribute('aria-selected') === 'true' ? '#eef2ff' : isActive ? TOKENS.colors.surfaceAlt : 'transparent';
        if (isActive) {
          optionEls[i].setAttribute('data-active', '1');
        } else {
          optionEls[i].removeAttribute('data-active');
        }
      }
      try { optionEls[activeOptIndex].focus(); } catch (e) { /* ignore */ }
    }

    function showUnit() {
      unitBtn.textContent = currentUnit || '0';
      if (container.getAttribute('data-ui-kit') === 'field') {
        var caret = document.createElement('span');
        caret.style.cssText = 'display:inline-block;margin-left:4px;border:4px solid transparent;border-bottom:0;border-top-color:currentColor;vertical-align:middle';
        unitBtn.appendChild(caret);
      } else unitBtn.textContent += ' \u25be';
    }

    function chooseOption(idx) {
      var chosen = units[idx];
      closeUnitMenu(true);
      currentUnit = chosen;
      showUnit();
      onChange(chosen);
    }

    function handleMenuKeydown(e) {
      if (!openMenu) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setActiveOption(activeOptIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveOption(activeOptIndex - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        chooseOption(activeOptIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeUnitMenu(true);
      }
    }

    function openUnitMenu() {
      if (openMenu) {
        closeUnitMenu(true);
        return;
      }
      // A nested menu is a child of the popover. Keep its outside-click
      // handler and Escape entry alive while this listbox owns focus.
      owner = unitBtn.closest('[data-ui-kit=popover]');
      if (owner && owner._closeUnitMenu) owner._closeUnitMenu(false);
      if (!board && !owner && typeof state.activeMenuCloser === 'function') {
        state.activeMenuCloser(false);
      }

      var menu = document.createElement('div');
      menu.setAttribute('data-unit-menu', '1');
      menu.setAttribute('role', 'listbox');
      menu.setAttribute('aria-label', 'Unit');
      menu.tabIndex = -1;
      menu.setAttribute('data-ui-kit', 'unit-menu');
      if (!owner) ui.focus(menu);
      menu.style.cssText = [
        'position: fixed',
        'z-index: ' + (SE_Z.panel + 1),
        'background: ' + TOKENS.colors.surface,
        'border: 1px solid ' + TOKENS.colors.border,
        'border-radius:10px',
        'box-shadow:' + ui.shadow,
        'padding:4px',
        'min-width:72px',
        'display: flex',
        'flex-direction: column',
        'outline: none'
      ].join(';');

      optionEls = [];
      activeOptIndex = 0;
      for (var i = 0; i < units.length; i++) {
        (function(idx, u) {
          var optEl = document.createElement('button');
          optEl.type = 'button';
          optEl.setAttribute('role', 'option');
          optEl.setAttribute('data-unit-option', u);
          var isSelected = (u === currentUnit);
          optEl.setAttribute('aria-selected', isSelected ? 'true' : 'false');
          if (isSelected) activeOptIndex = idx;
          optEl.tabIndex = isSelected ? 0 : -1;
          optEl.textContent = u || '0';
          optEl.style.cssText = [
            'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            'font-size:12px;min-width:24px;height:26px;flex:none',
            'color: ' + (isSelected ? TOKENS.colors.primaryDark : TOKENS.colors.text),
            'background: ' + (isSelected ? TOKENS.colors.surfaceAlt : 'transparent'),
            'border: none',
            'border-radius: 4px',
            'padding:0 8px',
            'text-align: left',
            'cursor: pointer',
            'outline: none',
            'width: 100%',
            'box-sizing: border-box',
            'font-weight: ' + (isSelected ? '600' : '400')
          ].join(';');
          optEl.addEventListener('click', function(ev) {
            ev.stopPropagation();
            chooseOption(idx);
          });
          optEl.addEventListener('mouseenter', function() {
            setActiveOption(idx);
          });
          menu.appendChild(optEl);
          optionEls.push(optEl);
        })(i, units[i]);
      }

      menu.addEventListener('keydown', handleMenuKeydown);
      menu._closeMenu = function() { closeUnitMenu(true); };

      var hostPanel = board ? board.panel() : (unitBtn && unitBtn.closest && unitBtn.closest('#__devtool-style-panel')) ||
        (state.panel && unitBtn && state.panel.contains(unitBtn) ? state.panel : null);
      var menuHost = owner || hostPanel || (unitBtn && unitBtn.isConnected ? document.body : container);
      menuHost.appendChild(menu);

      openMenu = menu;
      if (owner) owner._closeUnitMenu = closeUnitMenu;
      else if (!board) state.activeMenuCloser = closeUnitMenu;
      unitBtn.setAttribute('aria-expanded', 'true');

      if (board) board.placeMenu(unitBtn, menu);
      else panelPlace.placeMenu(unitBtn, menu, hostPanel || state.panel);
      setActiveOption(activeOptIndex);

      if (!board && window.__devtoolOverlayStack) {
        window.__devtoolOverlayStack.push('style-editor-unit-menu', function() {
          closeUnitMenu(true);
        });
      }

      outsideDownHandler = function(e) {
        var path = typeof e.composedPath === 'function' ? e.composedPath() : null;
        if (path) {
          if (path.indexOf(menu) !== -1 || path.indexOf(unitBtn) !== -1) return;
        } else if (menu.contains(e.target) || unitBtn.contains(e.target)) {
          return;
        }
        closeUnitMenu(false);
      };
      document.addEventListener('mousedown', outsideDownHandler, true);
    }

    unitBtn = document.createElement('button');
    unitBtn.type = 'button';
    unitBtn.setAttribute('data-unit-button', '1');
    unitBtn.setAttribute('aria-haspopup', 'listbox');
    unitBtn.setAttribute('aria-expanded', 'false');
    showUnit();
    unitBtn.style.cssText = [
      'min-width: 24px',
      'min-height: 24px',
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 11px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 5px',
      'outline: none',
      'cursor: pointer',
      'flex-shrink: 0',
      'white-space: nowrap'
    ].join(';');
    unitBtn.addEventListener('focus', function() {
      unitBtn.style.borderColor = TOKENS.colors.primary;
    });
    unitBtn.addEventListener('blur', function() {
      unitBtn.style.borderColor = TOKENS.colors.border;
    });
    unitBtn.addEventListener('click', function(e) {
      e.stopPropagation();
      openUnitMenu();
    });
    unitBtn.addEventListener('keydown', function(e) {
      if (openMenu) {
        handleMenuKeydown(e);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        openUnitMenu();
      }
    });
    container.appendChild(unitBtn);
    return unitBtn;
  }

  // NumericSlider(property, value, unit, onChange) -- Reusable numeric slider control.
  // Returns a DOM element containing a synced range slider, number input,
  // and unit menu button.  onChange receives the formatted value+unit string
  // (e.g. "16px", "1.5rem", "0.8").
  function NumericSlider(property, value, unit, onChange, board) {
    var keyword = typeof value === 'string' && /^[a-z-]+$/i.test(value) ? value : '';
    var numValue = parseFloat(value) || 0;

    var currentUnit = unit || '';
    var range = numberValues.getRangeForProperty(property, numValue, currentUnit);
    var debounceTimer = null;

    // For unitless properties (opacity, a ratio line-height), suppress the
    // unit selector. A line-height with a unit keeps it.
    var isUnitless = (property === 'opacity' || (property === 'line-height' && !currentUnit));
    var units = ['px', 'rem', 'em', '%'];

    function formatOutput(num, u) {
      // Round to step precision to avoid floating point noise
      var precision = range.step < 1 ? Math.ceil(-Math.log10(range.step)) : 0;
      var rounded = parseFloat(num.toFixed(precision));
      if (isUnitless || !u) return String(rounded);
      return rounded + u;
    }

    var gesture;
    function endGesture() {
      if (board) {
        var raw = numberInput.value.trim();
        // A typed expression or explicit unit replaces the whole value.
        onChange(BARE_NUMBER.test(raw) ? raw + currentUnit : raw);
        return;
      }
      if (gesture && gesture.frame) {
        frameClient.restoreFrameGesture();
        if (state.frameClient === gesture.frame && gesture.scope === editScope.editScopeLabel() &&
            this.value !== '' && typeof onChange === 'function') onChange(formatOutput(numValue, currentUnit));
      }
      gesture = null;
    }
    function numericInput() {
      if (board) return board.preview(property, String(numValue) + currentUnit);
      var fc = state.frameClient;
      if (!fc || !fc.elements || (fc.elements.length === 1 && !fc.selector)) {
        debouncedOnChange();
        return;
      }
      gesture = { frame: fc, scope: editScope.editScopeLabel() };
      frameClient.previewFrameGesture(property, [formatOutput(numValue, currentUnit)]);
    }
    function debouncedOnChange() {
      clearTimeout(debounceTimer);
      // One history step per field commit or slider gesture, even on a
      // slow drag. Capture the target before the delayed callback.
      var target = state.editTarget;
      if (!gesture) gesture = {};
      var options = target ? { gesture: gesture } : undefined;
      debounceTimer = setTimeout(function() {
        if (typeof onChange === 'function' && target === state.editTarget) {
          if (options) onChange(formatOutput(numValue, currentUnit), options);
          else onChange(formatOutput(numValue, currentUnit));
        }
      }, 16);
    }

    // Container
    var container = document.createElement('div');
    container.style.cssText = [
      'display: flex',
      'align-items: center',
      'gap: 4px',
      'width: 100%',
      'min-width: 0',
      'max-width: 100%',
      'box-sizing: border-box'
    ].join(';');

    // Range slider: hidden by default unless property is commonly scrubbed
    // (opacity, font-weight, line-height); revealed on row hover or focus.
    // Hidden with visibility so it keeps its space: a slider that appeared
    // on hover pushed the number and unit button 130px right, out from
    // under the pointer.
    var alwaysShowSlider = !!board || !!styleRows.ALWAYS_SLIDER_PROPERTIES[property];
    var slider = document.createElement('input');
    slider.type = 'range';
    slider.setAttribute('data-numeric-slider', '1');
    if (board) slider.setAttribute('aria-label', 'Adjust ' + property);
    if (alwaysShowSlider) slider.setAttribute('data-slider-always', '1');
    slider.min = String(range.min);
    slider.max = String(range.max);
    slider.step = String(range.step);
    slider.disabled = !!keyword;
    if (!keyword) slider.value = String(numValue);
    slider.style.cssText = [
      'flex: 1 1 32px',
      'min-width: 0',
      'max-width: 100%',
      'height: 4px',
      'cursor: pointer',
      alwaysShowSlider ? '' : 'visibility: hidden'
    ].filter(Boolean).join(';');
    container.appendChild(slider);

    // Number input (sized dynamically from 5ch to 10ch)
    var numberInput = document.createElement('input');
    numberInput.type = board ? 'text' : 'number';
    if (board) numberInput.setAttribute('aria-label', property);
    numberInput.min = String(range.min);
    numberInput.max = String(range.max);
    numberInput.step = String(range.step);
    numberInput.placeholder = keyword;
    numberInput.value = keyword ? '' : String(numValue);
    numberInput.style.cssText = [
      'font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      'font-size: 12px',
      'color: ' + TOKENS.colors.text,
      'background: ' + TOKENS.colors.surface,
      'border: 1px solid ' + TOKENS.colors.border,
      'border-radius: ' + TOKENS.radius.sm,
      'padding: 2px 4px',
      'flex-shrink: 0',
      'outline: none',
      'box-sizing: border-box',
      '-moz-appearance: textfield'
    ].join(';');

    function sizeNumberInput() {
      var text = numberInput.value || numberInput.placeholder;
      var ch = Math.max(5, Math.min(10, text.length + 2));
      // The text's own width plus the field's padding and border (border-box),
      // so a 5-10 character value is never clipped.
      numberInput.style.width = 'calc(' + ch + 'ch + 10px)';
      numberInput.title = text;
    }
    sizeNumberInput();

    numberInput.addEventListener('focus', function() {
      numberInput.style.borderColor = TOKENS.colors.primary;
    });
    numberInput.addEventListener('blur', function() {
      numberInput.style.borderColor = TOKENS.colors.border;
    });
    attachNumberStepKeys(numberInput, board && endGesture);
    container.appendChild(numberInput);

    // Unit menu button + hidden backing select (hidden for unitless properties)
    var unitSelect = null;
    var unitBtn = null;

    function applyUnitChange(newUnit) {
      if (!newUnit || slider.disabled) return;
      numValue = numberValues.convertUnit(numValue, currentUnit, newUnit, property, board);
      if (board) return onChange(String(numValue) + newUnit);
      currentUnit = newUnit;
      if (unitSelect) unitSelect.value = currentUnit;
      if (unitBtn) unitBtn.textContent = currentUnit + ' \u25be';

      // Recalculate range heuristics scaled to the new unit
      var baseRange = numberValues.getRangeForProperty(property, numValue, currentUnit);
      range = baseRange;
      updateRangeBounds();
      syncControls();
      debouncedOnChange();
    }

    if (!isUnitless && currentUnit) {
      unitSelect = document.createElement('select');
      unitSelect.style.display = 'none';
      unitSelect.setAttribute('aria-hidden', 'true');
      unitSelect.tabIndex = -1;
      for (var ui = 0; ui < units.length; ui++) {
        var opt = document.createElement('option');
        opt.value = units[ui];
        opt.textContent = units[ui];
        if (units[ui] === currentUnit) opt.selected = true;
        unitSelect.appendChild(opt);
      }
      container.appendChild(unitSelect);

      unitBtn = unitButton(container, units, currentUnit, applyUnitChange, board);
    }

    // Sync controls from current numValue
    function syncControls() {
      slider.value = String(numValue);
      numberInput.value = String(numValue);
      sizeNumberInput();
    }

    // Update range bounds (used when unit changes and ranges need recalculation)
    function updateRangeBounds() {
      slider.min = String(range.min);
      slider.max = String(range.max);
      slider.step = String(range.step);
      numberInput.min = String(range.min);
      numberInput.max = String(range.max);
      numberInput.step = String(range.step);
    }

    slider.addEventListener('change', endGesture);
    numberInput.addEventListener('change', endGesture);
    if (keyword && unitBtn) unitBtn.hidden = true;

    // Slider input
    slider.addEventListener('input', function() {
      if (slider.disabled) return;
      numValue = parseFloat(slider.value);
      numberInput.value = String(numValue);
      sizeNumberInput();
      numericInput();
    });

    // Number input
    numberInput.addEventListener('input', function() {
      sizeNumberInput();
      if (board && !BARE_NUMBER.test(numberInput.value)) return board.restore();
      var parsed = parseFloat(numberInput.value);
      if (!isNaN(parsed)) {
        slider.disabled = false;
        numberInput.placeholder = '';
        if (unitBtn) unitBtn.hidden = false;
        numValue = parsed;
        slider.value = String(numValue);
        numericInput();
      }
    });

    // Backing unit select change: convert the current value to the new unit
    if (unitSelect) {
      unitSelect.addEventListener('change', function() {
        applyUnitChange(unitSelect.value);
      });
    }

    return container;
  }

  // A shared field for the collapsed four-side row. Keep mixed units,
  // auto and elliptical radii lossless. Each expanded side has its own row.
  function MultiValueInput(property, value, onChange) {
    var single = numberValues.parseNumericUnit(value);
    if (property === 'margin' && value === 'auto') return NumericSlider(property, value, 'px', onChange);
    if (single) return NumericSlider(property, single.num, single.unit, onChange);
    var wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;gap:4px';
    var field = valueControls.TextInput(value, function(next) {
      onChange(next);
      styleRows.refreshRowForProperty(property);
    });
    field.title = value;
    field.style.minWidth = '0';
    wrap.appendChild(field);
    return wrap;
  }

  return {
    attachScrubber: attachScrubber,
    unitButton: unitButton,
    NumericSlider: NumericSlider,
    MultiValueInput: MultiValueInput
  };
});
