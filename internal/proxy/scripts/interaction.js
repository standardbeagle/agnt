// User interaction tracking module for DevTool
// Tracks mouse, keyboard, and form interactions
//
// INDUSTRIAL-STRENGTH ERROR HANDLING:
// - Top-level error boundary
// - All event handlers wrapped in try-catch
// - Safe DOM operations throughout
// - Input validation on all functions
// - Graceful degradation on failures

(function() {
  'use strict';

  // Top-level error boundary
  try {
    // Dependency validation
    var utils = window.__devtool_utils;
    var core = window.__devtool_core;

    if (!utils || typeof utils.generateSelector !== 'function') {
      console.error('[DevTool][Interaction] Missing or invalid utils dependency');
      return;
    }

    if (!core || typeof core.send !== 'function') {
      console.error('[DevTool][Interaction] Missing or invalid core dependency');
      return;
    }

    // Feature detection
    var hasAddEventListener = typeof document.addEventListener === 'function';
    var hasElementFromPoint = typeof document.elementFromPoint === 'function';

    if (!hasAddEventListener) {
      console.error('[DevTool][Interaction] addEventListener not supported - tracking disabled');
      return;
    }

    // Error reporting
    function reportError(context, error) {
      try {
        if (core && typeof core.reportError === 'function') {
          core.reportError('[Interaction] ' + context, error);
        } else {
          console.error('[DevTool][Interaction]', context, error);
        }
      } catch (e) {
        console.error('[DevTool][Interaction] Error reporting failed:', e);
      }
    }

    // Configuration with safe defaults
    var config = {
      maxHistorySize: 500,
      debounceScroll: 100,
      debounceInput: 300,
      truncateText: 100,
      mouseMoveWindow: 60000,
      mouseMoveInterval: 100,
      sendBatchSize: 10,
      sendInterval: 1000
    };

    // State
    var mouseMoveBuffer = [];
    var lastInteractionTime = 0;
    var lastMouseSampleTime = 0;
    var interactionTimeBase = 0;
    var interactions = [];
    var interactionIndex = 0;
    var pendingBatch = [];
    var MAX_PENDING_BATCH = 300; // hard cap; oldest entries dropped on overflow
    var batchDropped = 0;        // total records dropped from pendingBatch
    var lastScroll = 0;
    var inputDebounce = {};
    var batchTimer = null;
    // eventSeq orders events stamped in the same millisecond; with pageTime
    // it is the event's place in the user's sequence (see stampNow).
    var eventSeq = 0;

    // stampNow is taken when the event happens, not when it is recorded or
    // sent: a debounced input is recorded 300ms after its last keystroke and
    // sent in a batch, so its record time can fall after a click that came
    // later. page_time is the page's monotonic clock on the epoch scale
    // (performance.timeOrigin + performance.now()), so stamps from successive
    // documents still order.
    // DOC_ID names this document: a new page load runs this script again and
    // gets another. The recorder tells a click that loaded a new page (the
    // next event has another doc) from one that did not.
    var DOC_ID = (function() {
      var t = 0;
      try { t = Math.round(performance.timeOrigin || 0); } catch (e) { t = 0; }
      return String(t || Date.now()) + '-' + Math.random().toString(36).slice(2, 10);
    })();

    // An interaction begins before the event that is recorded for it: a
    // click with its pointerdown or mousedown, a typed value with the field's
    // focus or its first keystroke (the value is recorded once typing
    // pauses, stamped by the last keystroke). A page can start requests at
    // any of those moments (a fetch on mousedown, a search per keystroke),
    // and the recorder credits a request to the step whose interaction had
    // begun by then. start_time and start_seq stamp that beginning, on the
    // same clock as page_time and seq.
    // pressStart is the last pointerdown or mousedown: { el, stamp }.
    var pressStart = null;
    // fieldStart is when the user began on a field: its focus, else its
    // first keystroke since its value was last recorded: { el, stamp }.
    var fieldStart = null;
    // A press older than this is not the start of the click that follows.
    var PRESS_START_MAX_MS = 10000;

    function related(a, b) {
      try {
        return !!a && !!b && (a === b || (a.contains && a.contains(b)) || (b.contains && b.contains(a)));
      } catch (e) {
        return false;
      }
    }

    function handlePress(e) {
      try {
        var el = e && e.target;
        // mousedown follows pointerdown for the same press: keep the first.
        if (e.type === 'mousedown' && pressStart && pressStart.el === el && pressStart.type === 'pointerdown') return;
        pressStart = { el: el, stamp: stampNow(), type: e.type };
      } catch (err) {
        reportError('handlePress_failed', err);
      }
    }

    // clickStart is the stamp of the press that began a click on el, or null.
    function clickStart(el, stamp) {
      var p = pressStart;
      pressStart = null;
      if (!p || !related(p.el, el)) return null;
      if (stamp.page_time - p.stamp.page_time > PRESS_START_MAX_MS) return null;
      return p.stamp;
    }

    // noteFieldStart notes that the user began on field el. A focus that a
    // press gave the field (a click into it) is that click's: its typing
    // begins at the first keystroke.
    function noteFieldStart(el, byFocus) {
      if (!el || (fieldStart && fieldStart.el === el)) return;
      if (byFocus && pressStart && related(pressStart.el, el)) return;
      fieldStart = { el: el, stamp: stampNow() };
    }

    // currentHref is the page's path and query when an event happens.
    function currentHref() {
      try { return String(location.pathname || '') + String(location.search || ''); } catch (e) { return ''; }
    }

    function stampNow() {
      var t = 0;
      try {
        if (typeof performance !== 'undefined' && performance.now) {
          t = (performance.timeOrigin || performance.timing && performance.timing.navigationStart || 0) + performance.now();
        }
      } catch (e) { t = 0; }
      if (!t) t = Date.now();
      eventSeq++;
      return { page_time: t, seq: eventSeq, href: currentHref() };
    }

    // Safe array conversion for classList
    function classListToArray(classList) {
      if (!classList) return [];

      try {
        var arr = [];
        for (var i = 0; i < Math.min(classList.length, 5); i++) {
          arr.push(classList[i]);
        }
        return arr;
      } catch (e) {
        reportError('classList_conversion_failed', e);
        return [];
      }
    }

    // Safe attribute getter
    function safeGetAttribute(element, attrName) {
      if (!element || !attrName) return null;

      try {
        if (typeof element.hasAttribute === 'function' &&
            typeof element.getAttribute === 'function') {
          if (element.hasAttribute(attrName)) {
            return element.getAttribute(attrName);
          }
        }
      } catch (e) {
        // getAttribute failed - return null
      }
      return null;
    }

    // Bounded enqueue for the send batch (same contract as mutation.js):
    // drop-oldest at MAX_PENDING_BATCH so a burst of events, or a transport
    // that drains slower than the page produces, cannot grow the queue
    // without bound.
    function queueBatchRecord(record) {
      pendingBatch.push(record);
      if (pendingBatch.length > MAX_PENDING_BATCH) {
        var overflow = pendingBatch.length - MAX_PENDING_BATCH;
        pendingBatch.splice(0, overflow);
        batchDropped += overflow;
      }
    }

    // Most text nodes boundedText will visit for one element.
    var MAX_TEXT_NODES = 200;

    // boundedText returns up to max characters of el's text by walking text
    // nodes and stopping as soon as it has enough. It never reads innerText:
    // that forces layout and serialises the whole subtree, which for a click
    // on <body> is the entire page.
    function boundedText(el, max) {
      try {
        if (!el || typeof document.createTreeWalker !== 'function') return '';
        var walker = document.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */, null);
        var out = '';
        var visited = 0;
        var node;
        while (out.length < max && visited < MAX_TEXT_NODES && (node = walker.nextNode())) {
          visited++;
          var parentTag = node.parentNode && node.parentNode.nodeName;
          if (parentTag === 'SCRIPT' || parentTag === 'STYLE' || parentTag === 'NOSCRIPT') continue;
          var piece = String(node.nodeValue || '').replace(/\s+/g, ' ');
          if (piece === ' ' && (out === '' || out.charAt(out.length - 1) === ' ')) continue;
          out += piece;
        }
        return out.replace(/^\s+|\s+$/g, '').substring(0, max);
      } catch (e) {
        return '';
      }
    }

    // resolveTarget maps an event target to the element worth recording.
    // Anything that is not an Element (document, window, text node) yields
    // null. An element outside the HTML namespace — the <svg>/<path> an icon
    // button hands back as event.target — resolves to its nearest HTML
    // ancestor, which is the control the user meant to press; a standalone
    // SVG document keeps the element itself.
    function resolveTarget(el) {
      try {
        if (!el || el.nodeType !== 1) return null;
        if (el instanceof HTMLElement) return { el: el, via: undefined };
        var cur = el.parentNode;
        var hops = 0;
        while (cur && hops++ < 50) {
          if (cur.nodeType === 1 && cur instanceof HTMLElement) {
            return { el: cur, via: el.tagName ? String(el.tagName).toLowerCase() : 'unknown' };
          }
          cur = cur.parentNode;
        }
        return { el: el, via: undefined };
      } catch (e) {
        return null;
      }
    }

    // Generate target info with comprehensive error handling. opts.skipText
    // leaves the text out entirely — scroll and mousemove sample many times a
    // second and their target is often the document root.
    function getTargetInfo(rawEl, opts) {
      var resolved = resolveTarget(rawEl);
      if (!resolved) return null;
      var el = resolved.el;

      try {
        var text = '';
        if (!(opts && opts.skipText)) {
          text = boundedText(el, config.truncateText);
        }

        var attrs = {};
        var relevantAttrs = ['href', 'src', 'type', 'name', 'placeholder', 'role', 'aria-label'];

        for (var i = 0; i < relevantAttrs.length; i++) {
          try {
            var value = safeGetAttribute(el, relevantAttrs[i]);
            if (value !== null) {
              attrs[relevantAttrs[i]] = value;
            }
          } catch (e) {
            // Attribute access failed - skip
          }
        }

        var selector = null;
        try {
          if (utils && typeof utils.generateSelector === 'function') {
            selector = utils.generateSelector(el);
          }
        } catch (e) {
          reportError('selector_generation_failed', e);
        }

        // A click's replay name (utils.replaySelector): a control's role and
        // visible name, or a short text, where the CSS selector would be an
        // nth-of-type path. Only clicks need it, and it reads text, so it is
        // not computed for scrolls and mouse moves. It names the control a
        // click landed inside, so it is computed from the raw target.
        var replaySel;
        if (opts && opts.replay && utils && typeof utils.replaySelector === 'function') {
          try {
            var rs = utils.replaySelector(el);
            if (rs && rs !== selector) replaySel = rs;
          } catch (e) {
            reportError('replay_selector_failed', e);
          }
        }

        return {
          selector: selector,
          replay_selector: replaySel,
          tag: el.tagName ? el.tagName.toLowerCase() : 'unknown',
          id: el.id || undefined,
          classes: classListToArray(el.classList),
          text: text || undefined,
          attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
          // Set when the event landed on a non-HTML descendant (e.g. "svg",
          // "path") and was resolved up to this element.
          resolved_from: resolved.via
        };

      } catch (e) {
        reportError('getTargetInfo_failed', e);
        return null;
      }
    }

    // Input types that take no typed text; a keydown on them is not typing.
    var NON_TEXT_INPUT_TYPES = {
      button: 1, submit: 1, reset: 1, checkbox: 1, radio: 1, range: 1,
      color: 1, file: 1, image: 1
    };

    // recordPasswords reports the operator's record-passwords opt-in for this
    // proxy (.agnt.kdl), which the proxy publishes as
    // window.__devtool_record_passwords. Off, a password field's value and
    // keys are withheld; on, they are sent like any other field's. Either way
    // the event carries password: true, so the proxy can redact it for a
    // connection it does not trust.
    function recordPasswords() {
      return window.__devtool_record_passwords === true;
    }

    // typedField is the element the user is really in. A field inside a web
    // component's shadow root reaches this listener as the component itself.
    // Only valid while event is being dispatched.
    function typedField(event) {
      try {
        var inner = event.composedPath && event.composedPath()[0];
        if (inner && inner.nodeType === 1) return inner;
      } catch (e) {
        // composedPath failed - fall back to the target
      }
      return event.target;
    }

    // isPasswordField reports whether field, reported by the page as target,
    // takes a password: an input that is or was type="password", or a web
    // component that says it is one.
    function isPasswordField(field, target) {
      if (utils.isPasswordInput(field)) return true;
      try {
        return !!target && String(target.type).toLowerCase() === 'password';
      } catch (e) {
        return true; // unknown: withhold rather than risk recording the text
      }
    }

    // keyTargetKind classifies a keydown target for keystroke privacy:
    //   'password' — a password field: nothing about the key is recorded
    //                (with record-passwords on it is 'editable' instead).
    //   'editable' — any other place the user types (inputs, textareas,
    //                selects, contenteditable, and a web component that
    //                hides which part has the focus): typed characters are
    //                masked.
    //   'none'     — everything else: the key is a shortcut, recorded as is.
    function keyTargetKind(el, target) {
      try {
        if (isPasswordField(el, target)) return recordPasswords() ? 'editable' : 'password';
        if (!el || el.nodeType !== 1) return 'none';
        var tag = el.tagName ? String(el.tagName).toLowerCase() : '';
        if (tag === 'input') {
          var type = String(el.type || el.getAttribute('type') || 'text').toLowerCase();
          return NON_TEXT_INPUT_TYPES[type] ? 'none' : 'editable';
        }
        if (tag === 'textarea' || tag === 'select' || tag.indexOf('-') !== -1) return 'editable';
        if (el.isContentEditable === true) return 'editable';
        // isContentEditable is layout-free but not implemented everywhere;
        // the attribute walk is the fallback.
        if (typeof el.closest === 'function' &&
            el.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')) {
          return 'editable';
        }
        return 'none';
      } catch (e) {
        // Unknown target: mask rather than risk recording typed text.
        return 'editable';
      }
    }

    // keyInfoFor builds the recorded key record. What shortcut debugging needs
    // survives — modifier combos and non-printing keys (Enter, Escape, Tab,
    // arrows). What a keylogger needs does not: a character typed into an
    // editable target is replaced by a masked marker, and a password field
    // records neither the key nor its modifiers.
    function keyInfoFor(event, field) {
      var kind = keyTargetKind(field, event.target);
      if (kind === 'password') {
        return { key: '', code: '', masked: true };
      }
      var key = event.key || '';
      var isCombo = !!(event.ctrlKey || event.metaKey || event.altKey);
      // A single code point is a typed character; named keys are longer.
      var isPrintable = key.length === 1 || (key.length === 2 && key.charCodeAt(0) >= 0xD800 && key.charCodeAt(0) <= 0xDBFF);
      if (kind === 'editable' && isPrintable && !isCombo) {
        return { key: '', code: '', masked: true };
      }
      return {
        key: key,
        code: event.code || '',
        ctrl: event.ctrlKey || undefined,
        alt: event.altKey || undefined,
        shift: event.shiftKey || undefined,
        meta: event.metaKey || undefined
      };
    }

    // Safe interaction recording. opts.skipText is passed through to
    // getTargetInfo for high-frequency events; opts.field is the event's
    // typedField when it is recorded after its dispatch.
    function recordInteraction(eventType, event, extra, opts) {
      if (!event || typeof eventType !== 'string') return;

      try {
        var target = event.target || event.srcElement;

        // Skip agnt/devtool UI elements
        if (utils.isDevtoolElement && utils.isDevtoolElement(target)) return;

        var targetInfo = getTargetInfo(target, opts);
        if (!targetInfo) return;

        var stamp = (opts && opts.stamp) || stampNow();
        var interaction = {
          event_type: eventType,
          target: targetInfo,
          timestamp: Date.now(),
          page_time: stamp.page_time,
          seq: stamp.seq,
          doc: DOC_ID,
          href: stamp.href || currentHref()
        };
        // When the interaction began, if before the event (see pressStart).
        var start = opts && opts.start;
        if (start && (start.page_time < stamp.page_time || (start.page_time === stamp.page_time && start.seq < stamp.seq))) {
          interaction.start_time = start.page_time;
          interaction.start_seq = start.seq;
        }

        var field = (opts && opts.field) || typedField(event);
        if (isPasswordField(field, target)) interaction.password = true;

        // Add position for mouse events
        try {
          if (event.clientX !== undefined) {
            interaction.position = {
              client_x: event.clientX || 0,
              client_y: event.clientY || 0,
              page_x: event.pageX || 0,
              page_y: event.pageY || 0
            };
          }
        } catch (e) {
          // Position extraction failed
        }

        // Add key info for keyboard events
        try {
          if (event.key !== undefined) {
            interaction.key = keyInfoFor(event, field);
          }
        } catch (e) {
          // Key info extraction failed
        }

        // Add extra data
        if (extra && typeof extra === 'object') {
          try {
            for (var key in extra) {
              if (extra.hasOwnProperty(key)) {
                interaction[key] = extra[key];
              }
            }
          } catch (e) {
            // Extra data merge failed
          }
        }

        // Store locally (circular buffer). A password goes to the proxy only,
        // which decides whether to keep it: this page can outlive the moment
        // a public URL is bound, and its history would still hold the text.
        try {
          var kept = interaction;
          if (interaction.password && interaction.value) kept = Object.assign({}, interaction, { value: '' });
          if (interactions.length < config.maxHistorySize) {
            interactions.push(kept);
          } else {
            interactions[interactionIndex % config.maxHistorySize] = kept;
          }
          interactionIndex++;
        } catch (e) {
          reportError('interaction_storage_failed', e);
        }

        // Queue for server
        try {
          queueBatchRecord(interaction);
        } catch (e) {
          reportError('batch_queue_failed', e);
        }

      } catch (e) {
        reportError('recordInteraction_failed', e);
      }
    }

    // Reset interaction time base
    function resetInteractionTime() {
      try {
        var now = Date.now();
        lastInteractionTime = now;
        interactionTimeBase = now;
        lastMouseSampleTime = 0;
      } catch (e) {
        reportError('resetInteractionTime_failed', e);
      }
    }

    // Safe event handlers - each wrapped in try-catch
    function handleClick(e) {
      try {
        var stamp = stampNow();
        var start = clickStart(e && e.target, stamp);
        flushPendingInputs();
        resetInteractionTime();
        // A click on a <label> makes the browser click its control too
        // (a second click event, on the checkbox or radio). Recording both
        // replays two clicks, which toggle a checkbox back; the control's
        // own click is the one recorded.
        if (!forwardedLabelClick(e && e.target)) {
          recordInteraction('click', e, null, { stamp: stamp, start: start, replay: true });
        }
        if (navigatesAway(e && e.target)) flushNow();
      } catch (err) {
        reportError('handleClick_failed', err);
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
        recordInteraction('dblclick', e, null, { replay: true });
      } catch (err) {
        reportError('handleDblClick_failed', err);
      }
    }

    function handleKeyDown(e) {
      try {
        // Only track meaningful keys
        if (e && e.key && ['Control', 'Alt', 'Shift', 'Meta'].indexOf(e.key) !== -1) {
          return;
        }
        resetInteractionTime();
        noteFieldStart(e && e.target);
        recordInteraction('keydown', e);
      } catch (err) {
        reportError('handleKeyDown_failed', err);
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
          if (inputDebounce[key]) {
            clearTimeout(inputDebounce[key].timer);
          }
        } catch (err) {
          // clearTimeout failed
        }

        // The typing began at the field's focus or first keystroke, or with
        // this input when neither was seen (a value set by script).
        var prev = inputDebounce[key];
        var stamp = stampNow();
        var start = prev ? prev.start : (fieldStart && fieldStart.el === target ? fieldStart.stamp : stamp);
        var pending = { event: e, target: target, field: typedField(e), stamp: stamp, start: start, timer: null };
        inputDebounce[key] = pending;
        try {
          pending.timer = setTimeout(function() { emitInput(key, pending); }, config.debounceInput);
        } catch (err) {
          // setTimeout failed - record immediately
          emitInput(key, pending);
        }

      } catch (err) {
        reportError('handleInput_failed', err);
      }
    }

    // emitInput records one field's debounced value, once.
    function emitInput(key, pending) {
      try {
        if (inputDebounce[key] !== pending) return;
        delete inputDebounce[key];
        try { clearTimeout(pending.timer); } catch (err) { /* already fired */ }
        var value = '';
        // A password field's value only with record-passwords on.
        try {
          if (pending.target.value && (!isPasswordField(pending.field, pending.target) || recordPasswords())) {
            value = String(pending.target.value).substring(0, config.truncateText);
          }
        } catch (err) {
          // Value extraction failed
        }
        // replay: a field is named by its label where CSS could only name
        // it by position (utils.replaySelector).
        // The next typing in this field starts afresh.
        if (fieldStart && fieldStart.el === pending.target) fieldStart = null;
        recordInteraction('input', pending.event, { value: value }, { stamp: pending.stamp, start: pending.start, replay: true, field: pending.field });
      } catch (err) {
        reportError('input_debounce_callback_failed', err);
      }
    }

    // flushPendingInputs records every debounced input now. A click or
    // submit can navigate away before a debounce fires, and the typed value
    // is what the next step needs.
    function flushPendingInputs() {
      try {
        for (var k in inputDebounce) {
          if (Object.prototype.hasOwnProperty.call(inputDebounce, k)) emitInput(k, inputDebounce[k]);
        }
      } catch (err) {
        reportError('flush_pending_inputs_failed', err);
      }
    }

    function handleFocus(e) {
      try {
        noteFieldStart(e && e.target, true);
        recordInteraction('focus', e);
      } catch (err) {
        reportError('handleFocus_failed', err);
      }
    }

    function handleBlur(e) {
      try {
        recordInteraction('blur', e);
      } catch (err) {
        reportError('handleBlur_failed', err);
      }
    }

    function handleScroll(e) {
      try {
        var now = Date.now();
        if (now - lastScroll < config.debounceScroll) return;
        lastScroll = now;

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

        recordInteraction('scroll', {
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
        reportError('handleScroll_failed', err);
      }
    }

    function handleSubmit(e) {
      try {
        var stamp = stampNow();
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
        recordInteraction('submit', e, extra, { stamp: stamp });
        // A native submit unloads the page; a framework's handler that
        // prevents it costs one early beacon.
        flushNow();
      } catch (err) {
        reportError('handleSubmit_failed', err);
      }
    }

    function handleContextMenu(e) {
      try {
        recordInteraction('contextmenu', e);
      } catch (err) {
        reportError('handleContextMenu_failed', err);
      }
    }

    function handleMouseMove(e) {
      try {
        if (!e) return;

        var now = Date.now();

        // Only sample if within window
        if (now - lastInteractionTime > config.mouseMoveWindow) {
          return;
        }

        var interactionTime = now - interactionTimeBase;

        // Sample at interval
        if (interactionTime - lastMouseSampleTime < config.mouseMoveInterval) {
          return;
        }
        lastMouseSampleTime = interactionTime;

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
              sample.target = getTargetInfo(target, { skipText: true });
            }
          }
        } catch (err) {
          // elementFromPoint failed
        }

        try {
          mouseMoveBuffer.push(sample);

          // Trim buffer
          var cutoff = now - config.mouseMoveWindow;
          while (mouseMoveBuffer.length > 0 && mouseMoveBuffer[0] && mouseMoveBuffer[0].wall_time < cutoff) {
            mouseMoveBuffer.shift();
          }
        } catch (err) {
          reportError('mousemove_buffer_management_failed', err);
        }

      } catch (err) {
        reportError('handleMouseMove_failed', err);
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
          ['pointerdown', handlePress],
          ['mousedown', handlePress],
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
            reportError('addEventListener_' + listeners[i][0] + '_failed', e);
          }
        }
        // The last chance to send what is queued before the document goes
        // (a navigation the click and submit checks did not foresee: a
        // script setting location, a redirect, the user's back button).
        try {
          window.addEventListener('pagehide', function() { flushNow(); }, true);
        } catch (e) {
          reportError('addEventListener_pagehide_failed', e);
        }

      } catch (e) {
        reportError('attachListeners_failed', e);
      }
    }

    // Safe batch send. A batch the socket did not take (not open yet: a
    // document that has just loaded) goes back to the front of the queue
    // instead of being dropped.
    function sendBatch() {
      try {
        if (pendingBatch.length === 0) return;

        var batch = pendingBatch.splice(0, config.sendBatchSize);

        var sent = false;
        if (core && typeof core.send === 'function') {
          sent = core.send('interactions', { events: batch }) !== false;
        }
        if (!sent) {
          pendingBatch = batch.concat(pendingBatch);
          if (pendingBatch.length > MAX_PENDING_BATCH) {
            var overflow = pendingBatch.length - MAX_PENDING_BATCH;
            pendingBatch.splice(0, overflow);
            batchDropped += overflow;
          }
        }
      } catch (e) {
        reportError('sendBatch_failed', e);
      }
    }

    // Most events in one beacon: a beacon's body is capped (64 KB in flight
    // per page in Chrome), so a long queue goes as several.
    var BEACON_BATCH = 40;

    // flushNow sends every queued event at once, typed values included, as
    // beacons (core.sendBeacon), which survive the document unloading. It
    // runs when the page is likely to go away: a form submit, a click on a
    // link or a submit button, pagehide. Waiting for the 1s batch timer lost
    // the click that loaded the next page, and everything queued with it.
    // Events keep their page stamp (page_time, seq), so the proxy orders them
    // with the socket's, across documents. Without a beacon transport the
    // socket is tried; what neither takes stays queued.
    function flushNow() {
      try {
        flushPendingInputs();
        while (pendingBatch.length > 0) {
          var chunk = pendingBatch.slice(0, BEACON_BATCH);
          var ok = false;
          if (core && typeof core.sendBeacon === 'function') {
            ok = core.sendBeacon('interactions', { events: chunk }) === true;
          }
          if (!ok && core && typeof core.send === 'function') {
            ok = core.send('interactions', { events: chunk }) !== false;
          }
          if (!ok) return;
          pendingBatch.splice(0, chunk.length);
        }
      } catch (e) {
        reportError('flushNow_failed', e);
      }
    }

    // navigatesAway reports whether a click on el is likely to unload the
    // page: it is in a link with an href that is not a fragment or script,
    // or it is a submit button of a form.
    function navigatesAway(el) {
      try {
        var cur = el;
        for (var hops = 0; cur && hops < 20; hops++, cur = cur.parentNode) {
          if (cur.nodeType !== 1) continue;
          var tag = String(cur.tagName || '').toLowerCase();
          if (tag === 'a' || tag === 'area') {
            var href = cur.getAttribute('href');
            if (!href) return false;
            href = String(href).replace(/^\s+/, '');
            return href.charAt(0) !== '#' && href.toLowerCase().indexOf('javascript:') !== 0;
          }
          if (tag === 'button') {
            var bt = String(cur.getAttribute('type') || 'submit').toLowerCase();
            return bt === 'submit' && !!cur.form;
          }
          if (tag === 'input') {
            var it = String(cur.type || '').toLowerCase();
            return (it === 'submit' || it === 'image') && !!cur.form;
          }
        }
      } catch (e) {
        // unknown: not flushed early; pagehide still flushes
      }
      return false;
    }

    // Start batch sender
    try {
      batchTimer = setInterval(function() {
        try {
          sendBatch();
        } catch (e) {
          reportError('batch_timer_callback_failed', e);
        }
      }, config.sendInterval);
    } catch (e) {
      reportError('setInterval_failed', e);
    }

    // Initialize — attach interaction listeners only in the canonical content
    // frame. Under the always-wrap model the chrome shell and passive foreign
    // frames must not capture interactions (the user interacts with the content
    // frame); this keeps exactly one interaction-listener set per page. Role is
    // resolved by the frames.js context adapter; standalone defaults to
    // attaching so non-wrapped pages keep full tracking. See
    // docs/responsive-canonical-target.md §5.
    try {
      var __frameRole = window.__devtool_context.role;
      if (!__frameRole || __frameRole === 'content') {
        attachListeners();
      }
    } catch (e) {
      reportError('initialization_failed', e);
    }

    // The interaction store is a circular buffer: once full, new entries
    // overwrite slot (interactionIndex % maxHistorySize), so raw array order
    // is NOT chronological after wrap. orderedInteractions() rebuilds
    // oldest→newest order from interactionIndex; every read goes through it.
    function orderedInteractions() {
      if (interactions.length < config.maxHistorySize) {
        return interactions.slice();
      }
      var head = interactionIndex % config.maxHistorySize;
      return interactions.slice(head).concat(interactions.slice(0, head));
    }

    // Export interactions API with input validation
    try {
      if (!window.__devtool_interactions) {
        window.__devtool_interactions = {
          getHistory: function(count) {
            try {
              count = typeof count === 'number' ? count : 50;
              if (count < 0) count = 50;

              var ordered = orderedInteractions();
              var start = Math.max(0, ordered.length - count);
              return ordered.slice(start);
            } catch (e) {
              reportError('getHistory_failed', e);
              return [];
            }
          },

          getLastClick: function() {
            try {
              var ordered = orderedInteractions();
              for (var i = ordered.length - 1; i >= 0; i--) {
                if (ordered[i] && ordered[i].event_type === 'click') {
                  return ordered[i];
                }
              }
              return null;
            } catch (e) {
              reportError('getLastClick_failed', e);
              return null;
            }
          },

          getClicksOn: function(selector) {
            try {
              if (typeof selector !== 'string') return [];

              return orderedInteractions().filter(function(i) {
                try {
                  return i &&
                         i.event_type === 'click' &&
                         i.target &&
                         i.target.selector &&
                         i.target.selector.indexOf(selector) !== -1;
                } catch (e) {
                  return false;
                }
              });
            } catch (e) {
              reportError('getClicksOn_failed', e);
              return [];
            }
          },

          getMouseTrail: function(interactionTimestamp, windowMs) {
            try {
              windowMs = typeof windowMs === 'number' ? windowMs : 5000;
              interactionTimestamp = typeof interactionTimestamp === 'number' ? interactionTimestamp : Date.now();

              var start = interactionTimestamp - windowMs;
              var end = interactionTimestamp + windowMs;

              return mouseMoveBuffer.filter(function(m) {
                try {
                  return m && m.wall_time >= start && m.wall_time <= end;
                } catch (e) {
                  return false;
                }
              });
            } catch (e) {
              reportError('getMouseTrail_failed', e);
              return [];
            }
          },

          getMouseBuffer: function() {
            try {
              return mouseMoveBuffer.slice();
            } catch (e) {
              reportError('getMouseBuffer_failed', e);
              return [];
            }
          },

          getLastClickContext: function(trailMs) {
            try {
              var click = this.getLastClick();
              if (!click) return null;

              trailMs = typeof trailMs === 'number' ? trailMs : 2000;

              return {
                click: click,
                mouseTrail: this.getMouseTrail(click.timestamp, trailMs)
              };
            } catch (e) {
              reportError('getLastClickContext_failed', e);
              return null;
            }
          },

          clear: function() {
            try {
              interactions = [];
              interactionIndex = 0;
              mouseMoveBuffer = [];
              pendingBatch = [];
            } catch (e) {
              reportError('clear_failed', e);
            }
          },

          // Queue health: how many events are waiting for the next send and
          // how many were dropped because the queue hit its cap.
          getQueueStats: function() {
            return { pending: pendingBatch.length, dropped: batchDropped, max: MAX_PENDING_BATCH };
          },

          // flush sends everything queued now, as beacons (see flushNow).
          flush: function() { flushNow(); },

          config: config
        };
      }
    } catch (e) {
      console.error('[DevTool][Interaction] Failed to export API:', e);
    }

  } catch (e) {
    // Top-level failure
    console.error('[DevTool][Interaction] Module initialization failed:', e);
  }
})();
