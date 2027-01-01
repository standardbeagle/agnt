// What an interaction was on: the element, its text, and whether what was typed may be kept.
window.__devtool_part('interaction/targets', ['interaction/settings'], function(settings) {
  'use strict';

  var utils = window.__devtool_utils;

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
      settings.reportError('classList_conversion_failed', e);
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
        text = boundedText(el, settings.config.truncateText);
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
        settings.reportError('selector_generation_failed', e);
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
          settings.reportError('replay_selector_failed', e);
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
      settings.reportError('getTargetInfo_failed', e);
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

  return {
    getTargetInfo: getTargetInfo,
    recordPasswords: recordPasswords,
    typedField: typedField,
    isPasswordField: isPasswordField,
    keyInfoFor: keyInfoFor
  };
});
