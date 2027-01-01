// The page's events, each turned into an interaction.
window.__devtool_part('interaction/listeners', [
  'interaction/shared', 'interaction/settings', 'interaction/stamps', 'interaction/targets',
  'interaction/recording', 'interaction/sending'
], function(
  shared, settings, stamps, targets, recording, sending
) {
  'use strict';

  var utils = window.__devtool_utils;
  var hasAddEventListener = typeof document.addEventListener === 'function';
  var hasElementFromPoint = typeof document.elementFromPoint === 'function';

  // Safe event handlers - each wrapped in try-catch
  function handleClick(e) {
    try {
      var stamp = stamps.stampNow();
      var start = stamps.clickStart(e && e.target, stamp);
      flushPendingInputs();
      recording.resetInteractionTime();
      // A click on a <label> makes the browser click its control too
      // (a second click event, on the checkbox or radio). Recording both
      // replays two clicks, which toggle a checkbox back; the control's
      // own click is the one recorded.
      if (!forwardedLabelClick(e && e.target)) {
        recording.recordInteraction('click', e, null, { stamp: stamp, start: start, replay: true });
      }
      if (sending.navigatesAway(e && e.target)) sending.flushNow();
    } catch (err) {
      settings.reportError('handleClick_failed', err);
    }
  }

  // forwardedLabelClick reports whether a click landed on a label (or text
  // inside one) whose control the browser is about to click as well.
  function forwardedLabelClick(el) {
    try {
      var cur = el;
      for (var hops = 0; cur && hops < 20; hops++, cur = cur.parentNode) {
        if (cur.nodeType !== 1) continue;
        var tag = String(cur.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'button') return false;
        if (tag === 'label') {
          var ctl = cur.control;
          if (!ctl) return false;
          var ct = String(ctl.type || '').toLowerCase();
          return ct === 'checkbox' || ct === 'radio';
        }
      }
    } catch (err) {
      // unknown: record the click
    }
    return false;
  }

  // isToggle reports whether el is a checkbox or radio: its click is the
  // step, and the input event the browser fires after it is not another.
  function isToggle(el) {
    try {
      if (!el || String(el.tagName || '').toLowerCase() !== 'input') return false;
      var t = String(el.type || '').toLowerCase();
      return t === 'checkbox' || t === 'radio';
    } catch (err) {
      return false;
    }
  }

  function handleDblClick(e) {
    try {
      recording.recordInteraction('dblclick', e, null, { replay: true });
    } catch (err) {
      settings.reportError('handleDblClick_failed', err);
    }
  }

  function handleKeyDown(e) {
    try {
      // Only track meaningful keys
      if (e && e.key && ['Control', 'Alt', 'Shift', 'Meta'].indexOf(e.key) !== -1) {
        return;
      }
      recording.resetInteractionTime();
      stamps.noteFieldStart(e && e.target);
      recording.recordInteraction('keydown', e);
    } catch (err) {
      settings.reportError('handleKeyDown_failed', err);
    }
  }

  function handleInput(e) {
    try {
      if (!e || !e.target) return;

      var target = e.target;
      var key = null;
      // A checkbox or radio fires input after its click; the click is the
      // step (replay clicks it), so the input is not recorded as another.
      if (isToggle(target)) return;

      try {
        if (utils && typeof utils.generateSelector === 'function') {
          key = utils.generateSelector(target);
        }
      } catch (err) {
        // Selector generation failed - use fallback
        key = 'input-' + Date.now();
      }

      if (!key) return;

      // Clear existing debounce. The stamp is the latest keystroke's: the
      // field's value is recorded once, after typing pauses, but in the
      // user's sequence it belongs where the typing happened.
      try {
        if (shared.inputDebounce[key]) {
          clearTimeout(shared.inputDebounce[key].timer);
        }
      } catch (err) {
        // clearTimeout failed
      }

      // The typing began at the field's focus or first keystroke, or with
      // this input when neither was seen (a value set by script).
      var prev = shared.inputDebounce[key];
      var stamp = stamps.stampNow();
      var start = prev ? prev.start : (shared.fieldStart && shared.fieldStart.el === target ? shared.fieldStart.stamp : stamp);
      var pending = { event: e, target: target, field: targets.typedField(e), stamp: stamp, start: start, timer: null };
      shared.inputDebounce[key] = pending;
      try {
        pending.timer = setTimeout(function() { emitInput(key, pending); }, settings.config.debounceInput);
      } catch (err) {
        // setTimeout failed - record immediately
        emitInput(key, pending);
      }

    } catch (err) {
      settings.reportError('handleInput_failed', err);
    }
  }

  // emitInput records one field's debounced value, once.
  function emitInput(key, pending) {
    try {
      if (shared.inputDebounce[key] !== pending) return;
      delete shared.inputDebounce[key];
      try { clearTimeout(pending.timer); } catch (err) { /* already fired */ }
      var value = '';
      // A password field's value only with record-passwords on.
      try {
        if (pending.target.value && (!targets.isPasswordField(pending.field, pending.target) || targets.recordPasswords())) {
          value = String(pending.target.value).substring(0, settings.config.truncateText);
        }
      } catch (err) {
        // Value extraction failed
      }
      // replay: a field is named by its label where CSS could only name
      // it by position (utils.replaySelector).
      // The next typing in this field starts afresh.
      if (shared.fieldStart && shared.fieldStart.el === pending.target) shared.fieldStart = null;
      recording.recordInteraction('input', pending.event, { value: value }, { stamp: pending.stamp, start: pending.start, replay: true, field: pending.field });
    } catch (err) {
      settings.reportError('input_debounce_callback_failed', err);
    }
  }

  // flushPendingInputs records every debounced input now. A click or
  // submit can navigate away before a debounce fires, and the typed value
  // is what the next step needs.
  function flushPendingInputs() {
    try {
      for (var k in shared.inputDebounce) {
        if (Object.prototype.hasOwnProperty.call(shared.inputDebounce, k)) emitInput(k, shared.inputDebounce[k]);
      }
    } catch (err) {
      settings.reportError('flush_pending_inputs_failed', err);
    }
  }

  function handleFocus(e) {
    try {
      stamps.noteFieldStart(e && e.target, true);
      recording.recordInteraction('focus', e);
    } catch (err) {
      settings.reportError('handleFocus_failed', err);
    }
  }

  function handleBlur(e) {
    try {
      recording.recordInteraction('blur', e);
    } catch (err) {
      settings.reportError('handleBlur_failed', err);
    }
  }

  function handleScroll(e) {
    try {
      var now = Date.now();
      if (now - shared.lastScroll < settings.config.debounceScroll) return;
      shared.lastScroll = now;

      var scrollTarget = e.target;
      try {
        if (e.target === document) {
          scrollTarget = document.documentElement;
        }
      } catch (err) {
        scrollTarget = document.documentElement || e.target;
      }

      var scrollX = 0;
      var scrollY = 0;

      try {
        scrollX = window.scrollX || document.documentElement.scrollLeft || 0;
        scrollY = window.scrollY || document.documentElement.scrollTop || 0;
      } catch (err) {
        // Scroll position access failed
      }

      recording.recordInteraction('scroll', {
        target: scrollTarget,
        clientX: undefined,
        clientY: undefined
      }, {
        scroll_position: {
          x: scrollX,
          y: scrollY
        }
      }, { skipText: true });

    } catch (err) {
      settings.reportError('handleScroll_failed', err);
    }
  }

  function handleSubmit(e) {
    try {
      var stamp = stamps.stampNow();
      flushPendingInputs();
      // The button (or input) that submitted, so replay can click it and
      // run the same handlers; null for Enter in a field.
      var extra = null;
      try {
        if (e && e.submitter && utils && typeof utils.generateSelector === 'function') {
          var sub = typeof utils.replaySelector === 'function' ? utils.replaySelector(e.submitter) : utils.generateSelector(e.submitter);
          if (sub) extra = { submitter: sub };
        }
      } catch (err) {
        // submitter selector failed - record the submit without it
      }
      recording.recordInteraction('submit', e, extra, { stamp: stamp });
      // A native submit unloads the page; a framework's handler that
      // prevents it costs one early beacon.
      sending.flushNow();
    } catch (err) {
      settings.reportError('handleSubmit_failed', err);
    }
  }

  function handleContextMenu(e) {
    try {
      recording.recordInteraction('contextmenu', e);
    } catch (err) {
      settings.reportError('handleContextMenu_failed', err);
    }
  }

  function handleMouseMove(e) {
    try {
      if (!e) return;

      var now = Date.now();

      // Only sample if within window
      if (now - shared.lastInteractionTime > settings.config.mouseMoveWindow) {
        return;
      }

      var interactionTime = now - shared.interactionTimeBase;

      // Sample at interval
      if (interactionTime - shared.lastMouseSampleTime < settings.config.mouseMoveInterval) {
        return;
      }
      shared.lastMouseSampleTime = interactionTime;

      var sample = {
        event_type: 'mousemove',
        position: {
          client_x: e.clientX || 0,
          client_y: e.clientY || 0,
          page_x: e.pageX || 0,
          page_y: e.pageY || 0
        },
        wall_time: now,
        interaction_time: interactionTime,
        timestamp: now
      };

      // Get element under cursor
      try {
        if (hasElementFromPoint && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
          var target = document.elementFromPoint(e.clientX, e.clientY);
          if (target) {
            sample.target = targets.getTargetInfo(target, { skipText: true });
          }
        }
      } catch (err) {
        // elementFromPoint failed
      }

      try {
        shared.mouseMoveBuffer.push(sample);

        // Trim buffer
        var cutoff = now - settings.config.mouseMoveWindow;
        while (shared.mouseMoveBuffer.length > 0 && shared.mouseMoveBuffer[0] && shared.mouseMoveBuffer[0].wall_time < cutoff) {
          shared.mouseMoveBuffer.shift();
        }
      } catch (err) {
        settings.reportError('mousemove_buffer_management_failed', err);
      }

    } catch (err) {
      settings.reportError('handleMouseMove_failed', err);
    }
  }

  // Safe listener attachment
  function attachListeners() {
    try {
      if (!hasAddEventListener) {
        console.warn('[DevTool][Interaction] addEventListener not available');
        return;
      }

      var listeners = [
        ['pointerdown', stamps.handlePress],
        ['mousedown', stamps.handlePress],
        ['click', handleClick],
        ['dblclick', handleDblClick],
        ['keydown', handleKeyDown],
        ['input', handleInput],
        ['focus', handleFocus],
        ['blur', handleBlur],
        ['scroll', handleScroll],
        ['submit', handleSubmit],
        ['contextmenu', handleContextMenu],
        ['mousemove', handleMouseMove]
      ];

      for (var i = 0; i < listeners.length; i++) {
        try {
          document.addEventListener(listeners[i][0], listeners[i][1], true);
        } catch (e) {
          settings.reportError('addEventListener_' + listeners[i][0] + '_failed', e);
        }
      }
      // The last chance to send what is queued before the document goes
      // (a navigation the click and submit checks did not foresee: a
      // script setting location, a redirect, the user's back button).
      try {
        window.addEventListener('pagehide', function() { sending.flushNow(); }, true);
      } catch (e) {
        settings.reportError('addEventListener_pagehide_failed', e);
      }

    } catch (e) {
      settings.reportError('attachListeners_failed', e);
    }
  }

  return {
    flushPendingInputs: flushPendingInputs,
    attachListeners: attachListeners
  };
});
